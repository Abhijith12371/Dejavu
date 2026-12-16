const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const state = { scenarios: [], incidents: {}, current: null };

async function api(path, opts = {}, retried = false) {
  const token = localStorage.getItem("dejavu_token");
  const r = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (r.status === 401 && !retried) {  // server has DEJAVU_API_TOKEN set
    const t = prompt("This DejaVu server needs an access token:");
    if (t) { localStorage.setItem("dejavu_token", t.trim()); return api(path, opts, true); }
  }
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).detail ?? msg; } catch {}
    throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
  }
  return r.json();
}

/* ---------------- status ---------------- */
async function loadStatus() {
  const s = await api("/api/status");
  const mem = $("#st-mem");
  if (s.memory_backend === "hindsight") {
    mem.textContent = `Hindsight · ${s.bank_id}`;
    mem.className = "pill ok";
  } else {
    mem.textContent = "local fallback memory";
    mem.className = "pill warn";
    mem.title = "Set HINDSIGHT_BASE_URL in .env to use Hindsight";
  }
  setCount(s.memory_count);
  const l = $("#st-llm");
  l.textContent = s.llm ? s.llm : "no LLM key (heuristic mode)";
  l.className = s.llm ? "pill ok" : "pill warn";
  $("#seedbox").hidden = !(s.memory_count === 0);
}
function setCount(n) {
  if (n === null || n === undefined) return;
  $("#st-count").textContent = `${n} memories`;
}

