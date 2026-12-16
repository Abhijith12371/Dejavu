"""Record the "connect your repo" demo: homepage -> connect -> learn -> new commit picked up -> break -> answer.

Needs: a throwaway git repo to connect (REPO_PATH) that you may commit to, and a server on a fresh bank
with a short poll interval, e.g.
  DEJAVU_POLL_SECONDS=15 HINDSIGHT_BANK_ID=<fresh> uvicorn backend.app:app --port 8050
Then:
  VIDEO=repo python video/voice.py
  VIDEO=repo python video/record_repo.py http://localhost:8050 <REPO_PATH>
  VIDEO=repo python video/assemble.py
Slow waits (reading commits, the poll, the LLM) are cut out of the final video by assemble.py.
"""
import asyncio
import os
import shutil
import subprocess
import sys
from pathlib import Path

os.environ.setdefault("VIDEO", "repo")
from record import CURSOR_SVG, FRAMES, OVERLAY_CSS, Recorder  # noqa: E402
from playwright.async_api import async_playwright  # noqa: E402

URL = (sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8050").rstrip("/")
REPO = Path(sys.argv[2]) if len(sys.argv) > 2 else None
COMMIT_MSG = "Upgrade vite-plugin-electron to 0.29 and build main process as ES modules"

HOOK = """<div class="w" style="text-align:center">
 <div class="fx-in" style="font-size:54px;font-weight:650;line-height:1.2">Fixed once.<br><span style="color:#f2555a">Forgotten.</span></div>
 <div class="fx-in" style="animation-delay:2.4s;margin-top:26px;font-size:30px;color:#cfd5df">
   <span style="color:#f5b544">◐ DejaVu</span> remembers every bug you fixed.</div>
</div>"""

PUSH = """<div class="w" style="max-width:980px">
 <div class="fx-in fx-k">a developer pushes a new commit</div>
 <div class="fx-in fx-mono" style="animation-delay:.4s;margin-top:18px;font-size:19px;line-height:1.7;color:#cfd5df;background:#0b0d11;border:1px solid #242b37;border-radius:10px;padding:20px 24px">
  <span style="color:#8a93a3">$</span> git commit -m "Upgrade vite-plugin-electron to 0.29 and build<br>&nbsp;&nbsp;main process as ES modules"<br>
  <span style="color:#8a93a3">$</span> git push<br>
  <span style="color:#3ecf8e">✓ pushed</span> &nbsp;<span style="color:#8a93a3">· nobody tells DejaVu</span></div>
</div>"""

OUTRO = """<div class="w" style="text-align:center">
 <div class="fx-in" style="font-size:72px;font-weight:700"><span style="color:#f5b544">◐</span> DejaVu</div>
 <div class="fx-in" style="animation-delay:.6s;font-size:30px;color:#cfd5df;margin-top:10px">Connect your repo once.</div>
 <div class="fx-in" style="animation-delay:1.2s;font-size:30px;color:#cfd5df;margin-top:4px">Never solve the same bug twice.</div>
 <div class="fx-in fx-k" style="animation-delay:2s;margin-top:34px">Hindsight · FastAPI · DeepSeek</div>
</div>"""

LOGS = ("A JavaScript error occurred in the main process\nUncaught Exception:\n"
        "SyntaxError: Named export 'BrowserWindow' not found. The requested module 'electron' is a CommonJS module\n"
        "    at file:///C:/Users/.../resources/app.asar/dist-electron/main.js:1")


async def inject(page):
    await page.add_style_tag(content=OVERLAY_CSS)
    await page.evaluate("(svg)=>{if(!document.getElementById('fx-cursor')){const c=document.createElement('div');"
                        "c.id='fx-cursor';c.innerHTML=svg;document.body.appendChild(c);}}", CURSOR_SVG)


def make_commit():
    vite = REPO / "vite.config.ts"
    text = vite.read_text(encoding="utf-8") if vite.exists() else ""
    vite.write_text(text + "\n// electron main: build.lib.formats = ['es'] (vite-plugin-electron 0.29)\n", encoding="utf-8")
    subprocess.run(["git", "add", "vite.config.ts"], cwd=REPO, check=True)
    subprocess.run(["git", "-c", "user.name=Demo Dev", "-c", "user.email=demo@example.invalid", "commit", "-q",
                    "-m", COMMIT_MSG, "-m", "Smaller bundle: the plugin now emits ESM for the main process by default."],
                   cwd=REPO, check=True)


async def main():
    if REPO is None or not (REPO / ".git").exists():
        sys.exit("usage: record_repo.py <app_url> <path to a throwaway git repo>")
    if FRAMES.exists():
        shutil.rmtree(FRAMES)
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(channel="chrome", headless=True)
        ctx = await browser.new_context(viewport={"width": 1440, "height": 810}, device_scale_factor=4 / 3)
        page = await ctx.new_page()
        await page.goto(URL + "/")
        await inject(page)
        r = Recorder(page, await ctx.new_cdp_session(page))

        await r.card(HOOK)
        await r.start()
        await r.scene("r01_hook")
        await r.finish_scene(0.2)

        # homepage
        await r.card_out()
        await r.scene("r02_home")
        await r.hold(1.2)
        await r.scroll_by(900, 4200)
        await r.hold(0.8)
        await r.smooth_scroll_to(y=0, ms=900)
        await r.point(".cta .btn.primary", click=False)
        await r.finish_scene(-0.6)
        await r.point(".cta .btn.primary")
        await page.wait_for_selector("#st-count")
        await page.wait_for_function("document.querySelector('#st-count').textContent.match(/\\d/)")
        await inject(page)

        # connect
        await r.scene("r03_connect")
        await r.point(".tab[data-tab=repos]")
        await r.point("#repo-form input[name=source]")
        await page.locator("#repo-form input[name=source]").type(str(REPO), delay=18)
        await page.locator("#repo-form input[name=backfill]").fill("2")
        await r.point("#repo-form button[type=submit]")
        await r.finish_scene(0.2)
        await r.skip_wait(page.wait_for_function(
            "(()=>{const c=document.querySelector('.repo-card');return c && !c.querySelector('.spinner')"
            " && c.querySelectorAll('li.commit').length>=2})()", timeout=300_000))
        await r.hold(0.6)

        # what it learned
        await r.scene("r04_learn")
        await r.highlight(".repo-stats")
        await r.hold(2.6)
        await r.highlight(".repo-stats", False)
        await r.highlight("li.commit.k-bugfix")
        await r.smooth_scroll_to("li.commit.k-bugfix", ms=1200, offset=200)
        await r.finish_scene(0.4)
        await r.highlight("li.commit.k-bugfix", False)
        await r.smooth_scroll_to(y=0, ms=700)

        # a new commit lands; DejaVu picks it up by itself
        await r.card(PUSH)
        await r.scene("r05_push")
        make_commit()
        await r.finish_scene(0.4)
        await r.card_out()
        await r.skip_wait(page.wait_for_function(
            "(()=>{const c=document.querySelector('.repo-card');return c && !c.querySelector('.spinner')"
            " && c.querySelectorAll('li.commit').length>=3})()", timeout=300_000))
        await r.scene("r06_seen")
        await r.highlight("li.commit:first-child")
        await r.finish_scene(0.6)
        await r.highlight("li.commit:first-child", False)

        # something breaks
        await r.scene("r07_break")
        await r.point(".tab[data-tab=desk]")
        await r.point("details.custom summary")
        await page.locator("#custom-form [name=service]").fill("desktop app")
        await page.locator("#custom-form [name=title]").fill("App crashes immediately on launch")
        await page.locator("#custom-form [name=alert]").fill("Users: 'the app doesn't open since this morning'")
        await page.locator("#custom-form [name=logs]").fill(LOGS)
        await r.hold(0.8)
        await r.point("#custom-form button[type=submit]")
        await r.point("#go-mem")
        await r.finish_scene(0.2)
        await r.skip_wait(r.wait_brief("#slot-on", timeout=180))

        # the answer
        await r.scene("r08_answer")
        await r.smooth_scroll_to("#compare", ms=900, offset=20)
        await r.highlight("#slot-on .dv-block")
        await r.hold(4.4)
        await r.highlight("#slot-on .dv-block", False)
        await r.highlight("#slot-on .sus-block")
        await r.smooth_scroll_to("#slot-on .sus-block", ms=900, offset=260)
        await r.finish_scene(1.0)
        await r.highlight("#slot-on .sus-block", False)

        await r.card(OUTRO)
        await r.scene("r09_outro")
        await r.finish_scene(1.8)
        await r.stop()
        await browser.close()
    print(f"frames: {len(r.frames)}  cuts: {len(r.cuts)}")


asyncio.run(main())
