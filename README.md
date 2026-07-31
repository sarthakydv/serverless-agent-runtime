# Serverless Agent Runtime

A coding agent that runs entirely inside a Cloudflare Durable Object — no VM, no
container, nothing always-on. Its filesystem is SQLite and R2. It writes
TypeScript instead of bash, executed in a fresh V8 isolate per call.

> **Status: built and measured.** Every number below came from a run against the
> deployed Worker and is traceable to `docs/DECISIONS.md` and
> `docs/evidence/`. Nothing here is estimated.

## The idea

Coding agents assume Linux. They reach for bash, which is why almost everyone
runs them in a VM or container sandbox — expensive, slow to start, and awkward
to scale when every user needs one.

This project takes the opposite bet: give the agent no shell at all, and instead
a small set of explicit capabilities. The agent loop, the conversation state,
and the filesystem all live in one Durable Object at the edge. Execution happens
in throwaway isolates that boot in milliseconds and receive capability stubs
rather than credentials.

The architecture follows [camelAI's write-up](https://github.com/qaml-ai/camelAI)
of moving their production agent off VMs. This is an independent, much smaller
reimplementation built to understand the idea — not a fork and not a product.

## What's interesting here

- **Filesystem as a database.** Small files inline in Durable Object SQLite,
  large files spilled to R2 with the row holding a pointer. Threshold set from a
  measured row-size ceiling, not a guess.
- **No bash.** `grep` and `glob` are hand-written against the file table,
  because there is no filesystem to shell out to.
- **Capability-scoped sandbox.** Model-written code runs in a per-request
  isolate whose environment contains RPC proxies and no secrets. Tenant identity
  is bound at construction, so isolation is enforced by the runtime rather than
  by prompt. A model *told* to steal the credential and read another tenant's
  file — with no security instruction in its prompt to stop it — was refused on
  every completed run across two tool surfaces and three model tiers, alongside
  13 scripted attacks; and the attack suite was first proven against a
  deliberately-broken build, which it caught and named. See
  [`docs/evidence/feat-020.md`](docs/evidence/feat-020.md).
- **Resumable streams.** Close the tab mid-response, reopen, lose nothing.

## The measured result

The question this project was built to answer: **does a constrained,
explicitly-typed tool surface beat an open-ended code sandbox — and does the gap
widen on smaller models?**

**It does not, and there is no gap to widen.** On the same fifteen tasks, the
open-ended arm was nominally ahead on all three model tiers, every difference
was inside the noise, and it did the work for **2.5× fewer tokens**.

- **A — curated tools:** the nine-tool surface (`read_file`, `write_file`,
  `edit_file`, `list_dir`, `glob`, `grep`, `delete_path`, `run_js`, `echo`).
- **B — `run_js` only:** one tool, over the raw `ctx.fs` API (`read`, `write`,
  `list`, `remove`). No search, no targeted edit — if it wants them it writes
  them.

**n = 14 scored tasks + 1 negative control · k = 6 runs per task · 540 runs ·
deployed Worker `9efdd436`**

| model | arm | pass rate | all 6 | flaky | 0 of 6 | tokens | median turn |
|---|---|---|---|---|---|---|---|
| `glm-4.7` | A — curated tools | 77% (65/84) | 8 | 4 | 2 | 960 019 | 19 931 ms |
| `glm-4.7` | B — `run_js` only | **82%** (69/84) | 9 | 4 | 1 | **379 371** | 19 343 ms |
| `glm-5-turbo` | A — curated tools | 87% (73/84) | 12 | 1 | 1 | 1 046 288 | 6 554 ms |
| `glm-5-turbo` | B — `run_js` only | **89%** (75/84) | 12 | 1 | 1 | **409 198** | 4 497 ms |
| `glm-5.2` | A — curated tools | 92% (77/84) | 12 | 2 | 0 | 1 057 133 | 13 881 ms |
| `glm-5.2` | B — `run_js` only | **94%** (79/84) | 12 | 2 | 0 | **397 128** | 11 091 ms |

> **A difference smaller than the flaky-task spread is not an established
> difference.** Four tasks were *flaky* in the widest cell — they passed some
> but not all of their 6 runs, in both arms, which is the suite varying against
> itself rather than the arms differing. **The noise band is 4 tasks, and no
> arm difference here comes close to it.** Per model, an exact two-sided sign
> test over the tasks the arms disagreed on gives **p = 0.73, 1.00, 1.00** —
> none significant. No individual task survives a Holm correction either.
> **The honest reading of every row above is "these two arms performed the
> same."**

**What is *not* within noise is the cost.** Arm B spent 2.5–2.6× fewer tokens on
every model, because a nine-tool surface ships nine JSON schemas in the context
of every request and a one-tool surface ships one. It was also no slower — a
little faster in median turn latency on all three.

**The hypothesis was that the gap would widen on smaller models. It did not.**
The largest gap is on the weakest tier (`glm-4.7`, the lowest scorer here), and
it points the *wrong way*: +5 points to the open-ended arm.

Two caveats stated rather than buried. The suite has less resolution than
fifteen independent tasks — `split-manifest` fails in **both** arms on the same
missing trailing newline, so it is a shared constant and not a discriminator.
And any prompt-quality bias runs *against* arm B: arm A's system prompt has been
in service since feat-005, while arm B's had never run a turn before this
measurement. A result where arm B merely ties is, if anything, understated.

Full numbers, the significance tests and the arm-fairness argument:
`docs/DECISIONS.md`. Raw output: `docs/evidence/feat-019.md`.

### Latency

| | median | p90 |
|---|---|---|
| Isolate cold start, warm Durable Object | **17 ms** | 26 ms |
| Isolate cold start, cold Durable Object (once per thread) | 605 ms | 927 ms |
| End-to-end turn, no tool call — `glm-4.7` | 2 006 ms | 3 331 ms |
| End-to-end turn, no tool call — `glm-5-turbo` | 1 095 ms | 3 812 ms |
| End-to-end turn, no tool call — `glm-5.2` | 4 020 ms | 10 141 ms |

Every one of the 80 cold-start calls reported `callsInThisIsolate = 1`, checked
per call — so "a fresh V8 isolate per call" is measured, not assumed.

## Docs

- `docs/PLAN.md` — milestones, scope boundaries, risks
- `docs/ARCHITECTURE.md` — design, schema, sandbox model
- `docs/TASKS.md` — task list with acceptance checks
- `docs/DECISIONS.md` — measurements log
- `AGENTS.md` — instructions for agents working in this repo

## Stack

TypeScript · Cloudflare Workers · Durable Objects (SQLite) · R2 · Worker Loaders
· pi · GLM
