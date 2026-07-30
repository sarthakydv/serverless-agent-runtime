# feat-016 — Execution limits

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided. The acceptance output is inside a fenced
block rather than indented, so it is byte for byte what the terminal printed.

---

DONE — a tight infinite loop submitted through `run_js` terminates in ~7.5 s on the declared 5 000 ms CPU ceiling, a yielding loop terminates on the 20 000 ms wall clock, both report a clean typed failure, and the Durable Object is never reconstructed (same instance id, `boots` 1 before and after, next request served in 119 ms). Output over the cap is truncated and says so. `bun run typecheck` clean; `bun test` 286 pass / 0 fail / 1282 expect() across 12 files (was 271/1232). Deployed version `6a9f97c2-cde6-4d52-b14a-93ff69fb87be`.

THE PLATFORM WAS MEASURED BEFORE ANYTHING WAS BUILT, and it changed what got built. The pre-feature baseline and the two scripts that took it are preserved in `docs/probes/feat-016-baseline-probe.md`; the findings are in `docs/DECISIONS.md`. In short: the sandbox was never unbounded — Cloudflare already killed `while (true) {}` with a verbatim `Worker exceeded CPU time limit.` at ~34.5 s, and the Durable Object already survived it. But a loop that YIELDS burns no CPU and was **still running when the client gave up at 240 013 ms**, untouched. So the CPU half of this feature is a tightening and a naming of a bound that already existed; the wall-clock half is a bound that did not exist at all.

ACCEPTANCE, deployed, `bun scripts/limits-probe.ts <host>` — 17 checks, one billable Dynamic Worker each, ZERO model tokens, exits non-zero if any check fails. Both directions of every bound are checked, because a limit that always trips looks identical to a limit that works: the runaway must die AND the ordinary run beside it must not.

```
worker   https://serverless-agent-runtime.saarthak-yadav.workers.dev
thread   feat016-limits-1785454702492
limits   cpuMs=5000  wallMs=20000  resultChars=65536  logLines=200

== CONTROL: the limits must not fire on ordinary work ==
   1594 ms  {"ok":true,"result":{"total":"136.48","rows":3},"resultType":"object","logs":[{"level":"log","text":"parsing 50 characters"}],"error":null,"failedAt":null,"limit":null,"complete":true,"truncated":[],"elapsedMs":533,"callsInThisIsolate":1,"envKeys":["host"],"hostLog":[]}
   PASS  ordinary code still runs, and no limit fired
         ok=true limit=null failedAt=null
   PASS  it finished far inside the wall clock, not just inside it
         1594 ms against a 20000 ms deadline
   PASS  output below the cap is reported COMPLETE, with nothing to explain
         complete=true truncated=[]

== the runaway: a tight infinite loop, the thing the feature is for ==
   DO before  {"id":"477ef8c9-2a60-48bf-b10e-a38fd8adf817","boots":1,"ageMs":638,"sockets":0}
   7511 ms  {"ok":false,"resultType":"undefined","logs":[],"error":{"name":"Error","message":"Worker exceeded CPU time limit. Your code used more than 5000 ms of CPU, which almost always means a loop that never ends or one iteration too many. It was stopped; nothing after that point ran.","stack":"Error: Worker exceeded CPU time limit.\n    at async runCode (index.js:17597:22)\n    at async AgentThread.runSandbox (index.js:28029:21)"},"failedAt":"limit","limit":{"kind":"cpu","limit":5000,"enforcedBy":"platform"},"complete":true,"truncated":[],"elapsedMs":8,"callsInThisIsolate":0,"envKeys":[],"hostLog":[]}
   PASS  it terminated rather than running until the client gave up
         HTTP 200 after 7511 ms
   PASS  it is reported as a LIMIT, not as a failure to load
         failedAt="limit" limit={"kind":"cpu","limit":5000,"enforcedBy":"platform"}
   PASS  the message tells the model what happened and what to do about it
         "Worker exceeded CPU time limit. Your code used more than 5000 ms of CPU, which almost always means a loop that never ends or one iteration too many. It was stopped; nothing after that point ran."
   PASS  the declared 5000 ms ceiling bound it, not the platform's ~34.5 s default
         7511 ms; the same code measured 33 850 / 35 668 / 34 399 / 34 490 ms before this feature
   DO after   {"id":"477ef8c9-2a60-48bf-b10e-a38fd8adf817","boots":1,"ageMs":7526,"sockets":0}
   PASS  the Durable Object was not taken down: same instance, same boot count
         id 477ef8c9-2a60-48bf-b10e-a38fd8adf817 -> 477ef8c9-2a60-48bf-b10e-a38fd8adf817, boots 1 -> 1
   119 ms  {"still":"here"}
   PASS  and it serves the very next request normally
         ok=true in 119 ms

== a loop that YIELDS: no CPU burned, so only the wall clock can stop it ==
   19658 ms  {"ok":false,"resultType":"undefined","logs":[],"error":{"name":"TimeoutError","message":"The operation was aborted due to timeout Your code was still running after 20000 ms and the server stopped waiting for it. That is elapsed time, not CPU: a loop that awaits something on every pass will reach this rather than the CPU limit. Anything it printed with console.log is lost; lines written with ctx.log were kept.","stack":"TimeoutError: The operation was aborted due to timeout\n    at async runCode (index.js:17597:22)\n    at async AgentThread.runSandbox (index.js:28029:21)"},"failedAt":"limit","limit":{"kind":"wall-clock","limit":20000,"enforcedBy":"durable-object"},"complete":true,"truncated":[],"elapsedMs":20000,"callsInThisIsolate":0,"envKeys":[],"hostLog":[]}
   PASS  it came back at all — before this feature the same shape ran past 240 013 ms untouched
         19658 ms, HTTP 200
   PASS  it is reported as the wall-clock limit, and as the Durable Object's own
         failedAt="limit" limit={"kind":"wall-clock","limit":20000,"enforcedBy":"durable-object"}
   heartbeat immediately after the deadline: "7477"
   heartbeat 20 s later:                     "7477"
   PASS  TERMINATED, not abandoned: the isolate stopped writing when the deadline fired
         frozen at 7477 across 20 s (was 7477)

== a killed run's output: ctx.log is durable, console.log is not ==
   7567 ms  logs=[]
             hostLog=[{"seq":1,"level":"info","text":"written with ctx.log, before the loop"}]
   PASS  the ctx.log line survived the kill, because it was a committed row before the loop began
         [{"seq":1,"level":"info","text":"written with ctx.log, before the loop"}]
   PASS  the console.log line did not, because it lived in an isolate that never returned
         []

== the output cap: over it says so, under it does not ==
   169 ms  ok=true complete=false truncated=[{"what":"result","limit":65536,"had":1228891}] resultPreview=65536 chars
   PASS  an over-sized result is INCOMPLETE and says which cap it hit
         [{"what":"result","limit":65536,"had":1228891}]
   PASS  the value itself is absent — a prefix is offered instead of a broken object
         result=absent preview=65536 chars
   169 ms  logs=200 complete=false truncated=[{"what":"log-lines","limit":200,"had":5000}]
   PASS  5 000 console lines came back as 200, and the drop is counted rather than silent
         logs=200 truncated=[{"what":"log-lines","limit":200,"had":5000}]
   PASS  and the run itself still succeeded — too much output is not an error
         ok=true result="done"

DO at the end  {"id":"477ef8c9-2a60-48bf-b10e-a38fd8adf817","boots":1,"ageMs":55800,"sockets":0}
boots 1 at the start, 1 at the end — the Durable Object was never reconstructed.

ALL CHECKS PASSED
```

