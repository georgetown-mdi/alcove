import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { serializeKeyFile } from "@alcove/session/keyFile";
import { UsageError } from "@alcove/errors/errors";
import { deriveRelayExchangeId } from "@alcove/relay/relayCredential";
import { getLogger } from "@alcove/untrusted-text/logger";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { DEFAULT_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";

import type { RTCIceServer } from "werift";

import { mountHandler } from "../../../src/commands/doctor";
import {
  checkRelay,
  handler as relayHandler,
} from "../../../src/commands/relayCheck";
import { NO_RELAY_CANDIDATE_GATHERED } from "../../../src/connection/webrtc/iceDiagnostics";
import { runProbe } from "../../../src/doctor/probe";
import type { ProbeDeps } from "../../../src/doctor/probe";
import {
  ENROLLMENT_CHECK_ID,
  ENROLLMENT_FAILED_ACTION,
  laterMintedUrlNotContactedMeaning,
  NOT_CONTACTED_ACTION,
  RELAY_CHECK_NO_RELAY,
  RELAY_CHECK_ROLE_REQUIRED,
  RELAY_CHECK_WEBRTC_ONLY,
  relayCheckAllLeftOutMessage,
  relayCheckPlan,
  runRelayCheck,
  turnUrlTransport,
} from "../../../src/doctor/relay";
import type { RelayCandidateGathering } from "../../../src/doctor/relay";
import {
  DOCTOR_EXIT_CODE,
  overallOf,
  verdictLines,
  verdictOf,
} from "../../../src/doctor/verdict";
import type { DoctorReport } from "../../../src/doctor/verdict";
import {
  INVITATION_RELAY_NOT_ENROLLED_REMEDY,
  invitationRelayNotEnrolledStatement,
} from "../../../src/invitationRelayEnrollment";
import { saveKeyFile } from "../../../src/keyFile";
import { captureProcessExit, runToExit } from "../../exitCapture";
import { fakeVault } from "../../fakeVault";
import {
  argv,
  captureStdio,
  snapshotDiagnosticSinkAndLevel,
} from "../../loggingTestSupport";
import {
  fakeRegistrar,
  jsonResponse,
  registrationAnswer,
} from "../relayRegistrarFake";

// Every peer connection werift is asked for, from any path in this file: the
// relay is only ever contacted through one.
const weriftPeers = vi.hoisted(() => ({ constructed: 0 }));
vi.mock("werift", () => ({
  RTCPeerConnection: class {
    constructor() {
      weriftPeers.constructed += 1;
      throw new Error("no werift peer connection may be built in this file");
    }
  },
}));

// The gathering `relay check` uses when a handler runs it: a test installs its
// own stub for the run.
const handlerGathering = vi.hoisted(() => ({
  stub: undefined as RelayCandidateGathering | undefined,
}));
vi.mock(
  "../../../src/connection/webrtc/weriftPeer",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../src/connection/webrtc/weriftPeer")
    >()),
    gatherRelayCandidate: (server: RTCIceServer, signal: AbortSignal) => {
      if (handlerGathering.stub === undefined)
        throw new Error("no gathering stub installed");
      return handlerGathering.stub(server, signal);
    },
  }),
);

snapshotDiagnosticSinkAndLevel();

const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM";
const OWN_TURN = "turn:own-relay.example.org:3478?transport=tcp";
const STATIC_TURN = "turn:static-relay.example.org:3478";
const INVITATION_TURN = "turns:relay.example.org:443?transport=tcp";
const SECOND_INVITATION_TURN = "turn:relay-2.example.org:3478";
const REGISTRAR = "https://registrar.example.org";
const LAPSES_AT = "2026-01-01T01:10:00Z";
const CHECK_FILES = { configFile: "alcove.yaml", keyFile: ".alcove.key" };

const LATER_URL_MEANING =
  "a run of this configuration does not contact this relay: a run " +
  "allocates on the first TURN url it lists alone, so the check does not " +
  "ask it.";

const linkageTerms = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi",
  output: { expectsOutput: true, shareWithPartner: false },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

function webrtcConnection(extra: Record<string, unknown> = {}) {
  return {
    channel: "webrtc",
    server: { host: "peers.example.org" },
    role: "inviter",
    ...extra,
  };
}

let dir: string;
let configFile: string;
let keyFile: string;
let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-relay-check-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  saveKeyFile(keyFile, { sharedSecret: SECRET });
  weriftPeers.constructed = 0;
  fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("no request may be sent in this file"));
});

afterEach(() => {
  fetchSpy.mockRestore();
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeConfig(connection: Record<string, unknown>): void {
  fs.writeFileSync(
    configFile,
    YAML.stringify({ connection, linkage_terms: linkageTerms }),
  );
}

/**
 * Own entries first -- a minted one, then a static one -- then the
 * invitation's relay and registrar: a run allocates on the own minted entry
 * and does not enroll at the registrar.
 */
function writeOwnFirstConfig(): void {
  writeConfig(
    webrtcConnection({
      turn: [
        { url: OWN_TURN },
        {
          url: STATIC_TURN,
          username: "static-user",
          credential: "placeholder-not-a-secret",
        },
      ],
      invitation_relay: { turn: [INVITATION_TURN], registrar: REGISTRAR },
    }),
  );
}

/**
 * The invitation's two urls and its registrar alone: a run allocates on the
 * first invitation url and enrolls at the registrar.
 */
function writeInvitationFirstConfig(): void {
  writeConfig(
    webrtcConnection({
      invitation_relay: {
        turn: [INVITATION_TURN, SECOND_INVITATION_TURN],
        registrar: REGISTRAR,
      },
    }),
  );
}

/** A gathering that answers each url from `answers`, recording every request. */
function scriptedGathering(
  answers: Record<string, boolean | "never">,
  requests: Array<RTCIceServer>,
): RelayCandidateGathering {
  return (server, signal) => {
    requests.push(server);
    const answer = answers[server.urls as string];
    if (answer === "never")
      return new Promise((resolve) =>
        signal.addEventListener("abort", () =>
          resolve({ gathered: false, errorCodes: [] }),
        ),
      );
    return Promise.resolve({ gathered: answer === true, errorCodes: [] });
  };
}

function checkFor(report: DoctorReport, url: string) {
  const check = report.checks.find((entry) => entry.url === url);
  if (check === undefined) throw new Error(`no check for ${url}`);
  return check;
}

function contactedRelayLine(transportAndSource: string): string {
  return (
    `    The relay a run allocates on, ${transportAndSource}. The check asks ` +
    "it for a relay address, sending the credential a run sends there."
  );
}
const CONTACTED_RELAY_DISCLOSURE =
  "    Whoever runs that relay learns this device's network address.";
const REGISTRAR_DISCLOSURE =
  "    Whoever runs that registrar learns this device's network address.";
function laterUrlLine(transportAndSource: string): string {
  return (
    `    ${transportAndSource}. A run allocates on the first TURN url it ` +
    "lists alone."
  );
}

const OWN_FIRST_STATEMENT = [
  "This check contacts these hosts, as a run of this configuration does:",
  `  ${OWN_TURN}`,
  contactedRelayLine("over TCP, from connection.turn"),
  CONTACTED_RELAY_DISCLOSURE,
  "It does not contact these hosts, because a run of this configuration " +
    "does not:",
  `  ${STATIC_TURN}`,
  laterUrlLine("Over UDP, then TCP, from connection.turn"),
  `  ${INVITATION_TURN}`,
  laterUrlLine("Over TLS, from your partner's invitation"),
  `  ${REGISTRAR}`,
  "    The relay registrar your partner's invitation names. A run does not " +
    "enroll there, because the relay it allocates on is not one the " +
    "invitation names.",
  "It contacts nothing else.",
  "",
];

const INVITATION_FIRST_STATEMENT = [
  "This check contacts these hosts, as a run of this configuration does:",
  `  ${INVITATION_TURN}`,
  contactedRelayLine("over TLS, from your partner's invitation"),
  CONTACTED_RELAY_DISCLOSURE,
  `  ${REGISTRAR}`,
  "    The relay registrar your partner's invitation names. Before it asks " +
    "the relay, the check enrolls this exchange's relay key there, as a run " +
    "does just before it connects.",
  REGISTRAR_DISCLOSURE,
  "It does not contact these hosts, because a run of this configuration " +
    "does not:",
  `  ${SECOND_INVITATION_TURN}`,
  laterUrlLine("Over UDP, then TCP, from your partner's invitation"),
  "It contacts nothing else.",
  "",
];

const STATIC_FIRST_REGISTRAR_LINE =
  "    The relay registrar your partner's invitation names. A run does not " +
  "enroll there, because the relay it allocates on is sent its " +
  "connection.turn entry's own credential.";

test("every line of the host statement fits the display bound, so none is cut", () => {
  for (const line of [
    ...OWN_FIRST_STATEMENT,
    ...INVITATION_FIRST_STATEMENT,
    STATIC_FIRST_REGISTRAR_LINE,
  ])
    expect(line.length).toBeLessThanOrEqual(DEFAULT_MAX_DISPLAY_LENGTH);
});

test("the statement says whoever runs the contacted relay learns this device's network address, as it says of the registrar", async () => {
  writeInvitationFirstConfig();
  const lines: Array<string> = [];

  await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: (line) => lines.push(line),
    fetch: fakeRegistrar([registrationAnswer(null, LAPSES_AT)]).fetch,
    gather: scriptedGathering({ [INVITATION_TURN]: true }, []),
  });

  const relayIndex = lines.indexOf(`  ${INVITATION_TURN}`);
  const registrarIndex = lines.indexOf(`  ${REGISTRAR}`);
  expect(lines[relayIndex + 2]).toBe(
    "    Whoever runs that relay learns this device's network address.",
  );
  expect(lines[registrarIndex + 2]).toBe(
    "    Whoever runs that registrar learns this device's network address.",
  );
});

