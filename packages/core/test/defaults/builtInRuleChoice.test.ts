import { describe, expect, test } from "vitest";

import {
  DEFAULT_LINKAGE_RULE_SET,
  PRECISION_FLOORS,
  builtInRuleChoiceOf,
  encodeForComparison,
  getDefaultLinkageTerms,
  linkageKeyIsBuiltIn,
  linkageKeysAtPrecisionFloor,
} from "@alcove/standardization/builtInLinkageTerms";
import { builtInRuleChoiceStatement } from "../../src/consent/consentFacts.ts";
import { summarizeInvitation } from "../../src/consent/invitationSummary.ts";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { linkageKeyFieldNames } from "@alcove/linkage-terms/linkageTermsSchema";

import type {
  LinkageField,
  LinkageKey,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { PrecisionFloor } from "@alcove/standardization/builtInLinkageTerms";

const keysOf = (floor: PrecisionFloor): Array<LinkageKey> =>
  structuredClone(
    linkageKeysAtPrecisionFloor(DEFAULT_LINKAGE_RULE_SET, { floor }),
  );

const builtInFields = (): Array<LinkageField> =>
  structuredClone(
    DEFAULT_LINKAGE_RULE_SET.linkageFields,
  ) as Array<LinkageField>;

const overBuiltInFields = (linkageKeys: Array<LinkageKey>) => ({
  linkageFields: builtInFields(),
  linkageKeys,
});

const withFields = (
  floor: PrecisionFloor,
  edit: (fields: Array<LinkageField>) => Array<LinkageField>,
) => ({ linkageFields: edit(builtInFields()), linkageKeys: keysOf(floor) });

const redefined = (
  fields: Array<LinkageField>,
  name: string,
  change: Partial<LinkageField>,
): Array<LinkageField> =>
  fields.map((field) =>
    field.name === name ? { ...field, ...change } : field,
  );

describe("builtInRuleChoiceOf", () => {
  test.each(PRECISION_FLOORS)(
    "names the %i floor for its own keys over the built-in fields",
    (floor) => {
      expect(builtInRuleChoiceOf(overBuiltInFields(keysOf(floor)))).toBe(floor);
    },
  );

  test("names the broader choice for the terms every path that authors nothing runs", () => {
    expect(builtInRuleChoiceOf(getDefaultLinkageTerms(undefined))).toBe(95);
  });

  test("names no choice for a subset of one", () => {
    for (const floor of PRECISION_FLOORS) {
      const keys = keysOf(floor);
      expect(
        builtInRuleChoiceOf(overBuiltInFields(keys.slice(1))),
      ).toBeUndefined();
      expect(
        builtInRuleChoiceOf(overBuiltInFields(keys.slice(0, -1))),
      ).toBeUndefined();
    }
    // An input with no email column narrows the broader keys to a subset.
    const narrowed = getDefaultLinkageTerms(
      undefined,
      inferMetadata(["ssn", "first_name", "last_name", "dob", "phone"], []),
    );
    expect(narrowed.linkageKeys.length).toBeLessThan(keysOf(95).length);
    expect(builtInRuleChoiceOf(narrowed)).toBeUndefined();
  });

  test("names no choice for an edited list", () => {
    const renamed = keysOf(99);
    renamed[0].name = "SSN + last name + date of birth";
    expect(builtInRuleChoiceOf(overBuiltInFields(renamed))).toBeUndefined();

    const added = keysOf(99);
    added.push({
      name: "LN + DOB",
      elements: [{ field: "last_name" }, { field: "date_of_birth" }],
    });
    expect(builtInRuleChoiceOf(overBuiltInFields(added))).toBeUndefined();

    const elementEdited = keysOf(95);
    elementEdited[0].elements[0] = { field: "ssn4" };
    expect(
      builtInRuleChoiceOf(overBuiltInFields(elementEdited)),
    ).toBeUndefined();
  });

  test("names no choice for a reordered list", () => {
    for (const floor of PRECISION_FLOORS) {
      const keys = keysOf(floor);
      expect(
        builtInRuleChoiceOf(
          overBuiltInFields([keys[1], keys[0], ...keys.slice(2)]),
        ),
      ).toBeUndefined();
      expect(
        builtInRuleChoiceOf(overBuiltInFields([...keys].reverse())),
      ).toBeUndefined();
    }
  });

  test("names no choice for expert-authored keys", () => {
    expect(
      builtInRuleChoiceOf({
        linkageFields: [
          { name: "member_number", type: "ssn" },
          { name: "birth_date", type: "date_of_birth" },
        ],
        linkageKeys: [
          {
            name: "member number and birth date",
            elements: [{ field: "member_number" }, { field: "birth_date" }],
          },
        ],
      }),
    ).toBeUndefined();
    expect(builtInRuleChoiceOf(overBuiltInFields([]))).toBeUndefined();
  });

  test("is unmoved by property order, the canonical compare's equality", () => {
    const reordered = keysOf(99).map(
      ({ elements, name, ...rest }) =>
        ({ ...rest, elements, name }) as LinkageKey,
    );
    const fieldsReordered = builtInFields().map(
      ({ type, name, ...rest }) => ({ ...rest, type, name }) as LinkageField,
    );
    expect(
      builtInRuleChoiceOf({
        linkageFields: fieldsReordered,
        linkageKeys: reordered,
      }),
    ).toBe(99);
  });

  test.each(PRECISION_FLOORS)(
    "names no choice at the %i floor where a field the keys read is redefined",
    (floor) => {
      expect(
        builtInRuleChoiceOf(
          withFields(floor, (fields) =>
            redefined(fields, "ssn", { type: "phone_number" }),
          ),
        ),
      ).toBeUndefined();
      expect(
        builtInRuleChoiceOf(
          withFields(floor, (fields) =>
            redefined(
              redefined(fields, "first_name", { type: "last_name" }),
              "last_name",
              { type: "first_name" },
            ),
          ),
        ),
      ).toBeUndefined();
      expect(
        builtInRuleChoiceOf(
          withFields(floor, (fields) =>
            redefined(fields, "date_of_birth", { type: "county" }),
          ),
        ),
      ).toBeUndefined();
    },
  );

  test("names no choice where a field the keys read has other constraints", () => {
    expect(
      builtInRuleChoiceOf(
        withFields(99, (fields) =>
          redefined(fields, "ssn", { constraints: { validOnly: true } }),
        ),
      ),
    ).toBeUndefined();
    expect(
      builtInRuleChoiceOf(
        withFields(95, (fields) =>
          redefined(fields, "first_name", {
            constraints: { affixesAllowed: true, allowedCharacters: "A-Z " },
          }),
        ),
      ),
    ).toBeUndefined();
  });

  test("names no choice where a field the keys read is missing", () => {
    for (const floor of PRECISION_FLOORS) {
      expect(
        builtInRuleChoiceOf(
          withFields(floor, (fields) =>
            fields.filter((field) => field.name !== "date_of_birth"),
          ),
        ),
      ).toBeUndefined();
    }
  });

  test("names no choice where a field the keys read is declared twice, once redefined", () => {
    expect(
      builtInRuleChoiceOf(
        withFields(99, (fields) => [
          ...fields,
          { name: "ssn", type: "phone_number" },
        ]),
      ),
    ).toBeUndefined();
  });

  test("still names the choice beside a field no key reads", () => {
    for (const floor of PRECISION_FLOORS) {
      expect(
        builtInRuleChoiceOf(
          withFields(floor, (fields) => [
            ...fields,
            { name: "maiden_name", type: "last_name" },
          ]),
        ),
      ).toBe(floor);
    }
    // No highest-precision key reads the county, so its definition is not
    // compared there.
    expect(
      builtInRuleChoiceOf(
        withFields(99, (fields) =>
          redefined(fields, "county", { type: "state" }),
        ),
      ),
    ).toBe(99);
  });
});

describe("linkageKeyIsBuiltIn", () => {
  const named = (name: string): LinkageKey => {
    const key = keysOf(95).find((candidate) => candidate.name === name);
    if (key === undefined) throw new Error(`no built-in key is named ${name}`);
    return key;
  };

  test("is true of every catalog key over the built-in fields, wherever it is listed", () => {
    const keys = keysOf(95).reverse();
    expect(keys).toHaveLength(DEFAULT_LINKAGE_RULE_SET.linkageKeys.length);
    for (const key of keys)
      expect(linkageKeyIsBuiltIn(key, builtInFields())).toBe(true);
    expect(
      summarizeInvitation({
        linkageTerms: {
          ...getDefaultLinkageTerms(undefined),
          linkageKeys: keys,
        },
      }).linkageKeys.every(({ builtIn }) => builtIn),
    ).toBe(true);
  });

  const edits: Array<[string, LinkageKey]> = [
    [
      "other elements",
      {
        name: "SSN + LN + DOB",
        elements: [{ field: "first_name" }, { field: "county" }],
      },
    ],
    [
      "another built-in key's definition",
      { ...named("FN + PHONE"), name: "SSN + LN + DOB" },
    ],
    [
      "an added transform",
      {
        name: "SSN + DOB",
        elements: [
          { field: "ssn" },
          {
            field: "date_of_birth",
            transform: [
              { function: "substring", params: { start: 1, length: 4 } },
            ],
          },
        ],
      },
    ],
    [
      "a changed transform parameter",
      {
        name: "SSN + LN4 + DOB",
        elements: [
          { field: "ssn" },
          {
            field: "last_name",
            transform: [
              { function: "substring", params: { start: 1, length: 1 } },
            ],
          },
          { field: "date_of_birth" },
        ],
      },
    ],
    [
      "an added fuzzy comparison",
      {
        name: "SSN + DOB",
        elements: [
          { field: "ssn" },
          {
            field: "date_of_birth",
            generateFuzzyComparisons: "adjacent_years",
          },
        ],
      },
    ],
    [
      "an added swap",
      { ...named("SSN + FN + LN"), swap: ["last_name", "first_name"] },
    ],
    [
      "its condition left out",
      { name: "FN + PHONE", elements: named("FN + PHONE").elements },
    ],
    [
      "an added condition",
      { ...named("SSN + FN"), condition: { missingField: "date_of_birth" } },
    ],
  ];
  test.each(edits)(
    "is false of a key with a built-in name and %s",
    (_edit, key) => {
      expect(keysOf(95).map(({ name }) => name)).toContain(key.name);
      expect(linkageKeyIsBuiltIn(key, builtInFields())).toBe(false);
    },
  );

  test("is false of a built-in key's definition under another name", () => {
    const key = { ...named("SSN + LN + DOB"), name: "Key 1 (county)" };
    expect(linkageKeyIsBuiltIn(key, builtInFields())).toBe(false);
  });

  test.each<[string, (fields: Array<LinkageField>) => Array<LinkageField>]>([
    [
      "typed as something else",
      (fields) => redefined(fields, "ssn", { type: "email_address" }),
    ],
    [
      "given other constraints",
      (fields) => redefined(fields, "ssn", { constraints: undefined }),
    ],
    ["missing", (fields) => fields.filter(({ name }) => name !== "ssn")],
    [
      "declared twice, once redefined",
      (fields) => [...fields, { name: "ssn", type: "county" }],
    ],
  ])("is false where a field the key reads is %s", (_edit, edit) => {
    const fields = edit(builtInFields());
    expect(linkageKeyIsBuiltIn(named("SSN + DOB"), fields)).toBe(false);
    expect(linkageKeyIsBuiltIn(named("LN + FN + DOB"), fields)).toBe(true);
  });
});

describe("the consent summary's built-in rule choice", () => {
  test.each(PRECISION_FLOORS)(
    "states the %i floor where the keys are its keys",
    (floor) => {
      const terms = {
        ...getDefaultLinkageTerms(undefined),
        linkageKeys: keysOf(floor),
      };
      expect(
        summarizeInvitation({ linkageTerms: terms }).builtInRuleChoice,
      ).toBe(floor);
    },
  );

  test("states nothing where the keys are no choice's keys", () => {
    const terms = {
      ...getDefaultLinkageTerms(undefined),
      linkageKeys: keysOf(95).slice(1),
    };
    expect(
      "builtInRuleChoice" in summarizeInvitation({ linkageTerms: terms }),
    ).toBe(false);
  });

  test("states nothing where a field the keys read is redefined", () => {
    const defaults = getDefaultLinkageTerms(undefined);
    const terms = {
      ...defaults,
      linkageFields: redefined(defaults.linkageFields, "ssn", {
        type: "phone_number",
      }),
    };
    expect(
      "builtInRuleChoice" in summarizeInvitation({ linkageTerms: terms }),
    ).toBe(false);
  });

  test("words each choice by its label", () => {
    expect(builtInRuleChoiceStatement(99)).toBe(
      'The linkage keys are the built-in "highest precision" rules.',
    );
    expect(builtInRuleChoiceStatement(95)).toBe(
      'The linkage keys are the built-in "broader matching" rules.',
    );
  });
});

const fieldNamesRead = (floor: PrecisionFloor): Array<string> => [
  ...new Set(keysOf(floor).flatMap(linkageKeyFieldNames)),
];

const differingCopy = (field: LinkageField): LinkageField =>
  ({ ...field, constraints: { exclude: ["differs"] } }) as LinkageField;

const withCopyAround = (
  fields: Array<LinkageField>,
  name: string,
  where: "before" | "after",
): Array<LinkageField> => {
  const index = fields.findIndex((field) => field.name === name);
  const copy = differingCopy(fields[index]);
  return where === "before"
    ? [...fields.slice(0, index), copy, ...fields.slice(index)]
    : [...fields.slice(0, index + 1), copy, ...fields.slice(index + 1)];
};

describe("builtInRuleChoiceOf over every field a floor reads", () => {
  test.each(PRECISION_FLOORS)(
    "names no choice at the %i floor for any read field missing or declared twice with a differing copy",
    (floor) => {
      const names = fieldNamesRead(floor);
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) {
        expect(
          builtInRuleChoiceOf(
            withFields(floor, (fields) =>
              fields.filter((field) => field.name !== name),
            ),
          ),
        ).toBeUndefined();
        for (const where of ["before", "after"] as const) {
          expect(
            builtInRuleChoiceOf(
              withFields(floor, (fields) =>
                withCopyAround(fields, name, where),
              ),
            ),
          ).toBeUndefined();
        }
      }
    },
  );
});

