import { FsError, normalizePath } from "./paths";
import { subtreeBounds, type FileStat } from "./store";

/**
 * Glob over the file table (feat-011). Hand-written, on purpose.
 *
 * There is no filesystem to shell out to and no directory to open: the `files`
 * table *is* the filesystem, so globbing here is "compile a pattern, then filter
 * a list of stored path strings". That is small enough to write, and writing it
 * is the point — see AGENTS.md.
 *
 * ## Path semantics are feat-010's, not a second set
 *
 * Both the pattern and the path under test go through {@link normalizePath}
 * before anything else happens. Nothing in this file splits, joins, resolves or
 * validates a path itself. A pattern is therefore subject to the same rules a
 * path is: absolute, `.` and `..` resolved, escaping the root refused, control
 * characters refused, 1024 UTF-8 bytes maximum.
 *
 * ## The supported syntax, and what it deliberately excludes
 *
 * Supported: `*`, `**`, `?`, `{a,b}`, and character classes `[abc]` `[a-z]`
 * `[!abc]` `[^abc]`. Deliberately excluded: backslash escapes, `!` negation,
 * extglob, POSIX `[[:alpha:]]`, `{1..5}` ranges, case-insensitive matching, and
 * the dotfile rule. Every exclusion has a stated behaviour rather than a crash,
 * and both halves are written out in `docs/DECISIONS.md` — because feat-013
 * hands this to the model, and a matcher that is quietly wrong becomes an agent
 * that quietly believes a file does not exist.
 */

/**
 * Most alternatives one pattern may expand to before it is refused.
 *
 * Brace expansion is multiplicative — `{a,b}` eight times over is 256 patterns —
 * and the pattern is written by a model, so the blow-up is not hypothetical.
 * This is a design cap, not a measurement: nothing was benchmarked to pick 256.
 * It is `2^8`, i.e. eight nested two-way choices, which is far past any pattern
 * a person or a model writes on purpose, and refusing loudly beats spending the
 * Durable Object's CPU on a pattern nobody meant to write.
 */
export const MAX_BRACE_EXPANSIONS = 256;

/** One matcher token. Only `star` is variable-length; that matters below. */
type Token =
  | { kind: "star" }
  | { kind: "any" }
  | { kind: "lit"; code: number }
  | { kind: "class"; negated: boolean; ranges: [number, number][] };

/**
 * A compiled path segment. `globstar` is the segment that is exactly `**` — the
 * only construct that may cross a `/`.
 */
interface Segment {
  globstar: boolean;
  tokens: Token[];
}

/** What kind of row a glob is allowed to return. */
export type GlobKind = "file" | "dir" | "any";

export interface GlobOptions {
  /**
   * Base directory a *relative* pattern is resolved against. Default `/`.
   *
   * An absolute pattern ignores this. Resolution is `normalizePath(from + "/" +
   * pattern)` — the same join the rest of the filesystem uses, not a second one.
   */
  from?: string;
  /**
   * Which rows may be returned. Default `"file"`.
   *
   * Directories are rows in this table too, so `/src/**` would otherwise return
   * `/src` itself and every directory beneath it. The default matches what a
   * caller almost always means and what `fast-glob` defaults to; `"dir"` and
   * `"any"` are there because feat-013 may want them, and because a caller
   * should be able to ask for the tree rather than the leaves.
   */
  kind?: GlobKind;
}

/** A compiled pattern. Reusable; compiling is the expensive half. */
export interface GlobMatcher {
  /** The pattern after normalization, before brace expansion. */
  readonly pattern: string;
  /** One entry per brace expansion, in expansion order. */
  readonly expansions: string[];
  /**
   * The longest leading run of literal segments shared by every expansion, as a
   * path. `/` when the first segment already contains a metacharacter.
   *
   * Any path this matcher can match is either `base` itself or lives under it,
   * which is what makes the range filter in {@link glob} sound.
   */
  readonly base: string;
  /** Does this pattern match `path`? `path` is normalized first. */
  test(path: string): boolean;
}

