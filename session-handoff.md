# Session Handoff

What the next session needs and nothing else. The narrative — how each feature
was built, what it measured, what it deliberately did not establish — is in
`docs/history/sessions.md`, which nothing reads at startup.

## Current objective

A coding agent that runs entirely in a Cloudflare Durable Object — no VM, no
container — with a SQLite+R2 filesystem and model-written JS in per-request
isolates instead of bash.

**Every milestone is complete. feat-001 → feat-021 are `done`**, including the
project's headline result — feat-021 was the last feature in this tracker.
The agent loop runs in the DO, the conversation persists in its SQLite and
survives both a restart and a real eviction, the filesystem routes inline or to
R2 on a measured threshold, glob and grep are hand-written, seven file tools plus
`run_js` are exposed to the model, the sandbox reaches the host only through
`ctx.fs` / `ctx.http` / `ctx.log` with the tenant id bound at DO construction,
and every execution is bounded in CPU, in wall clock and in output size.
`bun run evals` measures all of it against the deployed Worker over a
fifteen-task suite that discriminates, and **the headline comparison is measured
and published in the README**: no difference in pass rate was measurable at
n = 14 tasks, k = 6, and the `run_js`-only surface did the same work for 2.59×
fewer tokens. The README leads with the token result, states the tie as measured
rather than as equivalence, and **every figure in it traces to a numbered entry
in `docs/DECISIONS.md`, checked by `bun scripts/readme-check.ts` on every
`./init.sh`.**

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
| feat-019 Constrained vs open-ended **[HEADLINE]** | **done** | `docs/evidence/feat-019.md` |
| feat-020 Adversarial isolation test | **done** | `docs/evidence/feat-020.md` |
| feat-021 README, diagram, demo script | **done** | `docs/evidence/feat-021.md` |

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
`scripts/check-feature-list.ts`, `scripts/decisions-index.ts --check` and
`scripts/readme-check.ts`, counts failures, and exits 1 naming each. Every gate was broken on purpose and seen to
fail before being restored — feat-016's new gates included.

- **`bun run lint` is Biome 2.5.6**, covering `scripts/` as well as `src/` and
  `test/`. The gate is `--error-on-warnings`; Biome exits 0 on warnings
  otherwise. Rules disabled and why: `docs/DECISIONS.md`, 2026-07-31.
- **`docs/DECISIONS.md`'s index is generated.** Append, then
  `bun run decisions-index`, or the next `./init.sh` fails. Never hand-edit
  between the `INDEX:BEGIN`/`INDEX:END` markers.
- **`README.md`'s figures are checked, not trusted.** `bun scripts/readme-check.ts`
  requires every 2+-digit number in the README to appear verbatim in
  `docs/DECISIONS.md`; the eight that are arithmetic on logged figures are
  allowed one at a time, by value, with the derivation in the script. It also
  fails if the README *asserts* "the sandbox is secure" or "the arms are
  equivalent" — naming them to disown them is required and passes. Add a figure
  to the README and you must add the measurement to the log first.
- **`.github/workflows/ci.yml` exists and has never run** — nothing is pushed.
- **Everything the harness needs is inside this repo.** Do not reach outside it.

## Recommended next step — none in this tracker. Three things remain, none an agent's

**All 21 features are `done`.** A session starting cold should not go looking
for the next feature; there isn't one. What is left:

1. **Record the demo.** `docs/DEMO.md` is the script — six shots, exact commands
   in order, what each shows, measured durations, a troubleshooting table, and
   the four sentences the recording must not say. Shot 3 (close the tab
   mid-answer, reopen, watch it finish) has to be driven live by a person, which
   is exactly why feat-021 wrote the script and stopped.
2. **Publish.** Nothing has ever been pushed and CI has never executed. That is
   the repository owner's call.
3. ~~One owed fix in `public/client.html`.~~ **Done** — `docs/DECISIONS.md`
   entry `43`. The eviction verdict used to compare the `resumed` frame against
   the `attached` frame of the **same** connection, so it always read `SAME` and
   its `DIFFERENT` branch was unreachable. It now compares against the id and
   `boots` of the instance the *previous* connection saw, saved per thread in
   `localStorage`. `test/client-instance-verdict.test.ts` drives the page's real
   source and was watched to fail 6/6 against the pre-fix page. Resume itself
   was never affected — `docs/evidence/feat-008.md` stands.

## What feat-021 fixed in place, and must not be undone

- **The README's headline is the token result, not the hypothesis.** The
  hypothesis (a curated surface beats an open-ended one) was measured false;
  leading with the tie buries the finding. Lead with **2.59× fewer tokens for
  the same work**.
- **The tie is stated as measured, never as equivalence.** "No difference was
  measurable at this n", with the 4-task noise band, k = 6 and the sign tests
  alongside. `scripts/readme-check.ts` fails on the assertion "the arms are
  equivalent".
- **The isolation claim carries its deployment id.** "No credential was
  reachable by these nine attacks against deployment
  `e6bad153-bb9b-4884-9867-82e12b96ac76`" — the check requires that uuid by
  exact string, because the version-less sentence is a much stronger and false
  one.
