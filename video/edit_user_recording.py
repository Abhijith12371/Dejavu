"""Cut the user's own screen recording down to ~5 minutes for YouTube.

Keeps the user's voice and real screen; removes the words that name the event, the waiting,
and blurs the browser tab strip (a tab named the event) and the email in the Marketplace header.
Usage: python video/edit_user_recording.py <input.mkv> <output.mp4>
"""
import subprocess
import sys

SRC, OUT = sys.argv[1], sys.argv[2]

# (start, end, chrome_tabs_visible, email_visible): source times in seconds, cut on word boundaries
SEGMENTS = [
    (1.45, 2.55, True, True),      # "Hello everyone"
    (4.62, 9.70, True, True),      # "we have created a VS Code extension, ... your project's bug memory"
    (10.00, 28.70, True, False),   # what it does: tells what worked last time, tracks commits
    (62.40, 92.80, True, False),   # why it matters for AI agents: they lose context
    (117.60, 124.90, False, False),  # installed; asks to connect this folder
    (125.10, 153.10, False, False),  # connects, learns from the commits
    (206.80, 231.20, True, False),   # Hindsight memory keeps what it learns
    (274.00, 294.10, False, False),  # demo: change the format from CommonJS
    (299.90, 329.50, False, False),  # DejaVu recognises the old bug; fix like last time
    (331.10, 363.70, False, False),  # it found the earlier fix; now, Antigravity
    (395.60, 405.60, False, False),  # installed in Antigravity
    (472.20, 491.70, False, False),  # ask Antigravity: is DejaVu connected?
    (517.10, 525.80, False, False),  # MCP server connected; ask it to make changes
    (637.20, 656.10, False, False),  # Antigravity used DejaVu: checked past bugs before editing
    (708.00, 731.20, False, False),  # honest limit: new bugs; repeats are fixed fast
    (807.50, 824.20, True, True),    # Hindsight memory; thank you
]
FADE = 0.06


def main():
    parts = []
    for i, (a, b, tabs, email) in enumerate(SEGMENTS):
        d = b - a
        v = f"[0:v]trim={a}:{b},setpts=PTS-STARTPTS,fps=30,scale=1920:1080"
        boxes = []
        if tabs:
            boxes.append((0, 0, 1560, 48))     # browser tab strip
        if email:
            boxes.append((960, 112, 400, 44))  # signed-in email in the Marketplace header
        v += f"[v{i}base]"
        chain = [v]
        cur = f"v{i}base"
        for j, (x, y, w, h) in enumerate(boxes):
            chain.append(f"[{cur}]split[{cur}a][{cur}b];[{cur}b]crop={w}:{h}:{x}:{y},gblur=sigma=14[{cur}bl];"
                         f"[{cur}a][{cur}bl]overlay={x}:{y}[v{i}b{j}]")
            cur = f"v{i}b{j}"
        chain.append(f"[{cur}]null[v{i}]")
        parts.append(";".join(chain))
        parts.append(f"[0:a]atrim={a}:{b},asetpts=PTS-STARTPTS,afade=t=in:d={FADE},afade=t=out:st={d - FADE:.3f}:d={FADE}[a{i}]")
    n = len(SEGMENTS)
    parts.append("".join(f"[v{i}][a{i}]" for i in range(n)) + f"concat=n={n}:v=1:a=1[vc][ac]")
    # clean up and lift the voice: cut rumble, gentle noise reduction, level to YouTube loudness
    parts.append("[ac]highpass=f=80,afftdn=nf=-25,loudnorm=I=-15:TP=-1.5:LRA=9,aresample=48000[ao]")
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", SRC, "-filter_complex", ";".join(parts),
           "-map", "[vc]", "-map", "[ao]", "-c:v", "libx264", "-preset", "slow", "-crf", "19", "-pix_fmt", "yuv420p",
           "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-movflags", "+faststart", OUT]
    subprocess.run(cmd, check=True)
    print("total", round(sum(b - a for a, b, *_ in SEGMENTS), 1), "s ->", OUT)


main()
