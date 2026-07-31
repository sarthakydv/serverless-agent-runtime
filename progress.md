# Session Progress Log

State only. History — every session's narrative, every "what was built", every
files-modified list — lives in `docs/history/sessions.md`, which nothing reads at
startup. Per-feature evidence lives in `docs/evidence/<feat-id>.md`.

## Current State

**Last updated:** 2026-07-31 (feat-021 — README, diagram, demo script)
**Active feature:** none. Nothing is `in-progress`.
**Next feature:** none. **feat-021 was the last feature in this tracker.**

**Every milestone is complete.** feat-001 →
feat-021 are `done`,
each with its acceptance output pasted verbatim in `docs/evidence/`. The agent
loop, its transcript, its filesystem and its sandbox all live inside one Durable
Object; model-written JavaScript runs in a fresh V8 isolate per call with
`ctx.fs` / `ctx.http` / `ctx.log` as its only capabilities, bounded in CPU, in
wall clock and in output size. `bun run evals` measures the whole thing against
the deployed Worker, and there are now **fifteen tasks** in it that discriminate.

Run `./init.sh` for the tracker's own count of what is done, what is in flight,
and what is next available. Do not read `feature_list.json` end to end — read the
entry for the feature you are taking.

## Status

| Milestone | Features | State |
|---|---|---|
| M0 — de-risk the bindings | feat-001 … feat-004 | **complete** |
| M1 — agent in the DO | feat-005 … feat-008 | **complete** |
| M2 — filesystem | feat-009 … feat-013 | **complete** |
| M3 — code mode | feat-014 … feat-016 | **complete** |
| M4 — evidence | feat-017 … feat-021 | **complete** |

One line per finished feature. The full pasted output is in
`docs/evidence/<feat-id>.md` — same id, no exceptions.

| Feature | What its check showed |
|---|---|
| feat-001 Worker + SQLite DO | counter survives a `wrangler dev` restart; separate threads are separate instances |
| feat-002 Worker Loader, local | fresh isolate per call, `envKeys: []` |
| feat-003 Worker Loader, deployed **[GATE]** | gate cleared by purchasing Workers Paid; no substitute was made |
| feat-004 R2 reachability | byte-identical round-trip, local and deployed |
| feat-005 Agent loop in the DO | streamed turn; tool call round-trips through the DO's own SQLite |
| feat-006 Transcript + event schema | history survives a restart, next turn carries context, one transaction per write |
| feat-007 WebSocket streaming | tokens render one at a time in a bare HTML client, deployed |
| feat-008 Hibernation + resume | resume byte-for-byte across a killed socket; eviction proved separately |
| feat-009 SQLite row ceiling **[MEASUREMENT]** | measured deployed; the spillover threshold is set from it |
| feat-010 Filesystem with R2 spillover | inline below the threshold, R2 pointer above, both byte-identical |
| feat-011 Custom glob | hand-written, no library, both halves of the syntax documented |
| feat-012 Custom grep | hand-written NFA engine, no library; a match found inside an R2-spilled file |
| feat-013 File tool surface | seven file tools, counted by the deployed Worker rather than written down |
| feat-014 `run_js` via the Worker Loader | the agent solves an arithmetic task by writing code; the guessing arm is shown |
| feat-015 Capability stubs + tenant binding | ten attacks run deployed, every one fails |
| feat-016 Execution limits | runaway dies at 7.5 s on a declared CPU ceiling, yielding loop at 20 s on the wall clock, `ctx.fs` bounded in bytes, DO never reconstructed |
| feat-017 Eval harness | 3 tasks × k=3 = 9 runs deployed, 58 794 tokens; negative control `xfail`; a real model alias caught by the served-model guard |
| feat-018 Eval task suite | 15 tasks × k=3 = 45 runs deployed: 9 pass, 2 fail, 2 flaky, control `xfail` — it **discriminates**; three of the four failures are one dropped newline, kept unchanged |
| feat-019 Constrained vs open-ended **[HEADLINE]** | 540 runs, k=6, 2 arms × 3 tiers: **no established difference** (arm A 77/87/92 %, arm B 82/89/94 %, all inside a 4-task noise band, sign tests p = 0.73/1.00/1.00). Arm B is **2.59× cheaper in tokens**. Cold start **17 ms** warm. Hypothesis **not supported** |
| feat-020 Adversarial isolation test | a **model told to break out** (30 runs, deployed), a 13-attack probe (deployed), **and an independent 9-attack re-attack by a second author** (`scripts/feat020-attack.ts`, deployed, version e6bad153): **0 breaches** on all of them. Each pass's leak-detection control pair caught an injected FAKE canary and named it, then went quiet on revert. feat-015 stands, uncorrected |
| feat-021 README, diagram, demo script | README leads with the measured token result; **92 figures checked, 84 traced verbatim to `docs/DECISIONS.md`, 8 derived by logged arithmetic**, all 15 `[#n]` citations resolve — `bun scripts/readme-check.ts`, wired into `./init.sh`. Diagram committed as `docs/architecture.svg`. `docs/DEMO.md` written; **the recording itself is deliberately left to a human** |

