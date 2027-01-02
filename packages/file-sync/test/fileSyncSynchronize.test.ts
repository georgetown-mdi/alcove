// Scenario tests for FileSyncConnection.synchronize(), which delegates its
// rendezvous work to FileSyncRendezvous.

import { expect, test, vi } from "vitest";

import { FileSyncConnection } from "../src/fileSyncConnection.ts";
import type {
  FileTransportClient,
  GetOptions,
} from "../src/fileSyncConnection.ts";
import {
  UsageError,
  ConnectionClosedError,
  FrameSizeExceededError,
  OtherRunFilesAtEntryError,
  TransportOperationStalledError,
  isPeerWaitTimeout,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  DISPLAY_TRUNCATION_MARKER,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import {
  makeConnectedConn,
  LOCK_HELLO_BODY,
  helloBodyFor,
  helloName,
  joiningName as joiningSentinelName,
  abortNameFor,
  responsibleFilesOf,
  makeRendezvousPair,
  stubListing,
  withCapturedLines,
} from "../src/testing/fileSyncConnectionFixture.ts";
import { makeMockClient } from "../src/testing/memoryFileTransport.ts";
import {
  HELLO_MAX_BYTES,
  peerIdLengthRefusal,
} from "../src/fileSyncRendezvous.ts";
import {
  ackMarkerName,
  isHelloTempName,
  sizedControlName,
} from "../src/fileSyncNames.ts";

const LOCKLESS_HELLO_BODY = helloBodyFor({
  locklessRendezvous: true,
  retainFiles: false,
});

// A leftover abort marker's body; the entry sweep deletes it by name unread.
const LEFTOVER_ABORT_BODY = Buffer.from("{}");

// The hello ack `writerId` writes for `helloOwnerId`'s hello of `body`.
const helloAckName = (
  writerId: string,
  helloOwnerId: string,
  body: Buffer = LOCK_HELLO_BODY,
): string =>
  ackMarkerName(
    writerId,
    helloName(helloOwnerId, body).slice(0, -".json".length),
  );

test("synchronize() cleans up hello and lock files when createExclusive() throws EEXIST", async () => {
  // Simulates the losing party in the lock-file race: createExclusive() throws
  // because the peer already claimed the lock slot, and all three residue files
  // (two hellos, -lock.json) must be deleted before synchronize() returns.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  // Pin conn.id to the lexicographic maximum so peerId always sorts below it,
  // guaranteeing the lock-file name and role assignment are deterministic.
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myId = conn.id;

  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  // peerId < myId (pinned to max), so peer "arrived first" by name tiebreak.
  // Lock name: peer-mine.
  const lockName = `${peerId}-${myId}-lock.json`;
  const lockPath = `${conn.path}/${lockName}`;

  // Provide a consistent modifyTime: same for both so the name tiebreak decides.
  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
  ]);

  // Plant the peer hello body so the two-hellos branch's HelloEnvelope read
  // gate passes before reaching createExclusive.
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);

  // createExclusive() throws EEXIST; also plant the lock file so
  // exists(lockPath) -> true, simulating the peer having already claimed it.
  client.createExclusive = async (path) => {
    files.set(lockPath, Buffer.alloc(0));
    throw Object.assign(new Error(`${path}: file already exists`), {
      code: "EEXIST",
    });
  };

  await conn.synchronize();

  expect(files.has(lockPath)).toBe(false);
  expect(files.has(`${conn.path}/${peerHelloName}`)).toBe(false);
  expect(files.has(`${conn.path}/${myHelloName}`)).toBe(false);
  // Roles are set correctly for the losing party.
  expect(conn.peerId).toBe(peerId);
  // peerId arrived first -> this connection is initiator (second to arrive).
  expect(conn.handshakeRole).toBe("initiator");
});

test("synchronize() recognize-and-sweeps leftover abort markers (own and peer) at entry in delete mode", async () => {
  // Every authenticated terminal failure leaves a
  // `<writerId>-abort-<byteCount>.json`, so a
  // directory reused for a later exchange would otherwise reject "directory not
  // clean". The entry guard sweeps any well-formed marker, whichever party's id
  // names it.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myId = conn.id;

  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  const lockName = `${peerId}-${myId}-lock.json`;
  const lockPath = `${conn.path}/${lockName}`;
  const ownAbortName = abortNameFor(myId, LEFTOVER_ABORT_BODY);
  const peerAbortName = abortNameFor(peerId, LEFTOVER_ABORT_BODY);
  const ownAbortPath = `${conn.path}/${ownAbortName}`;
  const peerAbortPath = `${conn.path}/${peerAbortName}`;

  // Plant the leftover markers (their bodies are irrelevant -- the sweep deletes
  // by name) and the peer hello body for the rendezvous read gate.
  files.set(ownAbortPath, LEFTOVER_ABORT_BODY);
  files.set(peerAbortPath, LEFTOVER_ABORT_BODY);
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);

  const mtime = Date.now();
  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    if (listCallCount === 1)
      // Entry snapshot: a peer hello (recovers peerId) plus both leftover
      // markers. After the sweep, no unexpected protocol file remains.
      return [
        {
          name: peerHelloName,
          modifyTime: mtime,
          size: LOCK_HELLO_BODY.length,
        },
        { name: ownAbortName, modifyTime: mtime, size: 2 },
        { name: peerAbortName, modifyTime: mtime, size: 2 },
      ];
    return [
      { name: myHelloName, modifyTime: mtime, size: 0 },
      { name: peerHelloName, modifyTime: mtime, size: LOCK_HELLO_BODY.length },
    ];
  };
  // Lose the lock race so rendezvous completes (mirrors the EEXIST test above).
  client.createExclusive = async (path) => {
    files.set(lockPath, Buffer.alloc(0));
    throw Object.assign(new Error(`${path}: file already exists`), {
      code: "EEXIST",
    });
  };

  await conn.synchronize();

  expect(files.has(ownAbortPath)).toBe(false);
  expect(files.has(peerAbortPath)).toBe(false);
  expect(conn.peerId).toBe(peerId);
});

test("synchronize() recognize-and-sweeps a leftover abort marker whose id names neither this party nor a hello present at entry", async () => {
  // The shape a retry after a failed exchange actually presents: both parties
  // draw fresh ids, so the marker the failure left is named by neither the
  // retrying party nor the peer whose hello is on disk. The sweep matches any
  // well-formed marker rather than an id it can name, so the retry proceeds.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const priorSessionId = "22222222-2222-4222-8222-222222222222";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myId = conn.id;

  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  const lockName = `${peerId}-${myId}-lock.json`;
  const lockPath = `${conn.path}/${lockName}`;
  const priorAbortName = abortNameFor(priorSessionId, LEFTOVER_ABORT_BODY);
  const priorAbortPath = `${conn.path}/${priorAbortName}`;

  files.set(priorAbortPath, LEFTOVER_ABORT_BODY);
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);

  const mtime = Date.now();
  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    if (listCallCount === 1)
      return [
        {
          name: peerHelloName,
          modifyTime: mtime,
          size: LOCK_HELLO_BODY.length,
        },
        { name: priorAbortName, modifyTime: mtime, size: 2 },
      ];
    return [
      { name: myHelloName, modifyTime: mtime, size: 0 },
      { name: peerHelloName, modifyTime: mtime, size: LOCK_HELLO_BODY.length },
    ];
  };
  client.createExclusive = async (path) => {
    files.set(lockPath, Buffer.alloc(0));
    throw Object.assign(new Error(`${path}: file already exists`), {
      code: "EEXIST",
    });
  };

  await conn.synchronize();

  expect(files.has(priorAbortPath)).toBe(false);
  expect(conn.peerId).toBe(peerId);
});

test("synchronize() does not sweep a bare `-abort-<n>.json`; it stays an unexpected protocol file", async () => {
  // The empty-prefix form recovers no id, so it is attributable to no party and
  // is not a marker any honest party writes. The sweep requires a non-empty
  // recovered id, so this name keeps the same fate as a bare `-hello-<n>.json`:
  // rejected by the clean-entry guard rather than deleted.
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  const bareName = abortNameFor("", LEFTOVER_ABORT_BODY);
  const barePath = `${conn.path}/${bareName}`;
  files.set(barePath, LEFTOVER_ABORT_BODY);
  client.list = async () => [{ name: bareName, modifyTime: 0, size: 2 }];

  await expect(conn.synchronize()).rejects.toBeInstanceOf(UsageError);
  expect(files.has(barePath)).toBe(true);
});

test("synchronize() in retain mode ignores a leftover abort marker, keeps it, and fails on the peer timeout", async () => {
  // In retain mode the directory is a durable audit transcript, so a leftover
  // marker beside it is neither swept nor refused: the entry scan ignores it
  // for the run and leaves the file, so the run waits for its peer.
  const { client, files } = makeMockClient();
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 100),
    verbose: -1,
  });
  await conn.open({
    channel: "filedrop",
    path: "/test",
    options: {
      peerTimeoutMs: 50,
      retainFiles: true,
      timestampInFilename: true,
      locklessRendezvous: true,
    },
  });
  const priorSessionId = "22222222-2222-4222-8222-222222222222";
  const priorAbortName = abortNameFor(priorSessionId, LEFTOVER_ABORT_BODY);
  const priorAbortPath = `/test/${priorAbortName}`;
  files.set(priorAbortPath, LEFTOVER_ABORT_BODY);
  client.list = async () => [{ name: priorAbortName, modifyTime: 0, size: 2 }];

  const err = await conn.synchronize().catch((e: unknown) => e);
  expect(err).not.toBeInstanceOf(UsageError);
  expect(isPeerWaitTimeout(err)).toBe(true);
  expect(files.has(priorAbortPath)).toBe(true);
});

for (const sweepExchangeFiles of [false, true]) {
  test(`synchronize() in delete mode keeps the abort marker of a retain transcript it refuses (sweep flag ${sweepExchangeFiles})`, async () => {
    const { client, files } = makeMockClient();
    const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
    conn.options.sweepExchangeFiles = sweepExchangeFiles;
    const [a, b] = [
      "00000000-0000-4000-8000-00000000000a",
      "00000000-0000-4000-8000-00000000000b",
    ];
    const retainHello = helloBodyFor({
      locklessRendezvous: true,
      retainFiles: true,
    });
    const message = `${a}-20260102T030405-000-100`;
    files.set(`${conn.path}/${helloName(a, retainHello)}`, retainHello);
    files.set(`${conn.path}/${helloName(b, retainHello)}`, retainHello);
    files.set(
      `${conn.path}/${helloAckName(a, b, retainHello)}`,
      Buffer.alloc(0),
    );
    files.set(`${conn.path}/${message}.json`, Buffer.alloc(100));
    files.set(`${conn.path}/${b}-${message}-ack.json`, Buffer.alloc(0));
    const markerPath = `${conn.path}/${abortNameFor(a, LEFTOVER_ABORT_BODY)}`;
    files.set(markerPath, LEFTOVER_ABORT_BODY);

    await expect(conn.synchronize()).rejects.toBeInstanceOf(UsageError);
    expect(files.has(markerPath)).toBe(true);
  });
}

test("synchronize() reports an over-cap peer hello as a terminal UsageError", async () => {
  // The rendezvous gate (readControlFileWithGate) must treat an over-cap hello
  // control file as terminal rather than retrying it until the deadline: a
  // hostile server could otherwise hold the gate open by serving an oversized
  // hello every cycle, re-incurring on each pass the allocation the cap exists
  // to prevent. Covers the UsageError rethrow in the gate's catch.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    timeToLiveMs: 5_000,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myId = conn.id;
  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  const peerHelloPath = `${conn.path}/${peerHelloName}`;

  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
  ]);

  // The peer hello is present in the listing, but the adapter refuses to read it
  // because it exceeds the cap (a server under-reporting its size in the listing
  // and then serving an oversized body). Count reads to prove the gate does not
  // retry at the polling cadence.
  let peerHelloReads = 0;
  const originalGet = client.get;
  client.get = async (path: string, options: GetOptions) => {
    if (path === peerHelloPath) {
      peerHelloReads++;
      throw new FrameSizeExceededError(
        `inbound file ${path} exceeds the maximum inbound frame size`,
      );
    }
    return originalGet(path, options);
  };

  await expect(conn.synchronize()).rejects.toMatchObject({
    name: "UsageError",
    message: expect.stringContaining("a control file is larger than the"),
    cause: { message: `control file: ${peerHelloName}` },
  });
  // Terminal: read once and propagated, not retried until the TTL.
  expect(peerHelloReads).toBe(1);
});

test("synchronize() reports a stalled peer-hello read as a terminal TransportOperationStalledError", async () => {
  // Liveness sibling of the over-cap case above. The rendezvous gate
  // (readControlFileWithGate) must treat a stalled hello read as terminal
  // rather than retrying it: a hostile server that withholds the transfer makes
  // each get() reject with the typed liveness error, and retrying at the polling
  // cadence would loop back into the stall every pass until the hour-long peer
  // TTL instead of failing fast in seconds. TransportOperationStalledError is a
  // UsageError, so the gate's catch rethrows it exactly as it does the over-cap
  // FrameSizeExceededError.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    timeToLiveMs: 5_000,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myId = conn.id;
  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  const peerHelloPath = `${conn.path}/${peerHelloName}`;

  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
  ]);

  // The peer hello is present in the listing, but the server withholds the
  // transfer so the adapter's liveness bound rejects the read. Count reads to
  // prove the gate does not retry at the polling cadence.
  let peerHelloReads = 0;
  const originalGet = client.get;
  client.get = async (path: string, options: GetOptions) => {
    if (path === peerHelloPath) {
      peerHelloReads++;
      throw new TransportOperationStalledError(
        `SFTP file read of ${path} stalled: received no data for 60000 ms ` +
          `(the server withheld the transfer); refusing to wait on the server ` +
          `further`,
      );
    }
    return originalGet(path, options);
  };

  await expect(conn.synchronize()).rejects.toBeInstanceOf(
    TransportOperationStalledError,
  );
  // Terminal: read once and propagated, not retried until the TTL.
  expect(peerHelloReads).toBe(1);
});

test("synchronize() propagates a base UsageError from a transport read as the terminal exit-64 failure, not retried", async () => {
  // The two cases above cover the concrete FrameSizeExceededError and
  // TransportOperationStalledError subclasses; this pins the contract at the
  // UsageError BASE class the gate's catch (and the poll loop) actually key off
  // ("if (err instanceof UsageError) throw err"), so the terminal behavior is the
  // class-level invariant rather than a per-subclass coincidence -- a future
  // UsageError subclass thrown from a transport read is terminal for free. The
  // rejection being an instanceof UsageError is exactly the exit-64 (EX_USAGE)
  // classification the CLI maps from this base class.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    timeToLiveMs: 5_000,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myId = conn.id;
  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  const peerHelloPath = `${conn.path}/${peerHelloName}`;

  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
  ]);

  // The peer-hello read rejects with a bare UsageError (the base class, not one of
  // the typed transport bounds). Count reads to prove the gate propagates it on
  // the first pass instead of retrying at the polling cadence until the TTL.
  let peerHelloReads = 0;
  const originalGet = client.get;
  client.get = async (path: string, options: GetOptions) => {
    if (path === peerHelloPath) {
      peerHelloReads++;
      throw new UsageError(`usage fault reading ${path}`);
    }
    return originalGet(path, options);
  };

  const rejection = await conn.synchronize().then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(rejection).toBeInstanceOf(UsageError);
  // Terminal: read once and propagated, not retried until the TTL.
  expect(peerHelloReads).toBe(1);
});

test("synchronize() fails within the peer budget when the server withholds the delete callback", async () => {
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    inactivityTimeoutMs: 100,
    timeToLiveMs: 60_000,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  // A valid peer hello so the bilateral-flag gate passes and the joiner proceeds
  // to the delete; the put(sentinel) before it succeeds against the mock store.
  files.set(`${conn.path}/${helloName(peerId)}`, LOCK_HELLO_BODY);
  client.delete = () => new Promise<void>(() => {});
  await expect(conn.synchronize()).rejects.toBeInstanceOf(
    TransportOperationStalledError,
  );
});

test("synchronize() throws when createExclusive throws EEXIST but lock file is already gone (peer abandoned)", async () => {
  // The lock file is only gone after EEXIST if the winner crashed during the
  // narrow window between createExclusive succeeding and responsibleFiles
  // being cleared. Polling for a peer that is not coming would stall until
  // peerTimeoutMs; synchronize() must fail fast and leave the directory clean.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  // Pin conn.id to the lexicographic maximum so peerId always sorts below it.
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myId = conn.id;

  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  // peerId < myId (pinned to max), so peer "arrived first" by name tiebreak.
  // Lock name would be peer-mine.

  // Plant both hello files so the defensive safeDelete calls have something
  // to remove; the directory must be clean after the throw so a retry can
  // run from scratch.
  const basePath = conn.path;
  files.set(`${basePath}/${myHelloName}`, Buffer.alloc(0));
  // Peer hello contains a valid HelloEnvelope so the two-hellos read gate
  // passes before createExclusive; the own hello is never gate-read.
  files.set(`${basePath}/${peerHelloName}`, LOCK_HELLO_BODY);

  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
  ]);

  // createExclusive() throws EEXIST but does NOT plant the lock file,
  // simulating the peer having already cleaned it up before exists() runs.
  client.createExclusive = async (path) => {
    throw Object.assign(new Error(`${path}: file already exists`), {
      code: "EEXIST",
    });
  };

  await expect(conn.synchronize()).rejects.toThrow(
    "peer appears to have abandoned",
  );

  // The directory must be clean after the throw so a retry can run from
  // scratch. Both hellos were deleted by the inner branch before the throw;
  // the outer catch safeDeletes lockPath and helloPath (no-ops here).
  expect(files.has(`${basePath}/${myHelloName}`)).toBe(false);
  expect(files.has(`${basePath}/${peerHelloName}`)).toBe(false);
});

