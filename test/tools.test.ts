import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import {
  FileStore,
  SPILLOVER_THRESHOLD,
  type FsBucket,
  type FsStorage,
} from "../src/fs";
import {
  createFileTools,
  createThreadTools,
  DEFAULT_GREP_MATCHES,
  describeTools,
  FILE_TOOL_NAMES,
  INCOMPLETE_PREFIX,
  MAX_READ_CHARS,
  MAX_READ_LINES,
} from "../src/tools";

/**
 * The tool surface (feat-013), against a real SQLite engine and a fake bucket —
 * the same harness `test/fs.test.ts` uses, for the same reason: the CHECK
 * constraint, the transaction and the spillover routing are the things worth
 * exercising for real, and a mocked store would assert nothing about any of them.
 *
 * What is being tested here is **the adapter, not the filesystem**. `glob` and
 * `grep` already have 104 tests between them. These tests are about the four
 * things that only exist at this layer: the caps that are applied here, the
 * refusals that are made here, the reporting that makes a partial answer
 * impossible to mistake for a whole one, and the shape of what the model is
 * handed.
 */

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

function bucket(): FsBucket & { store: Map<string, Uint8Array> } {
  const store = new Map<string, Uint8Array>();
  return {
    store,
    async put(key: string, value: Uint8Array) {
      store.set(key, new Uint8Array(value));
      return undefined;
    },
    async get(key: string) {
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
      store.delete(key);
    },
    async head(key: string) {
      const value = store.get(key);
      return value === undefined ? null : { size: value.byteLength };
    },
  };
}

/**
 * A sandbox that refuses to be used.
 *
 * The registry tests below only ask what `run_js` *is* — its name, its schema,
 * its execution mode — and never call it, so a run function that throws is the
 * honest stand-in: if one of them ever starts executing code, this fails loudly
 * instead of quietly asserting against a mock. `test/code-mode.test.ts` has the
 * one that answers, and the deployed `/run` route has the one that is real.
 *
 * It is a *function* rather than feat-014's fake `WorkerLoader` because this
 * layer no longer receives a Cloudflare binding — see `src/tools/index.ts`.
 */
const unusedSandbox = async (): Promise<never> => {
  throw new Error("the sandbox was not supposed to be used by this test");
};

let fs: FileStore;
let tools: AgentTool<any>[];
let calls = 0;

beforeEach(() => {
  fs = new FileStore(storage(), bucket(), "tenant-under-test");
  tools = createFileTools(fs);
  calls = 0;
});

function toolNamed(name: string): AgentTool<any> {
  const tool = tools.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`no tool named ${name}`);
  return tool;
}

/** Call a tool the way the agent loop does, and hand back the whole result. */
async function call(
  name: string,
  args: Record<string, unknown>,
): Promise<{ details: any; text: string }> {
  const result = await toolNamed(name).execute(`call-${++calls}`, args as never);
  const first = result.content[0];
  return {
    details: result.details,
    text: first !== undefined && first.type === "text" ? first.text : "",
  };
}

/** The message a refusal carries. Tools throw; the loop turns that into text. */
async function refusal(
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  try {
    await call(name, args);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error(`${name} was expected to refuse and did not`);
}

const encoder = new TextEncoder();

async function seed(files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await fs.write(path, encoder.encode(content));
  }
}

