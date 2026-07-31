# Session Handoff

What the next session needs and nothing else. The narrative — how each feature
was built, what it measured, what it deliberately did not establish — is in
`docs/history/sessions.md`, which nothing reads at startup.

## Current objective

A coding agent that runs entirely in a Cloudflare Durable Object — no VM, no
container — with a SQLite+R2 filesystem and model-written JS in per-request
isolates instead of bash.

**M0 through M3 are complete; M4 has begun.** feat-001 → feat-018 are `done`.
The agent loop runs in the DO, the conversation persists in its SQLite and
survives both a restart and a real eviction, the filesystem routes inline or to
R2 on a measured threshold, glob and grep are hand-written, seven file tools plus
`run_js` are exposed to the model, the sandbox reaches the host only through
`ctx.fs` / `ctx.http` / `ctx.log` with the tenant id bound at DO construction,
and every execution is bounded in CPU, in wall clock and in output size.
`bun run evals` measures all of it against the deployed Worker, over a
fifteen-task suite that discriminates.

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
| feat-017 Eval harness | **done** | `docs/evidence/feat-017.md` |
| feat-018 Eval task suite | **done** | `docs/evidence/feat-018.md` |
| **feat-019 The comparison (T4.3)** ⭐ | **next** | — |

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

## Recommended next step — feat-019 (T4.3, the comparison) ⭐

The instrument and the tasks both exist. feat-019 runs the same fifteen tasks
under **two arms** — A, the curated tool surface; B, `run_js` alone with a raw fs
API — across three model tiers at k=3, and reports the real numbers whether or
not they support the hypothesis. **Arm B does not exist yet**; building it is the
first half of the feature. `SuiteResult.arm` is already `"tools"` and needs the
second value.

Four things it must not rediscover the hard way:

- **`glm-4.5-air` does not pin.** z.ai serves `glm-4.7` for it silently, without
  an error, while listing the id in its own `/models` (feat-017). **T4.3's model
  list is wrong as written.** `glm-4.5` pins and is the natural replacement, but
  that choice is feat-019's to take and record.
- **The sweep costs more than the old estimate.** feat-018 measured **11 744
  tokens and 22.2 s per run** on the real tasks, against feat-017's 6 533 and
  7.8 s on three light samples. 270 runs ≈ **3.2 M tokens and ~100 minutes**, of
  which ~33 minutes is the `glm-4.7` tier alone — published concurrency 1, so
  strictly sequential.
- **Three of the suite's four discriminating tasks fail on one thing**, a dropped
  trailing newline (`split-manifest`, `prune-and-index`, `recover-broken-input`).
  "Arm A scored 12/15" is not twelve independent competences. `docs/evidence/feat-018.md` §6.
- **Count `turn-failed` separately from wrong answers.** One `bulk-series` run
  died at 127 169 ms with `error: Network connection lost.`, 0 tokens. It costs
  the task a point and the run still exits 0, correctly — only `harness-failed`
  invalidates a measurement.

Read `evals/types.ts` before touching a task. The eleven assertion types are
documented there; an unknown `assert` is a **load error**, not an ignored line,
because a checker that silently asserts less than its author wrote presents as a
task that always passes.

## What feat-018 fixed in place, and must not be undone

- **No eval task names a tool or a model**, in its prompt or its checker — each
  runs under both arms and arm B has one tool. `tool_used` and
  `tool_error_then_success` both take a tool name and are unused; `no_tool_errors`
  was removed from feat-017's two samples because only arm A's file tools throw
  (a `run_js` failure is `ok: false` and never sets `isError`), so it could only
  subtract points from arm A. `no_truncated_results` survives on `bulk-series`
  alone. `test/eval-tasks.test.ts` enforces all of this; each gate was broken and
  watched to fail.
- **T4.2's recovery task is settled from the end state**, because
  `tool_error_then_success` names a tool *and* would not fire in arm B anyway.
  `100-recover-broken-input` breaks the obvious first attempt three ways instead.
- **Every ground truth is recomputed from the committed seed** by that test,
  which also proves no scored task passes on a thread the agent never touched.
- **The failing tasks stay failing**, and `070-split-manifest`'s prompt ambiguity
  was deliberately left in. `docs/evidence/feat-018.md` §6 has the reasoning.

## What feat-017 measured, and the one thing it invalidated

Two entries in `docs/DECISIONS.md`, verbatim output in `docs/evidence/feat-017.md`.

**`bun run evals` works and is honest about what it is a table of.** 3 tasks ×
k=3 = 9 runs against deployed `69f380bd-5c12-44f7-96c8-a9aadac62599`, 70.2 s
wall, 58 794 tokens, both scored tasks 3/3, negative control 0/3 (`xfail`),
exit 0.

