import { describe, expect, test } from "vitest";
import type { CheckRemedy } from "@alcove/cli-contract";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import { InternalConsistencyError } from "@alcove/errors/errors";
import { WebSocketRelayCloseCode } from "@alcove/relay-protocol/websocketRelayCloseCodes";

import {
  registrarRemedy,
  relayEnrollMissing,
  turnRelayRemedy,
  webSocketRelayRemedy,
  webSocketRelaySetting,
} from "../../../src/doctor/relayRemedy";
import type {
  RelayRemedyContext,
  TurnRelayAsked,
} from "../../../src/doctor/relayRemedy";
import type { WebSocketRelayAnswer } from "../../../src/doctor/websocketRelay";

const MINTED_ENTRY = { url: "turn:relay.example.org:3478" };
const STATIC_ENTRY = {
  ...MINTED_ENTRY,
  username: "static-user",
  credential: "static-credential",
};
const REGISTRAR = {
  url: "https://registrar.example.org",
  exchangeId: "exchange-1",
};

const webrtc = (
  settings: Partial<Extract<ConnectionConfig, { channel: "webrtc" }>>,
): ConnectionConfig => ({
  channel: "webrtc",
  server: { host: "coordination.example.org" },
  ...settings,
});

const ENROLLS: RelayRemedyContext = {
  files: { configFile: "b.yaml", keyFile: "b.key" },
  enrollMissing: undefined,
};
const REFUSES_ENROLLMENT: RelayRemedyContext = {
  ...ENROLLS,
  enrollMissing: { setting: "connection.relay_registrar", words: "unused" },
};

const enroll = (...flags: string[]): CheckRemedy => ({
  kind: "runCommand",
  command: [
    "alcove",
    "relay",
    "enroll",
    ...flags,
    "--config-file=b.yaml",
    "--key-file=b.key",
  ],
});
const ADD_REGISTRAR: CheckRemedy = {
  kind: "changeSetting",
  setting: "connection.relay_registrar",
};

describe("what alcove relay enroll lacks", () => {
  test("nothing, with a registrar and an entry whose credential a run mints", () => {
    expect(
      relayEnrollMissing(
        webrtc({ turn: [MINTED_ENTRY], relayRegistrar: REGISTRAR }),
      ),
    ).toBe(undefined);
  });

  test("the registrar alone, where such an entry is there", () => {
    expect(relayEnrollMissing(webrtc({ turn: [MINTED_ENTRY] }))).toEqual({
      setting: "connection.relay_registrar",
      words: "connection.relay_registrar",
    });
  });

  test.each<[string, ConnectionConfig]>([
    ["the only entry sets its own", webrtc({ turn: [STATIC_ENTRY] })],
    ["there is no entry", webrtc({})],
    [
      "the channel takes no relay",
      { channel: "filedrop", path: "/srv/shared" },
    ],
  ])("the registrar and such an entry, where %s", (_label, connection) => {
    expect(relayEnrollMissing(connection)).toEqual({
      setting: "connection.relay_registrar",
      words:
        "connection.relay_registrar and a connection.turn entry that sets no " +
        "username or credential",
    });
  });

  test("a registrar without such an entry is an internal fault", () => {
    expect(() =>
      relayEnrollMissing(
        webrtc({ turn: [STATIC_ENTRY], relayRegistrar: REGISTRAR }),
      ),
    ).toThrow(InternalConsistencyError);
  });
});

describe("a failed enrollment at the invitation's registrar", () => {
  const failed = { kind: "failed", detail: "unused" } as const;
  const REGISTRAR_ADDRESS = {
    kind: "relay-registrar-unreachable",
    host: "registrar.example.org",
    port: 8443,
  } as const;

  test("with no connection made, asks for outbound access to the registrar", () => {
    expect(
      registrarRemedy({
        ...failed,
        unreachable: {
          ...REGISTRAR_ADDRESS,
          failure: "no-connection",
          code: "ECONNREFUSED",
        },
      }),
    ).toEqual({
      kind: "openOutboundAccess",
      host: "registrar.example.org",
      port: 8443,
      protocol: "tcp",
    });
  });

  test("with no answer, or a refusal, asks the partner", () => {
    const askPartner = {
      kind: "askPartner",
      setting: "connection.invitation_relay.registrar",
    };
    expect(
      registrarRemedy({
        ...failed,
        unreachable: {
          ...REGISTRAR_ADDRESS,
          failure: "no-answer",
          code: "ECONNRESET",
        },
      }),
    ).toEqual(askPartner);
    expect(registrarRemedy(failed)).toEqual(askPartner);
  });
});

