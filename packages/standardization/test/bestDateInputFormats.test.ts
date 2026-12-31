import { expect, test } from "vitest";

import {
  bestDateInputFormats,
  CANDIDATE_DATE_FORMATS,
  inferDateFormat,
  statedDateInputFormat,
  withDateInputFormat,
} from "../src/date.ts";
import { dateOfBirthSteps } from "../src/builtInStandardization.ts";

const SCREENED = dateOfBirthSteps("MM/DD/YYYY");

test("under the built-in steps, the first is the inferred layout", () => {
  for (const values of [
    ["12/31/1965"],
    ["1965-12-31", "", "n/a"],
    ["01/02/1965"],
    ["12311965", "1021965"],
    ["31/12/1965", "12/31/1965"],
    [],
  ])
    expect(bestDateInputFormats(SCREENED, values).at(0)).toBe(
      inferDateFormat(values),
    );
});

test("the stated layout comes first where it parses as many values as any other, a candidate or not", () => {
  expect(CANDIDATE_DATE_FORMATS).not.toContain("DD.MM.YYYY");
  for (const [stated, value, best] of [
    ["DD/MM/YYYY", "01/02/1965", "DD/MM/YYYY"],
    ["YYYY-MM-DD", "01/02/1965", "MM/DD/YYYY"],
    ["DD.MM.YYYY", "31.12.1965", "DD.MM.YYYY"],
    ["DD.MM.YYYY", "12/31/1965", "MM/DD/YYYY"],
  ])
    expect(bestDateInputFormats(dateOfBirthSteps(stated), [value]).at(0)).toBe(
      best,
    );
});

test("every layout that parses as many is given, one passed in included", () => {
  expect(bestDateInputFormats(SCREENED, ["01/02/1965"])).toEqual([
    "MM/DD/YYYY",
    "DD/MM/YYYY",
  ]);
  expect(
    bestDateInputFormats(SCREENED, ["31.12.1965"], ["DD.MM.YYYY"]),
  ).toEqual(["DD.MM.YYYY"]);
});

test("there is none for steps with no date to parse, or one that cannot be built", () => {
  for (const steps of [
    [{ function: "trim_whitespace" as const }],
    [
      { function: "pad_left" as const, params: {} },
      { function: "parse_date" as const },
    ],
  ])
    expect(bestDateInputFormats(steps, ["12/31/1965"])).toEqual([]);
});

test("a layout is changed in the first parse_date alone, and the built-in padding with it", () => {
  expect(statedDateInputFormat([{ function: "parse_date" }])).toBe(
    "MM/DD/YYYY",
  );
  expect(withDateInputFormat(SCREENED, "MMDDYYYY")).toEqual(
    dateOfBirthSteps("MMDDYYYY"),
  );
  expect(withDateInputFormat(dateOfBirthSteps("MMDDYYYY"), "YYYYMMDD")).toEqual(
    dateOfBirthSteps("YYYYMMDD"),
  );
  const own = [
    { function: "to_upper_case" as const },
    { function: "parse_date" as const, params: { outputFormat: "YYYY" } },
    { function: "parse_date" as const, params: { inputFormat: "YYYY" } },
  ];
  expect(withDateInputFormat(own, "YYYY-MM-DD")).toEqual([
    own[0],
    {
      function: "parse_date",
      params: { outputFormat: "YYYY", inputFormat: "YYYY-MM-DD" },
    },
    own[2],
  ]);
});
