# Session Handoff

## Current Objective

- **Goal:** A coding agent that runs entirely in a Cloudflare Durable Object —
  no VM, no container — with a SQLite+R2 filesystem and model-written JS in
  per-request isolates instead of bash.
- **Current status:** **M0 is complete** and **M1 is three-quarters done.** The
  agent loop runs inside the DO (feat-005), the conversation persists in the DO's
  SQLite and survives a restart (feat-006), and tokens now stream over a
  WebSocket and render incrementally in a bare HTML client against the deployed
  Worker (feat-007). **Next is feat-008** — hibernation and resume, the demo
  shot, and the last piece of M1.
- **Branch / commit:** `main`. Working tree committed at end of session.
- **Deployed:** `https://serverless-agent-runtime.saarthak-yadav.workers.dev`,
  version `4c4f3d70-e077-411a-9a73-b59458bc1de0`. Every route except `/health`
  needs `x-agent-secret: <AGENT_SHARED_SECRET>` (value in `.dev.vars`) — or, on
  the `/ws` upgrade only, the same secret as an offered subprotocol
  `agent-secret.<base64url(secret)>`, because a browser cannot set a header.
- ✅ **`AGENT_SHARED_SECRET` was rotated on 2026-07-30** (session 5). The
  previous value had been printed into a session transcript to be pasted into the
  browser client — the same class of slip as the session-2 z.ai key exposure, and
  handled the same way. New value: 64 hex chars, `wrangler secret put` plus
  `.dev.vars`; **no code change and no redeploy were needed**, because the gate
  reads the value at request time. The old value is dead and the new one works —
  verified against the deployed URL. **Nothing is outstanding.**
- **Do not paste a secret into a terminal to save a lookup.** Read it out of
  `.dev.vars` at the point of use, or let a script read it (both
  `scripts/ws-client.ts` and `scripts/raw-ws.ts` do, and neither accepts it as an
  argv value, because argv is visible to every process on the machine).

## Where things stand

| Feature | Status | One-line |
|---|---|---|
| feat-001 Worker + DO skeleton | **done** | counter survives a `wrangler dev` restart |
| feat-002 Worker Loader, local | **done** | fresh isolate per call, empty env |
| feat-003 Worker Loader, deployed **[GATE]** | **done** | gate cleared; `envKeys: []` confirmed on real infrastructure |
| feat-004 R2 reachability | not-started | **now possible** — account is paid |
| feat-005 Agent loop in the DO | **done** | streamed turn + tool round-trip, proved locally and deployed |
| feat-006 Transcript + event schema | **done** | history survives a `wrangler dev` restart; turn 2 carries context |
| feat-007 WebSocket streaming | **done** | 85 tokens rendered one at a time in a bare HTML client, deployed |
| feat-008 Hibernation + resume | not-started | **next** — the demo shot |
| feat-009 SQLite row ceiling | not-started | **now possible** — account is paid |

## feat-003: the gate is cleared

Workers Paid was purchased. The deploy that was rejected with
`[code: 10195] In order to use Dynamic Workers, you must switch to a paid plan`
— confirmed twice, on two accounts, with a control deploy isolating the
`worker_loaders` binding as the sole cause — now succeeds. **No code changed and
no substitute was ever made**; `eval()`/`new Function()` would have turned the
deploy green while falsifying the project's central claim.

The T0.3 acceptance check was **re-run rather than taken on trust** from the
session that deployed:

(These five calls predate the shared-secret gate, so they carry no header. The
route is gated now — add `-H "x-agent-secret: …"` to reproduce, which was done
after the redeploy and returned the same thing.)

```
$ curl -s -X POST …/thread/feat003/spike     (3 consecutive)
{"thread":"feat003","isolate":{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[],…},"elapsedMs":7}
{… "elapsedMs":6}
{… "elapsedMs":7}
$ … /thread/feat003-verify/spike    (fresh thread, cold DO)  -> elapsedMs 44, then 8
$ … /thread/feat003-verify2/spike   (second fresh thread)    -> elapsedMs 54
```

