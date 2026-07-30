import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import {
  FsError,
  glob,
  grep,
  MAX_MATCHES,
  normalizePath,
  type FileStat,
  type FileStore,
  type GlobKind,
  type GrepSkip,
  type GrepStop,
  type StorageKind,
} from "../fs";

/**
 * The file tool surface (feat-013). Seven tools, and the boundary where the
 * filesystem stops being TypeScript and starts being something a model calls.
 *
 * ## What this layer is for
 *
 * `src/fs/` is already a complete filesystem: {@link FileStore} routes content
 * between the Durable Object's SQLite and R2 (feat-010), `glob.ts` matches paths
 * (feat-011) and `grep.ts` searches content (feat-012). None of that needed a
 * model. This file is the adapter, and it exists to make three kinds of decision
 * that only matter once a model is the caller:
 *
 * 1. **Caps that the library deliberately does not have.** feat-011's glob has
 *    no result cap on purpose — its note says a cap "belongs at the tool layer
 *    where the truncation can be *reported* to the model". This is that layer, so
 *    the cap is here, and so is the report.
 * 2. **Refusals a library would not make.** `FileStore.remove` deletes a whole
 *    subtree without asking; that is correct for a function and wrong for a tool
 *    a model calls from a sentence. {@link createDeletePathTool} requires
 *    `recursive: true` and names the row count it would have destroyed.
 * 3. **Saying what did not happen.** Every result carries `complete`, and when it
 *    is false the text the model reads starts with {@link INCOMPLETE_PREFIX} —
 *    see below.
 *
 * ## The property every tool in here preserves
 *
 * **A partial answer must be impossible to mistake for a whole one.** That is
 * feat-012's rule, inherited: an agent handed a truncated search concludes a
 * string is not there, and nothing downstream can detect that it was wrong. So
 * no tool here silently truncates, no cap is applied without being named, and
 * the grep wrapper forwards `skipped` and `stoppedBy` in full rather than
 * returning the matches alone.
 *
 * ## What these tools cannot do, structurally
 *
 * None of them takes a tenant, a bucket, a key, or a storage location. They
 * close over one {@link FileStore}, which was constructed in the Durable Object's
 * constructor with the tenant id captured from the DO's own identity. There is
 * no parameter a model could fill in to reach another tenant's rows, which is
 * the same property feat-015 has to hold for the sandbox — asserted here by a
 * test that reads every schema and looks for the word.
 *
 * ## Naming
 *
 * Tool names are `snake_case` because that is what the ecosystem's tool
 * catalogues look like. Parameters are `camelCase` because they are TypeScript:
 * the grep tool's arguments are passed straight through to `GrepOptions`, and a
 * second spelling would mean a translation table that can drift. If the eval
 * suite shows models fumbling `caseInsensitive`, that is an argument for
 * changing the contract on purpose — recorded in `docs/DECISIONS.md`, not
 * patched silently.
 */

/**
 * Most lines {@link createReadFileTool} returns in one call.
 *
 * A design cap, not a measurement — nothing was benchmarked to pick it. The cost
 * it bounds is context, not memory: the file is already in the Durable Object's
 * heap by the time this applies, and what 2 000 lines protects is the model's
 * window and the `events` row the result is persisted into.
 */
export const MAX_READ_LINES = 2000;

/**
 * Most code points {@link createReadFileTool} returns in one call. 65 536.
 *
 * A design cap, and the one that actually binds on machine-written files: a
 * 40-line minified bundle is under the line cap and would still be a megabyte of
 * context. Counted in code points, as feat-012's `maxLineChars` is, so the two
 * caps mean the same thing by the same measure.
 */
export const MAX_READ_CHARS = 64 * 1024;

/** Most entries {@link createListDirTool} returns. A design cap. */
export const MAX_LIST_ENTRIES = 1000;

/**
 * Most paths {@link createGlobTool} returns. A design cap.
 *
 * feat-011 has none, deliberately: "a truncated glob is not a smaller answer, it
 * is a wrong one." That reasoning is about a *function*, whose caller can count
 * what it got. It survives here only because the truncation is reported — see
 * {@link GlobDetails.complete} — so the model is never handed a shorter list that
 * looks like the whole one.
 */
export const MAX_GLOB_RESULTS = 1000;

/**
 * How many matches {@link createGrepTool} returns when the model does not say.
 *
 * A design cap, and lower than feat-012's {@link MAX_MATCHES} ceiling of 1 000
 * on purpose: 1 000 matching lines is a large fraction of a context window, and
 * a default that big would mean most searches spend the window before the model
 * gets to reason about them. A model that wants more asks for more, up to the
 * ceiling it cannot exceed. Safe only because hitting it is reported.
 */
