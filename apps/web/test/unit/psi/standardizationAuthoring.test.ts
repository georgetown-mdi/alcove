import { describe, expect, test } from "vitest";

import {
  STANDARDIZATION_FUNCTION_DESCRIPTORS,
  runPipeline,
} from "@alcove/standardization/standardization";
import { FAN_OUT_FUNCTION_NAMES } from "@alcove/linkage-terms/fanOutFunctions";
import { descriptorFor } from "@alcove/standardization/standardizationStepParams";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { lastNameColumn } from "@alcove/standardization/personColumns";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { safeParseStandardization } from "@alcove/linkage-terms/standardizationSchema";
import { stepCanEmptyRealizedValue } from "@alcove/standardization/linkageSatisfiability";

import {
  EXPERT_FUNCTION_GROUPS_FAN_OUT_ONLY,
  INERT_COALESCE_ADVICE,
  STANDARDIZATION_EXPERT_FUNCTION_GROUPS,
  STANDARDIZATION_FUNCTION_GROUPS,
  applyCleaningSettingsOverrides,
  applyInputOverrides,
  applyStepOverrides,
  authorableFunctionNames,
  cleaningSettingsOf,
  expertFunctionNames,
  functionDisplay,
  halfFilledLastNameRuleNotice,
  inertCoalesceCause,
  isMaxPeoplePerValueValid,
  lastNameCleaningSteps,
  lastNameRuleEntryCleaned,
  lastNameRuleEntryNotice,
  lastNameRuleLastNameNotice,
  maxPeoplePerValueText,
  nullIfLastNameFromLists,
  nullIfLastNameText,
  stepLabel,
  stepSettingsText,
  transformationWithCleaningSettings,
} from "../../../src/psi/standardizationAuthoring.js";

