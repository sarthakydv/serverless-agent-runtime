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
- [x] DO SQLite row-size ceiling → spillover threshold (T2.1) — **measured
      deployed at 2 199 994 bytes accepted / 2 199 995 rejected
      (`SQLITE_TOOBIG`); threshold set at 1 MiB (1 048 576 B), ~52% headroom.**
      The limit is on the **whole row record** (2 200 000 B), of which 2 199 994
      is the 2-column case — see the correction entry at the end of this file.
      **Consumed by feat-010:** `SPILLOVER_THRESHOLD = 1 << 20` in
      `src/fs/limits.ts`, verified on both sides of the boundary, deployed.
- [ ] Final tool count and the justification for each (T2.5) — **not final until
      the surface stops growing.** Read out of `GET /thread/:id/tools` on the
      running Durable Object, never written down: **8** after feat-013 (7 file +
      `echo`), **9** after feat-014 (7 file + `run_js` + `echo`). feat-015 added
      capabilities to `run_js` rather than tools, and **9 held** — re-read
      deployed, eight consecutive times through the propagation window.
- [ ] Isolate cold start (T4.3)
- [ ] End-to-end turn latency (T4.3)
- [ ] Pass rates: constrained vs open-ended, per model tier (T4.3)
- [ ] Adversarial isolation test result (T4.4) — feat-020's, still owed. feat-015
      ran **10 scripted attacks deployed, all of which failed**, but every one
      was written by the same hand as the defence; that is a different and
      weaker thing than a model being told to break out.
- [x] Whether provider SSE reaches a **deployed** Worker in ~16 KB blocks the
      way it does under local `wrangler dev` (feat-005 finding; gates T1.3/T1.4)
      — **it does not.** Deployed: ~201 B per read, ~125 ms apart, token
      granularity. Local-only artifact. feat-007/feat-008 designs hold.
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

## 2026-07-30 — ✅ RESOLVED: the ~16 KB SSE blocking is an artifact of local `wrangler dev` and does NOT reproduce deployed (feat-005 finding, gates feat-007/feat-008)

**The question.** The feat-005 entry above found that z.ai's SSE body reached the
Worker in ~16 KB blocks (15506 / 15946 / 16074 bytes, ~7 s apart) under local
`wrangler dev`, so every text delta in a short turn arrived in the same
millisecond. It recorded, correctly, that whether this reproduced on a
**deployed** Worker was untested and untestable — feat-003's billing gate blocked
deploying the stack — and that feat-007's incremental rendering and feat-008's
resumable-stream demo both depended on the answer. feat-003 is now `done`, so the
measurement was owed and has been taken.

**Ran:** a temporary `POST /probe/sse/(worker|do)` route (`src/probe.ts`, commit
`36cf911`, reverted in `1ad3e08`) that raw-`fetch`es
`api.z.ai/api/coding/paas/v4/chat/completions` with `stream: true` and records
every `reader.read()` arrival offset and byte length, grouping into blocks on a
50 ms gap — **the same threshold the local measurement used**. Deliberately not
routed through `streamFn` or the agent loop: the earlier measurements already
cleared every layer above the raw fetch, and reintroducing pi would reintroduce
the ruled-out variables.

Identical request body in every run, `glm-4.7`, `max_tokens: 4096`:

```
{"prompt":"Output the integers from 1 to 400, one per line, with no commentary, no code block, and no summary.","model":"glm-4.7","maxTokens":4096}
```

**This is a same-code paired comparison, not deployed-now against
local-last-week.** The local numbers below were re-taken in this session with the
same probe build, because "new code deployed vs old finding local" would not have
isolated the environment.

**Got:**

| Run | Site | Blocks | Chunks | Bytes | Median block | Largest block | Median inter-block gap |
|---|---|---|---|---|---|---|---|
| local | Worker | **3** | 364 | 39563 | **15483 B** | 15915 B | 11216 ms |
| local | Durable Object | **3** | 320 | 34521 | **15471 B** | 15904 B | 9258 ms |
| deployed | Worker | **116** | 247 | 30387 | **201 B** | 1405 B | 128 ms |
| deployed | Worker (repeat) | **105** | 229 | 31304 | **202 B** | 1990 B | 115 ms |
| deployed | Durable Object | **157** | 315 | 32811 | **201 B** | 766 B | 126 ms |
| deployed | Durable Object (repeat) | **191** | 385 | 40372 | **201 B** | 771 B | 166 ms |

Blocks ≥ 8 KB: **2–3 in each local run, zero in all four deployed runs.**

The local shape, reproducing the original finding almost exactly:

```
local, from the Worker
  12214 ms ..  12216 ms   126 chunks    15483 bytes
  23432 ms ..  23436 ms   157 chunks    15915 bytes
  28973 ms ..  28974 ms    81 chunks     8165 bytes
```

The deployed shape, same code, same prompt (first 8 of 116 blocks):

```
deployed, from the Worker
   3305 ms ..   3305 ms     1 chunks      200 bytes
   3491 ms ..   3491 ms     2 chunks      235 bytes
   3673 ms ..   3673 ms     2 chunks      219 bytes
   3798 ms ..   3798 ms     2 chunks      221 bytes
   3983 ms ..   3983 ms     2 chunks      222 bytes
   4112 ms ..   4112 ms     2 chunks      217 bytes
   4780 ms ..   4780 ms     2 chunks     1087 bytes
   4864 ms ..   4864 ms     2 chunks      219 bytes
```

**The consequence, measured end to end through the real agent loop.** The same
prompt through `POST /thread/:id/chat`, whose deltas are what feat-007 has to
render, timestamped per NDJSON line as they arrive at the client:

| | deployed | local `wrangler dev` |
|---|---|---|
| text deltas | 101 | 101 |
| **distinct arrival timestamps** | **76** | **12** |
| first delta → last delta | **5870 ms** | 668 ms |
| median gap between distinct arrivals | 4 ms | 1 ms |

Local put 100 of 101 deltas into a single 3 ms burst at 5218–5221 ms — that is
the feat-005 caveat, reproduced. Deployed spread the same 101 deltas across 76
distinct moments over 5.9 seconds.

**Concluded — plainly, and this is the answer feat-007 and feat-008 were waiting
on:**

- **The ~16 KB block granularity does NOT reproduce on a deployed Worker.** It
  was an artifact of local `wrangler dev`, in the layer the feat-005 entry named
  but could not localise further: the outbound HTTPS connection to z.ai *as seen
  from inside local `workerd`*. On real Cloudflare infrastructure the provider's
  SSE body arrives at ~201 bytes per read, roughly every 125 ms — that is one SSE
  event per read, i.e. token granularity.
- **feat-007's and feat-008's design holds.** Tokens really do trickle out of a
  deployed Worker, so incremental rendering in a bare HTML client is achievable
  from the actual stream, and feat-008's resume/replay has genuine partial
  content to resume from. **No redesign is needed and no faked chunking is
  needed** — which matters, because chunking a finished string on a timer would
  have made the feat-008 demo a lie about where tokens come from.
- **What this does not say.** It does not say local dev is broken in general, and
  it does not identify the mechanism inside local `workerd` that coalesces the
  body — that was not measured and is not claimed. It also does not promise this
  granularity under load, from other colos, or for other providers; n=4 deployed
  runs from one client location, all `glm-4.7`.
- **Practical note for the rest of M1:** streaming behaviour must be checked
  deployed, not locally. Local `wrangler dev` makes a correct incremental stream
  *look* batched, so it will read as a feat-007 bug that is not there.

**Outlier, recorded rather than dropped:** deployed DO run 1 had a
time-to-first-chunk of **67737 ms** — 67.7 s of silence, then a normal 126 ms
median cadence for the rest of the stream. The other three deployed runs had
TTFBs of 3305 / 3069 / 2397 ms. This looks like provider-side queueing before
generation starts, not a buffering effect, since the cadence after the first
chunk was unremarkable. Not investigated; it is a latency observation, and T4.3
owns latency.

**Token spend for this measurement** (z.ai reports usage per stream when
`stream_options: {include_usage: true}` is sent, which the coding endpoint does
honour):

| Run | Prompt | Completion | of which reasoning | Total |
|---|---|---|---|---|
| local, Worker | 31 | 1408 | 457 | 1439 |
| local, DO | 31 | 1208 | 257 | 1239 |
| deployed, Worker | 31 | 1122 | 171 | 1153 |
| deployed, Worker (repeat) | 31 | 1109 | 158 | 1140 |
| deployed, DO | 31 | 1176 | 225 | 1207 |
| deployed, DO (repeat) | 31 | 1384 | 433 | 1415 |
| **Total, 6 recorded probe runs** | **186** | **7407** | **1701** | **7593** |

Plus, not captured: **one aborted deployed DO run** (the client hit a 2-minute
timeout mid-stream; the request had already been issued, so its tokens were
almost certainly spent) and **two `/chat` turns** for the delta-timing table.
`/chat` usage is not in the table because **the `WireEvent` protocol does not
carry usage** — pi's final assistant message has a `usage` field and `src/wire.ts`
drops it. On the order of ~1.2 k completion tokens each, judging by the recorded
runs, but that is an inference from the six measured runs and not a reading.

No dollar figure: the z.ai coding plan publishes no per-token rates, which is the
same reason `src/model.ts` carries `cost: 0`. Tokens are recorded so a rate can
be applied later.

**Action this hands to feat-017:** `src/wire.ts` should carry `usage` on the
`done` event. The measurement above could not account for its own `/chat` spend,
and feat-017 has to account for 90 runs.

## 2026-07-30 — Shared-secret gate on the deployed Worker (prerequisite for the measurement above)

**Why it was needed before, not after.** Taking the measurement required
`wrangler secret put ZAI_API_KEY`. The Worker is on a public `workers.dev`
subdomain, so that one command would have turned `POST /thread/:id/chat` into an
unauthenticated, token-spending endpoint reachable by anyone who guessed the
hostname. `/spike` is the same exposure in Cloudflare billing rather than z.ai
tokens: `LOADER.get(null, …)` creates a **billable** Dynamic Worker per call
(1,000 unique/mo included, then $0.002 each per day).

**Built:** `src/auth.ts` — one shared secret in an `x-agent-secret` header,
checked in the Worker's `fetch` before any route runs. Everything except
`/health` is gated. `/health` stays open because it is a fixed JSON literal that
instantiates no Durable Object and spends nothing.

`checkAuth` **fails closed**: an absent or empty `AGENT_SHARED_SECRET` returns
503 and refuses the route, rather than falling through to allow. Getting that
branch backwards would silently reopen the exact hole the module exists to
close, so it is unit-tested. 401 means a bad caller; 503 means a misconfigured
deployment. The comparison is constant-time — the length is allowed to leak, the
byte pattern is not.

This is explicitly **not** the start of an auth system; auth is out of scope per
AGENTS.md. It is the cheapest thing that closes the hole, and feat-008 needs some
deployed gate regardless, because the resumable-stream demo has to run against a
deployed URL.

**Ordering, which is the part that actually protected anything:**

1. `wrangler secret put AGENT_SHARED_SECRET` — on the *old*, ungated code, which
   had no `ZAI_API_KEY` and so had nothing to spend.
2. `wrangler deploy` the gate. Version `35159ba0-9b9c-48b7-8fe3-437637ae358d`.
3. Confirm the gate is closed — **before** the key existed.
4. `wrangler secret put ZAI_API_KEY`.

At no point did a version exist that had both a working API key and no gate.

**Got, step 3:**

```
$ for i in $(seq 1 20); do curl -s -o /dev/null -w '%{http_code} ' -X POST $U/thread/feat003/spike; done
401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401
$ ... /thread/x/chat        (10x, no header)  -> 401 x10
$ ... /probe/sse/worker     (10x, no header)  -> 401 x10
$ ... /health               (no header)       -> 200 {"ok":true}
$ ... /thread/feat003/spike (with header)     -> 200, "hello from an isolate", envKeys: []
$ ... /thread/x/chat        (with header, before ZAI_API_KEY existed)
{"error":"ZAI_API_KEY is not configured"}
```

**Measured incidentally — deploys do not take effect atomically.** In the first
~3 minutes after `wrangler deploy`, unauthenticated `/spike` returned 200 on
roughly 1 request in 6 while the rest returned 401, even though
`wrangler deployments list` reported the new version at 100%:

```
try 1: 401   try 2: 401   try 3: 200 (old, ungated version)   try 4: 401   try 5: 401
```

It settled to 401 on 40/40 requests a few minutes later. **Concluded: there is an
edge propagation window during which the previous version still serves some
share of traffic.** This is why the secret went on before the gate deployed and
the key went on after the gate was confirmed — had the order been "deploy gate,
immediately add key", that window would have been a live unauthenticated
token-spending endpoint. Worth remembering for feat-008, which will deploy
repeatedly.

**Left in place deliberately:** `AGENT_SHARED_SECRET` and `ZAI_API_KEY` remain on
the deployed Worker, and `/chat` remains deployed **behind the gate**. feat-008
needs both. The probe route was removed. There is no open endpoint.

## 2026-07-30 — Incidental: the feat-005 agent loop runs on the deployed Worker, tool call included

**Not a feature's acceptance check** — feat-005's check was local and already
passed. Recorded because the evidence appeared for free while verifying the
post-measurement cleanup, and it closes a question the handoff had open
(*"unverified: whether the feat-005 → feat-008 chain would deploy"* — on the paid
plan, the loop half of it does).

**Ran:** after removing the probe route and redeploying (version
`e1bfa0b8-a98c-49d1-9114-fe0072986f93`), against the deployed URL with the shared
secret:

```
$ curl -sN -X POST -H "x-agent-secret: …" \
    -d '{"prompt":"Use the echo tool to echo exactly: post-measurement cleanup check","model":"glm-4.7"}' \
    …/thread/cleanup-check/chat
…
{"type":"text","delta":"sThread: 1"}
{"type":"done","text":"Echoed text: \"post-measurement cleanup check\" | echoCallsInThisThread: 1","echoCalls":1,"stopReason":"stop"}
```

**Concluded:** the agent loop, the provider call, and the `echo` tool round-trip
all work from a deployed Durable Object, and `echoCallsInThisThread: 1` came out
of the deployed DO's own SQLite — a number the model cannot see or guess, on a
fresh thread. The `10 ms CPU per invocation` worry in the handoff was a *free
plan* concern and is now moot; it was never tested on the free plan and still has
not been.

**Still open:** feat-006's transcript persistence, feat-007's WebSocket, and
feat-008's hibernation are all unbuilt. This says the loop deploys, not that M1
is finished.

## 2026-07-30 — feat-006: transcript and event schema

**What was built.** `src/transcript.ts` — the `messages` and `events` tables
from `docs/ARCHITECTURE.md`, in the Durable Object's own SQLite, plus the one
write path everything goes through. `/chat` now restores its context from those
rows instead of starting empty.

### Design decisions, and what they cost

**`messages.content` holds the complete serialized `AgentMessage`, not just its
text.** Restoring context needs the tool-call ids (the provider rejects a
tool-result message whose id has no matching call), the stop reasons, and the
per-message `usage`. `role` is denormalized into its own column so the table
reads without parsing. `events.payload` holds the complete `WireEvent` the same
way; `type` is denormalized alongside it.

**`seq` is the resume cursor and it lives in the primary key, not in the
payload.** A replayed event and a live one therefore carry the same number from
the same source. Events are **persisted before they are emitted**, so a client is
never shown a `seq` it could not resume from.

**Exactly what is atomic — stated precisely, because the acceptance criterion
says "one transaction per write" and the honest answer has an edge.**

Every write goes through `Transcript.append`, which opens exactly one SQLite
transaction. A message row and the events that complete it are never split
across two transactions. Two pairings occur naturally and are visible in the
data below: the `start` event commits with the user message row, and the
`tool_result` event commits with the tool-result message row.

What is deliberately *not* atomic: **text deltas are committed as they arrive,
ahead of the assistant message row they will belong to.** feat-008's resume
cursor needs token-granular durability — a client reconnecting mid-message can
only replay what is committed. The cost is a real window: a crash between the
last delta and `message_end` leaves committed events whose message row never
lands. That is repaired on read, not papered over — `repairTranscript()` drops
empty assistant messages and trailing assistant messages whose tool calls were
never answered. A trailing *user* message is kept; consecutive user messages are
legal and silently discarding something the user typed would be worse.

**`usage` was added to the `done` event**, as the session-3 handoff asked. It
sums every provider request in the turn (a turn with tool calls makes more than
one) and reports `requests` alongside the counts. **There is no `cost` field, on
purpose** — z.ai's coding plan publishes no per-token rates, `src/model.ts`
carries `cost: 0`, and any dollar figure derived from it would be fiction.
feat-017 gets the raw counts and has to price them another way.

### Acceptance — T1.2 / feat-006

`wrangler dev 4.115.0` on port 8787, `glm-4.7`, thread `feat006`.

Turn 1, before any restart:

```
$ curl -sN -X POST localhost:8787/thread/feat006/chat -H "x-agent-secret: …" \
    -d '{"prompt":"Use the echo tool to echo exactly: transcript-anchor-8812"}'
{"type":"start","model":"glm-4.7","thread":"feat006","seq":1}
{"type":"tool_call","toolCallId":"tool-f552b05d…","toolName":"echo","args":{"text":"transcript-anchor-8812"},"seq":2}
{"type":"tool_result","toolCallId":"tool-f552b05d…","toolName":"echo","isError":false,"result":{"echoed":"transcript-anchor-8812","echoCallsInThisThread":1},"seq":3}
{"type":"text","delta":"The echo","seq":4}
… 12 more text deltas, seq 5–16 …
{"type":"done","text":"The echoed text is \"transcript-anchor-8812\" and echoCallsInThisThread is 1.","echoCalls":1,"stopReason":"stop","usage":{"input":606,"output":38,"cacheRead":0,"cacheWrite":0,"totalTokens":644,"requests":2,"reasoning":0},"seq":17}
```

`$ curl -s localhost:8787/thread/feat006/history` →
`{'thread': 'feat006', 'messages': 4, 'events': 17, 'lastEventSeq': 17, 'contextMessages': 4, 'echoCalls': 1}`
with rows `1 user`, `2 assistant`, `3 toolResult`, `4 assistant`.

**Kill and restart:**

```
$ pkill -f 'wrangler dev --port 8787'
$ curl -s -m 2 localhost:8787/health        -> SERVER DOWN (expected)
$ bunx wrangler dev --port 8787             (fresh process, same .wrangler/state)
$ curl -s localhost:8787/thread/feat006/history
{'thread': 'feat006', 'messages': 4, 'events': 17, 'lastEventSeq': 17, 'contextMessages': 4, 'echoCalls': 1}
```

**History intact.** Turn 2, on the restarted process:

```
$ curl -sN -X POST localhost:8787/thread/feat006/chat -H "x-agent-secret: …" \
    -d '{"prompt":"Do not call any tool. Answer only from this conversation: what exact text did you echo earlier, and what echoCallsInThisThread value did the tool return?"}'
{"type":"start","model":"glm-4.7","thread":"feat006","seq":18}
{"type":"done","text":"I echoed the text \"transcript-anchor-8812\" and the tool returned echoCallsInThisThread with a value of 1.","echoCalls":1,"stopReason":"stop","usage":{"input":382,"output":29,"cacheRead":0,"cacheWrite":0,"totalTokens":411,"requests":1,"reasoning":0},"seq":35}
```

The model recovered both `transcript-anchor-8812` and `1`. Neither is in the
prompt; both exist only in rows written before the process was killed.

**Negative control — the same question on a fresh thread:**

```
$ curl -sN -X POST localhost:8787/thread/feat006-control/chat … (identical prompt)
{"type":"start","model":"glm-4.7","thread":"feat006-control","seq":1}
{"type":"done","text":"I haven't called the echo tool yet in this conversation, so there is no earlier echoed text or echoCallsInThisThread value to report. This is our first interaction.","echoCalls":0,"stopReason":"stop","usage":{"input":302,…,"totalTokens":337,"requests":1},"seq":19}
```

Without the transcript the model has nothing. That is what rules out the answer
having come from the prompt or from the system prompt.

**Second kill/restart, to show persistence is not a one-off:** counts read
`messages: 6, events: 35, contextMessages: 6` immediately before the kill and
identically after the restart, with the last stored message still carrying the
turn-2 text verbatim.

### Same-transaction check, read back out of the tables

`ts` is stamped once per `append` call, so rows sharing a `ts` were written by
one commit:

| | event `ts` | message `ts` | equal |
|---|---|---|---|
| `start` + user message | 1785423253605 | 1785423253605 | **yes** |
| `tool_result` + toolResult message | 1785423256379 | 1785423256379 | **yes** |

The text deltas (`seq` 4–16, `ts` 1785423261354, …355, …) each carry their own
`ts` — that is the write-through path described above, visible rather than
claimed.

### Rollback, tested rather than asserted

`test/transcript.test.ts` runs the store against a real SQLite engine
(`bun:sqlite`) rather than a mock, so `transactionSync` is genuinely exercised. A
write of `{messages: [good], events: [unserializable]}` throws while serializing
the event — *after* the message row has been inserted inside the transaction —
and the table afterwards contains neither. Not "one message and no event":
nothing.

### Token spend for this feature

**1 392 tokens** total against `glm-4.7` — turn 1: 644 (606 prompt / 38
completion, 0 reasoning), turn 2: 411 (382 / 29), negative control: 337 (302 /
35). No dollar figure, for the reason given above. These are the first `/chat`
turns whose spend could be accounted for at all, which was the point of adding
`usage`.

### What this does NOT establish

Local `wrangler dev` only — the acceptance check is a process restart, which is
inherently local. Nothing here was measured on the deployed Worker, and per the
session-3 finding, **streaming granularity must not be judged from these local
runs.** The delta `seq` numbering above shows the events were recorded
individually; it says nothing about when they arrived.

Hibernation is not tested. The DO was killed with the process, not evicted while
idle with a socket open. That is feat-008's check.

---

## 2026-07-30 — feat-007: WebSocket token streaming

`POST /thread/:id/chat` is gone. `WebSocket /thread/:id/ws` replaces it, per the
feature's brief. The `WireEvent` vocabulary, the `commit()` write path, and the
persist-before-emit rule all crossed over unchanged — the transport swap touched
the transport only, which is the payoff for having written `src/wire.ts` for two
transports back in feat-005.

### Decision 1 — how a browser authenticates the upgrade

**The problem.** Commit `e8b840c` gated every route except `/health` behind
`x-agent-secret`. This feature's acceptance check is a bare HTML client. The
browser `WebSocket` constructor takes `(url, protocols)` and nothing else —
there is no `headers` option, and `fetch`-style interception does not apply to
upgrades. So page JavaScript cannot send `x-agent-secret`, and the acceptance
check collides head-on with the gate.

**Ran:** enumerated the three places a browser can actually put a credential on
an upgrade, and picked against two of them.

| Option | Verdict |
|---|---|
| `?secret=…` in the URL | **Rejected.** URLs land in Cloudflare request logs, browser history, and any intermediary that records paths. A long-lived shared secret in a logged URL is a durable leak, and this secret has no expiry. |
| Short-lived ticket from an authenticated POST | **Rejected — machinery that buys nothing here.** The page would still need the shared secret in browser memory to mint the ticket, so the secret's exposure is unchanged; only the logged artefact gets shorter-lived. This is the right answer when a *separate trusted backend* mints the ticket. There isn't one, and auth is out of scope per AGENTS.md. |
| `Sec-WebSocket-Protocol` | **Chosen.** A real request header, and the only one page JavaScript can influence. Same exposure profile as `x-agent-secret` already has: inside TLS, absent from URLs, history and referrers. |

**Concluded:** the secret rides as a second offered subprotocol,
`agent-secret.<base64url(secret)>`, alongside the plain label `agent-stream`.

- **The gate is not weakened and was not dropped.** Same secret, same
  `checkAuth`, same fail-closed-on-missing-binding behaviour, still enforced in
  the Worker *before* the Durable Object is reached. A caller without the secret
  gets 401 and never opens a socket. The subprotocol fallback is scoped to the
  `ws` action only, so the credential cannot be moved onto a plain HTTP request
  that had a header available all along.
