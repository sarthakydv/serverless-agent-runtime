/**
 * A WebSocket client built directly on a TCP socket — no WebSocket library in
 * the path at all.
 *
 * It exists for two reasons, both of them constraints this project actually
 * hit rather than a preference for writing protocol code:
 *
 * 1. **Bun's client cannot exercise the browser's auth path.** Under Bun
 *    1.2.15, `new WebSocket(url, protocols)` closes with 1002 against workerd
 *    whenever it offers any subprotocol, with or without a secret. The bare
 *    HTML client presents the shared secret in `Sec-WebSocket-Protocol` (see
 *    `src/auth.ts`), so without this there is no headless witness for the path
 *    the browser uses. Located to Bun's client in feat-007: this file writes the
 *    byte-identical browser handshake and gets a conforming 101.
 * 2. **feat-008 needs a socket that can be killed the way a tab is killed.**
 *    Closing a `WebSocket` object sends a close frame and negotiates. A tab that
 *    goes away does not. {@link RawWebSocket.destroy} drops the TCP connection
 *    with no WebSocket close frame, which is what produces the abnormal
 *    closure the server actually has to survive.
 *
 * The secret is read from the environment or `.dev.vars` by
 * {@link readSharedSecret} and never taken from argv, because argv is visible
 * to every process on the machine.
 */

/** One decoded text frame, with the offset it arrived at. */
export interface ReceivedEvent {
  /** The parsed JSON body of the frame. */
  // `any` on purpose: the wire vocabulary is validated by the server, not here.
  event: any;
  /** Milliseconds since this connection's `t0`. */
  atMs: number;
}

export interface RawWebSocketOptions {
  /** `wss://host` or `ws://host` — origin only; `path` is separate. */
  origin: string;
  path: string;
  secret: string;
  /**
   * How to present the secret. `subprotocol` is the browser's path (a browser
   * cannot set a request header); `header` is what every non-browser client
   * uses. Both hit the same `checkAuth`.
   */
  auth?: "subprotocol" | "header";
  /** Called for every text frame as it arrives. */
  onEvent?: (received: ReceivedEvent) => void;
  /** Called once, when the connection ends, with the close code if there was one. */
  onClose?: (code: number | null) => void;
}

export class RawWebSocket {
  /** Every text frame received on this connection, oldest first. */
  readonly log: ReceivedEvent[] = [];
  /** The verbatim HTTP response to the upgrade, headers only. */
  handshakeResponse = "";

  private readonly t0 = performance.now();
  private socket: BunSocket | undefined;
  // `ArrayBufferLike` rather than the default `ArrayBuffer`: Bun hands the
  // socket's chunks over with that wider backing type, and narrowing here would
  // only move the mismatch to the assignment below.
  private buffer: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private upgraded = false;
  private closed = false;
  private closeCode: number | null = null;

  /** Continuation-frame reassembly. Small frames never need it; correctness does. */
  private fragments: Uint8Array[] = [];
  private fragmentOpcode = 0;

  /** How far {@link waitFor} has consumed {@link log}. */
  private cursor = 0;
  private waiters: Waiter[] = [];

  private constructor(private readonly options: RawWebSocketOptions) {}

  /** Open the connection and resolve once the 101 has come back. */
  static async connect(options: RawWebSocketOptions): Promise<RawWebSocket> {
    const client = new RawWebSocket(options);
    await client.open();
    return client;
  }

  /** Milliseconds since this connection opened. */
  ms(): number {
    return Math.round(performance.now() - this.t0);
  }

  /** Send one JSON frame. Client-to-server frames are masked, per RFC 6455. */
  send(body: unknown): void {
    if (!this.socket || this.closed) {
      throw new Error("send on a closed socket");
    }
    this.socket.write(encodeMasked(0x1, new TextEncoder().encode(JSON.stringify(body))));
  }

  /**
   * Close politely: a 1000 close frame, then FIN. What a well-behaved client
   * does when it is finished.
   */
  close(): void {
    if (!this.socket || this.closed) return;
    const payload = new Uint8Array([0x03, 0xe8]); // 1000
    try {
      this.socket.write(encodeMasked(0x8, payload));
    } catch {
      // Already gone; the FIN below is all that is left to do.
    }
    this.closed = true;
    this.socket.end();
  }

