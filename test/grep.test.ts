import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import {
  compileRegex,
  FileStore,
  FsError,
  grep,
  MAX_FILE_BYTES,
  MAX_MATCHES,
  MAX_PATTERN_LENGTH,
  SPILLOVER_THRESHOLD,
  type FsBucket,
  type FsStorage,
  type GrepResult,
} from "../src/fs";

/**
 * feat-012 — the hand-written grep.
 *
 * Three things are on trial here and they are not the same thing.
 *
 * 1. **The matcher is correct** — the supported syntax behaves, and every
 *    unsupported construct is refused *by name* rather than mis-parsed.
 * 2. **The matcher cannot be made to hang.** The engine has no backtracking, so
 *    the patterns that are exponential in `RegExp` are linear here. Those tests
 *    would not finish if the property were false; that is the point of them.
 * 3. **The caller is never handed a partial result that looks complete.** Every
 *    limit — the match cap, the byte budget, a binary file, an unreadable one —
 *    has a test asserting both that it applied *and* that the result said so.
 *
 * The last block runs against a real `FileStore` on a real `bun:sqlite` engine,
 * including a file above the measured spillover threshold that is genuinely
 * stored as an R2 pointer. Whether that file is searched is feat-012's central
 * decision, and it is settled by inspecting the row and counting the bucket's
 * `get` calls rather than by taking grep's word for it.
 */

/** A real SQLite engine standing in for the Durable Object's, as fs.test.ts does. */
function storage(): FsStorage {
  const db = new Database(":memory:");
  return {
    sql: {
      exec(query: string, ...bindings: unknown[]) {
        const rows = db.query(query).all(...(bindings as never[])) as Record<
          string,
          unknown
        >[];
        return { toArray: () => rows };
      },
    },
    transactionSync<T>(closure: () => T): T {
      return db.transaction(closure)();
    },
  };
}

/**
 * An in-memory R2 that counts its reads.
 *
 * The count is the evidence for feat-012's fourth decision. "Are R2-backed files
 * searched?" is answered by whether a `get` happened, not by whether a match
 * came back — a grep that found nothing and a grep that never looked are
 * indistinguishable from the match list alone, and telling them apart is the
 * whole feature.
 */
function bucket(): FsBucket & { store: Map<string, Uint8Array>; gets: string[] } {
  const store = new Map<string, Uint8Array>();
  const gets: string[] = [];
  return {
    store,
    gets,
    async put(key: string, value: Uint8Array) {
      store.set(key, new Uint8Array(value));
      return undefined;
    },
    async get(key: string) {
      gets.push(key);
      const value = store.get(key);
      if (value === undefined) return null;
      return {
        async arrayBuffer() {
          return value.buffer.slice(
            value.byteOffset,
            value.byteOffset + value.byteLength,
          ) as ArrayBuffer;
        },
      };
    },
    async delete(key: string) {
      store.delete(key);
    },
    async head(key: string) {
      const value = store.get(key);
      return value === undefined ? null : { size: value.byteLength };
    },
  };
}

const encoder = new TextEncoder();

let r2: ReturnType<typeof bucket>;
let fs: FileStore;

beforeEach(() => {
  r2 = bucket();
  fs = new FileStore(storage(), r2, "tenant-under-test");
});

function write(path: string, text: string): Promise<unknown> {
  return fs.write(path, encoder.encode(text));
}

// ---------------------------------------------------------------------------
// The matcher: supported syntax
// ---------------------------------------------------------------------------