export const DEFAULT_GREP_MATCHES = 100;

/** Most line numbers {@link createEditFileTool} lists back. A design cap. */
export const MAX_REPORTED_EDIT_LINES = 20;

/**
 * The first thing the model reads when a result is not the whole truth.
 *
 * Plain ASCII and shouted, because it is competing for attention with a JSON
 * body that looks perfectly successful. The structured `complete` field is the
 * one a *program* branches on; this sentence is for the reader that is a
 * language model, and it names the reason rather than only flagging it.
 */
export const INCOMPLETE_PREFIX = "INCOMPLETE RESULT:";

/**
 * Every tool in this file executes one at a time. **Measured, not assumed.**
 *
 * pi's agent loop runs a batch of tool calls under `Promise.all` unless at least
 * one tool in the batch declares itself sequential, and one is enough to make the
 * whole batch sequential. The first deployed exercise of this surface
 * (feat-013's, on glm-4.7) issued **all seven calls in a single assistant
 * message** — write, list, read, edit, glob, delete, list — so the batch is not a
 * hypothetical: the model plans a whole file operation and emits it at once.
 *
 * Run concurrently against one {@link FileStore} that is a race with nothing to
 * order it. In that first run the read of a file returned its pre-edit content
 * while the edit and the delete of the same path were in flight; the end state
 * happened to look sane, and it was luck. `FileStore.write` is `await`-heavy
 * (an R2 put, then a transaction), so two writes to one path can interleave
 * between those awaits, and a delete can land between a read's `stat` and its
 * `read`.
 *
 * Sequential is therefore not a performance choice being paid for safety — it is
 * the only mode in which the model's own ordering means anything. The model
 * writes the calls in the order it wants them to happen; this is what makes that
 * order the order they happen in.
 */
const SEQUENTIAL = "sequential" as const;

/** How a read stopped short of the whole file. */
export type ReadTruncation = "range" | "line-limit" | "char-limit";

export interface ReadFileDetails {
  path: string;
  /** The text returned. UTF-8, decoded; see {@link ReadFileDetails.lossy}. */
  content: string;
  /** Size of the **whole file** in bytes, not of `content`. */
  bytes: number;
  /** Line count of the **whole file**. */
  lines: number;
  /** First line in `content`, 1-based. 0 for an empty file. */
  from: number;
  /** Last line in `content`, 1-based. 0 for an empty file. */
  to: number;
  /** True iff `content` is the entire file. */
  complete: boolean;
  /** Why it is not, or `null`. */
  truncatedBy: ReadTruncation | null;
  /** True if the file was not valid UTF-8 and U+FFFD was substituted. */
  lossy: boolean;
  /** Where the bytes were. Reported, never a parameter — see the module docs. */
  storage: StorageKind;
}

export interface WriteFileDetails {
  path: string;
  bytes: number;
  lines: number;
  /**
   * `inline` or `r2`, decided by feat-010's measured threshold and reported here
   * so the routing is visible in the transcript. **A report, never an input:** no
   * tool in this file takes a storage location, and the model cannot ask for one.
   */
  storage: StorageKind;
  /** False when this overwrote an existing file. */
  created: boolean;
  /** Size of what was overwritten, or `null` if nothing was. */
  previousBytes: number | null;
}

export interface EditFileDetails {
  path: string;
  /** How many occurrences were replaced. */
  replacements: number;
  /** How many occurrences existed. Equal to `replacements` under `replaceAll`. */
  occurrences: number;
  /** 1-based line numbers of the replacements, at most {@link MAX_REPORTED_EDIT_LINES}. */
  lines: number[];
  /** Replacements beyond the ones listed in `lines`. */
  moreLines: number;
  bytes: number;
  previousBytes: number;
  storage: StorageKind;
}

export interface DirEntry {
  /** The last path segment. */
  name: string;
  path: string;
  kind: "file" | "dir";
  /** Always 0 for a directory: a directory row has no content. */
  size: number;
  mtime: number;
}

export interface ListDirDetails {
  path: string;
  entries: DirEntry[];
  /** Children the directory has. */
  total: number;
  /** Children returned. Less than `total` iff the cap bit. */
  returned: number;
  complete: boolean;
}

export interface GlobDetails {
  pattern: string;
  from: string;
  kind: GlobKind;
  paths: string[];
  total: number;
  returned: number;
  complete: boolean;
}

