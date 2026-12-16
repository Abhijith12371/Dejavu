"""Prove DejaVu gets smarter: the same 9 new problems, answered as memory grows.

The project's bug history (data/whiteboard/incidents.json, 9 real fixes) is taught to an empty Hindsight bank in
stages: 0, 3, 6 and 9 bugs learned, in the order they happened. After each stage DejaVu triages the same 9 test
problems (data/whiteboard/curve_tests.json). None of them is in memory word for word: they are new problems whose
cause matches a past bug, plus one problem nothing in memory explains.

Scored per stage:
  right_fix   recurring problems where DejaVu cited the past bug with the same cause
  backed      share of recommended steps backed by memory rather than generic advice
  honest      the new problem gets no false "seen before"
Writes data/learning_curve.json, shown in the app's Insights tab and on the homepage.

Usage:  python -m scripts.learning_curve      (fresh bank each run; ~10 minutes)
"""
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")
os.environ["HINDSIGHT_BANK_ID"] = f"dejavu-curve-{int(time.time())}"

from backend.agent import IncidentAgent, postmortem_text  # noqa: E402
from backend.llm import LLM  # noqa: E402
from backend.memory import build_memory  # noqa: E402

BUGS = json.loads((ROOT / "data" / "whiteboard" / "incidents.json").read_text(encoding="utf-8"))
TESTS = json.loads((ROOT / "data" / "whiteboard" / "curve_tests.json").read_text(encoding="utf-8"))
STAGES = [0, 3, 6, 9]


def wait_indexed(mem, bugs, tries=12):
    """Hindsight processes retained text in the background; wait until each new bug can be recalled."""
    for b in bugs:
        for _ in range(tries):
            if any(m.incident_id == b["id"] for m in mem.recall(b["title"], limit=8)):
                break
            time.sleep(5)
        else:
            print(f"   (warning: {b['id']} not recallable yet)")


def main():
    mem = build_memory(ROOT)
    print("bank:", os.environ["HINDSIGHT_BANK_ID"], "backend:", getattr(mem, "backend", "?"))
    agent = IncidentAgent(mem, LLM(), [])
    stages, learned = [], 0
    for n in STAGES:
        for b in BUGS[learned:n]:
            mem.retain(postmortem_text(b), context="bug fix learned from the project's git history",
                       incident_id=b["id"], service=b["service"], kind="postmortem",
                       timestamp=b.get("resolved_at") or b.get("opened_at"), document_id=b["id"])
            agent.history[b["id"]] = b
        wait_indexed(mem, BUGS[learned:n])
        learned = n

        def run(t):
            inc = agent.open_incident(t)
            for attempt in range(3):
                try:
                    return t, agent.triage(inc["id"], use_memory=True)["brief"]
                except Exception as e:  # one flaky call must not sink the experiment
                    print(f"   retry {t['key']}: {e}")
                    time.sleep(5)
            return t, {"deja_vu": [], "recommended_steps": [], "confidence": 0}

        with ThreadPoolExecutor(max_workers=3) as pool:
            results = list(pool.map(run, TESTS))
        rows, right, rec, steps, backed, honest = [], 0, 0, 0, 0, True
        for t, b in results:
            cited = [d["incident_id"] for d in b.get("deja_vu", [])]
            ok = (t["expect"] in cited) if t["expect"] else not cited
            if t["expect"]:
                rec += 1
                right += ok
            else:
                honest = ok
            st = b.get("recommended_steps", [])
            steps += len(st)
            backed += sum(1 for s in st if s.get("evidence") and not str(s["evidence"]).lower().startswith("generic"))
            rows.append({"key": t["key"], "title": t["title"], "expect": t["expect"], "cited": cited, "ok": ok,
                         "confidence": b.get("confidence", 0)})
        stage = {"bugs_learned": n, "right_fix": right, "recurring": rec,
                 "backed_pct": round(100 * backed / steps) if steps else 0,
                 "avg_confidence": round(sum(r["confidence"] for r in rows) / len(rows)),
                 "honest_on_new": honest, "tests": rows}
        stages.append(stage)
        print(f"stage {n} bugs: right fix {right}/{rec}, steps from memory {stage['backed_pct']}%, "
              f"confidence {stage['avg_confidence']}, honest on new problem: {honest}")

    out = {"project": "Whiteboard desktop app", "bank": os.environ["HINDSIGHT_BANK_ID"],
           "ran_at": datetime.now(timezone.utc).isoformat(), "total_bugs": len(BUGS), "tests": len(TESTS),
           "stages": stages}
    (ROOT / "data" / "learning_curve.json").write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")
    print("wrote data/learning_curve.json")


if __name__ == "__main__":
    main()
