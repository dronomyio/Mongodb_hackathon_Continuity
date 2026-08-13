/**
 * Provision Continuity's ElevenLabs agent from code.
 *
 *   npm run agent:provision                      # create or update the agent and its tools
 *   npm run agent:provision -- --dry-run         # print the plan; no writes are sent
 *   npm run agent:provision -- --design-voice    # generate a custom voice with Voice Design v3
 *   npm run agent:provision -- --webhook-url=https://example.com/api/elevenlabs/webhook
 *
 * Why this exists: the first revision configured the agent by hand in the
 * dashboard through a six-step checklist. That is unverifiable (nobody can confirm
 * the live agent matches the documented prompt), unrepeatable (a teammate cannot
 * recreate it), and unrecoverable (a mid-demo mistake cannot be rolled back).
 *
 * Idempotent: tools and the agent are matched by name, so re-running updates in
 * place rather than creating duplicates.
 *
 * One non-obvious constraint drives the structure. Client tools may NOT be declared
 * inline on the agent any more — `conversation_config.agent.prompt.tools` has been
 * server-rejected since 23 July 2025 — so tools are created via /v1/convai/tools
 * and attached by `tool_ids`. The trap is that the official SDK's schema still
 * accepts the inline field, so local validation passes and only the API call fails.
 *
 * References:
 *   https://elevenlabs.io/docs/api-reference/agents/create
 *   https://elevenlabs.io/docs/api-reference/tools/create
 *   https://elevenlabs.io/docs/eleven-agents/customization/tools/agent-tools-deprecation
 *   https://elevenlabs.io/docs/agents-platform/customization/authentication
 */

import "dotenv/config";
import {
  AGENT_LANGUAGE,
  AGENT_NAME,
  CLIENT_TOOLS,
  DYNAMIC_VARIABLE_DEFAULTS,
  FIRST_MESSAGE,
  SYSTEM_PROMPT,
  TTS_SETTINGS,
  VOICE_DESIGN_DESCRIPTION,
  VOICE_DESIGN_SAMPLE_TEXT,
  VOICE_SEARCH_CRITERIA,
  type ClientToolDefinition
} from "./agent-config.js";

const API_BASE = "https://api.elevenlabs.io";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const designVoice = args.includes("--design-voice");
const webhookUrlArg = args.find((arg) => arg.startsWith("--webhook-url="))?.split("=").slice(1).join("=");

function requireApiKey(): string {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key || key.startsWith("YOUR_")) {
    throw new Error("ELEVENLABS_API_KEY is not configured. Set it in .env before provisioning.");
  }
  return key;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (dryRun && method !== "GET") {
    console.log(`  [dry run] ${method} ${path}`);
    if (body) console.log(`  [dry run] ${JSON.stringify(body).slice(0, 600)}`);
    return {} as T;
  }

  /**
   * A dry run still reads — it must look up existing tools and agents to report
   * what would change. Those reads are best-effort: without a usable API key the
   * plan is still worth printing, so a failed GET degrades to an empty result
   * rather than aborting the whole run.
   */
  if (dryRun && method === "GET") {
    try {
      return await send<T>(method, path, body);
    } catch (error) {
      console.log(`  [dry run] ${method} ${path} could not be read (${error instanceof Error ? error.message.slice(0, 120) : "error"})`);
      return {} as T;
    }
  }

  return send<T>(method, path, body);
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      "xi-api-key": requireApiKey(),
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`${method} ${path} failed (${response.status}): ${detail.slice(0, 600)}`);
  }

  const text = await response.text();
  return (text ? JSON.parse(text) : {}) as T;
}

/* ------------------------------------------------------------------ voices */

interface VoiceSummary {
  voice_id: string;
  name?: string;
  labels?: Record<string, string>;
}

/**
 * Resolve the voice, in order of preference:
 *   1. ELEVENLABS_VOICE_ID, if set — an explicit choice always wins.
 *   2. --design-voice, generating a purpose-built voice with Voice Design v3.
 *   3. A filtered search of the workspace's own voices against the criteria in
 *      agent-config.ts, preferring high-quality voices.
 *
 * Cloning is deliberately not automated. Instant and Professional Voice Cloning
 * both require the consent of the person being cloned, and a script is the wrong
 * place to make that decision on someone's behalf.
 */
