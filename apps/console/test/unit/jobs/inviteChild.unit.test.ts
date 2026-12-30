import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  parseDocument,
  parse as parseYaml,
  stringify as stringifyYaml,
} from "yaml";

import {
  MAX_ENCODED_INVITATION_LENGTH,
  MAX_INVITATION_LIFETIME_SECONDS,
} from "@alcove/exchange-file/invitation";

import {
  InvitationRefusedError,
  JobRendezvousRetainRequiredError,
  JobRendezvousUnavailableError,
  JobSftpCredentialConsoleOwnedError,
  KeptConfigurationRefusedError,
  OpenedConfigurationNotRunnableError,
  SftpUnavailableError,
} from "@jobs/jobErrors";
import {
  JOB_FILE_NAMES,
  jobInvitationRequestSchema,
} from "@alcove/console-job-api/intentSchemas";
import { invitationTokenOf, inviteArgv } from "@jobs/inviteChild";
import { AuthoredResources } from "@jobs/authoredResources";
import { CAPTURED_STDERR_CAP } from "@jobs/capturedCliChild";
import { HANDOFF_CREDENTIAL_PATH_PLACEHOLDER } from "@jobs/handoff";
import { JobManager } from "@jobs/jobManager";
import { WorkingFolderFilesRefusedError } from "@jobs/workingFolderExchangeFiles";

import { formatLogPrefix } from "@alcove/untrusted-text/logger";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
  TEST_INVITE_INPUT_NAME,
  TEST_SIGNALING_ADDRESS,
  VALID_SHARED_SECRET,
  filedropInvitationRequest,
  inviteInputDir,
  inviteStubEnv,
  sftpInvitationRequest,
  validLinkageTerms,
  validSftpIntent,
  validWebrtcInvitationRequest,
} from "../../utils/jobFixtures";

import type {
  JobFiledropExchangeIntent,
  JobWebrtcInvitationRequest,
} from "@alcove/console-job-api/intentSchemas";

// The console mints a WebRTC invitation through an offline `alcove invite`
// child over the alcove.yaml it writes from the card's settings: every
// setting reaches the child through that file, and its argv is a fixed
// template of server paths and the lifetime.

const KEPT_SFTP = keptConfiguration({
  channel: "sftp",
  server: { host: "kept.sftp.test" },
});
const KEPT_FILEDROP = keptConfiguration({
  channel: "filedrop",
  path: "/shared",
});

/** The text of an `alcove.yaml` whose connection is `connection`. */
function keptConfiguration(connection: object): string {
  return stringifyYaml({
    connection,
    linkage_terms: snakeizeKeys(validLinkageTerms()),
  });
}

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
        "--log-level=warn",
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

  test("names a file-drop invitation's folders before the input", () => {
    expect(
      inviteArgv({
        ...paths,
        lifetimeSeconds: 60,
        folderNames: { folderName: "in", outboundFolderName: "out" },
      }),
    ).toEqual([
      "/app/cli.js",
      "invite",
      "--log-level=warn",
      "--config-file=/data/alcove.yaml",
      "--key-file=/data/.alcove.key",
      "--expires-in=60s",
      "--folder-name=in",
      "--outbound-folder-name=out",
      "/inputs/clients.csv",
    ]);
  });

  test.each(["", "..", "a/b", "a\\b", "a\nb", "-".repeat(256)])(
    "refuses the folder name %j",
    (folderName) => {
      expect(() =>
        inviteArgv({
          ...paths,
          lifetimeSeconds: 60,
          folderNames: { folderName },
        }),
      ).toThrow();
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
      "a token past the library's bound",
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
    await manager.mintInvitation(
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
    await manager.mintInvitation(
      validWebrtcInvitationRequest({ lifetimeSeconds: 7200, ...overrides }),
    );
    const config = parseYaml(
      fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
    ) as Record<string, unknown>;
    expect(config).toHaveProperty(key, value);
    const argv = JSON.parse(fs.readFileSync(argvFile, "utf8")) as Array<string>;
    expect(argv.slice(2)).toEqual([
      "invite",
      "--log-level=warn",
      `--config-file=${path.join(dataRoot, JOB_FILE_NAMES.config)}`,
      `--key-file=${path.join(dataRoot, JOB_FILE_NAMES.key)}`,
      "--expires-in=7200s",
      path.join(fs.realpathSync(inputDir), TEST_INVITE_INPUT_NAME),
    ]);
  });
});