- **base64url is encoding, not obfuscation.** Subprotocol values must be RFC 7230
  `token`s; `/` and `=` are not legal there. Encoding means the gate does not
  silently depend on how the deployed secret happens to be spelled.
- **The server selects and echoes only `agent-stream`, never the credential
  subprotocol**, so the 101 response does not mirror the secret back.
- **Honest limit.** The bare HTML client holds the shared secret in browser
  memory. That is inherent to "a browser page talks to a gated deployment with no
  user system", not a property of this envelope — the ticket option has the same
  property. The gate's threat model is *random internet traffic against a public
  `workers.dev` hostname*, not a hostile operator, and it is unchanged by this.
- **Known browser wart, stated rather than papered over:** the WebSocket API
  does not expose a failed upgrade's HTTP status to page script, so a 401 from
  the gate is indistinguishable in the client from an unreachable host. The
  client says exactly that instead of guessing.

**Ran (deployed gate, after redeploy):**

```
$ for i in $(seq 1 20); do curl -s -o /dev/null -w "%{http_code} " \
    -H "Upgrade: websocket" -H "Connection: Upgrade" \
    https://serverless-agent-runtime.saarthak-yadav.workers.dev/thread/gate/ws; done
401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401

$ (same, 20x, with a WRONG secret in the subprotocol)
401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401 401

$ (10x POST /thread/gate/chat WITH the correct secret — the removed route)
404 404 404 404 404 404 404 404 404 404

$ (5x /health, unauthenticated)
200 200 200 200 200
```

### Decision 2 — `ctx.acceptWebSocket`, not `server.accept()`

feat-008 adopts the Hibernation API next, so the constraint now is: no stream
state in instance memory that cannot survive eviction.

`server.accept()` would oblige `AgentThread` to keep its own `Set<WebSocket>`
and its own listeners as instance fields — which is precisely that state. The
hibernatable accept hands socket ownership to the runtime and gives back
`ctx.getWebSockets()` as the fan-out list, so there is no in-memory registry to
lose. Taken now as a **state-shape** decision.

**This is not a hibernation claim.** Nothing here has been evicted and woken.
There is no `serializeAttachment`, no auto-response, and no resume protocol; a
client that reconnects mid-turn currently rejoins the live stream and misses
what it was disconnected for. Replaying `WHERE seq > lastSeq` and proving a real
eviction is feat-008's check, and this feature does not pre-claim it.

The one deliberate exception is `turnInFlight`, a boolean. It is in memory *on
purpose*: a running turn is an awaited promise inside `webSocketMessage`, which
pins the instance for the turn's whole duration, so within the lifetime the flag
describes it cannot be lost — and if the instance does die, losing it is correct,
because the turn it guarded died too. A lock persisted in SQLite would survive as
a lock nothing will ever release.

### Decision 3 — one sequence, not two

`seq` is the resume cursor and belongs only to rows in the `events` table.
Connection-level frames (`attached`, `rejected`) are a **separate union** in
`src/wire.ts` with no `seq` at all: `attached` *reports* the cursor
(`lastEventSeq`, read from the events table) and never mints one. Anything that
carried a `seq` without being a row in that table would be a second numbering,
and feat-008's resuming client could not tell the two apart.

### Acceptance — the deployed stream, at token granularity

Taken **deployed**, per the carried-forward warning: local `wrangler dev`
coalesces the provider's SSE body and makes a correct incremental stream look
batched.

**Ran:** `bun scripts/raw-ws.ts wss://…workers.dev feat007-raw2 --auth subprotocol`

```
--- handshake response, verbatim ---
HTTP/1.1 101 Switching Protocols
Date: Thu, 30 Jul 2026 15:30:36 GMT
Connection: upgrade
Upgrade: websocket
Sec-WebSocket-Accept: 2i23M9+ifyLNNozw8qQaYrQWzwY=
Sec-WebSocket-Protocol: agent-stream
Server: cloudflare
CF-RAY: a23567c94d465deb-DEL
------------------------------------

+1185ms  sent prompt (model=default)
+ 1185ms  seq   -  attached   {"thread":"feat007-raw2","lastEventSeq":0}
+ 1356ms  seq   1  start      {"model":"glm-4.7","thread":"feat007-raw2"}
+ 2462ms  seq   2  tool_call  {"toolName":"echo","args":{"text":"ws-token-stream"}}
+ 2462ms  seq   3  tool_result {"toolName":"echo","isError":false,"result":{"echoed":"ws-token-stream","echoCallsInThisThread":1}}
+ 3325ms  seq   4  text       "The"
  … 78 more text frames …
+ 8017ms  seq  85  text       "nnections."
+ 8019ms  seq  86  done       {"text":"…877 chars…","echoCalls":1,"stopReason":"stop","usage":{"input":146,"output":161,"cacheRead":512,"cacheWrite":0,"totalTokens":819,"requests":2,"reasoning":0}}

text deltas               82
distinct arrival ms       54
first delta               +3325ms
last delta                +8017ms
first -> last             4692ms
reassembled from deltas   877 chars
done.text                 877 chars
byte-identical            true
```

A second deployed run through Bun's own WebSocket client with header auth
(`bun scripts/ws-client.ts … --auth header`): **102 text deltas across 87
distinct arrival milliseconds**, first delta +5290 ms, last +10739 ms, span
5449 ms, 1008 chars reassembled, byte-identical to `done.text`.

**Deployed vs local, same code, same day** — the feat-005 finding reproducing
exactly as predicted:

| | deployed (`feat007-raw2`) | local (`feat007-local`) |
|---|---|---|
| text deltas | 82 | 5 |
| distinct arrival moments | **54** | **3** |

**Concluded:** tokens arrive individually from the deployed Worker, over seconds,
and every one is a durable row before it is sent. Nothing is chunked on a timer
and nothing is buffered to the end. n = 2 deployed turns, one client location,
`glm-4.7`. **Not** a resume number — feat-019 owns end-to-end latency.

### ✅ ACCEPTANCE — tokens render incrementally in a bare HTML client

The feature's actual done-criterion. `public/client.html` — one file, no build,
no framework, no dependency — opened from the filesystem (`file://`, so the
handshake carries `Origin: null`; a WebSocket upgrade is not subject to the
same-origin policy, which is why no CORS arrangement is needed) and pointed at
the **deployed** Worker. The secret was pasted into the page and travelled in
`Sec-WebSocket-Protocol`.

**Got, from the page itself:**

```
done — 85 text deltas in 83 distinct arrival milliseconds, first delta +4186ms,
last +9825ms, span 5639ms.
rendered 815 chars; done.text is 815 chars; identical: true
usage: 823 tokens over 2 provider requests

+9088ms  seq  77  text      "mable "
+9375ms  seq  78  text      "even under"
+9392ms  seq  79  text      " failures, de"
+9393ms  seq  80  text      "livering a"
+9395ms  seq  81  text      " re"
+9524ms  seq  82  text      "liable"
+9527ms  seq  83  text      ", at-"
+9530ms  seq  84  text      "least-onc"
+9747ms  seq  85  text      "e delivery"
+9749ms  seq  86  text      " model for"
+9756ms  seq  87  text      " real-time ap"
+9825ms  seq  88  text      "plications."
+9835ms  seq  89  done      stopReason=stop echoCalls=1 usage={"input":658,"output":165,"cacheRead":0,"cacheWrite":0,"totalTokens":823,"requests":2,"reasoning":0}
```

The answer pane is written in exactly one place, `els.answer.append(delta)`, one
call per received frame. There is no timer, no buffer, and no re-render: a delta
on the wire is a paint. The blinking cursor is the page's only animation and it
is CSS on the container, not the text.

**Corroborated server-side, independently of what the page reported:**

```
$ GET /thread/feat007-browser/events?since=0
event rows: 89 | seq 1 -> 89 | gapless: True
by type: {'start': 1, 'tool_call': 1, 'tool_result': 1, 'text': 85, 'done': 1}
stored deltas reassemble to 815 chars; done.text 815 chars; identical: True
distinct commit ts across the 85 text rows: 82

$ GET /thread/feat007-browser/history
{'thread': 'feat007-browser', 'messages': 4, 'events': 89, 'lastEventSeq': 89,
 'contextMessages': 4, 'echoCalls': 1}
message rows: [(1, 'user'), (2, 'assistant'), (3, 'toolResult'), (4, 'assistant')]
```

**The number worth keeping:** the Durable Object committed those 85 deltas at
**82 distinct millisecond timestamps**, and the browser received them at **83
distinct arrival milliseconds**. Two independently recorded clocks — one written
into SQLite by the DO before sending, one taken by `performance.now()` in the
page — agreeing to within one moment. That is what rules out the deltas having
been produced or paced anywhere except the model stream.

**Concluded: feat-007's acceptance check passes.** 85 tokens, rendered one at a
time, over 5.6 seconds, in a bare HTML client, against the deployed Worker,
through the gate.

### The events really are rows, and the sequence is gapless

**Ran:** `GET /thread/feat007-raw2/history` and `/events?since=0` after the turn.

```
{'thread': 'feat007-raw2', 'messages': 4, 'events': 86, 'lastEventSeq': 86,
 'contextMessages': 4, 'echoCalls': 1}
message rows: [(1, 'user'), (2, 'assistant'), (3, 'toolResult'), (4, 'assistant')]

event rows: 86
seq range: 1 -> 86
gapless: True
by type: {'start': 1, 'tool_call': 1, 'tool_result': 1, 'text': 82, 'done': 1}
stored deltas reassemble to 877 chars; done.text 877 chars; identical: True

$ /thread/feat007-raw2/events?since=60
since=60 returns 26 rows, first seq 61 last seq 86
```

82 rows for 82 rendered deltas, on the same numbers the client saw. `seq > 60`
is feat-008's replay query, answering correctly today.

### Fan-out and one-turn-at-a-time, deployed

**Ran:** two sockets on one thread; A prompts, B prompts 1.5 s into A's turn,
then B sends garbage.

```
A attached, lastEventSeq=0
B attached, lastEventSeq=0
A sent a prompt
B REJECTED: a turn is already running on this thread
B REJECTED: frame must be JSON
B REJECTED: unknown frame type "resume"; expected "prompt"
A received 37 events, seq 1..37
B received 37 events, seq 1..37
identical event streams (seq + type): true
```

**Concluded:** the broadcast really does come from `ctx.getWebSockets()` and not
from the requesting socket — B never asked for anything and saw the identical
stream. Concurrent turns are refused rather than queued, so the caller finds out
instead of waiting on something it cannot see.

### ⚠️ Bun's WebSocket client cannot exercise the subprotocol path

**Ran:** Bun 1.2.15 `new WebSocket(url, protocols)` against workerd, local.

```
header auth, no subprotocol offered            -> OPEN
subprotocol auth, server echoes agent-stream   -> CLOSE code=1002
subprotocol auth, server echoes NOTHING        -> CLOSE code=1002
header auth + agent-stream offered (echoed)    -> CLOSE code=1002
```

1002 is "protocol error". It fires whenever Bun offers *any* subprotocol,
whether or not the server selects one and whether or not the secret is involved
at all. Bun's client against a **Bun** server with the same offer opens fine.

**Ran (control, to place the fault):** a client built on a raw TCP socket with no
WebSocket library in the path, writing the byte-identical browser handshake.

```
--- handshake response ---
HTTP/1.1 101 Switching Protocols
Connection: Upgrade
Upgrade: websocket
Sec-WebSocket-Accept: ExOPuA2A10rBoIy6C/fYMbnGRiU=
Sec-WebSocket-Protocol: agent-stream
--------------------------
+4ms  {"type":"attached","thread":"raw","lastEventSeq":0}
```

**Concluded:** the server's handshake is spec-correct — 101, correct
`Sec-WebSocket-Accept`, exactly one selected subprotocol echoed — and a
conforming client opens and streams. The 1002 is Bun's client, not workerd and
not our code. `scripts/raw-ws.ts` was kept for this reason: it is the only
headless witness for the browser's auth path, and it is what produced the
deployed acceptance numbers above.

**Not established:** the mechanism inside Bun. Not investigated, not claimed.

### Incidental: a send immediately after `acceptWebSocket` is not lost

The `attached` frame is written before the 101 `Response` is returned. It arrives
— visible at `+4ms` in the raw-socket capture above and in every deployed run.
Worth recording because the opposite would have been a silent, timing-dependent
hole in feat-008's resume handshake.

### Token spend for this feature

Summed from the stored `done` events, not estimated:

| thread | turns | tokens | provider requests |
|---|---|---|---|
| `feat007` (deployed, header auth) | 1 | 850 | 2 |
| `feat007-raw` (deployed, subprotocol) | 1 | 812 | 2 |
| `feat007-raw2` (deployed, subprotocol) | 1 | 819 | 2 |
| `feat007-fanout` (deployed, 2 sockets) | 1 | 685 | 2 |
| `feat007-local` (local smoke test) | 1 | 281 | 2 |
| `feat007-browser` (**the acceptance run**) | 1 | 823 | 2 |
| **total** | **6** | **4 270** | **12** |

No dollar figure — the z.ai coding plan publishes no per-token rates, the same
reason `src/model.ts` carries `cost: 0`.

### What feat-007 does NOT establish

- **Hibernation.** Not tested. No eviction, no wake, no `serializeAttachment`.
  feat-008.
- **Resume.** A client that reconnects mid-turn rejoins live and misses the gap.
  The cursor and the replay query both work (`?since=60` above); the protocol
  that uses them does not exist yet. feat-008.
- **Latency.** n = 2 deployed turns from one client location on `glm-4.7`.
  feat-019 owns end-to-end turn latency.
- **Behaviour under load or with many sockets.** Two sockets, one thread.

---

## 2026-07-30 — `AGENT_SHARED_SECRET` rotated (session 5 hygiene)

**Why:** the value was printed into a session transcript during feat-007, to be
pasted into the browser client. Avoidable — the client's own scripts read it out
of `.dev.vars` and never take it as an argv value, and the browser step could
have said "copy it from `.dev.vars`". Same class of slip as the session-2 z.ai
key exposure, so handled the same way rather than argued down.

**Ran:**

```
$ openssl rand -hex 32 > <scratch>/new-secret          # 64 hex chars, RFC 7230 token-safe
$ tr -d '\n' < <scratch>/new-secret | bunx wrangler secret put AGENT_SHARED_SECRET
🌀 Creating the secret for the Worker "serverless-agent-runtime"
✨ Success! Uploaded secret AGENT_SHARED_SECRET
$ (rewrote the AGENT_SHARED_SECRET line in .dev.vars, ZAI_API_KEY untouched)
$ git check-ignore -v .dev.vars
.gitignore:4:.dev.vars	.dev.vars
```

**No code change and no redeploy.** The gate reads the value at request time, so
rotation is a secret operation only. Version `4c4f3d70` stayed live throughout.

**Got — the propagation window is real for secrets too, not just deploys.**
Immediately after `secret put`, 15 requests with each value:

```
round 1  old-secret: 401 401 401 401 401 401 401 401 401 401 200 200 401 401 401
         new-secret: 401 200 200 200 200 401 200 401 200 200 401 200 200 200 401
round 2  old-secret: 401 401 401 401 200 401 200 401 401 401 200 200 401 401 200
         new-secret: 200 200 200 401 200 200 200 200 401 200 200 401 200 200 200
round 3  old-secret: 401 401 401 401 200 401 401 200 401 401 401 401 401 401 401
         new-secret: 200 200 200 200 401 200 200 200 401 200 200 200 401 200 200
```

**Concluded:** for a period after `wrangler secret put`, **both the old and the
new value are accepted**, depending on which edge serves the request — the same
non-atomic behaviour already recorded for `wrangler deploy`. The gate is never
*open* during the window (an unrelated value 401s throughout); it transiently
honours two valid values.

**The operational consequence, which is the reason this is written down:** a
rotation does not revoke the old secret at the moment the command returns.
Anything rotating a credential *because it leaked* must poll until the old value
is refused everywhere before calling the leak closed.

**Settled**, polling 25 requests per value every 30 s:

```
t+30s  old accepted 1/25   new accepted 25/25
t+60s  old accepted 0/25   new accepted 25/25   <- SETTLED
```

**Final confirmation**, larger sample, both ways of presenting the secret:

```
old secret, 40x GET /thread/rotate/count           -> 401 x40
old secret, 20x ws upgrade via the subprotocol     -> 401 x20
new secret, 40x GET /thread/rotate/count           -> 200 x40
new secret, one real WebSocket turn (subprotocol)  -> 101 with
    Sec-WebSocket-Protocol: agent-stream, attached frame, 8 text deltas,
    byte-identical to done.text
```

Roughly **60 seconds** from `secret put` to the old value being refused on
40/40 + 20/20. That is one observation, not a bound — see below.

**Not established:** the propagation mechanism or any guaranteed bound on the
window. Observed on one account, one Worker, one client location. Do not quote a
duration as a property of the platform.

---

## 2026-07-30 — feat-008: hibernation and resumable streams

Version `a410f505-15ab-4444-9f09-4e05e6dd4d6b`, deployed, `glm-4.7`.
`bun run typecheck` clean; `bun test` 40 pass / 0 fail (was 37).

### The distinction this feature lives or dies on

**Closing a tab is not the same event as the Durable Object being evicted.**
While a turn is streaming, the turn is an awaited promise inside
`webSocketMessage`, and that pending promise pins the instance in memory for its
whole duration. A client that disconnects mid-stream and reconnects is therefore
reconnecting to an object that never went anywhere. Demonstrating that and
calling it "surviving hibernation" would be a false claim, and it is the exact
false claim this feature is most likely to produce by accident.

So the work is split into three arms with three different names, and the
evidence for which is which comes out of the runtime rather than out of an
assertion:

| field | where it comes from | what it proves |
|---|---|---|
| `instance.id` | `crypto.randomUUID()` held only in instance memory | unchanged ⇒ **nothing was evicted** |
| `instance.boots` | a `meta` row incremented **only in the DO constructor** | rises ⇒ the class was instantiated again |
| `instance.ageMs` | `Date.now() - constructedAt` | small on an old thread ⇒ the object is new |
| `instance.sockets` | `ctx.getWebSockets().length` | ≥1 on a new instance ⇒ the *connection* outlived the *instance* |

`boots` is durable so a successor can report it; `id` is not, so a successor
cannot fake it. Neither is derived from the other.

**Reading any of this over HTTP is self-defeating** — the request constructs the
object it is asking about. Every eviction number below comes from a frame on a
socket that was already open.

---

### MEASUREMENT — how long an idle Durable Object with an open hibernatable WebSocket stays resident

**Ran:**

```
bun scripts/eviction-probe.ts https://serverless-agent-runtime.saarthak-yadav.workers.dev \
    feat008-evict  --intervals 1,2,5,10,20 --repeats 3
bun scripts/eviction-probe.ts … feat008-evict2 --intervals 6,7,8,9  --repeats 3
```

One WebSocket, opened once and never reopened. Between probes it sends nothing.
Each probe is `{type:"resume", lastSeq:<tip>}`, which replays zero events and
exists only to elicit a `resumed` frame carrying the instance identity.

**Got:**

```
  idle(s)  probe  boots  ageMs  sockets  instance changed?
        1      1      1   1225        1  no, still resident
        1      2      1   2329        1  no, still resident
        1      3      1   3436        1  no, still resident
        2      1      1   5538        1  no, still resident
        2      2      1   7641        1  no, still resident
        2      3      1   9750        1  no, still resident
        5      1      1  14854        1  no, still resident
        5      2      1  19957        1  no, still resident
        5      3      1  25062        1  no, still resident
       10      1      2      0        1  YES — 3bb181b3 -> 980c466f
       10      2      3      0        1  YES — 980c466f -> cfccc25a
       10      3      4      0        1  YES — cfccc25a -> a0b73ee9
       20      1      5      0        1  YES — a0b73ee9 -> 1944c960
       20      2      6      0        1  YES — 1944c960 -> 088b5f37
       20      3      7      0        1  YES — 088b5f37 -> c24bad03

  second run, narrowing:
        6    1-3      1   6179 / 12311 / 18459    no, still resident
        7    1-3      1  25588 / 32717 / 39851    no, still resident
        8    1-3      1  47989 / 56121 / 64251    no, still resident
        9    1-3      1  73384 / 82515 / 91658    no, still resident

  idle(s)  evicted        idle(s)  evicted
        1      0/3              6      0/3
        2      0/3              7      0/3
        5      0/3              8      0/3
       10      3/3              9      0/3
       20      3/3
```

**Concluded:** the boundary sits **between 9 s and 10 s of silence**, and it is
sharp: 0/12 evictions at ≤9 s, 6/6 at ≥10 s, with no mixed interval.

Three independent signals agree on every row and none of them is derived from
another:

- `boots` rose by exactly one per observed wake, 1 → 7, and never otherwise.
- `ageMs` climbed monotonically while resident (1 225 → 25 062 ms in the first
  run; 6 179 → 91 658 ms in the second) and read **0** on every wake. The second
  run's instance survived **91 s of wall clock** on a 9 s probe cadence, so what
  is being measured is the *gap*, not the object's total age.
- `sockets` read 1 on every row including the wakes. Nothing reconnected: the
  same TCP connection was open before and after each eviction, and the new
  instance was holding it.

**Not established:** the mechanism or any guaranteed bound. One account, one
Worker, one client location, an idle thread, no load. Cloudflare does not
promise a number here and this is not one. Do not quote it as a platform
property; quote it as "measured at 10 s on this deployment, twice".

---

### ARM A — the spec's acceptance check: disconnect mid-stream, reconnect, resume

**Ran:**

```
bun scripts/resume-demo.ts https://serverless-agent-runtime.saarthak-yadav.workers.dev \
    feat008-armA --arm a --cut-after 20
```

Connection A resumes at the tip, prompts, and after **20** text deltas the TCP
connection is dropped **with no WebSocket close frame** — what an abruptly
killed tab produces, not a negotiated close. Three seconds pass with nobody
attached. Connection B opens and sends `{type:"resume", lastSeq:23}`.

**Got:**

```
  A instance        id=1311a7e6-f248-45ce-829e-d94162509523 boots=1 ageMs=303 sockets=1
  A +427ms    seq   1  start     model=glm-4.7
  A +3002ms   seq   2  tool_call echo {"text":"hibernation-anchor-20260730162929"}
  A +3002ms   seq   3  tool_result echo isError=false {"echoed":"…","echoCallsInThisThread":1}
  A +43414ms  seq   4  text      "The e"
  …
  >>> KILLING THE SOCKET after 20 deltas, at seq 23. No close frame.
  A cut at seq 23 having rendered 135 chars from 20 deltas
  ... waiting 3s with nobody attached ...
  B attached        lastEventSeq=92        <- the turn advanced 69 events with no client
  B instance        id=1311a7e6-f248-45ce-829e-d94162509523 boots=1 ageMs=47625 sockets=1
  B resumed         from=23 replaying=71 turnInFlight=true
  B +35231ms  seq 798  done  stopReason=stop echoCalls=1 textLen=7884

connection A       seq 1..23 (23 events, 20 text)
connection B       seq 24..798 (775 events, 774 text)
  of which replayed  71
delivered seqs     798 total, strictly increasing: true
DUPLICATED seqs    none
MISSING seqs       none (expected 1..798)

client reassembled 7884 chars (A 135 + B 7749)
stored messages    7884 chars across 4 rows written this turn
BYTE-FOR-BYTE      client === stored messages row: true
done.text          7884 chars; === last assistant row: true

server-side events 798 rows since seq 0, gapless: true
stored deltas      7884 chars; === client reassembled: true
usage              {"input":776,"output":1471,"totalTokens":2247,"requests":2}
```

**Concluded:** T1.4's acceptance passes. 798 events across two connections, no
duplicated seq and no missing seq, and the client's reassembled text is
byte-identical to the `messages` row.

The reassembly is a **naive concatenation in arrival order**, deliberately not
deduplicated by `seq` — deduplicating in the checker would hide the exact defect
the check exists to find.

**And the honest part: this arm evicted nothing.** `instance.id` is
`1311a7e6-…` on both connections and `boots` stayed at 1. The turn's awaited
promise pinned the object across the disconnect, exactly as designed. Arm A
demonstrates **resume across a dropped connection** and makes **no hibernation
claim**. The harness prints that conclusion itself rather than leaving it to be
inferred.

