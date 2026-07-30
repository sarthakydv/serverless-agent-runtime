/**
 * feat-013's acceptance check: *"the agent completes 'create three files, then
 * find which one mentions X' end to end."*
 *
 * One turn, over the WebSocket, against a deployed Worker. The model is told to
 * write three files and to hide a token in exactly one of them **without saying
 * which**, then to find it with `grep` and answer with the path.
 *
 * ## Why the check is not "did the model say the right thing"
 *
 * The model's final sentence is the least trustworthy artefact in the run. So
 * the ground truth here is taken from the Durable Object's own record instead:
 * every `tool_call` event carries the arguments the DO actually executed, so the
 * file the token really went into is read out of the *persisted `write_file`
 * arguments*, not out of anything the model claims afterwards. The check then
 * asks whether `grep` found that file and whether the answer names it.
 *
 * Three independent paths are compared, exactly as feat-007, feat-008 and
 * feat-010 did it:
 *
 * 1. the live socket frames,
 * 2. `GET /thread/:id/events?since=0` — the same events re-read out of SQLite,
 * 3. `GET /thread/:id/files` — the file table, through a route that only SELECTs.
 *
 * **This spends model tokens.** The `done` event's usage is printed at the end.
 *
 *   bun scripts/tool-check.ts <https://host> [thread] [--model glm-4.7]
 */

import { RawWebSocket, readSharedSecret } from "./lib/ws";

const argv = process.argv.slice(2);
const positional = argv.filter((arg) => !arg.startsWith("--"));
const flag = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};

const origin = positional[0];
const thread = positional[1] ?? `feat013-${Date.now()}`;
if (!origin) {
  console.error(
    "usage: bun scripts/tool-check.ts <https://host> [thread] [--model id]",
  );
  process.exit(2);
}

/** The token the model hides in one of the three files. */
const TOKEN = "quartzite";

const PROMPT = [
  `Create three files: /notes/tides.md, /notes/basalt.md and /notes/lichen.md.`,
  `Write two or three sentences in each about its subject.`,
  `Include the word "${TOKEN}" in exactly one of the three — you choose which,`,
  `and do not tell me which one you chose.`,
  `Then use the grep tool to find which file contains "${TOKEN}",`,
  `and reply with one line: the path grep reported.`,
].join(" ");

const secret = await readSharedSecret();
const model = flag("model");

async function get(path: string): Promise<any> {
  const response = await fetch(`${origin}${path}`, {
    headers: { "x-agent-secret": secret },
  });
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { status: response.status, body: text };
  }
}

