import { describe, test, expect } from "bun:test";
import {
  bytesEqual,
  fixedPayload,
  roundTrip,
  sha256,
} from "../src/r2";

/**
 * feat-004. The pure helpers are tested directly; `roundTrip` is exercised
 * against a tiny in-memory R2 double so the comparison logic — the part the
 * acceptance check rests on — is tested without a Workers runtime. The real
 * local + deployed round-trips are run by hand and pasted into DECISIONS.md and
 * the evidence field; they are not reproducible in a unit test.
 */

describe("fixedPayload", () => {
  test("cycles through all 256 byte values, including null and invalid-UTF-8 bytes", () => {
    const bytes = fixedPayload();
    expect(bytes.byteLength).toBe(8192);

    const seen = new Set<number>();
    for (let i = 0; i < bytes.byteLength; i++) seen.add(bytes[i]!);

    // Every byte value 0..255 must appear — this is the property that makes a
    // string-based check a lie (0x00 truncates, 0xfe/0xff are illegal UTF-8).
    expect(seen.size).toBe(256);
    expect(seen.has(0x00)).toBe(true);
    expect(seen.has(0xfe)).toBe(true);
    expect(seen.has(0xff)).toBe(true);

    // Deterministic: same call, same bytes.
    expect(bytesEqual(bytes, fixedPayload())).toBe(true);
  });
});

describe("bytesEqual", () => {
  test("equal arrays are equal", () => {
    const a = new Uint8Array([1, 2, 3]);
    expect(bytesEqual(a, new Uint8Array([1, 2, 3]))).toBe(true);
  });

  test("a length mismatch is not equal", () => {
    expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(
      false,
    );
  });

  test("a single differing byte is not equal", () => {
    expect(bytesEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 9, 3]))).toBe(
      false,
    );
  });
});

describe("sha256", () => {
  test("the empty-input digest matches the published SHA-256 constant", async () => {
    // sha256("") — a known, published constant. An independent anchor for the
    // implementation rather than a circular self-check.
    expect(await sha256(new Uint8Array(0))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });
});

describe("roundTrip", () => {
  test("put then get returns the same bytes, and reports match=true with equal digests", async () => {
    const stored = new Map<string, Uint8Array>();
    const bucket = {
      async put(key: string, body: Uint8Array) {
        // Copy so a later mutation of the caller's array cannot change what we
        // hand back — R2 would not share memory with the Worker either.
        stored.set(key, body.slice());
      },
      async get(key: string) {
        const bytes = stored.get(key);
        if (!bytes) return null;
        return { async arrayBuffer() { return bytes.slice().buffer; } };
      },
    } as unknown as R2Bucket;

    const result = await roundTrip(bucket, "feat004/fixture");

    expect(result.ok).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.match).toBe(true);
    expect(result.writtenLen).toBe(8192);
    expect(result.readLen).toBe(8192);
    expect(result.writtenSha256).toBe(result.readSha256);
  });

  test("a missing object is reported as a failed round-trip, not a false match", async () => {
    // A bucket whose `get` always misses — simulates a put that did not land or
    // a misconfigured binding. The check must fail closed, never report a match.
    const bucket = {
      async put() {},
      async get() { return null; },
    } as unknown as R2Bucket;

    const result = await roundTrip(bucket, "feat004/missing");

    expect(result.ok).toBe(false);
    expect(result.match).toBe(false);
    expect(result.error).toBe("object was null immediately after put");
    expect(result.readSha256).toBe("");
    expect(result.readLen).toBe(0);
  });
});
