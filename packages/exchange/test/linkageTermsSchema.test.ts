import { describe, expect, test } from "vitest";

import { validateCompatibility } from "../src/linkageTermsNegotiation.ts";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import {
  parseLinkageTerms,
  safeParseLinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";

const base = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi",
  output: { expectsOutput: true, shareWithPartner: false },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

test("two parties may differ on whether either is named", () => {
  // Consistency on `identity` is "none", and that holds across its absence: a
  // named party and an unnamed one exchange without a compatibility complaint.
  // A mutually satisfiable pair: `base` withholds its own result, which is an
  // output mismatch against itself and would mask what this asserts.
  const mutual = {
    ...base,
    output: { expectsOutput: true, shareWithPartner: true },
  };
  const named = parseLinkageTerms({ ...mutual, identity: "Party A" });
  const { identity: _unnamed, ...withoutIdentity } = mutual;
  const unnamed = parseLinkageTerms(withoutIdentity);
  expect(validateCompatibility(named, unnamed).errors).toEqual([]);
  expect(validateCompatibility(unnamed, named).errors).toEqual([]);
});

// --- Well-formed UTF-16 rule -------------------------------------------------
// Every string in a terms document -- a member value, an array element, and a
// `transform.params` object KEY -- must be well-formed UTF-16. The whole
// document is canonically encoded (the cross-party comparison and the
// agreed-terms hash), and RFC 8785 requires an encoder to terminate on a lone
// surrogate, so a document admitted here would abort the run only after the
// exchange had disclosed. The cases below pin the reach: every free-form
// position refuses by this rule, and the sweep pins that no string position at
// all admits one.

const LONE_HIGH = "\ud800";

test("a lone surrogate is refused before validateCompatibility is reached", () => {
  // The disclosure-relevant ordering. validateCompatibility canonically
  // encodes only the fields it compares, so it returns no error for a lone
  // surrogate in `identity`; the parse is what has to refuse, and it is the
  // step every terms consumer runs first.
  const local = parseLinkageTerms({
    ...base,
    output: { expectsOutput: true, shareWithPartner: true },
  });
  const hostile = { ...local, identity: `Agency${LONE_HIGH}A` };
  expect(safeParseLinkageTerms(hostile).success).toBe(false);
  expect(validateCompatibility(local, hostile).errors).toEqual([]);
});

describe("a rule-set citation", () => {
  const cited = {
    ...base,
    linkage_rule_set: {
      field_set: { name: "baseline-pii", version: "1.0.0" },
      key_set: { name: "example-keys", version: "1.0.0" },
    },
  };

  test("decides nothing between two parties whose rules agree", () => {
    const local = parseLinkageTerms(cited);
    const partner = parseLinkageTerms({
      ...base,
      output: { expectsOutput: false, shareWithPartner: true },
      linkage_rule_set: {
        field_set: { name: "baseline-pii", version: "1.0.0" },
        key_set: { name: "example-keys", version: "2.0.0" },
      },
    });
    expect(validateCompatibility(local, partner).errors).toEqual([]);
    const derived = deriveAcceptedLinkageTerms(local, "Accepting Org");
    expect(Object.keys(derived)).not.toContain("linkageRuleSet");
  });
});
