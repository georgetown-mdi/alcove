/**
 * The browser half of the unattended runner: it builds the platform boundary the
 * pure tick in {@link ./managedScheduleRunner.ts} decides on -- the store reads
 * and the conditioned schedule write, the clock, an abort-aware delay, and the
 * run itself -- and wakes the tick on an interval for as long as the runtime
 * that started it lives.
 *
 * The run boundary is {@link runManagedExchangeInBrowser}, the same entry the
 * attended surface calls, so a scheduled run takes the identical single-writer
 * lock, input guard, and persist-before-success critical section. Two things
 * differ, and only these two: the input is read from the working folder
 * UNATTENDED (queried, never prompted -- there is nobody to answer a prompt),
 * and the peer wait is the window's rather than the flow's default.
 *
 * The lock is taken fail-fast (`ifAvailable`), matching the attended surface: a
 * run already in progress in another tab is not queued behind. The tick paces
 * that refusal like any attempt and tries again inside the window; the window is
 * `"unattempted"` only when it closes with no attempt that took the lock.
 *
 * WHAT AN UNATTENDED RUN PRODUCES: the rotated secret is persisted and the
 * disclosure is filed to this exchange's accounting (both inside the driver), the
 * window's outcome is recorded, and the results CSV is delivered -- written into
 * the folder the operator granted, or parked for the operator's next visit where
 * there is no such grant or it does not hold ({@link ../parkedResultsStore.ts}).
 * Parking has a size bound the folder does not: a result above it is kept whole
 * nowhere here and shortened nowhere either, and the too-large state stands in
 * its place ({@link ../resultSizeProjection.ts}).
 * The object URLs the outputs were built into are revoked as the attempt settles
 * either way -- nobody is present to download one, and a runtime that stays open
 * for weeks would accumulate them -- so the written file or the parked copy is
 * what the operator returns to. The run's exchange record and its verification
 * keys are written into the folder beside the results, for a run that stopped
 * after it sent as for one that completed. A folder that did not take them both
 * is stated at the next visit, and the two are then kept here on the entry of a
 * completed run's results, wherever those went ({@link storeWithRecordFiles}).
 * Last, the rotated
 * exchange is backed up into that folder where its grant holds with nobody
 * present ({@link backUpUnattendedRun}), and otherwise left asking for a backup.
 *
 * WHAT A WAKE TELLS THE OPERATOR: each record's entry is read for the
 * between-visit notification ({@link ./betweenVisitNotice.ts}) as that record's
 * tick ends, whatever the records beside it still wait for, off the
 * bookkeeping the window just wrote rather than any status of its own. The
 * fire-once memory is this runtime's, held across its wakes beside the in-flight
 * registry, so a relaunched runtime can raise a standing state's notice once
 * more and holds it from there.
 */

import { getLogger } from "@alcove/untrusted-text/logger";

import { armLeavePagePrompt } from "@utils/leavePagePrompt";
import { checkForAppShellUpdate } from "@utils/appShellUpdate";

import { appendSanitizedRunWarning } from "../runWarnings";
import { exchangeRecordFiles } from "../exchangeRecordFiles";

import { CLOSE_OUTCOME_WARNINGS } from "../exchangeLifecycle";
import { delayUntilAborted } from "../delayUntilAborted";
import { readStoredDisclosureAccounting } from "../disclosureAccountingStore";

import {
  MAX_PARKED_RESULT_BYTES,
  resultFitsParkedBound,
} from "../resultSizeProjection";
import {
  parkRunResults,
  recordParkedResultsRefusal,
  recordResultsTooLarge,
  recordResultsWrittenToFolder,
  recordRunColumnNotes,
  recordRunFilesNotWritten,
  recordRunReceipt,
} from "../parkedResultsStore";
import { runReceiptFileName, runResultsFileName } from "../parkedResults";

import {
  removeBackupFromWorkingFolder,
  runFilesStamp,
  unallocatedResultsMessage,
  writeBackupToWorkingFolder,
  writeRunReceiptToWorkingFolder,
  writeRunRecordToWorkingFolder,
  writeRunResultsToWorkingFolder,
} from "./managedWorkingDirectory";
import { automaticBackupOnMarker } from "./managedBackupState";
import { backUpManagedExchangeToFolder } from "./managedExchangeExport";

import { betweenVisitNotice, inputMissingNotice } from "./betweenVisitNotice";
import {
  betweenVisitNotificationsArmed,
  showBetweenVisitNotice,
} from "./betweenVisitNotifier";

import {
  getManagedExchange,
  listReadableManagedExchanges,
  markManagedBackupIfCurrent,
  persistManagedExchangeScheduleAdvance,
} from "./managedExchangeStore";
import {
  getManagedLocalState,
  listReadableManagedLocalState,
} from "./managedLocalState";
import { announceScheduledRecordChange } from "./managedRecordChanges";
import { applyWaitingAppUpdateBetweenRuns } from "./managedAppUpdate";
import { awaitManagedExchangeLockTurn } from "./managedExchangeLock";
import { lookForManagedInput } from "./managedInputHandle";
import { runManagedExchangeInBrowser } from "./managedRunDriver";
import { tickManagedSchedules } from "./managedScheduleRunner";

import type { ObjectUrls, RunOutputs } from "../runOutputs";
import type {
  ParkedResultsFallback,
  ParkedRunResults,
  RefusedRunResults,
  RunReceiptDelivery,
  RunReceiptOnly,
  RunRecordNotWritten,
  RunRecordWritten,
  TooLargeRunResults,
  WrittenRunResults,
} from "../parkedResults";
import type { BuiltExchangeRecord } from "@alcove/records/exchangeRecord";
import type { ReceiptDownloads } from "../exchangeLifecycle";

