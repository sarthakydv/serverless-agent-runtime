/**
 * Headless WebSocket client. Runs one turn and prints every frame with the
 * millisecond it arrived.
 *
 * This is not a substitute for the acceptance check — feat-007's check is a
 * bare HTML client rendering tokens, and `public/client.html` is that. This
 * exists for two things the browser is bad at: exact, copyable arrival
 * timestamps, and exercising the `x-agent-secret` header path, which a browser
 * WebSocket cannot use at all.
 *
 *   bun scripts/ws-client.ts <wss://host> <thread> [--model glm-4.7]
 *                            [--auth header|subprotocol] [--prompt "..."]
 *
 * The secret comes from AGENT_SHARED_SECRET in the environment or .dev.vars.
 * It is never a command-line argument — argv is visible to every process on the
 * machine.
 *
 * ⚠️ `--auth subprotocol` does not work under Bun 1.2.15. Bun's WebSocket
 * client closes with 1002 against workerd whenever it offers *any* subprotocol,
 * whether or not the server selects one, and whether or not the secret is even
 * involved. It is a client bug, not a server one: a raw-socket client
 * performing the byte-identical browser handshake against the same route gets a
 * conforming 101 with `Sec-WebSocket-Protocol: agent-stream` and streams
 * normally, and so does Chrome. Measured; written up in docs/DECISIONS.md.
 * Use `--auth header` here and the browser client for the subprotocol path.
 *
 * ⚠️ Point it at the DEPLOYED host. Local `wrangler dev` coalesces the
 * provider's SSE body, which makes a correct incremental stream look batched.
 * See docs/DECISIONS.md.
 */

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith("--"));
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};

const host = positional[0];
const thread = positional[1] ?? "feat007";
if (!host) {
  console.error(
    "usage: bun scripts/ws-client.ts <wss://host> [thread] [--model id] [--auth header|subprotocol] [--prompt text]",
  );
  process.exit(2);
}

const secret = await readSecret();
if (!secret) {
  console.error("AGENT_SHARED_SECRET not found in env or .dev.vars");
  process.exit(2);
}

const authMode = flag("auth") ?? "header";
const url = `${host.replace(/\/+$/, "")}/thread/${encodeURIComponent(thread)}/ws`;
const prompt =
  flag("prompt") ??
  "Use the echo tool to echo exactly: ws-token-stream. Then, in one paragraph of at least 120 words, explain what a Durable Object is and why its SQLite database makes a WebSocket stream resumable.";

// Two ways to present the same secret. `header` is what a script or a server
// can do; `subprotocol` is the browser path, exercised here so the browser
// path is proven by something that prints exact numbers.
const ws =
  authMode === "subprotocol"
    ? new WebSocket(url, ["agent-stream", "agent-secret." + base64url(secret)])
    : new WebSocket(url, { headers: { "x-agent-secret": secret } } as never);

const t0 = performance.now();
const arrivals = new Set<number>();
let deltas = 0;
let first: number | null = null;
let last = 0;
let rendered = "";

console.log(`connecting to ${url}  (auth via ${authMode})`);

ws.addEventListener("open", () => {
  const frame: Record<string, unknown> = { type: "prompt", prompt };
  const model = flag("model");
  if (model) frame.model = model;
  ws.send(JSON.stringify(frame));
  console.log(`+${ms()}ms  open, sent prompt (model=${model ?? "default"})`);
});

ws.addEventListener("message", (event) => {
  const at = ms();
  const parsed = JSON.parse(String(event.data));
  const seq = String(parsed.seq ?? "-").padStart(3);

  if (parsed.type === "text") {
    deltas++;
    arrivals.add(at);
    if (first === null) first = at;
    last = at;
    rendered += parsed.delta;
    console.log(`+${String(at).padStart(5)}ms  seq ${seq}  text       ${JSON.stringify(parsed.delta)}`);
    return;
  }

  console.log(
    `+${String(at).padStart(5)}ms  seq ${seq}  ${String(parsed.type).padEnd(10)} ${JSON.stringify(
      Object.fromEntries(Object.entries(parsed).filter(([k]) => k !== "type" && k !== "seq")),
    )}`,
  );

  if (parsed.type === "done") {
    console.log("");
    console.log(`text deltas               ${deltas}`);
    console.log(`distinct arrival ms       ${arrivals.size}`);
    console.log(`first delta               +${first}ms`);
    console.log(`last delta                +${last}ms`);
    console.log(`first -> last             ${first === null ? 0 : last - first}ms`);
    console.log(`reassembled from deltas   ${rendered.length} chars`);
    console.log(`done.text                 ${String(parsed.text ?? "").length} chars`);
    console.log(`byte-identical            ${rendered === (parsed.text ?? "")}`);
    ws.close(1000, "done");
  }
});

ws.addEventListener("close", (event) => {
  console.log(`+${ms()}ms  close code=${(event as CloseEvent).code}`);
  process.exit(0);
});

ws.addEventListener("error", () => {
  console.error(`+${ms()}ms  connection error (a 401 from the gate looks like this too)`);
  process.exit(1);
});

function ms(): number {
  return Math.round(performance.now() - t0);
}

function base64url(value: string): string {
  return btoa(value).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function readSecret(): Promise<string | undefined> {
  if (process.env.AGENT_SHARED_SECRET) return process.env.AGENT_SHARED_SECRET;
  try {
    const text = await Bun.file(".dev.vars").text();
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line.startsWith("AGENT_SHARED_SECRET=")) continue;
      return line.slice("AGENT_SHARED_SECRET=".length).replace(/^"|"$/g, "");
    }
  } catch {
    // No .dev.vars. Fall through.
  }
  return undefined;
}
