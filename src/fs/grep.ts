import { glob, type GlobSource } from "./glob";
import { SPILLOVER_THRESHOLD } from "./limits";
import { FsError } from "./paths";
import { codePointsOf, compileRegex, utf8Length, type Regex } from "./regex";

/**
 * Grep over the file table (feat-012). Hand-written, on purpose.
 *
 * There is no filesystem to shell out to and no `grep` binary to spawn: the
 * `files` table *is* the filesystem. So searching means walking rows, reading
 * bytes, and running a matcher this repo owns — see `src/fs/regex.ts` for the
 * matcher and AGENTS.md for why neither half is a dependency.
 *
 * ## The property this file exists to protect
 *
 * feat-013 hands this to the model. **An agent that searches a file tree and is
 * quietly handed partial results will draw confident wrong conclusions and have
 * no way to know it.** Every limit in here is therefore reported rather than
 * applied silently: {@link GrepResult.complete} is a single boolean a caller can
 * branch on, {@link GrepResult.skipped} names every file that was not searched
 * and why, and {@link GrepResult.stoppedBy} names every cap that was reached.
 * The return type is a record and never a bare array, precisely so that
 * "I got some matches" cannot be mistaken for "I got all of them".
 *
 * ## Path semantics are feat-010's, and scoping is feat-011's
 *
 * Nothing in this file splits, joins, resolves or validates a path. Candidate
 * files come from {@link glob} — the `include` option is a glob pattern and
 * `from` is glob's own base directory — so there is one path vocabulary in this
 * repo and one matcher for it, not three.
 *
 * ## Storage is never branched on
 *
 * feat-010 routes inline-vs-R2 inside `FileStore`, and feat-011 held the line
 * that a matcher must not learn which. This holds it too: the cost controls
 * below are expressed in **bytes**, never in `storage`. That is not a dodge —
 * it is exact, because feat-010's routing rule *is* a size rule. Bounding bytes
 * bounds R2 fetches, and `maxFileBytes: SPILLOVER_THRESHOLD` is the spelling for
 * "inline files only", stated in the one unit the filesystem already has.
 */

/**
 * Most matching lines one call will return.
 *
 * A design cap, not a measurement — nothing was benchmarked to pick it. Unlike
 * feat-011's glob, which has no cap at all, grep needs one: a glob's output is
 * bounded by the number of files, while a grep's is bounded by the number of
 * *lines*, and `\d` over a tree of data files is unbounded in a way a path list
 * never is. The cap is safe here and was not safe there for exactly one reason —
 * reaching it is reported, so a capped result cannot be mistaken for a complete
 * one.
 */
export const MAX_MATCHES = 1000;

/**
 * Largest single file that will be read, in bytes. 8 MiB.
 *
 * A design cap, written as a multiple of feat-010's measured spillover threshold
 * rather than as an invented byte count. Searching a file means materialising it
 * in the Durable Object's heap, and a DO has a fixed memory limit; decoding is
 * per line, so the peak is roughly the file plus its longest line, but the file
 * itself is unavoidable.
 */
export const MAX_FILE_BYTES = 8 * SPILLOVER_THRESHOLD;

/**
 * Largest total number of bytes one call will read. 64 MiB.
 *
 * A design cap, in the same units and for a different reason: **this is the
 * money bound.** Every file above the spillover threshold costs an R2 `GET`, so
 * a grep over a tree of large files is a per-call bill and a per-call latency.
 * Files are read in path order and a file that would cross the budget is skipped
 * and named, so the search degrades into a *reported* partial answer rather than
 * an expensive one.
 */
export const MAX_TOTAL_BYTES = 64 * SPILLOVER_THRESHOLD;

/**
 * Most code points of a matching line that come back in `text`. 512.
 *
 * A design cap. A minified bundle is one line of a million characters, and
 * returning it would blow up a result far worse than the match cap does. When it
 * bites, the window is centred near the match and both the window's offset and
 * the fact it is a window are reported — see {@link GrepMatch.textStart}.
 */
export const MAX_LINE_CHARS = 512;

/** Why a candidate file was not searched. Every value is reported, never hidden. */
export type GrepSkipReason =
  /** Contains a NUL byte, so it is binary and its "lines" are not lines. */
  | "binary"
  /** Larger than `maxFileBytes`. */
  | "file-too-large"
  /** Reading it would have crossed `maxTotalBytes`. */
  | "byte-budget"
  /** `read()` failed — e.g. the row points at an R2 object that is not there. */
  | "unreadable"
  /** The row was gone by the time it was read. A concurrent delete. */
  | "vanished";