import type { PairTableFactors } from "../resultSizeProjection";

import type {
  ManagedExchangeReadableRecords,
  ManagedExchangeRecord,
} from "./managedExchangeRecord";
import type {
  ManagedFolderBackup,
  ManagedFolderBackupDeps,
} from "./managedExchangeExport";
import type { BetweenVisitNotice } from "./betweenVisitNotice";
import type { ManagedExchangeRunResult } from "./managedExchangeRun";
import type { ManagedFolderBackupLocation } from "./managedBackupState";
import type { ManagedLocalState } from "./managedLocalStateShape";

import type {
  ManagedScheduleAttempt,
  ManagedScheduleTickEntry,
  ManagedScheduleTickSeams,
  ManagedUnwrittenWindows,
} from "./managedScheduleRunner";

const log = getLogger("managedScheduleRuntime");

/**
 * How often the runtime looks for a due window. It is the resolution of "the
 * runner arrives at the agreed window", and the window width the schedule entry
 * enforces is on the order of an hour, so a minute is slack against it while
 * costing one store read per minute in an idle runtime.
 */
const SCHEDULE_TICK_INTERVAL_MS = 60_000;

/**
 * How often the runtime asks the browser to look for a new deployment. The
 * browser looks at a navigation, which an app left open to run its schedule
 * may not see for weeks ({@link checkForAppShellUpdate}); this bounds how long
 * it trails a deployment before a window. Each look is one fetch of the worker
 * script.
 */
export const APP_UPDATE_CHECK_INTERVAL_MS = 60 * 60_000;

/** The diagnostic-log prefix an unattended run's notices have, so a line in the
 * console names the run that raised it. */
const UNATTENDED_RUN_NOTICE_PREFIX = "scheduled managed exchange run notice:";

/**
 * The notices an unattended run drops: the close-outcome family, which tells an
 * operator watching the run that their partner may never have taken the final
 * frame. There is no operator watching, and the driver already drops these for
 * any caller offering no notice surface.
 *
 * The set is matched POSITIVELY: a notice this module has never seen reaches
 * the diagnostic log instead of being swallowed by a broad rule.
 */
const DROPPED_UNATTENDED_NOTICES: ReadonlySet<string> = new Set(
  Object.values(CLOSE_OUTCOME_WARNINGS).filter(
    (warning): warning is string => warning !== undefined,
  ),
);

/** Whether an unattended run drops this notice rather than logging it (see
 * {@link DROPPED_UNATTENDED_NOTICES}). */
export function droppableUnattendedNotice(message: string): boolean {
  return DROPPED_UNATTENDED_NOTICES.has(message);
}

/** How the runtime is started. The boundary and the tick are injectable so the
 * host's own behavior -- the interval, the re-entrancy guard, the stop -- is
 * testable without a store, a broker, or a real clock. */
export interface ManagedScheduleRuntimeOptions {
  /** Stops the runtime: the last tick finishes, no further tick starts. */
  signal: AbortSignal;
  /** Overrides {@link SCHEDULE_TICK_INTERVAL_MS}. */
  intervalMs?: number;
  /** Overrides the tick. Defaults to {@link tickManagedSchedules}, and is
   * handed the runtime's one in-flight registry on every wake, the call that
   * raises a record's notice as its tick ends, and the runtime's one registry
   * of windows whose write is still to land. */
  tick?: (
    seams: ManagedScheduleTickSeams,
    inFlight: Set<string>,
    onSettled: (entry: ManagedScheduleTickEntry) => void,
    unwritten: ManagedUnwrittenWindows,
  ) => Promise<Array<ManagedScheduleTickEntry>>;
  /** Overrides the platform boundary. Defaults to the store, the clock, and the
   * browser run driver. */
  seams?: ManagedScheduleTickSeams;
  /** Overrides the between-visit notification boundary. Defaults to the store,
   * the clock, and the browser's own notification API. */
  notices?: BetweenVisitNoticeSeams;
  /** Overrides the look for a new deployment. Defaults to
   * {@link checkForAppShellUpdate}. */
  checkForAppUpdate?: () => Promise<void>;
}

/** The platform boundaries the between-visit notification runs on: the two store
 * reads that hold what a window left behind, the clock, the operator's opt-in,
 * and the platform call that shows a notice. Injected so each moment's copy and
 * its fire-once discipline are testable without a store or a browser. */
export interface BetweenVisitNoticeSeams {
  /** The instant the notices are derived at. */
  now: () => number;
  /** Every stored managed exchange this build can read, as of after the
   * bookkeeping write the notice is about. */
  listRecords: () => Promise<ManagedExchangeReadableRecords>;
  /** Each record's local sibling state, which holds the backup marker. */
  listLocalState: () => Promise<Map<string, ManagedLocalState>>;
  /** Whether a notice raised now would be shown at all. */
  armed: () => boolean;
  /** Show one notice. Never rejects: a platform that refuses one leaves the
   * state for the next in-app visit. */
  show: (notice: BetweenVisitNotice) => Promise<void>;
}

/**
 * Start waking the tick until `signal` aborts. The first wake is immediate --
 * the catch-up rule is what a launch owes a record whose windows elapsed while
 * this runtime was not running -- and the rest are on the interval. A signal
 * that has already aborted starts nothing at all.
 *
 * Held-back state is per RECORD, in the one registry this runtime holds across
 * its wakes, not per tick: a record whose tick is still running is passed over
 * while every other due record is dispatched, so one record legitimately
 * occupying its own window for hours does not hide a second exchange's due
 * window behind it.
 *
 * A wake also asks the browser to look for a new deployment, once
 * {@link APP_UPDATE_CHECK_INTERVAL_MS} has passed since the runtime started or
 * last asked: the launch's own navigation is the first look.
 */
