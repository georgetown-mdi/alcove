import { describe, expect, test } from "vitest";

import { supportedVersions } from "@alcove/session/kex";
import {
  ENVELOPE_VERSION,
  PROTOCOL_VERSION,
  type SupportedVersions,
} from "@alcove/connection/versionHello";

import {
  createMessagePipe,
  type MessageConnection,
} from "@alcove/connection/messageConnection";

import { toBase64Url } from "@alcove/crypto-primitives/crypto";

import { authenticateConnection, type AuthResult } from "@alcove/session/auth";
import { exchangeTerms } from "../src/protocolSetup.ts";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { recordingConnection } from "@alcove/connection/testing/recordingConnection";
const PSK = new Uint8Array(32).fill(0x42);

describe("an authenticated run takes the negotiated versions from its authentication result", () => {
  const SECRET = toBase64Url(PSK);
  const offerBoth: SupportedVersions = {
    kex: supportedVersions().kex,
    protocol: [PROTOCOL_VERSION, PROTOCOL_VERSION + 1],
    envelope: [ENVELOPE_VERSION, ENVELOPE_VERSION + 1],
  };

  async function authenticatedPair() {
    const [a, b] = createMessagePipe();
    const [initiator, responder] = await Promise.all([
      authenticateConnection(
        a,
        { sharedSecret: SECRET },
        "initiator",
        true,
        { history: [] },
        offerBoth,
      ),
      authenticateConnection(
        b,
        { sharedSecret: SECRET },
        "responder",
        true,
        { history: [] },
        offerBoth,
      ),
    ]);
    return { a, b, initiator, responder };
  }

  test("the terms exchange states and checks the protocol version the result names", async () => {
    const { a, b, initiator, responder } = await authenticatedPair();
    expect(initiator.negotiated.protocol).toBe(PROTOCOL_VERSION + 1);
    const { conn: recordingA, sent: initiatorSent } = recordingConnection(a);
    const { conn: recordingB, sent: responderSent } = recordingConnection(b);
    const terms = (identity: string): LinkageTerms => ({
      version: "1.0.0",
      identity,
      date: "2025-01-01",
      algorithm: "psi",
      linkageStrategy: "cascade",
      output: { expectsOutput: true, shareWithPartner: true },
      deduplicate: false,
      linkageFields: [{ name: "ssn", type: "ssn" }],
      linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
    });
    const run = (
      conn: MessageConnection,
      role: "initiator" | "responder",
      auth: AuthResult,
    ) =>
      exchangeTerms(
        conn,
        role,
        terms(role),
        10,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { inputs: auth.nextSecretInputs, store: () => {} },
      );
    await Promise.all([
      run(recordingA, "initiator", initiator),
      run(recordingB, "responder", responder),
    ]);
    expect(initiatorSent[0]).toMatchObject({
      protocolVersion: PROTOCOL_VERSION + 1,
    });
    expect(responderSent[0]).toMatchObject({
      protocolVersion: PROTOCOL_VERSION + 1,
    });
  });
});
