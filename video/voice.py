"""Generate one narration clip + word timings per segment with edge-tts.

Usage: python video/voice.py   ->  video/build/audio/<id>.mp3 and <id>.json
"""
import asyncio
import json
import os
import subprocess
from pathlib import Path

import edge_tts

HERE = Path(__file__).resolve().parent
# VIDEO=<name> builds a second video from narration_<name>.json into build_<name>/
VID = os.getenv("VIDEO", "").strip()
SUFFIX = f"_{VID}" if VID else ""
OUT = HERE / f"build{SUFFIX}" / "audio"
VOICE = "en-US-AndrewNeural"
RATE = "+4%"


def duration(path: Path) -> float:
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                       capture_output=True, text=True, check=True)
    return float(r.stdout.strip())


async def synth(seg: dict) -> dict:
    mp3 = OUT / f"{seg['id']}.mp3"
    words = []
    comm = edge_tts.Communicate(seg["text"], VOICE, rate=RATE, boundary="WordBoundary")
    with open(mp3, "wb") as f:
        async for chunk in comm.stream():
            if chunk["type"] == "audio":
                f.write(chunk["data"])
            elif chunk["type"] == "WordBoundary":
                words.append({"t": chunk["offset"] / 1e7, "d": chunk["duration"] / 1e7, "w": chunk["text"]})
    meta = {"id": seg["id"], "text": seg["text"], "duration": duration(mp3), "words": words}
    (OUT / f"{seg['id']}.json").write_text(json.dumps(meta, indent=1), encoding="utf-8")
    return meta


async def main():
    OUT.mkdir(parents=True, exist_ok=True)
    segs = json.loads((HERE / f"narration{SUFFIX}.json").read_text(encoding="utf-8"))
    total = 0.0
    for s in segs:
        m = await synth(s)
        total += m["duration"]
        print(f"{m['id']:14s} {m['duration']:5.1f}s  words={len(m['words'])}")
    print(f"total narration {total:.1f}s")


asyncio.run(main())
