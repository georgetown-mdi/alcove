import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, expect, test } from "vitest";

import { assembleExchangeSpec } from "@alcove/exchange-file/exchangeFile";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  SFTP_PRIVATE_KEY_PLACEHOLDER,
  composeManagedCronExport,
} from "@psi/managed/managedCronExport";
import { buildManagedExchangeRecord } from "@psi/managed/managedRecordBuild";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";
import { spawnExchangeJob } from "@jobs/cliDriver";

import { cliEntry } from "@alcove/testkit/cliParty";

import type { JobTerminalState } from "@jobs/cliDriver";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

/**
 * The command-line export of an exchange that runs over SFTP from this
 * browser, run by the real `alcove exchange`: a browser-saved exchange's file
 * names the credential placeholder, which the command line refuses before it
 * connects, naming the field; a pair-imported exchange's file keeps its own
 * `@path` credential and loads, reaching the connect (refused, as nothing
 * listens). Both carry `sftp_relay`, which the command line reads and does
 * not dial.
 */

const CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "111223334,bob,smith,1990-01-02\n";

let workdir: string;

beforeEach(() => {
  workdir = mkdtempSync(path.join(tmpdir(), "alcove-sftp-export-"));
  writeFileSync(path.join(workdir, "input.csv"), CSV);
  writeFileSync(path.join(workdir, "sftp-password.txt"), "not-a-secret\n");
});

afterEach(() => {
  rmSync(workdir, { recursive: true, force: true });
});

/** An SFTP exchange this browser runs, its server unreachable (port 1 on
 * the loopback address refuses at once), with `credential` in its
 * configuration where given. */
function exported(credential: Partial<SFTPConnectionConfig["server"]>) {
  const record = runnableManagedExchangeOrRefuse(
    buildManagedExchangeRecord({
      label: "Riverbend over SFTP",
      exchangeFile: assembleExchangeSpec({
        connection: {
          channel: "sftp",
          server: {
            host: "127.0.0.1",
            port: 1,
            username: "riverbend",
            hostKeyFingerprint: `SHA256:${"k".repeat(43)}`,
            ...credential,
          },
        },
        linkageTerms: getDefaultLinkageTerms(
          "County Health Dept",
          inferMetadata(
            ["ssn", "first_name", "last_name", "date_of_birth"],
            [],
          ),
        ),
      }),
      side: "inviter",
      sharedSecret: generateSharedSecret(),
      sftpRelayUrl: "wss://relay.example.org/sftp",
    }),
  );
  return composeManagedCronExport(record);
}

interface DrivenRun {
  events: Array<RelayEvent>;
  terminal: JobTerminalState;
}

function driveExchange(config: string, key: string): Promise<DrivenRun> {
  const configPath = path.join(workdir, "alcove.yaml");
  const keyPath = path.join(workdir, ".alcove.key");
  writeFileSync(configPath, config);
  writeFileSync(keyPath, key, { mode: 0o600 });
  const events: Array<RelayEvent> = [];
  return new Promise((resolve) => {
    spawnExchangeJob({
      binaryPath: cliEntry,
      configPath,
      keyPath,
      inputPath: path.join(workdir, "input.csv"),
      workdir,
      eventStream: true,
      runControls: { sweepExchangeFiles: false, logFilePath: undefined },
      handlers: {
        onEvent: (event) => events.push(event),
        onDegraded: () => {},
        onTerminal: (terminal) => resolve({ events, terminal }),
      },
    });
  });
}

test("a browser-saved exchange's file is refused at load, naming the placeholder's field", async () => {
  const files = exported({});
  expect(files.config.text).toContain("sftp_relay:");
  expect(files.config.text).toContain(SFTP_PRIVATE_KEY_PLACEHOLDER);

  const run = await driveExchange(files.config.text, files.key.text);

  expect(run.terminal).toMatchObject({ outcome: "failed", exitCode: 64 });
  const terminal = run.events.at(-1);
  expect(terminal).toMatchObject({ type: "error" });
  expect(String(terminal?.message)).toContain("connection.server.private_key");
});

test("a pair-imported exchange's file keeps its credential reference and loads", async () => {
  const files = exported({ password: "@./sftp-password.txt" });
  expect(files.config.text).toContain("sftp_relay:");
  expect(files.config.text).not.toContain(SFTP_PRIVATE_KEY_PLACEHOLDER);

  const run = await driveExchange(files.config.text, files.key.text);

  expect(run.terminal).toMatchObject({ outcome: "failed" });
  const terminal = run.events.at(-1);
  expect(terminal).toMatchObject({ type: "error" });
  expect(String(terminal?.message)).toContain("ECONNREFUSED");
}, 60_000);
