# feat-009 — Measure DO SQLite row ceiling [MEASUREMENT]

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

DONE — [MEASUREMENT], taken against the DEPLOYED Worker (version 23dcec4a-dbd9-427d-812f-89b680344eaa), not local wrangler. `bun run typecheck` clean; `bun test` 47 pass / 0 fail, 160 expect() calls (the probe added two route-parse expects, reverted with it — 160 is the count at HEAD). Threshold set at 1 MiB with stated margin; the route that produced this is reverted (mirrors the SSE-probe precedent 36cf911/1ad3e08), with its source preserved in docs/probes/feat-009-ceiling-probe.md.

WHAT WAS BUILT: a temporary, gated, thread-scoped route GET /thread/:id/ceiling?size=<bytes> (src/ceiling.ts + a DO method + the route; reverted after measurement). The feat-009 history was squashed to one commit, so the probe source is preserved verbatim in docs/probes/feat-009-ceiling-probe.md rather than in a commit hash. Inside the DO it creates a one-row scratch table (id INTEGER PK, blob BLOB), allocates EXACTLY `size` bytes IN THE DO (not posted in the body, so a transport limit cannot masquerade as a SQLite ceiling), fills i&0xff, runs INSERT OR REPLACE … VALUES (1, ?) binding the Uint8Array, and on success reads the row back and compares byteLength. INSERT OR REPLACE on a fixed id keeps the table at one row across the sweep (constant-size DB). On any throw it returns verbatim errorName/errorMessage/String(err). Spends NO model tokens. scripts/ceiling-probe.ts drives a 1024-byte gate, a coarse sweep [256K,512K,1M,1.5M,2M,4M,8M,16M,32M] to first failure, then a binary search of the byte gap, printing every raw response.

RESULT — razor-sharp to a single byte, deterministic across two fresh DO instances and a 3x direct re-confirm:
  largest SUCCESS   2 199 994 bytes (2.0981 MiB)   readBack 2199994, match true
  smallest FAILURE  2 199 995 bytes   (= largest success + 1 byte)

VERBATIM error at the failure size (copied, not paraphrased):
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

VERBATIM output at the largest success (2 199 994 bytes):
  HTTP 200
  {"thread":"feat009","result":{"size":2199994,"ok":true,"written":2199994,"readBack":2199994,"match":true}}

RAW COMMAND OUTPUT — RUN 1 (thread feat009), full sweep:
  worker  https://serverless-agent-runtime.saarthak-yadav.workers.dev
  gate 1024 B -> HTTP 200 ok=true readBack=1024 match=true
  coarse sweep:
    262144 (256 KiB)  -> OK  readBack 262144  match true
    524288 (512 KiB)  -> OK  readBack 524288  match true
    1048576 (1 MiB)   -> OK  readBack 1048576 match true
    1572864 (1.5 MiB) -> OK  readBack 1572864 match true
    2097152 (2 MiB)   -> OK  readBack 2097152 match true
    4194304 (4 MiB)   -> FAIL [Error]
  binary search 2 097 152 (OK) .. 4 194 304 (FAIL), narrowing to one byte:
    3145728 -> FAIL   2621440 -> FAIL   2359296 -> FAIL   2228224 -> FAIL
    2162688 -> OK     2195456 -> OK     2211840 -> FAIL   2203648 -> FAIL
    2199552 -> OK     2201600 -> FAIL   2200576 -> FAIL   2200064 -> FAIL
    2199808 -> OK     2199936 -> OK     2200000 -> FAIL   2199968 -> OK
    2199984 -> OK     2199992 -> OK     2199996 -> FAIL
    2199994 -> OK     2199995 -> FAIL
  confirm: 2199994 -> OK (readBack 2199994 match true); 2199995 -> FAIL
  SUMMARY  largest SUCCESS 2199994 | smallest FAILURE 2199995

RAW COMMAND OUTPUT — RUN 2 (fresh thread feat009-verify), independent end-to-end:
  identical coarse sweep (5 sizes OK through 2 MiB, 4 MiB FAIL)
  identical binary search, converging to the SAME byte:
    2199994 -> OK  readBack 2199994 match true
    2199995 -> FAIL  errorName=Error errorMessage=string or blob too big: SQLITE_TOOBIG
  SUMMARY  largest SUCCESS 2199994 | smallest FAILURE 2199995  (same as run 1)

DETERMINISM — 3x direct re-probe of the two boundary values on feat009:
  trial 1: 2199994 -> ok=True readBack=2199994 match=True ; 2199995 -> ok=False error=string or blob too big: SQLITE_TOOBIG
  trial 2: 2199994 -> ok=True readBack=2199994 match=True ; 2199995 -> ok=False error=string or blob too big: SQLITE_TOOBIG
  trial 3: 2199994 -> ok=True readBack=2199994 match=True ; 2199995 -> ok=False error=string or blob too big: SQLITE_TOOBIG

