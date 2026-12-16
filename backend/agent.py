"""DejaVu incident agent: recall -> reason -> recommend -> learn."""
from __future__ import annotations

import logging
import re
import time
from datetime import datetime, timezone
from typing import Any

from .llm import LLM, LLMError
from .memory import Memory

log = logging.getLogger("dejavu.agent")

TRIAGE_SCHEMA = """Return ONLY a JSON object with exactly these keys:
{
  "summary": "one sentence describing what is happening",
  "severity": "SEV1|SEV2|SEV3",
  "deja_vu": [{"incident_id": "exact id from memory, e.g. CF-2019-07 or INC-2301", "why_similar": "short reason"}],
  "likely_root_cause": "best hypothesis, concrete",
  "confidence": 0-100,
  "recommended_steps": [{"step": "imperative, concrete (exact command/config if known)", "evidence": "which past incident proved it worked, or 'generic best practice'"}],
  "avoid": [{"action": "what not to do", "why": "evidence, cite incident id"}],
  "escalate_to": "if the closest match is one of THIS team's own incidents (not a public postmortem), the person who resolved it; if it is another company's public postmortem, the internal owner role of the matching component (e.g. 'edge platform on-call'); else 'service owner'",
  "expected_ttr_minutes": integer or null,
  "open_questions": ["what to check to confirm the hypothesis"],
  "suspect_commits": [{"sha": "7-char sha from the recent commits list", "why": "how this change could cause the incident"}]
}
suspect_commits: only commits from the "Recent commits" list (if one is given) whose change plausibly
caused THIS incident (same area, same files, or a risk that matches the symptoms); otherwise []."""

SYSTEM_WITH_MEMORY = (
    "You are DejaVu, an incident-response agent with long-term memory of past production incidents: "
    "real public postmortems from other companies (Cloudflare, AWS, Google Cloud, GitHub, ...) and this "
    "team's own resolved incidents (any memory not labelled 'Public postmortem'). You are given memories recalled from that history. Ground every "
    "recommendation in those memories and cite incident IDs. Put steps that previously FAILED "
    "into 'avoid'. Order recommended_steps by how well they fit the CURRENT evidence (logs, "
    "alert): first stop the active trigger, then apply the proven fix from the past incident whose "
    "root cause best matches, then longer-term hardening. A step that worked before for a different "
    "trigger should not be first. When citing another company's postmortem, name the company and "
    "transfer the lesson to this team's stack; never claim this team experienced it. Only list an incident in "
    "deja_vu (and only escalate to its resolver) if its root cause or failure mechanism matches this one; being "
    "recalled is not enough. If memories are unrelated, "
    "say so, leave deja_vu empty and lower confidence. Never invent incident IDs.\n" + TRIAGE_SCHEMA
)
SYSTEM_NO_MEMORY = (
    "You are an incident-response assistant. You have NO knowledge of this team's history. "
    "Give the best generic triage you can. deja_vu must be empty; evidence for each step is "
    "'generic best practice'.\n" + TRIAGE_SCHEMA
)


def incident_query(inc: dict) -> str:
    logs = inc.get("logs", "")
    # The error signature lines carry most of the signal; keep them, cap length.
    sig_lines = [l for l in logs.splitlines() if re.search(r"error|exception|fail|timeout|refused|denied|throttl|killed", l, re.I)]
    text = f"{inc.get('service', '')}: {inc.get('title', '')}. {inc.get('alert', '')}. " + " ".join(sig_lines or [logs])
    return text[:1800]


