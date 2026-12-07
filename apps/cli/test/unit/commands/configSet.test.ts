import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/core";
import type { FileSyncOptions } from "@alcove/core";

import { buildCli } from "../../../src/cliParser";
import { loadConfig } from "../../../src/config/exchangeConfig";
import {
  detachAnchorsAlong,
  editConfigInPlace,
} from "../../../src/config/persist";
import { saveKeyFile } from "../../../src/keyFile";
import { parseSensitiveYaml } from "../../../src/sensitiveFile";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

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

/** An sftp configuration whose credential references name real files. */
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
    password: "@${password}"
    path: /drop
    provision:
      host: wake.example.org
      auth:
        bearer: "@${wakeToken}" # the wake call's token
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
      "/run/signing/identity.json",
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
        identityFile: "/run/signing/identity.json",
      },
    });
    expect(spec.authentication.tokenMaxAgeDays).toBe(90);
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
    "writes the file owner-only",
    async () => {
      seed(FILEDROP);
      fs.chmodSync(configFile, 0o644);
      expect((await runSet(["--peer-timeout", "5m"])).exit).toBe("");
      expect(fs.statSync(configFile).mode & 0o777).toBe(0o600);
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
    expect(
      (await runSet(["--identity-file", "/run/signing/identity.json"])).exit,
    ).toBe("");
    expect(loaded().signing?.identityFile).toBe("/run/signing/identity.json");
  });

  test("is refused, never replaced, where the file names one", async () => {
    const text = `${FILEDROP}signing:\n  mode: certificate\n  identity_file: /run/signing/ours.json\n`;
    seed(text);
    const { exit, stderr } = await runSet([
      "--identity-file",
      "/run/signing/other.json",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("already names a signing identity file");
    expect(fs.readFileSync(configFile, "utf8")).toBe(text);
  });

  test("is refused, never removed, where the file names one", async () => {
    const text = `${FILEDROP}signing:\n  mode: certificate\n  identity_file: /run/signing/ours.json\n`;
    seed(text);
    const { exit } = await runSet(["--unset", "identity-file"]);
    expect(exit).toBe("exit:64");
    expect(fs.readFileSync(configFile, "utf8")).toBe(text);
  });

  test("the value the file names is no change", async () => {
    const text = `${FILEDROP}signing:\n  mode: certificate\n  identity_file: /run/signing/ours.json\n`;
    seed(text);
    const { exit, stderr } = await runSet([
      "--identity-file",
      "/run/signing/ours.json",
    ]);
    expect(exit).toBe("");
    expect(stderr).toContain("nothing was written");
  });
});

