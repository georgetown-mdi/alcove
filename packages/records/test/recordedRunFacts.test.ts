import { describe, expect, test } from "vitest";

import {
  buildExchangeRecord,
  exchangeRecordWithoutTerms,
  parseExchangeRecord,
} from "../src/exchangeRecord.ts";
import {
  recordedRunFacts,
  recordedRunSentences,
} from "../src/recordedRunFacts.ts";
import { verifyExchangeRecord } from "../src/recordVerification.ts";

import type { ExchangeRecordInputs } from "../src/exchangeRecord.ts";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

const terms: LinkageTerms = {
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
const inputs: ExchangeRecordInputs = {
  localTerms: terms,
  partnerTerms: { ...terms, identity: "Party B" },
  contributedLinkageFields: ["ssn"],
  outcome: "completed",
  certificateMismatchObserved: false,
  recordsExposed: 3,
  localPayloadSent: { columns: [], rows: [] },
  partnerPayloadReceived: { columns: [], rows: [] },
  createdAt: "2026-01-02T03:04:05.000Z",
};

const ENDED_EARLY =
  "The run ended before it finished, during or after sending the data of " +
  "the party that wrote this record, so it has no result file.";
const NOT_PINNED =
  "The partner presented a certificate other than the one pinned for them, " +
  "so this run did not confirm who they are, or who received the data.";

describe("the facts a record states of its run", () => {
  test.each([
    ["completed", false, {}, []],
    ["receipt-swap-terminated", false, { endedEarly: true }, [ENDED_EARLY]],
    [
      "receipt-swap-terminated",
      true,
      { endedEarly: true, partnerCertificateNotPinned: true },
      [ENDED_EARLY, NOT_PINNED],
    ],
  ] as const)(
    "%s, certificate mismatch %s",
    async (outcome, certificateMismatchObserved, facts, sentences) => {
      const { record, keys } = await buildExchangeRecord({
        ...inputs,
        outcome,
        certificateMismatchObserved,
      });
      expect(recordedRunFacts(record)).toEqual(facts);
      expect(recordedRunSentences(facts)).toEqual(sentences);

      // A version 1 record states both facts too, and neither changes the
      // verdict the same commitments give a completed run.
      for (const read of [
        record,
        parseExchangeRecord(exchangeRecordWithoutTerms(record)),
      ]) {
        const report = await verifyExchangeRecord(read, keys);
        expect(report).toMatchObject(facts);
        expect(report.outcome).toBe("incomplete");
      }
    },
  );
});