def postmortem_text(inc: dict) -> str:
    """Narrative postmortem: the unit of memory DejaVu retains."""
    if inc.get("public"):
        head = (f"Public postmortem {inc['id']} from {inc.get('company', 'another company')} "
                f"({inc.get('severity', 'SEV?')}), system {inc['service']}: {inc['title']}.")
        ttr = (f"recovered in about {inc['ttr_minutes']} minutes" if inc.get("ttr_minutes") is not None
               else "duration not stated in the postmortem")
        when = f"Started {inc.get('opened_at', '?')}, {ttr}, handled by {inc.get('resolver', 'unknown')}. Source: {inc.get('source_url', 'n/a')}"
    else:
        head = f"Incident {inc['id']} ({inc.get('severity', 'SEV?')}) on our service {inc['service']}: {inc['title']}."
        ttr = (f"resolved in {inc['ttr_minutes']} minutes" if inc.get("ttr_minutes") is not None
               else "time to resolve not recorded")
        when = f"Opened {inc.get('opened_at', '?')}, {ttr}, by {inc.get('resolver', 'unknown')}."
    parts = [head, when]
    if inc.get("symptoms"):
        parts.append(f"Symptoms: {inc['symptoms']}")
    if inc.get("error_signature"):
        parts.append(f"Error signature: {inc['error_signature']}")
    elif inc.get("logs"):
        parts.append(f"Key log lines: {inc['logs'][:600]}")
    parts.append(f"Root cause: {inc.get('root_cause', 'unknown')}")
    parts.append(f"What worked: {inc.get('what_worked', 'n/a')}")
    if inc.get("what_failed"):
        parts.append(f"What did NOT work: {inc['what_failed']}")
    if inc.get("action_items"):
        parts.append(f"Follow-ups: {inc['action_items']}")
    return "\n".join(parts)


