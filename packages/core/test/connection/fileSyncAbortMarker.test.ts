import { expect, test, vi } from "vitest";

import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";
import type { FileDropConnectionConfig } from "@alcove/connection-settings/connection";
import {
  PeerAbortError,
  ConnectionError,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  serializeFileSyncMessage,
  MESSAGE_TYPE_OBJECT,
} from "@alcove/connection/fileSyncFraming";
import {
  fromEventConnection,
  type MessageConnection,
} from "@alcove/connection/messageConnection";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { exchangeTerms } from "../../src/protocolSetup.ts";
import { PROTOCOL_VERSION } from "@alcove/connection/versionHello";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";
import { toBase64Url } from "@alcove/crypto-primitives/crypto";
import {
  abortMarkerBody,
  abortMarkerName,
} from "@alcove/file-sync/abortMarker";
import { abortNameFor } from "@alcove/file-sync/testing/fileSyncConnectionFixture";
import { makeMockClient } from "@alcove/file-sync/testing/memoryFileTransport";

// Short marker-write / decision-grace budget mirrored from the production
// constant ABORT_MARKER_WRITE_BUDGET_MS (module-private), referenced here so the
// fake-timer "hung write" assertion advances past the same window the code uses.
const WRITE_BUDGET_MS = 5000;

// Mirrored from the production constant ABORT_MARKER_MAX_BYTES (module-private)
// so the boundary pair below plants markers exactly on and one byte past it.
const MARKER_MAX_BYTES = 1024;

const TOKEN_SELF = new Uint8Array(32).fill(0x11);
const TOKEN_PEER = new Uint8Array(32).fill(0x22);

const TEST_DIR = "/test";

// The in-memory transport with an op log, so a test can assert ordering (the
// marker rename completed before the transport was ended), and with writes that
// reject once end() has run, as on a real transport whose channel end()
// destroyed. Optionally delays writes (to race a missing await) or hangs them
// forever (for the write-budget tests).
function makeAbortTestClient(opts?: {
  writeDelayMs?: number;
  hangWrite?: boolean;
}): {
  client: FileTransportClient;
  files: Map<string, Buffer>;
  ops: string[];
} {
  const ops: string[] = [];
  const { client, files } = makeMockClient({
    ...opts,
    ops,
    rejectWritesAfterEnd: true,
    withBeginTeardown: true,
  });
  return { client, files, ops };
}

async function makeArmedConn(
  client: FileTransportClient,
  opts?: {
    retainFiles?: boolean;
    inactivityTimeoutMs?: number;
    arm?: boolean;
    peerId?: string;
  },
): Promise<FileSyncConnection> {
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 5,
    verbose: -1,
  });
  const config: FileDropConnectionConfig = {
    channel: "filedrop",
    path: TEST_DIR,
    options: {
      inactivityTimeoutMs: opts?.inactivityTimeoutMs ?? 200,
      ...(opts?.retainFiles ? { retainFiles: true } : {}),
    },
  };
  await conn.open(config);
  // peerId is normally committed by synchronize(); the read-side tests set it
  // directly to drive poll() without a full rendezvous (mirroring the existing
  // poll() tests in packages/file-sync/test/fileSyncConnection.test.ts).
  if (opts?.peerId !== undefined) conn.peerId = opts.peerId;
  if (opts?.arm !== false) conn.armAbort(TOKEN_SELF, TOKEN_PEER);
  return conn;
}

const PEER_ID = "peer-test";
const peerMarkerName = abortMarkerName(PEER_ID, TOKEN_PEER);
const peerMarkerPath = `${TEST_DIR}/${peerMarkerName}`;
const PEER_MARKER_BYTES = abortMarkerBody(TOKEN_PEER).length;

