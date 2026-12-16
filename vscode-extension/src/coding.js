// Help while coding: check changes on save (squiggles + quick fix), suggest a fix with a preview,
// "N past bugs in this file" notes, and an offer to explain a failed terminal command.
"use strict";
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const vscode = require("vscode");

const SOURCE_RE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|rb|php|cs|c|cc|cpp|h|sql|toml|ya?ml|json|css|html|sh|tf|swift|vue|svelte)$/i;

class Coding {
  /** deps: { client, getRepo, getGitRepo, cfg, log, showError, askAbout } */
  constructor(ctx, deps) {
    Object.assign(this, deps);
    this.ctx = ctx;
    this.diagnostics = vscode.languages.createDiagnosticCollection("dejavu");
    this.warnings = new Map(); // diagnostic key -> warning
    this.proposed = new Map(); // dejavu-fix uri path -> proposed text
    this.fileBugsMap = {};
    this.fileBugsFor = null;
    this.lastDiffHash = null;
    this.lastCheckAt = 0;
    this.checkTimer = null;
    this.lastCommandPrompt = 0;
    this.lensEmitter = new vscode.EventEmitter();

    const fixes = this;
    ctx.subscriptions.push(
      this.diagnostics,
      vscode.workspace.registerTextDocumentContentProvider("dejavu-fix", {
        provideTextDocumentContent: (uri) => fixes.proposed.get(uri.path) ?? "",
      }),
      vscode.languages.registerCodeActionsProvider({ scheme: "file" }, {
        provideCodeActions: (doc, range, context) => context.diagnostics
          .filter((d) => d.source === "DejaVu")
          .map((d) => {
            const a = new vscode.CodeAction("DejaVu: fix it like last time", vscode.CodeActionKind.QuickFix);
            a.diagnostics = [d];
            a.isPreferred = true;
            a.command = { command: "dejavu.fixWarning", title: "Fix it", arguments: [doc.uri, d.message] };
            return a;
          }),
      }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
      vscode.languages.registerCodeLensProvider({ scheme: "file" }, {
        onDidChangeCodeLenses: this.lensEmitter.event,
        provideCodeLenses: (doc) => fixes.lenses(doc),
      }),
      vscode.workspace.onDidSaveTextDocument((doc) => this.onSave(doc)),
    );
    this.watchTerminal();
  }

  // ---------- helpers ----------
  root() { const g = this.getGitRepo(); return g ? g.rootUri.fsPath : null; }

  rel(fsPath) {
    const root = this.root();
    if (!root) return null;
    const r = path.relative(root, fsPath);
    return r && !r.startsWith("..") && !path.isAbsolute(r) ? r.split(path.sep).join("/") : null;
  }

  async readFile(relPath) {
    const uri = vscode.Uri.file(path.join(this.root(), relPath));
    const doc = await vscode.workspace.openTextDocument(uri);
    return { path: relPath, content: doc.getText(), doc };
  }

  git(args) {
    return new Promise((resolve, reject) => execFile("git", args, { cwd: this.root(), maxBuffer: 8 * 1024 * 1024 },
      (err, out) => (err ? reject(err) : resolve(out))));
  }

  // ---------- 1. check changes on save ----------
  onSave(doc) {
    if (this.cfg().get("checkChangesOnSave") === false || !this.getRepo() || !this.rel(doc.uri.fsPath)) return;
    clearTimeout(this.checkTimer);
    const wait = Math.max(3000, 30000 - (Date.now() - this.lastCheckAt));
    this.checkTimer = setTimeout(() => this.checkChanges(true).catch((e) => this.log(`check failed: ${e.message}`)), wait);
  }

  async checkChanges(quiet = false) {
    if (!this.getRepo()) {
      if (!quiet) vscode.window.showInformationMessage("Connect this repository to DejaVu first.");
      return;
    }
    const diff = await this.git(["diff", "HEAD", "--no-color", "--unified=2"]);
    if (!diff.trim()) {
      this.diagnostics.clear();
      if (!quiet) vscode.window.showInformationMessage("DejaVu: no uncommitted changes to check.");
      return;
    }
    const hash = crypto.createHash("sha1").update(diff).digest("hex");
    if (quiet && hash === this.lastDiffHash) return;
    this.lastDiffHash = hash;
    this.lastCheckAt = Date.now();
    const files = [...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1]);
    const run = () => this.client.checkChanges(diff, files);
    const res = quiet ? await run() : await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "DejaVu is checking your changes against past bugs…" }, run);
    await this.showCheck(res, files);
    if (!res.risky) {
      vscode.window.setStatusBarMessage(`$(pass) DejaVu: changes checked against ${res.checked_against || 0} past bugs, nothing repeated`, 6000);
      if (!quiet) vscode.window.showInformationMessage(`DejaVu: your changes don't repeat any of the ${res.checked_against || 0} similar past bugs.`);
    }
  }

  async showCheck(res, files) {
    this.diagnostics.clear();
    this.warnings.clear();
    if (!res.risky) return;
    const rel = res.related.map((r) => `${r.id}: ${r.title}`).join("; ");
    const message = `DejaVu (${res.level} risk): ${res.message} Looks like ${rel}.` + (res.check ? ` Check: ${res.check}` : "");
    const byFile = new Map();
    const spots = res.where.length ? res.where : [{ file: files[0], line_text: "" }];
    for (const w of spots) {
      if (!w.file || !this.root()) continue;
      let doc;
      try { doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(this.root(), w.file))); } catch { continue; }
      const want = w.line_text.trim();
      let line = 0;
      if (want) {
        for (let i = 0; i < doc.lineCount; i++) if (doc.lineAt(i).text.trim() === want || doc.lineAt(i).text.includes(want)) { line = i; break; }
      }
      const range = doc.lineAt(line).range;
      const d = new vscode.Diagnostic(range, message, res.level === "low" ? vscode.DiagnosticSeverity.Information : vscode.DiagnosticSeverity.Warning);
      d.source = "DejaVu";
      const first = res.related[0];
      if (first) d.code = first.source_url ? { value: first.id, target: vscode.Uri.parse(first.source_url) } : first.id;
      const list = byFile.get(doc.uri.toString()) || [];
      list.push(d);
      byFile.set(doc.uri.toString(), list);
      this.warnings.set(`${doc.uri.toString()}|${message}`, { ...res, files: [...new Set(spots.map((s) => s.file))] });
    }
    for (const [uri, ds] of byFile) this.diagnostics.set(vscode.Uri.parse(uri), ds);
    const pick = await vscode.window.showWarningMessage(
      `DejaVu ⚠ Your uncommitted change looks like a bug you already fixed: ${res.message}`, "Fix it like last time", "Show me");
    if (pick === "Fix it like last time") await this.fix({ problem: `${res.message} ${res.check}`, related: res.related.map((r) => r.id), paths: spots.map((s) => s.file) });
    if (pick === "Show me") vscode.commands.executeCommand("workbench.actions.view.problems");
  }

  async fixWarning(uri, message) {
    const w = this.warnings.get(`${uri.toString()}|${message}`);
    if (!w) return this.fix({ problem: message, related: [], paths: [this.rel(uri.fsPath)] });
    return this.fix({ problem: `${w.message} ${w.check}`, related: w.related.map((r) => r.id), paths: w.files });
  }

  // ---------- 2. suggest a fix with a preview ----------
  async fix({ problem, related, paths }) {
    if (!this.root()) throw new Error("Open the project's folder first.");
    const wanted = [...new Set((paths || []).filter(Boolean))].slice(0, 6);
    if (!wanted.length) {
      const ed = vscode.window.activeTextEditor;
      const r = ed && this.rel(ed.document.uri.fsPath);
      if (r) wanted.push(r);
    }
    const files = [];
    for (const p of wanted) {
      try { files.push(await this.readFile(p)); } catch { this.log(`skip ${p}: not in this workspace`); }
    }
    if (!files.length) throw new Error("DejaVu needs the file to fix: open it in the editor and try again.");
    const res = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "DejaVu is writing a fix based on how this was fixed before…" },
      () => this.client.suggestFix(problem, files.map((f) => ({ path: f.path, content: f.content })), related));
    const basis = res.based_on.length ? ` Based on ${res.based_on.map((b) => `${b.id}${b.commit ? ` (commit ${b.commit})` : ""}`).join(", ")}.` : " No past fix matched; this is a fresh suggestion.";
    if (!res.edits.length) {
      vscode.window.showInformationMessage(`DejaVu: ${res.explanation}${basis}${res.notes ? ` ${res.notes}` : ""}`, { modal: true });
      return;
    }
    // build the proposed version of each file and show a diff
    const changed = new Map();
    for (const e of res.edits) {
      const f = files.find((x) => x.path === e.file);
      const cur = changed.get(e.file) ?? f.content;
      if (cur.split(e.find).length !== 2) continue;
      changed.set(e.file, cur.replace(e.find, () => e.replace));
    }
    const stamp = Date.now();
    let firstDiff = true;
    for (const [p, text] of changed) {
      const key = `/${stamp}/${p}`;
      this.proposed.set(key, text);
      if (firstDiff || changed.size <= 3) {
        const f = files.find((x) => x.path === p);
        await vscode.commands.executeCommand("vscode.diff", f.doc.uri, vscode.Uri.from({ scheme: "dejavu-fix", path: key }),
          `DejaVu fix: ${path.basename(p)} (yours ↔ suggested)`, { preview: false });
        firstDiff = false;
      }
    }
    const pick = await vscode.window.showInformationMessage(
      `DejaVu suggests changing ${changed.size} file${changed.size > 1 ? "s" : ""}. ${res.explanation}${basis}` +
      (res.notes ? `\n\nAlso: ${res.notes}` : ""), { modal: true }, "Apply fix");
    if (pick !== "Apply fix") return;
    const edit = new vscode.WorkspaceEdit();
    for (const [p, text] of changed) {
      const f = files.find((x) => x.path === p);
      if (f.doc.getText() !== f.content) throw new Error(`${p} changed while DejaVu was working. Ask again.`);
      edit.replace(f.doc.uri, new vscode.Range(f.doc.positionAt(0), f.doc.positionAt(f.content.length)), text);
    }
    if (!(await vscode.workspace.applyEdit(edit))) throw new Error("VS Code could not apply the fix.");
    for (const p of changed.keys()) this.proposed.delete(`/${stamp}/${p}`);
    vscode.window.showInformationMessage("DejaVu applied the fix. Review it, save, and run your tests. Nothing was committed.");
  }

  /** Files mentioned in an error message that exist in this repository. */
  filesIn(text) {
    const root = this.root();
    if (!root) return [];
    const found = new Set();
    for (const m of String(text).matchAll(/([A-Za-z]:)?[\w@.\-/\\]+\.[A-Za-z]{1,5}/g)) {
      let p = m[0].replace(/^file:\/\/\/?/, "");
      const rel = path.isAbsolute(p) ? this.rel(p) : p.replace(/\\/g, "/").replace(/^\.\//, "");
      if (rel && SOURCE_RE.test(rel) && require("fs").existsSync(path.join(root, rel))) found.add(rel);
      if (found.size >= 4) break;
    }
    return [...found];
  }

  // ---------- 3. "N past bugs in this file" ----------
  async refreshFileBugs(repo, force = false) {
    if (!repo || this.cfg().get("showPastBugsInFiles") === false) { this.fileBugsMap = {}; this.lensEmitter.fire(); return; }
    const key = `${repo.id}:${repo.commits_read}:${repo.bugs_learned}`;
    if (!force && key === this.fileBugsFor) return;
    this.fileBugsFor = key;
    try { this.fileBugsMap = await this.client.fileBugs(repo.id); } catch (e) { this.log(`file bugs: ${e.message}`); }
    this.lensEmitter.fire();
  }

  lenses(doc) {
    const rel = this.getRepo() && this.rel(doc.uri.fsPath);
    const bugs = rel && this.fileBugsMap[rel];
    if (!bugs || !bugs.length) return [];
    return [new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
      title: `$(history) DejaVu: ${bugs.length} past bug${bugs.length > 1 ? "s" : ""} fixed in this file. Click to see them before you change it`,
      command: "dejavu.fileBugs",
      arguments: [rel],
    })];
  }

  async pickFileBug(rel, showBug) {
    const bugs = this.fileBugsMap[rel] || [];
    const pick = await vscode.window.showQuickPick(bugs.map((b) => ({
      label: `$(bug) ${b.title}`, description: `${b.commit} · ${String(b.date).slice(0, 10)} · ${b.author}`,
      detail: b.root_cause, bug: b,
    })), { title: `Past bugs fixed in ${rel}`, placeHolder: "Pick one to see what broke and how it was fixed" });
    if (pick) showBug(pick.bug, rel);
  }

  // ---------- 4. failed terminal command ----------
  watchTerminal() {
    const w = vscode.window;
    if (typeof w.onDidStartTerminalShellExecution !== "function" || typeof w.onDidEndTerminalShellExecution !== "function") return;
    const outputs = new WeakMap();
    this.ctx.subscriptions.push(
      w.onDidStartTerminalShellExecution((e) => {
        let text = "";
        const done = (async () => {
          try {
            for await (const chunk of e.execution.read()) { text += chunk; if (text.length > 60000) text = text.slice(-40000); }
          } catch { /* stream closed */ }
          return text;
        })();
        outputs.set(e.execution, done);
      }),
      w.onDidEndTerminalShellExecution(async (e) => {
        if (this.cfg().get("offerHelpOnFailedCommand") === false) return;
        const code = e.exitCode;
        if (code === undefined || code === 0 || code === 130 || Date.now() - this.lastCommandPrompt < 20000) return;
        const cmd = (e.execution.commandLine && e.execution.commandLine.value || "").trim();
        if (!cmd || /^(cd|ls|dir|clear|cls|exit|git (status|log|diff))\b/i.test(cmd)) return;
        this.lastCommandPrompt = Date.now();
        const out = await Promise.race([outputs.get(e.execution) || "", new Promise((r) => setTimeout(() => r(""), 1500))]);
        const clean = String(out).replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, "").trim();
        const pick = await vscode.window.showWarningMessage(`"${cmd.slice(0, 60)}" failed (exit ${code}). Ask DejaVu what went wrong?`, "Ask DejaVu");
        if (pick) await this.askAbout(`Command failed: ${cmd} (exit code ${code})\n${clean.slice(-6000)}`);
      }),
    );
  }
}

module.exports = { Coding };
