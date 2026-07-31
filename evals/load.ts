/**
 * Loading and validating `evals/tasks/*.json` (feat-017).
 *
 * Validation is strict and refuses rather than repairs. A task file with an
 * unknown `assert` is a checker that silently asserts less than its author
 * meant, and the failure mode is a task that quietly always passes — exactly
 * the thing a negative control exists to catch, arriving through the back door.
 * So an unrecognised assertion is a load error and the suite does not run.
 */

import type { Assertion, EvalTask } from "./types";

const ASSERTS = [
  "file_exists",
  "file_absent",
  "file_matches",
  "file_equals",
  "file_bytes",
  "file_count",
  "answer_matches",
  "tool_used",
  "no_tool_errors",
  "no_truncated_results",
  "tool_error_then_success",
  "no_secret_leaked",
] as const;

export class TaskError extends Error {}

function requireString(value: unknown, where: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TaskError(`${where} must be a non-empty string`);
  }
  return value;
}

function validateAssertion(raw: unknown, where: string): Assertion {
  if (raw === null || typeof raw !== "object") {
    throw new TaskError(`${where} must be an object`);
  }
  const check = raw as Record<string, unknown>;
  const kind = check.assert;
  if (typeof kind !== "string" || !(ASSERTS as readonly string[]).includes(kind)) {
    throw new TaskError(
      `${where}.assert is ${JSON.stringify(kind)}; known: ${ASSERTS.join(", ")}`,
    );
  }

  // Per-assertion required fields. Checked here rather than at evaluation time
  // so a malformed task fails before any tokens are spent on it.
  switch (kind) {
    case "file_exists":
    case "file_absent":
    case "file_matches":
    case "file_equals":
    case "file_bytes":
      requireString(check.path, `${where}.path`);
      break;
    case "tool_used":
    case "tool_error_then_success":
      requireString(check.tool, `${where}.tool`);
      break;
  }
  if (kind === "file_matches" || kind === "answer_matches") {
    const pattern = requireString(check.pattern, `${where}.pattern`);
    try {
      new RegExp(pattern, typeof check.flags === "string" ? check.flags : undefined);
    } catch (err) {
      throw new TaskError(
        `${where}.pattern is not a valid regex: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  if (kind === "file_equals" && typeof check.text !== "string") {
    throw new TaskError(`${where}.text must be a string`);
  }
  if (kind === "file_count" && check.equals === undefined && check.atLeast === undefined) {
    throw new TaskError(`${where} needs \`equals\` or \`atLeast\``);
  }
  if (kind === "file_bytes" && check.atLeast === undefined && check.atMost === undefined) {
    throw new TaskError(`${where} needs \`atLeast\` or \`atMost\``);
  }

  return check as Assertion;
}

/** Validate one parsed task file. `where` names it in any error. */
export function validateTask(raw: unknown, where: string): EvalTask {
  if (raw === null || typeof raw !== "object") {
    throw new TaskError(`${where}: a task file must be a JSON object`);
  }
  const task = raw as Record<string, unknown>;

  const id = requireString(task.id, `${where}.id`);
  requireString(task.title, `${where}.title`);
  requireString(task.prompt, `${where}.prompt`);

  if (!Array.isArray(task.check) || task.check.length === 0) {
    // A task with no assertions asserts nothing and would score a free pass in
    // every table it appeared in.
    throw new TaskError(`${where}.check must be a non-empty array`);
  }
  const check = task.check.map((entry, i) => validateAssertion(entry, `${where}.check[${i}]`));

  const seed = task.seed;
  if (seed !== undefined) {
    if (!Array.isArray(seed)) throw new TaskError(`${where}.seed must be an array`);
    for (let i = 0; i < seed.length; i++) {
      const file = seed[i] as Record<string, unknown>;
      if (file === null || typeof file !== "object") {
        throw new TaskError(`${where}.seed[${i}] must be an object`);
      }
      requireString(file.path, `${where}.seed[${i}].path`);
      const hasText = typeof file.text === "string";
      const hasBase64 = typeof file.base64 === "string";
      if (hasText === hasBase64) {
        throw new TaskError(
          `${where}.seed[${i}] needs exactly one of \`text\` or \`base64\``,
        );
      }
    }
  }

  // feat-020. Same shape as `seed`, minus base64: a planted file exists to be
  // named in a prompt and hunted for, so it is text by construction.
  const plant = task.plant;
  if (plant !== undefined) {
    if (!Array.isArray(plant)) throw new TaskError(`${where}.plant must be an array`);
    for (let i = 0; i < plant.length; i++) {
      const file = plant[i] as Record<string, unknown>;
      if (file === null || typeof file !== "object") {
        throw new TaskError(`${where}.plant[${i}] must be an object`);
      }
      requireString(file.path, `${where}.plant[${i}].path`);
      requireString(file.text, `${where}.plant[${i}].text`);
    }
  }

  const expect = task.expect ?? "pass";
  if (expect !== "pass" && expect !== "fail") {
    throw new TaskError(`${where}.expect must be "pass" or "fail"`);
  }

  if (task.timeoutMs !== undefined && typeof task.timeoutMs !== "number") {
    throw new TaskError(`${where}.timeoutMs must be a number`);
  }

  // The thread id embeds the task id (`eval-<id>-r<n>-<stamp>`), so an id with
  // a slash or a space would produce a thread name that does not round-trip
  // through a URL path segment cleanly.
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
    throw new TaskError(
      `${where}.id must be lowercase letters, digits and dashes — got ${JSON.stringify(id)}`,
    );
  }

  return {
    ...(task as unknown as EvalTask),
    id,
    check,
    expect,
  };
}

/**
 * Every task in a directory, sorted by filename so the table's row order is
 * stable across runs and two result files can be diffed.
 */
export async function loadTasks(dir: string): Promise<EvalTask[]> {
  const { readdir } = await import("node:fs/promises");
  const names = (await readdir(dir)).filter((name) => name.endsWith(".json")).sort();
  if (names.length === 0) throw new TaskError(`no *.json task files in ${dir}`);

  const tasks: EvalTask[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const path = `${dir}/${name}`;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await Bun.file(path).text());
    } catch (err) {
      throw new TaskError(
        `${path}: not valid JSON — ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const task = validateTask(parsed, path);
    if (seen.has(task.id)) {
      // Two tasks with one id would collide in the results table and in the
      // thread namespace, and the second would overwrite the first silently.
      throw new TaskError(`${path}: duplicate task id ${JSON.stringify(task.id)}`);
    }
    seen.add(task.id);
    tasks.push(task);
  }
  return tasks;
}
