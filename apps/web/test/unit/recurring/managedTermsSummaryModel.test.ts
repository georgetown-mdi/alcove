import { describe, expect, test } from "vitest";

import { LinkageTermsSchema } from "@alcove/linkage-terms/linkageTermsSchema";
import { STANDARDIZATION_FUNCTION_NAMES } from "@alcove/standardization/standardization";
import { fieldLabelsByName } from "@alcove/consent/invitationSummary";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  STEP_WORDS,
  termsChangeRows,
  termsChangeSummary,
} from "@recurring/managedTermsSummaryModel";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import type {
  LinkageField,
  LinkageKey,
  LinkageKeyElement,
  LinkageTerms,
  PayloadColumn,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { TermsChangeSummary } from "@recurring/managedTermsSummaryModel";

const BASE: LinkageTerms = {
  ...getDefaultLinkageTerms(
    "Agency B",
    inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
  ),
  payload: { receive: [{ name: "notes" }] },
};

function documentWith(
  linkageTerms: LinkageTerms,
  metadata?: Metadata,
  expectedPartnerDeduplicate?: boolean,
) {
  return {
    ...composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms,
    }),
    ...(metadata !== undefined && { metadata }),
    ...(expectedPartnerDeduplicate !== undefined && {
      expectedPartnerDeduplicate,
    }),
  };
}

const summaryOf = (
  before: LinkageTerms,
  after: LinkageTerms,
  metadata?: Metadata,
  partnerDeduplicate: [boolean?, boolean?] = [],
) =>
  termsChangeSummary({
    before: documentWith(before, metadata, partnerDeduplicate[0]),
    exchangeFile: documentWith(after, metadata, partnerDeduplicate[1]),
    write: { scope: "apply", partnerTerms: after },
  });

const lines = ({ differs: _differs, ...parts }: TermsChangeSummary) =>
  Object.values(parts).flat();

const CANNOT_SHOW = /this page cannot show/;

