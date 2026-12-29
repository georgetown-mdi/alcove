/**
 * Which columns a run matches on have no value in any row. Satisfiability
 * checks that a column is there, never that it holds anything, so a blank
 * column passes it and every key reading the column finds nothing
 * (docs/EXCHANGE_REFERENCE.md, Columns that may be blank).
 */

import type { CSVRow } from "@alcove/csv/file";
import type { ColumnMetadata } from "@alcove/linkage-terms/metadata";
import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import { SSN4_FROM_SSN_STEPS } from "./ssnSteps.ts";
import { StandardizedField, resolveFieldColumns } from "./standardization.ts";

/** An input column the keys match on that gives a field no value in any row. */
export interface BlankColumn {
  /** The column's name in this party's own input. */
  name: string;
  /** The type of each linkage field the column gives no value for. */
  types: [LinkageField["type"], ...Array<LinkageField["type"]>];
  /** Set where the full Social Security number is all the column gives no
   * value for, and it holds the last four digits and nothing more. */
  lastFourOnly?: true;
}

/**
 * The columns an element of a linkage key reads that give a linkage field no
 * value, in the terms' field order. Judged per field, so an `ssn` column
 * holding only last-four values is blank for `ssn` though it supplies `ssn4`.
 * A field only a key's `condition` reads does not count: the condition is
 * there for its missing value. A column in `allowedBlankColumns` is left out,
 * and `hasValue` is not asked about it.
 */
export function blankMatchingColumns(params: {
  terms: LinkageTerms;
  standardization: Standardization | undefined;
  metadata: Array<ColumnMetadata>;
  allowedBlankColumns: ReadonlyArray<string>;
  /** Whether the linkage field of this name has a value in some row. */
  hasValue: (fieldName: string) => boolean;
  /** Whether the column the `ssn` field of this name reads holds only the last
   * four digits ({@link lastFourOnlyScan}). Asked of a field with no value. */
  holdsLastFourOnly: (fieldName: string) => boolean;
}): Array<BlankColumn> {
  const { terms, standardization, metadata, hasValue, holdsLastFourOnly } =
    params;
  const allowed = new Set(params.allowedBlankColumns);
  const read = new Set(
    terms.linkageKeys.flatMap(({ elements }) =>
      elements.map(({ field }) => field),
    ),
  );
  const resolution = resolveFieldColumns(terms, standardization, metadata);
  const blank = new Map<string, BlankColumn>();
  const ssnFieldOf = new Map<string, string>();
  for (const { name, type } of terms.linkageFields) {
    const column = resolution.get(name)?.column;
    if (!read.has(name) || column === undefined || allowed.has(column))
      continue;
    if (hasValue(name)) continue;
    if (type === "ssn") ssnFieldOf.set(column, name);
    const found = blank.get(column);
    if (found === undefined) blank.set(column, { name: column, types: [type] });
    else if (!found.types.includes(type)) found.types.push(type);
  }
  return [...blank.values()].map((found) => {
    const ssnField = ssnFieldOf.get(found.name);
    return ssnField !== undefined &&
      found.types.length === 1 &&
      holdsLastFourOnly(ssnField)
      ? { ...found, lastFourOnly: true }
      : found;
  });
}

/** A last-four check of one column, fed every cell of it. */
export interface LastFourOnlyScan {
  add: (cell: string | undefined) => void;
  /** Whether some cell added gives the last four digits of a Social Security
   * number and none that does holds more of the number. */
  result: () => boolean;
}

/** The digits of a cell but for leading zeros, which pad or mask it. */
const significantDigits = (cell: string): string =>
  cell.replace(/[^0-9]/g, "").replace(/^0+/, "");

/**
 * Start a {@link LastFourOnlyScan}. A cell gives the last four digits where
 * the default cleaning that derives them from an `ssn` column does, whatever
 * steps the run's own terms apply. A number the `ssn` cleaning drops whole, one
 * with a 900 area say, gives them too, but holds more digits than four.
 */
export function lastFourOnlyScan(): LastFourOnlyScan {
  const lastFour = new StandardizedField("ssn4", "c", SSN4_FROM_SSN_STEPS, []);
  const tried = new Set<string>();
  let found = false;
  let holdsMore = false;
  return {
    add(cell) {
      if (holdsMore || cell === undefined || cell === "" || tried.has(cell))
        return;
      const more = significantDigits(cell).length > 4;
      if (found && !more) return;
      if (tried.size < TRIED_CELLS_MAX) tried.add(cell);
      if (lastFour.evaluateRow({ c: cell }).length === 0) return;
      if (more) holdsMore = true;
      else found = true;
    },
    result: () => found && !holdsMore,
  };
}

/** Whether the column `field` reads holds only the last four digits of a
 * Social Security number in `rows` ({@link lastFourOnlyScan}). */
export function fieldHoldsLastFourOnly(
  field: StandardizedField,
  rows: ReadonlyArray<CSVRow>,
): boolean {
  const scan = lastFourOnlyScan();
  for (const row of rows) scan.add(field.rawCell(row));
  return scan.result();
}

/** The most distinct cells {@link fieldHasValue} remembers it has tried: every
 * value a masked `***-**-1234` column can hold, and few enough to cost little
 * where a column's cells are all distinct. */
const TRIED_CELLS_MAX = 10_000;

/**
 * Whether `field` has a non-empty value after cleaning in some row, stopping
 * at the first. True over no rows, which leave nothing to call blank.
 *
 * A cell already tried is not cleaned again, so a column that holds one value,
 * or none, in every row costs one cleaning.
 *
 * It reads one row at a time, so it does not see a value that the
 * shared-value screens or a key element's own steps drop later.
 */
export function fieldHasValue(
  field: StandardizedField,
  rows: ReadonlyArray<CSVRow>,
): boolean {
  if (rows.length === 0) return true;
  const tried = new Set<string | undefined>();
  return rows.some((row) => {
    const cell = field.rawCell(row);
    if (tried.has(cell)) return false;
    if (tried.size < TRIED_CELLS_MAX) tried.add(cell);
    return field.evaluateRow(row).some((value) => value !== "");
  });
}