class IncidentAgent:
    def __init__(self, memory, llm: LLM, history: list[dict]):
        self.memory = memory
        self.llm = llm
        self.history = {h["id"]: h for h in history}
        self.live: dict[str, dict] = {}
        self.recent_changes = None  # set by RepoWatcher: () -> list of recent commit dicts
        self._next = 2300
        self.counter_path = None  # set by the app: keeps INC numbers unique across restarts (memory is keyed by them)

    # ---------- incidents ----------
    def open_incident(self, data: dict) -> dict:
        self._next += 1
        if self.counter_path:
            try:
                self.counter_path.write_text(str(self._next), encoding="utf-8")
            except OSError as e:
                log.warning("could not save incident counter: %s", e)
        inc = {
            "id": f"INC-{self._next}",
            "service": data.get("service", "unknown").strip(),
            "title": data.get("title", "").strip() or "Untitled alert",
            "alert": data.get("alert", ""),
            "logs": data.get("logs", ""),
            "opened_at": datetime.now(timezone.utc).isoformat(),
            "status": "open",
            "feedback": [],
        }
        self.live[inc["id"]] = inc
        return inc

    # ---------- recall + reason ----------
    def triage(self, inc_id: str, use_memory: bool = True) -> dict:
        inc = self.live[inc_id]
        t0 = time.time()
        memories: list[Memory] = []
        if use_memory:
            memories = self.memory.recall(incident_query(inc))
        t_recall = time.time() - t0

        user = self._incident_prompt(inc)
        if use_memory:
            user += "\n\n## Recalled memories from past incidents\n" + (
                "\n".join(f"- [{m.type}{' · ' + m.incident_id if m.incident_id else ''}] {m.text}" for m in memories)
                or "(no relevant memories found)")
        recent = []
        if use_memory and self.recent_changes:
            recent = self.recent_changes()
            if recent:
                user += "\n\n## Recent commits in connected repositories (newest first)\n" + "\n".join(
                    f"- {c['short']} {c['date'][:16]} [{c['repo']}] ({c['kind']}) {c['summary']}"
                    + (f" Areas: {', '.join(c['areas'])}." if c.get("areas") else "")
                    + (f" Risk: {c['risk']}" if c.get("risk") else "") for c in recent)
        system = SYSTEM_WITH_MEMORY if use_memory else SYSTEM_NO_MEMORY

        mode, ai_problem = "llm", None
        try:
            brief = self.llm.chat_json([{"role": "system", "content": system},
                                        {"role": "user", "content": user}])
        except LLMError as e:
            log.warning("LLM unavailable, using memory-only heuristic: %s", e)
            brief = self._heuristic_brief(inc, memories)
            mode, ai_problem = "heuristic", str(e).removeprefix("all models failed: ")

        brief = self._sanitize(brief, memories, use_memory)
        by_sha = {c["short"]: c for c in recent}
        sus = []
        for d in brief.get("suspect_commits") or []:
            c = by_sha.get(str(d.get("sha", ""))[:7]) if isinstance(d, dict) else None
            if c:
                sus.append({"sha": c["short"], "why": str(d.get("why", ""))[:400], "repo": c["repo"],
                            "subject": c["subject"], "author": c["author"], "date": c["date"], "url": c.get("url")})
        brief["suspect_commits"] = sus[:3]
        result = {
            "incident": inc,
            "use_memory": use_memory,
            "brief": brief,
            "memories": [m.to_dict() for m in memories],
            "timing": {"recall_ms": int(t_recall * 1000), "total_ms": int((time.time() - t0) * 1000)},
            "mode": mode,
            "ai_problem": ai_problem,  # why the AI couldn't answer (e.g. no or wrong AI key)
        }
        inc.setdefault("triages", []).append({"use_memory": use_memory, "confidence": brief.get("confidence"),
                                              "memories": len(memories)})
        return result

    def _incident_prompt(self, inc: dict) -> str:
        return (f"## New incident {inc['id']}\nService: {inc['service']}\nTitle: {inc['title']}\n"
                f"Alert: {inc['alert']}\nLogs:\n{inc['logs']}")

    def _sanitize(self, b: dict, memories: list[Memory], use_memory: bool) -> dict:
        known = {m.incident_id for m in memories if m.incident_id} | set(self.history) | set(self.live)
        dv = []
        for d in b.get("deja_vu") or []:
            if isinstance(d, dict) and d.get("incident_id") in known and use_memory:
                h = self.history.get(d["incident_id"]) or self.live.get(d["incident_id"]) or {}
                d["title"] = h.get("title")
                d["ttr_minutes"] = h.get("ttr_minutes")
                d["resolver"] = h.get("resolver")
                d["company"] = h.get("company") if h.get("public") else None
                d["source_url"] = h.get("source_url")
                dv.append(d)
        b["deja_vu"] = dv
        # Only page a teammate who actually resolved one of the incidents cited as similar.
        own = {h.get("resolver") for h in self.history.values() if not h.get("public") and h.get("resolver")}
        cited = {d.get("resolver") for d in dv}
        if b.get("escalate_to") in own and b.get("escalate_to") not in cited:
            b["escalate_to"] = "service owner"
        try:
            b["confidence"] = max(0, min(100, int(b.get("confidence") or 0)))
        except (TypeError, ValueError):
            b["confidence"] = 0
        for k in ("recommended_steps", "avoid", "open_questions"):
            if not isinstance(b.get(k), list):
                b[k] = []
        b["recommended_steps"] = [s if isinstance(s, dict) else {"step": str(s), "evidence": ""} for s in b["recommended_steps"]]
        b["avoid"] = [a if isinstance(a, dict) else {"action": str(a), "why": ""} for a in b["avoid"]]
        return b

    def _heuristic_brief(self, inc: dict, memories: list[Memory]) -> dict:
        """No-LLM fallback: surface the closest past postmortems directly."""
        hits = []
        for m in memories:
            if m.incident_id and m.incident_id not in [h["incident_id"] for h in hits]:
                hits.append({"incident_id": m.incident_id, "why_similar": "matching error signature in memory"})
        top = next((self.history[h["incident_id"]] for h in hits if h["incident_id"] in self.history), None)
        if not top:
            return {"summary": f"{inc['service']}: {inc['title']}", "severity": "SEV2", "deja_vu": [],
                    "likely_root_cause": "Unknown: no similar incident in memory.", "confidence": 10,
                    "recommended_steps": [{"step": "Check recent deploys, config and flag changes for the service", "evidence": "generic best practice"},
                                          {"step": "Inspect dependency health (DB, cache, DNS, queues)", "evidence": "generic best practice"}],
                    "avoid": [], "escalate_to": "service owner", "expected_ttr_minutes": None,
                    "open_questions": ["What changed in the last hour?"]}
        return {"summary": f"{inc['service']}: {inc['title']}", "severity": top.get("severity", "SEV2"),
                "deja_vu": hits[:3], "likely_root_cause": top["root_cause"], "confidence": 60,
                "recommended_steps": [{"step": top["what_worked"], "evidence": f"worked in {top['id']}"}],
                "avoid": [{"action": top["what_failed"], "why": f"failed in {top['id']}"}] if top.get("what_failed") else [],
                "escalate_to": "service owner" if top.get("public") else top.get("resolver", "service owner"), "expected_ttr_minutes": top.get("ttr_minutes"),
                "open_questions": []}

    # ---------- learn ----------
    def step_feedback(self, inc_id: str, step: str, worked: bool, note: str = "") -> None:
        inc = self.live[inc_id]
        verdict = "WORKED" if worked else "DID NOT HELP"
        text = (f"During incident {inc_id} on {inc['service']} ({inc['title']}), the on-call engineer tried: "
                f"\"{step}\". Outcome: {verdict}." + (f" Note: {note}" if note else ""))
        inc["feedback"].append({"step": step, "worked": worked, "note": note})
        self.memory.retain(text, context="on-call step outcome feedback", incident_id=inc_id,
                           service=inc["service"], kind="step-feedback")

    def resolve(self, inc_id: str, data: dict) -> dict:
        inc = self.live[inc_id]
        inc.update({
            "status": "resolved",
            "resolved_at": datetime.now(timezone.utc).isoformat(),
            "root_cause": data.get("root_cause", "").strip(),
            "what_worked": data.get("what_worked", "").strip(),
            "what_failed": data.get("what_failed", "").strip(),
            "resolver": data.get("resolver", "").strip() or "on-call",
            "ttr_minutes": data.get("ttr_minutes"),
            "severity": data.get("severity") or "SEV2",
        })
        text = postmortem_text(inc)
        self.memory.retain(text, context="incident postmortem", incident_id=inc_id, service=inc["service"],
                           kind="postmortem", timestamp=inc["resolved_at"], document_id=inc_id)
        self.history[inc_id] = inc
        return {"retained": text}

    # ---------- reflect ----------
    def insights(self, question: str | None = None) -> dict:
        q = question or ("Looking across all incidents in memory (public postmortems and our own): what failure "
                         "patterns recur across companies, which mitigations reliably work, which instinctive "
                         "responses keep failing or slowing recovery, and what 3 preventive investments would "
                         "remove the most risk for our team? Cite incident IDs.")
        text = ""
        source = "hindsight-reflect"
        try:
            text = self.memory.reflect(q, context="weekly reliability review")
        except Exception as e:
            log.warning("reflect failed: %s", e)
        if not text:
            source = "llm-over-recall"
            mems = self.memory.recall(q, limit=25, budget="high")
            corpus = "\n".join(f"- {m.text}" for m in mems) or "\n".join(postmortem_text(h) for h in self.history.values())
            try:
                text = self.llm.chat([{"role": "system", "content": "You are a senior SRE. Answer in concise markdown with headings and bullet points. Cite incident IDs."},
                                      {"role": "user", "content": f"{q}\n\nIncident memory:\n{corpus}"}])
            except LLMError as e:
                text = f"Insights need either Hindsight reflect or an LLM key. ({e})"
                source = "unavailable"
        return {"question": q, "answer": text, "source": source}
