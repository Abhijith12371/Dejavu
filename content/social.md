# Ready-to-post text

Nothing below mentions the event itself. The content guide disqualifies posts that do, so don't add it.

---

## 1. LinkedIn post

Post this as the main text. It's under 800 characters.

```
With no memory, our debugging agent got 0 of 8 bugs right.
It was still 69% confident.

So our team gave it memory of every bug we had already fixed.

DejaVu reads a repo's history and retains each fix in Hindsight agent memory: symptom, exact error, root cause, what worked.

What changed:
- Before: "check your build config"
- After: "this repeats the ESM crash fixed in 361c2d9", plus that exact fix
- 0/8 → 8/8 right as memory grew from 0 to 9 bugs
- Unseen bugs still get "I haven't seen this"

Rules that made it trustworthy:
- Only cite IDs recall returned
- Store exact error strings verbatim
- Apply a fix only if its text matches exactly once

Code: github.com/Abhijith12371/Dejavu

#AIAgents #AgentMemory #Hindsight #LLM
```

**Before you post:** tag **Code.in** (type `@Code.in` in the post and pick it from the list). Add a screenshot: `content/without-vs-with-memory.png` works well.

**First comment** (after the article is published):
```
Full write-up, with code: <YOUR ARTICLE LINK>
```

**Second comment:**
```
Here's a link to Hindsight if you want to check it out: https://github.com/vectorize-io/hindsight
```

---

## 2. Article

- File: `content/article.md`, with images `architecture.png` and `without-vs-with-memory.png` in the same folder.
- Title: **Our Debugging Agent Was Confidently Wrong Until It Had Hindsight**
- Publish on Medium, Dev.to or Hashnode (public). On Dev.to you can paste the Markdown directly; upload the two images where they appear.
- Add one more screenshot where the article says `vscode-warning.png`: in VS Code, the underlined line with the "Fix it like last time" quick fix. Press `Win + Shift + S` to take it. If you don't have time, delete that image line.
- Tag Code.in if the platform allows it.

Other title options (all under 10 words):
- We Gave Our Editor Hindsight Memory of Every Bug We Fixed
- How Hindsight Memory Caught a Regression Before We Committed It
- 0/8 to 8/8: Teaching an Agent Our Bug History With Hindsight
- Why Our Agent Only Cites Bugs Hindsight Actually Recalled

---

## 3. Reddit

Make a **Link post** with your article URL on r/sideproject (or r/aiagents, r/llmdevs, r/aimemory).

Title:
```
We gave our debugging agent memory of every bug we fixed (Hindsight). It went from 0/8 to 8/8.
```

---

## 4. YouTube

Upload `video/out/dejavu-walkthrough.mp4` (4:56, 1080p, our own walkthrough) as **Public**.

Title options (pick one):
1. Our AI Agent Remembers Every Bug We Ever Fixed
2. AI Without Memory vs With Memory: Same Bug, Different Answer
3. This Agent Learned From Cloudflare's Outages (Hindsight Memory Demo)
4. Stop Fixing the Same Bug Twice: Agent Memory With Hindsight
5. 0 to 8 out of 8: Watching an AI Agent Learn From Its Mistakes

Description:
```
DejaVu is an on-call and coding agent that remembers every bug your team fixed.

It's built on Hindsight agent memory:
- retain: every fix (symptom, exact error, root cause, what worked, what failed)
- recall: similar past incidents when a new alert fires or a risky change is saved
- reflect: patterns across the whole history

In this walkthrough:
- Installing the DejaVu extension in VS Code and connecting a real project
- DejaVu learns the project's past bug fixes from its commits
- A risky change is caught on save and fixed "like last time"
- Installing DejaVu in Antigravity and connecting a repo
- The Antigravity agent uses DejaVu as an MCP tool and checks past bugs before editing
- Why this matters for AI agents when the context gets big

Code: https://github.com/Abhijith12371/Dejavu
Live app: https://dejavu.abhijith71.dev
VS Code extension: search NagulaVSSAbhijith.dejavu-oncall
Hindsight: https://github.com/vectorize-io/hindsight
Hindsight docs: https://hindsight.vectorize.io/

#AIAgents #AgentMemory #Hindsight
```

---

## 5. Thumbnail (Nano Banana / Gemini)

Attach a photo of yourself (or of your team, and change "the person" to "the people"), then paste:

```
Create a viral YouTube thumbnail, 16:9. Dark navy background. On the left, the person from the attached photo, looking surprised, pointing to the right. On the right, two code-editor panels side by side: the left panel is dull grey with a big red X and the label "NO MEMORY"; the right panel glows green with a check mark and the label "REMEMBERS". Large bold white text across the top: "IT REMEMBERED THE BUG". A small yellow badge in a corner: "0/8 → 8/8". High contrast, clean, readable on a phone, no other text.
```
