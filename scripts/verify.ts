/**
 * Verification for the logic that has no database or network dependency:
 * session tokens, transcript chunking, risk ordering, and the memory brief's
 * degradation path.
 *
 *   npm run verify
 *
 * These are the parts where a silent mistake would be invisible in a demo — a
 * token that verifies when it should not, or a brief that throws when the
 * embedding API is unreachable and takes the voice session down with it.
 */

import assert from "node:assert/strict";
import { chunkTranscript } from "../server/memory-store.js";
import { issueSessionToken, verifySessionToken } from "../server/session-auth.js";
import { SEVERITY_RANK, type Severity } from "../server/types.js";

let passed = 0;

/**
 * Awaited so async checks run in sequence. These checks mutate process.env to
 * exercise configuration branches, so overlapping them would let one check's
 * environment leak into another's assertions.
 */
async function check(name: string, run: () => void | Promise<void>): Promise<void> {
  try {
    await run();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}

process.env.SESSION_TOKEN_SECRET = "verification-secret-value-0123456789";

console.log("\nSession tokens");

await check("a freshly issued token verifies and carries its project scope", () => {
  const { token } = issueSessionToken("507f1f77bcf86cd799439011");
  const result = verifySessionToken(token);
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.projectId, "507f1f77bcf86cd799439011");
});

await check("a tampered project id is rejected", () => {
  const { token } = issueSessionToken("507f1f77bcf86cd799439011");
  const [, expiry, signature] = token.split(".");
  const forged = `507f1f77bcf86cd799439099.${expiry}.${signature}`;
  assert.equal(verifySessionToken(forged).ok, false);
});

await check("a tampered signature is rejected", () => {
  const { token } = issueSessionToken("507f1f77bcf86cd799439011");
  const [projectId, expiry, signature] = token.split(".");
  const flipped = signature!.slice(0, -1) + (signature!.endsWith("A") ? "B" : "A");
  assert.equal(verifySessionToken(`${projectId}.${expiry}.${flipped}`).ok, false);
});

await check("an expired token is rejected on expiry, not by accident", () => {
  const previous = process.env.SESSION_TOKEN_TTL_SECONDS;
  // A negative TTL mints a correctly-signed token that is already expired, so the
  // rejection is attributable to expiry rather than to a signature mismatch.
  process.env.SESSION_TOKEN_TTL_SECONDS = "-60";
  const { token } = issueSessionToken("507f1f77bcf86cd799439011");
  process.env.SESSION_TOKEN_TTL_SECONDS = previous;

  const result = verifySessionToken(token);
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.reason, /expired/i);
});

await check("the expiry cannot be extended without breaking the signature", () => {
  const { token } = issueSessionToken("507f1f77bcf86cd799439011");
  const [projectId, expiry, signature] = token.split(".");
  const extended = `${projectId}.${Number(expiry) + 86_400}.${signature}`;
  const result = verifySessionToken(extended);
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.reason, /signature/i);
});

await check("malformed and missing tokens are rejected", () => {
  assert.equal(verifySessionToken(undefined).ok, false);
  assert.equal(verifySessionToken("").ok, false);
  assert.equal(verifySessionToken("not-a-token").ok, false);
  assert.equal(verifySessionToken("a.b").ok, false);
});

console.log("\nTranscript chunking");

const transcript = [
  { role: "agent", message: "Two critical items before you go up." },
  { role: "user", message: "Go ahead." },
  { role: "agent", message: "The hero lamp is still at full and Maya needs it at twenty percent for scene fourteen." },
  { role: "user", message: "That is handled, she reset the dimmer board ten minutes ago." },
  { role: "agent", message: null },
  { role: "user", message: "   " }
];

await check("turns are grouped into passages and empty turns are dropped", () => {
  const chunks = chunkTranscript(transcript, 120);
  assert.ok(chunks.length > 1, "expected the transcript to split into multiple passages");
  assert.ok(chunks.every((chunk) => chunk.trim().length > 0));
  const combined = chunks.join("\n");
  assert.ok(combined.includes("Operator:"), "operator turns should be labelled");
  assert.ok(combined.includes("Continuity:"), "agent turns should be labelled");
  assert.ok(!combined.includes("null"));
});