test("synchronize() rejects and cleans up hello and lock files when createExclusive throws a non-EEXIST error", async () => {
  // Simulates an SFTP close-after-open failure: createExclusive atomically
  // creates the lock file on the server (open succeeds) but then fails to
  // close the handle, rejecting with a non-EEXIST error. The outer catch in
  // synchronize() must safeDelete the lock file and reject.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  // Pin conn.id to the lexicographic maximum so peerId always sorts below it.
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myId = conn.id;

  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  // peerId < myId (pinned to max), so peer arrived first.
  const lockName = `${peerId}-${myId}-lock.json`;
  const lockPath = `${conn.path}/${lockName}`;

  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
  ]);

  // Plant the peer's hello in the mock filesystem so the assertion below is
  // not vacuously true (and so the two-hellos read gate passes). The outer catch
  // is responsible only for this party's files (lockPath and helloPath); it does
  // not touch the peer's hello.
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);

  // Simulate a partial createExclusive: create the file on the mock filesystem
  // (mimicking a successful open) but then reject (mimicking a close failure).
  client.createExclusive = async (path) => {
    files.set(path, Buffer.alloc(0));
    throw Object.assign(new Error("SFTP handle close failed"), { code: "EIO" });
  };

  await expect(conn.synchronize()).rejects.toThrow();

  // The lock file must be cleaned up (outer catch calls safeDelete(lockPath)).
  expect(files.has(lockPath)).toBe(false);
  // The outer catch cleans up only this party's hello (helloPath).
  expect(files.has(`${conn.path}/${myHelloName}`)).toBe(false);
  // The peer's hello is left intact -- it is the peer's responsibility and will
  // be swept on the next synchronize() call by whichever party reconnects first.
  expect(files.has(`${conn.path}/${peerHelloName}`)).toBe(true);
});

test("synchronize() outer catch clears responsibleFiles so cleanup() makes no redundant safeDeletes", async () => {
  // Verifies that responsibleFiles is cleared in the outer catch block, so a
  // subsequent cleanup() call does not re-attempt safeDelete on files that the
  // outer catch already deleted.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myId = conn.id;

  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  const lockName = `${peerId}-${myId}-lock.json`;
  const lockPath = `${conn.path}/${lockName}`;

  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
  ]);

  // Plant the peer's hello so the safeDelete count is not skewed by a missing
  // file: if peerHelloName were absent, a safeDelete call for it would still
  // succeed (no-op on missing), so the count would be the same either way, but
  // the test is clearer when files match what list() claims exists. A valid
  // HelloEnvelope body also lets the two-hellos read gate pass.
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);

  client.createExclusive = async (path) => {
    files.set(path, Buffer.alloc(0));
    throw Object.assign(new Error("SFTP handle close failed"), { code: "EIO" });
  };

  let safeDeleteCount = 0;
  const originalSafeDelete = client.safeDelete.bind(client);
  client.safeDelete = async (path) => {
    safeDeleteCount++;
    return originalSafeDelete(path);
  };

  await expect(conn.synchronize()).rejects.toThrow();

  // The outer catch deletes lockPath and helloPath (my hello): 2 safeDeletes.
  // The peer's hello is left intact -- it is the peer's responsibility, not this
  // party's -- so no safeDelete is issued for it.
  const countAfterSync = safeDeleteCount;
  expect(countAfterSync).toBe(2);

  // responsibleFiles was cleared by the outer catch: cleanup() must not call
  // safeDelete again. Without the clear, cleanup() would re-attempt safeDelete
  // on lockName and myHelloName (both already deleted), adding 2 more calls.
  await conn.cleanup();
  expect(safeDeleteCount).toBe(countAfterSync);

  expect(files.has(lockPath)).toBe(false);
  expect(files.has(`${conn.path}/${myHelloName}`)).toBe(false);
});

test("synchronize() resolves cleanly when it observes a lock file already created by the peer", async () => {
  // Scenario: peer arrived first, both wrote a hello,
  // peer won the lock race and created `${peerId}-${myId}-lock.json`. This party
  // observes the peer hello + its own hello + lock file on its next list().
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myId = conn.id;

  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  // Peer arrived first (sorted lower) so the lock name is `${peer}-${my}`.
  const lockName = `${peerId}-${myId}-lock.json`;
  const lockPath = `${conn.path}/${lockName}`;

  // Plant the three files so safeDelete calls have something to remove.
  // Peer hello must be valid JSON so the I5 read gate does not retry to timeout.
  files.set(`${conn.path}/${myHelloName}`, Buffer.alloc(0));
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  files.set(lockPath, Buffer.alloc(0));

  const mtime = Date.now();
  // Initial check (sees only our own newly-written hello mid-flow).
  // Subsequent listings expose the peer hello and the peer-created lock.
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
    { name: lockName, modifyTime: mtime, size: 0 },
  ]);

  await conn.synchronize();

  // Peer arrived first so this party is the initiator (second to arrive).
  expect(conn.handshakeRole).toBe("initiator");
  // The lock-detection branch must label roles with the same convention as
  // the other rendezvous branches: responder=starter, initiator=joiner.
  expect(conn.role).toBe("joiner");
  expect(conn.peerId).toBe(peerId);
  expect(files.has(lockPath)).toBe(false);
  expect(files.has(`${conn.path}/${peerHelloName}`)).toBe(false);
  expect(files.has(`${conn.path}/${myHelloName}`)).toBe(false);
});

// --- synchronize(): lock-detection with arbitrary-string ids -----------------

test("synchronize() lock-detection branch completes rendezvous with arbitrary string ids", async () => {
  // Acceptance criterion: a two-party unit test with arbitrary string ids
  // (not UUIDs) completes the lock handshake and assigns roles deterministically.
  //
  // "Agency A-hello-48.json" < "Agency B-hello-48.json" lexicographically, so
  // "Agency A" arrived first. The lock producer (the winner of the lock race,
  // which is unmodelled here -- we plant the lock directly) creates
  // "Agency A-Agency B-lock.json". This connection is "Agency B" and observes both
  // hellos plus the peer-created lock, triggering the lock-detection branch.
  const myId = "Agency B";
  const peerId = "Agency A";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = myId;

  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  // Peer arrived first (sorts lower) so the lock name is `${peerId}-${myId}`.
  const lockName = `${peerId}-${myId}-lock.json`;
  const lockPath = `${conn.path}/${lockName}`;

  files.set(`${conn.path}/${myHelloName}`, Buffer.alloc(0));
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  files.set(lockPath, Buffer.alloc(0));

  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
    { name: lockName, modifyTime: mtime, size: 0 },
  ]);

  await conn.synchronize();

  // Peer arrived first => this connection is initiator/joiner.
  expect(conn.handshakeRole).toBe("initiator");
  expect(conn.role).toBe("joiner");
  expect(conn.peerId).toBe(peerId);
  expect(files.has(lockPath)).toBe(false);
  expect(files.has(`${conn.path}/${peerHelloName}`)).toBe(false);
  expect(files.has(`${conn.path}/${myHelloName}`)).toBe(false);
});

test("synchronize() lock-detection branch uses filename order (I7), not id order, for prefix-related ids", async () => {
  // Acceptance criterion: with prefix-related ids where filename order and raw
  // id-compare diverge, roles are derived from filename order (I7) and the
  // lock-detection branch does NOT throw.
  //
  // "Agency A-hello-48.json" < "Agency-hello-48.json" because space (U+0020) sorts
  // before "-" (U+002D), so "Agency A" arrives first by filename order. A raw
  // `"Agency" < "Agency A"` id-compare would say "Agency" arrived first,
  // producing the wrong lock name and a false rejection.
  const myId = "Agency";
  const peerId = "Agency A";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = myId;

  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  // "Agency A-hello-48.json" < "Agency-hello-48.json" => peer arrived first.
  // Lock name is `${peerId}-${myId}-lock.json`, matching what the producer wrote.
  const lockName = `${peerId}-${myId}-lock.json`;
  const lockPath = `${conn.path}/${lockName}`;

  files.set(`${conn.path}/${myHelloName}`, Buffer.alloc(0));
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  files.set(lockPath, Buffer.alloc(0));

  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
    { name: lockName, modifyTime: mtime, size: 0 },
  ]);

  // Must not throw "lock does not reference this connection".
  await conn.synchronize();

  expect(conn.handshakeRole).toBe("initiator");
  expect(conn.role).toBe("joiner");
  expect(conn.peerId).toBe(peerId);
  expect(files.has(lockPath)).toBe(false);
});

test("synchronize() lock-detection branch rejects a stale lock from a different id-pair", async () => {
  // Acceptance criterion: a stale -lock.json from a different id-pair, present
  // alongside the current pair's hellos, fails the pair-validation check.
  //
  // The current pair is "Agency B" + "Agency A". A stale lock file
  // "StaleX-StaleY-lock.json" from a prior session of a different pair is present.
  // Reconstruct-and-compare produces "Agency A-Agency B-lock.json" (peer arrived
  // first by filename order), which does not match the stale name.
  const myId = "Agency B";
  const peerId = "Agency A";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = myId;

  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  const staleLockName = "StaleX-StaleY-lock.json";
  const staleLockPath = `${conn.path}/${staleLockName}`;

  files.set(`${conn.path}/${myHelloName}`, Buffer.alloc(0));
  files.set(`${conn.path}/${peerHelloName}`, Buffer.alloc(0));
  files.set(staleLockPath, Buffer.alloc(0));

  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
    { name: staleLockName, modifyTime: mtime, size: 0 },
  ]);

  await expect(conn.synchronize()).rejects.toThrow(
    "lock file does not reference this connection",
  );
});

// --- synchronize(): createExclusive winner retains responsibleFiles --------

test("synchronize() createExclusive winner: leaves own hello and lock name in responsibleFiles so cleanup() can sweep them if peer never arrives", async () => {
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myId = conn.id;
  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  // peerId < myId so the peer "arrived first" by name tiebreak; lock name
  // is `${peerId}-${myId}-lock.json` and is created by THIS connection.
  const lockName = `${peerId}-${myId}-lock.json`;

  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
  ]);
  // Peer hello body so the two-hellos read gate passes before createExclusive.
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  // Default mock createExclusive succeeds (no EEXIST) -- this conn is the
  // lock-race winner.

  await conn.synchronize();

  expect(conn.handshakeRole).toBe("initiator");
  expect(conn.peerId).toBe(peerId);
  // Winner retains its own hello AND the lock name; cleanup() can sweep
  // them later if the loser never arrives.
  const responsible = (conn as unknown as { responsibleFiles: Set<string> })
    .responsibleFiles;
  expect(responsible.has(myHelloName)).toBe(true);
  expect(responsible.has(lockName)).toBe(true);
});

test("synchronize() two-hellos branch: tiebreaker uses UUID order only, ignoring divergent modifyTimes", async () => {
  // Across heterogeneous transports the two parties can observe different --
  // even contradictory -- modifyTimes for the same hello files, because sync
  // tools stamp the transfer time rather than the creation time. Here each
  // side sees ITS OWN hello as earlier, the worst case for a modifyTime
  // tiebreaker: both parties would believe they arrived first, both claim
  // the starter role, and derive different lock names -- a deadlock. The
  // UUID-only tiebreaker must instead agree on roles and a single lock name
  // regardless of modifyTime.
  const idLow = "00000000-0000-4000-8000-000000000001";
  const idHigh = "ffffffff-ffff-4fff-bfff-ffffffffffff";

  // Run one side's synchronize() against a listing in which this side's own
  // hello is the earlier (smaller modifyTime) file. Returns the assigned roles
  // plus the lock name the side derived (captured from createExclusive).
  const runSide = async (
    myId: string,
    peerId: string,
  ): Promise<{
    role: string;
    handshakeRole: string | undefined;
    lockName: string;
  }> => {
    const { client, files } = makeMockClient();
    const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
    conn.id = myId;
    const base = conn.path ?? "";
    const myHelloName = helloName(myId);
    const peerHelloName = helloName(peerId);

    // This side's own hello has the EARLIER timestamp; under a
    // modifyTime tiebreaker that would mark this side as "arrived first".
    stubListing(client, [
      { name: myHelloName, modifyTime: 1000, size: 0 },
      { name: peerHelloName, modifyTime: 5000, size: 0 },
    ]);
    // Peer hello body so the two-hellos read gate passes before createExclusive.
    files.set(`${base}/${peerHelloName}`, LOCK_HELLO_BODY);

    let lockName = "";
    const realCreateExclusive = client.createExclusive.bind(client);
    client.createExclusive = async (path: string) => {
      lockName = path.slice(base.length + 1);
      return realCreateExclusive(path);
    };

    await conn.synchronize();
    return { role: conn.role, handshakeRole: conn.handshakeRole, lockName };
  };

  const low = await runSide(idLow, idHigh);
  const high = await runSide(idHigh, idLow);

  // The smaller UUID is the starter on both sides; modifyTime is ignored even
  // though it pointed the other way for the high-UUID side.
  expect(low.handshakeRole).toBe("responder");
  expect(low.role).toBe("starter");
  expect(high.handshakeRole).toBe("initiator");
  expect(high.role).toBe("joiner");

  // Both sides independently derive the SAME lock name, `${low}-${high}-lock.json`,
  // which is what lets the loser locate and clean up the winner's lock file.
  expect(low.lockName).toBe(`${idLow}-${idHigh}-lock.json`);
  expect(high.lockName).toBe(`${idLow}-${idHigh}-lock.json`);
});

// --- synchronize(): joiner branch (initial list shows one peer hello) -------

test("synchronize() joiner branch: assigns initiator role and writes own hello after deleting peer's", async () => {
  // Initial list returns one peer .hello, triggering the joiner branch
  // (this party arrived second on a previously-empty directory).
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const peerHelloName = helloName(peerId);
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  client.list = async () => [
    { name: peerHelloName, modifyTime: Date.now(), size: 0 },
  ];

  await conn.synchronize();

  expect(conn.handshakeRole).toBe("initiator");
  expect(conn.peerId).toBe(peerId);
  // Peer's hello was deleted; our own hello was written via the sentinel
  // rename, and no `<id>-joining-<n>.json` sentinel is left behind (it became the
  // hello).
  expect(files.has(`${conn.path}/${peerHelloName}`)).toBe(false);
  expect(files.has(`${conn.path}/${helloName(conn.id)}`)).toBe(true);
  expect(files.has(`${conn.path}/${joiningSentinelName(conn.id)}`)).toBe(false);
});

// The peer hello is padded with trailing whitespace, which leaves it valid JSON,
// so only its size decides between the two cases. The mock's list() reports each
// file's real byte length.
test.each([
  ["reads a peer hello listed at", HELLO_MAX_BYTES, true],
  [
    "refuses, before any read, a peer hello listed over",
    HELLO_MAX_BYTES + 1,
    false,
  ],
] as const)(
  "synchronize() joiner branch: %s the control file size cap",
  async (_, helloSize, admitted) => {
    const peerId = "00000000-0000-4000-8000-000000000001";
    const reads: string[] = [];
    const { client, files } = makeMockClient({
      onGet: (path) => reads.push(path),
    });
    const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
    conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
    const body = Buffer.alloc(helloSize, " ");
    LOCK_HELLO_BODY.copy(body);
    const peerHelloPath = `${conn.path}/${helloName(peerId, body)}`;
    files.set(peerHelloPath, body);

    if (admitted) {
      await conn.synchronize();
      expect(reads).toContain(peerHelloPath);
      expect(conn.peerId).toBe(peerId);
    } else {
      await expect(conn.synchronize()).rejects.toBeInstanceOf(
        FrameSizeExceededError,
      );
      expect(reads).not.toContain(peerHelloPath);
      expect(files.has(peerHelloPath)).toBe(true);
    }
  },
);

// --- synchronize(): joiner partial-failure (sentinel) ------------------------

// Helper: stand up a joiner whose initial list shows exactly one peer hello,
// so synchronize() takes the lock-path joiner branch (this party arrived
// second). Returns the live store and the planted peer-hello name.
async function makeJoiner(joinerRecoveryMs?: number): Promise<{
  conn: FileSyncConnection;
  client: FileTransportClient;
  files: Map<string, Buffer>;
  peerId: string;
  peerHelloName: string;
}> {
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    joinerRecoveryMs,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const peerHelloName = helloName(peerId);
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  client.list = async () => [
    { name: peerHelloName, modifyTime: Date.now(), size: 0 },
  ];
  return { conn, client, files, peerId, peerHelloName };
}

test("synchronize() joiner branch: a sentinel put failure leaves the peer hello intact and the connection unsynchronized", async () => {
  // First failure point: the joiner cannot even write its `<id>-joining-<n>.json`
  // sentinel. Because the sentinel is written BEFORE the peer hello is deleted,
  // a failure here cannot strand the peer -- its hello is untouched and no
  // sentinel is committed, so the directory is exactly as the joiner found it.
  const { conn, client, files, peerHelloName } = await makeJoiner();
  client.put = async () => {
    throw new Error("synthetic sentinel put failure");
  };

  await expect(conn.synchronize()).rejects.toThrow(
    "synthetic sentinel put failure",
  );

  expect(files.has(`${conn.path}/${peerHelloName}`)).toBe(true);
  expect(files.has(`${conn.path}/${joiningSentinelName(conn.id)}`)).toBe(false);
  expect(files.has(`${conn.path}/${helloName(conn.id)}`)).toBe(false);
  // Pre-synchronize state, so a retry on this instance is not blocked by the
  // "already synchronized" guard.
  expect(conn.peerId).toBeUndefined();
  expect(conn.handshakeRole).toBeUndefined();
});

