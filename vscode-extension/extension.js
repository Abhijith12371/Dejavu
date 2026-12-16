// DejaVu for VS Code: connects the open git repository to a DejaVu server, shows what it learned,
// warns when a new commit looks like a bug you already fixed, and answers "what broke?" from memory.
// Nothing project-specific is built in: the server address, token and repository all come from the user.
"use strict";
const path = require("path");
const vscode = require("vscode");
const { DejaVuClient } = require("./src/client");
const { answerHtml, warningHtml, bugHtml } = require("./src/panels");
const { Coding } = require("./src/coding");

const TOKEN_KEY = "dejavu.token";
let ctx, client, tree, statusItem, output, coding;
let gitApi, gitRepo, headSub, lastHead;
let repo = null;
let offline = false;
let askedThisSession = new Set();
let pollTimer, fastTimer, commitDebounce;

const cfg = () => vscode.workspace.getConfiguration("dejavu");
const setContext = (k, v) => vscode.commands.executeCommand("setContext", k, v);
const log = (m) => output && output.appendLine(`[${new Date().toLocaleTimeString()}] ${m}`);

function activate(context) {
  ctx = context;
  output = vscode.window.createOutputChannel("DejaVu");
  client = new DejaVuClient(() => cfg().get("serverUrl"), () => context.secrets.get(TOKEN_KEY));
  tree = new RepoTree();
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  context.subscriptions.push(output, statusItem, vscode.window.registerTreeDataProvider("dejavu.repo", tree));
  coding = new Coding(context, {
    client, cfg, log, showError, askAbout: (t) => askAbout(t),
    getRepo: () => repo, getGitRepo: () => gitRepo,
  });

  const cmd = (id, fn) => context.subscriptions.push(
    vscode.commands.registerCommand(id, (...a) => Promise.resolve().then(() => fn(...a)).catch(showError)));
  cmd("dejavu.connect", () => connect());
  cmd("dejavu.disconnect", disconnect);
  cmd("dejavu.checkNow", checkNow);
  cmd("dejavu.refresh", () => init());
  cmd("dejavu.ask", askFromEditor);
  cmd("dejavu.askTerminal", askFromTerminal);
  cmd("dejavu.openWeb", () => openUrl(client.base + "/app"));
  cmd("dejavu.setToken", setToken);
  cmd("dejavu.showWarning", showWarning);
  cmd("dejavu.openUrl", openUrl);
  cmd("dejavu.checkChanges", () => coding.checkChanges(false));
  cmd("dejavu.fixWarning", (uri, message) => coding.fixWarning(uri, message));
  cmd("dejavu.fileBugs", (rel) => coding.pickFileBug(rel, showBug));
  cmd("dejavu.suggestFix", suggestFixFromEditor);

  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration("dejavu")) init().catch(showError);
  }));
  init().catch(showError);
  return { client }; // exposed for tests
}

function deactivate() {
  stopTimers();
  headSub && headSub.dispose();
}

// ---------- finding and connecting the repository ----------
async function pickGitRepo() {
  const ext = vscode.extensions.getExtension("vscode.git");
  if (!ext) return null;
  const git = ext.isActive ? ext.exports : await ext.activate();
  if (!gitApi) {
    gitApi = git.getAPI(1);
    ctx.subscriptions.push(gitApi.onDidOpenRepository(() => { if (!gitRepo) init().catch(showError); }));
  }
  if (gitApi.state !== "initialized") {
    await new Promise((res) => {
      const d = gitApi.onDidChangeState((s) => { if (s === "initialized") { d.dispose(); res(); } });
      setTimeout(res, 10000);
    });
  }
  const active = vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri;
  return (active && gitApi.getRepository(active)) || gitApi.repositories[0] || null;
}

function repoInfo() {
  const folder = gitRepo.rootUri.fsPath;
  const remotes = gitRepo.state.remotes || [];
  const origin = remotes.find((r) => r.name === "origin") || remotes[0];
  return { folder, remote: origin && (origin.fetchUrl || origin.pushUrl), name: path.basename(folder) };
}

