import { buildRequestInit } from "./request-init";
import type { MemoryHit, ProjectBriefResponse, ProjectSummary, Thread, VoiceSessionResponse } from "./types";

/**
 * The session token authorizes every state-changing call, including the ones the
 * voice agent's client tools make. It is minted per project and expires, so it is
 * held in memory rather than persisted.
 */
let sessionToken: string | undefined;
let sessionProjectId: string | undefined;

/** Optional shared operator key, required only when the server has one configured. */
let operatorKey: string | undefined;

export function setOperatorKey(key: string): void {
  operatorKey = key.trim() || undefined;
}

function authHeaders(): Record<string, string> {
  return sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {};
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, buildRequestInit(options));
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status}).`);
  return body;
}

/**
 * Obtain a session token for a project, reusing the current one when it already
 * matches. Called on project load so the manual controls work, and refreshed
 * automatically when a write is rejected as unauthorized.
 */
export async function ensureSession(projectId: string, force = false): Promise<void> {
  if (!force && sessionToken && sessionProjectId === projectId) return;

  const response = await request<{ sessionToken: string }>(`/api/projects/${projectId}/session`, {
    method: "POST",
    headers: operatorKey ? { "x-operator-key": operatorKey } : {}
  });
  sessionToken = response.sessionToken;
  sessionProjectId = projectId;
}

/** Retry once with a fresh token: tokens expire mid-shift and a voice call must not break. */
async function withSession<T>(projectId: string, run: () => Promise<T>): Promise<T> {
  await ensureSession(projectId);
  try {
    return await run();
  } catch (error) {
    if (error instanceof Error && /session token|401/i.test(error.message)) {
      await ensureSession(projectId, true);
      return run();
    }
    throw error;
  }
}

export async function loadProjects(): Promise<ProjectSummary[]> {
  const response = await request<{ projects: ProjectSummary[] }>("/api/projects");
  return response.projects;
}

export function loadBrief(projectId: string): Promise<ProjectBriefResponse> {
  return request<ProjectBriefResponse>(`/api/projects/${projectId}/brief`);
}

export function createThread(
  projectId: string,
  input: { title: string; detail: string; severity: string; owner?: string; dueAt?: string; dueContext?: string }
): Promise<Thread> {
  return withSession(projectId, async () => {
    const response = await request<{ thread: Thread }>(`/api/projects/${projectId}/threads`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(input)
    });
    return response.thread;
  });
}

export function resolveThread(projectId: string, threadId: string, resolutionNote: string): Promise<Thread> {
  return withSession(projectId, async () => {
    const response = await request<{ thread: Thread }>(`/api/projects/${projectId}/threads/${threadId}/resolve`, {
      method: "PATCH",
      headers: authHeaders(),
      body: JSON.stringify({ resolutionNote })
    });
    return response.thread;
  });
}

/** Semantic recall over long-term memory. Backs the agent's `recall_memory` tool. */
export function searchMemory(projectId: string, query: string, limit = 4): Promise<{ results: MemoryHit[] }> {
  return withSession(projectId, () =>
    request<{ results: MemoryHit[] }>(`/api/projects/${projectId}/memory/search`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ query, limit })
    })
  );
}

export async function createVoiceSession(projectId: string, operatorName: string): Promise<VoiceSessionResponse> {
  const response = await request<VoiceSessionResponse>("/api/agent/session", {
    method: "POST",
    headers: operatorKey ? { "x-operator-key": operatorKey } : {},
    body: JSON.stringify({ projectId, operatorName })
  });

  // Adopt the token issued alongside the signed URL so the agent's tools are
  // authorized for exactly this conversation's project.
  sessionToken = response.sessionToken;
  sessionProjectId = projectId;
  return response;
}
