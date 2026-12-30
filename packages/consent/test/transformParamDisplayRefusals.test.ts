import { describe, expect, test } from "vitest";

import { summarizeInvitation } from "../src/invitationSummary.ts";
import {
  safeParseLinkageTerms,
  safeParseLinkageTermsTheReaderWrote,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  LinkageTerms,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import { safeParseStandardization } from "@alcove/linkage-terms/standardizationSchema";
import {
  MAX_DISPLAYED_PARAMS,
  PRIVATE_KEY_PARAM_MESSAGE,
  TRANSFORM_PARAM_COUNT_MESSAGE,
} from "@alcove/linkage-terms/transformParamDisplay";

// An obviously fake key block, whose BEGIN and END markers are what the
// display's redaction matches.
const FAKE_PRIVATE_KEY = [
  "-----BEGIN OPENSSH PRIVATE KEY-----",
  "MIIByteslookingsecret0123456789ABCDEFabcdef+/wEHEHE",
  "-----END OPENSSH PRIVATE KEY-----",
].join("\n");

// The values a document below declares. A refusal states a fixed literal and
// locates the offending param by its path, so none of these may reach a
// message: an acceptor is shown a decode error as it stands
// (describeDecodeError.ts).
const DECLARED_VALUES = [
  FAKE_PRIVATE_KEY,
  "MIIByteslookingsecret",
  "PARTNER_PLACEHOLDER",
  "partner_value",
];

const termsWithStep = (step: TransformStep): LinkageTerms => ({
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: false },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [
    { name: "SSN", elements: [{ field: "ssn", transform: [step] }] },
  ],
});

const standardizationWithStep = (step: TransformStep) => [
  { output: "ssn", input: "SSN", steps: [step] },
];

/**
 * Every message each of the three decode points raises for a step, or an
 * empty array from a decode point that accepted it.
 */
function refusalsOf(step: TransformStep): {
  partnerTerms: string[];
  ownTerms: string[];
  standardization: string[];
} {
  const messagesOf = (result: {
    success: boolean;
    error?: { issues: Array<{ message: string }> };
  }): string[] =>
    result.success ? [] : (result.error?.issues.map((i) => i.message) ?? []);
  return {
    partnerTerms: messagesOf(safeParseLinkageTerms(termsWithStep(step))),
    ownTerms: messagesOf(
      safeParseLinkageTermsTheReaderWrote(termsWithStep(step)),
    ),
    standardization: messagesOf(
      safeParseStandardization(standardizationWithStep(step)),
    ),
  };
}

function expectRefusedEverywhere(step: TransformStep, message: string): void {
  const refusals = refusalsOf(step);
  for (const [decodePoint, messages] of Object.entries(refusals)) {
    expect(messages, decodePoint).toContain(message);
    for (const declared of DECLARED_VALUES)
      for (const raised of messages)
        expect(raised, decodePoint).not.toContain(declared);
  }
}

function expectAcceptedEverywhere(step: TransformStep): void {
  const refusals = refusalsOf(step);
  for (const [decodePoint, messages] of Object.entries(refusals))
    expect(messages, decodePoint).toEqual([]);
}

/** The params the consent summary paints for a step, in display order. */
function displayedParamsOf(step: TransformStep): string[] {
  const summary = summarizeInvitation({ linkageTerms: termsWithStep(step) });
  return summary.linkageKeys[0].elements[0].transforms[0].params.map(String);
}

describe("a null_if step declaring both value and values", () => {
  const bothDeclared = {
    function: "null_if",
    params: { value: "PARTNER_PLACEHOLDER", values: ["partner_value"] },
  };

  test("would have been displayed as both, where only the list runs", () => {
    // What the refusal removes: a summary painting the single value beside the
    // list, of which `nullIfFactory` applies the list alone.
    expect(displayedParamsOf(bothDeclared)).toEqual([
      "value: PARTNER_PLACEHOLDER",
      'values: ["partner_value"]',
    ]);
  });
});

describe("a transform param holding private key material", () => {
  const keyInValue = {
    function: "coalesce",
    params: { default: FAKE_PRIVATE_KEY },
  };

  test("would have been displayed as the redaction marker", () => {
    // What the refusal removes: a line stating a marker where the step injects
    // the declared literal.
    expect(displayedParamsOf(keyInValue)).toEqual([
      "default: [redacted private key]",
    ]);
  });
});