import type {
  LinkageField,
  LinkageTerms,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { ColumnMetadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import type { FieldStepOverride } from "../../../src/psi/standardizationAuthoring.js";

describe("function grouping parity with the descriptor table", () => {
  // The grouping is the add menu's source of truth; pin it to the descriptor
  // table in both directions so an added standard-tier function cannot ship
  // without a group, and a regex-tier (deferred expert tier) function cannot leak
  // into the menu.
  const standardTierNames = Object.values(STANDARDIZATION_FUNCTION_DESCRIPTORS)
    .filter((d) => d.tier === "standard")
    .map((d) => d.name);

  test("offers exactly the standard-tier functions", () => {
    expect([...authorableFunctionNames].sort()).toEqual(
      [...standardTierNames].sort(),
    );
  });

  test("the standard menu excludes every regex-tier function (those are gated to the expert menu)", () => {
    const regexTier = Object.values(STANDARDIZATION_FUNCTION_DESCRIPTORS)
      .filter((d) => d.tier === "regex")
      .map((d) => d.name);
    expect(regexTier.length).toBeGreaterThan(0);
    for (const name of regexTier)
      expect(authorableFunctionNames.has(name)).toBe(false);
  });

  test("lists each function in exactly one group", () => {
    const flat = STANDARDIZATION_FUNCTION_GROUPS.flatMap(
      (g) => g.functionNames,
    );
    expect(flat.length).toBe(new Set(flat).size);
  });

  test("coalesce's editor copy states the descriptor's condition, in plain language", () => {
    const display = functionDisplay("coalesce");
    const descriptor = STANDARDIZATION_FUNCTION_DESCRIPTORS["coalesce"];
    // The description IS the descriptor's, not a paraphrase of it, so a later
    // correction there cannot leave this surface asserting a behavior coalesce
    // does not have.
    expect(display.blurb).toBe(descriptor.blurb);
    // The label stays plain language rather than the SQL term the descriptor
    // has, and states the condition the descriptor's does: a value an earlier
    // rule of the same pipeline emptied -- not an absent or empty input, which
    // never reaches the step.
    expect(display.label).not.toBe(descriptor.label);
    expect(display.label.toLowerCase()).toContain("rule emptied the value");
  });

  test("every other function's label and blurb are the descriptor's own", () => {
    // coalesce is the single label override; nothing else restates the
    // descriptor's copy, so a correction in the descriptor table reaches the
    // menu unaided.
    for (const name of authorableFunctionNames) {
      if (name === "coalesce") continue;
      const descriptor = STANDARDIZATION_FUNCTION_DESCRIPTORS[name];
      expect(functionDisplay(name)).toEqual({
        label: descriptor.label,
        blurb: descriptor.blurb,
      });
    }
  });

  test("a step's label states the built-in two-character filter in plain words, and any other step as its function", () => {
    expect(
      stepLabel({ function: "filter_regex", params: { pattern: "^.{2,}$" } }),
    ).toBe("Keep values of at least two characters");
    for (const step of [
      { function: "filter_regex", params: { pattern: "^.{3,}$" } },
      { function: "filter_regex", params: { pattern: "^.{2,}$", extra: "" } },
      { function: "filter_regex" },
      { function: "to_upper_case" },
    ])
      expect(stepLabel(step)).toBe(functionDisplay(step.function).label);
  });

  test("an unrecognized (imported) function name is sanitized for display", () => {
    // The add-step menu only offers descriptor-backed functions, but an imported
    // linkage-terms document has a free-text transform `function`. An
    // unrecognized name falls back to the raw name as its label -- which the editor
    // renders as text and into aria-labels -- so it must be sanitized: a bidi /
    // control / homoglyph payload must not survive into the DOM to spoof a benign
    // function name.
    // Construct the payload from code points so the test source stays ASCII.
    const rlo = String.fromCharCode(0x202e); // right-to-left override (bidi)
    const bel = String.fromCharCode(0x07); // a C0 control char
    const hostile = `to_upper_case${rlo}evomer${bel}`;
    const display = functionDisplay(hostile);
    // The raw bidi-override and control code points must not survive the render.
    expect(display.label).not.toContain(rlo);
    expect(display.label).not.toContain(bel);
    // The printable ASCII prefix is preserved; the dangerous bytes are escaped.
    expect(display.label).toContain("to_upper_case");
  });
});

describe("expert (regex-tier) function grouping parity with the descriptor table", () => {
  // The gated expert menu is the raw-pattern add-step source of truth; pin it to
  // the descriptor table's regex tier in both directions so an added regex-tier
  // function cannot ship without an expert group, and a standard-tier function
  // cannot leak into the expert menu.
  const regexTierNames = Object.values(STANDARDIZATION_FUNCTION_DESCRIPTORS)
    .filter((d) => d.tier === "regex")
    .map((d) => d.name);

  test("offers exactly the regex-tier functions", () => {
    expect([...expertFunctionNames].sort()).toEqual([...regexTierNames].sort());
  });

  test("is disjoint from the standard menu", () => {
    for (const name of expertFunctionNames)
      expect(authorableFunctionNames.has(name)).toBe(false);
  });

  test("lists each expert function in exactly one group", () => {
    const flat = STANDARDIZATION_EXPERT_FUNCTION_GROUPS.flatMap(
      (g) => g.functionNames,
    );
    expect(flat.length).toBe(new Set(flat).size);
  });
});

describe("the add menu offers the fan-out family", () => {
  test("offers every function the library classes as fan-out", () => {
    // Read from @alcove/linkage-terms's own list, so a producer added there must reach the menu.
    expect(FAN_OUT_FUNCTION_NAMES.length).toBeGreaterThan(0);
    for (const name of FAN_OUT_FUNCTION_NAMES)
      expect(
        authorableFunctionNames.has(name) || expertFunctionNames.has(name),
      ).toBe(true);
  });

  test("labels each fan-out function from its descriptor", () => {
    for (const name of FAN_OUT_FUNCTION_NAMES) {
      expect(descriptorFor(name)).toBeDefined();
      expect(functionDisplay(name).label).not.toBe(name);
    }
  });

  test("the key-element menu offers the fan-out functions and no other raw pattern", () => {
    expect(
      EXPERT_FUNCTION_GROUPS_FAN_OUT_ONLY.flatMap(
        (group) => group.functionNames,
      ).sort(),
    ).toEqual([...FAN_OUT_FUNCTION_NAMES].sort());
  });
});

describe("a coalesce that substitutes nothing where it sits", () => {
  const withDefault = { function: "coalesce", params: { default: "Z" } };
  // What the step editor shows across a pipeline: advice on any row whose
  // coalesce substitutes nothing against the steps ahead of it.
  const pipelineHasInertCoalesce = (steps: ReadonlyArray<TransformStep>) =>
    steps.some(
      (step, index) =>
        inertCoalesceCause(step, steps.slice(0, index)) !== undefined,
    );

  test("a coalesce in first position substitutes nothing", () => {
    // A pipeline starts from a non-null string, so a coalesce reached with a
    // value still in hand returns it untouched; a record whose field is absent
    // never enters the pipeline at all. Nothing ahead of the step can have
    // emptied anything, so the fault is its position, not its default.
    expect(inertCoalesceCause(withDefault, [])).toBe("no-emptying-rule");
    expect(pipelineHasInertCoalesce([withDefault])).toBe(true);
  });

  test("a coalesce preceded only by value-preserving steps substitutes nothing", () => {
    // Every step ahead of it returns a value for every value it is handed, so
    // the substituting branch is never reached. Adding the default does not fix
    // it, which is why the position is the cause reported.
    const preceding = [
      { function: "trim_whitespace" },
      { function: "to_upper_case" },
      { function: "pad_left", params: { length: 9, char: "0" } },
    ];
    expect(inertCoalesceCause(withDefault, preceding)).toBe("no-emptying-rule");
    expect(pipelineHasInertCoalesce([...preceding, withDefault])).toBe(true);
  });

  test("a coalesce after a step that can empty a value substitutes, and raises nothing", () => {
    const preceding = [
      { function: "trim_whitespace" },
      { function: "null_if", params: { values: ["X"] } },
    ];
    expect(inertCoalesceCause(withDefault, preceding)).toBeUndefined();
    expect(pipelineHasInertCoalesce([...preceding, withDefault])).toBe(false);
  });

  test("moving an emptying step ahead of the coalesce clears the advisory", () => {
    // The editor re-derives the verdict per position on every render, so a
    // reorder is what clears it -- the same flip the runtime makes.
    const nullIf = { function: "null_if", params: { values: ["X"] } };
    expect(pipelineHasInertCoalesce([withDefault, nullIf])).toBe(true);
    expect(pipelineHasInertCoalesce([nullIf, withDefault])).toBe(false);
  });

  test("a coalesce declaring no default substitutes nothing either", () => {
    // The editor's own `default` control is a text input, so a coalesce with no
    // default arrives on an imported document; the library runs it as a
    // pass-through, so the surface must not claim a substitution. Reported
    // against the default rather than the position, because an emptying rule
    // already precedes it.
    const preceding = [{ function: "null_if", params: { values: ["X"] } }];
    expect(inertCoalesceCause({ function: "coalesce" }, preceding)).toBe(
      "no-text-default",
    );
  });

  test("the position half is the library's own classification, not a second list here", () => {
    // Every function the library classes as value-preserving leaves a coalesce
    // after it inert, and every other one rescues it. Driven over the whole
    // descriptor table so an added function is covered here with no edit -- the
    // web surface reads the verdict and restates no rule of its own.
    for (const name of Object.keys(STANDARDIZATION_FUNCTION_DESCRIPTORS)) {
      const canEmpty = stepCanEmptyRealizedValue({ function: name });
      expect(
        pipelineHasInertCoalesce([{ function: name }, withDefault]),
        name,
      ).toBe(!canEmpty);
    }
  });

  test("no other function raises the advisory", () => {
    for (const name of Object.keys(STANDARDIZATION_FUNCTION_DESCRIPTORS)) {
      if (name === "coalesce") continue;
      expect(inertCoalesceCause({ function: name }, []), name).toBeUndefined();
    }
    expect(
      inertCoalesceCause({ function: "totally_unknown" }, []),
    ).toBeUndefined();
  });

  test("each cause has advice naming the remedy that reaches it", () => {
    expect(INERT_COALESCE_ADVICE["no-emptying-rule"]).toBe(
      "This default is never used: no step before it can leave a value empty. " +
        "Move it after a step that can, or remove it.",
    );
    expect(INERT_COALESCE_ADVICE["no-text-default"]).toContain("text default");
  });
});

describe("the settings beside a field's steps", () => {
  test.each([undefined, 1, 5, Number.MAX_SAFE_INTEGER])(
    "a limit of %j is one the configuration schema reads",
    (limit) => {
      expect(isMaxPeoplePerValueValid(limit)).toBe(true);
      expect(
        safeParseStandardization([
          { output: "ssn", input: "ssn", max_people_per_value: limit },
        ]).success,
      ).toBe(true);
    },
  );

  test.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, "3", null])(
    "a limit of %j is one the configuration schema refuses",
    (limit) => {
      expect(isMaxPeoplePerValueValid(limit)).toBe(false);
      expect(
        safeParseStandardization([
          { output: "ssn", input: "ssn", max_people_per_value: limit },
        ]).success,
      ).toBe(false);
    },
  );

  test("two empty lists state no last-name rule, and either list alone states one", () => {
    expect(nullIfLastNameFromLists([], [])).toBeUndefined();
    expect(nullIfLastNameFromLists(["JOHN"], [])).toEqual({
      values: ["JOHN"],
      lastNames: [],
    });
    expect(nullIfLastNameFromLists([], ["DOE"])).toEqual({
      values: [],
      lastNames: ["DOE"],
    });
  });

  test("a rule with exactly one list filled is noted as dropping nothing", () => {
    expect(halfFilledLastNameRuleNotice([], [])).toBeUndefined();
    expect(halfFilledLastNameRuleNotice(["JOHN"], ["DOE"])).toBeUndefined();
    expect(halfFilledLastNameRuleNotice(["JOHN"], [])).toBe(
      "Add at least one last name, or this rule drops nothing.",
    );
    expect(halfFilledLastNameRuleNotice([], ["DOE"])).toBe(
      "Add at least one value, or this rule drops nothing.",
    );
  });

  test("a value entry the field's cleaning changes is reported with what it becomes", () => {
    const upper = [{ function: "to_upper_case" }];
    expect(lastNameRuleEntryCleaned("JOHN", upper)).toBeUndefined();
    expect(lastNameRuleEntryCleaned("john", [])).toBeUndefined();
    expect(lastNameRuleEntryCleaned("john", upper)).toBe("JOHN");
    expect(lastNameRuleEntryNotice("john", "JOHN")).toBe(
      'This field\'s cleaning turns "john" into "JOHN", so it never matches. Enter "JOHN" instead.',
    );

    const dropped = lastNameRuleEntryCleaned("NONE", [
      { function: "null_if", params: { value: "NONE" } },
    ]);
    expect(dropped).toBeNull();
    expect(lastNameRuleEntryNotice("NONE", null)).toBe(
      'This field\'s cleaning drops "NONE", so it never matches. Remove it.',
    );

    const split = lastNameRuleEntryCleaned("ANN-MARIE", [
      { function: "split_on", params: { delimiter: "-" } },
    ]);
    expect(split).toEqual(new Set(["ANN", "MARIE"]));
    if (split === undefined) throw new Error("expected a split entry");
    expect(lastNameRuleEntryNotice("ANN-MARIE", split)).toBe(
      'This field\'s cleaning splits "ANN-MARIE" into "ANN", "MARIE", so it never matches. Enter each part on its own instead.',
    );
  });

  test("a value entry is not checked against a step that cannot run yet", () => {
    expect(
      lastNameRuleEntryCleaned("john", [
        { function: "to_upper_case" },
        { function: "pad_left" },
      ]),
    ).toBeUndefined();
  });

  const stated: Standardization[number] = {
    output: "first_name",
    input: "fname",
    steps: [{ function: "to_upper_case" }],
    maxPeoplePerValue: 2,
    nullIfLastName: { values: ["JOHN"], lastNames: ["DOE"] },
  };

  test("the settings a transformation states are read without its binding or steps", () => {
    expect(cleaningSettingsOf(stated)).toEqual({
      maxPeoplePerValue: 2,
      nullIfLastName: { values: ["JOHN"], lastNames: ["DOE"] },
    });
    expect(
      cleaningSettingsOf({ output: "dob", input: "dob", steps: [] }),
    ).toEqual({});
  });

  test("replacing the settings keeps the binding and steps and removes what is left out", () => {
    expect(
      transformationWithCleaningSettings(stated, { maxPeoplePerValue: 4 }),
    ).toEqual({
      output: "first_name",
      input: "fname",
      steps: [{ function: "to_upper_case" }],
      maxPeoplePerValue: 4,
    });
    const cleared = transformationWithCleaningSettings(stated, {});
    expect(cleared).not.toHaveProperty("maxPeoplePerValue");
    expect(cleared).not.toHaveProperty("nullIfLastName");
    expect(
      transformationWithCleaningSettings(stated, {
        maxPeoplePerValue: undefined,
        nullIfLastName: undefined,
      }),
    ).toEqual(cleared);
  });

  test("a settings override replaces a field's settings whatever column it reads", () => {
    const base: Standardization = [
      stated,
      { output: "email", input: "mail", steps: [], maxPeoplePerValue: 5 },
    ];
    const result = applyCleaningSettingsOverrides(
      base,
      new Map([["first_name", { maxPeoplePerValue: 3 }]]),
    );
    expect(result).toEqual([
      {
        output: "first_name",
        input: "fname",
        steps: [{ function: "to_upper_case" }],
        maxPeoplePerValue: 3,
      },
      base[1],
    ]);
    expect(applyCleaningSettingsOverrides(base, new Map())).toEqual(base);
  });
});