// Plants a peer marker holding `token`, named for its own byte count.
function plantPeerMarker(files: Map<string, Buffer>, token: Uint8Array): void {
  const body = Buffer.from(
    JSON.stringify({
      version: 1,
      token: toBase64Url(token as Uint8Array<ArrayBuffer>),
    }),
  );
  files.set(`${TEST_DIR}/${abortNameFor(PEER_ID, body)}`, body);
}

// A peer marker that would verify, padded with insignificant JSON whitespace
// to occupy exactly `size` bytes in the listing.
function paddedPeerMarker(size: number): Buffer {
  const body = JSON.stringify({ version: 1, token: toBase64Url(TOKEN_PEER) });
  const padding = size - body.length;
  if (padding < 0)
    throw new Error(`a verifying marker cannot fit in ${size} bytes`);
  return Buffer.from(`${body.slice(0, -1)}${" ".repeat(padding)}}`);
}

function nextError(conn: FileSyncConnection, ms = 1000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    conn.once("error", resolve);
    const t = setTimeout(
      () => reject(new Error("no error emitted within timeout")),
      ms,
    );
    if (typeof t.unref === "function") t.unref();
  });
}

// Polls for `ms` and returns every error emitted in that window (expected empty
// for the ignore paths). Stops the poller before returning.
async function pollAndCollectErrors(
  conn: FileSyncConnection,
  ms = 60,
): Promise<unknown[]> {
  const errors: unknown[] = [];
  conn.on("error", (e) => errors.push(e));
  conn.start();
  await new Promise((r) => setTimeout(r, ms));
  conn.stop();
  return errors;
}

// Drives the bridge fail() path: emitting "error" on the connection while the
// fromEventConnection bridge is listening runs QueuedMessageConnection.fail(),
// which fire-and-forgets conn.close() -- exactly the teardown that races a
// marker write issued from the orchestrator's catch. Returns the bridge so the
// caller can close() it (the doCleanup analogue).
function driveFault(conn: FileSyncConnection, err: ConnectionError) {
  const mc = fromEventConnection(conn);
  conn.emit("error", err);
  return mc;
}

const markerName = (conn: FileSyncConnection) =>
  abortMarkerName(conn.id, TOKEN_SELF);
const markerPath = (conn: FileSyncConnection) =>
  `${TEST_DIR}/${markerName(conn)}`;
/** The path of the one message `conn` has in the folder. */
function messagePath(
  files: Map<string, Buffer>,
  conn: FileSyncConnection,
): string {
  const own = [...files.keys()].filter((name) =>
    name.startsWith(`${TEST_DIR}/${conn.id}-`),
  );
  expect(own).toHaveLength(1);
  return own[0];
}

// --- organic fault writes the marker, before ending the transport ------------

for (const retainFiles of [false, true]) {
  const mode = retainFiles ? "retain" : "delete";
  test(
    `organic fault in ${mode} mode writes the abort marker and the write ` +
      `completes before the transport is ended (the tight teardown window)`,
    async () => {
      const { client, files, ops } = makeAbortTestClient({ writeDelayMs: 20 });
      const conn = await makeArmedConn(client, { retainFiles });

      // 1. A connection-originated fault fire-and-forgets close() (parks on the
      //    abort decision) BEFORE the error reaches the orchestrator's catch.
      const mc = driveFault(
        conn,
        new ConnectionError("synthetic transport fault", "transport"),
      );

      // 2. The catch's single gated trigger.
      await conn.writeAbortMarker().catch(() => {});

      // 3. doCleanup: seal (a no-op now) then close the layers.
      conn.sealAbort();
      await mc.close();
      await conn.close();

      // The marker landed, with this party's self token in the envelope, under
      // a name that states its byte count.
      const body = files.get(markerPath(conn));
      expect(body).toBeDefined();
      expect(JSON.parse(body!.toString())).toEqual({
        version: 1,
        token: toBase64Url(TOKEN_SELF),
      });
      expect(markerName(conn)).toBe(`${conn.id}-abort-${body!.length}.json`);

      // Assert WHICH resolution ran: the abort rename is in the op log (the
      // "write" decision fired), and it completed strictly before end() -- so a
      // forgotten-trigger or an end()-before-await regression is not green.
      const renameIdx = ops.indexOf(`rename:${markerName(conn)}`);
      const endIdx = ops.indexOf("end");
      expect(renameIdx).toBeGreaterThanOrEqual(0);
      expect(endIdx).toBeGreaterThanOrEqual(0);
      expect(renameIdx).toBeLessThan(endIdx);
    },
  );
}

