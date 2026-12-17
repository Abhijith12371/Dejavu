// DejaVu for VS Code: connects the open git repository to a DejaVu server, shows what it learned,
// warns when a new commit looks like a bug you already fixed, and answers "what broke?" from memory.
// Nothing project-specific is built in: the server address, token and repository all come from the user.
"use strict";
const path = require("path");
const vscode = require("vscode");
const { DejaVuClient, pickAuth } = require("./src/client");
const { answerHtml, warningHtml, bugHtml } = require("./src/panels");
const { Coding } = require("./src/coding");
const { Agents } = require("./src/agents");

const TOKEN_KEY = "dejavu.token";      // the DejaVu server's access token (only for its owner and people they trust)
const GH_KEY = "dejavu.githubToken";   // the user's own pasted GitHub token
const AI_KEY = "dejavu.aiKey";         // the user's own AI key
const GH_SCOPES = { public: ["read:user"], private: ["repo", "read:user"] };
const AI_PRESETS = [
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com", model: "deepseek-chat", keyUrl: "https://platform.deepseek.com/api_keys" },
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", keyUrl: "https://platform.openai.com/api-keys" },
  { label: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", keyUrl: "https://console.groq.com/keys" },
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "deepseek/deepseek-chat", keyUrl: "https://openrouter.ai/keys" },
];
let ghCache = null;
let server = {};            // what /api/status said (personal workspace or the server's own)
let setupOffered = false;
let lastAutoSync = 0;
let ctx, client, tree, statusItem, output, coding, agents;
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
  client = new DejaVuClient(() => cfg().get("serverUrl"), getAuth);
  context.subscriptions.push(vscode.authentication.onDidChangeSessions((e) => { if (e.provider.id === "github") ghCache = null; }));
  tree = new RepoTree();
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  context.subscriptions.push(output, statusItem, vscode.window.registerTreeDataProvider("dejavu.repo", tree));
  coding = new Coding(context, {
    client, cfg, log, showError, askAbout: (t) => askAbout(t),
    getRepo: () => repo, getGitRepo: () => gitRepo,
  });

  agents = new Agents({ context, getAuth, serverUrl: () => client.base, log, openUrl });
  agents.providerOn = agents.registerProvider();

  const cmd = (id, fn) => context.subscriptions.push(
    vscode.commands.registerCommand(id, (...a) => Promise.resolve().then(() => fn(...a)).catch(showError)));
  cmd("dejavu.connect", () => connect());
  cmd("dejavu.disconnect", disconnect);
  cmd("dejavu.checkNow", checkNow);
  cmd("dejavu.refresh", () => init());
  cmd("dejavu.ask", askFromEditor);
  cmd("dejavu.askTerminal", askFromTerminal);
  // the web app uses the server's own workspace; people using their own keys get the homepage
  cmd("dejavu.openWeb", () => openUrl(client.base + (server.workspace === "personal" ? "/" : "/app")));
  cmd("dejavu.setToken", setToken);
  cmd("dejavu.setup", setup);
  cmd("dejavu.signOut", signOut);
  cmd("dejavu.showWarning", showWarning);
  cmd("dejavu.openUrl", openUrl);
  cmd("dejavu.checkChanges", () => coding.checkChanges(false));
  cmd("dejavu.fixWarning", (uri, message) => coding.fixWarning(uri, message));
  cmd("dejavu.fileBugs", (rel) => coding.pickFileBug(rel, showBug));
  cmd("dejavu.suggestFix", suggestFixFromEditor);
  cmd("dejavu.addToAgent", () => agents.add());
  cmd("dejavu.removeFromAgents", () => agents.removeAll());

  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration("dejavu")) { agents.refresh(); init().catch(showError); }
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
    server = await client.status().catch(() => ({}));
  } catch (e) {
    if (e.status === 401 || e.status === 400 || e.status === 503) return needsSetup(e);
    return goOffline(e);
  }
  setOnline();
  if (server.workspace === "personal" && !server.ai_key) offerSetup("DejaVu needs your own AI key to read commits and answer questions.");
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
    // a server can't keep your keys, so it can't watch your repo in the background: ask it to read new commits now and then
    if (server.workspace === "personal" && !repo.syncing && Date.now() - lastAutoSync > 5 * 60 * 1000) {
      lastAutoSync = Date.now();
      client.sync(repo.id).catch(() => {});
    }
  } catch (e) {
    if (e.status === 401) return needsSetup(e);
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
  setContext("dejavu.needsSetup", false);
}

// ---------- your own keys ----------
async function githubToken() {
  const mode = ctx.globalState.get("dejavu.githubMode");
  if (mode === "token") return ctx.secrets.get(GH_KEY);
  if (!GH_SCOPES[mode]) return undefined;
  if (ghCache && Date.now() - ghCache.at < 10 * 60 * 1000) return ghCache.token;
  try {
    const s = await vscode.authentication.getSession("github", GH_SCOPES[mode], { silent: true });
    ghCache = { token: s && s.accessToken, at: Date.now() };
    return ghCache.token;
  } catch {
    return undefined;
  }
}

async function getAuth() {
  const [token, github, key] = await Promise.all([ctx.secrets.get(TOKEN_KEY), githubToken(), ctx.secrets.get(AI_KEY)]);
  return pickAuth({ token, github, ai: key ? { key, baseUrl: cfg().get("ai.baseUrl"), model: cfg().get("ai.model") } : undefined });
}

