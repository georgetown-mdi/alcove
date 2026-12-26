import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  consoleSigningIdentityPaths,
  defaultSigningIdentity,
  signingIdentityPath,
} from "@jobs/signingIdentity";
import { JobManager } from "@jobs/jobManager";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { STUB_CLI_PATH, validIntent } from "../../utils/jobFixtures";

import { route as FingerprintRoute } from "../../../src/server/routes/signing/fingerprint";
import { route as RendezvousRoute } from "../../../src/server/routes/rendezvous";

// The image with a folder mounted at the one ALCOVE_SIGNING_DIR names. Each
// case is what `alcove signing fingerprint` does with no `--identity-file` over
// the same folders.

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];
const state = globalThis as {
  jobManagerInstance?: JobManager;
  jobRendezvousProvisioning?: unknown;
};

const FILE_NAME = "alcove-signing-identity.json";

let dataRoot: string;
let signingFolder: string;
let sharedFolder: string;

beforeEach(() => {
  dataRoot = scratchDir("mounted-data");
  signingFolder = scratchDir("mounted-signing");
  sharedFolder = scratchDir("mounted-shared");
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("ALCOVE_SIGNING_DIR", signingFolder);
  vi.stubEnv("JOB_DATA_ROOT", dataRoot);
  vi.stubEnv("JOB_RENDEZVOUS_DIR", sharedFolder);
  vi.stubEnv("JOB_CLI_BINARY", STUB_CLI_PATH);
});

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  state.jobManagerInstance = undefined;
  state.jobRendezvousProvisioning = undefined;
  vi.unstubAllEnvs();
  cleanup();
});

const mountedKey = () => path.join(signingFolder, FILE_NAME);

function makeManager(
  jobRendezvousDir = sharedFolder,
  childEnv: Record<string, string> = {},
): JobManager {
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir,
    childEnv: { STUB_FD3_EVENTS: "[]", ...childEnv },
  });
  managers.push(manager);
  state.jobManagerInstance = manager;
  return manager;
}

const inMountedFolder = (alsoInWorkingFolder: boolean) => ({
  path: mountedKey(),
  inSigningFolder: true,
  folderInImage: true,
  alsoInWorkingFolder,
});

const inWorkingFolder = () => ({
  path: signingIdentityPath(dataRoot),
  inSigningFolder: false,
  folderInImage: false,
  alsoInWorkingFolder: false,
});

describe("the key the console uses", () => {
  test("is the mounted folder's, made or not, on every platform", () => {
    expect(defaultSigningIdentity(dataRoot)).toEqual(inMountedFolder(false));
    fs.writeFileSync(mountedKey(), "MOUNTED");
    expect(defaultSigningIdentity(dataRoot)).toEqual(inMountedFolder(false));
  });

  test("is the working folder's while the mounted folder holds none", () => {
    fs.writeFileSync(signingIdentityPath(dataRoot), "FOLDER");
    expect(defaultSigningIdentity(dataRoot)).toEqual(inWorkingFolder());
  });

  test("is the mounted folder's where both hold one, and the other is reported", () => {
    fs.writeFileSync(mountedKey(), "MOUNTED");
    fs.writeFileSync(signingIdentityPath(dataRoot), "FOLDER");
    expect(defaultSigningIdentity(dataRoot)).toEqual(inMountedFolder(true));
    expect(consoleSigningIdentityPaths(dataRoot)).toEqual([
      signingIdentityPath(dataRoot),
      mountedKey(),
    ]);
  });

  test("is the working folder's where nothing is mounted, and follows a folder mounted later", () => {
    vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(signingFolder, "not-there"));
    expect(defaultSigningIdentity(dataRoot)).toEqual(inWorkingFolder());
    fs.mkdirSync(path.join(signingFolder, "not-there"));
    expect(defaultSigningIdentity(dataRoot).inSigningFolder).toBe(true);
  });
});