describe("an alcove invite that exits non-zero", () => {
  test("is refused with what it wrote, redacted, and nothing is left in the working folder", async () => {
    const { manager, dataRoot } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_EXIT_CODE: "64",
      STUB_STDERR:
        "-----BEGIN PRIVATE KEY-----\nMIIBVQIBADANBgkqhkiG9w0BAQEFAASCAT8wggE7\n-----END PRIVATE KEY-----\n" +
        "error: --expires-in must be a duration\n",
    });
    const refused = await manager
      .mintInvitation(validWebrtcInvitationRequest())
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(InvitationRefusedError);
    const { cliMessage } = refused as InvitationRefusedError;
    expect(cliMessage).toContain("--expires-in must be a duration");
    expect(cliMessage).not.toContain(
      "MIIBVQIBADANBgkqhkiG9w0BAQEFAASCAT8wggE7",
    );
    expect(fs.readdirSync(dataRoot)).toEqual([]);
  });

  test("keeps the message from its beginning, without the log prefixes, and marks a cut", async () => {
    const prefix = formatLogPrefix(
      new Date(0).toISOString(),
      "error",
      "invite",
    );
    const { manager } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_EXIT_CODE: "64",
      STUB_STDERR: `${prefix} the reason\ncaused by: a date\n${prefix} ${"x".repeat(CAPTURED_STDERR_CAP)}`,
    });
    const refused = (await manager
      .mintInvitation(validWebrtcInvitationRequest())
      .catch((error: unknown) => error)) as InvitationRefusedError;
    expect(refused.cliMessage).toMatch(
      /^the CLI wrote on stderr: the reason\ncaused by: a date\nx+\.\.\.\[truncated\]$/,
    );
  });

  test("leaves nothing in the working folder after an sftp mint", async () => {
    const { manager, dataRoot } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_EXIT_CODE: "64",
    });
    authorSftp(manager);
    await expect(
      manager.mintInvitation(sftpInvitationRequest()),
    ).rejects.toBeInstanceOf(InvitationRefusedError);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
  });
});

const RETAINED = {
  options: {
    retainFiles: true,
    timestampInFilename: true,
    locklessRendezvous: true,
  },
} as const;

function configIn(dataRoot: string): Record<string, unknown> {
  return parseYaml(
    fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
  ) as Record<string, unknown>;
}

function argvOf(argvFile: string): Array<string> {
  return JSON.parse(fs.readFileSync(argvFile, "utf8")) as Array<string>;
}

/** Author an SFTP connection whose credential file is outside the data
 * root. */
function authorSftp(manager: JobManager): void {
  const secretPath = path.join(scratchDir("invite-secret"), "password");
  fs.writeFileSync(secretPath, "s3cret\n");
  manager.authorSftpServer({
    host: "authored.sftp.test",
    port: 2222,
    username: "linkage",
    path: "/exchange",
    hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
    credential: { kind: "ref", ref: `@${secretPath}`, credType: "password" },
  });
}

describe("an sftp invitation", () => {
  test("names the console's SFTP connection in alcove.yaml", async () => {
    const { manager, dataRoot } = await mintingManager(await inviteStubEnv());
    authorSftp(manager);
    await manager.mintInvitation(sftpInvitationRequest());
    expect(configIn(dataRoot)).toHaveProperty(
      "connection.server.host",
      "authored.sftp.test",
    );
  });

  test("is refused with no connection, and nothing is written", async () => {
    const { manager, dataRoot } = await mintingManager(await inviteStubEnv());
    await expect(
      manager.mintInvitation(sftpInvitationRequest()),
    ).rejects.toBeInstanceOf(SftpUnavailableError);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
  });

  test("over a kept alcove.yaml needs no connection, and runs alcove invite over that file as it is", async () => {
    const argvFile = path.join(scratchDir("invite-argv"), "argv.json");
    const { manager, dataRoot } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_ARGV_FILE: argvFile,
    });
    const kept = KEPT_SFTP;
    fs.writeFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), kept);
    const minted = await manager.mintInvitation(sftpInvitationRequest());
    expect(minted.filesKept).toEqual([JOB_FILE_NAMES.config]);
    expect(argvOf(argvFile)).toContain("invite");
    expect(
      fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
    ).toBe(kept);
  });

  test("over a kept alcove.yaml mints a request stating no terms", async () => {
    const { manager, dataRoot } = await mintingManager(await inviteStubEnv());
    fs.writeFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), KEPT_SFTP);
    const { linkageTerms: _terms, ...request } = sftpInvitationRequest();
    const minted = await manager.mintInvitation(
      jobInvitationRequestSchema.parse(request),
    );
    expect(minted.filesKept).toEqual([JOB_FILE_NAMES.config]);
  });

  test("with no alcove.yaml refuses a request stating no terms, and nothing is written", async () => {
    const { manager, dataRoot } = await mintingManager(await inviteStubEnv());
    authorSftp(manager);
    const { linkageTerms: _terms, ...request } = sftpInvitationRequest();
    await expect(manager.mintInvitation(request)).rejects.toBeInstanceOf(
      OpenedConfigurationNotRunnableError,
    );
    expect(fs.readdirSync(dataRoot)).toEqual([]);
  });

  test("is refused over a credential file holding a signing identity, and nothing is written", async () => {
    const dataRoot = scratchDir("invite-folder");
    const secrets = scratchDir("invite-secrets");
    const manager = new JobManager({
      dataRoot,
      binaryPath: STUB_CLI_PATH,
      jobInputDir: inviteInputDir(scratchDir),
      jobSecretsDir: secrets,
      childEnv: await inviteStubEnv(),
    });
    managers.push(manager);
    const credential = path.join(secrets, "my-identity.json");
    fs.writeFileSync(credential, "pw");
    manager.authorSftpServer({
      host: "sftp.test",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "ref", ref: `@${credential}`, credType: "password" },
    });
    fs.writeFileSync(
      credential,
      JSON.stringify({ version: "v", privateKey: { d: "d" }, certificate: {} }),
    );
    await expect(
      manager.mintInvitation(sftpInvitationRequest()),
    ).rejects.toBeInstanceOf(JobSftpCredentialConsoleOwnedError);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
  });
});

