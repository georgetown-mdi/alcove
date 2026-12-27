import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import os from "node:os";
import { execFileSync, spawn } from "node:child_process";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  DirectoryListingBoundsError,
  FrameSizeExceededError,
  InternalConsistencyError,
  UsageError,
} from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { TimeoutError } from "@alcove/connection-settings/promise";

import {
  checkFiledropDirectory,
  LocalFSClient,
  MAX_BYTES_PER_IO_CALL,
} from "../../../src/connection/localFSClient";
import {
  folderSourcesFromConfiguration,
  folderSourcesFromUrl,
  type FolderSources,
} from "../../../src/connection/folderSources";
import { errorStatesItsOwnNextStep } from "../../../src/eventStream";
import { exitCodeForError, InputNotFoundError } from "../../../src/util/exit";
import { failureRemedy } from "../../../src/failureRemedy";
import {
  MAX_DIRECTORY_ENTRIES,
  MAX_FILENAME_BYTES,
} from "../../../src/connection/listingGuard";
import { setPlatform } from "../../stubPlatform";

// A lazily-generated stand-in for fs.opendir's Dir, read with raw (Buffer)
// entry names as list() reads it: yields `total` synthetic entries one at a time and records how many were actually pulled. Generating
// entries on demand (rather than building an array) lets a test drive list()
// with a directory far larger than the cap while proving the walk stops at the
// bound -- without the test itself allocating the very array the bound exists to
// prevent.
function countingDir(
  total: number,
  makeEntry: (i: number) => { name: Buffer; isFile: () => boolean },
) {
  let yielded = 0;
  return {
    get yielded() {
      return yielded;
    },
    [Symbol.asyncIterator]() {
      return {
        next() {
          if (yielded >= total)
            return Promise.resolve({ value: undefined, done: true as const });
          const value = makeEntry(yielded);
          yielded += 1;
          return Promise.resolve({ value, done: false as const });
        },
        // for-await calls return() when the body throws or breaks early.
        return() {
          return Promise.resolve({ value: undefined, done: true as const });
        },
      };
    },
  };
}

let dir: string;
let client: LocalFSClient;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "alcove-localfs-test-"));
  client = new LocalFSClient();
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

// --- connect / end -----------------------------------------------------------

test("connect rejects when no path is supplied", async () => {
  await expect(client.connect({})).rejects.toThrow("options.path is required");
});

test("connect resolves for an accessible directory", async () => {
  await expect(client.connect({ path: dir })).resolves.toBeUndefined();
});

test("a second connect on the same client, to another directory, leaves both usable", async () => {
  const inbound = path.join(dir, "inbound");
  const outbound = path.join(dir, "outbound");
  await fs.mkdir(inbound);
  await fs.mkdir(outbound);

  await client.connect({ path: inbound });
  await expect(client.connect({ path: outbound })).resolves.toBeUndefined();

  await client.put(Buffer.from("in"), path.join(inbound, "a.json"));
  await client.put(Buffer.from("out"), path.join(outbound, "b.json"));
  expect((await client.list(inbound)).map((entry) => entry.name)).toEqual([
    "a.json",
  ]);
  expect((await client.list(outbound)).map((entry) => entry.name)).toEqual([
    "b.json",
  ]);
});

test("connect refuses a directory that does not exist at once, as an input not found", async () => {
  const missing = path.join(dir, "nonexistent");
  const err: unknown = await client
    .connect({ path: missing, maxReconnectAttempts: 3 })
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(InputNotFoundError);
  expect((err as Error).message).toBe(
    `The folder ${missing} does not exist (ENOENT).`,
  );
  expect(failureCauseOf(err)).toEqual({
    kind: "folder-missing",
    path: missing,
    code: "ENOENT",
  });
  expect(exitCodeForError(err)).toBe(66);
  expect(failureRemedy(err)).toBe(
    "Create or mount the folder, or correct its path, then run again.",
  );
  // Refused on the first attempt: no retry delay was spent.
  expect(client.connectRetryCount).toBe(0);
});

test("connect refuses a path that names a file, as a configuration error", async () => {
  const file = path.join(dir, "a-file");
  await fs.writeFile(file, "");
  const err: unknown = await client
    .connect({ path: file, maxReconnectAttempts: 3 })
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(UsageError);
  expect((err as Error).message).toBe(
    `The path ${file} does not name a folder (ENOTDIR).`,
  );
  expect(exitCodeForError(err)).toBe(64);
  expect(failureRemedy(err)).toBe(
    "Correct the path so it names a folder, then run again.",
  );
  expect(client.connectRetryCount).toBe(0);
});

describe("a folder's failure names what named the folder", () => {
  const remedyFor = async (
    sources: FolderSources,
    folder: string,
  ): Promise<string | undefined> =>
    failureRemedy(
      await new LocalFSClient({ folderSources: sources })
        .connect({ path: folder, maxReconnectAttempts: 0 })
        .catch((e: unknown) => e),
    );

  test("connection.path", async () => {
    const missing = path.join(dir, "missing");
    expect(
      await remedyFor(
        folderSourcesFromConfiguration({ path: missing }, undefined),
        missing,
      ),
    ).toBe(
      "Create or mount the folder, or correct connection.path, then run again.",
    );
  });

  test("each leg of a split pair", async () => {
    const inbound = path.join(dir, "in");
    const outbound = path.join(dir, "out");
    const sources = folderSourcesFromConfiguration(
      { inboundPath: inbound, outboundPath: outbound },
      undefined,
    );
    expect(await remedyFor(sources, inbound)).toBe(
      "Create or mount the folder, or correct connection.inbound_path, then " +
        "run again.",
    );
    await fs.writeFile(outbound, "");
    expect(await remedyFor(sources, outbound)).toBe(
      "Correct connection.outbound_path so it names a folder, then run again.",
    );
  });

  test("--outbound-path over a configured connection.path", async () => {
    const inbound = path.join(dir, "in");
    const outbound = path.join(dir, "out");
    const sources = folderSourcesFromConfiguration({ path: inbound }, outbound);
    expect(await remedyFor(sources, inbound)).toBe(
      "Create or mount the folder, or correct connection.path, then run again.",
    );
    expect(await remedyFor(sources, outbound)).toBe(
      "Create or mount the folder, or correct --outbound-path, then run again.",
    );
  });

  test("a file:// URL, with --outbound-path beside it", async () => {
    const missing = path.join(dir, "missing");
    expect(
      await remedyFor(
        folderSourcesFromUrl({ path: missing }, undefined),
        missing,
      ),
    ).toBe(
      "Create or mount the folder, or correct the file:// URL, then run again.",
    );
    const outbound = path.join(dir, "out");
    const split = folderSourcesFromUrl(
      { inboundPath: missing, outboundPath: outbound },
      outbound,
    );
    expect(await remedyFor(split, missing)).toBe(
      "Create or mount the folder, or correct the file:// URL, then run again.",
    );
    expect(await remedyFor(split, outbound)).toBe(
      "Create or mount the folder, or correct --outbound-path, then run again.",
    );
  });
});