test("a url whose hostname is 252 characters is clipped on its own line alone, and its transport and source show on the line below", async () => {
  const longHost = [
    "a".repeat(63),
    "b".repeat(63),
    "c".repeat(63),
    "d".repeat(60),
  ].join(".");
  expect(longHost).toHaveLength(252);
  const firstLongUrl = `turn:${longHost}:3478`;
  const laterLongUrl = `turn:${longHost}:3479`;
  writeConfig(
    webrtcConnection({
      invitation_relay: {
        turn: [firstLongUrl, laterLongUrl],
        registrar: REGISTRAR,
      },
    }),
  );
  const lines: Array<string> = [];
  const registrar = fakeRegistrar([registrationAnswer(null, LAPSES_AT)]);

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: (line) => lines.push(line),
    fetch: registrar.fetch,
    gather: scriptedGathering({ [firstLongUrl]: true }, []),
  });

  const firstIndex = lines.indexOf(`  ${firstLongUrl}`);
  const laterIndex = lines.indexOf(`  ${laterLongUrl}`);
  expect(firstIndex).toBeGreaterThan(0);
  expect(laterIndex).toBeGreaterThan(firstIndex);
  expect(lines[firstIndex + 1]).toBe(
    contactedRelayLine("over UDP, then TCP, from your partner's invitation"),
  );
  expect(lines[firstIndex + 2]).toBe(CONTACTED_RELAY_DISCLOSURE);
  expect(lines[laterIndex + 1]).toBe(
    laterUrlLine("Over UDP, then TCP, from your partner's invitation"),
  );
  for (const [index, line] of lines.entries()) {
    const shown = String(redactAndSanitizeForDisplay(line));
    if (index === firstIndex || index === laterIndex) {
      expect(shown).not.toBe(line);
      expect(shown.startsWith(`  turn:${longHost.slice(0, 200)}`)).toBe(true);
    } else expect(shown).toBe(line);
  }
  expect(report.checks.map((check) => check.url)).toEqual([
    undefined,
    firstLongUrl,
    laterLongUrl,
  ]);
});

// --- a plain doctor contacts no relay and no registrar ------------------------

test("doctor probe and doctor mount build no peer connection and send no request", async () => {
  const contacted: Array<string> = [];
  const probeDeps: ProbeDeps = {
    runner: {
      run: () =>
        Promise.resolve({
          code: null,
          output: "",
          timedOut: false,
          spawnErrorCode: "ENOENT",
        }),
    },
    lookupHost: (host) => {
      contacted.push(host);
      return Promise.resolve("10.10.0.5");
    },
    connectTcp: (host) => {
      contacted.push(host);
      return Promise.resolve(true);
    },
    announce: () => undefined,
  };
  await runProbe(
    {
      server: "files.example.org",
      share: "exchange",
      subdirectory: "",
      username: "svc-alcove",
      domain: "",
      password: "",
      dialect: "",
      marker: "",
      token: "",
    },
    probeDeps,
  );

  const mountDirectory = fs.mkdtempSync(path.join(dir, "mount-"));
  const { restore } = captureStdio();
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const exitSpy = captureProcessExit();
  const previousExitCode = process.exitCode;
  try {
    await runToExit(() =>
      mountHandler(argv({ directory: mountDirectory, json: true })),
    );
  } finally {
    process.exitCode = previousExitCode;
    exitSpy.mockRestore();
    logSpy.mockRestore();
    restore();
  }

  expect(new Set(contacted)).toEqual(new Set(["files.example.org"]));
  expect(weriftPeers.constructed).toBe(0);
  expect(fetchSpy).not.toHaveBeenCalled();
});

// --- what the check contacts ---------------------------------------------------

test("an own-first configuration asks its first url alone, with the run's minted credential, and does not contact the registrar", async () => {
  writeOwnFirstConfig();
  const events: Array<string> = [];
  const requests: Array<RTCIceServer> = [];
  const registrar = fakeRegistrar([registrationAnswer(null, LAPSES_AT)]);
  const gather = scriptedGathering({ [OWN_TURN]: true }, requests);

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: (line) => events.push(`line ${line}`),
    fetch: (input, init) => {
      events.push(`enroll ${String(input)}`);
      return registrar.fetch(input, init);
    },
    gather: (server, signal) => {
      events.push(`request ${server.urls as string}`);
      return gather(server, signal);
    },
    now: new Date("2026-01-01T00:00:00Z"),
  });

  expect(events).toEqual([
    ...OWN_FIRST_STATEMENT.map((line) => `line ${line}`),
    `request ${OWN_TURN}`,
  ]);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.urls).toBe(OWN_TURN);
  expect(requests[0]?.username).toMatch(/^\d+:alcove$/);
  expect(requests[0]?.credential).not.toBe("placeholder-not-a-secret");
  expect(registrar.requests).toEqual([]);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(report.checks.map((check) => [check.id, check.status])).toEqual([
    [ENROLLMENT_CHECK_ID, "skipped"],
    ["turn_1", "ok"],
    ["turn_2", "skipped"],
    ["turn_3", "skipped"],
  ]);
});

