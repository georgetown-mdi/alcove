import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { waitFor } from "@alcove/testkit/waitFor";

import {
  CONFIGURATION_CHANGED_SINCE_OPENED_MESSAGE,
  CONFIGURATION_INVITATION_MINT_MESSAGE,
  CONFIGURATION_TERMS_APPLY_MESSAGE,
  EXCHANGE_RUNNING_SAVE_MESSAGE,
  JobManager,
  SETTINGS_SAVE_CHANNEL_MESSAGE,
} from "@jobs/jobManager";
import {
  ConfigurationSaveBusyError,
  TermsApplyBusyError,
} from "@jobs/jobErrors";
import { configSetArgv, runConfigSetChild } from "@jobs/settingsChild";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  acceptStubEnv,
  inviteInputDir,
  inviteStubEnv,
  testHeldInvitations,
  validFiledropAcceptanceIntent,
  validIntent,
  validLinkageTerms,
  validWebrtcInvitationRequest,
} from "../../utils/jobFixtures";

import type {
  JobFiledropExchangeIntent,
  JobFiledropInvitationRequest,
} from "@alcove/console-job-api/intentSchemas";
import type { ConfigSetSettings } from "@jobs/settingsChild";
import type { JobRecord } from "@jobs/jobManager";
import type { Metadata } from "@alcove/linkage-terms/metadata";

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  removeScratchDirs();
});

function documentText(options?: Record<string, unknown>): string {
  return stringifyYaml(
    snakeizeKeys({
      connection: {
        channel: "filedrop",
        path: "/srv/exchange",
        ...(options !== undefined ? { options } : {}),
      },
      linkageTerms: validLinkageTerms(),
    }),
  );
}

/** A mounted working folder holding a filedrop configuration and its key. */
function mountedRoot(): string {
  const root = scratchDir("config-save");
  fs.writeFileSync(path.join(root, "alcove.yaml"), documentText());
  fs.writeFileSync(
    path.join(root, ".alcove.key"),
    JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
    { mode: 0o600 },
  );
  return root;
}

function managerFor(root: string, stub: NodeJS.ProcessEnv = {}): JobManager {
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: scratchDir("rvz"),
    childEnv: stub,
  });
  managers.push(manager);
  return manager;
}

function openedIntent(): JobFiledropExchangeIntent {
  const { sharedSecret: _omitted, ...intent } = validIntent();
  return { ...intent, mountedConfigurationOpened: true };
}

async function settledRun(manager: JobManager, id: string): Promise<JobRecord> {
  const record = manager.getJob(id)!;
  await waitFor(() => record.terminal !== null, {
    timeoutMs: 5000,
    message: "the child did not exit",
  });
  return record;
}

function recorded(file: string): { argv: Array<string>; cwd: string } {
  return JSON.parse(fs.readFileSync(file, "utf8")) as {
    argv: Array<string>;
    cwd: string;
  };
}

