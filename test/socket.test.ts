import { describe, expect, test } from "bun:test";
import { parseClientMessage } from "../src/socket";

describe("parseClientMessage", () => {
  test("a prompt frame, with and without a model", () => {
    expect(parseClientMessage('{"type":"prompt","prompt":"hello"}')).toEqual({
      ok: true,
      message: { type: "prompt", prompt: "hello" },
    });
    expect(
      parseClientMessage('{"type":"prompt","prompt":"hi","model":"glm-4.7"}'),
    ).toEqual({
      ok: true,
      message: { type: "prompt", prompt: "hi", model: "glm-4.7" },
    });
  });

  test("`model` is omitted rather than set to undefined when absent", () => {
    // resolveModel distinguishes "not supplied" (use the default) from an
    // unknown id (reject). An explicit `model: undefined` key would survive
    // JSON.stringify nowhere but would show up in an object comparison, so the
    // shape is pinned here.
    const parsed = parseClientMessage('{"type":"prompt","prompt":"hello"}');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(Object.keys(parsed.message)).toEqual(["type", "prompt"]);
  });

  test("a resume frame carries the client's own cursor", () => {
    expect(parseClientMessage('{"type":"resume","lastSeq":42}')).toEqual({
      ok: true,
      message: { type: "resume", lastSeq: 42 },
    });
    // 0 is the cursor of a client that has seen nothing, and it replays the
    // whole thread. It is a legitimate value, not a missing one.
    expect(parseClientMessage('{"type":"resume","lastSeq":0}')).toEqual({
      ok: true,
      message: { type: "resume", lastSeq: 0 },
    });
  });

  test("a cursor that is not a whole number is refused, not coerced", () => {
    // `seq` is a SQLite AUTOINCREMENT primary key. `"7"` and `7.5` would both
    // satisfy `WHERE seq > ?` and replay something almost right, which is worse
    // than replaying nothing.
    const cases: [string, RegExp][] = [
      ['{"type":"resume"}', /`lastSeq` must be an integer/],
      ['{"type":"resume","lastSeq":"7"}', /`lastSeq` must be an integer/],
      ['{"type":"resume","lastSeq":7.5}', /`lastSeq` must be an integer/],
      ['{"type":"resume","lastSeq":null}', /`lastSeq` must be an integer/],
      ['{"type":"resume","lastSeq":-1}', /must not be negative/],
    ];

    for (const [frame, expected] of cases) {
      const parsed = parseClientMessage(frame);
      expect(parsed.ok).toBe(false);
      if (parsed.ok) continue;
      expect(parsed.error).toMatch(expected);
    }
  });

  test("binary frames are refused, not decoded", () => {
    expect(parseClientMessage(new ArrayBuffer(8))).toEqual({
      ok: false,
      error: "frames must be UTF-8 JSON text, not binary",
    });
  });

  test("malformed frames are refused with a reason, never thrown", () => {
    const cases: [string, RegExp][] = [
      ["not json at all", /must be JSON/],
      ["[1,2,3]", /must be a JSON object/],
      ['"a string"', /must be a JSON object/],
      ["null", /must be a JSON object/],
      ['{"prompt":"hello"}', /unknown frame type/],
      ['{"type":"replay","lastSeq":3}', /unknown frame type/],
      ['{"type":"prompt"}', /non-empty string/],
      ['{"type":"prompt","prompt":"   "}', /non-empty string/],
      ['{"type":"prompt","prompt":42}', /non-empty string/],
      ['{"type":"prompt","prompt":"hi","model":7}', /`model` must be a string/],
    ];

    for (const [frame, expected] of cases) {
      const parsed = parseClientMessage(frame);
      expect(parsed.ok).toBe(false);
      if (parsed.ok) continue;
      expect(parsed.error).toMatch(expected);
    }
  });

  test("feat-019's arm: carried when given, absent when not", () => {
    expect(
      parseClientMessage('{"type":"prompt","prompt":"hi","arm":"code"}'),
    ).toEqual({
      ok: true,
      message: { type: "prompt", prompt: "hi", arm: "code" },
    });
    // Absent rather than defaulted here. The Durable Object applies
    // DEFAULT_ARM, so every client written before this field existed keeps
    // getting the surface it was written against, and the frame stays a record
    // of what the client actually said.
    const plain = parseClientMessage('{"type":"prompt","prompt":"hi"}');
    expect(plain.ok && "arm" in plain.message).toBe(false);
  });

  test("an arm that is not an arm is refused, never quietly defaulted", () => {
    // The one error the comparison cannot survive: `--arm tool` running arm A
    // and writing the result into arm B's column.
    for (const bad of ['"tool"', '"TOOLS"', '"js"', "7", "null", "true"]) {
      const parsed = parseClientMessage(
        `{"type":"prompt","prompt":"hi","arm":${bad}}`,
      );
      expect(parsed.ok).toBe(false);
      if (parsed.ok) continue;
      expect(parsed.error).toMatch(/`arm` must be one of tools, code/);
    }
  });
});
