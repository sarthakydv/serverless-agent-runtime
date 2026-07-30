# feat-016 — the pre-feature platform baseline (preserved source)

Why this file exists: feat-016's brief said to treat the feature as a
**measurement, not only an implementation** — to establish what Cloudflare
already does to a runaway isolate before deciding what to build on top of it.
The two scripts below ran against the deployment as it was at commit `cd9ac3a`,
version `e1569f29-1d2c-4881-8c9c-cb75b2a14432`, before `limits: { cpuMs }` or
any wall clock existed. That deployment is gone, so they cannot be re-run as
written: against the current Worker the runaway dies at 5 000 ms of CPU and the
yielding loop dies at 20 000 ms, which is the whole point of the feature.

They are preserved here rather than in a commit hash, for the same reason
`feat-009-ceiling-probe.md` is: a measurement is only worth the code that took
it.

**To reproduce:** remove `limits: { cpuMs: SANDBOX_CPU_MS }` and the
`signal: AbortSignal.timeout(SANDBOX_WALL_MS)` line from `runCode` in
`src/code-mode.ts`, deploy, poll until the old shape is serving, then run these.
Restore afterwards.

The conclusions are in `docs/DECISIONS.md` under feat-016. Neither output below
has been reflowed or elided, but note the honest caveat on round 1: it was run
through `tail -60`, so what is preserved is the tail of that run and not the
whole of it. Round 2 is complete.

---

## `baseline.ts` — round 1: does it terminate, and does the Durable Object survive?

```ts
/**
 * Baseline: what the DEPLOYED platform does to a runaway isolate today, with
 * nothing of ours bounding it. Read before deciding what feat-016 builds.
 */
import { readSharedSecret } from "/Users/njf86h/cv_projects/serverless-agent-runtime/scripts/lib/ws";

const origin = process.argv[2]!;
const thread = process.argv[3] ?? `feat016-baseline-${Date.now()}`;
const secret = await readSharedSecret();

async function post(path: string, body: unknown) {
  const t0 = Date.now();
  try {
    const r = await fetch(`${origin}${path}`, {
      method: "POST",
      headers: { "x-agent-secret": secret, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(300_000),
    });
    const text = await r.text();
    return { ms: Date.now() - t0, status: r.status, body: text };
  } catch (err) {
    return { ms: Date.now() - t0, status: null, body: `CLIENT: ${String(err)}` };
  }
}

async function get(path: string) {
  const t0 = Date.now();
  try {
    const r = await fetch(`${origin}${path}`, {
      headers: { "x-agent-secret": secret },
      signal: AbortSignal.timeout(120_000),
    });
    const text = await r.text();
    return { ms: Date.now() - t0, status: r.status, body: text };
  } catch (err) {
    return { ms: Date.now() - t0, status: null, body: `CLIENT: ${String(err)}` };
  }
}

function instanceOf(raw: string) {
  try {
    return JSON.stringify(JSON.parse(raw).instance);
  } catch {
    return raw.slice(0, 200);
  }
}

console.log(`worker  ${origin}`);
console.log(`thread  ${thread}\n`);

console.log("── control: a fast run, before anything runaway");
const control = await post(`/thread/${thread}/run`, {
  code: "export default () => ({ ok: 'fast' });",
});
console.log(`   ${control.ms} ms  HTTP ${control.status}`);
console.log(`   ${control.body}\n`);

const before = await get(`/thread/${thread}/history`);
console.log(`── DO instance BEFORE   ${instanceOf(before.body)}\n`);

console.log("── the runaway: a tight infinite loop that never yields");
const runaway = await post(`/thread/${thread}/run`, {
  code: "export default () => { while (true) {} };",
});
console.log(`   ${runaway.ms} ms  HTTP ${runaway.status}`);
console.log(`   ${runaway.body}\n`);

const after = await get(`/thread/${thread}/history`);
console.log(`── DO instance AFTER    ${instanceOf(after.body)}`);
console.log(`   (${after.ms} ms, HTTP ${after.status})\n`);

console.log("── does the DO still serve a run after that?");
const survive = await post(`/thread/${thread}/run`, {
  code: "export default () => ({ ok: 'alive' });",
});
console.log(`   ${survive.ms} ms  HTTP ${survive.status}`);
console.log(`   ${survive.body}\n`);

const after2 = await get(`/thread/${thread}/history`);
console.log(`── DO instance AFTER-2  ${instanceOf(after2.body)}`);
```

