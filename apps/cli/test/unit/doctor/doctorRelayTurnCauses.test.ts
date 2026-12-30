import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";

import { relayCheckHeadline } from "@alcove/relay/relayCheck";
import type { RelayCheckFields } from "@alcove/relay/relayCheck";
import type { RTCIceServer } from "werift";

import {
  checkRelay,
  handler as relayHandler,
} from "../../../src/commands/relayCheck";
import { TURN_SERVER_NOT_REACHED_CODE } from "../../../src/doctor/relay";
import type { RelayCandidateGathering } from "../../../src/doctor/relay";
import { verdictLines, verdictOf } from "../../../src/doctor/verdict";
import type { DoctorCheckRecord } from "../../../src/doctor/verdict";
import { saveKeyFile } from "../../../src/keyFile";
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

// `alcove relay check` reporting what the first TURN url's gathering
// reported: the error code of werift's `icecandidateerror` picks the outcome,
// and the event's text, which the relay writes, reaches no output.

// A werift peer connection that gathers nothing and raises one
// `icecandidateerror` per code in `fakePeer.codes`, its text holding the
// username and credential it was given, as a relay's reason can.
const fakePeer = vi.hoisted(() => ({
  codes: [] as Array<number>,
  given: [] as Array<{ username?: string; credential?: string }>,
}));
vi.mock("werift", () => ({
  RTCPeerConnection: class {
    iceGatheringState = "new";
    onicecandidateerror:
      | ((event: { errorCode: number; errorText: string; url: string }) => void)
      | null = null;
    onicegatheringstatechange: (() => void) | null = null;
    private readonly server: {
      urls: string;
      username?: string;
      credential?: string;
    };

    constructor(configuration: {
      iceServers: Array<{
        urls: string;
        username?: string;
        credential?: string;
      }>;
    }) {
      const [server] = configuration.iceServers;
      if (server === undefined) throw new Error("no ICE server given");
      this.server = server;
      fakePeer.given.push({
        username: server.username,
        credential: server.credential,
      });
    }

    createDataChannel(): object {
      return {};
    }

    createOffer(): Promise<object> {
      return Promise.resolve({ type: "offer", sdp: "" });
    }

    setLocalDescription(): Promise<void> {
      const { urls, username, credential } = this.server;
      for (const errorCode of fakePeer.codes)
        this.onicecandidateerror?.({
          errorCode,
          errorText: `Unauthorized: user ${username} key ${credential}`,
          url: urls,
        });
      this.iceGatheringState = "complete";
      this.onicegatheringstatechange?.();
      return Promise.resolve();
    }

    getStats(): Promise<Map<string, object>> {
      return Promise.resolve(new Map());
    }

    close(): Promise<void> {
      return Promise.resolve();
    }
  },
}));

snapshotDiagnosticSinkAndLevel();

const UNAUTHORIZED_CODE = 401;
const WRONG_CREDENTIALS_CODE = 441;

const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM";
const OWN_TURN = "turn:own-relay.example.org:3478?transport=tcp";
const OWN_TURNS = "turns:own-relay.example.org:443?transport=tcp";
const INVITATION_TURN = "turns:relay.example.org:443?transport=tcp";
const OWN_WEBSOCKET = "wss://own-relay.example.org/relay";
const REGISTRAR = "https://registrar.example.org";
const LAPSES_AT = "2026-01-01T01:10:00Z";
const STATIC_PAIR = {
  username: "static-user-Qm4",
  credential: "static-credential-Vb8",
};

const CLOUDFLARE_ENTRY = {
  provider: "cloudflare",
  key_id: "0123456789abcdef0123456789abcdef",
  api_token: "placeholder-turn-api-token-4444",
};
const MINTED_443 = "turns:turn.cloudflare.com:443?transport=tcp";
const minted = () =>
  jsonResponse(201, {
    iceServers: [
      {
        urls: [MINTED_443],
        username: "minted-user",
        credential: "minted-credential",
      },
    ],
  });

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

let dir: string;
let configFile: string;
let keyFile: string;
let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-doctor-turn-causes-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  saveKeyFile(keyFile, { sharedSecret: SECRET });
  fakePeer.codes = [];
  fakePeer.given = [];
  fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("no request may be sent in this file"));
});