test("synchronize() joiner branch: writes the joining sentinel temp-then-rename, never by a put to its name", async () => {
  const { conn, client } = await makeJoiner();
  const joiningPath = `${conn.path}/${joiningSentinelName(conn.id)}`;
  const putPaths: string[] = [];
  const renames: [string, string][] = [];
  const put = client.put.bind(client);
  const rename = client.rename.bind(client);
  client.put = async (src, dest, options) => {
    putPaths.push(dest);
    return put(src, dest, options);
  };
  client.rename = async (from, to) => {
    renames.push([from, to]);
    return rename(from, to);
  };

  await conn.synchronize();

  expect(putPaths).not.toContain(joiningPath);
  const intoSentinel = renames.filter(([, to]) => to === joiningPath);
  expect(intoSentinel).toHaveLength(1);
  expect(putPaths).toContain(intoSentinel[0][0]);
  expect(isHelloTempName(intoSentinel[0][0].split("/").pop()!)).toBe(true);
  await conn.close();
});

test("synchronize() joiner branch: a failure before the peer hello is deleted tracks the sentinel for cleanup()", async () => {
  // Second failure point, still BEFORE the peer hello is deleted: the sentinel
  // was written but delete(peer hello) throws. The peer hello is intact, so the
  // sentinel is the joiner's own residue -- it stays in responsibleFiles and
  // cleanup() sweeps it (taxonomy: joining is in responsibleFiles, swept by
  // cleanup(), until the peer hello is deleted).
  const { conn, client, files, peerHelloName } = await makeJoiner();
  const joiningName = joiningSentinelName(conn.id);
  client.delete = async () => {
    throw new Error("synthetic peer-hello delete failure");
  };

  await expect(conn.synchronize()).rejects.toThrow(
    "synthetic peer-hello delete failure",
  );

  expect(files.has(`${conn.path}/${joiningName}`)).toBe(true);
  expect(files.has(`${conn.path}/${peerHelloName}`)).toBe(true);
  expect(responsibleFilesOf(conn).has(joiningName)).toBe(true);
  await conn.cleanup();
  expect(files.has(`${conn.path}/${joiningName}`)).toBe(false);
});

test("synchronize() joiner branch: a failure after the peer hello is deleted leaves the sentinel as the peer's recovery signal", async () => {
  // Critical failure point: the joiner deleted the peer hello, then the rename
  // of the sentinel to its hello throws. The peer hello is gone, so the sentinel
  // MUST persist as the peer's recovery signal -- it is released from
  // responsibleFiles so a failure-path cleanup() does not sweep it. This is the
  // exact partial-failure window the fix closes: the peer sees the sentinel and
  // recovers within a bounded window instead of polling to the peer timeout.
  const { conn, client, files, peerHelloName } = await makeJoiner();
  const joiningName = joiningSentinelName(conn.id);
  const rename = client.rename.bind(client);
  client.rename = async (from, to) => {
    if (from.endsWith(`/${joiningName}`))
      throw new Error("synthetic sentinel rename failure");
    return rename(from, to);
  };

  await expect(conn.synchronize()).rejects.toThrow(
    "synthetic sentinel rename failure",
  );

  expect(files.has(`${conn.path}/${peerHelloName}`)).toBe(false);
  expect(files.has(`${conn.path}/${joiningName}`)).toBe(true);
  expect(files.has(`${conn.path}/${helloName(conn.id)}`)).toBe(false);
  // Released from responsibleFiles, so the failure-path cleanup() leaves the
  // sentinel in place for the peer to recover from (and for the next run's
  // Phase 0 guard to reject if this process dies).
  expect(responsibleFilesOf(conn).has(joiningName)).toBe(false);
  await conn.cleanup();
  expect(files.has(`${conn.path}/${joiningName}`)).toBe(true);
  // Pre-synchronize state regardless of where the joiner failed.
  expect(conn.peerId).toBeUndefined();
  expect(conn.handshakeRole).toBeUndefined();
});

// --- synchronize(): lock starter peer-side joiner recovery -------------------

test("synchronize() lock starter: completes rendezvous when a mid-arrival joiner recovers", async () => {
  // The peer (arrived first, lock starter) sees the joiner's sentinel for a few
  // polls -- the joiner is mid-arrival, having deleted our hello but not yet
  // renamed its sentinel to its hello -- then the rename lands and the joiner
  // appears as a normal peer hello. The starter must wait through the sentinel
  // and complete, not abort or stall.
  const idB = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const joiningName = joiningSentinelName(idB);
  const peerHelloName = helloName(idB);
  // The joiner's hello body must be readable through the gate once the rename
  // makes it appear under its final name.
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    // First list (preexisting guard) sees an empty directory, so this party
    // becomes the lock starter and writes its hello.
    if (listCallCount === 1) return [];
    // Joiner mid-arrival: only the sentinel is visible (our hello is gone).
    if (listCallCount <= 3)
      return [{ name: joiningName, modifyTime: Date.now(), size: 0 }];
    // Joiner recovered: the rename landed, so the sentinel is now its hello.
    return [{ name: peerHelloName, modifyTime: Date.now(), size: 0 }];
  };

  await conn.synchronize();

  // Arrived first => starter/responder; peer id recovered from the hello name.
  expect(conn.role).toBe("starter");
  expect(conn.handshakeRole).toBe("responder");
  expect(conn.peerId).toBe(idB);
  expect(files.has(`${conn.path}/${peerHelloName}`)).toBe(false);
});

test("synchronize() lock starter: aborts with a distinct transport error within a bounded window when a joiner never completes", async () => {
  // The critical case the fix closes. A joiner deleted our hello and then died
  // before renaming its sentinel to its hello, so the sentinel persists. The
  // peer must report a distinct, terminal error and abort on the bounded
  // recovery window -- NOT poll silently to the full peerTimeoutMs, and NOT a
  // usage error (this is a transport failure, CLI exit 69).
  const idB = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    joinerRecoveryMs: 30,
    timeToLiveMs: 5_000,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const joiningName = joiningSentinelName(idB);
  files.set(`${conn.path}/${joiningName}`, LOCK_HELLO_BODY);
  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    // Empty at entry (this party becomes the starter and writes its hello),
    // then the stuck sentinel forever: our hello gone, the rename never lands.
    if (listCallCount === 1) return [];
    return [{ name: joiningName, modifyTime: Date.now(), size: 0 }];
  };

  const start = Date.now();
  const err = await conn.synchronize().catch((e: unknown) => e);
  const elapsed = Date.now() - start;

  expect(err).toBeInstanceOf(Error);
  // Distinct, actionable message -- not the generic "synchronization has timed
  // out" the full peerTimeoutMs path produces.
  expect((err as Error).message).toMatch(
    /did not complete within the recovery window/,
  );
  // Describes the mid-arrival failure without pinning it to a single step (the
  // crash can be on either side of the joiner's delete).
  expect((err as Error).message).toMatch(
    /failed after announcing its arrival but before writing its hello/,
  );
  expect((err as Error).message).toMatch(/^The partner began arriving/);
  // Transport failure (CLI exit 69), not a usage error (exit 64).
  expect(err).not.toBeInstanceOf(UsageError);
  // Bounded by the recovery window, far below the 5 s TTL.
  expect(elapsed).toBeLessThan(2_000);
  // The peer never owned the sentinel, so its outer-catch sweep leaves it on
  // disk for the next run's Phase 0 guard rather than masking the crash.
  expect(files.has(`${conn.path}/${joiningName}`)).toBe(true);
  // Instance is reset, not wedged: a retry is not blocked.
  expect(conn.peerId).toBeUndefined();
  expect(conn.handshakeRole).toBeUndefined();
});

test("synchronize() lock starter: aborts on a stuck sentinel even while its own hello is still present (state a)", async () => {
  // State (a) of the joiner's sequence: it has written its sentinel (put) but
  // not yet deleted this party's hello, so the starter's own hello and the
  // sentinel are visible together (otherFiles === 0, theseFiles === 1,
  // joiningFiles === 1). The recovery branch is gated only on the sentinel, not
  // on whether our hello is gone, so the bounded-window abort must still fire
  // here -- and the message must NOT claim the joiner already deleted our hello,
  // because it may have crashed before that step.
  const idB = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    joinerRecoveryMs: 30,
    timeToLiveMs: 5_000,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myHello = helloName(conn.id);
  const joiningName = joiningSentinelName(idB);
  files.set(`${conn.path}/${joiningName}`, LOCK_HELLO_BODY);
  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    if (listCallCount === 1) return []; // preexisting guard: empty
    // Our own hello is still present (the joiner has not deleted it yet) and the
    // joiner's sentinel sits beside it, never resolving to a hello.
    return [
      { name: myHello, modifyTime: Date.now(), size: 0 },
      { name: joiningName, modifyTime: Date.now(), size: 0 },
    ];
  };

  const start = Date.now();
  const err = await conn.synchronize().catch((e: unknown) => e);
  const elapsed = Date.now() - start;

  expect(err).toBeInstanceOf(Error);
  // Transport failure (exit 69), not a usage error.
  expect(err).not.toBeInstanceOf(UsageError);
  expect((err as Error).message).toMatch(
    /did not complete within the recovery window/,
  );
  // Does NOT assert the delete already happened, since in state (a)
  // it has not. The reworded message brackets both sub-windows.
  expect((err as Error).message).toMatch(
    /failed after announcing its arrival but before writing its hello/,
  );
  expect((err as Error).message).toMatch(/^The partner began arriving/);
  // Bounded by the recovery window, far below the 5 s TTL.
  expect(elapsed).toBeLessThan(2_000);
});

test("synchronize() lock starter: a sentinel visible when the TTL expires yields the stuck-joiner error, not a bare timeout", async () => {
  // The recovery window (joinerRecoveryMs) is independent of the outer TTL
  // (peerTimeoutMs). If a sentinel first appears with less than joinerRecoveryMs
  // left on the TTL, the poll loop exits before the recovery check can fire.
  // Here joinerRecoveryMs (10 s) far exceeds the TTL (150 ms), so the recovery
  // check never fires and the loop exits via the TTL while the sentinel is still
  // tracked. The fallback must still report the actionable stuck-joiner cause,
  // not the generic partner-never-arrived sentence.
  const idB = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    joinerRecoveryMs: 10_000,
    timeToLiveMs: 150,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const joiningName = joiningSentinelName(idB);
  files.set(`${conn.path}/${joiningName}`, LOCK_HELLO_BODY);
  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    if (listCallCount === 1) return []; // preexisting guard: empty
    return [{ name: joiningName, modifyTime: Date.now(), size: 0 }];
  };

  const err = await conn.synchronize().catch((e: unknown) => e);

  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(UsageError);
  // Names the stuck sentinel and the mid-arrival failure like the bounded-window
  // abort, but via the TTL fallback ("the exchange timed out before it
  // completed" rather than "within the recovery window").
  expect((err as Error).message).toMatch(/^The partner began arriving/);
  expect(sanitizeErrorForDisplay(err)).toContain(joiningName);
  expect((err as Error).message).toMatch(
    /the exchange timed out before it completed/,
  );
  expect((err as Error).message).not.toMatch(/Your partner did not arrive/);
  // Not a peer-wait timeout either: the peer did arrive and then stalled, and
  // this error already has its own diagnosis and next step, so a consumer
  // must not layer a second, contradicting likely cause onto it.
  expect(isPeerWaitTimeout(err)).toBe(false);
});

// The sentinel's name contains a peer id recovered from a partner-written
// filename under no charset bound, and both stuck-joiner errors put the whole
// diagnosis and "Retry the exchange." BEHIND it in one link. Redacting the name
// where it is interpolated is what keeps the next step reachable.
test("synchronize() lock starter: a private-key-shaped sentinel name does not take the stuck-joiner diagnosis", async () => {
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    joinerRecoveryMs: 10_000,
    timeToLiveMs: 150,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const joiningName = joiningSentinelName("-----BEGIN RSA PRIVATE KEY-----");
  files.set(`${conn.path}/${joiningName}`, LOCK_HELLO_BODY);
  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    if (listCallCount === 1) return [];
    return [{ name: joiningName, modifyTime: Date.now(), size: 0 }];
  };

  const err = await conn.synchronize().catch((e: unknown) => e);

  const rendered = sanitizeErrorForDisplay(err);
  expect(rendered).toContain("[redacted private key]");
  expect(rendered).toMatch(/the exchange timed out before it completed/);
  expect(rendered).toMatch(
    /failed after announcing its arrival but before writing its hello/,
  );
  expect(rendered).toContain("Retry the exchange.");
});

test("synchronize() lock starter: a sentinel that vanishes and reappears gets a fresh recovery window", async () => {
  // The empty-poll reset of joiningSeenAt/joiningSeenName times a reappearing
  // sentinel from its REappearance, not its first sighting. Without the reset,
  // the reappearing sentinel would inherit the now-elapsed timestamp and abort
  // immediately. The gap of empty polls advances real time past the 50 ms
  // window, so the regression is observable: with the reset the rendezvous
  // completes; without it, it would reject on reappearance.
  const idB = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    joinerRecoveryMs: 50,
    timeToLiveMs: 5_000,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const joiningName = joiningSentinelName(idB);
  const peerHelloName = helloName(idB);
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    if (listCallCount === 1) return []; // preexisting guard: empty
    // Sentinel appears once (poll 2), vanishes for several polls (long enough
    // that a stale timestamp would be past the 50 ms window), then returns.
    if (listCallCount === 2)
      return [{ name: joiningName, modifyTime: Date.now(), size: 0 }];
    if (listCallCount <= 9) return []; // vanished -> joiningSeenAt reset
    if (listCallCount === 10)
      return [{ name: joiningName, modifyTime: Date.now(), size: 0 }];
    // The fresh-windowed joiner then completes its rename.
    return [{ name: peerHelloName, modifyTime: Date.now(), size: 0 }];
  };

  // With the reset this completes; without it, it would reject on reappearance.
  await conn.synchronize();
  expect(conn.role).toBe("starter");
  expect(conn.peerId).toBe(idB);
});

test("synchronize() lock starter: a different-id sentinel replacing an earlier one completes with the second joiner", async () => {
  // The joiningSeenName !== joiningName arm restarts the recovery window when a
  // sentinel from a different id replaces an earlier one (a second joiner taking
  // over). This pins the functional outcome: the starter completes against
  // whichever joiner ultimately writes its hello, even after seeing a
  // different sentinel first. (The sub-poll timing of the restart is covered by
  // reasoning, not asserted: A directly replaced by B has no empty poll between,
  // so the restart's effect is a single poll interval, below real-timer
  // resolution.) joinerRecoveryMs is large so no abort fires during the swap.
  const idB = "00000000-0000-4000-8000-000000000001";
  const idC = "00000000-0000-4000-8000-000000000002";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    joinerRecoveryMs: 10_000,
    timeToLiveMs: 5_000,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const sentinelB = joiningSentinelName(idB);
  const sentinelC = joiningSentinelName(idC);
  const helloC = helloName(idC);
  files.set(`${conn.path}/${helloC}`, LOCK_HELLO_BODY);
  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    if (listCallCount === 1) return []; // preexisting guard: empty
    if (listCallCount === 2)
      return [{ name: sentinelB, modifyTime: Date.now(), size: 0 }];
    if (listCallCount <= 4)
      return [{ name: sentinelC, modifyTime: Date.now(), size: 0 }];
    // The second joiner (idC) completes its rename.
    return [{ name: helloC, modifyTime: Date.now(), size: 0 }];
  };

  await conn.synchronize();
  expect(conn.role).toBe("starter");
  expect(conn.peerId).toBe(idC);
});

test("synchronize() lock starter: TTL expiry with no joiner produces the partner-never-arrived sentence", async () => {
  // The lock-path TTL fallback when no peer hello and no sentinel were ever
  // seen: the lone starter polled until the TTL. Pins the exact catalog
  // sentence, with no role tag, and that this is a transport failure, not a
  // usage error. The sentence is reached only when no sentinel was tracked at
  // exit, so this complements the stuck-joiner-at-TTL test above.
  const { client } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    timeToLiveMs: 80,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  client.list = async () => [];

  const err = await conn.synchronize().catch((e: unknown) => e);
  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(UsageError);
  expect((err as Error).message).toBe(
    "Your partner did not arrive in the shared folder in the time this run waited.",
  );
  // Tagged as a peer-wait timeout so a consumer that also knows the run swept
  // the shared folder at entry can offer that as the likely cause.
  expect(isPeerWaitTimeout(err)).toBe(true);
});

test("synchronize() lock starter: a bare -joining-<n>.json injected mid-rendezvous does not trigger the joiner-recovery stall", async () => {
  // A `-joining-<n>.json` (empty recovered id) appearing after entry must NOT be
  // treated as a real joiner mid-arrival: the lock starter must keep polling and
  // hit the bare TTL timeout, never the bounded joiner-recovery (joinerRecoveryMs)
  // abort. Were the empty-id sentinel adopted, an injected file would force the
  // ~30 s starter stall its joinerRecoveryMs path induces. joinerRecoveryMs (30)
  // is far below the TTL (150) so a regression that adopted it would abort early
  // with the distinct stuck-joiner message instead of the bare timeout asserted
  // here.
  const { client } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    joinerRecoveryMs: 30,
    timeToLiveMs: 150,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const bareJoining = joiningSentinelName("");
  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    if (listCallCount === 1) return []; // entry: clean, this party is the starter
    // After entry, only the empty-id sentinel beside our own hello. A real
    // joiner never appears.
    return [
      { name: helloName(conn.id), modifyTime: Date.now(), size: 0 },
      { name: bareJoining, modifyTime: Date.now(), size: 0 },
    ];
  };

  const err = await conn.synchronize().catch((e: unknown) => e);
  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(UsageError);
  // The bare timeout, proving the empty-id sentinel never started the recovery
  // window: the stuck-joiner path produces a different, distinct message.
  expect((err as Error).message).toBe(
    "Your partner did not arrive in the shared folder in the time this run waited.",
  );
  expect((err as Error).message).not.toMatch(/recovery window/);
  expect((err as Error).message).not.toMatch(/began arriving/);
});

