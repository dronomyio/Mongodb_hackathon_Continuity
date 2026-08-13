/**
 * Long-term semantic memory for Continuity.
 *
 * Operational state (which threads are open right now) lives in
 * `continuity_threads` and is retrieved deterministically. Long-term memory —
 * including *resolved* threads and passages from *previous* calls — lives in
 * `memory_units` and is retrieved semantically.
 *
 * The distinction matters: without this layer the agent can only ever be told
 * what is currently open, and everything the crew already solved is lost.
 */

import { ObjectId, type Db } from "mongodb";
import { getDb } from "./db.js";
import {
  MEMORY_EMBEDDING_MODEL,
  embedOne,
  embedTexts,
  hasEmbeddingApiKey,
  isSemanticMemoryConfigured,
  memoryMode,
  rerankItems
} from "./embeddings.js";
import type {
  ContinuityThreadDocument,
  MemoryHit,
  MemoryKind,
  MemoryUnitDocument,
  ProjectMemoryStats,
  Severity,
  ThreadStatus
} from "./types.js";

export const MEMORY_COLLECTION = "memory_units";
export const MEMORY_VECTOR_INDEX = process.env.MONGODB_VECTOR_INDEX || "memory_vector_index";

/** Retrieval widths. numCandidates is ~20x limit per MongoDB's recall guidance. */
const RECALL_LIMIT = 24;
const RECALL_NUM_CANDIDATES = 480;

interface MemoryUnitInput {
  projectId: ObjectId;
  kind: MemoryKind;
  sourceId?: ObjectId;
  sourceKey: string;
  text: string;
  severity?: Severity;
  owner?: string;
  status?: ThreadStatus;
  occurredAt: Date;
}

/**
 * Write memory units with their embeddings.
 *
 * Upserts on `sourceKey` so a thread that is edited or resolved updates its unit
 * instead of accumulating near-duplicates that would crowd out recall results.
 *
 * If embedding is unconfigured or the API call fails, units are still written
 * without vectors. They are then invisible to `$vectorSearch` but present for a
 * later backfill, and the calling request is never failed because of it — voice
 * calls must not break when an optional dependency is down.
 */
export interface MemoryWriteResult {
  /** Units created or updated. */
  written: number;
  /** Units that actually received a vector, so callers cannot over-report success. */
  embedded: number;
}

export async function upsertMemoryUnits(inputs: MemoryUnitInput[]): Promise<MemoryWriteResult> {
  const candidates = inputs.filter((input) => input.text.trim().length > 0);
  if (candidates.length === 0) return { written: 0, embedded: 0 };

  const db = await getDb();
  const now = new Date();

  // In managed mode MongoDB generates the vectors from the `text` field itself, so
  // the application must not write an `embedding` field at all.
  let vectors: number[][] = [];
  if (memoryMode() === "api" && hasEmbeddingApiKey()) {
    try {
      vectors = await embedTexts(
        candidates.map((candidate) => candidate.text),
        "document"
      );
    } catch (error) {
      console.warn(
        "Memory embedding failed; units are stored unembedded and can be backfilled.",
        error instanceof Error ? error.message : error
      );
      vectors = [];
    }
  }

  const operations = candidates.map((candidate, index) => {
    const embedding = vectors[index];
    return {
      updateOne: {
        filter: { projectId: candidate.projectId, sourceKey: candidate.sourceKey },
        update: {
          $set: {
            projectId: candidate.projectId,
            kind: candidate.kind,
            sourceId: candidate.sourceId,
            sourceKey: candidate.sourceKey,
            text: candidate.text,
            severity: candidate.severity,
            owner: candidate.owner,
            status: candidate.status,
            occurredAt: candidate.occurredAt,
            updatedAt: now,
            ...(embedding ? { embedding, embeddingModel: MEMORY_EMBEDDING_MODEL } : {})
          },
          $setOnInsert: { createdAt: now }
        },
        upsert: true
      }
    };
  });

  const result = await db.collection<MemoryUnitDocument>(MEMORY_COLLECTION).bulkWrite(operations, { ordered: false });

  // In managed mode MongoDB owns the vectors, so every written unit is searchable.
  // In api mode only units that received a vector count as embedded — a failed
  // embedding call still rewrites the document, so counting writes would report
  // success for units that remain invisible to $vectorSearch.
  const embedded =
    memoryMode() === "managed" ? candidates.length : candidates.filter((_, index) => vectors[index]).length;

  return { written: result.upsertedCount + result.modifiedCount, embedded };
}

