import type { CSVRow } from "@alcove/csv/file";

/**
 * When a CSV's value-coverage sweep (@alcove/standardization's `computeFieldCoverage`) leaves the
 * main thread for the worker.
 */

/**
 * Row count beyond which the sweep moves off the main thread; set empirically
 * where a synchronous sweep starts to drop a frame.
 */
export const NON_EMPTY_WORKER_ROW_THRESHOLD = 5000;

/**
 * Total cell-text budget (characters) beyond which the sweep moves off the main
 * thread regardless of row count, since a few very large cells can block it
 * below {@link NON_EMPTY_WORKER_ROW_THRESHOLD}.
 */
export const NON_EMPTY_WORKER_CHAR_THRESHOLD = 2_000_000;

/**
 * Whether a CSV's coverage sweep runs off the main thread. Field count is not
 * known here, so terms with very many linkage fields over one narrow column
 * could still sweep inline.
 */
export function shouldComputeOffThread(
  rawRows: ReadonlyArray<CSVRow>,
): boolean {
  if (rawRows.length > NON_EMPTY_WORKER_ROW_THRESHOLD) return true;
  let chars = 0;
  for (const row of rawRows)
    for (const value of Object.values(row)) {
      chars += value?.length ?? 0;
      if (chars > NON_EMPTY_WORKER_CHAR_THRESHOLD) return true;
    }
  return false;
}
