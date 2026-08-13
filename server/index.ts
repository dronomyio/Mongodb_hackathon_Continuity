import "dotenv/config";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express, { type Request, type Response } from "express";
import morgan from "morgan";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { asObjectId, asThreadResponse, getDb } from "./db.js";
import { buildMemoryBrief, listActiveThreads, serializableMemoryBrief } from "./memory.js";
import { seedDemoData } from "./seed.js";
import { isSemanticMemoryConfigured } from "./embeddings.js";
import {
  backfillMemory,
  getMemoryStats,
  recallMemory,
  rememberConversation,
  rememberResolution,
  rememberThread
} from "./memory-store.js";
import {
  allowedOrigins,
  issueSessionToken,
  operatorKeyRequired,
  requireOperatorKey,
  requireProjectSession
} from "./session-auth.js";
import {
  SEVERITY_RANK,
  type ContinuityThreadDocument,
  type ConversationDocument,
  type ProjectDocument,
  type ProjectSummary,
  type Severity
} from "./types.js";

const app = express();
const port = Number(process.env.PORT || 3000);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientBuild = path.resolve(__dirname, "../dist-client");

const severitySchema = z.enum(["low", "medium", "high", "critical"]);
const createThreadSchema = z.object({
  title: z.string().trim().min(3).max(150),
  detail: z.string().trim().min(3).max(1600),
  severity: severitySchema.default("medium"),
  owner: z.string().trim().max(100).optional().or(z.literal("")),
  dueAt: z.string().datetime().optional().or(z.literal("")),
  // A deadline stated relative to the work rather than to a clock.
  dueContext: z.string().trim().max(120).optional().or(z.literal(""))
});
const resolveThreadSchema = z.object({
  resolutionNote: z.string().trim().min(2).max(1200)
});
const sessionSchema = z.object({
  projectId: z.string().min(1),
  operatorName: z.string().trim().min(1).max(80)
});
const memorySearchSchema = z.object({
  query: z.string().trim().min(3).max(400),
  kinds: z.array(z.enum(["thread", "resolution", "transcript"])).optional(),
  limit: z.number().int().min(1).max(10).optional()
});

// Same-origin by default (the container serves the built client itself) plus the
// Vite dev server, rather than an unrestricted `cors()` in front of write routes.
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins().includes(origin)) return callback(null, true);
      return callback(new Error(`Origin ${origin} is not permitted.`));
    },
    credentials: false
  })
);
// Turn the CORS rejection into a clean 403 rather than letting it reach the default
// error handler, which answers 500 and prints a stack trace to the log for what is
// a routine, expected refusal.
app.use((error: unknown, _request: Request, response: Response, next: express.NextFunction) => {
  if (error instanceof Error && /is not permitted/.test(error.message)) {
    response.status(403).json({ error: "This origin is not permitted to call the Continuity API." });
    return;
  }
  next(error);
});

app.use(morgan("tiny"));

function getHeaderPart(header: string, name: string): string | undefined {
  const expression = new RegExp(`(?:^|[,;\\s])${name}=([^,;\\s]+)`);
  return header.match(expression)?.[1];
}

