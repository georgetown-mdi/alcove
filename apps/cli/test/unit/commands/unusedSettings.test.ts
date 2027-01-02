import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import type { CheckOutput, CheckWarning } from "@alcove/cli-contract";

import { buildCli } from "../../../src/cliParser";
import { prepareDataset } from "../../../src/commands/exchange";
import { prepareRelayCheck } from "../../../src/commands/relayCheck";
import {
  loadConfig,
  type ExchangeConfigOptions,
} from "../../../src/config/exchangeConfig";
import {
  repeatedPayloadSend,
  shownWarning,
  unusedAuthentication,
} from "../../../src/config/unusedSettings";
import {
  NO_STUN_URL_WARNING,
  relaysLeftOutWarning,
} from "../../../src/connection/webrtc/weriftPeer";
import { saveKeyFile } from "../../../src/keyFile";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

// A well-formed setting nothing uses draws one warning line from a run, and
// `alcove check` shows the same line and finds no problem in it.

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

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-unused-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  saveKeyFile(keyFile, {
    sharedSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM",
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeConfig(connection: object, rest: object = {}): void {
  fs.writeFileSync(
    configFile,
    YAML.stringify({ connection, linkage_terms: LINKAGE_TERMS, ...rest }),
  );
}

const sftp = (rest: object = {}) => ({
  channel: "sftp",
  server: { host: "sftp.invalid", username: "agency-a" },
  ...rest,
});

const filedrop = (rest: object = {}) => ({
  channel: "filedrop",
  path: dir,
  ...rest,
});

const webrtc = (rest: object = {}, server: object = {}) => ({
  channel: "webrtc",
  role: "inviter",
  server: { host: "peers.invalid", ...server },
  ...rest,
});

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

async function checkWarnings(): Promise<CheckWarning[] | undefined> {
  const { exit, exitCode, stdout, stderr } = await run(
    "check",
    "--json",
    `--config-file=${configFile}`,
  );
  expect(exit, stderr).toBe("");
  expect(exitCode).toBeUndefined();
  const output = JSON.parse(stdout) as CheckOutput;
  expect(output.problems).toEqual([]);
  return output.warnings;
}

/** What `run` writes to stderr at `warn`, one entry a line. */
async function warningsOf(
  body: () => unknown,
): Promise<{ lines: string[]; text: string }> {
  const stdio = captureStdio();
  try {
    await body();
  } finally {
    stdio.restore();
  }
  const text = stdio.stderrWrites.join("");
  return {
    lines: text.split("\n").filter((line) => /\bWARN\b/.test(line)),
    text,
  };
}

const CASES: Array<{
  name: string;
  connection: () => object;
  rest?: object;
  setting: string;
  says: string;
}> = [
  {
    name: "a provider option Alcove does not know",
    connection: () =>
      sftp({
        provider_options: { keepaliveInterval: 10000, readyTimeout: SECRET },
      }),
    setting: "connection.provider_options.readyTimeout",
    says: "use one of keepaliveInterval, keepaliveCountMax, strictVendor, algorithms.",
  },
  {
    name: "a provider option with its value run into its name",
    connection: () =>
      sftp({ provider_options: { [`password:${SECRET}`]: null } }),
    setting: "connection.provider_options.password:",
    says: "the run connects without it",
  },
  {
    name: "a kind of algorithm that cannot be set",
    connection: () =>
      sftp({
        provider_options: {
          algorithms: { cipher: ["aes256-ctr"], serverHostKey: ["ssh-rsa"] },
        },
      }),
    setting: "connection.provider_options.algorithms.serverHostKey",
    says: "use one of cipher, hmac, kex, compress.",
  },
  ...["cipher", "hmac", "kex", "compress"].flatMap((kind) =>
    [
      { form: "an empty list", value: [] },
      { form: "an empty map", value: {} },
      { form: "a map of another key", value: { only: [SECRET] } },
    ].map(({ form, value }) => ({
      name: `${form} of ${kind} algorithms`,
      connection: () =>
        sftp({ provider_options: { algorithms: { [kind]: value } } }),
      setting: `connection.provider_options.algorithms.${kind}`,
      says:
        "narrows nothing: the run offers the SFTP library's default " +
        "algorithms of this kind. List the algorithms to offer, or remove it.",
    })),
  ),
  {
    name: "provider options on webrtc",
    connection: () =>
      webrtc({ provider_options: { keepaliveInterval: "often" } }),
    setting: "connection.provider_options",
    says: "is not used on a webrtc connection",
  },
  {
    name: "a username on webrtc",
    connection: () => webrtc({}, { username: SECRET }),
    setting: "connection.server.username",
    says: "set connection.server.key",
  },
  {
    name: "an age for old files without retain_files",
    connection: () =>
      filedrop({ options: { ignore_files_older_than_ms: 60000 } }),
    setting: "connection.options.ignore_files_older_than_ms",
    says: "set connection.options.retain_files to true",
  },
  {
    name: "an age written in camelCase",
    connection: () => filedrop({ options: { ignoreFilesOlderThanMs: 60000 } }),
    setting: "connection.options.ignoreFilesOlderThanMs",
    says: "set connection.options.retain_files to true",
  },
  {
    name: "provider options on webrtc written in camelCase",
    connection: () => webrtc({ providerOptions: { keepaliveInterval: 1 } }),
    setting: "connection.providerOptions",
    says: "is not used on a webrtc connection",
  },
  {
    name: "a shared secret written in camelCase",
    connection: () => filedrop(),
    rest: { authentication: { sharedSecret: SECRET } },
    setting: "authentication.sharedSecret",
    says: "from the key file. Remove it from the config file: anyone",
  },
  {
    name: "a shared secret",
    connection: () => filedrop(),
    rest: { authentication: { shared_secret: SECRET } },
    setting: "authentication.shared_secret",
    says: "from the key file. Remove it from the config file: anyone",
  },
  {
    name: "an expiration date",
    connection: () => filedrop(),
    rest: { authentication: { expires: "soon" } },
    setting: "authentication.expires",
    says: "from the key file. Remove it from the config file.",
  },
  {
    name: "a payload column listed twice",
    connection: () => filedrop(),
    rest: {
      linkage_terms: {
        ...LINKAGE_TERMS,
        payload: { send: [{ name: "dob" }, { name: "dob" }] },
      },
    },
    setting: "linkage_terms.payload.send",
    says: "Listed again: dob.",
  },
  {
    name: "a column marked sent under a role that is never sent",
    connection: () => filedrop(),
    rest: {
      metadata: [
        { name: "ssn", type: "ssn", role: "linkage", is_payload: true },
        { name: "notes", type: "other", role: "ignored", is_payload: true },
        { name: "memo", type: "other", role: "ignored", is_payload: false },
      ],
    },
    setting: "metadata",
    says: "set its role to payload. To keep it back, set is_payload to false. Not sent: notes.",
  },
];

describe.each(CASES)("$name", ({ connection, rest, setting, says }) => {
  test("draws one line from a run, and check shows it and no problem", async () => {
    writeConfig(connection(), rest);
    const warnings = await checkWarnings();
    expect(warnings).toEqual([
      { setting, message: expect.stringContaining(says) as string },
    ]);
    const { message } = warnings![0];
    expect(message.startsWith(setting)).toBe(true);
    expect(message).not.toContain(SECRET);

    const report = await run("check", `--config-file=${configFile}`);
    expect(report.stdout).toContain("no problems found");
    expect(report.stdout.split("\n")).toContain(shownWarning(message));

    const { lines, text } = await warningsOf(() =>
      loadConfig({ configFile, keyFile }),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(shownWarning(message));
    expect(text).not.toContain(SECRET);
  });
});

test("a configuration that uses all it writes draws no warning", async () => {
  fs.writeFileSync(path.join(dir, "cipher"), "aes256-gcm@openssh.com\n");
  writeConfig(
    sftp({
      provider_options: {
        algorithms: {
          kex: ["ecdh-sha2-nistp256"],
          cipher: ["@cipher"],
          hmac: { remove: ["hmac-sha1"] },
          compress: { prepend: ["none"] },
        },
      },
      options: {
        retain_files: true,
        lockless_rendezvous: true,
        timestamp_in_filename: true,
        ignore_files_older_than_ms: 60000,
      },
    }),
  );
  expect(await checkWarnings()).toBeUndefined();
  const { lines } = await warningsOf(() => loadConfig({ configFile, keyFile }));
  expect(lines).toEqual([]);
});

test("a provision block with mode: create does nothing", async () => {
  const provision = {
    mode: "create",
    host: "api.invalid",
    auth: { bearer: "@absent.token" },
  };
  const message =
    "connection.server.provision does nothing with mode: create: the run " +
    "calls no endpoint and uses the server in connection.server. Remove the " +
    "whole block.";
  for (const connection of [
    sftp({
      server: { host: "sftp.invalid", username: "agency-a", provision },
    }),
    webrtc({}, { provision }),
  ]) {
    writeConfig(connection);
    expect(await checkWarnings()).toEqual([
      { setting: "connection.server.provision", message },
    ]);
    const { lines } = await warningsOf(() =>
      loadConfig({ configFile, keyFile }),
    );
    expect(lines).toEqual([expect.stringContaining(message)]);
  }
});

test("a flag that puts a setting to use ends its warning", async () => {
  writeConfig(filedrop({ options: { ignore_files_older_than_ms: 60000 } }));
  const { lines } = await warningsOf(() =>
    loadConfig({ configFile, keyFile, retainFiles: true }),
  );
  expect(lines).toEqual([]);
});

describe("--ignore-files-older-than without retain mode", () => {
  const FLAG_LINE =
    "--ignore-files-older-than is not used: the run does not keep exchange " +
    "files, so it ignores none by age. Leave the flag out, or add " +
    "--retain-files.";

  test("is named by its flag where the file does not write the setting", async () => {
    for (const connection of [filedrop(), sftp()]) {
      writeConfig(connection);
      const { lines } = await warningsOf(() =>
        loadConfig({ configFile, keyFile, ignoreFilesOlderThan: 3600 }),
      );
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(FLAG_LINE);
    }
  });

  test.each([
    ["a quick exchange", (url: string) => [url]],
    ["an online invite", (url: string) => ["invite", url]],
  ])("draws the same line from %s", async (_name, command) => {
    const input = path.join(dir, "in.csv");
    // An input neither command can read ends it once its flags are judged.
    const { exit, stderr } = await run(
      ...command(`file://${path.join(dir, "shared")}`),
      input,
      "--identity=Agency A",
      "--ignore-files-older-than=1h",
      `--config-file=${configFile}`,
      `--key-file=${keyFile}.new`,
    );
    expect(exit).not.toBe("");
    expect(stderr.split(FLAG_LINE)).toHaveLength(2);
  });

  test("a file that keeps its files draws no line for a run given --no-retain-files", async () => {
    writeConfig(
      filedrop({
        options: {
          retain_files: true,
          lockless_rendezvous: true,
          timestamp_in_filename: true,
          ignore_files_older_than_ms: 60000,
        },
      }),
    );
    const { lines } = await warningsOf(() =>
      loadConfig({ configFile, keyFile, retainFiles: false }),
    );
    expect(lines).toEqual([]);
  });
});

test("a key kept in Vault is named as the source", () => {
  const expires = { key: "expires", written: "expires" };
  expect(unusedAuthentication([expires], "vault")[0].message).toContain(
    "from the Vault secret",
  );
});

test("a repeated column is found under either spelling of the block", () => {
  const terms = { payload: { send: [{ name: "a" }, { name: "a" }] } };
  expect(repeatedPayloadSend({ linkageTerms: terms })).toHaveLength(1);
  expect(repeatedPayloadSend({ linkage_terms: terms })).toHaveLength(1);
  expect(repeatedPayloadSend({})).toEqual([]);
});

describe("an empty stun list", () => {
  test("is in check in the words a run warns with", async () => {
    writeConfig(webrtc({ stun: [] }));
    expect(await checkWarnings()).toEqual([
      { setting: "connection.stun", message: NO_STUN_URL_WARNING },
    ]);
  });

  test("is reported at allowed_relays where that left out every relay", async () => {
    writeConfig(
      webrtc({
        stun: [],
        allowed_relays: ["relay.other.invalid"],
        invitation_relay: { turn: ["turn:relay.invalid"] },
      }),
    );
    const [warning, ...others] = (await checkWarnings())!;
    expect(others).toEqual([]);
    expect(warning).toEqual({
      setting: "connection.allowed_relays",
      message: relaysLeftOutWarning(["turn:relay.invalid"], true),
    });
    const report = await run("check", `--config-file=${configFile}`);
    expect(report.stdout.split("\n")).toContain(shownWarning(warning.message));
  });

  test.each([
    ["the report", []],
    ["--json", ["--json"]],
  ])(
    "draws no line in %s while a turn entry is refused, whose url may hold a credential",
    async (_name, flags) => {
      writeConfig(
        webrtc({
          stun: [],
          allowed_relays: ["ok.example.org"],
          turn: [{ url: "turn:alice:TURNCREDSECRET" }],
        }),
      );
      const { stdout, stderr } = await run(
        "check",
        ...flags,
        `--config-file=${configFile}`,
      );
      expect(stdout).toContain("the turn url names a port");
      expect(stdout + stderr).not.toContain("TURNCREDSECRET");
      expect(stdout).not.toContain("connection.allowed_relays");
    },
  );

  test.each<[string, object]>([
    ["the run's own TURN relay answers in its place", { turn: ["udp"] }],
    ["a provider names the relays", { turn: ["provider"] }],
    ["the invitation names a stun url", { invited: true }],
    ["the setting is left out", { absent: true }],
  ])("is not in check where %s", async (_name, given) => {
    const { turn, invited, absent } = given as {
      turn?: string[];
      invited?: boolean;
      absent?: boolean;
    };
    writeConfig(
      webrtc({
        ...(absent !== true && { stun: [] }),
        ...(turn?.[0] === "udp" && {
          turn: [{ url: "turn:relay.invalid", username: "u", credential: "c" }],
        }),
        ...(turn?.[0] === "provider" && {
          turn: [{ provider: "cloudflare", key_id: "k", api_token: "t" }],
        }),
        ...(invited === true && {
          invitation_relay: { stun: ["stun:stun.invalid"] },
        }),
      }),
    );
    expect(await checkWarnings()).toBeUndefined();
  });
});

test("a payload column the input lacks draws a line from the run that reads it", async () => {
  const terms = {
    ...LINKAGE_TERMS,
    payload: { send: [{ name: "dob" }, { name: "ssn" }] },
  };
  writeConfig(filedrop(), { linkage_terms: terms });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n223456789\n");
  const { lines } = await warningsOf(async () => {
    const { connection, linkageTerms } = loadConfig({ configFile, keyFile });
    await prepareDataset(
      { linkageTerms },
      undefined,
      input,
      undefined,
      connection,
    );
  });
  const named = lines.filter((line) => line.includes("payload.send"));
  expect(named).toHaveLength(1);
  expect(named[0]).toContain("Not in the input file: dob.");
});

describe("server flags on a shared folder", () => {
  const FLAGS: Array<[string, Partial<ExchangeConfigOptions>]> = [
    ["--server-username", { serverUsername: SECRET }],
    ["--server-port", { serverPort: 22 }],
    ["--server-password", { serverPassword: SECRET }],
  ];

  test.each(FLAGS)("%s draws one line naming it", async (flag, options) => {
    writeConfig(filedrop());
    const { lines, text } = await warningsOf(() =>
      loadConfig({ configFile, keyFile, ...options }),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`${flag} is not used`);
    expect(text).not.toContain(SECRET);
  });

  test("draw none on sftp", async () => {
    writeConfig(sftp());
    const { lines } = await warningsOf(() =>
      loadConfig({ configFile, keyFile, serverUsername: "b", serverPort: 22 }),
    );
    expect(lines).toEqual([]);
  });
});

test("check --relay leaves the warnings to the report", async () => {
  const turn = [{ url: "turn:relay.invalid", username: "u", credential: "c" }];
  writeConfig(webrtc({ turn }, { username: "bob" }), {
    authentication: { expires: "soon" },
  });
  const options = { configFile, keyFile, writeStatementLine: () => {} };
  const direct = await warningsOf(() => prepareRelayCheck(options));
  expect(direct.lines).toHaveLength(2);
  const fromCheck = await warningsOf(() =>
    prepareRelayCheck({ ...options, unusedReported: true }),
  );
  expect(fromCheck.lines).toEqual([]);
});

// Every command that declares either flag reads it through one reader; the
// commands here reach the readers by each of the ways there are.
describe("an empty flag exits 64", () => {
  const COMMANDS: string[][] = [
    ["exchange", "in.csv"],
    ["invite", "in.csv"],
    ["accept", "invitation", "in.csv"],
    ["init"],
    ["signing", "fingerprint"],
  ];

  test.each(COMMANDS)("%s refuses --identity=", async (...command) => {
    for (const value of ["", "  "]) {
      const { exit, stderr } = await run(...command, `--identity=${value}`);
      expect(exit).toBe("exit:64");
      expect(stderr).toContain("--identity is empty; give your name");
    }
  });

  test.each([...COMMANDS, ["check"], ["config", "show"]])(
    "%s refuses --log-level=",
    async (...command) => {
      const { exit, stderr } = await run(...command, "--log-level=");
      expect(exit).toBe("exit:64");
      expect(stderr).toContain("--log-level is empty; give silent");
    },
  );
});
