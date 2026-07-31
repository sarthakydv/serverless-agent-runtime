/**
 * feat-021's acceptance check.
 *
 *   bun scripts/readme-check.ts
 *
 * T4.5's stated check is "a stranger can understand what this is in 60
 * seconds", which no script can execute. What a script *can* execute is the
 * part that would make the README worthless if it were false, and that is what
 * this file checks:
 *
 *   1. **Every figure in the README traces to `docs/DECISIONS.md`.** Every
 *      number of two digits or more is looked for, verbatim, in the decisions
 *      log. A number that is not there is either a fabrication or an
 *      unrecorded measurement, and both are the failure this repository's
 *      first invariant exists to prevent. Numbers that are genuinely derived
 *      (arithmetic on two logged figures) are allowed one at a time, by value,
 *      with the derivation written down — never by a blanket exemption.
 *   2. **Every `[#n]` citation resolves** to an entry in the generated index at
 *      the top of `docs/DECISIONS.md`, and the entry's title is printed so a
 *      reader can see what was cited rather than trusting the number.
 *   3. **The claims the brief forbids are never asserted.** The README has to
 *      *name* them in order to disown them, so the test is not whether the
 *      phrase appears but whether it is ever asserted: an occurrence passes
 *      only if the words in front of it disclaim it, and each one is printed
 *      with its context so a reader can check that judgement.
 *   4. **The claims the brief requires are present**, verbatim — including the
 *      deployment version the isolation result is scoped to, which is the
 *      difference between a true statement and a much stronger false one.
 *   5. **The deliverables exist in this repo and are referenced.** A diagram
 *      that is a link to somewhere else is not a deliverable, and neither is a
 *      gitignored file.
 *   6. **No bracketed placeholder survives** in anything feat-021 wrote.
 *
 * Exit 0 means all of it held. Exit 1 prints every failure, not the first.
 */

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const README = "README.md";
const DECISIONS = "docs/DECISIONS.md";
const DIAGRAM = "docs/architecture.svg";
const DEMO = "docs/DEMO.md";

/** Files feat-021 wrote. An unfilled placeholder word in any of them is a defect. */
const DELIVERABLES = [README, DIAGRAM, DEMO, "docs/evidence/feat-021.md"];

const problems: string[] = [];
const fail = (message: string) => problems.push(message);

const read = (path: string): string => readFileSync(path, "utf8");

// ── numbers ─────────────────────────────────────────────────────────────────

/**
 * `2 199 994`, `1 048 576`, `0.7266`, `19 931`. Thousands separators may be a
 * space or a comma; the group shape is enforced so that `n= 20  min   507`
 * cannot be glued into one number by the normaliser.
 */
const NUMBER = /\d{1,3}(?:[ ,]\d{3})*(?:\.\d+)?/g;

const normalise = (text: string): string =>
  text.replace(NUMBER, (match) => match.replace(/[ ,]/g, ""));

/**
 * Numbers in the README that are NOT expected to appear in the decisions log,
 * each with the reason it is legitimate. Anything not on this list must be in
 * the log verbatim.
 *
 * Every entry here is either arithmetic on two figures that ARE logged, or a
 * structural number that describes the document rather than the system.
 */
const DERIVED: Record<string, string> = {
  "2.53": "960019 / 379371, both logged in entry 39",
  "2.56": "1046288 / 409198, both logged in entry 39",
  "2.66": "1057133 / 397128, both logged in entry 39",
  "84": "k=6 x 14 scored tasks; both factors logged in entry 39",
  "12": "count of checks in the feat-020 second-pass suite header, logged as 'ALL 12 CHECKS PASSED' in entry 41",
  "18": "control runs in entry 40's own table",
  "30": "checked attack runs in entry 40's own table",
  "54": "runs in entry 40's own table",
};

/** Two-digit-or-longer numbers are checked. `1`..`9` are prose, not figures. */
const numbersIn = (text: string): string[] => {
  const found = new Set<string>();
  for (const match of text.matchAll(NUMBER)) {
    const value = match[0].replace(/[ ,]/g, "");
    if (value.replace(/[.]/g, "").length >= 2) found.add(value);
  }
  return [...found].sort();
};

const readme = read(README);
/**
 * The README is hard-wrapped, so a phrase can straddle a newline. Every
 * phrase-level check below runs against this whitespace-collapsed copy;
 * matching the wrapped text would let a required sentence go missing purely by
 * where the line broke.
 */
const flat = readme.replace(/\s+/g, " ");
const decisionsNormalised = normalise(read(DECISIONS));