/**
 * Compile `pattern` into a reusable matcher, or throw {@link FsError} saying why
 * it is not a pattern.
 *
 * The three things that throw are a pattern {@link normalizePath} rejects, a
 * brace expansion over {@link MAX_BRACE_EXPANSIONS}, and a reversed character
 * class range (`[z-a]`). Everything else has a defined behaviour — an
 * unterminated `[`, an unmatched `{`, a `{1..5}` range and every unsupported
 * construct all match *something* rather than throwing, and what they match is
 * documented in `docs/DECISIONS.md`.
 */
export function compileGlob(
  pattern: string,
  options: Pick<GlobOptions, "from"> = {},
): GlobMatcher {
  if (typeof pattern !== "string" || pattern.length === 0) {
    // Not left to fall through: an empty pattern would join to `from` and
    // compile to a matcher for `from` itself, which matches nothing useful while
    // looking like it worked.
    throw new FsError("pattern must be a non-empty string");
  }
  const from = normalizePath(options.from ?? "/");
  // A relative pattern is joined to `from` and the result is normalized. `//` in
  // the join is harmless: normalizePath drops empty segments, exactly as it does
  // for a path.
  const normalized = pattern.startsWith("/")
    ? normalizePath(pattern)
    : normalizePath(from === "/" ? `/${pattern}` : `${from}/${pattern}`);

  const expansions = expandBraces(normalized);
  const compiled = expansions.map(compileSegments);

  return {
    pattern: normalized,
    expansions,
    base: literalBase(normalized),
    test(path: string): boolean {
      const segments = splitSegments(normalizePath(path));
      return compiled.some((pat) => matchSegments(pat, segments));
    },
  };
}

/** Compile and test in one call. For a single check; compile once for many. */
export function matchGlob(
  pattern: string,
  path: string,
  options: Pick<GlobOptions, "from"> = {},
): boolean {
  return compileGlob(pattern, options).test(path);
}

/**
 * The part of {@link FileStore} a glob needs: the walk, and nothing else.
 *
 * Narrow on purpose. Glob does not know, and must not learn, whether a file's
 * bytes are inline or in R2 — feat-010 routes that inside the store, and a
 * matcher that could tell would be a matcher that could disagree.
 */
export interface GlobSource {
  stats(): FileStat[];
}

/**
 * Every row matching `pattern`, ordered by path.
 *
 * **There is no result cap, deliberately.** A truncated glob is not a smaller
 * answer, it is a wrong one: feat-013 hands these results to the model as its
 * view of the filesystem, and silently dropping the tail would make a file that
 * exists look like a file that does not. If a cap is ever needed it belongs at
 * the tool layer, where the truncation can be *reported* to the model.
 */
export function glob(
  source: GlobSource,
  pattern: string,
  options: GlobOptions = {},
): FileStat[] {
  const matcher = compileGlob(pattern, options);
  const kind = options.kind ?? "file";

  // Skip rows that cannot match before running the matcher on them. The bound is
  // feat-010's own subtree range, applied in JS rather than SQL, so "under this
  // directory" means here exactly what it means to `FileStore.remove`.
  const [lower, upper] =
    matcher.base === "/" ? ["", ""] : subtreeBounds(matcher.base);
  const inBase = (path: string): boolean =>
    matcher.base === "/" ||
    path === matcher.base ||
    (path >= lower && path < upper);

  return source
    .stats()
    .filter((row) => kind === "any" || row.kind === kind)
    .filter((row) => inBase(row.path) && matcher.test(row.path));
}

// ---------------------------------------------------------------------------
// Brace expansion
// ---------------------------------------------------------------------------

/**
 * `{a,b}` → every alternative, recursively, left group first.
 *
 * Runs on the whole normalized pattern rather than per segment, because a group
 * is allowed to contain `/`: `/src/{a,b/c}.ts` is two patterns of different
 * depths. Segmentation therefore happens *after* expansion.
 *
 * A `{...}` with no top-level comma is not a group — `{1..5}` and `{a}` are
 * literal text, as they are in bash. So is a `{` with no matching `}`.
 *
 * **Known interaction, documented rather than papered over:** this scanner runs
 * before character classes are parsed and does not know they exist, so a `{`,
 * `}` or `,` written *inside* a class still counts as brace syntax. `[{]` alone
 * is a literal `{` (there is no group to find), but combining such a class with
 * a real group in the same pattern gives a result that is defined only by this
 * code — `test/glob.test.ts` pins the case. Teaching the scanner about classes
 * would mean two parsers that must agree about the same characters, which is a
 * worse bug than a rare pattern behaving oddly.
 */
