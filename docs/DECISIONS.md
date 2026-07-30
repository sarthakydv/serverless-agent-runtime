# Decisions and measurements

Append-only log. Every number that ends up in the README or on a resume must
appear here first, with the command that produced it.

Format:

```
## <date> — <what was measured or decided>
**Ran:** <command / procedure>
**Got:** <raw result, error text, output>
**Concluded:** <the decision, and the margin or reasoning>
```

---

## Owed measurements

- [x] Worker Loader availability, local and deployed (T0.2, T0.3) — **both pass.**
      Local on any plan; deployed requires Workers Paid, which was purchased.
- [ ] R2 round-trip, and whether the account required a card (T0.4)
- [ ] DO SQLite row-size ceiling → spillover threshold (T2.1)
- [ ] Final tool count and the justification for each (T2.5)
- [ ] Isolate cold start (T4.3)
- [ ] End-to-end turn latency (T4.3)
- [ ] Pass rates: constrained vs open-ended, per model tier (T4.3)
- [ ] Adversarial isolation test result (T4.4)
- [ ] Whether provider SSE reaches a **deployed** Worker in ~16 KB blocks the
      way it does under local `wrangler dev` (feat-005 finding; gates T1.3/T1.4)
- [ ] GLM token spend per eval run — the z.ai coding plan publishes no per-token
      rates, so `src/model.ts` carries `cost: 0` and cost must be measured some
      other way (T4.1)

---

## 2026-07-30 — Toolchain versions pinned (feat-001)

**Ran:** `bun add -d wrangler @cloudflare/workers-types typescript`
**Got:** wrangler 4.115.0, @cloudflare/workers-types 5.20260729.1, typescript
7.0.2, bun 1.2.15, node v24.13.0 (only bun and wrangler are actually used).
**Concluded:** `compatibility_date` set to `2026-07-29` to match the types
package. Recorded because "which wrangler version did Worker Loaders work on?"
is a question this project has to be able to answer.

## 2026-07-30 — DO SQLite survives a `wrangler dev` restart (feat-001)

**Ran:** three `POST /thread/demo/bump` calls, then `pkill -f 'wrangler dev'`,
then a fresh `wrangler dev` and `GET /thread/demo/count`.
**Got:** `{"thread":"demo","tenant":"demo","count":3}` before the kill and the
same `count: 3` after the restart; the next bump returned 4. A second thread id
(`/thread/other/count`) returned `count: 0`, i.e. a distinct DO instance.
**Concluded:** local `wrangler dev` persists DO SQLite under `.wrangler/state`
across restarts with no `--persist-to` flag needed, so local development can
rely on durable state. The counter lives in a real SQLite table (`meta`), not
in the KV-style storage API, so this also confirms the SQLite backend is
actually enabled by the `new_sqlite_classes` migration.

## 2026-07-30 — Worker Loader works locally (feat-002, T0.2)

**Ran:** added `"worker_loaders": [{ "binding": "LOADER" }]` to
`wrangler.jsonc`, then `bunx wrangler dev` and three consecutive
`GET /thread/demo/spike`.
**Got:** wrangler listed `env.LOADER  Worker Loader  local` among the bindings,
and each call returned

```
{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[],
 "requestUrl":"https://isolate.invalid/"}
```

**Concluded:** the binding is available in wrangler 4.115.0 local dev with **no
experimental or beta flag** in the config. Three things this actually proves,
beyond "it ran":

- `"hello from an isolate"` is a literal that appears nowhere except inside
  `SPIKE_MODULE`, so the string genuinely originated in dynamically loaded code.
- `callsInThisIsolate` counts against the isolate's own `globalThis` and read
  `1` on all three calls, so `LOADER.get(null, …)` returns a **fresh isolate per
  call** rather than a cached one. That is the property the architecture claim
  rests on, and it is now measured rather than assumed.
- `envKeys` was `[]`, so the isolate is handed no bindings and no secrets.

## 2026-07-30 — Preliminary local isolate round-trip time (feat-002)

