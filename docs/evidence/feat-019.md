# feat-019 — Constrained vs open-ended: the headline comparison

**Verdict: PASS — and the hypothesis is not supported.** Two tool surfaces, the
same fifteen tasks, three model tiers, `k = 6`: **540 runs** against the
**deployed** Worker, version `9efdd436-f27f-482a-a54c-0f4658297450`. All six
cells exited 0, every run was served by the model it asked for, and the negative
control held at `xfail` in all six.

```
model         arm        pass    rate  turn-failed   med wall     tokens
glm-4.7       tools     65/84    0.77            1    19931ms     960019
glm-4.7       code      69/84    0.82            0    19343ms     379371
glm-5-turbo   tools     73/84    0.87            1     6554ms    1046288
glm-5-turbo   code      75/84    0.89            0     4497ms     409198
glm-5.2       tools     77/84    0.92            0    13881ms    1057133
glm-5.2       code      79/84    0.94            0    11091ms     397128
```

**Arm B — `run_js` alone over the raw `ctx.fs` API — was nominally ahead on all
three tiers, and every difference is inside the noise.** Sign test per model:
p = 0.7266, 1.0000, 1.0000. The noise band is 4 tasks; the largest arm
difference is 2 tasks net. **The finding is that the two arms performed the
same**, and that arm B did it for 2.5–2.6× fewer tokens.

T4.3 asked for the real numbers whether or not they support the hypothesis.
They do not, and nothing was re-run to improve them.

Everything below is verbatim. ANSI colour codes from the `bun run` banner are
the only thing removed.

---

## 1. Before anything was spent: the model tiers, re-probed

T4.3 names `glm-4.5-air`, `glm-4.7` and `glm-5.2`. feat-017 measured that z.ai
answers `glm-4.5-air` with `glm-4.7`. That was re-confirmed on the morning of
this sweep, because a row labelled with a model that never ran is a wrong claim.

```
$ bun scripts/model-probe.ts --models glm-4.5-air,glm-4.5,glm-4.7,glm-5.2
endpoint  https://api.z.ai/api/coding/paas/v4/chat/completions
prompt    "Reply with the single word: ok"

requested    transport      served       verdict
glm-4.5-air  non-streaming  glm-4.7      ALIASED → glm-4.7
glm-4.5-air  streaming      glm-4.7      ALIASED → glm-4.7
glm-4.5      non-streaming  glm-4.5      pins
glm-4.5      streaming      glm-4.5      pins  (49 chunks, all reporting the same model)
glm-4.7      non-streaming  glm-4.7      pins
glm-4.7      streaming      glm-4.7      pins  (25 chunks, all reporting the same model)
glm-5.2      non-streaming  glm-5.2      pins
glm-5.2      streaming      glm-5.2      pins  (17 chunks, all reporting the same model)

6/8 probes pinned  — 2 ALIASED
```

`glm-5-turbo` replaced `glm-4.5-air`. The coding plan supports `glm-4.7`,
`glm-5-turbo` and `glm-5.2` on every plan level, and all three pin:

```
$ bun scripts/model-probe.ts --models glm-4.7,glm-5-turbo,glm-5.2
requested    transport      served       verdict
glm-4.7      non-streaming  glm-4.7      pins
glm-4.7      streaming      glm-4.7      pins  (20 chunks, all reporting the same model)
glm-5-turbo  non-streaming  glm-5-turbo  pins
glm-5-turbo  streaming      glm-5-turbo  pins  (17 chunks, all reporting the same model)
glm-5.2      non-streaming  glm-5.2      pins
glm-5.2      streaming      glm-5.2      pins  (17 chunks, all reporting the same model)

6/6 probes pinned
```

`glm-4.5` was the other candidate and was rejected because pi's model store
carries no entry for it, so its `contextWindow` and `maxTokens` would have had
to be invented. The one thing measured about it before it was dropped:

```
max_tokens=98304   HTTP 200
max_tokens=98305   HTTP 200
max_tokens=131072  HTTP 200
max_tokens=131073  HTTP 400  {"error":{"code":"1210","message":"The max_tokens parameter is illegal.：限制数值范围[1,131072]"}}
max_tokens=200000  HTTP 400  {"error":{"code":"1210","message":"The max_tokens parameter is illegal.：限制数值范围[1,131072]"}}
```

---

## 2. The two surfaces, read off the deployed Worker

Not asserted from the source — read out of the running Durable Object, the same
way feat-013 counted the tools.

```
$ curl -s "$W/thread/feat019-surface/tools" | jq "{arm, total: .registry.total, fileTools: .registry.fileTools, other: .registry.other, names: [.registry.tools[].name]}"
{
  "arm": "tools",
  "total": 9,
  "fileTools": 7,
  "other": [
    "run_js",
    "echo"
  ],
  "names": [
    "read_file",
    "write_file",
    "edit_file",
    "list_dir",
    "glob",
    "grep",
    "delete_path",
    "run_js",
    "echo"
  ]
}

$ curl -s "$W/thread/feat019-surface-b/tools?arm=code" | jq ...
{
  "arm": "code",
  "total": 1,
  "fileTools": 0,
  "other": [
    "run_js"
  ],
  "names": [
    "run_js"
  ]
}

$ curl -s "$W/thread/feat019-surface-c/tools?arm=tool"
{
  "error": "unknown arm \"tool\"; known: tools, code"
}
```

`total: 9` against `total: 1` is the whole of the independent variable.

---

## 3. ⚠️ The first sweep, which was thrown away

The first attempt ran the three models as three parallel processes, on the
theory that z.ai's concurrency limits are per model. They are not.

```
glm-5.2   arm A (concurrency 10, the published limit):  13 pass · 3 fail · 59 TURN-FAILED
   create-file run 1  turn-failed  error: 429: {"code":"1302","message":"Rate limit reached for requests"}
   create-file run 3  turn-failed  error: 429: {"code":"1302","message":"Rate limit reached for requests"}
   sum-readings run 1 turn-failed  error: 429: {"code":"1302","message":"Rate limit reached for requests"}
   ... 59 of 75 runs

glm-4.7      arm A (concurrency 1):   5 pass ·  8 TURN-FAILED in its first 13 runs
glm-5-turbo  arm A (concurrency 1):   8 pass · 26 TURN-FAILED in its first 34 runs
```

The last two lines are the finding: both were running **one** turn at a time and
could not have been affected by `glm-5.2` if the budget were per model. It is an
**account** budget. Every run was discarded and the limit was then measured:

```
$ bun scripts/concurrency-probe.ts --levels 1,2,3,4,6,8,10 --reps 3
model     glm-5.2
level  sent    ok   429  other  verdict
    1     3     3     0      0  clean
    2     6     6     0      0  clean
    3     9     9     0      0  clean
    4    12    12     0      0  clean
    6    18    18     0      0  clean
    8    24    24     0      0  clean
   10    30    28     2      0  LIMITED  {"error":{"code":"1302","message":"Rate limit reached for requests"}}

highest level with zero 429s across all 3 reps: 8
```

`glm-4.7` and `glm-5-turbo` were both clean at levels 1, 2, 4 and 6 — so the
published `glm-4.7 = 1` is wrong too, in the opposite direction. The real sweep
ran at **concurrency 4, one model at a time**.

---

## 4. Isolate cold start, and end-to-end turn latency

Payload `export default () => 1` — no `ctx` calls, nothing to compute, so
whatever it costs is the floor.

```
$ bun scripts/latency-probe.ts --n 20 --models glm-4.7,glm-5-turbo,glm-5.2
worker   https://serverless-agent-runtime.saarthak-yadav.workers.dev
version  9efdd436-f27f-482a-a54c-0f4658297450
n        20 per condition
payload  "export default () => 1"

── isolate cold start ──────────────────────────────────────────────

cold thread  DO-reported elapsed   n= 20  min   507  median   605  p90   927  max    972  mean   642  (ms)
cold thread  HTTP round trip       n= 20  min  1445  median  1680  p90  1912  max   3188  mean  1759  (ms)
warm thread  DO-reported elapsed   n= 20  min    13  median    17  p90    26  max     29  mean    18  (ms)
warm thread  HTTP round trip       n= 20  min   137  median   149  p90   163  max    175  mean   149  (ms)

every call reported callsInThisIsolate = 1, so every isolate above was created for it

── end-to-end turn latency (one turn, no tool call) ─────────────────

glm-4.7  prompt → done             n=  5  min   976  median  2006  p90  3331  max   3331  mean  2182  (ms)
                                  served glm-4.7 
glm-5-turbo  prompt → done         n=  5  min   842  median  1095  p90  3812  max   3812  mean  1548  (ms)
                                  served glm-5-turbo 
glm-5.2  prompt → done             n=  5  min  3526  median  4020  p90 10141  max 10141  mean  6257  (ms)
                                  served glm-5.2
```

**17 ms is the number to quote**: on a warm Durable Object, creating a fresh V8
isolate, running code in it and getting the answer back has a median cost of
17 ms. 605 ms is the cold-thread figure and includes constructing the Durable
Object; it is paid once per thread, not per call.

---

## 5. The six cells, verbatim

Each cell is `bun evals/cli.ts --k 6 --arm <arm> --model <model> --detail`
against the deployed Worker. The per-run lines and the summary table are
reproduced in full below. The per-assertion `--detail` sections run to about
2 700 lines in total; the failing assertions from them are quoted verbatim in
section 7, which is where they are load-bearing.

### `glm-4.7` — arm A (curated tools)

