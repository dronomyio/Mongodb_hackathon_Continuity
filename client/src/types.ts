export type Severity = "low" | "medium" | "high" | "critical";

export interface ProjectSummary {
  id: string;
  name: string;
  location: string;
  dateLabel: string;
  activeCount: number;
  criticalCount: number;
}

export interface ProjectDetail {
  id: string;
  name: string;
  location: string;
  dateLabel: string;
}

export interface Thread {
  id: string;
  projectId: string;
  title: string;
  detail: string;
  severity: Severity;
  owner?: string;
  dueAt?: string;
  /** A deadline as spoken, when it was relative to the work rather than a clock. */
  dueContext?: string;
  status: "active" | "resolved";
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string;
  resolutionNote?: string;
}

export type MemoryKind = "thread" | "resolution" | "transcript";

export interface MemoryHit {
  id: string;
  kind: MemoryKind;
  text: string;
  severity?: Severity;
  owner?: string;
  status?: "active" | "resolved";
  occurredAt: string;
  vectorScore?: number;
  relevanceScore?: number;
}

export interface ProjectMemoryStats {
  indexedUnits: number;
  pendingUnits: number;
  semanticMemoryEnabled: boolean;
}

export interface ProjectBriefResponse {
  project: ProjectDetail;
  memoryBrief: string;
  /** Semantically recalled prior context blended into the brief at session start. */
  recalledMemory: MemoryHit[];
  memoryStats: ProjectMemoryStats;
  threads: Thread[];
  recentConversations: Array<{
    id: string;
    summary?: string;
    createdAt: string;
  }>;
}

export interface VoiceSessionResponse {
  signedUrl: string;
  sessionToken: string;
  sessionExpiresAt: string;
  recalledMemory: MemoryHit[];
  dynamicVariables: Record<string, string>;
}
