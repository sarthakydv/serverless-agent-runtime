# Session Handoff

What the next session needs and nothing else. The narrative — how each feature
was built, what it measured, what it deliberately did not establish — is in
`docs/history/sessions.md`, which nothing reads at startup.

## Current objective

A coding agent that runs entirely in a Cloudflare Durable Object — no VM, no
container — with a SQLite+R2 filesystem and model-written JS in per-request
isolates instead of bash.

**M0, M1, M2 and M3 are complete.** feat-001 → feat-016 are `done`. The agent
loop runs in the DO, the conversation persists in its SQLite and survives both a
restart and a real eviction, the filesystem routes inline or to R2 on a measured
threshold, glob and grep are hand-written, seven file tools plus `run_js` are
exposed to the model, the sandbox reaches the host only through `ctx.fs` /
`ctx.http` / `ctx.log` with the tenant id bound at DO construction, and every
execution is bounded in CPU, in wall clock and in output size.

**Branch:** `main`, committed. **Nothing is `in-progress`.**

## Where things stand

| Feature | Status | Evidence |
|---|---|---|
| feat-001 Worker + DO skeleton | **done** | `docs/evidence/feat-001.md` |
| feat-002 Worker Loader, local | **done** | `docs/evidence/feat-002.md` |
| feat-003 Worker Loader, deployed **[GATE]** | **done** | `docs/evidence/feat-003.md` |
| feat-004 R2 reachability | **done** | `docs/evidence/feat-004.md` |
| feat-005 Agent loop in the DO | **done** | `docs/evidence/feat-005.md` |
| feat-006 Transcript + event schema | **done** | `docs/evidence/feat-006.md` |
| feat-007 WebSocket streaming | **done** | `docs/evidence/feat-007.md` |
| feat-008 Hibernation + resume | **done** | `docs/evidence/feat-008.md` |
| feat-009 SQLite row ceiling **[MEASUREMENT]** | **done** | `docs/evidence/feat-009.md` |
| feat-010 Filesystem with R2 spillover | **done** | `docs/evidence/feat-010.md` |
| feat-011 Custom glob | **done** | `docs/evidence/feat-011.md` |
| feat-012 Custom grep | **done** | `docs/evidence/feat-012.md` |
| feat-013 File tool surface | **done** | `docs/evidence/feat-013.md` |
| feat-014 `run_js` through the Worker Loader | **done** | `docs/evidence/feat-014.md` |
| feat-015 Capability stubs + tenant binding | **done** | `docs/evidence/feat-015.md` |
| feat-016 Execution limits | **done** | `docs/evidence/feat-016.md` |
| **feat-017 Eval harness** | **next** | — |

## Startup

1. Read `AGENTS.md`.
2. Run `./init.sh` — it reports the tracker's counts, anything in flight, and the
   next available feature. **It exits non-zero if anything is broken.** As of
   session 15 that is true; before it, three of its checks could not fail.
3. Read that one feature's entry in `feature_list.json` and its task in
   `docs/TASKS.md`. **Do not read `feature_list.json` end to end.** The entry's
   `verification` field is the command that decides `done`.
4. Read this file and `progress.md`.

Nothing is outstanding on billing — Workers Paid is in place and M0 is closed.

### The harness

`./init.sh` runs `bun install`, `typecheck`, `lint`, `bun test`,
`scripts/check-feature-list.ts` and `scripts/decisions-index.ts --check`, counts
failures, and exits 1 naming each. Every gate was broken on purpose and seen to
fail before being restored — feat-016's new gates included.

- **`bun run lint` is Biome 2.5.6**, covering `scripts/` as well as `src/` and
  `test/`. The gate is `--error-on-warnings`; Biome exits 0 on warnings
  otherwise. Rules disabled and why: `docs/DECISIONS.md`, 2026-07-31.
- **`docs/DECISIONS.md`'s index is generated.** Append, then
  `bun run decisions-index`, or the next `./init.sh` fails. Never hand-edit
  between the `INDEX:BEGIN`/`INDEX:END` markers.
- **`.github/workflows/ci.yml` exists and has never run** — nothing is pushed.
- **Everything the harness needs is inside this repo.** Do not reach outside it.

## Recommended next step — feat-017 (eval harness)

M3 is closed and M4 begins. `evals/tasks/*.json`: seed files, prompt,
programmatic checker; a runner that spins a fresh thread per task and records
pass/fail, tokens and wall-clock. **Check:** `bun run evals` prints a results
table.

**One thing feat-016 hands it that a checker can get wrong.** Every `run_js`
result now carries `complete`, `truncated` and `limit`. A run that hit an output
cap is `ok: true, complete: false` — successful *and* partial. A checker reading
only `ok` scores a truncated answer as a clean pass. `usage` already rides on
every `done` event; tokens per task are an eval result, not an accounting line,
and there is no dollar figure.

## What feat-016 measured, and what it deliberately does not claim

