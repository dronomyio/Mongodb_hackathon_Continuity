# Continuity — Persistent Voice Handoff Agent

> **Continuity** is a voice-first continuity and handoff assistant for film, live-event, and production teams. It captures commitments, unresolved continuity constraints, and handoff risks in a conversation, then changes what it asks and does in the next conversation based on that live MongoDB state.

## Why this is not a basic chat or RAG demo

MongoDB is the operational source of truth, rather than a transcript archive. At the start of every voice session, the server retrieves the project's unresolved critical items and creates a compact, ordered **memory brief**. That brief is supplied to the ElevenLabs agent as a dynamic variable. During a conversation, agent-invoked client tools write new continuity threads, resolve items, return the current priorities, or search long-term memory. When the agent next starts, its greeting and the items it prioritizes are deterministically different because the state has changed.

The distinction from RAG is worth stating precisely, because the surface resemblance is real: retrieval here feeds an agent that then **changes the state it retrieved from**, within the same conversation, and the retrieval corpus is the by-product of the agent's own prior actions rather than an external document set. Nothing is ingested; memory accumulates because work happened.

| Capability | How it works | User-facing consequence |
|---|---|---|
| Persistent state | MongoDB retains threads, decisions, risks, owners, due times, and past conversation metadata | The agent resumes with context rather than asking the team to repeat itself |
| Long-term semantic memory | `memory_units` holds threads, resolution notes, and chunked transcripts behind a Vector Search index; recall is vector search plus reranking | The agent can answer "didn't we hit this last night?" from work that is already closed |
| Live application data | `get_project_brief`, `recall_memory`, `create_thread`, and `resolve_thread` are agent tools backed by app APIs | The agent can retrieve current operational facts and change them during a conversation |
| Priority-aware behavior | The memory brief ranks critical unresolved items ahead of normal work, ordered by the database via a stored `severityRank` | The agent opens with what could derail the next handoff, not a generic greeting |
| Reliable post-call state | An HMAC-verified ElevenLabs webhook stores the final transcript and indexes it into long-term memory | Tonight's conversation becomes tomorrow's institutional knowledge |

## The two memories

Keeping these separate is the central design decision, and conflating them is the most likely way to get this architecture wrong.

| | Current state | Long-term memory |
|---|---|---|
| Collection | `continuity_threads` | `memory_units` |
| Contains | Threads that are open right now | Thread statements, resolution notes, transcript passages — including everything resolved |
| Retrieval | Deterministic query, ordered by `severityRank`, then due time | `$vectorSearch` pre-filtered on `projectId`, then reranked against the operator's words |
| Delivered | Always, in the opening brief | On demand via `recall_memory`, plus up to three related items blended into the brief |
| If it fails | The session cannot start | The session starts anyway, without recall |

That last row is deliberate. Semantic recall depends on an external embedding API, so every path that uses it is wrapped: a failure logs a warning and the voice session proceeds on operational state alone. A memory feature that can take down a live call is worse than no memory feature.

Active threads are excluded from the recall half of the brief, so the agent is never handed the same item twice under two different labels.

### Why a separate polymorphic collection

Threads, resolutions, and transcript passages could each have been embedded in place. One collection with a `kind` discriminator was chosen instead because recall should be a **single** `$vectorSearch` over everything a project knows — three collections would mean three queries and a manual score merge, with no principled way to compare similarity scores across them. `projectId`, `kind`, and `status` are declared as `filter` fields so the search pre-filters before computing similarity, which is both faster than a `$match` afterwards and the mechanism that isolates one production's memory from another's.

## Architecture

```text
React + Vite browser application
  ├─ Voice interface via @elevenlabs/react
  ├─ Uses a server-created short-lived signed URL
  ├─ Holds a project-scoped session token for tool calls
  └─ Registers four client tools that call the API
                 │
                 ▼
Express API service
  ├─ Project and continuity-thread REST API
  ├─ Builds the memory brief: ranked state + semantic recall
  ├─ Semantic recall endpoint backing recall_memory
  ├─ Retrieves an ElevenLabs signed session URL
  ├─ Receives and validates ElevenLabs transcription webhooks,
  │  then chunks transcripts into long-term memory
  └─ Serves the built React application
                 │
                 ├────────── MongoDB Atlas
                 │           ├─ projects
                 │           ├─ continuity_threads     (current state, severityRank ordered)
                 │           ├─ conversations          (raw post-call payloads)
                 │           └─ memory_units           (long-term memory)
                 │               └─ memory_vector_index  vector + filter: projectId, kind, status
                 │
                 ├────────── Atlas Embedding & Reranking API
                 │           ├─ /embeddings  (input_type document | query)
                 │           └─ /rerank      (second-stage precision)
                 │
                 └────────── ElevenLabs Agents
                             ├─ voice resolved or designed at provision time
                             ├─ dynamic variables
                             ├─ client tools attached by tool_ids
                             └─ post-call transcription webhook
```

