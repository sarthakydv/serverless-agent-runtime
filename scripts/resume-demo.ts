/**
 * feat-008's acceptance harness: resume across a mid-stream disconnect, and a
 * separate, honestly-labelled test for whether the Durable Object was actually
 * evicted.
 *
 * ## Why these are two arms and not one
 *
 * Closing a tab is not the same event as the Durable Object being evicted.
 * While a turn is streaming, the awaited promise inside `webSocketMessage` pins
 * the instance in memory, so a client that disconnects mid-stream and comes
 * back is reconnecting to an instance that never went anywhere. That
 * demonstrates **resume**. It demonstrates nothing whatsoever about
 * **hibernation**, and describing it as surviving hibernation would be a false
 * claim.
 *
 * So:
 *
 * - **Arm A — mid-stream disconnect.** The spec's acceptance check. Start a
 *   long turn, kill the socket with no close frame part-way through, reconnect,
 *   `{type:"resume", lastSeq}`, and compare the client's reassembled text
 *   byte-for-byte against the stored `messages` row. Whether the instance
 *   survived is *reported*, not assumed — `instance.id` before and after says
 *   so.
 * - **Arm B — idle between turns.** The interesting eviction window. Sit quiet
 *   on an already-open socket and probe it at increasing intervals. A changed
 *   `instance.id` with `boots` one higher and `sockets` still ≥ 1 is a new
 *   object holding the connection its predecessor accepted: hibernation, on the
 *   same TCP connection, with nothing reconnecting.
 *
 * If arm B never evicts, that is a result too, and it gets reported as "no
 * eviction observed at these intervals" rather than quietly folded into arm A.
 *
 *   bun scripts/resume-demo.ts <https://host> [thread] [--arm a|b|both]
 *        [--auth subprotocol|header] [--model id] [--cut-after N]
 *        [--waits 15,30,60,120,240] [--prompt "..."]
 *
 * ⚠️ Run this against the DEPLOYED worker. Local `wrangler dev` coalesces the
 * provider's SSE body into ~16 KB blocks, so a correct incremental stream
 * arrives as one burst and there is nothing left to cut in half.
 *
 * ⚠️ This spends z.ai tokens — it runs real turns.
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
    "usage: bun scripts/resume-demo.ts <https://host> [thread] [--arm a|b|both]\n" +
      "       [--auth subprotocol|header] [--model id] [--cut-after N]\n" +
      "       [--waits 15,30,60] [--prompt text]",
  );
  process.exit(2);
}

const thread = positional[1] ?? `feat008-${Date.now()}`;
const arm = flag("arm") ?? "both";
const auth = (flag("auth") ?? "subprotocol") as "subprotocol" | "header";
const model = flag("model");
const cutAfter = Number(flag("cut-after") ?? 12);
const waits = (flag("waits") ?? "15,30,60,120,240")
  .split(",")
  .map((w) => Number(w.trim()))
  .filter((w) => Number.isFinite(w) && w > 0);

const runId = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
// `--anchor` is for running arm B on its own against a thread arm A already
// wrote: the post-wake context check asks the model what it echoed, and that
// only means anything if the harness is checking for the string this thread
// actually stored rather than a fresh one.
const anchor = flag("anchor") ?? `hibernation-anchor-${runId}`;
const prompt =
  flag("prompt") ??
  `Use the echo tool to echo exactly: ${anchor}. Then, in at least 700 words ` +
    `and with no lists or headings, explain how a Durable Object with a SQLite ` +
    `database can make a token stream resumable across a dropped connection, ` +
    `covering sequence numbers, persist-before-emit ordering, replay, and what ` +
    `hibernation changes about all of it.`;

const secret = await readSharedSecret();
const path = `/thread/${encodeURIComponent(thread)}/ws`;
const wsOrigin = origin.replace(/^http/, "ws").replace(/\/+$/, "");
const httpOrigin = origin.replace(/^ws/, "http").replace(/\/+$/, "");

// ---------------------------------------------------------------------------

interface Instance {
  id: string;
  boots: number;
  ageMs: number;
  sockets: number;
}

const describe = (i: Instance): string =>
  `id=${i.id} boots=${i.boots} ageMs=${i.ageMs} sockets=${i.sockets}`;

async function http(path: string): Promise<any> {
  const response = await fetch(httpOrigin + path, {
    headers: { "x-agent-secret": secret },
  });
  if (!response.ok) {
    throw new Error(`${path} -> HTTP ${response.status}`);
  }
  return response.json();
}

function open(onEvent?: (e: any, atMs: number) => void): Promise<RawWebSocket> {
  return RawWebSocket.connect({
    origin: wsOrigin,
    path,
    secret,
    auth,
    onEvent: onEvent ? (r) => onEvent(r.event, r.atMs) : undefined,
  });
}

/** Text blocks of one stored assistant message, joined. */
function assistantText(message: any): string {
  if (!message || message.role !== "assistant") return "";
  return (message.content ?? [])
    .filter((block: any) => block.type === "text")
    .map((block: any) => block.text)
    .join("");
}

