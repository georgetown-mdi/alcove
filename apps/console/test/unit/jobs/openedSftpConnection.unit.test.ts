import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import {
  JobManager,
  SUPPLIED_CREDENTIAL_DURING_SAVE_MESSAGE,
} from "@jobs/jobManager";
import {
  setupSftpCredentialScratchDir,
  sweepPastedCredentials,
} from "@jobs/sftpScratch";
import { ConfigurationLoadRefusedError } from "@jobs/configLoad";
import { JobApiConfigError } from "@jobs/gate";
import { SUPPLIED_CREDENTIAL_SERVER_CHANGED_MESSAGE } from "@jobs/authoredResources";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  validLinkageTerms,
} from "../../utils/jobFixtures";
import { stubPlatform } from "../../utils/stubPlatform";

// The account's signing folder is the POSIX one under a stubbed Windows
// platform, so a Linux machine can hold the key.
vi.mock(
  "@alcove/cli-contract/signing-identity-location",
  async (importOriginal) => {
    const { posixSigningFolder } =
      await import("../../utils/posixSigningFolder");
    return posixSigningFolder(await importOriginal());
  },
);

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  removeScratchDirs();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const FINGERPRINT = `SHA256:${"A".repeat(43)}`;
const OTHER_FINGERPRINT = `SHA256:${"B".repeat(42)}A`;
/** The server {@link opened}'s file names, as the page shows it. */
const SERVER = { host: "sftp.example.org", port: 2222, username: "agency" };

interface Opened {
  root: string;
  secrets: string;
  pasted: string;
  manager: JobManager;
  text: () => string;
  server: () => Record<string, unknown>;
}

/** The pasted credentials in `folder`, without the records beside them. */
function credentialsIn(folder: string): Array<string> {
  return fs.readdirSync(folder).filter((name) => !name.includes("."));
}

/** An opened sftp `alcove.yaml` signing in with a password file in the secrets
 * folder, and the manager that opened it. */
function opened(
  server: (secrets: string) => string = (secrets) =>
    `password: "@${path.join(secrets, "password.txt")}" # rotated yearly`,
): Opened {
  const root = scratchDir("opened-sftp");
  const secrets = scratchDir("secrets");
  const pasted = scratchDir("pasted");
  fs.writeFileSync(path.join(secrets, "password.txt"), "placeholder-one\n");
  fs.writeFileSync(path.join(secrets, "id_key"), "placeholder-key\n");
  fs.writeFileSync(path.join(secrets, "phrase.txt"), "placeholder-two\n");
  const configPath = path.join(root, "alcove.yaml");
  fs.writeFileSync(
    configPath,
    [
      "# agreed with the county in March",
      "connection:",
      "  channel: sftp",
      "  server:",
      "    host: sftp.example.org # the county's server",
      "    port: 2222",
      "    username: agency",
      "    path: /exchange",
      `    host_key_fingerprint: "${FINGERPRINT}"`,
      ...server(secrets)
        .split("\n")
        .map((line) => `    ${line}`),
      stringifyYaml(snakeizeKeys({ linkageTerms: validLinkageTerms() })),
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(root, ".alcove.key"),
    JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
    { mode: 0o600 },
  );
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    jobSecretsDir: secrets,
    credentialScratchDir: pasted,
    childEnv: {},
  });
  managers.push(manager);
  manager.openMountedConfiguration();
  const text = () => fs.readFileSync(configPath, "utf8");
  return {
    root,
    secrets,
    pasted,
    manager,
    text,
    server: () =>
      (parseYaml(text()) as { connection: { server: Record<string, unknown> } })
        .connection.server,
  };
}

