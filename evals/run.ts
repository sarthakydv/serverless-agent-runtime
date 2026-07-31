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
import { allPassed, pathsNeeded, runChecks, type ObservedTool, type RunSnapshot } from "./check";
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
            base64: file.base64 ?? toBase64(encoder.encode(file.text ?? "")),
          })),
        }),
      });
    } catch (err) {
      return failed("harness-failed", `seeding: ${err instanceof Error ? err.message : String(err)}`);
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
      prompt: task.prompt,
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
    for (const path of pathsNeeded(task.check)) {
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
    snapshot = { answer, tools, files, contents, bytes };
  } catch (err) {
    return failed(
      "harness-failed",
      `reading state: ${err instanceof Error ? err.message : String(err)}`,
      wallMs,
    );
  }

  const checks = runChecks(task.check, snapshot);
  return {
    ...base,
    outcome: "checked",
    passed: allPassed(checks),
    checks,
    wallMs,
    usage,
    served,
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
