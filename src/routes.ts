/**
 * Tiny hand-rolled router. Kept as a pure function so it is testable without a
 * Workers runtime — the Worker itself only translates the result into a fetch
 * against the Durable Object.
 */
export type Route =
  | { kind: "health" }
  | { kind: "thread"; threadId: string; action: ThreadAction }
  | { kind: "probe"; where: ProbeSite }
  | { kind: "not-found" };

export type ThreadAction = (typeof THREAD_ACTIONS)[number];

const THREAD_ACTIONS = ["bump", "count", "spike", "chat"] as const;

/**
 * TEMPORARY, with `src/probe.ts` — which call site issues the provider fetch.
 * Both are measured: `worker` reproduces the local measurement's vantage point
 * exactly, `do` is where the real agent loop's fetch actually happens.
 */
export type ProbeSite = (typeof PROBE_SITES)[number];

const PROBE_SITES = ["worker", "do"] as const;

function isThreadAction(value: string): value is ThreadAction {
  return (THREAD_ACTIONS as readonly string[]).includes(value);
}

function isProbeSite(value: string): value is ProbeSite {
  return (PROBE_SITES as readonly string[]).includes(value);
}

export function parseRoute(pathname: string): Route {
  const parts = pathname.split("/").filter((p) => p.length > 0);

  if (parts.length === 1 && parts[0] === "health") {
    return { kind: "health" };
  }

  // /thread/:id/(bump|count|spike|chat)
  if (parts.length === 3 && parts[0] === "thread") {
    const threadId = parts[1]!;
    const action = parts[2]!;
    if (threadId.length > 0 && isThreadAction(action)) {
      return { kind: "thread", threadId, action };
    }
  }

  // /probe/sse/(worker|do) — temporary, see src/probe.ts
  if (parts.length === 3 && parts[0] === "probe" && parts[1] === "sse") {
    const where = parts[2]!;
    if (isProbeSite(where)) {
      return { kind: "probe", where };
    }
  }

  return { kind: "not-found" };
}