test("synchronize() lock starter: a bare -hello-<n>.json injected mid-rendezvous is ignored and rendezvous completes with the real joiner", async () => {
  // A `-hello-<n>.json` (empty recovered id) appearing after entry, alongside the
  // real joiner's hello, must not be counted as a peer hello: the lock starter's
  // otherFiles scan must see exactly the one real hello and complete the
  // rendezvous, recovering the real (non-empty) peer id. Were the empty-id hello
  // counted, otherFiles would hold two hellos and the >1 guard would abort with
  // "more than one peer hello" -- a planted file derailing a legitimate exchange.
  const joinerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    timeToLiveMs: 2_000,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const joinerHello = helloName(joinerId);
  // The joiner's hello body must read through the gate before the lock race.
  files.set(`${conn.path}/${joinerHello}`, LOCK_HELLO_BODY);
  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    if (listCallCount === 1) return []; // entry: clean, this party is the starter
    // After entry: our own hello, the real joiner's hello, and an injected bare
    // `-hello-<n>.json`. Only the real joiner is a peer hello.
    return [
      { name: helloName(conn.id), modifyTime: Date.now(), size: 0 },
      { name: joinerHello, modifyTime: Date.now(), size: 0 },
      { name: helloName(""), modifyTime: Date.now(), size: 0 },
    ];
  };

  await conn.synchronize();

  // Completed against the real joiner; the empty-id hello was never adopted.
  expect(conn.peerId).toBe(joinerId);
});

test("synchronize() lockless mode: a bare -hello-<n>.json injected mid-rendezvous is ignored and the barrier completes with the real peer", async () => {
  // The lockless counterpart: a `-hello-<n>.json` (empty recovered id) appearing in
  // the ack-handshake barrier alongside the real peer's hello must not be counted
  // as a peer hello. The barrier must ack and complete against the real peer,
  // never committing peerId="". Were the empty-id hello counted, the barrier's
  // own >1 guard would abort with "more than one peer hello".
  const peerId = "00000000-0000-4000-8000-000000000001";
  const myId = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const { client, files } = makeMockClient();
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 2_000),
    verbose: -1,
    locklessRendezvous: true,
  });
  conn.id = myId;
  conn.connected = true;
  conn.path = "/shared";

  const locklessHelloBody = helloBodyFor({
    locklessRendezvous: true,
    retainFiles: false,
  });
  const peerHello = helloName(peerId, locklessHelloBody);
  files.set(`/shared/${peerHello}`, locklessHelloBody);
  // The peer's ack of THIS party's hello:
  // `${peerId}-${myId}-hello-<n>-ack.json`.
  const peerAck = helloAckName(peerId, myId, locklessHelloBody);

  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    if (listCallCount === 1) return []; // entry: clean, write own hello and enter the barrier
    const base = [
      {
        name: helloName(myId, locklessHelloBody),
        modifyTime: Date.now(),
        size: 0,
      },
      { name: peerHello, modifyTime: Date.now(), size: 0 },
      {
        name: helloName("", locklessHelloBody),
        modifyTime: Date.now(),
        size: 0,
      },
    ];
    // From the second barrier listing on, the peer's ack of our hello is visible,
    // so the barrier completes (the first barrier pass writes our ack and loops).
    if (listCallCount >= 3)
      base.push({ name: peerAck, modifyTime: Date.now(), size: 0 });
    return base;
  };

  await conn.synchronize();

  // Completed against the real peer; the empty-id hello was never adopted.
  expect(conn.peerId).toBe(peerId);
});

test("synchronize() lock starter: a peer hello alongside a foreign-id joining sentinel is a UsageError", async () => {
  // Three-party contamination: a legitimate peer hello (idB) and a joining
  // sentinel from a different id (idC) are visible together. A sentinel whose
  // id matches no peer hello cannot be the peer we are completing against, so
  // it is rejected as a usage error (exit 64) -- like a second peer hello or
  // lock -- rather than silently ignored.
  const idB = "00000000-0000-4000-8000-000000000001";
  const idC = "00000000-0000-4000-8000-000000000002";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const peerHelloName = helloName(idB);
  const foreignSentinel = joiningSentinelName(idC);
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  files.set(`${conn.path}/${foreignSentinel}`, LOCK_HELLO_BODY);
  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    if (listCallCount === 1) return []; // preexisting guard: empty
    return [
      { name: peerHelloName, modifyTime: Date.now(), size: 0 },
      { name: foreignSentinel, modifyTime: Date.now(), size: 0 },
    ];
  };

  const err = await conn.synchronize().catch((e: unknown) => e);
  expect(err).toBeInstanceOf(UsageError);
  expect(sanitizeErrorForDisplay(err)).toContain(foreignSentinel);
  expect((err as Error).message).toMatch(/matches no peer hello/);
});

test("synchronize() lock starter: a peer hello alongside the peer's own same-id sentinel completes (transient rename tolerated)", async () => {
  // On a sync-mediated transport the joiner's rename can momentarily expose
  // both `<idB>-joining-<n>.json` and `<idB>-hello-<n>.json`. That same-id sentinel is
  // the peer we are completing against, not contamination, so the starter must
  // tolerate it and finish the rendezvous rather than throw a foreign-sentinel
  // usage error.
  const idB = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const peerHelloName = helloName(idB);
  const sameSentinel = joiningSentinelName(idB);
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  files.set(`${conn.path}/${sameSentinel}`, LOCK_HELLO_BODY);
  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    if (listCallCount === 1) return []; // preexisting guard: empty
    // Both names visible together: the joiner's rename is mid-propagation.
    return [
      { name: peerHelloName, modifyTime: Date.now(), size: 0 },
      { name: sameSentinel, modifyTime: Date.now(), size: 0 },
    ];
  };

  await conn.synchronize();

  // Rendezvous completes against the peer despite the lingering same-id
  // sentinel; the starter consumed the peer hello.
  expect(conn.role).toBe("starter");
  expect(conn.peerId).toBe(idB);
  expect(files.has(`${conn.path}/${peerHelloName}`)).toBe(false);
});

test("synchronize() preexisting-file guard rejects a leftover joining sentinel at startup", async () => {
  // A `<id>-joining-<n>.json` left by a crashed prior session is rejected by the
  // strict-empty entry rule (I0) exactly like any other non-peer-hello file --
  // the sentinel needs no per-type screening (it is "anything else"). This is a
  // usage error (CLI exit 64), and the guard does not delete the stale file.
  const staleId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const staleName = joiningSentinelName(staleId);
  files.set(`${conn.path}/${staleName}`, LOCK_HELLO_BODY);
  client.list = async () => [
    { name: staleName, modifyTime: Date.now(), size: 0 },
  ];

  const err = await conn.synchronize().catch((e: unknown) => e);

  expect(err).toBeInstanceOf(UsageError);
  // The name is what the operator acts on, so it is asserted where they read
  // it: the display boundary truncates each cause-chain link.
  expect(sanitizeErrorForDisplay(err)).toContain(staleName);
  // Not swept by the guard: the operator clears the directory after confirming
  // no live session is using it.
  expect(files.has(`${conn.path}/${staleName}`)).toBe(true);
});

// --- synchronize(): unconditional hello rename --------------------------------

test("synchronize() lock path writes hello as <id>-hello-<n>.json and self-hello detection still works", async () => {
  // Regression guard: the unconditional hello rename must not break the
  // self-hello filter inside waitForPeer (the pair of checks that prevents a
  // party from treating its own hello as the peer's).
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myId = conn.id;
  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);

  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
  ]);
  // Peer hello body so the two-hellos read gate passes before createExclusive.
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);

  await conn.synchronize();

  expect(conn.peerId).toBe(peerId);
  expect(conn.handshakeRole).toBe("initiator");
  const helloInStore = [...files.keys()].find((p) =>
    p.endsWith(`/${myHelloName}`),
  );
  expect(helloInStore).toBeDefined();
});

// --- synchronize(): id length -------------------------------------------------

test("peerIdLengthRefusal admits ids whose derived names fit in 255 bytes and refuses one byte more", () => {
  const self = "0".repeat(36);
  expect(peerIdLengthRefusal(self, "p".repeat(176))).toBeUndefined();
  expect(peerIdLengthRefusal("p".repeat(176), self)).toBeUndefined();
  const refusal = peerIdLengthRefusal(self, "p".repeat(177));
  expect(refusal).toBeInstanceOf(UsageError);
  expect(refusal!.message).toContain("256 bytes");
  // Multi-byte characters count in bytes, not characters.
  const twoByteChar = String.fromCharCode(0xe9);
  expect(peerIdLengthRefusal(self, twoByteChar.repeat(89))).toBeInstanceOf(
    UsageError,
  );
});

const shortId = "0".repeat(36);
const longId = "p".repeat(200);
for (const mode of [
  {
    name: "retain",
    opts: {
      locklessRendezvous: true,
      retainFiles: true,
      timestampInFilename: true,
    },
  },
  { name: "lock", opts: {} },
]) {
  for (const arrival of [
    { name: "together", first: undefined },
    { name: "long id first", first: longId },
    { name: "short id first", first: shortId },
  ]) {
    test(`synchronize() (${mode.name}, ${arrival.name}) refuses a partner id too long for the names derived from it, on both sides`, async () => {
      const { connA, connB, files } = makeRendezvousPair(
        shortId,
        mode.opts,
        longId,
        mode.opts,
        { timeToLiveMs: 5_000, pollingFrequency: 10 },
      );
      const [first, second] =
        arrival.first === longId ? [connB, connA] : [connA, connB];
      const firstHello = helloName(
        first.id,
        helloBodyFor({
          locklessRendezvous: mode.opts.locklessRendezvous ?? false,
          retainFiles: mode.opts.retainFiles ?? false,
        }),
      );
      const firstRun = first.synchronize();
      if (arrival.first !== undefined)
        await vi.waitFor(() =>
          expect(files.has(`${first.path}/${firstHello}`)).toBe(true),
        );
      const results = await Promise.allSettled([
        firstRun,
        second.synchronize(),
      ]);
      const refusals = results.filter(
        (r) =>
          r.status === "rejected" &&
          r.reason instanceof UsageError &&
          (r.reason as Error).message.includes("ids are too long together"),
      );
      expect(refusals.length).toBe(2);
      await Promise.all([connA.close(), connB.close()]);
    });
  }
}

// --- synchronize(): lockless mode ---------------------------------------------

test("synchronize() lockless mode role assignment matches the lexicographic rule for the same id pair as the lock path", async () => {
  // Role must be determined by lexicographic id order regardless of arrival
  // timing. The throwing delete/createExclusive is robustness scaffolding --
  // the ack-handshake barrier must complete rendezvous even under the most
  // extreme constraint -- while real lockless transports support delete.
  const idA = "00000000-0000-4000-8000-000000000001";
  const idB = "ffffffff-ffff-4fff-bfff-ffffffffffff";

  const { connA, connB } = makeRendezvousPair(
    idA,
    { locklessRendezvous: true },
    idB,
    { locklessRendezvous: true },
    {
      client: { deleteBehavior: "throw", createExclusiveBehavior: "throw" },
      timeToLiveMs: 5_000,
      pollingFrequency: 10,
    },
  );

  await Promise.all([connA.synchronize(), connB.synchronize()]);

  // idA < idB: A arrived "first" by lexicographic order.
  expect(connA.handshakeRole).toBe("responder");
  expect(connA.role).toBe("starter");
  expect(connB.handshakeRole).toBe("initiator");
  expect(connB.role).toBe("joiner");
});

test("synchronize() lockless mode joiner fast-path is skipped; lockless barrier is entered even with peer hello already present", async () => {
  // The throwing delete proves the joiner fast-path (which calls delete) is
  // not taken in lockless mode; the no-op safeDelete is scaffolding only --
  // real lockless transports support delete.
  //
  // When locklessRendezvous is set and a party's entry list() (or barrier
  // loop) finds the peer's hello, it must not take the joiner shortcut
  // (unsupported delete on a lockless transport) but instead write its own
  // hello and enter the lockless ack-handshake barrier.
  //
  // Both parties start against an empty directory and run concurrently, so
  // the slower-to-list party sees the peer hello already present, exercising
  // that path. A's hello is not pre-planted: a party's own hello never
  // predates its own synchronize() call.
  const idA = "00000000-0000-4000-8000-000000000001";
  const idB = "ffffffff-ffff-4fff-bfff-ffffffffffff";

  let deleteCalled = false;
  const { connA, connB, files } = makeRendezvousPair(
    idA,
    { locklessRendezvous: true },
    idB,
    { locklessRendezvous: true },
    {
      client: {
        deleteBehavior: "throw",
        createExclusiveBehavior: "throw",
        onDelete: () => {
          deleteCalled = true;
        },
      },
      timeToLiveMs: 5_000,
      pollingFrequency: 10,
    },
  );

  // Run A and B concurrently against the empty directory: each writes its own
  // hello and enters the lockless barrier, and the slower-to-list party sees
  // the peer hello already present.
  await Promise.all([connA.synchronize(), connB.synchronize()]);

  // Neither party should have called delete (unsupported on lockless transport).
  expect(deleteCalled).toBe(false);
  expect(connA.peerId).toBe(idB);
  expect(connB.peerId).toBe(idA);
  // Lockless never deletes a hello: both remain in the directory.
  expect(files.has(`/test/${helloName(idA, LOCKLESS_HELLO_BODY)}`)).toBe(true);
  expect(files.has(`/test/${helloName(idB, LOCKLESS_HELLO_BODY)}`)).toBe(true);
});

test("synchronize() lockless timeout message has no role prefix", async () => {
  // The lockless-barrier timeout fires while the role is indeterminate
  // (it can occur after the peer hello was seen and acked, where filename order
  // may make this party the joiner), so the message has no [role] prefix --
  // unlike the lock TTL fallback, which is reachable only as the lone starter.
  // Pins the exact catalog sentence; with no config opened the channel and
  // the budget are unknown, so the sentence names neither.
  const { client } = makeMockClient();
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 80),
    verbose: -1,
    locklessRendezvous: true,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  conn.connected = true;
  conn.path = "/test";
  client.list = async () => []; // never a peer hello: barrier loops to the TTL

  const err = await conn.synchronize().catch((e: unknown) => e);
  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(UsageError);
  expect((err as Error).message).toBe(
    "Your partner did not arrive in the time this run waited.",
  );
  // Tagged as a peer-wait timeout so a consumer that also knows the run swept
  // the shared folder at entry can offer that as the likely cause.
  expect(isPeerWaitTimeout(err)).toBe(true);
});

test("synchronize() lockless mode throws when more than one peer hello is detected during the poll loop", async () => {
  // Regression guard for the lockless loop's multi-peer-hello guard: mirrors
  // the lock path's otherFiles.length > 1 check and catches a third party
  // that slipped in after the initial synchronize() guard.
  const { client } = makeMockClient();
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    locklessRendezvous: true,
  });
  conn.id = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  conn.connected = true;
  conn.path = "/test";

  const peerId1 = "00000000-0000-4000-8000-000000000001";
  const peerId2 = "00000000-0000-4000-8000-000000000002";
  // Second call (inside waitForPeer): two peer hellos are present.
  stubListing(client, [
    {
      name: helloName(conn.id, LOCKLESS_HELLO_BODY),
      modifyTime: 0,
      size: 0,
    },
    {
      name: helloName(peerId1, LOCKLESS_HELLO_BODY),
      modifyTime: 0,
      size: 0,
    },
    {
      name: helloName(peerId2, LOCKLESS_HELLO_BODY),
      modifyTime: 0,
      size: 0,
    },
  ]);

  await expect(conn.synchronize()).rejects.toThrow(/more than one peer hello/);
});

// --- peerId: prefix-at-dash guard --------------------------------------------

test("synchronize() joiner branch rejects a prefix-at-dash id pair", async () => {
  // "site-2".startsWith("site-") is true, so the pair is rejected.
  const myId = "site-2";
  const peerId = "site";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = myId;

  const peerHelloName = helloName(peerId);
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  client.list = async () => [
    { name: peerHelloName, modifyTime: Date.now(), size: 0 },
  ];

  const err = await conn.synchronize().catch((e: unknown) => e);
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).message).toContain("are too alike");
  // Connection must stay unsynchronized so a retry is not blocked.
  expect(conn.peerId).toBeUndefined();
  // Refused before the joiner deletes anything: the partner's hello stays,
  // and ours is written beside it so the partner refuses on reading it.
  expect(files.has(`${conn.path}/${peerHelloName}`)).toBe(true);
  expect(files.has(`${conn.path}/${helloName(myId)}`)).toBe(true);
});

test("synchronize() lock-detection branch rejects a prefix-at-dash id pair", async () => {
  // "site-2-hello-48.json" < "site-hello-48.json" (because '2' < 'h'), so myId
  // ("site-2") arrived first; lock name is "site-2-site-lock.json".
  const myId = "site-2";
  const peerId = "site";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = myId;

  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  const lockName = `${myId}-${peerId}-lock.json`;
  const lockPath = `${conn.path}/${lockName}`;

  files.set(`${conn.path}/${myHelloName}`, Buffer.alloc(0));
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  files.set(lockPath, Buffer.alloc(0));

  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
    { name: lockName, modifyTime: mtime, size: 0 },
  ]);

  await expect(conn.synchronize()).rejects.toThrow("are too alike");
  // peerId must be reset so a retry is not blocked by "already synchronized".
  expect(conn.peerId).toBeUndefined();
});

