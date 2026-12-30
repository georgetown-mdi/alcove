import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { vi, test, expect, beforeEach, afterEach } from "vitest";
import { minimalPreparedExchange } from "@alcove/exchange/testing/minimalExchange";

// This test lives in its own file because it mocks process.exit to a no-op
// and delivers a real process.emit("SIGINT") while a live filedrop exchange
// polls -- both process-global effects a shared vitest process would
// otherwise leak into other tests, including protocol.test.ts's two-party
// rendezvous (bounded in the low hundreds of milliseconds).

// runProtocol pulls in PSI at module load; the factory is never invoked here
// (the interrupt lands before the exchange begins) but stub it so the WASM
// module is not loaded.
vi.mock("@openmined/psi.js", () => ({
  default: vi.fn().mockResolvedValue({}),
}));

// What the run did, in the order it did it: each operator log line and each
// close of the PSI progress display, so a test can assert which of the two the
// interrupt reached first. Hoisted because the module mocks below close over it.
const runEvents = vi.hoisted(() => ({ ordered: [] as Array<string> }));

// Keep file-sync real -- FileSyncConnection and the rendezvous especially,
// since the interrupt has to land on a live exchange -- and replace only the
// operator logger, whose lines are recorded rather than printed, and
// runExchange, which nothing here should reach.
vi.mock("@alcove/untrusted-text/logger", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/untrusted-text/logger")>();
  const record =
    (level: string) =>
    (...args: unknown[]) =>
      runEvents.ordered.push(`${level}: ${String(args[0])}`);
  return {
    ...actual,
    getLogger: () => ({
      info: record("info"),
      warn: record("warn"),
      error: record("error"),
      debug: record("debug"),
      trace: record("trace"),
    }),
  };
});

vi.mock("@alcove/exchange/exchange", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/exchange/exchange")>();
  return {
    ...actual,
    runExchange: vi.fn(),
  };
});

// The display itself is unit-tested (psiProgressDisplay.test.ts); here only the
// moment its close lands matters.
vi.mock("../../src/psiProgressDisplay", () => ({
  createPsiProgressDisplay: () => ({
    report: () => {},
    partnerWait: () => {},
    stage: () => {},
    partnerReached: () => {},
    connectionSettled: () => {},
    close: () => runEvents.ordered.push("progress display closed"),
  }),
  terminalPsiStatusLine: () => undefined,
  withFirstRoundCountDisplay: (
    _params: unknown,
    check: (onProgress: () => void) => Promise<void>,
  ) => check(() => {}),
}));

// A teardown a test can hold open, standing in for a hung folder or server,
// and a notice delay a test can set. An unheld teardown does real file I/O,
// which a loaded machine can stretch past the short default.
const teardown = vi.hoisted(() => ({
  hold: undefined as Promise<void> | undefined,
  noticeDelayMs: 200,
}));
vi.mock("../../src/transportTeardown", async (importActual) => {
  const actual =
    await importActual<typeof import("../../src/transportTeardown")>();
  return {
    ...actual,
    get TEARDOWN_WAIT_NOTICE_DELAY_MS() {
      return teardown.noticeDelayMs;
    },
    closeWithinCeiling: async (
      ceilingMs: number,
      close: () => Promise<void>,
    ) => {
      await teardown.hold;
      return actual.closeWithinCeiling(ceilingMs, close);
    },
  };
});

import { runExchange } from "@alcove/exchange/exchange";

import { runProtocol } from "../../src/protocol";
import {
  teardownWaitNotice,
  transportTeardownCeilingMs,
} from "../../src/transportTeardown";
import { recordProcessExit } from "../exitCapture";
import { fileKeyStore } from "../../src/keyStore";

// 32 zero bytes in base64url (43 chars, no padding).
const TOKEN_A = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

// Unused: the exchange this value feeds is never reached.
const minimalPrepared = minimalPreparedExchange();

// fd-3 sentinel and capture: wrap writeSync so a write to the machine-interface
// descriptor (EVENT_STREAM_FD = 3) lands in a buffer -- never on the real
// descriptor, which the test process does not own -- while every other fd passes
// through. The test drains the capture and accounts for every line it caused,
// and afterEach asserts the capture is empty, so an emission the test did not
// expect fails it.
const EVENT_STREAM_FD = 3;
let fd3Chunks: Buffer[];
let realWriteSync: typeof fs.writeSync;

