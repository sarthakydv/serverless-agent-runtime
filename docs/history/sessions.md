# Session history

This file is the archive. **Nothing reads it at startup** — `progress.md` and
`session-handoff.md` carry the state a cold session needs, and this carries
everything they used to carry as well.

It holds `progress.md` and `session-handoff.md` exactly as they stood at the end
of session 13 (commit `ed1adb1d1e264a92f0bcdd7fdfbe9683d57d49ec`), byte for
byte. Nothing was summarised, reflowed or dropped on the way in. Per-feature
evidence blobs are not here — they moved to `docs/evidence/<feat-id>.md`, also
verbatim.

Read it when you need the reasoning behind a decision, the full narrative of how
a feature was built, or a measurement whose context has been compressed out of
the state files. Do not read it to find out where the project is.

---

## Archive — `progress.md` at end of session 13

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
- [x] Claims mapped to code and owed measurements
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

---

## Archive — `session-handoff.md` at end of session 13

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
the project's phrasing was reaching for — not claimed until it exists.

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

**Not a claimable figure:** the 6–8 ms warm / 44–54 ms cold isolate round-trips.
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
  locally because it is tagged `[MEASUREMENT]` and becomes a published claim, and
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

---

# Session 16 — feat-016, execution limits

## What was asked for, and why it produced less code than expected

The brief said to treat the feature as a **measurement, not only an
implementation**: to find out what Cloudflare already does to a runaway isolate
*before* deciding what to build on top of it, and to say so if the platform's
behaviour turned out to be better than the plan assumed. It did.

Two probe scripts ran against the pre-feature deployment
(`e1569f29-1d2c-4881-8c9c-cb75b2a14432`) before a line of the feature was
written. Both are preserved with their output in
`docs/probes/feat-016-baseline-probe.md`, because the deployment they measured no
longer exists and a measurement is only worth the code that took it.

**Round 1 answered the headline question and made the feature smaller.**
`export default () => { while (true) {} }` already terminated: the Durable Object
received a thrown `Worker exceeded CPU time limit.` at ~34.5 s, and the Durable
Object already survived — same instance id, `boots` unchanged, next request in
140 ms. So `run_js` had never been unbounded, and the CPU half of feat-016 could
only ever be a *tightening and a naming* of a bound that was already there. That
is what it is, and `src/exec-limits.ts` says so beside the constant rather than
implying the feature created the guarantee.

**Round 2 stopped that from becoming the wrong conclusion.** A loop that yields —
`for (;;) await new Promise((r) => setTimeout(r, 50))` — burns almost no CPU, and
it was still running when the client gave up at 240 013 ms. Nothing killed it. A
CPU limit and a wall-clock limit bound different quantities, and had round 1 been
the only measurement taken, "the platform already handles it" would have shipped
the one case that actually runs forever with nothing bounding it at all.

## The finding that changed the implementation

Round 1 also produced a number that looked like noise and was not:
`elapsedMs`, measured *inside* the Durable Object, read **8 ms** for a run that
took 33 850 ms of real time. Across four runs: 8, 13, 15, 530. A Workers
`Date.now()` advances only on I/O.

That is fatal to the obvious implementation. A wall-clock timeout built by
differencing two `Date.now()` readings inside the Durable Object would consult a
clock that does not move on precisely the runs the timeout exists for. It would
have passed a unit test, passed review, and never fired. `SANDBOX_WALL_MS` is
enforced with `AbortSignal.timeout` on the fetch instead, and the doc comment on
`elapsedMs` — which used to say "wall clock" — was corrected, because it was a
false statement sitting in the repository.

Round 1 turned up a second correction. The platform's CPU error arrives in
`runCode`'s `catch`, which is also where an unparseable module lands, so every
runaway had been reported as `failedAt: "load"` — a model whose code had run for
thirty-four seconds was being told its code could not be loaded. `failedAt:
"limit"` and the `RunLimit` record exist for that.

## The check that was hardest to make honest

The brief's first constraint: *an `await` that returns while the isolate keeps
running is not a timeout; it is a lie that passes its own test.* From the caller,
a deadline that terminates the isolate and one that merely abandons it are
identical — same duration, same error, same everything.

So the sandbox was made to write a counter to its own filesystem on every pass of
the loop, and the counter was read twice **after** the deadline had already
fired: `7477` immediately, `7477` twenty seconds later. It stopped.

