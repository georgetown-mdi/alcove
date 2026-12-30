import { expect, test } from "vitest";

import { parseLinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import { summarizeInvitation } from "../src/invitationSummary.ts";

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

// A denylist entry, a description, and a purpose alongside the identity, so a
// case that varies one field leaves the other three holding real values.
const freeTextTerms = (overrides: {
  identity?: string;
  purpose?: string;
  description?: string;
  exclude?: string;
}) => ({
  ...base,
  identity: overrides.identity ?? "Agency A",
  linkageFields: [
    {
      name: "ssn",
      type: "ssn",
      constraints: { exclude: [overrides.exclude ?? "123456789"] },
    },
  ],
  payload: {
    send: [
      {
        name: "enrollment_date",
        description: overrides.description ?? "Date of enrollment",
      },
    ],
  },
  legalAgreement: {
    reference: "MOU-2025-0042",
    purpose: overrides.purpose ?? "Audit of the State tutoring program",
    expirationDate: "2030-12-31",
  },
});

// --- Party identity private-key rule -----------------------------------------
// A party `identity` holding private-key material is refused where the document
// is decoded, rather than displayed on a consent surface as the redaction marker
// Alcove puts in a key's place. The rule reaches this one field: the other
// free-text values keep the redaction they already had.

// An obviously fake key block written on one line, since the identity refuses a
// line feed before this rule is reached.
const FAKE_KEY_IN_A_LABEL =
  "-----BEGIN OPENSSH PRIVATE KEY----- MIIBytes -----END OPENSSH PRIVATE KEY-----";

test("what the identity refusal removes: a marker the partner declared", () => {
  // The summary is built from terms that never passed a decode, so it still
  // shows what the refusal above keeps off the consent surface: a marker a
  // reader would read as Alcove redacting a key it found.
  const summary = summarizeInvitation({
    linkageTerms: {
      ...parseLinkageTerms(base),
      identity: FAKE_KEY_IN_A_LABEL,
    },
  });
  expect(String(summary.invitingParty)).toBe("[redacted private key]");
});

test("the private-key rule is the identity field's alone, not the free-text class's", () => {
  const terms = freeTextTerms({
    purpose: FAKE_KEY_IN_A_LABEL,
    description: FAKE_KEY_IN_A_LABEL,
    exclude: FAKE_KEY_IN_A_LABEL,
  });
  expect(() => parseLinkageTerms(terms)).not.toThrow();
  const summary = summarizeInvitation({
    linkageTerms: parseLinkageTerms(terms),
  });
  expect(String(summary.legalAgreement?.purpose)).toBe(
    "[redacted private key]",
  );
});