describe("the last names a last-name rule lists", () => {
  const terms: LinkageTerms = {
    version: "1.0.0",
    identity: "party",
    date: "2026-01-01",
    algorithm: "psi",
    linkageStrategy: "cascade",
    output: { expectsOutput: true, shareWithPartner: true },
    deduplicate: false,
    linkageFields: [
      { name: "first_name", type: "first_name" },
      { name: "last_name", type: "last_name" },
      { name: "date_of_birth", type: "date_of_birth" },
    ],
    linkageKeys: [
      {
        name: "names",
        elements: [{ field: "first_name" }, { field: "last_name" }],
      },
    ],
  };
  const metadata: Array<ColumnMetadata> = [
    { name: "given", type: "first_name", role: "linkage", isPayload: false },
    { name: "surname", type: "last_name", role: "linkage", isPayload: false },
    { name: "dob", type: "date_of_birth", role: "linkage", isPayload: false },
  ];
  const rawRows = [
    { given: "Jane", surname: "Doe", dob: "1990-02-03" },
    { given: "John", surname: "Roe", dob: "1985-11-30" },
  ];
  const defaults = getDefaultStandardization(metadata, terms);
  const ownLastName: Standardization = defaults.map((transformation) =>
    transformation.output === "last_name"
      ? { ...transformation, steps: [{ function: "trim_whitespace" }] }
      : transformation,
  );

  test.each([
    ["the party's own last-name transformation", ownLastName],
    [
      "the default last-name cleaning",
      defaults.filter((t) => t.output !== "last_name"),
    ],
  ])("are cleaned with the steps the run chooses: %s", (_, standardization) => {
    const steps = lastNameCleaningSteps(
      standardization,
      metadata,
      terms.linkageFields,
    );
    expect(steps).toEqual(
      lastNameColumn(standardization, metadata, terms, rawRows)?.steps,
    );
    expect(steps).toBeDefined();
  });

  test("are cleaned with no steps where the party has no last name column", () => {
    const withoutLastName = metadata.filter((c) => c.type !== "last_name");
    expect(
      lastNameCleaningSteps(defaults, withoutLastName, terms.linkageFields),
    ).toBeUndefined();
  });

  test("an entry the last-name cleaning changes is reported with the form it cleans to", () => {
    const steps = lastNameCleaningSteps(
      defaults,
      metadata,
      terms.linkageFields,
    );
    if (steps === undefined) throw new Error("expected last-name steps");
    expect(lastNameRuleEntryCleaned("DOE", steps)).toBeUndefined();
    const cleaned = lastNameRuleEntryCleaned("Doe", steps);
    expect(cleaned).toBe(runPipeline("Doe", steps));
    expect(cleaned).toBe("DOE");
    expect(lastNameRuleLastNameNotice("Doe", "DOE")).toBe(
      'Your last-name cleaning turns "Doe" into "DOE", so it never matches. Enter "DOE" instead.',
    );

    const dropped = lastNameRuleEntryCleaned("D", steps);
    expect(dropped).toBeNull();
    expect(lastNameRuleLastNameNotice("D", null)).toBe(
      'Your last-name cleaning drops "D", so it never matches. Remove it.',
    );
    expect(
      lastNameRuleLastNameNotice("SMITH-JONES", new Set(["SMITH", "JONES"])),
    ).toBe(
      'Your last-name cleaning splits "SMITH-JONES" into "SMITH", "JONES", so it never matches. Enter each part on its own instead.',
    );
  });
});

