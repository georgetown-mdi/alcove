import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  AcceptanceRefusedError,
  JobIntentUncomposableError,
  JobManager,
  SftpConnectionChangedError,
  SftpUnavailableError,
} from "@jobs/jobManager";
import { JOB_FILE_NAMES } from "@jobContract/intentSchemas";
import { encodeInvitation } from "@alcove/core";

import {
  STUB_CLI_PATH,
  TEST_ACCEPTED_INVITATION,
  TEST_HOST_KEY_FINGERPRINT,
  TEST_INVITE_INPUT_NAME,
  VALID_SHARED_SECRET,
  acceptStubEnv,
  inviteInputDir,
  trackScratchDirs,
  validFiledropAcceptanceIntent,
  validLinkageTerms,
  validSftpAcceptanceIntent,
} from "../../utils/jobFixtures";

import type { ConnectionEndpoint } from "@alcove/core";
import type { JobRecord } from "@jobs/jobManager";

// A console SFTP or shared-folder acceptance runs `alcove accept` with its
// side of the connection it holds as flags, which writes the working
// folder's alcove.yaml and .alcove.key from the invitation's endpoint. The
// console refuses an endpoint that contradicts its connection, sets this
// party's other choices with `alcove config set`, then runs the exchange
// over the pair.

const PLACEHOLDER_USERNAME = "REPLACE_WITH_SSH_USERNAME";

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdown();
  cleanup();
});

/** The connection block `alcove accept` writes from an sftp endpoint naming
 * `server`, with the username left for the operator. */
function sftpEndpointConnection(
  server: Record<string, unknown> = {
    host: "authored.sftp.test",
    path: "/exchange",
  },
): Record<string, unknown> {
  return {
    channel: "sftp",
    server: { ...server, username: PLACEHOLDER_USERNAME },
  };
}

function sftpManager(childEnv: Record<string, string> = {}): {
  manager: JobManager;
  dataRoot: string;
  inputs: string;
  pastedPath: string;
} {
  const dataRoot = scratchDir("accept-folder");
  const inputs = inviteInputDir(scratchDir);
  const credentialScratchDir = scratchDir("pasted-credentials");
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    jobInputDir: inputs,
    credentialScratchDir,
    childEnv: {
      ...acceptStubEnv({ connection: sftpEndpointConnection() }),
      STUB_FD3_EVENTS: JSON.stringify([]),
      ...childEnv,
    },
  });
  managers.push(manager);
  manager.authorSftpServer({
    host: "authored.sftp.test",
    username: "linkage",
    path: "/exchange",
    hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
    credential: { kind: "raw", value: "s3cret", credType: "password" },
  });
  const [pasted] = fs.readdirSync(credentialScratchDir);
  return {
    manager,
    dataRoot,
    inputs,
    pastedPath: path.join(credentialScratchDir, pasted),
  };
}

/** A console with a shared folder, a split pair where `split`, whose stub
 * `alcove accept` writes `connection`, or the one `connection` gives for the
 * console's folders. */
function filedropManager(
  connection:
    | Record<string, unknown>
    | ((rendezvous: string, outbound?: string) => Record<string, unknown>),
  split: boolean,
  childEnv: Record<string, string> = {},
): {
  manager: JobManager;
  dataRoot: string;
  rendezvous: string;
  outbound: string | undefined;
} {
  const dataRoot = scratchDir("accept-folder");
  const rendezvous = scratchDir("rendezvous-in");
  const outbound = split ? scratchDir("rendezvous-out") : undefined;
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    jobInputDir: inviteInputDir(scratchDir),
    jobRendezvousDir: rendezvous,
    ...(outbound !== undefined ? { jobRendezvousOutboundDir: outbound } : {}),
    childEnv: {
      ...acceptStubEnv({
        connection:
          typeof connection === "function"
            ? connection(rendezvous, outbound)
            : connection,
      }),
      STUB_FD3_EVENTS: JSON.stringify([]),
      ...childEnv,
    },
  });
  managers.push(manager);
  return { manager, dataRoot, rendezvous, outbound };
}

async function exited(manager: JobManager, id: string): Promise<JobRecord> {
  await vi.waitFor(() => expect(manager.getJob(id)?.terminal).not.toBeNull(), {
    timeout: 20_000,
  });
  return manager.getJob(id)!;
}

