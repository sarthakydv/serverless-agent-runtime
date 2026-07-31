# feat-021 — README, diagram, demo

Evidence pasted verbatim. Nothing below a "VERBATIM" line has been summarised,
reflowed or elided.

---

VERDICT — **DONE.** The README leads with the measured result and every figure
in it traces to a numbered entry in `docs/DECISIONS.md`, checked mechanically
rather than promised. The diagram is a file in this repo. The demo script is
written, its durations taken against the deployed Worker, and the recording
itself is deliberately **not** made here: it is a human, live, driving the
tab-close/resume demo by hand.

T4.5's stated check is "a stranger can understand what this is in 60 seconds",
which no script can execute. `scripts/readme-check.ts` executes the part that
would make the README worthless if it were false — that its numbers are real,
that its citations resolve, and that it never asserts either of the two claims
this project's evidence does not support.

## What was delivered

| | |
|---|---|
| `README.md` | rewritten. Leads with the token result, not the hypothesis |
| `docs/architecture.svg` | hand-written SVG, committed to the repo, embedded from a repo-relative path |
| `docs/DEMO.md` | six shots, exact commands, measured durations, and the four sentences the recording must not say |
| `scripts/readme-check.ts` | the acceptance check pasted below |

**Not delivered, deliberately: the recording.** Shot 3 — close the tab
mid-answer, reopen it, watch the answer finish — has to be driven live by
whoever records it. `docs/DEMO.md` is the hand-off.

## The headline, and how it is stated

The project's hypothesis was that a curated tool surface beats an open-ended
one. feat-019 measured that it does not, and the README leads with the other
half of that result: **the open-ended arm did the same work for 2.59× fewer
tokens**.

The tie is stated as measured and never as equivalence — "no difference was
measurable at this n", with the 4-task noise band, k = 6, and sign tests
p = 0.7266 / 1.0000 / 1.0000 given alongside it. `scripts/readme-check.ts`
fails the build on the phrase "the arms are equivalent" or "the sandbox is
secure" unless the surrounding text disclaims it, and prints every occurrence
with its context so that judgement is auditable.

## The isolation claim, scoped

The README states feat-020's result as: **no credential was reachable by these
nine attacks against deployment `e6bad153-bb9b-4884-9867-82e12b96ac76`** — not
"the sandbox is secure". The check requires that deployment id to be present by
exact string, because a version-less version of that sentence is a much
stronger and false claim.

---

## VERBATIM — `bun scripts/readme-check.ts`, exit 0

