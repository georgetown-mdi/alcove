import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import type {
  CheckProblem,
  CheckRemedy,
  CheckRemedyKind,
} from "@alcove/cli-contract";
import { isWebSocketRelayRefusal } from "@alcove/relay/relayCheck";
import { webSocketRelayRefusalWords } from "@alcove/relay/relayCheckWords";
import { WebSocketRelayCloseCode } from "@alcove/relay-protocol/websocketRelayCloseCodes";

import {
  configurationProblems,
  problemsReport,
} from "../../../src/commands/check";
import { checkRelay } from "../../../src/commands/relayCheck";
import {
  TURN_CREDENTIAL_REFUSED_CODES,
  TURN_SERVER_NOT_REACHED_CODE,
} from "../../../src/doctor/relay";
import type { RelayCandidateAnswer } from "../../../src/doctor/relay";
import { verdictOf } from "../../../src/doctor/verdict";
import type { WebSocketRelayAnswer } from "../../../src/doctor/websocketRelay";
import { saveKeyFile } from "../../../src/keyFile";
import type { UnreachableFailure } from "../../../src/outboundAccess";
import { snapshotDiagnosticSinkAndLevel } from "../../loggingTestSupport";
import {
  fakeRegistrar,
  jsonResponse,
  registrationAnswer,
} from "../relayRegistrarFake";

// Every relay answer `alcove relay check` gives a remedy for, at a relay of
// one's own and at the invitation's, built through the records the check
// builds: the `remedy` it reports as data is the step its `action` names in
// words, and `alcove check --relay` gives the same answer the same remedy, and
// names the same person to ask.

vi.mock("werift", () => ({
  RTCPeerConnection: class {
    constructor() {
      throw new Error("no werift peer connection may be built in this file");
    }
  },
}));

snapshotDiagnosticSinkAndLevel();

const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM";
const OWN_TURN = "turn:own-relay.example.org:3478?transport=tcp";
const INVITATION_TURN = "turns:relay.example.org:443?transport=tcp";
const OWN_WEBSOCKET = "wss://own-relay.example.org/relay";
const INVITATION_WEBSOCKET = "wss://relay.example.org/relay";
const REGISTRAR = "https://registrar.example.org";
const OWN_REGISTRAR = {
  url: "https://own-registrar.example.org",
  exchange_id: "exchange-1",
};
const STATIC_PAIR = {
  username: "static-user-Qm4",
  credential: "static-credential-Vb8",
};
const CLOUDFLARE_ENTRY = {
  provider: "cloudflare",
  key_id: "0123456789abcdef0123456789abcdef",
  api_token: "@./cloudflare-api-token.txt",
};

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

/**
 * The words an action must contain, any one of them, for each remedy kind:
 * `null` for a kind the relay check never gives.
 */
const KIND_WORDS: Readonly<
  Record<CheckRemedyKind, ((remedy: CheckRemedy) => Array<string>) | null>
> = {
  changeSetting: (remedy) => [
    remedy.kind === "changeSetting"
      ? remedy.setting.replace(/\[\d+\]$/, "")
      : "",
    "the url names",
    "username and credential configured",
  ],
  runCommand: (remedy) => {
    if (remedy.kind !== "runCommand") return [];
    const end = remedy.command.findIndex((word) =>
      word.startsWith("--config-file="),
    );
    return [remedy.command.slice(0, end).join(" ")];
  },
  askPartner: () => ["your partner"],
  openOutboundAccess: (remedy) =>
    remedy.kind === "openOutboundAccess"
      ? [
          `outbound access to ${remedy.host} on ` +
            `${remedy.protocol.toUpperCase()} port ${remedy.port}`,
        ]
      : [],
  fixClock: () => ["Correct this device's clock"],
  runAgainLater: () => ["Run this check again"],
  checkNetworkPath: () => ["network path"],
  askRelayOperator: () => ["the relay's operator"],
  trustCertificateAuthority: () => ["NODE_EXTRA_CA_CERTS"],
  mountFolder: null,
  grantAccess: null,
  signInToShare: null,
  updateAlcove: null,
  nameIdentity: null,
  newInvitation: null,
};

/** Whether `action` names the step `remedy` gives as data. */
function agrees(remedy: CheckRemedy, action: string): boolean {
  const words = KIND_WORDS[remedy.kind];
  if (words === null) return false;
  if (remedy.kind === "runAgainLater")
    return words(remedy).some((word) => action.startsWith(word));
  return words(remedy).some((word) => word !== "" && action.includes(word));
}

/** A configuration's relays, and what the registrar and a provider answer. */
interface Side {
  label: string;
  /** The partner runs the relay: the invitation names its url. */
  partners?: true;
  connection: Record<string, unknown>;
  fetchAnswers?: () => Response[];
}

