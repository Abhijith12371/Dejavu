// "DejaVu gets smarter" chart: renders data/learning_curve.json into every [data-curve] element.
(() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  function chart(d) {
    const st = d.stages;
    const W = 640, H = 316, L = 48, R = 16, T = 20, B = 68;
    const x = (i) => L + (i + 0.5) * ((W - L - R) / st.length);
    const y = (p) => T + (1 - p / 100) * (H - T - B);
    const bw = Math.min(70, (W - L - R) / st.length * 0.5);
    const grid = [0, 25, 50, 75, 100].map((p) => `<line x1="${L}" x2="${W - R}" y1="${y(p)}" y2="${y(p)}" class="cg"/>
      <text x="${L - 8}" y="${y(p) + 4}" class="cy">${p}%</text>`).join("");
    const bars = st.map((s, i) => {
      const p = s.recurring ? (100 * s.right_fix) / s.recurring : 0;
      return `<rect x="${x(i) - bw / 2}" y="${y(p)}" width="${bw}" height="${Math.max(y(0) - y(p), 1.5)}" rx="4" class="cb"><title>${s.right_fix} of ${s.recurring} problems</title></rect>
        <text x="${x(i)}" y="${H - B + 20}" class="cv">${s.right_fix}/${s.recurring} solved</text>
        <text x="${x(i)}" y="${H - B + 37}" class="cx">after ${s.bugs_learned} bug${s.bugs_learned === 1 ? "" : "s"}</text>`;
    }).join("");
    const line = st.map((s, i) => `${i ? "L" : "M"}${x(i)},${y(s.backed_pct)}`).join(" ");
    const dots = st.map((s, i) => `<circle cx="${x(i)}" cy="${y(s.backed_pct)}" r="4.5" class="cd"><title>${s.backed_pct}% of steps from memory</title></circle>`).join("");
    return `<svg viewBox="0 0 ${W} ${H}" class="curve-svg" role="img" aria-label="Right fix found rises as DejaVu learns more bugs">
      ${grid}${bars}<path d="${line}" class="cl"/>${dots}
      <text x="${(L + W - R) / 2}" y="${H - 10}" class="cx cxt">bugs DejaVu has learned from the project's history</text>
    </svg>`;
  }

  function render(el, d) {
    const first = d.stages[0], last = d.stages.at(-1);
    const honest = d.stages.every((s) => s.honest_on_new);
    el.innerHTML = `<div class="curve">
      <div class="curve-legend"><span><i class="lb"></i>Found the right past fix</span><span><i class="ll"></i>Advice backed by memory (not generic)</span></div>
      ${chart(d)}
      <div class="curve-facts">
        <div><b>${first.right_fix} → ${last.right_fix}</b><span>of ${last.recurring} new problems solved with the right past fix</span></div>
        <div><b>${first.backed_pct}% → ${last.backed_pct}%</b><span>of advice backed by real past fixes</span></div>
        <div><b>${honest ? "0" : "!"}</b><span>${honest ? "false alarms: on the one truly new problem it always said “not seen before”" : "a false match on the new problem at some stage"}</span></div>
      </div>
      <details class="curve-rows"><summary>See every test problem</summary><table>
        <tr><th>New problem</th><th>Matches past bug</th>${d.stages.map((s) => `<th>${s.bugs_learned} learned</th>`).join("")}</tr>
        ${d.stages[0].tests.map((t, i) => `<tr><td>${esc(t.title)}</td><td class="mono">${esc(t.expect || "none (new)")}</td>
          ${d.stages.map((s) => `<td class="${s.tests[i].ok ? "ok" : "no"}">${s.tests[i].ok ? "✓" : "✗"}</td>`).join("")}</tr>`).join("")}
      </table></details>
      <p class="curve-note">Real run on Hindsight: the ${d.total_bugs} bugs from a desktop whiteboard app's history were taught in order, and after each step the same ${d.tests} new problems were asked again. Ran ${esc(String(d.ran_at).slice(0, 10))}.</p>
    </div>`;
  }

  const els = document.querySelectorAll("[data-curve]");
  if (!els.length) return;
  fetch("/api/learning-curve").then((r) => (r.ok ? r.json() : null)).then((d) => {
    els.forEach((el) => { if (d && d.stages?.length) { render(el, d); el.closest("[data-curve-wrap]")?.removeAttribute("hidden"); } });
  }).catch(() => {});
})();