async function init() {
  stopTimers();
  gitRepo = await pickGitRepo();
  await setContext("dejavu.hasGit", !!gitRepo);
  if (!gitRepo) return detach();
  let found;
  try {
    found = await client.findRepo(repoInfo());
  } catch (e) {
    return goOffline(e);
  }
  setOnline();
  if (found) return attach(found);
  await detach();
  const info = repoInfo();
  const mode = cfg().get("autoConnect");
  const declinedKey = `dejavu.declined:${info.folder}`;
  if (mode === "always") return connect();
  if (mode === "ask" && !ctx.workspaceState.get(declinedKey) && !askedThisSession.has(info.folder)) {
    askedThisSession.add(info.folder);
    const pick = await vscode.window.showInformationMessage(
      `Connect "${info.name}" to DejaVu? It reads the commit history, remembers the bugs you fixed, and warns you when a ` +
      `new commit looks like one of them. Commit messages and small code excerpts are sent to your DejaVu server (${client.base}).`,
      "Connect", "Not now", "Never for this repo");
    if (pick === "Connect") return connect();
    if (pick === "Never for this repo") await ctx.workspaceState.update(declinedKey, true);
  }
}

async function connect() {
  if (!gitRepo) gitRepo = await pickGitRepo();
  if (!gitRepo) throw new Error("Open a folder that is a git repository first.");
  const info = repoInfo();
  const src = await client.sourceFor(info);
  if (src.error) throw new Error(src.error);
  const r = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Connecting ${info.name} to DejaVu…` },
    () => client.connect(src.source, cfg().get("commitsToRead")));
  await ctx.workspaceState.update(`dejavu.declined:${info.folder}`, undefined);
  setOnline();
  if (r.syncing && !r.commits_read) {
    vscode.window.showInformationMessage(`DejaVu is reading ${info.name}'s history. What it learns appears in the DejaVu sidebar.`);
  }
  await attach(r);
}

async function attach(r) {
  repo = r;
  await setContext("dejavu.connected", true);
  const seenKey = `dejavu.seenWarnings:${r.id}`;
  if (ctx.workspaceState.get(seenKey) === undefined) {
    // don't pop up old warnings the first time a repo shows up in this workspace
    await ctx.workspaceState.update(seenKey, (r.commits || []).filter((c) => c.warning).map((c) => c.sha));
  }
  headSub && headSub.dispose();
  // a new commit (local server reads it now) or a push (an online server reads it from GitHub)
  const headKey = () => { const h = gitRepo && gitRepo.state.HEAD; return h && h.commit ? `${h.commit}:${h.ahead ?? ""}` : null; };
  lastHead = headKey();
  if (gitRepo) {
    headSub = gitRepo.state.onDidChange(() => {
      const h = headKey();
      if (h && h !== lastHead) {
        lastHead = h;
        clearTimeout(commitDebounce);
        commitDebounce = setTimeout(() => checkNow(true).catch(showError), 2000);
      }
    });
  }
  render();
  coding.refreshFileBugs(repo);
  startPolling();
  if (r.syncing) fastPoll();
  else notifyNewWarnings();
}

async function detach() {
  repo = null;
  if (coding) coding.refreshFileBugs(null);
  await setContext("dejavu.connected", false);
  render();
}

async function disconnect() {
  if (!repo) return;
  const ok = await vscode.window.showWarningMessage(
    `Disconnect ${repo.name} from DejaVu? It stops watching new commits. What it already learned stays in memory.`,
    { modal: true }, "Disconnect");
  if (ok !== "Disconnect") return;
  await client.disconnect(repo.id);
  if (gitRepo) await ctx.workspaceState.update(`dejavu.declined:${repoInfo().folder}`, true);
  stopTimers();
  await detach();
}

// ---------- keeping up to date ----------
async function checkNow(quiet = false) {
  if (!repo) return quiet ? undefined : connect();
  log(`new commit detected; asking DejaVu to read ${repo.name}`);
  await client.sync(repo.id);
  if (!quiet) vscode.window.setStatusBarMessage("DejaVu: checking for new commits…", 4000);
  fastPoll();
}

async function refresh() {
  if (!repo) return;
  try {
    repo = await client.repo(repo.id);
    setOnline();
  } catch (e) {
    if (e.status === 404) { log("repository was disconnected on the server"); return detach(); }
    return goOffline(e);
  }
  render();
  coding.refreshFileBugs(repo);
  notifyNewWarnings();
}