test("a close() entered after the write decision still waits for the marker write in flight", async () => {
  const { client, files, ops } = makeAbortTestClient({ writeDelayMs: 20 });
  const conn = await makeArmedConn(client);

  // The write resolves the decision as it starts, so this close() finds it
  // already resolved while the write is still in flight.
  const write = conn.writeAbortMarker().catch(() => {});
  await conn.close();
  await write;

  expect(files.has(markerPath(conn))).toBe(true);
  const renameIdx = ops.indexOf(`rename:${markerName(conn)}`);
  const endIdx = ops.indexOf("end");
  expect(renameIdx).toBeGreaterThanOrEqual(0);
  expect(renameIdx).toBeLessThan(endIdx);
});

// --- teardown signal: exempt the teardown re-dial from the reconnection cap ---

test("teardown is signaled to the transport before the marker write's put, and at close()", async () => {
  // A session-holding transport that bounds its mid-exchange reconnections caps the
  // number of re-dials; a teardown re-dial (the abort-marker write, the drain) must
  // be EXEMPT so the fast-fail marker still lands even when a capping server just
  // spent the budget. The write signals beginTeardown BEFORE issuing its put -- the
  // race-proof guarantee, because a catch-path write can run before close() sets
  // the flag -- and close() signals it too, for the terminal-frame drain.
  const { client, ops } = makeAbortTestClient();
  const conn = await makeArmedConn(client);

  await conn.writeAbortMarker().catch(() => {});
  const beginIdx = ops.indexOf("beginTeardown");
  const putIdx = ops.findIndex((o) => o.startsWith("put-start:"));
  expect(beginIdx).toBeGreaterThanOrEqual(0);
  expect(putIdx).toBeGreaterThanOrEqual(0);
  expect(beginIdx).toBeLessThan(putIdx);

  // A clean close (no fault, no marker) still signals teardown at its top.
  const { client: cleanClient, ops: cleanOps } = makeAbortTestClient();
  const cleanConn = await makeArmedConn(cleanClient);
  cleanConn.sealAbort();
  await cleanConn.close();
  expect(cleanOps).toContain("beginTeardown");
});

// --- echo path: a PeerAbortError must NOT trigger a marker write -------------

test("the echo path seals without writing a marker (the waiting party does not echo)", async () => {
  const { client, files, ops } = makeAbortTestClient({ writeDelayMs: 20 });
  const conn = await makeArmedConn(client);

  // The read side raised a verified PeerAbortError; the bridge
  // fire-and-forgets close(), which parks on the decision.
  const mc = driveFault(conn, new PeerAbortError());

  // The CLI writes no marker in answer to a PeerAbortError.
  // doCleanup seals; close() proceeds promptly with no marker.
  conn.sealAbort();
  await mc.close();
  await conn.close();

  expect(files.has(markerPath(conn))).toBe(false);
  expect(ops.some((o) => o.startsWith("rename:"))).toBe(false);
});

// --- clean completion: seal, no marker, no grace delay -----------------------

test("clean completion seals the decision and closes without writing a marker", async () => {
  const { client, files } = makeAbortTestClient();
  const conn = await makeArmedConn(client);

  // No fault, so no fire-and-forget close(). doCleanup seals first, then closes.
  conn.sealAbort();
  await conn.close();

  expect(files.has(markerPath(conn))).toBe(false);
});

