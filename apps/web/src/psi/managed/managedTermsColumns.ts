/**
 * This party's own columns and cleaning under a partner's changed terms: what
 * a saved exchange's `metadata` and `standardization` become beside the new
 * `linkageTerms` (docs/spec/MANAGED_EXCHANGE_RUNS.md, "The columns a terms
 * change matches on"). Pure: the input file is read by
 * {@link ./managedInputHandle.ts}, and the decision over the result is
 * {@link ./managedTermsDecision.ts}.
 */

import {
  MAX_NAME_LENGTH,
  linkageKeyFieldNames,
} from "@alcove/linkage-terms/linkageTermsSchema";
import {
  bestDateInputFormats,
  inferDateFormat,
  statedDateInputFormat,
  withDateInputFormat,
} from "@alcove/standardization/date";
import {
  inferMetadata,
  inferMetadataForEveryColumn,
  isDisclosedToPartner,
  ownResultColumnNames,
  undeclaredColumnNames,
} from "@alcove/linkage-terms/metadata";
import {
  matchedFieldColumns,
  withCommonIdAsRowLabel,
} from "@alcove/standardization/standardization";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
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
  /** For each cleaning entry the exchange states that parses a date, the
   * layouts its own steps read each column under best. A column none fits is
   * left out. */
  statedDateFormats: ReadonlyArray<ManagedStatedDateFormat>;
}

/** The layouts the date steps stated for `field` read `column` under best, the
 * stated one first. */
