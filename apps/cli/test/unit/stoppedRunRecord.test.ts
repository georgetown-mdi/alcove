// A run stopped by a signal waits for its exchange record
// (docs/spec/EXCHANGE_RECORD.md, A run that is stopped), over real two-party
// exchanges through a shared folder. Both parties are in this process, so a
// signal stops both; party B writes no record and so never waits. In a file of
// its own because it mocks process.exit and raises signals on the process.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import logLibrary from "loglevel";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type * as Exchange from "@alcove/exchange/exchange";
import type * as FailureRecords from "@alcove/exchange/failureRecords";

import type * as RecordFile from "../../src/recordFile";
import type * as TransportTeardown from "../../src/transportTeardown";
import type * as DataIo from "../../src/util/dataIo";

const seams = vi.hoisted(() => ({
  /** Called as party A's exchange begins, before it sends anything. */
  atStart: undefined as (() => void) | undefined,
  /** Called just before party A sends its payload. */
  beforeSend: undefined as (() => void) | undefined,
  /** Called once party A has sent its payload, ahead of its partner's. */
  atSend: undefined as (() => void) | undefined,
  /** Called as party A writes its result. */
  atResult: undefined as (() => void) | undefined,
  /** What the record of a failed run, or the result, waits for. */
  hold: undefined as Promise<void> | undefined,
  recordWriteFails: false,
  recordUnbuilt: false,
  noticeDelayMs: 50,
}));

vi.mock("@alcove/exchange/exchange", async (importActual) => {
  const actual = await importActual<typeof Exchange>();
  const runExchange: typeof actual.runExchange = async (
    conn,
    role,
    prepared,
    options,
  ) => {
    if (prepared.linkageTerms.identity !== "A")
      return actual.runExchange(conn, role, prepared, options);
    seams.atStart?.();
    let sending = false;
    const watched = new Proxy(conn, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (property === "receive" && sending) seams.atSend?.();
        return typeof value === "function"
          ? (value.bind(target) as unknown)
          : value;
      },
    });
    try {
      return await actual.runExchange(watched, role, prepared, {
        ...options,
        beforePayloadSend: () => {
          options.beforePayloadSend?.();
          sending = true;
          seams.beforeSend?.();
        },
      });
    } catch (error: unknown) {
      await seams.hold;
      throw error;
    }
  };
  return { ...actual, runExchange };
});

vi.mock("@alcove/exchange/failureRecords", async (importActual) => {
  const actual = await importActual<typeof FailureRecords>();
  return {
    ...actual,
    exchangeRecordFromFailure: (error: unknown) =>
      seams.recordUnbuilt ? undefined : actual.exchangeRecordFromFailure(error),
    exchangeRecordOwedButUnbuilt: (error: unknown) =>
      seams.recordUnbuilt || actual.exchangeRecordOwedButUnbuilt(error),
  };
});

vi.mock("../../src/recordFile", async (importActual) => {
  const actual = await importActual<typeof RecordFile>();
  const writeExchangeRecord: typeof actual.writeExchangeRecord = (...args) =>
    seams.recordWriteFails
      ? {
          kind: "failed",
          message: messageWithOperatorText`the exchange record could not be written`,
        }
      : actual.writeExchangeRecord(...args);
  return { ...actual, writeExchangeRecord };
});

vi.mock("../../src/transportTeardown", async (importActual) => ({
  ...(await importActual<typeof TransportTeardown>()),
  get TEARDOWN_WAIT_NOTICE_DELAY_MS() {
    return seams.noticeDelayMs;
  },
}));

vi.mock("../../src/util/dataIo", async (importActual) => {
  const actual = await importActual<typeof DataIo>();
  const writeOutput: typeof actual.writeOutput = async (output, ...rest) => {
    if (output?.startsWith(outA) && seams.atResult !== undefined) {
      seams.atResult();
      await seams.hold;
    }
    return actual.writeOutput(output, ...rest);
  };
  return { ...actual, writeOutput };
});

