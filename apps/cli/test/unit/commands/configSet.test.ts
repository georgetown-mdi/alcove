import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  serializeSigningIdentity,
} from "@alcove/signing/signingIdentity";
import { changeableSettings } from "@alcove/party-files/changeableSettings";
import { configFileArgument } from "@alcove/party-files/commandLine";
import YAML from "yaml";
import type { FileSyncOptions } from "@alcove/connection-settings/connection";
import type { SigningIdentity } from "@alcove/signing/signingIdentity";
import * as fileUtils from "@alcove/party-files/fileUtils";
import {
  loadSigningIdentity,
  saveSigningIdentity,
} from "@alcove/party-files/signingIdentityFile";

import { buildCli } from "../../../src/cliParser";
import { loadConfig } from "../../../src/config/exchangeConfig";
import { unusedAuthentication } from "../../../src/config/unusedSettings";
import { saveKeyFile } from "../../../src/keyFile";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";
import { parentThroughLink, pathAsShellWord } from "../../platformPaths";
import {
  withConfigHome,
  withSigningEnvironment,
} from "../../signingEnvironment";

const PARTNER_FINGERPRINT = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";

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

/** Fail where a key's folder was made in the per-user folder `configHome`. */
function expectNoSigningFolderAt(configHome: string): void {
  expect(fs.existsSync(path.join(configHome, "alcove"))).toBe(false);
}

function loaded() {
  return loadConfig({ configFile, keyFile });
}

function loadedOptions(): FileSyncOptions {
  return (loaded().connection.options ?? {}) as FileSyncOptions;
}

