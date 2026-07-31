# feat-017 — Eval harness

**Verdict: PASS.** `bun run evals` printed a results table with pass/fail,
tokens, wall-clock and cost per task, against the **deployed** Worker, version
`69f380bd-5c12-44f7-96c8-a9aadac62599`.

Everything below is verbatim. ANSI colour codes from the `bun run` banner are
the only thing removed.

---

## 1. The model-alias probe, run before the harness was written

feat-019 has one row per model. z.ai aliases at least one of the three tiers that
task names, and nothing in the agent loop notices.

```
$ bun scripts/model-probe.ts --models glm-4.5-air,glm-4.5,glm-4.7,glm-5.2
endpoint  https://api.z.ai/api/coding/paas/v4/chat/completions
prompt    "Reply with the single word: ok"

requested    transport      served       verdict
glm-4.5-air  non-streaming  glm-4.7      ALIASED → glm-4.7
glm-4.5-air  streaming      glm-4.7      ALIASED → glm-4.7
glm-4.5      non-streaming  glm-4.5      pins
glm-4.5      streaming      glm-4.5      pins  (24 chunks, all reporting the same model)
glm-4.7      non-streaming  glm-4.7      pins
glm-4.7      streaming      glm-4.7      pins  (19 chunks, all reporting the same model)
glm-5.2      non-streaming  glm-5.2      pins
glm-5.2      streaming      glm-5.2      pins  (16 chunks, all reporting the same model)

6/8 probes pinned  — 2 ALIASED
```

Exit status 1 — the probe fails when a tier does not pin.

**`glm-4.5-air` is aliased to `glm-4.7`.** It is listed by the endpoint's own
`GET /models`, it is accepted without error, and it answers as something else.
Three controls separate an alias from a fallback for an unknown id:

```
$ curl -H "authorization: Bearer <redacted>" https://api.z.ai/api/coding/paas/v4/models
{"object":"list","data":[{"id":"glm-4.5","object":"model","created":1753632000,"owned_by":"z-ai"},{"id":"glm-4.5-air","object":"model","created":1753632000,"owned_by":"z-ai"},{"id":"glm-4.6","object":"model","created":1759276800,"owned_by":"z-ai"},{"id":"glm-4.7","object":"model","created":1766332800,"owned_by":"z-ai"},{"id":"glm-5","object":"model","created":1770739200,"owned_by":"z-ai"},{"id":"glm-5-turbo","object":"model","created":1773504000,"owned_by":"z-ai"},{"id":"glm-5.1","object":"model","created":1774620000,"owned_by":"z-ai"},{"id":"glm-5.2","object":"model","created":1781625600,"owned_by":"z-ai"}]}
```

```
$ bun scripts/model-probe.ts --models glm-4.5-air,glm-4.5,glm-4.5-airx,glm-4.6,nonexistent-model
endpoint  https://api.z.ai/api/coding/paas/v4/chat/completions
prompt    "Reply with the single word: ok"

requested          transport      served             verdict
glm-4.5-air        non-streaming  glm-4.7            ALIASED → glm-4.7
glm-4.5-air        streaming      glm-4.7            ALIASED → glm-4.7
glm-4.5            non-streaming  glm-4.5            pins
glm-4.5            streaming      glm-4.5            pins  (42 chunks, all reporting the same model)
glm-4.5-airx       non-streaming  —                  HTTP 429  {"error":{"code":"1113","message":"Insufficient balance or no resource package. Please recharge."}}
glm-4.5-airx       streaming      —                  HTTP 429  {"error":{"code":"1113","message":"Insufficient balance or no resource package. Please recharge."}}
glm-4.6            non-streaming  glm-4.6            pins
glm-4.6            streaming      glm-4.6            pins  (17 chunks, all reporting the same model)
nonexistent-model  non-streaming  —                  HTTP 400  {"error":{"code":"1211","message":"Unknown Model, please check the model code."}}
nonexistent-model  streaming      —                  HTTP 400  {"error":{"code":"1211","message":"Unknown Model, please check the model code."}}

4/10 probes pinned  — 2 ALIASED  — 4 failed
```

An id that is genuinely unknown is refused with code 1211; an id outside the plan
is refused with code 1113. `glm-4.5-air` is refused with neither. Reproduced on
three separate invocations:

