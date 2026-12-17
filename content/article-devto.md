We asked an LLM why our Electron app crashed on launch. It answered with 85% confidence. It was wrong. We had fixed that exact crash a few weeks earlier. The fix was sitting in our git history, with a commit message that explained it. The model just had no way to know.

Most bugs in a real codebase aren't new. They're regressions: someone re-enables a setting a fix turned off, or copies a pattern that broke last quarter. The knowledge that would prevent them already exists in commit messages and postmortems. It just isn't anywhere the next person, or the next model call, can see it.

So we built **DejaVu**: an agent that reads a repository's history, remembers every bug the team fixed, and uses that memory while you code. The memory layer is [Hindsight, an open-source agent memory system](https://github.com/vectorize-io/hindsight), and most of the interesting decisions came from figuring out what to store and when to recall it.

## What it does

DejaVu is a server, a web app, a VS Code extension and an MCP tool for AI coding agents:

1. **Connect a repo.** DejaVu reads the commit history. An LLM decides which commits fixed bugs, and each fix (symptoms, root cause, what worked, files changed) is **retained** into a Hindsight memory bank.
2. **Watch new commits.** Every new commit is checked against memory. If it changes the same thing that caused a past bug, DejaVu raises an early warning before anything breaks.
3. **Help while coding.** In VS Code, saving a file checks your uncommitted diff against past bugs. Risky lines get a squiggle and a quick fix: *Fix it like last time*.
4. **Answer "what broke?"** Paste an error, or let a failed terminal command trigger it. DejaVu **recalls** similar past incidents and answers with the proven fix and the commit that most likely caused it.
5. **Give AI agents the same memory.** Through MCP, agents like Antigravity, Cursor or Claude Code check their own edits against past bugs and save each new fix.

The on-call memory can also start from real public postmortems (Cloudflare, AWS, GitHub, Slack and others), so it is useful before your team has logged a single incident.