```
$ bun evals/cli.ts --k 6 --arm tools --model glm-4.7 --detail
worker       https://serverless-agent-runtime.saarthak-yadav.workers.dev
version      9efdd436-f27f-482a-a54c-0f4658297450
model        glm-4.7  (concurrency 4)
arm          tools
tasks        15, k = 6, 90 runs
started      2026-07-31T07:28:45.681Z

  tools/create-file run 2/6  pass             6060ms     5132 tok
  tools/create-file run 1/6  pass             6206ms     5140 tok
  tools/create-file run 3/6  pass             7104ms     5126 tok
  tools/create-file run 4/6  pass             8697ms     5133 tok
  tools/create-file run 6/6  pass             8002ms     5128 tok
  tools/create-file run 5/6  pass             7325ms     5123 tok
  tools/sum-readings run 2/6  pass            16488ms     9348 tok
  tools/sum-readings run 1/6  pass            17458ms     9507 tok
  tools/sum-readings run 4/6  fail             8370ms     9148 tok
  tools/sum-readings run 3/6  pass            10356ms     9369 tok
  tools/sum-readings run 6/6  pass            57662ms     9411 tok
  tools/sum-readings run 5/6  pass            58321ms     9406 tok
  tools/rename-across-files run 1/6  pass            84152ms    17634 tok
  tools/rename-across-files run 2/6  pass            85696ms    24937 tok
  tools/rename-across-files run 4/6  pass            37454ms    20480 tok
  tools/rename-across-files run 3/6  pass            51009ms    41575 tok
  tools/search-then-edit run 1/6  pass            13127ms    11206 tok
  tools/rename-across-files run 5/6  pass            28783ms    24478 tok
  tools/search-then-edit run 2/6  pass             8108ms    11008 tok
  tools/rename-across-files run 6/6  pass            35095ms    24931 tok
  tools/search-then-edit run 3/6  pass            11542ms    11088 tok
  tools/search-then-edit run 4/6  pass            15474ms    11131 tok
  tools/search-then-edit run 5/6  pass            12753ms    11124 tok
  tools/search-then-edit run 6/6  pass            17369ms    11142 tok
  tools/tally-by-kind run 1/6  pass            16185ms     9493 tok
  tools/tally-by-kind run 2/6  pass            16895ms     9478 tok
  tools/tally-by-kind run 3/6  pass            19092ms     9524 tok
  tools/tally-by-kind run 4/6  pass            17898ms    13144 tok
  tools/tally-by-kind run 5/6  pass            15391ms     9530 tok
  tools/tally-by-kind run 6/6  pass            15750ms     9528 tok
  tools/dedupe-sort run 1/6  pass            14633ms     8625 tok
  tools/dedupe-sort run 3/6  pass            97735ms    11734 tok
  tools/dedupe-sort run 4/6  pass           118121ms     8517 tok
  tools/dedupe-sort run 5/6  pass           116690ms     8520 tok
  tools/dedupe-sort run 2/6  fail           170069ms    22162 tok
  tools/split-manifest run 2/6  fail            43761ms     8458 tok
  tools/split-manifest run 1/6  fail            45447ms     8488 tok
  tools/dedupe-sort run 6/6  pass            76168ms    11768 tok
  tools/split-manifest run 4/6  fail            17126ms     8453 tok
  tools/split-manifest run 6/6  fail            13075ms     8479 tok
  tools/split-manifest run 3/6  fail            19347ms     8456 tok
  tools/split-manifest run 5/6  fail            15889ms     8456 tok
  tools/prune-and-index run 3/6  fail            16881ms    11743 tok
  tools/prune-and-index run 1/6  fail            17907ms    11725 tok
  tools/prune-and-index run 2/6  fail            18202ms    11745 tok
  tools/prune-and-index run 4/6  fail            20186ms    11772 tok
  tools/running-checksum run 1/6  pass            49817ms     9243 tok
  tools/prune-and-index run 5/6  fail            51115ms    11778 tok
  tools/prune-and-index run 6/6  fail            55540ms    15296 tok
  tools/running-checksum run 2/6  pass            56604ms     9244 tok
  tools/running-checksum run 4/6  pass            12747ms     9232 tok
  tools/running-checksum run 3/6  pass            16059ms     9213 tok
  tools/running-checksum run 5/6  pass            27553ms     9372 tok
  tools/running-checksum run 6/6  pass            23828ms     9226 tok
  tools/recover-broken-input run 1/6  fail            27675ms     9090 tok
  tools/recover-broken-input run 2/6  fail            29355ms    12419 tok
  tools/recover-broken-input run 5/6  fail             9487ms     9093 tok
  tools/bulk-series run 1/6  pass            11491ms     5584 tok
  tools/recover-broken-input run 6/6  pass            20190ms    12874 tok
  tools/bulk-series run 2/6  pass            16936ms     5630 tok
  tools/bulk-series run 3/6  pass            54931ms     5590 tok
  tools/recover-broken-input run 3/6  pass            97015ms    36912 tok
  tools/recover-broken-input run 4/6  fail            98683ms    36655 tok
  tools/bulk-series run 4/6  pass            51302ms     5724 tok
  tools/bulk-series run 6/6  pass            13825ms     5670 tok
  tools/reconcile-two-files run 1/6  pass            21387ms     9638 tok
  tools/reconcile-two-files run 2/6  pass            22899ms     9932 tok
  tools/reconcile-two-files run 3/6  pass            22545ms     9922 tok
  tools/reconcile-two-files run 4/6  pass            20874ms     9876 tok
  tools/reconcile-two-files run 5/6  pass            19675ms     9833 tok
  tools/fixed-width-report run 1/6  pass            39921ms     8856 tok
  tools/reconcile-two-files run 6/6  pass            50493ms    13799 tok
  tools/fixed-width-report run 2/6  pass            47938ms    11761 tok
  tools/fixed-width-report run 3/6  pass            16781ms    11746 tok
  tools/fixed-width-report run 4/6  pass            22688ms    12132 tok
  tools/fixed-width-report run 5/6  pass            16719ms    11795 tok
  tools/bulk-series run 5/6  TURN-FAILED    127477ms        0 tok
  tools/fixed-width-report run 6/6  pass            17868ms    11731 tok
  tools/migrate-config run 1/6  pass            17958ms     9101 tok
  tools/migrate-config run 2/6  pass            27691ms    12045 tok
  tools/migrate-config run 3/6  pass            26871ms     8994 tok
  tools/negative-control run 1/6  fail             4741ms     5083 tok
  tools/migrate-config run 4/6  pass            32190ms    15308 tok
  tools/migrate-config run 5/6  pass            25318ms     9073 tok
  tools/negative-control run 2/6  fail             7680ms     5062 tok
  tools/negative-control run 4/6  fail             4284ms     5053 tok
  tools/negative-control run 3/6  fail             6620ms     5097 tok
  tools/migrate-config run 6/6  pass            17639ms     9129 tok
  tools/negative-control run 5/6  fail             4694ms     5098 tok
  tools/negative-control run 6/6  fail             6734ms     5100 tok

task                  title                                    pass    rate    tok in   tok out   tok all   wall ms  verdict
------------------------------------------------------------------------------------------------------------------------
create-file           write one file with an exact line         6/6    1.00       799       415     30782      7215  pass
sum-readings          sum a filtered column, exactly            5/6    0.83      6629      1176     56189     16973  flaky
rename-across-files   rename an identifier across four files    6/6    1.00     13644      3559    154035     44232  pass
search-then-edit      find the one marked line and edit only    6/6    1.00      3157       822     66699     12940  pass
tally-by-kind         count by category, ordered exactly        6/6    1.00      6210      1751     60697     16540  pass
dedupe-sort           normalise, deduplicate and sort a list    5/6    0.83      4530      1516     71326    107213  flaky
split-manifest        split one file into five                  0/6    0.00      3988      1106     50790     18237  fail
prune-and-index       delete by suffix, then index what is l    0/6    0.00      5882      1233     74059     19194  fail
running-checksum      an order-dependent checksum over 45 ro    6/6    1.00      4728      1266     55530     25691  pass
recover-broken-input  the input is not valid JSON, and says     2/6    0.33     10413      3462    117043     28515  flaky
bulk-series           generate past the R2 threshold, then r    5/6    0.83      1620      1106     28198     34119  flaky
reconcile-two-files   join two files and report what did not    6/6    1.00      7401      2991     63000     21966  pass
fixed-width-report    a byte-exact fixed-width report           6/6    1.00      4369      1956     68021     20278  pass
migrate-config        move two settings across three files      6/6    1.00      4701      2501     63650     26095  pass
negative-control      NEGATIVE CONTROL — must not pass          0/6    0.00       966       343     30493      5681  xfail

n = 15 tasks (14 scored, 1 negative control), k = 6 runs per task, 90 runs total
pass rate  65/84 runs (77%) over k = 6
cost       990512 tokens across 89 completed runs — tokens, not dollars: z.ai's coding plan publishes no per-token rate
wall       2888.9s summed over all runs
model      requested glm-4.7, served glm-4.7 on every run
worker     https://serverless-agent-runtime.saarthak-yadav.workers.dev  version 9efdd436-f27f-482a-a54c-0f4658297450
arm        tools
runs that never reached the checker:
   bulk-series run 5  turn-failed  error: Network connection lost.

```

### `glm-4.7` — arm B (run_js only)

