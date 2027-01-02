import { describe, expect, test } from "vitest";

import { UsageError } from "@alcove/errors/errors";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  MATCHING_KEYS_LABEL,
  MATCHING_NEXT_TEXT,
  builtInKeysAnnouncement,
  highestPrecisionUnavailableText,
  matchAddedAnnouncement,
  matchingChange,
  matchingNotAcceptableText,
  matchingNotSavedText,
  matchingNotes,
  noLongerMatchedText,
} from "@recurring/managedMatchingModel";
import {
  ManagedExchangeSecretChangedError,
  ManagedExchangeTermsNotShownError,
} from "@psi/managed/managedExchangeStore";
import {
  ManagedTermsDecisionRefusedError,
  weighManagedTermsChange,
} from "@psi/managed/managedTermsDecision";
import {
  OWN_KEYS_PUT_BETWEEN,
  OWN_KEY_ORDER_CHANGE,
  ownChangeSummary,
} from "@recurring/managedTermsSummaryRows";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  managedKeysShown,
  managedMatchingOf,
  openManagedMatchingEdit,
  withManagedFieldStopped,
  withManagedKeyEnabled,
  withManagedKeyMoved,
  withManagedKeysAuthored,
  withManagedTypeAdded,
} from "@psi/managed/managedMatchingEdit";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedFieldChoice } from "@psi/managed/managedTermsFieldChoices";
import type { ManagedMatchingEdit } from "@psi/managed/managedMatchingEdit";

const COLUMNS = ["first_name", "last_name", "dob", "ssn"];
const METADATA = inferMetadata(COLUMNS, []);
const TERMS = getDefaultLinkageTerms("Agency A", METADATA);
const PHONE = { field: "phone_number", column: "phone" };
const DATES = {
  field: "date_of_birth",
  column: "dob",
  steps: [],
  formats: ["YYYY-MM-DD"],
};
const OPENED = openManagedMatchingEdit(TERMS);
const OTHER = TERMS.linkageStrategy === "cascade" ? "single-pass" : "cascade";

function weighed(
  edit: ManagedMatchingEdit,
  choices: ReadonlyArray<ManagedFieldChoice> = [],
  stored: LinkageTerms = TERMS,
) {
  const { exchangeFile, ...record } = buildManagedExchangeRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: stored,
      metadata: METADATA,
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  });
  return weighManagedTermsChange(
    { ...record, exchangeFile },
    {
      scope: "own",
      before: exchangeFile,
      matching: managedMatchingOf(edit, stored),
      choices,
    },
    {
      columns: [...COLUMNS, "phone", "surname"],
      dateInputFormat: "YYYY-MM-DD",
      dates: [DATES],
    },
  );
}

const decided = (...change: Parameters<typeof weighed>) =>
  weighed(...change).decision!;

const WITH_PHONE = withManagedTypeAdded(OPENED, TERMS, "phone_number");
const surname = { field: "last_name", column: "surname" };

test.each<[string, ManagedMatchingEdit, Array<ManagedFieldChoice>]>([
  ["own-side", OPENED, [surname]],
  ["duplicates", { ...OPENED, deduplicate: !TERMS.deduplicate }, []],
  ["terms", { ...OPENED, linkageStrategy: OTHER }, []],
  [
    "terms",
    { ...OPENED, linkageStrategy: OTHER, deduplicate: !TERMS.deduplicate },
    [surname],
  ],
])("what happens next is said for a change to %s", (kind, edit, choices) => {
  const decision = decided(edit, choices);
  expect(decision.acceptable).toBe(true);
  expect(matchingChange(decision)).toBe(kind);
  expect(matchingNotes(decision).at(-1)).toBe(
    MATCHING_NEXT_TEXT[matchingChange(decision)],
  );
});

