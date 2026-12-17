// "Add DejaVu to my AI agent": one click puts DejaVu's MCP tool into Antigravity, Cursor, Windsurf or
// Claude Code, using the keys the person already gave DejaVu. In VS Code itself the tool is offered to
// agent mode automatically, with the keys read from secret storage each time (nothing written to disk).
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const vscode = require("vscode");
const { VERSION } = require("./mcp-server");

const NAME = "dejavu";
const home = () => os.homedir();

/** Where each agent keeps its MCP servers. `file` targets use the common {"mcpServers": {...}} JSON. */
const TARGETS = [
  { id: "antigravity", label: "Antigravity", app: /antigravity/i,
    file: () => path.join(home(), ".gemini", "antigravity", "mcp_config.json"), marker: () => path.join(home(), ".gemini", "antigravity"),
    after: "Open the Agent panel → ⋯ → MCP Servers and press Refresh (or restart Antigravity)." },
  { id: "cursor", label: "Cursor", app: /cursor/i,
    file: () => path.join(home(), ".cursor", "mcp.json"), marker: () => path.join(home(), ".cursor"),
    after: "Cursor picks it up in Settings → MCP (toggle DejaVu on if it is off)." },
  { id: "windsurf", label: "Windsurf", app: /windsurf/i,
    file: () => path.join(home(), ".codeium", "windsurf", "mcp_config.json"), marker: () => path.join(home(), ".codeium", "windsurf"),
    after: "In Windsurf, open Cascade → MCP servers and press Refresh." },
  { id: "claude", label: "Claude Code", cli: true, marker: () => path.join(home(), ".claude.json"),
    after: "Start a new Claude Code session; run /mcp to see DejaVu." },
];

/** The environment that tells the tool where the server is and which keys to use. */
function keysEnv(auth, serverUrl) {
  const env = { DEJAVU_URL: serverUrl };
  if (auth.github) {
    env.DEJAVU_GITHUB_TOKEN = auth.github;
    if (auth.ai && auth.ai.key) {
      env.DEJAVU_AI_KEY = auth.ai.key;
      if (auth.ai.baseUrl) env.DEJAVU_AI_BASE_URL = auth.ai.baseUrl;
      if (auth.ai.model) env.DEJAVU_AI_MODEL = auth.ai.model;
    }
  } else if (auth.token) {
    env.DEJAVU_TOKEN = auth.token;
  }
  return env;
}

/** Put (or remove, with entry = null) DejaVu in an {"mcpServers": {...}} file, keeping everything else in it. */
function writeServerEntry(file, entry) {
  let obj = {};
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, "utf8");
    if (text.trim()) {
      try { obj = JSON.parse(text); } catch {
        throw new Error(`${file} is not valid JSON, so DejaVu did not change it. Fix or empty that file and try again.`);
      }
    }
  } else if (!entry) {
    return false;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error(`${file} has an unexpected format; DejaVu did not change it.`);
  obj.mcpServers = obj.mcpServers && typeof obj.mcpServers === "object" ? obj.mcpServers : {};
  if (entry) obj.mcpServers[NAME] = entry;
  else if (NAME in obj.mcpServers) delete obj.mcpServers[NAME];
  else return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  return true;
}

function run(cmd, args) {
  return new Promise((resolve, reject) => execFile(cmd, args, { timeout: 30000, windowsHide: true, shell: false },
    (err, out, errOut) => (err ? reject(Object.assign(err, { stderr: String(errOut || "") })) : resolve(String(out)))));
}

class Agents {
  constructor({ context, getAuth, serverUrl, log, openUrl }) {
    this.ctx = context;
    this.getAuth = getAuth;
    this.serverUrl = serverUrl;
    this.log = log;
    this.openUrl = openUrl;
    this.changed = new vscode.EventEmitter();
    context.subscriptions.push(this.changed);
  }

  /** A copy of the tool in a fixed place (~/.dejavu), so agents' settings keep working after extension updates. */
  installServer() {
    const dir = path.join(home(), ".dejavu");
    const dest = path.join(dir, "mcp-server.js");
    const src = path.join(__dirname, "mcp-server.js");
    fs.mkdirSync(dir, { recursive: true });
    const body = fs.readFileSync(src);
    if (!fs.existsSync(dest) || !fs.readFileSync(dest).equals(body)) fs.writeFileSync(dest, body);
    return dest;
  }

  /** How agents start the tool: this editor's own runtime acting as Node, so nothing else has to be installed. */
  launch(env) {
    return { command: process.execPath, args: [this.installServer()], env: { ELECTRON_RUN_AS_NODE: "1", ...env } };
  }

  /** VS Code agent mode: offer DejaVu automatically; keys are read from secret storage when it starts. */
  registerProvider() {
    const lm = vscode.lm;
    if (!lm || typeof lm.registerMcpServerDefinitionProvider !== "function" || typeof vscode.McpStdioServerDefinition !== "function") return false;
    try {
      this.ctx.subscriptions.push(lm.registerMcpServerDefinitionProvider("dejavu.mcp", {
        onDidChangeMcpServerDefinitions: this.changed.event,
        provideMcpServerDefinitions: async () => {
          const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
          const l = this.launch({ DEJAVU_URL: this.serverUrl(), ...(folder ? { DEJAVU_REPO: folder.uri.fsPath } : {}) });
          const def = new vscode.McpStdioServerDefinition("DejaVu: past bugs", l.command, l.args, l.env, VERSION);
          if (folder) def.cwd = folder.uri;
          return [def];
        },
        resolveMcpServerDefinition: async (def) => {
          const auth = await this.getAuth();
          if (!auth.github && !auth.token) {
            vscode.window.showWarningMessage("DejaVu needs your keys first: run \"DejaVu: Set Up\".");
            return undefined;
          }
          def.env = { ...def.env, ...keysEnv(auth, this.serverUrl()) };
          return def;
        },
      }));
      this.log("DejaVu is offered to VS Code agent mode as an MCP server");
      return true;
    } catch (e) {
      this.log(`could not offer DejaVu to agent mode: ${e.message}`);
      return false;
    }
  }

