/**
 * Header merging for API requests, kept in its own dependency-free module so the
 * verification script can import and assert on it directly.
 *
 * `...options` must come FIRST. Spreading it after `headers` replaces the merged
 * header object wholesale and drops Content-Type — at which point fetch labels the
 * body `text/plain`, `express.json()` skips parsing, `req.body` is `{}`, and every
 * write fails validation with a confusing "expected string, received undefined".
 * That bug is invisible until a caller passes its own headers, which is exactly
 * what adding authorization did.
 */
export function buildRequestInit(options?: RequestInit): RequestInit {
  return {
    ...options,
    headers: { "Content-Type": "application/json", ...(options?.headers ?? {}) }
  };
}
