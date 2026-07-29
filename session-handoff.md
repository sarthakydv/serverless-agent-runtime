# Session Handoff

## Current Objective

- **Goal:** A coding agent that runs entirely in a Cloudflare Durable Object —
  no VM, no container — with a SQLite+R2 filesystem and model-written JS in
  per-request isolates instead of bash.
- **Current status:** M0 answered and one of its answers is a hard blocker.
  M1 underway: the agent loop now runs inside the DO.
- **Branch / commit:** `main`. Working tree committed at end of session.

## Where things stand

| Feature | Status | One-line |
|---|---|---|
| feat-001 Worker + DO skeleton | **done** | counter survives a `wrangler dev` restart |
| feat-002 Worker Loader, local | **done** | fresh isolate per call, empty env |
| feat-003 Worker Loader, deployed **[GATE]** | **blocked** | needs Workers Paid, $5/mo — reconfirmed on the real account |
| feat-004 R2 reachability | not-started | **cannot complete** without a plan |
| feat-005 Agent loop in the DO | **done** | streamed turn + tool round-trip, both proved |
| feat-006 Transcript + event schema | not-started | **next** |
| feat-009 SQLite row ceiling | not-started | **deliberately deferred**, see below |

## feat-003: the gate, now confirmed twice

`wrangler deploy` with a `worker_loaders` binding is rejected with
`[code: 10195] In order to use Dynamic Workers, you must switch to a paid plan`.

The first attempt ran on a temporary preview account, which left "temporary
accounts can't use Dynamic Workers" as a live alternative explanation. **This
session retried it on the real, permanent account** (`saarthak.yadav@proton.me`,
`187524bf95…`) after `wrangler login`, and got a byte-identical failure. Combined
with the earlier control deploy — same commit, same account, only the
`worker_loaders` block removed, which succeeded — the cause is pinned to the
Worker Loader binding on a free plan. It is a **billing gate, not a beta gate**:
the error names a plan, so there is nothing to apply for.

**No substitute was made, and none should be.** `eval()` / `new Function()`
would turn the deploy green while falsifying the project's central claim.

**User status:** intends to buy Workers Paid, blocked on payment. Retrying is a
~10-minute job once it lands: `bunx wrangler deploy`, then hit
`/thread/demo/spike` on the deployed URL.

## Verification Evidence

| Check | Command | Result |
|---|---|---|
| Typecheck | `bun run typecheck` | clean (tsc 7.0.2) |
| Unit tests | `bun test` | 9 pass / 0 fail |
| DO persistence | 3× `/thread/demo/bump`, kill `wrangler dev`, restart, `/count` | `3` before, `3` after, `4` on next bump |
| Thread isolation | `/thread/other/count` | `0` — distinct DO instance |
| Worker Loader, local | 3× `/thread/demo/spike` | `{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[]}` each time |
| Worker Loader, deployed | `wrangler deploy`, real account | **FAILED**, `[code: 10195]` |
| Control deploy | same, `worker_loaders` removed | succeeded, version `bd6f4c09-…` |
| Agent turn + tool call | `POST /thread/feat005/chat` | streamed NDJSON, `echo` round-tripped, `echoCallsInThisThread: 1` |
| Tool ran in the DO | second turn, same thread | `2` — the counter is a DO SQLite row |
| Thread isolation, agent | first turn, other thread | `1` — separate DO |
| Model selection | `{"model":"glm-4.5-air"}` | `{"type":"start","model":"glm-4.5-air",…}`; unknown ids 400 |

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

## ⚠️ The finding that matters for feat-007 and feat-008

**Within one model turn, every text delta arrives in the same millisecond.** A
150-word answer produced 30+ `text` events all stamped 5204–5207 ms.

Four measurements locate the layer:

1. z.ai streams smoothly to the host — `curl -N`, 172 SSE lines at ~20 per 2 s.
   Repeated with `--compressed`: still smooth. **Gzip is not the cause.**
2. The DO → client transport is not the buffer — a 300 ms tick stream was read
   by the client at 20, 320, 621, 922 ms.
3. workerd's subrequest `fetch` is not the buffer — the Worker read that same
   tick stream at 4, 305, 606, 907 ms, chunk for chunk.
4. **The provider's SSE body reaches the Worker in ~16 KB blocks**: 15506 /
   15946 / 16074 bytes, ~7 s apart, for a 47 KB response.

So the agent loop and the DO's response stream are both correct. Incrementality
is lost on the outbound HTTPS connection to z.ai as seen from inside local
`wrangler dev`. A short answer's SSE is smaller than one block, which is why it
lands as a single burst.

**This was deliberately not worked around.** There is nothing above that layer
to fix, and chunking a finished string on a timer would make feat-008's
resumable-stream demo a lie about where tokens come from.

**Unresolved:** whether it reproduces on a *deployed* Worker. feat-003's gate
blocks testing it. **Re-take measurement (4) as the first step of feat-007** —
if it reproduces, the demo shot needs rethinking; if it does not, the problem
was local dev all along. Do not assume either way.

## What is safe to work on without a paid plan

**feat-006 → feat-008 is the rest of M1 and touches no Worker Loader.** That is
the transcript schema, WebSocket streaming, and hibernation/resume. feat-008 is
the demo shot.

**Do not start feat-004.** Its done-criteria requires a *deployed* R2 round-trip.
It would stall exactly where feat-003 did.

**Do not take feat-009 locally.** Runnable against local `workerd` today, but it
is tagged `[MEASUREMENT]` because it becomes a resume claim, and local SQLite
limits are not guaranteed to match production. Wait for the account.

## Decisions Made

- **No substitute for the Worker Loader**, at any point, for any reason.
- **No faked token streaming.** See the finding above.
- **$5/mo is the project's true infrastructure floor**, not $0. Full cost
  analysis in `docs/DECISIONS.md` against rates fetched 2026-07-30.
- **Dynamic Workers have their own billing dimension** — 1,000 unique per month
  included, then $0.002 each per day. For code mode, where every isolate is a
  one-off, that is effectively per-`run_js`-call pricing.
- **`LOADER.get(null, …)` stays.** A named cached isolate would collapse many
  billable unique Dynamic Workers into one — and would falsify "fresh isolate
  per call".
- Local-first development; deploy for the demo and the final sweep only.
- No backdated commits; public repo, honest history.

## Blockers / Risks

- **feat-003 — Workers Paid required.** Confirmed on two accounts. User blocked
  on payment.
- **Token streaming is block-granular under local dev** — see above. Live risk
  to feat-007 and feat-008.
- **Unverified:** whether the M1 chain would deploy on the *free* plan. Nothing
  in it uses a Worker Loader, but the free plan's 10 ms CPU-per-invocation limit
  has not been tested against a streaming agent turn.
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
5. Check whether Workers Paid was purchased.

## Recommended Next Step

**feat-006 — transcript and event schema.** `src/wire.ts` was written with that
seam in mind. Its acceptance check (kill and restart `wrangler dev`, history
intact, next turn carries correct context) is fully local and needs no plan.

Before feat-007, re-take the ~16 KB block measurement.