describe("a kept alcove.yaml the console cannot read", () => {
  test.each([
    [
      "names no exchange",
      "connection:\n  channel: sftp\n  server:\n    host: kept.sftp.test\n",
      /alcove\.yaml is not a valid exchange spec/,
    ],
    [
      "is not YAML",
      "connection: [unclosed\n",
      /alcove\.yaml could not be parsed as YAML/,
    ],
  ])(
    "that %s is refused with the reason, and alcove invite does not run",
    async (_case, kept, why) => {
      const argvFile = path.join(scratchDir("invite-argv"), "argv.json");
      const { manager, dataRoot } = await mintingManager({
        ...(await inviteStubEnv()),
        STUB_ARGV_FILE: argvFile,
      });
      const configPath = path.join(dataRoot, JOB_FILE_NAMES.config);
      fs.writeFileSync(configPath, kept);
      const error: unknown = await manager
        .mintInvitation(sftpInvitationRequest())
        .catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(KeptConfigurationRefusedError);
      expect((error as KeptConfigurationRefusedError).detail).toMatch(why);
      expect(fs.existsSync(argvFile)).toBe(false);
      expect(fs.readdirSync(dataRoot)).toEqual([JOB_FILE_NAMES.config]);
      expect(fs.readFileSync(configPath, "utf8")).toBe(kept);
    },
  );
});

