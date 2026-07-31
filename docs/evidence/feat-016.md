# feat-016 — Execution limits

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided. The acceptance output is inside a fenced
block rather than indented, so it is byte for byte what the terminal printed.

---

DONE — a tight infinite loop submitted through `run_js` terminates in ~7.5 s on the declared 5 000 ms CPU ceiling, a yielding loop terminates on the 20 000 ms wall clock, `ctx.fs` is bounded per call and per execution, and all of it reports a clean typed failure without the Durable Object ever being reconstructed (same instance id, `boots` 1 before and after, next request served in ~120 ms). Output over the cap is truncated and says so. `bun run typecheck` clean; `bun test` 294 pass / 0 fail / 1308 expect() across 12 files (was 271/1232). Deployed version `9819222c-3790-495a-875f-393d1a03b7e2`.

THE PLATFORM WAS MEASURED BEFORE ANYTHING WAS BUILT, and it changed what got built. The pre-feature baseline and the two scripts that took it are preserved in `docs/probes/feat-016-baseline-probe.md`; the findings are in `docs/DECISIONS.md`, in three entries. In short: the sandbox was never unbounded — Cloudflare already killed `while (true) {}` with a verbatim `Worker exceeded CPU time limit.` at ~34.5 s, and the Durable Object already survived it. But a loop that YIELDS burns no CPU and was **still running when the client gave up at 240 013 ms**, untouched. So the CPU half of this feature is a tightening and a naming of a bound that already existed; the wall-clock half is a bound that did not exist at all.

ACCEPTANCE, deployed, `bun scripts/limits-probe.ts <host>` — 22 checks, one billable Dynamic Worker each, ZERO model tokens, exits non-zero if any check fails. Both directions of every bound are checked, because a limit that always trips looks identical to a limit that works: the runaway must die AND the ordinary run beside it must not.

