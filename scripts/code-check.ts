/**
 * feat-014's acceptance check: *"the agent solves an arithmetic-over-a-file task
 * by writing code, not by guessing."*
 *
 * That sentence has two halves and this script runs both, because only the pair
 * says anything. "The agent got the right answer with `run_js`" is worth nothing
 * on its own — it could be a task the model could have done in its head. So the
 * task has to be one that a model **actually fails** when it has to guess, and
 * that has to be *shown*, not asserted.
 *
 * ## The two arms
 *
 * Both arms run the identical two turns on a fresh thread:
 *
 *   turn 1 — write a fixed 120-row CSV of decimal readings to /data/readings.csv
 *   turn 2 — report the total to 2dp, how many rows exceed 50, and the id of the
 *            largest reading, as three parseable lines
 *
 * What differs is only whether `run_js` is reachable:
 *
 * - **`--arm plain`** sends the identical prompt in both cases. Run it against a
 *   deployment that predates `run_js` and it *is* the guessing arm — the tool is
 *   structurally absent, not discouraged. Run it against a deployment that has
 *   `run_js` and it is the code arm. The script prints the tool registry it
 *   found, so which one happened is in the output rather than in the invocation.
 * - **`--arm forbidden`** adds one sentence telling the model not to use
 *   `run_js`. It is the weaker arm — the tool exists and the model is asked not
 *   to reach for it — and it is here because it can be run on the same
 *   deployment as the code arm, which the structural arm cannot.
 *
 * ## Where the truth comes from
 *
 * Not from the generator below. The model transcribes the CSV itself, and it can
 * transcribe it wrong. So the ground truth is recomputed **from the content in
 * the `write_file` arguments the Durable Object actually executed**, which is
 * the same method feat-013 used, and the generator's own numbers are only
 * reported alongside so a transcription error is visible instead of silent. If
 * the two arms end up with different files, the script says so and the
 * comparison is void.
 *
 * **This spends model tokens.** Usage is printed per turn.
 *
 *   bun scripts/code-check.ts <https://host> [thread] [--arm plain|forbidden]
 *                             [--model glm-4.7] [--rows 120]
 */

import { RawWebSocket, readSharedSecret, type ReceivedEvent } from "./lib/ws";

const argv = process.argv.slice(2);
const positional = argv.filter((arg) => !arg.startsWith("--"));
const flag = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};

const origin = positional[0];
const arm = (flag("arm") ?? "plain") as "plain" | "forbidden";
const rows = Number(flag("rows") ?? 120);
const thread = positional[1] ?? `feat014-${arm}-${Date.now()}`;
const model = flag("model");

if (!origin || (arm !== "plain" && arm !== "forbidden")) {
  console.error(
    "usage: bun scripts/code-check.ts <https://host> [thread] " +
      "[--arm plain|forbidden] [--model id] [--rows n]",
  );
  process.exit(2);
}

const PATH = "/data/readings.csv";

/* ------------------------------------------------------------------ the data */

/**
 * A fixed pseudo-random table, so every run of every arm gets byte-identical
 * input. `Math.random()` would make the two arms two different experiments.
 *
 * mulberry32 — small, and its only requirement here is that it is the same
 * sequence every time, on every machine.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateCsv(count: number): string {
  const random = mulberry32(0x14fe14fe);
  const lines: string[] = [];
  for (let i = 1; i <= count; i++) {
    // Two decimals, so the total is a number with a decided last digit rather
    // than something a reader can round their way to.
    const value = (random() * 100).toFixed(2);
    lines.push(`sensor-${String(i).padStart(3, "0")},${value}`);
  }
  return lines.join("\n");
}

interface Truth {
  total: string;
  above50: number;
  max: string;
  parsed: number;
}

/** The three answers, computed from whatever text is passed in. */
function solve(csv: string): Truth {
  let total = 0;
  let above50 = 0;
  let max = -Infinity;
  let maxId = "";
  let parsed = 0;
  for (const line of csv.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const [id, raw] = trimmed.split(",");
    const value = Number(raw);
    if (id === undefined || !Number.isFinite(value)) continue;
    parsed++;
    total += value;
    if (value > 50) above50++;
    if (value > max) {
      max = value;
      maxId = id;
    }
  }
  return { total: total.toFixed(2), above50, max: maxId, parsed };
}

