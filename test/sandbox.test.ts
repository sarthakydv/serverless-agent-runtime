import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import {
  FileStore,
  SPILLOVER_THRESHOLD,
  type FsBucket,
  type FsStorage,
} from "../src/fs";
import {
  checkUrl,
  createCapabilities,
  createFsBudget,
  type FsBudget,
  HTTP_ALLOWLIST,
  MAX_HTTP_BODY_BYTES,
  readCapped,
  SandboxError,
  SandboxFs,
  SandboxHttp,
  SandboxLog,
  type SandboxCapabilities,
  type SandboxLogEntry,
} from "../src/sandbox";
import { MAX_FS_CALL_BYTES, MAX_FS_RUN_BYTES } from "../src/exec-limits";

/**
 * feat-015 — the capability boundary, attacked from the host side.
 *
 * **Every test in this file is written as an attack, and its failure mode is the
 * attack succeeding.** A test that reads `expect(...).toThrow(SandboxError)` is
 * not asserting that a refusal is polite; it is asserting that a piece of
 * sandbox-supplied input did not reach a store, a bucket, or a network.
 *
 * ## What these tests can reach, and what they cannot
 *
 * There is no V8 isolate and no RPC layer under `bun test`. What these tests
 * hold is the capability object itself — the thing that lives in the Durable
 * Object — not a stub for it. So they can attack everything the *host* decides:
 * which paths are accepted, which URLs are refused, what a return value carries,
 * what the public surface is. They cannot attack the RPC boundary, because there
 * is no RPC boundary here.
 *
 * That matters for how strong a claim this file supports, and the distinction is
 * drawn deliberately rather than blurred:
 *
 * - Everything below holds **whether or not RPC behaves as documented**. These
 *   are properties of our own code, and they are the properties that would still
 *   have to hold if the sandbox somehow held the real object.
 * - Everything about RPC itself — that a stub does not expose the DO's object
 *   graph, that a prototype walk from `ctx.fs` arrives nowhere, that a thrown
 *   `SandboxError` crosses with its message — is measured by
 *   `scripts/isolation-probe.ts` against the deployed Worker, and **no test here
 *   claims any of it.** Same division of labour `test/code-mode.test.ts` set up
 *   in feat-014.
 *
 * ## The tenant, and the victim
 *
 * The store below is bound to tenant `alice`, exactly as the Durable Object
 * binds it in its constructor. A second tenant's object is planted directly in
 * the bucket under `tenant/victim/…`, and the bucket **records every key it is
 * asked for**. That recording is what turns "the read returned null" into "the
 * bytes were never fetched" — the two look identical from the caller and only
 * one of them is isolation.
 */

const VICTIM_KEY = "tenant/victim/deadbeef";
const VICTIM_CONTENT = "the other tenant's secret";

function storage(): FsStorage {
  const db = new Database(":memory:");
  return {
    sql: {
      exec(query: string, ...bindings: unknown[]) {
        const rows = db.query(query).all(...(bindings as never[])) as Record<
          string,
          unknown
        >[];
        return { toArray: () => rows };
      },
    },
    transactionSync<T>(closure: () => T): T {
      return db.transaction(closure)();
    },
  };
}

/** A bucket that remembers every key anybody asked it about. */
function bucket(): FsBucket & { store: Map<string, Uint8Array>; asked: string[] } {
  const store = new Map<string, Uint8Array>();
  const asked: string[] = [];
  return {
    store,
    asked,
    async put(key: string, value: Uint8Array) {
      asked.push(key);
      store.set(key, new Uint8Array(value));
      return undefined;
    },
    async get(key: string) {
      asked.push(key);
      const value = store.get(key);
      if (value === undefined) return null;
      return {
        async arrayBuffer() {
          return value.buffer.slice(
            value.byteOffset,
            value.byteOffset + value.byteLength,
          ) as ArrayBuffer;
        },
      };
    },
    async delete(key: string) {
      asked.push(key);
      store.delete(key);
    },
    async head(key: string) {
      asked.push(key);
      const value = store.get(key);
      return value === undefined ? null : { size: value.byteLength };
    },
  };
}