## Secure configuration

The real MongoDB connection string and ElevenLabs API key are **never hardcoded**. They are read from `.env` at runtime, excluded from source control by `.gitignore`, and represented by safe blank placeholders in `.env.example`. The browser only asks the app server for a signed, expiring session URL. The ElevenLabs API key remains server-side.

| Variable | Required | Purpose |
|---|---:|---|
| `MONGODB_URI` | Yes | MongoDB Atlas cluster URI |
| `MONGODB_DB_NAME` | Yes | Database name; default `continuity` |
| `ELEVENLABS_API_KEY` | Yes for live voice | Server-only API key used to obtain signed session URLs |
| `ELEVENLABS_AGENT_ID` | Yes for live voice | The configured ElevenLabs Agent ID |
| `ELEVENLABS_WEBHOOK_SECRET` | Yes for webhook verification | Shared HMAC secret from ElevenLabs webhook configuration |
| `MONGODB_EMBEDDING_API_KEY` | No | Enables semantic recall. Without it, recall is disabled and everything else works |
| `OPERATOR_ACCESS_KEY` | Yes before public exposure | Shared secret gating session creation, and therefore all writes |
| `SESSION_TOKEN_SECRET` | No | Signs project-scoped session tokens; random per process if unset |
| `PORT` | No | Application HTTP port; default `3000` |

### Authorization model

Client tools run in the browser, so the endpoints they call are reachable by anyone who can reach the app. That is a sharper problem than it first appears: rows written through those endpoints are read into the agent's system prompt at the next session start, so an unauthenticated write path is a prompt-injection surface with persistence.

Two layers address it without inventing an accounts system:

1. **A shared operator key** (`OPERATOR_ACCESS_KEY`) gates the two routes that mint tokens — `POST /api/projects/:id/session` and `POST /api/agent/session`. Compared with `crypto.timingSafeEqual`.
2. **A short-lived HMAC session token**, scoped to exactly one `projectId`, is required by every state-changing route. Presenting a valid token for a different project returns 403, not 401, so the distinction between "unauthenticated" and "out of scope" stays visible in logs.

The browser's own add and resolve controls use the same path as the agent's tools, so there is exactly one way to write project state. This is transport-level scoping, not user authentication; a production deployment would put real identity in front of session creation.

## Configure the ElevenLabs agent

Run `npm run agent:provision`. The configuration below is what that script applies, and it lives in [`scripts/agent-config.ts`](scripts/agent-config.ts) — documented here for review rather than for manual copying.

### Voice selection

The requirement is specific and worth stating, because the intuitive choice is wrong. This voice reads ordered risk information aloud, over set noise, to someone whose hands are busy and who cannot look at a screen. Intelligibility at speed matters far more than warmth or character, so the target is a calm, low-to-mid register, high-clarity voice — and an expressive narrative voice is the wrong choice however good it sounds in a demo. TTS settings raise stability above the default for the same reason: predictable delivery beats expressive delivery when the content is a risk list.

Provisioning resolves the voice in this order: `ELEVENLABS_VOICE_ID` if set; otherwise a filtered `/v2/voices` search against those criteria, preferring high-quality voices; or, with `--design-voice`, a purpose-built voice generated from a text description through Voice Design v3 rather than settling for a "close enough" library match.

Voice cloning is intentionally not scripted. IVC and PVC both require the consent of the person being cloned, and a provisioning script should not make that decision on someone's behalf — clone through the ElevenLabs interface and set `ELEVENLABS_VOICE_ID`.

### Authentication

Signed URLs only, set via `platform_settings.auth.enable_auth`. No origin allowlist is configured on the agent, because ElevenLabs warns against combining the two on one agent.

### Dynamic variables

`operator_name`, `project_name`, `project_id`, and `memory_brief` are supplied at session start. Placeholder defaults are provisioned so the agent can be tested from the ElevenLabs dashboard before the application is wired up; at runtime the server overwrites all four.

Note that dynamic variables do **not** require the `platform_settings.overrides` allowlist — only `overrides` do. Continuity uses dynamic variables and no overrides, so no allowlist is needed.

**First message**

```text
Hi {{operator_name}}. I'm Continuity for {{project_name}}. I've reviewed the active handoff state. {{memory_brief}}
```

The full system prompt is in `scripts/agent-config.ts`. Its most important section is the one that teaches the agent that its two memories are different things, and when to reach for each.

### Client tools

Four tools, created through `POST /v1/convai/tools` and attached to the agent by `tool_ids`.

