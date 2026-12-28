import { expect, test, describe, vi } from "vitest";

import {
  dateOfBirthParseSteps,
  dateOfBirthSteps,
  getDefaultStandardization,
} from "@alcove/standardization/builtInStandardization";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { SECONDARY_UNIT_DESIGNATORS } from "@alcove/standardization/secondaryUnitDesignators";
import {
  createDateFormatInferrer,
  inferDateFormat,
  inferDateFormatWithCounts,
  columnValues,
  CANDIDATE_DATE_FORMATS,
  INFER_DATE_SCAN_CAP,
} from "@alcove/standardization/date";
import {
  buildKeyStrings,
  buildStandardizedDataset,
  runPipeline,
  titles,
} from "@alcove/standardization/standardization";
import { isStepValid } from "@alcove/standardization/standardizationStepParams";
import { unusableStandardizationParts } from "@alcove/standardization/unusableSteps";
import {
  lastNameColumn,
  personColumns,
} from "@alcove/standardization/personColumns";
import { safeParseStandardization } from "@alcove/linkage-terms/standardizationSchema";
import { prepareForExchange } from "../src/exchange.ts";
import {
  patternConformsToDialect,
  patternWeightedSize,
} from "@alcove/linkage-terms/linearRegex";
import {
  MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE,
  regexStepPatternParam,
} from "@alcove/linkage-terms/transformRegexDialect";
import type { ColumnMetadata } from "@alcove/linkage-terms/metadata";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  Standardization,
  StandardizationStep,
} from "@alcove/linkage-terms/standardizationSchema";
import type { CSVRow } from "@alcove/csv/file";

// --- Fixtures ----------------------------------------------------------------

const minimalTerms: LinkageTerms = {
  version: "1.0.0",
  identity: "test",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: false },
  deduplicate: false,
  linkageFields: [
    { name: "ssn", type: "ssn" },
    { name: "ssn4", type: "ssn4" },
    { name: "first_name", type: "first_name" },
    { name: "last_name", type: "last_name" },
    { name: "date_of_birth", type: "date_of_birth" },
    { name: "phone_number", type: "phone_number" },
    { name: "email_address", type: "email_address" },
    { name: "street_number", type: "street_number" },
    { name: "street_name", type: "street_name" },
    { name: "unit", type: "unit" },
    { name: "city", type: "city" },
    { name: "zip_code", type: "zip_code" },
    { name: "state", type: "state" },
    { name: "county", type: "county" },
  ],
  linkageKeys: [
    {
      name: "test",
      elements: [{ field: "ssn" }],
    },
  ],
};

const fullMetadata: ColumnMetadata[] = [
  { name: "SSN", type: "ssn", role: "linkage", isPayload: false },
  { name: "SSN4", type: "ssn4", role: "linkage", isPayload: false },
  { name: "FIRST_NAME", type: "first_name", role: "linkage", isPayload: false },
  { name: "LAST_NAME", type: "last_name", role: "linkage", isPayload: false },
  { name: "DOB", type: "date_of_birth", role: "linkage", isPayload: false },
  { name: "PHONE", type: "phone_number", role: "linkage", isPayload: false },
  { name: "EMAIL", type: "email_address", role: "linkage", isPayload: false },
  {
    name: "HOUSE_NO",
    type: "street_number",
    role: "linkage",
    isPayload: false,
  },
  { name: "STREET", type: "street_name", role: "linkage", isPayload: false },
  { name: "APT", type: "unit", role: "linkage", isPayload: false },
  { name: "CITY", type: "city", role: "linkage", isPayload: false },
  { name: "ZIP", type: "zip_code", role: "linkage", isPayload: false },
  { name: "STATE", type: "state", role: "linkage", isPayload: false },
  { name: "COUNTY", type: "county", role: "linkage", isPayload: false },
];

// A copy of `steps` whose `null_if` list containing `marker` is replaced by
// `values`, as an operator edits a placeholder list.
function withPlaceholders(
  steps: StandardizationStep[],
  marker: string,
  values: string[],
): StandardizationStep[] {
  const edited = structuredClone(steps);
  const step = edited.find(
    (candidate) =>
      candidate.function === "null_if" &&
      Array.isArray(candidate.params?.values) &&
      candidate.params.values.includes(marker),
  );
  if (step === undefined) throw new Error(`no null_if lists ${marker}`);
  step.params = { values };
  return edited;
}

// --- getDefaultStandardization -----------------------------------------------

describe("getDefaultStandardization — structure", () => {
  test("returns one transformation per matching linkage field", () => {
    const result = getDefaultStandardization(fullMetadata, minimalTerms);
    expect(result).toHaveLength(14);
  });

  test("output names match linkage field names", () => {
    const result = getDefaultStandardization(fullMetadata, minimalTerms);
    const outputs = result.map((t) => t.output);
    expect(outputs).toContain("ssn");
    expect(outputs).toContain("ssn4");
    expect(outputs).toContain("first_name");
    expect(outputs).toContain("last_name");
    expect(outputs).toContain("date_of_birth");
    expect(outputs).toContain("phone_number");
    expect(outputs).toContain("email_address");
    expect(outputs).toContain("street_number");
    expect(outputs).toContain("street_name");
    expect(outputs).toContain("unit");
    expect(outputs).toContain("city");
    expect(outputs).toContain("zip_code");
    expect(outputs).toContain("state");
    expect(outputs).toContain("county");
  });

  test("input names come from metadata column names", () => {
    const result = getDefaultStandardization(fullMetadata, minimalTerms);
    const byOutput = Object.fromEntries(result.map((t) => [t.output, t.input]));
    expect(byOutput["ssn"]).toBe("SSN");
    expect(byOutput["first_name"]).toBe("FIRST_NAME");
    expect(byOutput["last_name"]).toBe("LAST_NAME");
    expect(byOutput["date_of_birth"]).toBe("DOB");
  });

  test("skips linkage fields whose type is absent from metadata", () => {
    const metadata: ColumnMetadata[] = [
      {
        name: "FIRST_NAME",
        type: "first_name",
        role: "linkage",
        isPayload: false,
      },
    ];
    const result = getDefaultStandardization(metadata, minimalTerms);
    expect(result).toHaveLength(1);
    expect(result[0].output).toBe("first_name");
  });

  test("returns empty array when metadata is empty", () => {
    const result = getDefaultStandardization([], minimalTerms);
    expect(result).toHaveLength(0);
  });

  test("metadata that binds no linkage field yields an empty standardization, not a throw", () => {
    // The CLI's `buildDataSpec` relies on totality here: it derives
    // standardization for a partner's terms over whatever columns the
    // operator's CSV has, so an input binding none of those fields must
    // resolve to an empty standardization, not a throw. Pinned as a check
    // so a future throwing step here or in `resolveFieldColumns` trips this
    // test, not a failed acceptance.
    const boundToNothing: ColumnMetadata[] = [
      // Right types, but no column is roled for matching.
      { name: "SSN", type: "ssn", role: "payload", isPayload: true },
      { name: "DOB", type: "date_of_birth", role: "ignored", isPayload: false },
      // Roled for matching, but no linkage field has these types.
      { name: "ID", type: "identifier", role: "linkage", isPayload: false },
      { name: "NOTE", type: "other", role: "linkage", isPayload: false },
    ];
    expect(getDefaultStandardization(boundToNothing, minimalTerms)).toEqual([]);
    expect(getDefaultStandardization([], minimalTerms)).toEqual([]);
  });

  test("skips identifier and other semantic types", () => {
    const terms: LinkageTerms = {
      ...minimalTerms,
      linkageFields: [{ name: "ssn", type: "ssn" }],
    };
    const metadata: ColumnMetadata[] = [
      { name: "SSN", type: "ssn", role: "linkage", isPayload: false },
      { name: "ID", type: "identifier", role: "identifier", isPayload: true },
    ];
    const result = getDefaultStandardization(metadata, terms);
    expect(result).toHaveLength(1);
    expect(result[0].output).toBe("ssn");
  });

  test("uses the linkage field name, not the semantic type, as output", () => {
    const terms: LinkageTerms = {
      ...minimalTerms,
      linkageFields: [{ name: "social_security", type: "ssn" }],
    };
    const result = getDefaultStandardization(
      [{ name: "SSN", type: "ssn", role: "linkage", isPayload: false }],
      terms,
    );
    expect(result[0].output).toBe("social_security");
  });

  test("each field's steps are independent of every other field's and call's", () => {
    const first = getDefaultStandardization(fullMetadata, minimalTerms);
    const steps = (output: string) =>
      first.find((t) => t.output === output)?.steps ?? [];
    const firstNameBefore = structuredClone(steps("first_name"));
    const lastNameBefore = structuredClone(steps("last_name"));
    steps("first_name").push({ function: "to_lower_case" });
    steps("first_name")[0].function = "remove_dashes";
    expect(steps("last_name")).toEqual(lastNameBefore);

    const second = getDefaultStandardization(fullMetadata, minimalTerms);
    expect(second.find((t) => t.output === "first_name")?.steps).toEqual(
      firstNameBefore,
    );
  });

  test("two parties derive identical pipelines, screens included, from the same defaults", () => {
    // The second party names its columns differently, lists them in another
    // order, holds an extra column, and derives ssn4 from its SSN column.
    const partnerMetadata: ColumnMetadata[] = [
      {
        name: "county_name",
        type: "county",
        role: "linkage",
        isPayload: false,
      },
      { name: "Zip5", type: "zip_code", role: "linkage", isPayload: false },
      { name: "St", type: "state", role: "linkage", isPayload: false },
      {
        name: "address",
        type: "street_number",
        role: "linkage",
        isPayload: false,
      },
      { name: "Town", type: "city", role: "linkage", isPayload: false },
      { name: "Suite", type: "unit", role: "linkage", isPayload: false },
      { name: "Road", type: "street_name", role: "linkage", isPayload: false },
      { name: "notes", type: "other", role: "payload", isPayload: true },
      {
        name: "eMail",
        type: "email_address",
        role: "linkage",
        isPayload: false,
      },
      { name: "tel", type: "phone_number", role: "linkage", isPayload: false },
      {
        name: "birth",
        type: "date_of_birth",
        role: "linkage",
        isPayload: false,
      },
      { name: "surname", type: "last_name", role: "linkage", isPayload: false },
      { name: "given", type: "first_name", role: "linkage", isPayload: false },
      { name: "social", type: "ssn", role: "linkage", isPayload: false },
    ];
    const stepsByField = (metadata: ColumnMetadata[]) =>
      new Map(
        getDefaultStandardization(metadata, minimalTerms).map((t) => [
          t.output,
          t.steps,
        ]),
      );
    const ours = stepsByField(fullMetadata);
    const theirs = stepsByField(partnerMetadata);
    expect(ours.size).toBe(minimalTerms.linkageFields.length);
    // The derived ssn4 adds only the SSN placeholder and filler screens: a pad
    // to nine and three steps that drop values and change none they keep.
    const derivedSsn4 = theirs.get("ssn4") ?? [];
    const padAt = derivedSsn4.findIndex(
      (step) => step.function === "pad_left" && step.params?.length === 9,
    );
    expect(padAt).toBeGreaterThan(0);
    expect(
      derivedSsn4.filter((_, index) => index < padAt || index > padAt + 3),
    ).toEqual(ours.get("ssn4"));
    expect(
      derivedSsn4.slice(padAt + 1, padAt + 4).map((s) => s.function),
    ).toEqual(["null_if", "replace_regex", "null_if"]);
    expect(derivedSsn4).toHaveLength((ours.get("ssn4") ?? []).length + 4);
    const withoutSsn4 = (steps: typeof ours) =>
      new Map([...steps].filter(([field]) => field !== "ssn4"));
    expect(withoutSsn4(theirs)).toEqual(withoutSsn4(ours));
    const placeholderLists = [...ours.values()].flatMap((steps) =>
      (steps ?? []).filter(
        (step) =>
          step.function === "null_if" &&
          Array.isArray(step.params?.values) &&
          ["UNKNOWN", "19000101", "222222222", "2222"].some((value) =>
            (step.params!.values as string[]).includes(value),
          ),
      ),
    );
    // first_name, last_name, date_of_birth, ssn, ssn4, street_name, unit and
    // city each hold one.
    expect(placeholderLists).toHaveLength(8);
  });

  test("each transformation has a non-empty steps array", () => {
    const result = getDefaultStandardization(fullMetadata, minimalTerms);
    for (const t of result) {
      expect(t.steps).toBeDefined();
      expect((t.steps ?? []).length).toBeGreaterThan(0);
    }
  });

  test("every raw-pattern step in every default pipeline is in the linear-time dialect and under the size cap", () => {
    // The dialect gate rejects out-of-dialect partner patterns at terms
    // validation; a SHIPPED default that drifted out of dialect would only
    // show up as a remote exchange failing to validate the bundled terms.
    // Pin it here directly (CONTRIBUTING: encode a runtime fact as a check)
    // so a new default the engine cannot compile trips this test, not a
    // counterparty.
    const transformations = getDefaultStandardization(
      fullMetadata,
      minimalTerms,
    );
    const patterns: string[] = [];
    for (const t of transformations) {
      for (const step of t.steps ?? []) {
        const paramKey = regexStepPatternParam(step.function);
        if (paramKey === undefined) continue;
        const raw = step.params?.[paramKey];
        // A default declares every raw pattern as text; the schema refuses an
        // absent or non-text one, so nothing else can reach the engine.
        expect(typeof raw, `${t.output}: ${step.function}`).toBe("string");
        patterns.push(raw as string);
      }
    }
    // Guard: the defaults DO exercise regex steps, so this is not a vacuous pass.
    expect(patterns.length).toBeGreaterThan(0);
    for (const pattern of patterns) {
      expect(patternConformsToDialect(pattern), `pattern: ${pattern}`).toBe(
        true,
      );
      expect(
        patternWeightedSize(pattern),
        `pattern: ${pattern}`,
      ).toBeLessThanOrEqual(MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE);
    }
  });
});