```
worker   https://serverless-agent-runtime.saarthak-yadav.workers.dev
thread   feat016-limits-1785455845606
limits   cpuMs=5000  wallMs=20000  resultChars=65536  logLines=200
         fsCallBytes=4194304  fsRunBytes=33554432

== CONTROL: the limits must not fire on ordinary work ==
   1642 ms  {"ok":true,"result":{"total":"136.48","rows":3},"resultType":"object","logs":[{"level":"log","text":"parsing 50 characters"}],"error":null,"failedAt":null,"limit":null,"complete":true,"truncated":[],"elapsedMs":507,"callsInThisIsolate":1,"envKeys":["host"],"hostLog":[]}
   PASS  ordinary code still runs, and no limit fired
         ok=true limit=null failedAt=null
   PASS  it finished far inside the wall clock, not just inside it
         1642 ms against a 20000 ms deadline
   PASS  output below the cap is reported COMPLETE, with nothing to explain
         complete=true truncated=[]

== the runaway: a tight infinite loop, the thing the feature is for ==
   DO before  {"id":"2b77ca9a-29c7-43cf-8b32-4ce24709a19b","boots":1,"ageMs":640,"sockets":0}
   7485 ms  {"ok":false,"resultType":"undefined","logs":[],"error":{"name":"Error","message":"Worker exceeded CPU time limit. Your code used more than 5000 ms of CPU, which almost always means a loop that never ends or one iteration too many. It was stopped; nothing after that point ran.","stack":"Error: Worker exceeded CPU time limit.\n    at async runCode (index.js:17637:22)\n    at async AgentThread.runSandbox (index.js:28094:23)"},"failedAt":"limit","limit":{"kind":"cpu","limit":5000,"enforcedBy":"platform"},"complete":true,"truncated":[],"elapsedMs":8,"callsInThisIsolate":0,"envKeys":[],"hostLog":[]}
   PASS  it terminated rather than running until the client gave up
         HTTP 200 after 7485 ms
   PASS  it is reported as a LIMIT, not as a failure to load
         failedAt="limit" limit={"kind":"cpu","limit":5000,"enforcedBy":"platform"}
   PASS  the message tells the model what happened and what to do about it
         "Worker exceeded CPU time limit. Your code used more than 5000 ms of CPU, which almost always means a loop that never ends or one iteration too many. It was stopped; nothing after that point ran."
   PASS  the declared 5000 ms ceiling bound it, not the platform's ~34.5 s default
         7485 ms; the same code measured 33 850 / 35 668 / 34 399 / 34 490 ms before this feature
   DO after   {"id":"2b77ca9a-29c7-43cf-8b32-4ce24709a19b","boots":1,"ageMs":7649,"sockets":0}
   PASS  the Durable Object was not taken down: same instance, same boot count
         id 2b77ca9a-29c7-43cf-8b32-4ce24709a19b -> 2b77ca9a-29c7-43cf-8b32-4ce24709a19b, boots 1 -> 1
   148 ms  {"still":"here"}
   PASS  and it serves the very next request normally
         ok=true in 148 ms

== a loop that YIELDS: no CPU burned, so only the wall clock can stop it ==
   19661 ms  {"ok":false,"resultType":"undefined","logs":[],"error":{"name":"TimeoutError","message":"The operation was aborted due to timeout Your code was still running after 20000 ms and the server stopped waiting for it. That is elapsed time, not CPU: a loop that awaits something on every pass will reach this rather than the CPU limit. Anything it printed with console.log is lost; lines written with ctx.log were kept.","stack":"TimeoutError: The operation was aborted due to timeout\n    at async runCode (index.js:17637:22)\n    at async AgentThread.runSandbox (index.js:28094:23)"},"failedAt":"limit","limit":{"kind":"wall-clock","limit":20000,"enforcedBy":"durable-object"},"complete":true,"truncated":[],"elapsedMs":20000,"callsInThisIsolate":0,"envKeys":[],"hostLog":[]}
   PASS  it came back at all — before this feature the same shape ran past 240 013 ms untouched
         19661 ms, HTTP 200
   PASS  it is reported as the wall-clock limit, and as the Durable Object's own
         failedAt="limit" limit={"kind":"wall-clock","limit":20000,"enforcedBy":"durable-object"}
   heartbeat immediately after the deadline: "585"
   heartbeat 20 s later:                     "585"
   PASS  TERMINATED, not abandoned: the isolate stopped writing when the deadline fired
         frozen at 585 across 20 s (was 585)

== a killed run's output: ctx.log is durable, console.log is not ==
   7558 ms  logs=[]
             hostLog=[{"seq":1,"level":"info","text":"written with ctx.log, before the loop"}]
   PASS  the ctx.log line survived the kill, because it was a committed row before the loop began
         [{"seq":1,"level":"info","text":"written with ctx.log, before the loop"}]
   PASS  the console.log line did not, because it lived in an isolate that never returned
         []

== the output cap: over it says so, under it does not ==
   180 ms  ok=true complete=false truncated=[{"what":"result","limit":65536,"had":1228891}] resultPreview=65536 chars
   PASS  an over-sized result is INCOMPLETE and says which cap it hit
         [{"what":"result","limit":65536,"had":1228891}]
   PASS  the value itself is absent — a prefix is offered instead of a broken object
         result=absent preview=65536 chars
   155 ms  logs=200 complete=false truncated=[{"what":"log-lines","limit":200,"had":5000}]
   PASS  5 000 console lines came back as 200, and the drop is counted rather than silent
         logs=200 truncated=[{"what":"log-lines","limit":200,"had":5000}]
   PASS  and the run itself still succeeded — too much output is not an error
         ok=true result="done"

== the ctx.fs byte budget: per call, and per execution ==
   902 ms  {"back":"a small file","spilledSize":1048577}
   PASS  CONTROL: ordinary ctx.fs work is untouched, and a write large enough to reach R2 still succeeds
         {"back":"a small file","spilledSize":1048577}
   165 ms  {"wrote":false,"message":"writing /huge.bin is 4194305 bytes, over the 4194304-byte limit for a single ctx.fs call. Split it, or write a summary instead."}
   PASS  a single write over the 4194304-byte per-call cap is refused, with a message that says what to do
         "writing /huge.bin is 4194305 bytes, over the 4194304-byte limit for a single ctx.fs call. Split it, or write a summary instead."
   6653 ms  {"writes":16,"bytes":33554432,"refusal":"this run has already moved 33554432 bytes through ctx.fs and writing /budget-16.bin would take it past the 33554432-byte limit for one execution. This is almost always a loop that writes on every pass. Nothing was written."}
   PASS  a writing loop is stopped by the run budget rather than running until the wall clock
         16 writes, then: "this run has already moved 33554432 bytes through ctx.fs and writing /budget-16.bin would take it past the 33554432-byte limit for one execution. This is almost always a loop that writes on every pass. Nothing was written."
   PASS  ATTACK: a fresh capability object every pass did NOT refresh the allowance — total held at 33554432 bytes
         33554432 bytes written against a 33554432-byte budget, each pass having called env.host.capabilities() again
   170 ms  {"path":"/fresh.txt","size":9}
   PASS  CONTROL: the NEXT execution gets its own budget — the cap is per run, not per thread
         {"path":"/fresh.txt","size":9}

DO at the end  {"id":"2b77ca9a-29c7-43cf-8b32-4ce24709a19b","boots":1,"ageMs":64285,"sockets":0}
boots 1 at the start, 1 at the end — the Durable Object was never reconstructed.

ALL CHECKS PASSED
```

