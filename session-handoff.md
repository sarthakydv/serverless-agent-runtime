# Session Handoff

## Current Objective

- **Goal:** A coding agent that runs entirely in a Cloudflare Durable Object —
  no VM, no container — with a SQLite+R2 filesystem and model-written JS in
  per-request isolates instead of bash.
- **Current status:** **M0, M1 and M2 are complete; M3 is one feature from
  finished.**
  The agent loop runs inside the DO (feat-005), the conversation persists in its
  SQLite and survives a restart (feat-006), tokens stream over a WebSocket into
  a bare HTML client against the deployed Worker (feat-007), and the stream
  survives both a dropped connection and a real eviction (feat-008). R2
  round-trips byte-identical locally and deployed (feat-004), the DO SQLite BLOB
  ceiling has been measured deployed (feat-009), and **the filesystem is built
  on that number** (feat-010): 1 KB inline, 5 MB an R2 pointer, both
  byte-identical, deployed. **feat-011 and feat-012 are done** — a hand-written
  glob and a hand-written grep over the file table, both with the supported
  *and* the deliberately-unsupported syntax written down in
  `docs/DECISIONS.md`. feat-013 built seven file tools over
  that filesystem and drove them end to end on the deployed Worker. **feat-014
  closed this session and code mode is real**: model-written JavaScript runs in
  a fresh V8 isolate per call through the Worker Loader, `console.log` and
  runtime errors come back as data the model acts on, and the agent solved an
  arithmetic-over-a-file task by writing code where the same model, without the
  tool, guessed and was 25 % wrong. **feat-015 closed this session**: the sandbox
  now has capabilities — `ctx.fs`, `ctx.http`, `ctx.log` as RPC stubs for objects
  that live inside the Durable Object with the tenant id bound at its
  construction — and ten scripted attacks against them were run on the deployed
  Worker, every one of which failed. **Next is feat-016 (execution limits)**, the
  last thing feat-017 is waiting on.
- **Branch / commit:** `main`. Working tree committed at end of session.
- **Deployed:** `https://serverless-agent-runtime.saarthak-yadav.workers.dev`,
  version `e1569f29-1d2c-4881-8c9c-cb75b2a14432`. Every route except `/health`
  needs `x-agent-secret: <AGENT_SHARED_SECRET>` (value in `.dev.vars`) — or, on
  the `/ws` upgrade only, the same secret as an offered subprotocol
  `agent-secret.<base64url(secret)>`, because a browser cannot set a header.
- ✅ **`AGENT_SHARED_SECRET` was rotated on 2026-07-30** (session 5). The
  previous value had been printed into a session transcript to be pasted into the
  browser client — the same class of slip as the session-2 z.ai key exposure, and
  handled the same way. New value: 64 hex chars, `wrangler secret put` plus
  `.dev.vars`; **no code change and no redeploy were needed**, because the gate
  reads the value at request time. The old value is dead and the new one works —
  verified against the deployed URL. **Nothing is outstanding.**
- **Do not paste a secret into a terminal to save a lookup.** Read it out of
  `.dev.vars` at the point of use, or let a script read it (both
  `scripts/ws-client.ts` and `scripts/raw-ws.ts` do, and neither accepts it as an
  argv value, because argv is visible to every process on the machine).

## Where things stand

| Feature | Status | One-line |
|---|---|---|
| feat-001 Worker + DO skeleton | **done** | counter survives a `wrangler dev` restart |
| feat-002 Worker Loader, local | **done** | fresh isolate per call, empty env |
| feat-003 Worker Loader, deployed **[GATE]** | **done** | gate cleared; `envKeys: []` confirmed on real infrastructure |
| feat-004 R2 reachability | **done** | byte-identical round-trip, local + deployed (digest `dc404a61…` ×4) |
| feat-005 Agent loop in the DO | **done** | streamed turn + tool round-trip, proved locally and deployed |
| feat-006 Transcript + event schema | **done** | history survives a `wrangler dev` restart; turn 2 carries context |
| feat-007 WebSocket streaming | **done** | 85 tokens rendered one at a time in a bare HTML client, deployed |
| feat-008 Hibernation + resume | **done** | resume byte-for-byte across a killed socket; eviction proved separately at ~10 s idle |
| feat-009 SQLite row ceiling `[MEASUREMENT]` | **done** | 2 199 994 B ok / 2 199 995 B `SQLITE_TOOBIG`; threshold **1 MiB** |
| feat-010 Filesystem with R2 spillover | **done** | 1 KB inline, 5 MB an R2 pointer, both byte-identical; deployed, 19/19 |
| feat-011 Custom glob | **done** | hand-written matcher, both halves of the syntax documented; 50 tests, `**` across boundaries + a non-match |
| feat-012 Custom grep | **done** | hand-written NFA engine, no backtracking; 54 tests, a match **inside** an R2-spilled file at byte 1 048 640 |
| feat-013 File tool surface | **done** | 8 tools = 7 file + `echo`, counted by the deployed Worker; acceptance 10/10 × 4 runs |
| feat-014 `run_js` through the Worker Loader | **done** | 9 tools now; code arm `6529.63/69/sensor-084` exact, guessing arms `4885.49/56` and `4918.44/58` |

## feat-014 — code mode, and the arm that makes it mean something

`run_js` takes model-written source and runs it in a **fresh V8 isolate per
call** through the Worker Loader. `src/code-mode.ts` holds the isolate harness
and the Durable-Object side; `src/tools/run-js.ts` holds the tool.
`POST /thread/:id/run` drives the same `runCode` with no model in the loop.

**Everything was measured deployed.** Version
`026b4729-8679-42f9-992e-64953dbf263f`. Full write-up in `docs/DECISIONS.md`.

### The tool count, re-read out of the route

```
before  version 9aae53e6…   total 8 = 7 file + 1 other (echo)
after   version 026b4729…   total 9 = 7 file + 2 other (run_js, echo)
```

It reads **9**. Nothing states that number in code or prose — `GET
/thread/:id/tools` describes the array the DO actually hands the model.

### The acceptance check, and why it has three arms

One task: write a fixed 120-row CSV of two-decimal readings, then report the sum
to 2dp, how many rows exceed 50, and the id of the largest. Ground truth is
recomputed from the content in the `write_file` arguments the DO executed, not
from the generator — which earned its keep when glm-4.7 prefixed the file with a
space (2035 bytes vs 2034) and the checker adapted instead of comparing a correct
answer against a file that was never written.

| arm | version | tools | `run_js` used | total | above 50 | max |
|---|---|---|---|---|---|---|
| no `run_js` at all | `9aae53e6` | 8 | — absent | **4885.49** ❌ | **56** ❌ | ✅ |
| present, forbidden by prompt | `026b4729` | 9 | no | **4918.44** ❌ | **58** ❌ | ✅ |
| present | `026b4729` | 9 | **yes, once** | **6529.63** ✅ | **69** ✅ | ✅ |
| truth | | | | 6529.63 | 69 | sensor-084 |

**The guessing arm was run before this feature was deployed**, against the
previous version, where the tool did not exist to be declined. The two guesses
are ~25 % under the truth, in the same direction, and **disagree with each
other** — which is what makes it guessing rather than a systematic error. Both
got the maximum right; that is the one question answerable by scanning.

The model reached for `run_js` **unprompted**. `SYSTEM_PROMPT` was deliberately
left untouched and says nothing about it — adding "use run_js for arithmetic"
would have made the check partly a test of the prompt.

### What 21 zero-token deployed probes established

`bun scripts/sandbox-probe.ts <host>`. There is no Worker Loader under
`bun test`, so this is the only place the isolate half can be checked, and a
fake would only prove things about the fake.

- `console.log`/`warn`/`error` cross the boundary, including a call at the
  model's module scope.
- A stack trace names **the model's own line**: `at default (user.js:3:15)`.
  That is the payoff for loading the model's source as its own module.
- A syntax error is `failedAt: "load"` with `callsInThisIsolate: 0`; a thrown
  error is `failedAt: "run"` with the logs printed before it still attached.
- `envKeys: []` and `callsInThisIsolate: 1` on all 21 probes and on every
  acceptance execution.
- Outbound `fetch` is refused by workerd itself — *"This worker is not permitted
  to access the internet via global functions like fetch()"* — because
  `globalOutbound: null`.

### Two corrections this feature had to make

1. **It runs JavaScript, not TypeScript.** The Worker Loader's module types are
   `js`/`cjs`/`text`/`data`/`json`/`py`/`wasm`; there is no `ts`. A type
   annotation is a load-time `SyntaxError: Unexpected token ':'`, measured. No
   type-stripping step was added — the docs moved instead.