afterEach(() => {
  fetchSpy.mockRestore();
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeConnection(extra: Record<string, unknown>): void {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: {
        channel: "webrtc",
        server: { host: "peers.example.org" },
        role: "inviter",
        ...extra,
      },
      linkage_terms: linkageTerms,
    }),
  );
}

/** A gathering that gathers nothing and reports `errorCodes`. */
function failing(errorCodes: ReadonlyArray<number>): RelayCandidateGathering {
  return (_server: RTCIceServer) =>
    Promise.resolve({ gathered: false, errorCodes });
}

async function turnCheck(
  errorCodes: ReadonlyArray<number>,
  registrarAnswers: Response[] = [],
) {
  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    fetch: fakeRegistrar(registrarAnswers).fetch,
    gather: failing(errorCodes),
    askWebSocket: () => Promise.resolve({ outcome: "admitted" }),
    now: new Date("2026-01-01T00:00:00Z"),
  });
  const check = report.checks.find((entry) => entry.id === "turn_1");
  if (check === undefined) throw new Error("no turn_1 check");
  return check;
}

/** The ACTION lines a check prints, as far as the blank line before the verdict. */
function actionLines(record: DoctorCheckRecord): string[] {
  const lines = verdictLines({ mode: "relay", checks: [record] });
  return lines.slice(
    lines.findIndex((line) => line.startsWith("ACTION:")),
    lines.indexOf(""),
  );
}

const REFUSED_DERIVED =
  "the relay answered and refused the credential derived from the " +
  "exchange's shared secret, the one a run presents there.";

/** What to do about one's own relay at `port` over TCP, not reached. */
function ownNotReachedAction(port: number): string {
  return (
    "Give this host outbound access to own-relay.example.org on TCP port " +
    `${port}: have that port opened in this network's firewall or proxy, or ` +
    "run from a network that allows it. If this host already has that " +
    "access, check that the url names the relay's address and port, then " +
    "run this check again."
  );
}

/** The registrar `alcove relay enroll` enrolls at, where it enrolls. */
const OWN_REGISTRAR = {
  url: "https://own-registrar.example.org",
  exchange_id: "exchange-1",
};

const NOT_REACHED_ACTION = ownNotReachedAction(3478);

const CAUSE_NOT_REPORTED =
  "this relay gave no relay address, and the reason is not reported, so " +
  "the check cannot tell why.";

const OWN_RELAY_ENROLL =
  "A relay that takes enrolled keys refuses the credential derived from " +
  "the exchange's shared secret until the exchange's relay key is enrolled " +
  "there with alcove relay enroll.";

