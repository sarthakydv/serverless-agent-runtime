# Session Progress Log

State only. History — every session's narrative, every "what was built", every
files-modified list — lives in `docs/history/sessions.md`, which nothing reads at
startup. Per-feature evidence lives in `docs/evidence/<feat-id>.md`.

## Current State

**Last updated:** 2026-07-31 (session 15 — harness alignment, no feature work)
**Active feature:** none. Nothing is `in-progress`.
**Next feature:** **feat-016 (execution limits)** — the last feature in M3 and the
only thing feat-017 is waiting on.

**M0, M1 and M2 are complete. M3 is one feature from finished.** feat-001 →
feat-015 are `done`, each with its acceptance output pasted verbatim in
`docs/evidence/`. The agent loop, its transcript, its filesystem and its sandbox
all live inside one Durable Object; model-written JavaScript runs in a fresh V8
isolate per call with `ctx.fs` / `ctx.http` / `ctx.log` as its only capabilities.

Run `./init.sh` for the tracker's own count of what is done, what is in flight,
and what is next available. Do not read `feature_list.json` end to end — read the
entry for the feature you are taking.

## Status

| Milestone | Features | State |
|---|---|---|
| M0 — de-risk the bindings | feat-001 … feat-004 | **complete** |
| M1 — agent in the DO | feat-005 … feat-008 | **complete** |
| M2 — filesystem | feat-009 … feat-013 | **complete** |
| M3 — code mode | feat-014, feat-015 done; **feat-016 open** | 2/3 |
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

### What's in progress

Nothing.

### The harness, as of session 15

`./init.sh` **can now fail.** It could not before: `typecheck`, `bun test` and
the tracker check each ended in `|| echo "FAILED: …"` under `set -e`, which makes
the command succeed. Failures are counted now and it exits 1 naming each. It runs
`bun install` · `typecheck` · `lint` · `bun test` ·
`scripts/check-feature-list.ts` · `scripts/decisions-index.ts --check`, and
`.github/workflows/ci.yml` runs the same set (never executed — nothing is pushed).

- **`scripts/check-feature-list.ts`** replaces the orchestration root's
  `../scripts/check-feature-list.py`, which resolved on one machine and degraded
  to a green `note: not found` everywhere else. Three rules: every feature has a
  `verification` command, no `done` feature has empty `evidence`, at most one
  feature `in-progress`.
- **`verification` is on all 22 features**, with `"verification_required": true`
  so it is enforced, not noted. Each is that feature's `**Check:**` from
  `docs/TASKS.md` reconciled with its evidence file. **feat-009's is deliberately
  not runnable at HEAD and says so** — its probe was reverted after the
  measurement, into `docs/probes/feat-009-ceiling-probe.md`.
- **Biome 2.5.6**, covering `scripts/` as well as `src/` and `test/` (`tsc` sees
  only the latter two). Rules disabled and why: `docs/DECISIONS.md`, 2026-07-31.
- **`docs/DECISIONS.md`'s index is generated.** Append, then
  `bun run decisions-index`, or the next `./init.sh` fails.

### What's next — feat-016 (execution limits)

There is still **no wall-clock timeout, no output size cap and no cap on captured
logs** on `run_js`, and an infinite loop in model-written code has never been
tried. feat-015 widened the gap rather than narrowing it: `ctx.fs.write` takes a
string of any length, so a sandbox that provably cannot read another tenant's
file can still spill unbounded bytes to R2.

`WorkerStubEntrypointOptions.limits` (`cpuMs`, `subRequests`) and
`WorkerLoaderWorkerCode.limits` exist in `@cloudflare/workers-types`. **Whether
they behave as documented is a measurement, not a reading.**

Drive it through `POST /thread/:id/run`, which runs the sandbox with no model in
the loop — an infinite loop can be measured before it is ever put in front of a
model, and it costs zero model tokens. `scripts/sandbox-probe.ts` and
`scripts/isolation-probe.ts` are the patterns.

**Free evidence to collect while in there:** `ctx.log` writes a row in the DO's
SQLite *before the call returns*, where `console.log` only survives if the
isolate lives long enough to return a response. Nothing kills an isolate mid-run
today, so that distinction has never mattered — feat-016 is what makes it real.
When a timeout kills a run, the `hostLog` rows should still be there and the
in-isolate `logs` should not.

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
11. **Nothing in this repo may reach outside it.** The tracker check used to
    resolve to `../scripts/`, one directory above an unpublished root; for every
    clone and for CI it was simply absent, and the run stayed green. Checks live
    here or they do not exist.

## Deployed state

`https://serverless-agent-runtime.saarthak-yadav.workers.dev`, version
`e1569f29-1d2c-4881-8c9c-cb75b2a14432`. Secrets `AGENT_SHARED_SECRET` and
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
| how a feature was built | `docs/history/sessions.md` |
| what the system is meant to be | `docs/ARCHITECTURE.md`, `docs/PLAN.md` |

Reference material: camelAI's write-up on moving off VMs, and
https://github.com/qaml-ai/camelAI. We are reproducing the architectural idea at
one-person scale, not the product.