test("connect refuses a path beneath a file as ENOTDIR", async () => {
  const file = path.join(dir, "a-file");
  await fs.writeFile(file, "");
  const err: unknown = await client
    .connect({ path: path.join(file, "below") })
    .catch((e: unknown) => e);
  expect(failureCauseOf(err)).toMatchObject({ code: "ENOTDIR" });
  expect(exitCodeForError(err)).toBe(64);
});

test("connect counts a transient reconnect and reports the count", async () => {
  // A clean connect never re-dials, so its reconnect counter starts at zero.
  expect(client.reconnectCount).toBe(0);
  expect(client.transportRetryCount).toBe(0);

  // Fail the first access check with a fast transient error so the connect-retry
  // loop re-dials once, then succeeds. The reconnect counter -- what the metrics
  // summary reports for the run -- must land at 1.
  const realAccess = fs.access.bind(fs);
  let calls = 0;
  const spy = vi.spyOn(fs, "access").mockImplementation(((
    target: string,
    mode?: number,
  ) => {
    calls += 1;
    if (calls === 1)
      return Promise.reject(
        Object.assign(new Error("EAGAIN: resource temporarily unavailable"), {
          code: "EAGAIN",
        }),
      );
    return realAccess(target, mode);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }) as any);
  try {
    await client.connect({ path: dir });
    expect(calls).toBe(2);
    expect(client.reconnectCount).toBe(1);
    expect(client.transportRetryCount).toBe(0);
  } finally {
    spy.mockRestore();
  }
});

test("end is a no-op and resolves", async () => {
  await expect(client.end()).resolves.toBeUndefined();
});

test("the release counters stay at zero across a connect and a write", async () => {
  // This transport opens no connection, so it has none to release at a poll
  // boundary -- the getters exist only so both file-transport clients expose the
  // same metrics surface. A non-zero value here would print a release summary at
  // the end of a filedrop run describing a connection that never existed.
  await client.connect({ path: dir });
  await client.put(Buffer.from("payload"), path.join(dir, "counted.bin"));
  await client.end();
  expect(client.forcedReleaseCount).toBe(0);
  expect(client.declinedReleaseCount).toBe(0);
  expect(client.heldBoundaryCount).toBe(0);
  expect(client.heldBoundaryStretchCount).toBe(0);
});

// --- list --------------------------------------------------------------------

test("list returns an empty array for an empty directory", async () => {
  const entries = await client.list(dir);
  expect(entries).toEqual([]);
});

test("list returns file names and modifyTime", async () => {
  await fs.writeFile(path.join(dir, "a.txt"), "hello");
  const entries = await client.list(dir);
  expect(entries).toHaveLength(1);
  expect(entries[0].name).toBe("a.txt");
  expect(typeof entries[0].modifyTime).toBe("number");
  expect(entries[0].modifyTime).toBeGreaterThan(0);
});

test("list returns multiple entries", async () => {
  await fs.writeFile(path.join(dir, "x.json"), "{}");
  await fs.writeFile(path.join(dir, "y.json"), "{}");
  const entries = await client.list(dir);
  const names = entries.map((e) => e.name).sort();
  expect(names).toEqual(["x.json", "y.json"]);
});

test("list omits subdirectories", async () => {
  await fs.writeFile(path.join(dir, "file.txt"), "x");
  await fs.mkdir(path.join(dir, "subdir"));
  const entries = await client.list(dir);
  expect(entries.map((e) => e.name)).toEqual(["file.txt"]);
});

test("list omits a file that disappears between readdir and stat", async () => {
  await fs.writeFile(path.join(dir, "keep.txt"), "a");
  await fs.writeFile(path.join(dir, "gone.txt"), "b");
  // Intercept fs.lstat (list stats entries with lstat) to simulate ENOENT for
  // "gone.txt", replicating the readdir/stat race window without requiring a
  // real concurrent deletion.
  const realStat = fs.lstat.bind(fs);
  const spy = vi.spyOn(fs, "lstat").mockImplementation(((
    filePath: string | Buffer,
  ) => {
    if (filePath.toString().endsWith("gone.txt"))
      return Promise.reject(
        Object.assign(new Error("ENOENT: no such file or directory"), {
          code: "ENOENT",
        }),
      );
    return realStat(filePath);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }) as any);
  try {
    const entries = await client.list(dir);
    expect(entries.map((e) => e.name)).toEqual(["keep.txt"]);
  } finally {
    spy.mockRestore();
  }
});

