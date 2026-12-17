"""FastAPI server for DejaVu. Run: uvicorn backend.app:app --reload --port 8000"""
from __future__ import annotations

import json
import os
import logging
from pathlib import Path

from dotenv import load_dotenv
import hashlib
import hmac

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")

from .agent import IncidentAgent, postmortem_text  # noqa: E402
from .llm import LLM  # noqa: E402
from .memory import build_memory, HindsightMemory, LocalMemory  # noqa: E402
from .workspaces import Workspaces, WorkspaceError  # noqa: E402
from .repos import RepoWatcher  # noqa: E402
from .assist import Assistant  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")

# DEJAVU_DATASET picks a project's own history, e.g. "whiteboard" -> data/whiteboard/*.json
DATA = ROOT / "data" / os.getenv("DEJAVU_DATASET", "").strip() if os.getenv("DEJAVU_DATASET") else ROOT / "data"
HISTORY = json.loads((DATA / "incidents.json").read_text(encoding="utf-8"))
SCENARIOS = json.loads((DATA / "scenarios.json").read_text(encoding="utf-8"))

class Workspace:
    """One memory, AI and set of watched repositories. The server owner's workspace uses the server's keys;
    each user who brings their own GitHub sign-in and AI key gets a separate one."""

    def __init__(self, memory, llm, history, *, github_token=None, clones=None, allow_local=None, user=None):
        self.memory, self.llm, self.user = memory, llm, user
        self.agent = IncidentAgent(memory, llm, history)
        self.repos = RepoWatcher(ROOT, memory, llm, self.agent, github_token=github_token, clones=clones,
                                 allow_local=allow_local)
        self.assistant = Assistant(memory, llm, self.agent, self.repos)
        self.agent.counter_path = self.repos.state_path.with_name(
            self.repos.state_path.name.replace(".dejavu_repos.", ".dejavu_counter."))
        try:
            self.agent._next = max(self.agent._next, int(self.agent.counter_path.read_text(encoding="utf-8").strip()))
        except (OSError, ValueError):
            pass


owner = Workspace(build_memory(ROOT), LLM(), HISTORY, github_token=os.getenv("DEJAVU_GITHUB_TOKEN", "").strip() or None)
memory, llm, agent, repos, assistant = owner.memory, owner.llm, owner.agent, owner.repos, owner.assistant


def _personal_workspace(bank: str, login: str, github_token: str, llm_conf: dict) -> Workspace:
    url = os.getenv("HINDSIGHT_BASE_URL", "").strip()
    if url:
        mem = HindsightMemory(url, os.getenv("HINDSIGHT_API_KEY", "").strip() or None, bank)
        mem.ensure_bank()
    else:
        mem = LocalMemory(ROOT / f".local_memory.{bank}.json")
    return Workspace(mem, LLM(use_env=False, **llm_conf), [], github_token=github_token,
                     clones=ROOT / ".dejavu_clones" / bank, allow_local=False, user=login)


workspaces = Workspaces(_personal_workspace)

app = FastAPI(title="DejaVu — on-call memory agent")


# Optional shared secret for a server that others can reach (the VS Code extension, a hosted DejaVu):
# when DEJAVU_API_TOKEN is set, every /api call must send "Authorization: Bearer <token>".
API_TOKEN = os.getenv("DEJAVU_API_TOKEN", "").strip()
if not API_TOKEN and not repos.allow_local:
    logging.warning("DEJAVU_API_TOKEN is not set: anyone who finds this server can use your API credits")


# Anyone may use this server with their OWN keys (DEJAVU_PERSONAL_KEYS=0 turns that off):
# X-GitHub-Token identifies them (and reads their private repos), X-LLM-Key/-Base-URL/-Model is their AI.
# Those keys stay in this server's memory only and are never written to disk or logs.
PERSONAL_KEYS = os.getenv("DEJAVU_PERSONAL_KEYS", "1").strip().lower() not in ("0", "false", "no")
OPEN_PATHS = ("/api/webhooks/github", "/api/learning-curve", "/api/health")


@app.middleware("http")
async def pick_workspace(request: Request, call_next):
    from fastapi.responses import JSONResponse
    path = request.url.path
    request.state.ws = owner
    if not path.startswith("/api/") or path in OPEN_PATHS:
        return await call_next(request)
    sent = request.headers.get("Authorization", "").removeprefix("Bearer ").strip()
    gh = request.headers.get("X-GitHub-Token", "").strip()
    if API_TOKEN and sent and hmac.compare_digest(sent.encode(), API_TOKEN.encode()):
        pass  # the server owner (or someone they gave the access token)
    elif gh and PERSONAL_KEYS:
        try:
            request.state.ws = await run_in_threadpool(workspaces.get, gh, {
                "api_key": request.headers.get("X-LLM-Key", "").strip() or None,
                "base_url": request.headers.get("X-LLM-Base-URL", "").strip() or None,
                "model": request.headers.get("X-LLM-Model", "").strip() or None,
            })
        except WorkspaceError as e:
            return JSONResponse({"detail": str(e)}, status_code=e.status)
    elif API_TOKEN:
        return JSONResponse({"detail": "Sign in to DejaVu with GitHub and add your own AI key (in VS Code: run "
                             "\"DejaVu: Set Up\"), or use this server's access token." if PERSONAL_KEYS
                             else "missing or wrong access token"}, status_code=401)
    return await call_next(request)


