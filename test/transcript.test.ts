import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  repairTranscript,
  Transcript,
  type TranscriptStorage,
} from "../src/transcript";
import { addUsage, emptyTurnUsage } from "../src/wire";

/**
 * A real SQLite engine standing in for the Durable Object's. The point is that
 * the transaction is exercised for real — `transactionSync` rolling back is the
 * property feat-006 rests on, and asserting it against a mock would assert
 * nothing.
 */
function storage(): TranscriptStorage {
  const db = new Database(":memory:");
  return {
    sql: {
      exec(query: string, ...bindings: unknown[]) {
        const rows = db.query(query).all(...(bindings as never[])) as Record<
          string,
          unknown
        >[];
        return { toArray: () => rows };
      },
    },
    transactionSync<T>(closure: () => T): T {
      return db.transaction(closure)();
    },
  };
}

function userMessage(text: string): AgentMessage {
  return { role: "user", content: text, timestamp: 1 };
}

function assistantMessage(
  content: AgentMessage extends { role: "assistant" } ? never : any[],
  extra: Record<string, unknown> = {},
): AgentMessage {
  return {
    role: "assistant",
    content,
    api: "openai-completions",
    provider: "zai",
    model: "glm-4.7",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 2,
    ...extra,
  } as AgentMessage;
}

function toolCall(id: string): any {
  return { type: "toolCall", id, name: "echo", arguments: { text: "hi" } };
}

function toolResult(id: string): AgentMessage {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: "echo",
    content: [{ type: "text", text: "{}" }],
    isError: false,
    timestamp: 3,
  };
}

describe("Transcript.append", () => {
  test("writes both tables and hands back monotonic seqs", () => {
    const transcript = new Transcript(storage());

    const first = transcript.append({
      messages: [userMessage("hello")],
      events: [{ type: "start", model: "glm-4.7", thread: "t" }],
    });
    const second = transcript.append({
      events: [
        { type: "text", delta: "a" },
        { type: "text", delta: "b" },
      ],
    });

    expect(first.messageSeqs).toEqual([1]);
    expect(first.eventSeqs).toEqual([1]);
    expect(second.messageSeqs).toEqual([]);
    expect(second.eventSeqs).toEqual([2, 3]);
    expect(transcript.summary()).toEqual({
      messages: 1,
      events: 3,
      lastEventSeq: 3,
    });
  });

  test("an empty write touches nothing", () => {
    const transcript = new Transcript(storage());
    expect(transcript.append({})).toEqual({ messageSeqs: [], eventSeqs: [] });
    expect(transcript.summary().messages).toBe(0);
  });

  test("a message and its events are one transaction — a failed event rolls the message back", () => {
    const transcript = new Transcript(storage());
    transcript.append({ messages: [userMessage("committed")] });

    // Circular structure: JSON.stringify throws while serializing the event,
    // after the message row has already been inserted inside the transaction.
    const circular: Record<string, unknown> = { type: "tool_result" };
    circular.self = circular;

    expect(() =>
      transcript.append({
        messages: [userMessage("should not survive")],
        events: [circular as never],
      }),
    ).toThrow();

    // The half-written turn is gone. Not "one message and no event" — nothing.
    const stored = transcript.storedMessages();
    expect(stored).toHaveLength(1);
    expect(stored[0]!.message).toEqual(userMessage("committed"));
    expect(transcript.summary().events).toBe(0);
  });
});

describe("Transcript round-trip", () => {
  test("a full AgentMessage survives storage byte-for-byte", () => {
    const transcript = new Transcript(storage());
    const assistant = assistantMessage([toolCall("call-1")], {
      stopReason: "toolUse",
      usage: {
        input: 11,
        output: 22,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 7,
        totalTokens: 33,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });

    transcript.append({ messages: [userMessage("go")] });
    transcript.append({ messages: [assistant] });
    transcript.append({ messages: [toolResult("call-1")] });

    const stored = transcript.storedMessages();
    expect(stored.map((row) => row.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
    ]);
    // Tool call ids and usage have to survive — the next turn's context is
    // rejected by the provider without the ids, and feat-017 needs the counts.
    expect(stored[1]!.message).toEqual(assistant);
    expect(transcript.loadMessages()).toEqual([
      userMessage("go"),
      assistant,
      toolResult("call-1"),
    ]);
  });

  test("eventsSince is a cursor, and replaying twice yields each event once", () => {
    const transcript = new Transcript(storage());
    for (const delta of ["a", "b", "c"]) {
      transcript.append({ events: [{ type: "text", delta }] });
    }

    expect(transcript.eventsSince(0).map((row) => row.seq)).toEqual([1, 2, 3]);
    expect(transcript.eventsSince(1).map((row) => row.event)).toEqual([
      { type: "text", delta: "b" },
      { type: "text", delta: "c" },
    ]);
    expect(transcript.eventsSince(3)).toEqual([]);
  });
});

describe("repairTranscript", () => {
  test("a complete transcript is left alone", () => {
    const messages = [
      userMessage("go"),
      assistantMessage([toolCall("call-1")], { stopReason: "toolUse" }),
      toolResult("call-1"),
      assistantMessage([{ type: "text", text: "done" }]),
    ];
    expect(repairTranscript(messages)).toEqual(messages);
  });

  test("a turn that died between the tool call and its result is dropped", () => {
    const messages = [
      userMessage("go"),
      assistantMessage([toolCall("call-1")], { stopReason: "toolUse" }),
    ];
    expect(repairTranscript(messages)).toEqual([userMessage("go")]);
  });

  test("an assistant message with no content is dropped wherever it is", () => {
    const failed = assistantMessage([], {
      stopReason: "error",
      errorMessage: "boom",
    });
    const answer = assistantMessage([{ type: "text", text: "ok" }]);
    expect(repairTranscript([userMessage("go"), failed, answer])).toEqual([
      userMessage("go"),
      answer,
    ]);
  });

  test("a trailing user message is kept — the user typed it", () => {
    const messages = [
      userMessage("first"),
      assistantMessage([{ type: "text", text: "ok" }]),
      userMessage("second, never answered"),
    ];
    expect(repairTranscript(messages)).toEqual(messages);
  });
});

describe("addUsage", () => {
  test("sums a turn across its provider requests", () => {
    const total = emptyTurnUsage();
    addUsage(total, {
      input: 100,
      output: 20,
      cacheRead: 1,
      cacheWrite: 2,
      reasoning: 5,
      totalTokens: 120,
    });
    addUsage(total, {
      input: 150,
      output: 30,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 8,
      totalTokens: 180,
    });

    expect(total).toEqual({
      input: 250,
      output: 50,
      cacheRead: 1,
      cacheWrite: 2,
      reasoning: 13,
      totalTokens: 300,
      requests: 2,
    });
  });

  test("`reasoning` stays absent when the provider never reported it", () => {
    const total = emptyTurnUsage();
    addUsage(total, { input: 1, output: 1, totalTokens: 2 });
    expect(total.reasoning).toBeUndefined();
    expect(total.requests).toBe(1);
  });
});