export function startManagedScheduleRuntime(
  options: ManagedScheduleRuntimeOptions,
): void {
  const { signal } = options;
  // An abort listener attached to a signal that has ALREADY aborted never fires,
  // so a runtime started on one would keep its interval for the life of the
  // page with nothing left to clear it. managedScheduleRuntime.test.ts drives a
  // start on an aborted signal and holds it to scheduling nothing at all.
  if (signal.aborted) return;
  const tick = options.tick ?? tickManagedSchedules;
  const notices = options.notices ?? browserBetweenVisitNoticeSeams();
  const seams =
    options.seams ??
    browserScheduleTickSeams(
      signal,
      (id, closesAtMs) => void raiseInputMissingNotice(id, closesAtMs, notices),
    );
  const checkForAppUpdate = options.checkForAppUpdate ?? checkForAppShellUpdate;
  const inFlight = new Set<string>();
  const unwritten: ManagedUnwrittenWindows = new Map();
  const announced = new Map<string, string>();
  let lastAppUpdateCheckMs = Date.now();
  const wake = async (): Promise<void> => {
    if (signal.aborted) return;
    if (Date.now() - lastAppUpdateCheckMs >= APP_UPDATE_CHECK_INTERVAL_MS) {
      lastAppUpdateCheckMs = Date.now();
      void checkForAppUpdate();
    }
    try {
      const entries = await tick(
        seams,
        inFlight,
        (entry) => void raiseBetweenVisitNotice(entry, announced, notices),
        unwritten,
      );
      reportTick(entries);
    } catch (error) {
      log.error("scheduled managed exchange tick failed:", error);
    }
  };
  const timer = setInterval(
    () => void wake(),
    options.intervalMs ?? SCHEDULE_TICK_INTERVAL_MS,
  );
  signal.addEventListener(
    "abort",
    () => {
      clearInterval(timer);
    },
    { once: true },
  );
  void wake();
}

/** The platform boundary: the store, the clock, an abort-aware delay, and the
 * browser run driver. The record read is the store's per-entry one, never the
 * strict list the attended surfaces take: an unattended wake has nobody present
 * to meet the read-failed recovery surface a wholesale rejection routes to.
 * Each schedule write and each finished attempt is announced to the pages open
 * in this window ({@link ./managedRecordChanges.ts}). */
export function browserScheduleTickSeams(
  signal: AbortSignal,
  onInputMissing: ManagedScheduleTickSeams["onInputMissing"] = () => undefined,
): ManagedScheduleTickSeams {
  return {
    now: () => Date.now(),
    listRecords: listReadableManagedExchanges,
    readRecord: getManagedExchange,
    listLocalState: listReadableManagedLocalState,
    persistAdvance: (id, advance) =>
      persistManagedExchangeScheduleAdvance(id, advance).finally(
        announceScheduledRecordChange,
      ),
    delay: (ms) => delayUntilAborted(ms, signal),
    awaitLockTurn: awaitManagedExchangeLockTurn,
    stopped: () => signal.aborted,
    runAttempt: (attempt) =>
      runUnattendedAttempt(attempt, signal).finally(
        announceScheduledRecordChange,
      ),
    lookForInput: lookForManagedInput,
    onInputMissing,
    applyWaitingAppUpdate: () => applyWaitingAppUpdateBetweenRuns(),
  };
}

/** The between-visit notification's platform boundary: the store reads, the
 * clock, the operator's opt-in, and the browser's notification API. */
function browserBetweenVisitNoticeSeams(): BetweenVisitNoticeSeams {
  return {
    now: () => Date.now(),
    listRecords: listReadableManagedExchanges,
    listLocalState: async () => (await listReadableManagedLocalState()).states,
    armed: betweenVisitNotificationsArmed,
    show: showBetweenVisitNotice,
  };
}

/**
 * Tell the operator what one record's tick left behind, in one notification at
 * most.
 *
 * Only a window whose bookkeeping LANDED is reported: a write that failed leaves
 * the stored record holding none of what just happened, and a notice read off it
 * would name the state before the window rather than after it.
 *
 * `announced` is the fire-once memory, the last tag shown for each record, with
 * the time of the import it was shown after: an import sets a failure aside, so
 * the same one after it is new. A notice repeating both is not shown -- which is
 * what holds a standing state to one notification however many windows meet it --
 * and a record with nothing to say drops its entry, so the state that follows a
 * quiet window is announced afresh.
 *
 * Never rejects: a store read that fails or a platform that refuses a notice
 * costs the operator earliness and nothing else, since every state is still
 * reported at the next in-app visit.
 */
