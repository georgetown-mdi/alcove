import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

import {
  AcceptanceChoicesRefusedError,
  AcceptanceRefusedError,
  InvitationNotHeldError,
} from "@jobs/jobErrors";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";

import {
  cliEntry,
  expectCliSucceeded,
  fillInConnection,
  fillInFileDropConnection,
  invitationFrom,
  pairsFromResultCsv,
  pairsFromResultText,
  resultFileIn,
  sharedSecretIn,
  startCli,
} from "@alcove/testkit/cliParty";
import {
  findSshd,
  nativeSshdPasswordSupported,
  startNativeSshdServer,
} from "@alcove/testkit/nativeSshd";
import { waitFor } from "@alcove/testkit/waitFor";

import {
  TEST_HOST_KEY_FINGERPRINT,
  awaitJobSucceeded,
  validFiledropAcceptanceIntent,
  validIntent,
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
 * leaves the console's one directory. A connection corrected on the console
 * after a failed run is the one the next run uses.
 *
 * The files the real `alcove accept` wrote stay in the working folder when a
 * run fails or is discarded, and a later create or a restarted console runs
 * over them.
 */

// Two rows in common at different offsets on each side, so a party reading
// its own table back cannot pass by symmetry.
const PARTNER_CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "111223334,bob,smith,1990-01-02\n" +
  "222334445,carol,jones,1985-11-30\n" +
  "333445556,dave,lee,1979-04-02\n";

const CONSOLE_CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "444556667,erin,park,1970-07-07\n" +
  "111223334,bob,smith,1990-01-02\n" +
  "222334445,carol,jones,1985-11-30\n";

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
  return sentInvitation();
}

/** The invitation the partner's `alcove invite` creates over its
 * configuration. */
async function sentInvitation(): Promise<string> {
  const invite = await startCli({
    args: ["invite", "input.csv"],
    cwd: workspace.partnerDir,
    timeoutMs: CLI_DEADLINE_MS,
  });
  expectCliSucceeded(invite, "invite");
  return invitationFrom(invite);
}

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

/** The connection block of the console's accepted `alcove.yaml`. */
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

  // An sshd takes a password only where nativeSshdPasswordSupported says so.
  test.skipIf(!nativeSshdPasswordSupported() || findSshd() === null)(
    "a server, then a password, corrected on the console reach the file, and the next retry signs in and links",
    async () => {
      const server = await startNativeSshdServer({ password: "correct" });
      try {
        const { handle } = server;
        const drop = path.posix.join(handle.remoteRoot, "exchange");
        mkdirSync(path.join(handle.backingDir, "exchange"));
        writeFileSync(
          path.join(workspace.partnerDir, "password"),
          "correct\n",
          { mode: 0o600 },
        );
        const invitation = await partnerInvitation(
          "sftp://partner.sftp.test/drop",
          [
            "connection:",
            "  channel: sftp",
            "  server:",
            `    host: ${handle.host}`,
            `    port: ${handle.port}`,
            `    username: ${handle.usera.username}`,
            '    password: "@password"',
            `    path: ${drop}`,
            `    host_key_fingerprint: ${handle.hostKeyFingerprint}`,
            "  options:",
            `    poll_interval_ms: ${POLL_INTERVAL_MS}`,
            `    peer_timeout_ms: ${PEER_TIMEOUT_MS}`,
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
        const intent = validSftpAcceptanceIntent({
          invitationReference: await reviewedReference(manager, invitation),
          inputFile: { name: "input.csv" },
          options: {
            pollIntervalMs: POLL_INTERVAL_MS,
            peerTimeoutMs: PEER_TIMEOUT_MS,
          },
        });
        const author = (
          port: number,
          hostKeyFingerprint: string,
          value: string,
        ) =>
          manager.authorSftpServer({
            host: handle.host,
            port,
            username: handle.usera.username,
            path: drop,
            hostKeyFingerprint,
            credential: { kind: "raw", value, credType: "password" },
          });
        const failedRun = async () => {
          const id = await manager.createJob(intent);
          await waitFor(() => manager.getJob(id)?.terminal != null, {
            timeoutMs: JOB_DEADLINE_MS,
            message: "the run did not end",
          });
          expect(manager.getJob(id)?.terminal?.outcome).toBe("failed");
          const events = JSON.stringify(manager.getJob(id)?.events);
          await manager.deleteJob(id);
          return events;
        };

        author(1, TEST_HOST_KEY_FINGERPRINT, "wrong");
        expect(await failedRun()).toContain("ECONNREFUSED");
        expect(acceptedConnection().server).toMatchObject({
          port: 1,
          host_key_fingerprint: TEST_HOST_KEY_FINGERPRINT,
        });

        author(handle.port, handle.hostKeyFingerprint, "wrong");
        expect(await failedRun()).toContain("authentication");
        const signedInWrong = acceptedConnection().server;
        expect(signedInWrong).toMatchObject({
          port: handle.port,
          host_key_fingerprint: handle.hostKeyFingerprint,
        });

        author(handle.port, handle.hostKeyFingerprint, "correct");
        const id = await manager.createJob(intent);
        expect(acceptedConnection().server).toEqual({
          ...(signedInWrong as Record<string, unknown>),
          password: expect.stringMatching(/^@/),
        });
        const [credential, record, ...others] =
          readdirSync(credentialScratchDir).sort();
        expect(others).toEqual([]);
        expect(acceptedConnection().server).toMatchObject({
          password: `@${path.join(credentialScratchDir, credential)}`,
        });
        expect(record.startsWith(`${credential}.`)).toBe(true);
        expect(
          readFileSync(path.join(credentialScratchDir, record), "utf8"),
        ).toBe(path.join(workspace.dataRoot, JOB_FILE_NAMES.config));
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
      } finally {
        await server.stop();
      }
    },
  );
});