test("close() stops polling before it waits on the abort decision", async () => {
  const { client, files } = makeAbortTestClient();
  const conn = await makeArmedConn(client, { peerId: PEER_ID });
  conn.start();
  await new Promise((r) => setTimeout(r, 20));

  const closed = conn.close();
  // Let a poll already in flight when close() began finish.
  await new Promise((r) => setTimeout(r, 20));
  const body = serializeFileSyncMessage(
    MESSAGE_TYPE_OBJECT,
    0,
    Buffer.from(JSON.stringify({ late: true })),
  );
  const messagePath = `${TEST_DIR}/${PEER_ID}-${body.length}.json`;
  files.set(messagePath, body);
  await new Promise((r) => setTimeout(r, 50));

  expect(files.has(messagePath)).toBe(true);
  conn.sealAbort();
  await closed;
});

// --- short write budget: a hung write is abandoned, teardown still finishes ---

test("a hung marker write is abandoned within the short budget without hanging teardown", async () => {
  vi.useFakeTimers();
  try {
    const { client, files } = makeAbortTestClient({ hangWrite: true });
    // A 1-hour peer timeout: the marker write must NOT inherit it -- its own
    // few-second budget must win, which is the whole point of the short bound on
    // the local-FS/filedrop adapter (no per-op transport bound of its own).
    const conn = await makeArmedConn(client, {
      inactivityTimeoutMs: 60 * 60 * 1000,
    });

    const writeOutcome = conn.writeAbortMarker().then(
      () => "resolved",
      () => "rejected",
    );
    await vi.advanceTimersByTimeAsync(WRITE_BUDGET_MS + 50);
    expect(await writeOutcome).toBe("rejected");
    expect(files.has(markerPath(conn))).toBe(false);

    // close() (parked awaiting the now-rejected write) still completes.
    const closed = conn.close().then(() => "closed");
    await vi.advanceTimersByTimeAsync(WRITE_BUDGET_MS + 50);
    expect(await closed).toBe("closed");
  } finally {
    vi.useRealTimers();
  }
});

// --- read side: detect and verify a peer abort marker ------------------------

test("a valid peer abort marker raises a terminal PeerAbortError, never delivered as a message", async () => {
  const { client, files } = makeAbortTestClient();
  const conn = await makeArmedConn(client, { peerId: PEER_ID });
  plantPeerMarker(files, TOKEN_PEER);

  const data: unknown[] = [];
  conn.on("data", (d) => data.push(d));
  const errP = nextError(conn);
  conn.start();
  const err = await errP;
  conn.stop();

  expect(err).toBeInstanceOf(PeerAbortError);
  // Additive grammar: the marker is a control file (non-numeric terminal), so it
  // is never routed as a message.
  expect(data).toHaveLength(0);
});

test("close() after the peer's marker verified does not wait for the peer to take the last message", async () => {
  const { client, files } = makeAbortTestClient();
  const conn = await makeArmedConn(client, {
    peerId: PEER_ID,
    inactivityTimeoutMs: 60_000,
  });
  await conn.send({ a: 1 });
  const unread = messagePath(files, conn);
  expect(files.has(unread)).toBe(true);
  plantPeerMarker(files, TOKEN_PEER);
  const errP = nextError(conn);
  conn.start();
  expect(await errP).toBeInstanceOf(PeerAbortError);

  conn.sealAbort();
  await conn.close();
  expect(files.has(unread)).toBe(false);
});

test("close() still waits for the peer to take the last message beside a marker that does not verify", async () => {
  const { client, files } = makeAbortTestClient();
  const conn = await makeArmedConn(client, {
    peerId: PEER_ID,
    inactivityTimeoutMs: 60_000,
  });
  await conn.send({ a: 1 });
  const unread = messagePath(files, conn);
  plantPeerMarker(files, TOKEN_SELF);
  expect(await pollAndCollectErrors(conn)).toEqual([]);

  conn.sealAbort();
  let closed = false;
  const closing = conn.close().then(() => (closed = true));
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(closed).toBe(false);
  expect(files.has(unread)).toBe(true);
  files.delete(unread);
  await closing;
});