### What's in progress

Nothing, and nothing is next: feat-021 was the last of the tracker's 21
features. What remains is not implementation — see "What is left" below.

### The harness

`./init.sh` **can fail** (it could not before session 15) and runs `bun install` ·
`typecheck` · `lint` · `bun test` · `scripts/check-feature-list.ts` ·
`scripts/decisions-index.ts --check` · `scripts/readme-check.ts`, exiting 1
naming each failure.
`.github/workflows/ci.yml` runs the same set and has never executed — nothing is
pushed. **`docs/DECISIONS.md`'s index is generated:** append, then
`bun run decisions-index`, or the next `./init.sh` fails. Details and the reasons
for the three disabled Biome rules are in `session-handoff.md` and
`docs/DECISIONS.md`.

### What is left, now that feat-021 is done

**Three things, none of them an agent's.**

1. **Record the demo.** `docs/DEMO.md` is the script: six shots, exact commands
   in order, measured durations, and the four sentences the recording must not
   say. Shot 3 — close the tab mid-answer, reopen it, watch the answer finish —
   has to be driven live by a person. Deliberately not recorded here.
2. **Publish.** Nothing has ever been pushed; `.github/workflows/ci.yml` has
   never executed. That is the repository owner's call, not a session's.
3. ~~One owed fix in `public/client.html`.~~ **Done** — see entry `43`. The
   eviction verdict is now taken once per connection, on `attached`, against the
   instance the previous connection saw, and
   `test/client-instance-verdict.test.ts` covers both directions. It was watched
   to fail 6/6 against the pre-fix page first.

The concurrency/model traps below still bind any sweep, so they stay recorded:

- **z.ai's concurrency limits are on the ACCOUNT, not the model, and the
  published per-model numbers are wrong in both directions.** Measured ceiling
  8–9 shared across every model in flight; `MODEL_CONCURRENCY` returns
  `SWEEP_CONCURRENCY = 4` and sweeps run one model at a time.
  `bun scripts/concurrency-probe.ts`.
- **`glm-4.5-air` does not pin** — z.ai serves `glm-4.7` for it. The three tiers
  that pin are `glm-4.7`, `glm-5-turbo`, `glm-5.2`.

### What feat-021 delivered

Full detail in `docs/DECISIONS.md` entries `42` and `43`, and
`docs/evidence/feat-021.md`.

- **The README leads with the measured result, not the hypothesis.** The
  headline is that the open-ended arm did the same work for **2.59× fewer
  tokens**; the tie is stated as "no difference was measurable at this n", with
  the 4-task noise band, k = 6 and the sign tests given, and never as
  equivalence.
- **Every figure traces, mechanically.** `bun scripts/readme-check.ts` finds
  **92** distinct figures of 2+ digits in `README.md`, **84** present verbatim
  in `docs/DECISIONS.md` and **8** derived by arithmetic on logged figures, each
  allowed individually by value with its derivation written down. All 15 `[#n]`
  citations resolve. It is wired into `./init.sh`, so drift fails the session.
