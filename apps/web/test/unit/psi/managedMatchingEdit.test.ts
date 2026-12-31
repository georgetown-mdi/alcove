import { describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  managedFieldsLeft,
  managedKeysShown,
  managedMatchingEdited,
  managedMatchingOf,
  openManagedMatchingEdit,
  withManagedFieldStopped,
  withManagedKeyEnabled,
  withManagedKeyMoved,
  withManagedTypeAdded,
} from "@psi/managed/managedMatchingEdit";
import { fieldsRead } from "@psi/managed/managedTermsColumns";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

const TERMS = getDefaultLinkageTerms(
  "Agency A",
  inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
);

/** Terms with a second last-name field, `surname`, that a key reads. */
const withSurname = (keys: LinkageTerms["linkageKeys"]): LinkageTerms => ({
  ...TERMS,
  linkageFields: [
    { name: "surname", type: "last_name" },
    ...TERMS.linkageFields,
  ],
  linkageKeys: [
    ...keys,
    {
      name: "by surname",
      elements: [
        { field: "surname" },
        { field: "first_name" },
        { field: "date_of_birth" },
      ],
    },
  ],
});

/** The last-name fields the keys that read a phone number read. */
function lastNamesBesidePhone(stored: LinkageTerms): Set<string> {
  const edit = withManagedTypeAdded(
    openManagedMatchingEdit(stored),
    stored,
    "phone_number",
  );
  const { linkageKeys } = managedMatchingOf(edit, stored);
  return new Set(
    linkageKeys
      .filter(({ elements }) =>
        elements.some(({ field }) => field === "phone_number"),
      )
      .flatMap(({ elements }) => elements.map(({ field }) => field))
      .filter((field) => ["last_name", "surname"].includes(field)),
  );
}

describe("of two fields of one type, an added built-in key reads", () => {
  test("the one the stored keys read", () => {
    const stored = withSurname([]);
    expect(fieldsRead(stored).has("last_name")).toBe(false);
    expect(lastNamesBesidePhone(stored)).toEqual(new Set(["surname"]));
  });

  test("the one named for its type where the stored keys read both", () => {
    expect(lastNamesBesidePhone(withSurname(TERMS.linkageKeys))).toEqual(
      new Set(["last_name"]),
    );
  });
});

test("an edit counts as one until its opposite is made", () => {
  const opened = openManagedMatchingEdit(TERMS);
  const turned = withManagedKeyEnabled(opened, 0, false);
  const strategy =
    TERMS.linkageStrategy === "cascade" ? "single-pass" : "cascade";
  expect(managedMatchingEdited(opened, TERMS)).toBe(false);
  for (const edited of [
    turned,
    withManagedKeyMoved(opened, 0, 1),
    { ...opened, linkageStrategy: strategy } as const,
    { ...opened, deduplicate: !opened.deduplicate },
  ])
    expect(managedMatchingEdited(edited, TERMS)).toBe(true);
  expect(
    managedMatchingEdited(withManagedKeyEnabled(turned, 0, true), TERMS),
  ).toBe(false);
});

describe("matching on a field is stopped", () => {
  const reads =
    (field: string) =>
    ({ elements }: LinkageTerms["linkageKeys"][number]) =>
      elements.some((element) => element.field === field);
  /** Terms with phone keys, which check for a missing date of birth. */
  const withPhone: LinkageTerms = getDefaultLinkageTerms(
    "Agency A",
    inferMetadata(["first_name", "last_name", "dob", "phone"], []),
  );

  test("by turning off every key that reads it, those the rule choice hides too, and leaving the list and the rest alone", () => {
    const opened = { ...openManagedMatchingEdit(TERMS), floor: 99 as const };
    const hidden = opened.keys.length - managedKeysShown(opened).length;
    expect(hidden).toBeGreaterThan(0);
    const stopped = withManagedFieldStopped(opened, "ssn");
    expect(stopped).toEqual({
      ...opened,
      keys: opened.keys.map((entry) =>
        reads("ssn")(entry.key) ? { ...entry, enabled: false } : entry,
      ),
    });
    expect(
      managedMatchingOf({ ...stopped, floor: 95 }, TERMS).linkageKeys.some(
        reads("ssn"),
      ),
    ).toBe(false);
  });

  test("and a key that only checks whether it is missing stays on", () => {
    const opened = openManagedMatchingEdit(withPhone);
    const next = withManagedFieldStopped(opened, "date_of_birth");
    const { linkageKeys } = managedMatchingOf(next, withPhone);
    expect(linkageKeys.length).toBeGreaterThan(0);
    expect(
      linkageKeys.every(
        ({ condition }) => condition?.missingField === "date_of_birth",
      ),
    ).toBe(true);
    expect(managedFieldsLeft(opened, next, withPhone)).toEqual([
      {
        field: withPhone.linkageFields.find(
          ({ name }) => name === "date_of_birth",
        ),
        inCondition: true,
      },
    ]);
  });

  test("and every field only its keys read is left with it", () => {
    const stored: LinkageTerms = {
      ...TERMS,
      linkageKeys: TERMS.linkageKeys.filter(reads("ssn")),
    };
    const opened = openManagedMatchingEdit(stored);
    const stopped = withManagedFieldStopped(opened, "ssn");
    const left = managedFieldsLeft(opened, stopped, stored);
    expect(new Set(left.map(({ field }) => field.name))).toEqual(
      new Set(
        stored.linkageKeys.flatMap(({ elements }) =>
          elements.map(({ field }) => field),
        ),
      ),
    );
    expect(managedFieldsLeft(opened, opened, stored)).toEqual([]);
  });
});

test("moving the first key up or the last one down changes nothing", () => {
  const edit = openManagedMatchingEdit(TERMS);
  const last = managedKeysShown(edit).length - 1;
  expect(withManagedKeyMoved(edit, 0, -1)).toBe(edit);
  expect(withManagedKeyMoved(edit, last, 1)).toBe(edit);
});
