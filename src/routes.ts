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

const THREAD_ACTIONS = [
  "bump",
  "count",
  "spike",
  "chat",
  "history",
  "events",
] as const;

function isThreadAction(value: string): value is ThreadAction {
  return (THREAD_ACTIONS as readonly string[]).includes(value);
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

  return { kind: "not-found" };
}
