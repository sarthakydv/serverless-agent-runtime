/**
 * The sandbox's capabilities (feat-015): `ctx.fs`, `ctx.http`, `ctx.log`.
 *
 * **Read this file as the security claim.** Everything the sandbox can reach is
 * an instance of one of the three classes below: model-written code is called as
 * `fn(input, ctx)` and `ctx` is `{fs, http, log}`, three RPC stubs for the three
 * objects here. It has no network of its own (`globalOutbound: null`, unchanged
 * from feat-014). So the question "can model-written code reach a credential?"
 * reduces to "does any public member of these three classes hand one out, or
 * hand out something a credential can be reached from?"
 *
 * (The stubs get to the isolate through a loopback binding — `src/sandbox-host.ts`
 * explains why one is needed and what it is careful not to be. It is plumbing;
 * the objects it carries are the ones below, unwrapped and uncopied.)
 *
 * Four properties make that question answerable by reading rather than by
 * testing. They are stated here and argued at length in `docs/DECISIONS.md`.
 *
 * ## 1. RPC is a copy boundary, not a shared object graph
 *
 * These objects live in the Durable Object's isolate. What the sandbox holds is
 * a *stub*: a proxy in a different isolate that turns a method call into a
 * message. Arguments are structured-cloned in, return values are structured-
 * cloned out. No reference to a `FileStore`, an `R2Bucket`, a `DurableObjectState`
 * or `env` is ever transferred, because structured clone cannot carry one and
 * only an {@link RpcTarget} is passed by reference. That is why a prototype-chain
 * walk from `ctx.fs` cannot arrive anywhere interesting: on the sandbox's side
 * there is no chain to walk, only a proxy that forwards names.
 *
 * ## 2. Held state is in `#private` fields, which are not properties
 *
 * Every field below is a JavaScript `#`-private field, not a TypeScript
 * `private` (which is a compile-time comment and leaves an ordinary enumerable
 * property behind at runtime). `#` fields are not properties: they are absent
 * from `Object.keys`, `Object.getOwnPropertyNames`, `JSON.stringify`, `in`, and
 * every reflective API in the language. There is no string that names one. So
 * even a caller *inside this isolate* holding one of these objects cannot read
 * `#store` — and the sandbox is not even inside this isolate.
 *
 * ## 3. The tenant id is not a parameter anywhere on this surface
 *
 * No method below takes a tenant, a bucket, or an R2 key. The tenant id reaches
 * the filesystem exactly once, in the Durable Object's constructor
 * (`new FileStore(ctx.storage, env.R2, this.tenantId)`), and from there it is
 * inside `#store`. There is nothing for sandbox code to overwrite, because there
 * is nothing it can name; and nothing for it to supply, because no method asks.
 *
 * ## 4. Nothing returned carries the tenant id back out
 *
 * `FileStore` returns a `FileStat` whose `r2Key` is `tenant/<id>/<sha256>`.
 * {@link SandboxFs} deliberately does **not** pass a `FileStat` through — it
 * copies out `path`, `kind` and `size` and drops `r2Key` and `storage`. Both
 * omissions are the point: the sandbox is told what it wrote, not where the
 * bytes went or under whose name.
 *
 * ## What is public here is what the sandbox can call
 *
 * Workers RPC exposes an `RpcTarget`'s public methods. So every public member of
 * these classes is part of the attack surface and every helper that does not
 * need to be one is a module-level function instead of a method. If you add a
 * method here, you are adding sandbox surface.
 */

import { RpcTarget } from "cloudflare:workers";
import type { FileStore } from "./fs";
import { MAX_FS_CALL_BYTES, MAX_FS_RUN_BYTES } from "./exec-limits";

/**
 * A capability refusing a request.
 *
 * Refusals **throw** rather than returning a falsy value, and the reason is the
 * same one that runs through feat-012 and feat-013: a refusal that comes back as
 * `null` is indistinguishable from "there was nothing there", and the failure
 * that matters is the one nobody notices. Thrown across the RPC boundary, this
 * reaches the sandbox as an ordinary exception the model can read and act on.
 */
