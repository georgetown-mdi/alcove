import { describe, expect, test } from "vitest";

import { AGREED_TERMS_VERSION } from "../../src/records/agreedTerms.ts";
import {
  buildExchangeRecord,
  computeTermsHash,
} from "../../src/records/exchangeRecord.ts";
import { verifyExchangeRecord } from "../../src/records/recordVerification.ts";
import { verificationTerms } from "../../src/records/verificationTerms.ts";

import type { AgreedTerms } from "../../src/records/agreedTerms.ts";
import type { DualSignedRecord } from "../../src/records/signedReceipt.ts";
import type { ExchangeRecordInputs } from "../../src/records/exchangeRecord.ts";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

const localTerms: LinkageTerms = {
  version: "1.0.0",
  identity: "Party A",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
  payload: { send: [{ name: "dose" }] },
};
const partnerTerms: LinkageTerms = {
  ...localTerms,
  identity: "Party B",
  payload: { send: [{ name: "status" }] },
};
const otherPartnerTerms: LinkageTerms = { ...partnerTerms, date: "2025-02-02" };

const file = (overrides: Partial<AgreedTerms> = {}): AgreedTerms => ({
  version: AGREED_TERMS_VERSION,
  localTerms,
  partnerTerms,
  ...overrides,
});

// Only the receipt's unsigned envelope is read here; its signatures are the
// signed-receipt verifier's.
const receiptHolding = (terms: LinkageTerms): DualSignedRecord =>
  ({ partnerTerms: terms }) as unknown as DualSignedRecord;

describe("verificationTerms", () => {
  test("the file supplies each half no other source does", () => {
    expect(verificationTerms({ agreedTermsFile: file() })).toEqual({
      localTerms,
      partnerTerms,
      agreedTermsFileDifferences: [],
    });
  });

  test("a named document, then the receipt, comes before the file", () => {
    const resolved = verificationTerms({
      namedLocalTerms: localTerms,
      receipt: receiptHolding(partnerTerms),
      agreedTermsFile: file(),
    });
    expect(resolved.localTerms).toBe(localTerms);
    expect(resolved.partnerTerms).toBe(partnerTerms);
    expect(resolved.agreedTermsFileDifferences).toEqual([]);
  });

  test("a partner half differing from the receipt's copy is named", () => {
    const resolved = verificationTerms({
      receipt: receiptHolding(partnerTerms),
      agreedTermsFile: file({ partnerTerms: otherPartnerTerms }),
    });
    expect(resolved.partnerTerms).toBe(partnerTerms);
    expect(resolved.agreedTermsFileDifferences).toEqual([
      { half: "partnerTerms", source: "receipt" },
    ]);
  });

  test("each half differing from a named document is named", () => {
    const resolved = verificationTerms({
      namedLocalTerms: { ...localTerms, identity: "Party C" },
      namedPartnerTerms: otherPartnerTerms,
      receipt: receiptHolding(partnerTerms),
      agreedTermsFile: file(),
    });
    expect(resolved.agreedTermsFileDifferences).toEqual([
      { half: "localTerms", source: "named" },
      { half: "partnerTerms", source: "named" },
    ]);
  });

  test("a receive list the hash resolves the same way is not a difference", () => {
    // A recurring first run fills an unset payload.receive into the
    // configuration with the partner's send set; the hash treats the filled
    // and the unset list alike, and so does the comparison.
    const filled: LinkageTerms = {
      ...localTerms,
      payload: { ...localTerms.payload, receive: [{ name: "status" }] },
    };
    expect(
      verificationTerms({ namedLocalTerms: filled, agreedTermsFile: file() })
        .agreedTermsFileDifferences,
    ).toEqual([]);
  });

  // The partner's run wrote the same two documents, each from its own side.
  const partnersFile = (overrides: Partial<AgreedTerms> = {}): AgreedTerms =>
    file({
      localTerms: partnerTerms,
      partnerTerms: localTerms,
      ...overrides,
    });

  test.each([
    ["the receipt", { receipt: receiptHolding(partnerTerms) }],
    ["this party's named terms", { namedLocalTerms: localTerms }],
    ["the partner's named terms", { namedPartnerTerms: partnerTerms }],
    [
      "this party's named terms and the receipt",
      {
        namedLocalTerms: localTerms,
        receipt: receiptHolding(partnerTerms),
      },
    ],
  ])(
    "the partner's file resolves as this party's does beside %s",
    (_name, sources) => {
      const resolved = verificationTerms({
        ...sources,
        agreedTermsFile: partnersFile(),
      });
      expect(resolved).toEqual({
        localTerms,
        partnerTerms,
        agreedTermsFileDifferences: [],
      });
      expect(resolved).toEqual(
        verificationTerms({ ...sources, agreedTermsFile: file() }),
      );
    },
  );

  test("a changed half of the partner's file is named by the party whose terms it states", () => {
    expect(
      verificationTerms({
        receipt: receiptHolding(partnerTerms),
        agreedTermsFile: partnersFile({ localTerms: otherPartnerTerms }),
      }),
    ).toEqual({
      localTerms,
      partnerTerms,
      agreedTermsFileDifferences: [{ half: "partnerTerms", source: "receipt" }],
    });
    expect(
      verificationTerms({
        namedLocalTerms: localTerms,
        receipt: receiptHolding(partnerTerms),
        agreedTermsFile: partnersFile({
          partnerTerms: { ...localTerms, date: "2025-02-02" },
        }),
      }),
    ).toEqual({
      localTerms,
      partnerTerms,
      agreedTermsFileDifferences: [{ half: "localTerms", source: "named" }],
    });
  });

  test.each([
    ["this party's terms", localTerms],
    ["the partner's terms", partnerTerms],
  ])(
    "either party's file gives one answer where both sources state %s",
    (_name, stated) => {
      const sources = {
        namedLocalTerms: stated,
        receipt: receiptHolding(stated),
      };
      const own = verificationTerms({ ...sources, agreedTermsFile: file() });
      expect(own.agreedTermsFileDifferences).toEqual([
        { half: "partnerTerms", source: "receipt" },
      ]);
      expect(
        verificationTerms({ ...sources, agreedTermsFile: partnersFile() }),
      ).toEqual(own);
    },
  );

  test("a file naming one party twice differs from a source for the other", () => {
    const sources = {
      namedLocalTerms: localTerms,
      receipt: receiptHolding(partnerTerms),
    };
    expect(
      verificationTerms({
        ...sources,
        agreedTermsFile: file({ partnerTerms: localTerms }),
      }).agreedTermsFileDifferences,
    ).toEqual([{ half: "partnerTerms", source: "receipt" }]);
    expect(
      verificationTerms({
        ...sources,
        agreedTermsFile: file({ localTerms: partnerTerms }),
      }).agreedTermsFileDifferences,
    ).toEqual([{ half: "localTerms", source: "named" }]);
  });

  test("with no file there is nothing to compare", () => {
    expect(
      verificationTerms({
        namedLocalTerms: localTerms,
        receipt: receiptHolding(otherPartnerTerms),
      }),
    ).toEqual({
      localTerms,
      partnerTerms: otherPartnerTerms,
      agreedTermsFileDifferences: [],
    });
  });
});