describe("the surface itself — what the model is handed", () => {
  test("createFileTools produces exactly the seven names it advertises", () => {
    expect(tools.map((tool) => tool.name)).toEqual([...FILE_TOOL_NAMES]);
    expect(tools).toHaveLength(7);
  });

  test("the thread's registry counts the file tools apart from the rest", () => {
    const registry = describeTools(createThreadTools(fs, () => 1, unusedSandbox));

    // The number T2.5 asks for, and the reason it is more than one number:
    // `echo` is feat-005's diagnostic and `run_js` is feat-014's sandbox.
    // Neither is part of the file surface, and rolling them into one total
    // would be exactly the dishonesty being avoided. The authority is still
    // `GET /thread/:id/tools` on a running Durable Object; this asserts that
    // the array it describes is the one this function builds.
    expect(registry.fileTools).toBe(7);
    expect(registry.other).toEqual(["run_js", "echo"]);
    expect(registry.total).toBe(9);
    expect(registry.tools.map((tool) => tool.name)).toEqual([
      ...FILE_TOOL_NAMES,
      "run_js",
      "echo",
    ]);
  });

  test("every tool and every parameter carries a description", () => {
    for (const tool of describeTools(createThreadTools(fs, () => 1, unusedSandbox)).tools) {
      expect(tool.description.length).toBeGreaterThan(40);
      const schema = tool.parameters as {
        properties: Record<string, { description?: string }>;
      };
      for (const [name, property] of Object.entries(schema.properties)) {
        expect(`${tool.name}.${name}: ${property.description ?? ""}`.length)
          .toBeGreaterThan(`${tool.name}.${name}: `.length + 20);
      }
    }
  });

  test("every file tool executes sequentially — they share one filesystem", () => {
    // pi runs a tool batch under `Promise.all` unless a tool in it says
    // otherwise, and the first deployed run of this surface had the model emit
    // all seven calls in one assistant message. Concurrent write/edit/delete
    // against one FileStore is a race; this is the flag that stops it, and the
    // model's own ordering is what it restores.
    for (const tool of tools) {
      expect(`${tool.name}:${tool.executionMode}`).toBe(`${tool.name}:sequential`);
    }
  });

  test("run_js executes sequentially too, and feat-015 made that load-bearing", () => {
    // In feat-014 this was a forward-looking choice: the sandbox had no
    // filesystem, so two isolates could safely have run at once. feat-015's
    // `ctx.fs` reaches the same FileStore the file tools write to, so it is now
    // the same shared-resource argument the seven of them make. This test
    // exists so that relaxing it later is a deliberate edit, not a quiet drift.
    const thread = createThreadTools(fs, () => 1, unusedSandbox);
    const runJs = thread.find((tool) => tool.name === "run_js");
    expect(runJs?.executionMode).toBe("sequential");

    // And the honest edge, asserted rather than glossed: `echo` declares no
    // mode at all. It is harmless — one atomic UPSERT, and any batch that also
    // contains a file tool or `run_js` is already sequential because of them —
    // but "every tool on this surface declares sequential" would be a false
    // sentence, so this test says what is actually true instead.
    const modes = Object.fromEntries(
      thread.map((tool) => [tool.name, tool.executionMode ?? null]),
    );
    expect(modes["echo"]).toBeNull();
    expect(
      thread.filter((tool) => tool.executionMode === "sequential"),
    ).toHaveLength(8);
  });

  test("no tool takes a tenant, a bucket, a key or a storage location", () => {
    // The structural half of the isolation claim at this layer. Not a lint: if a
    // parameter like this ever appears, the model can name something the Durable
    // Object's constructor was supposed to be the only one to name.
    const forbidden = ["tenant", "bucket", "r2", "key", "secret", "storage"];
    for (const tool of describeTools(createThreadTools(fs, () => 1, unusedSandbox)).tools) {
      for (const parameter of tool.parameterNames) {
        for (const word of forbidden) {
          expect(parameter.toLowerCase()).not.toContain(word);
        }
      }
    }
  });
});

