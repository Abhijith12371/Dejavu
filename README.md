# DejaVu: the on-call agent that has seen this before

> At 09:14 every edge server's CPU hits 100% and the site returns 502s worldwide, two minutes after a WAF rule push. The on-call engineer's first instinct is "DDoS". That exact instinct cost Cloudflare time in 2019 and again in 2025, and both public postmortems say the fix was the global kill switch, not traffic filtering. **DejaVu remembers that, so your engineer doesn't have to.**

**DejaVu** is an incident-response agent built on [Hindsight](https://hindsight.vectorize.io/) memory. Its memory starts with **12 real public postmortems** from Cloudflare, AWS, Google Cloud, Meta, GitHub, GitLab, Roblox, Slack, Datadog and Fastly. Then it keeps learning from every incident **your** team resolves: error signatures, root causes, the fixes that worked, the steps that wasted time, and who fixed it.

| | Without memory | With Hindsight memory |
|---|---|---|
| Root cause | A good guess from the logs | The same failure mechanism, cited: "CF-2019-07: regex backtracking in a globally pushed WAF rule" |
| Steps | Generic best practice | What actually worked in the cited postmortems (global kill switch, staged re-enable) |
| What to avoid | Little | "Don't treat it as an attack: that cost Cloudflare time in CF-2019-07 and CF-2025-11" |
| Your own incidents | Never remembered | A fix your team committed yesterday is recalled today, and the engineer who fixed it gets paged |

### The incident memory is real

| ID | Company | What happened | Source |
|---|---|---|---|
| CF-2019-07 | Cloudflare | WAF regex with catastrophic backtracking took CPU to 100% globally | [postmortem](https://blog.cloudflare.com/details-of-the-cloudflare-outage-on-july-2-2019/) |
| CF-2025-11 | Cloudflare | An oversized Bot Management feature file made the core proxy panic | [postmortem](https://blog.cloudflare.com/18-november-2025-outage/) |
| FASTLY-2021-06 | Fastly | A valid customer config triggered a latent bug; 85% of the network returned errors | [postmortem](https://www.fastly.com/blog/summary-of-june-8-outage) |
| GCP-2025-06 | Google Cloud | A quota policy with blank fields replicated globally and crash-looped Service Control | [incident report](https://status.cloud.google.com/incidents/ow5i3PPK96RduMcb1SsW) |
| AWS-2025-10 | AWS | A DNS automation race left the us-east-1 DynamoDB endpoint with no IPs | [postmortem](https://aws.amazon.com/message/101925/) |
| META-2021-10 | Meta | A maintenance command cut the backbone; DNS servers withdrew their BGP routes | [postmortem](https://engineering.fb.com/2021/10/05/networking-traffic/outage-details/) |
| AWS-S3-2017-02 | AWS | A mistyped playbook command removed S3 index capacity | [postmortem](https://aws.amazon.com/message/41926/) |
| GH-2018-10 | GitHub | A 43 s partition caused a cross-region MySQL promotion and split writes | [postmortem](https://github.blog/news-insights/company-news/oct21-post-incident-analysis/) |
| GL-2017-01 | GitLab | The primary database was wiped during a replica rebuild, and the backups had failed silently | [postmortem](https://about.gitlab.com/blog/2017/02/10/postmortem-of-database-outage-of-january-31/) |
| RBX-2021-10 | Roblox | A 73-hour outage from Consul streaming contention plus BoltDB freelist growth | [postmortem](https://about.roblox.com/newsroom/2022/01/roblox-return-to-service-10-28-10-31-2021) |
| SLACK-2021-01 | Slack | The first Monday of the year saturated AWS Transit Gateways and autoscaling thrashed | [postmortem](https://slack.engineering/slacks-outage-on-january-4th-2021/) |
| DD-2023-03 | Datadog | An automatic systemd update deleted Cilium routes on tens of thousands of nodes | [postmortem](https://www.datadoghq.com/blog/2023-03-08-multiregion-infrastructure-connectivity-issue/) |

Each entry in [data/incidents.json](data/incidents.json) is a paraphrased summary of the source: symptoms, root cause, what worked, what failed or slowed recovery, and follow-ups. Recovery times are taken from each postmortem's own timeline. Meta's post gives no duration, so that field is left empty. The five live alerts in [data/scenarios.json](data/scenarios.json) are written for a fictional team's stack and reproduce those real failure mechanisms.

## The demo story (about 3 minutes)

1. **Load history.** Click *Load public postmortems*. The 12 postmortems are retained into Hindsight, and the header counter shows the extracted memories.
2. **Alert 1, a bad global rule push.** Click *Compare: without vs with memory*. Both agents suspect the new ruleset. Only DejaVu cites CF-2019-07 and CF-2025-11, recommends the global kill switch, and warns that chasing a DDoS is the instinct that cost Cloudflare time.
3. **Alert 2, a novel incident (an internal mTLS certificate expired).** Nothing in memory matches. DejaVu says so, cites no incidents, and gives generic advice. Resolve it with *Fill demo resolution → Commit postmortem to memory*. The fix is now your team's own memory.
4. **Alert 3, the next day: the same root cause on another service.** DejaVu now cites the incident you just resolved, repeats your exact fix (new Vault token, `cmctl renew`, roll pods) and pages the engineer who fixed it. **This is the learning curve.**
5. **Alert 4, a database failover after a network blip.** DejaVu recognises GitHub's October 2018 failure mode. It warns against failing back while the old primary still has writes that never replicated, and says to pause webhooks and deploys first.
6. **Alert 5, an internal endpoint resolves to nothing.** DejaVu matches AWS's October 2025 DNS race: restore the record, pause the automation, and contain the retry storm.
7. **Reliability insights tab.** Hindsight `reflect` reasons across every company's outages and your own: recurring patterns, mitigations that work, and instincts that waste time.

## How Hindsight memory is used

| Hindsight operation | Where | What it does in DejaVu |
|---|---|---|
| `create_bank` with `mission`, `retain_mission`, `reflect_mission` and a disposition (skepticism 4, literalism 4) | [backend/memory.py](backend/memory.py) | Configures an "SRE memory" that keeps exact error strings and commands verbatim and doesn't over-trust single anecdotes |
| `retain` of postmortems (`context="public incident postmortem from <company>"` or `"incident postmortem"`, `document_id=<incident id>`, `timestamp=resolved_at`, `tags=[service:…, kind:postmortem]`) | seed, `/resolve` | Each resolved incident becomes long-term memory. `document_id` makes re-seeding idempotent, and the timestamp gives Hindsight a timeline for temporal recall |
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
data/incidents.json 12 real public postmortems (with sources); data/scenarios.json 5 live demo alerts
```

Edge cases handled:
- The LLM returns malformed JSON or prose, or wraps it in `<think>` tags: the client extracts the JSON, retries once with a repair prompt, then falls back to the second model.
- No LLM key or Groq is down: a heuristic brief is built directly from the recalled postmortems, and the UI labels it.
- Hindsight is unreachable at startup: the server falls back to local keyword memory and the header shows `local fallback memory`.
- The Hindsight sync client runs aiohttp on a thread-bound event loop: every call goes through one dedicated thread, so concurrent requests never fail with event-loop errors.
- The LLM cites an incident ID that doesn't exist: the ID is dropped before it reaches the UI.
- The LLM tries to page a teammate who didn't fix a matching incident: the escalation falls back to the service owner.
- Lessons from other companies are labelled with the company name and a link to the source, and are never presented as your team's own history.
- Inputs are validated with pydantic length limits, and all UI rendering is escaped (logs are untrusted text).

## Setup

```bash
pip install -r requirements.txt
cp .env.example .env    # fill in HINDSIGHT_* and GROQ_API_KEY
python scripts/seed.py  # optional: or click "Load public postmortems" in the UI
uvicorn backend.app:app --port 8000
# open http://localhost:8000
```

**Before each live demo:** run `python scripts/reset_demo.py --yes`, then restart the server. It deletes the bank and re-seeds the 12 public postmortems, so scenario 3 only matches *after* you resolve scenario 2 on stage.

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

The same failure mechanisms keep coming back, across companies and inside them. The public postmortems in this repo show it:
- **Bad config or data pushed globally in seconds**: Cloudflare 2019, Cloudflare 2025, Fastly 2021 and Google Cloud 2025. Each time, the lesson was a kill switch plus staged rollout.
- **The status page or tooling depends on the thing that's down**: Cloudflare 2019, AWS S3 2017, Google Cloud 2025, Roblox 2021 and Slack 2021.
- **Recovery causes a second outage (thundering herd, retry storms)**: Google Cloud 2025, AWS 2025 and Datadog 2023.
- **Wrong first hypothesis** ("it's an attack", "it's hardware", "roll back the deploy"): Cloudflare 2019 and 2025, Roblox 2021 and Slack 2021.

These lessons are published, but nobody reads 50 postmortems at 2 a.m. DejaVu brings the relevant ones to whoever is on call, with sources, and adds your own team's fixes as they happen:
- **Lower time to recover on known failure patterns.** Skip the wrong hypotheses that others have already ruled out.
- **Faster on-call onboarding.** A new engineer gets the industry's lessons and the team's own experience on day one.
- **Postmortems that actually get used.** They become active memory instead of a wiki graveyard.

Path to adoption: a PagerDuty or Opsgenie webhook opens incidents automatically, a Slack bot posts the brief in the incident channel, and Jira or Confluence postmortems are retained automatically.

## Roadmap
- Ingest alerts from PagerDuty/Alertmanager webhooks and post briefs to Slack
- Per-team banks with a shared org-wide bank for platform incidents
- Hindsight mental models: a living "payments-db failure modes" page that refreshes as incidents land
- Track MTTR before and after DejaVu as the headline metric
