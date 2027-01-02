import { expect, test } from "vitest";

import { displayText } from "@alcove/untrusted-text/sanitizeForDisplay";

import { termsChangeRows } from "../src/termsChangeRows.ts";

const SUMMARY = {
  added: [],
  removed: [],
  changed: [],
  sent: [],
  received: [displayText`Received.`],
  results: [],
  other: [displayText`Other.`],
};

test("the parts that stay the same are said in place, last, or not at all", () => {
  const received = { label: "What you receive", values: ["Received."] };
  const other = { label: "Other terms", values: ["Other."] };
  const [matched, sent, results] = [
    "What is matched on",
    "What you send",
    "Who gets the results",
  ].map((label) => ({ label, muted: "No change" }));
  const inPlace = [matched, sent, received, results, other];
  expect(termsChangeRows(SUMMARY)).toEqual(inPlace);
  expect(termsChangeRows(SUMMARY, "in-place")).toEqual(inPlace);
  expect(termsChangeRows(SUMMARY, "last")).toEqual([
    received,
    other,
    matched,
    sent,
    results,
  ]);
  expect(termsChangeRows(SUMMARY, "left-out")).toEqual([received, other]);
});