// --- Default chains never emit the empty string ------------------------------

describe('default chains: a blank input yields null, never ""', () => {
  // Assumes default per-type cleaning maps a blank value to null, so a
  // fully-default exchange never emits "" as a key (roundSet.ts
  // removeDuplicatesAndUndefineds drops only undefined). docs/spec/PROTOCOL.md
  // and the CHANGELOG state this as prose; pinned here as a check so a chain
  // that lets a blank fall through does not silently widen default matching.
  // toBeNull also distinguishes the result from "".
  const blanks = ["", " ", "   ", "\t", " \t\n "];
  const transformations = getDefaultStandardization(fullMetadata, minimalTerms);

  // Guard: every default linkage field is exercised, so this is not a vacuous pass.
  test("covers all fourteen default linkage fields", () => {
    expect(transformations).toHaveLength(14);
  });

  for (const t of transformations) {
    test(`${t.output}: every blank input maps to null`, () => {
      for (const blank of blanks) {
        expect(
          runPipeline(blank, t.steps!),
          `input ${JSON.stringify(blank)}`,
        ).toBeNull();
      }
    });
  }

  // A non-blank "junk" cell that CLEANS to empty (separators or punctuation a
  // type strips entirely) is the other half of the "blank/'' cleaned value"
  // case: it never arrives as whitespace but reduces to "" partway through.
  // Every default type drops these characters, so each maps to null for the same
  // reason a literal blank does; pin it so a chain that let a cleaned-empty value
  // survive trips this test.
  const cleansToEmpty = ["---", "...", "!!!", "@@@"];
  for (const t of transformations) {
    test(`${t.output}: a non-blank value that cleans to empty maps to null`, () => {
      for (const junk of cleansToEmpty) {
        expect(
          runPipeline(junk, t.steps!),
          `input ${JSON.stringify(junk)}`,
        ).toBeNull();
      }
    });
  }
});

// --- SSN / SSN4 explicit blank-drop ------------------------------------------

describe("default SSN / SSN4 pipelines: explicit blank-drop before pad_left", () => {
  // SSN/SSN4 pad a cleaned value to a fixed width, so an empty value would
  // pad into an all-zeros placeholder ("000000000" / "0000") unless something
  // drops it first. An explicit `null_if ""` placed BEFORE pad_left drops the
  // empty value as empty regardless of edits to the terminal placeholder
  // list. Pin the step's presence, its position, and that it -- not the
  // placeholder null_if -- handles the blank-drop.
  const cases: Array<{ type: "ssn" | "ssn4"; column: string }> = [
    { type: "ssn", column: "SSN" },
    { type: "ssn4", column: "SSN4" },
  ];

  function stepsFor(type: "ssn" | "ssn4", column: string) {
    const [t] = getDefaultStandardization(
      [{ name: column, type, role: "linkage", isPayload: false }],
      { ...minimalTerms, linkageFields: [{ name: type, type }] },
    );
    return t.steps ?? [];
  }

  for (const { type, column } of cases) {
    test(`${type}: an explicit null_if "" precedes pad_left`, () => {
      const steps = stepsFor(type, column);
      const emptyDropIdx = steps.findIndex(
        (s) => s.function === "null_if" && s.params?.value === "",
      );
      const padIdx = steps.findIndex((s) => s.function === "pad_left");
      expect(emptyDropIdx).toBeGreaterThanOrEqual(0);
      expect(padIdx).toBeGreaterThan(emptyDropIdx);
    });

    test(`${type}: a blank or cleaned-empty value still drops with the placeholder null_if removed`, () => {
      // Prove the explicit empty-drop is critical, not redundant with the
      // terminal placeholder null_if: strip the placeholder step (the null_if
      // listing all-zeros/sequential placeholders via `values`), and a value
      // that is blank ("", "   ") or cleans to empty ("abc", "----" lose every
      // non-digit) must still map to null. Without `null_if ""`, it would pad
      // to an all-zeros value and survive as a matchable key.
      const withoutPlaceholder = stepsFor(type, column).filter(
        (s) => !(s.function === "null_if" && s.params?.values !== undefined),
      );
      for (const input of ["", "   ", "abc", "----"]) {
        expect(
          runPipeline(input, withoutPlaceholder),
          `input ${JSON.stringify(input)}`,
        ).toBeNull();
      }
    });
  }
});

// --- SSN pipeline ------------------------------------------------------------

// Hyphen, non-breaking hyphen, figure dash, en dash, em dash, minus sign.
const UNICODE_DASHES = [
  "\u2010",
  "\u2011",
  "\u2012",
  "\u2013",
  "\u2014",
  "\u2212",
];

describe("default SSN pipeline", () => {
  function run(input: string) {
    const [t] = getDefaultStandardization(
      [{ name: "SSN", type: "ssn", role: "linkage", isPayload: false }],
      {
        ...minimalTerms,
        linkageFields: [{ name: "ssn", type: "ssn" }],
      },
    );
    return runPipeline(input, t.steps!);
  }

  test("strips dashes from dashed format", () => {
    expect(run("287-65-4321")).toBe("287654321");
  });

  test("strips spaces from space-separated format", () => {
    expect(run("287 65 4321")).toBe("287654321");
  });

  // Each would otherwise lose characters and pad to a different SSN.
  test.each([
    ["fullwidth digits", "1234567\uff18\uff19"],
    ["Arabic-Indic digits", "123-45-67\u0668\u0669"],
    ["a group masked with ?", "123-??-8924"],
    ["a group masked with _", "123-__-8924"],
    ["a group masked with bullets", "123-\u2022\u2022-8924"],
    ["a float-formatted number", "78051120.0"],
    ["dots", "287.65.4321"],
    ["parentheses", "(287) 65-4321"],
  ])("drops a value holding %s (%j)", (_label, input) => {
    expect(run(input)).toBeNull();
  });

  test.each(UNICODE_DASHES)(
    "a Unicode dash %j separates the digits as a hyphen does",
    (dash) => {
      expect(run(`287${dash}65${dash}4321`)).toBe(run("287-65-4321"));
      expect(run(`287${dash}65${dash}4321`)).toBe("287654321");
    },
  );

  test("drops a value holding a Unicode dash and a fullwidth digit", () => {
    expect(run("287\u201065\u2010432\uff11")).toBeNull();
  });

  test("trims surrounding whitespace", () => {
    expect(run("  287654321  ")).toBe("287654321");
  });

  test("passes through a bare 9-digit string unchanged", () => {
    expect(run("287654321")).toBe("287654321");
  });

  test("zero-pads an 8-digit SSN missing a leading zero", () => {
    expect(run("23456789")).toBe("023456789");
  });

  test("returns null for more than 9 digits", () => {
    expect(run("1234567890")).toBeNull();
  });

  test("returns null for placeholder value", () => {
    expect(run("123456789")).toBeNull();
  });

  test("zero-pads a 7-digit SSN missing two leading zeros", () => {
    expect(run("1234567")).toBe("001234567");
  });

  test.each(["123456", "8924", "1", "45-6789"])(
    "drops %j, too few digits to be an SSN missing leading zeros",
    (input) => {
      expect(run(input)).toBeNull();
    },
  );

  test.each([
    "***-**-8924",
    "XXX-XX-8924",
    "xxx-xx-8924",
    "###-##-8924",
    "*****8924",
    "XXXXX8924",
    "X78-05-1120",
    "078-05-112*",
  ])("drops the masked value %j", (input) => {
    expect(run(input)).toBeNull();
  });

  test.each(["000-00-8924", "000008924", "000-12-3456", "00008924"])(
    "drops %j, whose area number is 000",
    (input) => {
      expect(run(input)).toBeNull();
    },
  );

  test.each([
    ["001-23-4567", "001234567"],
    ["010-01-0001", "010010001"],
    ["100-10-1000", "100101000"],
  ])("keeps %j, whose area number is not 000", (input, expected) => {
    expect(run(input)).toBe(expected);
  });

  test.each([
    "666-12-3456",
    "900-12-3456",
    "987-65-4321",
    "999-12-3456",
    "123-00-4567",
    "123-45-0000",
  ])("drops %j, whose area, group or serial the SSA never issues", (input) => {
    expect(run(input)).toBeNull();
  });

  test.each([
    ["665-12-3456", "665123456"],
    ["667-12-3456", "667123456"],
    ["656-12-3456", "656123456"],
    ["899-12-3456", "899123456"],
    ["123-01-4567", "123014567"],
    ["123-10-4567", "123104567"],
    ["123-45-0001", "123450001"],
    ["123-45-1000", "123451000"],
  ])(
    "keeps %j, whose area, group and serial are each issued",
    (input, expected) => {
      expect(run(input)).toBe(expected);
    },
  );

  test.each([
    "000000000",
    "111111111",
    "222-22-2222",
    "333333333",
    "444444444",
    "555555555",
    "666666666",
    "777-77-7777",
    "888888888",
    "999999999",
    "123456789",
    "078-05-1120",
    "219-09-9999",
    "111-22-3333",
    "012345678",
    "12345678",
    "234567890",
    "345678901",
    "456789012",
    "567890123",
    "678901234",
    "789012345",
    "890123456",
    "876543210",
    "098765432",
    "109876543",
    "210987654",
    "321098765",
    "432109876",
    "543210987",
    "654321098",
  ])("drops the placeholder %j", (input) => {
    expect(run(input)).toBeNull();
  });

  test("keeps a value one digit away from a placeholder", () => {
    expect(run("078-05-1121")).toBe("078051121");
    expect(run("111-22-3334")).toBe("111223334");
  });

  test("keeps a value of one digit but for one place", () => {
    expect(run("222-22-2223")).toBe("222222223");
  });

  test.each([
    "129-99-9999",
    "199-99-9990",
    "299-99-9999",
    "100-00-0000",
    "120-00-0000",
  ])("drops %j, holding seven or more 9s or 0s in a row", (input) => {
    expect(run(input)).toBeNull();
  });

  test("keeps a value with six 9s in a row", () => {
    expect(run("123-99-9999")).toBe("123999999");
  });
});

// --- ssn4 derived from a full SSN column -------------------------------------

