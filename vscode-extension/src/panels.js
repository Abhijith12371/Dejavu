// Webview pages: DejaVu's answer to an error, and the details of an early warning.
"use strict";
const crypto = require("crypto");

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const link = (url, label) => (url && /^https?:\/\//.test(url) ? ` <a href="#" data-open="${esc(url)}">${esc(label)}</a>` : "");

function page(title, body, cspSource) {
  const nonce = crypto.randomBytes(16).toString("base64");
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 8px 20px 40px; line-height: 1.5; max-width: 900px; }
  h1 { font-size: 1.35em; margin: 8px 0 2px; } h2 { font-size: .8em; text-transform: uppercase; letter-spacing: .08em; opacity: .7; margin: 22px 0 6px; }
  .muted { opacity: .7; } .mono { font-family: var(--vscode-editor-font-family); }
  .box { border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 10px 12px; margin: 6px 0; }
  .seen { border-color: var(--vscode-charts-yellow); background: color-mix(in srgb, var(--vscode-charts-yellow) 10%, transparent); }
  .new { border-color: var(--vscode-charts-blue); }
  .sus { border-color: var(--vscode-charts-blue); background: color-mix(in srgb, var(--vscode-charts-blue) 10%, transparent); }
  .warn { border-color: var(--vscode-charts-red); background: color-mix(in srgb, var(--vscode-charts-red) 10%, transparent); }
  .tag { font-size: .8em; padding: 0 6px; border-radius: 3px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); margin-left: 6px; }
  ol, ul { padding-left: 20px; } li { margin: 6px 0; }
  .ev { font-size: .88em; opacity: .8; } .ev.proven { color: var(--vscode-charts-green); opacity: 1; }
  button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: 0; padding: 2px 9px; border-radius: 3px; cursor: pointer; margin: 3px 6px 0 0; font-size: .85em; }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); padding: 5px 14px; font-size: 1em; }
  button:disabled { opacity: .5; cursor: default; }
  textarea, input { width: 100%; box-sizing: border-box; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 3px; padding: 6px; font-family: inherit; margin: 3px 0 8px; }
  a { color: var(--vscode-textLink-foreground); }
  .conf { float: right; font-size: .9em; }
</style></head><body>${body}
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  document.addEventListener("click", (e) => {
    const a = e.target.closest("[data-open]");
    if (a) { e.preventDefault(); vscode.postMessage({ type: "open", url: a.dataset.open }); return; }
    if (e.target.closest("button[data-fix]")) {
      const btn = e.target.closest("button[data-fix]");
      vscode.postMessage({ type: "fix" });
      btn.disabled = true;
      btn.textContent = "Writing a fix… (see the preview when it's ready)";
      setTimeout(() => { btn.disabled = false; btn.textContent = "Suggest a fix again"; }, 15000);
      return;
    }
    const b = e.target.closest("button[data-step]");
    if (b) {
      vscode.postMessage({ type: "feedback", step: b.dataset.step, worked: b.dataset.worked === "1" });
      b.parentElement.querySelectorAll("button").forEach((x) => (x.disabled = true));
      b.textContent += " ✓";
    }
  });
  const f = document.getElementById("resolve");
  if (f) f.addEventListener("submit", (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    if (d.root_cause.trim().length < 3 || d.what_worked.trim().length < 3) { document.getElementById("rmsg").textContent = "Please fill in what caused it and what fixed it."; return; }
    f.querySelector("button").disabled = true;
    vscode.postMessage({ type: "resolve", ...d });
  });
  window.addEventListener("message", (e) => {
    if (e.data.type === "resolved") { document.getElementById("rmsg").textContent = e.data.ok ? "Saved. DejaVu will remember this fix next time." : "Could not save: " + e.data.error; if (!e.data.ok) f.querySelector("button").disabled = false; }
  });
