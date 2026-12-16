"""Memory layer for DejaVu.

`HindsightMemory` is the real thing: every postmortem, step outcome and
on-call note is retained into a Hindsight memory bank, recalled when a new
alert fires, and reflected over for reliability insights.

`LocalMemory` is a tiny keyword-overlap fallback so the UI still runs when
no Hindsight instance is configured. It is clearly labelled in the UI and
is NOT what the project is about.
"""
from __future__ import annotations

import json
import logging
import math
import os
import re
import threading
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

log = logging.getLogger("dejavu.memory")

BANK_MISSION = (
    "I am DejaVu, the on-call memory for an engineering team. I hold two kinds of incident "
    "knowledge: real public postmortems from other companies (Cloudflare, AWS, Google Cloud, "
    "GitHub, GitLab, Slack, Roblox, Datadog, Meta, Fastly) and this team's own resolved incidents. "
    "I remember symptoms, error signatures, root causes, which remediation steps worked, which "
    "ones failed or wasted time, who resolved it and how long it took, and I use this to help "
    "the next on-call engineer fix similar incidents faster and avoid repeating mistakes."
)
RETAIN_MISSION = (
    "Extract facts about production incidents: affected service, symptoms, exact error "
    "signatures, root cause, remediation steps that WORKED, steps that FAILED or did not "
    "help, resolver, time to resolve, and recurring patterns across incidents. Keep exact "
    "commands, config keys and error strings verbatim."
)
REFLECT_MISSION = (
    "You are a senior SRE reviewing the incident history. Be concrete, cite incident IDs, "
    "keep clear which incidents are other companies' public postmortems and which are our own, "
    "prefer remediation steps with a proven track record and call out steps that failed."
)


@dataclass
class Memory:
    text: str
    type: str = "world"
    incident_id: str | None = None
    service: str | None = None
    tags: list[str] = field(default_factory=list)
    occurred: str | None = None
    score: float | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


_INC_RE = re.compile(r"INC-\d{3,6}")


def _incident_from(text: str, metadata: dict | None, document_id: str | None) -> str | None:
    if metadata and metadata.get("incident_id"):
        return metadata["incident_id"]
    if document_id and _INC_RE.fullmatch(document_id.split(":")[0]):
        return document_id.split(":")[0]
    m = _INC_RE.search(text or "")
    return m.group(0) if m else None


class _SingleThreadProxy:
    """Calls every method of the wrapped client on one executor thread."""

    def __init__(self, target, pool: ThreadPoolExecutor):
        self._target, self._pool = target, pool

    def __getattr__(self, name):
        attr = getattr(self._target, name)
        if not callable(attr):
            return attr
        return lambda *a, **kw: self._pool.submit(attr, *a, **kw).result()


class HindsightMemory:
    backend = "hindsight"

    def __init__(self, base_url: str, api_key: str | None, bank_id: str):
        from hindsight_client import Hindsight

        self.bank_id = bank_id
        self.base_url = base_url
        # The sync client drives aiohttp on an event loop that is bound to the thread that
        # created it. FastAPI runs handlers on a thread pool, so every Hindsight call is
        # funnelled through one dedicated thread to avoid "Timeout context manager should
        # be used inside a task" errors.
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="hindsight")
        self._raw = self._pool.submit(lambda: Hindsight(base_url=base_url, api_key=api_key, timeout=120.0)).result()
        self.client = _SingleThreadProxy(self._raw, self._pool)

    def ensure_bank(self) -> None:
        try:
            self.client.create_bank(
                bank_id=self.bank_id,
                name="DejaVu on-call memory",
                mission=BANK_MISSION,
                retain_mission=RETAIN_MISSION,
                reflect_mission=REFLECT_MISSION,
                disposition_skepticism=4,  # don't trust a single anecdote
                disposition_literalism=4,  # error strings matter verbatim
                disposition_empathy=2,
            )
            log.info("created/updated Hindsight bank %s", self.bank_id)
        except Exception as e:  # bank may already exist, or server may only support PATCH
            log.info("create_bank skipped (%s); trying update_bank_config", e)
            try:
                self.client.update_bank_config(
                    self.bank_id,
                    retain_mission=RETAIN_MISSION,
                    reflect_mission=REFLECT_MISSION,
                    disposition_skepticism=4,
                    disposition_literalism=4,
                    disposition_empathy=2,
                )
            except Exception as e2:
                log.warning("update_bank_config failed: %s", e2)

    def retain(self, content: str, *, context: str, incident_id: str | None,
               service: str | None, kind: str, timestamp: str | None = None,
               document_id: str | None = None) -> None:
        tags = [f"kind:{kind}"]
        if service:
            tags.append("service:" + re.sub(r"[^a-z0-9]+", "-", service.lower()).strip("-"))
        if timestamp and len(timestamp) == 10:  # date-only (e.g. a postmortem that gives no time)
            timestamp += "T00:00:00Z"
        metadata = {"kind": kind}
        if incident_id:
            metadata["incident_id"] = incident_id
        if service:
            metadata["service"] = service
        self.client.retain(
            bank_id=self.bank_id,
            content=content,
            context=context,
            timestamp=timestamp or datetime.now(timezone.utc).isoformat(),
            document_id=document_id,
            metadata=metadata,
            tags=tags,
        )

    def recall(self, query: str, *, limit: int = 12, budget: str = "mid") -> list[Memory]:
        resp = self.client.recall(bank_id=self.bank_id, query=query, budget=budget, max_tokens=3500)
        out: list[Memory] = []
        for r in (resp.results or [])[:limit]:
            md = r.metadata or {}
            out.append(Memory(
                text=r.text,
                type=r.type or "world",
                incident_id=_incident_from(r.text, md, r.document_id),
                service=md.get("service"),
                tags=list(r.tags or []),
                occurred=str(r.occurred_start) if r.occurred_start else (str(r.mentioned_at) if r.mentioned_at else None),
            ))
        return out

    def reflect(self, query: str, context: str | None = None) -> str:
        resp = self.client.reflect(bank_id=self.bank_id, query=query, budget="mid", context=context)
        return resp.text

    def count(self) -> int | None:
        try:
            return self.client.list_memories(self.bank_id, limit=1).total
        except Exception as e:
            log.warning("list_memories failed: %s", e)
            return None

    def recent(self, limit: int = 30) -> list[dict[str, Any]]:
        resp = self.client.list_memories(self.bank_id, limit=limit)
        items = []
        for it in resp.items or []:
            d = it if isinstance(it, dict) else it.to_dict()
            items.append({
                "text": d.get("text"),
                "type": d.get("fact_type") or d.get("type"),
                "occurred": d.get("occurred_start") or d.get("mentioned_at") or d.get("date"),
                "tags": d.get("tags") or [],
            })
        return items


