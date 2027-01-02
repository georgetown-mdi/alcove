// What a configuration gains from a completed run: the `metadata` and
// `standardization` blocks it lacks, and an entry in the ones it has for each
// column the run found by name, so that a later run does not choose its columns
// and cleaning again from another file.

import type { CSVRows } from "@alcove/csv/packedRows";
import {
  inferMetadata,
  inferMetadataForEveryColumn,
  linkageDateOfBirthColumn,
} from "@alcove/linkage-terms/metadata";
import { linkageKeyFieldNames } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import { getDefaultStandardization } from "./builtInStandardization.ts";
import { columnSettingsForInput } from "./columnSettings.ts";
import type { ColumnSettings, StatedColumnSettings } from "./columnSettings.ts";
import {
  columnValues,
  datesShowLayout,
  inferDateFormat,
  statedDateInputFormat,
} from "./date.ts";
import { lastNameColumn, personColumns } from "./personColumns.ts";
import { runDataset, runReading } from "./runDataset.ts";
import type { FieldsRead, RunReading } from "./runDataset.ts";
import {
  fieldSourceColumnTypes,
  matchedFieldColumns,
  resolveFieldColumns,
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

/** What a configuration gains. */
export interface ColumnSettingsAdded {
  /** The blocks it lacks. */
  add: StatedColumnSettings;
  /** The entries that go at the end of the blocks it has. */
  entries: StatedColumnSettings;
}

/** What {@link columnSettingsToSave} gives. */
export interface ColumnSettingsToSave extends ColumnSettingsAdded {
  /** The column each field a linkage key reads takes under the configuration
   * with `add` and `entries` in it, by field name. A field whose column was
   * found by name and is not added is absent. */
  columnByField: Map<string, string>;
  /** The date columns whose values do not settle their layout, which keep the
   * cleaning out of `add`; empty where the configuration states a cleaning. */
  unsettledDates: UnsettledDates[];
  /** The columns listed to match on that the run's cleaning does not clean,
   * which keep the cleaning out of `add`; empty where the configuration states
   * a cleaning. */
  uncleanedColumns: UncleanedColumn[];
  /** Set where the columns found by name are in neither `add` nor `entries`:
   * why, what adds them once those are written, and the date columns whose
   * layout those lines state though their values do not settle it. */
  foundNotAdded?: ColumnSettingsAdded & {
    why: FoundNotAddedReason;
    unsettledDates: UnsettledDates[];
  };
}

/** Why the columns found by name are not added. */
export type FoundNotAddedReason =
  /** The next run would read a field of the same input otherwise. */
  | { kind: "readsOtherwise" }
  /** The values of a date column do not settle its layout. */
  | { kind: "unsettledDates"; dates: UnsettledDates[] }
  /** A field agreed later on the type of one of the columns would be read from
   * it with no cleaning, where a run finds the column and cleans it. */
  | { kind: "uncleanedLater"; column: string };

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
 * What to add to a configuration that states `used.stated`, so that its next
 * run reads an input holding the same columns as the run that read `rawRows` by
 * `used` did, whatever columns that input has beside them.
 *
 * Each block the configuration lacks is added ({@link missingBlocks}), and each
 * column found by name has an entry, and its field's cleaning one beside a
 * stated `standardization`. The next run is resolved over the same input, and
 * where it would read a field otherwise ({@link readsTheSame}), no found column
 * is added: the next run finds it again. Nor is one added whose dates do not
 * settle the layout its cleaning would state, or that a field agreed later
 * would be read from with no cleaning because of its entry.
 *
 * `listEveryColumn` lists each input column inference leaves out, not sent, for
 * a result that holds every column (`include_own_columns: all`), which takes
 * them from the block once there is one.
 */
export function columnSettingsToSave(
  terms: LinkageTerms,
  used: ColumnSettingsUsed,
  rawRows: CSVRows,
  listEveryColumn: boolean,
): ColumnSettingsToSave {
  const { stated, found } = used;
  if (found.standardization.length === 0)
    return {
      ...missingBlocks(terms, used, rawRows, listEveryColumn),
      entries: {},
    };
  const entries: StatedColumnSettings = {
    ...(stated.metadata !== undefined &&
      found.metadata.length > 0 && { metadata: found.metadata }),
    ...(stated.standardization !== undefined && {
      standardization: found.standardization,
    }),
  };
  const withFound = missingBlocks(
    terms,
    {
      ...used,
      stated: withAdded(stated, { add: {}, entries }),
      found: { metadata: [], standardization: [] },
    },
    rawRows,
    listEveryColumn,
  );
  const dates = unsettledDatesOf(found.standardization, rawRows);
  const why = reasonNotToAdd(
    terms,
    used,
    withAdded(stated, { add: withFound.add, entries }),
    dates,
    rawRows,
  );
  if (why === undefined) return { ...withFound, entries };

  const without = missingBlocks(terms, used, rawRows, listEveryColumn);
  const next = { ...stated, ...without.add };
  const listed = new Set(next.metadata?.map(({ name }) => name));
  const foundInputs = new Set(found.standardization.map(({ input }) => input));
  const unlisted = used.metadata.filter(
    ({ name }) => foundInputs.has(name) && !listed.has(name),
  );
  return {
    ...without,
    entries: {},
    foundNotAdded: {
      why,
      // A cleaning added whole is one whose dates are all settled.
      unsettledDates: next.standardization === undefined ? [] : dates,
      add: {
        ...(next.metadata === undefined &&
          withFound.add.metadata !== undefined && {
            metadata: withFound.add.metadata,
          }),
        ...(next.standardization === undefined &&
          withFound.add.standardization !== undefined && {
            standardization: withFound.add.standardization,
          }),
      },
      entries: {
        ...(next.metadata !== undefined &&
          unlisted.length > 0 && { metadata: unlisted }),
        ...(next.standardization !== undefined && {
          standardization: found.standardization,
        }),
      },
    },
  };
}

/** The blocks `stated` holds once `added` is written. */
export function withAdded(
  stated: StatedColumnSettings,
  { add, entries }: ColumnSettingsAdded,
): StatedColumnSettings {
  const metadata = add.metadata ?? stated.metadata;
  const standardization = add.standardization ?? stated.standardization;
  return {
    ...(metadata !== undefined && {
      metadata: [...metadata, ...(entries.metadata ?? [])],
    }),
    ...(standardization !== undefined && {
      standardization: [...standardization, ...(entries.standardization ?? [])],
    }),
  };
}

/** Why a configuration stating `next`, the columns found by name among them,
 * is not what the run saves, or `undefined` where it is. `dates` are the found
 * date columns whose values do not settle their layout. */
function reasonNotToAdd(
  terms: LinkageTerms,
  { stated, found, columnNames, metadata }: ColumnSettingsUsed,
  next: StatedColumnSettings,
  dates: UnsettledDates[],
  rawRows: CSVRows,
): FoundNotAddedReason | undefined {
  if (stated.standardization !== undefined && dates.length > 0)
    return { kind: "unsettledDates", dates };
  if (!readsTheSame(terms, stated, next, columnNames, rawRows))
    return { kind: "readsOtherwise" };
  const read = new Set(terms.linkageKeys.flatMap(linkageKeyFieldNames));
  const fieldTypes = new Set(
    terms.linkageFields
      .filter(({ name }) => read.has(name))
      .map(({ type }) => type),
  );
  const typeOf = new Map(metadata.map(({ name, type }) => [name, type]));
  for (const { input: column } of found.standardization) {
    const type = typeOf.get(column);
    if (
      type === undefined ||
      type === "identifier" ||
      type === "other" ||
      fieldTypes.has(type)
    )
      continue;
    const later = withFieldOfType(terms, type);
    if (!readsTheSame(later, stated, next, columnNames, rawRows))
      return { kind: "uncleanedLater", column };
  }
  return undefined;
}

/** `terms` with one more field, of `type`, and a key on it. */
function withFieldOfType(
  terms: LinkageTerms,
  type: LinkageTerms["linkageFields"][number]["type"],
): LinkageTerms {
  const names = new Set(terms.linkageFields.map((field) => field.name));
  let name: string = type;
  while (names.has(name)) name += " later";
  return {
    ...terms,
    linkageFields: [...terms.linkageFields, { name, type }],
    linkageKeys: [...terms.linkageKeys, { name, elements: [{ field: name }] }],
  };
}

/** A run resolved over an input, as `prepareForExchange` resolves one. */
interface ResolvedRun {
  reading: RunReading;
  rowLabel: string | undefined;
}

function resolvedRun(
  terms: LinkageTerms,
  stated: StatedColumnSettings,
  columnNames: ReadonlyArray<string>,
  rawRows: CSVRows,
): ResolvedRun {
  const settings = columnSettingsForInput(terms, stated, columnNames, rawRows);
  const metadata = withCommonIdAsRowLabel(
    settings.metadata ?? inferMetadata([...columnNames], []),
    columnNames,
    terms,
    settings.standardization,
  );
  const dateOfBirth = linkageDateOfBirthColumn(metadata);
  const standardization =
    settings.standardization ??
    getDefaultStandardization(metadata, terms, {
      dateInputFormat:
        dateOfBirth === undefined
          ? undefined
          : inferDateFormat(columnValues(rawRows, dateOfBirth.name)),
    });
  return {
    reading: runReading(
      terms,
      { ...settings, metadata, standardization },
      rawRows,
    ),
    rowLabel: metadata.find(({ role }) => role === "identifier")?.name,
  };
}

/**
 * Whether a run on a configuration stating `next` reads `rawRows` as one
 * stating `stated` does: the same row label and, for each field a linkage key
 * reads, the same column, column type and cleaning, and the same values. The
 * values are compared, over every row, only for a field whose screens read
 * other columns in the two runs, since nothing else can make them differ.
 */
function readsTheSame(
  terms: LinkageTerms,
  stated: StatedColumnSettings,
  next: StatedColumnSettings,
  columnNames: ReadonlyArray<string>,
  rawRows: CSVRows,
): boolean {
  const [now, later] = [stated, next].map((settings) =>
    resolvedRun(terms, settings, columnNames, rawRows),
  );
  if (now.rowLabel !== later.rowLabel) return false;
  const read = new Set(terms.linkageKeys.flatMap(linkageKeyFieldNames));
  const readings = terms.linkageFields
    .filter(({ name }) => read.has(name))
    .map((field) => ({
      name: field.name,
      now: fieldReading(terms, field, now.reading),
      later: fieldReading(terms, field, later.reading),
    }));
  if (readings.some((field) => field.now.cleaned !== field.later.cleaned))
    return false;
  const toCompare = readings
    .filter((field) => field.now.screenedBy !== field.later.screenedBy)
    .map(({ name }) => name);
  if (toCompare.length === 0) return true;
  const [datasetNow, datasetLater] = [now, later].map(({ reading }) =>
    runDataset(terms, reading, rawRows),
  );
  for (const name of toCompare)
    for (let row = 0; row < rawRows.length; row++) {
      const values = datasetNow.keyValues(name, row);
      const valuesLater = datasetLater.keyValues(name, row);
      if (
        values.length !== valuesLater.length ||
        values.some((value, at) => value !== valuesLater[at])
      )
        return false;
    }
  return true;
}

/** How `field` is read, for comparison: its column and cleaning, and the
 * columns its screens read, if it has any. */
function fieldReading(
  terms: LinkageTerms,
  { name, type }: LinkageTerms["linkageFields"][number],
  { served, found }: RunReading,
): { cleaned: string; screenedBy: string } {
  const { metadata, standardization, people, lastName }: FieldsRead =
    found?.fields.has(name) === true ? found : served;
  const resolved = resolveFieldColumns(terms, standardization, metadata).get(
    name,
  );
  const transform = resolved?.transform;
  return {
    cleaned: JSON.stringify([
      resolved?.column,
      metadata.find((column) => column.name === resolved?.column)?.type ??
        "other",
      transform,
    ]),
    // A field derived from another type's column follows that type's screen.
    screenedBy: JSON.stringify([
      transform?.maxPeoplePerValue !== undefined ||
      fieldSourceColumnTypes(type).length > 1
        ? people
        : undefined,
      transform?.nullIfLastName !== undefined ? lastName : undefined,
    ]),
  };
}

/** The date columns of `cleaning` whose values do not show the layout it
 * reads them in ({@link datesShowLayout}). */
function unsettledDatesOf(
  cleaning: Standardization,
  rawRows: CSVRows,
): UnsettledDates[] {
  const unsettled = new Map<string, UnsettledDates>();
  for (const { input: column, steps = [] } of cleaning) {
    const readAs = statedDateInputFormat(steps);
    if (readAs === undefined) continue;
    if (!datesShowLayout(readAs, steps, columnValues(rawRows, column)))
      unsettled.set(column, { column, readAs });
  }
  return [...unsettled.values()];
}

/**
 * The block or blocks a configuration that states `used.stated` lacks.
 *
 * - A column or cleaning entry found by name is in neither block. Where that
 *   would not give the next run the same columns and cleaning, the columns are
 *   left out of `add`.
 * - A column to match on that no field of its type is cleaned from is not
 *   listed, or, under `listEveryColumn`, is listed as not matched on, unless
 *   the next run would then read otherwise: beside a stated cleaning, a field
 *   agreed on it later would be matched on uncleaned
 *   (docs/spec/DEFAULT_STANDARDIZATION.md, A field no stated column serves).
 * - The cleaning is left out where the columns that will be beside it, stated
 *   or saved, list such a column, and where a date column's values do not show
 *   the layout the run took to be theirs ({@link datesShowLayout}).
 * - A block that would list nothing is left out.
 */
function missingBlocks(
  terms: LinkageTerms,
  used: ColumnSettingsUsed,
  rawRows: CSVRows,
  listEveryColumn: boolean,
): Omit<ColumnSettingsToSave, "entries" | "foundNotAdded"> {
  const { stated, found } = used;
  const foundFields = new Set(
    found.standardization.map(({ output }) => output),
  );
  const cleaning = used.standardization.filter(
    ({ output }) => !foundFields.has(output),
  );
  const unsettledDates =
    stated.standardization === undefined
      ? unsettledDatesOf(cleaning, rawRows)
      : [];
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
      unsettledDates.length === 0 &&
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
    unsettledDates,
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