describe("default ssn4 derived from a full SSN column", () => {
  const ssnTerms: LinkageTerms = {
    ...minimalTerms,
    linkageFields: [
      { name: "ssn", type: "ssn" },
      { name: "ssn4", type: "ssn4" },
    ],
  };
  const ssnOnly: ColumnMetadata[] = [
    { name: "SSN", type: "ssn", role: "linkage", isPayload: false },
  ];

  function cleaned(metadata: ColumnMetadata[], input: string) {
    const transformations = getDefaultStandardization(metadata, ssnTerms);
    return Object.fromEntries(
      transformations.map((t) => [t.output, runPipeline(input, t.steps!)]),
    );
  }

  test("derives ssn4 from the SSN column when there is no ssn4 column", () => {
    const result = getDefaultStandardization(ssnOnly, ssnTerms);
    expect(result.map((t) => [t.output, t.input])).toEqual([
      ["ssn", "SSN"],
      ["ssn4", "SSN"],
    ]);
    expect(cleaned(ssnOnly, "287-65-4321")).toEqual({
      ssn: "287654321",
      ssn4: "4321",
    });
  });

  test.each([
    "078-05-1120",
    "111-22-3333",
    "219-09-9999",
    "123-45-6789",
    "333-33-3333",
    "12345678",
    "876543210",
  ])("a placeholder SSN %j supplies neither ssn nor ssn4", (input) => {
    expect(cleaned(ssnOnly, input)).toEqual({ ssn: null, ssn4: null });
  });

  test("an ssn4 column keeps the last four of a placeholder SSN", () => {
    const ssn4Only: ColumnMetadata[] = [
      { name: "LAST4", type: "ssn4", role: "linkage", isPayload: false },
    ];
    expect(cleaned(ssn4Only, "123-45-6789")).toEqual({ ssn4: "6789" });
    expect(cleaned(ssn4Only, "078-05-1120")).toEqual({ ssn4: "1120" });
  });

  test.each(["***-**-8924", "XXX-XX-8924", "xxx-xx-8924", "###-##-8924"])(
    "a masked value %j is dropped from ssn and kept as ssn4",
    (input) => {
      expect(cleaned(ssnOnly, input)).toEqual({ ssn: null, ssn4: "8924" });
    },
  );

  test("a zero-masked value is dropped from ssn and kept as ssn4", () => {
    expect(cleaned(ssnOnly, "000-00-8924")).toEqual({
      ssn: null,
      ssn4: "8924",
    });
  });

  test.each(["129-99-9999", "999-99-9912", "100-00-0001", "120-00-0000"])(
    "a filler run in %j supplies neither ssn nor ssn4",
    (input) => {
      expect(cleaned(ssnOnly, input)).toEqual({ ssn: null, ssn4: null });
    },
  );

  test("a run of six 9s or six 0s keeps its last four", () => {
    expect(cleaned(ssnOnly, "123-99-9998")).toEqual({
      ssn: "123999998",
      ssn4: "9998",
    });
    expect(cleaned(ssnOnly, "100-00-0012")).toEqual({
      ssn: null,
      ssn4: "0012",
    });
  });

  test.each(["***-**-0001", "000-00-0001", "***-**-0012", "000-00-0012"])(
    "a value masked with zeros (%j) keeps its last four",
    (input) => {
      expect(cleaned(ssnOnly, input).ssn4).toBe(input.slice(-4));
    },
  );

  test("a never-issued value is dropped from ssn and kept as ssn4", () => {
    expect(cleaned(ssnOnly, "900-12-3456")).toEqual({
      ssn: null,
      ssn4: "3456",
    });
  });

  test.each([
    "078-05-XXXX",
    "078-05-\u2022\u2022\u2022\u2022",
    "078-05-\uff38\uff38\uff38\uff38",
  ])(
    "a value masked in its last four (%j) is dropped from both fields",
    (input) => {
      expect(cleaned(ssnOnly, input)).toEqual({ ssn: null, ssn4: null });
    },
  );

  test("a group-masked value is dropped from ssn and keeps its ssn4", () => {
    expect(cleaned(ssnOnly, "123-??-8924")).toEqual({
      ssn: null,
      ssn4: "8924",
    });
  });

  test.each(UNICODE_DASHES)(
    "a Unicode dash %j separates the digits as a hyphen does",
    (dash) => {
      expect(cleaned(ssnOnly, `287${dash}65${dash}4321`)).toEqual({
        ssn: "287654321",
        ssn4: "4321",
      });
      expect(cleaned(ssnOnly, `***${dash}**${dash}8924`)).toEqual({
        ssn: null,
        ssn4: "8924",
      });
    },
  );

  test("a fullwidth digit drops the value from both fields", () => {
    expect(cleaned(ssnOnly, "078-05-112\uff10")).toEqual({
      ssn: null,
      ssn4: null,
    });
  });

  test("a leading-zero SSN stored as a number keeps both fields", () => {
    expect(cleaned(ssnOnly, "1234567")).toEqual({
      ssn: "001234567",
      ssn4: "4567",
    });
  });

  test("an ssn4 column is used when present, and nothing is derived", () => {
    const both: ColumnMetadata[] = [
      { name: "SSN", type: "ssn", role: "linkage", isPayload: false },
      { name: "LAST4", type: "ssn4", role: "linkage", isPayload: false },
    ];
    const result = getDefaultStandardization(both, ssnTerms);
    expect(result.map((t) => [t.output, t.input])).toEqual([
      ["ssn", "SSN"],
      ["ssn4", "LAST4"],
    ]);
  });

  test("an SSN column not roled for linkage supplies no ssn4", () => {
    const payloadSsn: ColumnMetadata[] = [
      { name: "SSN", type: "ssn", role: "payload", isPayload: true },
    ];
    expect(getDefaultStandardization(payloadSsn, ssnTerms)).toEqual([]);
  });
});

// --- SSN4 pipeline -----------------------------------------------------------

describe("default SSN4 pipeline", () => {
  function run(input: string) {
    const [t] = getDefaultStandardization(
      [{ name: "SSN4", type: "ssn4", role: "linkage", isPayload: false }],
      {
        ...minimalTerms,
        linkageFields: [{ name: "ssn4", type: "ssn4" }],
      },
    );
    return runPipeline(input, t.steps!);
  }

  test("passes through a bare 4-digit value", () => {
    expect(run("6789")).toBe("6789");
  });

  test("extracts last 4 digits from a full dashed SSN", () => {
    expect(run("123-45-6789")).toBe("6789");
  });

  test("extracts last 4 digits from a bare 9-digit SSN", () => {
    expect(run("123456789")).toBe("6789");
  });

  test("strips non-digit characters before extracting", () => {
    expect(run("12 34")).toBe("1234");
  });

  test("zero-pads a 3-digit SSN4 missing a leading zero", () => {
    expect(run("123")).toBe("0123");
  });

  test.each(UNICODE_DASHES)(
    "a Unicode dash %j separates the digits as a hyphen does",
    (dash) => {
      expect(run(`078${dash}05${dash}1120`)).toBe("1120");
      expect(run(`***${dash}**${dash}8924`)).toBe("8924");
      expect(run(`${dash}1120`)).toBe("1120");
    },
  );

  test.each([
    ["***-**-8924", "8924"],
    ["8924", "8924"],
    ["078-05-1120", "1120"],
    ["078 05 1120", "1120"],
    ["078-05-11 20", "1120"],
  ])("keeps %j, whose last four are digits, as %j", (input, expected) => {
    expect(run(input)).toBe(expected);
  });

  test.each([
    "078-05-XXXX",
    "XXXX",
    "078-05-112X",
    "07805****",
    "78*",
    "078-05-\u2022\u2022\u2022\u2022",
    "078-05-\uff38\uff38\uff38\uff38",
    "1234567\uff18\uff19",
    "123-45-67\u0668\u0669",
    "78051120.0",
    "1120.0",
  ])("drops %j, not four ASCII digits at its end", (input) => {
    expect(run(input)).toBeNull();
  });

  test.each([
    ["123-??-8924", "8924"],
    ["123-\u2022\u2022-8924", "8924"],
    ["\u2022\u2022\u2022-\u2022\u2022-8924", "8924"],
  ])("keeps %j, masked only before its last four, as %j", (input, expected) => {
    expect(run(input)).toBe(expected);
  });

  test.each(["0000", "1111", "2222", "5555", "9999", "123-45-7777", "0"])(
    "drops %j, one digit repeated",
    (input) => {
      expect(run(input)).toBeNull();
    },
  );

  test.each([
    ["1112", "1112"],
    ["0001", "0001"],
    ["70", "0070"],
  ])("keeps %j, not one digit repeated, as %j", (input, expected) => {
    expect(run(input)).toBe(expected);
  });
});

// --- Name pipelines ----------------------------------------------------------

