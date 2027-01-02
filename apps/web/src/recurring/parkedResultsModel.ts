/**
 * The pure derivation and copy behind what a scheduled run left for the
 * operator's next visit: one row per run, newest first, the statements the app
 * owes the operator about keeping row values at rest -- where they schedule,
 * where they collect, and where they clear what is kept -- and the warning a run
 * projecting a result larger than this browser keeps raises before it happens.
 * No React, no IndexedDB.
 *
 * Two partner-authored values are here. The partner's declared record count is
 * admitted only as a schema-bounded integer from the terms-exchange envelope and
 * rendered through @alcove/failure-causes's formatCount: the safety argument is
 * that bound, not an absence of partner input. A line on a run's columns can hold
 * a field name of the agreed terms, and is escaped for display. Everything else
 * a row states -- an instant, a count this browser produced, the name of a folder
 * the operator themselves chose, and fixed first-party copy -- needs no such
 * boundary. The results themselves are
 * never rendered -- they are handed to the operator as the file the run built, or
 * written to the folder they granted.
 */

import { NO_MATCH_ADVICE } from "@alcove/exchange/noMatchAdvice";
import { formatCount } from "@alcove/failure-causes/formatCount";

import {
  MAX_PARKED_RESULT_BYTES,
  projectedPairs,
  projectionOverParkedBound,
} from "@psi/resultSizeProjection";
import {
  PARKED_RESULTS_RETENTION_DAYS,
  parkedResultsExpiryMs,
} from "@psi/parkedResults";
import { byteSizeLabel, dateTimeLabel } from "@psi/formatting";
import { appendSanitizedRunWarning } from "@psi/runWarnings";

import { ACCOUNTING_SHOWS_DISCLOSURE } from "./attendedFolderWriteModel";

import type {
  KeptRecordFiles,
  ParkedResults,
  ParkedResultsEntry,
  ParkedResultsFallback,
  ParkedRunResults,
  RunFileKind,
  RunFilesNotDownloaded,
  RunFilesNotKept,
  RunReceiptDelivery,
  RunRecordNotWritten,
  RunRecordWritten,
  TooLargeRunResults,
  WrittenRunResults,
} from "@psi/parkedResults";
import type { PairTableFactors } from "@psi/resultSizeProjection";
import type { ParkedResultsRead } from "@psi/parkedResultsStore";

/** One parked run as the surface shows it: when it ran, what it left, and -- for
 * results that are still there -- the file to hand over. */
export interface ParkedResultsRow {
  /** The run instant, the key the row is rendered under. */
  runAt: string;
  /** The run instant phrased for display. */
  when: string;
  /** When these results stop being offered, phrased for display. */
  until: string;
  /** What this run left: the results themselves, or the state this browser
   * recorded in their place. */
  entry: ParkedResultsEntry;
  /** What the row says about the run, beside its date. */
  summary: string;
}

/** How long parked results stay, as the surfaces state it. */
const RETENTION_PHRASE = `${String(PARKED_RESULTS_RETENTION_DAYS)} days`;

/**
 * What the operator is told about parked results BEFORE they schedule anything,
 * shown with the cadence fields. It states the disclosure plainly -- row values
 * at rest, unencrypted, in reach of any script on this site and of whoever holds
 * the disk -- and how long they stay, because the schedule is the decision that
 * starts producing them and the section holding them is not shown at it.
 */
export const PARKED_RESULTS_SCHEDULE_NOTE =
  "When your folder does not take a scheduled run's results, or its record " +
  "and keys, this browser keeps those files for at least " +
  `${RETENTION_PHRASE}. They hold the matched rows and both parties' full ` +
  "terms, unencrypted: any script on this site, and anyone who can read this " +
  "disk, can read them.";

/** The title over {@link PARKED_RESULTS_SCHEDULE_NOTE}. */
export const PARKED_RESULTS_SCHEDULE_TITLE =
  "Where a scheduled run's files go when the folder cannot take them";

/** What the section holding parked results says about them: that they are
 * unencrypted, which this section states even with the schedule off, how long
 * they stay, and the control that removes them sooner. */
