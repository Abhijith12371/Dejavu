# Changelog

## 0.1.0

- First version: connect a repository, learn bug fixes from commits, early warnings on new commits, ask about an error, save fixes to memory.

## 0.1.1

- Works with an online DejaVu server: reads the repo from GitHub and checks again after you push.

## 0.2.0

- Checks uncommitted changes on save and underlines lines that repeat a past bug, with a "Fix it like last time" quick fix
- Suggest a Fix: writes a fix based on how the bug was fixed before, shows a side-by-side preview, applies only when you click Apply
- "N past bugs fixed in this file" note at the top of files
- Offers to explain a failed terminal command

## 0.2.1

- Uses the hosted DejaVu server by default, so Open Web App opens the online app

## 0.2.2

- On save, checks the file you just saved first (big unrelated changes no longer hide it)
- Shows "DejaVu is checking..." and the result in the status bar

## 0.2.3

- If the server cannot read your repository (for example, it is private on GitHub), the sidebar and a popup say why instead of showing 0 bugs

## 0.3.0

- Bring your own keys: **DejaVu: Set Up** signs you in with GitHub (or takes a read-only GitHub token) and takes your own AI key (DeepSeek, OpenAI, Groq, OpenRouter or any OpenAI-compatible API)
- Your own workspace on the server: your repositories and learned bugs are separate from everyone else's
- Private repositories work with your own GitHub sign-in or token
- Keys stay in VS Code's secret storage and are only sent over https
- Answers say clearly when the AI key is missing or wrong

## 0.3.1

- After **DejaVu: Set Up**, your own GitHub sign-in and AI key are used even if a server access token is also saved
- Clearer message when your GitHub sign-in cannot read a private repository

## 0.3.2

- Easier to find in the Marketplace (more search keywords)

## 0.4.0

- **Add to AI Agent**: one click gives Antigravity, Cursor, Windsurf or Claude Code DejaVu's memory as MCP tools (past bugs in a file, check my changes, ask about an error, remember a fix, learn the repository, insights). It runs on the editor's own runtime, so no Node or Python is needed.
- VS Code agent mode gets DejaVu automatically, with your keys read from secret storage.
- Removing your keys also removes DejaVu from your agents' settings.


## 0.4.1

- The Marketplace page now says clearly that you don't need to run your own server.

## 0.4.2

- Clearer Marketplace page.