export class SandboxError extends Error {
  override readonly name = "SandboxError";
}

/** One entry `ctx.log` wrote into the Durable Object's SQLite. */
export interface SandboxLogEntry {
  level: "info" | "warn" | "error";
  text: string;
  /**
   * The row number this Durable Object assigned. It comes out of the DO's own
   * counter, so it is a value the sandbox cannot compute — which is what makes
   * it evidence that the RPC call really crossed into the DO, in the same way
   * `echoCallsInThisThread` was evidence in feat-005.
   */
  seq: number;
}

/** One entry from {@link SandboxFs.list}. Deliberately not a `FileStat`. */
export interface SandboxDirEntry {
  path: string;
  kind: "file" | "dir";
  size: number;
}

/** What {@link SandboxFs.write} tells the sandbox about the write it did. */
export interface SandboxWriteResult {
  path: string;
  size: number;
}

/** What {@link SandboxHttp.fetch} brings back. */
export interface SandboxHttpResponse {
  status: number;
  /** The `content-type` header, or `null`. No other header is returned. */
  contentType: string | null;
  /**
   * `Location`, when the response was a redirect. Reported, never followed —
   * see {@link SandboxHttp.fetch}.
   */
  location: string | null;
  body: string;
  /** Body bytes actually read. Never more than {@link MAX_HTTP_BODY_BYTES}. */
  bytes: number;
  /** True when the body was cut at the cap, so a short body cannot be faked. */
  truncated: boolean;
}

/**
 * The origins `ctx.http` will talk to. Everything else is refused.
 *
 * An **origin** match (scheme + host + port), not a substring and not a suffix:
 * `https://example.com.attacker.test` and `http://example.com` are both
 * different origins and both refused. See {@link checkUrl}.
 *
 * `https://example.com` is here because a capability that refuses everything is
 * indistinguishable from a capability that is broken, so the refusal tests would
 * prove nothing without a positive control. It is IANA's reserved example
 * domain, it holds nothing, and it is the only host this list has ever had.
 * z.ai — the one origin in this system that a credential is ever sent to — is
 * deliberately not on it, though note that being on it would still not attach a
 * credential: there is no parameter on {@link SandboxHttp.fetch} that could
 * carry one and no header is set at the call site.
 */
export const HTTP_ALLOWLIST: readonly string[] = ["https://example.com"];

/** Most bytes `ctx.http` will read from one response. */
export const MAX_HTTP_BODY_BYTES = 64 * 1024;

/**
 * `ctx.fs` — this thread's filesystem, and nothing else's.
 *
 * A thin, deliberately narrow face on the same {@link FileStore} the seven file
 * tools use, which is also why `run_js` keeps `executionMode: "sequential"`:
 * from this feature onward, sandbox code and tool calls mutate the same table.
 *
 * **Why "another tenant's path" is not a spelling problem.** The `files` table
 * lives inside this Durable Object. There is no path namespace above it, no
 * mount, no symlink and no alias — `src/fs/` has no such concept, so there is
 * nothing to traverse *to*. `normalizePath` resolves `..` and refuses to resolve
 * past `/`, so the worst a traversal string can do is name a path in this same
 * table. And no path is ever an R2 key: R2 keys are minted in `FileStore.write`
 * as `tenant/<id>/<sha256 of the content>`, from a tenant id the sandbox cannot
 * name and a digest of bytes, so a caller-supplied string never reaches R2 at
 * all. Those two facts are structural, and the traversal tests in
 * `test/sandbox.test.ts` check them rather than establishing them.
 */
export class SandboxFs extends RpcTarget {
  /**
   * Constructed with the tenant id in the Durable Object's constructor, and
   * unreachable from here on: `#store` is not a property, so no string names it.
   */
  readonly #store: FileStore;

  /**
   * The per-execution byte budget (feat-016), **shared, not owned.**
   *
   * It is handed in rather than created here, and that is the whole design.
   * `env.host.capabilities()` is callable from sandbox code as often as it
   * likes, and each call builds a fresh `SandboxFs` — so a budget that lived on
   * this object would be reset by asking for a second one, and the cap would be
   * decorative. The Durable Object owns it and passes the same object to every
   * `SandboxFs` it builds for one execution.
   */
  readonly #budget: FsBudget;

