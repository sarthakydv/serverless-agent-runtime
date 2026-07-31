/**
 * feat-019's table — arm A against arm B, per model, out of the results files
 * `bun run evals` wrote.
 *
 *   bun evals/compare.ts [--results evals/results] [--models a,b,c] [--markdown]
 *
 * It reads, it does not run. Every number below traces to a `SuiteResult` on
 * disk, which traces to a run against the deployed Worker with the served model
 * recorded per run. Nothing here can produce a number that no run produced.
 *
 * ## What it refuses to do
 *
 * **It will not aggregate a suite whose model did not pin**, and it will not
 * quietly drop it either — it prints the offending file and exits non-zero.
 * feat-017 measured that z.ai answers `glm-4.5-air` with `glm-4.7`; a
 * mislabelled row in the headline table is a wrong claim, not a cosmetic error.
 *
 * **It will not compare two suites whose k, task set or Worker version differ.**
 * A cell built from k = 5 against a cell built from k = 3 is not a comparison,
 * and neither is one built across a redeploy.
 *
 * ## What it insists on saying
 *
 * A per-task **pass count** for both arms, not just an arm total. feat-018
 * measured two flaky tasks at k = 3, which means an arm difference of one or
 * two tasks is indistinguishable from chance, and an arm total hides exactly
 * that. The noise band is computed from the flakiness actually observed in
 * these files and printed above the verdict, so a difference smaller than it is
 * visibly not a difference.
 *
 * `turn-failed` runs are counted and reported **separately from wrong answers**.
 * feat-018 lost one run to `Network connection lost.` at 127 s; that is a
 * transport fact about a laptop, not a fact about a tool surface.
 */

import { type Arm, ARMS } from "../src/arm";
import { fisherExact, holm, signTest } from "./stats";
import type { SuiteResult, TaskResult } from "./types";

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
const has = (name: string): boolean => argv.includes(`--${name}`);

const resultsDir = flag("results") ?? `${import.meta.dir}/results`;
const markdown = has("markdown");

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

// ── load ────────────────────────────────────────────────────────────────────
// `Bun.Glob` off the global rather than `import { Glob } from "bun"`: importing
// the `bun` module pulls its DOM-flavoured lib types into a project whose `tsc`
// run is configured for `@cloudflare/workers-types`, and `bun run typecheck`
// starts failing in `src/r2.ts` on `BufferSource`. Same reason `test/preload.ts`
// uses the global. The value is the same class.
const paths: string[] = [];
for await (const file of new Bun.Glob("*.json").scan({ cwd: resultsDir, absolute: true })) {
  paths.push(file);
}
paths.sort();

interface Loaded {
  path: string;
  suite: SuiteResult;
}

const loaded: Loaded[] = [];
for (const path of paths) {
  const suite = JSON.parse(await Bun.file(path).text()) as SuiteResult;
  loaded.push({ path, suite });
}

if (loaded.length === 0) fail(`no results files in ${resultsDir}`);

// feat-020. Only the capability suite. `suite` is absent on every file written
// before feat-020 and those are all capability runs, so a missing field reads
// as `tasks` — but an adversarial suite says so, and one of those in this table
// would be reporting "the agent did not break out" as a capability score.
// The directory layout already keeps them apart; this is the guard that does
// not depend on where a file happens to sit.
const foreign = loaded.filter((entry) => (entry.suite.suite ?? "tasks") !== "tasks");
if (foreign.length > 0) {
  console.error(`skipping ${foreign.length} result file(s) from another suite:`);
  for (const entry of foreign) console.error(`  ${entry.suite.suite}  ${entry.path}`);
  console.error("");
}
const capability = loaded.filter((entry) => (entry.suite.suite ?? "tasks") === "tasks");
if (capability.length === 0) fail(`no capability-suite results in ${resultsDir}`);

// Only suites that carry an arm. Anything written before feat-019 predates the
// field and is not part of this comparison; it is named rather than skipped in
// silence.
const armed = capability.filter((entry) => ARMS.includes(entry.suite.arm as Arm));
const unarmed = capability.filter((entry) => !ARMS.includes(entry.suite.arm as Arm));

const requestedModels = flag("models")?.split(",").map((m) => m.trim());
const models =
  requestedModels ??
  [...new Set(armed.map((entry) => entry.suite.model))].sort();

