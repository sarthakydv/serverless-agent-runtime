/**
 * R2 reachability spike (feat-004).
 *
 * The point of this module is exactly one thing: prove that bytes put into the
 * R2 bucket come back out unchanged, in a way that cannot be faked by eyeballing
 * a string. So the payload is deliberately **non-text** — it contains every
 * byte value, including `0x00` (null), `0xFE`/`0xFF`, and lone continuation
 * bytes that are illegal UTF-8. A `text()`-based check would silently mangle
 * those on decode; the element-wise compare here would not.
 *
 * `match` is the load-bearing field and it is computed by walking both arrays
 * byte for byte. The two SHA-256 digests are returned alongside it so the
 * comparison can be re-checked independently — including across the local and
 * deployed environments, which run against two genuinely different stores
 * (local `wrangler dev` emulates R2 under `.wrangler/state`; the deployed
 * Worker talks to the real cloud bucket). The payload is deterministic on
 * purpose: a local run and a deployed run of the same key must hash to the same
 * string if both round-tripped it.
 *
 * Not the filesystem. feat-010 builds `src/fs/` on top of this binding; this is
 * only the T0.4 reachability check, the R2 analogue of `runSpike` for the
 * Worker Loader. What `src/fs/` does reuse from here is {@link sha256} and
 * {@link bytesEqual} — the filesystem derives its R2 keys with the first and
 * its acceptance check compares bytes with the second, and both are already
 * covered by `test/r2.test.ts`.
 */

/** Object key namespace so the spike does not collide with real fs keys later. */
export const R2_SPIKE_PREFIX = "feat004/";

/**
 * A deterministic payload that cycles through every byte value 32 times.
 *
 * Deterministic so the SHA-256 is stable across environments and runs; full
 * byte range so nulls and invalid-UTF-8 bytes are present and a string compare
 * would lie; a fixed size (8 KiB) so it is plainly a real round-trip and not a
 * one-byte special case.
 */
export function fixedPayload(): Uint8Array {
  const n = 8192; // 32 full cycles of 0x00..0xff
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) bytes[i] = i & 0xff;
  return bytes;
}

/** SHA-256 of `bytes`, as lowercase hex. */
export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return hex(new Uint8Array(digest));
}

function hex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * Length then element-wise. Not constant-time: this compares two local byte
 * arrays after a round-trip, not a secret against a guess, so an early exit on
 * mismatch is fine and clearer than the constant-time dance in `src/auth.ts`.
 */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export interface R2RoundTripResult {
  /** `true` iff the object was found after put and fully read back. */
  ok: boolean;
  /** The object key that was written. */
  key: string;
  /** Element-wise comparison of the read-back bytes against the written. */
  match: boolean;
  writtenLen: number;
  readLen: number;
  /** SHA-256 (hex) of the bytes that were put. */
  writtenSha256: string;
  /** SHA-256 (hex) of the bytes that came back. */
  readSha256: string;
  /** Present only when the round-trip could not complete. */
  error?: string;
}

/**
 * Put a fixed non-text payload, get it straight back, compare the two arrays.
 *
 * This is the whole acceptance check. Everything it returns is derived from the
 * actual bytes that travelled, never from an assumption about what "should"
 * have come back.
 */
export async function roundTrip(
  bucket: R2Bucket,
  key: string,
): Promise<R2RoundTripResult> {
  const payload = fixedPayload();
  const writtenSha256 = await sha256(payload);

  // `Uint8Array` is an `ArrayBufferView`, which R2's `put` accepts directly.
  await bucket.put(key, payload);

  const obj = await bucket.get(key);
  if (obj === null) {
    return {
      ok: false,
      key,
      match: false,
      writtenLen: payload.byteLength,
      readLen: 0,
      writtenSha256,
      readSha256: "",
      error: "object was null immediately after put",
    };
  }

  const read = new Uint8Array(await obj.arrayBuffer());
  const readSha256 = await sha256(read);
  const match = bytesEqual(payload, read);

  return {
    ok: true,
    key,
    match,
    writtenLen: payload.byteLength,
    readLen: read.byteLength,
    writtenSha256,
    readSha256,
  };
}
