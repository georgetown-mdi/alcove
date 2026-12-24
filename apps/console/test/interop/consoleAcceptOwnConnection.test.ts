import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";

import {
  cliEntry,
  expectCliSucceeded,
  fillInConnection,
  fillInFileDropConnection,
  invitationFrom,
  pairsFromResultCsv,
  resultFileIn,
  startCli,
} from "@alcove/testkit/cliParty";

import {
  TEST_HOST_KEY_FINGERPRINT,
  awaitJobSucceeded,
  validFiledropAcceptanceIntent,
  validLinkageTerms,
  validSftpAcceptanceIntent,
} from "../utils/jobFixtures";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";

/**
 * A console acceptance runs the online form of the real `alcove accept` on
 * the connection the console holds, whatever the invitation names: here an
 * invitation naming an SFTP server, accepted onto the console's shared
 * folder, links against a real Alcove partner running on that same folder;
 * and an invitation naming a shared folder, accepted onto the console's SFTP
 * connection, leaves an `alcove.yaml` naming that connection and its
 * host-key pin; one naming a directory pair on the console's own SFTP server
 * leaves the console's one directory.
 */

// Two rows in common at different offsets on each side, so a party reading
// its own table back cannot pass by symmetry.
const PARTNER_CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "111223333,bob,smith,1990-01-02\n" +
  "222334444,carol,jones,1985-11-30\n" +
  "333445555,dave,lee,1979-04-02\n";

const CONSOLE_CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "444556666,erin,park,1970-07-07\n" +
  "111223333,bob,smith,1990-01-02\n" +
  "222334444,carol,jones,1985-11-30\n";

const PARTNER_IDENTITY = "Agency A, a@agency-a.example";

const PARTNER_PAIRS: Array<[number, number]> = [
  [0, 1],
  [1, 2],
];
const CONSOLE_PAIRS: Array<[number, number]> = [
  [1, 0],
  [2, 1],
];

// A local directory answers in microseconds, so the poll interval is what
// keeps the rounds moving rather than a production cadence.
const POLL_INTERVAL_MS = 20;
const PEER_TIMEOUT_MS = 60_000;
const CLI_DEADLINE_MS = 150_000;
const JOB_DEADLINE_MS = 150_000;

interface Workspace {
  root: string;
  dropDir: string;
  partnerDir: string;
  dataRoot: string;
  inputs: string;
}

let workspace: Workspace;
const managers: Array<JobManager> = [];

beforeEach(() => {
  const root = mkdtempSync(path.join(tmpdir(), "alcove-console-accept-"));
  workspace = {
    root,
    dropDir: path.join(root, "drop"),
    partnerDir: path.join(root, "partner"),
    dataRoot: path.join(root, "console"),
    inputs: path.join(root, "inputs"),
  };
  for (const dir of Object.values(workspace).slice(1)) mkdirSync(dir);
  writeFileSync(path.join(workspace.partnerDir, "input.csv"), PARTNER_CSV);
  writeFileSync(path.join(workspace.inputs, "input.csv"), CONSOLE_CSV);
});

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdown();
  rmSync(workspace.root, { recursive: true, force: true });
});

/** The partner's offline invitation from a configuration `alcove init`
 * wrote for `url`, its connection block replaced by `connection` and its
 * text edited by `edit` where given. */
async function partnerInvitation(
  url: string,
  connection?: string,
  edit?: (config: string) => string,
): Promise<string> {
  expectCliSucceeded(
    await startCli({
      args: ["init", "--identity", PARTNER_IDENTITY, url, "input.csv"],
      cwd: workspace.partnerDir,
      timeoutMs: CLI_DEADLINE_MS,
    }),
    "init",
  );
  if (connection !== undefined)
    fillInConnection(
      path.join(workspace.partnerDir, JOB_FILE_NAMES.config),
      connection,
    );
  if (edit !== undefined) {
    const configPath = path.join(workspace.partnerDir, JOB_FILE_NAMES.config);
    writeFileSync(configPath, edit(readFileSync(configPath, "utf8")));
  }
  const invite = await startCli({
    args: ["invite", "input.csv"],
    cwd: workspace.partnerDir,
    timeoutMs: CLI_DEADLINE_MS,
  });
  expectCliSucceeded(invite, "invite");
  return invitationFrom(invite);
}

