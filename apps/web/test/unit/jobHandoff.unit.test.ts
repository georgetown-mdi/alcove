import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { parse as parseYaml } from "yaml";

import { parseExchangeSpec, safeParseExchangeSpec } from "@alcove/core";

import {
  HANDOFF_CREDENTIAL_PATH_PLACEHOLDER,
  HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER,
  HANDOFF_INBOUND_DIRECTORY_URL_PLACEHOLDER,
  HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER,
  HANDOFF_PASSPHRASE_PATH_PLACEHOLDER,
  HANDOFF_SHARED_DIRECTORY_PLACEHOLDER,
  HANDOFF_SHARED_DIRECTORY_URL_PLACEHOLDER,
  HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
  buildJobHandoff,
} from "@jobs/handoff";
import {
  dockerCronLine,
  dockerRunCommand,
  dockerTaskSchedulerLine,
  runLines,
} from "@recurring/scheduledRunCommand";
import {
  handoffCaveats,
  parseHandoff,
  powerShellJoinCommand,
  shellJoinCommand,
  unsetSigningSettingsCaveat,
  windowsJoinCommand,
} from "@psi/managed/recurringHandoff";
import { JobManager } from "@jobs/jobManager";
import { unmountableBindPaths } from "@psi/dockerRunCommand";

import { route as CreateRoute } from "../../server/console/routes/index";
import { route as HandoffRoute } from "../../server/console/routes/$jobId/handoff";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
  tempDataRoot,
  testSftpServerEntry,
  testSplitSftpServerEntry,
  trackScratchDirs,
  validInputFileIntent,
  validIntent,
  validLinkageTerms,
  validSftpIntent,
  validWebrtcIntent,
  validZeroSetupIntent,
  validZeroSetupSftpIntent,
} from "../utils/jobFixtures";

import type { JobManager as JobManagerType } from "@jobs/jobManager";

type Handlers = Record<
  string,
  (ctx: { request: Request; params: Record<string, string> }) => unknown
>;

/** A route's handlers, typed so a test calls a method without a guard. */
function handlersOf(route: { handlers: unknown }): Handlers {
  const handlers = route.handlers;
  if (typeof handlers !== "object" || handlers === null)
    throw new Error("route exposes no plain handlers object");
  return handlers as Handlers;
}

// A schema-valid shared secret (43 base64url chars, final char aligned to the
// 32-byte length) distinct from the all-`A` host-key fingerprint, so an
// "absent-from-the-template" assertion is not accidentally satisfied (or defeated)
// by the fingerprint's own base64 run.
const DISTINCT_SECRET = "b".repeat(42) + "A";
// The real container-internal credential @path the sample sftp entry holds; the
// hand-off must replace it with the placeholder, never emit it.
const CONTAINER_CREDENTIAL_PATH = "@/etc/alcove/prod-east-password";

