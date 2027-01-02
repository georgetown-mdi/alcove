import { describe, expect, test } from "vitest";

import {
  SIGNED_RECEIPT_VERSION,
  signReceiptContent,
} from "@alcove/records/signedReceipt";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/signing/signingIdentity";
import { verificationTerms } from "@alcove/records/verificationTerms";
import { verifyExchangeRecord } from "@alcove/records/recordVerification";

import {
  buildExchangeRecord,
  exchangeRecordWithoutTerms,
  parseExchangeRecord,
} from "@alcove/records/exchangeRecord";
import { AGREED_TERMS_VERSION } from "@alcove/records/agreedTerms";

import {
  agreedTermsCopySource,
  pageSignedVerdict,
  parseAgreedTermsDocument,
  receiptTermsCauses,
  verdictViewModel,
} from "@web/verifyReceiptModel";

import type {
  AgreedTermsFile,
  AgreedTermsHalf,
} from "@alcove/records/agreedTerms";
import type {
  DualSignedRecord,
  ReceiptContent,
} from "@alcove/records/signedReceipt";
import type {
  ExchangeRecord,
  ReadExchangeRecord,
  VerificationKeys,
} from "@alcove/records/exchangeRecord";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { VerdictRow } from "@web/verifyReceiptModel";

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
  payload: { send: [{ name: "dose" }], receive: [{ name: "clinic" }] },
};
const PARTNER_TERMS: LinkageTerms = {
  ...LOCAL_TERMS,
  identity: "Party B",
  payload: { send: [{ name: "clinic" }], receive: [{ name: "dose" }] },
};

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

const agreedTermsFile = (partnerTerms = PARTNER_TERMS): AgreedTermsFile => ({
  version: AGREED_TERMS_VERSION,
  localTerms: LOCAL_TERMS,
  partnerTerms,
});

/** The file the partner's run wrote: the same documents from its own side. */
const partnersAgreedTermsFile = (): AgreedTermsFile => ({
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

/** A version 1 record as this build reads it, which holds no terms, with its
 * keys: the one an agreed-terms file is kept beside. */
async function versionOneRecord(): Promise<{
  record: ReadExchangeRecord;
  keys: VerificationKeys;
}> {
  const { record, keys } = await buildExchangeRecord(inputs);
  return {
    record: parseExchangeRecord(exchangeRecordWithoutTerms(record)),
    keys,
  };
}

/** A receipt both parties signed over the record's terms hash, holding the
 * partner's terms in its envelope, with the fingerprints anchoring each slot. */
async function signedReceipt(
  built: Pick<ExchangeRecord, "termsHash">,
): Promise<{
  receipt: DualSignedRecord;
  anchors: { pinnedFingerprint: string; ownFingerprint: string };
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
      ownFingerprint: await computeCertificateFingerprint(us.certificate),
    },
  };
}