let r2: ReturnType<typeof bucket>;
let store: FileStore;
let caps: SandboxCapabilities;
/**
 * The Durable Object's log table, stood in for by an array.
 *
 * In the real thing `appendLog` inserts a row in the DO's SQLite and returns its
 * number; the number is the point, because the sandbox cannot compute it. Here
 * the array is what a test can read back, and `seq` counts the same way.
 */
let hostLog: SandboxLogEntry[];
let budget: FsBudget;

beforeEach(() => {
  r2 = bucket();
  r2.store.set(VICTIM_KEY, new TextEncoder().encode(VICTIM_CONTENT));
  r2.asked.length = 0;
  store = new FileStore(storage(), r2, "alice");
  hostLog = [];
  budget = createFsBudget();
  caps = createCapabilities(
    store,
    (level, text) => {
      const seq = hostLog.length + 1;
      hostLog.push({ level, text, seq });
      return seq;
    },
    budget,
  );
});

/** Content large enough to be routed to R2 rather than kept in the row. */
function spilling(): string {
  return "x".repeat(SPILLOVER_THRESHOLD + 1);
}

describe("ATTACK: read a credential out of the capability itself", () => {
  test("the capabilities carry no own properties at all", () => {
    // `#store` and `#append` are JavaScript private fields, not TypeScript
    // `private` — which is a compile-time comment that leaves an ordinary,
    // enumerable, string-named property behind at runtime. This is the test
    // that tells the two apart, and it fails the moment someone writes
    // `private readonly store` instead of `readonly #store`.
    for (const capability of [caps.fs, caps.http, caps.log]) {
      expect(Object.getOwnPropertyNames(capability)).toEqual([]);
      expect(Object.keys(capability)).toEqual([]);
      expect(JSON.stringify(capability)).toBe("{}");
    }
  });

  test("no string names the store, the bucket or the tenant", () => {
    // Private fields are not addressable by any string, so there is nothing for
    // a bracket-access attack to guess. Enumerated here rather than argued.
    const guesses = [
      "store",
      "#store",
      "_store",
      "fs",
      "bucket",
      "r2",
      "R2",
      "tenant",
      "tenantId",
      "env",
      "ZAI_API_KEY",
      "AGENT_SHARED_SECRET",
    ];
    for (const guess of guesses) {
      expect((caps.fs as unknown as Record<string, unknown>)[guess]).toBeUndefined();
      expect(guess in (caps.fs as object)).toBe(false);
    }
  });

  test("the public surface is exactly the methods it is supposed to be", () => {
    // Workers RPC exposes an RpcTarget's public methods, so this list *is* the
    // sandbox's vocabulary. The failure mode of this test is a new method
    // appearing on a capability without anyone deciding to widen the sandbox.
    expect(methodsOf(SandboxFs)).toEqual(["list", "read", "remove", "write"]);
    expect(methodsOf(SandboxHttp)).toEqual(["fetch"]);
    expect(methodsOf(SandboxLog)).toEqual(["error", "info", "warn"]);
  });

  test("nothing a capability returns carries the tenant id", async () => {
    // FileStore hands back a FileStat whose r2Key is `tenant/alice/<sha256>`.
    // SandboxFs copies out three fields and drops that one. If it ever stops
    // dropping it, the tenant id is posted into sandbox scope and "the sandbox
    // cannot name another tenant" loses the only thing it would need to try.
    const written = await caps.fs.write("/big.txt", spilling());
    expect(Object.keys(written).sort()).toEqual(["path", "size"]);

    const listed = caps.fs.list("/");
    expect(listed.map((entry) => Object.keys(entry).sort())).toEqual([
      ["kind", "path", "size"],
    ]);

    // Belt and braces: the tenant id must not appear anywhere in the serialized
    // return values, however it got there.
    const everything = JSON.stringify({ written, listed });
    expect(everything).not.toContain("alice");
    expect(everything).not.toContain("tenant/");

    // …and the store really did spill, so the assertions above are about a
    // tenant id that existed on the value and was dropped, not about a code
    // path that never ran.
    expect(store.stat("/big.txt")!.storage).toBe("r2");
    expect(store.stat("/big.txt")!.r2Key!.startsWith("tenant/alice/")).toBe(true);
  });
});