![Architecture: VS Code extension and web app → DejaVu server → Hindsight memory bank + LLM](https://raw.githubusercontent.com/Abhijith12371/Dejavu/main/content/architecture.png)

## The core problem: an agent without memory is fluent, not right

We took nine real bugs from a whiteboard desktop app we maintain: an ESM/CommonJS crash on launch, a Postgres row-level-security policy that recursed infinitely, a seeding bug that created hundreds of duplicate folders, and so on. Then we wrote nine *new* problem reports. Eight describe one of those bugs in different words. One matches nothing.

We taught an empty Hindsight bank the bugs in stages (0, 3, 6, then all 9) and asked the same nine questions after each stage:

| Bugs in memory | Questions answered with the right past fix | Average confidence |
|---|---|---|
| 0 | 0 / 8 | 69% |
| 3 | 3 / 8 | 77% |
| 6 | 6 / 8 | 82% |
| 9 | 8 / 8 | 89% |

Look at the first row. With no memory, the model got zero right and was still **69% confident on average**: 85% on the launch crash, 92% on the RLS recursion. That's the failure mode that matters in production. The agent isn't uncertain. It's fluent, and you lose an hour on a plausible generic checklist.

With memory, accuracy climbed with every stage. The question that matched no past bug was handled honestly at every stage: DejaVu said it hadn't seen it before instead of forcing a match. The script that produces these numbers is in the repo (`scripts/learning_curve.py`).

The same effect is easy to see on a single alert. Here's one triaged twice, with the same LLM and the same prompt. The only difference is memory:

![Same alert, same model. Left: no memory, every step is "generic best practice". Right: Hindsight recalls Cloudflare's 2019 WAF outage, and the steps cite it.](https://raw.githubusercontent.com/Abhijith12371/Dejavu/main/content/without-vs-with-memory.png)

## How Hindsight is wired in

Each fix becomes one narrative document, retained with enough structure to filter and cite later:

```python
def retain(self, content: str, *, context: str, incident_id: str | None,
           service: str | None, kind: str, timestamp: str | None = None,
           document_id: str | None = None) -> None:
    tags = [f"kind:{kind}"]
    if service:
        tags.append("service:" + re.sub(r"[^a-z0-9]+", "-", service.lower()).strip("-"))
    ...
    self.client.retain(
        bank_id=self.bank_id,
        content=content,
        context=context,
        timestamp=timestamp or datetime.now(timezone.utc).isoformat(),
        document_id=document_id,
        metadata=metadata,
        tags=tags,
    )
```

Three details turned out to matter:

- **`document_id` is the incident ID.** Re-reading a repo or re-seeding postmortems updates memories instead of duplicating them, so the server can restart and re-read history safely.
- **`timestamp` is when the bug was fixed,** not when we ingested it, so Hindsight keeps "last week" and "two years ago" distinct.
- **The bank has a mission and a disposition.** We create the bank with a retain mission that says "keep exact commands, config keys and error strings verbatim", and with high skepticism and literalism. Error strings are the best search keys in debugging. Paraphrasing `Named export 'BrowserWindow' not found` into "an import problem" destroys the signal. The [Hindsight docs](https://hindsight.vectorize.io/) cover these bank settings, and they were worth reading before writing any code.

For questions across the whole history, like "what keeps breaking in this service?", we use Hindsight's `reflect`, which reasons over the bank and cites incidents.

## Memory is the source of truth; the model is only the judge

The early-warning check is where memory pays off most, and where we got burned first. When a new commit lands, DejaVu recalls the most similar past bugs, then asks the LLM whether this commit repeats one:

```python
mems = self.memory.recall(query, limit=10)
...
w = self.llm.chat_json([{"role": "system", "content": WARN_PROMPT},
                        {"role": "user", "content": f"## New commit\n{msg}\n\n## Past bugs from memory\n{bugs}"}])
related = [i for i in (w.get("related") or []) if i in past]
if not w.get("risky") or not related:
    return None
```

That `if i in past` line looks boring. It's the most important line in the feature. An LLM can produce a bug ID that looks plausible but wasn't among the recalled memories. A warning that cites a bug that doesn't exist is worse than no warning, because it teaches people to ignore warnings. So a warning only fires if it points at something recall actually returned.

The prompt pushes the same way: sharing a file name or topic is not enough. The commit has to change *the same mechanism*, and a commit that adds a test for the old bug is explicitly not risky. Otherwise every commit touching a file with history would look "high risk".

## Fixes you can trust: exact edits or nothing

"Fix it like last time" sends the model three things: the current file, the past bug from memory, and the actual diff of the commit that fixed it. The model returns find-and-replace edits. We don't apply anything we can't locate exactly:

```python
count = by_path[path].count(find)
...
if count != 1:
    rejected.append({"file": path, "reason": "the text to change was not found exactly once"})
    continue
edits.append({"file": path, "find": find, "replace": repl})
```

An edit whose target appears zero times or twice is rejected, and the user sees why. Accepted edits open in a diff view first, and the extension never commits.

## What it looks like

In our whiteboard app, we changed the Electron preload build from `format: 'cjs'` to `format: 'es'` and saved. About 20 seconds later, the line had a warning:

> **High risk:** the preload build's output format was switched from 'cjs' to 'es', so preload.cjs will contain ESM code. This repeats the earlier failure where Electron's main and preload were emitted as ESM instead of CommonJS.

It linked commit `361c2d9`, where that crash was originally fixed. *Fix it like last time* proposed restoring `format: 'cjs'`, shown side by side. One click, and the file was back to the working build.

Without memory, the same diff gets a generic "consider testing your build configuration". With memory, it gets the exact past failure, the commit that fixed it, and the fix.

![VS Code: the risky line underlined, with the "Fix it like last time" quick fix](https://raw.githubusercontent.com/Abhijith12371/Dejavu/main/content/vscode-warning.png)

## Lessons

**1. Store decisions, not documents.** We don't retain raw commit messages. Each fix is rewritten into one narrative: symptom, exact error, root cause, what worked, what failed, files touched. A query like "app crashes on launch" has to land on the right bug even when the original commit said "fix desktop launch, sync and RLS". The write path deserves as much design as the read path.

**2. Let memory veto the model.** Anything the LLM claims about the past should be checked against what recall actually returned. The `if i in past` filter turned a flaky feature into a dependable one.

**3. Precision beats volume.** Our first per-file view ("N past bugs fixed in this file") was wrong: one commit fixed ten bugs across 26 files, so every file claimed all ten. Now each fix records only the files *its* change touched. Similarly, a working tree with 34 changed files blew past the diff budget and cut off the file we had just saved; now the saved file is checked first.

**4. "I haven't seen this" is a feature.** The best result of the learning-curve test wasn't 8/8. It was the new problem being called new at every stage.

**5. Watch your client's threading model.** The Hindsight Python client drives aiohttp on an event loop bound to the thread that created it. FastAPI runs handlers on a thread pool, so we got "Timeout context manager should be used inside a task" errors. A tiny proxy that runs every memory call on one dedicated thread fixed it.


## Why this matters

Teams already pay for this knowledge, in postmortems nobody re-reads. What's missing is a place to put it that the next engineer and the next model call can use. [Agent memory](https://vectorize.io/what-is-agent-memory) is that place. Once DejaVu had it, it stopped being a confident guesser and started being the colleague who says, "we've seen this before, here's what fixed it."

The code is on GitHub: [github.com/Abhijith12371/Dejavu](https://github.com/Abhijith12371/Dejavu). The VS Code extension is on the Marketplace as **NagulaVSSAbhijith.dejavu-oncall**, and the MCP tool is in the repo's `mcp/` folder.


## Watch it in action

{% embed https://youtu.be/fzePv8gKh8Q %}
