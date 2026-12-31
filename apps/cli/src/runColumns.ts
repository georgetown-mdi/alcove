import { matchedFieldsWithColumns } from "@alcove/consent/invitationSummary";
import { shownPath } from "@alcove/party-files/commandLine";
import { withOwnPathMarked } from "@alcove/party-files/ownPathError";
import { columnSettingsToSave } from "@alcove/standardization/columnSettingsToSave";
import {
  redactAndSanitizeForDisplay,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";

import { persistColumnSettings } from "./config";
import { knownToMatchNothing, type ResultDelivery } from "./exchangeOutcome";

/** What {@link saveRunColumns} takes of the run. */
type RunColumns = Pick<
  PreparedExchange,
  "columnSettingsUsed" | "linkageTerms" | "rawRows" | "includeOwnColumns"
>;

/**
 * After a run that succeeded, save the columns and cleaning it used in the
 * configuration at `configPath` it ran from, where that states no `metadata`
 * or no `standardization` ({@link columnSettingsToSave}), and write through
 * `writeLine` which column each field is read from. Nothing is saved or
 * written where the configuration states both, or where `result` says that
 * nothing matched, which a wrong column can cause.
 *
 * Never throws and leaves the exit code alone: the exchange is complete, and a
 * later run saves what this one could not, so a failure is a warning.
 */
export function saveRunColumns(params: {
  configPath: string;
  prepared: RunColumns;
  result: ResultDelivery;
  writeLine: (line: string) => void;
  log: { warn: (message: string) => void };
}): void {
  const { configPath, prepared, result, writeLine, log } = params;
  const used = prepared.columnSettingsUsed;
  if (
    used === undefined ||
    (used.stated.metadata !== undefined &&
      used.stated.standardization !== undefined) ||
    knownToMatchNothing(result)
  )
    return;
  let unsaved = "the columns and the cleaning this run used were";
  try {
    const { add, columnByField, unsettledDateColumns } = columnSettingsToSave(
      prepared.linkageTerms,
      used,
      prepared.rawRows,
      prepared.includeOwnColumns === "all",
    );
    if (add.standardization === undefined)
      unsaved = "the columns this run used were";
    else if (add.metadata === undefined)
      unsaved = "the cleaning this run used was";
    if (add.metadata !== undefined || add.standardization !== undefined) {
      persistColumnSettings(configPath, add);
      writeLine(`saved in ${shownPath(configPath)}: ${savedText(add)}`);
      for (const { label, columns } of matchedFieldsWithColumns(
        prepared.linkageTerms,
        columnByField,
      ))
        if (columns.length > 0)
          writeLine(`  ${label}: ${shownColumns(columns)}`);
    }
    if (unsettledDateColumns.length > 0)
      writeLine(
        "the cleaning is not saved yet: a later run saves it once the dates " +
          `in ${shownColumns(unsettledDateColumns)} show which layout they use.`,
      );
  } catch (err) {
    log.warn(
      `${unsaved} not saved, so a later run chooses again. This exchange is ` +
        `complete. ${sanitizeErrorForDisplay(withOwnPathMarked(err))}`,
    );
  }
}

function savedText(add: StatedColumnSettings): string {
  if (add.metadata === undefined)
    return (
      "how this run cleaned the columns it matched on. Later runs clean them " +
      "the same way."
    );
  return add.standardization === undefined
    ? "the columns this run matched on. Later runs use the same columns."
    : "the columns this run matched on and how it cleaned them. Later runs " +
        "do the same.";
}

const shownColumns = (columns: ReadonlyArray<string>): string =>
  columns.map((column) => redactAndSanitizeForDisplay(column)).join(", ");
