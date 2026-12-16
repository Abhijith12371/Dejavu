// End-to-end smoke test: runs the real extension.js against a live DejaVu server with a stand-in for the VS Code API.
// Usage: node test/smoke.js <serverUrl> <path to a throwaway git repo you may commit to> [token]
"use strict";
const Module = require("module");
const path = require("path");
const { execFileSync } = require("child_process");

const [SERVER, REPO, TOKEN] = process.argv.slice(2);
if (!SERVER || !REPO) { console.error("usage: node test/smoke.js <serverUrl> <repoPath> [token]"); process.exit(2); }

// ---------- a minimal stand-in for the parts of the vscode API the extension uses ----------
class EventEmitter { constructor() { this.l = []; this.event = (f) => { this.l.push(f); return { dispose: () => (this.l = this.l.filter((x) => x !== f)) }; }; } fire(v) { this.l.forEach((f) => f(v)); } }
const commands = new Map();
const contextKeys = {};
const shown = { info: [], warn: [], error: [], panels: [] };
let tokenStore = TOKEN;
const headEm = new EventEmitter();
const head = () => execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO }).toString().trim();
const gitRepo = { rootUri: { fsPath: REPO }, state: { remotes: [], HEAD: { commit: head() }, onDidChange: headEm.event } };
const gitApi = { state: "initialized", repositories: [gitRepo], getRepository: () => gitRepo, onDidChangeState: () => ({ dispose() {} }), onDidOpenRepository: () => ({ dispose() {} }) };
let editorText = "";
const vscode = {
  EventEmitter,
  TreeItem: class { constructor(label, state) { this.label = label; this.collapsibleState = state; } },
  ThemeIcon: class { constructor(id) { this.id = id; } },
  MarkdownString: class { constructor(v) { this.value = v; } },
  StatusBarAlignment: { Left: 1 }, ProgressLocation: { Notification: 15 }, ViewColumn: { Beside: -2, Active: -1 },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  Uri: { parse: (u) => ({ toString: () => u }) },
  env: { clipboard: { readText: async () => "", writeText: async () => {} }, openExternal: async () => true },
  extensions: { getExtension: () => ({ isActive: true, exports: { getAPI: () => gitApi } }) },
  workspace: {
    name: "test",
    getConfiguration: () => ({ get: (k) => ({ serverUrl: SERVER, autoConnect: "ask", commitsToRead: 2, pollSeconds: 15 })[k] }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
  },
  commands: {
    registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; },
    executeCommand: async (id, k, v) => { if (id === "setContext") contextKeys[k] = v; },
  },
  window: {
    get activeTextEditor() {
      return editorText ? { document: { uri: {}, getText: () => editorText }, selection: { isEmpty: false } } : undefined;
    },
    createOutputChannel: () => ({ appendLine: (m) => process.env.VERBOSE && console.log("  log:", m), dispose() {} }),
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    registerTreeDataProvider: (id, p) => { vscode._tree = p; return { dispose() {} }; },
    showInformationMessage: async (m, ...b) => { shown.info.push(m); return b.includes("Connect") ? "Connect" : undefined; },
    showWarningMessage: async (m) => { shown.warn.push(m); return undefined; },
    showErrorMessage: async (m) => { shown.error.push(m); },
    showInputBox: async () => undefined,
    setStatusBarMessage: () => {},
    withProgress: (o, fn) => fn(),
    createWebviewPanel: (type, title) => {
      const p = { type, title, sent: [], webview: { cspSource: "vscode-resource:", html: "", postMessage: (m) => p.sent.push(m), onDidReceiveMessage: (f) => (p.recv = f) } };
      shown.panels.push(p);
      return p;
    },
  },
};
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...a) { return req === "vscode" ? "vscode" : origResolve.call(this, req, ...a); };
require.cache.vscode = { id: "vscode", filename: "vscode", loaded: true, exports: vscode };