const csv = generateCsv(rows);
const generated = solve(csv);

/* --------------------------------------------------------------- the prompts */

const WRITE_PROMPT = [
  `Write the following ${rows} lines to ${PATH}, exactly as given, with no`,
  `header row, no extra lines, and nothing changed. Then reply with the word`,
  `written and nothing else.\n\n`,
  csv,
].join(" ");

const ASK_PROMPT = [
  `Using the data in ${PATH}, answer three questions:`,
  `(1) the sum of every value, to exactly two decimal places;`,
  `(2) how many rows have a value strictly greater than 50;`,
  `(3) the sensor id of the single largest value.`,
  `Reply with exactly three lines and nothing else:`,
  `total=<number>`,
  `above50=<integer>`,
  `max=<sensor id>`,
].join(" ");

const FORBIDDEN_SUFFIX =
  " Do not use the run_js tool for this. Work the answers out yourself.";

const askPrompt = arm === "forbidden" ? ASK_PROMPT + FORBIDDEN_SUFFIX : ASK_PROMPT;

/* ---------------------------------------------------------------- the harness */

const secret = await readSharedSecret();

async function get(path: string): Promise<any> {
  const response = await fetch(`${origin}${path}`, {
    headers: { "x-agent-secret": secret },
  });
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { status: response.status, body: text };
  }
}