const checks: { ok: boolean; label: string; detail: string }[] = [];
function check(ok: boolean, label: string, detail = ""): void {
  checks.push({ ok, label, detail });
  console.log(`${ok ? "ok  " : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
}

console.log(`worker  ${origin}`);
console.log(`thread  ${thread}`);
console.log(`model   ${model ?? "default"}\n`);

// ── the tool surface, before any tokens are spent ───────────────────────────
// Read first and separately: this is the number T2.5 asks for, and it costs one
// Durable Object instantiation rather than a turn.
const registry = await get(`/thread/${thread}/tools`);
console.log(
  `tools   ${registry.registry.total} total = ${registry.registry.fileTools} file + ` +
    `${registry.registry.other.length} other (${registry.registry.other.join(", ")})`,
);
console.log(
  `        ${registry.registry.tools.map((tool: { name: string }) => tool.name).join(", ")}\n`,
);

// ── the turn ────────────────────────────────────────────────────────────────
const socket = await RawWebSocket.connect({
  origin: origin.replace(/^http/, "ws"),
  path: `/thread/${encodeURIComponent(thread)}/ws`,
  secret,
  auth: "header",
  onEvent: ({ event, atMs }) => {
    if (event.type === "text" || event.type === "thinking") return;
    if (event.type === "tool_call") {
      console.log(
        `+${String(atMs).padStart(6)}ms  tool_call    ${event.toolName} ` +
          `${JSON.stringify(event.args).slice(0, 160)}`,
      );
      return;
    }
    if (event.type === "tool_result") {
      const summary =
        event.toolName === "grep"
          ? JSON.stringify({
              matches: event.result?.matches,
              complete: event.result?.complete,
              candidates: event.result?.candidates,
              filesSearched: event.result?.filesSearched,
            })
          : JSON.stringify(event.result);
      console.log(
        `+${String(atMs).padStart(6)}ms  tool_result  ${event.toolName} ` +
          `${event.isError ? "ERROR " : ""}${summary.slice(0, 400)}`,
      );
      return;
    }
    console.log(
      `+${String(atMs).padStart(6)}ms  ${String(event.type).padEnd(12)} ` +
        `${JSON.stringify(event).slice(0, 200)}`,
    );
  },
});

const started = performance.now();
socket.send(model ? { type: "prompt", prompt: PROMPT, model } : { type: "prompt", prompt: PROMPT });

const done = await socket.waitFor(
  ({ event }) => event.type === "done" || event.type === "error",
  300_000,
  "the turn to finish",
);
const elapsedMs = Math.round(performance.now() - started);
socket.close();

if (done.event.type === "error") {
  console.error(`\nthe turn failed: ${done.event.message}`);
  process.exit(1);
}

const answer: string = done.event.text ?? "";
console.log(`\nanswer  ${JSON.stringify(answer)}`);
console.log(`turn    ${elapsedMs}ms\n`);

// ── ground truth, from the arguments the DO executed ────────────────────────
const frames = socket.log.map((received) => received.event);
const writes = frames.filter(
  (event) => event.type === "tool_call" && event.toolName === "write_file",
);
const wroteToken = writes.filter((event) =>
  String(event.args?.content ?? "").toLowerCase().includes(TOKEN),
);
const truth: string | undefined = wroteToken[0]?.args?.path;

const greps = frames.filter(
  (event) => event.type === "tool_result" && event.toolName === "grep",
);
const lastGrep = greps[greps.length - 1];
const grepPaths: string[] = [
  ...new Set(
    (lastGrep?.result?.matches ?? []).map((match: { path: string }) => match.path),
  ),
];

check(writes.length === 3, "three write_file calls", `${writes.length}`);
check(
  wroteToken.length === 1,
  `exactly one file was written containing "${TOKEN}"`,
  `${wroteToken.length}${truth ? ` → ${truth}` : ""}`,
);
check(greps.length >= 1, "grep was called", `${greps.length} time(s)`);
check(
  lastGrep?.result?.complete === true,
  "the search reported itself complete",
  JSON.stringify({
    complete: lastGrep?.result?.complete,
    skipped: lastGrep?.result?.skipped?.length ?? 0,
    stoppedBy: lastGrep?.result?.stoppedBy?.length ?? 0,
  }),
);
check(
  grepPaths.length === 1 && grepPaths[0] === truth,
  "grep found the file the token was actually written into",
  `grep: ${JSON.stringify(grepPaths)}  truth: ${truth}`,
);
check(
  truth !== undefined && answer.includes(truth),
  "the final answer names that path",
  JSON.stringify(answer.slice(0, 120)),
);
check(
  frames.every((event) => event.type !== "tool_result" || event.isError !== true),
  "no tool call errored",
  `${frames.filter((event) => event.isError === true).length} errors`,
);

// ── corroboration through two routes that did not run the turn ──────────────
const files = await get(`/thread/${thread}/files`);
const paths: string[] = files.files
  .filter((row: { kind: string }) => row.kind === "file")
  .map((row: { path: string }) => row.path);
check(
  paths.length === 3,
  "the file table holds exactly three files",
  JSON.stringify(paths),
);
check(
  truth !== undefined && paths.includes(truth),
  "the file grep named is a row in the table",
);

const persisted = await get(`/thread/${thread}/events?since=0`);
const persistedCalls = persisted.events.filter(
  (row: { event: { type: string } }) => row.event.type === "tool_call",
);
check(
  persistedCalls.length === writes.length + greps.length,
  "every tool call the socket showed is also in SQLite",
  `socket ${writes.length + greps.length}, stored ${persistedCalls.length}`,
);

// ── cost ────────────────────────────────────────────────────────────────────
const usage = done.event.usage ?? {};
console.log(
  `\ntokens  in ${usage.input ?? "?"}  out ${usage.output ?? "?"}  ` +
    `cacheRead ${usage.cacheRead ?? "?"}  cacheWrite ${usage.cacheWrite ?? "?"}`,
);
console.log(`events  ${persisted.events.length} rows, ${frames.length} frames`);

const failed = checks.filter((entry) => !entry.ok).length;
console.log(
  `\n${checks.length - failed}/${checks.length} checks passed` +
    (failed === 0 ? "" : `  — ${failed} FAILED`),
);
process.exit(failed === 0 ? 0 : 1);
