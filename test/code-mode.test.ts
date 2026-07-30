import { describe, expect, test } from "bun:test";
import {
  MAIN_MODULE,
  runCode,
  type IsolateRunResult,
  RUNNER_MODULE,
  USER_MODULE,
  type RunJsResult,
  type RunTruncation,
} from "../src/code-mode";
import {
  createRunJsTool,
  INCOMPLETE_PREFIX,
  NO_OUTPUT_NOTE,
  SANDBOX_ERROR_PREFIX,
} from "../src/tools";
import {
  MAX_LOG_LINE_CHARS,
  MAX_LOG_LINES,
  MAX_RESPONSE_BYTES,
  MAX_RESULT_CHARS,
  SANDBOX_CPU_MS,
  SANDBOX_WALL_MS,
} from "../src/exec-limits";
import type { SandboxHost } from "../src/sandbox-host";

/**
 * The loopback binding, for tests that are not about the loopback binding.
 *
 * Since feat-015 `runCode` puts a `Service<SandboxHost>` into the isolate's
 * `env`. The tests in this file are about how the run request is assembled and
 * how the reply is normalised — the fake loader never starts an isolate, so
 * nothing here ever calls `capabilities()`. A sentinel object is therefore more
 * honest than a mock with a body: the tests assert that *this exact value* is
 * what reaches `env.host`, and never that it does anything.
 */
const HOST_SENTINEL = { sentinel: "the loopback binding" } as unknown as
  Service<SandboxHost>;

/**
 * Code mode (feat-014), Durable-Object side.
 *
 * **What these tests can and cannot reach, stated up front because it decides
 * what they are worth.** There is no V8 isolate under `bun test`: the Worker
 * Loader is a Cloudflare binding, so nothing here executes `RUNNER_MODULE`. What
 * *is* testable without a runtime is the half that lives in the Durable Object —
 * how a run request is assembled, how a reply is normalised, and what text the
 * model ends up reading. That is what these cover.
 *
 * The other half — whether `console.log` really survives the isolate boundary,
 * what a syntax error actually reports, whether `envKeys` is empty on real
 * infrastructure — is not simulated here, because a fake that "proves" it would
 * be proving something about the fake. It is measured instead, deployed, through
 * `POST /thread/:id/run`, and the output is in `docs/DECISIONS.md`.
 *
 * So the loader below is honest about being a stand-in: it records exactly what
 * it was handed and replies with whatever the test told it to, and no test in
 * this file claims anything about isolate behaviour.
 */

interface Recorded {
  name: string | null;
  code: Record<string, unknown>;
  body: unknown;
  signal?: AbortSignal;
}

/**
 * A Worker Loader that records the request and answers with a fixed payload.
 *
 * `reply` is what the isolate would have returned; `throwOnFetch` is what the
 * runtime does when the module never loads at all.
 */
function fakeLoader(options: {
  reply?: unknown;
  rawBody?: string;
  throwOnFetch?: Error;
  status?: number;
}): { loader: WorkerLoader; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const loader = {
    get(name: string | null, getCode: () => any) {
      const code = getCode();
      return {
        getEntrypoint() {
          return {
            async fetch(
              _url: string,
              init: { body?: string; signal?: AbortSignal },
            ) {
              calls.push({
                name,
                code,
                body: init?.body === undefined ? undefined : JSON.parse(init.body),
                signal: init?.signal,
              });
              if (options.throwOnFetch) throw options.throwOnFetch;
              return new Response(
                options.rawBody ?? JSON.stringify(options.reply ?? {}),
                {
                  status: options.status ?? 200,
                  headers: { "content-type": "application/json" },
                },
              );
            },
          };
        },
      };
    },
  } as unknown as WorkerLoader;
  return { loader, calls };
}

/** A well-formed isolate reply, so each test can vary one field. */
function isolateReply(over: Record<string, unknown> = {}): unknown {
  return {
    ok: true,
    resultType: "number",
    result: 42,
    logs: [],
    error: null,
    failedAt: null,
    callsInThisIsolate: 1,
    envKeys: [],
    ...over,
  };
}

