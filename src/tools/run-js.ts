import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { runCode, type RunJsResult } from "../code-mode";

/**
 * `run_js` — the code-mode tool (feat-014).
 *
 * The eighth tool the model can call and the only one that does not touch the
 * filesystem. Everything about how it executes is in `src/code-mode.ts`; this
 * file is the two decisions that only matter because a model is the caller.
 *
 * ## Decision 1 — a sandbox error is a result, not a thrown tool failure
 *
 * pi's `AgentTool` contract says *"throw on failure instead of encoding errors
 * in `content`"*, and every file tool in this surface obeys it. This one does
 * not, for errors that happen **inside** the model's own code, and the reason is
 * concrete rather than stylistic: a throw is converted by the agent loop into an
 * error result of its own making, which carries the message and **discards the
 * `details`**. The `details` are where the captured `console.log` output lives.
 *
 * Console output before a crash is the single most useful thing this tool can
 * hand back — it is how a model finds out that its parser produced `NaN` on line
 * 3 rather than that "something threw". Throwing would trade that away for
 * protocol tidiness. So a run that fails returns normally with `ok: false`, the
 * logs intact, and text that starts with {@link SANDBOX_ERROR_PREFIX} so the
 * failure cannot be skimmed past.
 *
 * What still throws is tool *misuse* — an empty `code` argument. Nothing was
 * executed, no isolate was created, and there is no sandbox result to report.
 *
 * ## Decision 2 — `executionMode: "sequential"`, deliberately, and it costs
 * something
 *
 * feat-013 measured that glm-4.7 emits a whole plan as one batch of tool calls,
 * and that pi runs a batch under `Promise.all` unless a tool in it declares
 * itself sequential. All seven file tools declare it, and one is enough to make
 * a mixed batch sequential — so this flag only decides what happens in a batch
 * of **nothing but `run_js` calls**.
 *
 * In feat-014 such a batch would be safe to parallelise: each call is its own
 * isolate, they share no state, and the sandbox cannot touch the filesystem. So
 * `"sequential"` is giving up real concurrency, and it is chosen anyway:
 *
 * - **feat-015 makes it mandatory.** `ctx.fs` turns `run_js` into a mutator of
 *   the same `FileStore` the file tools race over. Declaring it parallel now
 *   would mean a later feature quietly changes execution semantics; a flag that
 *   has to flip from unsafe to safe is a flag that gets forgotten.
 * - **Ordering is what the transcript is for.** feat-013's first deployed batch
 *   returned seven results in an order unrelated to the order requested. The
 *   eval harness (feat-017) reads that transcript to decide what happened; an
 *   interleaving nobody can untangle is a measurement nobody can trust.
 * - **Sequential is a property of the surface, not of a batch's contents.**
 *   "Tool calls happen in the order the model wrote them" is either true of this
 *   agent or it is true only when the model happened to include a file tool.
 *
 * The cost is stated rather than hidden: if a model ever emits several
 * independent `run_js` calls in one message, they run one after another, and
 * their isolate time adds up instead of overlapping. Nothing in this repository
 * has measured that happening yet.
 */

/**
 * The first thing the model reads when its own code failed.
 *
 * Same device as feat-013's `INCOMPLETE RESULT:` and for the same reason: the
 * JSON body of a failed run looks structurally identical to a successful one,
 * and the field that distinguishes them is one boolean deep inside it.
 */
export const SANDBOX_ERROR_PREFIX = "SANDBOX ERROR:";

/** Said when code ran cleanly but produced nothing anyone can read. */
export const NO_OUTPUT_NOTE =
  "your function returned nothing and printed nothing, so this call produced " +
  "no information. Return a value, or console.log what you want to see.";

const runJsSchema = Type.Object({
  code: Type.String({
    description:
      "JavaScript module source. It must have a default export that is a " +
      "function; that function is called with `input` and its return value is " +
      "sent back to you (it may be async). Standard JavaScript only — no " +
      "TypeScript type annotations, no imports, no require. There is no " +
      "filesystem and no network inside the sandbox: read files with read_file " +
      "and pass what you need through `input`. console.log/warn/error output is " +
      "captured and returned. Each call gets a brand new sandbox, so nothing " +
      "you define survives to the next call.",
  }),
  input: Type.Optional(
    Type.String({
      description:
        "Text handed to your function as its single argument. This is how file " +
        "content gets into the sandbox — pass the string read_file returned " +
        "rather than pasting it into `code`, which avoids escaping mistakes. " +
        "If you need structured data, pass JSON and parse it inside.",
    }),
  ),
});

export function createRunJsTool(
  loader: WorkerLoader,
): AgentTool<typeof runJsSchema, RunJsResult> {
  return {
    name: "run_js",
    executionMode: "sequential",
    label: "run js",
    description:
      "Run JavaScript you write in a fresh, isolated sandbox and get its " +
      "result back. Use it for anything that has to be exact — arithmetic, " +
      "counting, parsing, sorting, aggregating — instead of working it out in " +
      "your head. Write a module with a default-export function; it receives " +
      "the `input` string and whatever it returns comes back to you, along " +
      "with everything it logged. If it throws, you get the error message and " +
      "stack so you can fix the code and run it again.",
    parameters: runJsSchema,
    async execute(_toolCallId, { code, input }) {
      if (code.trim().length === 0) {
        // Tool misuse rather than a sandbox failure: no isolate was created and
        // there is nothing to report from inside one.
        throw new Error("`code` is empty; there is nothing to run");
      }

      const details = await runCode(loader, code, input);

      // Deliberately narrower than `details`: `elapsedMs`, `callsInThisIsolate`
      // and `envKeys` are evidence for us, not information for the model, and
      // they are already persisted in the `events` table through `details`.
      const visible = {
        ok: details.ok,
        ...("result" in details ? { result: details.result } : {}),
        resultType: details.resultType,
        logs: details.logs,
        error: details.error,
        failedAt: details.failedAt,
      };
      const body = JSON.stringify(visible);

      if (!details.ok) {
        const error = details.error;
        const where =
          details.failedAt === "load"
            ? "your code could not be loaded"
            : "your code threw";
        return {
          content: [
            {
              type: "text",
              text:
                `${SANDBOX_ERROR_PREFIX} ${where} — ` +
                `${error?.name ?? "Error"}: ${error?.message ?? "no message"}\n` +
                body,
            },
          ],
          details,
        };
      }

      if (details.resultType === "undefined" && details.logs.length === 0) {
        return {
          content: [{ type: "text", text: `${NO_OUTPUT_NOTE}\n${body}` }],
          details,
        };
      }

      return { content: [{ type: "text", text: body }], details };
    },
  };
}
