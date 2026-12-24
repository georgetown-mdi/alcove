import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { parseExchangeSpec } from "@alcove/core/config/exchangeSpec";
import {
  computeCertificateFingerprint,
  createSuccessionStatement,
  generateSigningIdentity,
  serializeSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/core/records/signingIdentity";
import YAML from "yaml";
import type { FileSyncOptions } from "@alcove/connection-settings/connection";
import type { SigningIdentity } from "@alcove/core/records/signingIdentity";
import { persistOwnSettings } from "@alcove/party-files/settingsEdit";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";

import { buildCli } from "../../../src/cliParser";
import { signingIdentityEdits } from "../../../src/commands/configSet";
import { loadConfig } from "../../../src/config/exchangeConfig";
import { saveKeyFile } from "../../../src/keyFile";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";
import {
  parentThroughLink,
  pathAsShellWord,
  platformAbsolutePath,
} from "../../platformPaths";

const PARTNER_FINGERPRINT = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";

const IDENTITY_FILE = platformAbsolutePath("/run/signing/identity.json");
const OURS_FILE = platformAbsolutePath("/run/signing/ours.json");
const OTHER_FILE = platformAbsolutePath("/run/signing/other.json");

const LINKAGE_TERMS = `linkage_terms:
  version: 1.0.0
  identity: Test Party
  date: "2025-01-01"
  algorithm: psi
  linkage_strategy: cascade
  output:
    expects_output: true
    share_with_partner: false
  deduplicate: false
  linkage_fields:
    - name: ssn
      type: ssn
  linkage_keys:
    - name: SSN
      elements:
        - field: ssn
`;

const FILEDROP = `# Agency A's exchange with Agency B
connection:
  channel: filedrop # the folder both agencies mount
  path: /mnt/share/drop
${LINKAGE_TERMS}`;

const WEBRTC = `connection:
  channel: webrtc
  server:
    host: peers.example.org
    port: 9000
    secure: false
  role: inviter
${LINKAGE_TERMS}`;

let dir: string;
let configFile: string;
let keyFile: string;

/**
 * An sftp configuration whose credential references name real files. The
 * paths are single-quoted: a double-quoted YAML scalar reads a Windows path's
 * backslashes as escapes.
 */
function sftpConfig(): string {
  const password = path.join(dir, "sftp-password");
  const wakeToken = path.join(dir, "wake-token");
  fs.writeFileSync(password, "not-a-real-password\n");
  fs.writeFileSync(wakeToken, "not-a-real-token\n");
  return `connection:
  channel: sftp
  server:
    host: sftp.example.org
    username: agency-a
    password: '@${password}'
    path: /drop
    provision:
      host: wake.example.org
      auth:
        bearer: '@${wakeToken}' # the wake call's token
${LINKAGE_TERMS}`;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-config-set-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  saveKeyFile(keyFile, { sharedSecret: generateSharedSecret() });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

function seed(text: string): void {
  fs.writeFileSync(configFile, text);
}

/** Run `alcove config set` on {@link configFile}, returning the exit and stderr. */
async function runSet(
  args: readonly string[],
): Promise<{ exit: string; stderr: string }> {
  const consoleErrors: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
    consoleErrors.push(parts.map(String).join(" "));
  });
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  try {
    await buildCli([
      "config",
      "set",
      "--config-file",
      configFile,
      ...args,
    ]).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
  }
  expect(stdio.stdoutWrites.join("")).toBe("");
  return {
    exit,
    stderr: [...stdio.stderrWrites, ...consoleErrors].join("\n"),
  };
}

function loaded() {
  return loadConfig({ configFile, keyFile });
}

function loadedOptions(): FileSyncOptions {
  return (loaded().connection.options ?? {}) as FileSyncOptions;
}

describe("each setting round-trips through the loader alcove exchange uses", () => {
  test.each<[string, string[], (options: FileSyncOptions) => unknown, unknown]>(
    [
      [
        "--connection-timeout",
        ["--connection-timeout", "30s"],
        (o) => o.serverConnectTimeoutMs,
        30_000,
      ],
      [
        "--peer-timeout",
        ["--peer-timeout", "10m"],
        (o) => o.peerTimeoutMs,
        600_000,
      ],
      [
        "--inactivity-timeout",
        ["--inactivity-timeout", "1h"],
        (o) => o.inactivityTimeoutMs,
        3_600_000,
      ],
      [
        "--polling-frequency",
        ["--polling-frequency", "100ms"],
        (o) => o.pollIntervalMs,
        100,
      ],
      [
        "--max-reconnect-attempts",
        ["--max-reconnect-attempts", "5"],
        (o) => o.maxReconnectAttempts,
        5,
      ],
      [
        "--timestamp-in-filename",
        ["--timestamp-in-filename"],
        (o) => o.timestampInFilename,
        true,
      ],
      [
        "--lockless-rendezvous",
        ["--lockless-rendezvous"],
        (o) => o.locklessRendezvous,
        true,
      ],
      [
        "--peer-id",
        ["--peer-id", "agency-a", "--timestamp-in-filename"],
        (o) => o.peerId,
        "agency-a",
      ],
      [
        "--ignore-files-older-than",
        ["--retain-files", "--ignore-files-older-than", "2h"],
        (o) => o.ignoreFilesOlderThanMs,
        7_200_000,
      ],
      [
        "--ignore-files-older-than infinite",
        ["--retain-files", "--ignore-files-older-than", "infinite"],
        (o) => o.ignoreFilesOlderThanMs,
        "infinite",
      ],
      [
        "--write-without-renaming",
        ["--write-without-renaming"],
        (o) => o.writeWithoutRenaming,
        true,
      ],
      [
        "unexpected_files",
        ["connection.options.unexpected_files=warn"],
        (o) => o.unexpectedFiles,
        "warn",
      ],
    ],
  )("%s", async (_name, args, read, expected) => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet(args);
    expect(stderr).toContain("Changed config file");
    expect(exit).toBe("");
    expect(read(loadedOptions())).toEqual(expected);
  });

  test("--retain-files writes the two options it needs where the file states neither", async () => {
    seed(FILEDROP);
    expect((await runSet(["--retain-files"])).exit).toBe("");
    expect(loadedOptions()).toMatchObject({
      retainFiles: true,
      locklessRendezvous: true,
      timestampInFilename: true,
    });
  });

  test("--connection-per-poll on an sftp configuration", async () => {
    seed(sftpConfig());
    expect((await runSet(["--connection-per-poll"])).exit).toBe("");
    expect(loadedOptions().connectionPerPoll).toBe(true);
  });

  test("a timeout on a webrtc configuration", async () => {
    seed(WEBRTC);
    expect((await runSet(["--peer-timeout", "20m"])).exit).toBe("");
    expect(loadedOptions().peerTimeoutMs).toBe(1_200_000);
  });

  test("the settings outside the connection block", async () => {
    seed(FILEDROP);
    const { exit } = await runSet([
      "--csv-delimiter",
      ";",
      "--include-matching-key",
      "include_own_columns=all",
      "retention_disposition=Filed with the records office",
      "authentication.token_max_age_days=90",
      "signing.mode=certificate",
      "--partner-fingerprint",
      PARTNER_FINGERPRINT,
      "--identity-file",
      IDENTITY_FILE,
    ]);
    expect(exit).toBe("");
    const spec = loaded();
    expect(spec).toMatchObject({
      csvDelimiter: ";",
      includeMatchingKey: true,
      includeOwnColumns: "all",
      retentionDisposition: "Filed with the records office",
      signing: {
        mode: "certificate",
        partnerFingerprint: PARTNER_FINGERPRINT,
        identityFile: IDENTITY_FILE,
      },
    });
    expect(spec.authentication.tokenMaxAgeDays).toBe(90);
  });

  test("signing.mode turned off and on again keeps the identity, the partner pin, and the replaced fingerprint", async () => {
    seed(
      `${WEBRTC}signing:\n  mode: certificate\n` +
        `  identity_file: ${IDENTITY_FILE}\n` +
        `  partner_fingerprint: ${PARTNER_FINGERPRINT}\n` +
        "  partner_predecessor:\n" +
        `    fingerprint: ${"P".repeat(42)}A\n` +
        "    replaced_on: 2026-12-14\n",
    );
    const held = {
      identityFile: IDENTITY_FILE,
      partnerFingerprint: PARTNER_FINGERPRINT,
      partnerPredecessor: {
        fingerprint: `${"P".repeat(42)}A`,
        replacedOn: "2026-12-14",
      },
    };
    expect((await runSet(["signing.mode=none"])).exit).toBe("");
    expect(loaded().signing).toEqual({ mode: "none", ...held });
    expect((await runSet(["signing.mode=certificate"])).exit).toBe("");
    expect(loaded().signing).toEqual({ mode: "certificate", ...held });
  });

  test("--no-include-matching-key writes false", async () => {
    seed(`${FILEDROP}include_matching_key: true\n`);
    expect((await runSet(["--no-include-matching-key"])).exit).toBe("");
    expect(loaded().includeMatchingKey).toBe(false);
  });
});

