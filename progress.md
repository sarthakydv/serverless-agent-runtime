# Session Progress Log

## Current State

**Last Updated:** 2026-07-31 (session 13)
**Active Feature:** none — feat-015 closed. **M0, M1, M2 are done and M3 is one
feature from finished.** The sandbox now has capabilities — `ctx.fs`, `ctx.http`,
`ctx.log` as RPC stubs for objects that live inside the Durable Object — and ten
attacks against them were run on the deployed Worker, all of which failed.
**Next Feature:** feat-016 (execution limits). It is now the only thing standing
between here and feat-017.

> The z.ai key in `~/.pi/agent/auth.json` was exposed in session 2 by a failed
> redaction and **has been rotated** — no action outstanding. `ZAI_API_KEY` in
> `.dev.vars` is a different key and has never been printed. As of session 3 it
> is also a Worker secret on the deployed script, behind the shared-secret gate.

## Status

### What's Done

- [x] Project scope defined and bounded (`docs/PLAN.md`)
- [x] Target architecture written (`docs/ARCHITECTURE.md`)
- [x] Task list with acceptance checks (`docs/TASKS.md`)
- [x] Resume claims mapped to code and owed measurements (`docs/RESUME-CLAIMS.md`)
- [x] Agent harness scaffolded (AGENTS.md, feature_list.json, init.sh, this file)
- [x] **feat-001** — Worker + SQLite-backed DO. Counter survives a `wrangler dev`
      restart; separate thread ids get separate DO instances. Tenant id captured
      in the DO constructor.
- [x] **feat-002** — Worker Loader spike, local. `"hello from an isolate"`
      reaches the HTTP response from dynamically loaded code, a fresh isolate is
      created per call, and the isolate's `env` is empty.
- [x] **feat-003** — **GATE CLEARED.** Workers Paid was purchased, the deploy
      that `[code: 10195]` rejected now succeeds, and the T0.3 acceptance check
      passes on the deployed URL: `"hello from an isolate"` with
      `callsInThisIsolate: 1` and `envKeys: []`. Re-run in this session rather
      than taken on trust. The part that matters beyond the gate is
      **`envKeys: []` on real infrastructure** — feat-002 could only show it
      against local `workerd`, so the "no credentials in the sandbox" claim now
      rests on production behaviour. M3 is unblocked.
- [x] **The owed streaming measurement** — the ~16 KB SSE blocking **does not
      reproduce deployed**. See the risk section; this was the thing gating
      feat-007 and feat-008 and the answer is favourable.
- [x] **Shared-secret gate** on every deployed route except `/health`
      (`src/auth.ts`). Deploying `ZAI_API_KEY` would otherwise have made
      `POST /thread/:id/chat` a public, unauthenticated, token-spending endpoint.
      Fails closed. Not the start of an auth system — feat-008 needs a deployed
      gate anyway.
- [x] **feat-005** — the agent loop runs inside the Durable Object. `POST
      /thread/:id/chat` streams NDJSON; a tool call round-trips; the `echo`
      tool's counter lives in the DO's own SQLite, so the round-trip is provable
      rather than assertable. Built on `pi-agent-core`'s `Agent` class.

