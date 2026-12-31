/**
 * This party's own change to what a saved exchange matches on
 * (docs/spec/MANAGED_EXCHANGE_RUNS.md, "Changing what an exchange matches on"):
 * its linkage keys, on or off and in order, its strategy, its duplicate
 * matching, and the columns chosen for its fields. Pure.
 *
 * An edit holds no copy of the exchange's columns or cleaning. Everything here
 * takes the stored terms beside it, and {@link managedMatchingOf} gives the
 * stored fields and keys back as they are stored, so an edit undone leaves the
 * stored document.
 */

import {
  DEFAULT_LINKAGE_RULE_SET,
  DEFAULT_PRECISION_FLOOR_SELECTION,
  PRECISION_FLOORS,
  linkageKeysAtPrecisionFloor,
} from "@alcove/standardization/builtInLinkageTerms";
import { SEMANTIC_TYPES } from "@alcove/linkage-terms/semanticType";
import { decideLinkageTermsVerdict } from "@alcove/standardization/linkageSatisfiability";
import { fieldSourceColumnTypes } from "@alcove/standardization/standardization";
import { inferMetadataForEveryColumn } from "@alcove/linkage-terms/metadata";
import { keyAsRun } from "@alcove/standardization/linkageKeyEffect";
import { linkageKeyFieldNames } from "@alcove/linkage-terms/linkageTermsSchema";

import { encodeKeyForComparison } from "../linkageComparison";

import { fieldsRead, managedMetadataOver } from "./managedTermsColumns";
import {
  managedColumnsChoosable,
  managedFieldLines,
  managedOwnSideUnder,
  withManagedFieldChoice,
} from "./managedTermsFieldChoices";

import type {
  LinkageField,
  LinkageKey,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  ManagedFieldChoice,
  ManagedFieldLine,
} from "./managedTermsFieldChoices";
import type { DraftKey } from "../authoring/advancedInviteTypes";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { GradedLinkageKey } from "@alcove/standardization/linkageSatisfiability";
import type { ManagedInputHeader } from "./managedTermsColumns";
import type { PrecisionFloor } from "@alcove/standardization/builtInLinkageTerms";

type FieldType = LinkageField["type"];

/** The parts of the terms this party changes here. */
export type ManagedMatching = Pick<
  LinkageTerms,
  "linkageFields" | "linkageKeys" | "linkageStrategy" | "deduplicate"
>;

/** A change in progress. */
export interface ManagedMatchingEdit {
  /** Every key listed, in match order. With a `floor`, the built-in keys it
   * leaves out are here too, and {@link managedKeysShown} leaves them out. */
  keys: ReadonlyArray<DraftKey>;
  /** The built-in rule choice; absent for keys that are not all built-in. */
  floor?: PrecisionFloor;
  linkageStrategy: LinkageTerms["linkageStrategy"];
  deduplicate: boolean;
  /** The columns and date formats chosen, for every field ever read here. */
  choices: ReadonlyArray<ManagedFieldChoice>;
}

const BUILT_IN_FIELDS = DEFAULT_LINKAGE_RULE_SET.linkageFields;

/** A field of each type, declared as the built-in terms do where they do. */
const FIELD_OF_EACH_TYPE: ReadonlyArray<LinkageField> = [
  ...BUILT_IN_FIELDS,
  ...SEMANTIC_TYPES.filter(
    (type): type is FieldType =>
      type !== "identifier" &&
      type !== "other" &&
      !BUILT_IN_FIELDS.some((field) => field.type === type),
  ).map((type): LinkageField => ({ name: type, type })),
];

const withName = (field: LinkageField, name: string): LinkageField =>
  field.name === name ? field : { ...field, name };

/** Every field a key can read: the stored ones, and one of each type they do not
 * have. */
export function managedFieldsOffered({
  linkageFields,
}: Pick<LinkageTerms, "linkageFields">): Array<LinkageField> {
  const taken = new Set(linkageFields.map(({ name }) => name));
  const unused = (name: string): string => {
    let candidate = name;
    for (let n = 2; taken.has(candidate); n++) candidate = `${name}_${n}`;
    taken.add(candidate);
    return candidate;
  };
  return [
    ...linkageFields,
    ...FIELD_OF_EACH_TYPE.filter(
      ({ type }) => !linkageFields.some((field) => field.type === type),
    ).map((field) => withName(field, unused(field.name))),
  ];
}

/** The field of `fields` a built-in key reads for `type`: one the stored keys
 * read before one they do not, and one named for its type before another. */
