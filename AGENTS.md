# Working in This Repository

Instructions for an AI coding assistant — Claude Code, Cursor, GitHub Copilot, or similar. Also useful to a human joining the project.

## Read these first

| Order | Document | Why |
|---:|---|---|
| 1 | `CONTEXT.md` | The production-continuity domain. Most design decisions look arbitrary without it |
| 2 | `CODE_TOUR.md` | Reading order, the four end-to-end traces, the invariants, and where to change things |
| 3 | `ARCHITECTURE.md` | System structure, the two-memory model, and the ElevenLabs agent configuration |

Do not start editing from the file tree alone. The two-memory separation — `server/memory.ts` for current state, `server/memory-store.ts` for long-term memory — is the axis the whole design turns on, and it is invisible from filenames.

## Skills in this repository

Two sets. Load the relevant one *before* writing code, not after.

### Project skills — `skills/`

| Skill | Load it when |
|---|---|
| `production-continuity-domain` | Writing or reviewing anything that models production work: threads, severity, resolution notes, owners, seed data, or copy a crew member will hear. Also when judging whether generated production content is credible |
| `voice-agent-writing` | Touching the system prompt, first message, tool names, tool descriptions, or parameter schemas in `scripts/agent-config.ts`. Also when debugging why the agent will not call a tool or talks too long |
| `agent-memory-design` | Changing what becomes a memory, how it is embedded, how recall works, or anything in `server/memory-store.ts`. Contains this codebase's memory invariants |

### Official MongoDB skills — `agent-skills/mongodb/`

The vendored official skills (Apache-2.0). These are the authority on index definitions, query syntax, schema patterns, and search design. Consult them before proposing an index or a pipeline.

One caveat, recorded in `RESEARCH_NOTES.md`: they predate automated embedding, contain no reference to `autoEmbed`, and one example gives `quantization` as an object when it is a string. For automated embedding, trust the live documentation over the vendored copy.

## Use the MCP Server rather than guessing

`MONGODB_AGENT_WORKFLOW.md` sets up the MongoDB MCP Server in read-only mode and contains ready-made inspection prompts. Prefer inspecting real schemas, indexes, counts, and explain plans over inferring them from the code. There is a prompt specifically for verifying that the vector index's `filter` fields exist, which is worth running after any index change because that declaration is a tenant-isolation boundary.

Keep MCP in read-only mode against shared data. Schema changes go through the application, not through an agent's write tools.

## Before you finish

```bash
npm run typecheck     # client, server, and scripts
npm run verify        # 31 checks: logic plus the HTTP authorization boundary
npm run build
```

`npm run verify` needs no database and no API keys. If you changed anything on the authorization path, on the recall path, or in `client/src/request-init.ts`, add a check rather than only running the existing ones — two of the bugs those checks now guard against shipped past a full green run because the tests only exercised rejection paths.

## Invariants

The full list with explanations is in `CODE_TOUR.md`. The ones most often broken:

1. `express.raw` precedes `express.json` for the webhook route — HMAC covers raw bytes.
2. `createdAt` appears only in `$setOnInsert`, never also in `$set`. MongoDB rejects the same path in two operators.
3. `...options` spreads *before* `headers` in `buildRequestInit`, or `Content-Type` is silently dropped.
4. Nothing on the recall path may throw into a live call. Keep the `try/catch` wrappers.
5. `severityRank` is set on every insert — missing fields sort first in MongoDB.
6. `projectId` stays a `filter` field on the vector index.
7. `input_type: "document"` when writing embeddings, `"query"` when searching.
8. The ElevenLabs API key never reaches the browser.

## Changing the voice agent

The agent's configuration lives in `scripts/agent-config.ts` and is applied by `npm run agent:provision`. Edit the file, do not edit the ElevenLabs dashboard — the dashboard is downstream of the repository, and a dashboard-only change will be silently reverted on the next provision.

Adding a tool takes four coordinated edits, in this order: schema in `agent-config.ts`, route in `server/index.ts`, implementation in `clientTools` in `client/src/App.tsx`, then re-provision. A tool present in the config but missing from `clientTools` fails at runtime, not at build time.

Client tools cannot be declared inline on the agent; they are created through `/v1/convai/tools` and attached by `tool_ids`. The official SDK's schema still accepts the inline form, so local validation passes and only the live call fails.

## Conventions

- **TypeScript, strict.** No `any` where a real type is available; `unknown` plus narrowing at boundaries.
- **Comments explain *why*.** The codebase is deliberately commented at decision points — non-obvious API behaviour, a bug that was fixed, a domain rule. Match that standard; do not add comments that restate the code.
- **Validate at the HTTP boundary with Zod**, and remember the webhook path bypasses it because the payload shape is the provider's.
- **Fail closed on authorization.** A guard that cannot determine scope must refuse.
- **Degrade, do not crash, on optional dependencies.** Semantic memory is optional by design; keep it that way.
- **British or American spelling**: the existing prose is mixed. Match the file you are editing rather than normalising.

## Things not to do

- Do not add a dashboard as a headline feature. The user is walking, holding something, and not looking at a screen; `CONTEXT.md` §10 explains why this is a domain fact rather than a preference.
- Do not make current state depend on the embedding API.
- Do not let the agent invent an owner, a time, a prior decision, or a completion. This is stated in the system prompt for a reason.
- Do not commit real credentials. `.env` is git-ignored and holds your real local values; `.env.example` is the committed template and contains only placeholders.
- Do not weaken the isolation in `scripts/verify-http.ts`. It neutralises dotenv before importing the server and aborts if `MONGODB_URI` reappears, because importing the server re-runs `dotenv/config` — and a leaked real connection string makes those checks create indexes in a live database.
- Do not enable Atlas administration tools through MCP. `MONGODB_AGENT_WORKFLOW.md` explains why they are deliberately absent.