export const PARKED_RESULTS_RETENTION_NOTE =
  `Results and record files kept here are unencrypted. ` +
  `They stay at least ${RETENTION_PHRASE}, ` +
  `then go at your next visit or the next run that keeps results. Clear them ` +
  `to remove them now.`;

/** The empty state: no scheduled run has left anything here. Stated against the
 * schedule rather than as a bare blank, so an operator whose runs are not
 * producing results reads it as the fact it is. */
export const NO_PARKED_RESULTS_NOTE =
  "No scheduled run has left results here yet.";

/** The state a value this build cannot read presents as. It offers no recovery:
 * unlike an accounting of disclosures, there is no reading of these bytes the app
 * can vouch for, and nothing else holds what they were. It is also a standing
 * state rather than a passing one -- the parking write reads through the same
 * parse -- so it states what later runs can no longer leave here. The refused
 * value's shape is unknown, so it is not stated to hold results. The retention
 * arithmetic never runs over bytes the parse refuses, while the clear and the
 * exchange delete each remove the value without reading it, which is the way out
 * the statement offers (see {@link ../psi/parkedResultsStore.ts}). */
export const UNREADABLE_PARKED_RESULTS_NOTE =
  "Something is stored here for this exchange that this browser cannot read, " +
  "so it cannot tell you whether any results are in it. The retention that " +
  "would otherwise remove it does not apply, and while it is here a scheduled " +
  "run cannot leave its results, and no run can note here that its files were " +
  "lost - the runs themselves still complete and file their disclosures. " +
  "Clearing what is kept here removes it without reading it, as does removing " +
  "the exchange.";

/** The state a store that did not answer presents as, held apart from the empty
 * one: nothing is known about what is stored, so it may not read as "nothing is
 * here". Its documented cause is transient (another tab holding an older version
 * of the store open), so it names reading again rather than a page reload, which
 * would end a run in progress. */
export const UNAVAILABLE_PARKED_RESULTS_NOTE =
  "Whether an earlier run left results here could not be read from this " +
  "browser's storage. Nothing kept here has been changed or deleted. A tab " +
  "running an older version of this app can hold that storage for a while; " +
  "close any other tab this app is open in, then try again.";

/** How many rows a run's results hold, as a phrase to open a summary with, or
 * `undefined` where the run reported no count. */
export function matchedRecordPhrase(
  count: number | undefined,
): string | undefined {
  if (count === undefined) return undefined;
  return count === 1
    ? "1 matched record"
    : `${formatCount(count)} matched records`;
}

/** What a row says about a run whose results went into the granted folder: where
 * they are, so the operator can go and get them, and that this browser is not
 * holding a copy of them. */
function writtenSummary(entry: WrittenRunResults): string {
  const matched = matchedRecordPhrase(entry.matchedRecordCount);
  const written =
    matched === undefined
      ? "Results were written to"
      : `${matched}, written to`;
  return (
    `${written} ${entry.fileName} in the folder you chose ` +
    `(${entry.directoryName}). Nothing of them is kept in this browser.`
  );
}

/** What a row says about results kept in this browser, including the reason a
 * granted folder did not take them -- the operator is owed which of the two
 * happened, not a plain success. */
function parkedSummary(entry: ParkedRunResults): string {
  const matched = matchedRecordPhrase(entry.matchedRecordCount);
  const ready =
    matched === undefined
      ? "Results ready to download."
      : `${matched}, ready to download.`;
  if (entry.fallback === undefined) return ready;
  return entry.fallback === "ungranted"
    ? `${ready} The folder you chose could not be written to without asking ` +
        `you, so the results were kept here. Choose the folder again so later ` +
        `runs can write there.`
    : `${ready} Writing to the folder you chose failed, so the results were ` +
        `kept here instead. Check that the folder still exists and has room, ` +
        `or choose a different one.`;
}

/** How large a result this browser keeps, as the surfaces state it. */
const PARKED_SIZE_PHRASE = byteSizeLabel(MAX_PARKED_RESULT_BYTES);

