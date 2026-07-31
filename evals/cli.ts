/**
 * `bun run evals` — feat-017's acceptance check.
 *
 *   bun run evals [--worker https://host] [--model glm-4.7] [--k 3]
 *                 [--arm tools|code] [--task <id>] [--detail] [--concurrency <n>]
 *
 * Runs every task in `evals/tasks/` `k` times against the **deployed** Worker
 * and prints a table of pass/fail, tokens, wall-clock and cost per task. The
 * full record — every run, every assertion, the thread it used and the model
 * that served it — is written to `evals/results/<stamp>-<model>-<arm>.json`,
 * which is what `bun evals/compare.ts` aggregates into feat-019's table.
 *
 * ## Exit status
 *
 * Non-zero when the *measurement* is invalid, not when a task fails. A suite
 * where every task passes measures nothing, so a failing task is an expected
 * outcome and exits 0. These are not:
 *
 * - a negative control that passed — the checker cannot say no;
 * - a run served by a model other than the one requested — the table's model
 *   column is then a label on something that never ran;
 * - a harness failure — seeding, the socket, or reading state back.
 */

import { type Arm, ARMS, DEFAULT_ARM, isArm } from "../src/arm";
import { readSharedSecret } from "../scripts/lib/ws";
import { formatTable, formatTaskDetail } from "./report";
import { pooled, runOnce } from "./run";
import { loadTasks, TaskError } from "./load";
import {
  DEFAULT_K,
  MODEL_CONCURRENCY,
  type RunRecord,
  type SuiteResult,
  type TaskResult,
} from "./types";

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
const has = (name: string): boolean => argv.includes(`--${name}`);

const DEFAULT_WORKER = "https://serverless-agent-runtime.saarthak-yadav.workers.dev";

const worker = (flag("worker") ?? process.env.EVAL_WORKER ?? DEFAULT_WORKER).replace(/\/+$/, "");
const model = flag("model") ?? "glm-4.7";
const k = Number(flag("k") ?? DEFAULT_K);
const only = flag("task");
const detail = has("detail");

// feat-019. Refused rather than defaulted when it is present and unrecognised:
// `--arm tool` quietly measuring arm A and writing it into a file the
// comparison reads as arm B is the one error this whole feature cannot survive.
const armFlag = flag("arm");
if (armFlag !== undefined && !isArm(armFlag)) {
  console.error(`--arm must be one of ${ARMS.join(", ")}, got ${JSON.stringify(armFlag)}`);
  process.exit(2);
}
const arm: Arm = armFlag ?? DEFAULT_ARM;

if (!Number.isInteger(k) || k < 1) {
  console.error(`--k must be a positive integer, got ${JSON.stringify(flag("k"))}`);
  process.exit(2);
}
if (worker.startsWith("http://localhost") || worker.startsWith("http://127.")) {
  // Not a style preference. This repository measured the same SSE stream at
  // 15 483 B under `wrangler dev` and 201 B deployed; an eval run against local
  // dev is not evidence about the deployed system, and an eval run is nothing
  // but evidence.
  console.error(
    `refusing to run against ${worker}: eval results must come from the deployed Worker.\n` +
      `Local \`wrangler dev\` does not behave like it — see docs/DECISIONS.md.`,
  );
  process.exit(2);
}

const secret = await readSharedSecret();

let tasks: Awaited<ReturnType<typeof loadTasks>>;
try {
  tasks = await loadTasks(`${import.meta.dir}/tasks`);
} catch (err) {
  console.error(err instanceof TaskError ? err.message : String(err));
  process.exit(2);
}
if (only) {
  tasks = tasks.filter((task) => task.id === only);
  if (tasks.length === 0) {
    console.error(`no task with id ${JSON.stringify(only)}`);
    process.exit(2);
  }
}

// The deployment version, so the results name the code that produced them.
// Read before anything is spent: an unreachable Worker should cost nothing.
let version: string | null = null;
try {
  const health = (await (await fetch(`${worker}/health`)).json()) as { version?: string | null };
  version = health.version ?? null;
} catch (err) {
  console.error(`could not reach ${worker}/health: ${err instanceof Error ? err.message : err}`);
  process.exit(2);
}