describe("the TURN relay a run allocates on", () => {
  const SETTING = "connection.turn[0]";
  const OWN: TurnRelayAsked = {
    server: { source: "own", url: "turn:relay.example.org:3478" },
    setting: SETTING,
    partnerRunsRelay: false,
  };
  const PARTNERS: TurnRelayAsked = { ...OWN, partnerRunsRelay: true };
  const withServer = (
    asked: TurnRelayAsked,
    server: Partial<TurnRelayAsked["server"]>,
  ): TurnRelayAsked => ({ ...asked, server: { ...asked.server, ...server } });

  const ASK_PARTNER: CheckRemedy = { kind: "askPartner", setting: SETTING };
  const CHANGE_SETTING: CheckRemedy = {
    kind: "changeSetting",
    setting: SETTING,
  };

  test.each([
    { whose: "one's own relay", asked: OWN },
    { whose: "the partner's relay", asked: PARTNERS },
  ])("not reached, $whose needs outbound access", ({ asked }) => {
    expect(turnRelayRemedy(asked, "notReached", ENROLLS)).toEqual({
      kind: "openOutboundAccess",
      host: "relay.example.org",
      port: 3478,
      protocol: "udp",
    });
  });

  test("not reached at a url naming no relay, the setting is corrected by whoever runs the relay", () => {
    const url = { url: "relay.example.org" };
    expect(
      turnRelayRemedy(withServer(OWN, url), "notReached", ENROLLS),
    ).toEqual(CHANGE_SETTING);
    expect(
      turnRelayRemedy(withServer(PARTNERS, url), "notReached", ENROLLS),
    ).toEqual(ASK_PARTNER);
  });

  test.each<{ label: string; asked: TurnRelayAsked }>([
    {
      label: "the entry's own",
      asked: withServer(PARTNERS, { username: "u", credential: "c" }),
    },
    {
      label: "a provider's",
      asked: { ...PARTNERS, mintedBy: "cloudflare" },
    },
  ])(
    "refusing $label credential, the entry is corrected, whoever runs the relay",
    ({ asked }) => {
      expect(turnRelayRemedy(asked, "credentialRefused", ENROLLS)).toEqual(
        CHANGE_SETTING,
      );
    },
  );

  test("refusing the shared secret's credential, one's own relay is enrolled at and the partner is asked about theirs", () => {
    expect(turnRelayRemedy(OWN, "credentialRefused", ENROLLS)).toEqual(
      enroll(),
    );
    expect(
      turnRelayRemedy(OWN, "credentialRefused", REFUSES_ENROLLMENT),
    ).toEqual(ADD_REGISTRAR);
    expect(turnRelayRemedy(PARTNERS, "credentialRefused", ENROLLS)).toEqual(
      ASK_PARTNER,
    );
  });

  test("giving no cause, whoever runs the relay is asked", () => {
    expect(turnRelayRemedy(OWN, "causeNotReported", ENROLLS)).toEqual({
      kind: "askRelayOperator",
    });
    expect(turnRelayRemedy(PARTNERS, "causeNotReported", ENROLLS)).toEqual(
      ASK_PARTNER,
    );
  });
});

