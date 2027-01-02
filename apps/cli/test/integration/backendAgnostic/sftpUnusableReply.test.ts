import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate as nextLoopTurn } from "node:timers/promises";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { describeCliRun, startCli } from "../../cliProcess";
import { startInProcessSftpServer } from "../../sftpServer";
import { UNFINISHED_COMMAND_NOTICE } from "../../../src/util/unfinishedCommand";
import type { FinishedCli, RunningCli } from "../../cliProcess";
import type { InProcessSftpServer } from "../../sftpServer";

vi.setConfig({ testTimeout: 120_000 });

const RUN_BUDGET_MS = 100_000;
const FOLDER = "shared";
const INPUT =
  "first_name,last_name,date_of_birth\n" +
  "Bob,Jones,1990-01-02\n" +
  "Carol,Lee,1985-07-16\n";

type Party = "usera" | "userb";

let work: string;
let server: InProcessSftpServer;

beforeEach(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-unusable-reply-"));
  server = await startInProcessSftpServer();
  fs.mkdirSync(folder());
});

afterEach(async () => {
  await server.stop();
  fs.rmSync(work, { recursive: true, force: true });
});

const folder = (): string => path.join(server.handle.backingDir, FOLDER);

function start(
  party: Party,
  inactivityTimeout = "20s",
  flags: string[] = [],
): RunningCli {
  const cwd = path.join(work, party);
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, "in.csv"), INPUT);
  const credential = path.join(work, `${party}-password`);
  fs.writeFileSync(credential, server.handle[party].password ?? "", {
    mode: 0o600,
  });
  const { host, port, hostKeyFingerprint, remoteRoot } = server.handle;
  return startCli({
    args: [
      "--identity",
      party,
      "--server-host-key-fingerprint",
      hostKeyFingerprint,
      "--server-password",
      `@${credential}`,
      "--polling-frequency",
      "50ms",
      "--inactivity-timeout",
      inactivityTimeout,
      ...flags,
      `sftp://${party}@${host}:${port}${remoteRoot}/${FOLDER}`,
      "in.csv",
      "out",
    ],
    cwd,
    timeoutMs: RUN_BUDGET_MS,
  });
}

const resultsOf = (party: Party): string[] => {
  const out = path.join(work, party, "out");
  return fs.existsSync(out) ? fs.readdirSync(out) : [];
};

const UUID_LENGTH = 36;

const unreadMessages = (): string[] =>
  fs
    .readdirSync(folder())
    .filter((name) =>
      /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}-\d+\.json$/.test(name),
    );

const messageIsUnread = (): boolean => unreadMessages().length > 0;

const partnerOf = (party: Party): Party =>
  party === "usera" ? "userb" : "usera";

/**
 * Follows two runs by what each has said, for a fault placed by the exchange's
 * own order rather than by time. A run writes a line before it sends the
 * request that follows it, so once `readOutput` resolves, every line written
 * before a request in hand has been read: one turn of the event loop reads what
 * both pipes already hold, and a second covers a request handled early in the
 * turn that received it.
 */
const followRuns = (runs: Record<Party, RunningCli>) => {
  const said = (party: Party, line: string): boolean =>
    runs[party].stderrSoFar().includes(line);
  return {
    said,
    aboutToSend: (party: Party): boolean =>
      said(party, "about to send data to the partner"),
    readOutput: async (): Promise<void> => {
      await nextLoopTurn();
      await nextLoopTurn();
    },
  };
};

test.each(["name", "failure"] as const)(
  "a folder look answered with %s as a finished run closes keeps the last message for the partner",
  async (answer) => {
    const runs = { usera: start("usera"), userb: start("userb") };
    const { said: hasSaid, aboutToSend, readOutput } = followRuns(runs);
    // The party whose disclosure comes second sends the last message. It sends
    // once it has read the other's, so at the look that finds that one the
    // other alone is about to send.
    let firstToSend: Party | undefined;
    let answered = false;
    let lookedAgain!: () => void;
    const afterTheFault = new Promise<void>((resolve) => {
      lookedAgain = resolve;
    });
    server.inject.answerInstead = async ({ op, username }) => {
      if (op !== "OPENDIR") return undefined;
      await readOutput();
      const party = username as Party;
      if (aboutToSend("usera") !== aboutToSend("userb"))
        firstToSend = aboutToSend("usera") ? "usera" : "userb";
      if (!aboutToSend("usera") || !aboutToSend("userb")) return undefined;
      if (party === firstToSend) {
        // Held, so that the last message stays unread until after the fault.
        if (messageIsUnread()) await afterTheFault;
        return undefined;
      }
      if (answered) {
        lookedAgain();
        return undefined;
      }
      if (!hasSaid(party, "stopping polling") || !messageIsUnread())
        return undefined;
      answered = true;
      return answer;
    };
    for (const { finished } of Object.values(runs))
      void finished.then(lookedAgain);
    const [a, b] = await Promise.all([
      runs.usera.finished,
      runs.userb.finished,
    ]);
    const said = `${describeCliRun("usera", a)}\n${describeCliRun("userb", b)}`;
    expect(answered, said).toBe(true);
    expect([a.exitCode, b.exitCode], said).toEqual([0, 0]);
    for (const [party, run] of [
      ["usera", a],
      ["userb", b],
    ] as const) {
      expect(
        resultsOf(party).some((name) => name.startsWith("alcove-results")),
        said,
      ).toBe(true);
      expect(run.stderr, said).toContain(
        "exchange complete: 2 records matched",
      );
      expect(run.stderr, said).not.toContain(UNFINISHED_COMMAND_NOTICE);
    }
  },
);

