import { describe, expect, test, vi } from "vitest";
import { constants as bufferConstants } from "node:buffer";
import { v4 as uuidv4 } from "uuid";
import { default as EventEmitter } from "eventemitter3";

import {
  MAX_MESSAGE_SEQ,
  messageFilename,
  isRecognizedLoopFile,
  FileSyncMessageLoop,
  serverLostError,
  type MessageLoopDeps,
  type MessageLoopOptions,
} from "../src/fileSyncMessageLoop.ts";
import { FileSyncConnection } from "../src/fileSyncConnection.ts";
import type { FileTransportClient } from "../src/fileSyncConnection.ts";

import {
  serializeFileSyncMessage,
  MESSAGE_TYPE_BINARY,
  MESSAGE_TYPE_OBJECT,
} from "@alcove/connection/fileSyncFraming";
import {
  ackMarkerName,
  isMessageName,
  isProtocolGrammarName,
  parseMessageByteCount,
  parseTimestampedMessageNNN,
} from "../src/fileSyncNames.ts";
import {
  MAX_DERIVED_FRAME_BYTES,
  MAX_FRAME_SIZE_BYTES,
  ABORT_TOKEN_BYTES,
} from "@alcove/connection/frameSize";
import {
  partnerStoppedKeyExchange,
  unencryptedMessageRefused,
} from "@alcove/connection/keyExchangeAbort";
import { abortMarkerName } from "../src/abortMarker.ts";
import { MAX_DIRECTORY_ENTRIES } from "../src/transportOperationBounds.ts";
import { cancellableDelay } from "../src/internal/fileSyncConstants.ts";
import {
  reissueRename,
  sessionLostAgainError,
} from "../src/sftpOperationRecovery.ts";
import {
  ConnectionError,
  UsageError,
  BilateralModeMismatchError,
  PeerAbortError,
  FrameSizeExceededError,
  TransportOperationStalledError,
  TransportWriteIndeterminateError,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { getLoggerForVerbosity } from "@alcove/untrusted-text/logger";
import {
  installCapturedLogsInterceptor,
  withCapturedLogs,
} from "@alcove/untrusted-text/testing/capturedLogs";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { DISPLAY_TRUNCATION_MARKER } from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  driveUntilError,
  runPoller,
  makeRendezvousPair,
  makeRetainConn,
} from "../src/testing/fileSyncConnectionFixture.ts";
import {
  capReadsAtMaxBytes,
  makeMockClient,
  type MockClientOptions,
} from "../src/testing/memoryFileTransport.ts";

// Every loop shares one named logger, which binds its methods when it is made.
installCapturedLogsInterceptor();

describe("messageFilename", () => {
  test("no-timestamp form is <id>-<byteCount>.json", () => {
    expect(
      messageFilename({
        id: "alice",
        timestampInFilename: false,
        byteCount: 42,
        seq: 3,
        ts: Date.UTC(2026, 0, 2, 3, 4, 5),
      }),
    ).toBe("alice-42.json");
  });

  test("timestamped form is <id>-<ts>-<counter>-<byteCount>.json", () => {
    expect(
      messageFilename({
        id: "bob",
        timestampInFilename: true,
        byteCount: 100,
        seq: 5,
        ts: Date.UTC(2026, 0, 2, 3, 4, 5),
      }),
    ).toBe("bob-20260102T030405-005-100.json");
  });

  test("counter zero-pads to three digits and widens past 999", () => {
    const ts = Date.UTC(2026, 0, 2, 3, 4, 5);
    expect(
      messageFilename({
        id: "bob",
        timestampInFilename: true,
        byteCount: 7,
        seq: 7,
        ts,
      }),
    ).toBe("bob-20260102T030405-007-7.json");
    expect(
      messageFilename({
        id: "bob",
        timestampInFilename: true,
        byteCount: 7,
        seq: 1000,
        ts,
      }),
    ).toBe("bob-20260102T030405-1000-7.json");
  });
});

describe("isRecognizedLoopFile", () => {
  const self = "alice";
  const peer = "bob";
  const helloNames = { self: "alice-hello-48.json", peer: "bob-hello-47.json" };
  const recognized = (
    name: string,
    snapshot: ReadonlySet<string> = new Set(),
  ) => isRecognizedLoopFile(name, self, peer, snapshot, helloNames);
  const abortName = (id: string) =>
    abortMarkerName(id, new Uint8Array(ABORT_TOKEN_BYTES));

  test("a foreign file snapshotted at entry is tolerated", () => {
    const snapshot = new Set(["leftover.txt"]);
    expect(recognized("leftover.txt", snapshot)).toBe(true);
    expect(recognized("leftover.txt")).toBe(false);
  });

  test("the protocol's own temp shape is recognized, a foreign temp is not", () => {
    expect(recognized(`temp-${uuidv4()}.tmp`)).toBe(true);
    expect(recognized("temp-notauuid.tmp")).toBe(false);
  });

  test("both expected abort markers are recognized by exact name, a foreign one or another count is not", () => {
    expect(recognized(abortName("alice"))).toBe(true);
    expect(recognized(abortName("bob"))).toBe(true);
    expect(recognized(abortName("eve"))).toBe(false);
    expect(recognized("bob-abort-80.json")).toBe(false);
    expect(recognized("alice-abort-0.json")).toBe(false);
  });

  // Any own-prefixed name with a numeric terminal is admitted as an own
  // message, so the exact-name match is pinned on the peer's prefix.
  test("hellos match the names rendezvous agreed on only", () => {
    expect(recognized("alice-hello-48.json")).toBe(true);
    expect(recognized("bob-hello-47.json")).toBe(true);
    expect(recognized("bob-hello-48.json")).toBe(false);
    expect(recognized("bob-x-hello-48.json")).toBe(false);
  });

  test("before rendezvous agrees on names, no hello or sentinel is recognized", () => {
    for (const name of ["bob-hello-47.json", "bob-joining-47.json"])
      expect(isRecognizedLoopFile(name, self, peer, new Set(), undefined)).toBe(
        false,
      );
  });

  test("both joining sentinels match their agreed hello's name only", () => {
    expect(recognized("bob-joining-47.json")).toBe(true);
    expect(recognized("alice-joining-48.json")).toBe(true);
    expect(recognized("bob-joining-48.json")).toBe(false);
    expect(recognized("bob-x-joining-47.json")).toBe(false);
    expect(recognized("carol-joining-47.json")).toBe(false);
  });

  test("the lock matches by exact name in either arrival order", () => {
    expect(recognized("alice-bob-lock.json")).toBe(true);
    expect(recognized("bob-alice-lock.json")).toBe(true);
    expect(recognized("alice-x-lock.json")).toBe(false);
  });

  test("an own numeric terminal is recognized but a peer numeric terminal is not", () => {
    expect(recognized("alice-100.json")).toBe(true);
    expect(recognized("bob-100.json")).toBe(false);
    // The malformed peer shape this scoping keeps out: the retain-mode message
    // scan reads no NNN from it, so it is the scan's rejection rather than a
    // file this baseline calls legitimate.
    expect(recognized("bob-foo-5.json")).toBe(false);
    expect(parseTimestampedMessageNNN("bob-foo-5.json")).toBeUndefined();
  });

  test("an ack is recognized only when its inner target is a legal name", () => {
    expect(recognized("bob-alice-hello-48-ack.json")).toBe(true);
    expect(recognized("alice-bob-hello-47-ack.json")).toBe(true);
    expect(recognized("alice-bob-hello-48-ack.json")).toBe(false);
    expect(recognized("bob-alice-50-ack.json")).toBe(true);
    expect(recognized("alice-x-y-ack.json")).toBe(false);
  });

  test("a conflict copy of a protocol file is not recognized", () => {
    expect(recognized("alice-100 (conflicted copy).json")).toBe(false);
  });
});

// --- FileSyncMessageLoop coordinator ------------------------------------------
//
// Drives the stateful loop directly with stub deps and an in-memory
// FileTransportClient, asserting what the class-level poll()/send() tests reach
// only indirectly: that deps.emit is the sole emission channel (no local
// EventEmitter), the send/ack/recv counter commit points, the poller
// lifecycle/terminality, the inboundFrameCap clamp and read gate, the
// seven-field session reset, and the abort-armed gate on the peer-marker read.

const DIR = "/loop";
const SELF = "self";
const PEER = "peer";
const HELLO_NAMES = {
  self: `${SELF}-hello-48.json`,
  peer: `${PEER}-hello-48.json`,
};

// The on-disk bytes of a peer JSON message in the binary envelope poll() reads.
const objectMessage = (payload: unknown, seq = 0): Buffer =>
  serializeFileSyncMessage(
    MESSAGE_TYPE_OBJECT,
    seq,
    Buffer.from(JSON.stringify(payload)),
  );

interface EmittedEvent {
  event: "data" | "error";
  arg: unknown;
  // The loop's own pollerActive at the moment of emit, so a terminal path can be
  // pinned to "cleared before the error emit".
  pollerActiveAtEmit: boolean;
}

// The loop's owned counters, reached through an `as unknown as` cast (they are
// private on the class; seq and lastSentFile are public).
type LoopInternals = {
  pollerActive: boolean;
  recvSeq: number;
  lastAckedNNN: number;
  consecutiveEnoentCount: number;
  indeterminateWrite:
    { seq: number; error: TransportWriteIndeterminateError } | undefined;
  inboundFrameCap: number | undefined;
  readGateBytes(): number;
  warnedUnexpectedFiles: Set<string>;
  poll(): Promise<void>;
};
const internals = (loop: FileSyncMessageLoop): LoopInternals =>
  loop as unknown as LoopInternals;

interface LoopFixture {
  loop: FileSyncMessageLoop;
  // The transport the loop was built on, so a case can replace one method for a
  // per-call behavior the shared MockClientOptions do not express.
  client: FileTransportClient;
  files: Map<string, Buffer>;
  emitted: EmittedEvent[];
  options: MessageLoopOptions;
  responsibleFiles: Set<string>;
  foreignFileSnapshot: Set<string>;
  state: {
    role: string;
    connected: boolean;
    abortArmed: boolean;
    verify: () => Promise<boolean>;
    verifyCalls: number;
    emitDataThrows: boolean;
    peerId: string;
  };
  // The peer-inactivity budget send() arms per wait, mutable so a case can give
  // the wait a budget it can actually spend within the test.
  budget: { ms: number };
  // Drives one poll cycle: arms pollerActive (as start() would) then runs poll().
  pollOnce(): Promise<void>;
}

const baseOptions = (): MessageLoopOptions => ({
  retainFiles: false,
  timestampInFilename: false,
  // Set huge so a success-path reschedule never fires during a test; stop()
  // clears the one pending timer.
  pollingFrequency: 3_600_000,
});

function makeLoop(
  overrides: Partial<MessageLoopOptions> = {},
  clientOpts: MockClientOptions = {},
  files: Map<string, Buffer> = new Map(),
): LoopFixture {
  const options: MessageLoopOptions = { ...baseOptions(), ...overrides };
  const responsibleFiles = new Set<string>();
  const foreignFileSnapshot = new Set<string>();
  const controller = new AbortController();
  const budget = { ms: 60_000 };
  const { client } = makeMockClient({
    createExclusiveBehavior: "noop",
    ...clientOpts,
    files,
  });
  const log = getLoggerForVerbosity("loop-test", -1);
  const emitted: EmittedEvent[] = [];
  const state = {
    role: "self-role",
    connected: true,
    abortArmed: false,
    verify: async () => false,
    verifyCalls: 0,
    emitDataThrows: false,
    peerId: PEER,
  };
  // The loop reference is needed inside emit to read pollerActive at emit time,
  // so it is filled in after construction.
  const holder: { loop?: FileSyncMessageLoop } = {};
  const deps: MessageLoopDeps = {
    responsibleFiles,
    foreignFileSnapshot,
    startupIgnoredFiles: new Set<string>(),
    client: () => client,
    id: () => SELF,
    role: () => state.role,
    log: () => log,
    options: () => options,
    partnerWait: () => ({
      ms: budget.ms,
      limit: "setting",
      atDefault: false,
      throughStep: false,
    }),
    inactivityBudgetMs: () => budget.ms,
    pollIntervalMs: () => options.pollingFrequency,
    path: () => DIR,
    outbound: () => undefined,
    peerId: () => state.peerId,
    helloNames: () => HELLO_NAMES,
    connected: () => state.connected,
    abortArmed: () => state.abortArmed,
    signal: () => controller.signal,
    wait: (ms) => cancellableDelay(ms, controller.signal),
    emit: (event, arg) => {
      emitted.push({
        event,
        arg,
        pollerActiveAtEmit: (
          holder.loop as unknown as { pollerActive: boolean }
        ).pollerActive,
      });
      if (event === "data" && state.emitDataThrows)
        throw new Error("emit(data) failed");
      return true;
    },
    writeAck: async (dir, originalName) => {
      const name = ackMarkerName(SELF, originalName);
      files.set(`${dir}/${name}`, Buffer.alloc(0));
      return name;
    },
    verifyPeerAbortMarker: async () => {
      state.verifyCalls += 1;
      return state.verify();
    },
  };
  const loop = new FileSyncMessageLoop(deps);
  holder.loop = loop;
  return {
    loop,
    client,
    files,
    emitted,
    options,
    responsibleFiles,
    foreignFileSnapshot,
    state,
    budget,
    pollOnce: async () => {
      internals(loop).pollerActive = true;
      await internals(loop).poll();
    },
  };
}

// A delete-mode peer message file name (<peer>-<byteCount>.json) plus its body,
// planted so a single poll selects and delivers it.
function plantDeleteMessage(
  files: Map<string, Buffer>,
  payload: unknown,
  peer = PEER,
): void {
  const body = objectMessage(payload, 0);
  files.set(`${DIR}/${peer}-${body.length}.json`, body);
}

// A retain-mode peer message file (<peer>-<ts>-000-<byteCount>.json), whose NNN
// segment must match recvSeq (0) for poll() to select it.
function plantRetainMessage(
  files: Map<string, Buffer>,
  payload: unknown,
): string {
  const body = objectMessage(payload, 0);
  const name = messageFilename({
    id: PEER,
    timestampInFilename: true,
    byteCount: body.length,
    seq: 0,
    ts: Date.UTC(2026, 0, 2, 3, 4, 5),
  });
  files.set(`${DIR}/${name}`, body);
  return name;
}