/** What a row says to do about the folder that would have taken a result this
 * browser would not keep: which of the three folder outcomes reached the bound,
 * and the step that answers it. */
const TOO_LARGE_FOLDER_REMEDY: Record<ParkedResultsFallback | "none", string> =
  {
    none:
      "No folder is chosen for this exchange's results. Choose a folder, and " +
      "a run of any size writes them there instead.",
    ungranted:
      "The folder you chose could not be written to without asking you. " +
      "Choose it again so a run of any size writes there.",
    "write-failed":
      "Writing to the folder you chose failed. Check that it exists and has " +
      "room, or choose another, so a run of any size writes there.",
  };

/** What a run whose results are gone did all the same, which includes filing its
 * disclosure only where the accounting took it. */
function completedPhrase(entry: ParkedResultsEntry): string {
  return entry.disclosureNotFiled === true
    ? "completed"
    : "completed and filed its disclosure";
}

/** What a row says about a run whose results were larger than this browser keeps:
 * what they weighed against the bound, that none of them are here and none were
 * shortened to fit, and what to do about the folder that takes a result this
 * size. */
function tooLargeSummary(entry: TooLargeRunResults): string {
  const matched = matchedRecordPhrase(entry.matchedRecordCount);
  const size = byteSizeLabel(entry.resultBytes);
  const opening =
    matched === undefined
      ? `This run's results were ${size}`
      : `${matched}, ${size} of results`;
  return (
    `${opening} - more than the ${PARKED_SIZE_PHRASE} this browser keeps, so ` +
    `none were kept or cut down to fit. The run ${completedPhrase(entry)}. ` +
    TOO_LARGE_FOLDER_REMEDY[entry.fallback ?? "none"]
  );
}

/** What a row says about a run that wrote its results to the granted folder, one
 * that left them here, one this browser would not store them for, or one whose
 * results were larger than it keeps. Each state names the run's own standing --
 * it completed, and filed its disclosure where it did -- so none is read as a
 * failed run. */
function resultsSummary(entry: ParkedResultsEntry): string {
  switch (entry.kind) {
    case "storage-refused":
      return (
        (entry.receiptNotKept === true
          ? "This browser would not store this run's results or its signed " +
            "receipt, so they are gone. "
          : "This browser would not store this run's results, so they are " +
            "gone. ") + `The run itself ${completedPhrase(entry)}.`
      );
    case "too-large":
      return tooLargeSummary(entry);
    case "written":
      return writtenSummary(entry);
    case "results":
      return parkedSummary(entry);
    case "receipt":
    case "column-notes":
      return NO_RESULTS_FILE;
    case "record-not-written":
      return recordOnlySummary(entry);
    case "files-not-kept":
      return filesNotKeptSummary(entry);
    case "files-not-downloaded":
      return filesNotDownloadedSummary(entry);
  }
}

const NO_RESULTS_FILE = "This run left no results file for you.";

const LEFT_BEFORE_WRITTEN =
  "You started this run and left its page before its files were written.";

/** What a row says about a run that left nothing but the state of its record. */
function recordOnlySummary(entry: RunRecordNotWritten): string {
  if (entry.attended === true)
    return entry.stopped === true
      ? "You started this run and left its page. It sent your columns and " +
          "then stopped."
      : LEFT_BEFORE_WRITTEN;
  return entry.stopped === true ? SENT_THEN_STOPPED : NO_RESULTS_FILE;
}

const SENT_THEN_STOPPED = "This run sent your columns and then stopped.";

/** The step that answers a folder that did not take a run's record. */
const RECORD_FOLDER_REMEDY: Record<ParkedResultsFallback, string> = {
  ungranted: "Choose the folder again so later runs can write there.",
  "write-failed":
    "Check that the folder still exists and has room, or choose a different " +
    "one.",
};

const RUN_FILE_NAMES: Record<RunFileKind, string> = {
  result: "results",
  record: "record",
  keys: "verification keys",
  receipt: "signed receipt",
};

/** What the page says beside the files this window holds of a run, or
 * `undefined` where the run completed and had no folder. */