describe("default name pipeline (first_name / last_name)", () => {
  function runFirst(input: string) {
    const [t] = getDefaultStandardization(
      [{ name: "FN", type: "first_name", role: "linkage", isPayload: false }],
      {
        ...minimalTerms,
        linkageFields: [{ name: "first_name", type: "first_name" }],
      },
    );
    return runPipeline(input, t.steps!);
  }

  function runLast(input: string) {
    const [t] = getDefaultStandardization(
      [{ name: "LN", type: "last_name", role: "linkage", isPayload: false }],
      {
        ...minimalTerms,
        linkageFields: [{ name: "last_name", type: "last_name" }],
      },
    );
    return runPipeline(input, t.steps!);
  }

  test("uppercases a plain name", () => {
    expect(runLast("smith")).toBe("SMITH");
  });

  test("trims leading and trailing whitespace", () => {
    expect(runLast("  Jones  ")).toBe("JONES");
  });

  test("normalizes accented characters", () => {
    expect(runLast("Héloïse")).toBe("HELOISE");
  });

  test("removes title prefix", () => {
    expect(runFirst("Dr. Jane")).toBe("JANE");
  });

  test("removes suffix", () => {
    expect(runLast("Smith Jr.")).toBe("SMITH");
  });

  test("removes both title and suffix", () => {
    expect(runFirst("Dr. Jane Smith Jr.")).toBe("JANE SMITH");
  });

  describe("affixes are stripped only at the edges of the field", () => {
    test.each([
      ["Judge", "JUDGE"],
      ["Herr", "HERR"],
      ["Md", "MD"],
      ["Iv", "IV"],
      ["Van Der Herr", "VAN DER HERR"],
      ["O'Judge", "O JUDGE"],
      ["Judge-Smith", "JUDGE SMITH"],
      ["Md Rahman", "MD RAHMAN"],
      ["Smith Jr.", "SMITH"],
      ["Smith, Jr.", "SMITH"],
      ["Smith Jr III", "SMITH"],
      ["Mr Smith Jr", "SMITH"],
      ["Dr. Smith", "SMITH"],
      ["Smith Ph.D.", "SMITH"],
      ["Smith Junior", "SMITH"],
      ["Smith 3rd", "SMITH"],
      ["Mary Mr Smith", "MARY MR SMITH"],
      ["Dr.Smith", "SMITH"],
      ["Mr Iv", "IV"],
    ])("%s -> %s in both name pipelines", (input, expected) => {
      expect(runFirst(input)).toBe(expected);
      expect(runLast(input)).toBe(expected);
    });

    test.each([
      "Mr",
      "Mr.",
      "MRS",
      "ms",
      "Mx",
      "Dr",
      "Prof.",
      "Mr Dr",
      "Miss",
      "Sir.",
      "Frau",
      "Monsieur",
    ])("%s, a field that is only a title, becomes null", (input) => {
      expect(runFirst(input)).toBeNull();
      expect(runLast(input)).toBeNull();
    });

    test.each(titles)(
      "the title %s standing alone becomes null in both name pipelines",
      (title) => {
        expect(runFirst(title)).toBeNull();
        expect(runLast(title)).toBeNull();
      },
    );

    test.each([
      ["Sir John", "JOHN"],
      ["Miss Smith", "SMITH"],
    ])("%s -> %s in both name pipelines", (input, expected) => {
      expect(runFirst(input)).toBe(expected);
      expect(runLast(input)).toBe(expected);
    });

    test("a suffix standing alone is kept", () => {
      expect(runLast("Jr")).toBe("JR");
    });
  });

  test("converts hyphen to space in hyphenated name", () => {
    expect(runLast("Smith-Jones")).toBe("SMITH JONES");
  });

  test("converts apostrophe to space", () => {
    expect(runLast("O'Brien")).toBe("O BRIEN");
  });

  test("squashes multiple spaces", () => {
    expect(runLast("Smith  Jones")).toBe("SMITH JONES");
  });

  test("returns null for a string that is only an affix", () => {
    expect(runFirst("Dr.")).toBeNull();
  });

  test("first_name and last_name clean a name of two or more letters alike", () => {
    expect(runFirst("O'Brien-Smith")).toBe(runLast("O'Brien-Smith"));
  });

  test.each([
    "Unknown",
    "UNK",
    "Girl",
    "Twin",
    "Female",
    "Trauma",
    "Refused",
    "Anonymous",
    "None",
    "Test",
    " unknown. ",
  ])("drops the placeholder %j in both name fields", (input) => {
    expect(runFirst(input)).toBeNull();
    expect(runLast(input)).toBeNull();
  });

  test.each([
    ["baby", "BABY"],
    ["Boy", "BOY"],
    ["Male", "MALE"],
    [" male. ", "MALE"],
    ["Baby Boy", "BABY BOY"],
    ["baby-girl", "BABY GIRL"],
    ["B.B.", "BB"],
    ["BG", "BG"],
    ["FNU", "FNU"],
    ["Unknown Male", "UNKNOWN MALE"],
    ["unknown  female", "UNKNOWN FEMALE"],
    ["Twin A", "TWIN A"],
    ["Twin-B", "TWIN B"],
  ])(
    "drops %j as a first name and keeps it as the last name %j",
    (input, cleaned) => {
      expect(runFirst(input)).toBeNull();
      expect(runLast(input)).toBe(cleaned);
    },
  );

  test.each([
    ["Baby Jane", "BABY JANE"],
    ["Boyd", "BOYD"],
    ["Babyak", "BABYAK"],
    ["Baby Boy Smith", "BABY BOY SMITH"],
    ["Twin C", "TWIN C"],
  ])(
    "keeps %j, which holds a placeholder but is not one, as %j",
    (input, expected) => {
      expect(runFirst(input)).toBe(expected);
      expect(runLast(input)).toBe(expected);
    },
  );

  test("keeps DOE in both name fields", () => {
    expect(runFirst("Doe")).toBe("DOE");
    expect(runLast("Doe")).toBe("DOE");
  });

  test("the last-name list is the first-name list without BABY, BOY, MALE, its compound values and initials", () => {
    const placeholders = (steps: StandardizationStep[]) =>
      steps.find(
        (step) =>
          step.function === "null_if" &&
          Array.isArray(step.params?.values) &&
          step.params.values.includes("UNKNOWN"),
      )?.params?.values;
    const lastNames = [
      "UNKNOWN",
      "UNK",
      "GIRL",
      "TWIN",
      "FEMALE",
      "TRAUMA",
      "REFUSED",
      "ANONYMOUS",
      "NONE",
      "TEST",
    ];
    const [first, last] = getDefaultStandardization(
      [
        { name: "FN", type: "first_name", role: "linkage", isPayload: false },
        { name: "LN", type: "last_name", role: "linkage", isPayload: false },
      ],
      {
        ...minimalTerms,
        linkageFields: [
          { name: "first_name", type: "first_name" },
          { name: "last_name", type: "last_name" },
        ],
      },
    );
    expect(placeholders(last.steps!)).toEqual(lastNames);
    expect(placeholders(first.steps!)).toEqual([
      ...lastNames,
      "BABY",
      "BOY",
      "MALE",
      "BABY BOY",
      "BABY GIRL",
      "BB",
      "BG",
      "FNU",
      "UNKNOWN MALE",
      "UNKNOWN FEMALE",
      "TWIN A",
      "TWIN B",
    ]);
  });

  test.each([
    ["J", "J"],
    ["j.", "J"],
    [" Q ", "Q"],
    ["Dr. J", "J"],
  ])(
    "keeps %j as the one-letter first name %j and drops it as a last name",
    (input, initial) => {
      expect(runFirst(input)).toBe(initial);
      expect(runLast(input)).toBeNull();
    },
  );

  test("a one-letter first name reaches the built-in first-initial keys", () => {
    const keys = getDefaultLinkageTerms("test").linkageKeys.filter((key) =>
      ["SSN + LN + FN1", "SSN + LN3 + FN1"].includes(key.name),
    );
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      const initial = key.elements.find((e) => e.field === "first_name")!;
      const firstName = runFirst("J.");
      expect(firstName).toBe("J");
      expect(runPipeline(firstName as string, initial.transform!)).toBe("J");
    }
  });

  describe("the built-in keys on the full first name", () => {
    const metadata: ColumnMetadata[] = [
      { name: "SSN", type: "ssn", role: "linkage", isPayload: false },
      { name: "FN", type: "first_name", role: "linkage", isPayload: false },
      { name: "LN", type: "last_name", role: "linkage", isPayload: false },
      { name: "DOB", type: "date_of_birth", role: "linkage", isPayload: false },
    ];
    const linkageTerms = getDefaultLinkageTerms("test", metadata);
    const { dataset } = prepareForExchange(
      { metadata, linkageTerms },
      "test",
      [
        { SSN: "512-34-6789", FN: "J.", LN: "Doe", DOB: "01/15/1990" },
        { SSN: "498-76-5432", FN: "Jo", LN: "Roe", DOB: "03/02/1985" },
      ],
      ["SSN", "FN", "LN", "DOB"],
    );
    const ONE_LETTER = 0;
    const TWO_LETTERS = 1;
    // "FN" as a whole token of the catalog notation: not FN1, FN3 or soundex(FN).
    const fullFirstNameKeys = linkageTerms.linkageKeys.filter((key) =>
      /(?<!soundex\()\bFN\b/.test(key.name),
    );
    const initialKeys = linkageTerms.linkageKeys.filter((key) =>
      ["SSN + LN + FN1", "SSN + LN3 + FN1"].includes(key.name),
    );

    test("the file supplies keys of both kinds", () => {
      expect(fullFirstNameKeys.map((key) => key.name)).toEqual(
        expect.arrayContaining([
          "SSN + DOB + FN",
          "SSN + FN + LN",
          "LN + FN + DOB",
          "swap(LN, FN) + DOB",
        ]),
      );
      expect(initialKeys).toHaveLength(2);
    });

    test.each([false, true])(
      "a one-letter first name builds none of them (receiver: %j)",
      (isReceiver) => {
        for (const key of fullFirstNameKeys) {
          expect(
            buildKeyStrings(key, dataset, ONE_LETTER, isReceiver),
            key.name,
          ).toBeNull();
        }
      },
    );

    test("a one-letter first name builds both SSN + initial keys", () => {
      for (const key of initialKeys) {
        expect(buildKeyStrings(key, dataset, ONE_LETTER)?.size, key.name).toBe(
          1,
        );
      }
    });

    test.each([false, true])(
      "a two-letter first name builds every one of them and both initial keys (receiver: %j)",
      (isReceiver) => {
        for (const key of [...fullFirstNameKeys, ...initialKeys]) {
          expect(
            buildKeyStrings(key, dataset, TWO_LETTERS, isReceiver),
            key.name,
          ).not.toBeNull();
        }
      },
    );
  });

  test.each([
    ["Jo", "JO"],
    ["J R", "J R"],
    ["Jane Doe", "JANE DOE"],
    ["Doering", "DOERING"],
  ])("keeps %j as %j", (input, expected) => {
    expect(runFirst(input)).toBe(expected);
    expect(runLast(input)).toBe(expected);
  });

  test("an edited placeholder list is the one applied, to its own field only", () => {
    const transformations = getDefaultStandardization(
      [
        { name: "FN", type: "first_name", role: "linkage", isPayload: false },
        { name: "LN", type: "last_name", role: "linkage", isPayload: false },
      ],
      {
        ...minimalTerms,
        linkageFields: [
          { name: "first_name", type: "first_name" },
          { name: "last_name", type: "last_name" },
        ],
      },
    );
    const steps = new Map(transformations.map((t) => [t.output, t.steps!]));
    const lastName = withPlaceholders(steps.get("last_name")!, "UNKNOWN", [
      "UNKNOWN",
      "NOBODY",
    ]);
    expect(runPipeline("Test", lastName)).toBe("TEST");
    expect(runPipeline("Nobody", lastName)).toBeNull();
    expect(runPipeline("Unknown", lastName)).toBeNull();
    expect(runPipeline("Test", steps.get("first_name")!)).toBeNull();
    expect(runPipeline("Nobody", steps.get("first_name")!)).toBe("NOBODY");

    const firstName = withPlaceholders(steps.get("first_name")!, "UNKNOWN", [
      "UNKNOWN",
      "NOBODY",
    ]);
    expect(runPipeline("Baby Boy", firstName)).toBe("BABY BOY");
    expect(runPipeline("FNU", firstName)).toBe("FNU");
    expect(runPipeline("Nobody", firstName)).toBeNull();
    expect(runPipeline("Baby Boy", steps.get("first_name")!)).toBeNull();
    expect(runPipeline("Nobody", steps.get("last_name")!)).toBe("NOBODY");
  });

  describe("Unicode whitespace folds to one space between words", () => {
    test.each([
      ["a lone no-break space", "Mary\u00a0Jane"],
      ["a lone narrow no-break space", "Mary\u202fJane"],
      ["a lone ideographic space", "Mary\u3000Jane"],
      ["a lone next-line control", "Mary\u0085Jane"],
      ["a run of mixed Unicode spaces", "Mary\u2003\u00a0 \u2009\u205fJane"],
      ["a tab", "Mary\tJane"],
      ["a carriage return", "Mary\rJane"],
      ["a line feed", "Mary\nJane"],
      ["a CRLF with surrounding spaces", "Mary \r\n Jane"],
      ["leading and trailing no-break spaces", "\u00a0Mary Jane\u00a0\t"],
    ])("%s", (_label, input) => {
      expect(runFirst(input)).toBe("MARY JANE");
      expect(runLast(input)).toBe("MARY JANE");
    });
  });

  describe("typographic apostrophes and dashes split words as ASCII ones do", () => {
    test.each(["\u2018", "\u2019", "\u201b", "\u02bc", "\uff07"])(
      "apostrophe %s",
      (apostrophe) => {
        expect(runLast(`O${apostrophe}Brien`)).toBe(runLast("O'Brien"));
      },
    );

    test.each([
      "\u2010",
      "\u2011",
      "\u2012",
      "\u2013",
      "\u2014",
      "\u2015",
      "\u2212",
      "\ufe58",
      "\ufe63",
      "\uff0d",
    ])("dash %s", (dash) => {
      expect(runLast(`Smith${dash}Jones`)).toBe(runLast("Smith-Jones"));
    });

    test("pins the right single quote and the hyphen to their ASCII outputs", () => {
      expect(runFirst("O\u2019Brien")).toBe("O BRIEN");
      expect(runLast("Smith\u2010Jones")).toBe("SMITH JONES");
    });
  });

  describe("letters with no decomposition map to an ASCII spelling", () => {
    test.each([
      ["\u00df", "ss"],
      ["\u1e9e", "SS"],
      ["\u00c6", "AE"],
      ["\u00e6", "ae"],
      ["\u0152", "OE"],
      ["\u0153", "oe"],
      ["\u00de", "TH"],
      ["\u00fe", "th"],
      ["\u0141", "L"],
      ["\u0142", "l"],
      ["\u00d8", "O"],
      ["\u00f8", "o"],
      ["\u0110", "D"],
      ["\u0111", "d"],
      ["\u00d0", "D"],
      ["\u00f0", "d"],
    ])("%s -> %s", (letter, ascii) => {
      expect(runPipeline(`a${letter}b`, [{ function: "remove_accents" }])).toBe(
        `a${ascii}b`,
      );
      const expected = `A${ascii.toUpperCase()}B`;
      expect(runFirst(`a${letter}b`)).toBe(expected);
      expect(runLast(`a${letter}b`)).toBe(expected);
    });

    test("names spelled with the letters match their ASCII spellings", () => {
      expect(runLast("Gro\u00df")).toBe(runLast("Gross"));
      expect(runLast("\u00d8stergaard")).toBe("OSTERGAARD");
      expect(runFirst("\u0141ucja")).toBe("LUCJA");
    });
  });
});

// --- First name beside a listed last name ------------------------------------

