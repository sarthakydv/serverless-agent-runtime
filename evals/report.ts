/**
 * The results table (feat-017).
 *
 * ## Why there is no dollar column
 *
 * z.ai's coding plan is subscription-priced and publishes no per-token rates.
 * `src/model.ts` carries `cost: 0` for exactly that reason, and a dollar figure
 * derived from a zero rate reads as a measured zero rather than as an absent
 * measurement. **The cost column is tokens**, taken from the provider's own
 * `usage`. A `$` column appears here only if z.ai publishes a rate for this
 * plan — never as a computed estimate.
 *
 * ## Why every table states k and n
 *
 * A pass rate over one run per task is a Bernoulli trial, and feat-019's claim
 * is a difference of a task or two between arms. `9/15 tasks` and `9/15 tasks
 * over k=3` are different statements and the table says which one it is
 * making.
 */

import type { SuiteResult, TaskResult } from "./types";

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + " ".repeat(width - value.length);
}
function padLeft(value: string, width: number): string {
  return value.length >= width ? value : " ".repeat(width - value.length) + value;
}

/** Median rather than mean: one 300 s timeout would drag a mean anywhere. */
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function verdictOf(task: TaskResult): string {
  if (task.expect === "fail") {
    // The negative control. `xfail` is the required outcome: the checker said
    // no. `XPASS` means it could not, and nothing else in the table is
    // trustworthy.
    return task.controlHeld ? "xfail" : "XPASS";
  }
  if (task.runs.some((run) => run.outcome === "harness-failed")) return "HARNESS";
  if (task.passes === task.k) return "pass";
  if (task.passes === 0) return "fail";
  return "flaky";
}

export function formatTable(suite: SuiteResult): string {
  const lines: string[] = [];

  const idWidth = Math.max(...suite.tasks.map((t) => t.taskId.length), "task".length);
  const titleWidth = Math.min(
    38,
    Math.max(...suite.tasks.map((t) => t.title.length), "title".length),
  );

  lines.push(
    `${pad("task", idWidth)}  ${pad("title", titleWidth)}  ${padLeft("pass", 5)}  ` +
      `${padLeft("rate", 6)}  ${padLeft("tok in", 8)}  ${padLeft("tok out", 8)}  ` +
      `${padLeft("tok all", 8)}  ${padLeft("wall ms", 8)}  verdict`,
  );
  lines.push("-".repeat(idWidth + titleWidth + 62));

  for (const task of suite.tasks) {
    const checked = task.runs.filter((run) => run.outcome === "checked");
    const tokensIn = sum(checked.map((run) => run.usage?.input ?? 0));
    const tokensOut = sum(checked.map((run) => run.usage?.output ?? 0));
    const tokensAll = sum(checked.map((run) => run.usage?.totalTokens ?? 0));
    const wall = median(task.runs.map((run) => run.wallMs));
    const rate = task.k === 0 ? 0 : task.passes / task.k;

    lines.push(
      `${pad(task.taskId, idWidth)}  ${pad(task.title.slice(0, titleWidth), titleWidth)}  ` +
        `${padLeft(`${task.passes}/${task.k}`, 5)}  ${padLeft(rate.toFixed(2), 6)}  ` +
        `${padLeft(String(tokensIn), 8)}  ${padLeft(String(tokensOut), 8)}  ` +
        `${padLeft(String(tokensAll), 8)}  ${padLeft(String(wall), 8)}  ${verdictOf(task)}`,
    );
  }

  // ── totals ────────────────────────────────────────────────────────────────
  const scored = suite.tasks.filter((task) => task.expect === "pass");
  const allRuns = suite.tasks.flatMap((task) => task.runs);
  const checkedRuns = allRuns.filter((run) => run.outcome === "checked");
  const totalTokens = sum(allRuns.map((run) => run.usage?.totalTokens ?? 0));
  const totalWall = sum(allRuns.map((run) => run.wallMs));

  lines.push("");
  lines.push(
    `n = ${suite.n} tasks (${scored.length} scored, ${suite.n - scored.length} negative control), ` +
      `k = ${suite.k} runs per task, ${allRuns.length} runs total`,
  );
  const passedRuns = scored.flatMap((t) => t.runs).filter((r) => r.passed).length;
  const scoredRuns = scored.reduce((total, task) => total + task.k, 0);
  lines.push(
    `pass rate  ${passedRuns}/${scoredRuns} runs ` +
      `(${scoredRuns === 0 ? "—" : ((100 * passedRuns) / scoredRuns).toFixed(0)}%) ` +
      `over k = ${suite.k}`,
  );
  lines.push(
    `cost       ${totalTokens} tokens across ${checkedRuns.length} completed runs ` +
      `— tokens, not dollars: z.ai's coding plan publishes no per-token rate`,
  );
  lines.push(`wall       ${(totalWall / 1000).toFixed(1)}s summed over all runs`);
  lines.push(
    `model      requested ${suite.model}, ` +
      (suite.modelPinned
        ? `served ${suite.model} on every run`
        : `SERVED SOMETHING ELSE — see below`),
  );
  lines.push(`worker     ${suite.worker}  version ${suite.version ?? "unreported"}`);
  lines.push(`arm        ${suite.arm}`);

  // ── the two things that invalidate the table above ────────────────────────
  if (!suite.modelPinned) {
    lines.push("");
    lines.push("!! MODEL MISMATCH — the provider served a model other than the one requested.");
    lines.push("   The numbers above are not a measurement of the model named in this table.");
    for (const run of checkedRuns) {
      if (run.served && !run.served.pinned) {
        lines.push(
          `   ${run.taskId} run ${run.run}: requested ${run.served.requested}, ` +
            `served ${run.served.served.join(", ") || "(nothing reported)"}`,
        );
      }
    }
  }
  if (!suite.controlsHeld) {
    lines.push("");
    lines.push("!! NEGATIVE CONTROL PASSED — the checker could not say no.");
    lines.push("   A harness that reports all-pass on an impossible assertion measures nothing.");
  }

  // Failing assertions, so a red row can be read without opening the JSON.
  const failures = allRuns.filter(
    (run) => !run.passed && run.outcome !== "checked",
  );
  if (failures.length > 0) {
    lines.push("");
    lines.push("runs that never reached the checker:");
    for (const run of failures) {
      lines.push(`   ${run.taskId} run ${run.run}  ${run.outcome}  ${run.error ?? ""}`);
    }
  }

  return lines.join("\n");
}

/** The per-assertion detail behind one task's runs. */
export function formatTaskDetail(task: TaskResult): string {
  const lines: string[] = [`${task.taskId} — ${task.title}`];
  for (const run of task.runs) {
    lines.push(
      `  run ${run.run}  ${run.outcome}  ${run.passed ? "PASS" : "fail"}  ` +
        `${run.wallMs}ms  ${run.usage?.totalTokens ?? 0} tokens  thread ${run.thread}`,
    );
    if (run.error) lines.push(`    ! ${run.error}`);
    for (const check of run.checks) {
      lines.push(`    ${check.ok ? "ok  " : "FAIL"} ${check.label}${check.detail ? `  — ${check.detail}` : ""}`);
    }
  }
  return lines.join("\n");
}
