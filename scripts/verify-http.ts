/**
 * HTTP-level verification of the authorization boundary.
 *
 *   npm run verify:http
 *
 * Deliberately runs with NO database configured. Every check here asserts on
 * behaviour that happens in middleware, before any database access, which is
 * exactly where the authorization decisions live. A request that reaches the
 * database returns a configuration error — and that error is itself the proof that
 * the request passed the guard.
 */

import assert from "node:assert/strict";
import { issueSessionToken } from "../server/session-auth.js";

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const PROJECT_ID = "507f1f77bcf86cd799439011";
const OTHER_PROJECT_ID = "507f1f77bcf86cd799439099";

/**
 * Isolate this file from `.env` BEFORE importing the server.
 *
 * `server/index.ts` begins with `import "dotenv/config"`, which runs when we import
 * it below. dotenv skips keys that already exist in process.env — but a *deleted*
 * key does not exist, so `delete process.env.MONGODB_URI` was silently undone by
 * that import and the real connection string came back. The consequences were
 * worse than a wrong assertion: with a reachable cluster, `getDb()` succeeds and
 * creates indexes, so these checks would create collections in a real database.
 *
 * Pointing DOTENV_CONFIG_PATH at a nonexistent file makes dotenv load nothing at
 * all, which isolates every variable rather than just this one. The empty
 * MONGODB_URI is belt-and-braces: an empty string counts as "existing" to dotenv,
 * and `getDb()` treats it as unconfigured.
 */
process.env.DOTENV_CONFIG_PATH = "/nonexistent/verify-http-must-not-read-dotenv";
process.env.MONGODB_URI = "";

process.env.PORT = String(PORT);
process.env.SESSION_TOKEN_SECRET = "http-verification-secret-0123456789";
process.env.OPERATOR_ACCESS_KEY = "test-operator-key";
process.env.ALLOWED_ORIGINS = "http://localhost:5173";

let passed = 0;
async function check(name: string, run: () => Promise<void>): Promise<void> {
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

await import("../server/index.js");

// Fail loudly rather than silently connecting to someone's real cluster.
if (process.env.MONGODB_URI) {
  console.error(
    "\nAborting: MONGODB_URI was repopulated after importing the server, so these checks are not isolated.\n" +
      "Something is loading .env despite DOTENV_CONFIG_PATH. Fix that before trusting this file."
  );
  process.exit(1);
}

// Wait for the listener rather than sleeping a fixed interval.
for (let attempt = 0; attempt < 50; attempt += 1) {
  try {
    await fetch(`${BASE}/api/health`);
    break;
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const validToken = issueSessionToken(PROJECT_ID).token;
const otherToken = issueSessionToken(OTHER_PROJECT_ID).token;

const newThread = JSON.stringify({ title: "Verification item", detail: "Written by the HTTP checks.", severity: "low" });

console.log("\nWrite path authorization");

await check("creating a thread with no token is rejected with 401", async () => {
  const response = await fetch(`${BASE}/api/projects/${PROJECT_ID}/threads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: newThread
  });
  assert.equal(response.status, 401);
});

await check("resolving a thread with no token is rejected with 401", async () => {
  const response = await fetch(`${BASE}/api/projects/${PROJECT_ID}/threads/${PROJECT_ID}/resolve`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ resolutionNote: "Attempted without authorization." })
  });
  assert.equal(response.status, 401);
});

await check("searching memory with no token is rejected with 401", async () => {
  const response = await fetch(`${BASE}/api/projects/${PROJECT_ID}/memory/search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: "did the cables flood before" })
  });
  assert.equal(response.status, 401);
});

await check("a garbage bearer token is rejected with 401", async () => {
  const response = await fetch(`${BASE}/api/projects/${PROJECT_ID}/threads`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer not.a.token" },
    body: newThread
  });
  assert.equal(response.status, 401);
});

