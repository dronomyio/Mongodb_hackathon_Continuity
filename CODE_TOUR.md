# How to Read This Code

> A guided path through roughly 3,700 lines of TypeScript. Read `CONTEXT.md` first if the words "continuity thread", "hero prop", or "reverse" are unfamiliar — the domain explains most of the decisions that would otherwise look arbitrary.

---

## The shortest useful summary

A React page opens a voice session with an ElevenLabs agent. The server hands that agent a **brief** built from MongoDB, and registers four tools the agent can call mid-sentence. Two of those tools change MongoDB; one reads current state; one searches long-term memory with Vector Search. When the call ends, a webhook chunks the transcript into that same long-term memory.

Everything else is detail in service of four sentences.

## Read in this order

Forty-five minutes, front to back. Each step is chosen so nothing forward-references anything you have not read.

| # | File | Lines | Why here |
|---:|---|---:|---|
| 1 | `server/types.ts` | 128 | The whole data model on two screens. Read the comments on `severityRank` and `MemoryUnitDocument` — they carry the two non-obvious design decisions |
| 2 | `server/db.ts` | 113 | Connection, indexes, and one migration. The index definitions tell you which queries were intended |
| 3 | `server/memory.ts` | 118 | Current state: the ranked brief. Small, and the clearest illustration of "operational" retrieval |
| 4 | `server/embeddings.ts` | 177 | The embedding and reranking client. Read `memoryMode()` — two modes exist and it explains why |
| 5 | `server/memory-store.ts` | 488 | Long-term memory: write paths, chunking, two-stage recall. The heart of the system |
| 6 | `server/session-auth.ts` | 185 | Authorization. Short, and the header comment explains why an open write path was a prompt-injection hole |
| 7 | `server/index.ts` | 508 | Every HTTP route. Read the webhook handler at the top last — it is the fiddliest code in the repo |
| 8 | `scripts/agent-config.ts` | 164 | The agent's prompt and tool schemas. This is product design expressed as data, not plumbing |
| 9 | `client/src/App.tsx` | 400 | The four client-tool implementations are the only part that matters; the JSX is ordinary |
| 10 | `scripts/provision-elevenlabs.ts` | 411 | Skim. Read it when you need to change the agent, not to understand the system |

`server/seed.ts` is worth reading out of order, early — it is the fastest way to understand what the data actually looks like, and its resolved history is what makes recall demonstrable.

## The four moments that matter

Almost every question about this codebase is really a question about one of four traces. Follow them with a finger; each crosses three or four files.

### A. A voice session starts

```
client/src/App.tsx        startOrEndConversation()
  → api.ts                createVoiceSession()          POST /api/agent/session
    → index.ts            requireOperatorKey             gate
    → memory.ts           buildMemoryBrief()
        → memory.ts       listActiveThreads()            deterministic, severityRank order
        → memory-store.ts recallMemory()                 semantic, best-effort
            → embeddings.ts embedOne(query)              input_type: "query"
            → MongoDB       $vectorSearch                pre-filtered on projectId
            → embeddings.ts rerankItems()                cross-encoder
    → ElevenLabs          GET /v1/convai/.../get-signed-url
    → session-auth.ts     issueSessionToken(projectId)
  ← { signedUrl, sessionToken, dynamicVariables }
  → conversation.startSession({ signedUrl, dynamicVariables })
```

Two things to notice. The brief has a deterministic half and a best-effort half, and the best-effort half is wrapped in `try/catch` — if the embedding API is down the session still starts. And the response carries a **session token**, which is what authorizes the tool calls that come next.

### B. The agent calls a tool mid-conversation

```
ElevenLabs                client_tool_call  { tool_name: "recall_memory", parameters }
  → App.tsx               clientTools.recall_memory()
    → api.ts              searchMemory()  →  withSession()  →  ensureSession()
      → index.ts          requireProjectSession            token must match :projectId
      → memory-store.ts   recallMemory()
  ← JSON string           returned as client_tool_result
```

The tool returns a **JSON string**, not an object — that is the wire format. `expects_response: true` on the tool config is what makes the agent wait for it before speaking again; there is no field called `blocking`.

`create_thread` and `resolve_thread` follow the same path, and additionally call `refresh()` so the browser panel updates while the operator is still talking. That visible update is the demo's strongest evidence the state is live.

### C. The call ends