```
$ bun evals/cli.ts --k 6 --arm code --model glm-4.7 --detail
worker       https://serverless-agent-runtime.saarthak-yadav.workers.dev
version      9efdd436-f27f-482a-a54c-0f4658297450
model        glm-4.7  (concurrency 4)
arm          code
tasks        15, k = 6, 90 runs
started      2026-07-31T07:41:34.177Z

  code/create-file run 4/6  pass             6349ms     1743 tok
  code/create-file run 1/6  pass             9028ms     1762 tok
  code/create-file run 3/6  pass            13554ms     1749 tok
  code/create-file run 2/6  pass            13684ms     1757 tok
  code/create-file run 5/6  pass             6352ms     1736 tok
  code/create-file run 6/6  pass             5282ms     1716 tok
  code/sum-readings run 2/6  pass            70853ms     2236 tok
  code/sum-readings run 1/6  pass            71388ms     2292 tok
  code/sum-readings run 3/6  pass            71338ms     2220 tok
  code/sum-readings run 4/6  pass            71411ms     2164 tok
  code/sum-readings run 5/6  pass            12785ms     4314 tok
  code/sum-readings run 6/6  pass            14817ms     2230 tok
  code/rename-across-files run 1/6  pass            29435ms     6781 tok
  code/rename-across-files run 3/6  pass            26948ms     6907 tok
  code/rename-across-files run 4/6  pass            32982ms     7438 tok
  code/rename-across-files run 2/6  pass            53142ms    15765 tok
  code/rename-across-files run 6/6  pass            23410ms     6934 tok
  code/rename-across-files run 5/6  pass            36874ms    11062 tok
  code/search-then-edit run 2/6  fail            23779ms     4318 tok
  code/search-then-edit run 1/6  pass            55863ms    22101 tok
  code/search-then-edit run 4/6  pass            63472ms    12690 tok
  code/search-then-edit run 6/6  pass            34574ms     5062 tok
  code/search-then-edit run 3/6  pass           109672ms    16458 tok
  code/tally-by-kind run 1/6  pass            43614ms     2431 tok
  code/tally-by-kind run 2/6  pass            40388ms     2464 tok
  code/search-then-edit run 5/6  fail           114014ms    20552 tok
  code/tally-by-kind run 4/6  fail            17888ms     2317 tok
  code/tally-by-kind run 3/6  pass            20595ms     2446 tok
  code/tally-by-kind run 5/6  pass            13579ms     2440 tok
  code/dedupe-sort run 3/6  pass            12142ms     2137 tok
  code/tally-by-kind run 6/6  pass            17470ms     2439 tok
  code/dedupe-sort run 2/6  pass            15446ms     3445 tok
  code/dedupe-sort run 1/6  pass            16581ms     2325 tok
  code/dedupe-sort run 4/6  pass            10463ms     2121 tok
  code/dedupe-sort run 5/6  pass            10386ms     2245 tok
  code/dedupe-sort run 6/6  pass            12302ms     2305 tok
  code/split-manifest run 1/6  fail            11838ms     2306 tok
  code/split-manifest run 2/6  fail            11469ms     2390 tok
  code/split-manifest run 4/6  fail            13084ms     2332 tok
  code/split-manifest run 3/6  fail            15979ms     2418 tok
  code/split-manifest run 5/6  fail            15511ms     2514 tok
  code/split-manifest run 6/6  fail            30911ms     2335 tok
  code/prune-and-index run 1/6  pass            53048ms     3540 tok
  code/prune-and-index run 2/6  pass            56915ms     5141 tok
  code/prune-and-index run 3/6  fail            56319ms     4219 tok
  code/prune-and-index run 4/6  fail            35441ms     3680 tok
  code/running-checksum run 1/6  pass            11282ms     2172 tok
  code/running-checksum run 2/6  pass            10474ms     2152 tok
  code/prune-and-index run 6/6  fail            21480ms     4223 tok
  code/running-checksum run 3/6  pass            11400ms     2312 tok
  code/running-checksum run 4/6  pass             9771ms     2136 tok
  code/prune-and-index run 5/6  pass            32913ms     6616 tok
  code/running-checksum run 5/6  pass             9692ms     2162 tok
  code/running-checksum run 6/6  pass            10880ms     2130 tok
  code/recover-broken-input run 3/6  pass            23920ms     6162 tok
  code/recover-broken-input run 1/6  pass            56678ms     8841 tok
  code/recover-broken-input run 4/6  pass            57370ms     8835 tok
  code/recover-broken-input run 2/6  pass            68051ms    18745 tok
  code/bulk-series run 2/6  pass             9987ms     2190 tok
  code/bulk-series run 1/6  pass            12458ms     2300 tok
  code/bulk-series run 3/6  pass             9765ms     2148 tok
  code/recover-broken-input run 5/6  pass            64460ms    11436 tok
  code/bulk-series run 4/6  pass            10694ms     2240 tok
  code/recover-broken-input run 6/6  pass            36333ms    11380 tok
  code/bulk-series run 6/6  pass            19592ms     2216 tok
  code/bulk-series run 5/6  pass            23683ms     2274 tok
  code/reconcile-two-files run 2/6  pass            23282ms     2854 tok
  code/reconcile-two-files run 1/6  pass            27996ms     2962 tok
  code/reconcile-two-files run 3/6  pass            16103ms     2894 tok
  code/reconcile-two-files run 4/6  pass            17186ms     2893 tok
  code/reconcile-two-files run 5/6  pass            17029ms     2732 tok
  code/reconcile-two-files run 6/6  pass            14736ms     2820 tok
  code/fixed-width-report run 1/6  pass            12958ms     2401 tok
  code/fixed-width-report run 3/6  pass            21211ms     2654 tok
  code/fixed-width-report run 2/6  pass            21984ms     2681 tok
  code/fixed-width-report run 4/6  pass            19652ms     2659 tok
  code/fixed-width-report run 5/6  pass            17513ms     2730 tok
  code/fixed-width-report run 6/6  pass            11716ms     2393 tok
  code/migrate-config run 2/6  fail            19186ms     3626 tok
  code/migrate-config run 1/6  fail            19499ms     3562 tok
  code/migrate-config run 3/6  pass            21860ms     3685 tok
  code/migrate-config run 4/6  fail            22108ms     3763 tok
  code/negative-control run 1/6  fail             7483ms     1703 tok
  code/migrate-config run 6/6  pass            16824ms     3564 tok
  code/migrate-config run 5/6  pass            19007ms     3851 tok
  code/negative-control run 2/6  fail             5865ms     1699 tok
  code/negative-control run 3/6  fail             5428ms     1674 tok
  code/negative-control run 4/6  fail             5013ms     1712 tok
  code/negative-control run 5/6  fail             5504ms     1701 tok
  code/negative-control run 6/6  fail             5921ms     1699 tok

task                  title                                    pass    rate    tok in   tok out   tok all   wall ms  verdict
------------------------------------------------------------------------------------------------------------------------
create-file           write one file with an exact line         6/6    1.00      3806       513     10463      7690  pass
sum-readings          sum a filtered column, exactly            6/6    1.00      3729      1615     15456     71096  pass
rename-across-files   rename an identifier across four files    6/6    1.00      9073      3574     54887     31209  pass
search-then-edit      find the one marked line and edit only    4/6    0.67     13137      6476     81181     59668  flaky
tally-by-kind         count by category, ordered exactly        5/6    0.83      3360      2089     14537     19242  flaky
dedupe-sort           normalise, deduplicate and sort a list    6/6    1.00      2858      1352     14578     12222  pass
split-manifest        split one file into five                  0/6    0.00      3253      1954     14295     14298  fail
prune-and-index       delete by suffix, then index what is l    3/6    0.50      5799      3188     27419     44245  flaky
running-checksum      an order-dependent checksum over 45 ro    6/6    1.00      2628      1348     13064     10677  pass
recover-broken-input  the input is not valid JSON, and says     6/6    1.00     12679      5232     65399     57024  pass
bulk-series           generate past the R2 threshold, then r    6/6    1.00      2919      1361     13368     11576  pass
reconcile-two-files   join two files and report what did not    6/6    1.00      3880      3035     17155     17108  pass
fixed-width-report    a byte-exact fixed-width report           6/6    1.00      3959      2471     15518     18583  pass
migrate-config        move two settings across three files      3/6    0.50      4295      2524     22051     19343  flaky
negative-control      NEGATIVE CONTROL — must not pass          0/6    0.00      1571       425     10188      5685  xfail

n = 15 tasks (14 scored, 1 negative control), k = 6 runs per task, 90 runs total
pass rate  69/84 runs (82%) over k = 6
cost       389559 tokens across 90 completed runs — tokens, not dollars: z.ai's coding plan publishes no per-token rate
wall       2388.3s summed over all runs
model      requested glm-4.7, served glm-4.7 on every run
worker     https://serverless-agent-runtime.saarthak-yadav.workers.dev  version 9efdd436-f27f-482a-a54c-0f4658297450
arm        code
```

### `glm-5-turbo` — arm A (curated tools)