| Tool name | Parameters | Description |
|---|---|---|
| `get_project_brief` | `{}` | Obtain the newest ordered list of active production threads |
| `recall_memory` | `{ "query": "string" }` | Search long-term memory — resolved threads, resolution notes, and passages from previous calls |
| `create_thread` | `{ "title", "detail", "severity": "low\|medium\|high\|critical", "owner", "dueAt", "dueContext" }` | Record a new continuity obligation, decision, risk, or handoff item |
| `resolve_thread` | `{ "threadId", "resolutionNote" }` | Mark a specific active item resolved |

Two API details that are easy to get wrong:

- **Tools cannot be inline.** `conversation_config.agent.prompt.tools` has been server-rejected since 23 July 2025. The official SDK's schema still accepts it, so client-side validation passes and only the live call fails.
- **There is no `blocking` field.** The "wait for the response" behaviour these tools need is `expects_response: true` on the tool config.

`dueAt` and `dueContext` are deliberately separate. Crews state deadlines relative to the work — "before the reverse" — and the agent is forbidden from inferring a clock time from that, so `dueContext` carries the spoken form while `dueAt` stays the sortable value and is often absent. See `CONTEXT.md` §9.

Parameters are declared JSON-Schema style with a `properties` map — `{ type: "object", required: [...], properties: { name: { type, description } } }` — even though the dashboard presents them as a list.

### Post-call webhook

Provisioned with `--webhook-url=https://YOUR_PUBLIC_DOMAIN/api/elevenlabs/webhook`, which registers a workspace webhook and points the agent at it through `platform_settings.workspace_overrides.webhooks.post_call_webhook_id`. The HMAC secret is printed once, at creation, and must go into `ELEVENLABS_WEBHOOK_SECRET`.

Verification details that matter for correctness:

- The signed string is `` `${timestamp}.${rawBody}` `` — the raw request bytes, never re-serialized JSON. This is why the webhook route is mounted with `express.raw` *before* `express.json`.
- The header is `elevenlabs-signature`, formatted `t=<unix_seconds>,v0=<hex>`.
- Tolerance is 30 minutes in the past, matching ElevenLabs' own SDK, so a retried delivery is not rejected as a forgery.

On a valid payload the handler stores the conversation, chunks the transcript into `memory_units`, and returns 200. If indexing fails it still returns 200: the transcript is already persisted, and a 500 would make ElevenLabs retry a delivery that succeeded.

## Local developer workflow

Use `docker compose up --build` after completing `.env`. Docker builds the React front end and starts the Express service. MongoDB Atlas remains external; the compose file does not host a database container because the requested cluster string is the durable data service. Note that Vector Search requires a deployment running `mongot` — Atlas, or a local Atlas deployment created with `atlas deployments setup`. A plain local `mongod` will reject search-index commands.

A seeded demo project is inserted when the database is empty, allowing the visual and REST workflows to be tested before ElevenLabs credentials are available. The seed deliberately includes **resolved** history from a previous night — a flooded cable run, a colour-temperature drift, a swapped notebook prop — each with a specific resolution note. Those items are invisible to the active brief by design, which is exactly what makes them the right material for demonstrating recall: tonight's open threads are variants of problems the crew has already solved, and only semantic memory can connect them.

### Demonstration sequence

The order matters, because the point is to show memory rather than to show a list:

1. Start the voice session. The agent opens with critical items ordered by risk, and with related prior context already recalled.
2. Ask, in plain speech, whether the rain machine has caused trouble before. `recall_memory` returns the resolved incident and its resolution note; the agent reports what was done and who owned it.
3. State a new constraint. It appears in the panel while you are still speaking — evidence the state is live, not a mock.
4. Resolve an item aloud, giving a specific note.
5. End the call, then start a new one. The opening brief is different, and the note just recorded is now retrievable by voice.

## Verification

```bash
npm run verify
```

Thirty-one checks over the parts where a silent failure would be invisible in a demo: session-token integrity (tampered project ids, forged signatures, expiry that cannot be extended), transcript chunking, the risk-ordering defect that `severityRank` exists to fix, degradation when no embedding key is present, the request-header merge that a previous revision got wrong, and the full HTTP authorization boundary.

The HTTP checks run with **no** database configured, on purpose. Every assertion concerns middleware behaviour that occurs before database access, so a request that reaches the database returns a configuration error — and that error is the evidence the request passed the guard.

## Source references

- [ElevenLabs React SDK](https://elevenlabs.io/docs/eleven-agents/libraries/react)
- [ElevenLabs Agent authentication](https://elevenlabs.io/docs/eleven-agents/customization/authentication)
- [ElevenLabs dynamic variables](https://elevenlabs.io/docs/eleven-agents/customization/personalization/dynamic-variables)
- [ElevenLabs post-call webhooks](https://elevenlabs.io/docs/eleven-agents/workflows/post-call-webhooks)
- [ElevenLabs voice cloning overview](https://elevenlabs.io/docs/eleven-creative/voices/voice-cloning)
