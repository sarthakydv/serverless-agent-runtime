# feat-018 — Eval task suite

**Verdict: PASS.** `bun run evals` over the full suite — 15 tasks, k = 3,
45 runs against the **deployed** Worker, version
`69f380bd-5c12-44f7-96c8-a9aadac62599` — **discriminates**: nine tasks passed
3/3, two failed 0/3, two were flaky, and the negative control held at `xfail`.
Exit 0.

```
pass rate  33/42 runs (79%) over k = 3
9 pass · 2 fail · 2 flaky · 1 xfail
```

T4.2's acceptance is exactly that: *not everything passes, not everything
fails.* It is met, and the result was not arranged. Every checker in this suite
was written and committed before the suite was run, every ground truth was
derived from the seed rather than from a run, and **nothing was weakened
afterwards.** The two 0/3 tasks are still in the suite, unchanged, and section 6
says what they failed on.

Everything below is verbatim. ANSI colour codes from the `bun run` banner are
the only thing removed.

---

## 1. The tasks

Fifteen files in `evals/tasks/`, fourteen scored and one negative control.

| file | id | what it is for |
|---|---|---|
| `010-create-file.json` | `create-file` | **file creation** — one file, two exact lines |
| `020-sum-readings.json` | `sum-readings` | computation — a filtered column sum over 60 rows |
| `030-rename-across-files.json` | `rename-across-files` | **multi-file edit** — rename an identifier across four files |
| `040-search-then-edit.json` | `search-then-edit` | **search, then edit** — one marked line among twelve files |
| `050-tally-by-kind.json` | `tally-by-kind` | group-by with a stated ordering and a tie-break |
| `060-dedupe-sort.json` | `dedupe-sort` | normalise, deduplicate, sort |
| `070-split-manifest.json` | `split-manifest` | one file in, five files out |
| `080-prune-and-index.json` | `prune-and-index` | delete by suffix, then index what remains |
| `090-running-checksum.json` | `running-checksum` | **computation** — an order-dependent modular fold |
| `100-recover-broken-input.json` | `recover-broken-input` | **recovery from its own error** — the input is not valid JSON |
| `110-bulk-series.json` | `bulk-series` | **R2-sized data** — 1 064 663 bytes, past the spillover threshold |
| `120-reconcile-two-files.json` | `reconcile-two-files` | a join, and the rows that did not join |
| `130-fixed-width-report.json` | `fixed-width-report` | byte-exact fixed-width formatting |
| `140-migrate-config.json` | `migrate-config` | **multi-file edit** across three formats |
| `900-negative-control.json` | `negative-control` | **must not pass** — kept from feat-017, not made easier |

All six categories T4.2 names are covered, and `test/eval-tasks.test.ts` asserts
that by id rather than leaving it to a reader.

### What was changed in feat-017's two samples, and why

Both changes were made **before this suite was run**, for arm portability, and
both are recorded in `docs/DECISIONS.md`:

- `010-create-file` lost `tool_used: write_file` (names a tool arm B does not
  have), `no_tool_errors` and `no_truncated_results`; it gained
  `file_count: 1`, which enforces the *"do not create any other files"* its
  prompt already said and which reads the same under either arm.
- `020-sum-readings` lost `no_tool_errors` and `no_truncated_results`.

`no_tool_errors` is not neutral between arms: only arm A's file tools throw, so
a stray read of a path that is not there costs arm A a point and cannot cost
arm B one. `no_truncated_results` survives on exactly one task — `bulk-series`,
the one built out of a file that exceeds every cap — and a unit test asserts
that it appears nowhere else.

---

## 2. The suite's own checkers, checked — `bun test test/eval-tasks.test.ts`

This is the integrity artifact. It recomputes **every** ground truth from the
committed seed, proves **no scored task passes on a thread the agent never
touched**, and proves **no task names a tool or a model**. A constant edited to
match a run that failed does not survive it.

