import { describe, expect, test } from "vitest";

import {
  AGREED_TERMS_VERSION,
  SIGNED_RECEIPT_VERSION,
  serializeAgreedTerms,
  verificationTerms,
  verifyExchangeRecord,
} from "@alcove/core";

import { buildExchangeRecord } from "@alcove/core/testing";

import {
  pageVerificationTerms,
  parseAgreedTermsDocument,
  verdictViewModel,
} from "@exchange/verifyReceiptModel";

import type {
  AgreedTerms,
  DualSignedRecord,
  ExchangeRecord,
  LinkageTerms,
  VerificationKeys,
} from "@alcove/core";

type ExchangeRecordInputs = Parameters<typeof buildExchangeRecord>[0];

const LOCAL_TERMS: LinkageTerms = {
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
const PARTNER_TERMS: LinkageTerms = { ...LOCAL_TERMS, identity: "Party B" };

const inputs: ExchangeRecordInputs = {
  outcome: "completed",
  certificateMismatchObserved: false,
  localTerms: LOCAL_TERMS,
  partnerTerms: PARTNER_TERMS,
  contributedLinkageFields: ["ssn"],
  recordsExposed: 1,
  localPayloadSent: { columns: ["dose"], rows: [["10mg"]] },
  partnerPayloadReceived: { columns: ["clinic"], rows: [["north"]] },
  createdAt: "2026-01-02T03:04:05.000Z",
};

const agreedTermsFile = (partnerTerms = PARTNER_TERMS): AgreedTerms => ({
  version: AGREED_TERMS_VERSION,
  localTerms: LOCAL_TERMS,
  partnerTerms,
});

// Only the receipt's unsigned envelope is read by the terms resolution; its
// signatures are the signed verdict's, which these tests do not run.
const receiptHolding = (partnerTerms: LinkageTerms): DualSignedRecord =>
  ({
    version: SIGNED_RECEIPT_VERSION,
    partnerTerms,
  }) as unknown as DualSignedRecord;

async function record(): Promise<{
  record: ExchangeRecord;
  keys: VerificationKeys;
}> {
  return buildExchangeRecord(inputs);
}

describe("parseAgreedTermsDocument", () => {
  test("the file the CLI and a browser run write parses", () => {
    const parsed = parseAgreedTermsDocument(
      serializeAgreedTerms(agreedTermsFile()),
    );
    expect(parsed).toEqual({ kind: "ok", agreedTerms: agreedTermsFile() });
  });

  test("another version is named as one this build does not recognize", () => {
    const parsed = parseAgreedTermsDocument(
      JSON.stringify({
        ...agreedTermsFile(),
        version: "alcove-agreed-terms-file/v0",
      }),
    );
    expect(parsed.kind).toBe("unrecognized-version");
    if (parsed.kind !== "ok")
      expect(parsed.message).toContain(AGREED_TERMS_VERSION);
  });

  test("a document of another shape is refused without echoing it", () => {
    const parsed = parseAgreedTermsDocument(
      JSON.stringify({
        version: AGREED_TERMS_VERSION,
        localTerms: { secretish: "value-xyz" },
      }),
    );
    expect(parsed.kind).toBe("malformed");
    if (parsed.kind !== "ok") {
      expect(parsed.message).toContain("not a valid agreed-terms file");
      expect(parsed.message).not.toContain("value-xyz");
    }
  });
});

describe("the agreed-terms file on the Verify page", () => {
  test("a partner half differing from the receipt's copy fails, named, as alcove verify-receipt reports it", async () => {
    const { record: built, keys } = await record();
    const file = agreedTermsFile({ ...PARTNER_TERMS, identity: "Party C" });
    const receipt = receiptHolding(PARTNER_TERMS);

    const page = pageVerificationTerms({ receipt, agreedTermsFile: file });
    const pageReport = await verifyExchangeRecord(built, keys, {
      ...page.terms,
    });
    // The call alcove verify-receipt makes for the same record, receipt and
    // file beside the record, with no terms document named.
    const cliReport = await verifyExchangeRecord(built, keys, {
      ...verificationTerms({ receipt, agreedTermsFile: file }),
    });
    expect(pageReport).toEqual(cliReport);
    expect(pageReport.termsHash).toBe("verified");
    expect(pageReport.outcome).toBe("failed");

    const verdict = verdictViewModel(pageReport, page.notes, true);
    expect(verdict.headline.tone).toBe("failed");
    expect(verdict.agreedTermsFile).toEqual([
      {
        label: "The agreed-terms file",
        status: "Does not match",
        tone: "failed",
        explanation:
          "Its copy of your partner's terms differs from the copy in the " +
          "signed receipt.",
      },
    ]);
  });

  test("a matching file checks the hash with nothing pasted and fails nothing", async () => {
    const { record: built, keys } = await record();
    const page = pageVerificationTerms({ agreedTermsFile: agreedTermsFile() });
    const report = await verifyExchangeRecord(built, keys, { ...page.terms });
    expect(report.termsHash).toBe("verified");
    expect(report.outcome).not.toBe("failed");
    expect(verdictViewModel(report, page.notes).agreedTermsFile).toEqual([]);
  });

  test("pasted terms come before the file and are compared with it", async () => {
    const { record: built, keys } = await record();
    const page = pageVerificationTerms({
      local: { terms: { ...LOCAL_TERMS, identity: "Party C" } },
      agreedTermsFile: agreedTermsFile(),
    });
    const report = await verifyExchangeRecord(built, keys, { ...page.terms });
    expect(report.termsHash).toBe("mismatch");
    expect(
      verdictViewModel(report, page.notes).agreedTermsFile.map(
        (row) => row.explanation,
      ),
    ).toEqual(["Its copy of your terms differs from the terms you pasted."]);
  });
});
