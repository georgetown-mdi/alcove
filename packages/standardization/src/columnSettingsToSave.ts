// What a configuration that lacks a `metadata` or `standardization` block gains
// from a completed run: the columns and cleaning the run used, so that a later
// run does not choose them again from another file.

import type { CSVRows } from "@alcove/csv/packedRows";
import { inferMetadataForEveryColumn } from "@alcove/linkage-terms/metadata";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import { columnSettingsForInput } from "./columnSettings.ts";
import type { ColumnSettings, StatedColumnSettings } from "./columnSettings.ts";
import {
  columnValues,
  datesShowLayout,
  statedDateInputFormat,
} from "./date.ts";
import { lastNameColumn, personColumns } from "./personColumns.ts";
import {
  matchedFieldColumns,
  withCommonIdAsRowLabel,
} from "./standardization.ts";

/** The columns and cleaning a run read its input by. */
export interface ColumnSettingsUsed {
  /** The blocks the configuration states. */
  stated: StatedColumnSettings;
  /** The input's header. */
  columnNames: ReadonlyArray<string>;
  /** The columns, as stated or inferred: a common ID column that labels this
   * run's rows (`withCommonIdAsRowLabel`) keeps the role it had before. */
  metadata: Metadata;
  /** The cleaning of every field, as stated or by default. */
  standardization: Standardization;
  /** The entries found by name ({@link ColumnSettings.found}). */
  found: ColumnSettings["found"];
}

/** What {@link columnSettingsToSave} gives. */
export interface ColumnSettingsToSave {
  /** The blocks to add to the configuration. */
  add: StatedColumnSettings;
  /** The column each field a linkage key reads takes under the configuration
   * with `add` in it, by field name. A field found by name is absent. */
  columnByField: Map<string, string>;
  /** The date columns whose values do not settle their layout, which keep the
   * cleaning out of `add`; empty where the configuration states a cleaning. */
  unsettledDates: UnsettledDates[];
  /** The columns listed to match on that the run's cleaning does not clean,
   * which keep the cleaning out of `add`; empty where the configuration states
   * a cleaning. */
  uncleanedColumns: UncleanedColumn[];
}

/** A date column whose values do not show that the layout the run read them
 * under is theirs. */
export interface UnsettledDates {
  column: string;
  readAs: string;
}

/** A column listed to match on that no field of its type is cleaned from. */
export interface UncleanedColumn {
  column: string;
  /** Whether a field of another type is read from it: an `ssn4` field takes
   * the last four digits of an `ssn` column. */
  readForAnotherType: boolean;
}

/**
 * The block or blocks to add to a configuration that states `used.stated`, so
 * that its next run reads an input holding the same columns as the run that
 * read `rawRows` by `used` did, whatever columns that input has beside them.
 *
 * - A column or cleaning entry found by name is in neither block: the next run
 *   finds it again. Where that would not give the same columns and cleaning,
 *   the columns are left out of `add`.
 * - A column to match on that no field of its type is cleaned from is not
 *   listed, or, under `listEveryColumn`, is listed as not matched on, unless
 *   the next run would then read otherwise: beside a stated cleaning, a field
 *   agreed on it later would be matched on uncleaned
 *   (docs/spec/DEFAULT_STANDARDIZATION.md, A field no stated column serves).
 * - The cleaning is left out where the columns that will be beside it, stated
 *   or saved, list such a column, and where a date column's values do not show
 *   the layout the run took to be theirs ({@link datesShowLayout}).
 * - A block that would list nothing is left out.
 * - `listEveryColumn` lists each input column inference leaves out, not sent,
 *   for a result that holds every column (`include_own_columns: all`), which
 *   takes them from the block once there is one.
 */
export function columnSettingsToSave(
  terms: LinkageTerms,
  used: ColumnSettingsUsed,
  rawRows: CSVRows,
  listEveryColumn: boolean,
): ColumnSettingsToSave {
  const { stated, found } = used;
  const foundFields = new Set(
    found.standardization.map(({ output }) => output),
  );
  const cleaning = used.standardization.filter(
    ({ output }) => !foundFields.has(output),
  );
  const unsettled = new Map<string, UnsettledDates>();
  if (stated.standardization === undefined)
    for (const { input: column, steps = [] } of cleaning) {
      const readAs = statedDateInputFormat(steps);
      if (readAs === undefined) continue;
      if (!datesShowLayout(readAs, steps, columnValues(rawRows, column)))
        unsettled.set(column, { column, readAs });
    }
  const isUncleaned = uncleanedIn(cleaning, terms);
  const metadata =
    stated.metadata === undefined
      ? columnsToSave(terms, used, cleaning, rawRows, listEveryColumn)
      : undefined;
  const uncleaned =
    stated.standardization === undefined && cleaning.length > 0
      ? ((metadata ?? stated.metadata)?.filter(isUncleaned) ?? [])
      : [];
  const add: StatedColumnSettings = {
    ...(metadata !== undefined && metadata.length > 0 && { metadata }),
    ...(stated.standardization === undefined &&
      unsettled.size === 0 &&
      cleaning.length > 0 &&
      uncleaned.length === 0 && { standardization: cleaning }),
  };
  const next = { ...stated, ...add };
  return {
    add,
    columnByField: new Map(
      [
        ...matchedFieldColumns(
          next.metadata ?? used.metadata,
          terms,
          next.standardization,
        ),
      ].filter(([field]) => !foundFields.has(field)),
    ),
    unsettledDates: [...unsettled.values()],
    uncleanedColumns: uncleaned.map(({ name: column }) => ({
      column,
      readForAnotherType: cleaning.some(({ input }) => input === column),
    })),
  };
}

