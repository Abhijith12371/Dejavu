"""Seed the Hindsight bank with 6 months of synthetic incident postmortems.

Usage:  python -m scripts.seed
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

from backend.agent import postmortem_text  # noqa: E402
from backend.memory import build_memory  # noqa: E402

history = json.loads((ROOT / "data" / "incidents.json").read_text(encoding="utf-8"))
mem = build_memory(ROOT)
print(f"Memory backend: {mem.backend}")
for h in history:
    mem.retain(postmortem_text(h), context="incident postmortem", incident_id=h["id"], service=h["service"],
               kind="postmortem", timestamp=h["resolved_at"], document_id=h["id"])
    print(f"  retained {h['id']}  {h['title']}")
print(f"Done. Memories in bank: {mem.count()}")
