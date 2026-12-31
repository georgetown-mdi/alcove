/**
 * What a partner's changed terms change in a saved exchange, one sentence for
 * each difference between the terms it holds and the ones accepting would
 * store. Every differing part of the two documents has a sentence: one whose
 * details cannot be shown is still named. The partner's text is redacted and
 * escaped here, once.
 */

import {
  FUZZY_COMPARISON_LABELS,
  fieldLabelsByName,
  inDisplayQuotes,
  nameRepeatsCommonIdLabel,
} from "@alcove/consent/invitationSummary";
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
import { MAX_DECLARED_NAMES_SHOWN } from "@alcove/consent/declaredNameBound";
import { builtInAllowedCharacters } from "@alcove/standardization/builtInLinkageTerms";

import {
  MATCHING_METHOD_LABELS,
  RESULTS_DIRECTION_LABELS,
} from "@psi/formatting";
import { LINKAGE_STRATEGY_OPTION_COPY } from "@psi/linkageStrategyChoice";
import { OWN_DUPLICATE_MATCHES } from "@psi/deduplicateChoice";
import { managedSendingChange } from "@psi/managed/managedTermsDecision";

import type {
  LinkageField,
  LinkageKey,
  LinkageKeyElement,
  LinkageTerms,
  PayloadColumn,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { ConfigRow } from "./managedDetailModel";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { ManagedTermsDecision } from "@psi/managed/managedTermsDecision";

/** The differences between two sets of terms, a sentence each. */
export interface TermsChangeSummary {
  added: Array<Displayable>;
  removed: Array<Displayable>;
  changed: Array<Displayable>;
  sent: Array<Displayable>;
  received: Array<Displayable>;
  results: Array<Displayable>;
  other: Array<Displayable>;
  /** Whether the terms differ. What the exchange held no value for, and the
   * partner's terms state, is said in `other` and is no difference. */
  differs: boolean;
}

/** Text ready to show, and whether any of what it stands for was left out. */
interface Shown {
  words: Displayable;
  cut: boolean;
}

const shownWhole = (text: string): Shown => ({
  words: sanitizeForDisplay(text, { maxLength: Number.MAX_SAFE_INTEGER }),
  cut: false,
});

/** Partner text in quotes, so none of it reads as this page's own words. */
function quoted(raw: string, maxLength?: number): Shown {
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
function shown(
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

/** `line`, saying so where part of it is not shown. */
function sentence(line: Shown): Displayable {
  return line.cut
    ? displayText`${line.words} Part of this is not shown here. Ask your partner for the rest.`
    : line.words;
}

/** That `lead` changes, with both values, or, where the two read the same
 * here, that they differ. */
function changes(lead: Shown, before: Shown, after: Shown): Displayable {
  return before.words === after.words
    ? displayText`${lead.words} in a way this page cannot show. Ask your partner what changed.`
    : sentence(shown`${lead}. Before: ${before}. After: ${after}.`);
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

/** The two documents' terms, and how their fields are named in text. */
interface Compared {
  before: LinkageTerms;
  after: LinkageTerms;
  nameField: (field: LinkageField) => Shown;
}

/** Names a field by its type in plain words, and by its own name too where the
 * type alone does not tell it from another field of either document. */
function fieldNamer(
  before: LinkageTerms,
  after: LinkageTerms,
): Compared["nameField"] {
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
      words === undefined ? quoted(type) : { words: words.compact, cut: false };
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
  condition: shown`only checked for whether it is missing`,
  unused: shown`in the terms, but not used`,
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
          : shown`removed`;
    return changes(
      shown`Whether titles and suffixes are allowed in ${field} changes`,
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
      shown`Whether ${field} must be valid changes`,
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
    const some = (values: ReadonlyArray<string>) => {
      const first = namesOf(values.slice(0, MAX_DECLARED_NAMES_SHOWN));
      const more = values.length - MAX_DECLARED_NAMES_SHOWN;
      return more > 0 ? shown`${first}, and ${more} more` : first;
    };
    const added = only(after, before);
    const dropped = only(before, after);
    return added.length + dropped.length === 0
      ? displayText`The excluded values for ${field.words} are listed differently, but they are the same values.`
      : sentence(
          shown`The excluded values for ${field} change. Added: ${some(added)}. Dropped: ${some(dropped)}.`,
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
    ...(affixesAllowed === false ? [shown`titles and suffixes removed`] : []),
    ...(validOnly === true ? [shown`only valid values`] : []),
    ...(exclude !== undefined && exclude.length > 0
      ? [
          exclude.length === 1
            ? shown`1 excluded value`
            : shown`${exclude.length} excluded values`,
        ]
      : []),
  ];
  return rules.length === 0 ? undefined : listed(rules);
}

function withRules(line: Shown, field: LinkageField): Displayable {
  const rules = constraintText(field);
  return sentence(rules === undefined ? line : shown`${line} Rules: ${rules}.`);
}

function addedField(field: LinkageField, { after, nameField }: Compared) {
  const label = nameField(field);
  const line: Record<FieldUse, Shown> = {
    matched: shown`Your partner adds ${label} to what is matched on.`,
    condition: shown`Your partner adds ${label}, only to check whether it is missing.`,
    unused: shown`Your partner adds ${label} to the terms, but no linkage key uses it.`,
  };
  return withRules(line[fieldUse(after, field.name)], field);
}

function removedField(field: LinkageField, { before, nameField }: Compared) {
  const label = nameField(field);
  const line: Record<FieldUse, Shown> = {
    matched: shown`Your partner removes ${label} from what is matched on.`,
    condition: shown`Your partner removes ${label}, which was only checked for whether it is missing.`,
    unused: shown`Your partner removes ${label} from the terms. No linkage key used it.`,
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
            shown`How ${field} is used changes`,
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
          displayText`The rules for ${field.words} are written differently, with the same effect.`,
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
  return params.length === 0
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
  nameField: Compared["nameField"],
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
  nameField: Compared["nameField"],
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
  nameField: Compared["nameField"],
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
  const { name: _name, ...content } = key;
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

function keyChanges(compared: Compared): Matching {
  const { before, after, nameField } = compared;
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
      if (newName !== undefined) {
        const [was, is] = [quoted(key.name), quoted(newName)];
        return [
          was.words === is.words
            ? displayText`The name of the linkage key ${was.words} changes in a way this page cannot show. Ask your partner what changed.`
            : sentence(
                shown`Your partner renames the linkage key ${was} to ${is}. What it matches on stays the same.`,
              ),
        ];
      }
      const now = keysAfter.get(key.name);
      if (
        now === undefined ||
        same(contentsBefore[index], keyContent(now, after))
      )
        return [];
      return [
        changes(
          shown`The linkage key ${quoted(key.name)} changes`,
          keyText(key, before, nameField),
          keyText(now, after, nameField),
        ),
      ];
    },
  );
  return {
    added: added.map((key) =>
      sentence(
        shown`Your partner adds the linkage key ${quoted(key.name)}, which matches on ${keyText(key, after, nameField)}.`,
      ),
    ),
    removed: removed.map((key) =>
      sentence(
        shown`Your partner removes the linkage key ${quoted(key.name)}, which matched on ${keyText(key, before, nameField)}.`,
      ),
    ),
    changed: [
      ...changed,
      ...(sameOrder(
        before.linkageKeys.map(({ name }) => renamed.get(name) ?? name),
        after.linkageKeys.map(({ name }) => name),
      )
        ? []
        : [
            changes(
              shown`The order of the linkage keys changes`,
              namesOf(before.linkageKeys.map(({ name }) => name)),
              namesOf(after.linkageKeys.map(({ name }) => name)),
            ),
          ]),
    ],
  };
}

/** Whether `after` lists what it shares with `before` in the same order, with
 * everything new after it. */
function sameOrder(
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
): Array<Displayable> {
  const text = (description: string | undefined) =>
    description === undefined
      ? shown`none`
      : quoted(description, WARNING_MESSAGE_MAX_DISPLAY_LENGTH);
  return [
    ...after.flatMap((column) => {
      const was = before.find(({ name }) => name === column.name);
      return was === undefined || same(was, column)
        ? []
        : [
            changes(
              shown`The description of the column ${quoted(column.name)} changes`,
              text(was.description),
              text(column.description),
            ),
          ];
    }),
    ...(sameOrder(
      before.map(({ name }) => name),
      after.map(({ name }) => name),
    )
      ? []
      : [displayText`The columns are listed in a different order.`]),
  ];
}

/** The names each list has that the other does not, where both are stated. */
function columnNameChanges(
  before: ReadonlyArray<PayloadColumn>,
  after: ReadonlyArray<PayloadColumn>,
) {
  const missingFrom = (
    from: ReadonlyArray<PayloadColumn>,
    list: ReadonlyArray<PayloadColumn>,
  ) =>
    list
      .map(({ name }) => name)
      .filter((column) => !from.some(({ name }) => name === column));
  return {
    added: missingFrom(before, after),
    dropped: missingFrom(after, before),
  };
}

/** What `named` says of `names`, or nothing where there are none. */
const saysOf = (
  names: ReadonlyArray<string>,
  named: (names: Shown) => Shown,
): Array<Displayable> =>
  names.length === 0 ? [] : [sentence(named(namesOf(names)))];

/** What this party sends, and what the partner's terms say of it. The choice
 * of columns is this party's, and a terms change leaves it as stored. */
function sentChanges(
  decision: Pick<ManagedTermsDecision, "before" | "exchangeFile" | "write">,
): Array<Displayable> {
  const { before, exchangeFile } = decision;
  const termsBefore = before.linkageTerms;
  const termsAfter = exchangeFile.linkageTerms;
  const { starts, stops } = managedSendingChange(decision);
  const sending = [
    ...saysOf(
      starts,
      (names) =>
        shown`With these terms, your partner also receives these columns from you: ${names}.`,
    ),
    ...saysOf(
      stops,
      (names) =>
        shown`With these terms, your partner no longer receives these columns from you: ${names}.`,
    ),
  ];
  const listBefore = termsBefore.payload?.send;
  const listAfter = termsAfter.payload?.send;
  const { added, dropped } = columnNameChanges(
    listBefore ?? [],
    listAfter ?? [],
  );
  // One the partner stops receiving is already named.
  const unlisted = dropped.filter((name) => !stops.includes(name));
  if (listBefore === undefined || listAfter === undefined)
    return [
      ...sending,
      ...(listAfter !== undefined
        ? [
            sentence(
              shown`Your partner's terms say which columns they expect from you: ${namesOf(added)}. This does not change which columns you send.`,
            ),
          ]
        : listBefore !== undefined &&
            (unlisted.length > 0 || dropped.length === 0)
          ? [
              sentence(
                shown`Your partner's terms do not say which columns they expect from you. This exchange lists: ${namesOf(unlisted)}.`,
              ),
            ]
          : []),
    ];
  return [
    ...sending,
    ...saysOf(
      added,
      (names) =>
        shown`Your partner's terms ask you for these columns, which this exchange does not list: ${names}. This does not start sending them.`,
    ),
    ...saysOf(
      unlisted,
      (names) =>
        shown`Your partner's terms do not ask you for these columns, which this exchange lists: ${names}. This does not stop sending them.`,
    ),
    ...columnListDetails(listBefore, listAfter),
  ];
}

function receivedChanges(
  before: LinkageTerms,
  after: LinkageTerms,
): Array<Displayable> {
  const receives = ({ output, algorithm }: LinkageTerms) =>
    output.expectsOutput && algorithm !== "psi-c";
  const listBefore = before.payload?.receive;
  const listAfter = after.payload?.receive;
  const { added, dropped } = columnNameChanges(
    listBefore ?? [],
    listAfter ?? [],
  );
  const turned =
    receives(before) === receives(after)
      ? []
      : [
          receives(after)
            ? displayText`With these terms, you can receive columns from your partner.`
            : displayText`With these terms, you receive no columns from your partner.`,
        ];
  if (listBefore === undefined || listAfter === undefined)
    return [
      ...turned,
      ...(listAfter === undefined
        ? listBefore === undefined
          ? []
          : [
              sentence(
                shown`Your partner's terms no longer say which columns they send you. Before: ${namesOf(dropped)}.`,
              ),
            ]
        : [
            sentence(
              shown`Your partner's terms now say which columns they send you: ${namesOf(added)}.`,
            ),
          ]),
    ];
  return [
    ...turned,
    ...saysOf(
      added,
      (names) =>
        shown`With these terms, you also receive these columns from your partner: ${names}.`,
    ),
    ...saysOf(
      dropped,
      (names) =>
        shown`With these terms, you no longer receive these columns from your partner: ${names}.`,
    ),
    ...columnListDetails(listBefore, listAfter),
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

/** What each member of the terms adds under "Other terms", where its two
 * values differ. The members left to the other parts say nothing here. */
const OTHER_TERMS: {
  [Member in keyof Required<LinkageTerms>]: (
    before: LinkageTerms,
    after: LinkageTerms,
  ) => Array<Displayable>;
} = {
  linkageKeys: () => [],
  output: () => [],
  payload: () => [],
  linkageFields: (before, after) => {
    const names = ({ linkageFields }: LinkageTerms) =>
      linkageFields.map(({ name, type }) => JSON.stringify([name, type]));
    return sameOrder(names(before), names(after))
      ? []
      : [
          displayText`What the linkage keys use is listed in a different order.`,
        ];
  },
  algorithm: (before, after) => [
    changes(
      shown`What the exchange reveals changes`,
      shownWhole(MATCHING_METHOD_LABELS[before.algorithm]),
      shownWhole(MATCHING_METHOD_LABELS[after.algorithm]),
    ),
  ],
  linkageStrategy: (before, after) => [
    changes(
      shown`The linkage strategy changes`,
      shownWhole(LINKAGE_STRATEGY_OPTION_COPY[before.linkageStrategy].label),
      shownWhole(LINKAGE_STRATEGY_OPTION_COPY[after.linkageStrategy].label),
    ),
  ],
  deduplicate: (before, after) => {
    const own = {
      allowed: shownWhole(OWN_DUPLICATE_MATCHES.allowed),
      notAllowed: shownWhole(OWN_DUPLICATE_MATCHES.notAllowed),
    };
    return [
      changes(
        shown`Your duplicate matches change`,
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

function otherChanges(
  before: LinkageTerms,
  after: LinkageTerms,
): Array<Displayable> {
  return (Object.keys(OTHER_TERMS) as Array<keyof LinkageTerms>).flatMap(
    (member) =>
      same(before[member], after[member])
        ? []
        : OTHER_TERMS[member](before, after),
  );
}

/** What accepting the terms `decision` is for changes. */
export function termsChangeSummary(
  decision: Pick<ManagedTermsDecision, "before" | "exchangeFile" | "write">,
): TermsChangeSummary {
  const before = decision.before.linkageTerms;
  const after = decision.exchangeFile.linkageTerms;
  const compared: Compared = {
    before,
    after,
    nameField: fieldNamer(before, after),
  };
  const fields = fieldChanges(compared);
  const keys = keyChanges(compared);
  const sent = sentChanges(decision);
  const received = receivedChanges(before, after);
  const other = otherChanges(before, after);
  if (
    !same(before.payload, after.payload) &&
    sent.length + received.length === 0
  )
    other.push(
      displayText`The lists of columns are written differently, with the same columns.`,
    );
  const expected = decision.before.expectedPartnerDeduplicate;
  const stated = decision.exchangeFile.expectedPartnerDeduplicate;
  if (expected !== undefined && stated !== undefined && expected !== stated)
    other.push(
      changes(
        shown`Your partner's duplicate matches change`,
        duplicateMatches(PARTNER_DUPLICATE_MATCHES, expected),
        duplicateMatches(PARTNER_DUPLICATE_MATCHES, stated),
      ),
    );
  const summary = {
    added: [...fields.added, ...keys.added],
    removed: [...fields.removed, ...keys.removed],
    changed: [...fields.changed, ...keys.changed],
    sent,
    received,
    results: same(before.output, after.output)
      ? []
      : [
          // The row's own label says what this is.
          displayText`Before: ${resultsText(before).words}. After: ${resultsText(after).words}.`,
        ],
    other,
  };
  const differs = Object.values(summary).some((part) => part.length > 0);
  if (expected === undefined && stated !== undefined)
    other.push(
      displayText`This exchange held no value for your partner's duplicate matches. With these terms, ${duplicateMatches(PARTNER_DUPLICATE_MATCHES, stated).words}.`,
    );
  return { ...summary, differs };
}

const NO_CHANGE = "No change";

/** The rows showing `summary`. What is matched on, sent and received, and who
 * gets the results, each say so where they stay the same. */
export function termsChangeRows(summary: TermsChangeSummary): Array<ConfigRow> {
  const always = (
    label: string,
    values: ReadonlyArray<Displayable>,
  ): ConfigRow =>
    values.length > 0 ? { label, values } : { label, muted: NO_CHANGE };
  const matching = [
    { label: "Added", values: summary.added },
    { label: "Removed", values: summary.removed },
    { label: "Changed", values: summary.changed },
  ].filter(({ values }) => values.length > 0);
  return [
    ...(matching.length > 0
      ? matching
      : [{ label: "What is matched on", muted: NO_CHANGE }]),
    always("What you send", summary.sent),
    always("What you receive", summary.received),
    always("Who gets the results", summary.results),
    ...(summary.other.length > 0
      ? [{ label: "Other terms", values: summary.other }]
      : []),
  ];
}