/* ---------------- tabs ---------------- */
document.querySelectorAll(".tab").forEach((t) =>
  t.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === t));
    document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${t.dataset.tab}`));
    if (t.dataset.tab === "bank") loadBank();
    if (t.dataset.tab === "repos") loadRepos();
  })
);

/* ---------------- scenarios ---------------- */
async function loadScenarios() {
  state.scenarios = await api("/api/scenarios");
  renderQueue();
}
function renderQueue() {
  $("#scenarios").innerHTML = state.scenarios
    .map((s) => {
      const inc = state.incidents[s.key];
      return `<div class="scn ${state.current?.key === s.key ? "active" : ""}" data-key="${esc(s.key)}">
        <span class="svc">${esc(s.service)}</span>
        <b>${esc(s.label)}</b>
        <p>${esc(s.title)}</p>
        ${inc?.status === "resolved" ? `<span class="done">✓ resolved · ${esc(inc.id)} in memory</span>` : inc ? `<span class="svc">${esc(inc.id)} open</span>` : ""}
      </div>`;
    })
    .join("");
  document.querySelectorAll(".scn").forEach((el) => el.addEventListener("click", () => openScenario(el.dataset.key)));
}

async function openScenario(key) {
  const scn = state.scenarios.find((s) => s.key === key);
  let inc = state.incidents[key];
  if (!inc || inc.status === "resolved") {
    inc = await api("/api/incidents", { method: "POST", body: { service: scn.service, title: scn.title, alert: scn.alert, logs: scn.logs } });
    state.incidents[key] = inc;
  }
  state.current = { key, scn, inc };
  renderQueue();
  renderIncident();
}

$("#custom-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(e.target));
  const inc = await api("/api/incidents", { method: "POST", body: fd });
  const key = `custom-${inc.id}`;
  state.scenarios.push({ key, label: `Custom · ${inc.id}`, service: fd.service, title: fd.title, story: "", alert: fd.alert, logs: fd.logs });
  state.incidents[key] = inc;
  state.current = { key, scn: state.scenarios.at(-1), inc };
  e.target.reset();
  renderQueue();
  renderIncident();
});

$("#seed-btn").addEventListener("click", async (e) => {
  const b = e.target;
  b.disabled = true;
  b.innerHTML = `<span class="spinner"></span>Retaining 12 postmortems into Hindsight…`;
  try {
    const r = await api("/api/seed", { method: "POST" });
    setCount(r.memory_count);
    $("#seedbox").hidden = true;
  } catch (err) {
    b.disabled = false;
    b.textContent = `Failed: ${err.message}. Retry`;
  }
});

/* ---------------- incident workspace ---------------- */
function renderIncident() {
  const { scn, inc } = state.current;
  $("#workspace").innerHTML = `
    <div class="inc-head"><span class="id">${esc(inc.id)}</span><h3>${esc(inc.title)}</h3></div>
    <div class="row"><span class="svc mono" style="color:var(--info)">${esc(inc.service)}</span></div>
    ${scn.story ? `<div class="story">${esc(scn.story)}</div>` : ""}
    ${inc.alert ? `<div class="alert-line">${esc(inc.alert)}</div>` : ""}
    ${inc.logs ? `<pre class="logs">${esc(inc.logs)}</pre>` : ""}
    <div class="row actions">
      <button class="btn primary" id="go-mem">Triage with memory</button>
      <button class="btn" id="go-cmp">Compare: without vs with memory</button>
    </div>
    <div class="compare" id="compare"></div>
    <div class="evidence" id="evidence"></div>
    <div id="resolve"></div>`;
  $("#go-mem").onclick = () => runTriage(false);
  $("#go-cmp").onclick = () => runTriage(true);
  renderResolve();
}

function loadingCard(label) {
  return `<div class="brief"><span class="spinner"></span>${esc(label)}</div>`;
}

async function runTriage(compare) {
  const { inc } = state.current;
  const box = $("#compare");
  box.className = compare ? "compare two" : "compare";
  box.innerHTML = compare
    ? `<div id="slot-off">${loadingCard("Triage without memory…")}</div><div id="slot-on">${loadingCard("Recalling similar incidents from Hindsight…")}</div>`
    : `<div id="slot-on">${loadingCard("Recalling similar incidents from Hindsight…")}</div>`;
  $("#evidence").innerHTML = "";
  document.querySelectorAll(".actions .btn").forEach((b) => (b.disabled = true));

  const jobs = [];
  if (compare)
    jobs.push(api(`/api/incidents/${inc.id}/triage?memory_on=false`, { method: "POST" })
      .then((r) => fillSlot("#slot-off", r))
      .catch((e) => ($("#slot-off").innerHTML = `<div class="brief err">${esc(e.message)}</div>`)));
  jobs.push(api(`/api/incidents/${inc.id}/triage?memory_on=true`, { method: "POST" })
    .then((r) => { fillSlot("#slot-on", r); renderEvidence(r); })
    .catch((e) => ($("#slot-on").innerHTML = `<div class="brief err">${esc(e.message)}</div>`)));
  await Promise.allSettled(jobs);
  document.querySelectorAll(".actions .btn").forEach((b) => (b.disabled = false));
}

function fillSlot(sel, r) {
  const slot = $(sel);
  slot.innerHTML = "";
  slot.appendChild(briefEl(r));
}

function briefEl(r) {
  const b = r.brief;
  const el = $("#tpl-brief").content.firstElementChild.cloneNode(true);
  el.classList.add(r.use_memory ? "with" : "without");
  const mode = $(".mode", el);
  mode.textContent = r.use_memory ? "WITH HINDSIGHT MEMORY" : "WITHOUT MEMORY";
  mode.classList.add(r.use_memory ? "on" : "off");
  $(".sev", el).textContent = b.severity || "";
  $(".conf-num", el).textContent = `${b.confidence}%`;
  requestAnimationFrame(() => ($(".conf-bar i", el).style.width = `${b.confidence}%`));
  $(".summary", el).textContent = b.summary || "";
  $(".rc", el).textContent = b.likely_root_cause || "—";

  if (b.deja_vu.length) {
    $(".dv", el).innerHTML = b.deja_vu.map((d) => `<li><b>${esc(d.incident_id)}</b>${coBadge(d.company)}${esc(d.title || "")}
      <small>${esc(d.why_similar)}${d.ttr_minutes ? ` · recovered in ${esc(d.ttr_minutes)} min` : ""}${d.resolver ? ` by ${esc(d.resolver)}` : ""}${srcLink(d.source_url)}</small></li>`).join("");
  } else $(".dv-block", el).remove();

  if ((b.suspect_commits || []).length) {
    $(".sus", el).innerHTML = b.suspect_commits.map((c) => `<li><b>${esc(c.sha)}</b><span class="co own">${esc(c.repo)}</span>${esc(c.subject)}
      <small>${esc(c.why)} · ${esc(c.author)} · ${esc(String(c.date).slice(0, 10))}${srcLink(c.url, "view commit ↗")}</small></li>`).join("");
  } else $(".sus-block", el).remove();

  const steps = $(".steps", el);
  b.recommended_steps.forEach((s) => {
    const li = document.createElement("li");
    const ev = s.evidence || "";
    const proven = r.use_memory && !/^\s*generic/i.test(ev) && b.deja_vu.some((d) => ev.includes(d.incident_id));
    li.innerHTML = `${esc(s.step)}<span class="ev ${proven ? "proven" : ""}">${proven ? "✓ " : ""}${esc(s.evidence || "")}</span>`;
    if (r.use_memory) {
      const fb = document.createElement("span");
      fb.className = "fb";
      fb.innerHTML = `<button title="This worked: remember it">worked</button><button title="Didn't help: remember that too">didn't help</button>`;
      const [good, bad] = fb.querySelectorAll("button");
      good.onclick = () => sendFeedback(s.step, true, good, bad);
      bad.onclick = () => sendFeedback(s.step, false, bad, good);
      li.appendChild(fb);
    }
    steps.appendChild(li);
  });

  if (b.avoid.length) {
    $(".avoid", el).innerHTML = b.avoid.map((a) => `<li>${esc(a.action)}<small>${esc(a.why)}</small></li>`).join("");
  } else $(".avoid-block", el).remove();

  const meta = [];
  if (b.escalate_to) meta.push(`Escalate to: <b>${esc(b.escalate_to)}</b>`);
  if (b.expected_ttr_minutes) meta.push(`Expected TTR: ${esc(b.expected_ttr_minutes)} min`);
  if (r.use_memory) meta.push(`${r.memories.length} memories recalled in ${r.timing.recall_ms} ms`);
  if (r.mode === "heuristic") meta.push(`<span class="err">LLM unavailable: memory-only heuristic</span>`);
  if (b.open_questions?.length) meta.push(`Check: ${b.open_questions.map(esc).join(" · ")}`);
  $(".meta", el).innerHTML = meta.join("<span>·</span>");
  return el;
}

