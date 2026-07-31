/**
 * feat-019's two latency measurements: **isolate cold start** and **end-to-end
 * turn latency**.
 *
 *   bun scripts/latency-probe.ts [--worker https://host] [--n 20]
 *                                [--models glm-4.7,glm-5-turbo,glm-5.2]
 *
 * Against the **deployed** Worker, never `wrangler dev` — this repository
 * measured the same SSE stream at 15 483 B locally and 201 B deployed, and a
 * latency taken locally is a latency of something else.
 *
 * ## Why cold start is measured three ways and not one
 *
 * "Isolate cold start" is not a single quantity, and quoting one number for it
 * would be quoting whichever of three things happened to be measured:
 *
 * 1. **`elapsedMs`, reported by the Durable Object.** `runCode` stamps
 *    `Date.now()` either side of `loader.get(...)` plus the isolate's `fetch`.
 *    This is the closest thing to "what does it cost to create an isolate and
 *    get an answer out of it", and it is the number the project should quote.
 *    Read `docs/DECISIONS.md` on feat-016 first: a Durable Object's clock only
 *    advances on I/O, and this span contains exactly one I/O — the isolate
 *    fetch — so it advances once, at the end. It is a real elapsed time, but it
 *    is quantised by that.
 * 2. **The HTTP round trip**, timed here. It contains the network hop to the
 *    edge, the Durable Object's own construction on a cold thread, routing, and
 *    JSON. It is an upper bound and it is what a *caller* experiences.
 * 3. **Warm-thread against cold-thread.** A fresh thread id per call also
 *    constructs a fresh Durable Object; reusing one id does not. The difference
 *    between the two is the DO's construction cost, and separating them is the
 *    only way "isolate cold start" means the isolate rather than everything
 *    around it. Note that `runCode` passes `name: null` to the loader
 *    deliberately, so the isolate is **never** cached — every call in both
 *    conditions creates a new one. That is the claim being measured.
 *
 * The payload is `export default () => 1`: no `ctx` calls, no logging, nothing
 * to compute. Whatever it costs is the floor.
 *
 * ## Turn latency
 *
 * A one-turn prompt that needs no tool call, per model, so the number is the
 * agent loop's floor rather than a task's difficulty. The *task* turn latencies
 * — the ones a reader actually cares about — come out of the sweep itself and
 * are in `bun evals/compare.ts`; this is the constant underneath them.
 *
 * Spends a handful of tokens per model. Costs no tokens at all for cold start.
 */

import { RawWebSocket, readSharedSecret } from "./lib/ws";

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};

const worker = (
  flag("worker") ??
  process.env.EVAL_WORKER ??
  "https://serverless-agent-runtime.saarthak-yadav.workers.dev"
).replace(/\/+$/, "");

if (worker.startsWith("http://localhost") || worker.startsWith("http://127.")) {
  console.error(`refusing to measure ${worker}: latency must come from the deployed Worker.`);
  process.exit(2);
}

const n = Number(flag("n") ?? 20);
const models = (flag("models") ?? "glm-4.7,glm-5-turbo,glm-5.2").split(",").map((m) => m.trim());
const secret = await readSharedSecret();

/** The cheapest thing an isolate can do: load, call, return. */
const NO_OP = "export default () => 1";

function stats(values: number[]): {
  n: number;
  min: number;
  median: number;
  p90: number;
  max: number;
  mean: number;
} {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  return {
    n: sorted.length,
    min: sorted[0]!,
    median:
      sorted.length % 2 === 1
        ? sorted[(sorted.length - 1) / 2]!
        : Math.round((sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2),
    p90: at(0.9),
    max: sorted[sorted.length - 1]!,
    mean: Math.round(sorted.reduce((t, v) => t + v, 0) / sorted.length),
  };
}

const line = (label: string, s: ReturnType<typeof stats>): string =>
  `${label.padEnd(34)} n=${String(s.n).padStart(3)}  min ${String(s.min).padStart(5)}  ` +
  `median ${String(s.median).padStart(5)}  p90 ${String(s.p90).padStart(5)}  ` +
  `max ${String(s.max).padStart(6)}  mean ${String(s.mean).padStart(5)}  (ms)`;

console.log(`worker   ${worker}`);
const health = (await (await fetch(`${worker}/health`)).json()) as { version?: string };
console.log(`version  ${health.version ?? "unreported"}`);
console.log(`n        ${n} per condition`);
console.log(`payload  ${JSON.stringify(NO_OP)}`);
console.log("");

// ── 1. isolate cold start ───────────────────────────────────────────────────
async function runOnce(thread: string): Promise<{ roundTripMs: number; elapsedMs: number }> {
  const started = performance.now();
  const response = await fetch(`${worker}/thread/${encodeURIComponent(thread)}/run`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-agent-secret": secret },
    body: JSON.stringify({ code: NO_OP }),
  });
  const body = (await response.json()) as {
    run?: { elapsedMs?: number; ok?: boolean; callsInThisIsolate?: number; result?: unknown };
    error?: string;
  };
  const roundTripMs = Math.round(performance.now() - started);
  if (!response.ok || !body.run?.ok) {
    throw new Error(`run failed: HTTP ${response.status} ${JSON.stringify(body).slice(0, 200)}`);
  }
  // The freshness claim, checked on every single call rather than asserted: a
  // reused isolate would report 2 here, and "a fresh V8 isolate per call" would
  // be false. A latency number for a cached isolate would be a different
  // measurement wearing this one's name.
  if (body.run.callsInThisIsolate !== 1) {
    throw new Error(
      `isolate was NOT fresh: callsInThisIsolate = ${body.run.callsInThisIsolate}. ` +
        "This measurement would be of a cached isolate.",
    );
  }
  return { roundTripMs, elapsedMs: body.run.elapsedMs ?? 0 };
}