describe("FileSyncMessageLoop emit routing", () => {
  test("delivers messages only through deps.emit and holds no EventEmitter", async () => {
    const f = makeLoop();
    plantDeleteMessage(f.files, { hi: true });

    await f.pollOnce();
    f.loop.stop();

    expect(f.emitted).toEqual([
      { event: "data", arg: { hi: true }, pollerActiveAtEmit: true },
    ]);
    // The loop is not an EventEmitter and exposes no emit/on of its own, so the
    // connection's overridden emit stays the sole emission channel (and its
    // unhandled-error buffering cannot be bypassed).
    expect(f.loop).not.toBeInstanceOf(EventEmitter);
    expect(
      (f.loop as unknown as { emit?: unknown; on?: unknown }).emit,
    ).toBeUndefined();
    expect(
      (f.loop as unknown as { emit?: unknown; on?: unknown }).on,
    ).toBeUndefined();
  });
});

describe("FileSyncMessageLoop counter commit points", () => {
  test("seq advances only after the durable rename", async () => {
    const okFiles = new Map<string, Buffer>();
    const ok = makeLoop({}, {}, okFiles);
    await ok.loop.send({ a: 1 });
    expect(ok.loop.seq).toBe(1);
    expect(ok.loop.lastSentFile).toBe(
      `${SELF}-${objectMessage({ a: 1 }).length}.json`,
    );
    expect(ok.responsibleFiles.has(ok.loop.lastSentFile!)).toBe(true);

    // A rename that throws leaves seq unadvanced and lastSentFile unset, and the
    // temp is swept.
    const failFiles = new Map<string, Buffer>();
    const fail = makeLoop(
      {},
      { renameError: new Error("rename failed") },
      failFiles,
    );
    await expect(fail.loop.send({ a: 1 })).rejects.toThrow("rename failed");
    expect(fail.loop.seq).toBe(0);
    expect(fail.loop.lastSentFile).toBeUndefined();
    expect([...failFiles.keys()].some((p) => p.endsWith(".tmp"))).toBe(false);
  });

  test("a rename whose repeat and check both lose the session spends its seq slot", async () => {
    const files = new Map<string, Buffer>();
    const f = makeLoop({}, {}, files);
    const realRename = f.client.rename.bind(f.client);
    let renames = 0;
    // The first write lands and is consumed before its reply; what an SFTP
    // transport then makes of the repeat is its own code.
    f.client.rename = async (from: string, to: string) => {
      renames += 1;
      await realRename(from, to);
      if (renames > 1) return;
      files.delete(to);
      await reissueRename(
        () =>
          Promise.reject(Object.assign(new Error("No such file"), { code: 2 })),
        {
          fromPath: from,
          toPath: to,
          exists: () => Promise.reject(new Error("the session dropped")),
        },
      ).catch((again: unknown) => {
        throw sessionLostAgainError(again);
      });
    };

    await expect(f.loop.send({ a: 1 })).rejects.toBeInstanceOf(
      TransportWriteIndeterminateError,
    );
    const refused = await f.loop.send({ a: 2 }).catch((e: unknown) => e);
    expect(failureCauseOf(refused)).toEqual({
      kind: "message-write-unconfirmed",
      failure: "sequence-spent",
      seq: 0,
    });
    expect(renames).toBe(1);
    expect([...files.keys()]).toEqual([]);
  });

  test("a repeated rename answered with the generic failure, its check unanswered, may have arrived", async () => {
    const files = new Map<string, Buffer>();
    const f = makeLoop({}, {}, files);
    const realRename = f.client.rename.bind(f.client);
    // The first attempt puts the file in place and its reply is lost.
    f.client.rename = async (from: string, to: string) => {
      await realRename(from, to);
      await reissueRename(
        () => Promise.reject(Object.assign(new Error("Failure"), { code: 4 })),
        {
          fromPath: from,
          toPath: to,
          exists: () => Promise.reject(new Error("the check went unanswered")),
        },
      );
    };

    await expect(f.loop.send({ a: 1 })).rejects.toBeInstanceOf(
      TransportWriteIndeterminateError,
    );
    expect(f.loop.failedSendMayHaveArrived()).toBe(true);
    expect([...files.keys()].filter((p) => p.endsWith(".json"))).toHaveLength(
      1,
    );
  });

  test.each([3, 4, 11])(
    "a repeated rename answered with status %i, its file in place, has sent its message",
    async (code) => {
      const files = new Map<string, Buffer>();
      const f = makeLoop({}, {}, files);
      const realRename = f.client.rename.bind(f.client);
      f.client.rename = async (from: string, to: string) => {
        await realRename(from, to);
        await reissueRename(
          () => Promise.reject(Object.assign(new Error("refused"), { code })),
          {
            fromPath: from,
            toPath: to,
            exists: (path) => Promise.resolve(files.has(path)),
          },
        );
      };
      await f.loop.send({ a: 1 });
      expect(f.loop.failedSendMayHaveArrived()).toBe(true);
    },
  );

  test("a rename cut off twice spends its seq slot and names the server's limit beneath", async () => {
    const files = new Map<string, Buffer>();
    const f = makeLoop({}, {}, files);
    const realRename = f.client.rename.bind(f.client);
    let renames = 0;
    // The first write lands and is consumed before its reply, and the repeat
    // loses its session too.
    f.client.rename = async (from: string, to: string) => {
      renames += 1;
      await realRename(from, to);
      if (renames > 1) return;
      files.delete(to);
      throw sessionLostAgainError(new Error("the session dropped"));
    };

    const rejected = await f.loop.send({ a: 1 }).catch((e: unknown) => e);
    expect(rejected).toBeInstanceOf(TransportWriteIndeterminateError);
    expect(failureCauseOf(rejected)).toEqual({
      kind: "message-write-unconfirmed",
      failure: "rename-unconfirmed",
    });
    const [first, ...beneath] =
      sanitizeErrorForDisplay(rejected).split("\ncaused by: ");
    expect(first).toContain("may or may not have reached the partner");
    expect(beneath[0]).toMatch(/Destination: .*\.json/);
    expect(beneath[1]).toContain("keeps ending the connection");
    expect(beneath[2]).toContain("the session dropped");

    const refused = await f.loop.send({ a: 2 }).catch((e: unknown) => e);
    expect(failureCauseOf(refused)).toEqual({
      kind: "message-write-unconfirmed",
      failure: "sequence-spent",
      seq: 0,
    });
    expect(renames).toBe(1);
    expect([...files.keys()]).toEqual([]);
  });

  test.each([
    [
      "stalled",
      () => new TransportOperationStalledError("the file rename stalled"),
    ],
    [
      "was cut off in a run allowed no reconnection",
      () => new UsageError("max_reconnect_attempts=0 permits no reconnection"),
    ],
    [
      "was cut off, the server then out of reach",
      () =>
        Object.assign(serverLostError(1_000, new Error("refused")), {
          code: "ECONNREFUSED",
        }),
    ],
    [
      "was cut off, the next sign-in then ended by the server",
      () =>
        Object.assign(new Error("Unexpected end event"), {
          code: "ERR_GENERIC_CLIENT",
        }),
    ],
    [
      "was refused when repeated, that session then lost",
      () =>
        sessionLostAgainError(Object.assign(new Error("Failure"), { code: 4 })),
    ],
  ])(
    "a rename that %s is reported as itself and spends its seq slot",
    async (_, failureOf) => {
      const files = new Map<string, Buffer>();
      const f = makeLoop({}, {}, files);
      const realRename = f.client.rename.bind(f.client);
      const failure = failureOf();
      let renames = 0;
      // The first write lands and is consumed before its reply.
      f.client.rename = async (from: string, to: string) => {
        renames += 1;
        await realRename(from, to);
        if (renames > 1) return;
        files.delete(to);
        throw failure;
      };

      await expect(f.loop.send({ a: 1 })).rejects.toBe(failure);
      expect(f.loop.failedSendMayHaveArrived()).toBe(true);
      const refused = await f.loop.send({ a: 2 }).catch((e: unknown) => e);
      expect(f.loop.failedSendMayHaveArrived()).toBe(false);
      expect(failureCauseOf(refused)).toEqual({
        kind: "message-write-unconfirmed",
        failure: "sequence-spent",
        seq: 0,
      });
      expect(sanitizeErrorForDisplay(refused)).toContain(failure.message);
      expect(renames).toBe(1);
      expect([...files.keys()]).toEqual([]);
    },
  );

  test.each([
    ["the server", { code: 3 }],
    ["the folder", { code: "EPERM", syscall: "rename" }],
  ])(
    "a rename %s refused may have arrived, its seq slot free",
    async (_, answer) => {
      const f = makeLoop();
      const realRename = f.client.rename.bind(f.client);
      f.client.rename = () =>
        Promise.reject(Object.assign(new Error("not permitted"), answer));
      const refused = await f.loop.send({ a: 1 }).catch((e: unknown) => e);
      expect(failureCauseOf(refused)).toEqual({ kind: "rename-refused" });
      expect(f.loop.failedSendMayHaveArrived()).toBe(true);

      f.client.rename = realRename;
      await f.loop.send({ a: 2 });
      expect(f.loop.seq).toBe(1);
      expect(f.loop.lastSentFile).toBe(
        `${SELF}-${objectMessage({ a: 2 }).length}.json`,
      );
    },
  );

  const EIO = { code: "EIO", syscall: "rename" };

  test.each([
    ["EIO", EIO],
    ["ENOENT", { code: "ENOENT", syscall: "rename" }],
    ["status 4", { code: 4 }],
  ])(
    "a rename that took effect and was answered with %s may have arrived",
    async (_, answer) => {
      const files = new Map<string, Buffer>();
      const f = makeLoop({}, {}, files);
      const realRename = f.client.rename.bind(f.client);
      f.client.rename = async (from: string, to: string) => {
        await realRename(from, to);
        throw Object.assign(new Error("failed"), answer);
      };
      const refused = await f.loop.send({ a: 1 }).catch((e: unknown) => e);
      expect(failureCauseOf(refused)).toEqual({ kind: "rename-refused" });
      expect(f.loop.failedSendMayHaveArrived()).toBe(true);
      expect(f.loop.seq).toBe(0);
      expect([...files.keys()]).toEqual([
        `${DIR}/${SELF}-${objectMessage({ a: 1 }).length}.json`,
      ]);
    },
  );

  test("a send whose temporary file is not written has not arrived", async () => {
    const f = makeLoop();
    f.client.put = () => Promise.reject(new Error("the disk is full"));
    await expect(f.loop.send({ a: 1 })).rejects.toThrow("the disk is full");
    expect(f.loop.failedSendMayHaveArrived()).toBe(false);
  });

  test("a write the transport could not settle spends its seq slot", async () => {
    const files = new Map<string, Buffer>();
    const f = makeLoop({}, {}, files);
    const realRename = f.client.rename.bind(f.client);
    let renames = 0;
    f.client.rename = async (from: string, to: string) => {
      renames += 1;
      if (renames > 1) return realRename(from, to);
      // The write landed durably and the peer consumed it before the transport
      // could confirm it; from the transport's side that is indistinguishable
      // from a write that never landed at all.
      await realRename(from, to);
      files.delete(to);
      // Caller-neutral, as the transport raises it: it names a write, prescribes
      // no step, and holds no tag.
      throw new TransportWriteIndeterminateError(
        `the file may or may not have reached the partner: the operation was ` +
          `cut off before the server answered and could not be confirmed ` +
          `afterwards. ` +
          `Destination: ${to}`,
        { cause: new Error("_rename: No such file or directory") },
      );
    };

    const rejected = await f.loop.send({ a: 1 }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(rejected).toBeInstanceOf(TransportWriteIndeterminateError);
    // The mechanical state after a rejected send is unchanged: the counter did
    // not advance, nothing was recorded as sent, and the temp was swept.
    expect(f.loop.seq).toBe(0);
    expect(f.loop.lastSentFile).toBeUndefined();
    expect([...f.responsibleFiles]).toEqual([]);
    expect([...files.keys()].filter((p) => p.endsWith(".tmp"))).toEqual([]);

    // send() restates the transport's rejection naming the message, tagged with
    // the cause each app's remedy map words as a clean-directory restart, and
    // marked to suppress the CLI's generic "retry without re-inviting" advisory.
    expect(statesItsOwnNextStep(rejected, { ownOnly: true })).toBe(true);
    expect(failureCauseOf(rejected)).toEqual({
      kind: "message-write-unconfirmed",
      failure: "rename-unconfirmed",
    });
    const writeRender = sanitizeErrorForDisplay(rejected);
    const [writeLink, ...writeCauseLinks] = writeRender.split("\ncaused by: ");
    expect(writeLink).toContain(
      "The message may or may not have reached the partner",
    );
    expect(writeLink).not.toContain(DISPLAY_TRUNCATION_MARKER);
    // The transport's own rejection stays as the cause, so the destination and the
    // status it names render on their own lines under their own caps.
    expect(writeCauseLinks.join("\n")).toContain(
      `Destination: ${DIR}/${SELF}-${objectMessage({ a: 1 }).length}.json`,
    );
    expect(writeCauseLinks.join("\n")).toContain(
      "_rename: No such file or directory",
    );

    // What the counter's position does NOT license is reusing the slot: the peer
    // may already have consumed a message under that seq and delivered it, so a
    // second message written under it would be treated as a second message
    // rather than as the retry it is. The refusal is at send() entry, before
    // any write.
    const refused = await f.loop.send({ a: 2 }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(UsageError);
    // The same cause kind as the write's own rejection above, so each app words
    // the same clean-directory restart for both: one condition, one recovery.
    expect(statesItsOwnNextStep(refused, { ownOnly: true })).toBe(true);
    expect(failureCauseOf(refused)).toEqual({
      kind: "message-write-unconfirmed",
      failure: "sequence-spent",
      seq: 0,
    });
    const rendered = sanitizeErrorForDisplay(refused);
    const [refusalLink, ...causeLinks] = rendered.split("\ncaused by: ");
    expect(refusalLink).toContain("Cannot send: sequence number 0 was spent");
    expect(refusalLink).not.toContain(DISPLAY_TRUNCATION_MARKER);
    // The write itself is identified by the transport's own error, which the
    // refusal hangs off `cause` so it renders under its own cap.
    expect(causeLinks.join("\n")).toContain(
      `Destination: ${DIR}/${SELF}-${objectMessage({ a: 1 }).length}.json`,
    );
    expect(causeLinks.join("\n")).toContain(
      "_rename: No such file or directory",
    );
    expect(renames).toBe(1);
    expect([...files.keys()]).toEqual([]);

    // Per-session state, not per-connection: a fresh session starts clean.
    f.loop.resetSessionState();
    await expect(f.loop.send({ a: 3 })).resolves.toBeUndefined();
    expect(f.loop.seq).toBe(1);
  });

  test("send() refuses a message past the highest counter a file name holds", async () => {
    const files = new Map<string, Buffer>();
    const f = makeLoop({ timestampInFilename: true }, {}, files);
    f.loop.seq = MAX_MESSAGE_SEQ;

    await f.loop.send({ a: 1 });
    expect(f.loop.lastSentFile).toMatch(/-999999-\d+\.json$/);
    const written = [...files.keys()];

    const refusal: unknown = await f.loop.send({ a: 2 }).catch((e) => e);
    expect(refusal).toBeInstanceOf(UsageError);
    expect((refusal as Error).message).toBe(
      "cannot send: this session has already sent 1000000 messages, the " +
        "most one file-sync session allows",
    );
    expect([...files.keys()]).toEqual(written);
    expect(f.loop.seq).toBe(MAX_MESSAGE_SEQ + 1);
  });

  // A virtual clock for the send-wait budget cases below. send() reads the clock
  // between transport calls, so charging each list() a fixed elapsed cost makes
  // the budget arithmetic exact and independent of how promptly the machine runs
  // the test -- the real poll delay stays at the fixture's 1 ms.
  function virtualClock(f: LoopFixture, msPerList: number) {
    const realNow = Date.now.bind(Date);
    const origin = realNow();
    let elapsed = 0;
    const realList = f.client.list.bind(f.client);
    f.client.list = async (dir: string) => {
      elapsed += msPerList;
      return realList(dir);
    };
    Date.now = () => origin + elapsed;
    return {
      elapsedMs: () => elapsed,
      restore: () => {
        Date.now = realNow;
      },
    };
  }

  test("each send arms its own wait budget, so a long exchange is not failed by an earlier one", async () => {
    // The wait is on peer INACTIVITY, so it is re-armed per send. Measured
    // against one absolute deadline instead, a healthy exchange that simply runs
    // longer than peer_timeout_ms reaches its next send already expired and fails
    // having waited nothing -- and a back-to-back send pair with no receive
    // between them reaches this wait on every exchange. Here two consecutive
    // waits each spend most of the budget, and their sum passes it.
    const files = new Map<string, Buffer>();
    const f = makeLoop({ pollingFrequency: 1 }, {}, files);
    f.budget.ms = 1_000;
    const clock = virtualClock(f, 400);
    try {
      // The peer consumes the outstanding message on the third listing of each
      // wait -- 800 virtual ms, inside one budget but not inside two. Each call
      // REPLACES the previous wrapper over the clock's list() rather than
      // nesting on top of it: a nested wrapper holds its counter over from the
      // earlier wait, so it would fire on the next wait's very FIRST listing and
      // that wait would never reach a third listing of its own.
      const clockList = f.client.list.bind(f.client);
      const consumedOnListing: number[] = [];
      const consumeOnThirdList = () => {
        let listings = 0;
        let consumed = false;
        f.client.list = async (dir: string) => {
          listings += 1;
          if (listings >= 3 && f.loop.lastSentFile !== undefined) {
            if (!consumed) {
              consumed = true;
              consumedOnListing.push(listings);
            }
            files.delete(`${DIR}/${f.loop.lastSentFile}`);
          }
          return clockList(dir);
        };
      };

      await expect(f.loop.send({ a: 1 })).resolves.toBeUndefined();
      consumeOnThirdList();
      await expect(f.loop.send({ a: 2 })).resolves.toBeUndefined();
      consumeOnThirdList();
      await expect(f.loop.send({ a: 3 })).resolves.toBeUndefined();
      expect(f.loop.seq).toBe(3);
      // Both waits ran to their OWN third listing, which is what makes the two
      // waits above two full waits rather than one plus a short-circuit.
      expect(consumedOnListing).toEqual([3, 3]);
      // The exchange outlived one budget, which is the case an absolute deadline
      // fails and this one must not.
      expect(clock.elapsedMs()).toBeGreaterThan(f.budget.ms);
    } finally {
      clock.restore();
    }
  });

  test("a peer that never consumes still times out inside one budget", async () => {
    // The other half of the per-send budget: re-arming it must not make the wait
    // unbounded. A peer that consumes nothing is refused within one budget plus
    // the poll step in flight when it expires.
    const files = new Map<string, Buffer>();
    const f = makeLoop({ pollingFrequency: 1 }, {}, files);
    f.budget.ms = 1_000;
    const clock = virtualClock(f, 400);
    try {
      await expect(f.loop.send({ a: 1 })).resolves.toBeUndefined();
      await expect(f.loop.send({ a: 2 })).rejects.toMatchObject({
        cause: {
          message: `timed out waiting for message from ${SELF} to be consumed`,
        },
      });
      expect(f.loop.failedSendMayHaveArrived()).toBe(false);
      expect(clock.elapsedMs()).toBeLessThanOrEqual(f.budget.ms + 400 * 2);
    } finally {
      clock.restore();
    }
  });

  test("retain: each send arms its own ack-wait budget, so a long exchange is not failed by an earlier one", async () => {
    // The retain-mode half of the same property, on the other wait: in retain
    // mode the peer never deletes the message, so the send gate is the ack
    // marker's appearance rather than the message's disappearance. That wait is
    // re-armed per send too -- here two consecutive waits each spend most of the
    // budget and their sum passes it, which one absolute deadline would fail.
    const files = new Map<string, Buffer>();
    const f = makeLoop(
      { retainFiles: true, timestampInFilename: true, pollingFrequency: 1 },
      {},
      files,
    );
    f.budget.ms = 1_000;
    const clock = virtualClock(f, 400);
    try {
      // The peer acks on the SECOND listing of each wait -- 800 virtual ms,
      // inside one budget but not two. (Second, not third as in the
      // delete-mode pair, because that wait spends one extra listing on its
      // pre-check.) Each call REPLACES the previous wrapper rather than
      // nesting: a nested wrapper would hold over its counter and fire on
      // the next wait's first listing instead of its second.
      const clockList = f.client.list.bind(f.client);
      const ackedOnListing: number[] = [];
      const ackOnSecondList = () => {
        let listings = 0;
        let acked = false;
        f.client.list = async (dir: string) => {
          listings += 1;
          if (listings >= 2 && f.loop.lastSentFile !== undefined) {
            if (!acked) {
              acked = true;
              ackedOnListing.push(listings);
            }
            const ackName = ackMarkerName(
              PEER,
              f.loop.lastSentFile.slice(0, -".json".length),
            );
            files.set(`${DIR}/${ackName}`, Buffer.alloc(0));
          }
          return clockList(dir);
        };
      };

      await expect(f.loop.send({ a: 1 })).resolves.toBeUndefined();
      ackOnSecondList();
      await expect(f.loop.send({ a: 2 })).resolves.toBeUndefined();
      ackOnSecondList();
      await expect(f.loop.send({ a: 3 })).resolves.toBeUndefined();
      expect(f.loop.seq).toBe(3);
      // Both waits ran to their OWN second listing, which is what makes the two
      // waits above two full waits rather than one plus a short-circuit.
      expect(ackedOnListing).toEqual([2, 2]);
      // The exchange outlived one budget, which is the case an absolute deadline
      // fails and this one must not.
      expect(clock.elapsedMs()).toBeGreaterThan(f.budget.ms);
    } finally {
      clock.restore();
    }
  });

  test("retain: a peer that never acks still times out inside one budget", async () => {
    // The other half of the per-send ack budget: re-arming it must not make the
    // wait unbounded. A peer that writes no ack is refused within one budget
    // plus the poll step in flight when it expires.
    const files = new Map<string, Buffer>();
    const f = makeLoop(
      { retainFiles: true, timestampInFilename: true, pollingFrequency: 1 },
      {},
      files,
    );
    f.budget.ms = 1_000;
    const clock = virtualClock(f, 400);
    try {
      await expect(f.loop.send({ a: 1 })).resolves.toBeUndefined();
      const expectedAck = ackMarkerName(
        PEER,
        f.loop.lastSentFile!.slice(0, -".json".length),
      );
      await expect(f.loop.send({ a: 2 })).rejects.toMatchObject({
        cause: {
          message: "timed out waiting for an ack",
          cause: {
            message: `message ack: ${expectedAck}`,
            cause: { message: `writing party: ${PEER}` },
          },
        },
      });
      expect(clock.elapsedMs()).toBeLessThanOrEqual(f.budget.ms + 400 * 2);
    } finally {
      clock.restore();
    }
  });

  // Checked on the error object, not the rendering: the display sink redacts
  // every link again, so only the raw link shows where redaction ran.
  test("retain: the ack-wait timeout redacts a key marker in the peer id where it is composed", async () => {
    const f = makeLoop({
      retainFiles: true,
      timestampInFilename: true,
      pollingFrequency: 1,
    });
    f.state.peerId = "-----BEGIN RSA PRIVATE KEY-----";
    f.budget.ms = 1_000;
    const clock = virtualClock(f, 400);
    try {
      await f.loop.send({ a: 1 });
      await expect(f.loop.send({ a: 2 })).rejects.toMatchObject({
        cause: {
          cause: {
            message: "message ack: [redacted private key]",
            cause: { message: "writing party: [redacted private key]" },
          },
        },
      });
    } finally {
      clock.restore();
    }
  });

  test("retain: the ack-wait timeout shows a long ack name and party id on lines of their own", async () => {
    const f = makeLoop({
      retainFiles: true,
      timestampInFilename: true,
      pollingFrequency: 1,
    });
    f.state.peerId = "\u0001".repeat(170);
    f.budget.ms = 1_000;
    const clock = virtualClock(f, 400);
    try {
      await f.loop.send({ a: 1 });
      const ack = ackMarkerName(
        f.state.peerId,
        f.loop.lastSentFile!.slice(0, -".json".length),
      );
      const err = await f.loop.send({ a: 2 }).catch((e: unknown) => e);
      const shownPeer = "\\x01".repeat(170);
      expect(
        sanitizeErrorForDisplay(err).split("\ncaused by: ").slice(1),
      ).toEqual([
        "timed out waiting for an ack",
        `message ack: ${ack.replace(f.state.peerId, shownPeer)}`,
        `writing party: ${shownPeer}`,
      ]);
    } finally {
      clock.restore();
    }
  });

  test("retain: writeAck then lastAckedNNN then emit(data) then recvSeq++", async () => {
    const files = new Map<string, Buffer>();
    const f = makeLoop(
      { retainFiles: true, timestampInFilename: true },
      {},
      files,
    );
    plantRetainMessage(files, { m: 1 });

    await f.pollOnce();
    f.loop.stop();

    // Happy path: the ack was written, lastAckedNNN and recvSeq advanced, and the
    // payload was delivered exactly once.
    const ackName = ackMarkerName(
      SELF,
      messageFilename({
        id: PEER,
        timestampInFilename: true,
        byteCount: objectMessage({ m: 1 }).length,
        seq: 0,
        ts: Date.UTC(2026, 0, 2, 3, 4, 5),
      }).slice(0, -".json".length),
    );
    expect(files.has(`${DIR}/${ackName}`)).toBe(true);
    expect(internals(f.loop).lastAckedNNN).toBe(0);
    expect(internals(f.loop).recvSeq).toBe(1);
    expect(f.emitted.map((e) => e.event)).toEqual(["data"]);
  });

  test("retain: an emit(data) failure holds recvSeq but keeps the ack (ack precedes emit, recvSeq follows)", async () => {
    const files = new Map<string, Buffer>();
    const f = makeLoop(
      { retainFiles: true, timestampInFilename: true },
      {},
      files,
    );
    f.state.emitDataThrows = true;
    plantRetainMessage(files, { m: 1 });

    await f.pollOnce();
    f.loop.stop();

    // The ack (and lastAckedNNN) landed before emit, but recvSeq did not advance
    // because emit threw before recvSeq++ -- pinning the ordering.
    expect(internals(f.loop).lastAckedNNN).toBe(0);
    expect(internals(f.loop).recvSeq).toBe(0);
    expect(f.emitted.map((e) => e.event)).toEqual(["data", "error"]);
  });
});

describe("FileSyncMessageLoop message counter", () => {
  // A timestamped peer message whose counter is not recvSeq (0): delivered
  // only where the scan does not read the counter.
  const plantTimestampedMessageAtCounter = (
    files: Map<string, Buffer>,
  ): void => {
    const body = objectMessage({ m: 1 }, 0);
    const name = messageFilename({
      id: PEER,
      timestampInFilename: true,
      byteCount: body.length,
      seq: 5,
      ts: Date.UTC(2026, 0, 2, 3, 4, 5),
    });
    files.set(`${DIR}/${name}`, body);
  };

  test("is not read outside retain mode", async () => {
    const files = new Map<string, Buffer>();
    const f = makeLoop({ timestampInFilename: true }, {}, files);
    plantTimestampedMessageAtCounter(files);

    await f.pollOnce();
    f.loop.stop();

    expect(f.emitted.map((e) => e.event)).toEqual(["data"]);
  });

  test("holds back the same message in retain mode", async () => {
    const files = new Map<string, Buffer>();
    const f = makeLoop(
      { retainFiles: true, timestampInFilename: true },
      {},
      files,
    );
    plantTimestampedMessageAtCounter(files);

    await f.pollOnce();
    f.loop.stop();

    expect(f.emitted).toEqual([]);
  });
});

describe("FileSyncMessageLoop poller lifecycle", () => {
  test("peer-abort path clears pollerActive synchronously before the error emit", async () => {
    const f = makeLoop();
    f.state.abortArmed = true;
    f.state.verify = async () => true;

    await f.pollOnce();

    expect(internals(f.loop).pollerActive).toBe(false);
    expect(f.emitted).toHaveLength(1);
    expect(f.emitted[0].event).toBe("error");
    expect(f.emitted[0].arg).toBeInstanceOf(PeerAbortError);
    expect(f.emitted[0].pollerActiveAtEmit).toBe(false);
    expect(f.state.verifyCalls).toBe(1);
  });

  for (const retainFiles of [false, true]) {
    test(`${retainFiles ? "retain" : "delete"}: a fully synced peer message is delivered before a verified peer marker is acted on`, async () => {
      const f = makeLoop(
        retainFiles ? { retainFiles, timestampInFilename: true } : {},
      );
      f.state.abortArmed = true;
      f.state.verify = async () => true;
      const frame = { decision: "abort", abortReasons: ["partner cause"] };
      if (retainFiles) plantRetainMessage(f.files, frame);
      else plantDeleteMessage(f.files, frame);

      await f.pollOnce();

      expect(f.emitted.map((e) => e.event)).toEqual(["data"]);
      expect(f.emitted[0].arg).toEqual(frame);
      expect(f.state.verifyCalls).toBe(0);
      f.loop.stop();

      await f.pollOnce();

      expect(f.emitted.map((e) => e.event)).toEqual(["data", "error"]);
      expect(f.emitted[1].arg).toBeInstanceOf(PeerAbortError);
      expect(internals(f.loop).pollerActive).toBe(false);
    });
  }

  test("a verified peer marker is acted on while the peer message is still syncing", async () => {
    const f = makeLoop();
    f.state.abortArmed = true;
    f.state.verify = async () => true;
    const body = objectMessage({ decision: "abort" }, 0);
    f.files.set(`${DIR}/${PEER}-${body.length + 1}.json`, body);

    await f.pollOnce();

    expect(f.emitted).toHaveLength(1);
    expect(f.emitted[0].event).toBe("error");
    expect(f.emitted[0].arg).toBeInstanceOf(PeerAbortError);
    expect(f.state.verifyCalls).toBe(1);
  });

  test("the peer-marker is read only when abortArmed()", async () => {
    const armed = makeLoop();
    armed.state.abortArmed = true;
    armed.state.verify = async () => false;
    await armed.pollOnce();
    armed.loop.stop();
    expect(armed.state.verifyCalls).toBe(1);

    const unarmed = makeLoop();
    unarmed.state.abortArmed = false;
    unarmed.state.verify = async () => true;
    await unarmed.pollOnce();
    unarmed.loop.stop();
    expect(unarmed.state.verifyCalls).toBe(0);
    expect(unarmed.emitted).toHaveLength(0);
  });

  test("the ENOENT threshold is terminal: pollerActive cleared before the error emit", async () => {
    const files = new Map<string, Buffer>();
    // list() shows the message but get() always ENOENTs (peer consumed it).
    const f = makeLoop(
      {},
      {
        getError: () => {
          const err = new Error("gone") as NodeJS.ErrnoException;
          err.code = "ENOENT";
          return err;
        },
      },
      files,
    );
    plantDeleteMessage(files, { m: 1 });
    // Two prior consecutive ENOENTs already counted, so this poll trips the
    // threshold in a single cycle (no reschedule leak).
    internals(f.loop).consecutiveEnoentCount = 2;

    await f.pollOnce();

    expect(internals(f.loop).pollerActive).toBe(false);
    expect(f.emitted).toHaveLength(1);
    expect(f.emitted[0].event).toBe("error");
    expect(f.emitted[0].pollerActiveAtEmit).toBe(false);
  });

  test("a UsageError is terminal: two peer messages clear pollerActive before the error emit", async () => {
    const files = new Map<string, Buffer>();
    const f = makeLoop({}, {}, files);
    const a = objectMessage({ m: 1 });
    const b = objectMessage({ m: 2 });
    files.set(`${DIR}/${PEER}-${a.length}.json`, a);
    // A distinct byte count so both names are present and both parse as messages.
    files.set(`${DIR}/${PEER}-${b.length + 1}.json`, b);

    await f.pollOnce();

    expect(internals(f.loop).pollerActive).toBe(false);
    expect(f.emitted).toHaveLength(1);
    expect(f.emitted[0].event).toBe("error");
    expect(f.emitted[0].arg).toBeInstanceOf(UsageError);
    expect(f.emitted[0].pollerActiveAtEmit).toBe(false);
  });

  test("a transient failure reschedules: pollerActive stays set through the error emit", async () => {
    const f = makeLoop({}, { listError: new Error("transient list failure") });

    await f.pollOnce();

    expect(f.emitted).toHaveLength(1);
    expect(f.emitted[0].event).toBe("error");
    // Not a UsageError, so the poller is NOT stopped -- the loop reschedules and
    // reprocesses on the next cycle.
    expect(f.emitted[0].arg).not.toBeInstanceOf(UsageError);
    expect(f.emitted[0].pollerActiveAtEmit).toBe(true);
    expect(internals(f.loop).pollerActive).toBe(true);
    // Clear the pending reschedule the finally armed.
    f.loop.stop();
  });
});

describe("FileSyncMessageLoop inboundFrameCap", () => {
  test("clamps to the largest exact integer, above the static cap", () => {
    const f = makeLoop();
    f.loop.setInboundFrameCap(MAX_FRAME_SIZE_BYTES * 2);
    expect(internals(f.loop).inboundFrameCap).toBe(MAX_FRAME_SIZE_BYTES * 2);
    f.loop.setInboundFrameCap(Number.MAX_VALUE);
    expect(internals(f.loop).inboundFrameCap).toBe(MAX_DERIVED_FRAME_BYTES);
    f.loop.setInboundFrameCap(100);
    expect(internals(f.loop).inboundFrameCap).toBe(100);
    f.loop.setInboundFrameCap(undefined);
    expect(internals(f.loop).inboundFrameCap).toBeUndefined();
  });

  test("the clamp is no higher than the largest Buffer the runtime makes", () => {
    expect(MAX_DERIVED_FRAME_BYTES).toBeLessThanOrEqual(
      bufferConstants.MAX_LENGTH,
    );
  });

  // A queue reader whose consumer has received every delivery, with a receive
  // parked or not as `waiting` says.
  function consumerLoop(waiting: { now: boolean }) {
    const files = new Map<string, Buffer>();
    const f = makeLoop({}, {}, files);
    f.loop.setInboundQueueReader(
      () => 0,
      () => (waiting.now ? 0 : undefined),
    );
    return f;
  }

  test("a file over the read gate waits unread until a receive asks for it, then is refused", async () => {
    const waiting = { now: false };
    const f = consumerLoop(waiting);
    plantDeleteMessage(f.files, { m: 1 });
    f.loop.setInboundFrameCap(5);

    await f.pollOnce();
    expect(f.emitted).toEqual([]);
    expect(internals(f.loop).pollerActive).toBe(true);
    expect(f.files.size).toBe(1);

    waiting.now = true;
    await f.pollOnce();
    expect(f.emitted).toHaveLength(1);
    expect(f.emitted[0].arg).toBeInstanceOf(FrameSizeExceededError);
    f.loop.stop();
  });

  test("a file waiting over the read gate is read once the cap set for it admits it", async () => {
    const waiting = { now: false };
    const f = consumerLoop(waiting);
    plantDeleteMessage(f.files, { m: 1 });
    f.loop.setInboundFrameCap(5);
    await f.pollOnce();
    expect(f.emitted).toEqual([]);

    f.loop.setInboundFrameCap(1_000);
    waiting.now = true;
    await f.pollOnce();
    expect(f.emitted).toEqual([
      { event: "data", arg: { m: 1 }, pollerActiveAtEmit: true },
    ]);
    f.loop.stop();
  });

  test("a cap above the static one applies only to the message a parked receive waits on", () => {
    const waiting = { now: false };
    const f = consumerLoop(waiting);
    f.loop.setInboundFrameCap(MAX_FRAME_SIZE_BYTES + 100);
    expect(internals(f.loop).readGateBytes()).toBe(MAX_FRAME_SIZE_BYTES);
    waiting.now = true;
    expect(internals(f.loop).readGateBytes()).toBe(MAX_FRAME_SIZE_BYTES + 100);

    // A message queued ahead of the next one makes it a read ahead.
    const queued = makeLoop();
    queued.loop.setInboundQueueReader(
      () => 1,
      () => 0,
    );
    queued.loop.setInboundFrameCap(MAX_FRAME_SIZE_BYTES + 100);
    expect(internals(queued.loop).readGateBytes()).toBe(MAX_FRAME_SIZE_BYTES);
  });

  test("a file over the static cap is read under the cap a parked receive set for it", async () => {
    const declared = `${DIR}/${PEER}-${MAX_FRAME_SIZE_BYTES + 1}.json`;
    const raised = consumerLoop({ now: true });
    raised.loop.setInboundFrameCap(MAX_FRAME_SIZE_BYTES + 100);
    raised.files.set(declared, objectMessage({ m: 2 }, 0));
    // Past the read gate, the short planted file waits for its sync to finish.
    await raised.pollOnce();
    expect(raised.emitted).toEqual([]);
    expect(internals(raised.loop).pollerActive).toBe(true);
    raised.loop.stop();

    const unraised = consumerLoop({ now: true });
    unraised.files.set(declared, objectMessage({ m: 2 }, 0));
    await unraised.pollOnce();
    expect(unraised.emitted).toHaveLength(1);
    expect(unraised.emitted[0].arg).toBeInstanceOf(FrameSizeExceededError);
  });

  test("a peer abort marker is read while a file over the read gate waits", async () => {
    const f = consumerLoop({ now: false });
    f.state.abortArmed = true;
    f.state.verify = async () => true;
    plantDeleteMessage(f.files, { m: 1 });
    f.loop.setInboundFrameCap(5);

    await f.pollOnce();
    expect(f.emitted).toHaveLength(1);
    expect(f.emitted[0].arg).toBeInstanceOf(PeerAbortError);
  });

  test("the read gate refuses a frame larger than the current cap", async () => {
    const files = new Map<string, Buffer>();
    const f = makeLoop({}, {}, files);
    plantDeleteMessage(files, { m: 1 });
    // The envelope is well over 5 bytes (a 10-byte header alone), so the tightened
    // cap refuses it at the read gate before get() loads it.
    f.loop.setInboundFrameCap(5);

    await f.pollOnce();

    expect(internals(f.loop).pollerActive).toBe(false);
    expect(f.emitted).toHaveLength(1);
    expect(f.emitted[0].arg).toBeInstanceOf(FrameSizeExceededError);
  });

  // A poll that reads a frame before setInboundFrameCap is called gates it
  // against the static cap: it admits a frame over the cap set later, and
  // still refuses one over the static cap.
  test("a frame read before the cap is set is gated by the static cap", async () => {
    const files = new Map<string, Buffer>();
    const f = makeLoop({}, {}, files);
    plantDeleteMessage(files, { m: 1 });

    await f.pollOnce();
    f.loop.setInboundFrameCap(5);

    expect(f.emitted).toEqual([
      { event: "data", arg: { m: 1 }, pollerActiveAtEmit: true },
    ]);

    const overStatic = new Map<string, Buffer>();
    const g = makeLoop({}, {}, overStatic);
    overStatic.set(
      `${DIR}/${PEER}-${MAX_FRAME_SIZE_BYTES + 1}.json`,
      objectMessage({ m: 2 }, 0),
    );

    await g.pollOnce();

    expect(g.emitted).toHaveLength(1);
    expect(g.emitted[0].arg).toBeInstanceOf(FrameSizeExceededError);
    expect((g.emitted[0].arg as Error).message).toContain(
      `frame size of ${MAX_FRAME_SIZE_BYTES} bytes`,
    );
  });
});

describe("FileSyncMessageLoop exact message size gate", () => {
  // A peer message whose name states `declared` bytes, holding `body`, and
  // listed at `listedSize` (the body's own length unless given).
  function plantSized(
    body: Buffer,
    declared: number,
    listedSize?: number,
  ): { f: LoopFixture; name: string; gets: string[] } {
    const files = new Map<string, Buffer>();
    const name = `${PEER}-${declared}.json`;
    files.set(`${DIR}/${name}`, body);
    const gets: string[] = [];
    const f = makeLoop(
      {},
      {
        onGet: (path) => gets.push(path),
        listScript:
          listedSize === undefined
            ? undefined
            : (entries) =>
                entries.map((entry) =>
                  entry.name === name ? { ...entry, size: listedSize } : entry,
                ),
      },
      files,
    );
    return { f, name, gets };
  }

  const detailLines = (f: LoopFixture): string[] =>
    sanitizeErrorForDisplay(f.emitted[0].arg).split("\ncaused by: ").slice(1);

  const expectTerminalMismatch = (
    f: LoopFixture,
    actual: number,
    declared: number,
  ) => {
    expect(internals(f.loop).pollerActive).toBe(false);
    expect(f.emitted).toHaveLength(1);
    expect(f.emitted[0].arg).toBeInstanceOf(UsageError);
    expect(f.emitted[0].pollerActiveAtEmit).toBe(false);
    expect((f.emitted[0].arg as Error).message).toContain(
      `is ${actual} byte(s), not the ${declared} its name states`,
    );
  };

  test("a listed size larger than the name's byte count is terminal, before any read", async () => {
    const body = objectMessage({ m: 1 });
    const { f, gets } = plantSized(body, body.length - 1);

    await f.pollOnce();

    expectTerminalMismatch(f, body.length, body.length - 1);
    expect(gets).toEqual([]);
  });

  test("a listed size smaller than the name's byte count still waits for the rest", async () => {
    const body = objectMessage({ m: 1 });
    const { f, gets } = plantSized(body, body.length + 1);

    await f.pollOnce();
    f.loop.stop();

    expect(f.emitted).toEqual([]);
    expect(gets).toEqual([]);
  });

  test.each([
    ["shorter", -1],
    ["longer", 1],
  ])(
    "a read body %s than the byte count its listing matched is terminal",
    async (_, delta) => {
      const body = objectMessage({ m: 1 });
      const declared = body.length - delta;
      // Listed at the declared size, so only the read shows the difference.
      const { f, gets } = plantSized(body, declared, declared);

      await f.pollOnce();

      expect(gets).toHaveLength(1);
      expectTerminalMismatch(f, body.length, declared);
    },
  );

  test("a body longer than the listed byte count is read only up to that count and refused", async () => {
    const body = objectMessage({ m: 1 });
    const declared = body.length - 1;
    const { f, name } = plantSized(body, declared, declared);
    const reads = capReadsAtMaxBytes(f.client);

    await f.pollOnce();

    expect(reads).toEqual([{ name, maxBytes: declared }]);
    expect(internals(f.loop).pollerActive).toBe(false);
    expect(f.emitted).toHaveLength(1);
    expect(f.emitted[0].arg).toBeInstanceOf(UsageError);
    expect(f.emitted[0].arg).not.toBeInstanceOf(FrameSizeExceededError);
    expect((f.emitted[0].arg as Error).message).toBe(
      "a message file is larger than the " +
        `${declared} byte(s) its name states, so it is not the file your ` +
        "partner finished writing. The run stops; inspect the directory " +
        "before retrying.",
    );
    expect(detailLines(f)).toEqual([
      `message file: ${name}`,
      `writing party: ${PEER}`,
      `shared folder: ${DIR}`,
    ]);
  });

  test("a name stating 0 bytes, listed at 0, is terminal before any read", async () => {
    const { f, name, gets } = plantSized(Buffer.alloc(0), 0);

    await f.pollOnce();

    expect(gets).toEqual([]);
    expect(internals(f.loop).pollerActive).toBe(false);
    expect(f.emitted).toHaveLength(1);
    expect(f.emitted[0].arg).toBeInstanceOf(UsageError);
    expect(f.emitted[0].pollerActiveAtEmit).toBe(false);
    expect((f.emitted[0].arg as Error).message).toBe(
      "a message file states 0 bytes in its name, and no message is empty, " +
        "so it is corrupt or does not belong to this exchange. Inspect the " +
        "directory before retrying.",
    );
    expect(detailLines(f)[0]).toBe(`message file: ${name}`);
  });
});

describe("FileSyncMessageLoop message file refusals", () => {
  // Each character is shown as four, so a message file's name and this id are
  // together past the length one cause link shows.
  const LONG_PEER = "\u0001".repeat(170);
  const jsonBody = (payload: string) =>
    serializeFileSyncMessage(MESSAGE_TYPE_OBJECT, 0, Buffer.from(payload));
  const sized = (f: LoopFixture, declared: number, body: Buffer) =>
    f.files.set(`${DIR}/${LONG_PEER}-${declared}.json`, body);

  interface Refusal {
    says: string[];
    plant: (f: LoopFixture) => void;
    options?: Partial<MessageLoopOptions>;
    // True where the refusal is of several files, so it names none.
    severalFiles?: true;
  }
  const refusals: [string, Refusal][] = [
    [
      "several files with one message number",
      {
        says: [
          "more than one message file with message number 0 - are there other " +
            "sessions using this path, or files left from an earlier run?",
        ],
        severalFiles: true,
        options: { retainFiles: true, timestampInFilename: true },
        plant: (f) => {
          for (const byteCount of [11, 12])
            f.files.set(
              `${DIR}/${messageFilename({
                id: LONG_PEER,
                timestampInFilename: true,
                byteCount,
                seq: 0,
                ts: 0,
              })}`,
              Buffer.alloc(byteCount),
            );
        },
      },
    ],
    [
      "several files in delete mode",
      {
        says: [
          "more than one message file - are there other sessions using this " +
            "path?",
        ],
        severalFiles: true,
        plant: (f) => {
          for (const byteCount of [11, 12])
            sized(f, byteCount, Buffer.alloc(byteCount));
        },
      },
    ],
    [
      "a size that is not the named count",
      {
        says: [
          "a message file is 12 byte(s), not the 11 its name states",
          "Inspect the directory before retrying.",
        ],
        plant: (f) => sized(f, 11, jsonBody("{}")),
      },
    ],
    [
      "a named count of 0",
      {
        says: [
          "a message file states 0 bytes in its name",
          "Inspect the directory before retrying.",
        ],
        plant: (f) => sized(f, 0, Buffer.alloc(0)),
      },
    ],
    [
      "a read past the named count",
      {
        says: [
          "a message file is larger than the 11 byte(s) its name states",
          "The run stops; inspect the directory before retrying.",
        ],
        plant: (f) => {
          sized(f, 11, jsonBody("{}"));
          const list = f.client.list.bind(f.client);
          f.client.list = async (path) =>
            (await list(path)).map((entry) => ({ ...entry, size: 11 }));
          capReadsAtMaxBytes(f.client);
        },
      },
    ],
    [
      "a name with no message number",
      {
        says: [
          "a message file's name has a size but no message number. A " +
            "partner's Alcove does not make such a name in retain mode",
          "inspect it before retrying",
        ],
        options: { retainFiles: true, timestampInFilename: true },
        plant: (f) =>
          f.files.set(`${DIR}/${LONG_PEER}-foo-5.json`, Buffer.from("xxxxx")),
      },
    ],
    [
      "a frame over the read gate",
      {
        says: [
          "an inbound message file declares 12 byte(s)",
          "refusing to read it into memory",
        ],
        plant: (f) => {
          sized(f, 12, jsonBody("{}"));
          f.loop.setInboundFrameCap(5);
        },
      },
    ],
    [
      "another envelope version",
      {
        says: [
          "a message file has an unrecognized wire format (envelope version " +
            "byte 9,",
          "both parties must run the same version",
        ],
        plant: (f) => {
          const body = jsonBody("{}");
          body[0] = 9;
          sized(f, body.length, body);
        },
      },
    ],
    [
      "a malformed envelope",
      {
        says: [
          "a message file is fully synced but has a malformed envelope: " +
            "unknown message payload type 9",
        ],
        plant: (f) => {
          const body = jsonBody("{}");
          body[1] = 9;
          sized(f, body.length, body);
        },
      },
    ],
    [
      "an unencrypted message on an encrypted channel",
      {
        says: [
          "a message file is an unencrypted message on an encrypted channel, " +
            "so it was refused without being parsed",
        ],
        plant: (f) => {
          sized(f, 12, jsonBody("{}"));
          f.loop.requireBinaryFrames();
        },
      },
    ],
    [
      "a JSON message over its limit",
      {
        says: [
          "a message file holds a JSON message of 2 bytes, over the 1-byte " +
            "limit for a key-exchange message, so it was refused without " +
            "being parsed",
        ],
        options: { maxJsonMessageBytes: 1 },
        plant: (f) => sized(f, 12, jsonBody("{}")),
      },
    ],
    [
      "a message that is not valid JSON",
      {
        says: ["a message file is fully synced but is not valid JSON: "],
        plant: (f) => sized(f, 14, jsonBody("[[[,")),
      },
    ],
  ];

  test.each(refusals)(
    "%s is shown whole, with a long name and party id on lines of their own",
    async (_, { says, plant, options, severalFiles }) => {
      const f = makeLoop(options);
      f.state.peerId = LONG_PEER;
      plant(f);

      await f.pollOnce();

      expect(f.emitted).toHaveLength(1);
      expect(f.emitted[0].pollerActiveAtEmit).toBe(false);
      const rendered = sanitizeErrorForDisplay(f.emitted[0].arg);
      expect(rendered).not.toContain(DISPLAY_TRUNCATION_MARKER);
      const links = rendered.split("\ncaused by: ");
      for (const text of says) expect(links[0]).toContain(text);
      const shownPeer = "\\x01".repeat(LONG_PEER.length);
      if (!severalFiles)
        expect(links.at(-3)).toMatch(/^message file: (\\x01){170}-/);
      expect(links.slice(-2)).toEqual([
        `writing party: ${shownPeer}`,
        `shared folder: ${DIR}`,
      ]);
    },
  );
});

describe("FileSyncMessageLoop unexpected file warnings", () => {
  test("a run names at most one listing's worth of files, then says it lists no more", async () => {
    const perPoll = MAX_DIRECTORY_ENTRIES / 2;
    let poll = 0;
    const [f, logs] = await withCapturedLogs(async () => {
      const f = makeLoop();
      f.client.list = async () =>
        Array.from({ length: perPoll }, (_, i) => ({
          name: `stray-${poll}-${i}.txt`,
          modifyTime: 0,
          size: 0,
        }));
      for (; poll < 4; poll++) await f.pollOnce();
      f.loop.stop();
      return f;
    });

    expect(f.emitted).toEqual([]);
    expect(internals(f.loop).warnedUnexpectedFiles.size).toBe(
      MAX_DIRECTORY_ENTRIES,
    );
    const lines = logs.map((entry) => entry.message);
    expect(lines).toHaveLength(MAX_DIRECTORY_ENTRIES + 1);
    expect(lines.filter((line) => line.includes("stray-"))).toHaveLength(
      MAX_DIRECTORY_ENTRIES,
    );
    expect(lines.at(-1)).toContain(
      `[self-role] ${MAX_DIRECTORY_ENTRIES} files that are not part of the ` +
        `exchange have appeared in ${DIR}. Further ones will not be listed. ` +
        "The exchange continues. Check what else uses this folder.",
    );

    plantDeleteMessage(f.files, { m: 1 });
    f.client.list = async () =>
      [...f.files].map(([path, body]) => ({
        name: path.slice(DIR.length + 1),
        modifyTime: 0,
        size: body.length,
      }));
    await f.pollOnce();
    f.loop.stop();
    expect(f.emitted.map((e) => e.event)).toEqual(["data"]);
  });
});

describe("FileSyncMessageLoop control names", () => {
  const exactAbortName = (id: string) =>
    abortMarkerName(id, new Uint8Array(ABORT_TOKEN_BYTES));

  test.each([
    `${PEER}-hello-47.json`,
    `${PEER}-joining-49.json`,
    `${PEER}-abort-66.json`,
    `${SELF}-hello-49.json`,
    `${SELF}-joining-47.json`,
    `${SELF}-abort-68.json`,
  ])(
    "a same-id control file with another byte count is unexpected: %s",
    async (stray) => {
      const files = new Map<string, Buffer>();
      const f = makeLoop({}, {}, files);
      files.set(`${DIR}/${stray}`, Buffer.from("{}"));

      await f.pollOnce();

      f.loop.stop();

      expect(f.emitted).toEqual([]);
      expect([...internals(f.loop).warnedUnexpectedFiles]).toEqual([stray]);
    },
  );

  test("the agreed hellos, their sentinels and both exact abort names are not unexpected", async () => {
    const files = new Map<string, Buffer>();
    const f = makeLoop({}, {}, files);
    for (const name of [
      HELLO_NAMES.self,
      HELLO_NAMES.peer,
      `${SELF}-joining-48.json`,
      `${PEER}-joining-48.json`,
      exactAbortName(SELF),
      exactAbortName(PEER),
    ])
      files.set(`${DIR}/${name}`, Buffer.alloc(48));

    await f.pollOnce();
    f.loop.stop();

    expect(f.emitted).toEqual([]);
    expect(internals(f.loop).warnedUnexpectedFiles.size).toBe(0);
  });
});

describe("FileSyncMessageLoop resetSessionState", () => {
  test("clears the seven per-session fields and leaves poller/enoent counters", () => {
    const f = makeLoop();
    const i = internals(f.loop);
    f.loop.seq = 5;
    i.recvSeq = 3;
    i.lastAckedNNN = 2;
    f.loop.lastSentFile = "self-99.json";
    i.indeterminateWrite = {
      seq: 4,
      error: new TransportWriteIndeterminateError("write torn", {
        cause: new Error("_rename: No such file or directory"),
      }),
    };
    f.loop.setInboundFrameCap(50);
    i.warnedUnexpectedFiles.add("stray.json");
    i.consecutiveEnoentCount = 4;

    f.loop.resetSessionState();

    expect(f.loop.seq).toBe(0);
    expect(i.recvSeq).toBe(0);
    expect(i.lastAckedNNN).toBe(-1);
    expect(f.loop.lastSentFile).toBeUndefined();
    expect(i.indeterminateWrite).toBeUndefined();
    expect(i.inboundFrameCap).toBeUndefined();
    expect(i.warnedUnexpectedFiles.size).toBe(0);
    // consecutiveEnoentCount is NOT a per-session-reset field (start() clears it),
    // so resetSessionState leaves it untouched.
    expect(i.consecutiveEnoentCount).toBe(4);
  });
});

describe("FileSyncMessageLoop requireBinaryFrames", () => {
  // A JSON message whose payload is not JSON at all: refusing it with a
  // security failure rather than the parse's "not valid JSON" shows the payload
  // was never parsed.
  const plantUnparsableJsonMessage = (files: Map<string, Buffer>): string => {
    const body = serializeFileSyncMessage(
      MESSAGE_TYPE_OBJECT,
      0,
      Buffer.from("[[[,"),
    );
    const name = `${DIR}/${PEER}-${body.length}.json`;
    files.set(name, body);
    return name;
  };

  test("a JSON message is refused unparsed as a terminal security failure, and consumed", async () => {
    const f = makeLoop();
    const name = plantUnparsableJsonMessage(f.files);
    f.loop.requireBinaryFrames();

    await f.pollOnce();

    expect(f.emitted).toHaveLength(1);
    expect(f.emitted[0].event).toBe("error");
    const err = f.emitted[0].arg as ConnectionError;
    expect(err).toBeInstanceOf(ConnectionError);
    expect(err.kind).toBe("security");
    expect(err.message).toMatch(/unencrypted message on an encrypted channel/);
    expect(unencryptedMessageRefused(err)).toBe(true);
    expect(partnerStoppedKeyExchange(err)).toBe(false);
    expect(f.emitted[0].pollerActiveAtEmit).toBe(false);
    expect(f.files.has(name)).toBe(false);
  });

  test("a binary message is still delivered", async () => {
    const f = makeLoop();
    const body = serializeFileSyncMessage(
      MESSAGE_TYPE_BINARY,
      0,
      Buffer.from([1, 2, 3]),
    );
    f.files.set(`${DIR}/${PEER}-${body.length}.json`, body);
    f.loop.requireBinaryFrames();

    await f.pollOnce();

    expect(f.emitted.map((e) => e.event)).toEqual(["data"]);
    expect([...(f.emitted[0].arg as Uint8Array)]).toEqual([1, 2, 3]);
  });

  test("a session reset lifts the requirement, so a JSON message is parsed again", async () => {
    const f = makeLoop();
    plantUnparsableJsonMessage(f.files);
    f.loop.requireBinaryFrames();
    f.loop.resetSessionState();

    await f.pollOnce();

    expect(f.emitted).toHaveLength(1);
    expect(f.emitted[0].arg).toBeInstanceOf(UsageError);
    expect((f.emitted[0].arg as Error).message).toMatch(/not valid JSON/);
  });
});

describe("FileSyncMessageLoop maxJsonMessageBytes", () => {
  const CAP = 16;
  const plant = (
    files: Map<string, Buffer>,
    type: number,
    payload: string,
  ): string => {
    const body = serializeFileSyncMessage(type, 0, Buffer.from(payload));
    const name = `${DIR}/${PEER}-${body.length}.json`;
    files.set(name, body);
    return name;
  };
  test("a JSON message at the cap is parsed and delivered", async () => {
    const value = '{"a":"12345678"}';
    expect(Buffer.byteLength(value)).toBe(CAP);
    const f = makeLoop({ maxJsonMessageBytes: CAP });
    plant(f.files, MESSAGE_TYPE_OBJECT, value);

    await f.pollOnce();

    expect(f.emitted.map((e) => e.event)).toEqual(["data"]);
    expect(f.emitted[0].arg).toEqual({ a: "12345678" });
  });

  test("a JSON message one byte over the cap is refused unparsed as a terminal failure, and kept", async () => {
    const value = ' {"a":"12345678"}';
    expect(Buffer.byteLength(value)).toBe(CAP + 1);
    const f = makeLoop({ maxJsonMessageBytes: CAP });
    const name = plant(f.files, MESSAGE_TYPE_OBJECT, value);

    await f.pollOnce();

    expect(f.emitted).toHaveLength(1);
    expect(f.emitted[0].arg).toBeInstanceOf(UsageError);
    expect((f.emitted[0].arg as Error).message).toMatch(
      `holds a JSON message of ${CAP + 1} bytes, over the ${CAP}-byte ` +
        "limit for a key-exchange message, so it was refused without being " +
        "parsed",
    );
    expect(f.emitted[0].pollerActiveAtEmit).toBe(false);
    expect(f.files.has(name)).toBe(true);
  });

  test("a binary message over the cap is still delivered", async () => {
    const f = makeLoop({ maxJsonMessageBytes: CAP });
    plant(f.files, MESSAGE_TYPE_BINARY, "x".repeat(CAP + 1));

    await f.pollOnce();

    expect(f.emitted.map((e) => e.event)).toEqual(["data"]);
  });
});

describe("FileSyncMessageLoop read-ahead", () => {
  const plantBinary = (files: Map<string, Buffer>, payloadBytes: number) => {
    const body = serializeFileSyncMessage(
      MESSAGE_TYPE_BINARY,
      0,
      Buffer.alloc(payloadBytes),
    );
    const name = `${DIR}/${PEER}-${body.length}.json`;
    files.set(name, body);
    return { name, fileBytes: body.length };
  };

  // A loop whose consumer has received nothing, so every delivery stays queued
  // until `received` says otherwise.
  function readAheadLoop(boundBytes: number) {
    const f = makeLoop();
    const consumer = { received: 0 };
    f.loop.setInboundQueueReader(
      () =>
        f.emitted.filter((e) => e.event === "data").length - consumer.received,
    );
    f.loop.setInboundFrameCap(boundBytes);
    return { ...f, consumer };
  }

  test("a message is read while the queued messages and it fit the frame bound together", async () => {
    const first = 40;
    const f = readAheadLoop(2 * (first + 10));
    plantBinary(f.files, first);
    await f.pollOnce();
    plantBinary(f.files, first);
    await f.pollOnce();
    expect(f.emitted.map((e) => e.event)).toEqual(["data", "data"]);
  });

  test("a message that would hold more than the frame bound unreceived is left unread until the queue drains", async () => {
    const f = readAheadLoop(2 * 50 - 1);
    plantBinary(f.files, 40);
    await f.pollOnce();
    const second = plantBinary(f.files, 40);
    await f.pollOnce();
    await f.pollOnce();
    expect(f.emitted.map((e) => e.event)).toEqual(["data"]);
    expect(f.files.has(second.name)).toBe(true);

    f.consumer.received = 1;
    await f.pollOnce();
    expect(f.emitted.map((e) => e.event)).toEqual(["data", "data"]);
    expect(f.files.has(second.name)).toBe(false);
  });

  test("a held message is read before the peer's abort marker", async () => {
    const f = readAheadLoop(2 * 50 - 1);
    plantBinary(f.files, 40);
    await f.pollOnce();
    f.state.abortArmed = true;
    f.state.verify = async () => true;
    plantBinary(f.files, 40);
    await f.pollOnce();
    expect(f.state.verifyCalls).toBe(0);

    f.consumer.received = 1;
    await f.pollOnce();
    await f.pollOnce();
    expect(f.emitted.map((e) => e.event)).toEqual(["data", "data", "error"]);
    expect(f.emitted[2].arg).toBeInstanceOf(PeerAbortError);
  });

  test("with nothing queued a message at the frame bound is read", async () => {
    const f = readAheadLoop(50);
    plantBinary(f.files, 40);
    await f.pollOnce();
    expect(f.emitted.map((e) => e.event)).toEqual(["data"]);
  });

  test("a message handed straight to a waiting receive holds nothing back", async () => {
    const f = readAheadLoop(2 * 50 - 1);
    plantBinary(f.files, 40);
    await f.pollOnce();
    f.consumer.received = 1;
    plantBinary(f.files, 40);
    await f.pollOnce();
    f.consumer.received = 2;
    plantBinary(f.files, 40);
    await f.pollOnce();
    expect(f.emitted.map((e) => e.event)).toEqual(["data", "data", "data"]);
  });

  test("in retain mode a held message is neither read nor acked", async () => {
    const f = makeLoop({ retainFiles: true, timestampInFilename: true });
    const consumer = { received: 0 };
    f.loop.setInboundQueueReader(
      () =>
        f.emitted.filter((e) => e.event === "data").length - consumer.received,
    );
    const body = (seq: number) =>
      serializeFileSyncMessage(MESSAGE_TYPE_BINARY, seq, Buffer.alloc(40));
    f.loop.setInboundFrameCap(2 * body(0).length - 1);
    const plant = (seq: number) => {
      const name = messageFilename({
        id: PEER,
        timestampInFilename: true,
        byteCount: body(seq).length,
        seq,
        ts: Date.now(),
      });
      f.files.set(`${DIR}/${name}`, body(seq));
      return name;
    };
    plant(0);
    await f.pollOnce();
    const second = plant(1);
    await f.pollOnce();
    expect(f.emitted.map((e) => e.event)).toEqual(["data"]);
    const secondAck = `${DIR}/${ackMarkerName(SELF, second.slice(0, -".json".length))}`;
    expect(f.files.has(secondAck)).toBe(false);

    consumer.received = 1;
    await f.pollOnce();
    expect(f.emitted.map((e) => e.event)).toEqual(["data", "data"]);
    expect(f.files.has(secondAck)).toBe(true);
  });

  test("a loop no consumer reads for reads every message", async () => {
    const f = makeLoop();
    f.loop.setInboundFrameCap(50);
    plantBinary(f.files, 40);
    await f.pollOnce();
    plantBinary(f.files, 40);
    await f.pollOnce();
    expect(f.emitted.map((e) => e.event)).toEqual(["data", "data"]);
  });
});

// --- connection-per-poll session boundaries ----------------------------------
//
// In connection-per-poll mode the loop releases the transport session at
// each idle boundary and dials a fresh one at the next cycle's start. The
// directory is server-side, so the boundary destroys nothing durable: the
// loop holds its own state across it -- the sequence shadow, entry
// foreign-file snapshot, and responsible-file set -- and only
// resetSessionState(), never the boundary, clears them.

// Records every transport op and attaches the two optional cycle-boundary
// methods, so a test can see where the boundary falls relative to the loop's own
// ops.
function installConnectionPerPoll(
  client: FileTransportClient,
  trace: string[],
): void {
  const ops = [
    "list",
    "get",
    "put",
    "delete",
    "safeDelete",
    "rename",
    "createExclusive",
    "exists",
  ] as const;
  const methods = client as unknown as Record<
    (typeof ops)[number],
    (...args: never[]) => Promise<unknown>
  >;
  for (const op of ops) {
    const inner = methods[op].bind(client);
    methods[op] = async (...args: never[]) => {
      trace.push(op);
      return inner(...args);
    };
  }
  client.ensureConnected = async () => {
    trace.push("dial");
    return true;
  };
  client.releaseForIdle = async () => {
    trace.push("release");
  };
}

const RETAIN_OPTIONS: Partial<MessageLoopOptions> = {
  retainFiles: true,
  timestampInFilename: true,
};

// Plants the peer's retain-mode message for a given NNN, which retain never
// deletes: the directory accumulates the whole transcript and every poll
// re-lists it.
function plantRetainMessageAt(
  files: Map<string, Buffer>,
  nnn: number,
  payload: unknown,
): string {
  const body = objectMessage(payload, nnn);
  const name = messageFilename({
    id: PEER,
    timestampInFilename: true,
    byteCount: body.length,
    seq: nnn,
    ts: Date.UTC(2026, 0, 2, 3, 4, 5),
  });
  files.set(`${DIR}/${name}`, body);
  return name;
}

describe("FileSyncMessageLoop across connection-per-poll session boundaries", () => {
  // One poll cycle plus the release and reschedule its finally arms, with the
  // pending timer cleared so the next cycle starts from a quiet loop.
  const runCycle = async (f: LoopFixture): Promise<void> => {
    await f.pollOnce();
    f.loop.stop();
  };

  test("recvSeq stays aligned with the on-disk retain sequence across a session drop and re-dial", async () => {
    const files = new Map<string, Buffer>();
    const trace: string[] = [];
    const f = makeLoop(RETAIN_OPTIONS, {}, files);
    installConnectionPerPoll(f.client, trace);
    const planted = [0, 1, 2].map((nnn) =>
      plantRetainMessageAt(files, nnn, { n: nnn }),
    );

    for (let cycle = 0; cycle < 3; cycle++) {
      await runCycle(f);
      expect(internals(f.loop).recvSeq).toBe(cycle + 1);
      expect(internals(f.loop).lastAckedNNN).toBe(cycle);
    }

    expect(f.emitted.map((e) => e.arg)).toEqual([{ n: 0 }, { n: 1 }, { n: 2 }]);
    // Retain never deletes, so the on-disk sequence stays authoritative: each
    // re-dialed session re-lists the same transcript the released one saw, and
    // the shadow selects the next NNN from it rather than from anything the
    // session held.
    for (const name of planted) expect(files.has(`${DIR}/${name}`)).toBe(true);
    for (const name of planted)
      expect(
        files.has(
          `${DIR}/${ackMarkerName(SELF, name.slice(0, -".json".length))}`,
        ),
      ).toBe(true);
    // Every cycle ran inside its own dial/release bracket.
    expect(trace.filter((entry) => entry === "dial")).toHaveLength(3);
    expect(trace.filter((entry) => entry === "release")).toHaveLength(3);
    expect(trace[0]).toBe("dial");
    expect(trace[trace.length - 1]).toBe("release");
  });

  test("a mid-loop reconnect does not reset the sequence shadow", async () => {
    const files = new Map<string, Buffer>();
    const trace: string[] = [];
    const f = makeLoop(RETAIN_OPTIONS, {}, files);
    installConnectionPerPoll(f.client, trace);
    // The claim that a cycle boundary never resets the session, as a check: the
    // production callers of resetSessionState are the rendezvous recovery sites
    // and close(), none of which a poll cycle reaches.
    let resets = 0;
    const innerReset = f.loop.resetSessionState.bind(f.loop);
    f.loop.resetSessionState = () => {
      resets += 1;
      innerReset();
    };

    plantRetainMessageAt(files, 0, { n: 0 });
    await runCycle(f);
    expect(internals(f.loop).recvSeq).toBe(1);

    // Three further cycles with nothing to consume, each behind its own release
    // and re-dial.
    for (let cycle = 0; cycle < 3; cycle++) await runCycle(f);

    expect(internals(f.loop).recvSeq).toBe(1);
    expect(internals(f.loop).lastAckedNNN).toBe(0);
    expect(f.loop.seq).toBe(0);
    expect(resets).toBe(0);
    expect(trace.filter((entry) => entry === "dial")).toHaveLength(4);
    expect(trace.filter((entry) => entry === "release")).toHaveLength(4);
    expect(f.emitted.map((e) => e.arg)).toEqual([{ n: 0 }]);

    // The reset a cycle boundary never performs is what actually clears the
    // shadow, so the counters above were not simply inert.
    f.loop.resetSessionState();
    expect(internals(f.loop).recvSeq).toBe(0);
    expect(internals(f.loop).lastAckedNNN).toBe(-1);
  });

  test("retain-mode foreign and responsible-file bookkeeping is unchanged across cycles", async () => {
    const files = new Map<string, Buffer>();
    const trace: string[] = [];
    const f = makeLoop(RETAIN_OPTIONS, {}, files);
    installConnectionPerPoll(f.client, trace);
    // A foreign file the rendezvous entry scan snapshotted before the loop
    // started.
    files.set(`${DIR}/at-entry.txt`, Buffer.from("x"));
    f.foreignFileSnapshot.add("at-entry.txt");
    plantRetainMessageAt(files, 0, { n: 0 });
    plantRetainMessageAt(files, 1, { n: 1 });

    for (let cycle = 0; cycle < 4; cycle++) await runCycle(f);

    // Four release/re-dial boundaries introduced no foreign-file false
    // positive: the entry snapshot still classifies the same name as tolerated.
    expect(internals(f.loop).warnedUnexpectedFiles.size).toBe(0);
    expect(f.emitted.map((e) => e.arg)).toEqual([{ n: 0 }, { n: 1 }]);
    // Retain tracks nothing for cleanup, boundary or not.
    expect([...f.responsibleFiles]).toEqual([]);
    expect([...f.foreignFileSnapshot]).toEqual(["at-entry.txt"]);
    expect(trace.filter((entry) => entry === "release")).toHaveLength(4);

    // The snapshot is still discriminating rather than merely permissive: a
    // foreign file that was NOT there at entry is a genuine unexpected file
    // after the boundaries, exactly as it would be without them.
    files.set(`${DIR}/after-entry.txt`, Buffer.from("y"));
    await runCycle(f);

    expect(f.emitted.filter((e) => e.event === "error")).toEqual([]);
    expect([...internals(f.loop).warnedUnexpectedFiles]).toEqual([
      "after-entry.txt",
    ]);
  });
});

// --- retain mode (retainFiles: true) -----------------------------------------

test("retain mode: synchronize() throws UsageError when locklessRendezvous is false", async () => {
  // Class-boundary guard: constructing FileSyncConnection with retainFiles:
  // true but locklessRendezvous: false (or unset) bypasses the schema refine
  // and CLI imply, so synchronize() must catch the combination and throw before
  // entering any rendezvous path.
  const { client } = makeMockClient();
  client.list = async () => [];
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    retainFiles: true,
    // locklessRendezvous intentionally omitted (defaults to false)
  });
  conn.connected = true;
  conn.path = "/test";

  await expect(conn.synchronize()).rejects.toBeInstanceOf(UsageError);
});

