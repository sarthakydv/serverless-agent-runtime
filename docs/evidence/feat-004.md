# feat-004 — R2 reachability

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

DONE — byte-identical R2 round-trip in both environments, compared as bytes not strings. `bun run typecheck` clean; `bun test` 47 pass / 0 fail (was 40). Deployed version 5b41550c-0e45-4492-a78c-0d4471a6ce07.

WHAT WAS BUILT: `R2` binding in wrangler.jsonc (bucket `serverless-agent-runtime`), added to the `Env` type, reached from the DO via `this.env.R2` — the same place src/fs/ will reach it in feat-010. A gated route `GET /thread/:id/r2` runs src/r2.ts: put a fixed NON-TEXT payload (every byte 0x00..0xff cycled to 8192 bytes — nulls and illegal-UTF-8 bytes present, so a .text() check would mangle them), get it straight back, compare the two Uint8Arrays element-wise. Result carries `match`, both lengths, and both SHA-256 digests. Payload is deterministic so local and deployed runs of the same key must hash to the same string.

PAYMENT-METHOD QUESTION — answered honestly, not retro-claimed. R2 is a Workers Paid feature so it requires a payment method, BUT Workers Paid was purchased at feat-003, so a card was already on file before this feature started — feat-004 added NO new payment method. What R2 required beyond the existing card was a one-time "Enable R2" dashboard toggle (`[code: 10042] Please enable R2 through the Cloudflare Dashboard`), which is a consent/activation step, not billing. So the question is moot in the way the dispatch allowed: "yes, R2 needs a paid plan, but the card was already there from feat-003, so the real gating action was the dashboard enable, not a payment method." Per the rule against retro-claiming, feat-004 cannot claim it proved "R2 works without a payment method" — the card was already there, so that question was never open. Full reasoning in docs/DECISIONS.md.

LOCAL ROUND-TRIP (wrangler dev 4.115.0, emulated R2 under .wrangler/state — a genuinely separate store from the cloud bucket):
  env.R2 (serverless-agent-runtime)  R2 Bucket  local
  $ curl .../thread/feat004/r2 (no header)  -> 401
  $ curl -H x-agent-secret .../thread/feat004/r2 -> {"match":true,"writtenLen":8192,"readLen":8192,"writtenSha256":"dc404a613fedaeb54034514bc6505f56b933caa5250299ba7d094377a51caa46","readSha256":"dc404a613fedaeb54034514bc6505f56b933caa5250299ba7d094377a51caa46"}

INDEPENDENT CROSS-CHECK — SHA-256 of the identical 8192-byte payload computed by Bun's own crypto.subtle OUTSIDE the Worker:
  independent sha256: dc404a613fedaeb54034514bc6505f56b933caa5250299ba7d094377a51caa46
  -> matches both digests the Worker reported, so match:true is not the Worker asserting its own output. Stable across a 2nd call and a distinct key (feat004/feat004b).

DEPLOYED ROUND-TRIP (real cloud bucket, version 5b41550c-0e45-4492-a78c-0d4471a6ce07):
  env.R2 (serverless-agent-runtime)  R2 Bucket
  $ curl -H x-agent-secret .../thread/feat004/r2 -> {"match":true, ..., "writtenSha256":"dc404a613fedaeb54034514bc6505f56b933caa5250299ba7d094377a51caa46","readSha256":"dc404a613fedaeb54034514bc6505f56b933caa5250299ba7d094377a51caa46"}

THREE INDEPENDENT AGREEMENTS ON ONE NUMBER: local-written === local-read === deployed-written === deployed-read === independent-Bun, all dc404a613fedaeb54034514bc6505f56b933caa5250299ba7d094377a51caa46. That is the byte-identical round-trip in both environments, cross-checked a third way. Three more deployed calls returned match:true with the same hash; a distinct key (feat004/feat004-deployed2) did too.

GATE, DEPLOYED: 401 without secret, 401 with wrong secret, /health 200 ungated. Deploy propagation: first deployed /r2 returned 200 after a 50s wait (old version had no /r2 action -> would 404); consistent with the ~45s non-atomic window seen in feat-007/feat-008.

NOT ESTABLISHED: not the filesystem (feat-010 builds src/fs/ on this binding); no large objects/multipart/ranges (8 KiB only); no concurrency (sequential put/get); object left in bucket (one 8 KiB object, inside 10 GB-mo tier); local R2 is local only (.wrangler/state, not the cloud bucket).