function needsSetup(e) {
  log(`needs set-up: ${e.message}`);
  offline = false;
  repo = null;
  setContext("dejavu.offline", false);
  setContext("dejavu.connected", false);
  setContext("dejavu.needsSetup", true);
  render();
  offerSetup(e.message);
}

async function offerSetup(why) {
  if (setupOffered) return;
  setupOffered = true;
  const pick = await vscode.window.showInformationMessage(`DejaVu: ${why}`, "Set up DejaVu", "I have an access token");
  if (pick === "Set up DejaVu") return setup();
  if (pick === "I have an access token") return setToken();
}

async function setup() {
  // 1 of 2: GitHub tells the server who you are (so your memory is yours alone) and lets it read your repos
  const gh = await vscode.window.showQuickPick([
    { label: "$(github) Sign in with GitHub", mode: "public",
      detail: "For public repositories. Uses VS Code's GitHub sign-in; DejaVu only learns your GitHub name." },
    { label: "$(github) Sign in with GitHub, including private repositories", mode: "private",
      detail: "GitHub grants read and write access to all your repositories for this sign-in. DejaVu only reads them." },
    { label: "$(key) Paste a read-only GitHub token", mode: "token",
      detail: "Best for private repositories: you pick exactly which repositories it can read." },
  ], { title: "Set up DejaVu (1 of 2): your GitHub", placeHolder: "How should DejaVu read your repositories?", ignoreFocusOut: true });
  if (!gh) return;
  if (gh.mode === "token") {
    const open = await vscode.window.showInformationMessage(
      "Create a fine-grained GitHub token: Repository access → only the repositories you want; Permissions → Contents → Read-only.",
      "Open GitHub", "I have one");
    if (!open) return;
    if (open === "Open GitHub") openUrl("https://github.com/settings/personal-access-tokens/new");
    const t = await vscode.window.showInputBox({ title: "Your GitHub token", prompt: "Paste the token. It is kept in VS Code's secret storage.",
      password: true, ignoreFocusOut: true, validateInput: (v) => (v.trim().length < 20 ? "That doesn't look like a GitHub token" : null) });
    if (!t) return;
    await ctx.secrets.store(GH_KEY, t.trim());
  } else {
    await vscode.authentication.getSession("github", GH_SCOPES[gh.mode], { createIfNone: true });
  }
  await ctx.globalState.update("dejavu.githubMode", gh.mode);
  ghCache = null;

  // 2 of 2: your AI key, so DejaVu runs on your account
  const p = await vscode.window.showQuickPick([
    ...AI_PRESETS.map((x) => ({ ...x, description: x.model })),
    { label: "Other", other: true, description: "any OpenAI-compatible API" },
  ], { title: "Set up DejaVu (2 of 2): your AI", placeHolder: "Which AI provider is your key from?", ignoreFocusOut: true });
  if (!p) return;
  let baseUrl = p.baseUrl, model = p.model;
  if (p.other) {
    baseUrl = await vscode.window.showInputBox({ title: "AI address", prompt: "The https:// base address of an OpenAI-compatible API",
      placeHolder: "https://api.example.com/v1", ignoreFocusOut: true, validateInput: (v) => (/^https:\/\/\S+$/.test(v.trim()) ? null : "Must start with https://") });
    if (!baseUrl) return;
    model = await vscode.window.showInputBox({ title: "Model name", prompt: "The model to use", ignoreFocusOut: true });
    if (!model) return;
  }
  const key = await vscode.window.showInputBox({ title: `Your ${p.label} API key`, ignoreFocusOut: true, password: true,
    prompt: (p.keyUrl ? `Get one at ${p.keyUrl}. ` : "") + "It is kept in VS Code's secret storage." });
  if (!key) return;
  await ctx.secrets.store(AI_KEY, key.trim());
  await cfg().update("ai.baseUrl", baseUrl.trim(), vscode.ConfigurationTarget.Global);
  await cfg().update("ai.model", model.trim(), vscode.ConfigurationTarget.Global);
  setupOffered = false;
  repo = null;
  await init();
  if (server.workspace === "personal") {
    agents.refresh();
    vscode.window.showInformationMessage(`DejaVu is set up for ${server.user}. Your keys stay in VS Code's secret storage and are sent only to ` +
      `${client.base}, which keeps them in memory, never on disk. Your memory is separate from everyone else's.`,
      "Add DejaVu to my AI agent").then((pick) => pick && agents.add()).catch(showError);
  }
}

async function signOut() {
  const ok = await vscode.window.showWarningMessage("Remove your GitHub token and AI key from DejaVu on this computer?",
    { modal: true }, "Remove");
  if (ok !== "Remove") return;
  await ctx.secrets.delete(GH_KEY);
  await ctx.secrets.delete(AI_KEY);
  await ctx.globalState.update("dejavu.githubMode", undefined);
  ghCache = null;
  agents.refresh();
  // agents' settings hold a copy of the keys: take DejaVu out of them too
  const removed = await agents.removeAll(true);
  if (removed.length) vscode.window.showInformationMessage(`Also removed DejaVu (and your keys) from ${removed.join(", ")}.`);
  await init();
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
  if (e && e.status === 401) return needsSetup(e);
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