describe("--unset", () => {
  test("removes a flagged setting so its default applies, and the block it emptied", async () => {
    seed(
      FILEDROP.replace(
        "  path: /mnt/share/drop\n",
        "  path: /mnt/share/drop\n  options:\n    poll_interval_ms: 100\n",
      ),
    );
    const { exit, stderr } = await runSet(["--unset", "polling-frequency"]);
    expect(exit).toBe("");
    expect(stderr).toContain("(not set; the default applies)");
    expect(loaded().connection.options).toBeUndefined();
    expect(fs.readFileSync(configFile, "utf8")).not.toContain("options");
  });

  test("removes a setting with no flag by its key", async () => {
    seed(`${FILEDROP}retention_disposition: Filed\n`);
    expect((await runSet(["--unset", "retention_disposition"])).exit).toBe("");
    expect(loaded().retentionDisposition).toBeUndefined();
  });

  test("names the flag where it is given a flagged setting's key", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet([
      "--unset",
      "connection.options.poll_interval_ms",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("--unset takes polling-frequency");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });
});

describe("each refused category is refused by name, with nothing written", () => {
  test.each<[string, string[], string]>([
    [
      "a credential key",
      ["connection.server.password=hunter2"],
      "connection.server.password is a credential",
    ],
    [
      "a credential flag",
      ["--server-password", "hunter2"],
      "--server-password is a credential",
    ],
    [
      "a provision credential",
      ["connection.server.provision.auth.bearer=x"],
      "is a credential",
    ],
    [
      "a credential removal",
      ["--unset", "connection.server.private_key"],
      "is a credential",
    ],
    [
      "the shared secret",
      ["authentication.shared_secret=x"],
      "the shared secret and its expiry are kept in the key file",
    ],
    [
      "the secret's expiry",
      ["authentication.expires=2030-01-01T00:00:00Z"],
      "authentication.expires is not set in alcove.yaml",
    ],
    [
      "a linkage term",
      ["linkage_terms.deduplicate=true"],
      "linkage_terms.deduplicate is part of the terms",
    ],
    ["the metadata", ["--unset", "metadata"], "metadata is part of the terms"],
    [
      "the identity flag",
      ["--identity", "Agency A"],
      "--identity is part of the terms",
    ],
    [
      "the identity flag names its block",
      ["--identity", "Agency A"],
      "or give the linkage_terms block with --terms-file",
    ],
    [
      "a linkage term names its block",
      ["linkage_terms.deduplicate=true"],
      "or give the linkage_terms block with --terms-file",
    ],
    [
      "the metadata names its block",
      ["--unset", "metadata"],
      "or give the metadata block with --terms-file",
    ],
    [
      "the expected partner deduplicate setting",
      ["expected_partner_deduplicate=true"],
      "expected_partner_deduplicate is part of the terms you agree with your partner, which alcove config set does not change",
    ],
    [
      "a folder path",
      ["connection.path=/mnt/other"],
      "connection.path names a path",
    ],
    [
      "the outbound path flag",
      ["--outbound-path", "/mnt/out"],
      "--outbound-path names a path",
    ],
    [
      "the server path",
      ["connection.server.path=/x"],
      "connection.server.path names a path",
    ],
    [
      "the server host",
      ["connection.server.host=other.example.org"],
      "connection.server.host is not a setting alcove config set changes",
    ],
    [
      "a misspelled key",
      ["retention_dispositon=x"],
      "retention_dispositon is not a setting",
    ],
    [
      "an unset naming an inherited object property",
      ["--unset", "toString"],
      "toString is not a setting alcove config set changes",
    ],
    [
      "a flagged setting's key",
      ["connection.options.poll_interval_ms=100"],
      "is set with --polling-frequency",
    ],
  ])("%s", async (_name, args, says) => {
    seed(sftpConfig());
    const before = fs.readFileSync(configFile, "utf8");
    const { exit, stderr } = await runSet(args);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(says);
    expect(stderr).not.toContain("hunter2");
    expect(fs.readFileSync(configFile, "utf8")).toBe(before);
  });

  test("an argument that is not KEY=VALUE is refused without repeating it", async () => {
    seed(sftpConfig());
    const before = fs.readFileSync(configFile, "utf8");
    const { exit, stderr } = await runSet(["pasted-value"]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      "An argument you gave is not a KEY=VALUE setting. Give KEY=VALUE, such " +
        "as retention_disposition=TEXT, or a setting flag, such as " +
        "--polling-frequency 5s.",
    );
    expect(stderr).not.toContain("pasted-value");
    expect(fs.readFileSync(configFile, "utf8")).toBe(before);
  });

  test("an unknown flag is refused before the file is read", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet(["--sweep-exchange-files"]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("Unknown option --sweep-exchange-files");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });

  test("no setting at all is a usage error", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet([]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("was given no setting to change");
  });

  test("a setting given twice is a usage error", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet([
      "--polling-frequency",
      "5s",
      "--unset",
      "polling-frequency",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("polling-frequency is given more than once");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });
});

describe("the webrtc connection settings", () => {
  function connectionOf(): Record<string, unknown> {
    return loaded().connection as unknown as Record<string, unknown>;
  }

  test("connection.allowed_relays takes a comma-separated list, and an empty one", async () => {
    seed(WEBRTC);
    expect(
      (
        await runSet([
          "connection.allowed_relays=relay.example.org, backup.example.org:443",
        ])
      ).exit,
    ).toBe("");
    expect(connectionOf().allowedRelays).toEqual([
      "relay.example.org",
      "backup.example.org:443",
    ]);
    expect(fs.readFileSync(configFile, "utf8")).toContain(
      "  allowed_relays:\n    - relay.example.org\n",
    );
    expect((await runSet(["connection.allowed_relays="])).exit).toBe("");
    expect(connectionOf().allowedRelays).toEqual([]);
  });

  test("the same list writes nothing, and --unset removes it", async () => {
    seed(
      WEBRTC.replace(
        "  role: inviter\n",
        "  role: inviter\n  allowed_relays: [relay.example.org]\n",
      ),
    );
    const before = fs.readFileSync(configFile, "utf8");
    const same = await runSet(["connection.allowed_relays=relay.example.org"]);
    expect(same.exit).toBe("");
    expect(same.stderr).toContain("nothing was written");
    expect(fs.readFileSync(configFile, "utf8")).toBe(before);
    expect((await runSet(["--unset", "connection.allowed_relays"])).exit).toBe(
      "",
    );
    expect(connectionOf().allowedRelays).toBeUndefined();
  });

  test("an entry the schema refuses is refused, naming the setting, with nothing written", async () => {
    seed(WEBRTC);
    const { exit, stderr } = await runSet([
      "connection.allowed_relays=turn:relay.example.org",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("allowed_relays");
    expect(fs.readFileSync(configFile, "utf8")).toBe(WEBRTC);
  });

  test("connection.server.secure takes true or false", async () => {
    seed(WEBRTC.replace("    secure: false\n", ""));
    expect((await runSet(["connection.server.secure=false"])).exit).toBe("");
    expect((connectionOf().server as Record<string, unknown>).secure).toBe(
      false,
    );
    const { exit, stderr } = await runSet(["connection.server.secure=no"]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("connection.server.secure takes true or false");
  });

  test.each([
    "connection.allowed_relays=relay.example.org",
    "connection.server.secure=false",
  ])("%s is refused on a shared-folder configuration", async (setting) => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet([setting]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("applies only to webrtc");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });
});

describe("the channel gate", () => {
  test("a shared-folder setting is refused on a webrtc configuration, naming the channel", async () => {
    seed(WEBRTC);
    const { exit, stderr } = await runSet(["--polling-frequency", "5s"]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("uses the webrtc channel");
    expect(stderr).toContain(
      "--polling-frequency applies only to sftp and filedrop",
    );
    expect(fs.readFileSync(configFile, "utf8")).toBe(WEBRTC);
  });

  test("--connection-per-poll is refused on a filedrop configuration", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet(["--connection-per-poll"]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("applies only to sftp");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });
});

/** Write the template `alcove init` writes for `channel` to {@link configFile}. */
async function runInit(channel: "sftp" | "filedrop"): Promise<void> {
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  try {
    await buildCli([
      "init",
      "--channel",
      channel,
      "--config-file",
      configFile,
      "--identity",
      "Test Party",
    ]).parseAsync();
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
  }
}

describe("on the configuration alcove init writes", () => {
  test.each(["sftp", "filedrop"] as const)(
    "--retain-files on a %s template sets the two options it needs, and the result loads",
    async (channel) => {
      await runInit(channel);
      expect(fs.readFileSync(configFile, "utf8")).toMatch(
        /^ {4}lockless_rendezvous: false$/m,
      );
      const { exit, stderr } = await runSet(["--retain-files"]);
      expect(exit).toBe("");
      expect(stderr).toContain("Changed config file");
      const written = fs.readFileSync(configFile, "utf8");
      for (const setting of [
        "retain_files",
        "lockless_rendezvous",
        "timestamp_in_filename",
      ])
        expect(written).toMatch(new RegExp(`^ {4}${setting}: true$`, "m"));
      expect(() =>
        parseExchangeSpec(YAML.parse(written) as unknown),
      ).not.toThrow();
    },
  );

  test("--retain-files beside --no-lockless-rendezvous is still refused, and the file is unchanged", async () => {
    await runInit("filedrop");
    const before = fs.readFileSync(configFile, "utf8");
    const { exit, stderr } = await runSet([
      "--retain-files",
      "--no-lockless-rendezvous",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("retain_files requires lockless_rendezvous");
    expect(fs.readFileSync(configFile, "utf8")).toBe(before);
  });

  test("--retain-files leaves an option the file states true, and names only what it changed", async () => {
    await runInit("filedrop");
    expect((await runSet(["--timestamp-in-filename"])).exit).toBe("");
    const { exit, stderr } = await runSet(["--retain-files"]);
    expect(exit).toBe("");
    expect(stderr).toContain("lockless_rendezvous");
    expect(stderr).not.toContain("timestamp_in_filename");
  });
});

describe("the write", () => {
  test("keeps the file's comments and every line it does not change", async () => {
    const text = sftpConfig();
    seed(text);
    expect((await runSet(["--polling-frequency", "30s"])).exit).toBe("");
    const written = fs.readFileSync(configFile, "utf8");
    expect(written).toContain("# the wake call's token");
    const provisionBlock = (source: string) => {
      const end = "# the wake call's token\n";
      return source.slice(
        source.indexOf("    provision:"),
        source.indexOf(end) + end.length,
      );
    };
    expect(provisionBlock(written)).toBe(provisionBlock(text));
    expect(written).toContain("poll_interval_ms: 30000");
  });

  test("keeps a comment at the top and one on a line it does not change", async () => {
    seed(FILEDROP);
    expect((await runSet(["--peer-timeout", "5m"])).exit).toBe("");
    const written = fs.readFileSync(configFile, "utf8");
    expect(written).toContain("# Agency A's exchange with Agency B\n");
    expect(written).toContain(
      "channel: filedrop # the folder both agencies mount\n",
    );
  });

  test("writes nothing where the file already states the value", async () => {
    const text = FILEDROP.replace(
      "  path: /mnt/share/drop\n",
      "  path: /mnt/share/drop\n  options:\n    poll_interval_ms: 5000\n",
    );
    seed(text);
    fs.chmodSync(configFile, 0o644);
    const { exit, stderr } = await runSet(["--polling-frequency", "5s"]);
    expect(exit).toBe("");
    expect(stderr).toContain(
      "already states these settings; nothing was written",
    );
    expect(fs.readFileSync(configFile, "utf8")).toBe(text);
    if (process.platform !== "win32")
      expect(fs.statSync(configFile).mode & 0o777).toBe(0o644);
  });

  test.skipIf(process.platform === "win32")(
    "keeps the file's permission bits",
    async () => {
      seed(FILEDROP);
      fs.chmodSync(configFile, 0o644);
      expect((await runSet(["--peer-timeout", "5m"])).exit).toBe("");
      expect(fs.statSync(configFile).mode & 0o777).toBe(0o644);
    },
  );

  test.skipIf(process.platform === "win32")(
    "writes through a linked file, keeping the link and the linked file's mode",
    async () => {
      const managed = path.join(dir, "managed");
      fs.mkdirSync(managed);
      const target = path.join(managed, "alcove.yaml");
      fs.writeFileSync(target, FILEDROP);
      fs.chmodSync(target, 0o640);
      fs.symlinkSync(target, configFile);
      expect((await runSet(["--peer-timeout", "5m"])).exit).toBe("");
      expect(fs.lstatSync(configFile).isSymbolicLink()).toBe(true);
      expect(fs.statSync(target).mode & 0o777).toBe(0o640);
      expect(loadedOptions().peerTimeoutMs).toBe(300000);
    },
  );

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "declines a file it may not write, naming it, and leaves it unchanged (skipped as root)",
    async () => {
      seed(FILEDROP);
      fs.chmodSync(configFile, 0o444);
      const { exit, stderr } = await runSet(["--peer-timeout", "5m"]);
      expect(exit).toBe("exit:64");
      expect(stderr).toContain(
        `config file ${configFile} could not be written (EACCES)`,
      );
      expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
    },
  );

  test("writes nothing where the edited file would not load", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet([
      "--retain-files",
      "--no-lockless-rendezvous",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      "was left unchanged: with these settings it would not load",
    );
    expect(stderr).toContain("retain_files requires lockless_rendezvous");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });

  test("--retain-files does not undo an --unset of a setting it needs", async () => {
    seed(FILEDROP);
    expect((await runSet(["--lockless-rendezvous"])).exit).toBe("");
    const before = fs.readFileSync(configFile, "utf8");
    const { exit, stderr } = await runSet([
      "--retain-files",
      "--unset",
      "lockless-rendezvous",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("retain_files requires lockless_rendezvous");
    expect(fs.readFileSync(configFile, "utf8")).toBe(before);
  });

  test("writes nothing for a value the schema refuses, naming the setting", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet(["signing.mode=sometimes"]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("signing.mode");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });

  test("refuses a file that does not load before any edit", async () => {
    const broken = `${FILEDROP}unknown_setting: 1\n`;
    seed(broken);
    const { exit, stderr } = await runSet(["--peer-timeout", "5m"]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("does not load");
    expect(fs.readFileSync(configFile, "utf8")).toBe(broken);
  });
});

describe("signing.identity_file", () => {
  test("is written where the file names none", async () => {
    seed(`${FILEDROP}signing:\n  mode: certificate\n`);
    expect((await runSet(["--identity-file", IDENTITY_FILE])).exit).toBe("");
    expect(loaded().signing?.identityFile).toBe(IDENTITY_FILE);
  });

  describe("in place of the file the configuration names", () => {
    const PIN_BROKEN =
      "refuses your signed exchanges until they check your new fingerprint " +
      "with you and trust it on their side with alcove config set " +
      "--partner-fingerprint, or accept a new";

    /** A configuration naming `stated` as its signing identity file. */
    function seedNaming(stated: string): string {
      const text = `${FILEDROP}signing:\n  mode: certificate\n  identity_file: '${stated}'\n`;
      seed(text);
      return text;
    }

    /** A new identity saved at `file`, with its fingerprint. */
    async function identityAt(
      file: string,
      identity?: SigningIdentity,
    ): Promise<string> {
      const saved = identity ?? (await generateSigningIdentity("Test Party"));
      saveSigningIdentity(file, saved);
      return computeCertificateFingerprint(saved.certificate);
    }

    test("the same identity at another path is written with no notice", async () => {
      const old = path.join(dir, "old.json");
      const moved = path.join(dir, "moved.json");
      await identityAt(old);
      fs.copyFileSync(old, moved);
      seedNaming(old);
      const { exit, stderr } = await runSet(["--identity-file", moved]);
      expect(exit).toBe("");
      expect(loaded().signing?.identityFile).toBe(moved);
      expect(stderr).not.toContain(PIN_BROKEN);
    });

    test("an identity that succeeds the one named before is written with no notice", async () => {
      const before = await generateSigningIdentity("Test Party", {
        format: "v1",
      });
      const current = await generateSigningIdentity("Test Party", {
        format: "v2",
      });
      const old = path.join(dir, "old.json");
      const upgraded = path.join(dir, "upgraded.json");
      await identityAt(old, before);
      fs.writeFileSync(
        upgraded,
        serializeSigningIdentity({
          ...current,
          succession: await createSuccessionStatement(
            await signingKeyHandleFromIdentity(before),
            current.certificate,
          ),
        }),
        { mode: 0o600 },
      );
      seedNaming(old);
      const { exit, stderr } = await runSet(["--identity-file", upgraded]);
      expect(exit).toBe("");
      expect(loaded().signing?.identityFile).toBe(upgraded);
      expect(stderr).not.toContain(PIN_BROKEN);
    });

    test("a different identity is written with a notice naming both fingerprints", async () => {
      const old = path.join(dir, "old.json");
      const other = path.join(dir, "other.json");
      const oldFingerprint = await identityAt(old);
      const newFingerprint = await identityAt(other);
      seedNaming(old);
      const { exit, stderr } = await runSet(["--identity-file", other]);
      expect(exit).toBe("");
      expect(loaded().signing?.identityFile).toBe(other);
      expect(stderr).toContain(
        `signing.identity_file now names ${other}, a different signing ` +
          `identity from the one at ${old}: its fingerprint is ` +
          `${newFingerprint}, not ${oldFingerprint}. A partner who pinned ` +
          `${oldFingerprint} ${PIN_BROKEN} invitation you create with ` +
          "alcove invite.",
      );
      expect(stderr).not.toContain("linkage_terms.identity");
    });

    test("an identity bound to a name other than linkage_terms.identity is written with a warning", async () => {
      const old = path.join(dir, "old.json");
      const other = path.join(dir, "other.json");
      await identityAt(old);
      await identityAt(other, await generateSigningIdentity("Agency B"));
      seedNaming(old);
      const { exit, stderr } = await runSet(["--identity-file", other]);
      expect(exit).toBe("");
      expect(loaded().signing?.identityFile).toBe(other);
      expect(stderr).toContain(
        'the signing identity is bound to "Agency B", which differs from ' +
          'linkage_terms.identity "Test Party" in the config. Your partner ' +
          "verifies a receipt against the identity in the agreed terms, so " +
          "they will reject a receipt signed under this certificate, and an " +
          "exchange configured this way is refused before it runs. Set " +
          "linkage_terms.identity to the name the identity is bound to, or " +
          "create a new identity",
      );
    });

    test("an identity bound to another name is written with the warning where the file named none", async () => {
      const other = path.join(dir, "other.json");
      await identityAt(other, await generateSigningIdentity("Agency B"));
      seed(`${FILEDROP}signing:\n  mode: certificate\n`);
      const { exit, stderr } = await runSet(["--identity-file", other]);
      expect(exit).toBe("");
      expect(loaded().signing?.identityFile).toBe(other);
      expect(stderr).toContain(
        'the signing identity is bound to "Agency B", which differs from ' +
          'linkage_terms.identity "Test Party"',
      );
      expect(stderr).not.toContain(PIN_BROKEN);
    });

    test("an identity named before that is not there is replaced with the notice", async () => {
      const old = path.join(dir, "gone.json");
      const other = path.join(dir, "other.json");
      const newFingerprint = await identityAt(other);
      seedNaming(old);
      const { exit, stderr } = await runSet(["--identity-file", other]);
      expect(exit).toBe("");
      expect(loaded().signing?.identityFile).toBe(other);
      expect(stderr).toContain(
        `signing.identity_file now names ${other}, fingerprint ` +
          `${newFingerprint}. The identity it named before, at ${old}, is ` +
          "not there, so the two cannot be shown to be the same identity. " +
          "A partner who pinned the fingerprint of the identity it named " +
          `before ${PIN_BROKEN}`,
      );
    });

    test("an identity named before that does not load is replaced with the notice", async () => {
      const old = path.join(dir, "broken.json");
      const other = path.join(dir, "other.json");
      fs.writeFileSync(old, "not an identity\n", { mode: 0o600 });
      await identityAt(other);
      seedNaming(old);
      const { exit, stderr } = await runSet(["--identity-file", other]);
      expect(exit).toBe("");
      expect(loaded().signing?.identityFile).toBe(other);
      expect(stderr).toContain(
        `The identity it named before, at ${old}, could not be read (`,
      );
      expect(stderr).toContain(PIN_BROKEN);
    });

    test.each([
      [
        "malformed",
        (file: string) =>
          fs.writeFileSync(file, "not an identity\n", { mode: 0o600 }),
      ],
      ["unreadable", (file: string) => fs.mkdirSync(file)],
    ])(
      "a %s file at the new path is refused with the load's message, the file unchanged",
      async (_case, write) => {
        const old = path.join(dir, "old.json");
        const other = path.join(dir, "other.json");
        await identityAt(old);
        write(other);
        const text = seedNaming(old);
        const { exit, stderr } = await runSet(["--identity-file", other]);
        expect(exit).toBe("exit:64");
        expect(stderr).toContain(`signing identity at ${other} `);
        expect(fs.readFileSync(configFile, "utf8")).toBe(text);
      },
    );

    test.each([
      [
        "a stray member named with the private scalar",
        (document: Record<string, unknown>, scalar: string) => ({
          ...document,
          [scalar]: true,
        }),
        "has a member the identity format does not define",
      ],
      [
        "the private scalar as the curve",
        (document: Record<string, unknown>, scalar: string) => ({
          ...document,
          privateKey: {
            ...(document["privateKey"] as Record<string, unknown>),
            crv: scalar,
          },
        }),
        "privateKey.crv: Invalid input",
      ],
    ])(
      "a malformed file holding %s is refused without a window of that scalar in its output",
      async (_case, damage, says) => {
        const old = path.join(dir, "old.json");
        const other = path.join(dir, "other.json");
        await identityAt(old);
        const identity = await generateSigningIdentity("Test Party", {
          format: "v2",
        });
        const scalar = identity.privateKey.d;
        fs.writeFileSync(
          other,
          JSON.stringify(
            damage(JSON.parse(serializeSigningIdentity(identity)), scalar),
          ),
          { mode: 0o600 },
        );
        const text = seedNaming(old);
        const { exit, stderr } = await runSet(["--identity-file", other]);
        expect(exit).toBe("exit:64");
        expect(stderr).toContain(`signing identity at ${other} `);
        expect(stderr).toContain(says);
        for (let start = 0; start + 12 <= scalar.length; start += 1)
          expect(stderr).not.toContain(scalar.slice(start, start + 12));
        expect(fs.readFileSync(configFile, "utf8")).toBe(text);
      },
    );

    test("a new path with no file is refused with the command that makes one", async () => {
      const old = path.join(dir, "old.json");
      const missing = path.join(dir, "missing.json");
      await identityAt(old);
      const text = seedNaming(old);
      const { exit, stderr } = await runSet(["--identity-file", missing]);
      expect(exit).toBe("exit:64");
      expect(stderr).toContain(
        `no signing identity file is at ${missing}, the path ` +
          "--identity-file names, so nothing was written. Create one there " +
          "with the command below, then run this command again.\n" +
          `  alcove identity fingerprint --identity-file=${pathAsShellWord(missing)} ` +
          `--config-file=${pathAsShellWord(configFile)}`,
      );
      expect(fs.readFileSync(configFile, "utf8")).toBe(text);
    });

    describe("removed with --unset identity-file", () => {
      beforeEach(() => {
        vi.stubEnv("ALCOVE_SIGNING_DIR", "");
        vi.stubEnv("XDG_CONFIG_HOME", path.join(dir, "xdg"));
        vi.stubEnv("LOCALAPPDATA", path.join(dir, "local"));
      });

      afterEach(() => {
        vi.unstubAllEnvs();
      });

      test("leaving the same identity beside the configuration, with no notice", async () => {
        const old = path.join(dir, "old.json");
        await identityAt(old);
        fs.copyFileSync(old, path.join(dir, ".alcove-signing-identity.json"));
        seedNaming(old);
        const { exit, stderr } = await runSet(["--unset", "identity-file"]);
        expect(exit).toBe("");
        expect(loaded().signing?.identityFile).toBeUndefined();
        expect(stderr).not.toContain(PIN_BROKEN);
      });

      test("leaving no identity at the default location, with the notice", async () => {
        const old = path.join(dir, "old.json");
        const oldFingerprint = await identityAt(old);
        seedNaming(old);
        const { exit, stderr } = await runSet(["--unset", "identity-file"]);
        expect(exit).toBe("");
        expect(loaded().signing?.identityFile).toBeUndefined();
        expect(stderr).toContain(
          "the configuration names no signing identity file, so a signed " +
            "exchange uses the identity at ",
        );
        expect(stderr).toContain("where there is no signing identity yet.");
        expect(stderr).toContain(
          `A partner who pinned ${oldFingerprint} ${PIN_BROKEN}`,
        );
      });
    });
  });

  test("the value the file names is no change", async () => {
    const text = `${FILEDROP}signing:\n  mode: certificate\n  identity_file: ${OURS_FILE}\n`;
    seed(text);
    const { exit, stderr } = await runSet(["--identity-file", OURS_FILE]);
    expect(exit).toBe("");
    expect(stderr).toContain("nothing was written");
  });

  test("signingIdentityEdits writes what --identity-file with signing.mode=certificate writes", async () => {
    const text = `${FILEDROP}signing:\n  mode: none\n  partner_fingerprint: ${PARTNER_FINGERPRINT}\n`;
    seed(text);
    await runSet([
      "--identity-file",
      IDENTITY_FILE,
      "signing.mode=certificate",
    ]);
    const fromCommand = fs.readFileSync(configFile, "utf8");
    seed(text);
    persistOwnSettings(configFile, () =>
      signingIdentityEdits(configFile, IDENTITY_FILE),
    );
    expect(fs.readFileSync(configFile, "utf8")).toBe(fromCommand);
    expect(loaded().signing).toMatchObject({
      mode: "certificate",
      identityFile: IDENTITY_FILE,
    });
  });

  /** The `signing.identity_file` `--identity-file given` writes, run from `from`. */
  async function identityFileWrittenFrom(
    from: string,
    given: string,
  ): Promise<string> {
    seed(`${FILEDROP}signing:\n  mode: certificate\n`);
    const previous = process.cwd();
    process.chdir(from);
    try {
      expect((await runSet(["--identity-file", given])).exit).toBe("");
    } finally {
      process.chdir(previous);
    }
    return (
      YAML.parse(fs.readFileSync(configFile, "utf8")) as {
        signing: { identity_file: string };
      }
    ).signing.identity_file;
  }

  test("a relative path inside the file's folder given from another folder is written relative to the file's folder", async () => {
    dir = fs.realpathSync(dir);
    configFile = path.join(dir, "alcove.yaml");
    const given = path.join(path.basename(dir), "keys", "identity.json");
    expect(await identityFileWrittenFrom(path.dirname(dir), given)).toBe(
      "keys/identity.json",
    );
    expect(loaded().signing?.identityFile).toBe(
      path.join(dir, "keys", "identity.json"),
    );
  });

  test("a relative path with .. inside the file's folder given from another folder is written relative to it", async () => {
    dir = fs.realpathSync(dir);
    configFile = path.join(dir, "alcove.yaml");
    const below = path.join(dir, "below");
    fs.mkdirSync(below);
    expect(await identityFileWrittenFrom(below, "../keys/identity.json")).toBe(
      "keys/identity.json",
    );
    expect(loaded().signing?.identityFile).toBe(
      path.join(dir, "keys", "identity.json"),
    );
  });

  test("a path to a file inside a configuration folder named with .., given from a sibling folder, is written relative and read from any folder", async () => {
    dir = fs.realpathSync(dir);
    const folder = path.join(dir, "cfg");
    const sibling = path.join(dir, "other");
    fs.mkdirSync(path.join(folder, "sub"), { recursive: true });
    fs.mkdirSync(sibling);
    fs.writeFileSync(path.join(folder, "sub", "id.json"), "{}");
    configFile = path.join(folder, "alcove.yaml");
    seed(`${FILEDROP}signing:\n  mode: certificate\n`);
    const absolute = configFile;
    configFile = "../cfg/alcove.yaml";
    const previous = process.cwd();
    process.chdir(sibling);
    try {
      const { exit, stderr } = await runSet([
        "--identity-file",
        "../cfg/sub/id.json",
      ]);
      expect(exit).toBe("");
      expect(stderr).not.toContain("is saved as");
    } finally {
      process.chdir(previous);
      configFile = absolute;
    }
    expect(
      (
        YAML.parse(fs.readFileSync(configFile, "utf8")) as {
          signing: { identity_file: string };
        }
      ).signing.identity_file,
    ).toBe("sub/id.json");
    for (const from of [dir, sibling, folder]) {
      process.chdir(from);
      try {
        expect(loaded().signing?.identityFile).toBe(
          path.join(folder, "sub", "id.json"),
        );
      } finally {
        process.chdir(previous);
      }
    }
  });

  test("a relative path to a file outside the folder, given from the folder, is written absolute and warned of once", async () => {
    dir = fs.realpathSync(dir);
    const folder = path.join(dir, "cfg");
    fs.mkdirSync(folder);
    fs.mkdirSync(path.join(dir, "elsewhere"));
    fs.writeFileSync(path.join(dir, "elsewhere", "id.json"), "{}");
    configFile = path.join(folder, "alcove.yaml");
    const stderr = await setIdentityFileFrom(folder, "../elsewhere/id.json");
    const saved = `${folder}${path.sep}../elsewhere/id.json`;
    expect(
      (
        YAML.parse(fs.readFileSync(configFile, "utf8")) as {
          signing: { identity_file: string };
        }
      ).signing.identity_file,
    ).toBe(saved);
    const warning =
      `signing.identity_file in ${configFile} is saved as ${saved}, ` +
      "because the file is outside the configuration's folder.";
    expect(stderr.split(warning)).toHaveLength(2);
  });

  test("a path with .. to a file inside the folder, given from a sibling folder, keeps the operator's words and reads the file from a third folder", async () => {
    dir = fs.realpathSync(dir);
    const folder = path.join(dir, "cfg");
    const sibling = path.join(dir, "other");
    const third = path.join(dir, "third");
    fs.mkdirSync(path.join(folder, "a", "b"), { recursive: true });
    fs.mkdirSync(sibling);
    fs.mkdirSync(third);
    fs.writeFileSync(path.join(folder, "a", "c"), "the identity");
    configFile = path.join(folder, "alcove.yaml");
    const stderr = await setIdentityFileFrom(sibling, "../cfg/a/b/../c");
    expect(stderr).not.toContain("is saved as");
    expect(
      (
        YAML.parse(fs.readFileSync(configFile, "utf8")) as {
          signing: { identity_file: string };
        }
      ).signing.identity_file,
    ).toBe("a/b/../c");
    const previous = process.cwd();
    process.chdir(third);
    try {
      const identityFile = loaded().signing?.identityFile;
      expect(identityFile).toBeDefined();
      expect(fs.readFileSync(identityFile ?? "", "utf8")).toBe("the identity");
    } finally {
      process.chdir(previous);
    }
  });

  test("a path naming the file the configuration states, in another spelling, is no change", async () => {
    const text = `${FILEDROP}signing:\n  mode: certificate\n  identity_file: id.json\n`;
    seed(text);
    fs.writeFileSync(path.join(dir, "id.json"), "{}");
    const { exit, stderr } = await runSet([
      "--identity-file",
      path.join(dir, "id.json"),
    ]);
    expect(exit).toBe("");
    expect(stderr).toContain("nothing was written");
    expect(fs.readFileSync(configFile, "utf8")).toBe(text);
  });

  /** `alcove config set args` run from the configuration's folder. */
  async function runSetInFolder(
    args: readonly string[],
  ): Promise<{ exit: string; stderr: string }> {
    dir = fs.realpathSync(dir);
    configFile = path.join(dir, "alcove.yaml");
    const previous = process.cwd();
    process.chdir(dir);
    try {
      return await runSet(args);
    } finally {
      process.chdir(previous);
    }
  }

  test.skipIf(process.platform === "win32")(
    "a signing identity path in a Windows drive path form is refused, naming the flag and the path as given, with the file unchanged",
    async () => {
      const text = `${FILEDROP}signing:\n  mode: certificate\n`;
      seed(text);
      const { exit, stderr } = await runSetInFolder([
        "--identity-file",
        "C:\\data\\id.json",
      ]);
      expect(exit).toBe("exit:64");
      expect(stderr).toContain("--identity-file is C:\\data\\id.json, ");
      expect(stderr).toContain(
        "Write the path where this system sees the file",
      );
      expect(stderr).toContain("Nothing was written.");
      expect(fs.readFileSync(configFile, "utf8")).toBe(text);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a signing identity path typed in the folder in a Windows drive form is saved with ./ in front, and read back as the file of that name",
    async () => {
      seed(`${FILEDROP}signing:\n  mode: certificate\n`);
      const { exit } = await runSetInFolder(["--identity-file", "C:id.json"]);
      expect(exit).toBe("");
      expect(
        (
          YAML.parse(fs.readFileSync(configFile, "utf8")) as {
            signing: { identity_file: string };
          }
        ).signing.identity_file,
      ).toBe("./C:id.json");
      expect(loaded().signing?.identityFile).toBe(path.join(dir, "C:id.json"));
    },
  );

  test.skipIf(process.platform === "win32")(
    "./C:id.json, which names a file of that name, is saved and read back",
    async () => {
      seed(`${FILEDROP}signing:\n  mode: certificate\n`);
      const { exit } = await runSetInFolder(["--identity-file", "./C:id.json"]);
      expect(exit).toBe("");
      expect(loaded().signing?.identityFile).toBe(path.join(dir, "C:id.json"));
    },
  );

  test.skipIf(process.platform === "win32")(
    "a file named C:id.json inside the folder is saved as ./C:id.json from outside the folder, and read back",
    async () => {
      dir = fs.realpathSync(dir);
      configFile = path.join(dir, "alcove.yaml");
      await setIdentityFileFrom(
        path.dirname(dir),
        `${path.basename(dir)}/C:id.json`,
      );
      expect(
        (
          YAML.parse(fs.readFileSync(configFile, "utf8")) as {
            signing: { identity_file: string };
          }
        ).signing.identity_file,
      ).toBe("./C:id.json");
      expect(loaded().signing?.identityFile).toBe(path.join(dir, "C:id.json"));
    },
  );

  test.skipIf(process.platform === "win32")(
    "a service account token reference typed in the folder in a Windows drive form is saved as @./C:token",
    async () => {
      seed(FILEDROP);
      const { exit } = await runSetInFolder([
        "--vault-address",
        "https://vault.example.org",
        "--vault-mount",
        "secret",
        "--vault-path",
        "alcove/a",
        "--vault-role",
        "alcove",
        "--vault-service-account-token",
        "@C:token",
      ]);
      expect(exit).toBe("");
      expect(fs.readFileSync(configFile, "utf8")).toContain("@./C:token");
    },
  );

  /** `alcove config set --identity-file given` run from `from`, with its stderr. */
  async function setIdentityFileFrom(
    from: string,
    given: string,
  ): Promise<string> {
    seed(`${FILEDROP}signing:\n  mode: certificate\n`);
    const previous = process.cwd();
    process.chdir(from);
    try {
      const { exit, stderr } = await runSet(["--identity-file", given]);
      expect(exit).toBe("");
      return stderr;
    } finally {
      process.chdir(previous);
    }
  }

  test("a path saved absolute because its file is outside the folder is warned of once", async () => {
    dir = fs.realpathSync(dir);
    configFile = path.join(dir, "alcove.yaml");
    const below = path.join(dir, "below");
    const other = `${dir}-other`;
    fs.mkdirSync(below);
    fs.mkdirSync(other);
    try {
      const given = `../../${path.basename(dir)}-other/id.json`;
      const stderr = await setIdentityFileFrom(below, given);
      const saved = `${below}${path.sep}${given}`;
      expect(
        (
          YAML.parse(fs.readFileSync(configFile, "utf8")) as {
            signing: { identity_file: string };
          }
        ).signing.identity_file,
      ).toBe(saved);
      const warning =
        `signing.identity_file in ${configFile} is saved as ${saved}, ` +
        "because the file is outside the configuration's folder. It will " +
        "not be found if the configuration is used on another machine or " +
        "mounted in a container. Moving the file into the folder keeps the " +
        "configuration portable.";
      expect(stderr.split(warning)).toHaveLength(2);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  test("a path saved for a file inside the folder is not warned of", async () => {
    dir = fs.realpathSync(dir);
    configFile = path.join(dir, "alcove.yaml");
    const below = path.join(dir, "below");
    fs.mkdirSync(below);
    const fromBelow = await setIdentityFileFrom(below, "../keys/identity.json");
    expect(fromBelow).toContain("  signing.identity_file: (not set) -> ");
    expect(fromBelow).not.toContain("is saved as");
    const fromAbove = await setIdentityFileFrom(
      path.dirname(dir),
      path.join(path.basename(dir), "keys", "identity.json"),
    );
    expect(fromAbove).toContain("  signing.identity_file: (not set) -> ");
    expect(fromAbove).not.toContain("is saved as");
  });

  test("a path typed in the folder that leaves it and comes back in by its name is kept and warned of once", async () => {
    dir = fs.realpathSync(dir);
    const folder = path.join(dir, "cfg");
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "id.json"), "{}");
    configFile = path.join(folder, "alcove.yaml");
    const stderr = await setIdentityFileFrom(folder, "../cfg/id.json");
    expect(
      (
        YAML.parse(fs.readFileSync(configFile, "utf8")) as {
          signing: { identity_file: string };
        }
      ).signing.identity_file,
    ).toBe("../cfg/id.json");
    const warning =
      `signing.identity_file in ${configFile} is saved as ../cfg/id.json, ` +
      "which leaves the configuration's folder and comes back in by the " +
      "folder's name. It will not be found if the folder is renamed or " +
      "mounted under another name.";
    expect(stderr.split(warning)).toHaveLength(2);
    expect(stderr).not.toContain("because the file is outside");
  });

  test("a path typed in the folder that stays in it is not warned of", async () => {
    dir = fs.realpathSync(dir);
    const folder = path.join(dir, "cfg");
    fs.mkdirSync(path.join(folder, "sub"), { recursive: true });
    configFile = path.join(folder, "alcove.yaml");
    for (const given of ["id.json", "sub/id.json"])
      expect(await setIdentityFileFrom(folder, given)).not.toContain(
        "is saved as",
      );
  });
});

describe("a ~/ path with a .. through a linked folder", () => {
  /** The fingerprint `alcove identity fingerprint args` prints. */
  async function fingerprintOf(args: readonly string[]): Promise<string> {
    const printed: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
      printed.push(parts.map(String).join(" "));
    });
    const exitSpy = captureProcessExit();
    const stdio = captureStdio();
    try {
      await buildCli(["identity", "fingerprint", ...args]).parseAsync();
    } finally {
      stdio.restore();
      exitSpy.mockRestore();
    }
    return [...printed, ...stdio.stdoutWrites].join("").trim();
  }

  test("names one file on the command line and in the configuration, so a config set and a run use one identity", async () => {
    const home = fs.realpathSync(dir);
    const target = path.join(home, "deep", "inner");
    const link = path.join(home, "lnk");
    fs.mkdirSync(target, { recursive: true });
    fs.symlinkSync(target, link);
    const opened = parentThroughLink(link, target);
    const other = opened === home ? path.join(home, "deep") : home;
    const previousHome = process.env["HOME"];
    const previousProfile = process.env["USERPROFILE"];
    process.env["HOME"] = home;
    process.env["USERPROFILE"] = home;
    try {
      const minted = await fingerprintOf([
        "--identity",
        "Party A",
        "--identity-file",
        "~/lnk/../id.json",
      ]);
      expect(minted).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(fs.existsSync(path.join(opened, "id.json"))).toBe(true);
      expect(fs.existsSync(path.join(other, "id.json"))).toBe(false);
      seed(FILEDROP);
      expect(
        (
          await runSet([
            "--identity-file",
            "~/lnk/../id.json",
            "signing.mode=certificate",
          ])
        ).exit,
      ).toBe("");
      expect(loaded().signing?.identityFile).toBe(
        opened === home
          ? path.join(dir, "id.json")
          : `${dir}${path.sep}lnk/../id.json`,
      );
      expect(await fingerprintOf(["--config-file", configFile])).toBe(minted);
      expect(fs.existsSync(path.join(other, "id.json"))).toBe(false);
    } finally {
      if (previousHome === undefined) delete process.env["HOME"];
      else process.env["HOME"] = previousHome;
      if (previousProfile === undefined) delete process.env["USERPROFILE"];
      else process.env["USERPROFILE"] = previousProfile;
    }
  });
});

describe("a YAML anchor or alias on the edited key's path", () => {
  const OTHER_FINGERPRINT = `${"A".repeat(42)}A`;

  /** The 1-based line of `text` that contains `fragment`. */
  function lineOf(text: string, fragment: string): number {
    return text.split("\n").findIndex((line) => line.includes(fragment)) + 1;
  }

  /** {@link FILEDROP} with `retention_disposition: &shared <value>` ahead of the terms. */
  function anchoredDisposition(value: string, rest: string): string {
    return FILEDROP.replace(
      "linkage_terms:\n",
      `retention_disposition: &shared ${value}\nlinkage_terms:\n`,
    ).concat(rest);
  }

  /** {@link FILEDROP} with `signing: *s`, the block anchored under `about`. */
  function aliasedSigning(): string {
    return (
      `${FILEDROP}about:\n  saved: &s\n    mode: certificate\n` +
      `    identity_file: ${OURS_FILE}\n` +
      `    partner_fingerprint: ${PARTNER_FINGERPRINT}\n` +
      "signing: *s\n"
    );
  }

  async function expectRefused(
    args: readonly string[],
    label: string,
    line: number,
  ): Promise<void> {
    const text = fs.readFileSync(configFile, "utf8");
    const { exit, stderr } = await runSet(args);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      `uses a YAML anchor, alias, or merge key for ${label} at line ` +
        `${line}, so alcove config set does not change it. ` +
        "Edit that line by hand.",
    );
    expect(fs.readFileSync(configFile, "utf8")).toBe(text);
  }

  describe("an anchored setting aliased by another key is refused, set or unset", () => {
    test.each<[string, string, string[], string[], string]>([
      [
        "linkage_terms aliasing retain_files",
        FILEDROP.replace(
          "  path: /mnt/share/drop\n",
          "  path: /mnt/share/drop\n  options:\n    retain_files: &flag false\n",
        )
          .replace("share_with_partner: false", "share_with_partner: *flag")
          .replace("deduplicate: false", "deduplicate: *flag"),
        ["--retain-files"],
        ["--unset", "retain-files"],
        "--retain-files",
      ],
      [
        "linkage_terms.identity",
        FILEDROP.replace(
          "linkage_terms:\n",
          "retention_disposition: &shared Test Party\nlinkage_terms:\n",
        ).replace("identity: Test Party", "identity: *shared"),
        ["retention_disposition=Records office"],
        ["--unset", "retention_disposition"],
        "retention_disposition",
      ],
      [
        "signing.identity_file",
        anchoredDisposition(
          OURS_FILE,
          "signing:\n  mode: certificate\n  identity_file: *shared\n",
        ),
        [`retention_disposition=${OTHER_FILE}`],
        ["--unset", "retention_disposition"],
        "retention_disposition",
      ],
      [
        "signing.partner_fingerprint",
        anchoredDisposition(
          PARTNER_FINGERPRINT,
          "signing:\n  mode: certificate\n  partner_fingerprint: *shared\n",
        ),
        [`retention_disposition=${OTHER_FINGERPRINT}`],
        ["--unset", "retention_disposition"],
        "retention_disposition",
      ],
    ])("%s", async (_name, text, setArgs, unsetArgs, label) => {
      seed(text);
      const line = lineOf(text, "&");
      await expectRefused(setArgs, label, line);
      await expectRefused(unsetArgs, label, line);
    });
  });

  test.each<[string, string[], string]>([
    ["--unset identity-file", ["--unset", "identity-file"], "--identity-file"],
    [
      "--unset partner-fingerprint",
      ["--unset", "partner-fingerprint"],
      "--partner-fingerprint",
    ],
    [
      "--partner-fingerprint",
      ["--partner-fingerprint", OTHER_FINGERPRINT],
      "--partner-fingerprint",
    ],
  ])(
    "%s through a signing block written as an alias is refused",
    async (_name, args, label) => {
      const text = aliasedSigning();
      seed(text);
      expect(loaded().signing?.identityFile).toBe(OURS_FILE);
      await expectRefused(args, label, lineOf(text, "signing: *s"));
    },
  );

  test("a key whose value is an alias is refused", async () => {
    const text = FILEDROP.replace(
      "  path: /mnt/share/drop\n",
      "  path: /mnt/share/drop\n  options:\n    peer_timeout_ms: &t 1000\n" +
        "    inactivity_timeout_ms: *t\n",
    );
    seed(text);
    await expectRefused(
      ["--inactivity-timeout", "5s"],
      "--inactivity-timeout",
      lineOf(text, "*t"),
    );
  });

  test("--retain-files writes nothing where the options it needs are set, one through an alias", async () => {
    const text = FILEDROP.replace(
      "  path: /mnt/share/drop\n",
      "  path: /mnt/share/drop\n  options:\n" +
        "    timestamp_in_filename: &on true\n    lockless_rendezvous: *on\n",
    );
    seed(text);
    expect((await runSet(["--retain-files"])).exit).toBe("");
    const written = fs.readFileSync(configFile, "utf8");
    expect(written).toContain("    timestamp_in_filename: &on true\n");
    expect(written).toContain("    lockless_rendezvous: *on\n");
    expect(loadedOptions()).toMatchObject({
      retainFiles: true,
      locklessRendezvous: true,
      timestampInFilename: true,
    });
  });

  test("--retain-files writes an option it needs that is absent, renaming a camelCase spelling of the other", async () => {
    seed(
      FILEDROP.replace(
        "  path: /mnt/share/drop\n",
        "  path: /mnt/share/drop\n  options:\n    timestampInFilename: true\n",
      ),
    );
    expect((await runSet(["--retain-files"])).exit).toBe("");
    const written = fs.readFileSync(configFile, "utf8");
    expect(written).toContain("    timestamp_in_filename: true\n");
    expect(written).not.toContain("timestampInFilename");
    expect(loadedOptions()).toMatchObject({
      retainFiles: true,
      locklessRendezvous: true,
      timestampInFilename: true,
    });
  });

  test("--retain-files is refused where an option it needs is absent from an anchored block", async () => {
    const text = FILEDROP.replace(
      "  path: /mnt/share/drop\n",
      "  path: /mnt/share/drop\n  options: &m { timestamp_in_filename: true }\n",
    ).concat("about:\n  copy: *m\n");
    seed(text);
    await expectRefused(
      ["--retain-files"],
      "--retain-files",
      lineOf(text, "&m"),
    );
  });

  test("an anchored block on the path is refused", async () => {
    const text = FILEDROP.replace(
      "  path: /mnt/share/drop\n",
      "  path: /mnt/share/drop\n  options: &m { peer_timeout_ms: 1000 }\n",
    ).concat("about:\n  copy: *m\n");
    seed(text);
    await expectRefused(
      ["--connection-timeout", "30s"],
      "--connection-timeout",
      lineOf(text, "&m"),
    );
  });

  test("a merge key in a block on the path is refused", async () => {
    const text =
      "%YAML 1.1\n---\nabout:\n  base: &base\n    peer_timeout_ms: 1000\n" +
      FILEDROP.replace(
        "  path: /mnt/share/drop\n",
        "  path: /mnt/share/drop\n  options:\n    <<: *base\n",
      );
    seed(text);
    expect(loadedOptions().peerTimeoutMs).toBe(1000);
    await expectRefused(
      ["--peer-timeout", "5m"],
      "--peer-timeout",
      lineOf(text, "<<"),
    );
  });

  test("an anchored document names the line of its anchor", async () => {
    seed(`--- &root\n${FILEDROP}`);
    await expectRefused(["--peer-timeout", "5m"], "--peer-timeout", 1);
  });

  test("an anchor and alias off the path are left as written", async () => {
    const anchors = [
      "    peer_timeout_ms: &t 1000 # ours\n",
      "    inactivity_timeout_ms: *t\n",
      "retention_disposition: &who Test Party\n",
      "  identity: *who\n",
    ];
    seed(
      FILEDROP.replace(
        "  path: /mnt/share/drop\n",
        `  path: /mnt/share/drop\n  options:\n${anchors[0]}${anchors[1]}`,
      )
        .replace("linkage_terms:\n", `${anchors[2]}linkage_terms:\n`)
        .replace("  identity: Test Party\n", anchors[3]),
    );
    const { exit } = await runSet([
      "--polling-frequency",
      "5s",
      "--connection-timeout",
      "30s",
    ]);
    expect(exit).toBe("");
    expect(loadedOptions()).toMatchObject({
      pollIntervalMs: 5000,
      serverConnectTimeoutMs: 30_000,
      peerTimeoutMs: 1000,
      inactivityTimeoutMs: 1000,
    });
    expect(loaded().linkageTerms?.identity).toBe("Test Party");
    const written = fs.readFileSync(configFile, "utf8");
    for (const line of anchors) expect(written).toContain(line);
  });
});

describe("--terms-file", () => {
  const METADATA = `metadata:
  # the column each party matches on
  - name: ssn
    type: ssn
    role: linkage
    is_payload: false
`;

  function termsFile(text: string): string {
    const file = path.join(dir, "terms.yaml");
    fs.writeFileSync(file, text);
    return file;
  }

  test("a block stating what the file states is left with its comments, and nothing is written", async () => {
    const text = `${FILEDROP.replace(
      "  deduplicate: false\n",
      "  deduplicate: false # agreed in March\n",
    )}${METADATA}`;
    seed(text);
    const { exit, stderr } = await runSet([
      "--terms-file",
      termsFile(`${LINKAGE_TERMS}${METADATA}`),
    ]);
    expect(exit).toBe("");
    expect(stderr).toContain("nothing was written");
    expect(fs.readFileSync(configFile, "utf8")).toBe(text);
  });

  test("an unchanged block keeps its comments while a changed one beside it is replaced", async () => {
    seed(`${FILEDROP}${METADATA}`);
    const { exit, stderr } = await runSet([
      "--terms-file",
      termsFile(
        `${LINKAGE_TERMS.replace("deduplicate: false", "deduplicate: true")}${METADATA}`,
      ),
    ]);
    expect(exit).toBe("");
    expect(stderr).toContain("linkage_terms: replaced");
    expect(stderr).not.toContain("metadata: replaced");
    expect(stderr).toContain("Run alcove terms update");
    const written = fs.readFileSync(configFile, "utf8");
    expect(written).toContain("# Agency A's exchange with Agency B\n");
    expect(written).toContain("# the column each party matches on\n");
    expect(loaded().linkageTerms?.deduplicate).toBe(true);
  });

  test("a changed block is written with settings given beside it, in one write", async () => {
    seed(FILEDROP);
    const { exit } = await runSet([
      "--peer-timeout",
      "5m",
      "--terms-file",
      termsFile(METADATA),
    ]);
    expect(exit).toBe("");
    expect(loaded().metadata?.map((column) => column.name)).toEqual(["ssn"]);
    expect(loadedOptions().peerTimeoutMs).toBe(300_000);
  });

  test("null removes a block, and a change the partner does not see states no next step", async () => {
    seed(`${FILEDROP}${METADATA}`);
    const { exit, stderr } = await runSet([
      "--terms-file",
      termsFile("metadata: null\n"),
    ]);
    expect(exit).toBe("");
    expect(stderr).toContain("metadata: removed");
    expect(stderr).not.toContain("alcove terms update");
    expect(fs.readFileSync(configFile, "utf8")).not.toContain("metadata");
  });

  test.each<[string, string, string]>([
    [
      "another top-level key",
      "connection:\n  channel: webrtc\n",
      "states connection, which --terms-file does not write",
    ],
    [
      "a block's other spelling",
      "linkageTerms: {}\n",
      "states linkageTerms, which --terms-file does not write",
    ],
    ["a list", "- linkage_terms\n", "is not a mapping"],
    ["an empty mapping", "{}\n", "states no block"],
    [
      "an alias to its own enclosing block",
      "linkage_terms: &terms\n  deduplicate: true\n  self: *terms\n",
      "has an alias to a value that contains it",
    ],
  ])("refuses %s by name, writing nothing", async (_name, text, says) => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet(["--terms-file", termsFile(text)]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(says);
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });

  test("refuses a file it cannot read, naming the errno", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet([
      "--terms-file",
      path.join(dir, "missing.yaml"),
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("could not be read (ENOENT)");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });

  test("writes nothing where the file with the block would not load", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet([
      "--terms-file",
      termsFile(LINKAGE_TERMS.replace("algorithm: psi", "algorithm: md5")),
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("would not load");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });

  test("writes neither the block nor a setting where the setting is refused", async () => {
    seed(WEBRTC);
    const { exit } = await runSet([
      "--polling-frequency",
      "5s",
      "--terms-file",
      termsFile(METADATA),
    ]);
    expect(exit).toBe("exit:64");
    expect(fs.readFileSync(configFile, "utf8")).toBe(WEBRTC);
  });

  test("a terms file sharing a node through an anchor writes the values, with no anchor or alias", async () => {
    seed(FILEDROP);
    const { exit } = await runSet([
      "--terms-file",
      termsFile(
        LINKAGE_TERMS.replace(
          "  linkage_keys:\n    - name: SSN\n      elements:\n        - field: ssn\n",
          "  linkage_keys:\n" +
            "    - name: SSN\n      elements: &ssn_elements\n        - field: ssn\n" +
            "    - name: SSN again\n      elements: *ssn_elements\n",
        ),
      ),
    ]);
    expect(exit).toBe("");
    const written = fs.readFileSync(configFile, "utf8");
    expect(written).not.toMatch(/[&*]/);
    expect(
      loaded().linkageTerms?.linkageKeys.map((key) => key.elements),
    ).toEqual([[{ field: "ssn" }], [{ field: "ssn" }]]);
  });

  test("refuses a block defined with a YAML anchor", async () => {
    const text = FILEDROP.replace("linkage_terms:", "linkage_terms: &terms");
    seed(text);
    const { exit, stderr } = await runSet([
      "--terms-file",
      termsFile(
        LINKAGE_TERMS.replace("deduplicate: false", "deduplicate: true"),
      ),
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("uses a YAML anchor, alias, or merge key");
    expect(fs.readFileSync(configFile, "utf8")).toBe(text);
  });
});

test("a bare `alcove config` names its subcommand and exits 64", async () => {
  const consoleErrors: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
    consoleErrors.push(parts.map(String).join(" "));
  });
  captureProcessExit();
  let exit = "";
  try {
    await buildCli(["config"]).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  }
  expect(exit).toBe("exit:64");
  expect(consoleErrors.join("\n")).toContain("`config set`");
});

describe("the key_store block", () => {
  const VAULT_FLAGS = [
    "--vault-address",
    "https://vault.example.org:8200",
    "--vault-path",
    "alcove/agency-a",
    "--vault-role",
    "alcove-agency-a",
  ];

  function writtenKeyStore(): unknown {
    return parseExchangeSpec(YAML.parse(fs.readFileSync(configFile, "utf8")))
      .keyStore;
  }

  test("the Vault flags write the block with its backend and sign-in method, and point to the move", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet(VAULT_FLAGS);
    expect(exit).toBe("");
    expect(writtenKeyStore()).toEqual({
      backend: "vault",
      address: "https://vault.example.org:8200",
      path: "alcove/agency-a",
      auth: { method: "kubernetes", role: "alcove-agency-a" },
    });
    expect(stderr).toContain("key_store.backend");
    expect(stderr).toContain(
      "the Vault secret secret/alcove/agency-a at https://vault.example.org:8200",
    );
    expect(stderr).toContain("alcove config move-key");
    expect(fs.readFileSync(configFile, "utf8")).toContain(
      "# Agency A's exchange with Agency B",
    );
  });

  test("a relative token reference given from outside the file's folder is written absolute", async () => {
    seed(FILEDROP);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-set-cwd-"));
    const previous = process.cwd();
    process.chdir(outside);
    try {
      expect(
        (
          await runSet([
            ...VAULT_FLAGS,
            "--vault-service-account-token",
            "@sa-token",
          ])
        ).exit,
      ).toBe("");
    } finally {
      process.chdir(previous);
    }
    expect(writtenKeyStore()).toMatchObject({
      auth: {
        serviceAccountToken: `@${path.join(fs.realpathSync(outside), "sa-token")}`,
      },
    });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  test("one flag changes one field of a block the file states", async () => {
    seed(FILEDROP);
    expect((await runSet(VAULT_FLAGS)).exit).toBe("");
    const { exit, stderr } = await runSet(["--vault-mount", "kv"]);
    expect(exit).toBe("");
    expect(writtenKeyStore()).toMatchObject({ mount: "kv" });
    expect(stderr).not.toContain("alcove config move-key");
  });

  test("a flag pointing the block at another secret warns that the key is still in the old one", async () => {
    seed(FILEDROP);
    expect((await runSet(VAULT_FLAGS)).exit).toBe("");
    const { exit, stderr } = await runSet(["--vault-path", "alcove/agency-c"]);
    expect(exit).toBe("");
    expect(writtenKeyStore()).toMatchObject({ path: "alcove/agency-c" });
    expect(stderr).toContain(
      "the configuration names the Vault secret secret/alcove/agency-c at " +
        "https://vault.example.org:8200, so its runs read the key from " +
        "there, and the shared secret is still in the Vault secret " +
        "secret/alcove/agency-a at https://vault.example.org:8200. To run " +
        "from that secret again, set the key store back with the Vault " +
        "flags; to start over, run 'alcove accept INVITATION' with a new " +
        "invitation from your partner, which writes the key to the Vault " +
        "secret secret/alcove/agency-c at https://vault.example.org:8200.",
    );
  });

  test.each<[string, string[]]>([
    ["the same values", VAULT_FLAGS],
    ["the default mount spelled out", ["--vault-mount", "secret"]],
    ["another role", ["--vault-role", "alcove-other"]],
  ])(
    "%s leave the secret where it was, with no notice",
    async (_name, args) => {
      seed(FILEDROP);
      expect((await runSet(VAULT_FLAGS)).exit).toBe("");
      const { exit, stderr } = await runSet(args);
      expect(exit).toBe("");
      expect(stderr).not.toContain("still in");
    },
  );

  test("flags naming no whole block are refused by flag, with nothing written", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet([
      "--vault-address",
      "https://vault.example.org:8200/v1",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("--vault-address: address has a path");
    expect(stderr).toContain("--vault-path is required");
    expect(stderr).toContain("--vault-role is required");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });

  test("a field the schema refuses in a stated block leaves the file unchanged", async () => {
    seed(FILEDROP);
    expect((await runSet(VAULT_FLAGS)).exit).toBe("");
    const before = fs.readFileSync(configFile, "utf8");
    const { exit, stderr } = await runSet(["--vault-path", "../other"]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("path must be segments");
    expect(fs.readFileSync(configFile, "utf8")).toBe(before);
  });

  test("--unset key_store removes the block and warns that the secret is still in the store", async () => {
    seed(FILEDROP);
    expect((await runSet(VAULT_FLAGS)).exit).toBe("");
    const { exit, stderr } = await runSet(["--unset", "key_store"]);
    expect(exit).toBe("");
    expect(writtenKeyStore()).toBeUndefined();
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
    expect(stderr).toContain("key_store: removed");
    expect(stderr).toContain("names no key store");
    expect(stderr).toContain(
      "still in the Vault secret secret/alcove/agency-a at https://vault.example.org:8200",
    );
    expect(stderr).toContain("set the key store again with the Vault flags");
    expect(stderr).toContain("alcove accept INVITATION");
  });

  test.each<[string, string[], string]>([
    [
      "a field as KEY=VALUE",
      ["key_store.backend=vault"],
      "key_store.backend is part of the key_store block",
    ],
    [
      "the block as KEY=VALUE",
      ["key_store=x"],
      "key_store is part of the key_store block",
    ],
    [
      "a flagged field by its key",
      ["key_store.address=https://vault.example.org"],
      "set with --vault-address",
    ],
    [
      "--unset key_store beside a Vault flag",
      ["--unset", "key_store", "--vault-path", "alcove/agency-a"],
      "cannot be given together",
    ],
  ])("%s is refused, with nothing written", async (_name, args, text) => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet(args);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(text);
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });
});