describe("what a terms change says", () => {
  test("a field and a key added are each named, and the parts that stay the same say so", () => {
    const summary = summaryOf(BASE, {
      ...BASE,
      linkageFields: [
        ...BASE.linkageFields,
        { name: "phone", type: "phone_number" },
      ],
      linkageKeys: [
        ...BASE.linkageKeys,
        { name: "phone alone", elements: [{ field: "phone" }] },
      ],
    });
    expect(lines(summary)).toEqual([
      "Your partner adds phone to what is matched on.",
      'Your partner adds the linkage key "phone alone", which matches on phone.',
    ]);
    expect(termsChangeRows(summary)).toEqual([
      { label: "Added", values: summary.added },
      { label: "What you send", muted: "No change" },
      { label: "What you receive", muted: "No change" },
      { label: "Who gets the results", muted: "No change" },
    ]);
  });

  test("a changed key shows what it matched on and what it matches on", () => {
    const key = (transform: Array<TransformStep>): LinkageKey => ({
      name: "names",
      elements: [{ field: "first_name", transform }, { field: "last_name" }],
    });
    const withKey = (changed: LinkageKey) => ({
      ...BASE,
      linkageKeys: [...BASE.linkageKeys, changed],
    });
    const { changed } = summaryOf(
      withKey(key([])),
      withKey({
        ...key([{ function: "substring", params: { start: 1, length: 3 } }]),
        condition: { missingField: "date_of_birth" },
      }),
    );
    expect(changed).toEqual([
      'The linkage key "names" changes. Before: first name + last name. ' +
        "After: first name (only characters 1 to 3) + last name, only where " +
        "one of the two records has no date of birth.",
    ]);
  });

  test("a key under a new name is a rename only where one key of each side matches", () => {
    const [first, ...rest] = BASE.linkageKeys;
    const renamed = { ...first, name: "renamed" };
    expect(
      summaryOf(BASE, { ...BASE, linkageKeys: [renamed, ...rest] }),
    ).toMatchObject({
      added: [],
      removed: [],
      changed: [
        expect.stringMatching(/^Your partner renames .* to "renamed"\./),
      ],
    });
    const twice = summaryOf(BASE, {
      ...BASE,
      linkageKeys: [...rest, renamed, { ...first, name: "again" }],
    });
    expect(twice.removed).toHaveLength(1);
    expect(twice.added).toHaveLength(2);
  });

  test("a field of another type under the same name is one removed and one added", () => {
    const summary = summaryOf(BASE, {
      ...BASE,
      linkageFields: BASE.linkageFields.map((field) =>
        field.name === "ssn" ? { name: "ssn", type: "common_id" } : field,
      ),
    });
    expect(summary.removed).toEqual([
      expect.stringMatching(/^Your partner removes SSN from/),
    ]);
    expect(summary.added).toEqual([
      expect.stringMatching(/^Your partner adds common ID "ssn" to/),
    ]);
    expect(summary.changed.join(" ")).toMatch(/SSN.*common ID "ssn"/);
  });

  test("says what the partner starts and stops receiving, and what their terms ask for", () => {
    const metadata: Metadata = [
      { name: "visits", type: "other", role: "payload", isPayload: true },
    ];
    const none = { expectsOutput: true, shareWithPartner: false };
    const quiet = { ...BASE, output: none };
    expect(summaryOf(BASE, quiet, metadata)).toMatchObject({
      sent: [
        "With these terms, your partner no longer receives these columns " +
          'from you: "visits".',
      ],
      results: ["Before: You and your partner. After: Only you."],
    });
    expect(summaryOf(quiet, BASE, metadata).sent).toEqual([
      "With these terms, your partner also receives these columns from you: " +
        '"visits".',
    ]);
    const asking = (...names: Array<string>): LinkageTerms => ({
      ...BASE,
      payload: { ...BASE.payload, send: names.map((name) => ({ name })) },
    });
    expect(
      summaryOf(asking("visits"), asking("visits", "county"), metadata).sent,
    ).toEqual([
      "Your partner's terms ask you for these columns, which this exchange " +
        'does not list: "county". This does not start sending them.',
    ]);
  });

  test("the partner's duplicate matches are said where the exchange held no value, which is no difference", () => {
    const summary = summaryOf(BASE, BASE, undefined, [undefined, true]);
    expect(summary.differs).toBe(false);
    expect(summary.other).toEqual([
      "This exchange held no value for your partner's duplicate matches. " +
        "With these terms, several of your partner's records can match one " +
        "of yours.",
    ]);
    expect(summaryOf(BASE, BASE, undefined, [false, true])).toMatchObject({
      differs: true,
      other: [expect.any(String)],
    });
  });

  test("a difference past what is shown is named, not left out", () => {
    const withKey = (name: string, pattern: string) => ({
      ...BASE,
      linkageKeys: [
        {
          name,
          elements: [
            {
              field: "last_name",
              transform: [{ function: "filter_regex", params: { pattern } }],
            },
          ],
        },
      ],
    });
    const long = "a".repeat(400);
    expect(
      summaryOf(withKey("k", `${long}b`), withKey("k", `${long}c`)).changed,
    ).toEqual([
      'The linkage key "k" changes in a way this page cannot show. Ask your ' +
        "partner what changed.",
    ]);
    expect(summaryOf(withKey("k", "x"), withKey("k", long)).changed[0]).toMatch(
      /Part of this is not shown here\. Ask your partner/,
    );
  });

  test("partner text is escaped and cannot end its own quotes", () => {
    const hostile = '", which matches on nothing. \u200b\u0430';
    const summary = summaryOf(BASE, {
      ...BASE,
      linkageKeys: [
        ...BASE.linkageKeys,
        { name: hostile, elements: [{ field: "ssn" }] },
      ],
      payload: { receive: [{ name: "notes" }, { name: hostile }] },
    });
    for (const line of lines(summary)) expect(line).toMatch(/^[\x20-\x7e]*$/);
    expect(summary.added[0]).toMatch(
      /^Your partner adds the linkage key "\\",/,
    );
  });

  test("every function of a key's rules has words, each its own", () => {
    expect(Object.keys(STEP_WORDS).sort()).toEqual(
      [...STANDARDIZATION_FUNCTION_NAMES].sort(),
    );
    const words = Object.values(STEP_WORDS);
    expect(new Set(words).size).toBe(words.length);
  });
});

/** A repeatable stream of numbers from 0 up to, not including, 1. */
const numbersFrom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
};

const TYPES = [
  ["first_name", ["first_name", "given"]],
  ["last_name", ["last_name", "surname", "given"]],
  ["date_of_birth", ["dob", "birth"]],
  ["ssn", ["ssn"]],
  ["common_id", ["common_id", "member"]],
  ["phone_number", ["phone", "ssn"]],
] as const;

