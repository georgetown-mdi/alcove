import { matchedFieldsWithColumns } from "@alcove/consent/invitationSummary";
import { shownPath } from "@alcove/party-files/commandLine";
import { withOwnPathMarked } from "@alcove/party-files/ownPathError";
import { writeFileOwnerOnly } from "@alcove/party-files/fileUtils";
import {
  columnSettingsToSave,
  withAdded,
} from "@alcove/standardization/columnSettingsToSave";
import { markOwnValues } from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndRenderWarning,
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";
import type {
  ColumnSettingsAdded,
  ColumnSettingsToSave,
  FoundNotAddedReason,
  UncleanedColumn,
  UnsettledDates,
} from "@alcove/standardization/columnSettingsToSave";

import {
  ConfigChangedError,
  ConfigWriteError,
  persistColumnSettings,
} from "./config";
import { FOUND_COLUMN_DOC_URL, SAVED_COLUMNS_DOC_URL } from "./docLinks";
import type { EventStreamEmitter } from "./eventStream";
import { knownToMatchNothing, type ResultDelivery } from "./exchangeOutcome";
import {
  fieldsWithColumns,
  foundFields,
  listedColumnNames,
} from "./run/notices";
import {
  addLinesEdit,
  proposedColumnsPath,
  unsentListedColumns,
} from "./unsentColumns";

type FoundNotAdded = NonNullable<ColumnSettingsToSave["foundNotAdded"]>;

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
 * configuration at `configPath` it ran from ({@link columnSettingsToSave}):
 * the `metadata` or `standardization` block that lacks, and an entry in the
 * ones it has for each column found by name. Which column each saved field is
 * read from is written through `writeLine`. What is not saved, and why, is
 * written there and on `eventStream` ({@link reportCleaningNotSaved}), for a
 * column found by name with the lines that add it. `statedTerms` are the
 * `linkage_terms` the run read from that file: nothing is saved where the file
 * no longer states their linkage fields and keys. Where the file has changed
 * since the run read it ({@link ConfigChangedError}), no lines are given, since
 * they were chosen for the file as it was.
 *
 * Nothing is saved or written where the configuration leaves nothing to add.
 * Where `result` says that nothing matched, which a wrong column can cause,
 * nothing is saved and only the line on its dates is written. Nothing is saved
 * or written where the run did not send a column of its input listed under
 * `payload.send`: the lines that send it are for the configuration as the run
 * read it.
 *
 * Never throws and leaves the exit code alone: the exchange is complete, and a
 * later run saves what this one could not, so a failure is a warning.
 */
