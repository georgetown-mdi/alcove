import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { REFUSED_LOOPBACK_PORT } from "@alcove/testkit/refusedPort";

import { saveConfig } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";
import { RECORD_WAIT_NOTICE } from "../../../src/unfinishedRun";
import { describeCliRun, slowRecordBuild, startCli } from "../../cliProcess";
import { startBrokerProcess } from "../../signaling/brokerProcess";
import { waitFor } from "../../support";

import type { RunningCli } from "../../cliProcess";

/**
 * A run stopped once over a direct connection waits for its exchange record
 * (docs/spec/EXCHANGE_RECORD.md, A run that is stopped): two real `alcove`
 * processes whose records take longer to build than the connection to close.
 */

const RUN_BUDGET_MS = 100_000;
const CASE_TIMEOUT_MS = 120_000;
const SLOW_RECORD_MS = 8_000;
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

type Party = "inviter" | "acceptor";

let work: string;
let broker: Awaited<ReturnType<typeof startBrokerProcess>>;
const running: RunningCli[] = [];

beforeEach(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-stopped-direct-"));
  broker = await startBrokerProcess();
}, 60_000);

afterEach(async () => {
  await Promise.all(running.splice(0).map((run) => run.kill()));
  await broker.stop();
  fs.rmSync(work, { recursive: true, force: true });
}, 60_000);

function start(party: Party, secret: string): RunningCli {
  const cwd = path.join(work, party);
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, "in.csv"), INPUT_CSV);
  const { linkageTerms, metadata } = prepareForExchange(
    {},
    party,
    ROWS,
    FIELDS,
  );
  saveConfig(path.join(cwd, "alcove.yaml"), {
    connection: {
      channel: "webrtc",
      server: {
        host: "127.0.0.1",
        port: broker.port,
        path: "/api",
        secure: false,
      },
      role: party,
      stun: [`stun:127.0.0.1:${REFUSED_LOOPBACK_PORT}`],
    },
    linkageTerms,
    metadata: [
      ...metadata,
      { name: "note", type: "other", role: "payload", isPayload: true },
    ],
  });
  saveKeyFile(path.join(cwd, ".alcove.key"), { sharedSecret: secret });
  const run = startCli({
    args: ["exchange", "in.csv", "out", "--event-stream"],
    cwd,
    env: slowRecordBuild(SLOW_RECORD_MS),
    timeoutMs: RUN_BUDGET_MS,
    // The spawned process is then the CLI itself, which the signal reaches.
    eventStream: true,
  });
  running.push(run);
  return run;
}

test.each([
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const)(
  "a run stopped once with %s exits after its record is written",
  async (signal, exitCode) => {
    const secret = generateSharedSecret();
    const runs = {
      inviter: start("inviter", secret),
      acceptor: start("acceptor", secret),
    };
    const aboutToSend = (party: Party): boolean =>
      runs[party].stderrSoFar().includes("about to send data to the partner");
    await waitFor(() => aboutToSend("inviter") || aboutToSend("acceptor"), {
      timeoutMs: RUN_BUDGET_MS,
      what: "a payload send",
    });
    const sender: Party = aboutToSend("inviter") ? "inviter" : "acceptor";
    await new Promise((resolve) => setTimeout(resolve, 200));
    runs[sender].signal(signal);
    const ended = await runs[sender].finished;
    const said = describeCliRun(sender, ended);
    expect(ended.exitCode, said).toBe(exitCode);
    expect(ended.stderr, said).toContain("exchange record written for the run");
    expect(ended.stderr, said).toContain(RECORD_WAIT_NOTICE);
    expect(
      fs
        .readdirSync(path.join(work, sender, "out"))
        .filter((name) => /^alcove-record-[^.]+\.json$/.test(name)),
    ).toHaveLength(1);
  },
  CASE_TIMEOUT_MS,
);
