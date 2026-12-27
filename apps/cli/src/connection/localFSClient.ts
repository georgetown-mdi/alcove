import fs from "node:fs/promises";
import path from "node:path";

import { pathInFolder } from "@alcove/cli-contract/config-paths";
import { DEFAULT_SERVER_CONNECT_TIMEOUT_MS } from "@alcove/connection-settings/connection";
import { normalizeFiledropPath } from "@alcove/core/connection/fileSyncConnection";
import {
  InternalConsistencyError,
  markStatesItsOwnNextStep,
  UsageError,
} from "@alcove/errors/errors";
import {
  SHARE_SIGN_IN_POSSIBLE_CAUSE,
  SHARE_SIGN_IN_STEP,
} from "@alcove/failure-causes/checkProblem";
import {
  failureCauseOf,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import {
  retryPromise,
  withTimeout,
  TimeoutError,
} from "@alcove/connection-settings/promise";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type {
  FileInfo,
  FileTransportClient,
  GetOptions,
  PutOptions,
  PutSource,
} from "@alcove/core/connection/fileSyncConnection";
import type { FolderMissingCode } from "@alcove/failure-causes/failureCause";
import { pathForSystem } from "@alcove/party-files/realPath";

import { NATIVE_SHARE_CHECK_DOC_URL } from "../docLinks";
import { isUnnamedNetworkFolderError } from "../networkFolder";
import { InputNotFoundError } from "../util/exit";
import { markFolderSource } from "./folderSources";
import type { FolderSources } from "./folderSources";
import { frameSizeExceededError } from "./frameSizeGuard";
import {
  MAX_DIRECTORY_ENTRIES,
  MAX_FILENAME_BYTES,
  directoryTooLargeError,
  filenameTooLongError,
} from "./listingGuard";

// O_NOFOLLOW makes an open refuse a final-component symlink (ELOOP on POSIX),
// so a symlink planted at a rendezvous entry in the partner-writable
// directory is never traversed by the read/write primitives below. It
// refuses only the symlinked entry, not a symlinked mount point -- an
// intermediate directory component is still followed, so a legitimate
// symlinked mount is unaffected. @types/node types it as a number but it is
// absent on Windows, where `?? 0` drops it from the mask, mirroring the
// writeFileOwnerOnly / writeFileAtomic hardening in fileUtils.ts.
const OPEN_FLAGS = {
  r: fs.constants.O_RDONLY,
  wNoTruncate: fs.constants.O_WRONLY | fs.constants.O_CREAT,
  a: fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND,
  wx: fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
} as const;

interface RawNamedDirent {
  readonly name: Buffer;
  isFile(): boolean;
}

// The directory's entries with their names as the raw on-disk bytes, so a
// name that is not valid UTF-8 is measured as stored rather than after each
// invalid byte decodes to a 3-byte U+FFFD. @types/node types opendir's
// encoding as a string encoding only; "buffer" is what Node accepts for this.
async function opendirRawNames(
  dir: string,
): Promise<AsyncIterable<RawNamedDirent>> {
  const handle = await fs.opendir(dir, {
    encoding: "buffer" as BufferEncoding,
  });
  return handle as unknown as AsyncIterable<RawNamedDirent>;
}

/**
 * The refusal for a shared folder that is not usable as one, holding core's
 * `folder-missing` cause. A path with nothing at it is an input that is not
 * there yet ({@link InputNotFoundError}, exit 66); a path naming something
 * other than a folder is a configuration error ({@link UsageError}, exit 64).
 */
function folderMissingError(dirPath: string, code: FolderMissingCode): Error {
  const cause = {
    kind: "folder-missing",
    path: redactPrivateKeyMaterial(dirPath),
    code,
  } as const;
  const message = failureCauseSentence(cause);
  return markFailureCause(
    code === "ENOENT"
      ? new InputNotFoundError(message)
      : new UsageError(message),
    cause,
  );
}

// Whether the nearest existing ancestor of `target` is something other than a
// folder. Windows reports a path beneath a file as ENOENT where POSIX reports
// ENOTDIR; this tells the two refusals apart on every platform.
async function liesBeneathNonFolder(target: string): Promise<boolean> {
  let current = path.dirname(pathForSystem(target));
  for (;;) {
    try {
      return !(await fs.stat(current)).isDirectory();
    } catch (err: unknown) {
      if ((err as { code?: unknown } | null)?.code !== "ENOENT") return false;
    }
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/**
 * Opens the folder at `dirPath` to list it, reads one entry, and closes it,
 * failing where this process may not read the folder. On Windows `fs.access`
 * does not read access lists, so only listing the folder shows a refusal.
 */
export async function assertFolderLists(dirPath: string): Promise<void> {
  const folder = await fs.opendir(dirPath, { bufferSize: 1 });
  try {
    await folder.read();
  } finally {
    await folder.close();
  }
}

/**
 * The run's folder check: fails with a `folder-missing` cause when nothing
 * usable as a folder is at `dirPath`, else with the generic access failure the
 * connect loop retries. `source` is what named the folder
 * ({@link FolderSources}), stated in the failure and recorded on it for the
 * remedy; without it the failure names the folder by its path alone.
 */
export async function checkFiledropDirectory(
  dirPath: string,
  source?: string,
): Promise<void> {
  const refused = (code: FolderMissingCode): Error => {
    const err = folderMissingError(dirPath, code);
    return source === undefined ? err : markFolderSource(err, source);
  };
  try {
    await fs.access(dirPath, fs.constants.R_OK | fs.constants.W_OK);
    if (!(await fs.stat(dirPath)).isDirectory()) throw refused("ENOTDIR");
    await assertFolderLists(dirPath);
  } catch (err: unknown) {
    if (failureCauseOf(err) !== undefined) throw err;
    const code = (err as { code?: unknown } | null)?.code;
    if (code === "ENOENT")
      throw refused(
        (await liesBeneathNonFolder(dirPath)) ? "ENOTDIR" : "ENOENT",
      );
    if (code === "ENOTDIR") throw refused(code);
    const step =
      code === "EACCES" || code === "EPERM"
        ? "Give the account running Alcove read and write access to it, " +
          "then run again."
        : code === "EROFS"
          ? "Mount the folder writable (in a container, drop :ro from its " +
            "mount), then run again."
          : isUnnamedNetworkFolderError(dirPath, err)
            ? `${SHARE_SIGN_IN_POSSIBLE_CAUSE} To check, run 'alcove doctor ` +
              "mount' on the folder as the account that will run the " +
              `exchange. ${SHARE_SIGN_IN_STEP} See ` +
              NATIVE_SHARE_CHECK_DOC_URL
            : "Mount the folder so this process can reach it (in a container, " +
              "mount it at that path), then run again.";
    throw markStatesItsOwnNextStep(
      new Error(
        `Cannot read or write the folder ${redactPrivateKeyMaterial(dirPath)}` +
          `${source === undefined ? "" : ` (from ${source})`}: ` +
          `${err instanceof Error ? err.message : String(err)}. ${step}`,
      ),
    );
  }
}

/**
 * Opens `filePath` with the numeric equivalent of the string `flag` plus
 * `O_NOFOLLOW`, so the open refuses to traverse a symlink at the final path
 * component rather than following it.
 *
 * For the read primitive ({@link LocalFSClient.get}) this is a safety
 * check: {@link LocalFSClient.list} already filters symlink entries out, so
 * `O_NOFOLLOW` here only catches a symlink swapped in after the listing
 * committed the name (a TOCTOU race). For the write primitives
 * ({@link LocalFSClient.put}, {@link LocalFSClient.createExclusive}) it is
 * the primary defense: their destinations are built from protocol state at
 * predictable names and never pass through `list()`.
 *
 * Every exchange file is a regular file, so the open is also non-blocking
 * (`O_NONBLOCK`, absent on Windows) and the handle is refused, and closed,
 * unless `fstat` reports a regular file. `O_NONBLOCK` has no effect on reads
 * and writes of a regular file.
 */
async function openNoFollow(filePath: string, flag: keyof typeof OPEN_FLAGS) {
  const handle = await fs.open(
    filePath,
    OPEN_FLAGS[flag] |
      (fs.constants.O_NOFOLLOW ?? 0) |
      (fs.constants.O_NONBLOCK ?? 0),
  );
  let isRegularFile: boolean;
  try {
    isRegularFile = (await handle.stat()).isFile();
  } catch (err: unknown) {
    await handle.close().catch(() => {});
    throw err;
  }
  if (!isRegularFile) {
    await handle.close().catch(() => {});
    const cause = {
      kind: "exchange-file-not-regular",
      path: redactPrivateKeyMaterial(filePath),
    } as const;
    throw markFailureCause(new UsageError(failureCauseSentence(cause)), cause);
  }
  return handle;
}

/**
 * Opens `filePath` for a whole-file write through {@link openNoFollow}, so
 * the write lands in an entry that is this name's alone. A regular file the
 * name shares with another link (`nlink > 1`) is not written: the handle is
 * closed, the name unlinked, and a fresh file created at it with `O_EXCL`,
 * leaving the other link's file unchanged. Otherwise the file is truncated
 * through the open handle, never by name.
 */
async function openReplacingSharedEntry(filePath: string) {
  const handle = await openNoFollow(filePath, "wNoTruncate");
  let sharesItsFile: boolean;
  try {
    sharesItsFile = (await handle.stat()).nlink > 1;
    if (!sharesItsFile) await handle.truncate(0);
  } catch (err: unknown) {
    await handle.close().catch(() => {});
    throw err;
  }
  if (!sharesItsFile) return handle;
  await handle.close();
  await fs.unlink(filePath);
  return openNoFollow(filePath, "wx");
}

/**
 * Most bytes one `read` or `writev` call is offered. Node reports a call's byte
 * count as a signed 32-bit integer, so a call moving 2 GiB or more reports a
 * wrapped count (a negative one on Linux) or fails outright; 1 GiB keeps every
 * call well under that.
 * @internal
 */
export const MAX_BYTES_PER_IO_CALL = 2 ** 30;

/**
 * The leading part of a chunk list, at most `limit` bytes long: whole chunks
 * while they fit, then a view (never a copy) of the one crossing the limit.
 */
function chunksWithin(
  chunks: readonly Uint8Array[],
  limit: number,
): Uint8Array[] {
  const within: Uint8Array[] = [];
  let room = limit;
  for (const chunk of chunks) {
    if (room === 0) break;
    if (chunk.byteLength <= room) {
      within.push(chunk);
      room -= chunk.byteLength;
    } else {
      within.push(chunk.subarray(0, room));
      room = 0;
    }
  }
  return within;
}

function totalBytes(chunks: readonly Uint8Array[]): number {
  return chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
}

/**
 * What is left of a `writev` chunk list after `bytesWritten` of its bytes have
 * landed: whole chunks the write consumed are dropped, and the one straddling
 * the boundary is advanced past its written prefix (a view, never a copy). Every
 * returned chunk is non-empty, so an empty result means exactly that the whole
 * list is written -- which is what lets the caller loop on the list's length.
 */
function chunksAfter(
  chunks: readonly Uint8Array[],
  bytesWritten: number,
): Uint8Array[] {
  const remaining: Uint8Array[] = [];
  let consumed = bytesWritten;
  for (const chunk of chunks) {
    if (consumed >= chunk.byteLength) {
      consumed -= chunk.byteLength;
      continue;
    }
    remaining.push(consumed > 0 ? chunk.subarray(consumed) : chunk);
    consumed = 0;
  }
  return remaining;
}

/** Pulls a stream source fully into one Buffer before any file is opened. */
async function drainStream(src: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of src) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * {@link FileTransportClient} backed by the local filesystem. Use this when
 * both parties share a network-mounted folder (e.g. an IT-provisioned share
 * synced to an SFTP server). No SSH connection is made; the operating
 * system's filesystem driver handles all I/O.
 *
 * `rename` relies on OS primitives that are atomic only within a single
 * filesystem, so the mounted share and the message temp files must reside
 * on the same volume -- always true when both paths are within the same
 * network mount.
 */
export class LocalFSClient implements FileTransportClient {
  private reconnectAttempts = 0;
  private readonly maxBytesPerIoCall: number;
  private readonly folderSources: FolderSources;

  /**
   * @param options.maxBytesPerIoCall Most bytes one read or write call is
   *   offered; defaults to {@link MAX_BYTES_PER_IO_CALL}, which it may only
   *   lower. A test lowers it to drive the per-call split with small files.
   * @param options.folderSources What named each folder `connect` opens, for
   *   its failures to state.
   */
  constructor(
    options: { maxBytesPerIoCall?: number; folderSources?: FolderSources } = {},
  ) {
    this.folderSources = options.folderSources ?? new Map();
    const limit = options.maxBytesPerIoCall ?? MAX_BYTES_PER_IO_CALL;
    if (
      !(Number.isSafeInteger(limit) && limit > 0) ||
      limit > MAX_BYTES_PER_IO_CALL
    )
      throw new InternalConsistencyError(
        `LocalFSClient: maxBytesPerIoCall must be an integer from 1 to ` +
          `${MAX_BYTES_PER_IO_CALL}, got ${String(limit)}`,
      );
    this.maxBytesPerIoCall = limit;
  }

  /**
   * Connection re-establishment attempts over this client's life: the number of
   * connect-retry re-attempts past the first, summed across every `connect()`
   * call. A plain operational counter, never a partner-controlled value.
   */
  get reconnectCount(): number {
    return this.reconnectAttempts;
  }

  /**
   * The whole of {@link reconnectCount} here: every attempt this client counts
   * is a `connect()` re-attempt, since it opens no session to lose.
   */
  get connectRetryCount(): number {
    return this.reconnectAttempts;
  }

  /**
   * The session and retry counters the SFTP adapter reports, each fixed at 0
   * here: the filedrop transport opens no connection or session, so there is
   * nothing to drop, retry, or release mid-exchange. These are required, not
   * decorative -- the end-of-run summary and the metrics event read one
   * union of both client types, so a metric absent here would not compile
   * there.
   */
  get transportRetryCount(): number {
    return 0;
  }

  /** See {@link transportRetryCount}. */
  get midExchangeReconnectCount(): number {
    return 0;
  }

  /** See {@link transportRetryCount}. */
  get forcedReleaseCount(): number {
    return 0;
  }

  /** See {@link transportRetryCount}. */
  get releasedBoundaryCount(): number {
    return 0;
  }

  /** See {@link transportRetryCount}. */
  get declinedReleaseCount(): number {
    return 0;
  }

  /** See {@link transportRetryCount}. */
  get declinedCycleRedialCount(): number {
    return 0;
  }

  /** See {@link transportRetryCount}. */
  get heldBoundaryCount(): number {
    return 0;
  }

  /** See {@link transportRetryCount}. */
  get heldBoundaryStretchCount(): number {
    return 0;
  }

  /**
   * Verifies read/write access to the directory specified by `options.path`.
   * Enforces `options.connectTimeoutMs` (default: 30s) per attempt. A path
   * with nothing at it, or naming something other than a folder, is refused
   * at once ({@link folderMissingError}). Any other fast failure (e.g. the
   * share's permissions still settling) is retried up to
   * `options.maxReconnectAttempts` times (default: 3) with a hard-coded
   * 1-second delay; a per-attempt TIMEOUT is terminal and is NOT retried (see
   * the shouldRetry predicate for why).
   */
  async connect(options: Record<string, unknown>): Promise<void> {
    const dirPath = options["path"];
    if (typeof dirPath !== "string")
      throw new InternalConsistencyError(
        "LocalFSClient.connect: options.path is required",
      );

    const connectTimeoutMs =
      (options["connectTimeoutMs"] as number | undefined) ??
      DEFAULT_SERVER_CONNECT_TIMEOUT_MS;
    if (connectTimeoutMs < 0)
      throw new InternalConsistencyError(
        "connectTimeoutMs must be non-negative",
      );
    const maxReconnects =
      (options["maxReconnectAttempts"] as number | undefined) ?? 3;
    if (maxReconnects < 0)
      throw new InternalConsistencyError(
        "maxReconnectAttempts must be non-negative",
      );

    // A call on a stalled NFS/CIFS hard mount blocks a libuv thread-pool
    // worker, not the event loop, so setTimeout fires normally and this race
    // enforces the per-attempt deadline rather than waiting out the OS-level
    // retry window (which can run several minutes); see the shouldRetry
    // predicate below for why a timed-out attempt is terminal. Incrementing
    // the reconnect count inside the retried callback ties it to the retry
    // loop's own re-issue decision, with no separate state.
    let attempted = false;
    await retryPromise(
      () => {
        if (attempted) this.reconnectAttempts += 1;
        attempted = true;
        return withTimeout(
          checkFiledropDirectory(
            dirPath,
            this.folderSources.get(normalizeFiledropPath(dirPath)),
          ),
          connectTimeoutMs,
          `timed out opening ${dirPath} after ${connectTimeoutMs} ms (the ` +
            `limit server_connect_timeout_ms sets)`,
        );
      },
      maxReconnects,
      1_000,
      // A TimeoutError means the mount did not answer within the budget; the
      // abandoned call keeps its thread-pool worker (none of them takes an
      // AbortSignal, and libuv cannot cancel already-dispatched work), so a
      // retry would only strand another worker toward exhausting the
      // default 4-thread pool. A timeout is therefore terminal, as is a
      // missing folder, which a scheduled retry of the run handles; every
      // other (fast) error is the transient the retry budget exists for
      // (EACCES while a share is still settling). The name check alongside
      // `instanceof` is a fallback for `@alcove/core` loaded as two module
      // copies, where `instanceof` alone would silently fail.
      (err) =>
        failureCauseOf(err) === undefined &&
        !(
          err instanceof TimeoutError ||
          (err instanceof Error && err.name === "TimeoutError")
        ),
    );
  }

  /** No-op: there is no remote connection to tear down. */
  async end(): Promise<void> {}

  /**
   * Enforces the directory-listing bounds (see {@link ./listingGuard}) at
   * the transport read layer. Enumeration streams entries through
   * `fs.opendir` rather than `fs.readdir`: `readdir` would materialize the
   * whole directory -- and this method's per-file stat fan-out -- to scale
   * with an attacker-controlled entry count before any check could run.
   * `opendir` yields entries in bounded batches, so the count check below
   * stops the walk at {@link MAX_DIRECTORY_ENTRIES} regardless of the
   * directory's actual size. The count covers every entry of any type; the
   * returned set is files only.
   */
  async list(dir: string): Promise<FileInfo[]> {
    const fileNames: Buffer[] = [];
    let scanned = 0;
    // The for-await loop closes the directory handle automatically on normal
    // completion, on break, and on throw (the async iterator's return() runs),
    // so an over-bound directory does not leak the handle.
    for await (const entry of await opendirRawNames(dir)) {
      if (++scanned > MAX_DIRECTORY_ENTRIES)
        throw directoryTooLargeError(dir, MAX_DIRECTORY_ENTRIES);
      if (entry.name.length > MAX_FILENAME_BYTES)
        throw filenameTooLongError(
          dir,
          entry.name.toString("utf8"),
          MAX_FILENAME_BYTES,
          entry.name.length,
        );
      if (entry.isFile()) fileNames.push(entry.name);
    }
    const dirPrefix = Buffer.from(pathInFolder(dir, path.sep));
    // opendir provides the file type but not mtimeMs; a stat per file is
    // unavoidable. lstat (not stat) keeps this metadata read from following a
    // symlink swapped in after the isFile() walk committed the name -- it would
    // report the link target's size, which the poll loop's size check consumes.
    // Promise.all keeps the calls parallel. ENOENT means a file was deleted
    // between the walk and stat (e.g. by the peer's cleanup); omit it rather
    // than failing the whole listing.
    const results = await Promise.all(
      fileNames.map(async (rawName) => {
        try {
          const stat = await fs.lstat(Buffer.concat([dirPrefix, rawName]));
          return {
            name: rawName.toString("utf8"),
            modifyTime: Math.floor(stat.mtimeMs),
            size: stat.size,
          } as FileInfo;
        } catch (err: unknown) {
          if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
          throw err;
        }
      }),
    );
    return results.filter((e): e is FileInfo => e !== null);
  }

  /**
   * `options.encoding` is not applied; always returns a raw Buffer. Callers
   * that need a decoded string should use `.toString(encoding)` on the
   * result.
   *
   * The read is bounded to `options.maxBytes`: the handle is `fstat`ed and a
   * file larger than the cap is refused (see {@link frameSizeExceededError})
   * before any content buffer is allocated. The stat and read share one
   * handle, so a writer that appends after the stat cannot drive an
   * allocation past the cap -- a TOCTOU race a plain `stat` + `readFile`
   * would lose.
   *
   * The open goes through {@link openNoFollow}, so a symlink at `filePath` is
   * refused rather than followed.
   */
  async get(
    filePath: string,
    options: GetOptions,
  ): Promise<Buffer<ArrayBufferLike>> {
    const { maxBytes } = options;
    if (!(Number.isFinite(maxBytes) && maxBytes > 0))
      throw new InternalConsistencyError(
        `LocalFSClient.get: maxBytes must be a positive finite number, got ${String(maxBytes)}`,
      );
    const handle = await openNoFollow(filePath, "r");
    try {
      const { size } = await handle.stat();
      if (size > maxBytes)
        throw frameSizeExceededError(filePath, maxBytes, size);
      const buffer = Buffer.allocUnsafe(size) as Buffer<ArrayBufferLike>;
      let offset = 0;
      // Read exactly the fstat'd size from this handle. A single read() can
      // return short, so loop until satisfied; bytesRead === 0 means the file
      // was truncated under us (EOF before `size`), in which case the shorter
      // prefix is returned rather than a buffer with an uninitialized tail.
      while (offset < size) {
        const { bytesRead } = await handle.read(
          buffer,
          offset,
          Math.min(size - offset, this.maxBytesPerIoCall),
          offset,
        );
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      return offset === size
        ? buffer
        : (buffer.subarray(0, offset) as Buffer<ArrayBufferLike>);
    } finally {
      // Swallow a close() failure. This handle is read-only, so a failed close
      // has no data-integrity meaning; letting it reject here would replace
      // the in-flight result -- masking a FrameSizeExceededError (whose
      // UsageError type the poll loop relies on to stop re-reading the oversized
      // file) or turning a successful read into a spurious transport error.
      await handle.close().catch(() => {});
    }
  }

  /**
   * Writes `src` to `dest` in calls of at most `maxBytesPerIoCall` bytes each.
   * `options.encoding` is not applied: every source is raw bytes.
   */
  async put(src: PutSource, dest: string, options?: PutOptions): Promise<void> {
    const flag = options?.flags ?? "w";
    // Drain a plain stream source to a Buffer BEFORE opening dest. A "w" open
    // below empties dest, so opening first and then pulling from the
    // stream would truncate dest up front and, if the source threw partway,
    // leave it truncated rather than untouched. A Buffer or [header, payload]
    // chunk list is already fully in memory, so it is written as-is.
    const payload: Buffer | Uint8Array[] =
      Buffer.isBuffer(src) || Array.isArray(src) ? src : await drainStream(src);
    // Write through an O_NOFOLLOW handle so a symlink planted at `dest` is
    // refused rather than redirecting the write to the link's target. Opening
    // the handle here (rather than deferring the flag to fs.writeFile) is what
    // lets the numeric O_NOFOLLOW mask apply on every write branch.
    const handle =
      flag === "a"
        ? await openNoFollow(dest, "a")
        : await openReplacingSharedEntry(dest);
    try {
      // A [header, payload] chunk list is written back-to-back with writev,
      // so the header is prepended without copying the payload; the on-disk
      // bytes equal the parts' concatenation. A Buffer is a one-chunk list,
      // and an empty one no list, so it writes an empty file.
      //
      // A SHORT write is not a failure and does not reject: the kernel may
      // take fewer bytes than offered, and what it did not take would
      // otherwise land as a truncated frame -- so re-offer what remains
      // until nothing is, the way get() loops its reads. No position is
      // passed on any pass, so each write continues at the handle's own
      // position and an `a` (append) flag keeps its meaning.
      let remaining: Uint8Array[] = Buffer.isBuffer(payload)
        ? payload.byteLength > 0
          ? [payload]
          : []
        : payload;
      while (remaining.length > 0) {
        const offered = chunksWithin(remaining, this.maxBytesPerIoCall);
        const offeredBytes = totalBytes(offered);
        const { bytesWritten } = await handle.writev(offered);
        if (bytesWritten === 0)
          throw new Error(
            `LocalFSClient.put: the write of ${dest} stopped making ` +
              "progress with bytes still unwritten",
          );
        if (!(bytesWritten > 0 && bytesWritten <= offeredBytes))
          throw new Error(
            `LocalFSClient.put: the write of ${dest} reported ` +
              `${bytesWritten} bytes written of the ${offeredBytes} offered`,
          );
        remaining = chunksAfter(remaining, bytesWritten);
      }
    } catch (err) {
      // Preserve the write failure: close best-effort so a close error on the
      // already-failed path cannot replace (mask) why the write failed, the same
      // reason get() swallows its own close error.
      await handle.close().catch(() => {});
      throw err;
    }
    // Write succeeded: await close and report its error rather than swallow it
    // -- on a write handle a failed close can signal the bytes did not durably
    // land (e.g. a deferred ENOSPC), the same as createExclusive's direct close.
    await handle.close();
  }

  async delete(filePath: string): Promise<void> {
    await fs.unlink(filePath);
  }

  async safeDelete(filePath: string): Promise<void> {
    await fs.unlink(filePath).catch(() => {});
  }

  async rename(fromPath: string, toPath: string): Promise<void> {
    await fs.rename(fromPath, toPath);
  }

  async createExclusive(filePath: string): Promise<void> {
    // O_EXCL already refuses any pre-existing entry (a planted symlink included);
    // O_NOFOLLOW via openNoFollow is defense in depth on the same open.
    const handle = await openNoFollow(filePath, "wx");
    await handle.close();
  }

  async exists(filePath: string): Promise<boolean> {
    return fs
      .access(filePath)
      .then(() => true)
      .catch(() => false);
  }
}