test("an invitation-first configuration enrolls at the registrar once, before its one request, to the first url", async () => {
  writeInvitationFirstConfig();
  const events: Array<string> = [];
  const requests: Array<RTCIceServer> = [];
  const registrar = fakeRegistrar([registrationAnswer(null, LAPSES_AT)]);
  const gather = scriptedGathering({ [INVITATION_TURN]: true }, requests);

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: (line) => events.push(`line ${line}`),
    fetch: (input, init) => {
      events.push(`enroll ${String(input)}`);
      return registrar.fetch(input, init);
    },
    gather: (server, signal) => {
      events.push(`request ${server.urls as string}`);
      return gather(server, signal);
    },
  });

  const exchangeId = await deriveRelayExchangeId(SECRET);
  expect(events).toEqual([
    ...INVITATION_FIRST_STATEMENT.map((line) => `line ${line}`),
    `enroll ${REGISTRAR}/exchanges/${exchangeId}`,
    `request ${INVITATION_TURN}`,
  ]);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.username).toMatch(/^\d+:alcove$/);
  expect(registrar.requests).toHaveLength(1);
  expect(registrar.requests[0]).toMatchObject({
    method: "POST",
    authorization: null,
  });
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(report.checks.map((check) => [check.id, check.status])).toEqual([
    [ENROLLMENT_CHECK_ID, "ok"],
    ["turn_1", "ok"],
    ["turn_2", "skipped"],
  ]);
});

test("a static entry first, at an invitation url, is asked with its own pair and the registrar is not contacted", async () => {
  writeConfig(
    webrtcConnection({
      turn: [
        {
          url: INVITATION_TURN,
          username: "static-user",
          credential: "placeholder-not-a-secret",
        },
      ],
      invitation_relay: { turn: [INVITATION_TURN], registrar: REGISTRAR },
    }),
  );
  const lines: Array<string> = [];
  const requests: Array<RTCIceServer> = [];
  const registrar = fakeRegistrar([registrationAnswer()]);

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: (line) => lines.push(line),
    fetch: registrar.fetch,
    gather: scriptedGathering({ [INVITATION_TURN]: true }, requests),
  });

  expect(requests).toEqual([
    {
      urls: INVITATION_TURN,
      username: "static-user",
      credential: "placeholder-not-a-secret",
    },
  ]);
  expect(registrar.requests).toEqual([]);
  expect(lines).toContain(STATIC_FIRST_REGISTRAR_LINE);
  expect(verdictOf(report).checks[0]).toEqual({
    id: ENROLLMENT_CHECK_ID,
    status: "skipped",
    meaning:
      "a run of this configuration does not enroll at this registrar, " +
      "because the relay it allocates on is sent its connection.turn " +
      "entry's own credential, so the check does not contact it.",
    registrar: REGISTRAR,
  });
});

test("a registrar a run does not enroll at is a skipped enrollment line naming why", async () => {
  writeOwnFirstConfig();

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    gather: scriptedGathering({ [OWN_TURN]: true }, []),
  });

  expect(verdictOf(report).checks[0]).toEqual({
    id: ENROLLMENT_CHECK_ID,
    status: "skipped",
    meaning:
      "a run of this configuration does not enroll at this registrar, " +
      "because the relay it allocates on is not one the invitation names, " +
      "so the check does not contact it.",
    registrar: REGISTRAR,
  });
  expect(verdictLines(report)[0]).toBe(
    `SKIP: the relay registrar at ${REGISTRAR} that your partner's ` +
      "invitation names: not contacted.",
  );
  expect(overallOf(report)).toBe("ok");
});

test("a relay allowed_relays leaves out is not contacted, nor its registrar, and the statement names it as left out", async () => {
  writeConfig(
    webrtcConnection({
      turn: [{ url: OWN_TURN }],
      invitation_relay: { turn: [INVITATION_TURN], registrar: REGISTRAR },
      allowed_relays: ["own-relay.example.org"],
    }),
  );
  const lines: Array<string> = [];
  const requests: Array<RTCIceServer> = [];
  const registrar = fakeRegistrar([registrationAnswer()]);

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: (line) => lines.push(line),
    fetch: registrar.fetch,
    gather: scriptedGathering({ [OWN_TURN]: true }, requests),
  });

  expect(registrar.requests).toEqual([]);
  expect(requests.map((server) => server.urls)).toEqual([OWN_TURN]);
  const leftOut = lines.indexOf(`  ${INVITATION_TURN}`);
  expect(lines.slice(leftOut, leftOut + 2)).toEqual([
    `  ${INVITATION_TURN}`,
    "    Over TLS, from your partner's invitation. Left out by " +
      "connection.allowed_relays.",
  ]);
  expect(lines).toContain(
    `    The relay registrar your partner's invitation names. A run does ` +
      "not enroll there, because connection.allowed_relays leaves out the " +
      "relay it names.",
  );
  expect(report.checks.map((check) => check.id)).toEqual([
    ENROLLMENT_CHECK_ID,
    "turn_1",
  ]);
});

test("a configuration whose every TURN url allowed_relays leaves out is refused, naming them", async () => {
  writeConfig(
    webrtcConnection({
      turn: [{ url: OWN_TURN }],
      allowed_relays: ["elsewhere.example.org"],
    }),
  );
  const requests: Array<RTCIceServer> = [];

  await expect(
    checkRelay({
      configFile,
      keyFile,
      writeStatementLine: () => undefined,
      gather: scriptedGathering({}, requests),
    }),
  ).rejects.toThrow(
    `connection.allowed_relays leaves out every relay url this configuration ` +
      `lists (${OWN_TURN}), so a run contacts no relay and there is none to ` +
      "check. Nothing was contacted.",
  );
  expect(requests).toEqual([]);
});

test("a configuration whose invitation relay names no registrar contacts none, and says so", async () => {
  writeConfig(
    webrtcConnection({
      turn: [{ url: OWN_TURN }],
      relay_registrar: {
        url: "https://own-registrar.example.org",
        exchange_id: "exchange-1",
      },
      invitation_relay: { turn: [INVITATION_TURN] },
    }),
  );
  const lines: Array<string> = [];
  const requests: Array<RTCIceServer> = [];
  const registrar = fakeRegistrar([registrationAnswer()]);

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: (line) => lines.push(line),
    fetch: registrar.fetch,
    gather: scriptedGathering({ [OWN_TURN]: true }, requests),
  });

  expect(registrar.requests).toEqual([]);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(requests.map((server) => server.urls)).toEqual([OWN_TURN]);
  expect(lines).toContain(
    "It contacts nothing else. This configuration's invitation_relay names " +
      "no relay registrar, so it contacts none and enrolls nothing.",
  );
  expect(lines.join("\n")).not.toContain("own-registrar.example.org");
  expect(report.checks.map((check) => check.id)).toEqual(["turn_1", "turn_2"]);
});

test("a configuration with no invitation_relay block says it contacts nothing else, and does not name the block", async () => {
  writeConfig(
    webrtcConnection({
      turn: [{ url: OWN_TURN, username: "u", credential: "c" }],
    }),
  );
  const lines: Array<string> = [];

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: (line) => lines.push(line),
    gather: scriptedGathering({ [OWN_TURN]: true }, []),
  });

  expect(lines).toContain("It contacts nothing else.");
  expect(lines.join("\n")).not.toContain("invitation_relay");
  expect(lines.join("\n")).not.toContain("does not contact");
  expect(report.checks.map((check) => check.id)).toEqual(["turn_1"]);
});