describe("a file-drop invitation", () => {
  async function filedropManager(
    folderNames: { folderName?: string; outboundFolderName?: string },
    split: boolean,
  ): Promise<{ manager: JobManager; dataRoot: string; argvFile: string }> {
    const argvFile = path.join(scratchDir("invite-argv"), "argv.json");
    const dataRoot = scratchDir("invite-folder");
    const manager = new JobManager({
      dataRoot,
      binaryPath: STUB_CLI_PATH,
      jobInputDir: inviteInputDir(scratchDir),
      jobRendezvousDir: scratchDir("rendezvous-in"),
      ...(split
        ? { jobRendezvousOutboundDir: scratchDir("rendezvous-out") }
        : {}),
      jobRendezvousFolderNames: folderNames,
      childEnv: { ...(await inviteStubEnv()), STUB_ARGV_FILE: argvFile },
    });
    managers.push(manager);
    return { manager, dataRoot, argvFile };
  }

  function folderFlags(argvFile: string): Array<string> {
    return argvOf(argvFile).filter((arg) => arg.includes("folder-name"));
  }

  test("names the console's shared folders to alcove invite", async () => {
    const { manager, dataRoot, argvFile } = await filedropManager(
      { folderName: "in", outboundFolderName: "out" },
      true,
    );
    await manager.mintInvitation(filedropInvitationRequest(RETAINED));
    expect(folderFlags(argvFile)).toEqual([
      "--folder-name=in",
      "--outbound-folder-name=out",
    ]);
    expect(configIn(dataRoot)).toHaveProperty("connection.channel", "filedrop");
  });

  test("on a console with an outbound folder is refused without retained files", async () => {
    const { manager, dataRoot } = await filedropManager({}, true);
    await expect(
      manager.mintInvitation(filedropInvitationRequest()),
    ).rejects.toBeInstanceOf(JobRendezvousRetainRequiredError);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
  });

  test("names no outbound folder on a console with one shared folder", async () => {
    const { manager, argvFile } = await filedropManager(
      { folderName: "drop", outboundFolderName: "out" },
      false,
    );
    await manager.mintInvitation(filedropInvitationRequest());
    expect(folderFlags(argvFile)).toEqual(["--folder-name=drop"]);
  });

  test("leaves a name that is a path to the CLI's own rule", async () => {
    const { manager, argvFile } = await filedropManager(
      { folderName: "/srv/drop" },
      false,
    );
    await manager.mintInvitation(filedropInvitationRequest());
    expect(folderFlags(argvFile)).toEqual([]);
  });

  test("an opened alcove.yaml with no .alcove.key beside it reaches alcove invite unchanged, and its run's hand-off is that file's", async () => {
    // A configuration naming separate inbound and outbound folders, opened on
    // a console with one shared folder.
    const split = await filedropManager({}, true);
    await split.manager.mintInvitation(filedropInvitationRequest(RETAINED));
    const opened = fs.readFileSync(
      path.join(split.dataRoot, JOB_FILE_NAMES.config),
      "utf8",
    );
    const { manager, dataRoot, argvFile } = await filedropManager({}, false);
    fs.writeFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), opened);

    await manager.mintInvitation(filedropInvitationRequest());
    expect(argvOf(argvFile)).toContain("invite");
    expect(argvOf(argvFile)).toContain(
      `--config-file=${path.join(dataRoot, JOB_FILE_NAMES.config)}`,
    );
    expect(
      fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
    ).toBe(opened);
    expect(fs.existsSync(path.join(dataRoot, JOB_FILE_NAMES.key))).toBe(true);

    const intent: JobFiledropExchangeIntent = {
      channel: "filedrop",
      side: "inviter",
      linkageTerms: validLinkageTerms(),
      sharedSecret: VALID_SHARED_SECRET,
      inputFile: { name: TEST_INVITE_INPUT_NAME },
    };
    const id = await manager.createJob(intent);
    expect(manager.getJobHandoff(id)?.bindPaths).toEqual([
      { path: "/rendezvous", readOnly: false },
      { path: "/rendezvous-out", readOnly: false },
    ]);
  });

  test("an opened alcove.yaml naming a key_store is minted over with no key file written, and its run starts over it", async () => {
    const split = await filedropManager({}, true);
    await split.manager.mintInvitation(filedropInvitationRequest(RETAINED));
    const opened = parseDocument(
      fs.readFileSync(path.join(split.dataRoot, JOB_FILE_NAMES.config), "utf8"),
    );
    opened.set("key_store", {
      backend: "vault",
      address: "https://vault.example.org:8200",
      path: "alcove/county",
      auth: { method: "kubernetes", role: "alcove-county" },
    });
    const { manager, dataRoot, argvFile } = await filedropManager({}, false);
    fs.writeFileSync(
      path.join(dataRoot, JOB_FILE_NAMES.config),
      opened.toString(),
    );

    await manager.mintInvitation(filedropInvitationRequest());
    expect(argvOf(argvFile)).toContain("invite");
    expect(fs.readdirSync(dataRoot)).toEqual([JOB_FILE_NAMES.config]);

    const id = await manager.createJob({
      channel: "filedrop",
      side: "inviter",
      linkageTerms: validLinkageTerms(),
      sharedSecret: VALID_SHARED_SECRET,
      inputFile: { name: TEST_INVITE_INPUT_NAME },
    });
    await vi.waitFor(
      () => expect(manager.getJob(id)?.terminal).not.toBeNull(),
      { timeout: 20_000 },
    );
    expect(argvOf(argvFile)).not.toContain("invite");
    expect(argvOf(argvFile).join(" ")).toContain(
      path.join(dataRoot, JOB_FILE_NAMES.config),
    );
    expect(fs.existsSync(path.join(dataRoot, JOB_FILE_NAMES.key))).toBe(false);
  });

  test.each<[string, Record<string, unknown> | undefined, boolean]>([
    ["turns it on", { lockless_rendezvous: true }, true],
    ["turns it on, camel-cased", { locklessRendezvous: true }, true],
    ["leaves it off", { lockless_rendezvous: false }, false],
    ["has no options block", undefined, false],
  ])(
    "a mint over a kept alcove.yaml reports whether that file's lockless rendezvous is on: %s",
    async (_case, options, expected) => {
      const fresh = await filedropManager({}, false);
      const written = await fresh.manager.mintInvitation(
        filedropInvitationRequest(),
      );
      expect(written).not.toHaveProperty("locklessRendezvous");
      const kept = parseDocument(
        fs.readFileSync(
          path.join(fresh.dataRoot, JOB_FILE_NAMES.config),
          "utf8",
        ),
      );
      kept.deleteIn(["connection", "options"]);
      if (options !== undefined) kept.setIn(["connection", "options"], options);
      const { manager, dataRoot } = await filedropManager({}, false);
      fs.writeFileSync(
        path.join(dataRoot, JOB_FILE_NAMES.config),
        kept.toString(),
      );
      const over = await manager.mintInvitation(filedropInvitationRequest());
      expect(over.filesKept).toEqual([JOB_FILE_NAMES.config]);
      expect(over.locklessRendezvous).toBe(expected);
    },
  );

  test("is refused with no shared folder, and nothing is written", async () => {
    const { manager, dataRoot } = await mintingManager(await inviteStubEnv());
    await expect(
      manager.mintInvitation(filedropInvitationRequest()),
    ).rejects.toBeInstanceOf(JobRendezvousUnavailableError);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
  });

  test("Run withheld (no mint) for an unmounted shared-folder file: over a kept alcove.yaml with no shared folder mounted, alcove invite does not run", async () => {
    const argvFile = path.join(scratchDir("invite-argv"), "argv.json");
    const { manager, dataRoot } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_ARGV_FILE: argvFile,
    });
    const kept = KEPT_FILEDROP;
    fs.writeFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), kept);
    await expect(
      manager.mintInvitation(filedropInvitationRequest()),
    ).rejects.toBeInstanceOf(JobRendezvousUnavailableError);
    expect(fs.existsSync(argvFile)).toBe(false);
    expect(fs.readdirSync(dataRoot)).toEqual([JOB_FILE_NAMES.config]);
    expect(
      fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
    ).toBe(kept);
  });

  test("the shared-folder check reads the kept alcove.yaml's channel, not the request's: a shared-folder file is refused on a request for sftp", async () => {
    const argvFile = path.join(scratchDir("invite-argv"), "argv.json");
    const { manager, dataRoot } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_ARGV_FILE: argvFile,
    });
    fs.writeFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), KEPT_FILEDROP);
    await expect(
      manager.mintInvitation(sftpInvitationRequest()),
    ).rejects.toBeInstanceOf(JobRendezvousUnavailableError);
    expect(fs.existsSync(argvFile)).toBe(false);
    expect(fs.readdirSync(dataRoot)).toEqual([JOB_FILE_NAMES.config]);
  });

  test("the shared-folder check reads the kept alcove.yaml's channel, not the request's: an sftp file mints on a request for a shared folder", async () => {
    const argvFile = path.join(scratchDir("invite-argv"), "argv.json");
    const { manager, dataRoot } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_ARGV_FILE: argvFile,
    });
    fs.writeFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), KEPT_SFTP);
    const minted = await manager.mintInvitation(filedropInvitationRequest());
    expect(minted.filesKept).toEqual([JOB_FILE_NAMES.config]);
    expect(folderFlags(argvFile)).toEqual([]);
  });

  test("a kept shared-folder alcove.yaml on a console with an outbound folder mints and runs on the file's retain mode, whatever the steps chose", async () => {
    const composed = await filedropManager({}, true);
    await composed.manager.mintInvitation(filedropInvitationRequest(RETAINED));
    const keptText = fs.readFileSync(
      path.join(composed.dataRoot, JOB_FILE_NAMES.config),
      "utf8",
    );
    const { manager, dataRoot, argvFile } = await filedropManager(
      { folderName: "in", outboundFolderName: "out" },
      true,
    );
    fs.writeFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), keptText);

    const minted = await manager.mintInvitation(filedropInvitationRequest());
    expect(minted.filesKept).toEqual([JOB_FILE_NAMES.config]);
    expect(folderFlags(argvFile)).toEqual([
      "--folder-name=in",
      "--outbound-folder-name=out",
    ]);

    const { id, ...stated } = await manager.createJobWithFilesKept({
      channel: "filedrop",
      side: "inviter",
      linkageTerms: validLinkageTerms(),
      sharedSecret: VALID_SHARED_SECRET,
      inputFile: { name: TEST_INVITE_INPUT_NAME },
    });
    // The mint named the kept file, so the run's create names none.
    expect(stated).toEqual({ filesKept: [], keptConfiguration: true });
    await vi.waitFor(
      () => expect(manager.getJob(id)?.terminal).not.toBeNull(),
      { timeout: 20_000 },
    );
    expect(argvOf(argvFile).join(" ")).toContain(
      path.join(dataRoot, JOB_FILE_NAMES.config),
    );
  });
});

