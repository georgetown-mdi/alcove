import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";

import {
  MAX_ENCODED_INVITATION_LENGTH,
  MAX_INVITATION_LIFETIME_SECONDS,
} from "@alcove/core";

import { InvitationRefusedError, JobManager } from "@jobs/jobManager";
import { invitationTokenOf, inviteArgv } from "@jobs/inviteChild";
import { JOB_FILE_NAMES } from "@jobContract/intentSchemas";

import {
  STUB_CLI_PATH,
  TEST_INVITE_INPUT_NAME,
  TEST_SIGNALING_ADDRESS,
  inviteInputDir,
  inviteStubEnv,
  trackScratchDirs,
  validWebrtcInvitationRequest,
} from "../../utils/jobFixtures";

import type { JobWebrtcInvitationRequest } from "@jobContract/intentSchemas";

// The console mints a WebRTC invitation through an offline `alcove invite`
// child over the alcove.yaml it writes from the card's settings: every
// setting reaches the child through that file, and its argv is a fixed
// template of server paths and the lifetime.

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdown();
  cleanup();
});

async function mintingManager(
  childEnv: Record<string, string>,
): Promise<{ manager: JobManager; dataRoot: string; inputDir: string }> {
  const dataRoot = scratchDir("invite-folder");
  const inputDir = inviteInputDir(scratchDir);
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    jobInputDir: inputDir,
    childEnv,
  });
  managers.push(manager);
  await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
  return { manager, dataRoot, inputDir };
}

describe("the alcove invite argv", () => {
  const paths = {
    binaryPath: "/app/cli.js",
    configPath: "/data/alcove.yaml",
    keyPath: "/data/.alcove.key",
    inputPath: "/inputs/clients.csv",
  };

  test.each([1, 3600, MAX_INVITATION_LIFETIME_SECONDS])(
    "states a lifetime of %i seconds as one --expires-in token",
    (lifetimeSeconds) => {
      expect(inviteArgv({ ...paths, lifetimeSeconds })).toEqual([
        "/app/cli.js",
        "invite",
        "--config-file=/data/alcove.yaml",
        "--key-file=/data/.alcove.key",
        `--expires-in=${lifetimeSeconds}s`,
        "/inputs/clients.csv",
      ]);
    },
  );

  test.each([0, -1, 1.5, Number.NaN])(
    "refuses a lifetime of %s",
    (lifetimeSeconds) => {
      expect(() => inviteArgv({ ...paths, lifetimeSeconds })).toThrow();
    },
  );
});

describe("the token alcove invite prints", () => {
  test("is read off one line", () => {
    expect(invitationTokenOf("abc_DEF-123\n")).toBe("abc_DEF-123");
    expect(invitationTokenOf("abc_DEF-123")).toBe("abc_DEF-123");
  });

  test.each([
    ["nothing", "\n"],
    ["two lines", "abc\ndef\n"],
    ["a padded token", "abc=\n"],
    ["a space", "abc def\n"],
    [
      "a token past core's bound",
      `${"A".repeat(MAX_ENCODED_INVITATION_LENGTH + 1)}\n`,
    ],
  ])("is no token where stdout holds %s", (_, stdout) => {
    expect(invitationTokenOf(stdout)).toBeUndefined();
  });
});

describe("a card setting reaches alcove invite through alcove.yaml, never argv", () => {
  // Each WebRTC card setting the mint request carries, and where the
  // alcove.yaml the console writes states it.
  const SETTINGS: Array<
    [string, Partial<JobWebrtcInvitationRequest>, string, unknown]
  > = [
    ["the delimiter", { csvDelimiter: ";" }, "csv_delimiter", ";"],
    [
      "the allowed relays",
      { allowedRelays: ["relay.test"] },
      "connection.allowed_relays",
      ["relay.test"],
    ],
    [
      "the partner wait",
      { options: { peerTimeoutMs: 120_000 } },
      "connection.options.peer_timeout_ms",
      120_000,
    ],
    [
      "the reconnect attempts",
      { options: { maxReconnectAttempts: 3 } },
      "connection.options.max_reconnect_attempts",
      3,
    ],
    [
      "the retention note",
      { retentionDisposition: "Deleted after 30 days." },
      "retention_disposition",
      "Deleted after 30 days.",
    ],
    [
      "the key's maximum age",
      { tokenMaxAgeDays: 30 },
      "authentication.token_max_age_days",
      30,
    ],
    [
      "the signed receipt",
      { signing: { mode: "certificate" } },
      "signing.mode",
      "certificate",
    ],
  ];

  test("no receipt composes no signing block", async () => {
    const { manager, dataRoot } = await mintingManager(await inviteStubEnv());
    await manager.mintWebrtcInvitation(
      validWebrtcInvitationRequest({ signing: { mode: "none" } }),
    );
    const config = parseYaml(
      fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
    ) as Record<string, unknown>;
    expect(config).not.toHaveProperty("signing");
  });

  test.each(SETTINGS)("%s", async (_, overrides, key, value) => {
    const argvFile = path.join(scratchDir("invite-argv"), "argv.json");
    const { manager, dataRoot, inputDir } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_ARGV_FILE: argvFile,
    });
    await manager.mintWebrtcInvitation(
      validWebrtcInvitationRequest({ lifetimeSeconds: 7200, ...overrides }),
    );
    const config = parseYaml(
      fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
    ) as Record<string, unknown>;
    expect(config).toHaveProperty(key, value);
    const argv = JSON.parse(fs.readFileSync(argvFile, "utf8")) as Array<string>;
    expect(argv.slice(2)).toEqual([
      "invite",
      `--config-file=${path.join(dataRoot, JOB_FILE_NAMES.config)}`,
      `--key-file=${path.join(dataRoot, JOB_FILE_NAMES.key)}`,
      "--expires-in=7200s",
      path.join(fs.realpathSync(inputDir), TEST_INVITE_INPUT_NAME),
    ]);
  });
});

describe("an alcove invite that exits non-zero", () => {
  test("is refused with what it last wrote, redacted, and nothing is left in the working folder", async () => {
    const { manager, dataRoot } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_EXIT_CODE: "64",
      STUB_STDERR:
        "-----BEGIN PRIVATE KEY-----\nMIIBVQIBADANBgkqhkiG9w0BAQEFAASCAT8wggE7\n-----END PRIVATE KEY-----\n" +
        "error: --expires-in must be a duration\n",
    });
    const refused = await manager
      .mintWebrtcInvitation(validWebrtcInvitationRequest())
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(InvitationRefusedError);
    const { cliMessage } = refused as InvitationRefusedError;
    expect(cliMessage).toContain("--expires-in must be a duration");
    expect(cliMessage).not.toContain(
      "MIIBVQIBADANBgkqhkiG9w0BAQEFAASCAT8wggE7",
    );
    expect(fs.readdirSync(dataRoot)).toEqual([]);
  });

  test("keeps only the end of a long message", async () => {
    const { manager } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_EXIT_CODE: "64",
      STUB_STDERR: `${"info: reading\n".repeat(4000)}error: the reason\n`,
    });
    const refused = (await manager
      .mintWebrtcInvitation(validWebrtcInvitationRequest())
      .catch((error: unknown) => error)) as InvitationRefusedError;
    expect(refused.cliMessage).toContain("error: the reason");
    expect(refused.cliMessage!.length).toBeLessThan(8192);
  });
});