// --- each outcome --------------------------------------------------------------

test("a relay that gives a relay candidate is reported reached", async () => {
  writeConfig(
    webrtcConnection({ invitation_relay: { turn: [INVITATION_TURN] } }),
  );

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    gather: scriptedGathering({ [INVITATION_TURN]: true }, []),
  });

  expect(verdictOf(report)).toEqual({
    version: 1,
    mode: "relay",
    overall: "ok",
    checks: [
      { id: "turn_1", status: "ok", url: INVITATION_TURN, transport: "tls" },
    ],
  });
  expect(verdictLines(report)[0]).toBe(
    `OK: ${INVITATION_TURN} over TLS, the relay a run allocates on: reached; ` +
      "the relay gave a relay address.",
  );
  expect(DOCTOR_EXIT_CODE[overallOf(report)]).toBe(0);
});

test("the relay a run allocates on that gives none fails the check, with the run's remedy, and exits 78", async () => {
  writeOwnFirstConfig();

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    gather: scriptedGathering({ [OWN_TURN]: false }, []),
  });

  expect(overallOf(report)).toBe("fix_and_retry");
  expect(DOCTOR_EXIT_CODE[overallOf(report)]).toBe(78);
  const own = checkFor(report, OWN_TURN);
  expect(own).toMatchObject({
    id: "turn_1",
    status: "fail",
    transport: "tcp",
    action:
      "Ask the relay's operator to fix the relay, or arrange a direct path; " +
      "waiting longer changes nothing.",
  });
  expect(own.summary).toBe(
    `${OWN_TURN} over TCP, the relay a run allocates on: ` +
      `${NO_RELAY_CANDIDATE_GATHERED} within 30 s.`,
  );
  expect(own.meaning).toContain("the reason is not reported");
  expect(own.meaning).toContain("alcove relay enroll");
  const lines = verdictLines(report).join("\n");
  expect(lines).toContain(`FAIL: ${OWN_TURN} over TCP`);
  expect(lines).toContain(
    "ACTION:  Ask the relay's operator to fix the relay, or arrange a direct",
  );
});

test("each later url is skipped, with no request, and leaves the verdict ok", async () => {
  writeOwnFirstConfig();
  const requests: Array<RTCIceServer> = [];

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    gather: scriptedGathering(
      { [OWN_TURN]: true, [STATIC_TURN]: true, [INVITATION_TURN]: true },
      requests,
    ),
  });

  expect(requests.map((server) => server.urls)).toEqual([OWN_TURN]);
  expect(overallOf(report)).toBe("ok");
  expect(DOCTOR_EXIT_CODE[overallOf(report)]).toBe(0);
  expect(verdictOf(report).checks.slice(2)).toEqual([
    {
      id: "turn_2",
      status: "skipped",
      meaning: LATER_URL_MEANING,
      action: NOT_CONTACTED_ACTION,
      url: STATIC_TURN,
      transport: "udp",
    },
    {
      id: "turn_3",
      status: "skipped",
      meaning: LATER_URL_MEANING,
      action: NOT_CONTACTED_ACTION,
      url: INVITATION_TURN,
      transport: "tls",
    },
  ]);
  expect(checkFor(report, STATIC_TURN).summary).toBe(
    `${STATIC_TURN}, listed after the relay a run allocates on: not contacted.`,
  );
  expect(NOT_CONTACTED_ACTION).toBe(
    "If this relay should be the one a run allocates on, list it first " +
      "under connection.turn and run this check again.",
  );
});

test("the later urls' shared meaning and action print once, under the last of them", async () => {
  writeOwnFirstConfig();

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    gather: scriptedGathering({ [OWN_TURN]: true }, []),
  });

  const lines = verdictLines(report);
  const second = lines.indexOf(
    `SKIP: ${STATIC_TURN}, listed after the relay a run allocates on: not contacted.`,
  );
  expect(second).toBeGreaterThan(0);
  expect(lines[second + 1]).toBe(
    `SKIP: ${INVITATION_TURN}, listed after the relay a run allocates on: not contacted.`,
  );
  expect(
    lines.filter((line) =>
      line.startsWith(
        "MEANING: a run of this configuration does not contact this relay",
      ),
    ),
  ).toHaveLength(1);
  expect(
    lines.filter((line) => line.startsWith("ACTION:  If this relay should be")),
  ).toHaveLength(1);
  expect(lines.at(-1)).toBe("ALL CHECKS PASSED");
});

test("a relay that has not answered when the bound expires is reported not reached", async () => {
  writeConfig(webrtcConnection({ turn: [{ url: OWN_TURN }] }));
  const started = Date.now();

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    gather: scriptedGathering({ [OWN_TURN]: "never" }, []),
    boundMs: 50,
  });

  expect(Date.now() - started).toBeLessThan(5_000);
  expect(checkFor(report, OWN_TURN)).toMatchObject({
    status: "fail",
    summary:
      `${OWN_TURN} over TCP, the relay a run allocates on: ` +
      `${NO_RELAY_CANDIDATE_GATHERED} within 0 s.`,
  });
});

test.each([OWN_TURN, INVITATION_TURN])(
  "a failure whose reason is not reported names no cause at %s",
  async (url) => {
    writeConfig(
      webrtcConnection({
        turn: [{ url, username: "u", credential: "c" }],
      }),
    );
    const report = await checkRelay({
      configFile,
      keyFile,
      writeStatementLine: () => undefined,
      gather: scriptedGathering({ [url]: false }, []),
    });

    expect(checkFor(report, url).meaning).toBe(
      "this relay gave no relay address, and the reason is not reported, " +
        "so the check cannot tell why.",
    );
  },
);

test("a gather that rejects ends the check with its error and aborts its signal", async () => {
  const signals: Array<AbortSignal> = [];
  const plan = relayCheckPlan(
    { turn: [{ url: OWN_TURN, username: "u", credential: "c" }] },
    undefined,
  );

  const checked = runRelayCheck(
    plan,
    (_server, signal) => {
      signals.push(signal);
      return Promise.reject(new Error("gather failed"));
    },
    { files: CHECK_FILES, enrollMissing: undefined, boundMs: 60_000 },
  );

  await expect(checked).rejects.toThrow("gather failed");
  expect(signals).toHaveLength(1);
  expect(signals[0]?.aborted).toBe(true);
});

test("an enrollment given where the run would not enroll is refused as a fault", async () => {
  const plan = relayCheckPlan(
    { turn: [{ url: OWN_TURN, username: "u", credential: "c" }] },
    undefined,
  );
  const requests: Array<RTCIceServer> = [];

  await expect(
    runRelayCheck(plan, scriptedGathering({}, requests), {
      files: CHECK_FILES,
      enrollMissing: undefined,
      boundMs: 60_000,
      enrollment: {
        registrar: REGISTRAR,
        outcome: { kind: "enrolled", lapsesAt: null },
      },
    }),
  ).rejects.toThrow("an enrollment is given exactly where a run enrolls");
  expect(requests).toEqual([]);
});