describe("a refused credential, error code 401", () => {
  test("names the static username and credential of the entry", async () => {
    writeConnection({ turn: [{ url: OWN_TURN, ...STATIC_PAIR }] });

    const check = await turnCheck([UNAUTHORIZED_CODE]);

    expect(check).toMatchObject({
      status: "fail",
      url: OWN_TURN,
      meaning:
        "the relay answered and refused the username and credential the " +
        "check presented, the ones a run presents there.",
      action:
        "Check the username and credential configured for this relay, " +
        "then run this check again.",
      remedy: { kind: "changeSetting", setting: "connection.turn[0]" },
    });
    expect(check.summary).toContain("no relay candidate gathered");
  });

  test("states the refusal, not the bound, in the summary and the --json outcome", async () => {
    writeConnection({ turn: [{ url: OWN_TURN, ...STATIC_PAIR }] });

    const record = await turnCheck([UNAUTHORIZED_CODE]);

    expect(record.summary).toBe(
      `${OWN_TURN} over TCP, the relay a run allocates on: the relay ` +
        "refused the credential; no relay candidate gathered.",
    );
    expect(record.summary).not.toContain("within");
    const [json] = verdictOf({ mode: "relay", checks: [record] }).checks;
    expect(json).toMatchObject({ id: "turn_1", outcome: "not_admitted" });
    expect(relayCheckHeadline(json as RelayCheckFields)).toBe(record.summary);
  });

  test("at a relay of one's own, enroll the relay key there", async () => {
    writeConnection({
      turn: [{ url: OWN_TURN }],
      relay_registrar: OWN_REGISTRAR,
    });

    await expect(turnCheck([UNAUTHORIZED_CODE])).resolves.toMatchObject({
      status: "fail",
      meaning: `${REFUSED_DERIVED} ${OWN_RELAY_ENROLL}`,
      action:
        "Enroll this exchange's relay key at the relay's registrar with " +
        "alcove relay enroll, then run this check again.",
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
    });
  });

  test("at a relay of one's own with no relay_registrar, which alcove relay enroll refuses, names that setting in the action and the --json remedy", async () => {
    writeConnection({ turn: [{ url: OWN_TURN }] });

    await expect(turnCheck([UNAUTHORIZED_CODE])).resolves.toMatchObject({
      status: "fail",
      meaning: `${REFUSED_DERIVED} ${OWN_RELAY_ENROLL}`,
      action:
        "Add connection.relay_registrar to the configuration, then enroll " +
        "this exchange's relay key at the relay's registrar with alcove " +
        "relay enroll and run this check again.",
      remedy: {
        kind: "changeSetting",
        setting: "connection.relay_registrar",
      },
    });
  });

  test("at the invitation's relay with no registrar, the partner enrolls", async () => {
    writeConnection({ invitation_relay: { turn: [INVITATION_TURN] } });

    await expect(turnCheck([UNAUTHORIZED_CODE])).resolves.toMatchObject({
      status: "fail",
      meaning:
        `${REFUSED_DERIVED} This relay refuses the credential derived from ` +
        "the exchange's shared secret until the exchange's relay key is " +
        "enrolled there.",
      action:
        "Ask your partner to enroll this exchange's relay key at their " +
        "relay's registrar with their relay-owner token, which this side " +
        "does not hold: they run 'alcove relay enroll', or 'alcove " +
        "enroll-relay' on Alcove 0.9.0-beta.1. Then run this check again.",
      remedy: {
        kind: "askPartner",
        setting: "connection.invitation_relay.turn[0]",
      },
    });
  });

  test("the human rendering lists the partner's commands on lines of their own", async () => {
    writeConnection({ invitation_relay: { turn: [INVITATION_TURN] } });

    const record = await turnCheck([UNAUTHORIZED_CODE]);

    expect(actionLines(record)).toEqual([
      "ACTION:  Ask your partner to enroll this exchange's relay key at their",
      "         relay's registrar with their relay-owner token, which this side",
      "         does not hold. They run the command for their version of Alcove:",
      "             alcove relay enroll",
      "             alcove enroll-relay   (Alcove 0.9.0-beta.1)",
      "         Then run this check again.",
    ]);
    const [json] = verdictOf({ mode: "relay", checks: [record] }).checks;
    expect(json?.action).toBe(
      "Ask your partner to enroll this exchange's relay key at their " +
        "relay's registrar with their relay-owner token, which this side " +
        "does not hold: they run 'alcove relay enroll', or 'alcove " +
        "enroll-relay' on Alcove 0.9.0-beta.1. Then run this check again.",
    );
    expect(json).not.toHaveProperty("partnerStep");
  });

  test("the line about the WebSocket relay follows the partner's commands", async () => {
    writeConnection({
      invitation_relay: { turn: [INVITATION_TURN] },
      websocket_relay: "wss://own-relay.example.org/relay",
    });

    const record = await turnCheck([UNAUTHORIZED_CODE]);

    expect(actionLines(record).slice(-4)).toEqual([
      "             alcove relay enroll",
      "             alcove enroll-relay   (Alcove 0.9.0-beta.1)",
      "         Then run this check again. Each WebSocket relay line below shows",
      "         whether the exchange can still go that way.",
    ]);
  });

  test("after a failed enrollment, names it as the likely cause", async () => {
    writeConnection({
      invitation_relay: { turn: [INVITATION_TURN], registrar: REGISTRAR },
    });

    await expect(
      turnCheck([UNAUTHORIZED_CODE], [jsonResponse(409, { error: "no" })]),
    ).resolves.toMatchObject({
      status: "fail",
      meaning:
        `${REFUSED_DERIVED} The likely cause is the failed enrollment ` +
        "above: this relay refuses the credential derived from the " +
        "exchange's shared secret until the exchange's relay key is " +
        "enrolled at its registrar.",
      action:
        "Run this check again. If the relay still refuses the credential, " +
        "ask your partner whether the relay registrar their invitation " +
        "names is up, since either of you enrolling the exchange there " +
        "lets the relay accept it.",
    });
  });

  test("after an enrollment that succeeded, places the cause at the relay", async () => {
    writeConnection({
      invitation_relay: { turn: [INVITATION_TURN], registrar: REGISTRAR },
    });

    await expect(
      turnCheck([UNAUTHORIZED_CODE], [registrationAnswer(null, LAPSES_AT)]),
    ).resolves.toMatchObject({
      status: "fail",
      meaning:
        `${REFUSED_DERIVED} The enrollment above succeeded, so the cause ` +
        "is at the relay.",
      action:
        "Run this check again. If the relay still refuses the credential, " +
        "ask your partner whether the relay their invitation names is " +
        "working.",
    });
  });

  test("at an entry of one's own naming the invitation's url where a run enrolls, the partner is asked, in the action and the --json remedy", async () => {
    writeConnection({
      turn: [{ url: INVITATION_TURN }],
      invitation_relay: { turn: [INVITATION_TURN], registrar: REGISTRAR },
    });

    const record = await turnCheck(
      [UNAUTHORIZED_CODE],
      [jsonResponse(409, { error: "no" })],
    );

    expect(record.action).toMatch(/^Run this check again\. .*your partner/);
    expect(verdictOf({ mode: "relay", checks: [record] }).checks[0]).toEqual(
      expect.objectContaining({
        remedy: { kind: "askPartner", setting: "connection.turn[0]" },
      }),
    );
  });

  test("outranks a 701 the same gathering reported", async () => {
    writeConnection({ turn: [{ url: OWN_TURN }] });

    await expect(
      turnCheck([TURN_SERVER_NOT_REACHED_CODE, UNAUTHORIZED_CODE]),
    ).resolves.toMatchObject({
      meaning: `${REFUSED_DERIVED} ${OWN_RELAY_ENROLL}`,
    });
  });
});