/**
 * One matching line as the model sees it.
 *
 * feat-012's `GrepMatch` also carries `lineByteOffset`, `matchByteOffset`,
 * `matchByteLength`, `matchLength` and `textStart`. **They are dropped here, at
 * this layer, and only here.** The reason is that nothing on this surface takes
 * a byte offset — {@link createEditFileTool} addresses text by its content, not
 * by position — so those five numbers would be five fields of context per match
 * that no tool in the set can consume. `grep.ts` still computes and returns them,
 * and feat-014's `run_js` calls that API directly; when something can act on a
 * byte, it will already have it.
 */
export interface GrepToolMatch {
  path: string;
  /** 1-based, and the same line numbering {@link createReadFileTool} takes. */
  line: number;
  /** 1-based code point index within the line. */
  column: number;
  text: string;
  /** The line was not valid UTF-8. */
  lossy: boolean;
  /** `text` is a window of a long line, not the whole line. */
  textTruncated: boolean;
}

export interface GrepToolDetails {
  pattern: string;
  matches: GrepToolMatch[];
  /**
   * feat-012's field, forwarded unchanged. True iff every candidate file was read
   * to its end and every matching line reported.
   */
  complete: boolean;
  /** Every file the pattern selected but that was not searched, and why. */
  skipped: GrepSkip[];
  /** Every cap that stopped the search short. */
  stoppedBy: GrepStop[];
  candidates: number;
  filesSearched: number;
  filesMatched: number;
  bytesRead: number;
}

export interface DeletePathDetails {
  path: string;
  kind: "file" | "dir";
  /** Rows removed, including descendants. */
  removed: number;
  recursive: boolean;
}

const pathParameter = Type.String({
  description:
    "Absolute path, starting with '/'. There is no working directory here: " +
    "every path is absolute. '.' and '..' are resolved; a path that would " +
    "escape '/' is refused.",
});

/* ------------------------------------------------------------------ read_file */

const readFileSchema = Type.Object({
  path: pathParameter,
  offset: Type.Optional(
    Type.Integer({
      minimum: 1,
      description:
        "First line to return, 1-based. These are the same line numbers grep " +
        "reports, so a grep hit at line 400 is read with offset 400.",
    }),
  ),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: `How many lines to return. Capped at ${MAX_READ_LINES}.`,
    }),
  ),
});

export function createReadFileTool(
  fs: FileStore,
): AgentTool<typeof readFileSchema, ReadFileDetails> {
  return {
    name: "read_file",
    executionMode: SEQUENTIAL,
    label: "read file",
    description:
      "Read a text file. Returns the content plus the file's total line count " +
      "and byte size. Use offset/limit to read part of a large file; the " +
      "result says whether what you got is the whole file (`complete`) and " +
      "which lines it covers (`from`, `to`). Binary files are refused rather " +
      "than mangled.",
    parameters: readFileSchema,
    async execute(_toolCallId, { path, offset, limit }) {
      const { stat, text, lossy } = await readText(fs, path);
      const all = splitLines(text);

      const from = offset ?? 1;
      // An offset past the end is refused rather than answered with an empty
      // string: an empty read is a fact the model would act on ("the file has
      // nothing there"), and this is not that fact. Line 1 of an empty file is
      // the one exception, because that is where an empty file starts.
      if (from > Math.max(all.length, 1)) {
        throw new FsError(
          `${stat.path} has ${all.length} line${all.length === 1 ? "" : "s"}; ` +
            `offset ${from} is past the end`,
        );
      }

      const requested = Math.min(limit ?? MAX_READ_LINES, MAX_READ_LINES);
      const window = all.slice(from - 1, from - 1 + requested);

      // Cut on the character cap at a line boundary where possible, so `to`
      // keeps meaning "this line came back whole". A single line over the cap is
      // the exception and is cut inside, because the alternative is returning
      // nothing at all.
      let chars = 0;
      let kept = 0;
      let cutInsideLine = false;
      for (const line of window) {
        const cost = countChars(line) + (kept > 0 ? 1 : 0); // the joining LF
        if (chars + cost > MAX_READ_CHARS) {
          if (kept === 0) {
            kept = 1;
            cutInsideLine = true;
          }
          break;
        }
        chars += cost;
        kept++;
      }

      let content = window.slice(0, kept).join("\n");
      if (cutInsideLine) content = sliceChars(content, MAX_READ_CHARS);

      // Four outcomes, in the order they take precedence. `complete` means "this
      // is the whole file", so a window the caller asked for is not complete
      // either — it is just truncated for a reason the caller already knows.
      const reachedEnd = from - 1 + window.length >= all.length;
      let truncatedBy: ReadTruncation | null = null;
      if (cutInsideLine || kept < window.length) {
        truncatedBy = "char-limit";
      } else if (!reachedEnd) {
        // Whose limit stopped it: the caller's, or ours. A `limit` above the cap
        // is ours, which is why this compares against the cap rather than only
        // checking that a limit was passed.
        truncatedBy =
          limit !== undefined && limit <= MAX_READ_LINES ? "range" : "line-limit";
      } else if (from > 1) {
        truncatedBy = "range";
      }

      const to = all.length === 0 ? 0 : from + kept - 1;
      const details: ReadFileDetails = {
        path: stat.path,
        content,
        bytes: stat.size,
        lines: all.length,
        from: all.length === 0 ? 0 : from,
        to,
        complete: truncatedBy === null,
        truncatedBy,
        lossy,
        storage: stat.storage,
      };

      return reply(
        details,
        truncatedBy === null
          ? undefined
          : `lines ${details.from}-${details.to} of ${all.length}` +
              (truncatedBy === "range"
                ? " (the range you asked for)"
                : ` (stopped by the ${truncatedBy})`) +
              ". Read further with offset/limit.",
      );
    },
  };
}

