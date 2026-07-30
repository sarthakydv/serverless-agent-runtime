/**
 * What a client is allowed to say over the socket, and how it is parsed.
 *
 * Kept as a pure function over a frame so it is testable without a Workers
 * runtime, matching `parseRoute` and `checkAuth`. The Durable Object's
 * `webSocketMessage` handler does nothing but call this and act on the result.
 *
 * The vocabulary is one message wide today. feat-008 adds `lastSeq` to the
 * resume path; the discriminated `type` field exists now so that addition does
 * not have to reinterpret an existing shape.
 */

/** A frame the client sent. */
export type ClientMessage = {
  type: "prompt";
  prompt: string;
  /** Optional model id; `resolveModel` rejects unknown ids rather than falling back. */
  model?: string;
};

export type ParsedClientMessage =
  | { ok: true; message: ClientMessage }
  | { ok: false; error: string };

/**
 * Parse one incoming frame.
 *
 * Binary frames are refused rather than decoded. The protocol is UTF-8 JSON
 * text in both directions, and quietly accepting a second encoding would mean
 * two shapes to keep working through feat-008's resume path.
 */
export function parseClientMessage(
  raw: string | ArrayBuffer,
): ParsedClientMessage {
  if (typeof raw !== "string") {
    return { ok: false, error: "frames must be UTF-8 JSON text, not binary" };
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { ok: false, error: "frame must be JSON" };
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "frame must be a JSON object" };
  }

  const { type, prompt, model } = body as Record<string, unknown>;

  if (type !== "prompt") {
    return {
      ok: false,
      error: `unknown frame type ${JSON.stringify(type)}; expected "prompt"`,
    };
  }

  if (typeof prompt !== "string" || prompt.trim().length === 0) {
    return { ok: false, error: "`prompt` must be a non-empty string" };
  }

  if (model !== undefined && typeof model !== "string") {
    return { ok: false, error: "`model` must be a string" };
  }

  return {
    ok: true,
    message: model === undefined ? { type, prompt } : { type, prompt, model },
  };
}