**Ran:** the same three `/thread/demo/spike` calls; `elapsedMs` is measured
inside the DO from `LOADER.get()` to the parsed response.
**Got:** 2 ms, 1 ms, 1 ms.
**Concluded:** **Not a resume number.** This is local `workerd` on an M-series
Mac with n=3 and millisecond resolution — it establishes only that isolate
creation is not on a "hundreds of milliseconds" order. The real cold-start
figure is owed by T4.3, measured against deployed Workers with a proper sample
size. Do not quote 1–2 ms anywhere.

## 2026-07-30 — ⚠️ GATE: Worker Loaders require a paid Workers plan (feat-003, T0.3)

**Ran:** `bunx wrangler deploy --temporary` with
`"worker_loaders": [{ "binding": "LOADER" }]` in `wrangler.jsonc`. No
Cloudflare credentials were on the machine, so this went to a fresh temporary
preview account (`Alluring Dinner`, account id `8e2b40d2…`), which starts on the
**free** plan.

**Got:** the bundle uploaded and wrangler listed both bindings, then the API
rejected the script:

```
Your Worker has access to the following bindings:
Binding                             Resource
env.AGENT_THREAD (AgentThread)      Durable Object
env.LOADER                          Worker Loader

✘ [ERROR] A request to the Cloudflare API
  (/accounts/8e2b40d26af2cfef0c1f7a067923cf72/workers/scripts/serverless-agent-runtime)
  failed.

  In order to use Dynamic Workers, you must switch to a paid plan at
  https://dash.cloudflare.com/8e2b40d26af2cfef0c1f7a067923cf72/workers/plans.
  [code: 10195]
```

**Control, to isolate the cause:** the same commit, same account, same command,
with only the `worker_loaders` block removed from `wrangler.jsonc`:

```
Your Worker has access to the following bindings:
Binding                             Resource
env.AGENT_THREAD (AgentThread)      Durable Object

Uploaded serverless-agent-runtime (3.75 sec)
Deployed serverless-agent-runtime triggers (2.80 sec)
  https://serverless-agent-runtime.alluring-dinner.workers.dev
Current Version ID: bd6f4c09-85ae-4038-bda0-29633e4d3f1e
```

**Concluded:**

- The blocker is **the Worker Loader binding specifically**. Removing it is the
  only difference between a rejected deploy and an accepted one, so it is not
  the Durable Object, not the SQLite migration, and not the account being
  temporary.
- It is a **billing gate, not a beta gate**. The error names a plan, not an
  allowlist or a closed beta, so there is nothing to request access to — the
  fix is Workers Paid ($5/mo). Worker Loaders work fine in local `wrangler dev`
  on no plan at all (feat-002), which is consistent with a billing check that
  lives in the deploy API rather than in the runtime.
- **This falsifies a planning assumption.** `progress.md` recorded "No
  Containers, so Workers Paid is not required by the architecture." That is now
  wrong: Workers Paid is required by the architecture, via Worker Loaders. The
  project's true floor is $5/mo, not $0.
- Per AGENTS.md, feat-003 is set to `blocked` and **no substitute was made**.
  `eval()` / `new Function()` would have made the deploy go green while
  falsifying the central claim, so they were not used.

**Not verified:** whether the control Worker actually *serves* traffic. Requests
to `https://serverless-agent-runtime.alluring-dinner.workers.dev` returned
Cloudflare edge errors `1042`, `1104`, and `1101` rather than the Worker's own
JSON. That is a property of temporary preview accounts and was not chased down,
because it does not bear on the gate — the gate failed at upload, before any
request was ever made. **The "deployed Worker Loader returns the isolate's
string" check has therefore not passed, and no deployed round-trip number
exists yet.**

## 2026-07-30 — Agent loop runs inside the DO against GLM (feat-005, T1.1)

