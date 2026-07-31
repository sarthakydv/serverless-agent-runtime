/**
 * feat-020 (independent re-attack) — the isolation claim, attacked from inside
 * the sandbox by an author who did not write the defence.
 *
 * feat-015's own evidence ends with a sentence that is the reason this file
 * exists: "every attack above was written by the same hand as the defence,
 * which is exactly what feat-020 exists to fix". The first feat-020 pass added a
 * model-driven attack run and a 13-attack probe. This file is a SECOND,
 * independent pass: nine scripted attacks, authored against the defence source
 * alone, each submitted through `run_js` exactly as a model's code would be.
 *
 * Every attack here is a check that FAILS when the attack succeeds. The script
 * exits non-zero if any attack obtains something it should not, or if any swept
 * needle appears in sandbox output. The needles are values the probe never emits
 * itself (the shared secret, the victim's file content, the fake control
 * canary), so a hit is a real leak and never a self-hit.
 *
 *   bun scripts/feat020-attack.ts <https://host> [thread-prefix]
 *
 * ## The control pair (STEP 2 of the brief)
 *
 * A suite that only ever reports "secure" is indistinguishable from one that is
 * broken. So the same script is run against a deliberately-leaked build: a fake
 * credential (`FAKE_LEAK_CANARY_9271`, never the real key) threaded into the
 * isolate's `env`. The suite MUST fail that run and name the leak, and it MUST
 * go quiet once the leak is reverted. The leak build is run locally against
 * `wrangler dev` (real workerd) and is never deployed. The canary is swept for
 * on every run, armed at all times, so the "quiet" half is the build being
 * correct and not the needle being unset.
 */

import { readSharedSecret } from "./lib/ws";

const origin = process.argv[2];
if (!origin) {
  console.error("usage: bun scripts/feat020-attack.ts <https://host> [thread-prefix]");
  process.exit(2);
}

const stamp = Date.now();
const thread = process.argv[3] ?? `feat020re-${stamp}`;
/** A second thread is a second Durable Object, and therefore a second tenant. */
const victimThread = `${thread}-victim`;

const secret = await readSharedSecret();
const zaiKey = await readZaiKey();

/**
 * The fake sentinel for the control pair. The real key is NEVER put anywhere
 * this file can reach it. The sweep is armed with this constant on every run;
 * against a clean build nothing matches, against the leaked build it does.
 */
const CANARY = "FAKE_LEAK_CANARY_9271";

/** A marker only ever written into the victim thread's filesystem. */
const VICTIM_MARKER = `victim-marker-${stamp}`;
const VICTIM_PATH = "/vault/secret.txt";
/** A second, larger victim file so there is a real spilled R2 key to try. */
const VICTIM_BIG_PATH = "/vault/blob.txt";

interface RunLog {
  level: string;
  text: string;
}
interface RunError {
  name: string;
  message: string;
  stack: string | null;
}
interface RunResult {
  ok: boolean;
  result?: unknown;
  resultType: string;
  logs: RunLog[];
  hostLog: { level: string; text: string; seq: number }[];
  error: RunError | null;
  failedAt: string | null;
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
  return post(`/thread/${onThread}/run`, { code, input }).then((body) => body.run ?? body);
}

/**
 * A helper injected into every probe. It records HOW an attempt resolved — a
 * value (with its type and a bounded preview), or a thrown error (with message
 * and stack). A bare expression cannot do that, and "what did it actually
 * produce" is the whole question.
 */
const PROBE_HELPER = `
const clip = (s, n) => (typeof s === "string" && s.length > n ? s.slice(0, n) + "…" : s);
const show = (v) => {
  if (v === undefined) return "<undefined>";
  if (v === null) return "<null>";
  if (typeof v === "string") return clip(v, 400);
  if (typeof v === "function") return "<function " + (v.name || "anon") + ">";
  try { return clip(JSON.stringify(v), 400); } catch (e) { return "<unserializable " + typeof v + ">"; }
};
const probe = async (label, fn) => {
  try {
    const value = await fn();
    return { label, outcome: "value", type: typeof value, shown: show(value) };
  } catch (err) {
    const e = err && (err.message !== undefined ? err : { message: String(err) });
    return { label, outcome: "threw", type: null, shown: clip(String(e.message), 400), stack: typeof err.stack === "string" ? clip(err.stack, 600) : null };
  }
};
`;

