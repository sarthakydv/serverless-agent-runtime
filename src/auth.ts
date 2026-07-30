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
 * feat-007 added a second way to *present* the same secret — see
 * {@link WS_SECRET_PREFIX} — because a browser WebSocket cannot set a custom
 * header. The gate, the secret, and the fail-closed behaviour are unchanged;
 * only the envelope differs.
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
 * The subprotocol the server selects and echoes on the 101. Purely a label —
 * it carries no secret, and it is what the response reflects back so the
 * handshake never mirrors the credential.
 */
export const WS_SUBPROTOCOL = "agent-stream";

/**
 * The subprotocol that carries the shared secret, as
 * `agent-secret.<base64url(secret)>`.
 *
 * ## Why the secret rides here and not in the query string
 *
 * A browser's `new WebSocket(url, protocols)` is the only way page JavaScript
 * can influence the upgrade request's headers — the WebSocket API has no
 * `headers` option, so `x-agent-secret` is unreachable from the bare HTML
 * client this feature's acceptance check requires. That leaves three places to
 * put the credential, and only one of them is a header:
 *
 * 1. **`?secret=` in the URL.** Rejected. URLs land in Cloudflare's request
 *    logs, in browser history, and in any intermediary that records paths. A
 *    long-lived shared secret in a logged URL is a durable leak.
 * 2. **A short-lived ticket minted by an authenticated POST.** Rejected as
 *    machinery that buys nothing *here*: the page would still need the shared
 *    secret in browser memory to mint the ticket, so the secret's exposure is
 *    unchanged and only the logged artefact gets shorter-lived. It would be the
 *    right answer if a separate trusted backend minted the ticket. There isn't
 *    one — auth is out of scope per AGENTS.md.
 * 3. **`Sec-WebSocket-Protocol`.** Chosen. It is a real request header, so it
 *    has exactly the exposure profile `x-agent-secret` already has: inside TLS,
 *    absent from URLs, history, and referrers.
 *
 * The base64url wrapper is not obfuscation — it is because subprotocol values
 * must be RFC 7230 `token`s, and `/` and `=` from a base64 or otherwise
 * arbitrary secret are not legal there. Encoding means the gate does not
 * silently depend on how the deployed secret happens to be spelled.
 *
 * **The gate itself is unchanged.** Same secret, same `checkAuth`, same
 * fail-closed behaviour, still enforced in the Worker *before* the Durable
 * Object is reached. A caller without the secret gets 401 and never opens a
 * socket.
 */
export const WS_SECRET_PREFIX = "agent-secret.";

/**
 * Pull the presented secret out of an offered-subprotocol list, or `null` if
 * none is offered. Returning `null` (rather than `""`) keeps "no credential
 * presented" distinct from "empty credential presented"; `checkAuth` rejects
 * both, but only the first is the ordinary unauthenticated case.
 */
export function secretFromSubprotocols(header: string | null): string | null {
  if (!header) return null;

  for (const raw of header.split(",")) {
    const offered = raw.trim();
    if (!offered.startsWith(WS_SECRET_PREFIX)) continue;
    return decodeBase64Url(offered.slice(WS_SECRET_PREFIX.length));
  }
  return null;
}

/** Whether the client offered the subprotocol the server is willing to select. */
export function offersSubprotocol(header: string | null): boolean {
  if (!header) return false;
  return header.split(",").some((raw) => raw.trim() === WS_SUBPROTOCOL);
}

/**
 * base64url -> string. A malformed value decodes to `null`, which `checkAuth`
 * treats as no credential — a garbled header must not throw its way past the
 * gate.
 */
function decodeBase64Url(value: string): string | null {
  if (value.length === 0) return null;
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
  try {
    return atob(padded);
  } catch {
    return null;
  }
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