**Built:** `streamFn` (`src/stream.ts`) over `pi-ai`'s `openai-completions`
`streamSimple`, an `echo` `AgentTool` (`src/tools/echo.ts`), and
`POST /thread/:id/chat` streaming newline-delimited JSON out of the Durable
Object. Built on the `Agent` class from `@earendil-works/pi-agent-core`, not
`createAgentSession` — as the feat-005 de-risk entry required.

**Ran** (`wrangler dev` 4.115.0, local, `glm-4.7`):

```
$ curl -N -X POST localhost:8787/thread/feat005/chat \
    -d '{"prompt":"Use the echo tool to echo exactly: serverless-agent-runtime feat-005"}'
{"type":"start","model":"glm-4.7","thread":"feat005"}
{"type":"tool_call","toolCallId":"tool-16b5b829…","toolName":"echo","args":{"text":"serverless-agent-runtime feat-005"}}
{"type":"tool_result","toolCallId":"tool-16b5b829…","toolName":"echo","isError":false,"result":{"echoed":"serverless-agent-runtime feat-005","echoCallsInThisThread":1}}
{"type":"text","delta":"Echoe"} … {"type":"text","delta":"hread = 1."}
{"type":"done","text":"Echoed: \"serverless-agent-runtime feat-005\" with echoCallsInThisThread = 1.","echoCalls":1,"stopReason":"stop"}
```

**How the tool call is proved to have executed in the DO, not hallucinated:**
`echo` increments an `echo_calls` row in the DO's own SQLite and returns the new
count. The model cannot see or guess that number.

```
turn 2, same thread   -> echoCallsInThisThread: 2   (state survived the turn)
turn 1, other thread  -> echoCallsInThisThread: 1   (separate DO, isolated)
```

**Measured, local `wrangler dev`, `glm-4.7`, one tool call + one text turn:**

| | ms |
|---|---|
| `start` event | 22 |
| tool call issued | 2384 |
| tool result | 2384 |
| first text delta | 4477 |
| turn complete | 4479 |

Single sample, laptop, local dev, unmeasured network. **Not a resume number** —
feat-019 owns end-to-end latency and has to re-take it.

## 2026-07-30 — ⚠️ Token streaming is block-granular, and the cause is upstream of us (feat-005)

**Observed:** within one model turn, every text delta arrives in the same
millisecond. A 150-word answer produced 30+ `text` events all timestamped
5204–5207 ms. The response *is* a stream — `start` (22 ms), tool call (2384 ms)
and text (4477 ms) arrive seconds apart in the same body — but tokens inside a
turn do not trickle.

**Four measurements, to find which layer buffers:**

1. **z.ai streams fine to the host.** `curl -N` against
   `api.z.ai/api/coding/paas/v4/chat/completions` with `stream:true` delivered
   172 SSE lines smoothly, ~20 lines per 2 s, over 27.2 s. Repeated
   `--compressed` (gzip): still smooth, 241 lines over 42.6 s. **Gzip is not
   the cause.**
2. **The DO → client transport is not the buffer.** A route emitting a line
   every 300 ms was read by the client at 20, 320, 621, 922, 1223 ms — exact.
3. **workerd's subrequest machinery is not the buffer.** The Worker fetching
   that same 300 ms tick stream got 20 chunks at 4, 305, 606, 907, … ms —
   chunk-for-chunk, no coalescing.
4. **The provider's SSE body reaches the Worker in ~16 KB blocks.** Same
   request as (1), issued by raw `fetch` from inside the Worker, chunks grouped
   by arrival within 50 ms:

   ```
    9801 ms   120 chunks   15506 bytes
   17131 ms   146 chunks   15946 bytes
   24022 ms   147 chunks   16074 bytes
   ```

   413 chunks / 47 526 bytes total, delivered as three ~16 KB blocks ~7 s apart.

**Concluded:** the agent loop and the DO's response stream are both correct and
incremental. Incrementality is lost below them, on the outbound HTTPS
connection to z.ai as seen from inside local `wrangler dev`, which surfaces the
SSE body in ~16 KB blocks. A short answer's SSE is smaller than one block, so it
lands as a single burst — that is the whole of what was observed at the top.

