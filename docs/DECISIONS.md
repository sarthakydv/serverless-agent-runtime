# Decisions and measurements

Append-only log. Every number that ends up in the README or on a resume must
appear here first, with the command that produced it.

Format:

```
## <date> — <what was measured or decided>
**Ran:** <command / procedure>
**Got:** <raw result, error text, output>
**Concluded:** <the decision, and the margin or reasoning>
```

---

## Owed measurements

- [ ] Worker Loader availability, local and deployed (T0.2, T0.3)
- [ ] R2 round-trip, and whether the account required a card (T0.4)
- [ ] DO SQLite row-size ceiling → spillover threshold (T2.1)
- [ ] Final tool count and the justification for each (T2.5)
- [ ] Isolate cold start (T4.3)
- [ ] End-to-end turn latency (T4.3)
- [ ] Pass rates: constrained vs open-ended, per model tier (T4.3)
- [ ] Adversarial isolation test result (T4.4)

---

## 2026-07-30 — Toolchain versions pinned (feat-001)

**Ran:** `bun add -d wrangler @cloudflare/workers-types typescript`
**Got:** wrangler 4.115.0, @cloudflare/workers-types 5.20260729.1, typescript
7.0.2, bun 1.2.15, node v24.13.0 (only bun and wrangler are actually used).
**Concluded:** `compatibility_date` set to `2026-07-29` to match the types
package. Recorded because "which wrangler version did Worker Loaders work on?"
is a question this project has to be able to answer.

## 2026-07-30 — DO SQLite survives a `wrangler dev` restart (feat-001)

**Ran:** three `POST /thread/demo/bump` calls, then `pkill -f 'wrangler dev'`,
then a fresh `wrangler dev` and `GET /thread/demo/count`.
**Got:** `{"thread":"demo","tenant":"demo","count":3}` before the kill and the
same `count: 3` after the restart; the next bump returned 4. A second thread id
(`/thread/other/count`) returned `count: 0`, i.e. a distinct DO instance.
**Concluded:** local `wrangler dev` persists DO SQLite under `.wrangler/state`
across restarts with no `--persist-to` flag needed, so local development can
rely on durable state. The counter lives in a real SQLite table (`meta`), not
in the KV-style storage API, so this also confirms the SQLite backend is
actually enabled by the `new_sqlite_classes` migration.

## 2026-07-30 — Worker Loader works locally (feat-002, T0.2)

**Ran:** added `"worker_loaders": [{ "binding": "LOADER" }]` to
`wrangler.jsonc`, then `bunx wrangler dev` and three consecutive
`GET /thread/demo/spike`.
**Got:** wrangler listed `env.LOADER  Worker Loader  local` among the bindings,
and each call returned

```
{"message":"hello from an isolate","callsInThisIsolate":1,"envKeys":[],
 "requestUrl":"https://isolate.invalid/"}
```

**Concluded:** the binding is available in wrangler 4.115.0 local dev with **no
experimental or beta flag** in the config. Three things this actually proves,
beyond "it ran":

- `"hello from an isolate"` is a literal that appears nowhere except inside
  `SPIKE_MODULE`, so the string genuinely originated in dynamically loaded code.
- `callsInThisIsolate` counts against the isolate's own `globalThis` and read
  `1` on all three calls, so `LOADER.get(null, …)` returns a **fresh isolate per
  call** rather than a cached one. That is the property the architecture claim
  rests on, and it is now measured rather than assumed.
- `envKeys` was `[]`, so the isolate is handed no bindings and no secrets.

## 2026-07-30 — Preliminary local isolate round-trip time (feat-002)

**Ran:** the same three `/thread/demo/spike` calls; `elapsedMs` is measured
inside the DO from `LOADER.get()` to the parsed response.
**Got:** 2 ms, 1 ms, 1 ms.
**Concluded:** **Not a resume number.** This is local `workerd` on an M-series
Mac with n=3 and millisecond resolution — it establishes only that isolate
creation is not on a "hundreds of milliseconds" order. The real cold-start
figure is owed by T4.3, measured against deployed Workers with a proper sample
size. Do not quote 1–2 ms anywhere.

## 2026-07-30 — ⚠️ GATE: Worker Loaders require a paid Workers plan (feat-003, T0.3)

**Ran:** `bunx wrangler deploy --temporary` with
`"worker_loaders": [{ "binding": "LOADER" }]` in `wrangler.jsonc`. No
Cloudflare credentials were on the machine, so this went to a fresh temporary
preview account (`Alluring Dinner`, account id `8e2b40d2…`), which starts on the
**free** plan.

**Got:** the bundle uploaded and wrangler listed both bindings, then the API
rejected the script:

```
Your Worker has access to the following bindings:
Binding                             Resource
env.AGENT_THREAD (AgentThread)      Durable Object
env.LOADER                          Worker Loader

✘ [ERROR] A request to the Cloudflare API
  (/accounts/8e2b40d26af2cfef0c1f7a067923cf72/workers/scripts/serverless-agent-runtime)
  failed.

  In order to use Dynamic Workers, you must switch to a paid plan at
  https://dash.cloudflare.com/8e2b40d26af2cfef0c1f7a067923cf72/workers/plans.
  [code: 10195]
```

**Control, to isolate the cause:** the same commit, same account, same command,
with only the `worker_loaders` block removed from `wrangler.jsonc`:

```
Your Worker has access to the following bindings:
Binding                             Resource
env.AGENT_THREAD (AgentThread)      Durable Object

Uploaded serverless-agent-runtime (3.75 sec)
Deployed serverless-agent-runtime triggers (2.80 sec)
  https://serverless-agent-runtime.alluring-dinner.workers.dev
Current Version ID: bd6f4c09-85ae-4038-bda0-29633e4d3f1e
```

**Concluded:**

- The blocker is **the Worker Loader binding specifically**. Removing it is the
  only difference between a rejected deploy and an accepted one, so it is not
  the Durable Object, not the SQLite migration, and not the account being
  temporary.
- It is a **billing gate, not a beta gate**. The error names a plan, not an
  allowlist or a closed beta, so there is nothing to request access to — the
  fix is Workers Paid ($5/mo). Worker Loaders work fine in local `wrangler dev`
  on no plan at all (feat-002), which is consistent with a billing check that
  lives in the deploy API rather than in the runtime.
- **This falsifies a planning assumption.** `progress.md` recorded "No
  Containers, so Workers Paid is not required by the architecture." That is now
  wrong: Workers Paid is required by the architecture, via Worker Loaders. The
  project's true floor is $5/mo, not $0.
- Per AGENTS.md, feat-003 is set to `blocked` and **no substitute was made**.
  `eval()` / `new Function()` would have made the deploy go green while
  falsifying the central claim, so they were not used.

**Not verified:** whether the control Worker actually *serves* traffic. Requests
to `https://serverless-agent-runtime.alluring-dinner.workers.dev` returned
Cloudflare edge errors `1042`, `1104`, and `1101` rather than the Worker's own
JSON. That is a property of temporary preview accounts and was not chased down,
because it does not bear on the gate — the gate failed at upload, before any
request was ever made. **The "deployed Worker Loader returns the isolate's
string" check has therefore not passed, and no deployed round-trip number
exists yet.**
