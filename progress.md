# Session Progress Log

## Current State

**Last Updated:** 2026-07-30 (session 5)
**Active Feature:** none — feat-007 closed
**Next Feature:** feat-008 — hibernation and resumable streams (the demo shot)

> The z.ai key in `~/.pi/agent/auth.json` was exposed in session 2 by a failed
> redaction and **has been rotated** — no action outstanding. `ZAI_API_KEY` in
> `.dev.vars` is a different key and has never been printed. As of session 3 it
> is also a Worker secret on the deployed script, behind the shared-secret gate.

## Status

### What's Done

- [x] Project scope defined and bounded (`docs/PLAN.md`)
- [x] Target architecture written (`docs/ARCHITECTURE.md`)
- [x] Task list with acceptance checks (`docs/TASKS.md`)
- [x] Resume claims mapped to code and owed measurements (`docs/RESUME-CLAIMS.md`)
- [x] Agent harness scaffolded (AGENTS.md, feature_list.json, init.sh, this file)
- [x] **feat-001** — Worker + SQLite-backed DO. Counter survives a `wrangler dev`
      restart; separate thread ids get separate DO instances. Tenant id captured
      in the DO constructor.
- [x] **feat-002** — Worker Loader spike, local. `"hello from an isolate"`
      reaches the HTTP response from dynamically loaded code, a fresh isolate is
      created per call, and the isolate's `env` is empty.
- [x] **feat-003** — **GATE CLEARED.** Workers Paid was purchased, the deploy
      that `[code: 10195]` rejected now succeeds, and the T0.3 acceptance check
      passes on the deployed URL: `"hello from an isolate"` with
      `callsInThisIsolate: 1` and `envKeys: []`. Re-run in this session rather
      than taken on trust. The part that matters beyond the gate is
      **`envKeys: []` on real infrastructure** — feat-002 could only show it
      against local `workerd`, so the "no credentials in the sandbox" claim now
      rests on production behaviour. M3 is unblocked.
- [x] **The owed streaming measurement** — the ~16 KB SSE blocking **does not
      reproduce deployed**. See the risk section; this was the thing gating
      feat-007 and feat-008 and the answer is favourable.
- [x] **Shared-secret gate** on every deployed route except `/health`
      (`src/auth.ts`). Deploying `ZAI_API_KEY` would otherwise have made
      `POST /thread/:id/chat` a public, unauthenticated, token-spending endpoint.
      Fails closed. Not the start of an auth system — feat-008 needs a deployed
      gate anyway.
- [x] **feat-005** — the agent loop runs inside the Durable Object. `POST
      /thread/:id/chat` streams NDJSON; a tool call round-trips; the `echo`
      tool's counter lives in the DO's own SQLite, so the round-trip is provable
      rather than assertable. Built on `pi-agent-core`'s `Agent` class.

