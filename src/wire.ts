/**
 * The newline-delimited JSON the chat route streams back.
 *
 * Deliberately a flat, small vocabulary rather than pi's full `AgentEvent`
 * union: feat-007 replaces this transport with a WebSocket and feat-006 stores
 * these as rows in the `events` table, so the shape has to survive both. One
 * JSON object per line, no framing beyond `\n`.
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

export function encodeWireEvent(event: WireEvent | StreamedEvent): string {
  return JSON.stringify(event) + "\n";
}
