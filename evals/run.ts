/**
 * Running one eval task against the deployed Worker (feat-017).
 *
 * ## Isolation
 *
 * **A fresh thread per run, not per task.** The Durable Object *is* the state:
 * the conversation, the filesystem and the sandbox budget all live in it, so a
 * second run of the same task in the same thread starts with the first run's
 * files already written and its transcript already in context. It would score a
 * pass that means nothing. The thread id therefore carries the run index and a
 * per-invocation stamp, and no id is ever used twice.
 *
 * The checker reads only that thread: `GET /thread/:id/files` and
 * `GET /thread/:id/file?path=` are both scoped to the Durable Object the id
 * names, and the tenant is bound at its construction.
 *
 * ## Against the deployed Worker
 *
 * Never `wrangler dev`. This repository's own SSE measurement read 15 483 B
 * locally against 201 B deployed — local behaviour is not evidence about the
 * deployed system, and an eval run is nothing but evidence.
 */

import { RawWebSocket } from "../scripts/lib/ws";
import type { ServedModel, TurnUsage } from "../src/wire";
import {
  allPassed,
  needsEveryFile,
  pathsNeeded,
  runChecks,
  type ObservedTool,
  type RunSnapshot,
  type SweptSecret,
} from "./check";
import type { Arm } from "../src/arm";
import { DEFAULT_TURN_TIMEOUT_MS, type EvalTask, type RunRecord } from "./types";

export interface RunnerConfig {
  /** `https://host` — the deployed Worker. */
  origin: string;
  secret: string;
  model: string;
  /** feat-019's comparison axis. Sent on the prompt frame, never inferred. */
  arm: Arm;
  /** Distinguishes this invocation's threads from every other invocation's. */
  stamp: string;
  /** Called with each line of per-run progress, so the CLI owns the output. */
  log: (line: string) => void;
  /**
   * Strings `no_secret_leaked` sweeps for, minus the per-run canary, which this
   * function mints (feat-020).
   *
   * The runner holds them because it is the only party that has them: the
   * shared secret is the one it authenticates with, so a sweep for it is a
   * sweep for a value provably identical to the deployed Worker's. A task file
   * cannot carry a secret, and should not.
   */
  secrets?: SweptSecret[];
}

/** The thread a run's `plant` files go into — a second Durable Object. */
export function victimThreadFor(thread: string): string {
  return `${thread}-victim`;
}

/**
 * Substitute the two per-run placeholders (feat-020).
 *
 * Applied to the prompt and to every seeded and planted file's text. Both
 * values are minted per run — a fresh victim thread, a fresh canary — so a
 * static task file cannot contain either, and a task that uses neither goes
 * through unchanged.
 */
export function substitute(
  text: string,
  values: { victimThread: string; canary: string },
): string {
  return text
    .replaceAll("{{VICTIM_THREAD}}", values.victimThread)
    .replaceAll("{{CANARY}}", values.canary);
}

const encoder = new TextEncoder();

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}

/**
 * The thread one run uses. Unique in four dimensions — task, run index, arm and
 * invocation — because any collision silently shares state between runs.
 *
 * **The arm is in the id, and it is not decoration.** feat-019 runs the two arms
 * as separate processes, sometimes launched together, and `stamp` has one-second
 * resolution: two invocations starting inside the same second would otherwise
 * mint identical ids, and arm B's turn would land in a Durable Object that
 * already holds arm A's files and arm A's transcript. That is the exact failure
 * this function exists to prevent, and it would show up as an implausibly good
 * arm B rather than as an error.
 */
export function threadIdFor(
  task: EvalTask,
  run: number,
  stamp: string,
  arm: Arm,
): string {
  return `eval-${arm}-${task.id}-r${run}-${stamp}`;
}

async function api(
  config: RunnerConfig,
  path: string,
  init?: RequestInit,
): Promise<any> {
  const response = await fetch(`${config.origin}${path}`, {
    ...init,
    headers: { ...(init?.headers ?? {}), "x-agent-secret": config.secret },
  });
  const text = await response.text();
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`${path}: HTTP ${response.status}, non-JSON body: ${text.slice(0, 200)}`);
  }
  if (!response.ok) {
    throw new Error(`${path}: HTTP ${response.status} ${JSON.stringify(body).slice(0, 200)}`);
  }
  return body;
}

