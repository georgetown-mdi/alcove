import { describe, expect, test } from "vitest";

import {
  ConnectionConfigSchema,
  StoredConnectionConfigSchema,
  StoredStunUrlSchema,
  StunUrlSchema,
} from "../../src/config/connection";
import {
  ExchangeSpecSchema,
  StoredExchangeSpecSchema,
  parseExchangeSpec,
  parseStoredExchangeSpec,
} from "../../src/config/exchangeSpec";
import {
  decodeInvitation,
  decodeStoredInvitation,
} from "../../src/config/invitation";
import { encodeRawInvitation, minimalSsnTerms } from "../utils/support";

import type { InvitationToken } from "../../src/config/invitation";

// Two urls written as one entry, which a record stored before a comma was
// refused can still hold.
const COMMA_STUN = "stun:a.org:3478,stun:b.org";

const terms = { ...minimalSsnTerms, linkageStrategy: "cascade" as const };

const connection = {
  channel: "webrtc",
  server: { host: "signal.example" },
  stun: [COMMA_STUN],
  invitationRelay: {
    turn: ["turns:relay.example.org:443"],
    stun: [COMMA_STUN],
  },
};

const token: InvitationToken = {
  version: "1",
  linkageTerms: terms,
  sharedSecret: "A".repeat(43),
  connectionEndpoint: {
    channel: "webrtc",
    host: "signal.example",
    relay: { stun: [COMMA_STUN] },
  },
};

describe("a stored read of a stun url holding a comma", () => {
  test("the stun url reads, and a new one is refused", () => {
    expect(StoredStunUrlSchema.parse(COMMA_STUN)).toBe(COMMA_STUN);
    expect(StunUrlSchema.safeParse(COMMA_STUN).success).toBe(false);
  });

  test("the stored read still refuses a stun url naming no host or a query", () => {
    expect(StoredStunUrlSchema.safeParse("stun:").success).toBe(false);
    expect(
      StoredStunUrlSchema.safeParse("stun:a.org:3478?transport=udp").success,
    ).toBe(false);
  });

  test("a webrtc connection reads its stun list and invitation relay", () => {
    expect(StoredConnectionConfigSchema.parse(connection)).toMatchObject({
      stun: [COMMA_STUN],
      invitationRelay: { stun: [COMMA_STUN] },
    });
    expect(ConnectionConfigSchema.safeParse(connection).success).toBe(false);
  });

  test("an exchange file reads its connection", () => {
    const spec = { connection, linkageTerms: terms };
    expect(StoredExchangeSpecSchema.parse(spec).connection).toMatchObject({
      stun: [COMMA_STUN],
    });
    expect(ExchangeSpecSchema.safeParse(spec).success).toBe(false);
  });

  test("a document read through the parse functions keeps the same split", () => {
    const spec = { connection, linkageTerms: terms };
    expect(parseStoredExchangeSpec(spec).connection).toMatchObject({
      stun: [COMMA_STUN],
    });
    expect(() => parseExchangeSpec(spec)).toThrow();
  });

  test("an encoded invitation reads its relay", async () => {
    const encoded = await encodeRawInvitation(token);
    expect(
      (await decodeStoredInvitation(encoded)).connectionEndpoint,
    ).toMatchObject({ relay: { stun: [COMMA_STUN] } });
    await expect(decodeInvitation(encoded)).rejects.toThrow();
  });
});