- [x] **feat-006** — transcript and event schema. `messages` and `events` live
      in the DO's own SQLite (`src/transcript.ts`). History survives a
      `wrangler dev` restart and the next turn carries correct context, proved
      with a negative control on a fresh thread. Every write is one
      transaction; the one deliberate exception (write-through text deltas, for
      feat-008's cursor) is documented rather than hidden, with a read-side
      repair for torn turns. `usage` now rides on the `done` event.

- [x] **feat-007** — WebSocket token streaming. `POST /chat` is gone;
      `WebSocket /thread/:id/ws` replaces it. **Acceptance passed against the
      deployed Worker:** 85 tokens rendered one at a time in `public/client.html`
      (one file, no build, no framework), 83 distinct arrival milliseconds over
      5.6 s, reassembling byte-identical to the stored `done.text`. The DO
      committed those same 85 deltas at 82 distinct timestamps — two independent
      clocks agreeing to within one moment. The browser-vs-header auth collision
      was resolved by carrying the secret in `Sec-WebSocket-Protocol`; the gate
      was not weakened and not dropped. `ctx.acceptWebSocket` was chosen over
      `server.accept()` so no socket registry lives in instance memory, but **no
      hibernation claim is made** — that is feat-008.

- [x] **feat-008** — hibernation and resumable streams. **M1 is complete.**
      Two claims, proved separately and reported separately, because they are
      not the same claim:
      - **Resume across a dropped connection.** The socket is killed mid-stream
        with no close frame after 20 deltas; 3 s pass with nobody attached; a
        new connection sends `{type:"resume", lastSeq:23}`. 798 events across
        two connections, **no duplicated seq and no missing seq**, and the
        client's reassembled text is **byte-identical to the stored `messages`
        row** (7 884 chars). Corroborated out of the DO's own tables the way
        feat-006/007 did.
      - **The DO really hibernates.** Proved on a socket that never
        reconnects: after 10 s idle the `instance.id` changed, `boots` (a row
        only the constructor increments) went 2→3, `ageMs` read 0, and
        `sockets` still read 1 — a new object holding the connection its
        predecessor accepted. A turn on the woken instance recovered a string
        that exists only in rows written before the eviction.
      - **And the honest negative:** the mid-stream disconnect **evicted
        nothing** — same `instance.id`, `boots` unchanged — because the turn's
        awaited promise pins the object. The harness prints that conclusion
        itself. Arm C puts the two in the order that tests the real claim:
        evict first, *then* resume, and a **0 ms old** instance replayed 812
        events it never produced, byte-identical to the transcript.
      - **Measured:** an idle DO with an open hibernatable WebSocket is evicted
        **between 9 s and 10 s** of silence — 0/12 at ≤9 s, 6/6 at ≥10 s. Not a
        platform guarantee; see `docs/DECISIONS.md` for the caveat.
      **The demo recording is NOT done** — human-only work, owned by feat-021.

- [x] **feat-004 — R2 reachability.** Byte-identical round-trip through the
      bound `R2` bucket in both local `wrangler dev` and the deployed Worker: a
      fixed 8 KiB non-text payload (every byte value, including nulls and
      invalid-UTF-8), put then got, compared element-wise with SHA-256. Four
      independent agreements on one digest (`dc404a61…`): local-written ===
      local-read === deployed-written === deployed-read === independent-Bun.
      Gated route; 8 KiB only; one object left in the bucket. (Completed in the
      session before feat-009; this log and the handoff are reconciled here —
      full evidence is in `feature_list.json` and `docs/DECISIONS.md`.)

- [x] **feat-009 — DO SQLite BLOB ceiling `[MEASUREMENT]`.** Taken against the
      **deployed** Worker, not local. A temporary gated route wrote a one-row
      BLOB of increasing size into the DO's own SQLite; a coarse sweep then a
      binary search pinned the boundary to a single byte, reproduced on a
      second fresh DO and re-confirmed 3×. **Largest accepted 2 199 994 bytes;
      2 199 995 rejected with `Error: string or blob too big: SQLITE_TOOBIG`.**
      Spillover threshold set at **1 MiB (1 048 576 B)** — the largest power of
      two ≤ half the ceiling — leaving ~1.10 MiB / ~52 % headroom below the hard
      failure. The probe route is reverted; the number and the verbatim error
      live in `docs/DECISIONS.md`. **feat-010 consumes 1 MiB.**
      **Corrected by a later verification pass:** the cap is on the **whole row
      record — 2 200 000 bytes** — not on a single value, and `2 199 994 =
      2 200 000 − 6` (the record header of an `(id, blob)` row), so the constant
      the margin was hedging as "non-round and unexplained" is in fact round and
      explained. Because siblings (`path`, `size`, `mtime`) share that budget,
      feat-010's inline `content` caps slightly below 2 199 994. Threshold
      unchanged. See the correction entry at the end of `docs/DECISIONS.md`.

- [x] **feat-010 — filesystem with R2 spillover.** `src/fs/` implements the
      `files` schema and routes content inline at or below **1 MiB** and to R2
      above it. **The threshold was not re-chosen** — `src/fs/limits.ts` encodes
      feat-009's number with its provenance beside it, and the check reports the
      constant it used. Acceptance, **deployed** and locally: a 1 KB file's row
      holds the bytes (`typeof(content)` = `blob`, 1024 B, `r2_key` NULL) and a
      5 MB file's row holds a pointer (`typeof(content)` = `null`,
      `r2_key = tenant/feat010/6fac87da…`), both read back byte-identical
      against SHA-256 digests computed **outside** the Worker. 19/19 checks on
      three deployed runs and two local, all four digests identical everywhere.
      **The single-BLOB figure is not treated as the inline cap:** paths are
      capped at 1024 UTF-8 bytes, `worstCaseInlineRecordBytes()` bounds the
      largest row at 1 050 684 B against the measured 2 200 000 B ceiling (a
      test asserts it), and that exact worst row — 1 MiB of content under a
      1024-byte path — was written for real and commits at ≈1 049 635 B of
      payload. Zero model tokens.

- [x] **feat-011 — custom glob.** `src/fs/glob.ts`, hand-written, **no library**
      — it imports only `./paths` and `./store`, `package.json` has no matcher
      dependency, and no such package is in `node_modules` even transitively.
      **Path semantics are feat-010's:** the pattern goes through
      `normalizePath` exactly as a path does, so there is one set of path rules
      in the repo and not two. Supported: `*`, `**` (the only thing that crosses
      `/`, and only as a whole segment), `?` (one Unicode **code point**),
      `{a,b}` (nests, may contain `/`), and character classes with `!`/`^`
      negation and the POSIX `]`-first / `-`-last literals. **Deliberately not
      supported, each with a reason and a test pinning what happens instead:**
      backslash escapes (use `[*]`), `!` negation, extglob, `[[:alpha:]]`,
      `{1..5}`, case-insensitivity, the dotfile rule (**not** copied — hiding
      `.env` from `*` is the wrong-but-plausible failure this feature exists to
      avoid), implicit recursion, partial-segment `**`, `~`. Both halves are in
      `docs/DECISIONS.md`. `test/glob.test.ts`: **50 pass / 0 fail / 183
      expect()**, including five tests for `**` across directory boundaries and
      a non-matching case returning `[]` against seven real rows, plus a block
      running `glob()` over a real `FileStore` where an R2-spilled file matches
      identically to an inline one. Zero model tokens.

- [x] **feat-012 — custom grep.** `src/fs/regex.ts` (a hand-written regular
      expression engine) and `src/fs/grep.ts` (the search over the file table),
      **no library** — `regex.ts` imports only `FsError`, `grep.ts` imports only
      `./glob`, `./limits`, `./paths` and `./regex`, and neither contains a
      `RegExp` or a regex literal. **Scoping calls feat-011's `glob()` itself**,
      so a grep is scoped in the syntax a glob is scoped in and there is one
      path matcher in the repo, not a second. The four decisions, all recorded
      in `docs/DECISIONS.md` with reasoning: **(1) regex**, and a catastrophic
      pattern is *impossible* rather than caught — the engine is an NFA with a
      lockstep Pike simulation, O(program × input) on every input, with
      backreferences and lookaround **refused at compile time by name** because
      they are what would break that bound (a timeout was rejected as the answer
      precisely because it turns a bad pattern into a partial *result*).
      **(2) case-sensitive by default, caller-controlled** — deliberately unlike
      glob, because glob matches paths that are a primary key and grep matches
      content that is not. **(3) a 1000-line cap** whose truncation cannot be
      missed: the return value is a record with a `complete` boolean that is
      exactly "no skips and no caps", plus `skipped` naming every unsearched
      file with a reason and `stoppedBy` naming the cap and where it hit.
      **(4) R2-backed files ARE searched** — cheap-and-wrong is not recoverable
      and correct-and-expensive is — with the cost bounded in **bytes**, so grep
      still never branches on `storage` and the handoff's standing rule holds.
      A match is a line, reported in code points *and* exact byte offsets; a
      file with a NUL is skipped as `binary` rather than silently returning no
      matches; invalid UTF-8 is searched but its byte offsets come back `null`
      rather than approximate. `test/grep.test.ts`: **54 pass / 0 fail / 216
      expect()**, including a match found **inside a 1 049 658-byte R2-spilled
      file at byte 1 048 640** (with the spill read out of the row, not
      asserted), the R2 `get` counted to prove the fetch happened, and a
      20 000-pair differential test against `RegExp` as an oracle. Zero model
      tokens.

