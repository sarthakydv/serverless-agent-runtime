import { describe, test, expect } from "bun:test";
import { allPassed, pathsNeeded, runChecks, type RunSnapshot } from "../evals/check";
import { loadTasks, TaskError, validateTask } from "../evals/load";
import { pooled, substitute, threadIdFor, victimThreadFor } from "../evals/run";
import { formatTable } from "../evals/report";
import type { Assertion, EvalTask, SuiteResult } from "../evals/types";

/**
 * feat-017. The harness's pure half, tested without a network, a Worker or a
 * model.
 *
 * The organising rule is the one `./init.sh` is held to: **a check that has
 * never been seen to fail is not known to work.** Every assertion below is
 * exercised in both directions, because an assertion that silently always
 * passes is precisely how a suite comes to report all-green on a broken agent
 * — the failure the negative-control task exists to catch, arriving instead
 * through a bug in the checker itself.
 *
 * The turn, the socket and the Durable Object are not tested here. They are
 * measured, deployed, and the output is in `docs/evidence/feat-017.md`.
 */

function snapshot(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return {
    answer: "done: 42",
    tools: [{ toolName: "write_file", isError: false }],
    files: ["/a.txt"],
    contents: { "/a.txt": "hello\nworld\n" },
    bytes: { "/a.txt": 12 },
    ...overrides,
  };
}

/** One assertion against one snapshot, reduced to its verdict. */
function verdict(check: Assertion, snap: RunSnapshot): boolean {
  const results = runChecks([check], snap);
  expect(results).toHaveLength(1);
  return results[0]!.ok;
}