export async function raiseBetweenVisitNotice(
  entry: ManagedScheduleTickEntry,
  announced: Map<string, string>,
  seams: BetweenVisitNoticeSeams,
): Promise<void> {
  try {
    const reported =
      entry.skipped !== "bookkeeping-failed" &&
      (entry.disposition !== undefined ||
        entry.caughtUpMisses > 0 ||
        entry.heldWindows !== undefined);
    if (!reported || !seams.armed()) return;
    const [{ records }, localState] = await Promise.all([
      seams.listRecords(),
      seams.listLocalState(),
    ]);
    const record = records.find((stored) => stored.id === entry.id);
    if (record === undefined) return;
    const local = localState.get(entry.id);
    const notice = betweenVisitNotice({
      record,
      local,
      caughtUpMisses: entry.caughtUpMisses,
      ...(entry.heldWindows !== undefined
        ? { heldWindows: entry.heldWindows }
        : {}),
      ...(entry.disposition !== undefined
        ? { disposition: entry.disposition }
        : {}),
      ...(entry.runAt !== undefined ? { runAt: entry.runAt } : {}),
      ...(entry.metByAnotherRun === true ? { metByAnotherRun: true } : {}),
      now: seams.now(),
    });
    if (notice === undefined) {
      announced.delete(entry.id);
      return;
    }
    const state = `${notice.tag}|${local?.imported?.importedAt ?? ""}`;
    if (announced.get(entry.id) === state) return;
    announced.set(entry.id, state);
    await seams.show(notice);
  } catch (error) {
    log.warn(
      `scheduled managed exchange ${entry.id}: its notification was not ` +
        `raised; the state still reaches the next visit:`,
      error,
    );
  }
}

/**
 * Tell the operator that a window found no input file, while there is still
 * time to put it in the folder. The runner calls for it once in a window, and
 * the notices raised as the window ends say nothing more of the missing file.
 *
 * Never rejects, as {@link raiseBetweenVisitNotice} never does.
 */
export async function raiseInputMissingNotice(
  id: string,
  closesAtMs: number,
  seams: BetweenVisitNoticeSeams,
): Promise<void> {
  try {
    if (!seams.armed()) return;
    const { records } = await seams.listRecords();
    const record = records.find((stored) => stored.id === id);
    if (record !== undefined)
      await seams.show(inputMissingNotice(record, closesAtMs));
  } catch (error) {
    log.warn(
      `scheduled managed exchange ${id}: the missing input file was not ` +
        `notified; the exchange's page still shows it:`,
      error,
    );
  }
}

/**
 * Run one scheduled attempt through the browser driver: deliver the results it
 * produced to the operator, then revoke the object URLs its outputs were built
 * into once the attempt settles.
 *
 * The blob behind each URL is held as it is created, so the delivery writes the
 * same bytes the attended download would offer rather than reading them back out
 * of a URL.
 */
async function runUnattendedAttempt(
  attempt: ManagedScheduleAttempt,
  signal: AbortSignal,
): Promise<ManagedExchangeRunResult<RunOutputs>> {
  const created = new Map<string, Blob>();
  // The counts this run declared at the terms exchange, where their product is
  // what bounds its pair table. Kept beside whatever this run leaves, so the next
  // visit can say how large a result a further run on these terms would produce
  // before that run happens.
  let pairTableFactors: PairTableFactors | undefined;
  const disclosed: { run?: DisclosedRun } = {};
  const columnNotes: Array<string> = [];
  const urls: ObjectUrls = {
    create: (blob) => {
      const url = window.URL.createObjectURL(blob);
      created.set(url, blob);
      return url;
    },
    revoke: (url) => {
      window.URL.revokeObjectURL(url);
      created.delete(url);
    },
  };
  // The notice's Reload ignores every hold on a waiting app version, so the
  // browser's question is what stands between it and this run.
  const disarmLeavePagePrompt = armLeavePagePrompt("run");
  try {
    const previousBackup = await previousAutomaticBackup(attempt.record.id);
    const result = await runManagedExchangeInBrowser({
      record: attempt.record,
      source: attempt.source,
      signal,
      urls,
      peerWaitTimeoutMs: attempt.peerWaitTimeoutMs,
      options: {
        lock: { ifAvailable: true },
        onDataExchangeStart: attempt.onDataExchangeStart,
        onStoredSecret: attempt.onStoredSecret,
      },
      onPairTableFactors: (factors) => {
        pairTableFactors = factors;
      },
      onDisclosureRecord: (audit, filed) => {
        disclosed.run = { audit, filed };
      },
      onDefaultRelayEnrollment: attempt.onDefaultRelayEnrollment,
      onWarning: (message) => {
        // The close-outcome notice speaks to an operator watching the run and
        // is dropped. Every other notice goes to the diagnostic log, folded
        // through the same display boundary a seat's surface uses so each is
        // escaped exactly once. A relay key registration the registrar did
        // not confirm is also kept on the record, which the recurring list
        // shows, and so is a default relay enrollment that failed, which the
        // exchange's run history shows.
        if (droppableUnattendedNotice(message)) return;
        for (const notice of appendSanitizedRunWarning([], message))
          log.warn(UNATTENDED_RUN_NOTICE_PREFIX, notice);
      },
      onNotice: (message) => {
        for (const notice of appendSanitizedRunWarning([], message))
          log.info(UNATTENDED_RUN_NOTICE_PREFIX, notice);
      },
      onColumnsNote: (message) => columnNotes.push(message),
    }).catch(async (error: unknown) => {
      if (disclosed.run !== undefined)
        await deliverFailedRunRecord(attempt.record, disclosed.run);
      throw error;
    });
    if (!result.lastRunSaved)
      log.warn(
        `scheduled managed exchange ${attempt.record.id}: this browser would ` +
          `not save that the run succeeded; its results are delivered as usual`,
      );
    await deliverUnattendedResults(
      attempt.record,
      result,
      created,
      pairTableFactors,
      disclosed.run,
    );
    await keepColumnNotes(attempt.record.id, result.lastRun.at, columnNotes);
    await backUpUnattendedRun(
      attempt.record.id,
      browserFolderBackupDeps(),
      previousBackup,
      result.rotatedSecret,
    );
    return result;
  } finally {
    disarmLeavePagePrompt();
    for (const url of created.keys()) window.URL.revokeObjectURL(url);
  }
}

