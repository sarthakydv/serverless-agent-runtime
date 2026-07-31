/**
 * feat-016's execution limits, and what each one is bounding.
 *
 * `src/fs/limits.ts` is the model for this file: a constant is only worth having
 * beside the code that uses it if the reason for its value is beside it too.
 * The difference is that feat-009's numbers were *measured* ceilings — the
 * platform refused byte 2 199 995 and there was nothing to choose. These are
 * **policy**, chosen inside a measured envelope. The measurement is recorded
 * here so the choice can be argued with; the envelope is recorded in
 * `docs/DECISIONS.md` under feat-016.
 *
 * ## What the platform already does, measured before any of this was written
 *
 * Deployed, `POST /thread/:id/run` with `export default () => { while (true) {} }`:
 *
 * - it **terminates**. The Durable Object gets a thrown
 *   `Error: Worker exceeded CPU time limit.` — {@link CPU_LIMIT_MESSAGE}.
 * - at **~34.5 s** of client wall clock: 33 850 / 35 668 / 34 399 / 34 490 ms
 *   across four runs.
 * - the Durable Object **survives**: same `instance.id`, `boots` unchanged, and
 *   the next run succeeded in 122–140 ms.
 *
 * So the sandbox was never unbounded, and feat-016 is not the layer that makes
 * a runaway terminate. Two things it *is* the layer for:
 *
 * 1. **~34.5 s is Cloudflare's number, not ours.** It is undocumented, it is not
 *    declared anywhere in this repository, and it can move. {@link SANDBOX_CPU_MS}
 *    is the same bound said out loud, seven times tighter, and enforced by the
 *    same mechanism.
 * 2. **A CPU limit is not a wall-clock limit, and the gap is real.** Measured on
 *    the same deployment: `for (;;) await new Promise((r) => setTimeout(r, 50))`
 *    burns almost no CPU and was **still running when the client gave up at
 *    240 013 ms**. Nothing killed it. That is the case {@link SANDBOX_WALL_MS}
 *    exists for, and it is why "the platform already handles it" would have been
 *    the wrong conclusion to draw from the first measurement alone.
 */

/**
 * CPU milliseconds one execution may burn, declared on the loaded worker.
 *
 * 5 s against a platform default measured at ~34.5 s, and against normal runs
 * that finish in 8–15 ms of the Durable Object's own clock. The ratio is the
 * argument: three orders of magnitude of headroom over what real model-written
 * code has ever taken here, and still a bound that reports in seconds rather
 * than in half a minute.
 *
 * It is CPU time, not elapsed time. Code that awaits `ctx.fs`, `ctx.http` or a
 * timer spends wall clock without spending this — which is exactly why
 * {@link SANDBOX_WALL_MS} exists as well, and why neither alone would do.
 */
export const SANDBOX_CPU_MS = 5_000;

/**
 * Wall-clock milliseconds the Durable Object will wait for one execution.
 *
 * Four times {@link SANDBOX_CPU_MS}, because the thing this bounds and that
 * does not bound is I/O: a `ctx.http.fetch` to a slow origin, or a chain of
 * `ctx.fs` calls, is legitimately slow while burning no CPU at all.
 *
 * **Read `docs/DECISIONS.md` before treating this as a guarantee.** What a
 * Durable Object can do when this fires is a measurement, not an assumption,
 * and the answer decides whether this is a timeout or merely a deadline on how
 * long the caller waits. `run_js` reports which one it is rather than implying
 * the stronger reading.
 */
export const SANDBOX_WALL_MS = 20_000;

/**
 * Longest serialised result the isolate will send back, in characters of JSON.
 *
 * 64 KiB, the same figure as `MAX_HTTP_BODY_BYTES` in `src/sandbox.ts`, and for
 * the same reason: it is the model's context this is spending, and a result
 * larger than this is one the model cannot usefully read anyway. Over the cap
 * the value is **not** sent — see `RunJsResult.resultPreview`. A truncated JSON
 * document is not a smaller value, it is a broken one, and handing a model a
 * broken one to parse is worse than handing it a prefix clearly labelled as a
 * prefix.
 */
