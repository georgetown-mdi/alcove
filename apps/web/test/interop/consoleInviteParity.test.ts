import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  decodeInvitation,
  deriveHistoryVerifier,
  parseExchangeSpec,
  parseSensitiveJson,
  parseSensitiveYaml,
} from "@alcove/core";
import { waitFor } from "@alcove/testkit/waitFor";

import { JOB_FILE_NAMES } from "@jobContract/intentSchemas";
import { JobManager } from "@jobs/jobManager";
import { authoringStateFromDocument } from "@console/loadedConfig";
import { disclosedDocument } from "@jobs/configLoad";

import {
  TEST_HOST_KEY_FINGERPRINT,
  TEST_INVITE_INPUT_NAME,
  TEST_SIGNALING_ADDRESS,
  inviteInputDir,
  trackScratchDirs,
  validWebrtcIntent,
  validWebrtcInvitationRequest,
} from "../utils/jobFixtures";

import {
  cliEntry,
  expectCliSucceeded,
  invitationFrom,
  startCli,
} from "./cliParty";

import type { JobWebrtcInvitationRequest } from "@jobContract/intentSchemas";

/**
 * A console WebRTC invitation is the one `alcove invite` writes on the command
 * line: the terms are those a first `alcove invite` infers from the input,
 * the console mints through the built CLI, and an operator then runs
 * `alcove invite` by hand over the same configuration in a folder of their
 * own. The two key files and the two tokens hold the same fields, differing
 * only in the shared secret each mint draws and the expiry each stamps from
 * its own clock. A run past that expiry is refused by the CLI.
 */

const CLI_INVOCATION_TIMEOUT_MS = 120_000;
const LIFETIME_SECONDS = 7200;
const INVITER_IDENTITY = "Agency A, a@agency-a.example";

/** The two mints run moments apart, so their expiry stamps differ by at most
 * this. */
const EXPIRY_SKEW_MS = 60_000;

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdown();
  cleanup();
});

/** The verifier a key file stores derives from the shared secret it holds, so
 * it differs between two mints as the secret does. */
function withoutMintDraws(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const {
    sharedSecret: _secret,
    expires: _expires,
    invitationVerifier: _verifier,
    ...rest
  } = record;
  return rest;
}

async function expectVerifierOfOwnSecret(
  keyFile: Record<string, unknown>,
): Promise<void> {
  expect(keyFile.invitationVerifier).toBe(
    await deriveHistoryVerifier(String(keyFile.sharedSecret)),
  );
}

function keyFileOf(folder: string): Record<string, unknown> {
  return parseSensitiveJson(
    fs.readFileSync(path.join(folder, JOB_FILE_NAMES.key), "utf8"),
    "key file",
  ) as Record<string, unknown>;
}

/** A console over the built CLI, and an invitation request on the terms a
 * first `alcove invite` infers from the input. */
async function consoleMinting(
  options: Partial<ConstructorParameters<typeof JobManager>[0]> = {},
): Promise<{
  manager: JobManager;
  consoleFolder: string;
  inputDir: string;
  request: (
    overrides: Partial<JobWebrtcInvitationRequest>,
  ) => JobWebrtcInvitationRequest;
}> {
  const inputDir = inviteInputDir(scratchDir);
  const termsFolder = scratchDir("terms-invite");
  fs.copyFileSync(
    path.join(inputDir, TEST_INVITE_INPUT_NAME),
    path.join(termsFolder, TEST_INVITE_INPUT_NAME),
  );
  expectCliSucceeded(
    await startCli({
      args: ["invite", "--identity", INVITER_IDENTITY, TEST_INVITE_INPUT_NAME],
      cwd: termsFolder,
      timeoutMs: CLI_INVOCATION_TIMEOUT_MS,
    }),
    "invite",
  );
  const inferred = authoringStateFromDocument(
    disclosedDocument(
      parseExchangeSpec(
        parseSensitiveYaml(
          fs.readFileSync(
            path.join(termsFolder, JOB_FILE_NAMES.config),
            "utf8",
          ),
          "inferred terms",
        ),
      ),
    ),
  );

  const consoleFolder = scratchDir("console-invite");
  const manager = new JobManager({
    dataRoot: consoleFolder,
    binaryPath: cliEntry,
    jobInputDir: inputDir,
    ...options,
  });
  managers.push(manager);
  await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
  const request = (overrides: Partial<JobWebrtcInvitationRequest>) =>
    validWebrtcInvitationRequest({
      linkageTerms: inferred.linkageTerms,
      ...(inferred.metadata !== undefined
        ? { metadata: inferred.metadata }
        : {}),
      ...(inferred.standardization !== undefined
        ? { standardization: inferred.standardization }
        : {}),
      ...overrides,
    });
  return { manager, consoleFolder, inputDir, request };
}

