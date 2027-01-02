import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, expect, test } from "vitest";

import { cliEntry, startCli } from "@alcove/testkit/cliParty";
import { parseExchangeRecord } from "@alcove/records/exchangeRecord";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { waitFor } from "@alcove/testkit/waitFor";

import { JobManager } from "@jobs/jobManager";

import { openedConfigurationRun, validIntent } from "../utils/jobFixtures";

import type { CliRun } from "@alcove/testkit/cliParty";

/**
 * A run stopped once in the console as it sends its payload, whose close and
 * record each take longer than the 10 s after which the console kills a run
 * that says nothing (docs/spec/SERVER_JOB_SUBPROCESS.md, Cancellation
 * escalation): the real CLI on both sides, and the console's own limits.
 */

const HELD_MS = 12_000;
const PAYLOAD_BYTES = 300_000;
const CLI_DEADLINE_MS = 120_000;
const LINKAGE_ROW = {
  ssn: "223456789",
  last_name: "SMITH",
  first_name: "JOHN",
  date_of_birth: "19900115",
};

let root: string;
let partner: Promise<CliRun> | undefined;
let manager: JobManager | undefined;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "alcove-console-stop-"));
});

afterEach(async () => {
  await manager?.shutdown();
  await partner;
  rmSync(root, { recursive: true, force: true });
}, CLI_DEADLINE_MS);

/** One party's run of a one-row file that sends its partner `note`. */
function runOf(identity: string, note: string) {
  const row = { ...LINKAGE_ROW, note };
  const columns = Object.keys(row);
  const { linkageTerms, metadata } = prepareForExchange(
    {},
    identity,
    [row],
    columns,
  );
  return validIntent({
    linkageTerms,
    metadata: [
      ...metadata.filter(({ name }) => name !== "note"),
      { name: "note", type: "other", role: "payload", isPayload: true },
    ],
    inputCsv: `${columns.join(",")}\n${Object.values(row).join(",")}\n`,
    options: { pollIntervalMs: 20, inactivityTimeoutMs: 60_000 },
  });
}

test("a run stopped once as it sends leaves its exchange record, though its close takes longer than 10 s", async () => {
  const sharedFolder = path.join(root, "drop");
  const partnerFolder = path.join(root, "partner");
  const consoleFolder = path.join(root, "console");
  const heldFile = path.join(root, "held");
  mkdirSync(sharedFolder);
  const partnerRun = runOf("partner", "small");
  openedConfigurationRun(partnerFolder, partnerRun, { sharedFolder });
  writeFileSync(path.join(partnerFolder, "in.csv"), partnerRun.inputCsv!);
  partner = startCli({
    args: ["exchange", "in.csv", "out/"],
    cwd: partnerFolder,
    timeoutMs: CLI_DEADLINE_MS,
  });

  manager = new JobManager({
    dataRoot: consoleFolder,
    binaryPath: fileURLToPath(
      new URL("../utils/heldSendCli.mjs", import.meta.url),
    ),
    childEnv: {
      ALCOVE_CLI_ENTRY: cliEntry,
      HELD_SEND_FILE: heldFile,
      HELD_SEND_MIN_BYTES: String(PAYLOAD_BYTES / 2),
      HELD_MS: String(HELD_MS),
    },
  });
  const id = await manager.createJob(
    openedConfigurationRun(
      consoleFolder,
      runOf("console", randomBytes(PAYLOAD_BYTES / 2).toString("hex")),
      { sharedFolder },
    ),
  );
  const record = manager.getJob(id)!;
  await waitFor(() => existsSync(heldFile) || record.terminal !== null, {
    timeoutMs: CLI_DEADLINE_MS,
    message: "the console's run did not reach its send",
  });
  expect(record.terminal, JSON.stringify(record.events.slice(-2))).toBeNull();

  const stoppedAt = Date.now();
  manager.cancelJob(record);
  await waitFor(() => record.terminal !== null, {
    timeoutMs: CLI_DEADLINE_MS,
    message: "the stopped run did not end",
  });

  expect(record.terminal).toEqual({
    outcome: "cancelled",
    exitCode: 130,
    signal: null,
  });
  expect(Date.now() - stoppedAt).toBeGreaterThan(10_000);
  expect(
    record.events.filter(({ event }) => event.type === "finishingRecord"),
  ).toHaveLength(1);
  const records = readdirSync(record.workdir).filter((name) =>
    /^alcove-record-.*Z\.json$/.test(name),
  );
  expect(records).toHaveLength(1);
  expect(
    parseExchangeRecord(
      JSON.parse(readFileSync(path.join(record.workdir, records[0]), "utf8")),
    ).governance.payloadSent,
  ).toEqual([{ name: "note" }]);
});
