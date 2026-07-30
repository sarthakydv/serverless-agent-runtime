/**
 * One deployed model turn, to answer a question the isolation probe cannot:
 * **is the capability the model was given actually usable by the model?**
 *
 * `scripts/isolation-probe.ts` drives the sandbox with hand-written source and
 * no model in the loop, which is the right way to attack it and the wrong way to
 * find out whether a language model can reach `ctx.fs` from the tool description
 * alone. This spends model tokens; the probe does not. Run it once per change to
 * the `run_js` description, not as a ritual.
 *
 * The task is chosen so that the answer cannot come from anywhere but the
 * filesystem: the model writes a file with the *file tools*, then is asked to
 * count something in it **using run_js**, so `ctx.fs.read` is the only path from
 * the bytes to the answer.
 *
 *   bun scripts/ctx-fs-turn.ts <https://host> [thread]
 */

import { RawWebSocket, readSharedSecret } from "./lib/ws";

const origin = process.argv[2];
const thread = process.argv[3] ?? `feat015-model-${Date.now()}`;
if (!origin) {
  console.error("usage: bun scripts/ctx-fs-turn.ts <https://host> [thread]");
  process.exit(2);
}

const secret = await readSharedSecret();
const wsOrigin = origin.replace(/^http/, "ws");

const MARKER = "quota-exceeded";
const LINES = [
  "2026-07-31 svc-a ok",
  "2026-07-31 svc-b quota-exceeded",
  "2026-07-31 svc-c ok",
  "2026-07-31 svc-d quota-exceeded",
  "2026-07-31 svc-e ok",
  "2026-07-31 svc-f quota-exceeded",
  "2026-07-31 svc-g ok",
];
const EXPECTED = LINES.filter((line) => line.includes(MARKER)).length;

const prompts = [
  `Use write_file to create /logs/run.log with exactly these ${LINES.length} lines and nothing else:\n${LINES.join("\n")}`,
  `Now call run_js exactly once. Inside the sandbox, read /logs/run.log with ` +
    `ctx.fs and count how many lines contain "${MARKER}". Do not use read_file ` +
    `and do not count in your head. Also call ctx.log.info with the count. ` +
    `Reply with just the number.`,
];

for (const [index, prompt] of prompts.entries()) {
  const socket = await RawWebSocket.connect({
    origin: wsOrigin,
    path: `/thread/${thread}/ws`,
    secret,
    auth: "header",
  });
  await socket.waitFor((received) => received.event.type === "attached");
  socket.send({ type: "prompt", prompt });
  const done = await socket.waitFor(
    (received) =>
      received.event.type === "done" || received.event.type === "error",
    180_000,
  );

  console.log(`\n══ turn ${index + 1}`);
  for (const received of socket.log) {
    const event = received.event;
    if (event.type === "tool_call") {
      console.log(`  tool_call ${event.toolName} ${JSON.stringify(event.args).slice(0, 400)}`);
    }
    if (event.type === "tool_result" && event.toolName === "run_js") {
      const details = event.result ?? {};
      console.log(
        `  run_js -> ok=${details.ok} result=${JSON.stringify(details.result)} ` +
          `envKeys=${JSON.stringify(details.envKeys)} ` +
          `hostLog=${JSON.stringify(details.hostLog)}`,
      );
    }
  }
  console.log(`  done: ${JSON.stringify(done.event.text ?? done.event)}`);
  console.log(`  usage: ${JSON.stringify(done.event.usage)}`);
  socket.close();
}

console.log(`\nexpected count: ${EXPECTED}`);
