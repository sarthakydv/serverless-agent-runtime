/**
 * feat-010's acceptance check, driven from outside the Worker.
 *
 * The check itself runs inside the Durable Object (`src/fs/check.ts`) because
 * the `files` table only exists there. What this script adds is the part that
 * cannot be done inside: it rebuilds both payloads locally and hashes them with
 * Bun's own `crypto.subtle`, so the digests in the response are checked against
 * a number the Worker had no hand in producing. Without that, `bytesIdentical`
 * would be the Worker agreeing with itself.
 *
 * It then re-reads the rows through `/files`, a route that only ever SELECTs —
 * so the `storage` and `r2_key` columns are corroborated by a different code
 * path from the one that wrote them. Same method feat-007 and feat-008 used to
 * corroborate their client-side claims server-side.
 *
 * Spends no model tokens: nothing here reaches the provider.
 *
 *   bun scripts/fs-check.ts <https://host|http://localhost:8787> [thread]
 */

import { readSharedSecret } from "./lib/ws";

const argv = process.argv.slice(2);
const origin = argv[0];
const thread = argv[1] ?? "feat010";

if (!origin) {
  console.error("usage: bun scripts/fs-check.ts <origin> [thread]");
  process.exit(1);
}

/**
 * Byte-for-byte the same generator as `fsPayload` in `src/fs/check.ts`.
 * Deliberately duplicated rather than imported: an independent check that
 * imports the thing it is checking is not independent.
 */
function payload(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    bytes[i] = (i ^ (i >>> 8) ^ (i >>> 16)) & 0xff;
  }
  return bytes;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let out = "";
  for (const byte of digest) out += byte.toString(16).padStart(2, "0");
  return out;
}

const secret = await readSharedSecret();

async function get(path: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${origin}${path}`, {
    headers: { "x-agent-secret": secret },
  });
  const text = await response.text();
  try {
    return { status: response.status, body: JSON.parse(text) };
  } catch {
    return { status: response.status, body: text };
  }
}

console.log(`worker  ${origin}`);
console.log(`thread  ${thread}\n`);

const started = performance.now();
const { status, body } = await get(`/thread/${thread}/fs`);
const elapsed = Math.round(performance.now() - started);
console.log(`GET /thread/${thread}/fs -> HTTP ${status} in ${elapsed} ms\n`);
console.log(JSON.stringify(body, null, 2));

if (status !== 200 || typeof body !== "object" || body === null) {
  console.error("\nFAIL: the check route did not return a result");
  process.exit(1);
}

const result = body.fs;

// ---- independent digests, computed here, not by the Worker --------------
const smallSha = await sha256(payload(1024));
const largeSha = await sha256(payload(5 * 1024 * 1024));
const atSha = await sha256(payload(1048576));
const overSha = await sha256(payload(1048577));

console.log("\nINDEPENDENT SHA-256 (Bun crypto.subtle, outside the Worker)");
console.log(`  1 KB payload         ${smallSha}`);
console.log(`  5 MB payload         ${largeSha}`);
console.log(`  1 MiB payload        ${atSha}`);
console.log(`  1 MiB + 1 B payload  ${overSha}`);

const checks: [string, boolean, string][] = [
  [
    "threshold is feat-009's 1 MiB",
    result.threshold === 1048576,
    String(result.threshold),
  ],
  ["1 KB row storage = 'inline'", result.small.row.storage === "inline", result.small.row.storage],
  ["1 KB row r2_key IS NULL", result.small.row.r2_key === null, String(result.small.row.r2_key)],
  [
    "1 KB row content is a blob of 1024 B",
    result.small.row.content.byteLength === 1024,
    `${result.small.row.content.sqlType}/${result.small.row.content.byteLength}`,
  ],
  [
    "1 KB row content hashes to the independent digest",
    result.small.row.content.sha256 === smallSha,
    result.small.row.content.sha256,
  ],
  [
    "1 KB read-back hashes to the independent digest",
    result.small.readBack.sha256 === smallSha,
    result.small.readBack.sha256,
  ],
  ["1 KB bytesIdentical", result.small.bytesIdentical === true, String(result.small.bytesIdentical)],

  ["5 MB row storage = 'r2'", result.large.row.storage === "r2", result.large.row.storage],
  [
    "5 MB row content IS NULL",
    result.large.row.content.sqlType === "null",
    result.large.row.content.sqlType,
  ],
  [
    "5 MB row r2_key is a pointer",
    typeof result.large.row.r2_key === "string" && result.large.row.r2_key.length > 0,
    String(result.large.row.r2_key),
  ],
  [
    "5 MB R2 object exists at that key, 5242880 B",
    result.large.r2Object.found === true && result.large.r2Object.size === 5242880,
    `${result.large.r2Object.found}/${result.large.r2Object.size}`,
  ],
  [
    "5 MB read-back hashes to the independent digest",
    result.large.readBack.sha256 === largeSha,
    result.large.readBack.sha256,
  ],
  ["5 MB bytesIdentical", result.large.bytesIdentical === true, String(result.large.bytesIdentical)],

  // The threshold from both sides, on the real engine. The at-threshold file
  // sits under a maximum-length path on purpose: feat-009's correction showed
  // the SQLite limit covers the whole row record, so this is the largest inline
  // row this filesystem can produce, and it has to commit.
  [
    "at-threshold file is under a 1024-byte path",
    result.boundary.at.pathBytes === 1024,
    String(result.boundary.at.pathBytes),
  ],
  [
    "exactly 1 MiB is inline, path and all",
    result.boundary.at.row.storage === "inline" &&
      result.boundary.at.row.content.byteLength === 1048576,
    `${result.boundary.at.row.storage}/${result.boundary.at.row.content.byteLength}`,
  ],
  [
    "at-threshold content hashes to the independent digest",
    result.boundary.at.row.content.sha256 === atSha &&
      result.boundary.at.readBack.sha256 === atSha,
    result.boundary.at.readBack.sha256,
  ],
  [
    "one byte over the threshold spills to R2",
    result.boundary.over.row.storage === "r2" &&
      result.boundary.over.row.content.sqlType === "null",
    `${result.boundary.over.row.storage}/${result.boundary.over.row.content.sqlType}`,
  ],
  [
    "over-threshold read-back hashes to the independent digest",
    result.boundary.over.readBack.sha256 === overSha,
    result.boundary.over.readBack.sha256,
  ],
  [
    "both boundary files bytesIdentical",
    result.boundary.at.bytesIdentical === true &&
      result.boundary.over.bytesIdentical === true,
    `${result.boundary.at.bytesIdentical}/${result.boundary.over.bytesIdentical}`,
  ],
];

console.log("\nCHECKS");
for (const [label, ok, observed] of checks) {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}  <- ${observed}`);
}

// ---- corroboration through a read-only route ---------------------------
const files = await get(`/thread/${thread}/files`);
console.log(`\nGET /thread/${thread}/files -> HTTP ${files.status}  (SELECT only)`);
for (const row of files.body.files ?? []) {
  console.log(
    `  ${row.kind.padEnd(4)} ${row.storage.padEnd(6)} ${String(row.size).padStart(8)}  ${row.path}` +
      (row.r2Key ? `  -> ${row.r2Key}` : ""),
  );
}

const failed = checks.filter(([, ok]) => !ok);
console.log(
  `\nSUMMARY  ${checks.length - failed.length}/${checks.length} checks passed`,
);
if (failed.length > 0) process.exit(1);
