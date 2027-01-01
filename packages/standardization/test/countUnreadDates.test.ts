import { expect, test } from "vitest";

import { dateOfBirthSteps } from "../src/builtInStandardization.ts";
import { countUnreadDates } from "../src/date.ts";

const US = dateOfBirthSteps("MM/DD/YYYY");

test("counts every value that is no date in the layout, and no blank one", () => {
  const values = [
    "01/25/1980",
    " 02/03/1975 ",
    "1980-01-25",
    "13/01/1980",
    "unknown",
    "",
    "  ",
  ];
  expect(countUnreadDates(US, values)).toEqual({
    layout: "MM/DD/YYYY",
    values: 5,
    unread: 3,
  });
});

test("a date a later step drops was read", () => {
  // The default cleaning drops a year before 1900 and a placeholder date.
  expect(countUnreadDates(US, ["01/01/1900", "05/05/1850"])).toMatchObject({
    values: 2,
    unread: 0,
  });
});

test("a value an earlier step drops is not counted", () => {
  const steps = [
    { function: "null_if" as const, params: { value: "unknown" } },
    ...US,
  ];
  expect(countUnreadDates(steps, ["unknown", "n/a", "01/25/1980"])).toEqual({
    layout: "MM/DD/YYYY",
    values: 2,
    unread: 1,
  });
});

test("counts past the values the layout is inferred from", () => {
  const values = [
    ...Array.from({ length: 1500 }, () => "01/25/1980"),
    "unknown",
  ];
  expect(countUnreadDates(US, values)).toMatchObject({
    values: 1501,
    unread: 1,
  });
});

test("is undefined where no step parses a date", () => {
  expect(
    countUnreadDates([{ function: "trim_whitespace" }], ["unknown"]),
  ).toBeUndefined();
});