describe("an sftp inviter's run", () => {
  async function exited(manager: JobManager, id: string): Promise<void> {
    await vi.waitFor(
      () => expect(manager.getJob(id)?.terminal).not.toBeNull(),
      { timeout: 20_000 },
    );
  }

  async function discard(manager: JobManager, id: string): Promise<void> {
    await manager.deleteJob(id);
    await vi.waitFor(() => expect(manager.occupiedSlotId()).toBeNull(), {
      timeout: 20_000,
    });
  }

  function runIntent(sharedSecret = VALID_SHARED_SECRET) {
    return validSftpIntent({
      side: "inviter",
      sharedSecret,
      inputFile: { name: TEST_INVITE_INPUT_NAME },
      inputCsv: undefined,
    });
  }

  test("runs, and each retry runs, over the pair its invitation minted", async () => {
    const argvFile = path.join(scratchDir("run-argv"), "argv.json");
    const { manager, dataRoot } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_ARGV_FILE: argvFile,
      STUB_FD3_EVENTS: JSON.stringify([]),
    });
    authorSftp(manager);
    await manager.mintInvitation(sftpInvitationRequest());
    const minted = fs.readFileSync(
      path.join(dataRoot, JOB_FILE_NAMES.config),
      "utf8",
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      const id = await manager.createJob(runIntent());
      await exited(manager, id);
      const argv = argvOf(argvFile);
      expect(argv[argv.indexOf("--config-file") + 1]).toBe(
        path.join(dataRoot, JOB_FILE_NAMES.config),
      );
      expect(argv[argv.indexOf("--key-file") + 1]).toBe(
        path.join(dataRoot, JOB_FILE_NAMES.key),
      );
      expect(manager.getJobHandoff(id)?.template.kind).toBe("workingFolder");
      await discard(manager, id);
      expect(
        fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
      ).toBe(minted);
    }
  });

  const PINNED = `${"E".repeat(42)}A`;
  const PRESENTED = `${"B".repeat(42)}E`;

  /** A run over a minted pair that refused a certificate other than the pin
   * the pair holds. */
  async function certificateRefusedRun() {
    const childEnv: Record<string, string> = {
      ...(await inviteStubEnv()),
      STUB_PARTNER_PIN: PINNED,
      STUB_FD3_EVENTS: JSON.stringify([
        {
          v: 1,
          type: "error",
          category: "security",
          message: "your partner's signing certificate is not the one pinned.",
          recoveryHint: true,
          exitCode: 76,
          partnerCertificate: { pinned: PINNED, presented: PRESENTED },
        },
      ]),
      STUB_EXIT_CODE: "0",
    };
    const { manager, dataRoot } = await mintingManager(childEnv);
    authorSftp(manager);
    await manager.mintInvitation(sftpInvitationRequest());
    childEnv.STUB_EXIT_CODE = "76";
    const id = await manager.createJob(runIntent());
    await exited(manager, id);
    delete childEnv.STUB_PARTNER_PIN;
    const argvFile = path.join(scratchDir("run-argv"), "argv.json");
    childEnv.STUB_ARGV_FILE = argvFile;
    return {
      argvFile,
      manager,
      id,
      configPath: path.join(dataRoot, JOB_FILE_NAMES.config),
    };
  }

  test("is retried over its minted pair once a refused partner certificate is trusted, on the new pin", async () => {
    const { manager, id, configPath } = await certificateRefusedRun();
    expect(await manager.trustPresentedPartnerCertificate(id)).toEqual({
      kind: "trusted",
    });
    await discard(manager, id);
    const retry = await manager.createJob(runIntent());
    await exited(manager, retry);
    const config = fs.readFileSync(configPath, "utf8");
    expect(config).toContain(`partner_fingerprint: ${PRESENTED}`);
    expect(config).not.toContain(PINNED);
  });

  test("runs its minted pair as the opened configuration once a trust is discarded, on the new pin", async () => {
    const { manager, id, configPath, argvFile } = await certificateRefusedRun();
    expect(await manager.trustPresentedPartnerCertificate(id)).toEqual({
      kind: "trusted",
    });
    await discard(manager, id);
    expect(manager.openMountedConfiguration().present).toBe(true);
    const { sharedSecret: _omitted, ...intent } = runIntent();
    const opened = await manager.createJob({
      ...intent,
      mountedConfigurationOpened: true,
    });
    await exited(manager, opened);
    const argv = argvOf(argvFile);
    expect(argv[2]).toBe("exchange");
    expect(argv[argv.indexOf("--config-file") + 1]).toBe(configPath);
    const config = fs.readFileSync(configPath, "utf8");
    expect(config).toContain(`partner_fingerprint: ${PRESENTED}`);
    expect(config).not.toContain(PINNED);
  });

  test.each([
    {
      edit: "to pin the presented fingerprint",
      change: (text: string) => text.replace(PINNED, PRESENTED),
    },
    {
      edit: "in another setting",
      change: (text: string) => `${text}# the operator's note\n`,
    },
  ])(
    "a trust after the file was edited by hand $edit says the retry is refused, which it is",
    async ({ change }) => {
      const { manager, id, configPath } = await certificateRefusedRun();
      fs.writeFileSync(configPath, change(fs.readFileSync(configPath, "utf8")));
      for (const _press of ["first", "second"])
        expect(await manager.trustPresentedPartnerCertificate(id)).toEqual({
          kind: "trusted-file-changed",
        });
      expect(fs.readFileSync(configPath, "utf8")).toContain(
        `partner_fingerprint: ${PRESENTED}`,
      );
      await discard(manager, id);
      const refused = await manager
        .createJob(runIntent())
        .catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(WorkingFolderFilesRefusedError);

      expect(manager.openMountedConfiguration().present).toBe(true);
      const { sharedSecret: _omitted, ...intent } = runIntent();
      const opened = await manager.createJob({
        ...intent,
        mountedConfigurationOpened: true,
      });
      await exited(manager, opened);
    },
  );

  test("is refused over its minted pair once the pin on file changed since the run", async () => {
    const { manager, id, configPath } = await certificateRefusedRun();
    fs.writeFileSync(
      configPath,
      fs.readFileSync(configPath, "utf8").replace(PINNED, `${"D".repeat(42)}A`),
    );
    expect(await manager.trustPresentedPartnerCertificate(id)).toEqual({
      kind: "pin-changed",
    });
    await discard(manager, id);
    const refused = await manager
      .createJob(runIntent())
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(WorkingFolderFilesRefusedError);
    expect((refused as WorkingFolderFilesRefusedError).fault).toBe("present");
  });

  test("is refused before any child where no invitation was minted", async () => {
    const argvFile = path.join(scratchDir("run-argv"), "argv.json");
    const { manager } = await mintingManager({ STUB_ARGV_FILE: argvFile });
    authorSftp(manager);
    const refused = await manager
      .createJob(runIntent())
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(WorkingFolderFilesRefusedError);
    expect((refused as WorkingFolderFilesRefusedError).fault).toBe("absent");
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  test("is refused before any child for a secret the minted pair does not hold", async () => {
    const argvFile = path.join(scratchDir("run-argv"), "argv.json");
    const { manager } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_ARGV_FILE: argvFile,
    });
    authorSftp(manager);
    await manager.mintInvitation(sftpInvitationRequest());
    fs.rmSync(argvFile);
    const refused = await manager
      .createJob(runIntent("B".repeat(42) + "A"))
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(WorkingFolderFilesRefusedError);
    expect((refused as WorkingFolderFilesRefusedError).fault).toBe("present");
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  test("runs over its minted pair with no connection authored", async () => {
    const argvFile = path.join(scratchDir("run-argv"), "argv.json");
    const { manager, dataRoot } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_ARGV_FILE: argvFile,
    });
    authorSftp(manager);
    await manager.mintInvitation(sftpInvitationRequest());
    manager.clearAuthoredSftpServer();
    const id = await manager.createJob(runIntent());
    await exited(manager, id);
    const argv = argvOf(argvFile);
    expect(argv[argv.indexOf("--config-file") + 1]).toBe(
      path.join(dataRoot, JOB_FILE_NAMES.config),
    );
    expect(manager.getJob(id)?.terminal?.outcome).toBe("succeeded");
  });

  /** A manager whose authored connection's credential was pasted, and the
   * file it was written to. */
  async function pastedCredentialManager(
    childEnv: Record<string, string> = {},
  ): Promise<{
    manager: JobManager;
    dataRoot: string;
    pastedPath: string;
  }> {
    const dataRoot = scratchDir("invite-folder");
    const credentialScratchDir = scratchDir("pasted-credentials");
    const manager = new JobManager({
      dataRoot,
      binaryPath: STUB_CLI_PATH,
      jobInputDir: inviteInputDir(scratchDir),
      credentialScratchDir,
      childEnv: { ...(await inviteStubEnv()), ...childEnv },
    });
    managers.push(manager);
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    manager.authorSftpServer({
      host: "authored.sftp.test",
      username: "linkage",
      path: "/exchange",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "raw", value: "s3cret", credType: "password" },
    });
    const [pasted] = fs.readdirSync(credentialScratchDir);
    return {
      manager,
      dataRoot,
      pastedPath: path.join(credentialScratchDir, pasted),
    };
  }

  test("keeps the pasted credential its alcove.yaml names when the connection is re-authored or cleared, until a mint after the files are moved out replaces the pair", async () => {
    const { manager, dataRoot, pastedPath } = await pastedCredentialManager();
    await manager.mintInvitation(sftpInvitationRequest());
    expect(configIn(dataRoot)).toHaveProperty(
      "connection.server.password",
      `@${pastedPath}`,
    );

    authorSftp(manager);
    expect(fs.existsSync(pastedPath)).toBe(true);
    const afterReauthor = await manager.createJob(runIntent());
    await exited(manager, afterReauthor);
    expect(manager.getJob(afterReauthor)?.terminal?.outcome).toBe("succeeded");
    expect(manager.getJobHandoff(afterReauthor)?.credentialPasted).toBe(true);
    await discard(manager, afterReauthor);

    manager.clearAuthoredSftpServer();
    expect(fs.existsSync(pastedPath)).toBe(true);
    const afterClear = await manager.createJob(runIntent());
    await exited(manager, afterClear);
    expect(manager.getJob(afterClear)?.terminal?.outcome).toBe("succeeded");
    await discard(manager, afterClear);

    fs.rmSync(path.join(dataRoot, JOB_FILE_NAMES.key));
    fs.rmSync(path.join(dataRoot, JOB_FILE_NAMES.config));
    await manager.mintInvitation(validWebrtcInvitationRequest());
    expect(fs.existsSync(pastedPath)).toBe(false);
  });

  test("keeps a pasted key and its pasted passphrase while its alcove.yaml names both", async () => {
    const { manager, dataRoot, pastedPath } = await pastedCredentialManager();
    const folder = path.dirname(pastedPath);
    manager.authorSftpServer({
      host: "authored.sftp.test",
      username: "linkage",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "raw", value: "s3cret-key", credType: "private_key" },
      privateKeyPassphrase: { kind: "raw", value: "s3cret-phrase" },
    });
    expect(fs.readdirSync(folder)).toHaveLength(2);
    await manager.mintInvitation(sftpInvitationRequest());
    manager.clearAuthoredSftpServer();
    const { server } = (
      configIn(dataRoot) as {
        connection: { server: Record<string, string> };
      }
    ).connection;
    const keyFile = server.private_key.slice(1);
    const phraseFile = server.private_key_passphrase.slice(1);
    expect(fs.readFileSync(keyFile, "utf8")).toBe("s3cret-key");
    expect(fs.readFileSync(phraseFile, "utf8")).toBe("s3cret-phrase");

    const placeSpy = vi
      .spyOn(AuthoredResources.prototype, "pastedCredentialPlace")
      .mockReturnValue("mount");
    try {
      const handoffOfARun = async () => {
        const id = await manager.createJob(runIntent());
        await exited(manager, id);
        const handoff = manager.getJobHandoff(id);
        await discard(manager, id);
        return handoff;
      };
      expect((await handoffOfARun())?.credentialKept).toBe("mount");
      fs.rmSync(phraseFile);
      expect(await handoffOfARun()).not.toHaveProperty("credentialKept");
    } finally {
      placeSpy.mockRestore();
    }
  });

  test("a mint that fails leaves the pasted credential to its connection alone", async () => {
    const { manager, pastedPath } = await pastedCredentialManager({
      STUB_EXIT_CODE: "64",
    });
    await expect(
      manager.mintInvitation(sftpInvitationRequest()),
    ).rejects.toThrow();
    expect(fs.readdirSync(path.dirname(pastedPath))).toEqual([
      path.basename(pastedPath),
    ]);
    manager.clearAuthoredSftpServer();
    expect(fs.existsSync(pastedPath)).toBe(false);
  });

  test("deletes the pasted credential on a re-author when no pair names it", async () => {
    const { manager, pastedPath } = await pastedCredentialManager();
    authorSftp(manager);
    expect(fs.existsSync(pastedPath)).toBe(false);
  });

  test("starts the run though the sweep cannot delete a file", async () => {
    const { manager, pastedPath } = await pastedCredentialManager();
    await manager.mintInvitation(sftpInvitationRequest());
    const stray = path.join(path.dirname(pastedPath), "stray");
    fs.writeFileSync(stray, "left over");
    const rmSync = fs.rmSync;
    let refused = 0;
    const refusal = vi
      .spyOn(fs, "rmSync")
      .mockImplementation((target, options) => {
        if (target !== stray) return rmSync(target, options);
        refused += 1;
        throw Object.assign(new Error("not permitted"), { code: "EPERM" });
      });
    try {
      const id = await manager.createJob(runIntent());
      await exited(manager, id);
      expect(manager.getJob(id)?.terminal?.outcome).toBe("succeeded");
    } finally {
      refusal.mockRestore();
    }
    expect(refused).toBeGreaterThan(0);
    expect(fs.existsSync(stray)).toBe(true);
  });

  test.each([
    ["account", "account"],
    ["mount", "mount"],
    ["container", undefined],
  ] as const)(
    "states in the hand-off where a credential on the %s is kept, while its file is there",
    async (place, stated) => {
      const { manager, pastedPath } = await pastedCredentialManager();
      await manager.mintInvitation(sftpInvitationRequest());
      const placeSpy = vi
        .spyOn(AuthoredResources.prototype, "pastedCredentialPlace")
        .mockReturnValue(place);
      try {
        const handoffOfARun = async () => {
          const id = await manager.createJob(runIntent());
          await exited(manager, id);
          const handoff = manager.getJobHandoff(id);
          await discard(manager, id);
          return handoff;
        };
        const kept = await handoffOfARun();
        expect(kept?.credentialPasted).toBe(true);
        expect(kept?.credentialKept).toBe(stated);

        fs.rmSync(pastedPath);
        const gone = await handoffOfARun();
        expect(gone?.credentialPasted).toBe(true);
        expect(gone).not.toHaveProperty("credentialKept");
      } finally {
        placeSpy.mockRestore();
      }
    },
  );

  /** Set the pair's `connection.server.password` to `reference` during a
   * run, so the pair records the edit as that run's own change. */
  async function editPasswordDuringRun(
    manager: JobManager,
    dataRoot: string,
    reference: string,
  ): Promise<void> {
    const id = await manager.createJob(runIntent());
    const configPath = path.join(dataRoot, JOB_FILE_NAMES.config);
    const document = parseDocument(fs.readFileSync(configPath, "utf8"));
    document.setIn(["connection", "server", "password"], reference);
    fs.writeFileSync(configPath, document.toString());
    await exited(manager, id);
    await discard(manager, id);
  }

  test("is not refused by a retry over a console-owned credential put into its alcove.yaml during a run", async () => {
    const { manager, dataRoot } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_DELAY_MS: "1500",
    });
    authorSftp(manager);
    await manager.mintInvitation(sftpInvitationRequest());
    await editPasswordDuringRun(
      manager,
      dataRoot,
      `@${path.join(dataRoot, JOB_FILE_NAMES.key)}`,
    );
    const id = await manager.createJob(runIntent());
    await exited(manager, id);
    expect(manager.getJob(id)?.terminal?.outcome).toBe("succeeded");
  });

  test("runs over a relative reference reaching a file outside the console's own", async () => {
    const { manager, dataRoot } = await mintingManager({
      ...(await inviteStubEnv()),
      STUB_DELAY_MS: "1500",
    });
    authorSftp(manager);
    await manager.mintInvitation(sftpInvitationRequest());
    const credentialPath = path.join(
      scratchDir("operator-credentials"),
      "sftp-password",
    );
    fs.writeFileSync(credentialPath, "s3cret");
    await editPasswordDuringRun(
      manager,
      dataRoot,
      `@${path.relative(dataRoot, credentialPath)}`,
    );
    const id = await manager.createJob(runIntent());
    await exited(manager, id);
    expect(manager.getJob(id)?.terminal?.outcome).toBe("succeeded");
  });

  test("counts a relative reference to the pasted credential as pasted, judged from the working folder", async () => {
    const { manager, dataRoot, pastedPath } = await pastedCredentialManager({
      STUB_DELAY_MS: "1500",
    });
    await manager.mintInvitation(sftpInvitationRequest());
    await editPasswordDuringRun(
      manager,
      dataRoot,
      `@${path.relative(dataRoot, pastedPath)}`,
    );
    const id = await manager.createJob(runIntent());
    await exited(manager, id);
    expect(manager.getJobHandoff(id)?.credentialPasted).toBe(true);
  });
});