describe("a refused credential, error code 441", () => {
  test("names the static username and credential of the entry as a 401 does", async () => {
    writeConnection({ turn: [{ url: OWN_TURN, ...STATIC_PAIR }] });

    const check = await turnCheck([WRONG_CREDENTIALS_CODE]);

    expect(check).toMatchObject({
      status: "fail",
      url: OWN_TURN,
      meaning:
        "the relay answered and refused the username and credential the " +
        "check presented, the ones a run presents there.",
      action:
        "Check the username and credential configured for this relay, " +
        "then run this check again.",
    });
  });

  test("at a relay of one's own, gives the words a 401 gets", async () => {
    writeConnection({
      turn: [{ url: OWN_TURN }],
      relay_registrar: OWN_REGISTRAR,
    });

    await expect(turnCheck([WRONG_CREDENTIALS_CODE])).resolves.toMatchObject({
      status: "fail",
      meaning: `${REFUSED_DERIVED} ${OWN_RELAY_ENROLL}`,
      action:
        "Enroll this exchange's relay key at the relay's registrar with " +
        "alcove relay enroll, then run this check again.",
    });
  });

  test("outranks a 701 the same gathering reported", async () => {
    writeConnection({ turn: [{ url: OWN_TURN }] });

    await expect(
      turnCheck([TURN_SERVER_NOT_REACHED_CODE, WRONG_CREDENTIALS_CODE]),
    ).resolves.toMatchObject({
      meaning: `${REFUSED_DERIVED} ${OWN_RELAY_ENROLL}`,
    });
  });

  test("names the provider that minted the credential", async () => {
    writeConnection({ turn: [CLOUDFLARE_ENTRY] });

    await expect(
      turnCheck([WRONG_CREDENTIALS_CODE], [minted()]),
    ).resolves.toMatchObject({
      status: "fail",
      url: MINTED_443,
      meaning:
        "the relay answered and refused the username and credential " +
        "Cloudflare minted for this check, as it mints them for a run.",
    });
  });
});

