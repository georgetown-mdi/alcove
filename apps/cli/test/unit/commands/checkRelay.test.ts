import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import yargs from "yargs";
import type { RTCIceServer } from "werift";
import {
  CHECK_PROBLEMS_EXIT_CODE,
  type CheckOutput,
  type CheckProblem,
  type CheckRemedy,
} from "@alcove/cli-contract";
import { serializeKeyFile } from "@alcove/core/config/keyFile";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { shownCommandWord } from "@alcove/party-files/commandLine";

import { buildCli } from "../../../src/cliParser";
import { builder, configurationProblems } from "../../../src/commands/check";
import type { RelayCandidateAnswer } from "../../../src/connection/webrtc/weriftPeer";
import type { WebSocketRelayAnswer } from "../../../src/doctor/websocketRelay";
import { saveKeyFile } from "../../../src/keyFile";
import { fakeVault } from "../../fakeVault";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";
import { checkStdoutLines } from "../../platformPaths";
import { signedReceiptsOffLine } from "../../signedReceiptsOffLine";

// `alcove check --relay` asks the relays a webrtc run uses through the relay
// check's own probes; without the flag nothing is asked. The probes are
// replaced here by spies, and fetch by one that refuses, so a contact the
// check makes is seen.

vi.mock("werift", () => ({
  RTCPeerConnection: class {
    constructor() {
      throw new Error("no werift peer connection may be built in this file");
    }
  },
}));

const gathered = vi.hoisted(() => ({
  answers: new Map<string, RelayCandidateAnswer>(),
  websocket: new Map<string, WebSocketRelayAnswer>(),
}));

vi.mock(
  "../../../src/connection/webrtc/weriftPeer",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../src/connection/webrtc/weriftPeer")
    >()),
    gatherRelayCandidate: vi.fn((server: RTCIceServer) =>
      Promise.resolve(
        gathered.answers.get(server.urls as string) ?? {
          gathered: true,
          errorCodes: [],
        },
      ),
    ),
  }),
);

vi.mock("../../../src/doctor/websocketRelay", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../src/doctor/websocketRelay")
  >()),
  askWebSocketRelay: vi.fn((dial: { url: string }) =>
    Promise.resolve(
      gathered.websocket.get(dial.url) ?? { outcome: "admitted" },
    ),
  ),
}));

const { gatherRelayCandidate } =
  await import("../../../src/connection/webrtc/weriftPeer");
const { askWebSocketRelay } =
  await import("../../../src/doctor/websocketRelay");

const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM";
const OWN_TURN = "turn:own-relay.example.org:3478?transport=tcp";
const STATIC_TURN = "turn:static-relay.example.org:3478";
const OWN_WEBSOCKET = "wss://own-relay.example.org/relay";
const INVITATION_TURN = "turns:relay.example.org:443?transport=tcp";
const INVITATION_WEBSOCKET = "wss://relay.example.org/relay";
const STATIC_CREDENTIAL = "static-turn-credential-value";

const LINKAGE_TERMS = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi",
  output: { expects_output: true, share_with_partner: false },
  deduplicate: false,
  linkage_fields: [{ name: "ssn", type: "ssn" }],
  linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

let dir: string;
let configFile: string;
let keyFile: string;
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-check-relay-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  gathered.answers.clear();
  gathered.websocket.clear();
  vi.mocked(gatherRelayCandidate).mockClear();
  vi.mocked(askWebSocketRelay).mockClear();
  fetchSpy = vi.fn(() => Promise.reject(new Error("no host may be fetched")));
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeWebrtc(connection: object): void {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: {
        channel: "webrtc",
        server: { host: "peers.example.org" },
        role: "inviter",
        ...connection,
      },
      linkage_terms: LINKAGE_TERMS,
    }),
  );
}

const OWN_RELAYS = {
  turn: [{ url: OWN_TURN }],
  websocket_relay: OWN_WEBSOCKET,
};
/** The registrar `alcove relay enroll` enrolls `OWN_RELAYS` at. */
const OWN_REGISTRAR = {
  relay_registrar: {
    url: "https://own-registrar.example.org",
    exchange_id: "exchange-1",
  },
};
const INVITATION_RELAYS = {
  invitation_relay: {
    turn: [INVITATION_TURN],
    websocket: INVITATION_WEBSOCKET,
  },
};

async function run(words: string[]): Promise<{
  exit: string;
  exitCode: number | string | null | undefined;
  stdout: string;
  stderr: string;
}> {
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  let exitCode: number | string | null | undefined;
  try {
    await buildCli(words).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    exitCode = process.exitCode;
    process.exitCode = undefined;
    stdio.restore();
    exitSpy.mockRestore();
  }
  return {
    exit,
    exitCode,
    stdout: stdio.stdoutWrites.join(""),
    stderr: stdio.stderrWrites.join(""),
  };
}

const check = (...args: string[]) =>
  run(["check", `--config-file=${configFile}`, ...args]);

/** The report's closing line after a run that was given `--config-file`. */
const forMoreOnEachRelay = () =>
  "For more on each relay, run alcove relay check " +
  shownCommandWord(`--config-file=${configFile}`);

async function relayProblems(): Promise<CheckProblem[]> {
  const { problems } = await configurationProblems(configFile, {
    keyFile,
    relay: { writeStatementLine: () => undefined },
  });
  return problems;
}

