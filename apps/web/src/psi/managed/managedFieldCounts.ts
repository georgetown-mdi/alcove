/**
 * In how many of the input file's first records a run would find a usable value
 * for each field a saved exchange's keys read
 * (docs/spec/MANAGED_EXCHANGE_RUNS.md, "Counting the usable values").
 */

import {
  createFieldCoverageAccumulator,
  producesNoValue,
} from "@alcove/standardization/fieldCoverage";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { matchedFieldColumns } from "@alcove/standardization/standardization";

import { managedMetadataOver } from "./managedTermsColumns";

import type { CSVFirstRows, CSVRow } from "@alcove/csv/file";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedInputHeader } from "./managedTermsColumns";

/** How many records a count is over at most, a working value: few enough to
 * count again on the page's own thread each time a column or a date format is
 * chosen. */
export const COUNTED_RECORDS_MAX = 1000;

/** The first records of the input file, held only while a review is open. */
export interface ManagedFirstRecords {
  rows: ReadonlyArray<CSVRow>;
  /** Whether the file has no record after them. */
  whole: boolean;
}

/** In how many of the file's first records one field has a usable value. */
export interface ManagedFieldCount {
  usable: number;
  /** The records counted. */
  total: number;
  /** Whether they are all the file has. */
  whole: boolean;
}

/** The records to count among the rows read of a file, which are one more than
 * {@link COUNTED_RECORDS_MAX} where it has more. */
export function managedFirstRecordsOf({
  columns,
  rows,
}: CSVFirstRows): ManagedFirstRecords {
  return {
    rows: rows
      .slice(0, COUNTED_RECORDS_MAX)
      .map((cells): CSVRow =>
        Object.fromEntries(columns.map((name, index) => [name, cells[index]])),
      ),
    whole: rows.length <= COUNTED_RECORDS_MAX,
  };
}

/**
 * The count of each field a key of `exchangeFile` reads from a column of the
 * file `header` and `records` were read from, by the field's name. Each is read
 * as a run under that document reads it: from the same column, with the same
 * cleaning steps. A `nullIfLastName` rule is not applied.
 *
 * A field in `datesUnread` has none, since the format its dates are read in may
 * still change, nor has one whose cleaning cannot be run. A file with no record
 * gives none.
 */
export function managedFieldCounts(
  { linkageTerms, metadata, standardization }: ExchangeSpec,
  header: ManagedInputHeader,
  { rows, whole }: ManagedFirstRecords,
  datesUnread: ReadonlyArray<string> = [],
): Map<string, ManagedFieldCount> {
  if (rows.length === 0) return new Map();
  const resolved = managedMetadataOver(metadata, header.columns);
  const cleaning =
    standardization ??
    getDefaultStandardization(resolved, linkageTerms, header);
  const inFile = new Set(header.columns);
  const counter = createFieldCoverageAccumulator(
    [...matchedFieldColumns(resolved, linkageTerms, cleaning)]
      .filter(
        ([field, column]) => inFile.has(column) && !datesUnread.includes(field),
      )
      .map(
        ([field, column]) =>
          cleaning.find(({ output }) => output === field) ?? {
            output: field,
            input: column,
          },
      ),
  );
  for (const row of rows) counter.add(row);
  return new Map(
    counter
      .result()
      .filter(({ unavailable }) => !unavailable)
      .map((coverage) => [
        coverage.output,
        {
          usable: producesNoValue(coverage) ? 0 : coverage.produced,
          total: coverage.total,
          whole,
        },
      ]),
  );
}
