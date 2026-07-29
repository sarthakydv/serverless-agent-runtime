import type { AgentThread } from "./agent-thread";

export interface Env {
  AGENT_THREAD: DurableObjectNamespace<AgentThread>;
  /** Worker Loader — one fresh V8 isolate per code-mode execution. */
  LOADER: WorkerLoader;
}