```
ElevenLabs                POST /api/elevenlabs/webhook   (raw body + HMAC)
  → index.ts              express.raw  BEFORE express.json    bytes must be intact
  → index.ts              verifyElevenLabsWebhook()            HMAC over `${t}.${rawBody}`
  → MongoDB               conversations.findOneAndUpdate       upsert
  → memory-store.ts       rememberConversation()
      → chunkTranscript()                                      passages, not whole calls
      → upsertMemoryUnits()                                    embed + upsert on sourceKey
  ← 200                                                        even if indexing failed
```

The `express.raw` ordering is load-bearing: the signature covers the raw bytes, so re-serialized JSON will never verify. And the handler returns 200 even when memory indexing fails, because the transcript is already stored and a 500 would make ElevenLabs retry a delivery that succeeded.

### D. A thread becomes a memory

```
create   →  rememberThread(thread)        kind: "thread"      sourceKey: thread:<id>
resolve  →  rememberThread(thread)        status → resolved
         →  rememberResolution(thread)    kind: "resolution"  sourceKey: resolution:<id>
call end →  rememberConversation(...)     kind: "transcript"  sourceKey: conversation:<id>:chunk:N
```

All three go through `upsertMemoryUnits`, which upserts on `sourceKey`. That is the idempotency mechanism: editing or resolving a thread updates its unit rather than accumulating near-duplicates that would crowd out recall.

## File-by-file map

### `server/`

| File | What it owns | Read it when |
|---|---|---|
| `types.ts` | Every document shape and API response type; `SEVERITY_RANK` | Always first |
| `db.ts` | Client lifecycle, B-tree indexes, `severityRank` backfill migration | Adding a collection or an index |
| `memory.ts` | Current state: `listActiveThreads`, `buildMemoryBrief` | Changing what the agent hears at session start |
| `memory-store.ts` | Long-term memory: write paths, `chunkTranscript`, `recallMemory`, `backfillMemory` | Anything about retrieval quality |
| `embeddings.ts` | Atlas Embedding and Reranking API client; mode detection | Changing models or dimensions |
| `session-auth.ts` | Token minting and verification, operator key, CORS origins | Adding a state-changing route |
| `index.ts` | Express app: all routes, webhook verification, static serving, startup | Adding an endpoint |
| `seed.ts` | The demo project, including resolved history from "last night" | Understanding the data, or improving the demo |

### `client/src/`

| File | What it owns |
|---|---|
| `App.tsx` | The workspace UI and — the part that matters — the four client-tool implementations |
| `api.ts` | Fetch wrappers, session-token lifecycle, one-shot retry on token expiry |
| `request-init.ts` | Header merging. Exists as its own file so `npm run verify` can test it |
| `types.ts` | Client mirrors of the server response types |

### `scripts/`

| File | What it owns |
|---|---|
| `agent-config.ts` | System prompt, first message, tool schemas, voice criteria, TTS settings |
| `provision-elevenlabs.ts` | Idempotent creation of tools, agent, auth, webhook, and voice |
| `setup-vector-index.ts` | Vector index creation in either mode, plus backfill |
| `backfill-memory.ts` | Embed units written while the embedding API was unavailable |
| `verify.ts` | 15 logic checks — tokens, chunking, ordering, header merging, degradation |
| `verify-http.ts` | 16 checks over the authorization boundary, run with no database |

## Invariants

Break one of these and something fails in a way that is hard to trace back.

1. **`express.raw` must precede `express.json` for the webhook route.** HMAC covers raw bytes.
2. **`createdAt` appears only in `$setOnInsert`, never also in `$set`.** MongoDB rejects the same path in two operators as `ConflictingUpdateOperators` — this once broke every webhook delivery.
3. **`...options` spreads before `headers` in `buildRequestInit`.** The reverse order silently drops `Content-Type` and every write 400s. There is a test.
4. **Nothing on the recall path may throw into a live call.** `buildMemoryBrief` wraps `recallMemory`; the write paths wrap `rememberThread`/`rememberResolution`. Keep it that way.
5. **`severityRank` must be set on every insert.** Missing fields sort *first* in MongoDB, so an unranked thread would open the agent's brief.
6. **`projectId` must stay a `filter` field on the vector index.** It is a tenant boundary, not an optimisation.
7. **Embed with `input_type: "document"` when writing and `"query"` when searching.** Voyage models are asymmetric.
8. **Memory units are keyed by `sourceKey`.** New memory kinds need a new stable key format.
9. **The API key never reaches the browser.** The client gets a signed URL and a session token, nothing else.
10. **State-changing routes carry `:projectId` and `requireProjectSession`.** The guard fails closed if the parameter is absent.

