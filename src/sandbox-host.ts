/**
 * The loopback binding the sandbox reaches its capabilities through (feat-015).
 *
 * **This file exists because of one platform constraint, and it does nothing
 * else.** A dynamically loaded Worker's `env` is serialized into the new
 * isolate, and Cloudflare's documentation says it "may contain structured
 * clonable types and Service Bindings, including loopback bindings from
 * `ctx.exports`". An `RpcTarget` is neither: putting one in `env` directly fails
 * with `DataCloneError: Remote RPC references can only be serialized for RPC.`
 * — measured, and quoted in `docs/DECISIONS.md`.
 *
 * A loopback binding *is* allowed. So the isolate's `env` holds one of those,
 * and the one method on it hands back the three capability stubs. Read this as
 * plumbing: the security argument is entirely in `src/sandbox.ts` and in
 * `AgentThread.capabilities`, and this class is the wire between them.
 *
 * ## What it is careful not to be
 *
 * - **It has exactly one method.** Workers RPC exposes a `WorkerEntrypoint`'s
 *   public methods, so this class's method list is reachable from sandbox code
 *   through `env.host`. One method that returns capabilities is the whole of it.
 * - **It never reads a secret.** `this.env` here is the *Worker's* env, which
 *   holds `ZAI_API_KEY`, `R2` and `LOADER`. The only thing this file touches is
 *   `AGENT_THREAD`, to address a Durable Object. Measured separately: workerd
 *   does not expose `env` or `ctx` over RPC — `env.host.env` from inside the
 *   isolate returns *"The RPC receiver does not implement the method \"env\""*
 *   — so the sandbox cannot reach through this object to the binding it holds.
 *   That is a platform property rather than one of ours, which is why it is
 *   measured and recorded rather than asserted.
 * - **The thread it addresses comes from `props`, not from an argument.**
 *   `props` are bound when the Durable Object creates the binding, from its own
 *   `tenantId`. `capabilities()` takes no parameters, so there is nothing for
 *   sandbox code to fill in with another thread's name.
 */

import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "./env";

/**
 * What the Durable Object binds into the loopback binding when it creates it.
 *
 * One field, and it is the DO's own `tenantId` — the value captured in its
 * constructor from `ctx.id.name`. Nothing sandbox-supplied ever reaches here.
 */
export interface SandboxProps {
  thread: string;
}

export class SandboxHost extends WorkerEntrypoint<Env, SandboxProps> {
  /**
   * The three capability stubs, from the Durable Object that owns the
   * filesystem.
   *
   * The objects are constructed **inside the Durable Object** (see
   * `AgentThread.capabilities`) and travel out as RPC stubs, through here, into
   * the isolate. They are not copied and not re-wrapped on the way: `ctx.fs` in
   * sandbox code is a stub for the very `SandboxFs` that holds this thread's
   * `FileStore`, so the `#private` field argument in `src/sandbox.ts` is the
   * argument that applies, unchanged, to what the sandbox is holding.
   */
  // The return type is inferred rather than written as
  // `Promise<SandboxCapabilities>`: what actually comes back over RPC is
  // `{fs, http, log}` as *stubs*, which is a different type from the objects
  // themselves, and saying so with a cast would hide the one thing worth
  // noticing here — that this method forwards and does nothing else.
  capabilities() {
    const namespace = this.env.AGENT_THREAD;
    const thread = namespace.get(namespace.idFromName(this.ctx.props.thread));
    return thread.capabilities();
  }
}