describe("alcove check without --relay", () => {
  test("contacts no host", async () => {
    writeWebrtc({ ...OWN_RELAYS, ...INVITATION_RELAYS });
    saveKeyFile(keyFile, { sharedSecret: SECRET });
    for (const args of [[], ["--json"]]) {
      const { exit, exitCode, stdout, stderr } = await check(...args);
      expect(exit).toBe("");
      expect(exitCode).toBeUndefined();
      expect(stdout).not.toBe("");
      expect(stderr).not.toContain("This check contacts");
    }
    expect(gatherRelayCandidate).not.toHaveBeenCalled();
    expect(askWebSocketRelay).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("takes --key-file and contacts no host", async () => {
    writeWebrtc(OWN_RELAYS);
    const elsewhere = path.join(dir, "elsewhere.key");
    saveKeyFile(elsewhere, { sharedSecret: SECRET });
    const { exit, exitCode, stdout, stderr } = await check(
      "--key-file",
      elsewhere,
      "--json",
    );
    expect(exit).toBe("");
    expect(exitCode).toBeUndefined();
    expect((JSON.parse(stdout) as CheckOutput).problems).toEqual([]);
    expect(stderr).not.toContain("This check contacts");
    expect(gatherRelayCandidate).not.toHaveBeenCalled();
    expect(askWebSocketRelay).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("alcove check --relay with a key file problem", () => {
  test("reports the key file and asks no relay", async () => {
    writeWebrtc(OWN_RELAYS);
    const { exit, exitCode, stdout, stderr } = await check("--relay", "--json");
    expect(exit).toBe("");
    expect(exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
    expect((JSON.parse(stdout) as CheckOutput).problems).toEqual([
      {
        setting: "key_store",
        cause: { kind: "fileMissing", path: keyFile },
        remedy: { kind: "newInvitation" },
      },
    ]);
    expect(stderr).not.toContain("This check contacts");
    expect(gatherRelayCandidate).not.toHaveBeenCalled();
    expect(askWebSocketRelay).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("alcove check --relay", () => {
  beforeEach(() => {
    saveKeyFile(keyFile, { sharedSecret: SECRET });
  });

  test("asks each relay a run uses and finds no problem where each answers", async () => {
    writeWebrtc(OWN_RELAYS);
    const { exit, exitCode, stdout, stderr } = await check("--relay", "--json");
    expect(exit).toBe("");
    expect(exitCode).toBeUndefined();
    expect(JSON.parse(stdout) as CheckOutput).toEqual({
      version: 1,
      problems: [],
      signing: { mode: "none" },
    });
    expect(stderr).toContain("This check contacts these hosts");
    expect(stderr).toContain(OWN_TURN);
    expect(gatherRelayCandidate).toHaveBeenCalledTimes(1);
    expect(askWebSocketRelay).toHaveBeenCalledTimes(1);
  });

  test("contacts nothing for a connection that is not webrtc", async () => {
    fs.mkdirSync(path.join(dir, "shared"));
    fs.writeFileSync(
      configFile,
      YAML.stringify({
        connection: { channel: "filedrop", path: path.join(dir, "shared") },
        linkage_terms: LINKAGE_TERMS,
      }),
    );
    expect(await relayProblems()).toEqual([]);
    expect(gatherRelayCandidate).not.toHaveBeenCalled();
    expect(askWebSocketRelay).not.toHaveBeenCalled();
  });

  test("notes on stderr that a connection that is not webrtc has no relay to check", async () => {
    fs.mkdirSync(path.join(dir, "shared"));
    fs.writeFileSync(
      configFile,
      YAML.stringify({
        connection: { channel: "filedrop", path: path.join(dir, "shared") },
        linkage_terms: LINKAGE_TERMS,
      }),
    );
    const { exit, exitCode, stdout, stderr } = await check("--relay", "--json");
    expect(exit).toBe("");
    expect(exitCode).toBeUndefined();
    expect(JSON.parse(stdout) as CheckOutput).toEqual({
      version: 1,
      problems: [],
      signing: { mode: "none" },
    });
    expect(stderr).toContain(
      "The channel is filedrop, which uses no relay, so --relay has nothing to check.",
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("prints no such note for a webrtc connection", async () => {
    writeWebrtc(OWN_RELAYS);
    const { stderr } = await check("--relay", "--json");
    expect(stderr).not.toContain("has no relay to check");
  });

  test("names each relay that answered once, and points to alcove relay check", async () => {
    writeWebrtc({ ...OWN_RELAYS, ...INVITATION_RELAYS });
    const answering = await check("--relay");
    expect(answering.exitCode).toBeUndefined();
    expect(answering.stdout.split("\n")).toEqual(
      checkStdoutLines(
        `Checked config file ${configFile}: no problems found.`,
        `The relay at ${OWN_TURN} answered.`,
        `The relay at ${OWN_WEBSOCKET} answered.`,
        `The relay at ${INVITATION_WEBSOCKET} answered.`,
        forMoreOnEachRelay(),
        signedReceiptsOffLine(configFile),
      ),
    );
    gathered.websocket.set(OWN_WEBSOCKET, {
      outcome: "not_admitted",
      closeCode: 4008,
    });
    const { stdout } = await check("--relay");
    expect(stdout).toContain(`The relay at ${OWN_WEBSOCKET} refused`);
    expect(stdout.match(/^The relay at .* answered\.$/gm)).toEqual([
      `The relay at ${OWN_TURN} answered.`,
      `The relay at ${INVITATION_WEBSOCKET} answered.`,
    ]);
  });

  test("escapes the url of an invitation's relay that answered", async () => {
    const hostile = "turns:relay\u001b[2J\u202Eexample.org:443?transport=tcp";
    writeWebrtc({ invitation_relay: { turn: [hostile] } });
    const { stdout } = await check("--relay");
    expect(stdout).toContain(
      `The relay at ${redactAndSanitizeForDisplay(hostile)} answered.`,
    );
    expect(stdout).not.toContain("\u001b");
    expect(stdout).not.toContain("\u202E");
  });

  describe("on a configuration alcove relay check refuses", () => {
    const NO_RELAY = "this configuration lists no relay";

    /** A signing identity file that is not there, a problem of its own. */
    function writeWithMissingIdentity(connection: object): void {
      fs.writeFileSync(
        configFile,
        YAML.stringify({
          connection: {
            channel: "webrtc",
            server: { host: "peers.example.org" },
            ...connection,
          },
          signing: { mode: "certificate", identity_file: "./identity.json" },
          linkage_terms: LINKAGE_TERMS,
        }),
      );
    }

    const relaysNotAsked = (): CheckProblem => ({
      setting: "connection",
      cause: { kind: "relaysNotAsked" },
      remedy: {
        kind: "runCommand",
        command: [
          "alcove",
          "relay",
          "check",
          `--config-file=${configFile}`,
          `--key-file=${keyFile}`,
        ],
      },
    });

    test("reports the refusal beside the problems found, contacting no host", async () => {
      writeWithMissingIdentity({ role: "inviter" });
      const json = await check("--relay", "--json");
      expect(json.exit).toBe("");
      expect(json.exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
      const { problems } = JSON.parse(json.stdout) as CheckOutput;
      expect(problems.map(({ setting }) => setting)).toEqual([
        "signing.identity_file",
        "connection",
      ]);
      expect(problems[1]).toEqual(relaysNotAsked());
      expect(json.stdout).not.toContain(NO_RELAY);
      expect(json.stderr).toContain(NO_RELAY);

      const report = await check("--relay");
      expect(report.exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
      expect(report.stdout).toContain("2 problems found.");
      expect(report.stdout).toContain(
        `  connection: The relays were not checked: ${NO_RELAY}`,
      );
      expect(report.stdout).toContain(
        "    To fix, follow that message, then run alcove relay check ",
      );
      expect(report.stdout).not.toContain("For more on each relay");
      expect(gatherRelayCandidate).not.toHaveBeenCalled();
      expect(askWebSocketRelay).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    test("reports a credential file it cannot read, and that the relays were not asked", async () => {
      writeWebrtc({
        turn: [
          {
            url: STATIC_TURN,
            username: "alcove",
            credential: "@./no-such-file",
          },
        ],
      });
      const { problems } = await configurationProblems(configFile, {
        keyFile,
        relay: { writeStatementLine: () => undefined },
      });
      expect(problems.map(({ cause }) => cause.kind)).toEqual([
        "fileMissing",
        "relaysNotAsked",
      ]);
    });

    test("escapes a relay url the refusal names", async () => {
      const hostile = "turns:relay\u001b[2J\u202Eexample.org:443?transport=tcp";
      writeWithMissingIdentity({
        role: "inviter",
        invitation_relay: { turn: [hostile] },
        allowed_relays: ["own-relay.example.org:3478"],
      });
      const { exitCode, stdout } = await check("--relay");
      expect(exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
      expect(stdout).toContain("connection.allowed_relays leaves out every");
      expect(stdout).not.toContain("\u001b");
      expect(stdout).not.toContain("\u202E");
    });

    test("is refused with exit 64 where no other problem was found", async () => {
      writeWebrtc({});
      const { exit, stdout, stderr } = await check("--relay");
      expect(exit).toBe("exit:64");
      expect(stdout).toBe("");
      expect(stderr).toContain(NO_RELAY);
    });
  });

  test("says in its help that --relay can enroll the relay key", async () => {
    const help = (await builder(yargs([])).getHelp()).replaceAll(/\s+/g, " ");
    expect(help).toContain(
      "--relay can enroll the exchange's relay key at the registrar",
    );
    expect(help).not.toContain("writes nothing");
  });

  describe("with a key_store", () => {
    function writeKeyStoreConfig(
      connection: object,
    ): ReturnType<typeof fakeVault> {
      const tokenFile = path.join(dir, "sa-token");
      fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
      fs.writeFileSync(
        configFile,
        YAML.stringify({
          connection: {
            channel: "webrtc",
            server: { host: "peers.example.org" },
            role: "inviter",
            ...connection,
          },
          linkage_terms: LINKAGE_TERMS,
          key_store: {
            backend: "vault",
            address: "https://vault.example.org:8200",
            path: "alcove/agency-b",
            auth: {
              method: "kubernetes",
              role: "alcove-agency-b",
              service_account_token: `@${tokenFile}`,
            },
          },
        }),
      );
      const vault = fakeVault();
      vault.seed(serializeKeyFile({ sharedSecret: SECRET }));
      fetchSpy.mockImplementation(vault.fetch);
      return vault;
    }

    test("refuses a webrtc configuration with no relay before signing in to Vault", async () => {
      const vault = writeKeyStoreConfig({});
      const { exit, stdout, stderr } = await check("--relay", "--json");
      expect(exit).toBe("exit:64");
      expect(stdout).toBe("");
      expect(stderr).toContain("this configuration lists no relay");
      expect(stderr).not.toContain("Signing in to read the shared secret");
      expect(vault.requests).toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    test("names Vault on stderr where it signs in", async () => {
      const vault = writeKeyStoreConfig(OWN_RELAYS);
      const { exit, exitCode, stderr } = await check("--relay", "--json");
      expect(exit).toBe("");
      expect(exitCode).toBeUndefined();
      expect(stderr).toContain(
        "Signing in to read the shared secret from the Vault secret " +
          "secret/alcove/agency-b at https://vault.example.org:8200.",
      );
      expect(vault.requests).not.toEqual([]);
    });
  });

  test("reports an own relay this host made no connection to, remedied by opening outbound access to it", async () => {
    writeWebrtc(OWN_RELAYS);
    gathered.answers.set(OWN_TURN, { gathered: false, errorCodes: [701] });
    gathered.websocket.set(OWN_WEBSOCKET, {
      outcome: "not_reached",
      failure: "no-connection",
      certificateNotChecked: false,
    });
    const { exitCode, stdout } = await check("--relay", "--json");
    expect(exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
    expect((JSON.parse(stdout) as CheckOutput).problems).toEqual([
      {
        setting: "connection.turn[0]",
        cause: {
          kind: "relayNotReached",
          url: OWN_TURN,
          partnerRunsRelay: false,
        },
        remedy: {
          kind: "openOutboundAccess",
          host: "own-relay.example.org",
          port: 3478,
          protocol: "tcp",
        },
      },
      {
        setting: "connection.websocket_relay",
        cause: {
          kind: "relayNotReached",
          url: OWN_WEBSOCKET,
          partnerRunsRelay: false,
        },
        remedy: {
          kind: "openOutboundAccess",
          host: "own-relay.example.org",
          port: 443,
          protocol: "tcp",
        },
      },
    ]);
    const report = await check("--relay");
    expect(report.stdout.split("\n")).toEqual(
      checkStdoutLines(
        `Checked config file ${configFile}: 2 problems found.`,
        `  connection.turn[0]: Nothing on this host reached the relay at ${OWN_TURN}.`,
        "    To fix, give this host outbound access to own-relay.example.org " +
          "on TCP port 3478: have that port opened in this network's firewall " +
          "or proxy, or run from a network that allows it. If this host " +
          "already has that access, check that the url names the relay's " +
          "address and port.",
        `  connection.websocket_relay: Nothing on this host reached the relay at ${OWN_WEBSOCKET}.`,
        "    To fix, give this host outbound access to own-relay.example.org " +
          "on TCP port 443: have that port opened in this network's firewall " +
          "or proxy, or run from a network that allows it. If this host " +
          "already has that access, check that the url names the relay's " +
          "address and port.",
        forMoreOnEachRelay(),
        signedReceiptsOffLine(configFile),
      ),
    );
  });

  test.each([
    ["name-not-resolved", "its host name did not resolve"],
    [
      "no-answer",
      "its socket opened and closed, or the bound ran out after it opened",
    ],
  ] as const)(
    "remedies an own WebSocket relay not reached with %s (%s) by changing the setting",
    async (failure, _what) => {
      writeWebrtc(OWN_RELAYS);
      gathered.websocket.set(OWN_WEBSOCKET, {
        outcome: "not_reached",
        failure,
        certificateNotChecked: false,
      });
      expect(await relayProblems()).toEqual([
        {
          setting: "connection.websocket_relay",
          cause: {
            kind: "relayNotReached",
            url: OWN_WEBSOCKET,
            partnerRunsRelay: false,
          },
          remedy: {
            kind: "changeSetting",
            setting: "connection.websocket_relay",
          },
        },
      ]);
    },
  );

  test.each<[number, string[]]>([
    [4003, []],
    [4004, ["--replace-relay-key"]],
  ])(
    "remedies an own WebSocket relay closing with %i by enrolling the exchange there",
    async (closeCode, replace) => {
      writeWebrtc({ ...OWN_RELAYS, ...OWN_REGISTRAR });
      gathered.websocket.set(OWN_WEBSOCKET, {
        outcome: "not_admitted",
        closeCode,
      });
      expect(await relayProblems()).toEqual([
        {
          setting: "connection.websocket_relay",
          cause: {
            kind: "relayRefused",
            url: OWN_WEBSOCKET,
            partnerRunsRelay: false,
          },
          remedy: {
            kind: "runCommand",
            command: [
              "alcove",
              "relay",
              "enroll",
              ...replace,
              `--config-file=${configFile}`,
              `--key-file=${keyFile}`,
            ],
          },
        },
      ]);
    },
  );

  test.each([4003, 4004])(
    "remedies an own WebSocket relay closing with %i, where alcove relay enroll refuses the configuration for want of a relay_registrar, by adding it",
    async (closeCode) => {
      writeWebrtc(OWN_RELAYS);
      gathered.websocket.set(OWN_WEBSOCKET, {
        outcome: "not_admitted",
        closeCode,
      });
      expect(await relayProblems()).toEqual([
        {
          setting: "connection.websocket_relay",
          cause: {
            kind: "relayRefused",
            url: OWN_WEBSOCKET,
            partnerRunsRelay: false,
          },
          remedy: {
            kind: "changeSetting",
            setting: "connection.relay_registrar",
          },
        },
      ]);
    },
  );

  test.each<[string, Record<string, unknown>]>([
    ["where the invitation names no registrar and no exchange id", {}],
    [
      "dialed under the exchange id the invitation names",
      { websocket_exchange_id: "named-exchange" },
    ],
    [
      "where a run enrolls at the invitation's registrar",
      { registrar: "https://registrar.example.org" },
    ],
  ])(
    "asks the partner about an own WebSocket relay with the invitation's url closing with 4004, %s",
    async (_label, invitation) => {
      writeWebrtc({
        ...OWN_RELAYS,
        ...OWN_REGISTRAR,
        websocket_relay: INVITATION_WEBSOCKET,
        invitation_relay: { websocket: INVITATION_WEBSOCKET, ...invitation },
      });
      gathered.websocket.set(INVITATION_WEBSOCKET, {
        outcome: "not_admitted",
        closeCode: 4004,
      });
      expect((await relayProblems()).at(-1)).toEqual({
        setting: "connection.websocket_relay",
        cause: {
          kind: "relayRefused",
          url: INVITATION_WEBSOCKET,
          partnerRunsRelay: true,
        },
        remedy: { kind: "askPartner", setting: "connection.websocket_relay" },
      });
      expect((await check("--relay")).stdout.split("\n")).toContain(
        "    To fix, ask your partner about connection.websocket_relay, " +
          "which names the same relay as their invitation.",
      );
    },
  );

  test("remedies an own WebSocket relay refusing with another close code by changing the setting", async () => {
    writeWebrtc(OWN_RELAYS);
    gathered.websocket.set(OWN_WEBSOCKET, {
      outcome: "not_admitted",
      closeCode: 4001,
    });
    expect((await relayProblems())[0]?.remedy).toEqual({
      kind: "changeSetting",
      setting: "connection.websocket_relay",
    });
  });

  test.each<[WebSocketRelayAnswer, CheckRemedy, string]>([
    [
      { outcome: "not_admitted", closeCode: 4005 },
      { kind: "fixClock" },
      "correct this device's clock, then run the check again. If the " +
        "relay still refuses, ask the relay's operator to check its clock.",
    ],
    [
      {
        outcome: "not_admitted",
        closeCode: 4005,
        proofRemadeOnRelayClock: true,
      },
      { kind: "askRelayOperator" },
      "ask the relay's operator to check the relay and its key table, then " +
        "run the check again.",
    ],
    [
      { outcome: "not_admitted", closeCode: 4007 },
      { kind: "checkNetworkPath" },
      "check the network path to the relay, including any proxy, then run " +
        "the check again.",
    ],
    [
      { outcome: "not_admitted", closeCode: 4008 },
      { kind: "runAgainLater" },
      "run the check again later.",
    ],
    [
      { outcome: "not_admitted", closeCode: 1001 },
      { kind: "runAgainLater" },
      "run the check again later.",
    ],
    [
      { outcome: "not_admitted", closeCode: 1011 },
      { kind: "askRelayOperator" },
      "ask the relay's operator to check the relay and its key table, then " +
        "run the check again.",
    ],
  ])(
    "remedies an own WebSocket relay answering %o with %o, and says what to do",
    async (answer, remedy, text) => {
      writeWebrtc(OWN_RELAYS);
      gathered.websocket.set(OWN_WEBSOCKET, answer);
      expect(await relayProblems()).toEqual([
        {
          setting: "connection.websocket_relay",
          cause: {
            kind: "relayRefused",
            url: OWN_WEBSOCKET,
            partnerRunsRelay: false,
          },
          remedy,
        },
      ]);
      const report = await check("--relay");
      expect(report.stdout.split("\n")).toContain(`    To fix, ${text}`);
    },
  );

  test("asks the partner about the invitation's WebSocket relay that could not check the proof", async () => {
    writeWebrtc(INVITATION_RELAYS);
    gathered.websocket.set(INVITATION_WEBSOCKET, {
      outcome: "not_admitted",
      closeCode: 1011,
    });
    expect((await relayProblems())[0]?.remedy).toEqual({
      kind: "askPartner",
      setting: "connection.invitation_relay.websocket",
    });
  });

  const ASK_ABOUT_INVITATION_TURN: CheckRemedy = {
    kind: "askPartner",
    setting: "connection.invitation_relay.turn[0]",
  };

  test.each<
    [string, RelayCandidateAnswer, CheckProblem["cause"]["kind"], CheckRemedy]
  >([
    [
      "refused the credential, for the partner to correct",
      { gathered: false, errorCodes: [401] },
      "relayRefused",
      ASK_ABOUT_INVITATION_TURN,
    ],
    [
      "was not reached, by opening outbound access to it",
      { gathered: false, errorCodes: [701] },
      "relayNotReached",
      {
        kind: "openOutboundAccess",
        host: "relay.example.org",
        port: 443,
        protocol: "tcp",
      },
    ],
    [
      "named no cause, for the partner to correct",
      { gathered: false, errorCodes: [] },
      "relayNoAddress",
      ASK_ABOUT_INVITATION_TURN,
    ],
  ])(
    "reports a TURN relay of the invitation that %s",
    async (_name, answer, kind, remedy) => {
      writeWebrtc(INVITATION_RELAYS);
      gathered.answers.set(INVITATION_TURN, answer);
      expect(await relayProblems()).toEqual([
        {
          setting: "connection.invitation_relay.turn[0]",
          cause: { kind, url: INVITATION_TURN, partnerRunsRelay: true },
          remedy,
        },
      ]);
    },
  );

  test.each([
    ["turn:relay.example.org", "udp", 3478],
    ["turn:relay.example.org:3479?transport=tcp", "tcp", 3479],
    ["turns:relay.example.org", "tcp", 5349],
  ] as const)(
    "names the port and protocol of an invitation TURN url %s this host did not reach",
    async (url, protocol, port) => {
      writeWebrtc({
        invitation_relay: { turn: [url], websocket: INVITATION_WEBSOCKET },
      });
      gathered.answers.set(url, { gathered: false, errorCodes: [701] });
      expect((await relayProblems())[0]?.remedy).toEqual({
        kind: "openOutboundAccess",
        host: "relay.example.org",
        port,
        protocol,
      });
      expect((await check("--relay")).stdout.split("\n")[2]).toBe(
        "    To fix, give this host outbound access to relay.example.org on " +
          `${protocol.toUpperCase()} port ${port}: have that port opened in ` +
          "this network's firewall or proxy, or run from a network that " +
          "allows it. If this host already has that access, ask your " +
          "partner whether the relay is up." +
          (url.startsWith("turns:")
            ? " If this network intercepts TLS, set the " +
              "NODE_EXTRA_CA_CERTS environment variable to the path of its " +
              "certificate authority's file (in a container, mount the file " +
              "read-only and use its path there)."
            : ""),
      );
    },
  );

  test("escapes a relay url of the invitation in the report, as the host statement does", async () => {
    const hostile = "turns:relay\u001b[2J\u202Eexample.org:443?transport=tcp";
    writeWebrtc({
      invitation_relay: { turn: [hostile], websocket: INVITATION_WEBSOCKET },
    });
    gathered.answers.set(hostile, { gathered: false, errorCodes: [701] });
    const { stdout, stderr } = await check("--relay");
    const escaped = redactAndSanitizeForDisplay(hostile);
    expect(escaped).not.toBe(hostile);
    expect(stdout).toContain(
      `Nothing on this host reached the relay at ${escaped}.`,
    );
    expect(stderr).toContain(escaped);
    for (const output of [stdout, stderr]) {
      expect(output).not.toContain("\u001b");
      expect(output).not.toContain("\u202E");
    }
    const { stdout: json } = await check("--relay", "--json");
    expect((JSON.parse(json) as CheckOutput).problems[0]?.cause).toEqual({
      kind: "relayNotReached",
      url: hostile,
      partnerRunsRelay: true,
    });
  });

  test.each<[WebSocketRelayAnswer, CheckProblem["cause"]["kind"]]>([
    [{ outcome: "not_admitted", closeCode: 4003 }, "relayRefused"],
    [{ outcome: "unexpected_message" }, "relayUnexpectedAnswer"],
  ])(
    "reports the invitation's WebSocket relay answering %o as %s, for the partner to correct",
    async (answer, kind) => {
      writeWebrtc(INVITATION_RELAYS);
      gathered.websocket.set(INVITATION_WEBSOCKET, answer);
      expect(await relayProblems()).toEqual([
        {
          setting: "connection.invitation_relay.websocket",
          cause: { kind, url: INVITATION_WEBSOCKET, partnerRunsRelay: true },
          remedy: {
            kind: "askPartner",
            setting: "connection.invitation_relay.websocket",
          },
        },
      ]);
    },
  );

  test.each<[string, object, string, string]>([
    [
      "an own",
      OWN_RELAYS,
      OWN_WEBSOCKET,
      "the relay's operator whether its certificate",
    ],
    [
      "the invitation's",
      INVITATION_RELAYS,
      INVITATION_WEBSOCKET,
      "your partner whether the relay's certificate",
    ],
  ])(
    "remedies %s WebSocket relay whose certificate does not verify by trusting the network's certificate authority, else asking who runs it",
    async (_whose, relays, url, asked) => {
      writeWebrtc(relays);
      gathered.websocket.set(url, { outcome: "certificate_not_verified" });
      expect(await relayProblems()).toEqual([
        {
          setting:
            url === OWN_WEBSOCKET
              ? "connection.websocket_relay"
              : "connection.invitation_relay.websocket",
          cause: {
            kind: "relayCertificateNotVerified",
            url,
            partnerRunsRelay: url === INVITATION_WEBSOCKET,
          },
          remedy: { kind: "trustCertificateAuthority" },
        },
      ]);
      expect((await check("--relay")).stdout.split("\n")).toContain(
        "    To fix, if this network intercepts TLS, set the " +
          "NODE_EXTRA_CA_CERTS environment variable to the path of its " +
          "certificate authority's file (in a container, mount the file " +
          "read-only and use its path there), then run the check again. Otherwise " +
          `ask ${asked} is current and ` +
          "issued for its host.",
      );
    },
  );

  test("asks the relay's operator about an own TURN relay that gave no address and named no cause", async () => {
    writeWebrtc({ turn: [{ url: OWN_TURN }] });
    gathered.answers.set(OWN_TURN, { gathered: false, errorCodes: [] });
    expect(await relayProblems()).toEqual([
      {
        setting: "connection.turn[0]",
        cause: {
          kind: "relayNoAddress",
          url: OWN_TURN,
          partnerRunsRelay: false,
        },
        remedy: { kind: "askRelayOperator" },
      },
    ]);
    expect((await check("--relay")).stdout.split("\n")).toContain(
      "    To fix, ask the relay's operator to fix the relay, then run the " +
        "check again.",
    );
  });

  test.each([
    [INVITATION_WEBSOCKET, 443],
    ["wss://relay.example.org:8443/relay", 8443],
  ] as const)(
    "remedies the invitation's WebSocket relay %s not reached by opening outbound access to it",
    async (url, port) => {
      writeWebrtc({ invitation_relay: { websocket: url } });
      gathered.websocket.set(url, {
        outcome: "not_reached",
        failure: "no-connection",
        certificateNotChecked: false,
      });
      expect(await relayProblems()).toEqual([
        {
          setting: "connection.invitation_relay.websocket",
          cause: { kind: "relayNotReached", url, partnerRunsRelay: true },
          remedy: {
            kind: "openOutboundAccess",
            host: "relay.example.org",
            port,
            protocol: "tcp",
          },
        },
      ]);
    },
  );

  test.each([
    ["name-not-resolved", "its host name did not resolve"],
    [
      "no-answer",
      "its socket opened and closed, or the bound ran out after it opened",
    ],
  ] as const)(
    "remedies the invitation's WebSocket relay not reached with %s (%s) by asking the partner",
    async (failure, _what) => {
      writeWebrtc(INVITATION_RELAYS);
      gathered.websocket.set(INVITATION_WEBSOCKET, {
        outcome: "not_reached",
        failure,
        certificateNotChecked: false,
      });
      expect(await relayProblems()).toEqual([
        {
          setting: "connection.invitation_relay.websocket",
          cause: {
            kind: "relayNotReached",
            url: INVITATION_WEBSOCKET,
            partnerRunsRelay: true,
          },
          remedy: {
            kind: "askPartner",
            setting: "connection.invitation_relay.websocket",
          },
        },
      ]);
    },
  );

  describe("an enrollment at the invitation's registrar", () => {
    const REGISTRAR = "https://registrar.example.org";
    const REGISTRAR_SETTING = "connection.invitation_relay.registrar";

    beforeEach(() => {
      writeWebrtc({
        invitation_relay: {
          ...INVITATION_RELAYS.invitation_relay,
          registrar: REGISTRAR,
        },
      });
    });

    function fetchFailing(code: string): void {
      fetchSpy.mockImplementation(() =>
        Promise.reject(
          new TypeError("fetch failed", {
            cause: Object.assign(new Error(`connect ${code}`), { code }),
          }),
        ),
      );
    }

    test("that made no connection is reported first, remedied by opening outbound access to the registrar", async () => {
      fetchFailing("ECONNREFUSED");
      gathered.websocket.set(INVITATION_WEBSOCKET, {
        outcome: "not_admitted",
        closeCode: 4003,
      });
      const { exitCode, stdout } = await check("--relay", "--json");
      expect(exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
      expect((JSON.parse(stdout) as CheckOutput).problems).toEqual([
        {
          setting: REGISTRAR_SETTING,
          cause: {
            kind: "relayNotReached",
            url: REGISTRAR,
            partnerRunsRelay: true,
          },
          remedy: {
            kind: "openOutboundAccess",
            host: "registrar.example.org",
            port: 443,
            protocol: "tcp",
          },
        },
        {
          setting: "connection.invitation_relay.websocket",
          cause: {
            kind: "relayRefused",
            url: INVITATION_WEBSOCKET,
            partnerRunsRelay: true,
          },
          remedy: {
            kind: "askPartner",
            setting: "connection.invitation_relay.websocket",
          },
        },
      ]);
      expect((await check("--relay")).stdout.split("\n").slice(0, 3)).toEqual([
        `Checked config file ${configFile}: 2 problems found.`,
        `  ${REGISTRAR_SETTING}: Nothing on this host reached the relay registrar at ${REGISTRAR}.`,
        "    To fix, give this host outbound access to registrar.example.org " +
          "on TCP port 443: have that port opened in this network's firewall " +
          "or proxy, or run from a network that allows it.",
      ]);
    });

    test.each(["ENOTFOUND", "ECONNRESET"])(
      "that failed with %s is reported first, for the partner whose invitation names it",
      async (code) => {
        fetchFailing(code);
        expect(await relayProblems()).toEqual([
          {
            setting: REGISTRAR_SETTING,
            cause: {
              kind: "relayNotReached",
              url: REGISTRAR,
              partnerRunsRelay: true,
            },
            remedy: { kind: "askPartner", setting: REGISTRAR_SETTING },
          },
        ]);
      },
    );

    test("that the registrar answered and refused is reported first as refused", async () => {
      fetchSpy.mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: "held" }), { status: 409 }),
        ),
      );
      expect(await relayProblems()).toEqual([
        {
          setting: REGISTRAR_SETTING,
          cause: {
            kind: "relayRefused",
            url: REGISTRAR,
            partnerRunsRelay: true,
          },
          remedy: { kind: "askPartner", setting: REGISTRAR_SETTING },
        },
      ]);
      expect((await check("--relay")).stdout.split("\n")[1]).toBe(
        `  ${REGISTRAR_SETTING}: The relay registrar at ${REGISTRAR} answered and did not enroll this exchange.`,
      );
    });

    test("that failed exits alcove relay check and alcove check --relay alike, with the relays answering", async () => {
      fetchFailing("ECONNRESET");
      const files = [`--config-file=${configFile}`, `--key-file=${keyFile}`];
      const relayCheck = await run(["relay", "check", ...files]);
      expect(relayCheck.exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
      expect(relayCheck.stderr).toContain("FAIL: the relay registrar at");
      const checked = await run(["check", "--relay", ...files]);
      expect(checked.exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
      expect(checked.stdout).toContain("1 problem found.");
      expect(checked.stdout).toContain(`relay at ${INVITATION_TURN} answered.`);
    });

    test("that succeeded is no problem", async () => {
      fetchSpy.mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify({ maxAgeDays: null, lapsesAt: null }), {
            status: 200,
          }),
        ),
      );
      expect(await relayProblems()).toEqual([]);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });

  test("remedies an own relay refusing the derived credential, where alcove relay enroll refuses the configuration, by adding the relay_registrar", async () => {
    writeWebrtc({ turn: [{ url: OWN_TURN }] });
    gathered.answers.set(OWN_TURN, { gathered: false, errorCodes: [401] });
    expect((await relayProblems())[0]?.remedy).toEqual({
      kind: "changeSetting",
      setting: "connection.relay_registrar",
    });
    expect((await check("--relay")).stdout.split("\n")[2]).toBe(
      "    To fix, set connection.relay_registrar in the config file, then " +
        "run alcove relay enroll " +
        shownCommandWord(`--config-file=${configFile}`),
    );
  });

  /** Runs `alcove check --relay` with `args` from the test's folder. */
  async function checkFromFolder(...args: string[]): Promise<string[]> {
    const cwd = process.cwd();
    try {
      process.chdir(dir);
      return (await run(["check", "--relay", ...args])).stdout.split("\n");
    } finally {
      process.chdir(cwd);
    }
  }

  test.each([
    [4003, "alcove relay enroll."],
    [4004, "alcove relay enroll --replace-relay-key."],
  ])(
    "names, for an own WebSocket relay closing with %i and no relay_registrar, %s",
    async (closeCode, command) => {
      writeWebrtc(OWN_RELAYS);
      gathered.websocket.set(OWN_WEBSOCKET, {
        outcome: "not_admitted",
        closeCode,
      });
      expect(await checkFromFolder()).toContain(
        "    To fix, set connection.relay_registrar in the config file, then " +
          `run ${command}`,
      );
    },
  );

  test.each<[string, boolean, boolean]>([
    ["--config-file and --key-file", true, true],
    ["--config-file alone", true, false],
    ["--key-file alone", false, true],
    ["neither flag", false, false],
  ])(
    "writes the relay commands over the files named by %s",
    async (_label, giveConfig, giveKey) => {
      const spaced = path.join(dir, "my exchange");
      fs.mkdirSync(spaced);
      configFile = path.join(giveConfig ? spaced : dir, "alcove.yaml");
      keyFile = giveKey
        ? path.join(spaced, "my.key")
        : path.join(path.dirname(configFile), ".alcove.key");
      writeWebrtc(OWN_RELAYS);
      saveKeyFile(keyFile, { sharedSecret: SECRET });
      gathered.websocket.set(OWN_WEBSOCKET, {
        outcome: "not_admitted",
        closeCode: 4004,
      });
      const given = [
        ...(giveConfig ? [`--config-file=${configFile}`] : []),
        ...(giveKey ? [`--key-file=${keyFile}`] : []),
      ];
      const files = given.map((word) => ` ${shownCommandWord(word)}`).join("");
      const end = files === "" ? "." : files;
      const lines = await checkFromFolder(...given);
      expect(lines).toContain(
        "    To fix, set connection.relay_registrar in the config file, then " +
          `run alcove relay enroll --replace-relay-key${end}`,
      );
      expect(lines).toContain(
        `For more on each relay, run alcove relay check${end}`,
      );
    },
  );

  test("remedies an own relay refusing the derived credential by enrolling there", async () => {
    writeWebrtc({ turn: [{ url: OWN_TURN }], ...OWN_REGISTRAR });
    gathered.answers.set(OWN_TURN, { gathered: false, errorCodes: [401] });
    expect(await relayProblems()).toEqual([
      {
        setting: "connection.turn[0]",
        cause: { kind: "relayRefused", url: OWN_TURN, partnerRunsRelay: false },
        remedy: {
          kind: "runCommand",
          command: [
            "alcove",
            "relay",
            "enroll",
            `--config-file=${configFile}`,
            `--key-file=${keyFile}`,
          ],
        },
      },
    ]);
  });

  test.each<[number, string[]]>([
    [4003, []],
    [4004, ["--replace-relay-key"]],
  ])(
    "gives a relay closing with %i an enrollment whose paths beginning with '-' are read as given",
    async (closeCode, replace) => {
      gathered.websocket.set(OWN_WEBSOCKET, {
        outcome: "not_admitted",
        closeCode,
      });
      const cwd = process.cwd();
      try {
        process.chdir(dir);
        configFile = "-alcove.yaml";
        keyFile = "-alcove.key";
        writeWebrtc({ ...OWN_RELAYS, ...OWN_REGISTRAR });
        saveKeyFile(keyFile, { sharedSecret: SECRET });
        const { stdout } = await check(
          `--key-file=${keyFile}`,
          "--relay",
          "--json",
        );
        const [problem] = (JSON.parse(stdout) as CheckOutput).problems;
        const words = [
          "relay",
          "enroll",
          ...replace,
          "--config-file=-alcove.yaml",
          "--key-file=-alcove.key",
        ];
        expect(problem?.remedy).toEqual({
          kind: "runCommand",
          command: ["alcove", ...words],
        });
        // With no key at the path given, the command stops on reading it,
        // before it asks for a token or contacts the registrar.
        fs.rmSync(keyFile);
        const { exit, stderr } = await run(words);
        expect(exit).toMatch(/^exit:/);
        expect(stderr).toContain("-alcove.key");
        expect(stderr).not.toContain("Not enough arguments");
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        process.chdir(cwd);
      }
    },
  );

  test("remedies an own relay refusing its static credential by changing the entry", async () => {
    writeWebrtc({
      turn: [
        { url: STATIC_TURN, username: "alcove", credential: STATIC_CREDENTIAL },
      ],
    });
    gathered.answers.set(STATIC_TURN, { gathered: false, errorCodes: [441] });
    const { stdout, stderr } = await check("--relay", "--json");
    expect((JSON.parse(stdout) as CheckOutput).problems).toEqual([
      {
        setting: "connection.turn[0]",
        cause: {
          kind: "relayRefused",
          url: STATIC_TURN,
          partnerRunsRelay: false,
        },
        remedy: { kind: "changeSetting", setting: "connection.turn[0]" },
      },
    ]);
    for (const output of [stdout, stderr, (await check("--relay")).stdout]) {
      expect(output).not.toContain(STATIC_CREDENTIAL);
      expect(output).not.toContain(SECRET);
    }
  });

  test("refuses, as relay check does, a webrtc configuration with no relay", async () => {
    writeWebrtc({});
    const { exit, stdout, stderr } = await check("--relay", "--json");
    expect(exit).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain("this configuration lists no relay");
    expect(gatherRelayCandidate).not.toHaveBeenCalled();
  });
});

describe("alcove check, a webrtc connection with no role", () => {
  const PROBLEM: CheckProblem = {
    setting: "connection.role",
    cause: { kind: "connectionRoleMissing" },
    remedy: { kind: "changeSetting", setting: "connection.role" },
  };
  const NOT_CHECKED =
    "The relays were not checked, since connection.role is not set.";

  beforeEach(() => {
    saveKeyFile(keyFile, { sharedSecret: SECRET });
    writeWebrtc({ ...OWN_RELAYS, role: undefined });
  });

  test.each([
    { flags: [], said: false },
    { flags: ["--relay"], said: true },
  ])(
    "with flags $flags reports it once, exits 78, and contacts no host",
    async ({ flags, said }) => {
      const json = await check(...flags, "--json");
      expect(json.exit).toBe("");
      expect(json.exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
      expect((JSON.parse(json.stdout) as CheckOutput).problems).toEqual([
        PROBLEM,
      ]);
      expect(json.stderr.includes(NOT_CHECKED)).toBe(said);

      const report = await check(...flags);
      expect(report.exit).toBe("");
      expect(report.exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
      expect(report.stdout).toBe(
        checkStdoutLines(
          `Checked config file ${configFile}: 1 problem found.`,
          "  connection.role: This webrtc connection has no `role`: without it, a run cannot tell which side of the exchange this is.",
          "    To fix, set `role: inviter` or `role: acceptor` on the connection block.",
          signedReceiptsOffLine(configFile),
        ).join("\n"),
      );
      expect(report.stderr.includes(NOT_CHECKED)).toBe(said);
      expect(gatherRelayCandidate).not.toHaveBeenCalled();
      expect(askWebSocketRelay).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  test("still asks a TURN relay, which takes no role", async () => {
    writeWebrtc({ turn: OWN_RELAYS.turn, role: undefined });
    expect(await relayProblems()).toEqual([PROBLEM]);
    expect(gatherRelayCandidate).toHaveBeenCalledTimes(1);
  });
});
