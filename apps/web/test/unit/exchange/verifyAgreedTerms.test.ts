import { describe, expect, test } from "vitest";

import {
  AGREED_TERMS_VERSION,
  serializeAgreedTerms,
} from "@alcove/core/records/agreedTerms";
import {
  SIGNED_RECEIPT_VERSION,
  signReceiptContent,
} from "@alcove/core/records/signedReceipt";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/core/records/signingIdentity";
import { verificationTerms } from "@alcove/core/records/verificationTerms";
import { verifyExchangeRecord } from "@alcove/core/records/recordVerification";

import { buildExchangeRecord } from "@alcove/core/records/exchangeRecord";

import {
  pageSignedVerdict,
  parseAgreedTermsDocument,
  verdictViewModel,
} from "@exchange/verifyReceiptModel";

import type {
  DualSignedRecord,
  ReceiptContent,
} from "@alcove/core/records/signedReceipt";
import type {
  ExchangeRecord,
  VerificationKeys,
} from "@alcove/core/records/exchangeRecord";
import type { AgreedTerms } from "@alcove/core/records/agreedTerms";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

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

const BINDER = "YmluZGVy";

const inputs: ExchangeRecordInputs = {
  receiptBinder: BINDER,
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

/** The file the partner's run wrote: the same documents from its own side. */
const partnersAgreedTermsFile = (): AgreedTerms => ({
  version: AGREED_TERMS_VERSION,
  localTerms: PARTNER_TERMS,
  partnerTerms: LOCAL_TERMS,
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

/** A receipt both parties signed over the record's terms hash, holding the
 * partner's terms in its envelope, with the fingerprints anchoring each slot. */
async function signedReceipt(built: ExchangeRecord): Promise<{
  receipt: DualSignedRecord;
  anchors: { pinnedFingerprint: string; ownCertificateFingerprint: string };
}> {
  const us = await generateSigningIdentity("Party A");
  const partner = await generateSigningIdentity("Party B");
  const content: ReceiptContent = {
    termsHash: built.termsHash,
    initiatorToResponderPayload: "aTJyUGF5bG9hZA",
    responderToInitiatorPayload: "cjJpUGF5bG9hZA",
    binder: BINDER,
  };
  return {
    receipt: {
      version: SIGNED_RECEIPT_VERSION,
      content,
      initiator: {
        certificate: us.certificate,
        signature: await signReceiptContent(
          await signingKeyHandleFromIdentity(us),
          content,
          "initiator",
        ),
      },
      responder: {
        certificate: partner.certificate,
        signature: await signReceiptContent(
          await signingKeyHandleFromIdentity(partner),
          content,
          "responder",
        ),
      },
      partnerTerms: PARTNER_TERMS,
    },
    anchors: {
      pinnedFingerprint: await computeCertificateFingerprint(
        partner.certificate,
      ),
      ownCertificateFingerprint: await computeCertificateFingerprint(
        us.certificate,
      ),
    },
  };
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
  test("a partner half differing from the receipt's copy fails, named", async () => {
    const { record: built, keys } = await record();
    const file = agreedTermsFile({ ...PARTNER_TERMS, identity: "Party C" });
    const receipt = receiptHolding(PARTNER_TERMS);

    const report = await verifyExchangeRecord(built, keys, {
      ...(await verificationTerms({ receipt, agreedTermsFile: file })),
    });
    expect(report.termsHash).toBe("verified");
    expect(report.outcome).toBe("failed");

    const verdict = verdictViewModel(report, [], true);
    expect(verdict.headline.tone).toBe("failed");
    expect(verdict.agreedTermsFile).toEqual([
      {
        label: "The agreed-terms file",
        status: "Does not match",
        tone: "failed",
        explanation:
          "Its copy of one party's terms differs from the copy in the " +
          "signed receipt.",
      },
    ]);
  });

  test("a matching file checks the hash on its own and fails nothing", async () => {
    const { record: built, keys } = await record();
    const report = await verifyExchangeRecord(built, keys, {
      ...(await verificationTerms({ agreedTermsFile: agreedTermsFile() })),
    });
    expect(report.termsHash).toBe("verified");
    expect(report.outcome).not.toBe("failed");
    expect(verdictViewModel(report, []).agreedTermsFile).toEqual([]);
  });

  test.each([
    ["beside a signed receipt", { receipt: receiptHolding(PARTNER_TERMS) }],
    ["on its own", {}],
  ])(
    "the partner's file gives the same verdict, %s",
    async (_name, sources) => {
      const { record: built, keys } = await record();
      const verdictWith = async (file: AgreedTerms) => {
        const report = await verifyExchangeRecord(built, keys, {
          ...(await verificationTerms({ ...sources, agreedTermsFile: file })),
        });
        return verdictViewModel(report, []);
      };
      const partners = await verdictWith(partnersAgreedTermsFile());
      expect(partners).toEqual(await verdictWith(agreedTermsFile()));
      expect(partners.termsHash.tone).toBe("verified");
      expect(partners.agreedTermsFile).toEqual([]);

      const changed = await verdictWith({
        ...partnersAgreedTermsFile(),
        localTerms: { ...PARTNER_TERMS, date: "2020-02-02" },
      });
      expect(changed.headline.tone).toBe("failed");
    },
  );

  test("a file whose copy of your terms is another exchange's fails the hash", async () => {
    const { record: built, keys } = await record();
    const report = await verifyExchangeRecord(built, keys, {
      ...(await verificationTerms({
        receipt: receiptHolding(PARTNER_TERMS),
        agreedTermsFile: {
          ...agreedTermsFile(),
          localTerms: { ...LOCAL_TERMS, identity: "Party C" },
        },
      })),
    });
    const verdict = verdictViewModel(report, []);
    expect(verdict.termsHash.tone).toBe("failed");
    expect(verdict.headline.tone).toBe("failed");
    expect(verdict.agreedTermsFile).toEqual([]);
  });
});

describe("the agreed-terms file beside a signed receipt with no record", () => {
  // What the page runs when a receipt and an agreed-terms file are loaded and
  // no record verdict is produced to name the file's differences.
  async function signedVerdictWith(file: AgreedTerms, withRecord = false) {
    const { record: built } = await record();
    const { receipt, anchors } = await signedReceipt(built);
    const terms = await verificationTerms({ receipt, agreedTermsFile: file });
    return pageSignedVerdict({
      receipt,
      carriedTermsSetAside: false,
      anchors,
      ...(withRecord ? { record: built } : {}),
      terms,
      agreedTermsFile: file,
    });
  }

  test("a partner half differing from the receipt's copy fails the signed verdict and names both documents", async () => {
    const view = await signedVerdictWith(
      agreedTermsFile({ ...PARTNER_TERMS, identity: "Party C" }),
    );
    expect(view.termsHash.status).toBe(
      "Matches the terms this exchange agreed on",
    );
    expect(view.headline.tone).toBe("failed");
    expect(view.headline.title).toBe("Signed receipt verification failed");
    expect(view.headline.detail).toContain(
      "it or the agreed-terms file you loaded is not from the exchange",
    );
    expect(view.agreedTermsFile).toEqual([
      {
        label: "The agreed-terms file",
        status: "Does not match",
        tone: "failed",
        explanation:
          "Its copy of one party's terms differs from the copy in the " +
          "signed receipt.",
      },
    ]);
  });

  test("a matching file checks the hash and fails nothing", async () => {
    const view = await signedVerdictWith(agreedTermsFile());
    expect(view.termsHash.status).toBe(
      "Matches the terms this exchange agreed on",
    );
    expect(view.termsHash.tone).toBe("verified");
    expect(view.agreedTermsFile).toEqual([]);
    // Short of verified only because no record pairs the receipt to a run.
    expect(view.headline.tone).toBe("incomplete");
    expect(view.runBinding.tone).not.toBe("failed");
  });

  test("the partner's file gives the same verdict, each identity included", async () => {
    const view = await signedVerdictWith(partnersAgreedTermsFile());
    const own = await signedVerdictWith(agreedTermsFile());
    // Each run signs with keys of its own, so the fingerprints differ.
    const checks = ({ parties, ...rest }: typeof view) => ({
      ...rest,
      parties: parties.map(({ fingerprint: _fingerprint, ...party }) => party),
    });
    expect(checks(view)).toEqual(checks(own));
    expect(view.termsHash.tone).toBe("verified");
    expect(view.headline.tone).toBe("incomplete");
  });

  test("a changed half of the partner's file fails the verdict and names both documents", async () => {
    const view = await signedVerdictWith({
      ...partnersAgreedTermsFile(),
      localTerms: { ...PARTNER_TERMS, date: "2020-02-02" },
    });
    expect(view.headline.tone).toBe("failed");
    expect(view.termsHash.tone).toBe("verified");
    expect(view.agreedTermsFile.map((row) => row.explanation)).toEqual([
      "Its copy of one party's terms differs from the copy in the signed " +
        "receipt.",
    ]);
  });

  describe.each([
    ["a record whose keys are not loaded", true],
    ["no record", false],
  ])("beside %s", (_name, withRecord) => {
    const changed = (terms: LinkageTerms): LinkageTerms => ({
      ...terms,
      date: "2020-02-02",
    });

    test.each([
      ["your half changed", changed(LOCAL_TERMS), PARTNER_TERMS],
      ["the partner's half changed", LOCAL_TERMS, changed(PARTNER_TERMS)],
      [
        "both halves from another exchange",
        changed(LOCAL_TERMS),
        changed(PARTNER_TERMS),
      ],
      ["your terms twice", LOCAL_TERMS, LOCAL_TERMS],
      ["the partner's terms twice", PARTNER_TERMS, PARTNER_TERMS],
    ])("a file with %s fails in either order", async (_case, ours, theirs) => {
      for (const [first, second] of [
        [ours, theirs],
        [theirs, ours],
      ]) {
        const { headline } = await signedVerdictWith(
          {
            version: AGREED_TERMS_VERSION,
            localTerms: first,
            partnerTerms: second,
          },
          withRecord,
        );
        expect(headline.tone).toBe("failed");
        expect(headline.detail).toContain("the agreed-terms file you loaded");
      }
    });

    test("either party's good file passes the terms check", async () => {
      for (const file of [agreedTermsFile(), partnersAgreedTermsFile()]) {
        const view = await signedVerdictWith(file, withRecord);
        expect(view.termsHash.tone).toBe("verified");
        expect(view.agreedTermsFile).toEqual([]);
        expect(view.headline.tone).not.toBe("failed");
      }
    });
  });

  describe("the partner's copy of the receipt", () => {
    // The partner's copy holds the terms of the party opposite it: this one.
    async function partnersReceiptVerdict(sources: {
      file?: AgreedTerms;
      carried?: LinkageTerms;
      signedOver?: Partial<ExchangeRecord>;
    }) {
      const { record: built, keys } = await record();
      const { receipt, anchors } = await signedReceipt({
        ...built,
        ...sources.signedOver,
      });
      const partners = {
        ...receipt,
        partnerTerms: sources.carried ?? LOCAL_TERMS,
      };
      const terms = await verificationTerms({
        receipt: partners,
        agreedTermsFile: sources.file,
      });
      const recordReport = await verifyExchangeRecord(built, keys, {
        ...terms,
      });
      const signed = await pageSignedVerdict({
        receipt: partners,
        carriedTermsSetAside: false,
        anchors,
        record: built,
        recordReport,
        terms,
        agreedTermsFile: sources.file,
      });
      return { record: verdictViewModel(recordReport, [], true), signed };
    }

    test("either party's file passes the terms check", async () => {
      for (const file of [agreedTermsFile(), partnersAgreedTermsFile()]) {
        const verdict = await partnersReceiptVerdict({ file });
        expect(verdict.record.termsHash.tone).toBe("verified");
        expect(verdict.record.agreedTermsFile).toEqual([]);
        expect(verdict.record.headline.tone).not.toBe("failed");
        expect(verdict.signed.headline.tone).toBe("verified");
      }
    });

    test("with no file, the terms hash is not checked and nothing fails", async () => {
      const verdict = await partnersReceiptVerdict({});
      expect(verdict.record.termsHash.tone).toBe("incomplete");
      expect(verdict.record.headline.tone).toBe("incomplete");
      expect(verdict.signed.headline.tone).toBe("verified");
    });

    test("a file that differs from the receipt's copy fails, without saying whose terms they are", async () => {
      const { record: verdict } = await partnersReceiptVerdict({
        file: {
          ...agreedTermsFile(),
          localTerms: { ...LOCAL_TERMS, date: "2020-02-02" },
        },
      });
      expect(verdict.headline.tone).toBe("failed");
      expect(verdict.agreedTermsFile.map((row) => row.explanation)).toEqual([
        "Its copy of one party's terms differs from the copy in the signed " +
          "receipt.",
      ]);
    });

    test("an altered copy of the terms and a receipt from another exchange fail", async () => {
      const altered = await partnersReceiptVerdict({
        file: agreedTermsFile(),
        carried: { ...LOCAL_TERMS, date: "2020-02-02" },
      });
      expect(altered.record.headline.tone).toBe("failed");
      const other = await partnersReceiptVerdict({
        file: agreedTermsFile(),
        signedOver: { termsHash: "b3RoZXI" },
      });
      expect(other.signed.headline.tone).toBe("failed");
    });
  });

  test.each([
    ["changed", { ...LOCAL_TERMS, date: "2020-02-02" }],
    [
      "outside the canonical encoding",
      { ...LOCAL_TERMS, identity: "Party \ud800" },
    ],
  ])(
    "beside a record whose keys are not loaded, your half %s fails against the file, not the receipt",
    async (_name, localTerms) => {
      const view = await signedVerdictWith(
        { ...agreedTermsFile(), localTerms },
        true,
      );
      expect(view.termsHash.tone).toBe("verified");
      expect(view.agreedTermsFile).toEqual([
        {
          label: "The agreed-terms file",
          status: "Does not match",
          tone: "failed",
          explanation:
            "Its terms do not give the agreed-terms hash in the exchange " +
            "record you loaded.",
        },
      ]);
      expect(view.headline.tone).toBe("failed");
      expect(view.headline.detail).toContain(
        "the agreed-terms file you loaded",
      );
    },
  );

  test("beside a record whose keys are not loaded, a half that differs from the receipt's copy gets the one row", async () => {
    const view = await signedVerdictWith(
      agreedTermsFile({ ...PARTNER_TERMS, date: "2020-02-02" }),
      true,
    );
    expect(view.termsHash.tone).toBe("verified");
    expect(view.agreedTermsFile.map((row) => row.explanation)).toEqual([
      "Its copy of one party's terms differs from the copy in the signed " +
        "receipt.",
    ]);
  });

  test("a good file does not hide a receipt from another exchange than the record", async () => {
    const { record: built } = await record();
    const { receipt, anchors } = await signedReceipt({
      ...built,
      termsHash: "b3RoZXI",
    });
    const file = agreedTermsFile();
    const view = await pageSignedVerdict({
      receipt,
      carriedTermsSetAside: false,
      anchors,
      record: built,
      terms: await verificationTerms({ receipt, agreedTermsFile: file }),
      agreedTermsFile: file,
    });
    expect(view.termsHash.tone).toBe("failed");
    expect(view.agreedTermsFile).toEqual([]);
    expect(view.headline.tone).toBe("failed");
    expect(view.headline.detail).toContain(
      "Either the signed receipt was altered, or it is not from the exchange",
    );
    expect(view.headline.detail).not.toContain("agreed-terms file");
  });
});