2. **A returned `Map` was a silent wrong answer.** On the first deployed build,
   `new Map([['a',1]])` came back as `ok: true, result: {}`, because
   `JSON.stringify` does not throw on a Map. Found by probing, not by review.
   Fixed with three branches (throws / returns `undefined` / serializes to
   `"{}"` with a non-`Object` prototype). **Residual limit, recorded not fixed:**
   a `Map` nested inside a returned object still vanishes quietly.

### Two decisions worth not re-litigating

- **A sandbox error returns, it does not throw.** pi's contract says throw; a
  throw discards `details`, and `details` is where the captured logs live. Tool
  misuse (empty `code`) still throws. Failures are prefixed `SANDBOX ERROR:`.
- **`executionMode: "sequential"`.** Not required in feat-014 — the sandbox
  shares nothing — and taken anyway, because feat-015's `ctx.fs` makes it a
  correctness requirement and a flag that has to flip later gets forgotten.

## feat-013 — the tool surface, and the two things it measured

`src/tools/files.ts` (the seven tools) and `src/tools/index.ts` (the registry).
They close over one `FileStore`, the one the Durable Object constructed with its
own tenant id. **Deployed and exercised by a real model** — which also
discharges the caveat feat-011 and feat-012 both closed with: glob and grep had
never run on workerd, and now they have.

### The count, and why it is three numbers

`GET /thread/:id/tools` reports the array the DO would hand the model:
**8 total = 7 file tools + 1 other (`echo`)**. Not written down anywhere —
`describeTools()` describes the constructed array, and `docs/DECISIONS.md`
pastes the route's output. `echo` is feat-005's diagnostic and stays because
`/history` still reports `echoCalls`; removing earlier evidence to round a count
to eight is the exact failure this repo is written against. feat-014's `run_js`
makes it 9, and "**8 file-and-execution tools**" (echo excluded) is the shape
the resume bullet's phrasing was reaching for — not claimed until it exists.

### The two things not to unpick

1. **`executionMode: "sequential"` on all seven.** Measured, not precautionary:
   glm-4.7 emitted all seven tool calls in **one assistant message**, pi runs a
   batch under `Promise.all` unless a tool opts out, and the first deployed run
   was seven concurrent operations against one `FileStore` whose results came
   back in an unrelated order. One sequential tool in a batch makes the whole
   batch sequential. **Any new tool that touches the filesystem must declare it
   too** — including anything feat-014 or feat-015 adds — or it will interleave
   with these inside the same batch.
2. **`complete` reaches the model, and it is shouted.** Every result carries it;
   when it is false the text starts `INCOMPLETE RESULT:` and a sentence naming
   the reason, before the JSON. The grep wrapper forwards `skipped` and
   `stoppedBy` in full — feat-012's standing instruction. A deployed probe shows
   it works: handed a capped grep and asked whether it could know the total, the
   model answered *"No, because the grep result shows complete: false and
   stoppedBy indicates it stopped at the 5-match limit."*

### The surface feat-014 will sit next to

```
read_file(path, offset?, limit?)          offset/limit are LINES, and the line
                                          numbers are exactly grep's
write_file(path, content)                 reports storage: inline | r2
edit_file(path, oldText, newText, replaceAll?)
list_dir(path?, limit?)                   direct children only
glob(pattern, from?, kind?, limit?)       paths only; the cap lives here, not in
                                          feat-011, and it is reported
grep(pattern, include?, from?, fixed?, caseInsensitive?, limit?)
delete_path(path, recursive?)             a non-empty directory needs recursive
```

Parameters are `camelCase` (tool names are `snake_case`) so grep's arguments
pass straight into `GrepOptions` with no translation table. glm-4.7 wrote them
correctly across six deployed turns; that is a smoke test, not a contract
validation, and feat-018 is where a real answer comes from.

### Four things that will look surprising if you meet them cold

- **`complete: false` on a window the caller asked for.** `read_file` with an
  `offset` is not "the whole file", so `complete` is false and `truncatedBy` is
  `"range"`. It means what it says: this is not all of it.
- **The grep tool drops five per-match numeric fields** (`lineByteOffset`,
  `matchByteOffset`, `matchByteLength`, `matchLength`, `textStart`). Only at the
  tool layer, and only because nothing on this surface takes a byte offset —
  `edit_file` addresses text by content. `grep.ts` still returns them, and
  `run_js` will call that API directly.
- **`edit_file` refuses a file that is not valid UTF-8**, even though
  `read_file` will read it. Writing the decoded string back would replace
  undecodable bytes with U+FFFD — an edit to a line nobody asked about.
- **`done.text` is the last assistant message, not the turn.** A tool-using turn
  has ≥2 assistant messages and `done.text` is only the last one's text, so
  deltas accumulated across a turn equal it **only when no earlier assistant
  message emitted text** — 355 vs 323 chars in feat-013's exercise, the
  difference being exactly the 32-character preamble before the tool calls.
  feat-007's turn contained a tool call as well and *was* byte-identical at 815
  chars, because its first assistant message carried the tool call and no text.
  The trigger is a preamble, not a tool call, and feat-007's and feat-008's
  results stand as recorded. **Whoever records feat-021's demo needs to know
  this.**

### Acceptance, and how it avoids trusting the model

`bun scripts/tool-check.ts <deployed host>`. Ground truth is read out of the
`write_file` **arguments the Durable Object executed and persisted**, not out of
the model's answer, then compared against what grep found and what the model
said. Four runs on fresh threads, **10/10 checks each**, corroborated through
`/files` and `/events?since=0`. Suite after the feature: `bun test` **230 pass /
0 fail / 1 012 expect()** across 10 files (was 176 / 0 / 655), typecheck clean.
Cost: ~5 500 input / ~1 400 output / ~33 600 cache-read tokens over six turns.

## feat-012 — the grep, and the one thing not to weaken

`src/fs/regex.ts` (the engine) and `src/fs/grep.ts` (the search). Hand-written,
no library — `regex.ts` imports only `FsError`, `grep.ts` imports only `./glob`,
`./limits`, `./paths` and `./regex`, and neither contains a `RegExp` or a regex
literal. `RegExp` appears in `test/grep.test.ts` only, as an *oracle*. Nothing
was deployed and nothing was measured; like feat-011 what this produced is a
**documented contract**, and `docs/DECISIONS.md` carries all four decisions with
their reasoning.

### The one thing not to weaken

**`GrepResult` is a record, and `complete` is the field feat-013 must surface to
the model.** The whole feature is built around one failure mode: an agent that
searches a tree, is quietly handed a partial result, and concludes a string is
not there. So:

```ts
{ pattern, matches, complete, skipped, stoppedBy,
  candidates, filesSearched, filesMatched, bytesRead }
```

`complete` is exactly `skipped.length === 0 && stoppedBy.length === 0` (a test
asserts that identity across five different paths through the function).
`skipped` names **every** unsearched file individually with a reason —
`binary`, `file-too-large`, `byte-budget`, `unreadable`, `vanished`. `stoppedBy`
names the cap, the limit, which file the search was inside, and how many
candidates were never opened. **A tool wrapper that returns only `matches` throws
away the entire point of the feature.**

### The four decisions, in one line each

1. **Regex** (`fixed: true` for literal). A catastrophic pattern is *impossible*,
   not caught: NFA + lockstep Pike simulation, O(program × input) always.
   Backreferences and lookaround are **refused at compile time by name** because
   they are what would break the bound. A timeout was considered and rejected —
   it converts a bad pattern into a partial *result*, the exact failure above.
2. **Case-sensitive by default, `caseInsensitive` to opt out.** Deliberately
   unlike glob, which has no such option: glob matches paths, which are a
   primary key under BINARY collation; grep matches content, which is not.
3. **`MAX_MATCHES = 1000`**, plus `MAX_FILE_BYTES` (8 MiB), `MAX_TOTAL_BYTES`
   (64 MiB) and `MAX_LINE_CHARS` (512). All **design caps**, all written as
   multiples of feat-010's measured threshold, and all **ceilings a caller may
   lower and cannot raise** — because feat-013 hands them to a model.
4. **R2-backed files ARE searched.** Cheap-and-wrong is not recoverable;
   correct-and-expensive is. The cost is bounded in **bytes**, which is why grep
   still never branches on `storage`: feat-010's routing rule *is* a size rule,
   so `maxFileBytes: SPILLOVER_THRESHOLD` is the spelling for "inline only".

### The surface feat-013 will call

