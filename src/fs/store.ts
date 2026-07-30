import { sha256 } from "../r2";
import { SPILLOVER_THRESHOLD } from "./limits";
import { ancestorsOf, FsError, normalizePath, parentOf } from "./paths";

/**
 * The filesystem: one SQLite table inside the Durable Object, with content
 * above the measured threshold spilled to R2.
 *
 * ## The routing rule, and why it is not a judgement call
 *
 * Content of `size <= SPILLOVER_THRESHOLD` lives in the row's `content` BLOB;
 * anything larger goes to R2 and the row keeps `r2_key` instead. The threshold
 * is 1 MiB and it came out of feat-009's deployed measurement — see
 * `src/fs/limits.ts`, which carries the provenance, and `docs/DECISIONS.md`.
 *
 * ## What the API deliberately is not
 *
 * feat-011 (glob), feat-012 (grep) and feat-013 (the tool surface) all sit on
 * this class, so the surface is small on purpose: {@link write}, {@link read},
 * {@link stat}, {@link stats}, {@link list}, {@link remove}. Glob filters
 * {@link stats}; grep walks {@link stats} and calls {@link read}. Neither needs
 * to know whether a file is inline or in R2, and that is the point of routing
 * here rather than at the tool layer.
 *
 * {@link rawRow} is the exception and exists for inspection only: feat-010's
 * acceptance check has to show the actual stored row rather than assert which
 * path a write took.
 */

/** The subset of `R2Bucket` the filesystem uses. Narrowed so tests can fake it. */
export interface FsBucket {
  put(key: string, value: Uint8Array): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(key: string): Promise<void>;
  head(key: string): Promise<{ size: number } | null>;
}

/**
 * The slice of `DurableObjectStorage` this needs. Narrowed to an interface for
 * the same reason `TranscriptStorage` is: the store can then be exercised
 * against a real SQLite engine in unit tests, including the CHECK constraint
 * and the transaction, rather than against a mock that would assert nothing.
 */
export interface FsSql {
  exec(
    query: string,
    ...bindings: unknown[]
  ): { toArray(): Record<string, unknown>[] };
}

export interface FsStorage {
  readonly sql: FsSql;
  transactionSync<T>(closure: () => T): T;
}

/** Where a row's content actually is. `none` is a directory: it has none. */
export type StorageKind = "inline" | "r2" | "none";

/** Metadata for one path. Never carries content — that is {@link FileStore.read}. */
export interface FileStat {
  path: string;
  parent: string;
  kind: "file" | "dir";
  /** Content length in bytes. Always 0 for a directory. */
  size: number;
  mtime: number;
  storage: StorageKind;
  /** The R2 object key, non-null iff `storage === "r2"`. */
  r2Key: string | null;
}

/**
 * A row exactly as SQLite handed it back, for inspection.
 *
 * `content` is the raw column value — `null`, or whatever the engine returns
 * for a BLOB (an `ArrayBuffer` under Durable Objects, a `Uint8Array` under
 * `bun:sqlite`). It is left unconverted on purpose: the acceptance check needs
 * to report what is in the row, not a tidied version of it.
 */
export interface RawFileRow {
  path: unknown;
  parent: unknown;
  kind: unknown;
  size: unknown;
  mtime: unknown;
  storage: unknown;
  content: unknown;
  r2_key: unknown;
}

const COLUMNS = `path, parent, kind, size, mtime, storage, r2_key`;

const MIGRATIONS = [
  // The schema is docs/ARCHITECTURE.md's, with one addition: `storage` also
  // takes 'none', which is exactly the directory rows — a directory has no
  // content, so calling it 'inline' with a NULL blob would make the storage
  // column mean two different things.
  //
  // The CHECK is not decoration. "content is non-null iff storage='inline'" is
  // the invariant feat-010's acceptance check inspects, and feat-012's grep
  // will branch on; enforcing it in the engine means a bug in this file fails
  // at the INSERT rather than becoming a row that lies about where its bytes
  // are.
  `CREATE TABLE IF NOT EXISTS files (
     path     TEXT PRIMARY KEY,
     parent   TEXT NOT NULL,
     kind     TEXT NOT NULL,
     size     INTEGER NOT NULL,
     mtime    INTEGER NOT NULL,
     storage  TEXT NOT NULL,
     content  BLOB,
     r2_key   TEXT,
     CHECK (kind IN ('file', 'dir')),
     CHECK (
       (storage = 'inline' AND content IS NOT NULL AND r2_key IS NULL
                          AND kind = 'file')
       OR (storage = 'r2'  AND content IS NULL     AND r2_key IS NOT NULL
                           AND kind = 'file')
       OR (storage = 'none' AND content IS NULL    AND r2_key IS NULL
                            AND kind = 'dir')
     )
   );`,
  `CREATE INDEX IF NOT EXISTS files_parent ON files(parent);`,
  // Spilled content is content-addressed, so several paths can share one R2
  // object. Deleting a path must not delete an object another path still points
  // at, and this index is what makes that check cheap.
  `CREATE INDEX IF NOT EXISTS files_r2_key ON files(r2_key);`,
];