describe("applyStepOverrides (per-field override layer)", () => {
  const base: Standardization = [
    { output: "fn", input: "fname", steps: [{ function: "to_upper_case" }] },
    { output: "ln", input: "lname", steps: [{ function: "to_upper_case" }] },
  ];

  test("applies an override while its input column still matches the binding", () => {
    const overrides = new Map<string, FieldStepOverride>([
      ["fn", { input: "fname", steps: [{ function: "trim_whitespace" }] }],
    ]);
    const result = applyStepOverrides(base, overrides);
    expect(result.find((t) => t.output === "fn")?.steps).toEqual([
      { function: "trim_whitespace" },
    ]);
    // An unrelated field is untouched.
    expect(result.find((t) => t.output === "ln")?.steps).toEqual([
      { function: "to_upper_case" },
    ]);
  });

  test("drops a stale override after the field re-binds to a different column", () => {
    // The field now binds to `notes`, but the override was authored against `fname`.
    const rebased: Standardization = [
      { output: "fn", input: "notes", steps: [{ function: "to_upper_case" }] },
    ];
    const overrides = new Map<string, FieldStepOverride>([
      ["fn", { input: "fname", steps: [{ function: "trim_whitespace" }] }],
    ]);
    // Falls back to the re-derived recommended steps, not the stale override -- so
    // steps authored to clean `fname` never silently drive `notes`.
    expect(applyStepOverrides(rebased, overrides)[0].steps).toEqual([
      { function: "to_upper_case" },
    ]);
  });

  test("no override leaves the base unchanged", () => {
    expect(applyStepOverrides(base, new Map())).toEqual(base);
  });
});

