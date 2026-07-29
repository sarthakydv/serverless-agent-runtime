# Serverless Agent Runtime

A coding agent that runs entirely inside a Cloudflare Durable Object — no VM, no
container, nothing always-on. Its filesystem is SQLite and R2. It writes
TypeScript instead of bash, executed in a fresh V8 isolate per call.

> **Status: planning.** Nothing is built yet. Numbers below are marked TBD until
> measured — see `docs/DECISIONS.md`.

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
  by prompt — including against an adversarial task that tries to break it.
- **Resumable streams.** Close the tab mid-response, reopen, lose nothing.

## The measured result

Does a constrained, explicitly-typed tool surface beat an open-ended code
sandbox — and does the gap widen on smaller models?

_TBD — see `docs/TASKS.md` T4.3. Results reported whether or not they support
the hypothesis._

## Docs

- `docs/PLAN.md` — milestones, scope boundaries, risks
- `docs/ARCHITECTURE.md` — design, schema, sandbox model
- `docs/TASKS.md` — task list with acceptance checks
- `docs/DECISIONS.md` — measurements log
- `AGENTS.md` — instructions for agents working in this repo

## Stack

TypeScript · Cloudflare Workers · Durable Objects (SQLite) · R2 · Worker Loaders
· pi · GLM
