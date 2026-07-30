/**
 * Shared-secret gate for the deployed Worker.
 *
 * Why this exists: `POST /thread/:id/chat` spends z.ai tokens, and `/spike`
 * creates a billable Dynamic Worker on every call. On a `workers.dev` subdomain
 * both are reachable by anyone who guesses the hostname, so putting
 * `ZAI_API_KEY` on the deployed Worker without a gate would turn `/chat` into a
 * public, unauthenticated, token-spending endpoint. The secret was set and this
 * check deployed *before* `ZAI_API_KEY` was added, so that window never existed.
 *
 * This is deliberately the cheapest thing that closes the hole, not an auth
 * system — auth is out of scope per AGENTS.md. It is one shared secret in a
 * header, with no users, no sessions, and no roles. feat-008 needs *some*
 * deployed gate anyway, because the resumable-stream demo has to run against a
 * deployed URL.
 *
 * Kept as a pure function over two strings so it is testable without a Workers
 * runtime, matching `parseRoute`.
 */
export const AUTH_HEADER = "x-agent-secret";

export type AuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 503; error: string };

/**
 * **Fails closed.** If no secret is configured, every protected route is
 * refused rather than served — a missing or mistyped secret binding must not
 * silently reopen the endpoint, which is the whole failure mode this guards
 * against. That is a 503 (the deployment is misconfigured), distinct from a 401
 * (the caller did not present the right secret).
 */
export function checkAuth(
  presented: string | null,
  configured: string | undefined,
): AuthResult {
  if (!configured) {
    return {
      ok: false,
      status: 503,
      error: `server is missing AGENT_SHARED_SECRET; protected routes are closed`,
    };
  }

  if (!presented || !timingSafeEqual(presented, configured)) {
    return { ok: false, status: 401, error: `missing or bad ${AUTH_HEADER}` };
  }

  return { ok: true };
}

/**
 * Compare without an early exit on the first differing byte. Length is allowed
 * to leak; the byte pattern is not. A remote timing attack on a full-string
 * compare over the public internet is not realistic, but the correct version is
 * six lines, so there is no reason to write the incorrect one.
 */
function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  if (left.length !== right.length) return false;

  let diff = 0;
  for (let i = 0; i < left.length; i++) {
    diff |= left[i]! ^ right[i]!;
  }
  return diff === 0;
}