export function expandBraces(input: string): string[] {
  const out: string[] = [];
  expandInto(input, out);
  return out;
}

function expandInto(input: string, out: string[]): void {
  const group = findBraceGroup(input);
  if (group === null) {
    if (out.length >= MAX_BRACE_EXPANSIONS) {
      throw new FsError(
        `pattern expands to more than ${MAX_BRACE_EXPANSIONS} alternatives`,
      );
    }
    out.push(input);
    return;
  }
  const prefix = input.slice(0, group.start);
  const suffix = input.slice(group.end + 1);
  for (const part of group.parts) {
    expandInto(prefix + part + suffix, out);
  }
}

interface BraceGroup {
  start: number;
  end: number;
  parts: string[];
}

/** The first `{...}` that is a real alternation, or `null` if there is none. */
function findBraceGroup(input: string): BraceGroup | null {
  for (let start = 0; start < input.length; start++) {
    if (input[start] !== "{") continue;
    let depth = 0;
    const parts: string[] = [];
    let partStart = start + 1;
    for (let i = start; i < input.length; i++) {
      const char = input[i];
      if (char === "{") {
        depth++;
      } else if (char === ",") {
        if (depth === 1) {
          parts.push(input.slice(partStart, i));
          partStart = i + 1;
        }
      } else if (char === "}") {
        depth--;
        if (depth === 0) {
          // No top-level comma: not an alternation. `{1..5}` and `{a}` are text.
          if (parts.length === 0) break;
          parts.push(input.slice(partStart, i));
          return { start, end: i, parts };
        }
      }
    }
    // Unmatched `{`, or a group with no comma. Either way this `{` is a literal
    // character; keep scanning in case a later one is a real group.
  }
  return null;
}

// ---------------------------------------------------------------------------
// Compiling one expansion
// ---------------------------------------------------------------------------

/**
 * Split a normalized path or expansion into segments.
 *
 * Empty segments are dropped rather than treated as a segment that matches the
 * empty string — a brace expansion can produce `//` (`/a/{b,}/c` → `/a//c`) and
 * this is the same collapse {@link normalizePath} performs on a path.
 */
function splitSegments(value: string): string[] {
  return value.split("/").filter((segment) => segment !== "");
}

function compileSegments(expansion: string): Segment[] {
  return splitSegments(expansion).map(compileSegment);
}

function compileSegment(segment: string): Segment {
  // Only a segment that is *exactly* `**` crosses directories. `**.ts`, `a**b`
  // and `***` are ordinary segments whose `*` runs collapse to one star below,
  // so they behave as `*` and stay inside their segment.
  if (segment === "**") return { globstar: true, tokens: [] };

  const chars = [...segment]; // code points, not UTF-16 units
  const tokens: Token[] = [];
  let i = 0;
  while (i < chars.length) {
    const char = chars[i]!;
    if (char === "*") {
      while (chars[i] === "*") i++; // `**` inside a segment is just `*`
      tokens.push({ kind: "star" });
      continue;
    }
    if (char === "?") {
      tokens.push({ kind: "any" });
      i++;
      continue;
    }
    if (char === "[") {
      const parsed = parseClass(chars, i);
      if (parsed !== null) {
        tokens.push(parsed.token);
        i = parsed.end + 1;
        continue;
      }
      // Unterminated `[`: a literal bracket. A pattern the caller half-wrote
      // should match a file called `[`, not throw at them.
    }
    tokens.push({ kind: "lit", code: char.codePointAt(0)! });
    i++;
  }
  return { globstar: false, tokens };
}

/**
 * Parse `[...]` starting at `chars[start]`, or `null` if it is unterminated.
 *
 * `]` immediately after `[` or `[!` is a literal `]`, per POSIX. `-` first or
 * last is a literal `-`. Every other character inside a class is literal,
 * including `*`, `?`, `{` and `[` — which is the *only* way to match those
 * characters literally, since there are no backslash escapes here.
 */
