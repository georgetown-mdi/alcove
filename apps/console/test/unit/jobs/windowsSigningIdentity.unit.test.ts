import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { waitFor } from "@alcove/testkit/waitFor";

import {
  consoleSigningIdentityLocation,
  consoleSigningIdentityPaths,
  defaultSigningIdentity,
  resolveSigningIdentityPath,
  signingIdentityPath,
} from "@jobs/signingIdentity";
import { AuthoredResources } from "@jobs/authoredResources";
import { JobManager } from "@jobs/jobManager";
import { openMountedConfiguration } from "@jobs/configLoad";
import { validateAuthoredSftpServer } from "@jobs/sftpServer";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
  TEST_INVITE_INPUT_NAME,
  VALID_SHARED_SECRET,
  acceptStubEnv,
  inviteInputDir,
  inviteStubEnv,
  openedConfigurationRun,
  testHeldInvitations,
  validFiledropAcceptanceIntent,
  validIntent,
  validLinkageTerms,
  validWebrtcInvitationRequest,
} from "../../utils/jobFixtures";
import { stubIcacls } from "../../utils/stubIcacls";
import { stubPlatform } from "../../utils/stubPlatform";

// The platform is stubbed as Windows and the account's folder is the POSIX one
// under a scratch XDG_CONFIG_HOME, so a Linux machine can hold it. Where
// %LOCALAPPDATA% puts that folder is locateSigningIdentity's own test, and
// scripts/packaged-console-smoke.mjs shows it on Windows.
vi.mock(
  "@alcove/cli-contract/signing-identity-location",
  async (importOriginal) => {
    const { posixSigningFolder } =
      await import("../../utils/posixSigningFolder");
    return posixSigningFolder(await importOriginal());
  },
);

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];

let configHome: string;
let dataRoot: string;
let accountKey: string;
let folderKey: string;

beforeEach(() => {
  configHome = scratchDir("windows-account");
  dataRoot = scratchDir("windows-data");
  accountKey = path.join(configHome, "alcove", "alcove-signing-identity.json");
  folderKey = signingIdentityPath(dataRoot);
  vi.stubEnv("XDG_CONFIG_HOME", configHome);
  vi.stubEnv("ALCOVE_SIGNING_DIR", "");
  stubPlatform("win32");
  stubIcacls(scratchDir("windows-icacls"));
});

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  cleanup();
});

/** The image, with nothing mounted at the folder it names. */
function inImageUnmounted(): void {
  stubPlatform("linux");
  vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(configHome, "not-mounted"));
}

/** Put a file at `file` which does not read as a signing identity, so that only
 * its place tells the console what it is. */
function putKey(file: string, content = "PRIVATE"): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function makeManager(
  sharedFolder: string,
  childEnv: NodeJS.ProcessEnv = {},
): JobManager {
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: sharedFolder,
    childEnv: { STUB_FD3_EVENTS: JSON.stringify([]), ...childEnv },
  });
  managers.push(manager);
  return manager;
}

/** A create of the opened configuration, whose shared folder is
 * `sharedFolder`. */
function openedOver(sharedFolder: string) {
  return openedConfigurationRun(dataRoot, validIntent(), { sharedFolder });
}

/** The linkage terms of {@link validIntent}, as JSON flow lines. */
function linkageTermsLines(): Array<string> {
  return Object.entries(snakeKeys(validIntent().linkageTerms)).map(
    ([key, value]) => `  ${key}: ${JSON.stringify(value)}`,
  );
}

function snakeKeys(value: unknown): Record<string, unknown> {
  const convert = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(convert);
    if (typeof item !== "object" || item === null) return item;
    return Object.fromEntries(
      Object.entries(item).map(([key, inner]) => [
        key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
        convert(inner),
      ]),
    );
  };
  return convert(value) as Record<string, unknown>;
}