describe("buildJobHandoff composes a portable, secret-free template", () => {
  test("an sftp exchange fills in the connection and pins, and placeholders the credential", () => {
    const handoff = buildJobHandoff(
      validSftpIntent({ sharedSecret: DISTINCT_SECRET }),
      testSftpServerEntry(),
      { credentialPasted: false, filedropSplit: false },
    );
    expect(handoff.mode).toBe("exchange");
    expect(handoff.channel).toBe("sftp");
    expect(handoff.usedKeyFile).toBe(true);
    expect(handoff.credentialPasted).toBe(false);
    expect(handoff.template.kind).toBe("config");
    const yaml =
      handoff.template.kind === "config" ? handoff.template.yaml : "";
    // The portable identity, pin, and linkage terms are the values that ran.
    expect(yaml).toContain("sftp.example.org");
    expect(yaml).toContain("linkage");
    expect(yaml).toContain(TEST_HOST_KEY_FINGERPRINT);
    expect(yaml).toContain("test-org");
    // The credential path is the placeholder, never the container path.
    expect(yaml).toContain(HANDOFF_CREDENTIAL_PATH_PLACEHOLDER);
    expect(yaml).not.toContain(CONTAINER_CREDENTIAL_PATH);
    // No shared secret or key-file material rides the config template.
    expect(yaml).not.toContain(DISTINCT_SECRET);
    expect(yaml.toLowerCase()).not.toContain("secret");
  });

  test("the exchange command ends on the zero-setup command's own positionals", () => {
    const facts = { credentialPasted: false, filedropSplit: false };
    const exchange = buildJobHandoff(
      validSftpIntent({ sharedSecret: DISTINCT_SECRET }),
      testSftpServerEntry(),
      facts,
    );
    const zeroSetup = buildJobHandoff(
      validZeroSetupSftpIntent(),
      testSftpServerEntry(),
      facts,
    );
    expect(exchange.template.argv).toEqual([
      "alcove",
      "exchange",
      "--log-file=exchange.log",
      "input.csv",
      "./",
    ]);
    expect(zeroSetup.template.argv.slice(-3)).toEqual(
      exchange.template.argv.slice(-3),
    );
    expect(exchange.template.argv.join(" ")).not.toContain(DISTINCT_SECRET);
  });

  test("the command reads the input file the run picked by its name", () => {
    const handoff = buildJobHandoff(
      validInputFileIntent({ name: "clients-2026.csv" }),
      undefined,
      { credentialPasted: false, filedropSplit: false },
    );
    expect(handoff.template.argv.slice(-2)).toEqual(["clients-2026.csv", "./"]);
  });

  test("an input name starting with a dash is given as a path, not a flag", () => {
    const handoff = buildJobHandoff(
      validInputFileIntent({ name: "-x.csv" }),
      undefined,
      { credentialPasted: false, filedropSplit: false },
    );
    expect(handoff.template.argv.slice(-2)).toEqual(["./-x.csv", "./"]);
  });

  test("the bind paths are the absolute paths the template names outside the folder", () => {
    const sftp = buildJobHandoff(
      validSftpIntent(),
      {
        host: "sftp.example.org",
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        privateKey: "@/etc/alcove/id_ed25519",
        privateKeyPassphrase: "@/etc/alcove/passphrase",
      },
      { credentialPasted: false, filedropSplit: false },
    );
    expect(sftp.bindPaths).toEqual([
      { path: HANDOFF_CREDENTIAL_PATH_PLACEHOLDER.slice(1), readOnly: true },
      { path: HANDOFF_PASSPHRASE_PATH_PLACEHOLDER.slice(1), readOnly: true },
    ]);
    const filedrop = buildJobHandoff(validIntent(), undefined, {
      credentialPasted: false,
      filedropSplit: false,
    });
    expect(filedrop.bindPaths).toEqual([
      { path: HANDOFF_SHARED_DIRECTORY_PLACEHOLDER, readOnly: false },
    ]);
    const zeroSetup = buildJobHandoff(validZeroSetupIntent(), undefined, {
      credentialPasted: false,
      filedropSplit: true,
    });
    expect(zeroSetup.bindPaths).toEqual([
      { path: HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER, readOnly: false },
      { path: HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER, readOnly: false },
    ]);
  });

  test("an opened configuration's own paths are bound, a relative one is not", () => {
    const mountedDocument = parseExchangeSpec({
      connection: { channel: "filedrop", path: "/srv/exchange/drop" },
      linkageTerms: validLinkageTerms(),
      signing: { mode: "session-derived", identityFile: "/srv/keys/id.json" },
    });
    const handoff = buildJobHandoff(validIntent(), undefined, {
      credentialPasted: false,
      filedropSplit: false,
      mountedDocument,
    });
    expect(handoff.bindPaths).toEqual([
      { path: "/srv/exchange/drop", readOnly: false },
      { path: "/srv/keys/id.json", readOnly: true },
    ]);
    const relative = buildJobHandoff(validIntent(), undefined, {
      credentialPasted: false,
      filedropSplit: false,
      mountedDocument: {
        ...mountedDocument,
        signing: { mode: "session-derived", identityFile: "identity.json" },
      },
    });
    expect(relative.bindPaths).toEqual([
      { path: "/srv/exchange/drop", readOnly: false },
    ]);
    const rootLevel = buildJobHandoff(validIntent(), undefined, {
      credentialPasted: false,
      filedropSplit: false,
      mountedDocument: {
        ...mountedDocument,
        connection: { channel: "filedrop", path: "/" },
        signing: { mode: "session-derived" },
      },
    });
    expect(rootLevel.bindPaths).toEqual([{ path: "/", readOnly: false }]);
    const rootSource = {
      argv: ["alcove", "exchange", "in.csv", "out.csv"],
      bindPaths: rootLevel.bindPaths,
      image: "ghcr.io/georgetown-mdi/alcove:1.2.3",
    };
    expect(unmountableBindPaths(rootLevel.bindPaths)).toEqual([
      { path: "/", reason: "root" },
    ]);
    expect(dockerRunCommand(rootSource)).toBeUndefined();
    expect(dockerCronLine(rootSource)).toBeUndefined();
    expect(dockerTaskSchedulerLine(rootSource)).toBeUndefined();
    const lines = runLines(rootSource);
    if (lines.kind !== "shown") throw new Error(lines.notice);
    expect(lines.runCommand).toBe("alcove exchange in.csv out.csv");
    expect(lines.installedCronLine).toContain(
      '"/path/to/alcove" exchange in.csv',
    );
  });

  test("an sftp exchange placeholders a private-key passphrase distinctly", () => {
    const handoff = buildJobHandoff(
      validSftpIntent(),
      {
        host: "sftp.example.org",
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        privateKey: "@/etc/alcove/id_ed25519",
        privateKeyPassphrase: "@/etc/alcove/passphrase",
      },
      { credentialPasted: false, filedropSplit: false },
    );
    const yaml =
      handoff.template.kind === "config" ? handoff.template.yaml : "";
    expect(yaml).toContain(HANDOFF_CREDENTIAL_PATH_PLACEHOLDER);
    expect(yaml).toContain(HANDOFF_PASSPHRASE_PATH_PLACEHOLDER);
    expect(yaml).not.toContain("id_ed25519");
    expect(yaml).not.toContain("/etc/alcove/passphrase");
  });

  test("a split-directory sftp run hands off both remote directories verbatim", () => {
    // The two remote directories are on the partner's SFTP server, identical on
    // any machine, so they graduate as they ran -- unlike the LOCAL credential
    // file beside them, which is placeholdered.
    const handoff = buildJobHandoff(
      validSftpIntent({
        sharedSecret: DISTINCT_SECRET,
        options: {
          retainFiles: true,
          timestampInFilename: true,
          locklessRendezvous: true,
        },
      }),
      testSplitSftpServerEntry(),
      { credentialPasted: false, filedropSplit: false },
    );
    const yaml =
      handoff.template.kind === "config" ? handoff.template.yaml : "";
    const doc = parseYaml(yaml) as {
      connection: { server: Record<string, unknown> };
    };
    expect(doc.connection.server.inbound_path).toBe("/exchange/in");
    expect(doc.connection.server.outbound_path).toBe("/exchange/out");
    expect(doc.connection.server.path).toBeUndefined();
    expect(yaml).toContain(HANDOFF_CREDENTIAL_PATH_PLACEHOLDER);
    expect(yaml).not.toContain(CONTAINER_CREDENTIAL_PATH);
    expect(safeParseExchangeSpec(parseYaml(yaml)).success).toBe(true);
  });

  test("a split-directory zero-setup run hands off the outbound-path flag", () => {
    const handoff = buildJobHandoff(
      validZeroSetupSftpIntent({
        options: {
          retainFiles: true,
          timestampInFilename: true,
          locklessRendezvous: true,
        },
      }),
      testSplitSftpServerEntry(),
      { credentialPasted: false, filedropSplit: false },
    );
    const argv =
      handoff.template.kind === "command" ? handoff.template.argv : [];
    expect(argv).toContain("sftp://sftp.example.org:2222/exchange/in");
    expect(argv).toContain("--outbound-path=/exchange/out");
    expect(argv).toContain("--retain-files");
    expect(argv.join(" ")).not.toContain(CONTAINER_CREDENTIAL_PATH);
  });

  // A run tuned for a slow peer or a session-capping server must graduate to a
  // scheduled run tuned the same way, or the recurring version quietly behaves
  // differently from the one the operator prototyped.
  test("an sftp exchange hands off its connection tuning verbatim", () => {
    const handoff = buildJobHandoff(
      validSftpIntent({
        options: {
          pollIntervalMs: 600_000,
          peerTimeoutMs: 7_200_000,
          serverConnectTimeoutMs: 45_000,
          maxReconnectAttempts: 12,
          connectionPerPoll: true,
        },
      }),
      testSftpServerEntry(),
      { credentialPasted: false, filedropSplit: false },
    );
    const yaml =
      handoff.template.kind === "config" ? handoff.template.yaml : "";
    const doc = parseYaml(yaml) as {
      connection: { options?: Record<string, unknown> };
    };
    expect(doc.connection.options).toMatchObject({
      poll_interval_ms: 600_000,
      peer_timeout_ms: 7_200_000,
      server_connect_timeout_ms: 45_000,
      max_reconnect_attempts: 12,
      connection_per_poll: true,
    });
    expect(safeParseExchangeSpec(parseYaml(yaml)).success).toBe(true);
  });

  test("a zero-setup run hands off its connection tuning as the same flags", () => {
    const handoff = buildJobHandoff(
      validZeroSetupSftpIntent({
        options: {
          pollIntervalMs: 600_000,
          peerTimeoutMs: 7_200_000,
          maxReconnectAttempts: 12,
          connectionPerPoll: true,
        },
      }),
      testSftpServerEntry(),
      { credentialPasted: false, filedropSplit: false },
    );
    const argv =
      handoff.template.kind === "command" ? handoff.template.argv : [];
    expect(argv).toContain("--polling-frequency=600000ms");
    expect(argv).toContain("--peer-timeout=7200s");
    expect(argv).toContain("--max-reconnect-attempts=12");
    expect(argv).toContain("--connection-per-poll");
  });

  test("a webrtc exchange runs the working folder's own alcove.yaml and .alcove.key rather than a recomposed one", () => {
    for (const signing of [
      { mode: "certificate" as const },
      { mode: "none" as const },
    ]) {
      const handoff = buildJobHandoff(
        validWebrtcIntent({ signing }),
        undefined,
        { credentialPasted: false, filedropSplit: false },
      );
      expect(handoff.template).toEqual({
        kind: "workingFolder",
        argv: [
          "alcove",
          "exchange",
          "--log-file=exchange.log",
          "input.csv",
          "./",
        ],
      });
      expect(handoff.keyFileBesideConfiguration).toBe(true);
      const signs = signing.mode === "certificate";
      expect(handoff.usedSigningIdentity).toBe(signs);
      expect(handoff.bindPaths).toEqual(
        signs
          ? [{ path: HANDOFF_SIGNING_IDENTITY_PLACEHOLDER, readOnly: true }]
          : [],
      );
      expect(parseHandoff(JSON.parse(JSON.stringify(handoff)))).toEqual(
        handoff,
      );
    }
  });

  test("an sftp or filedrop run over the working folder's files hands them off, binding the placeholders of the paths its alcove.yaml names", () => {
    const sftp = buildJobHandoff(
      validSftpIntent({ signing: { mode: "certificate" } }),
      undefined,
      {
        credentialPasted: true,
        filedropSplit: false,
        workingFolder: {
          credentials: {
            privateKey: "@/run/key",
            privateKeyPassphrase: "@/run/passphrase",
          },
        },
      },
    );
    expect(sftp.template.kind).toBe("workingFolder");
    expect(sftp.channel).toBe("sftp");
    expect(sftp.credentialPasted).toBe(true);
    expect(sftp.bindPaths).toEqual([
      { path: HANDOFF_CREDENTIAL_PATH_PLACEHOLDER.slice(1), readOnly: true },
      { path: HANDOFF_PASSPHRASE_PATH_PLACEHOLDER.slice(1), readOnly: true },
      { path: HANDOFF_SIGNING_IDENTITY_PLACEHOLDER, readOnly: true },
    ]);
    expect(parseHandoff(JSON.parse(JSON.stringify(sftp)))).toEqual(sftp);

    const filedrop = buildJobHandoff(
      { ...validSftpIntent(), channel: "filedrop" },
      undefined,
      {
        credentialPasted: true,
        filedropSplit: true,
        workingFolder: { credentials: {} },
      },
    );
    expect(filedrop.template.kind).toBe("workingFolder");
    expect(filedrop.credentialPasted).toBe(false);
    expect(filedrop.bindPaths).toEqual([
      { path: HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER, readOnly: false },
      { path: HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER, readOnly: false },
    ]);
  });

  test("a filedrop exchange placeholders the shared directory path", () => {
    const handoff = buildJobHandoff(validIntent(), undefined, {
      credentialPasted: false,
      filedropSplit: false,
    });
    expect(handoff.channel).toBe("filedrop");
    expect(handoff.usedKeyFile).toBe(true);
    const yaml =
      handoff.template.kind === "config" ? handoff.template.yaml : "";
    expect(yaml).toContain("filedrop");
    expect(yaml).toContain(HANDOFF_SHARED_DIRECTORY_PLACEHOLDER);
  });

  test("a split filedrop exchange placeholders BOTH rendezvous directories", () => {
    const handoff = buildJobHandoff(
      validIntent({
        options: {
          retainFiles: true,
          timestampInFilename: true,
          locklessRendezvous: true,
        },
      }),
      undefined,
      { credentialPasted: false, filedropSplit: true },
    );
    const yaml =
      handoff.template.kind === "config" ? handoff.template.yaml : "";
    const connection = (
      parseYaml(yaml) as { connection: Record<string, unknown> }
    ).connection;
    expect(connection.inbound_path).toBe("/path/to/your/inbound-directory");
    expect(connection.outbound_path).toBe("/path/to/your/outbound-directory");
    expect(connection.path).toBeUndefined();
    // The template stays a config the CLI would load: both machine-specific paths
    // are placeholders, and nothing about this console survives into it.
    expect(safeParseExchangeSpec(parseYaml(yaml)).success).toBe(true);
  });

  test("a split filedrop zero-setup run placeholders the locator and the flag", () => {
    const handoff = buildJobHandoff(
      validZeroSetupIntent({
        options: {
          retainFiles: true,
          timestampInFilename: true,
          locklessRendezvous: true,
        },
      }),
      undefined,
      { credentialPasted: false, filedropSplit: true },
    );
    const argv =
      handoff.template.kind === "command" ? handoff.template.argv : [];
    expect(argv).toContain(HANDOFF_INBOUND_DIRECTORY_URL_PLACEHOLDER);
    expect(argv).toContain(
      `--outbound-path=${HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER}`,
    );
    expect(argv.slice(-2)).toEqual(["input.csv", "./"]);
  });

  test("the split flag is read on the filedrop channel alone", () => {
    // An sftp run's directories are the partner's server's, identical on any
    // machine, so the console's own provisioning contributes nothing there.
    const handoff = buildJobHandoff(validSftpIntent(), testSftpServerEntry(), {
      credentialPasted: false,
      filedropSplit: true,
    });
    const yaml =
      handoff.template.kind === "config" ? handoff.template.yaml : "";
    expect(yaml).not.toContain("/path/to/your/inbound-directory");
  });

  test("an sftp zero-setup run composes a command with placeholder credential", () => {
    const handoff = buildJobHandoff(
      validZeroSetupSftpIntent(),
      testSftpServerEntry(),
      { credentialPasted: false, filedropSplit: false },
    );
    expect(handoff.mode).toBe("zeroSetup");
    expect(handoff.usedKeyFile).toBe(false);
    expect(handoff.pathsAsRead).toEqual({
      credential: false,
      sharedDirectory: false,
      signing: false,
    });
    expect(handoff.template.kind).toBe("command");
    const argv =
      handoff.template.kind === "command" ? handoff.template.argv : [];
    const line = shellJoinCommand(argv);
    expect(argv[0]).toBe("alcove");
    expect(line).toContain("sftp://sftp.example.org");
    expect(line).toContain(
      `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
    );
    expect(line).toContain(
      `--server-password=${HANDOFF_CREDENTIAL_PATH_PLACEHOLDER}`,
    );
    expect(line).not.toContain(CONTAINER_CREDENTIAL_PATH);
    expect(line).not.toContain(CONTAINER_CREDENTIAL_PATH.slice(1));
    expect(handoff.bindPaths).toEqual([
      { path: HANDOFF_CREDENTIAL_PATH_PLACEHOLDER.slice(1), readOnly: true },
    ]);
    expect(argv.slice(-2)).toEqual(["input.csv", "./"]);
  });

  test("a filedrop zero-setup run composes a placeholder file:// locator command", () => {
    const handoff = buildJobHandoff(validZeroSetupIntent(), undefined, {
      credentialPasted: false,
      filedropSplit: false,
    });
    expect(handoff.mode).toBe("zeroSetup");
    const argv =
      handoff.template.kind === "command" ? handoff.template.argv : [];
    expect(argv).toContain(HANDOFF_SHARED_DIRECTORY_URL_PLACEHOLDER);
    expect(argv.slice(-2)).toEqual(["input.csv", "./"]);
  });

  // The hand-off is what the operator graduates to cron with, so a run that kept
  // its files has to graduate to a command (or a config) that keeps them too:
  // otherwise the scheduled run silently loses the transcript the prototype had,
  // and -- since the trio is bilateral -- stalls against a partner still retaining.
  test("an exchange template holds the file-sync toggles verbatim", () => {
    const handoff = buildJobHandoff(
      validIntent({
        options: {
          retainFiles: true,
          locklessRendezvous: true,
          timestampInFilename: true,
          peerId: "clinic-a",
          unexpectedFiles: "warn",
        },
      }),
      undefined,
      { credentialPasted: false, filedropSplit: false },
    );
    const yaml =
      handoff.template.kind === "config" ? handoff.template.yaml : "";
    const doc = parseYaml(yaml) as {
      connection: { options?: Record<string, unknown> };
    };
    expect(doc.connection.options).toEqual({
      retain_files: true,
      lockless_rendezvous: true,
      timestamp_in_filename: true,
      peer_id: "clinic-a",
      unexpected_files: "warn",
    });
  });

  test("a zero-setup template holds the file-sync toggles as flags", () => {
    const handoff = buildJobHandoff(
      validZeroSetupIntent({
        options: {
          retainFiles: true,
          locklessRendezvous: true,
          timestampInFilename: true,
          peerId: "clinic-a",
        },
      }),
      undefined,
      { credentialPasted: false, filedropSplit: false },
    );
    const argv =
      handoff.template.kind === "command" ? handoff.template.argv : [];
    expect(argv).toContain("--retain-files");
    expect(argv).toContain("--lockless-rendezvous");
    expect(argv).toContain("--timestamp-in-filename");
    expect(argv).toContain("--peer-id=clinic-a");
    // The flags sit between the connection locator and the trailing positionals,
    // so the command displays (and parses) as the CLI's own form.
    expect(argv[0]).toBe("alcove");
    expect(argv[1]).toBe(HANDOFF_SHARED_DIRECTORY_URL_PLACEHOLDER);
    expect(argv.slice(-2)).toEqual(["input.csv", "./"]);
  });

  test("credentialPasted is preserved for an sftp run but forced false for filedrop", () => {
    expect(
      buildJobHandoff(validSftpIntent(), testSftpServerEntry(), {
        credentialPasted: true,
        filedropSplit: false,
      }).credentialPasted,
    ).toBe(true);
    // A filedrop run has no credential, so a stray pasted flag never shows up.
    expect(
      buildJobHandoff(validIntent(), undefined, {
        credentialPasted: true,
        filedropSplit: false,
      }).credentialPasted,
    ).toBe(false);
  });
});

/** The paths-as-read record of a hand-off that states every path as a
 * placeholder. */
const NO_PATHS_AS_READ = {
  credential: false,
  sharedDirectory: false,
  signing: false,
};

describe("parseHandoff and shellJoinCommand (browser reader)", () => {
  test("a well-formed config hand-off round-trips", () => {
    const parsed = parseHandoff({
      mode: "exchange",
      channel: "sftp",
      usedKeyFile: true,
      keyFileBesideConfiguration: false,
      credentialPasted: false,
      usedSigningIdentity: false,
      pathsAsRead: NO_PATHS_AS_READ,
      bindPaths: [],
      template: {
        kind: "config",
        yaml: "connection:\n  channel: sftp\n",
        argv: ["alcove", "exchange", "input.csv", "results.csv"],
      },
    });
    expect(parsed?.template).toEqual({
      kind: "config",
      yaml: "connection:\n  channel: sftp\n",
      argv: ["alcove", "exchange", "input.csv", "results.csv"],
    });
  });

  test("a launcher is read when present, omitted when absent, and a malformed one nulls the body", () => {
    const body = {
      mode: "exchange",
      channel: "filedrop",
      usedKeyFile: true,
      keyFileBesideConfiguration: true,
      credentialPasted: false,
      usedSigningIdentity: false,
      pathsAsRead: NO_PATHS_AS_READ,
      bindPaths: [],
      template: {
        kind: "workingFolder",
        argv: ["alcove", "exchange", "clients.csv", "./"],
      },
    };
    const launcher = {
      platform: "windows",
      launcherPath: "C:\\alcove\\Start-Alcove.ps1",
      dataRoot: "C:\\alcove\\work",
      inputDir: "C:\\alcove\\input",
      rendezvousDir: "\\\\fs-04\\exchange\\in",
      rendezvousOutboundDir: "\\\\fs-04\\exchange\\out",
      networkShare: true,
      volumeName: "alcove-two",
    };
    expect(parseHandoff({ ...body, launcher })?.launcher).toEqual(launcher);
    const parsed = parseHandoff(body);
    expect(parsed).not.toBeNull();
    expect(parsed !== null && "launcher" in parsed).toBe(false);
    for (const malformed of [
      null,
      "start-alcove.sh",
      { ...launcher, platform: "macos" },
      { ...launcher, launcherPath: 1 },
      { ...launcher, dataRoot: undefined },
      { ...launcher, inputDir: null },
      { ...launcher, rendezvousOutboundDir: ["\\\\fs-04"] },
      { ...launcher, networkShare: "1" },
      { ...launcher, volumeName: 2 },
    ])
      expect(parseHandoff({ ...body, launcher: malformed })).toBeNull();
  });

  test("a malformed hand-off is null (fail-safe)", () => {
    expect(parseHandoff(null)).toBeNull();
    expect(parseHandoff({ mode: "bogus" })).toBeNull();
    expect(
      parseHandoff({
        mode: "exchange",
        channel: "sftp",
        usedKeyFile: true,
        keyFileBesideConfiguration: false,
        credentialPasted: false,
        usedSigningIdentity: false,
        template: { kind: "command", argv: [1, 2] },
      }),
    ).toBeNull();
    // A body missing the signing flag is a partial hand-off, not one whose
    // hold-the-key caveat silently defaults to absent.
    expect(
      parseHandoff({
        mode: "exchange",
        channel: "sftp",
        usedKeyFile: true,
        keyFileBesideConfiguration: false,
        credentialPasted: false,
        template: { kind: "config", yaml: "connection:\n" },
      }),
    ).toBeNull();
    // A body missing where its key file is would point the operator at no
    // file, or at a dead one.
    expect(
      parseHandoff({
        mode: "exchange",
        channel: "sftp",
        usedKeyFile: true,
        credentialPasted: false,
        usedSigningIdentity: false,
        template: {
          kind: "config",
          yaml: "connection:\n",
          argv: ["alcove", "exchange", "input.csv", "results.csv"],
        },
      }),
    ).toBeNull();
    // A config hand-off with no command leaves the panel nothing to run it by.
    expect(
      parseHandoff({
        mode: "exchange",
        channel: "sftp",
        usedKeyFile: true,
        keyFileBesideConfiguration: false,
        credentialPasted: false,
        usedSigningIdentity: false,
        template: { kind: "config", yaml: "connection:\n" },
      }),
    ).toBeNull();
  });

  test("the signing settings to set round-trip, and anything else is a malformed body", () => {
    const body = {
      mode: "exchange",
      channel: "filedrop",
      usedKeyFile: true,
      keyFileBesideConfiguration: true,
      credentialPasted: false,
      usedSigningIdentity: false,
      pathsAsRead: NO_PATHS_AS_READ,
      bindPaths: [],
      template: {
        kind: "config",
        yaml: "connection:\n  channel: filedrop\n",
        argv: ["alcove", "exchange", "input.csv", "results.csv"],
      },
    };
    expect(
      parseHandoff({
        ...body,
        signingSettingsToSet: [
          "linkage_terms.identity",
          "signing.identity_file",
        ],
      })?.signingSettingsToSet,
    ).toEqual(["linkage_terms.identity", "signing.identity_file"]);
    expect(parseHandoff(body)?.signingSettingsToSet).toBeUndefined();
    expect(
      parseHandoff({ ...body, signingSettingsToSet: [] })?.signingSettingsToSet,
    ).toBeUndefined();
    expect(
      parseHandoff({ ...body, signingSettingsToSet: ["signing.mode"] }),
    ).toBeNull();
    expect(
      parseHandoff({ ...body, signingSettingsToSet: "linkage_terms.identity" }),
    ).toBeNull();
  });

  test("the paths held as read round-trip, and anything else is a malformed body", () => {
    const body = {
      mode: "exchange",
      channel: "sftp",
      usedKeyFile: true,
      keyFileBesideConfiguration: false,
      credentialPasted: false,
      usedSigningIdentity: false,
      bindPaths: [],
      template: {
        kind: "config",
        yaml: "connection:\n  channel: sftp\n",
        argv: ["alcove", "exchange", "input.csv", "results.csv"],
      },
    };
    const asRead = { credential: true, sharedDirectory: false, signing: true };
    expect(parseHandoff({ ...body, pathsAsRead: asRead })?.pathsAsRead).toEqual(
      asRead,
    );
    // A body missing it would have the panel call the operator's own paths
    // placeholders, or the reverse.
    expect(parseHandoff(body)).toBeNull();
    expect(parseHandoff({ ...body, pathsAsRead: true })).toBeNull();
    expect(parseHandoff({ ...body, pathsAsRead: [] })).toBeNull();
    expect(
      parseHandoff({
        ...body,
        pathsAsRead: { credential: true, sharedDirectory: false },
      }),
    ).toBeNull();
    expect(
      parseHandoff({
        ...body,
        pathsAsRead: { ...asRead, signing: "yes" },
      }),
    ).toBeNull();
  });

  test("the bind paths round-trip, and anything else is a malformed body", () => {
    const body = {
      mode: "zeroSetup",
      channel: "filedrop",
      usedKeyFile: false,
      keyFileBesideConfiguration: false,
      credentialPasted: false,
      usedSigningIdentity: false,
      pathsAsRead: NO_PATHS_AS_READ,
      template: {
        kind: "command",
        argv: ["alcove", "file:///srv/drop", "input.csv", "results.csv"],
      },
    };
    const bindPaths = [{ path: "/srv/drop", readOnly: false }];
    expect(parseHandoff({ ...body, bindPaths })?.bindPaths).toEqual(bindPaths);
    expect(parseHandoff(body)).toBeNull();
    expect(
      parseHandoff({ ...body, bindPaths: [{ path: "srv", readOnly: false }] }),
    ).toBeNull();
    expect(
      parseHandoff({ ...body, bindPaths: [{ path: "/srv", readOnly: "no" }] }),
    ).toBeNull();
  });

  test("the unset-signing caveat names each setting and what to set it to", () => {
    expect(unsetSigningSettingsCaveat(["linkage_terms.identity"])).toBe(
      "This configuration signs receipts with a certificate (signing.mode: " +
        "certificate) but does not set linkage_terms.identity, so Alcove " +
        "refuses to run it. Set linkage_terms.identity to this party's name, " +
        "or set signing.mode to none to run unsigned.",
    );
    const both = unsetSigningSettingsCaveat([
      "linkage_terms.identity",
      "signing.identity_file",
    ]);
    expect(both).toContain(
      "does not set linkage_terms.identity or signing.identity_file",
    );
    expect(both).toContain(
      "Set linkage_terms.identity to this party's name and " +
        "signing.identity_file to the path of your signing identity file",
    );
  });

  test("shellJoinCommand quotes a token with spaces and leaves safe tokens bare", () => {
    expect(
      shellJoinCommand([
        "alcove",
        "--identity=Sample County Health",
        "input.csv",
      ]),
    ).toBe("alcove '--identity=Sample County Health' input.csv");
  });

  test("windowsJoinCommand double-quotes a spaced token for cmd and leaves safe tokens bare", () => {
    expect(
      windowsJoinCommand(["alcove", "--identity=Agency A", "input.csv"]),
    ).toBe('alcove "--identity=Agency A" input.csv');
    // A token bearing a literal double quote is wrapped with the inner quote doubled.
    expect(windowsJoinCommand(['a"b'])).toBe('"a""b"');
  });

  test("windowsJoinCommand doubles the backslashes before a quote it closes or keeps", () => {
    expect(windowsJoinCommand(["\\\\fs-04\\ex in\\"])).toBe(
      '"\\\\fs-04\\ex in\\\\"',
    );
    expect(windowsJoinCommand(["C:\\ex in\\\\"])).toBe('"C:\\ex in\\\\\\\\"');
    expect(windowsJoinCommand(['a\\"b c'])).toBe('"a\\\\""b c"');
    expect(windowsJoinCommand(["C:\\ex\\in"], () => true)).toBe('"C:\\ex\\in"');
    expect(windowsJoinCommand(["C:\\ex\\"])).toBe("C:\\ex\\");
  });

  test("powerShellJoinCommand doubles the backslashes ending a token Windows PowerShell 5.1 quotes", () => {
    expect(powerShellJoinCommand(["docker", "C:\\ex in\\"])).toBe(
      'docker "C:\\ex in\\\\"',
    );
    expect(powerShellJoinCommand(["docker", "C:\\ex\\"])).toBe(
      'docker "C:\\ex\\"',
    );
    expect(powerShellJoinCommand(["docker", "C:\\ex in\\b"])).toBe(
      'docker "C:\\ex in\\b"',
    );
  });

  test("powerShellJoinCommand leaves plain words and options bare", () => {
    expect(
      powerShellJoinCommand([
        "docker",
        "run",
        "--rm",
        "-it",
        "ghcr.io/georgetown-mdi/alcove:1.2.3",
        "sftp://user@example.org/psi",
        "JOB_DATA_ROOT=/work",
        ".alcove-signing-identity.json",
        "./",
      ]),
    ).toBe(
      "docker run --rm -it ghcr.io/georgetown-mdi/alcove:1.2.3 " +
        "sftp://user@example.org/psi JOB_DATA_ROOT=/work " +
        ".alcove-signing-identity.json ./",
    );
  });

  test.each([
    ["a statement separator", "--csv-delimiter=;", '"--csv-delimiter=;"'],
    ["a variable", "--identity=$env:X", '"--identity=`$env:X"'],
    [
      "a subexpression",
      "--outbound-path=$(whoami)",
      '"--outbound-path=`$(whoami)"',
    ],
    ["a backtick", "a`b", '"a``b"'],
    ["a double quote", 'a"b', '"a""b"'],
    [
      "typographic double quotes",
      "\u201Ca\u201D\u201E",
      '"`\u201Ca`\u201D`\u201E"',
    ],
    ["a single quote and a space", "O'Brien & Co", '"O\'Brien & Co"'],
    ["a comma", "type=bind,src=/a,dst=/work", '"type=bind,src=/a,dst=/work"'],
    [
      "a leading @",
      "@run/alcove.proposed-terms",
      '"@run/alcove.proposed-terms"',
    ],
    ["a leading #", "#1", '"#1"'],
    ["a leading digit", "0x10", '"0x10"'],
    [
      "a dash-led word with a dot",
      "--log-file=exchange.log",
      '"--log-file=exchange.log"',
    ],
    ["nothing", "", '""'],
  ])("powerShellJoinCommand quotes %s", (_name, token, quoted) => {
    expect(powerShellJoinCommand(["docker", token])).toBe(`docker ${quoted}`);
  });

  test("powerShellJoinCommand quotes a token alwaysQuote accepts", () => {
    expect(
      powerShellJoinCommand(
        ["docker", "NAME", "run"],
        (token) => token === "NAME",
      ),
    ).toBe('docker "NAME" run');
  });
});

// The endpoint tests below drive the real route handler against a seeded manager.
const roots: Array<string> = [];
const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

beforeEach(() => {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
});

afterEach(() => {
  vi.unstubAllEnvs();
  const seeded = (globalThis as { jobManagerInstance?: JobManagerType })
    .jobManagerInstance;
  seeded?.shutdown();
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
  removeScratchDirs();
  (globalThis as { jobManagerInstance?: unknown }).jobManagerInstance =
    undefined;
});

/** Enable the API and seed a manager pointed at the stub CLI (a long delay keeps
 * the child running so the record -- and its hand-off -- exists to query). */
function seedManager(): JobManager {
  const root = tempDataRoot("handoff-data");
  roots.push(root);
  vi.stubEnv("JOB_DATA_ROOT", root);
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: scratchDir("handoff-rvz"),
    childEnv: { STUB_FD3_EVENTS: JSON.stringify([]), STUB_DELAY_MS: "5000" },
  });
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  return manager;
}