/** Prose form of a thread. Titles alone embed poorly; owner and severity add signal. */
export function threadMemoryText(thread: ContinuityThreadDocument): string {
  const parts = [`${thread.title}.`, thread.detail];
  if (thread.owner) parts.push(`Owner: ${thread.owner}.`);
  // The spoken deadline is embedded because it names the work — "before the reverse
  // close-up" is a strong retrieval signal in a way a timestamp never is.
  if (thread.dueContext) parts.push(`Due ${thread.dueContext}.`);
  parts.push(`Severity: ${thread.severity}.`);
  return parts.join(" ");
}

export async function rememberThread(thread: ContinuityThreadDocument): Promise<void> {
  if (!thread._id) return;
  await upsertMemoryUnits([
    {
      projectId: thread.projectId,
      kind: "thread",
      sourceId: thread._id,
      sourceKey: `thread:${thread._id.toHexString()}`,
      text: threadMemoryText(thread),
      severity: thread.severity,
      owner: thread.owner,
      status: thread.status,
      occurredAt: thread.createdAt
    }
  ]);
}

/**
 * A resolution note is the single most valuable memory in the system: it records
 * *how* a problem was handled, which is exactly what the next shift needs.
 */
export async function rememberResolution(thread: ContinuityThreadDocument): Promise<void> {
  if (!thread._id || !thread.resolutionNote) return;
  await upsertMemoryUnits([
    {
      projectId: thread.projectId,
      kind: "resolution",
      sourceId: thread._id,
      sourceKey: `resolution:${thread._id.toHexString()}`,
      text: `Resolved — ${thread.title}. Resolution: ${thread.resolutionNote}`,
      severity: thread.severity,
      owner: thread.owner,
      status: "resolved",
      occurredAt: thread.resolvedAt ?? new Date()
    }
  ]);
}

interface TranscriptEntry {
  role?: string;
  message?: string | null;
  time_in_call_secs?: number;
}

/**
 * Chunk a post-call transcript into retrievable passages.
 *
 * Whole transcripts embed badly — a 20-minute call averaged into one vector
 * matches nothing specific. Consecutive turns are grouped into passages of a few
 * hundred characters so recall can return the moment a decision was actually made.
 */
export function chunkTranscript(transcript: unknown[], maxCharacters = 700): string[] {
  const turns = (transcript as TranscriptEntry[])
    .filter((entry) => entry && typeof entry.message === "string" && entry.message.trim().length > 0)
    .map((entry) => `${entry.role === "agent" ? "Continuity" : "Operator"}: ${entry.message!.trim()}`);

  const chunks: string[] = [];
  let current: string[] = [];
  let length = 0;

  for (const turn of turns) {
    if (length + turn.length > maxCharacters && current.length > 0) {
      chunks.push(current.join("\n"));
      current = [];
      length = 0;
    }
    current.push(turn);
    length += turn.length + 1;
  }
  if (current.length > 0) chunks.push(current.join("\n"));

  return chunks;
}

export async function rememberConversation(options: {
  projectId: ObjectId;
  conversationId: ObjectId;
  providerConversationId: string;
  transcript: unknown[];
  summary?: string;
  occurredAt: Date;
}): Promise<number> {
  const units: MemoryUnitInput[] = [];

  if (options.summary && options.summary.trim().length > 0) {
    units.push({
      projectId: options.projectId,
      kind: "transcript",
      sourceId: options.conversationId,
      sourceKey: `conversation:${options.providerConversationId}:summary`,
      text: `Call summary: ${options.summary.trim()}`,
      occurredAt: options.occurredAt
    });
  }

  chunkTranscript(options.transcript).forEach((chunk, index) => {
    units.push({
      projectId: options.projectId,
      kind: "transcript",
      sourceId: options.conversationId,
      sourceKey: `conversation:${options.providerConversationId}:chunk:${index}`,
      text: chunk,
      occurredAt: options.occurredAt
    });
  });

  if (units.length === 0) return 0;
  const { written } = await upsertMemoryUnits(units);
  return written;
}