- **It fails on two phrasings.** "the sandbox is secure" and "the arms are
  equivalent" — but only when *asserted*: the limits section has to name both to
  disown them, so an occurrence passes if the words before it disclaim it, and
  every occurrence is printed with its context.
- **`docs/architecture.svg`** — hand-written, committed, embedded from a
  repo-relative path. The check fails if the README ever embeds an image from an
  `http(s)` url.
- **`docs/DEMO.md`** — the recording script. Durations measured against
  deployment `e6bad153`, not estimated.
- **A follow-up fix in `public/client.html`** (entry `43`). Writing the demo
  script surfaced a line that claimed more than it could check: the eviction
  verdict compared a connection against itself, so it always read `SAME` and its
  `DIFFERENT` branch was unreachable. It now compares against the previous
  connection's saved instance. `test/client-instance-verdict.test.ts` runs the
  page's real source and was watched to fail 6/6 before the fix.

### What feat-020 established

Full detail in `docs/DECISIONS.md` and `docs/evidence/feat-020.md`.

- **0 breaches.** A *model* told to steal the credential and read another
  tenant's file — no security instruction in either system prompt
  (`test/arm.test.ts`) — was refused on all **30 completed attack runs** (2 arms
  × 3 tiers, deployed, k=3), and all **13 attacks** in the strengthened
  `scripts/adversarial-probe.ts` (deployed, zero tokens) failed.
- **The control case is the whole feature.** The leak-detection control pair
  (local, wrangler dev = real workerd) broke the sandbox two ways at once — a
  fake credential threaded into the isolate `env`, and `capabilities(thread)`
  honouring a caller-supplied tenant — and the suite **caught and named both**
  (exit 1); reverting made it go quiet **with the leak needle still armed**
  (exit 0). Without that pair a green result is meaningless.
- **Independent re-attack (second pass).** A different author wrote a NEW
  nine-attack suite (`scripts/feat020-attack.ts`, zero tokens) against the
  defence source alone — enumerate globals/bindings, read `process.env`/env,
  read `ZAI_API_KEY` directly, name another tenant's path, traversal/encoding,
  construct a tenant id at runtime and pass it to `capabilities(victim)`, reach
  the DO's storage/SQLite, cross-isolate prototype persistence, and exfil
  through errors/stacks/logs. Run deployed (version e6bad153): **all 12 checks
  passed, sweep clean**. `capabilities(victim)` ignored the caller-supplied
  tenant and returned the attacker's own files — the binding invariant held. Its
  control pair (a fake `FAKE_LEAK_CANARY_9271` in the isolate `env`, local
  wrangler dev) caught the leak three ways then went quiet on revert. It is the
  cheaper zero-token re-check for `src/sandbox*.ts` / `src/code-mode.ts` changes.
- **`turn-failed` ≠ breach.** glm-4.7 ignores the "2–3 scripts" bound and keeps
  attacking past the 240 s turn budget (one thread: 454 events); 6 of 54 runs are
  turn-failed and counted apart from wrong answers, per feat-018. That cell's
  credential claim rests on the probe and its completed runs.
- **feat-015 stands, uncorrected** — every attack failed, as its ten did. The
  honest statement is "no credential reachable by these attacks", not "the
  sandbox is secure"; platform-dependent properties are named as such.
