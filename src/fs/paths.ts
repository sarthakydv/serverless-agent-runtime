import { MAX_PATH_BYTES } from "./limits";

/**
 * A filesystem error the caller is expected to report, not a bug.
 *
 * Thrown for a path the model wrote badly, a read of a directory, or a write
 * over one. Kept as its own class so feat-013's tool surface can turn it into a
 * tool error the model can act on, while a genuine fault still surfaces as an
 * ordinary `Error`.
 */
export class FsError extends Error {
  override readonly name = "FsError";
}

const encoder = new TextEncoder();

/**
 * Canonicalise a path, or throw {@link FsError} explaining why it cannot be one.
 *
 * There is no working directory here — a Durable Object has no process and no
 * cwd — so every path is absolute and normalisation is total: the same file has
 * exactly one spelling, which is what lets `path` be the primary key and lets
 * feat-011's glob match against stored strings rather than resolving anything.
 *
 * `..` is resolved rather than rejected, and resolving past the root is refused.
 * Refusing is the load-bearing half: this filesystem is per-tenant by
 * construction (one table inside one Durable Object), and a path that walked
 * above `/` would be asking for something outside that table.
 */
export function normalizePath(input: string): string {
  if (typeof input !== "string") {
    throw new FsError("path must be a string");
  }
  if (input.length === 0) {
    throw new FsError("path must not be empty");
  }
  if (!input.startsWith("/")) {
    throw new FsError(`path must be absolute (start with "/"): ${input}`);
  }
  // Control characters, including NUL. SQLite would store them happily; they
  // exist in a path only by accident or by attack.
  for (const char of input) {
    const code = char.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f) {
      throw new FsError("path must not contain control characters");
    }
  }

  const out: string[] = [];
  for (const segment of input.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length === 0) {
        throw new FsError(`path escapes the filesystem root: ${input}`);
      }
      out.pop();
      continue;
    }
    out.push(segment);
  }

  const path = "/" + out.join("/");
  const bytes = encoder.encode(path).byteLength;
  if (bytes > MAX_PATH_BYTES) {
    throw new FsError(
      `path is ${bytes} bytes, over the ${MAX_PATH_BYTES}-byte limit`,
    );
  }
  return path;
}

/** The normalized parent of a normalized path. The root is its own parent. */
export function parentOf(path: string): string {
  if (path === "/") return "/";
  const cut = path.lastIndexOf("/");
  return cut === 0 ? "/" : path.slice(0, cut);
}

/**
 * Every directory a path lives under, root first, root itself excluded.
 *
 * `/` is deliberately not in the list: it is implicit, has no row, and cannot be
 * created or deleted. Everything else is materialised as a `dir` row when a file
 * is written under it — see {@link FileStore.write}.
 */
export function ancestorsOf(path: string): string[] {
  const out: string[] = [];
  let current = parentOf(path);
  while (current !== "/") {
    out.unshift(current);
    current = parentOf(current);
  }
  return out;
}
