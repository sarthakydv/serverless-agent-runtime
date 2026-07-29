# Session Handoff

## Current Objective

- **Goal:** Build a coding agent that runs entirely in a Cloudflare Durable
  Object — no VM, no container — with a SQLite+R2 filesystem and model-written
  JS in per-request isolates instead of bash.
- **Current status:** M0 half-answered. feat-001 and feat-002 done; **feat-003
  is blocked at the gate.**
- **Branch / commit:** `main`.

## Completed This Session

- [x] feat-001 — Worker + one SQLite-backed Durable Object. Counter persists
      across requests and across a `wrangler dev` restart. Tenant id is captured
      in the DO constructor from `ctx.id.name`, never passed as a parameter.
- [x] feat-002 — Worker Loader spike, local. A fresh V8 isolate is created per
      call from inside the DO; its output reaches the HTTP response.
- [x] feat-003 — **attempted and blocked.** Recorded, not worked around.

## Verification Evidence

| Check | Command | Result | Notes |
|---|---|---|---|
| Typecheck | `bun run typecheck` | clean | tsc 7.0.2 |
| Unit tests | `bun test` | 4 pass / 0 fail | route parser only so far |
| DO persistence | 3× `/thread/demo/bump`, kill `wrangler dev`, restart, `/count` | `3` before, `3` after, `4` on next bump | local state under `.wrangler/state`, no `--persist-to` needed |
| Thread isolation | `/thread/other/count` | `0` | distinct DO instance |
| Worker Loader, local | 3× `/thread/demo/spike` | `{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[]}` each time | `callsInThisIsolate` always 1 ⇒ genuinely fresh isolate per call; `envKeys` empty ⇒ no bindings or secrets inside |
| Worker Loader, deployed | `bunx wrangler deploy --temporary` | **FAILED** `[code: 10195] In order to use Dynamic Workers, you must switch to a paid plan` | rejected at upload, before any request |
| Control deploy | same, `worker_loaders` block removed | succeeded, Version ID `bd6f4c09-85ae-4038-bda0-29633e4d3f1e` | isolates the cause to the loader binding alone |

## Files Changed

- Added: `package.json`, `tsconfig.json`, `wrangler.jsonc`, `bun.lock`,
  `src/{index,env,routes,agent-thread,isolate}.ts`, `test/routes.test.ts`
- Updated: `feature_list.json`, `docs/DECISIONS.md`, `progress.md`, this file

## Decisions Made

- Local-first development, deploy at the end. Unchanged.
- No backdated commits; public repo with honest history.
- Every resume number must trace to `docs/DECISIONS.md`.
- **The Worker Loader was not substituted.** `eval()` / `new Function()` would
  have made the deploy succeed while making the architecture claim false.

## Blockers / Risks

- **feat-003 — Worker Loaders need Workers Paid ($5/mo).** Billing gate, not a
  beta gate: the error names a plan, so there is nothing to apply for. Local
  `wrangler dev` is unaffected and needs no plan. Everything downstream of
  feat-014 (code mode) cannot reach a deployed URL until this is resolved.
- **Planning assumption falsified:** "Workers Paid is not required by the
  architecture" was wrong. The project's floor is $5/mo.
- pi's lower layers may assume an OS — feat-005 finds out.
- R2 may need a payment method — feat-004. Partly moot if Workers Paid is bought.

## Next Session Startup

1. Read `AGENTS.md`.
2. Read `feature_list.json` and `progress.md`.
3. Review this handoff.
4. Run `./init.sh`.
5. Check whether the plan question below has been answered.

## Recommended Next Step

**A decision is owed before M3.** Either buy Workers Paid and retry feat-003, or
accept that code mode demos locally only and say so plainly in the README.

Work that is *not* blocked and can proceed either way: feat-005 → feat-008 (the
agent loop, transcript schema, WebSocket streaming, hibernation and resume —
this chain contains the demo shot) and feat-009 (the SQLite row-ceiling
measurement). None of them touch the Worker Loader.