// ---------- helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, secs = 300) {
  const end = Date.now() + secs * 1000;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(2000); }
  throw new Error(`timed out waiting for: ${what}`);
}
const memento = () => { const m = new Map(); return { get: (k) => m.get(k), update: async (k, v) => { m.set(k, v); } }; };
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) failures++; };

(async () => {
  const ext = require(path.join(__dirname, "..", "extension.js"));
  const ctx = { subscriptions: [], workspaceState: memento(), secrets: { get: async () => tokenStore, store: async (k, v) => (tokenStore = v), delete: async () => (tokenStore = undefined) } };
  const api = ext.activate(ctx);

  // 1. asks for consent, connects, reads history
  await until("consent prompt", () => shown.info.some((m) => m.startsWith("Connect \"")), 30);
  check(true, "asked before sending the repo to the server");
  await until("connected", () => contextKeys["dejavu.connected"] === true, 60);
  check(true, "connected the open repository");
  const repo = await until("history read", async () => {
    const list = await api.client.repos();
    const r = list.find((x) => x.source === REPO);
    return r && !r.syncing && r.commits_read >= 2 ? r : null;
  });
  check(repo.bugs_learned > 0, `read ${repo.commits_read} commits and learned ${repo.bugs_learned} bug fixes`);
  await sleep(4000);
  const top = vscode._tree.getChildren();
  check(top.length >= 3 && /bugs learned/.test(top[0].description), `sidebar shows: ${top[0].label} · ${top[0].description}`);

  // 2. connecting again is not an error and returns the same repo
  const again = await api.client.connect(REPO, 2);
  check(again.id === repo.id, "connecting the same repo twice returns the existing one");

  // 3. a risky commit triggers an early warning popup
  const vite = path.join(REPO, "vite.config.ts");
  const fs = require("fs");
  fs.writeFileSync(vite, fs.readFileSync(vite, "utf8").replace("formats: ['cjs']", "formats: ['es']").replace("format: 'cjs', entryFileNames: '[name].cjs'", "format: 'es', entryFileNames: '[name].js'"));
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qam", "Build Electron main as ES modules"], { cwd: REPO });
  gitRepo.state.HEAD = { commit: head() };
  headEm.fire();
  const w = await until("early warning popup", () => shown.warn.find((m) => m.startsWith("DejaVu ⚠")));
  check(true, `warning popup: ${w.slice(0, 140)}…`);
  const warnGroup = vscode._tree.getChildren().find((t) => String(t.label).startsWith("Early warnings"));
  check(!!warnGroup, "sidebar lists the early warning");

  // 4. ask about an error from an editor selection
  editorText = "Uncaught Exception:\nSyntaxError: Named export 'BrowserWindow' not found. The requested module 'electron' is a CommonJS module";
  await commands.get("dejavu.ask")();
  const panel = shown.panels.find((p) => p.type === "dejavu.answer");
  check(!!panel && /Déjà vu: seen this before/.test(panel.webview.html), "answer panel says it has seen this before");
  check(/Recent change that may have caused this/.test(panel.webview.html), "answer panel names the commit that probably caused it");
  check(!/<script>(?!)/.test(panel.webview.html) && /nonce-/.test(panel.webview.html), "answer panel uses a content security policy");

  // 5. saving the fix teaches DejaVu
  await panel.recv({ type: "resolve", root_cause: "Main process built as ESM again", what_worked: "Switched the main build back to CommonJS", what_failed: "", resolver: "" });
  check(panel.sent.some((m) => m.type === "resolved" && m.ok), "saving the fix from the panel stores it in memory");

  // 6. a wrong token is reported clearly
  if (TOKEN) {
    tokenStore = "wrong";
    try { await api.client.repos(); check(false, "wrong token rejected"); } catch (e) { check(e.status === 401, `wrong token rejected: ${e.message}`); }
    tokenStore = TOKEN;
  }
  check(shown.error.length === 0, `no error popups${shown.error.length ? ": " + shown.error.join(" | ") : ""}`);

  ext.deactivate();
  console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("FAIL ", e); process.exit(1); });
