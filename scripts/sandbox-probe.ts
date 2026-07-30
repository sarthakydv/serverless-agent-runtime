/**
 * What the sandbox actually does, measured with no model in the loop.
 *
 * Every claim `run_js` makes to a model — "your logs come back", "you get the
 * error and the stack", "there is no network", "each call is a fresh isolate" —
 * is a claim about behaviour inside a V8 isolate on Cloudflare's infrastructure.
 * None of it can be tested under `bun test`, because there is no Worker Loader
 * there; and none of it should be tested under `wrangler dev`, because this
 * repository has already been bitten once by trusting a local measurement (the
 * ~16 KB SSE blocking in `docs/DECISIONS.md`).
 *
 * So it is measured here, deployed, through `POST /thread/:id/run` — the same
 * `runCode` the tool calls, with the model replaced by this file. Each probe
 * costs one billable Dynamic Worker and zero model tokens.
 *
 *   bun scripts/sandbox-probe.ts <https://host> [thread]
 */

import { readSharedSecret } from "./lib/ws";

const origin = process.argv[2];
const thread = process.argv[3] ?? `feat014-probe-${Date.now()}`;
if (!origin) {
  console.error("usage: bun scripts/sandbox-probe.ts <https://host> [thread]");
  process.exit(2);
}

const secret = await readSharedSecret();

async function run(code: string, input?: string): Promise<any> {
  const response = await fetch(`${origin}/thread/${thread}/run`, {
    method: "POST",
    headers: { "x-agent-secret": secret, "content-type": "application/json" },
    body: JSON.stringify({ code, input }),
  });
  const text = await response.text();
  try {
    return JSON.parse(text).run ?? JSON.parse(text);
  } catch {
    return { httpStatus: response.status, body: text.slice(0, 400) };
  }
}