async function sendFeedback(step, worked, btn, other) {
  const { inc } = state.current;
  btn.disabled = other.disabled = true;
  try {
    const r = await api(`/api/incidents/${inc.id}/feedback`, { method: "POST", body: { step, worked } });
    btn.classList.add(worked ? "sent-good" : "sent-bad");
    btn.textContent = worked ? "✓ remembered" : "✗ remembered";
    setCount(r.memory_count);
  } catch (e) {
    btn.disabled = other.disabled = false;
    alert(`Could not save feedback: ${e.message}`);
  }
}

function renderEvidence(r) {
  if (!r.memories.length) {
    $("#evidence").innerHTML = `<h4>Memory recalled</h4><p class="muted">Nothing relevant in memory yet. This one is new to the team. Resolve it below so next time is different.</p>`;
    return;
  }
  $("#evidence").innerHTML = `<h4>Memory recalled from Hindsight (${r.memories.length})</h4>` +
    r.memories.map((m) => `<div class="memcard"><span class="mt">${esc(m.type)}</span>${m.incident_id ? `<span class="mi">${esc(m.incident_id)}</span>` : ""}
      ${m.occurred ? `<span class="muted mono" style="font-size:11px"> · ${esc(String(m.occurred).slice(0, 10))}</span>` : ""}<p>${esc(m.text)}</p></div>`).join("");
}