interface WalkCase {
  label: string;
  side: Side;
  checkId: string;
  turn?: RelayCandidateAnswer;
  websocket?: WebSocketRelayAnswer;
  fetch?: () => typeof globalThis.fetch;
}

const enrolled = () => [registrationAnswer()];

const TURN_SIDES: ReadonlyArray<Side> = [
  {
    label: "own relay, the shared secret's credential",
    connection: { turn: [{ url: OWN_TURN }], relay_registrar: OWN_REGISTRAR },
  },
  {
    label: "own relay alcove relay enroll refuses",
    connection: { turn: [{ url: OWN_TURN }] },
  },
  {
    label: "own relay, its own username and credential",
    connection: { turn: [{ url: OWN_TURN, ...STATIC_PAIR }] },
  },
  {
    label: "own relay, a provider's credential",
    connection: { turn: [CLOUDFLARE_ENTRY] },
    fetchAnswers: () => [
      jsonResponse(201, {
        iceServers: [
          {
            urls: ["turns:turn.cloudflare.com:443?transport=tcp"],
            username: "minted-user",
            credential: "minted-credential",
          },
        ],
      }),
    ],
  },
  {
    label: "invitation's relay",
    partners: true,
    connection: { invitation_relay: { turn: [INVITATION_TURN] } },
  },
  {
    label: "invitation's relay, enrolled at its registrar",
    partners: true,
    connection: {
      invitation_relay: { turn: [INVITATION_TURN], registrar: REGISTRAR },
    },
    fetchAnswers: enrolled,
  },
  {
    label: "invitation's relay, its enrollment failed",
    partners: true,
    connection: {
      invitation_relay: { turn: [INVITATION_TURN], registrar: REGISTRAR },
    },
    fetchAnswers: () => [jsonResponse(409, { error: "no" })],
  },
  {
    label: "own relay at the invitation's url, enrolling at its registrar",
    partners: true,
    connection: {
      turn: [{ url: INVITATION_TURN }],
      invitation_relay: { turn: [INVITATION_TURN], registrar: REGISTRAR },
    },
    fetchAnswers: enrolled,
  },
  {
    label: "own relay at the invitation's url, no registrar named",
    partners: true,
    connection: {
      turn: [{ url: INVITATION_TURN }],
      invitation_relay: { turn: [INVITATION_TURN] },
    },
  },
  {
    label: "own relay at the invitation's url, its own username and credential",
    partners: true,
    connection: {
      turn: [{ url: INVITATION_TURN, ...STATIC_PAIR }],
      invitation_relay: { turn: [INVITATION_TURN] },
    },
  },
];

const TURN_ANSWERS: ReadonlyArray<[string, RelayCandidateAnswer]> = [
  [
    "not reached",
    { gathered: false, errorCodes: [TURN_SERVER_NOT_REACHED_CODE] },
  ],
  ...TURN_CREDENTIAL_REFUSED_CODES.map(
    (code): [string, RelayCandidateAnswer] => [
      `credential refused (${code})`,
      { gathered: false, errorCodes: [code] },
    ],
  ),
  ["cause not reported", { gathered: false, errorCodes: [] }],
];

const WEBSOCKET_SIDES: ReadonlyArray<Side> = [
  {
    label: "own relay",
    connection: {
      turn: [{ url: OWN_TURN }],
      relay_registrar: OWN_REGISTRAR,
      websocket_relay: OWN_WEBSOCKET,
    },
  },
  {
    label: "own relay alcove relay enroll refuses",
    connection: { websocket_relay: OWN_WEBSOCKET },
  },
  {
    label: "invitation's relay",
    partners: true,
    connection: { invitation_relay: { websocket: INVITATION_WEBSOCKET } },
  },
  {
    label: "invitation's relay, enrolled at its registrar",
    partners: true,
    connection: {
      invitation_relay: {
        websocket: INVITATION_WEBSOCKET,
        registrar: REGISTRAR,
      },
    },
    fetchAnswers: enrolled,
  },
  {
    label: "own relay at the invitation's url, enrolling at its registrar",
    partners: true,
    connection: {
      websocket_relay: INVITATION_WEBSOCKET,
      invitation_relay: {
        websocket: INVITATION_WEBSOCKET,
        registrar: REGISTRAR,
      },
    },
    fetchAnswers: enrolled,
  },
  {
    label: "own relay at the invitation's url, under its exchange id",
    partners: true,
    connection: {
      websocket_relay: INVITATION_WEBSOCKET,
      invitation_relay: {
        websocket: INVITATION_WEBSOCKET,
        websocket_exchange_id: "named-exchange",
      },
    },
  },
  {
    label: "own relay at the invitation's url, no registrar or exchange id",
    partners: true,
    connection: {
      websocket_relay: INVITATION_WEBSOCKET,
      invitation_relay: { websocket: INVITATION_WEBSOCKET },
    },
  },
];