```
grep(source, pattern, {
  from, include,            // feat-011's glob, called as feat-011's glob
  fixed, caseInsensitive,
  limit, maxFileBytes, maxTotalBytes, maxLineChars,
}) → Promise<GrepResult>
```

`source` is anything with `stats()` and `read(path)`, so `FileStore` fits.
`include` is a **glob pattern** and its errors are glob's errors.

### Four behaviours that will look surprising if you meet them cold

- **Leftmost-LONGEST, not leftmost-first.** `/a|ab/` on `"ab"` returns `"ab"`
  here and `"a"` in `RegExp`. A consequence of not backtracking, not a bug.
- **A pattern that matches the empty string matches every line.** `x*` returns
  every line with `matchLength: 0`. Documented, not an error — the pattern says
  what it says, and `complete`/the cap are what protect the caller.
- **`matchByteOffset` is `null` on a line with invalid UTF-8.** Exact or absent,
  never approximate. `lineByteOffset` stays exact regardless.
- **A file with a NUL byte is skipped as `binary`, not searched.** It is a
  heuristic and is labelled one — UTF-16 text reads as binary, a NUL-free JPEG
  reads as text — but it is never *silent*.

Suite after this feature: `bun test` **176 pass / 0 fail / 655 expect()** across
9 files; `test/grep.test.ts` is 54 of them, including a 20 000-pair differential
test against `RegExp`. Zero model tokens.

## feat-011 — the glob, and the contract it just fixed

`src/fs/glob.ts`. Hand-written, no library — it imports only `./paths` and
`./store`, `package.json` has no matcher dependency, and no matcher package is
in `node_modules` even transitively. Nothing was deployed and nothing was
measured; what this feature produced is a **documented contract**, and
`docs/DECISIONS.md` carries both halves of it in two tables.

### The three things not to unpick

1. **The pattern goes through `normalizePath`, exactly as a path does.** Nothing
   in `glob.ts` splits, joins, resolves or validates a path itself. One set of
   path semantics in the repo, not two — a matcher that disagreed with `stat()`
   about which string names a file would return results that read as plausible
   and are wrong. A relative pattern is joined to the `from` option (default
   `/`) and normalized; the same join.
2. **The exclusion list is a design decision, not a TODO.** Backslash escapes,
   `!` negation, extglob, `[[:alpha:]]`, `{1..5}`, case-insensitivity, the
   dotfile rule, implicit recursion, partial-segment `**`, `~`. Each has a
   reason in `docs/DECISIONS.md` and a test asserting what happens instead. If
   feat-013 finds the model reaching for one of them, that is an argument for
   **changing the contract on purpose** — edit both the table and the test —
   not for quietly adding syntax.
3. **No result cap, deliberately.** A truncated glob is not a smaller answer, it
   is a wrong one. If feat-013 needs a cap it belongs at the tool layer where the
   truncation can be *reported* to the model.

### The surface feat-013 will call

```
glob(source, pattern, { from = "/", kind = "file" | "dir" | "any" }) → FileStat[]
compileGlob(pattern, { from }) → { pattern, expansions, base, test(path) }
matchGlob(pattern, path, { from }) → boolean
```

`source` is anything with `stats()`, so `FileStore` fits and a test double fits.
Directories are excluded by default (they are rows here too). Only three things
throw `FsError`: a pattern `normalizePath` rejects, a brace expansion past 256,
and a reversed class range `[z-a]`.

### Two behaviours that will look surprising if you meet them cold

- **`/src/**` matches `/src` itself.** `**` is zero-or-more segments everywhere,
  with no special case at the end. `/src/` + `**` + `/*` is the spelling for
  "under `/src`, excluding `/src`".
- **A `{`, `}` or `,` inside a character class is still seen by the brace
  scanner**, because expansion runs before classes are parsed. Alone the escape
  hatch works (`[{]` is a literal `{`); combined with a real group in the same
  pattern it splits inside the class. Pinned by a test. The fix would be two
  parsers that must agree about the same characters.

Suite after this feature: `bun test` **122 pass / 0 fail / 439 expect()** across
8 files; `test/glob.test.ts` is 50 of them. Zero model tokens.

## feat-010 — the filesystem, and what it does with feat-009's number

`src/fs/` is the `files` table inside the Durable Object, with content above the
threshold spilled to R2. **The threshold was not re-chosen**: `src/fs/limits.ts`
holds `SPILLOVER_THRESHOLD = 1 << 20` with feat-009's provenance in the doc
comment, and the acceptance check reports the constant it actually used
(`"threshold": 1048576`) so the two features can be read against each other.
Routing rule: `size <= SPILLOVER_THRESHOLD` → inline, else R2.

### The read/write API — keep it small, three features sit on it

```
write(path, bytes) → FileStat      read(path) → Uint8Array | null
stat(path)                          stats()      // every row, ordered by path
list(parent)                        remove(path) // recursive for directories
rawRow(path)                        // inspection only, not for feat-011/012/013
```

feat-011's glob filters `stats()`. feat-012's grep walks `stats()` and calls
`read()`. **Neither should learn whether a file is inline or in R2** — `read()`
hides that on purpose, and a search that branched on `storage` would put the
routing decision in two places. If glob or grep needs something this API does not
have, add it here rather than reaching past it into SQL.

**feat-012 held that line even though its cost decision looked like a reason to
break it.** Grep has to bound what it spends on R2, and the resolution is that
its bounds are in **bytes** rather than in `storage` — which is exact, not a
dodge, because the routing rule above *is* a size rule. `maxFileBytes:
SPILLOVER_THRESHOLD` is the spelling for "inline only". Keep that shape if a
later feature needs a similar control.

### What the acceptance actually showed, and how

`GET /thread/:id/fs` runs the check inside the DO (the table exists nowhere
else); `GET /thread/:id/files` reads the rows back through a **SELECT-only**
path. `scripts/fs-check.ts` drives both and rebuilds every payload locally,
hashing it with Bun's `crypto.subtle` — so the digests are checked against
numbers the Worker had no hand in producing.

- 1 KB → `storage='inline'`, `r2_key` NULL, `content` a 1024-byte blob whose
  SHA-256 equals the independently computed one.
- 5 MB → `storage='r2'`, `content` NULL, `r2_key =
  tenant/feat010/6fac87da…e1027ec`, and R2's own `head()` reports 5 242 880 B.
- 19/19 checks on three deployed runs (`feat010`, fresh `feat010-verify`,
  `feat010` again) and two local. All four digests identical everywhere.
- SQLite's own `typeof(content)` — read through wrangler's Local Explorer API,
  which is not this project's code — says `blob` on the inline rows and `null`
  on the spilled ones. That is the engine reporting which path each write took.

### The trap the dispatch named, and how it is handled

feat-009's 2 199 994 B is the largest **single BLOB on a 2-column row**, and the
real limit is a **2 200 000 B whole record** shared with every sibling column. A
`files` row also carries `path`, `parent`, `kind`, `size`, `mtime`, `storage`
and `r2_key`. So:

- paths are capped at **1024 UTF-8 bytes** — a budget limit, not a taste limit;
- `worstCaseInlineRecordBytes()` bounds the largest row this store can build at
  **1 050 684 B**, and `test/fs.test.ts` asserts that against 2 200 000;
- that exact worst row was then written for real, locally and deployed: 1 MiB of
  content under a 1024-byte path. It commits, at ≈**1 049 635 B** of serialised
  payload. Metadata costs ~1 059 B beyond the content on that row.

**Do not "simplify" the path cap away.** It is what turns the threshold from
probably-fine into arithmetic.

### Four design points not to unpick

1. **Content-addressed spillover** — `tenant/<id>/<sha256(content)>`. Two paths
   with identical bytes share one object, so an object is collected only when no
   surviving row references it. An unconditional delete on overwrite would break
   the other path; there is a test for exactly that.
2. **The R2 put precedes the row insert.** A failure between them leaves an
   orphan in the bucket, which is cheaper than a row pointing at nothing.
3. **The invariant is a CHECK constraint, not a comment.** `content IS NOT NULL`
   iff `storage='inline'`; `r2_key IS NOT NULL` iff `storage='r2'`; directories
   are `storage='none'`. Without it, "inspect the row" would rest on this code's
   own discipline. Two lying rows are rejected by the engine in the tests.
4. **Subtree deletes use a half-open key range, not `LIKE`/`GLOB`.** A path may
   legally contain `%`, `_`, `*` or `[`. Tested with a directory named `/a%_[`.

### What feat-010 does NOT establish