function renderResolve() {
  const { scn, inc } = state.current;
  const box = $("#resolve");
  if (inc.status === "resolved") {
    box.innerHTML = `<div class="resolve"><h4>Resolved and committed to memory</h4></div>`;
    return;
  }
  box.innerHTML = `
    <form class="resolve" id="resolve-form">
      <div class="row" style="justify-content:space-between">
        <h4 style="margin:0">Resolve and teach the agent</h4>
        ${scn.suggested_resolution ? `<button type="button" class="btn ghost" id="fill" style="margin:0">Fill demo resolution</button>` : ""}
      </div>
      <div class="grid">
        <label class="full">Root cause<textarea name="root_cause" rows="2" required></textarea></label>
        <label class="full">What fixed it<textarea name="what_worked" rows="2" required></textarea></label>
        <label class="full">What did NOT work (just as valuable)<textarea name="what_failed" rows="2"></textarea></label>
        <label>Resolver<input name="resolver"></label>
        <label>Time to resolve (min)<input name="ttr_minutes" type="number" min="0"></label>
      </div>
      <button class="btn primary" type="submit">Commit postmortem to memory</button>
      <div id="retained"></div>
    </form>`;
  const form = $("#resolve-form");
  if (scn.suggested_resolution)
    $("#fill").onclick = () => Object.entries(scn.suggested_resolution).forEach(([k, v]) => form.elements[k] && (form.elements[k].value = v));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    fd.ttr_minutes = fd.ttr_minutes ? Number(fd.ttr_minutes) : null;
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span>Retaining into Hindsight…`;
    try {
      const r = await api(`/api/incidents/${inc.id}/resolve`, { method: "POST", body: fd });
      inc.status = "resolved";
      setCount(r.memory_count);
      btn.remove();
      $("#retained").innerHTML = `<h4>Retained to memory</h4><div class="retained">${esc(r.retained)}</div>`;
      renderQueue();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = `Failed: ${err.message}. Retry`;
    }
  });
}

/* ---------------- insights ---------------- */
const insightForm = $("#insight-form");
insightForm.addEventListener("submit", (e) => { e.preventDefault(); askInsight(insightForm.elements.question.value.trim() || null); });
insightForm.querySelectorAll("[data-q]").forEach((b) => (b.onclick = () => { insightForm.elements.question.value = b.dataset.q; askInsight(b.dataset.q); }));

async function askInsight(question) {
  const out = $("#insight-out");
  out.innerHTML = `<p><span class="spinner"></span>Reflecting over the incident memory…</p>`;
  try {
    const r = await api("/api/insights", { method: "POST", body: { question } });
    out.innerHTML = md(r.answer) + `<p class="muted" style="font-size:12px">source: ${esc(r.source)}</p>`;
  } catch (e) {
    out.innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
}

/* Tiny markdown renderer: escapes first, then formats. */
function md(src) {
  const lines = esc(src || "").split(/\r?\n/);
  let html = "", list = null;
  const inline = (s) => s.replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/(^|\W)\*([^*]+)\*(?=\W|$)/g, "$1<i>$2</i>");
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of lines) {
    const l = raw.trimEnd();
    let m;
    if ((m = l.match(/^(#{1,4})\s+(.*)/))) { close(); html += `<h3>${inline(m[2])}</h3>`; }
    else if ((m = l.match(/^\s*[-*]\s+(.*)/))) { if (list !== "ul") { close(); html += "<ul>"; list = "ul"; } html += `<li>${inline(m[1])}</li>`; }
    else if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== "ol") { close(); html += "<ol>"; list = "ol"; } html += `<li>${inline(m[1])}</li>`; }
    else if (/^\|.*\|$/.test(l)) { close(); if (!/^\|[\s:|-]+\|$/.test(l)) html += `<div class="mono" style="font-size:12px">${inline(l)}</div>`; }
    else if (l.trim() === "") close();
    else { close(); html += `<p>${inline(l)}</p>`; }
  }
  close();
  return html;
}

/* ---------------- bank ---------------- */
async function loadBank() {
  $("#mem-list").innerHTML = `<p><span class="spinner"></span>Loading…</p>`;
  try {
    const mems = await api("/api/memories?limit=40");
    $("#mem-list").innerHTML = mems.length
      ? mems.map((m) => `<div class="memcard"><span class="mt">${esc(m.type || "")}</span><span class="muted mono" style="font-size:11px">${esc(String(m.occurred || "").slice(0, 10))}</span><p>${esc(m.text)}</p></div>`).join("")
      : `<p class="muted">No memories yet.</p>`;
  } catch (e) {
    $("#mem-list").innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
  const hist = await api("/api/history");
  $("#hist-list").innerHTML = hist.map((h) => `<div class="hist"><span class="hid">${esc(h.id)}</span>${coBadge(h.public ? h.company : null)}${esc(h.title)}
    <small>${esc(h.service)} · ${esc(String(h.opened_at || "").slice(0, 10))} · ${h.ttr_minutes != null ? esc(h.ttr_minutes) + " min" : "—"} · ${esc(h.resolver || "")}${srcLink(h.source_url)}</small></div>`).join("");
}

function coBadge(company) {
  return company ? `<span class="co">${esc(company)}</span>` : `<span class="co own">our team</span>`;
}
function srcLink(u, label = "read postmortem ↗") {
  return u && /^https:\/\//.test(u) ? ` · <a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : "";
}

/* ---------------- repos ---------------- */
const KIND_LABEL = { bugfix: "bug fix", feature: "feature", refactor: "refactor", performance: "performance", security: "security",
  docs: "docs", build: "build", test: "test", chore: "chore", revert: "revert" };
let repoTimer = null;

