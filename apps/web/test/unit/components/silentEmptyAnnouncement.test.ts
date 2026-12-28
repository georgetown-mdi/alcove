import { describe, expect, test } from "vitest";

import { silentEmptyAnnouncement } from "@components/FieldCoverage";

import type { BlankFieldState } from "@psi/blankColumns";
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
  } = {},
): string {
  return silentEmptyAnnouncement({
    blankStates: new Map(states),
    standardization: overrides.standardization ?? standardization,
    declaredFields: overrides.declaredFields ?? declaredFields,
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
