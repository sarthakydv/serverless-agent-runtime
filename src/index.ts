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
    const route = parseRoute(new URL(request.url).pathname);

    switch (route.kind) {
      case "health":
        return json({ ok: true });

      case "thread": {
        const stub = env.AGENT_THREAD.get(
          env.AGENT_THREAD.idFromName(route.threadId),
        );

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
            routes: ["/health", "/thread/:id/(bump|count|spike)"],
          },
          404,
        );
    }
  },
} satisfies ExportedHandler<Env>;