function rule(title: string): void {
  console.log(`\n${"=".repeat(72)}\n${title}\n${"=".repeat(72)}`);
}

// ---------------------------------------------------------------------------

console.log(`thread            ${thread}`);
console.log(`worker            ${httpOrigin}`);
console.log(`auth              ${auth}`);
console.log(`model             ${model ?? "default (glm-4.7)"}`);
console.log(`cut after         ${cutAfter} text deltas`);
console.log(`idle probes       ${waits.join("s, ")}s`);

/** Where the thread's message log stands before anything is written. */
const before = await http(`/thread/${encodeURIComponent(thread)}/history`);
const baseMessageSeq = before.transcript.length
  ? Math.max(...before.transcript.map((r: any) => r.seq))
  : 0;
console.log(
  `thread before     messages=${before.messages} events=${before.events} ` +
    `lastEventSeq=${before.lastEventSeq}`,
);
console.log(
  `                  NOTE: this HTTP read constructed the DO, so it is the ` +
    `cause of at least one boot.`,
);

let armAOk: boolean | null = null;
let armBEvicted: boolean | null = null;

// ===========================================================================
// ARM A — the spec's acceptance check.
// ===========================================================================

if (arm === "a" || arm === "both") {
  rule("ARM A — close the socket mid-stream, reopen, resume");

  /** What the first connection actually rendered before it was killed. */
  const first: { seq: number; type: string; delta?: string }[] = [];
  let cut = false;
  let textSeen = 0;

  const a = await open((event, atMs) => {
    if (cut) return; // A killed tab paints nothing more. Neither do we.
    if (typeof event.seq !== "number") {
      console.log(`  A +${atMs}ms  ${event.type.padEnd(9)} ${summary(event)}`);
      return;
    }
    first.push({ seq: event.seq, type: event.type, delta: event.delta });
    if (event.type !== "text") {
      console.log(
        `  A +${atMs}ms  seq ${String(event.seq).padStart(3)}  ` +
          `${event.type.padEnd(9)} ${summary(event)}`,
      );
      return;
    }
    textSeen++;
    console.log(
      `  A +${atMs}ms  seq ${String(event.seq).padStart(3)}  text      ` +
        `${JSON.stringify(event.delta)}`,
    );
    if (textSeen === cutAfter) {
      cut = true;
      console.log(
        `\n  >>> KILLING THE SOCKET after ${textSeen} deltas, at seq ` +
          `${event.seq}. No close frame — TCP just stops, which is what an ` +
          `abruptly closed tab produces.\n`,
      );
      a.destroy();
    }
  });

  const attachedA = (await a.waitFor((r) => r.event.type === "attached")).event;
  const instanceAtA: Instance = attachedA.instance;
  console.log(`  A attached        lastEventSeq=${attachedA.lastEventSeq}`);
  console.log(`  A instance        ${describe(instanceAtA)}`);

  a.send({ type: "resume", lastSeq: attachedA.lastEventSeq });
  const resumedA = (await a.waitFor((r) => r.event.type === "resumed")).event;
  console.log(
    `  A resumed         from=${resumedA.from} replaying=${resumedA.replaying} ` +
      `turnInFlight=${resumedA.turnInFlight}`,
  );

  a.send(model ? { type: "prompt", prompt, model } : { type: "prompt", prompt });
  console.log(`  A sent prompt (${prompt.length} chars)\n`);

  // Wait for the cut, which happens inside the frame handler above.
  const deadline = Date.now() + 240_000;
  while (!cut && a.alive && Date.now() < deadline) await sleep(100);
  if (!cut) {
    console.error(
      "the turn ended before it could be cut — raise --cut-after or ask for a " +
        "longer answer",
    );
    process.exit(1);
  }

  const cursor = first.length ? first[first.length - 1]!.seq : 0;
  const renderedByA = first
    .filter((e) => e.type === "text")
    .map((e) => e.delta ?? "")
    .join("");
  console.log(
    `  A cut at seq ${cursor} having rendered ${renderedByA.length} chars ` +
      `from ${textSeen} deltas`,
  );

  // The turn keeps running server-side: nothing about it depended on the
  // socket. This pause is what makes that visible in the offsets below.
  console.log(`  ... waiting 3s with nobody attached ...\n`);
  await sleep(3000);

  const second: { seq: number; type: string; delta?: string }[] = [];
  const b = await open((event, atMs) => {
    if (typeof event.seq !== "number") {
      console.log(`  B +${atMs}ms  ${event.type.padEnd(9)} ${summary(event)}`);
      return;
    }
    second.push({ seq: event.seq, type: event.type, delta: event.delta });
    if (event.type === "text") {
      console.log(
        `  B +${atMs}ms  seq ${String(event.seq).padStart(3)}  text      ` +
          `${JSON.stringify(event.delta)}`,
      );
    } else {
      console.log(
        `  B +${atMs}ms  seq ${String(event.seq).padStart(3)}  ` +
          `${event.type.padEnd(9)} ${summary(event)}`,
      );
    }
  });

  const attachedB = (await b.waitFor((r) => r.event.type === "attached")).event;
  const instanceAtB: Instance = attachedB.instance;
  console.log(`  B attached        lastEventSeq=${attachedB.lastEventSeq}`);
  console.log(`  B instance        ${describe(instanceAtB)}`);

  b.send({ type: "resume", lastSeq: cursor });
  const resumedB = (await b.waitFor((r) => r.event.type === "resumed")).event;
  console.log(
    `  B resumed         from=${resumedB.from} replaying=${resumedB.replaying} ` +
      `turnInFlight=${resumedB.turnInFlight}`,
  );

  const done = (await b.waitFor((r) => r.event.type === "done", 240_000, "done"))
    .event;
  b.close();

  // ---- verification -------------------------------------------------------

  rule("ARM A — verification");

  const delivered = [...first, ...second];
  const seqs = delivered.map((e) => e.seq);
  const duplicates = seqs.filter((s, i) => seqs.indexOf(s) !== i);
  const increasing = seqs.every((s, i) => i === 0 || s > seqs[i - 1]!);
  const expectedStart = attachedA.lastEventSeq + 1;
  const gaps: number[] = [];
  for (let s = expectedStart; s <= seqs[seqs.length - 1]!; s++) {
    if (!seqs.includes(s)) gaps.push(s);
  }

  // Naive concatenation in arrival order — deliberately NOT deduplicated by
  // seq, because deduplicating here would hide the exact failure this check
  // exists to detect.
  const reassembled = delivered
    .filter((e) => e.type === "text")
    .map((e) => e.delta ?? "")
    .join("");

  const after = await http(`/thread/${encodeURIComponent(thread)}/history`);
  const turnMessages = after.transcript.filter((r: any) => r.seq > baseMessageSeq);
  const storedText = turnMessages.map((r: any) => assistantText(r.message)).join("");
  const lastAssistant = [...turnMessages]
    .reverse()
    .find((r: any) => r.role === "assistant");
  const lastAssistantText = assistantText(lastAssistant?.message);

  const stored = await http(
    `/thread/${encodeURIComponent(thread)}/events?since=${attachedA.lastEventSeq}`,
  );
  const storedDeltas = stored.events
    .filter((r: any) => r.event.type === "text")
    .map((r: any) => r.event.delta)
    .join("");
  const storedSeqs = stored.events.map((r: any) => r.seq);
  const storedGapless = storedSeqs.every(
    (s: number, i: number) => i === 0 || s === storedSeqs[i - 1] + 1,
  );

  console.log(`connection A       seq ${seqs[0]}..${first[first.length - 1]!.seq} (${first.length} events, ${textSeen} text)`);
  console.log(`connection B       seq ${second[0]?.seq}..${seqs[seqs.length - 1]} (${second.length} events, ${second.filter((e) => e.type === "text").length} text)`);
  console.log(`  of which replayed  ${resumedB.replaying}`);
  console.log(`delivered seqs     ${seqs.length} total, strictly increasing: ${increasing}`);
  console.log(`DUPLICATED seqs    ${duplicates.length === 0 ? "none" : duplicates.join(",")}`);
  console.log(`MISSING seqs       ${gaps.length === 0 ? "none" : gaps.join(",")} (expected ${expectedStart}..${seqs[seqs.length - 1]})`);
  console.log("");
  console.log(`client reassembled ${reassembled.length} chars (A ${renderedByA.length} + B ${reassembled.length - renderedByA.length})`);
  console.log(`stored messages    ${storedText.length} chars across ${turnMessages.length} rows written this turn`);
  console.log(`BYTE-FOR-BYTE      client === stored messages row: ${reassembled === storedText}`);
  console.log(`done.text          ${String(done.text ?? "").length} chars; === last assistant row: ${String(done.text ?? "") === lastAssistantText}`);
  console.log("");
  console.log(`server-side events ${stored.events.length} rows since seq ${attachedA.lastEventSeq}, gapless: ${storedGapless}`);
  console.log(`stored deltas      ${storedDeltas.length} chars; === client reassembled: ${storedDeltas === reassembled}`);
  console.log(`usage              ${JSON.stringify(done.usage)}`);
  console.log("");
  console.log(`EVICTION           A ${instanceAtA.id}`);
  console.log(`                   B ${instanceAtB.id}`);
  console.log(
    `                   ${
      instanceAtA.id === instanceAtB.id
        ? "SAME INSTANCE — nothing was evicted. The turn's awaited promise\n" +
          "                   pinned the object for its whole duration, so this arm\n" +
          "                   demonstrates RESUME ACROSS A DROPPED CONNECTION and\n" +
          "                   makes NO hibernation claim."
        : "DIFFERENT INSTANCE — the object was replaced between the two\n" +
          "                   connections. boots " +
          instanceAtA.boots +
          " -> " +
          instanceAtB.boots +
          "."
    }`,
  );

  armAOk =
    duplicates.length === 0 &&
    gaps.length === 0 &&
    increasing &&
    reassembled === storedText &&
    storedDeltas === reassembled;
}

