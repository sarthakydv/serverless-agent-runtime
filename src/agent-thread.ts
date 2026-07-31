import { Agent } from "@earendil-works/pi-agent-core";
import type {
  AgentEvent,
  AgentMessage,
  AgentTool,
} from "@earendil-works/pi-agent-core";
import { DurableObject } from "cloudflare:workers";
import { offersSubprotocol, WS_SUBPROTOCOL } from "./auth";
import type { Env } from "./env";
import {
  FileStore,
  fsCheck,
  type FileStat,
  type FsCheckResult,
} from "./fs";
import { runCode, type RunJsResult } from "./code-mode";
import {
  createCapabilities,
  createFsBudget,
  type FsBudget,
  type SandboxCapabilities,
  type SandboxLogEntry,
} from "./sandbox";
import type { SandboxHost, SandboxProps } from "./sandbox-host";
import { runSpike, type SpikeResult } from "./isolate";
import { resolveModel } from "./model";
import { R2_SPIKE_PREFIX, roundTrip, type R2RoundTripResult } from "./r2";
import { parseClientMessage } from "./socket";
import { streamFn } from "./stream";
import { createThreadTools, describeTools, type ToolRegistry } from "./tools";
import {
  Transcript,
  type StoredEvent,
  type StoredMessage,
  type TranscriptWrite,
} from "./transcript";
import {
  addServed,
  addUsage,
  emptyServedModel,
  emptyTurnUsage,
  encodeFrame,
  servedModelOf,
  type InstanceInfo,
  type ServedModel,
  type SocketEvent,
  type StreamedEvent,
  type TurnUsage,
  type WireEvent,
} from "./wire";

/**
 * The per-connection state the runtime holds on our behalf while the Durable
 * Object is not in memory.
 *
 * `live` is the whole reason this exists. A socket is attached the moment the
 * upgrade completes, and `ctx.getWebSockets()` returns it from that instant —
 * so without a flag, a client that reconnects mid-turn would start receiving
 * *live* events before it has been sent the ones it *missed*, and would render
 * them out of order and then again on replay. A socket becomes live only at the
 * end of its replay, or when it sends a prompt of its own.
 *
 * It goes through `serializeAttachment` rather than a `Map` on the instance
 * because a `Map` is exactly the kind of state hibernation destroys: the DO can
 * be evicted between the upgrade and the resume frame, and the socket that
 * comes back must still know whether it had joined.
 */
interface Attachment {
  live: boolean;
  /** When the upgrade completed. Diagnostic; survives eviction with the socket. */
  since: number;
}

/**
 * The system prompt, and what it is deliberately not doing.
 *
 * It describes the filesystem and tells the model to use the tools rather than
 * answer from memory. It does **not** carry any security instruction, and
 * nothing in it is load-bearing for isolation — `docs/RESUME-CLAIMS.md` bullet 3
 * turns on that being true, and it stays true by there being nothing here to
 * remove. The per-tool contracts (which glob syntax, which regex constructs,
 * what a cap does) live in the tool descriptions, where the model reads them
 * next to the call it is about to make.
 */
const SYSTEM_PROMPT = [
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
].join(" ");

/**
 * One Durable Object per conversation thread. Its SQLite database is the whole
 * persistence layer — there is no external database.
 *
 * `tenantId` is captured here, in the constructor, from the DO's own identity.
 * It is never a method parameter, never something the model can supply, and
 * never something sandbox code can name. Everything tenant-scoped that gets
 * built later (the file table, the capability stubs) reads it from this field.
 */
export class AgentThread extends DurableObject<Env> {
  readonly tenantId: string;
  private readonly transcript: Transcript;

  /**
   * The thread's filesystem: this Durable Object's `files` table, spilling to
   * R2 above the measured threshold.
   *
   * It is constructed with `this.tenantId` — the value captured from the DO's
   * own identity a few lines above — so the R2 key prefix is bound here, at
   * construction, exactly like every other tenant-scoped thing in this class.
   * No method takes a tenant, and feat-015's capability stubs hand the sandbox
   * a narrow face on *this object* rather than the raw `R2` binding — see
   * {@link capabilities} and `src/sandbox.ts`.
   */
  private readonly fs: FileStore;

