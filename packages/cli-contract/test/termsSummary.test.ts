import { describe, expect, it } from "vitest";

import {
  TERMS_SUMMARY_PART_MAX_LENGTH,
  TERMS_SUMMARY_PARTS,
  termsSummaryFromUntrusted,
} from "../src/termsSummary.ts";

const summary = (parts: Record<string, unknown> = {}) => ({
  ...Object.fromEntries(TERMS_SUMMARY_PARTS.map((part) => [part, []])),
  ...parts,
});

describe("termsSummaryFromUntrusted", () => {
  it("takes what the CLI writes as it stands, without escaping it again", () => {
    const stated = summary({
      changed: ['The excluded values change. Added: "caf\\xe9\\u202e \\" x".'],
      other: ["a", "b"],
    });
    expect(termsSummaryFromUntrusted(stated)).toEqual(stated);
  });

  it("keeps the known parts only", () => {
    expect(
      termsSummaryFromUntrusted(summary({ differs: true, more: ["x"] })),
    ).toEqual(summary());
  });

  it.each([
    ["no object", "text"],
    ["a list", [summary()]],
    ["null", null],
    ["a missing part", summary({ sent: undefined })],
    ["a part that is no list", summary({ sent: "x" })],
    ["a sentence that is no text", summary({ sent: [1] })],
    ["an empty sentence", summary({ sent: [""] })],
    ["a control character", summary({ sent: ["a\u001b[31mb"] })],
    ["a line break", summary({ sent: ["a\nb"] })],
    ["a character past ASCII", summary({ sent: ["caf\u00e9"] })],
    [
      "a part over the bound",
      summary({ sent: ["x".repeat(TERMS_SUMMARY_PART_MAX_LENGTH)] }),
    ],
    [
      "a part over the bound by what JSON adds",
      summary({ sent: ["\\".repeat(TERMS_SUMMARY_PART_MAX_LENGTH / 2)] }),
    ],
  ])("takes no part of %s", (_name, value) => {
    expect(termsSummaryFromUntrusted(value)).toBeUndefined();
  });
});
