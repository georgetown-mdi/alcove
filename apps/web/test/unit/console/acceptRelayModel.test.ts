import { describe, expect, test } from "vitest";

import { acceptRelayLine } from "@console/acceptRelayModel";

import type {
  ReviewedKeptConfiguration,
  ReviewedRunRelay,
} from "@alcove/cli-contract";

const KEPT: ReviewedKeptConfiguration = {
  secret: "stored",
  keptSettings: [],
  signing: { mode: "none" },
};

const PARTNER_TURN = "turn:relay.partner.test:3478";
const PARTNER_WEBSOCKET = "wss://relay.partner.test/relay";
const OWN_TURN = "turn:relay.own.test:3478";
const OWN_WEBSOCKET = "wss://relay.own.test/relay";

const DIRECT =
  "The run connects directly to your partner's computer, so a network that " +
  "blocks direct connections on either side stops the exchange from " +
  "connecting.";
const PARTNER_MAY = "Your partner's computer may still use another relay.";

const OWN: ReviewedRunRelay = {
  kind: "turn",
  namedBy: "configuration",
  url: OWN_TURN,
};
const PROVIDER: ReviewedRunRelay = {
  kind: "turnProvider",
  namedBy: "configuration",
  provider: "cloudflare",
};
const OWN_WS: ReviewedRunRelay = {
  kind: "websocket",
  namedBy: "configuration",
  url: OWN_WEBSOCKET,
};
const PARTNER_WS: ReviewedRunRelay = {
  kind: "websocket",
  namedBy: "invitation",
  url: PARTNER_WEBSOCKET,
};

function line(...args: Parameters<typeof acceptRelayLine>): string {
  return acceptRelayLine(...args)
    .map((segment) => (typeof segment === "string" ? segment : segment.code))
    .join("");
}

describe("the relays the CLI states a kept alcove.yaml's run uses", () => {
  test.each<
    [
      string,
      Parameters<typeof acceptRelayLine>[0],
      Partial<ReviewedKeptConfiguration>,
      string,
    ]
  >([
    [
      "the file's own TURN server",
      { turn: [PARTNER_TURN] },
      { runRelays: [OWN] },
      `The run uses the TURN server in your alcove.yaml, ${OWN_TURN}, not your partner's. ${PARTNER_MAY}`,
    ],
    [
      "the file's own TURN server, the partner naming none",
      undefined,
      { runRelays: [OWN] },
      `The run uses the TURN server in your alcove.yaml, ${OWN_TURN}. ${PARTNER_MAY}`,
    ],
    [
      "a TURN server both name",
      { turn: [OWN_TURN] },
      { runRelays: [{ ...OWN, namedBy: "both" }] },
      `The run uses the TURN server in your alcove.yaml, ${OWN_TURN}. ${PARTNER_MAY}`,
    ],
    [
      "the file's own provider",
      { turn: [PARTNER_TURN] },
      { runRelays: [PROVIDER] },
      `The run uses Cloudflare's TURN service, as your alcove.yaml sets, not your partner's TURN server. ${PARTNER_MAY}`,
    ],
    [
      "the partner's TURN server",
      { turn: [PARTNER_TURN] },
      {
        runRelays: [{ kind: "turn", namedBy: "invitation", url: PARTNER_TURN }],
      },
      `The run uses the TURN server your partner named, ${PARTNER_TURN}.`,
    ],
    [
      "a WebSocket relay alone",
      undefined,
      { runRelays: [OWN_WS] },
      `The run connects directly to your partner's computer. If that does not connect, it uses the WebSocket relay in your alcove.yaml, ${OWN_WEBSOCKET}.`,
    ],
    [
      "a TURN server, then either WebSocket relay",
      { turn: [PARTNER_TURN], websocket: PARTNER_WEBSOCKET },
      { runRelays: [OWN, OWN_WS, PARTNER_WS] },
      `The run uses the TURN server in your alcove.yaml, ${OWN_TURN}, not your partner's. ` +
        `If that does not connect, it uses the WebSocket relay in your alcove.yaml, ${OWN_WEBSOCKET}, or the one your partner named, ${PARTNER_WEBSOCKET}. ` +
        PARTNER_MAY,
    ],
    [
      "none, the allowed relays leaving out each",
      { turn: [PARTNER_TURN] },
      {
        runRelays: [],
        allowedRelays: [],
        relayAllowances: [{ kind: "turn", url: PARTNER_TURN, allowed: false }],
      },
      `The allowed relays in your alcove.yaml leave out every relay named for this exchange. ${DIRECT}`,
    ],
    ["none", undefined, { runRelays: [] }, DIRECT],
  ])("%s", (_case, relay, stated, expected) => {
    expect(line(relay, { ...KEPT, ...stated })).toBe(expected);
  });
});

test.each([
  ["a CLI that states no relays", KEPT, "allowed relays in your alcove.yaml"],
  ["no kept file", undefined, "Allowed relays below"],
])("with %s, the partner's relay is named", (_case, kept, list) => {
  expect(line({ turn: [PARTNER_TURN] }, kept)).toBe(
    "The run uses the relay your partner named, shown with the terms above, " +
      `unless the ${list} leave out its TURN servers.`,
  );
  expect(line(undefined, kept)).toBe(DIRECT);
});
