import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { runSpike, type SpikeResult } from "./isolate";
import { resolveModel } from "./model";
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
  encodeWireEvent,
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
   * Run one agent turn. The request body is `{ prompt, model? }`; the response
   * is a stream of newline-delimited `WireEvent`s.
   *
   * This is a `fetch` handler rather than an RPC method because the response
   * body has to stream — the RPC surface returns a settled value, and the whole
   * point of the check is that tokens arrive before the turn is over.
   */
  override async fetch(request: Request): Promise<Response> {
    let body: { prompt?: unknown; model?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return errorResponse("body must be JSON", 400);
    }

    const prompt = body.prompt;
    if (typeof prompt !== "string" || prompt.trim().length === 0) {
      return errorResponse("`prompt` must be a non-empty string", 400);
    }
    if (body.model !== undefined && typeof body.model !== "string") {
      return errorResponse("`model` must be a string", 400);
    }

    // The key lives in the DO's env and nowhere else. It is read here, held in
    // a closure, and handed to the provider call. It is never written to
    // storage and never enters an isolate's scope.
    const apiKey = this.env.ZAI_API_KEY;
    if (!apiKey) {
      return errorResponse("ZAI_API_KEY is not configured", 500);
    }

    let model;
    try {
      model = resolveModel(body.model);
    } catch (err) {
      return errorResponse(messageOf(err), 400);
    }

    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();
    let streamOpen = true;

    const send = async (event: StreamedEvent): Promise<void> => {
      if (!streamOpen) return;
      try {
        await writer.write(encoder.encode(encodeWireEvent(event)));
      } catch {
        // The client hung up. Let the turn finish so state stays consistent,
        // but stop trying to write.
        streamOpen = false;
      }
    };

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
     * Persist first, send second. The client is never shown a `seq` that is not
     * already durable and therefore not already resumable.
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
        await send({ ...events[i]!, seq: eventSeqs[i]! });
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

    const turn = (async () => {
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
      } finally {
        streamOpen = false;
        await writer.close().catch(() => {});
      }
    })();

    // The turn outlives the `fetch` return — the response body is still being
    // written after the Response object is handed back.
    this.ctx.waitUntil(turn);

    return new Response(readable, {
      headers: {
        "content-type": "application/x-ndjson",
        "cache-control": "no-store",
      },
    });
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
   * persistence can be inspected rather than taken on trust, and so feat-007's
   * client has something to hydrate from.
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
