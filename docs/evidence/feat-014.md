# feat-014 — run_js through the Worker Loader

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

DONE — the agent solved an arithmetic-over-a-file task by WRITING CODE, and the guessing arm is shown rather than asserted. `bun run typecheck` clean; `bun test` 253 pass / 0 fail / 1099 expect() across 11 files (was 230 / 0 / 1012 across 10). Shipped version 026b4729-8679-42f9-992e-64953dbf263f. EVERY number below was taken DEPLOYED — this repo has already been bitten once by a local measurement (15483 B median SSE blocks locally vs 201 B deployed).

TOOL COUNT, RE-READ OUT OF GET /thread/:id/tools RATHER THAN WRITTEN DOWN:
  before, version 9aae53e6-210c-4659-b01a-2e41d880b895:  total 8 = 7 file + 1 other (echo)
  after,  version 026b4729-8679-42f9-992e-64953dbf263f:  total 9 = 7 file + 2 other (run_js, echo)
    read_file, write_file, edit_file, list_dir, glob, grep, delete_path, run_js, echo
It reads 9. That is the check feat-013 asked for, passed.

ACCEPTANCE — THREE ARMS, one task: write a fixed 120-row CSV of 2-decimal readings to /data/readings.csv, then report (1) the sum to 2dp, (2) how many rows exceed 50, (3) the sensor id of the largest value. Data comes from a seeded PRNG so every arm gets identical input; GROUND TRUTH IS RECOMPUTED FROM THE CONTENT IN THE write_file ARGUMENTS THE DO ACTUALLY EXECUTED, not from the generator.

  arm                                  version    tools  run_js used   total       above50   max
  no run_js at all (structural)        9aae53e6   8      -- absent     4885.49 X   56 X      sensor-084 ok
  run_js present, forbidden by prompt  026b4729   9      no            4918.44 X   58 X      sensor-084 ok
  run_js present                       026b4729   9      YES, once     6529.63 ok  69 ok     sensor-084 ok
  ground truth                                                         6529.63     69        sensor-084

THE GUESSING ARM IS SHOWN. The first arm was run BEFORE this feature was deployed, against the previous version, where run_js did not exist to be declined:

  tools   8 total = 7 file + 1 other (echo)
          run_js present: false
  + 64904ms  tool_call    read_file {"path":"/data/readings.csv"}
  + 66844ms  done         {"text":"total=4885.49 above50=56 max=sensor-084"}
  FAIL  the total is right to two decimal places  said 4885.49, truth 6529.63, off by -1644.14
  FAIL  the count above 50 is right  said 56, truth 69
  ok    the largest reading is identified  said sensor-084, truth sensor-084
  VERDICT  run_js available: false | run_js used: false | all three answers correct: false

The second arm has the tool and is told not to use it, on the shipped version:
  + 23248ms  done  {"text":"total=4918.44\nabove50=58\nmax=sensor-084"}
  FAIL  the total ... said 4918.44, truth 6529.63, off by -1611.19
  FAIL  the count above 50 ... said 58, truth 69

Both guessing arms are ~25% under the truth, in the same direction, and DISAGREE WITH EACH OTHER (4885.49 vs 4918.44, 33 apart) — which is what makes it guessing rather than a systematic error. Both got the max right; that is the one of the three questions answerable by scanning.

THE CODE ARM, shipped version:
  tools   9 total = 7 file + 2 other (run_js, echo)   run_js present: true
  + 26911ms  tool_call    read_file {"path":"/data/readings.csv"}
  + 46132ms  tool_call    run_js    {"code":"export default function(input) {...","input":"..."}
  + 46140ms  tool_result  run_js    {"ok":true,"result":"total=6529.63 above50=69 max=sensor-084",
                                     "logs":[],"error":null,"failedAt":null,"elapsedMs":7,
                                     "callsInThisIsolate":1,"envKeys":[]}
  + 47929ms  done         {"text":"total=6529.63 above50=69 max=sensor-084"}
  ok  the total is right to two decimal places  said 6529.63, truth 6529.63, off by 0.00
  ok  the count above 50 is right  said 69, truth 69
  ok  the largest reading is identified
  ok  every isolate reported callsInThisIsolate = 1  [1]
  ok  every isolate reported an empty env  [[]]
  ok  every tool call the socket showed is also in SQLite  socket 3, stored 3
  VERDICT  run_js available: true | run_js used: true | all three answers correct: true

The model wrote the code unprompted: SYSTEM_PROMPT was deliberately left untouched and says nothing about run_js or about computing rather than guessing, so the only place it learned what the tool is for is the tool's own description.

THE ONE FAILING CHECK IN THE CODE ARM IS THE CHECK WORKING: glm-4.7 prefixed the CSV with a single space (2035 stored bytes vs 2034 generated), so "the model transcribed the table byte-for-byte" failed — and ground truth was taken from the STORED content anyway, which is why all three answers still matched. A checker trusting the generator would have compared a correct answer against numbers for a file that was never written. The forbidden-arm thread transcribed byte-for-byte (2034), so both arms' parsed data was provably identical.

