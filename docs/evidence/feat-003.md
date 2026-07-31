# feat-003 — Worker Loader spike (deployed) [GATE]

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

DONE — GATE CLEARED. Workers Paid was purchased; the [code: 10195] deploy rejection is gone. Same commit, same worker_loaders block, no substitute made.

DEPLOY (bunx wrangler deploy, wrangler 4.115.0):

  Total Upload: 966.69 KiB / gzip: 176.58 KiB
  Worker Startup Time: 21 ms
    https://serverless-agent-runtime.saarthak-yadav.workers.dev
  Current Version ID: 224dccad-7427-4546-b2a3-7ee1c72e4ad1

  $ bunx wrangler deployments list
  Created:     2026-07-30T04:29:13.900Z
  Version(s):  (100%) 224dccad-7427-4546-b2a3-7ee1c72e4ad1

ACCEPTANCE — re-run against the deployed URL in a later session rather than taken on trust from the deploying session. Working tree clean at a4674fd, so the running code is the code in the tree.

  $ curl -s -X POST https://serverless-agent-runtime.saarthak-yadav.workers.dev/thread/feat003/spike   (3 consecutive)
  {"thread":"feat003","isolate":{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[],"requestUrl":"https://isolate.invalid/"},"elapsedMs":7}
  {"thread":"feat003","isolate":{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[],"requestUrl":"https://isolate.invalid/"},"elapsedMs":6}
  {"thread":"feat003","isolate":{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[],"requestUrl":"https://isolate.invalid/"},"elapsedMs":7}

  $ ... /thread/feat003-verify/spike    (fresh thread, cold DO)  -> elapsedMs 44, then 8 on the next call
  $ ... /thread/feat003-verify2/spike   (second fresh thread)    -> elapsedMs 54

The deploying session independently saw 13/8/7 ms warm and 66 ms cold. Same order, different samples. NOT a claimable figure — feat-019 owns isolate cold start.

WHAT THIS ADDS OVER feat-002: "hello from an isolate" is a literal that exists only inside SPIKE_MODULE in src/isolate.ts. callsInThisIsolate reads 1 on all five deployed calls, so LOADER.get(null, ...) returns a fresh isolate per call on real infrastructure, not just under local workerd. envKeys is [] DEPLOYED — the empty-isolate-env property that the "no credentials in the sandbox" claim rests on is now confirmed on production Cloudflare, where feat-002 could only confirm it against local emulation.

  $ grep -rn 'eval(\|new Function' src/   -> only the two comment lines in src/isolate.ts explaining why they are not used.

TRANSIENT, UNREPRODUCED: the first /health request after the deploy returned Cloudflare error 1042; every subsequent one returned 200. Three /health requests in the verifying session returned {"ok":true} / HTTP 200 at 95/75/95 ms. Logged with no established cause — see docs/DECISIONS.md.

M3 is unblocked: feat-014 and everything downstream can now reach a deployed URL.