const WORDS_CONTEXT = {
  partnerRunsRelay: false,
  enrollsAtInvitationRegistrar: false,
  enrollmentFailed: false,
};

/** Whether the refusal words give `code` the words of no case of its own. */
function wordedByDefault(code: number): boolean {
  const fallback = webSocketRelayRefusalWords(0, WORDS_CONTEXT);
  return (
    webSocketRelayRefusalWords(code, WORDS_CONTEXT).action === fallback.action
  );
}

// The close codes the refusal words have a case for, found by asking them,
// and the codes the check reports as not admitted, found likewise.
const CODE_RANGE = Array.from({ length: 4000 }, (_, i) => 1000 + i);
const WORDED_CODES = CODE_RANGE.filter((code) => !wordedByDefault(code));
const CLOSE_CODES = CODE_RANGE.filter(isWebSocketRelayRefusal);

const FAILURES: ReadonlyArray<UnreachableFailure> = [
  "no-connection",
  "name-not-resolved",
  "no-answer",
];

const WEBSOCKET_ANSWERS: ReadonlyArray<[string, WebSocketRelayAnswer]> = [
  ...FAILURES.map((failure): [string, WebSocketRelayAnswer] => [
    `not reached (${failure})`,
    { outcome: "not_reached", failure, certificateNotChecked: false },
  ]),
  ...CLOSE_CODES.map((closeCode): [string, WebSocketRelayAnswer] => [
    `close code ${closeCode}`,
    { outcome: "not_admitted", closeCode },
  ]),
  [
    "close code 4005 after a proof made on the relay's clock",
    {
      outcome: "not_admitted",
      closeCode: WebSocketRelayCloseCode.proofExpired,
      proofRemadeOnRelayClock: true,
    },
  ],
  ["certificate not verified", { outcome: "certificate_not_verified" }],
  ["unexpected message", { outcome: "unexpected_message" }],
];

/** A fetch that makes no connection to the registrar, failing with `code`. */
function refusing(code: string): typeof globalThis.fetch {
  return (() =>
    Promise.reject(
      new TypeError("fetch failed", {
        cause: Object.assign(new Error(`connect ${code}`), { code }),
      }),
    )) as typeof globalThis.fetch;
}

const REGISTRAR_SIDE: Side = {
  label: "invitation's registrar",
  partners: true,
  connection: {
    invitation_relay: { turn: [INVITATION_TURN], registrar: REGISTRAR },
  },
};

const CASES: ReadonlyArray<WalkCase> = [
  ...TURN_SIDES.flatMap((side) =>
    TURN_ANSWERS.map(([answer, turn]): WalkCase => ({
      label: `TURN ${answer}: ${side.label}`,
      side,
      checkId: "turn_1",
      turn,
    })),
  ),
  ...WEBSOCKET_SIDES.flatMap((side) =>
    WEBSOCKET_ANSWERS.map(([answer, websocket]): WalkCase => ({
      label: `WebSocket ${answer}: ${side.label}`,
      side,
      checkId: "websocket_1",
      websocket,
    })),
  ),
  ...(
    [
      [
        "refused",
        () => fakeRegistrar([jsonResponse(409, { error: "no" })]).fetch,
      ],
      ["no connection", () => refusing("ECONNREFUSED")],
      ["name not resolved", () => refusing("ENOTFOUND")],
    ] as const
  ).map(([answer, fetch]): WalkCase => ({
    label: `enrollment ${answer}: ${REGISTRAR_SIDE.label}`,
    side: REGISTRAR_SIDE,
    checkId: "enrollment",
    turn: { gathered: true, errorCodes: [] },
    fetch,
  })),
];

let dir: string;
let configFile: string;
let keyFile: string;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-relay-remedy-words-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  saveKeyFile(keyFile, { sharedSecret: SECRET });
  fs.writeFileSync(
    path.join(dir, "cloudflare-api-token.txt"),
    "placeholder-turn-api-token-4444",
  );
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The configuration setting `walkCase`'s relay or registrar is named at. */
function settingOf({ side, checkId }: WalkCase): string {
  if (checkId === "enrollment") return "connection.invitation_relay.registrar";
  if (checkId === "turn_1")
    return "turn" in side.connection
      ? "connection.turn[0]"
      : "connection.invitation_relay.turn[0]";
  return "websocket_relay" in side.connection
    ? "connection.websocket_relay"
    : "connection.invitation_relay.websocket";
}

/**
 * What each command says of `walkCase`: the `--json` check of `alcove relay
 * check`, and the problem and "To fix" line of `alcove check --relay`.
 */
