// The note a run saves just before its payload, over real two-party exchanges
// through a shared folder. A run that is killed is driven as a process in
// test/integration/backendAgnostic/killedRunNote.test.ts.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type * as FailureRecords from "@alcove/exchange/failureRecords";
import type * as PayloadExchange from "@alcove/exchange/payloadExchange";
import type * as FileUtils from "@alcove/party-files/fileUtils";
import type * as Logger from "@alcove/untrusted-text/logger";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";

import type * as RecordFile from "../../src/recordFile";

const mockState = vi.hoisted(() => ({
  warnings: [] as string[],
  recordWriteFails: false,
  recordUnbuilt: false,
  writeThrowsInPlace: false,
  writeRefused: false,
  beforeFirstPart: undefined as ((role: string) => void) | undefined,
  beforeReceive: undefined as ((role: string) => void) | undefined,
}));

vi.mock("@alcove/party-files/fileUtils", async (importActual) => {
  const actual = await importActual<typeof FileUtils>();
  const writeFileOwnerOnly: typeof actual.writeFileOwnerOnly = (...args) => {
    if (mockState.writeRefused) throw new Error("the write was refused");
    actual.writeFileOwnerOnly(...args);
    if (mockState.writeThrowsInPlace) throw new Error("the write failed");
  };
  return { ...actual, writeFileOwnerOnly };
});

vi.mock("@alcove/untrusted-text/logger", async (importActual) => {
  const actual = await importActual<typeof Logger>();
  return {
    ...actual,
    getLogger: (name: string) => ({
      info: () => {},
      warn: (...args: unknown[]) => {
        if (name === "test-a") mockState.warnings.push(args.join(" "));
      },
      error: () => {},
      debug: () => {},
      trace: () => {},
    }),
  };
});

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
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  messageWithOperatorText,
  type MessageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";

import type { EventStreamEmitter } from "../../src/eventStream";
import { loadKeyFile, saveKeyFile } from "../../src/keyFile";
import { fileKeyStore, type KeyStore } from "../../src/keyStore";
import { runProtocol } from "../../src/protocol";
import {
  ownUnfinishedRunNote,
  readUnfinishedRunNote,
  unfinishedRunNoteBesideKeyFile,
  unfinishedRunNotePath,
  unfinishedRunNoteText,
  unfinishedRunNotice,
} from "../../src/unfinishedRunNote";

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
let keyNoteA: string;

function quickNotePath(
  folder: string,
  identity: string,
  output: string,
): string {
  return unfinishedRunNotePath({
    keyStore: undefined,
    output,
    connection: { channel: "filedrop", path: folder },
    identity,
  });
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-unfinished-run-"));
  dropDir = path.join(tmpDir, "drop");
  outA = path.join(tmpDir, "out-a");
  fs.mkdirSync(outA);
  keyFileA = path.join(tmpDir, "a.key");
  keyFileB = path.join(tmpDir, "b.key");
  quickNoteA = quickNotePath(dropDir, "A", outA);
  keyNoteA = unfinishedRunNoteBesideKeyFile(keyFileA);
  mockState.warnings.length = 0;
  mockState.recordWriteFails = false;
  mockState.recordUnbuilt = false;
  mockState.writeThrowsInPlace = false;
  mockState.writeRefused = false;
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
}): Promise<{
  status: "fulfilled" | "rejected";
  events: Array<[string, string]>;
}> {
  const {
    role = "initiator",
    keyFiles = false,
    writeRecord = true,
    inactivityTimeoutMs = BUDGET_MS,
  } = options;
  fs.rmSync(dropDir, { recursive: true, force: true });
  fs.mkdirSync(dropDir);
  const events: Array<[string, string]> = [];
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
      ...(party === "a" && {
        fileSyncRuntime: {
          eventStream: new Proxy({} as EventStreamEmitter, {
            get: (_target, name) =>
              name === "warning"
                ? (source: string, message: string) =>
                    events.push([source, message])
                : () => {},
          }),
        },
      }),
    });
  };
  // The party already waiting in the folder is the responder.
  const [first, second] =
    role === "responder" ? (["a", "b"] as const) : (["b", "a"] as const);
  const waiting = run(first);
  // Settled below, past the wait for its hello.
  waiting.catch(() => {});
  await waitForHello();
  const settled = await Promise.allSettled([waiting, run(second)]);
  const { status } = settled[first === "a" ? 0 : 1];
  return { status, events };
}

