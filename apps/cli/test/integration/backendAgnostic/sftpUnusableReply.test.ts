import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { describeCliRun, startCli } from "../../cliProcess";
import { startInProcessSftpServer } from "../../sftpServer";
import type { RunningCli } from "../../cliProcess";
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

function start(party: Party): RunningCli {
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
      "20s",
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

const messageIsUnread = (): boolean =>
  fs
    .readdirSync(folder())
    .some((name) =>
      /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}-\d+\.json$/.test(name),
    );

test.each(["failure"] as const)(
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
    }
  },
);
