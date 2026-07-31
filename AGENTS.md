# AGENTS.md

Implementation runs through `pi` with GLM, across multiple sessions. Read this
first, every session.

## Startup Workflow

1. Run `./init.sh`. It installs, typechecks, tests, and prints the tracker's
   state: the counts, anything in flight, and the next available feature.
2. Pick **one** feature whose dependencies are all `done` — `init.sh` names it.
   Read **only that feature's entry** in `feature_list.json` and set it to
   `in-progress`.
3. Read `docs/TASKS.md` for that feature's detail and its acceptance check.
4. Read `progress.md` and `session-handoff.md` for where the last session left
   off.

**Do not read `feature_list.json` end to end.** It is a tracker, not a
briefing — `init.sh` summarises it and one entry is all a feature needs. The
same goes for `docs/evidence/`: read a feature's evidence file when you need
that feature's pasted output, not as background.

**One feature at a time.** No parallel features, no starting the next one
because the current one is "basically done."

## What this project is

A VM-free coding agent: the agent loop, its conversation state, and its
filesystem all live inside a single Cloudflare Durable Object. Execution is
model-written TypeScript in throwaway V8 isolates instead of bash.

It is a portfolio project, which is why particular details — measured numbers,
stated limits, an evidence trail from every claim back to something that ran —
matter more here than they would in an ordinary side project.

## Invariants

**Never invent a number.** Thresholds, benchmark results, latencies, and counts
must come from something you actually ran. If you have not measured it, write
`TBD`. A fabricated benchmark here becomes a false claim in a job interview.

**Record every measurement in `docs/DECISIONS.md`** as you take it: what you
ran, what came back, what you concluded. That file is the only source for
published numbers.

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
2. Real output is pasted **verbatim** into `docs/evidence/<feat-id>.md` — byte
   for byte, no summarising, no reflowing, no elision. The `evidence` field in
   `feature_list.json` is one line: the verdict plus that path. The tracker
   stays small; the record stays whole.
3. Any measurement it produced is in `docs/DECISIONS.md`.
4. It is committed.

Code that looks correct is not done. If a check cannot pass, say so plainly and
mark the feature `blocked`.

## End of session

Update `progress.md` and `session-handoff.md` before stopping. The next session
starts cold and has only those files, so **keep them to state** — roughly 150
lines each: where things are, what is mid-flight, what is blocked, the next
step, and the invariants a cold session would otherwise learn the hard way.

**Narrative goes to `docs/history/sessions.md`**, which nothing reads at
startup. Nothing is deleted, only moved. Do not move session narrative into
`docs/DECISIONS.md` — that file is decisions and measurements, and mixing
narrative into it is how it stops being usable.

## Stack

TypeScript · Cloudflare Workers · Durable Objects (SQLite) · R2 · Worker Loaders
· pi's lower layers · GLM via z.ai. Bun for scripts and tests.

Secrets in `.dev.vars` locally (gitignored), Worker secrets in production.

## Commits

Small, honest messages. History is public and will be read by interviewers.
**Do not add Claude, pi, or any agent as a co-author or in a commit trailer.**