describe("parseAgreedTermsDocument", () => {
  test("the file an earlier version wrote parses", () => {
    const parsed = parseAgreedTermsDocument(
      `${JSON.stringify(agreedTermsFile(), null, 2)}\n`,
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
    const { record: built, keys } = await versionOneRecord();
    const file = agreedTermsFile({ ...PARTNER_TERMS, identity: "Party C" });
    const receipt = receiptHolding(PARTNER_TERMS);

    const report = await verifyExchangeRecord(built, keys, {
      ...(await verificationTerms({ receipt, agreedTermsFile: file })),
    });
    expect(report.termsHash).toBe("verified");
    expect(report.outcome).toBe("failed");

    const verdict = verdictViewModel(report, [], true);
    expect(verdict.headline.tone).toBe("failed");
    expect(verdict.agreedTermsCopy).toEqual([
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
    const { record: built, keys } = await versionOneRecord();
    const report = await verifyExchangeRecord(built, keys, {
      ...(await verificationTerms({ agreedTermsFile: agreedTermsFile() })),
    });
    expect(report.termsHash).toBe("verified");
    expect(report.outcome).not.toBe("failed");
    expect(verdictViewModel(report, []).agreedTermsCopy).toEqual([]);
  });

  test.each([
    ["beside a signed receipt", { receipt: receiptHolding(PARTNER_TERMS) }],
    ["on its own", {}],
  ])(
    "the partner's file gives the same verdict, %s",
    async (_name, sources) => {
      const { record: built, keys } = await versionOneRecord();
      const verdictWith = async (file: AgreedTermsFile) => {
        const report = await verifyExchangeRecord(built, keys, {
          ...(await verificationTerms({ ...sources, agreedTermsFile: file })),
        });
        return verdictViewModel(report, []);
      };
      const partners = await verdictWith(partnersAgreedTermsFile());
      expect(partners).toEqual(await verdictWith(agreedTermsFile()));
      expect(partners.termsHash.tone).toBe("verified");
      expect(partners.agreedTermsCopy).toEqual([]);

      const changed = await verdictWith({
        ...partnersAgreedTermsFile(),
        localTerms: { ...PARTNER_TERMS, date: "2020-02-02" },
      });
      expect(changed.headline.tone).toBe("failed");
    },
  );

  test("a file whose copy of your terms is another exchange's fails the hash", async () => {
    const { record: built, keys } = await versionOneRecord();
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
    expect(verdict.agreedTermsCopy).toEqual([]);
  });
});

describe("a record of a run that ended early, beside a signed receipt", () => {
  test("says how the run ended on the one verdict the page shows", async () => {
    const { record, keys } = await buildExchangeRecord({
      ...inputs,
      outcome: "receipt-swap-terminated",
      certificateMismatchObserved: true,
    });
    const { receipt, anchors } = await signedReceipt(record);
    const terms = await verificationTerms({ receipt, record });
    const shown = { receipt, carriedTermsSetAside: false, anchors, terms };

    const withoutKeys = await pageSignedVerdict({ ...shown, record });
    const recordReport = await verifyExchangeRecord(record, keys, terms);
    expect(withoutKeys.howTheExchangeEnded).toHaveLength(2);
    expect(withoutKeys.howTheExchangeEnded).toEqual(
      verdictViewModel(recordReport, []).howTheExchangeEnded,
    );
    // Neither fact is an input to the receipt's own verdict.
    expect(withoutKeys.headline.tone).toBe("verified");

    const withKeys = await pageSignedVerdict({
      ...shown,
      record,
      recordReport,
    });
    expect(withKeys.howTheExchangeEnded).toEqual([]);
  });
});

describe("a record with terms this version cannot read", () => {
  const NOT_READ = "This version of Alcove cannot read";
  /** `built` as a file whose named halves this build's schema refuses. */
  const withUnreadHalves = (
    built: ExchangeRecord,
    halves: ReadonlyArray<AgreedTermsHalf>,
  ): ReadExchangeRecord => {
    const agreedTerms: Record<string, unknown> = { ...built.agreedTerms };
    for (const half of halves)
      agreedTerms[half] = { ...built.agreedTerms![half], algorithm: "later" };
    return parseExchangeRecord({ ...built, agreedTerms });
  };

  test.each<[ReadonlyArray<AgreedTermsHalf>]>([
    [["localTerms"]],
    [["partnerTerms"]],
    [["localTerms", "partnerTerms"]],
  ])("%j: the record verdict names it and is incomplete", async (halves) => {
    const { record: built, keys } = await buildExchangeRecord(inputs);
    const record = withUnreadHalves(built, halves);
    const report = await verifyExchangeRecord(record, keys, {
      ...(await verificationTerms({ record })),
      data: {
        localPayloadSent: inputs.localPayloadSent,
        partnerPayloadReceived: inputs.partnerPayloadReceived,
      },
    });
    const verdict = verdictViewModel(report, []);
    expect(verdict.headline.tone).toBe("incomplete");
    expect(verdict.recordTermsNotRead).toMatchObject({
      label: "The terms in the exchange record",
      status: "Not checked",
      tone: "incomplete",
      explanation: expect.stringContaining(NOT_READ),
    });
    expect(verdict.termsHash.tone).toBe("incomplete");
    expect(verdict.termsHash.explanation).toContain(
      "This version cannot read all the terms in the exchange record.",
    );
  });

  const CANNOT_READ =
    "This version cannot read all the terms in the exchange record.";
  const NO_COPY =
    "The signed receipt you loaded holds no copy of either party's linkage " +
    "terms.";
  const COPY_NOT_READ =
    "The copy of one party's terms in the signed receipt you loaded could " +
    "not be read, so it was not used.";
  const WITH_CONFIGURATION =
    " alcove record verify can check the agreed-terms hash with your " +
    "configuration (--config-file).";
  const EITHER_COPY =
    " The signed receipt you loaded holds one party's linkage terms, but not " +
    "the ones that could not be read. If it is your partner's copy, load your " +
    "own copy instead. If it is your own copy, alcove record verify can check " +
    "the agreed-terms hash with it (--signed-record) and your configuration " +
    "(--config-file).";

  test.each<
    [
      ReadonlyArray<AgreedTermsHalf>,
      "no" | "a partner's" | "an own" | "an empty" | "an unread",
      string,
    ]
  >([
    [
      ["partnerTerms"],
      "no",
      " If the exchange signed a receipt, load your own copy of it to check " +
        "the agreed-terms hash.",
    ],
    [["localTerms"], "no", WITH_CONFIGURATION],
    [
      ["localTerms", "partnerTerms"],
      "no",
      " If the exchange signed a receipt, alcove record verify can check the " +
        "agreed-terms hash with your own copy of it (--signed-record) and " +
        "your configuration (--config-file).",
    ],
    [["partnerTerms"], "a partner's", EITHER_COPY],
    [["localTerms"], "an own", EITHER_COPY],
    [
      ["localTerms", "partnerTerms"],
      "an own",
      " The signed receipt you loaded holds one party's linkage terms, not " +
        "both. alcove record verify can check the agreed-terms hash with your " +
        "own copy of the receipt (--signed-record) and your configuration " +
        "(--config-file).",
    ],
    [["partnerTerms"], "an empty", ` ${NO_COPY}`],
    [["partnerTerms"], "an unread", ` ${COPY_NOT_READ}`],
    [["localTerms"], "an empty", ` ${NO_COPY}${WITH_CONFIGURATION}`],
    [["localTerms"], "an unread", ` ${COPY_NOT_READ}${WITH_CONFIGURATION}`],
    [["localTerms", "partnerTerms"], "an empty", ` ${NO_COPY}`],
    [["localTerms", "partnerTerms"], "an unread", ` ${COPY_NOT_READ}`],
  ])(
    "%j unread beside %s receipt: the hash row names what can still supply them",
    async (halves, loaded, next) => {
      const { record: built, keys } = await buildExchangeRecord(inputs);
      const record = withUnreadHalves(built, halves);
      const { partnerTerms: _terms, ...withoutTerms } =
        receiptHolding(PARTNER_TERMS);
      const receipt = {
        no: undefined,
        "a partner's": receiptHolding(LOCAL_TERMS),
        "an own": receiptHolding(PARTNER_TERMS),
        "an empty": withoutTerms,
        "an unread": withoutTerms,
      }[loaded];
      const causes = receiptTermsCauses(
        receipt && {
          record: receipt,
          carriedTermsSetAside: loaded === "an unread",
        },
      );
      const verdict = verdictViewModel(
        await verifyExchangeRecord(
          record,
          keys,
          await verificationTerms({ record, receipt }),
        ),
        [],
        receipt !== undefined,
        causes.receiptHoldsNoPartnerTerms,
        causes.receiptTermsSetAside,
        agreedTermsCopySource(record),
      );
      expect(verdict.termsHash.explanation).toBe(`${CANNOT_READ}${next}`);
    },
  );

  test("the receipt's copy checks the hash and the verdict stays incomplete", async () => {
    const { record: built, keys } = await buildExchangeRecord(inputs);
    const record = withUnreadHalves(built, ["partnerTerms"]);
    const { receipt } = await signedReceipt(built);
    const report = await verifyExchangeRecord(
      record,
      keys,
      await verificationTerms({ record, receipt }),
    );
    const verdict = verdictViewModel(report, [], true);
    expect(verdict.termsHash.tone).toBe("verified");
    expect(verdict.recordTermsNotRead?.status).toBe("Not checked");
    expect(verdict.headline.tone).toBe("incomplete");
  });

  // The signed verdict is the only one the page shows for a record without its
  // keys.
  const withoutKeys = async (
    halves: ReadonlyArray<AgreedTermsHalf>,
    edit: Partial<ExchangeRecord> = {},
  ) => {
    const { record: built } = await buildExchangeRecord(inputs);
    const { receipt, anchors } = await signedReceipt(built);
    const record = withUnreadHalves({ ...built, ...edit }, halves);
    return pageSignedVerdict({
      receipt,
      carriedTermsSetAside: false,
      anchors,
      record,
      terms: await verificationTerms({ record, receipt }),
    });
  };

  test("without its keys, a receipt that passes is not called verified", async () => {
    expect((await withoutKeys([])).headline.tone).toBe("verified");
    expect((await withoutKeys([])).recordTermsNotRead).toBeUndefined();
    for (const halves of [
      ["localTerms"],
      ["partnerTerms"],
      ["localTerms", "partnerTerms"],
    ] as const) {
      const view = await withoutKeys(halves);
      expect(view.headline.tone).toBe("incomplete");
      expect(view.recordTermsNotRead?.explanation).toContain(NOT_READ);
      expect(view.agreedTermsCopy).toEqual([]);
    }
  });

  test("without its keys, a receipt that passes says the record is what was not read", async () => {
    const { headline } = await withoutKeys(["partnerTerms"]);
    expect(headline.title).toBe("Signed receipt incomplete");
    expect(headline.detail).toContain(
      "this version cannot read all the terms in the exchange record",
    );
  });

  test("without its keys, a half that does not give the record's hash fails", async () => {
    const view = await withoutKeys(["partnerTerms"], {
      agreedTerms: {
        localTerms: { ...LOCAL_TERMS, date: "2020-02-02" },
        partnerTerms: PARTNER_TERMS,
      },
    });
    expect(view.headline.tone).toBe("failed");
    expect(view.agreedTermsCopy.map((row) => row.explanation)).toEqual([
      "The terms this version can read in the record, taken with the copy in " +
        "the signed receipt, do not give the agreed-terms hash the record " +
        "states.",
    ]);
  });

  test("with its keys loaded, the record verdict alone states it", async () => {
    const { record: built, keys } = await buildExchangeRecord(inputs);
    const { receipt, anchors } = await signedReceipt(built);
    const record = withUnreadHalves(built, ["partnerTerms"]);
    const terms = await verificationTerms({ record, receipt });
    const view = await pageSignedVerdict({
      receipt,
      carriedTermsSetAside: false,
      anchors,
      record,
      recordReport: await verifyExchangeRecord(record, keys, terms),
      terms,
    });
    expect(view.recordTermsNotRead).toBeUndefined();
    expect(view.headline.tone).toBe("verified");
  });
});

describe("the agreed-terms file beside a signed receipt with no record", () => {
  // What the page runs when a receipt and an agreed-terms file are loaded and
  // no record verdict is produced to name the file's differences.
  async function signedVerdictWith(file: AgreedTermsFile, withRecord = false) {
    const { record: built } = await versionOneRecord();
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
    expect(view.agreedTermsCopy).toEqual([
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
    expect(view.agreedTermsCopy).toEqual([]);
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
    expect(view.agreedTermsCopy.map((row) => row.explanation)).toEqual([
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
        expect(view.agreedTermsCopy).toEqual([]);
        expect(view.headline.tone).not.toBe("failed");
      }
    });
  });

  describe("the partner's copy of the receipt", () => {
    // The partner's copy holds the terms of the party opposite it: this one.
    async function partnersReceiptVerdict(sources: {
      file?: AgreedTermsFile;
      carried?: LinkageTerms;
      signedOver?: Partial<ExchangeRecord>;
    }) {
      const { record: built, keys } = await versionOneRecord();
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
        expect(verdict.record.agreedTermsCopy).toEqual([]);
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
      expect(verdict.agreedTermsCopy.map((row) => row.explanation)).toEqual([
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
      expect(view.agreedTermsCopy).toEqual([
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
    expect(view.agreedTermsCopy.map((row) => row.explanation)).toEqual([
      "Its copy of one party's terms differs from the copy in the signed " +
        "receipt.",
    ]);
  });

  test("a good file does not hide a receipt from another exchange than the record", async () => {
    const { record: built } = await versionOneRecord();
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
    expect(view.agreedTermsCopy).toEqual([]);
    expect(view.headline.tone).toBe("failed");
    expect(view.headline.detail).toContain(
      "Either the signed receipt was altered, or it is not from the exchange",
    );
    expect(view.headline.detail).not.toContain("agreed-terms file");
  });
});

describe("the terms the exchange record holds", () => {
  const ALTERED_HEADLINE =
    "The terms the exchange record holds do not give the agreed-terms hash it " +
    "states, so the record was altered.";
  const TWO_CAUSE_HEADLINE =
    "A check below did not match. Either the exchange record was altered, or " +
    "one of the files it was checked with is not from this exchange. This " +
    "check cannot tell which.";
  const RECORD_CONTRADICTS_ITSELF =
    "The exchange record contradicts itself, so it was altered. This check " +
    "cannot tell which part of it was changed.";

  const changed = (terms: LinkageTerms): LinkageTerms => ({
    ...terms,
    date: "2020-02-02",
  });

  const withTerms = (
    record: ExchangeRecord,
    halves: { localTerms?: LinkageTerms; partnerTerms?: LinkageTerms },
  ): ExchangeRecord => ({
    ...record,
    agreedTerms: {
      localTerms: LOCAL_TERMS,
      partnerTerms: PARTNER_TERMS,
      ...halves,
    },
  });

  async function recordVerdict(
    record: ReadExchangeRecord,
    keys: VerificationKeys,
    sources: { file?: AgreedTermsFile; receipt?: DualSignedRecord } = {},
  ) {
    const report = await verifyExchangeRecord(record, keys, {
      ...(await verificationTerms({
        record,
        receipt: sources.receipt,
        agreedTermsFile: sources.file,
      })),
    });
    return verdictViewModel(
      report,
      [],
      false,
      false,
      false,
      agreedTermsCopySource(record),
    );
  }

  const EACH_HALF: Array<[string, Parameters<typeof withTerms>[1]]> = [
    ["your half", { localTerms: changed(LOCAL_TERMS) }],
    ["the partner's half", { partnerTerms: changed(PARTNER_TERMS) }],
  ];

  test("check its agreed-terms hash with no file and no receipt", async () => {
    const { record, keys } = await buildExchangeRecord(inputs);
    const verdict = await recordVerdict(record, keys);
    expect(verdict.termsHash.tone).toBe("verified");
    expect(verdict.agreedTermsCopy).toEqual([]);
    expect(verdict.headline.tone).not.toBe("failed");
  });

  test.each(EACH_HALF)(
    "fail the record's verdict with %s changed, as an alteration",
    async (_name, halves) => {
      const { record, keys } = await buildExchangeRecord(inputs);
      const verdict = await recordVerdict(withTerms(record, halves), keys);
      expect(verdict.termsHash.tone).toBe("failed");
      expect(verdict.headline.tone).toBe("failed");
      expect(verdict.headline.detail).toBe(ALTERED_HEADLINE);
    },
  );

  test("are named in the row for a half that differs from the receipt's copy", async () => {
    const { record, keys } = await buildExchangeRecord(inputs);
    const verdict = await recordVerdict(
      withTerms(record, { partnerTerms: changed(PARTNER_TERMS) }),
      keys,
      { receipt: receiptHolding(PARTNER_TERMS) },
    );
    expect(verdict.headline.tone).toBe("failed");
    expect(verdict.headline.detail).toBe(TWO_CAUSE_HEADLINE);
    expect(verdict.agreedTermsCopy).toEqual([
      {
        label: "The terms in the exchange record",
        status: "Does not match",
        tone: "failed",
        explanation:
          "Its copy of one party's terms differs from the copy in the " +
          "signed receipt.",
      },
    ]);
  });

  test("are read in place of an agreed-terms file loaded beside the record", async () => {
    const { record, keys } = await buildExchangeRecord(inputs);
    const wrong = agreedTermsFile(changed(PARTNER_TERMS));
    expect(await recordVerdict(record, keys, { file: wrong })).toEqual(
      await recordVerdict(record, keys),
    );
    const altered = withTerms(record, { localTerms: changed(LOCAL_TERMS) });
    const verdict = await recordVerdict(altered, keys, {
      file: agreedTermsFile(),
    });
    expect(verdict.headline.tone).toBe("failed");
  });

  test("a version 1 record is checked with its file, and is not checked without it", async () => {
    const { record, keys } = await versionOneRecord();
    const without = await recordVerdict(record, keys);
    expect(without.termsHash.tone).toBe("incomplete");
    expect(without.headline.tone).toBe("incomplete");
    const file = await recordVerdict(record, keys, { file: agreedTermsFile() });
    expect(file.termsHash.tone).toBe("verified");
    for (const altered of [
      agreedTermsFile(changed(PARTNER_TERMS)),
      { ...agreedTermsFile(), localTerms: changed(LOCAL_TERMS) },
    ]) {
      const verdict = await recordVerdict(record, keys, { file: altered });
      expect(verdict.termsHash.tone).toBe("failed");
      expect(verdict.headline.detail).toBe(TWO_CAUSE_HEADLINE);
    }
  });

  const EDITS: Array<
    [string, (record: ExchangeRecord) => ExchangeRecord, VerdictRow]
  > = (
    [
      [
        "your name",
        (record) => ({ ...record, localIdentity: "Party C" }),
        "The name of the party that wrote the record",
        'The record says "Party C"; its terms say "Party A".',
      ],
      [
        "the partner's name",
        (record) => ({ ...record, partnerIdentity: "Party C" }),
        "The partner's name",
        'The record says "Party C"; its terms say "Party B".',
      ],
      [
        "the agreement",
        (record) => ({
          ...record,
          governance: {
            ...record.governance,
            legalAgreement: { reference: "MOU-8" },
          },
        }),
        "The agreement's reference",
        'The record says "MOU-8"; its terms state none.',
      ],
      [
        "the columns sent",
        (record) => ({
          ...record,
          governance: {
            ...record.governance,
            payloadSent: [{ name: "dose" }, { name: "weight" }],
          },
        }),
        "The columns sent",
        'The record lists "weight", which its terms do not.',
      ],
      [
        "the columns received",
        (record) => ({
          ...record,
          governance: {
            ...record.governance,
            payloadReceived: [{ name: "clinic" }, { name: "income" }],
          },
        }),
        "The columns received",
        'The record lists "income", which its terms do not.',
      ],
    ] as Array<
      [string, (record: ExchangeRecord) => ExchangeRecord, string, string]
    >
  ).map(([name, edit, label, explanation]) => [
    name,
    edit,
    {
      label,
      status: "Does not match",
      tone: "failed",
      explanation,
    },
  ]);

  test.each(EDITS)(
    "fail the verdict when %s in the record was changed, and name it",
    async (_name, edit, row) => {
      const { record, keys } = await buildExchangeRecord(inputs);
      expect((await recordVerdict(record, keys)).recordAgainstTerms).toEqual(
        [],
      );
      const verdict = await recordVerdict(edit(record), keys);
      expect(verdict.headline.tone).toBe("failed");
      expect(verdict.headline.detail).toBe(RECORD_CONTRADICTS_ITSELF);
      expect(verdict.recordAgainstTerms).toEqual([row]);
      expect(verdict.termsHash.tone).toBe("verified");
    },
  );

  test("blame no terms where only the result size was changed to 0", async () => {
    const { record, keys } = await buildExchangeRecord({
      ...inputs,
      resultSize: 1,
    });
    const verdict = await recordVerdict({ ...record, resultSize: 0 }, keys);
    expect(verdict.headline.detail).toBe(RECORD_CONTRADICTS_ITSELF);
    expect(verdict.recordAgainstTerms).toEqual([
      {
        label: "The columns sent",
        status: "Does not match",
        tone: "failed",
        explanation:
          'The record lists "dose", but counts no match, and a run with no match sends no columns.',
      },
    ]);
  });

  describe("beside a signed receipt, with the record's keys not loaded", () => {
    async function signedVerdict(
      halves: Parameters<typeof withTerms>[1],
      file?: AgreedTermsFile,
    ) {
      const built = await buildExchangeRecord(inputs);
      const record = withTerms(built.record, halves);
      const { receipt, anchors } = await signedReceipt(record);
      return pageSignedVerdict({
        receipt,
        carriedTermsSetAside: false,
        anchors,
        record,
        terms: await verificationTerms({
          receipt,
          record,
          agreedTermsFile: file,
        }),
        agreedTermsFile: file,
      });
    }

    const EITHER_ALTERED =
      "Either the signed receipt or the exchange record you loaded was altered";

    /** The signed verdict on `loaded`, beside the receipt of `signed`'s run. */
    async function verdictBesideReceipt(
      signed: ExchangeRecord,
      loaded: ExchangeRecord,
    ) {
      const { receipt, anchors } = await signedReceipt(signed);
      return pageSignedVerdict({
        receipt,
        carriedTermsSetAside: false,
        anchors,
        record: loaded,
        terms: await verificationTerms({ receipt, record: loaded }),
      });
    }

    // The receipt's identity checks read the record's two names, so a changed
    // name fails them as well.
    const NAME_EDITS = EDITS.slice(0, 2);
    const OTHER_EDITS = EDITS.slice(2);

    test.each(OTHER_EDITS)(
      "blame the record alone when %s in it was changed",
      async (_name, edit, row) => {
        const { record } = await buildExchangeRecord(inputs);
        expect(
          (await verdictBesideReceipt(record, record)).recordAgainstTerms,
        ).toEqual([]);
        const view = await verdictBesideReceipt(record, edit(record));
        expect(view.recordAgainstTerms).toEqual([row]);
        expect(view.headline.tone).toBe("failed");
        expect(view.headline.detail).toBe(
          "The exchange record you loaded contradicts itself, so it was " +
            "altered. This check cannot tell which part of it was changed. " +
            "The signed receipt's own checks are below.",
        );
        expect(view.headline.detail).not.toContain(EITHER_ALTERED);
      },
    );

    test.each(NAME_EDITS)(
      "name both documents when %s was changed, which the receipt's identity check fails too",
      async (_name, edit, row) => {
        const { record } = await buildExchangeRecord(inputs);
        const view = await verdictBesideReceipt(record, edit(record));
        expect(view.recordAgainstTerms).toEqual([row]);
        expect(
          view.parties.flatMap((party) =>
            party.rows
              .filter((each) => each.label === "Asserted identity")
              .map((each) => each.tone),
          ),
        ).toContain("failed");
        expect(view.headline.detail).toContain(EITHER_ALTERED);
      },
    );

    const withAgreement = (record: ExchangeRecord): ExchangeRecord => ({
      ...record,
      governance: {
        ...record.governance,
        legalAgreement: { reference: "MOU-8" },
      },
    });

    test("name both documents where the receipt pairs with another run too", async () => {
      const { record } = await buildExchangeRecord(inputs);
      const view = await verdictBesideReceipt(
        record,
        withAgreement({ ...record, receiptBinder: "b3RoZXI" }),
      );
      expect(view.runBinding.tone).toBe("failed");
      expect(view.recordAgainstTerms).toHaveLength(1);
      expect(view.headline.detail).toContain(EITHER_ALTERED);
    });

    test("name both documents where the record's terms do not give its hash too", async () => {
      const built = await buildExchangeRecord(inputs);
      const record = withAgreement(withTerms(built.record, EACH_HALF[0][1]));
      const view = await verdictBesideReceipt(record, record);
      expect(view.agreedTermsCopy).toHaveLength(1);
      expect(view.recordAgainstTerms).toHaveLength(1);
      expect(view.headline.detail).toContain(EITHER_ALTERED);
    });

    test("pass when they give the hash, whatever file is loaded", async () => {
      for (const file of [undefined, agreedTermsFile(changed(PARTNER_TERMS))]) {
        const view = await signedVerdict({}, file);
        expect(view.termsHash.tone).toBe("verified");
        expect(view.agreedTermsCopy).toEqual([]);
        expect(view.headline.tone).not.toBe("failed");
      }
    });

    test.each([
      [
        ...EACH_HALF[0],
        "The terms the record holds do not give the agreed-terms hash the " +
          "record states.",
      ],
      [
        ...EACH_HALF[1],
        "Its copy of one party's terms differs from the copy in the signed " +
          "receipt.",
      ],
    ])(
      "fail the verdict with %s changed, and name the record",
      async (_name, halves, explanation) => {
        const view = await signedVerdict(halves, agreedTermsFile());
        expect(view.agreedTermsCopy).toEqual([
          {
            label: "The terms in the exchange record",
            status: "Does not match",
            tone: "failed",
            explanation,
          },
        ]);
        expect(view.headline.tone).toBe("failed");
        expect(view.headline.detail).toBe(
          "A check below did not match. Either the signed receipt or the " +
            "exchange record you loaded was altered, or one of them is not " +
            "from the exchange or the partner you are checking them against. " +
            "This check cannot tell which.",
        );
      },
    );
  });
});