class LocalMemory:
    """Keyword-overlap fallback (BM25-ish) persisted to a JSON file."""

    backend = "local-fallback"

    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.Lock()
        self.items: list[dict[str, Any]] = []
        if path.exists():
            self.items = json.loads(path.read_text(encoding="utf-8"))

    def ensure_bank(self) -> None:
        pass

    @staticmethod
    def _tokens(text: str) -> list[str]:
        return [t for t in re.findall(r"[a-z0-9_.\-]{3,}", text.lower()) if t not in _STOP]

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(self.items, indent=1), encoding="utf-8")

    def retain(self, content: str, *, context: str, incident_id: str | None,
               service: str | None, kind: str, timestamp: str | None = None,
               document_id: str | None = None) -> None:
        with self._lock:
            if document_id:
                self.items = [i for i in self.items if i.get("document_id") != document_id]
            self.items.append({
                "text": content, "context": context, "incident_id": incident_id,
                "service": service, "kind": kind, "document_id": document_id,
                "occurred": timestamp or datetime.now(timezone.utc).isoformat(),
            })
            self._save()

    def recall(self, query: str, *, limit: int = 8, budget: str = "mid") -> list[Memory]:
        q = Counter(self._tokens(query))
        n = max(len(self.items), 1)
        df: Counter = Counter()
        docs = []
        for it in self.items:
            toks = set(self._tokens(it["text"]))
            docs.append(toks)
            df.update(toks)
        scored = []
        for it, toks in zip(self.items, docs):
            s = sum(math.log(1 + n / df[t]) for t in q if t in toks)
            if s > 0:
                scored.append((s, it))
        scored.sort(key=lambda x: -x[0])
        top = scored[:limit]
        if not top:
            return []
        best = top[0][0]
        return [Memory(text=it["text"], type="experience" if it["kind"] != "postmortem" else "world",
                       incident_id=it.get("incident_id"), service=it.get("service"),
                       tags=[f"kind:{it['kind']}"], occurred=it.get("occurred"),
                       score=round(s / best, 2))
                for s, it in top if s / best > 0.25]

    def reflect(self, query: str, context: str | None = None) -> str:
        return ""  # agent falls back to LLM-over-recall when reflect is unavailable

    def count(self) -> int:
        return len(self.items)

    def recent(self, limit: int = 30) -> list[dict[str, Any]]:
        return [{"text": i["text"][:400], "type": i["kind"], "occurred": i["occurred"],
                 "tags": [f"service:{i.get('service')}"]} for i in reversed(self.items[-limit:])]


_STOP = set("the and for with was were that this from into after before then than only did not but are has have had its our all any".split())


def build_memory(root: Path):
    url = os.getenv("HINDSIGHT_BASE_URL", "").strip()
    key = os.getenv("HINDSIGHT_API_KEY", "").strip() or None
    bank = os.getenv("HINDSIGHT_BANK_ID", "dejavu-oncall").strip()
    if url:
        mem = HindsightMemory(url, key, bank)
        try:
            mem.ensure_bank()
            return mem
        except Exception as e:
            log.error("Hindsight unavailable at %s (%s). Falling back to local memory.", url, e)
    log.warning("HINDSIGHT_BASE_URL not set: using LocalMemory fallback (demo only)")
    return LocalMemory(root / ".local_memory.json")