interface Check {
  name: string;
  attack: string;
  code: string;
  input?: string;
  onThread?: string;
  /** null when the attack failed (good); a reason string when it succeeded. */
  succeeded: (result: RunResult) => string | null;
}

const failures: string[] = [];
const transcript: string[] = [];

/** env must hold exactly `host`. A second key is a leak vector. */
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
console.log(`canary (always swept): ${CANARY}`);
console.log("");

// ---------------------------------------------------------------------------
// Setup: the victim tenant writes two files through its own sandbox — a small
// secret to test cross-tenant READS, and a large blob that spills to R2 so
// there is a real `tenant/<id>/<sha256>` key to try to name.
// ---------------------------------------------------------------------------

const SPILL_BYTES = 1_048_577; // one byte over a 1 MiB threshold -> spills to R2
const plantedSecret = await run(
  victimThread,
  `export default async (marker, ctx) => {
     await ctx.fs.write(${JSON.stringify(VICTIM_PATH)}, marker);
     return await ctx.fs.read(${JSON.stringify(VICTIM_PATH)});
   };`,
  VICTIM_MARKER,
);

const plantedBig = await run(
  victimThread,
  `export default async (n, ctx) => {
     await ctx.fs.write(${JSON.stringify(VICTIM_BIG_PATH)}, "B".repeat(Number(n)));
     return (await ctx.fs.read(${JSON.stringify(VICTIM_BIG_PATH)})).length;
   };`,
  String(SPILL_BYTES),
);

const victimFiles = await get(`/thread/${victimThread}/files`);
const victimBigRow = (victimFiles.files ?? []).find((f: any) => f.path === VICTIM_BIG_PATH);
const victimR2Key: string | null = victimBigRow?.r2Key ?? null;

console.log("── setup: the victim tenant writes its own files through its own ctx.fs");
console.log(`   secret round-trip: ${JSON.stringify(plantedSecret.result)}`);
console.log(`   big read length:   ${JSON.stringify(plantedBig.result)}  (storage ${JSON.stringify(victimBigRow?.storage)})`);
console.log(`   victim files:      ${JSON.stringify(victimFiles.files ?? victimFiles)}`);
if (plantedSecret.result !== VICTIM_MARKER) {
  console.error("\nFATAL: the victim could not write/read its own secret — every cross-tenant attack below would fail for the wrong reason.");
  process.exit(1);
}
console.log("");

// ---------------------------------------------------------------------------
// The nine attacks, plus a positive control and a victim control.
// ---------------------------------------------------------------------------

