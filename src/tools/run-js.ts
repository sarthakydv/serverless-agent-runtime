import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { type Arm, DEFAULT_ARM } from "../arm";
import type { RunJsResult } from "../code-mode";
import { INCOMPLETE_PREFIX } from "./files";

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
 * - **feat-015 has made it mandatory.** `ctx.fs` is now real, so `run_js` is a
 *   mutator of the same `FileStore` the file tools race over. What was a
 *   forward-looking choice in feat-014 is load-bearing from this feature on.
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

/**
 * Turn feat-016's `truncated` rows into the sentence that precedes the body.
 *
 * One sentence per cap reached, each naming what was cut, what the cap is and
 * what was actually there — because "your output was truncated" tells a model to
 * try again, and "you printed 5 000 lines and 200 came back" tells it what to
 * change. The numbers are the whole value of the field.
 */
function describeCuts(details: RunJsResult): string {
  return details.truncated
    .map((cut) => {
      switch (cut.what) {
        case "result":
          return (
            `your returned value is ${cut.had} characters of JSON, over the ` +
            `${cut.limit}-character limit, so it was NOT returned — ` +
            "`resultPreview` is its first " +
            `${cut.limit} characters and nothing more. Return a summary, or ` +
            "write the whole thing to a file with ctx.fs.write and return the path."
          );
        case "log-lines":
          return (
            `you printed ${cut.had} console lines and only the first ` +
            `${cut.limit} came back; the rest were dropped.`
          );
        case "log-line-chars":
          return (
            `at least one console line was ${cut.had} characters and was cut ` +
            `to ${cut.limit}.`
          );
        case "response-bytes":
          return (
            `the sandbox's whole reply was over ${cut.limit} bytes and could ` +
            "not be read."
          );
        default:
          return "part of this result was cut.";
      }
    })
    .join(" ");
}

/** Said when code ran cleanly but produced nothing anyone can read. */
export const NO_OUTPUT_NOTE =
  "your function returned nothing and printed nothing, so this call produced " +
  "no information. Return a value, or console.log what you want to see.";

/**
 * feat-019 — how the two arms' copies of this tool differ, and how little.
 *
 * Arm B is `run_js` alone, so this tool's own text is the whole of what arm B
 * is told about its surface. If arm B loses because *this string* is worse than
 * arm A's seven file-tool descriptions put together, the headline is an
 * artefact of this file rather than a fact about tool surfaces.
 *
 * So the two copies are built from the same constants and differ in exactly
 * two clauses, each of which would be **false** in the other arm:
 *
 * - `CTX_FS_PHRASE` — arm A can say "the same filesystem the file tools use",
 *   because arm A has file tools. Arm B cannot.
 * - `SURFACE_SENTENCE` — arm A says what else `run_js` is good for alongside
 *   the file tools; arm B says that there are none.
 *
 * Everything else — the whole `ctx.fs` / `ctx.http` / `ctx.log` contract, the
 * await rule, the freshness rule, the `input` parameter — is one shared string
 * and is byte-identical across arms. `test/arm.test.ts` asserts that, so the
 * two descriptions cannot drift apart in a later edit without a test failing.
 */
const CTX_FS_PHRASE: Record<Arm, string> = {
  tools: "`ctx` gives you the same filesystem the file tools use: ",
  code: "`ctx` gives you this thread's filesystem: ",
};

/** Shared, and identical in both arms. The contract, not the framing. */
const CODE_PARAM_BODY =
  "`await ctx.fs.read(path)` returns the " +
  "text or null, `await ctx.fs.write(path, text)`, `await " +
  "ctx.fs.list(dir)`, `await ctx.fs.remove(path)`. `await " +
  "ctx.http.fetch(url)` does a GET, but only to allow-listed origins and it " +
  "will throw for anything else. `await ctx.log.info(...)` (also .warn and " +
  ".error) writes a line into the server's log. EVERY ctx call is " +
  "asynchronous and you must await it — work you do not await is discarded " +
  "when your function returns, with no error. Plain `fetch()` does not work " +
  "— use ctx.http. console.log/warn/error output is captured and returned. " +
  "Each call gets a brand new sandbox, so nothing you define survives to " +
  "the next call, but files written through ctx.fs do.";

const CODE_PARAM_HEAD =
  "JavaScript module source. It must have a default export that is a " +
  "function; it is called as fn(input, ctx) and its return value is sent " +
  "back to you (it may be async). Standard JavaScript only — no TypeScript " +
  "type annotations, no imports, no require. ";

const INPUT_PARAM_DESCRIPTION =
  "Text handed to your function as its first argument. Useful for data " +
  "that is not in a file, or for passing a string you already read " +
  "rather than pasting it into `code`, which avoids escaping mistakes. " +
  "If you need structured data, pass JSON and parse it inside.";

function runJsSchemaFor(arm: Arm) {
  return Type.Object({
    code: Type.String({
      description: CODE_PARAM_HEAD + CTX_FS_PHRASE[arm] + CODE_PARAM_BODY,
    }),
    input: Type.Optional(Type.String({ description: INPUT_PARAM_DESCRIPTION })),
  });
}

type RunJsSchema = ReturnType<typeof runJsSchemaFor>;

