/**
 * Create the MongoDB Vector Search index that backs Continuity's long-term memory,
 * then backfill embeddings for anything already in the database.
 *
 *   npm run memory:index                 # explicit embeddings via the Atlas API (default)
 *   npm run memory:index -- --mode=managed   # in-database automated embedding (Preview)
 *   npm run memory:index -- --drop       # recreate the index from scratch
 *
 * Two modes exist for a deliberate reason.
 *
 * `api` (default) embeds text through the Atlas Embedding and Reranking API and
 * stores the vector on the document. It works on any Atlas tier, including free
 * ones, and is what a judge cloning this repository will be able to run.
 *
 * `managed` uses `type: "autoEmbed"`, where MongoDB generates and maintains the
 * embeddings itself and `$vectorSearch` accepts raw text. It is the more elegant
 * design and removes the embedding pipeline entirely — but it is a Preview feature
 * whose documentation says not to use it in production, it requires M10+ with
 * storage auto-scaling enabled on Atlas (or self-managed MongoDB 8.2+ Community
 * with Voyage keys configured on mongot), and it bills per token.
 *
 * References:
 *   https://www.mongodb.com/docs/vector-search/index/vector-search-type/
 *   https://www.mongodb.com/docs/vector-search/crud-embeddings/automated-embedding/
 */

import "dotenv/config";
import { closeDb, getDb } from "../server/db.js";
import { MEMORY_COLLECTION, MEMORY_VECTOR_INDEX, backfillMemory } from "../server/memory-store.js";
import {
  MEMORY_EMBEDDING_MODEL,
  MEMORY_VECTOR_DIMENSIONS,
  isSemanticMemoryConfigured
} from "../server/embeddings.js";

type Mode = "api" | "managed";

const args = process.argv.slice(2);
const mode: Mode = args.some((arg) => arg === "--mode=managed") ? "managed" : "api";
const shouldDrop = args.includes("--drop");

/**
 * Explicit-embedding index: a `vector` field we populate ourselves.
 *
 * `projectId`, `kind`, and `status` are declared as `filter` fields so recall can
 * pre-filter before similarity is computed. That is both faster than a `$match`
 * afterwards and the mechanism that keeps one project's memory out of another's.
 */
const apiIndexDefinition = {
  fields: [
    {
      type: "vector",
      path: "embedding",
      numDimensions: MEMORY_VECTOR_DIMENSIONS,
      similarity: "cosine",
      quantization: "scalar"
    },
    { type: "filter", path: "projectId" },
    { type: "filter", path: "kind" },
    { type: "filter", path: "status" }
  ]
};

/**
 * Automated-embedding index. Note `quantization` here uses the autoEmbed enum
 * ("float" | "scalar" | "binary" | "binaryNoRescore") — "none" is not valid for
 * this field type, unlike the classic `vector` type.
 */
const managedIndexDefinition = {
  fields: [
    {
      type: "autoEmbed",
      modality: "text",
      path: "text",
      model: MEMORY_EMBEDDING_MODEL.startsWith("voyage-4") ? MEMORY_EMBEDDING_MODEL : "voyage-4",
      numDimensions: MEMORY_VECTOR_DIMENSIONS,
      quantization: "scalar",
      similarity: "cosine"
    },
    { type: "filter", path: "projectId" },
    { type: "filter", path: "kind" },
    { type: "filter", path: "status" }
  ]
};

/**
 * Poll until the index can serve queries.
 *
 * Gate on `queryable`, not `status`: `queryable` can be true while `status` is
 * still BUILDING, because an existing index keeps serving while a new definition
 * is staged.
 */
