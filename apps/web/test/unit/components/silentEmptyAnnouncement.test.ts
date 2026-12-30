import { describe, expect, test } from "vitest";

import { SSN_STEPS } from "@alcove/standardization/ssnSteps";
import { computeFieldCoverage } from "@alcove/standardization/fieldCoverage";

import { silentEmptyAnnouncement } from "@components/FieldCoverage";

import type { BlankFieldState } from "@psi/blankColumns";
import type { FieldValueCoverage } from "@alcove/standardization/fieldCoverage";
import type { LinkageField } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

const declaredFields: Array<LinkageField> = [
  { name: "first", type: "first_name" },
  { name: "last", type: "last_name" },
  { name: "other_first", type: "first_name" },
];

const standardization: Standardization = [
  { output: "first", input: "FN" },
  { output: "last", input: "LN" },
  { output: "other_first", input: "FN2" },
];

function announce(
  states: Array<[string, BlankFieldState]>,
  overrides: {
    standardization?: Standardization;
    declaredFields?: Array<LinkageField>;
    rates?: ReadonlyMap<string, FieldValueCoverage>;
  } = {},
): string {
  return silentEmptyAnnouncement({
    blankStates: new Map(states),
    standardization: overrides.standardization ?? standardization,
    declaredFields: overrides.declaredFields ?? declaredFields,
    rates: overrides.rates ?? null,
  });
}

describe("silentEmptyAnnouncement", () => {
  test("is empty where no field is blank", () => {
    expect(announce([])).toBe("");
  });

  test.each(["marked", "unused", "condition-only"] as const)(
    "is empty over a blank field that is %s",
    (state) => {
      expect(announce([["first", state]])).toBe("");
    },
  );

  test("names one silent-empty field by its type label, in the singular", () => {
    expect(announce([["first", "stops"]])).toBe(
      "Coverage warning: First name produces no value for any row and cannot match. Check the cleaning steps.",
    );
  });

  test("names several silent-empty fields in standardization order, in the plural", () => {
    expect(
      announce([
        ["last", "stops"],
        ["first", "stops"],
      ]),
    ).toBe(
      "Coverage warning: First name, Last name produce no value for any row and cannot match. Check the cleaning steps.",
    );
  });

  test("de-duplicates fields that share a type label", () => {
    expect(
      announce([
        ["first", "stops"],
        ["other_first", "stops"],
      ]),
    ).toBe(
      "Coverage warning: First name produces no value for any row and cannot match. Check the cleaning steps.",
    );
  });

  test("says what a column of last fours holds, beside a field with no value", () => {
    const given = {
      declaredFields: [
        ...declaredFields,
        { name: "ssn", type: "ssn" as const },
      ],
      standardization: [...standardization, { output: "ssn", input: "SSN" }],
    };
    const rates = new Map(
      computeFieldCoverage(
        [{ SSN: "8924" }],
        [{ output: "ssn", input: "SSN", steps: [...SSN_STEPS] }],
      ).map((rate) => [rate.output, rate]),
    );
    const lastFour =
      "Your Social Security number column holds only the last four digits, so " +
      "the keys that need the full number would find nothing. Check the " +
      "column in your file.";
    expect(announce([["ssn", "stops"]], { ...given, rates })).toBe(
      `Coverage warning: ${lastFour}`,
    );
    expect(
      announce(
        [
          ["ssn", "stops"],
          ["first", "stops"],
        ],
        { ...given, rates },
      ),
    ).toBe(
      "Coverage warning: First name produces no value for any row and cannot " +
        `match. Check the cleaning steps. ${lastFour}`,
    );
  });

  test("never names a field by its name, which can come from the partner", () => {
    const said = announce([["first", "stops"]]);
    expect(said).not.toContain("first,");
    expect(said).not.toContain("Coverage warning: first");
  });

  test("skips a field with no declared type", () => {
    expect(
      announce([["last", "stops"]], {
        declaredFields: [{ name: "first", type: "first_name" }],
      }),
    ).toBe("");
    expect(announce([["first", "stops"]], { declaredFields: [] })).toBe("");
  });

  test("ignores a state for an output the standardization does not list", () => {
    expect(announce([["first", "stops"]], { standardization: [] })).toBe("");
  });
});
