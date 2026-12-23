import { expect, test } from "vitest";

import { REGEX_STEP_PATTERN_PARAM } from "@alcove/linkage-terms/transformRegexDialect";
import { STANDARDIZATION_FUNCTION_DESCRIPTORS } from "../../src/standardization.ts";

// --- Parity with the regex-tier descriptors ----------------------------------

test("REGEX_STEP_PATTERN_PARAM matches exactly the regex-tier function descriptors", () => {
  const regexTierNames = Object.values(STANDARDIZATION_FUNCTION_DESCRIPTORS)
    .filter((d) => d.tier === "regex")
    .map((d) => d.name)
    .sort();
  expect(Object.keys(REGEX_STEP_PATTERN_PARAM).sort()).toEqual(regexTierNames);

  // Each mapped param name is a real (camelCase) param of that function's
  // descriptor, so the gate reads the param the factory actually compiles.
  for (const [fn, param] of Object.entries(REGEX_STEP_PATTERN_PARAM)) {
    const descriptor = STANDARDIZATION_FUNCTION_DESCRIPTORS[fn];
    expect(descriptor).toBeDefined();
    expect(Object.keys(descriptor.params.shape)).toContain(param);
  }
});