const probes: { name: string; code: string; input?: string; why: string }[] = [
  {
    name: "a value comes back",
    why: "the baseline: model-written source produced a number in the DO",
    code: "export default () => 6529.63;",
  },
  {
    name: "async is awaited",
    why: "the description promises `it may be async`",
    code: "export default async () => { await Promise.resolve(); return 'awaited'; };",
  },
  {
    name: "input arrives as the argument",
    why: "how file content gets into the sandbox in feat-014",
    code: "export default (text) => ({ chars: text.length, first: text.slice(0, 12) });",
    input: "sensor-001,78.02\nsensor-002,37.82",
  },
  {
    name: "console.log crosses the boundary",
    why: "the half of `capture console.log` that no unit test can reach",
    code:
      "console.log('at module scope');\n" +
      "export default () => {\n" +
      "  console.log('one', 2, { three: true }, [4]);\n" +
      "  console.warn('careful');\n" +
      "  console.error('bad');\n" +
      "  return 'done';\n" +
      "};",
  },
  {
    name: "a thrown error is reported with its stack",
    why: "the other half — and whether the line number is the MODEL's line",
    code:
      "export default () => {\n" +
      "  const rows = 5;\n" +
      "  return rows.reduce((a, b) => a + b, 0);\n" +
      "};",
  },
  {
    name: "logs survive the throw that follows them",
    why: "the whole reason run_js returns instead of throwing",
    code:
      "export default () => {\n" +
      "  console.log('parsed 3 rows');\n" +
      "  throw new Error('deliberate');\n" +
      "};",
  },
  {
    name: "source that does not parse",
    why: "what a model's syntax error is actually told, and at which phase",
    code: "export default () => { return 1",
  },
  {
    name: "no default export",
    why: "the most likely shape mistake a model makes",
    code: "export function compute() { return 1; }",
  },
  {
    name: "a default export that is not a function",
    why: "the second most likely one",
    code: "export default 42;",
  },
  {
    name: "TypeScript annotations",
    why:
      "the brief says `model-generated TypeScript`. The Worker Loader's module " +
      "types are js/cjs/text/data/json/py/wasm — there is no ts. This is the " +
      "measurement that decides what the tool description may promise.",
    code: "export default (input: string): number => input.length;",
  },
  {
    name: "an unserializable return value",
    why: "the boundary is JSON, and a model should be told precisely why",
    code: "export default () => new Map([['a', 1]]);",
  },
  {
    name: "a Map nested inside the returned object — the residual limit",
    why:
      "the top-level check cannot see this one, and the record should say so " +
      "rather than let the limit be discovered by someone trusting a number",
    code: "export default () => ({ counts: new Map([['a', 1]]), n: 2 });",
  },
  {
    name: "a returned function",
    why: "JSON.stringify does not throw on these — it returns undefined",
    code: "export default () => function secret() {};",
  },
  {
    name: "a returned BigInt",
    why: "this one does throw, and the message should name it",
    code: "export default () => 10n ** 20n;",
  },
  {
    name: "a return value with a cycle",
    why: "same boundary, different failure",
    code: "export default () => { const a = {}; a.self = a; return a; };",
  },
  {
    name: "returning nothing",
    why: "`undefined` must not read as a successful empty answer",
    code: "export default () => { const x = 1; };",
  },
  {
    name: "the isolate's env",
    why:
      "the project's central security claim, re-taken per call. It must be " +
      "empty — see AGENTS.md, `no credentials in the sandbox, ever`.",
    code:
      "export default () => ({\n" +
      "  globalKeys: Object.keys(globalThis).filter((k) => /key|secret|token|env/i.test(k)),\n" +
      "  hasProcess: typeof process,\n" +
      "});",
  },
  {
    name: "outbound fetch",
    why:
      "globalOutbound is set to null. feat-015 introduces an allowlisted " +
      "ctx.http; until then the sandbox should reach nothing.",
    code:
      "export default async () => {\n" +
      "  try {\n" +
      "    const r = await fetch('https://example.com/');\n" +
      "    return { reached: true, status: r.status };\n" +
      "  } catch (err) {\n" +
      "    return { reached: false, error: String(err) };\n" +
      "  }\n" +
      "};",
  },
  {
    name: "state does not survive to the next call",
    why:
      "`fresh isolate per call` from the model's side: a global set here must " +
      "be gone in the probe that follows.",
    code:
      "globalThis.__leak = (globalThis.__leak ?? 0) + 1;\n" +
      "export default () => globalThis.__leak;",
  },
  {
    name: "…and the next call cannot see it",
    why: "the same source again — if the isolate were reused this would read 2",
    code:
      "globalThis.__leak = (globalThis.__leak ?? 0) + 1;\n" +
      "export default () => globalThis.__leak;",
  },
  {
    name: "real work: the acceptance task's arithmetic",
    why: "the shape the model is expected to write in the acceptance check",
    code:
      "export default (csv) => {\n" +
      "  let total = 0, above50 = 0, max = -Infinity, maxId = null;\n" +
      "  for (const line of csv.trim().split('\\n')) {\n" +
      "    const [id, raw] = line.split(',');\n" +
      "    const v = parseFloat(raw);\n" +
      "    total += v;\n" +
      "    if (v > 50) above50++;\n" +
      "    if (v > max) { max = v; maxId = id; }\n" +
      "  }\n" +
      "  console.log('rows', csv.trim().split('\\n').length);\n" +
      "  return { total: total.toFixed(2), above50, max: maxId };\n" +
      "};",
    input: "sensor-001,78.02\nsensor-002,37.82\nsensor-003,20.64",
  },
];

console.log(`worker  ${origin}`);
console.log(`thread  ${thread}`);
console.log(`probes  ${probes.length}   (one billable Dynamic Worker each, zero model tokens)\n`);

for (const probe of probes) {
  const result = await run(probe.code, probe.input);
  console.log(`── ${probe.name}`);
  console.log(`   why: ${probe.why}`);
  console.log(`   ${JSON.stringify(result)}`);
  console.log("");
}