describe("read_file", () => {
  test("reads a whole file, and reports the file's own size and line count", async () => {
    await seed({ "/notes/todo.md": "alpha\nbeta\ngamma\n" });

    const { details, text } = await call("read_file", { path: "/notes/todo.md" });

    expect(details.content).toBe("alpha\nbeta\ngamma");
    expect(details.lines).toBe(3);
    expect(details.bytes).toBe(17);
    expect(details.from).toBe(1);
    expect(details.to).toBe(3);
    expect(details.complete).toBe(true);
    expect(details.truncatedBy).toBeNull();
    expect(details.lossy).toBe(false);
    expect(details.storage).toBe("inline");
    // A complete result says nothing about being incomplete.
    expect(text.startsWith(INCOMPLETE_PREFIX)).toBe(false);
    expect(JSON.parse(text).path).toBe("/notes/todo.md");
  });

  test("an empty file has no lines, and that is a complete answer", async () => {
    await seed({ "/empty": "" });

    const { details } = await call("read_file", { path: "/empty" });

    expect(details.content).toBe("");
    expect(details.lines).toBe(0);
    expect(details.from).toBe(0);
    expect(details.to).toBe(0);
    expect(details.complete).toBe(true);
  });

  test("a requested window is reported as a window, not as the file", async () => {
    await seed({ "/log.txt": Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n") });

    const { details, text } = await call("read_file", {
      path: "/log.txt",
      offset: 4,
      limit: 2,
    });

    expect(details.content).toBe("line 4\nline 5");
    expect(details.from).toBe(4);
    expect(details.to).toBe(5);
    expect(details.lines).toBe(10);
    expect(details.complete).toBe(false);
    expect(details.truncatedBy).toBe("range");
    expect(text.startsWith(INCOMPLETE_PREFIX)).toBe(true);
    expect(text).toContain("lines 4-5 of 10");
  });

  test("reading to the end of a file from offset 1 is complete", async () => {
    await seed({ "/three": "a\nb\nc" });

    const { details } = await call("read_file", { path: "/three", limit: 3 });

    expect(details.complete).toBe(true);
    expect(details.truncatedBy).toBeNull();
  });

  test("the line cap stops a long file and says so", async () => {
    const lines = MAX_READ_LINES + 500;
    await seed({
      "/big.txt": Array.from({ length: lines }, (_, i) => `L${i + 1}`).join("\n"),
    });

    const { details, text } = await call("read_file", { path: "/big.txt" });

    expect(details.lines).toBe(lines);
    expect(details.to).toBe(MAX_READ_LINES);
    expect(details.complete).toBe(false);
    expect(details.truncatedBy).toBe("line-limit");
    expect(text.startsWith(INCOMPLETE_PREFIX)).toBe(true);
  });

  test("the character cap cuts at a line boundary when it can", async () => {
    // 200 lines of 1 000 characters: far under the line cap, far over the
    // character cap. This is the shape the character cap exists for.
    const line = "x".repeat(1000);
    await seed({ "/wide.txt": Array.from({ length: 200 }, () => line).join("\n") });

    const { details } = await call("read_file", { path: "/wide.txt" });

    expect(details.truncatedBy).toBe("char-limit");
    expect(details.complete).toBe(false);
    expect(details.content.length).toBeLessThanOrEqual(MAX_READ_CHARS);
    // Whole lines: the content is a run of complete 1 000-character lines.
    expect(details.content.split("\n").every((part: string) => part.length === 1000))
      .toBe(true);
    expect(details.to).toBe(details.content.split("\n").length);
  });

  test("a single line over the cap is cut inside, rather than returning nothing", async () => {
    await seed({ "/one-line.txt": "y".repeat(MAX_READ_CHARS + 4096) });

    const { details } = await call("read_file", { path: "/one-line.txt" });

    expect(details.lines).toBe(1);
    expect(details.content).toHaveLength(MAX_READ_CHARS);
    expect(details.truncatedBy).toBe("char-limit");
  });

  test("an R2-backed file is read like any other, and says where it was", async () => {
    // Over feat-010's measured threshold, so the row holds a pointer and the
    // bytes come back through the bucket. The tool does not branch on that, and
    // this test is what says so: the only difference in the result is `storage`.
    const content = "spilled\n" + "z".repeat(SPILLOVER_THRESHOLD);
    await seed({ "/data/big.log": content });

    expect(fs.stat("/data/big.log")?.storage).toBe("r2");

    const { details } = await call("read_file", { path: "/data/big.log" });

    expect(details.storage).toBe("r2");
    expect(details.bytes).toBe(SPILLOVER_THRESHOLD + 8);
    expect(details.lines).toBe(2);
    // Line 2 is a megabyte, so the character cap stops after line 1 rather than
    // returning a megabyte of "z" — and says which line it got to.
    expect(details.content).toBe("spilled");
    expect(details.to).toBe(1);
    expect(details.truncatedBy).toBe("char-limit");
  });

  test("invalid UTF-8 is read, and the loss is flagged", async () => {
    await fs.write("/bad.txt", new Uint8Array([0x68, 0x69, 0xff, 0x0a]));

    const { details } = await call("read_file", { path: "/bad.txt" });

    expect(details.lossy).toBe(true);
    expect(details.content).toBe("hi�");
  });

  test("a binary file is refused by name, with the offending byte's offset", async () => {
    await fs.write("/image.bin", new Uint8Array([0x89, 0x50, 0x00, 0x4e]));

    const message = await refusal("read_file", { path: "/image.bin" });

    expect(message).toContain("/image.bin is a binary file");
    expect(message).toContain("NUL byte at offset 2");
  });

  test("missing paths, directories and offsets past the end are refused", async () => {
    await seed({ "/dir/file.txt": "one\ntwo" });

    expect(await refusal("read_file", { path: "/nope" })).toBe(
      "no such file: /nope",
    );
    expect(await refusal("read_file", { path: "/dir" })).toBe(
      "/dir is a directory",
    );
    expect(await refusal("read_file", { path: "/dir/file.txt", offset: 9 })).toBe(
      "/dir/file.txt has 2 lines; offset 9 is past the end",
    );
  });

  test("a path that escapes the root never reaches the store", async () => {
    expect(await refusal("read_file", { path: "/../etc/passwd" })).toContain(
      "escapes the filesystem root",
    );
    expect(await refusal("read_file", { path: "relative.txt" })).toContain(
      "must be absolute",
    );
  });
});

describe("write_file", () => {
  test("creates a file and reports what it wrote", async () => {
    const { details } = await call("write_file", {
      path: "/a/b/c.txt",
      content: "hello\nworld\n",
    });

    expect(details.path).toBe("/a/b/c.txt");
    expect(details.bytes).toBe(12);
    expect(details.lines).toBe(2);
    expect(details.storage).toBe("inline");
    expect(details.created).toBe(true);
    expect(details.previousBytes).toBeNull();

    // The parent directories are rows, created by the store, and visible.
    expect(fs.stat("/a")?.kind).toBe("dir");
    expect(fs.stat("/a/b")?.kind).toBe("dir");
  });

  test("an overwrite is reported as an overwrite, with the old size", async () => {
    await seed({ "/x.txt": "old content" });

    const { details } = await call("write_file", { path: "/x.txt", content: "new" });

    expect(details.created).toBe(false);
    expect(details.previousBytes).toBe(11);
    expect(details.bytes).toBe(3);
  });

  test("content over the measured threshold routes to R2, and says so", async () => {
    const { details } = await call("write_file", {
      path: "/huge.txt",
      content: "q".repeat(SPILLOVER_THRESHOLD + 1),
    });

    expect(details.bytes).toBe(SPILLOVER_THRESHOLD + 1);
    expect(details.storage).toBe("r2");
    // Reported, not requested: there is no storage parameter to pass.
    expect(Object.keys(toolNamed("write_file").parameters.properties)).toEqual([
      "path",
      "content",
    ]);
  });

  test("writing over a directory is refused", async () => {
    await seed({ "/dir/file.txt": "x" });

    expect(await refusal("write_file", { path: "/dir", content: "x" })).toBe(
      "/dir is a directory",
    );
  });
});

describe("edit_file", () => {
  test("replaces one occurrence and reports the line it was on", async () => {
    await seed({ "/src/app.ts": "const a = 1;\nconst b = 2;\nconst c = 3;\n" });

    const { details } = await call("edit_file", {
      path: "/src/app.ts",
      oldText: "const b = 2;",
      newText: "const b = 22;",
    });

    expect(details.replacements).toBe(1);
    expect(details.occurrences).toBe(1);
    expect(details.lines).toEqual([2]);
    expect(details.moreLines).toBe(0);
    expect(details.previousBytes).toBe(39);
    expect(details.bytes).toBe(40);

    const { details: read } = await call("read_file", { path: "/src/app.ts" });
    expect(read.content).toBe("const a = 1;\nconst b = 22;\nconst c = 3;");
  });

  test("an ambiguous edit changes nothing and names every line it saw", async () => {
    await seed({ "/dup.txt": "x = 1\ny = 2\nx = 1\n" });

    const message = await refusal("edit_file", {
      path: "/dup.txt",
      oldText: "x = 1",
      newText: "x = 9",
    });

    expect(message).toBe(
      "oldText occurs 2 times in /dup.txt (lines 1, 3); add surrounding " +
        "context to make it unique, or pass replaceAll",
    );
    // The refusal is the whole behaviour: nothing was written.
    const { details } = await call("read_file", { path: "/dup.txt" });
    expect(details.content).toBe("x = 1\ny = 2\nx = 1");
  });

  test("replaceAll takes them all, and counts them", async () => {
    await seed({ "/dup.txt": "a\nfoo\nb\nfoo\nc\nfoo\n" });

    const { details } = await call("edit_file", {
      path: "/dup.txt",
      oldText: "foo",
      newText: "bar",
      replaceAll: true,
    });

    expect(details.replacements).toBe(3);
    expect(details.occurrences).toBe(3);
    expect(details.lines).toEqual([2, 4, 6]);

    const { details: read } = await call("read_file", { path: "/dup.txt" });
    expect(read.content).toBe("a\nbar\nb\nbar\nc\nbar");
  });

  test("text that is not there is refused rather than appended", async () => {
    await seed({ "/f.txt": "hello" });

    expect(
      await refusal("edit_file", {
        path: "/f.txt",
        oldText: "goodbye",
        newText: "hi",
      }),
    ).toBe("oldText does not occur in /f.txt");
  });

  test("an empty or unchanged oldText is refused before anything is read", async () => {
    await seed({ "/f.txt": "hello" });

    expect(
      await refusal("edit_file", { path: "/f.txt", oldText: "", newText: "x" }),
    ).toContain("must not be empty");
    expect(
      await refusal("edit_file", { path: "/f.txt", oldText: "a", newText: "a" }),
    ).toContain("identical");
  });

  test("a file that is not valid UTF-8 is refused, because writing it back would corrupt it", async () => {
    // The decode substituted U+FFFD for the 0xFF. Writing the edited *string*
    // back would replace that byte with the replacement character's three bytes
    // — an edit to something the caller never asked to change.
    await fs.write("/mixed.txt", new Uint8Array([0x61, 0xff, 0x62]));

    expect(
      await refusal("edit_file", { path: "/mixed.txt", oldText: "a", newText: "z" }),
    ).toContain("is not valid UTF-8");
  });

  test("editing a binary file or a directory is refused", async () => {
    await fs.write("/b.bin", new Uint8Array([0x00, 0x01]));
    await seed({ "/dir/f": "x" });

    expect(
      await refusal("edit_file", { path: "/b.bin", oldText: "a", newText: "b" }),
    ).toContain("is a binary file");
    expect(
      await refusal("edit_file", { path: "/dir", oldText: "a", newText: "b" }),
    ).toBe("/dir is a directory");
  });

  test("only the first MAX_REPORTED_EDIT_LINES lines are listed, and the rest are counted", async () => {
    await seed({ "/many.txt": Array.from({ length: 30 }, () => "hit").join("\n") });

    const { details } = await call("edit_file", {
      path: "/many.txt",
      oldText: "hit",
      newText: "miss",
      replaceAll: true,
    });

    expect(details.replacements).toBe(30);
    expect(details.lines).toHaveLength(20);
    expect(details.moreLines).toBe(10);
  });
});

describe("list_dir", () => {
  test("lists direct children only, with kind and size", async () => {
    await seed({
      "/src/index.ts": "a",
      "/src/lib/deep.ts": "bb",
      "/README.md": "ccc",
    });

    const { details } = await call("list_dir", { path: "/src" });

    expect(details.path).toBe("/src");
    expect(details.entries).toEqual([
      { name: "index.ts", path: "/src/index.ts", kind: "file", size: 1, mtime: expect.any(Number) },
      { name: "lib", path: "/src/lib", kind: "dir", size: 0, mtime: expect.any(Number) },
    ]);
    expect(details.total).toBe(2);
    expect(details.complete).toBe(true);
  });

  test("the root is the default, and it exists without a row", async () => {
    await seed({ "/a.txt": "x", "/b/c.txt": "y" });

    const { details } = await call("list_dir", {});

    expect(details.path).toBe("/");
    expect(details.entries.map((entry: { name: string }) => entry.name)).toEqual([
      "a.txt",
      "b",
    ]);
  });

  test("an empty filesystem lists as empty rather than as an error", async () => {
    const { details } = await call("list_dir", {});

    expect(details.entries).toEqual([]);
    expect(details.total).toBe(0);
    expect(details.complete).toBe(true);
  });

  test("a missing directory and a file are both refused", async () => {
    await seed({ "/f.txt": "x" });

    expect(await refusal("list_dir", { path: "/nope" })).toBe(
      "no such directory: /nope",
    );
    expect(await refusal("list_dir", { path: "/f.txt" })).toBe(
      "/f.txt is a file, not a directory",
    );
  });

  test("a truncated listing says how much it left out", async () => {
    await seed(Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [`/many/f${i}.txt`, "x"]),
    ));

    const { details, text } = await call("list_dir", { path: "/many", limit: 2 });

    expect(details.returned).toBe(2);
    expect(details.total).toBe(5);
    expect(details.complete).toBe(false);
    expect(text.startsWith(INCOMPLETE_PREFIX)).toBe(true);
    expect(text).toContain("2 of 5 entries");
  });
});

