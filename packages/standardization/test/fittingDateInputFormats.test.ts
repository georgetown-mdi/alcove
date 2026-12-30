import { expect, test } from "vitest";

import {
  CANDIDATE_DATE_FORMATS,
  fittingDateInputFormats,
  inferDateFormat,
  statedDateInputFormat,
  withDateInputFormat,
} from "../src/date.ts";
import { dateOfBirthSteps } from "../src/builtInStandardization.ts";

const SCREENED = dateOfBirthSteps("MM/DD/YYYY");

test("under the built-in steps, the first fitting layout is the inferred one", () => {
  for (const values of [
    ["12/31/1965"],
    ["1965-12-31", "", "n/a"],
    ["01/02/1965"],
    ["12311965", "1021965"],
    ["31/12/1965", "12/31/1965"],
    [],
  ])
    expect(fittingDateInputFormats(SCREENED, values)[0]).toBe(
      inferDateFormat(values),
    );
});

test("layouts that parse equally many values are all given", () => {
  expect(fittingDateInputFormats(SCREENED, ["01/02/1965"])).toEqual([
    "MM/DD/YYYY",
    "DD/MM/YYYY",
  ]);
});

test("of layouts that read every value as the same date, the stated one is given, or else the first", () => {
  const same = ["05/05/1965", "", "n/a"];
  expect(fittingDateInputFormats(SCREENED, same)).toEqual(["MM/DD/YYYY"]);
  expect(fittingDateInputFormats(dateOfBirthSteps("DD/MM/YYYY"), same)).toEqual(
    ["DD/MM/YYYY"],
  );
  expect(fittingDateInputFormats(dateOfBirthSteps("YYYY-MM-DD"), same)).toEqual(
    ["MM/DD/YYYY"],
  );
});

test("a stated layout that is no candidate is tried too", () => {
  expect(CANDIDATE_DATE_FORMATS).not.toContain("DD.MM.YYYY");
  const steps = dateOfBirthSteps("DD.MM.YYYY");
  expect(fittingDateInputFormats(steps, ["31.12.1965"])).toEqual([
    "DD.MM.YYYY",
  ]);
  expect(fittingDateInputFormats(steps, ["12/31/1965"])).toEqual([
    "MM/DD/YYYY",
  ]);
});

test("steps with no date to parse, or one that cannot be built, fit nothing", () => {
  expect(
    fittingDateInputFormats([{ function: "trim_whitespace" }], ["12/31/1965"]),
  ).toEqual([]);
  expect(
    fittingDateInputFormats(
      [{ function: "pad_left", params: {} }, { function: "parse_date" }],
      ["12/31/1965"],
    ),
  ).toEqual([]);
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
