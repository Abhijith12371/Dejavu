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
    # (start, end, chrome_tabs_visible, email_visible, speed): speed > 1 = a silent stretch, sped up
    (1.45, 2.55, True, True, 1),       # "Hello everyone"
    (4.62, 9.70, True, True, 1),       # "we have created a VS Code extension, ... your project's bug memory"
    (10.00, 22.10, True, True, 1),     # what it does: tells what worked last time
    (62.40, 69.40, True, True, 1),     # useful with AI agents like Antigravity, Codex, Claude Code
    (105.00, 111.90, True, True, 1),   # "let's just install this extension"
    (111.90, 117.60, False, False, 4),   # installing (silent, sped up)
    (117.60, 127.00, False, False, 1),   # installed; click Connect
    (128.70, 153.10, False, False, 1),   # connected; learns from the commits
    (206.80, 215.00, True, False, 1),    # Hindsight memory keeps what it learns
    (274.00, 280.60, False, False, 1),   # "for the demo purpose ..."
    (286.50, 294.10, False, False, 1),   # change the format from CommonJS to ES
    (299.90, 315.10, False, False, 1),   # DejaVu recognises the old bug
    (321.10, 329.50, False, False, 1),   # fix like last time
    (331.10, 336.70, False, False, 1),   # it went through my earlier commits
    (348.10, 363.20, False, False, 1),   # suggested the fix; now Antigravity: go to extensions
    (368.10, 371.50, False, False, 1),   # "here I can upload it as a VSIX"
    (371.50, 375.50, False, False, 4),   # (silent)
    (375.50, 377.10, False, False, 1),   # "let me just upload it"
    (377.10, 385.70, False, False, 4),   # picking the file (silent, sped up)
    (387.85, 392.80, False, False, 1),   # Antigravity installs it
    (392.80, 395.70, False, False, 6),   # (silent)
    (395.70, 405.60, False, False, 1),   # installed in Antigravity
    (449.70, 455.90, False, False, 1),   # connect the repo in Antigravity
    (472.20, 488.40, False, False, 1),   # "is DejaVu connected?"
    (517.10, 537.20, False, False, 1),   # MCP server connected; the prompt: "update the website ..."
    (539.50, 544.60, False, False, 1),   # "... and it will help if needed"
    (544.60, 561.00, False, False, 16),  # Antigravity working, using DejaVu (sped up)
    (561.00, 571.60, False, False, 1),   # why it helps agents: no re-reading the whole repo again and again
    (571.60, 580.00, False, False, 16),
    (580.00, 585.60, False, False, 1),   # it doesn't have to remember every bug it faced
    (585.60, 592.70, False, False, 16),
    (592.70, 601.50, False, False, 1),   # agents keep forgetting the context of what they built
    (601.50, 605.60, False, False, 16),
    (605.60, 618.70, False, False, 1),   # long hours, big context: that's when DejaVu helps
    (618.70, 637.20, False, False, 16),
    (637.20, 656.10, False, False, 1),   # what it changed; checked past bugs before editing
    (666.70, 669.40, False, False, 1),   # "let us see what DejaVu has done"
    (694.60, 704.40, True, False, 1),    # the updated website
    (704.40, 708.00, True, False, 6),    # (silent)
    (708.00, 714.40, False, False, 1),   # honest limit: new bugs
    (725.50, 731.20, False, False, 1),   # repeats are fixed fast
    (819.20, 824.20, True, True, 1),     # thank you
]
FADE = 0.06


def main():
    parts = []
    for i, (a, b, tabs, email, speed) in enumerate(SEGMENTS):
        d = (b - a) / speed
        v = f"[0:v]trim={a}:{b},setpts=(PTS-STARTPTS)/{speed},fps=30,scale=1920:1080"
        boxes = []
        if tabs:
            boxes.append((0, 0, 1560, 48))     # browser tab strip
        if email:
            boxes.append((960, 112, 400, 44))  # signed-in email in the Marketplace header
        if speed >= 8:  # tell viewers this part is fast-forwarded
            v += (",drawtext=fontfile='C\\:/Windows/Fonts/arialbd.ttf':text='Antigravity working  >>  sped up {}x':"
                  "fontsize=44:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=18:x=(w-tw)/2:y=h-140").format(speed)
        v += f"[v{i}base]"
        chain = [v]
        cur = f"v{i}base"
        for j, (x, y, w, h) in enumerate(boxes):
            chain.append(f"[{cur}]split[{cur}a][{cur}b];[{cur}b]crop={w}:{h}:{x}:{y},gblur=sigma=14[{cur}bl];"
                         f"[{cur}a][{cur}bl]overlay={x}:{y}[v{i}b{j}]")
            cur = f"v{i}b{j}"
        chain.append(f"[{cur}]null[v{i}]")
        parts.append(";".join(chain))
        if speed == 1:
            parts.append(f"[0:a]atrim={a}:{b},asetpts=PTS-STARTPTS,afade=t=in:d={FADE},afade=t=out:st={d - FADE:.3f}:d={FADE}[a{i}]")
        else:  # a silent wait: keep it quiet while the picture plays faster
            parts.append(f"anullsrc=r=48000:cl=stereo,atrim=0:{d:.3f},aformat=sample_fmts=fltp[a{i}]")
    n = len(SEGMENTS)
    parts.append("".join(f"[v{i}][a{i}]" for i in range(n)) + f"concat=n={n}:v=1:a=1[vc][ac]")
    # clean up and lift the voice: cut rumble, gentle noise reduction, level to YouTube loudness
    parts.append("[ac]highpass=f=80,afftdn=nf=-25,loudnorm=I=-15:TP=-1.5:LRA=9,aresample=48000[ao]")
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", SRC, "-filter_complex", ";".join(parts),
           "-map", "[vc]", "-map", "[ao]", "-c:v", "libx264", "-preset", "slow", "-crf", "19", "-pix_fmt", "yuv420p",
           "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-movflags", "+faststart", OUT]
    subprocess.run(cmd, check=True)
    print("total", round(sum((b - a) / sp for a, b, _, _, sp in SEGMENTS), 1), "s ->", OUT)


main()