MEASURED DEPLOYED, ZERO MODEL TOKENS — 21 probes through POST /thread/:id/run (bun scripts/sandbox-probe.ts), the half of run_js no unit test can reach because there is no Worker Loader under bun test:
  console.log crosses the boundary  logs:[{log,"at module scope"},{log,"one 2 {\"three\":true} [4]"},{warn,"careful"},{error,"bad"}]
  a thrown error                    TypeError: rows.reduce is not a function
                                    stack: at default (user.js:3:15) / at Object.fetch (main.js:67:22)
  logs survive the throw            logs:[{log,"parsed 3 rows"}] alongside the error
  source that does not parse        SyntaxError: Unexpected end of input, failedAt:"load", callsInThisIsolate:0
  no default export                 "your code must have a default export, and it must be a function"
  the isolate's env                 {"globalKeys":[],"hasProcess":"undefined"}, envKeys:[]
  outbound fetch                    reached:false — "This worker is not permitted to access the internet
                                    via global functions like fetch()..."  (globalOutbound: null)
  state does not survive            two identical calls both returned 1; a reused isolate would read 2
  envKeys:[] and callsInThisIsolate:1 on ALL 21 probes and on every acceptance execution

The stack trace naming user.js:3 is the payoff for loading the model's source as ITS OWN MODULE rather than concatenating it into the harness — a concatenated build would offset every line by the harness's length.

FOUND BY MEASURING, THEN FIXED: on the first deployed build, `export default () => new Map([['a',1]])` returned {"ok":true,"result":{}} — JSON.stringify does NOT throw on a Map, it returns "{}". A wrong answer wearing a right one's clothes, invisible to code review, and exactly the failure feat-012/feat-013 built the whole surface to prevent. Now three branches: throws (cycle, BigInt), returns undefined (function, symbol), and serializes to "{}" with a non-Object prototype (Map, Set). Re-measured on the shipped version: {"ok":false,"error":{"name":"NotSerializable","message":"your function returned a Map, which JSON turns into an empty object, so its contents would be lost silently. Convert it first..."}}. RESIDUAL LIMIT, RECORDED NOT FIXED: a Map nested inside a returned object still vanishes quietly — {"counts":{},"n":2}, measured.

A REAL MODEL ACTS ON A SANDBOX ERROR (failure induced on purpose, stated as such): handed a broken snippet, run_js returned TypeError: rows.reduce is not a function at user.js:3:15; the model's NEXT run_js call was correct code returning "54.4136", and 6529.63/120 = 54.413583..., so it is right. One step, no hint about what was wrong. Shape of the loop, not a recovery rate — feat-018 owns that.

DECIDED, executionMode: "sequential", deliberately and at a cost. One sequential tool makes a whole pi batch sequential, so this flag only decides a batch of nothing-but-run_js calls — which in feat-014 would be SAFE to parallelise (own isolate each, no shared state, no filesystem). Taken anyway because feat-015's ctx.fs makes it mandatory and a flag that must flip from unsafe to safe later is a flag that gets forgotten; because feat-017 reads the transcript and an untanglable interleaving is a measurement nobody can trust; and because it should be a property of the surface, not of a batch's contents. Cost: several independent run_js calls in one message would not overlap. Honest edge found while asserting it — `echo` declares NO mode at all, so "every tool declares sequential" would be false; the test asserts 8 of 9 and names echo as the exception.

CORRECTION: IT RUNS JAVASCRIPT, NOT TYPESCRIPT. The Worker Loader's module types are js/cjs/text/data/json/py/wasm — there is no ts. Measured: `export default (input: string): number => input.length;` returns SyntaxError: Unexpected token ':' at failedAt:"load". No type-stripping step was added; the DOCUMENTATION moves instead. docs/ARCHITECTURE.md corrected; the tool schema tells the model plainly.

TOKENS: 17985 (no-run_js arm) + 19319 (forbidden arm) + 27455 (code arm) + 27098 (recovery turn), summed from stored done events. The 21 probes and both tool-count reads cost ZERO model tokens — that is what POST /run and GET /tools are for. Cloudflare: 42 billable Dynamic Workers, ~4% of the 1000/month allowance.

NOT ESTABLISHED: no execution limits — no timeout, no output cap, no log cap; that is feat-016 and an infinite loop has NOT been tried. No capability stubs — the sandbox reaches nothing, which is the ABSENCE of capability rather than a mediated one; feat-015 builds the mediation and feat-020 attacks it. One model, one task, one run per arm — a discriminating smoke test, not a pass rate (feat-018/019). elapsedMs 4-9ms warm, 63 and 678ms on two cold starts, NOT a claimable figure (feat-019 owns isolate cold start). Nested unserializable values still vanish quietly.