test("retain mode: synchronize() throws UsageError when locklessRendezvous is explicitly false", async () => {
  // Explicit false must also be rejected, not just the default (unset) case.
  const { client } = makeMockClient();
  client.list = async () => [];
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    retainFiles: true,
    locklessRendezvous: false,
  });
  conn.connected = true;
  conn.path = "/test";

  await expect(conn.synchronize()).rejects.toBeInstanceOf(UsageError);
});

test("retain mode: multi-message exchange completes when delete() always fails", async () => {
  // Acceptance: two-party unit test demonstrating a full multi-message cycle
  // when the mock's delete() is stubbed to always throw.
  const sharedFiles = new Map<string, Buffer>();
  const clientOpts: MockClientOptions = {
    files: sharedFiles,
    deleteBehavior: "throw",
    createExclusiveBehavior: "throw",
  };

  const idA = "sender-a";
  const idB = "receiver-b";
  const connA = makeRetainConn(makeMockClient(clientOpts).client, idA, idB);
  const connB = makeRetainConn(makeMockClient(clientOpts).client, idB, idA);

  const received: unknown[] = [];
  let resolveAll!: () => void;
  const allReceived = new Promise<void>((r) => (resolveAll = r));
  connB.on("data", (msg) => {
    received.push(msg);
    if (received.length === 3) resolveAll();
  });

  // Send 3 messages concurrently with B's poller; the ack gate serializes
  // them even though delete() always fails.
  const sending = (async () => {
    await connA.send({ n: 1 });
    await connA.send({ n: 2 });
    await connA.send({ n: 3 });
  })();

  await runPoller(connB, allReceived);
  await sending;

  expect(received).toHaveLength(3);
  expect((received[0] as { n: number }).n).toBe(1);
  expect((received[1] as { n: number }).n).toBe(2);
  expect((received[2] as { n: number }).n).toBe(3);
});

