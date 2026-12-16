"""Help while coding: check uncommitted changes against past bugs, and suggest a code fix based on past fixes.

Used by the VS Code extension. Both run on what the developer sends (a diff, or the files they have open);
nothing is changed on disk here: the extension shows a preview and the developer decides.
"""
from __future__ import annotations

import logging

from .agent import postmortem_text
from .llm import LLMError

log = logging.getLogger("dejavu.assist")

CHECK_PROMPT = """You are DejaVu, checking a developer's UNCOMMITTED code change while they work. You are given the diff
and bugs this team fixed in the past (from memory). Decide whether the change is likely to bring back one of those
past bugs or repeat the same mistake in a new place.
Warn only when the change does the same thing that caused a past bug (same setting, same pattern, same mechanism).
A change that fixes, guards against or tests for the bug is NOT risky. Sharing only a topic or file name is not enough.
Return ONLY a JSON object:
{
  "risky": true or false,
  "level": "high|medium|low",
  "message": "one or two plain sentences: what may break and why",
  "related": ["ids of the past bugs this repeats, exactly as given"],
  "check": "one concrete thing to change or check",
  "where": [{"file": "path exactly as in the diff", "line_text": "an exact added line from the diff that is the problem"}]
}
If not risky, return {"risky": false, "level": "low", "message": "", "related": [], "check": "", "where": []}."""

FIX_PROMPT = """You are DejaVu, fixing a bug in a developer's code. You are given the problem, past bugs from this
team's memory (with the diff of the commit that fixed each one, when available), and the current content of the
relevant files. Follow the proven past fix where it applies; otherwise make the smallest correct fix.
Return ONLY a JSON object:
{
  "explanation": "two or three plain sentences: what is wrong and what the fix changes",
  "based_on": ["ids of the past bugs whose fix you followed, exactly as given, or empty"],
  "edits": [{"file": "path exactly as given", "find": "exact text copied from the file, long enough to be unique",
             "replace": "the new text"}],
  "notes": "anything the developer must do by hand (run a command, change a setting), or empty string"
}
Rules: each "find" must be copied character for character from the given file content and appear exactly once.
Keep edits minimal and keep the file's style. Never invent files that were not given. If no code change is needed
or possible, return an empty "edits" list and explain in "notes"."""


class Assistant:
    def __init__(self, memory, llm, agent, repos):
        self.memory, self.llm, self.agent, self.repos = memory, llm, agent, repos

    def _past_bugs(self, query: str, limit: int = 10) -> dict[str, dict]:
        mems = self.memory.recall(query[:3000], limit=limit)
        past: dict[str, dict] = {}
        for m in mems:
            ids = [m.incident_id] if m.incident_id else [i for i in self.agent.history if i in (m.text or "")]
            for iid in ids:
                if iid in self.agent.history and iid not in past:
                    past[iid] = self.agent.history[iid]
        return past

    # ---------- check uncommitted changes ----------
    def check_changes(self, diff: str, files: list[str]) -> dict:
        diff = diff[:12000]
        added = "\n".join(l[1:] for l in diff.splitlines() if l.startswith("+") and not l.startswith("+++"))
        query = f"Code change in {', '.join(files[:10])}. {added[:1500]}"
        past = self._past_bugs(query)
        if not past:
            return {"risky": False, "checked_against": 0}
        bugs = "\n\n".join(postmortem_text(inc) for inc in list(past.values())[:6])
        try:
            w = self.llm.chat_json([{"role": "system", "content": CHECK_PROMPT},
                                    {"role": "user", "content": f"## Uncommitted change\n{diff}\n\n## Past bugs from memory\n{bugs}"}])
        except LLMError as e:
            raise RuntimeError(f"check failed: {e}")
        related = [i for i in (w.get("related") or []) if i in past]
        if not w.get("risky") or not related:
            return {"risky": False, "checked_against": len(past)}
        where = [x for x in (w.get("where") or []) if isinstance(x, dict) and x.get("line_text")][:5]
        return {
            "risky": True, "checked_against": len(past),
            "level": w.get("level") if w.get("level") in ("high", "medium", "low") else "medium",
            "message": str(w.get("message") or "")[:500], "check": str(w.get("check") or "")[:400],
            "where": [{"file": str(x.get("file", "")), "line_text": str(x["line_text"])[:300]} for x in where],
            "related": [{"id": i, "title": past[i].get("title"), "commit": past[i].get("commit"),
                         "source_url": past[i].get("source_url")} for i in related[:3]],
        }

    # ---------- suggest a fix ----------
    def suggest_fix(self, problem: str, files: list[dict], related_ids: list[str]) -> dict:
        files = [f for f in files if isinstance(f, dict) and f.get("path") and isinstance(f.get("content"), str)][:6]
        if not files:
            raise ValueError("Open the file that needs fixing, then try again.")
        budget, sent = 60000, []
        for f in files:
            if budget <= 0:
                break
            sent.append({"path": f["path"], "content": f["content"][:budget]})
            budget -= len(f["content"])

        past = {i: self.agent.history[i] for i in related_ids if i in self.agent.history}
        if len(past) < 3:
            for i, inc in self._past_bugs(problem, limit=8).items():
                if len(past) >= 4:
                    break
                past.setdefault(i, inc)
        mem = []
        for i, inc in list(past.items())[:4]:
            block = postmortem_text(inc)
            patch = self.repos.fix_patch(inc) if inc.get("commit") else ""
            if patch:
                block += f"\nDiff of the commit that fixed it ({inc['commit']}):\n{patch}"
            mem.append(block)

        user = (f"## Problem\n{problem[:4000]}\n\n## Past bugs from memory\n" + ("\n\n".join(mem) or "(none found)")
                + "\n\n## Current files\n" + "\n\n".join(f"### {f['path']}\n```\n{f['content']}\n```" for f in sent))
        try:
            out = self.llm.chat_json([{"role": "system", "content": FIX_PROMPT}, {"role": "user", "content": user}],
                                     temperature=0.1, max_tokens=6000)
        except LLMError as e:
            raise RuntimeError(f"could not create a fix: {e}")

        by_path = {f["path"]: f["content"] for f in sent}
        edits, rejected = [], []
        for e in out.get("edits") or []:
            if not isinstance(e, dict):
                continue
            path, find, repl = str(e.get("file", "")), e.get("find"), e.get("replace")
            if path not in by_path or not isinstance(find, str) or not isinstance(repl, str) or not find:
                rejected.append({"file": path, "reason": "unknown file"})
                continue
            count = by_path[path].count(find)
            if count != 1:
                # tolerate whitespace drift: retry with normalised line endings
                alt = find.replace("\r\n", "\n")
                count = by_path[path].replace("\r\n", "\n").count(alt)
                if count == 1 and "\r\n" in by_path[path]:
                    find, repl = alt.replace("\n", "\r\n"), repl.replace("\r\n", "\n").replace("\n", "\r\n")
                    count = by_path[path].count(find)
            if count != 1:
                rejected.append({"file": path, "reason": "the text to change was not found exactly once"})
                continue
            edits.append({"file": path, "find": find, "replace": repl})
        based_on = [i for i in (out.get("based_on") or []) if i in past]
        log.info("fix suggested: %d edits, %d rejected, based on %s", len(edits), len(rejected), based_on)
        return {
            "explanation": str(out.get("explanation") or "")[:1500],
            "notes": str(out.get("notes") or "")[:1000],
            "based_on": [{"id": i, "title": past[i].get("title"), "commit": past[i].get("commit"),
                          "source_url": past[i].get("source_url")} for i in based_on],
            "edits": edits,
            "rejected": rejected,
        }