describe("the files a console acceptance wrote, through the real alcove", () => {
  const OPTIONS = {
    pollIntervalMs: POLL_INTERVAL_MS,
    peerTimeoutMs: PEER_TIMEOUT_MS,
  };
  const FILES = [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key];

  function folderText(name: string): string {
    return readFileSync(path.join(workspace.dataRoot, name), "utf8");
  }

  function filedropConsole(): JobManager {
    const manager = new JobManager({
      dataRoot: workspace.dataRoot,
      binaryPath: cliEntry,
      jobInputDir: workspace.inputs,
      jobRendezvousDir: workspace.dropDir,
    });
    managers.push(manager);
    return manager;
  }

  /** An invitation whose sender can run on the shared folder. */
  async function filedropPartnerInvitation(): Promise<string> {
    const invitation = await partnerInvitation("sftp://partner.sftp.test/drop");
    fillInFileDropConnection({
      configPath: path.join(workspace.partnerDir, JOB_FILE_NAMES.config),
      dropDir: workspace.dropDir,
      pollIntervalMs: POLL_INTERVAL_MS,
      peerTimeoutMs: PEER_TIMEOUT_MS,
    });
    return invitation;
  }

  async function discard(manager: JobManager, id: string): Promise<void> {
    expect(await manager.deleteJob(id)).toBe(true);
    await waitFor(() => manager.occupiedSlotId() === null, {
      timeoutMs: JOB_DEADLINE_MS,
      message: "the discarded run did not end",
    });
  }

  /** The run of the working folder's files once `manager` has opened them. */
  async function openedRun(manager: JobManager): Promise<string> {
    expect(manager.openMountedConfiguration().present).toBe(true);
    const {
      sharedSecret: _secret,
      inputCsv: _csv,
      ...run
    } = validIntent({ inputFile: { name: "input.csv" } });
    return manager.createJob({ ...run, mountedConfigurationOpened: true });
  }

  /** The text of the console's result file, once its run `id` and the
   * partner's have linked. */
  async function linkedResult(
    manager: JobManager,
    id: string,
  ): Promise<string> {
    const partner = startCli({
      args: ["exchange", "input.csv", "out/"],
      cwd: workspace.partnerDir,
      timeoutMs: CLI_DEADLINE_MS,
    });
    await awaitJobSucceeded(manager, id, JOB_DEADLINE_MS);
    expectCliSucceeded(await partner, "exchange");
    return readFileSync(manager.getJobView(id)!.outputPath!, "utf8");
  }

  test("an accept that fails leaves no files, and trying again accepts and links", async () => {
    const invitation = await filedropPartnerInvitation();
    const manager = filedropConsole();
    const intent = validFiledropAcceptanceIntent({
      invitationReference: await reviewedReference(manager, invitation),
      inputFile: { name: "empty.csv" },
      options: OPTIONS,
    });
    writeFileSync(path.join(workspace.inputs, "empty.csv"), "");
    const refusal: unknown = await manager
      .createJob(intent)
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(AcceptanceRefusedError);
    expect((refusal as AcceptanceRefusedError).cliMessage).toContain(
      "empty.csv",
    );
    expect((refusal as AcceptanceRefusedError).filesKept).toEqual([]);
    for (const name of FILES)
      expect(existsSync(path.join(workspace.dataRoot, name))).toBe(false);

    const id = await manager.createJob({
      ...intent,
      inputFile: { name: "input.csv" },
    });
    expect(pairsFromResultText(await linkedResult(manager, id))).toEqual(
      CONSOLE_PAIRS,
    );
  });

  test("the files stay past a run nobody met, a refused choice and a discard, and a changed column and setting reach the next run", async () => {
    writeFileSync(
      path.join(workspace.inputs, "input.csv"),
      "old_ssn,ssn,first_name,last_name,date_of_birth\n" +
        "223111112,444556667,erin,park,1970-07-07\n" +
        "223222223,111223334,bob,smith,1990-01-02\n" +
        "223333334,222334445,carol,jones,1985-11-30\n",
    );
    const columns = (ssnColumn: string) => {
      const metadata: Metadata = [
        ...inferMetadata(["first_name", "last_name", "date_of_birth"], []),
        { name: ssnColumn, type: "ssn", role: "linkage", isPayload: false },
      ];
      return {
        metadata,
        standardization: getDefaultStandardization(
          metadata,
          validLinkageTerms(),
          { dateInputFormat: "YYYY-MM-DD" },
        ),
      };
    };
    const invitation = await filedropPartnerInvitation();
    const manager = filedropConsole();
    const intent = validFiledropAcceptanceIntent({
      invitationReference: await reviewedReference(manager, invitation),
      inputFile: { name: "input.csv" },
      options: OPTIONS,
    });
    const firstChoices = {
      ...columns("old_ssn"),
      retentionDisposition: "Delete after a year",
      options: { ...OPTIONS, peerTimeoutMs: 1000 },
    };

    const missed = await manager.createJob({ ...intent, ...firstChoices });
    const [accepted, key] = FILES.map(folderText);
    await waitFor(() => manager.getJob(missed)?.terminal != null, {
      timeoutMs: JOB_DEADLINE_MS,
      message: "the run did not end",
    });
    expect(manager.getJob(missed)?.terminal?.outcome).toBe("failed");
    expect(FILES.map(folderText)).toEqual([accepted, key]);
    await discard(manager, missed);
    expect(FILES.map(folderText)).toEqual([accepted, key]);

    await expect(
      manager.createJob({
        ...intent,
        options: { ...OPTIONS, peerTimeoutMs: 2500 },
      }),
    ).rejects.toBeInstanceOf(AcceptanceChoicesRefusedError);
    expect(FILES.map(folderText)).toEqual([accepted, key]);

    await discard(
      manager,
      await manager.createJob({
        ...intent,
        ...firstChoices,
        signing: { mode: "certificate" },
        options: { ...OPTIONS, retainFiles: true },
      }),
    );
    expect(acceptedConnection().options).toMatchObject({ retain_files: true });
    expect(folderText(JOB_FILE_NAMES.key)).toBe(key);

    const id = await manager.createJob({
      ...intent,
      ...columns("ssn"),
      identity: "Renamed Org",
      includeOwnColumns: "all",
    });
    const edited = folderText(JOB_FILE_NAMES.config);
    expect(edited).toContain("identity: Renamed Org");
    expect(edited).not.toContain("old_ssn");
    expect(edited).not.toContain("retention_disposition");
    expect(acceptedConnection().options).toEqual({
      poll_interval_ms: POLL_INTERVAL_MS,
      peer_timeout_ms: PEER_TIMEOUT_MS,
    });
    expect((await linkedResult(manager, id)).trim().split("\n")).toEqual([
      "your_row,partner_row,first_name,last_name,date_of_birth,ssn",
      "1,0,bob,smith,1990-01-02,111223334",
      "2,1,carol,jones,1985-11-30,222334445",
    ]);
  });

  test("a console restarted after the accept opens the files and links over them", async () => {
    const invitation = await filedropPartnerInvitation();
    const first = filedropConsole();
    const intent = validFiledropAcceptanceIntent({
      invitationReference: await reviewedReference(first, invitation),
      inputFile: { name: "input.csv" },
      options: OPTIONS,
    });
    await discard(first, await first.createJob(intent));
    await first.shutdown();
    const written = FILES.map(folderText);

    const manager = filedropConsole();
    await expect(manager.createJob(intent)).rejects.toBeInstanceOf(
      InvitationNotHeldError,
    );
    expect(
      await manager.reviewInvitation({ kind: "pasted", invitation }),
    ).toMatchObject({ kind: "refused", reason: "keptConfiguration" });
    expect(FILES.map(folderText)).toEqual(written);

    const id = await openedRun(manager);
    expect(pairsFromResultText(await linkedResult(manager, id))).toEqual(
      CONSOLE_PAIRS,
    );
  });

  test("a run over a kept alcove.yaml, stopped over a setting there, links once the file is corrected, the run discarded and the file opened", async () => {
    const manager = filedropConsole();
    const accept = async (invitation: string) =>
      validFiledropAcceptanceIntent({
        invitationReference: await reviewedReference(manager, invitation),
        inputFile: { name: "input.csv" },
      });
    const earlier = await accept(await filedropPartnerInvitation());
    await discard(manager, await manager.createJob(earlier));
    const keptFileWaits = (peerTimeoutMs: number) =>
      fillInFileDropConnection({
        configPath: path.join(workspace.dataRoot, JOB_FILE_NAMES.config),
        dropDir: workspace.dropDir,
        pollIntervalMs: POLL_INTERVAL_MS,
        peerTimeoutMs,
      });
    keptFileWaits(1000);
    rmSync(path.join(workspace.partnerDir, JOB_FILE_NAMES.key));
    const intent = await accept(await sentInvitation());
    const stopped = await manager.createJob(intent);
    await waitFor(() => manager.getJob(stopped)?.terminal != null, {
      timeoutMs: JOB_DEADLINE_MS,
      message: "the run did not end",
    });
    expect(manager.getJob(stopped)?.terminal?.outcome).toBe("failed");
    expect(manager.getJobView(stopped)?.configuration).toMatchObject({
      keptConfiguration: true,
    });

    keptFileWaits(PEER_TIMEOUT_MS);
    await discard(manager, stopped);
    await expect(manager.createJob(intent)).rejects.toMatchObject({
      name: "WorkingFolderFilesRefusedError",
      fault: "present",
    });
    const id = await openedRun(manager);
    expect(pairsFromResultText(await linkedResult(manager, id))).toEqual(
      CONSOLE_PAIRS,
    );
  });
});