Two entries in `docs/DECISIONS.md`, verbatim output in
`docs/evidence/feat-016.md`, and the pre-feature baseline scripts preserved in
`docs/probes/feat-016-baseline-probe.md` because the deployment they ran against
is gone.

- **The sandbox was never unbounded.** Cloudflare already killed
  `while (true) {}` with a verbatim `Worker exceeded CPU time limit.` at ~34.5 s
  and the DO already survived it. `limits: { cpuMs: 5000 }` tightens and names
  that bound rather than creating one — the feature is thinner than planned and
  says so instead of adding a layer to look thorough.
- **A loop that yields was not bounded at all**: it ran past 240 013 ms
  untouched. That gap is what `SANDBOX_WALL_MS = 20 000` closes. Without the
  second measurement the first supports the wrong conclusion.
- **"Terminated, not abandoned" is a claim about effect, and is stated as one.**
  The sandbox wrote a counter on every pass; after the deadline fired it read
  `7477`, and twenty seconds later still `7477`. That proves the isolate stopped
  affecting the system. It does **not** prove V8 reclaimed it — not observable
  from the caller, not claimed. It need not be: `cpuMs` bounds the isolate's CPU
  independently, so the worst an abandoned isolate reaches is 5 000 ms.
- **`failedAt: "load"` was wrong on every runaway** before this: the platform's
  error lands in the same `catch` as an unparseable module, so a model whose code
  had run for thirty-four seconds was told it could not be loaded.
- **`ctx.fs` is bounded in bytes now**, per call and per execution. The budget is
  owned by `AgentThread`, **not** by the capability, because
  `env.host.capabilities()` is callable from sandbox code as often as it likes
  and a per-capability budget would be reset by a loop asking for another one.
  Measured deployed with exactly that attack: 16 writes, then refused at
  33 554 432 bytes. Do not move the budget onto `SandboxFs`.

## Do not unpick

1. **`executionMode: "sequential"` on every tool that touches the filesystem.**
   Measured, not precautionary: glm-4.7 emitted seven tool calls in one assistant
   message and pi runs a batch under `Promise.all`. All seven file tools and
   `run_js` declare it. `ctx.fs` reaches the same `FileStore`, so this is now a
   correctness requirement, not a forward-looking choice.
2. **The pattern goes through `normalizePath`, exactly as a path does.** One set
   of path semantics in the repo, not two. Grep scopes itself by calling glob, so
   there is one path matcher, not a second that could disagree.
3. **Grep's result is a record, and `complete` reaches the model.** `complete` is
   exactly `skipped.length === 0 && stoppedBy.length === 0`. A wrapper that
   returned only `matches` would throw away the whole point of the feature.
4. **`LOADER.get(null, …)` stays.** A named cached isolate would collapse many
   billable Dynamic Workers into one — and would falsify "fresh isolate per call".
5. **`ctx.acceptWebSocket`, not `server.accept()`**, and `turnInFlight` stays in
   instance memory. A lock persisted in SQLite would survive as a lock nothing
   ever releases.
6. **`handleResume` is synchronous.** No `await` between reading
   `eventsSince(lastSeq)` and marking the socket live — that is what makes "no
   duplicated and no missing" a property of the code rather than of timing.
7. **A resume cursor ahead of the log is refused, not clamped.**
8. **The path cap and the spillover threshold.** `src/fs/limits.ts` carries
   feat-009's provenance beside the constant. Do not re-pick either.
9. **No substitute for the Worker Loader**, at any point, for any reason.
10. **The two execution limits are a pair, not a number.** `cpuMs` is enforced by
    the runtime and is the only thing that can stop an isolate that never yields;
    the wall clock is enforced in the DO and stops the *caller* waiting.
    `RunLimit.enforcedBy` carries which fired so nothing reads as the stronger
    claim. Do not collapse them, and do not re-implement the wall clock by
    differencing `Date.now()` — see the trap below.
11. **The `ctx.fs` byte budget lives on `AgentThread`, not on `SandboxFs`.**
    `env.host.capabilities()` is sandbox-callable and builds a fresh capability
    every time, so a budget owned by the capability is reset by a loop that asks
    for another one. Measured deployed with exactly that attack. `runSandbox`
    owns the lifetime and resets it only when nothing else is in flight, so
    concurrent runs share one allowance rather than each getting a fresh one.
12. **`MAX_FS_CALL_BYTES` must stay above `SPILLOVER_THRESHOLD`.** feat-015's
    isolation probe proves the tenant-prefixed R2 key by writing
    `SPILLOVER_THRESHOLD + 1` bytes from inside the sandbox. Lowering the per-call
    cap to 1 MiB or below deletes that evidence.
13. **`run_js`'s `complete` is feat-012's `complete`, deliberately.** Same word,
    same rule (`truncated.length === 0`), same `INCOMPLETE RESULT:` prefix as
    feat-013's file tools. One convention in this repository for "you are looking
    at a subset of the truth", not two.

## Traps carried forward

- **Verify deployed, not locally.** Local `wrangler dev` coalesced the provider
  stream into 15 483 B blocks where the deployed Worker read 201 B. Building
  against local dev will look like a bug that is not there.