test("a partner's abort frame waiting beside its marker fails the run with the frame's cause", async () => {
  const { client, files } = makeAbortTestClient();
  const conn = await makeArmedConn(client, { peerId: PEER_ID });
  plantPeerMarker(files, TOKEN_PEER);
  const frame = Buffer.from(
    JSON.stringify({
      linkageTerms: { identity: "Party B" },
      decision: "abort",
      abortReasons: ["partner record count out of range"],
      protocolVersion: PROTOCOL_VERSION,
    }),
  );
  const body = serializeFileSyncMessage(MESSAGE_TYPE_OBJECT, 0, frame);
  files.set(`${TEST_DIR}/${PEER_ID}-${body.length}.json`, body);

  // This party's own terms send is not under test: a delete-mode send waits
  // for the partner to consume the file, and no partner runs here. The
  // poller starts at that send, as it would once the terms are written.
  const bridged = fromEventConnection(conn);
  const mc: MessageConnection = {
    send: async () => {
      conn.start();
    },
    receive: (timeoutMs) => bridged.receive(timeoutMs),
    close: () => bridged.close(),
  };
  const terms = { identity: "Party A" } as unknown as LinkageTerms;
  const err = await exchangeTerms(mc, "initiator", terms, 1).catch(
    (e: unknown) => e,
  );
  conn.sealAbort();
  await mc.close();

  expect(err).not.toBeInstanceOf(PeerAbortError);
  const rendered = sanitizeErrorForDisplay(err);
  expect(rendered).toContain(
    "Your partner stopped the exchange at the linkage terms",
  );
  expect(rendered).toContain("partner record count out of range");
  expect(rendered).not.toContain(new PeerAbortError().message);
});

test("an absent marker leaves the poll loop unchanged (no error)", async () => {
  const { client } = makeAbortTestClient();
  const conn = await makeArmedConn(client, { peerId: PEER_ID });
  const errors = await pollAndCollectErrors(conn);
  expect(errors).toHaveLength(0);
});

test("an oversized planted marker is refused at the pre-get() size check and never read", async () => {
  const { client, files, ops } = makeAbortTestClient();
  const conn = await makeArmedConn(client, { peerId: PEER_ID });
  // Larger than ABORT_MARKER_MAX_BYTES (1 KiB), even though it would otherwise
  // verify: the listed-size gate must refuse it before any get().
  const huge = Buffer.alloc(2048, 0x20);
  Buffer.from(
    JSON.stringify({ version: 1, token: toBase64Url(TOKEN_PEER) }),
  ).copy(huge);
  files.set(peerMarkerPath, huge);

  const errors = await pollAndCollectErrors(conn);
  expect(errors).toHaveLength(0);
  expect(ops.some((o) => o === `get:${peerMarkerName}`)).toBe(false);
});

// Under the genuine name, the only size read is the one the name states, so a
// verifying body padded past it is never read, up to and past the size cap.
test.each([
  ["one byte past its name's byte count", PEER_MARKER_BYTES + 1],
  ["at exactly the size cap", MARKER_MAX_BYTES],
  ["one byte over the size cap", MARKER_MAX_BYTES + 1],
])(
  "a verifying marker listed %s is not read or verified",
  async (_label, size) => {
    const { client, files, ops } = makeAbortTestClient();
    const conn = await makeArmedConn(client, { peerId: PEER_ID });
    files.set(peerMarkerPath, paddedPeerMarker(size));

    const errors = await pollAndCollectErrors(conn);
    expect(errors).toHaveLength(0);
    expect(ops).not.toContain(`get:${peerMarkerName}`);
  },
);

