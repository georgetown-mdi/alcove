import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { runExchange } from "../../src/exchange.ts";
import {
  divergentPartnerCertificate,
  divergentPartnerCertificateMessage,
} from "../../src/exchange/signingChecks.ts";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  parseSigningIdentity,
  signingKeyHandleFromIdentity,
} from "../../src/records/signingIdentity.ts";
import { PSI_SET_PART_HEADER_BYTES } from "../../src/psi/psiSetParts.ts";
import { prepared } from "../utils/preparedExchange.ts";

import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { MessageConnection } from "@alcove/connection/messageConnection";

// A partner's new signing key stops the run in either seat, and a terms
// envelope that holds the succession statement an earlier build sent
// is read past, whatever it holds (docs/spec/SIGNED_RECEIPT.md, "Changing a
// signing key").

const psiLibrary = await PSI();
const sessionKey = new Uint8Array(32).fill(11) as Uint8Array<ArrayBuffer>;

/** The key file v0.9.0-beta.2's `--upgrade` wrote for Agency B: a dual
 * certificate, and the statement its P-256-only predecessor signed for it. */
const upgradedFile = JSON.parse(
  readFileSync(
    new URL(
      "../config/fixtures/shipped/v0.9.0-beta.2/upgraded.signing-key.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as {
  succession: {
    certificate: Parameters<typeof computeCertificateFingerprint>[0];
  };
};
const statement = upgradedFile.succession;
const oldFingerprint = await computeCertificateFingerprint(
  statement.certificate,
);
const dual = await parseSigningIdentity(upgradedFile);
const dualSigner = await signingKeyHandleFromIdentity(dual);
const dualFingerprint = await computeCertificateFingerprint(dual.certificate);

const pinner = await generateSigningIdentity("Agency A", { format: "v1" });
const pinnerSigner = await signingKeyHandleFromIdentity(pinner);
const pinnerFingerprint = await computeCertificateFingerprint(
  pinner.certificate,
);

/** The party's connection, its terms envelope holding `succession` where it is
 * given, and every frame it sent. */
function recording(
  conn: MessageConnection,
  succession?: unknown,
): { conn: MessageConnection; sent: Array<unknown> } {
  const sent: Array<unknown> = [];
  return {
    sent,
    conn: {
      send: async (data: unknown) => {
        const frame =
          succession !== undefined &&
          typeof data === "object" &&
          data !== null &&
          "linkageTerms" in data
            ? { ...data, succession }
            : data;
        sent.push(frame);
        await conn.send(frame);
      },
      receive: (timeoutMs?: number) => conn.receive(timeoutMs),
      close: () => conn.close(),
    },
  };
}

/** The frames of `sent` after the terms: neither a terms envelope nor a
 * decision. */
function framesPastTerms(sent: ReadonlyArray<unknown>): Array<unknown> {
  return sent.filter(
    (frame) =>
      typeof frame !== "object" ||
      frame === null ||
      frame instanceof Uint8Array ||
      !("linkageTerms" in frame || "decision" in frame),
  );
}

/** Agency A, holding `pin` for Agency B, against Agency B signing with its
 * dual certificate and sending `succession` where it is given. */
async function run(
  pinnerRole: HandshakeRole,
  pin: string,
  succession?: unknown,
) {
  const [first, second] = createMessagePipe();
  const [pinnerRaw, partnerRaw] =
    pinnerRole === "initiator" ? [first, second] : [second, first];
  const pinnerConn = recording(pinnerRaw);
  const partnerConn = recording(partnerRaw, succession);
  const pinned: Array<string> = [];
  const [pinnerResult, partnerResult] = await Promise.allSettled([
    runExchange(
      pinnerConn.conn,
      pinnerRole,
      prepared("Agency A", [{ first_name: "Carol" }]),
      {
        psiLibrary,
        signer: pinnerSigner,
        partnerFingerprint: pin,
        sessionKey,
        onPartnerCertificatePinned: (fingerprint) => {
          pinned.push(fingerprint);
        },
      },
    ),
    runExchange(
      partnerConn.conn,
      pinnerRole === "initiator" ? "responder" : "initiator",
      prepared("Agency B", [{ first_name: "Carol" }, { first_name: "Henry" }]),
      {
        psiLibrary,
        signer: dualSigner,
        partnerFingerprint: pinnerFingerprint,
        sessionKey,
      },
    ),
  ]);
  return {
    pinnerResult,
    partnerResult,
    pinned,
    pinnerSent: pinnerConn.sent,
    partnerSent: partnerConn.sent,
  };
}

const COMPRESSED_P384_POINT_BYTES = 49;

const ROLES = ["initiator", "responder"] as const;

const STATEMENTS = [
  ["no statement", undefined],
  ["the statement its old key signed", statement],
  ["a statement of another shape", { signature: 7 }],
  ["a string for a statement", "a statement"],
] as const;

describe.each(ROLES)("the %s holding the partner's old pin", (pinnerRole) => {
  test.each(STATEMENTS)(
    "stops both runs, on %s: the pinning side sends no linkage key or row and pins nothing, the presenting side only its masked set",
    async (_case, succession) => {
      const outcome = await run(pinnerRole, oldFingerprint, succession);
      const raised =
        outcome.pinnerResult.status === "rejected"
          ? (outcome.pinnerResult.reason as Error)
          : undefined;
      const pair = { pinned: oldFingerprint, presented: dualFingerprint };
      expect(divergentPartnerCertificate(raised)).toEqual(pair);
      expect(raised?.message).toBe(divergentPartnerCertificateMessage(pair));
      expect(raised?.message).toContain(oldFingerprint);
      expect(raised?.message).toContain(dualFingerprint);
      expect(outcome.partnerResult.status).toBe("rejected");
      expect(outcome.pinned).toEqual([]);
      expect(framesPastTerms(outcome.pinnerSent)).toEqual([]);
      // Agency B has more records, so it sends first in the matching, before
      // it reads the abort: the masked set of its two records in one part.
      const presented = framesPastTerms(outcome.partnerSent);
      expect(presented).toHaveLength(1);
      expect(presented[0]).toBeInstanceOf(Uint8Array);
      expect((presented[0] as Uint8Array).byteLength).toBe(
        PSI_SET_PART_HEADER_BYTES + 2 * COMPRESSED_P384_POINT_BYTES,
      );
    },
  );
});

describe.each(ROLES)(
  "the %s holding the partner's current pin, its own key P-256 only",
  (pinnerRole) => {
    test.each(STATEMENTS)(
      "completes on %s, both parties signing the same receipt",
      async (_case, succession) => {
        const outcome = await run(pinnerRole, dualFingerprint, succession);
        if (
          outcome.pinnerResult.status === "rejected" ||
          outcome.partnerResult.status === "rejected"
        )
          throw new Error("expected both parties to finish", {
            cause: outcome,
          });
        const own = outcome.pinnerResult.value.signedReceipt;
        const theirs = outcome.partnerResult.value.signedReceipt;
        expect(own).toBeDefined();
        expect(theirs?.content).toEqual(own?.content);
        expect(theirs?.initiator).toEqual(own?.initiator);
        expect(theirs?.responder).toEqual(own?.responder);
        expect(JSON.stringify(own)).not.toContain("succession");
      },
    );
  },
);
