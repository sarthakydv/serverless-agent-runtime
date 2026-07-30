import { bytesEqual, sha256 } from "../r2";
import { MAX_PATH_BYTES, SPILLOVER_THRESHOLD } from "./limits";
import { toBytes, type FileStat, type FsBucket, type FileStore } from "./store";

/**
 * feat-010's acceptance check, run inside the Durable Object.
 *
 * The brief is specific about what would not count: *"verified by inspecting
 * the row — show the actual row, do not assert which path was taken"*. So
 * nothing here reports a decision this code made. Every field is read back out
 * of SQLite or out of R2 after the fact:
 *
 * - `storage`, `r2_key` and `content` come from a `SELECT` on the row.
 * - `content.sqlType` is `typeof`/`instanceof` on the column value, so a NULL
 *   and an empty blob are distinguishable rather than both reading as "empty".
 * - `bytesIdentical` is an element-wise walk of the read-back bytes against the
 *   written ones, not a length check and not a string compare.
 * - The payload is deterministic, so its SHA-256 can be recomputed outside the
 *   Worker entirely — which is what makes `bytesIdentical` more than this code
 *   agreeing with itself. `scripts/fs-check.ts` does exactly that.
 *
 * This is the filesystem's analogue of `src/r2.ts`'s `roundTrip`, and it is
 * kept rather than reverted for the same reason that one was: it inspects a
 * permanent feature, so it stays available to inspect it again.
 */

/** Where the check writes. Cleared at the start of every run. */
export const FS_CHECK_ROOT = "/fs-check";

/** The two sizes the acceptance criterion names: 1 KB inline, 5 MB in R2. */
export const FS_CHECK_SMALL_BYTES = 1024;
export const FS_CHECK_LARGE_BYTES = 5 * 1024 * 1024;

/**
 * The worst inline row this filesystem can build: content exactly at the
 * threshold, under a path at the maximum length.
 *
 * This is here because of the one thing feat-009's correction pass established
 * and its headline number hides — the SQLite limit is on the **whole row
 * record**, so `path`, `parent` and the integers spend the same budget as
 * `content`, and 2 199 994 is therefore an over-estimate of the usable inline
 * size rather than the inline cap. `worstCaseInlineRecordBytes()` says on paper
 * that the largest row this store can build still fits; writing that exact row
 * into a real Durable Object is what turns the arithmetic into an observation.
 */
export const FS_CHECK_LONG_NAME =
  "a".repeat(MAX_PATH_BYTES - `${FS_CHECK_ROOT}/`.length - ".bin".length) +
  ".bin";

/**
 * A deterministic, position-sensitive, non-text payload.
 *
 * Position-sensitive so a truncation, a duplicated chunk or a reordering all
 * change the hash — a payload of one repeated byte would round-trip "correctly"
 * through a badly broken store. Non-text for feat-004's reason: it contains
 * `0x00` and byte sequences that are illegal UTF-8, so anything that decoded it
 * as a string on the way through would mangle it visibly.
 *
 * Reproduced byte-for-byte in `scripts/fs-check.ts`; keep the two in step.
 */
export function fsPayload(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    bytes[i] = (i ^ (i >>> 8) ^ (i >>> 16)) & 0xff;
  }
  return bytes;
}

/** A `content` column, described rather than converted. */
export interface InspectedContent {
  /** What the engine actually returned: `null`, `ArrayBuffer`, `Uint8Array`… */
  sqlType: string;
  byteLength: number | null;
  sha256: string | null;
  /** First 32 bytes as hex, so the row's bytes can be eyeballed. */
  hexPrefix: string | null;
}

/** One row of `files`, as SQLite returned it. */
export interface InspectedRow {
  path: unknown;
  parent: unknown;
  kind: unknown;
  size: unknown;
  mtime: unknown;
  storage: unknown;
  r2_key: unknown;
  content: InspectedContent;
}

export interface FsCheckFile {
  path: string;
  /** UTF-8 length of the path. It shares the row's record budget with content. */
  pathBytes: number;
  requestedBytes: number;
  /** The bytes handed to `write`. */
  wrote: { byteLength: number; sha256: string };
  /** The stored row. `null` would mean the write did not land at all. */
  row: InspectedRow | null;
  /** Read straight back through `FileStore.read`, whatever the row says. */
  readBack: { byteLength: number; sha256: string };
  /** Element-wise comparison of read-back against written. The load-bearing field. */
  bytesIdentical: boolean;
  /**
   * For an inline row: whether the bytes *in the row* hash to the written
   * payload. This is the difference between "the file reads back" and "the file
   * is stored in the row" — `null` when the row holds no content.
   */
  rowContentMatchesWritten: boolean | null;
  /** For a spilled row: R2's own view of the object the row points at. */
  r2Object: { key: string; found: boolean; size: number | null } | null;
}

