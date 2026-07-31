/**
 * Tiny hand-rolled router. Kept as a pure function so it is testable without a
 * Workers runtime — the Worker itself only translates the result into a fetch
 * against the Durable Object.
 */
export type Route =
  | { kind: "health" }
  | { kind: "thread"; threadId: string; action: ThreadAction }
  | { kind: "not-found" };

export type ThreadAction = (typeof THREAD_ACTIONS)[number];

// `chat` (the NDJSON POST) was removed in feat-007 and replaced by `ws`, per
// its brief: "replace the POST route with a WebSocket". Both transports carried
// the identical `WireEvent` vocabulary, so keeping the POST would have meant
// maintaining two paths to the same `commit()` through feat-008's resume work.
const THREAD_ACTIONS = [
  "bump",
  "count",
  "spike",
  "ws",
  "history",
  "events",
  "r2",
  "fs",
  "files",
  // feat-013. Read-only, spends no model tokens, and reports the tool array the
  // DO would hand the model — the evidence behind T2.5's "count them honestly".
  "tools",
  // feat-014. POST source, get back what the isolate did with it. The same call
  // `run_js` makes, with no model in the loop, so the sandbox's behaviour can be
  // measured for zero tokens. Creates a billable Dynamic Worker per call.
  "run",
  // feat-017's pair. `seed` (POST) writes an eval task's starting files; `file`
  // (GET ?path=) reads one file's bytes back for its checker. Both go straight
  // to `FileStore` — no model, no sandbox — because a task's setup and its
  // ground truth must not be produced by the thing under measurement.
  "seed",
  "file",
] as const;

function isThreadAction(value: string): value is ThreadAction {
  return (THREAD_ACTIONS as readonly string[]).includes(value);
}

export function parseRoute(pathname: string): Route {
  const parts = pathname.split("/").filter((p) => p.length > 0);

  if (parts.length === 1 && parts[0] === "health") {
    return { kind: "health" };
  }

  // /thread/:id/(bump|count|spike|ws|history|events)
  if (parts.length === 3 && parts[0] === "thread") {
    const threadId = parts[1]!;
    const action = parts[2]!;
    if (threadId.length > 0 && isThreadAction(action)) {
      return { kind: "thread", threadId, action };
    }
  }

  return { kind: "not-found" };
}