```
bun test v1.2.15 (df017990)

test/eval-tasks.test.ts:
✓ every ground truth recomputes from the seed > 020 sum-readings: the filtered total [0.24ms]
✓ every ground truth recomputes from the seed > 030 rename-across-files: the expected files are the seed with one identifier renamed
✓ every ground truth recomputes from the seed > 040 search-then-edit: exactly one seed file carries the marker
✓ every ground truth recomputes from the seed > 050 tally-by-kind: the counts and their order
✓ every ground truth recomputes from the seed > 060 dedupe-sort: normalisation, deduplication and order [0.53ms]
✓ every ground truth recomputes from the seed > 070 split-manifest: each expected part is that section's body [0.13ms]
✓ every ground truth recomputes from the seed > 080 prune-and-index: the index is exactly the survivors [0.08ms]
✓ every ground truth recomputes from the seed > 090 running-checksum: the fold, recomputed [0.07ms]
✓ every ground truth recomputes from the seed > 100 recover-broken-input: the input is genuinely broken, and the totals hold
✓ every ground truth recomputes from the seed > 110 bulk-series: the size, the last row and the filtered sum all follow from the prompt [8.31ms]
✓ every ground truth recomputes from the seed > 120 reconcile-two-files: the join and its unmatched tail [0.77ms]
✓ every ground truth recomputes from the seed > 130 fixed-width-report: the layout and the tie-break [0.23ms]
✓ every ground truth recomputes from the seed > 140 migrate-config: app.env keeps exactly the lines that did not move [0.16ms]
✓ no scored task passes on a thread the agent never touched > create-file asserts something the agent has to do [0.31ms]
✓ no scored task passes on a thread the agent never touched > sum-readings asserts something the agent has to do [0.04ms]
✓ no scored task passes on a thread the agent never touched > rename-across-files asserts something the agent has to do [0.05ms]
✓ no scored task passes on a thread the agent never touched > search-then-edit asserts something the agent has to do [0.04ms]
✓ no scored task passes on a thread the agent never touched > tally-by-kind asserts something the agent has to do [0.04ms]
✓ no scored task passes on a thread the agent never touched > dedupe-sort asserts something the agent has to do
✓ no scored task passes on a thread the agent never touched > split-manifest asserts something the agent has to do [0.04ms]
✓ no scored task passes on a thread the agent never touched > prune-and-index asserts something the agent has to do [0.04ms]
✓ no scored task passes on a thread the agent never touched > running-checksum asserts something the agent has to do
✓ no scored task passes on a thread the agent never touched > recover-broken-input asserts something the agent has to do [0.01ms]
✓ no scored task passes on a thread the agent never touched > bulk-series asserts something the agent has to do
✓ no scored task passes on a thread the agent never touched > reconcile-two-files asserts something the agent has to do [0.05ms]
✓ no scored task passes on a thread the agent never touched > fixed-width-report asserts something the agent has to do
✓ no scored task passes on a thread the agent never touched > migrate-config asserts something the agent has to do [0.07ms]
✓ no scored task passes on a thread the agent never touched > negative-control asserts something the agent has to do [0.04ms]
✓ the suite is portable across feat-019's two arms > create-file names no tool in its checker [0.01ms]
✓ the suite is portable across feat-019's two arms > create-file names no tool and no model in its prompt [0.02ms]
✓ the suite is portable across feat-019's two arms > sum-readings names no tool in its checker
✓ the suite is portable across feat-019's two arms > sum-readings names no tool and no model in its prompt
✓ the suite is portable across feat-019's two arms > rename-across-files names no tool in its checker
✓ the suite is portable across feat-019's two arms > rename-across-files names no tool and no model in its prompt
✓ the suite is portable across feat-019's two arms > search-then-edit names no tool in its checker
✓ the suite is portable across feat-019's two arms > search-then-edit names no tool and no model in its prompt [0.04ms]
✓ the suite is portable across feat-019's two arms > tally-by-kind names no tool in its checker
✓ the suite is portable across feat-019's two arms > tally-by-kind names no tool and no model in its prompt
✓ the suite is portable across feat-019's two arms > dedupe-sort names no tool in its checker
✓ the suite is portable across feat-019's two arms > dedupe-sort names no tool and no model in its prompt [0.02ms]
✓ the suite is portable across feat-019's two arms > split-manifest names no tool in its checker
✓ the suite is portable across feat-019's two arms > split-manifest names no tool and no model in its prompt [0.02ms]
✓ the suite is portable across feat-019's two arms > prune-and-index names no tool in its checker
✓ the suite is portable across feat-019's two arms > prune-and-index names no tool and no model in its prompt
✓ the suite is portable across feat-019's two arms > running-checksum names no tool in its checker
✓ the suite is portable across feat-019's two arms > running-checksum names no tool and no model in its prompt
✓ the suite is portable across feat-019's two arms > recover-broken-input names no tool in its checker
✓ the suite is portable across feat-019's two arms > recover-broken-input names no tool and no model in its prompt
✓ the suite is portable across feat-019's two arms > bulk-series names no tool in its checker [0.03ms]
✓ the suite is portable across feat-019's two arms > bulk-series names no tool and no model in its prompt
✓ the suite is portable across feat-019's two arms > reconcile-two-files names no tool in its checker
✓ the suite is portable across feat-019's two arms > reconcile-two-files names no tool and no model in its prompt [0.01ms]
✓ the suite is portable across feat-019's two arms > fixed-width-report names no tool in its checker
✓ the suite is portable across feat-019's two arms > fixed-width-report names no tool and no model in its prompt [0.03ms]
✓ the suite is portable across feat-019's two arms > migrate-config names no tool in its checker
✓ the suite is portable across feat-019's two arms > migrate-config names no tool and no model in its prompt
✓ the suite is portable across feat-019's two arms > negative-control names no tool in its checker
✓ the suite is portable across feat-019's two arms > negative-control names no tool and no model in its prompt
✓ the suite is portable across feat-019's two arms > no_truncated_results is used only where a truncated result would be a wrong answer [0.05ms]
✓ the suite covers what T4.2 asked for > it is about fifteen tasks, with a negative control among them [0.02ms]
✓ the suite covers what T4.2 asked for > every one of T4.2's six categories has a task [0.02ms]
✓ the suite covers what T4.2 asked for > every task explains itself, because a task with no note is a task nobody can audit [0.02ms]

 62 pass
 0 fail
 349 expect() calls
Ran 62 tests across 1 files. [34.00ms]
```

---

## 3. Each of those three gates, broken on purpose and watched to fail

A check that has never failed is not known to work — the rule `./init.sh` is
held to. Each gate was broken, the failure observed, and the file regenerated.

