"""Assemble frames + narration + captions + music bed into video/out/dejavu-demo.mp4.

Usage: python video/assemble.py   (after voice.py and record.py)
"""
import json
import os
import subprocess
import wave
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
# VIDEO=<name> builds a second video from narration_<name>.json into build_<name>/
VID = os.getenv("VIDEO", "").strip()
SUFFIX = f"_{VID}" if VID else ""
BUILD = HERE / f"build{SUFFIX}"
OUT = HERE / "out"
SR = 48000

frames = json.loads((BUILD / "frames.json").read_text(encoding="utf-8"))
marks = json.loads((BUILD / "marks.json").read_text(encoding="utf-8"))


def _apply_cuts():
    """Drop recorded waiting time (marks.json "cuts": [[start, end], ...] in wall-clock seconds)."""
    global frames
    cuts = sorted(marks.get("cuts", []))
    if not cuts:
        return

    def shift(t):
        gone = 0.0
        for a, b in cuts:
            if t >= b:
                gone += b - a
            elif t > a:
                return None
        return t - gone

    frames = [dict(f, t=shift(f["t"])) for f in frames if shift(f["t"]) is not None]
    for m in marks["marks"]:
        m["t"] = shift(m["t"]) if shift(m["t"]) is not None else m["t"]
    marks["end"] = shift(marks["end"]) or marks["end"]
    print(f"cut {sum(b - a for a, b in cuts):.1f}s of waiting")


_apply_cuts()
T0 = frames[0]["t"]
TOTAL = marks["end"] - T0
audio = {m["id"]: json.loads((BUILD / "audio" / f"{m['id']}.json").read_text(encoding="utf-8")) for m in marks["marks"]}
offsets = {m["id"]: m["t"] - T0 for m in marks["marks"]}


# ---------- 1. frame list (variable frame durations) ----------
def frame_list() -> Path:
    p = BUILD / "frames.txt"
    lines = []
    for a, b in zip(frames, frames[1:]):
        lines += [f"file 'frames/{a['f']}'", f"duration {max(b['t'] - a['t'], 0.001):.4f}"]
    last = frames[-1]
    lines += [f"file 'frames/{last['f']}'", f"duration {max(TOTAL - (last['t'] - T0), 0.5):.4f}",
              f"file 'frames/{last['f']}'"]
    p.write_text("\n".join(lines), encoding="utf-8")
    return p


# ---------- 2. captions (ASS, ~7 words per line) ----------
def ts(t: float) -> str:
    h, rem = divmod(max(t, 0), 3600)
    m, s = divmod(rem, 60)
    return f"{int(h)}:{int(m):02d}:{s:05.2f}"


def captions() -> Path:
    head = """[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,Segoe UI Semibold,44,&H00FFFFFF,&H00FFFFFF,&H00000000,&H50000000,0,0,0,0,100,100,0,0,3,14,0,2,200,200,56,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    events = []
    for sid, meta in audio.items():
        base = offsets[sid]
        # Word timings come without punctuation: put the original script tokens back.
        tokens = meta["text"].split()
        words, ti = [], 0
        for w in meta["words"]:
            tok = w["w"]
            while ti < len(tokens):
                cand = tokens[ti]
                ti += 1
                if w["w"].strip(".,?!:;'\"").lower() in cand.lower():
                    tok = cand
                    break
            words.append({**w, "w": tok})
        groups, cur = [], []
        for w in words:
            cur.append(w)
            if len(cur) >= 7 or w["w"].endswith((".", "?", "!", ",")) and len(cur) >= 4:
                groups.append(cur)
                cur = []
        if cur:
            groups.append(cur)
        for i, g in enumerate(groups):
            start = base + g[0]["t"]
            end = base + (groups[i + 1][0]["t"] if i + 1 < len(groups) else g[-1]["t"] + g[-1]["d"] + 0.3)
            text = " ".join(w["w"] for w in g)
            events.append(f"Dialogue: 0,{ts(start)},{ts(end - 0.02)},Cap,,0,0,0,,{text}")
    p = BUILD / "captions.ass"
    p.write_text(head + "\n".join(events) + "\n", encoding="utf-8")
    return p


# ---------- 3. ambient music bed (synthesised, royalty-free) ----------
def music() -> Path:
    n = int(SR * (TOTAL + 1))
    t = np.arange(n) / SR
    chords = [[220.0, 261.63, 329.63], [174.61, 220.0, 261.63], [261.63, 329.63, 392.0], [196.0, 246.94, 293.66]]
    bar = 8.0
    out = np.zeros(n)
    for i in range(int(TOTAL // bar) + 2):
        s0 = int(i * bar * SR)
        seg = np.arange(int((bar + 2) * SR)) / SR
        env = np.minimum(1, seg / 2.5) * np.minimum(1, np.maximum(0, (bar + 2 - seg) / 2.5))
        tone = sum(np.sin(2 * np.pi * f * seg) + 0.3 * np.sin(2 * np.pi * f * 2.003 * seg) for f in chords[i % 4])
        tone += 0.5 * np.sin(2 * np.pi * chords[i % 4][0] / 2 * seg)
        chunk = tone * env
        e = min(n, s0 + len(chunk))
        if s0 < n:
            out[s0:e] += chunk[: e - s0]
    out *= 0.5 + 0.5 * (0.5 + 0.5 * np.sin(2 * np.pi * 0.07 * t))  # slow swell
    fade = np.minimum(1, np.minimum(t / 3, (TOTAL - t) / 4).clip(0))
    out = out * fade
    out = out / np.max(np.abs(out)) * 0.9
    stereo = np.stack([out, np.roll(out, 240)], axis=1)
    p = BUILD / "music.wav"
    with wave.open(str(p), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((stereo * 32767).astype("<i2").tobytes())
    return p


def main():
    OUT.mkdir(exist_ok=True)
    fl, cap, mus = frame_list(), captions(), music()
    ids = list(audio)
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "warning", "-f", "concat", "-safe", "0", "-i", fl.name]
    for sid in ids:
        cmd += ["-i", f"audio/{sid}.mp3"]
    cmd += ["-i", mus.name]
    fc = [f"[0:v]scale=1920:1080:flags=lanczos,fps=30,subtitles={cap.name},format=yuv420p[v]"]
    for i, sid in enumerate(ids, start=1):
        ms = max(0, int(offsets[sid] * 1000))
        fc.append(f"[{i}:a]aresample={SR},adelay={ms}|{ms},apad[a{i}]")
    voices = "".join(f"[a{i}]" for i in range(1, len(ids) + 1))
    fc.append(f"{voices}amix=inputs={len(ids)}:normalize=0:duration=longest,volume=2.4,asplit=2[vo1][vo2]")
    fc.append(f"[{len(ids) + 1}:a]volume=0.06[bg]")
    fc.append("[bg][vo1]sidechaincompress=threshold=0.03:ratio=6:attack=20:release=400[duck]")
    fc.append("[duck][vo2]amix=inputs=2:normalize=0,alimiter=limit=0.95[a]")
    out = OUT / f"dejavu-demo{SUFFIX.replace('_', '-')}.mp4"
    cmd += ["-filter_complex", ";".join(fc), "-map", "[v]", "-map", "[a]", "-t", f"{TOTAL:.2f}",
            "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-c:a", "aac", "-b:a", "192k",
            "-movflags", "+faststart", str(out)]
    subprocess.run(cmd, cwd=BUILD, check=True)
    print(f"wrote {out}  ({TOTAL:.1f}s)")


main()