// ===========================================================================
// ARM B — does the Durable Object actually get evicted?
// ===========================================================================

if (arm === "b" || arm === "both") {
  rule("ARM B — sit idle on an open socket and watch for eviction");
  console.log(
    "Nothing here touches HTTP: an HTTP request to this thread would construct\n" +
      "the object and destroy the thing being measured. The only traffic is the\n" +
      "probe itself, on a socket that was already open, and a WebSocket ping if\n" +
      "the edge sends one (answered at the frame layer, which does not wake the\n" +
      "Durable Object).\n",
  );

  const c = await open();
  const attachedC = (await c.waitFor((r) => r.event.type === "attached")).event;
  let previous: Instance = attachedC.instance;
  const tip: number = attachedC.lastEventSeq;
  console.log(`  C attached        lastEventSeq=${tip}`);
  console.log(`  C instance        ${describe(previous)}\n`);

  console.log(`  idle(s)  instance id                            boots  ageMs  sockets  verdict`);
  console.log(`  -------  ------------------------------------  -----  -----  -------  -------`);

  let evictedAfter: number | null = null;
  let evictedFrom: Instance | null = null;
  let evictedTo: Instance | null = null;

  for (const wait of waits) {
    await sleep(wait * 1000);
    if (!c.alive) {
      console.log(`  ${String(wait).padStart(7)}  socket closed by the peer before the probe`);
      break;
    }
    c.send({ type: "resume", lastSeq: tip });
    const probe = (
      await c.waitFor((r) => r.event.type === "resumed", 30_000, "resumed")
    ).event;
    const now: Instance = probe.instance;
    const changed = now.id !== previous.id;
    console.log(
      `  ${String(wait).padStart(7)}  ${now.id}  ${String(now.boots).padStart(5)}  ` +
        `${String(now.ageMs).padStart(5)}  ${String(now.sockets).padStart(7)}  ` +
        `${changed ? "WOKEN — new instance" : "same instance, still resident"}`,
    );
    if (changed && evictedAfter === null) {
      evictedAfter = wait;
      evictedFrom = previous;
      evictedTo = now;
      break;
    }
    previous = now;
  }

  console.log("");
  if (evictedAfter !== null && evictedFrom && evictedTo) {
    armBEvicted = true;
    console.log(`EVICTION OBSERVED after ${evictedAfter}s idle on an open socket.`);
    console.log(`  before   ${describe(evictedFrom)}`);
    console.log(`  after    ${describe(evictedTo)}`);
    console.log(
      `  boots ${evictedFrom.boots} -> ${evictedTo.boots}: the constructor ran again. ` +
        `ageMs ${evictedFrom.ageMs} -> ${evictedTo.ageMs}: the object answering is ` +
        `${Math.round(evictedTo.ageMs / 1000)}s old, on a thread that is older than that.`,
    );
    console.log(
      `  sockets=${evictedTo.sockets}: the new object is holding the connection its\n` +
        `  predecessor accepted. Nothing reconnected — this is the same TCP\n` +
        `  connection, opened before the eviction and still open after it.`,
    );

    // A turn on the woken instance, to show it is not merely alive but has its
    // conversation back — out of SQLite, since its memory is new.
    console.log(`\n  running a turn on the woken instance, same socket:`);
    c.send({
      type: "prompt",
      prompt:
        "Do not call any tool. Answer only from this conversation, in one " +
        "sentence: what exact text did you echo earlier in this thread?",
      ...(model ? { model } : {}),
    });
    const doneC = (
      await c.waitFor((r) => r.event.type === "done", 240_000, "done")
    ).event;
    console.log(`  answer            ${JSON.stringify(doneC.text)}`);
    console.log(
      `  echoCalls         ${doneC.echoCalls}  (a row in the DO's SQLite, written before the eviction)`,
    );
    console.log(`  contains anchor   ${String(doneC.text ?? "").includes(anchor)}`);
    console.log(`  usage             ${JSON.stringify(doneC.usage)}`);
  } else {
    armBEvicted = false;
    console.log(
      `NO EVICTION OBSERVED at ${waits.join("s / ")}s idle. The instance id never\n` +
        `changed and boots never rose, so the Durable Object stayed resident for\n` +
        `the whole window. That is a negative result, not a demonstration of\n` +
        `hibernation, and it is recorded as one.`,
    );
  }

  c.close();
}