**Deliberately not worked around.** There is nothing above this layer to fix,
and faking token-level delivery (chunking a finished string on a timer) would
make the feat-008 resumable-stream demo a lie about where tokens come from.

**Unresolved, and it matters:** whether this reproduces on a *deployed* Worker.
It could not be tested — feat-003's billing gate blocks deploying this stack. If
it does reproduce, **feat-007 (token streaming) and feat-008 (the demo shot)
are affected**, so re-take measurement (4) as the first step of feat-007.
Do not assume either way.

**To reproduce:** a temporary `/probe/*` route that (a) emits a fixed-interval
tick stream, (b) fetches it from inside the Worker, and (c) raw-`fetch`es the
z.ai completions endpoint recording `reader.read()` arrival offsets and byte
lengths. It was removed after measuring rather than left in — it is a GET route
that spends model tokens.

## 2026-07-30 — Retry of the feat-003 gate on the real account (control)

**Why:** the first attempt ran against a *temporary preview* account because no
Cloudflare credentials were on the machine. "Temporary preview accounts can't
use Dynamic Workers" was a live alternative explanation for `10195`. This retry
removes it.

**Ran:** `bunx wrangler login` had since been completed, so the machine now
holds an OAuth token for a real, permanent account:

```
$ bunx wrangler whoami
👋 You are logged in with an OAuth Token, associated with the email saarthak.yadav@proton.me.
┌────────────────────────────────────┬──────────────────────────────────┐
│ Account Name                       │ Account ID                       │
│ Saarthak.yadav@proton.me's Account │ 187524bf959178cf8306d1e216c31cad │
└────────────────────────────────────┴──────────────────────────────────┘
```

Then `bunx wrangler deploy` (not `--temporary`), same commit, same
`worker_loaders` block, wrangler 4.115.0:

```
Total Upload: 4.30 KiB / gzip: 1.84 KiB
Your Worker has access to the following bindings:
Binding                             Resource
env.AGENT_THREAD (AgentThread)      Durable Object
env.LOADER                          Worker Loader

✘ [ERROR] A request to the Cloudflare API
  (/accounts/187524bf959178cf8306d1e216c31cad/workers/scripts/serverless-agent-runtime)
  failed.

  In order to use Dynamic Workers, you must switch to a paid plan at
  https://dash.cloudflare.com/187524bf959178cf8306d1e216c31cad/workers/plans.
  [code: 10195]
```

**Concluded:** byte-identical failure mode on a different, permanent account —
same code, same message, same account-scoped plans URL. The gate is a property
of **the plan, not the account type**. Workers Paid remains the only thing
between this project and a deployed Worker Loader; there is nothing to work
around and nothing else to try. feat-003 stays `blocked`, and again **no
substitute was made**.

