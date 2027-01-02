import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate as nextLoopTurn } from "node:timers/promises";

import { afterEach, beforeEach, expect, test } from "vitest";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { parseExchangeRecord } from "@alcove/records/exchangeRecord";

import { saveConfig } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";
import { RECORD_WAIT_NOTICE } from "../../../src/unfinishedRun";
import { describeCliRun, slowRecordBuild, startCli } from "../../cliProcess";
import { startInProcessSftpServer } from "../../sftpServer";
import { waitFor } from "../../support";
import type { RunningCli } from "../../cliProcess";
import type { InProcessSftpServer } from "../../sftpServer";

/**
 * The record of a run that ends while the rename that hands over its payload
 * waits for the server's answer (docs/spec/EXCHANGE_RECORD.md, When a record is
 * owed): two real `alcove` processes over an SFTP server that does the rename
 * and holds the answer back.
 */

const RUN_BUDGET_MS = 100_000;
const CASE_TIMEOUT_MS = 120_000;
// Past the close and the 2 s before the notice.
const SLOW_RECORD_MS = 5_000;
const PERMISSION_DENIED = 3;
const FOLDER = "shared";
const SECRET = "A".repeat(43);
const FIELDS = ["ssn", "last_name", "first_name", "date_of_birth", "note"];
const ROWS = [
  {
    ssn: "223456789",
    last_name: "SMITH",
    first_name: "JOHN",
    date_of_birth: "19900115",
    note: "seen twice",
  },
];
const INPUT_CSV = `${FIELDS.join(",")}\n${Object.values(ROWS[0]).join(",")}\n`;

type Party = "usera" | "userb";

let work: string;
let server: InProcessSftpServer;
const running: RunningCli[] = [];

beforeEach(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-cut-send-"));
  server = await startInProcessSftpServer();
  fs.mkdirSync(path.join(server.handle.backingDir, FOLDER));
});

afterEach(async () => {
  await Promise.all(running.splice(0).map((run) => run.kill()));
  await server.stop();
  fs.rmSync(work, { recursive: true, force: true });
});

const partnerOf = (party: Party): Party =>
  party === "usera" ? "userb" : "usera";

function start(party: Party, env?: Record<string, string>): RunningCli {
  const cwd = path.join(work, party);
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, "in.csv"), INPUT_CSV);
  const credential = path.join(cwd, "password");
  fs.writeFileSync(credential, server.handle[party].password ?? "", {
    mode: 0o600,
  });
  const { linkageTerms, metadata } = prepareForExchange(
    {},
    party,
    ROWS,
    FIELDS,
  );
  const { host, port, hostKeyFingerprint, remoteRoot } = server.handle;
  saveConfig(path.join(cwd, "alcove.yaml"), {
    connection: {
      channel: "sftp",
      server: {
        host,
        port,
        username: party,
        password: `@${credential}`,
        hostKeyFingerprint,
        path: `${remoteRoot}/${FOLDER}`,
      },
      options: { pollIntervalMs: 50 },
    },
    linkageTerms,
    metadata: [
      ...metadata,
      { name: "note", type: "other", role: "payload", isPayload: true },
    ],
  });
  saveKeyFile(path.join(cwd, ".alcove.key"), { sharedSecret: SECRET });
  const run = startCli({
    args: ["exchange", "in.csv", "out", "--event-stream"],
    cwd,
    env,
    timeoutMs: RUN_BUDGET_MS,
    // The spawned process is then the CLI itself, which the signals reach.
    eventStream: true,
  });
  running.push(run);
  return run;
}

const recordsOf = (party: Party): string[] => {
  const out = path.join(work, party, "out");
  return fs.existsSync(out)
    ? fs
        .readdirSync(out)
        .filter((name) => /^alcove-record-[^.]+\.json$/.test(name))
    : [];
};

function expectRecordOfTheNote(
  party: Party,
  stderr: string,
  said: string,
): void {
  const records = recordsOf(party);
  expect(records, said).toHaveLength(1);
  expect(
    parseExchangeRecord(
      JSON.parse(
        fs.readFileSync(path.join(work, party, "out", records[0]), "utf8"),
      ),
    ).governance.payloadSent,
  ).toEqual([{ name: "note" }]);
  expect(stderr, said).toContain("exchange record written for the run");
  expect(stderr, said).not.toContain("no exchange record is needed");
}

const isMessage = (destination: string): boolean =>
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}-\d+\.json$/.test(
    path.posix.basename(destination),
  );

