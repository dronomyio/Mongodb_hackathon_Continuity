# Continuity

**Continuity** is a voice-first handoff agent for film, live-event, and production crews. It uses **MongoDB Atlas** as an operational memory system and **ElevenLabs Agents** for natural voice interaction.

Rather than simply storing transcripts, the application uses live MongoDB state to change the next interaction. Continuity keeps two kinds of memory and keeps them distinct:

- **Current state** — which threads are open right now. Retrieved deterministically, ranked by risk, and handed to the agent as its opening brief.
- **Long-term memory** — resolved threads, resolution notes, and passages from previous calls. Retrieved semantically with MongoDB Vector Search, so an operator can ask "didn't we hit this last night?" and get an answer out of what the crew already learned.

The second is the part that makes this a memory system rather than an archive. Without it, resolved work is written once and never read again.

## What is included

| Area | Implementation |
|---|---|
| Voice interaction | Custom React interface using `@elevenlabs/react` |
| Session security | Server-generated ElevenLabs signed URLs; the browser never receives the API key |
| Persistent operational state | MongoDB collections for projects, continuity threads, and conversations |
| **Long-term semantic memory** | A `memory_units` collection with a MongoDB Vector Search index over threads, resolution notes, and chunked transcripts |
| **Two-stage retrieval** | Vector recall followed by cross-encoder reranking through the Atlas Embedding and Reranking API |
| MongoDB Agent Skills | Vendored official skills for MCP setup, connection management, schema design, query optimization, natural-language querying, and search/AI — all six now applied, not just shipped |
| MongoDB MCP Server | Read-only-by-default MCP configuration for an authorized coding agent to inspect the live schema, indexes, counts, and query plans |
| Agentic state changes | Four blocking client tools retrieve current state, **search long-term memory**, create, and resolve live state during the conversation |
| **Reproducible agent setup** | `npm run agent:provision` creates the ElevenLabs agent, its tools, its voice, signed-URL auth, and the webhook from code |
| Recovery | HMAC-validated ElevenLabs post-call transcription webhook saves call history and indexes the transcript into long-term memory |
| **Authorization** | Short-lived, project-scoped HMAC session tokens on every state-changing endpoint; restricted CORS |
| Deployment | A production multi-stage `Dockerfile` and `docker-compose.yml` |
| Verification | `npm run verify` — 31 checks over token integrity, transcript chunking, risk ordering, request construction, and the authorization boundary |

## Project layout

```text
.
├── client/                 # React/Vite voice workspace
├── server/                 # Express API and MongoDB data layer
├── Dockerfile              # Production image build
├── docker-compose.yml      # Docker runtime definition
├── .env                    # Local credentials (ignored by Git)
├── .env.example            # Safe configuration template
├── scripts/                # Vector index setup, agent provisioning, verification
├── skills/                 # Domain, voice-writing, and memory-design skills for coding agents
├── agent-skills/mongodb/   # Vendored official MongoDB Agent Skills (Apache-2.0)
├── mcp/                    # Read-only MongoDB MCP client configuration template
├── docs/                   # Rendered code explorer and one-page summary (open in a browser)
├── CONTEXT.md              # The production-continuity domain: vocabulary, severity, conventions
├── CODE_TOUR.md            # How to read this code: order, traces, invariants, where to change
├── AGENTS.md               # Entry point for an AI coding assistant
├── ARCHITECTURE.md         # Agent prompt, dynamic variables, memory model, tool setup
├── MONGODB_AGENT_WORKFLOW.md # Skills/MCP/runtime responsibility and setup guide
├── HACKATHON_GAP_ANALYSIS.md # What was missing before this revision, and why
└── RESEARCH_NOTES.md       # Source-backed implementation notes
```

## Where to start reading