function fieldFor(
  fields: ReadonlyArray<LinkageField>,
  read: ReadonlySet<string>,
  type: string,
): LinkageField | undefined {
  const ofType = fields.filter((field) => field.type === type);
  return (
    ofType.find(({ name }) => read.has(name) && name === type) ??
    ofType.find(({ name }) => read.has(name)) ??
    ofType.find(({ name }) => name === type) ??
    ofType.at(0)
  );
}

/** `key` reading each field under the name `named` gives it. A swap names an
 * element by its alias, or by its field where it has none. */
function keyReading(
  key: LinkageKey,
  named: (field: string) => string,
): LinkageKey {
  if (linkageKeyFieldNames(key).every((field) => named(field) === field))
    return key;
  const swapped = (id: string) =>
    key.elements.some(({ name }) => name === id) ? id : named(id);
  return {
    ...key,
    elements: key.elements.map((element) => ({
      ...element,
      field: named(element.field),
    })),
    ...(key.swap !== undefined && {
      swap: [swapped(key.swap[0]), swapped(key.swap[1])],
    }),
    ...(key.condition !== undefined && {
      condition: { missingField: named(key.condition.missingField) },
    }),
  };
}

/** A built-in key as this exchange's fields are named, and the types it matches
 * on. */
interface BuiltInRule {
  key: LinkageKey;
  types: ReadonlyArray<string>;
}

/** The built-in keys in their own order, read from this exchange's fields. */
function builtInRules(stored: LinkageTerms): Array<BuiltInRule> {
  const fields = managedFieldsOffered(stored);
  const read = fieldsRead(stored);
  // A built-in field is named for its type.
  const named = (type: string) => fieldFor(fields, read, type)?.name ?? type;
  return DEFAULT_LINKAGE_RULE_SET.linkageKeys.map((key) => ({
    key: keyReading(key, named),
    types: key.elements.map(({ field }) => field),
  }));
}

const keyNamesAt = new Map(
  PRECISION_FLOORS.map((floor) => [
    floor,
    new Set(
      linkageKeysAtPrecisionFloor(DEFAULT_LINKAGE_RULE_SET, { floor }).map(
        ({ name }) => name,
      ),
    ),
  ]),
);

const selectedAt = (floor: PrecisionFloor | undefined, name: string): boolean =>
  floor === undefined || keyNamesAt.get(floor)?.has(name) === true;

/** The types `keys` match on, a condition aside. */
function typesMatchedOn(
  fields: ReadonlyArray<LinkageField>,
  keys: ReadonlyArray<LinkageKey>,
): Set<FieldType> {
  const typeOf = new Map(fields.map(({ name, type }) => [name, type]));
  return new Set(
    keys.flatMap(({ elements }) =>
      elements.flatMap(({ field }) => typeOf.get(field) ?? []),
    ),
  );
}

/** The built-in fields a column of one of `types` supplies, by type. */
const suppliedBy = (types: ReadonlySet<string>): Set<string> =>
  new Set(
    BUILT_IN_FIELDS.map(({ type }) => type).filter((type) =>
      fieldSourceColumnTypes(type).some((source) => types.has(source)),
    ),
  );

const rulesOver = (
  rules: ReadonlyArray<BuiltInRule>,
  types: ReadonlySet<string>,
): Array<BuiltInRule> =>
  rules.filter((rule) => rule.types.every((type) => types.has(type)));

/** `listed` with each of `offered` it does not hold put before the first key
 * the built-in order has after it. */
function withKeysOffered(
  listed: ReadonlyArray<DraftKey>,
  offered: ReadonlyArray<DraftKey>,
): Array<DraftKey> {
  const rankOf = new Map(
    offered.map(({ key }, rank) => [encodeKeyForComparison(key), rank]),
  );
  const placed = listed.map((entry) => ({
    entry,
    rank: rankOf.get(encodeKeyForComparison(entry.key)),
  }));
  const held = new Set(placed.map(({ rank }) => rank));
  offered.forEach((entry, rank) => {
    if (held.has(rank)) return;
    const above = placed.findIndex(
      (other) => other.rank !== undefined && other.rank > rank,
    );
    placed.splice(above === -1 ? placed.length : above, 0, { entry, rank });
  });
  return placed.map(({ entry }) => entry);
}

/**
 * The stored terms, opened for a change. Keys that are all built-in ones open
 * as the invitation's guided list does, at the most precise choice that has
 * them all, with the rules left out of the terms turned off.
 */
