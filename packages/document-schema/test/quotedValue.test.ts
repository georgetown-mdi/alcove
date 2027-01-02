import { expect, test } from "vitest";

import { formatVersionBelowNeededIssues } from "../src/formatVersion.ts";
import { messageWithoutValue, repeatsValue } from "../src/quotedValue.ts";

test.each([
  ["text", "it says pasted here", "pasted"],
  ["text with spaces around it", "it says pasted here", " pasted "],
  ["a number", "version 98765, made by", 98765],
  ["a list entry", "it says pasted here", ["other", "pasted"]],
  ["a mapping's key", 'Keys "pasted" and', [{ pasted: 1 }]],
  ["a mapping's value", "it says pasted here", { a: { b: "pasted" } }],
])("%s repeated in a message is found", (_label, text, value) => {
  expect(repeatsValue(text, value)).toBe(true);
});

test.each([
  ["text it does not hold", "pasted"],
  ["a word too short to tell", "the"],
  ["true", true],
  ["nothing", undefined],
])("%s is not found", (_label, value) => {
  expect(repeatsValue("set the other setting: true or undefined", value)).toBe(
    false,
  );
});

test("a list that holds itself is searched once", () => {
  const list: unknown[] = ["pasted"];
  list.unshift(list, { list });
  expect(repeatsValue("it says pasted here", list)).toBe(true);
  expect(repeatsValue("it says nothing", list)).toBe(false);
});

test("a long chain of nested lists is searched to its end", () => {
  let chain: unknown = "pasted";
  for (let depth = 0; depth < 100_000; depth++) chain = [chain];
  expect(repeatsValue("it says pasted here", chain)).toBe(true);
  expect(repeatsValue("it says nothing", chain)).toBe(false);
});

test("a version below what a field needs is refused without naming it", () => {
  const [issue] = formatVersionBelowNeededIssues(
    "The exchange file",
    "format_version",
    { field: 1 },
    3,
    { current: 9, features: [{ name: "field", path: ["field"], version: 7 }] },
  );
  expect(issue.message).toContain("declares format version 3,");
  expect(messageWithoutValue(issue)).toBe(
    'The exchange file declares an earlier format version, but its field "field" ' +
      "needs version 7. Set format_version to 7, or remove the field.",
  );
});
