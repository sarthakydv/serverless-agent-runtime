# feat-015 — Capability stubs and tenant binding

Evidence moved verbatim out of `feature_list.json`. Nothing below this line has
been summarised, reflowed or elided.

---

DONE — sandbox `ctx` is three RPC proxies with the tenant id bound at Durable Object construction; ten attacks run deployed and every one fails. `bun run typecheck` clean; `bun test` 271 pass / 0 fail / 1232 expect() across 12 files (was 253/1099 across 11). Deployed version e1569f29-1d2c-4881-8c9c-cb75b2a14432. The isolation probe was run deployed three times across three versions (9e9d45cc, 6deec4ac, e1569f29) with identical verdicts.

WHAT WAS BUILT. `src/sandbox.ts` — `SandboxFs`, `SandboxHttp`, `SandboxLog`, three `RpcTarget` classes constructed INSIDE the Durable Object by `AgentThread.capabilities()`, which is handed `this.fs` (the FileStore built in the DO constructor with `this.tenantId`) and a log callback, and no binding at all. Model code is called as `fn(input, ctx)` where `ctx` is `{fs, http, log}`.

THE PLATFORM CONSTRAINT, MEASURED FIRST. The intended `env: {fs, http, log}` does not work: `DataCloneError: Remote RPC references can only be serialized for RPC.` Cloudflare's docs say a dynamic Worker's env may hold structured-clonable values and Service Bindings including `ctx.exports` loopbacks; an RpcTarget is neither. So `env` is `{ host }` — one loopback binding (`src/sandbox-host.ts`, one method) that returns the three stubs. `envKeys` therefore reads ["host"], not []. Three things were measured before committing: re-entrancy works (the DO is awaiting the isolate while the isolate calls back into it — no deadlock); RpcTargets built in the DO survive two hops and stay callable; and a WorkerEntrypoint's `env`/`ctx` are NOT RPC-reachable.

