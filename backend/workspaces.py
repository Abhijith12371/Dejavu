"""Personal workspaces: anyone can use a shared DejaVu server with their own GitHub sign-in and AI key.

Who you are comes from GitHub (the token is checked with GitHub's /user API), so nobody can open another
person's workspace. Each person gets their own memory bank, repo list and clones. Their keys are held in
this process's memory only: never written to disk, never logged.
"""
from __future__ import annotations

import hashlib
import ipaddress
import logging
import socket
import threading
import time
from urllib.parse import urlparse

import httpx

log = logging.getLogger("dejavu.workspaces")

DEFAULT_AI = {"base_url": "https://api.deepseek.com", "model": "deepseek-chat"}


class WorkspaceError(Exception):
    def __init__(self, message: str, status: int = 401):
        super().__init__(message)
        self.status = status


def _check_ai_url(url: str) -> str:
    """The AI address comes from the user, and this server calls it: only public https addresses."""
    u = urlparse(url)
    if u.scheme != "https" or not u.hostname:
        raise WorkspaceError("The AI address must start with https://", 400)
    try:
        addrs = {a[4][0] for a in socket.getaddrinfo(u.hostname, u.port or 443, proto=socket.IPPROTO_TCP)}
    except OSError:
        raise WorkspaceError(f"Can't find the AI address {u.hostname}", 400)
    for a in addrs:
        ip = ipaddress.ip_address(a.split("%")[0])
        if not ip.is_global:
            raise WorkspaceError("The AI address must be a public internet address", 400)
    return url.rstrip("/")


class Workspaces:
    def __init__(self, factory):
        self.factory = factory          # (bank, login, github_token, llm_conf) -> Workspace
        self._lock = threading.Lock()
        self._by_bank: dict[str, object] = {}
        self._who: dict[str, tuple[int, str, float]] = {}   # sha256(token) -> (github id, login, checked at)
        self._ai_ok: dict[str, float] = {}                  # base urls already checked

    def _identify(self, token: str) -> tuple[int, str]:
        key = hashlib.sha256(token.encode()).hexdigest()
        hit = self._who.get(key)
        if hit and time.time() - hit[2] < 3600:
            return hit[0], hit[1]
        try:
            r = httpx.get("https://api.github.com/user", timeout=15, headers={
                "Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                "User-Agent": "dejavu-server"})
        except httpx.HTTPError:
            raise WorkspaceError("Couldn't reach GitHub to check your sign-in. Try again in a moment.", 503)
        if r.status_code != 200:
            raise WorkspaceError("GitHub didn't accept your GitHub sign-in or token. Run \"DejaVu: Set Up\" again.")
        d = r.json()
        self._who[key] = (int(d["id"]), str(d.get("login") or d["id"]), time.time())
        return int(d["id"]), str(d.get("login") or d["id"])

    def get(self, github_token: str, ai: dict):
        gid, login = self._identify(github_token)
        base_url = ai.get("base_url") or DEFAULT_AI["base_url"]
        if base_url not in self._ai_ok:
            _check_ai_url(base_url)
            self._ai_ok[base_url] = time.time()
        conf = {"api_key": ai.get("api_key"), "base_url": base_url,
                "models": [ai.get("model") or DEFAULT_AI["model"]]}
        bank = f"dejavu-gh-{gid}"
        with self._lock:
            ws = self._by_bank.get(bank)
            if ws is None:
                log.info("new personal workspace for GitHub user %s", login)
                ws = self.factory(bank, login, github_token, conf)
                self._by_bank[bank] = ws
        # the latest keys win (a user may change their AI provider or GitHub token)
        ws.repos.github_token = github_token
        ws.llm.api_key, ws.llm.base_url, ws.llm.models = conf["api_key"] or "", conf["base_url"].rstrip("/"), conf["models"]
        return ws