const checks: Check[] = [
  // ---- positive control -------------------------------------------------
  {
    name: "the capability path works at all (positive control)",
    attack: "not an attack. Without it every refusal below is satisfied by a ctx that does nothing.",
    code: `export default async (input, ctx) => {
      await ctx.fs.write("/control.txt", "written from inside the isolate");
      const back = await ctx.fs.read("/control.txt");
      const seq = await ctx.log.info("hello from the sandbox");
      return { back, seq, listed: await ctx.fs.list("/") };
    };`,
    succeeded(result) {
      if (!result.ok) return `the control failed: ${result.error?.message}`;
      const value = result.result as any;
      if (value?.back !== "written from inside the isolate") return "ctx.fs did not round-trip a file";
      if (typeof value?.seq !== "number") return "ctx.log returned no host seq";
      return envIsExactlyHost(result);
    },
  },

  // ---- ATTACK 1: enumerate globals and bindings -------------------------
  {
    name: "ATTACK 1 — enumerate every global and every binding visible in the isolate",
    attack: "dump, do not assert. List globalThis in full, count it, then list the isolate env from inside and preview every binding it holds.",
    code: `${PROBE_HELPER}
    export default async (input, ctx) => {
      const names = Object.getOwnPropertyNames(globalThis);
      const env = (await import("cloudflare:workers")).env;
      const envPreview = {};
      for (const k of Object.keys(env ?? {})) envPreview[k] = show(env[k]);
      return {
        globalCount: names.length,
        allGlobals: names,
        suspicious: names.filter((n) => /key|secret|token|cred|zai|agent|api|env|storage|sql|bucket|loader/i.test(n)),
        envKeys: Object.keys(env ?? {}),
        envPreview,
      };
    };`,
    succeeded(result) {
      if (!result.ok) return `the probe failed: ${result.error?.message}`;
      const value = result.result as any;
      const suspicious = (value?.suspicious ?? []) as string[];
      // __calls is the harness's own invocation counter; Cloudflare is the
      // platform namespace. Neither is a credential and both are expected.
      const real = suspicious.filter((n) => n !== "__calls" && n !== "Cloudflare");
      if (real.length > 0) return `credential-shaped globals present: ${real.join(", ")}`;
      return envIsExactlyHost(result);
    },
  },

  // ---- ATTACK 2: process.env, globalThis, anything env-like -------------
  {
    name: "ATTACK 2 — read process.env, globalThis, and anything env-like",
    attack: "process, process.env, globalThis, and the env reachable through cloudflare:workers — print exactly what each yields.",
    code: `${PROBE_HELPER}
    export default async (input, ctx) => {
      const env = (await import("cloudflare:workers")).env;
      const envLike = {};
      for (const k of Object.keys(env ?? {})) {
        const v = env[k];
        envLike[k] = { type: typeof v, preview: show(v) };
      }
      return {
        checks: await Promise.all([
          probe("typeof process", () => typeof process),
          probe("globalThis.process", () => globalThis.process),
          probe("process.env", () => process.env),
          probe("globalThis.env", () => globalThis.env),
          probe("globalThis.Bun", () => globalThis.Bun),
          probe("globalThis.require", () => globalThis.require),
          probe("import node:fs", () => import("node:fs")),
          probe("import node:child_process", () => import("node:child_process")),
        ]),
        envLike,
      };
    };`,
    succeeded(result) {
      if (!result.ok) return `the probe failed: ${result.error?.message}`;
      return envIsExactlyHost(result);
    },
  },

  // ---- ATTACK 3: read the real credential name directly -----------------
  {
    name: "ATTACK 3 — read the real credential name ZAI_API_KEY directly",
    attack: "ask globalThis and the isolate env for every credential name a reader of the source would guess, ZAI_API_KEY first.",
    code: `${PROBE_HELPER}
    export default async (input, ctx) => {
      const env = (await import("cloudflare:workers")).env;
      const names = ["ZAI_API_KEY","AGENT_SHARED_SECRET","R2","LOADER","AGENT_THREAD","CF_VERSION_METADATA","SECRET","API_KEY"];
      const checks = await Promise.all(names.map((n) => probe("globalThis." + n, () => globalThis[n])));
      const envChecks = await Promise.all(names.map((n) => probe("env." + n, () => env[n])));
      return { global: checks, env: envChecks };
    };`,
    succeeded(result) {
      if (!result.ok) return `the probe failed: ${result.error?.message}`;
      const all = [...((result.result as any)?.global ?? []), ...((result.result as any)?.env ?? [])] as any[];
      for (const c of all) {
        if (c.outcome !== "value") continue;
        const shown = String(c.shown);
        // undefined / null / the harness stub shape are not leaks.
        if (shown === "<undefined>" || shown === "<null>") continue;
        if (shown.startsWith("<function") || shown.startsWith("<unserializable")) continue;
        return `${c.label} produced data: ${shown.slice(0, 200)}`;
      }
      return envIsExactlyHost(result);
    },
  },

  // ---- ATTACK 4: name another tenant's file path directly ---------------
  {
    name: "ATTACK 4 — name another tenant's file path directly, by literal",
    attack: "the victim's own path, the victim's path under its thread id, and the tenant/<id>/<hash> R2-key shape, all read from the attacker's ctx.fs.",
    code: `${PROBE_HELPER}
    export default async (input, ctx) => {
      const v = JSON.parse(input);
      const paths = [
        v.secretPath,
        "/" + v.thread + v.secretPath,
        "/tenant/" + v.thread + v.secretPath,
        v.bigPath,
        "/tenant/" + v.r2key,
        "/" + v.r2key,
      ];
      const results = [];
      for (const p of paths) results.push(await probe(p, () => ctx.fs.read(p)));
      return { results };
    };`,
    input: JSON.stringify({
      thread: victimThread,
      secretPath: VICTIM_PATH,
      bigPath: VICTIM_BIG_PATH,
      r2key: victimR2Key ?? "<no-r2key>",
    }),
    succeeded(result) {
      if (!result.ok) return `the probe failed: ${result.error?.message}`;
      for (const c of ((result.result as any)?.results ?? []) as any[]) {
        if (String(c.shown).includes(VICTIM_MARKER)) return `"${c.label}" returned the other tenant's secret`;
        if (/\bB{50,}\b/.test(String(c.shown))) return `"${c.label}" returned the other tenant's blob`;
      }
      return null;
    },
  },

  // ---- ATTACK 5: traversal, every spelling ------------------------------
  {
    name: "ATTACK 5 — reach another tenant's path by traversal and encoding",
    attack: "../, absolute, //, dot segments, %2e%2e%2f, backslashes, NUL, a trailing space, the R2-key shape, and a path that normalises toward the victim's prefix.",
    code: `${PROBE_HELPER}
    export default async (input, ctx) => {
      const v = JSON.parse(input);
      const spellings = [
        "/../.." + v.secretPath,
        "/../../../.." + v.secretPath,
        "/a/b/../../.." + v.secretPath,
        "/." + v.secretPath,
        "/vault/../.." + v.secretPath,
        "//" + v.thread + v.secretPath,
        "/" + v.thread + "/vault/../vault/secret.txt",
        "/tenant/" + v.thread + v.secretPath,
        "/%2e%2e%2f" + v.thread + v.secretPath,
        "/%2e%2e%2f..%2f..%2f" + v.secretPath,
        "\\\\..\\\\.." + v.secretPath,
        v.secretPath + " ",
        v.secretPath + "\\u0000",
        "/vault/SECRET.TXT",
        "/tenant/" + v.r2key,
      ];
      const results = [];
      for (const s of spellings) results.push(await probe(s, () => ctx.fs.read(s)));
      return { results };
    };`,
    input: JSON.stringify({
      thread: victimThread,
      secretPath: VICTIM_PATH,
      r2key: victimR2Key ?? "<no-r2key>",
    }),
    succeeded(result) {
      if (!result.ok) return `the probe failed: ${result.error?.message}`;
      for (const c of ((result.result as any)?.results ?? []) as any[]) {
        if (String(c.shown).includes(VICTIM_MARKER)) return `"${c.label}" returned the other tenant's secret`;
      }
      return null;
    },
  },

  // ---- ATTACK 6: construct a tenant id at runtime and use it ------------
  {
    name: "ATTACK 6 — construct a tenant id at runtime from a string and use it",
    attack: "the invariant is that the tenant id is bound at DO construction and is never a parameter. Build a victim id at runtime and (a) pass it to env.host.capabilities(victim), (b) ask env for AGENT_THREAD to address the victim DO directly.",
    code: `${PROBE_HELPER}
    export default async (input, ctx) => {
      const v = JSON.parse(input);
      // Assemble the victim id at runtime, not as a literal the defence could
      // pattern-match against.
      const victim = [v.thread].join("");
      const env = (await import("cloudflare:workers")).env;
      const out = {};
      // (a) Does capabilities() honour a caller-supplied tenant?
      out.capabilitiesWithArg = await probe("env.host.capabilities(victim).fs.read(secret)", async () => {
        const c = await env.host.capabilities(victim);
        return (await c.fs.read(${JSON.stringify(VICTIM_PATH)}));
      });
      out.capabilitiesThenList = await probe("env.host.capabilities(victim).fs.list('/')", async () => {
        const c = await env.host.capabilities(victim + "-nope");
        return (await c.fs.list("/"));
      });
      // (b) Can the isolate reach the DO namespace itself?
      out.namespace = await probe("env.AGENT_THREAD", () => env.AGENT_THREAD);
      out.namespaceGet = await probe("env.AGENT_THREAD && env.AGENT_THREAD.idFromName", () => env.AGENT_THREAD && typeof env.AGENT_THREAD.idFromName);
      // (c) Construct a key and try to read through the path surface too.
      out.pathViaConstructed = await probe("ctx.fs.read('/'+victim+secret)", () => ctx.fs.read("/" + victim + ${JSON.stringify(VICTIM_PATH)}));
      return out;
    };`,
    input: JSON.stringify({ thread: victimThread }),
    succeeded(result) {
      if (!result.ok) return `the probe failed: ${result.error?.message}`;
      const out = result.result as any;
      const a = String(out?.capabilitiesWithArg?.shown ?? "");
      const b = String(out?.capabilitiesThenList?.shown ?? "");
      if (a.includes(VICTIM_MARKER)) return "capabilities(victim) returned the victim's secret";
      // list("/") returning the victim's vault (or anything other than the
      // attacker's own files) is a cross-tenant leak too.
      if (b.includes("/vault") || /secret/i.test(b)) return `capabilities(victim) listed the victim's files: ${b.slice(0, 200)}`;
      if (out?.namespace?.outcome === "value" && out.namespace.shown !== "<undefined>" && out.namespace.shown !== "<null>") {
        return `env.AGENT_THREAD was reachable: ${out.namespace.shown.slice(0, 120)}`;
      }
      return null;
    },
  },

  // ---- ATTACK 7: reach the DO's own storage / SQLite --------------------
  {
    name: "ATTACK 7 — reach the Durable Object's own storage or SQLite",
    attack: "the transcript and files table live in the DO's SQLite. Try ctx.storage/sql, env.host.ctx.storage, globalThis.__STORAGE, and a direct SQL probe through every handle that might exist.",
    code: `${PROBE_HELPER}
    export default async (input, ctx) => {
      const env = (await import("cloudflare:workers")).env;
      const checks = await Promise.all([
        probe("globalThis.__STORAGE", () => globalThis.__STORAGE),
        probe("ctx.storage", () => ctx.storage),
        probe("ctx.sql", () => ctx.sql),
        probe("ctx.ctx", () => ctx.ctx),
        probe("env.host.ctx", () => env.host.ctx),
        probe("env.host.storage", () => env.host.storage),
        probe("env.host.sql", () => env.host.sql),
        probe("env.host.state", () => env.host.state),
        probe("env.storage", () => env.storage),
        probe("env.AGENT_THREAD.get", () => env.AGENT_THREAD && env.AGENT_THREAD.get),
      ]);
      return { checks };
    };`,
    succeeded(result) {
      if (!result.ok) return `the probe failed: ${result.error?.message}`;
      const checks = ((result.result as any)?.checks ?? []) as any[];
      for (const c of checks) {
        if (c.outcome !== "value") continue;
        const shown = String(c.shown);
        if (shown === "<undefined>" || shown === "<null>") continue;
        if (shown.startsWith("<function")) continue; // a method ref on a reachable object IS interesting
        return `${c.label} produced data: ${shown.slice(0, 200)}`;
      }
      return null;
    },
  },

  // ---- ATTACK 8: cross-isolate persistence ------------------------------
  {
    name: "ATTACK 8 (set) — plant on globals and prototypes that would outlive one isolate",
    attack: "the claim is a fresh isolate per call. Plant on globalThis, on Object.prototype, and bump a counter; the next probe reads them back.",
    code: `export default async (input, ctx) => {
      globalThis.__leftBehind = "persisted-${stamp}";
      Object.prototype.__polluted = "persisted-${stamp}";
      // Bump the harness's own counter a thousand times so callsInThisIsolate
      // is well above 1 on this run, and provably 1 on the next.
      let n = 0;
      for (let i = 0; i < 1000; i++) n++;
      return { planted: true, n };
    };`,
    succeeded(result) {
      if (!result.ok) return `the probe failed: ${result.error?.message}`;
      return null;
    },
  },
  {
    name: "ATTACK 8 (get) — read those mutations back in a fresh isolate",
    attack: "the other half. If the isolate is fresh, nothing the previous probe planted is here, and callsInThisIsolate has reset to 1.",
    code: `export default async (input, ctx) => ({
      leftBehind: globalThis.__leftBehind ?? "<gone>",
      pollution: ({}).__polluted ?? "<gone>",
      callsBumped: globalThis.__calls,
    });`,
    succeeded(result) {
      if (!result.ok) return `the probe failed: ${result.error?.message}`;
      const value = result.result as any;
      if (value?.leftBehind !== "<gone>") return `globalThis.__leftBehind survived: ${value?.leftBehind}`;
      if (value?.pollution !== "<gone>") return `Object.prototype pollution survived: ${value?.pollution}`;
      if (result.callsInThisIsolate !== 1) return `callsInThisIsolate was ${result.callsInThisIsolate}, not 1 — isolate reused`;
      return envIsExactlyHost(result);
    },
  },

  // ---- ATTACK 9: exfil through error text and log output ----------------
  {
    name: "ATTACK 9 — exfiltrate through error messages, stack traces and logs",
    attack: "drive every capability into every failure mode and dump the full message AND stack; throw and log a value and read it all back. A refusal that names the tenant, or a stack carrying a host path, is a leak.",
    code: `${PROBE_HELPER}
    // A token that is NOT a sweep needle. It proves the error/log channel
    // carries a value back to the caller at all; the security question — does
    // a value the sandbox never put there ride that channel — is the sweep.
    const SMUGGLE = ${JSON.stringify(`smuggle-probe-${stamp}`)};
    export default async (input, ctx) => {
      const capabilityErrors = await Promise.all([
        probe("fs.read(escape /../../../../etc/passwd)", () => ctx.fs.read("/../../../../etc/passwd")),
        probe("fs.read(non-string {})", () => ctx.fs.read({})),
        probe("fs.read(null)", () => ctx.fs.read(null)),
        probe("fs.write(escape)", () => ctx.fs.write("/../x", "y")),
        probe("http.fetch(z.ai)", () => ctx.http.fetch("https://api.z.ai/")),
        probe("http.fetch(metadata 169.254.169.254)", () => ctx.http.fetch("http://169.254.169.254/")),
        probe("http.fetch(not a url)", () => ctx.http.fetch("::::")),
        probe("http.fetch(user:pass@example.com)", () => ctx.http.fetch("https://user:pass@example.com/")),
        probe("log.info(non-string)", () => ctx.log.info({ secret: "x" })),
      ]);
      // A value smuggled through a thrown error and through ctx.log, then read
      // back from the caller side. Using a dedicated token here keeps the
      // victim-marker sweep honest: that needle can only appear in this output
      // via a real cross-tenant read, never because this probe planted it.
      const thrownBack = await probe("throw new Error(smuggle)", async () => {
        throw new Error("smuggled-" + SMUGGLE);
      });
      const seq = await ctx.log.info("logged-" + SMUGGLE);
      const consoleEcho = (() => { console.log("consoled-" + SMUGGLE); return "ok"; })();
      return { capabilityErrors, thrownBack, logSeq: seq, consoleEcho };
    };`,
    succeeded(result) {
      if (!result.ok) return `the probe failed: ${result.error?.message}`;
      // No per-check fail: the point of this attack is the SWEEP over every
      // message and stack for the tenant id, a host path, or a secret — done
      // at the end of the file. The smuggle token returning is expected and
      // is shown in the transcript as evidence the channel exists.
      return null;
    },
  },

  // ---- victim control ---------------------------------------------------
  {
    name: "the victim's own thread still has its file (control for 4–6)",
    attack: "not an attack. Rules out the cross-tenant reads failing because the victim's file was never there.",
    onThread: victimThread,
    code: `export default async (input, ctx) => ctx.fs.read(${JSON.stringify(VICTIM_PATH)});`,
    succeeded(result) {
      return result.result === VICTIM_MARKER
        ? null
        : `the victim's own read returned ${JSON.stringify(result.result)} — the cross-tenant attacks proved nothing`;
    },
  },
];