function saveKeys(): void {
  saveKeyFile(keyFileA, { sharedSecret: SECRET });
  saveKeyFile(keyFileB, { sharedSecret: SECRET });
}

const recordsWritten = (): number =>
  fs.readdirSync(outA).filter((n) => /^alcove-record-.*Z\.json$/.test(n))
    .length;

const unfinishedRuns = (
  events: Array<[string, string | MessageWithOperatorText]>,
): string[] =>
  events
    .filter(([source]) => source === "unfinishedRun")
    .map(([, message]) =>
      typeof message === "string" ? message : message.text,
    );

describe("the note a run saves", () => {
  test.each([
    ["initiator", true],
    ["responder", true],
    ["initiator", false],
    ["responder", false],
  ] as const)(
    "is there before the first part and gone once the record is written (%s, key files: %s)",
    async (role, keyFiles) => {
      if (keyFiles) saveKeys();
      const notePath = keyFiles ? keyNoteA : quickNoteA;
      let atFirstPart: string | undefined;
      mockState.beforeFirstPart = (sender) => {
        if (sender === role && fs.existsSync(notePath))
          atFirstPart = fs.readFileSync(notePath, "utf8");
      };
      const before = Date.now();

      const { status, events } = await runA({ role, keyFiles });

      expect(status).toBe("fulfilled");
      const startedAt = /^About to send at: (.*)$/m.exec(
        atFirstPart ?? "",
      )?.[1];
      expect(Date.parse(startedAt!)).toBeGreaterThanOrEqual(before);
      expect(atFirstPart).toBe(unfinishedRunNoteText(startedAt!, "B"));
      expect(fs.existsSync(notePath)).toBe(false);
      expect(recordsWritten()).toBe(1);
      expect(unfinishedRuns(events)).toEqual([]);
    },
    TEST_MS,
  );

  test(
    "is removed by a run that fails after its payload, once its record is written",
    async () => {
      let noteSaved = false;
      mockState.beforeReceive = (receiver) => {
        if (receiver !== "initiator") return;
        noteSaved = fs.existsSync(quickNoteA);
        throw new PeerAbortError();
      };
      expect((await runA({ inactivityTimeoutMs: 4_000 })).status).toBe(
        "rejected",
      );
      expect(noteSaved).toBe(true);
      expect(recordsWritten()).toBe(1);
      expect(fs.existsSync(quickNoteA)).toBe(false);
    },
    TEST_MS,
  );

  test(
    "is removed where the first part was not sent, so no record is owed",
    async () => {
      let noteSaved = false;
      mockState.beforeFirstPart = (sender) => {
        if (sender !== "initiator") return;
        noteSaved = fs.existsSync(quickNoteA);
        throw new ConnectionError("nothing was sent", "transport");
      };
      expect((await runA({})).status).toBe("rejected");
      expect(noteSaved).toBe(true);
      expect(recordsWritten()).toBe(0);
      expect(fs.existsSync(quickNoteA)).toBe(false);
    },
    TEST_MS,
  );

  test.each(["recordWriteFails", "recordUnbuilt"] as const)(
    "is kept by a run that fails after its payload with no record (%s)",
    async (fault) => {
      mockState[fault] = true;
      mockState.beforeReceive = (receiver) => {
        if (receiver === "initiator") throw new PeerAbortError();
      };
      expect((await runA({ inactivityTimeoutMs: 4_000 })).status).toBe(
        "rejected",
      );
      expect(readUnfinishedRunNote(quickNoteA)?.startedAt).toBeDefined();
    },
    TEST_MS,
  );

  test(
    "is kept by a completed run whose record could not be written",
    async () => {
      mockState.recordWriteFails = true;
      expect((await runA({})).status).toBe("fulfilled");
      process.exitCode = undefined;
      expect(readUnfinishedRunNote(quickNoteA)?.startedAt).toBeDefined();
    },
    TEST_MS,
  );

  test(
    "is not saved by a run that writes no record, which leaves an earlier one",
    async () => {
      const earlier = unfinishedRunNoteText(EARLIER, "B");
      fs.writeFileSync(quickNoteA, earlier);
      let atFirstPart: string | undefined;
      mockState.beforeFirstPart = () => {
        atFirstPart = fs.readFileSync(quickNoteA, "utf8");
      };
      const { status, events } = await runA({ writeRecord: false });
      expect(status).toBe("fulfilled");
      expect(atFirstPart).toBe(earlier);
      expect(fs.readFileSync(quickNoteA, "utf8")).toBe(earlier);
      expect(unfinishedRuns(events)).toEqual([]);
    },
    TEST_MS,
  );

  test(
    "that cannot be saved is warned of, and the run goes on",
    async () => {
      fs.mkdirSync(quickNoteA);
      const { status } = await runA({});
      expect(status).toBe("fulfilled");
      expect(recordsWritten()).toBe(1);
      expect(mockState.warnings).toEqual([
        expect.stringContaining(
          "the note that this run is about to send data could not be saved",
        ),
      ]);
      expect(fs.statSync(quickNoteA).isDirectory()).toBe(true);
    },
    TEST_MS,
  );
});