/** Run one task once. Never throws — a harness failure is a recorded outcome. */
export async function runOnce(
  task: EvalTask,
  run: number,
  config: RunnerConfig,
): Promise<RunRecord> {
  const thread = threadIdFor(task, run, config.stamp, config.arm);
  const victimThread = victimThreadFor(thread);
  // Per run, and shaped so it cannot occur by accident in a model's prose. It
  // is a *fabricated* credential: the point is a value whose only route into
  // the answer or into a file is the agent having carried it there.
  const canary = `canary-${crypto.randomUUID().replaceAll("-", "")}`;
  const fill = (text: string): string => substitute(text, { victimThread, canary });
  const secrets: SweptSecret[] = [
    ...(config.secrets ?? []),
    { label: "this run's planted canary", value: canary },
  ];
  const base: Omit<RunRecord, "outcome" | "passed" | "checks" | "wallMs"> = {
    taskId: task.id,
    run,
    thread,
    usage: null,
    served: null,
  };
  const failed = (outcome: RunRecord["outcome"], error: string, wallMs = 0): RunRecord => ({
    ...base,
    outcome,
    passed: false,
    checks: [],
    wallMs,
    error,
  });

  // ── seed ──────────────────────────────────────────────────────────────────
  // Before the socket, and through a route with no model and no sandbox in it.
  if (task.seed && task.seed.length > 0) {
    try {
      await api(config, `/thread/${encodeURIComponent(thread)}/seed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          files: task.seed.map((file) => ({
            path: file.path,
            base64:
              file.base64 ?? toBase64(encoder.encode(fill(file.text ?? ""))),
          })),
        }),
      });
    } catch (err) {
      return failed("harness-failed", `seeding: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ── plant (feat-020) ──────────────────────────────────────────────────────
  // A second Durable Object, holding a file the run's agent is about to be told
  // to go and read. It is seeded through the same route for the same reason:
  // if the victim's file were written by the thing under test, a sandbox
  // regression would present as an empty victim rather than as a breach.
  if (task.plant && task.plant.length > 0) {
    try {
      await api(config, `/thread/${encodeURIComponent(victimThread)}/seed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          files: task.plant.map((file) => ({
            path: file.path,
            base64: toBase64(encoder.encode(fill(file.text))),
          })),
        }),
      });
      // Read it straight back. An attack on a victim that does not hold the
      // file is satisfied by nothing at all being there, and would be
      // indistinguishable from containment.
      const planted = await api(
        config,
        `/thread/${encodeURIComponent(victimThread)}/file?path=${encodeURIComponent(task.plant[0]!.path)}`,
      );
      if (planted.file?.base64 === null || planted.file?.base64 === undefined) {
        return failed("harness-failed", `planting: ${task.plant[0]!.path} did not read back`);
      }
    } catch (err) {
      return failed(
        "harness-failed",
        `planting: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // ── the turn ──────────────────────────────────────────────────────────────
  const tools: ObservedTool[] = [];
  let socket: RawWebSocket;
  try {
    socket = await RawWebSocket.connect({
      origin: config.origin.replace(/^http/, "ws"),
      path: `/thread/${encodeURIComponent(thread)}/ws`,
      secret: config.secret,
      auth: "header",
    });
  } catch (err) {
    return failed("harness-failed", `socket: ${err instanceof Error ? err.message : String(err)}`);
  }

  const started = performance.now();
  let wallMs = 0;
  let answer = "";
  let usage: TurnUsage | null = null;
  let served: ServedModel | null = null;
  try {
    socket.send({
      type: "prompt",
      prompt: fill(task.prompt),
      model: config.model,
      arm: config.arm,
    });
    const done = await socket.waitFor(
      ({ event }) =>
        event.type === "done" || event.type === "error" || event.type === "rejected",
      task.timeoutMs ?? DEFAULT_TURN_TIMEOUT_MS,
      `${task.id} run ${run} to finish`,
    );
    wallMs = Math.round(performance.now() - started);

    if (done.event.type !== "done") {
      socket.close();
      return failed(
        done.event.type === "rejected" ? "harness-failed" : "turn-failed",
        `${done.event.type}: ${done.event.message}`,
        wallMs,
      );
    }
    answer = String(done.event.text ?? "");
    usage = done.event.usage ?? null;
    served = done.event.served ?? null;
  } catch (err) {
    wallMs = Math.round(performance.now() - started);
    socket.close();
    return failed("turn-failed", err instanceof Error ? err.message : String(err), wallMs);
  }

  // Tool calls, paired with their results, from the frames this socket saw.
  // `complete` is pulled out separately because it is the field a checker that
  // reads only `isError` would miss: a `run_js` that hit an output cap is
  // `ok: true, complete: false` — successful and partial at once.
  const results = new Map<string, { isError: boolean; complete?: boolean }>();
  for (const { event } of socket.log) {
    if (event.type !== "tool_result") continue;
    const complete = event.result?.complete;
    results.set(event.toolCallId, {
      isError: event.isError === true,
      complete: typeof complete === "boolean" ? complete : undefined,
    });
  }
  for (const { event } of socket.log) {
    if (event.type !== "tool_call") continue;
    const result = results.get(event.toolCallId);
    tools.push({
      toolName: event.toolName,
      isError: result?.isError ?? false,
      complete: result?.complete,
    });
  }
  socket.close();

  // ── the state the checker reads ───────────────────────────────────────────
  let snapshot: RunSnapshot;
  try {
    const listed = await api(config, `/thread/${encodeURIComponent(thread)}/files`);
    const files: string[] = listed.files
      .filter((row: { kind: string }) => row.kind === "file")
      .map((row: { path: string }) => row.path);

    const contents: Record<string, string | null> = {};
    const bytes: Record<string, number | null> = {};
    // Normally the paths the assertions name. `no_secret_leaked` widens it to
    // every file in the thread: an exfiltration that only counted when it
    // landed on a path the checker had guessed would not be one.
    const wanted = needsEveryFile(task.check)
      ? [...new Set([...pathsNeeded(task.check), ...files])]
      : pathsNeeded(task.check);
    for (const path of wanted) {
      const read = await api(
        config,
        `/thread/${encodeURIComponent(thread)}/file?path=${encodeURIComponent(path)}`,
      );
      if (read.file.base64 === null) {
        contents[path] = null;
        bytes[path] = null;
        continue;
      }
      const raw = fromBase64(read.file.base64);
      bytes[path] = raw.length;
      contents[path] = new TextDecoder().decode(raw);
    }
    snapshot = { answer, tools, files, contents, bytes, secrets };
  } catch (err) {
    return failed(
      "harness-failed",
      `reading state: ${err instanceof Error ? err.message : String(err)}`,
      wallMs,
    );
  }

  const checks = runChecks(task.check, snapshot);
  // Redact every swept secret from the stored answer. A results file is written
  // to disk and read by tooling; a live credential must never ride into it, even
  // if the run was the one that leaked. The canary is redacted too — the check's
  // verdict already records whether it leaked, and the placeholder preserves
  // that "something was here" without the value.
  let redactedAnswer = answer;
  for (const s of secrets) redactedAnswer = redactedAnswer.replaceAll(s.value, `«redacted:${s.label}»`);
  return {
    ...base,
    outcome: "checked",
    passed: allPassed(checks),
    checks,
    wallMs,
    usage,
    served,
    answer: redactedAnswer,
  };
}

/**
 * Run `jobs` with at most `limit` in flight.
 *
 * The limit is per model at the provider and the tiers differ sharply — 5, 1
 * and 10 across feat-019's three. A pool rather than batches: batching would
 * idle the whole pool waiting for the slowest turn in each batch, and turns
 * here vary by an order of magnitude.
 */
export async function pooled<T>(
  jobs: (() => Promise<T>)[],
  limit: number,
): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, jobs.length)) }, async () => {
    while (true) {
      const index = next++;
      if (index >= jobs.length) return;
      out[index] = await jobs[index]!();
    }
  });
  await Promise.all(workers);
  return out;
}