test("an invitation relay with no registrar that gives none names the missing enrollment", async () => {
  writeConfig(
    webrtcConnection({ invitation_relay: { turn: [INVITATION_TURN] } }),
  );

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    gather: scriptedGathering({ [INVITATION_TURN]: false }, []),
  });

  expect(checkFor(report, INVITATION_TURN).meaning).toContain(
    "until the exchange's relay key is enrolled there.",
  );
  expect(checkFor(report, INVITATION_TURN).meaning).not.toContain(
    "failed enrollment",
  );
});

// --- the enrollment's line -------------------------------------------------------

test("an enrollment the registrar confirms is an OK line with the lapse it states", async () => {
  writeInvitationFirstConfig();

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    fetch: fakeRegistrar([registrationAnswer(null, LAPSES_AT)]).fetch,
    gather: scriptedGathering({ [INVITATION_TURN]: true }, []),
  });

  expect(verdictOf(report)).toEqual({
    version: 1,
    mode: "relay",
    overall: "ok",
    checks: [
      {
        id: ENROLLMENT_CHECK_ID,
        status: "ok",
        registrar: REGISTRAR,
        lapses_at: LAPSES_AT,
      },
      { id: "turn_1", status: "ok", url: INVITATION_TURN, transport: "tls" },
      {
        id: "turn_2",
        status: "skipped",
        meaning: LATER_URL_MEANING,
        action: NOT_CONTACTED_ACTION,
        url: SECOND_INVITATION_TURN,
        transport: "udp",
      },
    ],
  });
  expect(verdictLines(report)[0]).toBe(
    `OK: the relay registrar at ${REGISTRAR} that your partner's invitation ` +
      `names enrolled this exchange, until ${LAPSES_AT}.`,
  );
});

test("an enrollment with no lapse states none, on the line and in the verdict", async () => {
  writeInvitationFirstConfig();

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    fetch: fakeRegistrar([registrationAnswer()]).fetch,
    gather: scriptedGathering({ [INVITATION_TURN]: true }, []),
  });

  expect(verdictOf(report).checks[0]).toEqual({
    id: ENROLLMENT_CHECK_ID,
    status: "ok",
    registrar: REGISTRAR,
  });
  expect(verdictLines(report)[0]).toBe(
    `OK: the relay registrar at ${REGISTRAR} that your partner's invitation ` +
      "names enrolled this exchange.",
  );
});

test("a refused enrollment is a FAIL line that fails the check, with the first url reached and a later one skipped", async () => {
  writeInvitationFirstConfig();
  const requests: Array<RTCIceServer> = [];

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    fetch: fakeRegistrar([jsonResponse(409, { error: "no" })]).fetch,
    gather: scriptedGathering({ [INVITATION_TURN]: true }, requests),
  });

  expect(requests).toHaveLength(1);
  expect(report.checks.map((check) => [check.id, check.status])).toEqual([
    [ENROLLMENT_CHECK_ID, "fail"],
    ["turn_1", "ok"],
    ["turn_2", "skipped"],
  ]);
  const enrollment = report.checks[0];
  expect(enrollment).toMatchObject({
    registrar: REGISTRAR,
    summary: invitationRelayNotEnrolledStatement(REGISTRAR, "HTTP 409: no"),
    action: ENROLLMENT_FAILED_ACTION,
  });
  expect(verdictOf(report).checks[0]).toEqual({
    id: ENROLLMENT_CHECK_ID,
    status: "fail",
    meaning: enrollment?.meaning,
    action: ENROLLMENT_FAILED_ACTION,
    registrar: REGISTRAR,
    remedy: {
      kind: "askPartner",
      setting: "connection.invitation_relay.registrar",
    },
    partner_runs_relay: true,
  });
  expect(verdictLines(report)[0]).toBe(
    `FAIL: the relay registrar at ${REGISTRAR} that your partner's ` +
      "invitation names did not enroll this exchange (HTTP 409: no).",
  );
  expect(overallOf(report)).toBe("fix_and_retry");
  expect(DOCTOR_EXIT_CODE[overallOf(report)]).toBe(78);
});

test("a refused enrollment with the first url not reached fails the check on that url's line", async () => {
  writeInvitationFirstConfig();

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    fetch: fakeRegistrar([jsonResponse(409, { error: "no" })]).fetch,
    gather: scriptedGathering({ [INVITATION_TURN]: false }, []),
  });

  expect(report.checks.map((check) => [check.id, check.status])).toEqual([
    [ENROLLMENT_CHECK_ID, "fail"],
    ["turn_1", "fail"],
    ["turn_2", "skipped"],
  ]);
  const invitation = checkFor(report, INVITATION_TURN);
  expect(invitation.action).toBe(
    "Ask your partner to fix the relay, or arrange a direct path; waiting " +
      "longer changes nothing.",
  );
  expect(invitation.meaning).toContain(
    "The likely cause is the failed enrollment above",
  );
  expect(overallOf(report)).toBe("fix_and_retry");
  expect(DOCTOR_EXIT_CODE[overallOf(report)]).toBe(78);
});

test("a failed enrollment's action is to retry, then ask the partner about the registrar", () => {
  expect(ENROLLMENT_FAILED_ACTION).toBe(
    "Run this check again. If the enrollment keeps failing, ask your " +
      "partner whether the relay registrar their invitation names is up. A " +
      "run goes on without this enrollment, but the relay your partner's " +
      "invitation names refuses the run's credential until either of you " +
      "enrolls the exchange there.",
  );
  expect(ENROLLMENT_FAILED_ACTION).not.toBe(
    INVITATION_RELAY_NOT_ENROLLED_REMEDY,
  );
});

test("a registrar that cannot be reached is a FAIL line, and the relay is still asked", async () => {
  writeInvitationFirstConfig();
  const requests: Array<RTCIceServer> = [];

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    fetch: fakeRegistrar([]).fetch,
    gather: scriptedGathering({ [INVITATION_TURN]: true }, requests),
  });

  expect(requests).toHaveLength(1);
  const enrollment = report.checks[0];
  expect(enrollment?.status).toBe("fail");
  expect(enrollment?.summary).toMatch(
    /^the relay registrar at https:\/\/registrar\.example\.org that your partner's invitation names did not enroll this exchange \(.+\)\.$/,
  );
  expect(enrollment?.action).toBe(ENROLLMENT_FAILED_ACTION);
  expect(checkFor(report, INVITATION_TURN).status).toBe("ok");
  expect(overallOf(report)).toBe("fix_and_retry");
});

test.each([
  ["ECONNREFUSED", true],
  ["EHOSTUNREACH", true],
  ["ENOTFOUND", false],
  ["ECONNRESET", false],
])(
  "a registrar that failed with %s names opening outbound access to it: %s",
  async (code, opensAccess) => {
    writeInvitationFirstConfig();
    const refusing = (() =>
      Promise.reject(
        new TypeError("fetch failed", {
          cause: Object.assign(new Error(`connect ${code}`), { code }),
        }),
      )) as typeof globalThis.fetch;

    const report = await checkRelay({
      configFile,
      keyFile,
      writeStatementLine: () => undefined,
      fetch: refusing,
      gather: scriptedGathering({ [INVITATION_TURN]: true }, []),
    });

    expect(report.checks[0]).toMatchObject({
      id: ENROLLMENT_CHECK_ID,
      status: "fail",
      action: opensAccess
        ? "Give this host outbound access to registrar.example.org on TCP " +
          "port 443: have that port opened in this network's firewall or " +
          "proxy, or run from a network that allows it, then run this check " +
          "again. A run goes on without this enrollment, but the relay your " +
          "partner's invitation names refuses the run's credential until " +
          "either of you enrolls the exchange there."
        : ENROLLMENT_FAILED_ACTION,
    });
  },
);

