import { describe, expect, test } from "vitest";

import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { summarizeInvitation } from "../src/invitationSummary.ts";
import { missingFieldConditionStatement } from "../src/consentFacts.ts";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

const CONTACT_RULES = [
  "LN + FN + PHONE",
  "PHONE + soundex(LN) + FN",
  "FN + PHONE",
  "LN + FN + EMAIL",
  "EMAIL + soundex(LN) + FN",
];

const DATED_COLUMNS = ["first_name", "last_name", "dob", "phone", "email"];

const termsFor = (columns: string[]): LinkageTerms =>
  getDefaultLinkageTerms("Party", inferMetadata(columns, []));

describe("the built-in contact rules without a date of birth", () => {
  test("are each named once in the terms review, with what a match tells the receiver", () => {
    const summary = summarizeInvitation({
      linkageTerms: termsFor(DATED_COLUMNS),
    });
    const statement = missingFieldConditionStatement("date of birth", "psi");
    expect(statement).toMatch(/which of the two records had none/);
    expect(statement).toContain(
      "Your partner also learns how many of your records not yet matched " +
        "have no valid date of birth.",
    );
    for (const rule of CONTACT_RULES) {
      const listed = summary.linkageKeys.filter((key) => key.name === rule);
      expect(listed).toHaveLength(1);
      expect(listed[0].condition).toBe(statement);
    }
    expect(
      summary.linkageKeys
        .filter((key) => key.condition !== undefined)
        .map((key) => key.name),
    ).toStrictEqual(CONTACT_RULES);
  });

  test("share one condition line naming all five, worded for several keys", () => {
    const summary = summarizeInvitation({
      linkageTerms: termsFor(DATED_COLUMNS),
    });
    expect(summary.conditionLines).toStrictEqual([
      {
        keyNames: CONTACT_RULES,
        statement: missingFieldConditionStatement("date of birth", "psi", 5),
      },
    ]);
    expect(summary.conditionLines[0].statement).toBe(
      "Each matches only where one of the two records has no valid date of " +
        "birth. A match through one of these keys tells a party receiving " +
        "the result which of the two records had none. Your partner also " +
        "learns how many of your records not yet matched have no valid date " +
        "of birth.",
    );
  });

  test("are stated on count-only terms with the pairs they match alone", () => {
    const summary = summarizeInvitation({
      linkageTerms: { ...termsFor(DATED_COLUMNS), algorithm: "psi-c" },
    });
    const statement = missingFieldConditionStatement("date of birth", "psi-c");
    expect(statement).toBe(
      "Matches only where one of the two records has no valid date of birth.",
    );
    expect(missingFieldConditionStatement("date of birth", "psi-c", 5)).toBe(
      "Each matches only where one of the two records has no valid date of " +
        "birth.",
    );
    for (const rule of CONTACT_RULES)
      expect(
        summary.linkageKeys.find((key) => key.name === rule)?.condition,
      ).toBe(statement);
    expect(summary.conditionLines).toStrictEqual([
      {
        keyNames: CONTACT_RULES,
        statement: missingFieldConditionStatement("date of birth", "psi-c", 5),
      },
    ]);
    const lines = [
      ...summary.linkageKeys.flatMap((key) => key.condition ?? []),
      ...summary.conditionLines.map((line) => line.statement),
    ];
    for (const line of lines) {
      expect(line).not.toMatch(/tells a party receiving the result/);
      expect(line).not.toMatch(/Your partner also learns/);
    }
  });
});
