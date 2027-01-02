import { describe, expect, test } from "vitest";

import {
  LINKAGE_STRATEGY_LABEL,
  LINKAGE_STRATEGY_OPTION_COPY,
  MATCHING_METHOD_LABELS,
  MATCHING_METHOD_WITH_VALUE,
  linkageStrategyWithValue,
} from "../src/termsSettingLabels.ts";

describe("the names of the terms' settings", () => {
  test("how keys are tried, and its two ways", () => {
    expect(LINKAGE_STRATEGY_LABEL).toBe("How keys are tried");
    expect(LINKAGE_STRATEGY_OPTION_COPY.cascade.label).toBe(
      "One key at a time",
    );
    expect(LINKAGE_STRATEGY_OPTION_COPY["single-pass"].label).toBe(
      "All keys at once",
    );
  });

  test("the two matching methods", () => {
    expect(MATCHING_METHOD_LABELS).toEqual({
      psi: "Reveal the matched identifiers (standard)",
      "psi-c": "Count only",
    });
  });

  test("the command line's names hold the value a file states", () => {
    expect(linkageStrategyWithValue("cascade")).toBe(
      "One key at a time (cascade)",
    );
    expect(linkageStrategyWithValue("single-pass")).toBe(
      "All keys at once (single-pass)",
    );
    expect(MATCHING_METHOD_WITH_VALUE).toEqual({
      psi: "psi",
      "psi-c": "Count only (psi-c)",
    });
  });
});