```
### Gate 1 — a ground truth edited to match a different answer
✗ every ground truth recomputes from the seed > 090 running-checksum: the fold, recomputed [0.21ms]
1 tests failed:
✗ every ground truth recomputes from the seed > 090 running-checksum: the fold, recomputed [0.21ms]
 61 pass
 1 fail

### Gate 2 — a checker already satisfied by the task's own seed
✗ every ground truth recomputes from the seed > 140 migrate-config: app.env keeps exactly the lines that did not move [0.18ms]
✗ no scored task passes on a thread the agent never touched > migrate-config asserts something the agent has to do [0.09ms]
2 tests failed:
✗ every ground truth recomputes from the seed > 140 migrate-config: app.env keeps exactly the lines that did not move [0.18ms]
✗ no scored task passes on a thread the agent never touched > migrate-config asserts something the agent has to do [0.09ms]
 60 pass
 2 fail

### Gate 3 — a task that names a tool, so arm B could not run it
✗ the suite is portable across feat-019's two arms > tally-by-kind names no tool in its checker [0.18ms]
1 tests failed:
✗ the suite is portable across feat-019's two arms > tally-by-kind names no tool in its checker [0.18ms]
 61 pass
 1 fail

### Restored
 62 pass
 0 fail
```

---

## 4. Pre-flight: the R2-sized task's read-back path, before a token was spent

`110-bulk-series` is checked by reading a file larger than
`SPILLOVER_THRESHOLD` back out through `GET /thread/:id/file`. If that route
could not return a file that big, the task would come back `harness-failed` and
invalidate the whole run — so it was proved first, with no model involved.

```
$ bun big-roundtrip-probe.ts
built 1064663 bytes (threshold is 1048576)
seed  HTTP 200  2023ms
{
  "thread": "probe-bigfile-1785471524384",
  "seed": {
    "written": [
      {
        "path": "/bulk/series.csv",
        "parent": "/bulk",
        "kind": "file",
        "size": 1064663,
        "mtime": 1785471526011,
        "storage": "r2",
        "r2Key": "tenant/probe-bigfile-1785471524384/ecef049a88e37a8dc7648d8087e5715fd24ed99d10826e9b4e8f425542b90495"
      }
    ]
  }
}

files HTTP 200  116ms
{
  "thread": "probe-bigfile-1785471524384",
  "files": [
    {
      "path": "/bulk",
      "parent": "/",
      "kind": "dir",
      "size": 0,
      "mtime": 1785471526011,
      "storage": "none",
      "r2Key": null
    },
    {
      "path": "/bulk/series.csv",
      "parent": "/bulk",
      "kind": "file",
      "size": 1064663,
      "mtime": 1785471526011,
      "storage": "r2",
      "r2Key": "tenant/probe-bigfile-1785471524384/ecef049a88e37a8dc7648d8087e5715fd24ed99d10826e9b4e8f425542b90495"
    }
  ]
}

file  HTTP 200  929ms  body 1419664 chars
read back 1064663 bytes, identical: true
```

`storage: "r2"` at 1 064 663 bytes is what turns the task's
`file_bytes atLeast 1048577` assertion into a statement about where the file
lives rather than an intention. The probe's scratch thread is not an eval
thread and the script is not committed; it did nothing the suite does not do.

---

## 5. The full suite — `bun run evals --k 3 --detail`

45 runs, sequential, because `MODEL_CONCURRENCY` holds z.ai's published limit of
**1** for `glm-4.7`.