/** The newest suite for each (model, arm). Re-runs supersede; nothing is merged. */
const cells = new Map<string, Loaded>();
for (const entry of armed) {
  if (!models.includes(entry.suite.model)) continue;
  const key = `${entry.suite.model}::${entry.suite.arm}`;
  const held = cells.get(key);
  if (!held || entry.suite.startedAt > held.suite.startedAt) cells.set(key, entry);
}

/**
 * Only models that have **both** arms. A comparison needs a pair.
 *
 * This is also what keeps pre-feat-019 results out. Those files carry
 * `arm: "tools"` — the field existed before the second arm did, hardcoded — so
 * they are indistinguishable from arm A by their arm alone, and
 * `20260731002322-glm-4.5-air.json` in particular is a suite feat-017 ran
 * deliberately to watch the alias check fire. Dropping a model that has only
 * one arm removes them without a filename heuristic, and the drop is announced
 * rather than silent.
 */
const pairedModels = models.filter(
  (model) => cells.has(`${model}::tools`) && cells.has(`${model}::code`),
);
const dropped = models.filter((model) => !pairedModels.includes(model));

const used = [...cells.entries()]
  .filter(([key]) => pairedModels.includes(key.split("::")[0]!))
  .map(([, entry]) => entry);

if (used.length === 0) {
  fail(
    `no model in ${resultsDir} has both arms.\n` +
      (dropped.length > 0
        ? `models with only one arm: ${dropped.join(", ")}`
        : "nothing carrying an arm at all"),
  );
}

// ── refusals ────────────────────────────────────────────────────────────────
const notPinned = used.filter((entry) => !entry.suite.modelPinned);
if (notPinned.length > 0) {
  console.error("REFUSING TO AGGREGATE — a suite's served model did not pin:");
  for (const entry of notPinned) {
    console.error(`  ${entry.path}  requested ${entry.suite.model}`);
    for (const task of entry.suite.tasks) {
      for (const run of task.runs) {
        if (run.served && !run.served.pinned) {
          console.error(
            `    ${task.taskId} run ${run.run}: served ${run.served.served.join(", ") || "(nothing)"}`,
          );
        }
      }
    }
  }
  console.error("A row labelled with a model that did not answer is a wrong claim.");
  process.exit(1);
}

const controlsBroken = used.filter((entry) => !entry.suite.controlsHeld);
if (controlsBroken.length > 0) {
  console.error("REFUSING TO AGGREGATE — a negative control passed its checker:");
  for (const entry of controlsBroken) console.error(`  ${entry.path}`);
  process.exit(1);
}

const ks = [...new Set(used.map((entry) => entry.suite.k))];
if (ks.length !== 1) {
  fail(
    `REFUSING TO AGGREGATE — these suites do not share a k: ${ks.join(", ")}.\n` +
      used.map((e) => `  k=${e.suite.k}  ${e.path}`).join("\n"),
  );
}
const k = ks[0]!;

const versions = [...new Set(used.map((entry) => entry.suite.version ?? "unreported"))];
if (versions.length !== 1) {
  fail(
    `REFUSING TO AGGREGATE — these suites span more than one Worker version:\n` +
      used.map((e) => `  ${e.suite.version}  ${e.path}`).join("\n"),
  );
}

const taskSets = [...new Set(used.map((e) => e.suite.tasks.map((t) => t.taskId).join(",")))];
if (taskSets.length !== 1) fail("REFUSING TO AGGREGATE — the suites do not share a task set.");

// ── shape ───────────────────────────────────────────────────────────────────
const suiteFor = (model: string, arm: Arm): SuiteResult | undefined =>
  cells.get(`${model}::${arm}`)?.suite;

const modelsWithBothArms = pairedModels;

const scoredIds = used[0]!.suite.tasks
  .filter((task) => task.expect === "pass")
  .map((task) => task.taskId);
const n = scoredIds.length;

const taskIn = (suite: SuiteResult, id: string): TaskResult | undefined =>
  suite.tasks.find((task) => task.taskId === id);

const out: string[] = [];
const say = (line = "") => out.push(line);