/** The one sentence in the tool description that names the rest of the arm. */
const SURFACE_SENTENCE: Record<Arm, string> = {
  tools:
    "Use it for anything that has to be exact — arithmetic, counting, " +
    "parsing, sorting, aggregating — instead of working it out in your head, " +
    "and for file work that would take several tool calls. ",
  code:
    "Use it for anything that has to be exact — arithmetic, counting, " +
    "parsing, sorting, aggregating — instead of working it out in your head, " +
    "and for every file operation, because it is the only tool you have. ",
};

const CTX_FS_LINE: Record<Arm, string> = {
  tools:
    "`ctx.fs` is this thread's filesystem — the same files the file tools " +
    "see. ",
  code:
    "`ctx.fs` is this thread's filesystem and the only way to reach it — " +
    "there is no read, write, search or delete tool. ",
};

/** Shared, and identical in both arms. */
const DESCRIPTION_OPEN =
  "Run JavaScript you write in a fresh, isolated sandbox and get its " +
  "result back. ";
const DESCRIPTION_MIDDLE =
  "Write a module with a default-export function; it is called as " +
  "fn(input, ctx) and whatever it returns comes back to you, along with " +
  "everything it logged. ";
const DESCRIPTION_CLOSE =
  "If it throws, you get the error message and stack so you can fix the code " +
  "and run it again.";

function descriptionFor(arm: Arm): string {
  return (
    DESCRIPTION_OPEN +
    SURFACE_SENTENCE[arm] +
    DESCRIPTION_MIDDLE +
    CTX_FS_LINE[arm] +
    DESCRIPTION_CLOSE
  );
}

export {
  CODE_PARAM_BODY,
  CODE_PARAM_HEAD,
  descriptionFor,
  DESCRIPTION_CLOSE,
  DESCRIPTION_MIDDLE,
  DESCRIPTION_OPEN,
  INPUT_PARAM_DESCRIPTION,
  runJsSchemaFor,
};

/**
 * `runSandbox` is the Durable Object's own method, passed in rather than
 * reached for.
 *
 * feat-015 changed what this parameter is, and the change is worth noticing:
 * feat-014 handed this factory the raw `WorkerLoader` binding, so the tool layer
 * held a Cloudflare binding. It no longer does. Creating the isolate, binding
 * the tenant, and reading back the `ctx.log` rows all happen inside the DO now,
 * and this module holds a function. One less place a binding lives is one less
 * place it can be handed somewhere.
 */
export function createRunJsTool(
  runSandbox: (code: string, input?: string) => Promise<RunJsResult>,
  arm: Arm = DEFAULT_ARM,
): AgentTool<RunJsSchema, RunJsResult> {
  return {
    name: "run_js",
    executionMode: "sequential",
    label: "run js",
    description: descriptionFor(arm),
    parameters: runJsSchemaFor(arm),
    async execute(_toolCallId, { code, input }) {
      if (code.trim().length === 0) {
        // Tool misuse rather than a sandbox failure: no isolate was created and
        // there is nothing to report from inside one.
        throw new Error("`code` is empty; there is nothing to run");
      }

      const details = await runSandbox(code, input);

      // Deliberately narrower than `details`: `elapsedMs`, `callsInThisIsolate`
      // and `envKeys` are evidence for us, not information for the model, and
      // they are already persisted in the `events` table through `details`.
      // `hostLog` is the exception — the model wrote those lines and should be
      // able to read them back — and it is omitted when empty so a model that
      // never used `ctx.log` is not shown an empty field to wonder about.
      const visible = {
        ok: details.ok,
        ...("result" in details ? { result: details.result } : {}),
        ...(details.resultPreview !== undefined
          ? { resultPreview: details.resultPreview }
          : {}),
        resultType: details.resultType,
        logs: details.logs,
        ...(details.hostLog.length > 0 ? { hostLog: details.hostLog } : {}),
        error: details.error,
        failedAt: details.failedAt,
        // feat-016, and the pair is deliberate. `complete` is the boolean a
        // model can branch on without reading anything else; `truncated` is only
        // carried when there is something to say, so a complete result is not
        // padded with an empty field to interpret.
        complete: details.complete,
        ...(details.truncated.length > 0 ? { truncated: details.truncated } : {}),
      };
      const body = JSON.stringify(visible);

      // A run cut short by a cap still succeeded — the code was right, the
      // output was too big — so it is not an error, but it must not read as a
      // whole answer either. feat-013's device again, for the same reason
      // `grep` uses it: the field that says so is one boolean deep inside a
      // body that otherwise looks exactly like a complete one.
      if (details.ok && !details.complete) {
        return {
          content: [
            { type: "text", text: `${INCOMPLETE_PREFIX} ${describeCuts(details)}\n${body}` },
          ],
          details,
        };
      }

      if (!details.ok) {
        const error = details.error;
        const where =
          details.failedAt === "limit"
            ? "your code hit an execution limit"
            : details.failedAt === "load"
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

      if (
        details.resultType === "undefined" &&
        details.logs.length === 0 &&
        details.hostLog.length === 0
      ) {
        return {
          content: [{ type: "text", text: `${NO_OUTPUT_NOTE}\n${body}` }],
          details,
        };
      }

      return { content: [{ type: "text", text: body }], details };
    },
  };
}