- **The dangerous failure is the one that does not throw.**
  `JSON.stringify(new Map(...))` returns `"{}"`, so a returned `Map` reached the
  model as `ok: true, result: {}`. Found by probing, invisible to review.
- **An un-awaited `ctx` call is silently discarded.** A real model turn found it,
  not a test.
- **Deploys are not atomic.** ~45 s to ~3 minutes where the old version still
  serves a share of traffic. Poll a field the new version added before measuring
  anything.
- **An attack script can attack itself.** The isolation probe twice reported the
  tenant-rebind attack as succeeding, and both times the probe was wrong. A
  broken attack looks exactly like a working one. Both are recorded rather than
  quietly fixed.
- **A Workers `Date.now()` is not a wall clock.** It advances only on I/O: on
  runs the platform killed after ~34.5 s of real time, the DO's own clock moved
  8, 13, 15 and 530 ms. A timeout built by differencing it would fire on exactly
  the runs it exists for, which is to say never. `RunJsResult.elapsedMs` is the
  DO's own progress and must not be differenced to bound anything.
- **Dynamic Workers are capped at 4 concurrent invocations per request**,
  verbatim in `docs/DECISIONS.md`. Five concurrent runaways plus one ordinary run
  queued into waves and the ordinary run took 102 831 ms; it took 122 ms once
  they drained. The DO survived. This is a second, measured reason for
  `executionMode: "sequential"` on `run_js` beyond ordering.
- **Do not answer a platform question from documentation.** Measure it.
- **A check that has never failed is not known to work.** `./init.sh` was green
  for fourteen sessions while three of its checks were structurally incapable of
  failing — `cmd || echo "FAILED: …"` under `set -e` makes the command succeed.
  Break every gate you add, watch it fail, then restore it.
- **The shell here is not always the one you assume.** `init.sh` is `#!/bin/bash`,
  but an unquoted `$var` does not word-split under zsh, which has already made a
  verification loop pass vacuously in a sibling repo. Quote, and check the exit
  status you actually meant to check.

## Deployed state

`https://serverless-agent-runtime.saarthak-yadav.workers.dev`, version
`9819222c-3790-495a-875f-393d1a03b7e2`. Every route except `/health` needs
`x-agent-secret: <AGENT_SHARED_SECRET>` (value in `.dev.vars`) — or, on the `/ws`
upgrade only, the same secret offered as the subprotocol
`agent-secret.<base64url(secret)>`, because a browser cannot set a header.

**Do not paste a secret into a terminal to save a lookup.** Read it out of
`.dev.vars` at the point of use, or let a script read it — `scripts/ws-client.ts`
and `scripts/raw-ws.ts` both do, and neither accepts it as an argv value, because
argv is visible to every process on the machine. Both secrets that were exposed
have been rotated; nothing is outstanding.

## Acceptance checks — re-run only when you change the code under them

They are not a ritual, and several spend model tokens.

| Script | Costs tokens | Re-run when |
|---|---|---|
| `bun scripts/fs-check.ts <host>` | no | you change `src/fs/` |
| `bun scripts/isolation-probe.ts <host>` | no | you touch `src/sandbox.ts`, `src/sandbox-host.ts`, or `env` in `src/code-mode.ts` |
| `bun scripts/sandbox-probe.ts <host>` | no | you change the isolate harness |
| `bun scripts/tool-check.ts <host>` | **yes** | you change the tool surface |
| `bun scripts/code-check.ts <host>` | **yes** | you change `run_js` |
| `bun scripts/limits-probe.ts <host>` | no | you change `src/exec-limits.ts`, the limit paths in `runCode`, or `SandboxFs` |
| `bun scripts/ctx-fs-turn.ts <host>` | **yes** | the `run_js` description changes |
| `scripts/resume-demo.ts`, `scripts/eviction-probe.ts` | resume-demo yes | you change the resume path |

`scripts/isolation-probe.ts` exits non-zero if any attack succeeds.

The per-feature command is also on the feature itself, in `feature_list.json`'s
`verification` field — that is the field `./init.sh` requires to be non-empty.
**feat-009's is the one that cannot be run as written**, and says so in place of
a plausible-looking command: its probe route was reverted after the measurement
and is preserved in `docs/probes/feat-009-ceiling-probe.md`.

## Open risks

- **feat-020 is owed.** Every isolation attack so far was written by the same hand
  as the defence.
- **The demo recording is human-only work** and belongs to feat-021.
- **Untested and stated as untested:** fan-out under hibernation, a large replay,
  concurrent writers on one path.

**Token spend is tracked, not a risk.** feat-019's 90 runs per sweep against GLM
do not gate anything — the z.ai coding plan is generous, so do not scope work
down to save tokens. Keep **recording** spend anyway: tokens per task are an eval
result, not an accounting line, and feat-017's runner is where it lands. `usage`
already rides on every `done` event. No dollar figure — the coding plan publishes
no per-token rates, and a zero would read as a measured zero.