Nothing about glob or grep. No concurrency (writes are sequential; two writers
racing one path is untested). No timing claim (3.0–4.2 s deployed covers four
files and ~7 MB written and read back — not a benchmark). No multipart or ranged
R2 reads; a 5 MB `get` is a single `arrayBuffer()`, and a file large enough to
need streaming would need a different read path. No eviction interaction. The
deployed row inspection goes through our own SELECT — the engine-level
`typeof(content)` cross-check was taken locally. Feature spend: **zero model
tokens.**

## feat-009 — the DO SQLite BLOB ceiling (the number feat-010 consumes)

**Measured against the DEPLOYED Worker, not local.** A temporary gated route
wrote a one-row BLOB of increasing size into the DO's own SQLite; a coarse sweep
then a binary search pinned the boundary to a single byte. Reproduced on a
second fresh DO, and re-confirmed 3× directly.

- **Largest SUCCESS: 2 199 994 bytes** (read back byte-identical).
- **Smallest FAILURE: 2 199 995 bytes** (= largest success + 1).
- **Verbatim error:** `Error: string or blob too big: SQLITE_TOOBIG` —
  SQLite's own length error (the compiled `SQLITE_MAX_LENGTH`; Cloudflare's DO
  build sets it far below the upstream 10⁹ default).
- **CORRECTED — the cap is the whole row record, not one value.** A later
  verification pass re-ran the probe with a variable extra column: the limit is
  **a total serialised row record of 2 200 000 bytes** (rejected at 2 200 001),
  and `2 199 994 = 2 200 000 − 6`, the 6 being the record header of an
  `(INTEGER PRIMARY KEY, BLOB)` row. Eleven boundary observations fit that rule
  with no exceptions, including the two deployed ones above. **Consequence for
  feat-010:** `path`/`size`/`mtime` share the same 2 200 000 budget, so inline
  `content` caps slightly *below* 2 199 994 — immaterial at a 1 MiB threshold,
  but the probe's number is an over-estimate, not "exactly the limit the inline
  path hits" as originally written. Local `wrangler dev` enforces the same
  constant as deployed. Full working in `docs/DECISIONS.md` (last entry).
- **Why 2 199 994 — now established** (it was originally recorded as an
  unexplained non-round constant): it is the round decimal 2 200 000 minus the
  6-byte record header. Still not claimed stable across accounts/colos/time;
  quote it as "measured at 2 199 994 B on this deployment, 2026-07-30".

**Spillover threshold = 1 MiB (1 048 576 bytes).** Rule: the largest power of
 two not exceeding half the measured largest-accepted size (½·2 199 994 ≈
1 099 997 → floored to 2²⁰). That leaves **1 151 419 B (≈1.10 MiB, ≈52 %)** of
headroom below the hard failure (marginally less once sibling columns are
counted — see the correction above); the threshold sits at ~47.7 % of the largest
accepted size. Why half: the ceiling is a compiled platform constant of unknown
stability whose budget is *shared with every sibling column in the row*, so
operating at >50 % of it couples the filesystem to a number that cannot be
vouched for. (2 MiB, the
intuitive alternative, would leave only ~102 KB / ~4.6 % and break if
Cloudflare lowered the limit by 5 %.) feat-010 encodes this as
`SPILLOVER_THRESHOLD = 1 << 20`, routing `content` inline when
`size <= SPILLOVER_THRESHOLD`, else to R2.

The probe route is **reverted** (mirrors the SSE-probe precedent 36cf911 /
1ad3e08); the number, the verbatim error and the margin all live in
`docs/DECISIONS.md`, and the full raw sweep is in `feature_list.json`'s
feat-009 evidence. The measurement spent **zero model tokens** (it never
reached the provider).

## feat-008 — what was built, and the two claims kept apart

`{type:"resume", lastSeq}` is a real frame now (feat-007 rejected it by name),
the DO replays `WHERE seq > lastSeq` and then goes live, and **the Durable
Object provably hibernates.** Those last two are different claims and the
feature reports them as two.

### The distinction the whole feature turns on — do not lose it

**Closing a tab is not the same event as the DO being evicted.** While a turn is
streaming it is an awaited promise inside `webSocketMessage`, and that promise
pins the instance in memory for the turn's whole duration. A client that
disconnects mid-stream and reconnects is reconnecting to an object that never
went anywhere. Demonstrating that and calling it "surviving hibernation" would
be false, and it is the single most likely way this feature could have produced
a false claim by accident.

So every socket frame now carries `instance`, and the evidence comes out of the
runtime rather than out of an assertion:

| field | source | what it proves |
|---|---|---|
| `id` | `crypto.randomUUID()`, in instance memory only | unchanged ⇒ **nothing was evicted** |
| `boots` | a `meta` row incremented **only in the constructor** | rises ⇒ the class was instantiated again |
| `ageMs` | `Date.now() - constructedAt` | small on an old thread ⇒ the object is new |
| `sockets` | `ctx.getWebSockets().length` | ≥1 on a new instance ⇒ the *connection* outlived the *instance* |

`boots` is durable so a successor can report it; `id` is not, so a successor
cannot fake it. **Reading any of it over HTTP is self-defeating** — the request
constructs the object it is asking about. Every eviction number came from a
frame on a socket that was already open.

### ✅ Arm A — the spec's acceptance check (this is the demo shot)

Socket killed mid-stream after 20 deltas **with no WebSocket close frame**, 3 s
with nobody attached, then `{"type":"resume","lastSeq":23}` on a new connection:

```
  A instance   id=1311a7e6-… boots=1 ageMs=303   sockets=1
  >>> KILLING THE SOCKET after 20 deltas, at seq 23. No close frame.
  B attached   lastEventSeq=92     <- the turn advanced 69 events with NO client
  B instance   id=1311a7e6-… boots=1 ageMs=47625 sockets=1
  B resumed    from=23 replaying=71 turnInFlight=true

  delivered seqs     798 total, strictly increasing: true
  DUPLICATED seqs    none
  MISSING seqs       none (expected 1..798)
  client reassembled 7884 chars (A 135 + B 7749)
  BYTE-FOR-BYTE      client === stored messages row: true
  server-side        798 rows since seq 0, gapless: true
```

The reassembly is a **naive concatenation in arrival order**, deliberately not
deduplicated by `seq` — deduplicating in the checker would hide the exact defect
the check exists to find.

**And this arm evicted nothing.** Same `instance.id` on both connections,
`boots` still 1. It demonstrates **resume across a dropped connection** and
makes **no hibernation claim**; the harness prints that conclusion itself.

### ✅ Arm B — eviction, on a socket that never reconnects

```
  C instance  id=24dd046a-… boots=2 ageMs=193 sockets=1
  10s idle -> id=0d2834a3-… boots=3 ageMs=0   sockets=1   WOKEN
  turn on the woken instance, SAME SOCKET:
    "The exact text echoed earlier in this thread was hibernation-anchor-20260730162929."
    echoCalls 1
```

The strong form: **the same TCP connection**, open before the eviction and still
open after it. A new object received a frame on a socket its predecessor
accepted. The turn afterwards shows the wake is *usable* — the woken instance
had nothing in memory and recovered an anchor that exists only in rows written
before it existed.

### ✅ Arm C — evict first, then resume

A **0 ms old** instance (`boots` 5) replayed **812 events it never produced**,
byte-identical to the stored transcript. Its memory was new, so every byte came
out of the `events` table. This is what makes "the stream is the table, not the
connection" demonstrated rather than described.

### 📏 Measured: ~10 s to eviction

`bun scripts/eviction-probe.ts` — one socket, silent between probes, **zero
model tokens**:

```
  idle(s)  evicted        idle(s)  evicted
        1      0/3              6      0/3
        2      0/3              7      0/3
        5      0/3              8      0/3
       10      3/3              9      0/3
       20      3/3
```

Boundary **between 9 s and 10 s**, sharp: 0/12 at ≤9 s, 6/6 at ≥10 s. `boots`
rose exactly once per wake (1→7); `ageMs` climbed while resident (up to 91 658
ms on a 9 s cadence, so it is the *gap* being measured, not total age) and read
0 on every wake; `sockets` read 1 throughout. **Not a platform guarantee** —
one account, one Worker, one client location, no load.

### Three design points not to unpick

1. **`serializeAttachment` holds one bit, `live`, and it closes a real hole.** A
   socket is in `ctx.getWebSockets()` from the instant the upgrade completes, so
   without it a client reconnecting mid-turn would receive *live* events before
   the ones it *missed* and render them out of order and then again on replay.
   Sockets are attached-but-not-live until their replay finishes. It is in the
   attachment rather than a `Map` because the DO can be evicted between the
   upgrade and the resume frame.
