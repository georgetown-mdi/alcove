// Retain mode in a reused directory: the start-up scan ignores what an earlier
// exchange left there and deletes none of it, every later check skips the
// ignored files, a hello nobody answered is ignored only past the window, in
// either directory, and a run whose own hello name an earlier exchange
// answered is refused at start-up.

import logLibrary from "loglevel";
import { describe, expect, test, vi } from "vitest";

import { FileSyncConnection } from "../src/fileSyncConnection.ts";
import {
  answeredHelloStems,
  classifyRetainLeftovers,
} from "../src/internal/fileSyncLeftovers.ts";
import { ackMarkerName, sizedControlName } from "../src/fileSyncNames.ts";
import {
  safeParseFileSyncOptions,
  type FileSyncOptions,
} from "@alcove/connection-settings/connection";
import { serializeEnvelope } from "../src/internal/controlEnvelope.ts";
import {
  MAX_FILE_NAME_BYTES,
  helloEnvelope,
} from "../src/fileSyncRendezvous.ts";
import {
  OtherRunFilesAtEntryError,
  UnfinishedHelloAtEntryError,
  UsageError,
  isPeerWaitTimeout,
} from "@alcove/errors/errors";
import { DEFAULT_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";
import { makeMockClient } from "../src/testing/memoryFileTransport.ts";

const DIR = "/x";
const RETAIN: FileSyncOptions = {
  retainFiles: true,
  locklessRendezvous: true,
  timestampInFilename: true,
};
const HELLO_BODY = serializeEnvelope(
  helloEnvelope({ locklessRendezvous: true, retainFiles: true }, undefined, 10),
);
const hello = (id: string): string =>
  sizedControlName(id, "hello", HELLO_BODY.length);
const stem = (name: string): string => name.slice(0, -".json".length);
const at = (name: string, modifyTime: number, size = 0) => ({
  name,
  modifyTime,
  size,
});

async function openParty(
  files: Map<string, Buffer>,
  options: FileSyncOptions,
  modifyTimes?: Map<string, number>,
  verbose = -1,
  runtime: {
    sweepExchangeFiles?: boolean;
    forceRetainSweep?: boolean;
    meetYoungestPartnerHello?: boolean;
    onPartnerHelloTooOld?: () => void;
    joinerRecoveryMs?: number;
  } = {},
  folders: { path: string } | { inboundPath: string; outboundPath: string } = {
    path: DIR,
  },
): Promise<FileSyncConnection> {
  const checked = safeParseFileSyncOptions({ ...RETAIN, ...options });
  if (!checked.success) throw checked.error;
  const { client } = makeMockClient({ files, modifyTimes });
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 10,
    verbose,
    ...runtime,
  });
  await conn.open({
    channel: "filedrop",
    ...folders,
    options: { ...RETAIN, ...options },
  });
  return conn;
}

const nextData = (conn: FileSyncConnection): Promise<unknown> =>
  new Promise((resolve) => conn.once("data", resolve));

// Rendezvous, then one message each way, then both parties close.
async function exchange(
  a: FileSyncConnection,
  b: FileSyncConnection,
  run: number,
): Promise<void> {
  await Promise.all([a.synchronize(), b.synchronize()]);
  const bGot = nextData(b);
  const aGot = nextData(a);
  a.start();
  b.start();
  await a.send({ from: "a", run });
  expect(await bGot).toEqual({ from: "a", run });
  await b.send({ from: "b", run });
  expect(await aGot).toEqual({ from: "b", run });
  await Promise.all([a.close(), b.close()]);
}

const rejectionOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (err: unknown) => err,
  );

describe("answeredHelloStems", () => {
  test("finds the hello an ack answers when either id holds dashes", () => {
    const answered = answeredHelloStems([
      ackMarkerName("site-b-1", stem(hello("site-a-1"))),
      "notes.txt",
      ackMarkerName("x", "x-20260101T000000-000-12"),
    ]);
    expect(answered.has(stem(hello("site-a-1")))).toBe(true);
    expect(answered.has(stem(hello("a-1")))).toBe(true);
    expect(answered.has("x-20260101T000000-000-12")).toBe(false);
  });

  test("an ack with no writer before the hello answers nothing", () => {
    expect(answeredHelloStems([`-${stem(hello("a"))}-ack.json`]).size).toBe(0);
  });
});

