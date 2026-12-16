# DejaVu: your project's bug memory

DejaVu remembers every bug your team has fixed. When something breaks, it tells you what worked last time. When a new commit looks like an old bug, it warns you before you release.

## What it does

- **Learns from your commits.** Open a git repository and DejaVu reads its history. For every bug fix it remembers what broke, why, and how it was fixed. New commits are picked up as you make them.
- **Warns before it breaks.** When you commit a change that looks like a bug you already fixed, a warning pops up with the old fix and what to check.
- **Answers "what broke?"** Select an error in the editor or the terminal, right-click, and choose **Ask About This Error**. DejaVu shows:
  - the past bug with the same cause, and how it was fixed
  - the recent commit that probably caused it
  - what to do, and what not to try
- **Checks your code as you work.** When you save, DejaVu compares your uncommitted changes with past bugs. A line that repeats one gets a yellow squiggle, with a lightbulb: **Fix it like last time**.
- **Suggests fixes, you decide.** From a warning, an answer or a selection (**DejaVu: Suggest a Fix**), DejaVu writes a fix based on how the bug was fixed before. You see a side-by-side preview, and nothing changes until you click **Apply**. It never commits.
- **Warns about risky files.** Files where bugs were fixed before show a note at the top: "2 past bugs fixed in this file". Click it to see what broke and how it was fixed.
- **Explains failed commands.** When a terminal command such as `npm test` fails, DejaVu offers to explain it, with no copy and paste.
- **Gets smarter.** When you fix something new, save the fix from the answer panel. Next time, DejaVu knows it.

Everything appears in the **DejaVu** sidebar: early warnings, bugs learned and recent commits.

## Setup

The extension talks to a **DejaVu server**, which holds the memory (Hindsight) and the AI model. Your API keys stay on the server and never go in the extension.

1. Run a DejaVu server, either your own (see the project README: `uvicorn backend.app:app --port 8000`) or one your team hosts.
2. The extension uses the hosted server `https://dejavu.abhijith71.dev` by default. To use your own, set **DejaVu: Server Url** in VS Code settings.
3. If the server sets `DEJAVU_API_TOKEN`, run **DejaVu: Set Access Token**. The token is kept in VS Code's secret storage.
4. Open a git repository. DejaVu asks once before connecting it.

A server on your own computer can read any local folder. A server on another machine can only read repositories that have a public GitHub `origin`.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `dejavu.serverUrl` | `https://dejavu.abhijith71.dev` | Address of your DejaVu server (use `http://localhost:8000` for your own) |
| `dejavu.autoConnect` | `ask` | `ask` once per repo, connect `always`, or `never` (connect manually) |
| `dejavu.commitsToRead` | `30` | Past commits to read when a repo is first connected |
| `dejavu.pollSeconds` | `60` | How often to check for new warnings |
| `dejavu.checkChangesOnSave` | `true` | Check uncommitted changes against past bugs when you save (at most every 30 s) |
| `dejavu.showPastBugsInFiles` | `true` | Note at the top of files where bugs were fixed before |
| `dejavu.offerHelpOnFailedCommand` | `true` | Offer help when a terminal command fails |

## Privacy

When you check changes or ask for a fix, the diff or the files involved are sent to your DejaVu server and its AI model. When a repository is connected, the DejaVu server reads its commit messages, the list of changed files and small diff excerpts of source files. It sends them to the AI model configured on that server and stores what it learns in that server's memory. Nothing is sent before you agree to connect the repository. The extension changes your code only when you click **Apply** on a suggested fix, and it never commits or touches your git history.

## Commands

- `DejaVu: Ask About This Error`
- `DejaVu: Ask About Terminal Selection`
- `DejaVu: Check My Changes Against Past Bugs`
- `DejaVu: Suggest a Fix`
- `DejaVu: Connect This Repository`
- `DejaVu: Disconnect This Repository`
- `DejaVu: Check for New Commits`
- `DejaVu: Open Web App`
- `DejaVu: Set Access Token`
