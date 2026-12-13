import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { snakeizeKeys } from "@alcove/core";

import { JOB_FILE_NAMES } from "@jobContract/intentSchemas";
import { JobManager } from "@jobs/jobManager";
import { partnerCertificatePinnedNotice } from "@jobs/partnerPinNotice";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
  TEST_INVITE_INPUT_NAME,
  TEST_SIGNALING_ADDRESS,
  TEST_SIGNALING_SERVER,
  VALID_SHARED_SECRET,
  acceptStubEnv,
  inviteInputDir,
  inviteStubEnv,
  testHeldInvitations,
  trackScratchDirs,
  validFiledropAcceptanceIntent,
  validIntent,
  validLinkageTerms,
  validSftpIntent,
  validWebrtcAcceptanceIntent,
  validWebrtcIntent,
  validWebrtcInvitationRequest,
} from "../../utils/jobFixtures";

import type {
  JobCreateIntent,
  JobFiledropExchangeIntent,
  JobSftpExchangeIntent,
  JobWebrtcExchangeIntent,
} from "@jobContract/intentSchemas";
import type { JobRecord } from "@jobs/jobManager";

// Which console runs keep a partner fingerprint adopted at first contact in
// the working folder's alcove.yaml, measured per run kind: the stub CLI writes
// the adopted value into the configuration it was started with, as the real
// CLI does, and the test reads the working folder's file and the notice the
// console relays. A run over the working folder's own configuration saves it;
// a run composed into its own folder does not.

const ADOPTED_FINGERPRINT = "E".repeat(42) + "A";

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdown();
  cleanup();
});

/** The run's stub environment: the CLI adopts the partner's certificate,
 * writes it into its configuration, then emits its warning. */
const FIRST_CONTACT_ENV = {
  STUB_PARTNER_PIN: ADOPTED_FINGERPRINT,
  STUB_FD3_EVENTS: JSON.stringify([
    {
      v: 1,
      type: "warning",
      source: "partnerCertificatePinned",
      message: `Pinned ${ADOPTED_FINGERPRINT}.`,
    },
    { v: 1, type: "result", resultWritten: true },
  ]),
};

const SIGNED = { signing: { mode: "certificate" as const } };

function managerOver(
  dataRoot: string,
  childEnv: Record<string, string>,
  extra: { jobRendezvousDir?: string; jobInputDir?: string } = {},
): JobManager {
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    heldInvitations: testHeldInvitations(),
    childEnv: { ...childEnv, ...FIRST_CONTACT_ENV },
    ...extra,
  });
  managers.push(manager);
  return manager;
}

/** Author an SFTP connection whose credential file is outside the data
 * root. */
function authorSftp(manager: JobManager): void {
  const secretPath = path.join(scratchDir("sftp-secret"), "password");
  fs.writeFileSync(secretPath, "s3cret\n");
  manager.authorSftpServer({
    host: "authored.sftp.test",
    username: "linkage",
    path: "/exchange",
    hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
    credential: { kind: "ref", ref: `@${secretPath}`, credType: "password" },
  });
}

/** A working folder holding an `alcove.yaml` over `connection` and the key
 * file beside it, as `alcove invite` or `alcove accept` leaves one. */
function mountedFolder(connection: Record<string, unknown>): string {
  const dataRoot = scratchDir("opened");
  fs.writeFileSync(
    path.join(dataRoot, JOB_FILE_NAMES.config),
    stringifyYaml(
      snakeizeKeys({ connection, linkageTerms: validLinkageTerms() }),
    ),
  );
  fs.writeFileSync(
    path.join(dataRoot, ".alcove.key"),
    JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
    { mode: 0o600 },
  );
  return dataRoot;
}

/** `intent` as a run of the opened configuration, which uses the key file
 * beside it, signing receipts. */
function openedIntent(
  intent:
    JobFiledropExchangeIntent | JobSftpExchangeIntent | JobWebrtcExchangeIntent,
): JobCreateIntent {
  const { sharedSecret: _omitted, ...rest } = intent;
  return { ...rest, mountedConfigurationOpened: true, ...SIGNED };
}

async function finished(
  manager: JobManager,
  intent: JobCreateIntent,
): Promise<JobRecord> {
  const id = await manager.createJob(intent);
  await vi.waitFor(() => expect(manager.getJob(id)?.terminal).not.toBeNull(), {
    timeout: 20_000,
  });
  return manager.getJob(id)!;
}

function relayedNotice(record: JobRecord): unknown {
  return record.events
    .map((entry) => entry.event)
    .find((event) => event.type === "warning")?.message;
}

function workingFolderConfig(dataRoot: string): string {
  return fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8");
}

interface RunKind {
  kind: string;
  saved: boolean;
  run: () => Promise<{ dataRoot: string; record: JobRecord }>;
}

