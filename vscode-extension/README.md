# DejaVu: your project's bug memory

DejaVu remembers every bug your team has fixed. When something breaks, it tells you what worked last time. When a new commit looks like an old bug, it warns you before you release.

## What it does

- **Learns from your commits.** Open a git repository and DejaVu reads its history. For every bug fix it remembers what broke, why, and how it was fixed. New commits are picked up as you make them.
- **Warns before it breaks.** When you commit a change that looks like a bug you already fixed, a warning pops up with the old fix and what to check.
- **Answers "what broke?"** Select an error in the editor or the terminal, right-click, and choose **Ask About This Error**. DejaVu shows:
  - the past bug with the same cause, and how it was fixed
  - the recent commit that probably caused it
  - what to do, and what not to try
- **Gets smarter.** When you fix something new, save the fix from the answer panel. Next time, DejaVu knows it.

Everything appears in the **DejaVu** sidebar: early warnings, bugs learned and recent commits.

## Setup

The extension talks to a **DejaVu server**, which holds the memory (Hindsight) and the AI model. Your API keys stay on the server and never go in the extension.

1. Run a DejaVu server, either your own (see the project README: `uvicorn backend.app:app --port 8000`) or one your team hosts.
2. In VS Code settings, set **DejaVu: Server Url** if it isn't `http://localhost:8000`.
3. If the server sets `DEJAVU_API_TOKEN`, run **DejaVu: Set Access Token**. The token is kept in VS Code's secret storage.
4. Open a git repository. DejaVu asks once before connecting it.

A server on your own computer can read any local folder. A server on another machine can only read repositories that have a public GitHub `origin`.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `dejavu.serverUrl` | `http://localhost:8000` | Address of your DejaVu server |
| `dejavu.autoConnect` | `ask` | `ask` once per repo, connect `always`, or `never` (connect manually) |
| `dejavu.commitsToRead` | `30` | Past commits to read when a repo is first connected |
| `dejavu.pollSeconds` | `60` | How often to check for new warnings |

## Privacy

When a repository is connected, the DejaVu server reads its commit messages, the list of changed files and small diff excerpts of source files. It sends them to the AI model configured on that server and stores what it learns in that server's memory. Nothing is sent before you agree to connect the repository. The extension never changes your code or your git history.

## Commands

- `DejaVu: Ask About This Error`
- `DejaVu: Ask About Terminal Selection`
- `DejaVu: Connect This Repository`
- `DejaVu: Disconnect This Repository`
- `DejaVu: Check for New Commits`
- `DejaVu: Open Web App`
- `DejaVu: Set Access Token`