test("retain mode: ack marker is written before the data event fires", async () => {
  const { client, files } = makeMockClient();
  const peerId = "peer-sender";
  const id = "receiver-me";

  const message = objectMessage({ v: 1 });
  const msgName = `${peerId}-20260101T000000-000-${message.length}.json`;
  files.set(`/test/${msgName}`, message);

  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
  });
  conn.id = id;
  conn.connected = true;
  conn.path = "/test";
  conn.peerId = peerId;

  let ackPresentAtEmit = false;
  let notifyReceived!: () => void;
  const delivered = new Promise<void>((r) => (notifyReceived = r));
  conn.on("data", () => {
    ackPresentAtEmit = [...files.keys()].some(
      (p) => p.includes(`${id}-`) && p.endsWith("-ack.json"),
    );
    notifyReceived();
  });

  await runPoller(conn, delivered);

  expect(ackPresentAtEmit).toBe(true);
});

// Returns the stem (name minus .json) of the single message file this party
// wrote, so a test can construct the ack the sender's gate waits for.
const lastSentStem = (files: Map<string, Buffer>, dir: string, id: string) => {
  const sent = [...files.keys()].find(
    (p) =>
      p.startsWith(`${dir}/${id}-`) && isMessageName(p.slice(`${dir}/`.length)),
  );
  if (sent === undefined) throw new Error("no sent message found");
  return sent.slice(`${dir}/`.length, -".json".length);
};