test("synchronize() joiner branch accepts shared-prefix ids that are not prefix-at-dash", async () => {
  // "agency-a" and "agency-b" share the "agency" prefix but neither is the
  // other extended by "-", so the pair is valid.
  const myId = "agency-b";
  const peerId = "agency-a";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = myId;

  const peerHelloName = helloName(peerId);
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  client.list = async () => [
    { name: peerHelloName, modifyTime: Date.now(), size: 0 },
  ];

  await conn.synchronize();
  expect(conn.peerId).toBe(peerId);
});

test("synchronize() joiner branch accepts space-containing ids", async () => {
  const myId = "Agency B";
  const peerId = "Agency A";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = myId;

  const peerHelloName = helloName(peerId);
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  client.list = async () => [
    { name: peerHelloName, modifyTime: Date.now(), size: 0 },
  ];

  await conn.synchronize();
  expect(conn.peerId).toBe(peerId);
});

test("synchronize() throws UsageError for multiple concurrent sessions detected in lock-race path", async () => {
  // Trigger the "more than one peer hello" guard inside waitForPeer(). The
  // initial list() returns empty (passes the preexisting check); subsequent
  // calls return our own hello plus two peer hellos, simulating a third party
  // joining the same directory mid-rendezvous.
  const { client } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  const myHello = helloName(conn.id);
  stubListing(client, [
    { name: myHello, modifyTime: 0, size: 0 },
    { name: helloName("peer-aaa"), modifyTime: 0, size: 0 },
    { name: helloName("peer-bbb"), modifyTime: 0, size: 0 },
  ]);
  // The hello write must succeed (put then rename, neither reflected into the
  // store the stubbed list() above bypasses); delete/safeDelete are no-ops.
  client.put = async () => {};
  client.rename = async () => {};
  client.safeDelete = async () => {};
  await expect(conn.synchronize()).rejects.toBeInstanceOf(UsageError);
});

test("synchronize() throws UsageError for more than one joining sentinel in the lock-race path", async () => {
  // Parity with the multi-peer-hello guard for the new control file. Exactly
  // one sentinel is the only valid mid-arrival state (one joiner, one starter,
  // and the starter writes no sentinel), so two simultaneous sentinels are
  // directory contamination from a third party and must be rejected the same
  // way -- not silently timed against joiningFiles[0]. The initial list() is
  // empty (passes the preexisting check); subsequent calls return our own hello
  // plus two distinct sentinels, so otherFiles is empty and the joiningFiles
  // guard fires.
  const { client } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  const myHello = helloName(conn.id);
  stubListing(client, [
    { name: myHello, modifyTime: 0, size: 0 },
    { name: joiningSentinelName("peer-aaa"), modifyTime: 0, size: 0 },
    { name: joiningSentinelName("peer-bbb"), modifyTime: 0, size: 0 },
  ]);
  // The hello write must succeed (put then rename, neither reflected into the
  // store the stubbed list() above bypasses).
  client.put = async () => {};
  client.rename = async () => {};
  client.safeDelete = async () => {};
  const err = await conn.synchronize().catch((e: unknown) => e);
  expect(err).toBeInstanceOf(UsageError);
  expect((err as Error).message).toMatch(/more than one joining sentinel/);
});

test.each([
  {
    refusal: "more than one peer hello, lockless",
    lockless: true,
    listings: [["me", "peer-a", "peer-b"]],
    says: "more than one peer hello file",
  },
  {
    refusal: "a peer hello that changed, lockless",
    lockless: true,
    listings: [
      ["me", "peer-a"],
      ["me", "peer-b"],
    ],
    says: "the peer hello changed during the rendezvous",
  },
  {
    refusal: "more than one peer hello, lock path",
    lockless: false,
    listings: [["me", "peer-a", "peer-b"]],
    says: "more than one peer hello file",
  },
  {
    refusal: "more than one joining sentinel",
    lockless: false,
    joining: true,
    listings: [["me", "peer-a", "peer-b"]],
    says: "more than one joining sentinel",
  },
  {
    refusal: "more than one hello of this party",
    lockless: false,
    listings: [["me", "me", "peer-a"]],
    says: "more than one self hello file",
  },
])(
  "synchronize(): $refusal is shown whole ahead of a folder past the link budget",
  async ({ lockless, joining, listings, says }) => {
    const { client, files } = makeMockClient();
    const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
    conn.options.locklessRendezvous = lockless;
    conn.id = "me";
    conn.path = `/${"\u0001".repeat(COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH)}`;
    const body = lockless ? LOCKLESS_HELLO_BODY : LOCK_HELLO_BODY;
    const named = (id: string): string =>
      joining && id !== "me" ? joiningSentinelName(id) : helloName(id, body);
    for (const id of ["peer-a", "peer-b"])
      files.set(`${conn.path}/${named(id)}`, body);
    let listing = 0;
    client.list = async () => {
      const ids = listings[Math.min(listing, listings.length) - 1] ?? [];
      listing++;
      return ids.map((id) => ({
        name: named(id),
        modifyTime: 0,
        size: body.length,
      }));
    };

    const err = await conn.synchronize().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(UsageError);
    const links = sanitizeErrorForDisplay(err).split("\ncaused by: ");
    expect(links).toHaveLength(2);
    expect(links[0]).toBe(
      `${says} - are there other sessions using this path?`,
    );
    expect(links[1]).toMatch(/^shared folder: \/\\x01/);
  },
);

test("synchronize() transport failure is not a UsageError", async () => {
  // A rejected list() (e.g. SFTP connection lost) is a transport failure and
  // must NOT be identified as a UsageError.
  const { client } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  client.list = async () => {
    throw new Error("SFTP connection lost");
  };
  const err = await conn.synchronize().catch((e: unknown) => e);
  expect(err).not.toBeInstanceOf(UsageError);
  expect(err).toBeInstanceOf(Error);
});

// --- control file envelope: round-trip, partial-sync gate, malformed body -----

test("synchronize() lockless mode: round-trip hello body and zero-length ack markers", async () => {
  // Both parties write a hello containing the bilateral-flag envelope and a
  // zero-length ack marker named after the peer hello they acknowledge. The
  // hello is read through the gate; the ack is matched by name existence only.
  const idA = "00000000-0000-4000-8000-000000000001";
  const idB = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  // Throwing createExclusive forces the lockless ack-handshake barrier instead
  // of the lock/EEXIST fast-path; delete stays real (baseline).
  const { connA, connB, files } = makeRendezvousPair(
    idA,
    { locklessRendezvous: true },
    idB,
    { locklessRendezvous: true },
    {
      client: { createExclusiveBehavior: "throw" },
      timeToLiveMs: 5_000,
      pollingFrequency: 10,
    },
  );

  await Promise.all([connA.synchronize(), connB.synchronize()]);

  for (const id of [idA, idB]) {
    const helloBody = JSON.parse(
      files.get(`/test/${helloName(id, LOCKLESS_HELLO_BODY)}`)!.toString(),
    );
    expect(helloBody).toMatchObject({
      locklessRendezvous: true,
      retainFiles: false,
    });
  }
  // A acked B's hello; B acked A's hello. Each marker is named after the
  // acknowledged hello and is zero bytes (no envelope body).
  const ackAofB = files.get(
    `/test/${helloAckName(idA, idB, LOCKLESS_HELLO_BODY)}`,
  );
  expect(ackAofB).toBeDefined();
  expect(ackAofB!.length).toBe(0);
  const ackBofA = files.get(
    `/test/${helloAckName(idB, idA, LOCKLESS_HELLO_BODY)}`,
  );
  expect(ackBofA).toBeDefined();
  expect(ackBofA!.length).toBe(0);
  expect(connA.peerId).toBe(idB);
  expect(connB.peerId).toBe(idA);
});

test("synchronize() joiner: mid-sync hello body retried, not reported malformed", async () => {
  // A hello body shorter than its name's byte count on the first get()
  // (simulating a partial write by a sync tool) must be retried rather than
  // causing a terminal failure. Only once every declared byte has arrived
  // should synchronize() proceed.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    timeToLiveMs: 2_000,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const peerHelloName = helloName(peerId);

  // First two get() calls return truncated JSON (partial sync); the third
  // returns a fully valid envelope. The gate must retry silently for the
  // first two and succeed on the third.
  let getCalls = 0;
  const origGet = client.get;
  client.get = async (path: string, options: GetOptions) => {
    if (path === `${conn.path}/${peerHelloName}`) {
      getCalls++;
      if (getCalls <= 2) return Buffer.from("{") as Buffer<ArrayBufferLike>;
    }
    return origGet(path, options);
  };

  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  client.list = async () => [
    { name: peerHelloName, modifyTime: Date.now(), size: 0 },
  ];

  await conn.synchronize();

  expect(getCalls).toBeGreaterThanOrEqual(3);
  expect(conn.peerId).toBe(peerId);
});

test("synchronize() joiner: fully-synced but malformed hello body is a UsageError", async () => {
  // A hello body that parses as JSON but fails the envelope schema is a
  // terminal UsageError (protocol mismatch), not a retry.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  // A JSON array is syntactically valid but fails the envelope schema (expects
  // an object), so it is a terminal malformed-payload error, not a retry.
  const malformedBody = Buffer.from("[]");
  const peerHelloName = helloName(peerId, malformedBody);
  files.set(`${conn.path}/${peerHelloName}`, malformedBody);
  client.list = async () => [
    { name: peerHelloName, modifyTime: Date.now(), size: 0 },
  ];

  await expect(conn.synchronize()).rejects.toBeInstanceOf(UsageError);
});

test("synchronize() lockless: rendezvous completes on ack existence; ack body is never read", async () => {
  const idA = "00000000-0000-4000-8000-000000000001";
  const idB = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const ackGets: string[] = [];
  // Record only ack-file reads through get(); throwing createExclusive forces
  // the lockless barrier so the ack path is exercised.
  const { connA, connB } = makeRendezvousPair(
    idA,
    { locklessRendezvous: true },
    idB,
    { locklessRendezvous: true },
    {
      client: {
        createExclusiveBehavior: "throw",
        onGet: (path) => {
          if (path.endsWith("-ack.json")) ackGets.push(path);
        },
      },
      timeToLiveMs: 5_000,
      pollingFrequency: 10,
    },
  );

  await Promise.all([connA.synchronize(), connB.synchronize()]);

  expect(connA.peerId).toBe(idB);
  expect(connB.peerId).toBe(idA);
  expect(ackGets).toEqual([]);
});

test("synchronize() lock-detection: mid-sync peer hello body retried, not malformed", async () => {
  // The lock-detection branch (lockFiles.length > 0) calls readControlFileWithGate
  // on the peer hello before committing roles. A partially-synced body (shorter
  // than its name's byte count on first get()) must cause a retry, not a
  // terminal failure.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    timeToLiveMs: 2_000,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myId = conn.id;
  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId);
  const lockName = `${peerId}-${myId}-lock.json`;
  const lockPath = `${conn.path}/${lockName}`;

  files.set(`${conn.path}/${myHelloName}`, Buffer.alloc(0));
  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);
  files.set(lockPath, Buffer.alloc(0));

  let getCalls = 0;
  const origGet = client.get;
  client.get = async (path: string, options: GetOptions) => {
    if (path === `${conn.path}/${peerHelloName}`) {
      getCalls++;
      if (getCalls <= 2) return Buffer.from("{") as Buffer<ArrayBufferLike>;
    }
    return origGet(path, options);
  };

  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
    { name: lockName, modifyTime: mtime, size: 0 },
  ]);

  await conn.synchronize();

  expect(getCalls).toBeGreaterThanOrEqual(3);
  expect(conn.peerId).toBe(peerId);
});

test("synchronize() lock-detection: malformed peer hello body is a UsageError", async () => {
  // A fully-synced hello body in the lock-detection branch that parses as JSON
  // but fails the envelope schema must throw a terminal UsageError, not retry.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const myId = conn.id;
  const malformedBody = Buffer.from("[]");
  const myHelloName = helloName(myId);
  const peerHelloName = helloName(peerId, malformedBody);
  const lockName = `${peerId}-${myId}-lock.json`;
  const lockPath = `${conn.path}/${lockName}`;

  files.set(`${conn.path}/${myHelloName}`, Buffer.alloc(0));
  files.set(`${conn.path}/${peerHelloName}`, malformedBody);
  files.set(lockPath, Buffer.alloc(0));

  const mtime = Date.now();
  stubListing(client, [
    { name: myHelloName, modifyTime: mtime, size: 0 },
    { name: peerHelloName, modifyTime: mtime, size: 0 },
    { name: lockName, modifyTime: mtime, size: 0 },
  ]);

  await expect(conn.synchronize()).rejects.toBeInstanceOf(UsageError);
});

test("synchronize() lock starter: mid-sync joiner hello body retried, not malformed", async () => {
  // The starter fast-path (theseFiles.length === 0 in waitForPeer) calls
  // readControlFileWithGate on the joiner's hello before deleting it. A
  // partially-synced body must be retried, not treated as a terminal failure.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    timeToLiveMs: 2_000,
  });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const peerHelloName = helloName(peerId);

  files.set(`${conn.path}/${peerHelloName}`, LOCK_HELLO_BODY);

  let getCalls = 0;
  const origGet = client.get;
  client.get = async (path: string, options: GetOptions) => {
    if (path === `${conn.path}/${peerHelloName}`) {
      getCalls++;
      if (getCalls <= 2) return Buffer.from("{") as Buffer<ArrayBufferLike>;
    }
    return origGet(path, options);
  };

  // First list(): empty (initial preexisting check passes). Second+: only the
  // peer hello is visible -- no self hello -- triggering the theseFiles===0 branch.
  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    if (listCallCount === 1) return [];
    return [{ name: peerHelloName, modifyTime: Date.now(), size: 0 }];
  };

  await conn.synchronize();

  expect(getCalls).toBeGreaterThanOrEqual(3);
  expect(conn.peerId).toBe(peerId);
  expect(conn.handshakeRole).toBe("responder");
});

test("synchronize() lock starter: malformed joiner hello body is a UsageError", async () => {
  // A fully-synced but schema-invalid joiner hello body in the starter
  // theseFiles===0 branch must throw a terminal UsageError, not retry.
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const malformedBody = Buffer.from("[]");
  const peerHelloName = helloName(peerId, malformedBody);

  files.set(`${conn.path}/${peerHelloName}`, malformedBody);

  let listCallCount = 0;
  client.list = async () => {
    listCallCount++;
    if (listCallCount === 1) return [];
    return [{ name: peerHelloName, modifyTime: Date.now(), size: 0 }];
  };

  await expect(conn.synchronize()).rejects.toBeInstanceOf(UsageError);
});

test("synchronize() sweeps an orphaned temp file at the entry guard and does not abort", async () => {
  const { client, files } = makeMockClient();
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    // Short TTL: with no peer hello the conn writes its own hello, enters the
    // rendezvous wait, and times out with a transport Error -- never the
    // strict-empty UsageError, which the guard would have thrown synchronously
    // had the temp not been swept.
    timeToLive: new Date(Date.now() + 60),
    verbose: -1,
  });
  conn.id = "00000000-0000-4000-8000-000000000001";
  conn.connected = true;
  conn.path = "/test";

  const tempPath = `/test/temp-11111111-1111-4111-8111-111111111111.tmp`;
  files.set(tempPath, Buffer.alloc(0));

  const safeDeleted: string[] = [];
  const origSafeDelete = client.safeDelete.bind(client);
  client.safeDelete = async (p) => {
    safeDeleted.push(p);
    return origSafeDelete(p);
  };

  const err = await conn.synchronize().catch((e: unknown) => e);

  // The guard did not abort on the temp's account: the error is the rendezvous
  // timeout (a transport Error), not the strict-empty UsageError.
  expect(err).not.toBeInstanceOf(UsageError);
  // The orphan was swept via safeDelete and is gone from the store.
  expect(safeDeleted).toContain(tempPath);
  expect(files.has(tempPath)).toBe(false);
});

test("synchronize() leaves a temp-free directory unaffected by the sweep", async () => {
  // No temp-*.tmp present: the sweep is a transparent no-op. The conn proceeds
  // exactly as before -- past the guard, into the rendezvous wait, timing out
  // with a transport Error rather than a UsageError -- and the sweep deletes no
  // .tmp file. (The lone safeDelete on this path is the outer catch sweeping
  // this party's own .json hello on the timeout, which the sweep never touches.)
  const { client } = makeMockClient();
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 60),
    verbose: -1,
  });
  conn.id = "00000000-0000-4000-8000-000000000001";
  conn.connected = true;
  conn.path = "/test";

  const safeDeleted: string[] = [];
  const origSafeDelete = client.safeDelete.bind(client);
  client.safeDelete = async (p) => {
    safeDeleted.push(p);
    return origSafeDelete(p);
  };

  const err = await conn.synchronize().catch((e: unknown) => e);

  // Proceeded past the guard into the rendezvous wait (a timeout Error), rather
  // than being rejected there with the strict-empty UsageError.
  expect(err).not.toBeInstanceOf(UsageError);
  expect(String(err)).toContain("Your partner did not arrive");
  expect(safeDeleted.filter((p) => p.endsWith(".tmp"))).toHaveLength(0);
});

