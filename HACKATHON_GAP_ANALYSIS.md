# Continuity — Hackathon Gap Analysis and Build Plan

> Assessed against the MongoDB × ElevenLabs "persistent context / agent memory" brief, the published anti-project list, and the vendored official MongoDB Agent Skills. Every finding below cites the specific file and line of evidence in this repository so it can be checked, not taken on trust.

---

## 1. Anti-project screening

| Anti-project | Continuity's exposure | Verdict |
|---|---|---|
| Basic RAG application | No retrieval layer exists at all today, so it cannot be a basic RAG app. The planned memory layer is retrieval **that mutates operational state**, not question-answering over a corpus. | Clear |
| "Any project where a dashboard is the main feature" | **Live risk.** `client/src/App.tsx` is the only thing a judge sees before granting microphone access, and it currently reads as a thread list with counts. | Clear only if mitigated — see §5.1 |
| AI mental-health advisor / nutrition coach / education chatbot / personality analyzer / job screener / sports coach | Not applicable. | Clear |
| Streamlit app | React + Vite + Express. | Clear |
| Image analyzer | No vision path. | Clear |

**Conclusion:** the concept is safely outside the anti-project list. The one real hazard is presentational: if the browser UI is what gets demonstrated, the project reads as a dashboard with a voice accessory rather than a voice agent with persistent memory.

---

## 2. Theme fit: does this actually have "agent memory"?

The brief defines the target as systems that *"retain context over time and take action on real data."* Scoring the two halves separately is unflattering:

| Half of the theme | Status | Evidence |
|---|---|---|
| **Take action on real data** | **Strong.** Three blocking client tools write validated state to MongoDB mid-conversation; the next session's opening line is deterministically different because the state changed. | `server/index.ts:186-232`, `ARCHITECTURE.md` tool table |
| **Retain context over time** | **Weak — this is the central gap.** | See below |

Three concrete reasons the memory claim does not currently hold:

1. **`listActiveThreads` filters `status: "active"`** (`server/memory.ts:26`). Every resolved thread is invisible from that moment on. The institutional knowledge — *how* the rain machine problem was solved last night — is written and then never read. That is an archive, not a memory.
2. **Transcripts are stored as `transcript: unknown[]`** (`server/types.ts:39`) and written by the webhook (`server/index.ts:96`). Nothing ever queries inside them. The richest context in the system is write-only.
3. **The only retrieval is a severity sort over ≤6 rows** (`server/memory.ts:44`). There is no way to ask *"what do we already know about this?"* — by voice or otherwise. The agent cannot be reminded of anything it was not just handed.

The repository vendors `agent-skills/mongodb/mongodb-search-and-ai/` — an entire official skill covering vector, lexical, and hybrid search — and uses **none** of it. A judge who greps the repo will notice that before anything else.

---

## 3. MongoDB findings

### 3.1 No semantic memory layer — P0

No embeddings exist anywhere in the codebase (`grep -ri embed server/` returns nothing). `db.ts:24-30` creates four B-tree indexes and zero search indexes. The hackathon brief names Vector Search as *"the basis for long-term, retrievable agent memory"*; that is precisely the missing piece.

**Fix:** a `memory_units` collection — one polymorphic collection holding thread statements, resolution notes, and chunked transcript turns — with a `vectorSearch` index and `projectId`/`kind`/`status` declared as `filter` fields for pre-filtered, tenant-isolated retrieval.

### 3.2 Resolved history is unreachable — P0

Consequence of 3.1 plus the `status: "active"` filter. Once semantic recall exists, resolved threads and past transcript turns become the highest-value corpus in the system: they are how the agent answers *"didn't we hit this last night?"*

### 3.3 In-memory sorting that the vendored skill explicitly warns against — P1

`server/memory.ts:31-40` fetches **all** active threads and sorts them in JavaScript. The compound index `{ projectId: 1, status: 1, severity: 1, updatedAt: -1 }` (`db.ts:27`) cannot serve the intended ordering anyway, because `severity` sorts lexically — `"critical" < "high" < "low" < "medium"` — which is not the risk order the code wants.

