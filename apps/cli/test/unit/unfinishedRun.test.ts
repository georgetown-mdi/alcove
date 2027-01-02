// The line a run logs just before its payload, and what the next run says of
// one with no answer, over real two-party exchanges through a shared folder. A
// run that is killed is driven as a process in
// test/integration/backendAgnostic/killedRunLog.test.ts.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import logLibrary from "loglevel";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type * as FailureRecords from "@alcove/exchange/failureRecords";
import type * as PayloadExchange from "@alcove/exchange/payloadExchange";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";

import type * as RecordFile from "../../src/recordFile";

const mockState = vi.hoisted(() => ({
  recordWriteFails: false,
  recordUnbuilt: false,
  beforeFirstPart: undefined as ((role: string) => void) | undefined,
  beforeReceive: undefined as ((role: string) => void) | undefined,
}));

vi.mock("@alcove/exchange/payloadExchange", async (importActual) => {
  const actual = await importActual<typeof PayloadExchange>();
  const exchangePayloads: typeof actual.exchangePayloads = (
    conn,
    role,
    ...rest
  ) => {
    let sent = false;
    return actual.exchangePayloads(
      new Proxy(conn, {
        get(target, property) {
          if (property === "send")
            return async (...args: Parameters<typeof target.send>) => {
              if (!sent) mockState.beforeFirstPart?.(role);
              sent = true;
              return target.send(...args);
            };
          if (property === "receive")
            return async (timeoutMs?: number) => {
              mockState.beforeReceive?.(role);
              return target.receive(timeoutMs);
            };
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === "function"
            ? (value.bind(target) as unknown)
            : value;
        },
      }),
      role,
      ...rest,
    );
  };
  return { ...actual, exchangePayloads };
});

vi.mock("@alcove/exchange/failureRecords", async (importActual) => {
  const actual = await importActual<typeof FailureRecords>();
  return {
    ...actual,
    exchangeRecordFromFailure: (err: unknown) =>
      mockState.recordUnbuilt
        ? undefined
        : actual.exchangeRecordFromFailure(err),
    exchangeRecordOwedButUnbuilt: (err: unknown) =>
      mockState.recordUnbuilt || actual.exchangeRecordOwedButUnbuilt(err),
  };
});

vi.mock("../../src/recordFile", async (importActual) => {
  const actual = await importActual<typeof RecordFile>();
  const writeExchangeRecord: typeof actual.writeExchangeRecord = (...args) =>
    mockState.recordWriteFails
      ? {
          kind: "failed",
          message: messageWithOperatorText`the exchange record could not be written`,
        }
      : actual.writeExchangeRecord(...args);
  return { ...actual, writeExchangeRecord };
});