**The part that matters beyond the gate:** `envKeys: []` and
`callsInThisIsolate: 1` now hold **on real Cloudflare infrastructure**, not only
under local `workerd`. feat-002 established both against local emulation, where
they could have been artifacts. "No credentials in the sandbox" and "a fresh
isolate per call" now rest on production behaviour.

**Not a resume number:** the 6–8 ms warm / 44–54 ms cold isolate round-trips.
n is tiny, the client is a laptop on unmeasured network, and DO wake-up is not
separated from isolate creation. T4.3 (feat-019) owns isolate cold start.

**Unreproduced transient:** the first `/health` after the first deploy returned
Cloudflare error `1042`; every request since has returned 200 (three checked
explicitly). Logged with **no established cause** — do not repeat a guess as a
finding. Chase it if it reappears.

## Verification Evidence

| Check | Command | Result |
|---|---|---|
| Typecheck | `bun run typecheck` | clean (tsc 7.0.2) |
| Unit tests | `bun test` | 14 pass / 0 fail |
| DO persistence | 3× `/thread/demo/bump`, kill `wrangler dev`, restart, `/count` | `3` before, `3` after, `4` on next bump |
| Thread isolation | `/thread/other/count` | `0` — distinct DO instance |
| Worker Loader, local | 3× `/thread/demo/spike` | `{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[]}` each time |
| Worker Loader, deployed | 5× `/thread/*/spike` on the deployed URL | `{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[]}` each time |
| Isolate round-trip, deployed | same calls, `elapsedMs` measured in the DO | 6–8 ms warm, 44/54 ms cold |
| Agent turn, **deployed** | `POST /thread/cleanup-check/chat` with the secret | `echoCallsInThisThread: 1` from the deployed DO's SQLite |
| SSE granularity, deployed vs local | temporary probe, 4 deployed + 2 local runs | deployed 201 B / ~125 ms; local 15.5 KB / ~10 s |
| Auth gate closed | 20× each on `/chat`, `/spike`, `/bump`, `/count`, no header | `401` every time; `/health` `200` |
| Probe route removed | 20× `POST /probe/sse/worker` **with** the secret | `404` every time |
| Agent turn + tool call | `POST /thread/feat005/chat` | streamed NDJSON, `echo` round-tripped, `echoCallsInThisThread: 1` |
| Tool ran in the DO | second turn, same thread | `2` — the counter is a DO SQLite row |
| Thread isolation, agent | first turn, other thread | `1` — separate DO |
| Model selection | `{"model":"glm-4.5-air"}` | `{"type":"start","model":"glm-4.5-air",…}`; unknown ids 400 |
| Transcript survives a restart | turn, `pkill wrangler dev`, restart, `/history` | `messages:4 events:17` before, identical after |
| Next turn carries context | turn 2 on the restarted process | recovered `transcript-anchor-8812` and `1` from stored rows |
| Negative control | identical prompt, fresh thread | *"This is our first interaction."* |
| One transaction per write | `ts` of paired rows read back out of the tables | `start`+user equal; `tool_result`+toolResult equal |
| Transaction rolls back | `bun:sqlite`-backed unit test, event fails to serialize | neither the message row nor the event lands |

## feat-007 — what was built

`POST /thread/:id/chat` is **removed**. `WebSocket /thread/:id/ws` is the only
turn transport. The `WireEvent` vocabulary, the single `commit()` write path and
the persist-before-emit rule crossed over **unchanged** — the swap touched the
transport only, which is what `src/wire.ts` was written for back in feat-005.

- `src/socket.ts` — `parseClientMessage`, pure and unit-tested. Client frames are
  `{type:"prompt", prompt, model?}`. Binary frames are refused rather than
  decoded; the protocol is UTF-8 JSON both ways.