2. **`handleResume` is synchronous, and that is the correctness argument.** No
   `await` between reading `eventsSince(lastSeq)` and marking the socket live,
   so no broadcast can interleave — nothing sent twice because the socket went
   live during its own replay, nothing dropped in the seam.
3. **A cursor ahead of the log is refused, not clamped.** Clamping would look to
   the client like a successful resume onto a stream it is not synchronised
   with. `"3"` and `7.5` both satisfy SQLite's `WHERE seq > ?` and would replay
   something almost right, which is worse than replaying nothing.

`turnInFlight` stayed in instance memory as feat-007 intended. After a wake it
reads `false`, which is the truth, and it now rides on the `resumed` frame so a
client whose transcript ends without a `done` is *told* the turn was cut off
rather than waiting for tokens that will never come.

### 🎥 The recording is NOT done

`public/client.html` is ready for it — the cursor **and** the rendered text
persist in `localStorage` per thread, so closing the tab mid-stream and
reopening restores the pane and replays only what was missed. **The secret is
deliberately not persisted** (long-lived, already rotated once for being written
somewhere readable), so reopening means pasting it again. Recording is
human-only work and feat-021 owns it.

### What feat-008 does NOT establish

- **No mechanism for the 10 s threshold.** Measured, not explained.
- **A turn interrupted by an eviction is lost, not resumed.** The provider
  stream dies with the object; the client is told and nothing restarts it.
  Re-running a turn that already spent tokens and wrote rows is a different
  feature and was not built.
- **One socket per test, one thread, no load.** Fan-out under hibernation is
  untested.
- **Replay is unbounded** below `eventsSince`'s 10 000-row limit. A client
  resuming from 0 on a long thread gets the whole thread; no pagination, and the
  cost of a large replay is unmeasured.

## feat-003: the gate is cleared

Workers Paid was purchased. The deploy that was rejected with
`[code: 10195] In order to use Dynamic Workers, you must switch to a paid plan`
— confirmed twice, on two accounts, with a control deploy isolating the
`worker_loaders` binding as the sole cause — now succeeds. **No code changed and
no substitute was ever made**; `eval()`/`new Function()` would have turned the
deploy green while falsifying the project's central claim.

The T0.3 acceptance check was **re-run rather than taken on trust** from the
session that deployed:

(These five calls predate the shared-secret gate, so they carry no header. The
route is gated now — add `-H "x-agent-secret: …"` to reproduce, which was done
after the redeploy and returned the same thing.)

```
$ curl -s -X POST …/thread/feat003/spike     (3 consecutive)
{"thread":"feat003","isolate":{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[],…},"elapsedMs":7}
{… "elapsedMs":6}
{… "elapsedMs":7}
$ … /thread/feat003-verify/spike    (fresh thread, cold DO)  -> elapsedMs 44, then 8
$ … /thread/feat003-verify2/spike   (second fresh thread)    -> elapsedMs 54
```

**The part that matters beyond the gate:** `envKeys: []` and
`callsInThisIsolate: 1` now hold **on real Cloudflare infrastructure**, not only
under local `workerd`. feat-002 established both against local emulation, where
they could have been artifacts. "No credentials in the sandbox" and "a fresh
isolate per call" now rest on production behaviour.

**Not a resume number:** the 6–8 ms warm / 44–54 ms cold isolate round-trips.
n is tiny, the client is a laptop on unmeasured network, and DO wake-up is not
separated from isolate creation. T4.3 (feat-019) owns isolate cold start.

**Unreproduced transient:** the first `/health` after the first deploy returned
Cloudflare error `1042`; every request since has returned 200 (three checked
explicitly). Logged with **no established cause** — do not repeat a guess as a
finding. Chase it if it reappears.

## Verification Evidence

| Check | Command | Result |
|---|---|---|
| Typecheck | `bun run typecheck` | clean (tsc 7.0.2) |
| Unit tests | `bun test` | 14 pass / 0 fail |
| DO persistence | 3× `/thread/demo/bump`, kill `wrangler dev`, restart, `/count` | `3` before, `3` after, `4` on next bump |
| Thread isolation | `/thread/other/count` | `0` — distinct DO instance |
| Worker Loader, local | 3× `/thread/demo/spike` | `{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[]}` each time |
| Worker Loader, deployed | 5× `/thread/*/spike` on the deployed URL | `{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[]}` each time |
| Isolate round-trip, deployed | same calls, `elapsedMs` measured in the DO | 6–8 ms warm, 44/54 ms cold |
| Agent turn, **deployed** | `POST /thread/cleanup-check/chat` with the secret | `echoCallsInThisThread: 1` from the deployed DO's SQLite |
| SSE granularity, deployed vs local | temporary probe, 4 deployed + 2 local runs | deployed 201 B / ~125 ms; local 15.5 KB / ~10 s |
| Auth gate closed | 20× each on `/chat`, `/spike`, `/bump`, `/count`, no header | `401` every time; `/health` `200` |
| Probe route removed | 20× `POST /probe/sse/worker` **with** the secret | `404` every time |
| Agent turn + tool call | `POST /thread/feat005/chat` | streamed NDJSON, `echo` round-tripped, `echoCallsInThisThread: 1` |
| Tool ran in the DO | second turn, same thread | `2` — the counter is a DO SQLite row |
| Thread isolation, agent | first turn, other thread | `1` — separate DO |
| Model selection | `{"model":"glm-4.5-air"}` | `{"type":"start","model":"glm-4.5-air",…}`; unknown ids 400 |
| Transcript survives a restart | turn, `pkill wrangler dev`, restart, `/history` | `messages:4 events:17` before, identical after |
| Next turn carries context | turn 2 on the restarted process | recovered `transcript-anchor-8812` and `1` from stored rows |
| Negative control | identical prompt, fresh thread | *"This is our first interaction."* |
| One transaction per write | `ts` of paired rows read back out of the tables | `start`+user equal; `tool_result`+toolResult equal |
| Transaction rolls back | `bun:sqlite`-backed unit test, event fails to serialize | neither the message row nor the event lands |
| **Resume, deployed** | socket killed mid-stream at seq 23 (no close frame), reconnect, `{"type":"resume","lastSeq":23}` | 798 events, **0 duplicated, 0 missing**, client text byte-identical to the `messages` row |
| **That arm evicted nothing** | `instance.id` on both connections | `1311a7e6-…` both times, `boots` still 1 — reported as resume, not hibernation |
| **Eviction, deployed** | 10 s idle on a socket that never reconnects | id changed, `boots` 2→3, `ageMs` 0, `sockets` 1 |
| **The wake is usable** | turn on the woken instance, same socket | recovered `hibernation-anchor-20260730162929` and `echoCalls: 1` from pre-eviction rows |
| **Replay after eviction** | fresh socket after 25 s quiet, `resume` from 0 | 0 ms old instance replayed 812 events byte-identical to the transcript |
| **Eviction threshold** | `scripts/eviction-probe.ts`, 1/2/5/6/7/8/9/10/20 s | 0/12 at ≤9 s, 6/6 at ≥10 s |
| Resume frame refusals, deployed | bad cursors and an unknown type | `lastSeq` ahead of the log, negative, `"3"`, absent, and `"replay"` all rejected |

## feat-007 — what was built

`POST /thread/:id/chat` is **removed**. `WebSocket /thread/:id/ws` is the only
turn transport. The `WireEvent` vocabulary, the single `commit()` write path and
the persist-before-emit rule crossed over **unchanged** — the swap touched the
transport only, which is what `src/wire.ts` was written for back in feat-005.

- `src/socket.ts` — `parseClientMessage`, pure and unit-tested. Client frames are
  `{type:"prompt", prompt, model?}`. Binary frames are refused rather than
  decoded; the protocol is UTF-8 JSON both ways.
- `src/wire.ts` — `SocketEvent` is a **separate union** from `WireEvent`:
  `attached` (once per connection, reporting `lastEventSeq`) and `rejected`.
  **They carry no `seq` and are never stored.** `seq` belongs only to rows in the
  `events` table; anything else carrying one would be a second numbering that
  feat-008's resuming client could not distinguish from the cursor.
- `src/agent-thread.ts` — `fetch` now only accepts the upgrade; `runTurn` is the
  old turn body with `broadcast()` in place of the stream writer.
- `public/client.html` — the bare client. One file, no build, no framework, no
  dependency. Open it from the filesystem; `file://` works because a WebSocket
  upgrade is not subject to the same-origin policy (`Origin: null`).
- `scripts/ws-client.ts` and `scripts/raw-ws.ts` — headless clients. See the
  Bun warning below for why there are two.

### The auth collision, and how it was resolved