describe("applyInputOverrides (per-field input-column rebind)", () => {
  const base: Standardization = [
    { output: "maiden_name", input: "name_col", steps: [] },
    { output: "current_name", input: "name_col", steps: [] },
  ];
  const fields: Array<LinkageField> = [
    { name: "maiden_name", type: "first_name" },
    { name: "current_name", type: "first_name" },
  ];
  const columns: Array<ColumnMetadata> = [
    { name: "name_col", type: "first_name", role: "linkage", isPayload: false },
    {
      name: "other_col",
      type: "first_name",
      role: "linkage",
      isPayload: false,
    },
  ];

  test("rebinds a field to its chosen column, leaving steps and other fields alone", () => {
    const result = applyInputOverrides(
      base,
      new Map([["current_name", "other_col"]]),
      fields,
      columns,
    );
    expect(result.map((t) => [t.output, t.input])).toEqual([
      ["maiden_name", "name_col"],
      ["current_name", "other_col"],
    ]);
    expect(result.map((t) => t.steps)).toEqual([[], []]);
  });

  test("a no-op override (same column) and an absent override leave the base unchanged", () => {
    expect(
      applyInputOverrides(
        base,
        new Map([["maiden_name", "name_col"]]),
        fields,
        columns,
      ),
    ).toEqual(base);
    expect(applyInputOverrides(base, new Map(), fields, columns)).toEqual(base);
  });

  describe("a field rebound to a column of the type it is derived from", () => {
    const ssn4Fields: Array<LinkageField> = [{ name: "ssn4", type: "ssn4" }];
    const ssnColumns: Array<ColumnMetadata> = [
      { name: "last4", type: "ssn4", role: "linkage", isPayload: false },
      { name: "full_ssn", type: "ssn", role: "linkage", isPayload: false },
    ];
    const ssn4Base = getDefaultStandardization(
      ssnColumns.filter((column) => column.name === "last4"),
      {
        version: "1.0.0",
        identity: "acceptor",
        date: "2026-01-01",
        algorithm: "psi",
        linkageStrategy: "cascade",
        output: { expectsOutput: true, shareWithPartner: true },
        deduplicate: false,
        linkageFields: ssn4Fields,
        linkageKeys: [{ name: "s4", elements: [{ field: "ssn4" }] }],
      },
    );
    const cleaned = (column: string, value: string) => {
      const transformation = applyInputOverrides(
        ssn4Base,
        new Map([["ssn4", column]]),
        ssn4Fields,
        ssnColumns,
      )[0];
      expect(transformation.input).toBe(column);
      return runPipeline(value, transformation.steps ?? []);
    };

    test("takes the steps derived from the source type, dropping a full number", () => {
      expect(cleaned("full_ssn", "123-45-6789")).toBeNull();
      expect(cleaned("full_ssn", "078-05-1120")).toBeNull();
      expect(cleaned("full_ssn", "***-**-8924")).toBe("8924");
    });

    test("keeps its steps when the column has the field's own type", () => {
      const rebound = applyInputOverrides(
        ssn4Base,
        new Map([["ssn4", "last4_copy"]]),
        ssn4Fields,
        [
          ...ssnColumns,
          {
            name: "last4_copy",
            type: "ssn4",
            role: "linkage",
            isPayload: false,
          },
        ],
      );
      expect(rebound[0]?.steps).toEqual(ssn4Base[0]?.steps);
    });
  });
});

