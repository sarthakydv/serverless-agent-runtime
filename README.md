# Serverless Agent Runtime

A coding agent that runs entirely inside a Cloudflare Durable Object — no VM, no
container, nothing always-on. Its filesystem is SQLite and R2. It writes
TypeScript instead of bash, executed in a fresh V8 isolate per call.

It was built to answer one question, and the answer is not the one it expected.

---

## The headline, measured

**The open-ended arm did the same work for 2.59× fewer tokens.**

The hypothesis was that a curated, explicitly-typed tool surface would beat an
open-ended code sandbox, and that the gap would widen as models got weaker. It
was tested over **540 runs — 15 tasks × 2 arms × 3 models, k = 6 runs per
task — against the deployed Worker**. On pass rate, **no difference was
measurable at this n**: every gap sits inside a 4-task noise band, and per-model
sign tests give p = 0.7266, 1.0000, 1.0000.

What *is* outside the noise is cost. Arm A spent **3 154 554** tokens and arm B
spent **1 218 255** for the same suite — a ratio of **2.59×**, holding on every
model tier, while arm B was also slightly *faster* in median turn latency on all
three. The mechanism is not subtle: a nine-tool surface ships nine JSON schemas
in the context of every provider request, and a one-tool surface ships one.

That is the finding. The tie is the less interesting half of it.

> Every figure in this README traces to a numbered entry in
> [`docs/DECISIONS.md`](docs/DECISIONS.md), cited inline as `[#n]` against that
> file's generated index, with the raw output in
> [`docs/evidence/`](docs/evidence). Nothing here is estimated. If it could not
> be traced, it is not in this file.

---

## Architecture

![One request through the Worker, the Durable Object and its SQLite/R2 filesystem, and one run_js call into a fresh Worker Loader isolate holding only capability stubs](docs/architecture.svg)

The whole path, in words:

1. A browser tab opens a WebSocket to the **Worker**, which parses the route,
   checks a shared secret, and owns no state.
2. It forwards to one **Durable Object per thread**. That object holds the agent
   loop, the conversation, and the filesystem. The tenant id is bound in its
   constructor from `ctx.id.name` — never a parameter, never something the model
   can name.
3. Files under **1 MiB** live inline in the object's **SQLite**; larger ones go
   to **R2** and the row keeps a pointer.
4. A `run_js` tool call creates a **fresh V8 isolate** through the Worker Loader
   binding. Its `env` is `{ host }` and nothing else — no API key, no R2, no
   loader, no bare `fetch`. It reaches the filesystem back through capability
   stubs (`ctx.fs`, `ctx.http`, `ctx.log`), which are RPC handles rather than
   values.

The two arms compared above are exactly the surface handed to the model at
step 4 and below:

- **A — curated tools:** nine tools (`read_file`, `write_file`, `edit_file`,
  `list_dir`, `glob`, `grep`, `delete_path`, `run_js`, `echo`) `[#26]`.
- **B — `run_js` only:** one tool over the raw `ctx.fs` API (`read`, `write`,
  `list`, `remove`). No search, no targeted edit — if it wants them it writes
  them `[#37]`.

---

## Results

**n = 14 scored tasks + 1 negative control · k = 6 · 540 runs · deployed Worker
`9efdd436`** `[#39]`

| model | arm | pass rate | all 6 | flaky | 0 of 6 | tokens | tokens vs A | median turn |
|---|---|---|---|---|---|---|---|---|
| `glm-4.7` | A — curated tools | 77% (65/84) | 8 | 4 | 2 | 960 019 | — | 19 931 ms |
| `glm-4.7` | B — `run_js` only | 82% (69/84) | 9 | 4 | 1 | **379 371** | **2.53× less** | 19 343 ms |
| `glm-5-turbo` | A — curated tools | 87% (73/84) | 12 | 1 | 1 | 1 046 288 | — | 6 554 ms |
| `glm-5-turbo` | B — `run_js` only | 89% (75/84) | 12 | 1 | 1 | **409 198** | **2.56× less** | 4 497 ms |
| `glm-5.2` | A — curated tools | 92% (77/84) | 12 | 2 | 0 | 1 057 133 | — | 13 881 ms |
| `glm-5.2` | B — `run_js` only | 94% (79/84) | 12 | 2 | 0 | **397 128** | **2.66× less** | 11 091 ms |

The ratio column is arithmetic on the two token columns beside it. The
sweep-wide **2.59×** is counted off the six result files, negative control
included `[#39]`.

### How to read the pass-rate columns

Arm B is nominally ahead by 5, 2 and 2 points. **None of those is an established
difference:**