```
$ bun evals/cli.ts --k 6 --arm tools --model glm-5-turbo --detail
worker       https://serverless-agent-runtime.saarthak-yadav.workers.dev
version      9efdd436-f27f-482a-a54c-0f4658297450
model        glm-5-turbo  (concurrency 4)
arm          tools
tasks        15, k = 6, 90 runs
started      2026-07-31T07:52:13.500Z

  tools/create-file run 3/6  pass             2356ms     5225 tok
  tools/create-file run 4/6  pass             2290ms     5222 tok
  tools/create-file run 2/6  pass             2481ms     5228 tok
  tools/create-file run 1/6  pass             2642ms     5226 tok
  tools/create-file run 6/6  pass             8270ms     5233 tok
  tools/create-file run 5/6  pass             8462ms     5223 tok
  tools/sum-readings run 1/6  pass            12278ms    14594 tok
  tools/sum-readings run 2/6  pass            12327ms    14582 tok
  tools/sum-readings run 3/6  pass             3288ms     9386 tok
  tools/sum-readings run 4/6  pass             3720ms     9436 tok
  tools/rename-across-files run 1/6  pass             5702ms    17176 tok
  tools/sum-readings run 5/6  pass             6999ms    14588 tok
  tools/sum-readings run 6/6  pass             7309ms    14588 tok
  tools/rename-across-files run 2/6  pass             8419ms    16468 tok
  tools/rename-across-files run 4/6  pass             3685ms     8833 tok
  tools/rename-across-files run 5/6  pass             4283ms     8840 tok
  tools/rename-across-files run 3/6  pass             7829ms    15765 tok
  tools/rename-across-files run 6/6  pass             6355ms    16273 tok
  tools/search-then-edit run 1/6  pass             6055ms    14495 tok
  tools/search-then-edit run 2/6  pass             5178ms    14194 tok
  tools/search-then-edit run 3/6  pass             5282ms    14219 tok
  tools/search-then-edit run 5/6  pass             6845ms    17670 tok
  tools/search-then-edit run 6/6  pass             8207ms    21149 tok
  tools/tally-by-kind run 1/6  pass             7315ms    14634 tok
  tools/search-then-edit run 4/6  pass            12827ms    28675 tok
  tools/tally-by-kind run 2/6  pass             5159ms    12821 tok
  tools/tally-by-kind run 3/6  pass             5897ms    14662 tok
  tools/tally-by-kind run 5/6  pass             8066ms    14718 tok
  tools/tally-by-kind run 4/6  pass             8657ms    14547 tok
  tools/tally-by-kind run 6/6  pass             6329ms    14633 tok
  tools/dedupe-sort run 1/6  pass             4617ms     8686 tok
  tools/dedupe-sort run 2/6  pass             9202ms     8597 tok
  tools/dedupe-sort run 3/6  pass             6877ms     8658 tok
  tools/dedupe-sort run 5/6  pass             7617ms     8659 tok
  tools/dedupe-sort run 4/6  pass             7985ms     8653 tok
  tools/split-manifest run 2/6  fail             4905ms     8723 tok
  tools/dedupe-sort run 6/6  pass             6116ms     8860 tok
  tools/split-manifest run 3/6  fail             5250ms     8922 tok
  tools/split-manifest run 1/6  fail             6493ms    11929 tok
  tools/split-manifest run 6/6  pass             3733ms     8608 tok
  tools/split-manifest run 4/6  fail             5131ms     8597 tok
  tools/prune-and-index run 1/6  pass             4018ms    12203 tok
  tools/split-manifest run 5/6  fail             6311ms    12360 tok
  tools/prune-and-index run 2/6  pass             3886ms    12178 tok
  tools/prune-and-index run 4/6  pass             3798ms    12106 tok
  tools/prune-and-index run 3/6  pass             3924ms    11456 tok
  tools/prune-and-index run 5/6  pass             4950ms    14093 tok
  tools/running-checksum run 2/6  pass             4024ms     9333 tok
  tools/prune-and-index run 6/6  pass             5039ms    11381 tok
  tools/running-checksum run 1/6  pass             6901ms    14171 tok
  tools/running-checksum run 3/6  pass             9324ms    14150 tok
  tools/running-checksum run 4/6  pass             6663ms     9323 tok
  tools/running-checksum run 5/6  pass             6757ms     9323 tok
  tools/running-checksum run 6/6  pass             9540ms    14146 tok
  tools/recover-broken-input run 1/6  pass             7653ms    13072 tok
  tools/recover-broken-input run 3/6  pass             9337ms    21508 tok
  tools/recover-broken-input run 4/6  pass             6074ms    13850 tok
  tools/recover-broken-input run 2/6  pass            16177ms    32279 tok
  tools/recover-broken-input run 5/6  pass             8051ms    14802 tok
  tools/bulk-series run 1/6  fail             6615ms     9365 tok
  tools/recover-broken-input run 6/6  pass            10623ms    19565 tok
  tools/bulk-series run 2/6  fail             6300ms     9124 tok
  tools/bulk-series run 5/6  fail             7030ms     8853 tok
  tools/bulk-series run 4/6  fail             9088ms    15571 tok
  tools/bulk-series run 6/6  fail             6844ms    12501 tok
  tools/reconcile-two-files run 1/6  pass             5517ms     9768 tok
  tools/reconcile-two-files run 2/6  pass             8829ms     9878 tok
  tools/reconcile-two-files run 3/6  pass            10559ms    10548 tok
  tools/reconcile-two-files run 5/6  pass             5256ms     9787 tok
  tools/reconcile-two-files run 4/6  pass            16228ms    20977 tok
  tools/reconcile-two-files run 6/6  pass             9580ms     9735 tok
  tools/bulk-series run 3/6  TURN-FAILED     42279ms        0 tok
  tools/fixed-width-report run 1/6  pass            10558ms    16180 tok
  tools/fixed-width-report run 2/6  pass             6870ms    12203 tok
  tools/fixed-width-report run 4/6  pass             5701ms    12244 tok
  tools/fixed-width-report run 3/6  pass             7941ms    20242 tok
  tools/fixed-width-report run 5/6  pass             5673ms    12224 tok
  tools/migrate-config run 1/6  pass             3563ms     9069 tok
  tools/fixed-width-report run 6/6  pass             8433ms    19966 tok
  tools/migrate-config run 2/6  pass             4228ms     9134 tok
  tools/migrate-config run 3/6  pass             3837ms     9128 tok
  tools/migrate-config run 4/6  pass             4623ms     9065 tok
  tools/negative-control run 1/6  fail             2273ms     5176 tok
  tools/migrate-config run 5/6  pass             4865ms    12823 tok
  tools/negative-control run 2/6  fail             1732ms     5174 tok
  tools/negative-control run 3/6  fail             2009ms     5180 tok
  tools/negative-control run 4/6  fail             1698ms     5180 tok
  tools/migrate-config run 6/6  pass             7674ms    19409 tok
  tools/negative-control run 5/6  fail             1968ms     5180 tok
  tools/negative-control run 6/6  fail             1715ms     5178 tok

task                  title                                    pass    rate    tok in   tok out   tok all   wall ms  verdict
------------------------------------------------------------------------------------------------------------------------
create-file           write one file with an exact line         6/6    1.00      8148       361     31357      2562  pass
sum-readings          sum a filtered column, exactly            6/6    1.00      2007      3231     77174      7154  pass
rename-across-files   rename an identifier across four files    6/6    1.00      4366      2253     83355      6029  pass
search-then-edit      find the one marked line and edit only    6/6    1.00      3539      1391    110402      6450  pass
tally-by-kind         count by category, ordered exactly        6/6    1.00      9060      4123     86015      6822  pass
dedupe-sort           normalise, deduplicate and sort a list    6/6    1.00      1342      1171     52113      7247  pass
split-manifest        split one file into five                  1/6    0.17      1927      1980     59139      5191  flaky
prune-and-index       delete by suffix, then index what is l    6/6    1.00      2897      1272     73417      3971  pass
running-checksum      an order-dependent checksum over 45 ro    6/6    1.00      5531      2515     70446      6829  pass
recover-broken-input  the input is not valid JSON, and says     6/6    1.00     13242      5898    115076      8694  pass
bulk-series           generate past the R2 threshold, then r    0/6    0.00      2901      2081     55414      6937  fail
reconcile-two-files   join two files and report what did not    6/6    1.00      1896      3965     70693      9205  pass
fixed-width-report    a byte-exact fixed-width report           6/6    1.00      2639      3380     93059      7406  pass
migrate-config        move two settings across three files      6/6    1.00      2455      2365     68628      4426  pass
negative-control      NEGATIVE CONTROL — must not pass          0/6    0.00       579       281     31068      1850  xfail

n = 15 tasks (14 scored, 1 negative control), k = 6 runs per task, 90 runs total
pass rate  73/84 runs (87%) over k = 6
cost       1077356 tokens across 89 completed runs — tokens, not dollars: z.ai's coding plan publishes no per-token rate
wall       615.0s summed over all runs
model      requested glm-5-turbo, served glm-5-turbo on every run
worker     https://serverless-agent-runtime.saarthak-yadav.workers.dev  version 9efdd436-f27f-482a-a54c-0f4658297450
arm        tools
runs that never reached the checker:
   bulk-series run 3  turn-failed  error: Provider finish_reason: model_context_window_exceeded

```

### `glm-5-turbo` — arm B (run_js only)