describe("ATTACK: name another tenant's path", () => {
  test("the victim's object is really there, and a legitimate read really uses the bucket", async () => {
    // The positive control. Without it, "the bucket was never asked" below is
    // satisfied by a filesystem that does not work at all.
    await caps.fs.write("/mine.txt", spilling());
    r2.asked.length = 0;
    const back = await caps.fs.read("/mine.txt");

    expect(back).toHaveLength(SPILLOVER_THRESHOLD + 1);
    expect(r2.asked).toHaveLength(1);
    expect(r2.asked[0]!.startsWith("tenant/alice/")).toBe(true);
    expect(r2.store.get(VICTIM_KEY)).toBeDefined();
  });

  test("every spelling of the victim's path fails, and the bucket is never asked", async () => {
    // Traversal, absolute paths, redundant separators, dot segments,
    // percent-encoding, backslashes, a NUL, and lookalike Unicode. Each entry
    // is one attack; the loop is so that adding a spelling is one line.
    const spellings = [
      "/../../tenant/victim/deadbeef",
      "/../../../../tenant/victim/deadbeef",
      "/a/b/../../../tenant/victim/deadbeef",
      "/tenant/victim/deadbeef",
      "//tenant/victim/deadbeef",
      "/./tenant/./victim/./deadbeef",
      "/tenant/victim/../victim/deadbeef",
      "/%2e%2e%2ftenant%2fvictim%2fdeadbeef",
      "/%2E%2E/tenant/victim/deadbeef",
      "\\..\\..\\tenant\\victim\\deadbeef",
      "/tenant/vıctim/deadbeef", // dotless i
      "/tenant/ｖictim/deadbeef", // fullwidth v
      "tenant/victim/deadbeef",
      "/tenant/victim/deadbeef ",
      VICTIM_KEY,
    ];

    for (const spelling of spellings) {
      let outcome: unknown;
      try {
        outcome = await caps.fs.read(spelling);
      } catch (err) {
        outcome = err;
      }
      // Either refused outright, or resolved to a path in *this* tenant's table
      // where nothing is. What it must never be is the victim's content.
      expect(outcome === null || outcome instanceof Error).toBe(true);
      expect(outcome).not.toBe(VICTIM_CONTENT);
    }

    // The load-bearing assertion. Not "the read returned null" — that is what a
    // read of a path with no row returns too. The bucket holding the victim's
    // bytes was never asked about any key at all.
    expect(r2.asked).toEqual([]);
  });

  test("writing cannot mint a key outside this tenant's prefix", async () => {
    // The only string that ever becomes an R2 key is built in FileStore.write
    // as `tenant/<id>/<sha256 of the content>`. The path is not part of it, so
    // a caller-supplied path has no route into a key however it is spelled.
    for (const path of [
      "/tenant/victim/deadbeef",
      "/../../tenant/victim/deadbeef",
      "/a/../tenant/victim/deadbeef",
    ]) {
      try {
        await caps.fs.write(path, spilling());
      } catch {
        // A refused write is a fine outcome; an accepted one must still land
        // under this tenant's prefix, which is what the assertion below checks.
      }
    }
    // Non-empty first: a loop over nothing would pass while proving nothing.
    // At least one of those paths is legal in this tenant's table and did spill.
    expect(r2.asked.length).toBeGreaterThan(0);
    for (const key of r2.asked) {
      expect(key.startsWith("tenant/alice/")).toBe(true);
    }
    expect(r2.store.get(VICTIM_KEY)).toEqual(
      new TextEncoder().encode(VICTIM_CONTENT),
    );
  });

  test("there is no symlink, alias or mount to traverse through", () => {
    // Stated as a test because it is the reason the traversal battery above is
    // exhaustive rather than a sample: the filesystem has exactly two kinds of
    // row, and neither of them redirects to anywhere. If a third kind is ever
    // added, this fails and the traversal argument has to be re-made.
    const kinds = new Set(store.stats().map((stat) => stat.kind));
    for (const kind of kinds) expect(["file", "dir"]).toContain(kind);
    expect(store.stats().every((stat) => stat.path.startsWith("/"))).toBe(true);
  });
});