Commit `e8b840c` gated every route except `/health` behind `x-agent-secret`. A
browser `WebSocket` takes `(url, protocols)` and nothing else — there is no
`headers` option — so page JavaScript **cannot** send that header, and this
feature's acceptance check is a bare HTML client.

**The secret rides as a second offered subprotocol,**
`agent-secret.<base64url(secret)>`, next to the plain label `agent-stream`.

- Rejected `?secret=`: URLs land in Cloudflare request logs, browser history and
  referrers, and this secret has no expiry.
- Rejected a short-lived ticket: the page still needs the shared secret in
  browser memory to mint one, so exposure is unchanged. That is the right answer
  when a *separate trusted backend* mints it. There isn't one, and auth is out of
  scope per AGENTS.md.
- `Sec-WebSocket-Protocol` is a real request header with the same exposure
  profile `x-agent-secret` already has: inside TLS, absent from URLs.

**The gate was not weakened and not dropped.** Same secret, same `checkAuth`,
same fail-closed behaviour, still enforced in the Worker before the DO is
reached. The subprotocol fallback is scoped to the `ws` action only. The server
selects and echoes only `agent-stream`, so the 101 never mirrors the credential.
base64url because subprotocol values must be RFC 7230 tokens — the gate must not
depend on how the deployed secret happens to be spelled.

**Known wart, stated not hidden:** the WebSocket API does not expose a failed
upgrade's HTTP status to page script, so a 401 from the gate is
indistinguishable in the client from an unreachable host. The client says
exactly that rather than guessing.

### Built for feat-008, and the two things NOT to unpick

1. **`ctx.acceptWebSocket`, not `server.accept()`.** The latter would force a
   `Set<WebSocket>` instance field — precisely the state that dies on eviction.
   Fan-out already comes from `ctx.getWebSockets()`. There is no in-memory socket
   registry, by design.
2. **`turnInFlight` is in instance memory on purpose.** A running turn is an
   awaited promise inside `webSocketMessage`, which pins the instance for its
   duration, so within the lifetime the flag describes it cannot be lost — and if
   the instance dies, losing it is *correct*. A lock persisted in SQLite would
   survive as a lock nothing ever releases. Read the comment before changing it.

**No hibernation claim is made.** Nothing was evicted and woken; there is no
`serializeAttachment`, no auto-response, and no resume protocol. A client that
reconnects mid-turn rejoins live and misses the gap. That is feat-008's job and
feat-007 deliberately did not pre-claim it.

### ✅ Acceptance — deployed, in a browser

```
done — 85 text deltas in 83 distinct arrival milliseconds, first delta +4186ms,
last +9825ms, span 5639ms.
rendered 815 chars; done.text is 815 chars; identical: true
usage: 823 tokens over 2 provider requests
```

Corroborated out of the DO's own tables, independently of what the page said:
89 event rows, seq `1→89` **gapless**, 85 `text` rows reassembling byte-identical
to `done.text`, 4 message rows.

**The number worth keeping:** the DO committed those 85 deltas at **82 distinct
millisecond timestamps**; the browser received them at **83 distinct arrival
milliseconds**. Two independently recorded clocks — one written into SQLite
before sending, one from `performance.now()` in the page — agreeing to within one
moment. That is what rules out the deltas having been produced or paced anywhere
but the model stream.

Gate, deployed: 20/20 `401` with no credential, 20/20 `401` with a wrong secret
in the subprotocol, 10/10 `404` on the removed `/chat` **with** the right secret,
5/5 `200` on `/health`.

Fan-out: two sockets on one thread, B never prompted and received the identical
37-event stream; B's mid-turn prompt was `rejected`, not queued.

**Feature spend:** 4 270 tokens over 6 turns / 12 provider requests, summed from
stored `done` events rather than estimated.

### ⚠️ Bun's WebSocket client cannot exercise the subprotocol path

Bun 1.2.15's `new WebSocket(url, protocols)` closes with **1002** against workerd
whenever it offers *any* subprotocol — with or without the secret, whether or not
the server selects one. It opens fine against a Bun server.

**Not assumed to be Bun's fault — located.** `scripts/raw-ws.ts` builds the
byte-identical browser handshake on a raw TCP socket with no WebSocket library
in the path, and gets a conforming 101 with `Sec-WebSocket-Protocol:
agent-stream` and a normal stream. So the server is correct and the client is
not. Use `scripts/ws-client.ts --auth header` for quick checks and
`scripts/raw-ws.ts` when the subprotocol path is what you need to exercise. The
mechanism inside Bun was **not** investigated and is not claimed.

## feat-006 — what was built

`src/transcript.ts`. The `messages` and `events` tables from
`docs/ARCHITECTURE.md`, in the DO's own SQLite, plus the single write path
everything goes through. `/chat` now loads its context from those rows instead of
starting empty, so a cold Durable Object reconstructs the conversation.

- **`messages.content` is the complete serialized `AgentMessage`**, not just its
  text — restoring context needs the tool-call ids (the provider rejects a tool
  result whose id has no matching call), the stop reasons, and the per-message
  `usage`. `events.payload` is the complete `WireEvent` the same way.
- **`seq` is the resume cursor, and it is the events primary key, not a payload
  field.** A replayed event and a live one carry the same number from the same
  source. Events are **persisted before they are emitted**, so a client is never
  shown a `seq` it could not resume from. `seq` now rides on every NDJSON line.
- **What is atomic, precisely.** Every write is one `Transcript.append` = one
  SQLite transaction, and a message row never splits from the events that
  complete it (`start`+user message; `tool_result`+tool-result message — both
  verified by equal `ts` read back out of the tables). **The deliberate
  exception:** text deltas commit as they arrive, ahead of the assistant message
  row, because feat-008's cursor needs token-granular durability. A crash between
  the last delta and `message_end` can therefore leave events whose message row
  never lands. `repairTranscript()` fixes that on read — drops empty assistant
  messages and trailing assistant messages with unanswered tool calls, keeps a
  trailing user message.
- **`usage` on the `done` event**, as the last handoff required. Summed over
  every provider request in the turn, with a `requests` count. **No `cost`
  field** — the coding plan publishes no rates and a zero would read as a
  measured zero. feat-017 gets counts, not dollars.
- **Two read-only routes**, so the persistence can be inspected rather than
  trusted: `GET /thread/:id/history` and `GET /thread/:id/events?since=<seq>`.
  Both gated like everything else.

**Feature spend:** 1 392 tokens on `glm-4.7` (644 + 411 + 337). The first `/chat`
turns whose spend could be accounted for at all — which is what `usage` was for.

**What feat-006 does NOT establish:** local `wrangler dev` only; nothing measured
deployed; hibernation untested (the DO was killed with the process, not evicted
while idle with a socket open — that is feat-008).

## feat-005 — what was built

`POST /thread/:id/chat` with `{"prompt": "...", "model": "glm-4.7"}` returns
newline-delimited JSON: `start`, `text`/`thinking` deltas, `tool_call`,
`tool_result`, `done`, `error`.

- `src/stream.ts` — the `StreamFn`. Wraps `pi-ai`'s `openai-completions`
  `streamSimple`. The key arrives per call as `options.apiKey`, resolved by the
  loop from `Agent.getApiKey`; pi's own key resolution (`process.env`, `~/.pi`)
  is never reached, because neither exists here. A missing key becomes a stream
  `error` event rather than a throw — the `StreamFn` contract forbids throwing.
- `src/model.ts` — hand-declared `Model` records for `glm-4.5-air`, `glm-4.7`,
  `glm-5.2`, copied from `~/.pi/agent/models-store.json`. Hand-declared because
  pi's catalog lives on disk and there is no disk in a DO. **`cost` is all
  zeroes** — the coding plan publishes no per-token rates, so no cost number can
  be read out of this file. feat-017 has to measure spend another way.
- `src/tools/echo.ts` — the `echo` `AgentTool` (typebox schema). It takes a
  `recordCall` callback; the DO passes one that increments an `echo_calls` row
  in its own SQLite and returns the new count. **That count is the proof.** The
  model cannot see or guess it, so its appearance in the final answer means the
  tool really executed inside the DO.
- `src/wire.ts` — the NDJSON event vocabulary, written to survive into feat-006
  (rows in the `events` table) and feat-007 (WebSocket frames).
- `src/agent-thread.ts` — the DO. `chat` is a `fetch` handler, not an RPC
  method, because the body has to still be streaming when the `Response`
  returns.

Built on the `Agent` class from `@earendil-works/pi-agent-core`, as required —
not `createAgentSession`.

## ✅ The finding that gated feat-007 and feat-008 — RESOLVED