describe("the alcove config set argv", () => {
  test("names each setting by the command's own flag or key, and removes one by --unset", () => {
    expect(
      configSetArgv({
        binaryPath: "/opt/alcove/index.js",
        configPath: "/data/alcove.yaml",
        settings: {
          pollIntervalMs: 100,
          peerTimeoutMs: 600_000,
          inactivityTimeoutMs: 2500,
          serverConnectTimeoutMs: null,
          maxReconnectAttempts: 0,
          retainFiles: true,
          timestampInFilename: false,
          locklessRendezvous: null,
          peerId: "site-a",
          unexpectedFiles: "warn",
          writeWithoutRenaming: true,
          connectionPerPoll: false,
          ignoreFilesOlderThanMs: "infinite",
          csvDelimiter: "|",
          includeMatchingKey: true,
          includeOwnColumns: null,
          retentionDisposition: "--filed under case 12",
          tokenMaxAgeDays: 30,
          signingMode: "certificate",
        },
      }),
    ).toEqual([
      "/opt/alcove/index.js",
      "config",
      "set",
      "--config-file=/data/alcove.yaml",
      "--polling-frequency=100ms",
      "--peer-timeout=600s",
      // Not whole seconds: the CLI refuses it in its own words.
      "--inactivity-timeout=2500ms",
      "--unset=connection-timeout",
      "--max-reconnect-attempts=0",
      "--retain-files=true",
      "--timestamp-in-filename=false",
      "--unset=lockless-rendezvous",
      "--peer-id=site-a",
      "connection.options.unexpected_files=warn",
      "--write-without-renaming=true",
      "--connection-per-poll=false",
      "--ignore-files-older-than=infinite",
      "--csv-delimiter=|",
      "--include-matching-key=true",
      "--unset=include_own_columns",
      "retention_disposition=--filed under case 12",
      "authentication.token_max_age_days=30",
      "signing.mode=certificate",
    ]);
  });

  test("names the webrtc connection settings by key, a list as its entries joined by commas", () => {
    const argv = (settings: ConfigSetSettings) =>
      configSetArgv({
        binaryPath: "/opt/alcove/index.js",
        configPath: "/data/alcove.yaml",
        settings,
      }).slice(4);
    expect(
      argv({
        allowedRelays: ["relay.example.org", "other.example.org:443"],
        serverSecure: false,
      }),
    ).toEqual([
      "connection.allowed_relays=relay.example.org,other.example.org:443",
      "connection.server.secure=false",
    ]);
    expect(argv({ allowedRelays: [] })).toEqual(["connection.allowed_relays="]);
    expect(argv({ allowedRelays: null })).toEqual([
      "--unset=connection.allowed_relays",
    ]);
  });

  test("a field the request does not name is no key or flag at all", () => {
    const argv = configSetArgv({
      binaryPath: "/opt/alcove/index.js",
      configPath: "/data/alcove.yaml",
      settings: { "connection.server.password": "x" } as never,
    });
    expect(argv).toEqual([
      "/opt/alcove/index.js",
      "config",
      "set",
      "--config-file=/data/alcove.yaml",
    ]);
  });

  test("a child killed before it exits is a failure, not a refusal", async () => {
    const stop = new AbortController();
    const running = runConfigSetChild({
      binaryPath: STUB_CLI_PATH,
      configPath: path.join(mountedRoot(), "alcove.yaml"),
      settings: { pollIntervalMs: 100 },
      cwd: scratchDir("cwd"),
      childEnv: { STUB_CONFIG_SET_DELAY_MS: "5000" },
      stop: { signal: stop.signal, sigkillGraceMs: 100 },
    });
    stop.abort();
    expect(await running).toEqual({ kind: "failed" });
  });
});

const METADATA = [
  { name: "dob", type: "date_of_birth", role: "linkage", isPayload: false },
] as const satisfies Metadata;