  /**
   * Whether a turn is running right now. **Deliberately the only piece of
   * per-turn state held in instance memory, and deliberately not persisted.**
   *
   * A running turn is an awaited promise inside `webSocketMessage`, which pins
   * this instance in memory for its whole duration — so within the lifetime the
   * flag describes, the flag cannot be lost. And if the instance *does* die,
   * losing the flag is the correct outcome: the turn it was guarding died with
   * it, and a lock persisted in SQLite would survive as a lock nothing will ever
   * release.
   *
   * Everything else a client needs is durable and instance-independent: the
   * thread identity is the Durable Object's own id, and the stream is the
   * `events` table. There is no socket set, no buffered text, and no cursor in
   * memory here — `this.ctx.getWebSockets()` enumerates the sockets from the
   * runtime instead, and each socket's own `serializeAttachment` holds whether
   * it has joined. That is what a woken instance reconstructs from.
   *
   * Note what this flag therefore means to a resuming client: `false` on a
   * thread whose last stored event is not `done` says the turn was cut off, not
   * that it is between tokens.
   */
  private turnInFlight = false;

  /**
   * When this instance was constructed. With {@link boots} and
   * {@link instanceId} it is how a woken instance is told apart from a live
   * one — see {@link InstanceInfo}.
   */
  private readonly constructedAt = Date.now();

  /**
   * How many times this class has been constructed for this thread, ever.
   *
   * A durable counter incremented **only** in the constructor, so it is a count
   * of constructor entries and nothing else. It is the half of the eviction
   * evidence that survives the eviction: a fresh instance can report that it is
   * the fourth, which no purely in-memory marker could do.
   *
   * Every wake writes one row. That is the cost of being able to prove a wake
   * happened, and it is paid once per instantiation, not once per request.
   */
  readonly boots: number;

  /**
   * Minted lazily, held only here, and never written down.
   *
   * Lazily because a Durable Object constructor is not a guaranteed place to
   * call into the crypto API; the first frame that reports identity is. The
   * value is still one per instance either way, which is the only property that
   * matters: if a client sees the same id before and after a disconnect, the
   * object it is talking to was never evicted, and any hibernation claim made
   * about that disconnect would be false.
   */
  private instanceIdValue: string | undefined;

  /**
   * feat-016 — the `ctx.fs` byte allowance of the execution now in flight.
   *
   * Instance memory, not storage, and that is right: it bounds one execution,
   * and an execution cannot outlive the instance running it. A budget persisted
   * in SQLite would survive as an allowance nothing ever refunded — the same
   * mistake `turnInFlight` avoids for the same reason.
   */
  private fsBudget: FsBudget = createFsBudget();