/** The same request on another channel, with no coordination server. */
function onChannel<TChannel extends "sftp" | "filedrop">(
  request: JobWebrtcInvitationRequest,
  channel: TChannel,
): Omit<JobWebrtcInvitationRequest, "channel" | "signalingServer"> & {
  channel: TChannel;
} {
  const { signalingServer: _server, ...rest } = request;
  return { ...rest, channel };
}

const RETAINED_OPTIONS = {
  retainFiles: true,
  timestampInFilename: true,
  locklessRendezvous: true,
} as const;

/**
 * Check that what the console minted is what an operator's `alcove invite`
 * writes by hand over a copy of the console's alcove.yaml, with
 * `operatorFlags` stating what the console passed on argv.
 */
async function expectCommandLineParity({
  minted,
  consoleFolder,
  inputDir,
  operatorFlags = [],
}: {
  minted: { token: string };
  consoleFolder: string;
  inputDir: string;
  operatorFlags?: Array<string>;
}): Promise<void> {
  const operatorFolder = scratchDir("operator-invite");
  fs.copyFileSync(
    path.join(consoleFolder, JOB_FILE_NAMES.config),
    path.join(operatorFolder, JOB_FILE_NAMES.config),
  );
  fs.copyFileSync(
    path.join(inputDir, TEST_INVITE_INPUT_NAME),
    path.join(operatorFolder, TEST_INVITE_INPUT_NAME),
  );
  const run = await startCli({
    args: [
      "invite",
      "--expires-in",
      `${LIFETIME_SECONDS}s`,
      ...operatorFlags,
      TEST_INVITE_INPUT_NAME,
    ],
    cwd: operatorFolder,
    timeoutMs: CLI_INVOCATION_TIMEOUT_MS,
  });
  expectCliSucceeded(run, "invite");

  expect(
    fs.readFileSync(path.join(operatorFolder, JOB_FILE_NAMES.config)),
  ).toEqual(fs.readFileSync(path.join(consoleFolder, JOB_FILE_NAMES.config)));

  const consoleKey = keyFileOf(consoleFolder);
  const operatorKey = keyFileOf(operatorFolder);
  await expectVerifierOfOwnSecret(consoleKey);
  await expectVerifierOfOwnSecret(operatorKey);
  expect(withoutMintDraws(consoleKey)).toEqual(withoutMintDraws(operatorKey));
  expect(
    fs.statSync(path.join(consoleFolder, JOB_FILE_NAMES.key)).mode & 0o777,
  ).toBe(
    fs.statSync(path.join(operatorFolder, JOB_FILE_NAMES.key)).mode & 0o777,
  );

  const consoleToken = await decodeInvitation(minted.token);
  const operatorToken = await decodeInvitation(invitationFrom(run));
  expect(consoleToken.sharedSecret).toBe(consoleKey.sharedSecret);
  expect(
    withoutMintDraws(consoleToken as unknown as Record<string, unknown>),
  ).toEqual(
    withoutMintDraws(operatorToken as unknown as Record<string, unknown>),
  );
  expect(consoleKey.expires).toBe(consoleToken.expires);
  expect(
    Math.abs(
      Date.parse(String(consoleToken.expires)) -
        Date.parse(String(operatorToken.expires)),
    ),
  ).toBeLessThan(EXPIRY_SKEW_MS);
  expect(Date.parse(String(consoleToken.expires)) - Date.now()).toBeGreaterThan(
    (LIFETIME_SECONDS - 60) * 1000,
  );
}