const stamp = Date.now();

console.log("── isolate cold start ──────────────────────────────────────────────");
console.log("");

// Cold thread: a new Durable Object every call, so the round trip carries DO
// construction as well as isolate creation.
const coldRoundTrips: number[] = [];
const coldElapsed: number[] = [];
for (let i = 0; i < n; i++) {
  const { roundTripMs, elapsedMs } = await runOnce(`latency-cold-${stamp}-${i}`);
  coldRoundTrips.push(roundTripMs);
  coldElapsed.push(elapsedMs);
}

// Warm thread: one Durable Object, reused. The isolate is still new every call
// — `runCode` never names it — so what drops out is the DO's construction.
const warmThread = `latency-warm-${stamp}`;
await runOnce(warmThread); // discard: this one constructs the DO
const warmRoundTrips: number[] = [];
const warmElapsed: number[] = [];
for (let i = 0; i < n; i++) {
  const { roundTripMs, elapsedMs } = await runOnce(warmThread);
  warmRoundTrips.push(roundTripMs);
  warmElapsed.push(elapsedMs);
}

console.log(line("cold thread  DO-reported elapsed", stats(coldElapsed)));
console.log(line("cold thread  HTTP round trip", stats(coldRoundTrips)));
console.log(line("warm thread  DO-reported elapsed", stats(warmElapsed)));
console.log(line("warm thread  HTTP round trip", stats(warmRoundTrips)));
console.log("");
console.log(
  `every call reported callsInThisIsolate = 1, so every isolate above was created for it`,
);

// ── 2. end-to-end turn latency ──────────────────────────────────────────────
console.log("");
console.log("── end-to-end turn latency (one turn, no tool call) ─────────────────");
console.log("");

const TURN_PROMPT = "Reply with the single word: ok";

for (const model of models) {
  const samples: number[] = [];
  const served = new Set<string>();
  for (let i = 0; i < Math.min(n, 5); i++) {
    const thread = `latency-turn-${model}-${stamp}-${i}`;
    const socket = await RawWebSocket.connect({
      origin: worker.replace(/^http/, "ws"),
      path: `/thread/${encodeURIComponent(thread)}/ws`,
      secret,
      auth: "header",
    });
    const started = performance.now();
    socket.send({ type: "prompt", prompt: TURN_PROMPT, model });
    const done = await socket.waitFor(
      ({ event }) => event.type === "done" || event.type === "error" || event.type === "rejected",
      120_000,
      `${model} turn ${i}`,
    );
    const elapsed = Math.round(performance.now() - started);
    socket.close();
    if (done.event.type !== "done") {
      console.log(`  ${model}  turn ${i}: ${done.event.type}: ${done.event.message}`);
      continue;
    }
    for (const id of done.event.served?.served ?? []) served.add(id);
    samples.push(elapsed);
  }
  if (samples.length === 0) {
    console.log(`  ${model}: no turn completed`);
    continue;
  }
  const servedList = [...served];
  const pinned = servedList.length === 1 && servedList[0] === model;
  console.log(line(`${model}  prompt → done`, stats(samples)));
  console.log(
    `${" ".repeat(34)}served ${servedList.join(", ") || "(nothing)"} ` +
      `${pinned ? "" : "  !! NOT THE MODEL REQUESTED"}`,
  );
}
