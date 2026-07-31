# feat-009 — the DO SQLite ceiling probe (preserved source)

Why this file exists: the probe that produced the feat-009 measurement shipped
temporarily and was reverted, so it is in no working tree. The feat-009 history
was later squashed into a single commit, which removed the two commits
(`1ac4851` add / `c1847fd` revert) that `docs/DECISIONS.md` had cited as its
provenance. A measurement is only worth the code that took it, so the source is
preserved verbatim here instead of in a commit hash that no longer resolves.

Reproduce with: restore these two files, re-add the wiring in the diff at the
bottom, `bun run deploy`, wait ~60 s for propagation, then
`bun scripts/ceiling-probe.ts https://<host> <thread>`. Revert afterwards —
this route must not stay in a deployed Worker.

---

## `src/ceiling.ts`

```ts
/**
 * feat-009 — the DO SQLite BLOB ceiling measurement.
 *
 * One question, answered empirically against the **deployed** Durable Object:
 * at what byte count does an `INSERT` of a single BLOB column start being
 * rejected? The filesystem in feat-010 routes file content to an inline SQLite
 * BLOB below the answer and to R2 above it, so the threshold it picks is only
 * defensible if the ceiling it sits under was measured, not assumed. (The
 * reference project used 1.5 MB; this project is forbidden from inheriting that
 * number without measuring it.)
 *
 * This module is the probe. `scripts/ceiling-probe.ts` drives it: a coarse size
 * sweep, then a binary search of the byte gap, printing every raw response so
 * the verbatim error text and the exact failing size are captured, never
 * paraphrased.
 *
 * The probe spends **no model tokens** — it never reaches the provider. It
 * allocates `size` bytes inside the DO, INSERTs them into a one-row scratch
 * table, reads the row back, and reports whether the write landed and
 * round-tripped. Generating the bytes in the DO (rather than posting them in
 * the request body) is deliberate: the property under test is the SQLite write,
 * not the transport, so a request-body size limit must not be able to
 * masquerade as a SQLite ceiling.
 *
 * TEMPORARY. This ships only long enough to take the measurement against a live
 * deployment; it is reverted once the number is in `docs/DECISIONS.md`. The
 * shipped filesystem does not expose a ceiling endpoint — it carries a
 * constant, set below the measured failure point with a stated margin.
 */

/** The slice of `DurableObjectStorage` the probe touches. Narrowed to an
 * interface so the call site is explicit about what it depends on; non-generic
 * because the real `SqlStorageCursor.one()` returns a fixed row type. */
export interface CeilingSql {
  exec(
    query: string,
    ...bindings: unknown[]
  ): { one(): Record<string, unknown>; toArray(): Record<string, unknown>[] };
}

export interface CeilingStorage {
  readonly sql: CeilingSql;
}

/** What one probe attempt returns. */
export interface CeilingResult {
  /** The byte count that was requested. */
  size: number;
  /** `true` iff the INSERT committed and a read-back matched the length. */
  ok: boolean;
  /** Bytes handed to the INSERT. Equal to `size`. */
  written: number;
  /** Bytes read back from the row. Present on success. */
  readBack?: number;
  /** `readBack === written`. The success check beyond "it did not throw". */
  match?: boolean;
  /**
   * Verbatim error fields, present only on failure. `errorMessage` is the line
   * to quote; `errorString` is the full `String(err)` in case the class or code
   * lives outside `.message`.
   */
  errorName?: string;
  errorMessage?: string;
  errorString?: string;
}

/**
 * Attempt to write `size` bytes into a one-row scratch table and read them back.
 *
 * `INSERT OR REPLACE` on a fixed id keeps the table at one row across the whole
 * sweep, so a probe at 4 MB is not paying for a 256 KB probe that ran first —
 * the ceiling is measured against a constant-size database, not an accumulating
 * one. A fresh measurement thread keeps the `messages`/`events` tables empty
 * too, so nothing else contributes to the database size during the sweep.
 */
export function probeCeiling(
  storage: CeilingStorage,
  size: number,
): CeilingResult {
  storage.sql.exec(
    `CREATE TABLE IF NOT EXISTS ceiling_probe (id INTEGER PRIMARY KEY, blob BLOB NOT NULL);`,
  );

  // A non-trivial pattern, not all zeros: a length match is the property the
  // ceiling check needs, but a pattern makes the read-back comparison honest
  // rather than vacuous, and it costs nothing.
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = i & 0xff;

  try {
    storage.sql.exec(
      `INSERT OR REPLACE INTO ceiling_probe (id, blob) VALUES (1, ?);`,
      bytes,
    );
    const row = storage.sql
      .exec(`SELECT blob FROM ceiling_probe WHERE id = 1;`)
      .one();
    const blob = row.blob as ArrayBuffer | ArrayBufferView;
    const readBack = blob.byteLength;
    return {
      size,
      ok: true,
      written: size,
      readBack,
      match: readBack === size,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const name = err instanceof Error ? err.name : typeof err;
    return {
      size,
      ok: false,
      written: size,
      errorName: name,
      errorMessage: message,
      errorString: String(err),
    };
  }
}
```

