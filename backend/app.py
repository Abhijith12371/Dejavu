"""FastAPI server for DejaVu. Run: uvicorn backend.app:app --reload --port 8000"""
from __future__ import annotations

import json
import logging
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")

from .agent import IncidentAgent, postmortem_text  # noqa: E402
from .llm import LLM  # noqa: E402
from .memory import build_memory  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")

HISTORY = json.loads((ROOT / "data" / "incidents.json").read_text(encoding="utf-8"))
SCENARIOS = json.loads((ROOT / "data" / "scenarios.json").read_text(encoding="utf-8"))

memory = build_memory(ROOT)
llm = LLM()
agent = IncidentAgent(memory, llm, HISTORY)

app = FastAPI(title="DejaVu — on-call memory agent")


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


class Question(BaseModel):
    question: str | None = Field(default=None, max_length=2000)


def _get(inc_id: str) -> dict:
    if inc_id not in agent.live:
        raise HTTPException(404, f"unknown incident {inc_id}")
    return agent.live[inc_id]


@app.get("/api/status")
def status():
    return {
        "memory_backend": memory.backend,
        "bank_id": getattr(memory, "bank_id", None),
        "memory_count": memory.count(),
        "llm": llm.models[0] if llm.available else None,
        "history_incidents": len(agent.history),
        "open_incidents": sum(1 for i in agent.live.values() if i["status"] == "open"),
    }


@app.get("/api/scenarios")
def scenarios():
    return SCENARIOS


@app.get("/api/history")
def history():
    return sorted(agent.history.values(), key=lambda h: h.get("opened_at", ""), reverse=True)


@app.post("/api/seed")
def seed():
    """Retain the historical postmortems into memory (idempotent via document_id)."""
    n = 0
    for h in HISTORY:
        memory.retain(postmortem_text(h), context=f"public incident postmortem from {h.get('company', 'another company')}",
                      incident_id=h["id"], service=h["service"], kind="postmortem",
                      timestamp=h.get("resolved_at") or h.get("opened_at"), document_id=h["id"])
        n += 1
    return {"retained": n, "memory_count": memory.count()}


@app.post("/api/incidents")
def open_incident(body: NewIncident):
    return agent.open_incident(body.model_dump())


@app.post("/api/incidents/{inc_id}/triage")
def triage(inc_id: str, memory_on: bool = True):
    _get(inc_id)
    try:
        return agent.triage(inc_id, use_memory=memory_on)
    except Exception as e:
        logging.exception("triage failed")
        raise HTTPException(502, f"triage failed: {e}")


@app.post("/api/incidents/{inc_id}/feedback")
def feedback(inc_id: str, body: Feedback):
    _get(inc_id)
    agent.step_feedback(inc_id, body.step, body.worked, body.note)
    return {"ok": True, "memory_count": memory.count()}


@app.post("/api/incidents/{inc_id}/resolve")
def resolve(inc_id: str, body: Resolution):
    _get(inc_id)
    out = agent.resolve(inc_id, body.model_dump())
    return {**out, "memory_count": memory.count()}


@app.post("/api/insights")
def insights(body: Question):
    return agent.insights(body.question)


@app.get("/api/memories")
def memories(limit: int = 30):
    try:
        return memory.recent(limit)
    except Exception as e:
        raise HTTPException(502, f"could not list memories: {e}")


FRONTEND = ROOT / "frontend"
app.mount("/static", StaticFiles(directory=FRONTEND), name="static")


@app.get("/")
def index():
    return FileResponse(FRONTEND / "index.html")
