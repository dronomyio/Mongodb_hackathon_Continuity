---
name: agent-memory-design
description: |
  Design and review persistent memory for AI agents backed by MongoDB — deciding what becomes a durable memory, separating current operational state from long-term recall, writing embedding and retrieval paths, and keeping a memory feature from breaking a live conversation. Use when adding a memory layer to an agent, choosing between embedding in place and a dedicated memory collection, writing $vectorSearch pipelines, chunking transcripts, adding a recall tool, or reviewing whether an "agent memory" claim is actually implemented. Also encodes the invariants of the Continuity codebase's memory model. Triggers on: agent memory, long-term memory, semantic recall, vector search, embeddings, reranking, memory units, transcript chunking, retrieval, RAG, persistence, checkpoint.
license: MIT
metadata:
  version: "1.0.0"
---

# Designing Agent Memory

Most systems that claim agent memory have persistence without recall. They write everything and read back only the newest rows. The test is simple and worth applying to any such claim, including your own:

> **Can the agent surface something it was not just handed, that it learned in an earlier session, in response to a question whose words do not match the record?**

If not, the system has an archive. An archive is a database with good intentions.

## Step one: separate the two memories

The single most consequential decision. Conflating these produces a system that is both slow and unreliable.

| | Current state | Long-term memory |
|---|---|---|
| Answers | "What is true right now?" | "What did we learn before?" |
| Retrieval | Deterministic query and sort | Semantic search |
| Correctness | Must be exact and complete | Best-effort and ranked |
| Delivered | Always, at session start | On demand, plus a small blended sample |
| If it fails | The session cannot start | The session proceeds without it |
| Volume | Bounded by what is open | Grows without bound |

Practical consequences:

- **Never make current state depend on an embedding API.** State retrieval must work when every external service is down.
- **Never treat long-term memory as authoritative for state.** A resolved item resurfacing through recall must be labelled as history, or the agent will report closed work as open.
- **Exclude current items from the recall half of a brief.** Otherwise the agent receives the same thing twice under two labels and treats it as two facts.

## Step two: decide what becomes a memory

Not everything deserves to be recallable. Apply three filters:

1. **Would a future session's user ask about this?** If not, it is a log line.
2. **Does it contain knowledge, or only an event?** "Thread resolved at 04:12" is an event. "Raised the distro box onto apple boxes and taped a drip loop into the eastern run" is knowledge.
3. **Is it self-contained enough to be useful out of context?** Retrieval returns fragments without their surroundings. A fragment that only makes sense in sequence needs enough context stored alongside it.

In practice the highest-value memories are almost never the primary records. They are **the notes people write when closing something out** — how it was handled, what must keep happening. Design the capture path to earn those, and spend a conversational turn getting a specific one rather than accepting "that's handled".

## Step three: choose a storage shape

**A dedicated polymorphic memory collection** — one collection, a `kind` discriminator, one vector index — is the right default when memories come from more than one source. The reason is retrieval, not tidiness: recall should be a *single* vector search over everything the tenant knows. Three separate collections mean three queries and a manual merge, with no principled way to compare similarity scores across them.

**Embedding in place** on the primary document is fine when there is exactly one source of memory and it maps one-to-one onto existing rows. It stops being fine the moment a second source appears.

Whichever you choose:

- **Store the embedded text, not just the vector.** You will need to hand the text to the model, rerank it, and debug why a match happened.
- **Give every memory a stable `sourceKey`** — `thread:<id>`, `resolution:<id>`, `conversation:<id>:chunk:<n>` — and upsert on it. Without this, editing a source appends a near-duplicate, and near-duplicates crowd out genuine matches in a top-k result.
- **Declare a tenant field as a `filter` field on the index** and always pass it. This is a correctness boundary, not an optimisation: it is what stops one tenant's memory appearing in another's session.
- **Record which model produced each vector.** Mixed-dimension or mixed-model vectors in one index fail confusingly, and you cannot detect it after the fact without this field.

## Step four: write the text that gets embedded

Retrieval quality is decided here, more than by any index parameter.

- **Embed prose, not fields.** A title alone embeds poorly. Compose a sentence: the statement, the detail, the owner, the classification.
- **Chunk long content into passages of a few hundred characters.** A twenty-minute transcript averaged into one vector matches nothing specific. Group consecutive turns so a passage can return the moment a decision was made.
- **Keep speaker labels in transcript chunks.** "Operator: …" / "Agent: …" — an unattributed fragment is ambiguous about who committed to what.
- **Drop empty and whitespace-only content** before embedding. Providers charge for it and it pollutes results.
- **Prefix or label the memory kind if kinds differ in nature.** A resolution reads differently from a live utterance, and a small amount of framing improves both retrieval and how the model uses the result.

## Step five: retrieve in two stages

Single-stage vector search over short spoken queries is noisy. The reliable shape:

1. **Recall wide** with `$vectorSearch` — pre-filtered on tenant, `numCandidates` roughly 20× the final limit per MongoDB's guidance.
2. **Rerank narrow** with a cross-encoder against the user's original words, and pass only a handful to the model.

Details that matter:

- **Embed queries and documents with different input types** when the model is asymmetric — `document` at ingest, `query` at search. Using one for both measurably degrades recall.
- **Rerank against the raw user utterance**, not a paraphrase or a keyword extraction. The phrasing is signal.
- **Pre-filter rather than post-filter** wherever the field is known at query time; declare it as a `filter` field. Post-`$match` computes similarity for candidates you then discard.
- **Keep the number reaching the model small.** Three to five. More does not improve answers and does crowd the context that current state needs.
- **Compare against `exact: true` occasionally** as a recall baseline when tuning. Approximate search hides retrieval bugs behind plausible results.

## Step six: make it unable to break a live conversation

Non-negotiable when a human is mid-sentence. Every path that touches an external embedding service must be wrapped:

```
brief = deterministic state                    // must succeed
try { brief += semantic recall }               // may fail, logs, continues
catch { warn; proceed without recall }
```

Apply the same rule to writes: if indexing a new memory fails, log it, mark the record for backfill, and return success to the caller who is mid-conversation. A memory feature that can drop a call is worse than no memory feature.

Corollaries:

- **Never let a write failure fail the primary operation.** Store the row, mark it unembedded, backfill later.
- **Provide an idempotent backfill path** and make it report honestly — see the next section.
- **Degrade to a clear, actionable message** when memory is unconfigured, rather than an error. "Recall is not configured; set X" beats a 500.
- **Acknowledge webhooks even when indexing fails.** The payload is already stored; a 5xx makes the provider retry a delivery that succeeded.

## Report success honestly

A subtle and common bug: a backfill that counts *writes* rather than *embeddings* reports success when the embedding provider is rejecting every call, because the failed path still rewrites the row. Then the operator sees "embedded 12 units" while all twelve remain invisible to search.

- Count only records that actually received a vector.
- Re-count what remains pending **from the database**, not from in-memory bookkeeping.
- Exit non-zero, or warn loudly, when anything is still unembedded.
- Surface the pending count in health output or the UI, so a silently broken key is visible before a demo rather than during one.

## Distinguishing this from RAG

The distinction is real but easy to overstate, so state it precisely. Retrieval-augmented generation retrieves from a corpus that was ingested for the purpose of being retrieved from, and generates an answer. Agent memory as described here differs in three ways:

1. **The corpus is a by-product of the agent's own prior actions.** Nothing is ingested; memory accumulates because work happened.
2. **Retrieval feeds an agent that then changes the state it retrieved from**, within the same session.
3. **Two retrieval systems coexist** with different correctness requirements, and the agent is told which is which.

If your system has one retrieval path over an ingested corpus and produces text, calling it agent memory does not make it so. Build the second path.

## Review checklist

1. Can the agent surface something from an earlier session, matched semantically rather than lexically?
2. Are current state and long-term memory separated, with different failure behaviour?
3. Does current state work with every external service down?
4. Is history labelled as history when it reaches the model?
5. Is there a stable `sourceKey` and an upsert, so edits do not create near-duplicates?
6. Is the tenant field declared as a `filter` field, and always passed?
7. Is embedded text prose rather than a bare title, and is long content chunked?
8. Are query and document input types correct for an asymmetric model?
9. Is retrieval two-stage, with only a handful of results reaching the model?
10. Is every recall and index path wrapped so it cannot fail a live turn?
11. Does backfill count embeddings rather than writes, and re-check pending from the database?
12. Is the pending count visible somewhere an operator will see it?

---

## Invariants of this codebase

Specific to the Continuity repository. Violating one of these breaks something in a way that is hard to trace.

- `server/memory.ts` is **current state**; `server/memory-store.ts` is **long-term memory**. Keep the split.
- `severityRank` must be set on every thread insert. Missing fields sort *first* in MongoDB, so an unranked thread would lead the agent's brief.
- `projectId`, `kind`, and `status` are `filter` fields on `memory_vector_index`. `projectId` is a tenant boundary.
- Memory kinds are `thread`, `resolution`, `transcript`. A new kind needs a `MemoryKind` entry, a `remember*` function, and a new stable `sourceKey` format.
- `buildMemoryBrief` wraps `recallMemory` in `try/catch`; `create_thread` and `resolve_thread` wrap their `remember*` calls. Do not unwrap them.
- `upsertMemoryUnits` returns `{ written, embedded }`. Report `embedded`, never `written`, as embedding success.
- `MONGODB_MEMORY_MODE` changes the `$vectorSearch` stage shape: `api` sends `queryVector`, `managed` sends `query: { text }`. Changes must handle both.
- `numDimensions` is immutable on an existing index. Changing the embedding model requires `npm run memory:index -- --drop` and a full re-embed.
- Anything added to the memory brief counts against the 3,500-character bound in `serializableMemoryBrief`, which directly affects time-to-first-word.
