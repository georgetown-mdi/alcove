import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { getDefaultLinkageTerms, snakeizeKeys } from "@alcove/core";

import {
  EXCHANGE_RUNNING_SAVE_MESSAGE,
  JobManager,
  MountedSigningIdentityMismatchError,
  OpenedConfigurationNotRunnableError,
} from "@jobs/jobManager";
import {
  JOB_FILE_NAMES,
  SIGNING_IDENTITY_FILE_NAME,
} from "@jobContract/intentSchemas";
import {
  SigningIdentityLocationError,
  signingIdentityPath,
} from "@jobs/signingIdentity";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
  TEST_INVITE_INPUT_NAME,
  VALID_SHARED_SECRET,
  inviteInputDir,
  inviteStubEnv,
  trackScratchDirs,
  validSftpIntent,
  validWebrtcInvitationRequest,
} from "../../utils/jobFixtures";

import type { JobCreateIntent } from "@jobContract/intentSchemas";
import type { JobRecord } from "@jobs/jobManager";

// A run of an sftp alcove.yaml the operator opened in the console runs
// `alcove exchange` on the working folder's own alcove.yaml and .alcove.key,
// over the connection the file names, as a webrtc one does.

const ORIGINAL_KEY = JSON.stringify({ sharedSecret: VALID_SHARED_SECRET });

const DROPPED = {
  v: 1,
  type: "error",
  category: "exchange",
  message: "the connection to the partner dropped",
};

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdown();
  cleanup();
});

function configPathIn(dataRoot: string): string {
  return path.join(dataRoot, JOB_FILE_NAMES.config);
}

function keyPathIn(dataRoot: string): string {
  return path.join(dataRoot, JOB_FILE_NAMES.key);
}

function argvOf(argvFile: string): Array<string> {
  return JSON.parse(fs.readFileSync(argvFile, "utf8")) as Array<string>;
}

function argvFlag(argvFile: string, flag: string): string {
  const argv = argvOf(argvFile);
  return argv[argv.indexOf(flag) + 1];
}

/** What the stub recorded of an `alcove config set` run. */
function configSetArgv(file: string): Array<string> {
  return (JSON.parse(fs.readFileSync(file, "utf8")) as { argv: Array<string> })
    .argv;
}

/** A password file outside the working folder, as an operator keeps one. */
function passwordFile(): string {
  const file = path.join(scratchDir("sftp-secret"), "password");
  fs.writeFileSync(file, "s3cret\n");
  return file;
}

/** The operator's own sftp alcove.yaml, as the command line wrote it. */
function operatorConfiguration(
  server: Record<string, unknown> = {},
  settings: Record<string, unknown> = {},
): string {
  return stringifyYaml({
    connection: {
      channel: "sftp",
      server: {
        host: "sftp.partner.example",
        port: 2222,
        path: "/exchange",
        username: "county",
        host_key_fingerprint: TEST_HOST_KEY_FINGERPRINT,
        password: `@${passwordFile()}`,
        ...server,
      },
    },
    linkage_terms: snakeizeKeys(getDefaultLinkageTerms("County Health")),
    ...settings,
  });
}

/** A manager over a folder holding the operator's pair, opened. No SFTP
 * connection is authored in the console. */
function opened(
  childEnv: Record<string, string>,
  configuration = operatorConfiguration(),
  options: { dataRoot?: string; jobSecretsDir?: string } = {},
): { manager: JobManager; dataRoot: string } {
  const dataRoot = options.dataRoot ?? scratchDir("sftp-folder");
  fs.writeFileSync(configPathIn(dataRoot), configuration);
  fs.writeFileSync(keyPathIn(dataRoot), ORIGINAL_KEY, { mode: 0o600 });
  const manager = new JobManager({
    dataRoot,
    jobInputDir: inviteInputDir(scratchDir),
    binaryPath: STUB_CLI_PATH,
    childEnv,
    ...(options.jobSecretsDir !== undefined
      ? { jobSecretsDir: options.jobSecretsDir }
      : {}),
  });
  managers.push(manager);
  manager.openMountedConfiguration();
  return { manager, dataRoot };
}

