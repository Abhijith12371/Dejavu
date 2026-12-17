"""Build the 2-5 minute submission video: new intro + the recorded demo + learning curve + VS Code + outro.

Usage (after `VIDEO=submission python video/voice.py` and the frames in build_submission/img):
    python video/submission.py  ->  video/out/dejavu-submission.mp4
"""
import json
import subprocess
import wave
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
B = HERE / "build_submission"
IMG, AUD, PARTS = B / "img", B / "audio", B / "parts"
OUT = HERE / "out"
SR, FPS = 48000, 30
LEAD, TAIL = 0.6, 1.0


def run(cmd, cwd=None):
    subprocess.run(cmd, check=True, cwd=cwd)


def meta(sid):
    return json.loads((AUD / f"{sid}.json").read_text(encoding="utf-8"))


def ts(t):
    h, rem = divmod(max(t, 0), 3600)
    m, s = divmod(rem, 60)
    return f"{int(h)}:{int(m):02d}:{s:05.2f}"


HEAD = """[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,Segoe UI Semibold,44,&H00FFFFFF,&H00FFFFFF,&H00000000,&H50000000,0,0,0,0,100,100,0,0,3,14,0,2,200,200,56,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""


def captions(m, name):
    tokens, words, ti = m["text"].split(), [], 0
    for w in m["words"]:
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
    ev = []
    for i, g in enumerate(groups):
        start = LEAD + g[0]["t"]
        end = LEAD + (groups[i + 1][0]["t"] if i + 1 < len(groups) else g[-1]["t"] + g[-1]["d"] + 0.3)
        ev.append(f"Dialogue: 0,{ts(start)},{ts(end - 0.02)},Cap,,0,0,0,,{' '.join(w['w'] for w in g)}")
    p = PARTS / f"{name}.ass"
    p.write_text(HEAD + "\n".join(ev) + "\n", encoding="utf-8")
    return p


def music(seconds, name):
    n = int(SR * seconds)
    t = np.arange(n) / SR
    chords = [[220.0, 261.63, 329.63], [174.61, 220.0, 261.63], [261.63, 329.63, 392.0], [196.0, 246.94, 293.66]]
    bar, out = 8.0, np.zeros(n)
    for i in range(int(seconds // bar) + 2):
        s0 = int(i * bar * SR)
        seg = np.arange(int((bar + 2) * SR)) / SR
        env = np.minimum(1, seg / 2.5) * np.minimum(1, np.maximum(0, (bar + 2 - seg) / 2.5))
        tone = sum(np.sin(2 * np.pi * f * seg) + 0.3 * np.sin(2 * np.pi * f * 2.003 * seg) for f in chords[i % 4])
        chunk = tone * env
        e = min(n, s0 + len(chunk))
        if s0 < n:
            out[s0:e] += chunk[: e - s0]
    fade = np.minimum(1, np.minimum(t / 1.5, (seconds - t) / 1.5).clip(0))
    out = out * fade / (np.max(np.abs(out)) or 1) * 0.9
    p = PARTS / f"{name}_music.wav"
    with wave.open(str(p), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        st = np.stack([out, np.roll(out, 240)], axis=1)
        w.writeframes((st * 32767).astype("<i2").tobytes())
    return p


def part(name, sid, shots):
    """shots: [(image, start_seconds_in_voice)]; each image holds until the next one."""
    m = meta(sid)
    total = LEAD + m["duration"] + TAIL
    cap, mus = captions(m, name), music(total, name)
    starts = [0.0] + [LEAD + s for _, s in shots[1:]]
    durs = [(starts[i + 1] if i + 1 < len(starts) else total) - starts[i] for i in range(len(starts))]
    clips = []
    for i, ((img, _), d) in enumerate(zip(shots, durs)):
        frames = max(1, round(d * FPS))
        clip = PARTS / f"{name}_{i}.mp4"
        # slow push-in so stills don't feel frozen
        z = f"zoompan=z='1+0.035*on/{frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s=1920x1080:fps={FPS}"
        run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-loop", "1", "-i", str(IMG / img),
             "-vf", f"scale=3840:2160:flags=lanczos,{z},format=yuv420p", "-frames:v", str(frames),
             "-c:v", "libx264", "-preset", "medium", "-crf", "18", str(clip)])
        clips.append(clip)
    lst = PARTS / f"{name}_list.txt"
    lst.write_text("".join(f"file '{c.name}'\n" for c in clips), encoding="utf-8")
    ms = int(LEAD * 1000)
    out = PARTS / f"{name}.mp4"
    fc = (f"[0:v]subtitles={cap.name},format=yuv420p[v];"
          f"[1:a]aresample={SR},adelay={ms}|{ms},apad,volume=2.4,asplit=2[vo1][vo2];"
          f"[2:a]volume=0.06[bg];[bg][vo1]sidechaincompress=threshold=0.03:ratio=6:attack=20:release=400[duck];"
          f"[duck][vo2]amix=inputs=2:normalize=0,alimiter=limit=0.95[a]")
    run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", lst.name,
         "-i", str(AUD / f"{sid}.mp3"), "-i", mus.name, "-filter_complex", fc, "-map", "[v]", "-map", "[a]",
         "-t", f"{total:.2f}", "-r", str(FPS), "-c:v", "libx264", "-preset", "medium", "-crf", "18",
         "-c:a", "aac", "-b:a", "192k", "-ar", str(SR), "-ac", "2", out.name], cwd=PARTS)
    print(f"{name}: {total:.1f}s")
    return out


REC = Path(r"C:/Users/abhij/AppData/Local/Temp/claude/s/313070124194/scratchpad/rec.mp4")


def vpart(name, sid, pieces):
    """pieces: [(src_start, src_end, weight, crop_y)]; real screen footage sped up to fit the narration."""
    m = meta(sid)
    total = LEAD + m["duration"] + TAIL
    cap, mus = captions(m, name), music(total, name)
    wsum = sum(p[2] for p in pieces)
    clips = []
    for i, (a, b, w, y) in enumerate(pieces):
        out_d = total * w / wsum
        clip = PARTS / f"{name}_{i}.mp4"
        run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-ss", str(a), "-t", str(b - a), "-i", str(REC),
             "-vf", f"crop=1240:698:0:{y},scale=1920:1080:flags=lanczos,setpts=PTS*{out_d / (b - a):.5f},fps={FPS},format=yuv420p",
             "-an", "-t", f"{out_d:.3f}", "-c:v", "libx264", "-preset", "medium", "-crf", "18", str(clip)])
        clips.append(clip)
    lst = PARTS / f"{name}_list.txt"
    lst.write_text("".join(f"file '{c.name}'\n" for c in clips), encoding="utf-8")
    ms = int(LEAD * 1000)
    out = PARTS / f"{name}.mp4"
    fc = (f"[0:v]subtitles={cap.name},format=yuv420p[v];"
          f"[1:a]aresample={SR},adelay={ms}|{ms},apad,volume=2.4,asplit=2[vo1][vo2];"
          f"[2:a]volume=0.06[bg];[bg][vo1]sidechaincompress=threshold=0.03:ratio=6:attack=20:release=400[duck];"
          f"[duck][vo2]amix=inputs=2:normalize=0,alimiter=limit=0.95[a]")
    run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", lst.name,
         "-i", str(AUD / f"{sid}.mp3"), "-i", mus.name, "-filter_complex", fc, "-map", "[v]", "-map", "[a]",
         "-t", f"{total:.2f}", "-r", str(FPS), "-c:v", "libx264", "-preset", "medium", "-crf", "18",
         "-c:a", "aac", "-b:a", "192k", "-ar", str(SR), "-ac", "2", out.name], cwd=PARTS)
    print(f"{name}: {total:.1f}s")
    return out


def word_time(sid, word, nth=1):
    seen = 0
    for w in meta(sid)["words"]:
        if w["w"].strip(".,").lower() == word.lower():
            seen += 1
            if seen == nth:
                return w["t"]
    raise KeyError(word)


def main():
    PARTS.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(exist_ok=True)
    parts = [
        part("p1_intro", "a_intro", [("intro.png", 0)]),
        HERE / "out" / "dejavu-demo.mp4",
        part("p3_curve", "c_curve", [("curve.png", 0)]),
        vpart("p4_install", "d_v1", [(0, 24, 1, 0)]),
        vpart("p5_learn", "d_v2", [(40, 176, 3, 0), (176, 186, 1.2, 0)]),
        vpart("p6_change", "d_v3", [(196, 216, 1, 200)]),
        vpart("p7_warn", "d_v4", [(216, 238, 1, 200), (238, 252, 2.2, 200)]),
        vpart("p8_fix", "d_v5", [(254, 266, 1, 200), (266, 296, 1.6, 200), (296, 306, 0.6, 200)]),
        part("p6_outro", "e_outro", [("outro.png", 0)]),
    ]
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error"]
    for p in parts:
        cmd += ["-i", str(p)]
    norm = "".join(f"[{i}:v]scale=1920:1080,fps={FPS},format=yuv420p,setsar=1[v{i}];[{i}:a]aresample={SR},"
                   f"aformat=channel_layouts=stereo[a{i}];" for i in range(len(parts)))
    cat = "".join(f"[v{i}][a{i}]" for i in range(len(parts))) + f"concat=n={len(parts)}:v=1:a=1[v][a]"
    out = OUT / "dejavu-submission.mp4"
    cmd += ["-filter_complex", norm + cat, "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "slow",
            "-crf", "18", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(out)]
    run(cmd)
    print("wrote", out)


main()