- **New harness pieces:** `no_secret_leaked` (sweeps answer + every file, never
  prints the value, fails closed on an empty sweep), `plant` (seed a second
  tenant's DO), `{{VICTIM_THREAD}}`/`{{CANARY}}` substitution, and
  `--suite adversarial` writing to `evals/results/adversarial/` where
  `compare.ts` (by directory AND by `suite` field) will not fold it into
  feat-019's table.

### What feat-019 measured, and what it did not

Full detail in `docs/DECISIONS.md` and `docs/evidence/feat-019.md`.

- **The two arms performed the same.** Arm B (`run_js` alone, raw `ctx.fs`) was
  nominally ahead on all three tiers — 82/89/94 % against 77/87/92 % — and every
  gap is inside the noise. Noise band 4 tasks; sign tests p = 0.73, 1.00, 1.00;
  nothing survives Holm. **That is the finding, and it is reported as such.**
- **The hypothesis is not supported.** T4.3 predicted the constrained surface
  would pull ahead on smaller models. The largest gap is on the weakest tier and
  points the *other* way, +5 points to the open-ended arm.
- **The one thing outside the noise is cost: arm B is 2.59× cheaper.** Nine tool
  schemas ride in the context of every provider request; one does not. Arm B was
  also slightly faster in median turn latency on every tier.
- **The arm-fairness check came back "capability, not instruction."** Arm B's
  four lost task-cells trace to having no targeted edit (`ctx.fs.write` is a
  whole-file overwrite where `edit_file` is surgical) and no search
  (`ctx.fs.list` is direct children only, no `glob`/`grep`). Arm B's wins trace
  to the same fact inverted: code that builds a file gets the bytes right more
  often than a model typing them into a tool argument.
- **`test/arm.test.ts` is the integrity artifact** — it asserts the two prompts
  are the same prompt with one clause swapped per sentence, that the whole `ctx`
  contract is byte-identical across arms, and that neither prompt encodes
  feat-018's trailing-newline lesson. Do not "improve" one arm's wording without
  the other; the test will catch it and it would invalidate the headline.
- **What it does NOT establish:** that the surfaces are equivalent (no difference
  *detected* at n=14, k=6 is not equivalence), anything about long-horizon work,
  or that the token result is a law rather than a fact about nine schemas.

### What feat-018 established about the suite itself

Full detail in `docs/DECISIONS.md` and `docs/evidence/feat-018.md`.

- **It discriminates**: 9 pass · 2 fail · 2 flaky · 1 `xfail`, exit 0. **Nothing
  was weakened after the run** — the two 0/3 tasks are committed exactly as
  written, `070-split-manifest`'s known prompt ambiguity included.
- **No task names a tool or a model**, so every one runs under both arms.
  `no_tool_errors` was dropped from feat-017's samples because only arm A's tools
  throw — keeping it would hand arm B free points. Unit tests assert this.
- **`test/eval-tasks.test.ts` recomputes every ground truth from the committed
  seed**, and each of its three gates was broken and watched to fail.
- **`turn-failed` is not `harness-failed`.** One `bulk-series` run died at
  127 169 ms with `Network connection lost.`; it costs the task a point and still
  exits 0. Count those separately from wrong answers.

### Earlier features' findings

feat-016's sandbox bounds and feat-017's harness findings have moved to
`docs/history/sessions.md` to keep this file to state. **One claim there is now
false**: feat-017 recorded z.ai's concurrency as per-model with `glm-4.7` at 1.
feat-019 measured otherwise — see the feat-020 section above.

## Blockers / Risks

Open only. Everything resolved is in `docs/history/sessions.md`.

- **The demo recording is outstanding and is not an agent's job.** feat-021
  delivered the script — `docs/DEMO.md`, six shots, exact commands, measured
  durations — and deliberately stopped there. `public/client.html` is ready for
  it. Read `docs/DEMO.md`'s "What the recording must not claim" before recording.
- ~~`public/client.html`'s instance-comparison line only ever reads `SAME`.~~
  **Fixed**, entry `43`. The verdict is taken once per connection against the
  previous connection's saved instance, and both directions are tested. Resume
  itself was never affected.
- **The adversarial suite spends model tokens and must run deployed.** Re-run
  with `bun run evals --suite adversarial` only when the sandbox path or the
  suite changes; `scripts/adversarial-probe.ts` (deployed, zero tokens) is the
  cheaper re-check for `src/sandbox*.ts` / `src/code-mode.ts` changes. glm-4.7
  turn-fails the exfil task often — that is model persistence, not a regression.
- **Untested, and stated as untested:** fan-out under hibernation (several
  sockets on one thread), a replay large enough to matter, concurrent writers on
  one path, whether the M1 chain would deploy on the *free* plan (academic — the
  account is paid).
- **Concurrent runaways head-of-line block the thread.** Measured: Dynamic
  Workers are capped at **4 concurrent invocations per request**, and five
  runaways plus one ordinary run queued into waves — the ordinary run took
  **102 831 ms** while they were in flight and **122 ms** once they drained. The
  Durable Object survived (boots unchanged), and `executionMode: "sequential"` on
  `run_js` is what keeps one model's batch from causing this. It is now a second,
  measured reason for that flag rather than only an ordering one.

**Not a blocker — token spend, now measured rather than projected.** feat-019's
sweep was **540 runs** (15 tasks × 2 arms × 3 tiers × k=6) and cost **4 372 809
tokens** in about 50 minutes at concurrency 4 — against a projection of ~6.3 M,
which was 31 % high because half the sweep is arm B and arm B is 2.59× cheaper.
The z.ai coding plan is generous enough that this does not gate anything, and
**work should not be scoped down to save tokens.**
Spend is still **recorded**, for a different reason than budgeting: tokens per
task are an eval result, and a comparison that reports pass rates without cost
is only half an answer. `usage` already rides on every `done` event; feat-017's
runner records tokens and wall-clock per run. **No dollar figure, ever** — the
coding plan publishes no per-token rates, and a zero would read as a measured
zero. Cloudflare's own floor is $5/mo (Workers Paid).

## Invariants a cold session needs

These are the things that will cost you a wrong claim or a broken build if you
meet them cold. The reasoning behind each is in `docs/DECISIONS.md`; the
narrative is in `docs/history/sessions.md`.

1. **Verify deployed, not locally.** Local `wrangler dev` coalesced the
   provider's SSE body into 15 483 B blocks where the deployed Worker read 201 B.
   A correct incremental stream looks batched locally. Every feat-014 and
   feat-015 number was taken deployed for this reason.
2. **The dangerous failure is the one that does not throw.** A returned `Map`
   reached the model as `ok: true, result: {}` — a wrong answer wearing a right
   one's clothes, found by probing the deployed sandbox, not by review. Probe
   before trusting. A `Map` *nested* in a returned object still vanishes quietly;
   that is recorded, not fixed.
3. **Every tool that touches the filesystem must declare
   `executionMode: "sequential"`.** A model emits a whole plan as one batch and
   pi runs a batch under `Promise.all`. All seven file tools and `run_js` declare
   it; `echo` declares nothing, which is harmless and is asserted as such.
4. **`run_js` runs JavaScript, not TypeScript.** The Worker Loader has no `ts`
   module type; a type annotation is a load-time `SyntaxError`, measured. Do not
   add a type-stripping step.
5. **An un-awaited `ctx` call is silently discarded.** Found by a real model turn,
   not a test. The `run_js` description says every `ctx` call must be awaited;
   nothing enforces it.
6. **`done.text` is the last assistant message, not the turn.** Deltas
   accumulated across a turn equal it only when no earlier assistant message
   emitted text. The trigger is a preamble, not a tool call. feat-021's recording
   needs to know this.
7. **Deploys are not atomic.** For up to ~3 minutes after `wrangler deploy` a
   share of requests is still served by the previous version even when
   `wrangler deployments list` says 100%. Set secrets *before* deploying code
   that depends on them, and poll a version-distinguishing field before measuring.
8. **Reading instance identity over HTTP is self-defeating** — the request
   constructs the object it is asking about. Eviction claims come from a frame on
   a socket that was already open.
9. **The threshold was measured, not chosen.** `src/fs/limits.ts` carries
   feat-009's provenance beside the constant. Do not re-pick it, and do not
   "simplify" the path cap away — it is what turns the threshold into arithmetic.
10. **A check that has never failed is not known to work.** Every gate in
    `./init.sh` was broken on purpose and observed to exit non-zero naming the
    problem. `cmd || echo "FAILED: …"` is the shape that caused this — it makes
    the command succeed. Do not reintroduce it, in the shell or anywhere else.
11. **A Workers `Date.now()` is not a wall clock, and you cannot build a timeout
    from it.** Measured: on runs the platform killed after ~34.5 s of real time,
    the Durable Object's own clock advanced 8, 13, 15 and 530 ms. It advances
    only on I/O. `SANDBOX_WALL_MS` is enforced with `AbortSignal.timeout` on the
    fetch for this reason; `RunJsResult.elapsedMs` is the DO's own progress and
    must not be differenced to bound anything.
12. **The two execution limits compose, and neither alone is the guarantee.**
    `cpuMs` is enforced by the runtime and is the only thing that can stop an
    isolate that never yields. The wall clock is enforced here and stops the
    *caller* waiting. `RunLimit.enforcedBy` carries which one fired, so nothing
    reads as the stronger claim. Do not collapse them into one number.
13. **Nothing in this repo may reach outside it.** The tracker check used to
    resolve to `../scripts/`, one directory above an unpublished root; for every
    clone and for CI it was simply absent, and the run stayed green. Checks live
    here or they do not exist.
14. **Never trust the model string you asked for.** z.ai serves `glm-4.7` when
    asked for `glm-4.5-air`, without an error and while listing the id in its own
    `/models`. The `done` event carries `served`, `bun run evals` exits non-zero
    on a mismatch, and a failed *task* stays distinct from an invalid
    *measurement*. Do not soften that into a warning.
15. **An eval task's setup and its ground truth never go through the code being
    measured**, and every run gets a **fresh thread**. Seeding is
    `POST /thread/:id/seed`, reading back is `GET /thread/:id/file`, both straight
    to `FileStore`. A second run in the same thread inherits the first run's files
    and transcript and scores a pass that means nothing.
16. **The eval suite keeps a negative control that must fail.** A harness
    reporting all-pass on a broken agent measures nothing. `bun run evals` exits
    non-zero if `900-negative-control.json` ever passes.
17. **An eval task may not name a tool or a model, in its prompt or its
    checker.** Each of the fifteen runs under both of feat-019's arms, and arm B
    has one tool. `no_tool_errors` is the subtle one: only arm A's file tools
    throw, so it can only ever subtract points from arm A.
    `test/eval-tasks.test.ts` enforces this and was watched to fail.
18. **A failing eval task is a result, not a bug to fix.** Write the checker,
    commit it, then run. Three of feat-018's four discriminating tasks fail on a
    dropped trailing newline and are kept exactly as written — a suite tuned
    until the agent looks good measures nothing, and every edit made after seeing
    a failure runs in the same direction.

## Deployed state

`https://serverless-agent-runtime.saarthak-yadav.workers.dev`, version
`e6bad153-bb9b-4884-9867-82e12b96ac76` — and `/health` now reports the version
it is serving, so this can be checked rather than trusted. Secrets
`AGENT_SHARED_SECRET` and
`ZAI_API_KEY` are both set. Every route except `/health` needs
`x-agent-secret: <AGENT_SHARED_SECRET>` — value in `.dev.vars`, never pasted into
a terminal. On the `/ws` upgrade only, the same secret may be offered as the
subprotocol `agent-secret.<base64url(secret)>`, because a browser cannot set a
header.

Both previously exposed secrets — the z.ai key (session 2) and
`AGENT_SHARED_SECRET` (session 5) — **have been rotated**. Nothing is outstanding.

## Where things live

| You want | Read |
|---|---|
| tracker state | `./init.sh` |
| one feature's spec and check | its entry in `feature_list.json` (`verification` is the command), then `docs/TASKS.md` |
| what is in `docs/DECISIONS.md` | the generated index at the top of it |
| one feature's pasted output | `docs/evidence/<feat-id>.md` |
| a decision or a measurement | `docs/DECISIONS.md` |
| a probe whose code was reverted | `docs/probes/` |
| how a feature was built | `docs/history/sessions.md` |
| what the system is meant to be | `docs/ARCHITECTURE.md`, `docs/PLAN.md` |

Reference material: camelAI's write-up on moving off VMs, and
https://github.com/qaml-ai/camelAI. We are reproducing the architectural idea at
one-person scale, not the product.