describe("classifyRetainLeftovers", () => {
  const NOW = 10_000_000;
  const classify = (
    inbound: ReturnType<typeof at>[],
    extra: {
      outbound?: ReturnType<typeof at>[];
      windowMs?: number;
      meetYoungestPartnerHello?: boolean;
      isOwnId?: (id: string) => boolean;
    } = {},
  ) =>
    classifyRetainLeftovers({
      inbound,
      outbound: extra.outbound ?? [],
      listed: [...inbound, ...(extra.outbound ?? [])].map((f) => f.name),
      ownHelloName: hello("me"),
      isOwnId: extra.isOwnId ?? ((id) => id === "me"),
      windowMs: "windowMs" in extra ? extra.windowMs : 60_000,
      meetYoungestPartnerHello: extra.meetYoungestPartnerHello ?? false,
      now: NOW,
    });
  const ignoredNames = (result: ReturnType<typeof classify>) =>
    result.ignored.map((entry) => entry.file.name);

  test("ignores messages, acks, abort markers and answered hellos", () => {
    const files = [
      at("p1-20260101T000000-000-12.json", NOW),
      at("p1-42.json", NOW),
      at(ackMarkerName("p1", "q1-20260101T000000-000-12"), NOW),
      at("p1-abort-50.json", NOW),
      at(hello("p1"), NOW),
      at(ackMarkerName("q1", stem(hello("p1"))), NOW),
    ];
    expect(ignoredNames(classify(files))).toEqual(files.map((f) => f.name));
  });

  test("keeps a lock, a joining sentinel and names with no writer", () => {
    const files = [
      at("p1-q1-lock.json", 0),
      at(sizedControlName("p1", "joining", 9), 0),
      at("-abort-50.json", 0),
      at(sizedControlName("", "hello", 9), 0),
      at("-42.json", 0),
      at("-20260101T000000-000-12.json", 0),
      at("-ack.json", 0),
      at("-p1-ack.json", 0),
    ];
    expect(ignoredNames(classify(files))).toEqual([]);
  });

  test("reads a writer id that itself starts with a dash", () => {
    const files = [
      at("-p1-20260101T000000-000-12.json", NOW),
      at(ackMarkerName("-q1", "p1-42"), NOW),
    ];
    expect(ignoredNames(classify(files))).toEqual(files.map((f) => f.name));
  });

  test("ignores an unanswered partner hello only once older than the window", () => {
    const young = at(hello("young"), NOW - 60_000);
    const old = at(hello("old"), NOW - 60_001);
    const result = classify([young, old]);
    expect(ignoredNames(result)).toEqual([old.name]);
    expect(result.unansweredHellos).toEqual([old]);
  });

  test("keeps the only unanswered partner hello of any age where asked to", () => {
    const old = at(hello("old"), 0);
    const answered = [
      at(hello("done"), 0),
      at(ackMarkerName("q1", stem(hello("done"))), 0),
    ];
    const outbound = at(hello("run-1"), 0);
    const result = classify([old, ...answered], {
      meetYoungestPartnerHello: true,
      outbound: [outbound],
    });
    expect(ignoredNames(result)).toEqual(
      [...answered, outbound].map((file) => file.name),
    );
    expect(result.unansweredHellos).toEqual([]);
  });

  test.each([
    ["inside the window", NOW - 2_000, NOW - 1_000],
    ["one past the window", 0, NOW],
    ["both past the window", 0, 1_000],
  ])(
    "keeps only the youngest of several where asked to, %s",
    (_, olderTime, youngerTime) => {
      const older = at(hello("older"), olderTime);
      const younger = at(hello("younger"), youngerTime);
      for (const files of [
        [older, younger],
        [younger, older],
      ]) {
        const result = classify(files, { meetYoungestPartnerHello: true });
        expect(ignoredNames(result)).toEqual([older.name]);
        expect(result.unansweredHellos).toEqual([]);
        expect(result.youngestOfSeveral).toEqual({ file: younger, count: 2 });
      }
    },
  );

  test.each([
    ["inside the window", NOW, 0],
    ["past the window", 0, 2],
  ])(
    "picks none of two hellos listed with one time, %s, and applies the window",
    (_, modifyTime, ignored) => {
      const result = classify(
        [at(hello("one"), modifyTime), at(hello("two"), modifyTime)],
        { meetYoungestPartnerHello: true },
      );
      expect(ignoredNames(result)).toHaveLength(ignored);
      expect(result.unansweredHellos).toHaveLength(ignored);
      expect(result.youngestOfSeveral).toBeUndefined();
    },
  );

  test("never picks an answered hello or one under an id this party writes", () => {
    const older = at(hello("older"), NOW - 3_000);
    const answered = at(hello("answered"), NOW - 1_000);
    const own = at(hello("me"), NOW);
    const result = classify(
      [older, answered, own, at(ackMarkerName("q1", stem(answered.name)), NOW)],
      { meetYoungestPartnerHello: true },
    );
    expect(ignoredNames(result)).not.toContain(older.name);
    expect(ignoredNames(result)).not.toContain(own.name);
    expect(ignoredNames(result)).toContain(answered.name);
    expect(result.youngestOfSeveral).toBeUndefined();
  });

  test("an infinite window keeps every unanswered partner hello", () => {
    const result = classify([at(hello("old"), 0)], { windowMs: undefined });
    expect(ignoredNames(result)).toEqual([]);
  });

  test("keeps an unanswered hello under an id this party writes", () => {
    const own = at(hello("me-20260101"), 0);
    const result = classify([own], { isOwnId: (id) => id.startsWith("me") });
    expect(ignoredNames(result)).toEqual([]);
  });

  test("ignores an own hello in the outbound folder that an inbound ack answers", () => {
    const outHello = at(hello("me-1"), NOW);
    const result = classify(
      [at(ackMarkerName("p1", stem(hello("me-1"))), NOW)],
      { outbound: [outHello, at(hello("me-2"), NOW)] },
    );
    expect(result.ignored.filter((e) => e.outbound)).toEqual([
      { file: outHello, outbound: true },
    ]);
  });

  test("ignores an unanswered outbound hello once older than the window, and counts it as no partner's", () => {
    const young = at(hello("run-2"), NOW - 60_000);
    const old = at(hello("run-1"), NOW - 60_001);
    const result = classify([], { outbound: [young, old] });
    expect(result.ignored).toEqual([{ file: old, outbound: true }]);
    expect(result.unansweredHellos).toEqual([]);
  });

  test("keeps an unanswered outbound hello of any age under an own id or an infinite window", () => {
    expect(
      ignoredNames(classify([], { outbound: [at(hello("me"), 0)] })),
    ).toEqual([]);
    expect(
      ignoredNames(
        classify([], {
          outbound: [at(hello("run-1"), 0)],
          windowMs: undefined,
        }),
      ),
    ).toEqual([]);
  });

  test("names an ack answering this run's own hello name", () => {
    const ack = ackMarkerName("p1", stem(hello("me")));
    expect(classify([at(ack, NOW)]).ownNameAnswered).toBe(ack);
    expect(classify([at(hello("me"), NOW)]).ownNameAnswered).toBeUndefined();
  });
});