- [x] **feat-013 — the file tool surface, and the first time a model touches
      any of this.** `src/tools/files.ts` is seven tools — `read_file`,
      `write_file`, `edit_file`, `list_dir`, `glob`, `grep`, `delete_path` —
      over the one `FileStore` the DO built with its own tenant id.
      **The count is 8 total = 7 file + `echo`**, and it is *read out of the
      deployed Worker* through `GET /thread/:id/tools` rather than written down;
      `describeTools()` describes the same array the turn is constructed with.
      `echo` stays because feat-005's and feat-006's evidence still reads
      `echoCalls`, and deleting earlier evidence to round a count to eight is
      the failure this project exists to avoid. What this layer adds that
      `src/fs/` deliberately does not: the caps feat-011 refused to add
      (reported, never silent), the refusals a library would not make (a
      non-empty directory needs `recursive: true`; an ambiguous `edit_file`
      changes nothing and names the lines; a non-UTF-8 file cannot be edited
      because writing the decoded string back would corrupt it), and
      `complete` on every result with an `INCOMPLETE RESULT:` sentence in front
      of the JSON when it is false. **Two things were measured rather than
      assumed.** (1) glm-4.7 emits a whole plan as **one batch of seven tool
      calls**, and pi runs a batch under `Promise.all` — the first deployed run
      was seven concurrent mutations of one filesystem with the results coming
      back in an unrelated order, so all seven tools now declare
      `executionMode: "sequential"` and the fixed version shows each call
      followed by its own result in the model's order. (2) A real model acts on
      `complete: false`: handed a capped grep it answered *"No, because the grep
      result shows complete: false and stoppedBy indicates it stopped at the
      5-match limit."* Acceptance ran four times, 10/10 checks each, ground
      truth taken from the `write_file` arguments the DO executed rather than
      from anything the model said. `test/tools.test.ts`: **54 pass / 0 fail /
      356 expect()**; whole suite 230 / 0 / 1012.

- [x] **Cost analysis** for the Workers Paid upgrade, against rates fetched
      2026-07-30. Fixed cost $5/mo; the only Cloudflare line item that scales
      with this project is Dynamic Workers (1,000 unique/mo included, then
      $0.002 each per day — effectively per-`run_js`-call pricing). Everything
      else sits inside the included tiers. The larger cost risk is z.ai token
      spend on feat-019, which is unmeasured.

- [x] **feat-014** — `run_js` through the Worker Loader. **Code mode is real.**
      Model-written JavaScript runs in a fresh V8 isolate per call
      (`src/code-mode.ts`, `src/tools/run-js.ts`), `console.log` and runtime
      errors cross the boundary as data, and the tool count read out of
      `GET /thread/:id/tools` went **8 → 9**. Acceptance ran three arms on one
      arithmetic-over-a-file task: with no `run_js` on the previous deployed
      version the model answered `total=4885.49 above50=56` (truth 6529.63 / 69);
      with `run_js` present but forbidden, `4918.44 / 58`; with `run_js`, it
      wrote code and answered `6529.63 / 69 / sensor-084` exactly. **The guessing
      arm is shown, not asserted**, and the two guesses disagree with each other.
      Probing the deployed sandbox found a returned `Map` coming back as
      `ok: true, result: {}` — fixed. It runs **JavaScript, not TypeScript**; the
      Worker Loader has no `ts` module type, measured, and the docs were
      corrected rather than a compiler added.
- [x] **feat-015** — Capability stubs and tenant binding. `ctx` is `{fs, http,
      log}`, three RPC stubs for `RpcTarget` objects that live **inside the
      Durable Object** (`src/sandbox.ts`), built by `AgentThread.capabilities()`
      from `this.fs` and a log callback — and no binding. **Ten attacks run
      deployed, all of which failed** (`bun scripts/isolation-probe.ts`, zero
      model tokens, exits non-zero if any succeeds): credentials out of
      `env`/`globalThis`/`process`, out of the stub's own properties, through the
      prototype chain and the `Function` constructor; rebinding the tenant id
      five ways then writing 1 MiB and reading the R2 key back through a route
      the sandbox cannot influence; another tenant's path in 13 spellings against
      a file that really exists in a second Durable Object; ten attacker-chosen
      URLs through `ctx.http`. Every byte of sandbox output was swept for the
      deployed shared secret — provably the deployed value, since the probe
      authenticates with it. **Two corrections came out of measuring:** model
      code *can* reach the isolate's `env` via `import("cloudflare:workers")`
      (not an escalation — `env` is `{host}` and `host` returns the same three
      stubs), and an **un-awaited `ctx` call is silently discarded** (found by a
      real model turn, fixed in the tool description). `docs/DECISIONS.md`
      separates what is structural from what is workerd's behaviour and from what
      merely happens not to work today.

### What's In Progress

