import { describe, expect, test } from "vitest";

import {
  DEFAULT_LINKAGE_RULE_SET,
  getDefaultLinkageTerms,
  linkageKeysAtPrecisionFloor,
} from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { linkageKeyIsLessCertain } from "../src/lessCertainKey.ts";

import type { LinkageKey } from "@alcove/linkage-terms/linkageTermsSchema";
import type { LinkageRuleBand } from "@alcove/standardization/builtInLinkageTerms";

const catalog = DEFAULT_LINKAGE_RULE_SET;
const bands: ReadonlyArray<LinkageRuleBand> = catalog.ruleBands ?? [];
const bandOf = (name: string): LinkageRuleBand | undefined =>
  bands.find((band) => band.rule === name);
const names = (keys: ReadonlyArray<{ name: string }>): Array<string> =>
  keys.map((key) => key.name);

describe("the rules marked less certain", () => {
  const NAME_AND_DATE_RULES = [
    "LN + FN + DOB",
    "swap(LN, FN) + DOB",
    "split(LN) + FN + DOB",
  ];
  const lessCertain = (keys: ReadonlyArray<LinkageKey>) =>
    names(
      keys.filter((key) => linkageKeyIsLessCertain(key, catalog.linkageFields)),
    );

  test("are the name and date rules, in the 95% band", () => {
    expect(lessCertain(catalog.linkageKeys)).toStrictEqual(NAME_AND_DATE_RULES);
    for (const name of NAME_AND_DATE_RULES) expect(bandOf(name)?.band).toBe(95);
  });

  test("are selected at the 95% floor, and the quick exchange runs them", () => {
    expect(
      lessCertain(linkageKeysAtPrecisionFloor(catalog, { floor: 95 })),
    ).toStrictEqual(NAME_AND_DATE_RULES);
    expect(
      lessCertain(linkageKeysAtPrecisionFloor(catalog, { floor: 99 })),
    ).toStrictEqual([]);
    const nameAndDateOnly = inferMetadata(
      ["first_name", "last_name", "dob"],
      [],
    );
    expect(
      names(getDefaultLinkageTerms("Party A", nameAndDateOnly).linkageKeys),
    ).toStrictEqual(NAME_AND_DATE_RULES);
  });
});
