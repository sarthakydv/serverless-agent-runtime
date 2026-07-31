/**
 * What a client is allowed to say over the socket, and how it is parsed.
 *
 * Kept as a pure function over a frame so it is testable without a Workers
 * runtime, matching `parseRoute` and `checkAuth`. The Durable Object's
 * `webSocketMessage` handler does nothing but call this and act on the result.
 *
 * The vocabulary is two frames wide. feat-007 had only `prompt` and rejected
 * everything else by name, including `resume`; feat-008 added `resume` against
 * the discriminated `type` field that was put here for it.
 */

import { type Arm, ARMS, isArm } from "./arm";

/** A frame the client sent. */
export type ClientMessage =
  | {
      type: "prompt";
      prompt: string;
      /** Optional model id; `resolveModel` rejects unknown ids rather than falling back. */
      model?: string;
      /**
       * feat-019 — which tool surface this turn runs with. Defaults to
       * {@link DEFAULT_ARM}, so every client written before this field existed
       * keeps getting the surface it was written against.
       *
       * Refused rather than defaulted when it is present and unrecognised. A
       * typo silently falling back to `tools` would put arm A's numbers in arm
       * B's column, which is the one mistake a comparison cannot survive.
       */
      arm?: Arm;
    }
  | {
      /**
       * Join the live stream, replaying everything after `lastSeq` first.
       *
       * `lastSeq` is the highest `seq` this client has actually seen — 0 from a
       * client that has seen nothing, which replays the thread from the
       * beginning. It is the client's own cursor and not a request for a range:
       * the server decides what follows it.
       */
      type: "resume";
      lastSeq: number;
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

  const { type, prompt, model, arm, lastSeq } = body as Record<string, unknown>;

  if (type === "resume") {
    // An integer, because it is compared against a SQLite AUTOINCREMENT
    // primary key. `5.5` or `"5"` would still satisfy `> ?` in SQLite and
    // replay something plausible, which is the kind of nearly-right that a
    // cursor must not tolerate.
    if (typeof lastSeq !== "number" || !Number.isInteger(lastSeq)) {
      return { ok: false, error: "`lastSeq` must be an integer" };
    }
    if (lastSeq < 0) {
      return { ok: false, error: "`lastSeq` must not be negative" };
    }
    return { ok: true, message: { type, lastSeq } };
  }

  if (type !== "prompt") {
    return {
      ok: false,
      error: `unknown frame type ${JSON.stringify(type)}; expected "prompt" or "resume"`,
    };
  }

  if (typeof prompt !== "string" || prompt.trim().length === 0) {
    return { ok: false, error: "`prompt` must be a non-empty string" };
  }

  if (model !== undefined && typeof model !== "string") {
    return { ok: false, error: "`model` must be a string" };
  }

  if (arm !== undefined && !isArm(arm)) {
    return {
      ok: false,
      error: `\`arm\` must be one of ${ARMS.join(", ")}; got ${JSON.stringify(arm)}`,
    };
  }

  return {
    ok: true,
    message: {
      type,
      prompt,
      ...(model === undefined ? {} : { model }),
      ...(arm === undefined ? {} : { arm }),
    },
  };
}
