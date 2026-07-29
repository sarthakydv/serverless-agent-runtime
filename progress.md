# Session Progress Log

## Current State

**Last Updated:** 2026-07-30
**Active Feature:** feat-005 — in-progress, de-risked, loop not yet built
**Next Feature:** finish feat-005; retry feat-003 if Workers Paid has landed

> The z.ai key in `~/.pi/agent/auth.json` was exposed this session by a failed
> redaction and **has been rotated** — no action outstanding. `ZAI_API_KEY` in
> `.dev.vars` is a different key and was never printed.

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

- [x] **Cost analysis** for the Workers Paid upgrade, against rates fetched
      2026-07-30. Fixed cost $5/mo; the only Cloudflare line item that scales
      with this project is Dynamic Workers (1,000 unique/mo included, then
      $0.002 each per day — effectively per-`run_js`-call pricing). Everything
      else sits inside the included tiers. The larger cost risk is z.ai token
      spend on feat-019, which is unmeasured.

### What's In Progress

- **feat-005** — de-risk complete, loop not built. `pi-agent-core` and `pi-ai`
  both bundle for `workerd`; `nodejs_compat` added for the one `node:fs` import.
  **No model call has been made from inside the DO yet**, so the acceptance
  check has not passed. Remaining work is enumerated in `session-handoff.md`.

### What's Next

1. Finish feat-005 — `streamFn` over `openai-completions` → z.ai, an `echo`
   tool, and a POST route proving a streamed response plus a tool round-trip.
2. Then feat-006 → feat-008. None of that chain touches a Worker Loader, so it
   proceeds regardless of the plan question.
3. Retry feat-003 whenever Workers Paid lands — a ~10-minute job.

## Blockers / Risks

- [x] ~~Worker Loader availability is unverified.~~ **Answered, and it is a
      blocker.** Worker Loaders work in local `wrangler dev` with no plan and no
      experimental flag, but `wrangler deploy` is rejected by the Cloudflare API
      with `[code: 10195] In order to use Dynamic Workers, you must switch to a
      paid plan`. A control deploy with only the `worker_loaders` block removed
      succeeded on the same free account, so the loader is the sole cause.
      **This is a billing gate, not a beta gate** — there is no access to
      request, only a plan to buy. Full transcript in `docs/DECISIONS.md`.
- [ ] **Planning assumption falsified.** This file previously said "No
      Containers, so Workers Paid is not required by the architecture." That is
      wrong. Worker Loaders require Workers Paid, so the project's true floor is
      **$5/mo, not $0**.
- [x] ~~pi's lower layers may assume more of an OS than expected.~~
      **Resolved in our favour.** Both `pi-agent-core` and `pi-ai` bundle for
      `workerd` (103 KiB / 92 KiB gzip). The heavy provider SDKs are lazily
      imported and never bundled. The only OS assumption is one `node:fs` import
      in `pi-ai/utils/provider-env.js`, cleared by the stock `nodejs_compat`
      flag. The hand-rolled-loop fallback is not needed and the "built on pi"
      detail survives.
- [ ] R2 may require a payment method even at $0 usage. Confirm in feat-004 —
      moot if Workers Paid is purchased, since a card is then on file.
- [ ] **Unverified:** whether feat-005 → feat-008 would deploy on the *free*
      plan. Nothing in that chain uses a Worker Loader, but the free plan's
      10 ms CPU-per-invocation limit has not been tested against a streaming
      agent turn. A real experiment, not an assumption.
- [ ] **The real cost risk is not Cloudflare.** feat-019 is 90 runs per sweep
      against GLM. Unmeasured, and likely to exceed the $5 infra line. feat-017
      must record it before any sweep runs at scale.

## Decisions Made

- **Live deploy is the target, local dev is the default.** All development runs
  against `wrangler dev`. Unchanged, and now load-bearing: local dev is the only
  place code mode currently runs.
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

## Files Modified This Session

- Added: `package.json`, `tsconfig.json`, `wrangler.jsonc`, `bun.lock`,
  `src/index.ts`, `src/env.ts`, `src/routes.ts`, `src/agent-thread.ts`,
  `src/isolate.ts`, `test/routes.test.ts`
- Updated: `feature_list.json`, `docs/DECISIONS.md`, `progress.md`,
  `session-handoff.md`
- Dependencies added for feat-005: `@earendil-works/pi-agent-core@0.82.1`,
  `@earendil-works/pi-ai@0.82.1`. `nodejs_compat` added to `wrangler.jsonc`.

## Evidence of Completion

- [x] feat-001 — counter read 3 before a `wrangler dev` kill and 3 after the
      restart, then 4 on the next bump.
- [x] feat-002 — three consecutive `/thread/demo/spike` calls each returned
      `{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[]}`.
- [ ] feat-003 — **did not pass.** Deploy rejected before any request was made.

## Notes for Next Session

Reference material: camelAI's write-up on moving off VMs, and
https://github.com/qaml-ai/camelAI. We are reproducing the architectural idea
at one-person scale, not the product.

**Do not start M3 (code mode) until the plan question is resolved.** M1
(feat-005 → feat-008, the agent loop and resumable streams) and M2's
measurement (feat-009) do not touch the Worker Loader and can proceed
regardless; feat-014 and everything downstream of it cannot ship to a deployed
URL until Workers Paid is in place.
