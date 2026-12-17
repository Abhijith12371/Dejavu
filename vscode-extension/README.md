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
- **Works with your AI agent.** One click (**DejaVu: Add to AI Agent**, the ✨ button in the sidebar) gives **Antigravity, Cursor, Windsurf or Claude Code** DejaVu's memory as MCP tools. The agent checks its own edits against past bugs, asks about errors, and saves each new fix. In VS Code, agent mode gets DejaVu automatically.

Everything appears in the **DejaVu** sidebar: early warnings, bugs learned and recent commits.

## Setup

1. Install the extension and open a git repository.
2. Run **DejaVu: Set Up** (the sidebar offers it too). It asks for two things:
   - **Your GitHub**: sign in with GitHub (public repositories, or public and private), or paste a read-only GitHub token that can read only the repositories you choose.
   - **Your AI key**: DeepSeek, OpenAI, Groq, OpenRouter, or any OpenAI-compatible API. DejaVu runs on your own AI account.
3. DejaVu asks once before connecting the repository, then reads its history.

Your GitHub sign-in gives you **your own workspace** on the server: your repositories and the bugs DejaVu learned from them are never shown to anyone else. Your keys are kept in VS Code's secret storage, sent only over https to your DejaVu server, and held there in memory only, never saved to disk or logs.

**You don't need to run a server.** DejaVu uses the hosted server at https://dejavu.abhijith71.dev by default.

**Optional, for teams that want to keep everything on their own machines:** run your own DejaVu server. Start it with `uvicorn backend.app:app --port 8000` (see the project README) and set **DejaVu: Server Url** to `http://localhost:8000`. A server on your own computer can read local folders and uses the keys in its own `.env`. If a team server gives you its access token, use **DejaVu: Set Server Access Token** instead of your own keys.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `dejavu.serverUrl` | `https://dejavu.abhijith71.dev` | Address of your DejaVu server (use `http://localhost:8000` for your own) |
| `dejavu.ai.baseUrl` | `https://api.deepseek.com` | Your AI provider's OpenAI-compatible address (set by **DejaVu: Set Up**) |
| `dejavu.ai.model` | `deepseek-chat` | The AI model used with your key |
| `dejavu.autoConnect` | `ask` | `ask` once per repo, connect `always`, or `never` (connect manually) |
| `dejavu.commitsToRead` | `30` | Past commits to read when a repo is first connected |
| `dejavu.pollSeconds` | `60` | How often to check for new warnings |
| `dejavu.checkChangesOnSave` | `true` | Check uncommitted changes against past bugs when you save (at most every 30 s) |
| `dejavu.showPastBugsInFiles` | `true` | Note at the top of files where bugs were fixed before |
| `dejavu.offerHelpOnFailedCommand` | `true` | Offer help when a terminal command fails |

## Your AI agent

After **DejaVu: Set Up**, run **DejaVu: Add to AI Agent** (or click ✨ in the DejaVu sidebar) and pick your agents. DejaVu adds itself to their MCP settings, using this editor's own runtime, so nothing else needs installing. Then ask the agent: *"Use DejaVu to learn this repository."*

The agent gets six tools: past bugs in a file, check my changes, ask about an error, remember a fix, learn the repository, and insights. To use DejaVu's memory, the agent needs your DejaVu keys, so they are written into that agent's settings file (DejaVu asks first). **DejaVu: Remove from AI Agents** and **DejaVu: Remove My Keys** take them out again. In VS Code's own agent mode nothing is written: the keys are read from secret storage each time.

## Privacy

When you check changes or ask for a fix, the diff or the files involved are sent to your DejaVu server and its AI model. When a repository is connected, the DejaVu server reads its commit messages, the list of changed files and small diff excerpts of source files. It sends them to your AI provider with your key (or the server's own AI, if you use its access token) and stores what it learns in your workspace's memory. Nothing is sent before you agree to connect the repository. The extension changes your code only when you click **Apply** on a suggested fix, and it never commits or touches your git history.

## Commands

- `DejaVu: Ask About This Error`
- `DejaVu: Ask About Terminal Selection`
- `DejaVu: Check My Changes Against Past Bugs`
- `DejaVu: Suggest a Fix`
- `DejaVu: Connect This Repository`
- `DejaVu: Disconnect This Repository`
- `DejaVu: Check for New Commits`
- `DejaVu: Open Web App`
- `DejaVu: Set Up (your GitHub and AI key)`
- `DejaVu: Remove My Keys`
- `DejaVu: Set Server Access Token`
- `DejaVu: Add to AI Agent (Antigravity, Cursor, Claude Code…)`
- `DejaVu: Remove from AI Agents`
