import { expect, test } from "vitest";

import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { SEMANTIC_TYPES } from "@alcove/linkage-terms/semanticType";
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

test("a list of values several settings share is stated once, naming each", () => {
  const column = { role: "linkage", is_payload: false };
  const refusedTypes = (types: Array<string>) => {
    const parsed = safeParseExchangeSpec({
      linkage_terms: snakeizeKeys(getDefaultLinkageTerms("Test Party")),
      connection: { channel: "filedrop", path: "/rendezvous" },
      metadata: types.map((type, index) => ({
        ...column,
        name: `column_${index}`,
        type,
      })),
      signing: { mode: "certificat" },
    });
    if (parsed.success) throw new Error("the document was not refused");
    return allowedValueSentences(parsed.error);
  };
  const types = SEMANTIC_TYPES.join(" or ");
  const signing = "Set signing.mode to none or certificate.";

  expect(refusedTypes(["frist_name", "last_name", "date_of_brith"])).toEqual([
    `Set each of metadata[0].type and metadata[2].type to ${types}.`,
    signing,
  ]);
  expect(refusedTypes(Array<string>(7).fill("frist_name"))).toEqual([
    "Set each of metadata[0].type, metadata[1].type, metadata[2].type, " +
      `metadata[3].type, metadata[4].type, and 2 more to ${types}.`,
    signing,
  ]);
});