export class FileStore {
  constructor(
    private readonly storage: FsStorage,
    private readonly bucket: FsBucket,
    /**
     * Bound at Durable Object construction and passed straight in. It is the
     * R2 key prefix and nothing else reads it — it is never a parameter the
     * model or the sandbox can supply.
     */
    private readonly tenantId: string,
  ) {
    for (const statement of MIGRATIONS) this.storage.sql.exec(statement);
  }

  /**
   * Write `content` to `path`, creating any missing parent directories.
   *
   * **Routing happens here and nowhere else.** At or below the threshold the
   * bytes go in the row; above it they go to R2 under
   * `tenant/<id>/<sha256 of the content>` and the row keeps the key.
   *
   * Two orderings worth stating, because both are deliberate:
   *
   * 1. **R2 put before the row insert.** If the put succeeds and the insert
   *    fails, the bucket holds an object nothing points at — wasted bytes. The
   *    other order risks a row pointing at an object that does not exist, which
   *    is a read that fails. An orphan is cheaper than a dangling pointer.
   * 2. **The old object is collected after the new row commits**, and only if no
   *    surviving row still references it. Content-addressing means two paths
   *    with identical content share one object, so an unconditional delete on
   *    overwrite would break the other path.
   */
  async write(
    rawPath: string,
    content: Uint8Array,
    now = Date.now(),
  ): Promise<FileStat> {
    const path = normalizePath(rawPath);
    if (path === "/") {
      throw new FsError("cannot write to the filesystem root");
    }

    const previous = this.stat(path);
    if (previous?.kind === "dir") {
      throw new FsError(`${path} is a directory`);
    }

    const ancestors = ancestorsOf(path);
    for (const ancestor of ancestors) {
      if (this.stat(ancestor)?.kind === "file") {
        throw new FsError(
          `cannot create ${path}: ${ancestor} is a file, not a directory`,
        );
      }
    }

    const size = content.byteLength;
    const inline = size <= SPILLOVER_THRESHOLD;
    const r2Key = inline
      ? null
      : `tenant/${this.tenantId}/${await sha256(content)}`;

    if (r2Key !== null) {
      await this.bucket.put(r2Key, content);
    }

    const stat: FileStat = {
      path,
      parent: parentOf(path),
      kind: "file",
      size,
      mtime: now,
      storage: inline ? "inline" : "r2",
      r2Key,
    };

    this.storage.transactionSync(() => {
      for (const ancestor of ancestors) {
        this.storage.sql.exec(
          `INSERT OR IGNORE INTO files
             (path, parent, kind, size, mtime, storage, content, r2_key)
           VALUES (?, ?, 'dir', 0, ?, 'none', NULL, NULL);`,
          ancestor,
          parentOf(ancestor),
          now,
        );
      }
      this.storage.sql.exec(
        `INSERT INTO files
           (path, parent, kind, size, mtime, storage, content, r2_key)
         VALUES (?, ?, 'file', ?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET
           size = excluded.size, mtime = excluded.mtime,
           storage = excluded.storage, content = excluded.content,
           r2_key = excluded.r2_key;`,
        stat.path,
        stat.parent,
        stat.size,
        stat.mtime,
        stat.storage,
        inline ? content : null,
        r2Key,
      );
    });

    if (previous?.r2Key && previous.r2Key !== r2Key) {
      await this.collect(previous.r2Key);
    }

    return stat;
  }

  /**
   * The bytes at `path`, or `null` if nothing is there.
   *
   * Callers do not learn where the content was: that is the whole reason the
   * routing lives in this class. A directory is an error rather than an empty
   * read, because a caller that asked to read one has a bug the model can fix.
   */
  async read(rawPath: string): Promise<Uint8Array | null> {
    const path = normalizePath(rawPath);
    const row = this.rawRow(path);
    if (row === null) return null;
    if (row.kind === "dir") {
      throw new FsError(`${path} is a directory`);
    }

    if (row.storage === "inline") {
      return toBytes(row.content);
    }

    const key = String(row.r2_key);
    const object = await this.bucket.get(key);
    if (object === null) {
      // The row points at an object that is not there. Loud, because it means
      // the two stores disagree — silently returning empty would look to grep
      // like a file with no matches.
      throw new FsError(`${path} points at missing R2 object ${key}`);
    }
    return new Uint8Array(await object.arrayBuffer());
  }