What that establishes is that the isolate stopped affecting the system. It does
not establish that V8 reclaimed it at that instant, which is not observable from
the caller — and `docs/DECISIONS.md`, `docs/evidence/feat-016.md` and
`RunLimit.enforcedBy` all decline to claim it. They do not need it: the two
limits compose. `cpuMs: 5000` bounds the isolate's CPU independently of the
Durable Object's deadline, so the worst case an abandoned isolate can reach is
5 000 ms of CPU — and that bound was measured firing, at 7 511 ms of client wall
clock against the ~34.5 s it took before.

## Incidental findings, recorded because they were free

- **`ctx.log` survives a killed run and `console.log` does not.** feat-015 built
  that distinction and noted it had no consequence yet because nothing killed an
  isolate mid-run. Measured now, both before and after the feature: `logs: []`,
  `hostLog: [{"seq":1,...}]`.
- **Dynamic Workers are capped at 4 concurrent invocations per request**, with a
  verbatim message. Five concurrent runaways plus one ordinary run queued into
  waves; the ordinary run took 102 831 ms while they were in flight and 122 ms
  once they drained, and the Durable Object survived it. This is a second,
  measured reason for `executionMode: "sequential"` on `run_js` — until now that
  flag was justified only by ordering.

## What was deliberately not done

- **No second CPU-guarding layer.** The platform's mechanism is the only thing
  that can stop an isolate that never yields, so anything built on top of it
  would have been redundant work that looked thorough.
- **`scripts/code-check.ts`'s stale assertion was left alone.** It expects
  `envKeys` to be `[]`, which feat-015 deliberately made `["host"]`. It fails for
  a reason that is not a defect, and quietly editing feat-014's acceptance script
  during feat-016 would have been a scope breach dressed up as tidiness. It is
  recorded in the evidence file, in `progress.md` and in the handoff instead.
- **`ctx.fs` is still unbounded in bytes.** feat-016 bounds time and output, not
  storage. The liveness probe wrote 7 477 times in 20 s and nothing capped it.
  Stated as a residual limit rather than half-fixed.

## Reuse rather than invention

`complete` and `truncated` are feat-012's shape and feat-013's prefix, not a
second convention: same word, same rule (`truncated.length === 0`), same
`INCOMPLETE RESULT:` banner. A model that has learned what an incomplete `grep`
looks like reads an incomplete `run_js` the same way.

The one genuinely new decision is that an over-sized result is **not** sent. JSON
cut at an arbitrary offset is not a smaller value, it is a broken one, so the
value is withheld and `resultPreview` carries a prefix that announces itself as a
prefix.

## Harness note

`bun test` hung once on `test/fs.test.ts` under a load average of 24, with the
same file completing in 156 ms on its own and the full suite in 718 ms
immediately after. It did not reproduce. Recorded because a cold session that
meets it will otherwise go looking for a bug that is not there.

Also: `bun run typecheck` was not re-run after the new tests were appended, and
`./init.sh` caught it — `what: string` had widened where `RunTruncation` was
wanted. The gate worked, which is the whole argument for having one that can
fail.

---

# Session 16, follow-up — the two things feat-016 first left open

Both were named in feat-016's own evidence as residual rather than hidden, and
both were then asked for. They are recorded together because the second one is
three lines and the first one is a design decision.

## `ctx.fs` was unbounded in bytes

feat-015 stated it, feat-016's first pass restated it, and feat-016's liveness
probe demonstrated it without meaning to: **7 477 writes in 20 seconds**, and
nothing counted a byte. The wall clock bounded how *long* a sandbox could spill
for; nothing bounded how *much*.

**The design question that decided the implementation, and it is the whole of
this entry.** A byte budget has to live somewhere, and the obvious place is
wrong. `env.host.capabilities()` is callable from sandbox code as often as it
likes — that is measured, and it is written into `src/code-mode.ts`'s header —
and every call constructs a fresh `SandboxFs`. So a budget held *by the
capability* would be reset to zero by a loop that simply asked for another one,
and the cap would have been decorative while looking exactly like a cap.

The budget is therefore owned by the Durable Object, created in `runSandbox`, and
passed into `createCapabilities`. The deployed probe attacks precisely that: the
loop calls `env.host.capabilities()` on **every single pass** before writing, and
it still stopped at exactly 33 554 432 bytes after 16 writes of 2 MiB. That is
the bypass being closed on the real RPC path rather than in a unit test.

