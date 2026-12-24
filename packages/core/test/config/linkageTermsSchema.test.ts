import { describe, expect, test } from "vitest";

import { validateCompatibility } from "../../src/linkageTermsNegotiation.ts";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import {
  parseLinkageTerms,
  safeParseLinkageTerms,
  NESTING_DEPTH_MESSAGE,
  MAX_TRANSFORM_PARAM_ENTRIES,
} from "@alcove/linkage-terms/linkageTermsSchema";

import { ExchangeSpecSchema } from "../../src/config/exchangeSpec.ts";
import {
  MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE,
  transformPatternSizeMessage,
} from "@alcove/linkage-terms/transformRegexDialect";
import { STANDARDIZATION_FUNCTION_DESCRIPTORS } from "@alcove/standardization/standardization";

import { MAX_ENCODED_INVITATION_LENGTH } from "../../src/config/invitation.ts";
import { pipelineAlwaysDrops } from "@alcove/standardization/linkageSatisfiability";

import { summarizeInvitation } from "../../src/consent/invitationSummary.ts";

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

// --- substring integer bounds (partner-controlled non-integer hazard) --------
// substring slices by numeric `start` / `length`; a non-integer bound never
// slices as intended (the factory drops it to an all-null fn, silently excluding
// every row). The refine rejects a present non-integer bound at validation; the
// degenerate windows it does not express are refused by the dead-key grading.

const substringTerms = (params: Record<string, unknown>) => ({
  ...base,
  linkageKeys: [
    {
      name: "SSN",
      elements: [
        { field: "ssn", transform: [{ function: "substring", params }] },
      ],
    },
  ],
});

test("a degenerate substring window validates here and is refused by the dead-pipeline grading", () => {
  // These are not no-op steps: the factory reads no window for any value and
  // nulls every row, exactly as a present non-integer bound does. They pass this
  // shape-level refine because the refusal that reaches all of them -- an absent
  // bound, a `start` of 0, a `length` of 0 -- lives in the dead-key grading,
  // which names the offending key instead of costing the document its parse.
  for (const params of [
    {},
    { start: 3 },
    { length: 5 },
    { start: 0, length: 5 },
    { start: 3, length: 0 },
  ]) {
    const result = safeParseLinkageTerms(substringTerms(params));
    expect(result.success, JSON.stringify(params)).toBe(true);
    if (!result.success) continue;
    expect(
      pipelineAlwaysDrops(result.data.linkageKeys[0].elements[0].transform),
      JSON.stringify(params),
    ).toBe(true);
  }
  // Not vacuous: a window that reads something parses and is not graded dead.
  const live = safeParseLinkageTerms(substringTerms({ start: 3, length: 5 }));
  expect(live.success).toBe(true);
  if (!live.success) return;
  expect(
    pipelineAlwaysDrops(live.data.linkageKeys[0].elements[0].transform),
  ).toBe(false);
});

// --- transform regex pattern-length bound (source sanity pre-filter) --
// The four tier:"regex" functions compile their raw pattern / delimiter under the
// linear-time engine (compiled once per transform array, memoized).
// MAX_TRANSFORM_PATTERN_LENGTH caps the pattern SOURCE length -- a cheap sanity
// pre-filter on parse cost. Pin both edges of the cap.

const regexStepTerms = (fn: string, params: Record<string, unknown>) => ({
  ...base,
  linkageKeys: [
    {
      name: "RX",
      elements: [{ field: "ssn", transform: [{ function: fn, params }] }],
    },
  ],
});

test("the step editor and the terms gate refuse the same oversized pattern", () => {
  // a{n} compiles to n + 2 instructions with no capture group: a{998} weighs
  // exactly the cap, a{999} one over.
  const editor = STANDARDIZATION_FUNCTION_DESCRIPTORS["filter_regex"].params;
  const terms = (pattern: string) =>
    safeParseLinkageTerms(regexStepTerms("filter_regex", { pattern }));
  expect(editor.safeParse({ pattern: "a{998}" }).success).toBe(true);
  expect(terms("a{998}").success).toBe(true);

  const editorOver = editor.safeParse({ pattern: "a{999}" });
  const termsOver = terms("a{999}");
  expect(editorOver.success).toBe(false);
  expect(termsOver.success).toBe(false);
  if (editorOver.success || termsOver.success) return;
  const sizeMessage = transformPatternSizeMessage(
    MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE + 1,
  );
  expect(editorOver.error.issues.map((i) => i.message)).toEqual([sizeMessage]);
  expect(termsOver.error.issues.map((i) => i.message)).toEqual([
    `the regular expression in linkage_keys[0].elements[0].transform[0].params.pattern ${sizeMessage}`,
  ]);
});

