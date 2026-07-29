# Session Handoff

## Current Objective

- **Goal:** Build a coding agent that runs entirely in a Cloudflare Durable
  Object — no VM, no container — with a SQLite+R2 filesystem and model-written
  JS in per-request isolates instead of bash.
- **Current status:** Planning complete. No implementation started.
- **Branch / commit:** `main`, planning commit only.

## Completed This Session

- [x] Scope agreed and bounded — reproduce the architecture, not the product
- [x] Architecture designed: DO schema, dual-transcript mirror, capability-stub
      sandbox
- [x] 22 features defined with dependencies and done criteria
- [x] Resume claims mapped to the code and measurements that must justify them
- [x] Harness scaffolded per the harness-creator skill

## Verification Evidence

| Check | Command | Result | Notes |
|---|---|---|---|
| Harness structure | `node ~/.agents/skills/harness-creator/scripts/validate-harness.mjs --target .` | 100/100, all five subsystems full | Structural score only — it checks that artifacts and phrasings are present, not that the harness works. Real proof is whether pi sessions stay in scope. |
| Build/tests | — | N/A | no code yet |

## Files Changed

Planning docs and harness files only. No source.

## Decisions Made

- Local-first development, deploy at the end; account needed only for the
  feat-003 gate and R2.
- No backdated commits; public repo with honest history.
- Every resume number must trace to `docs/DECISIONS.md`.

## Blockers / Risks

- Worker Loader availability unverified — feat-003 is a hard gate.
- pi's lower layers may assume an OS — feat-005 finds out.

## Next Session Startup

1. Read `AGENTS.md`.
2. Read `feature_list.json` and `progress.md`.
3. Review this handoff.
4. Run `./init.sh`.
5. Start feat-001.

## Recommended Next Step

feat-001 — scaffold the Worker and one SQLite-backed Durable Object. Done when
a counter inside the DO survives a `wrangler dev` restart.
