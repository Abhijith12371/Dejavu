"""Short silent clip: DejaVu is live on the VS Code Marketplace, and how to install it.

Uses the walkthrough screen recording (no voice), with title cards and step captions.
Usage: python video/live_promo.py <recording.mkv> <output.mp4>
"""
import os
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw, ImageFont

SRC, OUT = sys.argv[1], sys.argv[2]
HERE = os.path.dirname(os.path.abspath(__file__))
ICON = os.path.join(HERE, "..", "vscode-extension", "media", "icon.png")
FONT_B = "C:/Windows/Fonts/segoeuib.ttf"
FONT = "C:/Windows/Fonts/segoeui.ttf"
W, H = 1920, 1080
BG = (13, 17, 23)
GOLD = (245, 179, 66)
TMP = tempfile.mkdtemp()

# (start, end, speed, browser_on_screen, caption)
CLIPS = [
    (2.0, 7.5, 1, True, "DejaVu is live on the VS Code Marketplace"),
    (105.5, 110.6, 1.5, True, "Click Install"),
    (110.6, 117.6, 2, False, "It installs straight into VS Code"),
    (117.6, 127.0, 1.5, False, "Open your project and click Connect"),
    (128.7, 153.1, 3, False, "DejaVu learns your past bug fixes from git"),
]


def font(path, size):
    return ImageFont.truetype(path, size)


def card(name, lines, icon=True):
    im = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(im)
    y = 250
    if icon:
        ic = Image.open(ICON).convert("RGBA").resize((220, 220))
        im.paste(ic, ((W - 220) // 2, 170), ic)
        y = 450
    for text, size, color, bold in lines:
        f = font(FONT_B if bold else FONT, size)
        w = d.textlength(text, font=f)
        d.text(((W - w) / 2, y), text, font=f, fill=color)
        y += int(size * 1.45)
    p = os.path.join(TMP, name + ".png")
    im.save(p)
    return p


def caption(name, text):
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    f = font(FONT_B, 52)
    w = d.textlength(text, font=f)
    x0, y0 = (W - w) / 2 - 36, H - 190
    d.rounded_rectangle((x0, y0, x0 + w + 72, y0 + 100), radius=22, fill=(10, 12, 16, 225))
    d.rectangle((x0, y0 + 20, x0 + 8, y0 + 80), fill=GOLD + (255,))
    d.text((x0 + 36, y0 + 16), text, font=f, fill=(255, 255, 255, 255))
    p = os.path.join(TMP, name + ".png")
    im.save(p)
    return p


def blur(src, label, x, y, w, h, out):
    """Blur one box of the picture in stream [src], giving [out]."""
    return (f"[{src}]split[{label}a][{label}b];[{label}b]crop={w}:{h}:{x}:{y},gblur=sigma=14[{label}c];"
            f"[{label}a][{label}c]overlay={x}:{y}[{out}]")


def main():
    intro = card("intro", [("DejaVu: your project's bug memory", 76, (255, 255, 255), True),
                           ("Now live on the VS Code Marketplace", 52, GOLD, False)])
    outro = card("outro", [("Get it free", 76, (255, 255, 255), True),
                           ('VS Code  >  Extensions  >  search "DejaVu"', 52, GOLD, False),
                           ("Works with Antigravity, Cursor and Claude Code too", 40, (170, 180, 195), False)])
    inputs = ["-loop", "1", "-t", "3", "-i", intro, "-i", SRC]
    for i, c in enumerate(CLIPS):
        inputs += ["-i", caption(f"cap{i}", c[4])]
    inputs += ["-loop", "1", "-t", "4", "-i", outro]
    # input indexes: 0 intro, 1 recording, 2.. captions, last outro
    outro_idx = 2 + len(CLIPS)
    parts = ["[0:v]fps=30,format=yuv420p,fade=t=out:st=2.6:d=0.4[s0]"]
    names = ["s0"]
    for i, (a, b, speed, browser, _) in enumerate(CLIPS):
        base = f"[1:v]trim={a}:{b},setpts=(PTS-STARTPTS)/{speed},fps=30,scale={W}:{H},format=yuv420p"
        cur = f"r{i}"
        if browser:  # hide the browser tabs and the signed-in email
            parts.append(f"{base}[b{i}]")
            parts.append(blur(f"b{i}", f"t{i}", 0, 0, 1560, 48, f"u{i}"))
            parts.append(blur(f"u{i}", f"e{i}", 960, 112, 400, 44, cur))
        else:
            parts.append(f"{base}[{cur}]")
        d = (b - a) / speed
        parts.append(f"[{cur}][{2 + i}:v]overlay=0:0:shortest=0,trim=0:{d:.3f},"
                     f"fade=t=in:d=0.25,fade=t=out:st={d - 0.25:.3f}:d=0.25[s{i + 1}]")
        names.append(f"s{i + 1}")
    parts.append(f"[{outro_idx}:v]fps=30,format=yuv420p,fade=t=in:d=0.4[s{len(names)}]")
    names.append(f"s{len(names)}")
    parts.append("".join(f"[{n}]" for n in names) + f"concat=n={len(names)}:v=1:a=0[v]")
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", *inputs,
           "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
           "-filter_complex", ";".join(parts), "-map", "[v]", "-map", f"{outro_idx + 1}:a", "-shortest",
           "-c:v", "libx264", "-preset", "slow", "-crf", "19", "-pix_fmt", "yuv420p",
           "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", OUT]
    subprocess.run(cmd, check=True)
    total = 3 + 4 + sum((b - a) / s for a, b, s, *_ in CLIPS)
    print(f"total {total:.1f} s -> {OUT}")


main()