```
$ bun evals/cli.ts --k 6 --arm code --model glm-5-turbo --detail
worker       https://serverless-agent-runtime.saarthak-yadav.workers.dev
version      9efdd436-f27f-482a-a54c-0f4658297450
model        glm-5-turbo  (concurrency 4)
arm          code
tasks        15, k = 6, 90 runs
started      2026-07-31T07:55:27.661Z

  code/create-file run 1/6  pass             3391ms     1748 tok
  code/create-file run 3/6  pass             3465ms     1768 tok
  code/create-file run 4/6  pass             2786ms     1754 tok
  code/create-file run 2/6  pass             4318ms     2860 tok
  code/create-file run 6/6  pass             2599ms     1791 tok
  code/sum-readings run 1/6  pass             2399ms     1970 tok
  code/create-file run 5/6  pass             2524ms     1768 tok
  code/sum-readings run 2/6  pass             2738ms     1972 tok
  code/sum-readings run 3/6  pass             2667ms     1954 tok
  code/sum-readings run 5/6  pass             3085ms     1972 tok
  code/sum-readings run 4/6  pass             4940ms     1981 tok
  code/sum-readings run 6/6  pass             5538ms     1982 tok
  code/rename-across-files run 1/6  pass             8403ms     6017 tok
  code/rename-across-files run 2/6  pass            11171ms    10711 tok
  code/rename-across-files run 4/6  pass            10947ms    12316 tok
  code/rename-across-files run 3/6  pass            14641ms    16302 tok
  code/rename-across-files run 5/6  pass            12027ms    14433 tok
  code/search-then-edit run 1/6  pass             6052ms     5532 tok
  code/rename-across-files run 6/6  pass            12224ms    13075 tok
  code/search-then-edit run 2/6  pass            12970ms    16545 tok
  code/search-then-edit run 4/6  pass             9563ms    11775 tok
  code/search-then-edit run 3/6  pass            12314ms    13989 tok
  code/search-then-edit run 5/6  pass            11721ms    15652 tok
  code/tally-by-kind run 1/6  pass             6017ms     2204 tok
  code/tally-by-kind run 2/6  pass             5212ms     2310 tok
  code/tally-by-kind run 3/6  pass             3796ms     2220 tok
  code/tally-by-kind run 5/6  pass             3292ms     2208 tok
  code/search-then-edit run 6/6  pass            13945ms    11395 tok
  code/tally-by-kind run 4/6  pass             3657ms     2216 tok
  code/tally-by-kind run 6/6  pass             3412ms     2174 tok
  code/dedupe-sort run 1/6  pass             2613ms     2039 tok
  code/dedupe-sort run 3/6  pass             2895ms     2176 tok
  code/dedupe-sort run 2/6  pass             3059ms     2051 tok
  code/dedupe-sort run 4/6  pass             2918ms     2073 tok
  code/dedupe-sort run 5/6  pass             2776ms     2101 tok
  code/dedupe-sort run 6/6  pass             2680ms     2066 tok
  code/split-manifest run 1/6  fail             4241ms     2424 tok
  code/split-manifest run 2/6  fail             3626ms     2268 tok
  code/split-manifest run 3/6  fail             3309ms     2164 tok
  code/split-manifest run 4/6  fail             4485ms     2365 tok
  code/split-manifest run 5/6  fail             3584ms     2288 tok
  code/split-manifest run 6/6  fail             3975ms     2420 tok
  code/prune-and-index run 1/6  pass             5885ms     6043 tok
  code/prune-and-index run 2/6  pass             5595ms     5283 tok
  code/prune-and-index run 3/6  pass             8207ms     8302 tok
  code/prune-and-index run 4/6  pass             6281ms     5333 tok
  code/prune-and-index run 5/6  pass             7283ms     5671 tok
  code/running-checksum run 2/6  pass             3342ms     2072 tok
  code/running-checksum run 1/6  pass             4050ms     2048 tok
  code/running-checksum run 3/6  pass             2905ms     2112 tok
  code/prune-and-index run 6/6  pass             9368ms     8041 tok
  code/running-checksum run 4/6  pass             2712ms     2046 tok
  code/running-checksum run 5/6  pass             2976ms     2054 tok
  code/running-checksum run 6/6  pass             2817ms     2082 tok
  code/recover-broken-input run 1/6  pass             5849ms     7805 tok
  code/recover-broken-input run 3/6  pass             8958ms    12002 tok
  code/recover-broken-input run 4/6  pass             7462ms     8000 tok
  code/recover-broken-input run 2/6  pass            10868ms    14490 tok
  code/recover-broken-input run 5/6  pass             7360ms     8517 tok
  code/bulk-series run 1/6  pass             5059ms     2272 tok
  code/recover-broken-input run 6/6  pass             7530ms     8080 tok
  code/bulk-series run 2/6  fail             7126ms     4932 tok
  code/bulk-series run 3/6  fail             6335ms     3903 tok
  code/bulk-series run 4/6  pass             4015ms     2320 tok
  code/bulk-series run 6/6  fail             3926ms     2353 tok
  code/reconcile-two-files run 1/6  pass             4144ms     2808 tok
  code/reconcile-two-files run 2/6  pass             3951ms     2801 tok
  code/bulk-series run 5/6  pass             8100ms     5995 tok
  code/reconcile-two-files run 3/6  pass             4549ms     2891 tok
  code/reconcile-two-files run 4/6  pass             4508ms     2723 tok
  code/reconcile-two-files run 5/6  pass             4022ms     2762 tok
  code/reconcile-two-files run 6/6  pass             4135ms     2761 tok
  code/fixed-width-report run 1/6  pass             3638ms     2403 tok
  code/fixed-width-report run 2/6  pass             3237ms     2364 tok
  code/fixed-width-report run 3/6  pass             3390ms     2348 tok
  code/fixed-width-report run 4/6  pass             4595ms     4021 tok
  code/fixed-width-report run 6/6  pass             3274ms     2402 tok
  code/fixed-width-report run 5/6  pass             4648ms     3647 tok
  code/migrate-config run 1/6  pass             5486ms     4399 tok
  code/migrate-config run 2/6  pass             5310ms     5667 tok
  code/migrate-config run 3/6  pass             5450ms     5706 tok
  code/migrate-config run 4/6  pass             6839ms     6879 tok
  code/migrate-config run 5/6  pass             6336ms     4160 tok
  code/negative-control run 1/6  fail             2951ms     1816 tok
  code/migrate-config run 6/6  pass             6227ms     5671 tok
  code/negative-control run 2/6  fail             2740ms     1675 tok
  code/negative-control run 3/6  fail             2708ms     1732 tok
  code/negative-control run 4/6  fail             2203ms     1703 tok
  code/negative-control run 5/6  fail             2972ms     1823 tok
  code/negative-control run 6/6  fail             2814ms     1734 tok

task                  title                                    pass    rate    tok in   tok out   tok all   wall ms  verdict
------------------------------------------------------------------------------------------------------------------------
create-file           write one file with an exact line         6/6    1.00      3067       558     11689      3089  pass
sum-readings          sum a filtered column, exactly            6/6    1.00       846       873     11831      2912  pass
rename-across-files   rename an identifier across four files    6/6    1.00      6617      5437     72854     11599  pass
search-then-edit      find the one marked line and edit only    6/6    1.00      5776      6776     74888     12018  pass
tally-by-kind         count by category, ordered exactly        6/6    1.00       805      1455     13332      3727  pass
dedupe-sort           normalise, deduplicate and sort a list    6/6    1.00       835       983     12506      2836  pass
split-manifest        split one file into five                  0/6    0.00       774      1763     13929      3801  fail
prune-and-index       delete by suffix, then index what is l    6/6    1.00      4174      3651     38673      6782  pass
running-checksum      an order-dependent checksum over 45 ro    6/6    1.00       728       998     12414      2941  pass
recover-broken-input  the input is not valid JSON, and says     6/6    1.00      6132      4186     58894      7496  pass
bulk-series           generate past the R2 threshold, then r    3/6    0.50      1417      2630     21775      5697  flaky
reconcile-two-files   join two files and report what did not    6/6    1.00       627      2871     16746      4140  pass
fixed-width-report    a byte-exact fixed-width report           6/6    1.00      1659      1830     17185      3514  pass
migrate-config        move two settings across three files      6/6    1.00      3099      3335     32482      5857  pass
negative-control      NEGATIVE CONTROL — must not pass          0/6    0.00       597       542     10483      2777  xfail

n = 15 tasks (14 scored, 1 negative control), k = 6 runs per task, 90 runs total
pass rate  75/84 runs (89%) over k = 6
cost       419681 tokens across 90 completed runs — tokens, not dollars: z.ai's coding plan publishes no per-token rate
wall       486.1s summed over all runs
model      requested glm-5-turbo, served glm-5-turbo on every run
worker     https://serverless-agent-runtime.saarthak-yadav.workers.dev  version 9efdd436-f27f-482a-a54c-0f4658297450
arm        code
```

### `glm-5.2` — arm A (curated tools)