export interface ManagedStatedDateFormat {
  field: string;
  column: string;
  formats: ReadonlyArray<string>;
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
 * layout inferred from the values `valuesOf` gives, of which it keeps none.
 * `cleaning` is what the exchange states, which a column may be chosen for. */
export function managedInputHeaderOf(
  columns: ReadonlyArray<string>,
  valuesOf: (column: string, index: number) => Iterable<string>,
  cleaning?: Standardization,
): ManagedInputHeader {
  const stated = (cleaning ?? []).flatMap(
    ({ steps }) => statedDateInputFormat(steps ?? []) ?? [],
  );
  return {
    statedDateFormats: (cleaning ?? []).flatMap(({ output, steps }) =>
      columns.flatMap((column, index): Array<ManagedStatedDateFormat> => {
        const formats = bestDateInputFormats(
          steps ?? [],
          valuesOf(column, index),
          stated,
        );
        return formats.length === 0 ? [] : [{ field: output, column, formats }];
      }),
    ),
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
  const comparable = (header: ManagedInputHeader) =>
    JSON.stringify([
      header.columns,
      [...header.dateInputFormats],
      header.statedDateFormats,
    ]);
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

/** A field a key reads that the file has no column for. */
export interface ManagedMissingField {
  field: LinkageField;
  /** Set where only a key's missing-field condition reads the field: a run
   * needs no column for it, and counts every record as lacking it. */
  optional?: true;
}

/**
 * The fields a key of `terms` reads that the file cannot supply under `own`:
 * those a run needs a column for, then the optional ones, each in the order
 * the terms declare them.
 */
export function managedMissingFields(
  terms: LinkageTerms,
  own: ManagedOwnColumns,
  header: ManagedInputHeader,
): Array<ManagedMissingField> {
  const read = new Set(terms.linkageKeys.flatMap(linkageKeyFieldNames));
  const needed = unsatisfiedFieldColumns(
    [...header.columns],
    terms,
    own.standardization,
    own.metadata,
  )
    .map(({ field }) => field)
    .filter(({ name }) => read.has(name));
  const bound = matchedFieldColumns(
    managedMetadataOver(own.metadata, header),
    terms,
    own.standardization,
  );
  return [
    ...needed.map((field) => ({ field })),
    ...terms.linkageFields
      .filter(
        (field) =>
          read.has(field.name) &&
          !bound.has(field.name) &&
          !needed.includes(field),
      )
      .map((field) => ({ field, optional: true as const })),
  ];
}

/**
 * This party's own blocks once `terms` replace the ones `before` holds.
 *
 * A cleaning entry is dropped with its field, and where the field kept its
 * name and changed its type. With `columns`, a field new in `terms` gets the
 * built-in cleaning of the column it reads where the document states its
 * cleaning, since a field it does not state would be matched on uncleaned, and
 * each pick that names a missing field and a column of the file binds that
 * column, under the field's own cleaning entry where one was kept, whose date
 * layout follows the column ({@link cleaningMovedTo}). A pick never changes
 * whether the column is sent. A document that states no cleaning still states
 * none, unless a picked column's type alone does not bind it: it then states
 * the built-in cleaning of every field that has one, and an entry for every
 * picked column.
 *
 * A document that declares no `metadata` still declares none where a cleaning
 * entry alone binds each picked column, so its runs keep inferring the file's
 * columns. The record identifier binds only once it is declared as matched on,
 * so a pick of it declares every column of the file, one a kept cleaning entry
 * reads as matched on.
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
    managedMissingFields(terms, unpicked, header).map(({ field }) => field),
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
  const own = managedMetadataOver(before.metadata, header);
  const kept = keptCleaning(before, terms);
  const metadata =
    before.metadata === undefined && bindsUndeclared(own, picked)
      ? undefined
      : metadataBinding(
          before.metadata ??
            everyColumnDeclared(own, terms, header, kept ?? []),
          terms,
          header,
          picked,
        );
  if (kept === undefined) {
    const byType = matchedFieldColumns(metadata ?? own, terms, undefined);
    if ([...picked].every(([field, column]) => byType.get(field) === column))
      return { metadata, standardization: undefined };
  }
  const resolved = metadata ?? metadataBinding(own, terms, header, picked);
  // The entries whose column is settled, which give its date layout to others.
  const settled = (kept ?? []).filter(({ output }) => !picked.has(output));
  const stated = (kept ?? []).map((entry) => {
    const column = picked.get(entry.output);
    if (column === undefined) return entry;
    const moved = cleaningMovedTo(
      entry,
      column,
      header,
      dateFormatOn(settled, column),
    );
    settled.push(moved);
    return moved;
  });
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
    const input = cleaned.has(field.name)
      ? undefined
      : (picked.get(field.name) ??
        (isNew ? byDefault.get(field.name) : undefined));
    const column = resolved.find(({ name }) => name === input);
    return column === undefined
      ? []
      : [
          builtInCleaningOf(
            terms,
            field,
            column,
            dateFormatOn(settled, column.name) ??
              header.dateInputFormats.get(column.name),
          ),
        ];
  });
  return { metadata, standardization: [...stated, ...added] };
}

/** The layout the first date entry of `cleaning` on `column` states. */
function dateFormatOn(
  cleaning: Standardization,
  column: string,
): string | undefined {
  return cleaning
    .filter(({ input }) => input === column)
    .flatMap(({ steps }) => statedDateInputFormat(steps ?? []) ?? [])
    .at(0);
}

/** `entry` reading `column` instead of its own. Its date layout describes a
 * column and not the field, so it becomes the one that reads `column` best:
 * `inUse`, which another entry reads it under, where none reads it better. */
function cleaningMovedTo(
  entry: StandardizationTransformation,
  column: string,
  header: ManagedInputHeader,
  inUse: string | undefined,
): StandardizationTransformation {
  const steps = entry.steps ?? [];
  const best = header.statedDateFormats.find(
    (read) => read.field === entry.output && read.column === column,
  )?.formats;
  const format =
    inUse !== undefined && (best?.includes(inUse) ?? true) ? inUse : best?.[0];
  return {
    ...entry,
    input: column,
    ...(format !== undefined &&
      format !== statedDateInputFormat(steps) && {
        steps: withDateInputFormat(steps, format),
      }),
  };
}

/** Whether a cleaning entry alone binds each picked column beside `inferred`:
 * one it leaves out, or already matches on. */
function bindsUndeclared(
  inferred: Metadata,
  picked: ReadonlyMap<string, string>,
): boolean {
  const columns = new Set(picked.values());
  return inferred.every(
    ({ name, role }) => role === "linkage" || !columns.has(name),
  );
}

/** `inferred` with every other column of the file declared, in the order a
 * result file holds them: one that `cleaning` reads as matched on under its
 * field's type, since a role of unused would unbind it, and any other unused.
 * None is sent. A name the schema refuses is left out. */
function everyColumnDeclared(
  inferred: Metadata,
  terms: LinkageTerms,
  header: ManagedInputHeader,
  cleaning: Standardization,
): Metadata {
  const typeOfField = new Map(
    terms.linkageFields.map(({ name, type }) => [name, type]),
  );
  const typeOfColumn = new Map(
    cleaning.map(({ output, input }) => [input, typeOfField.get(output)]),
  );
  const undeclared = undeclaredColumnNames(header.columns, inferred).filter(
    (name) => name.length <= MAX_NAME_LENGTH,
  );
  return [
    ...inferred,
    ...inferMetadataForEveryColumn(undeclared, []).map((column) => {
      const type = typeOfColumn.get(column.name);
      return type === undefined
        ? applyDisclosure(column, "ignored")
        : applyDisclosure({ ...column, type }, "match");
    }),
  ];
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

/** The built-in cleaning of `field` read from `column`, its dates under
 * `dateInputFormat`, or an entry that only binds the two where the field's type
 * has none. */
function builtInCleaningOf(
  terms: LinkageTerms,
  field: LinkageField,
  column: ColumnMetadata,
  dateInputFormat: string | undefined,
): StandardizationTransformation {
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

/** What a terms change does to this party's own side beyond the terms, the
 * columns matched on, and the cleaning. */
export interface ManagedOwnSideEffects {
  /** The document states its cleaning, which each run filled in before. */
  cleaningStored: boolean;
  /** The document declares its columns, which each run inferred before. */
  columnsStored: boolean;
  /** The layout each date column is read under by a cleaning entry the change
   * adds or moves. */
  dateFormats: ReadonlyArray<ManagedChosenDateFormat>;
  /** The columns newly matched on as a name or a date of birth that the
   * shared-value and last-name rules of the cleaning do not read, since each
   * reads only the first column of its type that is matched on. */
  columnsNotScreenedBy: ReadonlyArray<string>;
  /** The record identifier in the result file's first column, `undefined` for
   * the row index; absent where it does not change. */
  rowLabel?: { before: string | undefined; after: string | undefined };
  /** This party's columns the result file no longer holds. */
  resultColumnsLost: ReadonlyArray<string>;
  /** This party's columns the result file did not hold. */
  resultColumnsGained: ReadonlyArray<string>;
}

/** The layout a column's dates are read under. */
export interface ManagedChosenDateFormat {
  column: string;
  format: string;
}

/** The types the shared-value and last-name rules read a column of
 * (`personColumns` and `lastNameColumn`). */
const SCREENING_TYPES: ReadonlySet<LinkageField["type"]> = new Set([
  "first_name",
  "last_name",
  "date_of_birth",
]);

/** What storing `after` in place of `before` does to this party's own side,
 * over the file with `header`. */
export function managedOwnSideEffects(
  before: ExchangeSpec,
  after: ExchangeSpec,
  header: ManagedInputHeader,
): ManagedOwnSideEffects {
  const { algorithm, output, linkageFields } = after.linkageTerms;
  const givesTable = output.expectsOutput && algorithm !== "psi-c";
  const was = ownResultColumns(before, header);
  const is = givesTable ? ownResultColumns(after, header) : was;
  const declared = managedMetadataOver(after.metadata, header);
  const matched = matchedFieldColumns(
    declared,
    after.linkageTerms,
    after.standardization,
  );
  const boundBefore = new Set(
    before.standardization?.map(({ input }) => input),
  );
  return {
    cleaningStored:
      before.standardization === undefined &&
      after.standardization !== undefined,
    columnsStored:
      before.metadata === undefined && after.metadata !== undefined,
    dateFormats: chosenDateFormats(before, after, header),
    columnsNotScreenedBy: linkageFields.flatMap(({ name, type }) => {
      const column = matched.get(name);
      return column !== undefined &&
        SCREENING_TYPES.has(type) &&
        !boundBefore.has(column) &&
        declared.find((own) => own.type === type && own.role === "linkage")
          ?.name !== column
        ? [column]
        : [];
    }),
    ...(was.label !== is.label && {
      rowLabel: { before: was.label, after: is.label },
    }),
    resultColumnsLost: [...was.columns].filter((name) => !is.columns.has(name)),
    resultColumnsGained: [...is.columns].filter(
      (name) => !was.columns.has(name),
    ),
  };
}

/** The {@link ManagedOwnSideEffects.dateFormats}: of each date entry `after`
 * holds that `before` does not, or holds for another column or layout. A column
 * the file lacks is left out. */
function chosenDateFormats(
  before: ExchangeSpec,
  after: ExchangeSpec,
  header: ManagedInputHeader,
): Array<ManagedChosenDateFormat> {
  const kept = keptCleaning(before, after.linkageTerms) ?? [];
  return (after.standardization ?? []).flatMap(
    ({ output, input: column, steps }): Array<ManagedChosenDateFormat> => {
      const format = statedDateInputFormat(steps ?? []);
      const unchanged = kept.some(
        (was) =>
          was.output === output &&
          was.input === column &&
          statedDateInputFormat(was.steps ?? []) === format,
      );
      return format === undefined ||
        unchanged ||
        !header.columns.includes(column)
        ? []
        : [{ column, format }];
    },
  );
}

/** This party's columns of the file that a run under `document` writes into
 * the result file, and the one that labels its rows. */
function ownResultColumns(
  document: ExchangeSpec,
  header: ManagedInputHeader,
): { label: string | undefined; columns: ReadonlySet<string> } {
  const { includeOwnColumns, linkageTerms, standardization } = document;
  const metadata = withCommonIdAsRowLabel(
    managedMetadataOver(document.metadata, header),
    header.columns,
    linkageTerms,
    standardization,
  );
  const label = metadata.find(({ role }) => role === "identifier")?.name;
  const own =
    includeOwnColumns === undefined
      ? []
      : ownResultColumnNames(
          metadata,
          includeOwnColumns,
          document.metadata === undefined
            ? undeclaredColumnNames(header.columns, metadata)
            : [],
        );
  const inFile = new Set(header.columns);
  return {
    label,
    columns: new Set(
      [...(label === undefined ? [] : [label]), ...own].filter((name) =>
        inFile.has(name),
      ),
    ),
  };
}