export function heldRunNote(run: {
  stopped: boolean;
  fallback: ParkedResultsFallback | undefined;
}): string | undefined {
  const { stopped, fallback } = run;
  const said = [
    ...(stopped ? [SENT_THEN_STOPPED] : []),
    ...(fallback === undefined
      ? []
      : [`Not written to your folder. ${RECORD_FOLDER_REMEDY[fallback]}`]),
  ];
  return said.length === 0 ? undefined : said.join(" ");
}

/** What a row says about a run whose files only the window that ran it holds:
 * which files, where they are, and what to do about a folder that did not take
 * them. */
function filesNotDownloadedSummary(entry: RunFilesNotDownloaded): string {
  const { files, fallback } = entry;
  const named = new Intl.ListFormat("en", { type: "conjunction" }).format(
    files.map((kind) => RUN_FILE_NAMES[kind]),
  );
  const one =
    files.length === 1 && (files[0] === "record" || files[0] === "receipt");
  return [
    ...(entry.stopped === true ? [SENT_THEN_STOPPED] : []),
    `Not downloaded: ${named}.`,
    `${one ? "It was" : "They were"} kept only in the window that ran the exchange.`,
    `If it is closed, ${one ? "the file is" : "they are"} gone.`,
    ...(fallback === undefined ? [] : [RECORD_FOLDER_REMEDY[fallback]]),
  ].join(" ");
}

/** `read` without the notes of the runs at `runInstants`, whose files this
 * window still offers. */
export function withoutNotesOfRuns(
  read: ParkedResultsRead | undefined,
  runInstants: ReadonlyArray<string>,
): ParkedResultsRead | undefined {
  if (read?.kind !== "parked") return read;
  const entries = read.results.entries.filter(
    (entry) =>
      entry.kind !== "files-not-downloaded" ||
      !runInstants.includes(entry.runAt),
  );
  return entries.length === 0
    ? { kind: "none" }
    : { kind: "parked", results: { ...read.results, entries } };
}

/** What a row says about a completed run whose page was left and whose files
 * nothing kept: which files, why, and what to do. */
function filesNotKeptSummary(entry: RunFilesNotKept): string {
  const { fallback, resultsNotKept, receiptNotKept } = entry;
  const files = [
    ...(resultsNotKept === true ? ["results"] : []),
    ...(receiptNotKept === true ? ["signed receipt"] : []),
  ].join(" and ");
  const lost =
    fallback === undefined
      ? "its files were not kept: this browser has no folder for this exchange"
      : `its ${files} ${resultsNotKept === true ? "were" : "was"} not kept: ` +
        (fallback === "ungranted"
          ? "this browser did not allow writing to the folder you chose"
          : "writing to the folder you chose failed");
  return [
    fallback === undefined
      ? "You started this run and left its page before downloading its files."
      : LEFT_BEFORE_WRITTEN,
    `The run completed, but ${lost}.`,
    ...(resultsNotKept === true
      ? [
          "If you have no copy of the results, run the exchange again with " +
            "your partner.",
        ]
      : []),
    fallback === undefined
      ? "Next time, keep the page open until you have downloaded the files."
      : RECORD_FOLDER_REMEDY[fallback],
  ].join(" ");
}

/** The run's record files this entry holds, where it holds them. */
export function keptRecordFiles(
  entry: ParkedResultsEntry,
): KeptRecordFiles | undefined {
  return "recordFiles" in entry ? entry.recordFiles : undefined;
}

/** What a row says about a run whose record the folder did not take whole: where
 * its files are kept, or else what that costs, for a run whose
 * record could be checked at all, and where else the disclosure is shown, where
 * the accounting took it; and the remedy, unless the results met the same folder
 * outcome and the row already states it. The keys are written first, so a write
 * that failed can have left them in the folder. */