/** Whether a column is one to match on that `cleaning` cleans for no field of
 * the column's type. */
function uncleanedIn(
  cleaning: Standardization,
  terms: LinkageTerms,
): (column: Metadata[number]) => boolean {
  const typeOf = new Map(
    terms.linkageFields.map(({ name, type }) => [name, type]),
  );
  return ({ name, type, role }) =>
    role === "linkage" &&
    !cleaning.some(
      ({ input, output }) => input === name && typeOf.get(output) === type,
    );
}

function columnsToSave(
  terms: LinkageTerms,
  used: ColumnSettingsUsed,
  cleaning: Standardization,
  rawRows: CSVRows,
  listEveryColumn: boolean,
): Metadata | undefined {
  const { columnNames, found } = used;
  const foundColumns = new Set(found.standardization.map(({ input }) => input));
  const foundTypes = new Set(
    used.metadata
      .filter(({ name }) => foundColumns.has(name))
      .map(({ type }) => type),
  );
  // A listed column of a found field's type would serve the field uncleaned.
  const recognized = used.metadata.filter(
    ({ type, role }) => role !== "linkage" || !foundTypes.has(type),
  );
  const listed = (columns: Metadata) =>
    listEveryColumn ? withEveryColumn(columns, used, foundColumns) : columns;

  const readsBy = (columns: ReadingColumns) =>
    whatARunReads(terms, columns, columnNames, rawRows);
  const readsNow = readsBy({
    metadata: used.metadata,
    everyColumn: used.metadata,
    standardization: used.standardization,
  });
  const readsTheSame = (metadata: Metadata) =>
    readsBy({
      metadata,
      ...columnSettingsForInput(
        terms,
        { metadata, standardization: cleaning },
        columnNames,
        rawRows,
      ),
    }) === readsNow;

  const isUncleaned = uncleanedIn(cleaning, terms);
  const cleaned = recognized.filter((column) => !isUncleaned(column));
  if (cleaned.length < recognized.length) {
    const metadata = listed(cleaned);
    if (!metadata.some(isUncleaned) && readsTheSame(metadata)) return metadata;
  }
  const metadata = listed(recognized);
  return foundColumns.size === 0 || readsTheSame(metadata)
    ? metadata
    : undefined;
}

type ReadingColumns = Pick<
  ColumnSettings,
  "standardization" | "everyColumn"
> & { metadata: Metadata };

/**
 * What decides how a run by these columns reads its input, for comparison: the
 * column of each field and its type, the cleaning, the columns people are
 * counted and last names compared by, for the fields the configuration serves
 * and for the found ones, and the column that labels the rows. People's columns
 * count even where no field is screened by them: a date of birth not listed to
 * match on would hide its dates from a key's condition agreed later.
 */
function whatARunReads(
  terms: LinkageTerms,
  { metadata, standardization, everyColumn }: ReadingColumns,
  columnNames: ReadonlyArray<string>,
  rawRows: CSVRows,
): string {
  const typeOf = new Map(metadata.map(({ name, type }) => [name, type]));
  return JSON.stringify([
    [...matchedFieldColumns(metadata, terms, standardization)].map(
      ([field, column]) => [field, column, typeOf.get(column)],
    ),
    standardization,
    [metadata, everyColumn].map((columns) => [
      personColumns(standardization, columns, terms, rawRows),
      lastNameColumn(standardization, columns, terms, rawRows),
    ]),
    withCommonIdAsRowLabel(metadata, columnNames, terms, standardization).find(
      ({ role }) => role === "identifier",
    )?.name,
  ]);
}

/** `recognized` with an entry for every other column of the input but the
 * `found` ones. */
function withEveryColumn(
  recognized: Metadata,
  used: ColumnSettingsUsed,
  found: ReadonlySet<string>,
): Metadata {
  const listed = new Map(recognized.map((column) => [column.name, column]));
  const matchedOn = new Set(used.standardization.map(({ input }) => input));
  return inferMetadataForEveryColumn([...used.columnNames], [])
    .filter(({ name }) => !found.has(name))
    .map(
      (column) =>
        listed.get(column.name) ?? {
          ...column,
          role: matchedOn.has(column.name) ? "linkage" : "payload",
          isPayload: false,
        },
    );
}
