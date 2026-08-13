import { useCallback, useEffect, useMemo, useState } from "react";
import { useConversation } from "@elevenlabs/react";
import {
  createThread,
  createVoiceSession,
  ensureSession,
  loadBrief,
  loadProjects,
  resolveThread,
  searchMemory,
  setOperatorKey
} from "./api";
import type { MemoryHit, ProjectBriefResponse, ProjectSummary, Severity, Thread } from "./types";

const severityOrder: Severity[] = ["critical", "high", "medium", "low"];

function formatDueAt(value?: string): string {
  if (!value) return "No time set";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(value));
}

function VoiceConsole({
  project,
  operatorName,
  refresh,
  reportError,
  onRecall
}: {
  project: ProjectBriefResponse;
  operatorName: string;
  refresh: () => Promise<void>;
  reportError: (message: string) => void;
  onRecall: (query: string, hits: MemoryHit[]) => void;
}) {
  const [isStarting, setIsStarting] = useState(false);
  const [lastAction, setLastAction] = useState("Standing by");

  const clientTools = useMemo(
    () => ({
      get_project_brief: async () => {
        const latest = await loadBrief(project.project.id);
        setLastAction("Retrieved the current priority brief");
        return JSON.stringify({
          memoryBrief: latest.memoryBrief,
          activeThreads: latest.threads.map((thread) => ({
            threadId: thread.id,
            title: thread.title,
            severity: thread.severity,
            owner: thread.owner || "Unassigned",
            dueAt: thread.dueAt || null,
            dueContext: thread.dueContext || null,
            detail: thread.detail
          }))
        });
      },
      /**
       * Semantic recall over long-term memory: resolved threads, resolution notes,
       * and passages from previous calls. This is the tool that lets the agent
       * answer "didn't we hit this last night?" instead of only reporting what is
       * currently open.
       */
      recall_memory: async (parameters: { query: string }) => {
        const { results } = await searchMemory(project.project.id, parameters.query);
        onRecall(parameters.query, results);
        setLastAction(
          results.length > 0
            ? `Recalled ${results.length} prior record${results.length === 1 ? "" : "s"} for “${parameters.query}”`
            : `No prior record found for “${parameters.query}”`
        );
        return JSON.stringify({
          query: parameters.query,
          found: results.length,
          memories: results.map((hit) => ({
            kind: hit.kind,
            occurredAt: hit.occurredAt,
            owner: hit.owner || null,
            severity: hit.severity || null,
            text: hit.text
          }))
        });
      },
      create_thread: async (parameters: {
        title: string;
        detail: string;
        severity: Severity;
        owner?: string;
        dueAt?: string;
        dueContext?: string;
      }) => {
        const thread = await createThread(project.project.id, parameters);
        await refresh();
        setLastAction(`Recorded: ${thread.title}`);
        return JSON.stringify({ success: true, threadId: thread.id, message: `Recorded ${thread.title} as ${thread.severity}.` });
      },
      resolve_thread: async (parameters: { threadId: string; resolutionNote: string }) => {
        const thread = await resolveThread(project.project.id, parameters.threadId, parameters.resolutionNote);
        await refresh();
        setLastAction(`Resolved: ${thread.title}`);
        return JSON.stringify({ success: true, message: `Resolved ${thread.title}.` });
      }
    }),
    [project.project.id, refresh, onRecall]
  );

  const conversation = useConversation({
    clientTools,
    onConnect: () => setLastAction("Voice session connected"),
    onDisconnect: () => setLastAction("Voice session ended — state remains saved"),
    onError: (error) => reportError(typeof error === "string" ? error : "The voice session encountered an error.")
  });

  const startOrEndConversation = useCallback(async () => {
    if (conversation.status === "connected") {
      await conversation.endSession();
      return;
    }

    try {
      setIsStarting(true);
      setLastAction("Requesting microphone access");
      await navigator.mediaDevices.getUserMedia({ audio: true });
      const session = await createVoiceSession(project.project.id, operatorName);
      setLastAction("Connecting to Continuity");
      await conversation.startSession({
        signedUrl: session.signedUrl,
        dynamicVariables: session.dynamicVariables
      } as never);
    } catch (error) {
      reportError(error instanceof Error ? error.message : "Unable to begin a voice session.");
      setLastAction("Unable to connect");
    } finally {
      setIsStarting(false);
    }
  }, [conversation, operatorName, project.project.id, reportError]);

  const connected = conversation.status === "connected";
  const speaking = conversation.status === "connected" && conversation.isSpeaking;

  return (
    <section className={`voice-console ${connected ? "is-connected" : ""}`} aria-label="Voice agent controls">
      <div className="voice-console__halo" aria-hidden="true" />
      <div className="voice-console__topline">
        <span className="eyebrow">Live ElevenLabs agent</span>
        <span className={`connection-state ${connected ? "connection-state--live" : ""}`}>
          <i /> {connected ? (speaking ? "Speaking" : "Listening") : "Ready"}
        </span>
      </div>
      <div className="voice-console__center">
        <button
          className={`voice-orb ${connected ? "voice-orb--live" : ""}`}
          onClick={() => void startOrEndConversation()}
          disabled={isStarting}
          aria-label={connected ? "End Continuity voice session" : "Start Continuity voice session"}
        >
          <span className="voice-orb__waves" aria-hidden="true"><b /><b /><b /><b /><b /></span>
          <span>{isStarting ? "…" : connected ? "End" : "Talk"}</span>
        </button>
        <div>
          <h2>{connected ? "Continuity is in session" : "Pick up where the team left off"}</h2>
          <p>{connected ? "The agent can read, record, and resolve the live project state as you speak." : "Start a secure voice session. Critical handoff items are loaded before the first word."}</p>
        </div>
      </div>
      <div className="voice-console__footer">
        <span className="pulse-dot" /> <span>{lastAction}</span>
        <span className="secure-note">Signed session · Key stays on server</span>
      </div>
    </section>
  );
}

