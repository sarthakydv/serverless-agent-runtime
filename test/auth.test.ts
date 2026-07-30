import { describe, expect, test } from "bun:test";
import {
  AUTH_HEADER,
  checkAuth,
  offersSubprotocol,
  secretFromSubprotocols,
  WS_SECRET_PREFIX,
  WS_SUBPROTOCOL,
} from "../src/auth";

/** What the browser client builds. Mirrors public/client.html exactly. */
function offer(secret: string): string {
  const base64url = btoa(secret)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  return `${WS_SUBPROTOCOL}, ${WS_SECRET_PREFIX}${base64url}`;
}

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

describe("secretFromSubprotocols", () => {
  test("a browser's offer round-trips to the same secret the header carries", () => {
    // The point of the whole mechanism: same secret, same checkAuth, different
    // envelope — because `new WebSocket(url, protocols)` is the only handle a
    // browser page has on the upgrade request's headers.
    for (const secret of [
      "s3cret",
      "a".repeat(64),
      "has+slashes/and=padding",
      "0f9a1c",
    ]) {
      expect(secretFromSubprotocols(offer(secret))).toBe(secret);
      expect(checkAuth(secretFromSubprotocols(offer(secret)), secret)).toEqual({
        ok: true,
      });
    }
  });

  test("the gate is not weakened — a wrong secret in the subprotocol is still 401", () => {
    expect(checkAuth(secretFromSubprotocols(offer("wrong")), "right")).toEqual({
      ok: false,
      status: 401,
      error: `missing or bad ${AUTH_HEADER}`,
    });
  });

  test("no credential offered reads as null, and null fails closed", () => {
    expect(secretFromSubprotocols(null)).toBeNull();
    expect(secretFromSubprotocols("")).toBeNull();
    expect(secretFromSubprotocols(WS_SUBPROTOCOL)).toBeNull();
    expect(secretFromSubprotocols("chat, superchat")).toBeNull();
    expect(checkAuth(secretFromSubprotocols(null), "s3cret")).toMatchObject({
      ok: false,
      status: 401,
    });
  });

  test("a garbled value decodes to null instead of throwing past the gate", () => {
    // Anything that is not valid base64url must land as "no credential", not
    // as an exception escaping into the request path.
    for (const value of ["", "!!!!", "a", "=====", "%%%%%%"]) {
      expect(() =>
        secretFromSubprotocols(`${WS_SUBPROTOCOL}, ${WS_SECRET_PREFIX}${value}`),
      ).not.toThrow();
      const presented = secretFromSubprotocols(
        `${WS_SUBPROTOCOL}, ${WS_SECRET_PREFIX}${value}`,
      );
      expect(checkAuth(presented, "s3cret")).toMatchObject({
        ok: false,
        status: 401,
      });
    }
  });

  test("order and whitespace in the offer list do not matter", () => {
    const secret = "s3cret";
    const encoded = offer(secret).split(", ")[1]!;
    expect(secretFromSubprotocols(`${encoded},${WS_SUBPROTOCOL}`)).toBe(secret);
    expect(secretFromSubprotocols(`  ${encoded}  `)).toBe(secret);
  });
});

describe("offersSubprotocol", () => {
  test("true only when the plain label is offered", () => {
    expect(offersSubprotocol(offer("s3cret"))).toBe(true);
    expect(offersSubprotocol(WS_SUBPROTOCOL)).toBe(true);
    expect(offersSubprotocol(null)).toBe(false);
    expect(offersSubprotocol("chat")).toBe(false);
    // The credential-bearing value is never something the server selects, so
    // the 101 cannot end up mirroring the secret back.
    expect(offersSubprotocol(`${WS_SECRET_PREFIX}czNjcmV0`)).toBe(false);
  });
});
