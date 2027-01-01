import { describe, expect, test } from "vitest";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import {
  BUILT_IN_CLEANING_TYPES,
  dateOfBirthSteps,
  getDefaultStandardization,
} from "../src/builtInStandardization.ts";
import {
  cleaningChangeUnder,
  cleaningKeptUnder,
  fieldsCleanedAsAnotherType,
} from "../src/cleaningUnderTerms.ts";

type Field = LinkageTerms["linkageFields"][number];
type FieldType = Field["type"];

const termsOver = (fields: Record<string, FieldType>): LinkageTerms => ({
  version: "1.0.0",
  identity: "Agency A",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: Object.entries(fields).map(
    ([name, type]) => ({ name, type }) as Field,
  ),
  linkageKeys: [
    {
      name: "KEY",
      elements: Object.keys(fields).map((field) => ({ field })),
    },
  ],
});

const column = (name: string, type: FieldType): Metadata[number] => ({
  name,
  type,
  role: "linkage",
  isPayload: false,
});

const entry = (output: string): Standardization[number] => ({
  output,
  input: `${output} column`,
  steps: [{ function: "to_upper_case" }],
});

describe("the entries that stay under changed terms", () => {
  const before = termsOver({ a: "ssn", b: "city", c: "state" });
  const cleaning = ["c", "a", "b", "x"].map(entry);

  test("are those whose field keeps its name and type", () => {
    const after = termsOver({ c: "state", a: "ssn4", x: "county" });
    expect(cleaningKeptUnder(cleaning, before, after)).toEqual([entry("c")]);
  });

  test("the others are replaced where the metadata has a column for the field, and else removed", () => {
    const after = termsOver({ c: "state", a: "ssn4", x: "county" });
    const change = cleaningChangeUnder(
      { metadata: [column("id", "ssn4")], standardization: cleaning },
      before,
      after,
    );
    const [replacement] = getDefaultStandardization(
      [column("id", "ssn4")],
      after,
    );
    expect(change).toEqual({
      entries: [
        { field: "a", type: "ssn4", hadField: true, replacement },
        { field: "b", type: undefined, hadField: true },
        { field: "x", type: "county", hadField: false },
      ],
      standardization: [entry("c"), replacement],
    });
  });

  test("a block left with no entry is absent, and not empty", () => {
    const change = cleaningChangeUnder(
      { standardization: [entry("a")] },
      before,
      termsOver({ b: "city" }),
    );
    expect(change?.entries).toHaveLength(1);
    expect(change?.standardization).toBeUndefined();
  });

  test("no change where every entry stays, or the configuration states no cleaning", () => {
    const after = termsOver({ a: "ssn", b: "city", c: "state", d: "ssn4" });
    const standardization = ["a", "b"].map(entry);
    for (const configured of [{ standardization }, {}, { standardization: [] }])
      expect(cleaningChangeUnder(configured, before, after)).toBeUndefined();
  });
});

describe("a field cleaned as one of another type", () => {
  const builtIn = (from: FieldType, to: FieldType): Standardization =>
    getDefaultStandardization([column("v", from)], termsOver({ f: to }));

  test.each(BUILT_IN_CLEANING_TYPES.map((type) => ({ type })))(
    "the built-in cleaning for $type is found under each other type, and not its own",
    ({ type }) => {
      const cleaning = builtIn(type, type);
      expect(
        BUILT_IN_CLEANING_TYPES.flatMap((fieldType) =>
          fieldsCleanedAsAnotherType(cleaning, termsOver({ f: fieldType })),
        ),
      ).toEqual(
        BUILT_IN_CLEANING_TYPES.filter((other) => other !== type).map(
          (other) => ({ name: "f", type: other, cleanedAs: type }),
        ),
      );
    },
  );

  test("the last four taken from a full SSN are the last four's own cleaning", () => {
    const cleaning = builtIn("ssn", "ssn4");
    expect(
      fieldsCleanedAsAnotherType(cleaning, termsOver({ f: "ssn4" })),
    ).toEqual([]);
    expect(
      fieldsCleanedAsAnotherType(cleaning, termsOver({ f: "ssn" })),
    ).toEqual([{ name: "f", type: "ssn", cleanedAs: "ssn4" }]);
  });

  test("a date's cleaning is found in any layout", () => {
    const cleaning = [
      { output: "f", input: "v", steps: dateOfBirthSteps("MMDDYYYY") },
    ];
    expect(
      fieldsCleanedAsAnotherType(cleaning, termsOver({ f: "date_of_birth" })),
    ).toEqual([]);
    expect(
      fieldsCleanedAsAnotherType(cleaning, termsOver({ f: "city" })),
    ).toEqual([{ name: "f", type: "city", cleanedAs: "date_of_birth" }]);
  });

  test("a party's own steps, no steps, and a field the terms lack are not", () => {
    expect(
      fieldsCleanedAsAnotherType(
        [entry("f"), { output: "g", input: "g" }, ...builtIn("ssn", "ssn")],
        termsOver({ g: "city" }),
      ),
    ).toEqual([]);
  });
});