/** The connection block of the console's accepted `alcove.yaml`. */
/** The reference `manager` holds `invitation` under once the real
 * `alcove accept --review-only` has reviewed it, as the start page has it
 * reviewed. */
async function reviewedReference(
  manager: JobManager,
  invitation: string,
): Promise<string> {
  const review = await manager.reviewInvitation({
    kind: "pasted",
    invitation,
  });
  if (review.kind !== "answer" || review.answer.status !== "read")
    throw new Error(`the CLI did not review the invitation: ${review.kind}`);
  return review.answer.invitationReference;
}

function acceptedConnection(): Record<string, unknown> {
  const config = parseSensitiveYaml(
    readFileSync(path.join(workspace.dataRoot, JOB_FILE_NAMES.config), "utf8"),
    "accepted configuration",
  ) as { connection: Record<string, unknown> };
  return config.connection;
}

describe("a console acceptance on its own connection, through the real alcove", () => {
  test("an invitation naming an SFTP server, accepted onto the console's shared folder, links against a partner on that folder", async () => {
    const invitation = await partnerInvitation("sftp://partner.sftp.test/drop");
    fillInFileDropConnection({
      configPath: path.join(workspace.partnerDir, JOB_FILE_NAMES.config),
      dropDir: workspace.dropDir,
      pollIntervalMs: POLL_INTERVAL_MS,
      peerTimeoutMs: PEER_TIMEOUT_MS,
    });
    const manager = new JobManager({
      dataRoot: workspace.dataRoot,
      binaryPath: cliEntry,
      jobInputDir: workspace.inputs,
      jobRendezvousDir: workspace.dropDir,
    });
    managers.push(manager);

    const id = await manager.createJob(
      validFiledropAcceptanceIntent({
        invitationReference: await reviewedReference(manager, invitation),
        inputFile: { name: "input.csv" },
        options: {
          pollIntervalMs: POLL_INTERVAL_MS,
          peerTimeoutMs: PEER_TIMEOUT_MS,
        },
      }),
    );
    expect(acceptedConnection()).toMatchObject({
      channel: "filedrop",
      path: workspace.dropDir,
    });
    const partner = startCli({
      args: ["exchange", "input.csv", "out/"],
      cwd: workspace.partnerDir,
      timeoutMs: CLI_DEADLINE_MS,
    });

    await awaitJobSucceeded(manager, id, JOB_DEADLINE_MS);
    expectCliSucceeded(await partner, "exchange");
    expect(pairsFromResultCsv(manager.getJobView(id)!.outputPath!)).toEqual(
      CONSOLE_PAIRS,
    );
    expect(
      pairsFromResultCsv(resultFileIn(path.join(workspace.partnerDir, "out"))),
    ).toEqual(PARTNER_PAIRS);
  });

  test("an invitation matching on a common ID is accepted with the type set on screen, and links", async () => {
    writeFileSync(
      path.join(workspace.partnerDir, "input.csv"),
      "CIN,last_name\nab-12,jones\n0099x,lee\nzz1,kim\n",
    );
    // No column name here gives the type.
    writeFileSync(
      path.join(workspace.inputs, "input.csv"),
      "member_no,last_name\nQQ7,park\nAB12,jones\n0099 X,lee\n",
    );
    const linkageFields: LinkageTerms["linkageFields"] = [
      { name: "plan code", type: "common_id" },
      { name: "last_name", type: "last_name" },
    ];
    const invitation = await partnerInvitation(
      "sftp://partner.sftp.test/drop",
      undefined,
      (config) =>
        config
          .replace(
            /^ {2}linkage_fields: \[\]$/m,
            "  linkage_fields:\n" +
              linkageFields
                .map(
                  ({ name, type }) =>
                    `    - { name: ${name}, type: ${type} }\n`,
                )
                .join(""),
          )
          .replace(
            /^ {2}linkage_keys: \[\]$/m,
            "  linkage_keys:\n" +
              "    - name: plan code and last name\n" +
              "      elements: [{ field: plan code }, { field: last_name }]",
          )
          .replace(/^standardization: \[\]$/m, ""),
    );
    fillInFileDropConnection({
      configPath: path.join(workspace.partnerDir, JOB_FILE_NAMES.config),
      dropDir: workspace.dropDir,
      pollIntervalMs: POLL_INTERVAL_MS,
      peerTimeoutMs: PEER_TIMEOUT_MS,
    });
    const manager = new JobManager({
      dataRoot: workspace.dataRoot,
      binaryPath: cliEntry,
      jobInputDir: workspace.inputs,
      jobRendezvousDir: workspace.dropDir,
    });
    managers.push(manager);

    const metadata: Metadata = [
      {
        name: "member_no",
        type: "common_id",
        role: "linkage",
        isPayload: false,
      },
      {
        name: "last_name",
        type: "last_name",
        role: "linkage",
        isPayload: false,
      },
    ];
    const id = await manager.createJob(
      validFiledropAcceptanceIntent({
        invitationReference: await reviewedReference(manager, invitation),
        inputFile: { name: "input.csv" },
        metadata,
        standardization: getDefaultStandardization(metadata, {
          ...validLinkageTerms(),
          linkageFields,
        }),
        options: {
          pollIntervalMs: POLL_INTERVAL_MS,
          peerTimeoutMs: PEER_TIMEOUT_MS,
        },
      }),
    );
    const partner = startCli({
      args: ["exchange", "input.csv", "out/"],
      cwd: workspace.partnerDir,
      timeoutMs: CLI_DEADLINE_MS,
    });

    await awaitJobSucceeded(manager, id, JOB_DEADLINE_MS);
    expectCliSucceeded(await partner, "exchange");
    expect(pairsFromResultCsv(manager.getJobView(id)!.outputPath!)).toEqual(
      CONSOLE_PAIRS,
    );
  });

  test("an invitation naming a shared folder, accepted onto the console's SFTP connection, writes that connection and its host-key pin", async () => {
    const invitation = await partnerInvitation(
      pathToFileURL(path.join(workspace.root, "partner-drop")).href,
    );
    const credentialScratchDir = path.join(workspace.root, "credentials");
    mkdirSync(credentialScratchDir, { mode: 0o700 });
    const manager = new JobManager({
      dataRoot: workspace.dataRoot,
      binaryPath: cliEntry,
      jobInputDir: workspace.inputs,
      credentialScratchDir,
    });
    managers.push(manager);
    manager.authorSftpServer({
      host: "127.0.0.1",
      port: 1,
      username: "linkage",
      path: "/exchange",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "raw", value: "s3cret", credType: "password" },
    });

    await manager.createJob(
      validSftpAcceptanceIntent({
        invitationReference: await reviewedReference(manager, invitation),
        inputFile: { name: "input.csv" },
      }),
    );
    const connection = acceptedConnection();
    expect(connection.channel).toBe("sftp");
    expect(connection.server).toMatchObject({
      host: "127.0.0.1",
      port: 1,
      username: "linkage",
      path: "/exchange",
      host_key_fingerprint: TEST_HOST_KEY_FINGERPRINT,
    });
  });

  test("an invitation naming a directory pair on the console's own SFTP server, accepted onto one authored directory, writes that directory", async () => {
    const invitation = await partnerInvitation(
      "sftp://partner@127.0.0.1:1/partner",
      [
        "connection:",
        "  channel: sftp",
        "  server:",
        "    host: 127.0.0.1",
        "    port: 1",
        "    username: partner",
        "    inbound_path: /partner/in",
        "    outbound_path: /partner/out",
        "  options:",
        "    retain_files: true",
        "    lockless_rendezvous: true",
        "    timestamp_in_filename: true",
      ].join("\n"),
    );
    const credentialScratchDir = path.join(workspace.root, "credentials");
    mkdirSync(credentialScratchDir, { mode: 0o700 });
    const manager = new JobManager({
      dataRoot: workspace.dataRoot,
      binaryPath: cliEntry,
      jobInputDir: workspace.inputs,
      credentialScratchDir,
    });
    managers.push(manager);
    manager.authorSftpServer({
      host: "127.0.0.1",
      port: 1,
      username: "linkage",
      path: "/exchange",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "raw", value: "s3cret", credType: "password" },
    });

    await manager.createJob(
      validSftpAcceptanceIntent({
        invitationReference: await reviewedReference(manager, invitation),
        inputFile: { name: "input.csv" },
      }),
    );
    const connection = acceptedConnection();
    expect(connection.server).toMatchObject({
      host: "127.0.0.1",
      port: 1,
      path: "/exchange",
    });
    expect(connection.server).not.toHaveProperty("inbound_path");
    expect(connection.server).not.toHaveProperty("outbound_path");
    expect(connection.options).toMatchObject({ retain_files: true });
  });
});