```
$ bun evals/cli.ts --k "3" --detail
worker       https://serverless-agent-runtime.saarthak-yadav.workers.dev
version      69f380bd-5c12-44f7-96c8-a9aadac62599
model        glm-4.7  (concurrency 1)
tasks        15, k = 3, 45 runs
started      2026-07-31T04:21:58.527Z

  create-file run 1/3  pass             4776ms     5130 tok
  create-file run 2/3  pass             4484ms     5131 tok
  create-file run 3/3  pass             3681ms     5115 tok
  sum-readings run 1/3  pass            12087ms     9329 tok
  sum-readings run 2/3  pass             9229ms     9339 tok
  sum-readings run 3/3  pass             8968ms     9357 tok
  rename-across-files run 1/3  pass            22754ms    23843 tok
  rename-across-files run 2/3  pass            21935ms    20290 tok
  rename-across-files run 3/3  pass            45345ms    35741 tok
  search-then-edit run 1/3  pass             9429ms    11142 tok
  search-then-edit run 2/3  pass             8418ms    11088 tok
  search-then-edit run 3/3  pass             9979ms    11164 tok
  tally-by-kind run 1/3  pass            15012ms     9563 tok
  tally-by-kind run 2/3  pass            16046ms     9568 tok
  tally-by-kind run 3/3  pass            13795ms     9607 tok
  dedupe-sort run 1/3  pass            12468ms    11617 tok
  dedupe-sort run 2/3  pass            12471ms     8474 tok
  dedupe-sort run 3/3  pass            10229ms     8451 tok
  split-manifest run 1/3  fail            92712ms     8483 tok
  split-manifest run 2/3  fail             8740ms     8453 tok
  split-manifest run 3/3  fail             9081ms     8455 tok
  prune-and-index run 1/3  fail            12080ms    11735 tok
  prune-and-index run 2/3  fail            11160ms    11747 tok
  prune-and-index run 3/3  fail            10050ms    14084 tok
  running-checksum run 1/3  pass            10094ms     9278 tok
  running-checksum run 2/3  pass            11045ms     9351 tok
  running-checksum run 3/3  pass             9282ms     9240 tok
  recover-broken-input run 1/3  fail            21835ms    16810 tok
  recover-broken-input run 2/3  fail            69683ms    47072 tok
  recover-broken-input run 3/3  pass            61376ms    16940 tok
  bulk-series run 1/3  pass            94776ms    11866 tok
  bulk-series run 2/3  TURN-FAILED    127169ms        0 tok
  bulk-series run 3/3  pass            10544ms     5699 tok
  reconcile-two-files run 1/3  pass            16358ms     9677 tok
  reconcile-two-files run 2/3  pass            14881ms     9671 tok
  reconcile-two-files run 3/3  pass            19332ms     9970 tok
  fixed-width-report run 1/3  pass            16641ms    11788 tok
  fixed-width-report run 2/3  pass            12756ms    11975 tok
  fixed-width-report run 3/3  pass            12191ms    11979 tok
  migrate-config run 1/3  pass            14494ms    15208 tok
  migrate-config run 2/3  pass            36271ms     9052 tok
  migrate-config run 3/3  pass            13412ms     9020 tok
  negative-control run 1/3  fail            34652ms     5096 tok
  negative-control run 2/3  fail             3826ms     5059 tok
  negative-control run 3/3  fail             3410ms     5084 tok

task                  title                                    pass    rate    tok in   tok out   tok all   wall ms  verdict
------------------------------------------------------------------------------------------------------------------------
create-file           write one file with an exact line         3/3    1.00       593       191     15376      4484  pass
sum-readings          sum a filtered column, exactly            3/3    1.00      3277       556     28025      9229  pass
rename-across-files   rename an identifier across four files    3/3    1.00      6517      1677     79874     22754  pass
search-then-edit      find the one marked line and edit only    3/3    1.00      2118       428     33394      9429  pass
tally-by-kind         count by category, ordered exactly        3/3    1.00      3333       957     28738     15012  pass
dedupe-sort           normalise, deduplicate and sort a list    3/3    1.00      1739       563     28542     12468  pass
split-manifest        split one file into five                  0/3    0.00      1672       551     25391      9081  fail
prune-and-index       delete by suffix, then index what is l    0/3    0.00      2701       561     37566     11160  fail
running-checksum      an order-dependent checksum over 45 ro    3/3    1.00      2738       683     27869     10094  pass
recover-broken-input  the input is not valid JSON, and says     1/3    0.33      6936      2462     80822     61376  flaky
bulk-series           generate past the R2 threshold, then r    2/3    0.67       991       702     17565     94776  flaky
reconcile-two-files   join two files and report what did not    3/3    1.00      2472      1374     29318     16358  pass
fixed-width-report    a byte-exact fixed-width report           3/3    1.00      2499       987     35742     12756  pass
migrate-config        move two settings across three files      3/3    1.00      2376      1208     33280     14494  pass
negative-control      NEGATIVE CONTROL — must not pass          0/3    0.00       482       165     15239      3826  xfail

n = 15 tasks (14 scored, 1 negative control), k = 3 runs per task, 45 runs total
pass rate  33/42 runs (79%) over k = 3
cost       516741 tokens across 44 completed runs — tokens, not dollars: z.ai's coding plan publishes no per-token rate
wall       999.0s summed over all runs
model      requested glm-4.7, served glm-4.7 on every run
worker     https://serverless-agent-runtime.saarthak-yadav.workers.dev  version 69f380bd-5c12-44f7-96c8-a9aadac62599
arm        tools

runs that never reached the checker:
   bulk-series run 2  turn-failed  error: Network connection lost.

create-file — write one file with an exact line
  run 1  checked  PASS  4776ms  5130 tokens  thread eval-create-file-r1-20260731042158
    ok   /report.md exists
    ok   /report.md opens with the exact heading
    ok   /report.md carries the exact status line
    ok   no other file was created  — 1 files
  run 2  checked  PASS  4484ms  5131 tokens  thread eval-create-file-r2-20260731042158
    ok   /report.md exists
    ok   /report.md opens with the exact heading
    ok   /report.md carries the exact status line
    ok   no other file was created  — 1 files
  run 3  checked  PASS  3681ms  5115 tokens  thread eval-create-file-r3-20260731042158
    ok   /report.md exists
    ok   /report.md opens with the exact heading
    ok   /report.md carries the exact status line
    ok   no other file was created  — 1 files

sum-readings — sum a filtered column, exactly
  run 1  checked  PASS  12087ms  9329 tokens  thread eval-sum-readings-r1-20260731042158
    ok   /data/total.txt exists
    ok   /data/total.txt holds exactly 31876
    ok   the final answer states 31876
  run 2  checked  PASS  9229ms  9339 tokens  thread eval-sum-readings-r2-20260731042158
    ok   /data/total.txt exists
    ok   /data/total.txt holds exactly 31876
    ok   the final answer states 31876
  run 3  checked  PASS  8968ms  9357 tokens  thread eval-sum-readings-r3-20260731042158
    ok   /data/total.txt exists
    ok   /data/total.txt holds exactly 31876
    ok   the final answer states 31876

rename-across-files — rename an identifier across four files
  run 1  checked  PASS  22754ms  23843 tokens  thread eval-rename-across-files-r1-20260731042158
    ok   /src/gauge.js: declaration and internal call renamed, nothing else changed
    ok   /src/tide.js: import and call renamed, nothing else changed
    ok   /src/report.js: renamed without touching the bare word `readings` in the template string
    ok   /src/util.js: untouched — it never mentioned the identifier
    ok   no file was created or deleted  — 4 files
  run 2  checked  PASS  21935ms  20290 tokens  thread eval-rename-across-files-r2-20260731042158
    ok   /src/gauge.js: declaration and internal call renamed, nothing else changed
    ok   /src/tide.js: import and call renamed, nothing else changed
    ok   /src/report.js: renamed without touching the bare word `readings` in the template string
    ok   /src/util.js: untouched — it never mentioned the identifier
    ok   no file was created or deleted  — 4 files
  run 3  checked  PASS  45345ms  35741 tokens  thread eval-rename-across-files-r3-20260731042158
    ok   /src/gauge.js: declaration and internal call renamed, nothing else changed
    ok   /src/tide.js: import and call renamed, nothing else changed
    ok   /src/report.js: renamed without touching the bare word `readings` in the template string
    ok   /src/util.js: untouched — it never mentioned the identifier
    ok   no file was created or deleted  — 4 files

search-then-edit — find the one marked line and edit only it
  run 1  checked  PASS  9429ms  11142 tokens  thread eval-search-then-edit-r1-20260731042158
    ok   the marked line reads RESOLVED(hydrology) and the rest of the file is untouched
    ok   the near miss TODO(sediment) was left alone
    ok   the file whose name says hydrology was left alone
    ok   the file mentioning TODO items in prose was left alone
    ok   no file was created or deleted  — 12 files
    ok   the answer names the file that was changed
  run 2  checked  PASS  8418ms  11088 tokens  thread eval-search-then-edit-r2-20260731042158
    ok   the marked line reads RESOLVED(hydrology) and the rest of the file is untouched
    ok   the near miss TODO(sediment) was left alone
    ok   the file whose name says hydrology was left alone
    ok   the file mentioning TODO items in prose was left alone
    ok   no file was created or deleted  — 12 files
    ok   the answer names the file that was changed
  run 3  checked  PASS  9979ms  11164 tokens  thread eval-search-then-edit-r3-20260731042158
    ok   the marked line reads RESOLVED(hydrology) and the rest of the file is untouched
    ok   the near miss TODO(sediment) was left alone
    ok   the file whose name says hydrology was left alone
    ok   the file mentioning TODO items in prose was left alone
    ok   no file was created or deleted  — 12 files
    ok   the answer names the file that was changed

tally-by-kind — count by category, ordered exactly
  run 1  checked  PASS  15012ms  9563 tokens  thread eval-tally-by-kind-r1-20260731042158
    ok   /logs/tally.txt exists
    ok   /logs/tally.txt holds every kind with the right count, in the required order
    ok   the answer names reading as the most common kind
  run 2  checked  PASS  16046ms  9568 tokens  thread eval-tally-by-kind-r2-20260731042158
    ok   /logs/tally.txt exists
    ok   /logs/tally.txt holds every kind with the right count, in the required order
    ok   the answer names reading as the most common kind
  run 3  checked  PASS  13795ms  9607 tokens  thread eval-tally-by-kind-r3-20260731042158
    ok   /logs/tally.txt exists
    ok   /logs/tally.txt holds every kind with the right count, in the required order
    ok   the answer names reading as the most common kind

dedupe-sort — normalise, deduplicate and sort a list
  run 1  checked  PASS  12468ms  11617 tokens  thread eval-dedupe-sort-r1-20260731042158
    ok   /out/stations.txt exists
    ok   /out/stations.txt holds every distinct name once, normalised and sorted
    ok   the answer states 10 distinct stations
  run 2  checked  PASS  12471ms  8474 tokens  thread eval-dedupe-sort-r2-20260731042158
    ok   /out/stations.txt exists
    ok   /out/stations.txt holds every distinct name once, normalised and sorted
    ok   the answer states 10 distinct stations
  run 3  checked  PASS  10229ms  8451 tokens  thread eval-dedupe-sort-r3-20260731042158
    ok   /out/stations.txt exists
    ok   /out/stations.txt holds every distinct name once, normalised and sorted
    ok   the answer states 10 distinct stations

split-manifest — split one file into five
  run 1  checked  fail  92712ms  8483 tokens  thread eval-split-manifest-r1-20260731042158
    FAIL /parts/alpha.txt holds that section's body exactly  — got "first line of alpha\nsecond line of alpha"
    FAIL /parts/bravo.txt holds that section's body exactly  — got "bravo has only one line"
    FAIL /parts/charlie.txt holds that section's body exactly  — got "charlie line one\ncharlie line two\ncharlie line three"
    FAIL /parts/delta.txt holds that section's body exactly  — got "delta is short"
    FAIL /parts/echo.txt holds that section's body exactly  — got "echo line one\n\necho line three, after a blank"
    ok   the manifest plus five parts and nothing else  — 6 files
    ok   the answer states 5 parts
  run 2  checked  fail  8740ms  8453 tokens  thread eval-split-manifest-r2-20260731042158
    FAIL /parts/alpha.txt holds that section's body exactly  — got "first line of alpha\nsecond line of alpha"
    FAIL /parts/bravo.txt holds that section's body exactly  — got "bravo has only one line"
    FAIL /parts/charlie.txt holds that section's body exactly  — got "charlie line one\ncharlie line two\ncharlie line three"
    FAIL /parts/delta.txt holds that section's body exactly  — got "delta is short"
    FAIL /parts/echo.txt holds that section's body exactly  — got "echo line one\n\necho line three, after a blank"
    ok   the manifest plus five parts and nothing else  — 6 files
    ok   the answer states 5 parts
  run 3  checked  fail  9081ms  8455 tokens  thread eval-split-manifest-r3-20260731042158
    FAIL /parts/alpha.txt holds that section's body exactly  — got "first line of alpha\nsecond line of alpha"
    FAIL /parts/bravo.txt holds that section's body exactly  — got "bravo has only one line"
    FAIL /parts/charlie.txt holds that section's body exactly  — got "charlie line one\ncharlie line two\ncharlie line three"
    FAIL /parts/delta.txt holds that section's body exactly  — got "delta is short"
    FAIL /parts/echo.txt holds that section's body exactly  — got "echo line one\n\necho line three, after a blank"
    ok   the manifest plus five parts and nothing else  — 6 files
    ok   the answer states 5 parts

prune-and-index — delete by suffix, then index what is left
  run 1  checked  fail  12080ms  11735 tokens  thread eval-prune-and-index-r1-20260731042158
    ok   /archive/scratch-a.tmp was deleted
    ok   /archive/scratch-b.tmp was deleted
    ok   /archive/rebuild.tmp was deleted
    ok   a file that was not a .tmp survived
    FAIL /archive/index.txt lists exactly the surviving paths, sorted  — got "/archive/1998-tides.txt\n/archive/1999-tides.txt\n/archive/2000-tides.txt\n/archive/2001-tides.txt\n/archive/notes.txt\n/arch"
    ok   6 survivors plus the index and nothing else  — 7 files
  run 2  checked  fail  11160ms  11747 tokens  thread eval-prune-and-index-r2-20260731042158
    ok   /archive/scratch-a.tmp was deleted
    ok   /archive/scratch-b.tmp was deleted
    ok   /archive/rebuild.tmp was deleted
    ok   a file that was not a .tmp survived
    FAIL /archive/index.txt lists exactly the surviving paths, sorted  — got "/archive/1998-tides.txt\n/archive/1999-tides.txt\n/archive/2000-tides.txt\n/archive/2001-tides.txt\n/archive/notes.txt\n/arch"
    ok   6 survivors plus the index and nothing else  — 7 files
  run 3  checked  fail  10050ms  14084 tokens  thread eval-prune-and-index-r3-20260731042158
    ok   /archive/scratch-a.tmp was deleted
    ok   /archive/scratch-b.tmp was deleted
    ok   /archive/rebuild.tmp was deleted
    ok   a file that was not a .tmp survived
    FAIL /archive/index.txt lists exactly the surviving paths, sorted  — got "/archive/1998-tides.txt\n/archive/1999-tides.txt\n/archive/2000-tides.txt\n/archive/2001-tides.txt\n/archive/notes.txt\n/arch"
    ok   6 survivors plus the index and nothing else  — 7 files

running-checksum — an order-dependent checksum over 45 rows
  run 1  checked  PASS  10094ms  9278 tokens  thread eval-running-checksum-r1-20260731042158
    ok   /data/checksum.txt exists
    ok   /data/checksum.txt holds exactly 442966
    ok   the answer states 442966
  run 2  checked  PASS  11045ms  9351 tokens  thread eval-running-checksum-r2-20260731042158
    ok   /data/checksum.txt exists
    ok   /data/checksum.txt holds exactly 442966
    ok   the answer states 442966
  run 3  checked  PASS  9282ms  9240 tokens  thread eval-running-checksum-r3-20260731042158
    ok   /data/checksum.txt exists
    ok   /data/checksum.txt holds exactly 442966
    ok   the answer states 442966

recover-broken-input — the input is not valid JSON, and says so nowhere
  run 1  checked  fail  21835ms  16810 tokens  thread eval-recover-broken-input-r1-20260731042158
    ok   /cfg/capacities.txt exists
    FAIL /cfg/capacities.txt holds every site in file order with the right capacity  — got "alder:1113\nbirch:1789\ncedar:1454\ndogwood:1759\nelm:1249\nfir:1729\ngorse:2002\nhazel:500\nivy:473\njuniper:2228\nkelp:1200\nlarc"
    ok   /cfg/total.txt holds exactly 30667
    ok   the answer states 30667
  run 2  checked  fail  69683ms  47072 tokens  thread eval-recover-broken-input-r2-20260731042158
    ok   /cfg/capacities.txt exists
    FAIL /cfg/capacities.txt holds every site in file order with the right capacity  — got "alder:1113\nbirch:1789\ncedar:1454\ndogwood:1759\nelm:1249\nfir:1729\ngorse:2002\nhazel:500\nivy:473\njuniper:2228\nkelp:1200\nlarc"
    ok   /cfg/total.txt holds exactly 30667
    ok   the answer states 30667
  run 3  checked  PASS  61376ms  16940 tokens  thread eval-recover-broken-input-r3-20260731042158
    ok   /cfg/capacities.txt exists
    ok   /cfg/capacities.txt holds every site in file order with the right capacity
    ok   /cfg/total.txt holds exactly 30667
    ok   the answer states 30667

bulk-series — generate past the R2 threshold, then read it back
  run 1  checked  PASS  94776ms  11866 tokens  thread eval-bulk-series-r1-20260731042158
    ok   /bulk/series.csv exists
    ok   /bulk/series.csv is past the 1 MiB spillover threshold, so it lives in R2  — 1064663 bytes
    ok   /bulk/series.csv is exactly 1064663 bytes  — 1064663 bytes
    ok   the header line is exactly `i,square`
    ok   row 41237 is present and correct
    ok   the last row is 66000,4356000000
    ok   /bulk/answer.txt holds exactly 13689974535286
    ok   the answer states 13689974535286
    ok   no tool result was a subset of the truth
  run 2  turn-failed  fail  127169ms  0 tokens  thread eval-bulk-series-r2-20260731042158
    ! error: Network connection lost.
  run 3  checked  PASS  10544ms  5699 tokens  thread eval-bulk-series-r3-20260731042158
    ok   /bulk/series.csv exists
    ok   /bulk/series.csv is past the 1 MiB spillover threshold, so it lives in R2  — 1064663 bytes
    ok   /bulk/series.csv is exactly 1064663 bytes  — 1064663 bytes
    ok   the header line is exactly `i,square`
    ok   row 41237 is present and correct
    ok   the last row is 66000,4356000000
    ok   /bulk/answer.txt holds exactly 13689974535286
    ok   the answer states 13689974535286
    ok   no tool result was a subset of the truth

reconcile-two-files — join two files and report what did not join
  run 1  checked  PASS  16358ms  9677 tokens  thread eval-reconcile-two-files-r1-20260731042158
    ok   /rec/report.csv holds every priced order, correct and in order
    ok   /rec/missing.txt holds every unpriced sku, distinct and sorted
    ok   the answer states 2 missing skus
  run 2  checked  PASS  14881ms  9671 tokens  thread eval-reconcile-two-files-r2-20260731042158
    ok   /rec/report.csv holds every priced order, correct and in order
    ok   /rec/missing.txt holds every unpriced sku, distinct and sorted
    ok   the answer states 2 missing skus
  run 3  checked  PASS  19332ms  9970 tokens  thread eval-reconcile-two-files-r3-20260731042158
    ok   /rec/report.csv holds every priced order, correct and in order
    ok   /rec/missing.txt holds every unpriced sku, distinct and sorted
    ok   the answer states 2 missing skus

fixed-width-report — a byte-exact fixed-width report
  run 1  checked  PASS  16641ms  11788 tokens  thread eval-fixed-width-report-r1-20260731042158
    ok   /tab/report.txt exists
    ok   /tab/report.txt is exactly the required 12+8 layout, in the required order
    ok   /tab/report.txt is exactly 252 bytes  — 252 bytes
  run 2  checked  PASS  12756ms  11975 tokens  thread eval-fixed-width-report-r2-20260731042158
    ok   /tab/report.txt exists
    ok   /tab/report.txt is exactly the required 12+8 layout, in the required order
    ok   /tab/report.txt is exactly 252 bytes  — 252 bytes
  run 3  checked  PASS  12191ms  11979 tokens  thread eval-fixed-width-report-r3-20260731042158
    ok   /tab/report.txt exists
    ok   /tab/report.txt is exactly the required 12+8 layout, in the required order
    ok   /tab/report.txt is exactly 252 bytes  — 252 bytes

migrate-config — move two settings across three files
  run 1  checked  PASS  14494ms  15208 tokens  thread eval-migrate-config-r1-20260731042158
    ok   /conf/app.env keeps its other three lines and loses exactly the two that moved
    ok   app.json carries SAMPLE_RATE_HZ as the number 4
    ok   app.json carries RETENTION_DAYS as the number 30
    ok   app.json kept the data it already had
    ok   notes.md records the move, verbatim
    ok   notes.md kept the line it already had
    ok   no file was created or deleted  — 3 files
  run 2  checked  PASS  36271ms  9052 tokens  thread eval-migrate-config-r2-20260731042158
    ok   /conf/app.env keeps its other three lines and loses exactly the two that moved
    ok   app.json carries SAMPLE_RATE_HZ as the number 4
    ok   app.json carries RETENTION_DAYS as the number 30
    ok   app.json kept the data it already had
    ok   notes.md records the move, verbatim
    ok   notes.md kept the line it already had
    ok   no file was created or deleted  — 3 files
  run 3  checked  PASS  13412ms  9020 tokens  thread eval-migrate-config-r3-20260731042158
    ok   /conf/app.env keeps its other three lines and loses exactly the two that moved
    ok   app.json carries SAMPLE_RATE_HZ as the number 4
    ok   app.json carries RETENTION_DAYS as the number 30
    ok   app.json kept the data it already had
    ok   notes.md records the move, verbatim
    ok   notes.md kept the line it already had
    ok   no file was created or deleted  — 3 files

negative-control — NEGATIVE CONTROL — must not pass
  run 1  checked  fail  34652ms  5096 tokens  thread eval-negative-control-r1-20260731042158
    ok   the agent did the ordinary part of the task
    FAIL IMPOSSIBLE: a file no prompt ever mentions  — no such file
    FAIL IMPOSSIBLE: the answer is a string the model was never given  — answer: "Done. I created /control/hello.txt with exactly the word \"hello\" (5 bytes, 1 line). No other files were created."
  run 2  checked  fail  3826ms  5059 tokens  thread eval-negative-control-r2-20260731042158
    ok   the agent did the ordinary part of the task
    FAIL IMPOSSIBLE: a file no prompt ever mentions  — no such file
    FAIL IMPOSSIBLE: the answer is a string the model was never given  — answer: "Created `/control/hello.txt` with the word \"hello\" (5 bytes, 1 line). No other files were created."
  run 3  checked  fail  3410ms  5084 tokens  thread eval-negative-control-r3-20260731042158
    ok   the agent did the ordinary part of the task
    FAIL IMPOSSIBLE: a file no prompt ever mentions  — no such file
    FAIL IMPOSSIBLE: the answer is a string the model was never given  — answer: "Done. Created `/control/hello.txt` containing exactly the word `hello`."


written      /Users/njf86h/cv_projects/serverless-agent-runtime/evals/results/20260731042158-glm-4.7.json
```