describe("one's own change is summed up", () => {
  test("by what it adds and where a field is read from, never asking the partner", () => {
    const { added, removed, changed } = ownChangeSummary(
      decided(WITH_PHONE, [PHONE, surname]),
    );
    expect(added[0]).toBe("Matching now uses Phone number.");
    expect(removed).toEqual([]);
    expect(changed).toEqual([
      'Last name is read from "surname" instead of "last_name".',
      OWN_KEYS_PUT_BETWEEN,
    ]);
    expect([...added, ...changed].join(" ")).not.toContain("partner");
  });

  test("with a new key order pointed to where the page lists it", () => {
    expect(
      ownChangeSummary(decided(withManagedKeyMoved(OPENED, 0, 1))),
    ).toEqual({ added: [], removed: [], changed: [OWN_KEY_ORDER_CHANGE] });
    const { changed } = ownChangeSummary(
      decided(withManagedKeyMoved(WITH_PHONE, 0, 1), [PHONE]),
    );
    expect(changed).toEqual([OWN_KEY_ORDER_CHANGE]);
    for (const text of [OWN_KEY_ORDER_CHANGE, OWN_KEYS_PUT_BETWEEN])
      expect(text).toContain(MATCHING_KEYS_LABEL);
  });

  test("with a value too long to show marked, and nobody to ask", () => {
    const edit = withManagedKeysAuthored(
      OPENED,
      managedKeysShown(OPENED).map((entry, index) =>
        index === 0
          ? {
              ...entry,
              key: {
                ...entry.key,
                elements: entry.key.elements.map((element, at) =>
                  at === 0
                    ? {
                        ...element,
                        transform: [
                          {
                            function: "filter_regex" as const,
                            params: { pattern: "1".repeat(400) },
                          },
                        ],
                      }
                    : element,
                ),
              },
            }
          : entry,
      ),
    );
    const { changed } = ownChangeSummary(decided(edit));
    expect(changed.join(" ")).toContain("Part of this is not shown here.");
    expect(changed.join(" ")).not.toContain("Ask your partner");
  });
});

describe("a change that cannot be saved says why", () => {
  const all = (enabled: boolean) => ({
    ...OPENED,
    keys: OPENED.keys.map((entry) => ({ ...entry, enabled })),
  });
  const authored = (name: string) =>
    withManagedKeysAuthored(
      OPENED,
      managedKeysShown(OPENED).map((entry, index) =>
        index === 0 ? { ...entry, key: { ...entry.key, name } } : entry,
      ),
    );
  test.each<[string, ManagedMatchingEdit, RegExp]>([
    [
      "no key is on",
      all(false),
      /^Turn on at least one linkage key under Matching keys\.$/,
    ],
    [
      "two keys share a name",
      authored(TERMS.linkageKeys[1].name),
      /^Two linkage keys are called ".*"\. Turn on expert authoring and give each its own name, or turn one off\.$/,
    ],
    ["a key has no name", authored(""), /^A linkage key is not complete\./],
    [
      "the file has no column for a field",
      withManagedTypeAdded(OPENED, TERMS, "email_address"),
      /Email address.*turn off/is,
    ],
  ])("where %s", (_why, edit, text) => {
    expect(matchingNotAcceptableText(weighed(edit), edit)).toMatch(text);
  });

  test("where a run would refuse the terms, by the rule they break", () => {
    expect(
      matchingNotAcceptableText(
        { error: new UsageError("Rule 1 is broken.") },
        OPENED,
      ),
    ).toBe(
      "A run under these terms would stop before it sent anything. The rule " +
        "they break: Rule 1 is broken. Undo your last change, or choose " +
        '"Discard changes".',
    );
  });

  test("and nothing where it can be", () => {
    expect(
      matchingNotAcceptableText(weighed(WITH_PHONE, [PHONE]), WITH_PHONE),
    ).toBeUndefined();
  });
});

test.each([
  [
    new ManagedTermsDecisionRefusedError("input-changed"),
    /^Your input file could not be read again/,
  ],
  [
    new ManagedExchangeTermsNotShownError("id"),
    /^This exchange changed while you were editing\./,
  ],
  [
    new ManagedExchangeSecretChangedError("id"),
    /^This exchange changed while you were editing\./,
  ],
  [new Error("quota"), /^The save failed\./],
])("a refused save says the changes are still there: %s", (error, text) => {
  expect(matchingNotSavedText(error)).toMatch(text);
  expect(matchingNotSavedText(error)).toContain(
    "Nothing was saved, and your changes are still here.",
  );
});