async function resolveVoiceId(): Promise<string> {
  const configured = process.env.ELEVENLABS_VOICE_ID;
  if (configured && !configured.startsWith("YOUR_")) {
    console.log(`Using the configured voice ${configured}.`);
    return configured;
  }

  if (designVoice) return designNewVoice();

  const params = new URLSearchParams({ page_size: "30", voice_type: "personal" });
  if (VOICE_SEARCH_CRITERIA.search) params.set("search", VOICE_SEARCH_CRITERIA.search);
  if (VOICE_SEARCH_CRITERIA.gender) params.set("gender", VOICE_SEARCH_CRITERIA.gender);
  if (VOICE_SEARCH_CRITERIA.age) params.set("age", VOICE_SEARCH_CRITERIA.age);
  if (VOICE_SEARCH_CRITERIA.high_quality) params.set("high_quality", "true");

  const result = await call<{ voices?: VoiceSummary[] }>("GET", `/v2/voices?${params.toString()}`);
  const candidates = result.voices ?? [];

  if (candidates.length === 0) {
    // Fall back to an unfiltered list rather than failing: the filters express a
    // preference, not a requirement, and a new workspace may have few voices.
    const all = await call<{ voices?: VoiceSummary[] }>("GET", "/v2/voices?page_size=30");
    const first = all.voices?.[0];
    if (!first) {
      if (dryRun) return "VOICE_ID_RESOLVED_AT_RUNTIME";
      throw new Error(
        "No voices are available in this workspace. Add a voice from the Voice Library, or re-run with --design-voice."
      );
    }
    console.warn(`No voice matched the Continuity criteria; falling back to "${first.name}" (${first.voice_id}).`);
    return first.voice_id;
  }

  const chosen = candidates[0]!;
  console.log(`Selected voice "${chosen.name}" (${chosen.voice_id}) from ${candidates.length} matching candidates.`);
  return chosen.voice_id;
}

/**
 * Voice Design v3: describe the voice, get previews, keep the first one.
 *
 * Two steps by design — /design returns candidate previews with generated ids,
 * and /text-to-voice promotes a chosen preview into a real saved voice.
 */
async function designNewVoice(): Promise<string> {
  console.log("Designing a custom Continuity voice from a text description…");

  const previews = await call<{
    previews?: Array<{ generated_voice_id?: string; duration_secs?: number }>;
  }>("POST", "/v1/text-to-voice/design", {
    voice_description: VOICE_DESIGN_DESCRIPTION,
    model_id: "eleven_ttv_v3",
    text: VOICE_DESIGN_SAMPLE_TEXT,
    auto_generate_text: false,
    loudness: 0.5,
    guidance_scale: 5
  });

  const generatedVoiceId = previews.previews?.[0]?.generated_voice_id;
  if (!generatedVoiceId) {
    if (dryRun) return "VOICE_ID_FROM_DESIGN";
    throw new Error("Voice Design returned no previews.");
  }

  const created = await call<{ voice_id?: string }>("POST", "/v1/text-to-voice", {
    voice_name: "Continuity",
    voice_description: VOICE_DESIGN_DESCRIPTION,
    generated_voice_id: generatedVoiceId
  });

  if (!created.voice_id) {
    if (dryRun) return "VOICE_ID_FROM_DESIGN";
    throw new Error("Voice creation from the design preview returned no voice_id.");
  }

  console.log(`Created voice "Continuity" (${created.voice_id}). Set ELEVENLABS_VOICE_ID to reuse it.`);
  return created.voice_id;
}

/* ------------------------------------------------------------------- tools */

interface ToolRecord {
  id?: string;
  tool_config?: { name?: string };
}

/**
 * Create or update each client tool, returning their ids.
 * Matched by name so re-running does not accumulate duplicates.
 */
