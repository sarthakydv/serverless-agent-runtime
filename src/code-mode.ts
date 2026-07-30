/**
 * Code mode (feat-014): model-written source, one fresh V8 isolate per call.
 *
 * `src/isolate.ts` proved the Worker Loader works with a source string this
 * repository wrote. This file is the same mechanism with the string coming from
 * a language model, which changes three things and only three:
 *
 * 1. **The source can be wrong.** A hand-written literal parses; model output
 *    may not. So a load failure has to become a *result* the model can read,
 *    not an exception that kills the turn.
 * 2. **The isolate has to report what happened inside it.** `console.log` is
 *    how a model debugs, and a runtime error's message and stack are how it
 *    fixes its own code. Both have to cross the isolate boundary as data —
 *    there is no shared console, no shared stack, and nothing else survives the
 *    isolate being discarded.
 * 3. **The value it returns has to survive JSON.** The boundary is an HTTP
 *    response, so a `Map`, a `BigInt` or a cycle is a failure mode, and it is
 *    one the model can fix if it is told precisely.
 *
 * ## What the sandbox gets, and what it does not
 *
 * `env: {}` and `globalOutbound: null`. The isolate is handed no bindings, no
 * secrets and no network. **It has no filesystem either** — `ctx.fs`, `ctx.http`
 * and `ctx.log` are feat-015's capability stubs and are deliberately not built
 * here, so in this feature the model moves data in and out itself: `read_file`
 * to get the bytes, `input` to hand them to the sandbox, the return value to get
 * an answer back. That is a real limit of feat-014 and it is written down rather
 * than worked around.
 *
 * ## Two modules, not one
 *
 * The model's source is loaded as its own module (`user.js`) and imported by a
 * harness module (`main.js`). Concatenating them would have been simpler and is
 * wrong for two reasons: the model's line numbers would be shifted by however
 * many lines the harness happens to have, so every stack trace would point at
 * the wrong line; and a syntax error anywhere in the model's code would take
 * the harness down with it, leaving nothing able to report the failure.
 */

/** One captured `console` call from inside the isolate. */
export interface RunLog {
  /** `log`, `info`, `warn`, `error` or `debug`. */
  level: string;
  /** The arguments, rendered and joined by a space, as a console would. */
  text: string;
}

/** A failure, described so the model can act on it. */
export interface RunError {
  name: string;
  message: string;
  /** The isolate's own stack, when there was one. */
  stack: string | null;
}

/** Where a run failed. `null` when it did not. */
export type RunPhase = "load" | "run" | null;

/**
 * What one `run_js` execution produced.
 *
 * `callsInThisIsolate` and `envKeys` are the same two probes feat-002 and
 * feat-003 used, carried on **every** execution rather than in a one-off spike.
 * They cost nothing and they mean that "a fresh isolate per call, with no
 * bindings" is re-established by every single run instead of by one measurement
 * taken once. Both live in the tool's `details`, so they land in the `events`
 * table without spending the model's context.
 */
export interface RunJsResult {
  ok: boolean;
  /**
   * What the model's function returned, after a JSON round trip. Absent when it
   * returned nothing, or when the run failed.
   */
  result?: unknown;
  /** `typeof` the returned value, taken inside the isolate before serializing. */
  resultType: string;
  logs: RunLog[];
  error: RunError | null;
  failedAt: RunPhase;
  /** Wall clock from `LOADER.get()` to the parsed response, measured in the DO. */
  elapsedMs: number;
  /**
   * Invocations counted against the isolate's own `globalThis`. Must be 1 —
   * a 2 would mean an isolate was reused and "fresh per call" is not true.
   */
  callsInThisIsolate: number;
  /** Keys of the isolate's `env`. Must be empty. */
  envKeys: string[];
}

/** The module map key the model's source is loaded under. */
export const USER_MODULE = "user.js";

/** The module map key of the harness that imports it. */
export const MAIN_MODULE = "main.js";

