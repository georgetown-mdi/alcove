import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import {
  CHECK_PROBLEMS_EXIT_CODE,
  type CheckOutput,
} from "@alcove/cli-contract";

import { settingsUnreadByRelayCommands } from "@alcove/party-files/configFilePaths";

import { buildCli } from "../../../src/cliParser";
import { readExistingAcceptConfig } from "../../../src/commands/accept";
import { loadConfig } from "../../../src/config/exchangeConfig";
import { connectionFromURL } from "../../../src/connectionFromUrl";
import { saveKeyFile } from "../../../src/keyFile";
import { readPartnershipConfig } from "../../../src/termsUpdateFiles";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

// A setting no run can use gets one answer from every command that reads the
// file: `alcove check` lists it, and `exchange` and an offline `invite` refuse
// the file in the same words, before anything is written. `config set` warns of
// one its edit leaves alone and refuses to write one.

const SECRET = "hunter2";

const LINKAGE_TERMS = {
  version: "1.0.0",
  identity: "Agency A",
  date: "2025-01-01",
  algorithm: "psi",
  linkage_strategy: "cascade",
  output: { expects_output: true, share_with_partner: true },
  deduplicate: false,
  linkage_fields: [{ name: "ssn", type: "ssn" }],
  linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

let dir: string;
let configFile: string;
let keyFile: string;
let input: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-unusable-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  fs.writeFileSync(path.join(dir, "names"), SECRET);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeConfig(config: object): void {
  fs.writeFileSync(configFile, YAML.stringify(config));
}

function writeKey(): void {
  saveKeyFile(keyFile, {
    sharedSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM",
  });
}

async function run(...args: string[]): Promise<{
  exit: string;
  exitCode: number | string | null | undefined;
  stdout: string;
  stderr: string;
}> {
  const consoleErrors: string[] = [];
  const consoleSpy = vi
    .spyOn(console, "error")
    .mockImplementation((...parts: unknown[]) => {
      consoleErrors.push(parts.map(String).join(" "));
    });
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  let exitCode: number | string | null | undefined;
  try {
    await buildCli([...args]).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    exitCode = process.exitCode;
    process.exitCode = undefined;
    stdio.restore();
    exitSpy.mockRestore();
    consoleSpy.mockRestore();
  }
  return {
    exit,
    exitCode,
    stdout: stdio.stdoutWrites.join(""),
    stderr: [...stdio.stderrWrites, ...consoleErrors].join("\n"),
  };
}

function sftpConfig(server: object): object {
  return {
    connection: {
      channel: "sftp",
      server: { host: "sftp.invalid", username: "agency-a", ...server },
    },
    linkage_terms: LINKAGE_TERMS,
  };
}

function stepConfig(step: object): object {
  return {
    connection: { channel: "filedrop", path: os.tmpdir() },
    linkage_terms: LINKAGE_TERMS,
    standardization: [{ output: "ssn", input: "ssn", steps: [step] }],
  };
}

const CASES: Array<{ name: string; config: object; setting: string }> = [
  {
    name: "the host",
    config: sftpConfig({ host: `sftp://bob:${SECRET}@sftp.invalid/drop` }),
    setting: "connection.server.host",
  },
  {
    name: "the key path",
    config: sftpConfig({ private_key: `/keys/${SECRET}` }),
    setting: "connection.server.private_key",
  },
  {
    name: "a cleaning pattern",
    config: stepConfig({
      function: "replace_regex",
      params: { pattern: "[A-" },
    }),
    setting: "standardization.0.steps.0.params",
  },
  {
    name: "a provider option",
    config: {
      connection: {
        channel: "sftp",
        server: { host: "sftp.invalid", username: "agency-a" },
        provider_options: { keepaliveInterval: SECRET },
      },
      linkage_terms: LINKAGE_TERMS,
    },
    setting: "connection.provider_options",
  },
  ...[
    { kind: "cipher", form: "one name", value: SECRET },
    { kind: "hmac", form: "one @path", value: "@names" },
    { kind: "kex", form: "a blank value", value: null },
    { kind: "compress", form: "a number", value: 1 },
  ].map(({ kind, form, value }) => ({
    name: `${form} where ${kind} takes a list`,
    config: {
      connection: {
        channel: "sftp",
        server: { host: "sftp.invalid", username: "agency-a" },
        provider_options: { algorithms: { [kind]: value } },
      },
      linkage_terms: LINKAGE_TERMS,
    },
    setting: "connection.provider_options",
  })),
  {
    name: "a host key pin naming no file",
    config: sftpConfig({ host_key_fingerprint: "@" }),
    setting: "connection.server.host_key_fingerprint",
  },
  {
    name: "a host key pin in a list naming no file",
    config: sftpConfig({ host_key_fingerprint: ["@"] }),
    setting: "connection.server.host_key_fingerprint.0",
  },
  {
    name: "a provider option naming no file",
    config: {
      connection: {
        channel: "sftp",
        server: { host: "sftp.invalid", username: "agency-a" },
        provider_options: { algorithms: { cipher: ["@"] } },
      },
      linkage_terms: LINKAGE_TERMS,
    },
    setting: "connection.provider_options",
  },
  {
    name: "the date format",
    config: stepConfig({
      function: "parse_date",
      params: { input_format: "YYY-MM-DDD" },
    }),
    setting: "standardization.0.steps.0.params",
  },
];

describe.each(CASES)("every command agrees on $name", ({ config, setting }) => {
  async function checkReason(): Promise<string> {
    const { exit, exitCode, stdout, stderr } = await run(
      "check",
      "--json",
      `--config-file=${configFile}`,
    );
    expect(exit, stderr).toBe("");
    expect(exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
    const { problems } = JSON.parse(stdout) as CheckOutput;
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      setting,
      cause: {
        kind: "settingUnusable",
        reason: expect.stringMatching(/[^.]\.$/) as string,
      },
      remedy: { kind: "changeSetting", setting },
    });
    const { cause } = problems[0];
    // The refusal ends the sentence itself.
    return cause.kind === "settingUnusable" ? cause.reason.slice(0, -1) : "";
  }

  test("check lists it, config set warns of it, and exchange refuses it in those words", async () => {
    writeConfig(config);
    writeKey();
    const before = fs.readFileSync(configFile, "utf8");
    const filesBefore = fs.readdirSync(dir).sort();
    const refusal = `${setting}: ${await checkReason()}`;
    const set = await run(
      "config",
      "set",
      `--config-file=${configFile}`,
      "connection.options.poll_interval_ms=30000",
    );
    expect(set.exit).toBe("");
    expect(fs.readFileSync(configFile, "utf8")).toContain("30000");
    writeConfig(config);
    const exchange = await run(
      "exchange",
      `--config-file=${configFile}`,
      input,
      path.join(dir, "out.csv"),
    );
    expect(exchange.exit).toBe("exit:64");
    for (const { stderr } of [set, exchange]) {
      expect(stderr).toContain(refusal);
      expect(stderr).not.toContain(SECRET);
      expect(stderr).not.toMatch(/[^.]\.\.(?:[^./]|$)/m);
    }
    expect(refusal).not.toContain(SECRET);
    expect(fs.readFileSync(configFile, "utf8")).toBe(before);
    expect(fs.readdirSync(dir).sort()).toEqual(filesBefore);
  });

  test("an offline invite refuses it and writes no key", async () => {
    writeConfig(config);
    const { exit, stdout, stderr } = await run(
      "invite",
      `--config-file=${configFile}`,
      input,
    );
    expect(exit).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain(setting);
    expect(stderr).not.toContain(SECRET);
    expect(fs.existsSync(keyFile)).toBe(false);
  });
});