`agent-skills/mongodb/mongodb-schema-design/references/pattern-computed.md` is the prescribed remedy: store a precomputed `severityRank` integer on the document and index on it, so the database returns rows already in risk order. This is a case where the vendored skill diagnoses a real defect in the vendored-alongside code.

### 3.4 N+1 aggregation in the project list — P1

`server/index.ts:141-160` runs one `$group` aggregation **per project** inside a `Promise.all` over the project list. With ten projects that is eleven round-trips to Atlas for a screen that could be served by a single pipeline grouping on `projectId`. `mongodb-query-optimizer` flags this class of pattern directly.

### 3.5 MCP is documented but leaves no evidence of use — P1

`MONGODB_AGENT_WORKFLOW.md` is a genuinely good read-only-by-default MCP setup, and `mcp/*.example` are correct. But nothing in the repo demonstrates that MCP was *used*: no captured schema summary, no `explain` output, no index-verification transcript. The hackathon explicitly recommends the MCP Server as a starting point, so the cheapest available credit is to run the inspection prompt already written in `MONGODB_AGENT_WORKFLOW.md:63` and commit the output as an artifact.

### 3.6 No database-level schema validation — P2

Zod validates at the HTTP boundary (`server/index.ts:21-27`), which is good, but the webhook write path (`index.ts:88-104`) bypasses Zod entirely and upserts provider-shaped data straight into `conversations`. `fundamental-schema-validation.md` in the vendored skill recommends `$jsonSchema` collection validators as the backstop for exactly this asymmetry.

---

## 4. ElevenLabs findings

### 4.1 The entire agent is configured by hand — P0

`README.md:60-70` is a six-step manual dashboard checklist. Nothing about the voice agent is reproducible from the repository, which has three costs: a judge cannot verify the configuration matches the docs, a teammate cannot recreate it, and a mid-demo mistake cannot be rolled back.

**Fix:** provision the agent from code — prompt, first message, dynamic variables, TTS/voice, auth, tools, and webhook wiring — as an idempotent script.

### 4.2 A deprecation trap sits directly in the migration path — P0

Client tools may no longer be declared inline. `conversation_config.agent.prompt.tools` has been **server-rejected since 23 July 2025**; tools must be created via `POST /v1/convai/tools` and attached by `tool_ids`. The trap is that the official SDK's schema still *accepts* the inline field client-side, so local validation passes and the API call fails. Any provisioning script written from intuition will hit this.

Also worth recording: there is no field named `blocking`. The "wait for the response" behaviour that `ARCHITECTURE.md` correctly requires is `expects_response: true` on the tool config.

### 4.3 No voice selection logic or rationale — P1

`README.md:64` says "select a voice in **My Voices**" and stops. The ElevenLabs guidance is specific — filter by language, gender, age, and prefer high-quality voices; use Voice Design for a distinct brand identity; use IVC/PVC only with consent. For Continuity the requirement is unusual and worth stating explicitly: this voice speaks over set noise, delivers ordered risk information, and must stay intelligible at speed. That argues for a calm, low-mid-register, high-clarity voice and *against* an expressive narrative voice. Resolve the voice by API and record the reasoning.

### 4.4 The voice agent cannot reach long-term memory — P0

The three existing tools cover *read current priorities*, *write*, and *resolve*. There is no `recall_memory`. Once §3.1 lands, the single highest-value demo moment is an operator asking a question in plain speech and the agent retrieving a semantically related item from a *resolved* thread or a *previous* call. That requires a fourth tool.

### 4.5 Webhook timestamp window is too tight — P1

`server/index.ts:56` rejects anything outside ±5 minutes. The official SDK tolerance is **30 minutes, past-only**. A retried or briefly-queued delivery inside ElevenLabs' own retry window will be rejected as a forgery, silently losing the transcript. Widen to 30 minutes and stop rejecting future timestamps beyond a small clock-skew allowance.

### 4.6 `operator_name` is read from the wrong field — P2