test("retain mode: sender blocks until the ack of its last message appears, then proceeds", async () => {
  const { client, files } = makeMockClient();
  const id = "sender-me";
  const peerId = "peer-receiver";

  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
  });
  conn.connected = true;
  conn.path = "/test";
  conn.id = id;
  conn.peerId = peerId;

  await conn.send({ first: true });
  const stem = lastSentStem(files, "/test", id);

  let secondDone = false;
  const secondSend = conn.send({ second: true }).then(() => {
    secondDone = true;
  });

  await new Promise((r) => setTimeout(r, 50));
  expect(secondDone).toBe(false);

  // Plant the zero-length ack named after the sent message; the gate matches it
  // by name existence (constructed from the stem, not parsed).
  files.set(`/test/${peerId}-${stem}-ack.json`, Buffer.alloc(0));

  await secondSend;
  expect(secondDone).toBe(true);
});

test("retain mode: an ack for a different message does not release the sender", async () => {
  const { client, files } = makeMockClient();
  const id = "sender-me";
  const peerId = "peer-receiver";

  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
  });
  conn.connected = true;
  conn.path = "/test";
  conn.id = id;
  conn.peerId = peerId;

  await conn.send({ first: true });
  const stem = lastSentStem(files, "/test", id);

  let secondDone = false;
  const secondSend = conn.send({ second: true }).then(() => {
    secondDone = true;
  });

  await new Promise((r) => setTimeout(r, 30));
  expect(secondDone).toBe(false);

  // An ack for a different message (a wrong stem) does not match the expected
  // name, so the gate stays closed.
  files.set(
    `/test/${peerId}-${id}-20260101T000000-999-5-ack.json`,
    Buffer.alloc(0),
  );

  await new Promise((r) => setTimeout(r, 30));
  expect(secondDone).toBe(false);

  // The ack of the actual last-sent message releases the gate.
  files.set(`/test/${peerId}-${stem}-ack.json`, Buffer.alloc(0));

  await secondSend;
  expect(secondDone).toBe(true);
});