test("a verifying marker named for a byte count other than the genuine one is not read, and is an unexpected file", async () => {
  const { client, files, ops } = makeAbortTestClient();
  const padded = paddedPeerMarker(PEER_MARKER_BYTES + 1);
  const name = abortNameFor(PEER_ID, padded);

  const [errors, logs] = await withCapturedLogs(async () => {
    const conn = await makeArmedConn(client, { peerId: PEER_ID });
    files.set(`${TEST_DIR}/${name}`, padded);
    return pollAndCollectErrors(conn);
  });

  expect(errors).toEqual([]);
  expect(logs.filter((l) => l.message.includes(name))).toHaveLength(1);
  expect(ops).not.toContain(`get:${name}`);
});

test("a malformed (non-JSON / wrong-version) marker is ignored", async () => {
  const { client, files } = makeAbortTestClient();
  const conn = await makeArmedConn(client, { peerId: PEER_ID });
  // As long as the genuine name states, so it is read and fails the parse.
  files.set(
    peerMarkerPath,
    Buffer.from("}{ not json".padEnd(PEER_MARKER_BYTES, " ")),
  );
  expect(await pollAndCollectErrors(conn)).toHaveLength(0);

  files.set(
    peerMarkerPath,
    Buffer.from(JSON.stringify({ version: 2, token: toBase64Url(TOKEN_PEER) })),
  );
  expect(await pollAndCollectErrors(conn)).toHaveLength(0);
});

// --- reflection: a captured marker renamed to the other name does not validate

test("a self-role token presented as the peer marker does not validate (reflection)", async () => {
  // A `<self>-abort-<n>.json` captured and renamed to `<peerId>-abort-<n>.json`
  // holds the self-role token; the reader expects the peer-role token, so
  // it rejects.
  const { client, files } = makeAbortTestClient();
  const conn = await makeArmedConn(client, { peerId: PEER_ID });
  plantPeerMarker(files, TOKEN_SELF);
  expect(await pollAndCollectErrors(conn)).toHaveLength(0);
});

test("a token from a different session does not validate (no cross-session replay)", async () => {
  const { client, files } = makeAbortTestClient();
  const conn = await makeArmedConn(client, { peerId: PEER_ID });
  // A token unrelated to either armed token (a different session's ephemeral
  // key would produce exactly such an unrelated value).
  plantPeerMarker(files, new Uint8Array(32).fill(0x5a));
  expect(await pollAndCollectErrors(conn)).toHaveLength(0);
});

// --- unarmed window ----------------------------------------------------------

test("an unarmed reader recognizes a peer abort name without a warning and does not verify it", async () => {
  const { client, files } = makeAbortTestClient();
  const [errors, logs] = await withCapturedLogs(async () => {
    // Not armed: no session key yet.
    const conn = await makeArmedConn(client, { peerId: PEER_ID, arm: false });
    plantPeerMarker(files, TOKEN_PEER);
    return pollAndCollectErrors(conn);
  });
  expect(errors).toEqual([]);
  expect(logs).toEqual([]);
});

test("a foreign <other>-abort-<n>.json is an unexpected file, not an abort", async () => {
  const { client, files } = makeAbortTestClient();
  const body = Buffer.from(
    JSON.stringify({ version: 1, token: toBase64Url(TOKEN_PEER) }),
  );
  const name = abortNameFor("attacker", body);
  const [errors, logs] = await withCapturedLogs(async () => {
    const conn = await makeArmedConn(client, { peerId: PEER_ID });
    files.set(`${TEST_DIR}/${name}`, body);
    return pollAndCollectErrors(conn);
  });
  expect(errors).toEqual([]);
  expect(logs.filter((l) => l.message.includes(name))).toHaveLength(1);
});

// --- message suppression hook ------------------------------------------------

test("PeerAbortError states its own next step so the CLI suppresses the generic advisory", () => {
  // runProtocol reads this to skip the generic "retry without re-inviting"
  // advisory, leaving only the definitive message.
  expect(statesItsOwnNextStep(new PeerAbortError())).toBe(true);
});
