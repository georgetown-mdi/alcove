import { describe, expect, test } from "vitest";

import {
  decodeInvitation,
  encodeInvitation,
} from "@alcove/exchange-file/invitation";

import { summarizeInvitation } from "../src/invitationSummary.ts";

import type { InvitationToken } from "@alcove/exchange-file/invitation";

import { minimalSsnTerms } from "@alcove/linkage-terms/testing/minimalTerms";

const VALID_SECRET = "A".repeat(43);

const baseTerms = {
  ...minimalSsnTerms,
  linkageStrategy: "cascade" as const,
};

const REGISTRAR = "https://registrar.example.org:8443";

const RELAY = {
  turn: ["turns:relay.example.org:443?transport=tcp"],
  stun: ["stun:relay.example.org:3478"],
};

function tokenWithEndpoint(endpoint: unknown): InvitationToken {
  return {
    version: "1",
    linkageTerms: baseTerms,
    sharedSecret: VALID_SECRET,
    connectionEndpoint: endpoint as InvitationToken["connectionEndpoint"],
  };
}

describe("the invitation's relay locator", () => {
  test("an endpoint with no relay decodes with none", async () => {
    const endpoint = { channel: "webrtc", host: "signal.example" };
    const decoded = await decodeInvitation(
      await encodeInvitation(tokenWithEndpoint(endpoint)),
    );
    expect(decoded.connectionEndpoint).toEqual(endpoint);
    expect(summarizeInvitation(decoded).relay).toBeUndefined();
  });

  test("the consent summary names the relay's registrar, escaped", async () => {
    const summary = summarizeInvitation(
      tokenWithEndpoint({
        channel: "webrtc",
        host: "signal.example",
        relay: { turn: RELAY.turn, registrar: REGISTRAR },
      }),
    );
    expect(summary.relay).toEqual({
      turn: RELAY.turn,
      stun: [],
      registrar: REGISTRAR,
    });
  });

  test("the consent summary names the relay's urls, escaped", async () => {
    const summary = summarizeInvitation(
      tokenWithEndpoint({
        channel: "webrtc",
        host: "signal.example",
        relay: { turn: ["turns:relay.example.org\u001b[31m:443"] },
      }),
    );
    expect(summary.relay).toEqual({
      turn: ["turns:relay.example.org\\x1b[31m:443"],
      stun: [],
    });
  });
});

describe("the relay locator's WebSocket relay", () => {
  test("the consent summary names the WebSocket relay, escaped", () => {
    const summary = summarizeInvitation(
      tokenWithEndpoint({
        channel: "webrtc",
        host: "signal.example",
        relay: { websocket: "wss://wsrelay.example.org/\u001b[31mrelay" },
      }),
    );
    expect(summary.relay).toEqual({
      turn: [],
      stun: [],
      websocket: "wss://wsrelay.example.org/\\x1b[31mrelay",
    });
  });
});

describe("the WebSocket relay's exchange id and registrar on the locator", () => {
  const WEBSOCKET = "wss://wsrelay.example.org/relay";
  const EXCHANGE_ID = "q3-linkage-7f2c";

  test("the consent summary does not name the exchange id", () => {
    const summary = summarizeInvitation(
      tokenWithEndpoint({
        channel: "webrtc",
        host: "signal.example",
        relay: { websocket: WEBSOCKET, websocketExchangeId: EXCHANGE_ID },
      }),
    );
    expect(summary.relay).toEqual({ turn: [], stun: [], websocket: WEBSOCKET });
  });
});