describe("the consent summary over terms outside the canonical domain", () => {
  const baseTerms = () => getDefaultLinkageTerms(undefined);

  const withFieldConstraint = (value: number) => {
    const terms = baseTerms();
    const fields = redefined(terms.linkageFields, "ssn", {
      constraints: { validOnly: value },
    } as unknown as Partial<LinkageField>);
    return { ...terms, linkageFields: fields };
  };

  const withTransformParam = (value: number) => {
    const terms = baseTerms();
    const keys = structuredClone(terms.linkageKeys);
    const step = keys
      .flatMap((key) => key.elements)
      .flatMap((element) => element.transform ?? [])
      .find((candidate) => candidate.params !== undefined);
    if (step?.params === undefined) throw new Error("no param to replace");
    step.params.start = value;
    return { ...terms, linkageKeys: keys };
  };

  test.each([
    ["a field constraint of NaN", () => withFieldConstraint(NaN), true],
    ["a field constraint of 2 ** 60", () => withFieldConstraint(2 ** 60), true],
    [
      "a key transform param of 2 ** 60",
      () => withTransformParam(2 ** 60),
      true,
    ],
    [
      "all fields removed",
      () => ({ ...baseTerms(), linkageFields: [] }),
      false,
    ],
  ])("states no built-in choice for %s", (_label, build, incomparable) => {
    const terms = build();
    if (incomparable) {
      expect(
        encodeForComparison(terms.linkageKeys) === null ||
          terms.linkageFields.some(
            (field) => encodeForComparison(field) === null,
          ),
      ).toBe(true);
    }
    const summary = summarizeInvitation({ linkageTerms: terms });
    expect("builtInRuleChoice" in summary).toBe(false);
    expect(summary.linkageKeys).toHaveLength(terms.linkageKeys.length);
    expect(summary.linkageFields).toHaveLength(
      terms.linkageFields.length === 0 ? 0 : baseTerms().linkageFields.length,
    );
  });
});