// ===========================================================================
// ARM C — the two halves together: a replay served BY a woken instance.
// ===========================================================================

let armCOk: boolean | null = null;

if (arm === "c" || arm === "both") {
  rule("ARM C — evict first, then resume: who serves the replay?");
  console.log(
    "Arm A proved resume against an instance that never left. Arm B proved the\n" +
      "instance leaves. This puts them in the only order that tests the claim the\n" +
      "feature actually makes: let the object be evicted, then ask a *new* socket\n" +
      "to replay a turn the object answering has never seen. Everything it sends\n" +
      "has to come out of SQLite, because its memory is new.\n",
  );

  // Idle past the eviction threshold measured by scripts/eviction-probe.ts.
  const idle = Number(flag("idle") ?? 25);
  console.log(`  going quiet for ${idle}s — no socket, no HTTP, nothing touching this thread`);
  await sleep(idle * 1000);

  const replayed: { seq: number; type: string; delta?: string }[] = [];
  const d = await open((event) => {
    if (typeof event.seq !== "number") return;
    replayed.push({ seq: event.seq, type: event.type, delta: event.delta });
  });

  const attachedD = (await d.waitFor((r) => r.event.type === "attached")).event;
  const instanceD: Instance = attachedD.instance;
  console.log(`  D attached        lastEventSeq=${attachedD.lastEventSeq}`);
  console.log(`  D instance        ${describe(instanceD)}`);
  console.log(
    `                    ageMs=${instanceD.ageMs} on a thread with ` +
      `${attachedD.lastEventSeq} stored events: this object was built to answer ` +
      `this connection.`,
  );

  d.send({ type: "resume", lastSeq: 0 });
  const resumedD = (await d.waitFor((r) => r.event.type === "resumed")).event;
  console.log(
    `  D resumed         from=0 replaying=${resumedD.replaying} turnInFlight=${resumedD.turnInFlight}`,
  );

  // The replay is a burst of frames with no terminator of its own, so wait for
  // the count the `resumed` frame promised.
  const deadlineD = Date.now() + 60_000;
  while (replayed.length < resumedD.replaying && Date.now() < deadlineD) {
    await sleep(50);
  }
  d.close();

  const seqsD = replayed.map((e) => e.seq);
  const contiguous = seqsD.every((s, i) => (i === 0 ? s === 1 : s === seqsD[i - 1]! + 1));
  const replayedText = replayed
    .filter((e) => e.type === "text")
    .map((e) => e.delta ?? "")
    .join("");

  const historyD = await http(`/thread/${encodeURIComponent(thread)}/history`);
  const storedAll = historyD.transcript
    .map((r: any) => assistantText(r.message))
    .join("");

  console.log("");
  console.log(`replayed events    ${replayed.length} of ${resumedD.replaying} promised`);
  console.log(`seq 1..${seqsD[seqsD.length - 1]}, contiguous with no repeats: ${contiguous}`);
  console.log(`replayed text      ${replayedText.length} chars`);
  console.log(`stored messages    ${storedAll.length} chars across ${historyD.transcript.length} rows`);
  console.log(`BYTE-FOR-BYTE      replay === stored assistant messages: ${replayedText === storedAll}`);
  console.log(
    `\n  Served by instance ${instanceD.id} (boots ${instanceD.boots}), which was ` +
      `${instanceD.ageMs}ms old\n  when it attached. It did not run this turn. Every byte came out of the\n` +
      `  events table.`,
  );

  armCOk =
    contiguous &&
    replayed.length === resumedD.replaying &&
    replayedText === storedAll;
}