describe("an edit to an anchored value", () => {
  const OTHER_FINGERPRINT = `${"A".repeat(42)}A`;

  /** {@link FILEDROP} with `retention_disposition: &shared <value>` ahead of the terms. */
  function anchoredDisposition(value: string, rest: string): string {
    return FILEDROP.replace(
      "linkage_terms:\n",
      `retention_disposition: &shared ${value}\nlinkage_terms:\n`,
    ).concat(rest);
  }

  function changeLines(stderr: string): string[] {
    return stderr.split("\n").filter((line) => line.startsWith("  "));
  }

  test("leaves the terms that alias an option at their old value", async () => {
    seed(
      FILEDROP.replace(
        "  path: /mnt/share/drop\n",
        "  path: /mnt/share/drop\n  options:\n    retain_files: &flag false # ours\n",
      )
        .replace(
          "share_with_partner: false",
          "share_with_partner: *flag # agreed",
        )
        .replace("deduplicate: false", "deduplicate: *flag"),
    );
    const { exit, stderr } = await runSet(["--retain-files"]);
    expect(exit).toBe("");
    expect(loadedOptions().retainFiles).toBe(true);
    expect(loaded().linkageTerms).toMatchObject({
      output: { shareWithPartner: false },
      deduplicate: false,
    });
    const written = fs.readFileSync(configFile, "utf8");
    expect(written).toContain("    share_with_partner: false # agreed\n");
    expect(written).toContain("  deduplicate: false\n");
    expect(changeLines(stderr)).toEqual([
      "  connection.options.retain_files: false -> true",
      expect.stringContaining("connection.options.lockless_rendezvous:"),
      expect.stringContaining("connection.options.timestamp_in_filename:"),
    ]);
  });

  test("leaves linkage_terms.identity at its old value", async () => {
    seed(
      FILEDROP.replace(
        "linkage_terms:\n",
        "retention_disposition: &who Test Party\nlinkage_terms:\n",
      ).replace("identity: Test Party", "identity: *who"),
    );
    const { exit, stderr } = await runSet([
      "retention_disposition=Records office",
    ]);
    expect(exit).toBe("");
    expect(loaded().retentionDisposition).toBe("Records office");
    expect(loaded().linkageTerms?.identity).toBe("Test Party");
    expect(changeLines(stderr)).toEqual([
      expect.stringMatching(/^ {2}retention_disposition: .* -> /),
    ]);
  });

  test("leaves signing.identity_file at its old value", async () => {
    seed(
      anchoredDisposition(
        "/run/signing/ours.json",
        "signing:\n  mode: certificate\n  identity_file: *shared\n",
      ),
    );
    const { exit, stderr } = await runSet([
      "retention_disposition=/run/signing/other.json",
    ]);
    expect(exit).toBe("");
    expect(loaded().retentionDisposition).toBe("/run/signing/other.json");
    expect(loaded().signing?.identityFile).toBe("/run/signing/ours.json");
    expect(changeLines(stderr)).toHaveLength(1);
  });

  test("leaves signing.partner_fingerprint at its old value", async () => {
    seed(
      anchoredDisposition(
        PARTNER_FINGERPRINT,
        "signing:\n  mode: certificate\n  partner_fingerprint: *shared\n",
      ),
    );
    const { exit, stderr } = await runSet([
      `retention_disposition=${OTHER_FINGERPRINT}`,
    ]);
    expect(exit).toBe("");
    expect(loaded().retentionDisposition).toBe(OTHER_FINGERPRINT);
    expect(loaded().signing?.partnerFingerprint).toBe(PARTNER_FINGERPRINT);
    expect(changeLines(stderr)).toHaveLength(1);
  });

  test("an anchor with no alias takes the value given", async () => {
    seed(anchoredDisposition("Filed", ""));
    expect((await runSet(["retention_disposition=Shredded"])).exit).toBe("");
    expect(loaded().retentionDisposition).toBe("Shredded");
  });

  test("removing an anchored value leaves its aliases at that value", async () => {
    seed(
      FILEDROP.replace(
        "linkage_terms:\n",
        "retention_disposition: &who Test Party\nlinkage_terms:\n",
      ).replace("identity: Test Party", "identity: *who"),
    );
    expect((await runSet(["--unset", "retention_disposition"])).exit).toBe("");
    expect(loaded().retentionDisposition).toBeUndefined();
    expect(loaded().linkageTerms?.identity).toBe("Test Party");
  });

  test("detaches an anchored collection the path passes through", () => {
    fs.writeFileSync(
      configFile,
      [
        "outer: &outer",
        "  inner: &inner",
        "    value: &value 1 # on the anchor",
        "    other: 2",
        "copy_of_outer: *outer",
        "copy_of_inner: *inner # on the alias",
        "copy_of_value: *value",
        "",
      ].join("\n"),
    );
    const keyPath = ["outer", "inner", "value"];
    const written = editConfigInPlace(
      configFile,
      (doc) => {
        detachAnchorsAlong(doc, keyPath);
        doc.setIn(keyPath, 5);
      },
      { write: false },
    );
    expect(parseSensitiveYaml(written, "test document")).toEqual({
      outer: { inner: { value: 5, other: 2 } },
      copy_of_outer: { inner: { value: 1, other: 2 } },
      copy_of_inner: { value: 1, other: 2 },
      copy_of_value: 1,
    });
    expect(written).not.toContain("&");
    expect(written).not.toContain("*");
    expect(written).toContain("# on the alias\n");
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