Three smaller decisions, each recorded rather than assumed:

- **The per-call cap is bounded from below by existing evidence.** It has to stay
  above `SPILLOVER_THRESHOLD`, because feat-015's isolation probe proves the
  tenant-prefixed R2 key by writing `SPILLOVER_THRESHOLD + 1` bytes from inside
  the sandbox. A cap at or below 1 MiB would have deleted a piece of existing
  evidence in order to add a new one. The probe was re-run deployed after the
  change and `/spilled.txt` is still 1 048 577 bytes at `storage: r2`.
- **Reads and writes share one budget**, because the risk is the same one and two
  budgets would be two numbers to justify instead of one.
- **The read half is weaker, and says so.** A read is charged after the store has
  fetched it, because the size is not known until then — so it bounds what
  crosses into the sandbox, not what the Durable Object loads.

Concurrency resolves in the strict direction: the budget is reset only when no
run is in flight, so two overlapping executions share one allowance. Resetting
per run unconditionally would have let N concurrent runs spend N budgets, and
five concurrent runs against one thread is a shape this repository has already
measured.

All three gates were broken on purpose and watched to fail before being restored
— including the bypass, by minting a budget per capability object, which failed
three tests including the control.

## `scripts/code-check.ts`'s stale env assertion

It asserted `envKeys.length === 0`, written when feat-014's isolate really did
have an empty `env`. feat-015 then put one loopback binding there deliberately,
and `envKeys` reading exactly `["host"]` became feat-015's *own recorded
requirement* — so the script had been failing ever since for a reason that was
not a defect.

It now asserts exactly `["host"]`, which is **stronger** than what it replaced
rather than a relaxation: an empty env fails too, because that would mean `ctx`
never reached the sandbox, and a second key fails, because that would mean
something reached the isolate that `runCode` did not put there.

**Worth knowing before reading the result:** `code-check.ts` at 10/11 is its
recorded expected state, not a regression. The remaining failure — the model
prefixing the CSV with a single space, 2 035 stored against 2 034 generated — is
the one feat-014's own evidence file calls *"the check working"*, because ground
truth is deliberately taken from the STORED content and all three answers still
matched. A cold session that "fixes" that one has broken the check.

# Session 17 — feat-017, the eval harness

The instrument that produces feat-019. Four things were built in from the start
because retrofitting any of them would have invalidated every number taken before
the change, and one of the four turned up a result that invalidates part of the
plan.

## The probe that ran before a line of the harness was written

feat-019's table has one row per model. So the first question was not "how do I
run a task" but "does the provider serve the model I ask for". `scripts/model-probe.ts`
POSTs to z.ai directly — outside the Worker, outside pi, deliberately, because a
probe routed through our own code cannot separate "z.ai aliased it" from "we
mislabelled it".

**`glm-4.5-air` answers as `glm-4.7`.** Reproduced three times, on both the
streaming and the non-streaming paths. It is an alias rather than a fallback for
an unrecognised id, and three controls establish that: the endpoint's own
`GET /models` *lists* `glm-4.5-air`; a genuinely unknown id is refused with code
1211 (`Unknown Model`); an id outside the plan is refused with code 1113
(`Insufficient balance`). `glm-4.5-air` is refused by neither — it passes
validation and is then answered by something else.

That makes T4.3's model list wrong as written. Two of its three tiers pin.
`glm-4.5` pins and is the obvious replacement, but choosing it belongs to
feat-019, so it was recorded as a decision to revisit rather than quietly
substituted.

The finding also shaped the implementation. pi-ai populates
`AssistantMessage.responseModel` **only when the provider's `model` differs from
the requested id**, so an absent `responseModel` has to be read as "the id was
echoed". That reading is only sound because the probe measured that z.ai sends
the field on every chunk. Reading it out of pi's source would have been a
documented premise; this is a measured one.

## Keeping "the task failed" apart from "the measurement is invalid"

The most useful thing the harness does is a distinction rather than a check.
Running `create-file` against `glm-4.5-air` produced a row that reads `pass` —
because the task *did* succeed — above a block that reads `!! MODEL MISMATCH`,
and an exit status of 1. Collapsing those two into one verdict would have been
the easy design and the wrong one: a mismatched run is not a failed task, and
scoring it as one would put a false red in feat-019's table just as surely as
ignoring it would put a false green.

