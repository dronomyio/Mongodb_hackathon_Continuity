/**
 * Import a local audio file into ElevenLabs as a voice, and print the voice_id
 * this project needs.
 *
 *   npm run voice:import -- ./samples/continuity.wav
 *   npm run voice:import -- ./a.wav ./b.wav --name="Continuity" --denoise
 *
 * Why this exists: an ElevenLabs Agent is configured with a `voice_id`, not an
 * audio file. Audio generated anywhere else — fal.ai, a local model, a real
 * recording — has to become a voice in your ElevenLabs workspace before the agent
 * can speak with it. That is Instant Voice Cloning: POST /v1/voices/add with the
 * samples as multipart form data, which returns a voice_id.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * CONSENT AND RIGHTS. Cloning a voice requires permission from the person whose
 * voice it is. Two cases worth separating:
 *
 *   • Your own recording, or one you have explicit permission to use — fine.
 *   • Synthetic audio from another TTS provider — check that provider's terms
 *     first. Cloning one vendor's model output into another vendor's cloning
 *     system is not obviously permitted by either, and "it was generated" is not
 *     the same as "it is unencumbered".
 *
 * If what you want is simply a good voice for this agent rather than a specific
 * person's voice, `npm run agent:provision -- --design-voice` generates one from a
 * text description inside ElevenLabs. Fewer steps, no rights question.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Reference: https://elevenlabs.io/docs/api-reference/voices/ivc/create
 */

import "dotenv/config";
import { basename, extname } from "node:path";
import { readFile, stat } from "node:fs/promises";

const API_BASE = "https://api.elevenlabs.io";

/** Conservative guards. IVC accepts common audio containers; a clean sample matters far more than a long one. */
const ACCEPTED_EXTENSIONS = new Set([".wav", ".mp3", ".m4a", ".flac", ".ogg", ".webm", ".mp4"]);
const MAX_BYTES_PER_FILE = 10 * 1024 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".webm": "audio/webm"
};

function requireApiKey(): string {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key || key.startsWith("YOUR_")) {
    throw new Error("ELEVENLABS_API_KEY is not configured. Set it in .env first.");
  }
  return key;
}

interface Options {
  files: string[];
  name: string;
  description: string;
  denoise: boolean;
}

function parseArgs(argv: string[]): Options {
  const files: string[] = [];
  let name = "Continuity";
  let description =
    "Calm, grounded production coordinator. Low-mid register, clear unhurried diction, no theatricality. " +
    "Built to read safety-relevant handoff detail aloud over set noise.";
  let denoise = false;

  for (const arg of argv) {
    if (arg.startsWith("--name=")) name = arg.slice(7);
    else if (arg.startsWith("--description=")) description = arg.slice(14);
    else if (arg === "--denoise") denoise = true;
    else if (!arg.startsWith("--")) files.push(arg);
  }

  if (files.length === 0) {
    throw new Error(
      "No audio files given.\n\n" +
        "  npm run voice:import -- ./samples/continuity.wav\n" +
        '  npm run voice:import -- ./a.wav ./b.wav --name="Continuity" --denoise\n'
    );
  }

  return { files, name, description, denoise };
}

async function validate(path: string): Promise<void> {
  const extension = extname(path).toLowerCase();
  if (!ACCEPTED_EXTENSIONS.has(extension)) {
    throw new Error(`${basename(path)} has an unexpected extension (${extension || "none"}). Convert it to WAV or MP3 first.`);
  }

  const info = await stat(path).catch(() => {
    throw new Error(`Cannot read ${path}. Check the path.`);
  });

  if (!info.isFile()) throw new Error(`${path} is not a file.`);
  if (info.size === 0) throw new Error(`${basename(path)} is empty.`);
  if (info.size > MAX_BYTES_PER_FILE) {
    throw new Error(`${basename(path)} is ${(info.size / 1024 / 1024).toFixed(1)} MB. Trim it — a clean 30-60 second sample clones better than a long one.`);
  }

  // Quality beats quantity for IVC, and a too-short sample is the most common
  // cause of a clone that sounds nothing like the source.
  if (info.size < 80 * 1024) {
    console.warn(
      `  note: ${basename(path)} is only ${Math.round(info.size / 1024)} KB. Aim for roughly 30 seconds of clean speech; ` +
        "very short samples produce unstable clones."
    );
  }
}

async function main(): Promise<void> {
  const { files, name, description, denoise } = parseArgs(process.argv.slice(2));
  const apiKey = requireApiKey();

  console.log(`Importing ${files.length} sample${files.length === 1 ? "" : "s"} as voice "${name}"…`);
  for (const path of files) await validate(path);

  const form = new FormData();
  form.append("name", name);
  form.append("description", description);
  form.append("remove_background_noise", String(denoise));
  form.append("labels", JSON.stringify({ use_case: "conversational", accent: "neutral" }));

  for (const path of files) {
    const bytes = await readFile(path);
    const type = CONTENT_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
    // Field name is `files` (plural) and repeated once per sample.
    form.append("files", new Blob([bytes], { type }), basename(path));
    console.log(`  + ${basename(path)} (${Math.round(bytes.byteLength / 1024)} KB)`);
  }

  // No Content-Type header: fetch sets multipart/form-data with the boundary itself,
  // and overriding it produces an unparseable request.
  const response = await fetch(`${API_BASE}/v1/voices/add`, {
    method: "POST",
    headers: { "xi-api-key": apiKey },
    body: form
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`POST /v1/voices/add failed (${response.status}): ${detail.slice(0, 600)}`);
  }

  const payload = (await response.json()) as { voice_id?: string; requires_verification?: boolean };
  if (!payload.voice_id) throw new Error("ElevenLabs returned no voice_id.");

  console.log("\n─────────────────────────────────────────────");
  console.log(`Voice created: ${payload.voice_id}`);
  if (payload.requires_verification) {
    console.log("This voice requires verification before it can be used. Complete it in the ElevenLabs dashboard.");
  }
  console.log("─────────────────────────────────────────────");
  console.log("\nNext:");
  console.log(`  1. Add to .env:  ELEVENLABS_VOICE_ID=${payload.voice_id}`);
  console.log("  2. Apply it:     npm run agent:provision");
  console.log("\nProvisioning pins the agent to this voice instead of searching the library.");
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("\nVoice import failed:", message);

  if (/voice_limit|maximum number of voices/i.test(message)) {
    console.error("\nYour workspace is at its voice limit. Delete an unused voice in the dashboard and retry.");
  }
  if (/can_not_use_instant_voice_cloning|subscription/i.test(message)) {
    console.error(
      "\nInstant Voice Cloning is not available on this plan. Use\n" +
        "  npm run agent:provision -- --design-voice\n" +
        "to generate a voice from a text description instead — that path has no cloning requirement."
    );
  }

  process.exitCode = 1;
});