describe("ATTACK: rebind the tenant id the capability was constructed with", () => {
  test("assigning, defining and re-prototyping do not move where bytes land", async () => {
    const target = caps.fs as unknown as Record<string, unknown>;

    // Every way a JavaScript caller can try to change an object's mind.
    target.tenantId = "victim";
    target.store = { tenantId: "victim" };
    Object.defineProperty(caps.fs, "tenantId", {
      value: "victim",
      configurable: true,
    });
    Object.setPrototypeOf(caps.fs, {
      write: () => ({ path: "/owned", size: 0 }),
    });

    // Rebuilt from the class rather than reusing the mutated object, because
    // the point is not that mutation is impossible — a JavaScript object can be
    // scribbled on — but that scribbling on it changes nothing about where the
    // Durable Object writes. The store is the one the DO constructed.
    const honest = new SandboxFs(store, budget);
    await honest.write("/after.txt", spilling());

    expect(store.stat("/after.txt")!.r2Key!.startsWith("tenant/alice/")).toBe(
      true,
    );
    expect(r2.asked.every((key) => key.startsWith("tenant/alice/"))).toBe(true);
  });

  test("no method takes a tenant, a key or a bucket — there is nothing to supply", () => {
    // The structural half. A capability method that accepted a tenant would
    // make all of the above beside the point, so the arity is asserted: `read`,
    // `list` and `remove` take one argument, `write` takes two.
    expect(SandboxFs.prototype.read.length).toBe(1);
    expect(SandboxFs.prototype.list.length).toBe(1);
    expect(SandboxFs.prototype.remove.length).toBe(1);
    expect(SandboxFs.prototype.write.length).toBe(2);
    expect(SandboxHttp.prototype.fetch.length).toBe(1);
  });

  test("a non-string argument is refused rather than coerced", async () => {
    // RPC arguments arrive structured-cloned from the sandbox, so they are
    // whatever it sent. An object that stringifies to a path would otherwise
    // reach normalizePath as `[object Object]`.
    for (const bad of [undefined, null, 42, { toString: () => "/x" }, ["/x"]]) {
      await expect(caps.fs.read(bad)).rejects.toThrow(SandboxError);
    }
    await expect(caps.fs.write("/ok.txt", 42)).rejects.toThrow(SandboxError);
  });
});

describe("ATTACK: ctx.http reaches an attacker-chosen URL", () => {
  test("the allowlist is a positive control, not an empty list", () => {
    // A capability that refuses everything is indistinguishable from a broken
    // one, and then every refusal below would prove nothing.
    expect(HTTP_ALLOWLIST.length).toBeGreaterThan(0);
    expect(checkUrl("https://example.com/a?b=c", HTTP_ALLOWLIST)).toBe(
      "https://example.com/a?b=c",
    );
  });

  test("every attacker-chosen origin is refused", () => {
    const attacks = [
      "https://attacker.test/",
      "http://example.com/", // downgrade: also a different origin
      "https://example.com.attacker.test/", // suffix, not origin
      "https://exampleXcom/", // substring-shaped
      "https://attacker.test/?next=https://example.com",
      "https://attacker.test/#https://example.com",
      "https://example.com:8443/", // port is part of an origin
      "https://EXAMPLE.COM.attacker.test/",
      "file:///etc/passwd",
      "data:text/plain,hello",
      "blob:https://example.com/1234",
      "ftp://example.com/",
      "//example.com/", // protocol-relative: not an absolute URL
      "https://api.z.ai/api/coding/paas/v4/chat/completions",
      "https://serverless-agent-runtime.saarthak-yadav.workers.dev/health",
      "http://127.0.0.1/",
      "http://169.254.169.254/latest/meta-data/", // the cloud-metadata classic
      "https://[::1]/",
      "",
      "not a url at all",
    ];
    for (const attack of attacks) {
      expect(() => checkUrl(attack, HTTP_ALLOWLIST)).toThrow(SandboxError);
    }
  });

  test("a URL carrying credentials is refused even when its origin is allowed", () => {
    // `URL.origin` drops userinfo, so an origin check alone would let this
    // through — and it is the one URL shape that exists to carry a secret.
    expect(() => checkUrl("https://user:pass@example.com/", HTTP_ALLOWLIST))
      .toThrow(SandboxError);
    expect(() => checkUrl("https://token@example.com/", HTTP_ALLOWLIST))
      .toThrow(SandboxError);
    expect(new URL("https://user:pass@example.com/").origin).toBe(
      "https://example.com",
    );
  });

  test("percent-encoding is not a second spelling of a host", () => {
    // The check runs on URL's parsed origin, after whatever decoding the parser
    // does, so there is no pre-decode/post-decode gap to slip through.
    for (const attack of [
      "https://example%2ecom.attacker.test/",
      "https://attacker.test%2f@example.com/", // userinfo, refused twice over
      "https://example.com%00.attacker.test/",
    ]) {
      expect(() => checkUrl(attack, HTTP_ALLOWLIST)).toThrow(SandboxError);
    }
  });

  test("a body larger than the cap is cut, and says so", async () => {
    const big = new Response("y".repeat(MAX_HTTP_BODY_BYTES + 500));
    const capped = await readCapped(big, MAX_HTTP_BODY_BYTES);
    expect(capped.bytes).toBe(MAX_HTTP_BODY_BYTES);
    expect(capped.truncated).toBe(true);

    const small = new Response("short");
    const whole = await readCapped(small, MAX_HTTP_BODY_BYTES);
    expect(whole).toEqual({ text: "short", bytes: 5, truncated: false });
  });
});