describe("a relay not reached, error code 701", () => {
  test("over UDP or TCP, names the network", async () => {
    writeConnection({ turn: [{ url: OWN_TURN }] });

    await expect(
      turnCheck([TURN_SERVER_NOT_REACHED_CODE]),
    ).resolves.toMatchObject({
      status: "fail",
      transport: "tcp",
      meaning:
        "nothing on this host reached this relay: the network blocked it, " +
        "or nothing answered at that address and port.",
      action: NOT_REACHED_ACTION,
    });
  });

  test("at one's own relay, the --json remedy is the outbound access the action names, not a setting", async () => {
    writeConnection({ turn: [{ url: OWN_TURN }] });

    const record = await turnCheck([TURN_SERVER_NOT_REACHED_CODE]);

    expect(verdictOf({ mode: "relay", checks: [record] }).checks[0]).toEqual(
      expect.objectContaining({
        outcome: "not_reached",
        remedy: {
          kind: "openOutboundAccess",
          host: "own-relay.example.org",
          port: 3478,
          protocol: "tcp",
        },
      }),
    );
  });

  test("over TLS, names the certificate as well, whatever the credential", async () => {
    writeConnection({ turn: [{ url: OWN_TURNS, ...STATIC_PAIR }] });

    await expect(
      turnCheck([TURN_SERVER_NOT_REACHED_CODE]),
    ).resolves.toMatchObject({
      status: "fail",
      transport: "tls",
      meaning:
        "nothing on this host reached this relay, or the relay presented a " +
        "TLS certificate that does not verify on this host; the two are " +
        "reported alike, so the check cannot tell which.",
      action:
        `${ownNotReachedAction(443)} If this network intercepts TLS, ` +
        "set the NODE_EXTRA_CA_CERTS environment variable to the path of " +
        "its certificate authority's file (in a container, mount the file " +
        "read-only and use its path there).",
      remedy: {
        kind: "openOutboundAccess",
        host: "own-relay.example.org",
        port: 443,
        protocol: "tcp",
      },
    });
  });

  test("adds the WebSocket relay line below where a run dials one", async () => {
    writeConnection({
      turn: [{ url: OWN_TURN }],
      websocket_relay: OWN_WEBSOCKET,
    });

    await expect(
      turnCheck([TURN_SERVER_NOT_REACHED_CODE]),
    ).resolves.toMatchObject({
      action:
        `${NOT_REACHED_ACTION} Each WebSocket relay line below shows ` +
        "whether the exchange can still go that way.",
    });
  });

  test("states the refusal as what happened, not the bound, in the summary and the --json outcome", async () => {
    writeConnection({ turn: [{ url: OWN_TURN }] });

    const record = await turnCheck([TURN_SERVER_NOT_REACHED_CODE]);

    expect(record.summary).toBe(
      `${OWN_TURN} over TCP, the relay a run allocates on: not reached ` +
        "(error 701); no relay candidate gathered.",
    );
    expect(record.summary).not.toContain("within");
    const [json] = verdictOf({ mode: "relay", checks: [record] }).checks;
    expect(json).toMatchObject({ id: "turn_1", outcome: "not_reached" });
  });

  test("states the bound, and no outcome, for no error code", async () => {
    writeConnection({ turn: [{ url: OWN_TURN }] });

    const record = await turnCheck([]);

    expect(record.summary).toMatch(/within 30 s\.$/);
    expect(
      verdictOf({ mode: "relay", checks: [record] }).checks[0],
    ).not.toHaveProperty("outcome");
  });

  test("at the invitation's relay, names the host and port to open outbound access to", async () => {
    writeConnection({ invitation_relay: { turn: [INVITATION_TURN] } });

    await expect(
      turnCheck([TURN_SERVER_NOT_REACHED_CODE]),
    ).resolves.toMatchObject({
      status: "fail",
      transport: "tls",
      action:
        "Give this host outbound access to relay.example.org on TCP port " +
        "443: have that port opened in this network's firewall or proxy, or " +
        "run from a network that allows it. If this host already has that " +
        "access, ask your partner whether the relay is up, then run this " +
        "check again. If this network intercepts TLS, set the NODE_EXTRA_CA_CERTS " +
        "environment variable to the path of its certificate authority's " +
        "file (in a container, mount the file read-only and use its path " +
        "there).",
    });
  });

  test("at the invitation's relay over UDP, names its UDP port", async () => {
    writeConnection({
      invitation_relay: { turn: ["turn:relay.example.org"] },
    });

    await expect(
      turnCheck([TURN_SERVER_NOT_REACHED_CODE]),
    ).resolves.toMatchObject({
      action:
        "Give this host outbound access to relay.example.org on UDP port " +
        "3478: have that port opened in this network's firewall or proxy, " +
        "or run from a network that allows it. If this host already has " +
        "that access, ask your partner whether the relay is up, then run " +
        "this check again.",
    });
  });
});