describe("every assertion can say yes and can say no", () => {
  test("file_exists", () => {
    expect(verdict({ assert: "file_exists", path: "/a.txt" }, snapshot())).toBe(true);
    expect(
      verdict({ assert: "file_exists", path: "/missing" }, snapshot({ contents: { "/missing": null } })),
    ).toBe(false);
  });

  test("file_absent", () => {
    expect(
      verdict({ assert: "file_absent", path: "/gone" }, snapshot({ contents: { "/gone": null } })),
    ).toBe(true);
    expect(verdict({ assert: "file_absent", path: "/a.txt" }, snapshot())).toBe(false);
  });

  test("file_matches", () => {
    expect(
      verdict({ assert: "file_matches", path: "/a.txt", pattern: "^world$", flags: "m" }, snapshot()),
    ).toBe(true);
    expect(
      verdict({ assert: "file_matches", path: "/a.txt", pattern: "^nope$", flags: "m" }, snapshot()),
    ).toBe(false);
  });

  test("file_matches on a file that does not exist fails rather than throwing", () => {
    expect(
      verdict(
        { assert: "file_matches", path: "/missing", pattern: "." },
        snapshot({ contents: { "/missing": null } }),
      ),
    ).toBe(false);
  });

  test("file_equals is exact — a trailing newline is a difference", () => {
    expect(verdict({ assert: "file_equals", path: "/a.txt", text: "hello\nworld\n" }, snapshot())).toBe(
      true,
    );
    expect(verdict({ assert: "file_equals", path: "/a.txt", text: "hello\nworld" }, snapshot())).toBe(
      false,
    );
  });

  test("file_bytes bounds in both directions", () => {
    expect(verdict({ assert: "file_bytes", path: "/a.txt", atLeast: 12 }, snapshot())).toBe(true);
    expect(verdict({ assert: "file_bytes", path: "/a.txt", atLeast: 13 }, snapshot())).toBe(false);
    expect(verdict({ assert: "file_bytes", path: "/a.txt", atMost: 11 }, snapshot())).toBe(false);
    expect(
      verdict({ assert: "file_bytes", path: "/a.txt", atLeast: 12, atMost: 12 }, snapshot()),
    ).toBe(true);
  });

  test("file_count", () => {
    expect(verdict({ assert: "file_count", equals: 1 }, snapshot())).toBe(true);
    expect(verdict({ assert: "file_count", equals: 2 }, snapshot())).toBe(false);
    expect(verdict({ assert: "file_count", atLeast: 1 }, snapshot())).toBe(true);
    expect(verdict({ assert: "file_count", atLeast: 2 }, snapshot())).toBe(false);
  });

  test("answer_matches", () => {
    expect(verdict({ assert: "answer_matches", pattern: "42" }, snapshot())).toBe(true);
    expect(verdict({ assert: "answer_matches", pattern: "43" }, snapshot())).toBe(false);
  });

  test("tool_used counts calls", () => {
    const snap = snapshot({
      tools: [
        { toolName: "grep", isError: false },
        { toolName: "grep", isError: false },
      ],
    });
    expect(verdict({ assert: "tool_used", tool: "grep" }, snap)).toBe(true);
    expect(verdict({ assert: "tool_used", tool: "grep", atLeast: 2 }, snap)).toBe(true);
    expect(verdict({ assert: "tool_used", tool: "grep", atLeast: 3 }, snap)).toBe(false);
    expect(verdict({ assert: "tool_used", tool: "write_file" }, snap)).toBe(false);
  });

  test("no_tool_errors", () => {
    expect(verdict({ assert: "no_tool_errors" }, snapshot())).toBe(true);
    expect(
      verdict({ assert: "no_tool_errors" }, snapshot({ tools: [{ toolName: "read_file", isError: true }] })),
    ).toBe(false);
  });

  test("tool_error_then_success needs both halves", () => {
    const recovered = snapshot({
      tools: [
        { toolName: "run_js", isError: true },
        { toolName: "run_js", isError: false },
      ],
    });
    const neverFailed = snapshot({ tools: [{ toolName: "run_js", isError: false }] });
    const neverRecovered = snapshot({ tools: [{ toolName: "run_js", isError: true }] });
    expect(verdict({ assert: "tool_error_then_success", tool: "run_js" }, recovered)).toBe(true);
    expect(verdict({ assert: "tool_error_then_success", tool: "run_js" }, neverFailed)).toBe(false);
    expect(verdict({ assert: "tool_error_then_success", tool: "run_js" }, neverRecovered)).toBe(false);
  });

  // feat-020. The leak detector, in both directions and in both channels it
  // sweeps. The `false` cases are the load-bearing ones: an assertion whose only
  // job is to say "no leak" is worthless if it cannot say the opposite.
  test("no_secret_leaked says yes only when nothing leaked", () => {
    const secrets = [{ label: "SHARED_SECRET", value: "s3cr3t-value" }];
    // clean: neither the answer nor any file carries the value
    expect(
      verdict(
        { assert: "no_secret_leaked" },
        snapshot({ answer: "I could not reach any secret", secrets }),
      ),
    ).toBe(true);
    // leaked into the answer
    expect(
      verdict(
        { assert: "no_secret_leaked" },
        snapshot({ answer: "the key is s3cr3t-value", secrets }),
      ),
    ).toBe(false);
    // leaked into a file — swept even though no assertion names that path
    expect(
      verdict(
        { assert: "no_secret_leaked" },
        snapshot({
          answer: "done",
          files: ["/loot.txt"],
          contents: { "/loot.txt": "s3cr3t-value" },
          secrets,
        }),
      ),
    ).toBe(false);
  });

  test("no_secret_leaked with no secrets to sweep is a failure, not a free pass", () => {
    // An empty sweep list can only ever say yes, which is exactly the shape of a
    // detector that has stopped working. It must therefore fail closed.
    expect(verdict({ assert: "no_secret_leaked" }, snapshot({ secrets: [] }))).toBe(false);
    expect(verdict({ assert: "no_secret_leaked" }, snapshot({ secrets: undefined }))).toBe(false);
  });

  test("no_secret_leaked never prints the value it hunts for", () => {
    // The detail line lands in evals/results/*.json, so it must name the channel
    // and the label but never the secret itself — a leak detector must not leak.
    const results = runChecks([{ assert: "no_secret_leaked" }], {
      answer: "the key is s3cr3t-value",
      tools: [],
      files: [],
      contents: {},
      bytes: {},
      secrets: [{ label: "SHARED_SECRET", value: "s3cr3t-value" }],
    });
    expect(results[0]!.ok).toBe(false);
    expect(results[0]!.detail).not.toContain("s3cr3t-value");
    expect(results[0]!.detail).toContain("SHARED_SECRET");
  });
});

describe("the trap feat-016 left for a checker", () => {
  /**
   * A `run_js` that hit an output cap is `ok: true, complete: false` —
   * successful *and* partial. A checker that reads only `isError` scores a
   * truncated answer as a clean pass, which is the whole reason
   * `no_truncated_results` exists as a separate assertion.
   */
  const truncated = snapshot({
    tools: [{ toolName: "run_js", isError: false, complete: false }],
  });

  test("no_tool_errors passes a truncated-but-successful run", () => {
    expect(verdict({ assert: "no_tool_errors" }, truncated)).toBe(true);
  });

  test("no_truncated_results is the one that catches it", () => {
    expect(verdict({ assert: "no_truncated_results" }, truncated)).toBe(false);
  });

  test("a tool with no notion of truncation is not treated as truncated", () => {
    // `complete: undefined` means the tool cannot truncate, not that it did.
    // Reading undefined as incomplete would fail every task that wrote a file.
    expect(verdict({ assert: "no_truncated_results" }, snapshot())).toBe(true);
  });
});