/** Author a real file-reference sftp connection outside the roots, returning the
 * credential `@path` the composed job config would hold. */
function armSftp(manager: JobManager): string {
  const dir = tempDataRoot("handoff-secret");
  roots.push(dir);
  fs.mkdirSync(dir, { recursive: true });
  const secretPath = path.join(dir, "password");
  fs.writeFileSync(secretPath, "s3cret\n");
  manager.authorSftpServer({
    host: "sftp.example.org",
    port: 2222,
    username: "linkage",
    path: "/exchange",
    hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
    credential: { kind: "ref", ref: `@${secretPath}`, credType: "password" },
  });
  return `@${secretPath}`;
}

async function getHandoff(jobId: string): Promise<Response> {
  return (await handlersOf(HandoffRoute).GET({
    // A synthetic Request sets no Host; the gate's loopback allowlist needs one.
    request: new Request(`http://localhost/api/jobs/${jobId}/handoff`, {
      headers: { host: "localhost" },
    }),
    params: { jobId },
  })) as Response;
}

async function createJob(body: unknown): Promise<string> {
  const created = (await handlersOf(CreateRoute).POST({
    request: new Request("http://localhost/api/jobs", {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost" },
      body: JSON.stringify(body),
    }),
    params: {},
  })) as Response;
  const { id } = (await created.json()) as { id: string };
  return id;
}

