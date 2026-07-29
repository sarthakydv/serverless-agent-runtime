/**
 * Worker Loader spike.
 *
 * This is the load-bearing architectural claim of the project: model-written
 * code runs in a real, freshly-created V8 isolate, not in `eval()` or
 * `new Function()` inside the Durable Object. The two are not interchangeable —
 * an isolate has its own heap, its own globals, its own CPU budget, and gets
 * only the `env` we hand it. If this binding ever stops working, the correct
 * response is to mark the feature blocked, not to swap in `eval`.
 */

/**
 * Source for the dynamically loaded worker. It is a string on purpose: in
 * feat-014 this becomes model-generated TypeScript. The phrase
 * "hello from an isolate" exists nowhere else in this codebase — if it reaches
 * the HTTP response, it came out of dynamically loaded code.
 *
 * `callsInThisIsolate` is the freshness probe. It counts invocations against
 * the isolate's own `globalThis`. Because we ask the loader for an uncached
 * isolate, it must read 1 on every single call; a 2 would mean we are reusing
 * one isolate and "fresh per call" is not true.
 */
const SPIKE_MODULE = `
export default {
  async fetch(request, env) {
    globalThis.__calls = (globalThis.__calls ?? 0) + 1;
    return Response.json({
      message: "hello from an isolate",
      callsInThisIsolate: globalThis.__calls,
      // Should be [] — the isolate is handed no bindings and no secrets.
      envKeys: Object.keys(env ?? {}),
      requestUrl: request.url,
    });
  }
};
`;

/** What the module above reports about itself, from inside the isolate. */
export interface IsolateReport {
  message: string;
  callsInThisIsolate: number;
  envKeys: string[];
  requestUrl: string;
}

export interface SpikeResult {
  /** Whatever the isolate returned, verbatim. */
  isolate: IsolateReport;
  /** Wall-clock ms from `LOADER.get()` to the isolate's parsed response. */
  elapsedMs: number;
}

/**
 * Create a fresh isolate, call it, return what it said.
 *
 * `name` is `null` so the loader does not hand back a cached isolate — "fresh
 * isolate per call" is the property we need to be able to defend.
 */
export async function runSpike(loader: WorkerLoader): Promise<SpikeResult> {
  const started = Date.now();

  const stub = loader.get(null, () => ({
    compatibilityDate: "2026-07-29",
    mainModule: "main.js",
    modules: { "main.js": SPIKE_MODULE },
    // No credentials, no bindings, nothing. This is the isolate's entire
    // universe, and it stays that way — see AGENTS.md.
    env: {},
  }));

  const response = await stub.getEntrypoint().fetch("https://isolate.invalid/");
  // The shape is asserted rather than validated: SPIKE_MODULE is a literal in
  // this file, so there is exactly one producer. That stops being true in
  // feat-014, where the source is model-written and the result gets validated.
  const isolate = (await response.json()) as IsolateReport;

  return { isolate, elapsedMs: Date.now() - started };
}