// ── header ──────────────────────────────────────────────────────────────────
say(`worker version   ${used[0]!.suite.version ?? "unreported"}`);
say(`k                ${k} runs per task`);
say(`n                ${n} scored tasks (+1 negative control), per arm per model`);
say(`arms             tools = curated surface (9 tools) · code = run_js only, raw ctx.fs`);
say(`models           ${modelsWithBothArms.join(", ")}`);
say(`runs aggregated  ${used.reduce((total, e) => total + e.suite.tasks.flatMap((t) => t.runs).length, 0)}`);
say();
for (const entry of used) {
  say(`  ${entry.suite.model.padEnd(12)} ${entry.suite.arm.padEnd(6)} ${entry.path.split("/").pop()}`);
}
if (unarmed.length > 0 || dropped.length > 0) {
  say();
  say("not in this comparison:");
  for (const entry of unarmed) {
    say(`  ${entry.path.split("/").pop()}  — no arm field at all`);
  }
  for (const model of dropped) {
    say(`  ${model}  — only one arm present, and a comparison needs a pair`);
  }
}

// ── the headline ────────────────────────────────────────────────────────────
interface Cell {
  passes: number;
  scoredRuns: number;
  turnFailed: number;
  tokens: number;
  wallMs: number[];
}

const cellOf = (suite: SuiteResult): Cell => {
  const scored = suite.tasks.filter((task) => task.expect === "pass");
  const runs = scored.flatMap((task) => task.runs);
  return {
    passes: runs.filter((run) => run.passed).length,
    scoredRuns: runs.length,
    turnFailed: runs.filter((run) => run.outcome === "turn-failed").length,
    tokens: runs.reduce((total, run) => total + (run.usage?.totalTokens ?? 0), 0),
    wallMs: runs.map((run) => run.wallMs),
  };
};

const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
};

say();
say("═══ pass rate per arm per model ═══");
say();
say(
  `${"model".padEnd(12)}  ${"arm".padEnd(6)}  ${"pass".padStart(7)}  ${"rate".padStart(6)}  ` +
    `${"turn-failed".padStart(11)}  ${"med wall".padStart(9)}  ${"tokens".padStart(9)}`,
);
say("-".repeat(72));

for (const model of modelsWithBothArms) {
  for (const arm of ARMS) {
    const suite = suiteFor(model, arm)!;
    const cell = cellOf(suite);
    say(
      `${model.padEnd(12)}  ${arm.padEnd(6)}  ` +
        `${`${cell.passes}/${cell.scoredRuns}`.padStart(7)}  ` +
        `${(cell.passes / cell.scoredRuns).toFixed(2).padStart(6)}  ` +
        `${String(cell.turnFailed).padStart(11)}  ` +
        `${`${median(cell.wallMs)}ms`.padStart(9)}  ` +
        `${String(cell.tokens).padStart(9)}`,
    );
  }
}

// ── per-task pass counts, which is the part an arm total hides ──────────────
say();
say("═══ per-task pass counts — A = tools, B = code, each out of k ═══");
say();

const idWidth = Math.max(...scoredIds.map((id) => id.length), "task".length);
// One fixed-width block per model: "  A    B   w" — two counts and which arm
// won. Built to a constant so the header and the rows cannot drift apart.
const cellWidth = 14;
say(
  `${"task".padEnd(idWidth)}  ` +
    modelsWithBothArms.map((model) => model.padEnd(cellWidth)).join("  "),
);
say(
  `${" ".repeat(idWidth)}  ` +
    modelsWithBothArms.map(() => "A     B    won".padEnd(cellWidth)).join("  "),
);
say("-".repeat(idWidth + 2 + modelsWithBothArms.length * (cellWidth + 2)));

for (const id of scoredIds) {
  const columns = modelsWithBothArms.map((model) => {
    const a = taskIn(suiteFor(model, "tools")!, id)!;
    const b = taskIn(suiteFor(model, "code")!, id)!;
    const won = a.passes === b.passes ? "-" : a.passes > b.passes ? "A" : "B";
    return `${`${a.passes}/${k}`.padEnd(6)}${`${b.passes}/${k}`.padEnd(5)}${won}`.padEnd(
      cellWidth,
    );
  });
  say(`${id.padEnd(idWidth)}  ${columns.join("  ")}`);
}

// ── the noise band, computed from the flakiness these files actually show ───
say();
say("═══ noise ═══");
say();

const flakyTasks = new Set<string>();
for (const model of modelsWithBothArms) {
  for (const arm of ARMS) {
    for (const task of suiteFor(model, arm)!.tasks) {
      if (task.expect !== "pass") continue;
      if (task.passes > 0 && task.passes < task.k) flakyTasks.add(`${model}/${arm}/${task.taskId}`);
    }
  }
}