// Nothing else holds the process open once the connection is gone, so these
// runs end with a failure only if the bound on the operation does.
test.each([
  ["OPENDIR", "name", "a reply this run cannot use"],
  ["OPENDIR", "ok", "a reply this run cannot use"],
  ["READDIR", "attrs", "a reply this run cannot use"],
  ["READDIR", "ok", "got no answer within 3 seconds"],
  ["READDIR", "truncated-name-then-drop", "got no answer within 3 seconds"],
] as const)(
  "%s answered with %s before the partner arrives ends the run as a failure",
  async (faulted, answer, reason) => {
    let answered = false;
    server.inject.answerInstead = ({ op }) => {
      if (op !== faulted || answered) return undefined;
      answered = true;
      return answer;
    };
    const run = await start("usera", "3s").finished;
    const said = describeCliRun("usera", run);
    expect(answered, said).toBe(true);
    expect(run.exitCode, said).toBe(64);
    expect(run.stderr, said).toContain(reason);
    expect(run.stderr, said).not.toContain("still held open");
    expect(run.stderr, said).not.toContain(UNFINISHED_COMMAND_NOTICE);
    expect(resultsOf("usera"), said).toEqual([]);
  },
);

/** The faulted party's run, or the first to end where no fault was sent. */
const runOf = (
  runs: Record<Party, RunningCli>,
  faulted: () => Party | undefined,
): Promise<FinishedCli> =>
  Promise.race(
    Object.values(runs).map(async ({ finished }) => {
      const first = await finished;
      const party = faulted();
      return party === undefined ? first : runs[party].finished;
    }),
  );

test("the lock file's open answered with attrs ends the run as a failure", async () => {
  // A party that finds the other's hello at its first look takes no lock, so
  // each first look waits for the other's and both find the folder empty.
  const arrived = new Set<string>();
  let bothLook!: () => void;
  const bothArrived = new Promise<undefined>((resolve) => {
    bothLook = () => resolve(undefined);
  });
  let faulted: Party | undefined;
  server.inject.answerInstead = ({ op, username, path: target }) => {
    if (op === "OPENDIR" && !arrived.has(username)) {
      arrived.add(username);
      if (arrived.size === 2) bothLook();
      return bothArrived;
    }
    if (op !== "OPEN" || faulted !== undefined) return undefined;
    if (!target?.endsWith("-lock.json")) return undefined;
    faulted = username as Party;
    return "attrs";
  };
  const runs = { usera: start("usera"), userb: start("userb") };
  const run = await runOf(runs, () => faulted);
  await Promise.all(Object.values(runs).map(({ stop }) => stop()));
  const said = describeCliRun(String(faulted), run);
  expect(faulted, said).toBeDefined();
  expect(run.exitCode, said).toBe(64);
  expect(run.stderr, said).toContain("a reply this run cannot use");
});

test("a folder look answered with name after messages have started ends the run as a failure and removes its files", async () => {
  const runs = { usera: start("usera"), userb: start("userb") };
  const { aboutToSend, readOutput } = followRuns(runs);
  let faulted: Party | undefined;
  let itsId: string | undefined;
  let release!: () => void;
  const afterTheFault = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.inject.answerInstead = async ({ op, username }) => {
    if (op !== "OPENDIR" || faulted !== undefined) return undefined;
    await readOutput();
    if (faulted !== undefined) return undefined;
    const party = username as Party;
    // The second to send does so only once it has read the first's message, so
    // holding its looks keeps that message, the only one then, in the folder
    // until the first looks again.
    if (aboutToSend(partnerOf(party)) && !aboutToSend(party)) {
      await afterTheFault;
      return undefined;
    }
    if (!aboutToSend(party)) return undefined;
    const [message] = unreadMessages();
    if (message === undefined) return undefined;
    faulted = party;
    itsId = message.slice(0, UUID_LENGTH);
    release();
    return "name";
  };
  const run = await runOf(runs, () => faulted);
  const left = fs.readdirSync(folder());
  await Promise.all(Object.values(runs).map(({ stop }) => stop()));
  const said = describeCliRun(String(faulted), run);
  expect(faulted, said).toBeDefined();
  expect(run.exitCode, said).toBe(64);
  expect(run.stderr, said).toContain("a reply this run cannot use");
  expect(run.stderr, said).toContain("closing connection");
  expect(
    left.filter((name) => name.startsWith(itsId!)),
    said,
  ).toEqual([]);
});