export interface GrepSkip {
  path: string;
  /** The size recorded in the row, in bytes. */
  size: number;
  reason: GrepSkipReason;
  /** Human-readable detail. Present for `unreadable`; the error's own message. */
  detail?: string;
}

/** A cap that stopped the search short. */
export interface GrepStop {
  kind: "match-limit";
  limit: number;
  /** The file the search was inside when it stopped, if it was inside one. */
  atPath: string | null;
  /** Candidate files never opened at all. */
  filesUnsearched: number;
}

/**
 * One matching line.
 *
 * **At most one match is reported per line** — the leftmost-longest one — and a
 * line is reported once however many times the pattern occurs in it. That is
 * `grep`'s own behaviour and it is what makes the result cap mean something
 * stable: `.` on a 200-character line would otherwise be 200 "matches".
 *
 * Two coordinate systems, on purpose. `line`/`column` are for a model to read
 * and quote. `lineByteOffset`/`matchByteOffset` are for a *tool* to act on —
 * feat-013's editor needs a byte, not a rendering.
 */
export interface GrepMatch {
  path: string;
  /** 1-based line number. Lines are split on LF; see the module docs for CR. */
  line: number;
  /** 1-based **code point** index of the match within the line. */
  column: number;
  /** Length of the match in code points. Zero is possible (`a*` matches ""). */
  matchLength: number;
  /** Absolute byte offset of the line's first byte. Always exact. */
  lineByteOffset: number;
  /**
   * Absolute byte offset of the match, or `null` if the line was not valid
   * UTF-8.
   *
   * Exact or absent, never approximate. A lossy line's code points are
   * replacement characters whose byte lengths do not correspond to the bytes
   * they replaced, so any number here would be a guess dressed as a position.
   */
  matchByteOffset: number | null;
  /** Length of the match in bytes, or `null` for the same reason. */
  matchByteLength: number | null;
  /** The line's text, or a window of it when it is longer than `maxLineChars`. */
  text: string;
  /** Code point index within the line at which `text` begins. 0 when whole. */
  textStart: number;
  /** True when `text` is a window rather than the whole line. */
  textTruncated: boolean;
  /** True when the line contained invalid UTF-8, replaced with U+FFFD. */
  lossy: boolean;
}

export interface GrepResult {
  /** The pattern as given. */
  pattern: string;
  /** Matching lines, ordered by path then by line. */
  matches: GrepMatch[];
  /**
   * **The one field a caller must not ignore.** True iff every candidate file
   * was read to its end and every matching line was reported: no skips, no caps.
   * False means this result is a subset of the truth and `skipped`/`stoppedBy`
   * say which part is missing.
   */
  complete: boolean;
  /** Files the include pattern selected but that were not searched. */
  skipped: GrepSkip[];
  /** Caps that were reached. Empty iff none were. */
  stoppedBy: GrepStop[];
  /** Files the include pattern selected. */
  candidates: number;
  /**
   * Files read and searched **to their end**. A file the match cap cut short is
   * not counted here; `stoppedBy[].atPath` names it.
   */
  filesSearched: number;
  /** Files with at least one reported match. */
  filesMatched: number;
  /** Bytes read, including files that turned out to be binary. */
  bytesRead: number;
}

export interface GrepOptions {
  /** Base directory for a relative `include` pattern. feat-011's `from`. */
  from?: string;
  /**
   * Glob pattern selecting which files to search. Default: everything.
   *
   * feat-011's matcher, called as feat-011's `glob()` — not a reimplementation
   * and not a second syntax. `docs/DECISIONS.md`'s glob entry is the reference
   * for what it supports.
   */
  include?: string;
  /** Treat the pattern as literal text instead of a regular expression. */
  fixed?: boolean;
  /** Fold case. Default `false`. */
  caseInsensitive?: boolean;
  /** Lower the match cap. Never raises it above {@link MAX_MATCHES}. */
  limit?: number;
  /** Lower the per-file byte cap. Never raises it above {@link MAX_FILE_BYTES}. */
  maxFileBytes?: number;
  /** Lower the total byte budget. Never raises it above {@link MAX_TOTAL_BYTES}. */
  maxTotalBytes?: number;
  /** Lower the reported-line cap. Never raises it above {@link MAX_LINE_CHARS}. */
  maxLineChars?: number;
}

/**
 * What grep needs of {@link FileStore}: the walk glob already needed, plus the
 * read.
 *
 * `read` is the *whole* content interface. It hides inline-vs-R2 and grep does
 * not ask — see the module docs.
 */
export interface GrepSource extends GlobSource {
  read(path: string): Promise<Uint8Array | null>;
}

