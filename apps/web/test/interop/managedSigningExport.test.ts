import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { FINGERPRINT_REGEX } from "@alcove/core/config/signing";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

import { composeManagedCronExport } from "@psi/managed/managedCronExport";
import { createSigningIdentity } from "@psi/signingIdentityStore";
import { importManagedCommandLinePair } from "@psi/managed/managedExchangeImport";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import {
  expectCliSucceeded,
  fillInConnection,
  fillInFileDropConnection,
  invitationFrom,
  pairsFromResultCsv,
  resultFileIn,
  startCli,
} from "@alcove/testkit/cliParty";

import { createFakeIndexedDb } from "../utils/fakeIndexedDb";

import type { CliRun } from "@alcove/testkit/cliParty";

/**
 * A command-line exchange that signs, imported into this browser with its key
 * file and a signing identity the browser made, then exported back to the
 * command line: the exported alcove.yaml names the identity file under the
 * name the browser offered it, and the real `alcove exchange` runs it against
 * a signing partner once the operator saves that file beside it, refusing it
 * before contacting anyone while the file is absent.
 *
 * A record this app runs is a webrtc exchange, which needs a signaling server
 * this suite does not stand up, so the exported file's connection is replaced
 * with a shared folder's before it runs, as managedScheduledExport.test.ts
 * does. The signing block the export wrote is left as it is.
 */

const PARTNER_CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "111223333,bob,smith,1990-01-02\n" +
  "222334444,carol,jones,1985-11-30\n" +
  "333445555,dave,lee,1979-04-02\n";

const OWN_CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "444556666,erin,park,1970-07-07\n" +
  "111223333,bob,smith,1990-01-02\n" +
  "222334444,carol,jones,1985-11-30\n";

const OWN_PAIRS: Array<[number, number]> = [
  [1, 0],
  [2, 1],
];

const PARTNER_IDENTITY = "Agency A, a@agency-a.example";
const OWN_IDENTITY = "Agency B, b@agency-b.example";

const POLL_INTERVAL_MS = 20;
const PEER_TIMEOUT_MS = 60_000;
const CLI_DEADLINE_MS = 150_000;

interface Workspace {
  root: string;
  dropDir: string;
  partnerDir: string;
  partnerIdentityFile: string;
  /** Where the partnership is accepted on the command line before import. */
  acceptDir: string;
  /** The folder on the scheduling machine the operator saves the files to. */
  scheduleDir: string;
}

let workspace: Workspace;

beforeEach(() => {
  const root = mkdtempSync(path.join(tmpdir(), "alcove-managed-signing-"));
  workspace = {
    root,
    dropDir: path.join(root, "drop"),
    partnerDir: path.join(root, "partner"),
    partnerIdentityFile: path.join(root, "partner-identity", "identity.json"),
    acceptDir: path.join(root, "accept"),
    scheduleDir: path.join(root, "scheduled"),
  };
  for (const dir of [
    workspace.dropDir,
    workspace.partnerDir,
    path.dirname(workspace.partnerIdentityFile),
    workspace.acceptDir,
    workspace.scheduleDir,
  ])
    mkdirSync(dir);
  writeFileSync(path.join(workspace.partnerDir, "input.csv"), PARTNER_CSV);
  writeFileSync(path.join(workspace.acceptDir, "input.csv"), OWN_CSV);
  vi.stubGlobal("indexedDB", createFakeIndexedDb().factory);
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(workspace.root, { recursive: true, force: true });
});

async function cli(
  args: Array<string>,
  cwd: string,
  what: string,
): Promise<CliRun> {
  const run = await startCli({ args, cwd, timeoutMs: CLI_DEADLINE_MS });
  expectCliSucceeded(run, what);
  return run;
}

/** Set the `signing` block of the configuration at `configPath`. */
function setSigning(configPath: string, signing: Record<string, string>): void {
  const config = parseSensitiveYaml(
    readFileSync(configPath, "utf8"),
    "CLI configuration",
  ) as Record<string, unknown>;
  config.signing = signing;
  writeFileSync(configPath, stringifyYaml(config));
}

