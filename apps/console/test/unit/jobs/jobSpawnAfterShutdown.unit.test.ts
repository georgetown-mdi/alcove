import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { ConsoleShuttingDownError } from "@jobs/jobErrors";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";
import { termsPreviewDigest } from "@jobs/pastedTermsApply";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";
import { waitFor } from "@alcove/testkit/waitFor";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
  TEST_SIGNALING_ADDRESS,
  VALID_SHARED_SECRET,
  inviteInputDir,
  validIntent,
  validLinkageTerms,
  validWebrtcInvitationRequest,
} from "../../utils/jobFixtures";

import type * as WorkdirModule from "@jobs/workdir";

// Once the server has begun shutting down, a child spawned now would be killed
// mid-run or outlive the server, so every spawn is refused. So is a pasted
// credential, whose file would outlive the server.

const { removal } = vi.hoisted(() => ({ removal: { fail: false } }));

vi.mock("@jobs/workdir", async (importOriginal) => {
  const original = await importOriginal<typeof WorkdirModule>();
  return {
    ...original,
    removeWorkdir: async (workdir: string) => {
      if (removal.fail) throw new Error("EACCES: permission denied, rmdir");
      await original.removeWorkdir(workdir);
    },
  };
});

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

afterEach(() => {
  removal.fail = false;
  removeScratchDirs();
});

function manager(argvFile: string): { manager: JobManager; dataRoot: string } {
  const dataRoot = scratchDir("spawn-refusal-root");
  return {
    dataRoot,
    manager: new JobManager({
      dataRoot,
      binaryPath: STUB_CLI_PATH,
      jobRendezvousDir: scratchDir("spawn-refusal-rvz"),
      childEnv: { STUB_ARGV_FILE: argvFile },
    }),
  };
}