function startPolling() {
  clearInterval(pollTimer);
  const every = Math.max(15, Number(cfg().get("pollSeconds")) || 60) * 1000;
  pollTimer = setInterval(() => (repo ? refresh() : offline ? init() : null)?.catch?.(showError), every);
}

function fastPoll() {
  clearInterval(fastTimer);
  const until = Date.now() + 10 * 60 * 1000;
  let sawIdle = 0;
  fastTimer = setInterval(async () => {
    await refresh().catch(() => {});
    sawIdle = repo && !repo.syncing ? sawIdle + 1 : 0;
    if (!repo || sawIdle >= 2 || Date.now() > until) clearInterval(fastTimer);
  }, 3000);
}

function stopTimers() {
  clearInterval(pollTimer);
  clearInterval(fastTimer);
  clearTimeout(commitDebounce);
}

let lastShownError = null;
function notifyNewWarnings() {
  if (!repo) return;
  // a repository that can't be read (e.g. private on GitHub) must say so, not just show "0 bugs"
  if (repo.last_error && !repo.syncing && repo.last_error !== lastShownError) {
    lastShownError = repo.last_error;
    vscode.window.showWarningMessage(`DejaVu couldn't read ${repo.name}: ${repo.last_error}`);
  } else if (!repo.last_error) {
    lastShownError = null;
  }
  const key = `dejavu.seenWarnings:${repo.id}`;
  const seen = new Set(ctx.workspaceState.get(key) || []);
  for (const c of repo.commits || []) {
    if (!c.warning || seen.has(c.sha)) continue;
    seen.add(c.sha);
    log(`early warning on ${c.short}: ${c.warning.message}`);
    vscode.window.showWarningMessage(`DejaVu ⚠ ${c.warning.level} risk in ${c.short}: ${c.warning.message}`, "Show details")
      .then((pick) => pick && showWarning(c));
  }
  ctx.workspaceState.update(key, [...seen]);
}

function goOffline(e) {
  if (!offline) log(e.message);
  offline = true;
  repo = null;
  setContext("dejavu.offline", true);
  setContext("dejavu.connected", false);
  render();
  startPolling(); // keep trying quietly
}

function setOnline() {
  if (offline) log(`connected to ${client.base}`);
  offline = false;
  setContext("dejavu.offline", false);
}

// ---------- asking about an error ----------
async function askFromEditor() {
  const ed = vscode.window.activeTextEditor;
  let text = ed && !ed.selection.isEmpty ? ed.document.getText(ed.selection) : "";
  if (!text.trim()) text = await promptForError();
  if (text) await askAbout(text);
}

async function askFromTerminal() {
  const before = await vscode.env.clipboard.readText();
  await vscode.commands.executeCommand("workbench.action.terminal.copySelection");
  let text = await vscode.env.clipboard.readText();
  await vscode.env.clipboard.writeText(before); // leave the user's clipboard as it was
  if (!text.trim() || text === before) text = await promptForError();
  if (text) await askAbout(text);
}

function promptForError() {
  return vscode.window.showInputBox({
    title: "Ask DejaVu",
    prompt: "Paste the error message, or describe what broke",
    placeHolder: "e.g. SyntaxError: Named export 'BrowserWindow' not found",
    ignoreFocusOut: true,
  });
}

async function askAbout(text) {
  const ed = vscode.window.activeTextEditor;
  const fromFile = ed && coding.rel(ed.document.uri.fsPath);
  const service = (repo && repo.name) || (gitRepo && repoInfo().name) || vscode.workspace.name || "unknown";
  const res = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: "DejaVu is checking its memory…" },
    () => client.ask(text, service));
  showAnswer(res, [fromFile, ...coding.filesIn(text)].filter(Boolean));
}

async function suggestFixFromEditor() {
  const ed = vscode.window.activeTextEditor;
  let problem = ed && !ed.selection.isEmpty ? ed.document.getText(ed.selection) : "";
  if (!problem.trim()) {
    problem = await vscode.window.showInputBox({ title: "DejaVu: suggest a fix", prompt: "What's wrong? Paste the error or describe the bug",
      ignoreFocusOut: true });
  }
  if (!problem) return;
  const paths = [ed && coding.rel(ed.document.uri.fsPath), ...coding.filesIn(problem)].filter(Boolean);
  await coding.fix({ problem, related: [], paths });
}

