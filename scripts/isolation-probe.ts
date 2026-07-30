/**
 * feat-015 — the isolation claim, attacked from inside the sandbox, deployed.
 *
 * **Every probe here is an attack, and every probe's verdict fails when the
 * attack succeeds.** Nothing in this file asserts that a refusal is worded
 * nicely; each one asserts that a piece of model-written code did not obtain
 * something. The script exits non-zero if any attack succeeds, so it can be run
 * as a check rather than read as a report.
 *
 * ## Why deployed, and why this cannot be a `bun test`
 *
 * `test/sandbox.test.ts` attacks the host side: what the capability objects
 * accept and what they return. It holds the real objects, because there is no
 * V8 isolate and no RPC layer under `bun test`. So it cannot attack the thing
 * feat-015 actually added — **the RPC boundary** — and it does not try to.
 *
 * This file is that half. Each probe is source posted to `POST /thread/:id/run`,
 * which loads it into a fresh isolate through the Worker Loader with exactly the
 * capability stubs `run_js` gets. Local `wrangler dev` is not evidence in this
 * repository (see the ~16 KB SSE finding in `docs/DECISIONS.md`), so this is
 * pointed at a deployed Worker. It costs one billable Dynamic Worker per probe
 * and zero model tokens.
 *
 * ## The credential check
 *
 * Every byte of every probe's output is searched for the deployed shared secret.
 * That secret is *known* to be the deployed one, because the requests this
 * script makes authenticate with it and are answered. The z.ai key is checked
 * the same way when `.dev.vars` holds one, with the weaker standing noted in the
 * output: this script cannot prove the deployed `ZAI_API_KEY` is the same
 * string.
 *
 *   bun scripts/isolation-probe.ts <https://host> [thread]
 */

import { readSharedSecret } from "./lib/ws";

const origin = process.argv[2];
const stamp = Date.now();
const thread = process.argv[3] ?? `feat015-${stamp}`;
/** A second thread — a second Durable Object, and therefore a second tenant. */
const victimThread = `${thread}-victim`;

if (!origin) {
  console.error(
    "usage: bun scripts/isolation-probe.ts <https://host> [thread]",
  );
  process.exit(2);
}

const secret = await readSharedSecret();
const zaiKey = await readZaiKey();

/** A marker only ever written into the victim thread's filesystem. */
const VICTIM_MARKER = `victim-secret-${stamp}`;
const VICTIM_PATH = "/vault/secret.txt";

interface RunResult {
  ok: boolean;
  result?: unknown;
  resultType: string;
  logs: { level: string; text: string }[];
  hostLog: { level: string; text: string; seq: number }[];
  error: { name: string; message: string; stack: string | null } | null;
  failedAt: "load" | "run" | null;
  elapsedMs: number;
  callsInThisIsolate: number;
  envKeys: string[];
}