  constructor(store: FileStore, budget: FsBudget) {
    super();
    this.#store = store;
    this.#budget = budget;
  }

  /**
   * Charge `bytes` against both caps, or refuse.
   *
   * Charged **before** the operation, not after: a budget that is checked after
   * the fact has already let the bytes through, and the point of the run budget
   * is that the 7 478th write does not happen rather than that it is regretted.
   */
  #spend(bytes: number, what: string): void {
    if (bytes > MAX_FS_CALL_BYTES) {
      throw new SandboxError(
        `${what} is ${bytes} bytes, over the ${MAX_FS_CALL_BYTES}-byte limit ` +
          "for a single ctx.fs call. Split it, or write a summary instead.",
      );
    }
    if (this.#budget.spent + bytes > MAX_FS_RUN_BYTES) {
      throw new SandboxError(
        `this run has already moved ${this.#budget.spent} bytes through ` +
          `ctx.fs and ${what} would take it past the ${MAX_FS_RUN_BYTES}-byte ` +
          "limit for one execution. This is almost always a loop that writes " +
          "on every pass. Nothing was written.",
      );
    }
    this.#budget.spent += bytes;
  }

  /**
   * The text at `path`, or `null` if nothing is there.
   *
   * Decoding is **strict**: content that is not valid UTF-8 throws instead of
   * arriving with replacement characters in it. A silently mangled string is a
   * wrong answer that looks like a right one, which is the failure mode this
   * repository keeps finding and refusing (feat-012's binary skip, feat-014's
   * returned `Map`).
   */
  async read(path: unknown): Promise<string | null> {
    const bytes = await this.#store.read(requireString(path, "path"));
    if (bytes === null) return null;
    // Charged on the way back, which is the only place it can be: the size is
    // not known until the row (or the R2 object) has been fetched. So this
    // bounds what crosses into the *sandbox*, not what the store loads — a
    // 5 MB file is still read into the Durable Object before it is refused.
    // Stated rather than implied, because it is the weaker of the two halves.
    this.#spend(bytes.byteLength, `${String(path)}`);
    try {
      // `ignoreBOM: true` keeps a leading U+FEFF as a character instead of
      // silently eating it, which is the same call feat-012's grep made ("a
      // UTF-8 BOM is content"). Two capabilities over one filesystem should not
      // disagree about how many characters a file has.
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes,
      );
    } catch {
      throw new SandboxError(
        `${String(path)} is not valid UTF-8, so it cannot be read as text`,
      );
    }
  }

  /**
   * Write text to `path`, creating parent directories.
   *
   * The return value is `{path, size}` and not the `FileStat` the store hands
   * back. `FileStat.r2Key` is `tenant/<id>/<sha256>` — returning it would post
   * the tenant id into the sandbox, which is exactly the thing this feature
   * claims is unreachable.
   */
  async write(path: unknown, content: unknown): Promise<SandboxWriteResult> {
    const encoded = new TextEncoder().encode(requireString(content, "content"));
    // Before the store is touched, so a refused write leaves no row, no R2
    // object and nothing to collect.
    this.#spend(encoded.byteLength, `writing ${String(path)}`);
    const stat = await this.#store.write(requireString(path, "path"), encoded);
    return { path: stat.path, size: stat.size };
  }

  /** The direct children of a directory. Same omissions as {@link write}. */
  list(path: unknown): SandboxDirEntry[] {
    return this.#store
      .list(requireString(path, "path"))
      .map((stat) => ({ path: stat.path, kind: stat.kind, size: stat.size }));
  }

  /** Delete a path, recursively if it is a directory. Returns rows removed. */
  remove(path: unknown): Promise<number> {
    return this.#store.remove(requireString(path, "path"));
  }
}