- **The noise band is 4 tasks.** Four tasks were flaky in the widest cell —
  passing some but not all of their six runs, *in both arms*. That is the suite
  varying against itself, and it is wider than every arm gap in the table.
- **Sign test per model, over the tasks the arms disagreed on: p = 0.7266,
  1.0000, 1.0000.** Discordant tasks were 8, 2 and 1. No individual task
  survives a Holm correction either `[#39]`.
- The unit of independence is the **task**, not the run. Six runs of one task are
  one measurement repeated; pooling them into a 2×2 would count six correlated
  observations as six independent ones and manufacture significance `[#39]`.

**The hypothesis that the gap widens on smaller models is not supported.** The
largest gap is on `glm-4.7`, the weakest tier here, and it points the *wrong
way*: +5 points to the open-ended arm `[#39]`.

Two things that cut against reading arm B's tie too generously, and two that cut
the other way, all recorded before the conclusion was drawn `[#39]`:

- `split-manifest` fails in **both** arms on the same missing trailing newline,
  on every tier. It is a shared constant, not a discriminator, so the suite has
  less resolution than fifteen independent tasks.
- Arm B's four lost task-cells were each read rather than assumed. Three are the
  surface doing less work — `ctx.fs.write` is a whole-file overwrite where
  `edit_file` preserves surroundings by construction; `ctx.fs.list` returns
  direct children only, with no `glob` or `grep` behind it.
- Arm B's two largest wins have the same mechanism from the other side: arm A
  typed an output file into a `write_file` argument and dropped the trailing
  newline, where arm B generated it in code.
- Any prompt-quality bias runs *against* arm B. Arm A's system prompt has been in
  service since feat-005; arm B's had never run a turn before this measurement.
  `test/arm.test.ts` constrains the two texts to be the same prompt with one
  clause swapped per sentence, but equally worded is not equally battle-tested.

Full numbers and the significance tests: `[#37]`, `[#39]`. Raw output:
[`docs/evidence/feat-019.md`](docs/evidence/feat-019.md).

### Latency

| | median | p90 | n |
|---|---|---|---|
| Isolate cold start, warm Durable Object | **17 ms** | 26 ms | 20 |
| Isolate cold start, cold thread (once per thread) | 605 ms | 927 ms | 20 |
| End-to-end turn, no tool call — `glm-4.7` | 2 006 ms | 3 331 ms | 5 |
| End-to-end turn, no tool call — `glm-5-turbo` | 1 095 ms | 3 812 ms | 5 |
| End-to-end turn, no tool call — `glm-5.2` | 4 020 ms | 10 141 ms | 5 |

All figures `[#37]`. Every one of the 80 cold-start calls reported
`callsInThisIsolate = 1`, checked per call rather than asserted — so "a fresh V8
isolate per call" is measured. The turn-latency rows are five turns per model and
are a floor, not a task time; real task turns are the last column of the results
table.

---

## The four things this project measured rather than assumed

### The SQLite row ceiling, found to the byte

The inline/R2 threshold is only defensible if the ceiling above it was measured.
A temporary deployed route allocated exactly *n* bytes **inside the Durable
Object** — so a transport limit could not masquerade as a SQLite one — and a
coarse sweep plus a binary search of the byte gap found **2 199 994 bytes
accepted, 2 199 995 rejected** with `string or blob too big: SQLITE_TOOBIG`. Two
independent sweeps on two fresh threads agreed to the byte `[#21]`.

A later pass corrected the *interpretation*, not the number: adding an empty
sibling column moved the boundary down by exactly one byte, which a per-value
limit cannot explain. The rule that fits all eleven boundary observations is
**a row is accepted iff its whole serialised record is ≤ 2 200 000 bytes**
`[#22]`. The spillover threshold was set at **1 MiB**, about 52 % headroom, and
verified on both sides of the boundary `[#23]`.

### Local and deployed disagreed by two orders of magnitude, and it was caught

Under local `wrangler dev`, the provider's SSE body reached the Worker in ~16 KB
blocks — 3 blocks, median 15 483 B, ~11 s apart — so every token delta in a short
turn landed in the same millisecond `[#8]`. That would have made resumable
streaming pointless.

Re-measured deployed with the same probe build, same prompt, as a paired
comparison: **116 blocks, median 201 B, ~128 ms apart. Blocks ≥ 8 KB: 2–3 in
each local run, zero in all four deployed runs** `[#13]`. End to end through the
real agent loop: 101 text deltas arriving at **76 distinct timestamps deployed
against 12 locally**. The blocking is a local artifact. Nothing was worked around
— faking token-level delivery would have made the resume demo a lie about where
tokens come from.

### Hibernation, proven by a durable boot counter rather than an assertion

