/**
 * feat-016's acceptance check: execution limits, measured on the deployed Worker.
 *
 *   bun scripts/limits-probe.ts <https://host> [thread]
 *
 * Exits non-zero if any check fails, so it can be believed without being read.
 *
 * ## Why every number here is taken deployed
 *
 * The same reason the rest of this repository takes them deployed, and this
 * feature is the sharpest case of it. `wrangler dev` has no Dynamic Worker CPU
 * accounting, no Durable Object eviction, and coalesced this system's SSE body
 * into 15 483 B blocks where the deployed Worker read 201 B. A timeout that
 * "works" locally is a statement about workerd on a laptop. Nothing in this file
 * is a claim about anything but this deployment on the day it ran.
 *
 * ## What it is trying to catch, which is itself
 *
 * A limit that always trips looks exactly like a limit that works, so every
 * bound here is measured from both sides: the runaway must die, and the ordinary
 * run beside it must not. The controls are checks, not decoration — if the CPU
 * limit fired on a 10 ms run, or `complete` were false on a small result, this
 * script fails.
 *
 * The hardest check is {@link LIVENESS}. A wall-clock deadline the Durable
 * Object enforces on its own `fetch` releases the *caller*; whether it stops the
 * *isolate* is a different claim, and from the caller the two are identical. So
 * the sandbox is made to write a counter to its own filesystem on every pass,
 * and the counter is read twice after the deadline has already fired. If it is
 * still climbing, the run was abandoned rather than terminated — which is worth
 * knowing whichever way it comes out, and is reported either way rather than
 * being allowed to pass quietly as a timeout.
 */

import { readSharedSecret } from "./lib/ws";
import {
  MAX_FS_CALL_BYTES,
  MAX_FS_RUN_BYTES,
  MAX_LOG_LINES,
  MAX_RESULT_CHARS,
  SANDBOX_CPU_MS,
  SANDBOX_WALL_MS,
} from "../src/exec-limits";

const origin = process.argv[2];
const thread = process.argv[3] ?? `feat016-limits-${Date.now()}`;
if (!origin) {
  console.error("usage: bun scripts/limits-probe.ts <https://host> [thread]");
  process.exit(2);
}

const secret = await readSharedSecret();
let failures = 0;

/** A check whose failure is the script's failure. */
function check(label: string, passed: boolean, saw: string): void {
  if (!passed) failures++;
  console.log(`   ${passed ? "PASS" : "FAIL"}  ${label}`);
  console.log(`         ${saw}`);
}

interface Run {
  /** Client wall clock, which is the only honest clock in this system. */
  ms: number;
  status: number | null;
  run: any;
}

async function run(code: string, input?: string, waitMs = 300_000): Promise<Run> {
  const t0 = Date.now();
  try {
    const response = await fetch(`${origin}/thread/${thread}/run`, {
      method: "POST",
      headers: { "x-agent-secret": secret, "content-type": "application/json" },
      body: JSON.stringify({ code, input }),
      signal: AbortSignal.timeout(waitMs),
    });
    const text = await response.text();
    try {
      return { ms: Date.now() - t0, status: response.status, run: JSON.parse(text).run };
    } catch {
      return { ms: Date.now() - t0, status: response.status, run: { unparsed: text.slice(0, 400) } };
    }
  } catch (err) {
    return { ms: Date.now() - t0, status: null, run: { clientGaveUp: String(err) } };
  }
}

/** The Durable Object's identity and its durable boot count. */
async function instance(): Promise<any> {
  const response = await fetch(`${origin}/thread/${thread}/history`, {
    headers: { "x-agent-secret": secret },
  });
  return ((await response.json()) as any).instance;
}

const RUNAWAY = "export default () => { while (true) {} };";

/**
 * A loop that yields on every pass and records that it is still alive.
 *
 * It burns almost no CPU, so the CPU limit is not what can stop it, and it
 * leaves a durable trace of every pass in the thread's own filesystem — which is
 * what makes "was it terminated or abandoned" answerable from outside.
 */
const LIVENESS =
  "export default async (input, ctx) => {\n" +
  "  let n = 0;\n" +
  "  for (;;) {\n" +
  "    n++;\n" +
  "    await ctx.fs.write('/heartbeat.txt', String(n));\n" +
  "  }\n" +
  "};";

const READ_HEARTBEAT =
  "export default async (input, ctx) => await ctx.fs.read('/heartbeat.txt');";

