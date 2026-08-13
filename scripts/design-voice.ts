/**
 * Design Continuity's voice inside ElevenLabs, audition the candidates, then keep one.
 *
 *   npm run voice:design                 # generate candidates as playable mp3 files
 *   npm run voice:design -- --pick=2     # promote candidate 2 into a real saved voice
 *   npm run voice:design -- --description="..."   # override the brief
 *
 * Two phases on purpose. `agent:provision --design-voice` generates a voice and
 * silently keeps the first preview, which is fine for a one-shot but means you never
 * hear the alternatives. This writes every candidate to disk so you can listen
 * before committing — the whole point of Voice Design is that it returns several
 * distinct readings of one description.
 *
 * Everything happens in ElevenLabs: no third-party audio, no cloning, no rights
 * question. The output is a real voice_id in your workspace.
 *
 * Reference: https://elevenlabs.io/docs/api-reference/text-to-voice/design
 */

import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { VOICE_DESIGN_DESCRIPTION } from "./agent-config.js";

const API_BASE = "https://api.elevenlabs.io";
const OUTPUT_DIR = "voice-previews";
const MANIFEST = join(OUTPUT_DIR, "candidates.json");

/**
 * The audition text.
 *
 * Constrained by the API to 100–1000 characters, so this is the compressed form of
 * `docs/voice-audition-script.md`. It is chosen to stress exactly what this agent
 * says: spoken numbers, set vocabulary that a smooth voice swallows ("distro"), a
 * severity contrast, and a recalled prior fix delivered without drifting into
 * narration.
 */
const AUDITION_TEXT =
  "Two critical items before you go up. The hero lamp is still at full — Maya needs it at twenty percent " +
  "for scene fourteen, before the unit moves back to the kitchen set. And the rain machine needs a dry reset " +
  "before the reverse. Last night that cable run flooded and shorted a distro box, so keep the distro off the " +
  "deck and tape a drip loop into the run. That's everything critical. What changed on your end?";

interface Preview {
  generated_voice_id?: string;
  audio_base_64?: string;
  media_type?: string;
  duration_secs?: number;
}

interface Manifest {
  description: string;
  text: string;
  candidates: Array<{ index: number; generatedVoiceId: string; file: string; durationSecs?: number }>;
}

function requireApiKey(): string {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key || key.startsWith("YOUR_")) {
    throw new Error("ELEVENLABS_API_KEY is not configured. Set it in .env first.");
  }
  return key;
}

async function call<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { "xi-api-key": requireApiKey(), "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`POST ${path} failed (${response.status}): ${detail.slice(0, 600)}`);
  }
  return (await response.json()) as T;
}

function extensionFor(mediaType?: string): string {
  if (!mediaType) return "mp3";
  if (mediaType.includes("wav")) return "wav";
  if (mediaType.includes("ogg")) return "ogg";
  return "mp3";
}

/* ───────────────────────────── phase 1: generate ───────────────────────────── */

async function generate(description: string): Promise<void> {
  if (description.length < 20 || description.length > 1000) {
    throw new Error(`The description must be 20-1000 characters; this one is ${description.length}.`);
  }
  if (AUDITION_TEXT.length < 100 || AUDITION_TEXT.length > 1000) {
    throw new Error(`The audition text must be 100-1000 characters; it is ${AUDITION_TEXT.length}.`);
  }

  console.log("Designing candidate voices from the Continuity brief…\n");
  console.log(`  description  ${description.length} chars`);
  console.log(`  audition     ${AUDITION_TEXT.length} chars\n`);

  const payload = await call<{ previews?: Preview[] }>("/v1/text-to-voice/design", {
    voice_description: description,
    model_id: "eleven_ttv_v3",
    text: AUDITION_TEXT,
    auto_generate_text: false,
    loudness: 0.5,
    guidance_scale: 5,
    should_enhance: true
  });

  const previews = (payload.previews ?? []).filter((preview) => preview.generated_voice_id && preview.audio_base_64);
  if (previews.length === 0) throw new Error("Voice Design returned no usable previews.");

  await mkdir(OUTPUT_DIR, { recursive: true });

  const manifest: Manifest = { description, text: AUDITION_TEXT, candidates: [] };

  for (let index = 0; index < previews.length; index += 1) {
    const preview = previews[index]!;
    const file = join(OUTPUT_DIR, `candidate-${index + 1}.${extensionFor(preview.media_type)}`);
    await writeFile(file, Buffer.from(preview.audio_base_64!, "base64"));
    manifest.candidates.push({
      index: index + 1,
      generatedVoiceId: preview.generated_voice_id!,
      file,
      durationSecs: preview.duration_secs
    });
    const seconds = preview.duration_secs ? `${preview.duration_secs.toFixed(1)}s` : "unknown length";
    console.log(`  ${index + 1}. ${file}  (${seconds})`);
  }

  await writeFile(MANIFEST, JSON.stringify(manifest, null, 2));

  console.log(`\n${previews.length} candidate${previews.length === 1 ? "" : "s"} written to ${OUTPUT_DIR}/`);
  console.log("\nListen to them — twice each. Once at full attention, once with your hands busy,");
  console.log("because the second pass is the real listening condition for this product.");
  console.log("\n  macOS:  open voice-previews/");
  console.log("\nWhat to listen for: does \"twenty percent\" survive? Is \"distro\" intelligible or does it");
  console.log("blur into \"district\"? Does the voice stay level through the recall passage, or start");
  console.log("performing? Could you interrupt it?");
  console.log("\nThen keep one:\n  npm run voice:design -- --pick=1");
}

