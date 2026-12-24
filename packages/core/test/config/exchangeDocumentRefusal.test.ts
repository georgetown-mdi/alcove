import { expect, test } from "vitest";

import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  allowedValueSentences,
  refusedDocumentFields,
} from "../../src/config/exchangeDocumentRefusal.ts";
import { safeParseExchangeSpec } from "../../src/config/exchangeSpec.ts";
import {
  PEM_MAPPING_KEY,
  pemBodyPartsIn,
} from "../../src/testing/pemMappingKey.ts";

function refusedFieldsOf(document: unknown): Array<string> {
  const parsed = safeParseExchangeSpec(document);
  if (parsed.success) throw new Error("the document was not refused");
  return refusedDocumentFields(parsed.error, document);
}

test("a field under a private-key mapping key is named with the key redacted", () => {
  const fields = refusedFieldsOf({ [PEM_MAPPING_KEY]: { a_b: 1, aB: 2 } });
  expect(fields).toEqual([
    "[redacted private key].a_b",
    "[redacted private key].aB",
  ]);
});

test("a private-key mapping key the schema does not name is redacted", () => {
  const fields = refusedFieldsOf({
    [PEM_MAPPING_KEY]: 1,
    linkage_terms: snakeizeKeys(getDefaultLinkageTerms("Test Party")),
    connection: { channel: "filedrop", path: "/rendezvous" },
  });
  expect(fields).toEqual(["[redacted private key]"]);
  expect(pemBodyPartsIn(fields.join(", "))).toEqual([]);
});

test("a setting with a fixed set of values is refused with the values, never the file's", () => {
  const parsed = safeParseExchangeSpec({
    linkage_terms: snakeizeKeys(getDefaultLinkageTerms("Test Party")),
    connection: { channel: "filedrop", path: "/rendezvous" },
    signing: { mode: "SECRETMODE" },
  });
  if (parsed.success) throw new Error("the document was not refused");
  expect(allowedValueSentences(parsed.error)).toEqual([
    "Set signing.mode to none or certificate.",
  ]);
});
