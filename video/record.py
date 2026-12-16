"""Record the DejaVu demo by driving the real app in Chrome and capturing frames over CDP.

Paces every scene to its narration clip (run video/voice.py first).
Usage: python video/record.py [app_url]       default http://localhost:8010
Output: video/build/frames/*.jpg, frames.json (timestamps), marks.json (scene start times)
"""
import asyncio
import base64
import json
import os
import shutil
import sys
import time
from pathlib import Path

from playwright.async_api import async_playwright

HERE = Path(__file__).resolve().parent
# VIDEO=<name> builds a second video from narration_<name>.json into build_<name>/
VID = os.getenv("VIDEO", "").strip()
SUFFIX = f"_{VID}" if VID else ""
BUILD = HERE / f"build{SUFFIX}"
FRAMES = BUILD / "frames"
URL = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8010"
AUDIO = {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in (BUILD / "audio").glob("*.json")}

OVERLAY_CSS = """
#fx-cursor{opacity:1;position:fixed;left:0;top:0;width:22px;height:22px;z-index:99999;pointer-events:none;
  transition:transform .7s cubic-bezier(.22,.8,.3,1);transform:translate(720px,500px)}
#fx-cursor svg{filter:drop-shadow(0 2px 4px rgba(0,0,0,.6))}
.fx-ripple{position:fixed;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;border:2px solid #f5b544;
  z-index:99998;pointer-events:none;animation:fxr .6s ease-out forwards}
@keyframes fxr{from{transform:scale(.3);opacity:1}to{transform:scale(1.6);opacity:0}}
.fx-hl{outline:2px solid #f5b544!important;outline-offset:3px;border-radius:6px;transition:outline-color .3s}
#fx-card{position:fixed;inset:0;z-index:99990;background:radial-gradient(1200px 700px at 30% 20%,#1a1f2a,#07090c);
  display:flex;align-items:center;justify-content:center;transition:opacity .8s;font-family:"Segoe UI",system-ui,sans-serif;color:#e6e9ef}
#fx-card.out{opacity:0}
#fx-card .w{max-width:1080px;padding:0 60px}
.fx-in{opacity:0;transform:translateY(14px);animation:fxin .8s cubic-bezier(.2,.8,.2,1) forwards}
@keyframes fxin{to{opacity:1;transform:none}}
.fx-mono{font-family:Consolas,ui-monospace,monospace}
.fx-k{font-size:13px;letter-spacing:.2em;text-transform:uppercase;color:#8a93a3}
"""

CURSOR_SVG = ('<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2 L3 18 L7.5 13.8 L10.6 20.5 L13.4 19.2 '
              'L10.4 12.6 L16.5 12.6 Z" fill="#fff" stroke="#111" stroke-width="1.3" stroke-linejoin="round"/></svg>')

HOOK = """<div class="w">
 <div class="fx-in fx-mono" style="font-size:22px;color:#8a93a3">Tuesday · 09:14 UTC</div>
 <div class="fx-in fx-mono" style="animation-delay:.5s;margin-top:22px;font-size:19px;color:#f2555a;background:#1a0c0e;border:1px solid #4a1c20;border-radius:8px;padding:14px 18px">
   ● [FIRING] EdgeProxy5xxGlobal &nbsp;http_502_rate=71% &nbsp;regions=all &nbsp;worker_cpu=99.6%</div>
 <div class="fx-in fx-mono" style="animation-delay:1.1s;margin-top:10px;font-size:15px;color:#b8c0cc;background:#0b0d11;border:1px solid #242b37;border-radius:8px;padding:12px 18px">
   rules-deployer: ruleset waf-managed v2026.12.16-2 pushed to 412/412 edge nodes (rollout=global)</div>
 <div class="fx-in" style="animation-delay:7.5s;margin-top:46px;font-size:44px;font-weight:650;line-height:1.15">
   Cloudflare hit this in <span style="color:#f5b544">2019</span> and <span style="color:#f5b544">2025</span>.</div>
 <div class="fx-in" style="animation-delay:12.5s;margin-top:14px;font-size:26px;color:#8a93a3">
   The lessons are public. Nobody reads them during an outage.</div>
</div>"""

INTRO = """<div class="w" style="text-align:center">
 <div class="fx-in" style="font-size:96px;color:#f5b544;line-height:1">◐</div>
 <div class="fx-in" style="animation-delay:.3s;font-size:84px;font-weight:700;letter-spacing:-.02em;margin-top:6px">DejaVu</div>
 <div class="fx-in" style="animation-delay:.7s;font-size:30px;color:#cfd5df;margin-top:8px">The on-call agent that has seen this before</div>
 <div class="fx-in fx-k" style="animation-delay:1.4s;margin-top:40px">built on Hindsight memory · seeded with 12 real public postmortems</div>
</div>"""