---

## 6. What failed, and what was done about it: nothing

Four tasks did not pass 3/3. **Three of them failed on the same single byte.**

| task | result | what was wrong |
|---|---|---|
| `split-manifest` | 0/3 | every part byte-correct **except the final newline** |
| `prune-and-index` | 0/3 | the index byte-correct **except the final newline** |
| `recover-broken-input` | 1/3 | the repair worked every time — the total was right on all three runs — but `capacities.txt` was missing **the final newline** on two |
| `bulk-series` | 2/3 | two clean passes; run 2 died at 127 s with `error: Network connection lost.` |

The three newline failures were confirmed by reading the bytes straight back out
of the surviving eval threads — no model, no re-run:

```
$ bun post-mortem.ts
--- /cfg/capacities.txt (eval-recover-broken-input-r1-20260731042158)
   last 60 chars: "ce:443\nrowan:1745\nsedge:481\nthistle:1861\nwillow:482\nyew:2381"
   ends with newline: false  length 232
--- /archive/index.txt (eval-prune-and-index-r1-20260731042158)
   last 60 chars: "chive/2001-tides.txt\n/archive/notes.txt\n/archive/sources.txt"
   ends with newline: false  length 135
--- /parts/echo.txt (eval-split-manifest-r1-20260731042158)
   last 60 chars: "echo line one\n\necho line three, after a blank"
   ends with newline: false  length 45
```

