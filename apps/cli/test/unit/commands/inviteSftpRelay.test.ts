import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import logLibrary from "loglevel";
import YAML from "yaml";
import {
  UsageError,
  decodeInvitation,
  getDefaultLinkageTerms,
  getLogger,
  inferMetadata,
} from "@alcove/core";

import {
  handler as inviteHandler,
  sftpRelayFlag,
  validateInvite,
} from "../../../src/commands/invite";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";
import type { CommonBootstrapOptions } from "../../../src/optionDefinitions";

const RELAY = "wss://sftp-relay.example.org/sftp";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-sftp-relay-"));
  tmpDirs.push(dir);
  return dir;
}

function optionsIn(dir: string): CommonBootstrapOptions {
  return {
    configFile: path.join(dir, "alcove.yaml"),
    keyFile: path.join(dir, ".alcove.key"),
    identity: "Agency A",
    record: false,
    eventStream: false,
    logLevel: logLibrary.levels.SILENT,
    verbosity: 0,
  };
}

function writeInput(dir: string): string {
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,123456789\n",
  );
  return input;
}

let loggerCount = 0;
function spiedLog() {
  const log = getLogger(`invite-sftp-relay-test-${loggerCount++}`);
  log.setLevel("silent");
  return { log, warn: vi.spyOn(log, "warn") };
}

function argvWith(value: unknown): Arguments {
  return { _: [], $0: "alcove", "sftp-relay": value } as unknown as Arguments;
}

describe("sftpRelayFlag", () => {
  test("absent is undefined, and a wss url is taken as given", () => {
    expect(sftpRelayFlag(argvWith(undefined))).toBeUndefined();
    expect(sftpRelayFlag(argvWith(RELAY))).toBe(RELAY);
  });

  test.each([
    ["a ws url", "ws://sftp-relay.example.org/sftp", /must start with wss:/],
    ["a url holding a user", "wss://ana@relay.example.org/sftp", /one of @/],
    [
      "a url not in canonical form",
      "wss://Relay.example.org/sftp",
      /canonical/,
    ],
  ])("%s is refused naming the flag", (_label, value, problem) => {
    expect(() => sftpRelayFlag(argvWith(value))).toThrow(UsageError);
    expect(() => sftpRelayFlag(argvWith(value))).toThrow(/^--sftp-relay /);
    expect(() => sftpRelayFlag(argvWith(value))).toThrow(problem);
  });

  test("a repeated flag is refused", () => {
    expect(() => sftpRelayFlag(argvWith([RELAY, RELAY]))).toThrow(UsageError);
  });
});

test("validateInvite: an online sftp invitation names the relay, at version 2", async () => {
  const dir = scratch();
  const { log, warn } = spiedLog();
  const ready = await validateInvite({
    resolved: {
      mode: "online",
      url: new URL("sftp://sftp.example.org:2222/exchanges/drop"),
      input: writeInput(dir),
    },
    options: optionsIn(dir),
    acceptTimeout: 900,
    sftpRelay: RELAY,
    log,
  });
  const token = await decodeInvitation(ready.invitation);
  expect(token.version).toBe("2");
  expect(token.connectionEndpoint).toEqual({
    channel: "sftp",
    host: "sftp.example.org",
    port: 2222,
    path: "/exchanges/drop",
    relayUrl: RELAY,
  });
  expect(warn).not.toHaveBeenCalled();
});

test("validateInvite: an invitation that names no sftp server reports the flag ignored", async () => {
  const dir = scratch();
  const { log, warn } = spiedLog();
  const ready = await validateInvite({
    resolved: { mode: "offline", input: writeInput(dir) },
    options: optionsIn(dir),
    acceptTimeout: 900,
    sftpRelay: RELAY,
    log,
  });
  const token = await decodeInvitation(ready.invitation);
  expect(token.connectionEndpoint).toBeUndefined();
  expect(token.version).toBe("1");
  expect(warn.mock.calls.map((call) => String(call[0]))).toContainEqual(
    expect.stringMatching(/^--sftp-relay applies only to an invitation/),
  );
});

test("handler: --sftp-relay reaches the invitation an offline invite from an sftp configuration prints", async () => {
  const dir = scratch();
  const configPath = path.join(dir, "alcove.yaml");
  fs.writeFileSync(
    configPath,
    YAML.stringify({
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          path: "/exchanges/agency-b",
          username: "agency-a",
          password: "@/run/secrets/sftp-password",
        },
      },
      linkage_terms: getDefaultLinkageTerms(
        "Agency A",
        inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
      ),
    }),
  );
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      args: [],
      "sftp-relay": RELAY,
      "config-file": configPath,
      "key-file": path.join(dir, ".alcove.key"),
      "log-level": "silent",
      record: false,
    } as unknown as Arguments);
    expect(exit).not.toHaveBeenCalled();
    const token = await decodeInvitation(String(logSpy.mock.calls[0]?.[0]));
    expect(token.connectionEndpoint).toEqual({
      channel: "sftp",
      host: "sftp.example.org",
      path: "/exchanges/agency-b",
      relayUrl: RELAY,
    });
  } finally {
    stdio.restore();
    logSpy.mockRestore();
    exit.mockRestore();
  }
});