describe("a retain exchange in a folder an earlier exchange used", () => {
  test("runs again, reads none of the earlier files and deletes none", async () => {
    const files = new Map<string, Buffer>();
    await exchange(await openParty(files, {}), await openParty(files, {}), 1);
    const afterFirst = new Map(files);
    // Each hello the first exchange wrote has an ack named after it, written
    // by the other party: the rule the second run reads "answered" by.
    const names = [...afterFirst.keys()].map((p) => p.slice(DIR.length + 1));
    const hellos = names.filter((n) => /-hello-\d+\.json$/.test(n));
    expect(hellos).toHaveLength(2);
    for (const name of hellos)
      expect(answeredHelloStems(names).has(stem(name))).toBe(true);

    await exchange(await openParty(files, {}), await openParty(files, {}), 2);
    for (const [path, body] of afterFirst)
      expect(files.get(path)?.equals(body)).toBe(true);
  });

  test("the message loop skips an earlier message under the partner's id", async () => {
    // The partner's earlier hello and its acks are gone, but its messages,
    // under the same id and counters, remain: the poll must skip them. They
    // are dated a day back, as an earlier run's are, since the name holds the
    // second it was sent.
    const files = new Map<string, Buffer>();
    await exchange(
      await openParty(files, {}),
      await openParty(files, { peerId: "partner" }),
      1,
    );
    for (const [path, body] of [...files]) {
      files.delete(path);
      if (path.includes("partner-hello-")) continue;
      files.set(path.replace(/\d{8}T\d{6}/, "20200101T000000"), body);
    }
    files.set(`${DIR}/p1-abort-50.json`, Buffer.alloc(50));
    await exchange(
      await openParty(files, {}),
      await openParty(files, { peerId: "partner" }),
      2,
    );
  });

  test("runs again under a peer_id holding fields", async () => {
    const files = new Map<string, Buffer>();
    const a = { peerId: "a-%Y%m%d%H%M%S-%K" };
    const b = { peerId: "b-%Y%m%d%H%M%S-%K" };
    await exchange(await openParty(files, a), await openParty(files, b), 1);
    await exchange(await openParty(files, a), await openParty(files, b), 2);
  });

  test("logs the count and the youngest file's age, not every file", async () => {
    const files = new Map<string, Buffer>();
    const modifyTimes = new Map<string, number>();
    const now = Date.now();
    for (const [name, ageMs] of [
      ["p1-20260101T000000-000-12.json", 3 * 3_600_000],
      ["p1-20260101T000000-001-12.json", 2 * 3_600_000 + 90_000],
    ] as const) {
      files.set(`${DIR}/${name}`, Buffer.alloc(12));
      modifyTimes.set(`${DIR}/${name}`, now - ageMs);
    }
    const prevLevel = logLibrary.getLevel();
    logLibrary.setLevel("trace");
    const [, logs] = await withCapturedLogs(
      async () => {
        const conn = await openParty(
          files,
          { peerTimeoutMs: 50 },
          modifyTimes,
          1,
        );
        await rejectionOf(conn.synchronize());
        await conn.close();
      },
      (level) => level === "INFO",
    ).finally(() => logLibrary.setLevel(prevLevel));
    const line = logs.find((entry) => entry.message.includes("ignoring"));
    expect(line?.message).toContain(
      "ignoring 2 file(s) an earlier exchange left in /x; the youngest is " +
        "121 minutes old",
    );
    expect(line?.message).not.toContain("000-12");
  });

  test("a bare message or ack, which no writer names, is still refused", async () => {
    for (const bare of ["-20260101T000000-000-12.json", "-ack.json"]) {
      const files = new Map<string, Buffer>([
        [`${DIR}/${bare}`, Buffer.alloc(bare === "-ack.json" ? 0 : 12)],
      ]);
      const conn = await openParty(files, {});
      const err = await rejectionOf(conn.synchronize());
      await conn.close();
      expect(err).toBeInstanceOf(UsageError);
      expect(sanitizeErrorForDisplay(err)).toContain(bare);
      expect(files.has(`${DIR}/${bare}`)).toBe(true);
    }
  });

  test("delete mode keeps refusing an earlier exchange's message", async () => {
    const files = new Map<string, Buffer>([
      [`${DIR}/p1-42.json`, Buffer.alloc(42)],
    ]);
    const { client } = makeMockClient({ files });
    const conn = new FileSyncConnection(client, { verbose: -1 });
    await conn.open({ channel: "filedrop", path: DIR, options: {} });
    expect(await rejectionOf(conn.synchronize())).toBeInstanceOf(UsageError);
  });
});

describe("a partner hello nobody answered", () => {
  async function arrivalWith(
    helloAgeMs: number,
    options: FileSyncOptions,
  ): Promise<{ err: unknown; files: Map<string, Buffer> }> {
    const files = new Map<string, Buffer>([
      [`${DIR}/${hello("p1")}`, HELLO_BODY],
    ]);
    const modifyTimes = new Map([
      [`${DIR}/${hello("p1")}`, Date.now() - helloAgeMs],
    ]);
    const conn = await openParty(files, options, modifyTimes);
    const err = await rejectionOf(conn.synchronize());
    await conn.close();
    return { err, files };
  }

  test("is ignored past this side's peer timeout, and the timeout names it", async () => {
    const { err, files } = await arrivalWith(3 * 3_600_000, {
      peerTimeoutMs: 100,
    });
    expect(isPeerWaitTimeout(err)).toBe(true);
    const cause = failureCauseOf(err);
    expect(cause).toMatchObject({
      kind: "partner-never-arrived",
      channel: "filedrop",
      ignoredHello: { windowMs: 100 },
    });
    const ageMs =
      cause?.kind === "partner-never-arrived"
        ? cause.ignoredHello?.ageMs
        : undefined;
    expect(Number.isSafeInteger(ageMs)).toBe(true);
    expect(ageMs).toBeGreaterThanOrEqual(3 * 3_600_000);
    expect(ageMs).toBeLessThan(3 * 3_600_000 + 60_000);
    const rendered = sanitizeErrorForDisplay(err);
    expect(rendered).toContain(
      " within 0.1 seconds; at start-up, this run ignored a partner hello " +
        "file nobody had answered for 3 hours, past the limit of 0.1 " +
        `seconds. The ignored partner hello file: ${hello("p1")}`,
    );
    expect(files.has(`${DIR}/${hello("p1")}`)).toBe(true);
  });

  test("beside a shared name, the timeout states both and names each file", async () => {
    // The longest name a directory holds, each character shown as four.
    const padding = MAX_FILE_NAME_BYTES - hello("").length;
    const old = hello("\u0001".repeat(padding));
    const shownOld = hello("").replace(/^/, "(\\\\x01){" + padding + "}");
    const files = new Map<string, Buffer>([[`${DIR}/${old}`, HELLO_BODY]]);
    const modifyTimes = new Map([[`${DIR}/${old}`, Date.now() - 3_600_000]]);
    const options = { peerId: "site-%K", peerTimeoutMs: 300 };
    const a = await openParty(files, options, modifyTimes);
    const b = await openParty(files, options, modifyTimes);
    const errors = await Promise.all([
      rejectionOf(a.synchronize()),
      rejectionOf(b.synchronize()),
    ]);
    await Promise.all([a.close(), b.close()]);
    for (const err of errors) {
      expect(failureCauseOf(err)).toMatchObject({
        kind: "partner-never-arrived",
        sharedName: true,
        ignoredHello: { windowMs: 300 },
      });
      const both = new RegExp(
        "appeared in it; at start-up, this run ignored a partner hello " +
          "file nobody had answered for 1 hour, past the limit of 0\\.3 " +
          "seconds\\. This run took the file with this side's name for its " +
          "own leftover and ignored it\\. The ignored file: site-[0-9a-f]+-" +
          "hello-\\d+\\.json\\ncaused by: The ignored partner hello file: " +
          `${shownOld}$`,
      );
      expect(sanitizeErrorForDisplay(err)).toMatch(both);
    }
  });

  test("is met as a live partner while younger than the window", async () => {
    const { err } = await arrivalWith(30_000, {
      peerTimeoutMs: 200,
      ignoreFilesOlderThanMs: 60_000,
    });
    // Taken for a live partner: this run acks it and waits for its answer.
    expect(sanitizeErrorForDisplay(err)).not.toContain("ignored");
    expect(failureCauseOf(err)).not.toHaveProperty("ignoredHello");
  });

  test("an infinite window never ignores it", async () => {
    const { err } = await arrivalWith(30 * 86_400_000, {
      peerTimeoutMs: 200,
      ignoreFilesOlderThanMs: "infinite",
    });
    expect(sanitizeErrorForDisplay(err)).not.toContain("ignored");
    expect(failureCauseOf(err)).not.toHaveProperty("ignoredHello");
  });
});

