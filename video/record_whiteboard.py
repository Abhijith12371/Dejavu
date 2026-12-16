"""Record the DejaVu-on-a-whiteboard-app demo (a second, shorter video).

Run the app with DEJAVU_DATASET=whiteboard on a freshly seeded bank, then:
  VIDEO=whiteboard python video/voice.py
  VIDEO=whiteboard python video/record_whiteboard.py http://localhost:8030
  VIDEO=whiteboard python video/assemble.py
"""
import asyncio
import os
import shutil
import sys

os.environ.setdefault("VIDEO", "whiteboard")
from record import CURSOR_SVG, FRAMES, OVERLAY_CSS, Recorder  # noqa: E402
from playwright.async_api import async_playwright  # noqa: E402

URL = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8030"

HOOK = """<div class="w" style="text-align:center">
 <div class="fx-in fx-mono" style="font-size:20px;color:#8a93a3">a bug you fixed months ago</div>
 <div class="fx-in" style="animation-delay:.5s;margin-top:18px;font-size:52px;font-weight:650;line-height:1.15">
   Fixed once. <span style="color:#f2555a">Forgotten.</span></div>
 <div class="fx-in" style="animation-delay:2.6s;margin-top:14px;font-size:52px;font-weight:650;line-height:1.15">
   Broken again. <span style="color:#f5b544">Start from zero?</span></div>
</div>"""

INTRO = """<div class="w" style="text-align:center">
 <div class="fx-in" style="font-size:96px;color:#f5b544;line-height:1">◐</div>
 <div class="fx-in" style="animation-delay:.3s;font-size:80px;font-weight:700;letter-spacing:-.02em;margin-top:6px">DejaVu</div>
 <div class="fx-in" style="animation-delay:.7s;font-size:30px;color:#cfd5df;margin-top:8px">on a real project: a whiteboard desktop app</div>
 <div class="fx-in fx-k" style="animation-delay:1.4s;margin-top:40px">memory: 9 real bugs this app already had, and how each was fixed</div>
</div>"""

OUTRO = """<div class="w" style="text-align:center">
 <div class="fx-in" style="font-size:72px;font-weight:700"><span style="color:#f5b544">◐</span> DejaVu</div>
 <div class="fx-in" style="animation-delay:.6s;font-size:30px;color:#cfd5df;margin-top:10px">Your project's memory.</div>
 <div class="fx-in" style="animation-delay:1.2s;font-size:30px;color:#cfd5df;margin-top:4px">No bug has to be solved twice.</div>
 <div class="fx-in fx-k" style="animation-delay:2s;margin-top:34px">Hindsight · FastAPI · DeepSeek</div>
</div>"""


async def ask(r, page, key, compare=False):
    await r.point(f'.scn[data-key="{key}"]')
    await r.point("#go-cmp" if compare else "#go-mem")
    if compare:
        await r.wait_brief("#slot-off")
    await r.wait_brief("#slot-on")
    await r.smooth_scroll_to("#compare", ms=900, offset=20)


async def main():
    if FRAMES.exists():
        shutil.rmtree(FRAMES)
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(channel="chrome", headless=True)
        ctx = await browser.new_context(viewport={"width": 1440, "height": 810}, device_scale_factor=4 / 3)
        page = await ctx.new_page()
        await page.goto(URL.rstrip("/") + "/app")
        await page.wait_for_function("document.querySelector('#st-count').textContent.match(/\\d/)")
        await page.add_style_tag(content=OVERLAY_CSS)
        await page.evaluate("(svg)=>{const c=document.createElement('div');c.id='fx-cursor';c.innerHTML=svg;document.body.appendChild(c);}",
                            CURSOR_SVG)
        r = Recorder(page, await ctx.new_cdp_session(page))

        await r.card(HOOK)
        await r.start()
        await r.scene("w01_hook")
        await r.finish_scene(0.3)

        await r.card(INTRO)
        await r.scene("w02_intro")
        await r.hold(4.2)
        await r.card_out()
        await r.point(".tab[data-tab=bank]")
        await page.wait_for_selector("#hist-list .hist", timeout=30_000)
        await r.highlight("#hist-list")
        await r.finish_scene(-0.4)
        await r.highlight("#hist-list", False)
        await r.point(".tab[data-tab=desk]")

        await r.scene("w03_alert")
        await r.point('.scn[data-key="comments403"]')
        await r.highlight("pre.logs")
        await r.hold(2.6)
        await r.highlight("pre.logs", False)
        await r.point("#go-cmp")
        await r.smooth_scroll_to("#go-cmp", ms=900, offset=40)
        await r.wait_brief("#slot-off")
        await r.wait_brief("#slot-on")

        await r.scene("w04_compare")
        await r.smooth_scroll_to("#compare", ms=900, offset=20)
        await r.highlight("#slot-off .summary")
        await r.hold(2.6)
        await r.highlight("#slot-off .summary", False)
        await r.highlight("#slot-on .dv-block")
        await r.hold(3.6)
        await r.highlight("#slot-on .dv-block", False)
        await r.smooth_scroll_to("#slot-on .steps", ms=1300, offset=160)
        await r.finish_scene(0.3)

        await r.smooth_scroll_to(y=0, ms=600)
        await r.scene("w05_esm")
        await ask(r, page, "esm")
        await r.highlight("#slot-on .dv-block")
        await r.finish_scene(0.6)
        await r.highlight("#slot-on .dv-block", False)

        await r.smooth_scroll_to(y=0, ms=600)
        await r.scene("w06_clip")
        await ask(r, page, "clipboard")
        await r.highlight("#slot-on .dv-block")
        await r.finish_scene(0.8)
        await r.highlight("#slot-on .dv-block", False)

        await r.smooth_scroll_to(y=0, ms=600)
        await r.scene("w07_novel")
        await ask(r, page, "blankpng")
        await r.smooth_scroll_to("#evidence", ms=900, offset=300)
        await r.finish_scene(0.4)

        await r.scene("w08_resolve")
        await r.smooth_scroll_to("#resolve-form", ms=900, offset=60)
        await r.point("#fill")
        await r.hold(0.8)
        await r.point("#resolve-form button[type=submit]")
        await page.wait_for_selector("#retained .retained", timeout=120_000)
        await r.smooth_scroll_to("#retained", ms=900, offset=200)
        await r.finish_scene(0.8)

        await r.card(OUTRO)
        await r.scene("w09_outro")
        await r.finish_scene(1.8)
        await r.stop()
        await browser.close()
    print(f"frames: {len(r.frames)}  length: {r.frames[-1]['t'] - r.frames[0]['t']:.1f}s")


asyncio.run(main())