describe("a WebSocket relay a run dials", () => {
  const url = "wss://relay.example.org/relay";
  const OWN = { source: "own", url, partnerRunsRelay: false } as const;
  const PARTNERS = {
    source: "invitation",
    url,
    partnerRunsRelay: true,
  } as const;
  const CHANGE_SETTING: CheckRemedy = {
    kind: "changeSetting",
    setting: "connection.websocket_relay",
  };
  const ASK_PARTNER: CheckRemedy = {
    kind: "askPartner",
    setting: "connection.invitation_relay.websocket",
  };
  const ASK_OPERATOR: CheckRemedy = { kind: "askRelayOperator" };
  const OPEN_ACCESS: CheckRemedy = {
    kind: "openOutboundAccess",
    host: "relay.example.org",
    port: 443,
    protocol: "tcp",
  };

  type Refused = Exclude<WebSocketRelayAnswer, { outcome: "admitted" }>;
  const closed = (
    name: keyof typeof WebSocketRelayCloseCode,
    more: { proofRemadeOnRelayClock?: true } = {},
  ): Refused => ({
    outcome: "not_admitted",
    closeCode: WebSocketRelayCloseCode[name],
    ...more,
  });
  const notReached = (
    failure: Extract<Refused, { outcome: "not_reached" }>["failure"],
  ): Refused => ({
    outcome: "not_reached",
    failure,
    certificateNotChecked: false,
  });

  test("is written at the setting its source names", () => {
    expect(webSocketRelaySetting(OWN)).toBe("connection.websocket_relay");
    expect(webSocketRelaySetting(PARTNERS)).toBe(
      "connection.invitation_relay.websocket",
    );
  });

  test.each<{
    label: string;
    answer: Refused;
    own: CheckRemedy;
    partners: CheckRemedy;
  }>([
    {
      label: "no connection made",
      answer: notReached("no-connection"),
      own: OPEN_ACCESS,
      partners: OPEN_ACCESS,
    },
    {
      label: "its host name not resolved",
      answer: notReached("name-not-resolved"),
      own: CHANGE_SETTING,
      partners: ASK_PARTNER,
    },
    {
      label: "no key enrolled",
      answer: closed("notEnrolled"),
      own: enroll(),
      partners: ASK_PARTNER,
    },
    {
      label: "another key enrolled",
      answer: closed("proofRefused"),
      own: enroll("--replace-relay-key"),
      partners: ASK_PARTNER,
    },
    {
      label: "the proof expired by this host's clock",
      answer: closed("proofExpired"),
      own: { kind: "fixClock" },
      partners: { kind: "fixClock" },
    },
    {
      label: "the proof expired by the relay's own clock",
      answer: closed("proofExpired", { proofRemadeOnRelayClock: true }),
      own: ASK_OPERATOR,
      partners: ASK_PARTNER,
    },
    {
      label: "no hello received",
      answer: closed("helloTimeout"),
      own: { kind: "checkNetworkPath" },
      partners: { kind: "checkNetworkPath" },
    },
    {
      label: "the relay full",
      answer: closed("relayFull"),
      own: { kind: "runAgainLater" },
      partners: { kind: "runAgainLater" },
    },
    {
      label: "the relay shutting down",
      answer: closed("goingAway"),
      own: { kind: "runAgainLater" },
      partners: { kind: "runAgainLater" },
    },
    {
      label: "a fault inside the relay",
      answer: closed("internalError"),
      own: ASK_OPERATOR,
      partners: ASK_PARTNER,
    },
    {
      label: "any other close",
      answer: closed("helloMalformed"),
      own: CHANGE_SETTING,
      partners: ASK_PARTNER,
    },
    {
      label: "a certificate that does not verify",
      answer: { outcome: "certificate_not_verified" },
      own: { kind: "trustCertificateAuthority" },
      partners: { kind: "trustCertificateAuthority" },
    },
    {
      label: "a message a relay does not send",
      answer: { outcome: "unexpected_message" },
      own: CHANGE_SETTING,
      partners: ASK_PARTNER,
    },
  ])(
    "$label: the remedy at one's own relay and at the partner's",
    ({ answer, own, partners }) => {
      expect(webSocketRelayRemedy(OWN, answer, ENROLLS)).toEqual(own);
      expect(webSocketRelayRemedy(PARTNERS, answer, ENROLLS)).toEqual(partners);
    },
  );

  test.each(["notEnrolled", "proofRefused"] as const)(
    "closed as %s where alcove relay enroll refuses the configuration, the setting it lacks is added first",
    (name) => {
      expect(
        webSocketRelayRemedy(OWN, closed(name), REFUSES_ENROLLMENT),
      ).toEqual(ADD_REGISTRAR);
    },
  );
});