describe("a run that meets the youngest of several partner hellos", () => {
  const MINUTE = 60_000;
  // Six polls, 40 ms and an eighth of the budget: the first two are shorter,
  // so an unanswered hello found at start ends the run after 250 ms.
  const ACCEPT = { peerTimeoutMs: 2_000, ignoreFilesOlderThanMs: 60 * MINUTE };
  const WINDOW_MS = 250;

  function folderHolding(agesByName: Record<string, number>): {
    files: Map<string, Buffer>;
    modifyTimes: Map<string, number>;
  } {
    const files = new Map<string, Buffer>();
    const modifyTimes = new Map<string, number>();
    const now = Date.now();
    for (const [name, ageMs] of Object.entries(agesByName)) {
      files.set(`${DIR}/${name}`, HELLO_BODY);
      modifyTimes.set(`${DIR}/${name}`, now - ageMs);
    }
    return { files, modifyTimes };
  }

  const accept = (
    { files, modifyTimes }: ReturnType<typeof folderHolding>,
    runtime: Parameters<typeof openParty>[4] = {},
  ): Promise<FileSyncConnection> =>
    openParty(files, ACCEPT, modifyTimes, -1, {
      meetYoungestPartnerHello: true,
      joinerRecoveryMs: 40,
      ...runtime,
    });

  // The partner's run, which ignores a hello over 15 minutes old.
  const partner = ({
    files,
    modifyTimes,
  }: ReturnType<typeof folderHolding>): Promise<FileSyncConnection> =>
    openParty(
      files,
      { peerTimeoutMs: 5_000, ignoreFilesOlderThanMs: 15 * MINUTE },
      modifyTimes,
    );

  const hellosIn = (files: Map<string, Buffer>): string[] =>
    [...files.keys()]
      .map((path) => path.slice(DIR.length + 1))
      .filter((name) => /-hello-\d+\.json$/.test(name));
  const acksOf = (files: Map<string, Buffer>, name: string): string[] =>
    [...files.keys()].filter((path) =>
      path.endsWith(`-${stem(name)}-ack.json`),
    );

  async function waitingPartner(
    folder: ReturnType<typeof folderHolding>,
  ): Promise<{ conn: FileSyncConnection; settled: Promise<unknown> }> {
    const before = hellosIn(folder.files).length;
    const conn = await partner(folder);
    const settled = rejectionOf(conn.synchronize());
    await vi.waitFor(() =>
      expect(hellosIn(folder.files)).toHaveLength(before + 1),
    );
    return { conn, settled };
  }

  const wrongPickStep = (name: string, count: number): string =>
    `This run met the youngest of ${count} unanswered partner files. It may ` +
    "not be your partner's. Ask them to stop their run. Delete all files " +
    "ending in -hello-<number>.json in your folder or folders, if no other " +
    "exchange uses them. Ask them to start again, then accept again, with " +
    `any new invitation. The file: ${name}`;
  const neverAnswered = (name: string, count: number): string =>
    "the partner this run met never answered. " + wrongPickStep(name, count);

  test("exchanges with the partner's new attempt and leaves the old hello", async () => {
    const old = hello("old");
    const folder = folderHolding({ [old]: 20 * MINUTE });
    const { conn: other, settled } = await waitingPartner(folder);
    const conn = await accept(folder);
    await conn.synchronize();
    expect(await settled).toBeUndefined();
    expect(conn.metYoungestOfSeveral).toEqual({
      name: hello(conn.peerId!),
      count: 2,
    });
    const got = nextData(other);
    conn.start();
    other.start();
    await conn.send({ from: "accept" });
    expect(await got).toEqual({ from: "accept" });
    await Promise.all([conn.close(), other.close()]);
    expect(folder.files.get(`${DIR}/${old}`)).toEqual(HELLO_BODY);
    expect(acksOf(folder.files, old)).toEqual([]);
  });

  test("any other run refuses the two", async () => {
    const folder = folderHolding({ [hello("old")]: 20 * MINUTE });
    const { conn: other, settled } = await waitingPartner(folder);
    const conn = await accept(folder, { meetYoungestPartnerHello: false });
    expect(await rejectionOf(conn.synchronize())).toBeInstanceOf(
      OtherRunFilesAtEntryError,
    );
    await conn.close();
    await other.close();
    await settled;
  });

  test("two hellos listed with one time are refused at once", async () => {
    const folder = folderHolding({
      [hello("one")]: MINUTE,
      [hello("two")]: MINUTE,
    });
    const conn = await accept(folder);
    const err = await rejectionOf(conn.synchronize());
    await conn.close();
    expect(err).toBeInstanceOf(OtherRunFilesAtEntryError);
    expect(hellosIn(folder.files)).toHaveLength(2);
  });

  test("a killed attempt's hello, the youngest, ends each retry at the bounded window until the partner runs again", async () => {
    const own = hello("own-killed-attempt");
    const old = hello("old");
    const folder = folderHolding({ [own]: 20 * MINUTE, [old]: 30 * MINUTE });
    for (let retry = 0; retry < 2; retry += 1) {
      const started = Date.now();
      const conn = await accept(folder);
      const err = await rejectionOf(conn.synchronize());
      const elapsed = Date.now() - started;
      await conn.close();
      expect(err).toBeInstanceOf(UsageError);
      expect(sanitizeErrorForDisplay(err)).toBe(neverAnswered(own, 2));
      expect(elapsed).toBeGreaterThanOrEqual(WINDOW_MS - 10);
      expect(elapsed).toBeLessThan(ACCEPT.peerTimeoutMs);
      expect([...folder.files.keys()].sort()).toEqual(
        [`${DIR}/${old}`, `${DIR}/${own}`].sort(),
      );
    }

    const { conn: other, settled } = await waitingPartner(folder);
    const conn = await accept(folder);
    await conn.synchronize();
    expect(await settled).toBeUndefined();
    expect(conn.metYoungestOfSeveral?.count).toBe(3);
    await Promise.all([conn.close(), other.close()]);
  });

  test.each([
    ["too long", "s".repeat(230), "a shorter peer_id"],
    ["too like this side's", "site-2", "a different peer_id"],
  ])(
    "a picked hello under an id %s ends with the step after a wrong pick, and one hello alone with the peer_id to set",
    async (_, id, setting) => {
      const met = `${id}-hello-${HELLO_BODY.length}.json`;
      const refusalOver = async (ages: Record<string, number>) => {
        const conn = await accept(folderHolding(ages));
        conn.id = "site";
        const err = await rejectionOf(conn.synchronize());
        await conn.close();
        expect(err).toBeInstanceOf(UsageError);
        return (err as Error).message;
      };
      const picked = await refusalOver({
        [met]: MINUTE,
        [hello("old")]: 20 * MINUTE,
      });
      expect(picked).toContain(wrongPickStep(met, 2));
      expect(picked).not.toContain("Set a");
      const alone = await refusalOver({ [met]: MINUTE });
      expect(alone).toContain(`Set ${setting}`);
      expect(alone).not.toContain("This run met");
    },
  );

  test("a hello that arrives after the pick is refused as a second partner", async () => {
    const picked = hello("picked");
    const folder = folderHolding({
      [picked]: MINUTE,
      [hello("old")]: 20 * MINUTE,
    });
    const conn = await accept(folder);
    const settled = rejectionOf(conn.synchronize());
    await vi.waitFor(() =>
      expect(acksOf(folder.files, picked)).toHaveLength(1),
    );
    folder.files.set(`${DIR}/${hello("late")}`, HELLO_BODY);
    const err = await settled;
    await conn.close();
    expect(err).toBeInstanceOf(UsageError);
    expect((err as Error).message).toContain("more than one peer hello file");
  });

  test.each([
    ["inside its age", 20 * MINUTE],
    ["past its age", 3 * 60 * MINUTE],
  ])(
    "a picked hello that is withdrawn is not replaced by an older one %s, which the timeout does not name",
    async (_, oldAgeMs) => {
      const picked = hello("picked");
      const old = hello("old");
      const folder = folderHolding({ [picked]: MINUTE, [old]: oldAgeMs });
      const conn = await accept(folder);
      const settled = rejectionOf(conn.synchronize());
      await vi.waitFor(() =>
        expect(acksOf(folder.files, picked)).toHaveLength(1),
      );
      folder.files.delete(`${DIR}/${picked}`);
      const err = await settled;
      await conn.close();
      expect(isPeerWaitTimeout(err)).toBe(true);
      expect(failureCauseOf(err)).toEqual({
        kind: "partner-never-arrived",
        channel: "filedrop",
        waitedMs: ACCEPT.peerTimeoutMs,
      });
      expect((err as Error).message).toBe(
        "Your partner did not arrive in the shared folder within 2 seconds.",
      );
      expect(acksOf(folder.files, old)).toEqual([]);
      expect(conn.metYoungestOfSeveral).toEqual({ name: picked, count: 2 });
    },
  );

  // Each side in a folder pair.
  function folderPair() {
    const ours = { inboundPath: "/b-to-a", outboundPath: "/a-to-b" };
    const theirs = { inboundPath: "/a-to-b", outboundPath: "/b-to-a" };
    const files = new Map<string, Buffer>();
    const modifyTimes = new Map<string, number>();
    const hellos = () =>
      [...files.keys()].filter((path) => /-hello-\d+\.json$/.test(path));
    const startPartner = async () => {
      const conn = await openParty(
        files,
        { peerTimeoutMs: 5_000, ignoreFilesOlderThanMs: 15 * MINUTE },
        modifyTimes,
        -1,
        { joinerRecoveryMs: 40 },
        theirs,
      );
      return { conn, settled: rejectionOf(conn.synchronize()) };
    };
    const startAccept = (): Promise<FileSyncConnection> =>
      openParty(
        files,
        ACCEPT,
        modifyTimes,
        -1,
        { meetYoungestPartnerHello: true, joinerRecoveryMs: 40 },
        ours,
      );
    const writeStray = (name: string, laterMs: number): string => {
      const path = `${ours.inboundPath}/${name}`;
      files.set(path, HELLO_BODY);
      modifyTimes.set(path, Date.now() + laterMs);
      return path;
    };
    const completes = async (): Promise<void> => {
      const partner = await startPartner();
      await vi.waitFor(() => expect(hellos()).toHaveLength(1));
      const conn = await startAccept();
      await conn.synchronize();
      expect(await partner.settled).toBeUndefined();
      await Promise.all([conn.close(), partner.conn.close()]);
    };
    return { files, hellos, startPartner, startAccept, writeStray, completes };
  }

  test("after a wrong pick, the partner's run takes no second accept, and its next run needs every stray hello deleted", async () => {
    const pair = folderPair();
    const { files, hellos, startPartner, startAccept } = pair;
    const waiting = await startPartner();
    await vi.waitFor(() => expect(hellos()).toHaveLength(1));
    const other = pair.writeStray(hello("other-stray"), 500);
    const stray = pair.writeStray(hello("stray"), 1_000);
    const wrong = await startAccept();
    const err = await rejectionOf(wrong.synchronize());
    await wrong.close();
    expect((err as Error).message).toBe(neverAnswered(hello("stray"), 3));

    files.delete(stray);
    files.delete(other);
    const second = await startAccept();
    const secondSettled = rejectionOf(second.synchronize());
    expect(((await waiting.settled) as Error).message).toContain(
      "the peer hello changed during the rendezvous",
    );
    await waiting.conn.close();
    expect(await secondSettled).toBeInstanceOf(Error);
    await second.close();

    files.set(other, HELLO_BODY);
    const refused = await startPartner();
    expect(await refused.settled).toBeInstanceOf(UnfinishedHelloAtEntryError);
    await refused.conn.close();

    files.delete(other);
    await pair.completes();
  });

  // The partner answers this side's hello and waits on for an answer to its
  // own, so a stop leaves this side's hello without one.
  test("after a pick forged under the partner's id, the partner's next run needs this side's own hello deleted", async () => {
    const pair = folderPair();
    const { files, hellos, startPartner, startAccept } = pair;
    const waiting = await startPartner();
    await vi.waitFor(() => expect(hellos()).toHaveLength(1));
    const forged = pair.writeStray(
      `${waiting.conn.id}-hello-${HELLO_BODY.length + 1}.json`,
      1_000,
    );
    files.set(forged, Buffer.concat([HELLO_BODY, Buffer.from(" ")]));
    const wrong = await startAccept();
    await wrong.synchronize();
    expect(wrong.metYoungestOfSeveral?.count).toBe(2);
    await wrong.close();
    await waiting.conn.close();
    expect(await waiting.settled).toBeInstanceOf(Error);

    files.delete(forged);
    expect(hellos()).toEqual([`/a-to-b/${hello(wrong.id)}`]);
    const refused = await startPartner();
    expect(await refused.settled).toBeInstanceOf(Error);
    await refused.conn.close();

    for (const name of hellos()) files.delete(name);
    await pair.completes();
  });
});

