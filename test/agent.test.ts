import { describe, expect, test } from "bun:test";
import { DEFAULT_MODEL_ID, resolveModel, ZAI_BASE_URL } from "../src/model";
import { streamFn } from "../src/stream";
import { createEchoTool } from "../src/tools/echo";
import { encodeFrame } from "../src/wire";

describe("resolveModel", () => {
  test("defaults, and every model targets z.ai's completions endpoint", () => {
    expect(resolveModel().id).toBe(DEFAULT_MODEL_ID);
    for (const id of ["glm-4.5-air", "glm-4.7", "glm-5.2"]) {
      const model = resolveModel(id);
      expect(model.id).toBe(id);
      expect(model.api).toBe("openai-completions");
      expect(model.baseUrl).toBe(ZAI_BASE_URL);
    }
  });

  test("rejects an unknown id rather than silently falling back", () => {
    expect(() => resolveModel("gpt-4")).toThrow(/Unknown model/);
  });
});

describe("echo tool", () => {
  test("echoes, and reports the count the host handed it", async () => {
    const seen: string[] = [];
    const tool = createEchoTool((text) => {
      seen.push(text);
      return seen.length;
    });

    const first = await tool.execute("call-1", { text: "hello" });
    const second = await tool.execute("call-2", { text: "again" });

    expect(seen).toEqual(["hello", "again"]);
    expect(first.details).toEqual({ echoed: "hello", echoCallsInThisThread: 1 });
    expect(second.details).toEqual({
      echoed: "again",
      echoCallsInThisThread: 2,
    });
    // The model sees the count too — that is what makes it usable as evidence.
    expect(first.content[0]).toEqual({
      type: "text",
      text: JSON.stringify({ echoed: "hello", echoCallsInThisThread: 1 }),
    });
  });
});

describe("streamFn", () => {
  test("a missing key becomes a stream error, not a throw", async () => {
    const model = resolveModel();
    // The contract the agent loop relies on: failures arrive as events.
    const stream = await streamFn(model, { messages: [] }, {});

    const types: string[] = [];
    for await (const event of stream) types.push(event.type);

    expect(types).toEqual(["error"]);
    const result = await stream.result();
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toMatch(/No API key/);
  });
});

describe("encodeFrame", () => {
  test("one WebSocket frame is exactly one JSON object, no framing of our own", () => {
    expect(encodeFrame({ type: "text", delta: "hi", seq: 4 })).toBe(
      '{"type":"text","delta":"hi","seq":4}',
    );
  });

  test("a connection frame carries no seq", () => {
    // `seq` is the resume cursor and belongs only to rows in the `events`
    // table. A socket frame reports where the log ends; it never mints a
    // number of its own, or the replay would be running against two sequences.
    const instance = { id: "i-1", boots: 3, ageMs: 12, sockets: 1 };
    const frame = JSON.parse(
      encodeFrame({
        type: "attached",
        thread: "alpha",
        lastEventSeq: 17,
        instance,
      }),
    );
    expect(frame).toEqual({
      type: "attached",
      thread: "alpha",
      lastEventSeq: 17,
      instance,
    });
    expect(frame).not.toHaveProperty("seq");
  });

  test("a `resumed` frame carries no seq either — it describes the replay", () => {
    const frame = JSON.parse(
      encodeFrame({
        type: "resumed",
        thread: "alpha",
        from: 12,
        replaying: 5,
        lastEventSeq: 17,
        turnInFlight: true,
        instance: { id: "i-1", boots: 3, ageMs: 12, sockets: 1 },
      }),
    );
    expect(frame).not.toHaveProperty("seq");
    expect(frame.replaying).toBe(5);
    // The five events that follow carry seq 13..17, all of them out of the
    // events table's own primary key.
    expect(frame.lastEventSeq - frame.from).toBe(frame.replaying);
  });
});