describe("glob", () => {
  test("matches paths, files only by default, sorted", async () => {
    await seed({
      "/src/index.ts": "a",
      "/src/lib/deep.ts": "b",
      "/src/notes.md": "c",
    });

    const { details } = await call("glob", { pattern: "/src/**/*.ts" });

    expect(details.paths).toEqual(["/src/index.ts", "/src/lib/deep.ts"]);
    expect(details.kind).toBe("file");
    expect(details.complete).toBe(true);
  });

  test("directories come back only when they are asked for", async () => {
    await seed({ "/src/lib/deep.ts": "b" });

    const { details } = await call("glob", { pattern: "/**", kind: "dir" });

    expect(details.paths).toEqual(["/src", "/src/lib"]);
  });

  test("the cap this layer adds is reported — feat-011 has none on purpose", async () => {
    await seed(Object.fromEntries(
      Array.from({ length: 6 }, (_, i) => [`/f${i}.txt`, "x"]),
    ));

    const { details, text } = await call("glob", { pattern: "/*.txt", limit: 2 });

    expect(details.returned).toBe(2);
    expect(details.total).toBe(6);
    expect(details.complete).toBe(false);
    expect(text.startsWith(INCOMPLETE_PREFIX)).toBe(true);
    expect(text).toContain("2 of 6 matching paths");
  });

  test("a pattern the matcher refuses is reported as the matcher's error", async () => {
    expect(await refusal("glob", { pattern: "/a/[z-a]" })).toContain("[z-a]");
    expect(await refusal("glob", { pattern: "" })).toContain(
      "pattern must be a non-empty string",
    );
  });
});