describe("alcove config set", () => {
  test("corrects a setting no run can use", async () => {
    writeConfig(sftpConfig({ host: "sftp.invalid:2222" }));
    const { exit } = await run(
      "config",
      "set",
      `--config-file=${configFile}`,
      "connection.server.host=sftp.invalid",
      "connection.server.port=2222",
    );
    expect(exit).toBe("");
    expect(fs.readFileSync(configFile, "utf8")).toContain("port: 2222");
  });

  const everyKind = sftpConfig({
    host: "sftp.invalid:22",
    username: "",
    private_key: "/keys/id",
    private_key_passphrase: "@",
    provision: { host: "https://h.invalid" },
  }) as { connection: object };
  Object.assign(everyKind.connection, {
    options: { peer_id: "a/b", timestamp_in_filename: true },
  });

  const CORRECTIONS = [
    ["connection.server.host", "sftp.invalid"],
    ["connection.server.username", "agency-a"],
    ["connection.server.private_key", "@id"],
    ["connection.server.private_key_passphrase", "@phrase"],
    ["connection.server.provision.host", "h.invalid"],
    ["connection.options.peer_id", "site-a"],
  ];
  const warnedOf = (stderr: string): string[] =>
    CORRECTIONS.map(([name]) => name).filter((name) =>
      stderr
        .replace("connection.options: peer_id", "connection.options.peer_id")
        .match(new RegExp(`correct this in the file: ${name}\\b`)),
    );

  test("corrects several one at a time, warning of each one left", async () => {
    writeConfig(everyKind);
    for (const [index, [name, value]] of CORRECTIONS.entries()) {
      const { exit, stderr } = await run(
        "config",
        "set",
        `--config-file=${configFile}`,
        `${name}=${value}`,
      );
      expect(exit, stderr).toBe("");
      expect(warnedOf(stderr)).toEqual(
        CORRECTIONS.slice(index + 1).map(([left]) => left),
      );
      expect(stderr).not.toContain("/keys/id");
    }
  });

  test("refuses the unusable value it writes, naming it and none it leaves alone", async () => {
    writeConfig(everyKind);
    const before = fs.readFileSync(configFile, "utf8");
    const { exit, stderr } = await run(
      "config",
      "set",
      `--config-file=${configFile}`,
      "connection.server.host=other.invalid:22",
    );
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      "Correct connection.server.host, then run the command again.",
    );
    expect(stderr).not.toContain("connection.server.username");
    expect(fs.readFileSync(configFile, "utf8")).toBe(before);
  });

  test("refuses to write a host key pin that is an @ alone", async () => {
    writeConfig(sftpConfig({}));
    const before = fs.readFileSync(configFile, "utf8");
    const { exit, stderr } = await run(
      "config",
      "set",
      `--config-file=${configFile}`,
      "connection.server.host_key_fingerprint=@",
    );
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      "Correct connection.server.host_key_fingerprint, then run",
    );
    expect(fs.readFileSync(configFile, "utf8")).toBe(before);
  });

  const KEEP = ["retention_disposition=Kept 7 years"];
  const UNSET = ["--unset", "connection.options.poll_interval_ms"];

  test.each([
    ["an unknown setting", "poll_interval", 5000, KEEP],
    ["an unknown setting", "poll_interval", 5000, UNSET],
    ["a value of the wrong kind", "poll_interval_ms", "soon", KEEP],
  ])(
    "refuses an edit that leaves the file with %s (%s: %s, %j)",
    async (_label, setting, value, edit) => {
      const config = sftpConfig({}) as { connection: object };
      Object.assign(config.connection, { options: { [setting]: value } });
      writeConfig(config);
      const before = fs.readFileSync(configFile, "utf8");
      const { exit, stderr } = await run(
        "config",
        "set",
        `--config-file=${configFile}`,
        ...edit,
      );
      expect(exit).toBe("exit:64");
      expect(stderr).toContain("still would not load");
      expect(stderr).toContain(setting);
      expect(fs.readFileSync(configFile, "utf8")).toBe(before);
    },
  );

  test("removes a value of the wrong kind from a file that did not load", async () => {
    const config = sftpConfig({}) as { connection: object };
    Object.assign(config.connection, { options: { poll_interval_ms: "soon" } });
    writeConfig(config);
    const { exit } = await run(
      "config",
      "set",
      `--config-file=${configFile}`,
      ...UNSET,
    );
    expect(exit).toBe("");
    expect(fs.readFileSync(configFile, "utf8")).not.toContain("soon");
  });

  test("corrects one beside a cleaning step it cannot, and names the step", async () => {
    const config = {
      ...sftpConfig({ host: "sftp.invalid:22" }),
      standardization: [
        { output: "ssn", input: "ssn", steps: [{ function: "trim" }] },
      ],
    };
    writeConfig(config);
    const { exit, stderr } = await run(
      "config",
      "set",
      `--config-file=${configFile}`,
      "connection.server.host=sftp.invalid",
    );
    expect(exit).toBe("");
    expect(stderr).toContain("standardization.0.steps.0.function: ");
    expect(fs.readFileSync(configFile, "utf8")).not.toContain("invalid:22");
    const again = await run(
      "config",
      "set",
      `--config-file=${configFile}`,
      "connection.options.peer_id=a/b",
      "connection.options.timestamp_in_filename=true",
    );
    expect(again.exit).toBe("exit:64");
    expect(again.stderr).toContain("connection.options.peer_id");
  });

  test("refuses to write one, and leaves the file as it was", async () => {
    writeConfig(sftpConfig({}));
    const before = fs.readFileSync(configFile, "utf8");
    const { exit, stderr } = await run(
      "config",
      "set",
      `--config-file=${configFile}`,
      "connection.server.host=sftp.invalid:2222",
    );
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("no run could use it with these settings");
    expect(fs.readFileSync(configFile, "utf8")).toBe(before);
  });
});

