/**
 * What an attended run's surface says about the files it wrote into the
 * exchange's working folder: the results, the signed receipt, and the run's
 * record with its keys and agreed terms. The completion surface offers each of
 * them as a download either way, so a write that did not land states what
 * happened and points at the downloads rather than standing in for them. A run
 * that stopped after it sent has no downloads, and its notice says so. A run
 * whose page was left leaves an entry for the next visit instead. No React, no
 * I/O.
 */

import type {
  ResultsDelivery,
  RunRecordFolderWrite,
  RunResultsFolderWrite,
} from "@psi/managed/managedWorkingDirectory";
import type { RunFilesNotKept, RunRecordNotWritten } from "@psi/parkedResults";

/** How writing a run's record files into a held folder turned out. */
export type RunRecordDelivery = Exclude<
  RunRecordFolderWrite,
  { kind: "no-folder" }
>;

/** How an attended run's folder writes turned out: `results` absent where the
 * run left no results file, `receipt` where it signed none, `record` where it
 * built no record. */
export interface AttendedFolderDeliveries {
  results?: ResultsDelivery;
  receipt?: ResultsDelivery;
  record?: RunRecordDelivery;
}

/** An attended run's folder writes as the completion surface holds them: under
 * way while `deliveries` is absent, then how they turned out. `directoryName` is
 * the granted folder's own name, the leaf its handle reports. */
export interface AttendedFolderWrite {
  directoryName: string;
  deliveries?: AttendedFolderDeliveries;
}

/** The line shown beside the result download, and whether it reports a write
 * that did not land. */
export interface AttendedFolderWriteNote {
  message: string;
  failed: boolean;
}

/** Why a folder did not take a file. */
type FailedDelivery = Exclude<
  ResultsDelivery | RunRecordDelivery,
  { kind: "written" }
>;

function folderPhrase(directoryName: string): string {
  return `the folder you chose (${directoryName})`;
}

function failureCause(delivery: FailedDelivery): string {
  return delivery.kind === "ungranted"
    ? "this browser did not allow it"
    : "the write failed";
}

function folderRemedy(delivery: FailedDelivery): string {
  return delivery.kind === "ungranted"
    ? "choose the folder again so later runs can write there"
    : "check that the folder still exists and has room";
}

function fileSentence(
  file: string,
  delivery: ResultsDelivery,
  folder: string,
): string {
  return delivery.kind === "written"
    ? `${file} also written to ${delivery.fileName} in ${folder}.`
    : `${file} not written to ${folder}: ${failureCause(delivery)}.`;
}

function recordSentence(record: RunRecordDelivery, folder: string): string {
  const files = "The run's record, its keys, and the agreed terms were";
  return record.kind === "written"
    ? `${files} written to ${folder}.`
    : `${files} not all written to ${folder}: ${failureCause(record)}.`;
}

/** The note for a completed attended run's folder writes, in the words the
 * parked-results history uses for a scheduled run's (see
 * `parkedResultsModel.ts`). */
export function attendedFolderWriteNote(
  write: AttendedFolderWrite,
): AttendedFolderWriteNote {
  const folder = folderPhrase(write.directoryName);
  const { deliveries } = write;
  if (deliveries === undefined)
    return { message: `Writing this run's files to ${folder}.`, failed: false };
  const { results, receipt, record } = deliveries;
  const afterResults = results === undefined ? folder : "that folder";
  const afterReceipt = receipt === undefined ? afterResults : "that folder";
  const failed = [results, receipt, record].find(
    (delivery): delivery is FailedDelivery =>
      delivery !== undefined && delivery.kind !== "written",
  );
  return {
    message: [
      ...(results === undefined
        ? []
        : [fileSentence("The results were", results, folder)]),
      ...(receipt === undefined
        ? []
        : [fileSentence("The signed receipt was", receipt, afterResults)]),
      ...(record === undefined ? [] : [recordSentence(record, afterReceipt)]),
      ...(failed === undefined
        ? []
        : [
            `Download what is missing on this page, and ${folderRemedy(failed)}.`,
          ]),
    ].join(" "),
    failed: failed !== undefined,
  };
}

/** What an attended run wrote, or could not, once its page was left. */
export interface LeftPageRun {
  /** The instant the run's files are stamped with. */
  runAt: string;
  results?: RunResultsFolderWrite;
  receipt?: RunResultsFolderWrite;
  record?: RunRecordDelivery;
  /** Whether the run stopped after it sent, rather than completing. */
  stopped: boolean;
  /** Whether the accounting of disclosures refused the run's record. */
  disclosureNotFiled: boolean;
}

function notWritten<T extends { kind: string }>(
  write: T | undefined,
): write is Exclude<T, { kind: "written" }> {
  return write !== undefined && write.kind !== "written";
}

/** The one entry a run whose page was left leaves for the next visit, or
 * `undefined` where the folder took every file. It names the files that are
 * missing and holds nothing of them. */
export function leftPageEntry(
  run: LeftPageRun,
): RunRecordNotWritten | RunFilesNotKept | undefined {
  const { runAt, results, receipt, record } = run;
  const unfiled = run.disclosureNotFiled
    ? ({ disclosureNotFiled: true } as const)
    : {};
  const recordState = notWritten(record)
    ? { recordNotWritten: record.kind }
    : undefined;
  const missing = [results, receipt].find((write) => notWritten(write));
  if (missing !== undefined)
    return {
      kind: "files-not-kept",
      runAt,
      ...(missing.kind === "no-folder" ? {} : { fallback: missing.kind }),
      ...(notWritten(results) ? { resultsNotKept: true } : {}),
      ...(notWritten(receipt) ? { receiptNotKept: true } : {}),
      ...recordState,
      ...unfiled,
    };
  if (recordState === undefined) return undefined;
  return {
    kind: "record-not-written",
    runAt,
    ...recordState,
    ...unfiled,
    ...(run.stopped ? { stopped: true } : {}),
    attended: true,
  };
}

/** Where a run's disclosure is shown whatever became of its record files. True
 * only of a run whose record the accounting took. */
export const ACCOUNTING_SHOWS_DISCLOSURE =
  "The accounting of disclosures shows what the run disclosed.";

/** What the surface says about the record files of an attended run that stopped
 * after it sent: a notice where they are in the folder, and a warning where they
 * are not, since a stopped run offers no download of them. `filed` is whether the
 * accounting took the record; where it did not, the run's own warning says so. */
export function stoppedRunRecordNote(
  directoryName: string,
  record: RunRecordDelivery,
  filed: boolean,
): AttendedFolderWriteNote {
  const sentence = recordSentence(record, folderPhrase(directoryName));
  if (record.kind === "written") return { message: sentence, failed: false };
  const remedy = folderRemedy(record);
  return {
    message: [
      sentence,
      ...(filed ? [ACCOUNTING_SHOWS_DISCLOSURE] : []),
      `${remedy.charAt(0).toUpperCase()}${remedy.slice(1)}.`,
    ].join(" "),
    failed: true,
  };
}