def WS(request: Request) -> Workspace:
    return request.state.ws


@app.on_event("startup")
def _start_monitor():
    repos.start_monitor()
    # a brand-new hosted bank starts with the public postmortems (DEJAVU_AUTOSEED=1)
    if os.getenv("DEJAVU_AUTOSEED", "").strip() == "1":
        import threading

        def _autoseed():
            try:
                if not memory.count():
                    logging.info("empty memory bank: seeding %d postmortems", len(HISTORY))
                    seed(owner)
            except Exception:
                logging.exception("autoseed failed")

        threading.Thread(target=_autoseed, daemon=True, name="autoseed").start()


class NewIncident(BaseModel):
    service: str = Field(min_length=1, max_length=80)
    title: str = Field(min_length=1, max_length=200)
    alert: str = Field(default="", max_length=4000)
    logs: str = Field(default="", max_length=12000)


class Feedback(BaseModel):
    step: str = Field(min_length=1, max_length=1000)
    worked: bool
    note: str = Field(default="", max_length=1000)


class Resolution(BaseModel):
    root_cause: str = Field(min_length=3, max_length=3000)
    what_worked: str = Field(min_length=3, max_length=3000)
    what_failed: str = Field(default="", max_length=3000)
    resolver: str = Field(default="", max_length=80)
    ttr_minutes: int | None = Field(default=None, ge=0, le=100000)
    severity: str | None = None


class RepoIn(BaseModel):
    source: str = Field(min_length=3, max_length=500)
    backfill: int = Field(default=30, ge=1, le=200)


class ChangeCheck(BaseModel):
    diff: str = Field(min_length=1, max_length=20000)
    files: list[str] = Field(default_factory=list, max_length=50)


class FileIn(BaseModel):
    path: str = Field(min_length=1, max_length=400)
    content: str = Field(max_length=200000)


class FixRequest(BaseModel):
    problem: str = Field(min_length=3, max_length=8000)
    files: list[FileIn] = Field(min_length=1, max_length=6)
    related: list[str] = Field(default_factory=list, max_length=10)


class Question(BaseModel):
    question: str | None = Field(default=None, max_length=2000)


def _get(inc_id: str, agent) -> dict:
    if inc_id not in agent.live:
        raise HTTPException(404, f"unknown incident {inc_id}")
    return agent.live[inc_id]


@app.get("/api/health")
def health():
    """Cheap liveness check for the host (no memory or LLM calls)."""
    return {"ok": True}


