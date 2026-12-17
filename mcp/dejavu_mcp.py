#!/usr/bin/env python3
"""DejaVu as an MCP tool: gives AI coding agents (Antigravity, Cursor, Claude Code, VS Code agents...)
the memory of every bug your project already fixed.

One file, Python 3.9+, standard library only. Speaks MCP over stdio and calls your DejaVu server.

Settings (environment variables, set them in your agent's MCP config):
  DEJAVU_URL            DejaVu server (default https://dejavu.abhijith71.dev)
  DEJAVU_GITHUB_TOKEN   your GitHub token  } your own personal workspace
  DEJAVU_AI_KEY         your AI key        } (keys are only sent to https:// or this computer)
  DEJAVU_AI_BASE_URL    AI address, default https://api.deepseek.com
  DEJAVU_AI_MODEL       AI model, default deepseek-chat
  DEJAVU_TOKEN          or: the server's access token (the server owner's workspace)
  DEJAVU_REPO           default repository folder (else the folder the agent started this in)
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import quote, urlparse

VERSION = "0.1.0"
SOURCE_RE = re.compile(r"\.(js|jsx|ts|tsx|mjs|cjs|py|go|rs|java|kt|rb|php|cs|c|cc|cpp|h|hpp|swift|vue|svelte|"
                       r"json|ya?ml|toml|ini|cfg|conf|sql|sh|ps1|tf|gradle|xml|html|css|scss|env\.example)$|"
                       r"(^|/)(Dockerfile|Makefile)$", re.I)


# ---------- talking to the DejaVu server ----------
class DejaVuError(Exception):
    pass


def base_url() -> str:
    return (os.getenv("DEJAVU_URL") or "https://dejavu.abhijith71.dev").strip().rstrip("/")


def is_local(url: str) -> bool:
    h = (urlparse(url).hostname or "").strip("[]")
    return h in ("localhost", "127.0.0.1", "::1") or h.endswith(".localhost")


def headers() -> dict:
    h = {"Content-Type": "application/json", "User-Agent": f"dejavu-mcp/{VERSION}"}
    gh, ai, token = os.getenv("DEJAVU_GITHUB_TOKEN"), os.getenv("DEJAVU_AI_KEY"), os.getenv("DEJAVU_TOKEN")
    if gh:  # your own keys win over the server's access token, like the VS Code extension
        url = base_url()
        if not url.startswith("https://") and not is_local(url):
            raise DejaVuError(f"DejaVu only sends your GitHub and AI keys to an https:// server, and {url} is not one.")
        h["X-GitHub-Token"] = gh
        if ai:
            h["X-LLM-Key"] = ai
            h["X-LLM-Base-URL"] = os.getenv("DEJAVU_AI_BASE_URL") or "https://api.deepseek.com"
            h["X-LLM-Model"] = os.getenv("DEJAVU_AI_MODEL") or "deepseek-chat"
    elif token:
        h["Authorization"] = f"Bearer {token}"
    return h


def api(method: str, path: str, body=None, timeout: int = 60):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(base_url() + path, data=data, method=method, headers=headers())
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        try:
            detail = json.loads(e.read()).get("detail")
        except Exception:
            detail = e.reason
        if e.code == 401:
            detail = (f"{detail} Set DEJAVU_GITHUB_TOKEN and DEJAVU_AI_KEY (your own workspace) "
                      "or DEJAVU_TOKEN in this tool's MCP settings.")
        raise DejaVuError(f"DejaVu server said {e.code}: {detail}")
    except urllib.error.URLError as e:
        raise DejaVuError(f"Can't reach the DejaVu server at {base_url()}: {e.reason}")


# ---------- the repository the agent is working in ----------
def git(args, cwd, timeout=30) -> str:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never"}  # never wait for a password
    r = subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout,
                       encoding="utf-8", errors="replace")
    if r.returncode:
        raise DejaVuError(f"git {' '.join(args[:2])} failed in {cwd}: {r.stderr.strip()[:300]}")
    return r.stdout


def repo_root(repo_path: str | None) -> Path:
    start = repo_path or os.getenv("DEJAVU_REPO") or os.getcwd()
    try:
        return Path(git(["rev-parse", "--show-toplevel"], start).strip())
    except (DejaVuError, FileNotFoundError, NotADirectoryError):
        raise DejaVuError(f"{start} is not inside a git repository. Pass repo_path, the folder of the project.")


def github_url(remote: str) -> str | None:
    r = remote.strip().replace("git@github.com:", "https://github.com/").replace("ssh://git@github.com/", "https://github.com/")
    m = re.match(r"^https://(?:[^@/]+@)?github\.com/([\w.-]+)/([\w.-]+?)(?:\.git)?/?$", r)
    return f"https://github.com/{m[1]}/{m[2]}" if m else None


def same_path(a: str, b: str) -> bool:
    n = lambda p: re.sub(r"[\\/]+", "/", str(p or "")).rstrip("/").lower()
    return n(a) == n(b)


def find_repo(root: Path):
    try:
        remote = git(["remote", "get-url", "origin"], root).strip()
    except DejaVuError:
        remote = ""
    gh = github_url(remote) if remote else None
    repos = api("GET", "/api/repos")
    for r in repos:
        if r.get("kind") == "local" and same_path(r.get("source"), root):
            return r, gh
    for r in repos:
        if gh and (r.get("web_url") or "").lower() == gh.lower():
            return r, gh
    return None, gh


def need_repo(root: Path) -> dict:
    r, _ = find_repo(root)
    if not r:
        raise DejaVuError(f"DejaVu hasn't learned {root.name} yet. Call dejavu_learn_repo first.")
    return r


# ---------- the tools ----------
def t_check_changes(repo_path=None, files=None):
    root = repo_root(repo_path)
    need_repo(root)
    if not files:
        files = [f for f in git(["diff", "HEAD", "--name-only"], root).splitlines()
                 if f and SOURCE_RE.search(f) and not re.search(r"(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$", f)]
    diff, used = "", []
    for f in files:
        if len(diff) >= 18000:
            break
        d = git(["diff", "HEAD", "--no-color", "--unified=2", "--", f], root)
        if d.strip():
            diff += d[:7000] + ("\n...(diff of this file truncated)\n" if len(d) > 7000 else "")
            used.append(f)
    if not diff.strip():
        return {"risky": False, "note": "No uncommitted changes to check."}
    out = api("POST", "/api/assist/check", {"diff": diff[:20000], "files": used}, timeout=180)
    out["files_checked"] = used
    if not out.get("risky"):
        out["note"] = (f"Compared with {out.get('checked_against', 0)} similar past bugs: this change does not look "
                       "like any of them." if out.get("checked_against") else "No similar past bugs in memory.")
    return out


def t_past_bugs_in_file(file, repo_path=None):
    root = repo_root(repo_path)
    r = need_repo(root)
    p = Path(file)
    rel = (p.resolve().relative_to(root.resolve()) if p.is_absolute() else p).as_posix()
    bugs = api("GET", f"/api/repos/{quote(r['id'])}/file-bugs", timeout=90).get(rel, [])
    return {"file": rel, "past_bugs": bugs,
            "note": f"{len(bugs)} past bug(s) were fixed in this file." if bugs else "No past bugs were fixed in this file."}


def t_ask(error, service="unknown"):
    lines = [l.strip() for l in str(error).splitlines() if l.strip()]
    inc = api("POST", "/api/incidents", {
        "service": (service or "unknown")[:80], "title": (lines[0] if lines else "Unknown error")[:200],
        "alert": " ".join(lines[:3])[:4000] if len(lines) > 1 else "", "logs": str(error)[:12000]})
    out = api("POST", f"/api/incidents/{quote(inc['id'])}/triage?memory_on=true", timeout=240)
    # the brief is the answer; the raw memories are left out to keep the agent's context small
    return {"incident_id": inc["id"], "past_memories_used": len(out.get("memories") or []), **(out.get("brief") or {}),
            "tip": "When you have fixed it, call dejavu_remember_fix with this incident_id so DejaVu learns the fix."}


def t_remember_fix(root_cause, what_worked, what_failed="", problem=None, incident_id=None, service="unknown"):
    if not incident_id:
        if not problem:
            raise DejaVuError("Give the incident_id from dejavu_ask, or describe the problem.")
        incident_id = api("POST", "/api/incidents", {"service": (service or "unknown")[:80],
                                                      "title": problem.strip()[:200], "logs": problem[:12000]})["id"]
    out = api("POST", f"/api/incidents/{quote(incident_id)}/resolve",
              {"root_cause": root_cause, "what_worked": what_worked, "what_failed": what_failed,
               "resolver": "AI agent (via MCP)"}, timeout=120)
    return {"saved": True, "incident_id": incident_id, "memory_count": out.get("memory_count"),
            "note": "Saved to DejaVu's memory. The next time this happens, DejaVu will point to this fix."}


def t_learn_repo(repo_path=None, commits=30):
    root = repo_root(repo_path)
    r, gh = find_repo(root)
    if r:
        api("POST", f"/api/repos/{quote(r['id'])}/sync")
        r = api("GET", f"/api/repos/{quote(r['id'])}")
        return {"repo": r.get("name"), "commits_read": r.get("commits_read"), "bugs_learned": r.get("bugs_learned"),
                "note": "Already connected; checking for new commits now."}
    local = is_local(base_url())
    try:
        local = local and api("GET", "/api/status").get("local_folders", True)
    except DejaVuError:
        pass
    source = str(root) if local else gh
    if not source:
        raise DejaVuError("The DejaVu server is on another machine and this repository has no GitHub 'origin' remote.")
    r = api("POST", "/api/repos", {"source": source, "backfill": max(1, min(int(commits), 200))}, timeout=120)
    return {"repo": r.get("name"), "id": r.get("id"),
            "note": "Connected. DejaVu is reading the history in the background (about 5-10 seconds per commit). "
                    "Call dejavu_learn_repo again later to see how many bugs it learned."}


def t_insights(question=None):
    return api("POST", "/api/insights", {"question": question}, timeout=180)


REPO = {"type": "string", "description": "Folder of the project (any folder inside the git repository). "
                                          "Default: the folder this tool was started in."}
TOOLS = [
    ("dejavu_check_changes", t_check_changes,
     "Check your uncommitted code changes against every bug this project already fixed. Call it after editing "
     "code and before finishing or committing. If it says risky, read the message and the past bug, and fix it.",
     {"repo_path": REPO, "files": {"type": "array", "items": {"type": "string"},
                                   "description": "Only check these files (paths relative to the repository). Default: all changed files."}}, []),
    ("dejavu_past_bugs_in_file", t_past_bugs_in_file,
     "List the bugs that were fixed in a file before, with root cause and fix. Call it before editing a file, "
     "so you don't reintroduce an old bug.",
     {"file": {"type": "string", "description": "Path of the file, relative to the repository or absolute."}, "repo_path": REPO},
     ["file"]),
    ("dejavu_ask", t_ask,
     "Ask DejaVu about an error, a failing test or a broken build. It recalls similar past bugs and how they were "
     "fixed, and says plainly when it has not seen the problem before.",
     {"error": {"type": "string", "description": "The error message, stack trace or failing output."},
      "service": {"type": "string", "description": "Which app or service has the problem (optional)."}}, ["error"]),
    ("dejavu_remember_fix", t_remember_fix,
     "Save a bug you just fixed into DejaVu's memory, so it is recognized next time. Call it after you fix a bug.",
     {"root_cause": {"type": "string", "description": "Why it broke."},
      "what_worked": {"type": "string", "description": "The fix that worked."},
      "what_failed": {"type": "string", "description": "Things you tried that did not work (optional)."},
      "incident_id": {"type": "string", "description": "The incident_id from dejavu_ask, if you asked first."},
      "problem": {"type": "string", "description": "The problem in one line (needed without incident_id)."},
      "service": {"type": "string", "description": "Which app or service (optional)."}}, ["root_cause", "what_worked"]),
    ("dejavu_learn_repo", t_learn_repo,
     "Connect this repository so DejaVu learns every bug fix from its git history, or check its progress.",
     {"repo_path": REPO, "commits": {"type": "integer", "description": "How many past commits to read (default 30)."}}, []),
    ("dejavu_insights", t_insights,
     "Ask DejaVu what keeps breaking across all past bugs (patterns, weak spots), optionally about one question.",
     {"question": {"type": "string", "description": "Optional question, e.g. 'what breaks our Electron build?'"}}, []),
]
BY_NAME = {t[0]: t for t in TOOLS}


# ---------- MCP over stdio (JSON-RPC 2.0, one message per line) ----------
def send(msg: dict):
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


def handle(msg: dict):
    method, mid = msg.get("method"), msg.get("id")
    if mid is None:
        return  # notifications (initialized, cancelled...) need no answer
    if method == "initialize":
        pv = (msg.get("params") or {}).get("protocolVersion") or "2025-06-18"
        return send({"jsonrpc": "2.0", "id": mid, "result": {
            "protocolVersion": pv, "capabilities": {"tools": {}},
            "serverInfo": {"name": "dejavu", "version": VERSION},
            "instructions": "DejaVu remembers every bug this project fixed. Before editing a file, call "
                            "dejavu_past_bugs_in_file. After editing, call dejavu_check_changes. When something "
                            "fails, call dejavu_ask. After fixing a bug, call dejavu_remember_fix."}})
    if method == "ping":
        return send({"jsonrpc": "2.0", "id": mid, "result": {}})
    if method == "tools/list":
        return send({"jsonrpc": "2.0", "id": mid, "result": {"tools": [
            {"name": n, "description": d, "inputSchema": {"type": "object", "properties": p, "required": req}}
            for n, _, d, p, req in TOOLS]}})
    if method == "tools/call":
        params = msg.get("params") or {}
        tool = BY_NAME.get(params.get("name"))
        if not tool:
            return send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": f"unknown tool {params.get('name')}"}})
        try:
            out, err = tool[1](**(params.get("arguments") or {})), False
        except TypeError as e:
            out, err = {"error": f"bad arguments: {e}"}, True
        except Exception as e:  # report every failure to the agent in plain words
            out, err = {"error": str(e)}, True
        return send({"jsonrpc": "2.0", "id": mid, "result": {
            "content": [{"type": "text", "text": json.dumps(out, indent=1, ensure_ascii=False)}], "isError": err}})
    send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {method}"}})


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            send({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}})
            continue
        try:
            handle(msg)
        except Exception as e:
            print(f"dejavu-mcp: {e}", file=sys.stderr)
            if msg.get("id") is not None:
                send({"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32603, "message": str(e)}})


if __name__ == "__main__":
    main()