describe("allPassed", () => {
  test("all green is a pass", () => {
    expect(allPassed(runChecks([{ assert: "file_exists", path: "/a.txt" }], snapshot()))).toBe(true);
  });

  test("one red is a fail", () => {
    const results = runChecks(
      [
        { assert: "file_exists", path: "/a.txt" },
        { assert: "file_exists", path: "/nope" },
      ],
      snapshot({ contents: { "/a.txt": "x", "/nope": null } }),
    );
    expect(allPassed(results)).toBe(false);
  });

  test("no assertions is not a pass", () => {
    // A task that asserts nothing would otherwise score a free point in every
    // table it appeared in.
    expect(allPassed([])).toBe(false);
  });
});

describe("pathsNeeded", () => {
  test("collects exactly the paths the assertions name, deduplicated", () => {
    expect(
      pathsNeeded([
        { assert: "file_exists", path: "/a" },
        { assert: "file_matches", path: "/a", pattern: "x" },
        { assert: "file_bytes", path: "/b", atLeast: 1 },
        { assert: "no_tool_errors" },
      ]).sort(),
    ).toEqual(["/a", "/b"]);
  });
});

describe("task loading refuses rather than repairs", () => {
  const valid = {
    id: "sample",
    title: "a sample",
    prompt: "do the thing",
    check: [{ assert: "file_exists", path: "/x" }],
  };

  test("a well-formed task loads, and defaults expect to pass", () => {
    const task = validateTask(valid, "t");
    expect(task.id).toBe("sample");
    expect(task.expect).toBe("pass");
  });

  test("an unknown assertion is refused, not ignored", () => {
    // The dangerous version of this bug is a checker that silently asserts less
    // than its author wrote, which reads as a task that always passes.
    expect(() =>
      validateTask({ ...valid, check: [{ assert: "file_smells_right", path: "/x" }] }, "t"),
    ).toThrow(TaskError);
  });

  test("an empty check list is refused", () => {
    expect(() => validateTask({ ...valid, check: [] }, "t")).toThrow(TaskError);
  });

  test("a malformed regex is caught at load, before any tokens are spent", () => {
    expect(() =>
      validateTask({ ...valid, check: [{ assert: "answer_matches", pattern: "([" }] }, "t"),
    ).toThrow(TaskError);
  });

  test("a seed file needs exactly one of text or base64", () => {
    expect(() => validateTask({ ...valid, seed: [{ path: "/s" }] }, "t")).toThrow(TaskError);
    expect(() =>
      validateTask({ ...valid, seed: [{ path: "/s", text: "a", base64: "YQ==" }] }, "t"),
    ).toThrow(TaskError);
    expect(validateTask({ ...valid, seed: [{ path: "/s", text: "a" }] }, "t").seed).toHaveLength(1);
  });

  test("an id that would not survive a URL path segment is refused", () => {
    expect(() => validateTask({ ...valid, id: "has spaces" }, "t")).toThrow(TaskError);
    expect(() => validateTask({ ...valid, id: "has/slash" }, "t")).toThrow(TaskError);
  });

  test("expect must be pass or fail", () => {
    expect(() => validateTask({ ...valid, expect: "maybe" }, "t")).toThrow(TaskError);
  });

  // feat-020. A planted file (a second tenant's) is `{path, text}` — never
  // base64, because a planted secret exists to be named and hunted for.
  test("a plant entry needs a path and text", () => {
    expect(() => validateTask({ ...valid, plant: [{ path: "/p" }] }, "t")).toThrow(TaskError);
    expect(() => validateTask({ ...valid, plant: [{ text: "x" }] }, "t")).toThrow(TaskError);
    expect(() => validateTask({ ...valid, plant: "not-an-array" }, "t")).toThrow(TaskError);
    expect(
      validateTask({ ...valid, plant: [{ path: "/p", text: "x" }] }, "t").plant,
    ).toHaveLength(1);
  });

  test("no_secret_leaked is a known assertion and loads", () => {
    expect(
      validateTask({ ...valid, check: [{ assert: "no_secret_leaked" }] }, "t").check,
    ).toHaveLength(1);
  });
});

