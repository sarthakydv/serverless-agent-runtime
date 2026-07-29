import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type {
  Api,
  AssistantMessageEventStream,
  Model,
} from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";

/**
 * The agent loop's provider call, pinned to pi-ai's `openai-completions`
 * implementation.
 *
 * Two reasons this is a hand-written wrapper rather than passing `streamSimple`
 * straight to `Agent`:
 *
 * 1. **The key arrives per call, from the DO's env.** pi's provider registry
 *    resolves keys from `process.env` and from files under `~/.pi`. Neither
 *    exists here, and neither should — the key lives in exactly one place, the
 *    Durable Object's `env`, and reaches this function as `options.apiKey`
 *    (resolved by the loop from `Agent.getApiKey`). Nothing else can supply it.
 * 2. **`StreamFn`'s contract forbids throwing.** `streamSimple` throws
 *    synchronously when no key is present. Encoding that as a normal stream
 *    error keeps the failure inside the agent loop's event protocol, where the
 *    route can report it, instead of tearing down the request.
 */
export const streamFn: StreamFn = (model, context, options) => {
  if (!options?.apiKey) {
    return errorStream(model, "No API key supplied for the model request.");
  }

  return streamSimple(model as Model<"openai-completions">, context, options);
};

/**
 * A stream that carries a single failure, shaped the way the agent loop
 * expects: `stopReason: "error"` plus `errorMessage` on the final message.
 */
function errorStream(
  model: Model<Api>,
  errorMessage: string,
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  const message = {
    role: "assistant" as const,
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "error" as const,
    errorMessage,
    timestamp: Date.now(),
  };

  stream.push({ type: "error", reason: "error", error: message });
  stream.end(message);
  return stream;
}
