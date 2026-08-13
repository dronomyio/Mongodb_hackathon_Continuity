import { Db, MongoClient, ObjectId } from "mongodb";
import type {
  ContinuityThreadDocument,
  ConversationDocument,
  MemoryUnitDocument,
  ProjectDocument,
  ThreadResponse
} from "./types.js";

let client: MongoClient | null = null;
let database: Db | null = null;

export async function getDb(): Promise<Db> {
  if (database) return database;

  const uri = process.env.MONGODB_URI;
  const dbName = process.env.MONGODB_DB_NAME || "continuity";

  if (!uri || uri.includes("<username>") || uri.includes("YOUR_")) {
    throw new Error("MONGODB_URI is not configured. Update .env with your MongoDB Atlas cluster string.");
  }

  client = new MongoClient(uri);
  await client.connect();
  database = client.db(dbName);

  await Promise.all([
    database.collection<ProjectDocument>("projects").createIndex({ updatedAt: -1 }),
    // ESR ordering: equality on projectId+status, then the sort keys in the exact
    // order the memory brief requests them, so MongoDB returns rows already
    // ordered by risk and no in-memory sort is needed.
    database
      .collection<ContinuityThreadDocument>("continuity_threads")
      .createIndex({ projectId: 1, status: 1, severityRank: 1, dueAt: 1, updatedAt: -1 }, { name: "thread_risk_order" }),
    database.collection<ConversationDocument>("conversations").createIndex({ providerConversationId: 1 }, { unique: true }),
    database.collection<ConversationDocument>("conversations").createIndex({ projectId: 1, createdAt: -1 }),
    // One memory unit per source: makes the embedding write path an idempotent
    // upsert instead of an append that would fill recall with near-duplicates.
    database
      .collection<MemoryUnitDocument>("memory_units")
      .createIndex({ projectId: 1, sourceKey: 1 }, { unique: true, name: "memory_source_key" }),
    database.collection<MemoryUnitDocument>("memory_units").createIndex({ projectId: 1, kind: 1, occurredAt: -1 })
  ]);

  await backfillSeverityRank(database);

  return database;
}

/**
 * Populate `severityRank` on threads written before the computed field existed.
 *
 * Without it, those documents sort ahead of everything else on a `severityRank: 1`
 * sort — missing fields order first — so an old low-severity thread would open the
 * agent's brief. The filter matches nothing after the first run, so this stays a
 * cheap no-op on every subsequent boot.
 */
async function backfillSeverityRank(database: Db): Promise<void> {
  const result = await database.collection<ContinuityThreadDocument>("continuity_threads").updateMany(
    { severityRank: { $exists: false } },
    [
      {
        $set: {
          severityRank: {
            $switch: {
              branches: [
                { case: { $eq: ["$severity", "critical"] }, then: 0 },
                { case: { $eq: ["$severity", "high"] }, then: 1 },
                { case: { $eq: ["$severity", "medium"] }, then: 2 }
              ],
              default: 3
            }
          }
        }
      }
    ]
  );

  if (result.modifiedCount > 0) {
    console.log(`Backfilled severityRank on ${result.modifiedCount} pre-existing threads.`);
  }
}

export async function closeDb(): Promise<void> {
  if (client) await client.close();
  client = null;
  database = null;
}

export function asObjectId(id: string): ObjectId {
  if (!ObjectId.isValid(id)) {
    throw new Error("Invalid MongoDB document id.");
  }
  return new ObjectId(id);
}

export function asThreadResponse(thread: ContinuityThreadDocument): ThreadResponse {
  if (!thread._id) throw new Error("Thread is missing an id.");
  return {
    id: thread._id.toHexString(),
    projectId: thread.projectId.toHexString(),
    title: thread.title,
    detail: thread.detail,
    severity: thread.severity,
    owner: thread.owner,
    dueAt: thread.dueAt?.toISOString(),
    dueContext: thread.dueContext,
    status: thread.status,
    createdAt: thread.createdAt.toISOString(),
    updatedAt: thread.updatedAt.toISOString(),
    resolvedAt: thread.resolvedAt?.toISOString(),
    resolutionNote: thread.resolutionNote
  };
}