// --- the host statement through the handler -------------------------------------

test.each([
  ["--json at the default level", { json: true }],
  ["--json at warn", { json: true, "log-level": "warn" }],
  ["--json at silent", { json: true, "log-level": "silent" }],
  ["the check lines at warn", { "log-level": "warn" }],
  ["the check lines at silent", { "log-level": "silent" }],
] as const)(
  "the handler writes the host statement to stderr before its first request, %s",
  async (_label, flags) => {
    writeInvitationFirstConfig();
    const registrar = fakeRegistrar([registrationAnswer(null, LAPSES_AT)]);
    const { stdoutWrites, stderrWrites, restore } = captureStdio();
    const logSpy = vi
      .spyOn(console, "log")
      .mockImplementation((...args: unknown[]) => {
        stdoutWrites.push(args.map((a) => String(a)).join(" ") + "\n");
      });
    const stderrBefore: Array<string> = [];
    fetchSpy.mockImplementation(
      (input: string | URL | Request, init?: RequestInit) => {
        stderrBefore.push(stderrWrites.join(""));
        return registrar.fetch(input, init);
      },
    );
    const requests: Array<RTCIceServer> = [];
    handlerGathering.stub = (server, signal) => {
      stderrBefore.push(stderrWrites.join(""));
      return scriptedGathering({}, requests)(server, signal);
    };
    const previousExitCode = process.exitCode;
    try {
      await relayHandler(
        argv({ "config-file": configFile, "key-file": keyFile, ...flags }),
      );
    } finally {
      process.exitCode = previousExitCode;
      logSpy.mockRestore();
      restore();
      handlerGathering.stub = undefined;
    }

    expect(registrar.requests).toHaveLength(1);
    expect(requests.map((server) => server.urls)).toEqual([INVITATION_TURN]);
    expect(stderrBefore).toHaveLength(2);
    for (const written of stderrBefore)
      expect(written).toContain(INVITATION_FIRST_STATEMENT.join("\n"));
    if ("json" in flags) {
      const stdout = stdoutWrites.join("");
      expect(stdout.trimEnd().split("\n")).toHaveLength(1);
      expect(JSON.parse(stdout)).toMatchObject({ mode: "relay" });
      expect(stdout).not.toContain("network address");
    }
  },
);

/** What `run` writes to stderr, and the exit code it leaves. */
async function stderrAndExitCode(
  run: () => Promise<void>,
): Promise<{ stderr: string; exitCode: typeof process.exitCode }> {
  const { stderrWrites, restore } = captureStdio();
  const previousExitCode = process.exitCode;
  try {
    await run();
    return { stderr: stderrWrites.join(""), exitCode: process.exitCode };
  } finally {
    process.exitCode = previousExitCode;
    restore();
  }
}

test.each([
  ["warn", false, true],
  ["error", false, true],
  ["silent", false, false],
  ["warn", true, false],
] as const)(
  "at --log-level=%s, with the relay reached %s, the handler prints the check lines: %s",
  async (level, reached, printed) => {
    writeOwnFirstConfig();
    handlerGathering.stub = scriptedGathering({ [OWN_TURN]: reached }, []);
    try {
      const { stderr, exitCode } = await stderrAndExitCode(() =>
        relayHandler(
          argv({
            "config-file": configFile,
            "key-file": keyFile,
            "log-level": level,
          }),
        ),
      );
      expect(exitCode).toBe(reached ? 0 : 78);
      expect(stderr.includes(`FAIL: ${OWN_TURN}`)).toBe(printed);
      expect(stderr.includes("ACTION: ")).toBe(printed);
      expect(stderr.includes("NOT READY YET")).toBe(printed);
      expect(stderr).not.toContain("ALL CHECKS PASSED");
    } finally {
      handlerGathering.stub = undefined;
    }
  },
);

test("doctor mount that fails at --log-level=warn prints no check lines", async () => {
  const missing = path.join(dir, "not-there");
  const run = (level: string) =>
    stderrAndExitCode(() =>
      mountHandler(argv({ directory: missing, "log-level": level })),
    );
  const atInfo = await run("info");
  expect(atInfo.stderr).toContain("FAIL: ");
  const atWarn = await run("warn");
  expect(atWarn.exitCode).toBe(atInfo.exitCode);
  expect(atWarn.stderr).toBe("");
});

test("the handler writes the host statement to the log file before its first request, at silent and under --json", async () => {
  writeOwnFirstConfig();
  const logFile = path.join(dir, "doctor.log");
  const { stdoutWrites, stderrWrites, restore } = captureStdio();
  const logSpy = vi
    .spyOn(console, "log")
    .mockImplementation((...args: unknown[]) => {
      stdoutWrites.push(args.map((a) => String(a)).join(" ") + "\n");
    });
  const fileBefore: Array<string> = [];
  const requests: Array<RTCIceServer> = [];
  handlerGathering.stub = (server, signal) => {
    fileBefore.push(fs.readFileSync(logFile, "utf8"));
    return scriptedGathering({}, requests)(server, signal);
  };
  const previousExitCode = process.exitCode;
  try {
    await relayHandler(
      argv({
        "config-file": configFile,
        "key-file": keyFile,
        "log-file": logFile,
        "log-level": "silent",
        json: true,
      }),
    );
  } finally {
    process.exitCode = previousExitCode;
    logSpy.mockRestore();
    restore();
    handlerGathering.stub = undefined;
  }

  expect(fetchSpy).not.toHaveBeenCalled();
  expect(requests.map((server) => server.urls)).toEqual([OWN_TURN]);
  expect(fileBefore).toHaveLength(1);
  expect(fileBefore[0]).toContain(OWN_FIRST_STATEMENT.join("\n"));
  expect(stderrWrites.join("")).toBe("");
  expect(stdoutWrites.join("").trimEnd().split("\n")).toHaveLength(1);
  expect(stdoutWrites.join("")).not.toContain("It does not contact");
});

// --- the refusals --------------------------------------------------------------

test("a configuration that is not webrtc is refused before anything is contacted", async () => {
  writeConfig({ channel: "filedrop", path: path.join(dir, "drop") });
  const requests: Array<RTCIceServer> = [];
  const lines: Array<string> = [];

  const checked = checkRelay({
    configFile,
    keyFile,
    writeStatementLine: (line) => lines.push(line),
    gather: scriptedGathering({}, requests),
  });

  await expect(checked).rejects.toThrow(UsageError);
  await expect(checked).rejects.toThrow(RELAY_CHECK_WEBRTC_ONLY);
  expect(lines).toEqual([]);
  expect(requests).toEqual([]);
});

test("a key_store configuration is checked with the secret Vault holds, with no key file beside it", async () => {
  const tokenFile = path.join(dir, "sa-token");
  fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
  fs.rmSync(keyFile);
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: webrtcConnection({ turn: [{ url: OWN_TURN }] }),
      linkage_terms: linkageTerms,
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
  const requests: Array<RTCIceServer> = [];

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => {},
    gather: scriptedGathering({ [OWN_TURN]: true }, requests),
    now: new Date("2026-01-01T00:00:00Z"),
  });

  expect(vault.requests.map((request) => request.method)).toEqual([
    "POST",
    "GET",
  ]);
  expect(requests[0]?.username).toMatch(/^\d+:alcove$/);
  expect(report.checks.map((check) => [check.id, check.status])).toEqual([
    ["turn_1", "ok"],
  ]);
  expect(fs.existsSync(keyFile)).toBe(false);
});