describe("NAME=VALUE", () => {
  test("writes several settings at once, each as the type the file holds", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet([
      "connection.path=/mnt/other",
      "connection.options.peer_timeout_ms=600500",
      "connection.options.retain_files=true",
      "connection.options.ignore_files_older_than_ms=infinite",
      "connection.options.peerId=12",
      "csv_delimiter=;",
      "retention_disposition=Filed: with the = office",
      "authentication.token_max_age_days=90",
      `signing.partner_fingerprint=${PARTNER_FINGERPRINT}`,
      "signing.mode=certificate",
    ]);
    expect(exit).toBe("");
    expect(stderr).toContain(
      '  connection.path: "/mnt/share/drop" -> "/mnt/other"\n',
    );
    const spec = loaded();
    expect(spec).toMatchObject({
      connection: {
        path: "/mnt/other",
        options: {
          peerTimeoutMs: 600_500,
          retainFiles: true,
          ignoreFilesOlderThanMs: "infinite",
          peerId: "12",
        },
      },
      csvDelimiter: ";",
      retentionDisposition: "Filed: with the = office",
      signing: { mode: "certificate", partnerFingerprint: PARTNER_FINGERPRINT },
    });
    expect(spec.authentication.tokenMaxAgeDays).toBe(90);
  });

  test("one refused setting among several writes none of them", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet([
      "connection.options.peer_timeout_ms=60000",
      "signing.mode=sometimes",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      "was left unchanged: with these settings it would not load",
    );
    expect(stderr).toContain("signing.mode");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });

  test("a list is given as the file writes it, and an empty one keeps no entry", async () => {
    seed(WEBRTC);
    const relays = () =>
      (loaded().connection as { allowedRelays?: string[] }).allowedRelays;
    expect(
      (
        await runSet([
          "connection.allowed_relays=[relay.example.org, backup.example.org:443]",
        ])
      ).exit,
    ).toBe("");
    expect(relays()).toEqual(["relay.example.org", "backup.example.org:443"]);
    expect(fs.readFileSync(configFile, "utf8")).toContain(
      "  allowed_relays:\n    - relay.example.org\n",
    );
    expect((await runSet(["connection.allowed_relays=[]"])).exit).toBe("");
    expect(relays()).toEqual([]);
  });

  test("an own setting of another channel is refused, naming the channel", async () => {
    seed(WEBRTC);
    const { exit, stderr } = await runSet([
      "connection.options.poll_interval_ms=5000",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("uses the webrtc channel");
    expect(stderr).toContain(
      "connection.options.poll_interval_ms applies only to sftp and filedrop",
    );
    expect(fs.readFileSync(configFile, "utf8")).toBe(WEBRTC);
  });

  const WEBRTC_WITH_RELAYS = WEBRTC.replace(
    "  role: inviter\n",
    "  role: inviter\n  allowed_relays:\n    - relay.example.org\n",
  );
  const TO_FILEDROP = [
    "--unset",
    "connection.server",
    "--unset",
    "connection.role",
    "--unset",
    "connection.allowed_relays",
    "connection.channel=filedrop",
    "connection.path=/mnt/share/drop",
  ];

  test("a change of channel takes the new channel's settings and removes the old one's", async () => {
    seed(WEBRTC_WITH_RELAYS);
    const { exit } = await runSet([
      ...TO_FILEDROP,
      "connection.options.poll_interval_ms=5000",
    ]);
    expect(exit).toBe("");
    expect(loaded().connection).toEqual({
      channel: "filedrop",
      path: "/mnt/share/drop",
      options: { pollIntervalMs: 5000 },
    });
  });

  test("a change of channel refuses a setting the new channel does not take", async () => {
    seed(WEBRTC_WITH_RELAYS);
    const { exit, stderr } = await runSet([
      ...TO_FILEDROP,
      "connection.server.secure=true",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("would use the filedrop channel");
    expect(stderr).toContain(
      "connection.server.secure applies only to webrtc. Nothing was written.",
    );
    expect(fs.readFileSync(configFile, "utf8")).toBe(WEBRTC_WITH_RELAYS);
  });

  test("a channel that is none is refused as a file that would not load", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet([
      "connection.channel=ftp",
      "connection.options.poll_interval_ms=5000",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      "was left unchanged: with these settings it would not load",
    );
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });

  test("--unset of another channel's setting the file does not state writes nothing", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet([
      "--unset",
      "connection.allowed_relays",
    ]);
    expect(exit).toBe("");
    expect(stderr).toContain("nothing was written");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });

  test("a short poll interval with a connection for each poll is reported by what it sets", async () => {
    seed(sftpConfig());
    const { exit, stderr } = await runSet([
      "connection.options.connection_per_poll=true",
      "connection.options.poll_interval_ms=100",
    ]);
    expect(exit).toBe("");
    expect(stderr).toContain("a poll interval of 100ms is below");
    expect(stderr).toContain("Use a poll interval of minutes.");
  });
});

describe("--unset", () => {
  test("removes each setting named so its default applies, and the block it emptied", async () => {
    seed(
      FILEDROP.replace(
        "  path: /mnt/share/drop\n",
        "  path: /mnt/share/drop\n  options:\n    poll_interval_ms: 100\n",
      ).concat("retention_disposition: Filed\n"),
    );
    const { exit, stderr } = await runSet([
      "--unset",
      "connection.options.poll_interval_ms",
      "--unset",
      "retention_disposition",
    ]);
    expect(exit).toBe("");
    expect(stderr).toContain(
      "connection.options.poll_interval_ms: 100 -> (not set; the default applies)",
    );
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });
});

describe("a refused name", () => {
  test.each<[string, string[], string]>([
    [
      "a credential given as itself",
      ["connection.server.password=hunter2"],
      "connection.server.password is a credential. Put it in a file and give " +
        "that file: connection.server.password=@path.",
    ],
    [
      "a wake-call credential given as itself",
      ["connection.server.provision.auth.bearer=hunter2"],
      "give that file: connection.server.provision.auth.bearer=@path.",
    ],
    [
      "the coordination server's key",
      ["connection.server.key=hunter2"],
      "Edit it in alcove.yaml.",
    ],
    [
      "an SSH certificate",
      ["connection.server.certificate=hunter2"],
      "connection.server.certificate is not supported yet: if " +
        "alcove.yaml states it, remove it there. Sign in with a password or " +
        "a private key instead.",
    ],
    [
      "a known_hosts file to unset",
      ["--unset", "connection.server.known_hosts"],
      "connection.server.known_hosts is not supported yet: if " +
        "alcove.yaml states it, remove it there. Set " +
        "connection.server.host_key_fingerprint instead.",
    ],
    [
      "the block that may hold the shared secret",
      ["--unset", "authentication"],
      "'alcove config set' does not change authentication. Edit it in",
    ],
    [
      "the shared secret",
      ["authentication.shared_secret=hunter2"],
      "authentication.shared_secret is kept in the key file",
    ],
    [
      "a term",
      ["linkage_terms.deduplicate=true"],
      "linkage_terms.deduplicate is part of the terms you agree with your " +
        "partner: edit the terms in alcove.yaml, then run 'alcove terms update'",
    ],
    ["the metadata", ["--unset", "metadata"], "run 'alcove terms update'"],
    [
      "a list of blocks",
      ["connection.turn=hunter2"],
      "'alcove config set' does not change connection.turn. Edit it in " +
        "alcove.yaml.",
    ],
    [
      "the invitation relay's STUN list",
      ["connection.invitation_relay.stun=hunter2"],
      "does not change connection.invitation_relay.stun. Edit it in",
    ],
    [
      "the invitation relay's TURN list",
      ["connection.invitation_relay.turn=hunter2"],
      "does not change connection.invitation_relay.turn. Edit it in",
    ],
    [
      "an entry of a list",
      ["--unset", "connection.turn[0]"],
      "does not change a single entry of connection.turn. Edit it in",
    ],
    [
      "an entry of a list it sets whole",
      ["connection.allowed_relays[0]=relay.example.org"],
      "does not change a single entry of connection.allowed_relays. Edit it in",
    ],
    [
      "a misspelled name",
      ["retention_disposition=note", "retention_dispositon=hunter2"],
      "NAME=VALUE argument 2 names no setting. Run 'alcove config show' for " +
        "the names of the settings, or edit alcove.yaml.",
    ],
    [
      "a misspelled name to unset",
      ["--unset", "retention_dispositon"],
      "--unset argument 1 names no setting.",
    ],
    [
      "an empty name to unset",
      ["--unset", ""],
      "--unset argument 1 names no setting. Run 'alcove config show' for " +
        "the names of the settings, or edit alcove.yaml.",
    ],
    [
      "a key an older configuration may hold",
      ["connection.options.unexpected_files=hunter2"],
      "NAME=VALUE argument 1 names no setting in connection.options.",
    ],
    [
      "a removed flag",
      ["--vault-path", "hunter2"],
      "Unknown option --vault-path",
    ],
    [
      "a value on its own",
      ["retention_disposition=note", "hunter2"],
      'NAME=VALUE argument 2 has no "=" after a name.',
    ],
    [
      "a setting given twice",
      [
        "connection.options.retain_files=true",
        "connection.options.retain_files=false",
      ],
      "connection.options.retain_files is given more than once",
    ],
    ["no setting at all", [], "was given no setting to change"],
  ])("%s is refused, with nothing written", async (_name, args, says) => {
    seed(sftpConfig());
    const before = fs.readFileSync(configFile, "utf8");
    const { exit, stderr } = await runSet(args);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(says);
    expect(stderr).not.toContain("hunter2");
    expect(fs.readFileSync(configFile, "utf8")).toBe(before);
  });
});

describe("typed text that is not a setting's name", () => {
  const NO_SETTING = "argument 1 names no setting.";
  const NOT_IN_SERVER = "argument 1 names no setting in connection.server.";
  // A name is matched in snake_case, so a repeat of it may gain underscores.
  const folded = (text: string): string =>
    text.replaceAll("_", "").toLowerCase();

  test.each<[string, string[], string, string]>([
    [
      "a value joined to a name to unset",
      ["--unset", "connection.server.password=hunter2x"],
      NOT_IN_SERVER,
      "hunter2x",
    ],
    [
      "a value in place of a name to unset",
      ["--unset", "HUNTER2"],
      NO_SETTING,
      "HUNTER2",
    ],
    [
      "a base64 value on its own",
      ["cGFzc3dvcmQxMjM0NQ=="],
      NO_SETTING,
      "cGFzc3dvcmQxMjM0NQ",
    ],
    [
      "a value inside a list entry's name",
      ["--unset", "connection.turn[0].credential=hunter2x"],
      "'alcove config set' does not change a single entry of connection.turn.",
      "hunter2x",
    ],
    [
      "a value past a list's name",
      ["--unset", "connection.turn.hunter2x"],
      "'alcove config set' does not change a single entry of connection.turn.",
      "hunter2x",
    ],
    [
      "a value joined to a term's name",
      ["--unset", "linkage_terms.identity=hunter2x"],
      "linkage_terms is part of the terms you agree with your partner",
      "hunter2x",
    ],
    [
      "a misspelled last part",
      ["connection.server.hots=hunter2x"],
      NOT_IN_SERVER,
      "hots",
    ],
  ])(
    "%s is in no output and not in the log file",
    async (_name, args, says, typed) => {
      seed(sftpConfig());
      const logFile = path.join(dir, "set.log");
      const { exit, stderr } = await runSet([...args, "--log-file", logFile]);
      expect(exit).toBe("exit:64");
      const logged = fs.readFileSync(logFile, "utf8");
      for (const output of [stderr, logged]) {
        expect(output).toContain(says);
        expect(folded(output)).not.toContain(folded(typed));
      }
    },
  );
});

test("--unset authentication is refused, so the file keeps its shared secret", async () => {
  const text =
    `${FILEDROP}authentication:\n` +
    `  shared_secret: ${generateSharedSecret()}\n` +
    '  expires: "2099-01-01T00:00:00.000Z"\n' +
    "  token_max_age_days: 90\n";
  seed(text);
  const { exit, stderr } = await runSet(["--unset", "authentication"]);
  expect(exit).toBe("exit:64");
  expect(stderr).toContain(
    "'alcove config set' does not change authentication. Edit it in " +
      "alcove.yaml.",
  );
  expect(fs.readFileSync(configFile, "utf8")).toBe(text);

  expect(
    (await runSet(["--unset", "authentication.token_max_age_days"])).exit,
  ).toBe("");
  expect(fs.readFileSync(configFile, "utf8")).toBe(
    text.replace("  token_max_age_days: 90\n", ""),
  );
});

describe("a shared secret and expiry the file states, which no run uses", () => {
  const LINES =
    "authentication:\n" +
    "  shared_secret: hunter2-not-a-secret # kept by hand\n" +
    "  expires: hunter2-not-a-date\n";

  test.each([
    ["a change", "retention_disposition=Filed", true],
    ["a setting the file already states", "connection.channel=filedrop", false],
  ])(
    "are warned of as alcove exchange warns, and kept, by %s",
    async (_what, setting, written) => {
      seed(FILEDROP + LINES);
      const { exit, stderr } = await runSet([setting]);
      expect(exit).toBe("");
      const warnings = unusedAuthentication(
        [
          { key: "shared_secret", written: "shared_secret" },
          { key: "expires", written: "expires" },
        ],
        "file",
      );
      for (const { message } of warnings)
        expect(stderr.split(message)).toHaveLength(2);
      expect(stderr).not.toContain("hunter2");
      const after = fs.readFileSync(configFile, "utf8");
      expect(after).toContain(LINES);
      expect(after.includes("retention_disposition: Filed")).toBe(written);
    },
  );
});

describe("a credential", () => {
  test("is set by the file that holds it, and neither its old nor its new value is shown", async () => {
    seed(
      sftpConfig().replace(/password: '@[^']*'/, "password: hunter2-literal"),
    );
    const held = path.join(dir, "sftp-password");
    const { exit, stderr } = await runSet([
      `connection.server.password=@${held}`,
      "connection.server.provision.auth.username=agency-wake",
      "--unset",
      "connection.server.provision.auth.bearer",
      `connection.server.provision.auth.password=@${held}`,
    ]);
    expect(exit).toBe("");
    expect(stderr).toContain(
      "  connection.server.password: set (value not shown)\n",
    );
    expect(stderr).toContain(
      "  connection.server.provision.auth.bearer: removed\n",
    );
    expect(stderr).not.toContain("hunter2");
    expect(stderr).not.toContain("agency-wake");
    expect(fs.readFileSync(configFile, "utf8")).toContain(
      '    password: "@sftp-password"\n',
    );
  });

  test("inside a removed list is not shown", async () => {
    seed(
      WEBRTC.replace(
        "  role: inviter\n",
        "  role: inviter\n  turn:\n    - url: turn:relay.example.org\n" +
          "      username: agency\n      credential: hunter2\n",
      ),
    );
    const { exit, stderr } = await runSet(["--unset", "connection.turn"]);
    expect(exit).toBe("");
    expect(stderr).toContain("  connection.turn: removed");
    expect(stderr).not.toContain("hunter2");
    expect(fs.readFileSync(configFile, "utf8")).toBe(WEBRTC);
  });
});

test("a pin list holding a reference is written to name the same file from the file's folder", async () => {
  seed(sftpConfig());
  dir = fs.realpathSync(dir);
  configFile = path.join(dir, "alcove.yaml");
  const pin = `SHA256:${"A".repeat(43)}`;
  const previous = process.cwd();
  process.chdir(path.dirname(dir));
  try {
    const { exit } = await runSet([
      `connection.server.host_key_fingerprint=[${pin}, "@${path.basename(dir)}/pin"]`,
    ]);
    expect(exit).toBe("");
  } finally {
    process.chdir(previous);
  }
  expect(YAML.parse(fs.readFileSync(configFile, "utf8"))).toMatchObject({
    connection: { server: { host_key_fingerprint: [pin, "@pin"] } },
  });
});

test("connection.options.retain_files=true sets the two options it needs, stated false or absent", async () => {
  seed(
    FILEDROP.replace(
      "  path: /mnt/share/drop\n",
      "  path: /mnt/share/drop\n  options:\n    locklessRendezvous: false\n",
    ),
  );
  expect((await runSet(["connection.options.retain_files=true"])).exit).toBe(
    "",
  );
  expect(loadedOptions()).toMatchObject({
    retainFiles: true,
    locklessRendezvous: true,
    timestampInFilename: true,
  });
});

describe("the write", () => {
  test("keeps the file's comments and every line it does not change", async () => {
    const text = sftpConfig();
    seed(text);
    expect(
      (await runSet(["connection.options.poll_interval_ms=30000"])).exit,
    ).toBe("");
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

  test("writes nothing where the file already states the value", async () => {
    const text = FILEDROP.replace(
      "  path: /mnt/share/drop\n",
      "  path: /mnt/share/drop\n  options:\n    poll_interval_ms: 5000\n",
    );
    seed(text);
    fs.chmodSync(configFile, 0o644);
    const { exit, stderr } = await runSet([
      "connection.options.poll_interval_ms=5000",
    ]);
    expect(exit).toBe("");
    expect(stderr).toContain(
      "already states these settings; nothing was written",
    );
    expect(fs.readFileSync(configFile, "utf8")).toBe(text);
    if (process.platform !== "win32")
      expect(fs.statSync(configFile).mode & 0o777).toBe(0o644);
  });

  test.skipIf(process.platform === "win32")(
    "writes through a linked file, keeping the link and the linked file's mode",
    async () => {
      const managed = path.join(dir, "managed");
      fs.mkdirSync(managed);
      const target = path.join(managed, "alcove.yaml");
      fs.writeFileSync(target, FILEDROP);
      fs.chmodSync(target, 0o640);
      fs.symlinkSync(target, configFile);
      expect(
        (await runSet(["connection.options.peer_timeout_ms=300000"])).exit,
      ).toBe("");
      expect(fs.lstatSync(configFile).isSymbolicLink()).toBe(true);
      expect(fs.statSync(target).mode & 0o777).toBe(0o640);
      expect(loadedOptions().peerTimeoutMs).toBe(300000);
    },
  );

  test("connection.options.retain_files=true does not undo an --unset of a setting it needs", async () => {
    seed(FILEDROP);
    expect(
      (await runSet(["connection.options.lockless_rendezvous=true"])).exit,
    ).toBe("");
    const before = fs.readFileSync(configFile, "utf8");
    const { exit, stderr } = await runSet([
      "connection.options.retain_files=true",
      "--unset",
      "connection.options.lockless_rendezvous",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("retain_files requires lockless_rendezvous");
    expect(fs.readFileSync(configFile, "utf8")).toBe(before);
  });
});

/** Run a change that is refused, checking that it left the file untouched. */
async function runRefused(
  text: string,
  args: readonly string[],
): Promise<string> {
  seed(text);
  const written = new Date("2026-03-04T05:06:07Z");
  fs.utimesSync(configFile, written, written);
  const { exit, stderr } = await runSet(args);
  expect(exit, stderr).toBe("exit:64");
  expect(fs.readFileSync(configFile, "utf8")).toBe(text);
  expect(fs.statSync(configFile).mtimeMs).toBe(written.getTime());
  return stderr;
}

describe("a file that does not load", () => {
  const NO_PATH = FILEDROP.replace("path: /mnt/share/drop", "path: drop");
  const UNKNOWN = "unknown_setting: 1\n";

  test("is corrected by the change that makes it load", async () => {
    seed(NO_PATH);
    const { exit, stderr } = await runSet(["connection.path=/mnt/share/drop"]);
    expect(exit, stderr).toBe("");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });

  test("names the problem left, not blaming the change for it", async () => {
    const stderr = await runRefused(`${NO_PATH}${UNKNOWN}`, [
      "connection.path=/mnt/share/drop",
    ]);
    expect(stderr).toContain(
      "was left unchanged: with these settings it still would not load " +
        '(Unrecognized key: "unknown_setting".',
    );
    expect(stderr).toContain(
      "). Correct that in the same change or in the file, then run the " +
        "command again.",
    );
  });

  const withFolders = (...folders: string[]) =>
    FILEDROP.replace(
      "path: /mnt/share/drop",
      `${folders.join("\n  ")}\n  options:\n    retain_files: true\n` +
        "    timestamp_in_filename: true\n    lockless_rendezvous: true",
    );
  const SPLIT = withFolders("inbound_path: in", "outbound_path: out");
  const IN = "connection.inbound_path";
  const OUT = "connection.outbound_path";
  const SET_IT = "Set it to the full path of your own folder.";
  const SET_EACH = "Set each to the full path of your own folder.";

  test.each([
    [
      "another setting",
      NO_PATH,
      ["csv_delimiter=;"],
      `folder is: connection.path is "drop", not a full path. ${SET_IT}`,
      "connection.path=PATH",
    ],
    [
      "another setting, with two folders",
      SPLIT,
      ["csv_delimiter=;"],
      `folders are: ${IN} is "in" and ${OUT} is "out", not full paths. ${SET_EACH}`,
      `${IN}=PATH ${OUT}=PATH`,
    ],
    [
      "one of two folders",
      SPLIT,
      [`${IN}=/mnt/in`],
      `folder is: ${OUT} is "out", not a full path. ${SET_IT}`,
      `${IN}=PATH ${OUT}=PATH`,
    ],
    [
      "one of two folders, wrongly",
      SPLIT,
      [`${IN}=elsewhere`],
      `folders are: ${IN} is not a full path, and ${OUT} is "out", not a full path. ${SET_EACH}`,
      `${IN}=PATH ${OUT}=PATH`,
    ],
    [
      "the folder, wrongly",
      NO_PATH,
      ["connection.path=elsewhere"],
      `folder is: connection.path is not a full path. ${SET_IT}`,
      "connection.path=PATH",
    ],
    [
      "the folder, to a number",
      NO_PATH,
      ["connection.path=5551212"],
      `folder is: connection.path is not a full path. ${SET_IT}`,
      "connection.path=PATH",
    ],
    [
      "another setting, to text the folder's name repeats",
      withFolders("path: elsewhere"),
      ["retention_disposition=elsewhere"],
      `folder is: connection.path is not a full path. ${SET_IT}`,
      "connection.path=PATH",
    ],
    [
      "one folder for two, wrongly",
      withFolders("path: drop"),
      [`${IN}=/mnt/in`, `${OUT}=elsewhere`, "--unset", "connection.path"],
      `folder is: ${OUT} is not a full path. ${SET_IT}`,
      `${IN}=PATH ${OUT}=PATH --unset connection.path`,
    ],
    [
      "the folder of a file that names none, wrongly",
      FILEDROP.replace("  path: /mnt/share/drop\n", ""),
      ["connection.path=elsewhere"],
      `folder is: connection.path is not a full path. ${SET_IT}`,
      "connection.path=PATH",
    ],
  ])(
    "is refused as a run refuses it where its folder stays unset by a change of %s",
    async (_label, text, change, why, settings) => {
      const stderr = await runRefused(text, change);
      expect(stderr).toContain(
        "was left unchanged: with these settings it does not say where your " +
          `shared ${why}`,
      );
      expect(stderr).toContain(
        `\n  alcove config set${configFileArgument(configFile)} ${settings}\n`,
      );
      expect(stderr).not.toMatch(/elsewhere|5551212/);
      let folder = 0;
      const { exit, stderr: after } = await runSet(
        settings.replace(/PATH/g, () => `/mnt/${++folder}`).split(" "),
      );
      expect(exit, after).toBe("");
    },
  );

  test("is refused with no command where a change leaves both forms of folder", async () => {
    const stderr = await runRefused(NO_PATH, [`${IN}=/mnt/in`]);
    expect(stderr).toContain(
      "was left unchanged: with these settings it names one shared folder " +
        `(connection.path) and also one for a direction (${IN}).`,
    );
    expect(stderr).not.toContain("alcove config set");
  });

  test("names a problem beside a folder that is not set", async () => {
    const stderr = await runRefused(`${NO_PATH}${UNKNOWN}`, [
      "csv_delimiter=;",
    ]);
    expect(stderr).toContain(
      `${SET_IT} There is another problem (Unrecognized key: "unknown_setting".`,
    );
    expect(stderr).toContain(
      "). Correct that too, then run the command again.",
    );
  });

  test("tells a wrong value given from a problem the file had", async () => {
    const stderr = await runRefused(`${FILEDROP}${UNKNOWN}`, [
      "connection.path=elsewhere",
    ]);
    expect(stderr).toContain(
      "with these settings it would not load (connection: path must be an " +
        "absolute path). There is another problem (Unrecognized key: " +
        '"unknown_setting".',
    );
    expect(stderr).toContain("). Correct both, then run the command again.");
  });

  test("is refused where it holds no settings", async () => {
    const stderr = await runRefused("- one\n- two\n", [
      "connection.path=/mnt/share/drop",
    ]);
    expect(stderr).toContain("does not load");
  });

  test("warns of a setting no run can use that the change did not give", async () => {
    seed(
      sftpConfig()
        .replace("host: sftp.example.org", "host: sftp.example.org:22")
        .replace("connection:\n", "csv_delimiter: 5\nconnection:\n"),
    );
    const { exit, stderr } = await runSet(["csv_delimiter=;"]);
    expect(exit, stderr).toBe("");
    expect(stderr).toContain("no run can use the configuration until");
    expect(stderr).toContain("connection.server.host");
  });

  test.each([
    ["a setting", "csv_delimiter:\n", "csv_delimiter"],
    ["a setting stated as null", "csv_delimiter: null\n", "csv_delimiter"],
    ["a setting beside a comment", "csv_delimiter: # own\n", "csv_delimiter"],
    ["a block", "signing:\n", "signing"],
    ["a block with an empty setting", "signing:\n  mode:\n", "signing"],
    [
      "the last setting of a block",
      "signing:\n  identity_file:\n",
      "signing.identity_file",
    ],
  ])(
    "is corrected by removing what has no value: %s",
    async (_label, lines, name) => {
      const rest = `# Kept as written\nretention_disposition:   'Filed'  # both\n`;
      for (const [before, after] of [
        ["", rest + FILEDROP],
        [rest, FILEDROP],
        [FILEDROP + rest, ""],
      ]) {
        seed(before + lines + after);
        const { exit, stderr } = await runSet(["--unset", name]);
        expect(exit, stderr).toBe("");
        expect(fs.readFileSync(configFile, "utf8")).toBe(before + after);
        expect(stderr).toContain(
          `Changed config file ${configFile}:\n  ${name}: ` +
            (lines.includes("mode")
              ? "removed\n"
              : "(no value) -> (not set; the default applies)\n"),
        );
      }
    },
  );

  test("is corrected by removing a key written with no colon", async () => {
    seed(`${FILEDROP}? csv_delimiter\n`);
    const { exit, stderr } = await runSet(["--unset", "csv_delimiter"]);
    expect(exit, stderr).toBe("");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });

  test("is corrected by giving a value to a setting that has none", async () => {
    seed(`csv_delimiter:\n${FILEDROP}`);
    const { exit, stderr } = await runSet(["csv_delimiter=;"]);
    expect(exit, stderr).toBe("");
    expect(stderr).toContain('csv_delimiter: (no value) -> ";"');
    expect(fs.readFileSync(configFile, "utf8")).toBe(
      `csv_delimiter: ;\n${FILEDROP}`,
    );
  });

  test("is refused where the setting to remove is not in it", async () => {
    expect(
      await runRefused(`signing:\n${FILEDROP}`, [
        "--unset",
        "signing.identity_file",
      ]),
    ).toContain("still would not load (signing: ");
  });

  test("keeps the signing key it names", async () => {
    const key = path.join(dir, "signing.json");
    await saveSigningIdentity(key, await generateSigningIdentity("Test Party"));
    const stderr = await runRefused(
      `${NO_PATH}signing:\n  mode: certificate\n  identity_file: '${key}'\n`,
      [
        "connection.path=/mnt/share/drop",
        `signing.identity_file=${path.join(dir, "absent.json")}`,
      ],
    );
    expect(stderr).toContain("absent.json");
  });

  test("says where the shared secret still is once its key store is removed", async () => {
    seed(
      `${NO_PATH}key_store:\n  backend: vault\n` +
        "  address: https://vault.example.org:8200\n  path: alcove/agency-a\n" +
        "  auth:\n    method: kubernetes\n    role: alcove-agency-a\n" +
        '    service_account_token: "@sa-token"\n',
    );
    const { exit, stderr } = await runSet([
      "connection.path=/mnt/share/drop",
      "--unset",
      "key_store",
    ]);
    expect(exit, stderr).toBe("");
    expect(stderr).toContain("vault.example.org");
  });
});

describe("a refused value", () => {
  const MARKER = "mk7pasted";
  // The schema's own message for a relay url in this form repeats it.
  const QUOTED_SHAPE = `wss://${MARKER}.EXAMPLE.org`;
  const NUMBER = "987654321987";
  const SHAPES = [
    QUOTED_SHAPE,
    MARKER,
    `@${MARKER}`,
    `wss://relay.example.org:443/${MARKER}`,
    `${MARKER}:${MARKER}@relay.example.org`,
    `[${MARKER}]`,
    `[{${MARKER}: 1}]`,
    `[{${MARKER}_a: 1, ${MARKER}A: 2}]`,
    `[[${MARKER}], {a: {${MARKER}: ${MARKER}}}]`,
    `{${MARKER}: ${MARKER}}`,
    `%${MARKER}`,
    NUMBER,
    `[{a: ${NUMBER}}]`,
    "77",
    "true",
    "false",
  ];
  const REPEATED = new RegExp(`${MARKER}|${NUMBER}|\\b77\\b|'%m'`, "i");

  // The one refusal that names a value: it says which file holds no key.
  const namesOn = (channel: string) =>
    changeableSettings()
      .filter(({ channels }) => channels.some((each) => each === channel))
      .map(({ name }) => name)
      .filter((name) => name !== "signing.identity_file");

  test.each([
    ["filedrop", () => FILEDROP],
    ["sftp", sftpConfig],
    ["webrtc", () => WEBRTC],
  ])(
    "is not repeated, for any setting of a %s file",
    async (channel, text) => {
      const source = text();
      const files = [
        source,
        `${source.replace("channel:", "no_such_setting: 1\n  channel:")}unknown_setting: 1\n`,
      ];
      for (const name of namesOn(channel))
        for (const shape of SHAPES)
          for (const file of files) {
            seed(file);
            const { exit, stderr } = await runSet([`${name}=${shape}`]);
            if (file !== source)
              expect(exit, `${name}=${shape}: ${stderr}`).toBe("exit:64");
            if (exit === "") continue;
            expect(stderr, `${name}=${shape}`).not.toMatch(REPEATED);
            // A reason may say which value another setting must have.
            if (shape === "true" || shape === "false")
              expect(
                stderr.replace(/requires \w+: true/g, ""),
                `${name}=${shape}`,
              ).not.toMatch(/\b(?:true|false)\b/);
          }
    },
    240_000,
  );

  test.each([
    ["filedrop", () => FILEDROP],
    ["sftp", sftpConfig],
    ["webrtc", () => WEBRTC],
  ])(
    "that is a fixed choice keeps its reason, for any setting of a %s file",
    async (_channel, text) => {
      const choices = changeableSettings().flatMap(({ name, forms }) =>
        forms.flatMap(({ values = [] }) =>
          values.map((value) => `${name}=${value}`),
        ),
      );
      expect(choices).toEqual(
        expect.arrayContaining([
          "connection.channel=filedrop",
          "key_store.backend=vault",
        ]),
      );
      for (const choice of choices) {
        seed(text());
        const { stderr } = await runSet([choice]);
        expect(stderr, choice).not.toContain("a value you gave");
        expect(stderr, choice).not.toContain("the value you gave");
      }
    },
  );
});

test.each([
  ["format_version=77", FILEDROP, "made by a newer version of Alcove"],
  [
    "connection.allowed_relays=[{unknown_setting: 1}]",
    WEBRTC,
    "every entry of this list must be text",
  ],
  ["connection.path=PATH", FILEDROP, "path must be an absolute path"],
  [
    "connection.channel=filedrop",
    WEBRTC,
    "(connection: filedrop requires a directory: set path, or both " +
      "inbound_path and outbound_path)",
  ],
])("%s is refused with the reason", async (setting, text, reason) => {
  expect(await runRefused(text, [setting])).toContain(reason);
});

test.each([
  ["holds itself", "[&a [*a, mk7pasted]]"],
  ["nests too deep", `${"[".repeat(400)}mk7pasted${"]".repeat(400)}`],
])("a list that %s is refused for its nesting", async (_label, list) => {
  const stderr = await runRefused(WEBRTC, [
    `connection.allowed_relays=${list}`,
  ]);
  expect(stderr).toContain(`config file ${configFile} was left unchanged`);
  expect(stderr).toContain("input nesting exceeds the maximum depth of 256");
  expect(stderr).not.toContain("mk7pasted");
});

test("a problem above a refused list is still named", async () => {
  const stderr = await runRefused(`${WEBRTC}unknown_setting: 1\n`, [
    "connection.allowed_relays=[{a: 1}]",
  ]);
  expect(stderr.match(/every entry of this list must be text/g)).toHaveLength(
    1,
  );
  expect(stderr).toContain(
    'There is another problem (Unrecognized key: "unknown_setting".',
  );
});

test("a problem above a given value is not worded with that value", async () => {
  const stderr = await runRefused(`${FILEDROP}mk7pasted: 1\n`, [
    "retention_disposition=mk7pasted",
  ]);
  expect(stderr).not.toContain("mk7pasted");
  expect(stderr).toContain("still would not load");
});

describe("a file with one key in two spellings", () => {
  const TWO_DELIMITERS = `csv_delimiter: ","\ncsvDelimiter: ";"\n${FILEDROP}`;
  const DROPPED =
    'csvDelimiter: ";" -> (removed, another spelling of csv_delimiter)';
  const keyStore = (name: string, secret: string, rest = "") =>
    `${name}:\n  backend: vault\n  address: https://vault.example.org:8200\n` +
    `  path: ${secret}\n${rest}  auth:\n    method: kubernetes\n` +
    "    role: alcove-agency-a\n";
  const secretAt = (secret: string) =>
    `the Vault secret secret/${secret} at https://vault.example.org:8200`;

  beforeEach(() => {
    vi.stubEnv("ALCOVE_SIGNING_DIR", "");
    vi.stubEnv("XDG_CONFIG_HOME", path.join(dir, "xdg"));
    vi.stubEnv("LOCALAPPDATA", path.join(dir, "local"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("the value of the one kept, given again, reports the one removed", async () => {
    seed(TWO_DELIMITERS);
    const { exit, stderr } = await runSet(["csv_delimiter=,"]);
    expect(exit, stderr).toBe("");
    expect(fs.readFileSync(configFile, "utf8")).toBe(
      `csv_delimiter: ","\n${FILEDROP}`,
    );
    expect(stderr).toContain(DROPPED);
    expect(stderr).not.toContain("nothing was written");
  });

  test("another value reports both lines", async () => {
    seed(TWO_DELIMITERS);
    const { exit, stderr } = await runSet(["csv_delimiter=|"]);
    expect(exit, stderr).toBe("");
    expect(stderr).toContain(DROPPED);
    expect(stderr).toContain('csv_delimiter: "," -> "|"');
  });

  test("the same value is refused where another problem is left", async () => {
    for (const text of [
      `${TWO_DELIMITERS}unknown_setting: 1\n`,
      `csv_delimiter: ","\n${FILEDROP}unknown_setting: 1\n`,
    ])
      expect(await runRefused(text, ["csv_delimiter=,"])).toContain(
        'still would not load (Unrecognized key: "unknown_setting".',
      );
  });

  test("a setting another one puts to use reports its removed spelling", async () => {
    seed(
      FILEDROP.replace(
        "path: /mnt/share/drop",
        "path: /mnt/share/drop\n  options:\n    lockless_rendezvous: true\n" +
          "    locklessRendezvous: false",
      ),
    );
    const { exit, stderr } = await runSet([
      "connection.options.retain_files=true",
    ]);
    expect(exit, stderr).toBe("");
    expect(stderr).toContain(
      "connection.options.locklessRendezvous: false -> (removed, another " +
        "spelling of connection.options.lockless_rendezvous)",
    );
  });

  test.each([
    [
      "an unrelated key",
      "csvDelimiter: a\ncsv_delimiter: b\n",
      "",
      ["csv_delimiter=;"],
    ],
    ["the signing key itself", "", "  identityFile: older.json\n", []],
  ])(
    "%s does not let a missing signing key replace the stated one",
    async (_label, top, twice, also) => {
      const stated = path.join(dir, "stated.json");
      await saveSigningIdentity(
        stated,
        await generateSigningIdentity("Test Party"),
      );
      const stderr = await runRefused(
        `${top}${FILEDROP}signing:\n  mode: certificate\n  identity_file: '${stated}'\n${twice}`,
        [...also, `signing.identity_file=${path.join(dir, "absent.json")}`],
      );
      expect(stderr).toContain("no signing key file is at");
    },
  );

  test("the change of a signing key stated twice is told for each it named", async () => {
    const keys = ["one", "two", "new"].map((name) =>
      path.join(dir, `${name}.json`),
    );
    for (const key of keys)
      await saveSigningIdentity(
        key,
        await generateSigningIdentity("Test Party"),
      );
    const [one, two, given] = keys;
    seed(
      `${FILEDROP}signing:\n  mode: certificate\n  identity_file: '${one}'\n  identityFile: '${two}'\n`,
    );
    const { exit, stderr } = await runSet([`signing.identity_file=${given}`]);
    expect(exit, stderr).toBe("");
    expect(stderr).toContain(`a different signing key from the one at ${one}`);
    expect(stderr).toContain(`a different signing key from the one at ${two}`);
  });

  test.each([
    ["identity_file", "identityFile"],
    ["identityFile", "identity_file"],
  ])(
    "removing a signing key removes both, where %s has no value",
    async (empty, stating) => {
      const key = path.join(dir, "one.json");
      await saveSigningIdentity(
        key,
        await generateSigningIdentity("Test Party"),
      );
      seed(
        `${FILEDROP}signing:\n  ${stating}: '${key}'\n  ${empty}:\n  # both sign\n  mode: certificate\n`,
      );
      const { exit, stderr } = await runSet([
        "--unset",
        "signing.identity_file",
      ]);
      expect(exit, stderr).toBe("");
      expect(fs.readFileSync(configFile, "utf8")).toBe(
        `${FILEDROP}signing:\n  # both sign\n  mode: certificate\n`,
      );
      const shown = (name: string) =>
        name === empty ? "(no value)" : JSON.stringify(key);
      expect(stderr).toContain(
        `signing.identityFile: ${shown("identityFile")} -> (removed, another ` +
          "spelling of signing.identity_file)",
      );
      expect(stderr).toContain(
        `signing.identity_file: ${shown("identity_file")} -> (not set; the ` +
          "default applies)",
      );
      expect(stderr).toContain("the configuration names no signing key file");
    },
  );

  test("a setting of another channel is refused by the channel the file names", async () => {
    const stderr = await runRefused(TWO_DELIMITERS, [
      "csv_delimiter=,",
      "connection.allowed_relays=[]",
    ]);
    expect(stderr).toContain("uses the filedrop channel");
  });

  test.each([
    [
      "an unrelated key twice",
      TWO_DELIMITERS + keyStore("key_store", "alcove/a"),
      ["csv_delimiter=,"],
      secretAt("alcove/a"),
    ],
    [
      "a key of the block twice",
      FILEDROP +
        keyStore("key_store", "alcove/a") +
        '    service_account_token: "@a"\n    serviceAccountToken: "@b"\n',
      [],
      secretAt("alcove/a"),
    ],
    [
      "the block twice",
      FILEDROP +
        keyStore("key_store", "alcove/a") +
        keyStore("keyStore", "alcove/b"),
      [],
      `${secretAt("alcove/a")} or ${secretAt("alcove/b")}`,
    ],
  ])(
    "removing a key store says where the secret still is: %s",
    async (_label, text, also, place) => {
      seed(text);
      const { exit, stderr } = await runSet([...also, "--unset", "key_store"]);
      expect(exit, stderr).toBe("");
      expect(stderr).toContain(`secret is still in ${place}. To run`);
    },
  );

  test.each([
    ["with no scheme", "  address: vault.example.org:8200\n"],
    ["left out", ""],
  ])(
    "a key store address %s is corrected or removed with no warning",
    async (_label, address) => {
      const text =
        FILEDROP +
        keyStore("key_store", "alcove/a").replace(/  address: .*\n/, address);
      for (const change of [
        ["key_store.address=https://vault.example.org:8200"],
        ["--unset", "key_store"],
      ]) {
        seed(text);
        const { exit, stderr } = await runSet(change);
        expect(exit, stderr).toBe("");
        expect(stderr).toContain("Changed config file");
        expect(stderr).not.toMatch(/still|shared secret/);
      }
    },
  );

  test.each(["../a", "/alcove/a"])(
    "a key store path %s is corrected with no warning",
    async (refused) => {
      seed(FILEDROP + keyStore("key_store", refused));
      const { exit, stderr } = await runSet(["key_store.path=alcove/a"]);
      expect(exit, stderr).toBe("");
      expect(stderr).toContain("Changed config file");
      expect(stderr).not.toMatch(/still|shared secret/);
    },
  );

  test("a key store corrected beside another names only the other", async () => {
    seed(
      FILEDROP +
        keyStore("key_store", "alcove/a").replace("https://", "") +
        keyStore("keyStore", "alcove/b"),
    );
    const { exit, stderr } = await runSet([
      "key_store.address=https://vault.example.org:8200",
    ]);
    expect(exit, stderr).toBe("");
    expect(stderr).toContain(
      `The file also named ${secretAt("alcove/b")}, and`,
    );
  });

  test("keeping one of two key stores says the secret may be in the other", async () => {
    seed(
      FILEDROP +
        keyStore("key_store", "alcove/a") +
        keyStore("keyStore", "alcove/b"),
    );
    const { exit, stderr } = await runSet(["key_store.path=alcove/a"]);
    expect(exit, stderr).toBe("");
    expect(stderr).toContain(
      "keyStore: removed, another spelling of key_store",
    );
    expect(stderr).toContain(
      `the configuration names ${secretAt("alcove/a")}, so its runs read the ` +
        `key from there. The file also named ${secretAt("alcove/b")}, and if ` +
        "the shared secret was kept there, it is still there. To run from that " +
        "secret again, set key_store back to it with 'alcove config set'; to " +
        "start over, run 'alcove accept INVITATION' with a new invitation from " +
        `your partner, which writes the key to ${secretAt("alcove/a")}.`,
    );
    expect(stderr).not.toContain("still in");
  });
});

describe("signing.mode=certificate", () => {
  const MODE = "signing.mode=certificate";
  let configHome: string;
  let keyPath: string;

  beforeEach(() => {
    configHome = path.join(dir, "config-home");
    keyPath = path.join(configHome, "alcove", "alcove-signing-identity.json");
  });

  const turnOn = (...args: string[]) =>
    withConfigHome(configHome, () => runSet([MODE, ...args]));

  async function fingerprintAt(file: string): Promise<string> {
    const identity = await loadSigningIdentity(file);
    if (identity === undefined) throw new Error(`no key at ${file}`);
    return computeCertificateFingerprint(identity.certificate);
  }

  /** The config-set lines at info level, without their prefix. */
  const infoLines = (stderr: string): string[] =>
    stderr
      .split("\n")
      .filter((line) => line.includes("[INFO] [config-set] "))
      .map((line) => line.replace(/^.*\[config-set\] /, ""));

  test("makes the key once, owner-only, and says where it is, its fingerprint, and to send it to the partner", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await turnOn();
    expect(exit).toBe("");
    expect(loaded().signing?.mode).toBe("certificate");
    const fingerprint = await fingerprintAt(keyPath);
    expect(infoLines(stderr).slice(1)).toEqual([
      `Made your signing key at ${keyPath} (in your signing folder).`,
      `Its fingerprint is ${fingerprint}.`,
      "Send your partner the fingerprint, so they can check it.",
    ]);
    if (process.platform !== "win32") {
      expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.dirname(keyPath)).mode & 0o777).toBe(0o700);
    }
    const made = fs.readFileSync(keyPath);

    const again = await turnOn();
    expect(again.exit).toBe("");
    expect(again.stderr).toContain("nothing was written.");
    expect(again.stderr).toContain(
      `signed with the signing key already at ${keyPath} (in your signing folder).`,
    );
    expect(again.stderr).toContain(`Its fingerprint is ${fingerprint}.`);
    expect(fs.readFileSync(keyPath).equals(made)).toBe(true);
  });

  test("leaves a key already there byte for byte, one with no ML-DSA-87 key included", async () => {
    seed(FILEDROP);
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    saveSigningIdentity(keyPath, await generateSigningIdentity("Test Party"));
    const before = fs.readFileSync(keyPath);
    const { exit, stderr } = await turnOn();
    expect(exit).toBe("");
    expect(loaded().signing?.mode).toBe("certificate");
    expect(fs.readFileSync(keyPath).equals(before)).toBe(true);
    expect(stderr).not.toContain("Made your signing key");
    expect(stderr).toContain(await fingerprintAt(keyPath));
  });

  test("warns that a run needs --identity where a key is there and no name is set", async () => {
    seed(FILEDROP.replace("  identity: Test Party\n", ""));
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    saveSigningIdentity(keyPath, await generateSigningIdentity("Test Party"));
    const { exit, stderr } = await turnOn();
    expect(exit).toBe("");
    expect(loaded().signing?.mode).toBe("certificate");
    expect(stderr).toContain(
      `[WARN] [config-set] ${configFile} states no name for you, so a run is ` +
        "refused unless you pass --identity. To set it, put your name and " +
        "organization in linkage_terms.identity in that file.",
    );
  });

  test("loads a key already there under a placeholder name, with no warning about the placeholder's name", async () => {
    seed(FILEDROP.replace("Test Party", "REPLACE_WITH_YOUR_IDENTITY"));
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    saveSigningIdentity(keyPath, await generateSigningIdentity("Test Party"));
    const before = fs.readFileSync(keyPath);
    const { exit, stderr } = await turnOn();
    expect(exit).toBe("");
    expect(loaded().signing?.mode).toBe("certificate");
    expect(fs.readFileSync(keyPath).equals(before)).toBe(true);
    expect(stderr).toContain("states no name for you");
    expect(stderr).not.toContain("which differs from");
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a signing folder that cannot be made names the key's path and the reason, exit 69",
    async () => {
      seed(FILEDROP);
      fs.mkdirSync(configHome, { mode: 0o500 });
      try {
        const { exit, stderr } = await turnOn();
        expect(exit).toBe("exit:69");
        expect(stderr).toContain(
          `the signing key could not be written to ${keyPath}: permission ` +
            "denied (EACCES). Check that you can write to that folder.",
        );
        expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
        expectNoSigningFolderAt(configHome);
      } finally {
        fs.chmodSync(configHome, 0o700);
      }
    },
  );

  test("makes the key a configuration that already signs is missing, leaving the file as it is", async () => {
    const text = `${FILEDROP}signing:\n  mode: certificate\n`;
    seed(text);
    const { exit, stderr } = await turnOn();
    expect(exit).toBe("");
    expect(fs.readFileSync(configFile, "utf8")).toBe(text);
    expect(stderr).toContain(
      "already states these settings; it was not changed.",
    );
    expect(stderr).toContain(`Made your signing key at ${keyPath}`);
  });

  test("makes the key at a signing.identity_file set in the same command", async () => {
    seed(FILEDROP);
    const named = path.join(fs.realpathSync(dir), "named.json");
    const { exit, stderr } = await turnOn(`signing.identity_file=${named}`);
    expect(exit).toBe("");
    expect(stderr).toContain(
      `Made your signing key at ${named} (named by signing.identity_file).`,
    );
    expect(loaded().signing).toMatchObject({
      mode: "certificate",
      identityFile: named,
    });
    await fingerprintAt(named);
    expectNoSigningFolderAt(configHome);
  });

  test("names the folder of a key it makes beside a shared-folder configuration, once", async () => {
    const turnOnUnmounted = () =>
      withSigningEnvironment(
        { ALCOVE_SIGNING_DIR: path.join(dir, "run-signing") },
        () => runSet([MODE]),
      );
    seed(FILEDROP);
    const { exit, stderr } = await turnOnUnmounted();
    expect(exit).toBe("");
    expect(stderr).toContain(
      `The key is in ${path.resolve(dir)}. If that is the folder you share ` +
        "with your partner, your partner can read the key and sign as you.",
    );
    expect(stderr.split("The key is in ")).toHaveLength(2);
    expect((await turnOnUnmounted()).stderr).not.toContain("The key is in ");
  });

  test.each([
    { key: "beside a webrtc configuration", text: WEBRTC, folder: false },
    { key: "in the signing folder", text: FILEDROP, folder: true },
    { key: "at signing.identity_file", text: FILEDROP, named: true },
  ])(
    "a key made $key draws no line naming its folder",
    async ({ text, folder = false, named = false }) => {
      seed(text);
      const signingFolder = path.join(dir, "run-signing");
      if (folder) fs.mkdirSync(signingFolder);
      const { exit, stderr } = await withSigningEnvironment(
        { ALCOVE_SIGNING_DIR: signingFolder },
        () =>
          runSet([
            MODE,
            ...(named
              ? [`signing.identity_file=${path.join(dir, "named.json")}`]
              : []),
          ]),
      );
      expect(exit).toBe("");
      expect(stderr).toContain("Made your signing key at ");
      expect(stderr).not.toContain("The key is in ");
    },
  );

  test("warns once of a key bound to another name", async () => {
    seed(FILEDROP);
    const other = path.join(dir, "other.json");
    saveSigningIdentity(other, await generateSigningIdentity("Agency B"));
    const { exit, stderr } = await turnOn(`signing.identity_file=${other}`);
    expect(exit).toBe("");
    expect(stderr.split('is bound to "Agency B"')).toHaveLength(2);
  });

  test.each(["signing.mode=none", "csv_delimiter=;"])(
    "%s makes no key",
    async (setting) => {
      seed(FILEDROP);
      const { exit, stderr } = await withConfigHome(configHome, () =>
        runSet([setting]),
      );
      expect(exit).toBe("");
      expect(stderr).not.toContain("signing key");
      expectNoSigningFolderAt(configHome);
    },
  );

  describe("refused, with alcove.yaml unchanged", () => {
    async function expectRefused(
      text: string,
      run: () => Promise<{ exit: string; stderr: string }>,
      refusal: string,
    ): Promise<void> {
      seed(text);
      const { exit, stderr } = await run();
      expect(exit).toBe("exit:64");
      expect(stderr).toContain(refusal);
      expect(stderr).not.toContain("Made your signing key");
      expect(fs.readFileSync(configFile, "utf8")).toBe(text);
    }

    test("a file there that is not a key, which is left as it is", async () => {
      fs.mkdirSync(path.dirname(keyPath), { recursive: true });
      fs.writeFileSync(keyPath, "not a key\n");
      await expectRefused(FILEDROP, () => turnOn(), keyPath);
      expect(fs.readFileSync(keyPath, "utf8")).toBe("not a key\n");
    });

    test("a configuration that states no name", async () => {
      await expectRefused(
        FILEDROP.replace("  identity: Test Party\n", ""),
        () => turnOn(),
        "Your signing key needs your name, so nothing was written: set " +
          `linkage_terms.identity in ${configFile} to your name and ` +
          "organization, then run this command again.",
      );
      expectNoSigningFolderAt(configHome);
    });

    test.each([
      ["the placeholder", "REPLACE_WITH_YOUR_IDENTITY"],
      ["blank", '"   "'],
    ])("a configuration whose name is %s", async (_, identity) => {
      await expectRefused(
        FILEDROP.replace("identity: Test Party", `identity: ${identity}`),
        () => turnOn(),
        "Your signing key needs your name, so nothing was written",
      );
      expectNoSigningFolderAt(configHome);
    });

    test("another setting in the command that is refused, before a key is made", async () => {
      await expectRefused(
        FILEDROP,
        () =>
          turnOn(
            "connection.options.retain_files=true",
            "--unset",
            "connection.options.lockless_rendezvous",
            "connection.options.lockless_rendezvous=false",
          ),
        "retain_files requires lockless_rendezvous",
      );
      expectNoSigningFolderAt(configHome);
    });

    test.skipIf(process.platform === "win32")(
      "a link to no file beside a configuration inside the shared folder",
      async () => {
        const shared = fs.realpathSync(dir);
        const target = path.join(shared, "absent.json");
        fs.symlinkSync(
          target,
          path.join(shared, ".alcove-signing-identity.json"),
        );
        await expectRefused(
          FILEDROP.replace("/mnt/share/drop", `'${shared}'`),
          () =>
            withSigningEnvironment(
              { ALCOVE_SIGNING_DIR: path.join(dir, "run-signing") },
              () => runSet([MODE]),
            ),
          `beside your configuration, in ${shared}. That folder is, or is inside, the shared folder, `,
        );
        expect(fs.existsSync(target)).toBe(false);
      },
    );

    test("in the image with nothing mounted, a configuration inside the shared folder", async () => {
      const signingFolder = path.join(dir, "run-signing");
      const shared = fs.realpathSync(dir);
      await expectRefused(
        FILEDROP.replace("/mnt/share/drop", `'${shared}'`),
        () =>
          withSigningEnvironment({ ALCOVE_SIGNING_DIR: signingFolder }, () =>
            runSet([MODE]),
          ),
        "or name a path outside the shared folder with signing.identity_file.",
      );
      expect(
        fs.existsSync(path.join(shared, ".alcove-signing-identity.json")),
      ).toBe(false);
    });

    test("in the image with nothing mounted, a key named under the signing folder", async () => {
      const signingFolder = path.join(dir, "run-signing");
      await expectRefused(
        FILEDROP,
        () =>
          withSigningEnvironment({ ALCOVE_SIGNING_DIR: signingFolder }, () =>
            runSet([
              MODE,
              `signing.identity_file=${path.join(signingFolder, "id.json")}`,
            ]),
          ),
        "or name a path in a folder that is mounted with signing.identity_file.",
      );
      expect(fs.existsSync(signingFolder)).toBe(false);
    });

    test.skipIf(process.platform === "win32")(
      "a link at the key's path that names no file",
      async () => {
        const link = path.join(fs.realpathSync(dir), "link.json");
        fs.symlinkSync(path.join(dir, "absent.json"), link);
        await expectRefused(
          FILEDROP,
          () => turnOn(`signing.identity_file=${link}`),
          "is a symbolic link that names no file",
        );
        expect(fs.existsSync(path.join(dir, "absent.json"))).toBe(false);
      },
    );

    test.skipIf(process.platform === "win32")(
      "a link that names no file, where the configuration states no name",
      async () => {
        const link = path.join(fs.realpathSync(dir), "link.json");
        fs.symlinkSync(path.join(dir, "absent.json"), link);
        await expectRefused(
          FILEDROP.replace("  identity: Test Party\n", ""),
          () => turnOn(`signing.identity_file=${link}`),
          "Your signing key needs your name, so nothing was written",
        );
        expect(fs.existsSync(path.join(dir, "absent.json"))).toBe(false);
      },
    );
  });

  test("a failed write of alcove.yaml says the key is kept, and the next try uses it", async () => {
    seed(FILEDROP);
    const write = vi
      .spyOn(fileUtils, "writeFileInPlace")
      .mockImplementationOnce(() => {
        throw Object.assign(new Error("read-only"), { code: "EROFS" });
      });
    const { exit, stderr } = await turnOn();
    expect(write).toHaveBeenCalledOnce();
    expect(exit).toMatch(/^exit:[1-9]/);
    expect(stderr).toContain(
      `Made your signing key at ${keyPath} (in your signing folder). ` +
        "The next try uses this key.",
    );
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
    const made = fs.readFileSync(keyPath);
    expect((await turnOn()).exit).toBe("");
    expect(loaded().signing?.mode).toBe("certificate");
    expect(fs.readFileSync(keyPath).equals(made)).toBe(true);
  });
});

describe("signing.identity_file", () => {
  describe("in place of the file the configuration names", () => {
    const PIN_BROKEN =
      "refuses your signed exchanges until they check your new fingerprint " +
      "with you and trust it on their side with 'alcove config set " +
      "signing.partner_fingerprint=FINGERPRINT', or accept a new";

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
      const { exit, stderr } = await runSet([`signing.identity_file=${moved}`]);
      expect(exit).toBe("");
      expect(loaded().signing?.identityFile).toBe(moved);
      expect(stderr).not.toContain(PIN_BROKEN);
    });

    test("a different identity is written with a notice naming both fingerprints", async () => {
      const old = path.join(dir, "old.json");
      const other = path.join(dir, "other.json");
      const oldFingerprint = await identityAt(old);
      const newFingerprint = await identityAt(other);
      seedNaming(old);
      const { exit, stderr } = await runSet([`signing.identity_file=${other}`]);
      expect(exit).toBe("");
      expect(loaded().signing?.identityFile).toBe(other);
      expect(stderr).toContain(
        `signing.identity_file now names ${other}, a different signing ` +
          `key from the one at ${old}: its fingerprint is ` +
          `${newFingerprint}, not ${oldFingerprint}. A partner who pinned ` +
          `${oldFingerprint} ${PIN_BROKEN} invitation you create with ` +
          "'alcove invite'.",
      );
      expect(stderr).not.toContain("linkage_terms.identity");
    });

    test("an identity bound to a name other than linkage_terms.identity is written with a warning", async () => {
      const old = path.join(dir, "old.json");
      const other = path.join(dir, "other.json");
      await identityAt(old);
      await identityAt(other, await generateSigningIdentity("Agency B"));
      seedNaming(old);
      const { exit, stderr } = await runSet([`signing.identity_file=${other}`]);
      expect(exit).toBe("");
      expect(loaded().signing?.identityFile).toBe(other);
      expect(stderr).toContain(
        'the signing key is bound to "Agency B", which differs from ' +
          'linkage_terms.identity "Test Party" in the config. Your partner ' +
          "verifies a receipt against the identity in the agreed terms, so " +
          "they will reject a receipt signed with this key, and an " +
          "exchange configured this way is refused before it runs. Set " +
          "linkage_terms.identity to the name the key is bound to, or " +
          "create a new key",
      );
      expect(stderr).toMatch(
        /\n {2}alcove signing fingerprint --config-file=.* --force --identity=.*Test Party/,
      );
    });

    test("an identity named before that is not there is replaced with the notice", async () => {
      const old = path.join(dir, "gone.json");
      const other = path.join(dir, "other.json");
      const newFingerprint = await identityAt(other);
      seedNaming(old);
      const { exit, stderr } = await runSet([`signing.identity_file=${other}`]);
      expect(exit).toBe("");
      expect(loaded().signing?.identityFile).toBe(other);
      expect(stderr).toContain(
        `signing.identity_file now names ${other}, fingerprint ` +
          `${newFingerprint}. The key it named before, at ${old}, is ` +
          "not there, so the two cannot be shown to be the same key. " +
          "A partner who pinned the fingerprint of the key it named " +
          `before ${PIN_BROKEN}`,
      );
    });

    test.each([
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
        const { exit, stderr } = await runSet([
          `signing.identity_file=${other}`,
        ]);
        expect(exit).toBe("exit:64");
        expect(stderr).toContain(`signing key file at ${other} `);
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
      const { exit, stderr } = await runSet([
        `signing.identity_file=${missing}`,
      ]);
      expect(exit).toBe("exit:64");
      expect(stderr).toContain(
        `no signing key file is at ${missing}, the path given for ` +
          "signing.identity_file, so nothing was written. Create one there " +
          "with the command below, then run this command again.\n" +
          `  alcove signing fingerprint --identity-file=${pathAsShellWord(missing)} ` +
          `--config-file=${pathAsShellWord(configFile)}`,
      );
      expect(fs.readFileSync(configFile, "utf8")).toBe(text);
    });

    describe("removed with --unset", () => {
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
        const { exit, stderr } = await runSet([
          "--unset",
          "signing.identity_file",
        ]);
        expect(exit).toBe("");
        expect(loaded().signing?.identityFile).toBeUndefined();
        expect(stderr).not.toContain(PIN_BROKEN);
      });

      test.each(["signing.identity_file", "signing"])(
        "by %s, leaving no identity at the default location, with the notice",
        async (name) => {
          const old = path.join(dir, "old.json");
          const oldFingerprint = await identityAt(old);
          seedNaming(old);
          const { exit, stderr } = await runSet(["--unset", name]);
          expect(exit).toBe("");
          expect(loaded().signing?.identityFile).toBeUndefined();
          expect(stderr).toContain(
            "the configuration names no signing key file, so a signed " +
              "exchange uses the key at ",
          );
          expect(stderr).toContain("where there is no signing key yet.");
          expect(stderr).toContain(
            `A partner who pinned ${oldFingerprint} ${PIN_BROKEN}`,
          );
        },
      );
    });
  });

  /** What `alcove config set signing.identity_file=given` writes, run from
   * `from`, with its exit and stderr. */
  async function setFrom(
    from: string,
    given: string,
  ): Promise<{ exit: string; stderr: string; written: string | undefined }> {
    seed(`${FILEDROP}signing:\n  mode: certificate\n`);
    const previous = process.cwd();
    process.chdir(from);
    try {
      const { exit, stderr } = await runSet([`signing.identity_file=${given}`]);
      const { signing } = YAML.parse(fs.readFileSync(configFile, "utf8")) as {
        signing: { identity_file?: string };
      };
      return { exit, stderr, written: signing.identity_file };
    } finally {
      process.chdir(previous);
    }
  }

  test("a relative path inside the file's folder given from another folder is written relative to the file's folder", async () => {
    dir = fs.realpathSync(dir);
    configFile = path.join(dir, "alcove.yaml");
    const given = path.join(path.basename(dir), "keys", "identity.json");
    expect((await setFrom(path.dirname(dir), given)).written).toBe(
      "keys/identity.json",
    );
    expect(loaded().signing?.identityFile).toBe(
      path.join(dir, "keys", "identity.json"),
    );
  });

  test("a relative path to a file outside the folder, given from the folder, is written absolute and warned of once", async () => {
    dir = fs.realpathSync(dir);
    const folder = path.join(dir, "cfg");
    fs.mkdirSync(folder);
    fs.mkdirSync(path.join(dir, "elsewhere"));
    fs.writeFileSync(path.join(dir, "elsewhere", "id.json"), "{}");
    configFile = path.join(folder, "alcove.yaml");
    const { stderr, written } = await setFrom(folder, "../elsewhere/id.json");
    const saved = `${folder}${path.sep}../elsewhere/id.json`;
    expect(written).toBe(saved);
    const warning =
      `signing.identity_file in ${configFile} is saved as ${saved}, ` +
      "because the file is outside the configuration's folder.";
    expect(stderr.split(warning)).toHaveLength(2);
  });

  test("a path naming the file the configuration states, in another spelling, is no change", async () => {
    const text = `${FILEDROP}signing:\n  mode: certificate\n  identity_file: id.json\n`;
    seed(text);
    fs.writeFileSync(path.join(dir, "id.json"), "{}");
    const { exit, stderr } = await runSet([
      `signing.identity_file=${path.join(dir, "id.json")}`,
    ]);
    expect(exit).toBe("");
    expect(stderr).toContain("nothing was written");
    expect(fs.readFileSync(configFile, "utf8")).toBe(text);
  });

  test.skipIf(process.platform === "win32")(
    "a path in a Windows drive form is refused by name, and one naming a file here is saved with ./ in front",
    async () => {
      dir = fs.realpathSync(dir);
      configFile = path.join(dir, "alcove.yaml");
      const refused = await setFrom(dir, "C:\\data\\id.json");
      expect(refused.exit).toBe("exit:64");
      expect(refused.stderr).toContain(
        "signing.identity_file is C:\\data\\id.json, ",
      );
      expect(refused.written).toBeUndefined();
      expect((await setFrom(dir, "C:id.json")).written).toBe("./C:id.json");
      expect(loaded().signing?.identityFile).toBe(path.join(dir, "C:id.json"));
    },
  );
});

describe("a ~/ path with a .. through a linked folder", () => {
  /** The fingerprint `alcove signing fingerprint args` prints. */
  async function fingerprintOf(args: readonly string[]): Promise<string> {
    const printed: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
      printed.push(parts.map(String).join(" "));
    });
    const exitSpy = captureProcessExit();
    const stdio = captureStdio();
    try {
      await buildCli(["signing", "fingerprint", ...args]).parseAsync();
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
            "signing.identity_file=~/lnk/../id.json",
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
  /** {@link FILEDROP} with an `options` block after its folder. */
  const withOptions = (options: string): string =>
    FILEDROP.replace(
      "  path: /mnt/share/drop\n",
      `  path: /mnt/share/drop\n  options:${options}`,
    );
  const SHARED_TEXT = FILEDROP.replace(
    "linkage_terms:\n",
    "retention_disposition: &shared Test Party\nlinkage_terms:\n",
  ).replace("identity: Test Party", "identity: *shared");

  test.each<[string, string, string, string[], string]>([
    [
      "a setting another key aliases",
      SHARED_TEXT,
      "&shared",
      ["retention_disposition=Records office"],
      "retention_disposition",
    ],
    [
      "a removed setting another key aliases",
      SHARED_TEXT,
      "&shared",
      ["--unset", "retention_disposition"],
      "retention_disposition",
    ],
    [
      "a setting in a block written as an alias",
      `${FILEDROP}about:\n  saved: &s\n    mode: certificate\nsigning: *s\n`,
      "signing: *s",
      [`signing.partner_fingerprint=${PARTNER_FINGERPRINT}`],
      "signing.partner_fingerprint",
    ],
    [
      "a setting whose value is an alias",
      withOptions(
        "\n    peer_timeout_ms: &t 1000\n    inactivity_timeout_ms: *t\n",
      ),
      "*t",
      ["connection.options.inactivity_timeout_ms=5000"],
      "connection.options.inactivity_timeout_ms",
    ],
    [
      "a setting in an anchored block",
      `${withOptions(" &m { peer_timeout_ms: 1000 }\n")}about:\n  copy: *m\n`,
      "&m",
      ["connection.options.server_connect_timeout_ms=30000"],
      "connection.options.server_connect_timeout_ms",
    ],
    [
      "a setting beside a merge key",
      "%YAML 1.1\n---\nabout:\n  base: &base\n    peer_timeout_ms: 1000\n" +
        withOptions("\n    <<: *base\n"),
      "<<",
      ["connection.options.peer_timeout_ms=300000"],
      "connection.options.peer_timeout_ms",
    ],
    [
      "a setting of an anchored document",
      `--- &root\n${FILEDROP}`,
      "&root",
      ["connection.options.peer_timeout_ms=300000"],
      "connection.options.peer_timeout_ms",
    ],
    [
      "a removed second spelling another removed one aliases",
      withOptions(
        "\n    locklessRendezvous: &on true\n    lockless_rendezvous: true\n" +
          "    timestampInFilename: *on\n    timestamp_in_filename: true\n",
      ),
      "&on",
      ["connection.options.retain_files=true"],
      "connection.options.locklessRendezvous",
    ],
    [
      "a removed second spelling another key aliases",
      `csvDelimiter: &d ";"\ncsv_delimiter: ","\nretention_disposition: *d\n${FILEDROP}`,
      "&d",
      ["csv_delimiter=|"],
      "csvDelimiter",
    ],
  ])("%s is refused at its line", async (_name, text, fragment, args, name) => {
    seed(text);
    const line =
      text.split("\n").findIndex((each) => each.includes(fragment)) + 1;
    const { exit, stderr } = await runSet(args);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      `uses a YAML anchor, alias, or merge key for ${name} at line ${line}, ` +
        "so alcove config set does not change it. Edit that line by hand.",
    );
    expect(fs.readFileSync(configFile, "utf8")).toBe(text);
  });

  test("connection.options.retain_files=true writes nothing where the options it needs are set, one through an alias", async () => {
    const text = FILEDROP.replace(
      "  path: /mnt/share/drop\n",
      "  path: /mnt/share/drop\n  options:\n" +
        "    timestamp_in_filename: &on true\n    lockless_rendezvous: *on\n",
    );
    seed(text);
    expect((await runSet(["connection.options.retain_files=true"])).exit).toBe(
      "",
    );
    const written = fs.readFileSync(configFile, "utf8");
    expect(written).toContain("    timestamp_in_filename: &on true\n");
    expect(written).toContain("    lockless_rendezvous: *on\n");
    expect(loadedOptions()).toMatchObject({
      retainFiles: true,
      locklessRendezvous: true,
      timestampInFilename: true,
    });
  });

  test("a removed second spelling with an alias, or an anchor nothing uses, is removed", async () => {
    for (const twice of ['csvDelimiter: &d ";"\n', "csvDelimiter: *kept\n"]) {
      const rest = `retention_disposition: &kept Filed\n${FILEDROP}`;
      seed(
        rest.replace("connection:", `${twice}csv_delimiter: ","\nconnection:`),
      );
      const { exit, stderr } = await runSet(["csv_delimiter=,"]);
      expect(exit, stderr).toBe("");
      expect(fs.readFileSync(configFile, "utf8")).not.toContain("csvDelimiter");
    }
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
      "connection.options.poll_interval_ms=5000",
      "connection.options.server_connect_timeout_ms=30000",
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
  const KEY_STORE = [
    "key_store.backend=vault",
    "key_store.address=https://vault.example.org:8200",
    "key_store.path=alcove/agency-a",
    "key_store.auth.method=kubernetes",
    "key_store.auth.role=alcove-agency-a",
  ];
  const FIRST_SECRET =
    "the Vault secret secret/alcove/agency-a at https://vault.example.org:8200";

  function writtenKeyStore(): unknown {
    return parseExchangeSpec(YAML.parse(fs.readFileSync(configFile, "utf8")))
      .keyStore;
  }

  test("is written field by field in one command, and points to the move", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet(KEY_STORE);
    expect(exit).toBe("");
    expect(writtenKeyStore()).toEqual({
      backend: "vault",
      address: "https://vault.example.org:8200",
      path: "alcove/agency-a",
      auth: { method: "kubernetes", role: "alcove-agency-a" },
    });
    expect(stderr).toContain(FIRST_SECRET);
    expect(stderr).toContain("alcove config move-key");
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
            ...KEY_STORE,
            "key_store.auth.service_account_token=@sa-token",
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

  test("pointed at another secret warns that the key is still in the old one", async () => {
    seed(FILEDROP);
    expect((await runSet(KEY_STORE)).exit).toBe("");
    const { exit, stderr } = await runSet(["key_store.path=alcove/agency-c"]);
    expect(exit).toBe("");
    expect(writtenKeyStore()).toMatchObject({ path: "alcove/agency-c" });
    expect(stderr).toContain(
      "the configuration names the Vault secret secret/alcove/agency-c at " +
        "https://vault.example.org:8200, so its runs read the key from " +
        `there, and the shared secret is still in ${FIRST_SECRET}. To run ` +
        "from that secret again, set key_store back to it with 'alcove " +
        "config set'; to start over, run 'alcove accept INVITATION' with a " +
        "new invitation from your partner, which writes the key to the Vault " +
        "secret secret/alcove/agency-c at https://vault.example.org:8200.",
    );
  });

  test.each<[string, string[]]>([
    ["the same values", KEY_STORE],
    ["the default mount spelled out", ["key_store.mount=secret"]],
    ["another role", ["key_store.auth.role=alcove-other"]],
  ])(
    "%s leave the secret where it was, with no notice",
    async (_name, args) => {
      seed(FILEDROP);
      expect((await runSet(KEY_STORE)).exit).toBe("");
      const { exit, stderr } = await runSet(args);
      expect(exit).toBe("");
      expect(stderr).not.toContain("still in");
    },
  );

  test("fields that make no whole block are refused, with nothing written", async () => {
    seed(FILEDROP);
    const { exit, stderr } = await runSet([
      "key_store.address=https://vault.example.org:8200",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("key_store.backend");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });

  test("--unset key_store removes the block and warns that the secret is still in the store", async () => {
    seed(FILEDROP);
    expect((await runSet(KEY_STORE)).exit).toBe("");
    const { exit, stderr } = await runSet(["--unset", "key_store"]);
    expect(exit).toBe("");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
    expect(stderr).toContain("key_store: removed");
    expect(stderr).toContain("names no key store");
    expect(stderr).toContain(`still in ${FIRST_SECRET}`);
    expect(stderr).toContain("alcove accept INVITATION");
  });

  const CAMEL_CASE_BLOCK =
    "keyStore:\n  backend: vault\n  address: https://vault.example.org:8200\n" +
    "  path: alcove/agency-a\n  auth:\n    method: kubernetes\n" +
    '    role: alcove-agency-a\n    serviceAccountToken: "@sa-token"\n';

  test("a block spelled keyStore is changed in place, leaving one block", async () => {
    seed(FILEDROP + CAMEL_CASE_BLOCK);
    const { exit } = await runSet([
      "key_store.path=alcove/agency-c",
      "key_store.auth.role=alcove-other",
      "--unset",
      "key_store.auth.service_account_token",
    ]);
    expect(exit).toBe("");
    expect(writtenKeyStore()).toEqual({
      backend: "vault",
      address: "https://vault.example.org:8200",
      path: "alcove/agency-c",
      auth: { method: "kubernetes", role: "alcove-other" },
    });
    expect(
      fs.readFileSync(configFile, "utf8").match(/^(key_store|keyStore):/gm),
    ).toEqual(["key_store:"]);
  });

  test("--unset key_store removes a block spelled keyStore", async () => {
    seed(FILEDROP + CAMEL_CASE_BLOCK);
    expect((await runSet(["--unset", "key_store"])).exit).toBe("");
    expect(fs.readFileSync(configFile, "utf8")).toBe(FILEDROP);
  });

  test("--unset key_store beside its fields replaces the block whole", async () => {
    seed(FILEDROP);
    expect((await runSet([...KEY_STORE, "key_store.mount=kv"])).exit).toBe("");
    expect((await runSet([...KEY_STORE, "--unset", "key_store"])).exit).toBe(
      "",
    );
    expect(writtenKeyStore()).not.toHaveProperty("mount");
  });
});
