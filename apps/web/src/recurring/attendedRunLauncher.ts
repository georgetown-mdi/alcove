/**
 * A run of a saved exchange a person starts: it conducts the run through the
 * browser driver and reports what happens to the window's store
 * (`./attendedRuns.ts`), which the pages read. Nothing here belongs to a page, so
 * the run goes on whichever page is open. Only a stop
 * ({@link stopAttendedRun}), the exchange's removal and the window's end cut it
 * short (docs/spec/MANAGED_EXCHANGE_RUNS.md, "An attended run belongs to its
 * window").
 */

import { getLogger } from "@alcove/untrusted-text/logger";

import {
  STOPPED_DISCLOSURE_NOT_FILED_WARNING,
  runManagedExchangeInBrowser,
} from "@psi/managed/managedRunDriver";
import {
  matchingKeyTurnedOffBy,
  matchingKeyTurnedOffByWrite,
} from "@psi/managed/managedRecordTerms";
import {
  runFilesStamp,
  storedWorkingDirectoryUsable,
  unallocatedResultsMessage,
  writeRunReceiptToWorkingFolder,
  writeRunRecordToWorkingFolder,
  writeRunResultsToWorkingFolder,
} from "@psi/managed/managedWorkingDirectory";
import { ManagedExchangeHeldError } from "@psi/managed/managedExchangeRun";
import { getManagedExchange } from "@psi/managed/managedExchangeStore";
import { getManagedLocalState } from "@psi/managed/managedLocalState";
import { managedRunHold } from "@psi/managed/managedRunHold";
import { managedRunTermsChanged } from "@psi/managed/managedTermsDecision";
import { readDisclosureAccounting } from "@psi/disclosureAccountingStore";
import { runnableManagedExchange } from "@psi/managed/managedExchangeRecord";
import { whenDiagnostic } from "@utils/diagnostics";

import { appendSanitizedRunWarning } from "@psi/runWarnings";
import { failedRunRecordOffer } from "@psi/runOutputs";
import { runResultsFileName } from "@psi/parkedResults";

import {
  ManagedTermsChangeTakenOnError,
  managedTermsChangeWrite,
  termsChangeAnswered,
} from "@psi/managed/managedTermsProposal";

import { askAboutServerKey, askAboutTermsChange } from "./managedRunQuestions";
import { attendedRun, beginAttendedRun } from "./attendedRuns";
import {
  classifyManagedRunFailure,
  managedRunSettingsStop,
  stoppedRunFailure,
  termsChangeTakenOnFailure,
} from "./managedRunLaunchModel";
import {
  stoppedRunNotFiledWarning,
  stoppedRunRecordNote,
} from "./attendedFolderWriteModel";
import { lastRunPartnerName } from "./managedDetailModel";
import { managedRunInProgress } from "./managedRunModel";

import type { AttendedRun, RunFile } from "./attendedRuns";
import type {
  RunRecordFolderWrite,
  RunResultsFolderWrite,
} from "@psi/managed/managedWorkingDirectory";
import type { AttendedFolderDeliveries } from "./attendedFolderWriteModel";
import type { BuiltExchangeRecord } from "@alcove/records/exchangeRecord";
import type { GivenSftpSignIn } from "@psi/managed/managedSftpRun";
import type { ManagedInputSource } from "@psi/managed/managedInputHandle";
import type { RecordDownloads } from "@psi/exchangeLifecycle";
import type { RunFileKind } from "@psi/parkedResults";
import type { RunOutputs } from "@psi/runOutputs";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

const log = getLogger("attendedRunLauncher");

/** What the operator gave an SFTP run to sign in with. */
export interface AttendedSftpSignIn extends Omit<
  GivenSftpSignIn,
  "onAccepted"
> {
  /** Saves it in this browser once the server has accepted it, where that was
   * chosen, and resolves to why it was not saved. The page that gave it may be
   * gone by then, so the run keeps the answer. */
  save?: () => Promise<string | undefined>;
}

/** What a page starts a run with. */
export interface AttendedRunStart {
  /** The record as the page holds it, which stands in where the store's own
   * cannot be read. */
  record: RunnableManagedExchangeRecord;
  source: ManagedInputSource;
  sftpSignIn?: AttendedSftpSignIn;
}

/** Start a run, unless one this window started of the same exchange is in
 * progress. */
export function launchAttendedRun(start: AttendedRunStart): void {
  const shown = attendedRun(start.record.id);
  if (shown !== undefined && managedRunInProgress(shown.state)) return;
  void conduct(start, beginAttendedRun(start.record.id));
}

