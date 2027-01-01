import { describe, expect, test } from "vitest";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import {
  dateOfBirthSteps,
  defaultStepsForType,
} from "@alcove/standardization/builtInStandardization";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  cleanedAsAnotherTypeWarning,
  cleaningChangeSentences,
  configuredCleaningChange,
} from "../../src/configuredCleaning";

type FieldType = LinkageTerms["linkageFields"][number]["type"];

/** Terms with one linkage key on `types`, each a field and its type. */
const termsOver = (
  types: Record<string, FieldType>,
  date = "2026-01-01",
): LinkageTerms => ({
  version: "1.0.0",
  identity: "Agency A",
  date,
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: Object.entries(types).map(([name, type]) => ({ name, type })),
  linkageKeys: [
    {
      name: "KEY",
      elements: Object.keys(types).map((field) => ({ field })),
    },
  ],
});

const METADATA: Metadata = [
  { name: "born", type: "date_of_birth", role: "linkage", isPayload: false },
];
const SSN: Standardization[number] = {
  output: "id",
  input: "ssn",
  steps: defaultStepsForType("ssn"),
};

const sentences = (
  standardization: Standardization,
  before: LinkageTerms,
  after: LinkageTerms,
) =>
  cleaningChangeSentences(
    configuredCleaningChange(
      { metadata: METADATA, standardization },
      before,
      after,
    ),
  );

test("terms with the same fields and keys change no entry, one for no field included", () => {
  const stray = { ...SSN, output: "stray" };
  expect(
    configuredCleaningChange(
      { metadata: METADATA, standardization: [SSN, stray] },
      termsOver({ id: "ssn" }),
      termsOver({ id: "ssn" }, "2026-02-02"),
    ),
  ).toBeUndefined();
  expect(cleaningChangeSentences(undefined)).toEqual([]);
});

test("a date with no stated layout is read as month first, and the sentence says so", () => {
  expect(
    sentences(
      [SSN],
      termsOver({ id: "ssn" }),
      termsOver({ id: "date_of_birth" }),
    ),
  ).toEqual([
    'Linkage field "id" has another type in the new terms, so its entry in ' +
      "your standardization block is replaced by the built-in cleaning for " +
      'date of birth, from your column "born". Its dates are read as ' +
      '"MM/DD/YYYY". If yours are in another layout, set input_format in ' +
      "that entry.",
  ]);
});

test("the last entry removed takes the block with it, which has its own sentence", () => {
  expect(
    sentences([SSN], termsOver({ id: "ssn" }), termsOver({ city: "city" })),
  ).toEqual([
    'The new terms do not have linkage field "id", so its entry in your ' +
      "standardization block is removed.",
    "Your standardization block then has no entry left and is removed, so " +
      "your next exchange cleans each field with the built-in cleaning for " +
      "its type.",
  ]);
});

test("the warning names each field cleaned as another type, and only those", () => {
  const config = sanitizeForDisplay("alcove.yaml");
  const terms = termsOver({ id: "ssn4", born: "date_of_birth" });
  const born = {
    output: "born",
    input: "born",
    steps: dateOfBirthSteps("YYYY-MM-DD"),
  };
  expect(
    cleanedAsAnotherTypeWarning([SSN, born], terms, config)?.split("\n"),
  ).toEqual([
    'The standardization block of alcove.yaml cleans linkage field "id", ' +
      "whose type is SSN (last 4), with the built-in cleaning for SSN.",
    expect.stringMatching(/^If you changed a field's type, give its entry /),
  ]);
  expect(cleanedAsAnotherTypeWarning([born], terms, config)).toBeUndefined();
  expect(cleanedAsAnotherTypeWarning(undefined, terms, config)).toBeUndefined();
});

describe("a value in an entry's sentence that is not shown whole", () => {
  const LONG = "n".repeat(300);
  const KEY_HEADER = "-----BEGIN PRIVATE KEY-----";
  const CUT = "Part of this is not shown here.";
  const ASK = `${CUT} Ask your partner for the rest.`;

  const removed = (field: string): string | undefined =>
    sentences(
      [{ ...SSN, output: field }, SSN],
      termsOver({ [field]: "ssn", id: "ssn" }),
      termsOver({ id: "ssn" }),
    )[0];

  const replaced = (column: string): string | undefined =>
    cleaningChangeSentences(
      configuredCleaningChange(
        {
          metadata: [{ ...METADATA[0]!, name: column }],
          standardization: [SSN],
        },
        termsOver({ id: "ssn" }),
        termsOver({ id: "date_of_birth" }),
      ),
    )[0];

  test.each([
    { name: "over the display length", field: LONG },
    { name: "redacted", field: KEY_HEADER },
  ])(
    "a field name $name is followed by the statement and who to ask",
    ({ field }) => {
      expect(removed(field)).toMatch(
        new RegExp(`is removed\\. ${ASK.replaceAll(".", "\\.")}$`),
      );
      expect(removed(field)).not.toContain(field);
    },
  );

  test("a long name neither set of terms has is stated with no partner to ask", () => {
    const [sentence] = sentences(
      [{ ...SSN, output: LONG }, SSN],
      termsOver({ id: "ssn" }),
      termsOver({ id: "date_of_birth" }),
    );
    expect(sentence).toMatch(
      new RegExp(`is removed\\. ${CUT.replaceAll(".", "\\.")}$`),
    );
  });

  test("a short name has no such statement", () => {
    expect(removed("stray")).toMatch(/is removed\.$/);
    expect(replaced("born")).toMatch(/set input_format in that entry\.$/);
  });

  test.each([
    { name: "over the display length", column: LONG },
    { name: "redacted", column: KEY_HEADER },
  ])(
    "a column of this party's own $name is stated with no partner to ask",
    ({ column }) => {
      expect(replaced(column)).toMatch(
        new RegExp(`in that entry\\. ${CUT.replaceAll(".", "\\.")}$`),
      );
      expect(replaced(column)).not.toContain(column);
    },
  );
});