describe("changing the SFTP connection of an opened configuration", () => {
  test("writes only what changed, keeping comments and every other line", async () => {
    const { manager, text } = opened();
    const before = text();
    const result = await manager.saveOpenedConfigurationSettings({
      server: { host: "sftp2.example.org", port: null },
    });
    expect(result).toMatchObject({
      kind: "saved",
      warnings: [],
      connection: {
        server: {
          host: "sftp2.example.org",
          path: "/exchange",
          username: "agency",
          credentialMethod: "password",
        },
      },
    });
    expect(text()).toBe(
      before
        .replace("host: sftp.example.org", "host: sftp2.example.org")
        .replace("    port: 2222\n", ""),
    );
  });

  test("writes the username, separate folders and fingerprints", async () => {
    const { manager, server } = opened();
    const result = await manager.saveOpenedConfigurationSettings({
      retainFiles: true,
      timestampInFilename: true,
      locklessRendezvous: true,
      server: {
        username: "agency2",
        path: null,
        inboundPath: "/in",
        outboundPath: "/out",
        hostKeyFingerprint: [FINGERPRINT, OTHER_FINGERPRINT],
      },
    });
    expect(result.kind).toBe("saved");
    expect(server()).toMatchObject({
      username: "agency2",
      inbound_path: "/in",
      outbound_path: "/out",
      host_key_fingerprint: [FINGERPRINT, OTHER_FINGERPRINT],
    });
    expect(server()).not.toHaveProperty("path");
  });

  test("a save that changes nothing leaves the bytes as they were", async () => {
    const { manager, text } = opened();
    const before = text();
    expect(
      await manager.saveOpenedConfigurationSettings({
        server: { host: "sftp.example.org", inboundPath: null },
      }),
    ).toEqual({ kind: "unchanged" });
    expect(
      await manager.saveOpenedConfigurationSettings({ server: {} }),
    ).toEqual({ kind: "unchanged" });
    expect(text()).toBe(before);
  });

  test("another credential file replaces the sign-in method and is written as its path", async () => {
    const { manager, secrets, server, text } = opened(
      (dir) =>
        `password: "@${path.join(dir, "password.txt")}"\nkeyboard_interactive: true`,
    );
    const result = await manager.saveOpenedConfigurationSettings({
      server: {
        keyboardInteractive: null,
        credential: {
          kind: "mountRef",
          mount: "secrets",
          subPath: ["id_key"],
          credType: "private_key",
        },
        privateKeyPassphrase: {
          kind: "ref",
          ref: `@${path.join(secrets, "phrase.txt")}`,
        },
      },
    });
    expect(result.kind).toBe("saved");
    expect(server()).toMatchObject({
      private_key: `@${fs.realpathSync(path.join(secrets, "id_key"))}`,
      private_key_passphrase: `@${path.join(secrets, "phrase.txt")}`,
    });
    expect(server()).not.toHaveProperty("password");
    expect(server()).not.toHaveProperty("keyboard_interactive");
    expect(text()).not.toContain("placeholder");
    expect(JSON.stringify(result)).not.toContain(secrets);
  });

  /** A server signing in with a private key and its passphrase. */
  const keyWithPassphrase = (dir: string) =>
    `private_key: "@${path.join(dir, "id_key")}"\n` +
    `private_key_passphrase: "@${path.join(dir, "phrase.txt")}"`;

  test("a passphrase stays in the file, and out of the answer, while none is chosen", async () => {
    const { manager, secrets, server } = opened(keyWithPassphrase);
    const saved = await manager.saveOpenedConfigurationSettings({
      server: { host: "sftp2.example.org" },
    });
    expect(server()).toMatchObject({
      host: "sftp2.example.org",
      private_key_passphrase: `@${path.join(secrets, "phrase.txt")}`,
    });
    for (const answer of [saved, manager.openMountedConfiguration()])
      expect(JSON.stringify(answer)).not.toContain("phrase.txt");
  });

  test("a passphrase file chosen alone keeps the private key", async () => {
    const { manager, root, secrets, server } = opened(keyWithPassphrase);
    fs.writeFileSync(path.join(root, "phrase-2.txt"), "placeholder-three\n");
    const result = await manager.saveOpenedConfigurationSettings({
      server: {
        privateKeyPassphrase: {
          kind: "mountRef",
          mount: "folder",
          subPath: ["phrase-2.txt"],
        },
      },
    });
    expect(result).toMatchObject({
      kind: "saved",
      warnings: [expect.stringContaining("private key passphrase")],
    });
    expect(server()).toMatchObject({
      private_key: `@${path.join(secrets, "id_key")}`,
      private_key_passphrase: "@phrase-2.txt",
    });
  });

  test("a pasted passphrase is kept while the file names it, beside a pasted key, and each is deleted once replaced", async () => {
    const { manager, root, pasted, secrets, server, text } =
      opened(keyWithPassphrase);
    const phrase = (value: string) => ({ kind: "raw" as const, value });
    const saved = await manager.saveOpenedConfigurationSettings({
      server: {
        credential: { ...phrase("pasted-key"), credType: "private_key" },
        privateKeyPassphrase: phrase("pasted-phrase"),
      },
    });
    expect(saved.kind).toBe("saved");
    const held = () =>
      credentialsIn(pasted)
        .map((name) => fs.readFileSync(path.join(pasted, name), "utf8"))
        .sort();
    expect(held()).toEqual(["pasted-key", "pasted-phrase"]);
    expect(text() + JSON.stringify(saved)).not.toMatch(/pasted-(key|phrase)/);

    await manager.shutdown();
    sweepPastedCredentials(pasted, root);
    setupSftpCredentialScratchDir(pasted, root, []);
    expect(held()).toEqual(["pasted-key", "pasted-phrase"]);
    const restarted = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      credentialScratchDir: pasted,
      childEnv: {},
    });
    managers.push(restarted);
    expect(restarted.openMountedConfiguration()).not.toHaveProperty(
      "unreadableCredentials",
    );

    await restarted.saveOpenedConfigurationSettings({
      server: { privateKeyPassphrase: phrase("pasted-again") },
    });
    expect(held()).toEqual(["pasted-again", "pasted-key"]);
    await restarted.saveOpenedConfigurationSettings({
      server: {
        credential: {
          kind: "ref",
          ref: `@${path.join(secrets, "id_key")}`,
          credType: "private_key",
        },
      },
    });
    expect(server()).not.toHaveProperty("private_key_passphrase");
    expect(fs.readdirSync(pasted)).toEqual([]);
  });

  test("a passphrase naming one of the console's own files is refused, and a passphrase pasted beside a refused key is deleted", async () => {
    const { manager, root, pasted, text } = opened(keyWithPassphrase);
    const before = text();
    const ownFile = {
      kind: "ref" as const,
      ref: `@${path.join(root, ".alcove.key")}`,
    };
    const pastedPhrase = { kind: "raw" as const, value: "pasted-phrase" };
    for (const server of [
      { privateKeyPassphrase: ownFile },
      {
        credential: { ...ownFile, credType: "private_key" as const },
        privateKeyPassphrase: pastedPhrase,
      },
    ])
      await expect(
        manager.saveOpenedConfigurationSettings({ server }),
      ).rejects.toThrow("the exchange's key file");
    expect(text()).toBe(before);
    expect(fs.readdirSync(pasted)).toEqual([]);
  });

  test("another private key drops the passphrase of the one it replaces", async () => {
    const { manager, server } = opened(keyWithPassphrase);
    await manager.saveOpenedConfigurationSettings({
      server: {
        credential: {
          kind: "raw",
          value: "pasted-key",
          credType: "private_key",
        },
      },
    });
    expect(server()).not.toHaveProperty("private_key_passphrase");
  });

  test("a pasted credential is written as its file's path, and replacing it deletes the file", async () => {
    const { manager, pasted, server, secrets, text } = opened();
    const paste = (value: string) =>
      manager.saveOpenedConfigurationSettings({
        server: { credential: { kind: "raw", value, credType: "password" } },
      });
    expect((await paste("pasted-one")).kind).toBe("saved");
    const [first] = credentialsIn(pasted);
    expect(server().password).toBe(`@${path.join(pasted, first)}`);
    expect(text()).not.toContain("pasted-one");
    expect((await paste("pasted-two")).kind).toBe("saved");
    const [second, ...others] = credentialsIn(pasted);
    expect(others).toEqual([]);
    expect(fs.readFileSync(path.join(pasted, second), "utf8")).toBe(
      "pasted-two",
    );
    await manager.saveOpenedConfigurationSettings({
      server: {
        credential: {
          kind: "ref",
          ref: `@${path.join(secrets, "password.txt")}`,
          credType: "password",
        },
      },
    });
    expect(fs.readdirSync(pasted)).toEqual([]);
    expect(fs.existsSync(path.join(secrets, "password.txt"))).toBe(true);
  });

  test("after a restart the saved credential is read, and saving another deletes it", async () => {
    const { manager, root, pasted, server } = opened();
    await manager.saveOpenedConfigurationSettings({
      server: {
        credential: { kind: "raw", value: "pasted-one", credType: "password" },
      },
    });
    const [first] = credentialsIn(pasted);
    await manager.shutdown();
    sweepPastedCredentials(pasted, root);

    setupSftpCredentialScratchDir(pasted, root, []);
    const restarted = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      credentialScratchDir: pasted,
      childEnv: {},
    });
    managers.push(restarted);
    expect(restarted.openMountedConfiguration()).not.toHaveProperty(
      "unreadableCredentials",
    );
    expect(server().password).toBe(`@${path.join(pasted, first)}`);
    await restarted.saveOpenedConfigurationSettings({
      server: {
        credential: { kind: "raw", value: "pasted-two", credType: "password" },
      },
    });
    const left = credentialsIn(pasted);
    expect(left).toHaveLength(1);
    expect(left).not.toContain(first);
  });

  test("a credential pasted for a run alone is deleted at the console's stop", async () => {
    const { manager, root, pasted } = opened(
      () => 'password: "@/no/such/file"',
    );
    manager.supplyServerCredential({
      setting: "connection.server.password",
      server: SERVER,
      credential: { kind: "raw", value: "pasted-one" },
    });
    // Another release leaves what the console still holds.
    manager.clearAuthoredSftpServer();
    expect(fs.readdirSync(pasted)).toHaveLength(1);
    await manager.shutdown();
    sweepPastedCredentials(pasted, root);
    expect(fs.readdirSync(pasted)).toEqual([]);
  });

  test("a refused save leaves the file and no pasted credential", async () => {
    const { manager, pasted, text } = opened();
    const before = text();
    const result = await manager.saveOpenedConfigurationSettings({
      server: {
        path: null,
        inboundPath: "/same",
        outboundPath: "/same",
        credential: { kind: "raw", value: "pasted-one", credType: "password" },
      },
    });
    expect(result.kind).toBe("edit-refused");
    expect(JSON.stringify(result)).not.toContain("pasted-one");
    expect(text()).toBe(before);
    expect(fs.readdirSync(pasted)).toEqual([]);
  });

  test("separate folders are refused while the file does not keep every exchange file", async () => {
    const { manager, text } = opened();
    const before = text();
    const result = await manager.saveOpenedConfigurationSettings({
      server: { path: null, inboundPath: "/in", outboundPath: "/out" },
    });
    expect(result.kind).toBe("edit-refused");
    expect(text()).toBe(before);
  });

  test("a credential naming one of the console's own files, or no file, is refused", async () => {
    const { manager, root, text } = opened();
    const before = text();
    for (const ref of [path.join(root, ".alcove.key"), "/nowhere/password"])
      await expect(
        manager.saveOpenedConfigurationSettings({
          server: {
            credential: { kind: "ref", ref: `@${ref}`, credType: "password" },
          },
        }),
      ).rejects.toThrow(JobApiConfigError);
    expect(text()).toBe(before);
  });

  test("on Windows the account's signing key is refused as the credential", async () => {
    const { manager, secrets, pasted, text } = opened();
    const before = text();
    // In the secrets folder and named from it: a typed POSIX path is refused
    // for its form under Windows, before the file it names is looked at.
    const subPath = ["alcove", "alcove-signing-identity.json"];
    const accountKey = path.join(secrets, ...subPath);
    fs.mkdirSync(path.dirname(accountKey));
    fs.writeFileSync(accountKey, "PRIVATE");
    vi.stubEnv("XDG_CONFIG_HOME", secrets);
    vi.stubEnv("ALCOVE_SIGNING_DIR", "");
    stubPlatform("win32");
    await expect(
      manager.saveOpenedConfigurationSettings({
        server: {
          credential: {
            kind: "mountRef",
            mount: "secrets",
            subPath,
            credType: "password",
          },
        },
      }),
    ).rejects.toThrow("your signing key");
    expect(text()).toBe(before);
    expect(fs.readdirSync(pasted)).toEqual([]);
  });

  // A signed save of a file naming no identity file reads one, which is where
  // the save yields, so a change made once the call returns lands during it.
  const signedPaste = {
    signingMode: "certificate",
    server: {
      credential: { kind: "raw", value: "pasted-one", credType: "password" },
    },
  } as const;
  const changedRefusal = {
    kind: "refused",
    reason: "configuration-changed",
  };

  test("a file changed during the edit is refused and left as it was changed", async () => {
    const { manager, root, pasted, text } = opened();
    const changed = text().replace("sftp.example.org", "edited.example.org");
    const saving = manager.saveOpenedConfigurationSettings(signedPaste);
    fs.writeFileSync(path.join(root, "alcove.yaml"), changed);
    expect(await saving).toMatchObject(changedRefusal);
    expect(text()).toBe(changed);
    expect(fs.readdirSync(pasted)).toEqual([]);
  });

  test("a file removed during the edit leaves no pasted credential", async () => {
    const { manager, root, pasted } = opened();
    const saving = manager.saveOpenedConfigurationSettings(signedPaste);
    expect(credentialsIn(pasted)).toHaveLength(1);
    fs.rmSync(path.join(root, "alcove.yaml"));
    expect(await saving).toMatchObject(changedRefusal);
    expect(fs.readdirSync(pasted)).toEqual([]);
  });

  test("a pasted credential the file names through a link is kept", async () => {
    const { manager, root, secrets, pasted, text } = opened();
    await manager.saveOpenedConfigurationSettings({
      server: {
        credential: { kind: "raw", value: "pasted-one", credType: "password" },
      },
    });
    const [held] = credentialsIn(pasted);
    const link = path.join(secrets, "linked.txt");
    fs.symlinkSync(path.join(pasted, held), link);
    fs.writeFileSync(
      path.join(root, "alcove.yaml"),
      text().replace(path.join(pasted, held), link),
    );
    manager.openMountedConfiguration();
    expect(
      await manager.saveOpenedConfigurationSettings({ csvDelimiter: ";" }),
    ).toMatchObject({ kind: "saved" });
    expect(credentialsIn(pasted)).toEqual([held]);
  });

  test.each(["/secrets/pw", "\\secrets\\pw"])(
    "on Windows the typed path %s is refused without being repeated",
    async (typed) => {
      const { manager, text } = opened();
      const before = text();
      stubPlatform("win32");
      const reference = `@${typed}`;
      for (const [server, setting] of [
        [
          {
            credential: { kind: "ref", ref: reference, credType: "password" },
          },
          "connection.server.password",
        ],
        [
          {
            credential: {
              kind: "ref",
              ref: reference,
              credType: "private_key",
            },
          },
          "connection.server.private_key",
        ],
        [
          { privateKeyPassphrase: { kind: "ref", ref: reference } },
          "connection.server.private_key_passphrase",
        ],
      ] as const)
        await expect(
          manager.saveOpenedConfigurationSettings({ server }),
        ).rejects.toThrow(
          new JobApiConfigError(
            `${setting} must reference a path that starts with a drive ` +
              "letter or \\\\server\\share after the @",
          ),
        );
      expect(text()).toBe(before);
    },
  );

  test("a changed server drops the credential chosen for the one before", async () => {
    const { manager } = opened(() => 'password: "@/nowhere/password.txt"');
    manager.supplyServerCredential({
      setting: "connection.server.password",
      server: SERVER,
      credential: { kind: "raw", value: "pasted-one" },
    });
    const moved = await manager.saveOpenedConfigurationSettings({
      server: { path: "/exchange2" },
    });
    expect(moved).toMatchObject({
      connection: { suppliedCredentials: ["connection.server.password"] },
    });
    const changed = await manager.saveOpenedConfigurationSettings({
      server: { host: "sftp2.example.org" },
    });
    expect(changed).toMatchObject({
      connection: { unreadableCredentials: ["connection.server.password"] },
    });
    expect(changed).not.toHaveProperty("connection.suppliedCredentials");
  });

  const KEY = "connection.server.private_key";
  const PASSPHRASE = "connection.server.private_key_passphrase";
  const paste = (manager: JobManager, setting: string, server = SERVER) =>
    manager.supplyServerCredential({
      setting,
      server,
      credential: { kind: "raw", value: "pasted-one" },
    });
  /** An opened file whose key and passphrase the run cannot read, with one
   * pasted for each. */
  function openedHoldingBoth(): Opened {
    const file = opened(() =>
      [
        'private_key: "@/no/such/id_key"',
        'private_key_passphrase: "@/no/such/phrase"',
      ].join("\n"),
    );
    for (const setting of [KEY, PASSPHRASE]) paste(file.manager, setting);
    expect(credentialsIn(file.pasted)).toHaveLength(2);
    return file;
  }

  test.each([
    { changed: "host", server: { host: "sftp2.example.org" } },
    { changed: "port", server: { port: 2200 } },
    { changed: "username", server: { username: "other" } },
  ])(
    "a credential given for the server before a saved $changed is refused once the save has ended",
    async ({ server }) => {
      const { manager, pasted } = openedHoldingBoth();
      expect(
        await manager.saveOpenedConfigurationSettings({ server }),
      ).toMatchObject({ kind: "saved" });
      expect(() => paste(manager, KEY)).toThrow(
        new JobApiConfigError(SUPPLIED_CREDENTIAL_SERVER_CHANGED_MESSAGE),
      );
      expect(credentialsIn(pasted)).toEqual([]);
      expect(
        manager.openMountedConfiguration().suppliedCredentials,
      ).toBeUndefined();
    },
  );

  test.each([
    { changed: "host", server: { host: "sftp2.example.org" }, held: 0 },
    { changed: "port", server: { port: 2200 }, held: 0 },
    { changed: "username", server: { username: "other" }, held: 0 },
    { changed: "directory alone", server: {}, path: "/other", held: 2 },
  ])(
    "a saved $changed the console cannot open again leaves $held credentials held",
    async ({ server, path: directory, held }) => {
      const { manager, pasted } = openedHoldingBoth();
      vi.spyOn(
        manager as unknown as { openAndKeepConfiguration: () => unknown },
        "openAndKeepConfiguration",
      ).mockImplementationOnce(() => {
        throw new ConfigurationLoadRefusedError("Fix it, then open it again.");
      });
      expect(
        await manager.saveOpenedConfigurationSettings({
          server: { ...server, ...(directory && { path: directory }) },
        }),
      ).toMatchObject({ kind: "saved", reopenRefusal: expect.any(String) });
      expect(credentialsIn(pasted)).toHaveLength(held);
      expect(paste(manager, KEY, { ...SERVER, ...server }).supplied).toEqual(
        held === 0 ? [KEY] : [KEY, PASSPHRASE],
      );
    },
  );

  test("a credential supplied while a save runs is refused, and nothing of it is kept", async () => {
    const { manager, pasted } = openedHoldingBoth();
    const saving = manager.saveOpenedConfigurationSettings({
      server: { host: "sftp2.example.org" },
    });
    expect(() => paste(manager, KEY)).toThrow(
      new JobApiConfigError(SUPPLIED_CREDENTIAL_DURING_SAVE_MESSAGE),
    );
    expect(await saving).toMatchObject({ kind: "saved" });
    expect(credentialsIn(pasted)).toEqual([]);
    expect(
      paste(manager, KEY, { ...SERVER, host: "sftp2.example.org" }).supplied,
    ).toEqual([KEY]);
  });
});
