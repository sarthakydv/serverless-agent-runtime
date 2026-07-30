/**
 * A stand-in for `cloudflare:workers` under `bun test`, and what it is worth.
 *
 * `src/sandbox.ts` imports `RpcTarget` from `cloudflare:workers`, which is a
 * Workers runtime module and does not exist under Bun. Without this, the
 * capability classes could not be unit-tested at all — they would have to be
 * split into a testable half and a `RpcTarget` half that delegates to it, and
 * the security-relevant question "what can the sandbox call?" would stop having
 * a single-file answer. That trade is not worth it for a file whose whole
 * purpose is to be read in one sitting.
 *
 * **What the stub is allowed to be.** In workerd, `RpcTarget` is an empty
 * abstract base class. It has no methods and no behaviour: extending it is a
 * *marker* that tells the RPC layer to pass the object by reference rather than
 * structured-cloning it. So `class RpcTarget {}` is not an approximation of the
 * real thing for the purposes of these tests — the tests exercise our own
 * methods, and the base contributes nothing to them.
 *
 * **What it therefore cannot establish, and what does.** Everything that is
 * actually about RPC — that a stub does not expose the DO's object graph, that a
 * prototype walk from `ctx.fs` arrives nowhere, that a thrown `SandboxError`
 * crosses the boundary with its message — is a property of workerd and not of
 * our code. No test in `test/sandbox.test.ts` claims any of it. That half is
 * `scripts/isolation-probe.ts`, run against the deployed Worker, in the same
 * division of labour `test/code-mode.test.ts` set up in feat-014.
 */

// `Bun.plugin`, not `import { plugin } from "bun"`: importing the `bun` module
// pulls its DOM-flavoured lib types into a project whose `tsc` run is
// configured for `@cloudflare/workers-types`, and `bun run typecheck` starts
// failing in `src/r2.ts` on `BufferSource`. The global is the same function.
Bun.plugin({
  name: "cloudflare:workers stub",
  setup(build) {
    build.module("cloudflare:workers", () => ({
      exports: { RpcTarget: class RpcTarget {} },
      loader: "object",
    }));
  },
});
