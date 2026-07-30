import { describe, expect, test } from "bun:test";
import { parseRoute } from "../src/routes";

describe("parseRoute", () => {
  test("health", () => {
    expect(parseRoute("/health")).toEqual({ kind: "health" });
  });

  test("thread actions", () => {
    expect(parseRoute("/thread/alpha/bump")).toEqual({
      kind: "thread",
      threadId: "alpha",
      action: "bump",
    });
    expect(parseRoute("/thread/alpha/count")).toEqual({
      kind: "thread",
      threadId: "alpha",
      action: "count",
    });
    expect(parseRoute("/thread/alpha/spike")).toEqual({
      kind: "thread",
      threadId: "alpha",
      action: "spike",
    });
    expect(parseRoute("/thread/alpha/chat")).toEqual({
      kind: "thread",
      threadId: "alpha",
      action: "chat",
    });
    expect(parseRoute("/thread/alpha/history")).toEqual({
      kind: "thread",
      threadId: "alpha",
      action: "history",
    });
    expect(parseRoute("/thread/alpha/events")).toEqual({
      kind: "thread",
      threadId: "alpha",
      action: "events",
    });
  });

  test("trailing slashes are tolerated", () => {
    expect(parseRoute("/thread/alpha/bump/")).toEqual({
      kind: "thread",
      threadId: "alpha",
      action: "bump",
    });
  });

  test("unknown paths and unknown actions are not found", () => {
    expect(parseRoute("/")).toEqual({ kind: "not-found" });
    expect(parseRoute("/thread/alpha")).toEqual({ kind: "not-found" });
    expect(parseRoute("/thread/alpha/delete")).toEqual({ kind: "not-found" });
  });
});