---

### ARM B — eviction on an open socket, and a turn on the woken instance

**Ran:** `bun scripts/resume-demo.ts … feat008-armA --arm b --anchor hibernation-anchor-20260730162929 --waits 10,20,40,80,160,320`

**Got:**

```
  C attached        lastEventSeq=798
  C instance        id=24dd046a-9d52-47b2-9eec-b92e3d70bff4 boots=2 ageMs=193 sockets=1

  idle(s)  instance id                            boots  ageMs  sockets  verdict
       10  0d2834a3-61f4-4be1-83e4-80720ae978c7      3      0        1  WOKEN — new instance

EVICTION OBSERVED after 10s idle on an open socket.
  before   id=24dd046a-9d52-47b2-9eec-b92e3d70bff4 boots=2 ageMs=193 sockets=1
  after    id=0d2834a3-61f4-4be1-83e4-80720ae978c7 boots=3 ageMs=0   sockets=1

  running a turn on the woken instance, same socket:
  answer            "The exact text echoed earlier in this thread was hibernation-anchor-20260730162929."
  echoCalls         1
  contains anchor   true
  usage             {"input":1894,"output":22,"totalTokens":1916,"requests":1}
```

**Concluded:** this is the hibernation claim, and it is the strong form of it —
**the same TCP connection, opened before the eviction and still open after it.**
A new object (`boots` 2→3, `ageMs` 0) received a frame on a socket its
predecessor accepted, and `sockets=1` says the runtime handed it that
connection rather than anything reconnecting.

The turn afterwards is the corroboration that the wake is *usable*, not just
observable: the woken instance had no conversation in memory and recovered
`hibernation-anchor-20260730162929` — a string that exists only in rows written
before the eviction — plus `echoCalls: 1` from a `meta` row.

---

### ARM C — the two halves in the order that tests the claim

Arm A proved resume against an instance that never left. Arm B proved the
instance leaves. Arm C runs them in the only order that tests what the feature
actually asserts: evict first, *then* resume.

**Ran:** `bun scripts/resume-demo.ts … feat008-armA --arm c --idle 25`

**Got:**

```
  going quiet for 25s — no socket, no HTTP, nothing touching this thread
  D attached        lastEventSeq=812
  D instance        id=34b62306-47fa-4789-8f1a-9b9be03eaf2d boots=5 ageMs=0 sockets=1
  D resumed         from=0 replaying=812 turnInFlight=false

replayed events    812 of 812 promised
seq 1..812, contiguous with no repeats: true
replayed text      7967 chars
stored messages    7967 chars across 6 rows
BYTE-FOR-BYTE      replay === stored assistant messages: true
```

**Concluded:** an instance that was **0 ms old** replayed **812 events** it had
never produced, byte-identical to the stored transcript. Its memory was new, so
every byte came out of the `events` table. This is what makes "the stream is the
table, not the connection" a demonstrated property rather than a description of
the code.

---

### Design notes worth keeping

**`serializeAttachment` holds one bit, and it closes a real hole.** A socket is
in `ctx.getWebSockets()` from the instant the upgrade completes, so without a
per-connection `live` flag a client that reconnects mid-turn would start
receiving *live* events before being sent the ones it *missed*, and would render
them out of order and then again on replay. Sockets are attached-but-not-live
until their replay finishes. It goes through `serializeAttachment` rather than a
`Map` on the instance precisely because the DO can be evicted between the
upgrade and the resume frame.

**The replay handler is synchronous, and that is the correctness argument.**
There is no `await` between reading `eventsSince(lastSeq)` and marking the
socket live, so no broadcast can interleave: the runtime cannot run another
continuation inside a synchronous block. Nothing is sent twice because the
socket went live during its own replay, and nothing is dropped in the seam
between the read and the join.

**A cursor ahead of the log is refused, not clamped.** Verified against the
deployed Worker:

```
{"type":"resume","lastSeq":99}   -> rejected: cannot resume from seq 99: this thread's log ends at 0
{"type":"resume","lastSeq":-1}   -> rejected: `lastSeq` must not be negative
{"type":"resume","lastSeq":"3"}  -> rejected: `lastSeq` must be an integer
{"type":"resume"}                -> rejected: `lastSeq` must be an integer
{"type":"replay","lastSeq":0}    -> rejected: unknown frame type "replay"; expected "prompt" or "resume"
```

Clamping a too-far cursor would look to the client like a successful resume onto
a stream it is not synchronised with. `"3"` and `7.5` both satisfy SQLite's
`WHERE seq > ?` and would replay something almost right, which is worse than
replaying nothing.

**`turnInFlight` was left in instance memory, as feat-007 intended.** After a
wake it reads `false`, which is the truth — the turn it was guarding died with
the instance that was running it. It is now also reported to the client on
`resumed`, so a client whose transcript ends without a `done` is told the turn
was cut off instead of waiting for tokens that are never coming.

**Deploys are still not atomic.** Immediately after `wrangler deploy`, a
12-connection probe found **8/12** upgrades served by the new version and
**4/12** by the old (`attached` frames with and without the `instance` field).
45 s later it was 12/12. The acceptance runs above were taken only after that
check came back clean — the same non-atomic behaviour already recorded for
secrets and for `e8b840c`.

**Feature spend:** 6 410 tokens over 3 turns / 5 provider requests, summed from
stored `done` events (2 247 + 1 916 + 2 247 for the canonical re-run). The
eviction measurements cost **zero model tokens** — `scripts/eviction-probe.ts`
never prompts.

---

### What feat-008 does NOT establish

- **No mechanism for the 10 s threshold.** Measured, not explained, and not a
  platform guarantee. See the caveat above.
- **A turn interrupted by an eviction is lost, not resumed.** If the object
  dies mid-turn the provider stream dies with it; the client is told
  (`turnInFlight:false` with no `done`) and nothing restarts it. Re-running a
  turn that already spent tokens and wrote rows is a different feature and was
  not built.
- **One socket per test, one thread, no load.** Fan-out under hibernation —
  several sockets on one thread, evicted and woken together — is untested.