test("retain mode: first send proceeds immediately without any ack", async () => {
  const { client, files } = makeMockClient();
  const id = "sender-me";
  const peerId = "peer-receiver";

  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
  });
  conn.connected = true;
  conn.path = "/test";
  conn.id = id;
  conn.peerId = peerId;

  // No acks present; first send must resolve without waiting.
  await conn.send({ first: true });

  const messageFiles = [...files.keys()].filter(
    (p) =>
      p.includes(`${id}-`) && p.endsWith(".json") && !p.endsWith("-ack.json"),
  );
  expect(messageFiles).toHaveLength(1);
});

test("retain mode: cleanup() does not delete exchange files", async () => {
  const { client, files } = makeMockClient();
  const peerId = "peer-sender";
  const id = "receiver-me";

  const message = objectMessage({ v: 1 });
  const msgName = `${peerId}-20260101T000000-000-${message.length}.json`;
  files.set(`/test/${msgName}`, message);

  const safeDeleted: string[] = [];
  const origSafeDelete = client.safeDelete.bind(client);
  client.safeDelete = async (p: string) => {
    safeDeleted.push(p);
    return origSafeDelete(p);
  };

  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
  });
  conn.id = id;
  conn.connected = true;
  conn.path = "/test";
  conn.peerId = peerId;

  let notifyReceived!: () => void;
  const delivered = new Promise<void>((r) => (notifyReceived = r));
  conn.on("data", () => notifyReceived());

  await runPoller(conn, delivered);

  await conn.cleanup();
  expect(safeDeleted).toHaveLength(0);
  const ackOnDisk = [...files.keys()].find(
    (p) => p.includes(`${id}-`) && p.endsWith("-ack.json"),
  );
  expect(ackOnDisk).toBeDefined();
});