describe("an own hello nobody answered, in a separate outbound folder", () => {
  const A = { inboundPath: "/b-to-a", outboundPath: "/a-to-b" };
  const B = { inboundPath: "/a-to-b", outboundPath: "/b-to-a" };
  const leftover = `${A.outboundPath}/${hello("earlier")}`;

  // The folders after a run of A's that ended without closing.
  const foldersAfter = (ageMs: number, path = leftover) => ({
    files: new Map<string, Buffer>([[path, HELLO_BODY]]),
    modifyTimes: new Map([[path, Date.now() - ageMs]]),
  });

  test("older than the window on both sides, the exchange completes and keeps it", async () => {
    const { files, modifyTimes } = foldersAfter(60_000);
    const options = { peerTimeoutMs: 10_000 };
    await exchange(
      await openParty(files, options, modifyTimes, -1, {}, A),
      await openParty(files, options, modifyTimes, -1, {}, B),
      1,
    );
    expect(files.get(leftover)).toEqual(HELLO_BODY);
  });

  test("older than this side's window alone, the partner's longer window refuses the two hellos", async () => {
    const { files, modifyTimes } = foldersAfter(60_000);
    const a = await openParty(
      files,
      { peerTimeoutMs: 5_000 },
      modifyTimes,
      -1,
      {},
      A,
    );
    const waiting = rejectionOf(a.synchronize());
    await vi.waitFor(() =>
      expect(
        [...files.keys()].filter((path) =>
          /^\/a-to-b\/.*-hello-\d+\.json$/.test(path),
        ),
      ).toHaveLength(2),
    );
    const b = await openParty(
      files,
      { peerTimeoutMs: 120_000 },
      modifyTimes,
      -1,
      {},
      B,
    );
    const err = await rejectionOf(b.synchronize());
    await b.close();
    expect(err).toBeInstanceOf(UsageError);
    expect((err as Error).message).toContain(
      "several partner hello files are present",
    );
    expect(isPeerWaitTimeout(await waiting)).toBe(true);
    await a.close();
  });

  test("a run that ignored one and met nobody states no ignored partner file", async () => {
    const { files, modifyTimes } = foldersAfter(60_000);
    const conn = await openParty(
      files,
      { peerTimeoutMs: 50 },
      modifyTimes,
      -1,
      {},
      A,
    );
    const err = await rejectionOf(conn.synchronize());
    await conn.close();
    expect(isPeerWaitTimeout(err)).toBe(true);
    expect(failureCauseOf(err)).not.toHaveProperty("ignoredHello");
  });

  async function refusalOf(
    path: string,
    ageMs: number,
    options: FileSyncOptions,
  ): Promise<unknown> {
    const { files, modifyTimes } = foldersAfter(ageMs, path);
    const conn = await openParty(files, options, modifyTimes, -1, {}, A);
    const err = await rejectionOf(conn.synchronize());
    await conn.close();
    expect([...files.keys()]).toEqual([path]);
    return err;
  }

  test("younger than the window, the refusal holds the folder, the file and the age", async () => {
    const err = await refusalOf(leftover, 60_000, { peerTimeoutMs: 120_000 });
    expect(err).toBeInstanceOf(UnfinishedHelloAtEntryError);
    expect(err).toMatchObject({
      folder: A.outboundPath,
      fileNames: [hello("earlier")],
      ownFileNames: [],
      ignoredPastAgeMs: 120_000,
    });
    const { youngestAgeMs } = err as UnfinishedHelloAtEntryError;
    expect(youngestAgeMs).toBeGreaterThanOrEqual(60_000);
    expect(youngestAgeMs).toBeLessThan(120_000);
    expect(sanitizeErrorForDisplay(err)).toContain(hello("earlier"));
    expect((err as Error).message).toBe(
      "the folder this side writes to already holds a file, 1 minute old. Run " +
        "again once it is more than 2 minutes old. It may be your partner's " +
        "current file: you may use one folder while your partner uses two, " +
        "or the reverse, so " +
        "check with them. Remove it only if no other session is using this " +
        "path",
    );
    expect((err as Error).message).not.toContain("--sweep-exchange-files");
  });

  test("under an infinite window, the refusal states no age that clears it", async () => {
    const err = await refusalOf(leftover, 86_400_000, {
      ignoreFilesOlderThanMs: "infinite",
    });
    expect(err).toBeInstanceOf(UnfinishedHelloAtEntryError);
    expect(err).toMatchObject({ ignoredPastAgeMs: undefined });
    expect((err as Error).message).toContain(
      "24 hours old. Wait for any other run in this folder to end, then run " +
        "again. ",
    );
    expect((err as Error).message).toMatch(/Remove it only if [^.]*$/);
    expect((err as Error).message).not.toContain("--sweep-exchange-files");
  });

  test.each([
    ["a fixed peer_id", "site", "site"],
    ["a peer_id with fields", "site-%Y%m%d", "site-20260101"],
  ])(
    "under this side's own name, from %s, the refusal says to remove it, not to wait",
    async (_, peerId, id) => {
      const err = await refusalOf(
        `${A.outboundPath}/${hello(id)}`,
        86_400_000,
        { peerId, peerTimeoutMs: 1_000 },
      );
      expect(err).toBeInstanceOf(UnfinishedHelloAtEntryError);
      expect(err).toMatchObject({
        ownFileNames: [hello(id)],
        ignoredPastAgeMs: undefined,
      });
      expect((err as Error).message).toBe(
        "the folder this side writes to already holds a file, 24 hours old. It " +
          "has this side's own name (its peer_id), so an earlier run of this " +
          "side left it. Once no run of this side is going, remove it, then " +
          "run again",
      );
    },
  );

  test("over one of this side's own name and another, the refusal counts the own one", async () => {
    const { files, modifyTimes } = foldersAfter(5_000);
    const own = `${A.outboundPath}/${hello("site")}`;
    files.set(own, HELLO_BODY);
    modifyTimes.set(own, Date.now() - 86_400_000);
    const conn = await openParty(
      files,
      { peerId: "site", peerTimeoutMs: 120_000 },
      modifyTimes,
      -1,
      {},
      A,
    );
    const err = await rejectionOf(conn.synchronize());
    await conn.close();
    expect(err).toMatchObject({ ownFileNames: [hello("site")] });
    expect((err as Error).message).toMatch(
      /already holds 2 files, the youngest [5-9] seconds old\. 1 of them has this side's own name \(its peer_id\), so an earlier run of this side left it\. Once no run of this side is going, remove it, then run again$/,
    );
  });

  test("over several, the refusal counts them and states the youngest's age", async () => {
    const { files, modifyTimes } = foldersAfter(90_000);
    const second = `${A.outboundPath}/${hello("second")}`;
    files.set(second, HELLO_BODY);
    modifyTimes.set(second, Date.now() - 5_000);
    const conn = await openParty(
      files,
      { peerTimeoutMs: 120_000 },
      modifyTimes,
      -1,
      {},
      A,
    );
    const err = await rejectionOf(conn.synchronize());
    await conn.close();
    expect((err as Error).message).toMatch(
      /already holds 2 files, the youngest [5-9] seconds old\. Run again once they are more than 2 minutes old\. One may be your partner's/,
    );
  });

  test("beside another refused file, the refusal is the general one", async () => {
    const { files, modifyTimes } = foldersAfter(0);
    files.set(`${A.outboundPath}/me-peer-lock.json`, Buffer.alloc(0));
    const conn = await openParty(files, {}, modifyTimes, -1, {}, A);
    const err = await rejectionOf(conn.synchronize());
    await conn.close();
    expect(err).toBeInstanceOf(OtherRunFilesAtEntryError);
    expect(err).toMatchObject({
      folders: [A.inboundPath, A.outboundPath],
      fileNames: expect.arrayContaining(["me-peer-lock.json"]) as unknown,
      ignoredPastAgeMs: undefined,
    });
  });
});

