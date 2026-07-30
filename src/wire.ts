/**
 * The events the turn produces. Every one of these is a row in the `events`
 * table *before* it reaches a client, and each carries the `seq` that row was
 * assigned.
 *
 * Deliberately a flat, small vocabulary rather than pi's full `AgentEvent`
 * union: it started life as newline-delimited JSON on `POST /chat`, and
 * feat-007 moved it onto WebSocket frames without changing a field. That it
 * survived the transport swap is the reason it was written this way.
 */
export type WireEvent =
  | { type: "start"; model: string; thread: string }
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "tool_call"; toolCallId: string; toolName: string; args: unknown }
  | {
      type: "tool_result";
      toolCallId: string;
      toolName: string;
      isError: boolean;
      result: unknown;
    }
  | {
      type: "done";
      text: string;
      echoCalls: number;
      stopReason?: string;
      usage: TurnUsage;
    }
  | { type: "error"; message: string };

/**
 * Token counts for one `/chat` turn, summed over every provider request the
 * turn made (a turn with tool calls makes more than one).
 *
 * **There is no cost field, on purpose.** z.ai's coding plan is
 * subscription-priced and publishes no per-token rates, so `src/model.ts`
 * carries `cost: 0` and any dollar figure derived from it would be fiction.
 * feat-017 has to price 90 eval runs some other way; these counts are the raw
 * material it gets.
 */
export interface TurnUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Subset of `output`. Only present when the provider reported a breakdown. */
  reasoning?: number;
  totalTokens: number;
  /** How many provider requests this turn made. */
  requests: number;
}

export function emptyTurnUsage(): TurnUsage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    requests: 0,
  };
}

/** Accumulate one assistant message's usage into a turn total. */
export function addUsage(
  total: TurnUsage,
  usage:
    | {
        input?: number;
        output?: number;
        cacheRead?: number;
        cacheWrite?: number;
        reasoning?: number;
        totalTokens?: number;
      }
    | undefined,
): TurnUsage {
  if (!usage) return total;
  total.input += usage.input ?? 0;
  total.output += usage.output ?? 0;
  total.cacheRead += usage.cacheRead ?? 0;
  total.cacheWrite += usage.cacheWrite ?? 0;
  total.totalTokens += usage.totalTokens ?? 0;
  total.requests += 1;
  // Left undefined rather than zero when the provider reports no breakdown —
  // "not reported" and "zero reasoning tokens" are different facts.
  if (usage.reasoning !== undefined) {
    total.reasoning = (total.reasoning ?? 0) + usage.reasoning;
  }
  return total;
}

/**
 * What actually goes on the wire: the stored event plus the `seq` the DO
 * assigned it. `seq` lives in the `events` table's primary key, not in the
 * stored payload, so a replayed event and a live one carry the same number
 * from the same source.
 *
 * Events are persisted before they are emitted. The client therefore never
 * sees a `seq` it could not resume from.
 */
export type StreamedEvent = WireEvent & { seq: number };

/**
 * Frames about the *connection* rather than about the turn. These are never
 * stored and never numbered.
 *
 * They are a separate union on purpose. `seq` is the resume cursor, and
 * feat-008 replays `WHERE seq > lastSeq` against the `events` table; anything
 * that carried a `seq` without being a row in that table would be a second
 * numbering, and a resuming client could not tell the two apart. So a socket
 * frame reports the cursor (`lastEventSeq`, read from the events table) and
 * never mints one.
 *
 * - `attached` — sent once per connection. `lastEventSeq` is where this thread's
 *   log currently ends, which is the cursor a client that has seen nothing
 *   should resume from.
 * - `rejected` — the client's frame was refused *before* any turn began, so
 *   nothing was written. A provider failure mid-turn is a stored `error` event
 *   instead; the distinction is "did this leave a trace in the transcript".
 */
export type SocketEvent =
  | { type: "attached"; thread: string; lastEventSeq: number }
  | { type: "rejected"; message: string };

/** One WebSocket text frame: exactly one JSON object, no framing of our own. */
export function encodeFrame(event: StreamedEvent | SocketEvent): string {
  return JSON.stringify(event);
}