describe("the default signing identity on Windows", () => {
  test("is in the account's folder, made or not", () => {
    expect(defaultSigningIdentity(dataRoot)).toEqual({
      path: accountKey,
      inSigningFolder: true,
      folderInImage: false,
      alsoInWorkingFolder: false,
    });
    putKey(accountKey);
    expect(defaultSigningIdentity(dataRoot).path).toBe(accountKey);
    expect(
      resolveSigningIdentityPath({
        dataRoot,
        secretsDir: undefined,
        location: undefined,
      }),
    ).toBe(accountKey);
  });

  test("is the working folder's key while the account's folder has none", () => {
    putKey(folderKey);
    expect(defaultSigningIdentity(dataRoot)).toEqual({
      path: folderKey,
      inSigningFolder: false,
      folderInImage: false,
      alsoInWorkingFolder: false,
    });
    putKey(accountKey, "OTHER");
    expect(defaultSigningIdentity(dataRoot)).toEqual({
      path: accountKey,
      inSigningFolder: true,
      folderInImage: false,
      alsoInWorkingFolder: true,
    });
    expect(consoleSigningIdentityPaths(dataRoot)).toEqual([
      folderKey,
      accountKey,
    ]);
  });

  test("is the one location a configuration names as the console's default", () => {
    const mounts = { dataRoot, secretsDir: undefined };
    putKey(folderKey);
    expect(consoleSigningIdentityLocation(folderKey, mounts)).toEqual({
      mount: "folder",
    });
    putKey(accountKey, "OTHER");
    expect(consoleSigningIdentityLocation(accountKey, mounts)).toEqual({
      mount: "folder",
    });
    expect(consoleSigningIdentityLocation(folderKey, mounts)).toEqual({
      mount: "configuration",
      identityFile: folderKey,
    });
  });

  test("is the working folder's in the image with no signing folder mounted, whatever the account's folder holds", () => {
    inImageUnmounted();
    putKey(accountKey);
    expect(defaultSigningIdentity(dataRoot)).toEqual({
      path: folderKey,
      inSigningFolder: false,
      folderInImage: false,
      alsoInWorkingFolder: false,
    });
    expect(consoleSigningIdentityPaths(dataRoot)).toEqual([folderKey]);
  });
});