describe("a console WebRTC invitation", () => {
  test("is what alcove invite writes on the command line for the same settings", async () => {
    const { manager, consoleFolder, inputDir, request } =
      await consoleMinting();
    const minted = await manager.mintInvitation(
      request({
        lifetimeSeconds: LIFETIME_SECONDS,
        retentionDisposition: "Deleted after 30 days.",
        tokenMaxAgeDays: 30,
        options: { peerTimeoutMs: 120_000 },
      }),
    );
    await expectCommandLineParity({ minted, consoleFolder, inputDir });
  });

  test("signing a receipt states the fingerprint of the receipts card's identity", async () => {
    const { manager, consoleFolder, inputDir, request } =
      await consoleMinting();
    const identity = await manager.resolveSigningFingerprint({
      identityLabel: INVITER_IDENTITY,
      exportCertificate: false,
    });
    if (identity.kind !== "ok")
      throw new Error(`the console made no identity: ${identity.kind}`);
    const minted = await manager.mintInvitation(
      request({
        lifetimeSeconds: LIFETIME_SECONDS,
        signing: { mode: "certificate" },
      }),
    );
    expect(
      (await decodeInvitation(minted.token)).inviterSigningFingerprint,
    ).toBe(identity.fingerprint);
    await expectCommandLineParity({ minted, consoleFolder, inputDir });
  });

  test("is refused by the CLI once it has expired", async () => {
    const { manager, request } = await consoleMinting();
    const minted = await manager.mintInvitation(
      request({ lifetimeSeconds: 1 }),
    );
    const token = await decodeInvitation(minted.token);
    const expires = Date.parse(String(token.expires));
    await waitFor(() => Date.now() > expires + 100, {
      timeoutMs: 10_000,
      message: "the invitation did not expire",
    });

    const id = await manager.createJob(
      validWebrtcIntent({ side: "inviter", sharedSecret: token.sharedSecret }),
    );
    await waitFor(() => manager.getJob(id)?.terminal != null, {
      timeoutMs: CLI_INVOCATION_TIMEOUT_MS,
      message: "the run reached no terminal event",
    });
    const record = manager.getJob(id)!;
    expect(record.terminal?.outcome).toBe("failed");
    expect(JSON.stringify(record.events)).toMatch(/expired at/);
  });
});

describe("a console SFTP invitation", () => {
  test("over the console's connection is what alcove invite writes on the command line", async () => {
    const { manager, consoleFolder, inputDir, request } =
      await consoleMinting();
    const secretPath = path.join(scratchDir("sftp-secret"), "password");
    fs.writeFileSync(secretPath, "s3cret\n");
    manager.authorSftpServer({
      host: "sftp.example.org",
      port: 2222,
      username: "linkage",
      path: "/exchange",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "ref", ref: `@${secretPath}`, credType: "password" },
    });
    const minted = await manager.mintInvitation(
      onChannel(
        request({
          lifetimeSeconds: LIFETIME_SECONDS,
          retentionDisposition: "Deleted after 30 days.",
          options: RETAINED_OPTIONS,
        }),
        "sftp",
      ),
    );
    await expectCommandLineParity({ minted, consoleFolder, inputDir });
    expect((await decodeInvitation(minted.token)).connectionEndpoint).toEqual({
      channel: "sftp",
      host: "sftp.example.org",
      port: 2222,
      path: "/exchange",
    });
  });

  test("for a command-line run names the server and directory it was given", async () => {
    const { manager, consoleFolder, inputDir, request } =
      await consoleMinting();
    const minted = await manager.mintInvitation({
      ...onChannel(request({ lifetimeSeconds: LIFETIME_SECONDS }), "sftp"),
      commandLineServer: { host: "sftp.example.org", path: "/drop" },
    });
    await expectCommandLineParity({ minted, consoleFolder, inputDir });
    expect((await decodeInvitation(minted.token)).connectionEndpoint).toEqual({
      channel: "sftp",
      host: "sftp.example.org",
      path: "/drop",
    });
  });
});

describe("a console shared-folder invitation", () => {
  test("names the console's shared folders as alcove invite does given their names", async () => {
    const { manager, consoleFolder, inputDir, request } = await consoleMinting({
      jobRendezvousDir: scratchDir("mnt-inbound"),
      jobRendezvousOutboundDir: scratchDir("mnt-outbound"),
      jobRendezvousFolderNames: {
        folderName: "agency-in",
        outboundFolderName: "agency-out",
      },
    });
    const minted = await manager.mintInvitation(
      onChannel(
        request({
          lifetimeSeconds: LIFETIME_SECONDS,
          options: RETAINED_OPTIONS,
        }),
        "filedrop",
      ),
    );
    await expectCommandLineParity({
      minted,
      consoleFolder,
      inputDir,
      operatorFlags: [
        "--folder-name=agency-in",
        "--outbound-folder-name=agency-out",
      ],
    });
    expect(
      (await decodeInvitation(minted.token)).connectionEndpoint,
    ).toMatchObject({
      channel: "filedrop",
      inboundPath: "agency-in",
      outboundPath: "agency-out",
    });
  });
});
