/**
 * Client for the MongoDB Atlas Embedding and Reranking API.
 *
 * A single endpoint provides both embedding and reranking, which lets Continuity
 * run two-stage retrieval (vector recall, then cross-encoder reranking) without
 * adding a second vendor or a separate embedding pipeline.
 *
 * Base URL: https://ai.mongodb.com/v1
 * Auth:     Authorization: Bearer <Voyage model API key>
 *
 * Reference: https://www.mongodb.com/docs/api/doc/atlas-embedding-and-reranking-api/
 */

const EMBEDDING_API_BASE = process.env.MONGODB_EMBEDDING_API_BASE || "https://ai.mongodb.com/v1";

/** Dimensions must match `MEMORY_VECTOR_DIMENSIONS` in the vector index definition. */
export const MEMORY_VECTOR_DIMENSIONS = 1024;
export const MEMORY_EMBEDDING_MODEL = process.env.MONGODB_EMBEDDING_MODEL || "voyage-4";
export const MEMORY_RERANK_MODEL = process.env.MONGODB_RERANK_MODEL || "rerank-2.5";

/**
 * Voyage models are asymmetric: stored text and search text are embedded with
 * different input types. Using the wrong one measurably degrades recall.
 */
export type EmbeddingInputType = "document" | "query";

/**
 * How embeddings are produced.
 *
 * `api`     — this application embeds text through the Atlas Embedding API and
 *             stores the vector. Works on every Atlas tier.
 * `managed` — MongoDB generates embeddings in-database via an `autoEmbed` index
 *             and `$vectorSearch` accepts raw text. Preview feature; M10+.
 *
 * Set with MONGODB_MEMORY_MODE and match it to how the index was created by
 * `npm run memory:index`.
 */
export type MemoryMode = "api" | "managed";

export function memoryMode(): MemoryMode {
  return process.env.MONGODB_MEMORY_MODE === "managed" ? "managed" : "api";
}

export class EmbeddingNotConfiguredError extends Error {
  constructor() {
    super(
      "Semantic memory is not configured. Set MONGODB_EMBEDDING_API_KEY to a Voyage model API key to enable embedding and reranking."
    );
    this.name = "EmbeddingNotConfiguredError";
  }
}

function readApiKey(): string | undefined {
  const key = process.env.MONGODB_EMBEDDING_API_KEY || process.env.VOYAGE_API_KEY;
  if (!key || key.startsWith("YOUR_")) return undefined;
  return key;
}

/**
 * Whether semantic memory is available. Continuity degrades deliberately rather
 * than crashing: without a key the operational-state path keeps working and the
 * semantic endpoints report a clear 503.
 *
 * In `managed` mode no application-side key is needed, because MongoDB does the
 * embedding. A key may still be supplied to enable reranking.
 */
export function isSemanticMemoryConfigured(): boolean {
  return memoryMode() === "managed" || Boolean(readApiKey());
}

/** Whether this process can call the embedding/reranking API itself. */
export function hasEmbeddingApiKey(): boolean {
  return Boolean(readApiKey());
}

async function callEmbeddingApi<T>(path: string, body: unknown): Promise<T> {
  const apiKey = readApiKey();
  if (!apiKey) throw new EmbeddingNotConfiguredError();

  const response = await fetch(`${EMBEDDING_API_BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Atlas ${path} request failed (${response.status}): ${detail.slice(0, 400)}`);
  }

  return (await response.json()) as T;
}

interface EmbeddingApiResponse {
  data?: Array<{ embedding?: number[]; index?: number }>;
  usage?: { total_tokens?: number };
}

/**
 * Embed one or more strings. Returns vectors in the same order as `texts`.
 *
 * The response is explicitly re-sorted by `index`: the API schema guarantees the
 * `index` field, not the array order, so relying on position is a latent bug.
 */
export async function embedTexts(texts: string[], inputType: EmbeddingInputType): Promise<number[][]> {
  const cleaned = texts.map((text) => text.trim()).filter((text) => text.length > 0);
  if (cleaned.length === 0) return [];
  if (cleaned.length > 1000) throw new Error("The embedding API accepts at most 1000 inputs per request.");

  const payload = await callEmbeddingApi<EmbeddingApiResponse>("/embeddings", {
    input: cleaned,
    model: MEMORY_EMBEDDING_MODEL,
    input_type: inputType,
    output_dimension: MEMORY_VECTOR_DIMENSIONS
  });

  const ordered = [...(payload.data ?? [])].sort((left, right) => (left.index ?? 0) - (right.index ?? 0));
  const vectors = ordered.map((item) => item.embedding ?? []);

  if (vectors.length !== cleaned.length || vectors.some((vector) => vector.length !== MEMORY_VECTOR_DIMENSIONS)) {
    throw new Error(
      `Embedding API returned ${vectors.length} vectors of unexpected shape; expected ${cleaned.length} vectors of ${MEMORY_VECTOR_DIMENSIONS} dimensions.`
    );
  }

  return vectors;
}

export async function embedOne(text: string, inputType: EmbeddingInputType): Promise<number[]> {
  const [vector] = await embedTexts([text], inputType);
  if (!vector) throw new Error("Embedding API returned no vector for the supplied text.");
  return vector;
}

interface RerankApiResponse {
  data?: Array<{ index?: number; relevance_score?: number }>;
}

export interface RerankedItem<T> {
  item: T;
  relevanceScore: number;
}

/**
 * Rerank candidates from vector recall against the original spoken query.
 *
 * Vector similarity over a short utterance is noisy; a cross-encoder reorders the
 * candidate set with far better precision. This is the second stage of retrieval
 * and the reason only a handful of items reach the voice agent's context.
 */
export async function rerankItems<T>(
  query: string,
  items: T[],
  toText: (item: T) => string,
  topK: number
): Promise<Array<RerankedItem<T>>> {
  if (items.length === 0) return [];

  const documents = items.map((item) => toText(item).slice(0, 6000));
  const payload = await callEmbeddingApi<RerankApiResponse>("/rerank", {
    query: query.slice(0, 6000),
    documents,
    model: MEMORY_RERANK_MODEL,
    top_k: Math.min(topK, items.length),
    return_documents: false
  });

  return (payload.data ?? [])
    .filter((entry) => typeof entry.index === "number" && entry.index >= 0 && entry.index < items.length)
    .map((entry) => ({
      item: items[entry.index as number]!,
      relevanceScore: entry.relevance_score ?? 0
    }));
}