export function openManagedMatchingEdit(
  stored: LinkageTerms,
): ManagedMatchingEdit {
  const { linkageFields, linkageKeys, linkageStrategy, deduplicate } = stored;
  const listed = linkageKeys.map((key): DraftKey => ({ key, enabled: true }));
  const edit: ManagedMatchingEdit = {
    keys: listed,
    linkageStrategy,
    deduplicate,
    choices: [],
  };
  const offered = rulesOver(
    builtInRules(stored),
    suppliedBy(typesMatchedOn(linkageFields, linkageKeys)),
  ).map(({ key }) => key);
  const encoded = new Set(offered.map(encodeKeyForComparison));
  const floor = PRECISION_FLOORS.find((choice) =>
    linkageKeys.every((key) => {
      const own = encodeKeyForComparison(key);
      return own !== null && encoded.has(own) && selectedAt(choice, key.name);
    }),
  );
  return floor === undefined
    ? edit
    : {
        ...edit,
        floor,
        keys: withKeysOffered(
          listed,
          offered.map((key) => ({
            key,
            enabled: !selectedAt(floor, key.name),
          })),
        ),
      };
}

/** The keys the list shows: all of them, or those the built-in rule choice
 * selects. */
export function managedKeysShown({
  keys,
  floor,
}: Pick<ManagedMatchingEdit, "keys" | "floor">): Array<DraftKey> {
  return keys.filter(({ key }) => selectedAt(floor, key.name));
}

const keysOn = (edit: ManagedMatchingEdit): Array<LinkageKey> =>
  managedKeysShown(edit)
    .filter(({ enabled }) => enabled)
    .map(({ key }) => key);

const effectOf = (key: LinkageKey): string | null =>
  encodeKeyForComparison(keyAsRun(key));

/** The keys that are on, one with the name and the effect of a stored key as
 * that key is stored. */
function keysAskedFor(
  edit: ManagedMatchingEdit,
  { linkageKeys }: LinkageTerms,
): Array<LinkageKey> {
  const storedBy = new Map(linkageKeys.map((key) => [effectOf(key), key]));
  return keysOn(edit).map((key) => {
    const effect = effectOf(key);
    return effect === null ? key : (storedBy.get(effect) ?? key);
  });
}

/**
 * The terms the edit asks for. A stored field is stated as stored while a key
 * reads it, or where no stored key did; a field newly read follows them.
 */
export function managedMatchingOf(
  edit: ManagedMatchingEdit,
  stored: LinkageTerms,
): ManagedMatching {
  const linkageKeys = keysAskedFor(edit, stored);
  const read = fieldsRead({ ...stored, linkageKeys });
  const readBefore = fieldsRead(stored);
  const unread = new Set(
    stored.linkageFields
      .map(({ name }) => name)
      .filter((name) => !readBefore.has(name)),
  );
  return {
    linkageFields: managedFieldsOffered(stored).filter(
      ({ name }) => read.has(name) || unread.has(name),
    ),
    linkageKeys,
    linkageStrategy: edit.linkageStrategy,
    deduplicate: edit.deduplicate,
  };
}

/** Whether the edit asks for other terms than the stored ones. */
export function managedMatchingEdited(
  edit: ManagedMatchingEdit,
  stored: LinkageTerms,
): boolean {
  return (
    !sameKeys(keysAskedFor(edit, stored), stored.linkageKeys) ||
    edit.linkageStrategy !== stored.linkageStrategy ||
    edit.deduplicate !== stored.deduplicate
  );
}

function sameKeys(
  a: ReadonlyArray<LinkageKey>,
  b: ReadonlyArray<LinkageKey>,
): boolean {
  const encoded = (keys: ReadonlyArray<LinkageKey>) =>
    JSON.stringify(keys.map(encodeKeyForComparison));
  return (
    encoded(a) === encoded(b) &&
    a.every((key) => encodeKeyForComparison(key) !== null)
  );
}

/** The key at `index` of the keys shown, turned on or off. */
export function withManagedKeyEnabled(
  edit: ManagedMatchingEdit,
  index: number,
  enabled: boolean,
): ManagedMatchingEdit {
  const turned = managedKeysShown(edit).at(index);
  return {
    ...edit,
    keys: edit.keys.map((entry) =>
      entry === turned ? { ...entry, enabled } : entry,
    ),
  };
}

/** `edit` matching on `field` no more: every key listed that reads it as an
 * element is off. A key that only checks whether it is missing stays as it is. */