/**
 * Deliver a completed unattended run's results CSV: write it into the folder the
 * operator granted, and keep it in this browser where there is no such grant or
 * the grant does not hold. Either way the operator's next visit is told which
 * happened.
 *
 * Never rejects: the run has already rotated its secret and filed its disclosure,
 * so nothing here may turn a completed run into a failed attempt or restate its
 * outcome. A refusal the store will not even record the state of ends in the
 * diagnostic log, which is all that is left.
 *
 * A run that signed a receipt delivers it by the same rule in a write of its
 * own ({@link deliverUnattendedReceipt}), so the two can land in different
 * places, and the entry records where each went. Its exchange record goes into
 * the folder first, and where the folder did not take it whole the entry of the
 * results holds its files ({@link storeWithRecordFiles}). A run
 * with no results table -- a count-only run, or one whose agreed terms give this
 * party no output -- delivers only that record and receipt: there is no results
 * file to write or keep, and the run's own bookkeeping already states what it
 * did.
 */
async function deliverUnattendedResults(
  record: ManagedExchangeRecord,
  result: ManagedExchangeRunResult<RunOutputs>,
  created: ReadonlyMap<string, Blob>,
  pairTableFactors: PairTableFactors | undefined,
  disclosed: DisclosedRun | undefined,
): Promise<void> {
  const outputs = result.exchange;
  const id = record.id;
  const runAt = result.lastRun.at;
  const stampedAt = runFilesStamp(disclosed?.audit, runAt);
  const { recordState, written } = await deliverUnattendedRecord(
    record,
    disclosed,
  );
  const unwritten =
    recordState.recordNotWritten === undefined ? undefined : disclosed?.audit;
  // Said only where the folder refused the results beside it.
  const recordPlace = written === undefined ? {} : { recordWritten: written };
  const receipt = await deliverUnattendedReceipt(
    record,
    outputs.receipt,
    created,
    stampedAt,
  );
  if (outputs.kind !== "matched") {
    if (receipt !== undefined)
      await recordUnattendedReceipt(id, {
        kind: "receipt",
        runAt,
        receipt,
        ...(pairTableFactors !== undefined ? { pairTableFactors } : {}),
        ...recordState,
      });
    else if (recordState.recordNotWritten !== undefined)
      await noteRecordNotWritten(id, {
        ...recordState,
        kind: "record-not-written",
        runAt,
        recordNotWritten: recordState.recordNotWritten,
        ...(pairTableFactors !== undefined ? { pairTableFactors } : {}),
      });
    return;
  }
  const csv = created.get(outputs.resultsUrl);
  if (csv === undefined) {
    log.error(
      unallocatedResultsMessage(
        `scheduled managed exchange ${id}`,
        "nothing was kept for the next visit",
      ),
    );
    return;
  }
  const fileName = runResultsFileName(record.label, stampedAt);
  const details: RunEntryDetails = {
    ...(outputs.matchedRecordCount !== undefined
      ? { matchedRecordCount: outputs.matchedRecordCount }
      : {}),
    ...(pairTableFactors !== undefined ? { pairTableFactors } : {}),
    ...(receipt !== undefined ? { receipt } : {}),
    ...recordState,
  };
  const fallback = await writeUnattendedResultsToFolder(
    record,
    csv,
    runAt,
    stampedAt,
    details,
    unwritten,
  );
  if (fallback === undefined) return;
  // The folder did not take the results, so what is left is this browser --
  // which holds a result only up to its own bound. Above it nothing is kept and
  // nothing is shortened: the state goes in the rows' place, naming the folder
  // outcome whose remedy the operator is owed.
  if (!resultFitsParkedBound(csv.size)) {
    await recordResultsTooLargeToPark(
      id,
      runAt,
      csv.size,
      { ...details, ...recordPlace },
      fallback,
    );
    return;
  }
  try {
    await storeWithRecordFiles(
      id,
      {
        kind: "results",
        runAt,
        fileName,
        csv,
        ...details,
        ...recordPlace,
        ...(fallback === "none" ? {} : { fallback }),
      },
      unwritten,
      parkRunResults,
    );
    return;
  } catch (error) {
    log.warn(
      `scheduled managed exchange ${id}: this browser would not store the ` +
        `run's results:`,
      error,
    );
  }
  await recordUnattendedRefusal(id, runAt, receipt, {
    ...recordState,
    ...recordPlace,
  });
}

/**
 * Store the entry of a completed run's results through `store`, with both files
 * of the run's exchange record where the folder did not take both, `unwritten`:
 * the two stay together whichever of them the folder took. Where the store does
 * not take them, the entry is tried once more alone, so the record never costs
 * the operator the rows or the note of where they are.
 *
 * @throws if the entry alone could not be stored either.
 */
async function storeWithRecordFiles<
  T extends ParkedRunResults | WrittenRunResults,
>(
  id: string,
  entry: T,
  unwritten: BuiltExchangeRecord | undefined,
  store: (id: string, entry: T) => Promise<void>,
): Promise<void> {
  if (unwritten !== undefined) {
    try {
      await store(id, {
        ...entry,
        recordFiles: exchangeRecordFiles(unwritten),
      });
      return;
    } catch (error) {
      log.warn(
        `scheduled managed exchange ${id}: this browser would not store the ` +
          `run's exchange record and its keys, so the entry for its results ` +
          `is tried without them:`,
        error,
      );
    }
  }
  await store(id, entry);
}

