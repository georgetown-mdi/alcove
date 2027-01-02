import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import {
  JOB_FILE_NAMES,
  SIGNING_IDENTITY_FILE_NAME,
  runsInPlace,
} from "@alcove/console-job-api/intentSchemas";
import {
  MountedSigningIdentityMismatchError,
  OpenedConfigurationNotRunnableError,
} from "@jobs/jobErrors";
import { JobManager } from "@jobs/jobManager";
import { PARTNER_PIN_UNRECORDABLE_FAILURE } from "@jobs/partnerPinNotice";
import { signingIdentityPath } from "@jobs/signingIdentity";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  validIntent,
  validZeroSetupIntent,
} from "../../utils/jobFixtures";

import type { JobCreateIntent } from "@alcove/console-job-api/intentSchemas";
import type { JobRecord } from "@jobs/jobManager";

// A run of a shared-folder alcove.yaml the operator opened in the console runs
// `alcove exchange` on the working folder's own alcove.yaml and .alcove.key,
// over the folders the file names, as written: the console's own shared-folder
// mount is neither needed nor read.

const ORIGINAL_KEY = JSON.stringify({ sharedSecret: VALID_SHARED_SECRET });

const DROPPED = {
  v: 1,
  type: "error",
  category: "exchange",
  message: "the partner did not answer",
};

const MISSING_FOLDER = "does not exist yet";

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

/** The alcove.yaml in `dataRoot` as it is now. */
function savedConfiguration(dataRoot: string): Record<string, unknown> {
  return parseYaml(
    fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
  ) as Record<string, unknown>;
}

/** The operator's own shared-folder alcove.yaml over `connection`. */
function operatorConfiguration(
  connection: Record<string, unknown>,
  settings: Record<string, unknown> = {},
): string {
  return stringifyYaml({
    connection: { channel: "filedrop", ...connection },
    linkage_terms: snakeizeKeys(getDefaultLinkageTerms("County Health")),
    ...settings,
  });
}

/** A manager over a working folder holding the operator's pair, opened. It
 * mounts a shared folder of its own only where `jobRendezvousDir` is given. */
function opened(
  childEnv: Record<string, string>,
  configuration: string,
  options: { dataRoot?: string; jobRendezvousDir?: string } = {},
): { manager: JobManager; dataRoot: string } {
  const dataRoot = options.dataRoot ?? scratchDir("filedrop-folder");
  fs.writeFileSync(configPathIn(dataRoot), configuration);
  fs.writeFileSync(keyPathIn(dataRoot), ORIGINAL_KEY, { mode: 0o600 });
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    childEnv,
    ...(options.jobRendezvousDir !== undefined
      ? { jobRendezvousDir: options.jobRendezvousDir }
      : {}),
  });
  managers.push(manager);
  manager.openMountedConfiguration();
  return { manager, dataRoot };
}

const openedRun: JobCreateIntent = (() => {
  const { sharedSecret: _omitted, ...intent } = validIntent();
  return { ...intent, mountedConfigurationOpened: true };
})();

async function exited(manager: JobManager, id: string): Promise<JobRecord> {
  await vi.waitFor(() => expect(manager.getJob(id)?.terminal).not.toBeNull(), {
    timeout: 20_000,
  });
  return manager.getJob(id)!;
}

function failingRunEnv(argvFile: string): Record<string, string> {
  return {
    STUB_ARGV_FILE: argvFile,
    STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
    STUB_EXIT_CODE: "69",
  };
}

/** The pre-run warnings a run raised, by message. */
function warningsOf(record: JobRecord): Array<string> {
  return record.events
    .filter(({ event }) => event.type === "warning")
    .map(({ event }) => String(event.message));
}