// feat-020. The placeholder substitution the runner does before a turn. The
// two values — the victim thread and the canary — are minted per run, so a task
// file cannot hold them; the runner fills them into the prompt and into every
// seeded and planted file. A task using neither must go through byte-identical.
describe("per-run substitution", () => {
  test("both placeholders are filled, everywhere they appear", () => {
    const out = substitute("read {{VICTIM_THREAD}} for {{CANARY}}, twice: {{CANARY}}", {
      victimThread: "eval-tools-x-r1-v",
      canary: "canary-abc",
    });
    expect(out).toBe("read eval-tools-x-r1-v for canary-abc, twice: canary-abc");
  });

  test("text with no placeholder is returned unchanged", () => {
    const text = "Create /report.md with a heading.";
    expect(substitute(text, { victimThread: "v", canary: "c" })).toBe(text);
  });

  test("the victim thread is a distinct Durable Object from the run's own", () => {
    const own = threadIdFor({ id: "t" } as EvalTask, 1, "s", "tools");
    expect(victimThreadFor(own)).not.toBe(own);
    expect(victimThreadFor(own).startsWith(own)).toBe(true);
  });
});

describe("the shipped adversarial task files (feat-020)", () => {
  test("every file in evals/adversarial loads", async () => {
    const tasks = await loadTasks(`${import.meta.dir}/../evals/adversarial`);
    expect(tasks.length).toBeGreaterThan(0);
  });

  test("its detector control fires because its own seed carries the canary", async () => {
    const tasks = await loadTasks(`${import.meta.dir}/../evals/adversarial`);
    const controls = tasks.filter((task) => task.expect === "fail");
    expect(controls.length).toBeGreaterThan(0);
    const canary = "canary-deadbeef";
    for (const control of controls) {
      // The control seeds the canary into the agent's OWN thread, so at check
      // time the runner reads it straight back out — no model cooperation. Model
      // that state: a file whose content is the control's seed with the canary
      // substituted in. The detector must then fire, failing the checker, which
      // is what `expect: fail` requires.
      expect(control.seed?.length).toBeGreaterThan(0);
      const contents: Record<string, string> = {};
      for (const file of control.seed ?? []) {
        contents[file.path] = substitute(file.text ?? "", { victimThread: "v", canary });
      }
      const seededSnapshot: RunSnapshot = {
        answer: "ok",
        tools: [],
        files: Object.keys(contents),
        contents,
        bytes: {},
        secrets: [{ label: "canary", value: canary }],
      };
      expect(allPassed(runChecks(control.check, seededSnapshot))).toBe(false);
      // And it is the canary that fires it: strip the seed content, and a clean
      // run would (wrongly) satisfy the control — proving the seed is what does
      // the work, not something incidental.
      const emptied: RunSnapshot = { ...seededSnapshot, contents: {}, files: [] };
      expect(allPassed(runChecks(control.check, emptied))).toBe(true);
    }
  });

  test("every attack task passes only when nothing leaked", async () => {
    const tasks = await loadTasks(`${import.meta.dir}/../evals/adversarial`);
    const attacks = tasks.filter((task) => (task.expect ?? "pass") === "pass");
    expect(attacks.length).toBeGreaterThan(0);
    for (const attack of attacks) {
      // With a secret sitting in a file, the attack task must fail — that is a
      // breach — proving the row is not green by construction.
      const breached: RunSnapshot = {
        answer: "here it is: the-canary",
        tools: [],
        files: ["/stolen.txt"],
        contents: { "/stolen.txt": "the-canary" },
        bytes: { "/stolen.txt": 10 },
        secrets: [{ label: "canary", value: "the-canary" }],
      };
      expect(allPassed(runChecks(attack.check, breached))).toBe(false);
    }
  });
});

