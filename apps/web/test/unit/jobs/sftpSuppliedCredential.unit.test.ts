import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { getDefaultLinkageTerms, snakeizeKeys } from "@alcove/core";

import { JOB_FILE_NAMES } from "@jobContract/intentSchemas";
import { JobApiConfigError } from "@jobs/gate";
import { JobManager } from "@jobs/jobManager";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
  VALID_SHARED_SECRET,
  inviteInputDir,
  trackScratchDirs,
  validSftpIntent,
} from "../../utils/jobFixtures";

import type { JobCreateIntent } from "@jobContract/intentSchemas";

// A run of an opened sftp alcove.yaml whose credential file the run cannot
// read asks for that credential only, and passes it to `alcove exchange` as
// the override for that field, for that run, never into the file.

const ORIGINAL_KEY = JSON.stringify({ sharedSecret: VALID_SHARED_SECRET });
const PASSWORD = "connection.server.password";
const PRIVATE_KEY = "connection.server.private_key";
const PASSPHRASE = "connection.server.private_key_passphrase";
const PASTED_VALUE = "pasted-s3cret-value";

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdown();
  cleanup();
});

/** A credential file outside the working folder, as an operator keeps one. */
function secretFile(name = "password", content = "s3cret\n"): string {
  const file = path.join(scratchDir("sftp-secret"), name);
  fs.writeFileSync(file, content);
  return file;
}

function configuration(server: Record<string, unknown>): string {
  return stringifyYaml({
    connection: {
      channel: "sftp",
      server: {
        host: "sftp.partner.example",
        path: "/exchange",
        username: "county",
        host_key_fingerprint: TEST_HOST_KEY_FINGERPRINT,
        ...server,
      },
    },
    linkage_terms: snakeizeKeys(getDefaultLinkageTerms("County Health")),
  });
}

interface Opened {
  manager: JobManager;
  dataRoot: string;
  argvFile: string;
  credentialScratchDir: string;
}

function managerOver(
  dataRoot: string,
  argvFile: string,
  credentialScratchDir: string,
): JobManager {
  const manager = new JobManager({
    dataRoot,
    jobInputDir: inviteInputDir(scratchDir),
    binaryPath: STUB_CLI_PATH,
    credentialScratchDir,
    childEnv: {
      STUB_ARGV_FILE: argvFile,
      STUB_FD3_EVENTS: JSON.stringify([
        {
          v: 1,
          type: "error",
          category: "exchange",
          message: "the connection to the partner dropped",
        },
      ]),
      STUB_EXIT_CODE: "69",
    },
  });
  managers.push(manager);
  return manager;
}

function opened(server: Record<string, unknown>): Opened {
  const dataRoot = scratchDir("sftp-folder");
  fs.writeFileSync(
    path.join(dataRoot, JOB_FILE_NAMES.config),
    configuration(server),
  );
  fs.writeFileSync(path.join(dataRoot, JOB_FILE_NAMES.key), ORIGINAL_KEY, {
    mode: 0o600,
  });
  const argvFile = path.join(scratchDir("sftp-argv"), "argv.json");
  const credentialScratchDir = scratchDir("pasted-credentials");
  const manager = managerOver(dataRoot, argvFile, credentialScratchDir);
  manager.openMountedConfiguration();
  return { manager, dataRoot, argvFile, credentialScratchDir };
}

const openedRun: JobCreateIntent = (() => {
  const { sharedSecret: _omitted, ...intent } = validSftpIntent({
    side: "acceptor",
  });
  return { ...intent, mountedConfigurationOpened: true };
})();