await check("every turn survives chunking", () => {
  const chunks = chunkTranscript(transcript, 120);
  assert.ok(chunks.join("\n").includes("scene fourteen"));
  assert.ok(chunks.join("\n").includes("dimmer board"));
});

await check("an empty transcript yields no passages", () => {
  assert.deepEqual(chunkTranscript([]), []);
  assert.deepEqual(chunkTranscript([{ role: "agent", message: "" }]), []);
});

console.log("\nRisk ordering");

await check("severityRank orders by risk, unlike a lexical sort on severity", () => {
  const severities: Severity[] = ["low", "critical", "medium", "high"];

  const byRank = [...severities].sort((left, right) => SEVERITY_RANK[left] - SEVERITY_RANK[right]);
  assert.deepEqual(byRank, ["critical", "high", "medium", "low"]);

  // The defect the computed field exists to fix: sorting the severity string puts
  // "low" above "medium", which would mis-order the agent's opening brief.
  const lexical = [...severities].sort();
  assert.deepEqual(lexical, ["critical", "high", "low", "medium"]);
  assert.notDeepEqual(lexical, byRank);
});

console.log("\nDeadline formatting");

await check("a spoken deadline is preferred over a clock time", async () => {
  const { formatDue } = await import("../server/memory.js");
  const at = new Date("2026-08-13T18:30:00Z");

  // Crews say "before the reverse", not a clock time. Reading an inferred number
  // back to someone who never said one invites them to trust it.
  assert.equal(formatDue({ dueContext: "before the reverse close-up" }), "before the reverse close-up");
  assert.match(formatDue({ dueContext: "before the reverse close-up", dueAt: at }), /^before the reverse close-up \(by /);
  assert.equal(formatDue({}), "no due time");
  assert.doesNotMatch(formatDue({ dueAt: at }), /undefined|NaN/);
});

console.log("\nRequest header merging");

await check("an authorization header does not displace the JSON content type", async () => {
  const { buildRequestInit } = await import("../client/src/request-init.js");
  const init = buildRequestInit({
    method: "POST",
    headers: { Authorization: "Bearer token" },
    body: "{}"
  });
  const headers = init.headers as Record<string, string>;
  // The regression this guards: spreading options after headers drops
  // Content-Type, express.json() then skips the body, and every write 400s.
  assert.equal(headers["Content-Type"], "application/json");
  assert.equal(headers.Authorization, "Bearer token");
  assert.equal(init.method, "POST");
  assert.equal(init.body, "{}");
});

await check("an empty headers object does not displace the JSON content type", async () => {
  const { buildRequestInit } = await import("../client/src/request-init.js");
  const headers = buildRequestInit({ method: "POST", headers: {} }).headers as Record<string, string>;
  assert.equal(headers["Content-Type"], "application/json");
});

console.log("\nDegradation without an embedding key");

await check("semantic memory reports itself disabled when no key is configured", async () => {
  delete process.env.MONGODB_EMBEDDING_API_KEY;
  delete process.env.VOYAGE_API_KEY;
  process.env.MONGODB_MEMORY_MODE = "api";
  const { isSemanticMemoryConfigured, hasEmbeddingApiKey } = await import("../server/embeddings.js");
  assert.equal(isSemanticMemoryConfigured(), false);
  assert.equal(hasEmbeddingApiKey(), false);
});

await check("managed mode reports semantic memory enabled without an application key", async () => {
  process.env.MONGODB_MEMORY_MODE = "managed";
  const { isSemanticMemoryConfigured, memoryMode } = await import("../server/embeddings.js");
  assert.equal(memoryMode(), "managed");
  assert.equal(isSemanticMemoryConfigured(), true);
  process.env.MONGODB_MEMORY_MODE = "api";
});

console.log(`\n${passed} checks passed${process.exitCode ? " with failures above" : ""}.\n`);