interface VectorHitDocument extends MemoryUnitDocument {
  vectorScore?: number;
}

function toMemoryHit(document: VectorHitDocument, relevanceScore?: number): MemoryHit {
  return {
    id: document._id!.toHexString(),
    kind: document.kind,
    text: document.text,
    severity: document.severity,
    owner: document.owner,
    status: document.status,
    occurredAt: document.occurredAt.toISOString(),
    vectorScore: document.vectorScore,
    relevanceScore
  };
}

export interface RecallOptions {
  /** Restrict recall to particular memory kinds, e.g. only past resolutions. */
  kinds?: MemoryKind[];
  /** Exclude specific source documents — used to keep active threads out of recall. */
  excludeSourceIds?: ObjectId[];
  limit?: number;
  /** Second-stage reranking. Disable to save a round-trip on non-interactive paths. */
  rerank?: boolean;
}

/**
 * Two-stage semantic recall: ANN vector search, then cross-encoder reranking.
 *
 * `projectId` and `kind` are declared as `filter` fields on the vector index, so
 * this pre-filters before similarity is computed — both faster than a `$match`
 * afterwards and a hard tenant-isolation boundary between projects.
 */
export async function recallMemory(
  projectId: ObjectId,
  query: string,
  options: RecallOptions = {}
): Promise<MemoryHit[]> {
  const trimmed = query.trim();
  if (!trimmed || !isSemanticMemoryConfigured()) return [];

  const db = await getDb();
  const limit = options.limit ?? 5;

  const filter: Record<string, unknown> = { projectId };
  if (options.kinds && options.kinds.length > 0) filter.kind = { $in: options.kinds };

  /**
   * `managed` mode queries the autoEmbed-indexed `text` field with raw text and
   * MongoDB embeds the query itself. `api` mode embeds the query here with
   * input_type "query" — Voyage models are asymmetric, and using the document
   * input type for a search string measurably degrades recall.
   */
  const vectorSearchStage =
    memoryMode() === "managed"
      ? {
          index: MEMORY_VECTOR_INDEX,
          path: "text",
          query: { text: trimmed },
          filter,
          numCandidates: RECALL_NUM_CANDIDATES,
          limit: RECALL_LIMIT
        }
      : {
          index: MEMORY_VECTOR_INDEX,
          path: "embedding",
          queryVector: await embedOne(trimmed, "query"),
          filter,
          numCandidates: RECALL_NUM_CANDIDATES,
          limit: RECALL_LIMIT
        };

  const pipeline: Record<string, unknown>[] = [
    { $vectorSearch: vectorSearchStage },
    {
      $project: {
        kind: 1,
        text: 1,
        severity: 1,
        owner: 1,
        status: 1,
        sourceId: 1,
        occurredAt: 1,
        vectorScore: { $meta: "vectorSearchScore" }
      }
    }
  ];

  const excluded = options.excludeSourceIds ?? [];
  if (excluded.length > 0) {
    pipeline.push({ $match: { sourceId: { $nin: excluded } } });
  }

  const candidates = (await db
    .collection<MemoryUnitDocument>(MEMORY_COLLECTION)
    .aggregate(pipeline)
    .toArray()) as VectorHitDocument[];

  if (candidates.length === 0) return [];

  // Reranking needs the API key even in managed mode. Without it, vector order stands.
  if (options.rerank === false || !hasEmbeddingApiKey()) {
    return candidates.slice(0, limit).map((document) => toMemoryHit(document));
  }

  try {
    const reranked = await rerankItems(trimmed, candidates, (document) => document.text, limit);
    if (reranked.length > 0) {
      return reranked.map((entry) => toMemoryHit(entry.item, entry.relevanceScore));
    }
  } catch (error) {
    console.warn("Reranking failed; falling back to vector order.", error instanceof Error ? error.message : error);
  }

  return candidates.slice(0, limit).map((document) => toMemoryHit(document));
}