import { prepareForExchange } from "@alcove/exchange/exchange";
import { ConnectionError, PeerAbortError } from "@alcove/errors/errors";
import { messageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

import type { EventStreamEmitter } from "../../src/eventStream";
import { loadKeyFile, saveKeyFile } from "../../src/keyFile";
import { fileKeyStore, type KeyStore } from "../../src/keyStore";
import { runProtocol } from "../../src/protocol";
import {
  earlierVersionNotePath,
  exchangeLogId,
  readEarlierVersionNote,
  sendLog,
  unfinishedRunInLog,
  unfinishedRunNotice,
} from "../../src/unfinishedRun";
import { configureLogging, logToDisk } from "../../src/util/logging";
import { captureStdio } from "../loggingTestSupport";

const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const BUDGET_MS = 15_000;
const TEST_MS = 40_000;
const EARLIER = "2026-01-02T03:04:05.000Z";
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
let keyFileA: string;
let keyFileB: string;
let quickNoteA: string;
let logFile: string;

function quickNotePath(
  folder: string,
  identity: string,
  output: string,
): string {
  return earlierVersionNotePath({
    keyStore: undefined,
    output,
    connection: { channel: "filedrop", path: folder },
    identity,
  });
}

function earlierNote(): string {
  return `A run of Alcove may have sent your data.\n\nAbout to send at: ${EARLIER}\nPartner, by the name they gave: B\n`;
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-unfinished-run-"));
  dropDir = path.join(tmpDir, "drop");
  outA = path.join(tmpDir, "out-a");
  fs.mkdirSync(outA);
  keyFileA = path.join(tmpDir, "a.key");
  keyFileB = path.join(tmpDir, "b.key");
  quickNoteA = quickNotePath(dropDir, "A", outA);
  logFile = path.join(tmpDir, "exchange.log");
  mockState.recordWriteFails = false;
  mockState.recordUnbuilt = false;
  mockState.beforeFirstPart = undefined;
  mockState.beforeReceive = undefined;
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function waitForHello(): Promise<void> {
  const deadline = Date.now() + BUDGET_MS;
  while (!fs.readdirSync(dropDir).some((n) => /-hello-\d+\.json$/.test(n))) {
    if (Date.now() > deadline) throw new Error("no hello appeared");
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/**
 * Run `a` with a partner through a fresh shared folder, `a` in `role`, and
 * return how it settled and the warnings on its event stream.
 */
async function runA(options: {
  role?: HandshakeRole;
  keyFiles?: boolean;
  writeRecord?: boolean;
  /** Set where `a` ends without reading the partner's last message, which the
   * partner waits out. */
  inactivityTimeoutMs?: number;
  /** False for a run without `--log-file`. */
  givesLogFile?: boolean;
  /** False for a run without `--event-stream`. */
  givesEventStream?: boolean;
  logLevel?: logLibrary.LogLevelNumbers;
}): Promise<{
  status: "fulfilled" | "rejected";
  /** The `unfinishedRun` warnings. */
  warned: string[];
}> {
  const {
    role = "initiator",
    keyFiles = false,
    writeRecord = true,
    inactivityTimeoutMs = BUDGET_MS,
    givesLogFile = true,
    givesEventStream = true,
    logLevel = logLibrary.levels.ERROR,
  } = options;
  fs.rmSync(dropDir, { recursive: true, force: true });
  fs.mkdirSync(dropDir);
  const warned: string[] = [];
  const run = (party: "a" | "b") => {
    const keyFile = party === "a" ? keyFileA : keyFileB;
    return runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: {
          pollIntervalMs: 1,
          peerTimeoutMs: BUDGET_MS,
          inactivityTimeoutMs,
        },
      },
      auth: keyFiles
        ? {
            sharedSecret: loadKeyFile(keyFile)!.sharedSecret,
            keyStore: fileKeyStore(keyFile),
          }
        : null,
      ...(!keyFiles && { saveIntent: false }),
      prepared: prepareForExchange({}, party.toUpperCase(), ROWS, FIELDS),
      output: party === "a" ? outA : path.join(tmpDir, "out-b"),
      writeRecord: party === "a" && writeRecord,
      verbosity: -1,
      loggerName: `test-${party}`,
      ...(givesLogFile && { logFile }),
      ...(party === "a" &&
        givesEventStream && {
          fileSyncRuntime: {
            eventStream: new Proxy({} as EventStreamEmitter, {
              get: (_target, name) =>
                name === "warning"
                  ? (source: string, message: string) => {
                      if (source === "unfinishedRun") warned.push(message);
                    }
                  : () => {},
            }),
          },
        }),
    });
  };
  // The party already waiting in the folder is the responder.
  const [first, second] =
    role === "responder" ? (["a", "b"] as const) : (["b", "a"] as const);
  const { close } = configureLogging({
    logLevel,
    logFile: givesLogFile ? logFile : path.join(tmpDir, "other.log"),
    name: "test-a",
  });
  try {
    const waiting = run(first);
    // Settled below, past the wait for its hello.
    waiting.catch(() => {});
    await waitForHello();
    const settled = await Promise.allSettled([waiting, run(second)]);
    const { status } = settled[first === "a" ? 0 : 1];
    return { status, warned };
  } finally {
    close();
  }
}

function saveKeys(): void {
  saveKeyFile(keyFileA, { sharedSecret: SECRET });
  saveKeyFile(keyFileB, { sharedSecret: SECRET });
}

const recordsWritten = (): number =>
  fs.readdirSync(outA).filter((n) => /^alcove-record-.*Z\.json$/.test(n))
    .length;

const logged = (): string => fs.readFileSync(logFile, "utf8");

/** How often a run without `--log-file` wrote `notice` as a warning. */
const warnedInLog = (notice: string): number =>
  fs
    .readFileSync(path.join(tmpDir, "other.log"), "utf8")
    .split("\n")
    .filter((line) => line.includes("[WARN]") && line.endsWith(notice)).length;

/** When party A's one run in the log was about to send. */
function sentAt(): string {
  const found = [
    ...logged().matchAll(
      /about to send data to the partner at (\S+) \(exchange [0-9a-f]{12}\)$/gm,
    ),
  ];
  expect(found).toHaveLength(1);
  return found[0][1];
}

describe("the line a run logs before its payload", () => {
  test.each([
    ["initiator", true],
    ["responder", true],
    ["initiator", false],
    ["responder", false],
  ] as const)(
    "is on disk before the first part at --log-level error, and a completed run answers it (%s, key files: %s)",
    async (role, keyFiles) => {
      if (keyFiles) saveKeys();
      let flushed = "";
      const fsyncSync = fs.fsyncSync;
      const flush = vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
        fsyncSync(fd);
        if (fs.fstatSync(fd).ino === fs.statSync(logFile).ino)
          flushed = logged();
      });
      let atFirstPart: string | undefined;
      mockState.beforeFirstPart = (sender) => {
        if (sender === role) atFirstPart = flushed;
      };
      const before = Date.now();
      try {
        const { status, warned } = await runA({ role, keyFiles });
        expect(status).toBe("fulfilled");
        expect(warned).toEqual([]);
      } finally {
        flush.mockRestore();
      }

      const at = sentAt();
      expect(Date.parse(at)).toBeGreaterThanOrEqual(before);
      expect(atFirstPart).toContain(
        `about to send data to the partner at ${at} (exchange `,
      );
      expect(atFirstPart).not.toContain("exchange record written");
      expect(logged()).toContain(
        `exchange record written for the run that was about to send at ${at} (exchange `,
      );
      expect(recordsWritten()).toBe(1);
      expect(fs.readdirSync(outA)).not.toContainEqual(
        expect.stringContaining("unfinished"),
      );

      expect((await runA({ role, keyFiles })).warned).toEqual([]);
    },
    TEST_MS * 2,
  );

  test(
    "is answered by a run that fails after its payload, once its record is written",
    async () => {
      mockState.beforeReceive = (receiver) => {
        if (receiver === "initiator") throw new PeerAbortError();
      };
      expect((await runA({ inactivityTimeoutMs: 4_000 })).status).toBe(
        "rejected",
      );
      expect(sentAt()).toBeDefined();
      expect(recordsWritten()).toBe(1);

      mockState.beforeReceive = undefined;
      expect((await runA({})).warned).toEqual([]);
    },
    TEST_MS * 2,
  );

  test(
    "is answered where the first part was not sent, so no record is owed",
    async () => {
      mockState.beforeFirstPart = (sender) => {
        if (sender === "initiator")
          throw new ConnectionError("nothing was sent", "transport");
      };
      expect((await runA({})).status).toBe("rejected");
      expect(logged()).toContain(
        `no exchange record is needed for the run that was about to send at ${sentAt()} (`,
      );
      expect(recordsWritten()).toBe(0);

      mockState.beforeFirstPart = undefined;
      expect((await runA({})).warned).toEqual([]);
    },
    TEST_MS * 2,
  );

  test.each(["recordWriteFails", "recordUnbuilt"] as const)(
    "has no answer from a run that fails after its payload with no record, and the next run says so (%s)",
    async (fault) => {
      mockState[fault] = true;
      mockState.beforeReceive = (receiver) => {
        if (receiver === "initiator") throw new PeerAbortError();
      };
      expect((await runA({ inactivityTimeoutMs: 4_000 })).status).toBe(
        "rejected",
      );
      const notice = unfinishedRunNotice(sentAt());
      mockState[fault] = false;
      mockState.beforeReceive = undefined;

      expect((await runA({ givesLogFile: false })).warned).toEqual([]);
      expect((await runA({})).warned).toEqual([notice]);
      expect((await runA({})).warned).toEqual([]);
    },
    TEST_MS * 4,
  );

  test(
    "has no answer from a completed run whose record could not be written",
    async () => {
      mockState.recordWriteFails = true;
      expect((await runA({})).status).toBe("fulfilled");
      process.exitCode = undefined;
      const notice = unfinishedRunNotice(sentAt());
      mockState.recordWriteFails = false;
      expect((await runA({})).warned).toEqual([notice]);
      expect(
        logged()
          .split("\n")
          .filter((line) => line.includes("[WARN]") && line.endsWith(notice)),
      ).toHaveLength(1);
    },
    TEST_MS * 2,
  );

  test(
    "names no exchange in a run that writes no record, so none reports it",
    async () => {
      expect((await runA({ writeRecord: false })).status).toBe("fulfilled");
      expect(logged()).toMatch(
        /about to send data to the partner at \S+Z, with no exchange record \(--no-record\)$/m,
      );
      expect(logged()).not.toContain("(exchange ");
      expect((await runA({})).warned).toEqual([]);
    },
    TEST_MS * 2,
  );
});

