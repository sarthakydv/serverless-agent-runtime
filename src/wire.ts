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
      served: ServedModel;
    }
  | { type: "error"; message: string };

/**
 * Which model actually answered, as distinct from which one was asked for.
 *
 * feat-017 needs this because z.ai aliases at least one model string on the
 * coding endpoint: `glm-4.5-air` is listed by `GET /models`, is accepted
 * without error, and answers as `glm-4.7` (measured — `docs/DECISIONS.md`,
 * 2026-07-31). feat-019's results table has one row per model, so an alias
 * that nothing notices puts a label on a row that never ran.
 *
 * `served` is the distinct set of model ids the provider reported across every
 * request this turn made, in order of first appearance. It is normally one
 * element. It is a list rather than a string because a turn with tool calls
 * makes several provider requests and there is nothing guaranteeing they are
 * routed identically — a turn that was served by two different models is a fact
 * worth being able to report rather than one worth averaging away.
 *
 * `pinned` is `served.length === 1 && served[0] === requested`. The eval harness
 * treats a false here as an invalid measurement, not as a failed task.
 */
export interface ServedModel {
  /** The model id the request asked for. */
  requested: string;
  /** Distinct model ids the provider reported, in order of first appearance. */
  served: string[];
  /** True iff exactly one model answered and it was the one requested. */
  pinned: boolean;
}

/**
 * Read the served model off one assistant message.
 *
 * pi-ai populates `AssistantMessage.responseModel` **only when the provider's
 * `model` field differs from the requested id** — see the
 * `chunk.model !== model.id` guard in its openai-completions stream. So an
 * absent `responseModel` has to be read as "the provider echoed the id", and
 * that reading is only safe because the provider was measured to send the field
 * at all: `scripts/model-probe.ts` prints the raw `chunk.model` for every tier
 * and z.ai carries it on every chunk. Do not infer this from documentation.
 */
export function servedModelOf(message: {
  model?: string;
  responseModel?: string;
}): string | undefined {
  return message.responseModel ?? message.model;
}

/** Fold one message's served model into the turn's set. */
export function addServed(served: ServedModel, id: string | undefined): ServedModel {
  if (id && !served.served.includes(id)) served.served.push(id);
  served.pinned = served.served.length === 1 && served.served[0] === served.requested;
  return served;
}

export function emptyServedModel(requested: string): ServedModel {
  return { requested, served: [], pinned: false };
}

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
 * Who is answering right now — read out of the runtime, not asserted by us.
 *
 * This exists for one reason: **closing a tab is not the same event as the
 * Durable Object being evicted.** A client that reconnects and gets its missing
 * tokens has demonstrated resume; it has demonstrated nothing at all about
 * hibernation unless the instance it reconnected to is provably not the
 * instance it left. These four fields are what separate the two claims:
 *
 * - `id` — minted in memory by the instance that reports it, and held nowhere
 *   else. A successor instance cannot reproduce it and a live instance cannot
 *   change it. Same id across a disconnect means **nothing was evicted**.
 * - `boots` — a row in the DO's own SQLite, incremented **only in the
 *   constructor**. It counts constructor entries, so it rises if and only if
 *   the class was instantiated again. Durable, so a fresh instance can still
 *   read what its predecessors did.
 * - `ageMs` — how long this instance has existed. A woken instance reports a
 *   small number no matter how old the thread is.
 * - `sockets` — `ctx.getWebSockets().length`. On a wake this is what shows the
 *   *connection* outlived the *instance*: a brand-new object, boots one higher,
 *   still holding the socket the runtime kept open for it. That is hibernation
 *   rather than a reconnect.
 *
 * Reading this over HTTP (`/history`) is self-defeating — the request itself
 * constructs the object it is asking about. It is honest only over a socket
 * that was already open.
 */
export interface InstanceInfo {
  id: string;
  boots: number;
  ageMs: number;
  sockets: number;
}

/**
 * Frames about the *connection* rather than about the turn. These are never
 * stored and never numbered.
 *
 * They are a separate union on purpose. `seq` is the resume cursor, and the
 * replay is `WHERE seq > lastSeq` against the `events` table; anything that
 * carried a `seq` without being a row in that table would be a second
 * numbering, and a resuming client could not tell the two apart. So a socket
 * frame reports the cursor (`lastEventSeq`, read from the events table) and
 * never mints one.
 *
 * - `attached` — sent once per connection. `lastEventSeq` is where this thread's
 *   log currently ends, which is the cursor a client that has seen nothing
 *   should resume from. **An attached socket is not yet a live one** — see
 *   `resumed`.
 * - `resumed` — the answer to a `{type:"resume", lastSeq}` frame, sent
 *   immediately *before* the replayed events so the client knows how many to
 *   expect. After the last of them the socket is live, and the next event it
 *   receives is a new one. `turnInFlight` says whether more is coming at all: a
 *   thread whose last stored event is not `done` and whose turn is no longer
 *   running was cut off, and the client is told rather than left waiting.
 * - `rejected` — the client's frame was refused *before* any turn began, so
 *   nothing was written. A provider failure mid-turn is a stored `error` event
 *   instead; the distinction is "did this leave a trace in the transcript".
 */
export type SocketEvent =
  | {
      type: "attached";
      thread: string;
      lastEventSeq: number;
      instance: InstanceInfo;
    }
  | {
      type: "resumed";
      thread: string;
      /** The cursor the client asked to resume from. */
      from: number;
      /** How many events follow this frame before the stream is live. */
      replaying: number;
      lastEventSeq: number;
      turnInFlight: boolean;
      instance: InstanceInfo;
    }
  | { type: "rejected"; message: string };

/** One WebSocket text frame: exactly one JSON object, no framing of our own. */
export function encodeFrame(event: StreamedEvent | SocketEvent): string {
  return JSON.stringify(event);
}
