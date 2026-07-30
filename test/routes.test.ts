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
  });

  test("trailing slashes are tolerated", () => {
    expect(parseRoute("/thread/alpha/bump/")).toEqual({
      kind: "thread",
      threadId: "alpha",
      action: "bump",
    });
  });

  // TEMPORARY, with src/probe.ts
  test("probe sites", () => {
    expect(parseRoute("/probe/sse/worker")).toEqual({
      kind: "probe",
      where: "worker",
    });
    expect(parseRoute("/probe/sse/do")).toEqual({
      kind: "probe",
      where: "do",
    });
    expect(parseRoute("/probe/sse/elsewhere")).toEqual({ kind: "not-found" });
    expect(parseRoute("/probe/sse")).toEqual({ kind: "not-found" });
  });

  test("unknown paths and unknown actions are not found", () => {
    expect(parseRoute("/")).toEqual({ kind: "not-found" });
    expect(parseRoute("/thread/alpha")).toEqual({ kind: "not-found" });
    expect(parseRoute("/thread/alpha/delete")).toEqual({ kind: "not-found" });
  });
});