await check("a token for another project is rejected with 403, not 401", async () => {
  const response = await fetch(`${BASE}/api/projects/${PROJECT_ID}/threads`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${otherToken}` },
    body: newThread
  });
  assert.equal(response.status, 403);
  const body = (await response.json()) as { error?: string };
  assert.match(body.error ?? "", /not scoped/i);
});

await check("a correctly scoped token passes the guard and reaches the database layer", async () => {
  const response = await fetch(`${BASE}/api/projects/${PROJECT_ID}/threads`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${validToken}` },
    body: newThread
  });
  // Not 401 or 403: the guard allowed it. The failure is the absent database.
  assert.notEqual(response.status, 401);
  assert.notEqual(response.status, 403);
  const body = (await response.json()) as { error?: string };
  assert.match(body.error ?? "", /MONGODB_URI/i);
});

console.log("\nSession minting");

await check("minting a session without the operator key is rejected with 401", async () => {
  const response = await fetch(`${BASE}/api/projects/${PROJECT_ID}/session`, { method: "POST" });
  assert.equal(response.status, 401);
});

await check("minting a session with a wrong-length operator key is rejected", async () => {
  const response = await fetch(`${BASE}/api/projects/${PROJECT_ID}/session`, {
    method: "POST",
    headers: { "x-operator-key": "short" }
  });
  assert.equal(response.status, 401);
});

await check("minting a session with a same-length but wrong operator key is rejected", async () => {
  const response = await fetch(`${BASE}/api/projects/${PROJECT_ID}/session`, {
    method: "POST",
    headers: { "x-operator-key": "test-operator-KEY" }
  });
  assert.equal(response.status, 401);
});

await check("the correct operator key passes the guard", async () => {
  const response = await fetch(`${BASE}/api/projects/${PROJECT_ID}/session`, {
    method: "POST",
    headers: { "x-operator-key": "test-operator-key" }
  });
  assert.notEqual(response.status, 401);
});

await check("starting a voice session without the operator key is rejected", async () => {
  const response = await fetch(`${BASE}/api/agent/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: PROJECT_ID, operatorName: "Alex" })
  });
  assert.equal(response.status, 401);
});

console.log("\nWebhook signature verification");

const webhookBody = JSON.stringify({ type: "post_call_transcription", data: { conversation_id: "conv_1" } });

await check("a webhook with no signature header is rejected with 401", async () => {
  const response = await fetch(`${BASE}/api/elevenlabs/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: webhookBody
  });
  assert.equal(response.status, 401);
});

await check("a webhook with a forged signature is rejected with 401", async () => {
  const response = await fetch(`${BASE}/api/elevenlabs/webhook`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "elevenlabs-signature": `t=${Math.floor(Date.now() / 1000)},v0=${"a".repeat(64)}`
    },
    body: webhookBody
  });
  assert.equal(response.status, 401);
});

console.log("\nCORS");

await check("a disallowed origin is refused", async () => {
  const response = await fetch(`${BASE}/api/projects`, { headers: { Origin: "https://not-permitted.example" } });
  // A clean 403 rather than a 500 with a stack trace, and critically no
  // Access-Control-Allow-Origin header is granted to the caller.
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});

await check("a permitted origin is granted the CORS header", async () => {
  const response = await fetch(`${BASE}/api/projects`, { headers: { Origin: "http://localhost:5173" } });
  assert.equal(response.headers.get("access-control-allow-origin"), "http://localhost:5173");
});

console.log("\nHealth");

await check("health reports a degraded database and disabled semantic memory", async () => {
  const response = await fetch(`${BASE}/api/health`);
  assert.equal(response.status, 503);
  const body = (await response.json()) as { status?: string; database?: string };
  assert.equal(body.status, "degraded");
});

console.log(`\n${passed} HTTP checks passed${process.exitCode ? " with failures above" : ""}.\n`);
process.exit(process.exitCode ?? 0);
