/**
 * Does z.ai serve the model we asked for?
 *
 * feat-019's table has one row per model tier. If the provider aliases a model
 * string — answers `glm-5.1` when asked for `glm-5.2` — then a row is labelled
 * with something that never ran, and the headline comparison is between two
 * things that are not what the table says. That failure is silent: nothing in
 * the agent loop notices, and the numbers look fine.
 *
 * So this asks each tier directly, outside the Worker and outside pi, and reads
 * the `model` field back off the provider's own response. Two request shapes,
 * because the harness and this probe do not read the same thing:
 *
 * - **non-streaming** — `response.model`, the plainest statement the provider
 *   makes about what answered.
 * - **streaming** — `chunk.model`, which is what pi-ai reads. pi records it as
 *   `AssistantMessage.responseModel` *only when it differs from the requested
 *   id*, so an absent `responseModel` has to mean "the provider echoed the id",
 *   not "the provider said nothing". This probe is what establishes that: it
 *   prints the raw chunk value, present or absent.
 *
 * Deliberately not routed through the Worker. A probe of the provider that goes
 * through our own code cannot separate "z.ai aliased it" from "we mislabelled
 * it", and the whole point is to know which.
 *
 *   bun scripts/model-probe.ts [--models glm-4.7,glm-5.2]
 *
 * Spends a handful of tokens per tier: one word in, `max_tokens` out.
 */

import { ZAI_BASE_URL } from "../src/model";
import { readDevVar } from "./lib/ws";

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};

/** The three tiers feat-019 compares. */
const DEFAULT_TIERS = ["glm-4.5-air", "glm-4.7", "glm-5.2"];
const tiers = (flag("models") ?? DEFAULT_TIERS.join(",")).split(",").map((t) => t.trim());

const apiKey = await readDevVar("ZAI_API_KEY");

const PROMPT = "Reply with the single word: ok";

interface Probe {
  requested: string;
  transport: "non-streaming" | "streaming";
  /** What the provider called itself, or null if it never said. */
  served: string | null;
  status: number;
  detail: string;
}

async function probeOnce(model: string, stream: boolean): Promise<Probe> {
  const transport = stream ? "streaming" : "non-streaming";
  const response = await fetch(`${ZAI_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: PROMPT }],
      max_tokens: 16,
      stream,
    }),
  });

  if (!response.ok) {
    return {
      requested: model,
      transport,
      served: null,
      status: response.status,
      detail: (await response.text()).slice(0, 200),
    };
  }

  if (!stream) {
    const body = (await response.json()) as { model?: unknown };
    return {
      requested: model,
      transport,
      served: typeof body.model === "string" ? body.model : null,
      status: response.status,
      detail: typeof body.model === "string" ? "" : "no `model` field in the response body",
    };
  }

  // The streaming path: every chunk carries `model`. Collect the distinct
  // values rather than the first, because "the provider changed its mind
  // mid-stream" is a thing this probe should be able to report rather than
  // average away.
  const seen = new Set<string>();
  let chunks = 0;
  const text = await response.text();
  for (const line of text.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    const payload = line.slice("data: ".length).trim();
    if (payload === "[DONE]") continue;
    chunks++;
    try {
      const chunk = JSON.parse(payload) as { model?: unknown };
      if (typeof chunk.model === "string" && chunk.model.length > 0) seen.add(chunk.model);
    } catch {
      // Not a JSON chunk. Counted above, ignored here.
    }
  }
  const values = [...seen];
  return {
    requested: model,
    transport,
    served: values.length === 1 ? values[0]! : null,
    status: response.status,
    detail:
      values.length === 1
        ? `${chunks} chunks, all reporting the same model`
        : values.length === 0
          ? `${chunks} chunks, none carried a \`model\` field`
          : `${chunks} chunks reported ${values.length} distinct models: ${values.join(", ")}`,
  };
}

console.log(`endpoint  ${ZAI_BASE_URL}/chat/completions`);
console.log(`prompt    ${JSON.stringify(PROMPT)}\n`);

const rows: Probe[] = [];
for (const model of tiers) {
  // Sequential on purpose: the per-model concurrency limits differ sharply
  // between tiers (5 / 1 / 10 published), and a probe that trips a rate limit
  // reports a 429 instead of an answer.
  rows.push(await probeOnce(model, false));
  rows.push(await probeOnce(model, true));
}

const width = Math.max(...rows.map((r) => r.requested.length), "requested".length);
console.log(
  `${"requested".padEnd(width)}  ${"transport".padEnd(13)}  ${"served".padEnd(width)}  verdict`,
);
for (const row of rows) {
  const pins = row.served !== null && row.served === row.requested;
  const verdict =
    row.status !== 200
      ? `HTTP ${row.status}  ${row.detail}`
      : row.served === null
        ? `UNKNOWN  ${row.detail}`
        : pins
          ? `pins${row.detail ? `  (${row.detail})` : ""}`
          : `ALIASED → ${row.served}`;
  console.log(
    `${row.requested.padEnd(width)}  ${row.transport.padEnd(13)}  ${(row.served ?? "—").padEnd(width)}  ${verdict}`,
  );
}

const aliased = rows.filter((r) => r.status === 200 && r.served !== null && r.served !== r.requested);
const unknown = rows.filter((r) => r.status === 200 && r.served === null);
const failed = rows.filter((r) => r.status !== 200);

console.log(
  `\n${rows.length - aliased.length - unknown.length - failed.length}/${rows.length} probes pinned` +
    (aliased.length ? `  — ${aliased.length} ALIASED` : "") +
    (unknown.length ? `  — ${unknown.length} did not say` : "") +
    (failed.length ? `  — ${failed.length} failed` : ""),
);

// Non-zero when a tier does not pin: feat-019's model list is then a decision
// to revisit, not something to discover mid-sweep.
process.exit(aliased.length === 0 && failed.length === 0 ? 0 : 1);
