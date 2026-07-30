/**
 * The filesystem's size limits, and where each number came from.
 *
 * **Nothing here is chosen. Every constant traces to feat-009's measurement or
 * is derived from it arithmetically.** See `docs/DECISIONS.md`, the entries
 * "DO SQLite BLOB ceiling" and its CORRECTION.
 */

/**
 * The largest serialised row record Cloudflare's Durable Object SQLite build
 * accepts, in bytes. Measured, not assumed.
 *
 * feat-009, deployed: a 2-column `(id INTEGER PRIMARY KEY, blob BLOB)` row
 * accepted a **2 199 994**-byte BLOB and rejected 2 199 995 with the verbatim
 * error `string or blob too big: SQLITE_TOOBIG` — sharp to one byte,
 * reproduced on a second fresh Durable Object and re-confirmed three times.
 *
 * The verification pass then established that the limit is enforced on the
 * **whole record**, not on one value: 2 199 994 = 2 200 000 − 6, where 6 is that
 * row's record header. Eleven boundary observations across five row shapes fit
 * the 2 200 000 rule with no exceptions.
 *
 * **Why that matters here and not only as trivia:** a `files` row carries
 * `path`, `parent`, `kind`, `size`, `mtime`, `storage` and `r2_key` alongside
 * `content`, and every one of them spends the same 2 200 000 budget. So
 * 2 199 994 is *not* the inline content cap — it is an over-estimate of it. See
 * {@link worstCaseInlineRecordBytes}.
 *
 * Not claimed stable across accounts, colos, or time: it is a compiled platform
 * constant measured on this deployment on 2026-07-30.
 */
export const ROW_RECORD_LIMIT = 2_200_000;

/**
 * Content at or below this size is stored in the row's `content` BLOB; anything
 * larger goes to R2 and the row keeps a pointer.
 *
 * **1 MiB, set by feat-009 and not re-chosen here.** The rule it recorded: the
 * largest power of two not exceeding half the measured largest-accepted size
 * (½ × 2 199 994 ≈ 1 099 997 → 2²⁰). That leaves 1 151 419 bytes (≈ 52 %) of
 * headroom below the byte SQLite actually rejected, and the reason for a factor
 * of two rather than a tighter fit is stability: the ceiling is a platform
 * constant Cloudflare can change without notice, and one whose budget this
 * column shares with every sibling column in the row.
 */
export const SPILLOVER_THRESHOLD = 1 << 20; // 1 048 576 bytes

/**
 * Longest path this filesystem accepts, in UTF-8 bytes.
 *
 * This is a *budget* limit, not a taste limit. `path` and `parent` are both
 * stored in the row and both spend the record budget that `content` spends, so
 * bounding the path is what turns {@link SPILLOVER_THRESHOLD} from "probably
 * fine" into an arithmetic guarantee — see {@link worstCaseInlineRecordBytes},
 * which `test/fs.test.ts` checks against {@link ROW_RECORD_LIMIT}.
 */
export const MAX_PATH_BYTES = 1024;

/**
 * An upper bound on the serialised record size of the largest inline row this
 * filesystem can produce.
 *
 * Scored the way SQLite scores a record: a header of `varint(header-length)`
 * plus one serial-type varint per column, then the payload bytes. Every term is
 * rounded **up** — a 4-byte serial-type varint for every column, both path
 * columns at their maximum, a 2-byte header-length varint — so the result is a
 * ceiling and not an estimate.
 *
 * The point is the comparison, not the number: this must stay comfortably below
 * {@link ROW_RECORD_LIMIT}, and it does, by more than a megabyte. That is what
 * makes "inline content leaves room for the metadata" a checked property rather
 * than a hope.
 */
export function worstCaseInlineRecordBytes(): number {
  const columns = 8; // path, parent, kind, size, mtime, storage, content, r2_key
  const header = 2 + columns * 4; // header-length varint + serial types, all maximal
  const payload =
    MAX_PATH_BYTES + // path
    MAX_PATH_BYTES + // parent
    4 + // kind: 'file'
    8 + // size: 8-byte integer
    8 + // mtime: 8-byte integer
    6 + // storage: 'inline'
    SPILLOVER_THRESHOLD + // content, at the threshold
    0; // r2_key is NULL on an inline row
  return header + payload;
}
