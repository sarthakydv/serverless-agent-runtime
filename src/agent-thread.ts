import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import { DurableObject } from "cloudflare:workers";
import { offersSubprotocol, WS_SUBPROTOCOL } from "./auth";
import type { Env } from "./env";
import { runSpike, type SpikeResult } from "./isolate";
import { resolveModel } from "./model";
import { parseClientMessage } from "./socket";
import { streamFn } from "./stream";
import { createEchoTool } from "./tools/echo";
import {
  Transcript,
  type StoredEvent,
  type StoredMessage,
  type TranscriptWrite,
} from "./transcript";
import {
  addUsage,
  emptyTurnUsage,
  encodeFrame,
  type SocketEvent,
  type StreamedEvent,
  type TurnUsage,
  type WireEvent,
} from "./wire";

const SYSTEM_PROMPT = [
  "You are a coding agent running inside a Cloudflare Durable Object.",
  "You have one tool, `echo`. When the user asks you to echo something, call",
  "it rather than answering from memory, then state both the echoed text and",
  "the echoCallsInThisThread value the tool returned.",
  "Keep replies to a couple of sentences.",
].join(" ");

/**
 * One Durable Object per conversation thread. Its SQLite database is the whole
 * persistence layer — there is no external database.
 *
 * `tenantId` is captured here, in the constructor, from the DO's own identity.
 * It is never a method parameter, never something the model can supply, and
 * never something sandbox code can name. Everything tenant-scoped that gets
 * built later (the file table, the capability stubs) reads it from this field.
 */
export class AgentThread extends DurableObject<Env> {
  readonly tenantId: string;
  private readonly transcript: Transcript;

