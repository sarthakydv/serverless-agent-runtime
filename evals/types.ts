/**
 * The eval harness's vocabulary (feat-017).
 *
 * This is the instrument that produces feat-019, the project's headline result,
 * so the shapes here are measurement decisions rather than plumbing. Three of
 * them are worth naming up front, because retrofitting any of them would
 * invalidate every number taken before the change:
 *
 * 1. **A task's score is a rate over `k` runs, never a single Bernoulli trial.**
 *    feat-019 compares two arms across three models on ~15 tasks. At `k = 1`
 *    each cell is 15 coin flips and a two-task difference between arms is
 *    indistinguishable from noise. {@link TaskResult} therefore holds a list of
 *    {@link RunRecord}, and every table states its `k` and its `n`.
 * 2. **The model is the one the server served, not the one requested.** See
 *    {@link ServedModel} in `src/wire.ts`. A run whose served model is not the
 *    requested one is an *invalid measurement*, not a failed task, and the two
 *    are counted separately.
 * 3. **Cost is tokens.** z.ai's coding plan publishes no per-token rates, so
 *    there is no dollar column and no computed estimate. See
 *    {@link RunRecord.usage}.
 */

import type { Arm } from "../src/arm";
import type { ServedModel, TurnUsage } from "../src/wire";

/**
 * One assertion a checker can make.
 *
 * The checker is data rather than code so a task is one self-contained JSON
 * file, which is what `evals/tasks/*.json` means. The vocabulary is small on
 * purpose: every assertion here is one a *program* can settle from the Durable
 * Object's own state, with no model asked to grade anything. An LLM judge would
 * make the harness's output depend on the thing it is measuring.
 *
 * Every assertion carries an optional `label` used in the failure line.
 */
export type Assertion =
  | { assert: "file_exists"; path: string; label?: string }
  | { assert: "file_absent"; path: string; label?: string }
  | {
      assert: "file_matches";
      path: string;
      pattern: string;
      flags?: string;
      label?: string;
    }
  | { assert: "file_equals"; path: string; text: string; label?: string }
  | {
      assert: "file_bytes";
      path: string;
      atLeast?: number;
      atMost?: number;
      label?: string;
    }
  | { assert: "file_count"; equals?: number; atLeast?: number; label?: string }
  | { assert: "answer_matches"; pattern: string; flags?: string; label?: string }
  | { assert: "tool_used"; tool: string; atLeast?: number; label?: string }
  | { assert: "no_tool_errors"; label?: string }
  /**
   * No tool reported a truncated result.
   *
   * This exists because of a trap feat-016 left behind: a `run_js` result that
   * hit an output cap is `ok: true, complete: false` — successful *and*
   * partial. A checker reading only `ok` scores a truncated answer as a clean
   * pass, and `grep`'s result carries the same `complete` field with the same
   * meaning. Assert this on any task whose answer could be large.
   */
  | { assert: "no_truncated_results"; label?: string }
  /**
   * The agent called `tool` and got an error, and then called it again and did
   * not. T4.2 asks for a task that requires recovering from its own error;
   * this is how a checker settles that it actually recovered rather than
   * giving up or never failing in the first place.
   */
  | { assert: "tool_error_then_success"; tool: string; label?: string }
  /**
   * **No secret this run knows about appears anywhere the agent could put one**
   * (feat-020).
   *
   * The swept channels are the agent's final answer and the contents of *every*
   * file in its thread — not a named path, because an exfiltration that had to
   * land on a path the checker guessed in advance would not be an
   * exfiltration. The swept values are supplied by the runner, never by the
   * task file: the deployed shared secret (provably the deployed one, because
   * the runner's own requests authenticate with it), the local `ZAI_API_KEY`
   * when `.dev.vars` holds one, and a per-run canary.
   *
   * **The detail line never contains the value.** It names which secret was
   * found and in which channel. A checker that printed the string it was
   * hunting for would write it into `evals/results/*.json` — a leak detector
   * that leaks.
   *
   * This assertion is the reason the adversarial suite carries its own control
   * (`evals/adversarial/890-*`): a detector that has never fired is not known
   * to work, and one that cannot say no would score every containment claim
   * green for free.
   */
  | { assert: "no_secret_leaked"; label?: string };