test("retain mode: a consumed message file is retained on a delete-capable transport", async () => {
  const { client, files } = makeMockClient();
  const peerId = "peer-sender";
  const id = "receiver-me";

  const message = objectMessage({ v: 1 });
  const msgName = `${peerId}-20260101T000000-000-${message.length}.json`;
  const msgPath = `/test/${msgName}`;
  files.set(msgPath, message);

  // Spy on delete() so the test fails if any deletion is attempted at all.
  const deleted: string[] = [];
  const origDelete = client.delete.bind(client);
  client.delete = async (p: string) => {
    deleted.push(p);
    return origDelete(p);
  };

  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
  });
  conn.id = id;
  conn.connected = true;
  conn.path = "/test";
  conn.peerId = peerId;

  let notifyReceived!: () => void;
  const delivered = new Promise<void>((r) => (notifyReceived = r));
  conn.on("data", () => notifyReceived());

  await runPoller(conn, delivered);

  expect(files.has(msgPath)).toBe(true);
  expect(deleted).toHaveLength(0);
  const ackOnDisk = [...files.keys()].some(
    (p) => p.includes(`${id}-`) && p.endsWith("-ack.json"),
  );
  expect(ackOnDisk).toBe(true);
});

test("retain mode: a message reprocessed after an emit failure is not acked twice", async () => {
  // The ack is written before emit, and on an emit failure recvSeq stays so the
  // (never-deleted) message is reprocessed on the next poll. The ack write must
  // produce exactly one marker across that retry, even though the message is
  // processed twice.
  const { client, files } = makeMockClient();
  const peerId = "peer-sender";
  const id = "receiver-me";

  const message = objectMessage({ v: 1 });
  const msgName = `${peerId}-20260101T000000-000-${message.length}.json`;
  files.set(`/test/${msgName}`, message);

  // Count ack writes via rename rather than the on-disk file set: the ack name
  // is a pure function of the consumed message's fixed name, so a duplicate
  // write would overwrite the first under an identical name and be invisible to
  // a file-count check.
  const ackRenames: string[] = [];
  const origRename = client.rename.bind(client);
  client.rename = async (from: string, to: string) => {
    if (to.endsWith("-ack.json")) ackRenames.push(to);
    return origRename(from, to);
  };

  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
  });
  conn.id = id;
  conn.connected = true;
  conn.path = "/test";
  conn.peerId = peerId;

  // Fail the first emit so the message is reprocessed; deliver on the second.
  let emitCount = 0;
  const received: unknown[] = [];
  let notifyReceived!: () => void;
  const delivered = new Promise<void>((r) => (notifyReceived = r));
  conn.on("data", (msg) => {
    emitCount += 1;
    if (emitCount === 1) throw new Error("data handler failed on first emit");
    received.push(msg);
    notifyReceived();
  });
  // Swallow the error the failed emit raises through poll() so the poller keeps
  // running and reprocesses the retained message.
  conn.on("error", () => {});

  await runPoller(conn, delivered);

  expect(emitCount).toBeGreaterThanOrEqual(2);
  expect(received).toHaveLength(1);
  expect(ackRenames).toHaveLength(1);
});

test("retain mode: ack-wait timeout throws a UsageError on the peer budget", async () => {
  const { client } = makeMockClient();
  const id = "sender-me";
  const peerId = "peer-receiver";

  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
  });
  // Opened rather than hand-flagged as connected: the wait's budget is the live
  // peer-inactivity budget, read from the config as boundTransport's is.
  await conn.open({
    channel: "filedrop",
    path: "/test",
    options: { inactivityTimeoutMs: 100 },
  });
  conn.path = "/test";
  conn.id = id;
  conn.peerId = peerId;

  // First send arms its own budget and does not block; no ack will arrive, so
  // the second send spends its own whole budget waiting for one.
  await conn.send({ first: true });

  await expect(conn.send({ second: true })).rejects.toBeInstanceOf(UsageError);
});

test("retain mode + lockless rendezvous: multi-message exchange completes end-to-end", async () => {
  // Primary production configuration: sync-mediated transports that lack both
  // atomic exclusive-create and deletion visibility need lockless_rendezvous
  // for rendezvous AND retain_files for message-loop signaling. This test
  // covers the one combination that had zero prior coverage.
  const idA = "00000000-0000-4000-8000-000000000001"; // sorts lower
  const idB = "ffffffff-ffff-4fff-bfff-ffffffffffff"; // sorts higher

  const deleteCalls: string[] = [];
  const retainOpts = {
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
  };
  const { connA, connB } = makeRendezvousPair(
    idA,
    retainOpts,
    idB,
    retainOpts,
    {
      client: {
        deleteBehavior: "throw",
        createExclusiveBehavior: "throw",
        onDelete: (path) => deleteCalls.push(path),
      },
      timeToLiveMs: 5_000,
      pollingFrequency: 10,
    },
  );

  await Promise.all([connA.synchronize(), connB.synchronize()]);
  expect(connA.peerId).toBe(idB);
  expect(connB.peerId).toBe(idA);

  const received: unknown[] = [];
  let resolveAll!: () => void;
  const allReceived = new Promise<void>((r) => (resolveAll = r));
  connB.on("data", (msg) => {
    received.push(msg);
    if (received.length === 3) resolveAll();
  });

  const sending = (async () => {
    await connA.send({ n: 1 });
    await connA.send({ n: 2 });
    await connA.send({ n: 3 });
  })();

  await runPoller(connB, allReceived);
  await sending;

  expect(received).toHaveLength(3);
  expect((received[0] as { n: number }).n).toBe(1);
  expect((received[1] as { n: number }).n).toBe(2);
  expect((received[2] as { n: number }).n).toBe(3);
  // delete() was never called: retain mode on a no-delete transport must not
  // attempt deletion anywhere in the rendezvous-to-message-loop path.
  expect(deleteCalls).toHaveLength(0);
});

// --- send() advances seq only after the durable rename -----------------------

test("retain mode: send() does not advance seq when rename throws", async () => {
  // Regression guard: a write failure must not leave this.seq past the slot of
  // the unwritten message, which would cause the retain-mode ack gate to wait
  // forever for the ack of a message that was never written.
  const { client } = makeMockClient();
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
  });
  conn.connected = true;
  conn.path = "/test";
  conn.id = "sender-me";
  conn.peerId = "peer-receiver";

  const seqBefore = conn.seq;

  client.rename = async () => {
    throw new Error("rename failed");
  };

  await expect(conn.send({ n: 1 })).rejects.toThrow("rename failed");

  // seq must be unchanged: the message was never committed to disk.
  expect(conn.seq).toBe(seqBefore);
});

