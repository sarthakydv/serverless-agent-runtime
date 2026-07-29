import type { Model } from "@earendil-works/pi-ai";

/**
 * GLM models reached through z.ai's OpenAI-compatible endpoint.
 *
 * These are hand-declared rather than loaded from pi's model catalog on
 * purpose: the catalog lives on disk (`~/.pi/agent/models-store.json`) and
 * there is no disk inside a Durable Object. The values are copied from that
 * store, not guessed.
 *
 * `cost` is all zeroes because the coding-plan endpoint is subscription-priced
 * and the store carries no per-token rates for it. **Do not read a cost number
 * out of this file** — feat-017 has to measure spend some other way.
 */
export const ZAI_BASE_URL = "https://api.z.ai/api/coding/paas/v4";

const NO_PUBLISHED_RATES = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
} as const;

function glm(
  id: string,
  name: string,
  contextWindow: number,
  maxTokens: number,
): Model<"openai-completions"> {
  return {
    id,
    name,
    api: "openai-completions",
    // pi auto-detects z.ai's OpenAI-compat quirks from either this provider id
    // or the base URL (thinking format, no reasoning_effort, no `store`).
    provider: "zai",
    baseUrl: ZAI_BASE_URL,
    reasoning: true,
    input: ["text"],
    cost: { ...NO_PUBLISHED_RATES },
    contextWindow,
    maxTokens,
  };
}

/** The three tiers feat-019 compares, plus the default. */
export const MODELS: Record<string, Model<"openai-completions">> = {
  "glm-4.5-air": glm("glm-4.5-air", "GLM-4.5-Air", 131072, 98304),
  "glm-4.7": glm("glm-4.7", "GLM-4.7", 204800, 131072),
  "glm-5.2": glm("glm-5.2", "GLM-5.2", 1000000, 131072),
};

export const DEFAULT_MODEL_ID = "glm-4.7";

/** Resolve a request-supplied model id, falling back to the default. */
export function resolveModel(id?: string): Model<"openai-completions"> {
  const model = MODELS[id ?? DEFAULT_MODEL_ID];
  if (!model) {
    throw new Error(
      `Unknown model "${id}". Known: ${Object.keys(MODELS).join(", ")}`,
    );
  }
  return model;
}