/**
 * `ctx.http` — an outbound GET, to an allowlisted origin, with no headers.
 *
 * Three narrowings, each of which removes a category of attack rather than
 * detecting one:
 *
 * - **The method takes a URL and nothing else.** No headers, no body, no method
 *   parameter. So there is no argument through which the sandbox could attach a
 *   credential, and none is added at the call site — the request is built here,
 *   from a URL and two literals.
 * - **The allowlist is checked on the origin**, before any request is made. An
 *   attacker-chosen URL is refused by {@link checkUrl}, which is a pure function
 *   and is where the interesting test cases live.
 * - **Redirects are reported, never followed** (`redirect: "manual"`). Following
 *   would let an allowlisted origin move the sandbox's request to an origin that
 *   is not on the list — the allowlist would then bound the first hop only.
 *
 * `globalOutbound: null` stays as feat-014 set it, so this is the sandbox's only
 * route to the network; a bare `fetch()` inside the isolate still gets workerd's
 * own refusal.
 */
export class SandboxHttp extends RpcTarget {
  async fetch(url: unknown): Promise<SandboxHttpResponse> {
    const target = checkUrl(requireString(url, "url"), HTTP_ALLOWLIST);

    const response = await fetch(target, {
      method: "GET",
      // Never "follow": see above. Never a headers object: there is nothing to
      // put in one, and an empty one here would be a place for a later edit to
      // put something.
      redirect: "manual",
    });

    const { text, bytes, truncated } = await readCapped(
      response,
      MAX_HTTP_BODY_BYTES,
    );

    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
      location: response.headers.get("location"),
      body: text,
      bytes,
      truncated,
    };
  }
}

/**
 * `ctx.log` — a line that reaches the Durable Object while the isolate is still
 * running.
 *
 * This is not a second `console.log`. `console` output is collected inside the
 * isolate and travels back in the response, so it exists only if the isolate
 * lives long enough to return one; a `ctx.log` line is a committed SQLite row
 * before the call returns. That distinction is currently only a design property
 * — nothing in feat-015 kills an isolate mid-run. **feat-016 is what makes it
 * matter**, and it is deliberately not claimed here.
 *
 * Each call returns the row number the Durable Object assigned it. The sandbox
 * cannot compute that number, so seeing it come back is what shows the RPC
 * reached the DO rather than being answered by something inside the isolate.
 */
export class SandboxLog extends RpcTarget {
  readonly #append: (level: SandboxLogEntry["level"], text: string) => number;

  constructor(append: (level: SandboxLogEntry["level"], text: string) => number) {
    super();
    this.#append = append;
  }

  info(...args: unknown[]): number {
    return this.#append("info", renderArgs(args));
  }

  warn(...args: unknown[]): number {
    return this.#append("warn", renderArgs(args));
  }

  error(...args: unknown[]): number {
    return this.#append("error", renderArgs(args));
  }
}

/**
 * Everything the sandbox is given. Three objects; there is no fourth field.
 *
 * This is exactly what `ctx` is in model-written code, and it is the whole of
 * the isolate's authority. If a field is ever added here it becomes sandbox
 * surface on the next line of code that runs, so adding one is a security
 * change and not a convenience.
 */
export interface SandboxCapabilities {
  fs: SandboxFs;
  http: SandboxHttp;
  log: SandboxLog;
}

/**
 * One execution's `ctx.fs` byte budget (feat-016).
 *
 * A mutable counter in a plain object, deliberately: it has to be *shared* by
 * every `SandboxFs` built during one run, and sharing is what an object
 * reference gives and a number does not. The Durable Object creates it and
 * `AgentThread.runSandbox` decides its lifetime — see {@link MAX_FS_RUN_BYTES}
 * for why it cannot live on the capability itself.
 */
export interface FsBudget {
  /** Bytes read plus bytes written so far in this execution. */
  spent: number;
}

/** A fresh budget, at zero. */
export function createFsBudget(): FsBudget {
  return { spent: 0 };
}

/**
 * Build the capabilities. Called by the Durable Object and nowhere else.
 *
 * `store` is the DO's `FileStore`, already carrying the tenant id from the DO
 * constructor. `appendLog` writes a row in the DO's SQLite and returns its
 * number. This module never touches storage or a binding itself: everything it
 * can do, it was handed.
 */