/** Drain the captured fd-3 bytes and return them parsed, one event per line. */
function takeFd3Lines(): Array<Record<string, unknown>> {
  const text = Buffer.concat(fd3Chunks).toString("utf8");
  fd3Chunks.length = 0;
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Make fstatSync succeed for fd 3 (pass every other target through). */
function mockFd3Open(): void {
  const realFstatSync = fs.fstatSync;
  vi.spyOn(fs, "fstatSync").mockImplementation(((
    fd: number,
    ...rest: unknown[]
  ) => {
    if (fd === EVENT_STREAM_FD) return {} as fs.Stats;
    return (realFstatSync as (...a: unknown[]) => fs.Stats)(fd, ...rest);
  }) as typeof fs.fstatSync);
}

let tmpDir: string;
let dropDir: string;

beforeEach(() => {
  runEvents.ordered.length = 0;
  teardown.hold = undefined;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-proto-interrupt-"));
  dropDir = path.join(tmpDir, "drop");
  fs.mkdirSync(dropDir);

  fd3Chunks = [];
  realWriteSync = fs.writeSync;
  vi.spyOn(fs, "writeSync").mockImplementation(((
    fd: number,
    ...args: unknown[]
  ) => {
    if (fd === EVENT_STREAM_FD) {
      const [buffer, offset, length] = args as [Buffer, number, number];
      fd3Chunks.push(Buffer.from(buffer.subarray(offset, offset + length)));
      return length;
    }
    return (realWriteSync as (...a: unknown[]) => number)(fd, ...args);
  }) as typeof fs.writeSync);
});

afterEach(() => {
  expect(fd3Chunks).toHaveLength(0);
  vi.mocked(fs.writeSync).mockRestore();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("a SIGINT interrupt under --event-stream emits no terminal event", async () => {
  // The contract a supervisor reads an interrupt by (docs/spec/CLI_EVENTS.md):
  // no terminal event, plus exit 130 -- otherwise the web job manager
  // synthesizes a terminal state and reports the cancellation as an outcome.
  // process.exit is mocked, the harder case: the signal handler returns
  // instead of terminating, so the interrupt hits the main catch's
  // in-flight-error path rather than the bypass a real exit gives.
  mockFd3Open();
  const exitSpy = recordProcessExit();
  const signalListenersBefore = {
    SIGINT: process.listenerCount("SIGINT"),
    SIGTERM: process.listenerCount("SIGTERM"),
  };
  const keyFile = path.join(tmpDir, "interrupted.key");
  const run = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: { pollIntervalMs: 1, peerTimeoutMs: 5_000 },
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFile) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
    fileSyncRuntime: { eventStream: true },
  });
  // Observe the outcome from the moment the run exists. The interrupt settles it
  // at a moment of its own choosing, which can fall between the polls of the
  // waitFor below, and an outcome nothing is watching for is an unhandled
  // rejection rather than a test result.
  const settled = Promise.allSettled([run]);
  try {
    // Cancel once the lone inviter is waiting at the rendezvous, past the
    // prepare block and so inside the window the signal handlers cover.
    await vi.waitFor(
      () => expect(fs.readdirSync(dropDir).length).toBeGreaterThan(0),
      { timeout: 5_000 },
    );
    // A synthetic emit with no listener registered is a silent no-op, so
    // confirm the assumption the emit below rests on: the run's own handler
    // is installed and is what receives the signal.
    expect(process.listenerCount("SIGINT")).toBe(
      signalListenersBefore.SIGINT + 1,
    );
    process.emit("SIGINT");
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(130), {
      timeout: 5_000,
    });
    await settled;
  } finally {
    exitSpy.mockRestore();
    vi.mocked(fs.fstatSync).mockRestore();
  }

  // The interrupted run deregistered its own signal handlers before settling:
  // nothing of it is left listening on this process.
  expect(process.listenerCount("SIGINT")).toBe(signalListenersBefore.SIGINT);
  expect(process.listenerCount("SIGTERM")).toBe(signalListenersBefore.SIGTERM);
  // The signal arrived at the rendezvous, so the exchange itself never started;
  // an interrupt that landed later would exercise a different catch path than
  // the one under test.
  expect(vi.mocked(runExchange)).not.toHaveBeenCalled();

  // Nothing terminal, and no metrics summary either -- the summary is emitted
  // only immediately before a terminal event.
  const types = takeFd3Lines().map((line) => line.type);
  expect(types).not.toContain("result");
  expect(types).not.toContain("error");
  expect(types).not.toContain("metrics");
});

test("an interrupt drops the live progress line before it logs anything", async () => {
  // Ctrl-C lands mid-operation with the cursor parked on the redrawn progress
  // row, so the display is closed before the first interrupt line: otherwise
  // "caught SIGINT, stopping" is written over the half-drawn row.
  const exitSpy = recordProcessExit();
  const keyFile = path.join(tmpDir, "interrupted-progress.key");
  const run = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: { pollIntervalMs: 1, peerTimeoutMs: 5_000 },
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFile) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });
  const settled = Promise.allSettled([run]);
  try {
    await vi.waitFor(
      () => expect(fs.readdirSync(dropDir).length).toBeGreaterThan(0),
      { timeout: 5_000 },
    );
    process.emit("SIGINT");
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(130), {
      timeout: 5_000,
    });
    await settled;
  } finally {
    exitSpy.mockRestore();
  }

  const closed = runEvents.ordered.indexOf("progress display closed");
  const firstInterruptLine = runEvents.ordered.indexOf(
    "info: caught SIGINT, stopping",
  );
  expect(closed).toBeGreaterThanOrEqual(0);
  expect(firstInterruptLine).toBeGreaterThan(closed);
});