function verifyElevenLabsWebhook(rawBody: Buffer, signatureHeader: string | undefined): boolean {
  const secret = process.env.ELEVENLABS_WEBHOOK_SECRET;
  if (!secret || secret.startsWith("YOUR_")) return false;
  if (!signatureHeader) return false;

  const timestamp = getHeaderPart(signatureHeader, "t") ?? getHeaderPart(signatureHeader, "timestamp");
  const received = getHeaderPart(signatureHeader, "v0") ?? getHeaderPart(signatureHeader, "v1") ?? getHeaderPart(signatureHeader, "signature");
  if (!timestamp || !received) return false;

  // ElevenLabs' own SDK tolerates 30 minutes in the past, which accommodates its
  // delivery retries. The previous ±5 minute window silently rejected legitimate
  // retried deliveries as forgeries and lost the transcript with them. Future
  // timestamps get a small clock-skew allowance only.
  const nowSeconds = Math.floor(Date.now() / 1000);
  const ageSeconds = nowSeconds - Number(timestamp);
  if (Number.isNaN(ageSeconds) || ageSeconds > 30 * 60 || ageSeconds < -5 * 60) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody.toString("utf8")}`)
    .digest("hex");

  const expectedBuffer = Buffer.from(expected, "utf8");
  const receivedBuffer = Buffer.from(received, "utf8");
  return expectedBuffer.length === receivedBuffer.length && crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
}

app.post("/api/elevenlabs/webhook", express.raw({ type: "application/json" }), async (request: Request, response: Response) => {
  try {
    const rawBody = request.body as Buffer;
    if (!Buffer.isBuffer(rawBody) || !verifyElevenLabsWebhook(rawBody, request.header("elevenlabs-signature") ?? undefined)) {
      return response.status(401).json({ error: "Invalid ElevenLabs webhook signature." });
    }

    const event = JSON.parse(rawBody.toString("utf8")) as {
      type?: string;
      data?: {
        conversation_id?: string;
        agent_id?: string;
        user_id?: string;
        transcript?: unknown[];
        analysis?: { transcript_summary?: string };
        metadata?: Record<string, unknown>;
        conversation_initiation_client_data?: { dynamic_variables?: Record<string, unknown> };
      };
    };

    if (event.type !== "post_call_transcription" || !event.data?.conversation_id) {
      return response.status(200).json({ status: "ignored" });
    }

    const dynamicVariables = event.data.conversation_initiation_client_data?.dynamic_variables;
    const projectId = dynamicVariables?.project_id;
    // The operator's name arrives as a dynamic variable at session start. `user_id`
    // is an ElevenLabs identity field and is usually absent.
    const operatorName = typeof dynamicVariables?.operator_name === "string" ? dynamicVariables.operator_name : event.data.user_id;

    const db = await getDb();
    const now = new Date();
    const resolvedProjectId =
      typeof projectId === "string" && ObjectId.isValid(projectId) ? new ObjectId(projectId) : undefined;

    const transcript = event.data.transcript ?? [];
    const providerConversationId = event.data.conversation_id;

    /**
     * Built by omitting absent fields rather than assigning `undefined`.
     *
     * The driver serializes `undefined` as `null`, so a re-delivery that lacks
     * `conversation_initiation_client_data` would otherwise write `projectId: null`
     * over an already-resolved value and orphan the conversation from its project.
     */
    const update: Partial<ConversationDocument> = {
      providerConversationId,
      transcript,
      updatedAt: now
    };
    if (resolvedProjectId) update.projectId = resolvedProjectId;
    if (event.data.agent_id) update.agentId = event.data.agent_id;
    if (operatorName) update.operatorName = operatorName;
    if (event.data.analysis?.transcript_summary) update.summary = event.data.analysis.transcript_summary;
    if (event.data.metadata) update.metadata = event.data.metadata;

    // `createdAt` appears ONLY in $setOnInsert. Listing the same path in both $set
    // and $setOnInsert is rejected by MongoDB as ConflictingUpdateOperators (error
    // 40), which would fail every webhook delivery — and it would also mean a
    // retried delivery reset the original timestamp.
    const stored = await db.collection<ConversationDocument>("conversations").findOneAndUpdate(
      { providerConversationId },
      { $set: update, $setOnInsert: { createdAt: now } },
      { upsert: true, returnDocument: "after" }
    );

    // Chunk the transcript into long-term memory. This is what makes a past call
    // retrievable later; the raw transcript alone is never read again.
    let memoryUnits = 0;
    if (resolvedProjectId && stored?._id) {
      try {
        memoryUnits = await rememberConversation({
          projectId: resolvedProjectId,
          conversationId: stored._id,
          providerConversationId,
          transcript,
          summary: update.summary,
          occurredAt: stored.createdAt ?? now
        });
      } catch (error) {
        // Acknowledge the webhook regardless: the transcript is already persisted,
        // and a 500 here would make ElevenLabs retry a delivery that succeeded.
        console.warn("Transcript stored but not indexed into memory.", error instanceof Error ? error.message : error);
      }
    }

    return response.status(200).json({ status: "stored", memoryUnits });
  } catch (error) {
    console.error("ElevenLabs webhook error", error);
    return response.status(500).json({ error: "Unable to process webhook." });
  }
});

app.use(express.json({ limit: "1mb" }));

app.get("/api/health", async (_request, response) => {
  try {
    await getDb();
    return response.json({
      status: "ok",
      database: "connected",
      semanticMemory: isSemanticMemoryConfigured() ? "enabled" : "disabled"
    });
  } catch (error) {
    return response.status(503).json({
      status: "degraded",
      database: "not connected",
      detail: error instanceof Error ? error.message : "Database unavailable"
    });
  }
});

app.get("/api/projects", async (_request, response) => {
  try {
    const db = await getDb();
    const projects = await db.collection<ProjectDocument>("projects").find().sort({ updatedAt: -1 }).toArray();

    // One pipeline for every project's counts. The previous implementation ran a
    // separate aggregation per project inside Promise.all — N+1 round-trips to
    // Atlas for a single screen.
    const counts = await db
      .collection<ContinuityThreadDocument>("continuity_threads")
      .aggregate<{ _id: ObjectId; activeCount: number; criticalCount: number }>([
        { $match: { status: "active" } },
        {
          $group: {
            _id: "$projectId",
            activeCount: { $sum: 1 },
            criticalCount: { $sum: { $cond: [{ $eq: ["$severity", "critical"] }, 1, 0] } }
          }
        }
      ])
      .toArray();

    const countsByProject = new Map(counts.map((entry) => [entry._id.toHexString(), entry]));

    const summaries: ProjectSummary[] = projects.map((project) => {
      const id = project._id!.toHexString();
      const entry = countsByProject.get(id);
      return {
        id,
        name: project.name,
        location: project.location,
        dateLabel: project.dateLabel,
        activeCount: entry?.activeCount ?? 0,
        criticalCount: entry?.criticalCount ?? 0
      };
    });

    return response.json({ projects: summaries });
  } catch (error) {
    return response.status(500).json({ error: error instanceof Error ? error.message : "Unable to load projects." });
  }
});

app.get("/api/projects/:projectId/brief", async (request, response) => {
  try {
    const projectId = asObjectId(request.params.projectId);
    const db = await getDb();
    const project = await db.collection<ProjectDocument>("projects").findOne({ _id: projectId });
    if (!project) return response.status(404).json({ error: "Project not found." });

    const [threads, memoryBrief, conversations, memoryStats] = await Promise.all([
      listActiveThreads(projectId),
      buildMemoryBrief(projectId),
      db.collection<ConversationDocument>("conversations").find({ projectId }).sort({ createdAt: -1 }).limit(3).toArray(),
      getMemoryStats(projectId)
    ]);

    return response.json({
      project: {
        id: project._id!.toHexString(),
        name: project.name,
        location: project.location,
        dateLabel: project.dateLabel
      },
      memoryBrief: memoryBrief.text,
      recalledMemory: memoryBrief.recalled,
      memoryStats,
      threads: threads.map(asThreadResponse),
      recentConversations: conversations.map((conversation) => ({
        id: conversation.providerConversationId,
        summary: conversation.summary,
        createdAt: conversation.createdAt.toISOString()
      }))
    });
  } catch (error) {
    return response.status(400).json({ error: error instanceof Error ? error.message : "Unable to build project brief." });
  }
});

app.post("/api/projects/:projectId/threads", requireProjectSession, async (request, response) => {
  try {
    const parsed = createThreadSchema.parse(request.body);
    const projectId = asObjectId(request.params.projectId);
    const db = await getDb();
    const project = await db.collection<ProjectDocument>("projects").findOne({ _id: projectId });
    if (!project) return response.status(404).json({ error: "Project not found." });

    const now = new Date();
    const severity = parsed.severity as Severity;
    const thread: ContinuityThreadDocument = {
      projectId,
      title: parsed.title,
      detail: parsed.detail,
      severity,
      severityRank: SEVERITY_RANK[severity],
      owner: parsed.owner || undefined,
      dueAt: parsed.dueAt ? new Date(parsed.dueAt) : undefined,
      dueContext: parsed.dueContext || undefined,
      status: "active",
      createdAt: now,
      updatedAt: now
    };
    const result = await db.collection<ContinuityThreadDocument>("continuity_threads").insertOne(thread);
    thread._id = result.insertedId;
    await db.collection<ProjectDocument>("projects").updateOne({ _id: projectId }, { $set: { updatedAt: now } });

    // Index into long-term memory immediately, so a thread logged in this call is
    // semantically retrievable in the next one. Failures are logged, not raised:
    // the operational write already succeeded and the caller is mid-conversation.
    await rememberThread(thread).catch((error) =>
      console.warn("Thread stored but not indexed into memory.", error instanceof Error ? error.message : error)
    );

    return response.status(201).json({ thread: asThreadResponse(thread) });
  } catch (error) {
    return response.status(400).json({ error: error instanceof Error ? error.message : "Unable to create thread." });
  }
});

app.patch("/api/projects/:projectId/threads/:threadId/resolve", requireProjectSession, async (request, response) => {
  try {
    const { resolutionNote } = resolveThreadSchema.parse(request.body);
    const projectId = asObjectId(request.params.projectId);
    const threadId = asObjectId(request.params.threadId);
    const now = new Date();
    const db = await getDb();
    const result = await db.collection<ContinuityThreadDocument>("continuity_threads").findOneAndUpdate(
      { _id: threadId, projectId, status: "active" },
      { $set: { status: "resolved", resolutionNote, resolvedAt: now, updatedAt: now } },
      { returnDocument: "after" }
    );
    if (!result) return response.status(404).json({ error: "Active thread not found." });
    await db.collection<ProjectDocument>("projects").updateOne({ _id: projectId }, { $set: { updatedAt: now } });

    // Two memory writes: the thread unit's status changes to resolved, and the
    // resolution note becomes its own retrievable memory. The note is the part the
    // next shift actually needs — it records how the problem was handled.
    await Promise.all([
      rememberThread(result),
      rememberResolution(result)
    ]).catch((error) =>
      console.warn("Thread resolved but not indexed into memory.", error instanceof Error ? error.message : error)
    );

    return response.json({ thread: asThreadResponse(result) });
  } catch (error) {
    return response.status(400).json({ error: error instanceof Error ? error.message : "Unable to resolve thread." });
  }
});

/**
 * Mint a session token for the browser workspace without starting a voice call.
 *
 * The manual add/resolve controls in the UI use the same authorization path as the
 * agent's client tools, so there is exactly one way to write to project state.
 */
app.post("/api/projects/:projectId/session", requireOperatorKey, async (request, response) => {
  try {
    const projectId = asObjectId(request.params.projectId);
    const db = await getDb();
    const project = await db.collection<ProjectDocument>("projects").findOne({ _id: projectId });
    if (!project) return response.status(404).json({ error: "Project not found." });

    const session = issueSessionToken(projectId.toHexString());
    return response.json({ sessionToken: session.token, sessionExpiresAt: session.expiresAt });
  } catch (error) {
    return response.status(400).json({ error: error instanceof Error ? error.message : "Unable to create a session." });
  }
});

/**
 * Semantic recall over long-term memory. Backs the `recall_memory` voice tool.
 *
 * This is the endpoint that lets an operator ask "didn't we hit this last night?"
 * and get an answer out of resolved threads and previous call transcripts.
 */
app.post("/api/projects/:projectId/memory/search", requireProjectSession, async (request, response) => {
  try {
    if (!isSemanticMemoryConfigured()) {
      return response.status(503).json({
        error:
          "Semantic memory is not configured. Set MONGODB_EMBEDDING_API_KEY and run `npm run memory:index` to enable recall.",
        results: []
      });
    }

    const parsed = memorySearchSchema.parse(request.body);
    const projectId = asObjectId(request.params.projectId);
    const results = await recallMemory(projectId, parsed.query, {
      kinds: parsed.kinds,
      limit: parsed.limit ?? 4
    });

    return response.json({ query: parsed.query, results });
  } catch (error) {
    return response.status(400).json({ error: error instanceof Error ? error.message : "Unable to search memory." });
  }
});

app.post("/api/agent/session", requireOperatorKey, async (request, response) => {
  try {
    const { projectId: rawProjectId, operatorName } = sessionSchema.parse(request.body);
    const projectId = asObjectId(rawProjectId);
    const apiKey = process.env.ELEVENLABS_API_KEY;
    const agentId = process.env.ELEVENLABS_AGENT_ID;
    if (!apiKey || apiKey.startsWith("YOUR_") || !agentId || agentId.startsWith("YOUR_")) {
      return response.status(503).json({ error: "ElevenLabs is not configured. Set ELEVENLABS_API_KEY and ELEVENLABS_AGENT_ID in .env." });
    }

    const db = await getDb();
    const project = await db.collection<ProjectDocument>("projects").findOne({ _id: projectId });
    if (!project) return response.status(404).json({ error: "Project not found." });

    const brief = await buildMemoryBrief(projectId);
    const memoryBrief = serializableMemoryBrief(brief.text);
    const signedUrlResponse = await fetch(
      `https://api.elevenlabs.io/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(agentId)}`,
      { headers: { "xi-api-key": apiKey } }
    );
    if (!signedUrlResponse.ok) {
      const detail = await signedUrlResponse.text();
      console.error("ElevenLabs signed URL error", signedUrlResponse.status, detail);
      return response.status(502).json({ error: "ElevenLabs could not create a signed voice session." });
    }
    const signedUrlPayload = (await signedUrlResponse.json()) as { signed_url?: string };
    if (!signedUrlPayload.signed_url) return response.status(502).json({ error: "ElevenLabs did not return a signed URL." });

    // A session-scoped, short-lived token authorizes the client tools that this
    // conversation is about to invoke. It is bound to this one project.
    const session = issueSessionToken(projectId.toHexString());

    return response.json({
      signedUrl: signedUrlPayload.signed_url,
      sessionToken: session.token,
      sessionExpiresAt: session.expiresAt,
      recalledMemory: brief.recalled,
      dynamicVariables: {
        operator_name: operatorName,
        project_name: project.name,
        project_id: projectId.toHexString(),
        memory_brief: memoryBrief
      }
    });
  } catch (error) {
    return response.status(400).json({ error: error instanceof Error ? error.message : "Unable to begin voice session." });
  }
});

