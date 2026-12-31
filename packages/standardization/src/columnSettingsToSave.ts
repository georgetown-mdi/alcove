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
  dateLayoutEvidence,
  statedDateInputFormat,
} from "./date.ts";
import type { DateLayoutEvidence } from "./date.ts";
import { matchedFieldColumns } from "./standardization.ts";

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
}

/** A date column whose values do not show that the layout the run read them
 * under is theirs. */
export interface UnsettledDates {
  column: string;
  readAs: string;
  evidence: Exclude<DateLayoutEvidence, { shows: "layout" }>;
}

/**
 * The block or blocks to add to a configuration that states `used.stated`, so
 * that its next run reads an input holding the same columns as the run that
 * read `rawRows` by `used` did, whatever columns that input has beside them.
 *
 * - A column or cleaning entry found by name is in neither block: the next run
 *   finds it again. Where that would not give the same columns and cleaning,
 *   the columns are left out of `add`.
 * - The cleaning is left out where a date column's values do not show the
 *   layout the run took to be theirs ({@link dateLayoutEvidence}).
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
      const evidence = dateLayoutEvidence(
        readAs,
        steps,
        columnValues(rawRows, column),
      );
      if (evidence.shows !== "layout")
        unsettled.set(column, { column, readAs, evidence });
    }
  const metadata =
    stated.metadata === undefined
      ? columnsToSave(terms, used, rawRows, listEveryColumn)
      : undefined;
  const add: StatedColumnSettings = {
    ...(metadata !== undefined && metadata.length > 0 && { metadata }),
    ...(stated.standardization === undefined &&
      unsettled.size === 0 &&
      cleaning.length > 0 && { standardization: cleaning }),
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
  };
}

function columnsToSave(
  terms: LinkageTerms,
  used: ColumnSettingsUsed,
  rawRows: CSVRows,
  listEveryColumn: boolean,
): Metadata | undefined {
  const { stated, columnNames, found } = used;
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
  const metadata = listEveryColumn
    ? withEveryColumn(recognized, used, foundColumns)
    : recognized;
  if (foundColumns.size === 0) return metadata;

  const next = columnSettingsForInput(
    terms,
    { ...stated, metadata },
    columnNames,
    rawRows,
  );
  const readBy = (columns: Metadata, cleaning: Standardization | undefined) =>
    JSON.stringify([
      [...matchedFieldColumns(columns, terms, cleaning)],
      cleaning,
    ]);
  return next.metadata !== undefined &&
    readBy(next.metadata, next.standardization) ===
      readBy(used.metadata, used.standardization)
    ? metadata
    : undefined;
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
