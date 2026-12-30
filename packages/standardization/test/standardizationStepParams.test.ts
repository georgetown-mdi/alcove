import { describe, expect, test } from "vitest";

import {
  NULL_IF_BOTH_VALUES_REFUSAL,
  declaresBothNullIfValues,
  describeParamFields,
  descriptorFor,
  isStepValid,
  validateParamValue,
} from "../src/standardizationStepParams.ts";
import {
  STANDARDIZATION_FUNCTION_DESCRIPTORS,
  runPipeline,
} from "../src/standardization.ts";
import type { ColumnMetadata } from "@alcove/linkage-terms/metadata";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { MAX_TRANSFORM_PATTERN_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { UnknownStandardizationFunctionError } from "@alcove/errors/errors";
import { getDefaultStandardization } from "../src/builtInStandardization.ts";
import { safeParseStandardization } from "@alcove/linkage-terms/standardizationSchema";

const functionNamesOfTier = (tier: "standard" | "regex") =>
  Object.keys(STANDARDIZATION_FUNCTION_DESCRIPTORS).filter(
    (name) => STANDARDIZATION_FUNCTION_DESCRIPTORS[name].tier === tier,
  );
const standardFunctionNames = functionNamesOfTier("standard");
const regexFunctionNames = functionNamesOfTier("regex");

describe("descriptor-driven typed param fields", () => {
  test("classifies each param into its widget kind from the Zod type", () => {
    const fields = (name: string) =>
      describeParamFields(STANDARDIZATION_FUNCTION_DESCRIPTORS[name]);

    // substring: two numeric inputs.
    const substring = fields("substring");
    expect(substring.map((f) => [f.key, f.kind])).toEqual([
      ["start", "number"],
      ["length", "number"],
    ]);

    // phonetic: a single enum, defaulted to soundex.
    const [algorithm] = fields("phonetic");
    expect(algorithm.kind).toBe("enum");
    expect(algorithm.enumOptions).toEqual(["soundex"]);
    expect(algorithm.defaultValue).toBe("soundex");

    // parse_date: two strings, each holding its declared default.
    const parseDate = fields("parse_date");
    expect(parseDate.map((f) => f.kind)).toEqual(["string", "string"]);
    expect(parseDate.find((f) => f.key === "inputFormat")?.defaultValue).toBe(
      "MM/DD/YYYY",
    );

    // null_if: an optional string and an optional string-array.
    const nullIf = fields("null_if");
    expect(nullIf.find((f) => f.key === "value")).toMatchObject({
      kind: "string",
      optional: true,
    });
    expect(nullIf.find((f) => f.key === "values")).toMatchObject({
      kind: "stringArray",
      optional: true,
    });
  });

  test("a no-param function yields no fields", () => {
    expect(
      describeParamFields(
        STANDARDIZATION_FUNCTION_DESCRIPTORS["squash_spaces"],
      ),
    ).toEqual([]);
  });

  test("every param field has a non-empty plain-language label (standard and expert tiers)", () => {
    for (const name of [...standardFunctionNames, ...regexFunctionNames])
      for (const field of describeParamFields(
        STANDARDIZATION_FUNCTION_DESCRIPTORS[name],
      )) {
        expect(field.label.length).toBeGreaterThan(0);
        // A camelCase key (the raw snake-free runtime key) must be relabeled, not
        // shown verbatim -- e.g. split_on's includeOriginal.
        if (/[A-Z]/.test(field.key)) expect(field.label).not.toBe(field.key);
      }
  });

  test("classifies every authorable descriptor's params into a known widget kind, resolving the deepest wrapper chains", () => {
    // The earlier test samples four descriptors; this proves the Zod unwrapping
    // holds for ALL standard-tier descriptors, so a Zod-internals change cannot
    // silently mis-render a descriptor the sample misses.
    for (const name of standardFunctionNames)
      for (const field of describeParamFields(
        STANDARDIZATION_FUNCTION_DESCRIPTORS[name],
      )) {
        expect(["number", "string", "enum", "stringArray"]).toContain(
          field.kind,
        );
        if (field.kind === "enum")
          expect((field.enumOptions ?? []).length).toBeGreaterThan(0);
      }
    // The two deepest wrapper chains: `pad_left.char` is a refine folded under a
    // default (must show the "0" default as a string), and `coalesce.default` is
    // an optional string (must show as optional, not required).
    const padChar = describeParamFields(
      STANDARDIZATION_FUNCTION_DESCRIPTORS["pad_left"],
    ).find((f) => f.key === "char");
    expect(padChar).toMatchObject({ kind: "string", defaultValue: "0" });
    const coalesceDefault = describeParamFields(
      STANDARDIZATION_FUNCTION_DESCRIPTORS["coalesce"],
    ).find((f) => f.key === "default");
    expect(coalesceDefault).toMatchObject({ kind: "string", optional: true });
  });

  test("classifies the regex-tier params: a pattern as a string, includeOriginal as a boolean switch", () => {
    const splitOn = describeParamFields(
      STANDARDIZATION_FUNCTION_DESCRIPTORS["split_on"],
    );
    // The pattern/delimiter render as a text input (validated against the dialect
    // schema); the new boolean kind drives includeOriginal's switch.
    expect(splitOn.find((f) => f.key === "delimiter")?.kind).toBe("string");
    expect(splitOn.find((f) => f.key === "includeOriginal")).toMatchObject({
      kind: "boolean",
      defaultValue: false,
    });
    // Every expert (regex-tier) descriptor's params resolve to a known widget kind,
    // including the boolean kind, so the editor renders a typed control for each
    // rather than a raw text box.
    for (const name of regexFunctionNames)
      for (const field of describeParamFields(
        STANDARDIZATION_FUNCTION_DESCRIPTORS[name],
      ))
        expect([
          "number",
          "string",
          "enum",
          "stringArray",
          "boolean",
        ]).toContain(field.kind);
  });
});

describe("every reachable pipeline function is descriptor-backed", () => {
  // `isStepValid` refuses a step whose function has no descriptor, so a default
  // pipeline that named an uncatalogued function would block its own launch. The
  // add menu offers only standard-tier descriptors (parity-tested above); pin the
  // other source of steps, the recommended defaults, so such a function is caught
  // here rather than at the gate an operator meets.
  test("every function a default standardization emits has a descriptor", () => {
    const fieldTypes = [
      "first_name",
      "last_name",
      "date_of_birth",
      "ssn",
      "ssn4",
      "phone_number",
      "email_address",
    ] as const;
    const metadata: ColumnMetadata[] = fieldTypes.map((type, i) => ({
      name: `c${i}`,
      type,
      role: "linkage",
      isPayload: false,
    }));
    const terms: LinkageTerms = {
      version: "1.0.0",
      identity: "x",
      date: "2026-01-01",
      algorithm: "psi",
      linkageStrategy: "cascade",
      output: { expectsOutput: true, shareWithPartner: true },
      deduplicate: false,
      linkageFields: fieldTypes.map((type, i) => ({ name: `f${i}`, type })),
      linkageKeys: fieldTypes.map((_, i) => ({
        name: `k${i}`,
        elements: [{ field: `f${i}` }],
      })),
    };
    const functions = new Set(
      getDefaultStandardization(metadata, terms).flatMap((t) =>
        (t.steps ?? []).map((s) => s.function),
      ),
    );
    expect(functions.size).toBeGreaterThan(0);
    for (const name of functions) expect(descriptorFor(name)).toBeDefined();
  });
});

describe("param value validation per the descriptor's declared type", () => {
  const substring = STANDARDIZATION_FUNCTION_DESCRIPTORS["substring"];
  const padLeft = STANDARDIZATION_FUNCTION_DESCRIPTORS["pad_left"];

  test("accepts a value matching the param type", () => {
    expect(validateParamValue(substring, "start", 3).ok).toBe(true);
    expect(validateParamValue(substring, "length", 4).ok).toBe(true);
    expect(validateParamValue(padLeft, "char", "0").ok).toBe(true);
  });

  test("rejects a value the descriptor's type forbids", () => {
    // A fractional start, a zero start (positions are 1-indexed), a non-positive
    // length, and a multi-character fill all fail -- exactly as the factory
    // would.
    expect(validateParamValue(substring, "start", 2.5).ok).toBe(false);
    expect(validateParamValue(substring, "start", 0).ok).toBe(false);
    expect(validateParamValue(substring, "length", 0).ok).toBe(false);
    expect(validateParamValue(padLeft, "char", "ab").ok).toBe(false);
  });

  test("rejects an unknown parameter key", () => {
    expect(validateParamValue(substring, "nope", 1).ok).toBe(false);
  });

  test("rejects an integer beyond the safe range (canonical-encoding hazard)", () => {
    // A transform param is embedded in the cross-party token and canonically
    // encoded; an integer at or beyond 2^53 cannot round-trip reproducibly
    // (canonicalString throws on a non-safe integer), so the descriptor's
    // z.number().int() must reject it before it can be authored. This pins the
    // boundary against a future zod change that could regress it.
    expect(validateParamValue(substring, "start", 2 ** 53).ok).toBe(false);
    expect(validateParamValue(substring, "length", 2 ** 53).ok).toBe(false);
    expect(validateParamValue(padLeft, "length", 2 ** 53).ok).toBe(false);
    // The largest safe integer is still within range, so the bound sits exactly
    // at the safe-integer edge, not below any legitimate value.
    expect(
      validateParamValue(substring, "start", Number.MAX_SAFE_INTEGER).ok,
    ).toBe(true);
  });
});

describe("raw-pattern (regex-tier) param validation through the editor's path", () => {
  const filterRegex = STANDARDIZATION_FUNCTION_DESCRIPTORS["filter_regex"];
  const splitOn = STANDARDIZATION_FUNCTION_DESCRIPTORS["split_on"];

  test("accepts an in-dialect pattern", () => {
    expect(validateParamValue(filterRegex, "pattern", "^\\d{9}$").ok).toBe(
      true,
    );
    expect(validateParamValue(splitOn, "delimiter", "[ ,]").ok).toBe(true);
  });

  test("rejects an out-of-dialect pattern (lookaround / backreference)", () => {
    // Exactly what the linear-time engine cannot compile and the runtime gate
    // rejects -- so the editor refuses a pattern an exchange would refuse.
    expect(validateParamValue(filterRegex, "pattern", "a(?=b)").ok).toBe(false);
    const nested = "(".repeat(251) + ")".repeat(251) + "{0}";
    const refusal = validateParamValue(filterRegex, "pattern", nested);
    expect(refusal.ok).toBe(false);
    expect(refusal.message).toContain("deeply nested groups");
  });

  test("rejects an over-length pattern (the editor compile-cost guard)", () => {
    const overLimit = "a".repeat(MAX_TRANSFORM_PATTERN_LENGTH + 1);
    expect(validateParamValue(filterRegex, "pattern", overLimit).ok).toBe(
      false,
    );
  });
});

describe("raw-pattern authoring is bounded by the linear-time engine", () => {
  test("a pathological RE2-conformant pattern terminates rather than hanging the preview", () => {
    const pattern = "(a+)+$";
    // (a+)+$ is the classic catastrophic-backtracking pattern: on a backtracking
    // engine it hangs on a long non-matching input, freezing the tab the live
    // preview runs on. It is in-dialect (no backreference/lookaround), so the editor
    // accepts it...
    expect(
      validateParamValue(
        STANDARDIZATION_FUNCTION_DESCRIPTORS["filter_regex"],
        "pattern",
        pattern,
      ).ok,
    ).toBe(true);
    // ...and the pipeline compiles it under the linear-time engine, so
    // runPipeline -- the exact function StandardizationPreview runs over the
    // operator's sample -- returns in linear time. The test completing well
    // under the default timeout IS the bound; a backtracking engine would not
    // return here.
    const hostile = "a".repeat(50000) + "!";
    expect(
      runPipeline(hostile, [{ function: "filter_regex", params: { pattern } }]),
    ).toBeNull();
  });
});

describe("isStepValid (the launch gate's basis)", () => {
  test("a fully-specified or no-param step is valid", () => {
    expect(
      isStepValid({ function: "substring", params: { start: 1, length: 3 } }),
    ).toBe(true);
    expect(isStepValid({ function: "to_upper_case" })).toBe(true);
    // null_if's value/values are both optional, so an empty step is valid.
    expect(isStepValid({ function: "null_if" })).toBe(true);
  });

  test("a step missing or clearing a required param is invalid", () => {
    // start is required and absent.
    expect(isStepValid({ function: "substring", params: { length: 3 } })).toBe(
      false,
    );
    // start cleared in the NumberInput stores undefined; an empty string is also
    // rejected (defends the runtime even if a "" ever reaches here).
    expect(
      isStepValid({ function: "substring", params: { start: "", length: 3 } }),
    ).toBe(false);
    // pad_left needs a length; a fresh step (char defaulted, no length) is invalid.
    expect(isStepValid({ function: "pad_left", params: { char: "0" } })).toBe(
      false,
    );
  });

  test("a regex-tier step with valid params is valid (default pipelines and authored expert steps alike)", () => {
    expect(
      isStepValid({
        function: "replace_regex",
        params: { pattern: "[^0-9]", replacement: "" },
      }),
    ).toBe(true);
    expect(
      isStepValid({
        function: "filter_regex",
        params: { pattern: "^\\d{9}$" },
      }),
    ).toBe(true);
  });

  test("gates a regex step on its pattern: a missing pattern is invalid", () => {
    expect(
      isStepValid({ function: "filter_regex", params: { pattern: "^A" } }),
    ).toBe(true);
    expect(isStepValid({ function: "filter_regex" })).toBe(false);
  });

  test("a null_if declaring both value and values is invalid", () => {
    // Each param is well-formed on its own, so only the pair is wrong: it
    // is refused where the document is decoded (the run applies the list and
    // ignores the single value), and an editor grading each param alone would
    // call the step valid and meet that refusal at launch.
    const bothDeclared = {
      function: "null_if",
      params: { value: "UNKNOWN", values: ["UNKNOWN", "N/A"] },
    };
    expect(declaresBothNullIfValues(bothDeclared)).toBe(true);
    expect(isStepValid(bothDeclared)).toBe(false);
    expect(
      safeParseStandardization([
        { output: "ssn", input: "SSN", steps: [bothDeclared] },
      ]).success,
    ).toBe(false);
  });

  test("the refusal names both halves of the pair and the remedy", () => {
    // The copy the step editor renders beside such a step: the remedy is
    // removal, because an emptied text box is `""` and an emptied tag list is
    // `[]`, each of which still declares the param.
    expect(NULL_IF_BOTH_VALUES_REFUSAL).toContain(
      "a single value and a list of values",
    );
    expect(NULL_IF_BOTH_VALUES_REFUSAL).toContain("Remove this step");
  });

  test.each([
    ["the single value", { value: "UNKNOWN" }],
    ["the list", { values: ["UNKNOWN", "N/A"] }],
  ])("a null_if declaring %s alone is valid", (_name, params) => {
    expect(declaresBothNullIfValues({ function: "null_if", params })).toBe(
      false,
    );
    expect(isStepValid({ function: "null_if", params })).toBe(true);
  });

  test("a function the pipeline does not recognize is invalid", () => {
    // The descriptor table is the pipeline's own registry, so a name absent
    // from it is one `compileSteps` throws on -- the whole pipeline, before the
    // first row. Refusing it here is what keeps such a step out of a launched
    // exchange and out of a minted invitation's cleaning.
    expect(isStepValid({ function: "totally_unknown" })).toBe(false);
    expect(descriptorFor("totally_unknown")).toBeUndefined();
    expect(() =>
      runPipeline("VALUE", [{ function: "totally_unknown" }]),
    ).toThrow(UnknownStandardizationFunctionError);
  });
});