describe("the lines in a log", () => {
  const ONE = "0123456789ab";
  const OTHER = "ba9876543210";

  /** Append to the log as a run of `exchange` at `level`. */
  function writing(
    write: (line: (exchange: string) => ReturnType<typeof sendLog>) => void,
    level: logLibrary.LogLevelNumbers = logLibrary.levels.ERROR,
  ): void {
    const { log, close } = configureLogging({
      logLevel: level,
      logFile,
      name: "exchange",
    });
    let now = Date.parse(EARLIER);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      write((exchange) => {
        vi.setSystemTime(now++);
        return sendLog(exchange, (text) => logToDisk(log, "exchange", text));
      });
    } finally {
      vi.useRealTimers();
      close();
    }
  }

  test("of two exchanges are told apart", () => {
    writing((run) => {
      run(ONE).aboutToSend();
      const other = run(OTHER);
      other.aboutToSend();
      other.recordWritten();
    });
    expect(unfinishedRunInLog(logFile, ONE)).toBe(EARLIER);
    expect(unfinishedRunInLog(logFile, OTHER)).toBeUndefined();
  });

  test("of two runs of one exchange at once are answered each by its own", () => {
    let second: ReturnType<typeof sendLog>;
    writing((run) => {
      const first = run(ONE);
      first.aboutToSend();
      second = run(ONE);
      second.aboutToSend();
      first.recordWritten();
    });
    expect(unfinishedRunInLog(logFile, ONE)).toBe("2026-01-02T03:04:05.001Z");
    writing(() => second.recordWritten());
  });

  test("are none at --log-level silent, and an answer needs a line to answer", () => {
    writing((run) => run(ONE).aboutToSend(), logLibrary.levels.SILENT);
    writing((run) => {
      run(ONE).recordWritten();
      run(ONE).notSent();
    });
    expect(logged()).toBe("");
  });

  test("are not there where the log is gone or cannot be read", () => {
    expect(unfinishedRunInLog(logFile, ONE)).toBeUndefined();
    expect(unfinishedRunInLog(tmpDir, ONE)).toBeUndefined();
  });
});