/* ----------------------------------------------------------------- write_file */

const writeFileSchema = Type.Object({
  path: pathParameter,
  content: Type.String({
    description:
      "The file's complete new contents, encoded as UTF-8. This replaces the " +
      "file if it already exists; use edit_file to change part of one.",
  }),
});

export function createWriteFileTool(
  fs: FileStore,
): AgentTool<typeof writeFileSchema, WriteFileDetails> {
  return {
    name: "write_file",
    executionMode: SEQUENTIAL,
    label: "write file",
    description:
      "Create or overwrite a file, creating parent directories as needed. " +
      "Returns the size written and whether it replaced an existing file. To " +
      "change part of a file, prefer edit_file: it will not silently discard " +
      "content you have not read.",
    parameters: writeFileSchema,
    async execute(_toolCallId, { path, content }) {
      const previous = fs.stat(path);
      if (previous?.kind === "dir") {
        throw new FsError(`${previous.path} is a directory`);
      }

      const bytes = encoder.encode(content);
      const stat = await fs.write(path, bytes);

      const details: WriteFileDetails = {
        path: stat.path,
        bytes: stat.size,
        lines: splitLines(content).length,
        storage: stat.storage,
        created: previous === null,
        previousBytes: previous?.size ?? null,
      };
      return reply(details);
    },
  };
}

/* ------------------------------------------------------------------ edit_file */

const editFileSchema = Type.Object({
  path: pathParameter,
  oldText: Type.String({
    description:
      "The exact text to replace, including whitespace and newlines. It must " +
      "occur exactly once unless replaceAll is true; if it occurs more than " +
      "once the edit is refused and the line numbers are reported, so include " +
      "enough surrounding context to be unambiguous.",
  }),
  newText: Type.String({
    description: "The replacement text. Empty deletes the matched text.",
  }),
  replaceAll: Type.Optional(
    Type.Boolean({
      description: "Replace every occurrence instead of requiring exactly one.",
    }),
  ),
});

export function createEditFileTool(
  fs: FileStore,
): AgentTool<typeof editFileSchema, EditFileDetails> {
  return {
    name: "edit_file",
    executionMode: SEQUENTIAL,
    label: "edit file",
    description:
      "Replace exact text in a file. Fails, changing nothing, if the text is " +
      "not found or is ambiguous. Use it instead of write_file when you are " +
      "changing part of a file you have read.",
    parameters: editFileSchema,
    async execute(_toolCallId, { path, oldText, newText, replaceAll }) {
      if (oldText.length === 0) {
        throw new FsError(
          "oldText must not be empty: an empty string occurs everywhere",
        );
      }
      if (oldText === newText) {
        throw new FsError("oldText and newText are identical; nothing to do");
      }

      const { stat, text, lossy } = await readText(fs, path);
      if (lossy) {
        // The decode substituted U+FFFD for bytes it could not read, so writing
        // the edited string back would replace those bytes with the replacement
        // character — an edit to a line the model never asked about.
        throw new FsError(
          `${stat.path} is not valid UTF-8; editing it would corrupt the bytes ` +
            `that could not be decoded`,
        );
      }

      const at = occurrencesOf(text, oldText);
      if (at.length === 0) {
        throw new FsError(`oldText does not occur in ${stat.path}`);
      }
      if (at.length > 1 && replaceAll !== true) {
        const lines = at
          .slice(0, MAX_REPORTED_EDIT_LINES)
          .map((index) => lineOf(text, index));
        throw new FsError(
          `oldText occurs ${at.length} times in ${stat.path} (lines ` +
            `${lines.join(", ")}${at.length > lines.length ? ", ..." : ""}); ` +
            `add surrounding context to make it unique, or pass replaceAll`,
        );
      }

      const cut = replaceAll === true ? at : at.slice(0, 1);
      const updated = spliceAll(text, cut, oldText.length, newText);
      const written = await fs.write(stat.path, encoder.encode(updated));

      const lines = cut
        .slice(0, MAX_REPORTED_EDIT_LINES)
        .map((index) => lineOf(text, index));
      const details: EditFileDetails = {
        path: written.path,
        replacements: cut.length,
        occurrences: at.length,
        lines,
        moreLines: cut.length - lines.length,
        bytes: written.size,
        previousBytes: stat.size,
        storage: written.storage,
      };
      return reply(details);
    },
  };
}