export function saveRunColumns(params: {
  configPath: string;
  statedTerms: LinkageTerms | undefined;
  prepared: RunColumns;
  result: ResultDelivery;
  writeLine: (line: string) => void;
  eventStream: WarningStream;
  log: { warn: (message: string) => void };
}): void {
  const { configPath, statedTerms, prepared, result } = params;
  const { writeLine, eventStream, log } = params;
  const used = prepared.columnSettingsUsed;
  if (
    used === undefined ||
    (used.stated.metadata !== undefined &&
      used.stated.standardization !== undefined &&
      used.found.standardization.length === 0) ||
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
  const { add, entries, columnByField, unsettledDates, uncleanedColumns } =
    saves;
  const found = used.found.standardization;
  const blocks = blockNames({ add, entries });
  const notSaved = unsettledDates.map(unsettledDatesNotice);
  let { foundNotAdded } = saves;
  let fileChanged = false;
  if (!matchedNothing && blocks.length > 0)
    try {
      persistColumnSettings(
        configPath,
        { add, entries },
        used.stated,
        statedTerms,
      );
      // Entries alone settle the found fields, and a block every field.
      const fields = matchedFieldsWithColumns(
        prepared.linkageTerms,
        Object.keys(add).length > 0
          ? columnByField
          : new Map(found.map(({ output, input }) => [output, input])),
      ).filter(({ columns }) => columns.length > 0);
      writeLine(
        `saved in ${shownPath(configPath)}: ${savedText(saves, found)}` +
          (fields.length > 0
            ? " If a column below is wrong, change it in that file, under " +
              `${blocks.join(" and ")}.`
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
      fileChanged = err instanceof ConfigChangedError;
      const failure = { add, entries, err };
      log.warn(
        found.length > 0 && foundNotAdded === undefined
          ? unsavedFoundText(
              configPath,
              failure,
              found,
              fieldsWithColumns(foundFields(prepared.linkageTerms, found)),
            )
          : unsavedText(add, err),
      );
      if (foundNotAdded !== undefined)
        foundNotAdded = {
          ...foundNotAdded,
          ...withUnwrittenBlocks(add, foundNotAdded),
        };
    }
  reportCleaningNotSaved(notSaved, writeLine, eventStream);
  if (!matchedNothing && foundNotAdded !== undefined)
    reportFoundNotAdded(
      configPath,
      fieldsWithColumns(foundFields(prepared.linkageTerms, found)),
      new Set(found.map(({ input }) => input)).size === 1,
      foundNotAdded,
      !fileChanged,
      writeLine,
      eventStream,
    );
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

/** What a configuration lacks where neither `blocks` nor `added`, which was
 * chosen for it with `blocks` in it, could be written. */
function withUnwrittenBlocks(
  blocks: StatedColumnSettings,
  added: ColumnSettingsAdded,
): ColumnSettingsAdded {
  const add = { ...blocks, ...added.add };
  const { metadata, standardization } = added.entries;
  return {
    add: withAdded(add, {
      add: {},
      entries: {
        ...(add.metadata !== undefined && { metadata }),
        ...(add.standardization !== undefined && { standardization }),
      },
    }),
    entries: {
      ...(add.metadata === undefined && metadata && { metadata }),
      ...(add.standardization === undefined &&
        standardization && { standardization }),
    },
  };
}

/** Say that the columns found by name, which `fields` names with the field
 * each is read for, are not saved, why, which date layouts the lines that add
 * them state without the dates showing it, and, where `toAdd`, how to add
 * them, with those lines where no file could take them. */
function reportFoundNotAdded(
  configPath: string,
  fields: string,
  isOne: boolean,
  { why, unsettledDates, ...added }: FoundNotAdded,
  toAdd: boolean,
  writeLine: (line: string) => void,
  eventStream: WarningStream,
): void {
  const proposed = toAdd
    ? addLinesEdit(added, configPath, writeFileOwnerOnly)
    : undefined;
  const [what, it] = isOne
    ? ["a column by its name", "it"]
    : ["columns by their names", "them"];
  const alsoDates =
    why.kind !== "unsettledDates" && unsettledDates.length > 0
      ? ` ${unsettledLayoutText("This run", unsettledDates)}`
      : "";
  const notice = (how: string | undefined) =>
    markOwnValues(
      `this run found ${what} and did not save ${it}: ${fields}. ` +
        `${foundNotAddedReason(why, it)}${alsoDates} Each run looks for ` +
        `${it} again until you list ${it}.` +
        (how === undefined
          ? ""
          : ` To list ${it}, ${how}.` +
            (unsettledDates.length > 0
              ? " If a layout above is wrong, correct it in input_format there."
              : "")),
      [shownPath(configPath), shownPath(proposedColumnsPath(configPath))],
    );
  writeLine(redactAndRenderWarning(notice(proposed?.edit)));
  for (const line of proposed?.lines?.text.split("\n") ?? []) writeLine(line);
  eventStream?.warning(
    "cleaningNotSaved",
    notice(
      proposed?.lines === undefined
        ? proposed?.edit
        : `add ${it} to ${shownPath(configPath)} as ${FOUND_COLUMN_DOC_URL} ` +
            "says",
    ),
  );
}

function foundNotAddedReason(why: FoundNotAddedReason, it: string): string {
  switch (why.kind) {
    case "readsOtherwise":
      return (
        `With ${it} listed, the next run would read this file another way, ` +
        "which can change what matches."
      );
    case "unsettledDates":
      return unsettledLayoutText("It", why.dates);
    case "uncleanedLater":
      return (
        `With ${it} listed, a run would not clean ` +
        `${redactPrivateKeyMaterial(why.column)} if you later agree to match ` +
        "on all of it."
      );
  }
}

const unsettledLayoutText = (
  subject: string,
  dates: ReadonlyArray<UnsettledDates>,
): string =>
  `${subject} took the dates in ` +
  listedColumnNames(
    dates.map(({ column, readAs }) => `${column} to be ${readAs}`),
  ) +
  ", and they do not show that this is right.";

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

const blockNames = ({ add, entries }: ColumnSettingsAdded): string[] =>
  (["metadata", "standardization"] as const).filter(
    (block) => (add[block] ?? entries[block]) !== undefined,
  );

const foundColumnsText = (found: Standardization, they: string): string =>
  new Set(found.map(({ input }) => input)).size === 1
    ? `the column ${they} found by its name`
    : `the columns ${they} found by name`;

function savedText(
  { add, entries }: ColumnSettingsAdded,
  found: Standardization,
): string {
  const matchedOn = "the columns this run matched on";
  const used = "Later runs use what is saved.";
  if (entries.metadata !== undefined)
    return (
      foundColumnsText(found, "this run") +
      (add.standardization !== undefined
        ? ", and how it cleaned the columns it matched on"
        : entries.standardization !== undefined
          ? ", and how it cleaned what it read there"
          : "") +
      `. ${used}`
    );
  if (entries.standardization !== undefined)
    return (
      `${matchedOn}, and how it cleaned ` +
      `${foundColumnsText(found, "it")}. ${used}`
    );
  if (add.metadata === undefined)
    return (
      "how this run cleaned the columns it matched on. Later runs clean them " +
      "the same way."
    );
  return (
    matchedOn +
    (add.standardization === undefined ? "" : " and how it cleaned them") +
    ". Later runs use the same ones."
  );
}

/** Ends a warning that gives no lines, since the file has changed. */
const NEXT_RUN_TRIES_AGAIN = " The next run tries again.";

/** What a run that could not save the columns it found by name says: why, and,
 * unless the file has changed, the lines that add what it would have saved. */
function unsavedFoundText(
  configPath: string,
  { err, ...added }: ColumnSettingsAdded & { err: unknown },
  found: Standardization,
  fields: string,
): string {
  const unsaved =
    `This exchange is complete, but ${foundColumnsText(found, "it")}, ` +
    `${redactAndRenderWarning(fields)}, could not be saved`;
  const risk = "so a later run may choose other columns";
  const withReason =
    `${unsaved}, ${risk}: ` + sanitizeErrorForDisplay(withOwnPathMarked(err));
  if (err instanceof ConfigChangedError)
    return withReason + NEXT_RUN_TRIES_AGAIN;
  const unwritable = err instanceof ConfigWriteError;
  const { edit, lines } = addLinesEdit(
    added,
    configPath,
    writeFileOwnerOnly,
    unwritable ? "it" : undefined,
  );
  return (
    (unwritable
      ? `${unsaved} in ${redactAndRenderWarning(err.named)} (${err.code}), ` +
        `${risk}. To stop this warning, make the file and its folder ` +
        `writable, or, if you keep it read-only, ${edit}.`
      : `${withReason}\n` +
        `If what it would have saved is not there yet, ${edit}.`) +
    (lines === undefined ? "" : `\n${lines.text}`)
  );
}

/** What the run could not save, and how to stop the warning. */
function unsavedText(add: StatedColumnSettings, err: unknown): string {
  const blocks = blockNames({ add, entries: {} });
  const [what, later] =
    blocks.length !== 1
      ? ["the columns and the cleaning it used", "choose other columns"]
      : add.metadata !== undefined
        ? ["the columns it used", "choose other columns"]
        : ["how it cleaned its columns", "clean them another way"];
  if (!(err instanceof ConfigWriteError))
    return (
      `This exchange is complete, but ${what} could not be saved, so a later ` +
      `run may ${later}: ${sanitizeErrorForDisplay(withOwnPathMarked(err))}` +
      (err instanceof ConfigChangedError ? NEXT_RUN_TRIES_AGAIN : "")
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
