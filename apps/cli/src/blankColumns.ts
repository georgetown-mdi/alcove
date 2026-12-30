// What a command says of the columns the person allowed to be blank, and of
// where to allow one that stopped the run (@alcove/exchange's prepareForExchange refuses
// it, before the run connects to anything the partner reads).

import { UsageError } from "@alcove/errors/errors";

import { markRemedyContext } from "./failureRemedy";
import type { BlankColumnsAllowedIn } from "./failureRemedy";
import { listedColumnNames } from "./run/notices";

/**
 * What `prepare` returns. A refusal it throws over a blank matching column is
 * marked with `allowedIn`, where the person allows one for this run, which the
 * remedy names.
 */
export function preparedWhereBlankAllowedIn<T>(
  allowedIn: BlankColumnsAllowedIn,
  prepare: () => T,
): T {
  try {
    return prepare();
  } catch (error) {
    throw markRemedyContext(error, { blankColumnsAllowedIn: allowedIn });
  }
}

/**
 * Refuse an `--allow-blank-column` naming a column the input's `columns` do not
 * hold, which is a mistyped name.
 */
export function refuseAllowedColumnsNotInInput(
  allowed: readonly string[] | undefined,
  columns: readonly string[],
): void {
  const present = new Set(columns);
  const missing = (allowed ?? []).filter((name) => !present.has(name));
  if (missing.length === 0) return;
  throw new UsageError(
    "--allow-blank-column names a column the input file does not have. " +
      "Correct the name, or leave the option out. Not in the input file: " +
      `${listedColumnNames(missing)}.`,
  );
}

/** The line for an `--allow-blank-column` a run does not use because the
 * configuration at the shown path `configuration` governs it. */
export function allowBlankColumnNoEffect(configuration: string): string {
  return (
    "--allow-blank-column has no effect: an existing configuration file " +
    "governs this exchange. Add the column to allowed_blank_columns in " +
    `${configuration} instead.`
  );
}