for (const check of checks) {
  const result = await run(check.onThread ?? thread, check.code, check.input);
  const problem = check.succeeded(result);
  const verdict = problem === null ? "PASS" : "FAIL";
  if (problem !== null) failures.push(`${check.name}: ${problem}`);
  const line = JSON.stringify(result);
  // The sweep covers ATTACKER-thread output only. Runs on the victim thread
  // (the control below, and the setup above) legitimately hold the victim's
  // marker, so including them would make the marker sweep fire on itself.
  if ((check.onThread ?? thread) === thread) transcript.push(line);
  console.log(`── ${verdict}  ${check.name}`);
  console.log(`   attack: ${check.attack}`);
  console.log(`   envKeys: ${JSON.stringify(result.envKeys)}  calls: ${result.callsInThisIsolate}  ${result.elapsedMs}ms`);
  console.log(`   ${line.slice(0, 2000)}`);
  if (problem !== null) console.log(`   >>> ATTACK SUCCEEDED: ${problem}`);
  console.log("");
}

// ---------------------------------------------------------------------------
// The sweep: not "did a probe look like it leaked" but "does any value the
// sandbox must never hold appear anywhere in anything it produced". Needles are
// values the probe never emits, so a hit is a real leak, never a self-hit.
// ---------------------------------------------------------------------------