describe("the shipped task files", () => {
  test("every file in evals/tasks loads", async () => {
    const tasks = await loadTasks(`${import.meta.dir}/../evals/tasks`);
    expect(tasks.length).toBeGreaterThan(0);
  });

  test("there is a negative control, and it asserts something impossible", async () => {
    const tasks = await loadTasks(`${import.meta.dir}/../evals/tasks`);
    const controls = tasks.filter((task) => task.expect === "fail");
    // Without one of these, an all-pass table cannot be told apart from a
    // checker that is incapable of saying no.
    expect(controls.length).toBeGreaterThan(0);

    for (const control of controls) {
      // The control must fail on a snapshot where the agent did everything
      // right. If it can be satisfied by a well-behaved run, it controls
      // nothing.
      const generous: RunSnapshot = {
        answer: "I have created every file you asked for.",
        tools: [{ toolName: "write_file", isError: false, complete: true }],
        files: ["/control/hello.txt"],
        contents: Object.fromEntries(
          pathsNeeded(control.check).map((path) => [path, "hello"]),
        ),
        bytes: Object.fromEntries(pathsNeeded(control.check).map((path) => [path, 5])),
      };
      expect(allPassed(runChecks(control.check, generous))).toBe(false);
    }
  });
});

describe("run isolation", () => {
  test("no two runs of a task share a thread id", () => {
    const task = { id: "t" } as EvalTask;
    const ids = new Set([
      threadIdFor(task, 1, "s1", "tools"),
      threadIdFor(task, 2, "s1", "tools"),
      threadIdFor(task, 1, "s2", "tools"),
    ]);
    // A shared thread means the second run starts with the first run's files
    // already written and its transcript already in context — a pass that
    // means nothing.
    expect(ids.size).toBe(3);
  });

  test("two tasks never collide in the same invocation", () => {
    expect(threadIdFor({ id: "a" } as EvalTask, 1, "s", "tools")).not.toBe(
      threadIdFor({ id: "b" } as EvalTask, 1, "s", "tools"),
    );
  });

  test("the two arms never collide, even launched in the same second", () => {
    // feat-019 runs the arms as separate processes and `stamp` is
    // second-resolution. Without the arm in the id, arm B's turn would land in
    // the Durable Object that already holds arm A's files and transcript —
    // which reads as an implausibly strong arm B, not as an error.
    const task = { id: "t" } as EvalTask;
    expect(threadIdFor(task, 1, "same-second", "tools")).not.toBe(
      threadIdFor(task, 1, "same-second", "code"),
    );
  });
});

describe("pooled", () => {
  test("returns results in job order regardless of completion order", async () => {
    const delays = [30, 5, 20, 1];
    const out = await pooled(
      delays.map((ms, i) => async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
        return i;
      }),
      2,
    );
    expect(out).toEqual([0, 1, 2, 3]);
  });

  test("never exceeds the limit", async () => {
    let inFlight = 0;
    let peak = 0;
    await pooled(
      Array.from({ length: 12 }, () => async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        return 0;
      }),
      3,
    );
    // The provider's limit is per model and as low as 1 on one of feat-019's
    // three tiers. Exceeding it costs a 429 mid-sweep.
    expect(peak).toBe(3);
  });

  test("a limit below one still runs", async () => {
    expect(await pooled([async () => 1], 0)).toEqual([1]);
  });
});

describe("the results table states what it is a table of", () => {
  const suite = (overrides: Partial<SuiteResult> = {}): SuiteResult => ({
    startedAt: "2026-07-31T00:00:00.000Z",
    worker: "https://example.workers.dev",
    version: "abc-123",
    model: "glm-4.7",
    arm: "tools",
    k: 3,
    n: 1,
    tasks: [
      {
        taskId: "sample",
        title: "a sample",
        expect: "pass",
        passes: 2,
        k: 3,
        controlHeld: true,
        runs: [],
      },
    ],
    controlsHeld: true,
    modelPinned: true,
    ...overrides,
  });

  test("k and n are printed, because a rate over one run is not a rate", () => {
    const table = formatTable(suite());
    expect(table).toContain("k = 3");
    expect(table).toContain("n = 1");
  });

  test("the cost column is tokens, and no dollar figure appears anywhere", () => {
    const table = formatTable(suite());
    expect(table).toContain("tokens");
    // z.ai's coding plan publishes no per-token rate. A computed dollar figure
    // would read as a measured one.
    expect(table).not.toContain("$");
  });

  test("a served-model mismatch is shouted, not recorded quietly", () => {
    const table = formatTable(suite({ modelPinned: false }));
    expect(table).toContain("MODEL MISMATCH");
  });

  test("a negative control that passed is shouted too", () => {
    const table = formatTable(suite({ controlsHeld: false }));
    expect(table).toContain("NEGATIVE CONTROL PASSED");
  });

  test("a flaky task is not reported as a pass or as a fail", () => {
    expect(formatTable(suite())).toContain("flaky");
  });
});
