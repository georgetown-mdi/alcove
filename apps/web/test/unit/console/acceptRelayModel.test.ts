import { describe, expect, test } from "vitest";

import { acceptRelayLine } from "@console/acceptRelayModel";

import type {
  ConfigShowSetting,
  ReviewedKeptConfiguration,
} from "@alcove/cli-contract";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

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

function stated(key: string, value: string): ConfigShowSetting {
  return { key, source: "file", value };
}

const TURN_SETTING = stated("connection.turn[0].url", OWN_TURN);
const WEBSOCKET_SETTING = stated("connection.websocket_relay", OWN_WEBSOCKET);
const PROVIDER_SETTINGS = [
  stated("connection.turn[0].provider", "cloudflare"),
  stated("connection.turn[0].key_id", "0123"),
];

function line(
  relay: Parameters<typeof acceptRelayLine>[0],
  settings: ReadonlyArray<ConfigShowSetting> | WorkingFolderSettingsAnswer,
  allowedRelays?: Array<string>,
): string {
  return acceptRelayLine(
    relay,
    { ...KEPT, ...(allowedRelays !== undefined && { allowedRelays }) },
    "kind" in settings ? settings : { kind: "shown", settings },
  )
    .map((segment) => (typeof segment === "string" ? segment : segment.code))
    .join("");
}

describe("the relay a kept alcove.yaml's run uses", () => {
  test.each([
    [
      "its own TURN server over the partner's",
      { turn: [PARTNER_TURN] },
      [TURN_SETTING],
      undefined,
      `The run uses the TURN server in your alcove.yaml, ${OWN_TURN}, rather than your partner's.`,
    ],
    [
      "its own TURN server where the partner names none",
      undefined,
      [TURN_SETTING],
      undefined,
      `The run uses the TURN server in your alcove.yaml, ${OWN_TURN}.`,
    ],
    [
      "its own TURN server, which the partner names too",
      { turn: [OWN_TURN] },
      [TURN_SETTING],
      undefined,
      `The run uses the TURN server in your alcove.yaml, ${OWN_TURN}.`,
    ],
    [
      "its own TURN provider",
      { turn: [PARTNER_TURN] },
      PROVIDER_SETTINGS,
      undefined,
      "The run uses Cloudflare's TURN service, as your alcove.yaml sets, rather than your partner's TURN server.",
    ],
    [
      "the partner's, its own left out by its allowed relays",
      { turn: [PARTNER_TURN] },
      [TURN_SETTING],
      ["relay.partner.test"],
      `The run uses the TURN server your partner named, ${PARTNER_TURN}.`,
    ],
    [
      "the partner's, its own provider left out by its allowed relays",
      { turn: [PARTNER_TURN] },
      PROVIDER_SETTINGS,
      ["relay.partner.test"],
      `The run uses the TURN server your partner named, ${PARTNER_TURN}.`,
    ],
    [
      "none, its allowed relays leaving out every one",
      { turn: [PARTNER_TURN] },
      [TURN_SETTING],
      [],
      `The allowed relays in your alcove.yaml leave out every relay named for this exchange. ${DIRECT}`,
    ],
    [
      "its own WebSocket relay",
      undefined,
      [WEBSOCKET_SETTING],
      undefined,
      `The run connects directly to your partner's computer. If that does not connect, it uses the WebSocket relay in your alcove.yaml, ${OWN_WEBSOCKET}.`,
    ],
    [
      "its own TURN server, then either WebSocket relay",
      { turn: [PARTNER_TURN], websocket: PARTNER_WEBSOCKET },
      [TURN_SETTING, WEBSOCKET_SETTING],
      undefined,
      `The run uses the TURN server in your alcove.yaml, ${OWN_TURN}, rather than your partner's. ` +
        `If that does not connect, it uses the WebSocket relay in your alcove.yaml, ${OWN_WEBSOCKET}, or the one your partner named, ${PARTNER_WEBSOCKET}.`,
    ],
  ])("is %s", (_case, relay, settings, allowedRelays, expected) => {
    expect(line(relay, settings, allowedRelays)).toBe(expected);
  });

  test("is the invitation's, or none, where the file names no relay", () => {
    expect(line({ turn: [PARTNER_TURN] }, [])).toBe(
      "The run uses the relay your partner named, shown with the terms " +
        "above, unless the allowed relays in your alcove.yaml leave out its " +
        "TURN servers.",
    );
    expect(line(undefined, [])).toBe(DIRECT);
  });

  test("is stated either way where the page could not read the file's settings", () => {
    const unread = line({ turn: [PARTNER_TURN] }, { kind: "unavailable" });
    expect(unread).toMatch(/^If your alcove\.yaml names a relay of its own, /);
    expect(unread).toContain(
      "Otherwise, the run uses the relay your partner named",
    );
  });
});

test("with no kept file, the page's own Allowed relays are named", () => {
  expect(
    acceptRelayLine({ turn: [PARTNER_TURN] }, undefined, undefined),
  ).toEqual([
    "The run uses the relay your partner named, shown with the terms above, " +
      "unless the Allowed relays below leave out its TURN servers.",
  ]);
});