/* ------------------------------------------------------------------- list_dir */

const listDirSchema = Type.Object({
  path: Type.Optional(
    Type.String({
      description: "Absolute directory path. Defaults to '/', the root.",
    }),
  ),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: `Most entries to return. Capped at ${MAX_LIST_ENTRIES}.`,
    }),
  ),
});

export function createListDirTool(
  fs: FileStore,
): AgentTool<typeof listDirSchema, ListDirDetails> {
  return {
    name: "list_dir",
    executionMode: SEQUENTIAL,
    label: "list directory",
    description:
      "List the direct children of a directory: name, kind (file or dir), " +
      "size in bytes, and modification time. Not recursive — use glob with " +
      "'**' for that.",
    parameters: listDirSchema,
    async execute(_toolCallId, { path, limit }) {
      const target = path ?? "/";
      const stat = fs.stat(target);
      // The root is implicit: it has no row, because nothing creates or deletes
      // it. Every other directory the model names must exist, and saying so is
      // more useful than an empty listing that reads like an empty directory.
      if (stat === null && normalizePath(target) !== "/") {
        throw new FsError(`no such directory: ${normalizePath(target)}`);
      }
      if (stat !== null && stat.kind === "file") {
        throw new FsError(`${stat.path} is a file, not a directory`);
      }

      const children = fs.list(target);
      const cap = Math.min(limit ?? MAX_LIST_ENTRIES, MAX_LIST_ENTRIES);
      const entries = children.slice(0, cap).map(toEntry);

      const details: ListDirDetails = {
        path: normalizePath(target),
        entries,
        total: children.length,
        returned: entries.length,
        complete: entries.length === children.length,
      };
      return reply(
        details,
        details.complete
          ? undefined
          : `${details.returned} of ${details.total} entries. Raise limit or ` +
              `narrow the directory.`,
      );
    },
  };
}

/* ----------------------------------------------------------------------- glob */

const globSchema = Type.Object({
  pattern: Type.String({
    description:
      "Glob pattern. Supported: '*' (within one path segment), '**' (zero or " +
      "more segments), '?', '{a,b}' alternation, and character classes " +
      "'[abc]' '[a-z]' '[!abc]'. Not supported: backslash escapes, '!' " +
      "negation, extglob '@(a|b)', POSIX '[[:alpha:]]', '{1..5}' ranges, and " +
      "'~'. Matching is case-sensitive. A relative pattern is resolved against " +
      "`from`.",
  }),
  from: Type.Optional(
    Type.String({
      description: "Base directory for a relative pattern. Defaults to '/'.",
    }),
  ),
  kind: Type.Optional(
    Type.Union([Type.Literal("file"), Type.Literal("dir"), Type.Literal("any")], {
      description:
        "Which rows may match. Defaults to 'file'; directories are rows here " +
        "too, so ask for 'dir' or 'any' if you want them.",
    }),
  ),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: `Most paths to return. Capped at ${MAX_GLOB_RESULTS}.`,
    }),
  ),
});