const RUN_KINDS: Array<RunKind> = [
  {
    kind: "a WebRTC run of an invitation created in the console",
    saved: true,
    async run() {
      const dataRoot = scratchDir("webrtc-invite");
      const manager = managerOver(dataRoot, await inviteStubEnv(), {
        jobInputDir: inviteInputDir(scratchDir),
      });
      await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
      await manager.mintInvitation(validWebrtcInvitationRequest(SIGNED));
      const record = await finished(
        manager,
        validWebrtcIntent({
          ...SIGNED,
          inputFile: { name: TEST_INVITE_INPUT_NAME },
          inputCsv: undefined,
        }),
      );
      return { dataRoot, record };
    },
  },
  {
    kind: "a WebRTC acceptance",
    saved: true,
    async run() {
      const dataRoot = scratchDir("webrtc-accept");
      const manager = managerOver(dataRoot, acceptStubEnv(), {
        jobInputDir: inviteInputDir(scratchDir),
      });
      await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
      const record = await finished(
        manager,
        validWebrtcAcceptanceIntent(SIGNED),
      );
      return { dataRoot, record };
    },
  },
  {
    kind: "a shared-folder acceptance",
    saved: true,
    async run() {
      const dataRoot = scratchDir("filedrop-accept");
      const manager = managerOver(
        dataRoot,
        acceptStubEnv({ connection: { channel: "filedrop", path: "/x" } }),
        {
          jobInputDir: inviteInputDir(scratchDir),
          jobRendezvousDir: scratchDir("rendezvous"),
        },
      );
      const record = await finished(
        manager,
        validFiledropAcceptanceIntent(SIGNED),
      );
      return { dataRoot, record };
    },
  },
  {
    kind: "an SFTP run of an invitation created in the console",
    saved: true,
    async run() {
      const dataRoot = scratchDir("sftp-invite");
      const manager = managerOver(dataRoot, await inviteStubEnv(), {
        jobInputDir: inviteInputDir(scratchDir),
      });
      authorSftp(manager);
      const { signalingServer: _server, ...request } =
        validWebrtcInvitationRequest(SIGNED);
      await manager.mintInvitation({ ...request, channel: "sftp" });
      const record = await finished(
        manager,
        validSftpIntent({
          ...SIGNED,
          side: "inviter",
          inputFile: { name: TEST_INVITE_INPUT_NAME },
          inputCsv: undefined,
        }),
      );
      return { dataRoot, record };
    },
  },
  {
    kind: "a run of an opened WebRTC alcove.yaml",
    saved: true,
    async run() {
      const dataRoot = mountedFolder({
        channel: "webrtc",
        server: TEST_SIGNALING_SERVER,
        role: "inviter",
      });
      const manager = managerOver(
        dataRoot,
        {},
        {
          jobInputDir: inviteInputDir(scratchDir),
        },
      );
      manager.openMountedConfiguration();
      const record = await finished(
        manager,
        openedIntent(
          validWebrtcIntent({
            inputFile: { name: TEST_INVITE_INPUT_NAME },
            inputCsv: undefined,
          }),
        ),
      );
      return { dataRoot, record };
    },
  },
  {
    kind: "a run of an opened shared-folder alcove.yaml",
    saved: false,
    async run() {
      const dataRoot = mountedFolder({
        channel: "filedrop",
        path: "/srv/exchange",
      });
      const manager = managerOver(
        dataRoot,
        {},
        {
          jobRendezvousDir: scratchDir("rendezvous"),
        },
      );
      manager.openMountedConfiguration();
      const record = await finished(manager, openedIntent(validIntent()));
      return { dataRoot, record };
    },
  },
  {
    kind: "a run of an opened SFTP alcove.yaml",
    saved: true,
    async run() {
      const dataRoot = mountedFolder({
        channel: "sftp",
        server: {
          host: "opened.sftp.test",
          username: "linkage",
          path: "/exchange",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        },
      });
      const manager = managerOver(dataRoot, {});
      manager.openMountedConfiguration();
      const record = await finished(manager, openedIntent(validSftpIntent()));
      return { dataRoot, record };
    },
  },
];

describe("where a partner fingerprint adopted at first contact is saved", () => {
  test.each(RUN_KINDS)(
    "$kind: saved to the working folder is $saved",
    async ({ run, saved }) => {
      const { dataRoot, record } = await run();
      expect(relayedNotice(record)).toBe(
        partnerCertificatePinnedNotice(ADOPTED_FINGERPRINT, saved),
      );
      if (saved)
        expect(workingFolderConfig(dataRoot)).toContain(ADOPTED_FINGERPRINT);
      else
        expect(workingFolderConfig(dataRoot)).not.toContain(
          ADOPTED_FINGERPRINT,
        );
    },
  );
});