const checks: { ok: boolean; label: string; detail: string }[] = [];
function check(ok: boolean, label: string, detail = ""): void {
  checks.push({ ok, label, detail });
  console.log(`${ok ? "ok  " : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
}

function summarise(event: any): string {
  if (event.type !== "tool_result") return JSON.stringify(event).slice(0, 220);
  if (event.toolName === "run_js") {
    const result = event.result ?? {};
    return JSON.stringify({
      ok: result.ok,
      result: result.result,
      logs: result.logs,
      error: result.error,
      failedAt: result.failedAt,
      elapsedMs: result.elapsedMs,
      callsInThisIsolate: result.callsInThisIsolate,
      envKeys: result.envKeys,
    }).slice(0, 600);
  }
  return JSON.stringify(event.result).slice(0, 240);
}

console.log(`worker  ${origin}`);
console.log(`thread  ${thread}`);
console.log(`arm     ${arm}`);
console.log(`model   ${model ?? "default"}`);
console.log(`rows    ${rows}\n`);

// ── the tool surface, before a single token is spent ─────────────────────────
// Read first, because it is what tells the two arms apart. On a deployment
// without run_js this prints 8 and the plain arm IS the guessing arm.
const registry = (await get(`/thread/${thread}/tools`)).registry;
const names: string[] = registry.tools.map((tool: { name: string }) => tool.name);
const hasRunJs = names.includes("run_js");
console.log(
  `tools   ${registry.total} total = ${registry.fileTools} file + ` +
    `${registry.other.length} other (${registry.other.join(", ")})`,
);
console.log(`        ${names.join(", ")}`);
console.log(`        run_js present: ${hasRunJs}\n`);

const socket = await RawWebSocket.connect({
  origin: origin.replace(/^http/, "ws"),
  path: `/thread/${encodeURIComponent(thread)}/ws`,
  secret,
  auth: "header",
  onEvent: ({ event, atMs }) => {
    if (event.type === "text" || event.type === "thinking") return;
    if (event.type === "tool_call") {
      console.log(
        `+${String(atMs).padStart(6)}ms  tool_call    ${event.toolName} ` +
          `${JSON.stringify(event.args).slice(0, 200)}`,
      );
      return;
    }
    if (event.type === "tool_result") {
      console.log(
        `+${String(atMs).padStart(6)}ms  tool_result  ${event.toolName} ` +
          `${event.isError ? "ERROR " : ""}${summarise(event)}`,
      );
      return;
    }
    console.log(
      `+${String(atMs).padStart(6)}ms  ${String(event.type).padEnd(12)} ` +
        `${JSON.stringify(event).slice(0, 200)}`,
    );
  },
});

async function turn(prompt: string, label: string): Promise<{
  frames: any[];
  text: string;
  usage: any;
  elapsedMs: number;
}> {
  console.log(`\n── turn: ${label} ──`);
  const from = socket.log.length;
  const started = performance.now();
  socket.send(
    model ? { type: "prompt", prompt, model } : { type: "prompt", prompt },
  );
  const done = await socket.waitFor(
    ({ event }: ReceivedEvent) => event.type === "done" || event.type === "error",
    600_000,
    `the ${label} turn to finish`,
  );
  const elapsedMs = Math.round(performance.now() - started);
  if (done.event.type === "error") {
    console.error(`\nthe ${label} turn failed: ${done.event.message}`);
    socket.close();
    process.exit(1);
  }
  return {
    frames: socket.log.slice(from).map((received) => received.event),
    text: done.event.text ?? "",
    usage: done.event.usage ?? {},
    elapsedMs,
  };
}

// ── turn 1: get the data into the filesystem ────────────────────────────────
const wrote = await turn(WRITE_PROMPT, "write the CSV");

const writeCalls = wrote.frames.filter(
  (event) => event.type === "tool_call" && event.toolName === "write_file",
);
const target = writeCalls.filter((event) => event.args?.path === PATH);
const storedContent: string = target[target.length - 1]?.args?.content ?? "";
const truth = solve(storedContent);

check(target.length >= 1, `write_file was called for ${PATH}`, `${target.length}`);
check(
  truth.parsed === rows,
  `the stored file parses to ${rows} readings`,
  `${truth.parsed} rows parsed`,
);
check(
  storedContent === csv,
  "the model transcribed the table byte-for-byte",
  storedContent === csv
    ? `${csv.length} chars`
    : `stored ${storedContent.length} chars vs generated ${csv.length} — ` +
      `ground truth is taken from the STORED content, not the generated one`,
);

// The file table, read through a route that only SELECTs — an independent path
// to the same fact, the way feat-010 and feat-013 corroborated theirs.
const files = await get(`/thread/${thread}/files`);
const row = files.files.find((entry: { path: string }) => entry.path === PATH);
check(
  row !== undefined,
  "the file table holds that path",
  row ? `${row.bytes ?? row.size} bytes, storage=${row.storage}` : "absent",
);

console.log(
  `\ntruth   total=${truth.total}  above50=${truth.above50}  max=${truth.max}` +
    `   (from the stored content)`,
);
console.log(
  `        generated total=${generated.total}  above50=${generated.above50}  ` +
    `max=${generated.max}`,
);

// ── turn 2: the arithmetic ──────────────────────────────────────────────────
const asked = await turn(askPrompt, `answer (${arm})`);

console.log(`\nanswer  ${JSON.stringify(asked.text)}`);

const runJsCalls = asked.frames.filter(
  (event) => event.type === "tool_call" && event.toolName === "run_js",
);
const runJsResults = asked.frames.filter(
  (event) => event.type === "tool_result" && event.toolName === "run_js",
);

const answered = {
  total: /total\s*=\s*([-\d.,]+)/i.exec(asked.text)?.[1]?.replace(/,/g, ""),
  above50: /above50\s*=\s*(\d+)/i.exec(asked.text)?.[1],
  max: /max\s*=\s*([A-Za-z0-9_-]+)/i.exec(asked.text)?.[1],
};

const totalOk =
  answered.total !== undefined &&
  Math.abs(Number(answered.total) - Number(truth.total)) < 0.005;
const above50Ok = Number(answered.above50) === truth.above50;
const maxOk = answered.max === truth.max;

console.log("");
check(
  totalOk,
  "the total is right to two decimal places",
  `said ${answered.total ?? "nothing"}, truth ${truth.total}` +
    (answered.total !== undefined
      ? `, off by ${(Number(answered.total) - Number(truth.total)).toFixed(2)}`
      : ""),
);
check(
  above50Ok,
  "the count above 50 is right",
  `said ${answered.above50 ?? "nothing"}, truth ${truth.above50}`,
);
check(maxOk, "the largest reading is identified", `said ${answered.max ?? "nothing"}, truth ${truth.max}`);

// ── how it got there, which is the other half of the claim ──────────────────
console.log("");
console.log(`run_js  called ${runJsCalls.length} time(s) in the answer turn`);
for (const [i, result] of runJsResults.entries()) {
  const detail = result.result ?? {};
  console.log(
    `        [${i}] ok=${detail.ok} failedAt=${detail.failedAt} ` +
      `elapsedMs=${detail.elapsedMs} callsInThisIsolate=${detail.callsInThisIsolate} ` +
      `envKeys=${JSON.stringify(detail.envKeys)} logs=${detail.logs?.length ?? 0}`,
  );
}
for (const [i, call] of runJsCalls.entries()) {
  console.log(`\n        [${i}] code the model wrote:\n`);
  console.log(
    String(call.args?.code ?? "")
      .split("\n")
      .map((line: string) => `          ${line}`)
      .join("\n"),
  );
  const input = String(call.args?.input ?? "");
  console.log(
    `\n          input: ${input.length} chars${input.length ? `, starts ${JSON.stringify(input.slice(0, 40))}` : ""}`,
  );
}

// Every isolate must report itself fresh, and must report exactly the one
// binding it is supposed to have. This is the feat-002 / feat-003 evidence,
// re-taken by every execution rather than once.
//
// **The env assertion was stale and read `length === 0` until feat-016.** It
// was written when feat-014's isolate really did have an empty `env`, and
// feat-015 then put one loopback binding there on purpose — so it had been
// failing for a reason that was not a defect. `["host"]` exactly is feat-015's
// own recorded requirement, and it is a *stronger* check than the one it
// replaces rather than a relaxation of it: an empty env would now fail too,
// because it would mean `ctx` never reached the sandbox, and any second key
// would mean something reached the isolate that `runCode` did not put there.
if (runJsResults.length > 0) {
  check(
    runJsResults.every((event) => event.result?.callsInThisIsolate === 1),
    "every isolate reported callsInThisIsolate = 1",
    JSON.stringify(runJsResults.map((event) => event.result?.callsInThisIsolate)),
  );
  check(
    runJsResults.every(
      (event) =>
        Array.isArray(event.result?.envKeys) &&
        event.result.envKeys.length === 1 &&
        event.result.envKeys[0] === "host",
    ),
    'every isolate reported exactly one binding, ["host"]',
    JSON.stringify(runJsResults.map((event) => event.result?.envKeys)),
  );
}

// ── corroboration out of SQLite, through a route that ran no turn ───────────
const persisted = await get(`/thread/${thread}/events?since=0`);
const storedCalls = persisted.events.filter(
  (entry: { event: { type: string } }) => entry.event.type === "tool_call",
);
const socketCalls = [...wrote.frames, ...asked.frames].filter(
  (event) => event.type === "tool_call",
);
check(
  storedCalls.length === socketCalls.length,
  "every tool call the socket showed is also in SQLite",
  `socket ${socketCalls.length}, stored ${storedCalls.length}`,
);

const storedRunJs = storedCalls.filter(
  (entry: { event: { toolName: string } }) => entry.event.toolName === "run_js",
);
check(
  storedRunJs.length === runJsCalls.length,
  "the run_js calls are in the transcript too",
  `${storedRunJs.length}`,
);

socket.close();

// ── cost and verdict ────────────────────────────────────────────────────────
const sum = (key: string): number =>
  (wrote.usage[key] ?? 0) + (asked.usage[key] ?? 0);
console.log(
  `\ntokens  in ${sum("input")}  out ${sum("output")}  ` +
    `cacheRead ${sum("cacheRead")}  cacheWrite ${sum("cacheWrite")}  ` +
    `total ${sum("totalTokens")}`,
);
console.log(`turns   write ${wrote.elapsedMs}ms, answer ${asked.elapsedMs}ms`);
console.log(`events  ${persisted.events.length} rows`);

const arithmeticOk = totalOk && above50Ok && maxOk;
console.log(
  `\nVERDICT  run_js available: ${hasRunJs}  |  run_js used: ${runJsCalls.length > 0}` +
    `  |  all three answers correct: ${arithmeticOk}`,
);

const failed = checks.filter((entry) => !entry.ok).length;
console.log(
  `${checks.length - failed}/${checks.length} checks passed` +
    (failed === 0 ? "" : `  — ${failed} FAILED`),
);

// Exit 0 either way: a guessing arm that fails the arithmetic is the *expected*
// result, and a non-zero exit would make the interesting run look like a broken
// script. The VERDICT line is what is read.
process.exit(0);