## `scripts/ceiling-probe.ts`

```ts
/**
 * feat-009 — drive the DO SQLite BLOB ceiling probe against a DEPLOYED Worker.
 *
 * Walks a coarse size list (256 KB, 512 KB, 1 MB, 1.5 MB, 2 MB, 4 MB, ...) until
 * a write fails, then binary-searches the byte gap between the largest success
 * and the smallest failure to pin the exact byte at which the deployed Durable
 * Object's SQLite rejects a single-row BLOB. Every raw response is printed, so
 * the verbatim error text and the exact failing size are captured in the
 * transcript — not paraphrased, not summarised.
 *
 * Point it at the DEPLOYED host. Local `wrangler dev` runs SQLite under
 * `workerd` and its limits are not guaranteed to match production; this number
 * becomes a published claim, and the project already caught local and deployed
 * diverging by two orders of magnitude on SSE block size.
 *
 *   bun scripts/ceiling-probe.ts <https://host> [thread]
 *        [--sizes 262144,524288,...] [--gate 1024]
 *
 * The shared secret comes from AGENT_SHARED_SECRET in the environment or
 * `.dev.vars` (via `readSharedSecret`). It is never an argv value — argv is
 * visible to every process on the machine.
 *
 * Spends no model tokens: the route it hits writes to SQLite only.
 */

import { readSharedSecret } from "./lib/ws";

const argv = process.argv.slice(2);
const positional = argv.filter((a) => !a.startsWith("--"));
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? undefined : argv[i + 1];
};

const origin = positional[0];
if (!origin) {
  console.error(
    "usage: bun scripts/ceiling-probe.ts <https://host> [thread] " +
      "[--sizes 262144,524288,...] [--gate 1024]",
  );
  process.exit(2);
}

const thread = positional[1] ?? `feat009-${Date.now()}`;
const KB = 1024;
const MB = 1024 * 1024;
const defaultSizes = [
  256 * KB, 512 * KB, 1 * MB, 1.5 * MB, 2 * MB, 4 * MB, 8 * MB, 16 * MB, 32 * MB,
];
const sizesArg = flag("sizes");
const coarse = sizesArg
  ? sizesArg
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0)
  : defaultSizes;
const gateSize = Number(flag("gate") ?? 1024);

const secret = await readSharedSecret();
const base = origin.replace(/\/+$/, "");

interface CeilingResult {
  size: number;
  ok: boolean;
  written?: number;
  readBack?: number;
  match?: boolean;
  errorName?: string;
  errorMessage?: string;
  errorString?: string;
}

interface ProbeOutput {
  status: number;
  body: string;
  result: CeilingResult | null;
}

async function probe(size: number): Promise<ProbeOutput> {
  const url = `${base}/thread/${encodeURIComponent(thread)}/ceiling?size=${size}`;
  const res = await fetch(url, { headers: { "x-agent-secret": secret } });
  const body = await res.text();
  let result: CeilingResult | null = null;
  try {
    const parsed = JSON.parse(body) as { result?: CeilingResult };
    result = parsed.result ?? null;
  } catch {
    // Non-JSON body (e.g. a Cloudflare error page) — treat as a hard failure
    // and let the raw body speak for itself in the summary.
    result = null;
  }
  return { status: res.status, body, result };
}

/** Exact bytes plus a human reading; the exact integer is always present. */
function fmt(n: number): string {
  if (n >= MB) return `${n} bytes (${(n / MB).toFixed(4)} MiB)`;
  if (n >= KB) return `${n} bytes (${(n / KB).toFixed(2)} KiB)`;
  return `${n} bytes`;
}

function tag(r: ProbeOutput): string {
  if (r.result?.ok) {
    return `OK (readBack ${r.result.readBack}, match ${r.result.match})`;
  }
  if (r.result && !r.result.ok) return `FAIL [${r.result.errorName}]`;
  return `FAIL (HTTP ${r.status}, non-JSON)`;
}

console.log(`worker     ${base}`);
console.log(`thread     ${thread}`);
console.log(`coarse     ${coarse.map(fmt).join(", ")}`);

// --- gate: confirm the route is live and the secret works, at a tiny size ---
console.log(`\n=== gate (${fmt(gateSize)}) ===`);
const gate = await probe(gateSize);
console.log(`HTTP ${gate.status}`);
console.log(gate.body);
if (gate.status !== 200 || !gate.result?.ok) {
  console.error(
    "\nGate probe failed. Either the route is not deployed yet, the secret is " +
      "wrong, or the ceiling is below the gate size. Aborting before the sweep.",
  );
  process.exit(1);
}

// --- coarse sweep: find the first failing list size ---
console.log("\n=== coarse sweep ===");
let largestSuccess = gateSize; // the gate succeeded
let smallestFailure = -1;
let failureOutput: ProbeOutput | null = null;
for (const size of coarse) {
  const r = await probe(size);
  console.log(`  ${fmt(size).padEnd(34)} -> HTTP ${r.status}  ${tag(r)}`);
  if (r.result?.ok) {
    largestSuccess = Math.max(largestSuccess, size);
  } else {
    smallestFailure = size;
    failureOutput = r;
    break;
  }
}

if (smallestFailure === -1) {
  console.log(
    "\nNo failure within the coarse list. The ceiling is above the largest " +
      "size tried; extend --sizes. (Workers DO SQLite is not unbounded, so if " +
      "this fires, the boundary is at the allocation/memory layer, not SQLite.)",
  );
  process.exit(0);
}

// --- binary search between largestSuccess (OK) and smallestFailure (FAIL) ---
// Assumes the ceiling is monotonic in size, which a per-row byte limit is.
console.log(
  `\n=== binary search between ${fmt(largestSuccess)} (OK) and ${fmt(
    smallestFailure,
  )} (FAIL) ===`,
);
let lo = largestSuccess; // known OK
let hi = smallestFailure; // known FAIL
while (hi - lo > 1) {
  const mid = lo + ((hi - lo) >> 1);
  const r = await probe(mid);
  console.log(`  ${fmt(mid).padEnd(34)} -> HTTP ${r.status}  ${tag(r)}`);
  if (r.result?.ok) {
    lo = mid;
  } else {
    hi = mid;
    failureOutput = r;
  }
}

// --- confirm the byte boundary: lo must pass, lo+1 must fail ---
const confirmOk = await probe(lo);
const confirmFail = await probe(lo + 1);
console.log("\n=== confirm boundary ===");
console.log(`  ${fmt(lo).padEnd(34)} -> HTTP ${confirmOk.status}  ${tag(confirmOk)}`);
console.log(
  `  ${fmt(lo + 1).padEnd(34)} -> HTTP ${confirmFail.status}  ${tag(confirmFail)}`,
);

// --- summary: exactly what the measurement needs on the record ---
console.log("\n=== SUMMARY ===");
console.log(`largest SUCCESS   ${fmt(lo)}`);
console.log(`smallest FAILURE  ${fmt(hi)}   (= largest success + ${hi - lo} byte)`);
console.log(
  `\nRaw output at the LARGEST SUCCESS (${fmt(lo)}):`,
);
console.log(`HTTP ${confirmOk.status}`);
console.log(confirmOk.body);
console.log(
  `\nRaw output at the SMALLEST FAILURE (${fmt(hi)}):`,
);
console.log(`HTTP ${failureOutput?.status ?? confirmFail.status}`);
console.log(failureOutput?.body ?? confirmFail.body);
```