async function loadRepos() {
  let list;
  try { list = await api("/api/repos"); } catch (e) { $("#repo-list").innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  $("#repo-list").innerHTML = list.length ? list.map(repoCard).join("")
    : `<div class="empty small"><p>No repositories yet. Paste a GitHub link or a folder on this computer above.</p></div>`;
  document.querySelectorAll("[data-sync]").forEach((b) => (b.onclick = async () => {
    b.disabled = true; await api(`/api/repos/${b.dataset.sync}/sync`, { method: "POST" }).catch(() => {}); loadRepos();
  }));
  document.querySelectorAll("[data-drop]").forEach((b) => (b.onclick = async () => {
    if (!confirm("Stop watching this repo? What DejaVu already learned stays in memory.")) return;
    await api(`/api/repos/${b.dataset.drop}`, { method: "DELETE" }).catch((e) => alert(e.message)); loadRepos();
  }));
  clearTimeout(repoTimer);
  if ($("#view-repos").classList.contains("active"))
    repoTimer = setTimeout(() => { loadRepos(); loadStatus(); }, list.some((r) => r.syncing) ? 3000 : 8000);
}

function repoCard(r) {
  const status = r.syncing ? `<span class="spinner"></span>reading commits${r.pending ? ` · ${r.pending} to go` : ""}…`
    : r.last_error ? `<span class="err">last sync failed: ${esc(r.last_error)}</span>`
    : r.last_sync ? `watching · last checked ${esc(new Date(r.last_sync).toLocaleTimeString())}` : "waiting…";
  const warnBox = (c) => c.warning ? `<div class="warn warn-${esc(c.warning.level)}">
      <div class="warn-t">⚠ Early warning · ${esc(c.warning.level)} risk</div>
      <div>${esc(c.warning.message)}</div>
      <div class="warn-rel">Looks like: ${c.warning.related.map((x) => `<span><b>${esc(x.id)}</b> ${esc(x.title || "")}${x.commit ? ` (fixed in ${esc(x.commit)})` : ""}</span>`).join("")}</div>
      ${c.warning.check ? `<div class="warn-check">Check before release: ${esc(c.warning.check)}</div>` : ""}
    </div>` : "";
  const commits = r.commits.map((c) => `<li class="commit k-${esc(c.kind)}${c.warning ? " warned" : ""}">
      <div class="c-head"><span class="sha">${esc(c.short)}</span><span class="kind">${esc(KIND_LABEL[c.kind] || c.kind)}</span>
        <span class="subj">${esc(c.subject)}</span><span class="when">${esc(String(c.date).slice(0, 10))} · ${esc(c.author)}</span></div>
      <p>${esc(c.summary)}${srcLink(c.url, "view commit ↗")}</p>
      ${warnBox(c)}
      ${c.fixes.length ? `<div class="learned">Learned ${c.fixes.length} bug fix${c.fixes.length > 1 ? "es" : ""}: ${c.fixes.map((f) => `<span><b>${esc(f.id)}</b> ${esc(f.title)}</span>`).join("")}</div>` : ""}
    </li>`).join("");
  return `<div class="repo-card">
    <div class="repo-head">
      <div><h3>${esc(r.name)}</h3><small class="muted mono">${esc(r.source)}</small></div>
      <div class="repo-stats"><span><b>${r.commits_read}</b> commits read</span><span><b>${r.bugs_learned}</b> bug fixes learned</span>${r.warnings ? `<span class="w"><b>${r.warnings}</b> early warning${r.warnings > 1 ? "s" : ""}</span>` : ""}</div>
      <div class="row"><button class="btn" data-sync="${esc(r.id)}" ${r.syncing ? "disabled" : ""}>Check now</button>
        <button class="btn ghost" data-drop="${esc(r.id)}">Disconnect</button></div>
    </div>
    <p class="muted small">${status}</p>
    ${commits ? `<ul class="commits">${commits}</ul>` : ""}
  </div>`;
}

$("#repo-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(e.target));
  const btn = e.target.querySelector("button");
  $("#repo-err").hidden = true;
  btn.disabled = true;
  try {
    await api("/api/repos", { method: "POST", body: { source: fd.source, backfill: Number(fd.backfill) || 30 } });
    e.target.reset();
    loadRepos();
  } catch (err) {
    $("#repo-err").textContent = err.message;
    $("#repo-err").hidden = false;
  } finally {
    btn.disabled = false;
  }
});

loadStatus().catch((e) => ($("#st-mem").textContent = `server error: ${e.message}`));
loadScenarios();