`server/index.ts:99` sets `operatorName: event.data.user_id`. The operator's name is sent as a dynamic variable at session start; `user_id` is an ElevenLabs identity field and will usually be absent. The value is already available at `data.conversation_initiation_client_data.dynamic_variables.operator_name`, right beside the `project_id` the same block reads correctly two lines earlier.

---

## 5. Cross-cutting findings

### 5.1 Presentation risk — P1

Mitigate the dashboard reading by making the UI subordinate to the conversation: lead the demo with the voice session, and let the panel visibly *react* to what the agent writes. A thread appearing in the list while the operator is still speaking is the strongest single piece of evidence that the state is live. Framing the panel as a transcript-side "memory inspector" rather than a metrics dashboard costs nothing and removes the hazard.

### 5.2 The write API is unauthenticated and CORS-open — P0 (security)

`server/index.ts:35` is `app.use(cors())` with no origin restriction, and none of `POST /threads`, `PATCH /resolve`, or `POST /agent/session` requires a credential. Anyone who learns the deployed URL can enumerate projects, inject threads, and resolve real ones from any origin. This is worse than a normal open API because the injected rows are fed straight into an LLM prompt at the next session start — it is a prompt-injection surface with a write path.

The fix must not break the browser client, which legitimately calls these endpoints from agent client tools. A short-lived HMAC session token, issued by `POST /api/agent/session` and scoped to one `projectId`, satisfies both constraints without adding a user-accounts system.

### 5.3 What is already right

Worth stating plainly, because these are the parts not to disturb: the ElevenLabs API key never reaches the browser and signed URLs are server-minted (`index.ts:246-259`); `.env` contains only placeholders and is git-ignored; the webhook verifies HMAC over the **raw** body with `crypto.timingSafeEqual` (`index.ts:44-65`) — including the subtle `express.raw` ordering needed to keep the bytes intact; the MCP configuration defaults to `--readOnly` and keeps credentials out of argv. That last set of decisions is better than most hackathon submissions manage.

---

## 6. Build plan

### P0 — do these

| # | Change | Why it matters |
|---|---|---|
| 1 | `memory_units` collection + `vectorSearch` index + embedding write path on thread create, thread resolve, and webhook transcript | Converts "agent memory" from a claim into a mechanism |
| 2 | `recall_memory` client tool + `/api/projects/:id/memory/search` | Makes the memory audible in the demo, not just present in the database |
| 3 | Two-stage retrieval: vector recall → rerank | Precision on short spoken queries; exercises the Embedding **and Reranking** API the brief names |
| 4 | `scripts/provision-elevenlabs.ts` — idempotent tools + agent + auth + voice + webhook | Reproducibility; avoids the inline-tools rejection |
| 5 | Session-scoped HMAC token on all mutating endpoints; tighten CORS | Closes a write-path prompt-injection hole |

### P1 — do if time remains

| # | Change |
|---|---|
| 6 | `severityRank` computed field; sort in the database; correct the compound index |
| 7 | Collapse the project-list N+1 into one pipeline |
| 8 | Webhook: 30-minute tolerance; read `operator_name` from dynamic variables |
| 9 | Commit a real MCP inspection artifact (schema + indexes + explain plan) |
| 10 | Voice resolved by API with the rationale recorded |

### P2 — nice to have

| # | Change |
|---|---|
| 11 | `$jsonSchema` validators on all three collections |
| 12 | Hybrid retrieval via `$rankFusion` (requires MongoDB 8.0+) |
| 13 | Reframe the UI panel as a memory inspector |

### Deliberately not doing

- **`autoEmbed` as the default path.** MongoDB's in-database automated embedding is the most on-brief feature available, but it is a **Preview** feature whose own documentation says not to use it in production, it requires M10+ with storage auto-scaling on Atlas, and a judge running an M0 or Flex cluster may not be able to run the project at all. The right call is to make it a *supported mode* — the index-creation script offers `--mode=managed` — while defaulting to explicit embedding through the Atlas Embedding API, which works on any tier and degrades cleanly when no key is configured.
- **Atlas administration via MCP.** Requires separate service-account credentials for no benefit to this development loop. `MONGODB_AGENT_WORKFLOW.md:70` already reasons this out correctly.

