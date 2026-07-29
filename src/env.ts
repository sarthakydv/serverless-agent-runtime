import type { AgentThread } from "./agent-thread";

export interface Env {
  AGENT_THREAD: DurableObjectNamespace<AgentThread>;
}
