# Session Handoff

## Security note (resolved, no action needed)

The z.ai API key in `~/.pi/agent/auth.json` was printed in full into an agent
transcript this session — a redaction masked only top-level string values, and
the key is nested a level deeper under `zai.key`. **The user rotated it before
the session ended.** No action outstanding.

`ZAI_API_KEY` in `.dev.vars` is a *different* key and was never printed. feat-005
is the first thing that actually exercises it; if the rotation happened to
invalidate it too, that will surface there as an auth error, not as a mystery.

## Current Objective

- **Goal:** A coding agent that runs entirely in a Cloudflare Durable Object —
  no VM, no container — with a SQLite+R2 filesystem and model-written JS in
  per-request isolates instead of bash.
- **Current status:** M0 answered, and one of its answers is a hard blocker.
  M1 started.
- **Branch / commit:** `main` @ `641e444`. Working tree clean.

## Where things stand

| Feature | Status | One-line |
|---|---|---|
| feat-001 Worker + DO skeleton | **done** | counter survives a `wrangler dev` restart |
| feat-002 Worker Loader, local | **done** | fresh isolate per call, empty env |
| feat-003 Worker Loader, deployed **[GATE]** | **blocked** | needs Workers Paid, $5/mo |
| feat-004 R2 reachability | not-started | **cannot complete** without an account |
| feat-005 Agent loop in the DO | **in-progress** | de-risked; loop not built, no model call made yet |
| feat-009 SQLite row ceiling | not-started | **deliberately deferred**, see below |

## The blocker, in one paragraph

`wrangler deploy` with a `worker_loaders` binding is rejected:
`[code: 10195] In order to use Dynamic Workers, you must switch to a paid plan`.
A control deploy — same commit, same free account, only the `worker_loaders`
block removed — succeeded, so the loader binding is the sole cause. **This is a
billing gate, not a beta gate**: the error names a plan, so there is nothing to
apply for. Local `wrangler dev` runs Worker Loaders fine on no plan at all.
**No substitute was made** — `eval()` / `new Function()` would have turned the
deploy green while falsifying the project's central claim, which AGENTS.md rules
out. Full transcript in `docs/DECISIONS.md`.

**User status:** intends to buy Workers Paid, currently blocked on payment.
Nothing is waiting on it right now — see the runway below.

## Verification Evidence

| Check | Command | Result |
|---|---|---|
| Typecheck | `bun run typecheck` | clean (tsc 7.0.2) |
| Unit tests | `bun test` | 4 pass / 0 fail |
| DO persistence | 3× `/thread/demo/bump`, kill `wrangler dev`, restart, `/count` | `3` before, `3` after, `4` on next bump |
| Thread isolation | `/thread/other/count` | `0` — distinct DO instance |
| Worker Loader, local | 3× `/thread/demo/spike` | `{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[]}` each time |
| Worker Loader, deployed | `wrangler deploy --temporary` | **FAILED**, `[code: 10195]` |
| Control deploy | same, `worker_loaders` removed | succeeded, version `bd6f4c09-…` |
| pi bundles for workerd | `wrangler deploy <probe> --dry-run` | `pi-agent-core` 103.27 KiB gzip, `pi-ai` 92.52 KiB gzip |

`callsInThisIsolate` always reading `1` is the evidence for "fresh isolate per
call"; `envKeys: []` is the evidence that no binding or secret enters the
sandbox. Both matter more than "it ran".

## What is safe to work on without a paid plan

**feat-005 → feat-008 is the whole M1 milestone and touches no Worker Loader.**
That is the agent loop, the transcript schema, WebSocket streaming, and
hibernation/resume. feat-008 is the demo shot. It is the largest remaining block
of work in the project and needs no Cloudflare account at all.

**Do not start feat-004.** Its done-criteria requires a *deployed* R2 round-trip
and an answer to "did the account need a card?". It would stall exactly where
feat-003 did.

**Do not take feat-009 locally.** It is runnable against local `workerd` today,
but it is tagged `[MEASUREMENT]` because it becomes a resume claim, and local
SQLite limits are not guaranteed to match production. Measuring it now buys a
number that has to be re-taken, and quoting a laptop measurement as production
behaviour in an interview is the exact failure AGENTS.md exists to prevent. Wait
for the account.

## feat-005 — exactly where it stopped

