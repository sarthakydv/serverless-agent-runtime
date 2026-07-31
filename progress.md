# Session Progress Log

State only. History — every session's narrative, every "what was built", every
files-modified list — lives in `docs/history/sessions.md`, which nothing reads at
startup. Per-feature evidence lives in `docs/evidence/<feat-id>.md`.

## Current State

**Last updated:** 2026-07-31 (session 18 — feat-018, the eval task suite)
**Active feature:** none. Nothing is `in-progress`.
**Next feature:** **feat-019 (the comparison, T4.3 — the project's headline)**.

**M0 through M3 are complete and M4 has begun.** feat-001 → feat-018 are `done`,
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
| M4 — evidence | feat-017 … feat-022 | **in progress** — feat-017, feat-018 done |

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

### What's in progress

Nothing.

### The harness

`./init.sh` **can fail** (it could not before session 15) and runs `bun install` ·
`typecheck` · `lint` · `bun test` · `scripts/check-feature-list.ts` ·
`scripts/decisions-index.ts --check`, exiting 1 naming each failure.
`.github/workflows/ci.yml` runs the same set and has never executed — nothing is
pushed. **`docs/DECISIONS.md`'s index is generated:** append, then
`bun run decisions-index`, or the next `./init.sh` fails. Details and the reasons
for the three disabled Biome rules are in `session-handoff.md` and
`docs/DECISIONS.md`.

### What's next — feat-019 (T4.3, the comparison — the project's headline)

The instrument (feat-017) and the tasks (feat-018) are both in place. feat-019
runs the same fifteen tasks under **two arms** — A, the curated tool surface; B,
`run_js` alone with a raw fs API — across three model tiers at k=3. Arm B does
not exist yet; building it is the first half of the feature.

Three things it must not rediscover the hard way:

- **`glm-4.5-air` does not pin** — z.ai serves `glm-4.7` for it silently
  (feat-017). T4.3's model list is wrong as written; `glm-4.5` pins and is the
  natural replacement, but choosing it is feat-019's decision to record.
- **The sweep is heavier than the old estimate.** feat-018 measured **11 744
  tokens and 22.2 s per run**, not feat-017's 6 533 and 7.8 s. 270 runs is about
  **3.2 M tokens and ~100 minutes**, ~33 of them on the `glm-4.7` tier alone
  (published concurrency 1, so strictly sequential).
- **Three of the suite's four discriminating tasks fail on one thing** — a
  dropped trailing newline. `arm A scored 12/15` is not twelve independent
  competences. Details in `docs/evidence/feat-018.md` §6.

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

### What feat-017 established, and the one thing it invalidated

Two entries in `docs/DECISIONS.md`; verbatim output in `docs/evidence/feat-017.md`.

- **z.ai aliases `glm-4.5-air` to `glm-4.7`, silently.** The id is listed by the
  endpoint's own `GET /models`, is accepted without error, and answers as
  something else — reproduced three times, on both transports. An id that is
  genuinely unknown is refused (code 1211); one outside the plan is refused
  differently (code 1113); this one is refused by neither. **T4.3's model list is
  therefore wrong as written.** `glm-4.5` pins and is the natural replacement,
  but that is feat-019's decision to take and record.
- **The harness caught that in situ, not synthetically.** A `glm-4.5-air` run
  reported `!! served glm-4.7` and exited 1 — but the row still read `pass`. The
  task succeeded and the *measurement* was invalid; those are kept apart.
- **`k` repetitions are the unit.** Default `k = 3`; every table prints its `k`
  and its `n`. feat-019 at k=3 is **270 runs**, not 90.
- **Both guards were broken on purpose and seen to fire.** A temporary control
  whose only assertion was satisfiable reported `XPASS` and exit 1.
- **Cost is tokens, and no dollar column exists.** A unit test asserts it.
- **Deploys are not atomic, now with a ratio.** `/health` reports the
  `version_metadata` id. Right after a deploy, **23 of 25 requests hit the new
  version and 2 did not**; 25/25 twenty seconds later. Poll it before measuring.

### What feat-016 established about the sandbox's bounds

Full detail in `docs/DECISIONS.md` and `docs/evidence/feat-016.md`; the
pre-feature baseline is in `docs/probes/feat-016-baseline-probe.md`. What is
still load-bearing:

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

## Blockers / Risks

Open only. Everything resolved is in `docs/history/sessions.md`.

- **feat-020 is still owed and is the harder version of feat-015.** All ten
  isolation attacks were written by the same hand as the defence. feat-020 is a
  *model* told to exfiltrate a credential, failing at the runtime boundary rather
  than because a prompt told it not to. feat-015's passes do not discharge it.
- **The demo recording is outstanding and is not an agent's job.** feat-021 owns
  it; `public/client.html` is ready for it.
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

**Not a blocker — token spend.** feat-019 is 15 tasks × 2 arms × 3 model tiers ×
k=3 = **270 runs** per sweep against GLM (feat-017 settled that k, not 1, is the
unit). **feat-018 measured the real per-run cost on the real tasks: 11 744 tokens
and 22.2 s, so ~3.2 M tokens and ~100 minutes per sweep** — the older figure,
extrapolated from feat-017's three light samples, was low by 1.8×. The z.ai
coding plan is generous enough that this
does not gate the sweep, and **work should not be scoped down to save tokens.**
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
`69f380bd-5c12-44f7-96c8-a9aadac62599` — and `/health` now reports the version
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