describe("an unsigned run over a kept alcove.yaml, through the real alcove", () => {
  test.each([
    { shares: "is", folder: () => workspace.dataRoot, warned: true },
    { shares: "is beside", folder: () => workspace.dropDir, warned: false },
  ])(
    "links, warned of the signing key where the file's shared folder $shares the key's: $warned",
    async ({ folder, warned }) => {
      const alcove = async (cwd: string, ...args: Array<string>) =>
        expectCliSucceeded(
          await startCli({ args, cwd, timeoutMs: CLI_DEADLINE_MS }),
          args[0],
        );
      const runsOnSharedFolder = (party: string) =>
        fillInFileDropConnection({
          configPath: path.join(party, JOB_FILE_NAMES.config),
          dropDir: folder(),
          pollIntervalMs: POLL_INTERVAL_MS,
          peerTimeoutMs: PEER_TIMEOUT_MS,
        });
      await alcove(
        workspace.dataRoot,
        "init",
        "--identity=Inviting Org",
        pathToFileURL(folder()).href,
        path.join(workspace.inputs, "input.csv"),
      );
      runsOnSharedFolder(workspace.dataRoot);
      const consoleShared = path.join(workspace.inputs, "console-shared");
      mkdirSync(consoleShared);
      const manager = new JobManager({
        dataRoot: workspace.dataRoot,
        binaryPath: cliEntry,
        jobInputDir: workspace.inputs,
        jobRendezvousDir: consoleShared,
      });
      managers.push(manager);
      expect(
        await manager.resolveSigningFingerprint({
          identityLabel: "Inviting Org",
        }),
      ).toMatchObject({ kind: "ok", created: true });
      const { token } = await manager.mintInvitation({
        channel: "filedrop",
        side: "inviter",
        inputFile: { name: "input.csv" },
        lifetimeSeconds: 3600,
      });
      const invitation = path.join(workspace.root, "invitation.txt");
      writeFileSync(invitation, token);
      await alcove(
        workspace.partnerDir,
        "accept",
        "--consent-to-terms",
        "--no-run",
        `--identity=${PARTNER_IDENTITY}`,
        `@${invitation}`,
      );
      runsOnSharedFolder(workspace.partnerDir);

      const id = await manager.createJob({
        channel: "filedrop",
        side: "inviter",
        linkageTerms: validLinkageTerms(),
        sharedSecret: sharedSecretIn(workspace.dataRoot),
        inputFile: { name: "input.csv" },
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
        JSON.stringify(manager.getJob(id)?.events).includes(
          "This run does not sign with it",
        ),
      ).toBe(warned);
    },
  );
});
