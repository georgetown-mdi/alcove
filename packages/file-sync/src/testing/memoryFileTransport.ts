// The in-memory file transport the file-sync suites drive.

import { FrameSizeExceededError } from "@alcove/errors/errors";
import type { FileInfo, FileTransportClient } from "../fileSyncConnection.ts";

// Reduce a put() src to the on-disk bytes a real transport writes: a chunk-list
// is joined, a lone Buffer and a drained stream pass through. A string src is a
// local file PATH to a real transport (never an in-memory body), so it throws
// here as the real adapters do rather than silently dropping the body.
async function putSrcBytes(
  src: string | Buffer | Uint8Array[] | NodeJS.ReadableStream,
): Promise<Buffer> {
  if (typeof src === "string")
    throw new Error("put expects a Buffer or chunk-list body, not a string");
  if (Buffer.isBuffer(src)) return src;
  if (Array.isArray(src)) return Buffer.concat(src);
  const chunks: Buffer[] = [];
  for await (const chunk of src)
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/**
 * A mock-transport operation's behavior: "real" runs against the in-memory
 * store, "throw" always rejects (a transport that lacks the operation), "noop"
 * resolves without touching the store.
 */
export type MockBehavior = "real" | "throw" | "noop";

/**
 * Given the listing a poll would see and the (0-based) list() call index,
 * returns the listing the caller observes on that poll.
 */
export type ListScript = (listing: FileInfo[], call: number) => FileInfo[];

/** How {@link makeMockClient}'s transport departs from a working directory. */
export interface MockClientOptions {
  /**
   * Share one store across two clients (the two-party single-directory
   * model); omitted, each client gets a fresh Map.
   */
  files?: Map<string, Buffer>;
  /** Default "real". "throw" models a no-delete transport. */
  deleteBehavior?: MockBehavior;
  /** Default: "real" with a working delete, else "noop". */
  safeDeleteBehavior?: MockBehavior;
  /**
   * Default "real" (an atomic create refusing an existing path with EEXIST).
   * "throw" models a lockless transport without atomic exclusive-create;
   * "eexist" refuses every create as if the path existed.
   */
  createExclusiveBehavior?: MockBehavior | "eexist";
  /** Spy fired before delete's behavior runs. */
  onDelete?: (path: string) => void;
  /** Spy fired at the start of get(). */
  onGet?: (path: string) => void;
  /** A get() rejection for `path`, or undefined to read the store. */
  getError?: (path: string) => Error | undefined;
  /** Every list() rejects with this. */
  listError?: Error;
  /** Every rename() rejects with this. */
  renameError?: Error;
  /** exists() answers this whatever the store holds. */
  existsReturns?: boolean;
  /** Names no list() reports. */
  hideFromList?: ReadonlyArray<string>;
  /**
   * Names hidden from the FIRST list() (the entry scan) only: a protocol file
   * a peer publishes after this party's entry check has run.
   */
  hideAtEntry?: ReadonlyArray<string>;
  /** Rewrites each listing after the hides above. */
  listScript?: ListScript;
  /**
   * Modification times by full path. Each write records its time here, and a
   * file the test placed in the store directly takes the time of the first
   * listing that shows it.
   */
  modifyTimes?: Map<string, number>;
  /** put() and rename() wait this long before acting. */
  writeDelayMs?: number;
  /** delete() and safeDelete() wait this long before acting. */
  deleteDelayMs?: number;
  /** put() never settles. */
  hangWrite?: boolean;
  /**
   * After end(), a put() or rename() rejects, as on a real transport whose
   * channel end() destroyed.
   */
  rejectWritesAfterEnd?: boolean;
  /**
   * Receives an op log: `end`, `get:<name>`, `put-start:<name>`,
   * `put-done:<name>`, `rename:<name>`, and `beginTeardown`.
   */
  ops?: string[];
  /** Gives the transport a beginTeardown() that logs to `ops`. */
  withBeginTeardown?: boolean;
}

/**
 * A FileTransportClient over an in-memory directory. A missing file's get()
 * rejects with code ENOENT, as the real adapters do.
 */
export function makeMockClient(opts: MockClientOptions = {}): {
  client: FileTransportClient;
  files: Map<string, Buffer>;
} {
  const files = opts.files ?? new Map<string, Buffer>();
  const modifyTimes = opts.modifyTimes ?? new Map<string, number>();
  const deleteBehavior = opts.deleteBehavior ?? "real";
  const safeDeleteBehavior =
    opts.safeDeleteBehavior ?? (deleteBehavior === "real" ? "real" : "noop");
  const createExclusiveBehavior = opts.createExclusiveBehavior ?? "real";
  const writeDelayMs = opts.writeDelayMs ?? 0;
  const deleteDelayMs = opts.deleteDelayMs ?? 0;
  const log = (op: string) => opts.ops?.push(op);
  const baseName = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
  const delay = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));
  let ended = false;
  let listCall = 0;

  const deleteFor =
    (behavior: MockBehavior) =>
    async (path: string): Promise<void> => {
      if (deleteDelayMs > 0) await delay(deleteDelayMs);
      if (behavior === "throw")
        throw new Error("delete not supported on this transport");
      if (behavior === "real") files.delete(path);
    };
  const refuseAfterEnd = (path: string, op: string) => {
    if (opts.rejectWritesAfterEnd && ended)
      throw new Error(`${path}: transport ended mid-${op}`);
  };

  const client: FileTransportClient = {
    connect: async () => {},
    end: async () => {
      log("end");
      ended = true;
    },
    list: async (dir: string): Promise<FileInfo[]> => {
      if (opts.listError) throw opts.listError;
      const prefix = dir.endsWith("/") ? dir : `${dir}/`;
      let entries = [...files.entries()]
        .filter(
          ([p]) =>
            p.startsWith(prefix) && !p.slice(prefix.length).includes("/"),
        )
        .map(([p, buf]) => {
          if (!modifyTimes.has(p)) modifyTimes.set(p, Date.now());
          return {
            name: p.slice(prefix.length),
            modifyTime: modifyTimes.get(p)!,
            size: buf.length,
          };
        });
      const hidden = [
        ...(opts.hideFromList ?? []),
        ...(listCall === 0 ? (opts.hideAtEntry ?? []) : []),
      ];
      entries = entries.filter((e) => !hidden.includes(e.name));
      if (opts.listScript) entries = opts.listScript(entries, listCall);
      listCall += 1;
      return entries;
    },
    get: async (path: string) => {
      opts.onGet?.(path);
      log(`get:${baseName(path)}`);
      const err = opts.getError?.(path);
      if (err) throw err;
      const data = files.get(path);
      if (!data)
        throw Object.assign(new Error(`${path}: not found`), {
          code: "ENOENT",
        });
      return data as Buffer<ArrayBufferLike>;
    },
    put: async (src, dest) => {
      log(`put-start:${baseName(dest)}`);
      if (opts.hangWrite) return new Promise<void>(() => {});
      if (writeDelayMs > 0) await delay(writeDelayMs);
      refuseAfterEnd(dest, "write");
      files.set(dest, await putSrcBytes(src));
      modifyTimes.set(dest, Date.now());
      log(`put-done:${baseName(dest)}`);
    },
    delete: async (path: string) => {
      opts.onDelete?.(path);
      return deleteFor(deleteBehavior)(path);
    },
    safeDelete: deleteFor(safeDeleteBehavior),
    rename: async (from: string, to: string) => {
      if (opts.renameError) throw opts.renameError;
      if (writeDelayMs > 0) await delay(writeDelayMs);
      refuseAfterEnd(to, "rename");
      const data = files.get(from);
      if (data === undefined) throw new Error(`${from}: no such file`);
      files.delete(from);
      files.set(to, data);
      modifyTimes.set(to, modifyTimes.get(from) ?? Date.now());
      log(`rename:${baseName(to)}`);
    },
    createExclusive: async (path: string) => {
      if (createExclusiveBehavior === "throw")
        throw new Error("createExclusive not supported on this transport");
      if (createExclusiveBehavior === "noop") return;
      if (createExclusiveBehavior === "eexist" || files.has(path))
        throw Object.assign(new Error(`${path}: file already exists`), {
          code: "EEXIST",
        });
      files.set(path, Buffer.alloc(0));
    },
    exists: async (path: string) => opts.existsReturns ?? files.has(path),
    ...(opts.withBeginTeardown
      ? { beginTeardown: () => void log("beginTeardown") }
      : {}),
  };

  return { client, files };
}

/** One read through {@link capReadsAtMaxBytes}. */
export interface CappedRead {
  name: string;
  maxBytes: number;
}

/**
 * Wraps `client.get` so it honors `maxBytes` the way both production adapters
 * do: a body over the cap is refused with a FrameSizeExceededError, never
 * returned. Returns the record of each read's file name and cap.
 */
export function capReadsAtMaxBytes(client: FileTransportClient): CappedRead[] {
  const reads: CappedRead[] = [];
  const uncapped = client.get.bind(client);
  client.get = async (path, options) => {
    const body = await uncapped(path, options);
    const name = path.slice(path.lastIndexOf("/") + 1);
    reads.push({ name, maxBytes: options.maxBytes });
    if (body.length > options.maxBytes)
      throw new FrameSizeExceededError(
        `an inbound file exceeds the maximum frame size of ` +
          `${options.maxBytes} bytes; refusing to read it into memory`,
      );
    return body;
  };
  return reads;
}