/**
 * The harness that runs inside the isolate.
 *
 * It is a string in this repository's source, so it is fixed and auditable; the
 * only thing that varies per call is `user.js`. Read it as the contract the
 * model's function is executed against.
 *
 * Notes on things that look like details and are not:
 *
 * - The `console` methods are replaced at module scope, which is evaluated
 *   before the dynamic `import()` below. So a `console.log` at the top level of
 *   the model's module is captured too, not just ones inside its function.
 * - `phase` is set to `"run"` only after the import resolves, which is what
 *   lets a syntax error be reported as a *load* failure and a thrown exception
 *   as a *run* failure. The model needs to tell those apart: one means "your
 *   code does not parse", the other means "your code parsed and then broke".
 * - The return value is probed with `JSON.stringify` before it is put in the
 *   payload, so an unserializable value produces a named error instead of a
 *   `Response.json` throw that would lose the logs with it. The probe checks
 *   three distinct failures, and only one of them announces itself: a cycle or
 *   a `BigInt` **throws**; a function or a symbol returns `undefined`; and a
 *   `Map`, a `Set` or any object whose data is not in its own enumerable
 *   properties **serializes cleanly to `{}`**. That last one was found by
 *   measuring rather than by reading — `new Map([["a", 1]])` came back as
 *   `ok: true, result: {}` on the deployed Worker — and it is the worst of the
 *   three, because it is a wrong answer wearing a successful one's clothes.
 *   Its residual limit is stated in `docs/DECISIONS.md`: a Map *nested inside*
 *   a returned object still vanishes quietly, and this check does not catch it.
 */
export const RUNNER_MODULE = `
const LOGS = [];

function render(value) {
  if (typeof value === "string") return value;
  if (typeof value === "bigint") return value.toString() + "n";
  if (typeof value === "symbol") return value.toString();
  if (typeof value === "undefined") return "undefined";
  if (typeof value === "function") {
    return "[Function: " + (value.name || "anonymous") + "]";
  }
  if (value instanceof Error) {
    return (value.name || "Error") + ": " + value.message;
  }
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch (err) {
    return "[unserializable " + typeof value + "]";
  }
}

function describeError(err) {
  if (err instanceof Error) {
    return {
      name: err.name || "Error",
      message: err.message,
      stack: typeof err.stack === "string" ? err.stack : null,
    };
  }
  return { name: "Thrown", message: render(err), stack: null };
}

for (const level of ["log", "info", "warn", "error", "debug"]) {
  globalThis.console[level] = (...args) => {
    LOGS.push({ level, text: args.map(render).join(" ") });
  };
}

export default {
  async fetch(request, env) {
    globalThis.__calls = (globalThis.__calls ?? 0) + 1;

    let input;
    try {
      input = (await request.json()).input;
    } catch (err) {
      input = undefined;
    }

    let phase = "load";
    let ok = true;
    let error = null;
    let result;

    try {
      const mod = await import("./user.js");
      phase = "run";
      const fn = mod.default;
      if (typeof fn !== "function") {
        throw new TypeError(
          fn === undefined
            ? "your code must have a default export, and it must be a function"
            : "the default export must be a function, not a " + typeof fn
        );
      }
      result = await fn(input);
    } catch (err) {
      ok = false;
      error = describeError(err);
    }

    const payload = {
      ok,
      resultType: typeof result,
      logs: LOGS,
      error,
      failedAt: ok ? null : phase,
      callsInThisIsolate: globalThis.__calls,
      envKeys: Object.keys(env ?? {}),
    };

    if (ok && result !== undefined) {
      const refuse = (message) => {
        payload.ok = false;
        payload.failedAt = "run";
        payload.error = { name: "NotSerializable", message, stack: null };
        delete payload.result;
      };

      try {
        const text = JSON.stringify(result);
        payload.result = result;

        if (text === undefined) {
          // A function or a symbol. JSON.stringify does not throw on these, it
          // returns undefined, and the value would simply disappear.
          refuse(
            "your function returned a " +
              typeof result +
              ", which cannot be sent back. Return plain objects, arrays, " +
              "strings, numbers, booleans or null."
          );
        } else if (text === "{}" && typeof result === "object" && result !== null) {
          // The quiet one. A Map, a Set or any object whose data lives
          // somewhere other than its own enumerable properties survives
          // JSON.stringify by turning into {} — no throw, no warning, and an
          // answer that looks successful and is empty. Measured, deployed:
          // returning new Map([["a", 1]]) produced ok:true, result:{}.
          const proto = Object.getPrototypeOf(result);
          if (proto !== Object.prototype && proto !== null) {
            const kind = result.constructor ? result.constructor.name : "object";
            refuse(
              "your function returned a " +
                kind +
                ", which JSON turns into an empty object, so its contents " +
                "would be lost silently. Convert it first — " +
                "Object.fromEntries(map) for a Map, [...set] for a Set."
            );
          }
        }
      } catch (err) {
        // A cycle, or a BigInt. These do throw.
        refuse(
          "your function returned a value that cannot be converted to JSON (" +
            describeError(err).message +
            "). Return plain objects, arrays, strings, numbers, booleans or null."
        );
      }
    }

    return Response.json(payload);
  },
};
`;

