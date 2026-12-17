#!/usr/bin/env node
// DejaVu as an MCP tool for AI coding agents (Antigravity, Cursor, Claude Code, VS Code agent mode).
// Standalone: plain Node 18+, no packages. The extension runs it with the editor's own runtime
// (ELECTRON_RUN_AS_NODE=1), so nobody has to install Node or Python.
//
// Settings come from the environment, filled in by "DejaVu: Add to AI Agent":
//   DEJAVU_URL, DEJAVU_GITHUB_TOKEN + DEJAVU_AI_KEY (+ DEJAVU_AI_BASE_URL, DEJAVU_AI_MODEL), or DEJAVU_TOKEN,
//   DEJAVU_REPO (default project folder).
"use strict";
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const readline = require("readline");

const VERSION = "0.4.0";
const SOURCE_RE = /\.(js|jsx|ts|tsx|mjs|cjs|py|go|rs|java|kt|rb|php|cs|c|cc|cpp|h|hpp|swift|vue|svelte|json|ya?ml|toml|ini|cfg|conf|sql|sh|ps1|tf|gradle|xml|html|css|scss)$|(^|\/)(Dockerfile|Makefile)$/i;
const LOCKFILE_RE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/;

class ToolError extends Error {}

// ---------- the DejaVu server ----------
const baseUrl = () => (process.env.DEJAVU_URL || "https://dejavu.abhijith71.dev").trim().replace(/\/+$/, "");

function isLocal(url) {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".localhost");
  } catch { return false; }
}

function headers() {
  const h = { "Content-Type": "application/json", "User-Agent": `dejavu-mcp/${VERSION}` };
  const { DEJAVU_GITHUB_TOKEN: gh, DEJAVU_AI_KEY: ai, DEJAVU_TOKEN: token } = process.env;
  if (gh) { // your own keys win over the server's access token, like the extension
    const url = baseUrl();
    if (!url.startsWith("https://") && !isLocal(url)) {
      throw new ToolError(`DejaVu only sends your GitHub and AI keys to an https:// server, and ${url} is not one.`);
    }
    h["X-GitHub-Token"] = gh;
    if (ai) {
      h["X-LLM-Key"] = ai;
      h["X-LLM-Base-URL"] = process.env.DEJAVU_AI_BASE_URL || "https://api.deepseek.com";
      h["X-LLM-Model"] = process.env.DEJAVU_AI_MODEL || "deepseek-chat";
    }
  } else if (token) {
    h.Authorization = `Bearer ${token}`;
  }
  return h;
}

async function api(method, p, body, timeoutMs = 60000) {
  let r;
  try {
    r = await fetch(baseUrl() + p, { method, headers: headers(), body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    if (e instanceof ToolError) throw e;
    throw new ToolError(`Can't reach the DejaVu server at ${baseUrl()} (${e.name === "TimeoutError" ? "timed out" : e.message}).`);
  }
  if (!r.ok) {
    let detail = r.statusText;
    try { const j = await r.json(); detail = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail ?? j); } catch { /* not JSON */ }
    if (r.status === 401) detail += " Run \"DejaVu: Add to AI Agent\" again in your editor after \"DejaVu: Set Up\".";
    throw new ToolError(`DejaVu server said ${r.status}: ${detail}`);
  }
  return r.json();
}

// ---------- the project the agent works in ----------
function git(args, cwd) {
  return new Promise((resolve, reject) => execFile("git", args, { cwd, maxBuffer: 8 * 1024 * 1024, timeout: 30000, windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } },
    (err, out, errOut) => (err ? reject(new ToolError(`git ${args.slice(0, 2).join(" ")} failed in ${cwd}: ${String(errOut || err.message).trim().slice(0, 300)}`)) : resolve(out))));
}

async function repoRoot(repoPath) {
  const start = repoPath || process.env.DEJAVU_REPO || process.cwd();
  if (!fs.existsSync(start)) throw new ToolError(`${start} does not exist. Pass repo_path: the project's folder.`);
  try {
    return (await git(["rev-parse", "--show-toplevel"], start)).trim();
  } catch {
    throw new ToolError(`${start} is not inside a git repository. Pass repo_path: the project's folder.`);
  }
}

