/**
 * A WebSocket client built directly on a TCP socket, so no WebSocket library is
 * in the path at all.
 *
 * It exists because of one specific problem. The browser presents the shared
 * secret in `Sec-WebSocket-Protocol` (see src/auth.ts), and **Bun's WebSocket
 * client cannot exercise that path**: under Bun 1.2.15 it closes with 1002
 * against workerd whenever it offers any subprotocol at all — with or without
 * the secret, whether or not the server selects one. That left the browser's
 * auth path with no headless witness. This is that witness: it writes the
 * byte-for-byte handshake a browser writes, prints the raw 101 back, and
 * decodes frames itself.
 *
 *   bun scripts/raw-ws.ts <wss://host> [thread] [--auth subprotocol|header]
 *                         [--prompt "..."] [--model id]
 *
 * The secret comes from AGENT_SHARED_SECRET in the environment or .dev.vars,
 * never from argv.
 *
 * Read-only in spirit but it does spend tokens — it runs a real turn.
 */

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith("--"));
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};

const target = positional[0];
const thread = positional[1] ?? "feat007";
if (!target) {
  console.error(
    "usage: bun scripts/raw-ws.ts <wss://host> [thread] [--auth subprotocol|header] [--prompt text] [--model id]",
  );
  process.exit(2);
}

const url = new URL(target.replace(/^ws/, "http"));
const tls = url.protocol === "https:";
const port = Number(url.port || (tls ? 443 : 80));
const path = `/thread/${encodeURIComponent(thread)}/ws`;

const secret = await readSecret();
if (!secret) {
  console.error("AGENT_SHARED_SECRET not found in env or .dev.vars");
  process.exit(2);
}

const authMode = flag("auth") ?? "subprotocol";
const prompt =
  flag("prompt") ??
  "Use the echo tool to echo exactly: ws-token-stream. Then, in one paragraph of at least 120 words, explain what a Durable Object is and why its SQLite database makes a WebSocket stream resumable.";

const handshake = [
  `GET ${path} HTTP/1.1`,
  `Host: ${url.hostname}`,
  `Upgrade: websocket`,
  `Connection: Upgrade`,
  `Sec-WebSocket-Key: ${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))}`,
  `Sec-WebSocket-Version: 13`,
  // What a page opened from the filesystem sends. Included because it is part
  // of what makes the bare HTML client work without any CORS arrangement.
  `Origin: null`,
  authMode === "subprotocol"
    ? `Sec-WebSocket-Protocol: agent-stream, agent-secret.${base64url(secret)}`
    : `x-agent-secret: ${secret}`,
];

const t0 = performance.now();
const arrivals = new Set<number>();
let buffer = new Uint8Array(0);
let upgraded = false;
let deltas = 0;
let first: number | null = null;
let last = 0;
let rendered = "";

console.log(`connecting to ${tls ? "wss" : "ws"}://${url.hostname}:${port}${path}`);
console.log(`auth via ${authMode}, raw socket, no WebSocket library\n`);

const socket = await Bun.connect({
  hostname: url.hostname,
  port,
  tls,
  socket: {
    open(s) {
      s.write(handshake.join("\r\n") + "\r\n\r\n");
    },
    data(s, chunk) {
      buffer = concat(buffer, chunk);

      if (!upgraded) {
        const text = new TextDecoder().decode(buffer);
        const end = text.indexOf("\r\n\r\n");
        if (end === -1) return;
        console.log("--- handshake response, verbatim ---");
        console.log(text.slice(0, end));
        console.log("------------------------------------\n");
        upgraded = true;
        buffer = buffer.slice(end + 4);

        const frame: Record<string, unknown> = { type: "prompt", prompt };
        const model = flag("model");
        if (model) frame.model = model;
        s.write(mask(JSON.stringify(frame)));
        console.log(`+${ms()}ms  sent prompt (model=${model ?? "default"})`);
      }

      drain(s);
    },
    close() {
      console.log(`+${ms()}ms  socket closed`);
      process.exit(0);
    },
    error(_s, err) {
      console.error("socket error:", err);
      process.exit(1);
    },
  },
});

void socket;

function ms(): number {
  return Math.round(performance.now() - t0);
}

function base64url(value: string): string {
  return btoa(value).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** Client-to-server frames must be masked. One text frame, no fragmentation. */
function mask(text: string): Uint8Array {
  const payload = new TextEncoder().encode(text);
  const key = crypto.getRandomValues(new Uint8Array(4));
  const short = payload.length < 126;
  const header = short ? 6 : 8;
  const out = new Uint8Array(header + payload.length);
  out[0] = 0x81; // FIN + text
  if (short) {
    out[1] = 0x80 | payload.length;
  } else {
    out[1] = 0x80 | 126;
    out[2] = (payload.length >> 8) & 0xff;
    out[3] = payload.length & 0xff;
  }
  out.set(key, header - 4);
  for (let i = 0; i < payload.length; i++) {
    out[header + i] = payload[i]! ^ key[i % 4]!;
  }
  return out;
}

function drain(s: { write(data: Uint8Array): void; end(): void }): void {
  while (true) {
    if (buffer.length < 2) return;

    const opcode = buffer[0]! & 0x0f;
    let length = buffer[1]! & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buffer.length < 4) return;
      length = (buffer[2]! << 8) | buffer[3]!;
      offset = 4;
    } else if (length === 127) {
      if (buffer.length < 10) return;
      length = Number(
        new DataView(buffer.buffer, buffer.byteOffset + 2, 8).getBigUint64(0),
      );
      offset = 10;
    }
    // Server-to-client frames are never masked.
    if (buffer.length < offset + length) return;

    const payload = buffer.slice(offset, offset + length);
    buffer = buffer.slice(offset + length);
    const at = ms();

    if (opcode === 0x9) continue; // ping; the runtime answers these itself
    if (opcode === 0x8) {
      const code = payload.length >= 2 ? (payload[0]! << 8) | payload[1]! : 0;
      console.log(`+${at}ms  CLOSE code=${code}`);
      s.end();
      return;
    }
    if (opcode !== 0x1) continue;

    const event = JSON.parse(new TextDecoder().decode(payload));
    const seq = String(event.seq ?? "-").padStart(3);

    if (event.type === "text") {
      deltas++;
      arrivals.add(at);
      if (first === null) first = at;
      last = at;
      rendered += event.delta;
      console.log(
        `+${String(at).padStart(5)}ms  seq ${seq}  text       ${JSON.stringify(event.delta)}`,
      );
      continue;
    }

    console.log(
      `+${String(at).padStart(5)}ms  seq ${seq}  ${String(event.type).padEnd(10)} ${JSON.stringify(
        Object.fromEntries(
          Object.entries(event).filter(([k]) => k !== "type" && k !== "seq"),
        ),
      )}`,
    );

    if (event.type === "done") {
      console.log("");
      console.log(`text deltas               ${deltas}`);
      console.log(`distinct arrival ms       ${arrivals.size}`);
      console.log(`first delta               +${first}ms`);
      console.log(`last delta                +${last}ms`);
      console.log(`first -> last             ${first === null ? 0 : last - first}ms`);
      console.log(`reassembled from deltas   ${rendered.length} chars`);
      console.log(`done.text                 ${String(event.text ?? "").length} chars`);
      console.log(`byte-identical            ${rendered === (event.text ?? "")}`);
      s.end();
      return;
    }
  }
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