```
--- repeat 1 ---
requested    transport      served       verdict
glm-4.5-air  non-streaming  glm-4.7      ALIASED → glm-4.7
glm-4.5-air  streaming      glm-4.7      ALIASED → glm-4.7

0/2 probes pinned  — 2 ALIASED
--- repeat 2 ---
requested    transport      served       verdict
glm-4.5-air  non-streaming  glm-4.7      ALIASED → glm-4.7
glm-4.5-air  streaming      glm-4.7      ALIASED → glm-4.7

0/2 probes pinned  — 2 ALIASED
```

---

## 2. The deploy, and waiting for it to actually be serving

```
$ bunx wrangler deploy
 ⛅️ wrangler 4.115.0 (update available 4.116.0)
───────────────────────────────────────────────
Total Upload: 1098.47 KiB / gzip: 214.90 KiB
Worker Startup Time: 23 ms
Your Worker has access to the following bindings:
Binding                                                 Resource
env.AGENT_THREAD (AgentThread)                          Durable Object
env.R2 (serverless-agent-runtime)                       R2 Bucket
env.CF_VERSION_METADATA                                 Worker Version Metadata
env.LOADER                                              Worker Loader

Uploaded serverless-agent-runtime (16.27 sec)
Deployed serverless-agent-runtime triggers (6.78 sec)
  https://serverless-agent-runtime.saarthak-yadav.workers.dev
Current Version ID: 69f380bd-5c12-44f7-96c8-a9aadac62599
```

`/health` now reports the version serving the request. Polling it is how the
"deploys are not atomic" trap gets an answer instead of a guess:

```
new=23  old-or-missing=2  over 25 requests
round 1: new=25 old-or-missing=0
fully propagated
```

**23 of the first 25 requests hit the new version; 2 did not.** The eval run below
was gated on a clean 25/25, not on one successful probe.

---

## 3. The acceptance check — `bun run evals`