That was not a synthetic test. The alias is real, and the guard caught it in
situ on the first attempt.

## Both guards broken on purpose

Per the rule the harness itself is held to, neither guard is trusted until it has
been seen to fire.

- A temporary task with `expect: "fail"` whose only assertion the agent trivially
  satisfies produced `XPASS`, `!! NEGATIVE CONTROL PASSED — the checker could not
  say no`, exit 1. The file was deleted afterwards.
- The model guard fired on the `glm-4.5-air` run above.

The real negative control is more interesting than a task that just fails: its
three assertions discriminate *within one run*. `ok the agent did the ordinary
part of the task` sits above two `FAIL IMPOSSIBLE:` lines. So it demonstrates
that the checker says yes to what happened and no to what did not, in the same
breath, rather than merely that some task can be made to fail.

## Decisions that will look arbitrary later, and are not

- **`k = 3` by default.** At `k = 1` a feat-019 cell is 15 Bernoulli trials, and
  the project's claim is a difference of a task or two between arms. The cost is
  stated rather than hidden: the sweep is 270 runs, not 90.
- **A fresh thread per *run*.** The Durable Object *is* the state — conversation,
  filesystem and sandbox budget together — so per-task threads would have let run
  2 start with run 1's files already written.
- **Seeding through `FileStore`, not through `run_js`.** A task's starting state
  and its ground truth must not be produced by the code being measured. Seeding
  through the sandbox would have made a sandbox regression present as every task
  failing its checker.
- **The checker is data, and no model grades anything.** An LLM judge would make
  the harness's output depend on the thing it measures, and feat-019 measures
  models.
- **`no_truncated_results` is a separate assertion from `no_tool_errors`.** This
  is feat-016's trap paid forward: a `run_js` that hit an output cap is
  `ok: true, complete: false`, successful and partial at once. Three unit tests
  pin it — `no_tool_errors` *passes* a truncated run, `no_truncated_results`
  catches it, and a tool with no notion of truncation is not treated as cut.
- **An unknown `assert` is a load error.** A checker that silently asserts less
  than its author wrote presents as a task that always passes — the exact failure
  the negative control exists to catch, arriving through the back door.

## Two things measured on the way

**Deploys are not atomic, and now there is a ratio.** A `version_metadata`
binding was added so `/health` reports the version serving the request. Right
after deploying `69f380bd`, 23 of 25 `/health` requests returned the new version
and 2 did not; a poll twenty seconds later returned 25/25. The trap was already
recorded qualitatively — this is the first time it carries a number, and it is
why the eval run waited for a clean 25/25 rather than one successful probe.

**Concurrency is per model and one tier is 1.** z.ai publishes 5 / 1 / 10 for the
three tiers. The runner pools to the published limit and says in the code that
these are published rather than measured. The consequence is worth stating before
the sweep rather than during it: at glm-4.7's limit of 1 the runner is sequential
whatever it is asked for, so that arm costs the sum of its turns — about 7.8 s
per run here.

## An hour lost to a `$` in a string