### Output — the tail of the run, as captured

```
    "callsInThisIsolate": 1,
    "envKeys": [
      "host"
    ],
    "hostLog": []
  }
}


── DO instance BEFORE   {"id":"5ddeb643-58ca-401e-b5bd-586a6c43da86","boots":1,"ageMs":941,"sockets":0}

── the runaway: a tight infinite loop that never yields
   33850 ms  HTTP 200
   {
  "thread": "feat016-baseline-1785453176433",
  "run": {
    "ok": false,
    "resultType": "undefined",
    "logs": [],
    "error": {
      "name": "Error",
      "message": "Worker exceeded CPU time limit.",
      "stack": "Error: Worker exceeded CPU time limit.\n    at async runCode (index.js:17337:22)\n    at async AgentThread.runSandbox (index.js:27862:21)"
    },
    "failedAt": "load",
    "elapsedMs": 8,
    "callsInThisIsolate": 0,
    "envKeys": [],
    "hostLog": []
  }
}


── DO instance AFTER    {"id":"5ddeb643-58ca-401e-b5bd-586a6c43da86","boots":1,"ageMs":34230,"sockets":0}
   (141 ms, HTTP 200)

── does the DO still serve a run after that?
   140 ms  HTTP 200
   {
  "thread": "feat016-baseline-1785453176433",
  "run": {
    "ok": true,
    "result": {
      "ok": "alive"
    },
    "resultType": "object",
    "logs": [],
    "error": null,
    "failedAt": null,
    "elapsedMs": 13,
    "callsInThisIsolate": 1,
    "envKeys": [
      "host"
    ],
    "hostLog": []
  }
}


── DO instance AFTER-2  {"id":"5ddeb643-58ca-401e-b5bd-586a6c43da86","boots":1,"ageMs":34651,"sockets":0}
```

---

## `baseline2.ts` — round 2: repeatability, the yielding loop, and concurrency

```ts
/**
 * Baseline round 2, deployed, still with nothing of ours bounding the isolate.
 *
 * Round 1 established that a tight `while(true){}` comes back to the DO as a
 * thrown `Worker exceeded CPU time limit.` after ~33.9 s of client wall clock,
 * and that the DO survived it. This round asks the four things that decide how
 * much feat-016 has to build:
 *
 *   1. is that ~33.9 s repeatable, or was it one sample of something noisy?
 *   2. does a killed run still carry its `ctx.log` rows, and lose its
 *      in-isolate `console.log` lines? (the distinction feat-015 built and
 *      could not yet demonstrate)
 *   3. does a loop that YIELDS get bounded at all? A CPU-time limit is not a
 *      wall-clock limit, and this is the case where they differ.
 *   4. do concurrent runaways degrade the DO, which is what "abandoned but
 *      still burning" would look like from here.
 */
import { readSharedSecret } from "/Users/njf86h/cv_projects/serverless-agent-runtime/scripts/lib/ws";

const origin = process.argv[2]!;
const thread = process.argv[3] ?? `feat016-baseline2-${Date.now()}`;
const secret = await readSharedSecret();

async function run(code: string, timeoutMs = 300_000) {
  const t0 = Date.now();
  try {
    const r = await fetch(`${origin}/thread/${thread}/run`, {
      method: "POST",
      headers: { "x-agent-secret": secret, "content-type": "application/json" },
      body: JSON.stringify({ code }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await r.text();
    let parsed: any;
    try {
      parsed = JSON.parse(text).run;
    } catch {
      parsed = { unparsed: text.slice(0, 300) };
    }
    return { ms: Date.now() - t0, status: r.status, run: parsed };
  } catch (err) {
    return { ms: Date.now() - t0, status: null, run: { client: String(err) } };
  }
}

async function instance() {
  const r = await fetch(`${origin}/thread/${thread}/history`, {
    headers: { "x-agent-secret": secret },
  });
  return (await r.json() as any).instance;
}

const RUNAWAY = "export default () => { while (true) {} };";

console.log(`worker  ${origin}`);
console.log(`thread  ${thread}\n`);

console.log("=== 1. is the CPU kill repeatable? three tight infinite loops ===");
for (let i = 1; i <= 3; i++) {
  const r = await run(RUNAWAY);
  console.log(
    `   run ${i}: client ${r.ms} ms  HTTP ${r.status}  ` +
      `DO-measured elapsedMs ${r.run?.elapsedMs}  failedAt ${JSON.stringify(r.run?.failedAt)}`,
  );
  console.log(`           error ${JSON.stringify(r.run?.error?.message)}`);
}
console.log("");

console.log("=== 2. a killed run's logs: ctx.log rows vs in-isolate console.log ===");
const logged = await run(
  "export default async (input, ctx) => {\n" +
    "  console.log('console line, before the loop');\n" +
    "  await ctx.log.info('ctx.log line, before the loop');\n" +
    "  while (true) {}\n" +
    "};",
);
console.log(`   client ${logged.ms} ms  HTTP ${logged.status}`);
console.log(`   logs     ${JSON.stringify(logged.run?.logs)}`);
console.log(`   hostLog  ${JSON.stringify(logged.run?.hostLog)}`);
console.log(`   error    ${JSON.stringify(logged.run?.error?.message)}`);
console.log("");

console.log("=== 3. a loop that YIELDS — no CPU burned, unbounded wall clock ===");
const yielding = await run(
  "export default async () => {\n" +
    "  let n = 0;\n" +
    "  for (;;) { await new Promise((r) => setTimeout(r, 50)); n++; }\n" +
    "};",
  240_000,
);
console.log(`   client ${yielding.ms} ms  HTTP ${yielding.status}`);
console.log(`   ${JSON.stringify(yielding.run).slice(0, 600)}`);
console.log("");

console.log("=== 4. five concurrent runaways, and what the DO does during them ===");
const before = await instance();
console.log(`   instance before  ${JSON.stringify(before)}`);
const t0 = Date.now();
const fleet = Promise.all([1, 2, 3, 4, 5].map(() => run(RUNAWAY)));
// A control run fired while all five are in flight.
const during = await run("export default () => ({ ok: 'during' });");
console.log(`   control DURING the five: ${during.ms} ms  ${JSON.stringify(during.run?.result)}`);
const results = await fleet;
console.log(`   five finished after ${Date.now() - t0} ms; each: ${results.map((r) => r.ms).join(", ")}`);
console.log(`   each error: ${JSON.stringify(results.map((r) => r.run?.error?.message))}`);
const after = await run("export default () => ({ ok: 'after' });");
console.log(`   control AFTER the five:  ${after.ms} ms  ${JSON.stringify(after.run?.result)}`);
console.log(`   instance after   ${JSON.stringify(await instance())}`);
```