describe("the matcher — supported syntax", () => {
  test("literals, and the match span is where it is", () => {
    expect(compileRegex("abc").search("xxabcyy")).toEqual({ start: 2, end: 5 });
    expect(compileRegex("abc").search("abd")).toBeNull();
  });

  test(". is any code point", () => {
    expect(compileRegex("a.c").test("abc")).toBe(true);
    expect(compileRegex("a.c").test("a c")).toBe(true);
    expect(compileRegex("a.c").test("ac")).toBe(false);
  });

  test("character classes, ranges, negation", () => {
    expect(compileRegex("[a-c]+").search("xxbcax")).toEqual({ start: 2, end: 5 });
    expect(compileRegex("[abc]").test("d")).toBe(false);
    expect(compileRegex("[^a]").test("a")).toBe(false);
    expect(compileRegex("[^a]").test("b")).toBe(true);
    expect(compileRegex("[]a]").test("]")).toBe(true); // ] first is a literal
    expect(compileRegex("[a-]").test("-")).toBe(true); // - last is a literal
  });

  test("quantifiers, including counted repetition", () => {
    expect(compileRegex("ab*").search("a")).toEqual({ start: 0, end: 1 });
    expect(compileRegex("ab+").search("a")).toBeNull();
    expect(compileRegex("ab?c").test("ac")).toBe(true);
    expect(compileRegex("a{2,3}").search("aaaa")).toEqual({ start: 0, end: 3 });
    expect(compileRegex("a{2}").search("aaaa")).toEqual({ start: 0, end: 2 });
    expect(compileRegex("a{4,}").test("aaa")).toBe(false);
    expect(compileRegex("a{4,}").search("aaaaa")).toEqual({ start: 0, end: 5 });
  });

  test("alternation and grouping, with (?:…) as a synonym", () => {
    expect(compileRegex("(ab|cd)e").test("cde")).toBe(true);
    expect(compileRegex("(?:ab)+").search("ababab")).toEqual({ start: 0, end: 6 });
    expect(compileRegex("x(a|b)*y").test("xabbay")).toBe(true);
  });

  test("anchors are line anchors, because matching is per line", () => {
    expect(compileRegex("^abc$").test("abc")).toBe(true);
    expect(compileRegex("^abc$").test("xabc")).toBe(false);
    expect(compileRegex("^abc$").test("abcx")).toBe(false);
    expect(compileRegex("^$").test("")).toBe(true);
  });

  test("\\b and \\B are word boundaries", () => {
    expect(compileRegex("\\bcat\\b").test("the cat sat")).toBe(true);
    expect(compileRegex("\\bcat\\b").test("concatenate")).toBe(false);
    expect(compileRegex("\\Bcat\\B").test("concatenate")).toBe(true);
  });

  test("\\d \\w \\s and their complements", () => {
    expect(compileRegex("\\d+").search("abc123")).toEqual({ start: 3, end: 6 });
    expect(compileRegex("\\w+").search("  a_1 ")).toEqual({ start: 2, end: 5 });
    expect(compileRegex("\\s").test("a\tb")).toBe(true);
    expect(compileRegex("\\D").test("5")).toBe(false);
    expect(compileRegex("[\\d.]+").search("v1.2")).toEqual({ start: 1, end: 4 });
  });

  test("a backslash before punctuation makes it literal", () => {
    expect(compileRegex("a\\.c").test("a.c")).toBe(true);
    expect(compileRegex("a\\.c").test("abc")).toBe(false);
    expect(compileRegex("\\(x\\)").test("(x)")).toBe(true);
  });

  test("leftmost-LONGEST, not leftmost-first — the price of not backtracking", () => {
    // A backtracking engine returns "a" here, because the first alternative
    // wins. This one has no alternative ordering to prefer.
    expect(compileRegex("a|ab").search("ab")).toEqual({ start: 0, end: 2 });
    expect(compileRegex("ab|a").search("ab")).toEqual({ start: 0, end: 2 });
    // Leftmost still beats longest: the earlier start wins even when shorter.
    expect(compileRegex("bb|aaa").search("bb aaa")).toEqual({ start: 0, end: 2 });
  });

  test("the alphabet is code points, as feat-011's `?` is", () => {
    expect(compileRegex("^.$").test("🙂")).toBe(true); // one code point, two UTF-16 units
    expect(compileRegex("^..$").test("🙂")).toBe(false);
    expect(compileRegex("^.$").test("é")).toBe(true);
    expect(compileRegex("^..$").test("é\u0301")).toBe(true); // e + combining = two
  });

  test("case folding is opt-in, and is per code point", () => {
    expect(compileRegex("TODO").test("todo")).toBe(false);
    expect(compileRegex("TODO", { caseInsensitive: true }).test("todo")).toBe(true);
    expect(compileRegex("[a-z]+", { caseInsensitive: true }).test("ABC")).toBe(true);
    expect(compileRegex("É", { caseInsensitive: true }).test("é")).toBe(true);
    // A negated class stays coherent under folding: [^a] must not match "A".
    expect(compileRegex("[^a]", { caseInsensitive: true }).test("A")).toBe(false);
    // Length-changing folds are deliberately not done: ß is not SS.
    expect(compileRegex("ß", { caseInsensitive: true }).test("SS")).toBe(false);
  });

  test("fixed mode is the same engine with every character a literal", () => {
    expect(compileRegex("foo(bar)", { fixed: true }).test("foo(bar)")).toBe(true);
    // The same string as a regex is `foo` followed by a group — a different
    // question, which is exactly why `fixed` exists.
    expect(compileRegex("foo(bar)").test("foo(bar)")).toBe(false);
    expect(compileRegex("foo(bar)").test("foobar")).toBe(true);
    expect(compileRegex("a.c", { fixed: true }).test("abc")).toBe(false);
    expect(compileRegex("A", { fixed: true, caseInsensitive: true }).test("a")).toBe(
      true,
    );
  });
});