- `src/wire.ts` — `SocketEvent` is a **separate union** from `WireEvent`:
  `attached` (once per connection, reporting `lastEventSeq`) and `rejected`.
  **They carry no `seq` and are never stored.** `seq` belongs only to rows in the
  `events` table; anything else carrying one would be a second numbering that
  feat-008's resuming client could not distinguish from the cursor.
- `src/agent-thread.ts` — `fetch` now only accepts the upgrade; `runTurn` is the
  old turn body with `broadcast()` in place of the stream writer.
- `public/client.html` — the bare client. One file, no build, no framework, no
  dependency. Open it from the filesystem; `file://` works because a WebSocket
  upgrade is not subject to the same-origin policy (`Origin: null`).
- `scripts/ws-client.ts` and `scripts/raw-ws.ts` — headless clients. See the
  Bun warning below for why there are two.

### The auth collision, and how it was resolved

Commit `e8b840c` gated every route except `/health` behind `x-agent-secret`. A
browser `WebSocket` takes `(url, protocols)` and nothing else — there is no
`headers` option — so page JavaScript **cannot** send that header, and this
feature's acceptance check is a bare HTML client.

**The secret rides as a second offered subprotocol,**
`agent-secret.<base64url(secret)>`, next to the plain label `agent-stream`.

- Rejected `?secret=`: URLs land in Cloudflare request logs, browser history and
  referrers, and this secret has no expiry.
- Rejected a short-lived ticket: the page still needs the shared secret in
  browser memory to mint one, so exposure is unchanged. That is the right answer
  when a *separate trusted backend* mints it. There isn't one, and auth is out of
  scope per AGENTS.md.
- `Sec-WebSocket-Protocol` is a real request header with the same exposure
  profile `x-agent-secret` already has: inside TLS, absent from URLs.

**The gate was not weakened and not dropped.** Same secret, same `checkAuth`,
same fail-closed behaviour, still enforced in the Worker before the DO is
reached. The subprotocol fallback is scoped to the `ws` action only. The server
selects and echoes only `agent-stream`, so the 101 never mirrors the credential.
base64url because subprotocol values must be RFC 7230 tokens — the gate must not
depend on how the deployed secret happens to be spelled.

**Known wart, stated not hidden:** the WebSocket API does not expose a failed
upgrade's HTTP status to page script, so a 401 from the gate is
indistinguishable in the client from an unreachable host. The client says
exactly that rather than guessing.

### Built for feat-008, and the two things NOT to unpick

1. **`ctx.acceptWebSocket`, not `server.accept()`.** The latter would force a
   `Set<WebSocket>` instance field — precisely the state that dies on eviction.
   Fan-out already comes from `ctx.getWebSockets()`. There is no in-memory socket
   registry, by design.
2. **`turnInFlight` is in instance memory on purpose.** A running turn is an
   awaited promise inside `webSocketMessage`, which pins the instance for its
   duration, so within the lifetime the flag describes it cannot be lost — and if
   the instance dies, losing it is *correct*. A lock persisted in SQLite would
   survive as a lock nothing ever releases. Read the comment before changing it.

**No hibernation claim is made.** Nothing was evicted and woken; there is no
`serializeAttachment`, no auto-response, and no resume protocol. A client that
reconnects mid-turn rejoins live and misses the gap. That is feat-008's job and
feat-007 deliberately did not pre-claim it.

### ✅ Acceptance — deployed, in a browser

```
done — 85 text deltas in 83 distinct arrival milliseconds, first delta +4186ms,
last +9825ms, span 5639ms.
rendered 815 chars; done.text is 815 chars; identical: true
usage: 823 tokens over 2 provider requests
```

Corroborated out of the DO's own tables, independently of what the page said:
89 event rows, seq `1→89` **gapless**, 85 `text` rows reassembling byte-identical
to `done.text`, 4 message rows.

**The number worth keeping:** the DO committed those 85 deltas at **82 distinct
millisecond timestamps**; the browser received them at **83 distinct arrival
milliseconds**. Two independently recorded clocks — one written into SQLite
before sending, one from `performance.now()` in the page — agreeing to within one
moment. That is what rules out the deltas having been produced or paced anywhere
but the model stream.