  /** Metadata for one path, or `null`. Does not touch R2. */
  stat(rawPath: string): FileStat | null {
    const path = normalizePath(rawPath);
    const row = this.storage.sql
      .exec(`SELECT ${COLUMNS} FROM files WHERE path = ?;`, path)
      .toArray()[0];
    return row === undefined ? null : toStat(row);
  }

  /**
   * Every row, files and directories, ordered by path.
   *
   * The walk feat-011's glob and feat-012's grep are built on. There is no
   * filesystem to enumerate — this table is the filesystem — so this is what
   * "walk the tree" means here.
   */
  stats(): FileStat[] {
    return this.storage.sql
      .exec(`SELECT ${COLUMNS} FROM files ORDER BY path;`)
      .toArray()
      .map(toStat);
  }

  /** The direct children of a directory, ordered by path. The `ls`. */
  list(rawParent: string): FileStat[] {
    const parent = normalizePath(rawParent);
    return this.storage.sql
      .exec(
        `SELECT ${COLUMNS} FROM files WHERE parent = ? ORDER BY path;`,
        parent,
      )
      .toArray()
      .map(toStat);
  }

  /**
   * Delete a path, recursively if it is a directory. Returns rows removed.
   *
   * R2 objects are collected after the rows are gone, and only those no
   * surviving row references — see {@link write} for why that condition exists.
   */
  async remove(rawPath: string): Promise<number> {
    const path = normalizePath(rawPath);
    if (path === "/") {
      throw new FsError("cannot delete the filesystem root");
    }
    if (this.stat(path) === null) return 0;

    const [lower, upper] = subtreeBounds(path);
    const doomed = this.storage.sql
      .exec(
        `SELECT ${COLUMNS} FROM files
         WHERE path = ? OR (path >= ? AND path < ?);`,
        path,
        lower,
        upper,
      )
      .toArray()
      .map(toStat);

    this.storage.transactionSync(() => {
      this.storage.sql.exec(
        `DELETE FROM files WHERE path = ? OR (path >= ? AND path < ?);`,
        path,
        lower,
        upper,
      );
    });

    for (const key of new Set(
      doomed.map((row) => row.r2Key).filter((key): key is string => key !== null),
    )) {
      await this.collect(key);
    }

    return doomed.length;
  }

  /**
   * The row for `path` exactly as SQLite returned it, or `null`.
   *
   * For inspection only. feat-010's acceptance check has to *show* that the 1 KB
   * file's bytes are in the `content` column and that the 5 MB file's row holds
   * a key and a NULL content — an assertion from the code that did the writing
   * would be worth nothing.
   */
  rawRow(rawPath: string): RawFileRow | null {
    const path = normalizePath(rawPath);
    const row = this.storage.sql
      .exec(
        `SELECT path, parent, kind, size, mtime, storage, content, r2_key
         FROM files WHERE path = ?;`,
        path,
      )
      .toArray()[0];
    return row === undefined ? null : (row as unknown as RawFileRow);
  }

  /** Delete an R2 object if, and only if, no row still points at it. */
  private async collect(key: string): Promise<void> {
    const referenced = this.storage.sql
      .exec(`SELECT 1 AS n FROM files WHERE r2_key = ? LIMIT 1;`, key)
      .toArray()[0];
    if (referenced === undefined) {
      await this.bucket.delete(key);
    }
  }
}

function toStat(row: Record<string, unknown>): FileStat {
  return {
    path: String(row.path),
    parent: String(row.parent),
    kind: row.kind === "dir" ? "dir" : "file",
    size: Number(row.size),
    mtime: Number(row.mtime),
    storage: row.storage as StorageKind,
    r2Key: row.r2_key === null || row.r2_key === undefined
      ? null
      : String(row.r2_key),
  };
}

/**
 * A BLOB column as bytes.
 *
 * Durable Object SQLite hands back an `ArrayBuffer`; `bun:sqlite`, which the
 * unit tests run against, hands back a `Uint8Array`. Both are accepted so the
 * tests exercise this code rather than a variant of it.
 */
export function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new FsError(`content column is not a blob: ${typeof value}`);
}

/**
 * Half-open key range covering everything under `path`.
 *
 * A range, not `LIKE '/dir/%'` or `GLOB`: a path is user-supplied and may
 * contain `%`, `_`, `*` or `[`, every one of which is a metacharacter to one of
 * those operators. `path` is `TEXT PRIMARY KEY` with SQLite's default BINARY
 * collation, so the bound is exact — `"/a/"` through `"/a0"` is every string
 * starting `"/a/"`, and `0x30` is `0x2f + 1`.
 */
export function subtreeBounds(path: string): [string, string] {
  const prefix = path + "/";
  const upper = path + String.fromCharCode("/".charCodeAt(0) + 1);
  return [prefix, upper];
}