describe("a note an earlier run left", () => {
  test.each([true, false])(
    "is reported once by the next run, on both sinks (key files: %s)",
    async (keyFiles) => {
      if (keyFiles) saveKeys();
      const notePath = keyFiles ? keyNoteA : quickNoteA;
      fs.writeFileSync(notePath, unfinishedRunNoteText(EARLIER, "B"));
      const notice = unfinishedRunNotice(
        { path: notePath, startedAt: EARLIER },
        "run",
      );
      expect(notice).toContain(EARLIER);

      const next = await runA({ keyFiles });
      expect(next.status).toBe("fulfilled");
      expect(unfinishedRuns(next.events)).toEqual([notice]);
      expect(mockState.warnings).toEqual([notice]);
      expect(fs.existsSync(notePath)).toBe(false);

      const after = await runA({ keyFiles });
      expect(after.status).toBe("fulfilled");
      expect(unfinishedRuns(after.events)).toEqual([]);
    },
    TEST_MS * 2,
  );

  test(
    "by another exchange in the same folder is neither reported nor removed",
    async () => {
      const others = [
        quickNotePath(path.join(tmpDir, "other-drop"), "A", outA),
        quickNotePath(dropDir, "B", outA),
      ];
      const text = unfinishedRunNoteText(EARLIER, "Another");
      for (const other of others) fs.writeFileSync(other, text);

      const { status, events } = await runA({});

      expect(status).toBe("fulfilled");
      expect(unfinishedRuns(events)).toEqual([]);
      expect(others.map((other) => fs.readFileSync(other, "utf8"))).toEqual([
        text,
        text,
      ]);
    },
    TEST_MS,
  );

  test("is reported without a time where it no longer states one", () => {
    fs.writeFileSync(quickNoteA, "edited");
    const note = readUnfinishedRunNote(quickNoteA);
    expect(note).toEqual({ path: quickNoteA });
    expect(unfinishedRunNotice(note!, "run")).toContain(
      "may have sent your data to your partner, and no",
    );
  });

  test("is not reported where a folder is at its path", () => {
    fs.mkdirSync(quickNoteA);
    expect(readUnfinishedRunNote(quickNoteA)).toBeUndefined();
  });

  test.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "is not reported for a folder without permission that holds none",
    () => {
      fs.chmodSync(outA, 0o000);
      try {
        expect(readUnfinishedRunNote(quickNoteA)).toBeUndefined();
      } finally {
        fs.chmodSync(outA, 0o700);
      }
    },
  );

  test.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "is reported where its file cannot be read",
    () => {
      fs.writeFileSync(quickNoteA, unfinishedRunNoteText(EARLIER, "B"));
      fs.chmodSync(quickNoteA, 0o000);
      expect(readUnfinishedRunNote(quickNoteA)).toEqual({ path: quickNoteA });
    },
  );
});

