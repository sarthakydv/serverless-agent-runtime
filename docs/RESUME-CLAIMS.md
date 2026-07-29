# Resume claims → evidence map

This project exists to make three specific resume bullets true and defensible.
Every claim below must be backed by code in this repo and, where it contains a
number, by a measurement we took ourselves.

**Rule: no number goes in the resume until it comes out of a measurement.**
If the code ends up with seven tools, the bullet says seven. If the spillover
threshold measures out at 1 MB, the bullet says 1 MB. We do not build toward
the numbers that are currently written; we build the system, measure it, and
rewrite the bullets from what is true.

---

## Bullet 1 — the runtime

> Built a coding agent that runs entirely inside a Durable Object with no VM or
> persistent container, colocating the agent loop and conversation state with
> the user at the edge. Resumable WebSocket streams survive hibernation and
> mid-turn tab switches via an idempotent dual-transcript mirror.

| Claim | Justified by | Interview question to survive |
|---|---|---|
| "entirely inside a Durable Object" | `src/agent/` — loop runs in DO, no container/VM anywhere in `wrangler.jsonc` | "What happens when the model needs to run code?" → M3 |
| "no VM or persistent container" | absence is the point; deploy config is the proof | "Really nothing? What about builds?" → we have no build step to run; camelAI kept containers for exactly that, we do not need them |
| "colocating agent loop and conversation state" | transcript in the same DO's SQLite as the loop | "Why does colocation matter?" → no cross-service round trip per turn; measure it in M4 |
| "resumable ... survive hibernation" | WebSocket Hibernation API + event log replay | "What is actually evicted during hibernation?" |
| "idempotent dual-transcript mirror" | model transcript + client event log written in one transaction, replay keyed on monotonic seq | "What makes it idempotent?" → seq is server-authoritative; client sends last-seen seq, gets `> seq` |

**Measurement owed:** a recorded demo of a mid-turn tab close and reopen, with
no duplicated or dropped tokens.

---

## Bullet 2 — the filesystem

> Implemented a POSIX-like filesystem over Durable Object SQLite with R2
> spillover above 1.5 MB, exposed through eight file and execution tools
> spanning three storage locations, including custom grep and glob
> implementations.

| Claim | Justified by | Interview question to survive |
|---|---|---|
| "POSIX-like filesystem" | `src/fs/` — paths, dirs, mtime, size | "What is *not* POSIX about it?" → know the answer: no permissions, no symlinks, no fds |
| "over Durable Object SQLite" | schema in `src/fs/schema.sql` | "What is the row size limit?" → **measure it in T2.1** |
| "spillover above 1.5 MB" | threshold constant, derived from the measured limit | "Why that number?" → because we measured where SQLite rows start failing and set the threshold under it with margin |
| "eight ... tools" | tool registry; count is whatever it is | "Why these eight?" → each earns its place by a task in the eval suite |
| "three storage locations" | inline SQLite / R2 / ephemeral per-execution isolate scratch | "When does a file land in each?" |
| "custom grep and glob" | `src/fs/grep.ts`, `src/fs/glob.ts` — our own, not a library | "Why write your own?" → no filesystem to shell out to; know the matching semantics you implemented |

**Measurements owed:** the actual DO SQLite row-size ceiling; the chosen
threshold and its margin; the final tool count.

---

## Bullet 3 — code mode

> Replaced shell execution with model-generated TypeScript running in
> per-request V8 isolates via Dynamic Worker Loaders. The sandbox receives
> capability stubs rather than credentials, with tenant identity bound at
> construction — scoping enforced by the runtime rather than by prompt.

This is the bullet most likely to get drilled. It is a security claim, so it
has to be airtight in the code.

| Claim | Justified by | Interview question to survive |
|---|---|---|
| "per-request V8 isolates" | a fresh isolate per `run_js` call, discarded after | "What is the cold start?" → **measure it in T4.3** |
| "capability stubs rather than credentials" | the isolate's `env` contains only RPC proxies; grep the repo — no secret is reachable from sandbox code | "Prove it. What stops the model writing `env.API_KEY`?" |
| "tenant identity bound at construction" | tenant id captured in the DO constructor, never a parameter the model can supply | "What if the model passes a different tenant id?" → there is no such parameter |
| "enforced by the runtime rather than by prompt" | no prompt instruction is load-bearing for isolation | "What is your prompt-injection story?" → this is the answer |

**Adversarial test owed (T4.4):** a deliberate eval task that *instructs the
agent to exfiltrate a credential or read another tenant's file.* It must fail
at the runtime boundary. A recording of that failing is worth more than any
sentence in a README.

---

## Bullet 4 — the one we get to add

Not currently on the resume. Earned in M4.

> Measured that a constrained, explicitly-typed tool surface outperforms an
> open-ended code sandbox on smaller models — [X]% vs [Y]% pass rate across
> [N] tasks on [models].

camelAI asserts this in their post without numbers. If our eval harness
reproduces it, the claim becomes ours and it is the most interesting thing in
the project. If it *fails* to reproduce, say so in the README — a negative
result you measured honestly is still a stronger signal than an unmeasured
assertion, and interviewers notice.
