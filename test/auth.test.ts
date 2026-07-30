import { describe, expect, test } from "bun:test";
import { AUTH_HEADER, checkAuth } from "../src/auth";

describe("checkAuth", () => {
  test("accepts the configured secret", () => {
    expect(checkAuth("s3cret", "s3cret")).toEqual({ ok: true });
  });

  test("fails CLOSED when no secret is configured", () => {
    // This is the case that matters. If a missing binding fell through to
    // "allow", the deployed /chat route would be a public, unauthenticated,
    // token-spending endpoint — exactly what this module exists to prevent.
    for (const configured of [undefined, ""]) {
      const result = checkAuth("anything", configured);
      expect(result.ok).toBe(false);
      expect(result).toMatchObject({ status: 503 });
    }
  });

  test("a missing or wrong header is 401, not 503", () => {
    expect(checkAuth(null, "s3cret")).toMatchObject({ ok: false, status: 401 });
    expect(checkAuth("", "s3cret")).toMatchObject({ ok: false, status: 401 });
    expect(checkAuth("wrong", "s3cret")).toMatchObject({
      ok: false,
      status: 401,
    });
  });

  test("a same-length near miss is still rejected", () => {
    // Guards the constant-time compare: equal lengths take the byte-by-byte
    // path rather than the length short-circuit.
    expect(checkAuth("s3cres", "s3cret")).toMatchObject({
      ok: false,
      status: 401,
    });
    expect(checkAuth("s3cret ", "s3cret")).toMatchObject({
      ok: false,
      status: 401,
    });
  });

  test("the header name is the one the clients send", () => {
    expect(AUTH_HEADER).toBe("x-agent-secret");
  });
});