import {
  STOPPED_RUN_RECORD_LIMIT_MS,
  STOP_ON_STDIN_END_VARIABLE,
} from "@alcove/cli-contract";
import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { createOwnerOnlyWriteStream } from "@alcove/party-files/fileUtils";
import { messageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

import { LocalFSClient } from "../../src/connection/localFSClient";
import { runProtocol } from "../../src/protocol";
import type { RunProtocolOptions } from "../../src/protocol";
import { RECORD_WAIT_NOTICE } from "../../src/unfinishedRun";
import { configureLogging } from "../../src/util/logging";
import { armStdinStopRequest } from "../../src/util/stdinStopRequest";
import { captureFd3 } from "../eventStreamTestSupport";
import { recordProcessExit } from "../exitCapture";

const BUDGET_MS = 15_000;
const TEST_MS = 40_000;
const FIELDS = ["ssn", "last_name", "first_name", "date_of_birth"];
const ROWS = [
  {
    ssn: "223456789",
    last_name: "SMITH",
    first_name: "JOHN",
    date_of_birth: "19900115",
  },
];

let tmpDir: string;
let dropDir: string;
let outA: string;
let logFile: string;
/** Each exit asked for, with the records on disk at that moment. */
let exits: { code: unknown; records: number }[];
let release: () => void;
let exitSpy: ReturnType<typeof recordProcessExit>;
let listenersBefore: number[];

const listeners = (): number[] => [
  process.listenerCount("SIGINT"),
  process.listenerCount("SIGTERM"),
];
const recordsWritten = (): number =>
  fs.existsSync(outA)
    ? fs.readdirSync(outA).filter((n) => /^alcove-record-.*Z\.json$/.test(n))
        .length
    : 0;
const logged = (): string => fs.readFileSync(logFile, "utf8");
const notices = (): number => logged().split(RECORD_WAIT_NOTICE).length - 1;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-stopped-run-"));
  dropDir = path.join(tmpDir, "drop");
  outA = path.join(tmpDir, "out-a");
  logFile = path.join(tmpDir, "exchange.log");
  fs.mkdirSync(dropDir);
  seams.atStart = seams.beforeSend = undefined;
  seams.atSend = seams.atResult = undefined;
  seams.recordWriteFails = seams.recordUnbuilt = false;
  seams.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  listenersBefore = listeners();
  exits = [];
  exitSpy = recordProcessExit();
  exitSpy.mockImplementation(((code: unknown) => {
    exits.push({ code, records: recordsWritten() });
  }) as never);
});

afterEach(() => {
  release();
  exitSpy.mockRestore();
  process.exitCode = undefined;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/**
 * Run both parties; `settled` once both runs have and each one's signal
 * handlers are gone: a stopped run's exit can come after the run has settled.
 * Party B waits in the folder first, which makes A the one that sends its
 * payload first.
 */
async function runBoth(
  writeRecord = true,
  optionsOfA: Partial<RunProtocolOptions> = {},
): Promise<{ settled: Promise<unknown> }> {
  const { close } = configureLogging({
    logLevel: logLibrary.levels.INFO,
    logFile,
    name: "test-a",
  });
  const run = (identity: "A" | "B") =>
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: {
          pollIntervalMs: 1,
          peerTimeoutMs: BUDGET_MS,
          // A stopped run can wait this out for a message it sent.
          inactivityTimeoutMs: 2_000,
        },
      },
      auth: null,
      saveIntent: false,
      prepared: prepareForExchange(
        {},
        identity,
        ROWS.map((row) => ({ ...row, note: `held by ${identity}` })),
        [...FIELDS, "note"],
        [],
        "direct",
      ),
      output: identity === "A" ? outA : path.join(tmpDir, "out-b"),
      writeRecord: identity === "A" && writeRecord,
      verbosity: -1,
      loggerName: `test-${identity.toLowerCase()}`,
      ...(identity === "A" && optionsOfA),
    });
  const waiting = run("B");
  await vi.waitFor(
    () =>
      expect(fs.readdirSync(dropDir)).toContainEqual(
        expect.stringMatching(/-hello-\d+\.json$/),
      ),
    { timeout: BUDGET_MS },
  );
  const handlersGone = (): Promise<void> =>
    vi.waitFor(() => expect(listeners()).toEqual(listenersBefore), {
      timeout: BUDGET_MS,
    });
  return {
    settled: Promise.allSettled([waiting, run("A")])
      .finally(handlersGone)
      .finally(close),
  };
}

