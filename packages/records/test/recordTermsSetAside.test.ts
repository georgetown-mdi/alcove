import { describe, expect, test } from "vitest";

import { TERMS_SET_ASIDE } from "../src/agreedTerms.ts";
import {
  buildExchangeRecord,
  parseExchangeRecord,
  serializeExchangeRecord,
} from "../src/exchangeRecord.ts";
import { recordTermsSetAsideSentence } from "../src/recordTermsSetAsideText.ts";
import {
  recordTermsDoNotGiveItsHash,
  verifyExchangeRecord,
} from "../src/recordVerification.ts";
import { verificationTerms } from "../src/verificationTerms.ts";

import type { AgreedTerms, AgreedTermsHalf } from "../src/agreedTerms.ts";
import type {
  ExchangeRecord,
  ReadExchangeRecord,
} from "../src/exchangeRecord.ts";
import type { DualSignedRecord } from "../src/signedReceipt.ts";
import type { VerificationTermsSources } from "../src/verificationTerms.ts";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// A record of a real build whose file states a half this build's terms schema
// refuses: every commitment opens, so what keeps the verdict off "verified" is
// the half alone.

const localTerms: LinkageTerms = {
  version: "1.0.0",
  identity: "Party A",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  legalAgreement: { reference: "MOU-7" },
  linkageFields: [{ name: "id", type: "ssn" }],
  linkageKeys: [
    {
      name: "ID",
      elements: [
        {
          field: "id",
          transform: [
            { function: "split_on", params: { delimiter: "-", index: 0 } },
          ],
        },
      ],
    },
  ],
  payload: { send: [{ name: "dose" }] },
};
const partnerTerms: LinkageTerms = {
  ...localTerms,
  identity: "Party B",
  payload: { send: [{ name: "status" }] },
};
const data = {
  localPayloadSent: { columns: ["dose"], rows: [["10mg"]] },
  partnerPayloadReceived: { columns: ["status"], rows: [["active"]] },
};

const { record: written, keys } = await buildExchangeRecord({
  localTerms,
  partnerTerms,
  contributedLinkageFields: ["id"],
  outcome: "completed",
  certificateMismatchObserved: false,
  recordsExposed: 1,
  createdAt: "2026-01-02T03:04:05.000Z",
  ...data,
});

/** `terms` as a schema this build's is narrower than would hold them. */
function unread(terms: LinkageTerms): LinkageTerms {
  const text = JSON.stringify(terms);
  const changed = text.replace('"delimiter":"-"', '"delimiter":"-*"');
  expect(changed).not.toBe(text);
  return JSON.parse(changed) as LinkageTerms;
}

const HALVES: AgreedTermsHalf[][] = [
  ["localTerms"],
  ["partnerTerms"],
  ["localTerms", "partnerTerms"],
];

/** The record file with the named halves unread, as either party holds it, and
 * then `edit` applied. */
function read(
  halves: readonly AgreedTermsHalf[],
  edit: (record: ExchangeRecord) => void = () => {},
): ReadExchangeRecord {
  const file = JSON.parse(serializeExchangeRecord(written)) as ExchangeRecord &
    Required<Pick<ExchangeRecord, "agreedTerms">>;
  for (const half of halves)
    file.agreedTerms[half] = unread(file.agreedTerms[half]);
  edit(file);
  return parseExchangeRecord(file);
}

/** The same documents from the partner's side. */
const exchanged = (record: ReadExchangeRecord): ReadExchangeRecord => ({
  ...record,
  localIdentity: record.partnerIdentity,
  partnerIdentity: record.localIdentity,
  governance: {
    ...record.governance,
    payloadSent: record.governance.payloadReceived,
    payloadReceived: record.governance.payloadSent,
  },
  ...(record.agreedTerms !== undefined
    ? {
        agreedTerms: {
          localTerms: record.agreedTerms.partnerTerms,
          partnerTerms: record.agreedTerms.localTerms,
        },
      }
    : {}),
});

