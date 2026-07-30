import type { AgentThread } from "./agent-thread";

export interface Env {
  AGENT_THREAD: DurableObjectNamespace<AgentThread>;
  /** Worker Loader — one fresh V8 isolate per code-mode execution. */
  LOADER: WorkerLoader;
  /**
   * R2 bucket — the filesystem's spillover store for blobs above the measured
   * SQLite row ceiling. feat-004 proves the binding round-trips bytes; feat-010
   * builds `src/fs/` on top of it. Like every other binding it reaches the
   * Durable Object through `this.env`; the sandbox never gets the raw binding.
   */
  R2: R2Bucket;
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