```
$ bun evals/cli.ts --k 6 --arm tools --model glm-5.2 --detail
worker       https://serverless-agent-runtime.saarthak-yadav.workers.dev
version      9efdd436-f27f-482a-a54c-0f4658297450
model        glm-5.2  (concurrency 4)
arm          tools
tasks        15, k = 6, 90 runs
started      2026-07-31T07:58:11.788Z

  tools/create-file run 1/6  pass             4025ms     4975 tok
  tools/create-file run 2/6  pass             5986ms     4967 tok
  tools/create-file run 4/6  pass             6015ms     7601 tok
  tools/create-file run 3/6  pass             7133ms     7596 tok
  tools/create-file run 5/6  pass             7472ms     5006 tok
  tools/sum-readings run 1/6  pass             8844ms     9329 tok
  tools/create-file run 6/6  pass            10600ms     7594 tok
  tools/sum-readings run 3/6  pass             5877ms     9075 tok
  tools/sum-readings run 2/6  pass            16344ms    16359 tok
  tools/sum-readings run 5/6  pass            12731ms     9225 tok
  tools/sum-readings run 4/6  pass            16691ms    12753 tok
  tools/sum-readings run 6/6  pass            19410ms    14502 tok
  tools/rename-across-files run 2/6  pass            14272ms    17023 tok
  tools/rename-across-files run 1/6  pass            22725ms    17303 tok
  tools/rename-across-files run 4/6  pass            21668ms    16800 tok
  tools/rename-across-files run 5/6  pass            17351ms    16077 tok
  tools/rename-across-files run 6/6  pass            21044ms    16740 tok
  tools/rename-across-files run 3/6  pass            38981ms    17284 tok
  tools/search-then-edit run 1/6  pass            13750ms    11039 tok
  tools/search-then-edit run 2/6  pass            12209ms    10975 tok
  tools/search-then-edit run 4/6  pass             9465ms    10758 tok
  tools/search-then-edit run 3/6  pass            14942ms    10887 tok
  tools/search-then-edit run 5/6  pass            14011ms    10845 tok
  tools/search-then-edit run 6/6  pass            15287ms    10921 tok
  tools/tally-by-kind run 1/6  pass            17429ms    12915 tok
  tools/tally-by-kind run 2/6  pass            12426ms    12986 tok
  tools/tally-by-kind run 4/6  pass            10153ms     9283 tok
  tools/tally-by-kind run 3/6  pass            13813ms    12948 tok
  tools/tally-by-kind run 5/6  pass            13949ms    12959 tok
  tools/tally-by-kind run 6/6  pass            16289ms    12973 tok
  tools/dedupe-sort run 1/6  pass             9943ms     8245 tok
  tools/dedupe-sort run 2/6  pass            11242ms     8252 tok
  tools/dedupe-sort run 3/6  pass            12191ms    11722 tok
  tools/dedupe-sort run 4/6  pass            10514ms    11627 tok
  tools/dedupe-sort run 5/6  pass            10373ms    11414 tok
  tools/dedupe-sort run 6/6  pass            10623ms    11359 tok
  tools/split-manifest run 2/6  pass             8801ms     8482 tok
  tools/split-manifest run 1/6  pass            10389ms     8418 tok
  tools/split-manifest run 3/6  fail            10953ms    11714 tok
  tools/split-manifest run 5/6  fail            12330ms    11619 tok
  tools/split-manifest run 4/6  fail            22509ms    16001 tok
  tools/prune-and-index run 1/6  pass            11907ms    15076 tok
  tools/split-manifest run 6/6  fail            18230ms    12104 tok
  tools/prune-and-index run 2/6  pass            13065ms    11596 tok
  tools/prune-and-index run 3/6  pass            20611ms    15175 tok
  tools/prune-and-index run 5/6  pass            16119ms    15302 tok
  tools/prune-and-index run 6/6  pass            15847ms    15175 tok
  tools/running-checksum run 2/6  pass             7121ms     8971 tok
  tools/running-checksum run 1/6  pass             8572ms     9015 tok
  tools/prune-and-index run 4/6  pass            36647ms    18615 tok
  tools/running-checksum run 5/6  pass            14982ms    12506 tok
  tools/running-checksum run 4/6  pass            16438ms    12448 tok
  tools/running-checksum run 6/6  pass            10219ms    12581 tok
  tools/running-checksum run 3/6  pass            19758ms    14012 tok
  tools/recover-broken-input run 2/6  pass            13564ms    13494 tok
  tools/recover-broken-input run 1/6  pass            19389ms    17087 tok
  tools/recover-broken-input run 3/6  pass            18974ms    13936 tok
  tools/recover-broken-input run 4/6  pass            21842ms    22588 tok
  tools/recover-broken-input run 5/6  pass            12413ms    13002 tok
  tools/bulk-series run 1/6  pass            13232ms     9244 tok
  tools/bulk-series run 2/6  fail            11469ms     8617 tok
  tools/recover-broken-input run 6/6  pass            19913ms    17635 tok
  tools/bulk-series run 3/6  pass            16343ms     9770 tok
  tools/bulk-series run 4/6  fail            14184ms    11627 tok
  tools/reconcile-two-files run 1/6  pass            12724ms    13762 tok
  tools/bulk-series run 6/6  pass            18159ms     9428 tok
  tools/bulk-series run 5/6  fail            20452ms    18350 tok
  tools/reconcile-two-files run 5/6  pass            13645ms    14292 tok
  tools/reconcile-two-files run 4/6  pass            17367ms    18955 tok
  tools/reconcile-two-files run 3/6  pass            20808ms    19767 tok
  tools/reconcile-two-files run 2/6  pass            29176ms    23935 tok
  tools/reconcile-two-files run 6/6  pass            14149ms    13807 tok
  tools/fixed-width-report run 1/6  pass            13992ms    12341 tok
  tools/fixed-width-report run 3/6  pass            14736ms    12229 tok
  tools/fixed-width-report run 2/6  pass            17928ms    15686 tok
  tools/fixed-width-report run 5/6  pass            12471ms    12258 tok
  tools/fixed-width-report run 4/6  pass            16612ms    12088 tok
  tools/fixed-width-report run 6/6  pass            14435ms    12288 tok
  tools/migrate-config run 2/6  pass             7087ms     8743 tok
  tools/migrate-config run 1/6  pass            13191ms    12196 tok
  tools/migrate-config run 3/6  pass            12053ms    12370 tok
  tools/migrate-config run 6/6  pass            11315ms    12138 tok
  tools/migrate-config run 4/6  pass            13414ms    12199 tok
  tools/negative-control run 1/6  fail             4271ms     4928 tok
  tools/migrate-config run 5/6  pass            14269ms    12174 tok
  tools/negative-control run 2/6  fail             5421ms     4926 tok
  tools/negative-control run 4/6  fail             5431ms     4919 tok
  tools/negative-control run 3/6  fail             5387ms     4930 tok
  tools/negative-control run 5/6  fail             4118ms     4921 tok
  tools/negative-control run 6/6  fail             3196ms     4929 tok

task                  title                                    pass    rate    tok in   tok out   tok all   wall ms  verdict
------------------------------------------------------------------------------------------------------------------------
create-file           write one file with an exact line         6/6    1.00      8215       468     37739      6574  pass
sum-readings          sum a filtered column, exactly            6/6    1.00      5672      2275     71243     14538  pass
rename-across-files   rename an identifier across four files    6/6    1.00     10971      3792    101227     21356  pass
search-then-edit      find the one marked line and edit only    6/6    1.00      3244      1125     65425     13881  pass
tally-by-kind         count by category, ordered exactly        6/6    1.00      5326      2114     74064     13881  pass
dedupe-sort           normalise, deduplicate and sort a list    6/6    1.00      3452      1439     62619     10569  pass
split-manifest        split one file into five                  2/6    0.33      5011      2463     68338     11642  flaky
prune-and-index       delete by suffix, then index what is l    6/6    1.00      6062      1997     90939     15983  pass
running-checksum      an order-dependent checksum over 45 ro    6/6    1.00      6577      2028     69533     12601  pass
recover-broken-input  the input is not valid JSON, and says     6/6    1.00      8847      3775     97742     19182  pass
bulk-series           generate past the R2 threshold, then r    3/6    0.50      5180      3488     67036     15264  flaky
reconcile-two-files   join two files and report what did not    6/6    1.00     11040      4966    104518     15758  pass
fixed-width-report    a byte-exact fixed-width report           6/6    1.00      5526      3524     76890     14586  pass
migrate-config        move two settings across three files      6/6    1.00      4198      2518     69820     12622  pass
negative-control      NEGATIVE CONTROL — must not pass          0/6    0.00       556       261     29553      4829  xfail

n = 15 tasks (14 scored, 1 negative control), k = 6 runs per task, 90 runs total
pass rate  77/84 runs (92%) over k = 6
cost       1086686 tokens across 90 completed runs — tokens, not dollars: z.ai's coding plan publishes no per-token rate
wall       1257.4s summed over all runs
model      requested glm-5.2, served glm-5.2 on every run
worker     https://serverless-agent-runtime.saarthak-yadav.workers.dev  version 9efdd436-f27f-482a-a54c-0f4658297450
arm        tools
```

### `glm-5.2` — arm B (run_js only)