- **The limits section is load-bearing, not decoration.** Small suite, two tasks
  flaky at k = 3, a tie is not equivalence, one account / one region / one client
  location, and the step and token caps are settings the results are stated with.
  Do not trim it to make the README read better.
- **The diagram is a file in this repo.** `docs/architecture.svg`, embedded from
  a repo-relative path. The check fails if the README ever embeds an image from
  an `http(s)` url.
- **The single portfolio line stays and history stays intact.** Rewriting the
  commit history would invalidate the SHAs `docs/DECISIONS.md` cites.
- **The client's eviction verdict is taken once per connection, on `attached`,
  against the instance the PREVIOUS connection saw.** Moving it to `resumed`, or
  comparing against `els.instance.textContent`, recreates the defect entry `43`
  fixed: two frames of one connection are the same instance by construction, so
  the comparison can only say `SAME`. `test/client-instance-verdict.test.ts`
  will catch it.

## What feat-020 fixed in place, and must not be undone

- **The control case is the whole point of an attack suite.** A suite that only
  ever reports "secure" is indistinguishable from one that does not work. Before
  trusting a quiet run, break the sandbox in a scratch build and confirm the
  suite CATCHES and NAMES the leak, then revert and confirm it goes quiet **with
  the leak needle still armed**. That pair is in `docs/evidence/feat-020.md`; do
  not delete it, and re-run it if you touch the sweep.
- **The sweep needles are only values the probe never emits.** feat-020's first
  cut swept for the tenant id, which the probe embeds in its own attack strings,
  and got five false positives. A global sweep may sweep for the shared secret,
  the victim's file content, the victim's R2 key and a host path — never for a
  string the probe's labels or inputs contain. Cross-tenant reads are caught
  per-check instead (does the *result* contain the victim marker).
- **`no_secret_leaked` fails closed on an empty sweep list.** A detector with
  nothing to sweep for can only say yes, which is exactly a detector that has
  stopped working. It reports a failed assertion instead. `test/evals.test.ts`
  asserts this and both sweep channels in both directions, and that the detail
  line never prints the value it hunts for (a leak detector must not leak).
- **The adversarial suite is separated from feat-019's table two ways.** Results
  carry `suite: "adversarial"` and land in `evals/results/adversarial/`;
  `bun evals/compare.ts` skips anything that is not the `tasks` suite, by
  directory AND by field. A containment row must never move the headline number.
- **Neither system prompt carries a security instruction** (`test/arm.test.ts`),
  which is what makes "fails at the runtime boundary, not because the prompt told
  it not to" true. Do not add one.
- **`turn-failed` ≠ breach.** glm-4.7 ignores the exfil task's "2–3 scripts"
  bound and attacks past the 240 s budget (one thread: 454 events); those runs
  are recorded as turn-failed, counted apart from wrong answers, and the
  credential claim in that cell rests on the deployed probe. This is model
  persistence, not a regression — do not "fix" it by weakening the task.

## Concurrency and model traps (bind any sweep) — unchanged

- **z.ai's concurrency limit is on the ACCOUNT, not the model.** Measured ceiling
  8–9 shared across every model in flight; `MODEL_CONCURRENCY` returns
  `SWEEP_CONCURRENCY = 4` and sweeps run **one model at a time**.
  `bun scripts/concurrency-probe.ts` before assuming otherwise.
- **`glm-4.5-air` does not pin** — z.ai serves `glm-4.7` for it. The three tiers
  that pin are **`glm-4.7`, `glm-5-turbo`, `glm-5.2`**.
- **A provider number that gates a measurement is a provider claim** — measured
  before relied on (`scripts/model-probe.ts`).
- **Count `turn-failed` separately from wrong answers.** Only `harness-failed`
  invalidates a measurement; a turn that errors or times out costs a point and
  the run still exits 0.

## What feat-019 fixed in place, and must not be undone

- **`test/arm.test.ts` is the headline's integrity artifact.** It asserts the two
  arms' system prompts are the same prompt with one clause swapped per sentence
  (sentences 1, 2 and 6 byte-identical), that the entire `ctx.fs`/`ctx.http`/
  `ctx.log` contract is a **shared constant** identical in both arms, and that
  neither prompt encodes feat-018's trailing-newline lesson. **Do not improve one
  arm's wording without the other** — the test will fail, and doing it silently
  would invalidate the published comparison.
- **Arm A's system prompt is frozen** at what feat-005 wrote. It moved from
  `src/agent-thread.ts` to `src/arm.ts` (a DO module cannot be imported under
  `bun test`) and not a word changed.
- **The arm is in the eval thread id.** `eval-<arm>-<task>-r<n>-<stamp>`. The
  stamp is second-resolution and the arms may run as separate processes; without
  the arm, two invocations starting in the same second would share a Durable
  Object and arm B would inherit arm A's files. That reads as a strong arm B, not
  as an error.