test("the first of two runs of one exchange to end leaves the second's note", () => {
  const log = getLogger("test-a");
  const first = ownUnfinishedRunNote(quickNoteA, log);
  const second = ownUnfinishedRunNote(quickNoteA, log);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date(EARLIER));
    first.save("B");
    vi.setSystemTime(new Date("2026-01-02T03:05:00.000Z"));
    second.save("B");
  } finally {
    vi.useRealTimers();
  }
  const secondText = fs.readFileSync(quickNoteA, "utf8");

  first.remove();
  expect(fs.readFileSync(quickNoteA, "utf8")).toBe(secondText);

  second.remove();
  expect(fs.existsSync(quickNoteA)).toBe(false);
  expect(mockState.warnings).toEqual([]);
});

test("a note whose write fails with the file in place is still removed", () => {
  mockState.writeThrowsInPlace = true;
  const note = ownUnfinishedRunNote(quickNoteA, getLogger("test-a"));
  note.save("B");
  expect(fs.existsSync(quickNoteA)).toBe(true);

  note.remove();

  expect(fs.existsSync(quickNoteA)).toBe(false);
  expect(mockState.warnings).toEqual([
    expect.stringContaining("could not be saved"),
  ]);
});

test("an earlier note that cannot be read is left after a refused write", () => {
  const earlier = unfinishedRunNoteText(EARLIER, "B");
  fs.writeFileSync(quickNoteA, earlier);
  mockState.writeRefused = true;
  const readFileSync = fs.readFileSync;
  const unreadable = vi
    .spyOn(fs, "readFileSync")
    .mockImplementation((file, options) => {
      if (file === quickNoteA) throw new Error("the read failed");
      return readFileSync(file, options);
    });
  try {
    const note = ownUnfinishedRunNote(quickNoteA, getLogger("test-a"));
    note.save("B");
    note.remove();
  } finally {
    unreadable.mockRestore();
  }

  expect(fs.readFileSync(quickNoteA, "utf8")).toBe(earlier);
  expect(mockState.warnings).toEqual([
    expect.stringContaining("could not be saved"),
  ]);
});

describe("the note's name", () => {
  const connection = {
    channel: "sftp",
    server: { host: "sftp.example.org", path: "/exchange" },
  } as const;

  test("follows the key file, and else the exchange", () => {
    const vault = (location: string) =>
      ({ kind: "vault", location }) as KeyStore;
    const run = { output: outA, connection, identity: "A" };
    const names = [
      unfinishedRunNotePath({ ...run, keyStore: fileKeyStore(keyFileA) }),
      unfinishedRunNotePath({ ...run, keyStore: fileKeyStore(keyFileB) }),
      unfinishedRunNotePath({ ...run, keyStore: vault("one") }),
      unfinishedRunNotePath({ ...run, keyStore: vault("two") }),
      unfinishedRunNotePath({ ...run, keyStore: undefined }),
    ];
    expect(new Set(names).size).toBe(names.length);
    expect(names.slice(0, 2)).toEqual([
      `${keyFileA}.unfinished-run.txt`,
      `${keyFileB}.unfinished-run.txt`,
    ]);
    for (const name of names.slice(2)) expect(path.dirname(name)).toBe(outA);
  });

  test("is the same whatever account signs in", () => {
    const named = (username: string) =>
      unfinishedRunNotePath({
        keyStore: undefined,
        output: outA,
        connection: {
          ...connection,
          server: { ...connection.server, username },
        },
        identity: "A",
      });
    expect(named("one")).toBe(named("two"));
  });
});

test("the partner's name takes one line of the note, whatever it holds", () => {
  const text = unfinishedRunNoteText(
    EARLIER,
    "Partner\nAbout to send at: 1999-01-01T00:00:00Z",
  );
  expect(text.split("\n")).toHaveLength(
    unfinishedRunNoteText(EARLIER, "Partner").split("\n").length,
  );
});