OUTRO = """<div class="w" style="text-align:center">
 <div style="display:flex;gap:26px;justify-content:center">
  <div class="fx-in" style="width:300px;text-align:left;background:#12161d;border:1px solid #242b37;border-radius:12px;padding:22px">
    <div class="fx-mono" style="color:#f5b544;font-size:26px">retain</div><div style="color:#b8c0cc;margin-top:8px;font-size:17px">Every postmortem and every "that didn't help" click becomes memory.</div></div>
  <div class="fx-in" style="animation-delay:.9s;width:300px;text-align:left;background:#12161d;border:1px solid #242b37;border-radius:12px;padding:22px">
    <div class="fx-mono" style="color:#f5b544;font-size:26px">recall</div><div style="color:#b8c0cc;margin-top:8px;font-size:17px">New alert? Similar incidents, proven fixes and failed attempts, in seconds.</div></div>
  <div class="fx-in" style="animation-delay:1.8s;width:300px;text-align:left;background:#12161d;border:1px solid #242b37;border-radius:12px;padding:22px">
    <div class="fx-mono" style="color:#f5b544;font-size:26px">reflect</div><div style="color:#b8c0cc;margin-top:8px;font-size:17px">Patterns across the whole history, and where to invest next.</div></div>
 </div>
 <div class="fx-in" style="animation-delay:4.6s;margin-top:56px;font-size:64px;font-weight:700"><span style="color:#f5b544">◐</span> DejaVu</div>
 <div class="fx-in" style="animation-delay:5.2s;font-size:26px;color:#cfd5df;margin-top:6px">Someone has already solved this before.</div>
 <div class="fx-in fx-k" style="animation-delay:6s;margin-top:28px">Hindsight · FastAPI · DeepSeek</div>
</div>"""