describe("GET /api/jobs/:jobId/handoff", () => {
  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    const response = await getHandoff("00000000-0000-4000-8000-000000000000");
    expect(response.status).toBe(404);
  });

  test("a malformed job id is 404 before any lookup", async () => {
    seedManager();
    const response = await getHandoff("../../etc/passwd");
    expect(response.status).toBe(404);
  });

  test("an unknown job id is a clean 404", async () => {
    seedManager();
    const response = await getHandoff("11111111-1111-4111-8111-111111111111");
    expect(response.status).toBe(404);
  });

  test("an sftp exchange job returns a placeholdered, secret-free config", async () => {
    const manager = seedManager();
    const credentialRef = armSftp(manager);
    const id = await createJob(
      validSftpIntent({ sharedSecret: DISTINCT_SECRET }),
    );

    const response = await getHandoff(id);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    // The wire body contains no credential path and no shared secret.
    expect(body).not.toContain(credentialRef);
    expect(body).not.toContain(DISTINCT_SECRET);
    const parsed = parseHandoff(JSON.parse(body));
    expect(parsed?.mode).toBe("exchange");
    expect(parsed?.channel).toBe("sftp");
    expect(parsed?.usedKeyFile).toBe(true);
    const yaml = parsed?.template.kind === "config" ? parsed.template.yaml : "";
    expect(yaml).toContain("sftp.example.org");
    expect(yaml).toContain(TEST_HOST_KEY_FINGERPRINT);
    expect(yaml).toContain(HANDOFF_CREDENTIAL_PATH_PLACEHOLDER);
  });

  test("a filedrop exchange job returns a placeholdered shared-directory config", async () => {
    const manager = seedManager();
    const id = await createJob(validIntent());
    // The composed run config points at the real rendezvous mount; the hand-off
    // must not echo it.
    const rendezvous = manager.getJob(id)!.workdir;
    const response = await getHandoff(id);
    const parsed = parseHandoff(await response.json());
    expect(parsed?.channel).toBe("filedrop");
    const yaml = parsed?.template.kind === "config" ? parsed.template.yaml : "";
    expect(yaml).toContain(HANDOFF_SHARED_DIRECTORY_PLACEHOLDER);
    expect(yaml).not.toContain(path.dirname(rendezvous));
  });

  test("a zero-setup sftp job returns a command with a placeholder credential", async () => {
    const manager = seedManager();
    const credentialRef = armSftp(manager);
    const id = await createJob(validZeroSetupSftpIntent());
    const response = await getHandoff(id);
    const body = await response.text();
    expect(body).not.toContain(credentialRef);
    expect(body).not.toContain(credentialRef.slice(1));
    const parsed = parseHandoff(JSON.parse(body));
    expect(parsed?.mode).toBe("zeroSetup");
    expect(parsed?.bindPaths).toEqual([
      { path: HANDOFF_CREDENTIAL_PATH_PLACEHOLDER.slice(1), readOnly: true },
    ]);
    const argv =
      parsed?.template.kind === "command" ? parsed.template.argv : [];
    const line = shellJoinCommand(argv);
    expect(line).toContain("sftp://sftp.example.org");
    expect(line).toContain(
      `--server-password=${HANDOFF_CREDENTIAL_PATH_PLACEHOLDER}`,
    );
  });

  test("a zero-setup filedrop job returns a placeholder file:// command", async () => {
    seedManager();
    const id = await createJob(validZeroSetupIntent());
    const response = await getHandoff(id);
    const parsed = parseHandoff(await response.json());
    const argv =
      parsed?.template.kind === "command" ? parsed.template.argv : [];
    expect(argv).toContain(HANDOFF_SHARED_DIRECTORY_URL_PLACEHOLDER);
  });
});