</script></body></html>`;
}

function answerHtml(res, cspSource) {
  const b = res.brief || {};
  const inc = res.incident || {};
  const proven = (ev) => ev && !/^generic/i.test(ev);
  const dv = (b.deja_vu || []).map((d) => `<div class="box seen"><b class="mono">${esc(d.incident_id)}</b>${d.company ? `<span class="tag">${esc(d.company)}</span>` : ""}
      ${esc(d.title || "")}<div class="muted">${esc(d.why_similar || "")}${d.resolver ? ` · fixed by ${esc(d.resolver)}` : ""}${link(d.source_url, "open ↗")}</div></div>`).join("");
  const sus = (b.suspect_commits || []).map((c) => `<div class="box sus"><b class="mono">${esc(c.sha)}</b> ${esc(c.subject)}
      <div class="muted">${esc(c.why)} · ${esc(c.author)} · ${esc(String(c.date || "").slice(0, 10))}${link(c.url, "view commit ↗")}</div></div>`).join("");
  const steps = (b.recommended_steps || []).map((s) => `<li>${esc(s.step)}
      <div class="ev ${proven(s.evidence) ? "proven" : ""}">${proven(s.evidence) ? "✓ " : ""}${esc(s.evidence || "")}</div>
      <div><button data-step="${esc(s.step)}" data-worked="1">Worked</button><button data-step="${esc(s.step)}" data-worked="0">Didn't help</button></div></li>`).join("");
  const avoid = (b.avoid || []).map((a) => `<li>${esc(a.action)} <div class="ev">${esc(a.why || "")}</div></li>`).join("");
  const qs = (b.open_questions || []).map((q) => `<li>${esc(q)}</li>`).join("");
  return page("DejaVu", `
    <span class="conf muted">confidence ${esc(b.confidence ?? "?")}%</span>
    <div class="muted mono">${esc(inc.id)}</div>
    <h1>${esc(inc.title)}</h1>
    ${res.ai_problem ? `<div class="box sus"><b>The AI couldn't answer, so this is a basic answer from memory only.</b><div class="muted">${esc(res.ai_problem)}</div></div>` : ""}
    <p>${esc(b.summary || "")}</p>
    <p><button class="primary" data-fix="1">🛠 Suggest a fix for my code</button> <span class="muted">You see a preview first; nothing changes until you click Apply.</span></p>
    <h2>${dv ? "Déjà vu: seen this before" : "Not seen before"}</h2>
    ${dv || `<div class="box new">Nothing in memory has the same cause. The advice below is general. When you fix it, save the fix at the bottom so DejaVu knows it next time.</div>`}
    ${sus ? `<h2>Recent change that may have caused this</h2>${sus}` : ""}
    ${b.likely_root_cause ? `<h2>Likely cause</h2><p>${esc(b.likely_root_cause)}</p>` : ""}
    ${steps ? `<h2>Do this</h2><ol>${steps}</ol>` : ""}
    ${avoid ? `<h2>Don't do this</h2><ul>${avoid}</ul>` : ""}
    ${qs ? `<h2>Check to confirm</h2><ul>${qs}</ul>` : ""}
    ${b.escalate_to ? `<h2>Ask</h2><p>${esc(b.escalate_to)}</p>` : ""}
    <h2>Fixed it? Teach DejaVu</h2>
    <form id="resolve">
      <label>What caused it</label><textarea name="root_cause" rows="2"></textarea>
      <label>What fixed it</label><textarea name="what_worked" rows="2"></textarea>
      <label>What you tried that didn't help (optional)</label><textarea name="what_failed" rows="2"></textarea>
      <label>Your name (optional)</label><input name="resolver">
      <button class="primary" type="submit">Save to memory</button> <span id="rmsg" class="muted"></span>
    </form>`, cspSource);
}

function warningHtml(c, repoName, cspSource) {
  const w = c.warning || {};
  const rel = (w.related || []).map((r) => `<div class="box seen"><b class="mono">${esc(r.id)}</b> ${esc(r.title || "")}
      ${r.commit ? `<div class="muted">fixed in commit ${esc(r.commit)}${link(r.source_url, "view fix ↗")}</div>` : ""}</div>`).join("");
  return page("DejaVu warning", `
    <div class="muted">${esc(repoName)} · commit <span class="mono">${esc(c.short)}</span> · ${esc(c.author)} · ${esc(String(c.date || "").slice(0, 10))}${link(c.url, "view commit ↗")}</div>
    <h1>⚠ ${esc(String(w.level || "").toUpperCase())} risk: ${esc(c.subject)}</h1>
    <div class="box warn">${esc(w.message)}</div>
    <p><button class="primary" data-fix="1">🛠 Fix it like last time</button> <span class="muted">Preview first; nothing changes until you click Apply.</span></p>
    <h2>Looks like a bug you already fixed</h2>${rel}
    ${w.check ? `<h2>Check before release</h2><p>${esc(w.check)}</p>` : ""}
    <h2>What this commit does</h2><p>${esc(c.summary)}</p>`, cspSource);
}

function bugHtml(b, file, cspSource) {
  return page("DejaVu: past bug", `
    <div class="muted">past bug fixed in <span class="mono">${esc(file)}</span> · commit <span class="mono">${esc(b.commit)}</span> · ${esc(b.author)} · ${esc(String(b.date || "").slice(0, 10))}${link(b.url, "view fix ↗")}</div>
    <h1>${esc(b.title)}</h1>
    ${b.symptoms ? `<h2>What broke</h2><p>${esc(b.symptoms)}</p>` : ""}
    ${b.root_cause ? `<h2>Why</h2><p>${esc(b.root_cause)}</p>` : ""}
    ${b.what_worked ? `<h2>How it was fixed</h2><div class="box seen">${esc(b.what_worked)}</div>` : ""}
    <p class="muted">Keep this in mind while you change this file. DejaVu also checks your changes when you save.</p>`, cspSource);
}

module.exports = { answerHtml, warningHtml, bugHtml };