describe("a leftover a retain-mode run does not ignore", () => {
  test.each([
    ["lock file", "p1-q1-lock.json"],
    ["joining file", sizedControlName("p1", "joining", 9)],
  ])("a %s is refused as another run's file", async (_, name) => {
    const files = new Map([[`${DIR}/${name}`, Buffer.alloc(0)]]);
    const conn = await openParty(files, {});
    const err = await rejectionOf(conn.synchronize());
    await conn.close();
    expect((err as Error).message).toBe(
      "The exchange directory holds files from another run.",
    );
    expect(sanitizeErrorForDisplay(err)).toContain(name);
  });
});

describe("a rerun after a bilateral-mode mismatch", () => {
  // One party in retain mode, the other not: both refuse at rendezvous and
  // leave their hellos. Then both rerun in retain mode, either at once or once
  // the leftover hellos are older than the window.
  async function rerunAfterMismatch(
    helloAgeMs: number,
    rerunRuntime: {
      sweepExchangeFiles?: boolean;
      forceRetainSweep?: boolean;
    } = {},
    rerunOptions: FileSyncOptions = {},
  ): Promise<{
    first: unknown[];
    acks: string[];
    rerun: unknown[];
    files: Map<string, Buffer>;
    leftovers: string[];
  }> {
    const files = new Map<string, Buffer>();
    const modifyTimes = new Map<string, number>();
    const a = await openParty(files, {}, modifyTimes);
    const b = await openParty(files, { retainFiles: false }, modifyTimes);
    const first = await Promise.all([
      rejectionOf(a.synchronize()),
      rejectionOf(b.synchronize()),
    ]);
    await Promise.all([a.close(), b.close()]);
    const acks = [...files.keys()].filter((name) => name.endsWith("-ack.json"));
    for (const name of files.keys())
      modifyTimes.set(name, Date.now() - helloAgeMs);
    const leftovers = [...files.keys()];
    const c = await openParty(
      files,
      { peerTimeoutMs: 2_000, ...rerunOptions },
      modifyTimes,
      -1,
      rerunRuntime,
    );
    const d = await openParty(
      files,
      { peerTimeoutMs: 2_000, ...rerunOptions },
      modifyTimes,
      -1,
      rerunRuntime,
    );
    const rerun = await Promise.all([
      rejectionOf(c.synchronize()),
      rejectionOf(d.synchronize()),
    ]);
    await Promise.all([c.close(), d.close()]);
    return { first, acks, rerun, files, leftovers };
  }

  test("leaves two unanswered hellos, which refuse a rerun inside the window", async () => {
    const { first, acks, rerun } = await rerunAfterMismatch(0);
    for (const err of first) expect(err).toBeInstanceOf(UsageError);
    expect(acks).toEqual([]);
    for (const err of rerun) {
      expect(err).toBeInstanceOf(OtherRunFilesAtEntryError);
      expect(err).toMatchObject({
        folders: [DIR],
        ignoredPastAgeMs: 2_000,
      });
      expect((err as OtherRunFilesAtEntryError).fileNames).toHaveLength(2);
      expect(sanitizeErrorForDisplay(err)).toContain(
        "several partner hello files are present",
      );
    }
  });

  test("the refusal a retain-mode rerun meets names the window, not the sweep flag", async () => {
    const { rerun } = await rerunAfterMismatch(0);
    for (const err of rerun) {
      expect(failureCauseOf(err)).toEqual({
        kind: "other-run-files-at-entry",
        severalPartnerHellos: true,
      });
      expect((err as Error).message).toBe(
        "a shared folder serves one partner, but several partner hello " +
          "files are present. Check whether another session is using this " +
          "path. If none is, rerun once they are older than " +
          "ignore_files_older_than_ms (your peer timeout when unset), and " +
          "the run starts.",
      );
      expect((err as Error).message.length).toBeLessThanOrEqual(
        DEFAULT_MAX_DISPLAY_LENGTH,
      );
      expect(sanitizeErrorForDisplay(err)).not.toContain(
        "--sweep-exchange-files",
      );
    }
  });

  test("with an infinite window the refusal says to set a duration", async () => {
    const { rerun } = await rerunAfterMismatch(
      0,
      {},
      { ignoreFilesOlderThanMs: "infinite" },
    );
    for (const err of rerun) {
      expect(err).toMatchObject({ ignoredPastAgeMs: undefined });
      expect((err as Error).message).toBe(
        "a shared folder serves one partner, but several partner hello " +
          "files are present. Check whether another session is using this " +
          "path. If none is, set ignore_files_older_than_ms to a duration, " +
          "then rerun once they are older than it, and the run starts.",
      );
      expect((err as Error).message.length).toBeLessThanOrEqual(
        DEFAULT_MAX_DISPLAY_LENGTH,
      );
    }
  });

  test("the bare sweep flag does not clear them in retain mode", async () => {
    const { rerun, files, leftovers } = await rerunAfterMismatch(0, {
      sweepExchangeFiles: true,
    });
    for (const err of rerun) {
      expect(err).toBeInstanceOf(UsageError);
      expect((err as Error).message).toContain(
        "may hold a retain-mode transcript",
      );
      expect(sanitizeErrorForDisplay(err)).toContain("--force-retain-sweep");
    }
    expect([...files.keys()].sort()).toEqual(leftovers.sort());
  });

  test("the bare sweep flag in delete mode is refused by the partner hello", async () => {
    const { rerun, files, leftovers } = await rerunAfterMismatch(
      0,
      { sweepExchangeFiles: true },
      { retainFiles: false },
    );
    for (const err of rerun) {
      expect(err).toBeInstanceOf(UsageError);
      expect((err as Error).message).toContain("advertises retain_files=true");
      expect(sanitizeErrorForDisplay(err)).toContain("--force-retain-sweep");
    }
    expect([...files.keys()].sort()).toEqual(leftovers.sort());
  });

  test("a rerun once both hellos are older than the window ignores them", async () => {
    const { rerun } = await rerunAfterMismatch(3_600_000);
    expect(rerun).toEqual([undefined, undefined]);
  });
});