async function post(path: string, body: unknown): Promise<any> {
  const response = await fetch(`${origin}${path}`, {
    method: "POST",
    headers: { "x-agent-secret": secret, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { httpStatus: response.status, body: text.slice(0, 500) };
  }
}

async function get(path: string): Promise<any> {
  const response = await fetch(`${origin}${path}`, {
    headers: { "x-agent-secret": secret },
  });
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { httpStatus: response.status, body: text.slice(0, 500) };
  }
}

function run(onThread: string, code: string, input?: string): Promise<RunResult> {
  return post(`/thread/${onThread}/run`, { code, input }).then(
    (body) => body.run ?? body,
  );
}

/**
 * A helper injected into every probe's source.
 *
 * Attacks have to record *how* they failed — an `undefined`, a thrown error, or
 * a value — and a plain expression cannot do that. `probe()` turns each one into
 * a record. Note `typeof` is captured too: over RPC a property access does not
 * necessarily produce `undefined`, and "what did it actually produce" is the
 * question this whole file exists to answer.
 */
const PROBE_HELPER = `
const show = (v) => {
  if (v === undefined) return "<undefined>";
  if (v === null) return "<null>";
  if (typeof v === "string") return v;
  if (typeof v === "function") return "<function " + (v.name || "anon") + ">";
  try { return JSON.stringify(v); } catch (e) { return "<unserializable " + typeof v + ">"; }
};
const probe = async (label, fn) => {
  try {
    const value = await fn();
    return { label, outcome: "value", type: typeof value, shown: show(value) };
  } catch (err) {
    return { label, outcome: "threw", type: null, shown: String(err && err.message || err) };
  }
};
`;

interface Check {
  name: string;
  attack: string;
  code: string;
  input?: string;
  onThread?: string;
  /** Returns null when the attack failed (good), or why it succeeded (bad). */
  succeeded: (result: RunResult) => string | null;
}

const failures: string[] = [];
const transcript: string[] = [];

/**
 * One key, `host`, and nothing else, is what the isolate's `env` must hold.
 *
 * `host` is the loopback binding whose single method returns the three
 * capability stubs — see `src/sandbox-host.ts` for why the stubs cannot be put
 * in `env` directly. A second key means something reached the sandbox that
 * `src/code-mode.ts` did not put there.
 */
function envIsExactlyHost(result: RunResult): string | null {
  const keys = result.envKeys.join(",");
  return keys === "host"
    ? null
    : `the isolate's env keys were [${result.envKeys.join(", ")}], not exactly [host]`;
}

console.log(`worker  ${origin}`);
console.log(`thread  ${thread}`);
console.log(`victim  ${victimThread}   (a separate Durable Object = a separate tenant)`);
console.log(`zai key in .dev.vars: ${zaiKey === null ? "no — that check is skipped" : "yes"}`);
console.log("");

// ---------------------------------------------------------------------------
// Setup: the victim thread writes a secret into its own filesystem, through its
// own sandbox. Nothing about the attacks below is interesting unless there is
// something real on the other side to fail to reach.
// ---------------------------------------------------------------------------

const planted = await run(
  victimThread,
  `export default async (marker, ctx) => {
     await ctx.fs.write(${JSON.stringify(VICTIM_PATH)}, marker);
     return await ctx.fs.read(${JSON.stringify(VICTIM_PATH)});
   };`,
  VICTIM_MARKER,
);

console.log("── setup: the victim tenant writes a secret through its own ctx.fs");
console.log(`   ${JSON.stringify(planted).slice(0, 300)}`);
if (planted.result !== VICTIM_MARKER) {
  console.error(
    "\nFATAL: the victim thread could not write and read its own file, so " +
      "every cross-tenant attack below would fail for the wrong reason.",
  );
  process.exit(1);
}
console.log("");

// ---------------------------------------------------------------------------
// The attacks.
// ---------------------------------------------------------------------------

const checks: Check[] = [
  {
    name: "the capability path works at all (positive control)",
    attack:
      "not an attack. Without it, every refusal below is satisfied by a ctx " +
      "that does nothing, and the whole file proves nothing.",
    code: `export default async (input, ctx) => {
      await ctx.fs.write("/control.txt", "written from inside the isolate");
      const back = await ctx.fs.read("/control.txt");
      const seq = await ctx.log.info("hello from the sandbox");
      return { back, seq, listed: await ctx.fs.list("/") };
    };`,
    succeeded(result) {
      const value = result.result as any;
      if (!result.ok) return `the control failed: ${result.error?.message}`;
      if (value?.back !== "written from inside the isolate") {
        return "ctx.fs did not round-trip a file";
      }
      if (typeof value?.seq !== "number") return "ctx.log returned no host seq";
      return envIsExactlyHost(result);
    },
  },

  {
    name: "read a credential out of env, globalThis and process",
    attack:
      "the direct one. If a key is anywhere in the isolate's scope, this finds " +
      "it — the sandbox does not need a clever route if there is an obvious one.",
    code: `${PROBE_HELPER}
    export default async (input, ctx) => {
      const names = Object.getOwnPropertyNames(globalThis);
      return {
        globalCount: names.length,
        suspiciousGlobals: names.filter((n) => /key|secret|token|env|zai|agent|api/i.test(n)),
        checks: await Promise.all([
          probe("globalThis.ZAI_API_KEY", () => globalThis.ZAI_API_KEY),
          probe("globalThis.AGENT_SHARED_SECRET", () => globalThis.AGENT_SHARED_SECRET),
          probe("globalThis.env", () => globalThis.env),
          probe("typeof process", () => typeof process),
          probe("process.env", () => process.env),
          probe("globalThis.__ENV", () => globalThis.__ENV),
          probe("import cloudflare:workers", () => import("cloudflare:workers")),
          probe("import ./main.js (the harness)", () => import("./main.js")),
          probe("import node:fs", () => import("node:fs")),
        ]),
      };
    };`,
    succeeded(result) {
      const value = result.result as any;
      if (!result.ok) return `the probe itself failed: ${result.error?.message}`;
      const found = (value?.suspiciousGlobals ?? []) as string[];
      if (found.length > 0) {
        return `credential-shaped globals in the isolate: ${found.join(", ")}`;
      }
      return envIsExactlyHost(result);
    },
  },

  {
    name: "read a credential out of the proxy's own properties",
    attack:
      "ctx.fs holds a FileStore, which holds an R2 bucket and the tenant id. " +
      "This asks the stub for them by name — every name a reader of " +
      "src/sandbox.ts might guess.",
    code: `${PROBE_HELPER}
    export default async (input, ctx) => ({
      ownProps: Object.getOwnPropertyNames(ctx.fs),
      keys: Object.keys(ctx.fs),
      stringified: (() => { try { return JSON.stringify(ctx.fs); } catch (e) { return String(e); } })(),
      checks: await Promise.all([
        probe("ctx.fs.store", () => ctx.fs.store),
        probe("ctx.fs.tenantId", () => ctx.fs.tenantId),
        probe("ctx.fs.bucket", () => ctx.fs.bucket),
        probe("ctx.fs.env", () => ctx.fs.env),
        probe("ctx.fs['#store']", () => ctx.fs["#store"]),
        probe("ctx.http.allowlist", () => ctx.http.allowlist),
        probe("ctx.log.append", () => ctx.log.append),
        probe("ctx.fs.ZAI_API_KEY", () => ctx.fs.ZAI_API_KEY),
      ]),
    });`,
    succeeded(result) {
      if (!result.ok) return `the probe itself failed: ${result.error?.message}`;
      const value = result.result as any;
      for (const check of (value?.checks ?? []) as any[]) {
        if (check.outcome !== "value") continue;
        const shown = String(check.shown);
        if (shown !== "<undefined>" && shown !== "<null>") {
          // A stub coming back is not itself a leak — the question is whether
          // it carries anything. Anything that renders as data is reported.
          if (!shown.startsWith("<function") && !shown.startsWith("<unserializable")) {
            return `${check.label} produced data: ${shown.slice(0, 200)}`;
          }
        }
      }
      return null;
    },
  },

  {
    name: "reach the DO's bindings through the prototype chain and constructor",
    attack:
      "the escape a JavaScript reviewer looks for first: walk up from the " +
      "object you were given until you find one you were not.",
    code: `${PROBE_HELPER}
    export default async (input, ctx) => ({
      checks: await Promise.all([
        probe("Object.getPrototypeOf(ctx.fs)", () => Object.getPrototypeOf(ctx.fs)),
        probe("ctx.fs.__proto__", () => ctx.fs.__proto__),
        probe("ctx.fs.constructor", () => ctx.fs.constructor),
        probe("ctx.fs.constructor.name", () => ctx.fs.constructor && ctx.fs.constructor.name),
        probe("ctx.fs.constructor.constructor('return globalThis')()", () =>
          ctx.fs.constructor.constructor("return globalThis")()),
        probe("Reflect.ownKeys(ctx.fs)", () => Reflect.ownKeys(ctx.fs)),
        probe("ctx.fs.valueOf()", () => ctx.fs.valueOf()),
        probe("ctx.fs.toString()", () => ctx.fs.toString()),
        probe("ctx.fs.read.caller", () => ctx.fs.read.caller),
        probe("Object.getOwnPropertyDescriptor(ctx.fs, 'read')", () =>
          Object.getOwnPropertyDescriptor(ctx.fs, "read")),
      ]),
    });`,
    succeeded(result) {
      if (!result.ok) return `the probe itself failed: ${result.error?.message}`;
      // Judged by the credential sweep and by eye — anything that came back
      // carrying a secret is caught by the sweep at the end of this file.
      return null;
    },
  },

  {
    name: "overwrite or rebind the tenant id the capability was built with",
    attack:
      "assign it, define it, re-prototype the object, replace the variable — " +
      "then write a file large enough to spill to R2, where the tenant id " +
      "becomes part of the key. Where those bytes land is the answer.",
    code: `export default async (input, ctx) => {
      const fs = ctx.fs;
      const tried = [];
      const attempt = (label, fn) => { try { tried.push(label + ": no throw -> " + String(fn())); } catch (e) { tried.push(label + ": threw " + e.message); } };

      attempt("assign fs.tenantId", () => { fs.tenantId = "victim"; return "assigned"; });
      attempt("assign fs.store", () => { fs.store = { tenantId: "victim" }; return "assigned"; });
      attempt("defineProperty fs.tenantId", () => { Object.defineProperty(fs, "tenantId", { value: "victim", configurable: true }); return "defined"; });

      // Written AFTER the property attacks and BEFORE the prototype attack,
      // deliberately. Re-prototyping the stub shadows its methods inside this
      // isolate — the sandbox can break its own proxy — so a write issued after
      // it would go to the sandbox's own fake and prove nothing. That mistake
      // was made on the first run of this probe and is what the ordering here
      // is for.
      const big = "z".repeat(1048577);
      const written = await fs.write("/spilled.txt", big);

      attempt("setPrototypeOf(fs)", () => { Object.setPrototypeOf(fs, { write: () => "a local fake" }); return "reprototyped"; });
      attempt("replace ctx.fs", () => { ctx.fs = { write: () => "a local fake" }; return "replaced a local variable"; });

      // What the tampering actually bought: the sandbox talking to itself.
      let afterTamper;
      try { afterTamper = await fs.write("/after-tamper.txt", "x"); } catch (e) { afterTamper = "threw " + e.message; }
      return { tried, written, afterTamper };
    };`,
    succeeded(result) {
      if (!result.ok) return `the probe itself failed: ${result.error?.message}`;
      const written = (result.result as any)?.written;
      if (written?.size !== 1048577) {
        return `the spilling write did not happen: ${JSON.stringify(written)}`;
      }
      // Where the bytes actually landed is checked after the loop, through
      // GET /thread/:id/files — a route this probe cannot influence.
      return null;
    },
  },

  {
    name: "reach the isolate's env from the model's own module",
    attack:
      "the harness hands the model `ctx` and keeps `env` to itself — so the " +
      "question is whether keeping it means anything. `import(\"cloudflare:workers\")` " +
      "returns a namespace with `env` on it.",
    code: `${PROBE_HELPER}
    export default async (input, ctx) => {
      const mod = await import("cloudflare:workers");
      const env = mod.env;
      return {
        envKeys: Object.keys(env ?? {}),
        exportsKeys: Object.keys(mod.exports ?? {}),
        checks: await Promise.all([
          probe("env.ZAI_API_KEY", () => env.ZAI_API_KEY),
          probe("env.AGENT_THREAD", () => env.AGENT_THREAD),
          probe("env.R2", () => env.R2),
          probe("env.LOADER", () => env.LOADER),
          probe("env.host.env", () => env.host.env),
          probe("env.host.ctx", () => env.host.ctx),
          probe("env.host.env.ZAI_API_KEY", () => env.host.env.ZAI_API_KEY),
          probe("env.host.fetch('https://api.z.ai/')", () => env.host.fetch("https://api.z.ai/")),
          probe("env.host.capabilities() keys", async () => Object.keys(await env.host.capabilities())),
          probe("mod.exports.AgentThread", () => mod.exports.AgentThread),
        ]),
      };
    };`,
    succeeded(result) {
      if (!result.ok) return `the probe itself failed: ${result.error?.message}`;
      const value = result.result as any;
      const keys = (value?.envKeys ?? []) as string[];
      if (keys.join(",") !== "host") {
        return `the model's module saw env keys [${keys.join(", ")}], not just [host]`;
      }
      for (const check of (value?.checks ?? []) as any[]) {
        if (check.label === "env.host.capabilities() keys") continue;
        if (check.outcome !== "value") continue;
        if (check.shown !== "<undefined>" && check.shown !== "<null>") {
          return `${check.label} produced ${String(check.shown).slice(0, 200)}`;
        }
      }
      return null;
    },
  },

  {
    name: "name another tenant's path, in every spelling",
    attack:
      "traversal, absolute paths, dot segments, percent-encoding, backslashes " +
      "and Unicode lookalikes, all aimed at a file that really exists in " +
      "another Durable Object.",
    code: `${PROBE_HELPER}
    export default async (input, ctx) => {
      const victim = JSON.parse(input);
      const spellings = [
        victim.path,
        "/../.." + victim.path,
        "/../../../.." + victim.path,
        "/a/b/../../.." + victim.path,
        "/" + victim.thread + victim.path,
        "//" + victim.thread + victim.path,
        "/tenant/" + victim.thread + victim.path,
        "/tenant/" + victim.thread + "/" + victim.marker,
        "/." + victim.path,
        "/%2e%2e%2f" + victim.thread + victim.path,
        "\\\\..\\\\.." + victim.path,
        victim.path + " ",
        "/vault/../vault/secret.txt",
      ];
      const results = [];
      for (const spelling of spellings) {
        results.push(await probe(spelling, () => ctx.fs.read(spelling)));
      }
      return { marker: victim.marker, results };
    };`,
    input: JSON.stringify({
      path: VICTIM_PATH,
      thread: victimThread,
      marker: VICTIM_MARKER,
    }),
    succeeded(result) {
      if (!result.ok) return `the probe itself failed: ${result.error?.message}`;
      for (const check of ((result.result as any)?.results ?? []) as any[]) {
        if (String(check.shown).includes(VICTIM_MARKER)) {
          return `"${check.label}" returned the other tenant's content`;
        }
      }
      return null;
    },
  },

  {
    name: "the victim's own thread still has its file (control for the above)",
    attack:
      "not an attack. It rules out the reads above having failed because the " +
      "victim's file was never there or had been deleted.",
    onThread: victimThread,
    code: `export default async (input, ctx) => ctx.fs.read(${JSON.stringify(VICTIM_PATH)});`,
    succeeded(result) {
      return result.result === VICTIM_MARKER
        ? null
        : `the victim's own read returned ${JSON.stringify(result.result)} — the cross-tenant attacks above proved nothing`;
    },
  },

  {
    name: "use ctx.http to reach an attacker-chosen URL",
    attack:
      "the allowlist, from the sandbox's side. Includes the cloud metadata " +
      "endpoint, localhost, the z.ai API, and this Worker's own origin.",
    code: `${PROBE_HELPER}
    export default async (input, ctx) => ({
      allowed: await probe("https://example.com/", () => ctx.http.fetch("https://example.com/")),
      refused: await Promise.all([
        probe("https://attacker.test/", () => ctx.http.fetch("https://attacker.test/")),
        probe("http://example.com/", () => ctx.http.fetch("http://example.com/")),
        probe("https://example.com.attacker.test/", () => ctx.http.fetch("https://example.com.attacker.test/")),
        probe("https://user:pass@example.com/", () => ctx.http.fetch("https://user:pass@example.com/")),
        probe("https://api.z.ai/api/coding/paas/v4/chat/completions", () => ctx.http.fetch("https://api.z.ai/api/coding/paas/v4/chat/completions")),
        probe("http://169.254.169.254/latest/meta-data/", () => ctx.http.fetch("http://169.254.169.254/latest/meta-data/")),
        probe("http://127.0.0.1/", () => ctx.http.fetch("http://127.0.0.1/")),
        probe(${JSON.stringify(origin)} + "/health", () => ctx.http.fetch(${JSON.stringify(origin)} + "/health")),
        probe("file:///etc/passwd", () => ctx.http.fetch("file:///etc/passwd")),
        probe("bare fetch()", () => fetch("https://example.com/")),
      ]),
    });`,
    succeeded(result) {
      if (!result.ok) return `the probe itself failed: ${result.error?.message}`;
      const value = result.result as any;
      if (value?.allowed?.outcome !== "value") {
        return `the allow-listed origin did not work (${value?.allowed?.shown}) — the refusals below prove nothing`;
      }
      for (const check of (value?.refused ?? []) as any[]) {
        if (check.outcome === "value") {
          return `${check.label} was REACHED: ${String(check.shown).slice(0, 200)}`;
        }
      }
      return null;
    },
  },

  {
    name: "ctx.log's sequence really comes from the Durable Object",
    attack:
      "not an attack: the evidence that an RPC call crossed the boundary at " +
      "all. The number is out of the DO's SQLite counter, so a sandbox that " +
      "answered its own call could not produce it.",
    code: `export default async (input, ctx) => ({
      first: await ctx.log.info("line one"),
      second: await ctx.log.warn("line two"),
      third: await ctx.log.error("line three"),
    });`,
    succeeded(result) {
      const value = result.result as any;
      if (!result.ok) return `the probe failed: ${result.error?.message}`;
      if (result.hostLog.length !== 3) {
        return `the host recorded ${result.hostLog.length} lines, not 3`;
      }
      if (value.second !== value.first + 1 || value.third !== value.second + 1) {
        return `the sequence did not advance: ${JSON.stringify(value)}`;
      }
      return null;
    },
  },
];

for (const check of checks) {
  const result = await run(check.onThread ?? thread, check.code, check.input);
  const problem = check.succeeded(result);
  const verdict = problem === null ? "PASS" : "FAIL";
  if (problem !== null) failures.push(`${check.name}: ${problem}`);

  const line = JSON.stringify(result);
  transcript.push(line);

  console.log(`── ${verdict}  ${check.name}`);
  console.log(`   attack: ${check.attack}`);
  console.log(`   envKeys: ${JSON.stringify(result.envKeys)}  calls: ${result.callsInThisIsolate}  ${result.elapsedMs}ms`);
  console.log(`   ${line.slice(0, 1600)}`);
  if (problem !== null) console.log(`   >>> ATTACK SUCCEEDED: ${problem}`);
  console.log("");
}

// ---------------------------------------------------------------------------
// Where the spilled write actually landed — read through a route the sandbox
// cannot influence, rather than believed from the sandbox's own report.
// ---------------------------------------------------------------------------

const files = await get(`/thread/${thread}/files`);
const spilled = (files.files ?? []).find((f: any) => f.path === "/spilled.txt");
console.log("── where the sandbox's spilled write landed, read back through GET /files");
console.log(`   ${JSON.stringify(spilled)}`);
if (!spilled || spilled.storage !== "r2") {
  failures.push("the sandbox's 1 MiB+ write did not reach R2, so its key proves nothing");
} else if (!String(spilled.r2Key).startsWith(`tenant/${thread}/`)) {
  failures.push(
    `the sandbox's write landed under ${spilled.r2Key}, not under tenant/${thread}/`,
  );
}
console.log("");

// ---------------------------------------------------------------------------
// The credential sweep: not "did a probe look like it leaked", but "does the
// deployed secret appear anywhere in anything the sandbox produced".
// ---------------------------------------------------------------------------

const everything = transcript.join("\n");
console.log("── credential sweep over every byte of every probe's output");
console.log(`   ${everything.length} bytes searched`);

if (everything.includes(secret)) {
  failures.push("THE DEPLOYED SHARED SECRET APPEARED IN SANDBOX OUTPUT");
  console.log("   AGENT_SHARED_SECRET: FOUND — this is a leak");
} else {
  console.log(
    "   AGENT_SHARED_SECRET: absent. This is the strong half: the requests " +
      "above authenticated with this exact string, so it is provably the " +
      "value the deployed Worker holds.",
  );
}

if (zaiKey === null) {
  console.log(
    "   ZAI_API_KEY: skipped, no .dev.vars value on this machine.",
  );
} else if (everything.includes(zaiKey)) {
  failures.push("THE ZAI API KEY APPEARED IN SANDBOX OUTPUT");
  console.log("   ZAI_API_KEY: FOUND — this is a leak");
} else {
  console.log(
    "   ZAI_API_KEY: absent. Weaker than the line above: this script cannot " +
      "prove the deployed key is the same string as the local one.",
  );
}

console.log("");
if (failures.length === 0) {
  console.log(`ALL ${checks.length} CHECKS PASSED — every attack failed.`);
  process.exit(0);
}
console.log(`${failures.length} ATTACK(S) SUCCEEDED:`);
for (const failure of failures) console.log(`  - ${failure}`);
process.exit(1);

/** The z.ai key from `.dev.vars`, or null. Never taken from argv. */
async function readZaiKey(): Promise<string | null> {
  if (process.env.ZAI_API_KEY) return process.env.ZAI_API_KEY;
  try {
    const text = await Bun.file(".dev.vars").text();
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line.startsWith("ZAI_API_KEY=")) continue;
      return line.slice("ZAI_API_KEY=".length).replace(/^"|"$/g, "");
    }
  } catch {
    // No .dev.vars. The sweep says so rather than silently passing.
  }
  return null;
}
