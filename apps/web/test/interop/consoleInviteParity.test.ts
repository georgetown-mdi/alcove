import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  decodeInvitation,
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

function withoutMintDraws(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const { sharedSecret: _secret, expires: _expires, ...rest } = record;
  return rest;
}

function keyFileOf(folder: string): Record<string, unknown> {
  return parseSensitiveJson(
    fs.readFileSync(path.join(folder, JOB_FILE_NAMES.key), "utf8"),
    "key file",
  ) as Record<string, unknown>;
}

/** A console over the built CLI, and an invitation request on the terms a
 * first `alcove invite` infers from the input. */
async function consoleMinting(): Promise<{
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

describe("a console WebRTC invitation", () => {
  test("is what alcove invite writes on the command line for the same settings", async () => {
    const { manager, consoleFolder, inputDir, request } =
      await consoleMinting();
    const minted = await manager.mintWebrtcInvitation(
      request({
        lifetimeSeconds: LIFETIME_SECONDS,
        retentionDisposition: "Deleted after 30 days.",
        tokenMaxAgeDays: 30,
        options: { peerTimeoutMs: 120_000 },
      }),
    );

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
    expect(
      Date.parse(String(consoleToken.expires)) - Date.now(),
    ).toBeGreaterThan((LIFETIME_SECONDS - 60) * 1000);
  });

  test("is refused by the CLI once it has expired", async () => {
    const { manager, request } = await consoleMinting();
    const minted = await manager.mintWebrtcInvitation(
      request({ lifetimeSeconds: 1 }),
    );
    const expires = Date.parse(
      String((await decodeInvitation(minted.token)).expires),
    );
    await waitFor(() => Date.now() > expires + 100, {
      timeoutMs: 10_000,
      message: "the invitation did not expire",
    });

    const id = await manager.createJob(
      validWebrtcIntent({
        side: "inviter",
        sharedSecret: undefined,
        invitation: minted.invitation,
      }),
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