  /**
   * Drop the connection with **no WebSocket close frame** — the closest a
   * script gets to a tab being killed. The server sees an abnormal closure
   * (1006), which is the case that matters: a client that announces its
   * departure is the easy one.
   */
  destroy(): void {
    if (!this.socket || this.closed) return;
    this.closed = true;
    const socket = this.socket;
    // `terminate()` is an RST where available; `end()` is a bare FIN. Neither
    // sends a close frame, which is the property being exercised.
    if (typeof socket.terminate === "function") socket.terminate();
    else socket.end();
  }

  /** Whether this connection is still usable. */
  get alive(): boolean {
    return !this.closed;
  }

  /**
   * Wait for the next event matching `predicate`, consuming the log as it goes
   * so successive calls never re-match something already returned.
   */
  waitFor(
    predicate: (event: ReceivedEvent) => boolean,
    timeoutMs = 120_000,
    label = "an event",
  ): Promise<ReceivedEvent> {
    for (let i = this.cursor; i < this.log.length; i++) {
      if (predicate(this.log[i]!)) {
        this.cursor = i + 1;
        return Promise.resolve(this.log[i]!);
      }
    }
    this.cursor = this.log.length;

    return new Promise<ReceivedEvent>((resolve, reject) => {
      const waiter: Waiter = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          reject(new Error(`timed out after ${timeoutMs}ms waiting for ${label}`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  private async open(): Promise<void> {
    const url = new URL(this.options.origin.replace(/^ws/, "http"));
    const tls = url.protocol === "https:";
    const port = Number(url.port || (tls ? 443 : 80));
    const auth = this.options.auth ?? "subprotocol";

    const request = [
      `GET ${this.options.path} HTTP/1.1`,
      `Host: ${url.hostname}`,
      `Upgrade: websocket`,
      `Connection: Upgrade`,
      `Sec-WebSocket-Key: ${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))}`,
      `Sec-WebSocket-Version: 13`,
      // What a page opened from the filesystem sends. Part of what makes the
      // bare HTML client work with no CORS arrangement.
      `Origin: null`,
      auth === "subprotocol"
        ? `Sec-WebSocket-Protocol: agent-stream, agent-secret.${base64url(this.options.secret)}`
        : `x-agent-secret: ${this.options.secret}`,
    ].join("\r\n");

    const upgraded = Promise.withResolvers<void>();
    const timer = setTimeout(
      () => upgraded.reject(new Error("upgrade timed out after 20s")),
      20_000,
    );

    this.socket = (await Bun.connect({
      hostname: url.hostname,
      port,
      tls,
      socket: {
        open: (s: BunSocket) => {
          s.write(request + "\r\n\r\n");
        },
        data: (s: BunSocket, chunk: Uint8Array) => {
          this.buffer = concat(this.buffer, chunk);
          if (!this.upgraded) {
            const text = new TextDecoder().decode(this.buffer);
            const end = text.indexOf("\r\n\r\n");
            if (end === -1) return;
            this.handshakeResponse = text.slice(0, end);
            this.buffer = this.buffer.slice(end + 4);
            this.upgraded = true;
            clearTimeout(timer);
            if (/^HTTP\/1\.1 101/.test(this.handshakeResponse)) upgraded.resolve();
            else
              upgraded.reject(
                new Error(`upgrade refused:\n${this.handshakeResponse}`),
              );
          }
          this.drain(s);
        },
        close: () => {
          clearTimeout(timer);
          this.closed = true;
          this.options.onClose?.(this.closeCode);
          this.failWaiters(new Error("socket closed"));
        },
        error: (_s: BunSocket, err: unknown) => {
          clearTimeout(timer);
          this.closed = true;
          upgraded.reject(err instanceof Error ? err : new Error(String(err)));
          this.failWaiters(err instanceof Error ? err : new Error(String(err)));
        },
      },
    })) as BunSocket;

    await upgraded.promise;
  }

  private drain(socket: BunSocket): void {
    while (true) {
      if (this.buffer.length < 2) return;

      const first = this.buffer[0]!;
      const fin = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      let length = this.buffer[1]! & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = (this.buffer[2]! << 8) | this.buffer[3]!;
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        length = Number(
          new DataView(
            this.buffer.buffer,
            this.buffer.byteOffset + 2,
            8,
          ).getBigUint64(0),
        );
        offset = 10;
      }
      // Server-to-client frames are never masked.
      if (this.buffer.length < offset + length) return;

      const payload = this.buffer.slice(offset, offset + length);
      this.buffer = this.buffer.slice(offset + length);

      // A ping must be answered, or an idle connection is torn down by the
      // peer. That matters here specifically: this client's whole job in the
      // eviction arm is to sit quiet on an open socket for minutes, and a
      // dropped connection would be indistinguishable from the thing being
      // measured.
      if (opcode === 0x9) {
        try {
          socket.write(encodeMasked(0xa, payload));
        } catch {
          // Peer already gone.
        }
        continue;
      }
      if (opcode === 0xa) continue; // pong

      if (opcode === 0x8) {
        this.closeCode =
          payload.length >= 2 ? (payload[0]! << 8) | payload[1]! : 0;
        this.closed = true;
        socket.end();
        return;
      }

      // Text (0x1) and continuation (0x0). Reassembling rather than dropping
      // continuations: a silently discarded fragment would corrupt the very
      // byte-for-byte comparison this harness exists to make.
      if (opcode === 0x1 || opcode === 0x0) {
        if (opcode === 0x1) {
          this.fragments = [payload];
          this.fragmentOpcode = 0x1;
        } else {
          this.fragments.push(payload);
        }
        if (!fin) continue;
        if (this.fragmentOpcode !== 0x1) {
          this.fragments = [];
          continue;
        }
        const whole = this.fragments.reduce(concat, new Uint8Array(0));
        this.fragments = [];
        this.deliver(new TextDecoder().decode(whole));
      }
      // Binary or reserved: the server never sends either.
    }
  }

  private deliver(text: string): void {
    let event: unknown;
    try {
      event = JSON.parse(text);
    } catch {
      event = { type: "UNPARSEABLE", raw: text };
    }
    const received: ReceivedEvent = { event, atMs: this.ms() };
    this.log.push(received);
    this.options.onEvent?.(received);

    for (const waiter of [...this.waiters]) {
      if (!waiter.predicate(received)) continue;
      this.waiters = this.waiters.filter((w) => w !== waiter);
      clearTimeout(waiter.timer);
      this.cursor = this.log.length;
      waiter.resolve(received);
    }
  }

  private failWaiters(error: Error): void {
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.waiters = [];
  }
}

interface Waiter {
  predicate: (event: ReceivedEvent) => boolean;
  resolve: (event: ReceivedEvent) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** The subset of Bun's socket this uses. */
interface BunSocket {
  write(data: Uint8Array | string): number;
  end(): void;
  terminate?(): void;
}

/** Subprotocol values must be RFC 7230 tokens; this is encoding, not disguise. */
export function base64url(value: string): string {
  return btoa(value).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** One masked frame. Handles the 7-bit, 16-bit and 64-bit length forms. */
function encodeMasked(opcode: number, payload: Uint8Array): Uint8Array {
  const key = crypto.getRandomValues(new Uint8Array(4));
  const header =
    payload.length < 126 ? 6 : payload.length < 65536 ? 8 : 14;
  const out = new Uint8Array(header + payload.length);
  out[0] = 0x80 | opcode; // FIN + opcode
  if (payload.length < 126) {
    out[1] = 0x80 | payload.length;
  } else if (payload.length < 65536) {
    out[1] = 0x80 | 126;
    out[2] = (payload.length >> 8) & 0xff;
    out[3] = payload.length & 0xff;
  } else {
    out[1] = 0x80 | 127;
    new DataView(out.buffer).setBigUint64(2, BigInt(payload.length));
  }
  out.set(key, header - 4);
  for (let i = 0; i < payload.length; i++) {
    out[header + i] = payload[i]! ^ key[i % 4]!;
  }
  return out;
}

/**
 * One value out of the environment or `.dev.vars`.
 *
 * **Never from argv.** Command lines are visible to every process on the
 * machine, and one secret here has already been rotated once for being printed
 * somewhere it could be read.
 */
export async function readDevVar(name: string): Promise<string> {
  const fromEnv = process.env[name];
  if (fromEnv) return fromEnv;
  try {
    const text = await Bun.file(".dev.vars").text();
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line.startsWith(`${name}=`)) continue;
      return line.slice(name.length + 1).replace(/^"|"$/g, "");
    }
  } catch {
    // No .dev.vars. Fall through to the error below.
  }
  throw new Error(`${name} not found in the environment or .dev.vars`);
}

/** The shared secret that gates every route but `/health`. */
export function readSharedSecret(): Promise<string> {
  return readDevVar("AGENT_SHARED_SECRET");
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
