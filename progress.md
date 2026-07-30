# Session Progress Log

State only. History — every session's narrative, every "what was built", every
files-modified list — lives in `docs/history/sessions.md`, which nothing reads at
startup. Per-feature evidence lives in `docs/evidence/<feat-id>.md`.

## Current State

**Last updated:** 2026-07-31 (session 16 — feat-016, execution limits)
**Active feature:** none. Nothing is `in-progress`.
**Next feature:** **feat-017 (eval harness)** — the first feature of M4.

**M0, M1, M2 and M3 are complete.** feat-001 → feat-016 are `done`, each with its
acceptance output pasted verbatim in `docs/evidence/`. The agent loop, its
transcript, its filesystem and its sandbox all live inside one Durable Object;
model-written JavaScript runs in a fresh V8 isolate per call with `ctx.fs` /
`ctx.http` / `ctx.log` as its only capabilities, and that execution is now bounded
in CPU, in wall clock and in output size.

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
| M4 — evidence | feat-017 … feat-022 | not started |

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
| feat-016 Execution limits | runaway dies at 7.5 s on a declared CPU ceiling, yielding loop at 20 s on the wall clock, DO never reconstructed |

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

### What's next — feat-017 (eval harness)

M3 is closed. feat-017 is `evals/tasks/*.json` — seed files, prompt, programmatic
checker — with a runner that spins a fresh thread per task and records pass/fail,
tokens and wall-clock. **Check:** `bun run evals` prints a results table.

Two things feat-016 leaves it that are worth knowing before it starts.

- **Every `run_js` result now carries `complete`, `truncated` and `limit`.** A run
  that hit a cap is `ok: true, complete: false` — successful and partial. An eval
  checker that reads only `ok` will score a truncated answer as a clean pass.
- **`usage` already rides on every `done` event**, and tokens per task are an eval
  result rather than an accounting line. No dollar figure, ever.

### What feat-016 established about the sandbox's bounds

Two entries in `docs/DECISIONS.md`; verbatim output in
`docs/evidence/feat-016.md`; the pre-feature baseline scripts and their output in
`docs/probes/feat-016-baseline-probe.md`. Three findings a cold session needs:

- **The platform already bounded CPU, so the feature is thinner than planned.**
  `while (true) {}` was already killed with a verbatim `Worker exceeded CPU time
  limit.` at ~34.5 s and the DO already survived. `limits: { cpuMs: 5000 }`
  tightens and *names* that bound; it does not create one.
- **A loop that yields was not bounded at all** — it ran past 240 013 ms
  untouched. That is what the 20 000 ms wall clock closes, and why "the platform
  handles it" would have been the wrong conclusion from the CPU result alone.
- **`ctx.log` survives a killed run and `console.log` does not**, measured. The
  distinction feat-015 built is real rather than latent now.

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
- **`ctx.fs` is still unbounded in bytes.** feat-016 bounds time and output, not
  storage. A sandbox can still spill to R2 for as long as its wall clock lasts —
  the liveness probe wrote 7 477 times in 20 s and nothing capped it. Stated in
  `docs/DECISIONS.md` rather than papered over.
- **Concurrent runaways head-of-line block the thread.** Measured: Dynamic
  Workers are capped at **4 concurrent invocations per request**, and five
  runaways plus one ordinary run queued into waves — the ordinary run took
  **102 831 ms** while they were in flight and **122 ms** once they drained. The
  Durable Object survived (boots unchanged), and `executionMode: "sequential"` on
  `run_js` is what keeps one model's batch from causing this. It is now a second,
  measured reason for that flag rather than only an ordering one.
- **`scripts/code-check.ts` carries one stale assertion.** `every isolate
  reported an empty env` expects `[]`, but feat-015 deliberately put one loopback
  binding in `env` and `envKeys` reading exactly `["host"]` is feat-015's own
  recorded requirement. It fails for a reason that is not a defect, and it was
  left alone rather than quietly edited during feat-016 — fixing it belongs with
  feat-014's acceptance.

**Not a blocker — token spend.** feat-019 is 15 tasks × 2 arms × 3 model tiers =
90 runs per sweep against GLM. The z.ai coding plan is generous enough that this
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

## Deployed state

`https://serverless-agent-runtime.saarthak-yadav.workers.dev`, version
`6a9f97c2-cde6-4d52-b14a-93ff69fb87be`. Secrets `AGENT_SHARED_SECRET` and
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