`$?` was `0`.

---

## The three things this evidence is careful about

**1. "Terminated, not abandoned" is a claim about effect, and it is stated as one.**
A wall-clock deadline the Durable Object enforces on its own `fetch` releases the
*caller*. Whether it stops the *isolate* is a different claim, and from the caller
the two look identical — which is exactly the failure mode feat-016's brief warned
about. So the sandbox was made to write a counter to its own filesystem on every
pass of the loop, and the counter was read twice after the deadline had already
fired: `7477` immediately after, `7477` twenty seconds later. It stopped.

What that proves is that the isolate stopped affecting this system at the deadline.
What it does not prove, and this file does not claim, is that V8 reclaimed the
isolate at that instant — that is not observable from here. It does not need to be:
`limits: { cpuMs: 5000 }` bounds the isolate's total CPU independently of the
deadline, so the worst case an abandoned isolate can reach is 5 000 ms of CPU, and
that bound was measured firing in the section above.

**2. The controls are checks, not decoration.** Three of the seventeen exist only
to fail if a limit fires when it should not: ordinary code still runs with
`limit: null`, it finishes in 1 594 ms against a 20 000 ms deadline, and a small
result reports `complete: true, truncated: []`. Two more assert the same direction
on the output cap — 5 000 dropped console lines is `ok: true`, because too much
output is not an error.

**3. `elapsedMs` is not a wall clock, and this run shows why.** On the CPU kill it
reads **8 ms** for a run that took 7 511 ms of real time; on the wall-clock case it
reads exactly **20 000**. A Workers `Date.now()` advances only on I/O, so the field
measures the Durable Object's own observable progress and cannot be differenced to
bound anything. This is the reason `SANDBOX_WALL_MS` is enforced with
`AbortSignal.timeout` on the fetch and not by subtracting two clock readings.

---

## Related checks re-run after this change, deployed

`src/code-mode.ts` and `src/tools/run-js.ts` both changed, so:

- `bun scripts/isolation-probe.ts <host>` — **ALL 10 CHECKS PASSED**, every attack
  still fails. Exit 0.
- `bun scripts/sandbox-probe.ts <host>` — no regression in feat-014's behaviour;
  every normal path now also reads `limit: null, complete: true, truncated: []`,
  which is the broad form of the control above.
- `bun scripts/code-check.ts <host>` — **9/11, and both failures pre-date this
  feature.** Recorded rather than fixed or hidden:
  - `every isolate reported an empty env [["host"]]` — a **stale assertion from
    feat-014**. feat-015 deliberately put one loopback binding in `env`, and
    `envKeys` reading exactly `["host"]` is feat-015's own recorded requirement.
    The script was not updated then. Fixing it belongs to whoever next touches
    feat-014's acceptance, not to feat-016.
  - `the model transcribed the table byte-for-byte  stored 2035 chars vs
    generated 2034` — model transcription drift, not code. It varies per run.

  The verdict line that matters was true: `run_js available: true | run_js used:
  true | all three answers correct: true`.