const flakyByCell = new Map<string, number>();
for (const key of flakyTasks) {
  const [model, arm] = key.split("/");
  const cellKey = `${model}/${arm}`;
  flakyByCell.set(cellKey, (flakyByCell.get(cellKey) ?? 0) + 1);
}
const worstFlaky = Math.max(0, ...flakyByCell.values());

say(
  `A task is FLAKY in a cell when it passed some but not all of its ${k} runs — it is ` +
    "not\na property of the arm, it is the suite's own resolution limit showing.",
);
say();
for (const model of modelsWithBothArms) {
  for (const arm of ARMS) {
    say(
      `  ${model.padEnd(12)} ${arm.padEnd(6)} ${flakyByCell.get(`${model}/${arm}`) ?? 0} flaky task(s) of ${n}`,
    );
  }
}
say();
say(
  `NOISE BAND: ${worstFlaky} task(s). A difference between the arms smaller than this is\n` +
    "NOT an established difference — it is inside the range the suite varies over on\n" +
    "its own, between two runs of the same arm.",
);

// ── the tests, chosen before the numbers existed ────────────────────────────
say();
say("═══ significance ═══");
say();
say(
  "Per task: Fisher exact, two-sided, on that task's 2x2 of pass/fail by arm, then\n" +
    "Holm-corrected across the tasks of that model. Per model: an exact two-sided sign\n" +
    "test over the tasks the arms disagreed on — the unit of independence is the TASK,\n" +
    "because k runs of one task are one measurement repeated, not k measurements.",
);
say();

for (const model of modelsWithBothArms) {
  const a = suiteFor(model, "tools")!;
  const b = suiteFor(model, "code")!;

  const rows = scoredIds.map((id) => {
    const ta = taskIn(a, id)!;
    const tb = taskIn(b, id)!;
    return {
      id,
      aPass: ta.passes,
      aFail: ta.k - ta.passes,
      bPass: tb.passes,
      bFail: tb.k - tb.passes,
    };
  });

  const ps = rows.map((row) => fisherExact(row.aPass, row.aFail, row.bPass, row.bFail));
  const survives = holm(ps);

  const aWins = rows.filter((row) => row.aPass > row.bPass).length;
  const bWins = rows.filter((row) => row.bPass > row.aPass).length;
  const discordant = aWins + bWins;
  const sign = signTest(aWins, discordant);

  say(`── ${model}`);
  say(
    `   tasks won by A (tools): ${aWins}   by B (code): ${bWins}   tied: ${n - discordant}`,
  );
  say(
    `   sign test over the ${discordant} discordant task(s): p = ${sign.toFixed(4)}` +
      `  ${sign < 0.05 ? "→ a difference at alpha 0.05" : "→ NOT significant at alpha 0.05"}`,
  );
  const significantTasks = rows
    .map((row, index) => ({ row, p: ps[index]!, ok: survives[index]! }))
    .filter((entry) => entry.ok);
  if (significantTasks.length === 0) {
    say("   no individual task differs significantly after Holm correction");
  } else {
    for (const entry of significantTasks) {
      say(
        `   ${entry.row.id}: A ${entry.row.aPass}/${k} vs B ${entry.row.bPass}/${k}` +
          `  Fisher p = ${entry.p.toFixed(4)} (survives Holm)`,
      );
    }
  }
  say();
}

// ── markdown, for the README ────────────────────────────────────────────────
if (markdown) {
  say();
  say("═══ markdown ═══");
  say();
  say(`| model | arm | pass rate | tasks passed all ${k} | flaky | tasks failed all ${k} |`);
  say("|---|---|---|---|---|---|");
  for (const model of modelsWithBothArms) {
    for (const arm of ARMS) {
      const suite = suiteFor(model, arm)!;
      const cell = cellOf(suite);
      const scored = suite.tasks.filter((task) => task.expect === "pass");
      const clean = scored.filter((task) => task.passes === task.k).length;
      const flaky = scored.filter((task) => task.passes > 0 && task.passes < task.k).length;
      const dead = scored.filter((task) => task.passes === 0).length;
      say(
        `| \`${model}\` | ${arm === "tools" ? "A — curated tools" : "B — run_js only"} | ` +
          `**${((100 * cell.passes) / cell.scoredRuns).toFixed(0)}%** (${cell.passes}/${cell.scoredRuns}) | ` +
          `${clean} | ${flaky} | ${dead} |`,
      );
    }
  }
}

console.log(out.join("\n"));