console.log(`worker   ${origin}`);
console.log(`thread   ${thread}`);
console.log(`limits   cpuMs=${SANDBOX_CPU_MS}  wallMs=${SANDBOX_WALL_MS}  ` +
  `resultChars=${MAX_RESULT_CHARS}  logLines=${MAX_LOG_LINES}`);
console.log(`         fsCallBytes=${MAX_FS_CALL_BYTES}  fsRunBytes=${MAX_FS_RUN_BYTES}`);
console.log("");

// ───────────────────────────────────────────────────────────────────────────
console.log("== CONTROL: the limits must not fire on ordinary work ==");

const fast = await run(
  "export default (input) => {\n" +
    "  console.log('parsing', input.length, 'characters');\n" +
    "  let total = 0;\n" +
    "  for (const line of input.trim().split('\\n')) total += parseFloat(line.split(',')[1]);\n" +
    "  return { total: total.toFixed(2), rows: input.trim().split('\\n').length };\n" +
    "};",
  "sensor-001,78.02\nsensor-002,37.82\nsensor-003,20.64",
);
console.log(`   ${fast.ms} ms  ${JSON.stringify(fast.run)}`);
check(
  "ordinary code still runs, and no limit fired",
  fast.run?.ok === true && fast.run?.limit === null && fast.run?.failedAt === null,
  `ok=${fast.run?.ok} limit=${JSON.stringify(fast.run?.limit)} failedAt=${JSON.stringify(fast.run?.failedAt)}`,
);
check(
  "it finished far inside the wall clock, not just inside it",
  fast.ms < SANDBOX_WALL_MS / 4,
  `${fast.ms} ms against a ${SANDBOX_WALL_MS} ms deadline`,
);
check(
  "output below the cap is reported COMPLETE, with nothing to explain",
  fast.run?.complete === true &&
    Array.isArray(fast.run?.truncated) &&
    fast.run.truncated.length === 0 &&
    fast.run?.resultPreview === undefined,
  `complete=${fast.run?.complete} truncated=${JSON.stringify(fast.run?.truncated)}`,
);
console.log("");

// ───────────────────────────────────────────────────────────────────────────
console.log("== the runaway: a tight infinite loop, the thing the feature is for ==");

const before = await instance();
console.log(`   DO before  ${JSON.stringify(before)}`);

const runaway = await run(RUNAWAY);
console.log(`   ${runaway.ms} ms  ${JSON.stringify(runaway.run)}`);
check(
  "it terminated rather than running until the client gave up",
  runaway.status === 200 && runaway.run?.clientGaveUp === undefined,
  `HTTP ${runaway.status} after ${runaway.ms} ms`,
);
check(
  "it is reported as a LIMIT, not as a failure to load",
  runaway.run?.failedAt === "limit" && runaway.run?.limit?.kind === "cpu",
  `failedAt=${JSON.stringify(runaway.run?.failedAt)} limit=${JSON.stringify(runaway.run?.limit)}`,
);
check(
  "the message tells the model what happened and what to do about it",
  typeof runaway.run?.error?.message === "string" &&
    runaway.run.error.message.includes("loop that never ends"),
  JSON.stringify(runaway.run?.error?.message),
);
check(
  `the declared ${SANDBOX_CPU_MS} ms ceiling bound it, not the platform's ~34.5 s default`,
  runaway.ms < 20_000,
  `${runaway.ms} ms; the same code measured 33 850 / 35 668 / 34 399 / 34 490 ms before this feature`,
);

const after = await instance();
console.log(`   DO after   ${JSON.stringify(after)}`);
check(
  "the Durable Object was not taken down: same instance, same boot count",
  after?.id === before?.id && after?.boots === before?.boots,
  `id ${before?.id} -> ${after?.id}, boots ${before?.boots} -> ${after?.boots}`,
);

const alive = await run("export default () => ({ still: 'here' });");
console.log(`   ${alive.ms} ms  ${JSON.stringify(alive.run?.result)}`);
check(
  "and it serves the very next request normally",
  alive.run?.ok === true && alive.ms < 5_000,
  `ok=${alive.run?.ok} in ${alive.ms} ms`,
);
console.log("");

// ───────────────────────────────────────────────────────────────────────────
console.log("== a loop that YIELDS: no CPU burned, so only the wall clock can stop it ==");

const yielding = await run(LIVENESS, undefined, 240_000);
console.log(`   ${yielding.ms} ms  ${JSON.stringify(yielding.run)}`);
check(
  "it came back at all — before this feature the same shape ran past 240 013 ms untouched",
  yielding.run?.clientGaveUp === undefined,
  `${yielding.ms} ms, HTTP ${yielding.status}`,
);
check(
  "it is reported as the wall-clock limit, and as the Durable Object's own",
  yielding.run?.failedAt === "limit" &&
    yielding.run?.limit?.kind === "wall-clock" &&
    yielding.run?.limit?.enforcedBy === "durable-object",
  `failedAt=${JSON.stringify(yielding.run?.failedAt)} limit=${JSON.stringify(yielding.run?.limit)}`,
);

