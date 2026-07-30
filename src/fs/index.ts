/**
 * The filesystem (feat-010).
 *
 * One SQLite table inside the Durable Object, with content above the measured
 * spillover threshold routed to R2. The read/write surface is deliberately
 * small — feat-011 (glob), feat-012 (grep) and feat-013 (the tool surface) all
 * sit on it, and it should not have to move underneath them.
 */
export {
  MAX_PATH_BYTES,
  ROW_RECORD_LIMIT,
  SPILLOVER_THRESHOLD,
  worstCaseInlineRecordBytes,
} from "./limits";
export { ancestorsOf, FsError, normalizePath, parentOf } from "./paths";
export {
  compileGlob,
  expandBraces,
  glob,
  matchGlob,
  MAX_BRACE_EXPANSIONS,
  type GlobKind,
  type GlobMatcher,
  type GlobOptions,
  type GlobSource,
} from "./glob";
export {
  FileStore,
  subtreeBounds,
  toBytes,
  type FileStat,
  type FsBucket,
  type FsSql,
  type FsStorage,
  type RawFileRow,
  type StorageKind,
} from "./store";
export {
  FS_CHECK_LARGE_BYTES,
  FS_CHECK_LONG_NAME,
  FS_CHECK_ROOT,
  FS_CHECK_SMALL_BYTES,
  fsCheck,
  fsPayload,
  type FsCheckFile,
  type FsCheckResult,
  type InspectedContent,
  type InspectedRow,
} from "./check";