- [x] **feat-006** — transcript and event schema. `messages` and `events` live
      in the DO's own SQLite (`src/transcript.ts`). History survives a
      `wrangler dev` restart and the next turn carries correct context, proved
      with a negative control on a fresh thread. Every write is one
      transaction; the one deliberate exception (write-through text deltas, for
      feat-008's cursor) is documented rather than hidden, with a read-side
      repair for torn turns. `usage` now rides on the `done` event.

- [x] **feat-007** — WebSocket token streaming. `POST /chat` is gone;
      `WebSocket /thread/:id/ws` replaces it. **Acceptance passed against the
      deployed Worker:** 85 tokens rendered one at a time in `public/client.html`
      (one file, no build, no framework), 83 distinct arrival milliseconds over
      5.6 s, reassembling byte-identical to the stored `done.text`. The DO
      committed those same 85 deltas at 82 distinct timestamps — two independent
      clocks agreeing to within one moment. The browser-vs-header auth collision
      was resolved by carrying the secret in `Sec-WebSocket-Protocol`; the gate
      was not weakened and not dropped. `ctx.acceptWebSocket` was chosen over
      `server.accept()` so no socket registry lives in instance memory, but **no
      hibernation claim is made** — that is feat-008.

- [x] **Cost analysis** for the Workers Paid upgrade, against rates fetched
      2026-07-30. Fixed cost $5/mo; the only Cloudflare line item that scales
      with this project is Dynamic Workers (1,000 unique/mo included, then
      $0.002 each per day — effectively per-`run_js`-call pricing). Everything
      else sits inside the included tiers. The larger cost risk is z.ai token
      spend on feat-019, which is unmeasured.

### What's In Progress

- Nothing. feat-007 closed; no feature is `in-progress`. **feat-008 has not been
  started** — this session was scoped to feat-007 and nothing else.

### What's Next

1. **feat-008 — hibernation and resumable streams. The demo shot.** Most of what
   it needs already exists and was exercised in feat-007:
   - `ctx.acceptWebSocket` is already the accept path, and fan-out already comes
     from `ctx.getWebSockets()`, so **there is no in-memory socket registry to
     unpick.** The only instance state is a `turnInFlight` boolean, deliberately
     so — read the note on it in `src/agent-thread.ts` before changing it.
   - `/thread/:id/events?since=<seq>` already answers the replay query
     correctly — verified returning exactly seq 61..86 on a finished thread.
   - Every frame the client sees already carries `seq`, and `attached` already
     reports `lastEventSeq`, so a client can track its cursor today.
   What is genuinely missing: a `{type:"resume", lastSeq}` client frame, the
   replay-then-go-live handover, `serializeAttachment` if per-connection state
   is ever needed, and **an actual eviction test** — feat-007 proved none of
   this and deliberately claimed none of it.
2. **Verify deployed, not locally.** Unchanged and still the one process trap.
   Local `wrangler dev` batches: feat-007 measured 5 deltas / 3 distinct arrival
   moments locally against 85 / 83 deployed, same code, same day.
3. feat-004 (R2) and feat-009 (SQLite ceiling) remain unblocked — the account is
   paid, so both of their "needs a plan" objections are gone.

## Blockers / Risks

- [x] ~~Worker Loader availability is unverified.~~ ~~**Answered, and it is a
      blocker.**~~ **Fully resolved.** It was a billing gate, not a beta gate:
      `wrangler deploy` with a `worker_loaders` binding was rejected with
      `[code: 10195] In order to use Dynamic Workers, you must switch to a paid
      plan`, confirmed on two accounts, with a control deploy (same commit, only
      the `worker_loaders` block removed) succeeding. **Workers Paid was
      purchased and the deploy now succeeds**; feat-003's acceptance check passes
      on the deployed URL. Full transcript, both the failure and the clearance,
      in `docs/DECISIONS.md`.
- [x] ~~**Planning assumption falsified.**~~ Still true as a fact — Worker
      Loaders require Workers Paid and the project's floor is **$5/mo, not
      $0** — but it is no longer a blocker: the plan was purchased and feat-003
      is `done`.
- [x] ~~pi's lower layers may assume more of an OS than expected.~~
      **Resolved in our favour.** Both `pi-agent-core` and `pi-ai` bundle for
      `workerd` (103 KiB / 92 KiB gzip). The heavy provider SDKs are lazily
      imported and never bundled. The only OS assumption is one `node:fs` import
      in `pi-ai/utils/provider-env.js`, cleared by the stock `nodejs_compat`
      flag. The hand-rolled-loop fallback is not needed and the "built on pi"
      detail survives.
- [x] ~~R2 may require a payment method even at $0 usage.~~ **Moot.** Workers
      Paid is purchased, so a card is on file. feat-004 still has to record the
      round-trip, but the payment question is answered.
- [ ] **Still unverified, and now unlikely to be worth testing:** whether
      feat-005 → feat-008 would deploy on the *free* plan. The account is paid,
      so the question is academic. What *is* now verified is that the agent loop
      and the `echo` tool round-trip work on the **deployed** Worker
      (`echoCallsInThisThread: 1` out of the deployed DO's own SQLite).
- [x] ~~**Token streaming is block-granular, and it is not our layer.**~~
      **RESOLVED, in our favour.** It was an artifact of local `wrangler dev` and
      **does not reproduce on a deployed Worker.** Same probe code, same prompt,
      paired runs:

      | | blocks | median block | median gap |
      |---|---|---|---|
      | local `wrangler dev` | 3 | 15 483 B | ~10 s |
      | deployed | 105–191 | 201 B | ~125 ms |

      Zero blocks ≥ 8 KB in any of four deployed runs, from both the Worker and
      the DO. End to end through `/chat`: 101 text deltas arrived at **76
      distinct moments over 5.9 s** deployed, versus **12 distinct moments** —
      100 of them in a single 3 ms burst — locally. **feat-007 and feat-008 need
      no redesign and no faked chunking.** Full numbers in `docs/DECISIONS.md`.

- [ ] **The real cost risk is not Cloudflare.** feat-019 is 90 runs per sweep
      against GLM. Unmeasured, and likely to exceed the $5 infra line. feat-017
      must record it before any sweep runs at scale.

## Decisions Made

- **Live deploy is the target, local dev is the default.** Development still
  runs against `wrangler dev`, but the "local dev is the only place code mode
  runs" caveat is **gone** — the Worker Loader works deployed.
- **Streaming behaviour must be verified deployed, not locally.** Measured, not
  assumed: local `wrangler dev` coalesces the provider's SSE body into ~16 KB
  blocks and the deployed Worker does not. A correct incremental stream looks
  batched locally.
- **A deployed endpoint that spends money gets a gate before it gets a key.**
  `src/auth.ts`, fails closed. Auth stays out of scope otherwise.
- **The transcript's atomicity exception is stated, not hidden.** A message row
  and the events that complete it commit together; text deltas are written
  through ahead of their message row because feat-008's cursor needs
  token-granular durability. The window that opens is named in
  `docs/ARCHITECTURE.md` and repaired on read by `repairTranscript`.
- **`seq` lives in the events primary key, not in the payload**, and events are
  persisted before they are emitted — a client is never shown a `seq` it could
  not resume from.
- **No `cost` field on the wire.** z.ai's coding plan publishes no per-token
  rates, so `usage` carries token counts only. A zero would read as a measured
  zero.
- **Numbers come from our own measurements, never from the reference blog
  post.** The spillover threshold, tool count, and pass rates on the resume
  must be defensible under questioning.
- **Public repo, honest commit history.** Commits land as work happens; no
  backdating.
- **Full eval harness is in scope**, not optional polish — the
  constrained-vs-open-ended comparison (feat-019) is the project's original
  contribution.
- **No substitute for the Worker Loader.** `eval()` / `new Function()` were not
  used to route around the gate. They would have made the deploy succeed while
  making the architecture claim false, which AGENTS.md rules out explicitly.

## Files Modified — session 4 (feat-006)

- Added: `src/transcript.ts`, `test/transcript.test.ts`
- Updated: `src/wire.ts` (`usage` on `done`, the `StreamedEvent` seq envelope),
  `src/agent-thread.ts` (persist-then-emit, context restored from SQLite,
  `history` / `eventsSince`), `src/routes.ts` + `src/index.ts` (two read-only
  routes: `/thread/:id/history`, `/thread/:id/events?since=<seq>`),
  `test/routes.test.ts`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`,
  `feature_list.json`, `progress.md`, `session-handoff.md`
- No dependencies added.

## Files Modified — sessions 1–3

- Added: `package.json`, `tsconfig.json`, `wrangler.jsonc`, `bun.lock`,
  `src/index.ts`, `src/env.ts`, `src/routes.ts`, `src/agent-thread.ts`,
  `src/isolate.ts`, `test/routes.test.ts`
- Added for feat-005: `src/model.ts`, `src/stream.ts`, `src/wire.ts`,
  `src/tools/echo.ts`, `test/agent.test.ts`
- Added session 3: `src/auth.ts`, `test/auth.test.ts`. `src/probe.ts` and
  `test/probe.test.ts` were added (`36cf911`) and reverted (`1ad3e08`) once the
  measurement was recorded — the route spent model tokens on every call.
- Updated: `feature_list.json`, `docs/DECISIONS.md`, `progress.md`,
  `session-handoff.md`
- Dependencies added for feat-005: `@earendil-works/pi-agent-core@0.82.1`,
  `@earendil-works/pi-ai@0.82.1`, `typebox@1.1.38` (imported directly by the
  echo tool's schema). `nodejs_compat` added to `wrangler.jsonc`.

## Evidence of Completion

- [x] feat-001 — counter read 3 before a `wrangler dev` kill and 3 after the
      restart, then 4 on the next bump.
- [x] feat-002 — three consecutive `/thread/demo/spike` calls each returned
      `{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[]}`.
- [x] feat-003 — **passed on the deployed URL.** Five calls, each
      `{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[]}`;
      6–8 ms warm, 44/54 ms on a cold DO. Measured on version
      `224dccad-7427-4546-b2a3-7ee1c72e4ad1`; re-confirmed after the session's
      later redeploys, current version `e1bfa0b8-a98c-49d1-9114-fe0072986f93`.
- [x] feat-005 — `{"type":"tool_result",...,"result":{"echoed":"serverless-agent-runtime feat-005","echoCallsInThisThread":1}}`
      followed by a `done` event carrying the model's own restatement of that
      count. Second turn on the same thread read 2; first turn on another thread
      read 1.
- [x] feat-006 — `messages: 4, events: 17` before killing `wrangler dev` and the
      same after the restart. Turn 2 on the restarted process answered
      `transcript-anchor-8812` / `1` from restored rows; the identical prompt on
      a fresh thread answered *"This is our first interaction."*

## Notes for Next Session

Reference material: camelAI's write-up on moving off VMs, and
https://github.com/qaml-ai/camelAI. We are reproducing the architectural idea
at one-person scale, not the product.

**The plan question is resolved and M3 is no longer blocked.** Workers Paid is
in place, feat-003 is `done`, and feat-014 can reach a deployed URL. Feature
order is unchanged though — M1 first (feat-006 → feat-008), because feat-014
depends on feat-013 and the whole filesystem chain, not on the gate.

**Deployed state, for whoever picks this up:**
`https://serverless-agent-runtime.saarthak-yadav.workers.dev`, secrets
`AGENT_SHARED_SECRET` and `ZAI_API_KEY` both set. Every route except `/health`
needs `x-agent-secret: <AGENT_SHARED_SECRET>`; the value is in `.dev.vars`
locally. **Deploys do not take effect atomically** — for ~3 minutes after
`wrangler deploy`, roughly 1 request in 6 was still served by the previous
version even though `wrangler deployments list` said 100%. Set secrets before
deploying code that depends on them, not after.