test.each([
  ["no error code", []],
  ["another error code", [400]],
  ["438 and 500", [438, 500]],
])(
  "a gathering that reported %s keeps the outcome whose reason is not reported",
  async (_label, errorCodes) => {
    writeConnection({ turn: [{ url: OWN_TURN }] });

    await expect(turnCheck(errorCodes)).resolves.toMatchObject({
      status: "fail",
      meaning: `${CAUSE_NOT_REPORTED} ${OWN_RELAY_ENROLL}`,
      action:
        "Ask the relay's operator to fix the relay, or arrange a direct path; " +
        "waiting longer changes nothing.",
    });
  },
);

describe("an enrollment a run makes for the invitation's WebSocket relay alone", () => {
  const OWN_RELAY_ENROLL_ACTION =
    "Enroll this exchange's relay key at the relay's registrar with alcove " +
    "relay enroll, then run this check again.";
  const WEBSOCKET_LINE_BELOW =
    "Each WebSocket relay line below shows whether the exchange can still " +
    "go that way.";

  beforeEach(() => {
    writeConnection({
      turn: [{ url: OWN_TURN }],
      relay_registrar: OWN_REGISTRAR,
      invitation_relay: {
        websocket: "wss://relay.example.org/relay",
        registrar: REGISTRAR,
      },
    });
  });

  const enrollments: Array<[string, () => Response]> = [
    ["enrolled", () => registrationAnswer(null, LAPSES_AT)],
    ["failed", () => jsonResponse(409, { error: "no" })],
  ];

  test.each(enrollments)(
    "a 401 at one's own TURN relay, the enrollment %s, gives the own relay's words",
    async (_label, answer) => {
      await expect(
        turnCheck([UNAUTHORIZED_CODE], [answer()]),
      ).resolves.toMatchObject({
        status: "fail",
        url: OWN_TURN,
        meaning: `${REFUSED_DERIVED} ${OWN_RELAY_ENROLL}`,
        action: `${OWN_RELAY_ENROLL_ACTION} ${WEBSOCKET_LINE_BELOW}`,
      });
    },
  );

  test.each(enrollments)(
    "a 701 at one's own TURN relay, the enrollment %s, gives the own relay's words",
    async (_label, answer) => {
      await expect(
        turnCheck([TURN_SERVER_NOT_REACHED_CODE], [answer()]),
      ).resolves.toMatchObject({
        status: "fail",
        url: OWN_TURN,
        meaning:
          "nothing on this host reached this relay: the network blocked it, " +
          "or nothing answered at that address and port.",
        action: `${NOT_REACHED_ACTION} ${WEBSOCKET_LINE_BELOW}`,
      });
    },
  );

  test.each(enrollments)(
    "no error code at one's own TURN relay, the enrollment %s, gives the own relay's words",
    async (_label, answer) => {
      await expect(turnCheck([], [answer()])).resolves.toMatchObject({
        status: "fail",
        url: OWN_TURN,
        meaning: `${CAUSE_NOT_REPORTED} ${OWN_RELAY_ENROLL}`,
      });
    },
  );
});

