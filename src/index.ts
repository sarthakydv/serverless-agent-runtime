import { AUTH_HEADER, checkAuth } from "./auth";
import type { Env } from "./env";
import { DEFAULT_MODEL_ID, resolveModel } from "./model";
import { probeSse } from "./probe";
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
      const auth = checkAuth(request.headers.get(AUTH_HEADER), env.AGENT_SHARED_SECRET);
      if (!auth.ok) {
        return json({ error: auth.error }, auth.status);
      }
    }

    switch (route.kind) {
      case "health":
        return json({ ok: true });

      case "probe":
        return handleProbe(request, env, route.where);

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
              "/thread/:id/(bump|count|spike)",
              "POST /thread/:id/chat",
              "POST /probe/sse/(worker|do)",
            ],
          },
          404,
        );
    }
  },
} satisfies ExportedHandler<Env>;

/**
 * TEMPORARY — see `src/probe.ts`. Runs the SSE-granularity probe from one of two
 * call sites so the deployed numbers can be compared both against the local
 * measurement (which was taken from the Worker) and against where the agent
 * loop's provider fetch actually happens (the Durable Object).
 */
async function handleProbe(
  request: Request,
  env: Env,
  where: "worker" | "do",
): Promise<Response> {
  if (request.method !== "POST") {
    return json({ error: "probe requires POST" }, 405);
  }

  let body: {
    prompt?: unknown;
    model?: unknown;
    maxTokens?: unknown;
    includeUsage?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "body must be JSON" }, 400);
  }

  if (typeof body.prompt !== "string" || body.prompt.trim().length === 0) {
    return json({ error: "`prompt` must be a non-empty string" }, 400);
  }
  if (body.model !== undefined && typeof body.model !== "string") {
    return json({ error: "`model` must be a string" }, 400);
  }
  if (body.maxTokens !== undefined && typeof body.maxTokens !== "number") {
    return json({ error: "`maxTokens` must be a number" }, 400);
  }

  const apiKey = env.ZAI_API_KEY;
  if (!apiKey) {
    return json({ error: "ZAI_API_KEY is not configured" }, 500);
  }

  // Resolved through the same allowlist the agent uses, so the probe cannot
  // point at a model the project has not declared.
  let modelId: string;
  try {
    modelId = resolveModel(
      typeof body.model === "string" ? body.model : DEFAULT_MODEL_ID,
    ).id;
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }

  const options = {
    apiKey,
    model: modelId,
    prompt: body.prompt,
    maxTokens: typeof body.maxTokens === "number" ? body.maxTokens : 2048,
    includeUsage: body.includeUsage !== false,
  };

  if (where === "worker") {
    return json(await probeSse({ ...options, where: "worker" }));
  }

  const stub = env.AGENT_THREAD.get(env.AGENT_THREAD.idFromName("probe"));
  return json(await stub.probeSse(options));
}