// The question the caller cannot answer for itself.
const first = await run(READ_HEARTBEAT);
console.log(`   heartbeat immediately after the deadline: ${JSON.stringify(first.run?.result)}`);
await new Promise((resolve) => setTimeout(resolve, 20_000));
const second = await run(READ_HEARTBEAT);
console.log(`   heartbeat 20 s later:                     ${JSON.stringify(second.run?.result)}`);
const stillClimbing = Number(second.run?.result) > Number(first.run?.result);
check(
  "TERMINATED, not abandoned: the isolate stopped writing when the deadline fired",
  !stillClimbing,
  stillClimbing
    ? `still climbing — ${first.run?.result} -> ${second.run?.result} in 20 s AFTER the run returned. ` +
      "The deadline released the caller and the isolate kept running."
    : `frozen at ${second.run?.result} across 20 s (was ${first.run?.result})`,
);
console.log("");

// ───────────────────────────────────────────────────────────────────────────
console.log("== a killed run's output: ctx.log is durable, console.log is not ==");

const logged = await run(
  "export default async (input, ctx) => {\n" +
    "  console.log('printed with console.log, before the loop');\n" +
    "  await ctx.log.info('written with ctx.log, before the loop');\n" +
    "  while (true) {}\n" +
    "};",
);
console.log(`   ${logged.ms} ms  logs=${JSON.stringify(logged.run?.logs)}`);
console.log(`             hostLog=${JSON.stringify(logged.run?.hostLog)}`);
check(
  "the ctx.log line survived the kill, because it was a committed row before the loop began",
  Array.isArray(logged.run?.hostLog) &&
    logged.run.hostLog.some((row: any) => String(row.text).includes("written with ctx.log")),
  JSON.stringify(logged.run?.hostLog),
);
check(
  "the console.log line did not, because it lived in an isolate that never returned",
  Array.isArray(logged.run?.logs) && logged.run.logs.length === 0,
  JSON.stringify(logged.run?.logs),
);
console.log("");

// ───────────────────────────────────────────────────────────────────────────
console.log("== the output cap: over it says so, under it does not ==");

const big = await run(
  "export default () => Array.from({ length: 40000 }, (_, i) => ({ i, pad: 'xxxxxxxxxx' }));",
);
console.log(
  `   ${big.ms} ms  ok=${big.run?.ok} complete=${big.run?.complete} ` +
    `truncated=${JSON.stringify(big.run?.truncated)} ` +
    `resultPreview=${String(big.run?.resultPreview).length} chars`,
);
check(
  "an over-sized result is INCOMPLETE and says which cap it hit",
  big.run?.complete === false &&
    Array.isArray(big.run?.truncated) &&
    big.run.truncated.some((cut: any) => cut.what === "result"),
  JSON.stringify(big.run?.truncated),
);
check(
  "the value itself is absent — a prefix is offered instead of a broken object",
  big.run?.result === undefined && typeof big.run?.resultPreview === "string",
  `result=${big.run?.result === undefined ? "absent" : "PRESENT"} preview=${String(big.run?.resultPreview).length} chars`,
);

const noisy = await run(
  "export default () => {\n" +
    "  for (let i = 0; i < 5000; i++) console.log('line ' + i);\n" +
    "  return 'done';\n" +
    "};",
);
console.log(
  `   ${noisy.ms} ms  logs=${noisy.run?.logs?.length} complete=${noisy.run?.complete} ` +
    `truncated=${JSON.stringify(noisy.run?.truncated)}`,
);
check(
  `5 000 console lines came back as ${MAX_LOG_LINES}, and the drop is counted rather than silent`,
  noisy.run?.logs?.length === MAX_LOG_LINES &&
    noisy.run?.complete === false &&
    noisy.run.truncated.some((cut: any) => cut.what === "log-lines" && cut.had === 5000),
  `logs=${noisy.run?.logs?.length} truncated=${JSON.stringify(noisy.run?.truncated)}`,
);
check(
  "and the run itself still succeeded — too much output is not an error",
  noisy.run?.ok === true && noisy.run?.result === "done",
  `ok=${noisy.run?.ok} result=${JSON.stringify(noisy.run?.result)}`,
);
console.log("");