function showAnswer(res, paths = []) {
  const inc = res.incident;
  const panel = vscode.window.createWebviewPanel("dejavu.answer", `DejaVu: ${inc.title.slice(0, 40)}`,
    vscode.ViewColumn.Beside, { enableScripts: true, localResourceRoots: [] });
  panel.webview.html = answerHtml(res, panel.webview.cspSource);
  panel.webview.onDidReceiveMessage(async (m) => {
    try {
      if (m.type === "open") return openUrl(m.url);
      if (m.type === "fix") {
        return await coding.fix({ problem: `${inc.title}\n${inc.alert || ""}\n${inc.logs || ""}`,
          related: (res.brief.deja_vu || []).map((d) => d.incident_id), paths });
      }
      if (m.type === "feedback") return await client.feedback(inc.id, String(m.step), !!m.worked);
      if (m.type === "resolve") {
        await client.resolve(inc.id, {
          root_cause: String(m.root_cause || "").trim(), what_worked: String(m.what_worked || "").trim(),
          what_failed: String(m.what_failed || "").trim(), resolver: String(m.resolver || "").trim(),
        });
        panel.webview.postMessage({ type: "resolved", ok: true });
      }
    } catch (e) {
      if (m.type === "resolve") panel.webview.postMessage({ type: "resolved", ok: false, error: e.message });
      else showError(e);
    }
  });
}

function showWarning(c) {
  if (!c) return;
  const panel = vscode.window.createWebviewPanel("dejavu.warning", `DejaVu ⚠ ${c.short}`, vscode.ViewColumn.Active,
    { enableScripts: true, localResourceRoots: [] });
  panel.webview.html = warningHtml(c, repo ? repo.name : "", panel.webview.cspSource);
  panel.webview.onDidReceiveMessage((m) => {
    if (m.type === "open") return openUrl(m.url);
    if (m.type === "fix") {
      const paths = (c.paths || []).filter((p) => /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|rb|php|cs|c|cc|cpp|h|sql|toml|ya?ml|json|css|html|sh|vue|svelte)$/i.test(p)).slice(0, 6);
      coding.fix({ problem: `${c.warning.message} ${c.warning.check || ""}`, related: (c.warning.related || []).map((r) => r.id), paths })
        .catch(showError);
    }
  });
}

function showBug(b, rel) {
  const panel = vscode.window.createWebviewPanel("dejavu.bug", `DejaVu: ${b.title.slice(0, 40)}`, vscode.ViewColumn.Beside,
    { enableScripts: true, localResourceRoots: [] });
  panel.webview.html = bugHtml(b, rel, panel.webview.cspSource);
  panel.webview.onDidReceiveMessage((m) => m.type === "open" && openUrl(m.url));
}

