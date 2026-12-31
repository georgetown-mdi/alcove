import { describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  managedKeysShown,
  managedMatchingEditOver,
  managedMatchingEdited,
  managedMatchingOf,
  openManagedMatchingEdit,
  withManagedKeyEnabled,
  withManagedKeyMoved,
  withManagedTypeAdded,
} from "@psi/managed/managedMatchingEdit";
import { fieldsRead } from "@psi/managed/managedTermsColumns";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedMatchingEdit } from "@psi/managed/managedMatchingEdit";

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

describe("a change in progress, over terms that changed meanwhile", () => {
  const OTHER = TERMS.linkageStrategy === "cascade" ? "single-pass" : "cascade";
  /** The partner's newer terms: another strategy, and no key that reads a
   * Social Security number or part of one. */
  const linkageKeys = TERMS.linkageKeys.filter(({ elements }) =>
    elements.every(({ field }) => !["ssn", "ssn4"].includes(field)),
  );
  const newer: LinkageTerms = {
    ...TERMS,
    linkageStrategy: OTHER,
    linkageKeys,
    linkageFields: TERMS.linkageFields.filter(
      ({ type }) => !["ssn", "ssn4"].includes(type),
    ),
  };
  const over = (edit: ManagedMatchingEdit) =>
    managedMatchingOf(managedMatchingEditOver(edit, newer), newer);
  const opened = openManagedMatchingEdit(TERMS);

  test("is the newer terms where nothing was edited", () => {
    expect({ ...newer, ...over(opened) }).toEqual(newer);
    expect(
      managedMatchingEdited(managedMatchingEditOver(opened, newer)),
    ).toEqual({ keys: false, linkageStrategy: false, deduplicate: false });
  });

  test("keeps an edited part and takes the others", () => {
    const edited = { ...opened, deduplicate: !TERMS.deduplicate };
    expect({ ...newer, ...over(edited) }).toEqual({
      ...newer,
      deduplicate: !TERMS.deduplicate,
    });
  });

  test("keeps edited keys, with the fields they read stated again", () => {
    const edited = withManagedKeyEnabled(opened, 0, false);
    const kept = managedMatchingOf(edited, TERMS);
    expect(over(edited)).toEqual({
      ...kept,
      linkageStrategy: OTHER,
      linkageFields: expect.arrayContaining(kept.linkageFields),
    });
    expect(over(edited).linkageFields).toHaveLength(kept.linkageFields.length);
  });

  test("still counts as edited in the part that was", () => {
    const edited = withManagedKeyMoved(opened, 0, 1);
    expect(
      managedMatchingEdited(managedMatchingEditOver(edited, newer)),
    ).toEqual({ keys: true, linkageStrategy: false, deduplicate: false });
  });

  test("reads a kept key's field from the stored one of its type where the name now has another", () => {
    const swapped: LinkageTerms = {
      ...TERMS,
      linkageFields: TERMS.linkageFields.map((field) =>
        field.name === "last_name"
          ? { ...field, name: "first_name" }
          : field.name === "first_name"
            ? { ...field, name: "last_name" }
            : field,
      ),
    };
    const edited = withManagedKeyEnabled(opened, 0, false);
    const typesOf = (stored: LinkageTerms, edit: ManagedMatchingEdit) => {
      const { linkageFields, linkageKeys: keys } = managedMatchingOf(
        edit,
        stored,
      );
      return keys.map(({ elements }) =>
        elements.map(
          ({ field }) => linkageFields.find(({ name }) => name === field)?.type,
        ),
      );
    };
    expect(typesOf(swapped, managedMatchingEditOver(edited, swapped))).toEqual(
      typesOf(TERMS, edited),
    );
  });
});

test("moving the first key up or the last one down changes nothing", () => {
  const edit = openManagedMatchingEdit(TERMS);
  const last = managedKeysShown(edit).length - 1;
  expect(withManagedKeyMoved(edit, 0, -1)).toBe(edit);
  expect(withManagedKeyMoved(edit, last, 1)).toBe(edit);
});
