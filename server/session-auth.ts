/**
 * Session-scoped authorization for the state-changing API.
 *
 * The problem: the voice agent's client tools run in the browser and legitimately
 * call `POST /threads`, `PATCH /resolve`, and `POST /memory/search`. Leaving those
 * endpoints open, as the first revision did, means anyone who learns the deployed
 * URL can inject rows — and injected rows are read into the agent's prompt at the
 * next session start, so an open write path is also a prompt-injection surface.
 *
 * The fix has to work without a user-accounts system: `POST /api/agent/session`
 * mints a short-lived HMAC token bound to a single `projectId`, and the mutating
 * routes require it. A stolen token expires quickly and cannot touch any other
 * project.
 *
 * This is transport-level scoping, not user authentication. A production
 * deployment would put real identity in front of session creation.
 */

import crypto from "node:crypto";
import type { Request, RequestHandler } from "express";

/** Read per call rather than at module load so configuration is never captured early. */
function tokenTtlSeconds(): number {
  const configured = Number(process.env.SESSION_TOKEN_TTL_SECONDS);
  return Number.isFinite(configured) && configured !== 0 ? configured : 3 * 60 * 60;
}

export interface ScopedRequest extends Request {
  scopedProjectId?: string;
}

/**
 * Resolve the signing secret.
 *
 * Falls back to a per-process random secret so the app is never accidentally
 * signing with a publicly known default. The cost is that tokens are invalidated
 * on restart, which is why the warning names the variable to set.
 */
let ephemeralSecret: string | undefined;

function signingSecret(): string {
  const configured = process.env.SESSION_TOKEN_SECRET;
  if (configured && !configured.startsWith("YOUR_") && configured.length >= 16) return configured;

  if (!ephemeralSecret) {
    ephemeralSecret = crypto.randomBytes(32).toString("hex");
    console.warn(
      "SESSION_TOKEN_SECRET is not set; using a per-process random secret. Sessions end on restart, and " +
        "on any multi-replica deployment a token minted by one instance is rejected by the others — writes " +
        "will fail intermittently. Set SESSION_TOKEN_SECRET before running more than one instance."
    );
  }
  return ephemeralSecret;
}

function sign(payload: string): string {
  return crypto.createHmac("sha256", signingSecret()).update(payload).digest("base64url");
}

export function issueSessionToken(projectId: string): { token: string; expiresAt: string } {
  const expiresAtSeconds = Math.floor(Date.now() / 1000) + tokenTtlSeconds();
  const payload = `${projectId}.${expiresAtSeconds}`;
  return {
    token: `${payload}.${sign(payload)}`,
    expiresAt: new Date(expiresAtSeconds * 1000).toISOString()
  };
}

type VerificationResult = { ok: true; projectId: string } | { ok: false; reason: string };

export function verifySessionToken(token: string | undefined): VerificationResult {
  if (!token) return { ok: false, reason: "Missing session token." };

  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "Malformed session token." };

  const [projectId, expiresAtSeconds, signature] = parts as [string, string, string];
  const expected = sign(`${projectId}.${expiresAtSeconds}`);

  const expectedBuffer = Buffer.from(expected, "utf8");
  const receivedBuffer = Buffer.from(signature, "utf8");
  if (expectedBuffer.length !== receivedBuffer.length || !crypto.timingSafeEqual(expectedBuffer, receivedBuffer)) {
    return { ok: false, reason: "Invalid session token signature." };
  }

  if (Number(expiresAtSeconds) < Math.floor(Date.now() / 1000)) {
    return { ok: false, reason: "Session token has expired. Start a new voice session." };
  }

  return { ok: true, projectId };
}

function readToken(request: Request): string | undefined {
  const header = request.header("authorization");
  if (header?.toLowerCase().startsWith("bearer ")) return header.slice(7).trim();
  return request.header("x-continuity-session") ?? undefined;
}

/**
 * Require a valid token whose scope matches the `:projectId` route parameter.
 * Cross-project use of a valid token is rejected explicitly.
 *
 * Both middlewares are annotated as `RequestHandler<Record<string, string>>`
 * rather than with explicit `(req, res, next)` parameters. With a bare
 * `RequestHandler`, TypeScript picks the Express overload whose params default to
 * `ParamsDictionary` — where every value is `string | string[]` — and every
 * `request.params.projectId` on a guarded route then fails to typecheck.
 */
export const requireProjectSession: RequestHandler<Record<string, string>> = (request, response, next) => {
  const result = verifySessionToken(readToken(request));
  if (!result.ok) {
    response.status(401).json({ error: result.reason });
    return;
  }

  /**
   * Fail closed when the route has no `:projectId`.
   *
   * Treating a missing parameter as "matches any project" would silently unscope
   * any future state-changing route mounted without it. Comparison is
   * case-insensitive because a hex ObjectId is equally valid in either case and a
   * case mismatch is not a scope violation.
   */
  const routeProjectId = request.params.projectId;
  if (!routeProjectId || routeProjectId.toLowerCase() !== result.projectId.toLowerCase()) {
    response.status(403).json({ error: "This session token is not scoped to the requested project." });
    return;
  }

  (request as ScopedRequest).scopedProjectId = result.projectId;
  next();
};

/**
 * Gate on the token-minting endpoints.
 *
 * A token-minting endpoint that anyone can call would make the tokens themselves
 * decorative, so this is where the actual trust boundary sits. Set
 * OPERATOR_ACCESS_KEY to a shared secret and the crew's browsers supply it once;
 * leave it unset for local development and the endpoints stay open, with a
 * startup warning so that choice is never silent.
 *
 * A shared key is not per-user identity. It is the smallest thing that removes
 * "anyone with the URL can write to the agent's prompt" without inventing an
 * accounts system a hackathon project does not need.
 */
export function operatorKeyRequired(): boolean {
  const configured = process.env.OPERATOR_ACCESS_KEY;
  return Boolean(configured && !configured.startsWith("YOUR_") && configured.length > 0);
}

export const requireOperatorKey: RequestHandler<Record<string, string>> = (request, response, next) => {
  if (!operatorKeyRequired()) {
    next();
    return;
  }

  const supplied = request.header("x-operator-key") ?? "";
  const expected = process.env.OPERATOR_ACCESS_KEY ?? "";
  const suppliedBuffer = Buffer.from(supplied, "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");

  if (suppliedBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(suppliedBuffer, expectedBuffer)) {
    response.status(401).json({ error: "A valid operator access key is required to start a session." });
    return;
  }

  next();
};

/**
 * CORS origins. Defaults to same-origin only (the production container serves the
 * built client itself) plus the Vite dev server, rather than the previous
 * unrestricted `cors()`.
 */
export function allowedOrigins(): string[] {
  const configured = process.env.ALLOWED_ORIGINS;
  if (configured && configured.trim().length > 0) {
    return configured
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean);
  }
  return ["http://localhost:5173", "http://127.0.0.1:5173"];
}