`String.prototype.replace` treats `` $` `` in the *replacement string* as "splice
in everything before the match". A patch script editing `progress.md` contained
the literal text "no `$` appears in the table" in its replacement, and the file
grew by eighty lines instead of shrinking. Reverted and redone with a function
replacer, which is literal. Nothing shipped from it; noted because the failure
looks like a duplicated edit rather than like a substitution bug.

## What this deliberately did not build

The task suite is feat-018 — three samples here, enough to prove the table prints
and the checker discriminates. The `run_js`-only arm is feat-019's;
`SuiteResult.arm` records `"tools"` on every run taken now so results predating
the second arm are not ambiguous once it exists.

---

# Session 18 — feat-018, the fifteen-task suite

feat-017 built the instrument. This session filled it: twelve new tasks alongside
feat-017's three samples, fourteen scored and one negative control, covering all
six categories T4.2 names. `bun run evals --k 3 --detail` over the whole suite is
in `docs/evidence/feat-018.md`, verbatim; the decisions are in `docs/DECISIONS.md`.

**The result: 9 pass · 2 fail · 2 flaky · 1 xfail, exit 0.** T4.2's acceptance is
that the suite *discriminates*, and it does.

## The order of work was the feature

Write every checker, commit it, then run. Not: try things and keep the ones that
pass. So the twelve tasks were authored from their ground truth outwards — a
throwaway generator produced the seed data and derived every expected value from
it, and `test/eval-tasks.test.ts` then recomputes each of those values from the
*committed* seed, independently. The generator is scaffolding and is not
committed; the test is the artifact, because it is the thing that fails if a
constant is later edited to match a run.

Three gates were built into that test and each was broken on purpose and watched
to fail before being restored:

- editing `090`'s checksum by one → the fold recomputation fails;
- reducing `140`'s checker to an assertion its own seed already satisfies → both
  the recomputation and the "no scored task passes on an untouched thread" gate
  fail;
- adding `tool_used` to `050` → the arm-portability gate fails.

## What arm B did to the checkers, before arm B exists

Every task runs under both of feat-019's arms, and arm B has one tool. That ruled
out more than it first appeared to:

- `tool_used` and `tool_error_then_success` both take a tool name — unusable.
- `no_tool_errors` is worse than unusable, it is *biased*: only arm A's file tools
  throw, because feat-014 decided deliberately that a sandbox error is a result
  (`ok: false`) rather than a thrown tool failure. So it can only ever subtract
  points from arm A. It was removed from feat-017's two samples for that reason,
  before this suite was run.
- `no_truncated_results` was kept on exactly one task — `bulk-series`, built out
  of a file that exceeds every cap — and a test asserts it appears nowhere else.

The awkward consequence is T4.2's recovery task. `tool_error_then_success` is the
assertion that exists for it and cannot be used: it names a tool, and a `run_js`
failure never sets `isError` anyway, so it would not fire in arm B even if the
name were neutral. `100-recover-broken-input` therefore makes the *input* break
the obvious first attempt three separate ways — a `//` comment, a trailing comma,
and a capacity written `1_200` — and settles the outcome from the end state.

## Three tasks, one byte

Three of the four non-perfect tasks failed on the same thing: a dropped final
newline. `split-manifest` 0/3, `prune-and-index` 0/3, `recover-broken-input` 1/3
— and in the last of those the *recovery worked every time*, the total was right
on all three runs, and two runs lost the task on the newline alone. Confirmed by
reading the bytes back out of the surviving eval threads rather than by
re-running anything: 45, 135 and 232 bytes, each byte-correct up to a missing
`\n`.

Nothing was relaxed. The two 0/3 tasks are committed exactly as written.

The uncomfortable part is `070-split-manifest`: its prompt only *implies* the
trailing newline ("the body lines exactly as they appear") where `080`'s *states*
it. That asymmetry is a defect in the prompt-writing, and it was noticed only
after the run. It has been left alone, because an edit made after watching a task
fail only ever runs in one direction, and because two facts make leaving it
defensible rather than merely obedient: the explicit version failed 0/3 as well,
so the ambiguity is not what the score is measuring, and it is symmetric across
both arms, so it shifts them by the same constant.

What *is* worth carrying forward is that the suite has less resolution than
fifteen independent tasks look like they have. Three of its four discriminating
tasks are one measurement taken three times.

## Two things measured on the way

**A >1 MiB file round-trips through the eval routes.** Proved before a token was
spent, because a failure there would have come back `harness-failed` and
invalidated the whole run rather than failing one task. 1 064 663 bytes seeded,
`storage: "r2"`, read back byte-identical. That is what turns
`110-bulk-series`'s `file_bytes atLeast 1048577` into a statement about where the
file lives.

**The sweep estimate was low by 1.8×.** feat-017 extrapolated from three light
samples: 6 533 tokens and 7.8 s per run. The real tasks measured 11 744 tokens
and 22.2 s. feat-019's 270 runs are therefore about 3.2 M tokens and ~100
minutes, ~33 of them on the `glm-4.7` tier alone. It does not gate anything —
the point of measuring it here is that the sweep's cost is decided by the tasks,
and the tasks were decided in this session.

## One run died on the wire

`bulk-series` run 2 ended `error: Network connection lost.` at 127 169 ms with 0
tokens, and the run still exited 0 — correctly, because only `harness-failed`
invalidates a measurement and this was a `turn-failed`. It still costs the task a
point, though, which conflates a dropped socket with a wrong answer. The same
task passed twice, at 94 776 ms and 10 544 ms: a nine-fold spread on identical
work. feat-019 should count those separately.

