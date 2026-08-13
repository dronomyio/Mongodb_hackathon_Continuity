import { getDb } from "./db.js";
import type { ContinuityThreadDocument, MemoryHit } from "./types.js";
import { ObjectId } from "mongodb";
import { recallMemory } from "./memory-store.js";
import { isSemanticMemoryConfigured } from "./embeddings.js";

function humanDueDate(dueAt?: Date): string {
  if (!dueAt) return "no due time";
  return dueAt.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}

/**
 * How a deadline is described to the agent.
 *
 * A spoken deadline is preferred over a timestamp, and preferred *first* when both
 * exist. Crews say "before the reverse close-up", not "6:47 PM" — and reading a
 * clock time back to someone who never said one invites them to trust a number the
 * agent inferred. The timestamp still sorts; this is what gets spoken.
 */
export function formatDue(thread: Pick<ContinuityThreadDocument, "dueAt" | "dueContext">): string {
  if (thread.dueContext && thread.dueAt) return `${thread.dueContext} (by ${humanDueDate(thread.dueAt)})`;
  if (thread.dueContext) return thread.dueContext;
  return humanDueDate(thread.dueAt);
}

/**
 * Active threads in risk order, sorted by the database.
 *
 * `severityRank` is a stored computed field, so this sort is served directly by
 * the `thread_risk_order` index. Sorting on `severity` would be lexical
 * ("critical" < "high" < "low" < "medium") and put low-severity items above
 * medium ones; sorting in JavaScript after fetching every row would work but
 * cannot use an index and grows with the collection.
 */
export async function listActiveThreads(projectId: ObjectId): Promise<ContinuityThreadDocument[]> {
  const db = await getDb();
  return db
    .collection<ContinuityThreadDocument>("continuity_threads")
    .find({ projectId, status: "active" })
    .sort({ severityRank: 1, dueAt: 1, updatedAt: -1 })
    .toArray();
}

/**
 * Build a short natural-language query that describes the current situation, for
 * use as the retrieval key against long-term memory.
 *
 * The agent has no spoken question yet at session start, so the open threads
 * themselves become the query: "what does this project already know about the
 * things that are currently going wrong?"
 */
function situationQuery(threads: ContinuityThreadDocument[]): string {
  return threads
    .slice(0, 4)
    .map((thread) => `${thread.title}. ${thread.detail}`)
    .join(" ");
}

function formatRecall(hits: MemoryHit[]): string {
  if (hits.length === 0) return "";
  const lines = hits.map((hit, index) => {
    const label = hit.kind === "resolution" ? "Previously resolved" : hit.kind === "transcript" ? "From an earlier call" : "Related record";
    return `${index + 1}. (${label}) ${hit.text.replace(/\s+/g, " ").trim()}`;
  });
  return ` Relevant prior context retrieved from long-term memory: ${lines.join(" ")}`;
}

export interface MemoryBrief {
  text: string;
  activeThreadCount: number;
  recalled: MemoryHit[];
}

/**
 * Assemble the brief handed to the voice agent at session start.
 *
 * Two sources, deliberately kept distinct:
 *   1. Operational state — the ordered open threads. Deterministic, always present.
 *   2. Long-term memory — semantically related resolutions and passages from past
 *      calls, retrieved by vector search and reranked. Best-effort.
 *
 * Active threads are excluded from the recall half so the agent is not handed the
 * same item twice under two different labels.
 */
export async function buildMemoryBrief(projectId: ObjectId): Promise<MemoryBrief> {
  const threads = await listActiveThreads(projectId);

  if (threads.length === 0) {
    return {
      text: "There are no unresolved continuity threads. Ask for the next handoff detail that needs to be captured.",
      activeThreadCount: 0,
      recalled: []
    };
  }

  const bulletLines = threads.slice(0, 6).map((thread, index) => {
    const owner = thread.owner ? ` Owner: ${thread.owner}.` : "";
    return `${index + 1}. [${thread.severity.toUpperCase()}] ${thread.title}: ${thread.detail}.${owner} Due: ${formatDue(thread)}.`;
  });

  const overflow = threads.length > 6 ? ` There are also ${threads.length - 6} lower-priority active items.` : "";

  let recalled: MemoryHit[] = [];
  if (isSemanticMemoryConfigured()) {
    try {
      recalled = await recallMemory(projectId, situationQuery(threads), {
        kinds: ["resolution", "transcript"],
        excludeSourceIds: threads.map((thread) => thread._id!).filter(Boolean),
        limit: 3
      });
    } catch (error) {
      // A voice session must still start if semantic recall is unavailable.
      console.warn("Semantic recall unavailable for the memory brief.", error instanceof Error ? error.message : error);
    }
  }

  const text = `Active operational memory, ordered by risk: ${bulletLines.join(" ")}${overflow}${formatRecall(
    recalled
  )} Begin with critical items, then confirm whether any record has changed.`;

  return { text, activeThreadCount: threads.length, recalled };
}

export function serializableMemoryBrief(memoryBrief: string): string {
  // Keep dynamic variable payloads bounded for low-latency conversational initiation.
  return memoryBrief.slice(0, 3500);
}