GATE (deployed): 401 without the secret, 200 with; /health 200 ungated. Route confirmed live only after a 60 s wait for the known non-atomic deploy propagation.

THE ERROR IS SQLITE'S, NOT OURS. `string or blob too big: SQLITE_TOOBIG` is the standard SQLite error for a TEXT/BLOB value exceeding the compiled SQLITE_MAX_LENGTH (upstream default 1e9); Cloudflare's DO SQLite build compiles a lower value. [CORRECTED — see the CORRECTION section at the end of this evidence. This originally read: 'The probe row is (id, blob) and the filesystem's load-bearing value is its content BLOB, and SQLITE_MAX_LENGTH caps a single value (not the row total), so the probe measures exactly the limit feat-010's inline path hits.' The parenthetical is FALSE: the limit is on the whole serialised row record, so the probe's 2-column number is a slight over-estimate of feat-010's usable inline size, not an exact match.] WHY exactly 2 199 994 is now ESTABLISHED (it was recorded as unexplained; the CORRECTION section derives it): the cap is a total row record of 2 200 000 bytes, and 2 199 994 = 2 200 000 - 6, the 6 being the record header of an (INTEGER PRIMARY KEY, BLOB) row. Still not claimed stable across accounts/colos/time.

SPILLOVER THRESHOLD = 1 MiB (1 048 576 bytes). Rule: largest power of two not exceeding half the measured largest-accepted size (half of 2 199 994 ~= 1 099 997; floored to 2^20 = 1 048 576). Margin: failure at 2 199 995, threshold 1 048 576 => 1 151 419 bytes (~1.10 MiB, ~52%) of headroom below the hard failure; the threshold sits at ~47.7% of the largest accepted size. Why half, not nearer the edge: the ceiling is a non-round, unexplained platform constant of unknown stability, so operating at >50% of an unexplained cap couples the filesystem to a number that cannot be vouched for; 2 MiB (the intuitive alternative) would leave only ~102 KB / ~4.6% and break if Cloudflare lowered the limit by 5%. feat-010 IS TO ENCODE SPILLOVER_THRESHOLD = 1 << 20, routing content inline when size <= threshold else to R2, with an acceptance check (1 KB inline, 5 MB R2) consistent on both sides. FORWARD-LOOKING, NOT DONE: feat-010 is still `not-started` and nothing in the codebase defines SPILLOVER_THRESHOLD yet.

NOT ESTABLISHED: why the limit is 2 199 994; that it is the same on other accounts/colos/after platform changes; cost/timing of inline writes near the ceiling (unmeasured); any limit other than single-value BLOB length (total DB size, rows-per-DB, statement complexity are separate SQLite limits, unprobed). Quote as 'measured at 2 199 994 bytes on this deployment, 2026-07-30', never as a guaranteed property of Durable Objects.

=== CORRECTION (verification pass, 2026-07-30) — the cap is the WHOLE ROW RECORD (2 200 000 B) ===

The headline deployed measurement STANDS UNCHANGED and was reconfirmed: 2 199 994 bytes accepted, 2 199 995 rejected with `string or blob too big: SQLITE_TOOBIG`, on a 2-column (id INTEGER PRIMARY KEY, blob BLOB) row. What was wrong was the INTERPRETATION.

HOW IT SURFACED: the reverted probe (source preserved in docs/probes/feat-009-ceiling-probe.md) was restored to re-measure, with one extra column (pad TEXT) so the row shape could be varied. Against local `wrangler dev` the boundary landed at 2 199 993 accepted / 2 199 994 rejected — exactly ONE BYTE lower than deployed. One byte is precisely the extra record-header byte one more column costs. A per-value limit cannot explain a one-byte shift caused by adding an unrelated, EMPTY sibling column; a whole-record limit explains it exactly.

RAN (local `wrangler dev`, table (id INTEGER PRIMARY KEY, blob BLOB NOT NULL, pad TEXT)) — boundary per row shape:
  pad=''        vary blob -> largest accepted blob 2 199 993 ; first rejected 2 199 994
  pad=1 000 B   vary blob -> largest accepted blob 2 198 992 ; first rejected 2 198 993
  pad=100 000 B vary blob -> largest accepted blob 2 099 991 ; first rejected 2 099 992
  blob=1 000 B  vary pad  -> largest accepted pad  2 198 992 ; first rejected 2 198 993
  blob=1 MiB    vary pad  -> pad 1 151 415 rejected (implies largest accepted 1 151 414)
Every rejection returned the identical verbatim error: `string or blob too big: SQLITE_TOOBIG`.