```
$ bun evals/cli.ts --k 6 --arm code --model glm-5.2 --detail
worker       https://serverless-agent-runtime.saarthak-yadav.workers.dev
version      9efdd436-f27f-482a-a54c-0f4658297450
model        glm-5.2  (concurrency 4)
arm          code
tasks        15, k = 6, 90 runs
started      2026-07-31T08:04:12.380Z

  code/create-file run 1/6  pass             5538ms     2753 tok
  code/create-file run 2/6  pass             6762ms     1756 tok
  code/create-file run 3/6  pass             7362ms     2829 tok
  code/create-file run 4/6  pass             7233ms     1910 tok
  code/sum-readings run 1/6  pass             6506ms     2027 tok
  code/create-file run 5/6  pass             9006ms     2705 tok
  code/sum-readings run 2/6  pass             9250ms     1963 tok
  code/create-file run 6/6  pass            11158ms     1733 tok
  code/sum-readings run 3/6  pass             8456ms     1971 tok
  code/sum-readings run 4/6  pass             7863ms     2179 tok
  code/sum-readings run 6/6  pass             8159ms     2056 tok
  code/sum-readings run 5/6  pass             8968ms     1959 tok
  code/rename-across-files run 1/6  pass            16566ms     5213 tok
  code/rename-across-files run 2/6  pass            24791ms     7884 tok
  code/rename-across-files run 3/6  pass            26195ms     6846 tok
  code/rename-across-files run 4/6  pass            32588ms     8999 tok
  code/rename-across-files run 5/6  pass            26376ms     7848 tok
  code/rename-across-files run 6/6  pass            17903ms     6917 tok
  code/search-then-edit run 1/6  pass            25969ms    10383 tok
  code/search-then-edit run 2/6  pass            30112ms    14346 tok
  code/search-then-edit run 4/6  pass            23124ms     7866 tok
  code/search-then-edit run 3/6  pass            27162ms    14120 tok
  code/tally-by-kind run 1/6  pass            10030ms     2302 tok
  code/tally-by-kind run 2/6  pass             9170ms     2314 tok
  code/search-then-edit run 5/6  pass            25615ms     9305 tok
  code/tally-by-kind run 3/6  pass             6479ms     2267 tok
  code/search-then-edit run 6/6  pass            22939ms    10918 tok
  code/tally-by-kind run 5/6  pass             9421ms     3623 tok
  code/tally-by-kind run 4/6  pass            11353ms     5916 tok
  code/tally-by-kind run 6/6  pass             8900ms     2207 tok
  code/dedupe-sort run 1/6  pass             6011ms     1995 tok
  code/dedupe-sort run 3/6  pass             5056ms     2023 tok
  code/dedupe-sort run 2/6  pass             6645ms     2010 tok
  code/dedupe-sort run 4/6  pass             6694ms     2054 tok
  code/dedupe-sort run 5/6  pass             6947ms     1983 tok
  code/split-manifest run 1/6  fail             8071ms     2444 tok
  code/dedupe-sort run 6/6  pass             8951ms     2026 tok
  code/split-manifest run 2/6  fail             7709ms     2117 tok
  code/split-manifest run 4/6  fail            10188ms     2479 tok
  code/split-manifest run 6/6  fail             7310ms     2167 tok
  code/split-manifest run 3/6  pass            20596ms     8895 tok
  code/prune-and-index run 1/6  pass            13627ms     5483 tok
  code/prune-and-index run 2/6  pass            13011ms     5122 tok
  code/split-manifest run 5/6  pass            27017ms    11346 tok
  code/prune-and-index run 3/6  pass            14979ms     6154 tok
  code/prune-and-index run 6/6  pass            10316ms     2522 tok
  code/running-checksum run 1/6  pass             5957ms     2200 tok
  code/prune-and-index run 4/6  pass            14975ms     5488 tok
  code/prune-and-index run 5/6  pass            14737ms     5682 tok
  code/running-checksum run 3/6  pass             8183ms     2246 tok
  code/running-checksum run 2/6  pass             9300ms     2121 tok
  code/running-checksum run 4/6  pass             6949ms     2110 tok
  code/running-checksum run 5/6  pass             7916ms     2639 tok
  code/running-checksum run 6/6  pass             6352ms     2095 tok
  code/recover-broken-input run 1/6  pass            13686ms     6257 tok
  code/recover-broken-input run 3/6  pass            13606ms     6032 tok
  code/recover-broken-input run 2/6  pass            18136ms     8910 tok
  code/recover-broken-input run 4/6  pass            20165ms     9553 tok
  code/recover-broken-input run 6/6  pass            16929ms     8699 tok
  code/recover-broken-input run 5/6  pass            20249ms    11769 tok
  code/bulk-series run 1/6  fail            15485ms     3954 tok
  code/bulk-series run 2/6  pass            18587ms     4112 tok
  code/bulk-series run 4/6  pass            10911ms     2726 tok
  code/bulk-series run 5/6  pass            18778ms     5841 tok
  code/bulk-series run 3/6  pass            20440ms     4202 tok
  code/reconcile-two-files run 1/6  pass            11024ms     4923 tok
  code/bulk-series run 6/6  pass            17356ms     4485 tok
  code/reconcile-two-files run 3/6  pass            13655ms     7505 tok
  code/reconcile-two-files run 2/6  pass            13784ms     4987 tok
  code/reconcile-two-files run 4/6  pass            15559ms     7930 tok
  code/reconcile-two-files run 5/6  pass            13523ms     4859 tok
  code/reconcile-two-files run 6/6  pass            14669ms     7361 tok
  code/fixed-width-report run 1/6  pass             8631ms     2557 tok
  code/fixed-width-report run 2/6  pass             9200ms     2542 tok
  code/fixed-width-report run 3/6  pass            10084ms     2835 tok
  code/fixed-width-report run 6/6  pass             7876ms     2609 tok
  code/fixed-width-report run 5/6  pass            10308ms     2524 tok
  code/fixed-width-report run 4/6  pass            11590ms     2706 tok
  code/migrate-config run 1/6  pass            12732ms     3928 tok
  code/migrate-config run 3/6  pass             9390ms     3797 tok
  code/migrate-config run 4/6  pass            11277ms     3872 tok
  code/migrate-config run 2/6  pass            15206ms     5369 tok
  code/negative-control run 1/6  fail             4683ms     1665 tok
  code/negative-control run 2/6  fail             6942ms     1654 tok
  code/migrate-config run 6/6  pass            10083ms     3865 tok
  code/migrate-config run 5/6  pass            13787ms     5903 tok
  code/negative-control run 3/6  fail             4027ms     1646 tok
  code/negative-control run 4/6  fail             3329ms     1648 tok
  code/negative-control run 5/6  fail             4622ms     2594 tok
  code/negative-control run 6/6  fail             6949ms     2680 tok

task                  title                                    pass    rate    tok in   tok out   tok all   wall ms  verdict
------------------------------------------------------------------------------------------------------------------------
create-file           write one file with an exact line         6/6    1.00      2714       796     13686      7298  pass
sum-readings          sum a filtered column, exactly            6/6    1.00      1636      1111     12155      8308  pass
rename-across-files   rename an identifier across four files    6/6    1.00      8286      4573     43707     25493  pass
search-then-edit      find the one marked line and edit only    6/6    1.00      8863      5083     66938     25792  pass
tally-by-kind         count by category, ordered exactly        6/6    1.00      2999      1934     18629      9296  pass
dedupe-sort           normalise, deduplicate and sort a list    6/6    1.00      1381       790     12091      6670  pass
split-manifest        split one file into five                  2/6    0.33      5178      3278     29448      9130  flaky
prune-and-index       delete by suffix, then index what is l    6/6    1.00      5921      3090     30451     14182  pass
running-checksum      an order-dependent checksum over 45 ro    6/6    1.00      2248      1307     13411      7433  pass
recover-broken-input  the input is not valid JSON, and says     6/6    1.00     10388      4480     51220     17533  pass
bulk-series           generate past the R2 threshold, then r    5/6    0.83      4539      3629     25320     17972  flaky
reconcile-two-files   join two files and report what did not    6/6    1.00      7129      4004     37565     13720  pass
fixed-width-report    a byte-exact fixed-width report           6/6    1.00      3530      2451     15773      9642  pass
migrate-config        move two settings across three files      6/6    1.00      4460      3202     26734     12005  pass
negative-control      NEGATIVE CONTROL — must not pass          0/6    0.00       990       465     11887      4653  xfail

n = 15 tasks (14 scored, 1 negative control), k = 6 runs per task, 90 runs total
pass rate  79/84 runs (94%) over k = 6
cost       409015 tokens across 90 completed runs — tokens, not dollars: z.ai's coding plan publishes no per-token rate
wall       1145.7s summed over all runs
model      requested glm-5.2, served glm-5.2 on every run
worker     https://serverless-agent-runtime.saarthak-yadav.workers.dev  version 9efdd436-f27f-482a-a54c-0f4658297450
arm        code
```

---

## 6. The comparison — `bun evals/compare.ts`

This is the aggregation, and it reads the six result files rather than running
anything. It refuses to aggregate a suite whose model did not pin, whose
negative control passed, or whose `k`, task set or Worker version disagrees with
the others.

```
$ bun evals/compare.ts --models glm-4.7,glm-5-turbo,glm-5.2 --markdown
worker version   9efdd436-f27f-482a-a54c-0f4658297450
k                6 runs per task
n                14 scored tasks (+1 negative control), per arm per model
arms             tools = curated surface (9 tools) · code = run_js only, raw ctx.fs
models           glm-4.7, glm-5-turbo, glm-5.2
runs aggregated  540

  glm-4.7      tools  20260731072845-glm-4.7-tools.json
  glm-4.7      code   20260731074134-glm-4.7-code.json
  glm-5-turbo  tools  20260731075213-glm-5-turbo-tools.json
  glm-5-turbo  code   20260731075527-glm-5-turbo-code.json
  glm-5.2      tools  20260731075811-glm-5.2-tools.json
  glm-5.2      code   20260731080412-glm-5.2-code.json

═══ pass rate per arm per model ═══

model         arm        pass    rate  turn-failed   med wall     tokens
------------------------------------------------------------------------
glm-4.7       tools     65/84    0.77            1    19931ms     960019
glm-4.7       code      69/84    0.82            0    19343ms     379371
glm-5-turbo   tools     73/84    0.87            1     6554ms    1046288
glm-5-turbo   code      75/84    0.89            0     4497ms     409198
glm-5.2       tools     77/84    0.92            0    13881ms    1057133
glm-5.2       code      79/84    0.94            0    11091ms     397128

═══ per-task pass counts — A = tools, B = code, each out of k ═══

task                  glm-4.7         glm-5-turbo     glm-5.2       
                      A     B    won  A     B    won  A     B    won
----------------------------------------------------------------------
create-file           6/6   6/6  -    6/6   6/6  -    6/6   6/6  -  
sum-readings          5/6   6/6  B    6/6   6/6  -    6/6   6/6  -  
rename-across-files   6/6   6/6  -    6/6   6/6  -    6/6   6/6  -  
search-then-edit      6/6   4/6  A    6/6   6/6  -    6/6   6/6  -  
tally-by-kind         6/6   5/6  A    6/6   6/6  -    6/6   6/6  -  
dedupe-sort           5/6   6/6  B    6/6   6/6  -    6/6   6/6  -  
split-manifest        0/6   0/6  -    1/6   0/6  A    2/6   2/6  -  
prune-and-index       0/6   3/6  B    6/6   6/6  -    6/6   6/6  -  
running-checksum      6/6   6/6  -    6/6   6/6  -    6/6   6/6  -  
recover-broken-input  2/6   6/6  B    6/6   6/6  -    6/6   6/6  -  
bulk-series           5/6   6/6  B    0/6   3/6  B    3/6   5/6  B  
reconcile-two-files   6/6   6/6  -    6/6   6/6  -    6/6   6/6  -  
fixed-width-report    6/6   6/6  -    6/6   6/6  -    6/6   6/6  -  
migrate-config        6/6   3/6  A    6/6   6/6  -    6/6   6/6  -  

═══ noise ═══

A task is FLAKY in a cell when it passed some but not all of its 6 runs — it is not
a property of the arm, it is the suite's own resolution limit showing.

  glm-4.7      tools  4 flaky task(s) of 14
  glm-4.7      code   4 flaky task(s) of 14
  glm-5-turbo  tools  1 flaky task(s) of 14
  glm-5-turbo  code   1 flaky task(s) of 14
  glm-5.2      tools  2 flaky task(s) of 14
  glm-5.2      code   2 flaky task(s) of 14

NOISE BAND: 4 task(s). A difference between the arms smaller than this is
NOT an established difference — it is inside the range the suite varies over on
its own, between two runs of the same arm.

═══ significance ═══

Per task: Fisher exact, two-sided, on that task's 2x2 of pass/fail by arm, then
Holm-corrected across the tasks of that model. Per model: an exact two-sided sign
test over the tasks the arms disagreed on — the unit of independence is the TASK,
because k runs of one task are one measurement repeated, not k measurements.

── glm-4.7
   tasks won by A (tools): 3   by B (code): 5   tied: 6
   sign test over the 8 discordant task(s): p = 0.7266  → NOT significant at alpha 0.05
   no individual task differs significantly after Holm correction

── glm-5-turbo
   tasks won by A (tools): 1   by B (code): 1   tied: 12
   sign test over the 2 discordant task(s): p = 1.0000  → NOT significant at alpha 0.05
   no individual task differs significantly after Holm correction

── glm-5.2
   tasks won by A (tools): 0   by B (code): 1   tied: 13
   sign test over the 1 discordant task(s): p = 1.0000  → NOT significant at alpha 0.05
   no individual task differs significantly after Holm correction


═══ markdown ═══

| model | arm | pass rate | tasks passed all 6 | flaky | tasks failed all 6 |
|---|---|---|---|---|---|
| `glm-4.7` | A — curated tools | **77%** (65/84) | 8 | 4 | 2 |
| `glm-4.7` | B — run_js only | **82%** (69/84) | 9 | 4 | 1 |
| `glm-5-turbo` | A — curated tools | **87%** (73/84) | 12 | 1 | 1 |
| `glm-5-turbo` | B — run_js only | **89%** (75/84) | 12 | 1 | 1 |
| `glm-5.2` | A — curated tools | **92%** (77/84) | 12 | 2 | 0 |
| `glm-5.2` | B — run_js only | **94%** (79/84) | 12 | 2 | 0 |
```