function ThreadCard({ thread, onResolve }: { thread: Thread; onResolve: (thread: Thread) => Promise<void> }) {
  return (
    <article className={`thread-card thread-card--${thread.severity}`}>
      <div className="thread-card__header">
        <span className="severity-tag">{thread.severity}</span>
        <span className="thread-time">{thread.dueContext || formatDueAt(thread.dueAt)}</span>
      </div>
      <h3>{thread.title}</h3>
      <p>{thread.detail}</p>
      <div className="thread-card__footer">
        <span>{thread.owner || "Unassigned"}</span>
        <button onClick={() => void onResolve(thread)}>Resolve</button>
      </div>
    </article>
  );
}

function AppWorkspace() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [brief, setBrief] = useState<ProjectBriefResponse | null>(null);
  const [operatorName, setOperatorName] = useState("Alex");
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [draft, setDraft] = useState({ title: "", detail: "", severity: "medium", owner: "" });
  const [accessKey, setAccessKey] = useState("");
  const [recall, setRecall] = useState<{ query: string; hits: MemoryHit[] } | null>(null);

  const handleRecall = useCallback((query: string, hits: MemoryHit[]) => setRecall({ query, hits }), []);

  const refreshProjects = useCallback(async () => {
    const nextProjects = await loadProjects();
    setProjects(nextProjects);
    if (!selectedProjectId && nextProjects[0]) setSelectedProjectId(nextProjects[0].id);
  }, [selectedProjectId]);

  const refreshBrief = useCallback(async () => {
    if (!selectedProjectId) return;
    setBrief(await loadBrief(selectedProjectId));
    await refreshProjects();
  }, [refreshProjects, selectedProjectId]);

  useEffect(() => {
    void (async () => {
      try {
        setIsLoading(true);
        await refreshProjects();
      } catch (loadError) {
        setError(loadError instanceof Error ? loadError.message : "Unable to reach the project API.");
      } finally {
        setIsLoading(false);
      }
    })();
  }, [refreshProjects]);

  useEffect(() => {
    if (!selectedProjectId) return;
    setRecall(null);
    void (async () => {
      try {
        await refreshBrief();
        // Authorize the manual controls up front, through the same path the agent's
        // client tools use, so there is one way to write project state.
        await ensureSession(selectedProjectId, true);
      } catch (loadError) {
        setError(loadError instanceof Error ? loadError.message : "Unable to load project memory.");
      }
    })();
  }, [refreshBrief, selectedProjectId]);

  const resolve = useCallback(async (thread: Thread) => {
    const resolutionNote = window.prompt(`Resolution note for “${thread.title}”`, "Confirmed complete during handoff.");
    if (!resolutionNote) return;
    try {
      await resolveThread(thread.projectId, thread.id, resolutionNote);
      await refreshBrief();
    } catch (resolveError) {
      setError(resolveError instanceof Error ? resolveError.message : "Unable to resolve this thread.");
    }
  }, [refreshBrief]);

  const addThread = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedProjectId) return;
    try {
      await createThread(selectedProjectId, draft);
      setDraft({ title: "", detail: "", severity: "medium", owner: "" });
      setIsAdding(false);
      await refreshBrief();
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Unable to add thread.");
    }
  };

  const groupBySeverity = severityOrder.map((severity) => ({
    severity,
    threads: brief?.threads.filter((thread) => thread.severity === severity) ?? []
  }));

  return (
    <main className="app-shell">
      <aside className="rail">
        <div className="brand"><span className="brand-mark">C</span><span>continuity</span></div>
        <nav>
          <a className="active" href="#workspace">Voice workspace</a>
          <a href="#memory">Persistent memory</a>
          <a href="#setup">Agent setup</a>
        </nav>
        <div className="rail__bottom">
          <label htmlFor="operator">Operator</label>
          <input id="operator" value={operatorName} onChange={(event) => setOperatorName(event.target.value)} maxLength={80} />
          <label htmlFor="access-key">Access key</label>
          <input
            id="access-key"
            type="password"
            placeholder="Only if the server requires one"
            value={accessKey}
            onChange={(event) => {
              setAccessKey(event.target.value);
              setOperatorKey(event.target.value);
            }}
          />
          <p>MongoDB-backed context that changes the next conversation.</p>
        </div>
      </aside>

      <div className="workspace" id="workspace">
        <header className="topbar">
          <div>
            <span className="eyebrow">Production handoff</span>
            <h1>{brief?.project.name || "Loading your workspace"}</h1>
          </div>
          <div className="project-switcher">
            <span>Project</span>
            <select value={selectedProjectId} onChange={(event) => setSelectedProjectId(event.target.value)}>
              {projects.map((project) => <option value={project.id} key={project.id}>{project.name}</option>)}
            </select>
          </div>
        </header>

        {error && <div className="error-banner" role="alert"><span>{error}</span><button onClick={() => setError("")}>Dismiss</button></div>}

        {isLoading || !brief ? (
          <section className="loading-card"><div className="loader" /> Connecting to project memory…</section>
        ) : (
          <>
            <section className="project-meta">
              <span>{brief.project.location}</span><i /> <span>{brief.project.dateLabel}</span>
              <span className="memory-status"><b>{brief.threads.length}</b> active threads</span>
              <span className="memory-status">
                <b>{brief.memoryStats.indexedUnits}</b> memories indexed
                {!brief.memoryStats.semanticMemoryEnabled && " · recall disabled"}
                {brief.memoryStats.pendingUnits > 0 && ` · ${brief.memoryStats.pendingUnits} pending`}
              </span>
            </section>

            <VoiceConsole
              project={brief}
              operatorName={operatorName || "Operator"}
              refresh={refreshBrief}
              reportError={setError}
              onRecall={handleRecall}
            />

            <section className="memory-intelligence">
              <div className="memory-intelligence__title"><span className="eyebrow">What the agent knows right now</span><span className="db-badge">MongoDB live state</span></div>
              <p>{brief.memoryBrief}</p>
            </section>

            {/* Long-term recall, shown as it happens: this is the evidence that the
                agent is reading from memory rather than only from current state. */}
            {(recall || brief.recalledMemory.length > 0) && (
              <section className="memory-intelligence">
                <div className="memory-intelligence__title">
                  <span className="eyebrow">
                    {recall ? `Recalled for “${recall.query}”` : "Prior context loaded at session start"}
                  </span>
                  <span className="db-badge">Vector Search + rerank</span>
                </div>
                {(recall ? recall.hits : brief.recalledMemory).map((hit) => (
                  <p key={hit.id}>
                    <strong>
                      {hit.kind === "resolution"
                        ? "Previously resolved"
                        : hit.kind === "transcript"
                          ? "From an earlier call"
                          : "Related record"}
                      {hit.owner ? ` · ${hit.owner}` : ""}
                      {typeof hit.relevanceScore === "number" ? ` · ${hit.relevanceScore.toFixed(2)}` : ""}
                    </strong>{" "}
                    {hit.text}
                  </p>
                ))}
                {recall && recall.hits.length === 0 && <p>Long-term memory has no record matching that question.</p>}
              </section>
            )}

            <section className="memory-section" id="memory">
              <div className="section-heading">
                <div><span className="eyebrow">Active continuity threads</span><h2>State that directs the next conversation</h2></div>
                <button className="secondary-button" onClick={() => setIsAdding((value) => !value)}>{isAdding ? "Close" : "Add thread"}</button>
              </div>

              {isAdding && <form className="new-thread-form" onSubmit={(event) => void addThread(event)}>
                <input required placeholder="Thread title" value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
                <input required placeholder="What must be remembered?" value={draft.detail} onChange={(event) => setDraft({ ...draft, detail: event.target.value })} />
                <select value={draft.severity} onChange={(event) => setDraft({ ...draft, severity: event.target.value })}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option></select>
                <input placeholder="Owner (optional)" value={draft.owner} onChange={(event) => setDraft({ ...draft, owner: event.target.value })} />
                <button className="primary-button" type="submit">Save</button>
              </form>}

              <div className="thread-grid">
                {groupBySeverity.map(({ severity, threads }) => threads.map((thread) => <ThreadCard thread={thread} onResolve={resolve} key={thread.id} />))}
                {brief.threads.length === 0 && <div className="empty-state">No unresolved threads. Start a voice session to capture the next handoff.</div>}
              </div>
            </section>

            <section className="setup-callout" id="setup">
              <div><span className="eyebrow">ElevenLabs agent configuration</span><h2>Provision the agent from code.</h2><p>Run <code>npm run agent:provision</code> to create the voice agent, its four client tools, signed-URL authentication, and the post-call webhook from <code>scripts/agent-config.ts</code>. Add <code>--design-voice</code> to generate a purpose-built Continuity voice, or set <code>ELEVENLABS_VOICE_ID</code> to use a voice you own.</p></div>
              <a href="https://elevenlabs.io/docs/eleven-creative/voices/voice-cloning" target="_blank" rel="noreferrer">Voice cloning guide <span>↗</span></a>
            </section>
          </>
        )}
      </div>
    </main>
  );
}

export default function App() {
  return <AppWorkspace />;
}
