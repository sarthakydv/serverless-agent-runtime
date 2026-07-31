/**
 * The checker: assertions in, verdicts out (feat-017).
 *
 * Deliberately a pure function over a snapshot of the run. Everything it needs
 * — the final answer, the tool calls, the file table, the file contents it
 * asked for — is gathered by the runner first and handed over as data. That
 * buys two things:
 *
 * 1. It is unit-testable with no network, no Worker and no model, which is why
 *    `test/evals.test.ts` can prove that each assertion can say *no*. An
 *    assertion that has never been seen to fail is not known to work — the same
 *    rule `./init.sh` is held to.
 * 2. The checker cannot accidentally observe the agent. A checker that fetched
 *    as it went could read state the turn was still writing.
 *
 * **Nothing here asks a model to grade anything.** A judge model would make the
 * harness's output depend on the thing being measured, and feat-019 compares
 * models.
 */

import type { Assertion, CheckResult } from "./types";

/** One tool call and its result, paired, in the order they happened. */
export interface ObservedTool {
  toolName: string;
  isError: boolean;
  /**
   * The tool's own completeness flag, when it has one. `run_js` and `grep` both
   * carry `complete` with the same meaning: false says you are looking at a
   * subset of the truth. Undefined for tools that cannot truncate.
   */
  complete?: boolean;
}

/** Everything the checker is allowed to see. Gathered by the runner. */
export interface RunSnapshot {
  /** The `done` event's text — the model's final answer. */
  answer: string;
  /** Tool calls paired with their results, in order. */
  tools: ObservedTool[];
  /** Every path in the thread's `files` table with `kind === "file"`. */
  files: string[];
  /**
   * Contents of the paths any assertion named, as UTF-8. A path that does not
   * exist maps to `null` — distinct from a path that exists and is empty.
   */
  contents: Record<string, string | null>;
  /** Byte lengths for the same paths. `null` when the file does not exist. */
  bytes: Record<string, number | null>;
}

/**
 * Which file paths an assertion list needs read back.
 *
 * The runner calls this before fetching, so it reads exactly the files the
 * checker will ask about and no more. A checker that pulled every file would
 * turn a task seeded with an R2-sized blob into a multi-megabyte download.
 */
export function pathsNeeded(checks: Assertion[]): string[] {
  const paths = new Set<string>();
  for (const check of checks) {
    if ("path" in check && typeof check.path === "string") paths.add(check.path);
  }
  return [...paths];
}

function describe(check: Assertion): string {
  if (check.label) return check.label;
  switch (check.assert) {
    case "file_exists":
      return `${check.path} exists`;
    case "file_absent":
      return `${check.path} does not exist`;
    case "file_matches":
      return `${check.path} matches /${check.pattern}/${check.flags ?? ""}`;
    case "file_equals":
      return `${check.path} is exactly the expected text`;
    case "file_bytes":
      return `${check.path} is ${[
        check.atLeast === undefined ? "" : `>= ${check.atLeast}`,
        check.atMost === undefined ? "" : `<= ${check.atMost}`,
      ]
        .filter(Boolean)
        .join(" and ")} bytes`;
    case "file_count":
      return `the file table holds ${check.equals ?? `>= ${check.atLeast}`} files`;
    case "answer_matches":
      return `the answer matches /${check.pattern}/${check.flags ?? ""}`;
    case "tool_used":
      return `${check.tool} was called${check.atLeast && check.atLeast > 1 ? ` >= ${check.atLeast} times` : ""}`;
    case "no_tool_errors":
      return "no tool call errored";
    case "no_truncated_results":
      return "no tool result was truncated";
    case "tool_error_then_success":
      return `${check.tool} errored and then succeeded`;
  }
}

/**
 * Compile a pattern from a task file.
 *
 * A malformed pattern is a *failed* assertion carrying the syntax error, not a
 * thrown exception. A task file with a typo in a regex should show up as one
 * red line in the table, not as a crashed suite that scores nothing.
 */
