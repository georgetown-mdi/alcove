import { matchedFieldsWithColumns } from "@alcove/consent/invitationSummary";
import { shownPath } from "@alcove/party-files/commandLine";
import { withOwnPathMarked } from "@alcove/party-files/ownPathError";
import { columnSettingsToSave } from "@alcove/standardization/columnSettingsToSave";
import {
  redactAndSanitizeForDisplay,
  redactAndRenderWarning,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";
import type {
  ColumnSettingsToSave,
  UnsettledDates,
} from "@alcove/standardization/columnSettingsToSave";

import { ConfigWriteError, persistColumnSettings } from "./config";
import { SAVED_COLUMNS_DOC_URL } from "./docLinks";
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
 * written where the configuration states both. Where `result` says that nothing
 * matched, which a wrong column can cause, nothing is saved and only the
 * warnings on its dates are written.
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
      used.stated.standardization !== undefined)
  )
    return;
  const matchedNothing = knownToMatchNothing(result);
  let saves: ColumnSettingsToSave;
  try {
    saves = columnSettingsToSave(
      prepared.linkageTerms,
      used,
      prepared.rawRows,
      prepared.includeOwnColumns === "all",
    );
  } catch (err) {
    if (!matchedNothing) log.warn(unsavedText({}, err));
    return;
  }
  const { add, columnByField, unsettledDates } = saves;
  let warningsOnly = matchedNothing;
  if (
    !matchedNothing &&
    (add.metadata !== undefined || add.standardization !== undefined)
  )
    try {
      persistColumnSettings(configPath, add);
      const fields = matchedFieldsWithColumns(
        prepared.linkageTerms,
        columnByField,
      ).filter(({ columns }) => columns.length > 0);
      writeLine(
        `saved in ${shownPath(configPath)}: ${savedText(add)}` +
          (fields.length > 0
            ? " If a column below is wrong, change it in that file, under " +
              `${blockNames(add).join(" and ")}.`
            : ""),
      );
      for (const { label, columns } of fields)
        writeLine(`  ${label}: ${columns.map(shownColumn).join(", ")}`);
    } catch (err) {
      warningsOnly = true;
      log.warn(unsavedText(add, err));
    }
  for (const dates of unsettledDates)
    reportUnsettledDates(dates, warningsOnly, writeLine, log);
}

const blockNames = (add: StatedColumnSettings): string[] =>
  (["metadata", "standardization"] as const).filter(
    (block) => add[block] !== undefined,
  );

function savedText(add: StatedColumnSettings): string {
  if (add.metadata === undefined)
    return (
      "how this run cleaned the columns it matched on. Later runs clean them " +
      "the same way."
    );
  return (
    "the columns this run matched on" +
    (add.standardization === undefined ? "" : " and how it cleaned them") +
    ". Later runs use the same ones."
  );
}

/** Say how the dates of a column were read and why the cleaning is not saved:
 * a warning where that is likely to have cost matches, and otherwise a line,
 * left out under `warningsOnly`. */
function reportUnsettledDates(
  { column, readAs, evidence }: UnsettledDates,
  warningsOnly: boolean,
  writeLine: (line: string) => void,
  log: { warn: (message: string) => void },
): void {
  const shown = shownColumn(column);
  switch (evidence.shows) {
    case "either":
      if (warningsOnly) return;
      writeLine(
        `the cleaning is not saved: the dates in ${shown} were read as ` +
          `${readAs}, but could also be ${evidence.other}. If ${readAs} is ` +
          "right, do nothing: a run whose dates include a day above 12 saves " +
          `it. If it is wrong, set input_format: see ${SAVED_COLUMNS_DOC_URL}`,
      );
      return;
    case "other":
      log.warn(
        `the dates in ${shown} were read as ${readAs}, but more of them fit ` +
          `${evidence.other}, so matches may be missing. The cleaning is not ` +
          `saved. Set input_format to ${evidence.other}: see ` +
          SAVED_COLUMNS_DOC_URL,
      );
      return;
    case "several":
      log.warn(
        `the dates in ${shown} are in more than one layout, and only those ` +
          `that fit ${readAs} were read, so matches may be missing. The ` +
          "cleaning is not saved. Write every date in that column in one " +
          "layout.",
      );
      return;
    case "none":
      if (warningsOnly) return;
      writeLine(
        `the cleaning is not saved: ${shown} holds no value that reads as a ` +
          "date. If its dates are in another layout, set input_format: see " +
          SAVED_COLUMNS_DOC_URL,
      );
  }
}

/** What the run could not save, and how to stop the warning. */
function unsavedText(add: StatedColumnSettings, err: unknown): string {
  const blocks = blockNames(add);
  const [what, later] =
    blocks.length !== 1
      ? ["the columns and the cleaning it used", "choose other columns"]
      : add.metadata !== undefined
        ? ["the columns it used", "choose other columns"]
        : ["how it cleaned its columns", "clean them another way"];
  if (!(err instanceof ConfigWriteError))
    return (
      `This exchange is complete, but ${what} could not be saved, so a later ` +
      `run may ${later}: ${sanitizeErrorForDisplay(withOwnPathMarked(err))}`
    );
  return (
    `This exchange is complete, but ${what} could not be saved in ` +
    `${redactAndRenderWarning(err.named)} (${err.code}), so a later run may ` +
    `${later}. To stop this warning, make the file and its folder writable, ` +
    `or, if you keep it read-only, add the ${blocks.join(" and ")} ` +
    `${blocks.length > 1 ? "blocks" : "block"} to it: see ` +
    SAVED_COLUMNS_DOC_URL
  );
}

const shownColumn = (column: string): string =>
  redactAndSanitizeForDisplay(column);
