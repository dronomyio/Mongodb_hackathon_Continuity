import type { ObjectId } from "mongodb";

export type Severity = "low" | "medium" | "high" | "critical";
export type ThreadStatus = "active" | "resolved";

export interface ProjectDocument {
  _id?: ObjectId;
  name: string;
  location: string;
  dateLabel: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ContinuityThreadDocument {
  _id?: ObjectId;
  projectId: ObjectId;
  title: string;
  detail: string;
  severity: Severity;
  /**
   * Computed Pattern: severity stored as an orderable integer so MongoDB can
   * return threads already in risk order. Sorting on `severity` itself is
   * lexical ("critical" < "high" < "low" < "medium"), which is not risk order.
   * See agent-skills/mongodb/mongodb-schema-design/references/pattern-computed.md
   */
  severityRank: number;
  owner?: string;
  dueAt?: Date;
  /**
   * The deadline as it was actually spoken, when it was stated relative to the
   * work rather than to a clock — "before the reverse close-up", "before the unit
   * moves back to the kitchen set".
   *
   * Crews overwhelmingly express deadlines this way, and the agent is forbidden
   * from inventing a clock time from a setup reference. Without this field that
   * information had nowhere to go and was simply lost. `dueAt` remains the
   * sortable value and may be absent while this is present.
   */
  dueContext?: string;
  status: ThreadStatus;
  createdAt: Date;
  updatedAt: Date;
  resolvedAt?: Date;
  resolutionNote?: string;
}

export const SEVERITY_RANK: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3
};

/**
 * A single retrievable unit of long-term memory.
 *
 * Threads, resolution notes, and transcript passages are deliberately stored in
 * one polymorphic collection rather than three: recall is a single
 * `$vectorSearch` over everything the project knows, and the `kind` discriminator
 * keeps the shapes distinguishable. See
 * agent-skills/mongodb/mongodb-schema-design/references/pattern-polymorphic.md
 */
export type MemoryKind = "thread" | "resolution" | "transcript";

export interface MemoryUnitDocument {
  _id?: ObjectId;
  projectId: ObjectId;
  kind: MemoryKind;
  /** Thread or conversation `_id` this unit was derived from. */
  sourceId?: ObjectId;
  /** Stable key so re-embedding a changed source replaces rather than duplicates. */
  sourceKey: string;
  /** The text that was embedded, and the text handed back to the voice agent. */
  text: string;
  embedding?: number[];
  embeddingModel?: string;
  severity?: Severity;
  owner?: string;
  status?: ThreadStatus;
  occurredAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemoryHit {
  id: string;
  kind: MemoryKind;
  text: string;
  severity?: Severity;
  owner?: string;
  status?: ThreadStatus;
  occurredAt: string;
  vectorScore?: number;
  relevanceScore?: number;
}

export interface ConversationDocument {
  _id?: ObjectId;
  projectId?: ObjectId;
  providerConversationId: string;
  agentId?: string;
  operatorName?: string;
  transcript: unknown[];
  summary?: string;
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectSummary {
  id: string;
  name: string;
  location: string;
  dateLabel: string;
  activeCount: number;
  criticalCount: number;
}

export interface ProjectMemoryStats {
  indexedUnits: number;
  pendingUnits: number;
  semanticMemoryEnabled: boolean;
}

export interface ThreadResponse {
  id: string;
  projectId: string;
  title: string;
  detail: string;
  severity: Severity;
  owner?: string;
  dueAt?: string;
  dueContext?: string;
  status: ThreadStatus;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string;
  resolutionNote?: string;
}
