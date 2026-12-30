import { describe, expect, test } from "vitest";

import { observedPartnerCertificateMismatch } from "@alcove/signing/signingIdentity";
import { buildExchangeRecord } from "@alcove/records/exchangeRecord";
import { assertNoPayloadReceived } from "../src/payloadExchange.ts";

import type {
  CommittedPayload,
  ExchangeRecordInputs,
} from "@alcove/records/exchangeRecord";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// The record's certificate-mismatch marker, arm by arm. Every arm drives the
// real check that refuses -- the signed-receipt swap for the certificate ones,
// the received-payload reconciliation for its own -- and then builds a record
// the way the run path does, from the terminating error's own condition rather
// than from its message. What each arm's record states is specified in
// docs/spec/EXCHANGE_RECORD.md ("When a record is owed").

// --- Fixtures ----------------------------------------------------------------

const termsA: LinkageTerms = {
  version: "1.0.0",
  identity: "Party A",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};
const termsB: LinkageTerms = { ...termsA, identity: "Party B" };

const localPayloadSent: CommittedPayload = {
  columns: ["dose"],
  rows: [["10mg"]],
};
const partnerPayloadReceived: CommittedPayload = {
  columns: ["status"],
  rows: [["active"]],
};

const baseInputs: Omit<
  ExchangeRecordInputs,
  "outcome" | "certificateMismatchObserved"
> = {
  localTerms: termsA,
  partnerTerms: termsB,
  contributedLinkageFields: ["ssn"],
  recordsExposed: 2,
  resultSize: 1,
  associationTable: [[0], [0]],
  localPayloadSent,
  partnerPayloadReceived,
  createdAt: "2026-01-02T03:04:05.000Z",
};

/**
 * What a terminated run's record states, built the way the run path builds it:
 * the outcome plus the marker read off the terminating error's own condition.
 */
async function terminatedRecordFor(error: unknown): Promise<boolean> {
  const { record } = await buildExchangeRecord({
    ...baseInputs,
    outcome: "receipt-swap-terminated",
    certificateMismatchObserved: observedPartnerCertificateMismatch(error),
  });
  return record.certificateMismatchObserved;
}

// --- The arms that observe none ----------------------------------------------

describe("a record states no mismatch where the run observed none", () => {
  test("a received payload for a party that receives none", async () => {
    const refusal = (() => {
      try {
        assertNoPayloadReceived({
          columns: ["diagnosis"],
          rowIndices: [0],
          rows: [["x"]],
        });
      } catch (err: unknown) {
        return err;
      }
      throw new Error("expected the received payload to be refused");
    })();

    expect(observedPartnerCertificateMismatch(refusal)).toBe(false);
    expect(await terminatedRecordFor(refusal)).toBe(false);
  });
});