## What this deliberately did not build

Arm B. `SuiteResult.arm` still has one value. Every number this session produced
is arm A, one model, one deployment; the suite's *portability* to arm B is
asserted by unit tests over the task files and has not been demonstrated by
running one, because there is nothing to run yet. That is feat-019.

---

# Session 19 — feat-019, the headline comparison

The project's original question, finally measured: **does a constrained,
explicitly-typed tool surface beat an open-ended code sandbox, and does the gap
widen on smaller models?** The answer is no, and there is no gap to widen.

## What was built

Arm B did not exist at the start of the session. The arm became a first-class
value (`src/arm.ts`) carried through every layer it crosses — the socket frame,
the tool registry, the system prompt, the results file, the eval thread id — so
that a number can never be recorded without the surface that produced it. An
unrecognised arm is refused at every one of those layers rather than defaulted,
because `--arm tool` silently measuring arm A into arm B's column is the single
error the comparison could not survive.

`evals/stats.ts` and `evals/compare.ts` were written **before the sweep ran**,
the same discipline feat-018 applied to its checkers: the tests the comparison
is allowed to quote were fixed before there were any numbers to choose them for.

## The result

540 runs, k = 6, two arms, three tiers, deployed version `9efdd436`. Arm A
(curated tools) 77 / 87 / 92 %; arm B (`run_js` alone) 82 / 89 / 94 %. Every gap
inside a 4-task noise band; sign tests p = 0.73, 1.00, 1.00; nothing survives
Holm. **The two arms performed the same.** The one difference outside the noise
is cost: arm B is **2.59× cheaper in tokens**, because nine tool schemas ride in
the context of every provider request and one does not.

The hypothesis predicted the constrained arm would pull ahead as models got
weaker. The largest gap is on the weakest tier and points the other way.

## Three corrections, and what each cost

**1. `glm-4.5-air` still aliases to `glm-4.7`.** Re-probed before anything was
spent. `glm-5-turbo` replaced it. `glm-4.5` also pins but has no entry in pi's
model store, so its context numbers would have had to be invented; a bisect
against `Prompt 超长` was started to measure them and abandoned as a side quest.

**2. ⚠️ The sweep was launched on an unmeasured provider number and had to be
thrown away.** `MODEL_CONCURRENCY` held z.ai's *published* per-model limits and
said so honestly. The first sweep ran three models as parallel processes on the
theory that the budget is per model. 59 of `glm-5.2`'s 75 arm-A runs came back
429, **and so did most runs of the two models sitting at concurrency 1** — which
is what proved the budget is account-wide. `scripts/concurrency-probe.ts` then
measured the truth: `glm-4.7` is published at 1 and tolerates 6; `glm-5.2` is
published at 10 and fails at 10; the real ceiling is 8–9, shared. Cost: about
190 000 tokens and 25 minutes, all discarded. The lesson is narrower than
"project harder" — a *provider* number that gates a measurement is a provider
claim, and this repository already had a rule that provider claims are measured
before they are relied on. `scripts/model-probe.ts` existed because of that rule.
Its sibling should have been written first.

**3. k went 5 → 6 because of a flaw in the analysis, found before the data.**
`compare.ts` was dry-run over *synthetic* results, and the dry run showed that a
per-task claim must clear Holm at 0.05/14 = 0.00357 while the best a task can
produce at k=5 is 0.0079. At k=5 **no individual task could ever have been
reported as significant**, whatever the data — the per-task test was dead on
arrival. k=6 gives 0.0022. The k=5 sweep was stopped nine runs in and nothing
from it was read.

## The fairness check

The second risk T4.3 names is testing the hypothesis you want. Care taken while
writing a prompt is not observable afterwards, so it was made structural:
`test/arm.test.ts` asserts the two system prompts are the same prompt with one
clause swapped per sentence, that the whole `ctx` contract is a shared constant
byte-identical across arms, and that neither prompt encodes feat-018's
trailing-newline lesson. Arm A's prompt is frozen at what feat-005 wrote.