**Done:** `@earendil-works/pi-agent-core@0.82.1` and
`@earendil-works/pi-ai@0.82.1` installed; both confirmed to bundle for `workerd`;
`"compatibility_flags": ["nodejs_compat"]` added to `wrangler.jsonc`.

**The risk logged in `progress.md` — "pi's lower layers may assume more of an OS
than expected" — is resolved in our favour. The hand-rolled-loop fallback is not
needed and the "built on pi" resume detail survives.** Specifics:

- The heavy provider SDKs (`@aws-sdk/client-bedrock-runtime`, `@google/genai`,
  `@mistralai/mistralai`) never bundle — `dist/api/lazy.js` wraps every provider
  in `lazyApi(() => import(…))`, so the barrel carries only stubs.
- The only OS assumption is `pi-ai/dist/utils/provider-env.js` reaching for
  `node:fs`. `nodejs_compat` clears it.
- **Build on the `Agent` class from `@earendil-works/pi-agent-core` (the `.`
  subpath, portable). Do NOT build on `createAgentSession` from
  `pi-coding-agent`** — that is the OS-bound top layer and every shipped SDK
  example for it uses `process.cwd()` and an on-disk agent dir.

**Remaining, in order:**

1. A `streamFn` over `pi-ai`'s `openai-completions` `stream()`, pointed at
   `https://api.z.ai/api/coding/paas/v4`, key from `env.ZAI_API_KEY`.
2. An `echo` `AgentTool` (typebox schema) to prove the tool-call path.
3. A POST route that returns a streamed response and round-trips the tool call.

`agentLoop` is a **function**, not a class — `agentLoop(prompts, context, config,
signal, streamFn)`. The stateful wrapper is the `Agent` class.

**Models available** in `~/.pi/agent/models-store.json`, all
`api: "openai-completions"` on that base URL: `glm-4.5-air` (131 K ctx),
`glm-4.7` (204 K), `glm-5-turbo` (200 K), `glm-5.1` (200 K), `glm-5.2` (1 M),
`glm-5v-turbo` (200 K). feat-019 names `glm-4.5-air`, `glm-4.7`, `glm-5.2` — all
three exist.

## Decisions Made

- **No substitute for the Worker Loader**, at any point, for any reason.
- **$5/mo is the project's true infrastructure floor**, not $0. Full cost
  analysis in `docs/DECISIONS.md` against rates fetched 2026-07-30.
- **Dynamic Workers have their own billing dimension** — 1,000 unique per month
  included, then $0.002 each per day. For code mode, where every isolate is a
  one-off, that is effectively per-`run_js`-call pricing. It is the only Cloudflare
  line item that scales with what this project does; everything else sits inside
  the included tiers.
- **`LOADER.get(null, …)` stays.** Switching to a named cached isolate would
  collapse many billable unique Dynamic Workers into one — and would falsify
  "fresh isolate per call". Not a trade to take.
- Local-first development; deploy for the demo and the final sweep only. This is
  also the main cost control.
- No backdated commits; public repo, honest history.

## Blockers / Risks

- **feat-003 — Workers Paid required.** User blocked on payment, intends to buy.
- ~~pi's lower layers may assume an OS~~ — **resolved**, see above.
- **R2 payment-method question is moot** if Workers Paid is bought (card on file).
  Keep feat-004; drop that sub-question.
- **Unverified:** whether feat-005 → feat-008 would deploy on the *free* plan.
  Nothing in that chain uses a Worker Loader, but the free plan's 10 ms
  CPU-per-invocation limit has not been tested against a streaming agent turn.
  A real experiment, not an assumption — do not claim either way.
- **The real cost risk is not Cloudflare.** feat-019 is 15 tasks × 2 arms × 3
  model tiers = 90 runs per sweep against GLM. That token spend is unmeasured and
  likely exceeds the $5 infra line. feat-017 must record it before any sweep runs
  at scale.

## Next Session Startup

1. Read `AGENTS.md`.
2. Read `feature_list.json` and `progress.md`.
3. Review this handoff.
4. Run `./init.sh`.
5. Check whether the z.ai key was rotated and whether Workers Paid was purchased.

## Recommended Next Step

**Finish feat-005** — items 1–3 above. It is unblocked, it is the critical path
to the demo shot, and the hard part (does pi survive `workerd`?) is already
answered.

If Workers Paid has landed in the meantime, retry feat-003 first — it is a
10-minute job (`wrangler login`, `wrangler deploy`, hit `/thread/demo/spike` on
the deployed URL) and it closes the M0 gate.