describe("a signing exchange exported from this browser to the command line", () => {
  test("runs against a signing partner with the identity file saved beside it, and not without it", async () => {
    const fingerprintRun = await cli(
      [
        "identity",
        "fingerprint",
        "--identity-file",
        workspace.partnerIdentityFile,
        "--identity",
        PARTNER_IDENTITY,
      ],
      workspace.partnerDir,
      "identity fingerprint",
    );
    const partnerFingerprint = fingerprintRun.output
      .split("\n")
      .map((line) => line.trim())
      .find((line) => FINGERPRINT_REGEX.test(line));
    if (partnerFingerprint === undefined)
      throw new Error(`no fingerprint printed\n${fingerprintRun.output}`);

    const invite = await cli(
      ["invite", "--identity", PARTNER_IDENTITY, "input.csv"],
      workspace.partnerDir,
      "invite",
    );
    await cli(
      [
        "accept",
        "--identity",
        OWN_IDENTITY,
        "--consent-to-terms",
        invitationFrom(invite),
        "input.csv",
      ],
      workspace.acceptDir,
      "accept",
    );

    // The browser makes its identity, offering its file once, and the
    // operator imports the accepted configuration with its key file, the
    // configuration pinning the partner's certificate.
    const { identity, file } = await createSigningIdentity(OWN_IDENTITY);
    const offeredFile = file.contents();
    file.discard();
    const acceptedConfig = path.join(workspace.acceptDir, "alcove.yaml");
    fillInConnection(
      acceptedConfig,
      [
        "connection:",
        "  channel: webrtc",
        "  role: acceptor",
        "  server:",
        "    host: signaling.example.org",
      ].join("\n"),
    );
    setSigning(acceptedConfig, {
      mode: "certificate",
      partner_fingerprint: partnerFingerprint,
    });
    const { record } = await importManagedCommandLinePair(
      readFileSync(acceptedConfig, "utf8"),
      readFileSync(path.join(workspace.acceptDir, ".alcove.key"), "utf8"),
      undefined,
      { signingIdentity: identity.fingerprint },
    );

    const exported = composeManagedCronExport(
      runnableManagedExchangeOrRefuse(record),
    );
    expect(exported.signingIdentityFile).toEqual({
      path: file.fileName,
      from: "browser",
      fingerprint: identity.fingerprint,
    });
    const scheduledConfig = path.join(
      workspace.scheduleDir,
      exported.config.fileName,
    );
    writeFileSync(scheduledConfig, exported.config.text);
    writeFileSync(
      path.join(workspace.scheduleDir, exported.key.fileName),
      exported.key.text,
      { mode: 0o600 },
    );
    copyFileSync(
      path.join(workspace.acceptDir, "input.csv"),
      path.join(workspace.scheduleDir, "input.csv"),
    );
    const connection = {
      dropDir: workspace.dropDir,
      pollIntervalMs: POLL_INTERVAL_MS,
      peerTimeoutMs: PEER_TIMEOUT_MS,
    };
    fillInFileDropConnection({ configPath: scheduledConfig, ...connection });
    expect(
      parseSensitiveYaml(readFileSync(scheduledConfig, "utf8"), "export"),
    ).toMatchObject({
      signing: {
        mode: "certificate",
        identity_file: file.fileName,
        partner_fingerprint: partnerFingerprint,
      },
    });

    // Without the identity file the run stops before it contacts anyone.
    const absent = await startCli({
      args: ["exchange", "input.csv", "./"],
      cwd: workspace.scheduleDir,
      timeoutMs: CLI_DEADLINE_MS,
    });
    expect(absent.exitCode, absent.output).toBe(64);
    expect(absent.timedOut).toBe(false);
    expect(absent.output).toContain(file.fileName);
    expect(readdirSync(workspace.dropDir)).toEqual([]);

    // The operator saves the file the browser offered under the exported name.
    const savedIdentity = path.join(workspace.scheduleDir, file.fileName);
    writeFileSync(savedIdentity, offeredFile, { mode: 0o600 });
    chmodSync(savedIdentity, 0o600);

    const partnerConfig = path.join(workspace.partnerDir, "alcove.yaml");
    fillInFileDropConnection({ configPath: partnerConfig, ...connection });
    setSigning(partnerConfig, {
      mode: "certificate",
      identity_file: workspace.partnerIdentityFile,
      partner_fingerprint: identity.fingerprint,
    });
    const [partnerRun, scheduledRun] = await Promise.all([
      startCli({
        args: ["exchange", "input.csv", "out/"],
        cwd: workspace.partnerDir,
        timeoutMs: CLI_DEADLINE_MS,
      }),
      startCli({
        args: ["exchange", "input.csv", "./"],
        cwd: workspace.scheduleDir,
        timeoutMs: CLI_DEADLINE_MS,
      }),
    ]);
    expectCliSucceeded(partnerRun, "exchange (partner)");
    expectCliSucceeded(scheduledRun, "exchange (exported)");

    const result = resultFileIn(workspace.scheduleDir);
    expect(pairsFromResultCsv(result)).toEqual(OWN_PAIRS);
    const sibling = (prefix: string): string =>
      path.join(
        workspace.scheduleDir,
        path
          .basename(result)
          .replace(/^alcove-results-/, prefix)
          .replace(/\.csv$/, ".json"),
      );
    const verified = await cli(
      [
        "receipt",
        "verify",
        sibling("alcove-record-"),
        "input.csv",
        result,
        "--signed-record",
        sibling("alcove-receipt-"),
        "--config-file",
        scheduledConfig,
      ],
      workspace.scheduleDir,
      "receipt verify",
    );
    expect(verified.output).toContain("SIGNED RECEIPT VERIFIED");
  });
});