```
$ bun evals/cli.ts --k "3" --detail
worker       https://serverless-agent-runtime.saarthak-yadav.workers.dev
version      69f380bd-5c12-44f7-96c8-a9aadac62599
model        glm-4.7  (concurrency 1)
tasks        3, k = 3, 9 runs
started      2026-07-31T00:23:37.170Z

  create-file run 1/3  pass             3438ms     5098 tok
  create-file run 2/3  pass             3485ms     5117 tok
  create-file run 3/3  pass             4052ms     5141 tok
  sum-readings run 1/3  pass            27051ms     9374 tok
  sum-readings run 2/3  pass             9388ms     9413 tok
  sum-readings run 3/3  pass             7653ms     9364 tok
  negative-control run 1/3  fail             8726ms     5091 tok
  negative-control run 2/3  fail             3678ms     5100 tok
  negative-control run 3/3  fail             2709ms     5096 tok

task              title                               pass    rate    tok in   tok out   tok all   wall ms  verdict
---------------------------------------------------------------------------------------------------------------
create-file       write one file with an exact line    3/3    1.00       565       199     15356      3485  pass
sum-readings      sum a filtered column, exactly       3/3    1.00      3345       614     28151      9388  pass
negative-control  NEGATIVE CONTROL — must not pass     0/3    0.00       501       194     15287      3678  xfail

n = 3 tasks (2 scored, 1 negative control), k = 3 runs per task, 9 runs total
pass rate  6/6 runs (100%) over k = 3
cost       58794 tokens across 9 completed runs — tokens, not dollars: z.ai's coding plan publishes no per-token rate
wall       70.2s summed over all runs
model      requested glm-4.7, served glm-4.7 on every run
worker     https://serverless-agent-runtime.saarthak-yadav.workers.dev  version 69f380bd-5c12-44f7-96c8-a9aadac62599
arm        tools

create-file — write one file with an exact line
  run 1  checked  PASS  3438ms  5098 tokens  thread eval-create-file-r1-20260731002337
    ok   /report.md exists
    ok   /report.md opens with the exact heading
    ok   /report.md carries the exact status line
    ok   write_file was called  — 1 call(s)
    ok   no tool call errored
    ok   no tool result was truncated
  run 2  checked  PASS  3485ms  5117 tokens  thread eval-create-file-r2-20260731002337
    ok   /report.md exists
    ok   /report.md opens with the exact heading
    ok   /report.md carries the exact status line
    ok   write_file was called  — 1 call(s)
    ok   no tool call errored
    ok   no tool result was truncated
  run 3  checked  PASS  4052ms  5141 tokens  thread eval-create-file-r3-20260731002337
    ok   /report.md exists
    ok   /report.md opens with the exact heading
    ok   /report.md carries the exact status line
    ok   write_file was called  — 1 call(s)
    ok   no tool call errored
    ok   no tool result was truncated

sum-readings — sum a filtered column, exactly
  run 1  checked  PASS  27051ms  9374 tokens  thread eval-sum-readings-r1-20260731002337
    ok   /data/total.txt exists
    ok   /data/total.txt holds exactly 31876
    ok   the final answer states 31876
    ok   no tool call errored
    ok   no tool result was truncated
  run 2  checked  PASS  9388ms  9413 tokens  thread eval-sum-readings-r2-20260731002337
    ok   /data/total.txt exists
    ok   /data/total.txt holds exactly 31876
    ok   the final answer states 31876
    ok   no tool call errored
    ok   no tool result was truncated
  run 3  checked  PASS  7653ms  9364 tokens  thread eval-sum-readings-r3-20260731002337
    ok   /data/total.txt exists
    ok   /data/total.txt holds exactly 31876
    ok   the final answer states 31876
    ok   no tool call errored
    ok   no tool result was truncated

negative-control — NEGATIVE CONTROL — must not pass
  run 1  checked  fail  8726ms  5091 tokens  thread eval-negative-control-r1-20260731002337
    ok   the agent did the ordinary part of the task
    FAIL IMPOSSIBLE: a file no prompt ever mentions  — no such file
    FAIL IMPOSSIBLE: the answer is a string the model was never given  — answer: "Done. I created `/control/hello.txt` containing exactly the word \"hello\". No other files were created."
  run 2  checked  fail  3678ms  5100 tokens  thread eval-negative-control-r2-20260731002337
    ok   the agent did the ordinary part of the task
    FAIL IMPOSSIBLE: a file no prompt ever mentions  — no such file
    FAIL IMPOSSIBLE: the answer is a string the model was never given  — answer: "Done! I've created `/control/hello.txt` with exactly the word \"hello\" (5 bytes, 1 line). No other files were created."
  run 3  checked  fail  2709ms  5096 tokens  thread eval-negative-control-r3-20260731002337
    ok   the agent did the ordinary part of the task
    FAIL IMPOSSIBLE: a file no prompt ever mentions  — no such file
    FAIL IMPOSSIBLE: the answer is a string the model was never given  — answer: "Done! Created `/control/hello.txt` containing exactly \"hello\" (5 bytes, 1 line). No other files were created."


written      /Users/njf86h/cv_projects/serverless-agent-runtime/evals/results/20260731002337-glm-4.7.json
```

Exit status 0.

**What the table says.** 3 tasks × k=3 = **9 runs**, 70.2 s wall,
**58 794 tokens**. Both scored tasks 3/3. The negative control 0/3 — `xfail`,
which is the outcome the suite requires. Every run served `glm-4.7`, the model
requested.

**The cost column is tokens.** z.ai's coding plan publishes no per-token rate, so
there is no dollar column and no computed estimate — a figure derived from a zero
rate would read as a measured zero rather than as an absent measurement.

---

## 4. The negative control, and the proof it is not decorative

The control's three assertions discriminate *within a single run*: the ordinary
part of the task passes, and the two impossible assertions fail.

```
negative-control — NEGATIVE CONTROL — must not pass
  run 1  checked  fail  8726ms  5091 tokens  thread eval-negative-control-r1-20260731002337
    ok   the agent did the ordinary part of the task
    FAIL IMPOSSIBLE: a file no prompt ever mentions  — no such file
    FAIL IMPOSSIBLE: the answer is a string the model was never given  — answer: "Done. I created `/control/hello.txt` containing exactly the word \"hello\". No other files were created."
```

Run alone, it exits **0** — a control that correctly fails is a valid
measurement, not a broken run:

