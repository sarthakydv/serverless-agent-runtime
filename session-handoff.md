# Session Handoff

What the next session needs and nothing else. The narrative — how each feature
was built, what it measured, what it deliberately did not establish — is in
`docs/history/sessions.md`, which nothing reads at startup.

## Current objective

A coding agent that runs entirely in a Cloudflare Durable Object — no VM, no
container — with a SQLite+R2 filesystem and model-written JS in per-request
isolates instead of bash.

**M0, M1 and M2 are complete; M3 is one feature from finished.** feat-001 →
feat-015 are `done`. The agent loop runs in the DO, the conversation persists in
its SQLite and survives both a restart and a real eviction, the filesystem routes
inline or to R2 on a measured threshold, glob and grep are hand-written, seven
file tools plus `run_js` are exposed to the model, and the sandbox reaches the
host only through `ctx.fs` / `ctx.http` / `ctx.log` with the tenant id bound at
DO construction.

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
| **feat-016 Execution limits** | **next** | — |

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

### The harness (session 15, no feature work)

`./init.sh` runs `bun install`, `typecheck`, `lint`, `bun test`,
`scripts/check-feature-list.ts` and `scripts/decisions-index.ts --check`, counts
failures, and exits 1 naming each. Every gate was broken on purpose and seen to
fail before being restored.

- **`bun run lint` is Biome 2.5.6**, covering `scripts/` as well as `src/` and
  `test/` — `tsconfig.json` includes only the latter two, so `scripts/` was
  unchecked by anything until now. Rules disabled and why: `docs/DECISIONS.md`,
  2026-07-31. The gate is `--error-on-warnings`; Biome exits 0 on warnings
  otherwise.
- **`docs/DECISIONS.md`'s index is generated.** Append, then
  `bun run decisions-index`, or the next `./init.sh` fails. Never hand-edit
  between the `INDEX:BEGIN`/`INDEX:END` markers.
- **`.github/workflows/ci.yml` exists and has never run** — nothing is pushed.
  It runs only what passes with no `.dev.vars`, no Cloudflare account and no
  network; its header comment lists what is therefore excluded.
- **Everything the harness needs is inside this repo now.** Do not reach outside
  it again.

## Recommended next step — feat-016 (execution limits)

The only thing left in M3 and the last thing feat-017 is waiting on.

There is **no wall-clock timeout, no output size cap and no cap on captured logs**
on `run_js`, and **an infinite loop in model-written code has never been tried.**
feat-015 widened that gap: `ctx.fs.write` takes a string of any length, so a
sandbox that provably cannot read another tenant's file can still spill unbounded
bytes to R2, and `ctx.fs.read` can pull a large file back through RPC into the
DO's memory. Both are stated as feat-015's limits in `docs/DECISIONS.md` rather
than papered over.

`WorkerStubEntrypointOptions.limits` (`cpuMs`, `subRequests`) and
`WorkerLoaderWorkerCode.limits` exist in `@cloudflare/workers-types`. **Whether
they behave as documented is a measurement, not a reading** — that is this repo's
standing rule and feat-015 is the reason for it (the documented `env: {fs, http,
log}` shape does not work; the measured one does).

Drive it through `POST /thread/:id/run`: it runs the sandbox with no model in the
loop, so an infinite loop can be measured before it is put in front of a model,
and it costs zero model tokens. `scripts/sandbox-probe.ts` and
`scripts/isolation-probe.ts` are both patterns for that.

**Free evidence to collect while in there.** `ctx.log` writes a row in the DO's
SQLite *before the call returns*, where `console.log` only survives if the isolate
lives long enough to return a response. Nothing kills an isolate mid-run today, so
that distinction has no consequence — feat-016 is what makes it real. When a
timeout kills a run, `hostLog` should still carry the lines and the in-isolate
`logs` should not.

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
`e1569f29-1d2c-4881-8c9c-cb75b2a14432`. Every route except `/health` needs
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