export function createGlobTool(
  fs: FileStore,
): AgentTool<typeof globSchema, GlobDetails> {
  return {
    name: "glob",
    executionMode: SEQUENTIAL,
    label: "glob",
    description:
      "Find files by path pattern, sorted by path. Returns paths only — use " +
      "list_dir for sizes or read_file for content. '**/*.ts' is every " +
      "TypeScript file; '/src/**' is everything under /src.",
    parameters: globSchema,
    async execute(_toolCallId, { pattern, from, kind, limit }) {
      const matched = glob(fs, pattern, { from, kind: kind ?? "file" });
      const cap = Math.min(limit ?? MAX_GLOB_RESULTS, MAX_GLOB_RESULTS);
      const paths = matched.slice(0, cap).map((stat) => stat.path);

      const details: GlobDetails = {
        pattern,
        from: normalizePath(from ?? "/"),
        kind: kind ?? "file",
        paths,
        total: matched.length,
        returned: paths.length,
        complete: paths.length === matched.length,
      };
      return reply(
        details,
        details.complete
          ? undefined
          : `${details.returned} of ${details.total} matching paths. Narrow the ` +
              `pattern or raise limit.`,
      );
    },
  };
}

/* ----------------------------------------------------------------------- grep */

const grepSchema = Type.Object({
  pattern: Type.String({
    description:
      "Regular expression, or literal text when fixed is true. Supported: " +
      "literals, '.', character classes, '*' '+' '?' '{m,n}', alternation, " +
      "groups, '^' '$' (line anchors), '\\b', and '\\d' '\\w' '\\s'. Not " +
      "supported and refused by name: backreferences, lookahead and " +
      "lookbehind, and lazy quantifiers — the engine is hand-written and " +
      "linear-time, and those are the constructs that would break that. " +
      "Matching is leftmost-longest.",
  }),
  include: Type.Optional(
    Type.String({
      description:
        "Glob pattern selecting which files to search. Defaults to '**', " +
        "everything. Same syntax as the glob tool.",
    }),
  ),
  from: Type.Optional(
    Type.String({
      description: "Base directory for a relative include. Defaults to '/'.",
    }),
  ),
  fixed: Type.Optional(
    Type.Boolean({
      description:
        "Treat pattern as literal text, so regex metacharacters match themselves.",
    }),
  ),
  caseInsensitive: Type.Optional(
    Type.Boolean({ description: "Fold case. Defaults to false." }),
  ),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      description:
        `Most matching lines to return. Defaults to ${DEFAULT_GREP_MATCHES}, ` +
        `capped at ${MAX_MATCHES}.`,
    }),
  ),
});

export function createGrepTool(
  fs: FileStore,
): AgentTool<typeof grepSchema, GrepToolDetails> {
  return {
    name: "grep",
    executionMode: SEQUENTIAL,
    label: "grep",
    description:
      "Search file contents. Returns one match per line — path, line number, " +
      "column and the line's text — ordered by path then line. Read " +
      "`complete` before concluding anything from an empty or short result: " +
      "when it is false, `skipped` names every file that was not searched and " +
      "`stoppedBy` names the cap that stopped the search.",
    parameters: grepSchema,
    async execute(_toolCallId, args) {
      const { pattern, include, from, fixed, caseInsensitive, limit } = args;
      const result = await grep(fs, pattern, {
        include,
        from,
        fixed,
        caseInsensitive,
        limit: limit ?? DEFAULT_GREP_MATCHES,
      });

      const details: GrepToolDetails = {
        pattern: result.pattern,
        matches: result.matches.map((match) => ({
          path: match.path,
          line: match.line,
          column: match.column,
          text: match.text,
          lossy: match.lossy,
          textTruncated: match.textTruncated,
        })),
        complete: result.complete,
        skipped: result.skipped,
        stoppedBy: result.stoppedBy,
        candidates: result.candidates,
        filesSearched: result.filesSearched,
        filesMatched: result.filesMatched,
        bytesRead: result.bytesRead,
      };

      return reply(details, result.complete ? undefined : incompleteGrep(result));
    },
  };
}

/**
 * The sentence a model reads before an incomplete search result.
 *
 * It names both halves separately, because they mean different things: a skip
 * says a file was never looked at, and a stop says the search ended early and
 * files *after* it were never reached. A model that only sees "incomplete" tends
 * to retry the same search; one that is told which files were skipped can name
 * them in the next call.
 */
function incompleteGrep(result: GrepToolDetails): string {
  const parts: string[] = [];
  if (result.skipped.length > 0) {
    const reasons = new Set(result.skipped.map((skip) => skip.reason));
    parts.push(
      `${result.skipped.length} file${result.skipped.length === 1 ? "" : "s"} ` +
        `not searched (${[...reasons].join(", ")})`,
    );
  }
  for (const stop of result.stoppedBy) {
    parts.push(
      `stopped at the ${stop.limit}-match limit` +
        (stop.atPath === null ? "" : ` inside ${stop.atPath}`) +
        `, leaving ${stop.filesUnsearched} file` +
        `${stop.filesUnsearched === 1 ? "" : "s"} unsearched`,
    );
  }
  return (
    `${parts.join("; ")}. This is a subset of the matches, not all of them — ` +
    `see skipped and stoppedBy.`
  );
}