export async function getMemoryStats(projectId: ObjectId): Promise<ProjectMemoryStats> {
  const db = await getDb();
  const collection = db.collection<MemoryUnitDocument>(MEMORY_COLLECTION);

  // In managed mode the vectors live in MongoDB's own generated-embeddings
  // collection, not on these documents, so every unit counts as indexed.
  if (memoryMode() === "managed") {
    const indexedUnits = await collection.countDocuments({ projectId });
    return { indexedUnits, pendingUnits: 0, semanticMemoryEnabled: true };
  }

  const [indexedUnits, pendingUnits] = await Promise.all([
    collection.countDocuments({ projectId, embedding: { $exists: true } }),
    collection.countDocuments({ projectId, embedding: { $exists: false } })
  ]);
  return { indexedUnits, pendingUnits, semanticMemoryEnabled: isSemanticMemoryConfigured() };
}

/**
 * Embed any memory units written while the embedding API was unavailable, and
 * create units for threads that predate this collection. Idempotent.
 */
export interface BackfillResult {
  /** Memory units created for threads and resolutions that had none. */
  unitsCreated: number;
  /** Previously unembedded units that now have a vector. */
  unitsEmbedded: number;
  /** Units still without a vector — non-zero means the embedding API rejected them. */
  unitsStillPending: number;
}

export async function backfillMemory(database?: Db): Promise<BackfillResult> {
  const db = database ?? (await getDb());

  const threads = await db.collection<ContinuityThreadDocument>("continuity_threads").find().toArray();
  const existing = new Set(
    (
      await db
        .collection<MemoryUnitDocument>(MEMORY_COLLECTION)
        .find({}, { projection: { sourceKey: 1 } })
        .toArray()
    ).map((unit) => unit.sourceKey)
  );

  const missing: MemoryUnitInput[] = [];
  for (const thread of threads) {
    if (!thread._id) continue;
    const id = thread._id.toHexString();
    if (!existing.has(`thread:${id}`)) {
      missing.push({
        projectId: thread.projectId,
        kind: "thread",
        sourceId: thread._id,
        sourceKey: `thread:${id}`,
        text: threadMemoryText(thread),
        severity: thread.severity,
        owner: thread.owner,
        status: thread.status,
        occurredAt: thread.createdAt
      });
    }
    if (thread.resolutionNote && !existing.has(`resolution:${id}`)) {
      missing.push({
        projectId: thread.projectId,
        kind: "resolution",
        sourceId: thread._id,
        sourceKey: `resolution:${id}`,
        text: `Resolved — ${thread.title}. Resolution: ${thread.resolutionNote}`,
        severity: thread.severity,
        owner: thread.owner,
        status: "resolved",
        occurredAt: thread.resolvedAt ?? thread.updatedAt
      });
    }
  }

  let unitsCreated = 0;
  for (let start = 0; start < missing.length; start += 64) {
    unitsCreated += (await upsertMemoryUnits(missing.slice(start, start + 64))).written;
  }

  // Managed mode has no application-side embeddings to backfill.
  if (memoryMode() === "managed") return { unitsCreated, unitsEmbedded: 0, unitsStillPending: 0 };

  const unembedded = await db
    .collection<MemoryUnitDocument>(MEMORY_COLLECTION)
    .find({ embedding: { $exists: false } })
    .toArray();

  let unitsEmbedded = 0;
  for (let start = 0; start < unembedded.length; start += 64) {
    const batch = unembedded.slice(start, start + 64);
    unitsEmbedded += (
      await upsertMemoryUnits(
        batch.map((unit) => ({
          projectId: unit.projectId,
          kind: unit.kind,
          sourceId: unit.sourceId,
          sourceKey: unit.sourceKey,
          text: unit.text,
          severity: unit.severity,
          owner: unit.owner,
          status: unit.status,
          occurredAt: unit.occurredAt
        }))
      )
    ).embedded;
  }

  // Counted from the database rather than inferred, so a silently failing embedding
  // API cannot be reported as a successful backfill.
  const unitsStillPending = await db
    .collection<MemoryUnitDocument>(MEMORY_COLLECTION)
    .countDocuments({ embedding: { $exists: false } });

  return { unitsCreated, unitsEmbedded, unitsStillPending };
}