function recordNotWrittenSummary(
  entry: ParkedResultsEntry,
  cause: ParkedResultsFallback,
): string {
  const stopped = entry.kind === "record-not-written" && entry.stopped === true;
  const remedyStated = "fallback" in entry && entry.fallback === cause;
  const kept = keptRecordFiles(entry) !== undefined;
  const consequence = kept
    ? entry.kind === "written"
      ? ", so both were kept in this browser, ready to download."
      : ", so they were kept here too."
    : stopped
      ? "."
      : ", so you may be unable to check this run later.";
  return [
    "Its record and the record's keys were not both written to the folder " +
      `you chose${consequence}`,
    ...(kept && cause === "write-failed"
      ? ["The folder may hold a copy of the keys."]
      : []),
    ...(kept || entry.disclosureNotFiled === true
      ? []
      : [ACCOUNTING_SHOWS_DISCLOSURE]),
    ...(remedyStated ? [] : [RECORD_FOLDER_REMEDY[cause]]),
  ].join(" ");
}

/** What a row says about the run's signed receipt: where it was written, or
 * that it is here to download. */
function receiptSummary(receipt: RunReceiptDelivery): string {
  return receipt.kind === "written"
    ? `Its signed receipt was written to ${receipt.fileName} in the folder ` +
        `you chose (${receipt.directoryName}).`
    : "Its signed receipt is ready to download.";
}

/** Where the run's record is, for a row whose results the folder refused. */
function recordWrittenSummary({
  fileName,
  directoryName,
}: RunRecordWritten): string {
  return (
    `Its record was written to ${fileName} in the folder you chose ` +
    `(${directoryName}), with the record's keys.`
  );
}

/** A line on a run's columns, which is kept raw, escaped once for display as a
 * run's page escapes it. */
const columnNoteText = (note: string): string =>
  appendSanitizedRunWarning([], note).join("");

/** What a row says about a run: its results, what to check where nothing
 * matched, its signed receipt where the run signed one, where its record
 * is, or that the folder did not take it, and what it saved of its columns. */
function rowSummary(entry: ParkedResultsEntry): string {
  const receipt = "receipt" in entry ? entry.receipt : undefined;
  return [
    resultsSummary(entry),
    ...("matchedRecordCount" in entry && entry.matchedRecordCount === 0
      ? [NO_MATCH_ADVICE]
      : []),
    ...(receipt === undefined ? [] : [receiptSummary(receipt)]),
    ...("recordWritten" in entry && entry.recordWritten !== undefined
      ? [recordWrittenSummary(entry.recordWritten)]
      : []),
    ...(entry.recordNotWritten === undefined
      ? []
      : [recordNotWrittenSummary(entry, entry.recordNotWritten)]),
    ...(entry.columnNotes ?? []).map(columnNoteText),
  ].join(" ");
}

/** The declared counts the most recent run that reported any left here, or
 * `undefined` where no entry holds a pair-table product -- no run has left
 * anything, or every cardinality the runs resolved to bounds its table by a
 * single record count. */
function latestPairTableFactors(
  results: ParkedResults,
): PairTableFactors | undefined {
  for (let index = results.entries.length - 1; index >= 0; index -= 1) {
    const factors = results.entries[index].pairTableFactors;
    if (factors !== undefined) return factors;
  }
  return undefined;
}

/**
 * What the operator is told where a further run on the terms the last one
 * declared projects a result larger than this browser keeps, or `undefined` where
 * it does not: the figures behind the projection and what would become of such a
 * result.
 *
 * Shown in the run schedule section, before the run it speaks about, and only
 * where a folder is granted: a scheduled run lands its result in this browser
 * only when it cannot write to that folder, and with no folder no run happens
 * with nobody present. The projection is the worst case (see
 * {@link ../psi/resultSizeProjection.ts}): it reaches the bound while a
 * narrower result of the same pair count still fits, so it warns rather than
 * predicts.
 */
export function projectedResultSizeWarning(
  results: ParkedResults | undefined,
  folderGranted: boolean,
): string | undefined {
  if (results === undefined || !folderGranted) return undefined;
  const factors = latestPairTableFactors(results);
  if (factors === undefined || !projectionOverParkedBound(factors))
    return undefined;
  return (
    `A run on these terms could match up to ` +
    `${formatCount(projectedPairs(factors))} rows ` +
    `(${formatCount(factors.local)} of your records against ` +
    `${formatCount(factors.partner)} of your partner's). If a run with ` +
    `nobody present cannot write to your folder, its result is kept in this ` +
    `browser instead, which keeps at most ${PARKED_SIZE_PHRASE}, so that run ` +
    `might leave nothing here.`
  );
}