GOT — ONE RULE FITS ALL ELEVEN OBSERVATIONS, ZERO EXCEPTIONS. Scoring each row as its serialised SQLite record (varint header-length + one serial-type varint per column, where an INTEGER PRIMARY KEY is the rowid alias = serial type 0 = 1 byte, a BLOB of n bytes = serial type 12+2n, TEXT = 13+2n, each a 1/2/3/4-byte varint below 128/16 384/2 097 152/268 435 456, plus payload):

  A ROW IS ACCEPTED IFF ITS TOTAL RECORD SIZE <= 2 200 000 BYTES, AND REJECTED AT 2 200 001.

  LOCAL  3-col pad=''    blob=2199993 OK   -> hdr 1+1+4+1 + 2199993        = 2200000
  LOCAL  3-col pad=''    blob=2199994 FAIL -> hdr 1+1+4+1 + 2199994        = 2200001
  LOCAL  3-col pad=1e3   blob=2198992 OK   -> hdr 1+1+4+2 + 2198992+1000   = 2200000
  LOCAL  3-col pad=1e3   blob=2198993 FAIL -> hdr 1+1+4+2 + 2198993+1000   = 2200001
  LOCAL  3-col pad=1e5   blob=2099991 OK   -> hdr 1+1+4+3 + 2099991+100000 = 2200000
  LOCAL  3-col pad=1e5   blob=2099992 FAIL -> hdr 1+1+4+3 + 2099992+100000 = 2200001
  LOCAL  3-col blob=1e3  pad=2198992  OK   -> hdr 1+1+2+4 + 1000+2198992   = 2200000
  LOCAL  3-col blob=1e3  pad=2198993  FAIL -> hdr 1+1+2+4 + 1000+2198993   = 2200001
  LOCAL  3-col blob=1MiB pad=1151415  FAIL -> hdr 1+1+4+4 + 1048576+1151415= 2200001
  DEPLOY 2-col           blob=2199994 OK   -> hdr 1+1+4   + 2199994        = 2200000
  DEPLOY 2-col           blob=2199995 FAIL -> hdr 1+1+4   + 2199995        = 2200001

The two DEPLOY rows were measured in the original sweep, BEFORE this pass, and were not adjusted to fit — the rule inferred from the local shapes predicts them exactly. Cloudflare's DO SQLite build compiles SQLITE_MAX_LENGTH / SQLITE_LIMIT_LENGTH to a round decimal 2 200 000, and SQLite applies it to the record assembled by OP_MakeRecord, which is why sibling columns spend the same budget.

TWO FURTHER FINDINGS:
  (a) LOCAL AND DEPLOYED AGREE EXACTLY on the 2 200 000 constant once the extra column is accounted for. Taking the measurement deployed was still the right policy, but for this particular limit local did not diverge.
  (b) THE PROBE WAS SLIGHTLY OPTIMISTIC for feat-010. feat-010's `files` row carries path/size/mtime alongside content, and each column plus its header byte comes out of the same 2 200 000 budget, so inline content caps at 2 200 000 - (header + sibling payload) — on the order of ~2 199 7xx for a 200-byte path, not 2 199 994. Immaterial against a 1 MiB threshold; material to anyone running near the edge.

THRESHOLD UNCHANGED at 1 MiB (1 048 576 B). If anything the correction strengthens it, since the usable inline budget is smaller than the headline number and is shared with columns feat-010 has not been written yet. But one clause of the ORIGINAL RATIONALE is retired: the margin was justified partly by the constant being 'non-round and unexplained', and it is in fact round (2 200 000) and now explained. The remaining and sufficient justification is stability, not ignorance — a compiled platform constant Cloudflare can change without notice, shared with sibling columns, absorbed by a 2x factor.

METHOD CAVEAT — THIS CORRECTION IS LOCAL, THE HEADLINE IS DEPLOYED. The multi-shape sweep ran against `wrangler dev`, so by this project's own rule it is not resume-grade standing alone; what makes it trustworthy is that its rule predicts the two pre-existing deployed data points exactly. The strictly-deployed claim remains 'largest accepted single-BLOB row on a 2-column table: 2 199 994 bytes, measured on this deployment 2026-07-30'.

NOT ESTABLISHED BY THE CORRECTION: that the 2 200 000 record rule holds on the DEPLOYED build for row shapes other than the one 2-column row already measured there (predicted, not observed — confirming it would need another temporary deploy); that 2 200 000 is stable across accounts, colos, or over time; the exact comparison operator in Cloudflare's build (2 200 000 with `>` vs 2 200 001 with `>=` — the observable boundary is identical either way).

WORKING TREE AFTER THE PASS: the restored probe was removed again; `git status` clean at HEAD, `bun run typecheck` clean, `bun test` 47 pass / 0 fail / 160 expect() calls. The deployed Worker was NOT redeployed — GET /thread/:id/ceiling still returns 404 in production, confirming the original revert reached the deployment (version 312a5d4d, 2026-07-30T17:35:03Z, ~10 min after the probe version 23dcec4a at 17:25:39Z).
