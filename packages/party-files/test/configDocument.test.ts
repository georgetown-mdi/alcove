import { expect, test } from "vitest";

import { safeParseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import {
  PEM_MAPPING_KEY,
  pemBodyPartsIn,
} from "@alcove/untrusted-text/testing/pemMappingKey";

import {
  describeConfigSchemaError,
  schemaIssueLocation,
} from "../src/configDocument.ts";

test("a refusal of two spellings under a private-key mapping key redacts the key", () => {
  const parsed = safeParseExchangeSpec({
    [PEM_MAPPING_KEY]: { a_b: 1, aB: 2 },
  });
  expect(parsed.success).toBe(false);
  const message = describeConfigSchemaError(parsed.error);
  expect(message).toContain("[redacted private key]: ");
  expect(pemBodyPartsIn(message)).toEqual([]);
});

test.each(["camelized", "as-written"] as const)(
  "a %s issue path redacts a segment that holds private key material",
  (keys) => {
    const { path } = schemaIssueLocation(
      { path: ["connection", PEM_MAPPING_KEY, "maxWait"], message: "bad" },
      keys,
    );
    expect(path).toEqual([
      "connection",
      "[redacted private key]",
      keys === "camelized" ? "max_wait" : "maxWait",
    ]);
  },
);