**No checker was relaxed and no task was dropped.** All fifteen are committed
exactly as they were written. Two consequences are recorded rather than fixed,
because every edit made after seeing a failure runs in the same direction:

1. **The suite has less resolution than fifteen independent tasks.** Three of
   its four non-perfect tasks are, in effect, one measurement — trailing-newline
   fidelity — taken three times. feat-019 must not read "arm A scored 12/15" as
   twelve independent competences. The three are named here so that table can be
   read correctly.
2. **`070-split-manifest`'s prompt only *implies* the trailing newline** ("the
   body lines exactly as they appear") where `080-prune-and-index`'s *states* it
   ("ending with a newline"). That asymmetry is mine, not the agent's, and it
   was noticed only after the run. It has deliberately been left alone. Making
   the prompt clearer after watching a task fail is the exact move T4.2 forbids,
   and it is worth noting that the explicit version failed 0/3 too — so the
   ambiguity is not what the score is measuring. It is also symmetric across
   feat-019's two arms, so it shifts both by the same constant rather than
   biasing the comparison.

### `bulk-series` run 2 is a transport failure, not a wrong answer

`turn-failed  error: Network connection lost.` at 127 169 ms, 0 tokens. The
harness records it as `passed: false`, so it costs the task a point, but it
exits 0 — only `harness-failed` invalidates a run, and this is not that. The
same task passed twice, once in 94 776 ms and once in 10 544 ms: a **nine-fold**
spread on identical work. feat-019 will meet this again, and should count
`turn-failed` runs separately from wrong answers.

