import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { generateSigningIdentity } from "@alcove/signing/signingIdentity";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";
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
import { ConfigurationLoadRefusedError } from "@jobs/configLoad";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { signingIdentityPath } from "@jobs/signingIdentity";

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

/** The document `alcove.yaml` in `root` holds now. */
function savedDocument(root: string): Record<string, unknown> {
  return parseYaml(
    fs.readFileSync(path.join(root, "alcove.yaml"), "utf8"),
  ) as Record<string, unknown>;
}

const METADATA = [
  { name: "dob", type: "date_of_birth", role: "linkage", isPayload: false },
] as const satisfies Metadata;

describe("saving an opened configuration's settings", () => {
  test("changes the settings asked for, keeping every other line, then opens what it wrote", async () => {
    const root = mountedRoot();
    const configPath = path.join(root, "alcove.yaml");
    const commented =
      "# agreed with the county in March\n" +
      documentText({ peerTimeoutMs: 60_000 }).replace(
        "path: /srv/exchange",
        "path: /srv/exchange # the folder both mount",
      );
    fs.writeFileSync(configPath, commented);
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    expect(
      await manager.saveOpenedConfigurationSettings({ peerTimeoutMs: 120_000 }),
    ).toEqual({ kind: "saved", warnings: [] });
    expect(fs.readFileSync(configPath, "utf8")).toBe(
      commented.replace("peer_timeout_ms: 60000", "peer_timeout_ms: 120000"),
    );
    // Opened again from the written bytes, so a second save is not refused as
    // a file changed since it was opened.
    expect(
      await manager.saveOpenedConfigurationSettings({ peerTimeoutMs: 120_000 }),
    ).toEqual({ kind: "unchanged" });
  });

  test("writes each setting at its own key, and removes one sent as null", async () => {
    const root = mountedRoot();
    fs.writeFileSync(
      path.join(root, "alcove.yaml"),
      documentText({ serverConnectTimeoutMs: 30_000 }),
    );
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    expect(
      await manager.saveOpenedConfigurationSettings({
        pollIntervalMs: 100,
        peerTimeoutMs: 600_000,
        inactivityTimeoutMs: 20_000,
        serverConnectTimeoutMs: null,
        maxReconnectAttempts: 0,
        timestampInFilename: true,
        locklessRendezvous: true,
        peerId: "site-a",
        writeWithoutRenaming: true,
        ignoreFilesOlderThanMs: "infinite",
        csvDelimiter: "|",
        includeMatchingKey: true,
        includeOwnColumns: "all",
        retentionDisposition: "--filed under case 12",
        tokenMaxAgeDays: 30,
        signingMode: "none",
      }),
    ).toMatchObject({ kind: "saved" });
    expect(savedDocument(root)).toMatchObject({
      connection: {
        channel: "filedrop",
        path: "/srv/exchange",
        options: {
          poll_interval_ms: 100,
          peer_timeout_ms: 600_000,
          inactivity_timeout_ms: 20_000,
          max_reconnect_attempts: 0,
          timestamp_in_filename: true,
          lockless_rendezvous: true,
          peer_id: "site-a",
          write_without_renaming: true,
          ignore_files_older_than_ms: "infinite",
        },
      },
      csv_delimiter: "|",
      include_matching_key: true,
      include_own_columns: "all",
      retention_disposition: "--filed under case 12",
      authentication: { token_max_age_days: 30 },
      signing: { mode: "none" },
    });
    expect(
      fs.readFileSync(path.join(root, "alcove.yaml"), "utf8"),
    ).not.toContain("server_connect_timeout_ms");
  });

  test("the terms, metadata and cleaning replace the file's blocks", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    const linkageTerms = {
      ...validLinkageTerms(),
      date: "2026-12-10",
    };
    expect(
      await manager.saveOpenedConfigurationSettings({
        linkageTerms,
        metadata: METADATA,
      }),
    ).toEqual({ kind: "saved", warnings: [] });
    const saved = savedDocument(root);
    expect(saved.linkage_terms).toEqual(snakeizeKeys(linkageTerms));
    expect(saved.metadata).toEqual([
      {
        name: "dob",
        type: "date_of_birth",
        role: "linkage",
        is_payload: false,
      },
    ]);
    expect(saved).not.toHaveProperty("standardization");
  });

  test.each([
    ["nothing to change", {}],
    ["what the file states", { linkageTerms: validLinkageTerms() }],
  ])("%s answers unchanged and writes nothing", async (_label, save) => {
    const root = mountedRoot();
    const configPath = path.join(root, "alcove.yaml");
    const before = fs.statSync(configPath, { bigint: true });
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    expect(await manager.saveOpenedConfigurationSettings(save)).toEqual({
      kind: "unchanged",
    });
    const after = fs.statSync(configPath, { bigint: true });
    expect([after.ino, after.mtimeNs]).toEqual([before.ino, before.mtimeNs]);
  });

  test("a save naming an identity bound to another name than the terms' answers that warning", async () => {
    const root = mountedRoot();
    saveSigningIdentity(
      signingIdentityPath(root),
      await generateSigningIdentity("Another Agency"),
    );
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    expect(
      await manager.saveOpenedConfigurationSettings({
        signingMode: "certificate",
      }),
    ).toEqual({
      kind: "saved",
      warnings: [
        expect.stringContaining('the signing key is bound to "Another Agency"'),
      ],
    });
  });

  test("no console source names the config set command as a child's arguments", () => {
    const sources = path.resolve(import.meta.dirname, "../../../src");
    const naming = fs
      .readdirSync(sources, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".ts"))
      .filter((name) =>
        /"config",\s*"set"/.test(
          fs.readFileSync(path.join(sources, name), "utf8"),
        ),
      );
    expect(naming).toEqual([]);
  });

  test("a refused edit answers why, naming no command, and leaves the file as opened", async () => {
    const root = mountedRoot();
    const before = fs.readFileSync(path.join(root, "alcove.yaml"));
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    const result = await manager.saveOpenedConfigurationSettings({
      peerTimeoutMs: 2500,
      pollIntervalMs: 100,
    });
    expect(result).toEqual({
      kind: "edit-refused",
      detail:
        "connection.options.peer_timeout_ms takes a whole number of " +
        "seconds, at most about 24 days. Nothing was written.",
    });
    expect(fs.readFileSync(path.join(root, "alcove.yaml"))).toEqual(before);
  });

  test("a setting under a YAML anchor is refused in the console's own words", async () => {
    const root = mountedRoot();
    const configPath = path.join(root, "alcove.yaml");
    fs.writeFileSync(
      configPath,
      documentText({ peerTimeoutMs: 60_000 }).replace(
        "peer_timeout_ms: 60000",
        "peer_timeout_ms: &wait 60000",
      ),
    );
    const before = fs.readFileSync(configPath, "utf8");
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    const result = await manager.saveOpenedConfigurationSettings({
      peerTimeoutMs: 120_000,
    });
    expect(result).toEqual({
      kind: "edit-refused",
      detail: expect.stringContaining(
        "Alcove does not change it. Edit that line by hand.",
      ) as unknown,
    });
    expect(JSON.stringify(result)).not.toContain("config set");
    expect(fs.readFileSync(configPath, "utf8")).toBe(before);
  });

  test("is refused, writing nothing, where the console restarted or the file changed since it was opened", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    const refusal = {
      kind: "refused",
      message: CONFIGURATION_CHANGED_SINCE_OPENED_MESSAGE,
      reason: "configuration-changed",
    };
    expect(refusal.message).toContain(
      "Changes on the steps that are not saved are lost.",
    );
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 100 }),
    ).toEqual(refusal);
    manager.openMountedConfiguration();
    fs.appendFileSync(path.join(root, "alcove.yaml"), "# edited by hand\n");
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 100 }),
    ).toEqual(refusal);
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      `${documentText()}# edited by hand\n`,
    );
  });

  test("is refused, writing nothing, for an opened configuration on another channel", async () => {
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
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 100 }),
    ).toEqual({ kind: "refused", message: SETTINGS_SAVE_CHANNEL_MESSAGE });
    expect(savedDocument(root).connection).not.toHaveProperty("options");
  });

  test("a written file the console cannot open again answers saved, with the open's refusal", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    vi.spyOn(
      manager as unknown as { openAndKeepConfiguration: () => unknown },
      "openAndKeepConfiguration",
    ).mockImplementation(() => {
      throw new ConfigurationLoadRefusedError("Fix it, then open it again.");
    });
    const result = await manager.saveOpenedConfigurationSettings({
      pollIntervalMs: 100,
    });
    expect(result).toEqual({
      kind: "saved",
      warnings: [],
      reopenRefusal: "Fix it, then open it again.",
    });
    expect(savedDocument(root).connection).toMatchObject({
      options: { poll_interval_ms: 100 },
    });
  });

  test("a save writing when the shutdown begins answers saved", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    const saving = manager.saveOpenedConfigurationSettings({
      pollIntervalMs: 100,
    });
    await manager.shutdown();
    await expect(saving).resolves.toMatchObject({ kind: "saved" });
  });

  test("is refused while a run of the opened configuration is in progress", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, { STUB_DELAY_MS: "5000" });
    manager.openMountedConfiguration();
    await manager.createJob(openedIntent());
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 100 }),
    ).toEqual({ kind: "refused", message: EXCHANGE_RUNNING_SAVE_MESSAGE });
    expect(savedDocument(root).connection).not.toHaveProperty("options");
  });

  test("runs one at a time, and holds a new run off while it runs", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    // Each is asked for before the first save settles.
    const first = manager.saveOpenedConfigurationSettings({
      pollIntervalMs: 100,
    });
    const second = manager.saveOpenedConfigurationSettings({
      peerId: "site-a",
    });
    const handBack = manager.handBackOpenedConfiguration({
      linkageTerms: validLinkageTerms(),
      signing: { mode: "certificate" },
    });
    const run = expect(
      manager.createJob(openedIntent()),
    ).rejects.toBeInstanceOf(ConfigurationSaveBusyError);
    expect(await second).toEqual({ kind: "busy" });
    expect(await handBack).toEqual({ kind: "busy" });
    await run;
    expect(await first).toEqual({ kind: "saved", warnings: [] });
    expect(savedDocument(root).connection).toMatchObject({
      options: { poll_interval_ms: 100 },
    });
  });

  test("a terms apply and a save each wait for the other", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, {
      STUB_EXIT_CODE: "64",
      STUB_TERMS_PROPOSAL: "proposal",
      STUB_APPLY_DELAY_MS: "300",
      // Refused, so the proposal can still be asked for again.
      STUB_APPLY_EXIT_CODE: "64",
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

    const applying = manager.applyTermsProposal(id);
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 100 }),
    ).toEqual({ kind: "refused", message: CONFIGURATION_TERMS_APPLY_MESSAGE });
    expect(await applying).toMatchObject({ kind: "refused" });

    const saving = manager.saveOpenedConfigurationSettings({
      pollIntervalMs: 100,
    });
    expect(await manager.applyTermsProposal(id)).toEqual({ kind: "busy" });
    await saving;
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
   * it minted, opened, whose `invite` child runs for a while after it reads
   * and writes. */
  async function mintedFolder(): Promise<{
    manager: JobManager;
    root: string;
  }> {
    const root = scratchDir("config-save-minted");
    const manager = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      jobInputDir: inviteInputDir(scratchDir),
      jobRendezvousDir: scratchDir("rvz"),
      childEnv: {
        ...(await inviteStubEnv()),
        STUB_DELAY_MS: "300",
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
    expect(await saving).toEqual({ kind: "saved", warnings: [] });
    expect(folderBytes(root)).toEqual({
      ...before,
      [JOB_FILE_NAMES.config]: expect.stringContaining(
        "poll_interval_ms: 100",
      ) as unknown,
    });
  });

  test("a settings save and a hand-back are refused while a mint runs, and neither writes", async () => {
    const { manager, root } = await mintedFolder();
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
    expect(folderBytes(root)[JOB_FILE_NAMES.config]).not.toContain(
      "poll_interval_ms: 100",
    );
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
    expect(await saving).toEqual({ kind: "saved", warnings: [] });
    expect(folderBytes(root)).toEqual({
      ...before,
      [JOB_FILE_NAMES.config]: expect.stringContaining(
        "poll_interval_ms: 100",
      ) as unknown,
    });
  });
});