async function provisionTools(): Promise<string[]> {
  const existing = await call<{ tools?: ToolRecord[] }>("GET", "/v1/convai/tools");
  const byName = new Map<string, string>();
  for (const tool of existing.tools ?? []) {
    const name = tool.tool_config?.name;
    if (name && tool.id) byName.set(name, tool.id);
  }

  const ids: string[] = [];
  for (const definition of CLIENT_TOOLS) {
    const body = { tool_config: { type: "client" as const, ...definition } };
    const existingId = byName.get(definition.name);

    if (existingId) {
      await call("PATCH", `/v1/convai/tools/${existingId}`, body);
      console.log(`  updated tool ${definition.name} (${existingId})`);
      ids.push(existingId);
      continue;
    }

    const created = await call<{ id?: string }>("POST", "/v1/convai/tools", body);
    const id = created.id ?? `DRY_RUN_${definition.name}`;
    console.log(`  created tool ${definition.name} (${id})`);
    ids.push(id);
  }

  return ids;
}

/* ----------------------------------------------------------------- webhook */

/**
 * Register the post-call transcription webhook at workspace level and return its
 * id so the agent can be pointed at it.
 *
 * The returned secret is printed once and never retrievable again — it must go
 * into ELEVENLABS_WEBHOOK_SECRET for HMAC verification to succeed.
 */
async function provisionWebhook(url: string): Promise<string | undefined> {
  const existing = await call<{ webhooks?: Array<{ webhook_id?: string; name?: string; webhook_url?: string }> }>(
    "GET",
    "/v1/workspace/webhooks"
  );

  const match = existing.webhooks?.find((webhook) => webhook.webhook_url === url);
  if (match?.webhook_id) {
    console.log(`  reusing existing workspace webhook ${match.webhook_id}`);
    return match.webhook_id;
  }

  const created = await call<{ webhook_id?: string; webhook_secret?: string }>("POST", "/v1/workspace/webhooks", {
    settings: {
      auth_type: "hmac",
      name: "Continuity post-call transcription",
      webhook_url: url,
      request_headers: {}
    }
  });

  if (created.webhook_secret) {
    console.log("\n  ┌─────────────────────────────────────────────────────────────");
    console.log("  │ Webhook secret — shown once only. Put this in .env as");
    console.log("  │ ELEVENLABS_WEBHOOK_SECRET, or transcripts will be rejected:");
    console.log(`  │   ${created.webhook_secret}`);
    console.log("  └─────────────────────────────────────────────────────────────\n");
  }

  return created.webhook_id;
}

/* ------------------------------------------------------------------- agent */

function buildAgentBody(voiceId: string, toolIds: string[], webhookId?: string): Record<string, unknown> {
  const platformSettings: Record<string, unknown> = {
    // Signed-URL authentication. Deliberately no origin allowlist: ElevenLabs
    // warns against combining signed URLs and an allowlist on the same agent.
    auth: { enable_auth: true }
  };

  if (webhookId) {
    platformSettings.workspace_overrides = {
      webhooks: {
        post_call_webhook_id: webhookId,
        events: ["transcript"],
        transcript_format: "json",
        send_audio: false
      }
    };
  }

  return {
    name: AGENT_NAME,
    tags: ["continuity", "mongodb", "hackathon"],
    conversation_config: {
      agent: {
        first_message: FIRST_MESSAGE,
        // Kept in step with the TTS model: the API rejects a multilingual model on
        // an English agent, so language and model_id must be resolved together.
        language: AGENT_LANGUAGE,
        dynamic_variables: { dynamic_variable_placeholders: DYNAMIC_VARIABLE_DEFAULTS },
        prompt: {
          prompt: SYSTEM_PROMPT,
          llm: process.env.ELEVENLABS_LLM || "gpt-4o-mini",
          temperature: 0.3,
          // Attached by id. Inline `tools` here would be rejected by the API.
          tool_ids: toolIds,
          built_in_tools: {
            end_call: {
              type: "system",
              name: "end_call",
              description: "",
              params: { system_tool_type: "end_call" }
            }
          }
        }
      },
      tts: { voice_id: voiceId, ...TTS_SETTINGS },
      conversation: {
        text_only: false,
        max_duration_seconds: 900,
        client_events: ["audio", "interruption", "user_transcript", "agent_response", "client_tool_call"]
      },
      turn: { turn_timeout: 8 },
      asr: { quality: "high" }
    },
    platform_settings: platformSettings
  };
}

