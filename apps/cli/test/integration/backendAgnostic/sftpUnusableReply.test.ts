import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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

function start(party: Party, inactivityTimeout = "20s"): RunningCli {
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

test.each(["name", "failure"] as const)(
  "a folder look answered with %s as a finished run closes keeps the last message for the partner",
  async (answer) => {
    const runs = { usera: start("usera"), userb: start("userb") };
    const aboutToSend = (party: Party): boolean =>
      runs[party].stderrSoFar().includes("about to send data to the partner");
    // The party whose disclosure comes second sends the last message.
    let firstToSend: Party | undefined;
    let answered = false;
    let lookedAgain!: () => void;
    const afterTheFault = new Promise<void>((resolve) => {
      lookedAgain = resolve;
    });
    server.inject.answerInstead = ({ op, username }) => {
      if (op !== "OPENDIR") return undefined;
      const party = username as Party;
      const other = party === "usera" ? "userb" : "usera";
      if (aboutToSend(party) && !aboutToSend(other)) firstToSend = party;
      if (
        firstToSend === undefined ||
        !aboutToSend("usera") ||
        !aboutToSend("userb")
      )
        return undefined;
      if (party === firstToSend)
        return messageIsUnread()
          ? afterTheFault.then(() => undefined)
          : undefined;
      if (answered) {
        lookedAgain();
        return undefined;
      }
      if (resultsOf(party).length === 0 || !messageIsUnread()) return undefined;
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
  const aboutToSend = (party: Party): boolean =>
    runs[party].stderrSoFar().includes("about to send data to the partner");
  let faulted: Party | undefined;
  let itsId: string | undefined;
  server.inject.answerInstead = ({ op, username }) => {
    const party = username as Party;
    if (op !== "OPENDIR" || faulted !== undefined) return undefined;
    // Only the first to send has a message in the folder until the other does.
    if (
      !aboutToSend(party) ||
      aboutToSend(party === "usera" ? "userb" : "usera")
    )
      return undefined;
    const [message] = unreadMessages();
    if (message === undefined) return undefined;
    faulted = party;
    itsId = message.slice(0, UUID_LENGTH);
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