/**
 * A key_store configuration over `connection`, with `extra` at the top level,
 * and a Vault holding the secret that answers every request.
 */
function keyStoreConfig(
  connection: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): ReturnType<typeof fakeVault> {
  const tokenFile = path.join(dir, "sa-token");
  fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
  fs.rmSync(keyFile, { force: true });
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection,
      linkage_terms: linkageTerms,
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
      ...extra,
    }),
  );
  const vault = fakeVault();
  vault.seed(serializeKeyFile({ sharedSecret: SECRET }));
  fetchSpy.mockImplementation(vault.fetch);
  return vault;
}

test("a TURN credential reference it cannot read is refused before the key store is opened", async () => {
  const vault = keyStoreConfig(
    webrtcConnection({
      turn: [
        { url: STATIC_TURN, username: "u", credential: "@missing/turn-pw" },
      ],
    }),
  );
  const requests: Array<RTCIceServer> = [];

  const checked = checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => {},
    gather: scriptedGathering({ [STATIC_TURN]: true }, requests),
  });

  await expect(checked).rejects.toThrow(UsageError);
  await expect(checked).rejects.toThrow(
    "there is no file at the path given for connection.turn[0].credential. " +
      `Check that path, then run again. A relative path starts at ${dir}.`,
  );
  expect(vault.requests).toEqual([]);
  expect(requests).toEqual([]);
});

test.each([
  [
    "no relay to check",
    { channel: "webrtc", server: { host: "peers.example.org" } },
    RELAY_CHECK_NO_RELAY,
  ],
  [
    "a WebSocket relay and no role",
    {
      channel: "webrtc",
      server: { host: "peers.example.org" },
      websocket_relay: "wss://own-relay.example.org/relay",
    },
    RELAY_CHECK_ROLE_REQUIRED,
  ],
  [
    "a channel that is not webrtc",
    { channel: "filedrop", path: "/tmp/alcove-drop" },
    RELAY_CHECK_WEBRTC_ONLY,
  ],
])(
  "a key_store configuration with %s is refused with Vault never signed in to",
  async (_name, connection, refusal) => {
    const vault = keyStoreConfig(connection);
    const lines: string[] = [];
    const requests: Array<RTCIceServer> = [];

    const checked = checkRelay({
      configFile,
      keyFile,
      writeStatementLine: (line) => lines.push(line),
      gather: scriptedGathering({}, requests),
    });

    await expect(checked).rejects.toThrow(UsageError);
    await expect(checked).rejects.toThrow(refusal);
    expect(vault.requests).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
    expect(requests).toEqual([]);
  },
);

test("a check that signs in to Vault names Vault on stderr first", async () => {
  const vault = keyStoreConfig(webrtcConnection({ turn: [{ url: OWN_TURN }] }));
  const lines: string[] = [];
  const linesAtFirstVaultRequest: string[][] = [];
  const vaultFetch = vault.fetch;
  fetchSpy.mockImplementation(((...args: Parameters<typeof fetch>) => {
    linesAtFirstVaultRequest.push([...lines]);
    return vaultFetch(...args);
  }) as typeof fetch);

  await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: (line) => lines.push(line),
    gather: scriptedGathering({ [OWN_TURN]: true }, []),
    now: new Date("2026-01-01T00:00:00Z"),
  });

  expect(linesAtFirstVaultRequest[0]).toEqual([
    "Signing in to read the shared secret from the Vault secret " +
      "secret/alcove/agency-b at https://vault.example.org:8200.",
  ]);
});

test("a key file configuration is not announced as a Vault sign-in", async () => {
  writeConfig(webrtcConnection({ turn: [{ url: OWN_TURN }] }));
  const lines: string[] = [];

  await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: (line) => lines.push(line),
    gather: scriptedGathering({ [OWN_TURN]: true }, []),
  });

  expect(lines.join("\n")).not.toContain("Vault");
});

test("a setting the check does not read stops nothing, however it is written", async () => {
  const vault = keyStoreConfig(
    webrtcConnection({
      server: {
        host: "peers.example.org",
        provision: {
          host: "wake.example.org",
          auth: { bearer: "@missing/wake-token" },
        },
      },
      turn: [{ url: OWN_TURN }],
    }),
    { signing: { mode: "certificate", identity_file: "id.json" } },
  );
  fs.writeFileSync(path.join(dir, "id.json"), "{}");
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-cwd-"));
  fs.writeFileSync(path.join(elsewhere, "id.json"), "{}");
  const warn = vi.spyOn(getLogger("config"), "warn");
  const previous = process.cwd();
  process.chdir(elsewhere);
  try {
    const report = await checkRelay({
      configFile,
      keyFile,
      writeStatementLine: () => {},
      gather: scriptedGathering({ [OWN_TURN]: true }, []),
      now: new Date("2026-01-01T00:00:00Z"),
    });
    expect(report.checks.map((check) => [check.id, check.status])).toEqual([
      ["turn_1", "ok"],
    ]);
    expect(vault.requests).not.toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    process.chdir(previous);
    warn.mockRestore();
    fs.rmSync(elsewhere, { recursive: true, force: true });
  }
});

test("a webrtc configuration listing no TURN url and no WebSocket relay is refused as having no relay to check", async () => {
  writeConfig(webrtcConnection({ stun: ["stun:stun.example.org:3478"] }));
  const requests: Array<RTCIceServer> = [];
  const lines: Array<string> = [];

  const checked = checkRelay({
    configFile,
    keyFile,
    writeStatementLine: (line) => lines.push(line),
    gather: scriptedGathering({}, requests),
  });

  await expect(checked).rejects.toThrow(RELAY_CHECK_NO_RELAY);
  expect(lines).toEqual([]);
  expect(requests).toEqual([]);
});

test("relay check on a configuration it refuses exits 64 and prints no verdict", async () => {
  writeConfig({ channel: "filedrop", path: path.join(dir, "drop") });
  const { stdoutWrites, stderrWrites, restore } = captureStdio();
  const logSpy = vi
    .spyOn(console, "log")
    .mockImplementation((...args: unknown[]) => {
      stdoutWrites.push(args.map((a) => String(a)).join(" "));
    });
  const exitSpy = captureProcessExit();
  try {
    await runToExit(() =>
      relayHandler(
        argv({ "config-file": configFile, "key-file": keyFile, json: true }),
      ),
    );
    expect(exitSpy).toHaveBeenCalledWith(64);
  } finally {
    exitSpy.mockRestore();
    logSpy.mockRestore();
    restore();
  }
  expect(stdoutWrites.join("")).toBe("");
  expect(stderrWrites.join("")).toContain("WebRTC exchange only");
  expect(weriftPeers.constructed).toBe(0);
});

// --- the transport each url names ----------------------------------------------

test.each([
  ["turn:relay.example.org:3478", "udp"],
  ["turn:relay.example.org:3478?transport=udp", "udp"],
  ["turn:relay.example.org:3478?transport=tcp", "tcp"],
  ["turns:relay.example.org:443", "tls"],
  ["turns:relay.example.org:443?transport=tcp", "tls"],
] as const)("%s names %s", (url, transport) => {
  expect(turnUrlTransport(url)).toBe(transport);
});