const exitCount = (count: number): Promise<void> =>
  vi.waitFor(() => expect(exits).toHaveLength(count), { timeout: BUDGET_MS });

test.each([
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const)(
  "a run stopped by %s as it sends exits once its record is written, and says once that it waits",
  async (signal, code) => {
    seams.atSend = () => void process.emit(signal);
    const { settled } = await runBoth();
    await vi.waitFor(() => expect(notices()).toBe(1), { timeout: BUDGET_MS });
    await exitCount(1);
    expect(exits).toEqual([{ code, records: 0 }]);

    release();
    await exitCount(2);
    await settled;
    expect(exits[1]).toEqual({ code, records: 1 });
    expect(notices()).toBe(1);
    expect(logged()).toContain("exchange record written for the run");
    expect(listeners()).toEqual(listenersBefore);
  },
  TEST_MS,
);

test(
  "a run stopped as it sends says that it finishes its record once, before it closes",
  async () => {
    const eventWrites = (): number =>
      vi
        .mocked(fs.writeSync)
        .mock.calls.filter(([fd, bytes]) =>
          fd === 3 ? bytes.toString().includes("finishingRecord") : false,
        ).length;
    // Whether the event was out as each connection began to close. Party B,
    // which started first, is stopped and so closes first.
    const outAtClose = new Map<unknown, boolean>();
    const realClose = FileSyncConnection.prototype.close;
    const close = vi
      .spyOn(FileSyncConnection.prototype, "close")
      .mockImplementation(function (this: FileSyncConnection) {
        if (!outAtClose.has(this)) outAtClose.set(this, eventWrites() === 1);
        return realClose.call(this);
      });
    seams.atSend = () => {
      seams.atSend = undefined;
      process.emit("SIGINT");
    };
    release();
    const { lines } = await captureFd3(async () => {
      const { settled } = await runBoth(true, {
        fileSyncRuntime: { eventStream: true },
      });
      await settled;
      await exitCount(2);
    }).finally(() => close.mockRestore());
    expect([...outAtClose.values()]).toEqual([false, true]);
    expect(lines.filter(({ type }) => type === "finishingRecord")).toEqual([
      { v: 1, type: "finishingRecord" },
    ]);
  },
  TEST_MS,
);

test.each([
  ["on", true, STOPPED_RUN_RECORD_LIMIT_MS],
  ["off", false, 9_000],
] as const)(
  "with the event stream %s, a run stopped over standard input as it sends gets its second signal in time",
  async (_state, eventStream, delayMs) => {
    const stdin = new PassThrough();
    armStdinStopRequest({ [STOP_ON_STDIN_END_VARIABLE]: "1" }, () => stdin);
    const terminated = vi.fn();
    // How many second signals were out 1 ms before the delay, and at it.
    const sent: number[] = [];
    seams.atSend = () => {
      seams.atSend = undefined;
      process.on("SIGTERM", terminated);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      stdin.emit("error", new Error("closed"));
      vi.advanceTimersByTime(delayMs - 1);
      sent.push(terminated.mock.calls.length);
      vi.advanceTimersByTime(1);
      sent.push(terminated.mock.calls.length);
      vi.useRealTimers();
      process.off("SIGTERM", terminated);
    };
    release();
    await captureFd3(async () => {
      const { settled } = await runBoth(true, {
        fileSyncRuntime: { eventStream },
      });
      await settled;
      expect(sent).toEqual([0, 1]);
      // Each party exits once for the second signal and once for the first.
      await exitCount(4);
    }).finally(() => vi.useRealTimers());
    expect(listeners()).toEqual(listenersBefore);
  },
  TEST_MS,
);

test.each([
  ["has not begun to send", "atStart", true],
  ["writes no record", "atSend", false],
] as const)(
  "a stopped run that %s does not say that it finishes one",
  async (_which, moment, writeRecord) => {
    seams[moment] = () => {
      seams[moment] = undefined;
      process.emit("SIGINT");
    };
    const { lines } = await captureFd3(async () => {
      const { settled } = await runBoth(writeRecord, {
        fileSyncRuntime: { eventStream: true },
      });
      await exitCount(2);
      release();
      await settled;
    });
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.map(({ type }) => type)).not.toContain("finishingRecord");
  },
  TEST_MS,
);

