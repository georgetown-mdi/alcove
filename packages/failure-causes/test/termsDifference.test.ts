import { expect, test } from "vitest";

import {
  QUICK_EXCHANGE_UNKNOWN_DIFFERENCE_STEP,
  quickExchangeStep,
  quickExchangeStepLines,
} from "../src/termsDifference.ts";
import type { QuickExchangeDifference } from "../src/termsDifference.ts";

const NOTHING: QuickExchangeDifference = {
  strategy: false,
  ownColumns: [],
  partnerColumns: [],
  other: false,
};

test("every line a quick exchange's step is written in is read back by what it is about", () => {
  const columns = {
    ownColumns: [{ label: "phone number", header: "Alcove found" }],
    partnerColumns: ["email address", "ZIP code", "state"],
  };
  const kindsOf = (difference: Partial<QuickExchangeDifference>) =>
    quickExchangeStepLines(
      quickExchangeStep({ ...NOTHING, ...difference }),
    )?.map(({ kind }) => kind);
  expect(kindsOf({ strategy: true })).toEqual(["strategy", "run-again"]);
  expect(kindsOf(columns)).toEqual(["columns", "columns", "run-again"]);
  expect(kindsOf({ other: true })).toEqual(["other"]);
  const whole = { ...NOTHING, ...columns, strategy: true, other: true };
  expect(quickExchangeStepLines(quickExchangeStep(whole))).toEqual(
    quickExchangeStep(whole)
      .split("\n")
      .map((text, at) => ({
        kind: ["strategy", "columns", "columns", "other"][at],
        text,
      })),
  );
});

test("a step with a line of other words, or one cut short, is read as none", () => {
  const step = quickExchangeStep({ ...NOTHING, strategy: true });
  expect(quickExchangeStepLines("You both pass the same.")).toBeUndefined();
  expect(quickExchangeStepLines(`${step}\nAnd more.`)).toBeUndefined();
  expect(quickExchangeStepLines(step.slice(0, -4))).toBeUndefined();
});

test("the step where a run cannot tell what differs is read as no lines", () => {
  expect(
    quickExchangeStepLines(QUICK_EXCHANGE_UNKNOWN_DIFFERENCE_STEP),
  ).toBeUndefined();
});

test("several columns are listed as a sentence lists them", () => {
  expect(
    quickExchangeStep({
      ...NOTHING,
      ownColumns: [
        { label: "phone number", header: "p" },
        { label: "state", header: "s" },
        { label: "county", header: "c" },
      ],
      partnerColumns: ["email address", "street number", "ZIP code"],
    }),
  ).toBe(
    "Alcove found no phone number, state, or county column in your " +
      'partner\'s file. Remove the columns "p", "s", and "c" from your file.\n' +
      "Alcove found email address, street number, and ZIP code columns in " +
      "your partner's file and none in yours. Ask your partner to remove " +
      "them from their file.\n" +
      "Then you both run the exchange again.",
  );
});