describe("saving an opened configuration's settings", () => {
  test("runs alcove config set in the working folder on the mounted file, then opens what it wrote", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "config-set.json");
    const manager = managerFor(root, {
      STUB_CONFIG_SET_RECORD_FILE: record,
      STUB_CONFIG_SET_CONTENT: documentText({ pollIntervalMs: 100 }),
    });
    manager.openMountedConfiguration();
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 100 }),
    ).toEqual({ kind: "saved" });
    const { argv, cwd } = recorded(record);
    expect(argv).toEqual([
      "config",
      "set",
      `--config-file=${path.join(root, "alcove.yaml")}`,
      "--polling-frequency=100ms",
    ]);
    expect(fs.realpathSync(cwd)).toBe(fs.realpathSync(root));
    // Opened again from the written bytes, so a second save is not refused as
    // a file changed since it was opened.
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 100 }),
    ).toEqual({ kind: "unchanged" });
  });

  test("the terms, metadata and cleaning go through --terms-file, after the settings", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "config-set.json");
    const manager = managerFor(root, {
      STUB_CONFIG_SET_RECORD_FILE: record,
      STUB_CONFIG_SET_CONTENT: documentText({ pollIntervalMs: 100 }),
    });
    manager.openMountedConfiguration();
    const linkageTerms = {
      ...validLinkageTerms(),
      date: "2026-12-10",
    };
    expect(
      await manager.saveOpenedConfigurationSettings({
        pollIntervalMs: 100,
        linkageTerms,
        metadata: METADATA,
      }),
    ).toEqual({ kind: "saved" });
    const { argv, terms, termsMode } = JSON.parse(
      fs.readFileSync(record, "utf8"),
    ) as { argv: Array<string>; terms?: string; termsMode?: number };
    expect(argv.slice(0, 4)).toEqual([
      "config",
      "set",
      `--config-file=${path.join(root, "alcove.yaml")}`,
      "--polling-frequency=100ms",
    ]);
    expect(argv).toHaveLength(5);
    expect(argv[4]).toMatch(/^--terms-file=/);
    const termsPath = argv[4].slice("--terms-file=".length);
    expect(fs.existsSync(path.dirname(termsPath))).toBe(false);
    expect(termsMode).toBe(0o600);
    expect(JSON.parse(terms!)).toEqual({
      linkage_terms: snakeizeKeys(linkageTerms),
      metadata: [
        {
          name: "dob",
          type: "date_of_birth",
          role: "linkage",
          is_payload: false,
        },
      ],
      standardization: null,
    });
  });

  test("terms alone run the command", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "config-set.json");
    const manager = managerFor(root, { STUB_CONFIG_SET_RECORD_FILE: record });
    manager.openMountedConfiguration();
    await manager.saveOpenedConfigurationSettings({
      linkageTerms: validLinkageTerms(),
    });
    expect(recorded(record).argv.at(-1)).toMatch(/^--terms-file=/);
  });

  test("nothing to change answers unchanged and runs no child", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "config-set.json");
    const manager = managerFor(root, { STUB_CONFIG_SET_RECORD_FILE: record });
    manager.openMountedConfiguration();
    expect(await manager.saveOpenedConfigurationSettings({})).toEqual({
      kind: "unchanged",
    });
    expect(fs.existsSync(record)).toBe(false);
  });

  test("a command that left the file as it was answers unchanged", async () => {
    const manager = managerFor(mountedRoot());
    manager.openMountedConfiguration();
    expect(
      await manager.saveOpenedConfigurationSettings({ peerTimeoutMs: 60_000 }),
    ).toEqual({ kind: "unchanged" });
  });

  test("a refusal by the command answers its stderr and leaves the file as opened", async () => {
    const root = mountedRoot();
    const before = fs.readFileSync(path.join(root, "alcove.yaml"));
    const manager = managerFor(root, {
      STUB_CONFIG_SET_EXIT_CODE: "64",
      STUB_CONFIG_SET_STDERR:
        '--peer-timeout: invalid duration "2500ms": expected a positive ' +
        "integer followed by a unit (s, m, h, or d)\n",
    });
    manager.openMountedConfiguration();
    const result = await manager.saveOpenedConfigurationSettings({
      peerTimeoutMs: 2500,
    });
    expect(result.kind).toBe("cli-refused");
    expect(
      result.kind === "cli-refused" ? String(result.stderrTail) : "",
    ).toContain("invalid duration");
    expect(fs.readFileSync(path.join(root, "alcove.yaml"))).toEqual(before);
  });

  test("is refused, running nothing, where the console restarted or the file changed since it was opened", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "config-set.json");
    const manager = managerFor(root, { STUB_CONFIG_SET_RECORD_FILE: record });
    const refusal = {
      kind: "refused",
      message: CONFIGURATION_CHANGED_SINCE_OPENED_MESSAGE,
      reason: "configuration-changed",
    };
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 100 }),
    ).toEqual(refusal);
    manager.openMountedConfiguration();
    fs.appendFileSync(path.join(root, "alcove.yaml"), "# edited by hand\n");
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 100 }),
    ).toEqual(refusal);
    expect(fs.existsSync(record)).toBe(false);
  });

  test("is refused, running nothing, for an opened configuration on another channel", async () => {
    const root = mountedRoot();
    fs.writeFileSync(
      path.join(root, "alcove.yaml"),
      stringifyYaml(
        snakeizeKeys({
          connection: {
            channel: "webrtc",
            role: "acceptor",
            server: { host: "peers.test", path: "/psi/" },
          },
          linkageTerms: validLinkageTerms(),
        }),
      ),
    );
    const record = path.join(scratchDir("record"), "config-set.json");
    const manager = managerFor(root, { STUB_CONFIG_SET_RECORD_FILE: record });
    manager.openMountedConfiguration();
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 100 }),
    ).toEqual({ kind: "refused", message: SETTINGS_SAVE_CHANNEL_MESSAGE });
    expect(fs.existsSync(record)).toBe(false);
  });

  test("a written file the console cannot open again answers saved, with the open's refusal", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, {
      STUB_CONFIG_SET_CONTENT: "not_an_exchange: true\n",
    });
    manager.openMountedConfiguration();
    const result = await manager.saveOpenedConfigurationSettings({
      pollIntervalMs: 100,
    });
    expect(result).toEqual({
      kind: "saved",
      reopenRefusal: expect.stringContaining("open it again") as unknown,
    });
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      "not_an_exchange: true\n",
    );
  });

  test("is refused while a run of the opened configuration is in progress", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "config-set.json");
    const manager = managerFor(root, {
      STUB_CONFIG_SET_RECORD_FILE: record,
      STUB_DELAY_MS: "5000",
    });
    manager.openMountedConfiguration();
    await manager.createJob(openedIntent());
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 100 }),
    ).toEqual({ kind: "refused", message: EXCHANGE_RUNNING_SAVE_MESSAGE });
    expect(fs.existsSync(record)).toBe(false);
  });

  test("runs one at a time, and holds a new run off while it runs", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, { STUB_CONFIG_SET_DELAY_MS: "300" });
    manager.openMountedConfiguration();
    const first = manager.saveOpenedConfigurationSettings({
      pollIntervalMs: 100,
    });
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 200 }),
    ).toEqual({ kind: "busy" });
    await expect(manager.createJob(openedIntent())).rejects.toBeInstanceOf(
      ConfigurationSaveBusyError,
    );
    expect(
      await manager.handBackOpenedConfiguration({
        linkageTerms: validLinkageTerms(),
        signing: { mode: "certificate" },
      }),
    ).toEqual({ kind: "busy" });
    expect(await first).toEqual({ kind: "unchanged" });
  });

  test("a terms apply and a save each wait for the other", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, {
      STUB_EXIT_CODE: "64",
      STUB_TERMS_PROPOSAL: "proposal",
      STUB_APPLY_DELAY_MS: "300",
      STUB_CONFIG_SET_DELAY_MS: "300",
      STUB_FD3_EVENTS: JSON.stringify([
        {
          v: 1,
          type: "error",
          category: "config",
          message: "this run is not attended.",
          termsChange: { proposalWritten: true, otherTerms: [] },
        },
      ]),
    });
    manager.openMountedConfiguration();
    const id = await manager.createJob(openedIntent());
    await settledRun(manager, id);

    const saving = manager.saveOpenedConfigurationSettings({
      pollIntervalMs: 100,
    });
    expect(await manager.applyTermsProposal(id)).toEqual({ kind: "busy" });
    await saving;

    const applying = manager.applyTermsProposal(id);
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 100 }),
    ).toEqual({ kind: "refused", message: CONFIGURATION_TERMS_APPLY_MESSAGE });
    expect(await applying).toEqual({ kind: "applied" });
  });
});