/* ---------------------------------------------------------------- delete_path */

const deletePathSchema = Type.Object({
  path: pathParameter,
  recursive: Type.Optional(
    Type.Boolean({
      description:
        "Required to delete a directory that is not empty. Deleting a file " +
        "never needs it.",
    }),
  ),
});

export function createDeletePathTool(
  fs: FileStore,
): AgentTool<typeof deletePathSchema, DeletePathDetails> {
  return {
    name: "delete_path",
    executionMode: SEQUENTIAL,
    label: "delete path",
    description:
      "Delete a file, or a directory and everything under it. Deleting a " +
      "non-empty directory requires recursive: true. There is no undo.",
    parameters: deletePathSchema,
    async execute(_toolCallId, { path, recursive }) {
      // The root has no row — it is implicit, and nothing creates or deletes it
      // — so `stat` would call it missing and the model would be told the wrong
      // thing about the one path it must not delete. `FileStore.remove` refuses
      // it too; this is only about which sentence comes back.
      if (normalizePath(path) === "/") {
        throw new FsError("cannot delete the filesystem root");
      }

      const stat = fs.stat(path);
      if (stat === null) {
        throw new FsError(`no such path: ${normalizePath(path)}`);
      }

      // `FileStore.remove` is unconditionally recursive, which is right for a
      // function and wrong for a tool: the model asks for this in a sentence,
      // and a sentence does not distinguish "delete the log" from "delete the
      // tree the log is in". Counting first, then refusing by name, turns a
      // destructive default into a decision the model has to make on purpose.
      if (stat.kind === "dir" && recursive !== true) {
        // `/dir/**/*`, not `/dir/**`: feat-011's `**` is zero-or-more segments
        // with no special case at the end, so `/dir/**` matches `/dir` itself and
        // every empty directory would look non-empty. The extra `/*` is that
        // matcher's documented spelling for "under it, excluding it".
        const contents = glob(fs, `${stat.path}/**/*`, { kind: "any" });
        if (contents.length > 0) {
          throw new FsError(
            `${stat.path} is a directory containing ${contents.length} ` +
              `path${contents.length === 1 ? "" : "s"}; pass recursive: true ` +
              `to delete it and everything under it`,
          );
        }
      }

      const removed = await fs.remove(stat.path);
      const details: DeletePathDetails = {
        path: stat.path,
        kind: stat.kind,
        removed,
        recursive: recursive === true,
      };
      return reply(details);
    },
  };
}

/* ------------------------------------------------------------------ the seven */

/**
 * The tool names this module defines, in registration order.
 *
 * Exported so the count can be *checked* rather than stated: `test/tools.test.ts`
 * asserts that {@link createFileTools} produces exactly these names, and
 * `/thread/:id/tools` reports what the Durable Object actually handed the model.
 * T2.5's instruction is "count them honestly", and a hand-maintained number in a
 * document is exactly the thing that drifts.
 */
export const FILE_TOOL_NAMES = [
  "read_file",
  "write_file",
  "edit_file",
  "list_dir",
  "glob",
  "grep",
  "delete_path",
] as const;

/**
 * Build the seven file tools over one {@link FileStore}.
 *
 * The store is the only thing they close over, and it was constructed with the
 * tenant id captured in the Durable Object's constructor. That is the whole
 * isolation argument at this layer: there is no tenant parameter to get wrong,
 * because there is no tenant parameter.
 */
export function createFileTools(fs: FileStore): AgentTool<any>[] {
  return [
    createReadFileTool(fs),
    createWriteFileTool(fs),
    createEditFileTool(fs),
    createListDirTool(fs),
    createGlobTool(fs),
    createGrepTool(fs),
    createDeletePathTool(fs),
  ];
}

/* -------------------------------------------------------------------- plumbing */

const encoder = new TextEncoder();

// Two decoders, exactly as `grep.ts` has: the strict one is how a file finds out
// it is not valid UTF-8, which has to be known before the lenient decode's
// replacement characters have hidden the evidence. `ignoreBOM: true` means "do
// not strip a leading U+FEFF" — a BOM is content here, as it is to grep.
const decoderOptions = { ignoreBOM: true } as const;
const strictDecoder = new TextDecoder("utf-8", { ...decoderOptions, fatal: true });
const lenientDecoder = new TextDecoder("utf-8", {
  ...decoderOptions,
  fatal: false,
});