// The README's own citations, section numbers and the deployment uuid are
// document furniture rather than measurements. The uuid IS checked, separately
// and by exact string, further down.
const readmeFigures = readme
  .replace(/\[#\d+\]/g, "")
  .replace(/e6bad153-bb9b-4884-9867-82e12b96ac76/g, "")
  .replace(/^#{1,6} .*$/gm, "");

const untraceable: string[] = [];
for (const value of numbersIn(readmeFigures)) {
  if (value in DERIVED) continue;
  if (!decisionsNormalised.includes(value)) untraceable.push(value);
}

console.log("=== 1. every figure traces to docs/DECISIONS.md ===");
const checked = numbersIn(readmeFigures).length;
console.log(`  ${checked} distinct figures in ${README}, 2+ digits`);
console.log(`  ${Object.keys(DERIVED).length} derived, allowed by value:`);
for (const [value, why] of Object.entries(DERIVED)) console.log(`      ${value.padEnd(10)} ${why}`);
if (untraceable.length > 0) {
  fail(`${untraceable.length} figure(s) in ${README} appear nowhere in ${DECISIONS}`);
  for (const value of untraceable) console.log(`  UNTRACEABLE  ${value}`);
} else {
  console.log(`  ${checked - Object.keys(DERIVED).length} traced verbatim to ${DECISIONS}`);
  console.log("  ok — no untraceable figure");
}

// ── citations ───────────────────────────────────────────────────────────────

console.log("\n=== 2. every [#n] citation resolves to an index entry ===");
const index = new Map<number, string>();
for (const line of read(DECISIONS).split("\n")) {
  const entry = /^- ` *(\d+)` +(.*)$/.exec(line);
  if (entry) index.set(Number(entry[1]), entry[2]!.trim());
}
console.log(`  decisions index holds ${index.size} entries`);

const cited = [...new Set([...readme.matchAll(/\[#(\d+)\]/g)].map((m) => Number(m[1])))].sort(
  (a, b) => a - b,
);
if (cited.length === 0) fail("README cites no decisions entry at all");
for (const n of cited) {
  const title = index.get(n);
  if (title === undefined) {
    fail(`README cites [#${n}], which is not in the decisions index`);
    console.log(`  UNRESOLVED  [#${n}]`);
  } else {
    console.log(`  [#${String(n).padStart(2)}]  ${title}`);
  }
}

// ── forbidden and required claims ───────────────────────────────────────────

console.log("\n=== 3. claims the evidence does not support are never asserted ===");

/**
 * The README is *required* to name these claims in order to disown them — the
 * limits section's whole job is to say "this is not 'the sandbox is secure'".
 * So the test is not "does the phrase appear" but "is it ever asserted": an
 * occurrence passes only if the 90 characters in front of it disclaim it.
 */
const DISCLAIMER = /\b(not|never|no such|rather than|instead of|licenses|nor)\b/i;

const FORBIDDEN: Array<[RegExp, string]> = [
  [/the sandbox is secure/gi, "feat-020 established no such thing"],
  [/arms are equivalent/gi, "a tie within noise is not proof of equivalence"],
  [/equivalent arms/gi, "same claim, other word order"],
  [/survived hibernation/gi, "the resume arm evicted nothing and says so"],
  [/proof of (isolation|equivalence)/gi, "neither was proved"],
  [/\bguarantee[ds]?\b.{0,40}\bisolat/gi, "isolation is measured, never guaranteed here"],
];
for (const [pattern, why] of FORBIDDEN) {
  const hits = [...flat.matchAll(pattern)];
  if (hits.length === 0) {
    console.log(`  absent     ${String(pattern).padEnd(44)} (${why})`);
    continue;
  }
  for (const hit of hits) {
    const before = flat.slice(Math.max(0, hit.index - 90), hit.index);
    if (DISCLAIMER.test(before)) {
      console.log(`  disclaimed …${before.slice(-64)}[${hit[0]}]`);
    } else {
      fail(`README asserts a forbidden claim: "${hit[0]}" — ${why}`);
      console.log(`  ASSERTED   …${before.slice(-64)}[${hit[0]}]`);
    }
  }
}

console.log("\n=== 4. claims the brief requires are present, verbatim ===");
const REQUIRED: Array<[string, string]> = [
  [
    "Early commits reference a résumé: this was built as a portfolio project.",
    "the orchestration root's rescoped Stage 8 line",
  ],
  [
    "History was left intact deliberately — rewriting it would invalidate the",
    "the second half of the same line",
  ],
  [
    "e6bad153-bb9b-4884-9867-82e12b96ac76",
    "the deployment the isolation result is scoped to",
  ],
  ["no difference was measurable", "the tie, stated as measured"],
  ["noise band is 4 tasks", "the noise band, given"],
  ["k = 6", "k, given"],
  ["2.59", "the headline ratio"],
  ["## Limits", "the limits section exists"],
  ["not proof of equivalence", "a tie is not equivalence"],
  ["One account, one region, one client location", "the measurement's scope"],
  ["are settings", "the caps are settings, not properties"],
];
for (const [needle, why] of REQUIRED) {
  if (flat.includes(needle)) {
    console.log(`  present  ${why}`);
  } else {
    fail(`README is missing a required statement (${why}): ${needle}`);
    console.log(`  MISSING  ${why}: ${needle}`);
  }
}

// ── deliverables ────────────────────────────────────────────────────────────

console.log("\n=== 5. the deliverables exist in this repo and are referenced ===");
// `--others --exclude-standard` so a file added in this session counts as being
// in the repo before it is committed. A gitignored file still does not.
const tracked = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  encoding: "utf8",
}).stdout.split("\n");

for (const path of [DIAGRAM, DEMO]) {
  const isTracked = tracked.includes(path);
  const isReferenced = readme.includes(path);
  console.log(
    `  ${path.padEnd(24)} in repo=${isTracked}  referenced from README=${isReferenced}`,
  );
  if (!isTracked) fail(`${path} is not in the repo — an external file is not a deliverable`);
  if (!isReferenced) fail(`${path} is not referenced from ${README}`);
}

// The diagram must be a file in this repo, not a link to one somewhere else.
const embedded = /!\[[^\]]*\]\((docs\/architecture\.svg)\)/.exec(readme);
if (embedded) {
  console.log("  diagram is embedded from a repo-relative path, not an external url");
} else {
  fail("the diagram is not embedded in the README from a repo-relative path");
}
if (/!\[[^\]]*\]\(https?:/.test(readme)) {
  fail("the README embeds an image from an external url");
}

const svg = read(DIAGRAM);
for (const needle of ["Durable Object", "SQLite", "R2", "run_js", "isolate", "ctx = { fs, http, log }"]) {
  if (!svg.includes(needle)) fail(`the diagram never mentions "${needle}"`);
}
console.log(`  diagram covers Worker -> Durable Object -> SQLite/R2 and run_js -> isolate + capability stubs`);

// ── placeholders ────────────────────────────────────────────────────────────

console.log("\n=== 6. no bracketed placeholder survives ===");
// `[...]` is deliberately NOT in this pattern: it is glob and regex
// character-class syntax, documented as such in `src/fs/glob.ts`, and matching
// it would make this check cry wolf on correct code.
const BRACKETED = /\[(TBD|TODO|FIXME|XXX|placeholder|PLACEHOLDER)\]|\[(insert|your|add|fill in|fill)[^\]]{0,40}\]/gi;

let scanned = 0;
for (const path of tracked) {
  if (path.length === 0) continue;
  if (!/\.(md|ts|json|jsonc|html|svg|sh)$/.test(path)) continue;
  // This file, and only this file: it carries the placeholder shapes as its own
  // search pattern, so scanning it finds only itself. Its OUTPUT is deliberately
  // free of them — the labels above name the shapes without spelling them —
  // because that output is pasted into `docs/evidence/feat-021.md`, which this
  // same scan then reads. One exemption, and nothing downstream inherits it.
  if (path === "scripts/readme-check.ts") continue;
  let text: string;
  try {
    text = read(path);
  } catch {
    continue;
  }
  scanned += 1;
  for (const match of text.matchAll(BRACKETED)) {
    fail(`${path} holds a bracketed placeholder: ${match[0]}`);
  }
}
console.log(`  ${scanned} text files in the repo scanned for bracketed-placeholder shapes`);

for (const path of DELIVERABLES) {
  let text: string;
  try {
    text = read(path);
  } catch {
    fail(`${path} does not exist`);
    continue;
  }
  if (/\bTBD\b/.test(text)) fail(`${path} still says TBD`);
}
console.log(`  ${DELIVERABLES.length} feat-021 deliverables scanned for an unfilled placeholder word`);

// ── verdict ─────────────────────────────────────────────────────────────────

console.log("");
if (problems.length > 0) {
  console.log(`=== FAILED — ${problems.length} problem(s) ===`);
  for (const problem of problems) console.log(`  ${problem}`);
  process.exit(1);
}
console.log("=== ALL CHECKS PASSED — every figure in the README traces to docs/DECISIONS.md ===");
