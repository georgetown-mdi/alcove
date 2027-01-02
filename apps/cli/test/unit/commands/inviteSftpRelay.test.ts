import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import logLibrary from "loglevel";
import YAML from "yaml";
import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { UsageError } from "@alcove/errors/errors";
import { getLogger } from "@alcove/untrusted-text/logger";

import {
  handler as inviteHandler,
  sftpRelayFlag,
  validateInvite,
} from "../../../src/commands/invite";
import { mintedInvitation } from "../../mintedInvitation";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";
import type { CommonBootstrapOptions } from "../../../src/optionDefinitions";

const RELAY = "wss://sftp-relay.example.org/sftp";

/** {@link RELAY} as a person may write it. */
const OTHER_FORMS = [
  ["a url with capital letters", "WSS://SFTP-Relay.example.org/sftp"],
  ["a url with :443", "wss://sftp-relay.example.org:443/sftp"],
];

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
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
  );
  return input;
}

let loggerCount = 0;
function spiedLog() {
  const log = getLogger(`invite-sftp-relay-test-${loggerCount++}`);
  log.setLevel("silent");
  return {
    log,
    warn: vi.spyOn(log, "warn"),
    info: vi.spyOn(log, "info"),
  };
}

function argvWith(value: unknown): Arguments {
  return { _: [], $0: "alcove", "sftp-relay": value } as unknown as Arguments;
}