class Recorder:
    def __init__(self, page, cdp):
        self.page, self.cdp = page, cdp
        self.frames: list[dict] = []
        self.marks: list[dict] = []
        self.busy_until = 0.0
        self.cuts: list[list[float]] = []

    # ---------- capture ----------
    async def start(self):
        FRAMES.mkdir(parents=True, exist_ok=True)

        def on_frame(p):
            ts = p["metadata"]["timestamp"]
            name = f"{len(self.frames):06d}.jpg"
            (FRAMES / name).write_bytes(base64.b64decode(p["data"]))
            self.frames.append({"f": name, "t": ts})
            asyncio.ensure_future(self.cdp.send("Page.screencastFrameAck", {"sessionId": p["sessionId"]}))

        self.cdp.on("Page.screencastFrame", on_frame)
        await self.cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 92, "maxWidth": 1920,
                                                      "maxHeight": 1080, "everyNthFrame": 1})
        self.t0 = time.time()

    async def stop(self):
        await self.hold(1.0)
        await self.cdp.send("Page.stopScreencast")
        (BUILD / "frames.json").write_text(json.dumps(self.frames), encoding="utf-8")
        (BUILD / "marks.json").write_text(json.dumps({"t0": self.t0, "end": time.time(), "marks": self.marks, "cuts": self.cuts}, indent=1),
                                          encoding="utf-8")

    # ---------- pacing ----------
    async def hold(self, seconds: float):
        await asyncio.sleep(max(0.0, seconds))

    async def scene(self, sid: str):
        """Start a narrated scene: never overlap the previous clip."""
        now = time.time()
        if now < self.busy_until:
            await asyncio.sleep(self.busy_until - now)
        t = time.time()
        self.marks.append({"id": sid, "t": t})
        self.busy_until = t + AUDIO[sid]["duration"] + 0.35
        print(f"[{t - self.t0:6.1f}s] {sid}")
        return t

    async def skip_wait(self, awaitable, keep: float = 0.6):
        """Await something slow and mark the dull middle to be cut from the video."""
        t = time.time()
        result = await awaitable
        e = time.time()
        if e - t > 2 * keep + 0.5:
            self.cuts.append([t + keep, e - keep])
        return result

    async def finish_scene(self, extra: float = 0.0):
        await asyncio.sleep(max(0.0, self.busy_until - time.time()) + extra)

    # ---------- page helpers ----------
    async def js(self, code, arg=None):
        return await self.page.evaluate(code, arg)

    async def point(self, selector: str, click: bool = True, pause: float = 0.35):
        loc = self.page.locator(selector).first
        await loc.scroll_into_view_if_needed()
        box = await loc.bounding_box()
        x, y = box["x"] + min(box["width"] / 2, 120), box["y"] + box["height"] / 2
        await self.js("([x,y])=>{document.getElementById('fx-cursor').style.transform=`translate(${x-3}px,${y-2}px)`}", [x, y])
        await asyncio.sleep(0.8)
        if click:
            await self.js("([x,y])=>{const r=document.createElement('div');r.className='fx-ripple';r.style.left=x+'px';"
                          "r.style.top=y+'px';document.body.appendChild(r);setTimeout(()=>r.remove(),700)}", [x, y])
            await loc.click()
        await asyncio.sleep(pause)

    async def smooth_scroll_to(self, selector: str | None = None, y: float | None = None, ms: int = 1200, offset: int = 80):
        await self.js("""([sel,y,ms,off])=>new Promise(res=>{
            const se=document.scrollingElement; const from=se.scrollTop;
            let to=y; if(sel){const el=document.querySelector(sel); to=el?el.getBoundingClientRect().top+from-off:from;}
            to=Math.max(0,Math.min(to,se.scrollHeight-innerHeight)); const t0=performance.now();
            const ease=t=>t<.5?2*t*t:1-Math.pow(-2*t+2,2)/2;
            (function step(now){const k=Math.min(1,(now-t0)/ms); se.scrollTop=from+(to-from)*ease(k); k<1?requestAnimationFrame(step):res();})(t0);
        })""", [selector, y, ms, offset])

    async def scroll_by(self, dy: float, ms: int):
        await self.js("""([dy,ms])=>new Promise(res=>{const se=document.scrollingElement;const from=se.scrollTop;
            const to=Math.max(0,Math.min(from+dy,se.scrollHeight-innerHeight));const t0=performance.now();
            (function step(now){const k=Math.min(1,(now-t0)/ms);se.scrollTop=from+(to-from)*k;k<1?requestAnimationFrame(step):res();})(t0);})""",
                      [dy, ms])

    async def card(self, html: str):
        await self.js("(h)=>{let c=document.getElementById('fx-card');if(!c){c=document.createElement('div');c.id='fx-card';"
                      "document.body.appendChild(c);}c.classList.remove('out');c.innerHTML=h;document.getElementById('fx-cursor').style.opacity=0;}", html)

    async def card_out(self):
        await self.js("()=>{const c=document.getElementById('fx-card');if(c){c.classList.add('out');setTimeout(()=>c.remove(),900);}document.getElementById('fx-cursor').style.opacity=1;}")
        await asyncio.sleep(0.9)

    async def highlight(self, selector: str, on: bool = True):
        await self.js("([s,on])=>document.querySelectorAll(s).forEach(e=>e.classList.toggle('fx-hl',on))", [selector, on])

    async def wait_brief(self, slot: str, timeout: float = 90):
        await self.page.wait_for_selector(f"{slot} .brief .summary", timeout=timeout * 1000)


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
        cdp = await ctx.new_cdp_session(page)
        r = Recorder(page, cdp)

        await r.card(HOOK)
        await r.start()

        # 1. hook
        await r.scene("s01_hook")
        await r.finish_scene(0.2)

        # 2. intro card, then the app
        await r.card(INTRO)
        await r.scene("s02_intro")
        await r.hold(5.2)
        await r.card_out()
        await r.point(".tab[data-tab=bank]")
        await page.wait_for_selector("#hist-list .hist a", timeout=30_000)
        await r.hold(0.8)
        await r.highlight("#hist-list .co")
        await r.hold(2.4)
        await r.point("#hist-list .hist:first-child a", click=False)
        await r.hold(1.0)
        await r.scroll_by(520, 2600)
        await r.highlight("#st-count")
        await r.finish_scene(-0.6)
        await r.highlight("#st-count", False)
        await r.highlight("#hist-list .co", False)
        await r.smooth_scroll_to(y=0, ms=500)
        await r.point(".tab[data-tab=desk]")

        # 3. recurring alert
        await r.scene("s03_alert")
        await r.point('.scn[data-key="recurrence"]')
        await r.hold(0.6)
        await r.highlight("pre.logs")
        await r.hold(2.4)
        await r.highlight("pre.logs", False)
        await r.point("#go-cmp")
        await r.smooth_scroll_to("#go-cmp", ms=900, offset=40)
        await r.wait_brief("#slot-off")
        await r.wait_brief("#slot-on")
        await r.hold(0.6)

        # 4. compare
        await r.scene("s04_compare")
        await r.smooth_scroll_to("#compare", ms=900, offset=20)
        await r.hold(2.5)
        await r.highlight("#slot-off .meta")
        await r.hold(2.2)
        await r.highlight("#slot-off .meta", False)
        await r.highlight("#slot-on .dv-block")
        await r.hold(2.6)
        await r.highlight("#slot-on .dv-block", False)
        await r.smooth_scroll_to("#slot-on .steps", ms=1400, offset=140)
        await r.hold(1.8)
        await r.highlight("#slot-on .avoid-block")
        await r.smooth_scroll_to("#slot-on .avoid-block", ms=1200, offset=220)
        await r.hold(2.4)
        await r.highlight("#slot-on .avoid-block", False)
        await r.highlight("#slot-on .meta")
        await r.smooth_scroll_to("#slot-on .meta", ms=1000, offset=420)
        await r.finish_scene()
        await r.highlight("#slot-on .meta", False)

        # 5. evidence
        await r.scene("s05_evidence")
        await r.smooth_scroll_to("#evidence", ms=1200, offset=60)
        await r.scroll_by(420, 4200)
        await r.finish_scene()

        # 6. novel incident
        await r.smooth_scroll_to(y=0, ms=700)
        await r.scene("s06_novel")
        await r.point('.scn[data-key="novel"]')
        await r.point("#go-mem")
        await r.wait_brief("#slot-on")
        await r.smooth_scroll_to("#compare", ms=900, offset=20)
        await r.highlight("#slot-on .steps")
        await r.hold(3.0)
        await r.smooth_scroll_to("#slot-on .steps", ms=1200, offset=160)
        await r.finish_scene()
        await r.highlight("#slot-on .steps", False)

        # 7. resolve + retain
        await r.scene("s07_resolve")
        await r.smooth_scroll_to("#resolve-form", ms=900, offset=60)
        await r.point("#fill")
        await r.hold(1.2)
        await r.point("#resolve-form button[type=submit]")
        await page.wait_for_selector("#retained .retained", timeout=120_000)
        await r.smooth_scroll_to("#retained", ms=900, offset=200)
        await r.highlight("#st-count")
        await r.finish_scene(0.6)
        await r.highlight("#st-count", False)

        # 8. relearn
        await r.smooth_scroll_to(y=0, ms=700)
        await r.scene("s08_relearn")
        await r.point('.scn[data-key="relearn"]')
        await r.point("#go-cmp")
        await r.smooth_scroll_to("#go-cmp", ms=900, offset=40)
        await r.wait_brief("#slot-off")
        await r.wait_brief("#slot-on")
        await r.smooth_scroll_to("#compare", ms=900, offset=20)
        await r.highlight("#slot-on .dv-block")
        await r.highlight("#slot-on .conf")
        await r.hold(2.8)
        await r.smooth_scroll_to("#slot-on .steps", ms=1300, offset=200)
        await r.finish_scene(1.0)
        await r.highlight("#slot-on .dv-block", False)
        await r.highlight("#slot-on .conf", False)

        # 9. step feedback
        await r.scene("s09_feedback")
        await r.point("#slot-on .steps li:first-child .fb button:first-child")
        await page.wait_for_selector("#slot-on .fb button.sent-good", timeout=60_000)
        await r.hold(1.0)
        await r.point("#slot-on .steps li:nth-child(2) .fb button:first-child", click=False)
        await r.finish_scene()

        # 10. cross-company lesson: DNS record emptied
        await r.smooth_scroll_to(y=0, ms=600)
        await r.scene("s10_dns")
        await r.point('.scn[data-key="dnsempty"]')
        await r.point("#go-mem")
        await r.wait_brief("#slot-on")
        await r.smooth_scroll_to("#compare", ms=900, offset=20)
        await r.highlight("#slot-on .dv-block")
        await r.hold(3.2)
        await r.highlight("#slot-on .dv-block", False)
        await r.smooth_scroll_to("#slot-on .steps", ms=1300, offset=160)
        await r.finish_scene(0.3)

        # 11. insights (reflect)
        await r.smooth_scroll_to(y=0, ms=600)
        await r.scene("s11_insights")
        await r.point(".tab[data-tab=insights]")
        await r.point("#insight-form [data-q]")
        await page.wait_for_function("(()=>{const o=document.getElementById('insight-out');"
                                     "return o && !o.querySelector('.spinner') && o.innerText.length>200})()", timeout=180_000)
        await r.hold(1.0)
        await r.smooth_scroll_to("#insight-out", ms=1000, offset=90)
        await r.scroll_by(700, 6000)
        await r.finish_scene(0.5)

        # 11. outro
        await r.card(OUTRO)
        await r.scene("s12_outro")
        await r.finish_scene(1.8)

        await r.stop()
        await browser.close()
    print(f"frames: {len(r.frames)}  length: {r.frames[-1]['t'] - r.frames[0]['t']:.1f}s")


if __name__ == "__main__":
    asyncio.run(main())
