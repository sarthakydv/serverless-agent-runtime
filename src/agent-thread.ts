import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { runSpike, type SpikeResult } from "./isolate";
import { resolveModel } from "./model";
import {
  probeSse,
  type SseProbeOptions,
  type SseProbeResult,
} from "./probe";
import { streamFn } from "./stream";
import { createEchoTool } from "./tools/echo";
import { encodeWireEvent, type WireEvent } from "./wire";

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
   * TEMPORARY — see `src/probe.ts`. Re-takes the feat-005 SSE-granularity
   * measurement from inside the DO, which is where the agent loop's provider
   * fetch actually happens. Removed once the number is recorded.
   */
  probeSse(
    options: Omit<SseProbeOptions, "where">,
  ): Promise<SseProbeResult> {
    return probeSse({ ...options, where: "durable-object" });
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

    const emit = async (event: WireEvent): Promise<void> => {
      if (!streamOpen) return;
      try {
        await writer.write(encoder.encode(encodeWireEvent(event)));
      } catch {
        // The client hung up. Let the turn finish so state stays consistent,
        // but stop trying to write.
        streamOpen = false;
      }
    };

    const agent = new Agent({
      streamFn,
      getApiKey: () => apiKey,
      sessionId: this.tenantId,
      initialState: {
        systemPrompt: SYSTEM_PROMPT,
        model,
        tools: [createEchoTool((text) => this.recordEcho(text))],
      },
    });

    agent.subscribe((event) => this.forward(event, emit));

    const turn = (async () => {
      try {
        await emit({ type: "start", model: model.id, thread: this.tenantId });
        await agent.prompt(prompt);

        // The loop reports provider failures through state, not by throwing.
        if (agent.state.errorMessage) {
          await emit({ type: "error", message: agent.state.errorMessage });
        }

        await emit({
          type: "done",
          text: lastAssistantText(agent.state.messages),
          echoCalls: this.read("echo_calls"),
          stopReason: lastStopReason(agent.state.messages),
        });
      } catch (err) {
        await emit({ type: "error", message: messageOf(err) });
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

  /** Translate pi's agent events into the wire vocabulary. */
  private async forward(
    event: AgentEvent,
    emit: (event: WireEvent) => Promise<void>,
  ): Promise<void> {
    switch (event.type) {
      case "message_update": {
        const inner = event.assistantMessageEvent;
        if (inner.type === "text_delta") {
          await emit({ type: "text", delta: inner.delta });
        } else if (inner.type === "thinking_delta") {
          await emit({ type: "thinking", delta: inner.delta });
        }
        return;
      }
      case "tool_execution_start":
        await emit({
          type: "tool_call",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: event.args,
        });
        return;
      case "tool_execution_end":
        await emit({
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
