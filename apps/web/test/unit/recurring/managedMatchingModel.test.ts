import { describe, expect, test } from "vitest";

import { UsageError } from "@alcove/errors/errors";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  MATCHING_KEYS_LABEL,
  MATCHING_NEXT_TEXT,
  matchAddedAnnouncement,
  matchingChange,
  matchingNotAcceptableText,
  matchingNotSavedText,
  matchingNotes,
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
  OWN_KEY_ORDER_CHANGE,
  ownChangeSummary,
  ownChangeUndoes,
} from "@recurring/managedTermsSummaryModel";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  managedKeysShown,
  managedMatchingOf,
  openManagedMatchingEdit,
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
  expect(matchingNotes(decision, true).at(-1)).toBe(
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
      OWN_KEY_ORDER_CHANGE,
    ]);
    expect([...added, ...changed].join(" ")).not.toContain("partner");
  });

  test("with a new key order pointed to where the page lists it", () => {
    expect(
      ownChangeSummary(decided(withManagedKeyMoved(OPENED, 0, 1))),
    ).toEqual({ added: [], removed: [], changed: [OWN_KEY_ORDER_CHANGE] });
    expect(OWN_KEY_ORDER_CHANGE).toContain(MATCHING_KEYS_LABEL);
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

describe("what saving would undo of a newer change", () => {
  const { exchangeFile: opened } = decided(OPENED);
  const strategy: LinkageTerms = { ...TERMS, linkageStrategy: OTHER };

  test("is named where it sets back what the newer change set", () => {
    const back = { ...OPENED, linkageStrategy: TERMS.linkageStrategy };
    const undoes = ownChangeUndoes(decided(back, [], strategy), opened);
    expect(undoes).toHaveLength(1);
    expect(undoes[0]).toMatch(/^How the linkage keys run changes\./);
  });

  test("is nothing where it leaves the newer change alone", () => {
    const beside = withManagedKeyEnabled(
      openManagedMatchingEdit(strategy),
      0,
      false,
    );
    expect(ownChangeUndoes(decided(beside, [], strategy), opened)).toEqual([]);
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
      WITH_PHONE,
      /Phone number.*turn off/is,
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

test("what was added is announced with how many keys use it", () => {
  expect(matchAddedAnnouncement("phone_number", 1)).toContain("1 linkage key.");
  expect(matchAddedAnnouncement("phone_number", 5)).toContain(
    "5 linkage keys.",
  );
});
