import { matchedFieldsWithColumns } from "@alcove/consent/invitationSummary";
import { shownPath } from "@alcove/party-files/commandLine";
import { withOwnPathMarked } from "@alcove/party-files/ownPathError";
import { columnSettingsToSave } from "@alcove/standardization/columnSettingsToSave";
import {
  redactAndRenderWarning,
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";
import type {
  ColumnSettingsToSave,
  UncleanedColumn,
  UnsettledDates,
} from "@alcove/standardization/columnSettingsToSave";

import { ConfigWriteError, persistColumnSettings } from "./config";
import { SAVED_COLUMNS_DOC_URL } from "./docLinks";
import type { EventStreamEmitter } from "./eventStream";
import { knownToMatchNothing, type ResultDelivery } from "./exchangeOutcome";
import { listedColumnNames } from "./run/notices";
import { unsentListedColumns } from "./unsentColumns";

/** What {@link saveRunColumns} takes of the run. */
type RunColumns = Pick<
  PreparedExchange,
  | "columnSettingsUsed"
  | "linkageTerms"
  | "metadata"
  | "rawRows"
  | "includeOwnColumns"
>;

/**
 * After a run that succeeded, save the columns and cleaning it used in the
 * configuration at `configPath` it ran from, where that states no `metadata`
 * or no `standardization` ({@link columnSettingsToSave}), and write through
 * `writeLine` which column each field is read from. Where the columns are
 * saved and the cleaning is not, a line says so and why, on `eventStream` too
 * ({@link reportCleaningNotSaved}). Nothing is saved or
 * written where the configuration states both. Where `result` says that nothing
 * matched, which a wrong column can cause, nothing is saved and only the
 * line on its dates is written. Nothing is saved or written where the run did
 * not send a column of its input listed under `payload.send`: the lines that
 * send it are for the configuration as the run read it.
 *
 * Never throws and leaves the exit code alone: the exchange is complete, and a
 * later run saves what this one could not, so a failure is a warning.
 */
export function saveRunColumns(params: {
  configPath: string;
  prepared: RunColumns;
  result: ResultDelivery;
  writeLine: (line: string) => void;
  eventStream: WarningStream;
  log: { warn: (message: string) => void };
}): void {
  const { configPath, prepared, result, writeLine, eventStream, log } = params;
  const used = prepared.columnSettingsUsed;
  if (
    used === undefined ||
    (used.stated.metadata !== undefined &&
      used.stated.standardization !== undefined) ||
    unsentListedColumns(prepared, prepared.metadata, used.columnNames).length >
      0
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
  const { add, columnByField, unsettledDates, uncleanedColumns } = saves;
  const notSaved = unsettledDates.map(unsettledDatesNotice);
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
      if (
        notSaved.length === 0 &&
        add.metadata !== undefined &&
        uncleanedColumns.length > 0
      )
        notSaved.push(uncleanedColumnsNotice(uncleanedColumns));
    } catch (err) {
      log.warn(unsavedText(add, err));
    }
  reportCleaningNotSaved(notSaved, writeLine, eventStream);
}

/** Where a warning reaches a program, absent where the run opened no stream. */
type WarningStream = Pick<EventStreamEmitter, "warning"> | undefined;

/** Write each of `notices`, which say why the cleaning is not saved, through
 * `writeLine` and on `eventStream`. */
export function reportCleaningNotSaved(
  notices: ReadonlyArray<string>,
  writeLine: (line: string) => void,
  eventStream: WarningStream,
): void {
  for (const notice of notices) {
    writeLine(redactAndRenderWarning(notice));
    eventStream?.warning("cleaningNotSaved", notice);
  }
}

/**
 * The columns and cleaning a quick exchange writes into the configuration
 * `--save` makes, by the rule {@link saveRunColumns} saves by
 * ({@link columnSettingsToSave}), with every column of the input listed, and
 * the `notices` to report once that file is saved
 * ({@link reportCleaningNotSaved}). The cleaning is not given where `result`
 * says that nothing matched.
 *
 * A common ID column that labelled the rows is listed as the record
 * identifier, so it does not keep the cleaning out. Terms that later match on
 * it do not match on it uncleaned: the run stops until its role is changed,
 * unless the input has gained one other common ID column, which it then takes.
 *
 * Never throws: the save still has a shared secret to keep, so a failure here
 * is a warning.
 */
export function quickExchangeColumnsToSave(
  prepared: Pick<
    PreparedExchange,
    "columnSettingsUsed" | "linkageTerms" | "metadata" | "rawRows"
  >,
  result: ResultDelivery,
  log: { warn: (message: string) => void },
): { columns: StatedColumnSettings; notices: string[] } {
  try {
    const used = prepared.columnSettingsUsed;
    if (used === undefined) return { columns: {}, notices: [] };
    const { add, unsettledDates, uncleanedColumns } = columnSettingsToSave(
      prepared.linkageTerms,
      { ...used, metadata: prepared.metadata },
      prepared.rawRows,
      true,
    );
    const matchedNothing = knownToMatchNothing(result);
    return {
      columns: matchedNothing ? { metadata: add.metadata } : add,
      notices:
        unsettledDates.length > 0
          ? unsettledDates.map(unsettledDatesNotice)
          : uncleanedColumns.length > 0
            ? [uncleanedColumnsNotice(uncleanedColumns)]
            : matchedNothing
              ? [NO_MATCH_NOTICE]
              : [],
    };
  } catch (err) {
    log.warn(unsavedText({ standardization: [] }, err));
    return { columns: {}, notices: [] };
  }
}

// Each notice is composed raw and escaped once at each sink.

const NO_MATCH_NOTICE =
  "the cleaning is not saved: no records matched, and a column read the " +
  "wrong way can be the cause. The next alcove exchange that matches records " +
  "saves it.";

function uncleanedColumnsNotice(
  uncleaned: ReadonlyArray<UncleanedColumn>,
): string {
  const notMatchedOn = uncleaned.filter((each) => !each.readForAnotherType);
  const lastFourOf = uncleaned.filter((each) => each.readForAnotherType);
  const named = (columns: ReadonlyArray<UncleanedColumn>) =>
    listedColumnNames(columns.map(({ column }) => column));
  const did = [
    ...(notMatchedOn.length > 0
      ? [`did not match on ${named(notMatchedOn)}`]
      : []),
    ...(lastFourOf.length > 0
      ? [`used only the last four digits of ${named(lastFourOf)}`]
      : []),
  ];
  const [what, it] =
    notMatchedOn.length === 0
      ? ["the whole number", "it"]
      : uncleaned.length === 1
        ? ["that column", "it"]
        : ["those columns", "them"];
  return (
    `the cleaning is not saved: this run ${did.join(" and ")}, and a saved ` +
    `cleaning would leave out ${what} if you match on ${it} later. Later ` +
    "runs clean by the defaults, so there is nothing to do."
  );
}

const unsettledDatesNotice = ({ column, readAs }: UnsettledDates): string =>
  "the cleaning is not saved: this run took the dates in " +
  `${redactPrivateKeyMaterial(column)} to be ${readAs}, and they do not ` +
  "show that this is right. If it is, do nothing. If it is not, matches may be " +
  `missing: set input_format, see ${SAVED_COLUMNS_DOC_URL}`;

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