@app.get("/api/status")
def status(ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    return {
        "memory_backend": memory.backend,
        "bank_id": getattr(memory, "bank_id", None),
        "memory_count": memory.count(),
        "llm": llm.models[0] if llm.available else None,
        "history_incidents": len(agent.history),
        "open_incidents": sum(1 for i in agent.live.values() if i["status"] == "open"),
        "repos": len(repos.state["repos"]),
        "token_required": bool(API_TOKEN),
        "local_folders": repos.allow_local,  # False on a hosted server: GitHub links only
        "personal_keys": PERSONAL_KEYS,  # users may bring their own GitHub sign-in and AI key
        "workspace": "personal" if ws.user else "server",
        "user": ws.user,
        "ai_key": llm.available,
        "github_token": bool(repos.github_token),
    }


@app.get("/api/scenarios")
def scenarios(ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    return SCENARIOS


@app.get("/api/history")
def history(ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    return sorted(agent.history.values(), key=lambda h: h.get("opened_at", ""), reverse=True)


@app.post("/api/seed")
def seed(ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    """Retain the historical postmortems into memory (idempotent via document_id)."""
    n = 0
    for h in HISTORY:
        memory.retain(postmortem_text(h), context=(f"public incident postmortem from {h.get('company', 'another company')}" if h.get("public") else "incident postmortem"),
                      incident_id=h["id"], service=h["service"], kind="postmortem",
                      timestamp=h.get("resolved_at") or h.get("opened_at"), document_id=h["id"])
        n += 1
    return {"retained": n, "memory_count": memory.count()}


@app.post("/api/incidents")
def open_incident(body: NewIncident, ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    return agent.open_incident(body.model_dump())


@app.post("/api/incidents/{inc_id}/triage")
def triage(inc_id: str, memory_on: bool = True, ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    _get(inc_id, agent)
    try:
        return agent.triage(inc_id, use_memory=memory_on)
    except Exception as e:
        logging.exception("triage failed")
        raise HTTPException(502, f"triage failed: {e}")


@app.post("/api/incidents/{inc_id}/feedback")
def feedback(inc_id: str, body: Feedback, ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    _get(inc_id, agent)
    agent.step_feedback(inc_id, body.step, body.worked, body.note)
    return {"ok": True, "memory_count": memory.count()}


@app.post("/api/incidents/{inc_id}/resolve")
def resolve(inc_id: str, body: Resolution, ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    _get(inc_id, agent)
    out = agent.resolve(inc_id, body.model_dump())
    return {**out, "memory_count": memory.count()}


@app.post("/api/insights")
def insights(body: Question, ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    return agent.insights(body.question)


@app.get("/api/memories")
def memories(limit: int = 30, ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    try:
        return memory.recent(limit)
    except Exception as e:
        raise HTTPException(502, f"could not list memories: {e}")


# ---------- connected repositories ----------
@app.get("/api/repos")
def list_repos(ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    return repos.list()


@app.post("/api/repos")
def connect_repo(body: RepoIn, ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    try:
        return repos.connect(body.source, body.backfill)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.get("/api/repos/{repo_id}")
def get_repo(repo_id: str, ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    try:
        return repos.get(repo_id)
    except KeyError:
        raise HTTPException(404, "unknown repository")


@app.post("/api/repos/{repo_id}/sync")
def sync_repo(repo_id: str, ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    if repo_id not in repos.state["repos"]:
        raise HTTPException(404, "unknown repository")
    return {"started": repos.sync_async(repo_id)}


@app.delete("/api/repos/{repo_id}")
def disconnect_repo(repo_id: str, ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    try:
        repos.disconnect(repo_id)
    except KeyError:
        raise HTTPException(404, "unknown repository")
    return {"ok": True}


@app.get("/api/repos/{repo_id}/file-bugs")
def file_bugs(repo_id: str, ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    try:
        return repos.file_bugs(repo_id)
    except KeyError:
        raise HTTPException(404, "unknown repository")


# ---------- help while coding (VS Code extension) ----------
@app.post("/api/assist/check")
def check_changes(body: ChangeCheck, ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    try:
        return assistant.check_changes(body.diff, body.files)
    except RuntimeError as e:
        raise HTTPException(502, str(e))


@app.post("/api/assist/fix")
def suggest_fix(body: FixRequest, ws: Workspace = Depends(WS)):
    memory, llm, agent, repos, assistant = ws.memory, ws.llm, ws.agent, ws.repos, ws.assistant
    try:
        return assistant.suggest_fix(body.problem, [f.model_dump() for f in body.files], body.related)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except RuntimeError as e:
        raise HTTPException(502, str(e))


@app.post("/api/webhooks/github")
async def github_webhook(request: Request):
    """GitHub push webhook: sync the matching repo now instead of waiting for the next poll."""
    secret = os.getenv("DEJAVU_WEBHOOK_SECRET", "")
    if not secret:
        raise HTTPException(404, "webhooks are not enabled (set DEJAVU_WEBHOOK_SECRET)")
    body = await request.body()
    sig = request.headers.get("X-Hub-Signature-256", "")
    want = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, want):
        raise HTTPException(401, "bad signature")
    if request.headers.get("X-GitHub-Event") != "push":
        return {"ignored": True}
    try:
        url = json.loads(body)["repository"]["html_url"]
    except (ValueError, KeyError, TypeError):
        raise HTTPException(400, "unexpected payload")
    repo_id = repos.find_by_url(url)
    return {"repo": repo_id, "started": bool(repo_id) and repos.sync_async(repo_id)}


# ---------- pages ----------
FRONTEND = ROOT / "frontend"
MEDIA = ROOT / "video" / "out"
app.mount("/static", StaticFiles(directory=FRONTEND), name="static")


@app.get("/")
def landing():
    return FileResponse(FRONTEND / "site" / "index.html")


@app.get("/overview")
def overview():
    return FileResponse(FRONTEND / "landing.html")


@app.get("/app")
def index():
    return FileResponse(FRONTEND / "index.html")


@app.get("/api/learning-curve")
def learning_curve():
    p = ROOT / "data" / "learning_curve.json"
    if not p.exists():
        raise HTTPException(404, "Run: python -m scripts.learning_curve")
    return json.loads(p.read_text(encoding="utf-8"))


@app.get("/media/{name}")
def media(name: str):
    """Demo videos, if they have been built (video/out is not in git)."""
    if name not in {"dejavu-demo.mp4", "dejavu-demo-whiteboard.mp4"} or not (MEDIA / name).exists():
        raise HTTPException(404, "not built")
    return FileResponse(MEDIA / name, media_type="video/mp4")