test(
  "a second signal ends the wait for the record at once, with that signal's code",
  async () => {
    seams.atSend = () => void process.emit("SIGINT");
    const { settled } = await runBoth();
    await vi.waitFor(() => expect(notices()).toBe(1), { timeout: BUDGET_MS });
    await exitCount(1);
    process.emit("SIGTERM");
    expect(exits[1]).toEqual({ code: 143, records: 0 });

    release();
    await settled;
    await exitCount(3);
    expect(listeners()).toEqual(listenersBefore);
  },
  TEST_MS,
);

test.each(["recordWriteFails", "recordUnbuilt"] as const)(
  "a record that cannot be had ends the wait (%s)",
  async (fault) => {
    seams[fault] = true;
    seams.atSend = () => void process.emit("SIGINT");
    const { settled } = await runBoth();
    await vi.waitFor(() => expect(notices()).toBe(1), { timeout: BUDGET_MS });
    await exitCount(1);
    release();
    await exitCount(2);
    await settled;
    expect(exits[1]).toEqual({ code: 130, records: 0 });
    expect(listeners()).toEqual(listenersBefore);
  },
  TEST_MS,
);

test(
  "a run stopped as it writes its result has its record, and ends at the limit without the result",
  async () => {
    let recordsAtResult = 0;
    seams.atResult = () => {
      recordsAtResult = recordsWritten();
      process.emit("SIGINT");
    };
    const { lines } = await captureFd3(async () => {
      const { settled } = await runBoth(true, {
        fileSyncRuntime: { eventStream: true },
      });
      // Party B, which the signal stops too, exits before party A's limit.
      await vi.waitFor(
        () =>
          expect(logged()).toContain(
            "The exchange completed, but its result was not saved.",
          ),
        { timeout: BUDGET_MS },
      );
      expect(recordsAtResult).toBe(1);
      expect(notices()).toBe(0);
      expect(exits.at(-1)).toEqual({ code: 130, records: 1 });
      release();
      await settled;
    });
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.map(({ type }) => type)).not.toContain("finishingRecord");
    expect(listeners()).toEqual(listenersBefore);
  },
  TEST_MS,
);

test(
  "a run stopped as its last step waits on a server gives that step up at the limit, then states its outcome, its result event last",
  async () => {
    const stated: string[] = [];
    const ends: { code: unknown; stated: number }[] = [];
    exitSpy.mockImplementation(((code: unknown) => {
      ends.push({ code, stated: stated.length });
    }) as never);
    // The step given up may be inside a system call, so the process is
    // replaced; with both stood in for, the exit still gets its code.
    const replace = vi
      .spyOn(process as unknown as { execve: () => void }, "execve")
      .mockImplementation(() => {});
    const kill = vi.spyOn(process, "kill").mockReturnValue(true);
    const { lines } = await captureFd3(async () => {
      const { settled } = await runBoth(true, {
        writeOutcomeLine: (line) => stated.push(line),
        fileSyncRuntime: {
          eventStream: true,
          onRemoteFollowUp: (givenUp) => {
            process.emit("SIGINT");
            return new Promise((resolve) => {
              givenUp.addEventListener("abort", () => resolve());
            });
          },
        },
      });
      await vi.waitFor(
        () => expect(ends).toContainEqual({ code: 130, stated: 1 }),
        { timeout: BUDGET_MS },
      );
      await settled;
    }).finally(() => {
      replace.mockRestore();
      kill.mockRestore();
    });
    expect(stated[0]).toContain("exchange complete: 1 record matched");
    expect(lines.at(-1)).toMatchObject({ type: "result" });
    expect(listeners()).toEqual(listenersBefore);
  },
  TEST_MS,
);