describe("grep", () => {
  test("finds matches and reports them in the coordinates read_file takes", async () => {
    await seed({
      "/a.txt": "nothing here\n",
      "/b.txt": "first\nthe needle is here\nlast\n",
    });

    const { details } = await call("grep", { pattern: "needle" });

    expect(details.matches).toEqual([
      {
        path: "/b.txt",
        line: 2,
        column: 5,
        text: "the needle is here",
        lossy: false,
        textTruncated: false,
      },
    ]);
    expect(details.complete).toBe(true);
    expect(details.filesMatched).toBe(1);
    expect(details.candidates).toBe(2);
  });

  test("grep's line number is read_file's offset — the two agree by construction", async () => {
    const lines = Array.from({ length: 600 }, (_, i) => `filler ${i + 1}`);
    lines[399] = "the marker line";
    await seed({ "/long.txt": lines.join("\n") + "\n" });

    const { details: found } = await call("grep", { pattern: "marker" });
    const hit = found.matches[0];
    expect(hit.line).toBe(400);

    const { details: read } = await call("read_file", {
      path: hit.path,
      offset: hit.line,
      limit: 1,
    });
    expect(read.content).toBe("the marker line");
    expect(read.from).toBe(400);
  });

  test("an empty result on a complete search is a real answer", async () => {
    await seed({ "/a.txt": "alpha", "/b.txt": "beta" });

    const { details, text } = await call("grep", { pattern: "gamma" });

    expect(details.matches).toEqual([]);
    expect(details.complete).toBe(true);
    expect(details.skipped).toEqual([]);
    expect(details.stoppedBy).toEqual([]);
    expect(text.startsWith(INCOMPLETE_PREFIX)).toBe(false);
  });

  test("a skipped file is forwarded, not swallowed — the point of the feature", async () => {
    await seed({ "/text.txt": "needle here" });
    await fs.write(
      "/blob.bin",
      new Uint8Array([0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65, 0x00]),
    );

    const { details, text } = await call("grep", { pattern: "needle" });

    // The binary file contains the pattern and was not searched. A wrapper that
    // returned `matches` alone would have told the model there is one match.
    expect(details.matches).toHaveLength(1);
    expect(details.complete).toBe(false);
    expect(details.skipped).toEqual([
      { path: "/blob.bin", size: 7, reason: "binary" },
    ]);
    expect(text.startsWith(INCOMPLETE_PREFIX)).toBe(true);
    expect(text).toContain("1 file not searched (binary)");
    expect(text).toContain("subset of the matches");
  });

  test("the match cap is forwarded with the file it stopped inside", async () => {
    await seed({ "/many.txt": Array.from({ length: 20 }, () => "hit").join("\n") });

    const { details, text } = await call("grep", { pattern: "hit", limit: 5 });

    expect(details.matches).toHaveLength(5);
    expect(details.complete).toBe(false);
    expect(details.stoppedBy).toEqual([
      {
        kind: "match-limit",
        limit: 5,
        atPath: "/many.txt",
        filesUnsearched: 0,
      },
    ]);
    expect(text).toContain("stopped at the 5-match limit inside /many.txt");
  });

  test("the default limit is this layer's, and the ceiling is feat-012's", async () => {
    await seed({
      "/many.txt": Array.from({ length: DEFAULT_GREP_MATCHES + 50 }, () => "hit").join("\n"),
    });

    const { details } = await call("grep", { pattern: "hit" });
    expect(details.matches).toHaveLength(DEFAULT_GREP_MATCHES);
    expect(details.stoppedBy[0].limit).toBe(DEFAULT_GREP_MATCHES);

    // A caller may raise it, up to the ceiling grep enforces and this cannot.
    const { details: more } = await call("grep", { pattern: "hit", limit: 200 });
    expect(more.matches).toHaveLength(DEFAULT_GREP_MATCHES + 50);
    expect(more.complete).toBe(true);
  });

  test("include is a glob pattern, and case sensitivity is opt-out", async () => {
    await seed({
      "/src/a.ts": "Needle",
      "/docs/b.md": "Needle",
    });

    const { details: scoped } = await call("grep", {
      pattern: "Needle",
      include: "/src/**",
    });
    expect(scoped.matches.map((m: { path: string }) => m.path)).toEqual(["/src/a.ts"]);

    const { details: sensitive } = await call("grep", { pattern: "needle" });
    expect(sensitive.matches).toEqual([]);

    const { details: folded } = await call("grep", {
      pattern: "needle",
      caseInsensitive: true,
    });
    expect(folded.matches).toHaveLength(2);
  });

  test("fixed mode searches for the characters themselves", async () => {
    // Line 1 is what the *pattern* `a+b` means; line 2 is what its characters
    // are. Each mode finds exactly one of them.
    await seed({ "/c.txt": "aab\na+b" });

    const { details: asRegex } = await call("grep", { pattern: "a+b" });
    expect(asRegex.matches.map((m: { line: number }) => m.line)).toEqual([1]);

    const { details: asText } = await call("grep", { pattern: "a+b", fixed: true });
    expect(asText.matches.map((m: { line: number }) => m.line)).toEqual([2]);
    expect(asText.matches[0].column).toBe(1);
  });

  test("a pattern the engine refuses by name is refused here too", async () => {
    expect(await refusal("grep", { pattern: "(a)\\1" })).toContain("backreference");
    expect(await refusal("grep", { pattern: "(?=a)" })).toContain("lookahead");
  });

  test("the match record carries no byte offsets — nothing on this surface takes one", async () => {
    await seed({ "/a.txt": "needle" });

    const { details } = await call("grep", { pattern: "needle" });

    expect(Object.keys(details.matches[0]).sort()).toEqual([
      "column",
      "line",
      "lossy",
      "path",
      "text",
      "textTruncated",
    ]);
  });
});