/** What the download names a record an earlier version wrote, which holds no
 * terms. */
export const KEPT_EARLIER_RECORD_LABEL = "Download record";

/** What the download names the agreed-terms file kept beside a record an
 * earlier version wrote. */
export const KEPT_TERMS_FILE_LABEL =
  "Download agreed terms (holds your partner's linkage terms)";

/** What is said of such a record, under what the page says of every other. */
export const KEPT_TERMS_FILE_NOTE =
  "A record with agreed terms offered beside it is from an earlier version of " +
  "Alcove and does not hold the terms. Load its agreed terms on the Verify " +
  "page too. For alcove record verify, keep them in the same folder as the " +
  "record.";

/** What the control that clears what this browser kept says it does, shown beside
 * it. It says everything goes, because a note of a result written to the
 * granted folder goes with the rows it is not holding. */
export const CLEAR_PARKED_RESULTS_NOTE =
  "This clears everything earlier runs left here, including results, signed " +
  "receipts, and record files kept in this browser. " +
  "Files in your folder and the accounting of disclosures stay. It cannot be " +
  "undone.";

/** What the clear's confirm adds while this window holds a file that was not
 * downloaded. */
export const CLEAR_HELD_FILES_NOTE = "Files not yet downloaded go too.";

/** The signed receipt this entry holds, where it holds one. */
export function keptReceipt(
  entry: ParkedResultsEntry,
): Extract<RunReceiptDelivery, { kind: "kept" }> | undefined {
  return "receipt" in entry && entry.receipt?.kind === "kept"
    ? entry.receipt
    : undefined;
}

/** Whether the entry holds a file to download. */
function holdsFile(entry: ParkedResultsEntry): boolean {
  return (
    entry.kind === "results" ||
    keptRecordFiles(entry) !== undefined ||
    keptReceipt(entry) !== undefined
  );
}

/** What an exchange's row in the list adds to its status where a run left files
 * here to download, or `undefined` where none did. */
export function keptFilesClause(read: ParkedResultsRead): string | undefined {
  const entries = read.kind === "parked" ? read.results.entries : [];
  if (entries.some(({ kind }) => kind === "results"))
    return "results are kept on the exchange's page";
  return entries.some(holdsFile)
    ? "files from a run are kept on the exchange's page"
    : undefined;
}

/** The rows of `read` by where the exchange's page shows them: those with a file
 * to download at its top, the rest in the section of earlier runs. */
export function parkedRowPlaces(read: ParkedResultsRead | undefined): {
  kept: ReadonlyArray<ParkedResultsRow>;
  earlier: ReadonlyArray<ParkedResultsRow>;
} {
  const rows = read?.kind === "parked" ? parkedResultsRows(read.results) : [];
  return {
    kept: rows.filter(({ entry }) => holdsFile(entry)),
    earlier: rows.filter(({ entry }) => !holdsFile(entry)),
  };
}

/** What the section of earlier runs says of the runs shown at the top. */
export const KEPT_FILES_ABOVE_NOTE =
  'Download the files kept here under "Files from your runs" at the top of ' +
  "this page.";

/**
 * The parked runs as rows, newest run first -- the order a returning operator
 * reads, where the most recent run is the one they came for.
 *
 * The retention is displayed from each entry's own run instant through the same
 * arithmetic the store enforces, so the date a row shows is the date its results
 * go.
 */
export function parkedResultsRows(
  results: ParkedResults,
): ReadonlyArray<ParkedResultsRow> {
  return [...results.entries]
    .map((entry) => ({
      runAt: entry.runAt,
      when: dateTimeLabel(new Date(entry.runAt)),
      until: dateTimeLabel(new Date(parkedResultsExpiryMs(entry))),
      entry,
      summary: rowSummary(entry),
    }))
    .reverse();
}