  /** Keys changed (set up, signed out, new server): tell VS Code agent mode. */
  refresh() { this.changed.fire(); }

  detected() {
    const app = vscode.env.appName || "";
    return TARGETS.map((t) => ({ ...t, current: t.app ? t.app.test(app) : false, found: fs.existsSync(t.marker()) }));
  }

  /** The "Add DejaVu to my AI agent" command. */
  async add(preselect) {
    const auth = await this.getAuth();
    if (!auth.github && !auth.token) {
      const go = await vscode.window.showInformationMessage("First give DejaVu your GitHub and AI key; the agent uses the same ones.", "Set up DejaVu");
      if (go) await vscode.commands.executeCommand("dejavu.setup");
      return;
    }
    const list = this.detected().sort((a, b) => (b.current - a.current) || (b.found - a.found));
    const items = list.map((t) => ({
      label: t.label, target: t,
      description: t.current ? "this editor" : t.found ? "installed" : "not found on this computer",
      detail: t.cli ? "Adds DejaVu with the claude command (user scope)." : `Adds DejaVu to ${t.file()}`,
      picked: preselect ? t.id === preselect : t.current || (t.found && !list.some((x) => x.current)),
    }));
    if (/visual studio code/i.test(vscode.env.appName || "") && this.providerOn) {
      items.unshift({ label: "VS Code agent mode", description: "already on",
        detail: "DejaVu is offered to agent mode automatically (Chat → Tools). Nothing to add.", alwaysOn: true });
    }
    const picks = await vscode.window.showQuickPick(items, { canPickMany: true, title: "Add DejaVu to your AI coding agent",
      placeHolder: "Which agents should be able to use DejaVu's memory of past bugs?", ignoreFocusOut: true });
    if (!picks) return;
    const chosen = picks.filter((p) => p.target);
    if (!chosen.length) return;

    const where = chosen.map((p) => (p.target.cli ? "Claude Code's settings" : p.target.file())).join("\n");
    const ok = await vscode.window.showWarningMessage(
      `DejaVu will add itself to:\n${where}\n\nThe agent needs your DejaVu keys to use it, so your GitHub token and AI key are `
      + "written into those settings (readable by anyone who can read your user files). Remove them any time with "
      + "\"DejaVu: Remove from AI Agents\" or \"DejaVu: Sign Out\".", { modal: true }, "Add");
    if (ok !== "Add") return;

    const entry = this.launch(keysEnv(auth, this.serverUrl()));
    const done = [], failed = [];
    for (const { target } of chosen) {
      try {
        if (target.cli) await this.addClaude(entry);
        else writeServerEntry(target.file(), entry);
        done.push(target);
      } catch (e) {
        failed.push(`${target.label}: ${e.message}`);
      }
    }
    for (const t of done) this.log(`added DejaVu to ${t.label}`);
    if (failed.length) vscode.window.showErrorMessage(`DejaVu couldn't be added to ${failed.join("; ")}`);
    if (done.length) {
      const pick = await vscode.window.showInformationMessage(
        `DejaVu added to ${done.map((t) => t.label).join(", ")}. ${done.map((t) => t.after).join(" ")} `
        + "Then ask the agent: \"Use DejaVu to learn this repository.\"", "Copy agent rules");
      if (pick) {
        await vscode.env.clipboard.writeText("Before editing a file, call dejavu_past_bugs_in_file. After editing, call dejavu_check_changes "
          + "and fix anything it flags. When something fails, call dejavu_ask. After fixing a bug, call dejavu_remember_fix. "
          + "Always pass repo_path: the absolute path of this project.");
        vscode.window.showInformationMessage("Copied. Paste it into your agent's rules (AGENTS.md, .cursorrules or Antigravity's rules).");
      }
    }
  }

  async addClaude(entry) {
    try { await run("claude", ["mcp", "remove", NAME, "--scope", "user"]); } catch { /* wasn't there */ }
    try {
      await run("claude", ["mcp", "add-json", NAME, JSON.stringify({ type: "stdio", ...entry }), "--scope", "user"]);
    } catch (e) {
      if (e.code === "ENOENT") throw new Error("the claude command isn't on PATH. Install Claude Code, then try again.");
      throw new Error((e.stderr || e.message).trim().slice(0, 200));
    }
  }

  /** Take DejaVu (and the copy of your keys) out of every agent's settings. */
  async removeAll(quiet = false) {
    const removed = [];
    for (const t of TARGETS) {
      try {
        if (t.cli) {
          if (fs.existsSync(t.marker())) { await run("claude", ["mcp", "remove", NAME, "--scope", "user"]); removed.push(t.label); }
        } else if (writeServerEntry(t.file(), null)) {
          removed.push(t.label);
        }
      } catch { /* not there */ }
    }
    if (!quiet) vscode.window.showInformationMessage(removed.length ? `DejaVu removed from ${removed.join(", ")}.` : "DejaVu wasn't in any agent's settings.");
    return removed;
  }
}

module.exports = { Agents, writeServerEntry, keysEnv, TARGETS };
