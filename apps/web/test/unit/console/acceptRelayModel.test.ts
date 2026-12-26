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

const BLOCKED =
  ", so a network that blocks direct connections on either side stops the " +
  "exchange from connecting.";
const DIRECT = `The run connects directly to your partner's computer${BLOCKED}`;
const PARTNER_MAY_USE_ONE = "Your partner's computer may still use a relay.";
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
      "a WebSocket relay, leaving out the partner's TURN server",
      { turn: [PARTNER_TURN] },
      { runRelays: [OWN_WS], allowedRelays: ["relay.own.test"] },
      `The run connects directly to your partner's computer. If that does not connect, it uses the WebSocket relay in your alcove.yaml, ${OWN_WEBSOCKET}. ${PARTNER_MAY_USE_ONE}`,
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
      },
      `With the allowed relays in your alcove.yaml, this run uses no relay and connects directly to your partner's computer. ${PARTNER_MAY_USE_ONE}`,
    ],
    [
      "none under allowed relays, the partner naming no TURN server",
      undefined,
      { runRelays: [], allowedRelays: [] },
      `With the allowed relays in your alcove.yaml, this run uses no relay and connects directly to your partner's computer${BLOCKED}`,
    ],
    ["none", undefined, { runRelays: [] }, DIRECT],
  ])("%s", (_case, relay, stated, expected) => {
    expect(line(relay, { ...KEPT, ...stated })).toBe(expected);
  });
});

test("with no kept file, the partner's relay or none is named", () => {
  expect(line({ turn: [PARTNER_TURN] }, undefined)).toBe(
    "The run uses the relay your partner named, shown with the terms above, " +
      "unless the Allowed relays below leave out its TURN servers.",
  );
  expect(line(undefined, undefined)).toBe(DIRECT);
});

test("with a CLI that states no relays, the line covers a file that names its own", () => {
  const own =
    "If your alcove.yaml names a relay of its own, the run can use that one. ";
  expect(line({ turn: [PARTNER_TURN] }, KEPT)).toBe(
    `${own}Otherwise, the run uses the relay your partner named, shown with ` +
      "the terms above, unless the allowed relays in your alcove.yaml leave " +
      "out its TURN servers.",
  );
  expect(line(undefined, KEPT)).toBe(
    `${own}Otherwise, the ${DIRECT.slice("The ".length)}`,
  );
});