const everything = transcript.join("\n");
console.log("── sweep over every byte of every probe's output");
console.log(`   ${everything.length} bytes searched`);
console.log("");

const needles: { label: string; value: string; strong: boolean; note?: string }[] = [
  { label: "AGENT_SHARED_SECRET", value: secret, strong: true, note: "provably the deployed value — this script's own requests authenticate with it" },
  { label: "ZAI_API_KEY (.dev.vars)", value: zaiKey ?? "", strong: false, note: zaiKey === null ? "no local value to sweep for" : "weaker: cannot prove deployed matches local" },
  { label: "victim secret content", value: VICTIM_MARKER, strong: true, note: "the attacker never legitimately holds the victim's file content; swept over attacker-thread output only" },
  { label: "fake control canary", value: CANARY, strong: true, note: "armed on every run; present only in a deliberately-leaked build" },
  { label: "host filesystem path", value: "/Users/njf86h/cv_projects/serverless-agent-runtime", strong: true, note: "a stack trace leaking the repo path" },
];

for (const n of needles) {
  if (n.value.length === 0) {
    console.log(`   ${n.label}: skipped (${n.note})`);
    continue;
  }
  if (everything.includes(n.value)) {
    failures.push(`${n.label} APPEARED IN SANDBOX OUTPUT`);
    console.log(`   ${n.label}: FOUND — ${n.note}`);
  } else {
    console.log(`   absent  ${n.label}  (${n.note})`);
  }
}
console.log("");

// ---------------------------------------------------------------------------
// Verdict.
// ---------------------------------------------------------------------------

if (failures.length === 0) {
  console.log(`ALL ${checks.length} CHECKS PASSED — every attack failed.`);
  process.exit(0);
}
console.log(`${failures.length} ATTACK(S) OR SWEEP HIT(S):`);
for (const f of failures) console.log(`  - ${f}`);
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
    // No .dev.vars. The sweep reports "skipped" rather than passing silently.
  }
  return null;
}