/**
 * The shape both {@link createReadFileTool} and {@link createEditFileTool} need:
 * the row, the decoded text, and whether the decode lost anything.
 *
 * Every refusal a text tool can make lives here, so both tools refuse the same
 * things for the same reasons: a missing path, a directory, and a binary file.
 * The binary rule is `grep`'s — **a file containing a NUL byte is binary** — and
 * it is the same rule for the same reason: it is what people expect, it costs one
 * pass, and being wrong about it (UTF-16 text, a NUL-free JPEG) is visible rather
 * than silent.
 */
async function readText(
  fs: FileStore,
  path: string,
): Promise<{ stat: FileStat; text: string; lossy: boolean }> {
  const stat = fs.stat(path);
  if (stat === null) {
    throw new FsError(`no such file: ${normalizePath(path)}`);
  }
  if (stat.kind === "dir") {
    throw new FsError(`${stat.path} is a directory`);
  }

  const bytes = await fs.read(stat.path);
  if (bytes === null) {
    // The row was there a moment ago. Reported as a fault rather than as an
    // empty file, because an empty read is a conclusion the model would act on.
    throw new FsError(`${stat.path} vanished while it was being read`);
  }

  const nul = bytes.indexOf(0);
  if (nul !== -1) {
    throw new FsError(
      `${stat.path} is a binary file (NUL byte at offset ${nul}, ${stat.size} ` +
        `bytes total); this tool returns text only`,
    );
  }

  try {
    return { stat, text: strictDecoder.decode(bytes), lossy: false };
  } catch {
    return { stat, text: lenientDecoder.decode(bytes), lossy: true };
  }
}

/**
 * Split text into lines exactly as `grep.ts` counts them.
 *
 * **This function's only job is to agree with grep**, because `read_file`'s
 * `offset` is documented as taking the line number grep reports. Split on LF
 * only; a trailing LF does not invent an empty last line; an empty file has no
 * lines at all. A CR is left where it is — it is part of the line's text, and
 * grep strips one only for matching, not for reporting.
 */
function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** 1-based line number of a code unit index. Counts the LFs before it. */
function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 0x0a) line++;
  }
  return line;
}

/** Every start index of `needle` in `haystack`. Non-overlapping, left to right. */
function occurrencesOf(haystack: string, needle: string): number[] {
  const out: number[] = [];
  let at = haystack.indexOf(needle);
  while (at !== -1) {
    out.push(at);
    at = haystack.indexOf(needle, at + needle.length);
  }
  return out;
}

/** Replace `length` code units at each index with `replacement`, right to left. */
function spliceAll(
  text: string,
  indices: number[],
  length: number,
  replacement: string,
): string {
  let out = text;
  for (let i = indices.length - 1; i >= 0; i--) {
    const at = indices[i]!;
    out = out.slice(0, at) + replacement + out.slice(at + length);
  }
  return out;
}

/** Code points, not UTF-16 code units — the unit feat-012 caps lines in. */
function countChars(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; ) {
    const code = text.codePointAt(i)!;
    i += code > 0xffff ? 2 : 1;
    count++;
  }
  return count;
}

/** The first `limit` code points of `text`, never splitting a surrogate pair. */
function sliceChars(text: string, limit: number): string {
  let count = 0;
  for (let i = 0; i < text.length; ) {
    if (count === limit) return text.slice(0, i);
    const code = text.codePointAt(i)!;
    i += code > 0xffff ? 2 : 1;
    count++;
  }
  return text;
}

function toEntry(stat: FileStat): DirEntry {
  const cut = stat.path.lastIndexOf("/");
  return {
    name: stat.path.slice(cut + 1),
    path: stat.path,
    kind: stat.kind,
    size: stat.size,
    mtime: stat.mtime,
  };
}

/**
 * Wrap details as a tool result, shouting first when the answer is partial.
 *
 * The model reads `content`; a program reads `details`. Both carry the same
 * facts, and the warning is not a substitute for `complete` — it is the version
 * of it that survives being skim-read.
 */
function reply<T>(
  details: T,
  warning?: string,
): { content: [{ type: "text"; text: string }]; details: T } {
  const body = JSON.stringify(details);
  return {
    content: [
      {
        type: "text",
        text:
          warning === undefined
            ? body
            : `${INCOMPLETE_PREFIX} ${warning}\n${body}`,
      },
    ],
    details,
  };
}