/**
 * Start a filedrop run, deliver `signals` back to back once it has posted,
 * and return the exit codes it asked for and the "caught" lines it logged.
 */
async function deliverSignals(
  signals: readonly NodeJS.Signals[],
): Promise<{ exits: unknown[]; caught: string[] }> {
  const exitSpy = recordProcessExit();
  const keyFile = path.join(tmpDir, "interrupted-twice.key");
  try {
    const run = runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: { pollIntervalMs: 1, peerTimeoutMs: 5_000 },
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFile) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-c",
    });
    const settled = Promise.allSettled([run]);
    await vi.waitFor(
      () => expect(fs.readdirSync(dropDir).length).toBeGreaterThan(0),
      { timeout: 5_000 },
    );
    for (const signal of signals) process.emit(signal);
    // Each handler that runs logs its line before its first await, and ends
    // in one exit.
    const caught = runEvents.ordered.filter((line) =>
      line.startsWith("info: caught SIG"),
    );
    await vi.waitFor(
      () => expect(exitSpy).toHaveBeenCalledTimes(caught.length),
      { timeout: 5_000 },
    );
    await settled;
    return { exits: exitSpy.mock.calls.map(([code]) => code), caught };
  } finally {
    exitSpy.mockRestore();
  }
}

test("a second Ctrl-C ends the run", async () => {
  const { exits, caught } = await deliverSignals(["SIGINT", "SIGINT"]);
  expect(caught).toEqual([
    "info: caught SIGINT, stopping",
    "info: caught SIGINT, stopping",
  ]);
  expect(exits).toEqual([130, 130]);
});

test("a SIGTERM after a SIGINT still ends the run", async () => {
  const { exits, caught } = await deliverSignals(["SIGINT", "SIGTERM"]);
  expect(caught).toEqual([
    "info: caught SIGINT, stopping",
    "info: caught SIGTERM, stopping",
  ]);
  expect(exits).toEqual([143, 130]);
});

test("a cleanup that finishes quickly prints no notice", async () => {
  // A delay no cleanup reaches, so a slow machine cannot print the notice. A
  // timer left set is found in the calls, not waited for. The odd value tells
  // the notice timer apart from the other timers a run sets.
  const shortDelayMs = teardown.noticeDelayMs;
  teardown.noticeDelayMs = 987_654_321;
  const setTimer = vi.spyOn(globalThis, "setTimeout");
  const clearTimer = vi.spyOn(globalThis, "clearTimeout");
  try {
    const { exits } = await deliverSignals(["SIGINT"]);
    expect(exits).toEqual([130]);
    const noticeTimers = setTimer.mock.calls.flatMap(([, delayMs], call) =>
      delayMs === teardown.noticeDelayMs
        ? [setTimer.mock.results[call]?.value]
        : [],
    );
    expect(noticeTimers).toHaveLength(1);
    expect(clearTimer).toHaveBeenCalledWith(noticeTimers[0]);
    expect(
      runEvents.ordered.filter((line) => line.includes("Ctrl-C again")),
    ).toEqual([]);
  } finally {
    teardown.noticeDelayMs = shortDelayMs;
    setTimer.mockRestore();
    clearTimer.mockRestore();
  }
});

test("a slow cleanup says so once, and a second Ctrl-C during it exits 130 without waiting", async () => {
  const notice = `info: ${teardownWaitNotice(
    transportTeardownCeilingMs("filedrop"),
    false,
  )}`;
  let release: () => void = () => {};
  teardown.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const signalListenersBefore = {
    SIGINT: process.listenerCount("SIGINT"),
    SIGTERM: process.listenerCount("SIGTERM"),
  };
  const exitSpy = recordProcessExit();
  try {
    const run = runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: { pollIntervalMs: 1, peerTimeoutMs: 5_000 },
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(path.join(tmpDir, "slow-cleanup.key")),
      },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-d",
    });
    const settled = Promise.allSettled([run]);
    await vi.waitFor(
      () => expect(fs.readdirSync(dropDir).length).toBeGreaterThan(0),
      { timeout: 5_000 },
    );
    process.emit("SIGINT");
    await vi.waitFor(() => expect(runEvents.ordered).toContain(notice), {
      timeout: 5_000,
    });
    expect(exitSpy).not.toHaveBeenCalled();

    // The second signal exits while the first handler's cleanup is still
    // held open.
    process.emit("SIGINT");
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(130), {
      timeout: 5_000,
    });
    expect(exitSpy).toHaveBeenCalledTimes(1);

    // With process.exit mocked away the first handler carries on once the
    // cleanup finishes, and everything the run installed comes off.
    release();
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledTimes(2), {
      timeout: 5_000,
    });
    await settled;
  } finally {
    release();
    exitSpy.mockRestore();
  }
  expect(runEvents.ordered.filter((line) => line === notice)).toHaveLength(1);
  expect(process.listenerCount("SIGINT")).toBe(signalListenersBefore.SIGINT);
  expect(process.listenerCount("SIGTERM")).toBe(signalListenersBefore.SIGTERM);
});