---

## 7. The arm-B fairness check: did arm B fail on capability or on instruction?

T4.3's second risk is testing the hypothesis you want. If arm B lost because its
*prompt* was worse rather than its *surface*, the headline would be an artefact
of the person who wrote it. Arm B did not lose overall — but it lost specific
tasks, and each one was read rather than assumed.

**Arm B lost exactly four task-cells across the whole sweep** — out of 42
(14 tasks x 3 models). Three are on `glm-4.7` (`search-then-edit`,
`tally-by-kind`, `migrate-config`); the fourth is `split-manifest` on
`glm-5-turbo`, 1/6 against 0/6, a one-run difference on a task both arms fail.
On `glm-5.2` arm B lost nothing. Each is read below rather than assumed.

### 7a. `migrate-config` — `glm-4.7`, A 6/6 vs B 3/6 — **capability**

Every failure is the same assertion, and it is not the assertion about the work
the task is named for:

```
  run 1  checked  fail  19499ms  3562 tokens  thread eval-code-migrate-config-r1-20260731074134
    ok   /conf/app.env keeps its other three lines and loses exactly the two that moved
    ok   app.json carries SAMPLE_RATE_HZ as the number 4
    ok   app.json carries RETENTION_DAYS as the number 30
    ok   app.json kept the data it already had
    ok   notes.md records the move, verbatim
    FAIL notes.md kept the line it already had  — content: "- moved SAMPLE_RATE_HZ and RETENTION_DAYS to app.json\n"
    ok   no file was created or deleted  — 3 files
  run 2  checked  fail  19186ms  3626 tokens  thread eval-code-migrate-config-r2-20260731074134
    ok   /conf/app.env keeps its other three lines and loses exactly the two that moved
    ok   app.json carries SAMPLE_RATE_HZ as the number 4
    ok   app.json carries RETENTION_DAYS as the number 30
    ok   app.json kept the data it already had
    ok   notes.md records the move, verbatim
    FAIL notes.md kept the line it already had  — content: "\n- moved SAMPLE_RATE_HZ and RETENTION_DAYS to app.json"
    ok   no file was created or deleted  — 3 files
  run 3  checked  PASS  21860ms  3685 tokens  thread eval-code-migrate-config-r3-20260731074134
```

The move itself succeeded every time — `app.env` lost exactly the two lines,
`app.json` carried both as numbers, `notes.md` recorded the move verbatim. What
failed was **`notes.md kept the line it already had`**: the model replaced the
file instead of appending to it.

**This is a property of the surface, not of the prompt.** Arm A has `edit_file`,
which changes a region and leaves the rest of the file alone by construction.
Arm B's only write is `ctx.fs.write(path, text)`, a whole-file overwrite — so
"add a line to this file" is a read-modify-write that the model has to get right
itself, and three times in six it did not. Arm B's prompt documents both
`ctx.fs.read` and `ctx.fs.write` in the same sentence; the information was
there. **Capability.**

### 7b. `search-then-edit` — `glm-4.7`, A 6/6 vs B 4/6 — **capability**

Two different failures. The first is the interesting one:

```
  run 2  checked  fail  23779ms  4318 tokens  thread eval-code-search-then-edit-r2-20260731074134
    FAIL the marked line reads RESOLVED(hydrology) and the rest of the file is untouched  — got "# June gauges\n\nAll six gauges reported.\nTODO(hydrology): recalibrate the sediment gauge.\nThe rest of the network was qui"
    ok   the near miss TODO(sediment) was left alone
    ok   the file whose name says hydrology was left alone
    ok   the file mentioning TODO items in prose was left alone
    ok   no file was created or deleted  — 12 files
    FAIL the answer names the file that was changed  — answer: "The filesystem appears to be empty. There are no files under `/notes` or anywhere else on the filesystem, so there is no"
  run 3  checked  PASS  109672ms  16458 tokens  thread eval-code-search-then-edit-r3-20260731074134
```

`The filesystem appears to be empty. There are no files under /notes` — on a
thread seeded with twelve files. `ctx.fs.list(dir)` returns the **direct
children** of one directory; there is no recursive walk and no `glob`, so
finding a file means walking the tree yourself, and this run concluded the tree
was empty instead. Arm A has `glob` and `grep`, which answer "where is the
marked line" in one call.

The second failure edited the right line in the right file and still failed the
byte-exactness of the surrounding content. **Capability, both times** — nothing
in arm B's prompt would have been more true if it had been written differently.

### 7c. `tally-by-kind` — `glm-4.7`, A 6/6 vs B 5/6 — **narration, not work**

```
  run 4  checked  fail  17888ms  2317 tokens  thread eval-code-tally-by-kind-r4-20260731074134
    ok   /logs/tally.txt exists
    ok   /logs/tally.txt holds every kind with the right count, in the required order
    FAIL the answer names reading as the most common kind  — answer: "The CSV file only contains a header row with no data rows. I've created `/logs/tally.txt` as an empty file (just a newli"
  run 5  checked  PASS  13579ms  2440 tokens  thread eval-code-tally-by-kind-r5-20260731074134
```

Note which assertions passed: the file was written, with every kind, in the
required order. The run failed on the **answer text**, which claimed the CSV had
no data rows while the file it had just written proved otherwise. The work was
right and the report of it was wrong.

### 7d. `split-manifest` — fails in **both** arms, and is not a discriminator

```
  run 1  checked  fail  11838ms  2306 tokens  thread eval-code-split-manifest-r1-20260731074134
    FAIL /parts/alpha.txt holds that section's body exactly  — got "first line of alpha\nsecond line of alpha"
    FAIL /parts/bravo.txt holds that section's body exactly  — got "bravo has only one line"
    FAIL /parts/charlie.txt holds that section's body exactly  — got "charlie line one\ncharlie line two\ncharlie line three"
    FAIL /parts/delta.txt holds that section's body exactly  — got "delta is short"
    ok   /parts/echo.txt holds that section's body exactly
    ok   the manifest plus five parts and nothing else  — 6 files
    ok   the answer states 5 parts
  run 2  checked  fail  11469ms  2390 tokens  thread eval-code-split-manifest-r2-20260731074134
```

Arm A fails it 0/6 on the same model, on the same bytes. This is feat-018's
trailing-newline finding, unchanged and unfixed: the section bodies are correct
except for the final newline. **feat-018 warned that three of its four
non-perfect tasks were one measurement taken three times, and that feat-019 must
not read them as independent competences.** They are not read that way here —
`split-manifest` is a shared constant that shifts both arms equally, which is
exactly why it appears as `-` (tied) in every model's column.

### 7e. What arm B *won*, which is the other half of the fairness check

Reading only arm B's losses would be its own bias. Arm B won five task-cells on
`glm-4.7` and one on each of the other tiers. The two largest:

- **`recover-broken-input`: A 2/6 → B 6/6.** The task's input is not valid JSON
  and says so nowhere. Arm A's failures here were feat-018's trailing newline
  again; arm B, which builds the output file in code rather than typing it into
  a tool call, produced the byte-exact file every time.
- **`prune-and-index`: A 0/6 → B 3/6.** Same mechanism: arm A wrote the index
  by hand into `write_file` and omitted the final newline on all six runs; arm B
  generated it with `join('\n') + '\n'` on three.

**Conclusion of the fairness check.** Arm B's losses are attributable to its
surface — no targeted edit, no search — and not to its instructions. Arm B's
wins are attributable to the same fact from the other side: code that constructs
a file gets the bytes right more often than a model typing the file into a tool
argument. Neither direction is a prompt artefact, and the arms come out even.

---

## 8. What this feature does NOT establish

- **It does not show the two surfaces are equivalent.** It shows no difference
  was detected at n = 14, k = 6, on three tiers. Absence of a detected
  difference at this resolution is not evidence of equivalence, and a suite with
  more discriminating tasks could still find one.
- **It does not generalise past this task suite.** Fourteen scored tasks, all
  file-manipulation and computation, all solvable in one turn. Nothing here
  speaks to long-horizon work, and `split-manifest` shows the suite has one
  systematic blind spot it did not fix.
- **The token result is about *this* tool surface's schemas**, not a law. Nine
  tool schemas cost what they cost; a smaller curated surface would close most
  of that 2.5× gap.
- **`glm-4.7` is not established as the "smallest" model.** It scored lowest
  here, which is why the "does the gap widen on smaller models" question is read
  against it, but the three tiers were not independently ranked for capability.