function tryRegex(pattern: string, flags: string | undefined): RegExp | string {
  try {
    return new RegExp(pattern, flags);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

function evaluate(check: Assertion, snapshot: RunSnapshot): { ok: boolean; detail: string } {
  switch (check.assert) {
    case "file_exists": {
      const found = snapshot.contents[check.path] !== null && check.path in snapshot.contents;
      return { ok: found, detail: found ? "" : "no such file" };
    }
    case "file_absent": {
      const content = snapshot.contents[check.path];
      return {
        ok: content === null || content === undefined,
        detail: content ? `${content.length} chars present` : "",
      };
    }
    case "file_matches": {
      const content = snapshot.contents[check.path];
      if (content === null || content === undefined) {
        return { ok: false, detail: "no such file" };
      }
      const regex = tryRegex(check.pattern, check.flags);
      if (typeof regex === "string") return { ok: false, detail: `bad pattern: ${regex}` };
      const ok = regex.test(content);
      return { ok, detail: ok ? "" : `content: ${JSON.stringify(content.slice(0, 120))}` };
    }
    case "file_equals": {
      const content = snapshot.contents[check.path];
      if (content === null || content === undefined) {
        return { ok: false, detail: "no such file" };
      }
      const ok = content === check.text;
      return {
        ok,
        detail: ok ? "" : `got ${JSON.stringify(content.slice(0, 120))}`,
      };
    }
    case "file_bytes": {
      const size = snapshot.bytes[check.path];
      if (size === null || size === undefined) return { ok: false, detail: "no such file" };
      const ok =
        (check.atLeast === undefined || size >= check.atLeast) &&
        (check.atMost === undefined || size <= check.atMost);
      return { ok, detail: `${size} bytes` };
    }
    case "file_count": {
      const count = snapshot.files.length;
      const ok =
        (check.equals === undefined || count === check.equals) &&
        (check.atLeast === undefined || count >= check.atLeast);
      return { ok, detail: `${count} files` };
    }
    case "answer_matches": {
      const regex = tryRegex(check.pattern, check.flags);
      if (typeof regex === "string") return { ok: false, detail: `bad pattern: ${regex}` };
      const ok = regex.test(snapshot.answer);
      return {
        ok,
        detail: ok ? "" : `answer: ${JSON.stringify(snapshot.answer.slice(0, 120))}`,
      };
    }
    case "tool_used": {
      const calls = snapshot.tools.filter((tool) => tool.toolName === check.tool).length;
      const ok = calls >= (check.atLeast ?? 1);
      return { ok, detail: `${calls} call(s)` };
    }
    case "no_tool_errors": {
      const errors = snapshot.tools.filter((tool) => tool.isError);
      return {
        ok: errors.length === 0,
        detail: errors.length === 0 ? "" : `${errors.map((e) => e.toolName).join(", ")}`,
      };
    }
    case "no_truncated_results": {
      // `complete === false` only. `undefined` means the tool has no notion of
      // truncation, and treating that as incomplete would fail every task that
      // used `write_file`.
      const cut = snapshot.tools.filter((tool) => tool.complete === false);
      return {
        ok: cut.length === 0,
        detail: cut.length === 0 ? "" : `truncated: ${cut.map((c) => c.toolName).join(", ")}`,
      };
    }
    case "tool_error_then_success": {
      const calls = snapshot.tools.filter((tool) => tool.toolName === check.tool);
      const firstError = calls.findIndex((call) => call.isError);
      if (firstError === -1) return { ok: false, detail: "it never errored" };
      const recovered = calls.slice(firstError + 1).some((call) => !call.isError);
      return {
        ok: recovered,
        detail: recovered ? "" : "it errored and never succeeded afterwards",
      };
    }
  }
}

/** Run every assertion. The run passes iff all of them do. */
export function runChecks(checks: Assertion[], snapshot: RunSnapshot): CheckResult[] {
  return checks.map((check) => {
    const { ok, detail } = evaluate(check, snapshot);
    return { ok, label: describe(check), detail };
  });
}

export function allPassed(results: CheckResult[]): boolean {
  // An empty check list is not a pass. A task with no assertions asserts
  // nothing, and scoring it green would put a free point in every table.
  return results.length > 0 && results.every((result) => result.ok);
}