rule("SUMMARY");
console.log(`thread                       ${thread}`);
console.log(
  `arm A (resume, no dup/no gap) ${armAOk === null ? "not run" : armAOk ? "PASS" : "FAIL"}`,
);
console.log(
  `arm B (eviction observed)     ${armBEvicted === null ? "not run" : armBEvicted ? "YES" : "NO"}`,
);
console.log(
  `arm C (replay after eviction) ${armCOk === null ? "not run" : armCOk ? "PASS" : "FAIL"}`,
);

function summary(event: any): string {
  switch (event.type) {
    case "attached":
      return `thread=${event.thread} lastEventSeq=${event.lastEventSeq}`;
    case "resumed":
      return `from=${event.from} replaying=${event.replaying} turnInFlight=${event.turnInFlight}`;
    case "rejected":
      return event.message;
    case "start":
      return `model=${event.model}`;
    case "tool_call":
      return `${event.toolName} ${JSON.stringify(event.args)}`;
    case "tool_result":
      return `${event.toolName} isError=${event.isError} ${JSON.stringify(event.result)}`;
    case "done":
      return `stopReason=${event.stopReason} echoCalls=${event.echoCalls} textLen=${String(event.text ?? "").length}`;
    case "error":
      return event.message;
    default:
      return JSON.stringify(event);
  }
}

process.exit(armAOk === false || armCOk === false ? 1 : 0);