`$?` was `0`.

---

## The four things this evidence is careful about

**1. "Terminated, not abandoned" is a claim about effect, and it is stated as one.**
A wall-clock deadline the Durable Object enforces on its own `fetch` releases the
*caller*. Whether it stops the *isolate* is a different claim, and from the caller
the two look identical — which is exactly the failure mode feat-016's brief warned
about. So the sandbox was made to write a counter to its own filesystem on every
pass of the loop, and the counter was read twice after the deadline had already
fired: frozen across 20 s.

What that proves is that the isolate stopped affecting this system at the deadline.
What it does not prove, and this file does not claim, is that V8 reclaimed the
isolate at that instant — that is not observable from here. It does not need to be:
`limits: { cpuMs: 5000 }` bounds the isolate's total CPU independently of the
deadline, so the worst case an abandoned isolate can reach is 5 000 ms of CPU, and
that bound was measured firing in the section above.

**2. The `ctx.fs` budget is owned by the Durable Object, and the probe attacks
that.** `env.host.capabilities()` is callable from sandbox code as often as it
likes, and every call constructs a fresh `SandboxFs` — so a budget held by the
capability would be reset by a loop that simply asked for another one. The loop
in the section above calls `env.host.capabilities()` **on every single pass** and
still stopped at exactly 33 554 432 bytes. That is the bypass being closed over
the real RPC path, not in a unit test.

**3. The controls are checks, not decoration.** Six of the twenty-two exist only
to fail if a limit fires when it should not: ordinary code runs with `limit: null`
in 1.6 s against a 20 s deadline; a small result reports `complete: true,
truncated: []`; 5 000 dropped console lines is still `ok: true`, because too much
output is not an error; a small `ctx.fs` round trip is untouched; a 1 048 577-byte
write still reaches R2; and the **next** execution gets a full budget again.

That R2 control is load-bearing rather than tidy. feat-015's isolation probe
proves the tenant-prefixed R2 key by writing `SPILLOVER_THRESHOLD + 1` bytes from
inside the sandbox, so a per-call cap at or below 1 MiB would have deleted an
existing piece of evidence in order to add this one. `MAX_FS_CALL_BYTES` is
bounded from below by that, not chosen freely.

**4. `elapsedMs` is not a wall clock, and this run shows why.** On the CPU kill it
reads single-digit milliseconds for a run that took over seven seconds of real
time; on the wall-clock case it reads exactly **20 000**. A Workers `Date.now()`
advances only on I/O, so the field measures the Durable Object's own observable
progress and cannot be differenced to bound anything. This is the reason
`SANDBOX_WALL_MS` is enforced with `AbortSignal.timeout` on the fetch and not by
subtracting two clock readings.

---

## Related checks re-run after this change, deployed

`src/code-mode.ts`, `src/tools/run-js.ts`, `src/sandbox.ts` and
`src/agent-thread.ts` all changed, so:

- `bun scripts/isolation-probe.ts <host>` — **ALL 10 CHECKS PASSED**, every attack
  still fails, exit 0. Re-run specifically to confirm the new per-call cap did not
  break feat-015's spilled write: `/spilled.txt` is still 1 048 577 bytes at
  `storage: r2` under `tenant/<thread>/<sha256>`.
- `bun scripts/sandbox-probe.ts <host>` — no regression in feat-014's behaviour;
  every normal path now also reads `limit: null, complete: true, truncated: []`,
  which is the broad form of the controls above.
- `bun scripts/code-check.ts <host>` — **10/11, which is this script's recorded
  expected state.** The env assertion it used to fail was stale and is fixed by
  this feature (below). The one remaining failure is the one feat-014's own
  evidence file calls *"the check working"*: the model prefixed the CSV with a
  single space (2 035 stored vs 2 034 generated), ground truth is deliberately
  taken from the STORED content, and all three answers still matched. Verdict line:
  `run_js available: true | run_js used: true | all three answers correct: true`.

## The stale assertion this feature fixed

`scripts/code-check.ts` asserted `every isolate reported an empty env`
(`envKeys.length === 0`). That was written for feat-014, where the isolate's env
really was empty. feat-015 then put one loopback binding there **on purpose**, and
`envKeys` reading exactly `["host"]` became feat-015's own recorded requirement —
so the script had been failing for a reason that was not a defect.

It now asserts exactly `["host"]`. That is **stronger** than what it replaced,
not a relaxation of it:

- an empty env would now fail too, because it would mean `ctx` never reached the
  sandbox at all;
- any second key would fail, because it would mean something reached the isolate
  that `runCode` did not put there.

Re-run deployed: `ok    every isolate reported exactly one binding, ["host"]  [["host"]]`.