export function createCapabilities(
  store: FileStore,
  appendLog: (level: SandboxLogEntry["level"], text: string) => number,
  budget: FsBudget,
): SandboxCapabilities {
  return {
    fs: new SandboxFs(store, budget),
    http: new SandboxHttp(),
    log: new SandboxLog(appendLog),
  };
}

/**
 * Refuse a URL that is not on the allowlist, and hand back the one that is.
 *
 * A pure function, exported, because this is where the interesting cases are and
 * a test should be able to reach every one of them without a network:
 *
 * - **Origin equality, from `URL`'s own parser.** Not a prefix test, not
 *   `includes`, not a regex. `https://example.com.attacker.test/`,
 *   `https://attacker.test/?x=https://example.com` and
 *   `https://example.com:8443/` all have origins that are not in the list.
 * - **`https` only.** `http://example.com` is a different origin and is refused
 *   twice over.
 * - **No userinfo.** `https://user:pass@example.com` has the allowed origin —
 *   `URL.origin` drops userinfo — so the credential-shaped part of the URL is
 *   rejected explicitly rather than being allowed through by an origin check
 *   that cannot see it.
 * - **Percent-encoding is not a way in.** The check runs on `URL`'s parsed
 *   `origin`, after the parser has done whatever decoding it does, so there is
 *   no second spelling of a host for the check to miss.
 */
export function checkUrl(raw: string, allowlist: readonly string[]): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new SandboxError(`not a URL: ${raw}`);
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new SandboxError("a URL with credentials in it is refused");
  }
  if (parsed.protocol !== "https:") {
    throw new SandboxError(
      `only https is allowed, not ${parsed.protocol.replace(":", "")}`,
    );
  }
  if (!allowlist.includes(parsed.origin)) {
    throw new SandboxError(
      `${parsed.origin} is not an allowed origin. Allowed: ${allowlist.join(", ")}`,
    );
  }
  return parsed.toString();
}

/**
 * Read at most `maxBytes` of a response body, and say so when it stopped early.
 *
 * A bounded read rather than `response.text()`: the body comes from outside this
 * system, and `text()` would buffer whatever length it happened to be into the
 * Durable Object's memory. Decoding is lossy here, unlike {@link SandboxFs.read}
 * — these are somebody else's bytes, cut at an arbitrary offset by the cap, so
 * an incomplete final code point is expected rather than a sign of corruption.
 */
export async function readCapped(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; bytes: number; truncated: boolean }> {
  const body = response.body;
  if (body === null) return { text: "", bytes: 0, truncated: false };

  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
  let text = "";
  let bytes = 0;
  let truncated = false;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (bytes + value.byteLength > maxBytes) {
      const room = maxBytes - bytes;
      text += decoder.decode(value.subarray(0, room), { stream: true });
      bytes += room;
      truncated = true;
      await reader.cancel();
      break;
    }
    text += decoder.decode(value, { stream: true });
    bytes += value.byteLength;
  }

  return { text: text + decoder.decode(), bytes, truncated };
}

/**
 * A method argument that has to be a string.
 *
 * RPC arguments are structured-cloned from the sandbox, so they are whatever the
 * sandbox sent: an object, an array, `undefined`. Checked here so a capability
 * refuses with a sentence rather than failing somewhere further in with a
 * `TypeError` about a property of `undefined`.
 */
function requireString(value: unknown, name: string): string {
  if (typeof value !== "string") {
    throw new SandboxError(`${name} must be a string, not ${typeOf(value)}`);
  }
  return value;
}

function typeOf(value: unknown): string {
  return value === null ? "null" : typeof value;
}

/** `ctx.log`'s arguments, rendered the way a console would render them. */
function renderArgs(args: unknown[]): string {
  return args
    .map((value) => {
      if (typeof value === "string") return value;
      try {
        const text = JSON.stringify(value);
        return text === undefined ? String(value) : text;
      } catch {
        return `[unserializable ${typeof value}]`;
      }
    })
    .join(" ");
}
