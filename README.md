# DejaVu: the on-call agent that has seen this before

> It's 2 a.m. and payments are down. The engineer on call has never seen this failure. Someone on the team fixed the exact same thing in June and again in August, and the second time they wrote down that **restarting the pods doesn't help**. That knowledge sits in a postmortem doc nobody will open tonight.

**DejaVu** is an incident-response agent built on [Hindsight](https://hindsight.vectorize.io/) memory. It remembers every production incident your team has resolved: error signatures, root causes, the fixes that worked, the fixes that **failed**, who resolved it and how long it took. When a new alert fires, it recalls the most similar past incidents and writes a triage brief grounded in your own history. Every resolution and every "that step didn't help" click goes back into memory, so the next incident is handled better.

| | Without memory | With Hindsight memory |
|---|---|---|
| Root cause | "Check recent deploys, check dependencies…" | "Same as INC-2118: a CronJob holding transactions open; kill `idle in transaction` sessions" |
| Steps | Generic best practice | Exact commands that worked before, cited by incident ID |
| What to avoid | Nothing | "Don't restart pods. It bought 4 minutes in INC-2041 and INC-2118" |
| Escalate to | "service owner" | "Priya Raman, who resolved both previous occurrences" |
| Confidence | 10% | 85% |

## The demo story (about 3 minutes)

1. **Load history.** Click *Load incident history*. Twelve realistic postmortems from the past six months (Postgres pool exhaustion, Redis OOM, Kafka poison messages, expired mTLS certs, JVM OOMKills, and others) are retained into a Hindsight bank.
2. **Scenario 1, a recurring incident.** Click *Compare: without vs with memory*. The memory-less agent gives generic advice. DejaVu recognises INC-2041 and INC-2118, names the root cause and warns that restarts never helped.
3. **Scenario 2, a novel incident (DNS timeouts in checkout).** Memory has nothing relevant, and DejaVu says so honestly with low confidence. Resolve it: *Fill demo resolution → Commit postmortem to memory*.
4. **Scenario 3, the next day: the same root cause on a different service.** DejaVu now recalls the postmortem you just wrote and recommends the CoreDNS/ndots fix. **This is the learning curve.**
5. **Scenario 4, Kafka lag.** Memory shows the poison message from INC-2079, the DLQ that cut time to resolve from 96 to 12 minutes in INC-2189, and that adding consumers beyond the partition count is useless. It also has to reason about something new: the DLQ itself is now failing because of an ACL change.
6. **Reliability insights tab.** Hindsight `reflect` reasons over the whole bank: recurring patterns, actions that keep failing, and preventive investments.

## How Hindsight memory is used

| Hindsight operation | Where | What it does in DejaVu |
|---|---|---|
| `create_bank` with `mission`, `retain_mission`, `reflect_mission` and a disposition (skepticism 4, literalism 4) | [backend/memory.py](backend/memory.py) | Configures an "SRE memory" that keeps exact error strings and commands verbatim and doesn't over-trust single anecdotes |
| `retain` of postmortems (`context="incident postmortem"`, `document_id=INC-xxxx`, `timestamp=resolved_at`, `tags=[service:…, kind:postmortem]`) | seed, `/resolve` | Each resolved incident becomes long-term memory. `document_id` makes re-seeding idempotent, and the timestamp gives Hindsight a timeline for temporal recall |
| `retain` of step feedback (`kind:step-feedback`) | the *worked* / *didn't help* buttons | Learns from what happens during the incident, not only after it. Failed steps show up later under "Don't do this" |
| `recall` (multi-strategy: semantic + keyword + graph + temporal) | `/triage` | Query = service + alert + error-signature log lines. Returns facts, experiences and consolidated observations linked back to incident IDs |
| `reflect` | Reliability insights tab | Reasoning over the whole bank, beyond the top-k results, for weekly reviews and new on-call briefings |
| `list_memories` | Memory bank tab and header counter | Makes the memory visible: you can watch it grow |

The **with / without** comparison calls the same LLM with the same prompt. The only difference is the memory, which isolates what Hindsight adds.

## Architecture

```
frontend/ (vanilla HTML/CSS/JS, no build step)
   │  fetch
backend/app.py      FastAPI: incidents, triage, feedback, resolve, insights, memories
backend/agent.py    recall → prompt → JSON brief → sanitise (drop hallucinated incident IDs) → learn
backend/memory.py   HindsightMemory (real) | LocalMemory (keyword fallback, demo-only)
backend/llm.py      OpenAI-compatible client (Groq, DeepSeek, …): JSON mode, <think> stripping, repair retry,
                    model fallback (gpt-oss-120b → qwen3-32b), 429 back-off
data/incidents.json 12 synthetic postmortems; data/scenarios.json 4 live demo alerts
```

Edge cases handled:
- The LLM returns malformed JSON or prose, or wraps it in `<think>` tags: the client extracts the JSON, retries once with a repair prompt, then falls back to the second model.
- No LLM key or Groq is down: a heuristic brief is built directly from the recalled postmortems, and the UI labels it.
- Hindsight is unreachable at startup: the server falls back to local keyword memory and the header shows `local fallback memory`.
- The Hindsight sync client runs aiohttp on a thread-bound event loop: every call goes through one dedicated thread, so concurrent requests never fail with event-loop errors.
- The LLM cites an incident ID that doesn't exist: the ID is dropped before it reaches the UI.
- Inputs are validated with pydantic length limits, and all UI rendering is escaped (logs are untrusted text).

## Setup

```bash
pip install -r requirements.txt
cp .env.example .env    # fill in HINDSIGHT_* and GROQ_API_KEY
python scripts/seed.py  # optional: or click "Load incident history" in the UI
uvicorn backend.app:app --port 8000
# open http://localhost:8000
```

**Before each live demo:** run `python scripts/reset_demo.py --yes`, then restart the server. It deletes the bank and re-seeds the 12 historical postmortems, so scenario 3 only matches *after* you resolve scenario 2 on stage.

**Any OpenAI-compatible LLM works.** For example, DeepSeek:
```
LLM_API_KEY=sk-...
LLM_BASE_URL=https://api.deepseek.com
LLM_MODELS=deepseek-chat
```

**Hindsight Cloud:** sign up at https://ui.hindsight.vectorize.io, apply promo code `MEMHACK1218` under Billing, create an API key, and set `HINDSIGHT_BASE_URL=https://api.hindsight.ai` and `HINDSIGHT_API_KEY`.
**Local Hindsight:**
```bash
docker run -it --pull always -p 8888:8888 -p 9999:9999 \
  -e HINDSIGHT_API_LLM_API_KEY=$OPENAI_API_KEY \
  -v $HOME/.hindsight-docker:/home/hindsight/.pg0 images.hindsight.ai/hindsight:latest
```
Then set `HINDSIGHT_BASE_URL=http://localhost:8888`.

## Why this matters (business case)

Many incidents are repeats of something the team has already fixed: the fix exists in somebody's head or in a postmortem nobody reads under pressure. With DejaVu:
- **Lower MTTR on repeat incidents.** In the seed data, the Kafka poison-message class went from 96 to 12 minutes once the fix was known. DejaVu delivers that knowledge to whoever is on call, not only to whoever fixed it last time.
- **Faster on-call onboarding.** New engineers get the team's scar tissue on day one.
- **Postmortems that actually get used.** They become an active memory instead of a wiki graveyard.

Path to adoption: a PagerDuty/Opsgenie webhook opens incidents automatically, a Slack bot posts the brief in the incident channel, and Jira or Confluence postmortems are retained automatically.

## Roadmap
- Ingest alerts from PagerDuty/Alertmanager webhooks and post briefs to Slack
- Per-team banks with a shared org-wide bank for platform incidents
- Hindsight mental models: a living "payments-db failure modes" page that refreshes as incidents land
- Track MTTR before and after DejaVu as the headline metric