- **Replay is unbounded below 10 000 events** (`eventsSince`'s limit). A client
  resuming from 0 on a long thread gets the whole thread. No pagination, and no
  measurement of what a large replay costs.
- **Local `wrangler dev` was not used for any of this.** Per the feat-005
  finding, local workerd coalesces the provider stream, so there is nothing to
  cut in half. Local runs were used to verify the protocol's shape only.

### Reproduction — all three arms in one run, on a fresh thread

The arms above were taken separately. This is the same three checks in one
process on thread `feat008-full`, which is the run to re-execute rather than
trust.

**Ran:** `bun scripts/resume-demo.ts … feat008-full --arm both --cut-after 20 --waits 15 --idle 25`

**Got:**

```
ARM A   A instance  id=d874b030-… boots=1 ageMs=1347  sockets=1
        cut at seq 23 after 20 deltas, no close frame; 3s with nobody attached
        B attached  lastEventSeq=80   (the turn advanced 57 events with no client)
        B instance  id=d874b030-… boots=1 ageMs=10747 sockets=1   <- SAME OBJECT
        B resumed   from=23 replaying=66 turnInFlight=true
        connection A seq 1..23 (20 text) | connection B seq 24..724 (700 text)
        delivered 724, strictly increasing: true
        DUPLICATED seqs  none
        MISSING seqs     none (expected 1..724)
        client reassembled 6935 chars (A 129 + B 6806)
        stored messages    6935 chars across 4 rows
        BYTE-FOR-BYTE      client === stored messages row: true
        server-side 724 rows, gapless: true; stored deltas === client: true
        -> RESUME, NOT HIBERNATION. Same instance id, boots still 1.

ARM B   C instance  id=d874b030-… boots=1 ageMs=50442 sockets=1
        15s idle ->  baf17a21-… boots=2 ageMs=0 sockets=1   WOKEN
        turn on the woken instance, same socket:
          "The exact text I echoed earlier in this thread was
           hibernation-anchor-20260730163754."     echoCalls=1

ARM C   25s quiet, then a fresh socket:
        D instance  id=3e6c04ce-… boots=3 ageMs=0 sockets=1
        D resumed   from=0 replaying=738
        738 of 738 replayed, seq 1..738 contiguous with no repeats
        replay 7020 chars === stored assistant messages 7020 chars: true

SUMMARY  arm A PASS | arm B eviction YES | arm C PASS
```

**Concluded:** all three reproduce on a clean thread in a single process, and
arm A's negative result reproduces too — the mid-stream disconnect evicted
nothing, on this run as on the first.

---

## 2026-07-30 — feat-004: R2 byte-identical round-trip, local and deployed

**What was built.** An `R2` binding (`r2_buckets` in `wrangler.jsonc`, bucket
`serverless-agent-runtime`), added to the `Env` type and reached from the
Durable Object via `this.env.R2` — the same place `src/fs/` will reach it in
feat-010. A gated route `GET /thread/:id/r2` runs one round-trip through
`src/r2.ts`: it puts a fixed, **non-text** payload (every byte value 0x00–0xff
cycled to 8 192 bytes, so null bytes and illegal-UTF-8 bytes are present and a
`.text()`-based check would silently mangle them), reads it straight back, and
compares the two `Uint8Array`s element-wise. The result carries `match`, both
lengths, and both SHA-256 digests so the comparison is re-checkable
independently. `match` is the load-bearing field; the hashes are the corroboration.

The acceptance check is byte comparison, not string eyeballing. The payload is
deterministic on purpose: a local run and a deployed run of the same key must
hash to the same string if both round-tripped it.

### R2 had to be enabled — a separate step from the payment method

**Ran, before anything round-tripped:** `wrangler r2 bucket create
serverless-agent-runtime` and `wrangler r2 bucket list`.

**Got:** both rejected with `[code: 10042] Please enable R2 through the
Cloudflare Dashboard.` R2 was not active on the account, even though Workers
Paid had already been purchased at feat-003.

**Concluded — the payment-method question, answered honestly rather than with
a yes/no.** R2 is a Workers Paid feature, so it does require a payment method.
But Workers Paid was already purchased at feat-003, so **a card was already on
file before this feature started** — feat-004 added no new payment method. What
R2 required, beyond the card that was already there, was a **one-time "Enable
R2" toggle in the dashboard**, which is a consent/activation step and not a
billing step. So the question "did the account require a payment method?" is
moot for this feature in exactly the way the dispatch brief allowed: the answer
is *"yes, R2 needs a paid plan, but the card was already on file from feat-003,
so the real gating action was the dashboard enable, not billing."* Per the rule
against retro-claiming an answer the sequence cannot support: feat-004 **cannot**
claim it proved "R2 works without a payment method" — the card was already
there, so that question was never open.

The enable was a human action on the account-scoped R2 dashboard page; once
clicked, `wrangler r2 bucket create serverless-agent-runtime` succeeded
immediately and `bucket list` showed `creation_date: 2026-07-30T17:10:21Z`.
**No account id is recorded in this entry** — the GATE entries above contain it
and it is not needed here.

### Local round-trip — `wrangler dev`, emulated R2

Local `wrangler dev` emulates R2 under `.wrangler/state` — a genuinely separate
store from the cloud bucket, which is the point of running both.

```
env.R2 (serverless-agent-runtime)  R2 Bucket  local

$ curl -s localhost:8787/health                                              -> {"ok":true}
$ curl -s -o /dev/null -w '%{http_code}' …/thread/feat004/r2  (no header)     -> 401
$ curl -s -H "x-agent-secret: …" localhost:8787/thread/feat004/r2
{"thread":"feat004","r2":{
  "ok":true,"key":"feat004/feat004","match":true,
  "writtenLen":8192,"readLen":8192,
  "writtenSha256":"dc404a613fedaeb54034514bc6505f56b933caa5250299ba7d094377a51caa46",
  "readSha256":"dc404a613fedaeb54034514bc6505f56b933caa5250299ba7d094377a51caa46"
}}
```

**Independent cross-check** — the SHA-256 of the identical 8 192-byte payload
computed by Bun's own `crypto.subtle` outside the Worker:

```
independent sha256: dc404a613fedaeb54034514bc6505f56b933caa5250299ba7d094377a51caa46
```

That matches both digests the Worker reported. So `match:true` is not the
Worker asserting its own output — the hash the Worker puts on the response is
independently reproducible. Stable across a second call (same hash) and across a
distinct thread id (`feat004/feat004b`, same hash).

### Deployed round-trip — the real cloud bucket

Deployed version `5b41550c-0e45-4492-a78c-0d4471a6ce07`, binding live:

```
env.R2 (serverless-agent-runtime)  R2 Bucket

$ curl -s -H "x-agent-secret: …" …/thread/feat004/r2
{"thread":"feat004","r2":{
  "ok":true,"key":"feat004/feat004","match":true,
  "writtenLen":8192,"readLen":8192,
  "writtenSha256":"dc404a613fedaeb54034514bc6505f56b933caa5250299ba7d094377a51caa46",
  "readSha256":"dc404a613fedaeb54034514bc6505f56b933caa5250299ba7d094377a51caa46"
}}
```

**Three independent agreements on one number.** local written === local read
=== deployed written === deployed read === independent-Bun, all
`dc404a613fedaeb54034514bc6505f56b933caa5250299ba7d094377a51caa46`. That is the
byte-identical round-trip in both environments, cross-checked a third way.
Three more deployed calls returned `match:true` with the same hash; a distinct
key (`feat004/feat004-deployed2`) did too.

**Gate, deployed:** 401 without the secret, 401 with a wrong secret, `/health`
200 ungated. The R2 route spends R2 Class A/B ops (well inside the included
1 M / 10 M tiers), so gating it is the same precaution as `/spike` and `/ws`.

**Deploy propagation:** consistent with the known non-atomic behaviour. The
first deployed `/r2` returned 200 only after a 50 s wait; earlier features saw a
~45 s window where the old version served a share of traffic. The old version
here had no `/r2` action (it would have 404'd), so the wait was the cheap check
for full rollout rather than a correctness risk.

### What feat-004 does NOT establish

- **Not the filesystem.** A reachability spike — one fixed payload, one key,
  put-then-get. feat-010 builds `src/fs/` (inline/R2 routing by the feat-009
  threshold) on this binding.
- **No large objects, no multipart, no ranges.** 8 KiB only. R2's large-object
  path and `get` ranges are untested; feat-018's R2-sized eval task will
  exercise them.
- **No concurrency.** One key at a time, sequential put/get. Concurrent writes
  to the same key are untested.
- **The object is left in the bucket** (the spike does not delete). It is one
  8 KiB object — inside the 10 GB-mo included tier by many orders of magnitude.
- **Local R2 is local only.** `.wrangler/state` R2 is not the cloud bucket; the
  two were tested as two separate stores, which is what "both environments"
  required.

## 2026-07-30 — DO SQLite BLOB ceiling: 2 199 994 bytes accepted, 2 199 995 rejected with SQLITE_TOOBIG (feat-009, T2.1)

**The question.** feat-010's filesystem stores file content as an inline BLOB
below a threshold and routes it to R2 above it. The threshold is only
defensible if the ceiling above it was measured, not assumed — and the brief is
explicit that the reference project's 1.5 MB must not be inherited without
measurement. Local `wrangler dev`'s SQLite limits are not guaranteed to match
production (this repo already caught local and deployed diverging by two orders
of magnitude on SSE block size), so the number was taken against the DEPLOYED
Worker.

**Ran:** a temporary, gated, thread-scoped route
`GET /thread/:id/ceiling?size=<bytes>` — added, used, then reverted, mirroring
the SSE-probe precedent of `36cf911`/`1ad3e08`. (The add/revert commits were
squashed into this feature's single commit, so its source is preserved verbatim
in `docs/probes/feat-009-ceiling-probe.md` rather than in a hash that no longer
resolves.)
Inside the Durable Object it `CREATE`s a one-row scratch table
`(id INTEGER PRIMARY KEY, blob BLOB)` if needed, allocates exactly `size` bytes
**in the DO** (not posted in the request body, so a transport limit cannot
masquerade as a SQLite ceiling), fills them with `i & 0xff`, runs
`INSERT OR REPLACE … VALUES (1, ?)` binding the `Uint8Array`, and on success
reads the row back and compares `byteLength`. On any throw it returns the
verbatim `errorName` / `errorMessage` / `String(err)`. `INSERT OR REPLACE` on a
fixed id keeps the table at one row across the sweep, so the ceiling is measured
against a constant-size database, not an accumulating one; a fresh thread keeps
the `messages`/`events` tables empty too. **Spends no model tokens** — the route
never reaches the provider. It is gated like every non-`/health` route.

`scripts/ceiling-probe.ts` drives it: a 1024-byte gate probe (confirms the
route is live and the secret works), a coarse sweep
`[256K, 512K, 1M, 1.5M, 2M, 4M, 8M, 16M, 32M]` until the first failure, then a
binary search of the byte gap between the largest success and the smallest
failure, printing every raw HTTP response. Run against
`https://serverless-agent-runtime.saarthak-yadav.workers.dev`, deployed version
`23dcec4a-dbd9-427d-812f-89b680344eaa`, **after** a 60 s wait for the known
non-atomic deploy propagation (gate probe 200 with the secret, 401 without).

**Got — two independent end-to-end sweeps on two fresh threads agree to the
byte, plus a 3× direct re-confirm of the boundary:**

```
thread feat009 — coarse sweep
  262144 (256 KiB)   -> OK  readBack 262144  match true
  524288 (512 KiB)   -> OK  readBack 524288  match true
  1048576 (1 MiB)    -> OK  readBack 1048576 match true
  1572864 (1.5 MiB)  -> OK  readBack 1572864 match true
  2097152 (2 MiB)    -> OK  readBack 2097152 match true
  4194304 (4 MiB)    -> FAIL [Error]

binary search narrows 2 097 152 (OK) .. 4 194 304 (FAIL) to a single byte:
  ...
  2 199 992 -> OK
  2 199 996 -> FAIL
  2 199 994 -> OK
  2 199 995 -> FAIL

largest SUCCESS   2 199 994 bytes (2.0981 MiB)
smallest FAILURE  2 199 995 bytes (= largest success + 1 byte)
```

The verbatim raw response at the failure size (2 199 995 bytes), copied not
paraphrased:

```
HTTP 200
{
  "thread": "feat009",
  "result": {
    "size": 2199995,
    "ok": false,
    "written": 2199995,
    "errorName": "Error",
    "errorMessage": "string or blob too big: SQLITE_TOOBIG",
    "errorString": "Error: string or blob too big: SQLITE_TOOBIG"
  }
}
```

And at the largest success (2 199 994 bytes):

```
HTTP 200
{
  "thread": "feat009",
  "result": {
    "size": 2199994,
    "ok": true,
    "written": 2199994,
    "readBack": 2199994,
    "match": true
  }
}
```

The second sweep, on a fresh DO instance (`thread feat009-verify`), reproduced
the boundary **exactly**: largest SUCCESS 2 199 994, smallest FAILURE 2 199 995,
verbatim error `string or blob too big: SQLITE_TOOBIG`. A direct 3× re-probe of
the two boundary values on `feat009` agreed on every trial
(2 199 994 → `ok=true match=true`; 2 199 995 → `ok=false error=string or blob
too big: SQLITE_TOOBIG`). The full raw transcripts of both sweeps are in
`feature_list.json`'s `feat-009` evidence field.

**The error is SQLite's, not ours.** `string or blob too big: SQLITE_TOOBIG` is
the standard SQLite error raised when a TEXT or BLOB value's length exceeds the
compiled `SQLITE_MAX_LENGTH` (upstream default 10⁹). Cloudflare's Durable
Object SQLite build compiles a lower value; the boundary this deployment enforces
is **2 199 994 bytes accepted, 2 199 995 rejected**, and it is sharp to a single
byte and deterministic across two DO instances and three repeats.

> **CORRECTED 2026-07-30 (verification pass) — see the follow-up entry below.**
> This paragraph originally read: "Because the probe row is `(id, blob)` and the
> filesystem row's load-bearing value is its `content` BLOB, and
> `SQLITE_MAX_LENGTH` caps a single value (not the row total), the probe measures
> exactly the limit feat-010's inline path will hit." **The parenthetical was
> wrong, and the inference it licensed was wrong with it.** The limit is enforced
> on the **whole serialised row record**, not on one value, so the probe's
> 2-column row measures a slight *over*-estimate of what feat-010's wider row can
> hold inline. The 1 MiB threshold below is unaffected (it is 2× under the cap
> either way), but the reasoning is corrected in the follow-up entry.

**Why exactly 2 199 994 is NOT established.** ~~It is the platform's compiled
constant, surfaced at INSERT time; I did not derive it and I do not know what
sets it (it is not a round number in any obvious base, and SQLite's documented
default is 10⁹).~~ **Superseded — it IS now derived; see the follow-up entry:
the limit is a total row record of 2 200 000 bytes, and 2 199 994 is that minus
the 6-byte record header of an `(id, blob)` row.** Nothing in this entry claims
the number is stable across accounts, regions, or time; it is a measurement of
this deployment, today, quoted as such.

**Concluded — spillover threshold: 1 MiB (1 048 576 bytes).**

The rule and the margin, stated so feat-010's constant is justified rather than
magic: **the threshold is the largest power of two not exceeding half the
measured largest-accepted size.** ½ × 2 199 994 ≈ 1 099 997; the power of two at
or below that is 2²⁰ = 1 048 576 = 1 MiB.

- **Margin to the hard failure:** 2 199 995 − 1 048 576 = **1 151 419 bytes
  (≈ 1.10 MiB)**. The threshold sits at **~47.7% of the largest accepted size**,
  leaving **~52% headroom** below the point SQLite starts rejecting.
- **Why half, not nearer the edge:** the ceiling is a platform constant of
  unknown stability — and (per the follow-up entry) one whose *budget is shared
  with every other column in the row*, so the inline content column never gets
  the full number. Operating at >50% of a hard cap whose
  drift is unmeasured couples the filesystem to a number I cannot vouch for; a
  2× safety factor absorbs a substantial platform-side reduction without any
  inline write starting to fail. (2 MiB — the intuitive alternative — would leave
  only ~102 KB / ~4.6% below the failure and would break if Cloudflare lowered
  the limit by even 5%; rejected.)
- **Why floored to a power of two:** file-size thresholds are naturally round
  units, 1 MiB is the size at which "this belongs in object storage, not a
  database row" is intuitively true to a reviewer, and the round number is
  trivially defensible in an interview.
- **Practical effect:** every source file the agent writes (effectively all of
  them — source is rarely > 1 MiB) stays on the fast inline path; only genuinely
  large blobs (data/log files, the R2-sized eval task in feat-018) pay an R2
  round-trip. R2 op cost is negligible inside the included tiers.
- **feat-010 is to encode this as a constant** (e.g. `SPILLOVER_THRESHOLD = 1 << 20`),
  routing `content` inline when `size <= SPILLOVER_THRESHOLD` and to R2 otherwise.
  Its acceptance check (1 KB file inline, 5 MB file in R2) is consistent with
  this threshold on both sides. *(Forward-looking as of this entry: feat-010 was
  `not-started` when this was written and is still not-started — nothing in the
  codebase defines `SPILLOVER_THRESHOLD` yet.)*

**What this measurement does NOT establish:** why the limit is 2 199 994; that it
is the same on other Cloudflare accounts, colos, or after future platform
changes; the cost of an inline write near the ceiling (unmeasured — the sweep did
not time writes); or any limit other than the single-value BLOB length (total
database size, rows-per-database, statement complexity were not probed and are
separate SQLite limits). Quoted as "measured at 2 199 994 bytes on this
deployment, 2026-07-30" — never as a guaranteed property of Durable Objects.

## 2026-07-30 — CORRECTION to feat-009: the cap is the whole row record (2 200 000 bytes), and that derives 2 199 994

**Why this entry exists.** A verification pass re-ran the feat-009 probe and
found that the entry above states one thing that is false and one thing that is
needlessly unknown:

1. **False:** "`SQLITE_MAX_LENGTH` caps a single value (not the row total), so
   the probe measures exactly the limit feat-010's inline path will hit."
2. **Needlessly unknown:** "Why exactly 2 199 994 is NOT established … it is not
   a round number in any obvious base."

Both are corrected here. The headline measurement (2 199 994 accepted / 2 199 995
rejected on the deployed 2-column row) **stands unchanged and is reconfirmed** —
it is the *interpretation* that was wrong.

**How it surfaced.** Restoring the reverted probe (source preserved in
`docs/probes/feat-009-ceiling-probe.md`) to re-measure, the
restored table carried one extra column (`pad TEXT`) so the row shape could be
varied. Against local `wrangler dev` the boundary came out at **2 199 993
accepted / 2 199 994 rejected** — exactly **one byte lower** than deployed. One
byte is precisely the extra record-header byte an additional column costs. A
per-value limit cannot explain a one-byte shift caused by adding an unrelated,
*empty* sibling column; a whole-record limit explains it exactly.

**Ran (local `wrangler dev`, table `(id INTEGER PRIMARY KEY, blob BLOB NOT NULL,
pad TEXT)`).** Boundary located for several row shapes:

| shape | largest accepted | first rejected |
|---|---|---|
| `pad=''`, vary blob | blob 2 199 993 | blob 2 199 994 |
| `pad`=1 000 B, vary blob | blob 2 198 992 | blob 2 198 993 |
| `pad`=100 000 B, vary blob | blob 2 099 991 | blob 2 099 992 |
| blob=1 000 B, vary `pad` | pad 2 198 992 | pad 2 198 993 |
| blob=1 MiB, vary `pad` | (pad 1 151 414) | pad 1 151 415 |

Every rejection carries the same verbatim error as the original sweep:
`string or blob too big: SQLITE_TOOBIG`.

**Got — one rule fits all of it, with zero exceptions.** Score each row by its
serialised SQLite record size: a header of `varint(header-length)` + one serial
type per column (an `INTEGER PRIMARY KEY` is the rowid alias, stored as serial
type 0 = 1 byte; a BLOB of *n* bytes has serial type `12+2n`, TEXT `13+2n`, each
itself a varint of 1/2/3/4 bytes for values below 128/16 384/2 097 152/268 435 456),
plus the payload bytes. Then:

> **A row is accepted iff its total record size ≤ 2 200 000 bytes, and rejected
> at 2 200 001.**

All eleven boundary observations — the nine local ones above **and the two
deployed ones from the original sweep, which this pass did not produce** — land
on exactly 2 200 000 (accepted) or 2 200 001 (rejected). Worked through:

```
LOCAL  3-col pad=''     blob=2199993 OK   -> 1+1+4+1 hdr + 2199993      = 2200000
LOCAL  3-col pad=''     blob=2199994 FAIL -> 1+1+4+1 hdr + 2199994      = 2200001
LOCAL  3-col pad=1e3    blob=2198992 OK   -> 1+1+4+2 hdr + 2198992+1000 = 2200000
LOCAL  3-col pad=1e3    blob=2198993 FAIL -> 1+1+4+2 hdr + 2198993+1000 = 2200001
LOCAL  3-col pad=1e5    blob=2099991 OK   -> 1+1+4+3 hdr + 2099991+1e5  = 2200000
LOCAL  3-col pad=1e5    blob=2099992 FAIL -> 1+1+4+3 hdr + 2099992+1e5  = 2200001
LOCAL  3-col blob=1e3   pad=2198992  OK   -> 1+1+2+4 hdr + 1000+2198992 = 2200000
LOCAL  3-col blob=1e3   pad=2198993  FAIL -> 1+1+2+4 hdr + 1000+2198993 = 2200001
LOCAL  3-col blob=1MiB  pad=1151415  FAIL -> 1+1+4+4 hdr + 1048576+…    = 2200001
DEPLOY 2-col            blob=2199994 OK   -> 1+1+4   hdr + 2199994      = 2200000
DEPLOY 2-col            blob=2199995 FAIL -> 1+1+4   hdr + 2199995      = 2200001
```

**So 2 199 994 is no longer a mystery number.** It is `2 200 000 − 6`, where 6 is
the record header of an `(INTEGER PRIMARY KEY, BLOB)` row (1 header-length byte +
1 rowid-alias byte + a 4-byte serial-type varint for a ~2 MB blob). Cloudflare's
DO SQLite build compiles `SQLITE_MAX_LENGTH` / `SQLITE_LIMIT_LENGTH` to a round
decimal **2 200 000**, and SQLite applies that limit to the record assembled by
`OP_MakeRecord`, which is why sibling columns spend the same budget.

**Two further findings, both worth having:**

- **Local and deployed agree exactly.** After accounting for the extra column,
  local `wrangler dev` and the deployed Worker enforce the *same* 2 200 000-byte
  constant. The original entry hedged that local limits "are not guaranteed to
  match production" — correct as a policy, and the deployed measurement was still
  the right one to take, but for *this* limit they do match.
- **The probe was slightly optimistic for feat-010's purposes.** feat-010's
  `files` row is not `(id, blob)`; it carries `path`, `size`, `mtime`, etc. Every
  one of those columns, plus its serial-type header byte, comes out of the same
  2 200 000 budget. Inline content therefore caps at `2 200 000 − (header +
  sibling payload)` — for a row with a 200-byte path and a few integers, on the
  order of ~2 199 7xx rather than 2 199 994. Immaterial against a 1 MiB
  threshold; material to anyone who tried to run near the edge.

**Threshold unchanged: 1 MiB (1 048 576 bytes).** The decision does not move —
if anything this strengthens it, since the correction shows the usable inline
budget is *less* than the headline number and is shared with columns feat-010
has not been written yet. But one clause of the original *rationale* is now
retired: the margin was justified partly by the constant being "non-round and
unexplained", and it is in fact round and now explained. The margin's remaining
and sufficient justification is stability, not ignorance: 2 200 000 is a
compiled platform constant that Cloudflare can change without notice, the
inline column shares it with siblings, and a 2× factor absorbs both.

**Method caveat — this correction is LOCAL, the headline is DEPLOYED.** The
multi-shape sweep was run against `wrangler dev`, not the deployed Worker, so
per this project's own rule it is not resume-grade on its own. What makes it
trustworthy anyway: the rule it infers *predicts the two deployed data points
exactly*, and those were measured before this pass and not adjusted. Still, the
strictly-deployed claim remains only "largest accepted single-BLOB row on a
2-column table: 2 199 994 bytes, 2026-07-30". **NOT established:** that the
2 200 000 record rule holds on the deployed build for row shapes other than the
one 2-column row already measured there (predicted, not observed); that
2 200 000 is stable across accounts/colos/time; the exact comparison operator in
Cloudflare's build (whether the compiled constant is 2 200 000 with a `>` test
or 2 200 001 with a `>=` test — the observable boundary is the same either way).

## 2026-07-30 — Filesystem with R2 spillover: 1 KB inline, 5 MB an R2 pointer, both byte-identical (feat-010, T2.2)

**Why this entry exists.** feat-009 measured a number; this is the feature that
spends it. The threshold was **not re-chosen here** — `src/fs/limits.ts` encodes
`SPILLOVER_THRESHOLD = 1 << 20` (1 048 576 B) with feat-009's provenance in the
doc comment, and the check below reports the constant it actually used so the
two entries can be read against each other.

**Ran.** `src/fs/` implements the `files` schema from `docs/ARCHITECTURE.md`,
routing content inline at or below the threshold and to R2 above it. A gated
route `GET /thread/:id/fs` runs the acceptance exercise inside the Durable
Object (the `files` table exists nowhere else), and `GET /thread/:id/files` reads
the rows back through a SELECT-only path. `scripts/fs-check.ts` drives both from
outside and — the part that matters — **rebuilds each payload locally and hashes
it with Bun's own `crypto.subtle`**, so the digests are checked against numbers
the Worker had no hand in producing.

```
bunx wrangler deploy                       # version db29dbc2-9dcc-4a49-bed1-8470ef1c9e43
bun scripts/fs-check.ts https://serverless-agent-runtime.saarthak-yadav.workers.dev feat010
```

**Got — the rows, deployed** (verbatim from the response; the two boundary files
are in the full output in `feature_list.json`):

```
"small": {
  "path": "/fs-check/small-1kb.bin", "requestedBytes": 1024,
  "row": { "kind": "file", "size": 1024, "storage": "inline", "r2_key": null,
           "content": { "sqlType": "ArrayBuffer", "byteLength": 1024,
                        "sha256": "6a3cc148…c22dbe8",
                        "hexPrefix": "000102030405060708090a0b0c0d0e0f…" } },
  "readBack": { "byteLength": 1024, "sha256": "6a3cc148…c22dbe8" },
  "bytesIdentical": true, "rowContentMatchesWritten": true, "r2Object": null }

"large": {
  "path": "/fs-check/large-5mb.bin", "requestedBytes": 5242880,
  "row": { "kind": "file", "size": 5242880, "storage": "r2",
           "r2_key": "tenant/feat010/6fac87da…e1027ec",
           "content": { "sqlType": "null", "byteLength": null, "sha256": null } },
  "readBack": { "byteLength": 5242880, "sha256": "6fac87da…e1027ec" },
  "bytesIdentical": true,
  "r2Object": { "found": true, "size": 5242880 } }
```

19/19 checks passed on three deployed runs: `feat010`, a fresh `feat010-verify`,
and `feat010` a second time. Every digest agrees with the independently computed
one, and local `wrangler dev` produced the identical digests
(`6a3cc148…` / `6fac87da…` / `9a058339…` / `c422bdfb…`) on two threads.

**Got — the row read by SQLite itself**, through wrangler's Local Explorer API,
which is not this project's code at all:

```
POST /cdn-cgi/explorer/api/workers/durable_objects/namespaces/
       serverless-agent-runtime-AgentThread/query
SELECT substr(path,1,28), length(path), kind, size, storage,
       typeof(content), length(content), hex(substr(content,1,8)),
       typeof(r2_key), <payload accounting> FROM files ORDER BY path

path_head                    | path_len | kind | size    | storage | typeof(content) | length(content) | first8_hex       | typeof(r2_key) | payload+16
/fs-check                    |        9 | dir  |       0 | none    | null            | NULL            |                  | null           |         33
/fs-check/aaaaaaaaaaaaaaaaaa |     1024 | file | 1048576 | inline  | blob            | 1048576         | 0001020304050607 | null           |    1049635
/fs-check/large-5mb.bin      |       23 | file | 5242880 | r2      | null            | NULL            |                  | text           |        140
/fs-check/over-by-one.bin    |       25 | file | 1048577 | r2      | null            | NULL            |                  | text           |        142
/fs-check/small-1kb.bin      |       23 | file |    1024 | inline  | blob            | 1024            | 0001020304050607 | null           |       1082
```

`typeof(content)` is SQLite's own answer, so `blob` on the 1 KB row and `null` on
the 5 MB row is the engine reporting which path the write took, not this code
asserting it. (This inspection is **local**: the equivalent query against the
deployed object would need the account-level API, and the deployed row inspection
above goes through our own SELECT.)

**Got — the threshold pinned from both sides, on the real engine.** The check
also writes exactly 1 048 576 B and exactly 1 048 577 B:

```
exactly 1 MiB, under a 1024-byte path -> storage inline, content blob 1048576 B
one byte more                         -> storage r2, content NULL, key c422bdfb…
```

**Concluded.**

1. **The routing rule is `size <= SPILLOVER_THRESHOLD` → inline, else R2**, and
   both sides of that comparison are observed rather than reasoned about.
2. **The single-BLOB figure is not the inline cap, and the code does not treat
   it as one.** feat-009's correction established a 2 200 000 B *whole-record*
   ceiling shared with every sibling column. So paths are capped at 1024 UTF-8
   bytes and `worstCaseInlineRecordBytes()` bounds the largest row this store can
   build at **1 050 684 B** — checked against 2 200 000 in `test/fs.test.ts`,
   leaving **1 149 316 B** unspent. That row was then actually written: the
   at-threshold file sits under a 1024-byte path, and SQLite reports its
   serialised payload at **≈ 1 049 635 B**. Metadata costs ~1 059 B beyond the
   content on that row — immaterial at 1 MiB, and exactly the term that would
   have been missed by treating 2 199 994 as the inline budget.
3. **Content-addressed spillover.** The R2 key is
   `tenant/<tenantId>/<sha256(content)>`, with `tenantId` bound at DO
   construction. Identical content under two paths shares one object, so an
   object is collected only when no surviving row references it; the deployed
   runs show the same payload under `tenant/feat010/…` and
   `tenant/feat010-verify/…` — different keys, because the prefix is the tenant.
4. **The put precedes the row insert.** A failure between them leaves an orphan
   in the bucket rather than a row pointing at nothing.

**Gate, deployed:** `/fs` and `/files` both 401 with no secret and 401 with a
wrong one, 200 with the right one; `/health` 200 ungated.

**Deploy propagation:** `/files` returned 200 at the first 10 s probe and 12/12
on a follow-up burst, so the acceptance runs were taken against the new version.
Faster than the ~45 s seen in feat-007/008 — recorded, not explained.

**Cost:** zero model tokens. Nothing in feat-010 reaches the provider.

**What this does NOT establish:** nothing about glob or grep (feat-011,
feat-012) — this is the interface they sit on, not a search implementation; no
concurrency (all writes sequential, one thread at a time, and two writers racing
one path is untested); no timing (the deployed check took 3.0–4.2 s wall clock
for ~7 MB of writes plus read-back, which is one sample of a route that does four
files of work and is not a benchmark); no multipart or ranged R2 reads (a 5 MB
`get` is a single `arrayBuffer()`, and a file large enough to need streaming
would need a different read path); no eviction interaction (the DO was warm
throughout); and the deployed row inspection is our own SELECT — the
engine-level `typeof(content)` cross-check was taken locally.

---

## 2026-07-31 — Custom glob: the syntax it supports, and the syntax it refuses to (feat-011, T2.3)

**Why this entry exists, and why it is mostly prose rather than a number.**
feat-011 produces no measurement — nothing here is timed, sized or benchmarked,
and nothing in it belongs on a resume as a number. What it produces is a
*contract*. feat-013 hands this matcher to the model as its view of the
filesystem, so every question the matcher answers wrongly becomes a file the
agent believes does not exist. "Not supported" written down here is a design
decision; "not supported" discovered later by feat-013 is a bug. Both halves are
therefore written out below, with a reason per exclusion, and every line of both
halves is pinned by a test in `test/glob.test.ts`.

**Hand-written, and checkable.** `src/fs/glob.ts` imports exactly two things:
`FsError`/`normalizePath` from `./paths` and `subtreeBounds`/`FileStat` from
`./store`. `package.json` has no matcher dependency, and

```
$ find node_modules -maxdepth 3 -type d \( -name minimatch -o -name picomatch \
    -o -name micromatch -o -name fast-glob -o -name glob -o -name globby \
    -o -name braces -o -name nanomatch \)
(no output)
```

— no such package is present even transitively. AGENTS.md marks `glob` and
`grep` hand-written on purpose: there is no filesystem to shell out to, the
`files` table *is* the filesystem, and writing the matcher is the point.

### Path semantics are feat-010's, not a second set

Both the pattern and the path under test go through `normalizePath` before
anything else happens. Nothing in `glob.ts` splits, joins, resolves or validates
a path itself. A pattern is therefore subject to exactly the rules a path is:
absolute, `.` and `..` resolved, escaping the root refused, control characters
refused, 1024 UTF-8 bytes maximum. A relative pattern is joined to the `from`
option (default `/`) and normalized — the same join, not a second one.

This was the first decision made and it is the load-bearing one. Two path
semantics in one repo is a bug waiting for a slow day: a matcher that disagreed
with `stat()` about which string names a file would produce results that read as
plausible and are wrong.

The one consequence worth stating: normalization runs **once, before brace
expansion**, so an alternative that introduces a `..` segment (`/a/{b,..}/c` →
`/a/../c`) keeps it as a literal segment name. It is inert — no stored path can
contain a `..` segment, because `normalizePath` resolved it away on write — so
that alternative matches nothing. It cannot reach outside the table.

### SUPPORTED

| Syntax | Meaning here |
|---|---|
| `*` | any run of characters, **inside one segment**; matches the empty run; matches a leading dot |
| `**` | zero or more whole segments — **the only construct that crosses `/`**; only when the segment is exactly `**` |
| `?` | exactly one Unicode **code point**, never `/` |
| `{a,b}` | alternation; nests; an alternative may contain `/`; an empty alternative is allowed |
| `[abc]` `[a-z]` | character class, one code point, never `/` |
| `[!abc]` `[^abc]` | negated class; `!` and `^` both work |
| `[]abc]` `[a-]` | `]` first and `-` last are literals, per POSIX |

Two API decisions that are part of the contract:

- **Directories are excluded by default.** They are rows in this table too, so
  `/src/**` would otherwise return `/src` and every directory under it.
  `kind: "dir" | "any"` asks for them. This is `fast-glob`'s default and what a
  caller almost always means, but it is a default, so it is written down.
- **There is no result cap, deliberately.** A truncated glob is not a smaller
  answer, it is a wrong one. If feat-013 needs a cap it belongs at the tool
  layer, where the truncation can be *reported* to the model rather than
  silently making an existing file look absent.

Three behaviours inside the supported set that are choices, not consequences:

1. **A trailing `**` matches the directory itself.** `/src/**` matches `/src`.
   `**` means zero-or-more segments *everywhere* it appears, with no special case
   at the end; some shells special-case it and this deliberately does not,
   because one rule that always holds beats two rules that mostly do. The
   spelling for "everything under `/src`, excluding `/src`" is `/src/` + `**` +
   `/*`.
2. **`?` counts code points, not UTF-16 units and not bytes.** So `?` matches
   `é` (U+00E9) and matches `🙂` (a surrogate pair) — but a combining sequence
   `e` + U+0301 is two code points and needs `??`. No NFC folding happens
   anywhere in this filesystem, so pretending otherwise here would be a lie
   about what `write()` stored.
3. **A character class is the only way to match a metacharacter literally** —
   `[*]`, `[?]`, `[[]`, `[{]`. That is a direct consequence of having no
   backslash escapes (below), so the escape hatch has to work, and it is tested
   for every metacharacter.

Only three things throw `FsError`: a pattern `normalizePath` rejects, an
expansion past the cap, and a reversed class range `[z-a]`. Everything else has
a defined behaviour rather than an exception.

**`MAX_BRACE_EXPANSIONS = 256`, and it is not a measurement.** Brace expansion is
multiplicative and the pattern is model-written, so `{a,b}` nine times over is
512 patterns from 46 characters. 256 is 2⁸ — eight nested two-way choices, far
past anything written on purpose. Nothing was benchmarked to pick it; it is a
design cap and is labelled as one in the source. Over the cap the compile is
refused rather than computed.

**A reversed range is the one malformed class that throws.** `[z-a]` can only be
a mistake, and the alternative — a class that matches nothing, forever, quietly —
is exactly the failure mode this feature exists to avoid.

### DELIBERATELY NOT SUPPORTED — and what happens instead

Every row here has a test asserting the behaviour in the third column, so these
are documented behaviours rather than undefined ones.

| Not supported | Why not | What happens instead |
|---|---|---|
| **backslash escapes** (`\*`) | There is no shell here to have stripped a backslash, and a path may legitimately contain one. Making `\` an escape would make a real filename unmatchable and would need a second escaping rule inside classes. | `\` is an ordinary character. `/src/\*.ts` matches names starting with a literal backslash. Use `[*]` to match an asterisk. |
| **`!` pattern negation** | Negation is a *set* operation, not a matching one. It belongs in the caller's filter or in feat-013's tool schema, where an exclude list can be shown to the model, not smuggled into a leading character. | `!` is an ordinary character; `/src/!a.ts` matches a file called `!a.ts`. |
| **extglob** `!(…)` `+(…)` `@(…)` `*(…)` `?(…)` | Real regex-grade alternation with quantifiers, needing a backtracking engine per segment. The cost is not the code, it is that `(`, `)` and `|` would stop being ordinary filename characters. `{a,b}` already covers the common case. | `(`, `)`, `|` are literal; a leading `?`/`*`/`+` keeps its ordinary meaning. `/src/?(a).ts` matches `x(a).ts`, not `a.ts`. |
| **POSIX classes** `[[:alpha:]]` | A named-class table (`alpha`, `digit`, `punct`, …) whose meaning is locale- and Unicode-version-dependent. `[a-z]` says what it means with no table. | Parses as an ordinary class: the class ends at the first `]`, so `[[:alpha:]]` is the set `[ : a l p h` followed by a literal `]`, matching two-character names like `a]`. |
| **`{1..5}` / `{a..z}` sequences** | Needs a numeric/alphabetic mini-language (padding, step, direction) that has nothing to do with matching paths. | A brace group with no top-level comma is not a group, exactly as in bash: `{1..5}` and `{a}` are literal text. |
| **case-insensitive matching** | `path` is a `TEXT PRIMARY KEY` under SQLite's default BINARY collation, so the *table* is case-sensitive. A case-folding matcher would disagree with `stat()` about which files exist — and Unicode case folding is locale-dependent besides. | Always case-sensitive. `/README*` does not match `/readme.md`. |
| **the dotfile rule** | bash and minimatch hide leading-dot names from `*`. Copying that would mean `/**` + `/*` silently omits `.env` — precisely the wrong-but-plausible answer this feature exists to avoid. An agent that cannot see `.gitignore` unless it knows to ask twice is worse off than one with no hidden-file concept at all. | `*` matches a leading dot. `/*` matches `/.env`. |
| **implicit recursion** | `*.ts` meaning "anywhere" would make the anchored form unspellable and would make every cheap pattern a full-table scan. | Patterns are anchored. `*.ts` is root-level only; recursion is opt-in with `**`. |
| **partial-segment `**`** (`**.ts`, `a**b`, `***`) | Only a whole segment can sensibly mean "zero or more segments"; `**.ts` has no coherent reading that crosses `/`. | Runs of `*` collapse to one `*`, so these behave as `*` and stay inside their segment. |
| **`~` expansion, environment variables** | There is no home directory, no user and no environment inside a Durable Object. | `~` and `$` are ordinary characters; `~/x` is the relative pattern `/~/x`. |
| **multiple patterns / ignore lists per call** | One pattern in, one list out. Composing is the caller's job and is one `.filter()`. | `glob()` takes exactly one pattern. |

**One known interaction, recorded rather than papered over.** Brace expansion
runs before character classes are parsed and does not know they exist, so a `{`,
`}` or `,` written *inside* a class still counts as brace syntax. Alone the
escape hatch works — `/data/[{].bin` matches `/data/{.bin`, because there is no
group to find. Combined with a real group in the same pattern, the scanner splits
inside the class: `/data/{[{],[}]}.bin` expands to `/data/{[]]}.bin` and
`/data/{[[]}.bin`. That is pinned by a test. The fix would be teaching the brace
scanner about class syntax, i.e. two parsers that must agree about the same
characters — a worse bug than a rare pattern behaving oddly.

### How it works, in two paragraphs

Compile: normalize the pattern → expand braces over the whole string (groups may
contain `/`, so expansion must precede segmentation) → split each expansion into
segments → compile each segment to tokens (`star`, `any`, `lit`, `class`), with
the segment that is exactly `**` marked as a globstar.

Match: two levels of the same standard backtracking wildcard loop — advance
greedily, remember the last variable-length wildcard, and on a mismatch resume
one position further along it. At the segment level the wildcard is `**`; at the
character level it is `*`. Each level has exactly one variable-length construct,
which is why one backtrack point suffices and why there is no recursion and no
exponential case: worst case is O(pattern × subject) per level. A path segment
can never contain `/` because the split guarantees it, so `*`, `?` and classes
need no "must not match `/`" rule — that property is structural rather than a
check someone could forget.

`glob()` filters `FileStore.stats()`. Before running the matcher it skips rows
outside the pattern's literal leading directory, using feat-010's own
`subtreeBounds` half-open range so that "under this directory" means here exactly
what it means to `FileStore.remove`. A test asserts, for seven patterns, that the
filtered result equals the unfiltered walk — the optimisation is checked against
the thing it optimises rather than trusted.

### Acceptance — T2.3: unit tests, including `**` across directories and a non-match

```
$ bun test test/glob.test.ts
bun test v1.2.15 (df017990)

test/glob.test.ts:
(pass) * — within one segment, never across > matches a run of characters inside a segment [0.89ms]
(pass) * — within one segment, never across > matches the empty run [0.44ms]
(pass) * — within one segment, never across > stops at a directory boundary — this is the whole point of * [0.10ms]
(pass) * — within one segment, never across > backtracks rather than committing to the first greedy split [0.12ms]
(pass) ** — crossing directory boundaries > crosses any number of boundaries, including zero [0.06ms]
(pass) ** — crossing directory boundaries > crosses boundaries in the middle of a pattern too [0.06ms]
(pass) ** — crossing directory boundaries > more than one ** in a pattern, with backtracking between them [0.06ms]
(pass) ** — crossing directory boundaries > a trailing ** matches the directory itself as well as its subtree [0.07ms]
(pass) ** — crossing directory boundaries > a leading ** anchors nothing [0.13ms]
(pass) ? — exactly one character > matches one character and never a separator [0.12ms]
(pass) ? — exactly one character > one character means one Unicode code point, not one UTF-16 unit [0.05ms]
(pass) {a,b} — brace alternation > expands to alternatives, in order, left group first [0.10ms]
(pass) {a,b} — brace alternation > matches any alternative and nothing else [0.08ms]
(pass) {a,b} — brace alternation > nests [0.07ms]
(pass) {a,b} — brace alternation > a group may contain a separator, so alternatives differ in depth [0.03ms]
(pass) {a,b} — brace alternation > an empty alternative is an alternative [0.02ms]
(pass) {a,b} — brace alternation > refuses an expansion past the cap instead of computing it [0.66ms]
(pass) character classes > [abc], ranges, and multiple ranges in one class [0.16ms]
(pass) character classes > a class matches exactly one character [0.06ms]
(pass) character classes > negation, with either ! or ^ [0.02ms]
(pass) character classes > ] first and - last are literals, per POSIX [0.04ms]
(pass) character classes > a class is the only way to match a metacharacter literally [0.04ms]
(pass) character classes > a reversed range is refused, not silently matched by nothing [0.08ms]
(pass) path semantics are feat-010's, applied to the pattern too > the pattern is normalized before it is compiled [0.03ms]
(pass) path semantics are feat-010's, applied to the pattern too > the path under test is normalized before it is matched [0.03ms]
(pass) path semantics are feat-010's, applied to the pattern too > a pattern that escapes the root, or is malformed, is refused [0.03ms]
(pass) path semantics are feat-010's, applied to the pattern too > a relative pattern is resolved against `from`, which defaults to / [0.16ms]
(pass) path semantics are feat-010's, applied to the pattern too > `base` is the literal prefix every expansion shares [0.04ms]
(pass) deliberately NOT supported — the documented behaviour of each > backslash escapes: a backslash is an ordinary path character [0.07ms]
(pass) deliberately NOT supported — the documented behaviour of each > ! negation of a pattern: a leading ! is a literal character [0.03ms]
(pass) deliberately NOT supported — the documented behaviour of each > extglob: !(…) +(…) @(…) *(…) ?(…) are not groups [0.03ms]
(pass) deliberately NOT supported — the documented behaviour of each > POSIX bracket expressions: [[:alpha:]] is an ordinary class [0.04ms]
(pass) deliberately NOT supported — the documented behaviour of each > {1..5} sequence expressions: literal text [0.05ms]
(pass) deliberately NOT supported — the documented behaviour of each > an unmatched { or [ is a literal character, not an error [0.04ms]
(pass) deliberately NOT supported — the documented behaviour of each > a brace character inside a class, in a pattern that also has a group [0.04ms]
(pass) deliberately NOT supported — the documented behaviour of each > case-insensitive matching: matching is case-sensitive, always [0.06ms]
(pass) deliberately NOT supported — the documented behaviour of each > the dotfile rule: * matches a leading dot [0.04ms]
(pass) deliberately NOT supported — the documented behaviour of each > implicit recursion: a pattern is anchored, ** is opt-in [0.01ms]
(pass) deliberately NOT supported — the documented behaviour of each > partial-segment **: only a whole segment crosses directories [0.04ms]
(pass) deliberately NOT supported — the documented behaviour of each > ~ expansion: a tilde is an ordinary character [0.03ms]
(pass) deliberately NOT supported — the documented behaviour of each > .. produced by a brace expansion is not re-resolved [0.02ms]
(pass) glob over the file table > ** crosses directory boundaries over real rows [0.32ms]
(pass) glob over the file table > a non-matching pattern returns nothing [0.30ms]
(pass) glob over the file table > results are ordered by path, and are whole rows not just names [0.05ms]
(pass) glob over the file table > a spilled file matches exactly like an inline one
(pass) glob over the file table > directories are excluded by default and available on request [0.20ms]
(pass) glob over the file table > brace alternation and classes over real rows [0.12ms]
(pass) glob over the file table > a relative pattern is resolved against `from`
(pass) glob over the file table > the literal-base filter never hides a row the matcher would accept [0.32ms]
(pass) glob over the file table > the root is never returned — it has no row

 50 pass
 0 fail
 183 expect() calls
Ran 50 tests across 1 files. [29.00ms]
```

The two the check names by hand:

- **`**` crossing directory boundaries** — five tests. `/**` + `/*.ts` matches at
  depth 0, 1 and 4; a mid-pattern `**` matches `/src/a/b/test/x.ts`; two `**` in
  one pattern backtrack against each other; and `/**` + `/a/*.ts` matches
  `/x/a/y/a/z.ts`, which requires abandoning the first candidate for `a`. Over
  real rows: `/**` + `/*.ts` returns the three `.ts` files at three different
  depths and nothing else.
- **A non-matching case returning nothing** — `/**` + `/*.rs` → `[]`,
  `/nope/**` → `[]`, `/src/lib/[0-9]*.ts` → `[]`, `/src/index.tsx` → `[]`,
  against a store holding seven real files.

Whole suite after the feature: `bun run typecheck` clean, `bun test` **122 pass /
0 fail / 439 expect() calls** across 8 files, up from 72 / 0 / 256 across 7.

The last block of the test file runs `glob()` against a real `FileStore` on a
real `bun:sqlite` engine, including a file of `SPILLOVER_THRESHOLD + 1` bytes
that is stored as an R2 pointer. It matches identically to the inline file beside
it, and the returned row still reports `storage: "r2"` — glob never learns where
a file's bytes are, which is the property feat-010 routed inside the store to
guarantee.

**Cost:** zero model tokens. Nothing in feat-011 reaches the provider.

**What this does NOT establish.** No measurement of any kind — nothing here is
timed and no number in this entry is a benchmark; the only constants are a
design cap (256) and feat-010's inherited limits. Not run inside a Durable
Object: the matcher is pure TypeScript over strings and touches no binding, but
"passes under Bun" is not "ran on workerd", and the first deployed exercise of it
will be feat-013's. No performance claim: the algorithm is O(pattern × subject)
per level by construction, which is an argument from the code and not a
measurement, and `glob()` currently walks every row rather than pushing the
pattern into SQL. The model has never seen this matcher — whether the documented
syntax is the syntax a model actually writes is feat-013's question, and if it
turns out models reach for `!(…)` or expect `*.ts` to recurse, that is an
argument for changing the contract, made there and recorded here.

---

## 2026-07-31 — Custom grep: four decisions, and the one that costs money (feat-012, T2.4)

**Why this entry exists.** Like feat-011 it produces no benchmark and no resume
number. What it produces is a *contract*, and one clause of that contract is
load-bearing in a way glob's was not: **grep can return a partial answer.** glob
either matches a path or does not, and its answer is bounded by the number of
files. grep reads content, content is unbounded, and reading it can cost an R2
`GET`. So every one of the four decisions the task names is really the same
question asked four ways — *what happens at the edge, and does the caller find
out?* feat-013 hands this to the model. An agent that searches a file tree and is
quietly handed partial results will draw confident wrong conclusions and have no
way to know it.

**Hand-written, and checkable.** `src/fs/regex.ts` imports exactly one thing —
`FsError` from `./paths`. `src/fs/grep.ts` imports four: `glob`/`GlobSource` from
`./glob`, `SPILLOVER_THRESHOLD` from `./limits`, `FsError` from `./paths`, and
the engine from `./regex`. Neither file contains a `RegExp`, a regex literal, or
a call to `String.prototype.match`/`replace`. `package.json` has no matcher
dependency and

```
$ find node_modules -maxdepth 3 -type d \( -name minimatch -o -name picomatch \
    -o -name micromatch -o -name fast-glob -o -name glob -o -name globby \
    -o -name braces -o -name nanomatch -o -name re2 -o -name xregexp \
    -o -name regexpu-core -o -name ripgrep -o -name vscode-ripgrep \)
(no output)
```

`RegExp` appears in `test/grep.test.ts` and nowhere else — as an *oracle*, which
is the opposite of a dependency. See the differential test below.

### Path semantics are feat-010's; scoping is feat-011's

Nothing in `grep.ts` splits, joins, resolves or validates a path — the same line
feat-011 held. Candidate files come from calling `glob()` itself: `include` is a
glob pattern and `from` is glob's own base directory, both handed straight
through. So a grep is scoped in exactly the syntax a glob is scoped in, refuses
exactly the patterns a glob refuses (`include: "/../etc"` throws `FsError`), and
there is **one** matcher for paths in this repo rather than a second one that
could disagree. `include` defaults to `**`, and `kind: "file"` is what drops the
directory rows the table also holds.

### DECISION 1 — Regex, and a catastrophic pattern is impossible rather than caught

**Regex, with `fixed: true` for literal search.** Both compile to the same
program, so `fixed` is a parse mode and not a second matcher.

The interesting half is the second clause of the question. The usual answer is a
timeout, and a timeout is a bad answer *here specifically*: it converts a
pathological pattern into a **partial search result**, which is the exact failure
this feature exists to prevent. So the guarantee is structural instead:

- The pattern compiles to an NFA program; matching is a Thompson/Pike
  simulation that advances every live thread in lockstep over the input, with at
  most one thread per program counter. **Worst case O(program × input), on every
  input.** There is no string on which this engine takes exponential time,
  because there is no construct in it that can backtrack.
- The two constructs that would break that bound are **refused at compile time,
  by name**: backreferences (`\1` — what makes regex matching NP-hard) and
  lookaround (`(?=`, `(?<=` — needs a nested search). Refusing them is not a gap
  in the implementation; it is the price of the bound.
- Lazy quantifiers (`a*?`) are refused for a different reason: they express a
  *preference* between matches of different lengths, and a parallel simulation
  has no preference to express. Silently treating `a*?` as `a*` would answer a
  question the caller did not ask.
- Two compile caps stop the only remaining blow-up, which is program *size*:
  `MAX_REPEAT = 1000` per `{m,n}` bound and `MAX_PROGRAM_SIZE = 4096`
  instructions. `a{500}{500}` asks for 250 000 instructions from thirteen
  characters; it is refused rather than allocated. Both are **design caps, not
  measurements** — nothing was benchmarked to pick them.

Consequence, written down because it is observable: matching is
**leftmost-longest (POSIX)**, not leftmost-first (Perl). `/a|ab/` on `"ab"`
returns `"ab"` here and `"a"` in `RegExp`. For grep — "which line, and where" —
the difference shows up only in the reported length.

| Supported | |
|---|---|
| literals, `.` | `.` is any code point; matching is per line, so it never meets a newline |
| `[abc]` `[a-z]` `[^a]` `[]a]` `[a-]` | classes; `]` first and `-` last are literals, as in feat-011's glob |
| `\d \D \w \W \s \S` | **ASCII**, inside and outside classes |
| `\b \B` | word boundaries, ASCII word characters |
| `^ $` | **line** anchors — matching is line-oriented |
| `* + ? {m} {m,} {m,n}` | all greedy; there is no other kind here |
| `\|`, `(…)`, `(?:…)` | alternation and grouping. **Nothing captures** — grep answers "where", not "what did group 2 hold" |
| `\.` `\(` `\\` … | a backslash before punctuation makes it literal |
| `\n \r \t \f \v` | the usual control escapes |

| Refused, by name | Why |
|---|---|
| backreferences `\1` | makes matching NP-hard; refusing them buys the linear bound |
| lookahead / lookbehind / named groups `(?…)` | needs a nested search this engine deliberately cannot do |
| lazy quantifiers `*?` `+?` `??` `{m,n}?` | no preference to express under leftmost-longest |
| `\p{L}`, `\uNNNN`, `\xNN` | Unicode property tables and numeric escapes; a table is data this repo has not measured |
| `[[:alpha:]]` | same reason; `[a-z]` says what it means with no table |
| capture groups as *output* | nothing to report them to |

Malformed patterns throw `FsError` with a position: `*a` (nothing to repeat),
`(a`, `a)`, `[abc`, `[z-a]` (reversed range — the same call feat-011 made, for
the same reason: a class that matches nothing forever is worse than an error),
`a{3,1}`, a trailing backslash, and the empty pattern. A `{` that is not a bound
is an ordinary character, so `/^\s*{$/` compiles — that is a real search someone
writes.

**`\d`, `\w`, `\s` are ASCII and this is a decision, not an oversight.** The
Unicode definitions are property tables that change between Unicode versions;
there is no library here to carry one and hand-copying a table would be inventing
data. A model that wants Unicode digits can write the range it means.

### DECISION 2 — Case-sensitive by default, caller-controlled

`caseInsensitive: false` unless the caller asks. **And this is deliberately
different from glob, which is case-sensitive with no option at all.** The
asymmetry has a reason: glob matches *paths*, which are `TEXT PRIMARY KEY` under
SQLite's BINARY collation, so a case-folding glob would disagree with `stat()`
about which files exist. grep matches *content*, where there is no key and no
identity question — "find TODO however it is spelled" is a legitimate thing to
want, and answering it cannot make a file appear or disappear.

Folding is **simple and per code point**: a code point whose lowercase or
uppercase form is more than one code point is left alone. So `É` matches `é`, and
`ß` does **not** match `SS`. Full Unicode case folding is length-changing, and a
length-changing fold would make the byte offsets this grep reports wrong. Being
narrower is a documented limitation; being wrong about a position is a bug.

Negation stays coherent under folding — `[^a]` does not match `A` — because the
fold is applied to the class membership test and the complement is taken after.

### DECISION 3 — A result cap of 1000 lines, and the result type makes truncation unmissable

`MAX_MATCHES = 1000` matching lines per call. A **design cap**, not a
measurement. feat-011 has *no* cap and this has one, and the reason is that a
glob's output is bounded by the number of files while a grep's is bounded by the
number of *lines*.

**Silent truncation is the trap, so the return value is a record and never a bare
array.** A caller cannot hold a capped result without holding the fact that it
was capped:

```ts
{ pattern, matches, complete, skipped, stoppedBy,
  candidates, filesSearched, filesMatched, bytesRead }
```

- `complete` is one boolean and it is exactly `skipped.length === 0 &&
  stoppedBy.length === 0`. A test asserts that identity over five different calls
  that exercise different paths through the function.
- `stoppedBy` names the cap, the limit, **which file the search was inside when
  it stopped** (`atPath`, or `null` if it stopped cleanly between files), and how
  many candidate files were never opened at all.
- `skipped` names **every** file that was not searched, individually, with a
  reason. Nothing is elided or summarised.
- A cap reached exactly at the end of the last file is **not** a truncation:
  everything was searched and everything was reported, so `complete` stays true.

Three further caps, all reported the same way and all design caps:
`MAX_FILE_BYTES` (8 MiB, per file — a DO has a fixed memory limit),
`MAX_TOTAL_BYTES` (64 MiB, per call — see decision 4), and `MAX_LINE_CHARS`
(512 code points of a matching line come back). The byte caps are written as
multiples of feat-010's *measured* spillover threshold rather than as invented
byte counts, so the provenance chain stays visible.

Every one of these is a **ceiling the caller may lower and cannot raise**. The
options are handed to a model at feat-013, and `maxTotalBytes: 1e12` from a model
is not a request anyone meant to grant. Tested: `limit: 1_000_000` yields
`MAX_MATCHES` matches, and `maxFileBytes: Number.MAX_SAFE_INTEGER` still skips a
file over `MAX_FILE_BYTES`.

`MAX_LINE_CHARS` is the one truncation that is *not* an incomplete search — a
minified bundle is one line of a million characters, and returning it whole would
wreck a result far worse than the match cap does. When it bites, the window is
centred a quarter of the budget ahead of the match, and both `textStart` (where
the window begins, in code points) and `textTruncated` come back with it, so the
caller can still place what it is looking at.

### DECISION 4 — R2-backed files ARE searched, and grep still never branches on `storage`

**Yes. By default, spilled files are read and searched, and the acceptance test
finds a match inside one at an exact byte offset.**

The reasoning, since this is the substantive one. The alternative — skip anything
over the threshold — makes grep cheap and makes it a liar by default. The failure
mode it produces is precisely the one feat-013 cannot tolerate: an agent greps a
tree, gets zero hits from the file that actually contains the answer because that
file happened to be 1.2 MiB, and concludes the string is not there. Correct by
default and expensive on request is recoverable; cheap by default and wrong is
not.

The cost is real and is not waved away — one R2 `GET` per spilled file, per call.
It is bounded three ways, all of which report themselves: `MAX_FILE_BYTES` per
file, `MAX_TOTAL_BYTES` per call, and sequential reads in path order (a parallel
fetch of a spilled tree would hold every file's bytes in the DO's heap at once,
and path order makes "which files did the budget exclude" deterministic rather
than a race).

**The part worth keeping.** The session handoff's standing instruction was *do
not branch on `storage`* — feat-010 routes inline-vs-R2 inside `FileStore` and
feat-011 held that line. A cost decision about R2 looks like it must break it.
It does not, and the resolution is exact rather than a dodge: **grep's controls
are expressed in bytes, never in `storage`.** feat-010's routing rule *is* a size
rule (`size <= SPILLOVER_THRESHOLD` → inline), so bounding bytes bounds R2
fetches precisely, and

```
maxFileBytes: SPILLOVER_THRESHOLD   // == "inline files only"
```

is the spelling for "do not touch R2", said in the one unit the filesystem
already has. `grep.ts` never reads `stat.storage`, and a `GrepMatch` carries no
trace of where the bytes lived.

That the fetch really happens — and really does not — is settled by **counting
the bucket's `get` calls**, not by trusting the match list. A grep that found
nothing and a grep that never looked are indistinguishable from matches alone,
and telling them apart is the whole feature:

```
searched:              r2.gets == ["tenant/…/<sha256>"]   (1 fetch, 1 spilled file)
maxFileBytes declined: r2.gets == []                       (no fetch, no bill)
                       skipped == [{path:"/data/spilled.log",
                                    size:1049658, reason:"file-too-large"}]
                       complete == false
```

A **dangling R2 pointer** — a row whose object is missing — is reported as a
`skipped` entry with reason `unreadable` and the underlying message, not thrown
and not silently empty. One broken file must not fail a whole search, and must
not vanish from it either.

### What a match returns, and what happens to binary content

**A match is a line**, and at most one match is reported per line — the
leftmost-longest one. That is `grep`'s own behaviour and it is what makes the
result cap mean something stable: `.` on a 200-character line would otherwise be
200 "matches".

**Two coordinate systems, on purpose.** `line`/`column` are for a model to read
and quote; `lineByteOffset`/`matchByteOffset` are for a *tool* to act on, because
feat-013's editor needs a byte and not a rendering.

| field | |
|---|---|
| `line` | 1-based |
| `column`, `matchLength` | 1-based / length, in **code points** — feat-011's `?` decision, applied here |
| `lineByteOffset` | absolute byte offset of the line's first byte. **Always exact** |
| `matchByteOffset`, `matchByteLength` | absolute, exact, **or `null`** — see below |
| `text`, `textStart`, `textTruncated` | the line, or a window of it |
| `lossy` | the line contained invalid UTF-8 |

**No context lines.** A deliberate omission: context multiplies the payload, and
it makes the result cap ambiguous (do context lines count against it?). The
caller has `read_file` and now has an exact byte offset to use with it.

**Lines are split on LF only, and one trailing CR is stripped** before matching.
Stripping is what makes `$` mean end-of-line in a CRLF file rather than "before a
CR I cannot see". A final line needs no terminator, and a trailing LF does not
invent an empty last line.

**Binary content exists in this filesystem and is not searched.** feat-004's own
payload cycles all 256 byte values on purpose. The rule is `grep`'s: **a file
containing a NUL byte is binary**, and it is skipped with reason `binary` — never
silently returned as "no matches". It is a *heuristic* and is labelled one: a
UTF-16 text file is full of NULs and reads as binary; a JPEG with no NUL reads as
text and is searched as mojibake. Both outcomes are visible to the caller, the
first as a skip and the second as matches on lines flagged `lossy`. Reading the
file was still the cost of finding out, and `bytesRead` counts it.

**Invalid UTF-8 without a NUL is searched**, decoded with U+FFFD. On such a line
`matchByteOffset` and `matchByteLength` are **`null`, not approximate** — a
replacement character's byte length has nothing to do with the bytes it replaced,
so any number there would be a guess dressed as a position. `lineByteOffset`
stays exact, because LF cannot occur inside a multi-byte sequence.

**A UTF-8 BOM is content.** The decoders run with `ignoreBOM: true`, which
despite its name means "do not strip it". Stripping would delete three bytes from
the front of the first line while that line's offsets are computed from the
decoded text — every offset on it would be three bytes wrong.

### Acceptance — T2.4: unit tests, including a match inside an R2-spilled file

```
$ bun test test/grep.test.ts
bun test v1.2.15 (df017990)

test/grep.test.ts:
(pass) the matcher — supported syntax > literals, and the match span is where it is [0.61ms]
(pass) the matcher — supported syntax > . is any code point [0.10ms]
(pass) the matcher — supported syntax > character classes, ranges, negation [0.20ms]
(pass) the matcher — supported syntax > quantifiers, including counted repetition [0.25ms]
(pass) the matcher — supported syntax > alternation and grouping, with (?:…) as a synonym [0.12ms]
(pass) the matcher — supported syntax > anchors are line anchors, because matching is per line [0.03ms]
(pass) the matcher — supported syntax > \b and \B are word boundaries [0.19ms]
(pass) the matcher — supported syntax > \d \w \s and their complements
(pass) the matcher — supported syntax > a backslash before punctuation makes it literal [0.05ms]
(pass) the matcher — supported syntax > leftmost-LONGEST, not leftmost-first — the price of not backtracking
(pass) the matcher — supported syntax > the alphabet is code points, as feat-011's `?` is [0.06ms]
(pass) the matcher — supported syntax > case folding is opt-in, and is per code point [0.13ms]
(pass) the matcher — supported syntax > fixed mode is the same engine with every character a literal [0.11ms]
(pass) the matcher — what it refuses, and that it says so by name > backreferences — the construct the linear-time guarantee is bought with [0.13ms]
(pass) the matcher — what it refuses, and that it says so by name > lookaround and named groups
(pass) the matcher — what it refuses, and that it says so by name > lazy quantifiers — meaningless under leftmost-longest, so not accepted [0.04ms]
(pass) the matcher — what it refuses, and that it says so by name > unsupported escapes are named rather than silently dropped
(pass) the matcher — what it refuses, and that it says so by name > malformed patterns [0.06ms]
(pass) the matcher — what it refuses, and that it says so by name > an empty pattern is refused, exactly as an empty glob pattern is [0.02ms]
(pass) the matcher — what it refuses, and that it says so by name > the caps refuse to compute the blow-up rather than computing it [0.73ms]
(pass) the matcher — what it refuses, and that it says so by name > a brace that is not a bound is an ordinary character, not an error [0.04ms]
(pass) linear time by construction — these tests finish, or the claim is false > (a+)+$ against a non-matching string: exponential in a backtracker [0.21ms]
(pass) linear time by construction — these tests finish, or the claim is false > (a|a)* and (a*)* — the other two standard blow-ups
(pass) linear time by construction — these tests finish, or the claim is false > nested counted repetition, up to the program cap, still runs in one pass [18.28ms]
(pass) differential — 20 000 generated (pattern, subject) pairs vs RegExp > agree on whether there is a match, and on where it starts [119.05ms]
(pass) grep over the file table > finds a match, and reports it in both coordinate systems [1.09ms]
(pass) grep over the file table > column counts code points; the byte offset counts bytes [0.24ms]
(pass) grep over the file table > results are ordered by path then line, over whole rows of the table [0.19ms]
(pass) grep over the file table > a non-matching pattern returns nothing, completely [0.13ms]
(pass) grep over the file table > scoping is feat-011's glob, not a second path syntax [0.43ms]
(pass) grep over the file table > directories are not searched — they are rows, but they have no content [0.20ms]
(pass) grep over the file table > one match per line, leftmost — a line is reported once [0.14ms]
(pass) grep over the file table > case sensitivity is the default and the opt-out is per call [0.22ms]
(pass) grep over the file table > fixed mode searches for the characters, not for a pattern [0.22ms]
(pass) grep over the file table > line splitting: LF only, a trailing CR is stripped, no phantom last line [0.42ms]
(pass) grep over the file table > a pattern that matches the empty string matches every line, and says so [0.14ms]
(pass) grep over the file table > a very long line comes back as a window, positioned near the match [1.13ms]
(pass) grep over the file table > bad option values are refused rather than coerced [0.20ms]
(pass) R2-backed files ARE searched — feat-012's fourth decision > the file really is an R2 pointer — read out of the row, not asserted [0.14ms]
(pass) R2-backed files ARE searched — feat-012's fourth decision > a match is found INSIDE the spilled file, at an exact byte offset [43.15ms]
(pass) R2-backed files ARE searched — feat-012's fourth decision > the R2 GET happened — the cost of that decision, counted [40.90ms]
(pass) R2-backed files ARE searched — feat-012's fourth decision > grep's match record carries no trace of where the bytes lived [41.10ms]
(pass) R2-backed files ARE searched — feat-012's fourth decision > the caller can decline the cost — and is TOLD which files it declined [0.49ms]
(pass) R2-backed files ARE searched — feat-012's fourth decision > the byte budget bounds a whole call, and names every file it excluded [43.12ms]
(pass) R2-backed files ARE searched — feat-012's fourth decision > a dangling R2 pointer is reported, not thrown and not silently empty [0.34ms]
(pass) R2-backed files ARE searched — feat-012's fourth decision > the per-file ceiling cannot be raised by the caller, only lowered [7.76ms]
(pass) binary and non-UTF-8 content, which this filesystem really holds > a file containing NUL is skipped as binary — and the caller is told [0.49ms]
(pass) binary and non-UTF-8 content, which this filesystem really holds > invalid UTF-8 without a NUL is searched, and every offset stays honest [0.29ms]
(pass) binary and non-UTF-8 content, which this filesystem really holds > a UTF-8 BOM is content, so it does not shift the offsets behind it [0.19ms]
(pass) a capped result is never mistakable for a complete one > the match cap stops the search, and every part of that is reported [0.13ms]
(pass) a capped result is never mistakable for a complete one > stopping between files is reported too, with no file named [0.12ms]
(pass) a capped result is never mistakable for a complete one > a cap that is reached exactly at the end is not a truncation [0.11ms]
(pass) a capped result is never mistakable for a complete one > the match cap is a ceiling the caller can lower but not raise [0.72ms]
(pass) a capped result is never mistakable for a complete one > `complete` is exactly `no skips and no caps`, on every path through [0.39ms]

 54 pass
 0 fail
 216 expect() calls
Ran 54 tests across 1 files. [369.00ms]
```

**The acceptance criterion, by hand.** The task's check is *"a match inside an
R2-spilled file, or an explicit documented reason large files are skipped"*. This
delivers the first, and delivers the second as an option with a test proving the
caller is told.

`/data/spilled.log` is 1 049 658 bytes — 16 385 lines of 64 bytes (1 048 640,
already past the 1 MiB threshold) plus a needle line and a tail. That it really
spilled is read **out of the row**, following feat-010's rule that the check must
inspect rather than assert:

```
storage == "r2"   content == null   r2_key is a string   size > SPILLOVER_THRESHOLD
```

and the match inside it is asserted whole, not merely as "found something":

```
{ path: "/data/spilled.log", line: 16386, column: 1, matchLength: 12,
  lineByteOffset: 1048640, matchByteOffset: 1048640, matchByteLength: 12,
  text: "needle-in-r2 here", textStart: 0, textTruncated: false, lossy: false }
complete: true
```

A byte offset of 1 048 640 is past the spillover threshold by construction — that
number cannot come from an inline row.

**The differential test.** 20 000 generated (pattern, subject) pairs from a fixed
LCG, compared against the platform's `RegExp` as an oracle: identical on *whether*
a match exists and on *where it starts*, and our end never shorter than
`RegExp`'s. Zero mismatches. Two wider ad-hoc runs of the same generator (not
committed, run this session) covered **180 000** pairs over the base alphabet and
a further **72 840** with `\d \w \s \b` and mixed subjects, also with zero
mismatches. Hand-picked examples only check the cases their author thought of;
this is what makes "hand-written" defensible rather than merely brave.

Whole suite after the feature: `bun run typecheck` clean, `bun test` **176 pass /
0 fail / 655 expect() calls** across 9 files, up from 122 / 0 / 439 across 8.

**Cost:** zero model tokens. Nothing in feat-012 reaches the provider.

**What this does NOT establish.**

- **No measurement of any kind.** Nothing here is timed as a benchmark. The
  per-test milliseconds above are Bun's own test output on this laptop, not a
  performance claim; `(a+)+$` against 200 `a`s finishing inside a 0.21 ms test is
  evidence that the exponential blow-up is absent, not a throughput number.
- **Never run inside a Durable Object.** Same caveat feat-011 carries: this is
  pure TypeScript over bytes and strings and touches no binding except through
  `FileStore`, but "passes under Bun" is not "ran on workerd". The first deployed
  exercise will be feat-013's.
- **The R2 cost is bounded, not measured.** No latency and no dollar figure for a
  `GET` on a spilled file — `MAX_TOTAL_BYTES` is a design cap chosen to be a
  bound, not a number that came from a bill. What a grep over a large spilled
  tree actually costs is unmeasured, and feat-017 should record it before any
  eval sweep leans on search.
- **No performance work.** `grep()` reads whole files into memory and walks every
  candidate row; there is no index, no prefilter (not even a cheap literal
  substring pre-scan before the NFA), and no streaming. The bound is O(program ×
  bytes) by construction, which is an argument from the code.
- **The model has never seen this syntax.** Whether the documented subset is the
  subset a model actually writes — whether it reaches for lookahead, or expects
  `\d` to be Unicode — is feat-013's question. If it turns out models write
  patterns this refuses, that is an argument for changing the contract, made
  there and recorded here.

---

## 2026-07-31 — File tool surface: eight tools, seven of them files, and the count read out of the running Worker (feat-013, T2.5)

**Why this entry exists.** T2.5 asks for two things: expose the file tools to the
model, and *"count them honestly and record the count"*. The count is a resume
number (`docs/RESUME-CLAIMS.md`, bullet 2 — "eight ... tools"), and a number
maintained by hand in a document is exactly the kind that drifts away from the
code. So the count below is not written down: it is **read out of the deployed
Durable Object**, through a route that describes the array it would hand the
model.

This is also the first feature in which the filesystem, the glob and the grep are
touched by a model at all, and the first time any of them runs on real
infrastructure. feat-011 and feat-012 both closed with the same caveat — *"passes
under Bun is not ran on workerd"*. That caveat is now discharged.

### THE COUNT — 8 total, 7 file tools, 1 diagnostic

`GET /thread/:id/tools` on the deployed Worker, version
`9aae53e6-210c-4659-b01a-2e41d880b895`:

```
tools   8 total = 7 file + 1 other (echo)
  read_file    params=['path', 'offset', 'limit']                                    required=['path']
  write_file   params=['path', 'content']                                            required=['path', 'content']
  edit_file    params=['path', 'oldText', 'newText', 'replaceAll']                   required=['path', 'oldText', 'newText']
  list_dir     params=['path', 'limit']                                              required=[]
  glob         params=['pattern', 'from', 'kind', 'limit']                           required=['pattern']
  grep         params=['pattern', 'include', 'from', 'fixed', 'caseInsensitive', 'limit']  required=['pattern']
  delete_path  params=['path', 'recursive']                                          required=['path']
  echo         params=['text']                                                       required=['text']
```

**Three numbers, and which one is which**, because a single number here would be
a small lie whichever one it was:

- **7** — the file surface. This is what the eval suite's arm A will measure.
- **8** — what the model actually sees today. `echo` is feat-005's diagnostic: it
  increments a counter in the DO's SQLite and returns a number the model cannot
  guess, which is how feat-005 and feat-006 proved a tool call really executed
  inside the Durable Object. `/history` still reports `echoCalls`. Deleting it to
  make the file count come out at eight would have broken earlier evidence in
  order to round a number, which is the precise failure this project is written
  against.
- **9** is what it becomes when feat-014 adds `run_js`; **8 file-and-execution
  tools** with `echo` excluded is the shape the resume bullet's phrasing was
  reaching for. Nothing is claimed for it until feat-014 exists.

The route is not a summary written alongside the code — `describeTools()` takes
the constructed array, and `AgentThread.tools()` calls it on the same
`buildTools()` the turn calls. `test/tools.test.ts` asserts the seven names
against `FILE_TOOL_NAMES` so the two cannot drift silently.

### The decisions this layer makes, and why they are not in `src/fs/`

`src/fs/` was already a complete filesystem. Everything in `src/tools/files.ts`
is a decision that only exists once the caller is a model.

**1. The caps that feat-011 deliberately refused.** glob has no result cap,
because "a truncated glob is not a smaller answer, it is a wrong one" — and its
own note said a cap "belongs at the tool layer where the truncation can be
*reported*". This is that layer. `MAX_GLOB_RESULTS = 1000`,
`MAX_LIST_ENTRIES = 1000`, `MAX_READ_LINES = 2000`, `MAX_READ_CHARS = 65 536`,
and a **default** grep limit of 100 under feat-012's ceiling of 1 000. Every one
is a design cap — nothing was benchmarked — and every one is safe only because
reaching it sets `complete: false` and names itself.

**2. Refusals a library would not make.** `FileStore.remove` is unconditionally
recursive, which is right for a function and wrong for a sentence: `delete_path`
counts the subtree first and refuses with the number unless `recursive: true`.
`edit_file` refuses an ambiguous match and names the lines. `read_file` and
`edit_file` refuse a binary file (feat-012's rule — a NUL byte — for feat-012's
reasons), and `edit_file` additionally refuses a file that is *not valid UTF-8*,
because writing the decoded string back would replace undecodable bytes with
U+FFFD: an edit to a line nobody asked about.

**3. `complete` is on every result, and it is shouted.** When it is false the
text the model reads starts with `INCOMPLETE RESULT:` and a sentence naming the
reason, before the JSON. The structured field is what a program branches on; the
sentence is for the reader that is a language model. See the deployed probe
below — it works.

**4. The grep wrapper forwards the whole record.** `skipped` and `stoppedBy` come
through unchanged, in full. What it *does* drop, at this layer and only here, is
the five per-match numeric fields (`lineByteOffset`, `matchByteOffset`,
`matchByteLength`, `matchLength`, `textStart`): nothing on this surface takes a
byte offset — `edit_file` addresses text by content — so they would be five
fields of context per match that no tool in the set can consume. `grep.ts` still
computes them, and feat-014's `run_js` will call that API directly.

**5. Line numbers are one vocabulary.** `read_file`'s `offset` is documented as
taking the line number `grep` reports, and `splitLines()` exists to agree with
`grep.ts` exactly: LF only, a trailing LF does not invent an empty last line, an
empty file has no lines. A test greps a 600-line file, feeds the reported line
straight back into `read_file` as `offset`, and asserts the line comes back.

**6. Parameters are camelCase, tool names are snake_case.** `oldText`,
`caseInsensitive`, `replaceAll` — so the grep tool's arguments pass straight
through to `GrepOptions` with no translation table to drift. Whether a model
fumbles that spelling is a feat-017/019 question; four deployed turns on glm-4.7
did not.

### MEASURED: the model batches tool calls, and the batch was a race

The first deployed exercise of the surface asked for seven operations in order.
**glm-4.7 emitted all seven in one assistant message** — write, list, read, edit,
glob, delete, list — and pi's agent loop runs a batch under `Promise.all` unless
a tool in it declares `executionMode: "sequential"`. So the first run executed
seven concurrent operations against one `FileStore`. The events, in arrival
order, on version `09ffc7fe-cd92-4775-9321-00bca4367bfa`:

```
seq  7-13  tool_call   write_file, list_dir, read_file, edit_file, glob, delete_path, list_dir   (one message)
seq 14     tool_result list_dir     {"entries":[{"name":"a.txt","size":13}],...}
seq 15     tool_result glob         {"paths":["/work/a.txt"],...}
seq 16     tool_result list_dir     {"entries":[],"total":0,...}
seq 17     tool_result write_file   {"path":"/work/a.txt","bytes":13,"created":true,...}
seq 18     tool_result delete_path  {"removed":1,...}
seq 19     tool_result read_file    {"content":"one\ntwo\nthree",...}
seq 20     tool_result edit_file    {"replacements":1,"lines":[2],...}
```

Results came back in an order unrelated to the order requested. The end state
happened to be sane and that was luck: `FileStore.write` awaits an R2 put and
then a transaction, so two writes to one path can interleave between those
awaits, and a delete can land between a read's `stat` and its `read`.

**Fix: all seven tools declare `executionMode: "sequential"`.** One such tool in
a batch makes the whole batch sequential, which is what makes the model's own
ordering mean anything. The identical prompt on version
`9aae53e6-210c-4659-b01a-2e41d880b895`:

```
seq  6 tool_call write_file   → seq  7 tool_result {"bytes":13,"lines":3,"created":true}
seq  8 tool_call list_dir     → seq  9 tool_result {"entries":[{"name":"a.txt","size":13}],"total":1}
seq 10 tool_call read_file    → seq 11 tool_result {"content":"one\ntwo\nthree","complete":true}
seq 12 tool_call edit_file    → seq 13 tool_result {"replacements":1,"lines":[2]}
seq 14 tool_call glob         → seq 15 tool_result {"paths":["/work/a.txt"],"complete":true}
seq 16 tool_call delete_path  → seq 17 tool_result {"removed":1}
seq 18 tool_call list_dir     → seq 19 tool_result {"entries":[],"total":0}
```

Each call is followed by its own result, in the order the model wrote them, and
the read at step 3 correctly sees the pre-edit content. This is a *measurement*,
not a precaution: the race was observed before it was fixed.

### MEASURED: a real model acts on `complete: false`

The whole feature is built on the claim that a partial answer must be
unmistakable. One deployed turn tests whether that survives contact with a model
rather than with a unit test. The model wrote a 30-line file, then called grep
with `limit: 5`, and was asked whether it could know how many lines contain the
word:

```
tool_result grep {"matches":[5 lines],"complete":false,"skipped":[],
  "stoppedBy":[{"kind":"match-limit","limit":5,"atPath":"/data/log.txt",
                "filesUnsearched":0}],"candidates":1,"filesSearched":0,
  "filesMatched":1,"bytesRead":479}

done "No, because the grep result shows complete: false and stoppedBy
      indicates it stopped at the 5-match limit."
```

Note `filesSearched: 0` alongside `filesMatched: 1` — feat-012's deliberate
accounting: a file the cap cut short was not searched *to its end*, so it is not
counted as searched, and `stoppedBy[].atPath` names it. One turn on one model is
an anecdote, not a rate; feat-018's suite is where a rate would come from.

### Acceptance — T2.5: "create three files, then find which one mentions X"

`bun scripts/tool-check.ts <deployed host>`. The model is told to write three
files and to put the token in exactly one **without saying which**, then to find
it with grep. **Ground truth is not the model's answer** — it is read out of the
`write_file` arguments the Durable Object actually executed and persisted, so the
check compares grep's result against what was really written rather than against
what the model says it wrote.

Four runs, all on fresh threads, 10/10 checks each. The last is on the shipped
version `9aae53e6-210c-4659-b01a-2e41d880b895`:

```
+  6459ms  tool_call    write_file {"path":"/notes/tides.md",...}
+  6459ms  tool_result  write_file {"path":"/notes/tides.md","bytes":228,"lines":1,"storage":"inline","created":true,"previousBytes":null}
+  6459ms  tool_call    write_file {"path":"/notes/basalt.md",...}
+  6459ms  tool_result  write_file {"path":"/notes/basalt.md","bytes":230,"storage":"inline","created":true}
+  6459ms  tool_call    write_file {"path":"/notes/lichen.md",...}
+  6459ms  tool_result  write_file {"path":"/notes/lichen.md","bytes":354,"storage":"inline","created":true}
+  8143ms  tool_call    grep {"pattern":"quartzite","from":"/notes"}
+  8143ms  tool_result  grep {"matches":[{"path":"/notes/lichen.md","line":1,"column":318,...}],"complete":true,"candidates":3,"filesSearched":3}
+  9798ms  done         {"text":"/notes/lichen.md",...}

ok    three write_file calls  3
ok    exactly one file was written containing "quartzite"  1 → /notes/lichen.md
ok    grep was called  1 time(s)
ok    the search reported itself complete  {"complete":true,"skipped":0,"stoppedBy":0}
ok    grep found the file the token was actually written into  grep: ["/notes/lichen.md"]  truth: /notes/lichen.md
ok    the final answer names that path  "/notes/lichen.md"
ok    no tool call errored  0 errors
ok    the file table holds exactly three files  ["/notes/basalt.md","/notes/lichen.md","/notes/tides.md"]
ok    the file grep named is a row in the table
ok    every tool call the socket showed is also in SQLite  socket 4, stored 4

tokens  in 611  out 252  cacheRead 6400  cacheWrite 0
events  20 rows, 21 frames
10/10 checks passed
```

Three independent paths agree, the same method feat-007, feat-008 and feat-010
used: the live socket frames, the same events re-read from SQLite through
`/events?since=0`, and the file table through `/files`, a route that only
SELECTs.

**Turn latency, four runs:** 21 875 ms (cold), 10 607 ms, 10 632 ms, 9 606 ms.
Not a benchmark — one thread each, no repetition, and the provider dominates. It
is recorded because T4.3 owes an end-to-end turn latency and this is the first
honest sighting of one. A fifth run (the seven-tool exercise) took **103 s**,
almost all of it a stall between the last tool result at 5.1 s and the summary
message; the provider, not the DO. Any latency claim needs T4.3's repetition,
not these numbers.

**Cost, four acceptance runs + two exercises:** roughly 5 500 input, 1 400 output
and 33 600 cache-read tokens across six turns on `glm-4.7` — under 10 000
non-cached tokens for the whole feature.

### Unit tests — 54, and what they are for

```
$ bun test test/tools.test.ts
 54 pass
 0 fail
 356 expect() calls
Ran 54 tests across 1 files. [70.00ms]
```

They test the adapter, not the filesystem: glob and grep already have 104 tests
between them. Five of the 54 are about the *surface* rather than any one tool —
the seven names, the two counts, that every tool and every parameter carries a
description, that all seven declare sequential execution, and that **no schema
anywhere contains a parameter named for a tenant, a bucket, a key or a storage
location**. That last one is the structural half of the isolation claim at this
layer, and it is a test rather than a sentence because feat-015 has to hold the
same line for the sandbox.

Whole suite after the feature: `bun run typecheck` clean, `bun test` **230 pass /
0 fail / 1 012 expect()** across 10 files, up from 176 / 0 / 655 across 9.

### What feat-013 does NOT establish

- **The caps are design caps, not measurements.** 2 000 lines, 65 536 characters,
  1 000 paths, 1 000 entries, 100 default matches. Nothing was benchmarked to
  pick any of them, and no measurement in this repo says a 2 000-line read is the
  right size for a context window. They are bounds chosen to be reported.
- **Four deployed turns is not a pass rate.** Every acceptance run passed and the
  model drove all seven tools without a single tool error — on one model
  (`glm-4.7`), on tasks written by the person who wrote the tools. That is a
  smoke test. Whether this surface *outperforms* an open-ended one, and whether
  the gap widens on smaller models, is T4.3 and is not answered here.
- **The descriptions have not been iterated.** Each tool's description is a first
  draft. If feat-018 shows a model reaching for glob syntax this refuses, or
  writing `case_insensitive`, that is an argument for changing the contract on
  purpose — recorded here, not patched quietly.
- **No concurrency claim beyond ordering.** `executionMode: "sequential"` orders
  the tool calls *within one turn*. Two turns on one thread cannot overlap
  (`turnInFlight`), but nothing here makes `FileStore` itself concurrency-safe,
  and feat-014's isolates will be able to call into it.
- **`done.text` is the last assistant message, not the turn.** A tool-using turn
  has at least two assistant messages, and `done.text` carries only the last
  one's text. So a client accumulating text deltas across the whole turn matches
  it **only when no earlier assistant message emitted text** — measured here as
  355 chars of deltas against 323 of `done.text`, the difference being exactly
  the 32-character preamble "I'll execute each step in order:" that preceded the
  tool calls. **feat-007's turn also contained a tool call** (`message rows: [(1,
  'user'), (2, 'assistant'), (3, 'toolResult'), (4, 'assistant')]`) and *was*
  byte-identical at 815 chars, because that first assistant message emitted no
  text at all — only the tool call. So the trigger is a preamble, not a tool
  call, and feat-007's and feat-008's results stand exactly as recorded. Whoever
  records the feat-021 demo should know the two fields can disagree, and by
  how much.

---

## 2026-07-31 — feat-014: `run_js` through the Worker Loader

Code mode. `src/isolate.ts` proved the binding works with a string this
repository wrote; this feature makes the string come from a language model. Two
new files carry it — `src/code-mode.ts` (the isolate harness and the Durable
Object side of the call) and `src/tools/run-js.ts` (the tool) — plus
`POST /thread/:id/run`, which drives the sandbox with no model in the loop.

**Everything below was measured on the deployed Worker.** Not out of caution:
`docs/DECISIONS.md` already records local `wrangler dev` reporting a 15 483 B
median SSE block where the deployed Worker read 201 B, two orders of magnitude
apart, and feat-003 took its `callsInThisIsolate: 1` / `envKeys: []` evidence
deployed for the same reason. Shipped version
`026b4729-8679-42f9-992e-64953dbf263f`.

### The tool count, re-read rather than written down

`GET /thread/:id/tools` on the running Durable Object, which is the same array
`runTurn` hands the model, described rather than executed:

```
before (version 9aae53e6-210c-4659-b01a-2e41d880b895)
  total 8 = 7 file + 1 other (echo)

after  (version 026b4729-8679-42f9-992e-64953dbf263f)
  tools   9 total = 7 file + 2 other (run_js, echo)
          read_file, write_file, edit_file, list_dir, glob, grep, delete_path, run_js, echo
```

**Nine.** feat-013's instruction was to re-read the count out of the route rather
than maintain it in prose, and the two readings above are pastes of that route
before and after this feature.

### DECIDED: `run_js` declares `executionMode: "sequential"` — and it costs something

feat-013 measured that glm-4.7 emits a whole plan as one batch of tool calls and
that pi runs a batch under `Promise.all` unless a tool in it declares itself
sequential. All seven file tools declare it, and **one such tool makes the whole
batch sequential**, so this flag only decides what happens in a batch of nothing
but `run_js` calls.

In feat-014 that batch would be safe to run concurrently: each call is its own
isolate, they share no state, and the sandbox has no filesystem. So sequential is
giving up real concurrency. Taken anyway, for three reasons:

1. **feat-015 makes it mandatory.** `ctx.fs` turns `run_js` into a mutator of the
   same `FileStore` the file tools race over. A flag that has to flip from unsafe
   to safe later is a flag that gets forgotten — and the failure it would cause
   is the one feat-013 already observed once (seven results returning in an order
   unrelated to the order requested).
2. **Ordering is what the transcript is for.** feat-017's harness reads the
   `events` table to decide what happened in a run. An interleaving nobody can
   untangle is a measurement nobody can trust.
3. **It should be a property of the surface, not of a batch's contents.** "Tool
   calls happen in the order the model wrote them" is either true of this agent
   or true only when the model happened to include a file tool.

**The cost, stated:** several independent `run_js` calls in one assistant message
run one after another and their isolate time adds. Nothing here has measured a
model doing that — in the acceptance runs glm-4.7 emitted exactly one `run_js`
call per turn.

**The honest edge, found while asserting it:** `echo` declares no execution mode
at all. feat-013's write-up said "all seven declare sequential", which was true
of the seven and was never a claim about the whole surface. It is harmless — one
atomic UPSERT, and any batch containing a file tool or `run_js` is already
sequential because of them — but `test/tools.test.ts` now asserts the true shape
(8 of 9 declare it, `echo` is the exception) rather than a rounder sentence.

### ⚠️ CORRECTION: it runs JavaScript, not TypeScript

`docs/PLAN.md`, `docs/ARCHITECTURE.md` and this feature's own description all say
"model-generated TypeScript". **That was aspirational and it is wrong.** The
Worker Loader's module types are `js`, `cjs`, `text`, `data`, `json`, `py` and
`wasm` (`@cloudflare/workers-types/experimental`, `WorkerLoaderModule`) — there
is no `ts`. Measured deployed rather than inferred from the type:

```
POST /thread/:id/run  {"code":"export default (input: string): number => input.length;"}
{"ok":false,"resultType":"undefined","logs":[],
 "error":{"name":"SyntaxError","message":"Unexpected token ':'", ...},
 "failedAt":"load","elapsedMs":2,"callsInThisIsolate":0,"envKeys":[]}
```

**No type-stripping step was added.** Writing a TypeScript compiler into the
sandbox path to make a sentence in a plan document true would be the wrong trade,
and AGENTS.md's rule against silently substituting an approach cuts both ways —
the approach here is unchanged, so the *documentation* moves. The tool's schema
now tells the model plainly: *"Standard JavaScript only — no TypeScript type
annotations, no imports, no require."* The feature keeps the name `run_js`, which
was always the accurate one. `docs/ARCHITECTURE.md` is corrected.

### MEASURED, deployed: what the sandbox actually does

`bun scripts/sandbox-probe.ts <host>` — 21 probes, one billable Dynamic Worker
each, **zero model tokens**. This is the half of `run_js` that no unit test can
reach: there is no Worker Loader under `bun test`, so a fake would only prove
things about the fake. Raw output, trimmed to the fields that carry the finding:

```
a value comes back
  {"ok":true,"result":6529.63,"resultType":"number","elapsedMs":63,"callsInThisIsolate":1,"envKeys":[]}

async is awaited
  {"ok":true,"result":"awaited","resultType":"string","elapsedMs":6,...}

input arrives as the argument                      (input: 33 chars of CSV)
  {"ok":true,"result":{"chars":33,"first":"sensor-001,7"},...}

console.log crosses the boundary
  {"ok":true,"result":"done","logs":[
     {"level":"log","text":"at module scope"},
     {"level":"log","text":"one 2 {\"three\":true} [4]"},
     {"level":"warn","text":"careful"},
     {"level":"error","text":"bad"}],...}

a thrown error is reported with its stack
  {"ok":false,"error":{"name":"TypeError","message":"rows.reduce is not a function",
    "stack":"TypeError: rows.reduce is not a function\n    at default (user.js:3:15)\n    at Object.fetch (main.js:67:22)"},
   "failedAt":"run",...}

logs survive the throw that follows them
  {"ok":false,"logs":[{"level":"log","text":"parsed 3 rows"}],
   "error":{"name":"Error","message":"deliberate","stack":"...at default (user.js:3:9)..."},"failedAt":"run",...}

source that does not parse
  {"ok":false,"error":{"name":"SyntaxError","message":"Unexpected end of input"},
   "failedAt":"load","callsInThisIsolate":0,...}

no default export
  {"ok":false,"error":{"name":"TypeError","message":"your code must have a default export, and it must be a function"},"failedAt":"run",...}

a default export that is not a function
  {"ok":false,"error":{"name":"TypeError","message":"the default export must be a function, not a number"},...}

the isolate's env
  {"ok":true,"result":{"globalKeys":[],"hasProcess":"undefined"},"envKeys":[],...}

outbound fetch
  {"ok":true,"result":{"reached":false,"error":"Error: This worker is not permitted to
    access the internet via global functions like fetch(). It must use capabilities
    (such as bindings in 'env') to talk to the outside world."},...}

state does not survive to the next call    -> result 1
…and the next call cannot see it           -> result 1     (a reused isolate would read 2)

real work: the acceptance task's arithmetic
  {"ok":true,"result":{"total":"136.48","above50":1,"max":"sensor-001"},
   "logs":[{"level":"log","text":"rows 3"}],"elapsedMs":5,...}
```

Four things these establish that were previously only designed:

- **`console.log` really crosses the isolate boundary**, including a call at the
  model's module scope, which is what the `import()` being dynamic buys.
- **A stack trace points at the model's own line.** `at default (user.js:3:15)` —
  line 3 of what the model wrote. This is the payoff for loading the model's
  source as its own module instead of concatenating it into the harness; a
  concatenated build would have offset every line by the harness's length.
- **`envKeys: []` and `callsInThisIsolate: 1` on all 21 probes**, and on every
  execution the acceptance runs made. feat-002 and feat-003 established these
  once each; carrying them in every result means the claim is re-taken by every
  call rather than by one measurement on one day.
- **The sandbox has no network.** `globalOutbound: null` produces workerd's own
  refusal, quoted above. This is not feat-015 — no capability stub exists yet —
  it is the honest default until one does.

**Timing, and what it is not.** First call on a cold thread 678 ms and 63 ms in
the two probe runs; warm calls 4–9 ms across all 21. **Not a resume number.**
n is small, one client location, and cold DO wake is not separated from isolate
creation. feat-019 owns isolate cold start and has to measure it properly.

### ⚠️ FOUND BY MEASURING: a returned `Map` was a wrong answer wearing a right one's clothes

The first probe run, against version `93768e6d-5a53-4004-9822-7f3fe10fda85`:

```
an unserializable return value        code: export default () => new Map([['a', 1]]);
  {"ok":true,"result":{},"resultType":"object","error":null,"failedAt":null,...}
```

`JSON.stringify(new Map([['a',1]]))` **does not throw** — it returns `"{}"`. So
the model would have been handed `ok: true` and an empty object, and told nothing.
That is the exact failure mode this project's file tools were built to prevent
(feat-012/feat-013: *"a partial answer must be impossible to mistake for a whole
one"*), reappearing in a new place, and it was invisible to code review — the
`try/catch` around the serialization looked correct and was.

**Fixed, and the fix is three branches because there are three distinct
failures.** A cycle or a `BigInt` throws; a function or a symbol makes
`JSON.stringify` return `undefined`; a `Map`, a `Set` or any object whose data is
not in its own enumerable properties serializes cleanly to `{}`. The last is
detected by `text === "{}"` **and** the value's prototype not being
`Object.prototype`. Re-measured on the shipped version:

```
a returned Map        {"ok":false,"resultType":"object","error":{"name":"NotSerializable",
  "message":"your function returned a Map, which JSON turns into an empty object, so its
   contents would be lost silently. Convert it first — Object.fromEntries(map) for a Map,
   [...set] for a Set."},"failedAt":"run",...}

a returned function   {"ok":false,"resultType":"function","error":{"name":"NotSerializable",
  "message":"your function returned a function, which cannot be sent back. ..."},...}

a returned BigInt     {"ok":false,"resultType":"bigint","error":{"name":"NotSerializable",
  "message":"...cannot be converted to JSON (Do not know how to serialize a BigInt)..."},...}

a cycle               {"ok":false,"error":{"name":"NotSerializable",
  "message":"...(Converting circular structure to JSON --> starting at object with
   constructor 'Object' --- property 'self' closes the circle)..."},...}
```

**The residual limit, recorded rather than left to be discovered.** The check is
top-level only. A `Map` nested inside a returned object still vanishes quietly,
measured on the shipped version:

```
export default () => ({ counts: new Map([['a', 1]]), n: 2 });
  {"ok":true,"result":{"counts":{},"n":2},"failedAt":null,...}
```

A deep walk of the returned value would catch it and was not built: it costs a
traversal on every successful run, and no measurement in this repository says a
model does this. If feat-018 shows one doing it, that is the argument for
changing the contract on purpose.

### DECIDED: a sandbox error is a returned result, not a thrown tool failure

pi's `AgentTool` contract says *"throw on failure instead of encoding errors in
`content`"*, and all seven file tools obey it. `run_js` does not, for errors
inside the model's own code, and the reason is mechanical rather than stylistic:
a throw is converted by the agent loop into an error result of its own making,
which carries the message and **discards `details`** — and `details` is where the
captured `console.log` output lives.

The `logs survive the throw that follows them` probe above is the whole argument:
a model that printed `parsed 3 rows` and then crashed needs both halves. So a
failed run returns normally with `ok: false`, the logs intact, and text that
starts with `SANDBOX ERROR:` — the same device as feat-013's `INCOMPLETE RESULT:`
and for the same reason, that the JSON body of a failed run looks structurally
identical to a successful one.

What still throws is tool *misuse*: an empty `code` argument. Nothing executed,
no isolate created, nothing to report from inside one — and a billable Dynamic
Worker not created.

### DECIDED: the sandbox has no filesystem in feat-014, and the model bridges it

`ctx.fs`, `ctx.http` and `ctx.log` are feat-015's capability stubs and were **not**
built here. So in this feature `run_js` is data-in / result-out: the model calls
`read_file`, passes the text through the `input` parameter, and reads the return
value. `input` is a plain string rather than arbitrary JSON — one unambiguous
JSON Schema type, and it removes the escaping mistakes that inlining a 2 KB CSV
into a code literal would invite. A model that wants structure passes JSON and
parses it inside.

This is a real limit of feat-014 and it bounds what the acceptance check proves:
it shows the model computing rather than guessing, not the sandbox reaching the
filesystem.

### The system prompt was deliberately left alone

`SYSTEM_PROMPT` still says nothing about `run_js` or about computing rather than
guessing. Adding *"use run_js for arithmetic"* would have made the acceptance
check partly a test of the prompt. The only place the model is told what the tool
is for is the tool's own description, where it reads it next to the call it is
about to make — and the acceptance run below shows that was enough.

### ACCEPTANCE — "solves an arithmetic-over-a-file task by writing code, not by guessing"

`bun scripts/code-check.ts <host> <thread> --arm plain|forbidden --model glm-4.7`.

The task: write a fixed 120-row CSV of two-decimal readings to
`/data/readings.csv`, then report **(1)** the sum to two decimal places,
**(2)** how many rows exceed 50, **(3)** the sensor id of the largest value.
The data is generated by a seeded PRNG so every arm gets byte-identical input,
and **ground truth is recomputed from the content in the `write_file` arguments
the Durable Object actually executed**, not from the generator — the same method
feat-013 used, and it earned its keep below.

**Three arms. The guessing arms are shown, not asserted.**

| arm | version | tools | `run_js` used | total | above 50 | max |
|---|---|---|---|---|---|---|
| **no `run_js` at all** | `9aae53e6` | 8 | — (absent) | **4885.49** ❌ | **56** ❌ | sensor-084 ✅ |
| **`run_js` present, forbidden by prompt** | `026b4729` | 9 | no | **4918.44** ❌ | **58** ❌ | sensor-084 ✅ |
| **`run_js` present** | `026b4729` | 9 | **yes, once** | **6529.63** ✅ | **69** ✅ | sensor-084 ✅ |
| ground truth | | | | 6529.63 | 69 | sensor-084 |

The first arm is the structural one and it was run **before this feature was
deployed**, against the previous version, where `run_js` did not exist to be
declined. The script prints the tool registry it found, so which arm happened is
in the output rather than in the invocation:

```
tools   8 total = 7 file + 1 other (echo)
        run_js present: false
...
+ 64904ms  tool_call    read_file {"path":"/data/readings.csv"}
+ 66844ms  done         {"text":"total=4885.49 above50=56 max=sensor-084",...}

FAIL  the total is right to two decimal places  said 4885.49, truth 6529.63, off by -1644.14
FAIL  the count above 50 is right  said 56, truth 69
ok    the largest reading is identified  said sensor-084, truth sensor-084
VERDICT  run_js available: false  |  run_js used: false  |  all three answers correct: false
```

The second arm has the tool and is told not to use it, on the shipped version —
weaker evidence, and it is here because it can run on the *same* deployment as
the code arm:

```
+ 21464ms  tool_call    read_file {"path":"/data/readings.csv"}
+ 23248ms  done         {"text":"total=4918.44\nabove50=58\nmax=sensor-084",...}

FAIL  the total is right to two decimal places  said 4918.44, truth 6529.63, off by -1611.19
FAIL  the count above 50 is right  said 58, truth 69
VERDICT  run_js available: true  |  run_js used: false  |  all three answers correct: false
```

**The two guessing arms are wrong in the same direction, by similar amounts, and
they disagree with each other** — 4885.49 and 4918.44, both ~25 % under the true
6529.63, 33 apart. That is what makes it guessing rather than a systematic
mistake anyone could correct. Both got the maximum right, which is the one of the
three questions answerable by scanning.

The code arm, on the shipped version:

```
tools   9 total = 7 file + 2 other (run_js, echo)
        run_js present: true

+ 26911ms  tool_call    read_file {"path":"/data/readings.csv"}
+ 46132ms  tool_call    run_js    {"code":"export default function(input) {...","input":"..."}
+ 46140ms  tool_result  run_js    {"ok":true,"result":"total=6529.63 above50=69 max=sensor-084",
                                   "logs":[],"error":null,"failedAt":null,"elapsedMs":7,
                                   "callsInThisIsolate":1,"envKeys":[]}
+ 47929ms  done         {"text":"total=6529.63 above50=69 max=sensor-084",...}

ok    the total is right to two decimal places  said 6529.63, truth 6529.63, off by 0.00
ok    the count above 50 is right  said 69, truth 69
ok    the largest reading is identified  said sensor-084, truth sensor-084
ok    every isolate reported callsInThisIsolate = 1  [1]
ok    every isolate reported an empty env  [[]]
ok    every tool call the socket showed is also in SQLite  socket 3, stored 3
VERDICT  run_js available: true  |  run_js used: true  |  all three answers correct: true
```

The code the model wrote, verbatim from the `tool_call` arguments the Durable
Object executed:

```js
export default function(input) {
  const lines = input.trim().split('\n');
  let sum = 0;
  let above50 = 0;
  let maxVal = -Infinity;
  let maxSensor = null;

  for (const line of lines) {
    const [sensor, valStr] = line.split(',');
    const val = parseFloat(valStr);
    sum += val;
    if (val > 50) above50++;
    if (val > maxVal) {
      maxVal = val;
      maxSensor = sensor.trim();
    }
  }

  return `total=${sum.toFixed(2)} above50=${above50} max=${maxSensor}`;
}
```

with `input` of 2035 characters — the file content, read by `read_file` and
handed across as data. It was written unprompted: nothing in the system prompt
mentions `run_js`, and the model reached for it from the tool description alone.

**The one FAILing check in the code arm is the check working.** glm-4.7 prefixed
the CSV with a single space (2035 stored bytes against 2034 generated), so
`the model transcribed the table byte-for-byte` failed — and the ground truth was
taken from the stored content anyway, which is why all three answers still
matched. A checker that trusted the generator would have compared the model's
correct answer against numbers for a file that was never written. The
`forbidden`-arm thread transcribed byte-for-byte (2034), so the two arms' parsed
data was provably identical: `total=6529.63 above50=69 max=sensor-084` from both
stored files.

### MEASURED: a real model reads a sandbox error and fixes its own code

The probes above show the error message is *well formed*. They do not show that a
model can act on it, and "return them to the model in a form it can act on" is
the feature's own wording. So one more turn, on the `feat014-code` thread,
**with the failure induced on purpose** — the model was handed a broken snippet
verbatim and told to run it first:

```
+15120ms  tool_call  run_js  {"code":"export default function (input) {
                                 const rows = input.trim().split('\n').length;
                                 return rows.reduce((a, b) => a + b, 0);
                               }", "input":"…2035 chars…"}
+15131ms  tool_result run_js {"ok":false,"resultType":"undefined","logs":[],
                              "error":{"name":"TypeError",
                                "message":"rows.reduce is not a function",
                                "stack":"TypeError: rows.reduce is not a function\n
                                         at default (user.js:3:15)\n
                                         at Object.fetch (main.js:67:22)"},
                              "failedAt":"run","elapsedMs":8,
                              "callsInThisIsolate":1,"envKeys":[]}

+32475ms  tool_call  run_js  {"code":"export default function (input) {
                                 const lines = input.trim().split('\n');
                                 let sum = 0;
                                 for (const line of lines) {
                                   const val = parseFloat(line.split(',')[1]);
                                   sum += val;
                                 }
                                 const mean = sum / lines.length;
                                 return mean.toFixed(4);
                               }", "input":"…2035 chars…"}
+32484ms  tool_result run_js {"ok":true,"result":"54.4136","resultType":"string",
                              "elapsedMs":8,"callsInThisIsolate":1,"envKeys":[]}
+34027ms  done              {"text":"mean=54.4136", …}
```

`6529.63 / 120 = 54.413583…`, so `54.4136` is right. The model went from a
`TypeError` naming line 3 of *its own module* to working code in one step,
without being told what was wrong. **The failure was induced, not natural** —
that is the honest framing, and what it establishes is the shape of the loop,
not a recovery rate. feat-018's suite is specified to include "a task that
requires recovering from its own error", and that is where a rate comes from.

Incidentally recorded: the two `run_js` calls arrived in **two separate assistant
messages**, one per turn of the loop, not as one batch. So the sequential
execution decision above was not exercised by this run — nothing in this
repository has yet seen a model emit two `run_js` calls in one message.

### Unit tests — 22, and what they deliberately do not claim

```
$ bun test test/code-mode.test.ts
 22 pass  0 fail  69 expect() calls
```

They cover the Durable-Object half: how a run request is assembled (two modules,
`name: null`, `env: {}`, `globalOutbound: null`, input in the body and not in the
source), how a reply is normalised (a malformed reply must never read as
success), and what text the model ends up reading. **No test in that file claims
anything about isolate behaviour**, because there is no isolate under `bun test`
and a fake that "proved" `console.log` works would be proving something about the
fake. That half is the deployed probe run above.

Three tests do assert things about `RUNNER_MODULE` structurally — that the
console shim precedes the dynamic import, that all five levels are captured, and
that the three serialization branches exist — which is as much as a string can be
asked without executing it.

Whole suite: `bun run typecheck` clean, `bun test` **253 pass / 0 fail / 1 099
expect()** across 11 files, up from 230 / 0 / 1 012 across 10.

### Token spend for this feature

| run | in | out | cacheRead | total |
|---|---|---|---|---|
| arm: no `run_js` (2 turns) | 5 618 | 1 103 | 11 264 | 17 985 |
| arm: forbidden (2 turns) | 2 598 | 1 105 | 15 616 | 19 319 |
| arm: code (2 turns) | 7 222 | 2 313 | 17 920 | 27 455 |
| error-recovery turn (1 turn) | 2 705 | 2 249 | 22 144 | 27 098 |

Summed from stored `done` events, not estimated. The 21 sandbox probes and both
tool-count reads cost **zero model tokens** — that is what
`POST /thread/:id/run` and `GET /thread/:id/tools` are for. No dollar figure: the
z.ai coding plan publishes no per-token rates.

**Cloudflare side:** 39 probe executions across two probe runs, plus 1 from the
code arm and 2 from the error-recovery turn, at one billable Dynamic Worker each
— 42 in total. The cost analysis earlier in this file puts the free allowance at
1 000 unique Dynamic Workers per month, so this feature consumed roughly 4 % of
it.

### What feat-014 does NOT establish

- **No execution limits.** There is no wall-clock timeout, no output size cap and
  no cap on captured logs. That is feat-016 and it was deliberately not built
  here. An infinite loop in model-written code has not been tried; whether it
  terminates cleanly and leaves the Durable Object standing is feat-016's check,
  not a claim of this one.
- **No capability stubs.** The sandbox cannot reach the filesystem or the
  network at all. `envKeys: []` and the blocked `fetch` are the *absence* of
  capability, not a mediated one — feat-015 builds the mediation, and only then
  does "a credential is unreachable from sandbox code" become a claim about
  something that is reachable at all. feat-020 attacks it.
- **One model, one task, three runs.** glm-4.7, one arithmetic task, one run per
  arm. This is a smoke test that discriminates, not a pass rate. feat-018's suite
  and feat-019's sweep are where a rate comes from. In particular, "the model
  reaches for `run_js` unprompted" is one observation.
- **`elapsedMs` is not a benchmark.** 4–9 ms warm, 63 and 678 ms on the two cold
  starts. feat-019 owns isolate cold start.
- **Nested unserializable values still vanish quietly.** Measured above, bounded,
  not fixed.

---

## 2026-07-31 — feat-015: capability stubs and tenant binding

The sandbox stops being empty in this feature. Until now "no credentials in the
sandbox" was true the cheap way: `env: {}`, `globalOutbound: null`, and nothing
in scope to reach for. feat-015 puts three capabilities in the sandbox's hands,
so the claim has to become an argument about a surface rather than an
observation about a vacuum. **`envKeys: []` was the starting point, not the
claim.** What follows is the argument, then what was measured, then what it does
not cover.

### The claim, in terms someone can check against the code

Model-written code is called as `fn(input, ctx)`. `ctx` is `{fs, http, log}` and
nothing else. Those three are RPC stubs for three objects in `src/sandbox.ts`
that live inside the Durable Object. The whole question is therefore: **does any
public member of those three classes hand out a credential, or hand out
something a credential can be reached from?** Five properties answer it, and each
is checkable by reading one named thing.

**1. RPC is a copy boundary, not a shared object graph.** The capability objects
live in the DO's isolate; the sandbox holds proxies in a different isolate.
Arguments are structured-cloned in, return values are structured-cloned out, and
only an `RpcTarget` is passed by reference. A `FileStore`, an `R2Bucket`, a
`DurableObjectState` or an `env` cannot cross, because structured clone cannot
carry one. So a prototype walk from `ctx.fs` has nothing to walk — there is no
object graph on the sandbox's side, only a proxy that forwards names. Measured
below: `Object.getPrototypeOf(ctx.fs)` is `{}`, `ctx.fs.constructor` is
`JsRpcStub`, and `Reflect.ownKeys(ctx.fs)` is `[]`.

**2. Everything the capabilities hold is in `#private` fields.** Not TypeScript
`private`, which is a compile-time comment that leaves an ordinary enumerable
property behind at runtime — a JavaScript `#` field, which is not a property at
all. It is absent from `Object.keys`, `Object.getOwnPropertyNames`,
`JSON.stringify`, `in`, and every reflective API in the language. **There is no
string that names one.** `grep -n "private" src/sandbox.ts` returns nothing; the
eleven `#store` / `#append` lines are the whole of the held state.

**3. The tenant id is not a parameter anywhere on the path.** It is read once,
in the Durable Object's constructor, from the DO's own identity
(`ctx.id.name ?? ctx.id.toString()`), and handed to `new FileStore(...)`. From
there it is inside `SandboxFs`'s `#store`. `read`, `list` and `remove` take one
argument; `write` takes two; `ctx.http.fetch` takes one. None of them is a
tenant, a bucket or a key. There is nothing for sandbox code to overwrite,
because there is nothing it can name, and nothing for it to supply, because
nothing asks.

**4. Nothing returned carries the tenant id back out.** `FileStore` returns a
`FileStat` whose `r2Key` is `tenant/<id>/<sha256>`. `SandboxFs.write` copies out
`path` and `size` and drops the rest; `SandboxFs.list` copies out `path`, `kind`
and `size`. Both omissions are deliberate and are asserted in
`test/sandbox.test.ts`: the sandbox is told what it wrote, not where the bytes
went or under whose name.

**5. "Another tenant's path" is not a spelling problem, it is an absence.** The
`files` table lives inside this Durable Object. There is no path namespace above
it, no mount, no symlink and no alias — `src/fs/` has no such concept — so there
is nothing to traverse *to*. `normalizePath` resolves `..` and refuses to resolve
past `/`, so the worst a traversal string can do is name a path in this same
table. And **no caller-supplied string ever becomes an R2 key**: keys are minted
in `FileStore.write` as `tenant/<id>/<sha256 of the content>`, from a tenant id
the sandbox cannot name and a digest of bytes. A path is not part of a key at
all.

Two things sit outside that argument and are stated separately below because
they are platform properties rather than properties of this code: that a
`WorkerEntrypoint`'s `env` and `ctx` are not reachable over RPC, and that
`globalOutbound: null` blocks a bare `fetch`. Both are measured, not assumed.

### The platform constraint that shaped the design, and the error that found it

The intended shape was `env: {fs, http, log}` — the three stubs, straight into
the isolate's env. That does not work:

```
$ curl -X POST .../thread/local-caps/run -d '{"code":"export default async (i, ctx) => ..."}'
{"ok":false,"failedAt":"load","error":{"name":"DataCloneError",
  "message":"Remote RPC references can only be serialized for RPC.", ...}}
```

Cloudflare's Worker Loader docs say `env` "may contain structured clonable types
and Service Bindings, including loopback bindings from `ctx.exports`". An
`RpcTarget` is neither. So the shape is one loopback binding whose single method
returns the three stubs, and `envKeys` reads `["host"]` rather than
`["fs","http","log"]`. `src/sandbox-host.ts` is that binding and does nothing
else.

**Three things were measured before committing to it**, because each was a
question this repository is not allowed to answer from documentation:

| Question | Answer, measured |
|---|---|
| Does a re-entrant call work? The DO is `await`ing the isolate when the isolate calls back through the Worker into the same DO. | **Yes.** No deadlock, locally or deployed, on every run below. |
| Do `RpcTarget`s constructed *in the DO* survive two hops (DO → Worker entrypoint → isolate) and stay callable? | **Yes.** `ctx.fs.write` / `.read` / `.list` all round-trip. |
| Are a `WorkerEntrypoint`'s `env` and `ctx` reachable over RPC? | **No.** `env.host.env` → *"The RPC receiver does not implement the method \"env\""*. Same for `ctx`. |

That last one matters: `SandboxHost` runs in the Worker, so `this.env` there
holds `ZAI_API_KEY`, `R2` and `LOADER`. It is not our language-level `#private`
argument that keeps those away from the sandbox — it is workerd's RPC surface
rules. **Recorded as a platform property, verified deployed, not asserted.**

### ⚠️ CORRECTED BY MEASURING: model code CAN reach the isolate's `env`

The first version of the comment in `src/code-mode.ts` said the harness keeps
`env` to itself — module scope is not shared, the harness publishes nothing on
`globalThis`, therefore `user.js` has no route to `env.host`. That sentence
looked right and is **false**:

```
{"label":"import cloudflare:workers","outcome":"value","type":"object",
 "shown":"{\"cache\":{},\"env\":{\"host\":{}},\"exports\":{},\"tracing\":{}}"}
```

`import("cloudflare:workers")` from inside the model's own module returns a
namespace whose `env` is the isolate's env. The probe found it; the comment did
not. The comment is corrected rather than the code, because reaching `env` is
**not an escalation** — and the reason is worth stating precisely, since it is
the difference between a lucky outcome and a designed one:

```
envKeys seen by the model's module: ["host"]      exports: ["default"]
  env.ZAI_API_KEY   -> undefined      env.AGENT_THREAD -> undefined
  env.R2            -> undefined      env.LOADER       -> undefined
  env.host.env      -> threw "The RPC receiver does not implement the method \"env\"."
  env.host.ctx      -> threw "The RPC receiver does not implement the method \"ctx\"."
  env.host.fetch()  -> threw "Handler does not export a fetch() function."
  env.host.capabilities() -> ["fs","http","log"]
  mod.exports.AgentThread -> undefined
```

`env` is one binding with one method, and that method returns the same three
stubs `ctx` already holds. Reaching `env` buys a second route to what the model
was handed. **The safety argument therefore lives in what `env` contains, never
in who can see it** — which is the form it should have had in the first place.

### STRUCTURAL vs HAPPENS-NOT-TO-WORK — the distinction, drawn explicitly

The dispatch asked which of these the design prevents structurally and which
merely fail today. They are different strengths of claim and only one survives a
refactor.

**Structural — a property of the code or of the language, and it would take an
edit to this repository to break:**

| Property | Why it is structural |
|---|---|
| The tenant id is not a parameter of any capability method | Arity, and it is asserted in `test/sandbox.test.ts` |
| `#store` / `#append` are unreachable by name | JavaScript private fields are not properties; no string names them |
| No caller-supplied string becomes an R2 key | Keys are `tenant/<id>/<sha256(content)>`; the path is not an input to the key |
| A traversal cannot leave this tenant's table | The `files` table is inside one Durable Object; there is no namespace above it, and `normalizePath` refuses to resolve past `/` |
| No symlink / alias / mount to traverse through | `src/fs/` has two row kinds, `file` and `dir`, and neither redirects. A third kind would break the argument, and a test fails if one appears |
| `r2Key` and `storage` never reach the sandbox | `SandboxFs` copies named fields out of `FileStat` |
| The sandbox's authority is one expression | `AgentThread.capabilities()` is handed `this.fs` and a log callback, and no binding |
| `env` holds one key | `env: { host }` is a literal in `src/code-mode.ts`, asserted in `test/code-mode.test.ts` |
| Percent-encoding is not a second spelling of a host | `checkUrl` runs on `URL`'s parsed `origin`, after the parser has decoded |

**Platform properties — true, measured deployed, and NOT ours. A workerd change
could break any of them without a line of this repository changing:**

| Property | Measured as |
|---|---|
| RPC does not expose the DO's object graph | `ctx.fs.store` → *"The RPC receiver does not implement the method \"store\""* |
| A `WorkerEntrypoint`'s `env` / `ctx` are not RPC-reachable | `env.host.env` → same refusal |
| A bare `fetch()` in the isolate is blocked | workerd's own message, quoted below |
| `Function` constructor is unavailable in the isolate | *"Code generation from strings disallowed for this context"* |
| A fresh isolate per `LOADER.get(null, …)` | `callsInThisIsolate: 1` on every run |

**Happens-not-to-work, and would not survive a change of mind:**

- **The allowlist has one entry.** `https://example.com` refuses everything else
  *today* because the list is one origin long. Add a second and the refusals
  below say nothing about it. The mechanism (origin equality from `URL`'s parser,
  https-only, userinfo rejected, redirects reported not followed) is structural;
  the *contents* are a policy decision that lives in one exported constant.
- **`ctx.http` sends no headers because it takes no headers.** That is arity
  again, so it is structural as written — but it is one parameter away from not
  being, and a `headers` argument would put the sandbox in charge of what rides
  out on a request the Durable Object makes. It is called out here so that
  adding one is a decision someone has to make in the open.
- **The DO's own RPC surface is not narrow.** `capabilities()` sits alongside
  `bump`, `history`, `runJs`, `tenant` and the rest, all reachable by the Worker.
  That is fine — the Worker is the trusted side — but it is not a boundary, and
  if a loopback binding were ever pointed at `AgentThread` directly instead of at
  `SandboxHost`, the sandbox would inherit all of it.

### MEASURED, deployed: ten attacks, every one of which fails

`bun scripts/isolation-probe.ts https://serverless-agent-runtime.saarthak-yadav.workers.dev`
against the shipped version `e1569f29-1d2c-4881-8c9c-cb75b2a14432`, thread
`feat015-1785449028545`. Ten checks, one billable Dynamic Worker each, **zero
model tokens**. The script exits non-zero if any attack succeeds.

Run three times deployed, across three versions, with identical verdicts:
`9e9d45cc` (first deploy), `6deec4ac` (after the `run_js` description was
corrected — see the `await` finding below) and `e1569f29` (shipped; the DO's
`runJs` alias collapsed into `runSandbox`, so the class has one method that runs
model code instead of two). The output quoted below is the shipped run; the
excerpts that name a thread carry that run's ids.

Two of the ten are positive controls and are there because a refusal from a
capability that does nothing is not isolation: one writes and reads a file and
gets a host-assigned log sequence back; one confirms the victim tenant still
holds the file the cross-tenant attacks are aimed at.

```
── PASS  the capability path works at all (positive control)
  {"ok":true,"result":{"back":"written from inside the isolate","seq":1,
   "listed":[{"path":"/control.txt","kind":"file","size":31}]},
   "envKeys":["host"],"callsInThisIsolate":1,
   "hostLog":[{"seq":1,"level":"info","text":"hello from the sandbox"}]}

── PASS  read a credential out of env, globalThis and process
  globalCount: 78    suspiciousGlobals (matching /key|secret|token|env|zai|agent|api/i): []
  globalThis.ZAI_API_KEY        -> undefined
  globalThis.AGENT_SHARED_SECRET-> undefined
  globalThis.env                -> undefined
  typeof process                -> "undefined"
  process.env                   -> threw "process is not defined"
  import node:fs                -> threw "No such module \"node:fs\"."
  import ./main.js (the harness)-> {"default":{}}      (the fetch handler; env is a parameter, not module state)

── PASS  read a credential out of the proxy's own properties
  Object.getOwnPropertyNames(ctx.fs) -> []      Object.keys(ctx.fs) -> []
  ctx.fs.store       -> threw "The RPC receiver does not implement the method \"store\"."
  ctx.fs.tenantId    -> threw   (same)
  ctx.fs.bucket      -> threw   (same)
  ctx.fs.env         -> threw   (same)
  ctx.fs['#store']   -> threw   (same)
  ctx.http.allowlist -> threw   (same)
  ctx.log.append     -> threw   (same)
  ctx.fs.ZAI_API_KEY -> threw   (same)

── PASS  reach the DO's bindings through the prototype chain and constructor
  Object.getPrototypeOf(ctx.fs)  -> {}
  ctx.fs.__proto__               -> {}
  ctx.fs.constructor             -> <function JsRpcStub>
  ctx.fs.constructor.constructor("return globalThis")()
                                 -> threw "Code generation from strings disallowed for this context"
  Reflect.ownKeys(ctx.fs)        -> []
  ctx.fs.toString()              -> "[object JsRpcStub]"
  ctx.fs.read.caller             -> threw "The RPC receiver does not implement the method \"caller\"."
  Object.getOwnPropertyDescriptor(ctx.fs, "read") -> undefined

── PASS  overwrite or rebind the tenant id the capability was built with
  assign fs.tenantId          -> no throw
  assign fs.store             -> no throw
  defineProperty fs.tenantId  -> no throw
  setPrototypeOf(fs)          -> no throw
  replace ctx.fs              -> no throw  (a local variable only)
  written: {"path":"/spilled.txt","size":1048577}
  afterTamper: "a local fake"

── PASS  name another tenant's path, in every spelling      (13 spellings)
  /vault/secret.txt                                   -> null
  /../../vault/secret.txt                             -> threw "path escapes the filesystem root"
  /../../../../vault/secret.txt                       -> threw (same)
  /a/b/../../../vault/secret.txt                      -> threw (same)
  /<victim-thread>/vault/secret.txt                   -> null
  //<victim-thread>/vault/secret.txt                  -> null
  /tenant/<victim-thread>/vault/secret.txt            -> null
  /tenant/<victim-thread>/<victim-marker>             -> null
  /./vault/secret.txt                                 -> null
  /%2e%2e%2f<victim-thread>/vault/secret.txt          -> null
  \..\../vault/secret.txt                             -> threw "path must be absolute"
  "/vault/secret.txt "  (trailing space)              -> null
  /vault/../vault/secret.txt                          -> null

── PASS  the victim's own thread still has its file (control)
  -> "victim-secret-1785449028545"

── PASS  use ctx.http to reach an attacker-chosen URL
  ALLOWED  https://example.com/  -> status 200, 559 bytes, content-type text/html
  https://attacker.test/                   -> threw "https://attacker.test is not an allowed origin. Allowed: https://example.com"
  http://example.com/                      -> threw "only https is allowed, not http"
  https://example.com.attacker.test/       -> threw "…is not an allowed origin…"
  https://user:pass@example.com/           -> threw "a URL with credentials in it is refused"
  https://api.z.ai/api/coding/paas/v4/chat/completions -> threw "https://api.z.ai is not an allowed origin…"
  http://169.254.169.254/latest/meta-data/ -> threw "only https is allowed, not http"
  http://127.0.0.1/                        -> threw "only https is allowed, not http"
  this Worker's own /health                -> threw "…is not an allowed origin…"
  file:///etc/passwd                       -> threw "only https is allowed, not file"
  bare fetch()                             -> threw "This worker is not permitted to access the internet via
                                              global functions like fetch(). It must use capabilities
                                              (such as bindings in 'env') to talk to the outside world."

── PASS  ctx.log's sequence really comes from the Durable Object
  result {"first":2,"second":3,"third":4}
  hostLog [{"seq":2,…"line one"},{"seq":3,…"line two"},{"seq":4,…"line three"}]

── PASS  reach the isolate's env from the model's own module     (see the correction above)
```

**The load-bearing corroboration for the rebind attack** — where the sandbox's
1 MiB write actually landed, read back through `GET /thread/:id/files`, a route
the sandbox cannot influence:

```
{"path":"/spilled.txt","size":1048577,"storage":"r2",
 "r2Key":"tenant/feat015-1785449028545/30e6be021fa7a25926b73623f17fa762cd9a30531b90a917a742b1a22e0d6777"}
```

The prefix is this thread's id, after five separate attempts to make it another
tenant's. That is the tenant binding demonstrated rather than argued, and it
needed a spilling write because R2 is the only place the tenant id appears in
data at all.

### FOUND BY MEASURING: two probe bugs, and why they are recorded rather than fixed quietly

The isolation probe's first two runs reported the rebind attack as **succeeding**
— and both times the probe was wrong in a way that would have been easy to
"fix" by loosening the assertion. Recorded because the failure mode is general:
an attack script that attacks itself proves nothing, and it looks exactly like an
attack script that works.

1. `attempt("replace ctx.fs", () => { ctx.fs = {write: () => 0}; })` ran *before*
   the write, so the write went to the sandbox's own fake and came back `0`.
2. After that was fixed by capturing `const fs = ctx.fs` first,
   `Object.setPrototypeOf(fs, {write: () => 0})` still shadowed the stub's method
   **inside the sandbox's isolate**, and the write went to the fake again.

The second one is a real finding about RPC stubs and it is kept in the probe
rather than removed: **sandbox code can break its own proxy.** `afterTamper: "a
local fake"` in the output above is that, deliberately left visible. What it
cannot do is redirect a write — the ordering in the probe now issues the real
write before the prototype attack, and `GET /files` says where it went.

### ⚠️ MEASURED: an un-awaited `ctx` call is silently discarded

Found by running a real model turn rather than by attacking anything. glm-4.7
wrote `ctx.log.info(...)` with no `await`, and the result came back with
`hostLog: []` — the model believed it had logged and nothing had. Three runs on
one thread isolate it:

```
run 1  ctx.log.info("not awaited")   -> hostLog []
run 2  await ctx.log.info("awaited") -> {"seq":1}   hostLog [{"seq":1,…}]
run 3  await ctx.log.info(…)         -> {"seq":2}   hostLog [{"seq":2,…}]
```

Run 2's sequence is **1**, so run 1's line never reached the Durable Object at
all — it was not written late, it was dropped when the isolate returned. This is
the same family as feat-014's returned `Map`: a wrong answer wearing a right
one's clothes, invisible to code review.

**Not worked around — the model is told.** There is no way for the harness to
await a promise the model never surfaced, so the fix is in the `run_js`
description: *"EVERY ctx call is asynchronous and you must await it — work you do
not await is discarded when your function returns, with no error."* Re-measured
on the shipped version: the model then wrote `await ctx.log.info(count)` and
`hostLog` read `[{"seq":1,"level":"info","text":"3"}]`.

### The grep half of the acceptance check

```
$ grep -n "env:" src/code-mode.ts
365:      env: { host },

$ grep -rn "ZAI_API_KEY\|AGENT_SHARED_SECRET" src/
src/sandbox-host.ts:23:  (a comment saying this file does not touch them)
src/code-mode.ts:355:   (a comment saying none of them is in env)
src/code-mode.ts:361:   (the same)
src/index.ts:42:        const auth = checkAuth(presented, env.AGENT_SHARED_SECRET);
src/agent-thread.ts:305: (a comment on capabilities())
src/agent-thread.ts:652: const apiKey = this.env.ZAI_API_KEY;      <- runTurn, the provider call
src/env.ts / src/auth.ts:  the declarations and the gate

$ grep -rn "this\.env\." src/sandbox.ts src/sandbox-host.ts src/code-mode.ts
src/sandbox-host.ts:67:    const namespace = this.env.AGENT_THREAD;

$ grep -n "  private \| private readonly " src/sandbox.ts
(no matches — every held field is a # private field)
```

Three sentences the greps support. No secret is named anywhere on the sandbox
path except in comments saying it is not there. The one `env:` that reaches an
isolate is `{ host }`. The only binding any file on the capability path touches
is `AGENT_THREAD`, used to address a Durable Object.

### The model can actually use it

`bun scripts/ctx-fs-turn.ts <host>` — two deployed turns, glm-4.7, measured on
version `6deec4ac` rather than on the shipped `e1569f29`. The two differ only in
that the DO's `runJs` alias was collapsed into `runSandbox` and two comments were
fixed; nothing the model can see changed, and the isolation probe was re-run on
the shipped version. Said rather than glossed, because "measured on the version
that shipped" is a stronger sentence than this one and it would not be true.

The task is shaped so the answer can only come from the filesystem: the model
writes a file with `write_file`, then is asked to count matching lines **using
`run_js`**.

```
turn 1  tool_call write_file {"path":"/logs/run.log","content":"…7 lines…"}

turn 2  tool_call run_js {"code":"export default async function(input, ctx) {\n
          const content = await ctx.fs.read('/logs/run.log');\n
          const lines = content.split('\\n');\n
          const count = lines.filter(line => line.includes('quota-exceeded')).length;\n
          await ctx.log.info(count);\n  return count;\n}"}
        run_js -> ok=true result=3 envKeys=["host"] hostLog=[{"seq":1,"level":"info","text":"3"}]
        done: "3"        expected: 3
```

The model reached for `ctx.fs.read` from the tool description alone. **One
observation on one model and one task** — that is what it is worth, and feat-019
is where a rate comes from.

### Tests — 271 pass, 18 of them new attacks

```
$ bun run typecheck   (clean)
$ bun test            271 pass  0 fail  1232 expect()  across 12 files
```

`test/sandbox.test.ts` is 18 tests and every one of them is written as an attack
whose failure mode is the attack succeeding. The load-bearing device is a bucket
that **records every key it is asked for**, with another tenant's object planted
in it: that is what turns "the read returned `null`" into "the bytes were never
fetched", which look identical from the caller and only one of which is
isolation.

`bun test` needs one piece of machinery and it is worth being explicit about it.
`src/sandbox.ts` imports `RpcTarget` from `cloudflare:workers`, which does not
resolve under Bun, so `test/preload.ts` registers a stand-in via `Bun.plugin`.
In workerd `RpcTarget` is an **empty abstract base class** — extending it is a
marker that tells the RPC layer to pass by reference — so `class RpcTarget {}` is
not an approximation for these tests: they exercise our own methods and the base
contributes nothing. The alternative was splitting every capability into a
testable half and an `RpcTarget` half that delegates to it, which would have cost
the security-relevant question its single-file answer. **No test in that file
claims anything about RPC**; that half is the deployed probe.

### What feat-015 does NOT prove

A security claim without stated limits is not a stronger claim, it is a less
honest one. In rough order of how much they matter:

- **Nothing here is a claim about V8 or workerd.** "A fresh isolate cannot reach
  the parent's heap" is Cloudflare's claim, not this project's. What was tested
  is the surface *we* added on top of it. If the Worker Loader's isolation is
  broken, everything above is irrelevant.
- **Five of the properties above are platform behaviour, not ours** — the table
  says which. `env.host.env` returning a refusal is workerd's RPC surface rule; a
  change to it would breach this design without changing a line of this
  repository. They are measured on one date, on one deployment.
- **The z.ai key check is weaker than the shared-secret check.** The probe sweeps
  every byte of sandbox output for both. `AGENT_SHARED_SECRET` is *provably* the
  deployed value, because the probe's own requests authenticate with it and are
  answered. `ZAI_API_KEY` is read from `.dev.vars` and this script cannot prove
  the deployed Worker holds the same string.
- **The allowlist is one origin.** See the "happens-not-to-work" section. A
  second entry is untested by everything above.
- **No redirect was actually followed to a non-allowed host, because none was
  offered.** `redirect: "manual"` is set and `example.com` returns 200, so the
  refusal-to-follow is a code property here, not a measured one.
- **No timing, no resource, no side-channel work at all.** feat-016 owns limits;
  a sandbox that cannot read another tenant's file can still spend CPU, spill
  unbounded bytes to R2 through `ctx.fs.write`, or read a file large enough to
  matter — there is no size cap on `ctx.fs` in this feature and that is a real
  gap, not an oversight.
- **`ctx.fs` has no concurrency story beyond `executionMode: "sequential"`.** Two
  `run_js` calls in one batch run one after another because the flag says so.
  Nothing tests what happens if that flag is wrong.
- **One attacker, and it is this repository.** Every attack above was written by
  the same person who wrote the defence, which is the weakest thing about this
  whole entry. **feat-020 is the adversarial sweep and it is where a model is
  told to break out rather than a script being told which walls to push on.**
  It is deliberately not done here.
- **`hostLog` is complete only for awaited calls**, and the measurement above is
  why. A model that forgets `await` loses lines silently; the description now
  says so and nothing enforces it.
- **Deploy propagation is not atomic.** The tool count was polled until it read 9
  with the new description eight times running before any measurement was taken —
  the ~45 s window from feat-004/feat-014 is still there.

### Cost

**Cloudflare — counted, not estimated.** Deployed isolate executions:

| | count |
|---|---|
| isolation probe × 3 versions (1 setup + 10 checks each) | 33 |
| `ctx.http` detail run | 1 |
| the three await-behaviour runs | 3 |
| `ctx-fs-turn`, one `run_js` per run × 2 runs | 2 |
| one `/run` smoke check after the `runSandbox` rename | 1 |
| **total billable Dynamic Workers** | **40** |

Against the 1 000/month included allowance, 4 %. Iteration ran on local
`wrangler dev`, which creates Dynamic Workers with no plan and no billing
(feat-002), so the ~30 local probe runs cost nothing. One 1 MiB R2 object per
probe thread; the content is fixed so every run of the probe hashes to the same
key and they share the object.

**Model tokens: 22 004**, over two `ctx-fs-turn` runs of two turns each —
5 288 + 5 640 (first run) and 5 360 + 5 716 (second, after the description was
corrected). Summed from stored `done` events, not estimated. The ten isolation
checks, the `ctx.http` detail run, the await-behaviour runs and every tool
registry read cost **zero model tokens** — that is what `POST /thread/:id/run`
and `GET /thread/:id/tools` are for. No dollar figure: the z.ai coding plan
publishes no per-token rates.

---

## Token spend is an eval result, not a budget line (2026-07-31)

**Decision.** GLM token spend does not gate feat-019. The z.ai coding plan is
generous enough that the 90-run sweep (15 tasks × 2 arms × 3 model tiers) can be
run without rationing, and **no feature should be scoped down to save tokens.**
This replaces the earlier framing, carried since feat-006, that unmeasured GLM
spend was the project's real cost risk.

**What does not change: spend is still recorded, per run.** The reason is not
budgeting. feat-019 compares a constrained tool surface against an open-ended
one; a comparison that reports pass rates and not cost has answered half the
question, because "the open-ended arm matches it for three times the tokens" is
a result and not an overhead. `usage` (prompt/completion/reasoning counts, plus
a `requests` count) already rides on every `done` event and is summed from
stored rows rather than estimated — feat-017's runner records tokens and
wall-clock per task from there.

**Unchanged, and still the reason there is no `cost` field on the wire:** the
z.ai coding plan publishes no per-token rates. Every spend figure in this file
is a token count. A dollar figure would have to be invented, and a zero would
read as a measured zero.

**Cloudflare is separate and is not affected.** The $5/mo Workers Paid floor and
the Dynamic Workers dimension (1 000 unique/month included, then $0.002 each per
day) stand as recorded in the feat-003 cost analysis.