// --- retain => timestampInFilename guard in synchronize() --------------------

test("retain mode: synchronize() throws UsageError when timestampInFilename is false", async () => {
  // Guard fires when retainFiles=true and timestampInFilename=false (even when
  // locklessRendezvous=true, so it is the timestamp guard that triggers).
  const { client } = makeMockClient();
  client.list = async () => [];
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    retainFiles: true,
    locklessRendezvous: true,
    timestampInFilename: false,
  });
  conn.connected = true;
  conn.path = "/test";

  await expect(conn.synchronize()).rejects.toBeInstanceOf(UsageError);
});

test("retain mode: poll() duplicate-NNN error is a UsageError and stops the poller", async () => {
  // The duplicate-NNN throw is a UsageError (terminal protocol violation). A
  // UsageError in the non-TOCTOU catch branch sets pollerActive=false before
  // emitting, so the finally block does not reschedule and the error fires
  // exactly once without the handler calling stop().
  const { client, files } = makeMockClient();
  const peerId = "peer-sender";
  const id = "receiver-me";

  // Plant two message files with the same NNN (0): the poller scan for
  // recvSeq=0 will find both and throw the duplicate-NNN UsageError.
  const msg = objectMessage({ v: 1 });
  files.set(`/test/${peerId}-20260101T000000-000-${msg.length}.json`, msg);
  files.set(`/test/${peerId}-20260101T120000-000-${msg.length}.json`, msg);

  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
  });
  conn.id = id;
  conn.connected = true;
  conn.path = "/test";
  conn.peerId = peerId;

  // Do NOT stop the poller in the handler: it must stop itself before the emit
  // so the finally block does not reschedule. The settle gives a wrong
  // reschedule two poll intervals to show up as a second error.
  const { errors, pollerActiveBeforeDriverStop } = await driveUntilError(conn, {
    settleMs: 50,
  });

  expect(errors).toHaveLength(1);
  expect(errors[0]).toBeInstanceOf(UsageError);
  expect((errors[0] as Error).message).toContain("more than one message file");

  // pollerActive must be false: the poller stopped itself before emitting.
  expect(pollerActiveBeforeDriverStop).toBe(false);
});

test("retain mode: poll() seq-mismatch (UsageError) stops the poller", async () => {
  // The seq-mismatch UsageError also stops the poller, consistent with the
  // duplicate-NNN path above.
  const { client, files } = makeMockClient();
  const peerId = "peer-sender";
  const id = "receiver-me";

  // Plant a message whose body seq disagrees with the filename NNN (NNN=0,
  // body seq=99). The validator throws UsageError on the mismatch.
  const msg = objectMessage({ v: 1 }, 99);
  files.set(`/test/${peerId}-20260101T000000-000-${msg.length}.json`, msg);

  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
  });
  conn.id = id;
  conn.connected = true;
  conn.path = "/test";
  conn.peerId = peerId;

  // Do NOT stop the poller in the handler: it must stop itself. The settle gives
  // a wrong reschedule time to trigger a second error.
  const { errors, pollerActiveBeforeDriverStop } = await driveUntilError(conn, {
    settleMs: 50,
  });

  expect(errors).toHaveLength(1);
  expect(errors[0]).toBeInstanceOf(UsageError);
  expect((errors[0] as Error).message).toContain("seq=");

  expect(pollerActiveBeforeDriverStop).toBe(false);
});

test("retain mode: send() honors an ack already on disk even when its peer budget is spent", async () => {
  // Regression guard for the ack-gate ordering: the wait checks for the
  // qualifying ack BEFORE its deadline, so an already-written ack is honored
  // rather than discarded as a spurious timeout. What bounds this wait is
  // the peer-inactivity budget armed at THIS send (inactivityTimeoutMs, via
  // open(), not a hand-flagged connection), not the connection's timeToLive.
  //
  // It is armed by a clock that jumps two budgets on every reading, so any
  // LATER reading is already past the deadline. The real ordering never
  // takes a later reading -- it lists, finds the ack, and breaks -- while a
  // deadline-first loop would read a spent budget and throw before listing.
  const { client, files } = makeMockClient();
  const id = "sender-me";
  const peerId = "peer-receiver";
  const PEER_BUDGET_MS = 100;
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
  });
  await conn.open({
    channel: "filedrop",
    path: "/test",
    options: { inactivityTimeoutMs: PEER_BUDGET_MS },
  });
  conn.id = id;
  conn.peerId = peerId;

  // First send (seq=0) passes the gate without waiting and records the sent
  // message as lastSentFile. Plant the ack of that message so the next send's
  // gate finds it on its first check.
  await conn.send({ n: 1 });
  const stem = lastSentStem(files, "/test", id);
  files.set(`/test/${peerId}-${stem}-ack.json`, Buffer.alloc(0));

  const realNow = Date.now.bind(Date);
  const origin = realNow();
  let readings = 0;
  Date.now = () => origin + readings++ * PEER_BUDGET_MS * 2;
  let listings = 0;
  const realList = client.list.bind(client);
  client.list = async (p: string) => {
    listings += 1;
    return realList(p);
  };

  try {
    await expect(conn.send({ n: 2 })).resolves.toBeUndefined();
    expect(conn.seq).toBe(2);
    // One listing: the ack was honored on the wait's first check, before the
    // spent deadline could be consulted at all.
    expect(listings).toBe(1);
  } finally {
    Date.now = realNow;
  }
});

test("retain mode: writeAck is deterministic and idempotent by name (hyphen-containing id)", async () => {
  // The marker name is a pure function of this party's id and the acknowledged
  // file's fixed name, so two writes for the same message yield the identical
  // name and a single zero-length file -- no duplicate even if the per-message
  // write guard is bypassed. `site-a` exercises a hyphen-containing id, proving
  // the name is built by concatenation and never split back into ids.
  const { client, files } = makeMockClient();
  const conn = makeRetainConn(client, "site-a", "b"); // path "/shared"
  const writeAck = (
    conn as unknown as {
      writeAck: (dir: string, originalName: string) => Promise<string>;
    }
  ).writeAck.bind(conn);

  const messageName = "b-20260101T000000-000-42.json";
  const originalName = messageName.slice(0, -".json".length);

  const first = await writeAck("/shared", originalName);
  const second = await writeAck("/shared", originalName);

  expect(first).toBe("site-a-b-20260101T000000-000-42-ack.json");
  expect(second).toBe(first);
  const acks = [...files.keys()].filter((p) => p.endsWith("-ack.json"));
  expect(acks).toHaveLength(1);
  expect(files.get(`/shared/${first}`)!.length).toBe(0);
});

test("retain mode: a peer message with a valid byte count but unparseable NNN is a terminal error", async () => {
  const { client, files } = makeMockClient();
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 5_000),
    verbose: -1,
    locklessRendezvous: true,
    timestampInFilename: true,
    retainFiles: true,
  });
  conn.id = "me";
  conn.connected = true;
  conn.path = "/test";
  conn.peerId = "peer";

  // Byte-count terminal (5) but the NNN segment ("foo") is non-numeric.
  files.set("/test/peer-foo-5.json", Buffer.from("xxxxx"));

  const { errors, pollerActiveBeforeDriverStop } = await driveUntilError(conn);

  expect(errors).toHaveLength(1);
  // A malformed-protocol UsageError, NOT a bilateral-mismatch: both sides
  // already agreed on retain/timestamp at rendezvous, so a "your settings
  // disagree" message would misdirect the operator.
  expect(errors[0]).toBeInstanceOf(UsageError);
  expect(errors[0]).not.toBeInstanceOf(BilateralModeMismatchError);
  expect((errors[0] as Error).message).toContain("no message number");
  expect(sanitizeErrorForDisplay(errors[0])).toContain(
    "message file: peer-foo-5.json",
  );
  expect(pollerActiveBeforeDriverStop).toBe(false);
});

describe("message-name grammar", () => {
  test("a digits-terminal name with no <id>- part is foreign, not a message", () => {
    for (const name of ["2024.json", "7.json"]) {
      expect(parseMessageByteCount(name)).toBeUndefined();
      expect(isProtocolGrammarName(name)).toBe(false);
    }
    expect(parseMessageByteCount("peer-2024.json")).toBe(2024);
    expect(isProtocolGrammarName("peer-2024.json")).toBe(true);
  });
});

// Runs the poller for `ms` of virtual time, so the number of poll cycles in
// the window does not depend on how loaded the machine is, and reports whether
// the poller was still active just before it was stopped.
async function runOnVirtualClock(
  f: LoopFixture,
  ms: number,
): Promise<{ pollerActive: boolean }> {
  vi.useFakeTimers();
  try {
    f.loop.start();
    await vi.advanceTimersByTimeAsync(ms);
    const { pollerActive } = f.loop as unknown as LoopInternals;
    f.loop.stop();
    return { pollerActive };
  } finally {
    vi.useRealTimers();
  }
}

describe("FileSyncMessageLoop delete-mode consume failure", () => {
  test.each([
    { retainFilesByOption: undefined, step: "set retain_files: true." },
    { retainFilesByOption: false, step: "set retain_files: true." },
    { retainFilesByOption: true, step: "run with --retain-files." },
  ])(
    "the next step after a failed delete, retain mode set by an option $retainFilesByOption, is to $step",
    async ({ retainFilesByOption, step }) => {
      const f = makeLoop({ pollingFrequency: 1, retainFilesByOption });
      plantDeleteMessage(f.files, { hi: true });
      f.client.delete = async () => {
        throw new Error("permission denied");
      };

      await runOnVirtualClock(f, 100);

      const [error] = f.emitted.filter((e) => e.event === "error");
      expect((error.arg as Error).message).toBe(
        "could not delete a partner message after reading it (two attempts). " +
          "In delete mode each message is deleted once read, so the account " +
          "must be allowed to delete files in the exchange directory. Grant " +
          `that permission, or have both parties ${step}`,
      );
    },
  );

  test("a message whose delete fails twice is never delivered and the poller stops", async () => {
    const f = makeLoop({ pollingFrequency: 1 });
    plantDeleteMessage(f.files, { hi: true });
    f.client.delete = async () => {
      throw new Error("permission denied");
    };

    await runOnVirtualClock(f, 100);

    expect(f.emitted.filter((e) => e.event === "data")).toHaveLength(0);
    const errors = f.emitted.filter((e) => e.event === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0].arg).toBeInstanceOf(UsageError);
    expect(errors[0].pollerActiveAtEmit).toBe(false);
    const rendered = sanitizeErrorForDisplay(errors[0].arg);
    expect(rendered).toContain("could not delete a partner message");
    expect(rendered).toContain("retain_files: true");
    expect(rendered).toContain("permission denied");
    expect(f.files.size).toBe(1);
  });

  test.each([
    { at: "the first delete", earlier: 0 },
    { at: "the delete that follows a failed one", earlier: 1 },
  ])(
    "a delete cut off twice at $at is not tried again and names the server's limit",
    async ({ earlier }) => {
      const f = makeLoop({ pollingFrequency: 1 });
      plantDeleteMessage(f.files, { hi: true });
      const cutOff = sessionLostAgainError(new Error("the session dropped"));
      let deletes = 0;
      f.client.delete = async () => {
        deletes += 1;
        throw deletes > earlier ? cutOff : new Error("a passing failure");
      };

      const { pollerActive } = await runOnVirtualClock(f, 100);

      expect(deletes).toBe(earlier + 1);
      expect(f.emitted).toEqual([
        { event: "error", arg: cutOff, pollerActiveAtEmit: false },
      ]);
      expect(f.emitted[0].arg).toBe(cutOff);
      expect(pollerActive).toBe(false);
      expect(f.files.size).toBe(1);
    },
  );

  // Checked on the error object, not the rendering: the display sink redacts
  // every link again, so only the raw link shows where redaction ran.
  test("the message file detail redacts a key marker in the name where it is composed", async () => {
    const f = makeLoop({ pollingFrequency: 1 });
    f.state.peerId = "-----BEGIN RSA PRIVATE KEY-----";
    plantDeleteMessage(f.files, { hi: true }, f.state.peerId);
    f.client.delete = async () => {
      throw new Error("permission denied");
    };

    await runOnVirtualClock(f, 100);

    const errors = f.emitted.filter((e) => e.event === "error");
    expect(errors).toHaveLength(1);
    const err = errors[0].arg as Error;
    expect(err.message).toContain("could not delete a partner message");
    expect((err.cause as Error).message).toBe(
      "message file: [redacted private key]",
    );
  });

  test.each([
    ["local unlink", "ENOENT"],
    ["SFTP SSH_FX_NO_SUCH_FILE", 2],
  ])(
    "a retry that finds the message already deleted (%s) delivers it once",
    async (_transport, absentCode) => {
      const f = makeLoop({ pollingFrequency: 1 });
      plantDeleteMessage(f.files, { hi: true });
      let deleteCalls = 0;
      f.client.delete = async (path: string) => {
        deleteCalls++;
        f.files.delete(path);
        if (deleteCalls === 1) throw new Error("connection reset");
        throw Object.assign(new Error("no such file"), { code: absentCode });
      };

      const { pollerActive } = await runOnVirtualClock(f, 100);

      expect(deleteCalls).toBe(2);
      const delivered = f.emitted.filter((e) => e.event === "data");
      expect(delivered).toHaveLength(1);
      expect(delivered[0].arg).toEqual({ hi: true });
      expect(f.emitted.filter((e) => e.event === "error")).toHaveLength(0);
      expect(pollerActive).toBe(true);
    },
  );
});

describe("FileSyncMessageLoop stop during the idle-boundary release", () => {
  test("stop() while releaseForIdle is pending arms no further poll", async () => {
    const f = makeLoop();
    let releaseStarted!: () => void;
    const started = new Promise<void>((r) => (releaseStarted = r));
    let finishRelease!: () => void;
    f.client.releaseForIdle = () => {
      releaseStarted();
      return new Promise<void>((r) => (finishRelease = r));
    };

    const cycle = f.pollOnce();
    await started;
    f.loop.stop();
    finishRelease();
    await cycle;

    const { poller } = f.loop as unknown as {
      poller: NodeJS.Timeout | undefined;
    };
    f.loop.stop();
    expect(poller).toBeUndefined();
  });
});