Gate, deployed: 20/20 `401` with no credential, 20/20 `401` with a wrong secret
in the subprotocol, 10/10 `404` on the removed `/chat` **with** the right secret,
5/5 `200` on `/health`.

Fan-out: two sockets on one thread, B never prompted and received the identical
37-event stream; B's mid-turn prompt was `rejected`, not queued.

**Feature spend:** 4 270 tokens over 6 turns / 12 provider requests, summed from
stored `done` events rather than estimated.

### ⚠️ Bun's WebSocket client cannot exercise the subprotocol path

Bun 1.2.15's `new WebSocket(url, protocols)` closes with **1002** against workerd
whenever it offers *any* subprotocol — with or without the secret, whether or not
the server selects one. It opens fine against a Bun server.

**Not assumed to be Bun's fault — located.** `scripts/raw-ws.ts` builds the
byte-identical browser handshake on a raw TCP socket with no WebSocket library
in the path, and gets a conforming 101 with `Sec-WebSocket-Protocol:
agent-stream` and a normal stream. So the server is correct and the client is
not. Use `scripts/ws-client.ts --auth header` for quick checks and
`scripts/raw-ws.ts` when the subprotocol path is what you need to exercise. The
mechanism inside Bun was **not** investigated and is not claimed.

## feat-006 — what was built

`src/transcript.ts`. The `messages` and `events` tables from
`docs/ARCHITECTURE.md`, in the DO's own SQLite, plus the single write path
everything goes through. `/chat` now loads its context from those rows instead of
starting empty, so a cold Durable Object reconstructs the conversation.

- **`messages.content` is the complete serialized `AgentMessage`**, not just its
  text — restoring context needs the tool-call ids (the provider rejects a tool
  result whose id has no matching call), the stop reasons, and the per-message
  `usage`. `events.payload` is the complete `WireEvent` the same way.
- **`seq` is the resume cursor, and it is the events primary key, not a payload
  field.** A replayed event and a live one carry the same number from the same
  source. Events are **persisted before they are emitted**, so a client is never
  shown a `seq` it could not resume from. `seq` now rides on every NDJSON line.
- **What is atomic, precisely.** Every write is one `Transcript.append` = one
  SQLite transaction, and a message row never splits from the events that
  complete it (`start`+user message; `tool_result`+tool-result message — both
  verified by equal `ts` read back out of the tables). **The deliberate
  exception:** text deltas commit as they arrive, ahead of the assistant message
  row, because feat-008's cursor needs token-granular durability. A crash between
  the last delta and `message_end` can therefore leave events whose message row
  never lands. `repairTranscript()` fixes that on read — drops empty assistant
  messages and trailing assistant messages with unanswered tool calls, keeps a
  trailing user message.
- **`usage` on the `done` event**, as the last handoff required. Summed over
  every provider request in the turn, with a `requests` count. **No `cost`
  field** — the coding plan publishes no rates and a zero would read as a
  measured zero. feat-017 gets counts, not dollars.
- **Two read-only routes**, so the persistence can be inspected rather than
  trusted: `GET /thread/:id/history` and `GET /thread/:id/events?since=<seq>`.
  Both gated like everything else.

**Feature spend:** 1 392 tokens on `glm-4.7` (644 + 411 + 337). The first `/chat`
turns whose spend could be accounted for at all — which is what `usage` was for.

**What feat-006 does NOT establish:** local `wrangler dev` only; nothing measured
deployed; hibernation untested (the DO was killed with the process, not evicted
while idle with a socket open — that is feat-008).

## feat-005 — what was built

`POST /thread/:id/chat` with `{"prompt": "...", "model": "glm-4.7"}` returns
newline-delimited JSON: `start`, `text`/`thinking` deltas, `tool_call`,
`tool_result`, `done`, `error`.