async function askBoth(walkCase: WalkCase) {
  const { side, turn, websocket } = walkCase;
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: {
        channel: "webrtc",
        server: { host: "peers.example.org" },
        role: "inviter",
        ...side.connection,
      },
      linkage_terms: linkageTerms,
    }),
  );
  const asking = () => ({
    writeStatementLine: () => undefined,
    fetch:
      walkCase.fetch?.() ?? fakeRegistrar(side.fetchAnswers?.() ?? []).fetch,
    gather: () => Promise.resolve(turn ?? { gathered: true, errorCodes: [] }),
    askWebSocket: () => {
      if (websocket === undefined)
        return Promise.reject(new Error("no WebSocket relay may be asked"));
      return Promise.resolve(websocket);
    },
    now: new Date("2026-01-01T00:00:00Z"),
  });
  const report = await checkRelay({ configFile, keyFile, ...asking() });
  const check = verdictOf(report).checks.find(
    (entry) => entry.id === walkCase.checkId,
  );
  if (check === undefined) throw new Error(`no ${walkCase.checkId} check`);
  const { problems } = await configurationProblems(configFile, {
    keyFile,
    relay: asking(),
  });
  const setting = settingOf(walkCase);
  const problem = problems.find((entry) => entry.setting === setting);
  if (problem === undefined) throw new Error(`no problem at ${setting}`);
  return { check, problem, toFix: toFixLine(problem) };
}

/** The line of `alcove check`'s report saying what to do about `problem`. */
function toFixLine(problem: CheckProblem): string {
  const line = problemsReport(configFile, [problem])
    .split("\n")
    .find((entry) => entry.trimStart().startsWith("To fix, "));
  if (line === undefined) throw new Error("the report has no To fix line");
  return line;
}

/** Whom `text` says to ask about the relay. */
function peopleAsked(text: string): { partner: boolean; operator: boolean } {
  return {
    partner: /\bask your partner\b/i.test(text),
    operator: /\bask the relay's operator\b/i.test(text),
  };
}

const built = new Map<WalkCase, Awaited<ReturnType<typeof askBoth>>>();

/** Both commands' answers, built once for each walk over the cases. */
async function answersOf(walkCase: WalkCase) {
  const answers = built.get(walkCase) ?? (await askBoth(walkCase));
  built.set(walkCase, answers);
  return answers;
}

describe("every relay answer's remedy is the step its action names", () => {
  test("the walk reaches every close code the refusal words have a case for, and one they do not", () => {
    expect(WORDED_CODES).toContain(WebSocketRelayCloseCode.proofExpired);
    for (const code of WORDED_CODES)
      expect(CLOSE_CODES, String(code)).toContain(code);
    expect(CLOSE_CODES.filter(wordedByDefault)).not.toEqual([]);
  });

  test.each(CASES.map((walkCase) => [walkCase.label, walkCase] as const))(
    "%s",
    async (label, walkCase) => {
      const { check } = await answersOf(walkCase);
      expect(check.status).not.toBe("ok");
      const { remedy, action } = check;
      if (remedy === undefined || action === undefined)
        throw new Error(`${label}: no remedy or no action`);
      if (walkCase.side.partners === true)
        expect(
          action,
          `${label}: the partner runs this relay, so its operator is not asked directly`,
        ).not.toMatch(/\bask the relay's operator/i);
      expect(
        agrees(remedy, action),
        `${label}: remedy ${JSON.stringify(remedy)} for action: ${action}`,
      ).toBe(true);
    },
  );

  test.each(CASES.map((walkCase) => [walkCase.label, walkCase] as const))(
    "both commands name the same person to ask: %s",
    async (_label, walkCase) => {
      const { check, problem, toFix } = await answersOf(walkCase);
      const partners = walkCase.side.partners === true;
      expect(check.partner_runs_relay).toBe(partners);
      expect(problem.cause).toMatchObject({ partnerRunsRelay: partners });
      expect(problem.remedy).toEqual(check.remedy);
      const asked = peopleAsked(check.action ?? "");
      expect(peopleAsked(toFix), `${toFix}\n${check.action}`).toEqual(asked);
      expect(partners ? asked.operator : asked.partner).toBe(false);
    },
  );

  test("the walk gives every remedy kind the relay check can give", async () => {
    const given = (Object.keys(KIND_WORDS) as CheckRemedyKind[]).filter(
      (kind) => KIND_WORDS[kind] !== null,
    );
    const seen = new Set<CheckRemedyKind>();
    for (const walkCase of CASES) {
      const { remedy } = (await answersOf(walkCase)).check;
      if (remedy !== undefined) seen.add(remedy.kind);
    }
    expect([...seen].sort()).toEqual(given.sort());
  });
});