test("list refuses a directory with more entries than the cap, stopping early", async () => {
  // The directory is capable of yielding far more than the cap, but list() must
  // refuse it without enumerating past the bound -- otherwise an attacker who
  // floods the rendezvous directory drives an allocation proportional to the
  // entry count. Proven by asserting the walk pulled exactly cap+1 entries (the
  // one that tripped the bound) and stopped, not all 5000 extra.
  const big = countingDir(MAX_DIRECTORY_ENTRIES + 5_000, (i) => ({
    name: Buffer.from(`f${i}.json`),
    isFile: () => true,
  }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const spy = vi.spyOn(fs, "opendir").mockResolvedValue(big as any);
  try {
    await expect(client.list(dir)).rejects.toBeInstanceOf(
      DirectoryListingBoundsError,
    );
    expect(big.yielded).toBe(MAX_DIRECTORY_ENTRIES + 1);
  } finally {
    spy.mockRestore();
  }
});

test("list rejects an entry whose filename exceeds the maximum length", async () => {
  // A name longer than NAME_MAX cannot exist on a real filesystem, so this is
  // driven through a mocked directory: it is the SFTP-server case (a hostile
  // server can synthesize an over-length name in a READDIR response) exercised
  // against the shared bound.
  const longName = `${"x".repeat(MAX_FILENAME_BYTES + 1)}.json`;
  const hostile = countingDir(1, () => ({
    name: Buffer.from(longName),
    isFile: () => true,
  }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const spy = vi.spyOn(fs, "opendir").mockResolvedValue(hostile as any);
  try {
    await expect(client.list(dir)).rejects.toBeInstanceOf(
      DirectoryListingBoundsError,
    );
  } finally {
    spy.mockRestore();
  }
});

test("list measures the filename bound in UTF-8 bytes, not string length", async () => {
  // 128 two-byte characters: 128 code units, 256 bytes -- one past the cap.
  const overByBytes = countingDir(1, () => ({
    name: Buffer.from("\u00e9".repeat(128)),
    isFile: () => true,
  }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const spy = vi.spyOn(fs, "opendir").mockResolvedValue(overByBytes as any);
  try {
    await expect(client.list(dir)).rejects.toBeInstanceOf(
      DirectoryListingBoundsError,
    );
  } finally {
    spy.mockRestore();
  }
});

// A name whose bytes are not valid UTF-8 decodes each invalid byte to U+FFFD,
// three bytes when re-encoded, so it is measured from the raw bytes on disk.
const INVALID_UTF8_BYTE = 0xe9;

test.runIf(process.platform === "linux")(
  "list accepts a name of raw non-UTF-8 bytes under the byte limit",
  async () => {
    // 200 raw bytes on disk; decoded and re-encoded they would measure 600.
    const rawName = Buffer.alloc(200, INVALID_UTF8_BYTE);
    await fs.writeFile(
      Buffer.concat([Buffer.from(path.join(dir, path.sep)), rawName]),
      "x",
    );
    const entries = await client.list(dir);
    expect(entries.map((e) => ({ name: e.name, size: e.size }))).toEqual([
      { name: rawName.toString("utf8"), size: 1 },
    ]);
  },
);

test("list refuses a raw non-UTF-8 name over the byte limit with its on-disk length", async () => {
  // No filesystem here stores a name past NAME_MAX, so the directory is mocked.
  const overByOne = countingDir(1, () => ({
    name: Buffer.alloc(MAX_FILENAME_BYTES + 1, INVALID_UTF8_BYTE),
    isFile: () => true,
  }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const spy = vi.spyOn(fs, "opendir").mockResolvedValue(overByOne as any);
  try {
    await expect(client.list(dir)).rejects.toThrow(
      `filename is ${MAX_FILENAME_BYTES + 1} bytes, exceeding the maximum of ` +
        `${MAX_FILENAME_BYTES}`,
    );
  } finally {
    spy.mockRestore();
  }
});

test("list accepts a directory at exactly the entry cap", async () => {
  // Off-by-one guard: cap entries must list, only cap+1 trips. stat is mocked so
  // the synthetic names need not exist on disk.
  const atCap = countingDir(MAX_DIRECTORY_ENTRIES, (i) => ({
    name: Buffer.from(`f${i}.json`),
    isFile: () => true,
  }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const openSpy = vi.spyOn(fs, "opendir").mockResolvedValue(atCap as any);
  const statSpy = vi
    .spyOn(fs, "lstat")
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .mockResolvedValue({ mtimeMs: 1, size: 0 } as any);
  try {
    const result = await client.list(dir);
    expect(result).toHaveLength(MAX_DIRECTORY_ENTRIES);
  } finally {
    openSpy.mockRestore();
    statSpy.mockRestore();
  }
});

// --- get ---------------------------------------------------------------------

test("get reads an existing file as a Buffer", async () => {
  const filePath = path.join(dir, "test.txt");
  await fs.writeFile(filePath, "contents");
  const buf = await client.get(filePath, { maxBytes: 1024 });
  expect(buf.toString()).toBe("contents");
});

// A single-pass party moves a message's buffer to the PSI worker
// (docs/spec/FILE_SYNC_MEMORY.md, The hand-off over file-sync), so the buffer must
// hold that file alone.
test("get reads a file past Node's Buffer pool into a buffer of its own", async () => {
  const filePath = path.join(dir, "message.bin");
  const bytes = 1 << 20;
  await fs.writeFile(filePath, Buffer.alloc(bytes, 7));
  const buf = await client.get(filePath, { maxBytes: bytes });
  expect(buf.byteOffset).toBe(0);
  expect(buf.buffer.byteLength).toBe(bytes);
});

test("get rejects when file does not exist", async () => {
  await expect(
    client.get(path.join(dir, "missing.txt"), { maxBytes: 1024 }),
  ).rejects.toThrow();
});

test("get refuses a file larger than maxBytes without allocating it", async () => {
  const filePath = path.join(dir, "oversize.bin");
  await fs.writeFile(filePath, Buffer.alloc(64));
  // Spy on the FileHandle read so we can prove the over-cap file is refused
  // after the fstat but before any content read/allocation.
  const handle = await fs.open(filePath, "r");
  const readSpy = vi.spyOn(handle, "read");
  const openSpy = vi.spyOn(fs, "open").mockResolvedValue(handle);
  try {
    await expect(client.get(filePath, { maxBytes: 32 })).rejects.toThrow(
      FrameSizeExceededError,
    );
    expect(readSpy).not.toHaveBeenCalled();
  } finally {
    openSpy.mockRestore();
    readSpy.mockRestore();
    await handle.close();
  }
});

test("get throws FrameSizeExceededError even when handle.close rejects", async () => {
  const filePath = path.join(dir, "oversize-closefail.bin");
  await fs.writeFile(filePath, Buffer.alloc(64));
  // A failing close() in the finally block must not mask the typed terminal
  // error: the poll loop classifies FrameSizeExceededError (a UsageError) as
  // terminal and would otherwise reschedule and re-read the oversized file.
  const handle = await fs.open(filePath, "r");
  const closeSpy = vi
    .spyOn(handle, "close")
    .mockRejectedValue(new Error("EIO: simulated close failure"));
  const openSpy = vi.spyOn(fs, "open").mockResolvedValue(handle);
  try {
    await expect(client.get(filePath, { maxBytes: 32 })).rejects.toThrow(
      FrameSizeExceededError,
    );
  } finally {
    openSpy.mockRestore();
    closeSpy.mockRestore();
    await handle.close().catch(() => {});
  }
});

test("get reads a file at exactly maxBytes", async () => {
  const filePath = path.join(dir, "atlimit.bin");
  const contents = Buffer.from("0123456789");
  await fs.writeFile(filePath, contents);
  const buf = await client.get(filePath, { maxBytes: contents.length });
  expect(buf).toEqual(contents);
});

test("get refuses a cap that is not a positive finite number before opening", async () => {
  const filePath = path.join(dir, "any.txt");
  await fs.writeFile(filePath, "contents");
  const openSpy = vi.spyOn(fs, "open");
  try {
    for (const maxBytes of [undefined, 0, -1, Number.NaN, Infinity]) {
      await expect(
        client.get(filePath, { maxBytes: maxBytes as number }),
      ).rejects.toBeInstanceOf(InternalConsistencyError);
    }
    expect(openSpy).not.toHaveBeenCalled();
  } finally {
    openSpy.mockRestore();
  }
});

test("get reads a file under maxBytes", async () => {
  const filePath = path.join(dir, "under.txt");
  await fs.writeFile(filePath, "small");
  const buf = await client.get(filePath, { maxBytes: 1024 });
  expect(buf.toString()).toBe("small");
});

// --- put ---------------------------------------------------------------------

test("put writes a Buffer", async () => {
  const dest = path.join(dir, "out.bin");
  await client.put(Buffer.from([1, 2, 3]), dest);
  const result = await fs.readFile(dest);
  expect(result).toEqual(Buffer.from([1, 2, 3]));
});

test("put writes a ReadableStream", async () => {
  const dest = path.join(dir, "out.stream");
  const stream = Readable.from(["chunk1", "chunk2"]);
  await client.put(stream, dest);
  expect(await fs.readFile(dest, "utf8")).toBe("chunk1chunk2");
});

test("put leaves an existing dest untouched when the stream source throws", async () => {
  // dest is opened (O_CREAT|O_TRUNC) only AFTER a plain stream source is fully
  // drained, so a source that throws mid-read never truncates an existing dest.
  const dest = path.join(dir, "interrupted.bin");
  await fs.writeFile(dest, "original-contents");
  async function* throwing() {
    yield Buffer.from("partial");
    throw new Error("source blew up mid-stream");
  }
  await expect(client.put(Readable.from(throwing()), dest)).rejects.toThrow(
    "source blew up mid-stream",
  );
  expect(await fs.readFile(dest, "utf8")).toBe("original-contents");
});

test("put with flags: 'a' appends to an existing file", async () => {
  const dest = path.join(dir, "append.txt");
  await fs.writeFile(dest, "hello");
  await client.put(Buffer.from(" world"), dest, { flags: "a" });
  expect(await fs.readFile(dest, "utf8")).toBe("hello world");
});

test("put writes a [header, payload] chunk list as header || payload", async () => {
  // The send path hands put() a [header, payload] chunk list; LocalFSClient must
  // write the parts back-to-back (one positional writev) so the on-disk bytes
  // equal their concatenation, without concatenating the payload into a fresh
  // buffer. The payload is a plain Uint8Array (not a Buffer), the send path's
  // binary-frame case.
  const dest = path.join(dir, "framed.bin");
  const header = Buffer.from([1, 1, 0, 0, 0, 0, 0, 0, 0, 4]);
  const payload = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
  await client.put([header, payload], dest);
  expect(await fs.readFile(dest)).toEqual(Buffer.concat([header, payload]));
});

test("put with a chunk list and flags: 'a' appends the joined parts", async () => {
  const dest = path.join(dir, "framed-append.bin");
  await fs.writeFile(dest, Buffer.from([0x00]));
  await client.put([Buffer.from([0x01]), Buffer.from([0x02, 0x03])], dest, {
    flags: "a",
  });
  expect(await fs.readFile(dest)).toEqual(
    Buffer.from([0x00, 0x01, 0x02, 0x03]),
  );
});

test("a short writev is completed rather than written truncated", async () => {
  // writev may take fewer bytes than offered; the remainder must be re-offered
  // until it lands, or a short write silently writes a truncated frame as
  // complete. The first call here takes 3 of the 7 bytes -- a boundary INSIDE
  // the first (4-byte) header chunk, so the continuation must resume
  // mid-chunk, not re-send it.
  const dest = path.join(dir, "short-writev.bin");
  const handle = await fs.open(dest, "w");
  const realWritev = handle.writev.bind(handle);
  let calls = 0;
  const writevSpy = vi
    .spyOn(handle, "writev")
    .mockImplementation(async (buffers: readonly NodeJS.ArrayBufferView[]) => {
      calls += 1;
      if (calls > 1) return realWritev(buffers as Uint8Array[]);
      const head = (buffers[0] as Uint8Array).subarray(0, 3);
      return realWritev([head]);
    });
  const openSpy = vi.spyOn(fs, "open").mockResolvedValue(handle);
  try {
    const header = Buffer.from([0x01, 0x02, 0x03, 0x04]);
    const payload = new Uint8Array([0xde, 0xad, 0xbe]);
    await client.put([header, payload], dest);
  } finally {
    openSpy.mockRestore();
    writevSpy.mockRestore();
    await handle.close().catch(() => {});
  }
  expect(calls).toBeGreaterThan(1);
  expect(await fs.readFile(dest)).toEqual(
    Buffer.from([0x01, 0x02, 0x03, 0x04, 0xde, 0xad, 0xbe]),
  );
});

test("a short writev past a whole chunk drops that chunk from the rest", async () => {
  // The other boundary: the first call takes the whole 4-byte header and 2 of
  // the 3 payload bytes. A fully written chunk must be DROPPED from what is
  // re-offered -- re-sending it would put a second copy of the header inside the
  // frame whose byte count the filename already promised -- so the second call
  // sees only the payload's 1 unwritten byte.
  const dest = path.join(dir, "short-writev-whole-chunk.bin");
  const handle = await fs.open(dest, "w");
  const realWritev = handle.writev.bind(handle);
  const offeredBytes: number[] = [];
  const writevSpy = vi
    .spyOn(handle, "writev")
    .mockImplementation(async (buffers: readonly NodeJS.ArrayBufferView[]) => {
      offeredBytes.push(
        buffers.reduce((total, chunk) => total + chunk.byteLength, 0),
      );
      if (offeredBytes.length > 1) return realWritev(buffers as Uint8Array[]);
      const head = buffers[0] as Uint8Array;
      const partialTail = (buffers[1] as Uint8Array).subarray(0, 2);
      return realWritev([head, partialTail]);
    });
  const openSpy = vi.spyOn(fs, "open").mockResolvedValue(handle);
  try {
    const header = Buffer.from([0x01, 0x02, 0x03, 0x04]);
    const payload = new Uint8Array([0xde, 0xad, 0xbe]);
    await client.put([header, payload], dest);
  } finally {
    openSpy.mockRestore();
    writevSpy.mockRestore();
    await handle.close().catch(() => {});
  }
  expect(offeredBytes).toEqual([7, 1]);
  expect(await fs.readFile(dest)).toEqual(
    Buffer.from([0x01, 0x02, 0x03, 0x04, 0xde, 0xad, 0xbe]),
  );
});

test("a writev that stops making progress is reported, not looped on", async () => {
  // The re-offer loop above is what a short write costs; a handle that takes
  // NOTHING while bytes remain is what it must not pay forever. Zero bytes
  // written is not a short write to complete -- re-offering the identical list
  // to a handle that just refused it makes no progress -- so the loop stops and
  // says so rather than spinning on a live file handle. Driven with a spy that
  // reports 0 of 7 bytes taken, exactly once: a second call would BE the spin.
  const dest = path.join(dir, "writev-no-progress.bin");
  const handle = await fs.open(dest, "w");
  let calls = 0;
  const writevSpy = vi
    .spyOn(handle, "writev")
    .mockImplementation(async (buffers: readonly NodeJS.ArrayBufferView[]) => {
      calls += 1;
      return { bytesWritten: 0, buffers: buffers as Uint8Array[] };
    });
  const openSpy = vi.spyOn(fs, "open").mockResolvedValue(handle);
  try {
    const header = Buffer.from([0x01, 0x02, 0x03, 0x04]);
    const payload = new Uint8Array([0xde, 0xad, 0xbe]);
    await expect(client.put([header, payload], dest)).rejects.toThrow(
      "stopped making progress",
    );
  } finally {
    openSpy.mockRestore();
    writevSpy.mockRestore();
    await handle.close().catch(() => {});
  }
  expect(calls).toBe(1);
});

test("chunk-list put throws the writev error even when close also fails", async () => {
  // On the chunk-list path a failing close() must not replace (mask) the writev
  // failure: the caller should see WHY the write failed, not an incidental close
  // error, so a best-effort close is swallowed on the already-failed path.
  const dest = path.join(dir, "writev-and-close-fail.bin");
  const handle = await fs.open(dest, "w");
  const writeErr = new Error("ENOSPC: simulated writev failure");
  const writevSpy = vi.spyOn(handle, "writev").mockRejectedValue(writeErr);
  const closeSpy = vi
    .spyOn(handle, "close")
    .mockRejectedValue(new Error("EIO: simulated close failure"));
  const openSpy = vi.spyOn(fs, "open").mockResolvedValue(handle);
  try {
    await expect(
      client.put([Buffer.from([0x01]), Buffer.from([0x02])], dest),
    ).rejects.toBe(writeErr);
  } finally {
    openSpy.mockRestore();
    writevSpy.mockRestore();
    closeSpy.mockRestore();
    await handle.close().catch(() => {});
  }
});

test("put of an empty Buffer truncates dest to an empty file", async () => {
  const dest = path.join(dir, "empty.bin");
  await fs.writeFile(dest, "old");
  await client.put(Buffer.alloc(0), dest);
  expect((await fs.readFile(dest)).byteLength).toBe(0);
});

// --- per-call byte bound -----------------------------------------------------

function sumBytes(buffers: readonly NodeJS.ArrayBufferView[]): number {
  return buffers.reduce((total, chunk) => total + chunk.byteLength, 0);
}

describe("per-call byte bound", () => {
  test("the bound is 1 GiB, under the 2 GiB a signed 32-bit count reaches", () => {
    expect(MAX_BYTES_PER_IO_CALL).toBe(2 ** 30);
  });

  test("the constructor refuses a bound that is not an integer from 1 to the default", () => {
    for (const maxBytesPerIoCall of [
      0,
      -1,
      1.5,
      Number.NaN,
      MAX_BYTES_PER_IO_CALL + 1,
    ]) {
      expect(() => new LocalFSClient({ maxBytesPerIoCall })).toThrow(
        InternalConsistencyError,
      );
    }
    expect(
      () => new LocalFSClient({ maxBytesPerIoCall: MAX_BYTES_PER_IO_CALL }),
    ).not.toThrow();
  });

  test("a frame past 2 GiB is offered to writev in calls of at most 1 GiB", async () => {
    // 2,147,487,754 bytes as views of one 16 MiB buffer, so the test holds
    // 16 MiB; the stubbed writev reports each offer taken and writes nothing.
    const frameBytes = 2 ** 31 + 4106;
    const header = Buffer.alloc(10);
    const block = Buffer.alloc(16 * 2 ** 20);
    const chunks: Uint8Array[] = [header];
    for (let i = 0; i < 2 ** 31 / block.byteLength; i += 1) chunks.push(block);
    chunks.push(block.subarray(0, 4096));
    expect(sumBytes(chunks)).toBe(frameBytes);

    const dest = path.join(dir, "past-2gib.bin");
    const handle = await fs.open(dest, "w");
    const offeredBytes: number[] = [];
    const writevSpy = vi
      .spyOn(handle, "writev")
      .mockImplementation(
        async (buffers: readonly NodeJS.ArrayBufferView[]) => {
          offeredBytes.push(sumBytes(buffers));
          return {
            bytesWritten: sumBytes(buffers),
            buffers: buffers as Uint8Array[],
          };
        },
      );
    const openSpy = vi.spyOn(fs, "open").mockResolvedValue(handle);
    try {
      await client.put(chunks, dest);
    } finally {
      openSpy.mockRestore();
      writevSpy.mockRestore();
      await handle.close().catch(() => {});
    }
    expect(offeredBytes).toEqual([2 ** 30, 2 ** 30, 4106]);
  });

  test("a chunk list is written in bounded calls and lands whole", async () => {
    const bounded = new LocalFSClient({ maxBytesPerIoCall: 4 });
    const dest = path.join(dir, "bounded-chunks.bin");
    const handle = await fs.open(dest, "w");
    const realWritev = handle.writev.bind(handle);
    const offeredBytes: number[] = [];
    const writevSpy = vi
      .spyOn(handle, "writev")
      .mockImplementation(
        async (buffers: readonly NodeJS.ArrayBufferView[]) => {
          offeredBytes.push(sumBytes(buffers));
          return realWritev(buffers as Uint8Array[]);
        },
      );
    const openSpy = vi.spyOn(fs, "open").mockResolvedValue(handle);
    const header = Buffer.from([1, 2, 3]);
    const payload = new Uint8Array([4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    try {
      await bounded.put([header, payload], dest);
    } finally {
      openSpy.mockRestore();
      writevSpy.mockRestore();
      await handle.close().catch(() => {});
    }
    expect(offeredBytes).toEqual([4, 4, 4, 1]);
    expect(await fs.readFile(dest)).toEqual(Buffer.concat([header, payload]));
  });

  test("a Buffer is written in bounded calls, appending under flags: 'a'", async () => {
    const bounded = new LocalFSClient({ maxBytesPerIoCall: 4 });
    const dest = path.join(dir, "bounded-append.bin");
    await fs.writeFile(dest, Buffer.from([0]));
    const handle = await fs.open(dest, "a");
    const realWritev = handle.writev.bind(handle);
    const offeredBytes: number[] = [];
    const writevSpy = vi
      .spyOn(handle, "writev")
      .mockImplementation(
        async (buffers: readonly NodeJS.ArrayBufferView[]) => {
          offeredBytes.push(sumBytes(buffers));
          return realWritev(buffers as Uint8Array[]);
        },
      );
    const openSpy = vi.spyOn(fs, "open").mockResolvedValue(handle);
    const data = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    try {
      await bounded.put(data, dest, { flags: "a" });
    } finally {
      openSpy.mockRestore();
      writevSpy.mockRestore();
      await handle.close().catch(() => {});
    }
    expect(offeredBytes).toEqual([4, 4, 1]);
    expect(await fs.readFile(dest)).toEqual(
      Buffer.concat([Buffer.from([0]), data]),
    );
  });

  test("a read is split into calls of at most the bound and returns the whole file", async () => {
    const bounded = new LocalFSClient({ maxBytesPerIoCall: 4 });
    const filePath = path.join(dir, "bounded-read.bin");
    const contents = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    await fs.writeFile(filePath, contents);
    const handle = await fs.open(filePath, "r");
    const realRead = handle.read.bind(handle);
    const requestedBytes: number[] = [];
    const readSpy = vi.spyOn(handle, "read").mockImplementation(((
      buffer: Buffer,
      offset: number,
      length: number,
      position: number,
    ) => {
      requestedBytes.push(length);
      return realRead(buffer, offset, length, position);
    }) as typeof handle.read);
    const openSpy = vi.spyOn(fs, "open").mockResolvedValue(handle);
    let buf: Buffer;
    try {
      buf = await bounded.get(filePath, { maxBytes: 1024 });
    } finally {
      openSpy.mockRestore();
      readSpy.mockRestore();
      await handle.close().catch(() => {});
    }
    expect(buf).toEqual(contents);
    expect(requestedBytes).toEqual([4, 4, 2]);
  });

  test("a negative bytesWritten fails the write instead of rewriting the frame", async () => {
    // The count Linux reports for a 2,147,487,754-byte writev, cast to int32.
    // A second call is the rewrite loop, so the stub refuses it.
    const dest = path.join(dir, "negative-count.bin");
    const handle = await fs.open(dest, "w");
    let calls = 0;
    const writevSpy = vi
      .spyOn(handle, "writev")
      .mockImplementation(
        async (buffers: readonly NodeJS.ArrayBufferView[]) => {
          calls += 1;
          if (calls > 1) throw new Error("the frame was offered again");
          return {
            bytesWritten: -2147479542,
            buffers: buffers as Uint8Array[],
          };
        },
      );
    const openSpy = vi.spyOn(fs, "open").mockResolvedValue(handle);
    try {
      await expect(
        client.put([Buffer.from([1, 2]), new Uint8Array([3, 4, 5])], dest),
      ).rejects.toThrow("reported -2147479542 bytes written of the 5 offered");
    } finally {
      openSpy.mockRestore();
      writevSpy.mockRestore();
      await handle.close().catch(() => {});
    }
    expect(calls).toBe(1);
  });

  test("a bytesWritten above what was offered fails the write", async () => {
    const dest = path.join(dir, "overcount.bin");
    const handle = await fs.open(dest, "w");
    const writevSpy = vi
      .spyOn(handle, "writev")
      .mockImplementation(
        async (buffers: readonly NodeJS.ArrayBufferView[]) => ({
          bytesWritten: sumBytes(buffers) + 1,
          buffers: buffers as Uint8Array[],
        }),
      );
    const openSpy = vi.spyOn(fs, "open").mockResolvedValue(handle);
    try {
      await expect(client.put(Buffer.from([1, 2, 3]), dest)).rejects.toThrow(
        "reported 4 bytes written of the 3 offered",
      );
    } finally {
      openSpy.mockRestore();
      writevSpy.mockRestore();
      await handle.close().catch(() => {});
    }
  });
});

// --- delete ------------------------------------------------------------------

test("delete removes an existing file", async () => {
  const filePath = path.join(dir, "to-delete.txt");
  await fs.writeFile(filePath, "x");
  await client.delete(filePath);
  await expect(fs.access(filePath)).rejects.toThrow();
});

test("delete rejects when file does not exist", async () => {
  await expect(client.delete(path.join(dir, "missing.txt"))).rejects.toThrow();
});

// --- safeDelete --------------------------------------------------------------

test("safeDelete removes an existing file", async () => {
  const filePath = path.join(dir, "to-safe-delete.txt");
  await fs.writeFile(filePath, "x");
  await client.safeDelete(filePath);
  await expect(fs.access(filePath)).rejects.toThrow();
});

test("safeDelete resolves without throwing when file does not exist", async () => {
  await expect(
    client.safeDelete(path.join(dir, "missing.txt")),
  ).resolves.toBeUndefined();
});

// --- rename ------------------------------------------------------------------

test("rename moves a file", async () => {
  const src = path.join(dir, "before.txt");
  const dst = path.join(dir, "after.txt");
  await fs.writeFile(src, "data");
  await client.rename(src, dst);
  await expect(fs.access(src)).rejects.toThrow();
  expect(await fs.readFile(dst, "utf8")).toBe("data");
});

test("rename rejects when source does not exist", async () => {
  await expect(
    client.rename(path.join(dir, "missing.txt"), path.join(dir, "dest.txt")),
  ).rejects.toThrow();
});

// --- createExclusive ---------------------------------------------------------

test("createExclusive creates an empty file that did not previously exist", async () => {
  const dst = path.join(dir, "exclusive.txt");
  await client.createExclusive(dst);
  const stat = await fs.stat(dst);
  expect(stat.size).toBe(0);
});

test("createExclusive rejects with EEXIST when destination already exists", async () => {
  const dst = path.join(dir, "exclusive-exists.txt");
  await fs.writeFile(dst, "existing");
  await expect(client.createExclusive(dst)).rejects.toMatchObject({
    code: "EEXIST",
  });
  // Destination must be unchanged.
  expect(await fs.readFile(dst, "utf8")).toBe("existing");
});

test("createExclusive rejects when the parent directory does not exist", async () => {
  await expect(
    client.createExclusive(path.join(dir, "nonexistent-dir", "file.txt")),
  ).rejects.toThrow();
});

// --- exists ------------------------------------------------------------------

test("exists returns true for an existing file", async () => {
  const filePath = path.join(dir, "present.txt");
  await fs.writeFile(filePath, "");
  expect(await client.exists(filePath)).toBe(true);
});

test("exists returns false for a missing file", async () => {
  expect(await client.exists(path.join(dir, "absent.txt"))).toBe(false);
});

// --- symlink refusal ---------------------------------------------------------

describe("symlink refusal in the rendezvous directory", () => {
  // The rendezvous directory is partner-writable, so the peer could plant a
  // symlink in it. On the read path, list() filters symlinks out via
  // Dirent.isFile() before get() sees the name; openNoFollow (O_NOFOLLOW) is
  // the safety check for one swapped in after the listing (a TOCTOU race). On
  // the write path, put()/createExclusive() destinations come from protocol
  // state, never from list(), so O_NOFOLLOW is the primary defense there only
  // when a write skips the rename; a default-mode write reaches its final name
  // by rename, which replaces a planted symlink.
  //
  // POSIX-only: O_NOFOLLOW is absent on Windows and symlink creation there needs
  // privilege, so the primitive-level assertions are skipped on win32.

  test.skipIf(process.platform === "win32")(
    "list omits both a valid-target and a dangling symlink",
    async () => {
      // This is the invariant every rendezvous read rests on: a symlink is never
      // handed to the read primitive because list() drops it here.
      await fs.writeFile(path.join(dir, "real.txt"), "payload");
      await fs.symlink(
        path.join(dir, "real.txt"),
        path.join(dir, "valid-link"),
      );
      await fs.symlink(
        path.join(dir, "no-such-target"),
        path.join(dir, "dangling-link"),
      );
      const names = (await client.list(dir)).map((e) => e.name);
      expect(names).toEqual(["real.txt"]);
    },
  );

  test.skipIf(process.platform === "win32")(
    "get refuses a symlink instead of following it to the target",
    async () => {
      const target = path.join(dir, "target.txt");
      await fs.writeFile(target, "secret-target-contents");
      const link = path.join(dir, "link-to-target");
      await fs.symlink(target, link);
      // The read must refuse at the open, never resolving to the link target's
      // contents.
      await expect(client.get(link, { maxBytes: 1024 })).rejects.toMatchObject({
        code: "ELOOP",
      });
    },
  );

  test.skipIf(process.platform === "win32")(
    "get refuses a dangling symlink at the link itself",
    async () => {
      const link = path.join(dir, "dangling-get");
      await fs.symlink(path.join(dir, "missing-target"), link);
      // ELOOP (refused at the link), not ENOENT (which a followed dead link gives).
      await expect(client.get(link, { maxBytes: 1024 })).rejects.toMatchObject({
        code: "ELOOP",
      });
    },
  );

  test.skipIf(process.platform === "win32")(
    "put refuses to write through a symlink and leaves the target intact",
    async () => {
      const target = path.join(dir, "put-target.txt");
      await fs.writeFile(target, "original");
      const link = path.join(dir, "put-link");
      await fs.symlink(target, link);
      await expect(
        client.put(Buffer.from("attacker"), link),
      ).rejects.toMatchObject({ code: "ELOOP" });
      expect(await fs.readFile(target, "utf8")).toBe("original");
      // The link itself is untouched -- not truncated or replaced with a file.
      expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a default-mode write reaches a final name by rename, replacing a planted symlink and leaving its target unchanged",
    async () => {
      const target = path.join(dir, "rename-target.txt");
      await fs.writeFile(target, "original");
      const finalPath = path.join(dir, "final-name.json");
      await fs.symlink(target, finalPath);
      const tempPath = path.join(dir, "temp-0.tmp");
      await client.put(Buffer.from("written"), tempPath);
      await client.rename(tempPath, finalPath);
      expect((await fs.lstat(finalPath)).isFile()).toBe(true);
      expect(await fs.readFile(finalPath, "utf8")).toBe("written");
      expect(await fs.readFile(target, "utf8")).toBe("original");
    },
  );

  test.skipIf(process.platform === "win32")(
    "createExclusive refuses a symlink pre-planted at the target",
    async () => {
      const target = path.join(dir, "excl-target.txt");
      await fs.writeFile(target, "original");
      const link = path.join(dir, "excl-link");
      await fs.symlink(target, link);
      // O_EXCL refuses the existing entry (EEXIST); the open never follows the link
      // to its target, so the target keeps its contents.
      await expect(client.createExclusive(link)).rejects.toThrow();
      expect(await fs.readFile(target, "utf8")).toBe("original");
    },
  );

  test.skipIf(process.platform === "win32")(
    "ordinary regular-file read and write are unaffected",
    async () => {
      const file = path.join(dir, "plain.bin");
      await client.put(Buffer.from([1, 2, 3]), file);
      expect(await client.get(file, { maxBytes: 16 })).toEqual(
        Buffer.from([1, 2, 3]),
      );
    },
  );
});

// --- a destination that shares its file with another link ---------------------

describe("put to a name that shares its file with another link", () => {
  test.each([
    ["an explicit w flag", { flags: "w" as const }],
    ["the default flag", undefined],
  ])(
    "with %s, replaces the name and leaves the other link's file unchanged",
    async (_label, options) => {
      const other = path.join(dir, "other.txt");
      await fs.writeFile(other, "original contents");
      const dest = path.join(dir, "peer-1-message.bin");
      await fs.link(other, dest);

      await client.put(Buffer.from("message"), dest, options);

      expect(await fs.readFile(other, "utf8")).toBe("original contents");
      expect(await fs.readFile(dest, "utf8")).toBe("message");
      expect((await fs.stat(dest)).nlink).toBe(1);
      expect((await fs.stat(other)).nlink).toBe(1);
    },
  );

  test("an empty write replaces the name rather than emptying the other file", async () => {
    const other = path.join(dir, "other.txt");
    await fs.writeFile(other, "original contents");
    const dest = path.join(dir, "peer-1-ack.json");
    await fs.link(other, dest);

    await client.put(Buffer.alloc(0), dest, { flags: "w" });

    expect(await fs.readFile(other, "utf8")).toBe("original contents");
    expect((await fs.stat(dest)).size).toBe(0);
  });

  test("a chunk-list write replaces the name with the parts' concatenation", async () => {
    const other = path.join(dir, "other.bin");
    await fs.writeFile(other, Buffer.from([9, 9, 9, 9, 9, 9]));
    const dest = path.join(dir, "peer-2-message.bin");
    await fs.link(other, dest);

    await client.put([Buffer.from([1]), Buffer.from([2, 3])], dest, {
      flags: "w",
    });

    expect(await fs.readFile(other)).toEqual(Buffer.from([9, 9, 9, 9, 9, 9]));
    expect(await fs.readFile(dest)).toEqual(Buffer.from([1, 2, 3]));
  });

  test("a file the name holds alone is overwritten in place and truncated", async () => {
    const dest = path.join(dir, "self-hello.json");
    await fs.writeFile(dest, "a much longer earlier body");
    const inodeBefore = (await fs.stat(dest)).ino;

    await client.put(Buffer.from("short"), dest, { flags: "w" });

    expect(await fs.readFile(dest, "utf8")).toBe("short");
    expect((await fs.stat(dest)).ino).toBe(inodeBefore);
  });
});

// --- non-regular files -------------------------------------------------------

describe("non-regular entries in the rendezvous directory", () => {
  // Each case bounds its wait: a child process opens the other end of the FIFO
  // after RELEASE_MS, so an implementation that waits in open() still settles
  // (and fails the time assertion) rather than holding the run open.
  const RELEASE_MS = 3_000;
  const withRelease = async <T>(
    shellCommand: string,
    run: () => Promise<T>,
  ): Promise<{ outcome: PromiseSettledResult<T>; elapsedMs: number }> => {
    const child = spawn(
      "sh",
      ["-c", `sleep ${RELEASE_MS / 1000}; ${shellCommand}`],
      {
        stdio: "ignore",
      },
    );
    const start = Date.now();
    try {
      const [outcome] = await Promise.allSettled([run()]);
      return { outcome, elapsedMs: Date.now() - start };
    } finally {
      child.kill("SIGKILL");
    }
  };

  test.skipIf(process.platform === "win32")(
    "get refuses a FIFO promptly",
    async () => {
      const fifo = path.join(dir, "peer-10.json");
      execFileSync("mkfifo", [fifo]);
      const { outcome, elapsedMs } = await withRelease(`: > '${fifo}'`, () =>
        client.get(fifo, { maxBytes: 1024 }),
      );
      expect(outcome.status).toBe("rejected");
      expect((outcome as PromiseRejectedResult).reason).toBeInstanceOf(
        UsageError,
      );
      expect(elapsedMs).toBeLessThan(RELEASE_MS);
    },
  );

  test.skipIf(process.platform === "win32")(
    "put refuses a FIFO at the destination promptly",
    async () => {
      const fifo = path.join(dir, "self-joining.json");
      execFileSync("mkfifo", [fifo]);
      const { outcome, elapsedMs } = await withRelease(
        `cat '${fifo}' > /dev/null`,
        () => client.put(Buffer.from("{}"), fifo, { flags: "w" }),
      );
      expect(outcome.status).toBe("rejected");
      expect(elapsedMs).toBeLessThan(RELEASE_MS);
      expect((await fs.lstat(fifo)).isFIFO()).toBe(true);
    },
  );

  test("get refuses a directory as not a regular file, stating the catalog's cause", async () => {
    const sub = path.join(dir, "sub");
    await fs.mkdir(sub);
    const err = await client.get(sub, { maxBytes: 1024 }).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(err).toBeInstanceOf(UsageError);
    expect(failureCauseOf(err)).toEqual({
      kind: "exchange-file-not-regular",
      path: sub,
    });
    expect(failureRemedy(err)).toBe(
      "Remove it from the exchange folder, then run again.",
    );
  });
});

// --- connect: retry and timeout ----------------------------------------------

describe("connect retry and timeout", () => {
  test("retries and succeeds within maxReconnectAttempts", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const realAccess = fs.access.bind(fs);
    const spy = vi.spyOn(fs, "access").mockImplementation(((
      filePath: string,
      ...args: unknown[]
    ) => {
      if (++calls < 3)
        return Promise.reject(
          Object.assign(new Error("EACCES: permission denied"), {
            code: "EACCES",
          }),
        );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (realAccess as any)(filePath, ...args);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any);

    try {
      const p = client.connect({
        path: dir,
        maxReconnectAttempts: 3,
        connectTimeoutMs: 5_000,
      });
      // Advance past two 1s retry delays; the third attempt succeeds.
      await vi.advanceTimersByTimeAsync(2_001);
      await p;
      expect(calls).toBe(3);
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });

  test("retries a folder whose listing is refused, then succeeds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const spy = vi.spyOn(fs, "opendir").mockRejectedValueOnce(
      Object.assign(new Error("EPERM: operation not permitted"), {
        code: "EPERM",
      }),
    );
    try {
      const p = client.connect({
        path: dir,
        maxReconnectAttempts: 1,
        connectTimeoutMs: 5_000,
      });
      await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(1_001);
      await p;
      expect(spy).toHaveBeenCalledTimes(2);
      expect(client.connectRetryCount).toBe(1);
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });

  test("a folder whose listing is refused names the path, what named it, and the access step, and exits 69", async () => {
    const spy = vi.spyOn(fs, "opendir").mockRejectedValue(
      Object.assign(new Error("EPERM: operation not permitted"), {
        code: "EPERM",
      }),
    );
    try {
      const err: unknown = await new LocalFSClient({
        folderSources: folderSourcesFromConfiguration(
          { inboundPath: dir, outboundPath: path.join(dir, "out") },
          undefined,
        ),
      })
        .connect({ path: dir, maxReconnectAttempts: 0 })
        .catch((e: unknown) => e);
      expect((err as Error).message).toBe(
        `Cannot read or write the folder ${dir} (from ` +
          "connection.inbound_path): EPERM: operation not permitted. Give " +
          "the account running Alcove read and write access to it, then run " +
          "again.",
      );
      expect(errorStatesItsOwnNextStep(err)).toBe(true);
      expect(exitCodeForError(err)).toBe(69);
    } finally {
      spy.mockRestore();
    }
  });

  test("a folder on a read-only mount gets the writable-mount step", async () => {
    const spy = vi.spyOn(fs, "opendir").mockRejectedValue(
      Object.assign(new Error("EROFS: read-only file system"), {
        code: "EROFS",
      }),
    );
    try {
      const err: unknown = await new LocalFSClient({
        folderSources: folderSourcesFromConfiguration(
          { inboundPath: dir, outboundPath: path.join(dir, "out") },
          undefined,
        ),
      })
        .connect({ path: dir, maxReconnectAttempts: 0 })
        .catch((e: unknown) => e);
      expect((err as Error).message).toBe(
        `Cannot read or write the folder ${dir} (from ` +
          "connection.inbound_path): EROFS: read-only file system. Mount " +
          "the folder writable (in a container, drop :ro from its mount), " +
          "then run again.",
      );
      expect(errorStatesItsOwnNextStep(err)).toBe(true);
      expect(exitCodeForError(err)).toBe(69);
    } finally {
      spy.mockRestore();
    }
  });

  test("a folder that fails other than by a refused access gets the mount step, not the access step", async () => {
    const spy = vi
      .spyOn(fs, "opendir")
      .mockRejectedValue(
        Object.assign(new Error("EIO: i/o error"), { code: "EIO" }),
      );
    try {
      const err: unknown = await client
        .connect({ path: dir, maxReconnectAttempts: 0 })
        .catch((e: unknown) => e);
      expect((err as Error).message).toBe(
        `Cannot read or write the folder ${dir}: EIO: i/o error. Mount the ` +
          "folder so this process can reach it (in a container, mount it at " +
          "that path), then run again.",
      );
      expect(errorStatesItsOwnNextStep(err)).toBe(true);
      expect(exitCodeForError(err)).toBe(69);
    } finally {
      spy.mockRestore();
    }
  });

  test("a network folder Windows gives an unnamed error for gets the sign-in step, and exits 69", async () => {
    const restore = setPlatform("win32");
    const spy = vi.spyOn(fs, "access").mockRejectedValue(
      Object.assign(new Error("UNKNOWN: unknown error, access"), {
        code: "UNKNOWN",
      }),
    );
    try {
      const err: unknown = await checkFiledropDirectory(
        "//host/share/folder",
        "connection.path",
      ).catch((e: unknown) => e);
      expect((err as Error).message).toBe(
        "Cannot read or write the folder //host/share/folder (from " +
          "connection.path): UNKNOWN: unknown error, access. The account " +
          "running Alcove may have no sign-in to the share. Windows gave an " +
          "error that Alcove has no name for, so the cause may be something " +
          "else. To check, run 'alcove doctor mount' on the folder as the " +
          "account that will run the exchange. That account needs its own " +
          "sign-in to the share, even if the folder opens for you in File " +
          "Explorer. If it has none, ask whoever runs the file server to " +
          "give it one. If it has one, check the path, and that this " +
          "computer can reach the file server. See " +
          "https://alcoveproject.org/docs/NATIVE_INSTALL#check-a-network-shared-folder",
      );
      expect(errorStatesItsOwnNextStep(err)).toBe(true);
      expect(exitCodeForError(err)).toBe(69);
    } finally {
      spy.mockRestore();
      restore();
    }
  });

  test("throws after exhausting maxReconnectAttempts", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const spy = vi.spyOn(fs, "access").mockImplementation(() => {
      calls++;
      return Promise.reject(
        Object.assign(new Error("cannot read/write filedrop directory"), {
          code: "EACCES",
        }),
      );
    });

    try {
      const p = client.connect({
        path: dir,
        maxReconnectAttempts: 2,
        connectTimeoutMs: 5_000,
      });
      const assertion = expect(p).rejects.toThrow(
        "cannot read/write filedrop directory",
      );
      // 3 total attempts (initial + 2 reconnects) with 1s delay between each.
      await vi.advanceTimersByTimeAsync(2_001);
      await assertion;
      expect(calls).toBe(3);
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });

  test("rejects when connect hangs past connectTimeoutMs", async () => {
    vi.useFakeTimers();
    // Never resolves, simulating a stalled NFS mount.
    const spy = vi
      .spyOn(fs, "access")
      .mockImplementation(() => new Promise(() => {}));

    try {
      const p = client.connect({
        path: dir,
        maxReconnectAttempts: 0,
        connectTimeoutMs: 5_000,
      });
      const assertion = expect(p).rejects.toThrow("timed out");
      await vi.advanceTimersByTimeAsync(5_001);
      await assertion;
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });

  test("a connect timeout is terminal: it is not retried and strands no second fs.access", async () => {
    vi.useFakeTimers();
    let calls = 0;
    // Every attempt hangs, simulating a stalled hard mount. If a timeout were
    // retried, `calls` would climb past one as the retry loop dispatched fresh
    // probes -- each stranding another thread-pool worker. Bounding that
    // accumulation is the whole point of treating a timeout as terminal.
    const spy = vi.spyOn(fs, "access").mockImplementation(() => {
      calls++;
      return new Promise(() => {});
    });

    try {
      const p = client.connect({
        path: dir,
        maxReconnectAttempts: 3,
        connectTimeoutMs: 5_000,
      });
      // A TimeoutError (not a plain Error) is what the retry predicate keys on
      // to stop, so assert the concrete type the production path now throws.
      const assertion = expect(p).rejects.toBeInstanceOf(TimeoutError);
      // Advance past the first timeout AND well past several 1s retry-delay
      // windows: a terminal timeout must schedule no further attempt.
      await vi.advanceTimersByTimeAsync(20_000);
      await assertion;
      expect(calls).toBe(1);
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });
});