function parseClass(
  chars: string[],
  start: number,
): { token: Token; end: number } | null {
  let i = start + 1;
  let negated = false;
  if (chars[i] === "!" || chars[i] === "^") {
    negated = true;
    i++;
  }
  const ranges: [number, number][] = [];
  let first = true;
  for (;;) {
    const char = chars[i];
    if (char === undefined) return null; // unterminated
    if (char === "]" && !first) {
      return { token: { kind: "class", negated, ranges }, end: i };
    }
    first = false;

    const low = char.codePointAt(0)!;
    if (chars[i + 1] === "-" && chars[i + 2] !== undefined && chars[i + 2] !== "]") {
      const high = chars[i + 2]!.codePointAt(0)!;
      if (high < low) {
        throw new FsError(
          `character class range is reversed: [${char}-${chars[i + 2]}]`,
        );
      }
      ranges.push([low, high]);
      i += 3;
      continue;
    }
    ranges.push([low, low]);
    i++;
  }
}

/**
 * The leading literal directory every expansion of `pattern` shares.
 *
 * Stops at the first segment containing a metacharacter, `{` included — so it is
 * computed before expansion and holds for all of them. Used only to skip rows;
 * the matcher is still what decides a match.
 */
function literalBase(pattern: string): string {
  const literal: string[] = [];
  for (const segment of splitSegments(pattern)) {
    if (/[*?[{]/.test(segment)) break;
    literal.push(segment);
  }
  return literal.length === 0 ? "/" : `/${literal.join("/")}`;
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/**
 * Match a compiled pattern's segments against a path's segments.
 *
 * `**` matches **zero or more** segments, everywhere it appears, including at
 * the end — so `/src/**` matches `/src` itself as well as everything under it,
 * and `/a/**` + `/b` is `/a/b`. Consistency was chosen over bash's special
 * cases; `/src` + `/**` + `/*` is the spelling for "under `/src`, excluding
 * `/src`" (written in pieces here only because `*` + `/` would close this
 * comment).
 *
 * The loop is the standard backtracking wildcard match: advance greedily,
 * remember the last `**`, and on a mismatch resume from one segment further
 * along it. `**` is the only variable-length construct at this level, so one
 * backtrack point is enough and the match is O(pattern × path) worst case with
 * no recursion.
 */
function matchSegments(pattern: Segment[], path: string[]): boolean {
  let p = 0;
  let s = 0;
  let starP = -1;
  let starS = -1;

  while (s < path.length) {
    if (p < pattern.length && pattern[p]!.globstar) {
      starP = p;
      starS = s;
      p++;
      continue;
    }
    if (p < pattern.length && matchSegment(pattern[p]!, path[s]!)) {
      p++;
      s++;
      continue;
    }
    if (starP >= 0) {
      starS++;
      s = starS;
      p = starP + 1;
      continue;
    }
    return false;
  }

  while (p < pattern.length && pattern[p]!.globstar) p++;
  return p === pattern.length;
}

/**
 * Match one compiled segment against one path segment.
 *
 * Same backtracking shape as {@link matchSegments}, one level down: `*` is the
 * only variable-length token. A path segment never contains `/` — the split
 * guarantees it — which is why nothing here needs a "must not match `/`" rule
 * for `*`, `?` or a character class. That property is structural, not a check
 * that could be forgotten.
 */
function matchSegment(segment: Segment, name: string): boolean {
  const chars = [...name]; // code points: `?` matches one, not one UTF-16 unit
  const tokens = segment.tokens;
  let p = 0;
  let i = 0;
  let starP = -1;
  let starI = -1;

  while (i < chars.length) {
    if (p < tokens.length && tokens[p]!.kind === "star") {
      starP = p;
      starI = i;
      p++;
      continue;
    }
    if (p < tokens.length && matchToken(tokens[p]!, chars[i]!)) {
      p++;
      i++;
      continue;
    }
    if (starP >= 0) {
      starI++;
      i = starI;
      p = starP + 1;
      continue;
    }
    return false;
  }

  while (p < tokens.length && tokens[p]!.kind === "star") p++;
  return p === tokens.length;
}

function matchToken(token: Token, char: string): boolean {
  const code = char.codePointAt(0)!;
  switch (token.kind) {
    case "star":
      return true; // handled by the caller; never reached with a single char
    case "any":
      return true;
    case "lit":
      return token.code === code;
    case "class": {
      const inside = token.ranges.some(([low, high]) => code >= low && code <= high);
      return token.negated ? !inside : inside;
    }
  }
}
