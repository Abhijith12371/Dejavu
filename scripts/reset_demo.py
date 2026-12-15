"""Give a clean demo: DELETE the configured Hindsight bank and re-seed it with the 12 historical postmortems.

Everything taught during a previous run (resolved scenarios, step feedback) is permanently removed.
Usage:  python scripts/reset_demo.py --yes
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

from backend.agent import postmortem_text  # noqa: E402
from backend.memory import HindsightMemory, build_memory  # noqa: E402

if "--yes" not in sys.argv:
    sys.exit("This permanently deletes the Hindsight bank in .env and re-seeds it. Re-run with --yes.")

mem = build_memory(ROOT)
if isinstance(mem, HindsightMemory):
    print(f"Deleting bank {mem.bank_id} …")
    try:
        mem.client.delete_bank(mem.bank_id)
    except Exception as e:
        print(f"  (delete skipped: {e})")
    mem.ensure_bank()
else:
    mem.path.unlink(missing_ok=True)
    mem.items = []

for h in json.loads((ROOT / "data" / "incidents.json").read_text(encoding="utf-8")):
    mem.retain(postmortem_text(h), context="incident postmortem", incident_id=h["id"], service=h["service"],
               kind="postmortem", timestamp=h["resolved_at"], document_id=h["id"])
    print(f"  retained {h['id']}")
print(f"Clean demo bank ready. Memories: {mem.count()}  (restart the server)")
