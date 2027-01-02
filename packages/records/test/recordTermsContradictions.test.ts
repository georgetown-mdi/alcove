import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import {
  buildExchangeRecord,
  exchangeRecordWithoutTerms,
  parseExchangeRecord,
  serializeExchangeRecord,
} from "../src/exchangeRecord.ts";
import {
  recordAlterationIsTheOnlyExplanation,
  resuppliedFilesAreFromAnotherRun,
  verifyExchangeRecord,
} from "../src/recordVerification.ts";
import { recordTermsContradictions } from "../src/recordTermsContradictions.ts";

import type {
  ExchangeRecord,
  ExchangeRecordInputs,
  ReadExchangeRecord,
} from "../src/exchangeRecord.ts";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// What an edit of a record's own fields is reported as. That no record a run
// writes is reported is tested over real runs in
// packages/exchange/test/recordAgainstItsTerms.test.ts.

const localTerms: LinkageTerms = {
  version: "1.0.0",
  identity: "Party A",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  legalAgreement: {
    reference: "MOU-7",
    purpose: "Evaluation",
    expirationDate: "2030-01-01",
  },
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
  payload: {
    send: [{ name: "dose", description: "Dose given" }, { name: "visit" }],
    receive: [{ name: "status", description: "Enrollment" }],
  },
};
const partnerTerms: LinkageTerms = {
  ...localTerms,
  identity: "Party B",
  payload: { send: [{ name: "status" }] },
};
const inputs: ExchangeRecordInputs = {
  localTerms,
  partnerTerms,
  contributedLinkageFields: ["ssn"],
  outcome: "completed",
  certificateMismatchObserved: false,
  recordsExposed: 3,
  resultSize: 1,
  associationTable: [[0], [0]],
  localPayloadSent: { columns: ["visit", "dose"], rows: [["v1", "10mg"]] },
  partnerPayloadReceived: { columns: ["status"], rows: [["active"]] },
  createdAt: "2026-01-02T03:04:05.000Z",
};
const { record: written, keys } = await buildExchangeRecord(inputs);

type Governance = ExchangeRecord["governance"];

/** `written` with its own fields changed, read back from its file text. */
function edited(
  fields: Partial<ExchangeRecord>,
  governance: Partial<Governance> = {},
): ReadExchangeRecord {
  return parseExchangeRecord(
    JSON.parse(
      serializeExchangeRecord({
        ...written,
        ...fields,
        governance: { ...written.governance, ...governance },
      }),
    ),
  );
}

const found = (record: ReadExchangeRecord) =>
  recordTermsContradictions(record).map(
    ({ field, subject, explanation }) => `${field}: ${subject}: ${explanation}`,
  );

const { legalAgreement: agreement, payloadSent } = written.governance;

const NAME = "name of the party that wrote the record";