test.each([
  ["the partner stops its run", "first", 76],
  ["the partner stops its run", "second", 76],
  ["a person stops it", "first", 130],
  ["a person stops it", "second", 130],
] as const)(
  "a run whose rename is not answered when %s leaves a record (the %s to send)",
  async (cut, turn, exitCode) => {
    const runs = { usera: start("usera"), userb: start("userb") };
    const aboutToSend = (party: Party): boolean =>
      runs[party].stderrSoFar().includes("about to send data to the partner");
    const stop = async (party: Party): Promise<void> => {
      runs[party].signal("SIGINT");
      await waitFor(
        () => runs[party].stderrSoFar().includes("caught SIGINT, stopping"),
        { timeoutMs: 20_000, what: "the stopped run's line" },
      );
    };
    let sender: Party | undefined;
    server.inject.beforeRename = async ({ username, destination }) => {
      const party = username as Party;
      if (sender !== undefined || !isMessage(destination)) return "answered";
      // A run writes its line before it sends the request that follows it, so
      // two turns of the event loop read the line of a request in hand.
      await nextLoopTurn();
      await nextLoopTurn();
      if (!aboutToSend(party)) return "answered";
      if (turn === "second" && !aboutToSend(partnerOf(party)))
        return "answered";
      sender = party;
      // Before the rename, so that the partner has not finished by then.
      if (cut === "the partner stops its run") await stop(partnerOf(party));
      else setTimeout(() => void stop(party).catch(() => {}), 200);
      return "unanswered";
    };

    const [a, b] = await Promise.all([
      runs.usera.finished,
      runs.userb.finished,
    ]);
    const said = `${describeCliRun("usera", a)}\n${describeCliRun("userb", b)}`;
    expect(sender, said).toBeDefined();
    const ended = sender === "usera" ? a : b;
    expect(ended.exitCode, said).toBe(exitCode);
    expectRecordOfTheNote(sender!, ended.stderr, said);
  },
  CASE_TIMEOUT_MS,
);

test(
  "a run a person stops waits for a record that takes longer than its close",
  async () => {
    const slow = slowRecordBuild(SLOW_RECORD_MS);
    const runs = { usera: start("usera", slow), userb: start("userb", slow) };
    let sender: Party | undefined;
    server.inject.beforeRename = async ({ username, destination }) => {
      if (sender !== undefined || !isMessage(destination)) return "answered";
      await nextLoopTurn();
      await nextLoopTurn();
      const party = username as Party;
      if (!runs[party].stderrSoFar().includes("about to send data"))
        return "answered";
      sender = party;
      setTimeout(() => runs[party].signal("SIGINT"), 200);
      return "unanswered";
    };

    await waitFor(() => sender !== undefined, {
      timeoutMs: RUN_BUDGET_MS,
      what: "the rename that is not answered",
    });
    const ended = await runs[sender!].finished;
    const said = describeCliRun(sender!, ended);
    expect(ended.exitCode, said).toBe(130);
    expectRecordOfTheNote(sender!, ended.stderr, said);
    expect(ended.stderr, said).toContain(RECORD_WAIT_NOTICE);
  },
  CASE_TIMEOUT_MS,
);

test.each([
  ["is in place", false],
  ["has been taken from there", true],
] as const)(
  "a run whose repeated rename is refused leaves a record where the file %s",
  async (_where, taken) => {
    const runs = { usera: start("usera"), userb: start("userb") };
    let sender: Party | undefined;
    let torn: string | undefined;
    server.inject.beforeRename = async ({ username, destination }) => {
      if (destination === torn) return PERMISSION_DENIED;
      if (torn !== undefined || !isMessage(destination)) return "answered";
      await nextLoopTurn();
      await nextLoopTurn();
      const party = username as Party;
      if (!runs[party].stderrSoFar().includes("about to send data"))
        return "answered";
      sender = party;
      torn = destination;
      const { renameTear } = server.sessionControls;
      renameTear.consumeDestinationAtTear = taken;
      renameTear.tearAfterRenameLands = true;
      return "answered";
    };

    await waitFor(() => sender !== undefined, {
      timeoutMs: RUN_BUDGET_MS,
      what: "the rename that is cut off",
    });
    const ended = await runs[sender!].finished;
    expectRecordOfTheNote(
      sender!,
      ended.stderr,
      describeCliRun(sender!, ended),
    );
  },
  CASE_TIMEOUT_MS,
);