/* ────────────────────────────── phase 2: keep one ───────────────────────────── */

async function pick(chosen: number): Promise<void> {
  const manifest = JSON.parse(await readFile(MANIFEST, "utf8").catch(() => {
    throw new Error(`No candidates found. Run "npm run voice:design" first.`);
  })) as Manifest;

  const candidate = manifest.candidates.find((entry) => entry.index === chosen);
  if (!candidate) {
    throw new Error(
      `Candidate ${chosen} does not exist. Available: ${manifest.candidates.map((entry) => entry.index).join(", ")}.`
    );
  }

  // Reporting the auditioned-but-rejected candidates is part of the documented
  // create payload, and it is how the model learns which readings were passed over.
  const notSelected = manifest.candidates
    .filter((entry) => entry.index !== chosen)
    .map((entry) => entry.generatedVoiceId);

  console.log(`Creating a saved voice from candidate ${chosen}…`);

  const created = await call<{ voice_id?: string }>("/v1/text-to-voice", {
    voice_name: process.env.ELEVENLABS_VOICE_NAME || "Continuity",
    voice_description: manifest.description,
    generated_voice_id: candidate.generatedVoiceId,
    labels: { use_case: "conversational", accent: "neutral" },
    played_not_selected_voice_ids: notSelected
  });

  if (!created.voice_id) throw new Error("Voice creation returned no voice_id.");

  console.log("\n─────────────────────────────────────────────");
  console.log(`Voice created: ${created.voice_id}`);
  console.log("─────────────────────────────────────────────");
  console.log("\nNext:");
  console.log(`  1. Add to .env:  ELEVENLABS_VOICE_ID=${created.voice_id}`);
  console.log("  2. Apply it:     npm run agent:provision");
  console.log("\nProvisioning then pins the agent to this voice instead of searching the library.");
}

/* ────────────────────────────────── entry ──────────────────────────────────── */

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const pickArg = args.find((arg) => arg.startsWith("--pick="));
  const descriptionArg = args.find((arg) => arg.startsWith("--description="));
  const description = descriptionArg ? descriptionArg.slice(14) : VOICE_DESIGN_DESCRIPTION;

  if (pickArg) {
    const chosen = Number(pickArg.slice(7));
    if (!Number.isInteger(chosen) || chosen < 1) throw new Error("--pick must be a positive integer, e.g. --pick=2");
    await pick(chosen);
    return;
  }

  await generate(description);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("\nVoice design failed:", message);

  if (/voice_limit|maximum number of voices/i.test(message)) {
    console.error("\nYour workspace is at its voice limit. Delete an unused voice in the dashboard and retry.");
  }
  if (/subscription|not allowed|permission/i.test(message)) {
    console.error(
      "\nVoice Design may not be available on this plan. Fall back to selecting a library voice:\n" +
        "  set ELEVENLABS_VOICE_ID in .env, then npm run agent:provision"
    );
  }

  process.exitCode = 1;
});