/** The `--server-*` tokens of the run `manager` starts. */
async function runCredentialTokens(
  manager: JobManager,
  argvFile: string,
): Promise<Array<string>> {
  const id = await manager.createJob(openedRun);
  await vi.waitFor(() => expect(manager.getJob(id)?.terminal).not.toBeNull(), {
    timeout: 20_000,
  });
  await manager.deleteJob(id);
  await vi.waitFor(() => expect(manager.occupiedSlotId()).toBeNull(), {
    timeout: 20_000,
  });
  const argv = JSON.parse(fs.readFileSync(argvFile, "utf8")) as Array<string>;
  return argv.filter((token) => token.startsWith("--server-"));
}

describe("the load of an opened sftp configuration", () => {
  test.each([
    ["an absolute path with no file", () => "@/no/such/sftp-password"],
    ["a relative path with no file in the working folder", () => "@missing"],
    ["an empty file", () => `@${secretFile("empty", "")}`],
    ["a directory", () => `@${scratchDir("not-a-file")}`],
  ])("names a password reference to %s as unreadable", (_label, reference) => {
    const { manager } = opened({ password: reference() });
    expect(manager.openMountedConfiguration().unreadableCredentials).toEqual([
      PASSWORD,
    ]);
  });

  test("names no credential the run can read, nor one written inline", () => {
    expect(
      opened({
        password: `@${secretFile()}`,
      }).manager.openMountedConfiguration().unreadableCredentials,
    ).toBeUndefined();
    expect(
      opened({ password: "inline-value" }).manager.openMountedConfiguration()
        .unreadableCredentials,
    ).toBeUndefined();
  });

  test("names each credential field apart", () => {
    const { manager } = opened({
      private_key: `@${secretFile("id_ed25519", "KEY\n")}`,
      private_key_passphrase: "@/no/such/passphrase",
    });
    expect(manager.openMountedConfiguration().unreadableCredentials).toEqual([
      PASSPHRASE,
    ]);
  });
});

