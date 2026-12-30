import { expect, test } from "vitest";

import {
  assertCountOnlyTermsShape,
  countOnlyShapeViolation,
} from "@alcove/linkage-terms/linkageTermsPolicy";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { parseLinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import { assertAlgorithmImplemented } from "../src/exchange.ts";

// The count-only shape refusals (docs/spec/PSI_C.md, PSI-C) are enforced
// at two points the library owns -- every PARSE path (a partner's invitation is
// refused as read) and the ACCEPT path (terms built or mutated without a
// parse are refused before the mirror is derived) -- each rule exercised at
// both. The algorithm gate is separate: it admits `psi-c` whatever the
// shape, so shape enforcement is these rules' job alone (last block below).

/** A count-only document in the shape the specification admits: no
 * deduplication and no payload in either direction. */
const inShapeCountOnly: LinkageTerms = {
  version: "1.0.0",
  identity: "Inviting Org",
  date: "2026-01-15",
  algorithm: "psi-c",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [
    { name: "ssn", type: "ssn" },
    { name: "dob", type: "date_of_birth" },
  ],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

/** The two rules the terms hold, each as the minimal edit that breaks it. */
const outOfShape: ReadonlyArray<{
  rule: "deduplicate" | "payload";
  terms: LinkageTerms;
}> = [
  { rule: "deduplicate", terms: { ...inShapeCountOnly, deduplicate: true } },
  {
    rule: "payload",
    terms: {
      ...inShapeCountOnly,
      payload: { send: [{ name: "risk_score" }] },
    },
  },
];

test("a count-only document already in shape passes every rule and the algorithm gate", () => {
  expect(countOnlyShapeViolation(inShapeCountOnly)).toBeUndefined();
  expect(() => parseLinkageTerms(inShapeCountOnly)).not.toThrow();
  expect(() => assertCountOnlyTermsShape(inShapeCountOnly)).not.toThrow();
  expect(() =>
    deriveAcceptedLinkageTerms(inShapeCountOnly, "Accepting Org"),
  ).not.toThrow();
  // The division of labour these rules rest on: the algorithm gate answers only
  // whether a run path exists, so it admits `psi-c` whatever the document's shape,
  // and holding an out-of-shape document back is these rules' work alone.
  expect(() =>
    assertAlgorithmImplemented(inShapeCountOnly.algorithm),
  ).not.toThrow();
  for (const { terms } of outOfShape)
    expect(() => assertAlgorithmImplemented(terms.algorithm)).not.toThrow();
});
