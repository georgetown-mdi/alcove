// The stop for a column this party matches on that has no value in any row, and
// what a run says of the columns the person allowed to be blank. Every command
// that conducts an exchange refuses here, straight after it prepares its input
// and before it connects to anything the partner reads.

import type { PreparedExchange } from "@alcove/core/exchange";
import { MatchingColumnBlankError, UsageError } from "@alcove/errors/errors";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import type { FailureCauseOfKind } from "@alcove/failure-causes/failureCause";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { markRemedyContext } from "./failureRemedy";
import type { BlankColumnsAllowedIn } from "./failureRemedy";
import { listedColumnNames } from "./run/notices";

/**
 * Refuse a run whose input has no value in any row of a column its keys match
 * on, unless the person allowed that column to be blank. `allowedIn` is where
 * the person allows one for this run, which the remedy names.
 *
 * @throws {MatchingColumnBlankError} naming each column.
 */
export function refuseBlankMatchingColumns(
  prepared: Pick<PreparedExchange, "blankMatchingColumns">,
  allowedIn: BlankColumnsAllowedIn,
): void {
  const blank = prepared.blankMatchingColumns?.() ?? [];
  if (blank.length === 0) return;
  const cause: FailureCauseOfKind<"matching-column-blank"> = {
    kind: "matching-column-blank",
    columns: blank.map(({ name, types: [type] }) => ({
      name: redactPrivateKeyMaterial(name),
      type,
    })),
  };
  throw markRemedyContext(
    markFailureCause(
      new MatchingColumnBlankError(failureCauseSentence(cause)),
      cause,
    ),
    { blankColumnsAllowedIn: allowedIn },
  );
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