const LF = 0x0a;
const CR = 0x0d;
const NUL = 0x00;

// One strict decoder and one lenient one. The strict one is how a line finds out
// it is not valid UTF-8 — that answer is needed before any byte offset can be
// reported, so it cannot be left to the replacement character to reveal later.
//
// `ignoreBOM: true` is load-bearing and is *not* what its name suggests: it means
// "do not strip a leading U+FEFF". A stripped BOM would delete three bytes from
// the front of the first line while the byte offsets reported for that line are
// computed from the decoded text — every offset on that line would be three
// bytes wrong. A BOM is content here, and it is searchable content.
const decoderOptions = { ignoreBOM: true } as const;
const strictDecoder = new TextDecoder("utf-8", { ...decoderOptions, fatal: true });
const lenientDecoder = new TextDecoder("utf-8", { ...decoderOptions, fatal: false });

/**
 * Search the file table.
 *
 * Files are read **sequentially, in path order**. Sequential is deliberate: a
 * parallel fetch of a spilled tree would hold every file's bytes in the Durable
 * Object's heap at once, and path order is what makes "which files did the
 * budget exclude" a deterministic answer rather than a race.
 */
export async function grep(
  source: GrepSource,
  pattern: string,
  options: GrepOptions = {},
): Promise<GrepResult> {
  const regex = compileRegex(pattern, {
    fixed: options.fixed === true,
    caseInsensitive: options.caseInsensitive === true,
  });

  const limit = capped(options.limit, MAX_MATCHES, "limit");
  const maxFileBytes = capped(options.maxFileBytes, MAX_FILE_BYTES, "maxFileBytes");
  const maxTotalBytes = capped(
    options.maxTotalBytes,
    MAX_TOTAL_BYTES,
    "maxTotalBytes",
  );
  const maxLineChars = capped(options.maxLineChars, MAX_LINE_CHARS, "maxLineChars");

  // Candidate selection is feat-011's, entirely. `**` is every file under
  // `from`, and `kind: "file"` drops the directory rows the table also holds.
  const candidates = glob(source, options.include ?? "**", {
    from: options.from,
    kind: "file",
  });

  const matches: GrepMatch[] = [];
  const skipped: GrepSkip[] = [];
  const stoppedBy: GrepStop[] = [];
  let filesSearched = 0;
  let filesMatched = 0;
  let bytesRead = 0;

  for (let index = 0; index < candidates.length; index++) {
    const stat = candidates[index]!;

    if (matches.length >= limit) {
      stoppedBy.push({
        kind: "match-limit",
        limit,
        atPath: null,
        filesUnsearched: candidates.length - index,
      });
      break;
    }

    if (stat.size > maxFileBytes) {
      skipped.push({ path: stat.path, size: stat.size, reason: "file-too-large" });
      continue;
    }
    if (bytesRead + stat.size > maxTotalBytes) {
      // Skip and keep going rather than stop: a later, smaller file may still
      // fit, and every file that does not is named either way.
      skipped.push({ path: stat.path, size: stat.size, reason: "byte-budget" });
      continue;
    }

    let bytes: Uint8Array | null;
    try {
      bytes = await source.read(stat.path);
    } catch (error) {
      // One broken file must not fail the whole search, and must not vanish
      // from it either. A dangling R2 pointer lands here.
      skipped.push({
        path: stat.path,
        size: stat.size,
        reason: "unreadable",
        detail: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (bytes === null) {
      skipped.push({ path: stat.path, size: stat.size, reason: "vanished" });
      continue;
    }

    bytesRead += bytes.byteLength;

    if (isBinary(bytes)) {
      skipped.push({ path: stat.path, size: stat.size, reason: "binary" });
      continue;
    }

    const before = matches.length;
    const stoppedAt = searchFile(
      stat.path,
      bytes,
      regex,
      limit,
      maxLineChars,
      matches,
    );
    if (!stoppedAt) filesSearched++;
    if (matches.length > before) filesMatched++;
    if (stoppedAt) {
      stoppedBy.push({
        kind: "match-limit",
        limit,
        atPath: stat.path,
        filesUnsearched: candidates.length - index - 1,
      });
      break;
    }
  }

  return {
    pattern,
    matches,
    complete: skipped.length === 0 && stoppedBy.length === 0,
    skipped,
    stoppedBy,
    candidates: candidates.length,
    filesSearched,
    filesMatched,
    bytesRead,
  };
}

/**
 * A file is binary iff it contains a NUL byte.
 *
 * `grep`'s own heuristic, kept because it is the one people already expect, it
 * is deterministic, and it costs one pass. It is a *heuristic*: a UTF-16 text
 * file is full of NULs and reads as binary, and a JPEG that happens to contain
 * none reads as text and will be searched as mojibake. Both are documented in
 * `docs/DECISIONS.md`, and both are visible to the caller — the first as a
 * `binary` skip, the second as matches on lines flagged `lossy`.
 *
 * The whole buffer is scanned rather than a prefix: the buffer is already in
 * memory and a prefix check would call a file text on the strength of a header.
 */
function isBinary(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === NUL) return true;
  }
  return false;
}

/**
 * Search one file's bytes, appending to `matches`. Returns whether it stopped
 * on the cap rather than at the end of the file.
 *
 * Lines are split on **LF (0x0A) only**, and one trailing CR is stripped from
 * each line before matching. Stripping is what makes `$` mean end-of-line in a
 * CRLF file instead of "before the CR I cannot see"; it costs nothing, because
 * the CR is at the end and no offset in front of it moves. A file's final line
 * needs no terminator, and a trailing LF does not invent an empty last line.
 */
function searchFile(
  path: string,
  bytes: Uint8Array,
  regex: Regex,
  limit: number,
  maxLineChars: number,
  matches: GrepMatch[],
): boolean {
  const length = bytes.length;
  let lineStart = 0;
  let line = 0;

  for (let i = 0; i <= length; i++) {
    if (i < length && bytes[i] !== LF) continue;
    if (i === length && lineStart === length) break; // trailing LF: no empty line

    line++;
    let end = i;
    if (end > lineStart && bytes[end - 1] === CR) end--;

    const match = matchLine(path, bytes, lineStart, end, line, regex, maxLineChars);
    if (match !== null) {
      matches.push(match);
      // `i + 1`, not `i`: the next line starts after this line's LF, so a file
      // whose last byte is that LF has nothing left. Reporting a stop there
      // would mark a fully searched file as truncated.
      if (matches.length >= limit) return i + 1 < length;
    }
    lineStart = i + 1;
  }
  return false;
}

function matchLine(
  path: string,
  bytes: Uint8Array,
  from: number,
  to: number,
  line: number,
  regex: Regex,
  maxLineChars: number,
): GrepMatch | null {
  const slice = bytes.subarray(from, to);
  let lossy = false;
  let text: string;
  try {
    text = strictDecoder.decode(slice);
  } catch {
    lossy = true;
    text = lenientDecoder.decode(slice);
  }

  const points = codePointsOf(text);
  const found = regex.exec(points, points.length);
  if (found === null) return null;

  let matchByteOffset: number | null = null;
  let matchByteLength: number | null = null;
  if (!lossy) {
    let prefix = 0;
    for (let k = 0; k < found.start; k++) prefix += utf8Length(points[k]!);
    let span = 0;
    for (let k = found.start; k < found.end; k++) span += utf8Length(points[k]!);
    matchByteOffset = from + prefix;
    matchByteLength = span;
  }

  const window = windowOf(text, points, found.start, maxLineChars);

  return {
    path,
    line,
    column: found.start + 1,
    matchLength: found.end - found.start,
    lineByteOffset: from,
    matchByteOffset,
    matchByteLength,
    text: window.text,
    textStart: window.start,
    textTruncated: window.truncated,
    lossy,
  };
}

/**
 * The whole line, or a window of it that contains the match.
 *
 * The window starts a quarter of the budget before the match so a match deep
 * inside a long line arrives with context in front of it rather than as the
 * first character of a fragment.
 */
function windowOf(
  text: string,
  points: Int32Array,
  matchStart: number,
  maxLineChars: number,
): { text: string; start: number; truncated: boolean } {
  if (points.length <= maxLineChars) {
    return { text, start: 0, truncated: false };
  }
  const lead = Math.floor(maxLineChars / 4);
  const start = Math.min(
    Math.max(0, matchStart - lead),
    points.length - maxLineChars,
  );
  const slice = points.subarray(start, start + maxLineChars);
  return { text: String.fromCodePoint(...slice), start, truncated: true };
}

/**
 * A caller's cap, or the built-in one. **Lowers only, never raises.**
 *
 * The constants above are ceilings on what this filesystem will spend, not
 * defaults a caller can argue with — feat-013 hands these options to a model,
 * and `maxTotalBytes: 1e12` from a model is not a request anyone meant to grant.
 */
function capped(value: number | undefined, ceiling: number, name: string): number {
  if (value === undefined) return ceiling;
  if (!Number.isInteger(value) || value < 0) {
    throw new FsError(`${name} must be a non-negative integer`);
  }
  return Math.min(value, ceiling);
}
