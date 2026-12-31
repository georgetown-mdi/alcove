import { describe, expect, test, vi } from "vitest";

import { AGREED_TERMS_VERSION } from "../src/agreedTerms.ts";
import {
  buildExchangeRecord,
  computeTermsHash,
  parseExchangeRecord,
} from "../src/exchangeRecord.ts";
import { verifyExchangeRecord } from "../src/recordVerification.ts";
import { verificationTerms } from "../src/verificationTerms.ts";

import type { AgreedTermsFile } from "../src/agreedTerms.ts";
import type { DualSignedRecord } from "../src/signedReceipt.ts";
import type { ExchangeRecordInputs } from "../src/exchangeRecord.ts";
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

const file = (overrides: Partial<AgreedTermsFile> = {}): AgreedTermsFile => ({
  version: AGREED_TERMS_VERSION,
  localTerms,
  partnerTerms,
  ...overrides,
});

// Only the receipt's unsigned envelope is read here; its signatures are the
// signed-receipt verifier's.
const receiptHolding = (
  terms: LinkageTerms,
  termsHash = "not-the-hash-of-any-terms",
): DualSignedRecord =>
  ({
    content: { termsHash },
    partnerTerms: terms,
  }) as unknown as DualSignedRecord;

describe("verificationTerms", () => {
  const ownRecord = () =>
    buildExchangeRecord({
      localTerms,
      partnerTerms,
      contributedLinkageFields: ["ssn"],
      outcome: "completed",
      certificateMismatchObserved: false,
      recordsExposed: 1,
      localPayloadSent: { columns: ["dose"], rows: [["10mg"]] },
      partnerPayloadReceived: { columns: ["status"], rows: [["active"]] },
      createdAt: "2026-01-02T03:04:05.000Z",
    });
  const data = {
    localPayloadSent: { columns: ["dose"], rows: [["10mg"]] },
    partnerPayloadReceived: { columns: ["status"], rows: [["active"]] },
  };

  test("a record's own terms verify it with no other source", async () => {
    const { record, keys } = await ownRecord();
    const read = parseExchangeRecord(JSON.parse(JSON.stringify(record)));
    const report = await verifyExchangeRecord(read, keys, {
      ...(await verificationTerms({ record: read })),
      data,
    });
    expect(report.termsHash).toBe("verified");
    expect(report.outcome).toBe("verified");
  });

  test("a record that states its terms leaves the file beside it unused", async () => {
    const { record } = await ownRecord();
    for (const agreedTermsFile of [
      file(),
      file({ partnerTerms: otherPartnerTerms }),
    ])
      expect(await verificationTerms({ record, agreedTermsFile })).toEqual({
        localTerms,
        partnerTerms,
        agreedTermsDifferences: [],
      });
  });

  test.each(["localTerms", "partnerTerms"] as const)(
    "a record whose %s were changed fails whatever else supplies them",
    async (half) => {
      const { record, keys } = await ownRecord();
      const changed = parseExchangeRecord({
        ...record,
        agreedTerms: {
          ...record.agreedTerms,
          [half]: { ...record.agreedTerms?.[half], date: "2025-02-02" },
        },
      });
      const receipt = receiptHolding(partnerTerms, record.termsHash);
      for (const others of [
        {},
        { namedLocalTerms: localTerms },
        { receipt },
        { namedLocalTerms: localTerms, receipt },
        { agreedTermsFile: file() },
        { namedLocalTerms: localTerms, receipt, agreedTermsFile: file() },
      ]) {
        const report = await verifyExchangeRecord(changed, keys, {
          ...(await verificationTerms({ record: changed, ...others })),
          data,
        });
        expect(report.outcome).toBe("failed");
      }
    },
  );

  test("the file supplies each half no other source does", async () => {
    expect(await verificationTerms({ agreedTermsFile: file() })).toEqual({
      localTerms,
      partnerTerms,
      agreedTermsDifferences: [],
    });
  });

  test("a named document and the receipt come before the file", async () => {
    const resolved = await verificationTerms({
      namedLocalTerms: localTerms,
      receipt: receiptHolding(partnerTerms),
      agreedTermsFile: file(),
    });
    expect(resolved.localTerms).toBe(localTerms);
    expect(resolved.partnerTerms).toBe(partnerTerms);
    expect(resolved.agreedTermsDifferences).toEqual([]);
  });

  test("a partner half differing from the receipt's copy is named", async () => {
    const resolved = await verificationTerms({
      receipt: receiptHolding(partnerTerms),
      agreedTermsFile: file({ partnerTerms: otherPartnerTerms }),
    });
    expect(resolved.partnerTerms).toBe(partnerTerms);
    expect(resolved.agreedTermsDifferences).toEqual([
      { half: "partnerTerms", source: "receipt" },
    ]);
  });

  test("each half differing from its source is named", async () => {
    const resolved = await verificationTerms({
      namedLocalTerms: { ...localTerms, identity: "Party C" },
      receipt: receiptHolding(otherPartnerTerms),
      agreedTermsFile: file(),
    });
    expect(resolved.agreedTermsDifferences).toEqual([
      { half: "localTerms", source: "named" },
      { half: "partnerTerms", source: "receipt" },
    ]);
  });

  test("a receive list the hash resolves the same way is not a difference", async () => {
    // A recurring first run fills an unset payload.receive into the
    // configuration with the partner's send set; the hash treats the filled
    // and the unset list alike, and so does the comparison.
    const filled: LinkageTerms = {
      ...localTerms,
      payload: { ...localTerms.payload, receive: [{ name: "status" }] },
    };
    expect(
      (
        await verificationTerms({
          namedLocalTerms: filled,
          agreedTermsFile: file(),
        })
      ).agreedTermsDifferences,
    ).toEqual([]);
  });

  // The partner's run wrote the same two documents, each from its own side.
  const partnersFile = (
    overrides: Partial<AgreedTermsFile> = {},
  ): AgreedTermsFile =>
    file({
      localTerms: partnerTerms,
      partnerTerms: localTerms,
      ...overrides,
    });

  test.each([
    ["the receipt", { receipt: receiptHolding(partnerTerms) }],
    ["this party's named terms", { namedLocalTerms: localTerms }],
    [
      "this party's named terms and the receipt",
      {
        namedLocalTerms: localTerms,
        receipt: receiptHolding(partnerTerms),
      },
    ],
  ])(
    "the partner's file resolves as this party's does beside %s",
    async (_name, sources) => {
      const resolved = await verificationTerms({
        ...sources,
        agreedTermsFile: partnersFile(),
      });
      expect(resolved).toEqual({
        localTerms,
        partnerTerms,
        agreedTermsDifferences: [],
      });
      expect(resolved).toEqual(
        await verificationTerms({ ...sources, agreedTermsFile: file() }),
      );
    },
  );

  test("a changed half of the partner's file is named by the party whose terms it states", async () => {
    expect(
      await verificationTerms({
        receipt: receiptHolding(partnerTerms),
        agreedTermsFile: partnersFile({ localTerms: otherPartnerTerms }),
      }),
    ).toEqual({
      localTerms,
      partnerTerms,
      agreedTermsDifferences: [{ half: "partnerTerms", source: "receipt" }],
    });
    expect(
      await verificationTerms({
        namedLocalTerms: localTerms,
        receipt: receiptHolding(partnerTerms),
        agreedTermsFile: partnersFile({
          partnerTerms: { ...localTerms, date: "2025-02-02" },
        }),
      }),
    ).toEqual({
      localTerms,
      partnerTerms,
      agreedTermsDifferences: [{ half: "localTerms", source: "named" }],
    });
  });

  test("either party's file gives one answer beside a receipt that differs from both halves", async () => {
    const sources = {
      namedLocalTerms: localTerms,
      receipt: receiptHolding(otherPartnerTerms),
    };
    const own = await verificationTerms({
      ...sources,
      agreedTermsFile: file(),
    });
    expect(own.agreedTermsDifferences).toEqual([
      { half: "partnerTerms", source: "receipt" },
    ]);
    expect(
      await verificationTerms({ ...sources, agreedTermsFile: partnersFile() }),
    ).toEqual(own);
  });

  test("a file naming one party twice differs from a source for the other", async () => {
    const sources = {
      namedLocalTerms: localTerms,
      receipt: receiptHolding(partnerTerms),
    };
    expect(
      (
        await verificationTerms({
          ...sources,
          agreedTermsFile: file({ partnerTerms: localTerms }),
        })
      ).agreedTermsDifferences,
    ).toEqual([{ half: "partnerTerms", source: "receipt" }]);
    expect(
      (
        await verificationTerms({
          ...sources,
          agreedTermsFile: file({ localTerms: partnerTerms }),
        })
      ).agreedTermsDifferences,
    ).toEqual([{ half: "localTerms", source: "named" }]);
  });

  test("with no file there is nothing to compare", async () => {
    expect(
      await verificationTerms({
        namedLocalTerms: localTerms,
        receipt: receiptHolding(otherPartnerTerms),
      }),
    ).toEqual({
      localTerms,
      partnerTerms: otherPartnerTerms,
      agreedTermsDifferences: [],
    });
  });
});