| You are | Start with |
|---|---|
| An engineer joining the project | [`CODE_TOUR.md`](CODE_TOUR.md) — reading order, the four request traces, the invariants |
| New to production or continuity work | [`CONTEXT.md`](CONTEXT.md) — the domain, its vocabulary, and what severity actually means |
| An AI coding assistant | [`AGENTS.md`](AGENTS.md) — which skill applies when, and what not to do |
| Evaluating the project | [`docs/judge-one-pager.html`](docs/judge-one-pager.html), then [`ARCHITECTURE.md`](ARCHITECTURE.md) |
| Exploring visually | [`docs/code-explorer.html`](docs/code-explorer.html) — clickable architecture, traces, and file map |

## Quickstart

```bash
npm install
cp .env.example .env          # then fill in MONGODB_URI and the ElevenLabs keys
npm run seed                  # insert the demo project and its resolved history
npm run memory:index          # create the vector index and embed that history
npm run agent:provision       # create the ElevenLabs agent, tools, voice, and auth
npm run dev
```

`npm run memory:index` and `npm run agent:provision` are both idempotent, so re-running them after a configuration change is safe.

## Run locally with Docker

1. In `.env`, replace the placeholder `MONGODB_URI` with your **MongoDB Atlas cluster string** and `ELEVENLABS_API_KEY` with your ElevenLabs API key. Also provide the configured `ELEVENLABS_AGENT_ID`.

2. Build and start the application.

   ```bash
   docker compose up --build
   ```