export function withManagedFieldStopped(
  edit: ManagedMatchingEdit,
  field: string,
): ManagedMatchingEdit {
  return {
    ...edit,
    keys: edit.keys.map((entry) =>
      matchesOn(entry.key, field) ? { ...entry, enabled: false } : entry,
    ),
  };
}

const matchesOn = ({ elements }: LinkageKey, field: string): boolean =>
  elements.some((element) => element.field === field);

/** A field no key that is on matches on, and whether one still checks if it is
 * missing. */
export interface ManagedFieldLeft {
  field: LinkageField;
  inCondition: boolean;
}

/** The fields `edit` matches on and `next` does not. */
export function managedFieldsLeft(
  edit: ManagedMatchingEdit,
  next: ManagedMatchingEdit,
  stored: LinkageTerms,
): Array<ManagedFieldLeft> {
  const [before, after] = [keysOn(edit), keysOn(next)];
  return managedFieldsOffered(stored)
    .filter(
      ({ name }) =>
        before.some((key) => matchesOn(key, name)) &&
        !after.some((key) => matchesOn(key, name)),
    )
    .map((field) => ({
      field,
      inCondition: after.some(
        ({ condition }) => condition?.missingField === field.name,
      ),
    }));
}

/** The key at `index` of the keys shown, in the place of the one shown before
 * or after it; the edit itself where there is none. */
export function withManagedKeyMoved(
  edit: ManagedMatchingEdit,
  index: number,
  offset: -1 | 1,
): ManagedMatchingEdit {
  const shown = managedKeysShown(edit);
  const moved = shown[index];
  const other = index + offset < 0 ? undefined : shown.at(index + offset);
  if (other === undefined) return edit;
  return {
    ...edit,
    keys: edit.keys.map((entry) =>
      entry === moved ? other : entry === other ? moved : entry,
    ),
  };
}

/** The keys written in expert authoring in the place of the list. */
export function withManagedKeysAuthored(
  edit: ManagedMatchingEdit,
  keys: ReadonlyArray<DraftKey>,
): ManagedMatchingEdit {
  return { ...edit, keys, floor: undefined };
}

/** The types the listed keys match on, and those the stored ones do. */
export function managedTypesInPlay(
  edit: ManagedMatchingEdit,
  stored: LinkageTerms,
): Set<FieldType> {
  return typesMatchedOn(managedFieldsOffered(stored), [
    ...stored.linkageKeys,
    ...edit.keys.map(({ key }) => key),
  ]);
}

/** Every built-in key over the types in play, on, in the place of the list. */
export function withManagedBuiltInKeys(
  edit: ManagedMatchingEdit,
  stored: LinkageTerms,
): ManagedMatchingEdit {
  return {
    ...edit,
    floor: DEFAULT_PRECISION_FLOOR_SELECTION.floor,
    keys: rulesOver(
      builtInRules(stored),
      suppliedBy(managedTypesInPlay(edit, stored)),
    ).map(({ key }) => ({ key, enabled: true })),
  };
}

/** The built-in keys that matching on `type` too makes possible. */
function rulesGained(
  edit: ManagedMatchingEdit,
  stored: LinkageTerms,
  type: string,
): Array<BuiltInRule> {
  const matched: Set<string> = typesMatchedOn(
    managedFieldsOffered(stored),
    keysOn(edit),
  );
  if (matched.has(type)) return [];
  const fresh = [...suppliedBy(new Set([type]))].filter(
    (supplied) => !matched.has(supplied),
  );
  return rulesOver(
    builtInRules(stored),
    new Set([...matched, ...fresh]),
  ).filter((rule) => rule.types.some((read) => fresh.includes(read)));
}

/** The built-in things not matched on that a built-in key can match on beside
 * the ones that are, under `floor`. */
export function managedTypesToAdd(
  edit: ManagedMatchingEdit,
  stored: LinkageTerms,
  floor: PrecisionFloor = edit.floor ?? DEFAULT_PRECISION_FLOOR_SELECTION.floor,
): Array<FieldType> {
  return BUILT_IN_FIELDS.map(({ type }) => type).filter((type) =>
    rulesGained(edit, stored, type).some(({ key }) =>
      selectedAt(floor, key.name),
    ),
  );
}

/**
 * `edit` matching on `type` too: the built-in keys it makes possible are turned
 * on, each put in the built-in order where the list does not hold it yet. Where
 * a key written here has its name, the built-in one takes another.
 */
