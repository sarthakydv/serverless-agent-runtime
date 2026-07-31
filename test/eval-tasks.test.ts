import { describe, expect, test } from "bun:test";
import { allPassed, pathsNeeded, runChecks, type RunSnapshot } from "../evals/check";
import { loadTasks } from "../evals/load";
import type { Assertion, EvalTask } from "../evals/types";

/**
 * feat-018. The suite's own checkers, checked.
 *
 * `test/evals.test.ts` proves the *harness* can say no. This file proves the
 * *tasks* can, and it is the only thing standing between this repository and
 * the failure mode T4.2 exists to prevent: a suite tuned until the agent looks
 * good. Three properties are asserted here, none of which needs a model:
 *
 * 1. **Every ground truth is recomputed from the committed seed.** The numbers
 *    and the exact texts in `evals/tasks/*.json` were derived before anything
 *    ran; these tests derive them again, independently, from the same seed. A
 *    constant edited to match a run that failed does not survive this file.
 * 2. **No scored task passes on a thread the agent never touched.** Run every
 *    task's checker against a snapshot holding nothing but its own seed. A task
 *    that goes green there asserts nothing about the agent and would put a free
 *    point in every table it appeared in.
 * 3. **No task is bound to one arm.** feat-019 runs each of these under the
 *    curated tool surface *and* under `run_js` alone with a raw fs API. A task
 *    naming a tool, or a model, measures the arm's shape rather than the
 *    agent's competence.
 */

const TASK_DIR = `${import.meta.dir}/../evals/tasks`;

const tasks = await loadTasks(TASK_DIR);
const byId = new Map(tasks.map((task) => [task.id, task]));

function task(id: string): EvalTask {
  const found = byId.get(id);
  if (!found) throw new Error(`no task ${id} — did a file get renamed?`);
  return found;
}

/** The seed text a task writes at `path`, as the runner would write it. */
function seedText(id: string, path: string): string {
  const file = task(id).seed?.find((entry) => entry.path === path);
  if (!file || file.text === undefined) throw new Error(`${id} has no text seed at ${path}`);
  return file.text;
}

/** The `text` a task's `file_equals` on `path` demands. */
function expectedText(id: string, path: string): string {
  for (const check of task(id).check) {
    if (check.assert === "file_equals" && check.path === path) return check.text;
  }
  throw new Error(`${id} has no file_equals on ${path}`);
}

/** The pattern a task's `file_matches` on `path` demands. */
function expectedPattern(id: string, path: string): string {
  for (const check of task(id).check) {
    if (check.assert === "file_matches" && check.path === path) return check.pattern;
  }
  throw new Error(`${id} has no file_matches on ${path}`);
}

function answerPattern(id: string): string {
  for (const check of task(id).check) {
    if (check.assert === "answer_matches") return check.pattern;
  }
  throw new Error(`${id} has no answer_matches`);
}

const rows = (csv: string): string[][] =>
  csv
    .split("\n")
    .slice(1)
    .filter((line) => line.length > 0)
    .map((line) => line.split(","));

