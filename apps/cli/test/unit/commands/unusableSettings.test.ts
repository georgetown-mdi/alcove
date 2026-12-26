import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import {
  CHECK_PROBLEMS_EXIT_CODE,
  type CheckOutput,
} from "@alcove/cli-contract";

import { buildCli } from "../../../src/cliParser";
import { loadConfig } from "../../../src/config/exchangeConfig";
import { connectionFromURL } from "../../../src/connectionFromUrl";
import { saveKeyFile } from "../../../src/keyFile";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

// A setting no run can use gets one answer from every command that reads the
// file: `alcove check` lists it, and `config set`, `exchange` and an offline
// `invite` refuse the file in the same words, before anything is written.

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
});

afterEach(() => {
  vi.restoreAllMocks();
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
      cause: { kind: "settingUnusable" },
      remedy: { kind: "changeSetting", setting },
    });
    const { cause } = problems[0];
    return cause.kind === "settingUnusable" ? cause.reason : "";
  }

  test("check lists it, and config set and exchange refuse it in those words", async () => {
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
    const exchange = await run(
      "exchange",
      `--config-file=${configFile}`,
      input,
      path.join(dir, "out.csv"),
    );
    for (const { exit, stderr } of [set, exchange]) {
      expect(exit).toBe("exit:64");
      expect(stderr).toContain(refusal);
      expect(stderr).not.toContain(SECRET);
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
  expect(() => loadConfig({ configFile, keyFile, peerId: "c/d" })).toThrow(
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

test.each(["?x=1", "#x"])(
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