test("synchronize() sweeps a temp file alongside a single peer hello and completes rendezvous", async () => {
  // A temp-<uuid>.tmp orphan coexists with a lone peer hello. The sweep removes
  // the temp and excludes it from the I0 guard; the peer hello remains the one
  // tolerated entry file (per I0), so the joiner fast-path completes rendezvous
  // instead of the guard rejecting the directory as non-empty.
  const myId = "00000000-0000-4000-8000-000000000001";
  const peerId = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = myId;

  const tempPath = `${conn.path}/temp-22222222-2222-4222-9222-222222222222.tmp`;
  const peerHelloPath = `${conn.path}/${helloName(peerId)}`;
  files.set(tempPath, Buffer.alloc(0));
  files.set(peerHelloPath, LOCK_HELLO_BODY);

  await conn.synchronize();

  expect(conn.peerId).toBe(peerId);
  expect(conn.handshakeRole).toBe("initiator");
  expect(conn.role).toBe("joiner");
  expect(files.has(tempPath)).toBe(false);
  expect(files.has(peerHelloPath)).toBe(false);
  expect(files.has(`${conn.path}/${helloName(myId)}`)).toBe(true);
});

test("synchronize() sweeps multiple orphaned temp files at the entry guard", async () => {
  // The spec's motivating case: temp artifacts accumulate across several crashed
  // exchanges (distinct uuids). All are swept in one entry and none aborts the
  // guard -- exercising the N>1 path (Promise.all over many, the plural log
  // branch, multiple `ignored` entries) the single-temp tests above do not.
  const { client, files } = makeMockClient();
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 60),
    verbose: -1,
  });
  conn.id = "00000000-0000-4000-8000-000000000001";
  conn.connected = true;
  conn.path = "/test";

  const tempPaths = [
    `/test/temp-33333333-3333-4333-a333-333333333333.tmp`,
    `/test/temp-44444444-4444-4444-b444-444444444444.tmp`,
    `/test/temp-55555555-5555-4555-8555-555555555555.tmp`,
  ];
  for (const p of tempPaths) files.set(p, Buffer.alloc(0));

  const safeDeleted: string[] = [];
  const origSafeDelete = client.safeDelete.bind(client);
  client.safeDelete = async (p) => {
    safeDeleted.push(p);
    return origSafeDelete(p);
  };

  const err = await conn.synchronize().catch((e: unknown) => e);

  // Entry proceeded past the guard (a timeout Error), not rejected as non-empty.
  expect(err).not.toBeInstanceOf(UsageError);
  // Every orphan was swept via safeDelete and is gone from the store.
  for (const p of tempPaths) {
    expect(safeDeleted).toContain(p);
    expect(files.has(p)).toBe(false);
  }
});

const ORPHAN_TEMP_NAME = "temp-66666666-6666-4666-8666-666666666666.tmp";

// Each case is an entry the guard refuses; an orphaned temp beside it must
// survive, since a refused entry deletes nothing.
const refusedEntryCases: Array<{
  name: string;
  sweepExchangeFiles: boolean;
  plant: (files: Map<string, Buffer>, path: string) => void;
}> = [
  {
    name: "an unexpected protocol file (no sweep flag)",
    sweepExchangeFiles: false,
    plant: (files, path) =>
      files.set(`${path}/aaaa-bbbb-lock.json`, Buffer.alloc(0)),
  },
  {
    name: "two peer hellos (no sweep flag)",
    sweepExchangeFiles: false,
    plant: (files, path) => {
      files.set(`${path}/${helloName("aaaa")}`, LOCK_HELLO_BODY);
      files.set(`${path}/${helloName("bbbb")}`, LOCK_HELLO_BODY);
    },
  },
  {
    name: "a retain-mode peer hello (sweep flag)",
    sweepExchangeFiles: true,
    plant: (files, path) =>
      files.set(
        `${path}/${helloName("aaaa", RETAIN_HELLO_BODY)}`,
        RETAIN_HELLO_BODY,
      ),
  },
];

for (const refused of refusedEntryCases) {
  test(`synchronize() keeps an orphaned temp when entry is refused for ${refused.name}`, async () => {
    const { client, files } = makeMockClient();
    const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
    conn.options.sweepExchangeFiles = refused.sweepExchangeFiles;
    const tempPath = `/test/${ORPHAN_TEMP_NAME}`;
    files.set(tempPath, Buffer.alloc(0));
    refused.plant(files, "/test");

    const deleted: string[] = [];
    const origSafeDelete = client.safeDelete.bind(client);
    client.safeDelete = async (p) => {
      deleted.push(p);
      return origSafeDelete(p);
    };
    const origDelete = client.delete.bind(client);
    client.delete = async (p: string) => {
      deleted.push(p);
      return origDelete(p);
    };

    await expect(conn.synchronize()).rejects.toBeInstanceOf(UsageError);
    expect(deleted).not.toContain(tempPath);
    expect(files.has(tempPath)).toBe(true);
  });
}

test("synchronize() --sweep-exchange-files: an accepted entry sweeps an orphaned temp after the protocol files", async () => {
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    timeToLiveMs: 120,
  });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true;
  const tempPath = `/test/${ORPHAN_TEMP_NAME}`;
  const stalePath = "/test/aaaa-bbbb-lock.json";
  files.set(tempPath, Buffer.alloc(0));
  files.set(stalePath, Buffer.alloc(0));

  const order: string[] = [];
  const origSafeDelete = client.safeDelete.bind(client);
  client.safeDelete = async (p) => {
    order.push(p);
    return origSafeDelete(p);
  };
  const origDelete = client.delete.bind(client);
  client.delete = async (p: string) => {
    order.push(p);
    return origDelete(p);
  };

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).not.toBeInstanceOf(UsageError);
  expect(files.has(tempPath)).toBe(false);
  expect(files.has(stalePath)).toBe(false);
  expect(order.indexOf(stalePath)).toBeGreaterThanOrEqual(0);
  expect(order.indexOf(tempPath)).toBeGreaterThan(order.indexOf(stalePath));
});

test("synchronize() does NOT sweep a foreign temp-*.tmp whose stem is not a UUID; it is tolerated as foreign", async () => {
  // The entry sweep matches only the protocol's own
  // temp-<uuidv4()>.tmp shape, so a foreign `temp-export.tmp` (a user or
  // sync-tool file in a namespace collision) is NOT deleted. It fails the
  // protocol grammar, so it is snapshotted and tolerated exactly as notes.txt
  // is -- the data-loss the broad `temp-`/`.tmp` match could cause is gone.
  const { client, files } = makeMockClient();
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 60),
    verbose: -1,
  });
  conn.id = "00000000-0000-4000-8000-000000000001";
  conn.connected = true;
  conn.path = "/test";

  const foreignTempPath = "/test/temp-export.tmp";
  files.set(foreignTempPath, Buffer.from("unrelated"));

  const safeDeleted: string[] = [];
  const origSafeDelete = client.safeDelete.bind(client);
  client.safeDelete = async (p) => {
    safeDeleted.push(p);
    return origSafeDelete(p);
  };

  const err = await conn.synchronize().catch((e: unknown) => e);

  // Proceeded past the guard (a timeout Error), tolerating the foreign temp.
  expect(err).not.toBeInstanceOf(UsageError);
  expect(safeDeleted).not.toContain(foreignTempPath);
  expect(files.has(foreignTempPath)).toBe(true);
  const snapshot = (conn as unknown as { foreignFileSnapshot: Set<string> })
    .foreignFileSnapshot;
  expect(snapshot.has("temp-export.tmp")).toBe(true);
});

test("synchronize() does NOT sweep a foreign temp whose stem is an UPPERCASE v4 UUID", async () => {
  // The uuid package's validate() uses the /i flag, so an
  // uppercase-but-syntactically-valid v4 stem would pass a bare validate(); but
  // uuidv4() only ever emits lowercase, so the protocol's own temp is always
  // lowercase. A foreign temp-<UPPERCASE-v4>.tmp must therefore be treated as
  // foreign (not swept), closing the residual case-collision data-loss window.
  const { client, files } = makeMockClient();
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 60),
    verbose: -1,
  });
  conn.id = "00000000-0000-4000-8000-000000000001";
  conn.connected = true;
  conn.path = "/test";

  // A valid v4 UUID in uppercase -- accepted by a case-insensitive validate(),
  // rejected by the lowercase-only protocol-temp match.
  const foreignTempPath = "/test/temp-953D0248-D2F0-46F2-94DC-5082EED218F9.tmp";
  files.set(foreignTempPath, Buffer.from("unrelated"));

  const safeDeleted: string[] = [];
  const origSafeDelete = client.safeDelete.bind(client);
  client.safeDelete = async (p) => {
    safeDeleted.push(p);
    return origSafeDelete(p);
  };

  const err = await conn.synchronize().catch((e: unknown) => e);

  // Proceeded past the guard, tolerating the uppercase-stem foreign temp.
  expect(err).not.toBeInstanceOf(UsageError);
  expect(safeDeleted).not.toContain(foreignTempPath);
  expect(files.has(foreignTempPath)).toBe(true);
  // Recording it in the entry snapshot is what makes the poll loop tolerate it
  // for the rest of the session.
  const snapshot = (conn as unknown as { foreignFileSnapshot: Set<string> })
    .foreignFileSnapshot;
  expect(snapshot.has("temp-953D0248-D2F0-46F2-94DC-5082EED218F9.tmp")).toBe(
    true,
  );
});

test("synchronize() re-arms a fresh controller per session so a retry's waits stay live (D1)", async () => {
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    timeToLiveMs: 60_000,
    inactivityTimeoutMs: 50,
  });
  conn.id = "starter";

  // Simulate a controller left aborted by a prior life (the state a failed-then-
  // retried session must recover from). Without the re-arm at synchronize()
  // entry, waitForPeer's first this.wait would observe this aborted signal and
  // reject immediately instead of polling for the peer.
  (
    conn as unknown as { abortController: AbortController }
  ).abortController.abort(new ConnectionClosedError("stale"));

  // The peer hello appears after a few empty polls, so the rendezvous parks in
  // this.wait (against the re-armed controller) before completing.
  setTimeout(() => {
    files.set(`/test/${helloName("other")}`, LOCK_HELLO_BODY);
  }, 40);

  await expect(conn.synchronize()).resolves.toBeUndefined();
  expect(conn.peerId).toBe("other");
});

// A hello body advertising retain mode (lockless + retain), planted as a peer
// hello so the pre-sweep inspection reads it as a retain signal.
const RETAIN_HELLO_BODY = Buffer.from(
  JSON.stringify({ locklessRendezvous: true, retainFiles: true }),
);

test("synchronize() default: an unexpected protocol file is exit-64 and names another run's files", async () => {
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "me";
  // A stale rendezvous hello-ack: a protocol-grammar file that is not the one
  // tolerated peer hello, so the default entry guard rejects it.
  const staleAck = helloAckName("old-peer", "old");
  files.set(`/test/${staleAck}`, Buffer.alloc(0));

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(OtherRunFilesAtEntryError);
  expect(err).toMatchObject({
    folders: ["/test"],
    fileNames: [staleAck],
    ignoredPastAgeMs: undefined,
  });
  // Asserted on the rendered string, not the raw message: the display boundary
  // truncates each cause-chain link, so a raw-message assertion passes on text
  // the operator is never shown.
  const rendered = sanitizeErrorForDisplay(err);
  expect(rendered).not.toContain(DISPLAY_TRUNCATION_MARKER);
  expect(rendered).toContain(staleAck);
  expect(failureCauseOf(err)).toEqual({ kind: "other-run-files-at-entry" });
  expect(files.has(`/test/${staleAck}`)).toBe(true);
});

test("synchronize() default: a message-shaped <id>-<digits>.json is rejected at entry, not snapshotted (Reading A)", async () => {
  // A message-shaped name MATCHES the protocol grammar, so it is a protocol
  // file, not a foreign file: the default guard rejects it at entry rather than
  // snapshotting it and letting it reach poll().
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "me";
  files.set("/test/peer-12345.json", Buffer.from("stale"));

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(UsageError);
  expect(sanitizeErrorForDisplay(err)).toContain("peer-12345.json");
  // Grammar-matching names are never recorded in the foreign snapshot.
  const snapshot = (conn as unknown as { foreignFileSnapshot: Set<string> })
    .foreignFileSnapshot;
  expect(snapshot.has("peer-12345.json")).toBe(false);
});

test("synchronize() default: a foreign file is tolerated, snapshotted, and not deleted", async () => {
  const peerId = "00000000-0000-4000-8000-000000000001";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const peerHelloName = helloName(peerId);
  files.set(`/test/${peerHelloName}`, LOCK_HELLO_BODY);
  files.set("/test/notes.txt", Buffer.from("unrelated"));
  client.list = async () => [
    {
      name: peerHelloName,
      modifyTime: Date.now(),
      size: LOCK_HELLO_BODY.length,
    },
    { name: "notes.txt", modifyTime: Date.now(), size: 9 },
  ];

  await conn.synchronize();

  expect(conn.handshakeRole).toBe("initiator");
  expect(files.has("/test/notes.txt")).toBe(true);
  const snapshot = (conn as unknown as { foreignFileSnapshot: Set<string> })
    .foreignFileSnapshot;
  expect(snapshot.has("notes.txt")).toBe(true);
});

test("synchronize() --sweep-exchange-files: sweeps stale delete-mode protocol files and passes the entry guard", async () => {
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    timeToLiveMs: 120,
  });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true;
  // Stale delete-mode residue: a lock and a rendezvous hello-ack (NOT a retain
  // signal -- the segment before the byte count is `hello`, not a numeric NNN).
  const staleAckPath = `/test/${helloAckName("a", "b")}`;
  files.set("/test/x-y-lock.json", Buffer.alloc(0));
  files.set(staleAckPath, Buffer.alloc(0));

  const deleted: string[] = [];
  const origDelete = client.delete.bind(client);
  client.delete = async (p: string) => {
    deleted.push(p);
    return origDelete(p);
  };

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  // Got past the entry guard (no UsageError); the initiator then timed out
  // waiting for a peer on the swept-clean directory.
  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(UsageError);
  expect(deleted).toContain("/test/x-y-lock.json");
  expect(deleted).toContain(staleAckPath);
  expect(files.has("/test/x-y-lock.json")).toBe(false);
  expect(files.has(staleAckPath)).toBe(false);
});

// docs/EXCHANGE_REFERENCE.md tells two operators coordinating a one-sided sweep
// that the `sweeping ...` line goes out before the deletions, and that a
// directory with nothing to delete draws no line at all.
test("synchronize() --sweep-exchange-files: states its line before the first delete, keeps foreign files, and is silent with nothing to delete", async () => {
  const sweepRun = async (protocolFiles: string[]) => {
    const { client, files } = makeMockClient();
    const conn = await makeConnectedConn(client, {
      pollingFrequency: 10,
      timeToLiveMs: 120,
    });
    conn.id = "me";
    conn.options.sweepExchangeFiles = true;
    for (const name of protocolFiles) files.set(name, Buffer.alloc(0));
    files.set("/test/notes.txt", Buffer.from("unrelated"));
    const events: string[] = [];
    const record =
      (level: string) =>
      (...parts: unknown[]) =>
        events.push(`${level}:${parts.map(String).join(" ")}`);
    conn.log = {
      info: record("info"),
      warn: record("warn"),
      debug: record("debug"),
      trace: record("trace"),
      error: record("error"),
    } as unknown as typeof conn.log;
    const origDelete = client.delete.bind(client);
    client.delete = async (path: string) => {
      events.push(`delete:${path}`);
      return origDelete(path);
    };
    await conn.synchronize().catch(() => {});
    return { events, files };
  };

  const swept = await sweepRun([
    "/test/x-y-lock.json",
    `/test/${helloName("me")}`,
    `/test/${helloAckName("a", "b")}`,
  ]);
  const lineAt = swept.events.findIndex((e) =>
    e.startsWith("info:[me] sweeping 3 protocol file(s)"),
  );
  const firstDeleteAt = swept.events.findIndex((e) => e.startsWith("delete:"));
  expect(lineAt).toBeGreaterThanOrEqual(0);
  expect(firstDeleteAt).toBeGreaterThan(lineAt);
  expect(swept.files.has(`/test/${helloName("me")}`)).toBe(false);
  expect(swept.files.has("/test/notes.txt")).toBe(true);

  const empty = await sweepRun([]);
  expect(empty.events.some((e) => e.includes("sweeping"))).toBe(false);
  expect(empty.events.some((e) => e.startsWith("delete:"))).toBe(false);
  expect(empty.files.has("/test/notes.txt")).toBe(true);
});

test("synchronize() --sweep-exchange-files: refuses (exit 64) on a peer hello advertising retain_files=true, without deleting it", async () => {
  const peerId = "peer-uuid";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true; // delete-mode party, bare flag
  const peerHelloName = helloName(peerId, RETAIN_HELLO_BODY);
  files.set(`/test/${peerHelloName}`, RETAIN_HELLO_BODY);

  const deleted: string[] = [];
  const origDelete = client.delete.bind(client);
  client.delete = async (p: string) => {
    deleted.push(p);
    return origDelete(p);
  };

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(UsageError);
  expect((err as Error).message).toMatch(/retain/i);
  expect(sanitizeErrorForDisplay(err)).toContain("--force-retain-sweep");
  expect(deleted).toHaveLength(0);
  expect(files.has(`/test/${peerHelloName}`)).toBe(true);
});

// A name as long as a directory holds, whose control characters are each shown
// as four, so it leaves a cause link little room for other text.
const LONGEST_NAME_BYTES = 255;
const longestName = (ending: string): string =>
  "\u0001".repeat(LONGEST_NAME_BYTES - ending.length) + ending;