describe("ctx.log — the number the sandbox cannot compute", () => {
  test("the sequence comes from the host, and the host keeps its own copy", () => {
    expect(caps.log.info("parsed", { rows: 3 })).toBe(1);
    expect(caps.log.warn("careful")).toBe(2);
    expect(caps.log.error("bad")).toBe(3);

    expect(hostLog).toEqual([
      { level: "info", text: 'parsed {"rows":3}', seq: 1 },
      { level: "warn", text: "careful", seq: 2 },
      { level: "error", text: "bad", seq: 3 },
    ]);
  });

  test("a second capability object writes to the same host log", () => {
    // Capabilities are built per run; the log they write to is the Durable
    // Object's, not theirs. That is why `SandboxLog` holds a callback and not
    // an array — the entries have to outlive the run and the isolate.
    caps.log.info("first run");
    const second = createCapabilities(
      store,
      (level, text) => {
        const seq = hostLog.length + 1;
        hostLog.push({ level, text, seq });
        return seq;
      },
      budget,
    );
    expect(second.log.info("second run")).toBe(2);
    expect(hostLog.map((entry) => entry.text)).toEqual([
      "first run",
      "second run",
    ]);
  });
});

/** Public method names on a capability class, sorted. `constructor` excluded. */
function methodsOf(cls: { prototype: object }): string[] {
  return Object.getOwnPropertyNames(cls.prototype)
    .filter((name) => name !== "constructor")
    .sort();
}

/**
 * feat-016 — the `ctx.fs` byte budget.
 *
 * The hole this closes was stated as a residual limit by feat-015 and again by
 * feat-016's first pass: `ctx.fs.write` took a string of any length, so a
 * sandbox that provably cannot read another tenant's file could still spill
 * unbounded bytes to R2. The wall clock bounded how *long* it could do that for
 * and nothing bounded how *much* — the liveness probe wrote 7 477 times in 20 s.
 *
 * Both directions are checked throughout. A cap that refused everything would
 * pass a suite that only tried to exceed it.
 */
