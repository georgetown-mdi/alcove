import { describe, expect, test } from "vitest";

import {
  DEFAULT_LINKAGE_RULE_SET,
  PRECISION_FLOORS,
  encodeForComparison,
  getDefaultLinkageTerms,
  linkageKeyIsBuiltIn,
  linkageKeysAtPrecisionFloor,
} from "@alcove/standardization/builtInLinkageTerms";
import { builtInRuleChoiceStatement } from "../src/consentFacts.ts";
import { summarizeInvitation } from "../src/invitationSummary.ts";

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

const redefined = (
  fields: Array<LinkageField>,
  name: string,
  change: Partial<LinkageField>,
): Array<LinkageField> =>
  fields.map((field) =>
    field.name === name ? { ...field, ...change } : field,
  );

describe("linkageKeyIsBuiltIn", () => {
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
