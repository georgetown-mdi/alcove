// Which entries of a party's own cleaning stay once its linkage terms change,
// and an entry that is the built-in cleaning of another type than its field's.
// The rule: docs/spec/EXCHANGE_FILE.md, What applying writes.

import { canonicalString } from "@alcove/document-schema/canonical";
import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  Standardization,
  StandardizationStep,
  StandardizationTransformation,
} from "@alcove/linkage-terms/standardizationSchema";

import {
  BUILT_IN_CLEANING_TYPES,
  dateOfBirthSteps,
  defaultStepsForType,
  getDefaultStandardization,
} from "./builtInStandardization.ts";
import type { StatedColumnSettings } from "./columnSettings.ts";
import { statedDateInputFormat, withDateInputFormat } from "./date.ts";
import {
  derivedFieldSteps,
  fieldSourceColumnTypes,
} from "./standardization.ts";

type FieldType = LinkageField["type"];

const typesByField = ({
  linkageFields,
}: LinkageTerms): Map<string, FieldType> =>
  new Map(linkageFields.map(({ name, type }) => [name, type]));

/** The names of the linkage fields that `before` and `after` both have, each
 * under one type. */
export function fieldsUnchanged(
  before: LinkageTerms,
  after: LinkageTerms,
): Set<string> {
  const typeNow = typesByField(after);
  return new Set(
    before.linkageFields
      .filter(({ name, type }) => typeNow.get(name) === type)
      .map(({ name }) => name),
  );
}

/** The entries of `cleaning`, which was written for `before`, that stay as they
 * are under `after`: each whose field keeps its name and type. */
export function cleaningKeptUnder(
  cleaning: Standardization,
  before: LinkageTerms,
  after: LinkageTerms,
): Standardization {
  const unchanged = fieldsUnchanged(before, after);
  return cleaning.filter(({ output }) => unchanged.has(output));
}

/** An entry of a configuration's cleaning that does not stay under changed
 * terms. */
export interface CleaningEntryChange {
  /** The field the entry names. */
  field: string;
  /** Its type under the changed terms, absent where they do not have it. */
  type: FieldType | undefined;
  /** Whether the terms before had the field, under another type or not. */
  hadField: boolean;
  /** The entry written in its place, absent where it is only removed. */
  replacement: StandardizationTransformation | undefined;
}

/** What changed terms do to a configuration's cleaning. */
export interface CleaningChange {
  /** At least one, in the order of the cleaning. */
  entries: CleaningEntryChange[];
  /** The cleaning once they are written, absent where no entry is left: a run
   * then cleans every field by the defaults, and an empty block would have it
   * read every field as typed. */
  standardization: Standardization | undefined;
}

/**
 * What writing `after` over `before` does to the cleaning a configuration
 * states, or `undefined` where every entry stays ({@link cleaningKeptUnder}).
 * An entry that does not stay is replaced by the built-in cleaning of its
 * field's type, from the column `metadata` gives the field. Where the terms do
 * not have the field, or `metadata` gives it no column, the entry is removed.
 */
export function cleaningChangeUnder(
  { metadata, standardization }: StatedColumnSettings,
  before: LinkageTerms,
  after: LinkageTerms,
): CleaningChange | undefined {
  if (standardization === undefined) return undefined;
  const kept = new Set(cleaningKeptUnder(standardization, before, after));
  if (kept.size === standardization.length) return undefined;

  const typeBefore = typesByField(before);
  const typeNow = typesByField(after);
  const builtIn = new Map(
    getDefaultStandardization(metadata ?? [], after).map((entry) => [
      entry.output,
      withStatedLayout(entry, standardization),
    ]),
  );
  const next: Standardization = [];
  const entries: CleaningEntryChange[] = [];
  for (const entry of standardization) {
    const field = entry.output;
    const written = kept.has(entry) ? entry : builtIn.get(field);
    if (written !== undefined) next.push(written);
    if (written !== entry)
      entries.push({
        field,
        type: typeNow.get(field),
        hadField: typeBefore.has(field),
        replacement: written,
      });
  }
  return { entries, standardization: next.length > 0 ? next : undefined };
}

/** `entry` reading its dates in the layout `stated` first gives its column,
 * where it reads dates and there is one. */
function withStatedLayout(
  entry: StandardizationTransformation,
  stated: Standardization,
): StandardizationTransformation {
  const layout = statedDateInputFormat(
    stated
      .filter(({ input }) => input === entry.input)
      .flatMap(({ steps }) => steps ?? []),
  );
  return layout === undefined
    ? entry
    : { ...entry, steps: withDateInputFormat(entry.steps ?? [], layout) };
}

/** A field cleaned as one of another type. */
export interface FieldCleanedAsAnotherType {
  name: string;
  type: FieldType;
  /** The type whose built-in cleaning its entry states. */
  cleanedAs: FieldType;
}

/** The fields of `terms` whose entry in `cleaning` has the built-in steps of
 * another type, and not those of the field's own. */
export function fieldsCleanedAsAnotherType(
  cleaning: Standardization,
  terms: LinkageTerms,
): FieldCleanedAsAnotherType[] {
  const typeOf = typesByField(terms);
  return cleaning.flatMap(({ output: name, steps = [] }) => {
    const type = typeOf.get(name);
    if (type === undefined) return [];
    const stated = canonicalString(steps);
    const isBuiltInFor = (one: FieldType) =>
      builtInStepsFor(one, steps).some(
        (builtIn) => canonicalString(builtIn) === stated,
      );
    if (isBuiltInFor(type)) return [];
    const cleanedAs = BUILT_IN_CLEANING_TYPES.find(isBuiltInFor);
    return cleanedAs === undefined ? [] : [{ name, type, cleanedAs }];
  });
}

/** The built-in steps of a field of `type`, from a column of its type and from
 * any it is derived from, a date read in the layout `steps` states. */
function builtInStepsFor(
  type: FieldType,
  steps: ReadonlyArray<StandardizationStep>,
): StandardizationStep[][] {
  if (type === "date_of_birth") {
    const layout = statedDateInputFormat(steps);
    return layout === undefined ? [] : [dateOfBirthSteps(layout)];
  }
  return fieldSourceColumnTypes(type)
    .map((column) =>
      column === type
        ? defaultStepsForType(type)
        : derivedFieldSteps(type, column),
    )
    .filter((builtIn) => builtIn !== undefined);
}