test(
  "a stop with a result file open removes its temp file, then replaces the process, or kills it on Windows",
  async () => {
    fs.mkdirSync(outA);
    const open = createOwnerOnlyWriteStream(path.join(outA, "rows.csv"));
    open.on("error", () => {});
    await new Promise((resolve) => open.write("a,b\n", resolve));
    expect(fs.readdirSync(outA)).toHaveLength(1);
    const ends: { by: string; left: string[] }[] = [];
    const end = (by: string) => () => {
      const left = fs.readdirSync(outA).filter((n) => n.includes("rows"));
      ends.push({ by, left });
    };
    exitSpy.mockImplementation(end("exit") as never);
    const replace = vi
      .spyOn(process as unknown as { execve: () => void }, "execve")
      .mockImplementation(end("replaced"));
    const kill = vi
      .spyOn(process, "kill")
      .mockImplementation(end("killed") as never);
    seams.atStart = () => void process.emit("SIGINT");
    try {
      const { settled } = await runBoth(false);
      await vi.waitFor(() => expect(ends.length).toBeGreaterThan(0), {
        timeout: BUDGET_MS,
      });
      const by = process.platform === "win32" ? "killed" : "replaced";
      expect(ends[0]).toEqual({ by, left: [] });
      release();
      await settled;
    } finally {
      replace.mockRestore();
      kill.mockRestore();
      open.destroy();
    }
  },
  TEST_MS,
);

test.each([
  ["has not begun to send", "atStart", true],
  ["writes no record", "atSend", false],
] as const)(
  "a stopped run that %s does not wait",
  async (_which, moment, writeRecord) => {
    seams[moment] = () => void process.emit("SIGINT");
    const { settled } = await runBoth(writeRecord);
    // Nothing releases the hold on the failed exchange until both have exited.
    await exitCount(2);
    expect(exits).toEqual([
      { code: 130, records: 0 },
      { code: 130, records: 0 },
    ]);
    expect(notices()).toBe(0);
    release();
    await settled;
  },
  TEST_MS,
);

test(
  "a payload whose rename takes effect and then fails leaves a record, the partner having the rows",
  async () => {
    release();
    const realRename = LocalFSClient.prototype.rename;
    const renames = vi.spyOn(LocalFSClient.prototype, "rename");
    seams.beforeSend = () =>
      void renames.mockImplementationOnce(async (from, to) => {
        await realRename(from, to);
        throw Object.assign(new Error("EIO: i/o error, rename"), {
          code: "EIO",
          syscall: "rename",
        });
      });
    try {
      const { settled } = await runBoth();
      const [partner, own] = (await settled) as PromiseSettledResult<unknown>[];
      expect(own.status).toBe("rejected");
      expect(partner.status).toBe("fulfilled");
      const outB = path.join(tmpDir, "out-b");
      const results = fs
        .readdirSync(outB)
        .map((name) => fs.readFileSync(path.join(outB, name), "utf8"));
      expect(results.join()).toContain("held by A");
      expect(recordsWritten()).toBe(1);
      expect(logged()).not.toContain("no exchange record is needed");
    } finally {
      renames.mockRestore();
    }
  },
  TEST_MS,
);