async function conduct(
  { record, source, sftpSignIn }: AttendedRunStart,
  attended: AttendedRun,
): Promise<void> {
  const { dispatch } = attended;
  // This run's phase boundary, read by the failure classification below: a state
  // whose copy says nothing left this device is only accurate before it, and the
  // record's own bookkeeping cannot stand in (its write is best-effort, and the
  // fallback path below classifies against a pre-run record).
  let dataExchangeStarted = false;
  // The record the store holds at this launch, read before the run so this
  // run's own bookkeeping stamp cannot be in it. A rejected read, or one that
  // finds no record, leaves the page's held record standing in for this run.
  let launched: RunnableManagedExchangeRecord = record;
  // `refused` once the accounting would not take the record of a run that
  // stopped: said when the folder has answered, since which files to keep is
  // where they are.
  const disclosed: {
    audit?: BuiltExchangeRecord;
    filed?: boolean;
    refused?: boolean;
  } = {};
  // Every run that disclosed leaves its record in the folder, or in this
  // window where the folder did not take it.
  const writeRecord = async (): Promise<AttendedFolderDeliveries["record"]> => {
    if (disclosed.audit === undefined) return undefined;
    const write = await writeRunRecordToWorkingFolder(
      launched,
      disclosed.audit,
    );
    return delivered(attended, ["record", "keys"], write);
  };
  try {
    const reread = await getManagedExchange(record.id).catch(() => undefined);
    // A re-read holding no secret is not this run's to act on: the
    // page's own record stands in, and the run's own gates decide.
    launched =
      reread !== undefined && runnableManagedExchange(reread) ? reread : record;
    // What a question about this run calls an exchange with no label.
    const asked = {
      label: launched.label,
      partnerName:
        launched.label === ""
          ? lastRunPartnerName(await readDisclosureAccounting(launched.id))
          : undefined,
    };
    attended.signal.throwIfAborted();
    if (managedRunHold(launched) !== undefined) {
      attended.recordRead({ type: "record-adopted", record: launched });
      return;
    }
    // The blob behind each URL, so the folder write takes the same bytes the
    // download offers rather than reading them back out of a URL.
    const created = new Map<string, Blob>();
    const result = await runManagedExchangeInBrowser({
      record: launched,
      source,
      signal: attended.signal,
      urls: {
        create: (blob) => {
          const url = window.URL.createObjectURL(blob);
          created.set(url, blob);
          return url;
        },
        revoke: (url) => {
          window.URL.revokeObjectURL(url);
          created.delete(url);
        },
      },
      // Attended: fail fast when a run is already in progress elsewhere,
      // surfacing the benign "already running" state rather than waiting.
      options: {
        lock: { ifAvailable: true },
        onDataExchangeStart: () => {
          dataExchangeStarted = true;
          dispatch({ type: "data-exchange-started" });
        },
      },
      onWarning: (message) => {
        if (message === STOPPED_DISCLOSURE_NOT_FILED_WARNING) {
          disclosed.refused = true;
          return;
        }
        const [escapedWarning] = appendSanitizedRunWarning([], message);
        dispatch({ type: "warning-raised", escapedWarning });
      },
      onWarningWithdrawn: (message) =>
        dispatch({ type: "warning-withdrawn", message }),
      onNotice: (message) => {
        const [escapedNotice] = appendSanitizedRunWarning([], message);
        dispatch({ type: "notice-raised", escapedNotice });
      },
      onDisclosureRecord: (audit, filed) => {
        disclosed.audit = audit;
        disclosed.filed = filed;
      },
      onExchangeEnded: attended.exchangeEnded,
      onPartnerReached: () => dispatch({ type: "partner-reached" }),
      onResolvedMatching: (resolved) =>
        dispatch({ type: "matching-resolved", matching: resolved }),
      onServerRefusalWait: (wait) =>
        dispatch({ type: "server-refusal-wait", wait }),
      confirmPresentedKey: askAboutServerKey(
        asked,
        attended.questionsWithdrawn,
      ),
      // Asked in a dialog while the partner's run waits at the terms exchange.
      decideTermsChange: (change, weighed, kept, input) =>
        askAboutTermsChange(
          asked,
          {
            change,
            weighed,
            continuesAs:
              weighed === undefined && input !== undefined
                ? managedRunTermsChanged(input, change)
                : undefined,
            kept,
            matchingKeyTurnedOff: matchingKeyTurnedOffByWrite(
              launched,
              managedTermsChangeWrite(change),
            ),
          },
          attended.questionsWithdrawn,
        ),
      ...(sftpSignIn !== undefined && {
        sftpSignIn: givenToRun(sftpSignIn, dispatch),
      }),
    });
    attended.exchangeEnded();
    const directory = launched.workingDirectoryHandle;
    const folderHeld =
      directory !== undefined && storedWorkingDirectoryUsable(directory);
    const csv =
      result.exchange.kind === "matched"
        ? created.get(result.exchange.resultsUrl)
        : undefined;
    const receipt =
      result.exchange.receipt === undefined
        ? undefined
        : created.get(result.exchange.receipt.receiptUrl);
    if (folderHeld && result.exchange.kind === "matched" && csv === undefined)
      log.error(
        unallocatedResultsMessage(
          `managed exchange ${launched.id}`,
          "no results were written to the working folder",
        ),
      );
    const stampedAt = runFilesStamp(disclosed.audit, result.lastRun.at);
    attended.hold({
      runAt: stampedAt,
      stopped: false,
      files: completedRunFiles(
        result.exchange,
        runResultsFileName(launched.label, stampedAt),
      ),
      toFolder: folderHeld
        ? [
            ...(csv === undefined ? [] : (["result"] as const)),
            ...(disclosed.audit === undefined ? [] : RECORD_KINDS),
            ...(receipt === undefined ? [] : (["receipt"] as const)),
          ]
        : [],
      onScreen: true,
    });
    dispatch({
      type: "run-completed",
      outputs: result.exchange,
      finishedAt: new Date(),
      unsavedReason: result.lastRunSaved
        ? undefined
        : result.lastRunNotSavedReason,
    });
    if (!folderHeld) return;
    if (
      csv === undefined &&
      receipt === undefined &&
      disclosed.audit === undefined
    )
      return;
    dispatch({ type: "folder-write-started", directoryName: directory.name });
    // The results go last: their outcome is the one the run's note states.
    const recordWrite = await writeRecord();
    const receiptWrite =
      receipt &&
      delivered(
        attended,
        ["receipt"],
        await writeRunReceiptToWorkingFolder(launched, stampedAt, receipt),
      );
    const resultsWrite =
      csv &&
      delivered(
        attended,
        ["result"],
        await writeRunResultsToWorkingFolder(launched, stampedAt, csv),
      );
    const deliveries: AttendedFolderDeliveries = {
      ...(resultsWrite !== undefined ? { results: resultsWrite } : {}),
      ...(receiptWrite !== undefined ? { receipt: receiptWrite } : {}),
      ...(recordWrite !== undefined ? { record: recordWrite } : {}),
    };
    if (Object.keys(deliveries).length === 0) {
      dispatch({ type: "folder-write-skipped" });
      return;
    }
    dispatch({
      type: "folder-write-finished",
      write: { directoryName: directory.name, deliveries },
    });
  } catch (error) {
    attended.exchangeEnded();
    const { audit } = disclosed;
    if (audit !== undefined) {
      const { downloads } = failedRunRecordOffer(audit, {
        create: (blob) => window.URL.createObjectURL(blob),
        revoke: (url) => window.URL.revokeObjectURL(url),
      });
      attended.hold({
        runAt: audit.record.createdAt,
        stopped: audit.record.outcome !== "completed",
        files: recordRunFiles(downloads),
        toFolder: storedWorkingDirectoryUsable(launched.workingDirectoryHandle)
          ? RECORD_KINDS
          : [],
        onScreen: false,
      });
    }
    const recordWrite = await writeRecord();
    const directoryName = launched.workingDirectoryHandle?.name ?? "";
    const inFolder = recordWrite?.kind === "written";
    if (disclosed.refused === true) {
      const [escapedWarning] = appendSanitizedRunWarning(
        [],
        audit === undefined
          ? STOPPED_DISCLOSURE_NOT_FILED_WARNING
          : stoppedRunNotFiledWarning(inFolder ? directoryName : undefined),
      );
      dispatch({ type: "warning-raised", escapedWarning });
    }
    if (
      recordWrite !== undefined &&
      !(disclosed.refused === true && inFolder)
    ) {
      const note = stoppedRunRecordNote(
        directoryName,
        recordWrite,
        disclosed.filed === true,
      );
      const [escaped] = appendSanitizedRunWarning([], note.message);
      dispatch(
        note.failed
          ? { type: "warning-raised", escapedWarning: escaped }
          : { type: "notice-raised", escapedNotice: escaped },
      );
    }
    // A stop after the person's own answer leaves the run a refused terms
    // change, as its record says.
    const stopped = attended.signal.aborted && !termsChangeAnswered(error);
    // The raw error can embed partner-/server-controlled bytes and displays as an
    // internal message, so it stays in the dev-gated console; the surface shows
    // the classified copy, and the escaped error where the state's placement
    // shows one (`managedRunLaunchModel`).
    if (!stopped) whenDiagnostic(() => console.error(error));
    // The tier is derived from the record's OWN bookkeeping, which the run path
    // just stamped (the auth/transport/storage/input/cancelled
    // failureKind), so the record and its import marker are reloaded before
    // classifying -- an unattended run's failure would show through the same
    // tiers at the next visit. A corrupted record or sibling entry makes the
    // reload reject (a ZodError); rather than skip the failure entirely
    // (spinner clears, no error UI, unhandled rejection), fall back to the
    // launch reading and no sibling state, so the original error still shows
    // through the generic tier.
    //
    // The classification also gets the record as the store held it at this
    // launch, read before the run so this run's own stamp is not in it. A
    // no-show's stamp replaces `lastRun` and has no failureKind, so the
    // reloaded record alone cannot say whether a standing desync signal was
    // there to outrank the benign no-show reading.
    const reading = await Promise.all([
      getManagedExchange(record.id),
      getManagedLocalState(record.id),
    ]).catch(() => {
      whenDiagnostic(() => console.error("managed run failure reload failed"));
      return undefined;
    });
    const [reloaded, local] = reading ?? [undefined, undefined];
    // The exchange was removed in another window. An open page then says that it
    // is not found, and no page is left that would show a failure.
    if (reading !== undefined && reloaded === undefined) {
      attended.recordRead({ type: "record-read-requested" });
      return;
    }
    if (local !== undefined || reloaded !== undefined)
      attended.recordRead({ type: "local-state-reloaded", localState: local });
    // The controls a stored refusal offers read the page's record, so it
    // takes the reload the failure is classified against.
    if (reloaded !== undefined && runnableManagedExchange(reloaded))
      attended.recordRead({ type: "record-adopted", record: reloaded });
    if (error instanceof ManagedTermsChangeTakenOnError) {
      attended.recordRead({ type: "record-read-requested" });
      dispatch({
        type: "run-failed",
        failure: {
          alert: termsChangeTakenOnFailure(
            reloaded === undefined
              ? undefined
              : matchingKeyTurnedOffBy(
                  launched.exchangeFile,
                  reloaded.exchangeFile,
                ),
          ),
          runNumber: attended.key,
        },
      });
      return;
    }
    // The adopted record shows the hold itself, so no failure is shown.
    if (error instanceof ManagedExchangeHeldError && reloaded !== undefined)
      return;
    dispatch({
      type: "run-failed",
      failure: stopped
        ? {
            alert: stoppedRunFailure(dataExchangeStarted, error),
            runNumber: attended.key,
          }
        : {
            alert: classifyManagedRunFailure(
              error,
              { atLaunch: launched, afterRun: reloaded ?? launched },
              local,
              Date.now(),
              dataExchangeStarted,
            ),
            settingsStop: managedRunSettingsStop(error, dataExchangeStarted),
            runNumber: attended.key,
          },
    });
  } finally {
    attended.end();
  }
}