// ---------------------------------------------------------------------------
// The matcher: refusals
// ---------------------------------------------------------------------------

describe("the matcher — what it refuses, and that it says so by name", () => {
  /** Assert the compile throws an FsError whose message names the construct. */
  function refused(pattern: string, mentions: string): void {
    let message = "";
    expect(() => {
      try {
        compileRegex(pattern);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
        throw error;
      }
    }).toThrow(FsError);
    expect(message.toLowerCase()).toContain(mentions.toLowerCase());
  }

  test("backreferences — the construct the linear-time guarantee is bought with", () => {
    refused("(a)\\1", "backreference");
  });

  test("lookaround and named groups", () => {
    refused("(?=a)", "lookahead");
    refused("(?<=a)b", "lookbehind");
    refused("(?<name>a)", "named group");
  });

  test("lazy quantifiers — meaningless under leftmost-longest, so not accepted", () => {
    refused("a*?", "lazy");
    refused("a+?", "lazy");
    refused("a{1,2}?", "lazy");
  });

  test("unsupported escapes are named rather than silently dropped", () => {
    refused("\\p{L}", "not a supported escape");
    refused("\\uFFFD", "not a supported escape");
    refused("a\\", "trailing backslash");
  });

  test("malformed patterns", () => {
    refused("*a", "nothing to repeat");
    refused("(a", "unmatched `(`");
    refused("a)", "unmatched `)`");
    refused("[abc", "unterminated character class");
    refused("[z-a]", "reversed");
    refused("a{3,1}", "reversed");
  });

  test("an empty pattern is refused, exactly as an empty glob pattern is", () => {
    expect(() => compileRegex("")).toThrow(FsError);
  });

  test("the caps refuse to compute the blow-up rather than computing it", () => {
    refused("a{500}{500}", "instructions");
    refused("a{2000}", `${1000} limit`);
    expect(() => compileRegex("a".repeat(MAX_PATTERN_LENGTH + 1))).toThrow(FsError);
    expect(() => compileRegex("a".repeat(MAX_PATTERN_LENGTH))).not.toThrow();
  });

  test("a brace that is not a bound is an ordinary character, not an error", () => {
    // `/^\s*{$/` is a real search someone writes. It must compile.
    expect(compileRegex("^\\s*{$").test("  {")).toBe(true);
    expect(compileRegex("a{x}").test("a{x}")).toBe(true);
    expect(compileRegex("a{2").test("a{2")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The property the whole engine exists for
// ---------------------------------------------------------------------------

describe("linear time by construction — these tests finish, or the claim is false", () => {
  test("(a+)+$ against a non-matching string: exponential in a backtracker", () => {
    // In a backtracking engine this is the textbook catastrophe: ~2^n paths.
    // Here every one of the n starting positions runs one lockstep pass.
    const regex = compileRegex("(a+)+$");
    expect(regex.test("a".repeat(40) + "b")).toBe(false);
    expect(regex.test("a".repeat(200) + "b")).toBe(false);
    expect(regex.test("a".repeat(40))).toBe(true);
  });

  test("(a|a)* and (a*)* — the other two standard blow-ups", () => {
    expect(compileRegex("^(a|a)*$").test("a".repeat(60) + "b")).toBe(false);
    expect(compileRegex("^(a*)*$").test("a".repeat(60) + "b")).toBe(false);
    // A nullable body under a star is an epsilon cycle. It must terminate.
    expect(compileRegex("(a*)*b").test("aaa")).toBe(false);
    expect(compileRegex("(a*)*b").test("aaab")).toBe(true);
  });

  test("nested counted repetition, up to the program cap, still runs in one pass", () => {
    const regex = compileRegex("(a{1,20}){1,20}$");
    expect(regex.test("a".repeat(400) + "b")).toBe(false);
    expect(regex.test("a".repeat(400))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Differential test against the platform's own engine
// ---------------------------------------------------------------------------

/**
 * The hand-written engine, checked against `RegExp` on generated patterns.
 *
 * `RegExp` is the **oracle for the test**, never a dependency of the
 * implementation — `src/fs/regex.ts` imports nothing but `FsError`, and
 * AGENTS.md's "hand-written on purpose" is about the code that ships. Writing a
 * matcher by hand is only defensible if it is *right*, and hand-picked examples
 * check the cases their author already thought of.
 *
 * Two of the three comparisons are exact. The third cannot be, and the asymmetry
 * is the point: `RegExp` is leftmost-**first** and this engine is
 * leftmost-**longest**, so their match *ends* legitimately differ. What must
 * always hold is that our end is never *shorter* — a longest match that is
 * shorter than the first match found is simply a bug.
 */
describe("differential — 20 000 generated (pattern, subject) pairs vs RegExp", () => {
  test("agree on whether there is a match, and on where it starts", () => {
    // A fixed LCG: this is a deterministic test, not a nightly fuzzer. A
    // failure reproduces exactly.
    let seed = 12345;
    const rnd = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const pick = <T,>(xs: T[]): T => xs[rnd(xs.length)]!;

    const ATOMS = [
      "a", "b", "c", ".", "[ab]", "[^a]", "[a-c]",
      "\\d", "\\w", "\\s", "\\b", "[\\dc]", "[^\\s]",
    ];
    const atom = (depth: number): string =>
      depth < 3 && rnd(4) === 0 ? `(${alt(depth + 1)})` : pick(ATOMS);
    const repeat = (depth: number): string => {
      const a = atom(depth);
      switch (rnd(6)) {
        case 0: return a + "*";
        case 1: return a + "+";
        case 2: return a + "?";
        case 3: return a + `{${rnd(3)},${rnd(3) + 3}}`;
        default: return a;
      }
    };
    const cat = (depth: number): string => {
      let out = "";
      for (let i = 0, n = 1 + rnd(4); i < n; i++) out += repeat(depth);
      return out;
    };
    function alt(depth: number): string {
      let out = cat(depth);
      for (let i = 0, n = rnd(3); i < n; i++) out += "|" + cat(depth);
      return out;
    }
    const subject = (): string => {
      let out = "";
      for (let i = 0, n = rnd(9); i < n; i++) {
        out += pick(["a", "b", "c", "d", "1", " ", "_"]);
      }
      return out;
    };

    const failures: string[] = [];
    let checked = 0;
    while (checked < 20_000 && failures.length < 10) {
      let pattern = alt(0);
      if (rnd(5) === 0) pattern = "^" + pattern;
      if (rnd(5) === 0) pattern = pattern + "$";

      let oracle: RegExp;
      try {
        oracle = new RegExp(pattern);
      } catch {
        continue; // RegExp rejects what we allow (e.g. `\b*`); nothing to compare
      }
      const mine = compileRegex(pattern);

      for (let k = 0; k < 6; k++) {
        const text = subject();
        const theirs = oracle.exec(text);
        const ours = mine.search(text);
        checked++;
        const where = `/${pattern}/ on ${JSON.stringify(text)}`;
        if ((theirs !== null) !== (ours !== null)) {
          failures.push(`${where}: found ${theirs !== null} vs ${ours !== null}`);
        } else if (theirs !== null && ours !== null) {
          if (theirs.index !== ours.start) {
            failures.push(`${where}: start ${theirs.index} vs ${ours.start}`);
          } else if (ours.end < theirs.index + theirs[0]!.length) {
            failures.push(`${where}: leftmost-longest is shorter than RegExp's`);
          }
        }
      }
    }

    expect(failures).toEqual([]);
    expect(checked).toBeGreaterThanOrEqual(20_000);
  });
});

// ---------------------------------------------------------------------------
// grep over the file table
// ---------------------------------------------------------------------------

const SIMPLE = "alpha\nbeta needle gamma\nomega\n";

describe("grep over the file table", () => {
  beforeEach(async () => {
    await write("/src/index.ts", SIMPLE);
    await write("/src/lib/util.ts", "helper\nno match here\n");
    await write("/docs/readme.md", "needle in the docs\n");
  });

  test("finds a match, and reports it in both coordinate systems", async () => {
    const result = await grep(fs, "needle", { include: "/src/**" });
    expect(result.matches).toHaveLength(1);
    const [match] = result.matches;
    expect(match).toEqual({
      path: "/src/index.ts",
      line: 2,
      column: 6,
      matchLength: 6,
      lineByteOffset: 6, // "alpha\n" is six bytes
      matchByteOffset: 11, // + "beta " is five more
      matchByteLength: 6,
      text: "beta needle gamma",
      textStart: 0,
      textTruncated: false,
      lossy: false,
    });
    expect(result.complete).toBe(true);
  });

  test("column counts code points; the byte offset counts bytes", async () => {
    // "héllo wörld " is twelve code points and fourteen bytes.
    await write("/src/unicode.ts", "héllo wörld needle\n");
    const result = await grep(fs, "needle", { include: "/src/unicode.ts" });
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]!.column).toBe(13);
    expect(result.matches[0]!.matchByteOffset).toBe(14);
    expect(result.complete).toBe(true);
  });

  test("results are ordered by path then line, over whole rows of the table", async () => {
    const result = await grep(fs, "needle");
    expect(result.matches.map((m) => [m.path, m.line])).toEqual([
      ["/docs/readme.md", 1],
      ["/src/index.ts", 2],
    ]);
    expect(result.candidates).toBe(3);
    expect(result.filesSearched).toBe(3);
    expect(result.filesMatched).toBe(2);
    expect(result.complete).toBe(true);
  });

  test("a non-matching pattern returns nothing, completely", async () => {
    const result = await grep(fs, "haystack");
    expect(result.matches).toEqual([]);
    expect(result.complete).toBe(true);
    expect(result.filesSearched).toBe(3);
  });

  test("scoping is feat-011's glob, not a second path syntax", async () => {
    expect((await grep(fs, "e", { include: "/src/**/*.ts" })).candidates).toBe(2);
    expect((await grep(fs, "e", { include: "/{docs,src}/*.*" })).candidates).toBe(2);
    expect((await grep(fs, "needle", { include: "**", from: "/docs" })).matches)
      .toHaveLength(1);
    expect((await grep(fs, "needle", { from: "/nowhere" })).candidates).toBe(0);
    // And its errors are its errors: a pattern that escapes the root is refused.
    await expect(grep(fs, "x", { include: "/../etc" })).rejects.toThrow(FsError);
  });

  test("directories are not searched — they are rows, but they have no content", async () => {
    const result = await grep(fs, "src");
    expect(result.matches).toEqual([]);
    expect(result.candidates).toBe(3); // three files; /src and /docs are not
  });

  test("one match per line, leftmost — a line is reported once", async () => {
    await write("/src/repeat.ts", "aa aa aa\n");
    const result = await grep(fs, "aa", { include: "/src/repeat.ts" });
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]!.column).toBe(1);
  });

  test("case sensitivity is the default and the opt-out is per call", async () => {
    await write("/src/case.ts", "TODO upper\ntodo lower\n");
    const sensitive = await grep(fs, "TODO", { include: "/src/case.ts" });
    expect(sensitive.matches.map((m) => m.line)).toEqual([1]);
    const folded = await grep(fs, "TODO", {
      include: "/src/case.ts",
      caseInsensitive: true,
    });
    expect(folded.matches.map((m) => m.line)).toEqual([1, 2]);
  });

  test("fixed mode searches for the characters, not for a pattern", async () => {
    await write("/src/call.ts", "log(x)\n");
    expect((await grep(fs, "log(x)", { include: "/src/call.ts" })).matches).toEqual(
      [],
    );
    expect(
      (await grep(fs, "log(x)", { include: "/src/call.ts", fixed: true })).matches,
    ).toHaveLength(1);
  });

  test("line splitting: LF only, a trailing CR is stripped, no phantom last line", async () => {
    await write("/src/crlf.ts", "alpha\r\nneedle\r\nomega\r\n");
    // Without stripping the CR, `$` would anchor after it and find nothing.
    const anchored = await grep(fs, "^needle$", { include: "/src/crlf.ts" });
    expect(anchored.matches.map((m) => m.line)).toEqual([2]);

    await write("/src/tail.ts", "one\ntwo");
    expect(
      (await grep(fs, "two", { include: "/src/tail.ts" })).matches[0]!.line,
    ).toBe(2);

    // A trailing LF ends the last line; it does not invent an empty one.
    await write("/src/blank-a.ts", "one\n");
    await write("/src/blank-b.ts", "one\n\n");
    expect((await grep(fs, "^$", { include: "/src/blank-a.ts" })).matches).toEqual(
      [],
    );
    expect(
      (await grep(fs, "^$", { include: "/src/blank-b.ts" })).matches.map(
        (m) => m.line,
      ),
    ).toEqual([2]);
  });

  test("a pattern that matches the empty string matches every line, and says so", async () => {
    // Documented behaviour, not an error: the pattern says what it says. The
    // caller learns the shape of the answer from `matches`, not by guessing.
    const result = await grep(fs, "x*", { include: "/src/index.ts" });
    expect(result.matches.map((m) => [m.line, m.matchLength])).toEqual([
      [1, 0],
      [2, 0],
      [3, 0],
    ]);
  });

  test("a very long line comes back as a window, positioned near the match", async () => {
    const line = "z".repeat(5000) + "needle" + "z".repeat(5000);
    await write("/src/minified.ts", line + "\n");
    const result = await grep(fs, "needle", { include: "/src/minified.ts" });
    const [match] = result.matches;
    expect(match!.column).toBe(5001);
    expect(match!.matchByteOffset).toBe(5000);
    expect(match!.textTruncated).toBe(true);
    expect(match!.text.length).toBe(512);
    expect(match!.textStart).toBe(5000 - 128); // a quarter of the window ahead
    expect(match!.text).toContain("needle");
    // Truncating the *rendering* of a line is not an incomplete search.
    expect(result.complete).toBe(true);
  });

  test("bad option values are refused rather than coerced", async () => {
    await expect(grep(fs, "a", { limit: -1 })).rejects.toThrow(FsError);
    await expect(grep(fs, "a", { limit: 1.5 })).rejects.toThrow(FsError);
    await expect(grep(fs, "a", { maxTotalBytes: -8 })).rejects.toThrow(FsError);
  });
});

// ---------------------------------------------------------------------------
// The fourth decision: R2-backed files
// ---------------------------------------------------------------------------

/**
 * A file that is genuinely over the measured spillover threshold, built out of
 * short lines so the search is a walk rather than one enormous line.
 *
 * 16 385 lines of 64 bytes is 1 048 640 bytes, which is 64 past the threshold
 * before the needle line is even appended.
 */
const BULK_LINES = 16_385;
const BULK_BYTES = BULK_LINES * 64;
const NEEDLE_LINE = "needle-in-r2 here";
const SPILLED =
  ("x".repeat(63) + "\n").repeat(BULK_LINES) + NEEDLE_LINE + "\n" + "y".repeat(1000);

describe("R2-backed files ARE searched — feat-012's fourth decision", () => {
  beforeEach(async () => {
    await write("/data/spilled.log", SPILLED);
    await write("/data/small.log", "needle inline\n");
  });

  test("the file really is an R2 pointer — read out of the row, not asserted", () => {
    const row = fs.rawRow("/data/spilled.log")!;
    expect(row.storage).toBe("r2");
    expect(row.content).toBeNull();
    expect(typeof row.r2_key).toBe("string");
    expect(Number(row.size)).toBeGreaterThan(SPILLOVER_THRESHOLD);
  });

  test("a match is found INSIDE the spilled file, at an exact byte offset", async () => {
    const result = await grep(fs, "needle-in-r2", { include: "/data/**" });
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]).toEqual({
      path: "/data/spilled.log",
      line: BULK_LINES + 1,
      column: 1,
      matchLength: 12,
      lineByteOffset: BULK_BYTES,
      matchByteOffset: BULK_BYTES,
      matchByteLength: 12,
      text: NEEDLE_LINE,
      textStart: 0,
      textTruncated: false,
      lossy: false,
    });
    expect(result.complete).toBe(true);
  });

  test("the R2 GET happened — the cost of that decision, counted", async () => {
    const key = String(fs.rawRow("/data/spilled.log")!.r2_key);
    r2.gets.length = 0;
    await grep(fs, "needle", { include: "/data/**" });
    expect(r2.gets).toEqual([key]);
    // The inline file cost no fetch at all; routing stayed inside feat-010.
    expect(r2.gets).toHaveLength(1);
  });

  test("grep's match record carries no trace of where the bytes lived", async () => {
    const result = await grep(fs, "needle", { include: "/data/**" });
    for (const match of result.matches) {
      expect(Object.keys(match)).not.toContain("storage");
      expect(Object.keys(match)).not.toContain("r2Key");
    }
    // Inline and spilled files are reported in exactly the same shape.
    expect(new Set(result.matches.map((m) => Object.keys(m).join(",")))).toHaveLength(
      1,
    );
  });

  test("the caller can decline the cost — and is TOLD which files it declined", async () => {
    const key = String(fs.rawRow("/data/spilled.log")!.r2_key);
    r2.gets.length = 0;
    // `maxFileBytes: SPILLOVER_THRESHOLD` is the spelling for "inline only",
    // said in bytes, so grep never has to branch on `storage`.
    const result = await grep(fs, "needle", {
      include: "/data/**",
      maxFileBytes: SPILLOVER_THRESHOLD,
    });

    expect(r2.gets).toEqual([]); // no fetch, so no latency and no bill
    expect(result.matches.map((m) => m.path)).toEqual(["/data/small.log"]);

    // THE POINT OF THE WHOLE FEATURE: the result does not look complete.
    expect(result.complete).toBe(false);
    expect(result.skipped).toEqual([
      {
        path: "/data/spilled.log",
        size: SPILLED.length,
        reason: "file-too-large",
      },
    ]);
  });

  test("the byte budget bounds a whole call, and names every file it excluded", async () => {
    // Files are read in path order, so `/data/zz-spilled.log` is the second of
    // the two spilled files and it is the one the budget must exclude.
    await write("/data/zz-spilled.log", SPILLED);
    const inlineBytes = "needle inline\n".length;
    r2.gets.length = 0;

    const result = await grep(fs, "needle-in-r2", {
      include: "/data/**",
      maxTotalBytes: inlineBytes + SPILLED.length, // room for one spilled file
    });

    expect(r2.gets).toHaveLength(1); // the second was never fetched
    expect(result.matches.map((m) => m.path)).toEqual(["/data/spilled.log"]);
    expect(result.complete).toBe(false);
    expect(result.skipped.map((s) => [s.path, s.reason])).toEqual([
      ["/data/zz-spilled.log", "byte-budget"],
    ]);
    expect(result.bytesRead).toBe(inlineBytes + SPILLED.length);
  });

  test("a dangling R2 pointer is reported, not thrown and not silently empty", async () => {
    const key = String(fs.rawRow("/data/spilled.log")!.r2_key);
    r2.store.delete(key); // the two stores now disagree

    const result = await grep(fs, "needle", { include: "/data/**" });
    expect(result.matches.map((m) => m.path)).toEqual(["/data/small.log"]);
    expect(result.complete).toBe(false);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]!.reason).toBe("unreadable");
    expect(result.skipped[0]!.detail).toContain(key);
  });

  test("the per-file ceiling cannot be raised by the caller, only lowered", async () => {
    const huge = "q".repeat(MAX_FILE_BYTES + 1);
    await write("/data/huge.log", "needle\n" + huge);
    const result = await grep(fs, "needle", {
      include: "/data/huge.log",
      maxFileBytes: Number.MAX_SAFE_INTEGER,
    });
    expect(result.matches).toEqual([]);
    expect(result.complete).toBe(false);
    expect(result.skipped[0]!.reason).toBe("file-too-large");
  });
});

// ---------------------------------------------------------------------------
// Binary and non-UTF-8 content
// ---------------------------------------------------------------------------

describe("binary and non-UTF-8 content, which this filesystem really holds", () => {
  test("a file containing NUL is skipped as binary — and the caller is told", async () => {
    // The needle is in there as plain ASCII. A grep that searched it would
    // "find" a match inside a PNG, which is noise dressed as a result.
    const binary = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x00, 0x1a, 0x0a, ...encoder.encode("needle"), 0x00,
    ]);
    await fs.write("/data/image.png", binary);
    await write("/data/notes.txt", "needle here\n");

    const result = await grep(fs, "needle");
    expect(result.matches.map((m) => m.path)).toEqual(["/data/notes.txt"]);
    expect(result.complete).toBe(false);
    expect(result.skipped).toEqual([
      { path: "/data/image.png", size: binary.length, reason: "binary" },
    ]);
    // Reading it was still the cost of finding out. Honest accounting.
    expect(result.bytesRead).toBe(binary.length + "needle here\n".length);
  });

  test("invalid UTF-8 without a NUL is searched, and every offset stays honest", async () => {
    // 0xff cannot start a UTF-8 sequence. There is no NUL, so this is text as
    // far as the heuristic is concerned, and it is searched as such.
    const bytes = new Uint8Array([
      ...encoder.encode("prefix "),
      0xff,
      ...encoder.encode(" needle\n"),
    ]);
    await fs.write("/data/mojibake.txt", bytes);

    const result = await grep(fs, "needle", { include: "/data/**" });
    expect(result.matches).toHaveLength(1);
    const [match] = result.matches;
    expect(match!.lossy).toBe(true);
    // Exact or absent, never approximate: the replacement character's byte
    // length has nothing to do with the byte it replaced.
    expect(match!.matchByteOffset).toBeNull();
    expect(match!.matchByteLength).toBeNull();
    expect(match!.lineByteOffset).toBe(0); // the line start is still exact
    expect(match!.column).toBe(10);
    expect(match!.text).toContain("\ufffd");
    expect(result.complete).toBe(true);
  });

  test("a UTF-8 BOM is content, so it does not shift the offsets behind it", async () => {
    const bytes = new Uint8Array([
      0xef, 0xbb, 0xbf, ...encoder.encode("needle\n"),
    ]);
    await fs.write("/data/bom.txt", bytes);
    const result = await grep(fs, "needle", { include: "/data/bom.txt" });
    expect(result.matches[0]!.matchByteOffset).toBe(3);
    expect(result.matches[0]!.column).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// The invariant the feature exists for
// ---------------------------------------------------------------------------

describe("a capped result is never mistakable for a complete one", () => {
  const LINES = 12;

  beforeEach(async () => {
    await write(
      "/logs/a.log",
      Array.from({ length: LINES }, (_, i) => `line ${i} m`).join("\n") + "\n",
    );
    await write("/logs/b.log", "m\n");
  });

  test("the match cap stops the search, and every part of that is reported", async () => {
    const result = await grep(fs, "m", { limit: 3 });
    expect(result.matches).toHaveLength(3);
    expect(result.matches.map((m) => m.line)).toEqual([1, 2, 3]);
    expect(result.complete).toBe(false);
    expect(result.stoppedBy).toEqual([
      {
        kind: "match-limit",
        limit: 3,
        atPath: "/logs/a.log", // it stopped *inside* this file
        filesUnsearched: 1, // and never opened this many more
      },
    ]);
    // A file the cap cut short is not counted as searched.
    expect(result.filesSearched).toBe(0);
  });

  test("stopping between files is reported too, with no file named", async () => {
    const result = await grep(fs, "m", { limit: LINES });
    expect(result.matches).toHaveLength(LINES);
    expect(result.complete).toBe(false);
    expect(result.stoppedBy[0]).toEqual({
      kind: "match-limit",
      limit: LINES,
      atPath: null,
      filesUnsearched: 1,
    });
    expect(result.filesSearched).toBe(1); // a.log was searched to its end
  });

  test("a cap that is reached exactly at the end is not a truncation", async () => {
    const result = await grep(fs, "m", { limit: LINES + 1 });
    expect(result.matches).toHaveLength(LINES + 1);
    expect(result.complete).toBe(true);
    expect(result.stoppedBy).toEqual([]);
  });

  test("the match cap is a ceiling the caller can lower but not raise", async () => {
    await write(
      "/logs/many.log",
      Array.from({ length: MAX_MATCHES + 50 }, () => "m").join("\n") + "\n",
    );
    const result = await grep(fs, "m", {
      include: "/logs/many.log",
      limit: 1_000_000,
    });
    expect(result.matches).toHaveLength(MAX_MATCHES);
    expect(result.complete).toBe(false);
    expect(result.stoppedBy[0]!.limit).toBe(MAX_MATCHES);
  });

  test("`complete` is exactly `no skips and no caps`, on every path through", async () => {
    const binary = new Uint8Array([0x00, 0x6d]);
    await fs.write("/logs/c.bin", binary);

    const results: GrepResult[] = [
      await grep(fs, "m"),
      await grep(fs, "m", { limit: 2 }),
      await grep(fs, "zzz"),
      await grep(fs, "m", { include: "/logs/b.log" }),
      await grep(fs, "m", { maxTotalBytes: 1 }),
    ];
    for (const result of results) {
      expect(result.complete).toBe(
        result.skipped.length === 0 && result.stoppedBy.length === 0,
      );
    }
    // …and the five calls are not all the same case.
    expect(new Set(results.map((r) => r.complete))).toEqual(new Set([true, false]));
  });
});
