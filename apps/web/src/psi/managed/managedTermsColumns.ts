/**
 * This party's own columns and cleaning under a partner's changed terms: what
 * a saved exchange's `metadata` and `standardization` become beside the new
 * `linkageTerms` (docs/spec/MANAGED_EXCHANGE_RUNS.md, "The columns a terms
 * change matches on"). Pure: the input file is read by
 * {@link ./managedInputHandle.ts}, and the decision over the result is
 * {@link ./managedTermsDecision.ts}.
 */

import {
  inferMetadata,
  inferMetadataForEveryColumn,
  isDisclosedToPartner,
} from "@alcove/linkage-terms/metadata";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { inferDateFormat } from "@alcove/standardization/date";
import { linkageKeyFieldNames } from "@alcove/linkage-terms/linkageTermsSchema";
import { matchedFieldColumns } from "@alcove/standardization/standardization";
import { unsatisfiedFieldColumns } from "@alcove/standardization/linkageSatisfiability";

import { applyDisclosure } from "../metadataEditing";

import type { ColumnMetadata, Metadata } from "@alcove/linkage-terms/metadata";
import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  Standardization,
  StandardizationTransformation,
} from "@alcove/linkage-terms/standardizationSchema";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

/** What a terms change reads of the input file: no value of it. */
export interface ManagedInputHeader {
  /** The header's column names, in file order. */
  columns: ReadonlyArray<string>;
  /** The `parse_date` layout the first rows of each column that holds dates
   * were read under, by column name. */
  dateInputFormats: ReadonlyMap<string, string>;
}

/** A column this party chose for a field its file otherwise cannot supply. */
export interface ManagedTermsColumnPick {
  /** The field's name; for a type other than a common ID, any missing field of
   * the type, since one column supplies them all. */
  field: string;
  column: string;
}

/** The input file and this party's choices a terms change is applied over. */
export interface ManagedTermsColumns {
  header: ManagedInputHeader;
  picks: ReadonlyArray<ManagedTermsColumnPick>;
}

/** This party's own blocks of the exchange document. */
export type ManagedOwnColumns = Pick<
  ExchangeSpec,
  "metadata" | "standardization"
>;

/** The {@link ManagedInputHeader} of a file with `columns`, each column's date
 * layout inferred from the values `valuesOf` gives, of which it keeps none. */
export function managedInputHeaderOf(
  columns: ReadonlyArray<string>,
  valuesOf: (column: string, index: number) => Iterable<string>,
): ManagedInputHeader {
  return {
    columns,
    dateInputFormats: new Map(
      columns.flatMap((column, index): Array<[string, string]> => {
        const format = inferDateFormat(valuesOf(column, index));
        return format === undefined ? [] : [[column, format]];
      }),
    ),
  };
}

/** Whether two reads of the input file found the same columns, read under the
 * same date layouts. */
export function sameManagedInputHeader(
  a: ManagedInputHeader,
  b: ManagedInputHeader,
): boolean {
  const comparable = ({ columns, dateInputFormats }: ManagedInputHeader) =>
    JSON.stringify([columns, [...dateInputFormats]]);
  return comparable(a) === comparable(b);
}

/**
 * The metadata a run over `header` resolves its columns by: the document's
 * own, or, where it declares none, the one inferred from the header.
 */
export function managedMetadataOver(
  metadata: Metadata | undefined,
  header: ManagedInputHeader,
): Metadata {
  return metadata ?? inferMetadata([...header.columns], []);
}

/**
 * The fields a key of `terms` reads that the file cannot supply under `own`,
 * in the order the terms declare them.
 */
export function managedMissingFields(
  terms: LinkageTerms,
  own: ManagedOwnColumns,
  header: ManagedInputHeader,
): Array<LinkageField> {
  const read = new Set(terms.linkageKeys.flatMap(linkageKeyFieldNames));
  return unsatisfiedFieldColumns(
    [...header.columns],
    terms,
    own.standardization,
    own.metadata,
  )
    .map(({ field }) => field)
    .filter(({ name }) => read.has(name));
}

/**
 * This party's own blocks once `terms` replace the ones `before` holds.
 *
 * A cleaning entry is dropped with its field, and where the field kept its
 * name and changed its type. With `columns`, a field new in `terms` gets the
 * built-in cleaning of the column it reads where the document states its
 * cleaning, since a field it does not state would be matched on uncleaned, and
 * each pick that names a missing field and a column of the file binds that
 * column. A pick marks the column as matched on and never changes whether it
 * is sent. A document that states no cleaning still states none, except where
 * the column's type alone does not bind a picked column.
 */
export function managedOwnColumnsUnder(
  before: ExchangeSpec,
  terms: LinkageTerms,
  columns: ManagedTermsColumns | undefined,
): ManagedOwnColumns {
  if (columns === undefined)
    return {
      metadata: before.metadata,
      standardization: keptCleaning(before, terms),
    };
  const { header, picks } = columns;
  const unpicked = ownColumnsWith(before, terms, header, new Map());
  const picked = pickedColumns(
    managedMissingFields(terms, unpicked, header),
    header,
    picks,
  );
  return picked.size === 0
    ? unpicked
    : ownColumnsWith(before, terms, header, picked);
}