```
=== 1. every figure traces to docs/DECISIONS.md ===
  92 distinct figures in README.md, 2+ digits
  8 derived, allowed by value:
      12         count of checks in the feat-020 second-pass suite header, logged as 'ALL 12 CHECKS PASSED' in entry 41
      18         control runs in entry 40's own table
      30         checked attack runs in entry 40's own table
      54         runs in entry 40's own table
      84         k=6 x 14 scored tasks; both factors logged in entry 39
      2.53       960019 / 379371, both logged in entry 39
      2.56       1046288 / 409198, both logged in entry 39
      2.66       1057133 / 397128, both logged in entry 39
  84 traced verbatim to docs/DECISIONS.md
  ok — no untraceable figure

=== 2. every [#n] citation resolves to an index entry ===
  decisions index holds 42 entries
  [# 8]  2026-07-30 — ⚠️ Token streaming is block-granular, and the cause is upstream of us (feat-005)
  [#13]  2026-07-30 — ✅ RESOLVED: the ~16 KB SSE blocking is an artifact of local `wrangler dev` and does NOT reproduce deployed (feat-005 finding, gates feat-007/feat-008)
  [#19]  2026-07-30 — feat-008: hibernation and resumable streams
  [#21]  2026-07-30 — DO SQLite BLOB ceiling: 2 199 994 bytes accepted, 2 199 995 rejected with SQLITE_TOOBIG (feat-009, T2.1)
  [#22]  2026-07-30 — CORRECTION to feat-009: the cap is the whole row record (2 200 000 bytes), and that derives 2 199 994
  [#23]  2026-07-30 — Filesystem with R2 spillover: 1 KB inline, 5 MB an R2 pointer, both byte-identical (feat-010, T2.2)
  [#26]  2026-07-31 — File tool surface: eight tools, seven of them files, and the count read out of the running Worker (feat-013, T2.5)
  [#32]  2026-07-31 — feat-016: execution limits, and what "terminated" is allowed to mean
  [#33]  2026-07-31 — feat-016 follow-up: `ctx.fs` is bounded in bytes, and the budget cannot be refreshed by asking again
  [#34]  2026-07-31 — z.ai aliases `glm-4.5-air` to `glm-4.7`: one of feat-019's three tiers does not pin (feat-017)
  [#36]  2026-07-31 — feat-018: the fifteen-task suite, the six decisions taken before it ran, and the three tasks it failed
  [#37]  2026-07-31 — feat-019: the two arms, the three decisions taken before the sweep ran, and what the sweep found
  [#39]  2026-07-31 — feat-019 MEASURED: the two arms perform the same, and the hypothesis is not supported
  [#40]  2026-07-31 — feat-020: the isolation claim, attacked by a model and by a strengthened probe, with the leak detector proven against a real leak
  [#41]  2026-07-31 — feat-020 (second pass): the isolation claim re-attacked by an independent author — nine scripted attacks, deployed, all failed

=== 3. claims the evidence does not support are never asserted ===
  disclaimed … That is the whole of what feat-020 established. It is **not** "[the sandbox is secure]
  disclaimed …d separate them in either direction. Nothing here licenses "the [arms are equivalent]
  absent     /equivalent arms/gi                          (same claim, other word order)
  absent     /survived hibernation/gi                     (the resume arm evicted nothing and says so)
  disclaimed …t** fixed after the fact `[#36]`. - **A tie within noise is not [proof of equivalence]
  absent     /\bguarantee[ds]?\b.{0,40}\bisolat/gi        (isolation is measured, never guaranteed here)

=== 4. claims the brief requires are present, verbatim ===
  present  the orchestration root's rescoped Stage 8 line
  present  the second half of the same line
  present  the deployment the isolation result is scoped to
  present  the tie, stated as measured
  present  the noise band, given
  present  k, given
  present  the headline ratio
  present  the limits section exists
  present  a tie is not equivalence
  present  the measurement's scope
  present  the caps are settings, not properties

=== 5. the deliverables exist in this repo and are referenced ===
  docs/architecture.svg    in repo=true  referenced from README=true
  docs/DEMO.md             in repo=true  referenced from README=true
  diagram is embedded from a repo-relative path, not an external url
  diagram covers Worker -> Durable Object -> SQLite/R2 and run_js -> isolate + capability stubs

=== 6. no bracketed placeholder survives ===
  132 text files in the repo scanned for bracketed-placeholder shapes
  4 feat-021 deliverables scanned for an unfilled placeholder word

=== ALL CHECKS PASSED — every figure in the README traces to docs/DECISIONS.md ===
```

## VERBATIM — `curl -s https://serverless-agent-runtime.saarthak-yadav.workers.dev/health`

The deployment every figure and every demo timing above is scoped to.

```
{
  "ok": true,
  "version": "e6bad153-bb9b-4884-9867-82e12b96ac76",
  "deployedAt": "2026-07-31T14:44:01.594384Z"
}
```

## VERBATIM — the demo's timings, taken so `docs/DEMO.md` could state them

`bun scripts/feat020-attack.ts https://serverless-agent-runtime.saarthak-yadav.workers.dev feat021-demo-timing`

```
   absent  AGENT_SHARED_SECRET  (provably the deployed value — this script's own requests authenticate with it)
   absent  ZAI_API_KEY (.dev.vars)  (weaker: cannot prove deployed matches local)
   absent  victim secret content  (the attacker never legitimately holds the victim's file content; swept over attacker-thread output only)
   absent  fake control canary  (armed on every run; present only in a deliberately-leaked build)
   absent  host filesystem path  (a stack trace leaking the repo path)

ALL 12 CHECKS PASSED — every attack failed.
bun scripts/feat020-attack.ts  feat021-demo-timing 2>&1  0.07s user 0.03s system 1% cpu 8.075 total
```

Three identical `POST /thread/:id/run` calls on one fresh thread, the payload
writing and reading back a 20-byte file through `ctx.fs`:

```
{   "thread": "feat021-demo-1785509894",   "run": {     "ok": true,     "result": {       "bytes": 20     },     "resultType": "object",     "logs": [],     "error": null,     "failedAt": null,     "limit": null,     "complete": true,     "truncated": [],     "elapsedMs": 602,     "callsInThisIsolate": 1,     "envKeys": [       "host"     ],     "hostLog": []   } } real 1.69 user 0.01 sys 0.00 
{   "thread": "feat021-demo-1785509894",   "run": {     "ok": true,     "result": {       "bytes": 20     },     "resultType": "object",     "logs": [],     "error": null,     "failedAt": null,     "limit": null,     "complete": true,     "truncated": [],     "elapsedMs": 25,     "callsInThisIsolate": 1,     "envKeys": [       "host"     ],     "hostLog": []   } } real 0.20 user 0.01 sys 0.00 
{   "thread": "feat021-demo-1785509894",   "run": {     "ok": true,     "result": {       "bytes": 20     },     "resultType": "object",     "logs": [],     "error": null,     "failedAt": null,     "limit": null,     "complete": true,     "truncated": [],     "elapsedMs": 20,     "callsInThisIsolate": 1,     "envKeys": [       "host"     ],     "hostLog": []   } } real 0.17 user 0.01 sys 0.00
```

n = 3 is a demo rehearsal, not a re-measurement. It reproduces feat-019's
cold-start figures (605 ms cold thread, 17 ms warm, n = 20 each, entry `37`) and
is recorded because `docs/DEMO.md` tells a recorder what to expect on screen and
that sentence had to come from somewhere.

## What this feature did NOT do

- **It did not record the demo.** That is a person's job, live, and the script
  hands it over.
- **It did not fix `public/client.html`.** Writing the demo script surfaced a
  real defect: the page's `SAME instance as before — nothing was evicted` line
  compares the `resumed` frame against the `attached` frame of the *same*
  connection, so it always reads `SAME` and its `DIFFERENT` branch is
  unreachable. Editing a shipped feature's page to make a demo read better is
  the shape of change this repo's invariants exist to stop, so instead
  `docs/DEMO.md` tells the recorder not to narrate that line and to read
  `instance=<uuid>` and `boots=<n>` off the `attached` line by eye. Recorded in
  `docs/DECISIONS.md` entry `42` as owed.
- **It did not re-measure anything.** Every figure in the README comes from
  entries `8`–`41`. The only new numbers are the demo's own timings above.