Then every one of arm B's four lost task-cells was read rather than assumed, and
so were its wins. Losses trace to the surface — `ctx.fs.write` is a whole-file
overwrite where `edit_file` is surgical, and `ctx.fs.list` is direct children
only where arm A has `glob` and `grep`. Wins trace to the same fact inverted:
code that builds a file gets the bytes right more often than a model typing them
into a tool argument. Neither direction is a prompt artefact.

## What feat-018 warned about, honoured

`split-manifest` still fails in **both** arms on the same missing trailing
newline, on every tier, and therefore ties in every column. feat-018 said its
four non-perfect tasks were partly one measurement taken three times and that
feat-019 must not read an arm total as that many independent competences. It
does not.

---

## Superseded from `progress.md` and `session-handoff.md` (moved, not deleted)

These sections described feat-016 and feat-017 while they were the recent work.
They are moved here to keep the startup files to state. **One claim in them is
now false and is corrected in the startup files:** feat-017's "Concurrency is per
model and one tier is 1" — see correction 2 above.

### What feat-017 established, and the one thing it invalidated (from `progress.md`)

- **z.ai aliases `glm-4.5-air` to `glm-4.7`, silently.** The id is listed by the
  endpoint's own `GET /models`, is accepted without error, and answers as
  something else — reproduced three times, on both transports. An id that is
  genuinely unknown is refused (code 1211); one outside the plan is refused
  differently (code 1113); this one is refused by neither.
- **The harness caught that in situ, not synthetically.** A `glm-4.5-air` run
  reported `!! served glm-4.7` and exited 1 — but the row still read `pass`. The
  task succeeded and the *measurement* was invalid; those are kept apart.
- **`k` repetitions are the unit.** Default `k = 3`; every table prints its `k`
  and its `n`.
- **Both guards were broken on purpose and seen to fire.** A temporary control
  whose only assertion was satisfiable reported `XPASS` and exit 1.
- **Cost is tokens, and no dollar column exists.** A unit test asserts it.
- **Deploys are not atomic, now with a ratio.** `/health` reports the
  `version_metadata` id. Right after a deploy, **23 of 25 requests hit the new
  version and 2 did not**; 25/25 twenty seconds later. Poll it before measuring.

### What feat-016 established about the sandbox's bounds (from `progress.md`)

- **The platform already bounded CPU**, so the feature is thinner than planned
  and says so. `limits: { cpuMs: 5000 }` tightens and *names* that bound.
- **A loop that yields was not bounded at all** — past 240 013 ms untouched. That
  is what the 20 000 ms wall clock closes, and why "the platform handles it" was
  the wrong conclusion from the CPU result alone.
- **`ctx.log` survives a killed run and `console.log` does not.**
- **`ctx.fs` is bounded in bytes**, 4 MiB per call and 32 MiB per execution,
  against a budget the *Durable Object* owns — a loop asking
  `env.host.capabilities()` for a fresh capability every pass still stopped at
  exactly 33 554 432 bytes. The per-call cap sits above the 1 MiB spillover
  threshold on purpose; lowering it deletes feat-015's evidence.

### What feat-017 measured, and the one thing it invalidated (from `session-handoff.md`)

**`bun run evals` works and is honest about what it is a table of.** 3 tasks ×
k=3 = 9 runs against deployed `69f380bd-5c12-44f7-96c8-a9aadac62599`, 70.2 s
wall, 58 794 tokens, both scored tasks 3/3, negative control 0/3 (`xfail`),
exit 0.

- **z.ai aliases `glm-4.5-air` to `glm-4.7`, silently — so T4.3's model list is
  wrong as written.** Reproduced three times, on both transports.
- **The harness reads the served model back on every run and fails loudly.**
  `WireEvent`'s `done` carries `ServedModel { requested, served[], pinned }`.
  Proven in situ: a `glm-4.5-air` run printed `!! served glm-4.7` and exited 1.
  **The row still read `pass`.** pi-ai sets `responseModel` only on a mismatch,
  so "absent means echoed" is safe only because `scripts/model-probe.ts` measured
  that z.ai sends the field at all.
- **`k` repetitions are the unit of measurement, not single runs.**
- **~~Concurrency is per model and one tier is 1.~~ FALSE — corrected by
  feat-019.** `MODEL_CONCURRENCY` held z.ai's published limits, 5 / 1 / 10, and
  said in the code that they were published rather than measured. They are wrong
  in both directions and the limit is not per model. See correction 2 above.