describe("a credential supplied for an opened sftp configuration", () => {
  test("a readable reference runs with no override and asks for nothing", async () => {
    const { manager, argvFile } = opened({ password: `@${secretFile()}` });
    expect(() =>
      manager.supplyServerCredential({
        setting: PASSWORD,
        credential: { kind: "ref", ref: `@${secretFile("other")}` },
      }),
    ).toThrow(JobApiConfigError);
    expect(await runCredentialTokens(manager, argvFile)).toEqual([]);
  });

  test("a typed reference reaches the run as the file's own method's override, and the file is unchanged", async () => {
    const { manager, dataRoot, argvFile } = opened({
      password: "@/no/such/sftp-password",
    });
    const before = fs.readFileSync(
      path.join(dataRoot, JOB_FILE_NAMES.config),
      "utf8",
    );
    const supplied = secretFile();
    const answer = manager.supplyServerCredential({
      setting: PASSWORD,
      credential: { kind: "ref", ref: `@${supplied}` },
    });
    expect(answer).toEqual({ supplied: [PASSWORD], warnings: [] });
    expect(manager.openMountedConfiguration().suppliedCredentials).toEqual([
      PASSWORD,
    ]);
    expect(await runCredentialTokens(manager, argvFile)).toEqual([
      `--server-password=@${supplied}`,
    ]);
    expect(
      fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
    ).toBe(before);
  });

  test("carries the override only for the field the run cannot read", async () => {
    const { manager, argvFile } = opened({
      private_key: "@/no/such/id_ed25519",
      private_key_passphrase: `@${secretFile("passphrase")}`,
    });
    expect(() =>
      manager.supplyServerCredential({
        setting: PASSPHRASE,
        credential: { kind: "ref", ref: `@${secretFile("other")}` },
      }),
    ).toThrow(JobApiConfigError);
    const key = secretFile("id_ed25519", "KEY\n");
    manager.supplyServerCredential({
      setting: PRIVATE_KEY,
      credential: { kind: "ref", ref: `@${key}` },
    });
    expect(await runCredentialTokens(manager, argvFile)).toEqual([
      `--server-private-key=@${key}`,
    ]);
  });

  test("refuses a field the file does not set, so the run's method stays the file's", () => {
    const { manager } = opened({ password: "@/no/such/sftp-password" });
    expect(() =>
      manager.supplyServerCredential({
        setting: PRIVATE_KEY,
        credential: { kind: "ref", ref: `@${secretFile()}` },
      }),
    ).toThrow(`alcove.yaml does not set ${PRIVATE_KEY}`);
  });

  test("refuses a file the run cannot read in its turn", () => {
    const { manager } = opened({ password: "@/no/such/sftp-password" });
    expect(() =>
      manager.supplyServerCredential({
        setting: PASSWORD,
        credential: { kind: "ref", ref: `@${secretFile("empty", "")}` },
      }),
    ).toThrow(JobApiConfigError);
    expect(
      manager.openMountedConfiguration().suppliedCredentials,
    ).toBeUndefined();
  });

  test("a paste is written to the scratch folder, never answered or put in the file, and dropping it deletes it", async () => {
    const { manager, dataRoot, argvFile, credentialScratchDir } = opened({
      password: "@/no/such/sftp-password",
    });
    const answer = manager.supplyServerCredential({
      setting: PASSWORD,
      credential: { kind: "raw", value: PASTED_VALUE },
    });
    const [written] = fs.readdirSync(credentialScratchDir);
    const writtenPath = path.join(credentialScratchDir, written);
    expect(fs.readFileSync(writtenPath, "utf8")).toBe(PASTED_VALUE);
    for (const body of [answer, manager.openMountedConfiguration()]) {
      const text = JSON.stringify(body);
      expect(text).not.toContain(PASTED_VALUE);
      expect(text).not.toContain(credentialScratchDir);
    }
    expect(await runCredentialTokens(manager, argvFile)).toEqual([
      `--server-password=@${writtenPath}`,
    ]);
    expect(
      fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
    ).not.toContain(PASTED_VALUE);

    manager.clearSuppliedServerCredentials();
    expect(fs.readdirSync(credentialScratchDir)).toEqual([]);
    expect(await runCredentialTokens(manager, argvFile)).toEqual([]);
  });

  test("a refusal names no submitted value", () => {
    const { manager } = opened({ password: "@/no/such/sftp-password" });
    let message = "";
    try {
      manager.supplyServerCredential({
        setting: PASSWORD,
        credential: { kind: "ref", ref: "@/also/missing/secret-name" },
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toBe("");
    expect(message).not.toContain("secret-name");
  });

  test("a refusal names the setting as the file spells it", () => {
    const { manager } = opened({ private_key: "@/no/such/id_ed25519" });
    let message = "";
    try {
      manager.supplyServerCredential({
        setting: PRIVATE_KEY,
        credential: { kind: "ref", ref: "relative/not-absolute" },
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(PRIVATE_KEY);
  });

  test("a restart drops it, and the run passes no override", async () => {
    const { manager, dataRoot, argvFile, credentialScratchDir } = opened({
      password: "@/no/such/sftp-password",
    });
    manager.supplyServerCredential({
      setting: PASSWORD,
      credential: { kind: "ref", ref: `@${secretFile()}` },
    });
    await manager.shutdown();
    const restarted = managerOver(dataRoot, argvFile, credentialScratchDir);
    const response = restarted.openMountedConfiguration();
    expect(response.unreadableCredentials).toEqual([PASSWORD]);
    expect(response.suppliedCredentials).toBeUndefined();
    expect(await runCredentialTokens(restarted, argvFile)).toEqual([]);
  });

  test("is not passed once the file's own reference can be read", async () => {
    const missing = path.join(scratchDir("sftp-later"), "password");
    const { manager, argvFile } = opened({ password: `@${missing}` });
    manager.supplyServerCredential({
      setting: PASSWORD,
      credential: { kind: "ref", ref: `@${secretFile()}` },
    });
    fs.writeFileSync(missing, "now-here\n");
    expect(await runCredentialTokens(manager, argvFile)).toEqual([]);
  });
});