export const MAX_RESULT_CHARS = 64 * 1024;

/** Most captured `console` lines one execution may return. */
export const MAX_LOG_LINES = 200;

/** Longest single captured `console` line, in characters. */
export const MAX_LOG_LINE_CHARS = 2_000;

/**
 * Most bytes the Durable Object will read from the isolate's response.
 *
 * The caps above are applied *inside* the isolate, where the value still exists
 * and the truncation can be described precisely. This one is applied in the
 * Durable Object, on bytes, and it is deliberately the outer of the two: the
 * harness that enforces the inner caps shares `globalThis` with model-written
 * code, so it is a cap the sandbox could in principle interfere with. This one
 * is not. It is sized to fit {@link MAX_RESULT_CHARS} plus the log budget plus
 * the rest of the payload with room to spare, so reaching it means something
 * ignored the inner caps rather than that a legitimate result was large.
 */
export const MAX_RESPONSE_BYTES = 512 * 1024;

/**
 * The message Cloudflare throws into the Durable Object when the CPU limit is
 * hit, verbatim as measured on the deployed Worker.
 *
 * Matched as a string, which is a dependency on an undocumented platform
 * message and is worth naming as such. The failure mode if Cloudflare rewords
 * it is benign and bounded: the run is still reported as a failure with the
 * platform's own text intact, it is classified `failedAt: "run"` instead of
 * `failedAt: "limit"`, and nothing claims a limit that did not fire.
 */
export const CPU_LIMIT_MESSAGE = "Worker exceeded CPU time limit.";

/**
 * Most bytes one `ctx.fs.read` or one `ctx.fs.write` may move.
 *
 * 4 MiB, and the number is chosen against two fixed points rather than picked.
 *
 * **The floor.** It must stay above `SPILLOVER_THRESHOLD` (1 MiB, feat-009's
 * measured ceiling halved and rounded down to a power of two), or sandbox code
 * could no longer write a file large enough to reach R2 at all — and feat-015's
 * isolation probe proves the tenant-prefixed R2 key by writing exactly
 * `SPILLOVER_THRESHOLD + 1` bytes from inside the sandbox. A cap that broke that
 * probe would have deleted an existing piece of evidence to add a new one.
 *
 * **The ceiling.** A Durable Object has 128 MB of memory, and this bounds a
 * single string that is already materialised in it. 4 MiB is 3 % of that, so
 * one call cannot be the thing that exhausts the object.
 */
export const MAX_FS_CALL_BYTES = 4 * 1024 * 1024;

/**
 * Most bytes **all** `ctx.fs` calls in one execution may move, in either
 * direction.
 *
 * {@link MAX_FS_CALL_BYTES} bounds one call and does not bound a loop, which is
 * the hole this closes and the reason it is measured rather than assumed:
 * feat-016's liveness probe wrote **7 477 times in 20 seconds** and nothing
 * counted them. Reads and writes share the budget because the risk they carry is
 * the same one — bytes crossing the sandbox boundary — and two separate budgets
 * would be two numbers to justify instead of one.
 *
 * 32 MiB is generous against real code-mode work (reading some files,
 * transforming, writing some back) and is a quarter of the Durable Object's
 * memory. Against the probe's rate it is the bound that bites: 7 477 writes
 * exhaust it at ~4.5 KB each.
 *
 * **It is per execution, and it is not refreshed by asking again.** The budget
 * object is owned by the Durable Object, not by the capability stubs, precisely
 * because `env.host.capabilities()` is callable from sandbox code as often as it
 * likes — a budget living on a `SandboxFs` would be reset by calling for a
 * second one. See `AgentThread.runSandbox`.
 */
export const MAX_FS_RUN_BYTES = 32 * 1024 * 1024;
