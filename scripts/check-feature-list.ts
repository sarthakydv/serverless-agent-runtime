/**
 * Report the feature tracker's state and enforce the rules that make it a
 * harness component rather than a notepad.
 *
 * This used to live in the orchestration root as `../scripts/check-feature-list.py`
 * — one directory *above* this repository, which is not published. That path
 * resolves on exactly one machine. Everywhere else — a fresh clone, CI, anyone
 * reading the repo — the file is absent and `init.sh` printed
 * `note: … not found` and carried on green. A check that is silently skipped is
 * worse than no check, so it lives here now, in the repo it checks, in the
 * language the repo is already written in.
 *
 *   bun scripts/check-feature-list.ts <feature_list.json> [--wip-max N]
 *
 * Reports counts, anything in flight, and the next available feature. Then it
 * enforces three rules:
 *
 *   1. `done` requires a non-empty `evidence` field. A status an agent can set
 *      on its own, with nothing pasted under it, is an opinion.
 *   2. Every feature carries a `verification` field — the command that decides
 *      `done`. Enforced only where the tracker opts in with a top-level
 *      `"verification_required": true`, so a tracker that has not adopted the
 *      field yet gets a note rather than a failure.
 *   3. At most `--wip-max` features are `in-progress` (default 1, which is
 *      AGENTS.md's "one feature at a time").
 *
 * Exits 1 if any rule is broken, 2 if the tracker itself cannot be read.
 */

interface Feature {
  id: string;
  name: string;
  status: string;
  evidence?: string;
  verification?: string;
  dependencies?: string[];
}

interface Tracker {
  verification_required?: boolean;
  features: Feature[];
}

function usage(message: string): never {
  console.error(`error: ${message}`);
  console.error("usage: bun scripts/check-feature-list.ts <feature_list.json> [--wip-max N]");
  process.exit(2);
}

const argv = process.argv.slice(2);
let wipMax = 1;
const positional: string[] = [];

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === "--wip-max") {
    const value = argv[i + 1];
    if (value === undefined) usage("--wip-max needs a number");
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0) usage(`--wip-max expects a non-negative integer, got ${value}`);
    wipMax = parsed;
    i++;
  } else if (arg !== undefined) {
    positional.push(arg);
  }
}

const path = positional[0] ?? "feature_list.json";

let tracker: Tracker;
try {
  tracker = JSON.parse(await Bun.file(path).text()) as Tracker;
} catch (err) {
  usage(`could not read ${path}: ${err instanceof Error ? err.message : String(err)}`);
}

const features = tracker.features;
if (!Array.isArray(features)) usage(`${path} has no "features" array`);

const counts = new Map<string, number>();
for (const f of features) counts.set(f.status, (counts.get(f.status) ?? 0) + 1);
console.log(
  "  features: " +
    [...counts.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([status, n]) => `${n} ${status}`)
      .join(", "),
);

for (const f of features) {
  if (f.status === "in-progress" || f.status === "blocked") {
    console.log(`  -> ${f.status.toUpperCase()}: ${f.id} ${f.name}`);
  }
}

const done = new Set(features.filter((f) => f.status === "done").map((f) => f.id));
const next = features.find(
  (f) => f.status === "not-started" && (f.dependencies ?? []).every((d) => done.has(d)),
);
if (next) console.log(`  next available: ${next.id} ${next.name}`);

const problems: string[] = [];

const noEvidence = features.filter((f) => f.status === "done" && !(f.evidence ?? "").trim());
if (noEvidence.length > 0) {
  problems.push("done with an empty evidence field: " + noEvidence.map((f) => f.id).join(", "));
}

const noVerification = features.filter((f) => !(f.verification ?? "").trim());
if (noVerification.length > 0) {
  if (tracker.verification_required) {
    problems.push("no verification field: " + noVerification.map((f) => f.id).join(", "));
  } else {
    console.log(`  note: ${noVerification.length}/${features.length} features have no verification field`);
  }
}

const wip = features.filter((f) => f.status === "in-progress");
if (wip.length > wipMax) {
  problems.push(
    `${wip.length} features in-progress, limit is ${wipMax}: ` + wip.map((f) => f.id).join(", "),
  );
}

for (const p of problems) console.log(`  FAIL: ${p}`);
process.exit(problems.length > 0 ? 1 : 0);