const concurrency = Number(flag("concurrency") ?? MODEL_CONCURRENCY[model] ?? 1);
const startedAt = new Date().toISOString();
const stamp = startedAt.replace(/[-:.TZ]/g, "").slice(0, 14);

console.log(`worker       ${worker}`);
console.log(`version      ${version ?? "unreported"}`);
console.log(`model        ${model}  (concurrency ${concurrency})`);
console.log(`arm          ${arm}`);
console.log(`tasks        ${tasks.length}, k = ${k}, ${tasks.length * k} runs`);
console.log(`started      ${startedAt}\n`);

// One job per (task, run). Flattened rather than nested so the pool is never
// idle waiting for one task's slowest repetition.
const jobs: { taskId: string; job: () => Promise<RunRecord> }[] = [];
for (const task of tasks) {
  for (let run = 1; run <= k; run++) {
    jobs.push({
      taskId: task.id,
      job: async () => {
        const record = await runOnce(task, run, {
          origin: worker,
          secret,
          model,
          arm,
          stamp,
          log: (line) => console.log(line),
        });
        const badge =
          record.outcome !== "checked"
            ? record.outcome.toUpperCase()
            : record.passed
              ? "pass"
              : "fail";
        console.log(
          `  ${arm}/${task.id} run ${run}/${k}  ${badge.padEnd(14)} ` +
            `${String(record.wallMs).padStart(6)}ms  ` +
            `${String(record.usage?.totalTokens ?? 0).padStart(7)} tok` +
            (record.served && !record.served.pinned
              ? `  !! served ${record.served.served.join(",")}`
              : ""),
        );
        return record;
      },
    });
  }
}

const records = await pooled(
  jobs.map((entry) => entry.job),
  concurrency,
);

// ── fold runs into tasks ────────────────────────────────────────────────────
const results: TaskResult[] = tasks.map((task) => {
  const runs = records.filter((record) => record.taskId === task.id);
  const passes = runs.filter((record) => record.passed).length;
  return {
    taskId: task.id,
    title: task.title,
    expect: task.expect ?? "pass",
    runs,
    passes,
    k: runs.length,
    // A negative control holds when *no* run passed. One passing run out of
    // three is enough to say the checker can be fooled.
    controlHeld: (task.expect ?? "pass") === "fail" ? passes === 0 : true,
  };
});

const completed = records.filter((record) => record.outcome === "checked");
const suite: SuiteResult = {
  startedAt,
  worker,
  version,
  model,
  arm,
  k,
  n: tasks.length,
  tasks: results,
  controlsHeld: results.every((task) => task.controlHeld),
  // Vacuously true if nothing completed; the harness-failure exit below catches
  // that case, so this cannot report a green model column for an empty run.
  modelPinned: completed.every((record) => record.served?.pinned === true),
};

console.log("");
console.log(formatTable(suite));

if (detail) {
  console.log("");
  for (const task of results) console.log(`${formatTaskDetail(task)}\n`);
}

// ── the record feat-019 aggregates ──────────────────────────────────────────
const resultsPath = `${import.meta.dir}/results/${stamp}-${model}-${arm}.json`;
await Bun.write(resultsPath, JSON.stringify(suite, null, 2) + "\n");
console.log(`\nwritten      ${resultsPath}`);

const harnessFailures = records.filter((record) => record.outcome === "harness-failed");
const invalid =
  !suite.controlsHeld || !suite.modelPinned || harnessFailures.length > 0 || completed.length === 0;

if (invalid) {
  console.log("");
  if (!suite.controlsHeld) console.log("INVALID: a negative control passed its checker.");
  if (!suite.modelPinned) console.log("INVALID: a run was served by a model it did not ask for.");
  if (harnessFailures.length > 0) {
    console.log(`INVALID: ${harnessFailures.length} run(s) failed inside the harness.`);
  }
  if (completed.length === 0) console.log("INVALID: no run reached its checker.");
}
process.exit(invalid ? 1 : 0);