describe("default first_name: JOHN or JANE beside the last name DOE", () => {
  const nameMetadata: ColumnMetadata[] = [
    { name: "FN", type: "first_name", role: "linkage", isPayload: false },
    { name: "LN", type: "last_name", role: "linkage", isPayload: false },
  ];
  const nameTerms: LinkageTerms = {
    ...minimalTerms,
    linkageFields: [
      { name: "first_name", type: "first_name" },
      { name: "last_name", type: "last_name" },
    ],
    linkageKeys: [
      {
        name: "key",
        elements: [{ field: "first_name" }, { field: "last_name" }],
      },
    ],
  };
  const firstNameOnlyTerms: LinkageTerms = {
    ...nameTerms,
    linkageFields: [{ name: "first_name", type: "first_name" }],
    linkageKeys: [{ name: "key", elements: [{ field: "first_name" }] }],
  };

  // Each row's cleaned first and last names as the dataset serves them to keys.
  function namesOf(
    rows: Array<[first: string, last: string]>,
    {
      terms = nameTerms,
      metadata = nameMetadata,
      standardization = getDefaultStandardization(metadata, terms),
    }: {
      terms?: LinkageTerms;
      metadata?: ColumnMetadata[];
      standardization?: Standardization;
    } = {},
  ) {
    const rawRows: CSVRow[] = rows.map(([FN, LN]) => ({ FN, LN }));
    const dataset = buildStandardizedDataset(
      standardization,
      rawRows,
      metadata,
      terms,
      personColumns(standardization, metadata, terms, rawRows),
      lastNameColumn(standardization, metadata, terms, rawRows),
    );
    return rawRows.map((_, index) => ({
      first: dataset.getField("first_name")?.get(index),
      last: dataset.getField("last_name")?.get(index),
    }));
  }

  test("the default first_name transformation states the rule, and no other does", () => {
    const transformations = getDefaultStandardization(
      fullMetadata,
      minimalTerms,
    );
    expect(
      transformations.find((t) => t.output === "first_name")?.nullIfLastName,
    ).toEqual({ values: ["JOHN", "JANE"], lastNames: ["DOE"] });
    expect(
      transformations.filter((t) => t.nullIfLastName !== undefined),
    ).toHaveLength(1);
  });

  test.each([
    ["John", "Doe"],
    ["jane", "DOE"],
    ["Mr. John", "Doe Jr."],
    [" JANE ", "doe."],
  ])("drops the first name %j beside the last name %j", (first, last) => {
    expect(namesOf([[first, last]])).toEqual([{ first: [], last: ["DOE"] }]);
  });

  test.each([
    ["John", "Doer", "JOHN"],
    ["Johnny", "Doe", "JOHNNY"],
    ["John Q", "Doe", "JOHN Q"],
    ["Mary", "Doe", "MARY"],
    ["John", "Doe Smith", "JOHN"],
    ["John", "", "JOHN"],
    ["Jane", "Smith", "JANE"],
  ])("keeps the first name %j beside the last name %j", (first, last, kept) => {
    expect(namesOf([[first, last]])[0].first).toEqual([kept]);
  });

  test("reads the last name column when the terms declare no last_name field", () => {
    expect(namesOf([["John", "Doe"]], { terms: firstNameOnlyTerms })).toEqual([
      { first: [], last: undefined },
    ]);
  });

  test("reads the last name as the party's own last_name pipeline cleans it", () => {
    const standardization = structuredClone(
      getDefaultStandardization(nameMetadata, nameTerms),
    );
    const lastName = standardization.find((t) => t.output === "last_name")!;
    lastName.steps = withPlaceholders(lastName.steps!, "UNKNOWN", [
      "UNKNOWN",
      "DOE",
    ]);
    expect(namesOf([["John", "Doe"]], { standardization })).toEqual([
      { first: ["JOHN"], last: [] },
    ]);
  });

  test("drops nothing when the file has no last name column", () => {
    const metadata = nameMetadata.filter((c) => c.type === "first_name");
    expect(lastNameColumn(undefined, metadata, firstNameOnlyTerms, [])).toBe(
      undefined,
    );
    expect(
      namesOf([["John", "Doe"]], { terms: firstNameOnlyTerms, metadata }),
    ).toEqual([{ first: ["JOHN"], last: undefined }]);
  });

  test("a party's standardization without the rule keeps the first name", () => {
    const standardization = structuredClone(
      getDefaultStandardization(nameMetadata, nameTerms),
    );
    delete standardization.find((t) => t.output === "first_name")!
      .nullIfLastName;
    expect(namesOf([["John", "Doe"]], { standardization })).toEqual([
      { first: ["JOHN"], last: ["DOE"] },
    ]);
  });

  test("a party's own lists replace the default ones, read from snake_case", () => {
    const parsed = safeParseStandardization([
      {
        output: "first_name",
        input: "FN",
        null_if_last_name: { values: ["MARY"], last_names: ["SMITH"] },
      },
      { output: "last_name", input: "LN" },
    ]);
    expect(parsed.success).toBe(true);
    const standardization = parsed.data!;
    expect(standardization[0].nullIfLastName).toEqual({
      values: ["MARY"],
      lastNames: ["SMITH"],
    });
    expect(
      namesOf(
        [
          ["MARY", "SMITH"],
          ["JOHN", "DOE"],
        ],
        { standardization },
      ).map(({ first }) => first),
    ).toEqual([[], ["JOHN"]]);
  });

  test("compares the listed values in NFC", () => {
    const standardization: Standardization = [
      {
        output: "first_name",
        input: "FN",
        nullIfLastName: { values: ["Rene\u0301e"], lastNames: ["Doe"] },
      },
      { output: "last_name", input: "LN" },
    ];
    expect(namesOf([["Ren\u00e9e", "Doe"]], { standardization })).toEqual([
      { first: [], last: ["Doe"] },
    ]);
  });

  test("the prepared exchange applies the rule", () => {
    const { dataset } = prepareForExchange(
      { metadata: nameMetadata, linkageTerms: nameTerms },
      "test",
      [
        { FN: "John", LN: "Doe" },
        { FN: "John", LN: "Smith" },
      ],
      ["FN", "LN"],
    );
    const firstName = dataset.getField("first_name")!;
    expect([firstName.get(0), firstName.get(1)]).toEqual([[], ["JOHN"]]);
  });

  test("the shared-value screens count people by the first name before the rule", () => {
    const metadata: ColumnMetadata[] = [
      ...nameMetadata,
      { name: "DOB", type: "date_of_birth", role: "linkage", isPayload: false },
      {
        name: "PHONE",
        type: "phone_number",
        role: "linkage",
        isPayload: false,
      },
    ];
    const terms: LinkageTerms = {
      ...nameTerms,
      linkageFields: [
        ...nameTerms.linkageFields,
        { name: "phone_number", type: "phone_number" },
      ],
    };
    const standardization = getDefaultStandardization(metadata, terms).map(
      (t) => (t.output === "phone_number" ? { ...t, maxPeoplePerValue: 1 } : t),
    );
    const rawRows: CSVRow[] = ["John", "Jane"].map((FN) => ({
      FN,
      LN: "Doe",
      DOB: "01/02/1980",
      PHONE: "202-555-0123",
    }));
    const dataset = buildStandardizedDataset(
      standardization,
      rawRows,
      metadata,
      terms,
      personColumns(standardization, metadata, terms, rawRows),
      lastNameColumn(standardization, metadata, terms, rawRows),
    );
    const firstName = dataset.getField("first_name")!;
    const phone = dataset.getField("phone_number")!;
    expect([firstName.get(0), firstName.get(1)]).toEqual([[], []]);
    expect([phone.get(0), phone.get(1)]).toEqual([[], []]);
  });
});

// --- Date of birth pipeline --------------------------------------------------

describe("default date_of_birth pipeline", () => {
  function run(input: string) {
    const [t] = getDefaultStandardization(
      [
        {
          name: "DOB",
          type: "date_of_birth",
          role: "linkage",
          isPayload: false,
        },
      ],
      {
        ...minimalTerms,
        linkageFields: [{ name: "date_of_birth", type: "date_of_birth" }],
      },
    );
    return runPipeline(input, t.steps!);
  }

  test("converts MM/DD/YYYY to YYYYMMDD", () => {
    expect(run("01/15/1990")).toBe("19900115");
  });

  test("pads single-digit month and day", () => {
    expect(run("1/5/1990")).toBe("19900105");
  });

  test("trims surrounding whitespace before parsing", () => {
    expect(run("  01/15/1990  ")).toBe("19900115");
  });

  test("returns null for a non-date string", () => {
    expect(run("not-a-date")).toBeNull();
  });

  test("returns null for a calendar-invalid date", () => {
    expect(run("13/01/1990")).toBeNull();
  });

  test("returns null for ISO 8601 format (YYYY-MM-DD)", () => {
    // Default pipeline assumes MM/DD/YYYY; other formats need explicit config.
    expect(run("1990-01-15")).toBeNull();
  });

  test.each([
    ["01/01/1902", "19020101"],
    ["12/31/1900", "19001231"],
    ["01/02/1900", "19000102"],
    ["01/01/2099", "20990101"],
  ])("keeps %j as %j", (input, expected) => {
    expect(run(input)).toBe(expected);
  });

  test.each(["12/31/1899", "01/01/1850", "06/15/0990"])(
    "drops %j, a year before 1900",
    (input) => {
      expect(run(input)).toBeNull();
    },
  );

  test.each(["01/01/1900", "1/1/1901"])("drops the placeholder %j", (input) => {
    expect(run(input)).toBeNull();
  });

  test("an edited placeholder list is the one applied", () => {
    const [t] = getDefaultStandardization(
      [
        {
          name: "DOB",
          type: "date_of_birth",
          role: "linkage",
          isPayload: false,
        },
      ],
      {
        ...minimalTerms,
        linkageFields: [{ name: "date_of_birth", type: "date_of_birth" }],
      },
    );
    const steps = withPlaceholders(t.steps!, "19000101", [
      "19010101",
      "19990909",
    ]);
    expect(runPipeline("01/01/1900", steps)).toBe("19000101");
    expect(runPipeline("09/09/1999", steps)).toBeNull();
    expect(runPipeline("01/01/1901", steps)).toBeNull();
  });
});

// --- Phone number pipeline ---------------------------------------------------

describe("default phone_number pipeline", () => {
  function run(input: string) {
    const [t] = getDefaultStandardization(
      [
        {
          name: "PHONE",
          type: "phone_number",
          role: "linkage",
          isPayload: false,
        },
      ],
      {
        ...minimalTerms,
        linkageFields: [{ name: "phone_number", type: "phone_number" }],
      },
    );
    return runPipeline(input, t.steps!);
  }

  test("strips formatting to 10 digits", () => {
    expect(run("(123) 456-7890")).toBe("1234567890");
  });

  test("passes a bare 10-digit number through unchanged", () => {
    expect(run("1234567890")).toBe("1234567890");
  });

  test("strips dots used as separators", () => {
    expect(run("123.456.7890")).toBe("1234567890");
  });

  test("strips leading 1 from 11-digit US number", () => {
    expect(run("11234567890")).toBe("1234567890");
  });

  test("strips +1 country code prefix", () => {
    expect(run("+11234567890")).toBe("1234567890");
  });

  test("strips +1 country code from formatted number", () => {
    expect(run("+1 (123) 456-7890")).toBe("1234567890");
  });

  test("strips 1- country code from dashed format", () => {
    expect(run("1-123-456-7890")).toBe("1234567890");
  });

  test("returns null for 11-digit number not starting with 1", () => {
    expect(run("21234567890")).toBeNull();
  });

  test("returns null for fewer than 10 digits", () => {
    expect(run("123456789")).toBeNull();
  });

  test("returns null for alphabetic input", () => {
    expect(run("not-a-phone")).toBeNull();
  });

  test.each([
    "999-999-9999",
    "000-000-0000",
    "+1 999 999 9999",
    "555-999-9999",
    "999-999-9123",
    "312-000-0000",
    "1000000000",
  ])("drops %j, holding seven 9s or seven 0s in a row", (input) => {
    expect(run(input)).toBeNull();
  });

  test.each([
    ["555-099-9999", "5550999999"],
    ["312-000-0001", "3120000001"],
    ["999-099-9909", "9990999909"],
  ])("keeps %j, holding at most six 9s or 0s in a row", (input, expected) => {
    expect(run(input)).toBe(expected);
  });
});

// --- Email address pipeline --------------------------------------------------

describe("default email_address pipeline", () => {
  function run(input: string) {
    const [t] = getDefaultStandardization(
      [
        {
          name: "EMAIL",
          type: "email_address",
          role: "linkage",
          isPayload: false,
        },
      ],
      {
        ...minimalTerms,
        linkageFields: [{ name: "email_address", type: "email_address" }],
      },
    );
    return runPipeline(input, t.steps!);
  }

  test("lowercases a mixed-case address", () => {
    expect(run("John.Doe@Example.COM")).toBe("john.doe@example.com");
  });

  test("trims surrounding whitespace", () => {
    expect(run("  user@example.com  ")).toBe("user@example.com");
  });

  test("passes a lowercase address through unchanged", () => {
    expect(run("user@example.com")).toBe("user@example.com");
  });

  test("returns null for a string without an @ sign", () => {
    expect(run("notanemail")).toBeNull();
  });

  test("returns null for a string without a domain dot", () => {
    expect(run("user@nodot")).toBeNull();
  });

  test("cleans the spellings of one Gmail mailbox to one value", () => {
    expect(run("Jane.Doe+clinic@googlemail.com")).toBe("janedoe@gmail.com");
    expect(run("janedoe@gmail.com")).toBe("janedoe@gmail.com");
    expect(run(" J.A.N.E.Doe+news@GMAIL.COM ")).toBe("janedoe@gmail.com");
  });

  test("folds a Gmail address with dots and no plus tag", () => {
    expect(run("jane.doe@gmail.com")).toBe("janedoe@gmail.com");
  });

  test("keeps the dots and plus tag of an address at another domain", () => {
    expect(run("jane.doe+x@example.com")).toBe("jane.doe+x@example.com");
    expect(run("jane.doe@gmail.co")).toBe("jane.doe@gmail.co");
  });

  test("drops a Gmail address the fold leaves with no local part", () => {
    expect(run("+news@gmail.com")).toBeNull();
    expect(run("...@googlemail.com")).toBeNull();
  });

  test("drops a value the shape check refuses, Gmail domain or not", () => {
    expect(run("jane.doe@gmail")).toBeNull();
    expect(run("jane.doe@x@gmail.com")).toBeNull();
    expect(run("jane doe@gmail.com")).toBeNull();
  });

  test("strips non-ASCII before the @-pattern filter (TRANSFORM_REGEX_DIALECT ordering claim)", () => {
    // The RE2 dialect's `\s` is ASCII-only, narrower than JavaScript's. The
    // email filter pattern uses `[^\s@]`, so TRANSFORM_REGEX_DIALECT.md relies on
    // `remove_non_ascii` running before this filter_regex, so no non-ASCII code
    // point ever reaches that class. Pin the ordering so the doc's runtime claim
    // cannot rot silently (CONTRIBUTING: encode a runtime fact as a check).
    const [t] = getDefaultStandardization(
      [
        {
          name: "EMAIL",
          type: "email_address",
          role: "linkage",
          isPayload: false,
        },
      ],
      {
        ...minimalTerms,
        linkageFields: [{ name: "email_address", type: "email_address" }],
      },
    );
    const steps = t.steps ?? [];
    const asciiIdx = steps.findIndex((s) => s.function === "remove_non_ascii");
    const emailFilterIdx = steps.findIndex(
      (s) =>
        s.function === "filter_regex" &&
        typeof s.params?.pattern === "string" &&
        s.params.pattern.includes("@"),
    );
    expect(asciiIdx).toBeGreaterThanOrEqual(0);
    expect(emailFilterIdx).toBeGreaterThan(asciiIdx);
  });
});

// --- Street number pipeline --------------------------------------------------