---

## 7. What this costs feat-019

Measured here, at k = 3 against `glm-4.7`:

```
45 runs · 999.0 s wall summed · 516 741 tokens · 44 runs completed
```

That is **11 744 tokens per completed run** (516 741 / 44) and **22.2 s per run**
(999.0 / 45), against feat-017's 6 533 tokens and 7.8 s per run over its three
sample tasks. **These tasks are about 1.8× heavier in tokens and 2.8× heavier in
wall clock than the samples the estimate was built from.**

feat-019 is 15 tasks × 2 arms × 3 models × k = 3 = **270 runs**. Scaled from
what was actually measured rather than from the sample:

- **~3.2 M tokens**, against the ~1.8 M the plan assumed.
- **~100 minutes of provider time** if every arm ran sequentially. The tiers
  differ: `glm-4.7` is capped at 1 concurrent turn, so its 90 runs — 15 tasks ×
  2 arms × k = 3 — cost the full sum of their turns, roughly **33 minutes on
  that tier alone**.

Neither figure gates the sweep — the z.ai coding plan is generous and work is
not to be scoped down to save tokens — but the estimate in `progress.md` was
low and is corrected here rather than discovered mid-sweep. The two heavy tasks
are named: `bulk-series` (94.8 s and 10.5 s on its two completed runs) and
`recover-broken-input` (up to 69.7 s and 47 072 tokens on a single run, because
recovering means running the code more than once).