**Still not passed:** the T0.3 acceptance check (deployed URL returns the
isolate's string). No deployed round-trip number exists.

## 2026-07-30 — Cost analysis for unblocking feat-003 (Workers Paid)

**Ran:** read the current Cloudflare pricing pages (fetched 2026-07-30):
`workers/platform/pricing`, `durable-objects/platform/pricing`, `r2/pricing`,
`dynamic-workers/pricing`, `dynamic-workers/usage/limits`.

**Got — published rates, quoted:**

| Product | Included on Workers Paid | Overage |
|---|---|---|
| Workers base | — | **$5/mo minimum** |
| Workers requests | 10 M / mo | $0.30 / M |
| Workers CPU | 30 M CPU-ms / mo | $0.02 / M CPU-ms |
| **Dynamic Workers** | **1,000 unique / mo** | **$0.002 per Dynamic Worker per day** |
| DO requests | 1 M / mo | $0.15 / M |
| DO duration | 400,000 GB-s / mo | $12.50 / M GB-s |
| DO SQLite rows read | 25 B / mo | $0.001 / M |
| DO SQLite rows written | 50 M / mo | $1.00 / M |
| DO SQLite storage | 5 GB-mo | $0.20 / GB-mo |
| R2 storage | 10 GB-mo | $0.015 / GB-mo |
| R2 Class A ops | 1 M / mo | $4.50 / M |
| R2 Class B ops | 10 M / mo | $0.36 / M |
| R2 egress | unlimited | **free** |

Two findings that were not obvious before reading the pages:

1. **Dynamic Workers have their own billing dimension**, not just CPU. Docs:
   *"You are billed for each unique Dynamic Worker created in a day"*, billing
   live since **26 May 2026**. For code mode — where every isolate is a
   one-off — this is effectively **$0.002 per `run_js` call** once the monthly
   1,000 are used up. This is the only line item in the whole stack that scales
   with what this project actually does.
2. **Dynamic Worker requests and CPU also count against the parent Workers
   plan** (*"They count toward your Workers requests and CPU usage"*), so
   isolate CPU is not billed twice but is not free either.

**Concluded — projected monthly cost:**

Fixed: **$5.00/mo.** Every other Cloudflare line item lands inside the included
tier at this project's scale, by wide margins:

- Requests / CPU: a full eval sweep is ~90 task-runs. Even at a generous
  100 CPU-ms per isolate, that is ~5 orders of magnitude under the 30 M CPU-ms
  included.
- DO duration: feat-008 adopts the WebSocket **Hibernation** API, so idle
  sockets do not accrue GB-s. Hibernation was already planned for correctness;
  it also happens to keep the single most expensive DO dimension near zero.
- SQLite / R2: this project's data is megabytes. Included tiers are GB.

Variable: **Dynamic Workers only.** The break-even is 1,000 `run_js` calls per
month. Sensitivity, since the real per-sweep call count is **not yet measured**:

| `run_js` calls per full eval sweep | Sweeps before overage | Cost of a 10-sweep month |
|---|---|---|
| 150 | ~6 | $5.00 |
| 300 | ~3 | $5.00 + $4.00 = **$9.00** |
| 600 | ~1 | $5.00 + $10.00 = **$15.00** |

**These are arithmetic on the published rate, not a measurement.** The real
figure is owed by feat-017, which is already specified to record tokens,
wall-clock, and cost per task. Replace this table with the measured number then;
do not quote it as a result before that.

**Cost-control levers already in the design, no changes needed:**

- Local `wrangler dev` runs Worker Loaders with **no plan and no billing**
  (feat-002). All iteration stays local; the deployed Worker is for the demo and
  the final sweep only. This is the main reason the estimate stays near the $5
  floor.
- `LOADER.get(null, …)` gives a fresh isolate per call, which is a *correctness*
  requirement here. Note the tension: if it ever becomes acceptable to reuse an
  isolate across calls, `get(name, …)` would collapse many billable unique
  Dynamic Workers into one. **Do not take that trade** — freshness per call is
  the claim.

**The larger cost is not Cloudflare.** feat-019 runs 15 tasks × 2 arms × 3 model
tiers = 90 runs per sweep against GLM via z.ai. That token spend is unmeasured
and is very likely to exceed the $5 infrastructure line. feat-017 must record it
before any sweep is run at scale.

**Also decided:** feat-004's open question — *"does R2 require a payment
method?"* — is moot if Workers Paid is purchased, since a card is then on file.
Keep the feature; drop that sub-question from it.

**Not verified:** whether the *rest* of the project (agent loop, WebSocket
hibernation, resumable streams — feat-005 → feat-008) would deploy on the
**free** plan. Nothing in that chain uses a Worker Loader, so the feat-003 gate
does not obviously apply to it, but the free plan's 10 ms CPU-per-invocation
limit has not been tested against a streaming agent turn. If the $5 is declined,
that is the question to answer next, and it is a real experiment, not an
assumption.

## 2026-07-30 — pi's lower layers bundle for workerd (feat-005 de-risk)

**Ran:** installed `@earendil-works/pi-agent-core@0.82.1` and
`@earendil-works/pi-ai@0.82.1`, then bundled three throwaway probe entrypoints
with `bunx wrangler deploy <probe> --dry-run --outdir …`.

**Got:**

| Probe | Import | Result |
|---|---|---|
| A | `{ agentLoop } from "@earendil-works/pi-agent-core"` | **599.87 KiB / 103.27 KiB gzip** |
| B | `* as ai from "@earendil-works/pi-ai"` | **558.94 KiB / 92.52 KiB gzip** |
| C | `* as api from "@earendil-works/pi-ai/api/openai-completions"` | **347.61 KiB / 69.50 KiB gzip**, one warning |

Probe C's warning:

```
▲ [WARNING] The package "node:fs" wasn't found on the file system but is built into node.
  Imported from:
   - node_modules/@earendil-works/pi-ai/dist/utils/provider-env.js
```

Adding `"compatibility_flags": ["nodejs_compat"]` cleared it; probe C then
bundled at 347.44 KiB / 69.44 KiB with no warnings.

**Concluded — the risk logged in `progress.md` ("pi's lower layers may assume
more of an OS than expected") is resolved in our favour, and the fallback is not
needed:**

- Both lower-layer packages bundle for `workerd` with no shimming beyond the
  stock `nodejs_compat` flag. The "built on pi" detail in the resume survives.
- **The heavy provider SDKs are not pulled in.** `pi-ai` depends on
  `@aws-sdk/client-bedrock-runtime`, `@google/genai`, `@mistralai/mistralai` and
  the proxy-agents, which would not have bundled — but `dist/api/lazy.js` wraps
  every provider in `lazyApi(() => import(…))`, so the barrel only carries
  stubs. That is why probe B is smaller than probe A despite the dependency list.
- The OS assumption is **one module**, `pi-ai/dist/utils/provider-env.js`,
  reading proxy/env config from disk. `nodejs_compat` is normal Workers
  configuration, not a substituted architecture.
- pi splits at exactly the boundary AGENTS.md predicted:
  `@earendil-works/pi-agent-core` exports `.` (portable) and `./node`
  (OS-bound) as separate subpaths. Import `.`, never `./node`. The
  `pi-coding-agent` top layer is the OS-bound one — all of its shipped SDK
  examples use `process.cwd()` and an agent dir on disk, so **do not build on
  `createAgentSession`**; use the `Agent` class from `pi-agent-core` with our
  own `streamFn`.
- Bundle headroom is not a concern: 103 KiB gzip against a 3 MB (free) /
  10 MB (paid) Worker limit.

**Not yet done for feat-005:** the actual loop. Remaining work is the `streamFn`
built on `pi-ai`'s `openai-completions` `stream()` pointed at
`https://api.z.ai/api/coding/paas/v4`, an `echo` `AgentTool`, and the POST route
that proves a streamed response plus a tool round-trip. No model call has been
made from inside the DO yet.

**Models available** via `~/.pi/agent/models-store.json`, all
`api: "openai-completions"` on that base URL: `glm-4.5-air` (131 K ctx),
`glm-4.7` (204 K), `glm-5-turbo` (200 K), `glm-5.1` (200 K), `glm-5.2` (1 M),
`glm-5v-turbo` (200 K). Note feat-019 names `glm-4.5-air`, `glm-4.7`, `glm-5.2`
— all three exist.

## 2026-07-30 — ✅ GATE CLEARED: Worker Loader round-trips on a deployed Worker (feat-003, T0.3)

**What changed:** Workers Paid was purchased. The `[code: 10195]` deploy
rejection recorded in the two entries above was the only thing between this
project and a deployed Worker Loader, and it is gone. Nothing in the code
changed — same commit, same `worker_loaders` block, no substitute.

**Deployed** (from the root session, `bunx wrangler deploy`, wrangler 4.115.0):

```
Total Upload: 966.69 KiB / gzip: 176.58 KiB
Worker Startup Time: 21 ms
  https://serverless-agent-runtime.saarthak-yadav.workers.dev
Current Version ID: 224dccad-7427-4546-b2a3-7ee1c72e4ad1
```

Confirmed still live and at 100% traffic before measuring:

```
$ bunx wrangler deployments list
Created:     2026-07-30T04:29:13.900Z
Version(s):  (100%) 224dccad-7427-4546-b2a3-7ee1c72e4ad1
```

**Ran — the T0.3 acceptance check, re-run in this session rather than taken on
trust from the deploying session.** `git status` clean at `a4674fd`, so the
running code is the code in the tree:

```
$ curl -s -X POST https://serverless-agent-runtime.saarthak-yadav.workers.dev/thread/feat003/spike   (3 consecutive)
{"thread":"feat003","isolate":{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[],"requestUrl":"https://isolate.invalid/"},"elapsedMs":7}
{"thread":"feat003","isolate":{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[],"requestUrl":"https://isolate.invalid/"},"elapsedMs":6}
{"thread":"feat003","isolate":{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[],"requestUrl":"https://isolate.invalid/"},"elapsedMs":7}

$ ... /thread/feat003-verify/spike    (fresh thread, cold DO)  -> elapsedMs 44, then 8 on the next call
$ ... /thread/feat003-verify2/spike   (second fresh thread)    -> elapsedMs 54
```

**Got — every clause of the check holds on real infrastructure:**

| Claim | Evidence, deployed |
|---|---|
| The isolate's string reaches the HTTP response | `"hello from an isolate"`, a literal that exists only inside `SPIKE_MODULE` in `src/isolate.ts` |
| A **fresh** isolate per call, not a cached one | `callsInThisIsolate: 1` on all five calls. It counts against the isolate's own `globalThis`; a reused isolate would read 2 |
| The isolate gets no bindings and no secrets | `envKeys: []` |
| No `eval`/`new Function` | `grep -rn 'eval(\|new Function' src/` matches only the two comment lines in `src/isolate.ts` that explain why they are not used |

**Concluded:**

- **`envKeys: []` is now confirmed on real Cloudflare infrastructure, not only
  under local `wrangler dev`.** This is the part that matters beyond the gate:
  feat-002 established the empty-env property against `workerd` on a laptop,
  where it could have been an artifact of local emulation. The deployed Worker
  reports the same thing, so the "no credentials in the sandbox" claim rests on
  production behaviour. The same upgrade applies to "fresh isolate per call" —
  `callsInThisIsolate: 1` deployed, not just locally.
- **The gate is cleared and M3 is unblocked.** feat-014 and everything
  downstream of it can now reach a deployed URL. feat-003 → `done`.

**Preliminary deployed isolate round-trip time** — `LOADER.get()` to the
isolate's parsed response, measured inside the DO:

| | ms |
|---|---|
| warm DO, 5 samples | 6, 7, 7, 8 (and 44/54 cold, below) |
| first call on a cold DO | 44, 54 |

The deploying session saw 13 / 8 / 7 ms warm and 66 ms on a cold thread; this
session's re-run saw 6–8 ms warm and 44 / 54 ms cold. Same order of magnitude,
different samples. **Not a resume number** — n is tiny, the client is a laptop
on unmeasured network, and cold/warm are not yet separated from DO wake-up.
T4.3 (feat-019) owns isolate cold start and has to measure it properly.

**Unrelated observation, unreproduced:** the deploying session reported that the
**first** request to `/health` after the deploy returned Cloudflare error
**1042**, and that every subsequent request returned 200. Three `/health`
requests in this session returned `{"ok":true}` / HTTP 200 at 95, 75, 95 ms, so
the 1042 did not recur and there was nothing left to investigate by the time
this session started. Logged as a **transient with no established cause** — a
one-shot edge error immediately after a first-ever deploy of a new script is
consistent with propagation, but that is a guess and is not being recorded as a
finding. If it reappears on a later deploy, chase it then. For the record, `1042`
also appears in the first GATE entry above, where the *temporary preview
account's* control Worker returned `1042`/`1104`/`1101` persistently. Whether
the two share a cause is unknown and not worth asserting — that one never
stopped, this one stopped after a single request.