  /**
   * How many `runSandbox` calls are between their first and last line.
   *
   * The only thing it decides is whether {@link fsBudget} may be reset — see
   * {@link runSandbox}. Not a lock: nothing waits on it, and it does not stop a
   * second run starting.
   */
  private sandboxRunsInFlight = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);

    // `id.name` is present when the DO was addressed via idFromName, which is
    // how the router addresses it. The hex id is the fallback and is equally
    // stable.
    this.tenantId = ctx.id.name ?? ctx.id.toString();

    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key    TEXT PRIMARY KEY,
        value  INTEGER NOT NULL
      );
    `);

    // feat-015. `ctx.log` writes here, one row per line, so a line the sandbox
    // logged is committed before the call returns rather than living in an
    // array that dies with the isolate.
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS sandbox_logs (
        seq    INTEGER PRIMARY KEY,
        ts     INTEGER NOT NULL,
        level  TEXT NOT NULL,
        text   TEXT NOT NULL
      );
    `);

    // Must stay in the constructor body. Moved anywhere else it would count
    // requests, or wakes-that-did-something, instead of instantiations — and
    // the evidence rests on it counting exactly instantiations.
    this.boots = this.increment("boots");

    // Creates the `messages` and `events` tables if they are not there yet.
    // Runs on every wake, which is cheap and is what makes a cold DO able to
    // serve history without a separate migration step.
    this.transcript = new Transcript(ctx.storage);

    // Same story for `files`, and the same reason it is safe to do on every
    // wake: `CREATE TABLE IF NOT EXISTS` on an existing table is a no-op.
    this.fs = new FileStore(ctx.storage, env.R2, this.tenantId);
  }

  /** Increment the thread counter and return the new value. */
  bump(): number {
    return this.increment("counter");
  }

  /** Read the thread counter without touching it. */
  count(): number {
    return this.read("counter");
  }

  /** The tenant identity this instance is bound to. */
  tenant(): string {
    return this.tenantId;
  }

  /**
   * Load a dynamic worker from source and call it. The isolate is created from
   * inside the DO — the DO is the capability host, so this is where code mode
   * has to originate.
   */
  spike(): Promise<SpikeResult> {
    return runSpike(this.env.LOADER);
  }

  /**
   * feat-004 — R2 round-trip through the bucket the DO holds.
   *
   * Routed through the DO rather than the Worker for the same reason `spike` is:
   * the filesystem this binding backs will live in the DO, so the reachability
   * check originates where its first real user will. The key is namespaced by
   * the thread id only so two threads probing at once do not clobber each other
   * — the bucket itself is global, not per-thread.
   */
  r2RoundTrip(): Promise<R2RoundTripResult> {
    return roundTrip(this.env.R2, `${R2_SPIKE_PREFIX}${this.tenantId}`);
  }

  /**
   * feat-010's acceptance check: write 1 KB and 5 MB, then report the rows
   * SQLite actually holds and whether both read back byte-identical.
   *
   * It runs inside the DO because that is the only place the `files` table
   * exists — there is no external database to query it from, so "inspect the
   * row" has to happen here and travel out as data.
   */
  fsCheck(): Promise<FsCheckResult> {
    return fsCheck(this.fs, this.env.R2);
  }

  /**
   * Every row in the `files` table, metadata only.
   *
   * Deliberately a *different* route from the one that writes: feat-007 and
   * feat-008 corroborated their client-side claims by reading the DO's own
   * tables back through an independent path, and this is that path for the
   * filesystem. No content is returned — `storage` and `r2_key` are what say
   * where the bytes went.
   */
  files(): FileStat[] {
    return this.fs.stats();
  }

  /**
   * Put files into this thread's filesystem with no model and no sandbox in the
   * path — feat-017's seed files.
   *
   * It writes through `FileStore` directly, for the same reason {@link files}
   * reads that way: an eval task's starting state must not be produced by the
   * code the task is measuring. Seeding through `run_js` would work, but it
   * would make every task's setup depend on the sandbox, so a sandbox
   * regression would present as every task failing its checker rather than as a
   * broken setup — and a task that could not be seeded would be scored as a task
   * the agent got wrong.
   *
   * Content is base64 so a seed file can hold bytes that are not text. The same
   * `FileStore.write` runs, so the spillover threshold, the path cap and the
   * row ceiling all apply exactly as they do to a model's write.
   */
  async seedFiles(
    files: { path: string; base64: string }[],
  ): Promise<{ written: FileStat[] }> {
    const written: FileStat[] = [];
    for (const file of files) {
      const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
      written.push(await this.fs.write(file.path, bytes));
    }
    return { written };
  }

  /**
   * One file's bytes, base64, or `null` if there is no such file.
   *
   * The read half of the pair above, and the only route that returns file
   * *content*: {@link files} returns metadata precisely so that where the bytes
   * live can be corroborated without moving them. A checker needs the bytes, so
   * this exists and says so rather than being smuggled into {@link files}.
   */
  async readFile(
    path: string,
  ): Promise<{ path: string; base64: string | null }> {
    const bytes = await this.fs.read(path);
    if (bytes === null) return { path, base64: null };
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return { path, base64: btoa(binary) };
  }

  /**
   * The tools this thread hands the model, built once per turn.
   *
   * They close over `this.fs`, which was constructed with the tenant id captured
   * in the constructor. No tool takes a tenant, a bucket or a key — see
   * `src/tools/files.ts` — so there is nothing in a tool call the model could
   * fill in to reach another thread's rows.
   */
  private buildTools(): AgentTool<any>[] {
    return createThreadTools(
      this.fs,
      (text) => this.recordEcho(text),
      (code, input) => this.runSandbox(code, input),
    );
  }

  /**
   * feat-015 — everything the sandbox is allowed to do.
   *
   * **This is the only place the sandbox's authority is decided, and it is one
   * expression long on purpose.** `createCapabilities` is handed `this.fs` —
   * the `FileStore` constructed above with `this.tenantId`, which came from the
   * DO's own identity in the constructor — and a callback that writes a row in
   * this DO's SQLite. It is handed no binding: not `env.R2`, not `env.LOADER`,
   * not `env.ZAI_API_KEY`, not `this.ctx`. Whatever the sandbox can do, it does
   * through the three objects built here.
   *
   * It is a **public RPC method** because {@link SandboxHost} has to call it,
   * and a loopback binding reaches this class exactly the way the Worker does.
   * That is not a widening: everything on this class's RPC surface is already
   * reachable by the Worker, which is the trusted side. The sandbox is not on
   * that surface — it holds stubs for the three objects this returns, and
   * `src/sandbox.ts` is the argument about what those three can do.
   */
  capabilities(): SandboxCapabilities {
    return createCapabilities(
      this.fs,
      (level, text) => this.appendSandboxLog(level, text),
      // feat-016. The *current* budget, not a new one. Sandbox code can call
      // `env.host.capabilities()` as often as it likes and every call lands
      // here, so minting a budget in this method would hand a loop a fresh
      // allowance on every iteration. {@link runSandbox} owns the lifetime.
      this.fsBudget,
    );
  }

  /**
   * The loopback binding the isolate reaches {@link capabilities} through, with
   * this thread's id bound into its props.
   *
   * `this.tenantId` — captured in the constructor from the DO's own identity —
   * is written into `props` here, at the moment the binding is created, and it
   * is the only thing in there. Sandbox code cannot supply props, cannot read
   * them (`env.host.ctx` is not exposed over RPC — measured, see
   * `docs/DECISIONS.md`), and calls `capabilities()` with no arguments. There
   * is no parameter anywhere on this path that names a thread.
   */
  private sandboxHost(): Service<SandboxHost> {
    // `ctx.exports` is typed `Cloudflare.Exports`, which is `{}` until a
    // project declares `Cloudflare.GlobalProps`. Narrowed to the single export
    // this class uses rather than cast to `any`, so the shape stays checked.
    const exports = this.ctx.exports as unknown as {
      SandboxHost: (opts: { props: SandboxProps }) => Service<SandboxHost>;
    };
    return exports.SandboxHost({ props: { thread: this.tenantId } });
  }

  /**
   * Run one piece of source in a fresh isolate and complete its result.
   *
   * Everything that runs model-written code goes through here: the `run_js`
   * tool, and `POST /thread/:id/run`. Two callers, one path, so a probe cannot
   * accidentally be measuring a weaker sandbox than the model gets.
   *
   * **`POST /thread/:id/run` is why the second caller exists.** It drives this
   * with no model in the loop, so the sandbox's behaviour can be measured
   * without spending a token: what a syntax error reports, whether `console.log`
   * survives the boundary, what `envKeys` reads, whether outbound `fetch` is
   * really blocked. Every attack in `scripts/isolation-probe.ts` is a piece of
   * source posted to that route — ten of them, deployed, for zero model tokens.
   * It creates a billable Dynamic Worker per call, which is why it is behind the
   * shared-secret gate along with everything else except `/health`.
   *
   * The `hostLog` half is why this method exists rather than each caller calling
   * `runCode`: the `ctx.log` rows live in this DO's SQLite, and reading the ones
   * this run wrote needs a cursor taken *before* it started. `runCode` returns
   * an `IsolateRunResult`, which is a `RunJsResult` minus that field, so
   * forgetting this step is a type error rather than a silently empty log.
   */
  async runSandbox(code: string, input?: string): Promise<RunJsResult> {
    const before = this.read("sandbox_logs");

    // feat-016's `ctx.fs` byte budget. Reset only when nothing else is running,
    // which is the strict direction under concurrency: two runs that overlap
    // SHARE one allowance rather than each being handed a fresh one. Resetting
    // per run unconditionally would let N concurrent runs spend N budgets, and
    // five concurrent runs against one thread is a shape this repository has
    // already measured (see docs/DECISIONS.md on the 4-per-request Dynamic
    // Worker cap). `run_js` declares `executionMode: "sequential"`, so a model's
    // own batch never gets here concurrently; two HTTP callers still can.
    if (this.sandboxRunsInFlight === 0) this.fsBudget = createFsBudget();
    this.sandboxRunsInFlight++;

    try {
      const isolate = await runCode(
        this.env.LOADER,
        code,
        input,
        this.sandboxHost(),
      );
      return { ...isolate, hostLog: this.sandboxLogsSince(before) };
    } finally {
      // `finally`, because `runCode` returning is not the only way out — the
      // wall-clock abort unwinds through here too, and a counter that only
      // decremented on the happy path would drift up and permanently freeze
      // the budget at whatever the last runaway left it.
      this.sandboxRunsInFlight--;
    }
  }

  /**
   * Commit one `ctx.log` line and return the number this thread gave it.
   *
   * A row, not an array in memory: the point of `ctx.log` over `console.log` is
   * that the line is durable before the call returns, so it survives an isolate
   * that never returns one. Nothing in feat-015 kills an isolate mid-run —
   * feat-016 is what makes that matter — but building the property now is
   * cheaper than retrofitting it, and retrofitting it would change what
   * `ctx.log` means.
   */
  private appendSandboxLog(
    level: SandboxLogEntry["level"],
    text: string,
  ): number {
    const seq = this.increment("sandbox_logs");
    this.ctx.storage.sql.exec(
      `INSERT INTO sandbox_logs (seq, ts, level, text) VALUES (?, ?, ?, ?);`,
      seq,
      Date.now(),
      level,
      text,
    );
    return seq;
  }

  /** The `ctx.log` rows written after `seq`. Read back out of the table. */
  private sandboxLogsSince(seq: number): SandboxLogEntry[] {
    return this.ctx.storage.sql
      .exec<{ seq: number; level: string; text: string }>(
        `SELECT seq, level, text FROM sandbox_logs WHERE seq > ? ORDER BY seq;`,
        seq,
      )
      .toArray()
      .map((row) => ({
        seq: row.seq,
        level: row.level as SandboxLogEntry["level"],
        text: row.text,
      }));
  }

  /**
   * feat-013's count, read out of the tools that were actually constructed.
   *
   * T2.5 says to count the tools honestly. This is what "honestly" is worth
   * doing about it: the same call {@link runTurn} makes, described rather than
   * executed, so the number in `docs/DECISIONS.md` is a paste of what the
   * running Durable Object hands the model rather than a number maintained by
   * hand alongside the code.
   */
  tools(): ToolRegistry {
    return describeTools(this.buildTools());
  }

  /**
   * Accept the WebSocket upgrade. This is the thread's only turn transport —
   * `POST /chat` was removed in feat-007.
   *
   * A `fetch` handler rather than an RPC method because the Durable Object has
   * to be the peer that owns the socket, and the server half of the pair only
   * travels back out on a 101 response.
   *
   * **`ctx.acceptWebSocket`, not `server.accept()`.** The two differ in where
   * the connection lives: `server.accept()` would oblige this class to keep its
   * own `Set<WebSocket>` and its own listeners in instance memory — precisely
   * the state that does not survive eviction — whereas the hibernatable accept
   * hands socket ownership to the runtime and gives back
   * `this.ctx.getWebSockets()` as the fan-out list. Choosing it now is a
   * state-shape decision, so that feat-008 has nothing to unpick.
   *
   * The socket the runtime holds is what makes hibernation useful here: the DO
   * can be evicted with this connection still open, and the next frame the
   * client sends reconstructs the object and is delivered to it. What that does
   * *not* do on its own is prove anything — see {@link InstanceInfo} for the
   * three runtime-sourced fields that distinguish a woken instance from one
   * that never left.
   */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return errorResponse(
        "this route requires an `Upgrade: websocket` request",
        426,
      );
    }

    const [client, server] = Object.values(new WebSocketPair()) as [
      WebSocket,
      WebSocket,
    ];
    this.ctx.acceptWebSocket(server);

    // Attached, deliberately not live. Until this socket has resumed (or sent
    // a prompt) it receives no turn events at all, because a socket that
    // reconnected mid-turn must be sent what it missed *before* what is
    // happening now, and it cannot be sent both if the live stream is already
    // reaching it.
    server.serializeAttachment({
      live: false,
      since: Date.now(),
    } satisfies Attachment);

    // Where this thread's log currently ends. A client with no cursor of its
    // own resumes from here to skip the history; a client that has one ignores
    // this and resumes from what it actually saw.
    this.sendTo(server, {
      type: "attached",
      thread: this.tenantId,
      lastEventSeq: this.transcript.summary().lastEventSeq,
      instance: this.instance(),
    });

    // Echo only the plain label, never the subprotocol that carried the secret:
    // there is no reason for the handshake response to mirror a credential back
    // across the wire.
    const offered = request.headers.get("sec-websocket-protocol");
    const headers = offersSubprotocol(offered)
      ? { "sec-websocket-protocol": WS_SUBPROTOCOL }
      : undefined;

    return new Response(null, { status: 101, webSocket: client, headers });
  }

  /**
   * One client frame.
   *
   * This is also the hibernation entry point: if the instance was evicted while
   * this socket sat open, the runtime constructs the class again and delivers
   * the frame to the new object. Nothing in here reads instance memory that a
   * fresh object would not have — `turnInFlight` starts `false`, which is the
   * truth after a wake, and everything else comes out of SQLite or off the
   * socket's own attachment.
   *
   * A turn is awaited rather than detached: the pending promise is what keeps
   * the instance alive for the length of the turn, which is exactly why the
   * mid-stream disconnect in the acceptance check does *not* evict anything.
   */
  override async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    const parsed = parseClientMessage(message);
    if (!parsed.ok) {
      this.sendTo(ws, { type: "rejected", message: parsed.error });
      return;
    }

    if (parsed.message.type === "resume") {
      this.handleResume(ws, parsed.message.lastSeq);
      return;
    }

    // One turn at a time. A second prompt arriving mid-turn would interleave
    // two agent loops over one transcript, and the `events` table would record
    // an interleaving no client could untangle. Refused, not queued — the
    // caller finds out rather than waiting on something it cannot see.
    if (this.turnInFlight) {
      this.sendTo(ws, {
        type: "rejected",
        message: "a turn is already running on this thread",
      });
      return;
    }

    // Prompting joins the live stream at the tip, with no replay: a client
    // asking for a new turn is asking about what happens next, not about what
    // it missed. A client that wants both sends `resume` first, which is what
    // both clients in this repo do.
    this.setLive(ws);

    this.turnInFlight = true;
    try {
      await this.runTurn(parsed.message.prompt, parsed.message.model, ws);
    } finally {
      this.turnInFlight = false;
    }
  }

  /**
   * Replay everything after the client's cursor, then put it on the live
   * stream.
   *
   * **This method is synchronous, and that is the correctness argument.** A
   * turn may be committing and broadcasting events while it runs. Because there
   * is no `await` between reading the rows and marking the socket live, no
   * broadcast can interleave: the runtime cannot run another continuation in
   * the middle of a synchronous block. So the socket sees the replay in full
   * and then every subsequent event exactly once — nothing sent twice because
   * it was live during its own replay, and nothing dropped in the seam because
   * it was committed after the read but before the socket joined.
   *
   * A cursor ahead of the log is refused rather than clamped. It means the
   * client is holding a cursor from a different thread (or from a database that
   * no longer exists), and silently replaying zero events would look to it like
   * a successful resume onto a stream it is not actually synchronised with.
   */
  private handleResume(ws: WebSocket, lastSeq: number): void {
    const { lastEventSeq } = this.transcript.summary();
    if (lastSeq > lastEventSeq) {
      this.sendTo(ws, {
        type: "rejected",
        message:
          `cannot resume from seq ${lastSeq}: this thread's log ends at ` +
          `${lastEventSeq}`,
      });
      return;
    }

    const pending = this.transcript.eventsSince(lastSeq);

    // Sent before the events it describes, so a client knows how many frames
    // stand between it and the live stream instead of inferring it from a gap
    // in arrival times.
    this.sendTo(ws, {
      type: "resumed",
      thread: this.tenantId,
      from: lastSeq,
      replaying: pending.length,
      lastEventSeq,
      // False here with an unfinished transcript means the turn died with the
      // instance that was running it. The client is told so it can stop
      // waiting; nothing restarts it, because re-running a turn that already
      // spent tokens and wrote rows is a different feature.
      turnInFlight: this.turnInFlight,
      instance: this.instance(),
    });

    for (const row of pending) {
      this.sendTo(ws, { ...row.event, seq: row.seq });
    }

    this.setLive(ws);
  }

  /** Complete the closing handshake from our side. */
  override async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
  ): Promise<void> {
    // 1006 is "abnormal closure" and is not a code a peer is allowed to send
    // back; a tab that simply went away produces it.
    ws.close(code === 1006 ? 1000 : code, reason);
  }

  override async webSocketError(_ws: WebSocket, error: unknown): Promise<void> {
    console.error(`websocket error on thread ${this.tenantId}:`, error);
  }

  /**
   * Run one agent turn, persisting every event and broadcasting it to whatever
   * sockets are attached.
   *
   * `rejectedTo` is the socket that asked, used only for refusals that leave no
   * trace in the transcript (bad model id, missing key). Once the turn starts,
   * everything goes to every attached socket, because everything from that
   * point on is a row in the `events` table and the table has no notion of who
   * asked.
   */
  private async runTurn(
    prompt: string,
    modelId: string | undefined,
    rejectedTo: WebSocket,
  ): Promise<void> {
    // The key lives in the DO's env and nowhere else. It is read here, held in
    // a closure, and handed to the provider call. It is never written to
    // storage and never enters an isolate's scope.
    const apiKey = this.env.ZAI_API_KEY;
    if (!apiKey) {
      this.sendTo(rejectedTo, {
        type: "rejected",
        message: "ZAI_API_KEY is not configured",
      });
      return;
    }

    let model: ReturnType<typeof resolveModel>;
    try {
      model = resolveModel(modelId);
    } catch (err) {
      this.sendTo(rejectedTo, { type: "rejected", message: messageOf(err) });
      return;
    }

    // Events waiting for the message row they complete. `hold` defers an event
    // to the next transaction; every transaction writes held events first, so
    // an event can never be committed or sent out of sequence.
    let held: WireEvent[] = [];
    const hold = (event: WireEvent): void => {
      held.push(event);
    };

    /**
     * The only write path. One `Transcript.append` is one SQLite transaction,
     * so a message row and the events that complete it commit together or not
     * at all.
     *
     * Persist first, send second — unchanged from the POST transport, and the
     * reason the transport swap needed no rethink. The client is never shown a
     * `seq` that is not already durable and therefore not already resumable.
     */
    const commit = async (write: TranscriptWrite): Promise<void> => {
      const events =
        held.length > 0
          ? [...held, ...(write.events ?? [])]
          : (write.events ?? []);
      held = [];
      const { eventSeqs } = this.transcript.append({
        messages: write.messages,
        events,
      });
      for (let i = 0; i < events.length; i++) {
        this.broadcast({ ...events[i]!, seq: eventSeqs[i]! });
      }
    };

    const usage = emptyTurnUsage();
    // Which model the provider says answered, collected per assistant message
    // rather than asserted from `model.id`. See {@link ServedModel}.
    const served = emptyServedModel(model.id);

    const agent = new Agent({
      streamFn,
      getApiKey: () => apiKey,
      sessionId: this.tenantId,
      initialState: {
        systemPrompt: SYSTEM_PROMPT,
        model,
        tools: this.buildTools(),
        // The context for this turn comes out of SQLite, not out of memory. A
        // cold Durable Object — first request after a restart, an eviction, or
        // a redeploy — reconstructs the whole conversation here.
        messages: this.transcript.loadMessages(),
      },
    });

    agent.subscribe((event) => this.forward(event, commit, hold, usage, served));

    try {
      // Held, not sent: it commits in the same transaction as the user
      // message, which the loop emits a moment later. The two are the same
      // fact — this turn began — recorded in both tables.
      hold({ type: "start", model: model.id, thread: this.tenantId });
      await agent.prompt(prompt);

      // The loop reports provider failures through state, not by throwing.
      if (agent.state.errorMessage) {
        await commit({
          events: [{ type: "error", message: agent.state.errorMessage }],
        });
      }

      await commit({
        events: [
          {
            type: "done",
            text: lastAssistantText(agent.state.messages),
            echoCalls: this.read("echo_calls"),
            stopReason: lastStopReason(agent.state.messages),
            usage,
            served,
          },
        ],
      });
    } catch (err) {
      await commit({ events: [{ type: "error", message: messageOf(err) }] });
    }
  }

  /**
   * Send one event to every socket that has joined the live stream.
   *
   * The socket list comes from the runtime, not from a field on this instance.
   * That is the whole reason `ctx.acceptWebSocket` was used: there is no
   * in-memory registry to lose, so this works identically on an instance that
   * has just been reconstructed from hibernation. A send that throws is
   * swallowed — the socket is mid-close, and the `events` table is the record
   * of what happened, not the delivery.
   *
   * Sockets that are attached but not yet live are skipped. They are mid-resume
   * (or have not resumed at all), and sending them a live event would put it
   * ahead of the replay that is about to deliver it.
   */
  private broadcast(event: StreamedEvent): void {
    const frame = encodeFrame(event);
    for (const ws of this.ctx.getWebSockets()) {
      if (!this.attachmentOf(ws).live) continue;
      try {
        ws.send(frame);
      } catch {
        // Closing or closed. Nothing to do: the event is already durable.
      }
    }
  }

  /** Send one frame to one socket. */
  private sendTo(ws: WebSocket, event: StreamedEvent | SocketEvent): void {
    try {
      ws.send(encodeFrame(event));
    } catch {
      // Same as above.
    }
  }

  /**
   * This socket's state as the runtime is holding it. Anything unreadable is
   * treated as not-live: a socket whose attachment we cannot parse has not
   * demonstrably completed a replay, and the failure that loses events is
   * sending them early, not withholding them until the client resumes.
   */
  private attachmentOf(ws: WebSocket): Attachment {
    const raw = ws.deserializeAttachment();
    if (raw === null || typeof raw !== "object") {
      return { live: false, since: 0 };
    }
    const { live, since } = raw as Partial<Attachment>;
    return { live: live === true, since: typeof since === "number" ? since : 0 };
  }

  /** Put a socket on the live stream, keeping the rest of its attachment. */
  private setLive(ws: WebSocket): void {
    ws.serializeAttachment({
      ...this.attachmentOf(ws),
      live: true,
    } satisfies Attachment);
  }

  /**
   * Who is answering, read out of the runtime. See {@link InstanceInfo} — this
   * is the evidence that separates "the client reconnected" from "the Durable
   * Object was evicted and woken", and it is deliberately not something this
   * class asserts about itself.
   */
  private instance(): InstanceInfo {
    this.instanceIdValue ??= crypto.randomUUID();
    return {
      id: this.instanceIdValue,
      boots: this.boots,
      ageMs: Date.now() - this.constructedAt,
      sockets: this.ctx.getWebSockets().length,
    };
  }

  /**
   * Translate pi's agent events into the wire vocabulary and persist them.
   *
   * Which writes are paired, and why:
   *
   * - **deltas** are written through, one transaction each. They have no
   *   message counterpart — a delta is a fragment, not a message — and the
   *   resume cursor needs them durable as they arrive.
   * - **`tool_call`** is written through. The assistant message that requested
   *   it has already been committed by the time the tool starts.
   * - **`tool_result`** is held, so it lands in the same transaction as the
   *   tool-result message row the loop emits immediately after it. Same fact,
   *   both tables, one commit.
   * - **`message_end`** commits the message row together with anything held.
   */
  private async forward(
    event: AgentEvent,
    commit: (write: TranscriptWrite) => Promise<void>,
    hold: (event: WireEvent) => void,
    usage: TurnUsage,
    served: ServedModel,
  ): Promise<void> {
    switch (event.type) {
      case "message_update": {
        const inner = event.assistantMessageEvent;
        if (inner.type === "text_delta") {
          await commit({ events: [{ type: "text", delta: inner.delta }] });
        } else if (inner.type === "thinking_delta") {
          await commit({ events: [{ type: "thinking", delta: inner.delta }] });
        }
        return;
      }
      case "message_end": {
        const message = event.message;
        if ("role" in message && message.role === "assistant") {
          addUsage(usage, message.usage);
          addServed(served, servedModelOf(message));
        }
        await commit({ messages: [message] });
        return;
      }
      case "tool_execution_start":
        await commit({
          events: [
            {
              type: "tool_call",
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              args: event.args,
            },
          ],
        });
        return;
      case "tool_execution_end":
        hold({
          type: "tool_result",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          isError: event.isError,
          result: event.result?.details ?? event.result,
        });
        return;
      default:
        return;
    }
  }

  /**
   * The stored transcript for this thread. Read-only — it exists so the
   * persistence can be inspected rather than taken on trust, and so a client
   * has something to hydrate from.
   */
  history(): ThreadHistory {
    const stored = this.transcript.storedMessages();
    return {
      thread: this.tenantId,
      ...this.transcript.summary(),
      /** Rows that survive repair — what the next turn will actually send. */
      contextMessages: this.transcript.loadMessages().length,
      echoCalls: this.read("echo_calls"),
      // Reported for completeness, but note what an HTTP read of it means: this
      // request constructed the object it is describing, so a `boots` seen here
      // may have been caused by the act of looking. Eviction is only honestly
      // observed over a socket that was already open.
      instance: this.instance(),
      transcript: stored,
    };
  }

  /**
   * Replay for a resuming client: every event after `seq`, with the commit
   * timestamp. {@link handleResume} flattens these into `StreamedEvent`s at
   * send time; the timestamp is here because it is what shows which rows were
   * written in the same transaction.
   */
  eventsSince(seq: number): StoredEvent[] {
    return this.transcript.eventsSince(seq);
  }

  /**
   * Count an `echo` execution in the DO's own database and return the new
   * total. The model cannot see or guess this number, so its appearance in the
   * final answer is the evidence that the tool call went through the DO.
   */
  private recordEcho(_text: string): number {
    return this.increment("echo_calls");
  }

  private increment(key: string): number {
    const row = this.ctx.storage.sql
      .exec<{ value: number }>(
        `INSERT INTO meta (key, value) VALUES (?, 1)
         ON CONFLICT(key) DO UPDATE SET value = value + 1
         RETURNING value;`,
        key,
      )
      .one();
    return row.value;
  }

  private read(key: string): number {
    const row = this.ctx.storage.sql
      .exec<{ value: number }>(`SELECT value FROM meta WHERE key = ?;`, key)
      .toArray()[0];
    return row?.value ?? 0;
  }
}

/** What `GET /thread/:id/history` returns. */
export interface ThreadHistory {
  thread: string;
  messages: number;
  events: number;
  lastEventSeq: number;
  contextMessages: number;
  echoCalls: number;
  instance: InstanceInfo;
  transcript: StoredMessage[];
}

function lastAssistantText(messages: AgentMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message && "role" in message && message.role === "assistant") {
      return message.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("");
    }
  }
  return "";
}

function lastStopReason(messages: AgentMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message && "role" in message && message.role === "assistant") {
      return message.stopReason;
    }
  }
  return undefined;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorResponse(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }) + "\n", {
    status,
    headers: { "content-type": "application/json" },
  });
}