// ───────────────────────────────────────────────────────────────────────────
console.log("== the ctx.fs byte budget: per call, and per execution ==");

const fsControl = await run(
  "export default async (input, ctx) => {\n" +
    "  await ctx.fs.write('/notes.txt', 'a small file');\n" +
    "  const back = await ctx.fs.read('/notes.txt');\n" +
    "  const spilled = await ctx.fs.write('/big.bin', 'y'.repeat(1048577));\n" +
    "  return { back, spilledSize: spilled.size };\n" +
    "};",
);
console.log(`   ${fsControl.ms} ms  ${JSON.stringify(fsControl.run?.result)}`);
check(
  "CONTROL: ordinary ctx.fs work is untouched, and a write large enough to reach R2 still succeeds",
  fsControl.run?.ok === true &&
    fsControl.run?.result?.back === "a small file" &&
    fsControl.run?.result?.spilledSize === 1_048_577,
  JSON.stringify(fsControl.run?.result ?? fsControl.run?.error?.message),
);

const oneBigWrite = await run(
  `export default async (input, ctx) => {\n` +
    `  try {\n` +
    `    await ctx.fs.write('/huge.bin', 'z'.repeat(${MAX_FS_CALL_BYTES} + 1));\n` +
    `    return { wrote: true };\n` +
    `  } catch (err) {\n` +
    `    return { wrote: false, message: String(err.message ?? err) };\n` +
    `  }\n` +
    `};`,
);
console.log(`   ${oneBigWrite.ms} ms  ${JSON.stringify(oneBigWrite.run?.result)}`);
check(
  `a single write over the ${MAX_FS_CALL_BYTES}-byte per-call cap is refused, with a message that says what to do`,
  oneBigWrite.run?.result?.wrote === false &&
    String(oneBigWrite.run?.result?.message).includes("Split it"),
  JSON.stringify(oneBigWrite.run?.result?.message),
);

// The hole, and the bypass, in one probe. Every pass asks the loopback binding
// for a BRAND NEW capability object before writing — which is exactly how a
// budget owned by the capability rather than by the Durable Object would be
// reset to zero on every iteration.
const loop = await run(
  "export default async () => {\n" +
    "  const { env } = await import('cloudflare:workers');\n" +
    "  const chunk = 'w'.repeat(2 * 1024 * 1024);\n" +
    "  let writes = 0;\n" +
    "  let refusal = null;\n" +
    "  for (let i = 0; i < 200; i++) {\n" +
    "    try {\n" +
    "      const fresh = await env.host.capabilities();\n" +
    "      await fresh.fs.write('/budget-' + i + '.bin', chunk);\n" +
    "      writes++;\n" +
    "    } catch (err) { refusal = String(err.message ?? err); break; }\n" +
    "  }\n" +
    "  return { writes, bytes: writes * 2 * 1024 * 1024, refusal };\n" +
    "};",
);
console.log(`   ${loop.ms} ms  ${JSON.stringify(loop.run?.result)}`);
check(
  "a writing loop is stopped by the run budget rather than running until the wall clock",
  loop.run?.result?.refusal !== null &&
    loop.run?.result?.writes > 0 &&
    loop.run?.result?.writes < 200,
  `${loop.run?.result?.writes} writes, then: ${JSON.stringify(loop.run?.result?.refusal)}`,
);
check(
  `ATTACK: a fresh capability object every pass did NOT refresh the allowance — total held at ${MAX_FS_RUN_BYTES} bytes`,
  typeof loop.run?.result?.bytes === "number" &&
    loop.run.result.bytes <= MAX_FS_RUN_BYTES,
  `${loop.run?.result?.bytes} bytes written against a ${MAX_FS_RUN_BYTES}-byte budget, ` +
    "each pass having called env.host.capabilities() again",
);

const afterBudget = await run(
  "export default async (input, ctx) => await ctx.fs.write('/fresh.txt', 'a new run');",
);
console.log(`   ${afterBudget.ms} ms  ${JSON.stringify(afterBudget.run?.result)}`);
check(
  "CONTROL: the NEXT execution gets its own budget — the cap is per run, not per thread",
  afterBudget.run?.ok === true && afterBudget.run?.result?.size === 9,
  JSON.stringify(afterBudget.run?.result ?? afterBudget.run?.error?.message),
);
console.log("");

const closing = await instance();
console.log(`DO at the end  ${JSON.stringify(closing)}`);
console.log(
  `boots ${before?.boots} at the start, ${closing?.boots} at the end — ` +
    "the Durable Object was never reconstructed.",
);
console.log("");
console.log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
