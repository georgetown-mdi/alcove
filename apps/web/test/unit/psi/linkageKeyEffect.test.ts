import { expect, test } from "vitest";

import {
  STANDARDIZATION_FUNCTION_NAMES,
  runPipeline,
} from "@alcove/standardization/standardization";
import {
  describeParamFields,
  descriptorFor,
} from "@alcove/standardization/standardizationStepParams";

import { keyAsRun } from "@psi/linkageKeyEffect";

import type {
  LinkageKey,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { ParamField } from "@alcove/standardization/standardizationStepParams";

const VALUES = [
  "",
  "-",
  "0",
  "12",
  "1234567",
  "a",
  "Ada",
  "Smith-Jones",
  "x y",
  "01/02/1990",
  "13/45/1990",
  "19900102",
];

/** Steps that leave a value as it is, drop one, and empty one. */
const BEFORE: Array<Array<TransformStep>> = [
  [],
  [{ function: "null_if", params: { value: "Ada" } }],
  [{ function: "replace_regex", params: { pattern: "[a-zA-Z]" } }],
];

/** The parameters each function cannot run without. */
const NEEDED: Record<string, Record<string, unknown>> = {
  substring: { start: 1, length: 2 },
  pad_left: { length: 5 },
  split_on: { delimiter: "-" },
  replace_regex: { pattern: "[0-9]" },
  extract_regex: { pattern: "[a-z]+" },
  filter_regex: { pattern: "[a-z]" },
};

/** What `step` makes of every value, or why it does not run. */
const resultsOf = (step: TransformStep): Array<unknown> =>
  BEFORE.flatMap((steps) =>
    VALUES.map((value) => {
      try {
        const result = runPipeline(value, [...steps, step]);
        return result instanceof Set ? [...result] : result;
      } catch (error) {
        return String(error);
      }
    }),
  );

const keyWith = (step: TransformStep): LinkageKey => ({
  name: "k",
  elements: [{ field: "last_name", transform: [step] }],
});

/** The parameter's default, and what its control writes once it is emptied. */
function statedValues({ kind, defaultValue }: ParamField): Array<unknown> {
  const emptied = { string: [""], stringArray: [[]], boolean: [false] };
  return [
    ...new Set([
      ...(defaultValue === undefined ? [] : [defaultValue]),
      ...(kind in emptied ? emptied[kind as keyof typeof emptied] : []),
    ]),
  ];
}

test("a parameter stated as what leaving it out means is the same, and any other is not, as the steps run", () => {
  const same: Array<string> = [];
  const different: Array<string> = [];
  for (const name of STANDARDIZATION_FUNCTION_NAMES)
    for (const field of describeParamFields(descriptorFor(name)!)) {
      const { [field.key]: _, ...others } = NEEDED[name] ?? {};
      const unstated = { function: name, params: others };
      for (const value of statedValues(field)) {
        const stated = {
          function: name,
          params: { ...others, [field.key]: value },
        };
        const about = `${name} ${field.key} ${JSON.stringify(value)}`;
        const alike =
          JSON.stringify(resultsOf(stated)) ===
          JSON.stringify(resultsOf(unstated));
        (alike ? same : different).push(about);
        expect(
          JSON.stringify(keyAsRun(keyWith(stated))) ===
            JSON.stringify(keyAsRun(keyWith(unstated))),
          about,
        ).toBe(alike);
      }
    }
  expect(same.sort()).toEqual(
    [
      'pad_left char "0"',
      'parse_date inputFormat "MM/DD/YYYY"',
      'parse_date outputFormat "YYYYMMDD"',
      'phonetic algorithm "soundex"',
      'replace_regex replacement ""',
      "null_if values []",
      "split_on includeOriginal false",
    ].sort(),
  );
  expect(different.sort()).toEqual([
    'coalesce default ""',
    'extract_regex pattern ""',
    'filter_regex pattern ""',
    'null_if value ""',
    'pad_left char ""',
    'parse_date inputFormat ""',
    'parse_date outputFormat ""',
    'replace_regex pattern ""',
    'split_on delimiter ""',
  ]);
});

test("an empty list to drop beside a single value is not the same as none", () => {
  const single = { function: "null_if", params: { value: "Ada" } };
  const both = { function: "null_if", params: { value: "Ada", values: [] } };
  expect(resultsOf(both)).not.toEqual(resultsOf(single));
  expect(keyAsRun(keyWith(both))).not.toEqual(keyAsRun(keyWith(single)));
});

test("a step of a function this build does not have keeps every parameter", () => {
  const key = keyWith({ function: "constructor", params: { char: "0" } });
  expect(keyAsRun(key)).toEqual(key);
});