### Output, complete

```
worker  https://serverless-agent-runtime.saarthak-yadav.workers.dev
thread  feat016-baseline2-1785453375109

=== 1. is the CPU kill repeatable? three tight infinite loops ===
   run 1: client 35668 ms  HTTP 200  DO-measured elapsedMs 530  failedAt "load"
           error "Worker exceeded CPU time limit."
   run 2: client 34399 ms  HTTP 200  DO-measured elapsedMs 13  failedAt "load"
           error "Worker exceeded CPU time limit."
   run 3: client 34490 ms  HTTP 200  DO-measured elapsedMs 15  failedAt "load"
           error "Worker exceeded CPU time limit."

=== 2. a killed run's logs: ctx.log rows vs in-isolate console.log ===
   client 34315 ms  HTTP 200
   logs     []
   hostLog  [{"seq":1,"level":"info","text":"ctx.log line, before the loop"}]
   error    "Worker exceeded CPU time limit."

=== 3. a loop that YIELDS — no CPU burned, unbounded wall clock ===
   client 240013 ms  HTTP null
   {"client":"TimeoutError: The operation timed out."}

=== 4. five concurrent runaways, and what the DO does during them ===
   instance before  {"id":"b81c6bdb-b53c-477e-8933-130c556ef4f4","boots":1,"ageMs":378147,"sockets":0}
   control DURING the five: 102831 ms  {"ok":"during"}
   five finished after 102832 ms; each: 34357, 34359, 68564, 102829, 34358
   each error: ["Worker exceeded CPU time limit.","Dynamic worker concurrency limit exceeded: each request may have up to 4 concurrent dynamic worker invocations. Wait for one to finish before starting another.","Worker exceeded CPU time limit.","Worker exceeded CPU time limit.","Dynamic worker concurrency limit exceeded: each request may have up to 4 concurrent dynamic worker invocations. Wait for one to finish before starting another."]
   control AFTER the five:  122 ms  {"ok":"after"}
   instance after   {"id":"b81c6bdb-b53c-477e-8933-130c556ef4f4","boots":1,"ageMs":480882,"sockets":0}
```