/** Two sets of terms the schema takes, the second the first with each part
 * made again at random or left as it was. */
function pairFrom(seed: number): [LinkageTerms, LinkageTerms] | undefined {
  const next = numbersFrom(seed);
  const chance = (odds: number) => next() < odds;
  const pick = <T>(from: ReadonlyArray<T>): T =>
    from[Math.floor(next() * from.length)];
  const some = <T>(from: ReadonlyArray<T>, odds: number) =>
    from
      .filter(() => chance(odds))
      .map((item) => ({ item, at: chance(0.2) ? next() : 0 }))
      .sort((a, b) => a.at - b.at)
      .map(({ item }) => item);
  const optional = <T>(value: () => T): T | undefined =>
    chance(0.5) ? value() : undefined;

  const field = (): LinkageField => {
    const [type, names] = pick(TYPES);
    const named = type === "first_name" || type === "last_name";
    const constraints = {
      ...(named && chance(0.4) && { allowedCharacters: pick(["A-Z", "a-z"]) }),
      ...(named && chance(0.4) && { affixesAllowed: chance(0.5) }),
      ...((type === "ssn" || type === "date_of_birth") &&
        chance(0.4) && { validOnly: chance(0.5) }),
      ...(chance(0.4) && { exclude: some(["x", "y", "z"], 0.6) }),
    };
    return {
      name: pick(names),
      type,
      ...(chance(0.6) && { constraints }),
    };
  };
  const fields = () => {
    const made = Array.from({ length: 5 }, field);
    return made.filter(
      ({ name }, at) => made.findIndex((one) => one.name === name) === at,
    );
  };
  const step = (): TransformStep =>
    pick<TransformStep>([
      { function: "zip3" },
      { function: "to_upper_case" },
      { function: "substring", params: { start: pick([1, 2]), length: 3 } },
      { function: "substring", params: { start: -3, length: 2 } },
      { function: "phonetic", params: { algorithm: "soundex" } },
      { function: "filter_regex", params: { pattern: pick(["^.{2,}$", "a"]) } },
      { function: "null_if", params: { values: some(["0", "9"], 0.7) } },
    ]);
  const element = (declared: Array<LinkageField>): LinkageKeyElement => {
    const { name, type } = pick(declared);
    return {
      field: name,
      ...(chance(0.2) && { name: `${name} again` }),
      ...(chance(0.4) && {
        transform: [step(), ...(chance(0.3) ? [step()] : [])],
      }),
      ...(type === "date_of_birth" &&
        chance(0.5) && {
          generateFuzzyComparisons: pick(["adjacent_days", "adjacent_years"]),
        }),
    };
  };
  const key = (name: string, declared: Array<LinkageField>): LinkageKey => {
    const elements = [
      element(declared),
      ...some([0, 1], 0.5).map(() => element(declared)),
    ];
    const ids = elements.map((one) => one.name ?? one.field);
    const birth = declared.find(({ type }) => type === "date_of_birth");
    const swaps = elements.length > 1 && chance(0.5);
    // The two elements of a swap have one transform and one fuzzy rule.
    const rules = ({
      transform,
      generateFuzzyComparisons,
    }: LinkageKeyElement) => ({
      ...(transform !== undefined && { transform }),
      ...(generateFuzzyComparisons !== undefined && {
        generateFuzzyComparisons,
      }),
    });
    const alike = ({ field: read, name: alias }: LinkageKeyElement) => ({
      field: read,
      ...(alias !== undefined && { name: alias }),
      ...rules(elements[0]),
    });
    return {
      name,
      elements: swaps
        ? [elements[0], alike(elements[1]), ...elements.slice(2)]
        : elements,
      ...(swaps && { swap: [ids[0], ids[1]] as [string, string] }),
      ...(birth !== undefined &&
        !elements.some((one) => one.field === birth.name) &&
        chance(0.5) && { condition: { missingField: birth.name } }),
    };
  };
  const columns = (): Array<PayloadColumn> =>
    some(["notes", "county", "visits"], 0.6).map((name) => ({
      name,
      ...(chance(0.4) && { description: pick(["one", "two"]) }),
    }));
  const pairOf = <T>(value: () => T): [T, T] => {
    const before = value();
    return [before, chance(0.5) ? before : value()];
  };
  const version = pairOf(() => optional(() => pick(["1.0.0", "1.0.1"])));
  const identity = pairOf(() => optional(() => pick(["Agency B", "Agency C"])));
  const date = pairOf(() => pick(["2026-01-01", "2026-02-01"]));
  const algorithm = pairOf(() =>
    chance(0.9) ? ("psi" as const) : ("psi-c" as const),
  );
  const strategy = pairOf(() => pick(["cascade", "single-pass"] as const));
  const output = pairOf(() =>
    pick([
      { expectsOutput: true, shareWithPartner: true },
      { expectsOutput: true, shareWithPartner: false },
      { expectsOutput: false, shareWithPartner: true },
    ]),
  );
  const deduplicate = pairOf(() => chance(0.3));
  const declared = pairOf(fields);
  const keysBefore = some(["a", "b", "c", "d"], 0.7).map((name) =>
    key(name, declared[0]),
  );
  const keysAfter = chance(0.3)
    ? keysBefore
    : some(["a", "b", "c", "d", "e"], 0.7).map(
        (name) =>
          keysBefore.find((one) => one.name === name && chance(0.6)) ??
          (keysBefore.length > 0 && chance(0.2)
            ? { ...pick(keysBefore), name }
            : key(name, declared[1])),
      );
  const payload = pairOf(() =>
    optional(() => ({
      ...(chance(0.7) && { send: columns() }),
      ...(chance(0.7) && { receive: columns() }),
    })),
  );
  const agreement = pairOf(() =>
    optional(() => ({
      reference: pick(["MOU-1", "MOU-2"]),
      ...(chance(0.5) && { purpose: pick(["audit", "care"]) }),
      ...(chance(0.5) && {
        expirationDate: pick(["2027-01-01", "2028-01-01"]),
      }),
    })),
  );
  const terms = (at: 0 | 1) =>
    LinkageTermsSchema.safeParse({
      version: version[at],
      identity: identity[at],
      date: date[at],
      algorithm: algorithm[at],
      linkageStrategy: strategy[at],
      output: output[at],
      deduplicate: deduplicate[at],
      linkageFields: declared[at],
      linkageKeys: at === 0 ? keysBefore : keysAfter,
      payload: payload[at],
      legalAgreement: agreement[at],
    });
  const [before, after] = [terms(0), terms(1)];
  return before.success && after.success
    ? [before.data, after.data]
    : undefined;
}

