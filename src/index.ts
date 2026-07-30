import { AUTH_HEADER, checkAuth } from "./auth";
import type { Env } from "./env";
import { parseRoute } from "./routes";

export { AgentThread } from "./agent-thread";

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
      const auth = checkAuth(
        request.headers.get(AUTH_HEADER),
        env.AGENT_SHARED_SECRET,
      );
      if (!auth.ok) {
        return json({ error: auth.error }, auth.status);
      }
    }

    switch (route.kind) {
      case "health":
        return json({ ok: true });

      case "thread": {
        const stub = env.AGENT_THREAD.get(
          env.AGENT_THREAD.idFromName(route.threadId),
        );

        // The agent turn streams, so it goes to the DO's fetch handler rather
        // than an RPC method — the response body is still being written when
        // the Response is returned.
        if (route.action === "chat") {
          if (request.method !== "POST") {
            return json({ error: "chat requires POST" }, 405);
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
              "/thread/:id/events?since=<seq>",
              "POST /thread/:id/chat",
            ],
          },
          404,
        );
    }
  },
} satisfies ExportedHandler<Env>;
