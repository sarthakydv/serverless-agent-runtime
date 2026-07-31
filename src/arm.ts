/**
 * The two tool surfaces feat-019 compares.
 *
 * This is a *measurement* axis, not a feature flag, and the distinction decides
 * how it is built. A flag would default to one value and let the other rot; an
 * arm has to be a first-class argument at every layer it crosses — the socket
 * frame, the tool registry, the system prompt, the results file — so that a
 * number can never be recorded without the surface that produced it.
 *
 * - **`tools`** — the curated surface: seven file tools, `run_js`, `echo`.
 *   Nine, as `GET /thread/:id/tools` reports it. This is what every measurement
 *   before feat-019 was taken against, and it is frozen — see the fairness
 *   argument on {@link SYSTEM_PROMPTS} below.
 * - **`code`** — `run_js` alone. The model still has a filesystem, reached only
 *   through `ctx.fs`'s four raw calls (`read`, `write`, `list`, `remove`).
 *   There is no `grep`, no `glob`, no `edit_file`: if it wants them it writes
 *   them.
 *
 * The comparison is only worth anything if the two arms differ in *surface* and
 * not in how carefully each was written. Both prompts and both tool
 * descriptions were written in one sitting before either arm was run, and
 * `test/arm.test.ts` asserts the parts that are supposed to be identical really
 * are identical. See `docs/DECISIONS.md`, feat-019.
 */

export const ARMS = ["tools", "code"] as const;

export type Arm = (typeof ARMS)[number];

/** The arm a turn runs with when the client does not say. */
export const DEFAULT_ARM: Arm = "tools";

export function isArm(value: unknown): value is Arm {
  return typeof value === "string" && (ARMS as readonly string[]).includes(value);
}

/**
 * The system prompt each arm runs with.
 *
 * These live here rather than in `src/agent-thread.ts` for one reason that is
 * not tidiness: `agent-thread.ts` extends `DurableObject`, so it cannot be
 * imported under `bun test`, and a pair of strings whose whole job is to be
 * *comparable* has to be reachable by the test that compares them. That test is
 * `test/arm.test.ts` and it is the integrity artifact for the fairness claim
 * below, in the same way `test/eval-tasks.test.ts` is the one for feat-018's
 * ground truths.
 *
 * ## What each prompt is deliberately not doing
 *
 * Neither carries any security instruction, and nothing in either is
 * load-bearing for isolation — the project's isolation claim turns on that
 * being true, and it stays true by there being nothing here to remove. The
 * per-call contracts (which glob syntax, which regex constructs, what a cap
 * does) live in the tool descriptions, where the model reads them next to the
 * call it is about to make. That division is identical in both arms.
 *
 * ## The fairness argument for the pair
 *
 * feat-019's headline is a comparison between two tool surfaces. If arm B loses
 * because its prompt is worse rather than because its surface is worse, the
 * result is an artefact of this file. Four commitments, all checkable:
 *
 * 1. **`tools` is frozen.** It is word for word what feat-005 wrote and
 *    feat-018 measured — only its location moved. Nothing was added to it for
 *    the comparison, so arm A cannot have been sharpened against these tasks.
 * 2. **Both were written before either arm ran**, in one sitting, and committed
 *    before the first sweep run.
 * 3. **They are the same prompt with one clause swapped per sentence.** Same
 *    six moves, same order, near-identical length: where you are; the
 *    filesystem; reach it through *this surface* rather than from memory; how
 *    to read a truncated result *of this surface*; what else this surface has
 *    (arm A) or does not have (arm B); how long an answer to write. Sentences
 *    1, 2 and 6 are identical strings.
 * 4. **Nothing feat-018 learned from watching tasks fail is in either.** Three
 *    of that feature's four non-perfect tasks failed on a missing trailing
 *    newline. Neither prompt mentions newlines, file endings, or exactness of
 *    formatting, and adding it to one now would be tuning on the test set.
 *
 * The residual asymmetry runs **against** arm B and is stated rather than
 * fixed: `tools` has been in service since feat-005 and was implicitly
 * exercised by every earlier measurement, while `code` had never run a turn
 * before this feature. A result where arm B loses is therefore weaker than it
 * looks; one where arm B wins is stronger.
 */
export const SYSTEM_PROMPTS: Record<Arm, string> = {
  tools: [
    "You are a coding agent running inside a Cloudflare Durable Object.",
    "You have a filesystem of your own: paths are absolute, there is no working",
    "directory, and it starts empty. Use the file tools to read and change it",
    "rather than answering from memory — you cannot see a file you have not read.",
    "When a result says complete: false, it is a subset of the truth: read",
    "skipped and stoppedBy before concluding that something is not there.",
    "You also have `echo`, a diagnostic that returns a counter held by the",
    "server; when asked to echo something, call it and state both values.",
    // Was an unconditional "keep replies to a couple of sentences" in feat-005,
    // where every turn was an echo round-trip. feat-008 needs turns long enough
    // to be interrupted part-way through, so length is now the user's call.
    "Answer briefly unless the user asks for a longer answer, and then write the",
    "length they asked for.",
  ].join(" "),

  // Sentence for sentence against the one above. The first two and the last are
  // identical strings; the third names this arm's surface instead of the file
  // tools; the fourth names the truncation fields `run_js` actually reports
  // (`truncated`, `resultPreview`) instead of the ones `grep` and `read_file`
  // report (`skipped`, `stoppedBy`); the fifth says what this surface does not
  // have, where arm A's says what extra thing it does.
  code: [
    "You are a coding agent running inside a Cloudflare Durable Object.",
    "You have a filesystem of your own: paths are absolute, there is no working",
    "directory, and it starts empty. Use `run_js` to read and change it",
    "rather than answering from memory — you cannot see a file you have not read.",
    "When a result says complete: false, it is a subset of the truth: read",
    "truncated and resultPreview before concluding that something is not there.",
    "`run_js` is the only tool you have: there is no read, write, search or",
    "delete tool, so every file operation is JavaScript you write against ctx.fs.",
    "Answer briefly unless the user asks for a longer answer, and then write the",
    "length they asked for.",
  ].join(" "),
};
