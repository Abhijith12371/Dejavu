# DejaVu for AI coding agents (MCP)

Gives an AI agent, such as **Antigravity, Cursor, Claude Code or VS Code's agent mode**, DejaVu's memory of
every bug your project already fixed. The agent can then check its own changes against past bugs before
you ever see them, and save each new fix so it is recognized next time.

**Easiest:** install the DejaVu VS Code extension (works in Antigravity, Cursor and Windsurf too), run **DejaVu: Set Up**, then **DejaVu: Add to AI Agent**. It does everything below for you.

The manual way: it is one file, [`dejavu_mcp.py`](dejavu_mcp.py): Python 3.9 or newer, nothing to install.

## Tools the agent gets

| Tool | When the agent uses it |
|---|---|
| `dejavu_past_bugs_in_file` | Before editing a file: which bugs were fixed here before, and how |
| `dejavu_check_changes` | After editing: does the uncommitted change repeat a past bug? |
| `dejavu_ask` | A test, build or command fails: have we seen this, and what fixed it? |
| `dejavu_remember_fix` | After fixing a bug: save it so DejaVu learns |
| `dejavu_learn_repo` | Connect the repository, so DejaVu reads its git history |
| `dejavu_insights` | What keeps breaking across all past bugs |

## Set up

1. Download `dejavu_mcp.py` somewhere, e.g. `C:\tools\dejavu_mcp.py` or `~/tools/dejavu_mcp.py`.
2. Add it to your agent's MCP settings (below), with your keys:
   - `DEJAVU_GITHUB_TOKEN`: a GitHub token (for private repositories it needs *Contents: read-only*)
   - `DEJAVU_AI_KEY`: your AI key (DeepSeek by default; set `DEJAVU_AI_BASE_URL` and `DEJAVU_AI_MODEL`
     for OpenAI, Groq, OpenRouter...)
   - Running your own DejaVu server? Set `DEJAVU_URL`, and `DEJAVU_TOKEN` if it has an access token.

   Your keys stay in your agent's settings and are sent only to the DejaVu server, and only over https
   (or to a server on this computer).
3. Ask the agent: *"Use DejaVu to learn this repository."* Then work as usual.

### Antigravity

Agent panel → **⋯** → **MCP Servers** → **Manage MCP Servers** → **View raw config**, and add:

```json
{
  "mcpServers": {
    "dejavu": {
      "command": "python",
      "args": ["C:/tools/dejavu_mcp.py"],
      "env": {
        "DEJAVU_GITHUB_TOKEN": "your GitHub token",
        "DEJAVU_AI_KEY": "your AI key"
      }
    }
  }
}
```

### Cursor

The same `mcpServers` block, in `.cursor/mcp.json` in your project (or `~/.cursor/mcp.json` for all projects).

### Claude Code

```bash
claude mcp add dejavu -e DEJAVU_GITHUB_TOKEN=... -e DEJAVU_AI_KEY=... -- python /path/to/dejavu_mcp.py
```

### VS Code (agent mode)

`.vscode/mcp.json`:

```json
{
  "servers": {
    "dejavu": {
      "command": "python",
      "args": ["${userHome}/tools/dejavu_mcp.py"],
      "env": { "DEJAVU_GITHUB_TOKEN": "...", "DEJAVU_AI_KEY": "..." }
    }
  }
}
```

The tool finds your project from the folder the agent starts it in. If your agent starts it somewhere else,
set `DEJAVU_REPO` to the project folder, or the agent can pass `repo_path`.

## Tip

Add this to your agent's rules (e.g. `AGENTS.md`, `.cursorrules`, or Antigravity's rules):

> Before editing a file, call `dejavu_past_bugs_in_file`. After editing, call `dejavu_check_changes` and fix
> anything it flags. When something fails, call `dejavu_ask`. After fixing a bug, call `dejavu_remember_fix`.