describe("default street_number pipeline", () => {
  function run(input: string) {
    const [t] = getDefaultStandardization(
      [
        {
          name: "ADDRESS",
          type: "street_number",
          role: "linkage",
          isPayload: false,
        },
      ],
      {
        ...minimalTerms,
        linkageFields: [{ name: "street_number", type: "street_number" }],
      },
    );
    return runPipeline(input, t.steps!);
  }

  test.each([
    ["123", "123"],
    ["123 Main St", "123"],
    ["123 Main St Apt 4", "123"],
    ["123 Main St, Unit 4B", "123"],
    ["123-B Main St", "123"],
    ["123B Main St", "123"],
    ["123 N. Main St.", "123"],
    ["\t123 Main St ", "123"],
    ["100 Elm", "100"],
    ["4821", "4821"],
  ])("keeps the leading number of %j as %j", (input, expected) => {
    expect(run(input)).toBe(expected);
  });

  test("removes leading zeros, so a padded number agrees with a bare one", () => {
    expect(run("  0042 Elm")).toBe("42");
    expect(run("0042")).toBe(run("42 Elm St"));
    expect(run("007")).toBe("7");
  });

  test("keeps a range's first number", () => {
    expect(run("123-125 Main")).toBe("123");
    expect(run("123 - 125 Main")).toBe("123");
    expect(run("37-12 75th St")).toBe("37");
  });

  test("drops a fraction after the number", () => {
    expect(run("123 1/2 Main")).toBe("123");
    expect(run("123½ Main")).toBe("123");
  });

  test.each([
    "0",
    "000",
    "0 Main St",
    "Main St",
    "PO Box 12",
    "RR 2 Box 5",
    "#12 Main St",
    "No. 12 Main St",
    "N6W23001 Bluemound Rd",
    "１２３ Main St",
    "-12 Main",
    "",
    "   ",
  ])("drops %j", (input) => {
    expect(run(input)).toBeNull();
  });

  test("two parties with differently written addresses agree", () => {
    const inviter = ["123 Main St Apt 4", "0042 Elm", "7-9 Oak Ave"];
    const acceptor = ["123", "42", "7 Oak Avenue"];
    expect(inviter.map(run)).toEqual(acceptor.map(run));
  });
});

// --- Street name, unit and city pipelines ------------------------------------

function runDefaultFor(type: "street_name" | "unit" | "city", input: string) {
  const [t] = getDefaultStandardization(
    [{ name: "COLUMN", type, role: "linkage", isPayload: false }],
    { ...minimalTerms, linkageFields: [{ name: type, type }] },
  );
  return runPipeline(input, t.steps!);
}

describe.each(["street_name", "unit", "city"] as const)(
  "default %s pipeline: what every address part shares",
  (type) => {
    const run = (input: string) => runDefaultFor(type, input);

    test.each(["", "   ", "\t", "...", "#", "--", "-.-", "&/'"])(
      "drops the blank or all-punctuation value %j",
      (input) => {
        expect(run(input)).toBeNull();
      },
    );

    test("folds case and surrounding and repeated whitespace", () => {
      expect(run("  old \t  oak ")).toBe("OLD OAK");
      expect(run("Old Oak")).toBe(run("OLD  OAK"));
      expect(run("old\u00a0oak")).toBe("OLD OAK");
    });

    test("removes punctuation", () => {
      expect(run("Old. Oak,")).toBe("OLD OAK");
      expect(run("O'Hara")).toBe("OHARA");
    });

    test.each(["Unknown", "UNK", "None", " unknown. "])(
      "drops the placeholder %j",
      (input) => {
        expect(run(input)).toBeNull();
      },
    );

    test("an operator's edited placeholder list drops only what it lists", () => {
      const [t] = getDefaultStandardization(
        [{ name: "COLUMN", type, role: "linkage", isPayload: false }],
        { ...minimalTerms, linkageFields: [{ name: type, type }] },
      );
      const edited = withPlaceholders(t.steps!, "UNKNOWN", ["VACANT"]);
      expect(runPipeline("Unknown", edited)).toBe("UNKNOWN");
      expect(runPipeline("Vacant", edited)).toBeNull();
    });

    test("keeps digits", () => {
      expect(run("42")).toBe("42");
    });
  },
);

describe("default street_name pipeline", () => {
  const run = (input: string) => runDefaultFor("street_name", input);

  test.each([
    ["Main St", "MAIN ST"],
    ["MAIN ST.", "MAIN ST"],
    ["N. Main St.", "N MAIN ST"],
    ["Martin Luther King Jr. Blvd", "MARTIN LUTHER KING JR BLVD"],
    ["St. Mary's Rd", "ST MARYS RD"],
    ["5th Ave", "5TH AVE"],
    ["Calle Pe\u00f1a", "CALLE PENA"],
  ])("cleans %j to %j", (input, expected) => {
    expect(run(input)).toBe(expected);
  });

  test("turns a hyphen or typographic dash into a space", () => {
    expect(run("Wilkes-Barre Blvd")).toBe("WILKES BARRE BLVD");
    expect(run("Wilkes\u2013Barre Blvd")).toBe("WILKES BARRE BLVD");
  });

  test.each([
    ["Main Street", "MAIN ST"],
    ["North Bay Street", "N BAY ST"],
    ["Bay Drive West", "BAY DR W"],
    ["North E. Main Street", "NE MAIN ST"],
    ["East-West Hwy", "E WEST HWY"],
    ["Bay W. Drive", "BAY WEST DR"],
    ["North Avenue", "NORTH AVE"],
    ["Main Avenue Drive", "MAIN AVENUE DR"],
    ["Ave. E", "AVENUE E"],
  ])("writes the suffix and directionals of %j as %j", (input, expected) => {
    expect(run(input)).toBe(expected);
  });

  test("abbreviates a suffix and a directional only in their positions", () => {
    expect(run("St. Mary's Rd")).toBe("ST MARYS RD");
    expect(run("North Ave")).toBe("NORTH AVE");
    expect(run("North Main St")).toBe(run("N Main St"));
  });

  test("keeps a numbered name as written", () => {
    expect(run("Fifth Ave")).not.toBe(run("5th Ave"));
  });

  test("two parties with differently written street names agree", () => {
    const inviter = [
      "Main St.",
      "st. mary's rd",
      "Wilkes-Barre  Blvd",
      "North Main Street",
      "Bay Dr. W.",
      "S.W. 8th Street",
      "Main Ave. Dr.",
    ];
    const acceptor = [
      "MAIN STREET",
      "St Marys Road",
      "Wilkes Barre Boulevard",
      "N MAIN ST",
      "Bay Drive West",
      "Southwest 8th St",
      "Main Avenue Drive",
    ];
    expect(inviter.map(run)).toEqual(acceptor.map(run));
  });
});

describe("default unit pipeline", () => {
  const run = (input: string) => runDefaultFor("unit", input);

  test.each([
    ["Apt 4B", "4B"],
    ["apt. 4-b", "4B"],
    ["#4B", "4B"],
    ["# 4B", "4B"],
    ["4-B", "4B"],
    ["4\u2013B", "4B"],
    ["  Unit  12 ", "12"],
    ["Ste 200", "200"],
    ["Suite200", "200"],
    ["Bldg 3 Apt 12", "3 12"],
    ["Basement", "BSMT"],
    ["Rear Apt", "REAR"],
    ["Penthouse B", "PH B"],
    ["Flat 3", "FLAT 3"],
  ])("cleans %j to %j", (input, expected) => {
    expect(run(input)).toBe(expected);
  });

  test("Apt 4B, Apartment 4B, Unit 4B, #4B, Apt-4B and 4B clean to one value", () => {
    const written = [
      "Apt 4B",
      "Apartment 4B",
      "Unit 4B",
      "#4B",
      "Apt-4B",
      "4B",
    ];
    expect(new Set(written.map(run))).toEqual(new Set(["4B"]));
  });

  test("deletes each designator that needs an identifier, in every spelling", () => {
    for (const designator of SECONDARY_UNIT_DESIGNATORS.filter(
      (d) => !d.standsAlone,
    )) {
      for (const written of [...designator.names, designator.abbreviation]) {
        expect(run(`${written} 7`), written).toBe("7");
        expect(run(`${written}7`), written).toBe("7");
        expect(run(written), written).toBeNull();
      }
    }
  });

  test("keeps each designator that stands alone, in its abbreviation", () => {
    for (const designator of SECONDARY_UNIT_DESIGNATORS.filter(
      (d) => d.standsAlone,
    )) {
      for (const written of [...designator.names, designator.abbreviation]) {
        expect(run(written), written).toBe(designator.abbreviation);
        expect(run(`${written} 2`), written).toBe(
          `${designator.abbreviation} 2`,
        );
        expect(run(`${written}2`), written).toBe(
          `${designator.abbreviation} 2`,
        );
      }
    }
  });

  test("Penthouse 2, Penthouse2, PH 2 and PH2 clean to one value", () => {
    const written = ["Penthouse 2", "Penthouse2", "PH 2", "PH2", "ph-2"];
    expect(new Set(written.map(run))).toEqual(new Set(["PH 2"]));
  });

  test("accepts both spellings of the hangar designator", () => {
    expect(run("Hangar 3")).toBe("3");
    expect(run("Hanger 3")).toBe("3");
    expect(run("HNGR3")).toBe("3");
  });

  test("Apt No. 4, Apt Number 4, Apt 4 and #4 clean to one value", () => {
    const written = [
      "Apt No. 4",
      "Apt No 4",
      "Apt Number 4",
      "Apt Num. 4",
      "No. 4",
      "No.4",
      "Apt 4",
      "#4",
      "4",
    ];
    expect(new Set(written.map(run))).toEqual(new Set(["4"]));
  });

  test.each([
    ["No. 4B", "4B"],
    ["Unit No. B4", "B4"],
    ["No. A-4", "A4"],
    ["Penthouse No. 2", "PH 2"],
  ])(
    "deletes a number marker before an identifier with a digit: %j to %j",
    (input, expected) => {
      expect(run(input)).toBe(expected);
    },
  );

  test.each([
    ["Apt No", "NO"],
    ["Apt No B", "NO B"],
    ["North 4", "NORTH 4"],
    ["Nor 4", "NOR 4"],
  ])(
    "keeps NO with no digit after it, and a word NO starts: %j to %j",
    (input, expected) => {
      expect(run(input)).toBe(expected);
    },
  );

  test.each(["N/A", "n/a", "NA", "None", "UNK", "Unknown", "Apt Unknown"])(
    "drops the placeholder %j",
    (input) => {
      expect(run(input)).toBeNull();
    },
  );

  test("an operator's edited placeholder list drops only what it lists", () => {
    const [t] = getDefaultStandardization(
      [{ name: "COLUMN", type: "unit", role: "linkage", isPayload: false }],
      { ...minimalTerms, linkageFields: [{ name: "unit", type: "unit" }] },
    );
    const edited = withPlaceholders(t.steps!, "NA", ["VACANT"]);
    expect(runPipeline("N/A", edited)).toBe("NA");
    expect(runPipeline("Vacant", edited)).toBeNull();
    expect(runPipeline("Apt 4B", edited)).toBe("4B");
  });

  test("two parties with differently written units agree", () => {
    const inviter = ["Apt. 4-B", "#12", "unit  3a", "Basement", "Suite 200"];
    const acceptor = ["4B", "Apt 12", "Unit 3A", "BSMT", "Ste. 200"];
    expect(inviter.map(run)).toEqual(acceptor.map(run));
  });
});

describe("default city pipeline", () => {
  const run = (input: string) => runDefaultFor("city", input);

  test.each([
    ["Baltimore", "BALTIMORE"],
    ["  baltimore ", "BALTIMORE"],
    ["St. Louis", "ST LOUIS"],
    ["Winston-Salem", "WINSTON SALEM"],
    ["Coeur d'Alene", "COEUR DALENE"],
    ["Espa\u00f1ola", "ESPANOLA"],
  ])("cleans %j to %j", (input, expected) => {
    expect(run(input)).toBe(expected);
  });

  test("keeps the word COUNTY, which only the county pipeline removes", () => {
    expect(run("Ocean County")).toBe("OCEAN COUNTY");
  });

  test("abbreviates and spells out no word", () => {
    expect(run("St. Louis")).not.toBe(run("Saint Louis"));
  });

  test("two parties with differently written cities agree", () => {
    const inviter = ["Winston-Salem", "st. louis", "  BALTIMORE"];
    const acceptor = ["Winston Salem", "St Louis", "Baltimore"];
    expect(inviter.map(run)).toEqual(acceptor.map(run));
  });
});

// --- ZIP code pipeline -------------------------------------------------------