// --- transform param content bound (partner-controlled per-row amplification) --
// Every STRING-valued transform param is capped at MAX_TRANSFORM_PARAM_LENGTH by
// the params record's value stage, whatever function reads it. A string param
// sizes what the rest of the element pipeline holds on every row -- a
// replace_regex `replacement` rewrites the operator's own cell into a value of the
// replacement's own size -- so the cap is uniform across params rather than per
// measured amplifier, and rejects at validation before any row runs.

const transformStepTerms = (fn: string, params: Record<string, unknown>) => ({
  ...base,
  linkageKeys: [
    {
      name: "PARAM",
      elements: [{ field: "ssn", transform: [{ function: fn, params }] }],
    },
  ],
});

// The widest all-wrong list a token at the decode cap can hold. base64url
// encodes 3 bytes as 4 characters, so the JSON body's budget is three quarters
// of MAX_ENCODED_INVITATION_LENGTH; measured off the document rather than
// assumed, so the case follows the cap if it moves.
function wrongEntriesFittingAToken(): number {
  let count = 0;
  for (;;) {
    const next = count + 1000;
    const document = transformStepTerms("null_if", {
      values: Array.from({ length: next }, () => 0),
    });
    if (
      Math.ceil((JSON.stringify(document).length * 4) / 3) >
      MAX_ENCODED_INVITATION_LENGTH
    )
      return count;
    count = next;
  }
}

test("a token-sized list of wrong entries is refused with a bounded issue count", () => {
  // A safe parse contracts to RETURN failure. Zod accumulates one issue per
  // addIssue and spreads that array up through each nested frame, so an issue
  // per wrong entry costs heap in proportion to the list and overflows the call
  // stack past roughly 130,000 issues -- a throw out of safeParse rather than a
  // failure. The count of issues is bounded by the params the step declares
  // instead: one for the entry count, one naming the first entry that is not
  // text.
  const count = wrongEntriesFittingAToken();
  expect(count).toBeGreaterThan(MAX_TRANSFORM_PARAM_ENTRIES);
  const document = transformStepTerms("null_if", {
    values: Array.from({ length: count }, () => 0),
  });
  let result: ReturnType<typeof safeParseLinkageTerms> | undefined;
  expect(() => {
    result = safeParseLinkageTerms(document);
  }).not.toThrow();
  expect(result?.success).toBe(false);
  if (!result || result.success) return;
  expect(result.error.issues.map((i) => i.path.join("."))).toEqual([
    "linkageKeys.0.elements.0.transform.0.params.values",
    "linkageKeys.0.elements.0.transform.0.params.values.0",
  ]);
});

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

/** `base` with a `transform.params` value nested `levels` deep. The param value
 * is typed `z.unknown()`, so the arbitrary JSON under it reaches the schema
 * whole and the well-formedness walk is the only thing that recurses through
 * it. */
const deepParamsTerms = (levels: number) => {
  let deepValue: unknown = { leaf: 1 };
  for (let i = 0; i < levels; i++) deepValue = { nested: deepValue };
  return {
    ...base,
    linkageKeys: [
      {
        name: "SSN",
        elements: [
          {
            field: "ssn",
            transform: [{ function: "trim", params: { deep: deepValue } }],
          },
        ],
      },
    ],
  };
};

test("a bare consumer of the schema inherits that bound", () => {
  // ExchangeSpecSchema embeds LinkageTermsSchema directly, so the same value
  // arriving inside a spec is refused the same way.
  let result: ReturnType<typeof ExchangeSpecSchema.safeParse> | undefined;
  expect(() => {
    result = ExchangeSpecSchema.safeParse({
      connection: {
        channel: "sftp",
        server: { host: "sftp.example.org", username: "alcove" },
      },
      linkageTerms: deepParamsTerms(20_000),
    });
  }).not.toThrow();
  expect(result?.success).toBe(false);
  expect(
    result?.success === false
      ? result.error.issues.map((issue) => issue.message)
      : [],
  ).toContain(NESTING_DEPTH_MESSAGE);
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
