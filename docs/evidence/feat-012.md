# feat-012 — Custom grep

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

DONE — the grep is hand-written (no library), and the acceptance goes the strong way: a match is found INSIDE an R2-spilled file, at an exact byte offset past the spillover threshold. `bun run typecheck` clean; `bun test` 176 pass / 0 fail / 655 expect() calls across 9 files (was 122 / 0 / 439 across 8). Zero model tokens — nothing in feat-012 reaches the provider.

WHAT WAS BUILT. Two files. `src/fs/regex.ts` is a hand-written regular-expression engine: parse -> NFA program -> Thompson/Pike lockstep simulation. `src/fs/grep.ts` is the search over the file table. `src/fs/regex.ts` imports exactly one thing (FsError from ./paths); `src/fs/grep.ts` imports four (glob/GlobSource from ./glob, SPILLOVER_THRESHOLD from ./limits, FsError from ./paths, the engine from ./regex). Neither file contains a RegExp, a regex literal, or a .match()/.replace() call. `find node_modules -maxdepth 3 -type d \( -name minimatch -o -name picomatch -o -name micromatch -o -name fast-glob -o -name glob -o -name globby -o -name braces -o -name nanomatch -o -name re2 -o -name xregexp -o -name regexpu-core -o -name ripgrep -o -name vscode-ripgrep \)` -> no output. RegExp appears only in test/grep.test.ts, as an oracle.

FOLLOWS feat-011'S CONVENTION: nothing in grep.ts splits, joins, resolves or validates a path. Scoping calls feat-011's `glob()` itself — `include` is a glob pattern and `from` is glob's base directory — so a grep is scoped in exactly the syntax a glob is, refuses exactly what a glob refuses (include:"/../etc" throws FsError), and there is ONE path matcher in this repo, not a second that could disagree.

THE FOUR DECISIONS (full reasoning in docs/DECISIONS.md):