describe("an SFTP acceptance", () => {
  test("runs alcove accept with the authored sign-in as its flags, the credential by reference", async () => {
    const record = path.join(scratchDir("accept-record"), "accept.json");
    const { manager, dataRoot, inputs, pastedPath } = sftpManager({
      STUB_ACCEPT_RECORD_FILE: record,
    });
    await exited(
      manager,
      await manager.createJob(validSftpAcceptanceIntent({ csvDelimiter: ";" })),
    );
    const accepted = JSON.parse(fs.readFileSync(record, "utf8")) as {
      argv: Array<string>;
      invitationPath: string;
      invitation: string;
    };
    expect(accepted.argv).toEqual([
      "accept",
      "--consent-to-terms",
      "--no-run",
      `--config-file=${path.join(dataRoot, JOB_FILE_NAMES.config)}`,
      `--key-file=${path.join(dataRoot, JOB_FILE_NAMES.key)}`,
      "--identity=Accepting Org",
      "--csv-delimiter=;",
      "--server-username=linkage",
      `--server-password=@${pastedPath}`,
      `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
      `@${accepted.invitationPath}`,
      fs.realpathSync(path.join(inputs, TEST_INVITE_INPUT_NAME)),
    ]);
    expect(accepted.invitation).toBe(TEST_ACCEPTED_INVITATION);
    expect(accepted.argv.join(" ")).not.toMatch(/s3cret|sftp\.test/);
  });

  test("sets this party's other choices with alcove config set, and the run keeps its pasted credential", async () => {
    const record = path.join(scratchDir("config-set-record"), "set.json");
    const { manager, dataRoot, pastedPath } = sftpManager({
      STUB_CONFIG_SET_RECORD_FILE: record,
    });
    const id = await manager.createJob(
      validSftpAcceptanceIntent({ options: { pollIntervalMs: 5000 } }),
    );
    const job = await exited(manager, id);
    expect(job.runsInWorkingFolder).toBe(true);
    expect(
      (JSON.parse(fs.readFileSync(record, "utf8")) as { argv: unknown }).argv,
    ).toEqual([
      "config",
      "set",
      `--config-file=${path.join(dataRoot, JOB_FILE_NAMES.config)}`,
      "--polling-frequency=5000ms",
    ]);
    expect(manager.getJobHandoff(id)?.credentialPasted).toBe(true);
    manager.clearAuthoredSftpServer();
    expect(fs.existsSync(pastedPath)).toBe(true);
  });

  test("a refused alcove config set keeps nothing and runs nothing, with the command's message", async () => {
    const { manager, dataRoot } = sftpManager({
      STUB_CONFIG_SET_EXIT_CODE: "64",
      STUB_CONFIG_SET_STDERR:
        "error: config file alcove.yaml was left unchanged: with these settings it would not load\n",
    });
    const refusal = await manager
      .createJob(
        validSftpAcceptanceIntent({ options: { pollIntervalMs: 5000 } }),
      )
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(AcceptanceRefusedError);
    expect((refusal as AcceptanceRefusedError).cliMessage).toContain(
      "with these settings it would not load",
    );
    expect((refusal as AcceptanceRefusedError).filesLeft).toEqual([]);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test.each([
    ["host", { host: "other.sftp.test", path: "/exchange" }],
    ["port", { host: "authored.sftp.test", port: 2222, path: "/exchange" }],
    ["directory", { host: "authored.sftp.test", path: "/elsewhere" }],
    [
      "directory pair",
      {
        host: "authored.sftp.test",
        inboundPath: "/in",
        outboundPath: "/out",
      },
    ],
  ])(
    "is refused where the invitation names another %s, leaving nothing and the slot free",
    async (_, server) => {
      const { manager, dataRoot } = sftpManager(
        acceptStubEnv({ connection: sftpEndpointConnection(server) }),
      );
      await expect(
        manager.createJob(validSftpAcceptanceIntent()),
      ).rejects.toBeInstanceOf(SftpConnectionChangedError);
      expect(fs.readdirSync(dataRoot)).toEqual([]);
      expect(manager.occupiedSlotId()).toBeNull();
    },
  );

  test("is refused where the invitation names no endpoint, so alcove accept wrote its placeholder server", async () => {
    const { manager, dataRoot } = sftpManager(
      acceptStubEnv({
        connection: sftpEndpointConnection({ host: "REPLACE_WITH_SFTP_HOST" }),
      }),
    );
    await expect(
      manager.createJob(validSftpAcceptanceIntent()),
    ).rejects.toBeInstanceOf(SftpConnectionChangedError);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
  });

  test("a non-zero exit keeps nothing and runs nothing, with the command's message", async () => {
    const { manager, dataRoot, pastedPath } = sftpManager({
      STUB_ACCEPT_EXIT_CODE: "65",
      STUB_ACCEPT_STDERR: "error: the invitation has expired\n",
    });
    const refusal = await manager
      .createJob(validSftpAcceptanceIntent())
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(AcceptanceRefusedError);
    expect((refusal as AcceptanceRefusedError).cliMessage).toContain(
      "the invitation has expired",
    );
    expect((refusal as AcceptanceRefusedError).filesLeft).toEqual([]);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
    expect(manager.occupiedSlotId()).toBeNull();
    expect(fs.existsSync(pastedPath)).toBe(true);
  });

  test("with no connection set up is refused before alcove accept runs", async () => {
    const record = path.join(scratchDir("accept-record"), "accept.json");
    const { manager, dataRoot } = sftpManager({
      STUB_ACCEPT_RECORD_FILE: record,
    });
    manager.clearAuthoredSftpServer();
    await expect(
      manager.createJob(validSftpAcceptanceIntent()),
    ).rejects.toBeInstanceOf(SftpUnavailableError);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
    expect(fs.existsSync(record)).toBe(false);
  });
});

describe("a shared-folder acceptance", () => {
  /** The argv `alcove accept` recorded after its fixed head, up to the
   * invitation. */
  function acceptFlags(record: string): Array<string> {
    const { argv } = JSON.parse(fs.readFileSync(record, "utf8")) as {
      argv: Array<string>;
    };
    return argv.slice(
      argv.indexOf("--identity=Accepting Org") + 1,
      argv.findIndex((token) => token.startsWith("@")),
    );
  }

  test("runs alcove accept with the mounted folder in place of the folder name the invitation states", async () => {
    const record = path.join(scratchDir("accept-record"), "accept.json");
    const { manager, rendezvous } = filedropManager(
      (folder) => ({ channel: "filedrop", path: folder }),
      false,
      { STUB_ACCEPT_RECORD_FILE: record },
    );
    await exited(
      manager,
      await manager.createJob(validFiledropAcceptanceIntent()),
    );
    expect(acceptFlags(record)).toEqual([`--folder-path=${rendezvous}`]);
  });

  test("runs alcove accept with the mounted pair in place of a split invitation's folder names", async () => {
    const acceptRecord = path.join(scratchDir("accept-record"), "accept.json");
    const setRecord = path.join(scratchDir("config-set-record"), "set.json");
    const { manager, dataRoot, rendezvous, outbound } = filedropManager(
      (inbound, outboundFolder) => ({
        channel: "filedrop",
        inboundPath: inbound,
        outboundPath: outboundFolder,
        options: {
          retainFiles: true,
          locklessRendezvous: true,
          timestampInFilename: true,
        },
      }),
      true,
      {
        STUB_ACCEPT_RECORD_FILE: acceptRecord,
        STUB_CONFIG_SET_RECORD_FILE: setRecord,
      },
    );
    await exited(
      manager,
      await manager.createJob(
        validFiledropAcceptanceIntent({ options: { retainFiles: true } }),
      ),
    );
    expect(acceptFlags(acceptRecord)).toEqual([
      `--folder-path=${rendezvous}`,
      `--outbound-path=${outbound}`,
    ]);
    expect(
      (JSON.parse(fs.readFileSync(setRecord, "utf8")) as { argv: unknown })
        .argv,
    ).toEqual([
      "config",
      "set",
      `--config-file=${path.join(dataRoot, JOB_FILE_NAMES.config)}`,
      "--retain-files=true",
    ]);
  });

  test.each<[string, ConnectionEndpoint, boolean, RegExp]>([
    [
      "a split invitation on a console with one shared folder",
      { channel: "filedrop", inboundPath: "a", outboundPath: "b" },
      false,
      /names separate inbound and outbound folders, and this console mounts one shared folder/,
    ],
    [
      "a single-folder invitation on a console with a split pair",
      { channel: "filedrop", path: "exchange" },
      true,
      /names one shared folder, and this console mounts separate/,
    ],
  ])(
    "refuses %s with the console's mounts named, before alcove accept runs",
    async (_, endpoint, split, detail) => {
      const record = path.join(scratchDir("accept-record"), "accept.json");
      const { manager, dataRoot } = filedropManager(
        { channel: "filedrop", path: "exchange" },
        split,
        { STUB_ACCEPT_RECORD_FILE: record },
      );
      const invitation = await encodeInvitation({
        version: "1",
        linkageTerms: validLinkageTerms(),
        sharedSecret: VALID_SHARED_SECRET,
        expires: new Date(Date.now() + 3_600_000).toISOString(),
        connectionEndpoint: endpoint,
        ...("inboundPath" in endpoint ? { inviterRetainsFiles: true } : {}),
      });
      const refusal = await manager
        .createJob(
          validFiledropAcceptanceIntent({
            invitation,
            ...(split ? { options: { retainFiles: true } } : {}),
          }),
        )
        .catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(JobIntentUncomposableError);
      expect((refusal as JobIntentUncomposableError).detail).toMatch(detail);
      expect(fs.existsSync(record)).toBe(false);
      expect(fs.readdirSync(dataRoot)).toEqual([]);
      expect(manager.occupiedSlotId()).toBeNull();
    },
  );

  test.each([
    [
      "a split invitation on a console with one shared folder",
      { channel: "filedrop", inboundPath: "a", outboundPath: "b" },
      false,
      /separate inbound and outbound folders/,
    ],
    [
      "a single-folder invitation on a console with a split pair",
      { channel: "filedrop", path: "exchange" },
      true,
      /one shared folder/,
    ],
    [
      "an invitation naming no shared folder",
      sftpEndpointConnection(),
      false,
      /names no shared folder/,
    ],
  ])(
    "is refused for %s, leaving nothing",
    async (_, connection, split, detail) => {
      const { manager, dataRoot } = filedropManager(connection, split);
      const refusal = await manager
        .createJob(
          validFiledropAcceptanceIntent(
            split ? { options: { retainFiles: true } } : {},
          ),
        )
        .catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(JobIntentUncomposableError);
      expect((refusal as JobIntentUncomposableError).detail).toMatch(detail);
      expect(fs.readdirSync(dataRoot)).toEqual([]);
      expect(manager.occupiedSlotId()).toBeNull();
    },
  );
});