const shownName = (name: string): string => name.replaceAll("\u0001", "\\x01");

test.each([
  {
    signal: "a peer hello advertises retain_files=true",
    label: "peer hello",
    name: longestName(helloName("", RETAIN_HELLO_BODY)),
    body: RETAIN_HELLO_BODY,
  },
  {
    signal: "a retain-mode message ack",
    label: "message ack",
    name: longestName("-20260101T000000-000-100-ack.json"),
    body: Buffer.alloc(0),
  },
])(
  "synchronize() --sweep-exchange-files: a refusal naming a $label of the longest name shows its warning and step",
  async ({ signal, label, name, body }) => {
    const { client, files } = makeMockClient();
    const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
    conn.id = "me";
    conn.options.sweepExchangeFiles = true;
    files.set(`/test/${name}`, body);

    const err = await conn.synchronize().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(UsageError);
    const links = sanitizeErrorForDisplay(err).split("\ncaused by: ");
    expect(links).toHaveLength(4);
    expect(links[0]).toBe(
      `this path may hold a retain-mode transcript (${signal}), so ` +
        "--sweep-exchange-files will not delete it: it may be an audit record.",
    );
    expect(links[1]).toBe(
      "Confirm no other exchange is using this path, then re-run with " +
        "--force-retain-sweep to delete the earlier transcript and start a " +
        "fresh exchange.",
    );
    expect(links[2]).toBe(`${label}: ${shownName(name)}`);
    expect(links[3]).toBe("shared folder: /test");
    expect(files.has(`/test/${name}`)).toBe(true);
  },
);

test.each([
  {
    at: "the recovery window",
    joinerRecoveryMs: 30,
    timeToLiveMs: 5_000,
    withPeerHello: false,
    says:
      "The partner began arriving but did not complete within the recovery " +
      "window; it appears to have failed after announcing its arrival but " +
      "before writing its hello. Retry the exchange.",
  },
  {
    at: "the peer timeout",
    joinerRecoveryMs: 10_000,
    timeToLiveMs: 150,
    withPeerHello: false,
    says:
      "The partner began arriving but the exchange timed out before it " +
      "completed; it appears to have failed after announcing its arrival but " +
      "before writing its hello. Retry the exchange.",
  },
  {
    at: "another party's hello",
    joinerRecoveryMs: 10_000,
    timeToLiveMs: 5_000,
    withPeerHello: true,
    says:
      "a joining sentinel matches no peer hello - are there other sessions " +
      "using this path?",
  },
])(
  "synchronize() lock starter: a joining sentinel of the longest name, refused at $at, is shown behind the whole message",
  async ({ joinerRecoveryMs, timeToLiveMs, withPeerHello, says }) => {
    const { client, files } = makeMockClient();
    const conn = await makeConnectedConn(client, {
      pollingFrequency: 10,
      joinerRecoveryMs,
      timeToLiveMs,
    });
    conn.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
    const names = [
      longestName(joiningSentinelName("")),
      ...(withPeerHello ? [helloName("peer")] : []),
    ];
    for (const name of names) files.set(`/test/${name}`, LOCK_HELLO_BODY);
    let listCallCount = 0;
    client.list = async () => {
      listCallCount++;
      return listCallCount === 1
        ? []
        : names.map((name) => ({ name, modifyTime: Date.now(), size: 0 }));
    };

    const err = await conn.synchronize().catch((e: unknown) => e);

    const links = sanitizeErrorForDisplay(err).split("\ncaused by: ");
    expect(links).toHaveLength(3);
    expect(links[0]).toBe(says);
    expect(links[1]).toBe(`joining sentinel: ${shownName(names[0])}`);
    expect(links[2]).toBe("shared folder: /test");
  },
);

test("synchronize() --sweep-exchange-files: refuses (exit 64) on a retain-only message ack, without deleting it", async () => {
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true;
  // A retain-only message ack the peer wrote for a message this party sent. A
  // retain message is always timestamped (<id>-<ts>-<NNN>-<byteCount>.json), so
  // its ack ends in two all-digit segments (NNN then byte count) -- both
  // required, vs `hello` for a rendezvous hello-ack, which is not a retain
  // signal.
  const ackName = "peer-me-20260101T000000-000-100-ack.json";
  files.set(`/test/${ackName}`, Buffer.alloc(0));

  const deleted: string[] = [];
  const origDelete = client.delete.bind(client);
  client.delete = async (p: string) => {
    deleted.push(p);
    return origDelete(p);
  };

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(UsageError);
  expect(sanitizeErrorForDisplay(err)).toContain(ackName);
  expect(sanitizeErrorForDisplay(err)).toContain("--force-retain-sweep");
  expect(deleted).toHaveLength(0);
  expect(files.has(`/test/${ackName}`)).toBe(true);
});

test("synchronize() --sweep-exchange-files: a `-ack.json` lacking two trailing digit segments is swept, not read as a retain signal", async () => {
  // Regression for the isRetainMessageAck false positive. A real retain message
  // ack ends in <NNN>-<byteCount>, two digit segments. Neither of these is one:
  // notes-5-ack.json has a non-digit leading segment, and 100-ack.json has only
  // ONE segment before -ack.json (the off-by-one case where the lastIndexOf
  // arithmetic mis-sliced "100" -> "10" and wrongly matched). Both match the
  // broad `-ack.json` grammar (so they are unexpected protocol files, swept
  // under the flag) but neither is a retain signal: the bare flag must proceed
  // and delete them, not refuse for --force-retain-sweep.
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    timeToLiveMs: 120,
  });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true; // delete-mode party, bare flag
  files.set("/test/notes-5-ack.json", Buffer.alloc(0));
  files.set("/test/100-ack.json", Buffer.alloc(0));

  const deleted: string[] = [];
  const origDelete = client.delete.bind(client);
  client.delete = async (p: string) => {
    deleted.push(p);
    return origDelete(p);
  };

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  // No retain refusal: it swept both files and then timed out waiting for a peer
  // (a transport Error, never a UsageError).
  expect(err).not.toBeInstanceOf(UsageError);
  expect(deleted).toContain("/test/notes-5-ack.json");
  expect(deleted).toContain("/test/100-ack.json");
  expect(files.has("/test/notes-5-ack.json")).toBe(false);
  expect(files.has("/test/100-ack.json")).toBe(false);
});

test("synchronize() --sweep-exchange-files: refuses (exit 64) when this party is in retain mode", async () => {
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true;
  // Local retain mode is itself a retain signal; set the flags it implies so the
  // synchronize() retain preconditions do not fire first.
  conn.options.retainFiles = true;
  conn.options.locklessRendezvous = true;
  conn.options.timestampInFilename = true;
  (conn as unknown as { outbound: string }).outbound = "/outbound";
  files.set("/test/me-100-0-50.json", Buffer.from("stale transcript"));

  const deleted: string[] = [];
  const origDelete = client.delete.bind(client);
  client.delete = async (p: string) => {
    deleted.push(p);
    return origDelete(p);
  };

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(UsageError);
  expect((err as Error).message).toMatch(/retain/i);
  expect(sanitizeErrorForDisplay(err)).toContain("--force-retain-sweep");
  expect(sanitizeErrorForDisplay(err)).toContain(
    "\ncaused by: shared folder (inbound): /test" +
      "\ncaused by: shared folder (outbound): /outbound",
  );
  expect(deleted).toHaveLength(0);
});

test("synchronize() --sweep-exchange-files --force-retain-sweep: wipes the retain transcript with a line naming the danger", async () => {
  const peerId = "peer-uuid";
  const deleted: string[] = [];
  const logs = await withCapturedLines("INFO", async () => {
    const { client, files } = makeMockClient();
    const conn = await makeConnectedConn(client, {
      pollingFrequency: 10,
      timeToLiveMs: 120,
      verbose: 0,
    });
    conn.id = "me";
    conn.options.sweepExchangeFiles = true;
    conn.options.forceRetainSweep = true; // delete-mode party forcing a retain sweep
    const peerHelloName = helloName(peerId, RETAIN_HELLO_BODY);
    files.set(`/test/${peerHelloName}`, RETAIN_HELLO_BODY);

    const origDelete = client.delete.bind(client);
    client.delete = async (p: string) => {
      deleted.push(p);
      return origDelete(p);
    };

    // The wipe succeeds; the delete-mode initiator then times out waiting for a
    // peer on the now-empty directory.
    await conn.synchronize().catch(() => {});
    expect(files.has(`/test/${peerHelloName}`)).toBe(false);
  });
  expect(
    deleted.some((p) => p.includes(helloName(peerId, RETAIN_HELLO_BODY))),
  ).toBe(true);
  const warning = logs.find((l) =>
    /force-retain-sweep|destructive and irreversible/i.test(l.message),
  );
  expect(warning).toBeDefined();
  // The warning identifies the party by id, not the pre-rendezvous sentinel
  // (the sweep runs before this.role is assigned).
  expect(warning?.message).toContain("[me]");
  expect(warning?.message).not.toContain("unknown role");
});

test("synchronize() --sweep-exchange-files: a delete failure shows as a transport error (exit 69), not silent success", async () => {
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true;
  files.set("/test/x-y-lock.json", Buffer.alloc(0)); // stale, no retain signal
  // Transport cannot delete: client.delete rejects (unlike safeDelete, which
  // swallows). The sweep must report that, not silently claim a clean slate.
  client.delete = async () => {
    throw new Error("transport refused delete");
  };

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(UsageError); // -> CLI exit 69, not 64
  expect(sanitizeErrorForDisplay(err)).toContain(
    "transport error: transport refused delete",
  );
});

test("synchronize() --sweep-exchange-files: a delete failure on the longest name shows its step, its folder and the transport error", async () => {
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true;
  const name = longestName("-lock.json");
  files.set(`/test/${name}`, Buffer.alloc(0));
  client.delete = async () => {
    throw new Error("transport refused delete");
  };

  const err = await conn.synchronize().catch((e: unknown) => e);

  expect(sanitizeErrorForDisplay(err).split("\ncaused by: ")).toEqual([
    "--sweep-exchange-files failed to delete 1 of 1 protocol file(s). The " +
      "directory may be partially swept; resolve the transport error and " +
      "re-run.",
    "shared folder: /test",
    `not deleted: ${shownName(name)}`,
    "transport error: transport refused delete",
  ]);
});

test("synchronize() --sweep-exchange-files: one delete failure still attempts every other delete and names the failure", async () => {
  // allSettled, not all: a single rejection must not abandon the other deletes
  // mid-flight. Every delete is attempted, and the reported error names the
  // file that failed (and is a transport error -> exit 69, not a UsageError).
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true;
  // Three stale protocol files, no retain signal. The middle one cannot be
  // deleted; the other two must still be attempted and removed.
  files.set("/test/a-b-lock.json", Buffer.alloc(0));
  files.set(`/test/${helloName("peerA")}`, LOCK_HELLO_BODY);
  files.set(`/test/${helloName("peerB")}`, LOCK_HELLO_BODY);

  const attempted: string[] = [];
  const origDelete = client.delete.bind(client);
  client.delete = async (p: string) => {
    attempted.push(p);
    if (p.endsWith("a-b-lock.json"))
      throw new Error("transport refused delete");
    return origDelete(p);
  };

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(UsageError);
  expect(sanitizeErrorForDisplay(err)).toContain(
    "not deleted: a-b-lock.json\ncaused by: transport error: transport " +
      "refused delete",
  );
  expect(attempted).toHaveLength(3);
  expect(files.has(`/test/${helloName("peerA")}`)).toBe(false);
  expect(files.has(`/test/${helloName("peerB")}`)).toBe(false);
});

test("synchronize() --sweep-exchange-files: a non-resolving peer hello is retain-uncertain and refuses the bare flag (bounded)", async () => {
  const peerId = "peer-uuid";
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    joinerRecoveryMs: 30,
  });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true;
  const peerHelloName = helloName(peerId, RETAIN_HELLO_BODY);
  files.set(`/test/${peerHelloName}`, RETAIN_HELLO_BODY); // present in the listing...
  // ...but its body never finishes syncing: every get() for it throws, so the
  // bounded gate exhausts its budget and the read is treated as retain-uncertain.
  const origGet = client.get.bind(client);
  client.get = async (p: string, options: GetOptions) => {
    if (p.endsWith(peerHelloName)) throw new Error("partial sync");
    return origGet(p, options);
  };

  const deleted: string[] = [];
  const origDelete = client.delete.bind(client);
  client.delete = async (p: string) => {
    deleted.push(p);
    return origDelete(p);
  };

  const start = Date.now();
  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  const elapsed = Date.now() - start;
  expect(err).toBeInstanceOf(UsageError);
  expect((err as Error).message).toContain("retain mode cannot be ruled out");
  expect(deleted).toHaveLength(0);
  // Bounded: it refused within a couple of poll cycles, not the peer timeout.
  expect(elapsed).toBeLessThan(2_000);
});

test("synchronize() --sweep-exchange-files: the retain inspection's read deadline is floored at the joiner recovery window", async () => {
  // Two poll cycles (20 ms) end well before the body is readable (150 ms), but
  // the floor (joinerRecoveryMs, 400 ms) outlasts it, so the hello is read.
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    joinerRecoveryMs: 400,
    timeToLiveMs: 700,
  });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true;
  const peerHelloName = helloName("peer-uuid");
  files.set(`/test/${peerHelloName}`, LOCK_HELLO_BODY);
  const readableAt = Date.now() + 150;
  const origGet = client.get.bind(client);
  client.get = async (p: string, options: GetOptions) => {
    if (p.endsWith(peerHelloName) && Date.now() < readableAt)
      throw new Error("partial sync");
    return origGet(p, options);
  };

  const deleted: string[] = [];
  const origDelete = client.delete.bind(client);
  client.delete = async (p: string) => {
    deleted.push(p);
    return origDelete(p);
  };

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).not.toBeInstanceOf(UsageError);
  expect(deleted.some((p) => p.endsWith(peerHelloName))).toBe(true);
});

test("synchronize() --sweep-exchange-files: the retain inspection's read deadline is capped at the peer budget", async () => {
  // The peer budget (150 ms) is shorter than the recovery window (5 s) that
  // floors the deadline, and the body never becomes readable: the inspection
  // must end by the peer budget, not wait out the window.
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    joinerRecoveryMs: 5_000,
    timeToLiveMs: 150,
  });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true;
  const peerHelloName = helloName("peer-uuid", RETAIN_HELLO_BODY);
  files.set(`/test/${peerHelloName}`, RETAIN_HELLO_BODY);
  const origGet = client.get.bind(client);
  client.get = async (p: string, options: GetOptions) => {
    if (p.endsWith(peerHelloName)) throw new Error("partial sync");
    return origGet(p, options);
  };

  const start = Date.now();
  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  const elapsed = Date.now() - start;
  expect(err).toBeInstanceOf(UsageError);
  expect((err as Error).message).toContain("retain mode cannot be ruled out");
  expect(elapsed).toBeLessThan(2_000);
});

test("synchronize() --sweep-exchange-files: the retain inspection stops at the first unreadable hello", async () => {
  // Short-circuit: once a hello body cannot be read, retain-uncertainty is sticky
  // and the decision (refuse on the bare flag, warn under --force) is fixed, so
  // the inspection must not read later hellos -- a hostile directory of
  // unreadable hellos cannot be made to cost one network read apiece.
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    joinerRecoveryMs: 30,
  });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true;
  const firstHello = helloName("peerA", RETAIN_HELLO_BODY);
  const secondHello = helloName("peerB", RETAIN_HELLO_BODY);
  files.set(`/test/${firstHello}`, RETAIN_HELLO_BODY);
  files.set(`/test/${secondHello}`, RETAIN_HELLO_BODY);

  const bodyReads: string[] = [];
  const origGet = client.get.bind(client);
  client.get = async (p: string, options: GetOptions) => {
    bodyReads.push(p);
    if (p.endsWith(firstHello)) throw new Error("partial sync");
    return origGet(p, options);
  };

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(UsageError);
  expect((err as Error).message).toContain("retain mode cannot be ruled out");
  expect(bodyReads.some((p) => p.endsWith(firstHello))).toBe(true);
  expect(bodyReads.some((p) => p.endsWith(secondHello))).toBe(false);
});

test("synchronize() --sweep-exchange-files --force-retain-sweep: an earlier unreadable hello shadows a later malformed one and the forced sweep proceeds", async () => {
  // peerA is unreadable: its body never finishes syncing. peerB is fully
  // synced but malformed (not a HelloEnvelope: missing the required flags).
  const malformedBody = Buffer.from("{}");
  const peerA = helloName("peerA", RETAIN_HELLO_BODY);
  const peerB = helloName("peerB", malformedBody);
  const deleted: string[] = [];
  const logs = await withCapturedLines("INFO", async () => {
    const { client, files } = makeMockClient();
    const conn = await makeConnectedConn(client, {
      pollingFrequency: 10,
      joinerRecoveryMs: 30,
      timeToLiveMs: 120,
      verbose: 0,
    });
    conn.id = "me";
    conn.options.sweepExchangeFiles = true;
    conn.options.forceRetainSweep = true;
    files.set(`/test/${peerA}`, RETAIN_HELLO_BODY);
    files.set(`/test/${peerB}`, malformedBody);

    const origGet = client.get.bind(client);
    client.get = async (p: string, options: GetOptions) => {
      if (p.endsWith(peerA)) throw new Error("partial sync");
      return origGet(p, options);
    };
    const origDelete = client.delete.bind(client);
    client.delete = async (p: string) => {
      deleted.push(p);
      return origDelete(p);
    };

    // Proceeds past the malformed peerB instead of aborting, then times out
    // waiting for a real peer on the now-clean directory.
    await conn.synchronize().catch(() => {});
  });
  expect(deleted.some((p) => p.endsWith(peerA))).toBe(true);
  expect(deleted.some((p) => p.endsWith(peerB))).toBe(true);
  const warning = logs.find((l) =>
    /force-retain-sweep|destructive and irreversible/i.test(l.message),
  );
  expect(warning?.message).toContain(`/test/${peerA}`);
  expect(warning?.message).toContain("did not become readable");
  expect(warning?.message).not.toContain(peerB);
});