## Wiring (the rest of commit `1ac4851`, now squashed away)

```diff
diff --git a/src/agent-thread.ts b/src/agent-thread.ts
index a9a9122..ba609b4 100644
--- a/src/agent-thread.ts
+++ b/src/agent-thread.ts
@@ -1,6 +1,7 @@
 import { Agent } from "@earendil-works/pi-agent-core";
 import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
 import { DurableObject } from "cloudflare:workers";
+import { probeCeiling as runCeilingProbe, type CeilingResult } from "./ceiling";
 import { offersSubprotocol, WS_SUBPROTOCOL } from "./auth";
 import type { Env } from "./env";
 import { runSpike, type SpikeResult } from "./isolate";
@@ -192,6 +193,16 @@ export class AgentThread extends DurableObject<Env> {
     return roundTrip(this.env.R2, `${R2_SPIKE_PREFIX}${this.tenantId}`);
   }
 
+  /**
+   * feat-009 — attempt to write `size` bytes into a one-row scratch BLOB and
+   * read it back. TEMPORARY measurement probe (see `src/ceiling.ts`); reverted
+   * once the ceiling is recorded. The filesystem built in feat-010 will sit
+   * *under* the measured ceiling, not query it live.
+   */
+  ceilingProbe(size: number): CeilingResult {
+    return runCeilingProbe(this.ctx.storage, size);
+  }
+
   /**
    * Accept the WebSocket upgrade. This is the thread's only turn transport —
    * `POST /chat` was removed in feat-007.
diff --git a/src/index.ts b/src/index.ts
index f47e81f..de6b2e9 100644
--- a/src/index.ts
+++ b/src/index.ts
@@ -95,6 +95,24 @@ export default {
           return json({ thread: route.threadId, r2: await stub.r2RoundTrip() });
         }
 
+        // feat-009 — temporary ceiling probe. `size` is a positive integer
+        // number of bytes; the DO generates the bytes internally so a transport
+        // limit cannot masquerade as a SQLite ceiling. Gated like every other
+        // thread route. Reverted once the measurement is recorded.
+        if (route.action === "ceiling") {
+          const size = Number(url.searchParams.get("size") ?? "NaN");
+          if (!Number.isInteger(size) || size <= 0) {
+            return json(
+              { error: "`size` must be a positive integer number of bytes" },
+              400,
+            );
+          }
+          return json({
+            thread: route.threadId,
+            result: await stub.ceilingProbe(size),
+          });
+        }
+
         const count =
           route.action === "bump" ? await stub.bump() : await stub.count();
         return json({
@@ -112,6 +130,7 @@ export default {
               "/health",
               "/thread/:id/(bump|count|spike|history)",
               "/thread/:id/r2",
+              "/thread/:id/ceiling?size=<bytes>",
               "/thread/:id/events?since=<seq>",
               "WebSocket /thread/:id/ws",
             ],
diff --git a/src/routes.ts b/src/routes.ts
index 1877bee..45e35b8 100644
--- a/src/routes.ts
+++ b/src/routes.ts
@@ -14,6 +14,9 @@ export type ThreadAction = (typeof THREAD_ACTIONS)[number];
 // its brief: "replace the POST route with a WebSocket". Both transports carried
 // the identical `WireEvent` vocabulary, so keeping the POST would have meant
 // maintaining two paths to the same `commit()` through feat-008's resume work.
+// `ceiling` is feat-009's temporary measurement probe — reverted once the
+// SQLite BLOB ceiling is recorded in docs/DECISIONS.md. It is a thread action
+// so it goes through the same shared-secret gate as every other write route.
 const THREAD_ACTIONS = [
   "bump",
   "count",
@@ -22,6 +25,7 @@ const THREAD_ACTIONS = [
   "history",
   "events",
   "r2",
+  "ceiling",
 ] as const;
 
 function isThreadAction(value: string): value is ThreadAction {
diff --git a/test/routes.test.ts b/test/routes.test.ts
index 016f812..d379d47 100644
--- a/test/routes.test.ts
+++ b/test/routes.test.ts
@@ -37,6 +37,17 @@ describe("parseRoute", () => {
       threadId: "alpha",
       action: "events",
     });
+    expect(parseRoute("/thread/alpha/r2")).toEqual({
+      kind: "thread",
+      threadId: "alpha",
+      action: "r2",
+    });
+    // feat-009 — temporary ceiling probe action.
+    expect(parseRoute("/thread/alpha/ceiling")).toEqual({
+      kind: "thread",
+      threadId: "alpha",
+      action: "ceiling",
+    });
   });
 
   test("trailing slashes are tolerated", () => {
```

## The extra column used by the 2026-07-30 correction pass

The correction (whole-row-record cap) was taken with the table widened to
`(id INTEGER PRIMARY KEY, blob BLOB NOT NULL, pad TEXT)`, `probeCeiling` taking a
second `pad = 0` argument that binds `"x".repeat(pad)` as a third value, and the
route reading `&pad=<bytes>` from the query string. That variant was run against
local `wrangler dev` only and was never deployed.
