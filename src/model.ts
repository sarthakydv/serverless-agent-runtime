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

/**
 * The tiers feat-019 compares, plus the default.
 *
 * **`glm-4.5-air` is kept and is not one of the three.** feat-017 measured that
 * z.ai answers it with `glm-4.7`, and feat-019 re-confirmed that on the day of
 * its sweep — so a row labelled `glm-4.5-air` would be `glm-4.7` compared
 * against itself. It is left declared rather than deleted because `bun run
 * evals --model glm-4.5-air` exiting 1 with `!! served glm-4.7` is the
 * demonstration that the check works, and removing the id would turn that
 * demonstration into an "unknown model" error about something else.
 *
 * **`glm-5-turbo` is the third tier in its place.** The coding plan supports
 * `glm-4.7`, `glm-5-turbo` and `glm-5.2` on every plan level; all three were
 * probed and all three pin. `glm-4.5` was the other candidate and was rejected
 * for a reason that is not about capability: pi's model store carries no entry
 * for it, so its `contextWindow` and `maxTokens` would have had to be invented
 * or bisected out of the provider, and this repository does not publish a
 * number it did not measure. Every value below is copied from
 * `~/.pi/agent/models-store.json`.
 */
export const MODELS: Record<string, Model<"openai-completions">> = {
  "glm-4.5-air": glm("glm-4.5-air", "GLM-4.5-Air", 131072, 98304),
  "glm-4.7": glm("glm-4.7", "GLM-4.7", 204800, 131072),
  "glm-5-turbo": glm("glm-5-turbo", "GLM-5-Turbo", 200000, 131072),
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