- **z.ai aliases `glm-4.5-air` to `glm-4.7`, silently — so T4.3's model list is
  wrong as written.** The id is listed by the endpoint's own `GET /models`, is
  accepted without error, and answers as something else. Reproduced three times,
  on both transports. An id that is genuinely unknown is refused with code 1211;
  one outside the plan with code 1113; this one with neither. **`glm-4.5` pins**
  and is the natural replacement, but choosing it is feat-019's decision to take
  and record, not something to do quietly here.
- **The harness reads the served model back on every run and fails loudly.**
  `WireEvent`'s `done` carries `ServedModel { requested, served[], pinned }`,
  collected per assistant message. Proven in situ: a `glm-4.5-air` run printed
  `!! served glm-4.7` and exited 1. **The row still read `pass`** — the task
  succeeded and the *measurement* was invalid, and the harness keeps those apart.
  pi-ai sets `responseModel` only on a mismatch, so "absent means echoed" is safe
  only because `scripts/model-probe.ts` measured that z.ai sends the field at all.
- **`k` repetitions are the unit of measurement, not single runs.** Default
  `k = 3`, `--k` overrides, every table prints its `k` and its `n`. **feat-019 at
  k=3 is 270 runs, not 90.**
- **Concurrency is per model and one tier is 1.** `MODEL_CONCURRENCY` holds
  z.ai's **published** limits — 5 / 1 / 10 — and says in the code that they are
  published rather than measured. At glm-4.7's limit of 1 the runner is
  sequential whatever it is asked for, so that arm costs the *sum* of its turns:
  ~7.8 s per run here, so ~12 minutes of provider time per 90-run arm on that
  tier alone.
- **Cost is tokens.** No dollar column, no computed estimate; a unit test asserts
  no `$` appears in the table. Unchanged from the standing decision.
- **Deploys are not atomic, now with a ratio.** `/health` reports the
  `version_metadata` id (new binding). Right after deploying, **23 of 25 requests
  returned the new version and 2 did not**; 25/25 twenty seconds later. The eval
  run was gated on a clean 25/25.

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
14. **The served model is read back, and a mismatch is an error rather than a
    note.** A measured alias already exists on this provider. Do not soften
    `bun run evals`'s non-zero exit into a warning, and do not merge "the task
    failed" with "the measurement is invalid" — the alias run passed its checker.
15. **A fresh thread per eval *run*, not per task.** The Durable Object *is* the
    state, so a second run in the same thread starts with the first run's files
    written and its transcript in context. Thread ids are
    `eval-<task>-r<n>-<stamp>`; a unit test asserts the three dimensions cannot
    collide.
16. **Seeding and reading back never go through the sandbox.**
    `POST /thread/:id/seed` and `GET /thread/:id/file` touch `FileStore` directly.
    Seeding via `run_js` would make a sandbox regression present as every task
    failing its checker rather than as a broken setup.
17. **`900-negative-control.json` stays, and does not get easier.** `bun run
    evals` exits non-zero if it ever passes. Both that guard and the model guard
    were broken on purpose and watched to fire.
18. **`bun run evals` refuses `localhost` outright.** An eval run is nothing but
    evidence, and this repo measured the same SSE stream at 15 483 B locally
    against 201 B deployed.
19. **Write the checker, commit it, then run it.** A task that fails is a result,
    not a bug. Three of feat-018's fifteen fail on a dropped trailing newline and
    are kept exactly as written. Every edit made after seeing a failure runs in
    the same direction, and a suite tuned until the agent looks good is not an
    instrument — it is the thing feat-019's headline would be resting on.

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
`69f380bd-5c12-44f7-96c8-a9aadac62599`. **`/health` now reports the version it is
serving** — poll it after a deploy instead of guessing at the propagation
window. Every route except `/health` needs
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
| `bun run evals` | **yes** | you change `evals/`, the tool surface, or the DO's turn |
| `bun scripts/model-probe.ts` | **yes**, a few | before any sweep, and whenever a model id changes |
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

**Token spend is tracked, not a risk.** feat-019's **270** runs per sweep against
GLM (15 tasks × 2 arms × 3 tiers × k=3 — feat-017 settled that k, not 1, is the
unit) do not gate anything — the z.ai coding plan is generous, so do not scope work
down to save tokens. Keep **recording** spend anyway: tokens per task are an eval
result, not an accounting line, and feat-017's runner is where it lands.
**feat-018 measured the real figure on the real tasks: 11 744 tokens and 22.2 s
per run, so ~3.2 M tokens and ~100 minutes per sweep** — 1.8× the estimate taken
from feat-017's three light samples. No dollar figure — the coding plan publishes
no per-token rates, and a zero would read as a measured zero.