// Only the receipt's signed hash and unsigned envelope are read here; its
// signatures are the signed-receipt verifier's.
const receiptHolding = (terms: LinkageTerms): DualSignedRecord =>
  ({
    content: { termsHash: written.termsHash },
    partnerTerms: terms,
  }) as unknown as DualSignedRecord;

const named = { namedLocalTerms: localTerms };
const ownReceipt = { receipt: receiptHolding(partnerTerms) };
const partnersReceipt = { receipt: receiptHolding(localTerms) };

const verify = async (
  record: ReadExchangeRecord,
  sources: Omit<VerificationTermsSources, "record"> = {},
) =>
  verifyExchangeRecord(record, keys, {
    ...(await verificationTerms({ ...sources, record })),
    data,
  });

test("the record as written verifies, so each case below is the half's doing", async () => {
  expect((await verify(read([]))).outcome).toBe("verified");
  expect((await verify(read([]))).recordTermsSetAside).toBeUndefined();
});

describe("a record with a half this build cannot read", () => {
  test.each(HALVES.map((halves) => [halves]))(
    "%j: the half is named, the rest is checked, and nothing passes",
    async (halves) => {
      const report = await verify(read(halves));
      expect(report).toEqual({
        outcome: "incomplete",
        termsHash: "not-checked",
        commitments: {
          localPayloadSent: "verified",
          partnerPayloadReceived: "verified",
        },
        recordTermsSetAside: halves,
      });
      expect(recordTermsDoNotGiveItsHash(true, report)).toBe(false);
    },
  );

  test.each<[AgreedTermsHalf[], Omit<VerificationTermsSources, "record">]>([
    [["localTerms"], named],
    [["partnerTerms"], ownReceipt],
    [["localTerms", "partnerTerms"], { ...named, ...ownReceipt }],
    [["localTerms"], { ...named, ...ownReceipt }],
    [["partnerTerms"], { ...named, ...ownReceipt }],
  ])(
    "%j supplied by another source: the hash re-derives and the verdict stays incomplete",
    async (halves, sources) => {
      const report = await verify(read(halves), sources);
      expect(report.termsHash).toBe("verified");
      expect(report.agreedTermsDifferences).toBeUndefined();
      expect(report.outcome).toBe("incomplete");
      expect(report.recordTermsSetAside).toEqual(halves);
    },
  );

  test("no record no one changed fails, whichever party's record and receipt are in hand", async () => {
    for (const halves of HALVES)
      for (const record of [read(halves), exchanged(read(halves))])
        for (const sources of [
          {},
          named,
          ownReceipt,
          partnersReceipt,
          { ...named, ...ownReceipt },
          { ...named, ...partnersReceipt },
        ]) {
          const terms = await verificationTerms({ ...sources, record });
          const { termsHash, outcome } = await verifyExchangeRecord(
            record,
            keys,
            terms,
          );
          expect({ halves, termsHash, outcome }).toEqual({
            halves,
            termsHash:
              terms.localTerms !== undefined && terms.partnerTerms !== undefined
                ? "verified"
                : "not-checked",
            outcome: "incomplete",
          });
        }
  });
});

