import { PREVIEW_SAMPLE_SIZE } from "@alcove/console-job-api/workInputResponses";
import { readRowColumn } from "@alcove/csv/file";

import type { CSVRow } from "@alcove/csv/file";

/**
 * The before->after preview's value sampling. The preview samples a few non-empty
 * values of a field's input column so the operator can inspect a transform on real
 * data; the whole-file coverage question (does the transform collapse the field?)
 * is answered separately and exhaustively by @alcove/standardization's `computeFieldCoverage`, not
 * by widening this sample.
 *
 * The sample is computed from the rows on the hosted build and read from the
 * server-side file profile on the console
 * (`apps/console/src/jobs/workInputs.ts`, which emits per-column samples of
 * this same size and semantics) -- so the preview receives a resolved
 * per-column map, not rows, and the console's values are byte-identical to what
 * an in-browser sample would draw.
 */

/** The per-column preview samples, keyed by input-column name: the first
 * {@link PREVIEW_SAMPLE_SIZE} non-empty values of each column, in row order. */
export type ColumnSamples = ReadonlyMap<string, ReadonlyArray<string>>;

/**
 * Pick up to `limit` non-empty raw values for `inputColumn`, in row order. A row
 * whose value is missing or blank after trimming is skipped rather than shown as
 * an empty before->after pair; the raw (untrimmed) value is kept for the ones
 * that qualify. Reads by own-property ({@link readRowColumn}) so a short row
 * lacking the column is treated as absent even when the column is named an
 * `Object.prototype` member, rather than exposing the inherited function.
 */
export function sampleInputValues(
  rawRows: ReadonlyArray<CSVRow>,
  inputColumn: string,
  limit: number = PREVIEW_SAMPLE_SIZE,
): Array<string> {
  const values: Array<string> = [];
  for (const row of rawRows) {
    const raw = readRowColumn(row, inputColumn);
    if (raw !== undefined && raw.trim() !== "") {
      values.push(raw);
      if (values.length >= limit) break;
    }
  }
  return values;
}

/** The per-column {@link sampleInputValues} for every named column -- the hosted
 * build's computation of the {@link ColumnSamples} the console reads from its
 * profile. Keyed by column so a field rebound to another column finds its sample
 * by lookup. */
export function columnSamplesFromRows(
  rawRows: ReadonlyArray<CSVRow>,
  columns: ReadonlyArray<string>,
  limit: number = PREVIEW_SAMPLE_SIZE,
): ColumnSamples {
  return new Map(
    columns.map((column) => [
      column,
      sampleInputValues(rawRows, column, limit),
    ]),
  );
}