function openUrl(url) {
  if (typeof url === "string" && /^https?:\/\//i.test(url)) return vscode.env.openExternal(vscode.Uri.parse(url));
}

async function setToken() {
  const t = await vscode.window.showInputBox({
    title: "DejaVu access token",
    prompt: "Only needed if your DejaVu server sets DEJAVU_API_TOKEN. Leave empty to remove the saved token.",
    password: true,
    ignoreFocusOut: true,
  });
  if (t === undefined) return;
  if (t.trim()) await ctx.secrets.store(TOKEN_KEY, t.trim());
  else await ctx.secrets.delete(TOKEN_KEY);
  await init();
}

function showError(e) {
  log(`error: ${e && e.stack ? e.stack : e}`);
  if (e && e.status === 0) return goOffline(e);
  vscode.window.showErrorMessage(`DejaVu: ${e && e.message ? e.message : e}`);
}

// ---------- sidebar and status bar ----------
function render() {
  tree.refresh();
  if (offline) {
    statusItem.text = "$(debug-disconnect) DejaVu offline";
    statusItem.tooltip = `Can't reach ${client.base}. Click to open settings.`;
    statusItem.command = { command: "workbench.action.openSettings", arguments: ["dejavu"], title: "Settings" };
  } else if (repo) {
    statusItem.text = repo.syncing ? "$(sync~spin) DejaVu: reading commits…"
      : `$(history) DejaVu ${repo.bugs_learned}` + (repo.warnings ? `  $(warning) ${repo.warnings}` : "");
    statusItem.tooltip = `${repo.name}: ${repo.commits_read} commits read, ${repo.bugs_learned} bug fixes learned, ` +
      `${repo.warnings || 0} early warnings. Click to open the DejaVu sidebar.`;
    statusItem.command = "dejavu.repo.focus";
  } else if (gitRepo) {
    statusItem.text = "$(history) DejaVu: not connected";
    statusItem.tooltip = "Connect this repository to DejaVu";
    statusItem.command = "dejavu.connect";
  } else {
    statusItem.hide();
    return;
  }
  statusItem.show();
}

class RepoTree {
  constructor() {
    this._em = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._em.event;
  }

  refresh() { this._em.fire(); }

  getTreeItem(el) { return el; }

  getChildren(el) {
    if (!repo) return [];
    if (el) return el.kids || [];
    const commits = repo.commits || [];
    const warned = commits.filter((c) => c.warning);
    const fixes = commits.flatMap((c) => (c.fixes || []).map((f) => ({ f, c })));
    const out = [];

    if (repo.last_error && !repo.syncing && !repo.commits_read) {
      const e = item(`Can't read ${repo.name}`, repo.last_error, "error");
      e.tooltip = repo.last_error;
      out.push(e);
    }
    const head = item(repo.name, repo.syncing ? `reading commits… ${repo.pending ? repo.pending + " to go" : ""}`
      : `${repo.commits_read} commits · ${repo.bugs_learned} bugs learned`, repo.syncing ? "sync~spin" : "repo");
    head.tooltip = `${repo.source}\nLast checked: ${repo.last_sync ? new Date(repo.last_sync).toLocaleString() : "never"}` +
      (repo.last_error ? `\nLast error: ${repo.last_error}` : "");
    out.push(head);

    if (warned.length) {
      out.push(group(`Early warnings (${warned.length})`, "warning", true, warned.map((c) => {
        const t = item(`${c.short} ${c.subject}`, `${c.warning.level} risk`, "warning");
        t.tooltip = new vscode.MarkdownString(`**${c.warning.level} risk.** ${c.warning.message}\n\nCheck: ${c.warning.check || "-"}`);
        t.command = { command: "dejavu.showWarning", title: "Show warning", arguments: [c] };
        return t;
      })));
    }
    out.push(group(`Bugs learned (${fixes.length})`, "bug", warned.length === 0, fixes.map(({ f, c }) => {
      const t = item(f.title, `${c.short} · ${c.author}`, "bug");
      t.tooltip = `${f.id}\nFixed in ${c.short}: ${c.subject}`;
      if (c.url) t.command = { command: "dejavu.openUrl", title: "Open commit", arguments: [c.url] };
      return t;
    })));
    out.push(group(`Recent commits (${commits.length})`, "git-commit", false, commits.slice(0, 50).map((c) => {
      const t = item(c.subject, `${c.short} · ${c.kind}`, c.warning ? "warning" : "git-commit");
      t.tooltip = `${c.summary}\n${c.author} · ${String(c.date).slice(0, 10)}`;
      t.command = c.warning ? { command: "dejavu.showWarning", title: "Show warning", arguments: [c] }
        : c.url ? { command: "dejavu.openUrl", title: "Open commit", arguments: [c.url] } : undefined;
      return t;
    })));
    return out;
  }
}

function item(label, description, icon) {
  const t = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  t.description = description;
  t.iconPath = new vscode.ThemeIcon(icon);
  return t;
}

function group(label, icon, expanded, kids) {
  const t = new vscode.TreeItem(label, kids.length
    ? (expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed)
    : vscode.TreeItemCollapsibleState.None);
  t.iconPath = new vscode.ThemeIcon(icon);
  t.id = `group:${icon}`; // stable id keeps the user's expand/collapse choice across refreshes
  t.kids = kids;
  return t;
}

module.exports = { activate, deactivate };