/**
 * Write the exchange record of a run that disclosed and then failed into the
 * working folder, and leave the state where the folder did not take it. The entry
 * is kept under the record's own instant, since a failed run has no success stamp,
 * and says that the run stopped only where its record does: a run can also fail
 * after its exchange completed.
 *
 * Never rejects: the run is failing, and its own failure is what it reports.
 */
async function deliverFailedRunRecord(
  record: ManagedExchangeRecord,
  disclosed: DisclosedRun,
): Promise<void> {
  const { recordState } = await deliverUnattendedRecord(record, disclosed);
  if (recordState.recordNotWritten === undefined) return;
  const { createdAt, outcome } = disclosed.audit.record;
  await noteRecordNotWritten(record.id, {
    ...recordState,
    kind: "record-not-written",
    runAt: createdAt,
    recordNotWritten: recordState.recordNotWritten,
    ...(outcome === "completed" ? {} : { stopped: true }),
  });
}

/** Keep what the run at `runAt` says of its columns for the next visit, where
 * it says anything. Never rejects: the diagnostic log has the lines too. */
async function keepColumnNotes(
  id: string,
  runAt: string,
  columnNotes: ReadonlyArray<string>,
): Promise<void> {
  if (columnNotes.length === 0) return;
  try {
    await recordRunColumnNotes(id, runAt, columnNotes);
  } catch (error) {
    log.warn(
      `scheduled managed exchange ${id}: this browser would not store the ` +
        `note of the columns the run saved:`,
      error,
    );
  }
}

/** The record a run built, and whether the accounting of disclosures took it. */
interface DisclosedRun {
  audit: BuiltExchangeRecord;
  filed: boolean;
}

/** What a run's entry says of its exchange record. */
type RunRecordState = Pick<
  ParkedRunResults,
  "recordNotWritten" | "disclosureNotFiled"
>;

/** Write the run's exchange record and its verification keys into the working
 * folder. Reports what the run's entry says of that record, and where the
 * folder took them both. Never rejects. */
async function deliverUnattendedRecord(
  record: ManagedExchangeRecord,
  disclosed: DisclosedRun | undefined,
): Promise<{ recordState: RunRecordState; written?: RunRecordWritten }> {
  if (disclosed === undefined) return { recordState: {} };
  const { audit, filed } = disclosed;
  const unfiled = filed ? {} : { disclosureNotFiled: true as const };
  const write = await writeRunRecordToWorkingFolder(record, audit);
  if (write.kind === "no-folder") return { recordState: unfiled };
  if (write.kind === "written")
    return {
      recordState: unfiled,
      written: {
        fileName: exchangeRecordFiles(audit).record.fileName,
        directoryName: write.directoryName,
      },
    };
  log.warn(
    `scheduled managed exchange ${record.id}: the run's exchange record ` +
      `and its keys were not both written to the working folder:`,
    write.kind === "ungranted" ? write.state : write.error,
  );
  return { recordState: { recordNotWritten: write.kind, ...unfiled } };
}

/** Keep the state of a run whose record the folder did not take and that left
 * nothing else here. Never rejects: a state the store will not take leaves only
 * the diagnostic log. */
async function noteRecordNotWritten(
  id: string,
  entry: RunRecordNotWritten,
): Promise<void> {
  try {
    await recordRunFilesNotWritten(id, entry);
  } catch (error) {
    log.error(
      `scheduled managed exchange ${id}: this browser would not store the ` +
        `note that the run's exchange record is not in the working folder:`,
      error,
    );
  }
}

/**
 * Record that this browser would not store a run's results, keeping the run's
 * signed receipt on that entry where it signed one, so the next visit offers
 * the receipt as it does for a run with no results file. Where the store will
 * not take a kept receipt either, the entry records that it was not kept. Never
 * rejects: a state the store will not take leaves only the diagnostic log.
 */
async function recordUnattendedRefusal(
  id: string,
  runAt: string,
  receipt: RunReceiptDelivery | undefined,
  recordState: RunRecordState & Pick<RefusedRunResults, "recordWritten">,
): Promise<void> {
  if (receipt !== undefined) {
    try {
      await recordParkedResultsRefusal(id, {
        kind: "storage-refused",
        runAt,
        receipt,
        ...recordState,
      });
      return;
    } catch (error) {
      log.warn(
        `scheduled managed exchange ${id}: this browser would not store the ` +
          `refused entry with its receipt field either:`,
        error,
      );
    }
  }
  try {
    // The smallest entry there is, written where a larger one just failed; the
    // run's declared counts are left off it for that reason.
    await recordParkedResultsRefusal(id, {
      kind: "storage-refused",
      runAt,
      ...(receipt?.kind === "kept" ? { receiptNotKept: true } : {}),
      ...recordState,
    });
  } catch (error) {
    log.error(
      `scheduled managed exchange ${id}: this browser would not store the ` +
        `run's results, and would not record that either; the run itself ` +
        `completed:`,
      error,
    );
  }
}

/** The browser's boundaries for the backup a completed scheduled run takes:
 * the store's read and checked mark, the folder write, and the clock. */
export function browserFolderBackupDeps(): ManagedFolderBackupDeps {
  return {
    readRecord: getManagedExchange,
    readAccounting: readStoredDisclosureAccounting,
    writeToFolder: (record, fileName, content) =>
      writeBackupToWorkingFolder(record, fileName, content),
    removeFromFolder: (record, fileName) =>
      removeBackupFromWorkingFolder(record, fileName),
    markIfCurrent: markManagedBackupIfCurrent,
    now: () => new Date(),
  };
}

/**
 * The automatic backup a record's marker names, read before the run: its
 * rotation clears the marker, and with it the one record of which file the
 * next backup replaces. `undefined` where the marker names none, or cannot be
 * read, so nothing is removed.
 */
