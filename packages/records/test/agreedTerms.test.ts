import { describe, expect, test } from "vitest";

import {
  MAX_NAME_LENGTH,
  MAX_PAYLOAD_ENTRIES,
  MAX_TEXT_LENGTH,
} from "@alcove/linkage-terms/linkageTermsSchema";
import { AGREED_TERMS_VERSION, parseAgreedTerms } from "../src/agreedTerms.ts";
import {
  buildExchangeRecord,
  computeTermsHash,
  exchangeRecordWithoutTerms,
  parseExchangeRecord,
  serializeExchangeRecord,
} from "../src/exchangeRecord.ts";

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

describe("the agreed terms in the record", () => {
  const readBack = async (built: ExchangeRecordInputs) => {
    const { record } = await buildExchangeRecord(built);
    return parseExchangeRecord(JSON.parse(serializeExchangeRecord(record)));
  };

  test("written and read back, they re-derive the record's hash", async () => {
    const { agreedTerms, termsHash } = await readBack(inputs);
    expect(agreedTerms).toEqual({ localTerms, partnerTerms });
    expect(await computeTermsHash(localTerms, partnerTerms)).toBe(termsHash);
  });

  test("a payload dictionary at every bound is written and read back", async () => {
    // Characters of three bytes, the most one UTF-16 code unit takes.
    const columns = Array.from({ length: MAX_PAYLOAD_ENTRIES }, (_, i) => ({
      name: `${i}`.padEnd(MAX_NAME_LENGTH, "\u6f22"),
      description: "\u6f22".repeat(MAX_TEXT_LENGTH),
    }));
    const payload = { send: columns, receive: columns };
    const largest = await readBack({
      ...inputs,
      localTerms: { ...localTerms, payload },
      partnerTerms: { ...partnerTerms, payload },
    });
    expect(largest.agreedTerms?.localTerms.payload).toEqual(payload);
    expect(largest.agreedTerms?.partnerTerms.payload).toEqual(payload);
  });

  test("terms the reader would refuse stop the build", async () => {
    await expect(
      buildExchangeRecord({
        ...inputs,
        partnerTerms: { ...partnerTerms, date: "not a date" },
      }),
    ).rejects.toThrow();
  });

  test("a record stating the current version without them is refused", async () => {
    const { agreedTerms: _removed, ...record } = await readBack(inputs);
    expect(() => parseExchangeRecord(record)).toThrow(/agreedTerms/);
  });

  test.each([
    ["a member beyond the two halves", { padding: "x" }, /padding/],
    ["a missing half", { partnerTerms: undefined }, /partnerTerms/],
    [
      "a key the terms schema does not read",
      { localTerms: { ...localTerms, note: "x" } },
      /note/,
    ],
    [
      "terms the bounded schema refuses",
      { partnerTerms: { ...partnerTerms, algorithm: "not-an-algorithm" } },
      /algorithm/,
    ],
  ])("%s is refused, not dropped", async (_name, change, named) => {
    const record = await readBack(inputs);
    expect(() =>
      parseExchangeRecord({
        ...record,
        agreedTerms: { ...record.agreedTerms, ...change },
      }),
    ).toThrow(named);
  });

  test("a stored form without them reads back as the record without them", async () => {
    const record = await readBack(inputs);
    const stored = exchangeRecordWithoutTerms(record);
    expect(JSON.stringify(stored)).not.toContain("linkageFields");
    const { agreedTerms: _notStored, ...rest } = record;
    const read = parseExchangeRecord(stored);
    expect(read).toEqual(rest);
    expect(read.agreedTerms).toBeUndefined();
  });
});

describe("the agreed-terms file", () => {
  test("reads the two halves an earlier version wrote", () => {
    const file = { version: AGREED_TERMS_VERSION, localTerms, partnerTerms };
    expect(parseAgreedTerms(JSON.parse(JSON.stringify(file)))).toEqual(file);
  });

  test("an unrecognized version is refused rather than read", () => {
    expect(() =>
      parseAgreedTerms({
        version: "alcove-agreed-terms-file/v0",
        localTerms,
        partnerTerms,
      }),
    ).toThrow();
  });

  test("terms the bounded schema refuses are refused whole", () => {
    expect(() =>
      parseAgreedTerms({
        version: AGREED_TERMS_VERSION,
        localTerms,
        partnerTerms: { ...partnerTerms, algorithm: "not-an-algorithm" },
      }),
    ).toThrow();
  });

  test("a member beyond the three the file holds is refused", () => {
    expect(() =>
      parseAgreedTerms({
        version: AGREED_TERMS_VERSION,
        localTerms,
        partnerTerms,
        padding: "x",
      }),
    ).toThrow(/padding/);
  });

  test("a key the terms schema does not read is refused, not dropped", () => {
    expect(() =>
      parseAgreedTerms({
        version: AGREED_TERMS_VERSION,
        localTerms: { ...localTerms, "note\u001b[31m": "x" },
        partnerTerms,
      }),
    ).toThrow(/unrecognized|not read/i);
  });
});