describe("delete_path", () => {
  test("deletes a file and counts the row", async () => {
    await seed({ "/tmp/x.txt": "bye" });

    const { details } = await call("delete_path", { path: "/tmp/x.txt" });

    expect(details).toEqual({
      path: "/tmp/x.txt",
      kind: "file",
      removed: 1,
      recursive: false,
    });
    expect(fs.stat("/tmp/x.txt")).toBeNull();
  });

  test("a non-empty directory is refused, and nothing is removed", async () => {
    await seed({ "/proj/a.txt": "1", "/proj/sub/b.txt": "2" });

    const message = await refusal("delete_path", { path: "/proj" });

    expect(message).toBe(
      "/proj is a directory containing 3 paths; pass recursive: true to " +
        "delete it and everything under it",
    );
    expect(fs.stat("/proj/sub/b.txt")).not.toBeNull();
  });

  test("recursive: true removes the subtree and reports the count", async () => {
    await seed({ "/proj/a.txt": "1", "/proj/sub/b.txt": "2" });

    const { details } = await call("delete_path", {
      path: "/proj",
      recursive: true,
    });

    expect(details.removed).toBe(4); // /proj, /proj/a.txt, /proj/sub, /proj/sub/b.txt
    expect(details.recursive).toBe(true);
    expect(fs.stats()).toEqual([]);
  });

  test("an empty directory needs no ceremony", async () => {
    // The guard globs `/dir/**/*`, not `/dir/**`: feat-011's `**` matches the
    // directory itself, so the wrong spelling would make every empty directory
    // look non-empty and require a flag to delete nothing.
    await seed({ "/keep/a.txt": "1", "/empty/x.txt": "2" });
    await call("delete_path", { path: "/empty/x.txt" });

    const { details } = await call("delete_path", { path: "/empty" });

    expect(details.removed).toBe(1);
    expect(fs.stat("/keep/a.txt")).not.toBeNull();
  });

  test("a missing path and the root are both refused", async () => {
    expect(await refusal("delete_path", { path: "/nope" })).toBe(
      "no such path: /nope",
    );
    expect(await refusal("delete_path", { path: "/" })).toContain(
      "cannot delete the filesystem root",
    );
  });

  test("deleting a spilled file drops its R2 object with it", async () => {
    const store = (fs as unknown as { bucket: { store: Map<string, Uint8Array> } });
    await call("write_file", {
      path: "/big.bin",
      content: "w".repeat(SPILLOVER_THRESHOLD + 1),
    });
    expect(store.bucket.store.size).toBe(1);

    await call("delete_path", { path: "/big.bin" });

    expect(store.bucket.store.size).toBe(0);
  });
});
