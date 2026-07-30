# feat-011 — Custom glob

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

DONE — hand-written glob over the file table, no library, both halves of the syntax documented. `bun run typecheck` clean; `bun test` 122 pass / 0 fail / 439 expect() calls across 8 files (was 72 / 0 / 256 across 7). test/glob.test.ts alone: 50 pass / 0 fail / 183 expect() calls.

NO LIBRARY, CHECKABLE. src/fs/glob.ts imports exactly two things: FsError/normalizePath from ./paths and subtreeBounds/FileStat from ./store. package.json has no matcher dependency, and
  $ find node_modules -maxdepth 3 -type d \( -name minimatch -o -name picomatch -o -name micromatch -o -name fast-glob -o -name glob -o -name globby -o -name braces -o -name nanomatch \)
  (no output)
— not present even transitively.

PATH SEMANTICS ARE feat-010's, NOT A SECOND SET. Both the pattern and the path under test go through normalizePath before anything else. Nothing in glob.ts splits, joins, resolves or validates a path itself, so a pattern obeys exactly the rules a path does: absolute, `.`/`..` resolved, escaping the root refused, control characters refused, 1024 UTF-8 bytes max. A relative pattern is joined to the `from` option (default `/`) and normalized — the same join. glob() skips rows outside the pattern's literal leading directory using feat-010's own subtreeBounds half-open range, and a test asserts for seven patterns that the filtered result equals the unfiltered walk.

SUPPORTED: `*` (within one segment; matches the empty run; matches a leading dot), `**` (zero or more whole segments, the only construct crossing `/`, only when the segment is exactly `**`), `?` (exactly one Unicode CODE POINT), `{a,b}` (nests; an alternative may contain `/`; empty alternative allowed), character classes `[abc]` `[a-z]` `[!abc]` `[^abc]`, with `]` first and `-` last literal per POSIX.

DELIBERATELY NOT SUPPORTED, each with a stated reason and a test pinning what happens instead: backslash escapes (`\` is an ordinary character — use `[*]`, which is the escape hatch); `!` pattern negation (a set operation, belongs in the caller / feat-013's schema); extglob `!(…)` `+(…)` `@(…)` `*(…)` `?(…)`; POSIX classes `[[:alpha:]]` (parses as an ordinary class ending at the first `]`); `{1..5}` sequences (a group with no top-level comma is literal text, as in bash); case-insensitive matching (`path` is a TEXT PRIMARY KEY under BINARY collation — a folding matcher would disagree with stat() about which files exist); the dotfile rule (NOT copied: `/**` + `/*` silently omitting `.env` is exactly the wrong-but-plausible answer this feature exists to avoid); implicit recursion (`*.ts` is root-level only; `**` is opt-in); partial-segment `**` (`**.ts`, `***` collapse to `*`); `~`/env expansion; multiple patterns or ignore lists per call. Full table with the reason per exclusion in docs/DECISIONS.md.

THREE CHOICES INSIDE THE SUPPORTED SET, written down because they are choices: a trailing `**` matches the directory itself (`/src/**` matches `/src`) — one rule that always holds beats two that mostly do; `?` counts code points, so `é` is one but `e`+U+0301 is two; directories are excluded from results by default (kind: "dir"|"any" asks for them). There is NO result cap, deliberately — a truncated glob is not a smaller answer, it is a wrong one; if feat-013 needs one it must REPORT the truncation.

Only three things throw FsError: a pattern normalizePath rejects, a brace expansion past MAX_BRACE_EXPANSIONS = 256 (a DESIGN cap, not a measurement — 2^8, labelled as such in the source), and a reversed class range `[z-a]`. Everything else has a defined behaviour rather than an exception.

ONE KNOWN INTERACTION, RECORDED NOT PAPERED OVER: brace expansion runs before classes are parsed, so a `{`/`}`/`,` inside a class still counts as brace syntax. Alone the escape hatch works (`/data/[{].bin` matches `/data/{.bin`); combined with a real group, `/data/{[{],[}]}.bin` expands to `/data/{[]]}.bin` and `/data/{[[]}.bin`. Pinned by a test. Fixing it would mean two parsers that must agree about the same characters.

ACCEPTANCE — T2.3 unit tests. `$ bun test test/glob.test.ts` (bun test v1.2.15), 50 pass / 0 fail / 183 expect() calls in 29 ms. The two the check names by hand:

  ** CROSSING DIRECTORY BOUNDARIES — five tests.
    (pass) ** — crossing directory boundaries > crosses any number of boundaries, including zero
    (pass) ** — crossing directory boundaries > crosses boundaries in the middle of a pattern too
    (pass) ** — crossing directory boundaries > more than one ** in a pattern, with backtracking between them
    (pass) ** — crossing directory boundaries > a trailing ** matches the directory itself as well as its subtree
    (pass) ** — crossing directory boundaries > a leading ** anchors nothing
    (pass) glob over the file table > ** crosses directory boundaries over real rows
  `/**` + `/*.ts` matches at depth 0, 1 and 4; a mid-pattern `**` matches /src/a/b/test/x.ts; two `**` backtrack against each other; `/**` + `/a/*.ts` matches /x/a/y/a/z.ts, which requires abandoning the first candidate for `a`. Over real rows it returns the three .ts files at three different depths and nothing else.

  A NON-MATCHING CASE RETURNING NOTHING —
    (pass) glob over the file table > a non-matching pattern returns nothing
  Against a store holding seven real files: `/**` + `/*.rs` -> [], `/nope/**` -> [], `/src/lib/[0-9]*.ts` -> [], `/src/index.tsx` -> [].

  EVERY SUPPORTED FEATURE EXERCISED — 4 tests for `*`, 5 for `**`, 2 for `?`, 6 for `{a,b}`, 6 for character classes, 5 for path semantics.
  EVERY UNSUPPORTED FEATURE EXERCISED — 13 tests under "deliberately NOT supported — the documented behaviour of each", one per row of the exclusion table, each asserting the documented behaviour rather than a crash.

The last block runs glob() against a REAL FileStore on a real bun:sqlite engine holding seven files, one of them SPILLOVER_THRESHOLD + 1 bytes and therefore stored as an R2 pointer. It matches identically to the inline file beside it and the returned row still reports storage: "r2" — glob never learns where a file's bytes are, which is the property feat-010 routed inside the store to guarantee.

Cost: zero model tokens. Nothing in feat-011 reaches the provider.

NOT ESTABLISHED: no measurement of any kind — nothing timed, no benchmark, and the only constants are a design cap (256) and feat-010's inherited limits; not run inside a Durable Object (pure TypeScript over strings, touches no binding, but "passes under Bun" is not "ran on workerd" — the first deployed exercise is feat-013's); no performance claim (O(pattern x subject) per level is an argument from the code, and glob() walks every row rather than pushing the pattern into SQL); and the model has never seen this matcher — whether the documented syntax is the syntax a model actually writes is feat-013's question.