export interface FsCheckResult {
  threshold: number;
  /** The 1 KB file the acceptance criterion names. Expected inline. */
  small: FsCheckFile;
  /** The 5 MB file the acceptance criterion names. Expected an R2 pointer. */
  large: FsCheckFile;
  /**
   * The threshold itself, from both sides, on the real engine: content of
   * exactly `SPILLOVER_THRESHOLD` bytes under a maximum-length path, and
   * content one byte larger. See {@link FS_CHECK_LONG_NAME}.
   */
  boundary: { at: FsCheckFile; over: FsCheckFile };
  /** The whole table afterwards, so the directory rows are visible too. */
  rows: FileStat[];
}

/**
 * Write 1 KB and 5 MB, inspect both rows, read both back and compare bytes —
 * then do the same either side of the threshold itself.
 */
export async function fsCheck(
  fs: FileStore,
  bucket: FsBucket,
): Promise<FsCheckResult> {
  // A clean subtree every run: an overwrite exercises a different path from a
  // first write, and the acceptance check is about the first.
  await fs.remove(FS_CHECK_ROOT);

  const small = await checkOne(
    fs,
    bucket,
    `${FS_CHECK_ROOT}/small-1kb.bin`,
    FS_CHECK_SMALL_BYTES,
  );
  const large = await checkOne(
    fs,
    bucket,
    `${FS_CHECK_ROOT}/large-5mb.bin`,
    FS_CHECK_LARGE_BYTES,
  );
  const at = await checkOne(
    fs,
    bucket,
    `${FS_CHECK_ROOT}/${FS_CHECK_LONG_NAME}`,
    SPILLOVER_THRESHOLD,
  );
  const over = await checkOne(
    fs,
    bucket,
    `${FS_CHECK_ROOT}/over-by-one.bin`,
    SPILLOVER_THRESHOLD + 1,
  );

  return {
    threshold: SPILLOVER_THRESHOLD,
    small,
    large,
    boundary: { at, over },
    rows: fs.stats(),
  };
}

async function checkOne(
  fs: FileStore,
  bucket: FsBucket,
  path: string,
  size: number,
): Promise<FsCheckFile> {
  const payload = fsPayload(size);
  const writtenSha = await sha256(payload);

  await fs.write(path, payload);

  const row = fs.rawRow(path);
  const inspected = row === null ? null : await inspect(row);

  const read = await fs.read(path);
  const readBytes = read ?? new Uint8Array(0);

  const key =
    row !== null && typeof row.r2_key === "string" ? row.r2_key : null;
  let r2Object: FsCheckFile["r2Object"] = null;
  if (key !== null) {
    const head = await bucket.head(key);
    r2Object = { key, found: head !== null, size: head?.size ?? null };
  }

  return {
    path,
    pathBytes: new TextEncoder().encode(path).byteLength,
    requestedBytes: size,
    wrote: { byteLength: payload.byteLength, sha256: writtenSha },
    row: inspected,
    readBack: {
      byteLength: readBytes.byteLength,
      sha256: await sha256(readBytes),
    },
    bytesIdentical: bytesEqual(payload, readBytes),
    rowContentMatchesWritten:
      inspected === null || inspected.content.sha256 === null
        ? null
        : inspected.content.sha256 === writtenSha,
    r2Object,
  };
}

async function inspect(row: {
  path: unknown;
  parent: unknown;
  kind: unknown;
  size: unknown;
  mtime: unknown;
  storage: unknown;
  content: unknown;
  r2_key: unknown;
}): Promise<InspectedRow> {
  return {
    path: row.path,
    parent: row.parent,
    kind: row.kind,
    size: row.size,
    mtime: row.mtime,
    storage: row.storage,
    r2_key: row.r2_key,
    content: await inspectContent(row.content),
  };
}

async function inspectContent(value: unknown): Promise<InspectedContent> {
  if (value === null || value === undefined) {
    return {
      sqlType: value === null ? "null" : "undefined",
      byteLength: null,
      sha256: null,
      hexPrefix: null,
    };
  }
  const bytes = toBytes(value);
  return {
    sqlType: value.constructor?.name ?? typeof value,
    byteLength: bytes.byteLength,
    sha256: await sha256(bytes),
    hexPrefix: hex(bytes.subarray(0, 32)),
  };
}

function hex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}