// A peer hello the pre-sweep inspection refuses outright: listed over the
// hello cap, or fully read and failing the hello schema.
const UNREADABLE_HELLOS = [
  {
    kind: "oversized",
    body: Buffer.alloc(HELLO_MAX_BYTES + 1, 0x20),
    reason: `larger than the ${HELLO_MAX_BYTES}-byte limit for a hello`,
    bareError: FrameSizeExceededError,
  },
  {
    kind: "malformed",
    body: Buffer.from("{}"),
    reason: "its contents are not a valid hello",
    bareError: UsageError,
  },
] as const;

const sweepUnreadableHello = async (
  body: Buffer,
  forceRetainSweep: boolean,
  peerHelloName = helloName("peer-uuid", body),
) => {
  const staleLock = "x-y-lock.json";
  const deleted: string[] = [];
  let files = new Map<string, Buffer>();
  let err: unknown;
  const logs = await withCapturedLines("INFO", async () => {
    const mock = makeMockClient();
    const { client } = mock;
    files = mock.files;
    const conn = await makeConnectedConn(client, {
      pollingFrequency: 10,
      timeToLiveMs: 120,
      verbose: 0,
    });
    conn.id = "me";
    conn.options.sweepExchangeFiles = true;
    conn.options.forceRetainSweep = forceRetainSweep;
    files.set(`/test/${peerHelloName}`, body);
    files.set(`/test/${staleLock}`, Buffer.alloc(0));
    const origDelete = client.delete.bind(client);
    client.delete = async (p: string) => {
      deleted.push(p);
      return origDelete(p);
    };
    err = await conn.synchronize().then(
      () => undefined,
      (e: unknown) => e,
    );
  });
  return { err, logs, deleted, files, peerHelloName, staleLock };
};

for (const hello of UNREADABLE_HELLOS) {
  test(`synchronize() --sweep-exchange-files --force-retain-sweep: sweeps a peer hello that is ${hello.kind}, with a line naming it`, async () => {
    const run = await sweepUnreadableHello(hello.body, true);
    // The sweep proceeds; the delete-mode party then waits out its peer
    // timeout on the cleared directory, a transport Error.
    expect(run.err).not.toBeInstanceOf(UsageError);
    expect(run.files.has(`/test/${run.peerHelloName}`)).toBe(false);
    expect(run.files.has(`/test/${run.staleLock}`)).toBe(false);
    expect(run.deleted).toContain(`/test/${run.peerHelloName}`);

    const warning = run.logs.find(
      (l) => l.level === "INFO" && l.message.includes("--force-retain-sweep"),
    );
    expect(warning).toBeDefined();
    const message = warning!.message;
    expect(message).toContain("[me]");
    expect(message).toContain(`/test/${run.peerHelloName}`);
    expect(message).toContain(`(${hello.body.length} bytes)`);
    expect(message).toContain(hello.reason);
    expect(message).toContain("retain mode could not be ruled out");
    expect(message).toContain("2 protocol file(s)");
  });

  test(`synchronize() --sweep-exchange-files: still refuses a peer hello that is ${hello.kind} without --force-retain-sweep`, async () => {
    const run = await sweepUnreadableHello(hello.body, false);
    expect(run.err).toBeInstanceOf(hello.bareError);
    expect(run.deleted).toHaveLength(0);
    expect(run.files.has(`/test/${run.peerHelloName}`)).toBe(true);
    expect(run.files.has(`/test/${run.staleLock}`)).toBe(true);
    expect(
      run.logs.some((l) => l.message.includes("retain mode could not")),
    ).toBe(false);
  });
}

// The longest name a listing admits, every byte a control character the
// display escape widens fourfold, sized to the hello body it names.
const controlCharacterHelloName = (body: Buffer): string => {
  const suffix = sizedControlName("", "hello", body.length);
  return `${"\x01".repeat(255 - suffix.length)}${suffix}`;
};

const FORCE_RETAIN_SWEEP_STEP =
  "A peer hello could not be read, so retain mode cannot be ruled out and " +
  "--sweep-exchange-files will not delete anything. If no other exchange " +
  "uses this folder, re-run with --force-retain-sweep to delete this " +
  "exchange's files in it, including any retained transcript.";

test("synchronize() --sweep-exchange-files: the oversized-hello refusal renders the class step, then the force step, then the hello's name and folder", async () => {
  const name = controlCharacterHelloName(UNREADABLE_HELLOS[0].body);
  const run = await sweepUnreadableHello(
    UNREADABLE_HELLOS[0].body,
    false,
    name,
  );
  expect(run.err).toBeInstanceOf(FrameSizeExceededError);
  const links = sanitizeErrorForDisplay(run.err).split("\ncaused by: ");
  expect(links[0]).toMatch(/refusing to read it$/);
  expect(links[1]).toMatch(/^Confirm the shared folder is dedicated/);
  expect(links[2]).toBe(FORCE_RETAIN_SWEEP_STEP);
  expect(links.slice(3)).toEqual([
    `control file: ${shownName(name)}`,
    "shared folder: /test",
  ]);
  expect(statesItsOwnNextStep(run.err)).toBe(true);
});

test("synchronize() --sweep-exchange-files: the malformed-hello refusal renders the force step, then the hello's name and folder", async () => {
  const name = controlCharacterHelloName(UNREADABLE_HELLOS[1].body);
  const run = await sweepUnreadableHello(
    UNREADABLE_HELLOS[1].body,
    false,
    name,
  );
  expect(run.err).toBeInstanceOf(UsageError);
  const links = sanitizeErrorForDisplay(run.err).split("\ncaused by: ");
  expect(links[0]).toMatch(/^a control file has a malformed payload: /);
  expect(links.slice(1)).toEqual([
    FORCE_RETAIN_SWEEP_STEP,
    `control file: ${shownName(name)}`,
    "shared folder: /test",
  ]);
  expect(statesItsOwnNextStep(run.err)).toBe(true);
});

test("synchronize() --sweep-exchange-files --force-retain-sweep: a stalled peer-hello read stays terminal and deletes nothing", async () => {
  const peerHelloName = helloName("peer-uuid", RETAIN_HELLO_BODY);
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, { pollingFrequency: 10 });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true;
  conn.options.forceRetainSweep = true;
  files.set(`/test/${peerHelloName}`, RETAIN_HELLO_BODY);
  const origGet = client.get.bind(client);
  client.get = async (p: string, options: GetOptions) => {
    if (p.endsWith(peerHelloName))
      throw new TransportOperationStalledError("hello read made no progress");
    return origGet(p, options);
  };
  const deleted: string[] = [];
  client.delete = async (p: string) => {
    deleted.push(p);
  };

  await expect(conn.synchronize()).rejects.toBeInstanceOf(
    TransportOperationStalledError,
  );
  expect(deleted).toHaveLength(0);
});

test("synchronize() --sweep-exchange-files: sweeps a second peer hello, overriding the I1 concurrent-session guard", async () => {
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    timeToLiveMs: 120,
  });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true;
  // Two peer hellos -- without the flag this is the I1 "other sessions using
  // this path?" error. Both advertise delete mode, so there is no retain signal
  // and the bare flag sweeps them.
  files.set(`/test/${helloName("peerA")}`, LOCK_HELLO_BODY);
  files.set(`/test/${helloName("peerB")}`, LOCK_HELLO_BODY);

  const deleted: string[] = [];
  const origDelete = client.delete.bind(client);
  client.delete = async (p: string) => {
    deleted.push(p);
    return origDelete(p);
  };

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  // No I1 error: both peer hellos were swept and the initiator then timed out.
  expect(err).not.toBeInstanceOf(UsageError);
  expect(deleted).toContain(`/test/${helloName("peerA")}`);
  expect(deleted).toContain(`/test/${helloName("peerB")}`);
});

test("synchronize() --sweep-exchange-files: a bare empty-id hello is swept, not adopted as the peer hello", async () => {
  // A planted "-hello-<n>.json" has an empty id. It must be treated as an
  // unexpected protocol file (swept under the flag), never adopted as a peer
  // hello -- which would otherwise commit rendezvous to peerId="".
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    timeToLiveMs: 120,
  });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true;
  const barePath = `/test/${helloName("")}`;
  files.set(barePath, LOCK_HELLO_BODY);

  const deleted: string[] = [];
  const origDelete = client.delete.bind(client);
  client.delete = async (p: string) => {
    deleted.push(p);
    return origDelete(p);
  };

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  // Swept (not adopted), then the initiator timed out waiting for a real peer.
  expect(err).not.toBeInstanceOf(UsageError);
  expect(deleted).toContain(barePath);
  expect(files.has(barePath)).toBe(false);
});

test("synchronize() --sweep-exchange-files --force-retain-sweep: no danger warning when there is nothing to delete", async () => {
  // Local retain mode is the only retain signal and the directory holds no peer
  // protocol files, so the sweep deletes nothing. The danger warning must not
  // fire (it would otherwise claim to permanently delete 0 protocol files).
  const deleted: string[] = [];
  const [, logs] = await withCapturedLogs(async () => {
    const { client } = makeMockClient();
    const conn = await makeConnectedConn(client, {
      pollingFrequency: 10,
      timeToLiveMs: 120,
    });
    conn.id = "me";
    conn.options.sweepExchangeFiles = true;
    conn.options.forceRetainSweep = true;
    // Local retain mode (the lone signal); set the flags it implies so the
    // synchronize() retain preconditions do not fire first.
    conn.options.retainFiles = true;
    conn.options.locklessRendezvous = true;
    conn.options.timestampInFilename = true;

    const origDelete = client.delete.bind(client);
    client.delete = async (p: string) => {
      deleted.push(p);
      return origDelete(p);
    };

    // Empty directory: nothing to sweep, then the initiator times out.
    await conn.synchronize().catch(() => {});
  });
  expect(deleted).toHaveLength(0);
  expect(
    logs.filter((l) =>
      /permanently deleting|destructive and irreversible/i.test(l.message),
    ),
  ).toHaveLength(0);
});

test("synchronize() --sweep-exchange-files: a close() during the retain-signal inspection shows as a clean shutdown, not retain-uncertain", async () => {
  // A close() racing the bounded hello-body inspection aborts the gate read with
  // the ConnectionClosedError reason. That must propagate as a clean shutdown
  // (exit 69), NOT be masked as a retain-uncertain UsageError (exit 64).
  const { client, files } = makeMockClient();
  const conn = await makeConnectedConn(client, {
    // Large frequency so the gate parks on its retry backoff until the abort.
    pollingFrequency: 10_000,
    timeToLiveMs: 60_000,
  });
  conn.id = "me";
  conn.options.sweepExchangeFiles = true; // bare flag, delete-mode party
  // A peer hello is present, so the inspection enters the gate read; get() parks
  // (always throws) so the gate retries via cancellableDelay until the abort.
  files.set(`/test/${helloName("peer", RETAIN_HELLO_BODY)}`, RETAIN_HELLO_BODY);
  let reachedGate!: () => void;
  const parked = new Promise<void>((r) => (reachedGate = r));
  client.get = async () => {
    reachedGate();
    throw new Error("partial sync; retry");
  };

  const outcome = conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  await parked;
  await expect(conn.close()).resolves.toBeUndefined();

  const err = await outcome;
  expect(err).toBeInstanceOf(ConnectionClosedError);
  expect(err).not.toBeInstanceOf(UsageError);
});

// Helper: a retain/lockless split connection placed directly into the
// post-open, pre-rendezvous state (mirrors makeRetainConn but with distinct
// inbound and outbound directories and without a pre-set peerId, so
// synchronize() runs).
function makeSplitConn(
  client: FileTransportClient,
  id: string,
  inbound: string,
  outbound: string,
  timeToLiveMs = 1_000,
): FileSyncConnection {
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + timeToLiveMs),
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
    peerId: id,
  });
  conn.connected = true;
  conn.path = inbound;
  conn.outbound = outbound;
  return conn;
}

test("synchronize() (split): a leftover lock in the OUTBOUND directory fails the clean-start guard", async () => {
  // The entry guard applies to BOTH halves: a protocol file retain mode does
  // not ignore is a terminal usage error even though the inbound directory is
  // clean.
  const { client, files } = makeMockClient();
  files.set("/out/me-peer-lock.json", Buffer.alloc(0));
  const conn = makeSplitConn(client, "me", "/in", "/out");

  await expect(conn.synchronize()).rejects.toBeInstanceOf(UsageError);
});

test("synchronize() (split): an earlier exchange's message in the OUTBOUND directory is ignored and kept", async () => {
  const { client, files } = makeMockClient();
  const leftover = "/out/me-20260101T000000-000-12.json";
  files.set(leftover, Buffer.from("x".repeat(12)));
  const conn = makeSplitConn(client, "me", "/in", "/out", 80);

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).not.toBeInstanceOf(UsageError);
  expect((err as Error).message).toContain("Your partner did not arrive");
  expect(files.has(leftover)).toBe(true);
});

test("synchronize() (split): an orphaned temp in the OUTBOUND directory is swept, not rejected", async () => {
  // A crashed in-flight write (temp-<uuidv4()>.tmp) in outbound is swept at
  // entry like the inbound one, so it never trips the clean-start guard; the
  // rendezvous then times out only because no peer arrives.
  const { client, files } = makeMockClient();
  const tempName = "temp-00000000-0000-4000-8000-000000000000.tmp";
  files.set(`/out/${tempName}`, Buffer.alloc(0));
  const conn = makeSplitConn(client, "me", "/in", "/out", 80);

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(UsageError);
  expect((err as Error).message).toContain("Your partner did not arrive");
  expect(files.has(`/out/${tempName}`)).toBe(false);
});

for (const sweepExchangeFiles of [false, true]) {
  test(`synchronize() (split): a refused entry keeps the orphaned temps in both directories (sweep flag ${sweepExchangeFiles})`, async () => {
    // With no flag the leftover outbound lock trips the strict-empty guard;
    // with the flag, local retain mode refuses without --force-retain-sweep.
    const { client, files } = makeMockClient();
    const inTemp = `/in/${ORPHAN_TEMP_NAME}`;
    const outTemp = "/out/temp-77777777-7777-4777-8777-777777777777.tmp";
    files.set(inTemp, Buffer.alloc(0));
    files.set(outTemp, Buffer.alloc(0));
    files.set("/out/me-peer-lock.json", Buffer.alloc(0));
    const conn = makeSplitConn(client, "me", "/in", "/out");
    conn.options.sweepExchangeFiles = sweepExchangeFiles;

    await expect(conn.synchronize()).rejects.toBeInstanceOf(UsageError);
    expect(files.has(inTemp)).toBe(true);
    expect(files.has(outTemp)).toBe(true);
  });
}

test("synchronize() (split): an accepted entry sweeps the orphaned temps in both directories", async () => {
  const { client, files } = makeMockClient();
  const inTemp = `/in/${ORPHAN_TEMP_NAME}`;
  const outTemp = "/out/temp-77777777-7777-4777-8777-777777777777.tmp";
  files.set(inTemp, Buffer.alloc(0));
  files.set(outTemp, Buffer.alloc(0));
  const conn = makeSplitConn(client, "me", "/in", "/out", 80);

  const err = await conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).not.toBeInstanceOf(UsageError);
  expect((err as Error).message).toContain("Your partner did not arrive");
  expect(files.has(inTemp)).toBe(false);
  expect(files.has(outTemp)).toBe(false);
});

test("synchronize() (split): a partner hello with this run's own name in the INBOUND directory is named at the peer timeout", async () => {
  // In a split scope this party's hello is written to outbound only, so a
  // hello in inbound with its exact name is a partner using the same peer_id.
  const { client, files } = makeMockClient();
  const conn = makeSplitConn(client, "me", "/in", "/out", 300);
  const sync = conn.synchronize().then(
    () => undefined,
    (e: unknown) => e,
  );
  let ownHello: string | undefined;
  await vi.waitFor(() => {
    ownHello = [...files.keys()].find(
      (path) => path.startsWith("/out/me-hello-") && path.endsWith(".json"),
    );
    expect(ownHello).toBeDefined();
  });
  const name = ownHello!.slice("/out/".length);
  files.set(`/in/${name}`, files.get(ownHello!)!);

  const err = await sync;
  expect(err).not.toBeInstanceOf(UsageError);
  expect(isPeerWaitTimeout(err)).toBe(true);
  const message = (err as Error).message;
  expect(message).toContain("a file with this side's name appeared");
  expect(message.endsWith(`The ignored file: ${name}`)).toBe(true);
  expect(failureCauseOf(err)).toMatchObject({
    kind: "partner-never-arrived",
    sharedName: true,
  });
});

test("synchronize() (split): a configured outbound without retain mode is rejected", async () => {
  // Library-level defense-in-depth: the config schema rejects split-without-
  // retain, but a direct caller that sets conn.outbound without retainFiles must
  // still be stopped before reaching a lock/delete path that would rename across
  // the two directories.
  const { client } = makeMockClient();
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 1_000),
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    // retainFiles intentionally omitted (defaults to false)
  });
  conn.connected = true;
  conn.path = "/in";
  conn.outbound = "/out";

  await expect(conn.synchronize()).rejects.toBeInstanceOf(UsageError);
});
