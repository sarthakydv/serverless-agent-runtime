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
      ['{"type":"resume","lastSeq":3}', /unknown frame type/],
      ['{"prompt":"hello"}', /unknown frame type/],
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
});