describe("sftpRelayFlag", () => {
  test("absent is undefined, and a wss url is taken as given", () => {
    expect(sftpRelayFlag(argvWith(undefined))).toBeUndefined();
    expect(sftpRelayFlag(argvWith(RELAY))).toBe(RELAY);
  });

  test.each(OTHER_FORMS)("%s is taken in the accepted form", (_form, value) => {
    expect(sftpRelayFlag(argvWith(value))).toBe(RELAY);
  });

  test.each([
    [
      "a ws url",
      "ws://sftp-relay.example.org/sftp",
      "must start with wss://, for example wss://relay.example.org/sftp",
    ],
    [
      "a url holding a user",
      "wss://ana@relay.example.org/sftp",
      "cannot have a user name, a password, or @ in it; write it like " +
        "wss://relay.example.org/sftp",
    ],
    [
      "a url with .. in its path",
      "wss://Relay.example.org:443/a/../sftp",
      "cannot have . or .. as a part of its path; write it like " +
        "wss://relay.example.org/sftp",
    ],
  ])("%s is refused naming the flag", (_label, value, problem) => {
    expect(() => sftpRelayFlag(argvWith(value))).toThrow(
      new UsageError(`--sftp-relay ${problem}.`),
    );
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
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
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
  const { log, info } = spiedLog();
  const ready = await validateInvite({
    resolved: { mode: "offline", input: writeInput(dir) },
    options: optionsIn(dir),
    acceptTimeout: 900,
    sftpRelay: RELAY,
    log,
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.connectionEndpoint).toBeUndefined();
  expect(token.version).toBe("1");
  expect(info.mock.calls.map((call) => String(call[0]))).toContainEqual(
    expect.stringMatching(/^--sftp-relay applies only to an invitation/),
  );
});

test.each([
  ["as given", RELAY, false],
  [
    "in the accepted form, and says so",
    "wss://SFTP-Relay.example.org:443/sftp",
    true,
  ],
])(
  "handler: --sftp-relay reaches the invitation an offline invite from an sftp configuration prints, %s",
  async (_how, given, noted) => {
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
        "sftp-relay": given,
        "config-file": configPath,
        "key-file": path.join(dir, ".alcove.key"),
        "log-level": "info",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      expect(
        stdio.stderrWrites
          .join("")
          .includes(`--sftp-relay was read as ${RELAY}, the same address.`),
      ).toBe(noted);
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
  },
);

const CONFIG_RELAY = "wss://config-relay.example.org/sftp";

function writeSftpConfig(dir: string, sftpRelay?: string): string {
  const configPath = path.join(dir, "alcove.yaml");
  fs.writeFileSync(
    configPath,
    YAML.stringify({
      connection: {
        channel: "sftp",
        ...(sftpRelay !== undefined && { sftp_relay: sftpRelay }),
        server: {
          host: "sftp.example.org",
          path: "/exchanges/agency-b",
          username: "agency-a",
        },
      },
      linkage_terms: getDefaultLinkageTerms(
        "Agency A",
        inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
      ),
    }),
  );
  return configPath;
}

async function inviteFromConfig(dir: string, sftpRelay?: string) {
  const { log, warn } = spiedLog();
  const info = vi.spyOn(log, "info");
  const ready = await validateInvite({
    resolved: { mode: "offline" },
    options: { ...optionsIn(dir), identity: undefined },
    acceptTimeout: 900,
    ...(sftpRelay !== undefined && { sftpRelay }),
    log,
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  return {
    endpoint: token.connectionEndpoint,
    warned: warn.mock.calls.map((call) => String(call[0])),
    informed: info.mock.calls.map((call) => String(call[0])),
  };
}

describe("connection.sftp_relay on a filedrop connection", () => {
  test.each([
    [
      "a complete block",
      { path: "/mnt/share/drop" },
      "has an invalid filedrop connection block: connection: sftp_relay " +
        "applies to an sftp connection only; remove it",
    ],
    [
      "a block with a placeholder in an endpoint field",
      { path: "REPLACE_WITH_DROP_FOLDER" },
      "has an invalid filedrop connection block: connection: sftp_relay " +
        "applies to an sftp connection only; remove it",
    ],
    [
      "a block with a placeholder in another field",
      {
        path: "/mnt/share/drop",
        options: { peer_id: "REPLACE_WITH_PEER_ID" },
      },
      "has an invalid filedrop connection block: connection: sftp_relay " +
        "applies to an sftp connection only; remove it",
    ],
  ])(
    "alcove invite refuses it in %s with exit 64, naming it once",
    async (_label, fields, message) => {
      const dir = scratch();
      const configPath = path.join(dir, "alcove.yaml");
      fs.writeFileSync(
        configPath,
        YAML.stringify({
          connection: {
            channel: "filedrop",
            ...fields,
            sftp_relay: RELAY,
          },
          linkage_terms: getDefaultLinkageTerms(
            "Agency A",
            inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
          ),
        }),
      );
      const printed = vi.spyOn(console, "log").mockImplementation(() => {});
      const exit = captureProcessExit();
      const stdio = captureStdio();
      try {
        await expect(
          inviteHandler({
            _: [],
            $0: "alcove",
            args: [],
            "config-file": configPath,
            "key-file": path.join(dir, ".alcove.key"),
            "log-level": "error",
            record: false,
          } as unknown as Arguments),
        ).rejects.toThrow("exit:64");
        expect(printed).not.toHaveBeenCalled();
        const output = [...stdio.stderrWrites, ...stdio.stdoutWrites].join("");
        expect(output).toContain(message);
        expect(output).not.toContain("REPLACE_WITH_");
        expect(output).not.toContain("must be an absolute path");
      } finally {
        stdio.restore();
        printed.mockRestore();
        exit.mockRestore();
      }
    },
  );

  test("alcove invite refuses both spellings in an incomplete block, naming the collision", async () => {
    const dir = scratch();
    const configPath = path.join(dir, "alcove.yaml");
    fs.writeFileSync(
      configPath,
      YAML.stringify({
        connection: {
          channel: "filedrop",
          path: "REPLACE_WITH_DROP_FOLDER",
          sftp_relay: RELAY,
          sftpRelay: RELAY,
        },
        linkage_terms: getDefaultLinkageTerms(
          "Agency A",
          inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
        ),
      }),
    );
    const printed = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = captureProcessExit();
    const stdio = captureStdio();
    try {
      await expect(
        inviteHandler({
          _: [],
          $0: "alcove",
          args: [],
          "config-file": configPath,
          "key-file": path.join(dir, ".alcove.key"),
          "log-level": "error",
          record: false,
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
      const output = [...stdio.stderrWrites, ...stdio.stdoutWrites].join("");
      expect(output).toContain("read as one setting");
      expect(output).not.toContain("REPLACE_WITH_");
    } finally {
      stdio.restore();
      printed.mockRestore();
      exit.mockRestore();
    }
  });
});

describe("connection.sftp_relay", () => {
  test("an offline invite from the configuration names it when no flag is given", async () => {
    const dir = scratch();
    writeSftpConfig(dir, CONFIG_RELAY);
    const { endpoint, warned } = await inviteFromConfig(dir);
    expect(endpoint).toEqual({
      channel: "sftp",
      host: "sftp.example.org",
      path: "/exchanges/agency-b",
      relayUrl: CONFIG_RELAY,
    });
    expect(warned).toEqual([]);
  });

  test.each(OTHER_FORMS)(
    "%s is named in the accepted form, and the file is left as written",
    async (_form, value) => {
      const dir = scratch();
      const configPath = writeSftpConfig(dir, value);
      const before = fs.readFileSync(configPath, "utf8");
      const { endpoint } = await inviteFromConfig(dir);
      expect(endpoint).toMatchObject({ channel: "sftp", relayUrl: RELAY });
      expect(fs.readFileSync(configPath, "utf8")).toBe(before);
    },
  );

  test("--sftp-relay replaces it in the invitation and leaves the file unchanged", async () => {
    const dir = scratch();
    const configPath = writeSftpConfig(dir, CONFIG_RELAY);
    const before = fs.readFileSync(configPath, "utf8");
    const { endpoint, informed } = await inviteFromConfig(dir, RELAY);
    expect(endpoint).toMatchObject({ channel: "sftp", relayUrl: RELAY });
    expect(informed).toContainEqual(
      expect.stringMatching(
        /^the invitation names the SFTP relay --sftp-relay gives, in place of connection\.sftp_relay in .*; this invite does not change that setting\.$/,
      ),
    );
    expect(fs.readFileSync(configPath, "utf8")).toBe(before);
  });

  test("a configuration naming none mints an invitation naming none", async () => {
    const dir = scratch();
    writeSftpConfig(dir);
    const { endpoint } = await inviteFromConfig(dir);
    expect(endpoint).not.toHaveProperty("relayUrl");
  });

  test("an online sftp invite keeps --sftp-relay in the connection it saves", async () => {
    const dir = scratch();
    const { log } = spiedLog();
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
    if (ready.mode !== "online") throw new Error("expected an online invite");
    expect(ready.connection).toMatchObject({
      channel: "sftp",
      sftpRelay: RELAY,
    });
  });

  test.each([
    ["a ws url", "ws://sftp-relay.example.org/sftp"],
    ["a url holding a user", "wss://ana@relay.example.org/sftp"],
    ["a url with .. in its path", "wss://Relay.example.org/a/../sftp"],
    ["a url naming port 0", "wss://relay.example.org:0/sftp"],
  ])(
    "%s is refused in the file with the flag's words",
    async (_label, value) => {
      const dir = scratch();
      writeSftpConfig(dir, value);
      const flagMessage = (() => {
        try {
          sftpRelayFlag(argvWith(value));
        } catch (error) {
          return (error as Error).message;
        }
        throw new Error("the flag took the url");
      })();
      const rule = flagMessage.replace(/^--sftp-relay /, "").replace(/\.$/, "");
      await expect(inviteFromConfig(dir)).rejects.toThrow(UsageError);
      await expect(inviteFromConfig(dir)).rejects.toThrow(
        `connection: sftp_relay ${rule}`,
      );
    },
  );
});
