import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import type { RTCIceServer } from "werift";
import {
  CHECK_PROBLEMS_EXIT_CODE,
  type CheckOutput,
  type CheckProblem,
} from "@alcove/cli-contract";
import { redactAndSanitizeForDisplay } from "@alcove/core";

import { buildCli } from "../../../src/cliParser";
import { configurationProblems } from "../../../src/commands/check";
import type { RelayCandidateAnswer } from "../../../src/connection/webrtc/weriftPeer";
import type { WebSocketRelayAnswer } from "../../../src/doctor/websocketRelay";
import { saveKeyFile } from "../../../src/keyFile";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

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
const INVITATION_RELAYS = {
  invitation_relay: {
    turn: [INVITATION_TURN],
    websocket: INVITATION_WEBSOCKET,
  },
};

async function check(...args: string[]): Promise<{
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
    await buildCli([
      "check",
      "--config-file",
      configFile,
      ...args,
    ]).parseAsync();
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

async function relayProblems(): Promise<CheckProblem[]> {
  const { problems } = await configurationProblems(configFile, {
    relay: { keyFile, writeStatementLine: () => undefined },
  });
  return problems;
}

describe("alcove check without --relay", () => {
  test("contacts no host and reads no key file", async () => {
    writeWebrtc({ ...OWN_RELAYS, ...INVITATION_RELAYS });
    expect(fs.existsSync(keyFile)).toBe(false);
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

  test("refuses --key-file, which only --relay reads", async () => {
    writeWebrtc(OWN_RELAYS);
    const { exit, stdout, stderr } = await check("--key-file", keyFile);
    expect(exit).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain("--key-file is read only with --relay");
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

  test("reports a relay that does not answer, naming the setting and the relay", async () => {
    writeWebrtc(OWN_RELAYS);
    gathered.answers.set(OWN_TURN, { gathered: false, errorCodes: [701] });
    gathered.websocket.set(OWN_WEBSOCKET, {
      outcome: "not_reached",
      certificateNotChecked: false,
    });
    const { exitCode, stdout } = await check("--relay", "--json");
    expect(exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
    expect((JSON.parse(stdout) as CheckOutput).problems).toEqual([
      {
        setting: "connection.turn[0]",
        cause: { kind: "relayNotReached", url: OWN_TURN },
        remedy: { kind: "changeSetting", setting: "connection.turn[0]" },
      },
      {
        setting: "connection.websocket_relay",
        cause: { kind: "relayNotReached", url: OWN_WEBSOCKET },
        remedy: {
          kind: "changeSetting",
          setting: "connection.websocket_relay",
        },
      },
    ]);
    const report = await check("--relay");
    expect(report.stdout.split("\n")).toEqual([
      `Checked config file ${configFile}: 2 problems found.`,
      `  connection.turn[0]: Nothing on this host reached the relay at ${OWN_TURN}.`,
      "    To fix, set connection.turn[0] in the config file.",
      `  connection.websocket_relay: Nothing on this host reached the relay at ${OWN_WEBSOCKET}.`,
      "    To fix, set connection.websocket_relay in the config file.",
      "",
    ]);
  });

  test.each<[string, RelayCandidateAnswer, CheckProblem["cause"]["kind"]]>([
    [
      "refused the credential",
      { gathered: false, errorCodes: [401] },
      "relayRefused",
    ],
    [
      "was not reached",
      { gathered: false, errorCodes: [701] },
      "relayNotReached",
    ],
    ["named no cause", { gathered: false, errorCodes: [] }, "relayNoAddress"],
  ])(
    "reports a TURN relay of the invitation that %s, for the partner to correct",
    async (_name, answer, kind) => {
      writeWebrtc(INVITATION_RELAYS);
      gathered.answers.set(INVITATION_TURN, answer);
      expect(await relayProblems()).toEqual([
        {
          setting: "connection.invitation_relay.turn[0]",
          cause: { kind, url: INVITATION_TURN },
          remedy: {
            kind: "askPartner",
            setting: "connection.invitation_relay.turn[0]",
          },
        },
      ]);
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
    });
  });

  test.each<[WebSocketRelayAnswer, CheckProblem["cause"]["kind"]]>([
    [{ outcome: "not_admitted", closeCode: 4003 }, "relayRefused"],
    [
      { outcome: "not_reached", certificateNotChecked: false },
      "relayNotReached",
    ],
    [{ outcome: "certificate_not_verified" }, "relayCertificateNotVerified"],
    [{ outcome: "unexpected_message" }, "relayUnexpectedAnswer"],
  ])(
    "reports the invitation's WebSocket relay answering %o as %s",
    async (answer, kind) => {
      writeWebrtc(INVITATION_RELAYS);
      gathered.websocket.set(INVITATION_WEBSOCKET, answer);
      expect(await relayProblems()).toEqual([
        {
          setting: "connection.invitation_relay.websocket",
          cause: { kind, url: INVITATION_WEBSOCKET },
          remedy: {
            kind: "askPartner",
            setting: "connection.invitation_relay.websocket",
          },
        },
      ]);
    },
  );

  test("remedies an own relay refusing the derived credential by enrolling there", async () => {
    writeWebrtc({ turn: [{ url: OWN_TURN }] });
    gathered.answers.set(OWN_TURN, { gathered: false, errorCodes: [401] });
    expect(await relayProblems()).toEqual([
      {
        setting: "connection.turn[0]",
        cause: { kind: "relayRefused", url: OWN_TURN },
        remedy: {
          kind: "runCommand",
          command: [
            "alcove",
            "relay",
            "enroll",
            "--config-file",
            configFile,
            "--key-file",
            keyFile,
          ],
        },
      },
    ]);
  });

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
        cause: { kind: "relayRefused", url: STATIC_TURN },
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
