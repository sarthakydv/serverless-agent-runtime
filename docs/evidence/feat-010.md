# feat-010 — Filesystem with R2 spillover

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

DONE — a 1 KB file is stored INLINE and a 5 MB file is stored as an R2 POINTER, shown by the actual row, and both read back BYTE-IDENTICAL against digests computed outside the Worker. Verified DEPLOYED (version db29dbc2-9dcc-4a49-bed1-8470ef1c9e43) on three runs and locally on two. `bun run typecheck` clean; `bun test` 72 pass / 0 fail / 256 expect() calls (was 47 / 160).

THE THRESHOLD WAS NOT RE-CHOSEN. src/fs/limits.ts encodes SPILLOVER_THRESHOLD = 1 << 20 = 1 048 576 B, with feat-009's provenance in the doc comment beside it, and the check reports the constant it actually used (`"threshold": 1048576`) so the two features can be read against each other. Routing rule: `size <= SPILLOVER_THRESHOLD` -> inline, else R2.

THE POINT THE DISPATCH FLAGGED, HANDLED IN CODE AND THEN OBSERVED. feat-009 measured ~2 200 000 B per ROW RECORD, of which 2 199 994 B was reachable by a single BLOB on a 2-column row; a `files` row also carries path/parent/kind/size/mtime/storage/r2_key out of the same budget. So 2 199 994 is NOT the inline cap and is not treated as one:
  - paths are capped at MAX_PATH_BYTES = 1024 UTF-8 bytes, which is a budget limit, not a taste limit;
  - worstCaseInlineRecordBytes() bounds the largest row this store can build at 1 050 684 B (every term rounded up), and test/fs.test.ts asserts it against ROW_RECORD_LIMIT = 2 200 000 with 1 149 316 B unspent;
  - that exact worst row was then WRITTEN, deployed and locally: content of exactly 1 048 576 B under a 1024-byte path. It commits, and SQLite puts its serialised payload at ~1 049 635 B. Metadata costs ~1 059 B beyond the content on that row.

WHAT WAS BUILT — src/fs/, six methods and one inspector:
  write(path, bytes) / read(path) / stat(path) / stats() / list(parent) / remove(path)   + rawRow(path)
Small on purpose: feat-011 (glob) filters stats(), feat-012 (grep) walks stats() and calls read(), feat-013 wraps them. Neither glob nor grep learns whether a file is inline or in R2 — that is the point of routing inside the store. rawRow() exists only so the acceptance check can SHOW the row instead of asserting which path a write took.
  - src/fs/limits.ts  — SPILLOVER_THRESHOLD, ROW_RECORD_LIMIT, MAX_PATH_BYTES, worstCaseInlineRecordBytes(), each carrying where its number came from
  - src/fs/paths.ts   — total normalisation (no cwd exists in a DO); `..` resolved, escaping the root REFUSED
  - src/fs/store.ts   — the table, the routing, the R2 interaction
  - src/fs/check.ts   — the acceptance exercise, run inside the DO
  - routes GET /thread/:id/fs (writes + inspects) and GET /thread/:id/files (SELECT only), both gated
  - scripts/fs-check.ts — driver that recomputes every digest OUTSIDE the Worker