test.each(["name", "attrs"] as const)(
  "the last message's rename answered with %s and not done ends its sender's run as a failure",
  async (answer) => {
    const runs = { usera: start("usera"), userb: start("userb") };
    const { aboutToSend, readOutput } = followRuns(runs);
    let firstToSend: Party | undefined;
    let faulted: Party | undefined;
    server.inject.answerInstead = async ({ op, username }) => {
      if (op !== "OPENDIR" && op !== "RENAME") return undefined;
      await readOutput();
      if (aboutToSend("usera") !== aboutToSend("userb"))
        firstToSend ??= aboutToSend("usera") ? "usera" : "userb";
      const party = username as Party;
      if (op !== "RENAME" || faulted !== undefined) return undefined;
      if (!aboutToSend("usera") || !aboutToSend("userb")) return undefined;
      // The party that sends second sends the last message.
      if (firstToSend === undefined || party === firstToSend) return undefined;
      faulted = party;
      return answer;
    };
    const run = await runOf(runs, () => faulted);
    await Promise.all(Object.values(runs).map(({ stop }) => stop()));
    const said = describeCliRun(String(faulted), run);
    expect(faulted, said).toBeDefined();
    expect(run.exitCode, said).toBe(64);
    expect(run.stderr, said).toContain("a reply this run cannot use");
    expect(run.stderr, said).not.toContain("exchange complete");
  },
);

const REFUSED_WRITES = [
  { refusal: "a failure", status: 4, message: "Failure" },
  { refusal: "a full disk", status: 14, message: "No space left on device" },
  { refusal: "a full quota", status: 15, message: "Disk quota exceeded" },
];

test.each(
  (
    [
      { refused: "the last message", flags: [] },
      { refused: "an earlier message", flags: [] },
      { refused: "the last message", flags: ["--write-without-renaming"] },
    ] as const
  ).flatMap((run) => REFUSED_WRITES.map((answer) => ({ ...run, ...answer }))),
)(
  "every write refused with $refusal from $refused on, flags $flags, ends its sender's run as a failure it can retry, and leaves no file of it",
  async ({ refused, flags, status, message }) => {
    const runs = {
      usera: start("usera", "20s", [...flags]),
      userb: start("userb", "20s", [...flags]),
    };
    const { said: hasSaid, aboutToSend, readOutput } = followRuns(runs);
    let firstToSend: Party | undefined;
    let faulted: Party | undefined;
    const opened: string[] = [];
    const renamed: string[] = [];
    const isRefusedFrom = (party: Party): boolean =>
      refused === "an earlier message"
        ? hasSaid(party, "linking key 2 / 3")
        : aboutToSend("usera") &&
          aboutToSend("userb") &&
          firstToSend !== undefined &&
          party !== firstToSend;
    server.inject.answerInstead = async ({ op, username, path: target }) => {
      const party = username as Party;
      if (op === "RENAME" && party === faulted) renamed.push(target!);
      if (op !== "OPENDIR" && op !== "OPEN" && op !== "WRITE") return undefined;
      await readOutput();
      if (aboutToSend("usera") !== aboutToSend("userb"))
        firstToSend ??= aboutToSend("usera") ? "usera" : "userb";
      if (op === "OPENDIR") return undefined;
      if (op === "OPEN") {
        if (
          /(\.tmp|-\d+\.json)$/.test(target!) &&
          (faulted ?? party) === party &&
          isRefusedFrom(party)
        ) {
          faulted = party;
          opened.push(path.basename(target!));
        }
        return undefined;
      }
      return party === faulted ? { status, message } : undefined;
    };
    const run = await runOf(runs, () => faulted);
    await Promise.all(Object.values(runs).map(({ stop }) => stop()));
    const said = describeCliRun(String(faulted), run);
    expect(faulted, said).toBeDefined();
    expect(run.exitCode, said).toBe(69);
    expect(run.stderr, said).toContain(message);
    expect(run.stderr, said).toContain(opened[0]);
    expect(run.stderr, said).not.toContain("exchange complete");
    expect(renamed, said).toEqual([]);
    const left = fs.readdirSync(folder());
    expect(
      left.filter((name) => opened.includes(name)),
      said,
    ).toEqual([]);
  },
);