- `src/stream.ts` — the `StreamFn`. Wraps `pi-ai`'s `openai-completions`
  `streamSimple`. The key arrives per call as `options.apiKey`, resolved by the
  loop from `Agent.getApiKey`; pi's own key resolution (`process.env`, `~/.pi`)
  is never reached, because neither exists here. A missing key becomes a stream
  `error` event rather than a throw — the `StreamFn` contract forbids throwing.
- `src/model.ts` — hand-declared `Model` records for `glm-4.5-air`, `glm-4.7`,
  `glm-5.2`, copied from `~/.pi/agent/models-store.json`. Hand-declared because
  pi's catalog lives on disk and there is no disk in a DO. **`cost` is all
  zeroes** — the coding plan publishes no per-token rates, so no cost number can
  be read out of this file. feat-017 has to measure spend another way.
- `src/tools/echo.ts` — the `echo` `AgentTool` (typebox schema). It takes a
  `recordCall` callback; the DO passes one that increments an `echo_calls` row
  in its own SQLite and returns the new count. **That count is the proof.** The
  model cannot see or guess it, so its appearance in the final answer means the
  tool really executed inside the DO.
- `src/wire.ts` — the NDJSON event vocabulary, written to survive into feat-006
  (rows in the `events` table) and feat-007 (WebSocket frames).
- `src/agent-thread.ts` — the DO. `chat` is a `fetch` handler, not an RPC
  method, because the body has to still be streaming when the `Response`
  returns.

Built on the `Agent` class from `@earendil-works/pi-agent-core`, as required —
not `createAgentSession`.

## ✅ The finding that gated feat-007 and feat-008 — RESOLVED

**Answer: the ~16 KB SSE blocking is an artifact of local `wrangler dev` and does
NOT reproduce on a deployed Worker. feat-007 and feat-008 need no redesign.**

The feat-005 caveat was real: under local `wrangler dev`, every text delta in a
turn arrived in the same millisecond, because the provider's SSE body reached the
Worker in ~16 KB blocks. Four measurements had already cleared every layer above
the raw provider fetch. What could not be tested was whether it was *local dev*
or *reality* — feat-003's billing gate blocked deploying the stack. That is now
answered.

A temporary `POST /probe/sse/(worker|do)` route (added `36cf911`, reverted
`1ad3e08`) raw-`fetch`ed the completions endpoint and recorded every
`reader.read()` arrival offset and byte length, grouped on a 50 ms gap — the same
threshold the original measurement used. **The local numbers were re-taken with
the same probe build**, so this is a paired same-code comparison, not
deployed-now against local-last-week.

| Run | Site | Blocks | Median block | Median gap |
|---|---|---|---|---|
| local | Worker | **3** | **15 483 B** | 11 216 ms |
| local | Durable Object | **3** | **15 471 B** | 9 258 ms |
| deployed | Worker | **116** | **201 B** | 128 ms |
| deployed | Worker (repeat) | **105** | **202 B** | 115 ms |
| deployed | Durable Object | **157** | **201 B** | 126 ms |
| deployed | Durable Object (repeat) | **191** | **201 B** | 166 ms |

Blocks ≥ 8 KB: 2–3 per local run, **zero across all four deployed runs.**

End to end through the real agent loop, same prompt, `POST /thread/:id/chat`:

| | deployed | local |
|---|---|---|
| text deltas | 101 | 101 |
| **distinct arrival timestamps** | **76** | **12** |
| first → last delta | **5870 ms** | 668 ms |

Local put 100 of 101 deltas in a single 3 ms burst. Deployed spread them across
76 moments over 5.9 s. That is token granularity, which is exactly what feat-007
needs to render incrementally and what feat-008 needs partial content to resume
from.

**What this does NOT say:** it does not identify the mechanism inside local
`workerd` that coalesces the body — not measured, not claimed. n=4 deployed runs,
one client location, `glm-4.7` only. Nothing here promises the same granularity
under load or for other providers.

**⚠️ Carry this forward: verify streaming behaviour DEPLOYED, not locally.** Local
`wrangler dev` makes a correct incremental stream look batched. Building feat-007
against local dev will look like a bug that is not there.