describe("one request at a time holds the working folder's files", () => {
  function filedropInvitationRequest(): JobFiledropInvitationRequest {
    const { signalingServer: _server, ...base } =
      validWebrtcInvitationRequest();
    return { ...base, channel: "filedrop" };
  }

  function folderBytes(root: string): Record<string, string> {
    return Object.fromEntries(
      fs
        .readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => [
          entry.name,
          fs.readFileSync(path.join(root, entry.name), "utf8"),
        ]),
    );
  }

  /** A manager over a working folder holding the unused filedrop invitation
   * it minted, opened, whose `invite` and `config set` children each run for
   * a while after they read and write. */
  async function mintedFolder(
    stub: NodeJS.ProcessEnv = {},
  ): Promise<{ manager: JobManager; root: string }> {
    const root = scratchDir("config-save-minted");
    const manager = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      jobInputDir: inviteInputDir(scratchDir),
      jobRendezvousDir: scratchDir("rvz"),
      childEnv: {
        ...(await inviteStubEnv()),
        STUB_DELAY_MS: "300",
        STUB_CONFIG_SET_DELAY_MS: "300",
        ...stub,
      },
    });
    managers.push(manager);
    await manager.mintInvitation(filedropInvitationRequest());
    manager.openMountedConfiguration();
    return { manager, root };
  }

  test("a mint is refused while a settings save runs, and the minted pair is kept", async () => {
    const { manager, root } = await mintedFolder();
    const before = folderBytes(root);
    const saving = manager.saveOpenedConfigurationSettings({
      pollIntervalMs: 100,
    });
    await expect(
      manager.mintInvitation(filedropInvitationRequest()),
    ).rejects.toBeInstanceOf(ConfigurationSaveBusyError);
    expect(folderBytes(root)).toEqual(before);
    expect(await saving).toEqual({ kind: "unchanged" });
    expect(folderBytes(root)).toEqual(before);
  });

  test("a settings save and a hand-back are refused while a mint runs, and neither writes", async () => {
    const record = path.join(scratchDir("record"), "config-set.json");
    const { manager, root } = await mintedFolder({
      STUB_CONFIG_SET_RECORD_FILE: record,
    });
    // With no key file beside the opened alcove.yaml, the mint runs
    // alcove invite over it.
    fs.rmSync(path.join(root, JOB_FILE_NAMES.key));
    const minting = manager.mintInvitation(filedropInvitationRequest());
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 100 }),
    ).toEqual({
      kind: "refused",
      message: CONFIGURATION_INVITATION_MINT_MESSAGE,
    });
    expect(
      await manager.handBackOpenedConfiguration({
        linkageTerms: validLinkageTerms(),
        signing: { mode: "certificate" },
      }),
    ).toEqual({
      kind: "refused",
      message: CONFIGURATION_INVITATION_MINT_MESSAGE,
    });
    const minted = await minting;
    expect(minted.token).not.toBe("");
    expect(fs.existsSync(record)).toBe(false);
    expect(Object.keys(folderBytes(root)).sort()).toEqual(
      [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key].sort(),
    );
  });

  test("a create and a mint are refused while a terms apply runs, and neither writes", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, {
      STUB_EXIT_CODE: "64",
      STUB_TERMS_PROPOSAL: "proposal",
      STUB_APPLY_DELAY_MS: "300",
      STUB_APPLY_EXIT_CODE: "0",
      STUB_FD3_EVENTS: JSON.stringify([
        {
          v: 1,
          type: "error",
          category: "config",
          message: "this run is not attended.",
          termsChange: { proposalWritten: true, otherTerms: [] },
        },
      ]),
    });
    manager.openMountedConfiguration();
    const id = await manager.createJob(openedIntent());
    await settledRun(manager, id);
    const before = folderBytes(root);

    const applying = manager.applyTermsProposal(id);
    await manager.deleteJob(id);
    expect(manager.occupiedSlotId()).toBeNull();
    await expect(manager.createJob(openedIntent())).rejects.toBeInstanceOf(
      TermsApplyBusyError,
    );
    await expect(
      manager.mintInvitation(filedropInvitationRequest()),
    ).rejects.toBeInstanceOf(TermsApplyBusyError);
    expect(manager.occupiedSlotId()).toBeNull();
    await applying;
    expect(folderBytes(root)).toEqual(before);
  });

  test("discarding an acceptance's run while a settings save runs leaves its pair", async () => {
    const root = scratchDir("config-save-accepted");
    const manager = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      heldInvitations: testHeldInvitations(),
      jobInputDir: inviteInputDir(scratchDir),
      jobRendezvousDir: scratchDir("rvz"),
      childEnv: {
        ...acceptStubEnv({ connection: { channel: "filedrop", path: "/x" } }),
        STUB_FD3_EVENTS: JSON.stringify([]),
        STUB_CONFIG_SET_DELAY_MS: "300",
      },
    });
    managers.push(manager);
    const id = await manager.createJob(validFiledropAcceptanceIntent());
    await settledRun(manager, id);
    manager.openMountedConfiguration();
    const before = folderBytes(root);

    const saving = manager.saveOpenedConfigurationSettings({
      pollIntervalMs: 100,
    });
    expect(await manager.deleteJob(id)).toBe(true);
    expect(folderBytes(root)).toEqual(before);
    expect(await saving).toEqual({ kind: "unchanged" });
    expect(folderBytes(root)).toEqual(before);
  });
});