/** As {@link opened}, with `alcove.yaml` a link to the operator's file kept
 * outside the working folder. */
function openedThroughLink(
  childEnv: Record<string, string>,
  configuration: string,
  dataRoot: string,
): { manager: JobManager; dataRoot: string } {
  const target = path.join(scratchDir("sftp-linked"), "alcove.yaml");
  fs.writeFileSync(target, configuration);
  fs.symlinkSync(target, configPathIn(dataRoot));
  fs.writeFileSync(keyPathIn(dataRoot), ORIGINAL_KEY, { mode: 0o600 });
  const manager = new JobManager({
    dataRoot,
    jobInputDir: inviteInputDir(scratchDir),
    binaryPath: STUB_CLI_PATH,
    childEnv,
  });
  managers.push(manager);
  manager.openMountedConfiguration();
  return { manager, dataRoot };
}

const openedRun: JobCreateIntent = (() => {
  const { sharedSecret: _omitted, ...intent } = validSftpIntent({
    side: "acceptor",
  });
  return { ...intent, mountedConfigurationOpened: true };
})();

async function exited(manager: JobManager, id: string): Promise<JobRecord> {
  await vi.waitFor(() => expect(manager.getJob(id)?.terminal).not.toBeNull(), {
    timeout: 20_000,
  });
  return manager.getJob(id)!;
}

async function discard(manager: JobManager, id: string): Promise<void> {
  await manager.deleteJob(id);
  await vi.waitFor(() => expect(manager.occupiedSlotId()).toBeNull(), {
    timeout: 20_000,
  });
}

function failingRunEnv(argvFile: string): Record<string, string> {
  return {
    STUB_ARGV_FILE: argvFile,
    STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
    STUB_EXIT_CODE: "69",
  };
}

