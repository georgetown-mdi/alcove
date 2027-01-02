/**
 * What a partner's changed terms, or a party's own change of them, change, one
 * sentence for each difference between two sets of terms. Every differing part
 * has a sentence: one whose details cannot be shown is still named. The
 * partner's text is redacted and escaped here, once.
 */

import {
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  displayText,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  declaredParamEntries,
  describedTransformParamEntry,
  isAtLeastTwoCharactersFilter,
} from "@alcove/linkage-terms/transformParamDisplay";
import {
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { builtInAllowedCharacters } from "@alcove/standardization/builtInLinkageTerms";
import { keyAsRun } from "@alcove/standardization/linkageKeyEffect";
import {
  linkageStrategyDifference,
  termsDifferenceSentence,
} from "@alcove/linkage-terms/termsDifferenceWords";
import type {
  LinkageField,
  LinkageKey,
  LinkageKeyElement,
  LinkageTerms,
  PayloadColumn,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { TermsWording } from "@alcove/linkage-terms/termsDifferenceWords";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  FUZZY_COMPARISON_LABELS,
  fieldLabelsByName,
  inDisplayQuotes,
  nameRepeatsCommonIdLabel,
} from "./invitationSummary.ts";
import {
  LINKAGE_STRATEGY_LABEL,
  LINKAGE_STRATEGY_OPTION_COPY,
  MATCHING_METHOD_LABELS,
  OWN_DUPLICATE_MATCHES,
  RESULTS_DIRECTION_LABELS,
} from "./termsSettingLabels.ts";
import { MAX_DECLARED_NAMES_SHOWN } from "./declaredNameBound.ts";

/** This party's columns by whether a run sends them to the partner under each
 * of two sets of terms. */
export interface ColumnSending {
  /** Sent under the terms after, and not before. */
  starts: ReadonlyArray<string>;
  /** Sent under the terms before, and not after. */
  stops: ReadonlyArray<string>;
  /** Sent under both. */
  stays: ReadonlyArray<string>;
}

/** The {@link ColumnSending} of a party whose runs send `before` under the
 * terms before, and `after` under the terms after. */
export function columnSending(
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
): ColumnSending {
  return {
    starts: after.filter((name) => !before.includes(name)),
    stops: before.filter((name) => !after.includes(name)),
    stays: after.filter((name) => before.includes(name)),
  };
}

/** Two sets of terms to compare, each as this party holds them, and what the
 * terms do not state. */
export interface TermsToCompare {
  before: LinkageTerms;
  after: LinkageTerms;
  /** The partner's own duplicate setting with each, where it is known. */
  partnerDeduplicate: {
    before: boolean | undefined;
    after: boolean | undefined;
  };
  sending: ColumnSending;
  /** Where `after` is the partner's terms as this party would hold them, how
   * what each party chose is written. */
  partnerChoice?: TermsWording;
  /** Given where nothing is asked of this party: what it is told. */
  told?: ToldDifferences;
}

/**
 * What a party that is asked nothing is told of its partner's terms, a raw
 * sentence each (`compareTerms`), in place of what taking them on would change.
 * A column it sends already is then left out.
 */
export interface ToldDifferences {
  /** In place of the part, where it is not empty. */
  sent: ReadonlyArray<string>;
  received: ReadonlyArray<string>;
  /** In place of the part, empty or not. */
  results: ReadonlyArray<string>;
  /** On {@link TOLD_TERMS}, in place of what the part says of them. */
  other: ReadonlyArray<string>;
}

/** The terms {@link ToldDifferences.other} speaks for. */
const TOLD_TERMS: ReadonlyArray<keyof LinkageTerms> = [
  "algorithm",
  "linkageStrategy",
  "legalAgreement",
];

/** The differences between two sets of terms, a sentence each. */
export interface TermsChangeSummary {
  added: Array<Displayable>;
  removed: Array<Displayable>;
  changed: Array<Displayable>;
  sent: Array<Displayable>;
  received: Array<Displayable>;
  results: Array<Displayable>;
  other: Array<Displayable>;
  /** Whether the terms differ. A partner's setting the exchange has not stored
   * before is said in `other`, and a column asked for but not sent, or sent but
   * not asked for, before as after, in `sent`: neither is a difference. */
  differs: boolean;
}

/** How much of a list of columns a part's sentences show. */
interface ColumnRoom {
  descriptions: boolean;
  /** The most names one sentence lists. */
  names: number;
}

/** The sentences of a part in the room there is for its columns. */
type ColumnSentences = (room: ColumnRoom) => Array<Displayable>;

/** Text ready to show, and whether any of what it stands for was left out. */
export interface Shown {
  words: Displayable;
  cut: boolean;
}

/** This app's own `text`, in full. */
const shownWhole = (text: string): Shown => ({
  words: sanitizeForDisplay(text, { maxLength: Number.MAX_SAFE_INTEGER }),
  cut: false,
});

/** Partner text in quotes, so none of it reads as the app's own words. */
export function quoted(raw: string, maxLength?: number): Shown {
  const text = redactAndSanitizeForDisplay(
    raw,
    maxLength === undefined ? {} : { maxLength },
  );
  return {
    words: inDisplayQuotes(text),
    cut:
      redactPrivateKeyMaterial(raw) !== raw || text !== shownWhole(raw).words,
  };
}

/** {@link displayText} over {@link Shown} values. */
export function shown(
  fixedSpans: TemplateStringsArray,
  ...values: Array<Shown | number>
): Shown {
  return {
    words: displayText(
      fixedSpans,
      ...values.map((value) =>
        typeof value === "number" ? value : value.words,
      ),
    ),
    cut: values.some((value) => typeof value !== "number" && value.cut),
  };
}

function joined(parts: ReadonlyArray<Shown>, separator: Displayable): Shown {
  const [first, ...rest] = parts;
  return rest.reduce(
    (line, part) => ({
      words: displayText`${line.words}${separator}${part.words}`,
      cut: line.cut || part.cut,
    }),
    first,
  );
}

const listed = (parts: ReadonlyArray<Shown>): Shown =>
  parts.length === 0 ? shown`none` : joined(parts, displayText`, `);

const namesOf = (names: ReadonlyArray<string>): Shown =>
  listed(names.map((name) => quoted(name)));

const REST_NOT_SHOWN = displayText`Part of this is not shown here.`;
const NO_WAY_TO_SHOW = displayText`in a way that cannot be shown here.`;
/** What each of these is followed by where the change is a partner's. */
const ASK_FOR_THE_REST = displayText`Ask your partner for the rest.`;
const ASK_WHAT_CHANGED = displayText`Ask your partner what changed.`;
/** What follows text of a partner's change that is not shown whole. */
export const PART_NOT_SHOWN = displayText`${REST_NOT_SHOWN} ${ASK_FOR_THE_REST}`;

/** `line` of a change this party made itself, whom no partner can tell more. */
export function withoutAskingPartner(line: Displayable): Displayable {
  const asks = [
    PART_NOT_SHOWN,
    displayText`${NO_WAY_TO_SHOW} ${ASK_WHAT_CHANGED}`,
  ].find((ending) => line.endsWith(ending));
  return asks === undefined
    ? line
    : (line.slice(0, line.lastIndexOf(" Ask your partner")) as Displayable);
}

/** `line`, saying so where part of it is not shown. */
export function shownSentence(line: Shown): Displayable {
  return line.cut ? displayText`${line.words} ${PART_NOT_SHOWN}` : line.words;
}

/** That `lead` changes, with both values, or, where the two read the same
 * here, that they differ. */
function changes(lead: Shown, before: Shown, after: Shown): Displayable {
  return before.words === after.words
    ? displayText`${lead.words} ${NO_WAY_TO_SHOW} ${ASK_WHAT_CHANGED}`
    : shownSentence(shown`${lead}. Before: ${before}. After: ${after}.`);
}

/** Whether two values of the terms are the same, a member stated as undefined
 * being one not stated. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  const [left, right] = [a, b] as [
    Record<string, unknown>,
    Record<string, unknown>,
  ];
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every(
    (member) => same(ownValue(left, member), ownValue(right, member)),
  );
}

function ownValue(record: Record<string, unknown>, member: string): unknown {
  return Object.hasOwn(record, member) ? record[member] : undefined;
}

type FieldNamer = (field: LinkageField) => Shown;

/** The two documents' terms, and how their fields are named in text: in full in
 * a sentence on one field, and in a few words among the parts of a key. */
interface Compared {
  before: LinkageTerms;
  after: LinkageTerms;
  nameField: FieldNamer;
  nameKeyField: FieldNamer;
}

/** Names a field by its type in plain words, and by its own name too where the
 * type alone does not tell it from another field of either document. */
function fieldNamer(
  before: LinkageTerms,
  after: LinkageTerms,
  length: "full" | "compact",
): FieldNamer {
  const names = new Map<string, Set<string>>();
  for (const { type, name } of [
    ...before.linkageFields,
    ...after.linkageFields,
  ])
    names.set(type, (names.get(type) ?? new Set()).add(name));
  return ({ type, name }) => {
    // Under its type's own words a common ID's label holds no name.
    const words = fieldLabelsByName([{ name: "common_id", type }]).get(
      "common_id",
    );
    const label: Shown =
      words === undefined ? quoted(type) : { words: words[length], cut: false };
    const several = (names.get(type)?.size ?? 0) > 1;
    return several || (type === "common_id" && !nameRepeatsCommonIdLabel(name))
      ? shown`${label} ${quoted(name)}`
      : label;
  };
}

/** How the keys use a field: to match on, only to check whether it is missing,
 * or not at all. */
type FieldUse = "matched" | "condition" | "unused";

const FIELD_USE_WORDS: Record<FieldUse, Shown> = {
  matched: shown`matched on`,
  condition: shown`used only to find records without it`,
  unused: shown`not used`,
};

function fieldUse(terms: LinkageTerms, name: string): FieldUse {
  if (
    terms.linkageKeys.some(({ elements }) =>
      elements.some(({ field }) => field === name),
    )
  )
    return "matched";
  return terms.linkageKeys.some(
    ({ condition }) => condition?.missingField === name,
  )
    ? "condition"
    : "unused";
}

type Constraints = NonNullable<LinkageField["constraints"]>;
type ConstraintMember = Constraints extends infer Each
  ? Each extends unknown
    ? keyof Each
    : never
  : never;
type AnyConstraints = {
  allowedCharacters?: string;
  affixesAllowed?: boolean;
  validOnly?: boolean;
  exclude?: Array<string>;
};

const withMore = (first: Shown, more: number): Shown =>
  more > 0 ? shown`${first}, and ${more} more` : first;

const firstOf = (values: ReadonlyArray<string>): Shown =>
  withMore(
    namesOf(values.slice(0, MAX_DECLARED_NAMES_SHOWN)),
    values.length - MAX_DECLARED_NAMES_SHOWN,
  );

/** The sentence each constraint's change gets, given both values. */
const CONSTRAINT_CHANGES: {
  [Member in ConstraintMember]: (
    field: Shown,
    before: AnyConstraints[Member],
    after: AnyConstraints[Member],
  ) => Displayable;
} = {
  allowedCharacters: (field, before, after) => {
    const value = (characters: string | undefined) =>
      characters === undefined ? shown`any` : quoted(characters);
    return changes(
      shown`The allowed characters for ${field} change`,
      value(before),
      value(after),
    );
  },
  affixesAllowed: (field, before, after) => {
    const value = (allowed: boolean | undefined) =>
      allowed === undefined
        ? shown`not stated`
        : allowed
          ? shown`allowed`
          : shown`not allowed`;
    return changes(
      shown`The rule on titles and suffixes in ${field} changes`,
      value(before),
      value(after),
    );
  },
  validOnly: (field, before, after) => {
    const value = (validOnly: boolean | undefined) =>
      validOnly === undefined
        ? shown`not stated`
        : validOnly
          ? shown`only valid values`
          : shown`any value`;
    return changes(
      shown`The rule on valid values of ${field} changes`,
      value(before),
      value(after),
    );
  },
  exclude: (field, before = [], after = []) => {
    const only = (
      all: ReadonlyArray<string>,
      except: ReadonlyArray<string>,
    ) => {
      const known = new Set(except);
      return [...new Set(all)].filter((value) => !known.has(value));
    };
    const added = only(after, before);
    const dropped = only(before, after);
    return added.length + dropped.length === 0
      ? shownSentence(
          shown`The excluded values for ${field} are listed differently, but they are the same values.`,
        )
      : shownSentence(
          shown`The excluded values for ${field} change. Added: ${firstOf(added)}. Dropped: ${firstOf(dropped)}.`,
        );
  },
};

/** The rules a field's values are held to, for a field added or removed. A
 * built-in field's own character class is nobody's choice and is left out. */
function constraintText({
  type,
  constraints,
}: LinkageField): Shown | undefined {
  const {
    allowedCharacters,
    affixesAllowed,
    validOnly,
    exclude,
  }: AnyConstraints = constraints ?? {};
  const rules = [
    ...(allowedCharacters !== undefined &&
    allowedCharacters !== builtInAllowedCharacters(type)
      ? [shown`allowed characters ${quoted(allowedCharacters)}`]
      : []),
    ...(affixesAllowed === false
      ? [shown`titles and suffixes not allowed`]
      : []),
    ...(validOnly === true ? [shown`only valid values`] : []),
    ...(exclude !== undefined && exclude.length > 0
      ? [
          exclude.length === 1
            ? shown`excluded value ${firstOf(exclude)}`
            : shown`excluded values ${firstOf(exclude)}`,
        ]
      : []),
  ];
  return rules.length === 0 ? undefined : listed(rules);
}

function withRules(line: Shown, field: LinkageField): Displayable {
  const rules = constraintText(field);
  return shownSentence(
    rules === undefined ? line : shown`${line} Rules: ${rules}.`,
  );
}

function addedField(field: LinkageField, { after, nameField }: Compared) {
  const label = nameField(field);
  const line: Record<FieldUse, Shown> = {
    matched: shown`Matching now uses ${label}.`,
    condition: shown`Matching now checks for records without ${label}.`,
    unused: shown`The terms now list ${label}, but no linkage key uses it.`,
  };
  return withRules(line[fieldUse(after, field.name)], field);
}

function removedField(field: LinkageField, { before, nameField }: Compared) {
  const label = nameField(field);
  const line: Record<FieldUse, Shown> = {
    matched: shown`Matching no longer uses ${label}.`,
    condition: shown`Matching no longer checks for records without ${label}.`,
    unused: shown`The terms no longer list ${label}. No linkage key used it.`,
  };
  return withRules(line[fieldUse(before, field.name)], field);
}

function changedField(
  before: LinkageField,
  after: LinkageField,
  compared: Compared,
): Array<Displayable> {
  const field = compared.nameField(after);
  const useBefore = fieldUse(compared.before, before.name);
  const useAfter = fieldUse(compared.after, after.name);
  const use =
    useBefore === useAfter
      ? []
      : [
          changes(
            shown`The use of ${field} changes`,
            FIELD_USE_WORDS[useBefore],
            FIELD_USE_WORDS[useAfter],
          ),
        ];
  if (same(before.constraints, after.constraints)) return use;
  const rulesBefore: AnyConstraints = before.constraints ?? {};
  const rulesAfter: AnyConstraints = after.constraints ?? {};
  const differing = <TMember extends ConstraintMember>(member: TMember) =>
    same(rulesBefore[member], rulesAfter[member])
      ? []
      : [
          CONSTRAINT_CHANGES[member](
            field,
            rulesBefore[member],
            rulesAfter[member],
          ),
        ];
  const rules = (
    Object.keys(CONSTRAINT_CHANGES) as Array<ConstraintMember>
  ).flatMap((member) => differing(member));
  return [
    ...use,
    ...(rules.length > 0
      ? rules
      : [
          shownSentence(
            shown`The rules for ${field} are written differently, with the same effect.`,
          ),
        ]),
  ];
}

/** What each function of a key's rules does to a value, in a few words. A name
 * that is not here is shown as the partner wrote it.
 * @internal */
export const STEP_WORDS: Readonly<Record<string, string>> = {
  remove_non_ascii: "characters outside ASCII removed",
  replace_separators_with_spaces: "separators turned into spaces",
  squash_spaces: "repeated spaces made one",
  remove_punctuation: "punctuation removed",
  remove_dashes: "hyphens removed",
  trim_whitespace: "spaces at the ends removed",
  to_upper_case: "upper case",
  to_lower_case: "lower case",
  remove_accents: "accents removed",
  remove_affixes: "titles and suffixes removed",
  substring: "part of the value",
  parse_date: "date rewritten",
  pad_left: "padded on the left",
  phonetic: "sound-alike code",
  zip3: "first 3 digits of the ZIP code",
  state_code: "state abbreviation",
  usps_street_name: "street name in postal form",
  gmail_address: "Gmail address in one form",
  null_if: "listed values dropped",
  replace_regex: "text matching a pattern replaced",
  extract_regex: "only the text a pattern captures",
  filter_regex: "values not matching a pattern dropped",
  split_on: "split into parts",
  coalesce: "a stand-in for an empty value",
};

function stepText(step: TransformStep): Shown {
  if (isAtLeastTwoCharactersFilter(step))
    return shown`only values of at least two characters`;
  const params = declaredParamEntries(step.params);
  const { start, length } = step.params ?? {};
  if (
    step.function === "substring" &&
    params.length === 2 &&
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(length) &&
    (start as number) >= 1 &&
    (length as number) >= 1
  ) {
    const from = start as number;
    const to = from + (length as number) - 1;
    return from === to
      ? shown`only character ${from}`
      : shown`only characters ${from} to ${to}`;
  }
  const words = Object.hasOwn(STEP_WORDS, step.function)
    ? shownWhole(STEP_WORDS[step.function])
    : quoted(step.function);
  const onlySoundex =
    step.function === "phonetic" &&
    params.length === 1 &&
    step.params?.algorithm === "soundex";
  return params.length === 0 || onlySoundex
    ? words
    : shown`${words} with ${listed(
        params.map(([name, value]) =>
          quoted(describedTransformParamEntry(name, value)),
        ),
      )}`;
}

function elementField(
  name: string,
  terms: LinkageTerms,
  nameField: FieldNamer,
): Shown {
  const field = terms.linkageFields.find((declared) => declared.name === name);
  return field === undefined ? quoted(name) : nameField(field);
}

function elementText(
  {
    field,
    name,
    transform,
    generateFuzzyComparisons,
    ...left
  }: LinkageKeyElement,
  terms: LinkageTerms,
  nameField: FieldNamer,
): Shown {
  nothingLeft(left);
  const details = [
    ...(name !== undefined && name !== field
      ? [shown`called ${quoted(name)}`]
      : []),
    ...(transform ?? []).map(stepText),
    ...(generateFuzzyComparisons === undefined
      ? []
      : [
          shown`also matching ${shownWhole(FUZZY_COMPARISON_LABELS[generateFuzzyComparisons])}`,
        ]),
  ];
  const label = elementField(field, terms, nameField);
  return details.length === 0
    ? label
    : shown`${label} (${joined(details, displayText`; `)})`;
}

/** Takes what is left of a part of the terms once its members are read, so a
 * member added to the schema and not read here fails to compile. */
const nothingLeft = (_left: Record<string, never>): void => undefined;

/** What a key matches on. */
function keyText(
  { name: _name, elements, swap, condition, ...left }: LinkageKey,
  terms: LinkageTerms,
  nameField: FieldNamer,
): Shown {
  nothingLeft(left);
  const swapped = (identifier: string) => {
    const element = elements.find(
      ({ name, field }) => (name ?? field) === identifier,
    );
    return element === undefined || element.name !== undefined
      ? quoted(identifier)
      : elementField(element.field, terms, nameField);
  };
  const parts = joined(
    elements.map((element) => elementText(element, terms, nameField)),
    displayText` + `,
  );
  const both =
    swap === undefined
      ? parts
      : shown`${parts}, with ${swapped(swap[0])} and ${swapped(swap[1])} in either order`;
  return condition === undefined
    ? both
    : shown`${both}, only where one of the two records has no ${elementField(condition.missingField, terms, nameField)}`;
}

/** What tells one key from another besides its name: a field is read by its
 * name, so its type is part of it. */
function keyContent(key: LinkageKey, terms: LinkageTerms): unknown {
  const { name: _name, ...content } = keyAsRun(key);
  const types = new Map(
    terms.linkageFields.map(({ name, type }) => [name, type]),
  );
  return {
    content,
    types: [
      ...key.elements.map(({ field }) => field),
      ...(key.condition === undefined ? [] : [key.condition.missingField]),
    ].map((field) => types.get(field) ?? null),
  };
}

type Matching = Pick<TermsChangeSummary, "added" | "removed" | "changed">;

function fieldChanges(compared: Compared): Matching {
  const { before, after } = compared;
  const pairOf = (field: LinkageField, from: LinkageTerms) =>
    from.linkageFields.find(
      ({ name, type }) => name === field.name && type === field.type,
    );
  return {
    added: after.linkageFields
      .filter((field) => pairOf(field, before) === undefined)
      .map((field) => addedField(field, compared)),
    removed: before.linkageFields
      .filter((field) => pairOf(field, after) === undefined)
      .map((field) => removedField(field, compared)),
    changed: before.linkageFields.flatMap((field) => {
      const now = pairOf(field, after);
      return now === undefined ? [] : changedField(field, now, compared);
    }),
  };
}

/** What is said where the keys run in another order, or a new one runs before
 * one kept: the names in the order before, as they are called after, and in the
 * order after. */
export type KeyOrderText = (
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
) => Displayable;

const keyOrdersText = ({ before, after }: Compared): Displayable =>
  changes(
    shown`The order of the linkage keys changes`,
    namesOf(before.linkageKeys.map(({ name }) => name)),
    namesOf(after.linkageKeys.map(({ name }) => name)),
  );

function keyChanges(
  compared: Compared,
  orderText: KeyOrderText = () => keyOrdersText(compared),
): Matching {
  const { before, after, nameKeyField } = compared;
  const keysBefore = new Map(before.linkageKeys.map((key) => [key.name, key]));
  const keysAfter = new Map(after.linkageKeys.map((key) => [key.name, key]));
  const contentsBefore = before.linkageKeys.map((key) =>
    keyContent(key, before),
  );
  const contentsAfter = after.linkageKeys.map((key) => keyContent(key, after));
  // A new name is told from a new key only where one key of each document
  // matches on the same.
  const renamed = new Map<string, string>();
  before.linkageKeys.forEach(({ name }, index) => {
    if (keysAfter.has(name)) return;
    const alike = (contents: Array<unknown>) =>
      contents.flatMap((content, at) =>
        same(content, contentsBefore[index]) ? [at] : [],
      );
    const now = alike(contentsAfter);
    if (alike(contentsBefore).length !== 1 || now.length !== 1) return;
    const nameNow = after.linkageKeys[now[0]].name;
    if (!keysBefore.has(nameNow)) renamed.set(name, nameNow);
  });
  const newNames = new Set(renamed.values());
  const added = after.linkageKeys.filter(
    ({ name }) => !keysBefore.has(name) && !newNames.has(name),
  );
  const removed = before.linkageKeys.filter(
    ({ name }) => !keysAfter.has(name) && !renamed.has(name),
  );
  const changed = before.linkageKeys.flatMap(
    (key, index): Array<Displayable> => {
      const newName = renamed.get(key.name);
      const now = keysAfter.get(newName ?? key.name);
      if (now === undefined) return [];
      const [was, is] = [quoted(key.name), quoted(now.name)];
      const written = same({ ...key, name: now.name }, now)
        ? []
        : [
            shownSentence(
              shown`The linkage key ${is} is written differently, with the same effect.`,
            ),
          ];
      if (newName !== undefined)
        return [
          was.words === is.words
            ? displayText`The name of the linkage key ${was.words} changes ${NO_WAY_TO_SHOW} ${ASK_WHAT_CHANGED}`
            : shownSentence(
                shown`The linkage key ${was} is now called ${is}. It matches on the same things.`,
              ),
          ...written,
        ];
      return same(contentsBefore[index], keyContent(now, after))
        ? written
        : [
            changes(
              shown`The linkage key ${was} changes`,
              keyText(key, before, nameKeyField),
              keyText(now, after, nameKeyField),
            ),
          ];
    },
  );
  const orderBefore = before.linkageKeys.map(
    ({ name }) => renamed.get(name) ?? name,
  );
  const orderAfter = after.linkageKeys.map(({ name }) => name);
  return {
    added: added.map((key) =>
      shownSentence(
        shown`Linkage key ${quoted(key.name)}: ${keyText(key, after, nameKeyField)}.`,
      ),
    ),
    removed: removed.map((key) =>
      shownSentence(
        shown`Linkage key ${quoted(key.name)}: ${keyText(key, before, nameKeyField)}.`,
      ),
    ),
    changed: [
      ...changed,
      ...(sameOrder(orderBefore, orderAfter)
        ? []
        : [orderText(orderBefore, orderAfter)]),
    ],
  };
}

/** Whether `after` lists what it shares with `before` in the same order, with
 * everything new after it. */
export function sameOrder(
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
): boolean {
  const kept = before.filter((name) => after.includes(name));
  return kept.every((name, index) => after[index] === name);
}

/** What differs in one list of columns besides which columns it names. */
function columnListDetails(
  before: ReadonlyArray<PayloadColumn>,
  after: ReadonlyArray<PayloadColumn>,
): ColumnSentences {
  const text = (description: string | undefined) =>
    description === undefined
      ? shown`none`
      : quoted(description, WARNING_MESSAGE_MAX_DISPLAY_LENGTH);
  const described = after.flatMap((column) => {
    const was = before.find(({ name }) => name === column.name);
    return was === undefined || same(was, column) ? [] : [{ was, is: column }];
  });
  const order = sameOrder(
    before.map(({ name }) => name),
    after.map(({ name }) => name),
  )
    ? []
    : [displayText`The columns are listed in a different order.`];
  return (room) => [
    ...(room.descriptions
      ? described.map(({ was, is }) =>
          changes(
            shown`The description of the column ${quoted(is.name)} changes`,
            text(was.description),
            text(is.description),
          ),
        )
      : saysOf(
          described.map(({ was, is }) =>
            is.description === undefined ? was : is,
          ),
          (columns) =>
            shown`The descriptions of these columns change: ${columns}.`,
          room,
        )),
    ...order,
  ];
}

/** Columns by name, each with its description where it has one, as far as
 * there is room. */
function columnsText(
  columns: ReadonlyArray<PayloadColumn>,
  { descriptions, names }: ColumnRoom,
): Shown {
  const more = columns.length - names;
  const { words, cut } = withMore(
    listed(
      columns
        .slice(0, names)
        .map(({ name, description }) =>
          description === undefined || !descriptions
            ? quoted(name)
            : shown`${quoted(name)} (described as ${quoted(description, WARNING_MESSAGE_MAX_DISPLAY_LENGTH)})`,
        ),
    ),
    more,
  );
  return {
    words,
    cut:
      cut ||
      more > 0 ||
      (!descriptions &&
        columns.some(({ description }) => description !== undefined)),
  };
}

/** What `says` states of `columns`, or nothing where there are none. */
const saysOf = (
  columns: ReadonlyArray<PayloadColumn>,
  says: (columns: Shown) => Shown,
  room: ColumnRoom,
): Array<Displayable> =>
  columns.length === 0 ? [] : [shownSentence(says(columnsText(columns, room)))];

/** One of this party's columns, sent or listed, before and after. What the
 * terms ask for is undefined where they state no list. */
interface SentColumnState {
  sentBefore: boolean;
  sentAfter: boolean;
  askedBefore: boolean | undefined;
  askedAfter: boolean | undefined;
}

/** The sentences on what this party sends, in the order shown. */
const SENT_COLUMN_SENTENCES = {
  starts: (columns: Shown) =>
    shown`With these terms, your partner also receives these columns from you: ${columns}.`,
  startsUnasked: (columns: Shown) =>
    shown`With these terms, your partner also receives these columns from you, which the new terms do not ask for: ${columns}.`,
  stops: (columns: Shown) =>
    shown`With these terms, your partner will not receive these columns from you: ${columns}.`,
  stopsAsked: (columns: Shown) =>
    shown`With these terms, your partner will not receive these columns from you, which the new terms ask for: ${columns}.`,
  staysSent: (columns: Shown) =>
    shown`You send these columns, and these terms do not change that: ${columns}.`,
  staysUnsent: (columns: Shown) =>
    shown`You do not send these columns, and these terms do not change that: ${columns}.`,
  askedSent: (columns: Shown) =>
    shown`The new terms ask you for these columns: ${columns}. You already send them.`,
  askedUnsent: (columns: Shown) =>
    shown`The new terms ask you for these columns: ${columns}. You do not send them, and these terms do not change that.`,
  unaskedSent: (columns: Shown) =>
    shown`The new terms do not ask you for these columns: ${columns}. You send them, and these terms do not change that.`,
  unaskedUnsent: (columns: Shown) =>
    shown`The new terms do not ask you for these columns: ${columns}. You do not send them.`,
};
type SentColumnSentence = keyof typeof SENT_COLUMN_SENTENCES;

/** The one sentence a column in this state is named in, or none where nothing
 * about it changes and what is sent is what the terms ask for. */
function sentColumnSentence({
  sentBefore,
  sentAfter,
  askedBefore,
  askedAfter,
}: SentColumnState): SentColumnSentence | undefined {
  if (sentAfter && !sentBefore)
    return askedAfter === false ? "startsUnasked" : "starts";
  if (sentBefore && !sentAfter)
    return askedAfter === true ? "stopsAsked" : "stops";
  if (askedAfter === undefined) {
    if (askedBefore !== true) return undefined;
    return sentAfter ? "staysSent" : "staysUnsent";
  }
  if (askedAfter) {
    if (!sentAfter) return "askedUnsent";
    return askedBefore === true ? undefined : "askedSent";
  }
  // Terms that start to state a list also say what they do not ask for.
  if (sentAfter) return "unaskedSent";
  return askedBefore === true ? "unaskedUnsent" : undefined;
}

/** What this party sends, and what the partner's terms ask of it. `standing`
 * is whether all that is said was so before. `leaveOutSent` says nothing of a
 * column that is sent before as after. */
function sentChanges(
  listBefore: ReadonlyArray<PayloadColumn> | undefined,
  listAfter: ReadonlyArray<PayloadColumn> | undefined,
  { starts, stops, stays }: ColumnSending,
  leaveOutSent: boolean,
): { sentences: ColumnSentences; standing: boolean } {
  const columnIn = (
    list: ReadonlyArray<PayloadColumn> | undefined,
    name: string,
  ) => list?.find((column) => column.name === name);
  const named = new Map<SentColumnSentence, Array<PayloadColumn>>();
  let columnsStand = true;
  for (const name of new Set([
    ...starts,
    ...stops,
    ...(leaveOutSent ? [] : stays),
    ...[...(listAfter ?? []), ...(listBefore ?? [])].map(
      (column) => column.name,
    ),
  ])) {
    if (leaveOutSent && stays.includes(name)) continue;
    const [was, is] = [columnIn(listBefore, name), columnIn(listAfter, name)];
    const state: SentColumnState = {
      sentBefore: stops.includes(name) || stays.includes(name),
      sentAfter: starts.includes(name) || stays.includes(name),
      askedBefore: listBefore && was !== undefined,
      askedAfter: listAfter && is !== undefined,
    };
    const says = sentColumnSentence(state);
    if (says === undefined) continue;
    if (
      state.sentBefore !== state.sentAfter ||
      state.askedBefore !== state.askedAfter
    )
      columnsStand = false;
    // A description comes or goes with the column's place in the list.
    const column =
      was === undefined || is === undefined
        ? (was ?? is ?? { name })
        : { name };
    named.set(says, [...(named.get(says) ?? []), column]);
  }
  const lists = [
    ...(listBefore !== undefined && listAfter === undefined
      ? [
          displayText`The new terms do not say which columns your partner expects from you.`,
        ]
      : []),
    ...(listBefore === undefined &&
    listAfter?.length === 0 &&
    starts.length + stays.length === 0
      ? [displayText`The new terms ask you for no columns.`]
      : []),
  ];
  const details =
    listBefore !== undefined && listAfter !== undefined
      ? columnListDetails(listBefore, listAfter)
      : () => [];
  return {
    sentences: (room) => [
      ...lists,
      ...(
        Object.keys(SENT_COLUMN_SENTENCES) as Array<SentColumnSentence>
      ).flatMap((says) =>
        saysOf(named.get(says) ?? [], SENT_COLUMN_SENTENCES[says], room),
      ),
      ...details(room),
    ],
    standing: columnsStand && lists.length === 0 && details(WHOLE).length === 0,
  };
}

/** Said where the columns this party receives are left unstated: a run takes
 * those the partner then sends. */
const RECEIVES_WHAT_IS_SENT = displayText`Your next exchange takes whatever columns your partner sends.`;

function receivedChanges(
  before: LinkageTerms,
  after: LinkageTerms,
): ColumnSentences {
  const receives = ({ output, algorithm }: LinkageTerms) =>
    output.expectsOutput && algorithm !== "psi-c";
  const listBefore = before.payload?.receive;
  const listAfter = after.payload?.receive;
  const only = (
    list: ReadonlyArray<PayloadColumn> = [],
    other: ReadonlyArray<PayloadColumn> = [],
  ) => list.filter((column) => !other.some(({ name }) => name === column.name));
  const added = only(listAfter, listBefore);
  const dropped = only(listBefore, listAfter);
  const turned =
    receives(before) === receives(after)
      ? []
      : [
          receives(after)
            ? displayText`With these terms, you can receive columns from your partner.`
            : displayText`With these terms, you receive no columns from your partner.`,
        ];
  if (listBefore === undefined || listAfter === undefined)
    return (room) => [
      ...turned,
      ...(listAfter === undefined
        ? listBefore === undefined
          ? []
          : [
              shownSentence(
                shown`Your partner's terms do not say which columns they send you. Before: ${columnsText(dropped, room)}.`,
              ),
              ...(receives(after) ? [RECEIVES_WHAT_IS_SENT] : []),
            ]
        : [
            shownSentence(
              shown`Your partner's terms now say which columns they send you: ${columnsText(added, room)}.`,
            ),
          ]),
    ];
  const details = columnListDetails(listBefore, listAfter);
  return (room) => [
    ...turned,
    ...saysOf(
      added,
      (names) =>
        shown`With these terms, you also receive these columns from your partner: ${names}.`,
      room,
    ),
    ...saysOf(
      dropped,
      (names) =>
        shown`With these terms, you will not receive these columns from your partner: ${names}.`,
      room,
    ),
    ...details(room),
  ];
}

function resultsText({ output }: LinkageTerms): Shown {
  if (output.expectsOutput)
    return shownWhole(
      RESULTS_DIRECTION_LABELS[output.shareWithPartner ? "both" : "inviter"],
    );
  return output.shareWithPartner
    ? shownWhole(RESULTS_DIRECTION_LABELS.partner)
    : shown`Neither of you`;
}

const PARTNER_DUPLICATE_MATCHES = {
  allowed: shown`several of your partner's records can match one of yours`,
  notAllowed: shown`no more than one of your partner's records matches one of yours`,
};

const duplicateMatches = (
  words: Record<"allowed" | "notAllowed", Shown>,
  deduplicate: boolean,
) => words[deduplicate ? "allowed" : "notAllowed"];

/** How the keys run. Count-only terms run them in order, each over all
 * records, whichever strategy they declare (docs/spec/PSI_C.md). */
function strategyText({ algorithm, linkageStrategy }: LinkageTerms): Shown {
  return algorithm === "psi-c"
    ? shown`Keys run in order, each over all records`
    : shownWhole(
        LINKAGE_STRATEGY_OPTION_COPY[linkageStrategy].description.replace(
          /\.$/,
          "",
        ),
      );
}

/** What each member of the terms adds under "Other terms", where its two
 * values differ. The members left to the other parts say nothing here. */
const OTHER_TERMS: {
  [Member in keyof Required<LinkageTerms>]: (
    before: LinkageTerms,
    after: LinkageTerms,
    partnerChoice: TermsWording | undefined,
  ) => Array<Displayable>;
} = {
  linkageKeys: () => [],
  output: () => [],
  payload: () => [],
  linkageFields: (before, after) => {
    // By name alone: a field of a new type in its old place is said already.
    const names = ({ linkageFields }: LinkageTerms) =>
      linkageFields.map(({ name }) => name);
    return sameOrder(names(before), names(after))
      ? []
      : [
          displayText`What the linkage keys use is listed in a different order.`,
        ];
  },
  algorithm: (before, after) => [
    changes(
      shown`The matching method changes`,
      shownWhole(MATCHING_METHOD_LABELS[before.algorithm]),
      shownWhole(MATCHING_METHOD_LABELS[after.algorithm]),
    ),
  ],
  linkageStrategy: (before, after, partnerChoice) => {
    const counts = [before, after].filter(
      ({ algorithm }) => algorithm === "psi-c",
    );
    if (counts.length === 2)
      return [
        displayText`${shownWhole(LINKAGE_STRATEGY_LABEL).words} is written differently, with no effect while only the count is revealed.`,
      ];
    return [
      changes(
        // Count-only terms run the keys one way, whichever they declare.
        partnerChoice === undefined || counts.length > 0
          ? shown`${shownWhole(LINKAGE_STRATEGY_LABEL)} changes`
          : shownWhole(
              termsDifferenceSentence(
                linkageStrategyDifference(
                  before.linkageStrategy,
                  after.linkageStrategy,
                  partnerChoice,
                ),
              ).replace(/\.$/, ""),
            ),
        strategyText(before),
        strategyText(after),
      ),
    ];
  },
  deduplicate: (before, after) => {
    const own = {
      allowed: shownWhole(OWN_DUPLICATE_MATCHES.allowed),
      notAllowed: shownWhole(OWN_DUPLICATE_MATCHES.notAllowed),
    };
    return [
      changes(
        shown`Your duplicate setting changes`,
        duplicateMatches(own, before.deduplicate),
        duplicateMatches(own, after.deduplicate),
      ),
    ];
  },
  date: (before, after) => [
    changes(
      shown`The date of the terms changes`,
      quoted(before.date),
      quoted(after.date),
    ),
  ],
  identity: (before, after) => [
    changes(
      shown`Your name in the terms changes`,
      optionalText(before.identity),
      optionalText(after.identity),
    ),
  ],
  version: (before, after) => [
    changes(
      shown`The version number in the terms changes`,
      optionalText(before.version),
      optionalText(after.version),
    ),
  ],
  legalAgreement: ({ legalAgreement: before }, { legalAgreement: after }) => {
    if (before === undefined || after === undefined) {
      const agreement = before ?? after;
      const text = shown`reference ${optionalText(agreement?.reference)}, purpose ${optionalText(agreement?.purpose)}, end date ${optionalText(agreement?.expirationDate)}`;
      return [
        changes(
          shown`The legal agreement changes`,
          before === undefined ? shown`none` : text,
          after === undefined ? shown`none` : text,
        ),
      ];
    }
    const parts: Record<keyof typeof before, Shown> = {
      reference: shown`The legal agreement's reference changes`,
      purpose: shown`The legal agreement's purpose changes`,
      expirationDate: shown`The legal agreement's end date changes`,
    };
    return (Object.keys(parts) as Array<keyof typeof before>).flatMap((part) =>
      same(before[part], after[part])
        ? []
        : [
            changes(
              parts[part],
              optionalText(before[part]),
              optionalText(after[part]),
            ),
          ],
    );
  },
};

function optionalText(text: string | undefined): Shown {
  return text === undefined
    ? shown`none`
    : quoted(text, WARNING_MESSAGE_MAX_DISPLAY_LENGTH);
}

/** A raw sentence of {@link ToldDifferences}, ready to show. */
const toldSentence = (sentence: string): Displayable =>
  redactAndSanitizeForDisplay(sentence, {
    maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  });

function otherChanges({
  before,
  after,
  partnerChoice,
  told,
}: TermsToCompare): Array<Displayable> {
  return [
    ...(told?.other ?? []).map(toldSentence),
    ...(Object.keys(OTHER_TERMS) as Array<keyof LinkageTerms>).flatMap(
      (member) =>
        same(before[member], after[member]) ||
        (told !== undefined && TOLD_TERMS.includes(member))
          ? []
          : OTHER_TERMS[member](before, after, partnerChoice),
    ),
  ];
}

const WHOLE: ColumnRoom = { descriptions: true, names: Infinity };

/** The sentences of a part, shortened until they pass `fits`: first without
 * the descriptions of columns, then listing as many names as fit. */
function shortened(
  sentences: ColumnSentences,
  fits: (sentences: ReadonlyArray<Displayable>) => boolean,
): Array<Displayable> {
  const naming = (names: number) => sentences({ descriptions: false, names });
  for (const whole of [sentences(WHOLE), naming(Infinity)])
    if (fits(whole)) return whole;
  let names = 1;
  while (fits(naming(2 * names))) names *= 2;
  for (let step = names / 2; step >= 1; step /= 2)
    if (fits(naming(names + step))) names += step;
  return naming(names);
}

/** What taking on the terms `after` changes, for a party that held `before`.
 * `orderText`, where given, is what is said of the order of the keys in place
 * of both orders. */
export function termsChangeSummary(
  terms: TermsToCompare,
  orderText?: KeyOrderText,
): TermsChangeSummary {
  return composedSummary(terms, orderText).whole;
}

/** {@link termsChangeSummary} `whole`, and `short`, whose lists of columns are
 * shortened where the sentences on what is sent, or on what is received, do not
 * pass `fits`. */
export function termsChangeSummaryWithin(
  terms: TermsToCompare,
  fits: (sentences: ReadonlyArray<Displayable>) => boolean,
): { whole: TermsChangeSummary; short: TermsChangeSummary } {
  const { whole, sent, received } = composedSummary(terms);
  return {
    whole,
    short: {
      ...whole,
      sent: shortened(sent, fits),
      received: shortened(received, fits),
    },
  };
}

const toldOr = (
  told: ReadonlyArray<string> | undefined,
  otherwise: () => Array<Displayable>,
): Array<Displayable> =>
  told === undefined || told.length === 0
    ? otherwise()
    : told.map(toldSentence);

function composedSummary(
  terms: TermsToCompare,
  orderText?: KeyOrderText,
): {
  whole: TermsChangeSummary;
  sent: ColumnSentences;
  received: ColumnSentences;
} {
  const { before, after, partnerDeduplicate, sending, told } = terms;
  const compared: Compared = {
    before,
    after,
    nameField: fieldNamer(before, after, "full"),
    nameKeyField: fieldNamer(before, after, "compact"),
  };
  const fields = fieldChanges(compared);
  const keys = keyChanges(compared, orderText);
  const sent = sentChanges(
    before.payload?.send,
    after.payload?.send,
    sending,
    told !== undefined,
  );
  const received = receivedChanges(before, after);
  const other = otherChanges(terms);
  // A list that differs has a sentence of its own, so this is a `payload`
  // stated empty on one side and absent on the other.
  if (
    !same(before.payload, after.payload) &&
    same(before.payload ?? {}, after.payload ?? {})
  )
    other.push(
      displayText`The lists of columns are written differently, with the same columns.`,
    );
  const { before: expected, after: stated } = partnerDeduplicate;
  if (expected !== undefined && stated !== undefined && expected !== stated)
    other.push(
      changes(
        shown`Your partner's duplicate setting changes`,
        duplicateMatches(PARTNER_DUPLICATE_MATCHES, expected),
        duplicateMatches(PARTNER_DUPLICATE_MATCHES, stated),
      ),
    );
  const summary = {
    added: [...fields.added, ...keys.added],
    removed: [...fields.removed, ...keys.removed],
    changed: [...fields.changed, ...keys.changed],
    sent: toldOr(told?.sent, () => sent.sentences(WHOLE)),
    received: toldOr(told?.received, () => received(WHOLE)),
    results:
      told !== undefined
        ? told.results.map(toldSentence)
        : same(before.output, after.output)
          ? []
          : [
              // The row's own label says what this is.
              displayText`Before: ${resultsText(before).words}. After: ${resultsText(after).words}.`,
            ],
    other,
  };
  const { sent: _sent, ...rest } = summary;
  const differs =
    !sent.standing || Object.values(rest).some((part) => part.length > 0);
  if (expected === undefined && stated !== undefined)
    other.push(
      displayText`Your partner's duplicate setting is new here: ${duplicateMatches(PARTNER_DUPLICATE_MATCHES, stated).words}.`,
    );
  return {
    whole: { ...summary, differs },
    sent: sent.sentences,
    received,
  };
}