- Nothing. feat-015 closed; no feature is `in-progress`.

### What's Next

1. **feat-016 (execution limits)** — the only remaining M3 feature, and the last
   thing feat-017 is waiting on. There is still **no timeout, no output cap and
   no log cap** on `run_js`, and an infinite loop in model-written code has
   never been tried. feat-015 made the gap wider, not narrower: `ctx.fs.write`
   has no size limit, so a sandbox that cannot read another tenant's file can
   still spill unbounded bytes to R2. `WorkerStubEntrypointOptions.limits`
   (`cpuMs`, `subRequests`) and `WorkerLoaderWorkerCode.limits` exist in the
   types; whether they behave as documented is a measurement, not a reading.
   Drive it through `POST /thread/:id/run`, which costs no model tokens.
2. **What feat-015 hands feat-016, and what it must not undo.** `ctx.log` writes
   a **row** in the DO's SQLite before the call returns, unlike `console.log`
   which only exists if the isolate lives long enough to return a response. That
   distinction has no consequence yet — nothing kills an isolate mid-run — and
   **feat-016 is what makes it matter.** When a timeout kills a run, the
   `hostLog` rows should still be there and the in-isolate `logs` should not be.
   Check that; it is free evidence for a property that was built on purpose.
3. **`run_js` declares `executionMode: "sequential"` and it is now load-bearing.**
   In feat-014 it was a forward-looking choice (concurrent isolates were safe
   when the sandbox had no filesystem); `ctx.fs` reaches the same `FileStore` the
   file tools race over, so it is now the same requirement the seven of them
   make. Do not relax it. Honest edge: `echo` declares no mode at all, which is
   harmless and is asserted as such in `test/tools.test.ts`.
4. **It runs JavaScript, not TypeScript, and the docs now say so.** The Worker
   Loader has no `ts` module type; `export default (x: string): number => …`
   is a load-time `SyntaxError: Unexpected token ':'`, measured deployed. No
   type-stripping step was added and none should be.
5. **A serialization failure that does not throw is the dangerous kind.** A
   returned `Map` came back as `ok: true, result: {}` on the first deployed
   build — found by probing, not by review. Fixed at the top level only; a
   `Map` **nested** inside a returned object still vanishes quietly, measured
   and recorded. If feat-018 shows a model doing that, change the contract on
   purpose.
6. **`POST /thread/:id/run` exists so evidence is cheap.** It drives the
   sandbox with no model in the loop: 21 probes cost zero model tokens. Use it
   for feat-016's timeout work — an infinite loop should be measured there
   before it is ever put in front of a model.
7. **The tool descriptions are a first draft and have never been iterated.**
   Unchanged from feat-013, and now includes `run_js`'s. glm-4.7 used it
   correctly on first contact, which is one observation, not evidence the
   contract is right.
8. **`done.text` is the last assistant message, not the turn.** A tool-using
   turn has ≥2 assistant messages and `done.text` carries only the last one's
   text, so a client accumulating deltas across the turn matches it **only when
   no earlier assistant message emitted text**. feat-007's turn was
   byte-identical at 815 chars because its first assistant message was
   tool-call-only; feat-013's differed by exactly its preamble. The trigger is
   a preamble, not a tool call. **feat-021's demo recording needs to know
   this.**
9. **Verify deployed, not locally.** Unchanged and still the one process trap.
   Every feat-014 number was taken deployed for this reason.
10. **The demo recording is outstanding and is not an agent's job.** feat-021
    owns it. `public/client.html` is ready for it.

## Blockers / Risks

- [x] ~~Worker Loader availability is unverified.~~ ~~**Answered, and it is a
      blocker.**~~ **Fully resolved.** It was a billing gate, not a beta gate:
      `wrangler deploy` with a `worker_loaders` binding was rejected with
      `[code: 10195] In order to use Dynamic Workers, you must switch to a paid
      plan`, confirmed on two accounts, with a control deploy (same commit, only
      the `worker_loaders` block removed) succeeding. **Workers Paid was
      purchased and the deploy now succeeds**; feat-003's acceptance check passes
      on the deployed URL. Full transcript, both the failure and the clearance,
      in `docs/DECISIONS.md`.
- [x] ~~**Planning assumption falsified.**~~ Still true as a fact — Worker
      Loaders require Workers Paid and the project's floor is **$5/mo, not
      $0** — but it is no longer a blocker: the plan was purchased and feat-003
      is `done`.
- [x] ~~pi's lower layers may assume more of an OS than expected.~~
      **Resolved in our favour.** Both `pi-agent-core` and `pi-ai` bundle for
      `workerd` (103 KiB / 92 KiB gzip). The heavy provider SDKs are lazily
      imported and never bundled. The only OS assumption is one `node:fs` import
      in `pi-ai/utils/provider-env.js`, cleared by the stock `nodejs_compat`
      flag. The hand-rolled-loop fallback is not needed and the "built on pi"
      detail survives.
- [x] ~~R2 may require a payment method even at $0 usage.~~ **Moot.** Workers
      Paid is purchased, so a card is on file. feat-004 still has to record the
      round-trip, but the payment question is answered.