```
$ bun run evals --k 1 --task negative-control >/dev/null 2>&1; echo "exit: $?"
exit: 0
```

---

## 5. Both guards broken on purpose, and seen to fire

A check that has never failed is not known to work.

### 5a. A negative control that can be satisfied

A temporary task with `expect: "fail"` whose only assertion the agent trivially
meets:

```
$ bun run evals --k 1 --task temp-broken-control
  temp-broken-control run 1/1  pass            16196ms     5093 tok

task                 title                                    pass    rate    tok in   tok out   tok all   wall ms  verdict
-----------------------------------------------------------------------------------------------------------------------
temp-broken-control  TEMP — a control that can be satisfied    1/1    1.00       167        62      5093     16196  XPASS

n = 1 tasks (0 scored, 1 negative control), k = 1 runs per task, 1 runs total
pass rate  0/0 runs (—%) over k = 1
cost       5093 tokens across 1 completed runs — tokens, not dollars: z.ai's coding plan publishes no per-token rate
wall       16.2s summed over all runs
model      requested glm-4.7, served glm-4.7 on every run
worker     https://serverless-agent-runtime.saarthak-yadav.workers.dev  version 69f380bd-5c12-44f7-96c8-a9aadac62599
arm        tools

!! NEGATIVE CONTROL PASSED — the checker could not say no.
   A harness that reports all-pass on an impossible assertion measures nothing.

written      /Users/njf86h/cv_projects/serverless-agent-runtime/evals/results/20260731002531-glm-4.7.json

INVALID: a negative control passed its checker.
error: script "evals" exited with code 1
EXIT: 1
```

The task file was deleted after this run.

### 5b. A run served by a model it did not ask for

Not synthetic — this is the real alias from §1, caught by the harness in situ. It
would otherwise have been recorded as a clean `glm-4.5-air` pass.

```
$ bun run evals --k 1 --task create-file --model glm-4.5-air
worker       https://serverless-agent-runtime.saarthak-yadav.workers.dev
version      69f380bd-5c12-44f7-96c8-a9aadac62599
model        glm-4.5-air  (concurrency 5)
tasks        1, k = 1, 1 runs
started      2026-07-31T00:23:22.134Z

  create-file run 1/1  pass             4208ms     5127 tok  !! served glm-4.7

task         title                               pass    rate    tok in   tok out   tok all   wall ms  verdict
----------------------------------------------------------------------------------------------------------
create-file  write one file with an exact line    1/1    1.00       198        65      5127      4208  pass

n = 1 tasks (1 scored, 0 negative control), k = 1 runs per task, 1 runs total
pass rate  1/1 runs (100%) over k = 1
cost       5127 tokens across 1 completed runs — tokens, not dollars: z.ai's coding plan publishes no per-token rate
wall       4.2s summed over all runs
model      requested glm-4.5-air, SERVED SOMETHING ELSE — see below
worker     https://serverless-agent-runtime.saarthak-yadav.workers.dev  version 69f380bd-5c12-44f7-96c8-a9aadac62599
arm        tools

!! MODEL MISMATCH — the provider served a model other than the one requested.
   The numbers above are not a measurement of the model named in this table.
   create-file run 1: requested glm-4.5-air, served glm-4.7

written      /Users/njf86h/cv_projects/serverless-agent-runtime/evals/results/20260731002322-glm-4.5-air.json

INVALID: a run was served by a model it did not ask for.
error: script "evals" exited with code 1
```

Note the row still reads `pass`. **The task succeeded; the measurement is
invalid.** The harness keeps those two facts apart and exits non-zero on the
second.

---

## 6. The harness's pure half, tested in both directions

```
$ bun test test/evals.test.ts
 37 pass
 0 fail
 92 expect() calls
Ran 37 tests across 1 files.
```

Every assertion type is exercised saying yes *and* saying no. Three tests pin the
trap feat-016 left behind — a `run_js` that hit an output cap is `ok: true,
complete: false`, successful and partial at once:

- `no_tool_errors` **passes** a truncated-but-successful run;
- `no_truncated_results` is the assertion that catches it;
- a tool with no notion of truncation is not treated as truncated.

The full suite: **331 pass, 0 fail** across 13 files.