describe("acceptor per-field column binding (multiple fields of one type)", () => {
  // Two linkage fields of one semantic type -- the maiden + current name case. The
  // adopted terms declare both (an inviter authored them); the acceptor must bind
  // each to a DISTINCT column of its own file.
  const terms: LinkageTerms = {
    version: "1.0.0",
    identity: "acceptor",
    date: "2026-01-01",
    algorithm: "psi",
    linkageStrategy: "cascade",
    output: { expectsOutput: true, shareWithPartner: true },
    deduplicate: false,
    linkageFields: [
      { name: "maiden_name", type: "first_name" },
      { name: "current_name", type: "first_name" },
    ],
    linkageKeys: [
      { name: "maiden", elements: [{ field: "maiden_name" }] },
      { name: "current", elements: [{ field: "current_name" }] },
    ],
  };
  const metadata: Array<ColumnMetadata> = [
    {
      name: "maiden_col",
      type: "first_name",
      role: "linkage",
      isPayload: false,
    },
    {
      name: "current_col",
      type: "first_name",
      role: "linkage",
      isPayload: false,
    },
  ];
  const rawRows = [{ maiden_col: "Smith", current_col: "Jones" }];

  test("the default type fallback collapses both same-typed fields onto the first column", () => {
    const base = getDefaultStandardization(metadata, terms);
    expect(base.map((t) => [t.output, t.input])).toEqual([
      ["maiden_name", "maiden_col"],
      ["current_name", "maiden_col"],
    ]);
  });

  test("an input override gives the second field its own column and round-trips through prepareForExchange to distinct values", () => {
    const standardization = applyInputOverrides(
      getDefaultStandardization(metadata, terms),
      new Map([["current_name", "current_col"]]),
      terms.linkageFields,
      metadata,
    );
    expect(standardization.map((t) => [t.output, t.input])).toEqual([
      ["maiden_name", "maiden_col"],
      ["current_name", "current_col"],
    ]);
    // The same { metadata, standardization } the editor hands onLaunch, run through
    // the exchange's own preparation: each field now reads its own column, so a row
    // whose two name columns differ produces two distinct cleaned values (NAME_STEPS
    // uppercases) rather than the collapsed identical pair the default would give.
    const prepared = prepareForExchange(
      { linkageTerms: terms, metadata, standardization },
      "acceptor",
      rawRows,
      ["maiden_col", "current_col"],
    );
    expect(prepared.dataset.getField("maiden_name")?.get(0)).toEqual(["SMITH"]);
    expect(prepared.dataset.getField("current_name")?.get(0)).toEqual([
      "JONES",
    ]);
  });
});