describe("a credential a provider minted, error code 401", () => {
  test("names the provider that minted it and the entry naming it", async () => {
    writeConnection({ turn: [CLOUDFLARE_ENTRY] });

    await expect(
      turnCheck([UNAUTHORIZED_CODE], [minted()]),
    ).resolves.toMatchObject({
      status: "fail",
      url: MINTED_443,
      meaning:
        "the relay answered and refused the username and credential " +
        "Cloudflare minted for this check, as it mints them for a run.",
      action:
        "Check the connection.turn entry with provider: cloudflare, and the " +
        "TURN key its key_id names in your Cloudflare account, then run " +
        "this check again.",
    });
  });

  test("a configured pair the run allocates on after a minted url allowed_relays leaves out keeps the configured pair's words", async () => {
    writeConnection({
      turn: [CLOUDFLARE_ENTRY, { url: OWN_TURN, ...STATIC_PAIR }],
      allowed_relays: ["turn.cloudflare.com:5349", "own-relay.example.org"],
    });

    await expect(
      turnCheck([UNAUTHORIZED_CODE], [minted()]),
    ).resolves.toMatchObject({
      status: "fail",
      url: OWN_TURN,
      meaning:
        "the relay answered and refused the username and credential the " +
        "check presented, the ones a run presents there.",
      action:
        "Check the username and credential configured for this relay, " +
        "then run this check again.",
    });
  });
});

test("a relay candidate gathered is ok whatever error codes came with it", async () => {
  writeConnection({ turn: [{ url: OWN_TURN }] });

  const report = await checkRelay({
    configFile,
    keyFile,
    writeStatementLine: () => undefined,
    gather: () =>
      Promise.resolve({
        gathered: true,
        errorCodes: [UNAUTHORIZED_CODE],
      }),
  });

  expect(report.checks[0]).toMatchObject({ id: "turn_1", status: "ok" });
  expect(report.checks[0]).not.toHaveProperty("meaning");
});

// --- the event's text -----------------------------------------------------------

/** Run `relay check` through its handler, capturing every output. */
async function runHandler(flags: Record<string, unknown>) {
  const { stdoutWrites, stderrWrites, restore } = captureStdio();
  const logSpy = vi
    .spyOn(console, "log")
    .mockImplementation((...args: unknown[]) => {
      stdoutWrites.push(args.map((a) => String(a)).join(" ") + "\n");
    });
  const previousExitCode = process.exitCode;
  try {
    await relayHandler(
      argv({ "config-file": configFile, "key-file": keyFile, ...flags }),
    );
  } finally {
    process.exitCode = previousExitCode;
    logSpy.mockRestore();
    restore();
  }
  return { stdout: stdoutWrites.join(""), stderr: stderrWrites.join("") };
}

test.each([
  [
    "a static username and credential",
    { turn: [{ url: OWN_TURN, ...STATIC_PAIR }] },
    false,
  ],
  [
    "the credential derived from the shared secret",
    { turn: [{ url: OWN_TURN }] },
    false,
  ],
  [
    "a username and credential a provider minted",
    { turn: [CLOUDFLARE_ENTRY] },
    true,
  ],
])(
  "an icecandidateerror whose text holds %s leaves neither in the check lines, the log file or the --json verdict",
  async (_label, connection, mints) => {
    writeConnection(connection);
    if (mints) fetchSpy.mockImplementation(() => Promise.resolve(minted()));
    fakePeer.codes = [UNAUTHORIZED_CODE];
    const logFile = path.join(dir, "doctor.log");

    const human = await runHandler({ "log-level": "debug" });
    const logged = await runHandler({
      "log-file": logFile,
      "log-level": "debug",
    });
    const json = await runHandler({
      "log-file": logFile,
      "log-level": "debug",
      json: true,
    });

    const presented = fakePeer.given[0];
    if (presented?.username === undefined || presented.credential === undefined)
      throw new Error("the check presented no username and credential");
    expect(fakePeer.given).toHaveLength(3);
    if (mints) {
      expect(presented.username).toBe("minted-user");
      expect(presented.credential).toBe("minted-credential");
    }
    const outputs = [
      human.stdout,
      human.stderr,
      logged.stdout,
      logged.stderr,
      json.stdout,
      json.stderr,
      fs.readFileSync(logFile, "utf8"),
    ];
    for (const output of outputs) {
      expect(output).not.toContain(presented.username);
      expect(output).not.toContain(presented.credential);
      expect(output).not.toContain("Unauthorized: user");
    }
    expect(human.stderr).toContain("the relay answered and refused");
    expect(fs.readFileSync(logFile, "utf8")).toContain(
      "the relay answered and refused",
    );
    const verdict = JSON.parse(json.stdout) as {
      checks: Array<{ id: string; meaning?: string }>;
    };
    expect(verdict.checks[0]?.meaning).toMatch(
      /^the relay answered and refused/,
    );
  },
);
