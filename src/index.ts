import { ARMS, DEFAULT_ARM, isArm } from "./arm";
import { AUTH_HEADER, checkAuth, secretFromSubprotocols } from "./auth";
import type { Env } from "./env";
import { parseRoute } from "./routes";

export { AgentThread } from "./agent-thread";
// feat-015. Exported at the top level because that is what makes it reachable
// as `ctx.exports.SandboxHost` — the loopback binding the Durable Object hands
// the sandbox. It is never routed to over HTTP; see src/sandbox-host.ts.
export { SandboxHost } from "./sandbox-host";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2) + "\n", {
    status,
    headers: { "content-type": "application/json" },
  });
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    const route = parseRoute(url.pathname);

    // `/health` is the only unauthenticated route: a fixed JSON literal, no
    // Durable Object instantiated, no token spend, nothing to abuse. Everything
    // else is gated — see src/auth.ts for why, and note that `checkAuth` fails
    // closed if the secret is not configured.
    if (route.kind !== "health") {
      // The secret normally rides in `x-agent-secret`. On the WebSocket upgrade
      // only, it may instead ride in `Sec-WebSocket-Protocol`, because a browser
      // WebSocket cannot set a custom header and this feature's acceptance check
      // is a bare HTML client. See src/auth.ts for why that envelope and not a
      // query parameter. The fallback is scoped to the `ws` action so the
      // credential cannot be moved onto a plain HTTP request that had a header
      // available all along.
      const presented =
        request.headers.get(AUTH_HEADER) ??
        (route.kind === "thread" && route.action === "ws"
          ? secretFromSubprotocols(request.headers.get("sec-websocket-protocol"))
          : null);

      const auth = checkAuth(presented, env.AGENT_SHARED_SECRET);
      if (!auth.ok) {
        return json({ error: auth.error }, auth.status);
      }
    }

    switch (route.kind) {
      case "health":
        // `version` is what feat-017's results are stamped with, and what a
        // deploy is waited on by. Still unauthenticated: a version id names a
        // deployment, it does not grant anything, and every route that spends
        // money or tokens stays gated.
        return json({
          ok: true,
          version: env.CF_VERSION_METADATA?.id ?? null,
          deployedAt: env.CF_VERSION_METADATA?.timestamp ?? null,
        });

      case "thread": {
        const stub = env.AGENT_THREAD.get(
          env.AGENT_THREAD.idFromName(route.threadId),
        );

        // The agent turn runs over a WebSocket, so it goes to the DO's fetch
        // handler rather than an RPC method: the DO has to be the peer that
        // holds the socket, and the 101 has to carry the server end back out.
        if (route.action === "ws") {
          if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
            return json(
              { error: "this route requires an `Upgrade: websocket` request" },
              426,
            );
          }
          return stub.fetch(request);
        }

        // The persisted transcript, so feat-006's claim can be inspected
        // instead of taken on trust.
        if (route.action === "history") {
          return json(await stub.history());
        }

        // The resume cursor's replay query: ?since=<seq>, default 0.
        if (route.action === "events") {
          const since = Number(url.searchParams.get("since") ?? "0");
          if (!Number.isFinite(since) || since < 0) {
            return json({ error: "`since` must be a non-negative number" }, 400);
          }
          return json({
            thread: route.threadId,
            since,
            events: await stub.eventsSince(since),
          });
        }

        if (route.action === "spike") {
          const spike = await stub.spike();
          return json({
            thread: route.threadId,
            isolate: spike.isolate,
            elapsedMs: spike.elapsedMs,
          });
        }

        if (route.action === "r2") {
          return json({ thread: route.threadId, r2: await stub.r2RoundTrip() });
        }

        // feat-010's acceptance check, and the rows it produced read back
        // through a separate route. `fs` writes and inspects; `files` only
        // reads, so the storage column can be corroborated independently of
        // the code that chose it.
        if (route.action === "fs") {
          return json({ thread: route.threadId, fs: await stub.fsCheck() });
        }

        if (route.action === "files") {
          return json({ thread: route.threadId, files: await stub.files() });
        }

        // feat-013's count, straight out of the constructed tool array. Reading
        // it costs one Durable Object instantiation and no model tokens.
        // feat-019 added `?arm=`. Refused rather than defaulted on an
        // unrecognised value, for the same reason the socket frame refuses it:
        // the whole point of the route is to be able to paste the surface an
        // arm actually had, and a silent fallback would paste the other one.
        if (route.action === "tools") {
          const requested = url.searchParams.get("arm");
          if (requested !== null && !isArm(requested)) {
            return json(
              { error: `unknown arm ${JSON.stringify(requested)}; known: ${ARMS.join(", ")}` },
              400,
            );
          }
          const arm = requested ?? DEFAULT_ARM;
          return json({ thread: route.threadId, arm, registry: await stub.tools(arm) });
        }

        // feat-014's sandbox, driven directly instead of by the model. POST
        // {"code": "...", "input": "..."}. Everything a failed run reports is
        // in the body, because the point of the route is to be able to see what
        // the model would have been told.
        if (route.action === "run") {
          if (request.method !== "POST") {
            return json({ error: "this route requires POST" }, 405);
          }
          let body: unknown;
          try {
            body = await request.json();
          } catch {
            return json({ error: "body must be JSON" }, 400);
          }
          const { code, input } = (body ?? {}) as {
            code?: unknown;
            input?: unknown;
          };
          if (typeof code !== "string" || code.length === 0) {
            return json({ error: "`code` must be a non-empty string" }, 400);
          }
          if (input !== undefined && typeof input !== "string") {
            return json({ error: "`input` must be a string when present" }, 400);
          }
          return json({
            thread: route.threadId,
            run: await stub.runSandbox(code, input),
          });
        }

        // feat-017's seed files. POST {"files":[{"path","base64"}]}. Content is
        // base64 because a seed file is bytes, not necessarily text.
        if (route.action === "seed") {
          if (request.method !== "POST") {
            return json({ error: "this route requires POST" }, 405);
          }
          let body: unknown;
          try {
            body = await request.json();
          } catch {
            return json({ error: "body must be JSON" }, 400);
          }
          const { files } = (body ?? {}) as { files?: unknown };
          if (!Array.isArray(files)) {
            return json({ error: "`files` must be an array" }, 400);
          }
          for (const file of files) {
            const { path, base64 } = (file ?? {}) as Record<string, unknown>;
            if (typeof path !== "string" || typeof base64 !== "string") {
              return json(
                { error: "each file needs a string `path` and a string `base64`" },
                400,
              );
            }
          }
          try {
            return json({
              thread: route.threadId,
              seed: await stub.seedFiles(
                files as { path: string; base64: string }[],
              ),
            });
          } catch (err) {
            // A seed that the filesystem refuses — a path over the cap, a blob
            // over the row ceiling — is reported as a 400 rather than a 500.
            // The task is malformed, and a harness that could not tell those
            // apart would score it as an agent failure.
            return json(
              { error: err instanceof Error ? err.message : String(err) },
              400,
            );
          }
        }

        // The read half: one file's bytes, for an eval checker.
        if (route.action === "file") {
          const path = url.searchParams.get("path");
          if (path === null || path.length === 0) {
            return json({ error: "`path` is required" }, 400);
          }
          try {
            return json({ thread: route.threadId, file: await stub.readFile(path) });
          } catch (err) {
            return json(
              { error: err instanceof Error ? err.message : String(err) },
              400,
            );
          }
        }

        const count =
          route.action === "bump" ? await stub.bump() : await stub.count();
        return json({
          thread: route.threadId,
          tenant: await stub.tenant(),
          count,
        });
      }

      case "not-found":
        return json(
          {
            error: "not found",
            routes: [
              "/health",
              "/thread/:id/(bump|count|spike|history)",
              "/thread/:id/r2",
              "/thread/:id/(fs|files|tools)",
              "POST /thread/:id/run",
              "POST /thread/:id/seed",
              "/thread/:id/file?path=<path>",
              "/thread/:id/events?since=<seq>",
              "WebSocket /thread/:id/ws",
            ],
          },
          404,
        );
    }
  },
} satisfies ExportedHandler<Env>;