3. Visit [http://localhost:3000](http://localhost:3000). The service will seed the **Glasshouse — Night Two** demonstration project if the configured database does not yet have it.

4. Stop the application when finished.

   ```bash
   docker compose down
   ```

> The MongoDB database is intentionally external because the project is designed to use the Atlas connection string supplied in `.env`. Docker does not create a disposable local database that would undermine persistent context.

## Development without Docker

```bash
npm install
npm run dev
```

The Vite browser client runs on port `5173`; its `/api` calls proxy to the Express service on port `3000`.

## Long-term memory

Semantic recall is what lets the agent answer questions about work that is no longer open. Three write paths feed it, all idempotent:

| When | What is remembered |
|---|---|
| A thread is created | The thread as prose, with its owner and severity |
| A thread is resolved | The resolution note — *how* it was handled, which is what the next shift needs |
| A call ends | The summary plus the transcript, chunked into passages so recall can return the moment a decision was made |

Retrieval runs in two stages. `$vectorSearch` pre-filters on `projectId` — a correctness boundary, not just a speed one, since it keeps one production's memory out of another's session — and returns candidates by cosine similarity. Those candidates are then reranked against the operator's actual words, because vector similarity over a short spoken question is noisy and only a handful of results should reach the agent's context.

```bash
npm run memory:index        # create or update the vector index, then backfill embeddings
npm run memory:backfill     # embed anything added while the embedding API was unavailable
```

Two embedding modes are supported, chosen at index time:

| Mode | How it works | When to use it |
|---|---|---|
| `api` (default) | The application embeds text through the Atlas Embedding and Reranking API and stores the vector | Any Atlas tier, including free ones |
| `managed` | MongoDB generates and maintains embeddings in-database via an `autoEmbed` index; `$vectorSearch` accepts raw text | More elegant and removes the pipeline entirely, but it is a **Preview** feature not intended for production and needs M10+ with storage auto-scaling |

Run `npm run memory:index -- --mode=managed` and set `MONGODB_MEMORY_MODE=managed` to switch. The default is `api` so that anyone cloning this repository can run it.

Without `MONGODB_EMBEDDING_API_KEY` the application still runs: operational state, voice sessions, and the ranked brief all work, memory units are written unembedded and can be backfilled later, and the recall endpoint returns a clear 503 instead of failing the call.

## Configure the ElevenLabs Agent

The agent is provisioned from code. Its prompt, tool schemas, voice criteria, and TTS settings live in [`scripts/agent-config.ts`](scripts/agent-config.ts), so what runs is reviewable and what is reviewable is what runs.

```bash
npm run agent:provision -- --dry-run   # print the plan; no writes are sent
npm run agent:provision
npm run agent:provision -- --design-voice --webhook-url=https://YOUR_DOMAIN/api/elevenlabs/webhook
```

To choose the voice deliberately rather than taking the first design, audition candidates first — this generates several readings of the Continuity brief as playable files, then promotes the one you pick:

```bash
npm run voice:design              # writes voice-previews/candidate-N.mp3
npm run voice:design -- --pick=2  # promotes it, prints the voice_id
```

Set the resulting id as `ELEVENLABS_VOICE_ID` and re-provision. See [`docs/voice-audition-script.md`](docs/voice-audition-script.md) for the audition text and what to listen for. `npm run voice:import -- ./sample.wav` exists for the case where you have a recording you own and want to clone it instead.

The script creates or updates, matching by name so re-runs do not duplicate:

| Step | What it does |
|---:|---|
| 1 | Resolves the voice — `ELEVENLABS_VOICE_ID` if set, a filtered `/v2/voices` search otherwise, or a purpose-built voice via Voice Design v3 with `--design-voice` |
| 2 | Creates the four client tools through `/v1/convai/tools` and collects their ids |
| 3 | Creates or patches the agent with the system prompt, first message, dynamic-variable defaults, TTS settings, and `tool_ids` |
| 4 | Enables signed-URL authentication, with no origin allowlist — ElevenLabs warns against combining the two on one agent |
| 5 | Registers the post-call webhook and prints its HMAC secret once, for `ELEVENLABS_WEBHOOK_SECRET` |

> **Client tools cannot be declared inline.** `conversation_config.agent.prompt.tools` has been server-rejected since 23 July 2025; tools must be created separately and attached by `tool_ids`. The trap is that the official SDK's schema still accepts the inline field, so local validation passes and only the API call fails. The provisioning script does this correctly and detects that error if you hit it another way.

**Voice cloning is deliberately not automated.** Instant and Professional Voice Cloning both require the consent of the person being cloned, and a script is the wrong place to make that decision on someone's behalf. Clone through the ElevenLabs interface and set `ELEVENLABS_VOICE_ID`.

## Required environment variables

| Variable | Meaning |
|---|---|
| `MONGODB_URI` | MongoDB Atlas connection string supplied by you |
| `MONGODB_DB_NAME` | Database name; defaults to `continuity` |
| `MDB_MCP_CONNECTION_STRING` | Development-only MCP connection; set to the same Atlas URI as `MONGODB_URI` and keep it out of source control |
| `MDB_MCP_READ_ONLY` | Defaults to `true` so the coding agent has inspection access without database writes |
| `MONGODB_EMBEDDING_API_KEY` | Voyage model API key for the Atlas Embedding and Reranking API. Optional — without it, recall is disabled rather than broken |
| `MONGODB_MEMORY_MODE` | `api` (default) or `managed`; must match how the vector index was created |
| `MONGODB_VECTOR_INDEX` | Vector index name; defaults to `memory_vector_index` |
| `ELEVENLABS_API_KEY` | Server-side ElevenLabs credential used only to create signed voice sessions |
| `ELEVENLABS_AGENT_ID` | The ID of your configured ElevenLabs Conversational Agent |
| `ELEVENLABS_WEBHOOK_SECRET` | HMAC secret for verifying post-call webhook requests |
| `ELEVENLABS_VOICE_ID` | Optional. Pins provisioning to a voice you own |
| `OPERATOR_ACCESS_KEY` | Shared secret required to start a session, and therefore to write project state. **Set this before exposing the service publicly** |
| `SESSION_TOKEN_SECRET` | Signs the short-lived project-scoped session tokens. Optional for a single local process; **required for any multi-replica deployment**, since otherwise each instance signs with its own secret and rejects the others' tokens |
| `ALLOWED_ORIGINS` | Comma-separated browser origins permitted to call the API; defaults to the Vite dev server |
| `PORT` | Host port for the container; defaults to `3000` |

## MongoDB skills and MCP workflow

The project now ships the official MongoDB Agent Skills in `agent-skills/mongodb/` and includes safe MCP client templates at `mcp/mongodb-mcp.json.example` (Node/`npx`) and `mcp/mongodb-mcp.docker.json.example` (Docker). Copy the appropriate template into your MCP-capable coding client, supply the Atlas URI only through its local secret environment, and retain `--readOnly` for shared or production data. The complete setup and responsibility boundaries are documented in [`MONGODB_AGENT_WORKFLOW.md`](MONGODB_AGENT_WORKFLOW.md).

```bash
# Install the current upstream skill bundle into a supported coding agent
npm run mongodb:skills

# Open the MongoDB MCP Server’s guided local setup (interactive)
npm run mcp:setup
```

## Quality checks

```bash
npm run typecheck
npm run verify        # logic checks plus the HTTP authorization boundary
npm run build
```

`npm run verify` needs no database and no API keys. The HTTP half deliberately runs with **no** database configured, because every assertion it makes is about behaviour in middleware that happens before database access — a request that reaches the database returns a configuration error, and that error is itself the proof that the request passed the guard.

## Security notes

The `.env` file contains placeholders only and is ignored by Git. Never commit actual API keys or MongoDB passwords. The client calls the application server for a temporary signed URL; it does not read the ElevenLabs credential. Webhook requests are rejected unless their HMAC signature matches `ELEVENLABS_WEBHOOK_SECRET` and their timestamp is within 30 minutes — matching ElevenLabs' own tolerance, so a retried delivery is not mistaken for a forgery.

Every state-changing endpoint requires a short-lived HMAC session token scoped to a single project. The token is minted by `POST /api/projects/:id/session` or alongside the signed URL, and both minting routes are gated by `OPERATOR_ACCESS_KEY` when it is set. This matters more than a normal open API would: rows written through these endpoints are read into the agent's prompt at the next session start, so an unauthenticated write path is also a prompt-injection surface. A shared key is not per-user identity — it is the smallest thing that closes that hole without inventing an accounts system. Leave it unset locally and the server warns at startup rather than failing silently.

## Reference material

- [MongoDB Agent Skills documentation](https://www.mongodb.com/docs/agent-skills/)
- [MongoDB MCP Server getting-started guide](https://www.mongodb.com/docs/mcp-server/get-started/)
- [MongoDB Vector Search index field types](https://www.mongodb.com/docs/vector-search/index/vector-search-type/)
- [`$vectorSearch` stage reference](https://www.mongodb.com/docs/vector-search/query/aggregation-stages/vector-search-stage/)
- [Automated embedding in MongoDB Vector Search](https://www.mongodb.com/docs/vector-search/crud-embeddings/automated-embedding/)
- [Atlas Embedding and Reranking API](https://www.mongodb.com/docs/api/doc/atlas-embedding-and-reranking-api/)
- [ElevenLabs create agent](https://elevenlabs.io/docs/api-reference/agents/create) · [create tool](https://elevenlabs.io/docs/api-reference/tools/create) · [agent tools deprecation](https://elevenlabs.io/docs/eleven-agents/customization/tools/agent-tools-deprecation)
- [Official MongoDB Agent Skills repository](https://github.com/mongodb/agent-skills)
- [Official MongoDB MCP Server repository](https://github.com/mongodb-js/mongodb-mcp-server)
- [ElevenLabs React SDK](https://elevenlabs.io/docs/eleven-agents/libraries/react)
- [ElevenLabs agent authentication](https://elevenlabs.io/docs/eleven-agents/customization/authentication)
- [ElevenLabs dynamic variables](https://elevenlabs.io/docs/eleven-agents/customization/personalization/dynamic-variables)
- [ElevenLabs post-call webhooks](https://elevenlabs.io/docs/eleven-agents/workflows/post-call-webhooks)
- [ElevenLabs voice cloning overview](https://elevenlabs.io/docs/eleven-creative/voices/voice-cloning)
