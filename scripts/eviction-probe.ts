/**
 * How long does a Durable Object with an idle hibernatable WebSocket stay
 * resident?
 *
 * One socket, opened once and never reopened. Between probes it sends nothing.
 * Each probe is a `{type:"resume", lastSeq}` at the thread's current tip, which
 * replays nothing and exists only to elicit a `resumed` frame carrying the
 * instance's identity. If the id in that frame differs from the previous one
 * and `boots` is higher, the object that answered was constructed after the
 * last probe — the runtime evicted the one that was there and built a new one
 * to receive the frame.
 *
 * Two things make this evidence rather than assertion:
 *
 * - **The socket never reconnects.** Same TCP connection throughout, so a new
 *   instance holding it (`sockets` ≥ 1) is the runtime having handed the
 *   connection to a successor, which is what the WebSocket Hibernation API is.
 * - **Nothing here speaks HTTP.** A request to `/history` would construct the
 *   very object it is asking about, so the measurement would cause the thing it
 *   was measuring.
 *
 * Spends no model tokens — it never prompts.
 *
 *   bun scripts/eviction-probe.ts <https://host> [thread]
 *        [--intervals 2,5,10,20] [--repeats 3] [--auth subprotocol|header]
 */

import { RawWebSocket, readSharedSecret, sleep } from "./lib/ws";

const argv = process.argv.slice(2);
const positional = argv.filter((a) => !a.startsWith("--"));
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? undefined : argv[i + 1];
};

const origin = positional[0];
if (!origin) {
  console.error(
    "usage: bun scripts/eviction-probe.ts <https://host> [thread] " +
      "[--intervals 2,5,10,20] [--repeats 3] [--auth subprotocol|header]",
  );
  process.exit(2);
}

const thread = positional[1] ?? `eviction-probe-${Date.now()}`;
const intervals = (flag("intervals") ?? "2,5,10,20,60")
  .split(",")
  .map((v) => Number(v.trim()))
  .filter((v) => Number.isFinite(v) && v > 0);
const repeats = Number(flag("repeats") ?? 3);
const auth = (flag("auth") ?? "subprotocol") as "subprotocol" | "header";

const secret = await readSharedSecret();

const client = await RawWebSocket.connect({
  origin: origin.replace(/^http/, "ws").replace(/\/+$/, ""),
  path: `/thread/${encodeURIComponent(thread)}/ws`,
  secret,
  auth,
});

const attached = (await client.waitFor((r) => r.event.type === "attached")).event;
const tip: number = attached.lastEventSeq;
let previous = attached.instance;

console.log(`thread     ${thread}`);
console.log(`worker     ${origin}`);
console.log(`tip        seq ${tip}`);
console.log(`opened     id=${previous.id} boots=${previous.boots}`);
console.log(
  `\nOne socket, opened once. Every row below is a probe on THAT SAME ` +
    `connection\nafter the stated idle. Nothing reconnects and nothing speaks ` +
    `HTTP.\n`,
);
console.log(`  idle(s)  probe  boots  ageMs  sockets  instance changed?`);
console.log(`  -------  -----  -----  -----  -------  -----------------`);

const results: { interval: number; wakes: number; of: number }[] = [];

for (const interval of intervals) {
  let wakes = 0;
  let done = 0;
  for (let n = 1; n <= repeats; n++) {
    await sleep(interval * 1000);
    if (!client.alive) {
      console.log(`  ${String(interval).padStart(7)}  ${String(n).padStart(5)}  socket closed by the peer`);
      break;
    }
    client.send({ type: "resume", lastSeq: tip });
    const probe = (
      await client.waitFor((r) => r.event.type === "resumed", 30_000, "resumed")
    ).event;
    const now = probe.instance;
    const changed = now.id !== previous.id;
    if (changed) wakes++;
    done++;
    console.log(
      `  ${String(interval).padStart(7)}  ${String(n).padStart(5)}  ` +
        `${String(now.boots).padStart(5)}  ${String(now.ageMs).padStart(5)}  ` +
        `${String(now.sockets).padStart(7)}  ` +
        `${changed ? `YES — ${previous.id.slice(0, 8)} -> ${now.id.slice(0, 8)}` : "no, still resident"}`,
    );
    previous = now;
  }
  results.push({ interval, wakes, of: done });
  if (!client.alive) break;
}

console.log(`\n  idle(s)  evicted`);
console.log(`  -------  -------`);
for (const r of results) {
  console.log(`  ${String(r.interval).padStart(7)}  ${r.wakes}/${r.of}`);
}
console.log(
  `\nRead this as "after N seconds of silence on an open socket, the object was\n` +
    `gone this often" — not as a platform guarantee. One account, one Worker,\n` +
    `one client location, no load.`,
);

client.close();
process.exit(0);