describe("handoffCaveats (the panel's before-you-schedule list)", () => {
  /** A hand-off on `channel` whose paths are held as read per `pathsAsRead`. */
  function handoffWith(
    channel: "sftp" | "filedrop" | "webrtc",
    pathsAsRead: Partial<typeof NO_PATHS_AS_READ>,
    credentialPasted = false,
  ): Parameters<typeof handoffCaveats>[0] {
    return {
      mode: "exchange",
      channel,
      usedKeyFile: true,
      keyFileBesideConfiguration: true,
      credentialPasted,
      usedSigningIdentity: false,
      pathsAsRead: { ...NO_PATHS_AS_READ, ...pathsAsRead },
      bindPaths: [],
      template: {
        kind: "config",
        yaml: "connection:\n",
        argv: ["alcove", "exchange", "input.csv", "results.csv"],
      },
    };
  }

  test("a placeholder credential path is one to set", () => {
    const caveats = handoffCaveats(handoffWith("sftp", {}));
    expect(caveats).toContain(
      "The connection details and host-key fingerprint are filled in, but " +
        "the credential path is a placeholder - set it to the credential " +
        "file on the machine that runs the schedule.",
    );
    expect(caveats.join(" ")).not.toContain("configuration you opened");
  });

  test("a credential path held as read is the file's own to check", () => {
    const caveats = handoffCaveats(handoffWith("sftp", { credential: true }));
    expect(caveats).toContain(
      "The connection details and host-key fingerprint are filled in, and " +
        "the credential path is the one in the configuration you opened - " +
        "check that the file is at that path on the machine that runs the " +
        "schedule.",
    );
    expect(caveats.join(" ")).not.toContain("placeholder");
  });

  test("a webrtc hand-off reads back and names no path to set", () => {
    const handoff = handoffWith("webrtc", {});
    expect(parseHandoff(handoff)).toEqual(handoff);
    expect(handoffCaveats(handoff)).toEqual([]);
  });

  test("a working-folder hand-off names the console's own credential or shared folder path to set", () => {
    const inWorkingFolder = (channel: "sftp" | "filedrop") => ({
      ...handoffWith(channel, {}),
      template: {
        kind: "workingFolder" as const,
        argv: ["alcove", "exchange", "input.csv", "./"],
      },
    });
    const sftp = handoffCaveats(inWorkingFolder("sftp"));
    expect(sftp).toContain(
      "The connection details and host-key fingerprint are in alcove.yaml, " +
        "but its credential path is this console's - set it to the " +
        "credential file on the machine that runs the schedule.",
    );
    expect(sftp.join(" ")).not.toContain("placeholder");
    expect(handoffCaveats(inWorkingFolder("filedrop"))).toEqual([
      "The shared folder path in alcove.yaml is this console's. Set it to " +
        "the shared folder on the machine that runs the schedule.",
    ]);
  });

  test("a placeholder shared directory is one to set", () => {
    expect(handoffCaveats(handoffWith("filedrop", {}))).toEqual([
      "The shared folder path is a placeholder. Set it to the shared " +
        "folder on the machine that runs the schedule.",
    ]);
  });

  test("a shared directory held as read is the file's own to check", () => {
    expect(
      handoffCaveats(handoffWith("filedrop", { sharedDirectory: true })),
    ).toEqual([
      "The shared folder path is the one in the configuration you opened. " +
        "Check that the shared folder is at that path on the machine that " +
        "runs the schedule.",
    ]);
  });

  test("signing paths held as read are named to check, and none otherwise", () => {
    expect(
      handoffCaveats(handoffWith("filedrop", { signing: true })),
    ).toContain(
      "The signing identity path is the one in the configuration you " +
        "opened - check that signing.identity_file names the right location " +
        "on the machine that runs the schedule.",
    );
    expect(handoffCaveats(handoffWith("filedrop", {})).join(" ")).not.toContain(
      "signing",
    );
  });

  test("a pasted credential is saved to a file the credential path points at", () => {
    expect(handoffCaveats(handoffWith("sftp", {}, true))).toContain(
      "The SFTP credential you pasted into the console is not saved as a " +
        "file. Save it to a file on the scheduling machine and point the " +
        "credential path at that file.",
    );
  });

  test("a pasted credential beside a path held as read is saved at that path", () => {
    const caveats = handoffCaveats(
      handoffWith("sftp", { credential: true }, true),
    );
    expect(caveats).toContain(
      "The SFTP credential you pasted into the console is not saved as a " +
        "file. Save it on the scheduling machine at the credential path the " +
        "configuration names.",
    );
    expect(caveats.join(" ")).not.toContain("point the credential path");
  });

  test("the list leads with a missing signing setting and ends on the pin", () => {
    const caveats = handoffCaveats({
      ...handoffWith("sftp", {}),
      signingSettingsToSet: ["signing.identity_file"],
    });
    expect(caveats[0]).toBe(
      unsetSigningSettingsCaveat(["signing.identity_file"]),
    );
    expect(caveats.at(-1)).toBe(
      "The host key is already pinned, so scheduled runs connect without a " +
        "prompt.",
    );
  });
});