app.use(express.static(clientBuild));
app.get("*", (_request, response) => response.sendFile(path.join(clientBuild, "index.html")));

async function start(): Promise<void> {
  app.listen(port, () => console.log(`Continuity is listening on port ${port}.`));

  if (!operatorKeyRequired()) {
    console.warn(
      "OPERATOR_ACCESS_KEY is not set: any caller from a permitted origin can start a session and write project state. Set it before exposing this service publicly."
    );
  }
  console.log(`Semantic memory: ${isSemanticMemoryConfigured() ? "enabled" : "disabled (set MONGODB_EMBEDDING_API_KEY)"}.`);

  try {
    await seedDemoData();
    console.log("MongoDB connected and demo data checked.");

    if (process.env.MEMORY_BACKFILL_ON_START === "true" && isSemanticMemoryConfigured()) {
      const { unitsCreated, unitsEmbedded, unitsStillPending } = await backfillMemory();
      console.log(`Memory backfill: ${unitsCreated} units created, ${unitsEmbedded} embedded.`);
      if (unitsStillPending > 0) {
        console.warn(`${unitsStillPending} memory unit(s) are unembedded and invisible to recall.`);
      }
    }
  } catch (error) {
    console.warn("Server started without an available MongoDB connection.", error instanceof Error ? error.message : error);
  }
}

void start();
