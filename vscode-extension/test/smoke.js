// End-to-end smoke test: runs the real extension against a live DejaVu server with a stand-in for the VS Code API.
// Usage: node test/smoke.js <serverUrl> <path to a throwaway git repo you may commit to> [token]
"use strict";
const Module = require("module");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const [SERVER, REPO, TOKEN] = process.argv.slice(2);
if (!SERVER || !REPO) { console.error("usage: node test/smoke.js <serverUrl> <repoPath> [token]"); process.exit(2); }

// ---------- a minimal stand-in for the parts of the vscode API the extension uses ----------
class EventEmitter { constructor() { this.l = []; this.event = (f) => { this.l.push(f); return { dispose: () => (this.l = this.l.filter((x) => x !== f)) }; }; } fire(v) { this.l.forEach((f) => f(v)); } }
class Range { constructor(a, b, c, d) { if (typeof a === "number") { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } else { this.start = a; this.end = b; } } }
const commands = new Map();
const contextKeys = {};
const shown = { info: [], warn: [], error: [], panels: [], diffs: [], diagnostics: new Map() };
const providers = {};
const answers = []; // [regex, button] the fake user clicks
let tokenStore = TOKEN;
// personal mode: DEJAVU_TEST_GH / DEJAVU_TEST_AI_KEY act as the user's own GitHub token and AI key
const secretStore = process.env.DEJAVU_TEST_GH ? { "dejavu.githubToken": process.env.DEJAVU_TEST_GH, "dejavu.aiKey": process.env.DEJAVU_TEST_AI_KEY } : {};
const headEm = new EventEmitter();
const termStart = new EventEmitter();
const termEnd = new EventEmitter();
const head = () => execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO }).toString().trim();
const gitRepo = { rootUri: { fsPath: REPO }, state: { remotes: [], HEAD: { commit: head() }, onDidChange: headEm.event } };
const gitApi = { state: "initialized", repositories: [gitRepo], getRepository: () => gitRepo, onDidChangeState: () => ({ dispose() {} }), onDidOpenRepository: () => ({ dispose() {} }) };
const uriFile = (p) => ({ scheme: "file", fsPath: p, path: p, toString: () => "file://" + p });
function openDoc(uri) {
  const text = fs.readFileSync(uri.fsPath, "utf8");
  const lines = text.split("\n");
  return {
    uri, getText: () => text, lineCount: lines.length,
    lineAt: (i) => ({ text: lines[i].replace(/\r$/, ""), range: new Range(i, 0, i, lines[i].length) }),
    positionAt: (o) => ({ offset: o }),
  };
}
const click = async (msg, buttons) => { const a = answers.find(([re]) => re.test(msg)); return a && buttons.includes(a[1]) ? a[1] : undefined; };
let editorText = "";
const vscode = {
  EventEmitter, Range,
  TreeItem: class { constructor(label, state) { this.label = label; this.collapsibleState = state; } },
  ThemeIcon: class { constructor(id) { this.id = id; } },
  MarkdownString: class { constructor(v) { this.value = v; } },
  Diagnostic: class { constructor(range, message, severity) { Object.assign(this, { range, message, severity }); } },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2 },
  CodeAction: class { constructor(title, kind) { this.title = title; this.kind = kind; } },
  CodeActionKind: { QuickFix: "quickfix" },
  CodeLens: class { constructor(range, command) { this.range = range; this.command = command; } },
  WorkspaceEdit: class { constructor() { this.ops = []; } replace(uri, range, text) { this.ops.push({ uri, text }); } },
  StatusBarAlignment: { Left: 1 }, ProgressLocation: { Notification: 15 }, ViewColumn: { Beside: -2, Active: -1 },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  Uri: { parse: (u) => ({ toString: () => u }), file: uriFile, from: (o) => ({ ...o, toString: () => `${o.scheme}:${o.path}` }) },
  authentication: { onDidChangeSessions: () => ({ dispose() {} }), getSession: async () => undefined },
  ConfigurationTarget: { Global: 1 },
  env: { clipboard: { readText: async () => "", writeText: async () => {} }, openExternal: async () => true },
  extensions: { getExtension: () => ({ isActive: true, exports: { getAPI: () => gitApi } }) },
  languages: {
    createDiagnosticCollection: () => ({ clear: () => shown.diagnostics.clear(), set: (u, d) => shown.diagnostics.set(u.toString(), d), delete: (u) => shown.diagnostics.delete(u.toString()), dispose() {} }),
    registerCodeActionsProvider: (sel, p) => { providers.actions = p; return { dispose() {} }; },
    registerCodeLensProvider: (sel, p) => { providers.lenses = p; return { dispose() {} }; },
  },
  workspace: {
    name: "test",
    getConfiguration: () => ({ get: (k) => ({ serverUrl: SERVER, autoConnect: "ask", commitsToRead: 2, pollSeconds: 15 })[k] }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
    onDidSaveTextDocument: () => ({ dispose() {} }),
    registerTextDocumentContentProvider: (s, p) => { providers.content = p; return { dispose() {} }; },
    openTextDocument: async (uri) => openDoc(uri),
    applyEdit: async (edit) => { for (const op of edit.ops) fs.writeFileSync(op.uri.fsPath, op.text); return true; },
  },
  commands: {
    registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; },
    executeCommand: async (id, a, b, c) => { if (id === "setContext") contextKeys[a] = b; if (id === "vscode.diff") shown.diffs.push({ left: a, right: b, title: c }); },
  },
  window: {
    get activeTextEditor() {
      return editorText ? { document: { uri: uriFile(path.join(REPO, "vite.config.ts")), getText: () => editorText }, selection: { isEmpty: false } } : undefined;
    },
    createOutputChannel: () => ({ appendLine: (m) => process.env.VERBOSE && console.log("  log:", m), dispose() {} }),
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    registerTreeDataProvider: (id, p) => { vscode._tree = p; return { dispose() {} }; },
    showInformationMessage: async (m, ...b) => { shown.info.push(m); const btns = b.filter((x) => typeof x === "string"); return btns.includes("Connect") ? "Connect" : click(m, btns); },
    showWarningMessage: async (m, ...b) => { shown.warn.push(m); return click(m, b.filter((x) => typeof x === "string")); },
    showErrorMessage: async (m) => { shown.error.push(m); },
    showInputBox: async () => undefined,
    showQuickPick: async (items) => items[0],
    setStatusBarMessage: () => ({ dispose() {} }),
    withProgress: (o, fn) => fn(),
    onDidStartTerminalShellExecution: termStart.event,
    onDidEndTerminalShellExecution: termEnd.event,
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
const vite = path.join(REPO, "vite.config.ts");
const toEsm = () => fs.writeFileSync(vite, fs.readFileSync(vite, "utf8").replace("formats: ['cjs']", "formats: ['es']").replace("format: 'cjs', entryFileNames: '[name].cjs'", "format: 'es', entryFileNames: '[name].js'"));

(async () => {
  const ext = require(path.join(__dirname, "..", "extension.js"));
  const ctx = { subscriptions: [], workspaceState: memento(), globalState: memento(), secrets: { get: async (k) => (k === "dejavu.token" ? tokenStore : secretStore[k]), store: async (k, v) => (k === "dejavu.token" ? (tokenStore = v) : (secretStore[k] = v)), delete: async (k) => (k === "dejavu.token" ? (tokenStore = undefined) : delete secretStore[k]) } };
  if (process.env.DEJAVU_TEST_GH) await ctx.globalState.update("dejavu.githubMode", "token");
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
  const again = await api.client.connect(REPO, 2);
  check(again.id === repo.id, "connecting the same repo twice returns the existing one");

  // 2. "N past bugs in this file"
  const lens = await until("file note", async () => (providers.lenses.provideCodeLenses(openDoc(uriFile(vite))) || [])[0], 60);
  check(/past bug/.test(lens.command.title), `file note on vite.config.ts: "${lens.command.title.slice(0, 70)}…"`);
  await commands.get("dejavu.fileBugs")("vite.config.ts");
  check(shown.panels.some((p) => p.type === "dejavu.bug" && /How it was fixed/.test(p.webview.html)), "clicking it shows what broke and how it was fixed");

  // 3. an uncommitted risky change is underlined; "fix it like last time" previews and applies the old fix
  const headBefore = head();
  toEsm();
  answers.push([/uncommitted change looks like a bug/, "Fix it like last time"], [/DejaVu suggests changing/, "Apply fix"]);
  await commands.get("dejavu.checkChanges")();
  const diags = [...shown.diagnostics.values()].flat();
  check(diags.length > 0 && diags[0].source === "DejaVu", `underlined ${diags.length} line(s): ${diags[0] ? diags[0].message.slice(0, 110) : "none"}…`);
  check(shown.diffs.length > 0, `showed a side-by-side preview: ${shown.diffs[0] ? shown.diffs[0].title : "none"}`);
  const fixed = fs.readFileSync(vite, "utf8");
  check(fixed.includes("formats: ['cjs']") && !fixed.includes("formats: ['es']"), "after Apply, the file is back to the working CommonJS build");
  const actions = providers.actions.provideCodeActions(openDoc(uriFile(vite)), null, { diagnostics: diags });
  check(actions.length > 0 && /fix it like last time/i.test(actions[0].title), "the lightbulb offers 'fix it like last time'");
  check(head() === headBefore, "DejaVu committed nothing (the developer stays in control)");
  answers.length = 0;

  // 4. a risky commit triggers an early warning popup
  toEsm();
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qam", "Build Electron main as ES modules"], { cwd: REPO });
  gitRepo.state.HEAD = { commit: head() };
  headEm.fire();
  const w = await until("early warning popup", () => shown.warn.find((m) => m.startsWith("DejaVu ⚠ high") || /risk in [0-9a-f]{7}/.test(m)));
  check(true, `commit warning popup: ${w.slice(0, 120)}…`);

  // 5. a failed terminal command offers help and gets an answer
  answers.push([/failed \(exit 1\)/, "Ask DejaVu"]);
  const execution = { commandLine: { value: "npm run electron" }, read: async function* () {
    yield "A JavaScript error occurred in the main process\r\nUncaught Exception:\r\nSyntaxError: Named export 'BrowserWindow' not found. The requested module 'electron' is a CommonJS module\r\n"; } };
  const before = shown.panels.filter((p) => p.type === "dejavu.answer").length;
  termStart.fire({ execution });
  termEnd.fire({ execution, exitCode: 1 });
  const panel = await until("answer for the failed command", () => shown.panels.filter((p) => p.type === "dejavu.answer")[before], 240);
  check(/Déjà vu: seen this before/.test(panel.webview.html), "failed command: DejaVu recognised the crash");
  check(/Recent change that may have caused this/.test(panel.webview.html), "failed command: it names the commit that probably caused it");
  check(/data-fix/.test(panel.webview.html), "answer panel has a 'Suggest a fix' button");

  // 6. saving the fix teaches DejaVu; a wrong token is reported clearly
  await panel.recv({ type: "resolve", root_cause: "Main process built as ESM again", what_worked: "Switched the main build back to CommonJS", what_failed: "", resolver: "" });
  check(panel.sent.some((m) => m.type === "resolved" && m.ok), "saving the fix from the panel stores it in memory");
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