describe("a key made for a shared-folder exchange", () => {
  test("is made in the mounted folder, though the working folder is the shared one", async () => {
    await expect(
      makeManager(dataRoot).resolveSigningFingerprint({
        identityLabel: "Agency A",
        exportCertificate: false,
        sharedFolders: "console",
      }),
    ).resolves.toMatchObject({ kind: "ok", created: true });
    expect(fs.existsSync(mountedKey())).toBe(true);
    expect(fs.existsSync(signingIdentityPath(dataRoot))).toBe(false);
  });

  test("is refused where the shared folder is the mounted one", async () => {
    await expect(
      makeManager(signingFolder).resolveSigningFingerprint({
        identityLabel: "Agency A",
        exportCertificate: false,
        sharedFolders: "console",
      }),
    ).resolves.toEqual({ kind: "sharedFolder" });
    expect(fs.readdirSync(signingFolder)).toEqual([]);
  });

  test("names this exchange's shared folder over an open one's, which closing would not change", async () => {
    const manager = makeManager(signingFolder, { STUB_DELAY_MS: "5000" });
    await manager.createJob(validIntent());
    const make = { identityLabel: "Agency A", exportCertificate: false };
    await expect(
      manager.resolveSigningFingerprint({ ...make, sharedFolders: "console" }),
    ).resolves.toEqual({ kind: "sharedFolder" });
    await expect(manager.resolveSigningFingerprint(make)).resolves.toEqual({
      kind: "openExchange",
    });
    await expect(
      manager.resolveSigningFingerprint({
        upgrade: true,
        exportCertificate: false,
      }),
    ).resolves.toEqual({ kind: "openExchange" });
    expect(fs.readdirSync(signingFolder)).not.toContain(FILE_NAME);
  });

  test.each([
    { at: "the signing folder", linkIn: "signing", place: "signingFolder" },
    { at: "the working folder", linkIn: "working", place: "workingFolder" },
  ] as const)(
    "is warned of once where a link to it at $at is in the shared folder",
    ({ linkIn, place }) => {
      const linkFolder =
        linkIn === "signing"
          ? path.join(sharedFolder, "signing")
          : sharedFolder;
      const work =
        linkIn === "signing" ? dataRoot : path.join(sharedFolder, "work");
      const signing = linkIn === "signing" ? linkFolder : signingFolder;
      fs.mkdirSync(signing, { recursive: true });
      fs.mkdirSync(work, { recursive: true });
      dataRoot = work;
      vi.stubEnv("ALCOVE_SIGNING_DIR", signing);
      const [file, link] =
        linkIn === "signing"
          ? [signingIdentityPath(work), path.join(signing, FILE_NAME)]
          : [path.join(signing, FILE_NAME), signingIdentityPath(work)];
      fs.writeFileSync(file, "KEY");
      fs.symlinkSync(file, link);
      expect(
        makeManager(
          linkIn === "signing" ? signing : work,
        ).signingKeysInSharedFolders({ sharedFolders: "console" }),
      ).toEqual([{ place, signs: true }]);
    },
  );

  test("leaves the old key warned of while it is still in the shared folder", () => {
    fs.writeFileSync(mountedKey(), "MOUNTED");
    fs.writeFileSync(signingIdentityPath(dataRoot), "FOLDER");
    const warnedOf = () =>
      makeManager(dataRoot).signingKeysInSharedFolders({
        sharedFolders: "console",
      });
    expect(warnedOf()).toEqual([{ place: "workingFolder", signs: false }]);
    fs.rmSync(signingIdentityPath(dataRoot));
    expect(warnedOf()).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")(
  "the account's own signing folder, with no folder of the image's",
  () => {
    const modeOf = (folder: string) => fs.statSync(folder).mode & 0o777;
    let configHome: string;
    let accountFolder: string;

    beforeEach(() => {
      configHome = path.join(scratchDir("account-home"), "config");
      accountFolder = path.join(configHome, "alcove");
      vi.stubEnv("ALCOVE_SIGNING_DIR", "");
      vi.stubEnv("XDG_CONFIG_HOME", configHome);
    });

    async function makeKey(): Promise<void> {
      await expect(
        makeManager().resolveSigningFingerprint({
          identityLabel: "Agency A",
          exportCertificate: false,
        }),
      ).resolves.toMatchObject({ kind: "ok", created: true });
      expect(fs.readdirSync(accountFolder)).toEqual([FILE_NAME]);
    }

    test("is made owner-only with the first key", async () => {
      await makeKey();
      expect(modeOf(accountFolder)).toBe(0o700);
    });

    test("keeps its mode where it is there already", async () => {
      fs.mkdirSync(accountFolder, { recursive: true });
      fs.chmodSync(accountFolder, 0o755);
      await makeKey();
      expect(modeOf(accountFolder)).toBe(0o755);
    });
  },
);

describe("what the page is told", () => {
  const request = (url: string, init: RequestInit = {}): Request =>
    new Request(url, {
      ...init,
      headers: { host: "localhost", "content-type": "application/json" },
    });

  test("names the mounted folder, that it is the image's, and the other key", async () => {
    makeManager();
    fs.writeFileSync(mountedKey(), "MOUNTED");
    fs.writeFileSync(signingIdentityPath(dataRoot), "FOLDER");
    const report = (await (
      RendezvousRoute.handlers.GET?.({
        request: request("http://localhost/api/jobs/rendezvous"),
        params: {},
      }) as Response
    ).json()) as Record<string, unknown>;
    expect(report).not.toHaveProperty("onWindows");
    expect(report.signingFolderIdentity).toEqual({
      folder: signingFolder,
      fileName: FILE_NAME,
      mountedInImage: true,
      inSharedFolder: false,
      inSharedFolderUncertain: false,
      alsoInWorkingFolder: true,
    });
    const answer = (await FingerprintRoute.handlers.POST?.({
      request: request("http://localhost/api/jobs/signing/fingerprint", {
        method: "POST",
        body: JSON.stringify({ identity: "Agency A" }),
      }),
      params: {},
    })) as Response;
    expect(await answer.json()).toMatchObject({
      status: "ok",
      created: false,
      identityFileName: FILE_NAME,
      identityFolder: signingFolder,
    });
  });
});