describe("what covers the account's signing identity on Windows", () => {
  test("a run whose shared folder holds the account's folder is warned of, and starts", async () => {
    putKey(accountKey);
    const manager = makeManager(configHome);
    expect(
      manager.signingKeysInSharedFolders({ sharedFolders: "console" }),
    ).toEqual([{ place: "signingFolder" }]);
    await expect(
      manager.createJob(openedOver(configHome)),
    ).resolves.toBeDefined();
  });

  test.each([
    {
      platform: "win32",
      place: "signingFolder",
      enter: () => undefined,
      keyPlace: () => accountKey,
    },
    {
      platform: "linux",
      place: "workingFolder",
      enter: inImageUnmounted,
      keyPlace: () => folderKey,
    },
  ] as const)(
    "a run whose shared folder holds the file the $platform default key's name links to is warned of",
    ({ place, enter, keyPlace }) => {
      enter();
      const shared = scratchDir("windows-shared");
      putKey(path.join(shared, "key.json"));
      fs.mkdirSync(path.dirname(keyPlace()), { recursive: true });
      fs.symlinkSync(path.join(shared, "key.json"), keyPlace());
      expect(
        makeManager(shared).signingKeysInSharedFolders({
          sharedFolders: "console",
        }),
      ).toEqual([{ place }]);
    },
  );

  test("a run of an opened configuration sharing the account's folder is reported before the key is made, refuses the key, and is warned of once one is there", async () => {
    const elsewhere = scratchDir("windows-shared");
    const openShared = (sharedFolder: string): void => {
      fs.writeFileSync(
        path.join(dataRoot, "alcove.yaml"),
        [
          "connection:",
          "  channel: filedrop",
          `  path: ${JSON.stringify(sharedFolder)}`,
          "linkage_terms:",
          ...linkageTermsLines(),
          "",
        ].join("\n"),
      );
    };
    fs.writeFileSync(
      path.join(dataRoot, ".alcove.key"),
      JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
      { mode: 0o600 },
    );
    const manager = makeManager(elsewhere);
    const { sharedSecret: _omitted, ...intent } = validIntent();
    const openedRun = { ...intent, mountedConfigurationOpened: true };

    const holds = (sharedFolder: string) => {
      openShared(sharedFolder);
      const { response } = openMountedConfiguration(dataRoot);
      expect(JSON.stringify(response)).not.toContain(sharedFolder);
      return {
        keyFolder: response.sharedFolderHoldsKeyFolder === true,
        workingFolder: response.sharedFolderHoldsWorkingFolder === true,
      };
    };
    const keyFolder = path.dirname(accountKey);
    expect(holds(elsewhere)).toEqual({
      keyFolder: false,
      workingFolder: false,
    });
    expect(holds(dataRoot)).toEqual({ keyFolder: false, workingFolder: true });
    fs.mkdirSync(keyFolder, { recursive: true });
    const link = path.join(scratchDir("windows-link"), "shared");
    fs.symlinkSync(keyFolder, link);
    for (const holder of [keyFolder, link, configHome])
      expect(holds(holder)).toEqual({ keyFolder: true, workingFolder: false });
    const makeKey = (
      sharedFolders?: "console" | "configuration",
    ): Promise<unknown> =>
      manager.resolveSigningFingerprint({
        identityLabel: "Agency A",
        ...(sharedFolders !== undefined ? { sharedFolders } : {}),
      });
    const shared = (sharedFolders: "console" | "configuration") =>
      manager.signingKeysInSharedFolders({ sharedFolders });
    await expect(makeKey("configuration")).resolves.toEqual({
      kind: "sharedFolder",
    });
    expect(fs.existsSync(accountKey)).toBe(false);
    expect(shared("configuration")).toEqual([]);
    await expect(makeKey("console")).resolves.toMatchObject({
      kind: "ok",
      created: true,
    });
    expect(fs.existsSync(accountKey)).toBe(true);
    expect(shared("configuration")).toEqual([{ place: "signingFolder" }]);
    expect(shared("console")).toEqual([]);
    await expect(manager.createJob(openedRun)).resolves.toBeDefined();
  });

  test("a run that shares the working folder is warned of for the key left there alone", () => {
    putKey(accountKey);
    const manager = makeManager(dataRoot);
    const shared = () =>
      manager.signingKeysInSharedFolders({ sharedFolders: "console" });
    putKey(folderKey, "OTHER");
    expect(shared()).toEqual([{ place: "workingFolder" }]);
    fs.rmSync(folderKey);
    expect(shared()).toEqual([]);
  });

  test("a key is not created in the account's folder while a run shares it", async () => {
    const manager = makeManager(configHome, {
      STUB_DELAY_MS: "5000",
    });
    await manager.createJob(openedOver(configHome));
    await expect(
      manager.resolveSigningFingerprint({
        identityLabel: "Agency A",
      }),
    ).resolves.toEqual({ kind: "openExchange" });
  });

  test("a key is created there while a run shares the working folder", async () => {
    const manager = makeManager(dataRoot, {
      STUB_DELAY_MS: "300",
    });
    const id = await manager.createJob(openedOver(dataRoot));
    await expect(
      manager.resolveSigningFingerprint({
        identityLabel: "Agency A",
      }),
    ).resolves.toMatchObject({ kind: "ok", created: true });
    await waitFor(() => manager.getJob(id)?.terminal !== null);
  });

  test("an authored connection naming it as a credential is refused", () => {
    putKey(accountKey);
    const author = (file: string): unknown =>
      validateAuthoredSftpServer(
        {
          host: "sftp.partner.example",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
          credential: { kind: "ref", ref: `@${file}`, credType: "password" },
        },
        dataRoot,
        [],
      );
    const link = path.join(scratchDir("windows-link"), "innocent.txt");
    fs.symlinkSync(accountKey, link);
    for (const file of [accountKey, link])
      expect(() => author(file)).toThrow("your signing key");
  });

  /** An opened sftp `alcove.yaml` with `password` as its credential. */
  function writeSftpConfiguration(password: string): void {
    fs.writeFileSync(
      path.join(dataRoot, "alcove.yaml"),
      [
        "connection:",
        "  channel: sftp",
        "  server:",
        "    host: sftp.partner.example",
        "    username: agency",
        `    host_key_fingerprint: "${TEST_HOST_KEY_FINGERPRINT}"`,
        `    password: "@${password}"`,
        "    path: /drop",
        "linkage_terms:",
        ...linkageTermsLines(),
        "",
      ].join("\n"),
    );
  }

  test("an opened configuration naming it as a credential is told so, and it is refused as the replacement", () => {
    putKey(accountKey);
    writeSftpConfiguration(accountKey);
    expect(
      openMountedConfiguration(dataRoot).response.consoleOwnedCredentials,
    ).toEqual(["connection.server.password"]);

    writeSftpConfiguration("/nowhere/password");
    const authored = new AuthoredResources(
      { dataRoot, jobSecretsDir: undefined, credentialScratchDir: undefined },
      {
        rendezvousLegs: () => [],
        openedDocument: () => undefined,
        shutdownCompleted: () => false,
      },
    );
    expect(() =>
      authored.supplyServerCredential({
        setting: "connection.server.password",
        server: { host: "sftp.partner.example", username: "agency" },
        credential: { kind: "ref", ref: `@${accountKey}` },
      }),
    ).toThrow("your signing key");
  });

  test("the input listing leaves it out, and does so nowhere else", () => {
    putKey(accountKey);
    const manager = makeManager(dataRoot);
    expect([...manager.referencedCredentialPaths()]).toEqual([
      fs.realpathSync(accountKey),
    ]);
    inImageUnmounted();
    expect([...manager.referencedCredentialPaths()]).toEqual([]);
  });
});