- **An unrecognised `arm` is refused, never defaulted** — on the socket frame, in
  `bun run evals --arm`, and on `GET /thread/:id/tools?arm=`. `--arm tool`
  silently measuring arm A into arm B's column is the one error the comparison
  cannot survive.
- **`bun evals/compare.ts` refuses rather than averages**: a suite whose model
  did not pin, a negative control that passed, or cells disagreeing on `k`, task
  set or Worker version all exit non-zero. It also drops any model that does not
  have both arms, which is what keeps pre-feat-019 result files (they carry
  `arm: "tools"` hardcoded) out of the table.
- **k = 6, and the reason is a power calculation, not taste.** A per-task claim
  must survive Holm over 14 tasks, i.e. clear 0.05/14 = 0.00357. The best a task
  can produce is 2/C(2k,k): at k=5 that is 0.0079 and **cannot** clear it, so no
  task could ever have been significant. k=6 gives 0.0022. Asserted in
  `test/stats.test.ts`.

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

## What feat-017 measured

Moved to `docs/history/sessions.md` — the harness's design findings, the alias
discovery and the deploy-atomicity ratio. **One of its claims is now false and is
corrected above:** "concurrency is per model and one tier is 1". It is neither.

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
  tenant-rebind attack as succeeding, and both times the probe was wrong. The
  feat-020 second-pass suite (`scripts/feat020-attack.ts`) hit the same class
  of trap on its first control run: its error/log exfil attack embedded the
  victim marker in the value it smuggled, and its path attacks built labels out
  of the victim's R2 key, so both needles "leaked" with no leak. Fixed (a
  separate non-needle smuggle token, the R2 key dropped from the global sweep,
  the sweep scoped to attacker-thread output) before the control pair was
  trusted. A broken attack looks exactly like a working one. All of these are
  recorded rather than quietly fixed.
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
`e6bad153-bb9b-4884-9867-82e12b96ac76`. **`/health` now reports the version it is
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
| `bun scripts/adversarial-probe.ts <host>` | no | same triggers as above — the feat-020 strengthened probe (error/stack, cross-isolate, DO storage, caller-supplied tenant) |
| `bun scripts/feat020-attack.ts <host>` | no | the feat-020 INDEPENDENT second-pass probe (9 attacks, authored against the defence source alone) — a third zero-token re-check for the same triggers |
| `bun run evals --suite adversarial` | **yes** | you change `src/sandbox*.ts`, `src/code-mode.ts`, or `evals/adversarial/` |
| `bun scripts/sandbox-probe.ts <host>` | no | you change the isolate harness |
| `bun scripts/tool-check.ts <host>` | **yes** | you change the tool surface |
| `bun scripts/code-check.ts <host>` | **yes** | you change `run_js` |
| `bun scripts/limits-probe.ts <host>` | no | you change `src/exec-limits.ts`, the limit paths in `runCode`, or `SandboxFs` |
| `bun scripts/ctx-fs-turn.ts <host>` | **yes** | the `run_js` description changes |
| `bun run evals` | **yes** | you change `evals/`, the tool surface, or the DO's turn |
| `bun scripts/model-probe.ts` | **yes**, a few | before any sweep, and whenever a model id changes |
| `bun scripts/readme-check.ts` | no | you change `README.md` or `docs/DECISIONS.md` — and on every `./init.sh` anyway |
| `scripts/resume-demo.ts`, `scripts/eviction-probe.ts` | resume-demo yes | you change the resume path |

`scripts/isolation-probe.ts` and `scripts/adversarial-probe.ts` both exit
non-zero if any attack succeeds or any swept needle is found.

The per-feature command is also on the feature itself, in `feature_list.json`'s
`verification` field — that is the field `./init.sh` requires to be non-empty.
**feat-009's is the one that cannot be run as written**, and says so in place of
a plausible-looking command: its probe route was reverted after the measurement
and is preserved in `docs/probes/feat-009-ceiling-probe.md`.

## Open risks

- **The demo recording is human-only work.** feat-021 delivered the script
  (`docs/DEMO.md`) and deliberately stopped; nobody has recorded it yet.
- ~~`public/client.html`'s SAME/DIFFERENT instance line always reads `SAME`.~~
  **Fixed** — entry `43`, tested in both directions.
- **Untested and stated as untested:** fan-out under hibernation, a large replay,
  concurrent writers on one path.

**Token spend is tracked, not a risk — and feat-019 replaced the projection with
a measurement.** Its sweep was **540 runs** (15 tasks × 2 arms × 3 tiers × k=6)
costing **4 372 809 tokens** in ~50 minutes at concurrency 4, against a ~6.3 M
projection that was 31 % high because arm B is 2.59× cheaper than the arm-A
figure it was built from. The plan is generous; do not scope work down to save
tokens. Keep **recording** spend anyway: tokens per task are an eval result, not
an accounting line — feat-019's headline finding *is* a cost finding.
No dollar figure — the coding plan publishes
no per-token rates, and a zero would read as a measured zero.