async function previousAutomaticBackup(
  id: string,
): Promise<ManagedFolderBackupLocation | undefined> {
  try {
    return automaticBackupOnMarker((await getManagedLocalState(id))?.backup);
  } catch (error) {
    log.warn(
      `scheduled managed exchange ${id}: its backup marker could not be read, ` +
        `so the backup this run writes replaces no earlier one:`,
      error,
    );
    return undefined;
  }
}

/**
 * Back up a completed scheduled run's exchange into its working folder, so the
 * rotation the run just made leaves the exchange backed up rather than asking
 * the operator for a backup. A run that cannot back up this way leaves the
 * backup marker unstamped, so the exchange asks for a backup at the next visit
 * and, where notifications are on, in the notice for this window, as it would
 * have without this step. Every such outcome but the no-folder one also reaches
 * the diagnostic log, as does a `previous` backup the folder would not let go.
 * With `runSecret`, the secret the run's rotation stored, a record whose
 * secret a re-invite replaced since is not backed up.
 *
 * Never rejects: the run has rotated and filed its disclosure already.
 */
export async function backUpUnattendedRun(
  id: string,
  deps: ManagedFolderBackupDeps = browserFolderBackupDeps(),
  previous?: ManagedFolderBackupLocation,
  runSecret?: string,
): Promise<ManagedFolderBackup> {
  const backup = await backUpManagedExchangeToFolder(
    id,
    deps,
    previous,
    runSecret,
  );
  const replaced = "previous" in backup ? backup.previous : undefined;
  if (replaced?.kind === "remove-failed")
    log.warn(
      `scheduled managed exchange ${id}: the previous backup ` +
        `${replaced.fileName} could not be removed from its working folder`,
      replaced.error,
    );
  const notBackedUp = (cause: string) =>
    `scheduled managed exchange ${id} not backed up into its working folder: ` +
    `${cause}; it asks for a backup`;
  switch (backup.kind) {
    case "backed-up":
      log.debug(
        `scheduled managed exchange ${id} backed up into its working folder ` +
          `as ${backup.fileName}`,
      );
      if (backup.accountingLeftOut)
        log.warn(
          `scheduled managed exchange ${id}: its accounting of disclosures is ` +
            `too large for a backup, so ${backup.fileName} does not hold it`,
        );
      break;
    case "no-folder":
      break;
    case "ungranted":
      log.warn(notBackedUp(`folder permission is ${backup.state}`));
      break;
    case "name-held":
      log.warn(notBackedUp(`${backup.fileName} already exists, left as it is`));
      break;
    case "write-failed":
      log.warn(notBackedUp("the write failed"), backup.error);
      break;
    case "superseded":
      log.warn(
        notBackedUp(`the secret changed after ${backup.fileName} was written`),
      );
      break;
    case "secret-changed":
      log.warn(notBackedUp("the secret changed after the run stored it"));
      break;
    case "failed":
      log.warn(
        notBackedUp("the record could not be read, serialized, or marked"),
        backup.error,
      );
      break;
    default: {
      const unreachable: never = backup;
      return unreachable;
    }
  }
  return backup;
}

/** What a run's entry holds beside the delivery itself: the row count where the
 * run reported one, and the two counts it declared where their product is what
 * bounds its pair table. */
type RunEntryDetails = Pick<
  ParkedRunResults,
  "matchedRecordCount" | "pairTableFactors" | "receipt" | keyof RunRecordState
>;

/**
 * Deliver a completed unattended run's signed receipt, where it signed one:
 * write it into the working folder by the rule its results follow, and keep it
 * for this browser's entry where there is no such folder or the write does not
 * land. `undefined` where the run signed none, or its receipt file is not one
 * this runtime allocated.
 *
 * Never rejects.
 */
async function deliverUnattendedReceipt(
  record: ManagedExchangeRecord,
  receipt: ReceiptDownloads | undefined,
  created: ReadonlyMap<string, Blob>,
  stampedAt: string,
): Promise<RunReceiptDelivery | undefined> {
  if (receipt === undefined) return undefined;
  const id = record.id;
  const blob = created.get(receipt.receiptUrl);
  if (blob === undefined) {
    log.error(
      `scheduled managed exchange ${id}: the run's signed receipt was not ` +
        `built through this runtime's own allocation, so it was not kept`,
    );
    return undefined;
  }
  const write = await writeRunReceiptToWorkingFolder(record, stampedAt, blob);
  if (write.kind === "written")
    return {
      kind: "written",
      fileName: write.fileName,
      directoryName: write.directoryName,
    };
  if (write.kind !== "no-folder")
    log.warn(
      `scheduled managed exchange ${id}: the run's signed receipt could not ` +
        `be written to the working folder, so this browser keeps it:`,
      write.kind === "ungranted" ? write.state : write.error,
    );
  return {
    kind: "kept",
    fileName: runReceiptFileName(record.label, stampedAt),
    receipt: blob,
  };
}

/**
 * Record the signed receipt of a run that produced no results file. Where the
 * store will not take it and the folder did not take the run's record, the
 * smaller note of that is tried, so the next visit still says so. Never rejects:
 * a state the store will not take leaves only the diagnostic log.
 */
