import { describe, expect, test } from "vitest";

import { replaceLoneSurrogates } from "../../src/utils/wellFormedString.ts";

describe("replaceLoneSurrogates", () => {
  test.each([
    ["a lone high surrogate", "a\ud800b", "a\ufffdb"],
    ["a trailing lone low surrogate", "c\udc00", "c\ufffd"],
    ["a trailing lone high surrogate", "c\ud800", "c\ufffd"],
    ["a reversed pair", "\udc00\ud800", "\ufffd\ufffd"],
    ["two high surrogates in a row", "\ud800\ud800\udc00", "\ufffd\u{10000}"],
    ["a pair after a lone surrogate", "\udc00\u{1F600}", "\ufffd\u{1F600}"],
  ])("replaces %s with U+FFFD", (_label, value, expected) => {
    expect(replaceLoneSurrogates(value)).toBe(expected);
  });

  test.each([
    "",
    "plain ASCII",
    "\u{1F600}",
    "e\u0301",
    "\ufffd",
    "a\u{10FFFF}b\u{10000}",
  ])("returns the well-formed string %j unchanged", (value) => {
    expect(replaceLoneSurrogates(value)).toBe(value);
  });

  test("agrees with String.prototype.toWellFormed", () => {
    const units = [0x61, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xfffd];
    for (const first of units)
      for (const second of units)
        for (const third of units) {
          const value = String.fromCharCode(first, second, third);
          expect(replaceLoneSurrogates(value)).toBe(
            (value as string & { toWellFormed(): string }).toWellFormed(),
          );
        }
  });
});
