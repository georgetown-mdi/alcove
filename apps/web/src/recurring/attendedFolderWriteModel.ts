/**
 * What an attended run's surface says about the files it wrote into the
 * exchange's working folder: the results, the signed receipt, and the run's
 * record with its keys. The completion surface offers each of
 * them as a download either way, so a write that did not land states what
 * happened and points at the downloads rather than standing in for them. Files
 * the folder did not take also leave a note for a later visit, until they are
 * downloaded. No React, no I/O.
 */

import { RUN_FILE_KINDS } from "@psi/parkedResults";
import { STOPPED_DISCLOSURE_NOT_FILED } from "@psi/managed/managedFailureCopy";

import type {
  ParkedResultsFallback,
  RunFileKind,
  RunFilesNotDownloaded,
} from "@psi/parkedResults";
import type {
  ResultsDelivery,
  RunRecordFolderWrite,
} from "@psi/managed/managedWorkingDirectory";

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

function notWrittenSentence(
  file: string,
  delivery: FailedDelivery,
  folder: string,
): string {
  return `${file} not written to ${folder}: ${failureCause(delivery)}.`;
}

function recordSentence(record: RunRecordDelivery, folder: string): string {
  const files = "The run's record and its keys were";
  return record.kind === "written"
    ? `${files} written to ${folder}.`
    : `${files} not both written to ${folder}: ${failureCause(record)}.`;
}

/** The note for a completed attended run's folder writes: the name the results
 * have in the folder, each file the folder did not take, and, in one sentence
 * with no name, that it took the others. */
export function attendedFolderWriteNote(
  write: AttendedFolderWrite,
): AttendedFolderWriteNote {
  const folder = folderPhrase(write.directoryName);
  const { deliveries } = write;
  if (deliveries === undefined)
    return { message: `Writing this run's files to ${folder}.`, failed: false };
  const { results, receipt, record } = deliveries;
  const sentences: Array<string> = [];
  const folderNamedOnce = () =>
    sentences.length === 0 ? folder : "that folder";
  let failed: FailedDelivery | undefined;
  if (results?.kind === "written")
    sentences.push(
      `The results were also written to ${results.fileName} in ${folder}.`,
    );
  else if (results !== undefined) {
    failed = results;
    sentences.push(notWrittenSentence("The results were", results, folder));
  }
  if (receipt !== undefined && receipt.kind !== "written") {
    failed ??= receipt;
    sentences.push(
      notWrittenSentence("The signed receipt was", receipt, folderNamedOnce()),
    );
  }
  if (record !== undefined && record.kind !== "written") {
    failed ??= record;
    sentences.push(recordSentence(record, folderNamedOnce()));
  }
  if (receipt?.kind === "written" || record?.kind === "written")
    sentences.push(
      sentences.length === 0
        ? `This run's files were written to ${folder}.`
        : "This run's other files were written to that folder.",
    );
  if (failed !== undefined)
    sentences.push(
      `Download what is missing on this page, and ${folderRemedy(failed)}.`,
    );
  return { message: sentences.join(" "), failed: failed !== undefined };
}

/** The note a run leaves for a later visit while `missing`, the files that are
 * neither in the folder nor downloaded, names any. It holds nothing of them. */
export function runFilesNote(run: {
  runAt: string;
  stopped: boolean;
  fallback: ParkedResultsFallback | undefined;
  missing: ReadonlyArray<RunFileKind>;
}): RunFilesNotDownloaded | undefined {
  const { runAt, stopped, fallback, missing } = run;
  if (missing.length === 0) return undefined;
  return {
    kind: "files-not-downloaded",
    runAt,
    files: RUN_FILE_KINDS.filter((kind) => missing.includes(kind)),
    ...(fallback !== undefined ? { fallback } : {}),
    ...(stopped ? { stopped: true } : {}),
  };
}

/** Where a run's disclosure is shown whatever became of its record files. True
 * only of a run whose record the accounting took. */
export const ACCOUNTING_SHOWS_DISCLOSURE =
  "The accounting of disclosures shows what the run disclosed.";

/** What an attended run that stopped after it sent says where the accounting
 * refused its record: which files to keep, in the folder that took them or on
 * the page. */
export function stoppedRunNotFiledWarning(
  folderHolding: string | undefined,
): string {
  const files =
    folderHolding === undefined
      ? 'Download its record files under "Files from your runs" on this page, ' +
        "and keep them"
      : `Keep its record files, which are in ${folderPhrase(folderHolding)},`;
  return `${STOPPED_DISCLOSURE_NOT_FILED} ${files} if you keep an account of disclosures.`;
}

/** What the surface says about the record files of an attended run that stopped
 * after it sent: a notice where they are in the folder, and a warning where they
 * are not. `filed` is whether the accounting took the record; where it did not,
 * the run's own warning says so. */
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