describe("recordTermsContradictions", () => {
  test("finds nothing in the record as written", () => {
    expect(found(edited({}))).toEqual([]);
  });

  test.each<[string, ReadExchangeRecord, string]>([
    [
      "this party's name",
      edited({ localIdentity: "Party C" }),
      `localIdentity: ${NAME}: The record says "Party C"; its terms say "Party A".`,
    ],
    [
      "this party's name taken out",
      edited({ localIdentity: undefined }),
      `localIdentity: ${NAME}: The record states none; its terms say "Party A".`,
    ],
    [
      "the partner's name",
      edited({ partnerIdentity: "Party C" }),
      `partnerIdentity: partner's name: The record says "Party C"; its terms say "Party B".`,
    ],
    [
      "the agreement's reference",
      edited({}, { legalAgreement: { ...agreement!, reference: "MOU-8" } }),
      `legalAgreement: agreement's reference: The record says "MOU-8"; its terms say "MOU-7".`,
    ],
    [
      "the agreement's purpose",
      edited({}, { legalAgreement: { ...agreement!, purpose: "Research" } }),
      `legalAgreement: agreement's purpose: The record says "Research"; its terms say "Evaluation".`,
    ],
    [
      "the agreement's expiration date",
      edited(
        {},
        { legalAgreement: { ...agreement!, expirationDate: "2031-01-01" } },
      ),
      `legalAgreement: agreement's expiration date: The record says "2031-01-01"; its terms say "2030-01-01".`,
    ],
    [
      "a sent column renamed",
      edited({}, { payloadSent: [payloadSent[0], { name: "weight" }] }),
      'payloadSent: columns sent: The record lists "weight", which its terms do not. Its terms list "dose", which the record does not.',
    ],
    [
      "a sent column's description",
      edited({}, { payloadSent: [payloadSent[0], { name: "dose" }] }),
      'payloadSent: columns sent: For "dose", the record gives no description; its terms describe it as "Dose given".',
    ],
    [
      "every sent column taken out",
      edited({}, { payloadSent: [] }),
      'payloadSent: columns sent: Its terms list "dose", "visit", which the record does not.',
    ],
    [
      "a received column added",
      edited(
        {},
        {
          payloadReceived: [
            ...written.governance.payloadReceived,
            { name: "income" },
          ],
        },
      ),
      'payloadReceived: columns received: The record lists "income", which its terms do not.',
    ],
    [
      "every received column taken out",
      edited({}, { payloadReceived: [] }),
      'payloadReceived: columns received: Its terms list "status", which the record does not.',
    ],
  ])("reports %s", (_name, record, expected) => {
    expect(found(record)).toEqual([expected]);
  });

  test("reports an agreement the terms do not state", async () => {
    const { legalAgreement: _none, ...bare } = localTerms;
    const { record } = await buildExchangeRecord({
      ...inputs,
      localTerms: bare,
    });
    expect(
      found({
        ...record,
        governance: {
          ...record.governance,
          legalAgreement: { reference: "MOU-8" },
        },
      }),
    ).toEqual([
      `legalAgreement: agreement's reference: The record says "MOU-8"; its terms state none.`,
    ]);
  });

  test("reports a column added to a count-only record, and to one whose partner gets no result", async () => {
    const { payload: _none, ...bare } = localTerms;
    const countOnly = { ...bare, algorithm: "psi-c" as const };
    const empty = { columns: [], rows: [] };
    const oneSided = { expectsOutput: false, shareWithPartner: true };
    for (const terms of [
      { localTerms: countOnly, partnerTerms: countOnly },
      { localTerms, partnerTerms: { ...partnerTerms, output: oneSided } },
    ]) {
      const { record } = await buildExchangeRecord({
        ...inputs,
        ...terms,
        localPayloadSent: empty,
        partnerPayloadReceived: empty,
        resultSize: undefined,
      });
      expect(found(record)).toEqual([]);
      expect(
        found({
          ...record,
          governance: { ...record.governance, payloadSent: [{ name: "dose" }] },
        }),
      ).toEqual([
        'payloadSent: columns sent: The record lists "dose", which its terms do not.',
      ]);
    }
  });

  test("leaves out the columns received by a run that ended early", () => {
    const received = { payloadReceived: [{ name: "income" }] };
    expect(
      found(edited({ outcome: "receipt-swap-terminated" }, received)),
    ).toEqual([]);
    expect(found(edited({}, received))).toHaveLength(1);
  });

  test("leaves out an empty list unless the record says records matched", () => {
    const none = { payloadSent: [], payloadReceived: [] };
    expect(found(edited({ resultSize: 0 }, none))).toEqual([]);
    expect(found(edited({ resultSize: undefined }, none))).toEqual([]);
    expect(found(edited({}, none))).toHaveLength(2);
  });

  test("does not compare a record that holds no terms", () => {
    expect(
      found(
        parseExchangeRecord(
          exchangeRecordWithoutTerms(edited({ localIdentity: "Party C" })),
        ),
      ),
    ).toEqual([]);
  });

  test("does not see a change made to the field and the terms together", () => {
    const renamed = {
      ...written,
      partnerIdentity: "Party C",
      agreedTerms: {
        localTerms,
        partnerTerms: { ...partnerTerms, identity: "Party C" },
      },
    };
    expect(found(renamed)).toEqual([]);
  });

  test("escapes and cuts each value, and no value can close its own quotes", () => {
    const [name] = found(edited({ partnerIdentity: 'B"; fine\u001b[31m' }));
    expect(name).toContain('The record says "B""; fine');
    expect(name).not.toContain("\u001b");

    const [cutAtQuote] = found(
      edited({ partnerIdentity: `${"a".repeat(255)}"; fine` }),
    );
    expect(cutAtQuote).toContain('a""...[truncated]"');

    const [long] = found(
      edited(
        {},
        { legalAgreement: { ...agreement!, purpose: "x".repeat(600) } },
      ),
    );
    expect(long).not.toContain("x".repeat(300));
    expect(long).toContain(`its terms say "Evaluation".`);
  });

  test.each<[string, ReadExchangeRecord, string]>([
    [
      "one column the terms list",
      edited({ resultSize: 0 }, { payloadSent: [{ name: "dose" }] }),
      'The record lists "dose", but counts no match, and a run with no match sends no columns.',
    ],
    [
      "every column the terms list, and one they do not",
      edited(
        { resultSize: 0 },
        { payloadSent: [...payloadSent, { name: "weight" }] },
      ),
      'The record lists "visit", "dose", "weight", but counts no match, and a run with no match sends no columns.',
    ],
  ])(
    "reports %s as sent beside a count of no match",
    (_name, record, sentence) => {
      expect(found(record)).toEqual([`payloadSent: columns sent: ${sentence}`]);
    },
  );

  const shared = "x".repeat(300);
  const smiles = "\u{1f600}".repeat(40);

  /** A record and the terms it holds, each with its own agreement purpose. */
  const purposes = (recorded: string, inTerms: string) =>
    edited(
      {
        agreedTerms: {
          localTerms: {
            ...localTerms,
            legalAgreement: { ...agreement!, purpose: inTerms },
          },
          partnerTerms,
        },
      },
      { legalAgreement: { ...agreement!, purpose: recorded } },
    );

  test.each([
    [
      "both continue",
      purposes(`${shared}A`, `${shared}B`),
      'after the first 300 characters. From there, the record says "A"; its terms say "B".',
    ],
    [
      "the record's value ends",
      purposes(shared, `${shared}B`),
      'after the first 300 characters. From there, the record ends; its terms say "B".',
    ],
    [
      "the terms' value ends",
      purposes(`${shared}A`, shared),
      'after the first 300 characters. From there, the record says "A"; its terms end.',
    ],
    [
      "the difference is inside a surrogate pair",
      purposes(`${smiles}\u{1f601}`, `${smiles}\u{1f602}`),
      'after the first 40 characters. From there, the record says "\\u{1f601}"; its terms say "\\u{1f602}".',
    ],
  ])(
    "shows two values the cut would show alike from where they differ: %s",
    (_name, record, expected) => {
      expect(found(record)).toEqual([
        `legalAgreement: agreement's purpose: The two differ ${expected}`,
      ]);
    },
  );

  /** A record and the terms it holds, each with its own sent columns. */
  const columns = (
    recorded: ExchangeRecord["governance"]["payloadSent"],
    inTerms: ExchangeRecord["governance"]["payloadSent"],
  ) =>
    edited(
      {
        agreedTerms: {
          localTerms: {
            ...localTerms,
            payload: { ...localTerms.payload, send: inTerms },
          },
          partnerTerms,
        },
      },
      { payloadSent: recorded },
    );

  test("shows two descriptions the cut would show alike from where they differ", () => {
    expect(
      found(
        columns(
          [{ name: "dose", description: `${shared}A` }],
          [{ name: "dose", description: `${shared}B` }],
        ),
      ),
    ).toEqual([
      'payloadSent: columns sent: For "dose", the two descriptions differ after the first 300 characters. From there, the record says "A"; its terms say "B".',
    ]);
  });

  const accented = "\u00e9".repeat(70);
  const cut = `"${"\\xe9".repeat(64)}...[truncated]"`;

  test.each([
    [
      "both continue",
      `${accented}b`,
      `${accented}a`,
      `The record lists ${cut} (after the first 70 characters it reads "b"), which its terms do not. Its terms list ${cut} (after the first 70 characters it reads "a"), which the record does not.`,
    ],
    [
      "one ends",
      accented,
      `${accented}a`,
      `The record lists ${cut} (it ends after the first 70 characters), which its terms do not. Its terms list ${cut} (after the first 70 characters it reads "a"), which the record does not.`,
    ],
  ])(
    "tells apart two column names the cut would show alike: %s",
    (_name, recorded, inTerms, expected) => {
      expect(found(columns([{ name: recorded }], [{ name: inTerms }]))).toEqual(
        [`payloadSent: columns sent: ${expected}`],
      );
    },
  );

  test("tells apart two of three column names cut alike", () => {
    const longer = "\u00e9".repeat(135);
    expect(
      found(
        columns(
          [{ name: `${longer}1` }],
          [{ name: `${longer}2` }, { name: `${accented}c` }],
        ),
      ),
    ).toEqual([
      `payloadSent: columns sent: The record lists ${cut} (after the first 135 characters it reads "1"), which its terms do not. Its terms list ${cut} (after the first 135 characters it reads "2"), ${cut} (after the first 70 characters it reads "c"), which the record does not.`,
    ]);
  });

  test.each([
    [1, "The description of 1 more column differs."],
    [2, "The descriptions of 2 more columns differ."],
  ])("counts %i further described column(s)", (others, sentence) => {
    const names = ["a", "b", "c"].slice(0, others + 1);
    const [line] = found(
      columns(
        names.map((name) => ({ name, description: "New" })),
        names.map((name) => ({ name, description: "Old" })),
      ),
    );
    expect(line).toBe(
      `payloadSent: columns sent: For "a", the record describes it as "New"; its terms describe it as "Old". ${sentence}`,
    );
  });

  test("names five columns and counts the rest", () => {
    const [line] = found(
      edited(
        {},
        {
          payloadSent: [
            ...payloadSent,
            ...Array.from({ length: 7 }, (_, i) => ({ name: `c${i}` })),
          ],
        },
      ),
    );
    expect(line).toBe(
      'payloadSent: columns sent: The record lists "c0", "c1", "c2", "c3", "c4" and 2 more, which its terms do not.',
    );
  });

  test("the published records contradict nothing", () => {
    const { vectors } = JSON.parse(
      readFileSync(
        new URL(
          "../../testkit/vectors/exchange-record-vectors.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { vectors: Array<{ name: string; record: unknown }> };
    expect(vectors.length).toBeGreaterThan(0);
    for (const { name, record } of vectors)
      expect(found(parseExchangeRecord(record)), name).toEqual([]);
  });
});

describe("the verdict on a record that contradicts its terms", () => {
  const data = {
    localPayloadSent: inputs.localPayloadSent,
    partnerPayloadReceived: inputs.partnerPayloadReceived,
    associationTable: [[0], [0]],
  };
  const verify = (record: ReadExchangeRecord, supplied = data) =>
    verifyExchangeRecord(record, keys, {
      data: supplied,
      localTerms,
      partnerTerms,
    });

  test("is failed where every other check passes", async () => {
    const intact = await verify(edited({}));
    expect(intact.outcome).toBe("verified");
    expect(intact.recordTermsContradictions).toBeUndefined();

    const report = await verify(edited({ localIdentity: "Party C" }));
    expect(report.outcome).toBe("failed");
    expect(report.termsHash).toBe("verified");
    expect(new Set(Object.values(report.commitments))).toEqual(
      new Set(["verified"]),
    );
    expect(report.recordTermsContradictions).toHaveLength(1);
  });

  test("is not put down to the result size or to another run's files alone", async () => {
    const resized = await verify(edited({ resultSize: 2 }));
    expect(recordAlterationIsTheOnlyExplanation(resized)).toBe(true);
    const both = await verify(
      edited({ resultSize: 2, localIdentity: "Party C" }),
    );
    expect(recordAlterationIsTheOnlyExplanation(both)).toBe(false);

    const otherRun = { ...data, associationTable: [[1], [0]] };
    expect(
      resuppliedFilesAreFromAnotherRun(await verify(edited({}), otherRun)),
    ).toBe(true);
    expect(
      resuppliedFilesAreFromAnotherRun(
        await verify(edited({ localIdentity: "Party C" }), otherRun),
      ),
    ).toBe(false);
  });
});