function githubUrl(remote) {
  const m = String(remote || "").trim().replace(/^git@github\.com:/, "https://github.com/").replace(/^ssh:\/\/git@github\.com\//, "https://github.com/")
    .match(/^https:\/\/(?:[^@/]+@)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

const samePath = (a, b) => {
  const n = (p) => String(p || "").replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase();
  return n(a) === n(b);
};

async function findRepo(root) {
  let remote = "";
  try { remote = (await git(["remote", "get-url", "origin"], root)).trim(); } catch { /* no remote */ }
  const gh = githubUrl(remote);
  const list = await api("GET", "/api/repos");
  const r = list.find((x) => x.kind === "local" && samePath(x.source, root))
    || list.find((x) => gh && (x.web_url || "").toLowerCase() === gh.toLowerCase());
  return { repo: r || null, gh };
}

async function needRepo(root) {
  const { repo } = await findRepo(root);
  if (!repo) throw new ToolError(`DejaVu hasn't learned ${path.basename(root)} yet. Call dejavu_learn_repo first.`);
  return repo;
}

// ---------- the tools ----------
async function checkChanges({ repo_path, files } = {}) {
  const root = await repoRoot(repo_path);
  await needRepo(root);
  if (!files || !files.length) {
    files = (await git(["diff", "HEAD", "--name-only"], root)).split(/\r?\n/).filter((f) => f && SOURCE_RE.test(f) && !LOCKFILE_RE.test(f));
  }
  let diff = "";
  const used = [];
  for (const f of files) {
    if (diff.length >= 18000) break;
    const d = await git(["diff", "HEAD", "--no-color", "--unified=2", "--", f], root);
    if (!d.trim()) continue;
    diff += d.length > 7000 ? d.slice(0, 7000) + "\n...(diff of this file truncated)\n" : d;
    used.push(f);
  }
  if (!diff.trim()) return { risky: false, note: "No uncommitted changes to check." };
  const out = await api("POST", "/api/assist/check", { diff: diff.slice(0, 20000), files: used }, 180000);
  out.files_checked = used;
  if (!out.risky) {
    out.note = out.checked_against
      ? `Compared with ${out.checked_against} similar past bugs: this change does not look like any of them.`
      : "No similar past bugs in memory.";
  }
  return out;
}

async function pastBugsInFile({ file, repo_path } = {}) {
  if (!file) throw new ToolError("Give the file path.");
  const root = await repoRoot(repo_path);
  const repo = await needRepo(root);
  const rel = (path.isAbsolute(file) ? path.relative(root, file) : file).split(path.sep).join("/");
  const bugs = (await api("GET", `/api/repos/${encodeURIComponent(repo.id)}/file-bugs`, undefined, 90000))[rel] || [];
  return { file: rel, past_bugs: bugs, note: bugs.length ? `${bugs.length} past bug(s) were fixed in this file.` : "No past bugs were fixed in this file." };
}

async function ask({ error, service } = {}) {
  if (!error) throw new ToolError("Give the error text.");
  const lines = String(error).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const inc = await api("POST", "/api/incidents", {
    service: String(service || "unknown").slice(0, 80), title: (lines[0] || "Unknown error").slice(0, 200),
    alert: lines.length > 1 ? lines.slice(0, 3).join(" ").slice(0, 4000) : "", logs: String(error).slice(0, 12000) });
  const out = await api("POST", `/api/incidents/${encodeURIComponent(inc.id)}/triage?memory_on=true`, undefined, 240000);
  return { incident_id: inc.id, past_memories_used: (out.memories || []).length, ...(out.brief || {}),
    tip: "When you have fixed it, call dejavu_remember_fix with this incident_id so DejaVu learns the fix." };
}

async function rememberFix({ root_cause, what_worked, what_failed = "", problem, incident_id, service } = {}) {
  if (!root_cause || !what_worked) throw new ToolError("Give root_cause and what_worked.");
  if (!incident_id) {
    if (!problem) throw new ToolError("Give the incident_id from dejavu_ask, or describe the problem.");
    incident_id = (await api("POST", "/api/incidents", { service: String(service || "unknown").slice(0, 80),
      title: String(problem).trim().slice(0, 200), logs: String(problem).slice(0, 12000) })).id;
  }
  const out = await api("POST", `/api/incidents/${encodeURIComponent(incident_id)}/resolve`,
    { root_cause, what_worked, what_failed, resolver: "AI agent (via MCP)" }, 120000);
  return { saved: true, incident_id, memory_count: out.memory_count,
    note: "Saved to DejaVu's memory. The next time this happens, DejaVu will point to this fix." };
}

async function learnRepo({ repo_path, commits = 30 } = {}) {
  const root = await repoRoot(repo_path);
  const { repo, gh } = await findRepo(root);
  if (repo) {
    await api("POST", `/api/repos/${encodeURIComponent(repo.id)}/sync`);
    const r = await api("GET", `/api/repos/${encodeURIComponent(repo.id)}`);
    return { repo: r.name, commits_read: r.commits_read, bugs_learned: r.bugs_learned, note: "Already connected; checking for new commits now." };
  }
  let local = isLocal(baseUrl());
  try { local = local && (await api("GET", "/api/status")).local_folders !== false; } catch { /* older server */ }
  const source = local ? root : gh;
  if (!source) throw new ToolError("The DejaVu server is on another machine and this repository has no GitHub 'origin' remote.");
  const r = await api("POST", "/api/repos", { source, backfill: Math.max(1, Math.min(Number(commits) || 30, 200)) }, 120000);
  return { repo: r.name, id: r.id, note: "Connected. DejaVu is reading the history in the background (about 5-10 seconds per commit). "
    + "Call dejavu_learn_repo again later to see how many bugs it learned." };
}

const insights = ({ question } = {}) => api("POST", "/api/insights", { question: question || null }, 180000);

const REPO = { type: "string", description: "Absolute path of the project folder you are working in. Pass it whenever you know it." };
const TOOLS = [
  ["dejavu_check_changes", checkChanges,
    "Check your uncommitted code changes against every bug this project already fixed. Call it after editing code and "
    + "before finishing or committing. If it says risky, read the message and the past bug, and fix it.",
    { repo_path: REPO, files: { type: "array", items: { type: "string" }, description: "Only these files (relative to the repository). Default: all changed files." } }, []],
  ["dejavu_past_bugs_in_file", pastBugsInFile,
    "List the bugs that were fixed in a file before, with root cause and fix. Call it before editing a file, so you don't reintroduce an old bug.",
    { file: { type: "string", description: "Path of the file, relative to the repository or absolute." }, repo_path: REPO }, ["file"]],
  ["dejavu_ask", ask,
    "Ask DejaVu about an error, a failing test or a broken build. It recalls similar past bugs and how they were fixed, "
    + "and says plainly when it has not seen the problem before.",
    { error: { type: "string", description: "The error message, stack trace or failing output." },
      service: { type: "string", description: "Which app or service has the problem (optional)." } }, ["error"]],
  ["dejavu_remember_fix", rememberFix,
    "Save a bug you just fixed into DejaVu's memory, so it is recognized next time. Call it after you fix a bug.",
    { root_cause: { type: "string", description: "Why it broke." }, what_worked: { type: "string", description: "The fix that worked." },
      what_failed: { type: "string", description: "Things you tried that did not work (optional)." },
      incident_id: { type: "string", description: "The incident_id from dejavu_ask, if you asked first." },
      problem: { type: "string", description: "The problem in one line (needed without incident_id)." },
      service: { type: "string", description: "Which app or service (optional)." } }, ["root_cause", "what_worked"]],
  ["dejavu_learn_repo", learnRepo,
    "Connect this repository so DejaVu learns every bug fix from its git history, or check its progress.",
    { repo_path: REPO, commits: { type: "integer", description: "How many past commits to read (default 30)." } }, []],
  ["dejavu_insights", insights,
    "Ask DejaVu what keeps breaking across all past bugs (patterns, weak spots), optionally about one question.",
    { question: { type: "string", description: "Optional question, e.g. 'what breaks our Electron build?'" } }, []],
];
const BY_NAME = new Map(TOOLS.map((t) => [t[0], t]));

// ---------- MCP over stdio: JSON-RPC 2.0, one message per line ----------
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");

async function handle(msg) {
  const { method, id } = msg;
  if (id === undefined || id === null) return; // notifications need no answer
  if (method === "initialize") {
    return send({ jsonrpc: "2.0", id, result: {
      protocolVersion: (msg.params && msg.params.protocolVersion) || "2025-06-18",
      capabilities: { tools: {} }, serverInfo: { name: "dejavu", version: VERSION },
      instructions: "DejaVu remembers every bug this project fixed. Before editing a file, call dejavu_past_bugs_in_file. "
        + "After editing, call dejavu_check_changes. When something fails, call dejavu_ask. After fixing a bug, call "
        + "dejavu_remember_fix. Pass repo_path (the project folder) to the tools that take it." } });
  }
  if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") {
    return send({ jsonrpc: "2.0", id, result: { tools: TOOLS.map(([name, , description, properties, required]) =>
      ({ name, description, inputSchema: { type: "object", properties, required } })) } });
  }
  if (method === "tools/call") {
    const p = msg.params || {};
    const tool = BY_NAME.get(p.name);
    if (!tool) return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool ${p.name}` } });
    let out, isError = false;
    try { out = await tool[1](p.arguments || {}); } catch (e) { out = { error: e.message }; isError = true; }
    return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(out, null, 1) }], isError } });
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
}

if (require.main === module) {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); }
    handle(msg).catch((e) => {
      process.stderr.write(`dejavu-mcp: ${e.message}\n`);
      if (msg.id !== undefined && msg.id !== null) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: e.message } });
    });
  });
}

module.exports = { TOOLS, VERSION, githubUrl };