// --- a turn entry naming Cloudflare ---------------------------------------------

const CLOUDFLARE_ENTRY = {
  provider: "cloudflare",
  key_id: "0123456789abcdef0123456789abcdef",
  api_token: "placeholder-turn-api-token-4444",
};
const MINTED_443 = "turns:turn.cloudflare.com:443?transport=tcp";

/** A stubbed minting API, recording every request it is sent. */
function mintingApi(urls: string[] = [MINTED_443]) {
  const calls: string[] = [];
  const fetch: typeof globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response(
      JSON.stringify({
        iceServers: [
          { urls, username: "minted-user", credential: "minted-credential" },
        ],
      }),
      { status: 201 },
    );
  };
  return { calls, fetch };
}

async function refusalOf(
  api: ReturnType<typeof mintingApi>,
  lines: string[],
): Promise<Error> {
  try {
    await checkRelay({
      configFile,
      keyFile,
      writeStatementLine: (line) => lines.push(line),
      fetch: api.fetch,
      gather: scriptedGathering({}, []),
    });
  } catch (err) {
    return err as Error;
  }
  throw new Error("expected the check to be refused");
}

test("a provider entry with a WebSocket relay and no role is refused before Cloudflare is asked", async () => {
  writeConfig({
    channel: "webrtc",
    server: { host: "peers.example.org" },
    turn: [CLOUDFLARE_ENTRY],
    websocket_relay: "wss://own-relay.example.org/relay",
  });
  const api = mintingApi();
  const lines: string[] = [];

  const failure = await refusalOf(api, lines);

  expect(failure).toBeInstanceOf(UsageError);
  expect(failure.message).toBe(RELAY_CHECK_ROLE_REQUIRED);
  expect(api.calls).toEqual([]);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(lines).toEqual([]);
});

test("a provider entry allowed_relays leaves out is refused by its host before Cloudflare is asked", async () => {
  writeConfig(
    webrtcConnection({
      turn: [CLOUDFLARE_ENTRY],
      allowed_relays: ["relay.example.org"],
    }),
  );
  const api = mintingApi();
  const lines: string[] = [];

  const failure = await refusalOf(api, lines);

  expect(failure.message).toBe(
    relayCheckAllLeftOutMessage(["turn.cloudflare.com"]),
  );
  expect(api.calls).toEqual([]);
  expect(lines).toEqual([]);
});

test("a token that holds a space is refused at load before Cloudflare is asked", async () => {
  writeConfig(
    webrtcConnection({
      turn: [{ ...CLOUDFLARE_ENTRY, api_token: "Pq7xZr Wk3mNb" }],
    }),
  );
  const api = mintingApi();
  const lines: string[] = [];

  const failure = await refusalOf(api, lines);

  expect(failure).toBeInstanceOf(UsageError);
  expect(failure.message).toContain("cannot contain");
  expect(failure.message).not.toContain("Pq7xZr");
  expect(failure.message).not.toContain("Wk3mNb");
  expect(api.calls).toEqual([]);
});

test("a provider entry after a static entry is not minted, and the check asks the static entry", async () => {
  writeConfig(
    webrtcConnection({
      turn: [
        {
          url: STATIC_TURN,
          username: "static-user",
          credential: "placeholder-not-a-secret",
        },
        CLOUDFLARE_ENTRY,
      ],
    }),
  );
  const api = mintingApi();
  const lines: string[] = [];

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: (line) => lines.push(line),
    fetch: api.fetch,
    gather: scriptedGathering({ [STATIC_TURN]: true }, []),
  });

  expect(api.calls).toEqual([]);
  expect(lines.some((line) => line.includes("Cloudflare"))).toBe(false);
  expect(checkFor(report, STATIC_TURN).status).toBe("ok");
});

test("an inline token warns, holding no part of it, and the check mints with it", async () => {
  writeConfig(webrtcConnection({ turn: [CLOUDFLARE_ENTRY] }));
  const api = mintingApi();
  const lines: string[] = [];
  const requests: RTCIceServer[] = [];
  const warn = vi.spyOn(getLogger("exchange"), "warn");
  try {
    await checkRelay({
      configFile,
      keyFile,
      writeStatementLine: (line) => lines.push(line),
      fetch: api.fetch,
      gather: scriptedGathering({ [MINTED_443]: true }, requests),
    });
    const warnings = warn.mock.calls.map((call) => call.join(" "));
    expect(warnings.some((text) => text.includes("api_token"))).toBe(true);
    for (const text of warnings)
      expect(text).not.toContain(CLOUDFLARE_ENTRY.api_token);
  } finally {
    warn.mockRestore();
  }
  expect(api.calls).toHaveLength(1);
  expect(lines[0]).toContain("Cloudflare");
  expect(requests[0]).toMatchObject({
    urls: MINTED_443,
    credential: "minted-credential",
  });
});

test("a later minted url is skipped with no action, and a later static url still says to list it first", async () => {
  const minted5349 = "turns:turn.cloudflare.com:5349?transport=tcp";
  writeConfig(
    webrtcConnection({
      turn: [
        CLOUDFLARE_ENTRY,
        {
          url: STATIC_TURN,
          username: "static-user",
          credential: "placeholder-not-a-secret",
        },
      ],
    }),
  );
  const api = mintingApi([MINTED_443, minted5349]);

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    fetch: api.fetch,
    gather: scriptedGathering({ [MINTED_443]: true }, []),
  });

  expect(verdictOf(report).checks).toEqual([
    { id: "turn_1", status: "ok", url: MINTED_443, transport: "tls" },
    {
      id: "turn_2",
      status: "skipped",
      meaning: laterMintedUrlNotContactedMeaning("cloudflare"),
      url: minted5349,
      transport: "tls",
    },
    {
      id: "turn_3",
      status: "skipped",
      meaning: LATER_URL_MEANING,
      action: NOT_CONTACTED_ACTION,
      url: STATIC_TURN,
      transport: "udp",
    },
  ]);
  expect(laterMintedUrlNotContactedMeaning("cloudflare")).toBe(
    "a run of this configuration does not contact this relay: a run " +
      "allocates on the first TURN url it lists alone, and it lists another " +
      "url from Cloudflare's answer first, so the check does not ask it.",
  );
  const lines = verdictLines(report);
  const minted = lines.indexOf(
    `SKIP: ${minted5349}, listed after the relay a run allocates on: not contacted.`,
  );
  expect(minted).toBeGreaterThan(0);
  expect(lines[minted + 1]).toMatch(/^MEANING: /);
  expect(
    lines.filter((line) => line.startsWith("ACTION:  If this relay should be")),
  ).toHaveLength(1);
  expect(lines.at(-1)).toBe("ALL CHECKS PASSED");
});

test("a minted url allowed_relays leaves out is refused after the mint, naming Cloudflare as contacted", async () => {
  writeConfig(
    webrtcConnection({
      turn: [CLOUDFLARE_ENTRY],
      allowed_relays: ["turn.cloudflare.com:5349"],
    }),
  );
  const api = mintingApi();
  const lines: string[] = [];

  const failure = await refusalOf(api, lines);

  expect(failure.message).toBe(
    relayCheckAllLeftOutMessage([MINTED_443], "cloudflare"),
  );
  expect(failure.message).toContain("Only Cloudflare was contacted");
  expect(api.calls).toHaveLength(1);
});
