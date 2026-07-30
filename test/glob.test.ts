import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import {
  compileGlob,
  expandBraces,
  FileStore,
  FsError,
  glob,
  matchGlob,
  MAX_BRACE_EXPANSIONS,
  MAX_PATH_BYTES,
  SPILLOVER_THRESHOLD,
  type FsBucket,
  type FsStorage,
} from "../src/fs";

/**
 * feat-011 — the hand-written glob.
 *
 * Two halves, and the second is not optional. The syntax this matcher supports
 * is exercised feature by feature; the syntax it deliberately does *not* support
 * is exercised too, each case pinning the **documented** behaviour rather than
 * leaving it to be discovered by feat-013. `docs/DECISIONS.md` carries the same
 * two lists in prose, and these tests are what keep that document honest.
 *
 * Most tests use `matchGlob`, which is the matcher with no filesystem attached.
 * The last block runs `glob` over a real `FileStore` on a real SQLite engine,
 * because "filters the file table" is the actual claim.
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

/** An in-memory R2, enough for a spilled file to exist and read back. */
function bucket(): FsBucket {
  const store = new Map<string, Uint8Array>();
  return {
    async put(key: string, value: Uint8Array) {
      store.set(key, new Uint8Array(value));
      return undefined;
    },
    async get(key: string) {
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

// `**` and `*` cannot be written adjacent to `/` inside a block comment, but in
// code they are ordinary strings. Named here so the intent stays readable.
const ANY_DEPTH_TS = "/**/*.ts";

describe("* — within one segment, never across", () => {
  test("matches a run of characters inside a segment", () => {
    expect(matchGlob("/src/*.ts", "/src/index.ts")).toBe(true);
    expect(matchGlob("/src/*", "/src/index.ts")).toBe(true);
    expect(matchGlob("/src/a*z.ts", "/src/abcz.ts")).toBe(true);
    expect(matchGlob("/src/*a*.ts", "/src/banana.ts")).toBe(true);
    expect(matchGlob("/*", "/README.md")).toBe(true);
  });

  test("matches the empty run", () => {
    expect(matchGlob("/src/*.ts", "/src/.ts")).toBe(true);
    expect(matchGlob("/src/a*", "/src/a")).toBe(true);
  });

  test("stops at a directory boundary — this is the whole point of *", () => {
    expect(matchGlob("/src/*.ts", "/src/lib/index.ts")).toBe(false);
    expect(matchGlob("/*", "/src/index.ts")).toBe(false);
    expect(matchGlob("/src/*", "/src")).toBe(false);
  });

  test("backtracks rather than committing to the first greedy split", () => {
    // A naive greedy `*` eats "ab.ts" and then has no ".ts" left to match.
    expect(matchGlob("/src/*.ts", "/src/ab.ts.ts")).toBe(true);
    expect(matchGlob("/src/*a*b*c", "/src/xxaayybbzzc")).toBe(true);
    expect(matchGlob("/src/*a*b*c", "/src/xxaayybbzz")).toBe(false);
  });
});

describe("** — crossing directory boundaries", () => {
  test("crosses any number of boundaries, including zero", () => {
    expect(matchGlob(ANY_DEPTH_TS, "/a.ts")).toBe(true); // zero segments
    expect(matchGlob(ANY_DEPTH_TS, "/src/a.ts")).toBe(true); // one
    expect(matchGlob(ANY_DEPTH_TS, "/src/lib/deep/deeper/a.ts")).toBe(true); // four
  });

  test("crosses boundaries in the middle of a pattern too", () => {
    expect(matchGlob("/src/**/test/*.ts", "/src/a/b/test/x.ts")).toBe(true);
    expect(matchGlob("/src/**/test/*.ts", "/src/test/x.ts")).toBe(true);
    expect(matchGlob("/src/**/test/*.ts", "/src/a/test/x/y.ts")).toBe(false);
  });

  test("more than one ** in a pattern, with backtracking between them", () => {
    expect(matchGlob("/**/x/**/y.ts", "/a/b/x/c/d/y.ts")).toBe(true);
    expect(matchGlob("/**/x/**/y.ts", "/x/y.ts")).toBe(true);
    expect(matchGlob("/**/x/**/y.ts", "/a/y.ts")).toBe(false);
    // The first candidate for `a` is segment 1, which strands the rest; the
    // matcher has to give that up and take the second `a`.
    expect(matchGlob("/**/a/*.ts", "/x/a/y/a/z.ts")).toBe(true);
  });

  test("a trailing ** matches the directory itself as well as its subtree", () => {
    // DOCUMENTED, and the one place this differs from some shells: `**` means
    // zero-or-more segments everywhere it appears, with no special case at the
    // end. `/src/**` therefore includes `/src`.
    expect(matchGlob("/src/**", "/src")).toBe(true);
    expect(matchGlob("/src/**", "/src/a.ts")).toBe(true);
    expect(matchGlob("/src/**", "/src/lib/deep/a.ts")).toBe(true);
    expect(matchGlob("/src/**", "/srcx/a.ts")).toBe(false);
    // The spelling for "everything under /src, excluding /src itself":
    expect(matchGlob("/src/**/*", "/src")).toBe(false);
    expect(matchGlob("/src/**/*", "/src/a.ts")).toBe(true);
  });

  test("a leading ** anchors nothing", () => {
    expect(matchGlob("/**", "/anything/at/all")).toBe(true);
    expect(matchGlob("/**/README.md", "/a/b/README.md")).toBe(true);
    expect(matchGlob("/**/README.md", "/a/b/README.mdx")).toBe(false);
  });
});

describe("? — exactly one character", () => {
  test("matches one character and never a separator", () => {
    expect(matchGlob("/src/?.ts", "/src/a.ts")).toBe(true);
    expect(matchGlob("/src/?.ts", "/src/ab.ts")).toBe(false);
    expect(matchGlob("/src/?.ts", "/src/.ts")).toBe(false);
    expect(matchGlob("/src/???.ts", "/src/abc.ts")).toBe(true);
    expect(matchGlob("/?/a.ts", "/x/a.ts")).toBe(true);
    expect(matchGlob("/a?b", "/a/b")).toBe(false);
  });

  test("one character means one Unicode code point, not one UTF-16 unit", () => {
    expect(matchGlob("/src/?.ts", "/src/é.ts")).toBe(true); // U+00E9
    expect(matchGlob("/src/?.ts", "/src/🙂.ts")).toBe(true); // U+1F642, a surrogate pair
    // DOCUMENTED consequence: a combining sequence is two code points, so it
    // takes two `?`. This is honest rather than clever — no NFC folding happens
    // anywhere in this filesystem.
    expect(matchGlob("/src/?.ts", "/src/é.ts")).toBe(false);
    expect(matchGlob("/src/??.ts", "/src/é.ts")).toBe(true);
  });
});

describe("{a,b} — brace alternation", () => {
  test("expands to alternatives, in order, left group first", () => {
    expect(expandBraces("/{a,b}/{c,d}")).toEqual([
      "/a/c",
      "/a/d",
      "/b/c",
      "/b/d",
    ]);
    expect(compileGlob("/src/*.{ts,js}").expansions).toEqual([
      "/src/*.ts",
      "/src/*.js",
    ]);
  });

  test("matches any alternative and nothing else", () => {
    expect(matchGlob("/src/{a,b}.ts", "/src/a.ts")).toBe(true);
    expect(matchGlob("/src/{a,b}.ts", "/src/b.ts")).toBe(true);
    expect(matchGlob("/src/{a,b}.ts", "/src/c.ts")).toBe(false);
    expect(matchGlob("/src/*.{ts,js}", "/src/main.js")).toBe(true);
    expect(matchGlob("/src/*.{ts,js}", "/src/main.css")).toBe(false);
  });

  test("nests", () => {
    expect(expandBraces("/{a,{b,c}}.ts")).toEqual(["/a.ts", "/b.ts", "/c.ts"]);
    expect(matchGlob("/{a,{b,c}}.ts", "/c.ts")).toBe(true);
    expect(matchGlob("/{a,{b,c}}.ts", "/d.ts")).toBe(false);
  });

  test("a group may contain a separator, so alternatives differ in depth", () => {
    // This is why expansion runs on the whole pattern before it is split into
    // segments, rather than segment by segment.
    expect(expandBraces("/src/{a,b/c}.ts")).toEqual(["/src/a.ts", "/src/b/c.ts"]);
    expect(matchGlob("/src/{a,b/c}.ts", "/src/b/c.ts")).toBe(true);
  });

  test("an empty alternative is an alternative", () => {
    expect(matchGlob("/src/{,nested/}a.ts", "/src/a.ts")).toBe(true);
    expect(matchGlob("/src/{,nested/}a.ts", "/src/nested/a.ts")).toBe(true);
    // `/src//a.ts` collapses to `/src/a.ts` — the same collapse normalizePath
    // does, not a second rule.
    expect(compileGlob("/src/{,nested/}a.ts").expansions).toEqual([
      "/src/a.ts",
      "/src/nested/a.ts",
    ]);
  });

  test("refuses an expansion past the cap instead of computing it", () => {
    const eight = "/" + "{a,b}".repeat(8); // 2^8 = 256, exactly the cap
    expect(compileGlob(eight).expansions.length).toBe(MAX_BRACE_EXPANSIONS);
    const nine = "/" + "{a,b}".repeat(9); // 512
    expect(() => compileGlob(nine)).toThrow(FsError);
  });
});

describe("character classes", () => {
  test("[abc], ranges, and multiple ranges in one class", () => {
    expect(matchGlob("/src/[abc].ts", "/src/a.ts")).toBe(true);
    expect(matchGlob("/src/[abc].ts", "/src/c.ts")).toBe(true);
    expect(matchGlob("/src/[abc].ts", "/src/d.ts")).toBe(false);
    expect(matchGlob("/src/[a-z].ts", "/src/m.ts")).toBe(true);
    expect(matchGlob("/src/[a-z].ts", "/src/1.ts")).toBe(false);
    expect(matchGlob("/src/[a-cx-z].ts", "/src/y.ts")).toBe(true);
    expect(matchGlob("/src/[a-cx-z].ts", "/src/m.ts")).toBe(false);
    expect(matchGlob("/v[0-9].[0-9].txt", "/v1.4.txt")).toBe(true);
  });

  test("a class matches exactly one character", () => {
    expect(matchGlob("/src/[a-z].ts", "/src/ab.ts")).toBe(false);
    expect(matchGlob("/src/[a-z][a-z].ts", "/src/ab.ts")).toBe(true);
  });

  test("negation, with either ! or ^", () => {
    expect(matchGlob("/src/[!a-z].ts", "/src/1.ts")).toBe(true);
    expect(matchGlob("/src/[!a-z].ts", "/src/m.ts")).toBe(false);
    expect(matchGlob("/src/[^0-9].ts", "/src/m.ts")).toBe(true);
    expect(matchGlob("/src/[^0-9].ts", "/src/7.ts")).toBe(false);
  });

  test("] first and - last are literals, per POSIX", () => {
    expect(matchGlob("/src/[]a].ts", "/src/].ts")).toBe(true);
    expect(matchGlob("/src/[]a].ts", "/src/a.ts")).toBe(true);
    expect(matchGlob("/src/[]a].ts", "/src/b.ts")).toBe(false);
    expect(matchGlob("/src/[a-].ts", "/src/-.ts")).toBe(true);
    expect(matchGlob("/src/[a-].ts", "/src/a.ts")).toBe(true);
    expect(matchGlob("/src/[a-].ts", "/src/b.ts")).toBe(false);
  });

  test("a class is the only way to match a metacharacter literally", () => {
    // There are no backslash escapes here, so this is the escape hatch and it
    // has to work for every metacharacter.
    expect(matchGlob("/src/[*].ts", "/src/*.ts")).toBe(true);
    expect(matchGlob("/src/[*].ts", "/src/x.ts")).toBe(false);
    expect(matchGlob("/src/[?].ts", "/src/?.ts")).toBe(true);
    expect(matchGlob("/src/[?].ts", "/src/x.ts")).toBe(false);
    expect(matchGlob("/data/[[]0[]].bin", "/data/[0].bin")).toBe(true);
    expect(matchGlob("/data/[{].bin", "/data/{.bin")).toBe(true);
    expect(matchGlob("/data/[}].bin", "/data/}.bin")).toBe(true);
    expect(matchGlob("/data/[,].bin", "/data/,.bin")).toBe(true);
  });

  test("a reversed range is refused, not silently matched by nothing", () => {
    // The one malformed class that throws. `[z-a]` can only be a mistake, and a
    // pattern that matches nothing forever is the expensive kind of wrong.
    expect(() => compileGlob("/src/[z-a].ts")).toThrow(FsError);
  });
});

describe("path semantics are feat-010's, applied to the pattern too", () => {
  test("the pattern is normalized before it is compiled", () => {
    expect(compileGlob("/src//lib/./*.ts").pattern).toBe("/src/lib/*.ts");
    expect(compileGlob("/src/lib/../*.ts").pattern).toBe("/src/*.ts");
    expect(compileGlob("/src/").pattern).toBe("/src");
  });

  test("the path under test is normalized before it is matched", () => {
    expect(matchGlob("/src/*.ts", "/src//lib/../a.ts")).toBe(true);
  });

  test("a pattern that escapes the root, or is malformed, is refused", () => {
    expect(() => compileGlob("/../etc/*")).toThrow(FsError);
    expect(() => compileGlob("")).toThrow(FsError);
    expect(() => compileGlob("/a\0b/*")).toThrow(FsError);
    expect(() => compileGlob("/" + "a".repeat(MAX_PATH_BYTES))).toThrow(FsError);
  });

  test("a relative pattern is resolved against `from`, which defaults to /", () => {
    expect(matchGlob("*.ts", "/a.ts")).toBe(true);
    expect(matchGlob("*.ts", "/src/a.ts", { from: "/src" })).toBe(true);
    expect(matchGlob("*.ts", "/a.ts", { from: "/src" })).toBe(false);
    expect(compileGlob("*.ts", { from: "/src/lib" }).pattern).toBe(
      "/src/lib/*.ts",
    );
  });

  test("`base` is the literal prefix every expansion shares", () => {
    expect(compileGlob("/src/lib/**/*.ts").base).toBe("/src/lib");
    expect(compileGlob("/src/{a,b}/*.ts").base).toBe("/src");
    expect(compileGlob("/README.md").base).toBe("/README.md");
    expect(compileGlob("/*/x").base).toBe("/");
  });
});

describe("deliberately NOT supported — the documented behaviour of each", () => {
  test("backslash escapes: a backslash is an ordinary path character", () => {
    // `\*` is NOT an escaped asterisk. It is a literal backslash followed by a
    // wildcard, because a path may legitimately contain a backslash and there is
    // no shell here to have stripped it.
    expect(matchGlob("/src/\\*.ts", "/src/\\anything.ts")).toBe(true);
    expect(matchGlob("/src/\\*.ts", "/src/x.ts")).toBe(false);
    // Use a character class instead, which is the supported escape hatch.
    expect(matchGlob("/src/[*].ts", "/src/*.ts")).toBe(true);
  });

  test("! negation of a pattern: a leading ! is a literal character", () => {
    expect(matchGlob("/src/!a.ts", "/src/!a.ts")).toBe(true);
    expect(matchGlob("/src/!a.ts", "/src/b.ts")).toBe(false);
    expect(matchGlob("!a.ts", "/!a.ts")).toBe(true);
  });

  test("extglob: !(…) +(…) @(…) *(…) ?(…) are not groups", () => {
    // `(`, `)` and `|` are ordinary characters; the leading `?`/`*` keeps its
    // ordinary meaning and the rest is literal text.
    expect(matchGlob("/src/!(a|b).ts", "/src/!(a|b).ts")).toBe(true);
    expect(matchGlob("/src/!(a|b).ts", "/src/c.ts")).toBe(false);
    expect(matchGlob("/src/?(a).ts", "/src/x(a).ts")).toBe(true);
    expect(matchGlob("/src/?(a).ts", "/src/a.ts")).toBe(false);
    expect(matchGlob("/src/+(a).ts", "/src/+(a).ts")).toBe(true);
  });

  test("POSIX bracket expressions: [[:alpha:]] is an ordinary class", () => {
    // It parses as the class [ : a l p h followed by a literal ], because the
    // class ends at the first `]`. So it matches a two-character name.
    expect(matchGlob("/[[:alpha:]]", "/a]")).toBe(true);
    expect(matchGlob("/[[:alpha:]]", "/:]")).toBe(true);
    expect(matchGlob("/[[:alpha:]]", "/x]")).toBe(false);
    expect(matchGlob("/[[:alpha:]]", "/alpha")).toBe(false);
    expect(matchGlob("/[[:alpha:]]", "/x")).toBe(false);
  });

  test("{1..5} sequence expressions: literal text", () => {
    // A brace group with no top-level comma is not a group at all, exactly as in
    // bash. Numeric and alphabetic ranges therefore match themselves.
    expect(matchGlob("/f{1..5}.txt", "/f{1..5}.txt")).toBe(true);
    expect(matchGlob("/f{1..5}.txt", "/f3.txt")).toBe(false);
    expect(matchGlob("/{a}.txt", "/{a}.txt")).toBe(true);
    expect(matchGlob("/{a}.txt", "/a.txt")).toBe(false);
    expect(expandBraces("/f{1..5}.txt")).toEqual(["/f{1..5}.txt"]);
  });

  test("an unmatched { or [ is a literal character, not an error", () => {
    expect(matchGlob("/{a.txt", "/{a.txt")).toBe(true);
    expect(matchGlob("/src/[abc.ts", "/src/[abc.ts")).toBe(true);
    expect(matchGlob("/src/[abc.ts", "/src/a.ts")).toBe(false);
    // A real group later in the same pattern still expands.
    expect(expandBraces("/{a/{b,c}")).toEqual(["/{a/b", "/{a/c"]);
  });

  test("a brace character inside a class, in a pattern that also has a group", () => {
    // KNOWN INTERACTION. Brace expansion runs before classes are parsed, so a
    // `{`, `}` or `,` inside a class is still seen as brace syntax. Alone, the
    // escape hatch works — there is no group to find:
    expect(compileGlob("/data/[{].bin").expansions).toEqual(["/data/[{].bin"]);
    expect(matchGlob("/data/[{].bin", "/data/{.bin")).toBe(true);
    // Combined with a real group, the scanner splits inside the class. This is
    // the observed behaviour, recorded so feat-013 finds it here rather than in
    // production; the alternative is two parsers that must agree, which is worse.
    expect(compileGlob("/data/{[{],[}]}.bin").expansions).toEqual([
      "/data/{[]]}.bin",
      "/data/{[[]}.bin",
    ]);
    expect(matchGlob("/data/{[{],[}]}.bin", "/data/{.bin")).toBe(false);
  });

  test("case-insensitive matching: matching is case-sensitive, always", () => {
    // `path` is a TEXT PRIMARY KEY under SQLite's BINARY collation, so a
    // case-folding matcher would disagree with `stat()` about which files exist.
    expect(matchGlob("/README*", "/readme.md")).toBe(false);
    expect(matchGlob("/README*", "/README.md")).toBe(true);
    expect(matchGlob("/src/[a-z].ts", "/src/M.ts")).toBe(false);
  });

  test("the dotfile rule: * matches a leading dot", () => {
    // bash and minimatch hide dotfiles from `*` by default. Deliberately not
    // copied: `/**` + `/*` silently omitting `.env` is precisely the
    // wrong-but-plausible answer this feature exists to avoid.
    expect(matchGlob("/*", "/.env")).toBe(true);
    expect(matchGlob("/**/*", "/.git/config")).toBe(true);
    expect(matchGlob("/src/*.ts", "/src/.hidden.ts")).toBe(true);
  });

  test("implicit recursion: a pattern is anchored, ** is opt-in", () => {
    // `*.ts` is root-level only. It is NOT shorthand for `**` + `/*.ts`.
    expect(matchGlob("*.ts", "/src/a.ts")).toBe(false);
    expect(matchGlob("/*.ts", "/src/a.ts")).toBe(false);
    expect(matchGlob(ANY_DEPTH_TS, "/src/a.ts")).toBe(true);
  });

  test("partial-segment **: only a whole segment crosses directories", () => {
    // `**.ts`, `a**b` and `***` are ordinary segments; their `*` runs collapse
    // to one `*`, which stays inside its segment.
    expect(matchGlob("/src/**.ts", "/src/a.ts")).toBe(true);
    expect(matchGlob("/src/**.ts", "/src/a/b.ts")).toBe(false);
    expect(matchGlob("/src/***", "/src/a")).toBe(true);
    expect(matchGlob("/src/***", "/src/a/b")).toBe(false);
    expect(matchGlob("/src/a**b", "/src/axxb")).toBe(true);
  });

  test("~ expansion: a tilde is an ordinary character", () => {
    expect(matchGlob("~/x", "/~/x")).toBe(true);
    expect(compileGlob("~/*").pattern).toBe("/~/*");
  });

  test(".. produced by a brace expansion is not re-resolved", () => {
    // Normalization runs once, before expansion, so an alternative that
    // introduces `..` keeps it as a literal segment name. No stored path can
    // contain one — normalizePath resolves them — so that alternative matches
    // nothing. It is inert, not dangerous: it cannot reach outside the table.
    expect(compileGlob("/a/{b,..}/c").expansions).toEqual(["/a/b/c", "/a/../c"]);
    expect(matchGlob("/a/{b,..}/c", "/a/b/c")).toBe(true);
    expect(matchGlob("/a/{b,..}/c", "/c")).toBe(false);
  });
});

describe("glob over the file table", () => {
  let fs: FileStore;

  const bytes = (length: number) => new Uint8Array(length).fill(0x41);

  beforeEach(async () => {
    fs = new FileStore(storage(), bucket(), "tenant-under-test");
    await fs.write("/README.md", bytes(16));
    await fs.write("/src/index.ts", bytes(16));
    await fs.write("/src/notes.md", bytes(16));
    await fs.write("/src/lib/util.ts", bytes(16));
    await fs.write("/src/lib/deep/nested.ts", bytes(16));
    await fs.write("/data/small.bin", bytes(1024));
    // Over the measured spillover threshold: this row is an R2 pointer.
    await fs.write("/data/big.bin", bytes(SPILLOVER_THRESHOLD + 1));
  });

  const paths = (pattern: string, options = {}) =>
    glob(fs, pattern, options).map((row) => row.path);

  test("** crosses directory boundaries over real rows", () => {
    expect(paths(ANY_DEPTH_TS)).toEqual([
      "/src/index.ts",
      "/src/lib/deep/nested.ts",
      "/src/lib/util.ts",
    ]);
    expect(paths("/src/**/*.ts")).toEqual([
      "/src/index.ts",
      "/src/lib/deep/nested.ts",
      "/src/lib/util.ts",
    ]);
    expect(paths("/src/*.ts")).toEqual(["/src/index.ts"]);
  });

  test("a non-matching pattern returns nothing", () => {
    expect(paths("/**/*.rs")).toEqual([]);
    expect(paths("/nope/**")).toEqual([]);
    expect(paths("/src/lib/[0-9]*.ts")).toEqual([]);
    expect(paths("/src/index.tsx")).toEqual([]);
  });

  test("results are ordered by path, and are whole rows not just names", () => {
    const rows = glob(fs, "/data/*.bin");
    expect(rows.map((row) => row.path)).toEqual([
      "/data/big.bin",
      "/data/small.bin",
    ]);
    expect(rows[0]!.size).toBe(SPILLOVER_THRESHOLD + 1);
    expect(rows[0]!.kind).toBe("file");
  });

  test("a spilled file matches exactly like an inline one", () => {
    // Glob never learns where a file's bytes are — feat-010 routes that inside
    // the store. The two rows here are stored differently and match identically.
    const rows = glob(fs, "/data/*.bin");
    expect(rows.map((row) => row.storage)).toEqual(["r2", "inline"]);
    expect(paths("/data/big*")).toEqual(["/data/big.bin"]);
  });

  test("directories are excluded by default and available on request", () => {
    expect(paths("/src/**")).toEqual([
      "/src/index.ts",
      "/src/lib/deep/nested.ts",
      "/src/lib/util.ts",
      "/src/notes.md",
    ]);
    expect(paths("/src/**", { kind: "dir" })).toEqual([
      "/src",
      "/src/lib",
      "/src/lib/deep",
    ]);
    expect(paths("/src/**", { kind: "any" })).toEqual([
      "/src",
      "/src/index.ts",
      "/src/lib",
      "/src/lib/deep",
      "/src/lib/deep/nested.ts",
      "/src/lib/util.ts",
      "/src/notes.md",
    ]);
    // A trailing ** includes the directory itself — visible here as `/src`.
    expect(paths("/src/**/*", { kind: "any" })).not.toContain("/src");
  });

  test("brace alternation and classes over real rows", () => {
    expect(paths("/**/*.{ts,md}")).toEqual([
      "/README.md",
      "/src/index.ts",
      "/src/lib/deep/nested.ts",
      "/src/lib/util.ts",
      "/src/notes.md",
    ]);
    expect(paths("/{src,data}/*.{ts,bin}")).toEqual([
      "/data/big.bin",
      "/data/small.bin",
      "/src/index.ts",
    ]);
    expect(paths("/src/lib/[a-u]*.ts")).toEqual(["/src/lib/util.ts"]);
  });

  test("a relative pattern is resolved against `from`", () => {
    expect(paths("*.ts", { from: "/src" })).toEqual(["/src/index.ts"]);
    expect(paths("**/*.ts", { from: "/src/lib" })).toEqual([
      "/src/lib/deep/nested.ts",
      "/src/lib/util.ts",
    ]);
    // Anchored, not recursive — the same rule as an absolute pattern.
    expect(paths("*.ts", { from: "/" })).toEqual([]);
  });

  test("the literal-base filter never hides a row the matcher would accept", () => {
    // `base` exists only to skip rows. Every pattern here is checked against the
    // unfiltered walk, so a wrong base would show up as a disagreement.
    const everyRow = fs.stats().filter((row) => row.kind === "file");
    for (const pattern of [
      ANY_DEPTH_TS,
      "/src/lib/**/*.ts",
      "/data/*.bin",
      "/{src,data}/**",
      "/README.md",
      "/*/*.md",
      "/**",
    ]) {
      const matcher = compileGlob(pattern);
      expect(paths(pattern)).toEqual(
        everyRow.filter((row) => matcher.test(row.path)).map((row) => row.path),
      );
    }
  });

  test("the root is never returned — it has no row", () => {
    expect(paths("/", { kind: "any" })).toEqual([]);
    expect(paths("/**", { kind: "any" })).not.toContain("/");
  });
});