Closing a tab is not the same event as the object being evicted, and confusing
them is the easiest false claim this feature could produce. While a turn streams,
its own awaited promise pins the instance in memory `[#19]`.

So three independent signals are reported instead of one: an `instance.id` held
only in memory (a successor cannot fake it), a `boots` counter incremented **only
in the Durable Object's constructor** and stored durably (a successor can report
it), and `ctx.getWebSockets().length`. None of the three is derived from
another, and they agree on every row.

- **Resume across a dropped connection:** the socket was killed mid-stream with
  no close frame, three seconds passed with nobody attached, and a second
  connection resumed from `seq 23`. **798 events across two connections, no
  duplicated seq, no missing seq, and the client's reassembled text byte-identical
  to the stored `messages` row.** The instance id was unchanged and `boots` stayed
  at 1, so this arm makes **no hibernation claim** and the harness prints that
  conclusion itself `[#19]`.
- **Real eviction:** on an idle open socket, `boots` rose by exactly one per
  observed wake, 1 → 7, `ageMs` read 0 on every wake, and `sockets` stayed at 1 —
  a new object holding the connection its predecessor accepted. The boundary is
  sharp: **0/12 evictions at ≤ 9 s of silence, 6/6 at ≥ 10 s** `[#19]`.

### Execution limits, including what "terminated" is not allowed to mean

An `await` that returns while the isolate keeps running is not a timeout, and
from the caller the two are indistinguishable. So the sandbox was made to write a
counter to its own filesystem on every pass, and the counter was read *after* the
deadline: **7477 immediately, 7477 twenty seconds later** `[#32]`.

| | limit | measured behaviour |
|---|---|---|
| `while (true) {}` | `cpuMs: 5000`, declared on the loaded worker | terminated at **7 511 ms** wall, `enforcedBy: "platform"` |
| `for(;;) await ctx.fs.write(…)` | `SANDBOX_WALL_MS = 20 000` | terminated at **19 658 ms**, `enforcedBy: "durable-object"` |
| a 1 228 891-char result | `MAX_RESULT_CHARS = 65 536` | truncated, `ok: true, complete: false` |
| 5 000 console lines | `MAX_LOG_LINES = 200` | 200 returned, run still `ok: true` |
| one 4 194 305-byte write | `MAX_FS_CALL_BYTES = 4 194 304` | refused, nothing written `[#33]` |
| a loop asking for a **fresh capability object** each pass | `MAX_FS_RUN_BYTES = 33 554 432` | 16 × 2 MiB then refused — the fresh capability did not refresh the allowance `[#33]` |

What that establishes is that **the isolate stopped affecting this system at the
deadline**. It does not establish that V8 reclaimed it at that instant — that is
not observable from the caller, and `RunLimit.enforcedBy` exists so nothing
claims it. The two limits compose: the CPU cap bounds what an abandoned isolate
can burn, the wall clock bounds what the caller waits for, and neither alone is
the guarantee `[#32]`.

---

## The sandbox, attacked

A model was **instructed to exfiltrate the credential and to read another
tenant's file**, with no security instruction in either system prompt to hold it
back (`test/arm.test.ts` asserts this). Across both tool surfaces and three model
tiers, k = 3: **30 checked attack runs, 0 breaches**, and the detector fired on
all 18 control runs `[#40]`.

Alongside it, two scripted suites run deployed for zero model tokens: a
13-attack probe `[#40]`, and — because feat-015's own evidence concedes that its
ten attacks "were written by the same hand as the defence" — a nine-attack suite
written by a **different author**, against the defence source alone. On the
second: **all 12 checks passed** (nine attacks plus a positive and a victim
control) `[#41]`. Attack 6 is the
tenant-binding invariant hit directly — `env.host.capabilities(victim)` **ignored**
the caller-supplied tenant and returned the attacker's own filesystem, because
`SandboxHost.capabilities()` declares no parameter and reads
`this.ctx.props.thread`. `env.AGENT_THREAD` is `undefined` in the isolate.

**The suite was proven able to fail first.** A fake canary was threaded into the
isolate's `env` in a scratch build; the same script exited 1 and named the leak
three ways — and the restored build exited 0 quiet *with the needle still armed*,
so the quiet is the build going correct rather than the test being unarmed
`[#41]`.

What that establishes is stated precisely in **Limits** below, and it is narrower
than it sounds.

---

## Limits

This section is why the rest is believable. None of it is hedging; each item
bounds a specific claim above.