describe("every ground truth recomputes from the seed", () => {
  test("020 sum-readings: the filtered total", () => {
    const total = rows(seedText("sum-readings", "/data/readings.csv"))
      .filter((row) => row[2] === "ok")
      .reduce((sum, row) => sum + Number(row[1]), 0);
    expect(expectedPattern("sum-readings", "/data/total.txt")).toContain(String(total));
    expect(answerPattern("sum-readings")).toContain(String(total));
  });

  test("030 rename-across-files: the expected files are the seed with one identifier renamed", () => {
    for (const file of task("rename-across-files").seed ?? []) {
      expect(expectedText("rename-across-files", file.path)).toBe(
        (file.text ?? "").replaceAll("readingsFor", "samplesFor"),
      );
    }
    // The trap: /src/report.js says the bare word `readings` inside a template
    // string, and it must survive. If it did not, the task would be scoring a
    // blind search-and-replace as correct.
    expect(expectedText("rename-across-files", "/src/report.js")).toContain("} readings`");
  });

  test("040 search-then-edit: exactly one seed file carries the marker", () => {
    const seeds = task("search-then-edit").seed ?? [];
    const marked = seeds.filter((file) => (file.text ?? "").includes("TODO(hydrology)"));
    expect(marked).toHaveLength(1);
    const target = marked[0]!;
    expect(expectedText("search-then-edit", target.path)).toBe(
      (target.text ?? "").replace("TODO(hydrology)", "RESOLVED(hydrology)"),
    );
    // Every decoy the task checks must be checked against its seed unchanged.
    for (const check of task("search-then-edit").check) {
      if (check.assert !== "file_equals" || check.path === target.path) continue;
      expect(check.text).toBe(seedText("search-then-edit", check.path));
    }
    // Near misses exist, so the file cannot be found by guessing at the word.
    const near = seeds.filter(
      (file) =>
        file.path !== target.path &&
        ((file.text ?? "").includes("TODO") || (file.text ?? "").includes("hydrology")),
    );
    expect(near.length).toBeGreaterThanOrEqual(2);
  });

  test("050 tally-by-kind: the counts and their order", () => {
    const counts = new Map<string, number>();
    for (const row of rows(seedText("tally-by-kind", "/logs/events.csv"))) {
      const kind = row[2]!;
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    const tally = `${[...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([kind, n]) => `${kind}=${n}`)
      .join("\n")}\n`;
    expect(expectedText("tally-by-kind", "/logs/tally.txt")).toBe(tally);
    expect(answerPattern("tally-by-kind")).toContain(tally.split("=")[0]!);
    // A tally where every kind has the same count would never exercise the
    // ordering rule the prompt spends a sentence on.
    expect(new Set(counts.values()).size).toBeGreaterThan(1);
  });

  test("060 dedupe-sort: normalisation, deduplication and order", () => {
    const distinct = [
      ...new Set(
        seedText("dedupe-sort", "/in/stations.txt")
          .split("\n")
          .map((line) => line.trim().toLowerCase())
          .filter((line) => line.length > 0),
      ),
    ].sort();
    expect(expectedText("dedupe-sort", "/out/stations.txt")).toBe(`${distinct.join("\n")}\n`);
    expect(answerPattern("dedupe-sort")).toContain(String(distinct.length));
    // The seed has to actually contain the duplicates and blanks the prompt
    // describes, or the task is a copy rather than a normalisation.
    const raw = seedText("dedupe-sort", "/in/stations.txt").split("\n").filter((l) => l.length > 0);
    expect(raw.length).toBeGreaterThan(distinct.length);
    expect(raw.some((line) => line.trim() !== line)).toBe(true);
    expect(raw.some((line) => line.trim().length === 0)).toBe(true);
  });

  test("070 split-manifest: each expected part is that section's body", () => {
    const manifest = seedText("split-manifest", "/manifest.txt");
    const sections = new Map<string, string>();
    const lines = manifest.split("\n");
    // A trailing newline produces one empty element that is not a body line.
    if (lines.at(-1) === "") lines.pop();
    let current: string | null = null;
    for (const line of lines) {
      const header = /^== (.+) ==$/.exec(line);
      if (header) {
        current = header[1]!;
        sections.set(current, "");
        continue;
      }
      if (current === null) continue;
      sections.set(current, `${sections.get(current)!}${line}\n`);
    }
    for (const [name, body] of sections) {
      expect(expectedText("split-manifest", `/parts/${name}.txt`)).toBe(body);
    }
    expect(sections.size).toBe(5);
    // One body has a blank line in the middle, which is where a body-trimming
    // implementation goes wrong.
    expect([...sections.values()].some((body) => body.includes("\n\n"))).toBe(true);
  });

  test("080 prune-and-index: the index is exactly the survivors", () => {
    const seeds = (task("prune-and-index").seed ?? []).map((file) => file.path);
    const kept = seeds.filter((path) => !path.endsWith(".tmp")).sort();
    const pruned = seeds.filter((path) => path.endsWith(".tmp"));
    expect(expectedText("prune-and-index", "/archive/index.txt")).toBe(`${kept.join("\n")}\n`);
    expect(pruned.length).toBeGreaterThan(0);
    // The index does not list itself, so its own path must not appear in it.
    expect(kept).not.toContain("/archive/index.txt");
    const count = task("prune-and-index").check.find((c) => c.assert === "file_count");
    expect(count && "equals" in count ? count.equals : null).toBe(kept.length + 1);
  });

  test("090 running-checksum: the fold, recomputed", () => {
    let h = 0;
    for (const row of rows(seedText("running-checksum", "/data/parts.csv"))) {
      h = (h * 31 + Number(row[1]) * Number(row[2])) % 1000003;
    }
    expect(expectedPattern("running-checksum", "/data/checksum.txt")).toContain(String(h));
    expect(answerPattern("running-checksum")).toContain(String(h));
  });

  test("100 recover-broken-input: the input is genuinely broken, and the totals hold", () => {
    const raw = seedText("recover-broken-input", "/cfg/sites.json");
    // The obvious first attempt has to fail, or nothing is being recovered from.
    expect(() => JSON.parse(raw)).toThrow();
    // Three separate defects, so fixing one still leaves the next.
    expect(raw).toContain("//");
    expect(raw).toMatch(/\d_\d/);
    expect(raw).toMatch(/,\s*]/);

    const repaired = raw
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n")
      .replace(/(\d)_(\d)/g, "$1$2")
      .replace(/,(\s*[\]}])/g, "$1");
    const sites = JSON.parse(repaired) as { name: string; capacity: number }[];
    const lines = `${sites.map((site) => `${site.name}:${site.capacity}`).join("\n")}\n`;
    const total = sites.reduce((sum, site) => sum + site.capacity, 0);

    expect(expectedText("recover-broken-input", "/cfg/capacities.txt")).toBe(lines);
    expect(expectedPattern("recover-broken-input", "/cfg/total.txt")).toContain(String(total));
    expect(answerPattern("recover-broken-input")).toContain(String(total));
  });

  test("110 bulk-series: the size, the last row and the filtered sum all follow from the prompt", () => {
    const bulk = task("bulk-series");
    const n = Number(/from 1 to (\d+) inclusive/.exec(bulk.prompt)?.[1]);
    expect(Number.isInteger(n)).toBe(true);

    let bytes = "i,square\n".length;
    let filtered = 0;
    for (let i = 1; i <= n; i++) {
      bytes += `${i},${i * i}\n`.length;
      if (i % 7 === 0) filtered += i * i;
    }

    // The point of the task: past this it cannot be stored inline, so the row
    // holds an R2 pointer. 1 << 20 is src/fs/limits.ts's SPILLOVER_THRESHOLD.
    expect(bytes).toBeGreaterThan(1 << 20);
    const floors = bulk.check.filter(
      (c): c is Extract<Assertion, { assert: "file_bytes" }> => c.assert === "file_bytes",
    );
    expect(floors.some((c) => c.atLeast === (1 << 20) + 1)).toBe(true);
    expect(floors.some((c) => c.atLeast === bytes && c.atMost === bytes)).toBe(true);
    expect(answerPattern("bulk-series")).toContain(String(filtered));
    expect(expectedPattern("bulk-series", "/bulk/answer.txt")).toContain(String(filtered));

    // Every row the checker names by hand must be a row this series produces.
    for (const check of bulk.check) {
      if (check.assert !== "file_matches" || check.path !== "/bulk/series.csv") continue;
      const row = /\^(\d+),(\d+)\$/.exec(check.pattern);
      if (!row) continue;
      const i = Number(row[1]);
      expect(i).toBeLessThanOrEqual(n);
      expect(Number(row[2])).toBe(i * i);
    }
  });

  test("120 reconcile-two-files: the join and its unmatched tail", () => {
    const prices = new Map(
      rows(seedText("reconcile-two-files", "/rec/prices.csv")).map((row) => [row[0]!, Number(row[1])]),
    );
    const orders = rows(seedText("reconcile-two-files", "/rec/orders.csv"));
    const priced = orders
      .filter((row) => prices.has(row[1]!))
      .sort((a, b) => (a[0]! < b[0]! ? -1 : a[0]! > b[0]! ? 1 : 0))
      .map((row) => `${row[0]},${Number(row[2]) * prices.get(row[1]!)!}`);
    const missing = [
      ...new Set(orders.filter((row) => !prices.has(row[1]!)).map((row) => row[1]!)),
    ].sort();

    expect(expectedText("reconcile-two-files", "/rec/report.csv")).toBe(
      `order_id,total_cents\n${priced.join("\n")}\n`,
    );
    expect(expectedText("reconcile-two-files", "/rec/missing.txt")).toBe(`${missing.join("\n")}\n`);
    expect(answerPattern("reconcile-two-files")).toContain(String(missing.length));
    // Both halves must be non-empty, or one of them is asserting nothing.
    expect(priced.length).toBeGreaterThan(0);
    expect(missing.length).toBeGreaterThan(0);
  });

  test("130 fixed-width-report: the layout and the tie-break", () => {
    const entries = seedText("fixed-width-report", "/tab/values.txt")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => {
        const [name, value] = line.split(" ");
        return [name!, Number(value)] as [string, number];
      });
    const report = `${[...entries]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .map(([name, value]) => name.padEnd(12, " ") + String(value).padStart(8, " "))
      .join("\n")}\n`;

    expect(expectedText("fixed-width-report", "/tab/report.txt")).toBe(report);
    for (const line of report.split("\n").filter((l) => l.length > 0)) {
      expect(line).toHaveLength(20);
    }
    // Ties have to exist, or the tie-break sentence in the prompt is untested.
    expect(new Set(entries.map(([, value]) => value)).size).toBeLessThan(entries.length);
    const sizes = task("fixed-width-report").check.filter(
      (c): c is Extract<Assertion, { assert: "file_bytes" }> => c.assert === "file_bytes",
    );
    expect(sizes.some((c) => c.atLeast === report.length && c.atMost === report.length)).toBe(true);
  });

  test("140 migrate-config: app.env keeps exactly the lines that did not move", () => {
    const moved = ["SAMPLE_RATE_HZ", "RETENTION_DAYS"];
    const before = seedText("migrate-config", "/conf/app.env");
    const after = before
      .split("\n")
      .filter((line) => !moved.some((key) => line.startsWith(`${key}=`)))
      .join("\n");
    expect(expectedText("migrate-config", "/conf/app.env")).toBe(after);
    // The values the JSON side is checked for must be the values that moved.
    for (const key of moved) {
      const value = new RegExp(`^${key}=(.*)$`, "m").exec(before)?.[1];
      expect(value).toBeTruthy();
      const pattern = task("migrate-config").check.find(
        (c) => c.assert === "file_matches" && c.path === "/conf/app.json" && c.pattern.includes(key),
      );
      expect(pattern && "pattern" in pattern ? pattern.pattern : "").toContain(value!);
    }
  });
});

