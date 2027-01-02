import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { buildCli } from "../../../src/cliParser";
import { configurationProblems } from "../../../src/commands/check";
import { readInviteConfigSource } from "../../../src/config";
import { loadConfig } from "../../../src/config/exchangeConfig";
import { saveKeyFile } from "../../../src/keyFile";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

// connection.sftp_relay as each command that reads or changes it takes it: in
// the accepted form, whatever capital letters or :443 the file holds.

const RELAY = "wss://relay.example.org/sftp";
const TAKEN = [
  ["capital letters", "WSS://Relay.Example.org/sftp"],
  [":443", "wss://relay.example.org:443/sftp"],
];
const REFUSED = [
  [
    "a user name",
    "wss://ana@Relay.example.org/sftp",
    "sftp_relay cannot have a user name, a password, or @ in it",
  ],
  [
    "a ?",
    "wss://relay.example.org:443/sftp?x",
    "sftp_relay cannot have ? in it",
  ],
  [
    "a full-width letter",
    "wss://\uff52elay.example.org/sftp",
    "sftp_relay must have as its host unaccented letters",
  ],
];

let dir: string;
let configFile: string;
let keyFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-relay-forms-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  fs.writeFileSync(path.join(dir, "password"), "not-a-real-one", {
    mode: 0o600,
  });
  saveKeyFile(keyFile, {
    sharedSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM",
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Write a configuration naming `relay`, and return its text. */
function writeConfig(relay: string): string {
  const text =
    "# our relay\n" +
    YAML.stringify({
      connection: {
        channel: "sftp",
        sftp_relay: relay,
        server: {
          host: "sftp.example.org",
          path: "/exchange",
          username: "agency-a",
          password: "@./password",
        },
      },
      linkage_terms: getDefaultLinkageTerms("Agency A"),
    });
  fs.writeFileSync(configFile, text);
  return text;
}

async function runConfig(args: readonly string[]) {
  const printed: string[] = [];
  const keep = (...parts: unknown[]) => void printed.push(parts.join(" "));
  const logSpy = vi.spyOn(console, "log").mockImplementation(keep);
  const errorSpy = vi.spyOn(console, "error").mockImplementation(keep);
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  try {
    await buildCli([
      "config",
      ...args,
      "--config-file",
      configFile,
    ]).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
    logSpy.mockRestore();
    errorSpy.mockRestore();
  }
  const output = [
    ...printed,
    ...stdio.stdoutWrites,
    ...stdio.stderrWrites,
  ].join("\n");
  return { exit, output };
}

const exchangeReads = () =>
  loadConfig({
    configFile,
    keyFile,
    record: false,
    eventStream: false,
    logLevel: 5,
    verbosity: 0,
  } as unknown as Parameters<typeof loadConfig>[0]).connection;
const inviteReads = () =>
  readInviteConfigSource(configFile)?.completeFileSyncConnection(() => true);

describe("a file holding the relay", () => {
  test.each(TAKEN)(
    "with %s is read alike by every command, and is left as written",
    async (_form, written) => {
      const before = writeConfig(written);

      expect(exchangeReads()).toMatchObject({ sftpRelay: RELAY });
      expect(inviteReads()).toMatchObject({ sftpRelay: RELAY });
      await expect(configurationProblems(configFile)).resolves.toBeDefined();
      const shown = await runConfig(["show"]);
      expect(shown.exit).toBe("");
      expect(shown.output).toContain(RELAY);
      expect(shown.output).not.toContain(written);

      expect(fs.readFileSync(configFile, "utf8")).toBe(before);
    },
  );

  test.each(TAKEN)(
    "with %s keeps its line when config set changes another setting",
    async (_form, written) => {
      const before = writeConfig(written);
      const { exit } = await runConfig([
        "set",
        "connection.server.username=agency-c",
      ]);
      expect(exit).toBe("");
      expect(fs.readFileSync(configFile, "utf8")).toBe(
        before.replace("username: agency-a", "username: agency-c"),
      );
    },
  );

  test.each(REFUSED)(
    "with %s is refused by every command in the same words",
    async (_form, written, reason) => {
      const before = writeConfig(written);

      expect(exchangeReads).toThrow(reason);
      expect(inviteReads).toThrow(reason);
      const checked = await configurationProblems(configFile).catch(
        (thrown: unknown) => sanitizeErrorForDisplay(thrown),
      );
      expect(checked).toContain(reason);
      for (const args of [
        ["show"],
        ["set", "connection.server.username=agency-c"],
      ]) {
        const { exit, output } = await runConfig(args);
        expect(exit).toBe("exit:64");
        expect(output).toContain(reason);
      }

      expect(fs.readFileSync(configFile, "utf8")).toBe(before);
    },
  );
});

describe("alcove config set connection.sftp_relay", () => {
  const OLD = "wss://old-relay.example.org/sftp";

  test.each(TAKEN)(
    "given %s writes and prints the accepted form",
    async (_form, given) => {
      const before = writeConfig(OLD);
      const { exit, output } = await runConfig([
        "set",
        `connection.sftp_relay=${given}`,
      ]);
      expect(exit).toBe("");
      expect(output).toContain(`connection.sftp_relay: "${OLD}" -> "${RELAY}"`);
      expect(fs.readFileSync(configFile, "utf8")).toBe(
        before.replace(OLD, RELAY),
      );
    },
  );

  test.each(REFUSED)(
    "given %s is refused, and writes nothing",
    async (_form, given, reason) => {
      const before = writeConfig(OLD);
      const { exit, output } = await runConfig([
        "set",
        `connection.sftp_relay=${given}`,
      ]);
      expect(exit).toBe("exit:64");
      expect(output).toContain(reason);
      expect(output).not.toContain(given);
      expect(fs.readFileSync(configFile, "utf8")).toBe(before);
    },
  );
});