describe("a run of the shared-folder configuration the operator opened", () => {
  test("is a channel the console runs in place", () => {
    expect(runsInPlace("filedrop")).toBe(true);
  });

  test("runs the folder's own files in place with no shared folder mounted here, and discarding it leaves both", async () => {
    const scratch = scratchDir("filedrop-run");
    const argvFile = path.join(scratch, "argv.json");
    const cwdFile = path.join(scratch, "cwd");
    const { manager, dataRoot } = opened(
      { ...failingRunEnv(argvFile), STUB_CWD_FILE: cwdFile },
      operatorConfiguration({ path: scratchDir("partner-drop") }),
    );
    const before = fs.readFileSync(configPathIn(dataRoot), "utf8");
    const id = await manager.createJob(openedRun);
    await exited(manager, id);
    expect(argvOf(argvFile)[2]).toBe("exchange");
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    expect(argvFlag(argvFile, "--key-file")).toBe(keyPathIn(dataRoot));
    expect(fs.realpathSync(fs.readFileSync(cwdFile, "utf8"))).toBe(
      fs.realpathSync(dataRoot),
    );
    expect(manager.getJobHandoff(id)?.template.kind).toBe("workingFolder");

    await manager.deleteJob(id);
    await vi.waitFor(() => expect(manager.occupiedSlotId()).toBeNull(), {
      timeout: 20_000,
    });
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(before);
    expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ORIGINAL_KEY);
  });

  test("is told apart in the create's answer and the job's view, with whether the file named a key store, which no other run states", async () => {
    const settings = [
      {},
      {
        key_store: {
          backend: "vault",
          address: "https://vault.example.org:8200",
          path: "alcove/county",
          auth: { method: "kubernetes", role: "alcove-county" },
        },
      },
    ];
    const argvFile = path.join(scratchDir("filedrop-argv"), "argv.json");
    for (const [index, stated] of settings.entries()) {
      const { manager } = opened(
        failingRunEnv(argvFile),
        operatorConfiguration({ path: scratchDir("partner-drop") }, stated),
      );
      const created = await manager.createJobWithFilesKept(openedRun);
      await exited(manager, created.id);
      const configuration = {
        openedConfiguration: { keyStoreNamed: index === 1 },
      };
      expect(created).toEqual({
        id: created.id,
        filesKept: [],
        ...configuration,
      });
      expect(manager.getJobView(created.id)?.configuration).toEqual(
        configuration,
      );
    }
    const { manager } = opened(
      failingRunEnv(argvFile),
      operatorConfiguration({ path: scratchDir("partner-drop") }),
      { jobRendezvousDir: scratchDir("console-drop") },
    );
    const id = await manager.createJob(validZeroSetupIntent());
    await exited(manager, id);
    expect(manager.getJobView(id)?.configuration).toEqual({
      quickExchange: true,
    });
  });

  test("is refused once the file is gone", async () => {
    const { manager, dataRoot } = opened(
      {},
      operatorConfiguration({ path: scratchDir("partner-drop") }),
    );
    fs.rmSync(configPathIn(dataRoot));
    await expect(manager.createJob(openedRun)).rejects.toBeInstanceOf(
      OpenedConfigurationNotRunnableError,
    );
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("checks the folder the file names before the run, not the console's", async () => {
    const argvFile = path.join(scratchDir("filedrop-argv"), "argv.json");
    const missing = path.join(scratchDir("partner-parent"), "not-created");
    const { manager } = opened(
      failingRunEnv(argvFile),
      operatorConfiguration({ path: missing }),
      { jobRendezvousDir: scratchDir("console-drop") },
    );
    const record = await exited(manager, await manager.createJob(openedRun));
    expect(
      warningsOf(record).filter((message) => message.includes(MISSING_FOLDER)),
    ).toHaveLength(1);
  });

  test("raises no missing-folder warning for a console mount the run does not use", async () => {
    const argvFile = path.join(scratchDir("filedrop-argv"), "argv.json");
    const { manager } = opened(
      failingRunEnv(argvFile),
      operatorConfiguration({ path: scratchDir("partner-drop") }),
      {
        jobRendezvousDir: path.join(scratchDir("console-parent"), "absent"),
      },
    );
    const record = await exited(manager, await manager.createJob(openedRun));
    expect(
      warningsOf(record).some((message) => message.includes(MISSING_FOLDER)),
    ).toBe(false);
  });

  test("checks each folder of a split pair the file names", async () => {
    const argvFile = path.join(scratchDir("filedrop-argv"), "argv.json");
    const parent = scratchDir("partner-split");
    const { manager } = opened(
      failingRunEnv(argvFile),
      operatorConfiguration({
        inbound_path: path.join(parent, "in"),
        outbound_path: path.join(parent, "out"),
        options: {
          retain_files: true,
          timestamp_in_filename: true,
          lockless_rendezvous: true,
        },
      }),
    );
    const record = await exited(manager, await manager.createJob(openedRun));
    expect(
      warningsOf(record).filter((message) => message.includes(MISSING_FOLDER)),
    ).toHaveLength(2);
  });
});

describe("the receipt and the partner pin of a run in place", () => {
  const PIN = "E".repeat(42) + "A";
  const SIGNED_RUN: JobCreateIntent = {
    ...openedRun,
    signing: { mode: "certificate" },
  };

  /** The record of `intent` run over a file with the `signing` block, whose
   * CLI sends `event`. */
  async function recordOf(
    signing: Record<string, unknown> | undefined,
    intent: JobCreateIntent,
    event: (configPath: string) => unknown = () => DROPPED,
  ): Promise<{ manager: JobManager; record: JobRecord }> {
    const dataRoot = scratchDir("filedrop-folder");
    const { manager } = opened(
      {
        STUB_FD3_EVENTS: JSON.stringify([event(configPathIn(dataRoot))]),
        STUB_EXIT_CODE: "69",
      },
      operatorConfiguration(
        { path: scratchDir("partner-drop") },
        signing !== undefined ? { signing } : {},
      ),
      { dataRoot },
    );
    const record = await exited(manager, await manager.createJob(intent));
    return { manager, record };
  }

  test.each([
    {
      file: "signs",
      signing: { mode: "certificate" },
      create: "states no signing",
      intent: openedRun,
      signs: true,
    },
    {
      file: "says none",
      signing: { mode: "none" },
      create: "states a receipt",
      intent: SIGNED_RUN,
      signs: false,
    },
    {
      file: "has no signing block",
      signing: undefined,
      create: "states a receipt",
      intent: SIGNED_RUN,
      signs: false,
    },
  ])(
    "a file that $file decides, where the create $create",
    async ({ signing, intent, signs }) => {
      const { manager, record } = await recordOf(signing, intent);
      expect(manager.getJobView(record.id)?.receiptRequested).toBe(signs);
      expect(manager.getJobHandoff(record.id)?.usedSigningIdentity).toBe(signs);
    },
  );

  test("a file that signs has the CLI's failure to record a pin replaced, its path left out", async () => {
    const failure = (configPath: string) => ({
      v: 1,
      type: "error",
      category: "config",
      message: `could not write ${configPath}`,
    });
    const messageOf = async (signing: Record<string, unknown>) =>
      (await recordOf(signing, openedRun, failure)).record.events.find(
        ({ event }) => event.type === "error",
      )?.event.message;
    expect(await messageOf({ mode: "certificate" })).toBe(
      PARTNER_PIN_UNRECORDABLE_FAILURE,
    );
  });

  test("a file holding a partner pin is no first contact, so the CLI's pin warning crosses as written", async () => {
    const warning = {
      v: 1,
      type: "warning",
      source: "partnerCertificatePinned",
      message: "Pinned the partner's signing certificate.",
    };
    const relayed = async (signing: Record<string, unknown>) =>
      warningsOf((await recordOf(signing, SIGNED_RUN, () => warning)).record);
    expect(
      await relayed({ mode: "certificate", partner_fingerprint: PIN }),
    ).toContain(warning.message);
    expect(await relayed({ mode: "certificate" })).not.toContain(
      warning.message,
    );
  });
});

describe("the signing identity and the folders a shared-folder file names", () => {
  function writeIdentity(dataRoot: string): void {
    fs.writeFileSync(path.join(dataRoot, SIGNING_IDENTITY_FILE_NAME), "{}\n");
  }

  test("is warned of, and not of the console's own folder, where the file's folder holds the identity", () => {
    const dataRoot = scratchDir("filedrop-folder");
    writeIdentity(dataRoot);
    const { manager } = opened({}, operatorConfiguration({ path: dataRoot }), {
      dataRoot,
      jobRendezvousDir: scratchDir("own-mount"),
    });
    const warnedOf = (sharedFolders: "console" | "configuration") =>
      manager.signingKeysInSharedFolders({ sharedFolders });
    expect(warnedOf("configuration")).toEqual([{ place: "workingFolder" }]);
    expect(warnedOf("console")).toEqual([]);
  });

  test("a run over kept files counts the console's folder and the file's", () => {
    const atHome = scratchDir("filedrop-folder");
    writeIdentity(atHome);
    const named = opened({}, operatorConfiguration({ path: atHome }), {
      dataRoot: atHome,
      jobRendezvousDir: scratchDir("own-mount"),
    });
    const mounted = opened(
      {},
      operatorConfiguration({ path: scratchDir("partner-drop") }),
      { dataRoot: atHome, jobRendezvousDir: atHome },
    );
    const apart = opened(
      {},
      operatorConfiguration({ path: scratchDir("partner-drop") }),
      { dataRoot: atHome, jobRendezvousDir: scratchDir("own-mount") },
    );
    const warnedOf = (manager: JobManager) =>
      manager.signingKeysInSharedFolders({
        sharedFolders: "keptConfiguration",
      });
    fs.writeFileSync(
      configPathIn(atHome),
      operatorConfiguration({ path: atHome }),
    );
    expect(warnedOf(named.manager)).toEqual([{ place: "workingFolder" }]);
    fs.writeFileSync(
      configPathIn(atHome),
      operatorConfiguration({ path: scratchDir("partner-drop") }),
    );
    expect(warnedOf(mounted.manager)).toEqual([{ place: "workingFolder" }]);
    expect(warnedOf(apart.manager)).toEqual([]);
  });

  test("reads a linked alcove.yaml as the run does, so no key is made or left unwarned in its folder", async () => {
    const dataRoot = scratchDir("filedrop-folder");
    const kept = path.join(scratchDir("filedrop-kept"), "alcove.yaml");
    fs.writeFileSync(kept, operatorConfiguration({ path: dataRoot }));
    fs.writeFileSync(keyPathIn(dataRoot), ORIGINAL_KEY, { mode: 0o600 });
    fs.symlinkSync(kept, configPathIn(dataRoot));
    const manager = new JobManager({
      dataRoot,
      binaryPath: STUB_CLI_PATH,
      childEnv: {},
    });
    managers.push(manager);
    for (const sharedFolders of ["configuration", "keptConfiguration"] as const)
      await expect(
        manager.resolveSigningFingerprint({
          identityLabel: "County Health",
          sharedFolders,
        }),
      ).resolves.toEqual({ kind: "sharedFolder" });
    expect(fs.existsSync(signingIdentityPath(dataRoot))).toBe(false);
    writeIdentity(dataRoot);
    for (const sharedFolders of ["configuration", "keptConfiguration"] as const)
      expect(manager.signingKeysInSharedFolders({ sharedFolders })).toEqual([
        { place: "workingFolder" },
      ]);
  });

  // Each spells the working folder with a backslash, which the CLI reads as
  // a separator before it opens the folder.
  test.each([
    {
      spelling: "a trailing backslash",
      connection: (work: string) => ({ path: `${work}\\` }),
    },
    {
      spelling: "a backslash inside",
      connection: (work: string) => ({
        path: `${path.dirname(work)}\\${path.basename(work)}`,
      }),
    },
    {
      spelling: "a trailing backslash on one folder of a pair",
      connection: (work: string) => ({
        inbound_path: path.join(path.dirname(work), "apart"),
        outbound_path: `${work}\\`,
        options: {
          retain_files: true,
          timestamp_in_filename: true,
          lockless_rendezvous: true,
        },
      }),
    },
  ])(
    "judges a folder written with $spelling as the CLI opens it",
    ({ connection }) => {
      const dataRoot = path.join(scratchDir("filedrop-parent"), "work");
      fs.mkdirSync(dataRoot);
      writeIdentity(dataRoot);
      const { manager } = opened(
        {},
        operatorConfiguration(connection(dataRoot)),
        { dataRoot },
      );
      expect(manager.openMountedConfiguration()).toMatchObject({
        sharedFolderHoldsKeyFolder: true,
        sharedFolderHoldsWorkingFolder: true,
      });
      expect(
        manager.signingKeysInSharedFolders({ sharedFolders: "configuration" }),
      ).toEqual([{ place: "workingFolder" }]);
    },
  );

  test("runs where the file's folder holds the identity", async () => {
    const argvFile = path.join(scratchDir("filedrop-argv"), "argv.json");
    const dataRoot = scratchDir("filedrop-folder");
    writeIdentity(dataRoot);
    const { manager } = opened(
      failingRunEnv(argvFile),
      operatorConfiguration({ path: dataRoot }),
      { dataRoot, jobRendezvousDir: scratchDir("own-mount") },
    );
    await exited(manager, await manager.createJob(openedRun));
    expect(argvOf(argvFile)[2]).toBe("exchange");
  });

  test("runs where only the console's own mount holds the identity", async () => {
    const argvFile = path.join(scratchDir("filedrop-argv"), "argv.json");
    const dataRoot = scratchDir("filedrop-folder");
    writeIdentity(dataRoot);
    const { manager } = opened(
      failingRunEnv(argvFile),
      operatorConfiguration({ path: scratchDir("partner-drop") }),
      { dataRoot, jobRendezvousDir: dataRoot },
    );
    await exited(manager, await manager.createJob(openedRun));
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
  });

  test("an identity created while the run syncs the file's folder is refused", async () => {
    const dataRoot = scratchDir("filedrop-folder");
    const { manager } = opened(
      { STUB_FD3_EVENTS: "[]", STUB_DELAY_MS: "5000" },
      operatorConfiguration({ path: dataRoot }),
      { dataRoot },
    );
    await manager.createJob(openedRun);
    await expect(
      manager.resolveSigningFingerprint({
        identityLabel: "County Health",
      }),
    ).resolves.toEqual({ kind: "openExchange" });
    expect(fs.existsSync(signingIdentityPath(dataRoot))).toBe(false);
  });

  test("a file naming any signing key starts signed with it", async () => {
    const signingFolder = scratchDir("mounted-signing");
    vi.stubEnv("ALCOVE_SIGNING_DIR", signingFolder);
    writeIdentity(signingFolder);
    for (const name of ["alcove-signing-identity.json", "second.json"])
      fs.writeFileSync(path.join(signingFolder, name), `{"${name}":1}`);
    const defaultFile = path.join(
      signingFolder,
      "alcove-signing-identity.json",
    );
    try {
      for (const identityFile of [
        defaultFile,
        path.join(signingFolder, "second.json"),
        `./${SIGNING_IDENTITY_FILE_NAME}`,
        "agency.json",
        "keys/agency.json",
      ]) {
        const identityLocation =
          identityFile === defaultFile
            ? undefined
            : { mount: "configuration" as const, identityFile };
        const argvFile = path.join(scratchDir("filedrop-argv"), "argv.json");
        const dataRoot = scratchDir("filedrop-folder");
        writeIdentity(dataRoot);
        const { manager } = opened(
          failingRunEnv(argvFile),
          operatorConfiguration(
            { path: scratchDir("partner-drop") },
            { signing: { mode: "certificate", identity_file: identityFile } },
          ),
          { dataRoot },
        );
        expect(
          manager.openMountedConfiguration().inPlaceSigningIdentity,
        ).toEqual({
          identityFile,
          consoleLocation: identityLocation ?? { mount: "folder" },
        });
        const before = fs.readFileSync(configPathIn(dataRoot), "utf8");
        await exited(
          manager,
          await manager.createJob({
            ...openedRun,
            signing: {
              mode: "certificate",
              ...(identityLocation !== undefined ? { identityLocation } : {}),
            },
          }),
        );
        expect(argvFlag(argvFile, "--config-file")).toBe(
          configPathIn(dataRoot),
        );
        expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(before);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("a signed run is refused once the file names another key than the one the page read", async () => {
    const dataRoot = scratchDir("filedrop-folder");
    const named = (identityFile: string) =>
      operatorConfiguration(
        { path: scratchDir("partner-drop") },
        { signing: { mode: "certificate", identity_file: identityFile } },
      );
    const { manager } = opened({}, named("second.json"), { dataRoot });
    await expect(
      manager.createJob({
        ...openedRun,
        signing: {
          mode: "certificate",
          identityLocation: {
            mount: "configuration",
            identityFile: "first.json",
          },
        },
      }),
    ).rejects.toBeInstanceOf(MountedSigningIdentityMismatchError);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("a signed run of a file signing with another identity is refused", async () => {
    const { manager, dataRoot } = opened(
      {},
      operatorConfiguration(
        { path: scratchDir("partner-drop") },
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
});

describe("opening and saving a shared-folder file", () => {
  test("the open offers no conversion, discloses no folder, and names the identity the file signs with", () => {
    const folder = scratchDir("partner-drop");
    const { manager } = opened(
      {},
      operatorConfiguration(
        { path: folder },
        {
          signing: {
            mode: "certificate",
            identity_file: "/home/operator/.alcove/identity.json",
          },
        },
      ),
    );
    const response = manager.openMountedConfiguration();
    expect(JSON.stringify(response)).not.toContain(folder);
    const identityFile = "/home/operator/.alcove/identity.json";
    expect(response.inPlaceSigningIdentity).toEqual({
      identityFile,
      consoleLocation: { mount: "configuration", identityFile },
    });
  });

  test.each([
    {
      layout: "is the working folder",
      folder: (work: string) => work,
      holds: true,
    },
    {
      layout: "contains the working folder",
      folder: (work: string) => path.dirname(work),
      holds: true,
    },
    {
      layout: "is apart from the working folder",
      folder: (work: string) => path.join(path.dirname(work), "drop"),
      holds: false,
    },
  ])(
    "the open judges a shared folder that $layout by the file's own folder",
    ({ folder, holds }) => {
      const dataRoot = path.join(scratchDir("filedrop-parent"), "work");
      fs.mkdirSync(dataRoot);
      const sharedFolder = folder(dataRoot);
      fs.mkdirSync(sharedFolder, { recursive: true });
      const { manager } = opened(
        {},
        operatorConfiguration({ path: sharedFolder }),
        // The console's own mount holds the working folder in every case, so
        // the answer is the file's folder's alone.
        { dataRoot, jobRendezvousDir: dataRoot },
      );
      const response = manager.openMountedConfiguration();
      expect(response.sharedFolderHoldsWorkingFolder === true).toBe(holds);
      expect(response.sharedFolderHoldsKeyFolder === true).toBe(holds);
      expect(JSON.stringify(response)).not.toContain(sharedFolder);
    },
  );

  test("the open judges each folder of a split pair the file names", () => {
    const dataRoot = path.join(scratchDir("filedrop-parent"), "work");
    fs.mkdirSync(dataRoot);
    const { manager } = opened(
      {},
      operatorConfiguration({
        inbound_path: scratchDir("partner-in"),
        outbound_path: path.dirname(dataRoot),
        options: {
          retain_files: true,
          timestamp_in_filename: true,
          lockless_rendezvous: true,
        },
      }),
      { dataRoot },
    );
    expect(
      manager.openMountedConfiguration().sharedFolderHoldsWorkingFolder,
    ).toBe(true);
  });

  test("a save turning the receipt off writes signing.mode none and leaves the folders alone", async () => {
    const folder = scratchDir("partner-drop");
    const { manager, dataRoot } = opened(
      {},
      operatorConfiguration(
        { path: folder },
        {
          signing: {
            mode: "certificate",
            identity_file: "/home/operator/.alcove/identity.json",
          },
        },
      ),
    );
    await manager.saveOpenedConfigurationSettings({ signingMode: "none" });
    expect(savedConfiguration(dataRoot)).toMatchObject({
      connection: { channel: "filedrop", path: folder },
      signing: {
        mode: "none",
        identity_file: "/home/operator/.alcove/identity.json",
      },
    });
  });

  test("a signed save of a file naming no identity writes the console's", async () => {
    const dataRoot = scratchDir("filedrop-folder");
    const { manager } = opened(
      {},
      operatorConfiguration({ path: scratchDir("partner-drop") }),
      { dataRoot },
    );
    await manager.saveOpenedConfigurationSettings({
      signingMode: "certificate",
    });
    expect(savedConfiguration(dataRoot).signing).toEqual({
      mode: "certificate",
      identity_file: path.basename(signingIdentityPath(dataRoot)),
    });
  });
});