/**
 * Load the model's source into a fresh isolate, run it, and bring back
 * everything that happened.
 *
 * `name` is `null` for the same reason it is in `src/isolate.ts`: a named
 * isolate would be cached and reused, which would make "fresh per call" false
 * and would also collapse many billable Dynamic Workers into one. Freshness is
 * the claim; the billing is a consequence, not the reason.
 *
 * Nothing here throws. A failure to even *load* the isolate is a result with
 * `failedAt: "load"`, because the caller is a tool whose job is to hand the
 * model something it can fix.
 */
export async function runCode(
  loader: WorkerLoader,
  code: string,
  input?: string,
): Promise<RunJsResult> {
  const started = Date.now();

  try {
    const stub = loader.get(null, () => ({
      compatibilityDate: "2026-07-29",
      mainModule: MAIN_MODULE,
      modules: {
        [MAIN_MODULE]: RUNNER_MODULE,
        [USER_MODULE]: code,
      },
      // The isolate's entire universe. No bindings, no secrets — the property
      // feat-003 confirmed on deployed infrastructure, re-asserted per call by
      // `envKeys` in the result.
      env: {},
      // No outbound network at all. feat-015 introduces `ctx.http` as an
      // allowlisted capability with the Durable Object holding any credential;
      // until it exists, the honest default is that the sandbox cannot reach
      // the network rather than that it can reach all of it.
      globalOutbound: null,
    }));

    const response = await stub.getEntrypoint().fetch("https://sandbox.invalid/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input }),
    });

    // Unlike the spike, this shape is not asserted: `user.js` is model-written
    // and the isolate could fail in ways that do not produce our payload.
    const report = (await response.json()) as Partial<RunJsResult>;

    return {
      ok: report.ok === true,
      ...(("result" in report) ? { result: report.result } : {}),
      resultType: report.resultType ?? "undefined",
      logs: Array.isArray(report.logs) ? report.logs : [],
      error: report.error ?? null,
      failedAt: report.failedAt ?? (report.ok === true ? null : "run"),
      elapsedMs: Date.now() - started,
      callsInThisIsolate: report.callsInThisIsolate ?? 0,
      envKeys: report.envKeys ?? [],
    };
  } catch (err) {
    // The isolate never got far enough to report on itself. In practice this is
    // where a module that does not parse lands: the loader rejects the code
    // before any of our harness runs, so there are no logs to return and the
    // runtime's own message is the whole of what is known.
    return {
      ok: false,
      resultType: "undefined",
      logs: [],
      error: {
        name: err instanceof Error ? err.name || "Error" : "Thrown",
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error && typeof err.stack === "string" ? err.stack : null,
      },
      failedAt: "load",
      elapsedMs: Date.now() - started,
      callsInThisIsolate: 0,
      envKeys: [],
    };
  }
}