async function run(
  options: Parameters<typeof fakeLoader>[0],
  code = "export default () => 42;",
  input?: string,
): Promise<{ result: IsolateRunResult; calls: Recorded[] }> {
  const { loader, calls } = fakeLoader(options);
  return { result: await runCode(loader, code, input, HOST_SENTINEL), calls };
}

describe("how the isolate is asked to run", () => {
  test("the model's source is its own module, never spliced into the harness", async () => {
    // Two modules rather than one concatenated blob. This is what keeps the
    // line numbers in a stack trace pointing at the model's own code, and what
    // stops a syntax error in the model's source from taking the reporting
    // harness down with it.
    const code = "export default () => 42; /* marker-8f13 */";
    const { calls } = await run({ reply: isolateReply() }, code);

    expect(calls).toHaveLength(1);
    const modules = calls[0]!.code.modules as Record<string, string>;
    expect(Object.keys(modules).sort()).toEqual([MAIN_MODULE, USER_MODULE].sort());
    expect(modules[USER_MODULE]).toBe(code);
    expect(modules[MAIN_MODULE]).toBe(RUNNER_MODULE);
    expect(calls[0]!.code.mainModule).toBe(MAIN_MODULE);
    // The harness is a fixed literal in this repository, so what runs around
    // the model's code is auditable and does not vary per call: nothing the
    // model wrote appears anywhere except in its own module.
    expect(RUNNER_MODULE).not.toContain("marker-8f13");
  });

  test("the isolate is fresh, unnamed, and holds exactly one loopback binding", async () => {
    // Three separate claims, all of them load-bearing:
    //   name null     -> not cached, so "a fresh isolate per call" stays true
    //   env           -> feat-015: one key, `host`, and nothing else
    //   outbound null -> no bare network; ctx.http is the only route out
    const { loader, calls } = fakeLoader({ reply: isolateReply() });
    await runCode(loader, "export default () => 42;", undefined, HOST_SENTINEL);

    expect(calls[0]!.name).toBeNull();
    expect(calls[0]!.code.globalOutbound).toBeNull();

    // **The failure mode of this test is a sandbox that was handed something.**
    // One key, and its value is the binding the Durable Object passed in — not
    // a copy, not a wrapper, and nothing alongside it. A binding, a secret or
    // anything else reaching the isolate shows up here as a second key.
    const env = calls[0]!.code.env as Record<string, unknown>;
    expect(Object.keys(env)).toEqual(["host"]);
    expect(env.host).toBe(HOST_SENTINEL);
  });

  test("input crosses the boundary as data in the request body", async () => {
    // Not in `env`, and not interpolated into the source. Both alternatives
    // would put caller-supplied text somewhere it could change the meaning of
    // the program instead of being an argument to it.
    const { calls } = await run(
      { reply: isolateReply() },
      "export default (t) => t.length;",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the `${d}` is the point — this input must reach the isolate as characters, and a template literal here would evaluate it and delete the test.
      "a\"b`c${d}\n",
    );

    // biome-ignore lint/suspicious/noTemplateCurlyInString: same, on the expected side.
    expect(calls[0]!.body).toEqual({ input: 'a"b`c${d}\n' });
    const modules = calls[0]!.code.modules as Record<string, string>;
    expect(modules[USER_MODULE]).not.toContain("a\"b");
    expect(JSON.stringify(calls[0]!.code.env)).not.toContain("a\"b");
  });

  test("no input at all is not the same as an empty one", async () => {
    const { calls } = await run({ reply: isolateReply() });
    expect(calls[0]!.body).toEqual({});
  });
});