**Still true, and still the rule:** no faked token streaming. Chunking a finished
string on a timer would make feat-008's demo a lie about where tokens come from.
It is now also unnecessary.

**Probe cost:** 7 593 tokens across the six recorded runs (186 prompt, 7 407
completion, of which 1 701 reasoning), plus one aborted deployed run and two
`/chat` turns whose usage was not captured. No dollar figure — the z.ai coding
plan publishes no per-token rates, which is the same reason `src/model.ts` carries
`cost: 0`.

**Action item this produced:** `src/wire.ts` drops pi's per-message `usage`, which
is why `/chat` spend could not be accounted for. **Add `usage` to the `done`
event during feat-006.** feat-017 has to account for 90 runs.

## The deployed Worker is gated — read this before deploying again

Taking the measurement required `wrangler secret put ZAI_API_KEY`, which on a
public `workers.dev` subdomain would have made `POST /thread/:id/chat` an
unauthenticated, token-spending endpoint. `/spike` is the same exposure in
Cloudflare billing: `LOADER.get(null, …)` creates a **billable** Dynamic Worker
per call.

`src/auth.ts` — one shared secret in an `x-agent-secret` header, checked before
any route runs. Everything except `/health` is gated. It **fails closed**: absent
or empty `AGENT_SHARED_SECRET` returns 503 and refuses the route rather than
falling through to allow. 401 = bad caller, 503 = misconfigured deployment.
Constant-time compare. This is **not** the start of an auth system — auth is out
of scope — but feat-008 needs a deployed gate anyway.

**The ordering is the part that protected anything, and it matters next time:**

1. `wrangler secret put AGENT_SHARED_SECRET` — while the old, ungated code was
   live, which had no key and so nothing to spend.
2. `wrangler deploy` the gate.
3. Confirm the gate is closed — **before** the key exists.
4. `wrangler secret put ZAI_API_KEY`.

No version ever existed with both a working key and no gate.

**⚠️ Deploys are not atomic.** For ~3 minutes after `wrangler deploy`,
unauthenticated `/spike` returned 200 on roughly 1 request in 6 while the rest
returned 401 — *even though `wrangler deployments list` reported the new version
at 100%*. It settled to 401 on 40/40 a few minutes later. Had the order been
"deploy gate, immediately add key", that window would have been a live open
endpoint. **Set secrets before deploying code that depends on them.**

Current deployed secrets: `AGENT_SHARED_SECRET`, `ZAI_API_KEY`. Both left in
place deliberately — feat-008 needs them. The probe route was removed and
returns 404 (verified 20/20, with the secret). **There is no open endpoint.**

## What is unblocked now

**Everything.** The account is paid, so no feature is gated on plan any more.

- **feat-007 → feat-008 is the rest of M1** — WebSocket streaming, then
  hibernation/resume. feat-008 is the demo shot. This is the recommended path
  and nothing blocks it.
- **feat-004 (R2) is now possible.** Its done-criteria needs a *deployed* R2
  round-trip, which is exactly what it could not have before. The "did the
  account need a card?" question it was meant to answer is already settled: a
  card is on file for Workers Paid.
- **feat-009 (SQLite ceiling) is now possible.** It was deliberately not taken
  locally because it is tagged `[MEASUREMENT]` and becomes a resume claim, and
  local SQLite limits are not guaranteed to match production. It can now be taken
  against a deployed DO, which is where it should have been taken.
- **M3 (code mode) is unblocked** but its *dependencies* are not — feat-014 needs
  feat-013 and the whole filesystem chain. Order is unchanged.

## Decisions Made

- **No substitute for the Worker Loader**, at any point, for any reason.
- **The transcript's atomicity exception is stated, not hidden.** Write-through
  deltas buy feat-008's cursor and cost a crash window; both are written down,
  and the window is repaired on read rather than assumed away.
- **No `cost` field on the wire.** The coding plan publishes no per-token rates,
  so `usage` carries token counts only.