- [ ] **Still unverified, and now unlikely to be worth testing:** whether
      feat-005 → feat-008 would deploy on the *free* plan. The account is paid,
      so the question is academic. What *is* now verified is that the agent loop
      and the `echo` tool round-trip work on the **deployed** Worker
      (`echoCallsInThisThread: 1` out of the deployed DO's own SQLite).
- [x] ~~**Token streaming is block-granular, and it is not our layer.**~~
      **RESOLVED, in our favour.** It was an artifact of local `wrangler dev` and
      **does not reproduce on a deployed Worker.** Same probe code, same prompt,
      paired runs:

      | | blocks | median block | median gap |
      |---|---|---|---|
      | local `wrangler dev` | 3 | 15 483 B | ~10 s |
      | deployed | 105–191 | 201 B | ~125 ms |

      Zero blocks ≥ 8 KB in any of four deployed runs, from both the Worker and
      the DO. End to end through `/chat`: 101 text deltas arrived at **76
      distinct moments over 5.9 s** deployed, versus **12 distinct moments** —
      100 of them in a single 3 ms burst — locally. **feat-007 and feat-008 need
      no redesign and no faked chunking.** Full numbers in `docs/DECISIONS.md`.

- [ ] **The real cost risk is not Cloudflare.** feat-019 is 90 runs per sweep
      against GLM. Unmeasured, and likely to exceed the $5 infra line. feat-017
      must record it before any sweep runs at scale.

## Decisions Made

- **`run_js` runs JavaScript, not TypeScript, and the docs moved rather than the
  code.** The Worker Loader has no `ts` module type; a type annotation is a
  load-time `SyntaxError`, measured deployed. Writing a type-stripping step into
  the sandbox path to make a planning document's wording true would have been
  the wrong trade.
- **A sandbox error is a returned result, not a thrown tool failure.** pi's
  contract says throw; `run_js` deliberately does not, for errors inside the
  model's own code, because a throw discards `details` — and `details` is where
  the captured `console.log` output lives. Tool *misuse* (empty `code`) still
  throws. Failed results are prefixed `SANDBOX ERROR:`, the same device as
  feat-013's `INCOMPLETE RESULT:`.
- **The model's source is its own module, never spliced into the harness.** That
  is what makes a stack trace point at the model's line (`at default
  (user.js:3:15)`, measured) and what stops a syntax error from taking the
  reporting harness down with it.
- **`run_js` declares `executionMode: "sequential"` even though feat-014 does
  not require it.** feat-015 does, and a flag that must flip from unsafe to safe
  later gets forgotten. Cost stated: independent `run_js` calls in one batch will
  not overlap.
- **The system prompt says nothing about `run_js`.** Telling the model to
  compute rather than guess would have made the acceptance check partly a test
  of the prompt. It reached for the tool from its description alone.
- **Evidence should be cheap enough to re-take.** `POST /thread/:id/run` drives
  the sandbox with no model in the loop, so 21 deployed behaviour probes cost
  zero model tokens. Same reasoning as `GET /thread/:id/tools`.
- **Live deploy is the target, local dev is the default.** Development still
  runs against `wrangler dev`, but the "local dev is the only place code mode
  runs" caveat is **gone** — the Worker Loader works deployed.
- **Streaming behaviour must be verified deployed, not locally.** Measured, not
  assumed: local `wrangler dev` coalesces the provider's SSE body into ~16 KB
  blocks and the deployed Worker does not. A correct incremental stream looks
  batched locally.
- **A deployed endpoint that spends money gets a gate before it gets a key.**
  `src/auth.ts`, fails closed. Auth stays out of scope otherwise.
- **The transcript's atomicity exception is stated, not hidden.** A message row
  and the events that complete it commit together; text deltas are written
  through ahead of their message row because feat-008's cursor needs
  token-granular durability. The window that opens is named in
  `docs/ARCHITECTURE.md` and repaired on read by `repairTranscript`.
- **`seq` lives in the events primary key, not in the payload**, and events are
  persisted before they are emitted — a client is never shown a `seq` it could
  not resume from.
- **No `cost` field on the wire.** z.ai's coding plan publishes no per-token
  rates, so `usage` carries token counts only. A zero would read as a measured
  zero.
- **Numbers come from our own measurements, never from the reference blog
  post.** The spillover threshold, tool count, and pass rates on the resume
  must be defensible under questioning.
- **Public repo, honest commit history.** Commits land as work happens; no
  backdating.
- **Full eval harness is in scope**, not optional polish — the
  constrained-vs-open-ended comparison (feat-019) is the project's original
  contribution.
- **No substitute for the Worker Loader.** `eval()` / `new Function()` were not
  used to route around the gate. They would have made the deploy succeed while
  making the architecture claim false, which AGENTS.md rules out explicitly.

## Files Modified — session 12 (feat-014)

- `src/code-mode.ts` — **new.** The isolate harness (`RUNNER_MODULE`, a fixed
  string in this repository so what runs around model code is auditable) and
  `runCode`, the Durable-Object side. Two modules, `env: {}`,
  `globalOutbound: null`, `name: null`. Never throws.
- `src/tools/run-js.ts` — **new.** The tool. `SANDBOX_ERROR_PREFIX`,
  `NO_OUTPUT_NOTE`, `executionMode: "sequential"`, and the two decisions that
  only matter because a model is the caller, written down where they are made.
- `src/tools/index.ts` — `createThreadTools` takes the loader; `run_js` joins
  `echo` in `other`. The count is still not stated anywhere.
- `src/agent-thread.ts` — `runJs()`, and `buildTools()` passes `this.env.LOADER`.
- `src/routes.ts`, `src/index.ts` — `POST /thread/:id/run`.
- `test/code-mode.test.ts` — **new**, 22 tests, all of the Durable-Object half
  and none of the isolate half; the file says why.
- `test/tools.test.ts` — registry now 9 / 7 file / `["run_js","echo"]`, plus the
  execution-mode test that names `echo` as the one tool declaring nothing.
- `scripts/sandbox-probe.ts` — **new.** 21 deployed behaviour probes, zero model
  tokens.
- `scripts/code-check.ts` — **new.** The three-arm acceptance check.
- `docs/DECISIONS.md`, `docs/ARCHITECTURE.md`, `feature_list.json`,
  `progress.md`, `session-handoff.md`.

## Files Modified — session 11 (feat-013)

- Added: `src/tools/files.ts` (the seven tools), `src/tools/index.ts` (the
  registry and `describeTools`), `test/tools.test.ts` (54 tests),
  `scripts/tool-check.ts` (the acceptance check, driven from outside).
- Updated: `src/agent-thread.ts` (the tools are built per turn and the system
  prompt describes the filesystem; new `tools()` RPC), `src/routes.ts` +
  `src/index.ts` (`GET /thread/:id/tools`), `test/routes.test.ts`,
  `docs/ARCHITECTURE.md` (the tool table, now with the three surface-wide
  properties), `docs/DECISIONS.md` (the feat-013 entry — the count, the
  batching race, the `complete: false` probe), `feature_list.json`,
  `progress.md`, `session-handoff.md`.
- No dependencies added. Deployed twice: `09ffc7fe-…` (raced) and
  `9aae53e6-…` (sequential, shipped).

## Files Modified — session 10 (feat-012)

- **New:** `src/fs/regex.ts` (hand-written NFA regex engine — parser, compiler,
  Pike simulation), `src/fs/grep.ts` (the search over the file table),
  `test/grep.test.ts` (54 tests).
- **Changed:** `src/fs/index.ts` (exports `grep`, its types and its caps, plus
  the engine), `docs/DECISIONS.md` (feat-012 entry — the four decisions with
  reasoning, the supported/refused syntax tables, what a match returns, binary
  and non-UTF-8 handling, and the acceptance run), `feature_list.json`
  (feat-012 → `done` with evidence), `progress.md`, `session-handoff.md`.
- **Not changed:** `src/fs/store.ts`, `src/fs/paths.ts`, `src/fs/limits.ts`,
  `src/fs/glob.ts` — grep sits on all four without moving any of them. No route
  was added and nothing was deployed: T2.4's check is unit tests.

## Files Modified — session 9 (feat-011)

- **Added:** `src/fs/glob.ts` (the matcher — brace expansion, segment/token
  compilation, two levels of the same backtracking loop, and `glob()` over
  `FileStore.stats()`), `test/glob.test.ts` (50 tests).
- **Changed:** `src/fs/index.ts` (exports `compileGlob`, `matchGlob`, `glob`,
  `expandBraces`, `MAX_BRACE_EXPANSIONS` and the three types),
  `docs/DECISIONS.md` (feat-011 entry — the supported table, the exclusion table
  with a reason per row, and the acceptance run), `feature_list.json` (feat-011
  `done`, evidence), this file, `session-handoff.md`.
- **Not touched, deliberately:** `src/fs/store.ts`, `src/fs/paths.ts` and every
  route. Glob is a filter over `stats()`, not a change to the filesystem, and
  feat-010's tested code did not need to move for it. No new route either —
  exposing this is feat-013's job.

## Files Modified — session 8 (feat-010)

- **Added:** `src/fs/limits.ts` (the constants, each with its provenance),
  `src/fs/paths.ts` (normalisation), `src/fs/store.ts` (`FileStore` — the table,
  the routing, the R2 interaction), `src/fs/check.ts` (the acceptance exercise,
  run inside the DO), `src/fs/index.ts`, `test/fs.test.ts` (25 tests),
  `scripts/fs-check.ts` (the outside-the-Worker driver).
- **Changed:** `src/agent-thread.ts` (holds a `FileStore`, built with the
  constructor-bound `tenantId`; `fsCheck()` and `files()` methods),
  `src/routes.ts` + `src/index.ts` (gated `GET /thread/:id/fs` and
  `/thread/:id/files`), `src/r2.ts` (doc note: `sha256`/`bytesEqual` are now
  shared with `src/fs/`), `test/routes.test.ts`, `docs/ARCHITECTURE.md` (the
  `files` schema now matches what was built — CHECK constraints,
  `storage='none'` for directories, the `files_r2_key` index — and the
  filesystem section records the record-budget reasoning),
  `docs/DECISIONS.md` (feat-010 entry + owed-measurement note),
  `feature_list.json` (feat-010 `done`, evidence), this file,
  `session-handoff.md`.

## Files Modified — session 7 (feat-009)

- Added (temporary, then reverted): `src/ceiling.ts` (the probe — one-row BLOB
  write + read-back, verbatim error capture), `scripts/ceiling-probe.ts` (gate →
  coarse sweep → binary search of the byte gap); DO method `ceilingProbe` and a
  `ceiling` thread action, both gated.
- Updated: `docs/DECISIONS.md` (the ceiling entry + the threshold decision + the
  owed-measurement checkbox), `feature_list.json` (feat-009 `done`, evidence),
  `progress.md`, `session-handoff.md`.
- No dependencies added. Zero model tokens spent.

## Files Modified — session 6 (feat-008)

- Added: `scripts/lib/ws.ts` (a raw-TCP WebSocket client — the only kind that
  can drop a connection with no close frame, and the only headless witness for
  the browser's subprotocol auth path), `scripts/resume-demo.ts` (arms A/B/C),
  `scripts/eviction-probe.ts` (the 9 s/10 s measurement; spends no model tokens)
- Updated: `src/wire.ts` (`InstanceInfo`, the `resumed` frame), `src/socket.ts`
  (`{type:"resume", lastSeq}`), `src/agent-thread.ts` (instance identity, the
  `boots` counter, `serializeAttachment` live-gating, `handleResume`),
  `public/client.html` (cursor + rendered text in `localStorage`),
  `test/socket.test.ts`, `test/agent.test.ts`, `docs/DECISIONS.md`,
  `feature_list.json`, `progress.md`, `session-handoff.md`
- No dependencies added.

## Files Modified — session 5 (feat-007)

- Added: `src/socket.ts`, `test/socket.test.ts`, `public/client.html`,
  `scripts/ws-client.ts`, `scripts/raw-ws.ts`
- Updated: `src/wire.ts`, `src/agent-thread.ts`, `src/routes.ts`, `src/auth.ts`,
  `src/index.ts`, tests, docs.

## Files Modified — session 4 (feat-006)

- Added: `src/transcript.ts`, `test/transcript.test.ts`
- Updated: `src/wire.ts` (`usage` on `done`, the `StreamedEvent` seq envelope),
  `src/agent-thread.ts` (persist-then-emit, context restored from SQLite,
  `history` / `eventsSince`), `src/routes.ts` + `src/index.ts` (two read-only
  routes: `/thread/:id/history`, `/thread/:id/events?since=<seq>`),
  `test/routes.test.ts`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`,
  `feature_list.json`, `progress.md`, `session-handoff.md`
- No dependencies added.

## Files Modified — sessions 1–3

- Added: `package.json`, `tsconfig.json`, `wrangler.jsonc`, `bun.lock`,
  `src/index.ts`, `src/env.ts`, `src/routes.ts`, `src/agent-thread.ts`,
  `src/isolate.ts`, `test/routes.test.ts`
- Added for feat-005: `src/model.ts`, `src/stream.ts`, `src/wire.ts`,
  `src/tools/echo.ts`, `test/agent.test.ts`
- Added session 3: `src/auth.ts`, `test/auth.test.ts`. `src/probe.ts` and
  `test/probe.test.ts` were added (`36cf911`) and reverted (`1ad3e08`) once the
  measurement was recorded — the route spent model tokens on every call.
- Updated: `feature_list.json`, `docs/DECISIONS.md`, `progress.md`,
  `session-handoff.md`
- Dependencies added for feat-005: `@earendil-works/pi-agent-core@0.82.1`,
  `@earendil-works/pi-ai@0.82.1`, `typebox@1.1.38` (imported directly by the
  echo tool's schema). `nodejs_compat` added to `wrangler.jsonc`.

## Evidence of Completion

- [x] feat-001 — counter read 3 before a `wrangler dev` kill and 3 after the
      restart, then 4 on the next bump.
- [x] feat-002 — three consecutive `/thread/demo/spike` calls each returned
      `{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[]}`.
- [x] feat-003 — **passed on the deployed URL.** Five calls, each
      `{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[]}`;
      6–8 ms warm, 44/54 ms on a cold DO. Measured on version
      `224dccad-7427-4546-b2a3-7ee1c72e4ad1`; re-confirmed after the session's
      later redeploys, current version `e1bfa0b8-a98c-49d1-9114-fe0072986f93`.
- [x] feat-005 — `{"type":"tool_result",...,"result":{"echoed":"serverless-agent-runtime feat-005","echoCallsInThisThread":1}}`
      followed by a `done` event carrying the model's own restatement of that
      count. Second turn on the same thread read 2; first turn on another thread
      read 1.
- [x] feat-006 — `messages: 4, events: 17` before killing `wrangler dev` and the
      same after the restart. Turn 2 on the restarted process answered
      `transcript-anchor-8812` / `1` from restored rows; the identical prompt on
      a fresh thread answered *"This is our first interaction."*
- [x] feat-007 — 85 text deltas in 83 distinct arrival milliseconds in
      `public/client.html`, deployed, reassembling byte-identical to
      `done.text`; the DO committed the same 85 at 82 distinct timestamps.
- [x] feat-008 — **two results, kept apart.** (a) Socket killed mid-stream with
      no close frame at seq 23; reconnect and `{"type":"resume","lastSeq":23}`;
      798 events across two connections, **DUPLICATED seqs none, MISSING seqs
      none**, client text byte-identical to the stored `messages` row (7 884
      chars), server-side 798 rows gapless. **That arm evicted nothing** —
      `instance.id` `1311a7e6-…` on both connections, `boots` still 1. (b) On a
      socket that never reconnects, 10 s idle: id `24dd046a-…` → `0d2834a3-…`,
      `boots` 2→3, `ageMs` 0, `sockets` 1 — and the woken instance recovered
      `hibernation-anchor-20260730162929` from rows written before the
      eviction. (c) Evict first, then resume: a 0 ms old instance replayed 812
      events byte-identical to the transcript. Eviction threshold measured at
      **between 9 s and 10 s**, 0/12 at ≤9 s and 6/6 at ≥10 s.
- [x] feat-014 — **the guessing arm and the code arm, side by side, deployed.**
      Same 120-row CSV, same three questions, ground truth recomputed from the
      `write_file` arguments the DO executed. With **no `run_js`** on the
      previous version: `total=4885.49 above50=56` (truth `6529.63` / `69`).
      With `run_js` present but forbidden: `4918.44 / 58`. With `run_js`:
      one `tool_result run_js {"ok":true,"result":"total=6529.63 above50=69
      max=sensor-084","elapsedMs":7,"callsInThisIsolate":1,"envKeys":[]}` and a
      final answer matching ground truth exactly. `GET /thread/:id/tools` read
      **8 before, 9 after**. 21 zero-token deployed probes recorded what
      `console.log`, a syntax error, a thrown error and an outbound `fetch`
      actually do.
- [x] feat-004 — R2 byte-identical round-trip, local + deployed; one digest
      `dc404a61…` agreed four ways (local written/read, deployed written/read,
      independent Bun).
- [x] feat-010 — filesystem with R2 spillover. 1 KB `inline` (SQLite's own
      `typeof(content)` = `blob`, 1024 B) and 5 MB `r2` (`typeof(content)` =
      `null`, `r2_key` a pointer), both byte-identical against digests computed
      outside the Worker. 19/19 checks on three deployed runs and two local; all
      four payload digests identical in every environment. The threshold from
      both sides: exactly 1 MiB inline under a 1024-byte path, 1 MiB + 1 B to R2.
      Zero model tokens.
- [x] feat-013 — file tool surface, **deployed**. `GET /thread/:id/tools` on
      version `9aae53e6-…` returns `8 total = 7 file + 1 other (echo)`.
      Acceptance ("create three files, then find which one mentions X") ran four
      times on fresh threads, **10/10 checks each**, with ground truth taken from
      the `write_file` arguments the DO executed and corroborated through
      `/files` and `/events?since=0`. Two measurements changed or confirmed the
      code: the model batches all seven tool calls into one assistant message
      (so every tool now declares `executionMode: "sequential"`, and the fixed
      version shows strict request-order execution), and a real model refuses to
      draw a conclusion from a capped search — *"No, because the grep result
      shows complete: false…"*. 54 tests in `test/tools.test.ts`; suite 230 / 0 /
      1012. ~5 500 input / ~1 400 output / ~33 600 cache-read tokens across six
      deployed turns.
- [x] feat-012 — custom grep, unit tests only (no measurement, nothing
      deployed): 54 pass / 0 fail / 216 expect() in `test/grep.test.ts`, whole
      suite 176 / 0 / 655 across 9 files, `bun run typecheck` clean. The
      criterion's strong arm — a match inside an R2-spilled file — is met, and
      the weak arm (large files skipped) is met too, as a reported option.
- [x] feat-011 — custom glob, unit tests only (no measurement, nothing
      deployed). `bun test test/glob.test.ts` → **50 pass / 0 fail / 183
      expect()**. `**` across directory boundaries: five tests, matching at
      depth 0/1/4, mid-pattern, two globstars backtracking against each other,
      and over real rows. Non-matching case: `/**` + `/*.rs`, `/nope/**`,
      `/src/lib/[0-9]*.ts` and `/src/index.tsx` each return `[]` against a store
      of seven real files. Thirteen more tests pin the behaviour of each
      **deliberately unsupported** construct. Whole suite 122 pass / 0 fail
      (was 72).
- [x] feat-009 — **deployed** DO SQLite BLOB ceiling: largest accepted
      **2 199 994 B**, **2 199 995 B** rejected with
      `string or blob too big: SQLITE_TOOBIG`; boundary sharp to one byte,
      reproduced on a 2nd fresh DO and re-confirmed 3×. Threshold = **1 MiB**
      (largest pow2 ≤ ½·ceiling), ~52 % headroom. Probe route reverted.
      Corrected later: the cap is the **whole row record (2 200 000 B)**, and
      2 199 994 = 2 200 000 − 6 header bytes; sibling columns share the budget.

## Notes for Next Session

Reference material: camelAI's write-up on moving off VMs, and
https://github.com/qaml-ai/camelAI. We are reproducing the architectural idea
at one-person scale, not the product.

**M0, M1 and M2 are complete and M3 is nearly done** (feat-001 → feat-015). The
only thing left in M3 is **feat-016 (execution limits)**, which feat-017 needs
along with feat-015.

**The two things to carry forward from feat-015:**

1. **Do not answer a platform question from documentation.** The intended
   `env: {fs, http, log}` failed with `DataCloneError: Remote RPC references can
   only be serialized for RPC.` — an `RpcTarget` cannot be structured-cloned into
   a dynamic Worker's `env`. The shape that works is one `ctx.exports` loopback
   binding (`src/sandbox-host.ts`) whose single method returns the stubs. Three
   further questions were measured before the design was committed to:
   re-entrancy into the awaiting DO works, `RpcTarget`s built in the DO survive
   two hops, and a `WorkerEntrypoint`'s `env`/`ctx` are not RPC-reachable.
2. **An un-awaited `ctx` call is silently discarded**, and a real model turn is
   what found it — glm-4.7 wrote `ctx.log.info(...)` with no `await` and got
   `hostLog: []`. The `run_js` description now says every `ctx` call must be
   awaited. Same family as feat-014's returned `Map`: a wrong answer wearing a
   right one's clothes.

**The one thing to carry forward from feat-013, now load-bearing for `run_js`:**
a model emits a whole plan as **one batch of tool calls in one assistant
message**, and pi's loop executes a batch under `Promise.all` unless some tool
in it sets `executionMode: "sequential"`. Every file tool sets it, and `run_js`
does too. In feat-014 that was a forward-looking choice; feat-015's `ctx.fs`
reaches the same `FileStore` the file tools write to, so it is now the same
shared-resource argument the seven of them make. Do not relax it. `echo` sets nothing, which is harmless and is
asserted as such rather than rounded off.

**The one thing to carry forward from feat-014:** the dangerous failure is the
one that does not throw. `JSON.stringify(new Map(...))` returns `"{}"`, so a
returned `Map` reached the model as `ok: true, result: {}` on the first deployed
build — a wrong answer indistinguishable from a right one, and invisible to code
review. It was found by probing the deployed sandbox, which is what
`POST /thread/:id/run` exists for. Probe before trusting; the probes cost no
model tokens.

**The one thing to carry forward from feat-008 that is not about feat-008:**
instance identity is now on every socket frame — `instance.id` (in memory
only), `boots` (a `meta` row only the constructor increments), `ageMs` and
`sockets`. Any future claim about a Durable Object's lifetime can be checked
against those rather than asserted. Reading them over HTTP is self-defeating,
because the request constructs the object it is asking about.

**Deployed state, for whoever picks this up:**
`https://serverless-agent-runtime.saarthak-yadav.workers.dev`, secrets
`AGENT_SHARED_SECRET` and `ZAI_API_KEY` both set. Every route except `/health`
needs `x-agent-secret: <AGENT_SHARED_SECRET>`; the value is in `.dev.vars`
locally. **Deploys do not take effect atomically** — for ~3 minutes after
`wrangler deploy`, roughly 1 request in 6 was still served by the previous
version even though `wrangler deployments list` said 100%. Set secrets before
deploying code that depends on them, not after. feat-008 saw the same thing
again — 8/12 upgrades on the new version immediately after deploy, 12/12 after
45 s — and now has a cheap way to check it: connect a socket and look at
whether the `attached` frame carries a field the new version added.