---

---

## 7. Implementation status

Everything in P0 and P1 is implemented in this revision.

| # | Item | Where |
|---|---|---|
| 1 | `memory_units` + vector index + embedding write paths | `server/memory-store.ts`, `scripts/setup-vector-index.ts` |
| 2 | `recall_memory` tool + `/memory/search` | `scripts/agent-config.ts`, `server/index.ts`, `client/src/App.tsx` |
| 3 | Vector recall → rerank | `server/embeddings.ts`, `server/memory-store.ts` |
| 4 | Idempotent ElevenLabs provisioning | `scripts/provision-elevenlabs.ts` |
| 5 | Session tokens + operator key + restricted CORS | `server/session-auth.ts` |
| 6 | `severityRank` computed field, database-side sort, corrected index | `server/types.ts`, `server/memory.ts`, `server/db.ts` |
| 7 | Project-list N+1 collapsed into one pipeline | `server/index.ts` |
| 8 | Webhook 30-minute tolerance; `operator_name` from dynamic variables | `server/index.ts` |
| 9 | MCP inspection prompts, including vector-index verification | `MONGODB_AGENT_WORKFLOW.md` |
| 10 | Voice resolved by API, criteria and rationale recorded | `scripts/agent-config.ts`, `ARCHITECTURE.md` |

P2 items 11–13 are not implemented. Two are cheap if time allows; hybrid `$rankFusion` is the one worth adding next, since the seeded data contains proper nouns ("the eastern rail", "page 32") where keyword matching outperforms embeddings.

### Defects found by review after implementation

Both were caught by an adversarial review pass and both would have broken the demo:

| Defect | Consequence | Guard added |
|---|---|---|
| `...options` spread after `headers` in the client's `request()` dropped `Content-Type` once authorization headers were introduced | Every write **and every voice session start** returned 400 with a confusing Zod error | `buildRequestInit` extracted and unit-tested (`client/src/request-init.ts`) |
| `createdAt` present in both `$set` and `$setOnInsert` on the webhook upsert | MongoDB rejects this as `ConflictingUpdateOperators`, so **every** post-call webhook 500'd and no transcript ever reached long-term memory | `createdAt` now appears only in `$setOnInsert`; absent fields omitted rather than set to `undefined` |

The second is worth dwelling on: all 28 checks passed with it broken, because the HTTP checks only ever sent unsigned webhooks. Tests that exercise only the rejection path prove nothing about the acceptance path.

## Sources

- [MongoDB Vector Search — automated embedding](https://www.mongodb.com/docs/vector-search/crud-embeddings/automated-embedding/)
- [Vector Search index field types](https://www.mongodb.com/docs/vector-search/index/vector-search-type/)
- [`$vectorSearch` stage reference](https://www.mongodb.com/docs/vector-search/query/aggregation-stages/vector-search-stage/)
- [Atlas Embedding and Reranking API](https://www.mongodb.com/docs/api/doc/atlas-embedding-and-reranking-api/)
- [MongoDB Agent Skills](https://www.mongodb.com/docs/agent-skills/) · [MongoDB MCP Server](https://www.mongodb.com/docs/mcp-server/get-started/)
- [ElevenLabs — create agent](https://elevenlabs.io/docs/api-reference/agents/create) · [create tool](https://elevenlabs.io/docs/api-reference/tools/create) · [agent tools deprecation](https://elevenlabs.io/docs/eleven-agents/customization/tools/agent-tools-deprecation)
- [ElevenLabs — authentication](https://elevenlabs.io/docs/agents-platform/customization/authentication) · [post-call webhooks](https://elevenlabs.io/docs/agents-platform/workflows/post-call-webhooks) · [dynamic variables](https://elevenlabs.io/docs/agents-platform/customization/personalization/dynamic-variables)