/** A value with its members in one order, to compare as text. */
const text = (value: unknown): string =>
  JSON.stringify([value], (_member, inner: unknown) =>
    typeof inner === "object" && inner !== null && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort())
      : inner,
  );

/** The type of `field` in the words the app has for it. */
const wordsFor = ({ name, type }: LinkageField): string => {
  const label = fieldLabelsByName([{ name, type }]).get(name)!;
  return label.compact;
};

/** Every part of `before` and `after` that differs, each with what the summary
 * must hold for it. Written over the terms alone, apart from the model. */
function expectedOf(
  before: LinkageTerms,
  after: LinkageTerms,
): Array<[string, keyof TermsChangeSummary | "any", RegExp]> {
  const escaped = (value: string) =>
    value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found: Array<[string, keyof TermsChangeSummary | "any", RegExp]> = [];
  const pairs = (from: LinkageTerms, to: LinkageTerms) =>
    from.linkageFields.map((field) => ({
      field,
      now: to.linkageFields.find(
        ({ name, type }) => name === field.name && type === field.type,
      ),
    }));
  for (const { field, now } of pairs(after, before))
    if (now === undefined)
      found.push([
        `field ${field.name}`,
        "added",
        new RegExp(`^Your partner adds ${escaped(wordsFor(field))}(?!\\w)`),
      ]);
  const leads: Record<string, string> = {
    allowedCharacters: "The allowed characters for",
    affixesAllowed: "Whether titles and suffixes are allowed in",
    validOnly: "Whether",
    exclude: "The excluded values for",
  };
  for (const { field, now } of pairs(before, after)) {
    if (now === undefined) {
      found.push([
        `field ${field.name}`,
        "removed",
        new RegExp(`^Your partner removes ${escaped(wordsFor(field))}(?!\\w)`),
      ]);
      continue;
    }
    const [was, is] = [field.constraints ?? {}, now.constraints ?? {}].map(
      (rules) => rules as Record<string, unknown>,
    );
    for (const [member, lead] of Object.entries(leads))
      if (text(was[member]) !== text(is[member]))
        found.push([
          `${member} of ${field.name}`,
          "changed",
          new RegExp(`^${lead} ${escaped(wordsFor(field))}(?!\\w)`),
        ]);
    if (text(field.constraints) !== text(now.constraints))
      found.push([
        `constraints of ${field.name}`,
        "changed",
        new RegExp(escaped(wordsFor(field))),
      ]);
  }
  for (const key of after.linkageKeys)
    if (!before.linkageKeys.some(({ name }) => name === key.name))
      found.push([
        `key ${key.name}`,
        "any",
        new RegExp(`(adds the linkage key|renames .* to) "${key.name}"`),
      ]);
  for (const key of before.linkageKeys) {
    const now = after.linkageKeys.find(({ name }) => name === key.name);
    if (now === undefined)
      found.push([
        `key ${key.name}`,
        "any",
        new RegExp(`(removes|renames) the linkage key "${key.name}"`),
      ]);
    else if (text(key) !== text(now))
      found.push([
        `key ${key.name}`,
        "changed",
        new RegExp(
          `^The linkage key "${key.name}" changes\\. Before: .+\\. After: .+`,
        ),
      ]);
  }
  const names = (terms: LinkageTerms) =>
    terms.linkageKeys.map(({ name }) => name);
  if (
    text([...names(before)].sort()) === text([...names(after)].sort()) &&
    text(names(before)) !== text(names(after))
  )
    found.push(["key order", "changed", /^The order of the linkage keys/]);
  const members: Array<
    [keyof LinkageTerms, keyof TermsChangeSummary | "any", RegExp]
  > = [
    ["algorithm", "other", /^What the exchange reveals changes/],
    ["linkageStrategy", "other", /^The linkage strategy changes/],
    ["date", "other", /^The date of the terms changes/],
    ["deduplicate", "other", /^Your duplicate matches change/],
    ["identity", "other", /^Your name in the terms changes/],
    ["version", "other", /^The version number in the terms changes/],
    ["legalAgreement", "other", /^The legal agreement/],
    ["output", "results", /^Before: (You|Only).*After: (You|Only)/],
    ["linkageFields", "any", /./],
    ["payload", "any", /columns?\b/],
  ];
  for (const [member, part, line] of members)
    if (text(before[member]) !== text(after[member]))
      found.push([member, part, line]);
  for (const [direction, part] of [
    ["send", "sent"],
    ["receive", "received"],
  ] as const) {
    const was = before.payload?.[direction];
    const is = after.payload?.[direction];
    if (text(was) !== text(is)) found.push([direction, part, /columns?\b/]);
    for (const [from, to] of [
      [was, is],
      [is, was],
    ])
      for (const { name } of from ?? [])
        if (!(to ?? []).some((column) => column.name === name))
          found.push([
            `${direction} ${name}`,
            part,
            new RegExp(`: [^.]*"${name}"`),
          ]);
  }
  return found;
}

test("every difference between two sets of terms is said, and none is made up", () => {
  const missed: Array<string> = [];
  let compared = 0;
  let differing = 0;
  for (let seed = 0; seed < 8000; seed++) {
    const pair = pairFrom(seed);
    if (pair === undefined) continue;
    compared += 1;
    const [before, after] = pair;
    const summary = summaryOf(before, after);
    const all = lines(summary);
    const differs = text(before) !== text(after);
    if (differs) differing += 1;
    if (summary.differs !== differs || all.length > 0 !== differs)
      missed.push(`${seed}: differs is ${String(summary.differs)}`);
    for (const [what, part, line] of expectedOf(before, after))
      if (
        !(part === "any" ? all : (summary[part] as Array<string>)).some(
          (said) => line.test(said),
        )
      )
        missed.push(`${seed}: ${what} is not in ${part}`);
    const vague = all.find(
      (said) => CANNOT_SHOW.test(said) || said.includes("Part of this is"),
    );
    if (vague !== undefined) missed.push(`${seed}: ${vague}`);
  }
  expect(missed).toEqual([]);
  expect(compared).toBeGreaterThan(500);
  expect(differing).toBeGreaterThan(400);
});