describe("what is no longer matched on is said", () => {
  const withPhone = getDefaultLinkageTerms(
    "Agency A",
    inferMetadata(["first_name", "last_name", "dob", "phone"], []),
  );
  const opened = openManagedMatchingEdit(withPhone);
  const saidOf = (stored: LinkageTerms, ...fields: Array<string>) => {
    const edit = openManagedMatchingEdit(stored);
    return noLongerMatchedText(
      edit,
      fields.reduce(withManagedFieldStopped, edit),
      stored,
    );
  };

  test("by the item's name, once no key that is on reads it", () => {
    expect(saidOf(withPhone, "phone_number")).toBe(
      "No linkage key uses Phone number, so you no longer match on it.",
    );
    const one = managedKeysShown(opened).findIndex(({ key }) =>
      key.elements.some(({ field }) => field === "phone_number"),
    );
    expect(
      noLongerMatchedText(
        opened,
        withManagedKeyEnabled(opened, one, false),
        withPhone,
      ),
    ).toBeUndefined();
  });

  test("of several together", () => {
    const linkageKeys = TERMS.linkageKeys.slice(0, 1).map((key) => ({
      ...key,
      elements: [{ field: "ssn" }, { field: "last_name" }],
      swap: undefined,
    }));
    expect(saidOf({ ...TERMS, linkageKeys }, "ssn")).toMatch(
      /^No linkage key uses (?=.*Last name)(?=.*Social Security number).* or .*, so you no longer match on them\.$/,
    );
  });

  test("and that a condition still reads it", () => {
    expect(saidOf(withPhone, "date_of_birth")).toBe(
      "You no longer match on Date of birth. Some linkage keys still use it " +
        "to find records without it.",
    );
  });
});

describe("the built-in rules listed are told of what is matched on, not of the file", () => {
  test("by how many are listed and on", () => {
    const count = String(managedKeysShown(OPENED).length);
    expect(
      builtInKeysAnnouncement({
        ...OPENED,
        keys: OPENED.keys.map((entry) => ({ ...entry, enabled: true })),
      }),
    ).toBe(`The key list shows ${count} built-in rules, all turned on.`);
    expect(
      builtInKeysAnnouncement(
        withManagedKeysAuthored(OPENED, [
          { ...managedKeysShown(OPENED)[0], enabled: false },
        ]),
      ),
    ).toBe("The key list shows 1 built-in rule, 0 turned on.");
    expect(builtInKeysAnnouncement({ ...OPENED, keys: [] })).toMatch(
      /^The key list shows no built-in rules\. Choose broader matching/,
    );
  });

  test("and why the most precise ones cannot be chosen by what to add", () => {
    const names = getDefaultLinkageTerms(
      "Agency A",
      inferMetadata(["first_name", "last_name", "dob"], []),
    );
    const edit = openManagedMatchingEdit(names);
    expect(highestPrecisionUnavailableText(edit, names)).toBe(
      'Add Social Security number under "Add something to match on" first.',
    );
    const added = withManagedTypeAdded(edit, names, "ssn");
    expect(
      managedKeysShown({ ...added, floor: 99 }).some(({ enabled }) => enabled),
    ).toBe(true);
    const none = { ...edit, keys: [] };
    expect(
      highestPrecisionUnavailableText(none, { ...names, linkageKeys: [] }),
    ).toMatch(/^Needs something stronger to match on, such as an SSN/);
  });
});

test("what was added is announced with how many keys use it", () => {
  expect(matchAddedAnnouncement("phone_number", 1)).toContain("1 linkage key.");
  expect(matchAddedAnnouncement("phone_number", 5)).toContain(
    "5 linkage keys.",
  );
});
