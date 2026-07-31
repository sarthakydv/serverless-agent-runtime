/**
 * What concurrency does this account actually get?
 *
 *   bun scripts/concurrency-probe.ts [--levels 1,2,4,6,8,10] [--reps 3]
 *
 * ## Why this exists
 *
 * `MODEL_CONCURRENCY` in `evals/types.ts` held z.ai's **published** per-model
 * limits — `glm-4.5-air` 5, `glm-4.7` 1, `glm-5.2` 10 — and said so honestly:
 * *"These are z.ai's published per-model limits, not measured ones."*
 *
 * feat-019 found out what that disclaimer was worth. Its first sweep launched
 * three models as parallel processes on the theory that the limits are per
 * model, and **59 of `glm-5.2`'s 75 arm-A runs came back
 * `429 {"code":"1302","message":"Rate limit reached for requests"}`** — along
 * with turn failures in the other two models, which were running at concurrency
 * 1 each and should have been unaffected if the limit were per model. It is not.
 * The limit is on the **account**, and it is shared across every model in
 * flight. The whole sweep was thrown away and re-run sequentially.
 *
 * So this probe asks the provider directly, outside the Worker and outside pi,
 * exactly like `scripts/model-probe.ts`. A probe routed through our own code
 * could not separate "the account is limited" from "our pool is broken".
 *
 * ## What it does
 *
 * Fires `level` requests simultaneously, `reps` times per level, and counts how
 * many come back 429. The prompt is one word and `max_tokens` is 1, so a level
 * costs a few tokens per request and the thing being measured is request
 * admission rather than generation.
 *
 * A level is reported as **clean** only if every rep was clean. One 429 in one
 * rep is the level failing: this number is used to size a 450-run sweep, and a
 * limit that holds most of the time is not a limit.
 */

import { ZAI_BASE_URL } from "../src/model";
import { readDevVar } from "./lib/ws";

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};

const levels = (flag("levels") ?? "1,2,3,4,6,8,10")
  .split(",")
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isInteger(value) && value > 0);
const reps = Number(flag("reps") ?? 3);
const model = flag("model") ?? "glm-5.2";

const apiKey = await readDevVar("ZAI_API_KEY");
if (!apiKey) {
  console.error("ZAI_API_KEY is not in .dev.vars");
  process.exit(2);
}

async function one(): Promise<{ status: number; body: string }> {
  const response = await fetch(`${ZAI_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
    }),
  });
  return { status: response.status, body: (await response.text()).slice(0, 120) };
}

console.log(`endpoint  ${ZAI_BASE_URL}/chat/completions`);
console.log(`model     ${model}`);
console.log(`reps      ${reps} per level, all requests in a rep fired simultaneously`);
console.log("");
console.log(`${"level".padStart(5)}  ${"sent".padStart(4)}  ${"ok".padStart(4)}  ${"429".padStart(4)}  ${"other".padStart(5)}  verdict`);
console.log("-".repeat(52));

let highestClean = 0;
for (const level of levels) {
  let ok = 0;
  let rateLimited = 0;
  let other = 0;
  let sample = "";
  for (let rep = 0; rep < reps; rep++) {
    const results = await Promise.all(Array.from({ length: level }, () => one()));
    for (const result of results) {
      if (result.status === 200) ok++;
      else if (result.status === 429) {
        rateLimited++;
        if (!sample) sample = result.body;
      } else {
        other++;
        if (!sample) sample = `HTTP ${result.status} ${result.body}`;
      }
    }
  }
  const clean = rateLimited === 0 && other === 0;
  if (clean) highestClean = Math.max(highestClean, level);
  console.log(
    `${String(level).padStart(5)}  ${String(level * reps).padStart(4)}  ` +
      `${String(ok).padStart(4)}  ${String(rateLimited).padStart(4)}  ` +
      `${String(other).padStart(5)}  ${clean ? "clean" : `LIMITED  ${sample}`}`,
  );
}

console.log("");
console.log(`highest level with zero 429s across all ${reps} reps: ${highestClean}`);
console.log(
  "This is an ACCOUNT limit shared by every model in flight, not a per-model one —\n" +
    "feat-019 established that by running three models at once and seeing all three fail.",
);