## Where to make common changes

| Goal | Files | Notes |
|---|---|---|
| Change what the agent says or when it calls a tool | `scripts/agent-config.ts`, then `npm run agent:provision` | The prompt lives in the repo; the dashboard is downstream of it |
| Add a new agent tool | `agent-config.ts` (schema) → `index.ts` (route) → `App.tsx` (`clientTools`) → re-provision | All four, in that order. A tool missing from `clientTools` fails at runtime, not at build |
| Add a new kind of memory | `types.ts` (`MemoryKind`) → a `remember*` function → a `sourceKey` format → the tool's `kinds` filter | Consider whether it should be recallable *by the agent* or only blended into the brief |
| Change retrieval quality | `memory-store.ts`: `RECALL_LIMIT`, `RECALL_NUM_CANDIDATES`, the rerank `topK` | MongoDB's guidance is `numCandidates` ≈ 20× limit; compare against `exact: true` for a recall baseline |
| Change the embedding model | `embeddings.ts` constants, then `npm run memory:index -- --drop` | `numDimensions` is immutable on an existing index; changing it requires a rebuild and a re-embed |
| Add a field to a thread | `types.ts` → `createThreadSchema` in `index.ts` → `threadMemoryText` → `client/src/types.ts` | If it should be searchable, it belongs in `threadMemoryText`; if filterable, add it as an index `filter` field |
| Change what the brief contains | `memory.ts`: `buildMemoryBrief`, `situationQuery`, `formatRecall` | Watch the 3,500-character bound in `serializableMemoryBrief` — dynamic variables affect session-start latency |

## Things that will confuse you

- **Two "memory" modules with similar names.** `memory.ts` is current state; `memory-store.ts` is long-term memory. The split mirrors the domain distinction and is intentional.
- **`recallMemory` is called from two places with different intent.** From `buildMemoryBrief` it runs unprompted with a synthesised query built from open threads; from the `/memory/search` route it runs with the operator's actual words. Same function, different callers.
- **`memoryMode()` changes the shape of the `$vectorSearch` stage.** `api` mode sends `queryVector`; `managed` mode sends `query: { text }` and lets MongoDB embed. Only `api` is exercised by default.
- **Middleware is typed `RequestHandler<Record<string, string>>` rather than with explicit parameters.** With a bare `RequestHandler`, TypeScript picks an Express overload where route params are `string | string[]` and every `request.params.projectId` fails to compile. The comment in `session-auth.ts` explains it.
- **An error-handling middleware sits *before* the routes.** That is correct: it catches the CORS rejection thrown by `cors()`, which is registered before it. Route errors are handled by each route's own `try/catch`.
- **The client's `activeThreadCount` is unused.** `MemoryBrief` returns it; nothing consumes it yet. Harmless.

## Running it without credentials

You can get quite far with nothing configured, which is the fastest way to build a mental model:

```bash
npm install
npm run verify        # 31 checks, no database, no API keys
npm run typecheck
npm run build
npm run dev           # boots; /api/health reports degraded
```

With `MONGODB_URI` but no embedding key: everything works except recall, which returns a clear 503. With an embedding key but no ElevenLabs credentials: the REST API and the panel are fully usable, and `POST /api/projects/:id/memory/search` can be exercised with `curl` — mint a token first via `POST /api/projects/:id/session`.

Note that Vector Search needs a deployment running `mongot` — Atlas, or a local Atlas deployment via `atlas deployments setup`. A plain local `mongod` rejects search-index commands with a message that names Atlas explicitly.

## For an AI coding agent working here

Load the skills in `skills/` before making changes; `AGENTS.md` lists them and when each applies. `agent-skills/mongodb/` holds the official MongoDB skills, which are the authority on index and query syntax — with one caveat recorded in `RESEARCH_NOTES.md`: they predate automated embedding and get one `quantization` example wrong.

Use the MongoDB MCP Server in read-only mode to inspect real schemas and indexes rather than inferring them; `MONGODB_AGENT_WORKFLOW.md` contains ready-made prompts, including one that verifies the vector index's `filter` fields actually exist.