**Answer: the ~16 KB SSE blocking is an artifact of local `wrangler dev` and does
NOT reproduce on a deployed Worker. feat-007 and feat-008 need no redesign.**

The feat-005 caveat was real: under local `wrangler dev`, every text delta in a
turn arrived in the same millisecond, because the provider's SSE body reached the
Worker in ~16 KB blocks. Four measurements had already cleared every layer above
the raw provider fetch. What could not be tested was whether it was *local dev*
or *reality* — feat-003's billing gate blocked deploying the stack. That is now
answered.

A temporary `POST /probe/sse/(worker|do)` route (added `36cf911`, reverted
`1ad3e08`) raw-`fetch`ed the completions endpoint and recorded every
`reader.read()` arrival offset and byte length, grouped on a 50 ms gap — the same
threshold the original measurement used. **The local numbers were re-taken with
the same probe build**, so this is a paired same-code comparison, not
deployed-now against local-last-week.

| Run | Site | Blocks | Median block | Median gap |
|---|---|---|---|---|
| local | Worker | **3** | **15 483 B** | 11 216 ms |
| local | Durable Object | **3** | **15 471 B** | 9 258 ms |
| deployed | Worker | **116** | **201 B** | 128 ms |
| deployed | Worker (repeat) | **105** | **202 B** | 115 ms |
| deployed | Durable Object | **157** | **201 B** | 126 ms |
| deployed | Durable Object (repeat) | **191** | **201 B** | 166 ms |

Blocks ≥ 8 KB: 2–3 per local run, **zero across all four deployed runs.**

End to end through the real agent loop, same prompt, `POST /thread/:id/chat`:

| | deployed | local |
|---|---|---|
| text deltas | 101 | 101 |
| **distinct arrival timestamps** | **76** | **12** |
| first → last delta | **5870 ms** | 668 ms |

Local put 100 of 101 deltas in a single 3 ms burst. Deployed spread them across
76 moments over 5.9 s. That is token granularity, which is exactly what feat-007
needs to render incrementally and what feat-008 needs partial content to resume
from.

**What this does NOT say:** it does not identify the mechanism inside local
`workerd` that coalesces the body — not measured, not claimed. n=4 deployed runs,
one client location, `glm-4.7` only. Nothing here promises the same granularity
under load or for other providers.

**⚠️ Carry this forward: verify streaming behaviour DEPLOYED, not locally.** Local
`wrangler dev` makes a correct incremental stream look batched. Building feat-007
against local dev will look like a bug that is not there.

**Still true, and still the rule:** no faked token streaming. Chunking a finished
string on a timer would make feat-008's demo a lie about where tokens come from.
It is now also unnecessary.

**Probe cost:** 7 593 tokens across the six recorded runs (186 prompt, 7 407
completion, of which 1 701 reasoning), plus one aborted deployed run and two
`/chat` turns whose usage was not captured. No dollar figure — the z.ai coding
plan publishes no per-token rates, which is the same reason `src/model.ts` carries
`cost: 0`.

**Action item this produced:** `src/wire.ts` drops pi's per-message `usage`, which
is why `/chat` spend could not be accounted for. **Add `usage` to the `done`
event during feat-006.** feat-017 has to account for 90 runs.

## The deployed Worker is gated — read this before deploying again

Taking the measurement required `wrangler secret put ZAI_API_KEY`, which on a
public `workers.dev` subdomain would have made `POST /thread/:id/chat` an
unauthenticated, token-spending endpoint. `/spike` is the same exposure in
Cloudflare billing: `LOADER.get(null, …)` creates a **billable** Dynamic Worker
per call.

`src/auth.ts` — one shared secret in an `x-agent-secret` header, checked before
any route runs. Everything except `/health` is gated. It **fails closed**: absent
or empty `AGENT_SHARED_SECRET` returns 503 and refuses the route rather than
falling through to allow. 401 = bad caller, 503 = misconfigured deployment.
Constant-time compare. This is **not** the start of an auth system — auth is out
of scope — but feat-008 needs a deployed gate anyway.

**The ordering is the part that protected anything, and it matters next time:**

1. `wrangler secret put AGENT_SHARED_SECRET` — while the old, ungated code was
   live, which had no key and so nothing to spend.
2. `wrangler deploy` the gate.
3. Confirm the gate is closed — **before** the key exists.
4. `wrangler secret put ZAI_API_KEY`.

No version ever existed with both a working key and no gate.

**⚠️ Deploys are not atomic.** For ~3 minutes after `wrangler deploy`,
unauthenticated `/spike` returned 200 on roughly 1 request in 6 while the rest
returned 401 — *even though `wrangler deployments list` reported the new version
at 100%*. It settled to 401 on 40/40 a few minutes later. Had the order been
"deploy gate, immediately add key", that window would have been a live open
endpoint. **Set secrets before deploying code that depends on them.**

Current deployed secrets: `AGENT_SHARED_SECRET`, `ZAI_API_KEY`. Both left in
place deliberately — feat-008 needs them. The probe route was removed and
returns 404 (verified 20/20, with the secret). **There is no open endpoint.**

## What is unblocked now

**Everything.** The account is paid, so no feature is gated on plan any more.

- **feat-007 → feat-008 is the rest of M1** — WebSocket streaming, then
  hibernation/resume. feat-008 is the demo shot. This is the recommended path
  and nothing blocks it.
- **feat-004 (R2) is now possible.** Its done-criteria needs a *deployed* R2
  round-trip, which is exactly what it could not have before. The "did the
  account need a card?" question it was meant to answer is already settled: a
  card is on file for Workers Paid.
- **feat-009 (SQLite ceiling) is now possible.** It was deliberately not taken
  locally because it is tagged `[MEASUREMENT]` and becomes a resume claim, and
  local SQLite limits are not guaranteed to match production. It can now be taken
  against a deployed DO, which is where it should have been taken.
- **M3 (code mode) is unblocked** but its *dependencies* are not — feat-014 needs
  feat-013 and the whole filesystem chain. Order is unchanged.

## Decisions Made

- **No substitute for the Worker Loader**, at any point, for any reason.
- **The transcript's atomicity exception is stated, not hidden.** Write-through
  deltas buy feat-008's cursor and cost a crash window; both are written down,
  and the window is repaired on read rather than assumed away.
- **No `cost` field on the wire.** The coding plan publishes no per-token rates,
  so `usage` carries token counts only.
- **No faked token streaming.** See the finding above — now also unnecessary,
  since deployed streams really do trickle.
- **Streaming gets verified deployed, not locally.** Measured, not assumed.
- **A deployed endpoint that spends money gets its gate before it gets its key**,
  and the gate fails closed.
- **$5/mo is the project's true infrastructure floor**, not $0. Full cost
  analysis in `docs/DECISIONS.md` against rates fetched 2026-07-30.
- **Dynamic Workers have their own billing dimension** — 1,000 unique per month
  included, then $0.002 each per day. For code mode, where every isolate is a
  one-off, that is effectively per-`run_js`-call pricing.
- **`LOADER.get(null, …)` stays.** A named cached isolate would collapse many
  billable unique Dynamic Workers into one — and would falsify "fresh isolate
  per call".
- **Resume and hibernation are two claims and get two names.** A mid-stream
  disconnect proves resume and nothing else, because the turn's awaited promise
  pins the instance. Any hibernation claim has to be backed by `instance.id`
  changing and `boots` rising, from a frame on a socket that was already open.
- **Instance identity is reported, never asserted.** `id` is in memory only so a
  successor cannot fake it; `boots` is durable so a successor can report it;
  neither is derived from the other.
- **The replay handler is synchronous on purpose**, because that is what makes
  "no duplicated and no missing" a property of the code rather than a
  coincidence of timing.
- **A resume cursor ahead of the log is refused, not clamped.**
- **The acceptance checker concatenates naively.** Deduplicating by `seq` in the
  checker would hide the defect the check exists to find.
- **The shared secret is never written to `localStorage`.** Reopening the tab
  means pasting it again; that is the correct trade for a long-lived secret.
- Local-first development; deploy for the demo and the final sweep only.
- No backdated commits; public repo, honest history.

## Blockers / Risks

- ~~**feat-003 — Workers Paid required.**~~ **Resolved.** Plan purchased, gate
  cleared, feat-003 `done`.
- ~~**Token streaming is block-granular under local dev.**~~ **Resolved, in our
  favour** — local-only artifact, does not reproduce deployed. The residual risk
  is now a *process* one: measuring streaming locally will mislead you.
- **Unverified, and now academic:** whether the M1 chain would deploy on the
  *free* plan. The account is paid. What *is* verified is that the agent loop and
  the `echo` tool round-trip work on the deployed Worker.