1. REGEX (with fixed:true for literal), and a catastrophic pattern is IMPOSSIBLE rather than caught. A timeout would be the usual answer and is the wrong one here: it converts a pathological pattern into a PARTIAL SEARCH RESULT, the exact failure this feature exists to prevent. So the bound is structural — the simulation advances every live thread in lockstep with at most one thread per program counter, worst case O(program x input) on every input. Backreferences (\1) and lookaround ((?=, (?<=) are REFUSED AT COMPILE TIME BY NAME, because they are what would break the bound; lazy quantifiers (a*?) are refused because a parallel simulation has no preference to express. Two design caps stop program-size blow-up: MAX_REPEAT=1000 per bound, MAX_PROGRAM_SIZE=4096 instructions, so a{500}{500} is refused rather than allocated. Consequence, written down because it is observable: matching is leftmost-LONGEST (POSIX), so /a|ab/ on "ab" returns "ab" here and "a" in RegExp.

2. CASE-SENSITIVE BY DEFAULT, CALLER-CONTROLLED (caseInsensitive). Deliberately different from glob, which has no such option: glob matches PATHS, which are TEXT PRIMARY KEY under BINARY collation, so a folding glob would disagree with stat() about which files exist; grep matches CONTENT, where there is no key and no identity question. Folding is simple and per code point — a code point whose case form is more than one code point is left alone, so E-acute matches e-acute and ss-ligature does NOT match SS. A length-changing fold would make the reported byte offsets wrong.

3. RESULT CAP 1000 MATCHING LINES, and the return type makes truncation unmissable. The result is a RECORD, never a bare array: {pattern, matches, complete, skipped, stoppedBy, candidates, filesSearched, filesMatched, bytesRead}. `complete` is exactly `skipped.length===0 && stoppedBy.length===0` and a test asserts that identity over five calls taking different paths. `stoppedBy` names the cap, the limit, WHICH FILE the search was inside when it stopped (or null if it stopped cleanly between files), and how many candidates were never opened. `skipped` names EVERY unsearched file individually with a reason — nothing elided. A cap reached exactly at the end of the last file is NOT a truncation and complete stays true. Three further caps report the same way: MAX_FILE_BYTES 8 MiB, MAX_TOTAL_BYTES 64 MiB, MAX_LINE_CHARS 512 — all written as multiples of feat-010's MEASURED threshold rather than invented byte counts, and all labelled design caps. Every cap is a CEILING THE CALLER MAY LOWER AND CANNOT RAISE (limit:1_000_000 yields MAX_MATCHES; maxFileBytes:MAX_SAFE_INTEGER still skips an over-size file), because feat-013 hands these options to a model.

4. R2-BACKED FILES ARE SEARCHED, BY DEFAULT. The alternative makes grep cheap and makes it a liar: an agent greps a tree, gets zero hits from the file that holds the answer because it happened to be 1.2 MiB, and concludes the string is not there. Correct-by-default-and-expensive is recoverable; cheap-and-wrong is not. Cost is bounded three ways, each self-reporting: per file, per call, and sequential reads in path order. AND THE HANDOFF'S STANDING RULE IS STILL HELD — grep NEVER branches on `storage`. Its controls are in BYTES, and that is exact rather than a dodge, because feat-010's routing rule IS a size rule; `maxFileBytes: SPILLOVER_THRESHOLD` is the spelling for "inline only", said in the one unit the filesystem already has. A GrepMatch carries no trace of where the bytes lived.

WHAT A MATCH RETURNS: a LINE, at most one match per line (leftmost-longest), in two coordinate systems on purpose — line/column (1-based, CODE POINTS, feat-011's `?` decision applied here) for a model to read, and lineByteOffset/matchByteOffset/matchByteLength for a tool to act on, because feat-013's editor needs a byte and not a rendering. NO CONTEXT LINES, deliberately: context multiplies the payload and makes the cap ambiguous, and the caller now has an exact byte offset to use with read_file. Lines split on LF only with one trailing CR stripped, so `$` means end-of-line in a CRLF file; a trailing LF does not invent an empty last line.

BINARY AND NON-UTF-8 CONTENT — it exists here (feat-004's payload cycles all 256 byte values on purpose). A file containing a NUL byte is BINARY: skipped with reason "binary", NEVER silently returned as "no matches". Labelled a heuristic, because it is one — UTF-16 text reads as binary, a NUL-free JPEG reads as text — and both outcomes are visible to the caller. Invalid UTF-8 WITHOUT a NUL is searched with U+FFFD, and on such a line matchByteOffset/matchByteLength are NULL, NOT APPROXIMATE: a replacement character's byte length has nothing to do with the bytes it replaced. lineByteOffset stays exact because LF cannot occur inside a multi-byte sequence. A UTF-8 BOM is content (decoders run ignoreBOM:true, which despite the name means "do not strip") — stripping it would put every offset on the first line three bytes out.

ACCEPTANCE (T2.4: unit tests, including a match inside an R2-spilled file):

  $ bun test test/grep.test.ts
  bun test v1.2.15 (df017990)
  ... 54 tests, full listing pasted in docs/DECISIONS.md ...
  (pass) linear time by construction — these tests finish, or the claim is false > (a+)+$ against a non-matching string: exponential in a backtracker [0.21ms]
  (pass) differential — 20 000 generated (pattern, subject) pairs vs RegExp > agree on whether there is a match, and on where it starts [119.05ms]
  (pass) R2-backed files ARE searched — feat-012's fourth decision > the file really is an R2 pointer — read out of the row, not asserted [0.14ms]
  (pass) R2-backed files ARE searched — feat-012's fourth decision > a match is found INSIDE the spilled file, at an exact byte offset [43.15ms]
  (pass) R2-backed files ARE searched — feat-012's fourth decision > the R2 GET happened — the cost of that decision, counted [40.90ms]
  (pass) R2-backed files ARE searched — feat-012's fourth decision > the caller can decline the cost — and is TOLD which files it declined [0.49ms]
  (pass) R2-backed files ARE searched — feat-012's fourth decision > a dangling R2 pointer is reported, not thrown and not silently empty [0.34ms]
  (pass) binary and non-UTF-8 content, which this filesystem really holds > a file containing NUL is skipped as binary — and the caller is told [0.49ms]
  (pass) a capped result is never mistakable for a complete one > `complete` is exactly `no skips and no caps`, on every path through [0.39ms]

   54 pass
   0 fail
   216 expect() calls
  Ran 54 tests across 1 files. [369.00ms]

THE HEADLINE CHECK, BY HAND. /data/spilled.log is 1 049 658 bytes — 16 385 lines of 64 bytes (1 048 640, already past the 1 MiB threshold) plus a needle line and a tail. That it REALLY spilled is read OUT OF THE ROW, per feat-010's rule that the check must inspect rather than assert: storage=="r2", content==null, r2_key is a string, size > SPILLOVER_THRESHOLD. The match inside it is asserted whole, not as "found something":

  { path: "/data/spilled.log", line: 16386, column: 1, matchLength: 12,
    lineByteOffset: 1048640, matchByteOffset: 1048640, matchByteLength: 12,
    text: "needle-in-r2 here", textStart: 0, textTruncated: false, lossy: false }
  complete: true

A byte offset of 1 048 640 is past the spillover threshold by construction — that number cannot come from an inline row.

THE FETCH IS COUNTED, NOT TRUSTED. A grep that found nothing and a grep that never looked are indistinguishable from the match list alone, so the fake bucket records its get() calls:
  searched:              r2.gets == ["tenant/<id>/<sha256>"]   (1 fetch for 1 spilled file; the inline file cost none)
  maxFileBytes declined: r2.gets == []                          (no fetch, no bill)
                         skipped == [{path:"/data/spilled.log", size:1049658, reason:"file-too-large"}]
                         complete == false
That second case is the "if skipped, prove the caller is TOLD" arm of the criterion, satisfied as an OPTION rather than as the default.

DIFFERENTIAL TEST — what makes "hand-written" defensible rather than merely brave. 20 000 generated (pattern, subject) pairs from a fixed LCG, checked against the platform's RegExp as an ORACLE (a test dependency, never an implementation one): identical on whether a match exists and on where it starts, and our end never shorter than RegExp's (they legitimately differ, since RegExp is leftmost-first and this is leftmost-longest). ZERO MISMATCHES. Two wider ad-hoc runs of the same generator this session, not committed: 180 000 pairs over the base alphabet and 72 840 more with \d \w \s \b and mixed subjects — zero mismatches in both.

THREE BUGS THE TESTS CAUGHT, all fixed and all now pinned: (a) the simulation skipped its per-position bookkeeping when a position produced no live threads, so a pattern opening with an assertion (\b, ^) matched at position 0 and never again; (b) "is there more file left" was computed as `i < length` rather than `i + 1 < length`, marking a fully searched file as truncated when the cap landed on its last line; (c) a test's own byte budget was wrong about path ordering, not the code.

NOT ESTABLISHED: no measurement of any kind — the per-test milliseconds are Bun's test output on this laptop, not a benchmark, and (a+)+$ against 200 a's finishing inside a 0.21 ms test is evidence the exponential blow-up is ABSENT, not a throughput number. Never run inside a Durable Object (same caveat feat-011 carries — "passes under Bun" is not "ran on workerd"; the first deployed exercise is feat-013's). The R2 cost is BOUNDED, NOT MEASURED — no latency and no dollar figure for a GET on a spilled file; MAX_TOTAL_BYTES is a design cap chosen to be a bound, not a number that came from a bill, and feat-017 should record real spend before any eval sweep leans on search. No performance work: whole files are read into memory, every candidate row is walked, there is no index, no cheap literal pre-scan before the NFA, and no streaming. The model has never seen this syntax — whether the documented subset is the subset a model actually writes is feat-013's question.