describe("default zip_code pipeline", () => {
  function run(input: string) {
    const [t] = getDefaultStandardization(
      [{ name: "ZIP", type: "zip_code", role: "linkage", isPayload: false }],
      {
        ...minimalTerms,
        linkageFields: [{ name: "zip_code", type: "zip_code" }],
      },
    );
    return runPipeline(input, t.steps!);
  }

  test("passes a bare 5-digit ZIP through unchanged", () => {
    expect(run("90210")).toBe("90210");
  });

  test("truncates a ZIP+4 to its 5-digit prefix", () => {
    expect(run("90210-1234")).toBe("90210");
  });

  test("strips non-digit formatting before truncating", () => {
    expect(run(" 90210 ")).toBe("90210");
  });

  test("zero-pads a 4-digit New England ZIP missing its leading zero", () => {
    expect(run("2139")).toBe("02139");
  });

  test("keeps only the first 5 digits of a 9-digit ZIP+4 run together", () => {
    expect(run("902101234")).toBe("90210");
  });

  test.each([
    "00000",
    "00000-1234",
    "99999",
    "99999-0000",
    "88888",
    "00012",
    "000",
    "12",
    "0",
  ])("drops %j, a filler or a value starting 000", (input) => {
    expect(run(input)).toBeNull();
  });

  test.each([
    ["00501", "00501"],
    ["501", "00501"],
    ["01001", "01001"],
    ["99901", "99901"],
    ["88887", "88887"],
  ])("keeps %j as %j", (input, expected) => {
    expect(run(input)).toBe(expected);
  });

  test('explicit null_if "" precedes pad_left so a cleaned-empty value never pads to 00000', () => {
    // Mirrors the SSN/SSN4 blank-drop guard: pad_left would otherwise mask a value
    // that cleaned to empty as "00000". substring already nulls an empty slice, so
    // this pins the belt-and-suspenders ordering, not new coverage.
    const [t] = getDefaultStandardization(
      [{ name: "ZIP", type: "zip_code", role: "linkage", isPayload: false }],
      {
        ...minimalTerms,
        linkageFields: [{ name: "zip_code", type: "zip_code" }],
      },
    );
    const steps = t.steps ?? [];
    const emptyDropIdx = steps.findIndex(
      (s) => s.function === "null_if" && s.params?.value === "",
    );
    const padIdx = steps.findIndex((s) => s.function === "pad_left");
    expect(emptyDropIdx).toBeGreaterThanOrEqual(0);
    expect(padIdx).toBeGreaterThan(emptyDropIdx);
  });
});

// --- ZIP3 transform ----------------------------------------------------------

describe("the zip3 transform over a cleaned zip_code", () => {
  function zip3Of(raw: string) {
    const [t] = getDefaultStandardization(
      [{ name: "ZIP", type: "zip_code", role: "linkage", isPayload: false }],
      {
        ...minimalTerms,
        linkageFields: [{ name: "zip_code", type: "zip_code" }],
      },
    );
    const cleaned = runPipeline(raw, t.steps!);
    if (typeof cleaned !== "string") return cleaned;
    return runPipeline(cleaned, [{ function: "zip3" }]);
  }

  test("keeps the leading zeros of a New England ZIP", () => {
    expect(zip3Of("02139")).toBe("021");
    expect(zip3Of("2139")).toBe("021");
    expect(zip3Of("00501")).toBe("005");
  });

  test("takes the area of a ZIP+4 from its cleaned five digits", () => {
    expect(zip3Of("20057-1234")).toBe("200");
    expect(zip3Of("200571234")).toBe("200");
  });

  test("drops a value that is not a cleaned five-digit ZIP", () => {
    expect(runPipeline("2005", [{ function: "zip3" }])).toBeNull();
    expect(runPipeline("20057-1234", [{ function: "zip3" }])).toBeNull();
    expect(runPipeline("ABCDE", [{ function: "zip3" }])).toBeNull();
    expect(runPipeline("", [{ function: "zip3" }])).toBeNull();
    expect(zip3Of("abc")).toBeNull();
  });
});

// --- State and county pipelines ----------------------------------------------

function runDefault(type: "state" | "county", input: string) {
  const [t] = getDefaultStandardization(
    [{ name: "COL", type, role: "linkage", isPayload: false }],
    { ...minimalTerms, linkageFields: [{ name: type, type }] },
  );
  return runPipeline(input, t.steps!);
}

describe("default state pipeline", () => {
  test("state_code alone folds letter case but no other spelling", () => {
    const stateCode = [{ function: "state_code" }];
    expect(runPipeline("maryland", stateCode)).toBe("MD");
    expect(runPipeline("Md", stateCode)).toBe("MD");
    expect(runPipeline("NEW  YORK", stateCode)).toBeNull();
    expect(runPipeline("D.C.", stateCode)).toBeNull();
  });

  test.each([
    ["Maryland", "MD"],
    ["MARYLAND", "MD"],
    ["mArYlAnD", "MD"],
    ["MD", "MD"],
    ["md", "MD"],
    [" New   York ", "NY"],
    ["District of Columbia", "DC"],
    ["D.C.", "DC"],
    ["Puerto Rico", "PR"],
    ["U.S. Virgin Islands", "VI"],
    ["Virgin Islands", "VI"],
    ["Guam", "GU"],
  ])("keeps %j as %j", (input, expected) => {
    expect(runDefault("state", input)).toBe(expected);
  });

  test.each([
    "Calif",
    "Ontario",
    "ZZ",
    "FM",
    "AE",
    "Marylandd",
    "Washington DC",
    "",
    "   ",
  ])("drops %j", (input) => {
    expect(runDefault("state", input)).toBeNull();
  });
});

describe("default county pipeline", () => {
  test.each([
    ["Montgomery County", "MONTGOMERY"],
    ["MONTGOMERY COUNTY", "MONTGOMERY"],
    ["montgomery county", "MONTGOMERY"],
    ["Montgomery", "MONTGOMERY"],
    ["Montgomery Co.", "MONTGOMERY CO"],
    ["Prince George's County", "PRINCE GEORGES"],
    ["St. Mary's", "ST MARYS"],
    ["Miami-Dade County", "MIAMI DADE"],
    ["Miami–Dade County", "MIAMI DADE"],
    ["County of Los Angeles", "LOS ANGELES"],
    ["Doña Ana County", "DONA ANA"],
    ["  Fairfax   County  ", "FAIRFAX"],
  ])("keeps %j as %j", (input, expected) => {
    expect(runDefault("county", input)).toBe(expected);
  });

  test.each(["", "   ", "County", "COUNTY", "..."])("drops %j", (input) => {
    expect(runDefault("county", input)).toBeNull();
  });
});

// --- inferDateFormat ---------------------------------------------------------

describe("inferDateFormat — format identification", () => {
  test("identifies MM/DD/YYYY", () => {
    expect(inferDateFormat(["01/15/1990", "12/31/2000", "06/28/1975"])).toBe(
      "MM/DD/YYYY",
    );
  });

  test("identifies YYYY-MM-DD", () => {
    expect(inferDateFormat(["1990-01-15", "2000-12-31", "1975-06-28"])).toBe(
      "YYYY-MM-DD",
    );
  });

  test("identifies YYYYMMDD", () => {
    expect(inferDateFormat(["19900115", "20001231", "19750628"])).toBe(
      "YYYYMMDD",
    );
  });

  test("identifies MM-DD-YYYY", () => {
    expect(inferDateFormat(["01-15-1990", "12-31-2000", "06-28-1975"])).toBe(
      "MM-DD-YYYY",
    );
  });

  test("identifies MM/DD/YY", () => {
    expect(inferDateFormat(["01/15/90", "12/31/00", "06/28/75"])).toBe(
      "MM/DD/YY",
    );
  });

  test("identifies YYYY/MM/DD", () => {
    expect(inferDateFormat(["1990/01/15", "2000/12/31", "1975/06/28"])).toBe(
      "YYYY/MM/DD",
    );
  });

  test("identifies DD/MM/YYYY when day > 12 disambiguates from MM/DD/YYYY", () => {
    expect(inferDateFormat(["13/05/1990", "21/03/1985", "28/12/2000"])).toBe(
      "DD/MM/YYYY",
    );
  });

  test("identifies DD-MM-YYYY when day > 12 disambiguates", () => {
    expect(inferDateFormat(["13-05-1990", "21-03-1985", "28-12-2000"])).toBe(
      "DD-MM-YYYY",
    );
  });

  test("infers MMDDYYYY, and the date_of_birth pipeline reads it", () => {
    const column = ["01151990", "06281975", "12312000"];
    const format = inferDateFormat(column);
    expect(format).toBe("MMDDYYYY");
    expect(
      runPipeline("01151990", dateOfBirthParseSteps(format as string)),
    ).toBe("19900115");
  });

  test("identifies MMDDYYYY when month and day are both 12 or under", () => {
    expect(inferDateFormat(["10121990", "01051985", "12062000"])).toBe(
      "MMDDYYYY",
    );
  });

  test("identifies YYYYMMDD when month and day are both 12 or under", () => {
    expect(inferDateFormat(["19901012", "19850105", "20001206"])).toBe(
      "YYYYMMDD",
    );
  });

  test.each([
    ["1151990", "19900115"],
    ["9051985", "19850905"],
    ["01151990", "19900115"],
    ["151990", null],
    ["", null],
    ["   ", null],
  ])("reads %j of an MMDDYYYY column as %j", (value, expected) => {
    expect(runPipeline(value, dateOfBirthSteps("MMDDYYYY"))).toBe(expected);
  });

  test("infers MMDDYYYY from a column of seven-digit values", () => {
    expect(inferDateFormat(["1151990", "9051985", "3122000"])).toBe("MMDDYYYY");
  });

  test("infers MMDDYYYY from seven-digit values of 2011 on", () => {
    expect(inferDateFormat(["1012011", "9152012", "3052015"])).toBe("MMDDYYYY");
  });

  test("infers YYYYMMDD from a seven-digit year-first value", () => {
    expect(inferDateFormat(["1990115"])).toBe("YYYYMMDD");
  });

  test("infers MMDDYYYY from a column sorted by the number", () => {
    const column: number[] = [];
    for (let day = 0; day < 4 * 365; day += 1) {
      const [year, month, date] = new Date(Date.UTC(2011, 0, 1 + day))
        .toISOString()
        .slice(0, 10)
        .split("-");
      column.push(Number(`${month}${date}${year}`));
    }
    const values = column.sort((a, b) => a - b).map(String);
    expect(
      values.slice(0, INFER_DATE_SCAN_CAP).every((v) => v.length === 7),
    ).toBe(true);
    expect(values.at(-1)).toHaveLength(8);
    expect(inferDateFormat(values)).toBe("MMDDYYYY");
  });

  test("infers YYYYMMDD from a column with a few seven-digit values", () => {
    expect(
      inferDateFormat([
        "19900115",
        "20001231",
        "19750628",
        "9152012",
        "1990115",
      ]),
    ).toBe("YYYYMMDD");
  });

  test.each(CANDIDATE_DATE_FORMATS.filter((format) => format !== "MMDDYYYY"))(
    "pads no value before parsing %s",
    (format) => {
      expect(
        dateOfBirthParseSteps(format).map((step) => step.function),
      ).toEqual(["trim_whitespace", "remove_non_ascii", "parse_date"]);
    },
  );

  test("states pad steps an editor and a run accept", () => {
    const steps = dateOfBirthSteps("MMDDYYYY");
    expect(steps[2]).toEqual({ function: "pad_left", params: { length: 8 } });
    expect(steps.every(isStepValid)).toBe(true);
    expect(
      unusableStandardizationParts(
        [{ output: "date_of_birth", input: "DOB", steps }],
        { linkageFields: [{ name: "date_of_birth", type: "date_of_birth" }] },
      ),
    ).toEqual([]);
  });

  test("prefers MM/DD/YYYY over DD/MM/YYYY when both are consistent (all days ≤ 12)", () => {
    expect(inferDateFormat(["01/05/1990", "03/12/1985", "06/08/2000"])).toBe(
      "MM/DD/YYYY",
    );
  });
});

describe("inferDateFormat — edge cases", () => {
  test("returns undefined for an empty array", () => {
    expect(inferDateFormat([])).toBeUndefined();
  });

  test("returns undefined when all values are empty strings", () => {
    expect(inferDateFormat(["", "  ", ""])).toBeUndefined();
  });

  test("returns undefined when no format reaches the parse threshold", () => {
    expect(
      inferDateFormat(["foo", "bar", "baz", "qux", "quux"]),
    ).toBeUndefined();
  });

  test("ignores empty strings when computing the parse fraction", () => {
    const values = ["01/15/1990", "", "12/31/2000", "  ", "06/28/1975"];
    expect(inferDateFormat(values)).toBe("MM/DD/YYYY");
  });

  test("handles whitespace-padded values", () => {
    expect(inferDateFormat(["  01/15/1990  ", "  12/31/2000  "])).toBe(
      "MM/DD/YYYY",
    );
  });

  test("rejects calendar-invalid dates, not just format mismatches", () => {
    // Month 13 is syntactically MM/DD/YYYY-like but not a valid date.
    expect(inferDateFormat(["13/32/1990", "14/29/2000"])).toBeUndefined();
  });

  test("a 7-digit value is read as YYYYMMDD, as the pipeline reads it", () => {
    expect(inferDateFormat(["1990115", "2000631"])).toBe("YYYYMMDD");
    expect(
      runPipeline("1990115", dateOfBirthParseSteps("YYYYMMDD")),
    ).not.toBeNull();
  });
});