describe("what a closed step says of its settings", () => {
  test.each<[string, TransformStep, string | undefined]>([
    ["a step with no settings", { function: "trim_whitespace" }, undefined],
    [
      "the list of a null_if",
      { function: "null_if", params: { values: ["UNKNOWN", "N/A"] } },
      "UNKNOWN, N/A",
    ],
    [
      "the single value of a null_if",
      { function: "null_if", params: { value: "UNKNOWN" } },
      "UNKNOWN",
    ],
    ["a null_if with no value", { function: "null_if" }, "Nothing entered"],
    [
      "several settings, one left to its default",
      { function: "parse_date", params: { inputFormat: "YYYY-MM-DD" } },
      "Input format: YYYY-MM-DD; Output format: YYYYMMDD",
    ],
    [
      "a setting of 0 characters",
      { function: "replace_regex", params: { pattern: "A" } },
      "Pattern: A; Replacement: (empty)",
    ],
    [
      "text whose ends would not show, and a switch",
      {
        function: "split_on",
        params: { delimiter: " ", includeOriginal: true },
      },
      'Delimiter pattern: " "; Keep the original value too: yes',
    ],
    [
      "a listed value with a comma",
      { function: "null_if", params: { values: ["DOE, JOHN", "X"] } },
      '"DOE, JOHN", X',
    ],
    [
      "the built-in two-character filter, which its label states",
      { function: "filter_regex", params: { pattern: "^.{2,}$" } },
      undefined,
    ],
    [
      "a function this build does not have",
      { function: "zz_not_a_function", params: { window: "X" } },
      undefined,
    ],
  ])("%s", (_name, step, text) => {
    expect(stepSettingsText(step)).toBe(text);
  });

  test("letters and backslashes show as entered, and controls are marked", () => {
    expect(
      stepSettingsText({
        function: "null_if",
        params: { values: ["JOS\u00c9", "A\\B", "A\u202eB", "A\u0007B"] },
      }),
    ).toBe("JOS\u00c9, A\\B, A<202e>B, A<07>B");
  });

  test("an invisible character is marked, and a quote inside a value is doubled", () => {
    expect(
      stepSettingsText({
        function: "null_if",
        params: { values: ["TEST\u200b", "A\u200fB", 'x", "y', '"X"'] },
      }),
    ).toBe('TEST<200b>, A<200f>B, "x"", ""y", """X"""');
  });
});

describe("what a closed rule says", () => {
  test("the shared-value limit", () => {
    expect(maxPeoplePerValueText(undefined)).toBe("No limit");
    expect(maxPeoplePerValueText(5)).toBe("5");
  });

  test("the last-name rule, a list with nothing in it included", () => {
    expect(nullIfLastNameText(undefined)).toBe("Not set");
    expect(
      nullIfLastNameText({ values: ["JOHN", "JANE"], lastNames: ["DOE"] }),
    ).toBe("JOHN, JANE beside DOE");
    expect(nullIfLastNameText({ values: [], lastNames: ["DOE"] })).toBe(
      "no values beside DOE",
    );
    expect(nullIfLastNameText({ values: ["JOHN"], lastNames: [] })).toBe(
      "JOHN beside no last names",
    );
  });
});
