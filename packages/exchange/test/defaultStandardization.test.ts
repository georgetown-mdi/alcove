import { expect, test, describe } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { buildKeyStrings } from "@alcove/standardization/standardization";

import { prepareForExchange } from "../src/exchange.ts";

import type { ColumnMetadata } from "@alcove/linkage-terms/metadata";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// --- Fixtures ----------------------------------------------------------------

const minimalTerms: LinkageTerms = {
  version: "1.0.0",
  identity: "test",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: false },
  deduplicate: false,
  linkageFields: [
    { name: "ssn", type: "ssn" },
    { name: "ssn4", type: "ssn4" },
    { name: "first_name", type: "first_name" },
    { name: "last_name", type: "last_name" },
    { name: "date_of_birth", type: "date_of_birth" },
    { name: "phone_number", type: "phone_number" },
    { name: "email_address", type: "email_address" },
    { name: "street_number", type: "street_number" },
    { name: "street_name", type: "street_name" },
    { name: "unit", type: "unit" },
    { name: "city", type: "city" },
    { name: "zip_code", type: "zip_code" },
    { name: "state", type: "state" },
    { name: "county", type: "county" },
  ],
  linkageKeys: [
    {
      name: "test",
      elements: [{ field: "ssn" }],
    },
  ],
};

// --- Name pipelines ----------------------------------------------------------

describe("default name pipeline (first_name / last_name)", () => {
  describe("the built-in keys on the full first name", () => {
    const metadata: ColumnMetadata[] = [
      { name: "SSN", type: "ssn", role: "linkage", isPayload: false },
      { name: "FN", type: "first_name", role: "linkage", isPayload: false },
      { name: "LN", type: "last_name", role: "linkage", isPayload: false },
      { name: "DOB", type: "date_of_birth", role: "linkage", isPayload: false },
    ];
    const linkageTerms = getDefaultLinkageTerms("test", metadata);
    const { dataset } = prepareForExchange(
      { metadata, linkageTerms },
      "test",
      [
        { SSN: "512-34-6789", FN: "J.", LN: "Doe", DOB: "01/15/1990" },
        { SSN: "498-76-5432", FN: "Jo", LN: "Roe", DOB: "03/02/1985" },
      ],
      ["SSN", "FN", "LN", "DOB"],
    );
    const ONE_LETTER = 0;
    const TWO_LETTERS = 1;
    // "FN" as a whole token of the catalog notation: not FN1, FN3 or soundex(FN).
    const fullFirstNameKeys = linkageTerms.linkageKeys.filter((key) =>
      /(?<!soundex\()\bFN\b/.test(key.name),
    );
    const initialKeys = linkageTerms.linkageKeys.filter((key) =>
      ["SSN + LN + FN1", "SSN + LN3 + FN1"].includes(key.name),
    );

    test.each([false, true])(
      "a one-letter first name builds none of them (receiver: %j)",
      (isReceiver) => {
        for (const key of fullFirstNameKeys) {
          expect(
            buildKeyStrings(key, dataset, ONE_LETTER, isReceiver),
            key.name,
          ).toBeNull();
        }
      },
    );

    test("a one-letter first name builds both SSN + initial keys", () => {
      for (const key of initialKeys) {
        expect(buildKeyStrings(key, dataset, ONE_LETTER)?.size, key.name).toBe(
          1,
        );
      }
    });

    test.each([false, true])(
      "a two-letter first name builds every one of them and both initial keys (receiver: %j)",
      (isReceiver) => {
        for (const key of [...fullFirstNameKeys, ...initialKeys]) {
          expect(
            buildKeyStrings(key, dataset, TWO_LETTERS, isReceiver),
            key.name,
          ).not.toBeNull();
        }
      },
    );
  });
});

// --- First name beside a listed last name ------------------------------------

describe("default first_name: JOHN or JANE beside the last name DOE", () => {
  const nameMetadata: ColumnMetadata[] = [
    { name: "FN", type: "first_name", role: "linkage", isPayload: false },
    { name: "LN", type: "last_name", role: "linkage", isPayload: false },
  ];
  const nameTerms: LinkageTerms = {
    ...minimalTerms,
    linkageFields: [
      { name: "first_name", type: "first_name" },
      { name: "last_name", type: "last_name" },
    ],
    linkageKeys: [
      {
        name: "key",
        elements: [{ field: "first_name" }, { field: "last_name" }],
      },
    ],
  };

  test("the prepared exchange applies the rule", () => {
    const { dataset } = prepareForExchange(
      { metadata: nameMetadata, linkageTerms: nameTerms },
      "test",
      [
        { FN: "John", LN: "Doe" },
        { FN: "John", LN: "Smith" },
      ],
      ["FN", "LN"],
    );
    const firstName = dataset.getField("first_name")!;
    expect([firstName.get(0), firstName.get(1)]).toEqual([[], ["JOHN"]]);
  });
});