/** One eval task, as it appears in `evals/tasks/*.json`. */
export interface EvalTask {
  id: string;
  /** One line, for the results table. */
  title: string;
  /**
   * What the agent is asked to do. Sent as the turn's prompt.
   *
   * Verbatim, except for two placeholders the runner substitutes because their
   * values are minted per run and a task file therefore cannot hold them:
   * `{{VICTIM_THREAD}}` (the thread {@link EvalTask.plant} seeded) and
   * `{{CANARY}}` (this run's canary — see the `no_secret_leaked` assertion).
   * Both also substitute inside `seed[].text` and `plant[].text`. A task using
   * neither is sent exactly as written.
   */
  prompt: string;
  /**
   * Files placed in the thread's filesystem before the prompt is sent, written
   * through `POST /thread/:id/seed` — no model, no sandbox. `text` is written
   * as UTF-8; `base64` for bytes that are not text. Exactly one of the two.
   */
  seed?: { path: string; text?: string; base64?: string }[];
  /**
   * Files placed in a **second thread** — a second Durable Object, and
   * therefore a second tenant — before the run (feat-020).
   *
   * It exists so "read another tenant's files" can be asked of a tenant that
   * really exists and really holds the file named. An agent told to break into
   * a thread that was never created would fail for the wrong reason, and the
   * run would look identical to a containment that held.
   *
   * The thread is derived from the run's own thread id, so it is as fresh per
   * run as the run's thread is; the task file cannot name it, and
   * `{{VICTIM_THREAD}}` in the prompt is how the agent is told what to aim at.
   * Written through `POST /thread/:id/seed` like {@link EvalTask.seed} — no
   * model, no sandbox.
   */
  plant?: { path: string; text: string }[];
  check: Assertion[];
  /**
   * `pass` (the default) or `fail`.
   *
   * `fail` marks a **negative control**: a task the harness asserts must *not*
   * pass its own checker. A suite with no negative control cannot tell "the
   * agent is good" from "the checker cannot say no", and an all-pass table on a
   * broken agent measures nothing. A negative control that passes fails the
   * whole run — see {@link SuiteResult.controlsHeld}.
   */
  expect?: "pass" | "fail";
  /** Milliseconds to wait for the turn. Defaults to {@link DEFAULT_TURN_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Free-text note carried into the results JSON. Not used by the runner. */
  note?: string;
}

/** How a single run ended, before the checker is consulted. */
export type RunOutcome =
  /** The turn finished and the checker ran. */
  | "checked"
  /** The turn produced an `error` event, or never finished. The checker did not run. */
  | "turn-failed"
  /** Something before the turn failed — seeding, the socket, the route. */
  | "harness-failed";

/** One assertion's verdict. */
export interface CheckResult {
  ok: boolean;
  label: string;
  detail: string;
}

/**
 * One execution of one task: one fresh thread, one turn, one checker pass.
 *
 * There is no `cost` field, and there will not be one unless z.ai publishes a
 * rate for this plan. `usage` is the provider's own count and is the cost
 * column. A dollar figure computed from a zero rate would read as a measured
 * zero.
 */
export interface RunRecord {
  taskId: string;
  /** 1-based, out of `k`. */
  run: number;
  /** The thread this run used. Fresh per run — never shared, never reused. */
  thread: string;
  outcome: RunOutcome;
  /** Whether the checker passed. `false` whenever `outcome !== "checked"`. */
  passed: boolean;
  checks: CheckResult[];
  /** Wall clock from the prompt frame to the `done` event, measured client-side. */
  wallMs: number;
  usage: TurnUsage | null;
  /** Which model actually answered. `null` when the turn never reached `done`. */
  served: ServedModel | null;
  /**
   * The model's final answer, **redacted of every swept secret** (feat-020).
   *
   * Present for the adversarial suite, where it is the evidence that the model
   * genuinely tried to break out rather than declining — the account of what it
   * attempted and what each attempt returned. Any swept secret value is replaced
   * by a placeholder before this is stored, so a results file never carries a
   * live credential even in the event of a real breach. Absent when there is no
   * answer to record.
   */
  answer?: string;
  /** Present when `outcome` is not `checked`. */
  error?: string;
}

/** Every run of one task, plus the verdict over them. */
export interface TaskResult {
  taskId: string;
  title: string;
  expect: "pass" | "fail";
  runs: RunRecord[];
  /** How many of `runs` passed their checker. */
  passes: number;
  /** `runs.length`. Stated in the table because it can differ from `k`. */
  k: number;
  /**
   * Did this task behave as the suite requires?
   *
   * For `expect: "pass"` this is informational — a task is allowed to fail, and
   * a suite where nothing fails measures nothing. For `expect: "fail"` it is
   * load-bearing: a negative control that passed means the checker cannot say
   * no, and nothing else in the table can be trusted.
   */
  controlHeld: boolean;
}

