// Talks to a DejaVu server over its HTTP API. No VS Code imports, so it can be tested on its own.
"use strict";

class DejaVuError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function isLocalServer(serverUrl) {
  try {
    const h = new URL(serverUrl).hostname.replace(/^\[|\]$/g, "");
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".localhost");
  } catch {
    return false;
  }
}

/** git@github.com:o/r.git, https://github.com/o/r(.git) -> https://github.com/o/r ; anything else -> null */
function githubUrl(remote) {
  if (!remote) return null;
  const m = String(remote).trim()
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/^ssh:\/\/git@github\.com\//, "https://github.com/")
    .match(/^https:\/\/(?:[^@/]+@)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

function samePath(a, b) {
  const norm = (p) => String(p || "").replace(/[\\/]+/g, "/").replace(/\/$/, "");
  const x = norm(a), y = norm(b);
  return process.platform === "win32" || process.platform === "darwin" ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/** Your own GitHub sign-in (and AI key) win over the server's access token, which opens the server's workspace instead. */
function pickAuth({ token, github, ai }) {
  return github ? { github, ai } : { token };
}

class DejaVuClient {
  /**
   * @param {() => string} getUrl
   * @param {() => Promise<{token?: string, github?: string, ai?: {key: string, baseUrl?: string, model?: string}}|string|undefined>} getAuth
   *   the server's access token and/or the user's own GitHub token and AI key
   */
  constructor(getUrl, getAuth) {
    this.getUrl = getUrl;
    this.getAuth = getAuth;
  }

  async headers() {
    let a = await this.getAuth();
    if (typeof a === "string" || a === undefined) a = { token: a };
    const h = {};
    if (a.token) h.Authorization = `Bearer ${a.token}`;
    if (a.github || (a.ai && a.ai.key)) {
      // personal keys only ever travel over https (or to a server on this computer)
      if (!/^https:\/\//i.test(this.base) && !isLocalServer(this.base)) {
        throw new DejaVuError(`DejaVu only sends your GitHub and AI keys to an https:// server, and ${this.base} is not one.`, 400);
      }
      if (a.github) h["X-GitHub-Token"] = a.github;
      if (a.ai && a.ai.key) {
        h["X-LLM-Key"] = a.ai.key;
        if (a.ai.baseUrl) h["X-LLM-Base-URL"] = a.ai.baseUrl;
        if (a.ai.model) h["X-LLM-Model"] = a.ai.model;
      }
    }
    return h;
  }

  get base() {
    return (this.getUrl() || "").trim().replace(/\/+$/, "");
  }

  async req(method, path, body, timeoutMs = 20000) {
    const auth = await this.headers();
    let r;
    try {
      r = await fetch(this.base + path, {
        method,
        headers: { "Content-Type": "application/json", ...auth },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new DejaVuError(`Can't reach the DejaVu server at ${this.base} (${e.name === "TimeoutError" ? "timed out" : e.message}).`, 0);
    }
    if (!r.ok) {
      let detail = r.statusText;
      try {
        const j = await r.json();
        detail = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail ?? j);
      } catch { /* not JSON */ }
      throw new DejaVuError(r.status === 401 && !detail ? "DejaVu needs your keys: run \"DejaVu: Set Up\"." : detail, r.status);
    }
    return r.json();
  }

  status() { return this.req("GET", "/api/status"); }
  repos() { return this.req("GET", "/api/repos"); }
  repo(id) { return this.req("GET", `/api/repos/${encodeURIComponent(id)}`); }
  connect(source, backfill) { return this.req("POST", "/api/repos", { source, backfill }); }
  sync(id) { return this.req("POST", `/api/repos/${encodeURIComponent(id)}/sync`); }
  disconnect(id) { return this.req("DELETE", `/api/repos/${encodeURIComponent(id)}`); }
  openIncident(data) { return this.req("POST", "/api/incidents", data); }
  triage(id) { return this.req("POST", `/api/incidents/${encodeURIComponent(id)}/triage?memory_on=true`, undefined, 180000); }
  feedback(id, step, worked) { return this.req("POST", `/api/incidents/${encodeURIComponent(id)}/feedback`, { step, worked }); }
  resolve(id, data) { return this.req("POST", `/api/incidents/${encodeURIComponent(id)}/resolve`, data, 60000); }
  fileBugs(id) { return this.req("GET", `/api/repos/${encodeURIComponent(id)}/file-bugs`, undefined, 60000); }
  checkChanges(diff, files) { return this.req("POST", "/api/assist/check", { diff: diff.slice(0, 20000), files }, 120000); }
  suggestFix(problem, files, related) {
    return this.req("POST", "/api/assist/fix", { problem: String(problem).slice(0, 8000), files, related: related || [] }, 240000);
  }

  /** Find this repository on the server without connecting it. */
  async findRepo({ folder, remote }) {
    const gh = githubUrl(remote);
    const list = await this.repos();
    return list.find((r) => (r.kind === "local" && samePath(r.source, folder)))
      || list.find((r) => gh && r.web_url && r.web_url.toLowerCase() === gh.toLowerCase() && r.kind === "github")
      || null;
  }

  /** What to send as the repo source: the folder for a server on this machine, else the public GitHub URL. */
  async sourceFor({ folder, remote }) {
    let readsFolders = isLocalServer(this.base);
    try { readsFolders = readsFolders && (await this.status()).local_folders !== false; } catch { /* older server */ }
    if (readsFolders) return { source: folder };
    const gh = githubUrl(remote);
    if (gh) return { source: gh };
    return {
      error: "Your DejaVu server is on another machine, so it can't read this folder, and the repository has no "
        + "GitHub 'origin' remote. Run DejaVu on this computer, or push the repository to GitHub.",
    };
  }

  /** Ask DejaVu about an error: opens an incident and triages it with memory. */
  async ask(text, service) {
    const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const title = (lines[0] || "Unknown error").slice(0, 200);
    const inc = await this.openIncident({
      service: (service || "unknown").slice(0, 80),
      title,
      alert: lines.length > 1 ? lines.slice(0, 3).join(" ").slice(0, 4000) : "",
      logs: String(text).slice(0, 12000),
    });
    const result = await this.triage(inc.id);
    return { incident: inc, ...result };
  }
}

module.exports = { DejaVuClient, pickAuth, DejaVuError, isLocalServer, githubUrl, samePath };
