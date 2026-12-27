import { useMemo } from "react";

import {
  coverageProvider,
  useNonEmptyRates,
} from "@components/useNonEmptyRates";
import { columnSamplesFromRows } from "@psi/columnSamples";
import { isConsoleBuild } from "@utils/clientConfig";
import { overlongCoverageColumns } from "@psi/columnNames";

import type { AcquiredCsv } from "@psi/inviterEditor";
import type { CSVRow } from "@alcove/csv/file";
import type { ColumnSamples } from "@psi/columnSamples";
import type { CoverageInput } from "@components/useNonEmptyRates";
import type { FieldValueCoverage } from "@alcove/standardization/fieldCoverage";
import type { OverlongColumnName } from "@psi/columnNames";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

/** Stable empty inputs for {@link useNonEmptyRates} before a file is acquired,
 * so the hook's controller is not rebuilt every render on a fresh `[]` identity. */
const EMPTY_ROWS: ReadonlyArray<CSVRow> = [];
const EMPTY_STANDARDIZATION: Standardization = [];

/** Stable "no file yet" coverage input and preview samples, so the coverage hook's
 * provider is not rebuilt every render on a fresh identity before a file is
 * acquired. The empty-rows coverage input drives the hosted worker provider over no
 * rows (an empty coverage), never a console fetch. */
const EMPTY_COVERAGE_INPUT: CoverageInput = {
  kind: "rows",
  rows: EMPTY_ROWS,
};
const EMPTY_COLUMN_SAMPLES: ColumnSamples = new Map();

/**
 * What the invite and accept screens show of how a file fills the linkage
 * fields: the full-file coverage of the cleaned fields, and the column samples
 * the Cleaning tab previews. One sweep serves every reader on the screen, so
 * it runs whichever step is shown.
 */
export function useFileCoverage({
  acquired,
  consoleSource,
  csvDelimiter,
  standardization,
}: {
  /** The file as read, or on the console as profiled, with no rows. */
  acquired: Pick<AcquiredCsv, "rawRows" | "columns"> | undefined;
  /** The console's profiled mounted file; undefined off the console. */
  consoleSource: ProfiledJobInput | undefined;
  /** The delimiter the console's sweep reads the file by; undefined detects
   * it. The accept screen passes the one its accepted file was read by. */
  csvDelimiter: string | undefined;
  /** The cleaning the sweep applies; undefined before a file is acquired. */
  standardization: Standardization | undefined;
}): {
  columnSamples: ColumnSamples;
  rates: ReadonlyMap<string, FieldValueCoverage> | null;
  ratesPending: boolean;
  ratesUnavailable: boolean;
  /** The columns whose header the console's coverage sweep refuses over its
   * length, so the unavailable notice names what tripped the bound. Empty off
   * the console: the hosted sweep runs in this browser, under no such bound. */
  coverageRefusedColumns: Array<OverlongColumnName>;
} {
  // The coverage input, unified across builds: the browser's parsed rows on the
  // hosted build, the mounted-file reference on the console (its sweep is a fetch,
  // not parsed rows). Memoized so a standardization edit reuses the provider and
  // only a new file rebuilds it. The console reads no rows -- `acquired.rawRows` is a
  // throwing getter there -- so this never touches it on that path.
  const consoleBuild = isConsoleBuild();
  const coverageInput = useMemo<CoverageInput>(() => {
    if (consoleSource !== undefined)
      return {
        kind: "workFile",
        reference: { name: consoleSource.name },
        ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
      };
    if (!consoleBuild && acquired !== undefined)
      return { kind: "rows", rows: acquired.rawRows };
    return EMPTY_COVERAGE_INPUT;
  }, [acquired, consoleSource, consoleBuild, csvDelimiter]);

  // The per-column preview samples the Cleaning tab's before/after preview reads:
  // computed from the browser rows on the hosted build, read from the server-side
  // profile on the console. Kept off `acquired.rawRows` on the console for the same
  // reason as the coverage input.
  const columnSamples = useMemo<ColumnSamples>(() => {
    if (consoleSource !== undefined) return consoleSource.columnSamples;
    if (!consoleBuild && acquired !== undefined)
      return columnSamplesFromRows(acquired.rawRows, acquired.columns);
    return EMPTY_COLUMN_SAMPLES;
  }, [acquired, consoleSource, consoleBuild]);

  const sweptStandardization = standardization ?? EMPTY_STANDARDIZATION;
  const {
    rates,
    pending: ratesPending,
    unavailable: ratesUnavailable,
  } = useNonEmptyRates(coverageInput, sweptStandardization, coverageProvider);
  const coverageRefusedColumns = useMemo(
    () =>
      consoleSource === undefined
        ? []
        : overlongCoverageColumns(sweptStandardization, consoleSource.columns),
    [consoleSource, sweptStandardization],
  );
  return {
    columnSamples,
    rates,
    ratesPending,
    ratesUnavailable,
    coverageRefusedColumns,
  };
}