describe("a note an earlier version left", () => {
  test.each([true, false])(
    "is reported once by the next run and removed (key files: %s)",
    async (keyFiles) => {
      if (keyFiles) saveKeys();
      const notePath = keyFiles ? `${keyFileA}.unfinished-run.txt` : quickNoteA;
      fs.writeFileSync(notePath, earlierNote());

      const next = await runA({ keyFiles, givesLogFile: false });
      expect(next.status).toBe("fulfilled");
      expect(next.warned).toEqual([unfinishedRunNotice(EARLIER)]);
      expect(fs.existsSync(notePath)).toBe(false);

      expect((await runA({ keyFiles, givesLogFile: false })).warned).toEqual(
        [],
      );
    },
    TEST_MS * 2,
  );

  test.each([
    ["error", false, 1, true],
    ["info", true, 1, true],
    ["silent", false, 0, false],
    ["silent", true, 0, true],
  ] as const)(
    "is removed only where the warning reached somebody (--log-level %s, event stream: %s)",
    async (level, givesEventStream, inLog, removed) => {
      fs.writeFileSync(quickNoteA, earlierNote());
      const notice = unfinishedRunNotice(EARLIER);

      const next = await runA({
        givesLogFile: false,
        givesEventStream,
        logLevel:
          logLibrary.levels[level.toUpperCase() as Uppercase<typeof level>],
      });

      expect(next.status).toBe("fulfilled");
      expect(next.warned).toEqual(givesEventStream ? [notice] : []);
      expect(warnedInLog(notice)).toBe(inLog);
      expect(fs.existsSync(quickNoteA)).toBe(!removed);
    },
    TEST_MS,
  );

  test.skipIf(!fs.existsSync("/dev/full"))(
    "stays where the log cannot be written, for the next run to report",
    async () => {
      fs.writeFileSync(quickNoteA, earlierNote());
      const notice = unfinishedRunNotice(EARLIER);
      const working = logFile;
      logFile = "/dev/full";
      const { stderrWrites, restore } = captureStdio();
      try {
        const full = await runA({ givesEventStream: false });
        expect(full.status).toBe("fulfilled");
      } finally {
        restore();
      }
      expect(stderrWrites.join("")).toContain("write error: ENOSPC");
      expect(fs.existsSync(quickNoteA)).toBe(true);

      logFile = working;
      await runA({ givesEventStream: false });
      expect(logged()).toContain(notice);
      expect(fs.existsSync(quickNoteA)).toBe(false);
    },
    TEST_MS * 2,
  );

  test(
    "that cannot be removed is named once, with the system's code",
    async () => {
      fs.writeFileSync(quickNoteA, earlierNote());
      const rmSync = fs.rmSync.bind(fs);
      const removal = vi.spyOn(fs, "rmSync").mockImplementation((at, how) => {
        if (at !== quickNoteA) return rmSync(at, how);
        throw Object.assign(
          new Error(`EACCES, Permission denied: '${quickNoteA}'`),
          { code: "EACCES", syscall: "rm", path: quickNoteA },
        );
      });
      try {
        expect((await runA({ logLevel: logLibrary.levels.WARN })).status).toBe(
          "fulfilled",
        );
      } finally {
        removal.mockRestore();
      }
      const line = logged()
        .split("\n")
        .filter((l) => l.includes("the note an earlier version"));
      expect(line).toHaveLength(1);
      expect(line[0]).toContain(
        `left at ${quickNoteA} could not be removed (permission denied, EACCES). Delete it, or`,
      );
      expect(line[0].split(quickNoteA)).toHaveLength(2);
    },
    TEST_MS,
  );

  test(
    "by another exchange in the same folder, or found by a run that writes no record, stays",
    async () => {
      const other = quickNotePath(path.join(tmpDir, "other-drop"), "A", outA);
      fs.writeFileSync(other, earlierNote());
      expect((await runA({})).warned).toEqual([]);
      expect(fs.existsSync(other)).toBe(true);

      fs.writeFileSync(quickNoteA, earlierNote());
      expect((await runA({ writeRecord: false })).warned).toEqual([]);
      expect(fs.existsSync(quickNoteA)).toBe(true);
    },
    TEST_MS * 2,
  );

  test("is reported without a time where it states none, and a folder at its path is no note", () => {
    fs.writeFileSync(quickNoteA, "edited");
    const note = readEarlierVersionNote(quickNoteA);
    expect(note).toEqual({});
    expect(unfinishedRunNotice(note?.startedAt)).toContain(
      "may have sent your data to your partner, and no",
    );
    expect(readEarlierVersionNote(outA)).toBeUndefined();
  });

  test.skipIf(process.platform === "win32")(
    "is not read from a FIFO at its path, which does not hold the run",
    () => {
      execFileSync("mkfifo", [quickNoteA]);
      expect(readEarlierVersionNote(quickNoteA)).toBeUndefined();
    },
  );

  test.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "is reported where its file cannot be read",
    () => {
      fs.writeFileSync(quickNoteA, earlierNote());
      fs.chmodSync(quickNoteA, 0o000);
      expect(readEarlierVersionNote(quickNoteA)).toEqual({});
    },
  );

  // The names 0.9.0-beta.3 gave its notes.
  test("is looked for under the name that version gave it", () => {
    const connection = {
      channel: "sftp",
      server: { host: "sftp.example.org", path: "/exchange", username: "u" },
    } as const;
    const vault = { kind: "vault", location: "one" } as KeyStore;
    const run = { output: "out", connection, identity: "A" };
    const PREFIX = path.join("out", "alcove-unfinished-run-");
    expect(
      [undefined, vault, fileKeyStore("a.key")].map((keyStore) =>
        earlierVersionNotePath({ ...run, keyStore }),
      ),
    ).toEqual([
      `${PREFIX}061d34cd32c0.txt`,
      `${PREFIX}7f2a0bc69eb7.txt`,
      "a.key.unfinished-run.txt",
    ]);
  });
});

describe("what names an exchange in the log", () => {
  const connection = {
    channel: "sftp",
    server: { host: "sftp.example.org", path: "/exchange" },
  } as const;

  test("differs by where the key is kept and where the parties meet", () => {
    const vault = (location: string) =>
      ({ kind: "vault", location }) as KeyStore;
    const elsewhere = {
      ...connection,
      server: { ...connection.server, path: "/other" },
    };
    const ids = [
      exchangeLogId(fileKeyStore(keyFileA), connection),
      exchangeLogId(fileKeyStore(keyFileB), connection),
      exchangeLogId(fileKeyStore(keyFileA), elsewhere),
      exchangeLogId(vault("one"), connection),
      exchangeLogId(vault("two"), connection),
      exchangeLogId(undefined, connection),
      exchangeLogId(undefined, elsewhere),
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("is the same whatever account signs in", () => {
    const named = (username: string) =>
      exchangeLogId(undefined, {
        ...connection,
        server: { ...connection.server, username },
      });
    expect(named("one")).toBe(named("two"));
  });
});