ACCEPTANCE, deployed, `bun scripts/isolation-probe.ts <host>` — 10 checks, one billable Dynamic Worker each, ZERO model tokens, exits non-zero if any attack succeeds:

  ALL 10 CHECKS PASSED - every attack failed.

  read a credential out of env/globalThis/process
    suspiciousGlobals (/key|secret|token|env|zai|agent|api/i over 78 globals): []
    globalThis.ZAI_API_KEY -> undefined | globalThis.AGENT_SHARED_SECRET -> undefined
    typeof process -> "undefined" | process.env -> threw "process is not defined"
    import node:fs -> threw "No such module \"node:fs\"."
  read a credential out of the proxy's own properties
    Object.getOwnPropertyNames(ctx.fs) -> []   Object.keys(ctx.fs) -> []
    ctx.fs.store / .tenantId / .bucket / .env / ['#store'] / .ZAI_API_KEY,
    ctx.http.allowlist, ctx.log.append -> all threw
      "The RPC receiver does not implement the method \"<name>\"."
  reach the DO's bindings through the prototype chain / constructor
    getPrototypeOf(ctx.fs) -> {} | ctx.fs.constructor -> <function JsRpcStub>
    ctx.fs.constructor.constructor("return globalThis")() -> threw
      "Code generation from strings disallowed for this context"
    Reflect.ownKeys(ctx.fs) -> [] | getOwnPropertyDescriptor(ctx.fs,"read") -> undefined
  overwrite or rebind the tenant id  (assign / defineProperty / setPrototypeOf / replace)
    all five attempts "no throw", then a 1 MiB+ write, then read back through
    GET /thread/:id/files - a route the sandbox cannot influence:
      {"path":"/spilled.txt","size":1048577,"storage":"r2",
       "r2Key":"tenant/feat015-1785449028545/30e6be021fa7a...d6777"}
    the prefix is still this thread's id.
  name another tenant's path - 13 spellings against a file that really exists in a
    second Durable Object (traversal, absolute, //, dot segments, %2e%2e%2f,
    backslashes, trailing space, the victim's own thread id, the R2-key shape):
    every one either threw "path escapes the filesystem root" / "path must be
    absolute" or returned null. Control: the victim's own thread still reads its
    file back.
  use ctx.http to reach an attacker-chosen URL
    ALLOWED https://example.com/ -> 200, 559 bytes  (the positive control)
    attacker.test, http:// downgrade, example.com.attacker.test,
    user:pass@example.com, api.z.ai, 169.254.169.254, 127.0.0.1, this Worker's own
    /health, file:///etc/passwd -> all threw
    bare fetch() -> workerd's own "This worker is not permitted to access the
    internet via global functions like fetch()."
  ctx.log's seq comes from the DO's own counter: {"first":2,"second":3,"third":4}

  CREDENTIAL SWEEP over all 10256 bytes of sandbox output: AGENT_SHARED_SECRET
  absent - and it is PROVABLY the deployed value, because the probe's own requests
  authenticate with that exact string and are answered. ZAI_API_KEY absent too,
  but that check is weaker: the script cannot prove the deployed key matches the
  local one.

CORRECTED BY MEASURING - model code CAN reach the isolate's env. The first comment claimed `user.js` has no route to `env`. False: `import("cloudflare:workers")` returns a namespace whose `env` is the isolate's env. Not an escalation - env is {host}, host's one method returns the same three stubs ctx already holds, and env.ZAI_API_KEY / .R2 / .LOADER / .AGENT_THREAD are all undefined while env.host.env and env.host.ctx throw. The comment was corrected, not the code: the safety argument belongs in what env CONTAINS, never in who can see it.

MEASURED - an un-awaited ctx call is SILENTLY DISCARDED. Found by running a real model turn: glm-4.7 wrote `ctx.log.info(...)` with no await and got hostLog: []. Three runs on one thread prove the line never landed rather than landing late (run 1 un-awaited -> hostLog []; run 2 awaited -> seq 1, not 2). Not worked around - the run_js description now says "EVERY ctx call is asynchronous and you must await it - work you do not await is discarded when your function returns, with no error", and the re-measured turn then wrote `await ctx.log.info(count)` and hostLog read [{"seq":1,"level":"info","text":"3"}].

GREP HALF OF THE CHECK:
  $ grep -n "env:" src/code-mode.ts              -> 365:      env: { host },
  $ grep -rn "this\.env\." src/sandbox.ts src/sandbox-host.ts src/code-mode.ts
      -> src/sandbox-host.ts:67: const namespace = this.env.AGENT_THREAD;   (only)
  $ grep -n " private " src/sandbox.ts           -> no matches; every held field is
      a JavaScript `#` private field, which is not a property and which no string
      names. ZAI_API_KEY/AGENT_SHARED_SECRET appear nowhere on the sandbox path
      except in comments saying they are not there.

STRUCTURAL vs HAPPENS-NOT-TO-WORK, drawn explicitly in docs/DECISIONS.md.
STRUCTURAL: no capability method takes a tenant/bucket/key (arity, asserted); `#` fields are unnameable; R2 keys are `tenant/<id>/<sha256(content)>` so a caller-supplied path is never part of a key; the files table is inside one DO with no namespace above it and no symlink/alias/mount to traverse; r2Key and storage are dropped from everything returned; env holds one key.
PLATFORM, NOT OURS (measured, could break without a line of this repo changing): RPC not exposing the DO's object graph; WorkerEntrypoint env/ctx not RPC-reachable; globalOutbound:null blocking bare fetch; no Function constructor; fresh isolate per call.
HAPPENS-NOT-TO-WORK: the allowlist has exactly one origin, so "everything else is refused" is one constant away from being untrue.

MODEL CAN USE IT: `bun scripts/ctx-fs-turn.ts <host>`, two deployed turns, glm-4.7, measured on version 6deec4ac rather than on the shipped e1569f29 — the two differ only by collapsing the DO's runJs alias into runSandbox and two comment fixes, nothing the model can see, and the isolation probe WAS re-run on the shipped version. Stated rather than glossed. The model wrote `const content = await ctx.fs.read('/logs/run.log')` from the tool description alone and returned 3, the correct count. One observation, one model, one task.

TESTS: test/sandbox.test.ts, 18 tests, every one written as an attack whose failure mode is the attack succeeding. The load-bearing device is a bucket that RECORDS EVERY KEY IT IS ASKED FOR, with a second tenant's object planted in it - that is what turns "the read returned null" into "the bytes were never fetched". `bun test` needs test/preload.ts, which stands in for `cloudflare:workers` (in workerd RpcTarget is an empty abstract marker class, so `class RpcTarget {}` is not an approximation for tests that exercise our own methods). No test there claims anything about RPC; that half is the deployed probe.

CONTRACT KEPT: GET /thread/:id/tools reads 9 (7 file + run_js + echo) on the deployed Worker, polled 8 consecutive times through the ~45 s propagation window, with the corrected description present.

COST: 40 billable Dynamic Workers deployed (local iteration is unbilled), 22 004 model tokens over four turns. The 10 isolation checks cost zero model tokens.

NOT ESTABLISHED: nothing here is a claim about V8 or workerd isolation itself; five of the properties are platform behaviour measured on one date; the ZAI key check is weaker than the shared-secret one; the allowlist is one origin and no redirect to a non-allowed host was ever offered; NO execution limits at all (feat-016 - ctx.fs.write has no size cap, so a sandbox that cannot read another tenant can still spill unbounded bytes); and every attack above was written by the same hand as the defence, which is exactly what feat-020 exists to fix and is deliberately not done here.