- **No faked token streaming.** See the finding above — now also unnecessary,
  since deployed streams really do trickle.
- **Streaming gets verified deployed, not locally.** Measured, not assumed.
- **A deployed endpoint that spends money gets its gate before it gets its key**,
  and the gate fails closed.
- **$5/mo is the project's true infrastructure floor**, not $0. Full cost
  analysis in `docs/DECISIONS.md` against rates fetched 2026-07-30.
- **Dynamic Workers have their own billing dimension** — 1,000 unique per month
  included, then $0.002 each per day. For code mode, where every isolate is a
  one-off, that is effectively per-`run_js`-call pricing.
- **`LOADER.get(null, …)` stays.** A named cached isolate would collapse many
  billable unique Dynamic Workers into one — and would falsify "fresh isolate
  per call".
- Local-first development; deploy for the demo and the final sweep only.
- No backdated commits; public repo, honest history.

## Blockers / Risks

- ~~**feat-003 — Workers Paid required.**~~ **Resolved.** Plan purchased, gate
  cleared, feat-003 `done`.
- ~~**Token streaming is block-granular under local dev.**~~ **Resolved, in our
  favour** — local-only artifact, does not reproduce deployed. The residual risk
  is now a *process* one: measuring streaming locally will mislead you.
- **Unverified, and now academic:** whether the M1 chain would deploy on the
  *free* plan. The account is paid. What *is* verified is that the agent loop and
  the `echo` tool round-trip work on the deployed Worker.
- **Deploys are not atomic** — ~3 minute window where the previous version still
  serves a share of traffic. Relevant to feat-008, which will deploy repeatedly.
- **The real cost risk is not Cloudflare.** feat-019 is 15 tasks × 2 arms × 3
  model tiers = 90 runs per sweep against GLM. Unmeasured, and the coding plan
  publishes no rates — feat-017 must record actual spend before any sweep runs
  at scale.
- ~~pi's lower layers may assume an OS~~ — **resolved**, and now exercised
  end to end.

## Next Session Startup

1. Read `AGENTS.md`.
2. Read `feature_list.json` and `progress.md`.
3. Review this handoff.
4. Run `./init.sh`.
5. Nothing to check on billing — Workers Paid is in place and M0 is closed.

## Recommended Next Step

**feat-008 — hibernation and resumable streams. This is the demo shot; record
it.**

Acceptance (T1.4): start a long turn, close the tab mid-stream, reopen. The full
response is present with **no duplicated and no missing tokens**, verified by
comparing the reassembled client text against the stored `messages` row byte for
byte.

What feat-007 already left in place, and should not be rebuilt:

1. **`ctx.acceptWebSocket` is already the accept path** and fan-out already comes
   from `ctx.getWebSockets()`. There is no in-memory socket registry to remove.
2. **`/thread/:id/events?since=<seq>` already answers the replay query** —
   verified returning exactly seq 61..86 on a finished thread.
3. **Every frame already carries `seq`**, and `attached` already reports
   `lastEventSeq`, so the client can track its cursor from the first connection.
   `public/client.html` already does.
4. **`turnInFlight` is deliberately in instance memory.** Read the comment in
   `src/agent-thread.ts` before touching it.

What is genuinely missing: a `{type:"resume", lastSeq}` client frame, the
replay-then-go-live handover, `serializeAttachment` if per-connection state is
ever needed, and **an actual eviction test**. feat-007 proved none of this and
claimed none of it.

Two traps carried forward:

- **Verify deployed, not locally.** feat-007 measured 5 deltas / 3 distinct
  arrival moments locally against 85 / 83 deployed, same code, same day.
- **Deploys are not atomic** — roughly a 3-minute window where the previous
  version still serves a share of traffic, even with `deployments list` reporting
  100%. feat-008 will deploy repeatedly.

Also still open and independent of M1: feat-004 (R2 round-trip) and feat-009
(the SQLite row ceiling, a `[MEASUREMENT]` that should be taken against a
deployed DO).
