import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { HeldCredentialServerChangedError } from "@jobs/jobErrors";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobApiConfigError } from "@jobs/gate";
import { JobManager } from "@jobs/jobManager";
import { SUPPLIED_CREDENTIAL_SERVER_CHANGED_MESSAGE } from "@jobs/authoredResources";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
  VALID_SHARED_SECRET,
  inviteInputDir,
  validSftpIntent,
} from "../../utils/jobFixtures";

import type { JobCreateIntent } from "@alcove/console-job-api/intentSchemas";

// A run of an opened sftp alcove.yaml whose credential file the run cannot
// read asks for that credential only, and passes it to `alcove exchange` as
// the override for that field, for that run, never into the file.

const ORIGINAL_KEY = JSON.stringify({ sharedSecret: VALID_SHARED_SECRET });
const PASSWORD = "connection.server.password";
const PRIVATE_KEY = "connection.server.private_key";
const PASSPHRASE = "connection.server.private_key_passphrase";
const PASTED_VALUE = "pasted-s3cret-value";
/** The server {@link configuration} names, as the page shows it. */
const SERVER = { host: "sftp.partner.example", username: "county" };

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
        server: SERVER,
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
      server: SERVER,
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
        server: SERVER,
        credential: { kind: "ref", ref: `@${secretFile("other")}` },
      }),
    ).toThrow(JobApiConfigError);
    const key = secretFile("id_ed25519", "KEY\n");
    manager.supplyServerCredential({
      setting: PRIVATE_KEY,
      server: SERVER,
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
        server: SERVER,
        credential: { kind: "ref", ref: `@${secretFile()}` },
      }),
    ).toThrow(`alcove.yaml does not set ${PRIVATE_KEY}`);
  });

  test("refuses a file the run cannot read in its turn", () => {
    const { manager } = opened({ password: "@/no/such/sftp-password" });
    expect(() =>
      manager.supplyServerCredential({
        setting: PASSWORD,
        server: SERVER,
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
      server: SERVER,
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
        server: SERVER,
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
        server: SERVER,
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
      server: SERVER,
      credential: { kind: "ref", ref: `@${secretFile()}` },
    });
    await manager.shutdown();
    const restarted = managerOver(dataRoot, argvFile, credentialScratchDir);
    const response = restarted.openMountedConfiguration();
    expect(response.unreadableCredentials).toEqual([PASSWORD]);
    expect(response.suppliedCredentials).toBeUndefined();
    expect(await runCredentialTokens(restarted, argvFile)).toEqual([]);
  });

  test.each([
    ["a typed path", (file: string) => file],
    [
      "a path with '..' segments",
      (file: string) =>
        path.join(path.dirname(file), "sub", "..", path.basename(file)),
    ],
    ["a path with a trailing slash", (file: string) => `${file}/`],
  ])(
    "refuses %s into the pasted-credential folder and holds nothing",
    (_label, spell) => {
      const { manager, credentialScratchDir } = opened({
        password: "@/no/such/sftp-password",
      });
      const held = path.join(credentialScratchDir, "earlier-paste");
      fs.writeFileSync(held, "an earlier paste\n");
      let message = "";
      try {
        manager.supplyServerCredential({
          setting: PASSWORD,
          server: SERVER,
          credential: { kind: "ref", ref: `@${spell(held)}` },
        });
      } catch (error) {
        expect(error).toBeInstanceOf(JobApiConfigError);
        message = (error as Error).message;
      }
      expect(message).toContain("belongs to the console");
      expect(message).not.toContain(credentialScratchDir);
      expect(
        manager.openMountedConfiguration().suppliedCredentials,
      ).toBeUndefined();
    },
  );

  test("refuses a symlink into the pasted-credential folder", () => {
    const { manager, credentialScratchDir } = opened({
      password: "@/no/such/sftp-password",
    });
    const held = path.join(credentialScratchDir, "earlier-paste");
    fs.writeFileSync(held, "an earlier paste\n");
    const link = path.join(scratchDir("sftp-link"), "password");
    fs.symlinkSync(held, link);
    expect(() =>
      manager.supplyServerCredential({
        setting: PASSWORD,
        server: SERVER,
        credential: { kind: "ref", ref: `@${link}` },
      }),
    ).toThrow("belongs to the console");
    expect(
      manager.openMountedConfiguration().suppliedCredentials,
    ).toBeUndefined();
  });

  test("refuses a paste that is empty after trimming, and writes nothing", () => {
    const { manager, credentialScratchDir } = opened({
      password: "@/no/such/sftp-password",
    });
    expect(() =>
      manager.supplyServerCredential({
        setting: PASSWORD,
        server: SERVER,
        credential: { kind: "raw", value: " \n\t \r\n" },
      }),
    ).toThrow(
      "The pasted password is empty. Paste the password, or choose the file that holds it.",
    );
    expect(fs.readdirSync(credentialScratchDir)).toEqual([]);
    expect(
      manager.openMountedConfiguration().suppliedCredentials,
    ).toBeUndefined();
  });

  test("is passed while the file names the server it was supplied for, and a run of a file naming another is refused before the CLI starts, the credential kept until the file is opened again", async () => {
    const { manager, dataRoot, argvFile, credentialScratchDir } = opened({
      password: "@/no/such/sftp-password",
    });
    manager.supplyServerCredential({
      setting: PASSWORD,
      server: SERVER,
      credential: { kind: "raw", value: PASTED_VALUE },
    });
    const [written] = fs.readdirSync(credentialScratchDir);
    expect(await runCredentialTokens(manager, argvFile)).toEqual([
      `--server-password=@${path.join(credentialScratchDir, written)}`,
    ]);

    fs.writeFileSync(
      path.join(dataRoot, JOB_FILE_NAMES.config),
      configuration({
        password: "@/no/such/sftp-password",
        host: "sftp.elsewhere.example",
      }),
    );
    fs.rmSync(argvFile);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const refusal = await manager.createJob(openedRun).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(refusal).toBeInstanceOf(HeldCredentialServerChangedError);
      expect((refusal as HeldCredentialServerChangedError).server).toEqual({
        host: "sftp.elsewhere.example",
        username: "county",
      });
      expect(manager.occupiedSlotId()).toBeNull();
    }
    expect(fs.existsSync(argvFile)).toBe(false);
    expect(fs.readdirSync(credentialScratchDir)).toHaveLength(1);

    expect(
      manager.openMountedConfiguration().suppliedCredentials,
    ).toBeUndefined();
    expect(fs.readdirSync(credentialScratchDir)).toEqual([]);
    expect(await runCredentialTokens(manager, argvFile)).toEqual([]);
  });

  test("is dropped at open, with its paste, once the file names another server, so the browser asks again", () => {
    const { manager, dataRoot, credentialScratchDir } = opened({
      password: "@/no/such/sftp-password",
    });
    const heldCredentials = () =>
      (
        manager as unknown as {
          authoredResources: {
            suppliedServerCredentials: Map<string, unknown>;
          };
        }
      ).authoredResources.suppliedServerCredentials;
    manager.supplyServerCredential({
      setting: PASSWORD,
      server: SERVER,
      credential: { kind: "raw", value: PASTED_VALUE },
    });
    expect(fs.readdirSync(credentialScratchDir)).toHaveLength(1);
    expect(manager.openMountedConfiguration().suppliedCredentials).toEqual([
      PASSWORD,
    ]);
    expect(heldCredentials().size).toBe(1);

    fs.writeFileSync(
      path.join(dataRoot, JOB_FILE_NAMES.config),
      configuration({
        password: "@/no/such/sftp-password",
        host: "sftp.elsewhere.example",
      }),
    );
    const response = manager.openMountedConfiguration();
    expect(response.unreadableCredentials).toEqual([PASSWORD]);
    expect(response.suppliedCredentials).toBeUndefined();
    expect(heldCredentials().size).toBe(0);
    expect(fs.readdirSync(credentialScratchDir)).toEqual([]);
  });

  test.each([
    ["host", { host: "sftp.elsewhere.example" }],
    ["port", { port: 2222 }],
    ["username", { username: "other" }],
  ])(
    "given for the server shown, is refused between a new opening's drop and its read once the file's %s was edited",
    (_label, change) => {
      const { manager, dataRoot, credentialScratchDir } = opened({
        password: "@/no/such/sftp-password",
      });
      fs.writeFileSync(
        path.join(dataRoot, JOB_FILE_NAMES.config),
        configuration({ password: "@/no/such/sftp-password", ...change }),
      );
      manager.clearSuppliedServerCredentials();
      expect(() =>
        manager.supplyServerCredential({
          setting: PASSWORD,
          server: SERVER,
          credential: { kind: "raw", value: PASTED_VALUE },
        }),
      ).toThrow(
        new JobApiConfigError(SUPPLIED_CREDENTIAL_SERVER_CHANGED_MESSAGE),
      );
      expect(fs.readdirSync(credentialScratchDir)).toEqual([]);
      expect(
        manager.openMountedConfiguration().suppliedCredentials,
      ).toBeUndefined();
    },
  );

  test.each([
    ["no server", undefined],
    ["a server without a host", { username: "county" }],
    ["a field beside the server's own", { ...SERVER, path: "/exchange" }],
  ])("is refused where the request names %s", (_label, server) => {
    const { manager } = opened({ password: "@/no/such/sftp-password" });
    expect(() =>
      manager.supplyServerCredential({
        setting: PASSWORD,
        server,
        credential: { kind: "ref", ref: `@${secretFile()}` },
      }),
    ).toThrow(/^server/);
  });

  test("a run of a file naming another port or username is refused with that server", async () => {
    for (const [change, server] of [
      [
        { port: 2222 },
        { host: "sftp.partner.example", port: 2222, username: "county" },
      ],
      [
        { username: "other" },
        { host: "sftp.partner.example", username: "other" },
      ],
    ] as const) {
      const { manager, dataRoot } = opened({
        password: "@/no/such/sftp-password",
      });
      manager.supplyServerCredential({
        setting: PASSWORD,
        server: SERVER,
        credential: { kind: "ref", ref: `@${secretFile()}` },
      });
      fs.writeFileSync(
        path.join(dataRoot, JOB_FILE_NAMES.config),
        configuration({ password: "@/no/such/sftp-password", ...change }),
      );
      await expect(manager.createJob(openedRun)).rejects.toMatchObject({
        name: "HeldCredentialServerChangedError",
        server,
      });
      expect(
        manager.openMountedConfiguration().suppliedCredentials,
      ).toBeUndefined();
    }
  });

  /** A saved primary credential naming `file`. */
  const primary = (credType: "password" | "private_key", file: string) => ({
    credential: { kind: "ref" as const, ref: `@${file}`, credType },
  });

  test.each([
    {
      saved: "another password",
      unreadable: { password: "@/no/such/password" },
      held: [PASSWORD],
      change: (file: string) => primary("password", file),
      stillHeld: [],
    },
    {
      saved: "another private key, which also removes the passphrase",
      unreadable: {
        private_key: "@/no/such/id_ed25519",
        private_key_passphrase: "@/no/such/passphrase",
      },
      held: [PRIVATE_KEY, PASSPHRASE],
      change: (file: string) => primary("private_key", file),
      stillHeld: [],
    },
    {
      saved: "a password in place of the private key and passphrase",
      unreadable: {
        private_key: "@/no/such/id_ed25519",
        private_key_passphrase: "@/no/such/passphrase",
      },
      held: [PRIVATE_KEY, PASSPHRASE],
      change: (file: string) => primary("password", file),
      stillHeld: [],
    },
    {
      saved: "another passphrase, which keeps the private key's",
      unreadable: {
        private_key: "@/no/such/id_ed25519",
        private_key_passphrase: "@/no/such/passphrase",
      },
      held: [PRIVATE_KEY, PASSPHRASE],
      change: (file: string) => ({
        privateKeyPassphrase: { kind: "ref" as const, ref: `@${file}` },
      }),
      stillHeld: [PRIVATE_KEY],
    },
  ])(
    "is dropped when a save writes $saved",
    async ({ unreadable, held, change, stillHeld }) => {
      const { manager, argvFile, credentialScratchDir } = opened(unreadable);
      for (const setting of held)
        manager.supplyServerCredential({
          setting,
          server: SERVER,
          credential: { kind: "raw", value: PASTED_VALUE },
        });
      const replacement = secretFile("replacement");
      const saved = await manager.saveOpenedConfigurationSettings({
        server: change(replacement),
      });

      expect(saved).toMatchObject({ kind: "saved" });
      expect(
        saved.kind === "saved" && saved.connection?.suppliedCredentials,
      ).toEqual(stillHeld.length === 0 ? undefined : stillHeld);
      expect(fs.readdirSync(credentialScratchDir)).toHaveLength(
        stillHeld.length,
      );
      fs.rmSync(replacement);
      expect(
        (await runCredentialTokens(manager, argvFile)).map(
          (token) => token.split("=")[0],
        ),
      ).toEqual(stillHeld.map(() => "--server-private-key"));
    },
  );

  test("is not passed once the file's own reference can be read", async () => {
    const missing = path.join(scratchDir("sftp-later"), "password");
    const { manager, argvFile } = opened({ password: `@${missing}` });
    manager.supplyServerCredential({
      setting: PASSWORD,
      server: SERVER,
      credential: { kind: "ref", ref: `@${secretFile()}` },
    });
    fs.writeFileSync(missing, "now-here\n");
    expect(await runCredentialTokens(manager, argvFile)).toEqual([]);
  });
});