ACCEPTANCE, DEPLOYED (bun scripts/fs-check.ts https://serverless-agent-runtime.saarthak-yadav.workers.dev feat010) — HTTP 200 in 3015 ms. THE ROWS, VERBATIM:

  "small": {
    "path": "/fs-check/small-1kb.bin", "pathBytes": 23, "requestedBytes": 1024,
    "wrote": { "byteLength": 1024, "sha256": "6a3cc148a2e71263354034fe075552726d78047aab2368663310e40f6c22dbe8" },
    "row": {
      "path": "/fs-check/small-1kb.bin", "parent": "/fs-check", "kind": "file",
      "size": 1024, "mtime": 1785435373166, "storage": "inline", "r2_key": null,
      "content": { "sqlType": "ArrayBuffer", "byteLength": 1024,
                   "sha256": "6a3cc148a2e71263354034fe075552726d78047aab2368663310e40f6c22dbe8",
                   "hexPrefix": "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f" } },
    "readBack": { "byteLength": 1024, "sha256": "6a3cc148a2e71263354034fe075552726d78047aab2368663310e40f6c22dbe8" },
    "bytesIdentical": true, "rowContentMatchesWritten": true, "r2Object": null }

  "large": {
    "path": "/fs-check/large-5mb.bin", "pathBytes": 23, "requestedBytes": 5242880,
    "wrote": { "byteLength": 5242880, "sha256": "6fac87da614d6136b1a25f68deb2ffe9fedca47edbca85416f807e657e1027ec" },
    "row": {
      "path": "/fs-check/large-5mb.bin", "parent": "/fs-check", "kind": "file",
      "size": 5242880, "mtime": 1785435373166, "storage": "r2",
      "r2_key": "tenant/feat010/6fac87da614d6136b1a25f68deb2ffe9fedca47edbca85416f807e657e1027ec",
      "content": { "sqlType": "null", "byteLength": null, "sha256": null, "hexPrefix": null } },
    "readBack": { "byteLength": 5242880, "sha256": "6fac87da614d6136b1a25f68deb2ffe9fedca47edbca85416f807e657e1027ec" },
    "bytesIdentical": true, "rowContentMatchesWritten": null,
    "r2Object": { "key": "tenant/feat010/6fac87da…e1027ec", "found": true, "size": 5242880 } }

  "boundary": {
    "at": { "path": "/fs-check/aaaa…(1010 x 'a', elided by hand)….bin", "pathBytes": 1024,
            "requestedBytes": 1048576,
            "wrote": { "sha256": "9a058339229372b03c3b56553873e3681bb2ec068f7b9f08d7d6c9dd93157cbd" },
            "row": { "size": 1048576, "storage": "inline", "r2_key": null,
                     "content": { "sqlType": "ArrayBuffer", "byteLength": 1048576,
                                  "sha256": "9a058339229372b03c3b56553873e3681bb2ec068f7b9f08d7d6c9dd93157cbd" } },
            "readBack": { "byteLength": 1048576, "sha256": "9a058339…93157cbd" },
            "bytesIdentical": true, "rowContentMatchesWritten": true, "r2Object": null },
    "over": { "path": "/fs-check/over-by-one.bin", "requestedBytes": 1048577,
              "wrote": { "sha256": "c422bdfb339517edba3eb3110e631b9a93991dbdb2ee3ca1ddb91948fe210baf" },
              "row": { "size": 1048577, "storage": "r2",
                       "r2_key": "tenant/feat010/c422bdfb…fe210baf",
                       "content": { "sqlType": "null", "byteLength": null } },
              "readBack": { "byteLength": 1048577, "sha256": "c422bdfb…fe210baf" },
              "bytesIdentical": true,
              "r2Object": { "found": true, "size": 1048577 } } }

INDEPENDENT SHA-256 — the same four payloads rebuilt in Bun and hashed with crypto.subtle OUTSIDE the Worker, which is what makes bytesIdentical more than the Worker agreeing with itself:
  1 KB         6a3cc148a2e71263354034fe075552726d78047aab2368663310e40f6c22dbe8
  5 MB         6fac87da614d6136b1a25f68deb2ffe9fedca47edbca85416f807e657e1027ec
  1 MiB        9a058339229372b03c3b56553873e3681bb2ec068f7b9f08d7d6c9dd93157cbd
  1 MiB + 1 B  c422bdfb339517edba3eb3110e631b9a93991dbdb2ee3ca1ddb91948fe210baf

CHECKS (deployed, thread feat010) — 19/19:
  PASS  threshold is feat-009's 1 MiB  <- 1048576
  PASS  1 KB row storage = 'inline'  <- inline
  PASS  1 KB row r2_key IS NULL  <- null
  PASS  1 KB row content is a blob of 1024 B  <- ArrayBuffer/1024
  PASS  1 KB row content hashes to the independent digest  <- 6a3cc148…c22dbe8
  PASS  1 KB read-back hashes to the independent digest  <- 6a3cc148…c22dbe8
  PASS  1 KB bytesIdentical  <- true
  PASS  5 MB row storage = 'r2'  <- r2
  PASS  5 MB row content IS NULL  <- null
  PASS  5 MB row r2_key is a pointer  <- tenant/feat010/6fac87da…e1027ec
  PASS  5 MB R2 object exists at that key, 5242880 B  <- true/5242880
  PASS  5 MB read-back hashes to the independent digest  <- 6fac87da…e1027ec
  PASS  5 MB bytesIdentical  <- true
  PASS  at-threshold file is under a 1024-byte path  <- 1024
  PASS  exactly 1 MiB is inline, path and all  <- inline/1048576
  PASS  at-threshold content hashes to the independent digest  <- 9a058339…93157cbd
  PASS  one byte over the threshold spills to R2  <- r2/null
  PASS  over-threshold read-back hashes to the independent digest  <- c422bdfb…fe210baf
  PASS  both boundary files bytesIdentical  <- true/true
  SUMMARY  19/19 checks passed

CORROBORATED THROUGH A SELECT-ONLY ROUTE (GET /thread/feat010/files, HTTP 200) — a different code path from the one that wrote:
  dir  none          0  /fs-check
  file inline  1048576  /fs-check/aaaa…(1024-byte path)….bin
  file r2      5242880  /fs-check/large-5mb.bin    -> tenant/feat010/6fac87da…e1027ec
  file r2      1048577  /fs-check/over-by-one.bin  -> tenant/feat010/c422bdfb…fe210baf
  file inline     1024  /fs-check/small-1kb.bin

THE ROW AS SQLITE ITSELF DESCRIBES IT — queried through wrangler's Local Explorer API, which is not this project's code (local wrangler dev, thread feat010-local2):
  POST /cdn-cgi/explorer/api/workers/durable_objects/namespaces/serverless-agent-runtime-AgentThread/query
  path_head                    | path_len | kind | size    | storage | typeof(content) | length(content) | first8_hex       | typeof(r2_key) | payload+16
  /fs-check                    |        9 | dir  |       0 | none    | null            | NULL            |                  | null           |         33
  /fs-check/aaaaaaaaaaaaaaaaaa |     1024 | file | 1048576 | inline  | blob            | 1048576         | 0001020304050607 | null           |    1049635
  /fs-check/large-5mb.bin      |       23 | file | 5242880 | r2      | null            | NULL            |                  | text           |        140
  /fs-check/over-by-one.bin    |       25 | file | 1048577 | r2      | null            | NULL            |                  | text           |        142
  /fs-check/small-1kb.bin      |       23 | file |    1024 | inline  | blob            | 1024            | 0001020304050607 | null           |       1082
`typeof(content)` is SQLite's own answer: `blob` on the inline rows, `null` on the spilled ones. That is the engine reporting which path each write took, not this code asserting it.

REPRODUCTION — three deployed runs and two local, all 19/19, all four digests identical everywhere:
  deployed feat010          19/19   HTTP 200 in 3015 ms
  deployed feat010-verify   19/19   HTTP 200 in 4150 ms   (fresh thread, cold DO)
  deployed feat010 again    19/19   (re-run on a populated thread: the subtree is cleared and rewritten)
  local    feat010-local    13/13   (before the boundary pair was added)
  local    feat010-local2   19/19
Local-written === local-read === deployed-written === deployed-read === independent-Bun, on all four payloads.

TENANT SCOPING IS VISIBLE IN THE KEYS: identical 5 MB content landed at tenant/feat010/6fac87da… and tenant/feat010-verify/6fac87da… — same content hash, different prefix, because tenantId is bound at DO construction and passed to FileStore there. No method takes a tenant.

DESIGN DECISIONS, STATED RATHER THAN IMPLIED:
  - Content-addressed spillover (tenant/<id>/<sha256(content)>). Two paths with identical bytes share one object, so an object is collected only when no surviving row references it — asserted in test/fs.test.ts by deleting one of two sharers and reading the other back.
  - The R2 put precedes the row insert. A failure between them leaves an orphaned object, which is cheaper than a row pointing at an object that does not exist.
  - `storage='none'` for directory rows. A directory has no content, and calling that 'inline' with a NULL blob would make the column mean two things.
  - The invariant is a CHECK CONSTRAINT, not a comment: `content IS NOT NULL iff storage='inline'`, `r2_key IS NOT NULL iff storage='r2'`. test/fs.test.ts inserts two rows that lie about where their bytes are and both are rejected by the engine. Without it, "inspect the row" would rest on this code's own discipline.
  - Subtree deletes use a half-open key RANGE, not LIKE/GLOB: a path may legally contain %, _, * or [, every one a metacharacter to one of those operators. Tested with a directory literally named /a%_[.
  - `..` is resolved; escaping the root is REFUSED, not clamped. The tenant boundary is the table itself.

GATE, DEPLOYED: /fs and /files both 401 with no secret and 401 with a wrong secret, 200 with the right one; /health 200 ungated.

DEPLOY PROPAGATION: /files returned 200 at the first 10 s probe and 12/12 on a follow-up burst, so the acceptance runs were taken against the new version. Faster than the ~45 s window seen in feat-007/feat-008 — recorded, not explained.

FEATURE SPEND: ZERO model tokens. Nothing in feat-010 reaches the provider.

NOT ESTABLISHED: nothing about glob or grep — this is the interface feat-011 and feat-012 sit on, not a search implementation; no concurrency (writes are sequential, one thread at a time; two writers racing one path is untested); no timing claim (3.0-4.2 s deployed covers four files, ~7 MB written and read back, and is not a benchmark); no multipart or ranged R2 reads (a 5 MB get is a single arrayBuffer(), and a file large enough to need streaming would need a different read path); no eviction interaction (the DO was warm throughout); the deployed row inspection goes through our own SELECT — the engine-level typeof(content) cross-check was taken locally; and the R2 objects written by these runs were left in the bucket.