async function recordUnattendedReceipt(
  id: string,
  receipt: RunReceiptOnly,
): Promise<void> {
  try {
    await recordRunReceipt(id, receipt);
  } catch (error) {
    log.error(
      `scheduled managed exchange ${id}: this browser would not store the ` +
        `run's signed receipt or the note of where it was written; the run ` +
        `itself completed:`,
      error,
    );
    const { runAt, recordNotWritten, disclosureNotFiled } = receipt;
    if (recordNotWritten === undefined) return;
    await noteRecordNotWritten(id, {
      kind: "record-not-written",
      runAt,
      recordNotWritten,
      ...(disclosureNotFiled === true ? { disclosureNotFiled } : {}),
    });
  }
}

/** What the diagnostic line for a result above the bound says to do about the
 * folder that would have taken it, one phrase per outcome that reached the
 * bound. */
const TOO_LARGE_FOLDER_REMEDY: Record<ParkedResultsFallback | "none", string> =
  {
    none: "choose a working folder to keep a result this size",
    ungranted:
      "the working folder could not be used with nobody present; choose " +
      "it again to keep a result this size",
    "write-failed":
      "the write to the working folder failed; check that the folder " +
      "still exists and has room",
  };

/**
 * Record that a run's results were above the size this browser keeps, so the next
 * visit meets the state and its remedy rather than a gap. Never rejects: the run
 * rotated and filed its disclosure before any of this, and a state the store will
 * not take leaves only the diagnostic log.
 */
async function recordResultsTooLargeToPark(
  id: string,
  runAt: string,
  resultBytes: number,
  details: RunEntryDetails & Pick<TooLargeRunResults, "recordWritten">,
  fallback: ParkedResultsFallback | "none",
): Promise<void> {
  log.warn(
    `scheduled managed exchange ${id}: the run's results are ` +
      `${String(resultBytes)} bytes, above the ` +
      `${String(MAX_PARKED_RESULT_BYTES)} this browser keeps, so none of them ` +
      `were kept; ${TOO_LARGE_FOLDER_REMEDY[fallback]}`,
  );
  try {
    await recordResultsTooLarge(id, {
      kind: "too-large",
      runAt,
      resultBytes,
      ...details,
      ...(fallback === "none" ? {} : { fallback }),
    });
  } catch (error) {
    log.error(
      `scheduled managed exchange ${id}: the run's results were above the ` +
        `size this browser keeps, and it would not record that either; the ` +
        `run itself completed:`,
      error,
    );
  }
}

/**
 * Write one run's results into the working folder, reporting what the
 * caller owes the operator next: `undefined` where the results are in the folder
 * and nothing more is owed, `"none"` where no grant was held at all, and the
 * fallback reason where a grant was held and did not take them.
 *
 * The note recording a successful write is best-effort: the results are in the
 * folder either way, so a store that will not hold the note reaches the
 * diagnostic log rather than parking a second copy of the rows. The note holds
 * the files of `unwritten`, the exchange record the folder did not take whole.
 */
async function writeUnattendedResultsToFolder(
  record: ManagedExchangeRecord,
  csv: Blob,
  runAt: string,
  stampedAt: string,
  details: RunEntryDetails,
  unwritten: BuiltExchangeRecord | undefined,
): Promise<ParkedResultsFallback | "none" | undefined> {
  const id = record.id;
  const delivery = await writeRunResultsToWorkingFolder(record, stampedAt, csv);
  if (delivery.kind === "no-folder") return "none";
  if (delivery.kind === "ungranted") {
    log.warn(
      `scheduled managed exchange ${id}: the working folder reports ` +
        `permission ${delivery.state} with nobody present, so the run's ` +
        `results were not written to it`,
    );
    return "ungranted";
  }
  if (delivery.kind === "write-failed") {
    log.warn(
      `scheduled managed exchange ${id}: the run's results could not be ` +
        `written to the working folder:`,
      delivery.error,
    );
    return "write-failed";
  }
  try {
    await storeWithRecordFiles(
      id,
      {
        kind: "written",
        runAt,
        fileName: delivery.fileName,
        directoryName: delivery.directoryName,
        ...details,
      },
      unwritten,
      recordResultsWrittenToFolder,
    );
  } catch (error) {
    log.warn(
      `scheduled managed exchange ${id}: the run's results were written to the ` +
        `working folder as ${delivery.fileName}, and this browser would ` +
        `not store the note saying so:`,
      error,
    );
  }
  return undefined;
}

/** Write one tick's entries to the diagnostic log: a failed bookkeeping write
 * and a stored entry that could not be read are the operator's to know about,
 * the rest are triage detail. */
function reportTick(entries: Array<ManagedScheduleTickEntry>): void {
  for (const entry of entries) {
    if (entry.skipped === "unreadable") {
      // Standing rather than transient: the entry is skipped at this wake and
      // every wake after it until the record is discarded, which is the saved
      // exchanges list's read-failed recovery surface.
      log.warn(
        `scheduled managed exchange ${entry.id}: the stored record cannot be ` +
          `read, so it is skipped until it is discarded from the saved ` +
          `exchanges list; the other exchanges still run`,
      );
      continue;
    }
    if (entry.skipped === "bookkeeping-failed") {
      log.warn(
        `scheduled managed exchange ${entry.id}: schedule bookkeeping failed ` +
          `after ${String(entry.attempts)} attempt(s), ` +
          `${entry.disposition ?? "nothing"}:`,
        entry.error,
      );
      continue;
    }
    if (
      entry.skipped === "no-schedule" ||
      entry.skipped === "not-due" ||
      entry.skipped === "in-flight"
    )
      continue;
    log.debug(
      `scheduled managed exchange ${entry.id}: ` +
        `${String(entry.caughtUpMisses)} caught-up miss(es), ` +
        `${String(entry.attempts)} attempt(s), ` +
        `${entry.disposition ?? entry.skipped ?? "nothing"}`,
    );
  }
}
