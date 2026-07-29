# AGENTS.md

Implementation runs through `pi` with GLM, across multiple sessions. Read this
first, every session.

## Startup Workflow

1. Run `./init.sh`.
2. Read `feature_list.json` — pick **one** feature whose dependencies are all
   `done`. Set it to `in-progress`.
3. Read `progress.md` and `session-handoff.md` for where the last session left
   off.
4. Read `docs/TASKS.md` for that feature's detail and its acceptance check.

**One feature at a time.** No parallel features, no starting the next one
because the current one is "basically done."

## What this project is

A VM-free coding agent: the agent loop, its conversation state, and its
filesystem all live inside a single Cloudflare Durable Object. Execution is
model-written TypeScript in throwaway V8 isolates instead of bash.

It is a portfolio project backing specific resume claims. Read
`docs/RESUME-CLAIMS.md` — it explains why particular details matter more here
than they would in an ordinary side project.

## Invariants

**Never invent a number.** Thresholds, benchmark results, latencies, and counts
must come from something you actually ran. If you have not measured it, write
`TBD`. A fabricated benchmark here becomes a false claim in a job interview.

**Record every measurement in `docs/DECISIONS.md`** as you take it: what you
ran, what came back, what you concluded. That file is the only source for
resume numbers.

**Do not silently substitute an approach.** If a binding is unavailable or an
API doesn't behave as documented, set the feature to `blocked`, record the
error, and stop. Swapping the Worker Loader for `eval()` would keep the demo
working while making the architecture claim false — worse than a blocked
feature. This applies to anything marked `[GATE]`.

**No credentials in the sandbox, ever.** The isolate's env holds capability
stubs only. If you are passing a key, token, or raw binding into sandbox scope,
stop — that breaks the project's central claim.

**Tenant id is bound at DO construction.** Never a function parameter the model
can supply, never something the sandbox can name.

**Hand-written on purpose:** `grep` and `glob`. Do not replace them with a
library — they exist because there is no filesystem to shell out to, and that
is the point.

## Scope boundary

In scope: agent in a DO, SQLite+R2 filesystem, code mode with capability stubs,
resumable streams, the eval harness.

Out of scope, do not build: auth, billing, multi-tenant SaaS, git history via
Cloudflare Artifacts, containers, deploy/build/notebook methods, any product
surface. See `docs/PLAN.md`.

## Definition of done

A feature is done when **all** of these hold:

1. Its acceptance check in `docs/TASKS.md` passed and you saw the output.
2. Real output is pasted into the `evidence` field in `feature_list.json`.
3. Any measurement it produced is in `docs/DECISIONS.md`.
4. It is committed.

Code that looks correct is not done. If a check cannot pass, say so plainly and
mark the feature `blocked`.

## End of session

Update `progress.md` and `session-handoff.md` before stopping. The next session
starts cold and has only those files.

## Stack

TypeScript · Cloudflare Workers · Durable Objects (SQLite) · R2 · Worker Loaders
· pi's lower layers · GLM via z.ai. Bun for scripts and tests.

Secrets in `.dev.vars` locally (gitignored), Worker secrets in production.

## Commits

Small, honest messages. History is public and will be read by interviewers.
**Do not add Claude, pi, or any agent as a co-author or in a commit trailer.**