export function withManagedTypeAdded(
  edit: ManagedMatchingEdit,
  stored: LinkageTerms,
  type: string,
): ManagedMatchingEdit {
  const gained = rulesGained(edit, stored, type).map(({ key }) => key);
  const turnedOn = new Set(gained.map(encodeKeyForComparison));
  const offered =
    edit.floor === undefined
      ? gained
      : rulesOver(
          builtInRules(stored),
          suppliedBy(new Set([...managedTypesInPlay(edit, stored), type])),
        ).map(({ key }) => key);
  const isGained = (key: LinkageKey) =>
    turnedOn.has(encodeKeyForComparison(key));
  const held = new Set(edit.keys.map(({ key }) => encodeKeyForComparison(key)));
  const names = new Set(edit.keys.map(({ key }) => key.name));
  return {
    ...edit,
    keys: withKeysOffered(
      edit.keys.map((entry) =>
        isGained(entry.key) ? { ...entry, enabled: true } : entry,
      ),
      offered.map((key) => ({
        key: held.has(encodeKeyForComparison(key))
          ? key
          : keyNamedApart(key, names),
        enabled: isGained(key) || !selectedAt(edit.floor, key.name),
      })),
    ),
  };
}

function keyNamedApart(
  key: LinkageKey,
  taken: ReadonlySet<string>,
): LinkageKey {
  let name = key.name;
  for (let n = 2; taken.has(name); n++) name = `${key.name} ${n}`;
  return name === key.name ? key : { ...key, name };
}

/**
 * What the input file makes of each key shown: one that is on as a run under the
 * edit would, and one that is off as if every key were on. `undefined` while a
 * key holds a value that cannot be compared with another.
 */
export function managedKeyGrades(
  edit: ManagedMatchingEdit,
  before: ExchangeSpec,
  header: ManagedInputHeader,
): Array<GradedLinkageKey> | undefined {
  const shown = managedKeysShown(edit);
  const gradesOf = (keys: ReadonlyArray<DraftKey>) => {
    const terms = {
      ...before.linkageTerms,
      ...managedMatchingOf({ ...edit, keys }, before.linkageTerms),
    };
    const { metadata, standardization } = managedOwnSideUnder(
      before,
      terms,
      header,
      edit.choices,
    );
    return decideLinkageTermsVerdict(
      [...header.columns],
      terms,
      standardization,
      managedMetadataOver(metadata, header.columns),
    ).keys;
  };
  try {
    const run = gradesOf(edit.keys);
    const every = gradesOf(shown.map((entry) => ({ ...entry, enabled: true })));
    let on = 0;
    return shown.map(({ enabled }, index) =>
      enabled ? run[on++] : every[index],
    );
  } catch {
    return undefined;
  }
}

/**
 * `edit` with a column chosen for each field it newly reads that has none, over
 * the input file: the one column whose type fits the field, by the exchange's
 * own columns or, for one it does not declare, by its name. Where several do,
 * or the exchange stores no choice, it is left to the person.
 */
export function withManagedColumnsFound(
  edit: ManagedMatchingEdit,
  before: ExchangeSpec,
  header: ManagedInputHeader,
): ManagedMatchingEdit {
  if (!managedColumnsChoosable(before)) return edit;
  const terms = {
    ...before.linkageTerms,
    ...managedMatchingOf(edit, before.linkageTerms),
  };
  const readBefore = fieldsRead(before.linkageTerms);
  const seen = new Set(edit.choices.map(({ field }) => field));
  let choices = edit.choices;
  for (;;) {
    const line = managedFieldLines(before, terms, header, choices).find(
      ({ field: { name }, inFile }) =>
        !inFile && !readBefore.has(name) && !seen.has(name),
    );
    if (line === undefined) break;
    seen.add(line.field.name);
    const column = columnFoundFor(before, line);
    if (column !== undefined)
      choices = withManagedFieldChoice(choices, {
        field: line.field.name,
        column,
      });
  }
  return choices === edit.choices ? edit : { ...edit, choices };
}

function columnFoundFor(
  { metadata }: ExchangeSpec,
  { field, columnChoices }: ManagedFieldLine,
): string | undefined {
  const typeOf = (column: string) =>
    metadata?.find(({ name }) => name === column)?.type ??
    inferMetadataForEveryColumn([column], []).at(0)?.type;
  for (const type of fieldSourceColumnTypes(field.type)) {
    const found = columnChoices.filter((column) => typeOf(column) === type);
    if (found.length > 0) return found.length === 1 ? found[0] : undefined;
  }
  return undefined;
}