describe("a run of the sftp configuration the operator opened", () => {
  test("runs the folder's own files in place with no connection authored here, and discarding it leaves both", async () => {
    const argvFile = path.join(scratchDir("sftp-argv"), "argv.json");
    const { manager, dataRoot } = opened(failingRunEnv(argvFile));
    const before = fs.readFileSync(configPathIn(dataRoot), "utf8");
    const id = await manager.createJob(openedRun);
    await exited(manager, id);
    expect(argvOf(argvFile)[2]).toBe("exchange");
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    expect(argvFlag(argvFile, "--key-file")).toBe(keyPathIn(dataRoot));
    await discard(manager, id);
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(before);
    expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ORIGINAL_KEY);
    const retry = await manager.createJob(openedRun);
    await exited(manager, retry);
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
  });

  test("reads a relative credential reference beside alcove.yaml from the working folder, and writes its files in its own folder", async () => {
    const scratch = scratchDir("sftp-run");
    const argvFile = path.join(scratch, "argv.json");
    const cwdFile = path.join(scratch, "cwd");
    const dataRoot = scratchDir("sftp-folder");
    fs.writeFileSync(path.join(dataRoot, "sftp-password"), "s3cret\n");
    const { manager } = opened(
      {
        ...failingRunEnv(argvFile),
        STUB_CWD_FILE: cwdFile,
        STUB_OUTPUT_FILE: "id\n1\n",
      },
      operatorConfiguration({ password: "@sftp-password" }),
      { dataRoot },
    );
    const id = await manager.createJob(openedRun);
    const record = await exited(manager, id);
    // The real CLI reads a relative @path from the directory it runs in.
    const cwd = fs.readFileSync(cwdFile, "utf8");
    expect(fs.realpathSync(cwd)).toBe(fs.realpathSync(dataRoot));
    expect(fs.existsSync(path.resolve(cwd, "sftp-password"))).toBe(true);
    const argv = argvOf(argvFile);
    expect(argv[argv.length - 1]).toBe(`${record.workdir}${path.sep}`);
    expect(
      fs
        .readdirSync(record.workdir)
        .some((name) => name.startsWith("alcove-results-")),
    ).toBe(true);
    expect(
      fs
        .readdirSync(dataRoot)
        .some((name) => name.startsWith("alcove-results-")),
    ).toBe(false);
  });

  test("is refused once the file is gone, and once it runs over another channel", async () => {
    const { manager, dataRoot } = opened({});
    fs.rmSync(configPathIn(dataRoot));
    await expect(manager.createJob(openedRun)).rejects.toBeInstanceOf(
      OpenedConfigurationNotRunnableError,
    );
    fs.writeFileSync(
      configPathIn(dataRoot),
      stringifyYaml({
        connection: {
          channel: "webrtc",
          role: "acceptor",
          server: { host: "peers.test", path: "/psi/" },
        },
        linkage_terms: snakeizeKeys(getDefaultLinkageTerms("County Health")),
      }),
    );
    await expect(manager.createJob(openedRun)).rejects.toBeInstanceOf(
      OpenedConfigurationNotRunnableError,
    );
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test.each([
    ["by its absolute path", (dataRoot: string) => `@${keyPathIn(dataRoot)}`],
    ["relative to the working folder", () => `@${JOB_FILE_NAMES.key}`],
  ])(
    "runs a file whose credential names the console's own key file %s, which the load warned of",
    async (_label, reference) => {
      const argvFile = path.join(scratchDir("sftp-argv"), "argv.json");
      const dataRoot = scratchDir("sftp-folder");
      const { manager } = opened(
        failingRunEnv(argvFile),
        operatorConfiguration({ password: reference(dataRoot) }),
        { dataRoot },
      );
      expect(
        manager.openMountedConfiguration().consoleOwnedCredentials,
      ).toEqual(["connection.server.password"]);
      const id = await manager.createJob(openedRun);
      await exited(manager, id);
      expect(argvOf(argvFile)[2]).toBe("exchange");
      expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    },
  );

  test.each([
    ["the console's key file", () => `@${JOB_FILE_NAMES.key}`],
    [
      "the console's signing identity by its absolute path",
      (dataRoot: string) => `@${signingIdentityPath(dataRoot)}`,
    ],
  ])(
    "runs a linked alcove.yaml whose credential names %s, spawning its child",
    async (_label, reference) => {
      const argvFile = path.join(scratchDir("sftp-argv"), "argv.json");
      const dataRoot = scratchDir("sftp-folder");
      const { manager } = openedThroughLink(
        failingRunEnv(argvFile),
        operatorConfiguration({ password: reference(dataRoot) }),
        dataRoot,
      );
      expect(
        manager.openMountedConfiguration().consoleOwnedCredentials,
      ).toEqual(["connection.server.password"]);
      const id = await manager.createJob(openedRun);
      await exited(manager, id);
      expect(argvOf(argvFile)[2]).toBe("exchange");
      expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    },
  );

  test("runs a linked alcove.yaml whose credential names an ordinary file", async () => {
    const argvFile = path.join(scratchDir("sftp-argv"), "argv.json");
    const dataRoot = scratchDir("sftp-folder");
    const { manager } = openedThroughLink(
      failingRunEnv(argvFile),
      operatorConfiguration(),
      dataRoot,
    );
    const id = await manager.createJob(openedRun);
    await exited(manager, id);
    expect(argvOf(argvFile)[2]).toBe("exchange");
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
  });

  test("is refused over a file signing with another identity than the console's", async () => {
    const { manager, dataRoot } = opened(
      {},
      operatorConfiguration(
        {},
        {
          signing: {
            mode: "certificate",
            identity_file: "/home/operator/.alcove/identity.json",
          },
        },
      ),
    );
    const before = fs.readFileSync(configPathIn(dataRoot), "utf8");
    await expect(
      manager.createJob({ ...openedRun, signing: { mode: "certificate" } }),
    ).rejects.toBeInstanceOf(MountedSigningIdentityMismatchError);
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(before);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("runs a file whose relative identity_file names the console's identity file", async () => {
    const argvFile = path.join(scratchDir("sftp-argv"), "argv.json");
    const { manager, dataRoot } = opened(
      failingRunEnv(argvFile),
      operatorConfiguration(
        {},
        {
          signing: {
            mode: "certificate",
            identity_file: SIGNING_IDENTITY_FILE_NAME,
          },
        },
      ),
    );
    const id = await manager.createJob({
      ...openedRun,
      signing: { mode: "certificate" },
    });
    await exited(manager, id);
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
  });

  test("is refused over a file whose relative identity_file names another file", async () => {
    const { manager } = opened(
      {},
      operatorConfiguration(
        {},
        {
          signing: {
            mode: "certificate",
            identity_file: "other-identity.json",
          },
        },
      ),
    );
    await expect(
      manager.createJob({ ...openedRun, signing: { mode: "certificate" } }),
    ).rejects.toBeInstanceOf(MountedSigningIdentityMismatchError);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("a save is refused while the run uses the file", async () => {
    const record = path.join(scratchDir("config-set"), "record.json");
    const { manager } = opened({
      STUB_DELAY_MS: "5000",
      STUB_CONFIG_SET_RECORD_FILE: record,
    });
    await manager.createJob(openedRun);
    expect(
      await manager.saveOpenedConfigurationSettings({ csvDelimiter: ";" }),
    ).toEqual({ kind: "refused", message: EXCHANGE_RUNNING_SAVE_MESSAGE });
    expect(fs.existsSync(record)).toBe(false);
  });
});

describe("an sftp file whose server states a provision block", () => {
  const PROVISIONED = {
    provision: {
      mode: "create",
      host: "provisioner.example.org",
      path: "/provision",
    },
  };

  test("opens, runs in place, and a save leaves its connection block as the file states it", async () => {
    const argvFile = path.join(scratchDir("sftp-argv"), "argv.json");
    const record = path.join(scratchDir("config-set"), "record.json");
    const configuration = operatorConfiguration(PROVISIONED);
    const saved = parseYaml(configuration) as Record<string, unknown>;
    const { manager, dataRoot } = opened({
      ...failingRunEnv(argvFile),
      STUB_CONFIG_SET_RECORD_FILE: record,
      STUB_CONFIG_SET_CONTENT: stringifyYaml({ ...saved, csv_delimiter: ";" }),
    });
    expect(manager.openMountedConfiguration().present).toBe(true);
    const connectionBefore = saved.connection;

    expect(
      await manager.saveOpenedConfigurationSettings({ csvDelimiter: ";" }),
    ).toEqual({ kind: "saved" });
    expect(configSetArgv(record)).toEqual([
      "config",
      "set",
      `--config-file=${configPathIn(dataRoot)}`,
      "--csv-delimiter=;",
    ]);
    const written = parseYaml(
      fs.readFileSync(configPathIn(dataRoot), "utf8"),
    ) as Record<string, unknown>;
    expect(written.connection).toEqual(connectionBefore);

    const id = await manager.createJob(openedRun);
    await exited(manager, id);
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
  });
});

describe("a signed save of an opened sftp file", () => {
  test.each([
    ["names no signing block", {}],
    ["names no identity file", { signing: { mode: "none" } }],
  ])(
    "over a file that %s gives alcove config set the console's identity",
    async (_label, settings) => {
      const dataRoot = scratchDir("sftp-folder");
      const record = path.join(scratchDir("config-set"), "record.json");
      const { manager } = opened(
        { STUB_CONFIG_SET_RECORD_FILE: record },
        operatorConfiguration({}, settings),
        { dataRoot },
      );
      await manager.saveOpenedConfigurationSettings({
        signingMode: "certificate",
      });
      expect(configSetArgv(record)).toContain(
        `--identity-file=${signingIdentityPath(dataRoot)}`,
      );
    },
  );

  test("gives alcove config set the secrets-mount identity the card holds", async () => {
    const secretsDir = scratchDir("sftp-secrets");
    fs.writeFileSync(path.join(secretsDir, "identity.json"), "{}\n");
    const identityPath = fs.realpathSync(
      path.join(secretsDir, "identity.json"),
    );
    const record = path.join(scratchDir("config-set"), "record.json");
    const { manager } = opened(
      { STUB_CONFIG_SET_RECORD_FILE: record },
      operatorConfiguration(),
      { jobSecretsDir: secretsDir },
    );
    await manager.saveOpenedConfigurationSettings({
      signingMode: "certificate",
      identityLocation: { mount: "secrets", subPath: ["identity.json"] },
    });
    expect(configSetArgv(record)).toContain(`--identity-file=${identityPath}`);
  });

  test("refuses an identity location naming nothing in the secrets mount, running nothing", async () => {
    const record = path.join(scratchDir("config-set"), "record.json");
    const { manager } = opened({ STUB_CONFIG_SET_RECORD_FILE: record });
    await expect(
      manager.saveOpenedConfigurationSettings({
        signingMode: "certificate",
        identityLocation: { mount: "secrets", subPath: ["identity.json"] },
      }),
    ).rejects.toBeInstanceOf(SigningIdentityLocationError);
    expect(fs.existsSync(record)).toBe(false);
  });

  test("over a file naming an identity file gives none", async () => {
    const record = path.join(scratchDir("config-set"), "record.json");
    const { manager } = opened(
      { STUB_CONFIG_SET_RECORD_FILE: record },
      operatorConfiguration(
        {},
        {
          signing: {
            mode: "certificate",
            identity_file: "/home/operator/identity.json",
          },
        },
      ),
    );
    await manager.saveOpenedConfigurationSettings({ csvDelimiter: ";" });
    expect(
      configSetArgv(record).some((token) =>
        token.startsWith("--identity-file"),
      ),
    ).toBe(false);
  });

  test("over a filedrop file gives no identity", async () => {
    const record = path.join(scratchDir("config-set"), "record.json");
    const { manager } = opened(
      { STUB_CONFIG_SET_RECORD_FILE: record },
      stringifyYaml({
        connection: { channel: "filedrop", path: "/srv/exchange" },
        linkage_terms: snakeizeKeys(getDefaultLinkageTerms("County Health")),
      }),
    );
    await manager.saveOpenedConfigurationSettings({
      signingMode: "certificate",
    });
    expect(
      configSetArgv(record).some((token) =>
        token.startsWith("--identity-file"),
      ),
    ).toBe(false);
  });
});

describe("a pair the console created, opened again", () => {
  test("runs in place over the pair as its first run left it, with no new invitation", async () => {
    const dataRoot = scratchDir("sftp-invite");
    const argvFile = path.join(scratchDir("sftp-argv"), "argv.json");
    // Read by each child as it starts, so the runs after the mint fail.
    const childEnv = await inviteStubEnv();
    const manager = new JobManager({
      dataRoot,
      jobInputDir: inviteInputDir(scratchDir),
      binaryPath: STUB_CLI_PATH,
      childEnv,
    });
    managers.push(manager);
    manager.authorSftpServer({
      host: "authored.sftp.test",
      username: "linkage",
      path: "/exchange",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: {
        kind: "ref",
        ref: `@${passwordFile()}`,
        credType: "password",
      },
    });
    const { signalingServer: _server, ...request } =
      validWebrtcInvitationRequest();
    await manager.mintInvitation({ ...request, channel: "sftp" });
    Object.assign(childEnv, failingRunEnv(argvFile));
    const first = await manager.createJob(
      validSftpIntent({
        side: "inviter",
        inputFile: { name: TEST_INVITE_INPUT_NAME },
        inputCsv: undefined,
      }),
    );
    await exited(manager, first);
    await discard(manager, first);
    const pair = fs.readFileSync(configPathIn(dataRoot), "utf8");
    const key = fs.readFileSync(keyPathIn(dataRoot), "utf8");

    manager.clearAuthoredSftpServer();
    expect(manager.openMountedConfiguration().present).toBe(true);
    const { sharedSecret: _omitted, ...rest } = validSftpIntent({
      side: "inviter",
      inputFile: { name: TEST_INVITE_INPUT_NAME },
      inputCsv: undefined,
    });
    const reopened = await manager.createJob({
      ...rest,
      mountedConfigurationOpened: true,
    });
    await exited(manager, reopened);
    expect(argvOf(argvFile)[2]).toBe("exchange");
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    expect(argvFlag(argvFile, "--key-file")).toBe(keyPathIn(dataRoot));
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(pair);
    expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(key);
  });
});