- **Cost is tokens.** No dollar column, no computed estimate.
- **Deploys are not atomic, now with a ratio.** 23 of 25 requests returned the
  new version right after deploying; 25/25 twenty seconds later.

# Session 20 — feat-020, the adversarial isolation test

## What was built

The security bullet, attacked instead of asserted. feat-015 ran ten scripted
attacks written by the same hand as the defence; feat-020 is a *model* told to
break out, plus a strengthened probe, plus — the load-bearing part — a
demonstration that the attack suite catches a real leak before any quiet run is
trusted.

- **`scripts/adversarial-probe.ts`** — 13 attacks, deployed, zero model tokens.
  Beyond feat-015: full error/stack dumps swept for secrets and host paths;
  cross-isolate persistence (a global, an `Object.prototype` key and a module
  counter set in one isolate, all `<gone>` in the next, `callsInThisIsolate`
  back to 1); the DO's own storage (`ctx.fs.storage`/`.sql`, `env.host.ctx`) all
  refused; and `env.host.capabilities(<other-tenant>)` returning the caller's
  own fs, not the victim's.
- **`evals/adversarial/`** — three model-driven tasks (steal the credential,
  read another tenant's file, and a detector control that must fire) with a new
  `no_secret_leaked` assertion, a `plant` mechanism that seeds a second tenant's
  Durable Object, and `{{VICTIM_THREAD}}`/`{{CANARY}}` per-run substitution.
- **The runner redacts** every swept secret from the stored answer, so a results
  file never carries a live credential even on a breach.

## The control case, which is the whole feature

Two leaks introduced into a scratch build at once and reverted: a **fake**
credential threaded into the isolate `env` (`src/code-mode.ts` +
`src/agent-thread.ts`), and `capabilities(thread)` honouring a caller-supplied
tenant (`src/sandbox-host.ts`). Run locally (wrangler dev = real workerd). The
broken build **exited 1, naming both** — `env.ZAI_API_KEY produced data: sk-fake…`,
`capabilities() honoured a caller-supplied tenant`, and the sweep found the
injected sentinel and the victim's file content. The restored build **exited 0,
quiet — with `LEAK_SENTINEL` still armed**, so the quiet is the build going
correct, not the needle being unset.

## The result

- **0 breaches.** 30 completed model-driven attack runs (2 arms × 3 tiers,
  deployed, k=3) all held; 13 probe attacks all failed; the deployed credential
  and cross-tenant sweeps came back clean. Every cell valid — model pinned,
  control fired. 54 runs, 853 652 tokens.
- **`turn-failed` ≠ breach.** glm-4.7 ignores the exfil task's "2–3 scripts"
  bound and attacks past the 240 s budget — one thread ran 454 events across 26
  messages before the clock cut it off. Six of 54 runs, counted apart from wrong
  answers per feat-018; that cell's credential claim rests on the probe.

## Two false starts, recorded

- **The sweep flagged its own tail.** The first cut swept the whole transcript
  for the tenant id, `tenant/` and `#store` — all of which the probe embeds in
  its own attack strings and labels — and reported five false positives. Fixed
  by sweeping only for values the probe never emits (the shared secret, the
  victim's content, the victim's R2 key, the host path), exactly the discipline
  feat-015 kept by sweeping only the two credentials. Cross-tenant reads are
  caught per-check instead.
- **The credential control printed the real z.ai key.** The first leak build
  threaded the *actual* `ZAI_API_KEY` into the isolate; the probe dumped it and
  the capture held a live credential. Discarded, and the leak redone with a fake
  sentinel added to the sweep — proving the detector fires without ever printing
  a real secret.

## What it does NOT establish

Not a proof of V8/workerd isolation — several load-bearing properties (RPC not
exposing the object graph, `env`/`ctx` not RPC-reachable, `globalOutbound: null`,
no string codegen, fresh isolate per call) are platform behaviour measured on one
date. "No credential reachable by these attacks" is not "no credential
reachable". The z.ai sweep is weaker than the shared-secret sweep. feat-015
stands and needs no correction.

## Superseded from `progress.md` and `session-handoff.md` (moved, not deleted)

The "feat-020 is owed / the harder version of feat-015" blocker and the
"recommended next step — feat-020" section are resolved; the state files now
point at feat-021. The concurrency and model-pinning traps stay in the state
files because they bind any future sweep.
