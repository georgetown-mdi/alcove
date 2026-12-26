import { describe, expect, test } from "vitest";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { StandardizationStep } from "@alcove/linkage-terms/standardizationSchema";

import { unusableStandardizationParts } from "../src/unusableSteps.ts";

const TERMS: Pick<LinkageTerms, "linkageFields"> = {
  linkageFields: [{ name: "ssn", type: "ssn" }],
};

function parts(step: StandardizationStep, output = "ssn") {
  return unusableStandardizationParts(
    [
      { output: "ssn", input: "SSN", steps: [{ function: "trim_whitespace" }] },
      { output, input: "SSN", steps: [step] },
    ],
    TERMS,
  );
}

const NO_DATE = "input_format of this parse_date step matches no date";
const NO_DATE_PART = "output_format of this parse_date step holds no part";
const NO_PATTERN = "is not a regular expression Alcove can run";

describe("a step no run can use is refused at its place", () => {
  test.each<[StandardizationStep, string]>([
    [{ function: "replace_regex", params: { pattern: "[A-" } }, NO_PATTERN],
    [{ function: "filter_regex", params: { pattern: "(?=x)y" } }, NO_PATTERN],
    [{ function: "pad_left", params: { length: -2 } }, "positive integer"],
    [{ function: "phonetic", params: { algorithm: "soundexx" } }, "to soundex"],
    [
      { function: "parse_date", params: { inputFormat: "YYY-MM-DDD" } },
      NO_DATE,
    ],
    [
      { function: "parse_date", params: { inputFormat: "yyyy-mm-dd" } },
      NO_DATE,
    ],
    [{ function: "parse_date", params: { inputFormat: "" } }, NO_DATE],
    [{ function: "parse_date", params: { outputFormat: "" } }, NO_DATE_PART],
    [
      { function: "parse_date", params: { outputFormat: "date" } },
      NO_DATE_PART,
    ],
    [
      { function: "trim_whitespace", params: { fooBar: 1 } },
      "no setting named foo_bar. Remove it: this step takes no settings.",
    ],
    [
      { function: "parse_date", params: { inputFromat: "YYYY-MM-DD" } },
      "the step takes input_format, output_format.",
    ],
  ])("%j", (step, message) => {
    expect(parts(step)).toEqual([
      {
        path: [1, "steps", 0, "params"],
        message: expect.stringContaining(message) as string,
      },
    ]);
  });

  test("an unknown function, and an output naming no field", () => {
    expect(parts({ function: "trim_whitespaces" })).toEqual([
      {
        path: [1, "steps", 0, "function"],
        message: expect.stringContaining('"trim_whitespaces"') as string,
      },
    ]);
    expect(parts({ function: "trim_whitespace" }, "ssnn")).toEqual([
      {
        path: [1, "output"],
        message: expect.stringContaining('"ssnn"') as string,
      },
    ]);
  });
});

const SET_START =
  "Set start to a whole number other than 0: 1 is the first character, -1 the last.";
const SET_LENGTH = "Set length to 1 or more.";
const PAIR = `Its start and length read nothing together. ${SET_LENGTH}`;

test.each<[Record<string, number>, string]>([
  [{ start: 0, length: 3 }, SET_START],
  [{ length: 3 }, SET_START],
  [{ start: 1 }, SET_LENGTH],
  [{ start: 1, length: 0 }, SET_LENGTH],
  [{ start: 0 }, `${SET_START} ${SET_LENGTH}`],
  [{ start: 5, length: -3 }, PAIR],
  [{ start: -1, length: -2 }, PAIR],
])("substring %j names the parameter to change", (params, remedy) => {
  expect(parts({ function: "substring", params })).toEqual([
    {
      path: [1, "steps", 0, "params"],
      message: `this substring step reads nothing from any value. ${remedy}`,
    },
  ]);
});

test.each<StandardizationStep>([
  { function: "parse_date" },
  { function: "parse_date", params: { inputFormat: "M/D/YYYY MM DD" } },
  {
    function: "parse_date",
    params: { inputFormat: "DDMMYY", outputFormat: "YYYY" },
  },
  { function: "substring", params: { start: -4, length: 4 } },
  { function: "substring", params: { start: 1, length: -3 } },
  { function: "replace_regex", params: { pattern: "[^A-Z]" } },
  { function: "phonetic" },
  { function: "pad_left", params: { length: 9, char: "0" } },
])("%j is taken", (step) => {
  expect(parts(step)).toEqual([]);
});