describe("what comes back", () => {
  test("a successful run is reported with its result and its timing", async () => {
    const { result } = await run({
      reply: isolateReply({ result: 7, resultType: "number" }),
    });

    expect(result.ok).toBe(true);
    expect(result.result).toBe(7);
    expect(result.resultType).toBe("number");
    expect(result.failedAt).toBeNull();
    expect(result.error).toBeNull();
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  test("the freshness and empty-env probes are carried on every run", async () => {
    // feat-002 and feat-003 established these once each. Carrying them per call
    // means the claim is re-established by every execution the eval suite makes
    // rather than by a measurement taken on one day.
    const { result } = await run({
      reply: isolateReply({ callsInThisIsolate: 1, envKeys: [] }),
    });

    expect(result.callsInThisIsolate).toBe(1);
    expect(result.envKeys).toEqual([]);
  });

  test("logs come through in order, whatever the run did afterwards", async () => {
    const logs = [
      { level: "log", text: "parsed 120 rows" },
      { level: "warn", text: "row 4 was NaN" },
    ];
    const { result } = await run({
      reply: isolateReply({ ok: false, logs, error: { name: "TypeError", message: "x is not a function", stack: "user.js:3" }, failedAt: "run" }),
    });

    // The whole reason `run_js` does not throw: a failed run's logs are the
    // most actionable thing it produces, and a thrown tool error discards them.
    expect(result.logs).toEqual(logs);
    expect(result.ok).toBe(false);
    expect(result.error?.message).toBe("x is not a function");
  });

  test("a reply missing fields is normalised rather than trusted", async () => {
    // `user.js` is model-written, so the isolate can fail in ways that do not
    // produce our payload at all. Defaulting `ok` to false is the safe
    // direction: an unreadable reply must never read as a success.
    const { result } = await run({ reply: { nonsense: true } });

    expect(result.ok).toBe(false);
    expect(result.logs).toEqual([]);
    expect(result.envKeys).toEqual([]);
    expect(result.callsInThisIsolate).toBe(0);
    expect(result.resultType).toBe("undefined");
  });

  test("a returned `undefined` is absent, not null — the difference is real", async () => {
    // `null` is a value a function can deliberately return. A missing `result`
    // key is "it returned nothing", and `resultType` says which happened.
    const { result } = await run({
      reply: isolateReply({ result: undefined, resultType: "undefined" }),
    });

    expect("result" in result).toBe(false);
    expect(result.resultType).toBe("undefined");
  });

  test("a null result survives as null", async () => {
    const { result } = await run({
      reply: isolateReply({ result: null, resultType: "object" }),
    });

    expect("result" in result).toBe(true);
    expect(result.result).toBeNull();
  });

  test("a loader that throws becomes a load failure, not a thrown turn", async () => {
    // Where a module that does not parse lands. `runCode` never throws: the
    // caller is a tool whose job is to hand the model something it can fix.
    const { result } = await run({
      throwOnFetch: new SyntaxError("Unexpected token '}'"),
    });

    expect(result.ok).toBe(false);
    expect(result.failedAt).toBe("load");
    expect(result.error?.name).toBe("SyntaxError");
    expect(result.error?.message).toBe("Unexpected token '}'");
    expect(result.logs).toEqual([]);
  });
});

/**
 * The Durable Object's `runSandbox`, stood in for.
 *
 * `createRunJsTool` takes a run function since feat-015, not a `WorkerLoader`,
 * so the fake loader is reached through this. `hostLog` is `[]` because the
 * `ctx.log` rows live in the DO's SQLite and only the DO can read them — that
 * is the whole reason `runCode` returns an `IsolateRunResult` and the DO is what
 * completes a `RunJsResult`.
 */
function runViaLoader(loader: WorkerLoader) {
  return async (code: string, input?: string): Promise<RunJsResult> => ({
    ...(await runCode(loader, code, input, HOST_SENTINEL)),
    hostLog: [],
  });
}

describe("what the model reads", () => {
  async function callTool(
    options: Parameters<typeof fakeLoader>[0],
    args: { code: string; input?: string },
  ): Promise<{ text: string; details: RunJsResult }> {
    const { loader } = fakeLoader(options);
    const result = await createRunJsTool(runViaLoader(loader)).execute(
      "call-1",
      args as never,
    );
    const first = result.content[0];
    return {
      text: first !== undefined && first.type === "text" ? first.text : "",
      details: result.details,
    };
  }

  test("a success is bare JSON with no warning bolted onto it", async () => {
    const { text } = await callTool(
      { reply: isolateReply({ result: 8189.44, resultType: "number" }) },
      { code: "export default () => 8189.44;" },
    );

    expect(text.startsWith("{")).toBe(true);
    expect(text).not.toContain(SANDBOX_ERROR_PREFIX);
    expect(JSON.parse(text)).toMatchObject({ ok: true, result: 8189.44 });
  });

  test("a failure is shouted before it is serialised", async () => {
    const { text } = await callTool(
      {
        reply: isolateReply({
          ok: false,
          failedAt: "run",
          result: undefined,
          resultType: "undefined",
          error: { name: "TypeError", message: "rows.reduce is not a function", stack: "at user.js:4" },
          logs: [{ level: "log", text: "got 0 rows" }],
        }),
      },
      { code: "export default () => rows.reduce();" },
    );

    // Named, not merely flagged: the JSON body of a failed run looks
    // structurally identical to a successful one.
    expect(text.startsWith(SANDBOX_ERROR_PREFIX)).toBe(true);
    expect(text).toContain("your code threw");
    expect(text).toContain("TypeError: rows.reduce is not a function");
    // And the logs are still there, which is the whole reason this is a
    // returned result rather than a thrown error.
    expect(text).toContain("got 0 rows");
  });

  test("a load failure says so, because it means something different", async () => {
    const { text } = await callTool(
      { throwOnFetch: new SyntaxError("Unexpected end of input") },
      { code: "export default () => {" },
    );

    expect(text).toContain("your code could not be loaded");
    expect(text).toContain("SyntaxError");
  });

  test("a run that produced nothing is told so rather than looking successful", async () => {
    const { text } = await callTool(
      { reply: isolateReply({ result: undefined, resultType: "undefined", logs: [] }) },
      { code: "export default () => { const x = 1; };" },
    );

    expect(text.startsWith(NO_OUTPUT_NOTE)).toBe(true);
  });

  test("logs alone are output, so they get no complaint", async () => {
    const { text } = await callTool(
      {
        reply: isolateReply({
          result: undefined,
          resultType: "undefined",
          logs: [{ level: "log", text: "8189.44" }],
        }),
      },
      { code: "export default () => { console.log(8189.44); };" },
    );

    expect(text.startsWith("{")).toBe(true);
    expect(text).toContain("8189.44");
  });

  test("the evidence fields are recorded but not spent on the model's context", async () => {
    const { text, details } = await callTool(
      { reply: isolateReply({ callsInThisIsolate: 1, envKeys: [] }) },
      { code: "export default () => 42;" },
    );

    // `details` is what lands in the events table; `text` is what costs tokens.
    expect(details.callsInThisIsolate).toBe(1);
    expect(details.envKeys).toEqual([]);
    expect(details.elapsedMs).toBeGreaterThanOrEqual(0);
    const visible = JSON.parse(text);
    expect(visible.callsInThisIsolate).toBeUndefined();
    expect(visible.envKeys).toBeUndefined();
    expect(visible.elapsedMs).toBeUndefined();
  });

  test("empty code throws instead of creating an isolate to run nothing", async () => {
    // Tool misuse, not a sandbox failure — and a billable Dynamic Worker not
    // created is the practical half of the distinction.
    const { loader, calls } = fakeLoader({ reply: isolateReply() });
    await expect(
      createRunJsTool(runViaLoader(loader)).execute(
        "call-1",
        { code: "   \n" } as never,
      ),
    ).rejects.toThrow("`code` is empty");
    expect(calls).toHaveLength(0);
  });
});

describe("the harness that runs inside the isolate", () => {
  // It cannot be executed here, so what is asserted is only what can be
  // asserted honestly from the source: the properties it must structurally
  // have. Its behaviour is measured deployed.

  test("console is captured before the model's module is imported", () => {
    // Ordering matters: a `console.log` at the top level of the model's module
    // runs during the import, so the shim has to already be installed. It is,
    // because it is at the harness's module scope and the import is dynamic.
    const shim = RUNNER_MODULE.indexOf("globalThis.console[level]");
    const importUser = RUNNER_MODULE.indexOf('import("./user.js")');
    expect(shim).toBeGreaterThan(-1);
    expect(importUser).toBeGreaterThan(shim);
  });

  test("it captures every console level a model is likely to reach for", () => {
    for (const level of ["log", "info", "warn", "error", "debug"]) {
      expect(RUNNER_MODULE).toContain(`"${level}"`);
    }
  });

  test("the harness reports the isolate's own env rather than assuming it", () => {
    expect(RUNNER_MODULE).toContain("Object.keys(env ?? {})");
  });

  test("it checks for the serialization failure that does not announce itself", () => {
    // A cycle throws and a function returns `undefined`, so both are caught by
    // ordinary means. A `Map` serializes cleanly to `{}` — measured deployed:
    // `new Map([["a", 1]])` came back as ok:true, result:{} before this check
    // existed. The three branches are asserted structurally here because they
    // cannot be executed here; their behaviour is in docs/DECISIONS.md.
    expect(RUNNER_MODULE).toContain('text === "{}"');
    expect(RUNNER_MODULE).toContain("Object.getPrototypeOf(result)");
    expect(RUNNER_MODULE).toContain("text === undefined");
  });
});

/**
 * feat-016 — execution limits.
 *
 * The same division of labour as the rest of this file, and it matters more
 * here than anywhere else: **whether a limit actually stops an isolate is not
 * testable under `bun test`**, because there is no isolate. A fake loader that
 * "times out" would be a fake timing itself out.
 *
 * So these cover only the Durable-Object half, which is nonetheless the half
 * that was wrong: that the limits are declared where they have to be declared,
 * that a limit failure is classified as a limit and not as a load failure, that
 * an error which is *not* a limit keeps its old reading, and that `complete`
 * means what feat-012 made it mean.
 *
 * What a running isolate does about any of it — that `while (true) {}` is
 * killed, that a yielding loop is not killed by the CPU limit, what the wall
 * clock does to an isolate that is still running — is measured deployed and
 * pasted in `docs/evidence/feat-016.md`.
 */
describe("the limits are declared where the platform can enforce them", () => {
  test("the loaded worker carries a CPU ceiling this repository chose", async () => {
    // Not inherited. The platform's own ceiling was measured at ~34.5 s on this
    // deployment, but it is undocumented and free to move; this one is in the
    // repository beside the reason for its value.
    const { calls } = await run({ reply: isolateReply() });

    expect(calls[0]!.code.limits).toEqual({ cpuMs: SANDBOX_CPU_MS });
  });

  test("the wall clock rides on the fetch, not on a differenced clock", async () => {
    // The distinction this asserts is the whole of feat-016's first constraint.
    // A Workers `Date.now()` advances only on I/O — on a deployed run the
    // platform killed after ~34.5 s of real time, this field read 8 ms — so a
    // deadline computed by subtracting two readings would fire on exactly the
    // runs it exists for, which is to say never.
    const { calls } = await run({ reply: isolateReply() });

    expect(calls[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]!.signal!.aborted).toBe(false);
  });
});

describe("a limit failure says it was a limit", () => {
  test("the CPU kill is no longer reported as a failure to load", async () => {
    // The measured regression this fixes: the runtime throws
    // `Worker exceeded CPU time limit.` into the Durable Object at the same
    // place an unparseable module lands, so a model whose code had run for
    // thirty-four seconds was told its code could not be loaded.
    const { result } = await run({
      throwOnFetch: new Error("Worker exceeded CPU time limit."),
    });

    expect(result.ok).toBe(false);
    expect(result.failedAt).toBe("limit");
    expect(result.failedAt).not.toBe("load");
    expect(result.limit).toEqual({
      kind: "cpu",
      limit: SANDBOX_CPU_MS,
      enforcedBy: "platform",
    });
    // The platform's own words are kept; the advice is added, not substituted.
    expect(result.error?.message).toContain("Worker exceeded CPU time limit.");
    expect(result.error?.message).toContain("loop that never ends");
  });

  test("the wall clock is reported as the Durable Object's, not the platform's", async () => {
    const timeout = new Error("The operation timed out.");
    timeout.name = "TimeoutError";
    const { result } = await run({ throwOnFetch: timeout });

    expect(result.failedAt).toBe("limit");
    expect(result.limit).toEqual({
      kind: "wall-clock",
      limit: SANDBOX_WALL_MS,
      enforcedBy: "durable-object",
    });
    // `enforcedBy` is the honest field: only the runtime can stop an isolate
    // that is not yielding, and this one is not the runtime.
    expect(result.limit!.enforcedBy).toBe("durable-object");
  });

  test("CONTROL: an ordinary failure is still a load failure and claims no limit", async () => {
    // The direction that makes the two tests above worth anything. A classifier
    // that answered "limit" to everything would pass them both.
    const { result } = await run({
      throwOnFetch: new SyntaxError("Unexpected token '}'"),
    });

    expect(result.failedAt).toBe("load");
    expect(result.limit).toBeNull();
    expect(result.error?.message).toBe("Unexpected token '}'");
  });
});

describe("a capped result is never mistakable for a complete one", () => {
  test("CONTROL: an ordinary run is complete and carries nothing to explain", async () => {
    // The cap must not trip below itself. A `complete` that is always false is
    // indistinguishable from one that works.
    const { result } = await run({ reply: isolateReply() });

    expect(result.complete).toBe(true);
    expect(result.truncated).toEqual([]);
    expect(result.resultPreview).toBeUndefined();
  });

  test("what the isolate cut is carried through, and `complete` follows from it", async () => {
    const cut: RunTruncation[] = [{ what: "log-lines", limit: 200, had: 5000 }];
    const { result } = await run({
      reply: isolateReply({ truncated: cut }),
    });

    expect(result.truncated).toEqual(cut);
    // Exactly feat-012's rule, one field instead of two: `complete` is
    // `truncated.length === 0` and is not set independently of it.
    expect(result.complete).toBe(false);
  });

  test("an over-sized value comes back as a labelled prefix, never as a partial value", async () => {
    const { result } = await run({
      reply: isolateReply({
        result: undefined,
        resultPreview: '{"rows":[1,2,3',
        truncated: [{ what: "result", limit: MAX_RESULT_CHARS, had: 900_000 }],
      }),
    });

    // The value is absent rather than truncated: JSON cut at an arbitrary
    // offset is not a smaller value, it is a broken one.
    expect("result" in result).toBe(false);
    expect(result.resultPreview).toBe('{"rows":[1,2,3');
    expect(result.complete).toBe(false);
  });

  test("a reply too large to read is a limit failure, not a parse crash", async () => {
    // The outer bound, and the reason it exists: the harness that applies the
    // inner caps shares `globalThis` with model-written code, so its output is
    // not something this side gets to assume the size of.
    const { result } = await run({
      rawBody: `{"ok":true,"pad":"${"x".repeat(MAX_RESPONSE_BYTES + 1000)}"}`,
    });

    expect(result.ok).toBe(false);
    expect(result.failedAt).toBe("limit");
    expect(result.limit?.kind).toBe("response-bytes");
    expect(result.limit?.enforcedBy).toBe("durable-object");
    expect(result.error?.name).toBe("OutputTooLarge");
    expect(result.complete).toBe(false);
    expect(result.truncated[0]!.what).toBe("response-bytes");
  });
});

describe("what the model reads about a limit", () => {
  async function callTool(
    options: Parameters<typeof fakeLoader>[0],
  ): Promise<{ text: string; details: RunJsResult }> {
    const { loader } = fakeLoader(options);
    const result = await createRunJsTool(runViaLoader(loader)).execute(
      "call-1",
      { code: "export default () => 1;" } as never,
    );
    const first = result.content[0];
    return {
      text: first && first.type === "text" ? first.text : "",
      details: result.details as RunJsResult,
    };
  }

  test("a CPU kill is shouted, named as a limit, and told what to do", async () => {
    const { text } = await callTool({
      throwOnFetch: new Error("Worker exceeded CPU time limit."),
    });

    expect(text.startsWith(SANDBOX_ERROR_PREFIX)).toBe(true);
    expect(text).toContain("your code hit an execution limit");
    expect(text).not.toContain("your code could not be loaded");
  });

  test("a truncated but successful run is INCOMPLETE, not an error", async () => {
    // It is not a failure — the code was right and the output was too big — and
    // it must not read as a whole answer either. Same prefix as feat-013's file
    // tools, deliberately: one convention in this repository, not two.
    const { text, details } = await callTool({
      reply: isolateReply({
        truncated: [{ what: "log-lines", limit: 200, had: 5000 }],
      }),
    });

    expect(text.startsWith(INCOMPLETE_PREFIX)).toBe(true);
    expect(text).not.toContain(SANDBOX_ERROR_PREFIX);
    expect(details.ok).toBe(true);
    // The numbers are the point: "you printed 5000 lines and 200 came back" is
    // actionable where "output was truncated" is only a reason to retry.
    expect(text).toContain("5000");
    expect(text).toContain("200");
  });

  test("CONTROL: a complete run gets no warning bolted onto it", async () => {
    const { text } = await callTool({ reply: isolateReply() });

    expect(text.startsWith(INCOMPLETE_PREFIX)).toBe(false);
    expect(text.startsWith(SANDBOX_ERROR_PREFIX)).toBe(false);
    expect(JSON.parse(text).complete).toBe(true);
  });
});

describe("the caps the isolate applies to itself", () => {
  // Structural, for the reason stated at the top of this file: `RUNNER_MODULE`
  // does not execute here. What it does under a real isolate is in
  // `docs/evidence/feat-016.md`, measured deployed.

  test("every cap is compiled into the harness rather than trusted to the caller", () => {
    expect(RUNNER_MODULE).toContain(`const MAX_LOG_LINES = ${MAX_LOG_LINES};`);
    expect(RUNNER_MODULE).toContain(
      `const MAX_LOG_LINE_CHARS = ${MAX_LOG_LINE_CHARS};`,
    );
    expect(RUNNER_MODULE).toContain(`const MAX_RESULT_CHARS = ${MAX_RESULT_CHARS};`);
  });

  test("dropped lines are counted, not merely dropped", () => {
    // "You printed 200 lines" and "you printed 5 000 and were shown 200" are
    // different facts, and only one of them is true.
    expect(RUNNER_MODULE).toContain("logLinesDropped++");
    expect(RUNNER_MODULE).toContain("logLineCharsCut++");
    expect(RUNNER_MODULE).toContain("longestLogLine");
  });

  test("the over-sized result is replaced by a preview, and never sent as itself", () => {
    expect(RUNNER_MODULE).toContain("payload.resultPreview = text.slice(0, MAX_RESULT_CHARS)");
    // The guard comes before `payload.result = result`, or an over-sized value
    // would be attached and the cap would be decorative.
    const guard = RUNNER_MODULE.indexOf("text.length > MAX_RESULT_CHARS");
    const attach = RUNNER_MODULE.indexOf("payload.result = result");
    expect(guard).toBeGreaterThan(-1);
    expect(attach).toBeGreaterThan(guard);
  });
});