// The two places the default key is, one per code path, under the console's
// own checks whichever platform runs the test.
describe("a run over an alcove.yaml kept in the working folder", () => {
  type Started = "invitation" | "acceptance";

  /** Start a filedrop run over a kept alcove.yaml naming `folders`, on a
   * console whose own shared folder is another, and leave it running. */
  async function keptFileRun(
    started: Started,
    folders: Record<string, string>,
  ): Promise<JobManager> {
    fs.writeFileSync(
      path.join(dataRoot, "alcove.yaml"),
      [
        "connection:",
        "  channel: filedrop",
        ...Object.entries(folders).map(
          ([key, folder]) => `  ${key}: ${JSON.stringify(folder)}`,
        ),
        // A pair of folders is valid in retain mode alone.
        ...("path" in folders
          ? []
          : [
              "  options: { retain_files: true, lockless_rendezvous: true, " +
                "timestamp_in_filename: true }",
            ]),
        "linkage_terms:",
        ...linkageTermsLines(),
        "",
      ].join("\n"),
    );
    const manager = new JobManager({
      dataRoot,
      binaryPath: STUB_CLI_PATH,
      jobRendezvousDir: scratchDir("console-shared"),
      jobInputDir: inviteInputDir(scratchDir),
      heldInvitations: testHeldInvitations(),
      childEnv: {
        ...(await inviteStubEnv()),
        ...acceptStubEnv(),
        STUB_FD3_EVENTS: JSON.stringify([]),
        STUB_DELAY_MS: "1000",
      },
    });
    managers.push(manager);
    if (started === "acceptance") {
      await manager.createJob(validFiledropAcceptanceIntent());
      return manager;
    }
    const { signalingServer: _server, ...request } =
      validWebrtcInvitationRequest();
    await manager.mintInvitation({ ...request, channel: "filedrop" });
    await manager.createJob({
      channel: "filedrop",
      side: "inviter",
      linkageTerms: validLinkageTerms(),
      sharedSecret: VALID_SHARED_SECRET,
      inputFile: { name: TEST_INVITE_INPUT_NAME },
    });
    return manager;
  }

  const fingerprintOn = (manager: JobManager) =>
    manager.resolveSigningFingerprint({
      identityLabel: "Agency A",
    });

  const PLACES = [
    {
      platform: "win32",
      enter: () => undefined,
      keyPlace: () => accountKey,
      holding: () => configHome,
      apart: () => dataRoot,
    },
    {
      platform: "linux",
      enter: inImageUnmounted,
      keyPlace: () => folderKey,
      holding: () => dataRoot,
      apart: () => configHome,
    },
  ] as const;

  const LAYOUTS = [
    {
      layout: "path",
      started: "invitation",
      folders: (holder: string) => ({ path: holder }),
    },
    {
      layout: "path",
      started: "acceptance",
      folders: (holder: string) => ({ path: holder }),
    },
    {
      layout: "outbound_path",
      started: "invitation",
      folders: (holder: string) => ({
        inbound_path: scratchDir("kept-in"),
        outbound_path: holder,
      }),
    },
    {
      layout: "inboundPath",
      started: "acceptance",
      folders: (holder: string) => ({
        inboundPath: holder,
        outboundPath: scratchDir("kept-out"),
      }),
    },
  ] as const;

  describe.each(PLACES)("on $platform", (place) => {
    beforeEach(() => {
      place.enter();
    });

    test.each(LAYOUTS)(
      "no key is made in the folder its $layout names, after an $started",
      async ({ started, folders }) => {
        const manager = await keptFileRun(started, folders(place.holding()));
        await expect(fingerprintOn(manager)).resolves.toEqual({
          kind: "openExchange",
        });
        expect(fs.existsSync(place.keyPlace())).toBe(false);

        putKey(place.keyPlace());
        await expect(fingerprintOn(manager)).resolves.toMatchObject({
          kind: "ok",
          created: false,
        });
      },
    );

    test("a key is made where the folder it names does not hold it", async () => {
      const manager = await keptFileRun("invitation", { path: place.apart() });
      await expect(fingerprintOn(manager)).resolves.toMatchObject({
        kind: "ok",
        created: true,
      });
    });
  });
});