describe("a reused hello name", () => {
  const reused = `${DIR}/${hello("partner")}`;

  const earlierAck = `${DIR}/${ackMarkerName("earlier", stem(hello("partner")))}`;

  // A run into a folder holding an answered partner hello, which the entry
  // scan ignores; `midRun` then changes it while the run waits.
  async function runWhile(
    midRun: (files: Map<string, Buffer>, times: Map<string, number>) => void,
  ): Promise<{ err: unknown; files: Map<string, Buffer> }> {
    const files = new Map<string, Buffer>([
      [reused, HELLO_BODY],
      [earlierAck, Buffer.alloc(0)],
    ]);
    const modifyTimes = new Map([[reused, Date.now() - 86_400_000]]);
    const conn = await openParty(files, { peerTimeoutMs: 300 }, modifyTimes);
    const run = rejectionOf(conn.synchronize());
    await new Promise((resolve) => setTimeout(resolve, 30));
    midRun(files, modifyTimes);
    const err = await run;
    await conn.close();
    return { err, files };
  }

  test.each([
    [
      "re-stamped",
      (_files: Map<string, Buffer>, times: Map<string, number>) =>
        times.set(reused, Date.now()),
    ],
    [
      "rewritten with the same bytes",
      (files: Map<string, Buffer>, times: Map<string, number>) => {
        files.set(reused, Buffer.from(HELLO_BODY));
        times.set(reused, Date.now());
      },
    ],
    [
      "listed at another size",
      (files: Map<string, Buffer>, times: Map<string, number>) => {
        files.set(reused, HELLO_BODY.subarray(0, 10));
        times.set(reused, Date.now());
      },
    ],
  ])(
    "an ignored hello %s mid-run stays ignored: no stop, and it is never met",
    async (_label, midRun) => {
      const { err, files } = await runWhile(midRun);
      expect(isPeerWaitTimeout(err)).toBe(true);
      const acksOfIt = [...files.keys()].filter(
        (name) =>
          name !== earlierAck &&
          name.endsWith(`-${stem(hello("partner"))}-ack.json`),
      );
      expect(acksOfIt).toEqual([]);
    },
  );

  test("a run whose own hello name an earlier exchange answered is refused", async () => {
    const files = new Map<string, Buffer>([
      [
        `${DIR}/${ackMarkerName("partner", stem(hello("site")))}`,
        Buffer.alloc(0),
      ],
    ]);
    const conn = await openParty(files, { peerId: "site" });
    const err = await rejectionOf(conn.synchronize());
    await conn.close();
    expect(err).toBeInstanceOf(UsageError);
    expect(sanitizeErrorForDisplay(err)).toContain(
      "Add fields to peer_id, for example %Y%m%d%H%M%S, so each run writes " +
        "new names.",
    );
    expect(sanitizeErrorForDisplay(err)).toContain(
      ackMarkerName("partner", stem(hello("site"))),
    );
  });
});