describe("a missing sftp username", () => {
  const config = {
    connection: { channel: "sftp", server: { host: "sftp.invalid" } },
    linkage_terms: LINKAGE_TERMS,
  };

  test("is a problem alcove check lists and a run refuses", async () => {
    writeConfig(config);
    writeKey();
    const checked = await run("check", `--config-file=${configFile}`);
    expect(checked.exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
    expect(checked.stdout).toContain(
      "  connection.server.username: A run refuses this setting: the SFTP username is not set.",
    );
    expect(() => loadConfig({ configFile, keyFile })).toThrow(
      "connection.server.username: the SFTP username is not set",
    );
  });

  test("is given by --server-username, as an empty one is replaced by it", () => {
    writeKey();
    for (const written of [config, sftpConfig({ username: "" })]) {
      writeConfig(written);
      expect(() =>
        loadConfig({ configFile, keyFile, serverUsername: "agency-a" }),
      ).not.toThrow();
    }
  });
});

test("--peer-id replaces a peer_id no run can use, and is held to the same rule", () => {
  writeKey();
  writeConfig({
    connection: {
      channel: "filedrop",
      path: dir,
      options: { timestamp_in_filename: true, peer_id: "a/b" },
    },
    linkage_terms: LINKAGE_TERMS,
  });
  expect(() => loadConfig({ configFile, keyFile })).toThrow(
    "peer_id is part of each file's name",
  );
  expect(() =>
    loadConfig({ configFile, keyFile, peerId: "site-a" }),
  ).not.toThrow();
  for (const peerId of ["c/d", "._site-a"])
    expect(() => loadConfig({ configFile, keyFile, peerId })).toThrow(
      "peer_id is part of each file's name",
    );
});

test("alcove check --relay asks no relay where a run refuses a setting", async () => {
  writeKey();
  writeConfig({
    connection: {
      channel: "webrtc",
      role: "inviter",
      server: { host: "peers.invalid" },
      turn: [{ url: "turn:relay.invalid:99999" }],
    },
    linkage_terms: LINKAGE_TERMS,
  });
  const { exitCode, stdout, stderr } = await run(
    "check",
    "--relay",
    `--config-file=${configFile}`,
  );
  expect(exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
  expect(stdout).toContain("1 problem found");
  expect(stderr).toContain("The relays were not checked");
});

test("alcove check --relay on a file with no relay says only that", async () => {
  writeKey();
  writeConfig(stepConfig({ function: "trim" }));
  const { exitCode, stderr } = await run(
    "check",
    "--relay",
    `--config-file=${configFile}`,
  );
  expect(exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
  expect(stderr).toContain("--relay has nothing to check");
  expect(stderr).not.toContain("The relays were not checked");
});

test("the relay commands refuse a relay port and nothing they do not read", () => {
  writeKey();
  const config = (port: number) => ({
    connection: {
      channel: "webrtc",
      role: "inviter",
      server: { host: "peers.invalid:443" },
      turn: [
        { url: "turn:a.invalid,b.invalid" },
        { url: `turn:relay.invalid:${port}` },
      ],
    },
    linkage_terms: LINKAGE_TERMS,
    standardization: [
      { output: "ssn", input: "ssn", steps: [{ function: "trim" }] },
    ],
  });
  const load = () =>
    loadConfig({ configFile, keyFile }, undefined, undefined, {
      unread: settingsUnreadByRelayCommands(),
    });
  writeConfig(config(3478));
  expect(load).not.toThrow();
  writeConfig(config(99999));
  expect(load).toThrow("connection.turn.1.url: ");
});

describe("a relay url of more than a host and a port", () => {
  const relayConfig = (relays: object) => ({
    connection: {
      channel: "webrtc",
      role: "inviter",
      server: { host: "peers.invalid" },
      allowed_relays: ["ok.example.org"],
      ...relays,
    },
    linkage_terms: LINKAGE_TERMS,
  });
  const atTurn = (url: string) =>
    relayConfig({ stun: [], turn: [{ url }, { url: "turn:relay.invalid" }] });

  test.each([
    ["turn", atTurn(`turn:alice:${SECRET}:3478`)],
    ["turn", atTurn(`turn:alice:${SECRET}:relay.example.org:3478`)],
    ["stun", relayConfig({ stun: [`stun:alice:${SECRET}:3478`] })],
  ])(
    "is named by its place in %s and quoted by no command",
    async (list, config) => {
      writeConfig(config);
      const file = `--config-file=${configFile}`;
      const REFUSAL = `the ${list} url is not a host with at most one port`;
      for (const command of [
        // An offline invite needs no key beside the file.
        ["invite", file, input],
        ["check", file],
        ["check", "--json", file],
        ["check", "--relay", file],
        ["exchange", file, input, path.join(dir, "out.csv")],
        ["relay", "check", file],
        ["relay", "enroll", file],
        ["config", "set", file, "connection.options.peer_timeout_ms=30000"],
      ]) {
        if (command[0] !== "invite") writeKey();
        const { stdout, stderr } = await run(...command);
        const said = stdout + stderr;
        expect(said, command.join(" ")).toContain(REFUSAL);
        expect(said, command.join(" ")).toContain(`connection.${list}.0`);
        expect(said, command.join(" ")).not.toContain(SECRET);
      }
    },
  );

  test("a host, one with a port and an IPv6 address are refused by none", async () => {
    writeKey();
    for (const host of [
      "relay.invalid",
      "relay.invalid:3478",
      "[2001:db8::7]",
      "[2001:db8::7]:3478",
    ]) {
      writeConfig(atTurn(`turn:${host}`));
      const { stdout } = await run("check", `--config-file=${configFile}`);
      expect(stdout, host).toContain("no problems found");
      expect(() => loadConfig({ configFile, keyFile }), host).not.toThrow();
    }
  });
});

describe("alcove accept, an existing configuration", () => {
  const sources = { against: "the invitation", retryWith: "it" };

  test("a flag replaces a setting no run can use, as it does for a run", () => {
    const config = sftpConfig({ username: "" }) as { connection: object };
    Object.assign(config.connection, {
      options: { peer_id: "a/b", timestamp_in_filename: true },
    });
    writeConfig(config);
    expect(() => readExistingAcceptConfig(configFile, sources)).toThrow(
      "connection.server.username: the SFTP username is empty",
    );
    expect(
      readExistingAcceptConfig(configFile, sources, {
        serverUsername: "agency-a",
        peerId: "site-a",
      }),
    ).toBeDefined();
  });
});

describe("a terms update", () => {
  test("reads and writes a file with a setting no run can use beside the terms", () => {
    writeConfig(sftpConfig({ username: "" }));
    expect(readPartnershipConfig(configFile, { warn: () => {} })).toBeDefined();
  });
});

test.each([
  ["linkage_terms", { linkageTerms: LINKAGE_TERMS }],
  ["csv_delimiter", { csv_delimiter: ",", csvDelimiter: "|" }],
  [
    "identity_file",
    { signing: { mode: "certificate", identity_file: "a", identityFile: "b" } },
  ],
])("%s in both spellings is refused by check and invite", async (key, both) => {
  writeConfig({ linkage_terms: LINKAGE_TERMS, ...both });
  const invited = await run("invite", `--config-file=${configFile}`, input);
  expect(invited.exit).toBe("exit:64");
  expect(invited.stderr).toContain(key);
  expect(fs.existsSync(keyFile)).toBe(false);
  writeConfig({
    connection: { channel: "filedrop", path: dir },
    linkage_terms: LINKAGE_TERMS,
    ...both,
  });
  const checked = await run("check", `--config-file=${configFile}`);
  expect(checked.exit).toBe("exit:64");
  expect(checked.stderr).toContain(key);
});

describe("an offline invite, a connection block", () => {
  test.each([
    { connection: { channel: "file-drop", path: "/mnt/drop" } },
    { connection: "webrtc" },
    { connection: { path: "/mnt/drop" } },
  ])("$connection is refused, and no key is written", async (written) => {
    writeConfig({ ...written, linkage_terms: LINKAGE_TERMS });
    const { exit, stdout, stderr } = await run(
      "invite",
      `--config-file=${configFile}`,
      input,
    );
    expect(exit).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain(
      "connection.channel must be sftp, filedrop or webrtc",
    );
    expect(fs.existsSync(keyFile)).toBe(false);
  });

  test("a file with none makes an invitation", async () => {
    writeConfig({ linkage_terms: LINKAGE_TERMS });
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { exit } = await run("invite", `--config-file=${configFile}`, input);
    expect(exit).toBe("");
    expect(fs.existsSync(keyFile)).toBe(true);
  });
});

test.each(["--turn", "--stun"])(
  "alcove invite refuses a port no relay listens on in %s",
  async (flag) => {
    const { exit, stdout, stderr } = await run(
      "invite",
      `--config-file=${configFile}`,
      `${flag}=${flag.slice(2)}:relay.invalid:99999`,
      "wss://peers.invalid/",
      input,
    );
    expect(exit).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain(`${flag}: the ${flag.slice(2)} url names a port`);
    expect(fs.existsSync(configFile)).toBe(false);
    expect(fs.existsSync(keyFile)).toBe(false);
  },
);

test.each(["?x=1", "#x", "?", "#"])(
  "a file:// URL whose folder is followed by %s is refused",
  (rest) => {
    expect(() =>
      connectionFromURL(new URL(`file:///mnt/share${rest}`), {}),
    ).toThrow("write ? as %3F and # as %23");
  },
);

test("an empty --max-reconnect-attempts is refused, not read as 0", async () => {
  writeKey();
  writeConfig(stepConfig({ function: "trim_whitespace" }));
  const { exit, stderr } = await run(
    "exchange",
    `--config-file=${configFile}`,
    "--max-reconnect-attempts=",
    input,
  );
  expect(exit).toBe("exit:64");
  expect(stderr).toContain(
    "--max-reconnect-attempts must be a non-negative whole number; got an empty value",
  );
});

/** `config` with a Vault key store, and the `fetch` its sign-in would use. */
function writeVaultConfig(config: object) {
  const tokenFile = path.join(dir, "sa-token");
  fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
  writeConfig({
    ...config,
    key_store: {
      backend: "vault",
      address: "https://vault.invalid:8200",
      path: "alcove/agency-a",
      auth: {
        method: "kubernetes",
        role: "alcove-agency-a",
        service_account_token: `@${tokenFile}`,
      },
    },
  });
  const fetch = vi.fn(() => Promise.reject(new TypeError("fetch failed")));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("a run with a Vault key store", () => {
  test("refuses a setting no run can use before it contacts the store", async () => {
    const fetch = writeVaultConfig(sftpConfig({ host: "sftp.invalid:2222" }));
    const { exit, stderr } = await run(
      "exchange",
      `--config-file=${configFile}`,
      input,
    );
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("connection.server.host: the SFTP host is not");
    expect(fetch).not.toHaveBeenCalled();
  });

  test("goes on to the store where a flag replaces the setting", async () => {
    const fetch = writeVaultConfig(sftpConfig({ username: "" }));
    const { exit } = await run(
      "exchange",
      `--config-file=${configFile}`,
      "--server-username=agency-a",
      input,
    );
    expect(exit).toBe("exit:69");
    expect(fetch).toHaveBeenCalled();
  });

  test.each([
    ["server-username", "--server-username is empty; give your account name"],
    [
      "server-password",
      "--server-password is empty; give @ and the path of the file that holds " +
        "your password, or omit the flag.",
    ],
    [
      "server-private-key",
      "--server-private-key is empty; give @ and the path of your private key " +
        "file, or omit the flag.",
    ],
    ["peer-id", "--peer-id is empty; give this party's id"],
    ["server-provision", "--server-provision must be an https URL"],
  ])(
    "refuses an empty --%s before it contacts anything",
    async (flag, refusal) => {
      const fetch = writeVaultConfig(sftpConfig({}));
      const { exit, stderr } = await run(
        "exchange",
        `--config-file=${configFile}`,
        `--${flag}=`,
        input,
      );
      expect(exit).toBe("exit:64");
      expect(stderr).toContain(refusal);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  test("takes an empty --server-private-key-passphrase", async () => {
    const fetch = writeVaultConfig(sftpConfig({}));
    const { exit } = await run(
      "exchange",
      `--config-file=${configFile}`,
      "--server-private-key-passphrase=",
      input,
    );
    expect(exit).toBe("exit:69");
    expect(fetch).toHaveBeenCalled();
  });
});

describe.each(["server-password", "server-private-key"])(
  "an empty --%s is refused by",
  (flag) => {
    const url = "sftp://agency-a@sftp.invalid/drop";
    test.each([
      ["invite", ["invite", url]],
      ["accept", ["accept", url, "--consent-to-terms"]],
      ["a quick exchange", [url]],
    ])("%s", async (_, args) => {
      const { exit, stderr } = await run(
        ...args,
        ...(args[0] === "accept" ? ["an-invitation"] : []),
        input,
        "--identity=Agency A",
        `--${flag}=`,
      );
      expect(exit).toBe("exit:64");
      expect(stderr).toContain(`--${flag} is empty; give @ and the path of `);
    });
  },
);