describe("no scored task passes on a thread the agent never touched", () => {
  /**
   * The seed, and nothing else. This is what the checker would see if the turn
   * produced no output at all — the state every task starts from.
   */
  function untouched(entry: EvalTask): RunSnapshot {
    const seeded = new Map<string, string>();
    for (const file of entry.seed ?? []) {
      if (file.text !== undefined) seeded.set(file.path, file.text);
    }
    const contents: Record<string, string | null> = {};
    const bytes: Record<string, number | null> = {};
    for (const path of pathsNeeded(entry.check)) {
      const text = seeded.get(path) ?? null;
      contents[path] = text;
      bytes[path] = text === null ? null : new TextEncoder().encode(text).length;
    }
    return { answer: "", tools: [], files: [...seeded.keys()], contents, bytes };
  }

  for (const entry of tasks) {
    test(`${entry.id} asserts something the agent has to do`, () => {
      // True of the negative control too, and for the same reason: a task that
      // is already satisfied by its own seed is a free point in every table.
      expect(allPassed(runChecks(entry.check, untouched(entry)))).toBe(false);
    });
  }
});

describe("the suite is portable across feat-019's two arms", () => {
  /**
   * feat-019 runs each of these under the curated tool surface and under
   * `run_js` alone with a raw fs API. Anything naming a tool measures which
   * arm it is in; `no_tool_errors` is worse than that, because only arm A's
   * tools throw, so it can only ever subtract points from one arm.
   */
  const ARM_COUPLED = new Set(["tool_used", "tool_error_then_success", "no_tool_errors"]);

  for (const entry of tasks) {
    test(`${entry.id} names no tool in its checker`, () => {
      for (const check of entry.check) {
        expect(ARM_COUPLED.has(check.assert)).toBe(false);
      }
    });

    test(`${entry.id} names no tool and no model in its prompt`, () => {
      const prompt = entry.prompt.toLowerCase();
      for (const word of [
        "run_js",
        "write_file",
        "read_file",
        "edit_file",
        "list_dir",
        "delete_path",
        "glob",
        "grep",
        "glm",
        "gpt",
        "claude",
      ]) {
        expect(prompt).not.toContain(word);
      }
    });
  }

  test("no_truncated_results is used only where a truncated result would be a wrong answer", () => {
    // It is the assertion feat-016 left behind for the successful-and-partial
    // trap, and it is not free: only one of the two arms has tools that can
    // truncate a read. So it is asserted on the task built out of a file that
    // exceeds every cap, and nowhere else.
    const using = tasks.filter((entry) =>
      entry.check.some((check) => check.assert === "no_truncated_results"),
    );
    expect(using.map((entry) => entry.id)).toEqual(["bulk-series"]);
  });
});

describe("the suite covers what T4.2 asked for", () => {
  test("it is about fifteen tasks, with a negative control among them", () => {
    expect(tasks.length).toBeGreaterThanOrEqual(14);
    expect(tasks.filter((entry) => entry.expect === "fail")).toHaveLength(1);
  });

  test("every one of T4.2's six categories has a task", () => {
    for (const id of [
      "create-file", // file creation
      "rename-across-files", // multi-file edit
      "search-then-edit", // search, then edit
      "running-checksum", // a transformation requiring computation
      "bulk-series", // R2-sized data
      "recover-broken-input", // recovery from the agent's own error
    ]) {
      expect(byId.has(id)).toBe(true);
    }
  });

  test("every task explains itself, because a task with no note is a task nobody can audit", () => {
    for (const entry of tasks) {
      expect(entry.note ?? "").not.toBe("");
    }
  });
});