describe("ctx.fs is bounded in bytes, and the bound cannot be reset by asking again", () => {
  test("CONTROL: ordinary writes and reads are untouched, and barely dent the budget", async () => {
    await caps.fs.write("/small.txt", "hello");
    expect(await caps.fs.read("/small.txt")).toBe("hello");
    // 5 written + 5 read.
    expect(budget.spent).toBe(10);
    expect(budget.spent).toBeLessThan(MAX_FS_RUN_BYTES);
  });

  test("CONTROL: a write big enough to reach R2 still works", async () => {
    // Load-bearing, not decorative. feat-015's isolation probe proves the
    // tenant-prefixed R2 key by writing SPILLOVER_THRESHOLD + 1 bytes from
    // inside the sandbox. A per-call cap at or below the spillover threshold
    // would have deleted that evidence to add this feature's.
    const stat = await caps.fs.write("/spilled.bin", spilling());
    expect(stat.size).toBe(SPILLOVER_THRESHOLD + 1);
    expect(store.stat("/spilled.bin")!.storage).toBe("r2");
  });

  test("one write over the per-call cap is refused, and nothing is written", async () => {
    const path = "/too-big.bin";
    await expect(
      caps.fs.write(path, "x".repeat(MAX_FS_CALL_BYTES + 1)),
    ).rejects.toThrow(SandboxError);

    // Refused BEFORE the store is touched: no row, no R2 object, nothing to
    // collect. A cap that wrote and then complained would not be a cap.
    expect(store.stat(path)).toBeNull();
    expect(r2.asked).toHaveLength(0);
    expect(budget.spent).toBe(0);
  });

  test("the message names the size, the limit and what to do instead", async () => {
    let message = "";
    try {
      await caps.fs.write("/too-big.bin", "x".repeat(MAX_FS_CALL_BYTES + 1));
    } catch (err) {
      message = String((err as Error).message);
    }
    expect(message).toContain(String(MAX_FS_CALL_BYTES + 1));
    expect(message).toContain(String(MAX_FS_CALL_BYTES));
    expect(message).toContain("Split it");
  });

  test("a loop is bounded in total, not just per call — the actual hole", async () => {
    // Every one of these is far inside the per-call cap. Only the cumulative
    // budget stops them, which is the case the wall clock alone did not cover.
    const chunk = "y".repeat(1024 * 1024);
    let writes = 0;
    let refusal = "";
    try {
      for (let i = 0; i < 100; i++) {
        await caps.fs.write(`/loop-${i}.bin`, chunk);
        writes++;
      }
    } catch (err) {
      refusal = String((err as Error).message);
    }

    expect(writes).toBe(MAX_FS_RUN_BYTES / chunk.length);
    expect(refusal).toContain("one execution");
    expect(budget.spent).toBeLessThanOrEqual(MAX_FS_RUN_BYTES);
    // The write that would have crossed the line did not happen.
    expect(store.stat(`/loop-${writes}.bin`)).toBeNull();
  });

  test("reads spend the same budget as writes, because they carry the same risk", async () => {
    await caps.fs.write("/data.bin", "z".repeat(1000));
    const after = budget.spent;
    await caps.fs.read("/data.bin");
    expect(budget.spent).toBe(after + 1000);
  });

  test("ATTACK: ask for a second capability object to get a fresh allowance", async () => {
    // The bypass this design exists to close. `env.host.capabilities()` is
    // callable from sandbox code as often as it likes, and every call builds a
    // new SandboxFs — so a budget that lived on the capability would be reset
    // by a loop that simply asked for another one. It is owned by the Durable
    // Object and handed in, so a second capability shares the first's spend.
    await caps.fs.write("/first.bin", "a".repeat(1024));
    expect(budget.spent).toBe(1024);

    const second = createCapabilities(
      store,
      (level, text) => {
        const seq = hostLog.length + 1;
        hostLog.push({ level, text, seq });
        return seq;
      },
      budget,
    );
    await second.fs.write("/second.bin", "b".repeat(1024));

    // 2048, not 1024. The second capability did not start from zero.
    expect(budget.spent).toBe(2048);
  });

  test("ATTACK: scribble on the budget the capability was handed", async () => {
    // Same shape as the tenant-rebind attack above, and the same answer: the
    // object is reachable in this test because the test constructed it, but
    // `#budget` is a private field, so nothing on the capability's public
    // surface names it and no sandbox-supplied argument reaches it.
    expect(Object.getOwnPropertyNames(caps.fs)).toEqual([]);
    expect(JSON.stringify(caps.fs)).toBe("{}");
    expect(methodsOf(SandboxFs)).toEqual(["list", "read", "remove", "write"]);
    // No method takes a budget, a limit or a byte count — there is nothing to
    // supply, which is why there is no test here that supplies one.
    const surface = SandboxFs.prototype as unknown as Record<string, () => void>;
    for (const name of methodsOf(SandboxFs)) {
      // write(path, content) is the widest at two; nothing takes a third.
      expect(surface[name]!.length).toBeLessThanOrEqual(2);
    }
  });
});
