/**
 * Embed any memory units that are missing vectors, and create units for threads
 * that predate the memory collection.
 *
 *   npm run memory:backfill
 *
 * Safe to re-run: matching is by `sourceKey`, so this upserts rather than appends.
 * Useful after adding an embedding API key, or after a period when the embedding
 * API was unreachable and units were written unembedded on purpose.
 */

import "dotenv/config";
import { closeDb } from "../server/db.js";
import { backfillMemory } from "../server/memory-store.js";
import { isSemanticMemoryConfigured, memoryMode } from "../server/embeddings.js";

async function main(): Promise<void> {
  if (memoryMode() === "managed") {
    console.log("MONGODB_MEMORY_MODE=managed: MongoDB maintains embeddings itself, so there is nothing to backfill.");
    return;
  }

  if (!isSemanticMemoryConfigured()) {
    throw new Error("MONGODB_EMBEDDING_API_KEY is not set, so no embeddings can be generated.");
  }

  const { unitsCreated, unitsEmbedded, unitsStillPending } = await backfillMemory();
  console.log(`Created ${unitsCreated} memory units for threads and resolutions that had none.`);
  console.log(`Embedded ${unitsEmbedded} previously unembedded units.`);

  if (unitsStillPending > 0) {
    console.warn(
      `\n${unitsStillPending} unit(s) still have no embedding and remain invisible to recall.\n` +
        "The embedding API rejected them — check that MONGODB_EMBEDDING_API_KEY is valid and not rate limited, then re-run."
    );
    process.exitCode = 1;
  }
}

main()
  .then(() => closeDb())
  .catch(async (error) => {
    console.error("Backfill failed:", error instanceof Error ? error.message : error);
    await closeDb();
    process.exitCode = 1;
  });