describe("the hand-off of an inviter's run over its minted pair", () => {
  test("for an sftp run is the working folder's own files", async () => {
    const { manager } = await mintingManager(await inviteStubEnv());
    authorSftp(manager);
    await manager.mintInvitation(sftpInvitationRequest());
    const id = await manager.createJob(
      validSftpIntent({
        side: "inviter",
        sharedSecret: VALID_SHARED_SECRET,
        inputFile: { name: TEST_INVITE_INPUT_NAME },
        inputCsv: undefined,
      }),
    );
    const handoff = manager.getJobHandoff(id);
    expect(handoff?.template.kind).toBe("workingFolder");
    expect(handoff?.channel).toBe("sftp");
    expect(handoff?.credentialPasted).toBe(false);
    expect(handoff?.bindPaths).toEqual([
      { path: HANDOFF_CREDENTIAL_PATH_PLACEHOLDER.slice(1), readOnly: true },
    ]);
  });

  test("for a shared-folder run is the working folder's own files", async () => {
    const dataRoot = scratchDir("invite-folder");
    const manager = new JobManager({
      dataRoot,
      binaryPath: STUB_CLI_PATH,
      jobInputDir: inviteInputDir(scratchDir),
      jobRendezvousDir: scratchDir("rendezvous"),
      childEnv: await inviteStubEnv(),
    });
    managers.push(manager);
    await manager.mintInvitation(filedropInvitationRequest());
    const intent: JobFiledropExchangeIntent = {
      channel: "filedrop",
      side: "inviter",
      linkageTerms: validLinkageTerms(),
      sharedSecret: VALID_SHARED_SECRET,
      inputFile: { name: TEST_INVITE_INPUT_NAME },
    };
    const id = await manager.createJob(intent);
    const handoff = manager.getJobHandoff(id);
    expect(handoff?.template.kind).toBe("workingFolder");
    expect(handoff?.channel).toBe("filedrop");
    expect(handoff?.bindPaths).toEqual([
      { path: "/rendezvous", readOnly: false },
    ]);
  });
});