describe("a change to a record with a half set aside", () => {
  test.each(HALVES.map((halves) => [halves]))(
    "%j: a changed agreed-terms hash fails beside the sources of the halves",
    async (halves) => {
      const record = read(halves, (file) => {
        file.termsHash = "b3RoZXItaGFzaA";
      });
      const report = await verify(record, { ...named, ...ownReceipt });
      expect(report.termsHash).toBe("mismatch");
      expect(report.outcome).toBe("failed");
      // Its own terms were not all read, so they are not what missed the hash.
      expect(recordTermsDoNotGiveItsHash(true, report)).toBe(false);
    },
  );

  const changedDate = (terms: LinkageTerms) => ({
    ...terms,
    date: "2020-02-02",
  });

  test.each<[AgreedTermsHalf, Omit<VerificationTermsSources, "record">]>([
    ["localTerms", ownReceipt],
    ["localTerms", { ...named, ...ownReceipt }],
    ["partnerTerms", named],
    ["partnerTerms", { ...named, ...ownReceipt }],
  ])(
    "a changed %s this build reads fails beside the other half's source",
    async (half, sources) => {
      const other = half === "localTerms" ? "partnerTerms" : "localTerms";
      const report = await verify(
        read([other], (file) => {
          const terms = file.agreedTerms as AgreedTerms;
          terms[half] = changedDate(terms[half]);
        }),
        sources,
      );
      expect(report.outcome).toBe("failed");
    },
  );

  test.each<[string, AgreedTermsHalf, (file: ExchangeRecord) => void]>([
    [
      "localIdentity",
      "partnerTerms",
      (file) => (file.localIdentity = "Party C"),
    ],
    [
      "legalAgreement",
      "partnerTerms",
      (file) => (file.governance.legalAgreement = { reference: "MOU-8" }),
    ],
    [
      "partnerIdentity",
      "localTerms",
      (file) => (file.partnerIdentity = "Party C"),
    ],
  ])(
    "%s is compared with the half that was read when %s was not",
    async (field, unreadHalf, edit) => {
      const report = await verify(read([unreadHalf], edit));
      expect(report.outcome).toBe("failed");
      expect(report.recordTermsContradictions).toMatchObject([{ field }]);
    },
  );

  test("a field only the unread half gives is not compared, and nothing passes", async () => {
    for (const [half, edit] of [
      ["localTerms", (file) => (file.localIdentity = "Party C")],
      ["partnerTerms", (file) => (file.partnerIdentity = "Party C")],
      [
        "partnerTerms",
        (file) => (file.governance.payloadReceived = [{ name: "income" }]),
      ],
    ] as Array<[AgreedTermsHalf, (file: ExchangeRecord) => void]>) {
      const record = read([half], edit);
      const report = await verifyExchangeRecord(record, keys, {
        ...(await verificationTerms({ ...named, ...ownReceipt, record })),
      });
      expect(report.recordTermsContradictions).toBeUndefined();
      expect(report.outcome).toBe("incomplete");
    }
  });

  test("columns sent beside a count of no match fail with neither half read", async () => {
    const report = await verify(
      read(["localTerms", "partnerTerms"], (file) => (file.resultSize = 0)),
    );
    expect(report.recordTermsContradictions).toMatchObject([
      { field: "payloadSent" },
    ]);
    expect(report.outcome).toBe("failed");
  });
});

test("the marker is text no terms document can be read as", () => {
  expect(read(["localTerms"]).agreedTerms?.localTerms).toBe(TERMS_SET_ASIDE);
  const record = parseExchangeRecord({
    ...written,
    agreedTerms: { localTerms: TERMS_SET_ASIDE, partnerTerms },
  });
  expect(record.agreedTerms?.localTerms).toBe(TERMS_SET_ASIDE);
});

test("each sentence says whose terms were not read and what to do", () => {
  expect(recordTermsSetAsideSentence(undefined)).toBeUndefined();
  expect(recordTermsSetAsideSentence([])).toBeUndefined();
  const next =
    "Another version of Alcove may have written them, or they were changed. " +
    "Check the record with the version of Alcove that wrote it.";
  expect(HALVES.map((halves) => recordTermsSetAsideSentence(halves))).toEqual([
    "This version of Alcove cannot read the terms of the party that wrote " +
      "the record, so that party's name, the agreement and the columns the " +
      `record states were not compared with them. ${next}`,
    "This version of Alcove cannot read the partner's terms in the record, " +
      "so the partner's name and the columns the record states were not " +
      `compared with them. ${next}`,
    "This version of Alcove cannot read either party's terms in the record, " +
      "so the names, the agreement and the columns the record states were " +
      `not compared with them. ${next}`,
  ]);
});