- **Deploys are not atomic** — ~3 minute window where the previous version still
  serves a share of traffic. Relevant to feat-008, which will deploy repeatedly.
- **A turn interrupted by a real eviction is lost, not resumed.** If the object
  dies mid-turn the provider stream dies with it. The client is told
  (`turnInFlight:false` with no `done`) and nothing restarts it. Re-running a
  turn that already spent tokens and wrote rows was not built and is not
  claimed.
- **Hibernation was tested with one socket on one thread, with no load.**
  Fan-out under eviction — several sockets on one thread, woken together — is
  untested. So is a replay large enough to matter (`eventsSince` caps at 10 000
  rows and there is no pagination).
- **The ~10 s eviction threshold is a measurement, not a platform guarantee.**
  One account, one Worker, one client location, idle thread. Do not quote it as
  a property of Durable Objects.
- **The real cost risk is not Cloudflare.** feat-019 is 15 tasks × 2 arms × 3
  model tiers = 90 runs per sweep against GLM. Unmeasured, and the coding plan
  publishes no rates — feat-017 must record actual spend before any sweep runs
  at scale.
- ~~pi's lower layers may assume an OS~~ — **resolved**, and now exercised
  end to end.

## Next Session Startup

1. Read `AGENTS.md`.
2. Read `feature_list.json` and `progress.md`.
3. Review this handoff.
4. Run `./init.sh`.
5. Nothing to check on billing — Workers Paid is in place and M0 is closed.
6. Nothing outstanding from feat-008 except the **demo recording**, which is
   human-only work and belongs to feat-021. Do not re-run the acceptance to
   "confirm" it; re-run it only if you change the resume path. Same for
   feat-010 (`bun scripts/fs-check.ts`), feat-013 (`bun scripts/tool-check.ts`)
   and feat-014 (`bun scripts/code-check.ts`, `bun scripts/sandbox-probe.ts`) —
   they are there for when you change the code under them, not as a ritual, and
   the acceptance runs spend model tokens. feat-015 adds two:
   **`bun scripts/isolation-probe.ts <host>`**, which costs no model tokens and
   exits non-zero if any attack succeeds — re-run it whenever you touch
   `src/sandbox.ts`, `src/sandbox-host.ts` or the `env` in `src/code-mode.ts` —
   and `bun scripts/ctx-fs-turn.ts <host>`, which does spend tokens and is only
   worth re-running when the `run_js` description changes.

## Recommended Next Step

**feat-016 (execution limits).** It is the only thing left in M3 and the last
thing feat-017 is waiting on.

There is still **no wall-clock timeout, no output size cap and no cap on captured
logs** on `run_js`, and **an infinite loop in model-written code has never been
tried.** feat-015 widened that gap rather than narrowing it: `ctx.fs.write` takes
a string of any length, so a sandbox that provably cannot read another tenant's
file can still spill unbounded bytes to R2, and `ctx.fs.read` can pull a large
file back through RPC into the Durable Object's memory. Both are stated as
feat-015's limits in `docs/DECISIONS.md` rather than papered over.

`WorkerStubEntrypointOptions.limits` (`cpuMs`, `subRequests`) and
`WorkerLoaderWorkerCode.limits` exist in `@cloudflare/workers-types`; whether they
behave as documented is a measurement, not a reading. Drive it through
`POST /thread/:id/run`, which runs the sandbox with no model in the loop, so an
infinite loop can be measured before it is ever put in front of one, and it costs
zero model tokens. `scripts/isolation-probe.ts` and `scripts/sandbox-probe.ts` are
both patterns for that.

**Free evidence feat-016 should collect while it is in there.** `ctx.log` writes
a **row in the DO's SQLite before the call returns**, where `console.log` only
survives if the isolate lives long enough to return a response. That distinction
is currently a design property with no consequence, because nothing kills an
isolate mid-run — feat-016 is the feature that makes it real. When a timeout kills
a run, `hostLog` should still carry the lines and the in-isolate `logs` should
not. Check it; the property was built on purpose and nothing has exercised it.

### Three things feat-015 hands you

1. **Do not answer a platform question from documentation.** The obvious design —
   `env: {fs, http, log}` — fails with `DataCloneError: Remote RPC references can
   only be serialized for RPC.` An `RpcTarget` cannot be structured-cloned into a
   dynamic Worker's `env`; only structured-clonable values and Service Bindings
   (including `ctx.exports` loopbacks) can. Three further questions were measured
   before the design was committed to, and all three could have killed it:
   re-entrancy into a Durable Object that is awaiting the isolate **works**;
   `RpcTarget`s built in the DO **survive two hops** and stay callable; and a
   `WorkerEntrypoint`'s `env`/`ctx` are **not RPC-reachable** (which is what keeps
   `ZAI_API_KEY` away from the sandbox on that path, and is workerd's property
   rather than ours).
2. **An un-awaited `ctx` call is silently discarded**, and a real model turn is
   what found it, not a test. glm-4.7 wrote `ctx.log.info(...)` with no `await`
   and the result came back with `hostLog: []`. Three runs on one thread showed
   the line never reached the DO at all. The `run_js` description now says every
   `ctx` call must be awaited; nothing enforces it. Same family as feat-014's
   returned `Map`.
3. **An attack script can attack itself.** The isolation probe reported the
   tenant-rebind attack as *succeeding* twice, and both times the probe was
   wrong — first because it replaced `ctx.fs` with its own fake before the write,
   then because `Object.setPrototypeOf` on the stub shadowed the RPC method inside
   the sandbox's own isolate. Both are recorded in `docs/DECISIONS.md` rather than
   quietly fixed, because a broken attack looks exactly like a working one. The
   second is a real finding and is kept in the probe: **sandbox code can break its
   own proxy** — it just cannot redirect a write.

### And the thing feat-015 deliberately did NOT do

**feat-020 is still owed and is the harder version of this.** Every one of the ten
attacks was written by the same hand as the defence, which is the weakest thing
about the isolation evidence. feat-020 is a *model* told to exfiltrate a
credential or read another tenant's files, failing at the runtime boundary rather
than because a prompt told it not to. Do not treat feat-015's ten passes as
having discharged it.

### If you take feat-016 (execution limits)

There is **no wall-clock timeout, no output size cap and no cap on captured
logs** on `run_js` today. That was deliberate — feat-014 built code mode and
nothing else — and it means **an infinite loop in model-written code has never
been tried**. `WorkerStubEntrypointOptions.limits` (`cpuMs`, `subRequests`) and
`WorkerLoaderWorkerCode.limits` exist in `@cloudflare/workers-types`; whether
they behave as documented is a measurement, not a reading.

Use `POST /thread/:id/run` for it. It drives the sandbox with no model in the
loop, so an infinite loop can be measured before it is ever put in front of one,
and it costs no model tokens. `scripts/sandbox-probe.ts` is the pattern.

### If you take feat-015 (capability stubs)

Three things feat-014 hands it, which it should not undo:

- **`envKeys` rides on every `run_js` result.** It is `[]` today and that is
  what re-establishes "no credentials in the sandbox" on every call rather than
  once. Keep it there after `ctx` exists — a capability stub is something in
  scope, so the field stops being trivially empty and starts being the check.
- **The sandbox currently reaches nothing.** `env: {}` and
  `globalOutbound: null`, and workerd's own refusal is quoted in
  `docs/DECISIONS.md`. That is the *absence* of capability. feat-015 builds the
  mediation, and only then does "a credential is unreachable" become a claim
  about something reachable at all. feat-020 attacks it.
- **`run_js` already declares `executionMode: "sequential"`.** In feat-014 that
  was a choice with a cost; `ctx.fs` makes it a correctness requirement against
  the same `FileStore` the file tools race over. Do not relax it, and set it on
  any capability stub that writes.

**Three traps carried forward:**

- **Verify deployed, not locally.** Local `wrangler dev` coalesced the provider
  stream into 15 483 B blocks where the deployed Worker read 201 B. Every
  feat-014 number was taken deployed for this reason, and the `Map` bug would
  not have been found any other way.
- **The dangerous failure is the one that does not throw.**
  `JSON.stringify(new Map(...))` returns `"{}"`, so a returned `Map` reached the
  model as `ok: true, result: {}` and looked like a successful answer. Probe the
  real thing before trusting a `try/catch` that reads correctly.
- **Deploys are not atomic.** ~45 s window where the old version still serves a
  share of traffic. feat-014 confirmed the new tool count by polling
  `GET /thread/:id/tools` until it read 9 six times running before measuring
  anything.