describe("spawns and pasted credentials are refused once shutdown has started", () => {
  test("a create after shutdown is refused with nothing on disk", async () => {
    const argvFile = path.join(scratchDir("spawn-refusal-argv"), "argv");
    const { manager: jobs, dataRoot } = manager(argvFile);
    await jobs.shutdown();

    await expect(jobs.createJob(validIntent())).rejects.toBeInstanceOf(
      ConsoleShuttingDownError,
    );
    expect(fs.readdirSync(dataRoot)).toEqual([]);
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  test("a create in flight when shutdown starts spawns no child and removes its folder", async () => {
    const argvFile = path.join(scratchDir("spawn-refusal-argv"), "argv");
    const { manager: jobs, dataRoot } = manager(argvFile);

    const created = jobs.createJob(validIntent());
    await jobs.shutdown();

    await expect(created).rejects.toBeInstanceOf(ConsoleShuttingDownError);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  test("a failed folder removal does not replace the refusal", async () => {
    const argvFile = path.join(scratchDir("spawn-refusal-argv"), "argv");
    const { manager: jobs } = manager(argvFile);
    removal.fail = true;

    const created = jobs.createJob(validIntent());
    await jobs.shutdown();

    await expect(created).rejects.toBeInstanceOf(ConsoleShuttingDownError);
  });

  test("the host-key probe, the signing fingerprint and the terms apply are refused", async () => {
    const argvFile = path.join(scratchDir("spawn-refusal-argv"), "argv");
    const { manager: jobs } = manager(argvFile);
    await jobs.shutdown();

    await expect(
      jobs.probeSftpHostKey({ host: "sftp.example.org" }),
    ).rejects.toBeInstanceOf(ConsoleShuttingDownError);
    await expect(
      jobs.resolveSigningFingerprint({
        identityLabel: "inviter",
        exportCertificate: false,
      }),
    ).rejects.toBeInstanceOf(ConsoleShuttingDownError);
    await expect(
      jobs.applyTermsProposal("00000000-0000-4000-8000-000000000000"),
    ).rejects.toBeInstanceOf(ConsoleShuttingDownError);
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  const pasted = { kind: "raw", value: "s3cret" } as const;

  test("a pasted credential for an authored connection is refused and not written", async () => {
    const credentialScratchDir = scratchDir("spawn-refusal-pasted");
    const jobs = new JobManager({
      dataRoot: scratchDir("spawn-refusal-root"),
      binaryPath: STUB_CLI_PATH,
      credentialScratchDir,
    });
    await jobs.shutdown();

    expect(() =>
      jobs.authorSftpServer({
        host: "sftp.example.org",
        username: "linkage",
        path: "/exchange",
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        credential: { ...pasted, credType: "password" },
      }),
    ).toThrow(ConsoleShuttingDownError);
    expect(fs.readdirSync(credentialScratchDir)).toEqual([]);
  });

  test("a pasted credential for an opened configuration is refused and not written", async () => {
    const dataRoot = scratchDir("spawn-refusal-root");
    fs.writeFileSync(
      path.join(dataRoot, JOB_FILE_NAMES.config),
      stringifyYaml({
        connection: {
          channel: "sftp",
          server: {
            host: "sftp.example.org",
            path: "/exchange",
            username: "linkage",
            host_key_fingerprint: TEST_HOST_KEY_FINGERPRINT,
            password: "@/no/such/sftp-password",
          },
        },
        linkage_terms: snakeizeKeys(getDefaultLinkageTerms("County Health")),
      }),
    );
    const credentialScratchDir = scratchDir("spawn-refusal-pasted");
    const jobs = new JobManager({
      dataRoot,
      binaryPath: STUB_CLI_PATH,
      credentialScratchDir,
    });
    jobs.openMountedConfiguration();
    await jobs.shutdown();

    expect(() =>
      jobs.supplyServerCredential({
        setting: "connection.server.password",
        credential: pasted,
      }),
    ).toThrow(ConsoleShuttingDownError);
    expect(fs.readdirSync(credentialScratchDir)).toEqual([]);
  });
});

const ID = "00000000-0000-4000-8000-000000000000";

/** Public methods that answer from, or write, what a manager holds. */
const HELD_STATE_CALLS: ReadonlyArray<[string, (jobs: JobManager) => unknown]> =
  [
    ["createJob", (jobs) => jobs.createJob(validIntent())],
    ["mintInvitation", (jobs) => jobs.mintInvitation({} as never)],
    ["getJob", (jobs) => jobs.getJob(ID)],
    ["getJobView", (jobs) => jobs.getJobView(ID)],
    ["getJobHandoff", (jobs) => jobs.getJobHandoff(ID)],
    ["describeJobFolder", (jobs) => jobs.describeJobFolder(ID)],
    ["occupiedSlotId", (jobs) => jobs.occupiedSlotId()],
    ["cancelJob", (jobs) => jobs.cancelJob({} as never)],
    ["deleteJob", (jobs) => jobs.deleteJob(ID)],
    ["authorSftpServer", (jobs) => jobs.authorSftpServer({})],
    ["clearAuthoredSftpServer", (jobs) => jobs.clearAuthoredSftpServer()],
    ["sftpProjection", (jobs) => jobs.sftpProjection()],
    ["authorSignalingServer", (jobs) => jobs.authorSignalingServer({})],
    [
      "clearAuthoredSignalingServer",
      (jobs) => jobs.clearAuthoredSignalingServer(),
    ],
    ["signalingServerProjection", (jobs) => jobs.signalingServerProjection()],
    ["supplyServerCredential", (jobs) => jobs.supplyServerCredential({})],
    [
      "clearSuppliedServerCredentials",
      (jobs) => jobs.clearSuppliedServerCredentials(),
    ],
    ["referencedCredentialPaths", (jobs) => jobs.referencedCredentialPaths()],
    ["relayCheckOffer", (jobs) => jobs.relayCheckOffer()],
    ["checkRelay", (jobs) => jobs.checkRelay({ configurationDigest: "" })],
    ["verifyReceipt", (jobs) => jobs.verifyReceipt({} as never)],
    ["readDefaultSigningKey", (jobs) => jobs.readDefaultSigningKey()],
    [
      "showWorkingFolderConfiguration",
      (jobs) => jobs.showWorkingFolderConfiguration(),
    ],
    ["openMountedConfiguration", (jobs) => jobs.openMountedConfiguration()],
    [
      "handBackOpenedConfiguration",
      (jobs) => jobs.handBackOpenedConfiguration({} as never),
    ],
    [
      "saveOpenedConfigurationSettings",
      (jobs) => jobs.saveOpenedConfigurationSettings({}),
    ],
    ["makeTermsUpdate", (jobs) => jobs.makeTermsUpdate()],
    ["applyTermsUpdate", (jobs) => jobs.applyTermsUpdate({} as never)],
    ["previewTermsUpdate", (jobs) => jobs.previewTermsUpdate({} as never)],
    [
      "reviewInvitation",
      (jobs) => jobs.reviewInvitation({ kind: "pasted", invitation: "x" }),
    ],
    ["heldInvitation", (jobs) => jobs.heldInvitation(ID)],
    [
      "trustPresentedPartnerCertificate",
      (jobs) => jobs.trustPresentedPartnerCertificate(ID),
    ],
  ];

describe("a manager that has begun its shutdown", () => {
  test.each(HELD_STATE_CALLS)("refuses %s", async (_name, call) => {
    const jobs = new JobManager({
      dataRoot: scratchDir("after-shutdown-root"),
      binaryPath: STUB_CLI_PATH,
    });
    await jobs.shutdown();

    await expect(
      Promise.resolve().then(() => call(jobs)),
    ).rejects.toBeInstanceOf(ConsoleShuttingDownError);
  });

  test.each([
    [
      "a coordination server being read",
      (jobs: JobManager) =>
        jobs.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS }),
    ],
    [
      "a coordination server whose address read fails",
      (jobs: JobManager) =>
        jobs.authorSignalingServer({ address: "http://127.0.0.1:1/" }),
    ],
    [
      "a job folder being read",
      (jobs: JobManager) => jobs.describeJobFolder(ID),
    ],
    [
      "an invitation being reviewed",
      (jobs: JobManager) =>
        jobs.reviewInvitation({ kind: "pasted", invitation: "x" }),
    ],
  ])("refuses %s when the shutdown begins", async (_name, call) => {
    const jobs = new JobManager({
      dataRoot: scratchDir("mid-shutdown-root"),
      binaryPath: STUB_CLI_PATH,
      childEnv: { STUB_DELAY_MS: "10000" },
    });

    const answer = call(jobs);
    const stopped = jobs.shutdown();

    await expect(answer).rejects.toBeInstanceOf(ConsoleShuttingDownError);
    await stopped;
  });

  test("refuses a mint whose kept alcove.yaml is being shown, and starts no alcove invite", async () => {
    const dataRoot = scratchDir("mid-shutdown-root");
    fs.writeFileSync(
      path.join(dataRoot, JOB_FILE_NAMES.config),
      "connection: { channel: webrtc }\n",
    );
    const argvFile = path.join(scratchDir("mid-shutdown-argv"), "argv.json");
    const jobs = new JobManager({
      dataRoot,
      binaryPath: STUB_CLI_PATH,
      jobInputDir: inviteInputDir(scratchDir),
      childEnv: { STUB_SHOW_DELAY_MS: "10000", STUB_ARGV_FILE: argvFile },
    });

    const answer = jobs.mintInvitation(validWebrtcInvitationRequest());
    answer.catch(() => {});
    await waitFor(() => fs.existsSync(argvFile), {
      timeoutMs: 10_000,
      message: "alcove config show did not start",
    });
    const stopped = jobs.shutdown();

    await expect(answer).rejects.toBeInstanceOf(ConsoleShuttingDownError);
    await stopped;
    expect(fs.readFileSync(argvFile, "utf8")).not.toContain('"invite"');
  });

  test("refuses a terms apply whose preview is running, and starts no apply child", async () => {
    const dataRoot = scratchDir("mid-shutdown-root");
    fs.writeFileSync(
      path.join(dataRoot, JOB_FILE_NAMES.config),
      stringifyYaml(
        snakeizeKeys({
          connection: { channel: "filedrop", path: "/srv/exchange" },
          linkageTerms: validLinkageTerms(),
        }),
      ),
    );
    fs.writeFileSync(
      path.join(dataRoot, ".alcove.key"),
      JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
      { mode: 0o600 },
    );
    const log = path.join(scratchDir("mid-shutdown-log"), "apply.log");
    const jobs = new JobManager({
      dataRoot,
      binaryPath: STUB_CLI_PATH,
      childEnv: { STUB_APPLY_DELAY_MS: "10000", STUB_APPLY_LOG_FILE: log },
    });
    jobs.openMountedConfiguration();

    const answer = jobs.applyTermsUpdate({
      update: "x",
      previewDigest: termsPreviewDigest(
        `${JSON.stringify({ version: 1, otherTerms: [], stated: ["linkage terms: no change"] })}\n`,
      ),
    });
    await waitFor(() => fs.existsSync(log), {
      timeoutMs: 5000,
      message: "the apply's preview did not start",
    });
    const stopped = jobs.shutdown();

    await expect(answer).rejects.toBeInstanceOf(ConsoleShuttingDownError);
    await stopped;
    const children = fs.readFileSync(log, "utf8").trim().split("\n");
    expect(children).toHaveLength(1);
    expect(children[0]).toContain("--dry-run");
  });
});