/** `signIn` as the run takes it, with the end of its save told to the run's
 * state. */
function givenToRun(
  { save, ...given }: AttendedSftpSignIn,
  dispatch: AttendedRun["dispatch"],
): GivenSftpSignIn {
  if (save === undefined) return given;
  return {
    ...given,
    onAccepted: () =>
      void save().then((notSaved) =>
        dispatch({ type: "sign-in-save-settled", notSaved }),
      ),
  };
}

const RECORD_KINDS = ["record", "keys"] as const;

/** A run's record and its keys as files to hold. */
function recordRunFiles(record: RecordDownloads): Array<RunFile> {
  return [
    { kind: "record", fileName: record.recordFileName, url: record.recordUrl },
    { kind: "keys", fileName: record.keysFileName, url: record.keysUrl },
  ];
}

/** Every file of a completed run, the results under `resultsFileName`. */
function completedRunFiles(
  outputs: RunOutputs,
  resultsFileName: string,
): Array<RunFile> {
  const { record, receipt } = outputs;
  return [
    ...(outputs.kind === "matched"
      ? [
          {
            kind: "result" as const,
            fileName: resultsFileName,
            url: outputs.resultsUrl,
          },
        ]
      : []),
    ...(record === undefined ? [] : recordRunFiles(record)),
    ...(receipt === undefined
      ? []
      : [
          {
            kind: "receipt" as const,
            fileName: receipt.receiptFileName,
            url: receipt.receiptUrl,
          },
        ]),
  ];
}

/** Tell the window's store what the folder did with `kinds`, and hand back
 * `write` where there was a folder. */
function delivered<T extends RunResultsFolderWrite | RunRecordFolderWrite>(
  attended: AttendedRun,
  kinds: ReadonlyArray<RunFileKind>,
  write: T,
): Exclude<T, { kind: "no-folder" }> | undefined {
  if (write.kind === "written") attended.folderTook(kinds);
  else
    attended.folderRefused(
      kinds,
      write.kind === "no-folder" ? undefined : write.kind,
    );
  if (write.kind === "write-failed")
    whenDiagnostic(() => console.error(write.error));
  return write.kind === "no-folder"
    ? undefined
    : (write as Exclude<T, { kind: "no-folder" }>);
}