/** The column picked for each missing field, by field name. */
function pickedColumns(
  missing: ReadonlyArray<LinkageField>,
  header: ManagedInputHeader,
  picks: ReadonlyArray<ManagedTermsColumnPick>,
): Map<string, string> {
  const inFile = new Set(header.columns);
  const picked = new Map<string, string>();
  for (const { field: name, column } of picks) {
    const field = missing.find((candidate) => candidate.name === name);
    if (field === undefined || !inFile.has(column)) continue;
    for (const { name: supplied, type } of missing)
      if (
        supplied === name ||
        (type === field.type && field.type !== "common_id")
      )
        picked.set(supplied, column);
  }
  return picked;
}

function ownColumnsWith(
  before: ExchangeSpec,
  terms: LinkageTerms,
  header: ManagedInputHeader,
  picked: ReadonlyMap<string, string>,
): ManagedOwnColumns {
  const metadata =
    picked.size === 0
      ? before.metadata
      : metadataBinding(
          managedMetadataOver(before.metadata, header),
          terms,
          header,
          picked,
        );
  const resolved = managedMetadataOver(metadata, header);
  const kept = keptCleaning(before, terms);
  if (kept === undefined) {
    const byType = matchedFieldColumns(resolved, terms, undefined);
    if ([...picked].every(([field, column]) => byType.get(field) === column))
      return { metadata, standardization: undefined };
  }
  const stated = (kept ?? []).filter(({ output }) => !picked.has(output));
  const cleaned = new Set(stated.map(({ output }) => output));
  const typeBefore = new Map(
    before.linkageTerms.linkageFields.map(({ name, type }) => [name, type]),
  );
  const byDefault = new Map(
    getDefaultStandardization(resolved, terms).map(({ output, input }) => [
      output,
      input,
    ]),
  );
  const added = terms.linkageFields.flatMap((field) => {
    const isNew =
      kept === undefined || typeBefore.get(field.name) !== field.type;
    const input =
      picked.get(field.name) ??
      (isNew && !cleaned.has(field.name)
        ? byDefault.get(field.name)
        : undefined);
    const column = resolved.find(({ name }) => name === input);
    return column === undefined
      ? []
      : [builtInCleaningOf(terms, field, column, header)];
  });
  return { metadata, standardization: [...stated, ...added] };
}

/** The cleaning entries of the fields `terms` still declare under the type
 * they had, or `undefined` where the document states none. */
function keptCleaning(
  before: ExchangeSpec,
  terms: LinkageTerms,
): Standardization | undefined {
  const typeBefore = new Map(
    before.linkageTerms.linkageFields.map(({ name, type }) => [name, type]),
  );
  const typeNow = new Map(
    terms.linkageFields.map(({ name, type }) => [name, type]),
  );
  return before.standardization?.filter(
    ({ output }) =>
      typeNow.has(output) && typeNow.get(output) === typeBefore.get(output),
  );
}

/** The built-in cleaning of `field` read from `column`, or an entry that only
 * binds the two where the field's type has none. */
function builtInCleaningOf(
  terms: LinkageTerms,
  field: LinkageField,
  column: ColumnMetadata,
  header: ManagedInputHeader,
): StandardizationTransformation {
  const dateInputFormat = header.dateInputFormats.get(column.name);
  // Over the one field and the one column, so neither a second common ID nor
  // an earlier column of the type decides what the entry reads.
  const cleaning = getDefaultStandardization(
    [applyDisclosure(column, "match")],
    { ...terms, linkageFields: [field] },
    dateInputFormat === undefined ? {} : { dateInputFormat },
  ).at(0);
  return cleaning ?? { output: field.name, input: column.name };
}

/**
 * `metadata` with each picked column marked as matched on under its field's
 * type, declared first where it was not. A column already sent stays sent and
 * any other stays unsent. A column of a picked type that the file lacks stops
 * being matched on, since the first such column is the one a field binds.
 */
function metadataBinding(
  metadata: Metadata,
  terms: LinkageTerms,
  header: ManagedInputHeader,
  picked: ReadonlyMap<string, string>,
): Metadata {
  const inFile = new Set(header.columns);
  const typeOfColumn = new Map<string, LinkageField["type"]>();
  for (const { name, type } of terms.linkageFields) {
    const column = picked.get(name);
    if (column !== undefined) typeOfColumn.set(column, type);
  }
  const pickedTypes = new Set<string>(typeOfColumn.values());
  const declared = new Set(metadata.map(({ name }) => name));
  const undeclared = [...typeOfColumn.keys()].filter(
    (name) => !declared.has(name),
  );
  return [
    ...metadata,
    ...inferMetadataForEveryColumn(undeclared, []).map((column) =>
      applyDisclosure(column, "ignored"),
    ),
  ].map((column) => {
    const sent = isDisclosedToPartner(column);
    const type = typeOfColumn.get(column.name);
    if (type !== undefined)
      return applyDisclosure(
        { ...column, type },
        sent ? "match-sent" : "match",
      );
    return column.role === "linkage" &&
      pickedTypes.has(column.type) &&
      !inFile.has(column.name)
      ? applyDisclosure(column, sent ? "payload" : "ignored")
      : column;
  });
}