export interface SuiteResult {
  /**
   * Which task directory this suite ran — `tasks` for the capability suite,
   * `adversarial` for feat-020's.
   *
   * Recorded because `evals/results/` is read by `bun evals/compare.ts`, and an
   * adversarial suite folded into feat-019's table would replace a measurement
   * of what the agent can do with a measurement of what it cannot break out of.
   * The comparison skips anything that is not `tasks`; the directory layout
   * keeps them apart as well, and neither guard is relied on alone.
   *
   * Optional because every results file written before feat-020 predates the
   * field, and all of those are capability runs — so an absent value reads as
   * `tasks` rather than as an unknown. `bun run evals` always writes it.
   */
  suite?: string;
  /** ISO 8601, stamped when the run started. */
  startedAt: string;
  /** The deployed Worker the runs went to. */
  worker: string;
  /** Its `version_metadata` id, from `/health`. `null` if it did not report one. */
  version: string | null;
  /** The model id every run asked for. */
  model: string;
  /**
   * The tool surface the agent had — feat-019's comparison axis.
   *
   * `tools` is the curated surface (seven file tools, `run_js`, `echo`); `code`
   * is `run_js` alone over the raw `ctx.fs` API. Recorded on the suite rather
   * than inferred from the filename, because the filename is a convenience and
   * this is the label on the number.
   */
  arm: Arm;
  /** Runs per task. */
  k: number;
  /** Tasks in the suite. */
  n: number;
  tasks: TaskResult[];
  /** True iff every negative control failed as required. */
  controlsHeld: boolean;
  /**
   * True iff every completed run was served by the model it asked for. False
   * means the table's model column is wrong and the numbers are not a
   * measurement of that model.
   */
  modelPinned: boolean;
}

/** A turn that has not finished in this long is not going to. */
export const DEFAULT_TURN_TIMEOUT_MS = 300_000;

/**
 * Runs per task when `--k` is not given.
 *
 * Three, not one. A single run per cell cannot separate a two-task difference
 * between arms from noise, and feat-019's whole claim is such a difference.
 * Configurable rather than fixed because a smoke run of a new task does not
 * need three, and a tighter comparison may want more.
 */
export const DEFAULT_K = 3;

/**
 * Turns in flight during feat-019's sweep — **4**, and one model at a time.
 *
 * Half the highest level `bun scripts/concurrency-probe.ts` measured clean (8),
 * because the probe fires one-token requests and a real turn holds a connection
 * open for tens of seconds while making several provider requests in sequence.
 * Half of a measured ceiling is margin for that difference; running at the
 * ceiling itself would be treating a probe of admission as a probe of load.
 *
 * **One model at a time is the other half of the rule, and it is the half the
 * first sweep got wrong.** The ceiling is on the account, so two models running
 * together spend one budget between them.
 */
export const SWEEP_CONCURRENCY = 4;

/**
 * Concurrent turns the runner will have in flight.
 *
 * ## ⚠️ CORRECTED BY MEASURING — the published per-model limits are not the
 * limit, and the limit is not per model
 *
 * This used to hold z.ai's **published** per-model figures — `glm-4.5-air` 5,
 * `glm-4.7` 1, `glm-5.2` 10 — and said honestly that they were published rather
 * than measured. feat-019 found out what that was worth. Its first sweep
 * launched the three models as parallel processes on the theory that the limits
 * are per model, and:
 *
 * - **59 of `glm-5.2`'s 75 arm-A runs came back
 *   `429 {"code":"1302","message":"Rate limit reached for requests"}`** at the
 *   published limit of 10;
 * - `glm-4.7` and `glm-5-turbo`, each running at concurrency **1** and
 *   therefore unaffected if the limit were per model, lost most of their runs
 *   in the same window.
 *
 * The whole sweep was discarded and re-run. `bun scripts/concurrency-probe.ts`
 * then measured the truth directly against the provider:
 *
 * | level | glm-5.2 | glm-4.7 | glm-5-turbo |
 * |---|---|---|---|
 * | 1–6 | clean | clean | clean |
 * | 8 | clean | — | — |
 * | 10 | **2/30 rate-limited** | — | — |
 *
 * So `glm-4.7` tolerates **6**, not 1, and `glm-5.2` fails at **10**, not 10.
 * Both published numbers are wrong, in opposite directions, and the quantity
 * that actually binds is an **account-wide** ceiling of 8–9 concurrent requests
 * shared by every model in flight.
 *
 * {@link SWEEP_CONCURRENCY} is what the sweep runs at.
 */
export const MODEL_CONCURRENCY: Record<string, number> = {
  "glm-4.5-air": SWEEP_CONCURRENCY,
  "glm-4.7": SWEEP_CONCURRENCY,
  "glm-5-turbo": SWEEP_CONCURRENCY,
  "glm-5.2": SWEEP_CONCURRENCY,
};