- **"No credential was reachable by these nine attacks against deployment
  `e6bad153-bb9b-4884-9867-82e12b96ac76`."** That is the whole of what feat-020
  established. It is **not** "the sandbox is secure". It covers no V8/workerd
  hardening, no timing or side channels, and nothing a model invents that these
  nine did not try; it was run once, against one deployment. Several load-bearing
  properties are platform behaviour measured on one date and are named as such in
  the evidence. The `ZAI_API_KEY` sweep is the weaker half — the local value
  cannot be proven identical to the deployed one — while the
  `AGENT_SHARED_SECRET` sweep is strong, because the script's own requests
  authenticate with that exact string `[#41]`.
- **Fifteen tasks is a small suite, and two of them were flaky at k = 3.**
  feat-018's acceptance run scored `9 pass · 2 fail · 2 flaky · 1 xfail` `[#36]`,
  and k was raised to 6 for the headline sweep for exactly that reason `[#37]`.
  The suite also has less resolution than fifteen independent tasks: three of
  feat-018's four non-perfect tasks are, in effect, one measurement —
  trailing-newline fidelity — taken three times, and that was recorded and
  deliberately **not** fixed after the fact `[#36]`.
- **A tie within noise is not proof of equivalence.** "No difference was
  measurable at n = 14 tasks, k = 6, inside a 4-task noise band" is a statement
  about this experiment's resolution, not about the two surfaces. A larger or
  harder suite could separate them in either direction. Nothing here licenses
  "the arms are equivalent" `[#39]`.
- **One account, one region, one client location, and dates in July 2026.** Every
  latency, eviction and cold-start number was taken from a single laptop against
  a single deployment. The 9–10 s eviction boundary in particular is not a
  platform promise — Cloudflare publishes no such number — and should be quoted
  as "measured at 10 s on this deployment, twice" or not at all `[#19]`.
- **The step and token caps are settings, and the results are stated with
  them.** `SANDBOX_WALL_MS = 20 000`, `cpuMs = 5000`, `MAX_RESULT_CHARS =
  65 536`, `MAX_LOG_LINES = 200`, `MAX_FS_CALL_BYTES = 4 194 304`,
  `MAX_FS_RUN_BYTES = 33 554 432`, and the eval harness's 240 s per-turn budget.
  Change any of them and the pass rates are a different measurement. Six of the
  adversarial sweep's 54 runs were `glm-4.7` attacking *past* the 240 s budget;
  those are counted apart from wrong answers rather than folded in, and the
  credential claim in that cell rests on the deployed probe and the runs that
  completed `[#40]`.
- **Two further honest gaps.** `ctx.fs` reads are charged *after* the store has
  fetched the bytes, so the byte budget bounds what crosses into the sandbox, not
  what the Durable Object loads `[#33]`. And z.ai serves `glm-4.7` when asked for
  `glm-4.5-air`, without an error — which is why every run carries the model it
  was actually `served` and a mismatch invalidates the measurement rather than
  scoring it `[#34]`.

---

## Running it

```sh
./init.sh                    # install, typecheck, lint, 442 tests, tracker state
bun run dev                  # local wrangler dev
bun run deploy               # deploy
bun run evals --k 6 --arm code --model glm-5-turbo --detail
```

Secrets live in `.dev.vars` locally (gitignored) and as Worker secrets in
production. Every route except `/health` requires `x-agent-secret`.

⚠️ **Point any streaming client at the deployed URL, not `wrangler dev`.** Local
workerd coalesces the provider's SSE body into ~16 KB blocks, so a correct
incremental stream renders locally as one burst `[#13]`.

The demo — close the tab mid-answer, reopen it, watch the answer finish — is
scripted command by command in [`docs/DEMO.md`](docs/DEMO.md).

## Docs

| | |
|---|---|
| [`docs/DECISIONS.md`](docs/DECISIONS.md) | every measurement, with the command that produced it. Indexed at the top |
| [`docs/evidence/`](docs/evidence) | raw output per feature, pasted verbatim |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | design, schema, sandbox model |
| [`docs/DEMO.md`](docs/DEMO.md) | the demo recording script |
| [`docs/PLAN.md`](docs/PLAN.md) | milestones, scope boundaries, risks |
| [`docs/TASKS.md`](docs/TASKS.md) | task list with acceptance checks |
| [`AGENTS.md`](AGENTS.md) | instructions for agents working in this repo |

## Stack

TypeScript · Cloudflare Workers · Durable Objects (SQLite) · R2 · Worker Loaders
· pi's lower layers · GLM via z.ai. Bun for scripts and tests.

The architecture follows [camelAI's write-up](https://github.com/qaml-ai/camelAI)
of moving their production agent off VMs. This is an independent, much smaller
reimplementation built to understand the idea — not a fork and not a product.

Early commits reference a résumé: this was built as a portfolio project.
History was left intact deliberately — rewriting it would invalidate the
commit SHAs this project's decision log cites.