describe("inferDateFormat — agreement with the date_of_birth parsing steps", () => {
  const probes = [
    "01/15/1990",
    "1/2/1990",
    "1/2/199",
    "1/2/90",
    "01/15/19900",
    "1990-1-2",
    "19900102",
    "01021990",
    "1990115",
    "1151990",
    "02/30/1990",
    "13/01/1990",
    "31-12-2000",
    "1990/02/29",
    " 01/15/1990 ",
    "01/15/1990\u00a0",
  ];

  test.each(probes)(
    "%j infers the first candidate whose pipeline keeps it",
    (value) => {
      const kept = CANDIDATE_DATE_FORMATS.find(
        (format) => runPipeline(value, dateOfBirthParseSteps(format)) !== null,
      );
      expect(inferDateFormat([value])).toBe(kept);
    },
  );

  test("a pre-1900 date still shows its layout, so the screens do not change the inferred format", () => {
    const column = ["03/04/1990", "05/06/1985", "13/05/1850", "13/06/1850"];
    const format = inferDateFormat(column);
    expect(format).toBe("DD/MM/YYYY");
    const [t] = getDefaultStandardization(
      [
        {
          name: "DOB",
          type: "date_of_birth",
          role: "linkage",
          isPayload: false,
        },
      ],
      {
        ...minimalTerms,
        linkageFields: [{ name: "date_of_birth", type: "date_of_birth" }],
      },
      { dateInputFormat: format },
    );
    expect(runPipeline("03/04/1990", t.steps!)).toBe("19900403");
    expect(runPipeline("13/05/1850", t.steps!)).toBeNull();
  });

  test("a 3-digit year parses under no candidate", () => {
    expect(inferDateFormat(["1/2/199"])).toBeUndefined();
  });
});

describe("inferDateFormat — outliers", () => {
  // Month/day/4-digit-year values with days above 12, so MM/DD/YYYY is the
  // only layout that reads all of them.
  const usDates = (count: number): Array<string> =>
    Array.from(
      { length: count },
      (_, i) => `${(i % 12) + 1}/${(i % 16) + 13}/19${50 + (i % 50)}`,
    );

  test("one 3-digit-year typo does not select MM/DD/YY", () => {
    const values = ["01/15/1990", "1/2/199", "02/20/1985", "12/31/1970"];
    expect(inferDateFormatWithCounts(values)).toEqual({
      format: "MM/DD/YYYY",
      scanned: 4,
      unparsed: 1,
    });
  });

  test("one 2-digit-year value does not select MM/DD/YY", () => {
    const values = [...usDates(20), "3/4/85", ...usDates(20)];
    expect(inferDateFormatWithCounts(values)).toEqual({
      format: "MM/DD/YYYY",
      scanned: 41,
      unparsed: 1,
    });
  });

  test("one day-first value does not select DD/MM/YYYY", () => {
    const values = ["13/01/1990", ...usDates(20)];
    expect(inferDateFormatWithCounts(values)).toEqual({
      format: "MM/DD/YYYY",
      scanned: 21,
      unparsed: 1,
    });
  });

  test("an outlier late in the scan does not select its format", () => {
    const values = usDates(1009);
    values[998] = "1/2/199";
    expect(inferDateFormatWithCounts(values)).toEqual({
      format: "MM/DD/YYYY",
      scanned: INFER_DATE_SCAN_CAP,
      unparsed: 1,
    });
  });

  test("noise supports no candidate and is counted as unparsed", () => {
    const values = ["unknown", ...usDates(3), "n/a"];
    expect(inferDateFormatWithCounts(values)).toEqual({
      format: "MM/DD/YYYY",
      scanned: 5,
      unparsed: 2,
    });
  });

  test("a column split evenly between two layouts infers no format", () => {
    const values = ["1990-01-15", "1985-06-28", ...usDates(2)];
    expect(inferDateFormatWithCounts(values)).toEqual({
      scanned: 4,
      unparsed: 4,
    });
  });

  test("a format parsing a bare majority of the dates is inferred", () => {
    const values = ["1990-01-15", "1985-06-28", ...usDates(3)];
    expect(inferDateFormat(values)).toBe("MM/DD/YYYY");
  });

  test("the incremental inferrer stops accepting at the scan cap", () => {
    const inferrer = createDateFormatInferrer();
    const accepted = usDates(INFER_DATE_SCAN_CAP + 5).map((value) =>
      inferrer.add(value),
    );
    expect(accepted.indexOf(false)).toBe(INFER_DATE_SCAN_CAP - 1);
    expect(inferrer.add("")).toBe(false);
    expect(inferrer.result().scanned).toBe(INFER_DATE_SCAN_CAP);
  });
});

describe("inferDateFormat — scanning", () => {
  test("returns the correct format for a column larger than the scan cap", () => {
    const values = Array.from({ length: INFER_DATE_SCAN_CAP * 4 }, (_, i) => {
      const year = 1950 + (i % 50);
      const month = String((i % 12) + 1).padStart(2, "0");
      const day = String((i % 28) + 1).padStart(2, "0");
      return `${month}/${day}/${year}`;
    });
    expect(inferDateFormat(values)).toBe("MM/DD/YYYY");
  });

  test("skips non-date values and continues scanning", () => {
    // Leading non-date rows are skipped (no candidate matches them); valid
    // dates that follow still narrow the candidate set normally.
    const junk = Array.from({ length: 100 }, () => "not-a-date");
    const dates = Array.from({ length: 100 }, (_, i) => {
      const month = String((i % 12) + 1).padStart(2, "0");
      const day = String((i % 28) + 1).padStart(2, "0");
      return `${month}/${day}/2000`;
    });
    expect(inferDateFormat([...junk, ...dates])).toBe("MM/DD/YYYY");
  });

  test("covers all formats in CANDIDATE_DATE_FORMATS", () => {
    // Smoke-test that every exported candidate can be identified from clean
    // data.
    const samples: Record<string, string[]> = {
      "MM/DD/YYYY": ["01/15/1990", "06/28/1975", "12/31/2000"],
      "YYYY-MM-DD": ["1990-01-15", "1975-06-28", "2000-12-31"],
      YYYYMMDD: ["19900115", "19750628", "20001231"],
      MMDDYYYY: ["01151990", "06281975", "12312000"],
      "MM-DD-YYYY": ["01-15-1990", "06-28-1975", "12-31-2000"],
      "MM/DD/YY": ["01/15/90", "06/28/75", "12/31/00"],
      "YYYY/MM/DD": ["1990/01/15", "1975/06/28", "2000/12/31"],
      "DD/MM/YYYY": ["15/01/1990", "28/06/1975", "31/12/2000"],
      "DD-MM-YYYY": ["15-01-1990", "28-06-1975", "31-12-2000"],
    };
    for (const fmt of CANDIDATE_DATE_FORMATS) {
      expect(inferDateFormat(samples[fmt]), `format: ${fmt}`).toBe(fmt);
    }
  });

  test("interleaved empties do not consume the scan budget", () => {
    // Empties are skipped lazily and must not spend the cap: a run of empty
    // values longer than INFER_DATE_SCAN_CAP, followed by real dates, must still
    // infer. If empties counted toward the cap the budget would be exhausted
    // before any date was reached and the result would be undefined.
    const values = [
      ...Array.from({ length: INFER_DATE_SCAN_CAP * 2 }, () => ""),
      "01/15/1990",
      "12/31/2000",
      "06/28/1975",
    ];
    expect(inferDateFormat(values)).toBe("MM/DD/YYYY");
  });

  test("consumes the source lazily, stopping at the scan cap", () => {
    // All days and months <= 12 keep both MM/DD/YYYY and DD/MM/YYYY alive, so the
    // candidate set never narrows to one and the cap alone governs how far we
    // scan. The generator can yield far past the cap; inferDateFormat must stop
    // pulling at INFER_DATE_SCAN_CAP rather than draining the whole source -- the
    // property that lets a large file be scanned without materializing its column.
    let yielded = 0;
    function* ambiguousDates(): Generator<string> {
      for (let i = 0; i < INFER_DATE_SCAN_CAP * 3; i++) {
        yielded++;
        yield "01/05/1990";
      }
    }
    expect(inferDateFormat(ambiguousDates())).toBe("MM/DD/YYYY");
    expect(yielded).toBeLessThanOrEqual(INFER_DATE_SCAN_CAP + 1);
  });
});

describe("columnValues", () => {
  test("yields each row's value for the named column", () => {
    expect([...columnValues([{ dob: "a" }, { dob: "b" }], "dob")]).toEqual([
      "a",
      "b",
    ]);
  });

  test("yields the empty string for a row missing the column", () => {
    expect([
      ...columnValues([{ dob: "a" }, { other: "x" }, { dob: "c" }], "dob"),
    ]).toEqual(["a", "", "c"]);
  });

  test("is lazy: pulls a row only as the consumer advances", () => {
    let yielded = 0;
    function* rows(): Generator<Record<string, string>> {
      for (let i = 0; i < 100; i++) {
        yielded++;
        yield { dob: "01/15/1990" };
      }
    }
    const gen = columnValues(rows(), "dob");
    gen.next();
    gen.next();
    expect(yielded).toBe(2);
  });
});

// --- getDefaultStandardization -- dateInputFormat option ---------------------

describe("getDefaultStandardization — dateInputFormat option", () => {
  const dobTerms: LinkageTerms = {
    ...minimalTerms,
    linkageFields: [{ name: "date_of_birth", type: "date_of_birth" }],
  };
  const dobMeta = [
    {
      name: "DOB",
      type: "date_of_birth" as const,
      role: "linkage" as const,
      isPayload: false,
    },
  ];

  test("defaults to MM/DD/YYYY when no option is provided", () => {
    const [t] = getDefaultStandardization(dobMeta, dobTerms);
    expect(runPipeline("01/15/1990", t.steps!)).toBe("19900115");
    expect(runPipeline("1990-01-15", t.steps!)).toBeNull();
  });

  test("uses the provided dateInputFormat", () => {
    const [t] = getDefaultStandardization(dobMeta, dobTerms, {
      dateInputFormat: "YYYY-MM-DD",
    });
    expect(runPipeline("1990-01-15", t.steps!)).toBe("19900115");
    expect(runPipeline("01/15/1990", t.steps!)).toBeNull();
  });

  test("YYYYMMDD input format round-trips correctly", () => {
    const [t] = getDefaultStandardization(dobMeta, dobTerms, {
      dateInputFormat: "YYYYMMDD",
    });
    expect(runPipeline("19900115", t.steps!)).toBe("19900115");
  });

  test("a two-digit-year (MM/DD/YY) DOB column standardizes to non-empty keys", () => {
    // The default/recommended path binds parse_date with the inferred MM/DD/YY
    // format; the YY token parses, so a two-digit-year DOB column produces key
    // values rather than emptying. The year resolves against the fixed 1969-2068
    // window: 90 -> 1990, and 00 -> 2000.
    const [t] = getDefaultStandardization(dobMeta, dobTerms, {
      dateInputFormat: "MM/DD/YY",
    });
    expect(runPipeline("01/15/90", t.steps!)).toBe("19900115");
    expect(runPipeline("12/31/00", t.steps!)).toBe("20001231");
    expect(runPipeline("not-a-date", t.steps!)).toBeNull();
  });

  test("the inferred format for a 2-digit-year column feeds the default pipeline end to end", () => {
    // Inference selects MM/DD/YY for two-digit data (see inferDateFormat tests),
    // and the format it selects is one the pipeline tokenizes, so the bound
    // pipeline matches what it parses rather than dropping every record.
    const values = ["01/15/90", "12/31/00", "06/28/75"];
    const dateInputFormat = inferDateFormat(values);
    expect(dateInputFormat).toBe("MM/DD/YY");
    const [t] = getDefaultStandardization(dobMeta, dobTerms, {
      dateInputFormat,
    });
    for (const value of values)
      expect(runPipeline(value, t.steps!), `input ${value}`).not.toBeNull();
  });

  test("two parties with different clocks produce identical keys for a 2-digit-year DOB", () => {
    // The pivot is a fixed protocol constant, not a clock read: standardize the
    // same two-digit-year DOB under two wildly different local clocks and require
    // byte-identical output. A per-party clock read would split a boundary year
    // across centuries and miss the match; the constant makes them agree by
    // construction. Definitional here, but it stands as a regression guard against
    // any clock read sneaking back into the default path.
    const keyUnderClock = (isoNow: string) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(isoNow));
      try {
        const [t] = getDefaultStandardization(dobMeta, dobTerms, {
          dateInputFormat: "MM/DD/YY",
        });
        return runPipeline("06/15/40", t.steps!);
      } finally {
        vi.useRealTimers();
      }
    };
    const keyA = keyUnderClock("2099-01-01T00:00:00Z");
    const keyB = keyUnderClock("2000-01-01T00:00:00Z");
    expect(keyA).toBe("20400615");
    expect(keyB).toBe(keyA);
  });

  test("non-date types are unaffected by dateInputFormat", () => {
    const terms: LinkageTerms = {
      ...minimalTerms,
      linkageFields: [{ name: "ssn", type: "ssn" }],
    };
    const meta = [
      {
        name: "SSN",
        type: "ssn" as const,
        role: "linkage" as const,
        isPayload: false,
      },
    ];
    const withOpt = getDefaultStandardization(meta, terms, {
      dateInputFormat: "YYYY-MM-DD",
    });
    const withoutOpt = getDefaultStandardization(meta, terms);
    expect(withOpt).toEqual(withoutOpt);
  });
});