describe("a transform function name holding private key material", () => {
  // A name-class value refuses a line feed before this rule is reached, so the
  // block is written on one line.
  const FAKE_KEY_IN_A_NAME = FAKE_PRIVATE_KEY.replaceAll("\n", " ");
  const keyInFunctionName = { function: FAKE_KEY_IN_A_NAME };

  test("would have been displayed as the redaction marker", () => {
    const summary = summarizeInvitation({
      linkageTerms: termsWithStep(keyInFunctionName),
    });
    expect(
      String(summary.linkageKeys[0].elements[0].transforms[0].function),
    ).toBe("[redacted private key]");
  });
});

describe("a transform param name holding private key material", () => {
  const FAKE_KEY_IN_A_NAME = FAKE_PRIVATE_KEY.replaceAll("\n", " ");
  const keyInParamName = {
    function: "coalesce",
    params: { [FAKE_KEY_IN_A_NAME]: "partner_value" },
  };

  test("would have been displayed with the marker where the name goes", () => {
    // A name reaches the display in the spelling a document writes it, which
    // lower-cases a marker's letters; one holding a marker keeps the spelling
    // it was authored in, so the redaction has a marker to replace.
    expect(displayedParamsOf(keyInParamName)).toEqual([
      "[redacted private key]: partner_value",
    ]);
  });
});

describe("a step declaring more params than are displayed", () => {
  const paramsNumbering = (count: number): Record<string, unknown> =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`p${i}`, `partner_value`]),
    );
  const stepDeclaring = (count: number) => ({
    function: "trim",
    params: paramsNumbering(count),
  });

  test("a step at exactly the cap parses and is displayed whole", () => {
    const atCap = stepDeclaring(MAX_DISPLAYED_PARAMS);
    expectAcceptedEverywhere(atCap);
    const displayed = displayedParamsOf(atCap);
    expect(displayed).toHaveLength(MAX_DISPLAYED_PARAMS);
    expect(displayed.some((line) => line.includes("more"))).toBe(false);
  });

  test("one param past the cap would have been displayed as a count", () => {
    // What the refusal removes: a count line standing for params the run
    // applies in full.
    const displayed = displayedParamsOf(
      stepDeclaring(MAX_DISPLAYED_PARAMS + 1),
    );
    expect(displayed[displayed.length - 1]).toBe("... 1 more");
  });
});

describe("a param declared with an explicit undefined value", () => {
  // No JSON or YAML document holds one, so this is the shape an in-process
  // caller passes; the record schema keeps the key, and the summary paints a
  // row for it. Both sides read one count (`declaredParamEntries`).
  const stepDeclaring = (declared: number) => ({
    function: "trim",
    params: {
      ...Object.fromEntries(
        Array.from({ length: declared - 1 }, (_, i) => [
          `p${i}`,
          "partner_value",
        ]),
      ),
      unset: undefined,
    },
  });

  test("takes a displayed row of its own", () => {
    expect(displayedParamsOf(stepDeclaring(1))).toEqual(["unset: "]);
  });

  test("counts toward the cap at the refusal as at the display", () => {
    const atCap = stepDeclaring(MAX_DISPLAYED_PARAMS);
    expectAcceptedEverywhere(atCap);
    const displayed = displayedParamsOf(atCap);
    expect(displayed).toHaveLength(MAX_DISPLAYED_PARAMS);
    expect(displayed.some((line) => line.includes("more"))).toBe(false);
  });

  test("one param past the cap is refused rather than excluded", () => {
    // What the refusal removes: a count line standing for params the run
    // applies, which an unset key past the cap would otherwise reach.
    const pastCap = stepDeclaring(MAX_DISPLAYED_PARAMS + 1);
    expectRefusedEverywhere(pastCap, TRANSFORM_PARAM_COUNT_MESSAGE);
    const displayed = displayedParamsOf(pastCap);
    expect(displayed[displayed.length - 1]).toBe("... 1 more");
  });
});

describe("a multi-word param name", () => {
  const keyUnderMultiWordName = {
    function: "trim",
    params: { keyMaterial: FAKE_PRIVATE_KEY },
  };

  test("is refused on the line the summary would have shown", () => {
    // The refusal judges the rendered entry, so the name it reads is the one
    // the row states: `key_material`, whichever of the two spellings that
    // camelize alike the document wrote. This refusal's message names no
    // param, the issue path locating the offending text instead.
    expectRefusedEverywhere(keyUnderMultiWordName, PRIVATE_KEY_PARAM_MESSAGE);
    expect(displayedParamsOf(keyUnderMultiWordName)).toEqual([
      "key_material: [redacted private key]",
    ]);
  });
});
