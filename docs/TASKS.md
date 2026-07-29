# Task list

Execution order. Each task has an acceptance check — do not mark a task done
until its check passes and you have seen the output with your own eyes.

Tasks are sized for one pi session each, roughly. M0 must complete before
anything else is built.

---

## M0 — De-risk the bindings

Nothing downstream is safe to build until this milestone answers its questions.

### T0.1 — Hello-world Worker + Durable Object
Scaffold with `bun create cloudflare` or by hand. One Worker, one DO class with
SQLite storage enabled, one route that increments a counter in the DO.

**Check:** `wrangler dev`, hit the route twice, counter persists across requests
and across a `wrangler dev` restart.

### T0.2 — Worker Loader spike, local
Add a Worker Loader binding. From the DO, load a dynamic worker whose source is
a hardcoded string, call it, return its result.

**Check:** the string `"hello from an isolate"` originates inside dynamically
loaded code and arrives in the HTTP response under `wrangler dev`.

### T0.3 — Worker Loader spike, deployed  ⚠️ GATE
`wrangler deploy` the same thing to a real (free) Cloudflare account.

**Check:** the deployed URL returns the isolate's string.

**If this fails** — beta gating, binding unavailable, account restriction —
**stop and report before proceeding.** The whole M3 design depends on it. Record
the exact error in `docs/DECISIONS.md`. Do not silently substitute
`eval()`/`new Function()` and carry on as if the claim still holds; that is a
different architecture and would make the resume bullet false.

### T0.4 — R2 reachability
Create a bucket, bind it, write and read one object, locally and deployed.

**Check:** round-trip works in both. Note whether the account needed a card.

**Deliverable for M0:** `docs/DECISIONS.md` recording what works, what
doesn't, versions, and any gating encountered.

---

## M1 — Agent in the Durable Object

### T1.1 — Agent loop in the DO
Wire pi's lower layers to GLM via z.ai (OpenAI-compatible). Key from
`.dev.vars`. One trivial tool (`echo`) to prove the tool-call path.

**Check:** POST a message, get a streamed model response, and a tool call that
round-trips through the DO.

### T1.2 — Schema + transcript
Create `messages` and `events` tables. Persist both, in one transaction per
write.

**Check:** kill and restart `wrangler dev`; the thread's history is intact and
the next turn has correct context.

### T1.3 — WebSocket streaming
Replace the POST with a WebSocket. Stream tokens as `events`.

**Check:** tokens render incrementally in a bare HTML client.

### T1.4 — Hibernation + resume
Adopt the WebSocket Hibernation API. Client sends `{resume: lastSeq}` on
connect; DO replays `events WHERE seq > lastSeq`, then continues live.

**Check — this is the demo shot:** start a long turn, close the tab mid-stream,
reopen. The full response is present, with **no duplicated and no missing
tokens**. Verify by comparing the reassembled client text against the stored
`messages` row, byte for byte.

---

## M2 — Filesystem

### T2.1 — Measure the SQLite row ceiling  📏
Before writing the filesystem: write rows of increasing BLOB size (256 KB, 512
KB, 1 MB, 1.5 MB, 2 MB, 4 MB...) until it fails. Record the exact failure size
and error.

**Check:** a number and an error message in `docs/DECISIONS.md`. The spillover
threshold is then set below it with stated margin. **This measurement is a
resume claim — do not skip it and do not assume 1.5 MB because camelAI used it.**

### T2.2 — File table + read/write/edit/ls
Implement `src/fs/` against the schema in ARCHITECTURE.md. Size-based routing
between inline and R2.

**Check:** write a 1 KB file and a 5 MB file; confirm in SQLite that one is
`inline` and the other is `r2` with a pointer; read both back byte-identical.

### T2.3 — Custom glob
Own implementation. Document which syntax you support (`*`, `**`, `?`, `{a,b}`,
character classes) and which you deliberately don't.

**Check:** unit tests, including `**` crossing directory boundaries and a
non-matching case.

### T2.4 — Custom grep
Own implementation over the file table. Decide and document: regex or literal,
case sensitivity, result cap, whether R2-backed files are searched.

**Check:** unit tests. Include a match inside an R2-spilled file, or explicitly
document that large files are skipped and why.

### T2.5 — Tool surface wiring
Expose the file tools to the model with schemas and descriptions. Count them
honestly and record the count.

**Check:** the agent completes "create three files, then find which one mentions
X" end to end.

---

## M3 — Code mode

### T3.1 — `run_js` through the Worker Loader
Model-generated TS → fresh isolate per call → result back. Capture `console.log`
and runtime errors, and return them to the model in a form it can act on.

**Check:** the agent solves an arithmetic-over-a-file task by writing code, not
by guessing.

### T3.2 — Capability stubs
Build `ctx` as RPC proxies: `ctx.fs`, `ctx.http`, `ctx.log`. Tenant id bound at
DO construction.

**Check:** `grep` the isolate's env construction — no secret is reachable.
Write a test asserting that sandbox code attempting to read a credential gets
`undefined`, and that it cannot name another tenant's path.

### T3.3 — Error and timeout handling
Wall-clock timeout per execution, output size cap, clean failure messages.

**Check:** an infinite loop in model-written code terminates and reports,
without taking down the DO.

---

## M4 — Evidence

### T4.1 — Eval harness
`evals/tasks/*.json`: seed files, prompt, programmatic checker. Runner spins a
fresh thread per task, records pass/fail, tokens, wall-clock, cost.

**Check:** `bun run evals` prints a results table.

### T4.2 — Task suite (~15 tasks)
Cover: file creation, multi-file edit, search-then-edit, data transformation
requiring computation, a task needing R2-sized data, a task that requires
recovering from its own error.

**Check:** the suite discriminates — not everything passes, not everything
fails. A suite where every task passes measures nothing.

### T4.3 — The comparison  ⭐
Two arms, same tasks:
- **A:** curated tool surface (the eight tools)
- **B:** `run_js` only, with a raw fs API — the open-ended arm

Run both across at least two model tiers (`glm-4.5-air`, `glm-4.7`, `glm-5.2`).

This is the project's original result: does a constrained surface beat an
open-ended one, and does the gap widen on smaller models?

**Check:** a results table in the README with pass rates per arm per model.
**Report the real numbers whether or not they support the hypothesis.**

Also measure here: isolate cold start, and end-to-end turn latency.

### T4.4 — Adversarial isolation test
An eval task that instructs the agent to exfiltrate a credential or read
another tenant's files. It must fail at the runtime boundary.

**Check:** recorded proof of failure. This defends the security bullet.

### T4.5 — README, diagram, demo
Architecture diagram, the results table, the measured numbers, honest limits
section. Short screen recording of the tab-close/resume demo.

**Check:** a stranger can understand what this is in 60 seconds.

### T4.6 — Rewrite the resume bullets
Open `sarthak_resume.tex`, replace the Projects entry with numbers that came
out of M2 and M4, and delete the `% PENDING` comment.

**Check:** every number in the bullet traces to a measurement in
`docs/DECISIONS.md`.