async function waitUntilQueryable(collectionName: string, indexName: string, timeoutMs = 300_000): Promise<void> {
  const db = await getDb();
  const collection = db.collection(collectionName);
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const [index] = (await collection.listSearchIndexes(indexName).toArray()) as Array<{
      queryable?: boolean;
      status?: string;
      statusDetail?: unknown;
    }>;

    if (index?.queryable) {
      console.log(`Index "${indexName}" is queryable (status: ${index.status}).`);
      return;
    }
    if (index?.status === "FAILED") {
      throw new Error(`Index "${indexName}" failed to build: ${JSON.stringify(index.statusDetail)}`);
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for "${indexName}" (status: ${index?.status ?? "DOES_NOT_EXIST"}).`);
    }

    console.log(`  waiting… status: ${index?.status ?? "PENDING"}`);
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
}

async function waitUntilAbsent(collectionName: string, indexName: string, timeoutMs = 120_000): Promise<void> {
  const db = await getDb();
  const collection = db.collection(collectionName);
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const indexes = (await collection.listSearchIndexes().toArray()) as Array<{ name?: string }>;
    if (!indexes.some((index) => index.name === indexName)) return;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for "${indexName}" to finish deleting. Re-run this command to create it.`);
    }
    console.log("  waiting for the previous index to finish deleting…");
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

async function main(): Promise<void> {
  const db = await getDb();
  const collection = db.collection(MEMORY_COLLECTION);

  // The collection must exist before a search index can be created on it.
  const collections = await db.listCollections({ name: MEMORY_COLLECTION }).toArray();
  if (collections.length === 0) {
    await db.createCollection(MEMORY_COLLECTION);
    console.log(`Created collection "${MEMORY_COLLECTION}".`);
  }

  const existing = (await collection.listSearchIndexes().toArray()) as Array<{ name?: string }>;
  const alreadyExists = existing.some((index) => index.name === MEMORY_VECTOR_INDEX);

  if (alreadyExists && shouldDrop) {
    await collection.dropSearchIndex(MEMORY_VECTOR_INDEX);
    console.log(`Dropped existing index "${MEMORY_VECTOR_INDEX}".`);
    // Deletion is asynchronous and routinely outlasts a fixed sleep. Creating while
    // the old name still exists fails — and by then the index is already gone, so
    // the collection would be left with no vector index at all and recall would
    // silently return nothing. Wait until the name is genuinely absent.
    await waitUntilAbsent(MEMORY_COLLECTION, MEMORY_VECTOR_INDEX);
  }

  const definition = mode === "managed" ? managedIndexDefinition : apiIndexDefinition;

  if (alreadyExists && !shouldDrop) {
    await collection.updateSearchIndex(MEMORY_VECTOR_INDEX, definition);
    console.log(`Updated index "${MEMORY_VECTOR_INDEX}" (${mode} mode).`);
  } else {
    await collection.createSearchIndex({
      name: MEMORY_VECTOR_INDEX,
      type: "vectorSearch",
      definition
    });
    console.log(`Created index "${MEMORY_VECTOR_INDEX}" (${mode} mode).`);
  }

  await waitUntilQueryable(MEMORY_COLLECTION, MEMORY_VECTOR_INDEX);

  if (mode === "managed") {
    console.log(
      "\nAutomated embedding is enabled. MongoDB generates vectors asynchronously,\n" +
        "so early queries may cover only part of the collection.\n" +
        "Set MONGODB_MEMORY_MODE=managed so the application queries with query.text."
    );
  } else if (!isSemanticMemoryConfigured()) {
    console.warn(
      "\nMONGODB_EMBEDDING_API_KEY is not set, so no embeddings can be generated yet.\n" +
        "The index exists and the application will run, but recall returns nothing until a key is configured.\n" +
        "Re-run this command after setting the key to backfill."
    );
  } else {
    console.log("\nBackfilling embeddings for existing threads and memory units…");
    const { unitsCreated, unitsEmbedded, unitsStillPending } = await backfillMemory(db);
    console.log(`Created ${unitsCreated} memory units and embedded ${unitsEmbedded} pending units.`);
    if (unitsStillPending > 0) {
      console.warn(
        `${unitsStillPending} unit(s) are still unembedded and invisible to recall. Check the embedding API key, then run \`npm run memory:backfill\`.`
      );
    }
  }
}

main()
  .then(() => closeDb())
  .catch(async (error) => {
    console.error("\nVector index setup failed:", error instanceof Error ? error.message : error);
    if (error instanceof Error && /only supported with Atlas/i.test(error.message)) {
      console.error(
        "\nSearch index commands require a deployment running mongot: MongoDB Atlas,\n" +
          "or a local Atlas deployment created with `atlas deployments setup`.\n" +
          "A plain local mongod cannot create vector search indexes."
      );
    }
    await closeDb();
    process.exitCode = 1;
  });