  /**
   * Whether a turn is running right now. **Deliberately the only piece of
   * per-turn state held in instance memory, and deliberately not persisted.**
   *
   * A running turn is an awaited promise inside `webSocketMessage`, which pins
   * this instance in memory for its whole duration — so within the lifetime the
   * flag describes, the flag cannot be lost. And if the instance *does* die,
   * losing the flag is the correct outcome: the turn it was guarding died with
   * it, and a lock persisted in SQLite would survive as a lock nothing will ever
   * release.
   *
   * Everything else a client needs is durable and instance-independent: the
   * thread identity is the Durable Object's own id, and the stream is the
   * `events` table. There is no socket set, no buffered text, and no cursor in
   * memory here — `this.ctx.getWebSockets()` enumerates the live sockets from
   * the runtime instead, which is what makes feat-008's eviction survivable.
   */
  private turnInFlight = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);

    // `id.name` is present when the DO was addressed via idFromName, which is
    // how the router addresses it. The hex id is the fallback and is equally
    // stable.
    this.tenantId = ctx.id.name ?? ctx.id.toString();

    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key    TEXT PRIMARY KEY,
        value  INTEGER NOT NULL
      );
    `);

    // Creates the `messages` and `events` tables if they are not there yet.
    // Runs on every wake, which is cheap and is what makes a cold DO able to
    // serve history without a separate migration step.
    this.transcript = new Transcript(ctx.storage);
  }

  /** Increment the thread counter and return the new value. */
  bump(): number {
    return this.increment("counter");
  }

  /** Read the thread counter without touching it. */
  count(): number {
    return this.read("counter");
  }

  /** The tenant identity this instance is bound to. */
  tenant(): string {
    return this.tenantId;
  }

  /**
   * Load a dynamic worker from source and call it. The isolate is created from
   * inside the DO — the DO is the capability host, so this is where code mode
   * has to originate.
   */
  spike(): Promise<SpikeResult> {
    return runSpike(this.env.LOADER);
  }

  /**
   * Accept the WebSocket upgrade. This is the thread's only turn transport —
   * `POST /chat` was removed in feat-007.
   *
   * A `fetch` handler rather than an RPC method because the Durable Object has
   * to be the peer that owns the socket, and the server half of the pair only
   * travels back out on a 101 response.
   *
   * **`ctx.acceptWebSocket`, not `server.accept()`.** The two differ in where
   * the connection lives: `server.accept()` would oblige this class to keep its
   * own `Set<WebSocket>` and its own listeners in instance memory — precisely
   * the state that does not survive eviction — whereas the hibernatable accept
   * hands socket ownership to the runtime and gives back
   * `this.ctx.getWebSockets()` as the fan-out list. Choosing it now is a
   * state-shape decision, so that feat-008 has nothing to unpick.
   *
   * **It is not a hibernation claim.** Nothing here has been evicted and woken.
   * There is no `serializeAttachment`, no auto-response, and no resume
   * protocol; a client that reconnects mid-turn currently rejoins the live
   * stream and misses what it was disconnected for. Replaying
   * `WHERE seq > lastSeq` and proving a real eviction is feat-008's check, and
   * this feature does not pre-claim it.
   */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return errorResponse(
        "this route requires an `Upgrade: websocket` request",
        426,
      );
    }

    const [client, server] = Object.values(new WebSocketPair()) as [
      WebSocket,
      WebSocket,
    ];
    this.ctx.acceptWebSocket(server);

    // Where this thread's log currently ends. A client records it as its
    // starting cursor and advances it from the `seq` on every event after —
    // which is all feat-008 needs it to have been doing.
    this.sendTo(server, {
      type: "attached",
      thread: this.tenantId,
      lastEventSeq: this.transcript.summary().lastEventSeq,
    });

    // Echo only the plain label, never the subprotocol that carried the secret:
    // there is no reason for the handshake response to mirror a credential back
    // across the wire.
    const offered = request.headers.get("sec-websocket-protocol");
    const headers = offersSubprotocol(offered)
      ? { "sec-websocket-protocol": WS_SUBPROTOCOL }
      : undefined;

    return new Response(null, { status: 101, webSocket: client, headers });
  }

  /**
   * One client frame. Awaited rather than detached: the pending promise is what
   * keeps this instance alive for the length of the turn.
   */
  override async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    const parsed = parseClientMessage(message);
    if (!parsed.ok) {
      this.sendTo(ws, { type: "rejected", message: parsed.error });
      return;
    }

    // One turn at a time. A second prompt arriving mid-turn would interleave
    // two agent loops over one transcript, and the `events` table would record
    // an interleaving no client could untangle. Refused, not queued — the
    // caller finds out rather than waiting on something it cannot see.
    if (this.turnInFlight) {
      this.sendTo(ws, {
        type: "rejected",
        message: "a turn is already running on this thread",
      });
      return;
    }

    this.turnInFlight = true;
    try {
      await this.runTurn(parsed.message.prompt, parsed.message.model, ws);
    } finally {
      this.turnInFlight = false;
    }
  }

  /** Complete the closing handshake from our side. */
  override async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
  ): Promise<void> {
    // 1006 is "abnormal closure" and is not a code a peer is allowed to send
    // back; a tab that simply went away produces it.
    ws.close(code === 1006 ? 1000 : code, reason);
  }

  override async webSocketError(_ws: WebSocket, error: unknown): Promise<void> {
    console.error(`websocket error on thread ${this.tenantId}:`, error);
  }

  /**
   * Run one agent turn, persisting every event and broadcasting it to whatever
   * sockets are attached.
   *
   * `rejectedTo` is the socket that asked, used only for refusals that leave no
   * trace in the transcript (bad model id, missing key). Once the turn starts,
   * everything goes to every attached socket, because everything from that
   * point on is a row in the `events` table and the table has no notion of who
   * asked.
   */
  private async runTurn(
    prompt: string,
    modelId: string | undefined,
    rejectedTo: WebSocket,
  ): Promise<void> {
    // The key lives in the DO's env and nowhere else. It is read here, held in
    // a closure, and handed to the provider call. It is never written to
    // storage and never enters an isolate's scope.
    const apiKey = this.env.ZAI_API_KEY;
    if (!apiKey) {
      this.sendTo(rejectedTo, {
        type: "rejected",
        message: "ZAI_API_KEY is not configured",
      });
      return;
    }

    let model;
    try {
      model = resolveModel(modelId);
    } catch (err) {
      this.sendTo(rejectedTo, { type: "rejected", message: messageOf(err) });
      return;
    }

    // Events waiting for the message row they complete. `hold` defers an event
    // to the next transaction; every transaction writes held events first, so
    // an event can never be committed or sent out of sequence.
    let held: WireEvent[] = [];
    const hold = (event: WireEvent): void => {
      held.push(event);
    };

    /**
     * The only write path. One `Transcript.append` is one SQLite transaction,
     * so a message row and the events that complete it commit together or not
     * at all.
     *
     * Persist first, send second — unchanged from the POST transport, and the
     * reason the transport swap needed no rethink. The client is never shown a
     * `seq` that is not already durable and therefore not already resumable.
     */
    const commit = async (write: TranscriptWrite): Promise<void> => {
      const events =
        held.length > 0
          ? [...held, ...(write.events ?? [])]
          : (write.events ?? []);
      held = [];
      const { eventSeqs } = this.transcript.append({
        messages: write.messages,
        events,
      });
      for (let i = 0; i < events.length; i++) {
        this.broadcast({ ...events[i]!, seq: eventSeqs[i]! });
      }
    };

    const usage = emptyTurnUsage();

    const agent = new Agent({
      streamFn,
      getApiKey: () => apiKey,
      sessionId: this.tenantId,
      initialState: {
        systemPrompt: SYSTEM_PROMPT,
        model,
        tools: [createEchoTool((text) => this.recordEcho(text))],
        // The context for this turn comes out of SQLite, not out of memory. A
        // cold Durable Object — first request after a restart, an eviction, or
        // a redeploy — reconstructs the whole conversation here.
        messages: this.transcript.loadMessages(),
      },
    });

    agent.subscribe((event) => this.forward(event, commit, hold, usage));

    try {
      // Held, not sent: it commits in the same transaction as the user
      // message, which the loop emits a moment later. The two are the same
      // fact — this turn began — recorded in both tables.
      hold({ type: "start", model: model.id, thread: this.tenantId });
      await agent.prompt(prompt);

      // The loop reports provider failures through state, not by throwing.
      if (agent.state.errorMessage) {
        await commit({
          events: [{ type: "error", message: agent.state.errorMessage }],
        });
      }

      await commit({
        events: [
          {
            type: "done",
            text: lastAssistantText(agent.state.messages),
            echoCalls: this.read("echo_calls"),
            stopReason: lastStopReason(agent.state.messages),
            usage,
          },
        ],
      });
    } catch (err) {
      await commit({ events: [{ type: "error", message: messageOf(err) }] });
    }
  }

  /**
   * Send one event to every attached socket.
   *
   * The socket list comes from the runtime, not from a field on this instance.
   * That is the whole reason `ctx.acceptWebSocket` was used: there is no
   * in-memory registry to lose. A send that throws is swallowed — the socket is
   * mid-close, and the `events` table is the record of what happened, not the
   * delivery.
   */
  private broadcast(event: StreamedEvent): void {
    const frame = encodeFrame(event);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(frame);
      } catch {
        // Closing or closed. Nothing to do: the event is already durable.
      }
    }
  }

  /** Send a connection-level frame to one socket. Never stored, never numbered. */
  private sendTo(ws: WebSocket, event: SocketEvent): void {
    try {
      ws.send(encodeFrame(event));
    } catch {
      // Same as above.
    }
  }

  /**
   * Translate pi's agent events into the wire vocabulary and persist them.
   *
   * Which writes are paired, and why:
   *
   * - **deltas** are written through, one transaction each. They have no
   *   message counterpart — a delta is a fragment, not a message — and the
   *   resume cursor needs them durable as they arrive.
   * - **`tool_call`** is written through. The assistant message that requested
   *   it has already been committed by the time the tool starts.
   * - **`tool_result`** is held, so it lands in the same transaction as the
   *   tool-result message row the loop emits immediately after it. Same fact,
   *   both tables, one commit.
   * - **`message_end`** commits the message row together with anything held.
   */
  private async forward(
    event: AgentEvent,
    commit: (write: TranscriptWrite) => Promise<void>,
    hold: (event: WireEvent) => void,
    usage: TurnUsage,
  ): Promise<void> {
    switch (event.type) {
      case "message_update": {
        const inner = event.assistantMessageEvent;
        if (inner.type === "text_delta") {
          await commit({ events: [{ type: "text", delta: inner.delta }] });
        } else if (inner.type === "thinking_delta") {
          await commit({ events: [{ type: "thinking", delta: inner.delta }] });
        }
        return;
      }
      case "message_end": {
        const message = event.message;
        if ("role" in message && message.role === "assistant") {
          addUsage(usage, message.usage);
        }
        await commit({ messages: [message] });
        return;
      }
      case "tool_execution_start":
        await commit({
          events: [
            {
              type: "tool_call",
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              args: event.args,
            },
          ],
        });
        return;
      case "tool_execution_end":
        hold({
          type: "tool_result",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          isError: event.isError,
          result: event.result?.details ?? event.result,
        });
        return;
      default:
        return;
    }
  }

  /**
   * The stored transcript for this thread. Read-only — it exists so the
   * persistence can be inspected rather than taken on trust, and so a client
   * has something to hydrate from.
   */
  history(): ThreadHistory {
    const stored = this.transcript.storedMessages();
    return {
      thread: this.tenantId,
      ...this.transcript.summary(),
      /** Rows that survive repair — what the next turn will actually send. */
      contextMessages: this.transcript.loadMessages().length,
      echoCalls: this.read("echo_calls"),
      transcript: stored,
    };
  }

  /**
   * Replay for a resuming client: every event after `seq`, with the commit
   * timestamp. feat-008 flattens these into `StreamedEvent`s at send time; the
   * timestamp is here because it is what shows which rows were written in the
   * same transaction.
   */
  eventsSince(seq: number): StoredEvent[] {
    return this.transcript.eventsSince(seq);
  }

  /**
   * Count an `echo` execution in the DO's own database and return the new
   * total. The model cannot see or guess this number, so its appearance in the
   * final answer is the evidence that the tool call went through the DO.
   */
  private recordEcho(_text: string): number {
    return this.increment("echo_calls");
  }

  private increment(key: string): number {
    const row = this.ctx.storage.sql
      .exec<{ value: number }>(
        `INSERT INTO meta (key, value) VALUES (?, 1)
         ON CONFLICT(key) DO UPDATE SET value = value + 1
         RETURNING value;`,
        key,
      )
      .one();
    return row.value;
  }

  private read(key: string): number {
    const row = this.ctx.storage.sql
      .exec<{ value: number }>(`SELECT value FROM meta WHERE key = ?;`, key)
      .toArray()[0];
    return row?.value ?? 0;
  }
}

/** What `GET /thread/:id/history` returns. */
export interface ThreadHistory {
  thread: string;
  messages: number;
  events: number;
  lastEventSeq: number;
  contextMessages: number;
  echoCalls: number;
  transcript: StoredMessage[];
}

function lastAssistantText(messages: AgentMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message && "role" in message && message.role === "assistant") {
      return message.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("");
    }
  }
  return "";
}

function lastStopReason(messages: AgentMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message && "role" in message && message.role === "assistant") {
      return message.stopReason;
    }
  }
  return undefined;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorResponse(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }) + "\n", {
    status,
    headers: { "content-type": "application/json" },
  });
}