describe("verifyExchangeRecord with the agreed-terms file", () => {
  const inputs: ExchangeRecordInputs = {
    localTerms,
    partnerTerms,
    contributedLinkageFields: ["ssn"],
    outcome: "completed",
    certificateMismatchObserved: false,
    recordsExposed: 1,
    localPayloadSent: { columns: ["dose"], rows: [["10mg"]] },
    partnerPayloadReceived: { columns: ["status"], rows: [["active"]] },
    createdAt: "2026-01-02T03:04:05.000Z",
  };

  test("a file differing from the receipt fails although the hash matches", async () => {
    const { record, keys } = await buildExchangeRecord(inputs);
    const report = await verifyExchangeRecord(record, keys, {
      ...verificationTerms({
        receipt: receiptHolding(partnerTerms),
        agreedTermsFile: file({ partnerTerms: otherPartnerTerms }),
      }),
    });
    expect(report.termsHash).toBe("verified");
    expect(report.agreedTermsFileDifferences).toEqual([
      { half: "partnerTerms", source: "receipt" },
    ]);
    expect(report.outcome).toBe("failed");
  });

  test("a file passes only when its own two halves re-derive the hash, in either order", async () => {
    const { record, keys } = await buildExchangeRecord(inputs);
    const filledLocalTerms: LinkageTerms = {
      ...localTerms,
      payload: { ...localTerms.payload, receive: [{ name: "status" }] },
    };
    const changedLocalTerms: LinkageTerms = {
      ...localTerms,
      date: "2025-02-02",
    };
    const { identity: _identity, ...unnamedLocalTerms } = localTerms;
    const documents: LinkageTerms[] = [
      localTerms,
      filledLocalTerms,
      changedLocalTerms,
      partnerTerms,
      otherPartnerTerms,
      { ...partnerTerms, payload: { send: [{ name: "other" }] } },
      { ...partnerTerms, identity: "Party C" },
      unnamedLocalTerms,
    ];
    const fails = async (
      agreedTermsFile: AgreedTerms,
      namedLocalTerms: LinkageTerms | undefined,
      receiptTerms: LinkageTerms | undefined,
    ): Promise<boolean> => {
      const report = await verifyExchangeRecord(record, keys, {
        ...verificationTerms({
          namedLocalTerms,
          receipt:
            receiptTerms === undefined
              ? undefined
              : receiptHolding(receiptTerms),
          agreedTermsFile,
        }),
      });
      return report.outcome === "failed";
    };

    let passes = 0;
    for (const [index, first] of documents.entries())
      for (const second of documents.slice(index)) {
        const fromThisExchange =
          (await computeTermsHash(first, second)) === record.termsHash;
        for (const named of [undefined, ...documents])
          for (const carried of [undefined, ...documents]) {
            const failed = await fails(
              file({ localTerms: first, partnerTerms: second }),
              named,
              carried,
            );
            const failedExchanged = await fails(
              file({ localTerms: second, partnerTerms: first }),
              named,
              carried,
            );
            expect(failedExchanged).toBe(failed);
            if (!fromThisExchange) expect(failed).toBe(true);
            const sourcesFromThisExchange =
              (named === undefined ||
                named === localTerms ||
                named === filledLocalTerms) &&
              (carried === undefined || carried === partnerTerms);
            if (fromThisExchange && sourcesFromThisExchange) {
              expect(failed).toBe(false);
              passes += 1;
            }
          }
      }
    // Two spellings of this party's half, beside the six combinations of
    // sources from this exchange.
    expect(passes).toBe(12);
  });

  test("a matching file adds nothing to the report", async () => {
    const { record, keys } = await buildExchangeRecord(inputs);
    const report = await verifyExchangeRecord(record, keys, {
      ...verificationTerms({
        receipt: receiptHolding(partnerTerms),
        agreedTermsFile: file(),
      }),
    });
    expect(report.termsHash).toBe("verified");
    expect(report).not.toHaveProperty("agreedTermsFileDifferences");
    expect(report.outcome).not.toBe("failed");
  });
});