async function main(): Promise<void> {
  if (dryRun) {
    console.log("Dry run: no write requests will be sent. Reads are attempted and may be skipped.\n");
  } else {
    requireApiKey();
  }

  console.log("Resolving voice…");
  const voiceId = await resolveVoiceId();

  console.log("\nProvisioning client tools…");
  const toolIds = await provisionTools();

  let webhookId: string | undefined;
  const webhookUrl = webhookUrlArg || process.env.ELEVENLABS_WEBHOOK_URL;
  if (webhookUrl) {
    console.log("\nProvisioning post-call webhook…");
    webhookId = await provisionWebhook(webhookUrl);
  } else {
    console.log(
      "\nNo webhook URL supplied; skipping webhook setup. Pass --webhook-url=https://YOUR_DOMAIN/api/elevenlabs/webhook once you have a public URL."
    );
  }

  const body = buildAgentBody(voiceId, toolIds, webhookId);

  const configuredAgentId = process.env.ELEVENLABS_AGENT_ID;
  const hasConfiguredAgent = Boolean(configuredAgentId && !configuredAgentId.startsWith("YOUR_"));

  let agentId: string | undefined;
  if (hasConfiguredAgent) {
    console.log(`\nUpdating agent ${configuredAgentId}…`);
    await call("PATCH", `/v1/convai/agents/${configuredAgentId}`, body);
    agentId = configuredAgentId;
  } else {
    // Match by name so a re-run without ELEVENLABS_AGENT_ID set does not create a
    // second copy of the same agent.
    const list = await call<{ agents?: Array<{ agent_id?: string; name?: string }> }>("GET", "/v1/convai/agents");
    const existing = list.agents?.find((agent) => agent.name === AGENT_NAME);

    if (existing?.agent_id) {
      console.log(`\nFound an existing agent named "${AGENT_NAME}"; updating ${existing.agent_id}…`);
      await call("PATCH", `/v1/convai/agents/${existing.agent_id}`, body);
      agentId = existing.agent_id;
    } else {
      console.log("\nCreating a new agent…");
      const created = await call<{ agent_id?: string }>("POST", "/v1/convai/agents/create", body);
      agentId = created.agent_id;
    }
  }

  console.log("\n─────────────────────────────────────────────");
  console.log("Provisioning complete.");
  console.log(`  Agent:  ${agentId ?? "(dry run)"}`);
  console.log(`  Voice:  ${voiceId}`);
  console.log(`  Tools:  ${toolIds.join(", ")}`);
  if (webhookId) console.log(`  Webhook: ${webhookId}`);
  console.log("─────────────────────────────────────────────");
  if (agentId && agentId !== configuredAgentId) {
    console.log(`\nSet ELEVENLABS_AGENT_ID=${agentId} in .env.`);
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("\nProvisioning failed:", message);

  if (/prompt\.tools|tools.*deprecat/i.test(message)) {
    console.error(
      "\nThis looks like the inline-tools rejection. Client tools must be created via\n" +
        "/v1/convai/tools and attached with tool_ids; they cannot be declared inline."
    );
  }

  if (/must use turbo or flash v2|turbo.*flash.*v2/i.test(message)) {
    console.error(
      "\nThe TTS model does not match the agent language. An English agent requires an\n" +
        "English-only model — eleven_turbo_v2 or eleven_flash_v2 — not a multilingual\n" +
        "_v2_5 build. Either unset ELEVENLABS_TTS_MODEL to take the language-aware\n" +
        "default, or set ELEVENLABS_TTS_MODEL=eleven_turbo_v2 explicitly."
    );
  }

  if (/voice_id|voice not found/i.test(message)) {
    console.error(
      "\nThe configured ELEVENLABS_VOICE_ID is not available in this workspace. Clear it\n" +
        "to let the script pick one, or re-run with --design-voice to generate a voice."
    );
  }

  process.exitCode = 1;
});