describe("verificationTerms with the partner's copy of the receipt", () => {
  const filledLocalTerms: LinkageTerms = {
    ...localTerms,
    payload: { ...localTerms.payload, receive: [{ name: "status" }] },
  };

  /** The partner's copy: signed over `local` and `partner`, holding `local`. */
  const partnersReceipt = async (
    local: LinkageTerms = localTerms,
    partner: LinkageTerms = partnerTerms,
  ): Promise<DualSignedRecord> =>
    receiptHolding(local, await computeTermsHash(local, partner));

  test.each([
    ["this party's configuration", localTerms],
    ["a configuration whose receive list a run filled in", filledLocalTerms],
  ])("%s takes the partner's half from either file", async (_name, named) => {
    for (const agreedTermsFile of [
      file(),
      file({ localTerms: partnerTerms, partnerTerms: localTerms }),
    ])
      expect(
        await verificationTerms({
          namedLocalTerms: named,
          receipt: await partnersReceipt(),
          agreedTermsFile,
        }),
      ).toEqual({
        localTerms: named,
        partnerTerms,
        agreedTermsDifferences: [],
        receiptStatesLocalTerms: true,
      });
  });

  test.each([
    ["this party's configuration", localTerms],
    ["a configuration whose receive list a run filled in", filledLocalTerms],
  ])("%s with no file leaves the partner's half out", async (_name, named) => {
    expect(
      await verificationTerms({
        namedLocalTerms: named,
        receipt: await partnersReceipt(),
      }),
    ).toEqual({
      localTerms: named,
      partnerTerms: undefined,
      agreedTermsDifferences: [],
      receiptStatesLocalTerms: true,
    });
  });

  test("a file's changed copy of this party's half is named against the configuration", async () => {
    expect(
      (
        await verificationTerms({
          namedLocalTerms: localTerms,
          receipt: await partnersReceipt(),
          agreedTermsFile: file({
            localTerms: { ...localTerms, date: "2025-02-02" },
          }),
        })
      ).agreedTermsDifferences,
    ).toEqual([{ half: "localTerms", source: "named" }]);
  });

  test.each<[string, LinkageTerms, LinkageTerms]>([
    ["changed terms", { ...localTerms, date: "2025-02-02" }, localTerms],
    [
      "a changed receive list",
      {
        ...localTerms,
        payload: { ...localTerms.payload, receive: [{ name: "other" }] },
      },
      filledLocalTerms,
    ],
  ])(
    "a configuration with %s is checked against the receipt's copy",
    async (_name, named, carried) => {
      const resolved = await verificationTerms({
        namedLocalTerms: named,
        receipt: await partnersReceipt(carried),
      });
      expect(resolved.receiptStatesLocalTerms).toBeUndefined();
      expect(
        await computeTermsHash(resolved.localTerms!, resolved.partnerTerms!),
      ).not.toBe(await computeTermsHash(localTerms, partnerTerms));
    },
  );

  test("a changed copy of the receipt's terms is not set aside", async () => {
    const receipt = {
      ...(await partnersReceipt()),
      partnerTerms: { ...localTerms, date: "2025-02-02" },
    };
    const resolved = await verificationTerms({
      namedLocalTerms: localTerms,
      receipt,
    });
    expect(resolved.partnerTerms).toBe(receipt.partnerTerms);
    expect(resolved.receiptStatesLocalTerms).toBeUndefined();
  });

  test("a receive list added to the receipt's copy fails beside the file", async () => {
    const resolved = await verificationTerms({
      namedLocalTerms: localTerms,
      receipt: {
        ...(await partnersReceipt()),
        partnerTerms: {
          ...localTerms,
          payload: { ...localTerms.payload, receive: [{ name: "other" }] },
        },
      },
      agreedTermsFile: file(),
    });
    expect(resolved.receiptStatesLocalTerms).toBeUndefined();
    expect(resolved.agreedTermsDifferences).not.toEqual([]);
  });

  test("terms the canonical encoding refuses resolve to a pair the verdict fails", async () => {
    const { record, keys } = await buildExchangeRecord({
      localTerms,
      partnerTerms,
      contributedLinkageFields: ["ssn"],
      outcome: "completed",
      certificateMismatchObserved: false,
      recordsExposed: 1,
      localPayloadSent: { columns: [], rows: [] },
      partnerPayloadReceived: { columns: [], rows: [] },
      createdAt: "2026-01-02T03:04:05.000Z",
    });
    const unencodable = { ...localTerms, identity: "Party \ud800" };
    const report = await verifyExchangeRecord(record, keys, {
      ...(await verificationTerms({
        namedLocalTerms: unencodable,
        receipt: receiptHolding(unencodable, record.termsHash),
      })),
    });
    expect(report.termsHash).toBe("mismatch");
  });

  test("a fault while hashing surfaces rather than deciding whose copy it is", async () => {
    const receipt = await partnersReceipt();
    const digest = vi
      .spyOn(crypto.subtle, "digest")
      .mockRejectedValue(new Error("digest fault"));
    try {
      await expect(
        verificationTerms({ namedLocalTerms: localTerms, receipt }),
      ).rejects.toThrow("digest fault");
    } finally {
      digest.mockRestore();
    }
  });

  test("two parties whose terms are identical keep the receipt's copy as the partner's half", async () => {
    expect(
      await verificationTerms({
        namedLocalTerms: localTerms,
        receipt: await partnersReceipt(localTerms, localTerms),
      }),
    ).toEqual({
      localTerms,
      partnerTerms: localTerms,
      agreedTermsDifferences: [],
    });
  });

  test.each([
    ["another column", [{ name: "other" }]],
    ["no column", []],
  ])(
    "two parties whose terms are identical keep it beside a configuration whose receive list names %s",
    async (_name, receive) => {
      const named: LinkageTerms = {
        ...localTerms,
        payload: { ...localTerms.payload, receive },
      };
      expect(
        await verificationTerms({
          namedLocalTerms: named,
          receipt: await partnersReceipt(localTerms, localTerms),
        }),
      ).toEqual({
        localTerms: named,
        partnerTerms: localTerms,
        agreedTermsDifferences: [],
      });
    },
  );

  test("a pair that gives the signed hash is kept where the receipt's copy alone does not", async () => {
    const named: LinkageTerms = {
      ...localTerms,
      payload: { ...localTerms.payload, receive: [{ name: "other" }] },
    };
    const termsHash = await computeTermsHash(named, localTerms);
    expect(await computeTermsHash(localTerms, localTerms)).not.toBe(termsHash);
    expect(
      await verificationTerms({
        namedLocalTerms: named,
        receipt: receiptHolding(localTerms, termsHash),
      }),
    ).toEqual({
      localTerms: named,
      partnerTerms: localTerms,
      agreedTermsDifferences: [],
    });
  });

  test("two parties under one name, one column apart, are told apart by their terms", async () => {
    const partnerOfOneName: LinkageTerms = {
      ...partnerTerms,
      identity: localTerms.identity!,
    };
    const termsHash = await computeTermsHash(localTerms, partnerOfOneName);
    expect(
      await verificationTerms({
        namedLocalTerms: localTerms,
        receipt: receiptHolding(partnerOfOneName, termsHash),
      }),
    ).toEqual({
      localTerms,
      partnerTerms: partnerOfOneName,
      agreedTermsDifferences: [],
    });
    expect(
      await verificationTerms({
        namedLocalTerms: localTerms,
        receipt: receiptHolding(localTerms, termsHash),
      }),
    ).toEqual({
      localTerms,
      partnerTerms: undefined,
      agreedTermsDifferences: [],
      receiptStatesLocalTerms: true,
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
      ...(await verificationTerms({
        receipt: receiptHolding(partnerTerms),
        agreedTermsFile: file({ partnerTerms: otherPartnerTerms }),
      })),
    });
    expect(report.termsHash).toBe("verified");
    expect(report.agreedTermsDifferences).toEqual([
      { half: "partnerTerms", source: "receipt" },
    ]);
    expect(report.outcome).toBe("failed");
  });

  test("a file passes only when its own two halves re-derive the hash and every other source states one of them, in either order", async () => {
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
      agreedTermsFile: AgreedTermsFile,
      namedLocalTerms: LinkageTerms | undefined,
      receiptTerms: LinkageTerms | undefined,
    ): Promise<boolean> => {
      const report = await verifyExchangeRecord(record, keys, {
        ...(await verificationTerms({
          namedLocalTerms,
          receipt:
            receiptTerms === undefined
              ? undefined
              : receiptHolding(receiptTerms, record.termsHash),
          agreedTermsFile,
        })),
      });
      return report.outcome === "failed";
    };

    const statesAnAgreedHalf = (terms: LinkageTerms | undefined): boolean =>
      terms === undefined ||
      terms === localTerms ||
      terms === filledLocalTerms ||
      terms === partnerTerms;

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
            expect(failed).toBe(
              !(
                fromThisExchange &&
                statesAnAgreedHalf(named) &&
                statesAnAgreedHalf(carried)
              ),
            );
            if (!failed) passes += 1;
          }
      }
    // Two spellings of this party's half in the file, each beside four
    // configurations and four receipts from this exchange.
    expect(passes).toBe(32);
  });

  test("with no file, the hash is verified only for the agreed pair and unchecked only without a partner's half", async () => {
    const { record, keys } = await buildExchangeRecord(inputs);
    const changed = { ...localTerms, date: "2025-02-02" };
    const statusWith = async (named: LinkageTerms, carried: LinkageTerms) =>
      (
        await verifyExchangeRecord(record, keys, {
          ...(await verificationTerms({
            namedLocalTerms: named,
            receipt: receiptHolding(carried, record.termsHash),
          })),
        })
      ).termsHash;
    expect(await statusWith(localTerms, partnerTerms)).toBe("verified");
    expect(await statusWith(localTerms, localTerms)).toBe("not-checked");
    expect(await statusWith(changed, partnerTerms)).toBe("mismatch");
    expect(await statusWith(changed, localTerms)).toBe("mismatch");
    expect(await statusWith(localTerms, otherPartnerTerms)).toBe("mismatch");
    expect(await statusWith(localTerms, changed)).toBe("mismatch");
  });

  // With identical terms, your own copy of the receipt and the partner's hold
  // equal documents.
  test.each<[string, LinkageTerms["payload"], string]>([
    ["nothing changed", localTerms.payload, "verified"],
    [
      "the receive list a run filled in",
      { ...localTerms.payload, receive: [{ name: "dose" }] },
      "verified",
    ],
    [
      "a receive list set to another column",
      { ...localTerms.payload, receive: [{ name: "other" }] },
      "mismatch",
    ],
    [
      "an empty receive list",
      { ...localTerms.payload, receive: [] },
      "mismatch",
    ],
  ])(
    "identical terms, no file, and a configuration with %s",
    async (_name, payload, expected) => {
      const theirs = structuredClone(localTerms);
      const { record, keys } = await buildExchangeRecord({
        ...inputs,
        partnerTerms: theirs,
        partnerPayloadReceived: { columns: ["dose"], rows: [["5mg"]] },
      });
      for (const [copy, carried] of [
        ["your own copy", theirs],
        ["the partner's copy", localTerms],
      ] as const) {
        const report = await verifyExchangeRecord(record, keys, {
          ...(await verificationTerms({
            namedLocalTerms: { ...localTerms, payload },
            receipt: receiptHolding(carried, record.termsHash),
          })),
        });
        expect(report.termsHash, copy).toBe(expected);
      }
    },
  );

  test("a matching file adds nothing to the report", async () => {
    const { record, keys } = await buildExchangeRecord(inputs);
    const report = await verifyExchangeRecord(record, keys, {
      ...(await verificationTerms({
        receipt: receiptHolding(partnerTerms),
        agreedTermsFile: file(),
      })),
    });
    expect(report.termsHash).toBe("verified");
    expect(report).not.toHaveProperty("agreedTermsDifferences");
    expect(report.outcome).not.toBe("failed");
  });
});
