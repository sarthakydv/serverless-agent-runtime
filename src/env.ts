import type { AgentThread } from "./agent-thread";

export interface Env {
  AGENT_THREAD: DurableObjectNamespace<AgentThread>;
  /** Worker Loader — one fresh V8 isolate per code-mode execution. */
  LOADER: WorkerLoader;
  /**
   * z.ai API key for GLM. `.dev.vars` locally, a Worker secret in production.
   * Read only inside the Durable Object; never persisted, never passed into an
   * isolate's env.
   */
  ZAI_API_KEY: string;
  /**
   * Shared secret gating every route except `/health`. See `src/auth.ts` — it
   * exists because `/chat` spends z.ai tokens and `/spike` creates a billable
   * Dynamic Worker, and a `workers.dev` URL is public. Optional in the type on
   * purpose: `checkAuth` fails closed when it is absent, so a missing binding
   * refuses traffic instead of serving it.
   */
  AGENT_SHARED_SECRET?: string;
}
