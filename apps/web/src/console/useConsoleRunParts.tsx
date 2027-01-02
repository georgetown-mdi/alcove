import {
  CONNECTION_LOST_HEADING,
  GoneRunFiles,
  ReattachNotice,
  ReattachedRunFailed,
  StartPageLink,
  untakenRecordConfirm,
} from "@exchange/RunSurface";
import { RecordDownload } from "@exchange/RecordDownload";
import { endedByFailure } from "@exchange/runFailure";
import { useDiscardFolder } from "@exchange/discardFolder";
import { useJobExchangeRecordOffer } from "@exchange/useJobExchangeRecordOffer";

import { reattachHeading, runReattachView } from "./reattachedRunState";
import { DiagnosticLogPanel } from "./DiagnosticLogPanel";
import { ReceiptDownload } from "./ReceiptDownload";
import { RecurringHandoff } from "./RecurringHandoff";
import { recordInDownloads } from "./recordInDownloads";

import type { JobRunStatus } from "@psi/jobClient/serverJobExchangeDriver";
import type { ReactNode } from "react";
import type { RunFailure } from "@exchange/runFailure";
import type { RunOutputs } from "@psi/runOutputs";
import type { RunSectionParts } from "@exchange/RunSectionTail";

/** The confirm a console run shows before leaving: its results are on the
 * console, and leaving removes them there. */
const CONSOLE_LEAVE_CONFIRM = {
  title: "Start another exchange?",
  body:
    "Starting another exchange removes this one's results from this " +
    "console - download anything you need first.",
};

/** Where a run on the console stands, as each console run section takes it from
 * its screen. */
export interface ConsoleRunStanding {
  /** The run's console job id, once created. */
  jobId: string | undefined;
  /** The live status of the exchange this run re-attached to on a busy (409)
   * create, or undefined on a fresh run. When set, the section heads with
   * recovery-style copy (it is watching an exchange the console already held,
   * not a fresh one) and drops the fresh-run framing, while keeping the
   * completion affordances -- the results summary and the recurring hand-off --
   * so the operator still sees their run's outcome and graduation. */
  reattached: JobRunStatus | undefined;
  /** True during the brief interim between a busy (409) create being detected and
   * the liveness probe settling: the section suppresses the fresh-run framing and
   * shows a reconnecting notice, before it resolves to the recovery view or the
   * run's alert. */
  reattaching: boolean;
}

/**
 * What every console run section shows of a run on the console: the exchange it
 * already held, the run's folder and record and the confirms that name them,
 * the signed receipt, the log, and the recurring hand-off. `lostRunSteps` stands
 * first under the failure alert of a run this page lost or the console no longer
 * has.
 */
export function useConsoleRunParts({
  jobId,
  reattached,
  reattaching,
  outputs,
  failure,
  startOwnHeldReason,
  finishingRecord,
}: ConsoleRunStanding & {
  /** Whether the run is stopped and saving its record. */
  finishingRecord: boolean | undefined;
  outputs: RunOutputs | undefined;
  failure: RunFailure | undefined;
  /** Why the exchange set up on the screen cannot be started yet. */
  startOwnHeldReason?: string | undefined;
}): {
  parts: Omit<RunSectionParts, "keepOpen">;
  lostRunSteps: ReactNode;
  /** The run's outputs, with the record once it is known. */
  outputs: RunOutputs | undefined;
} {
  const done = outputs !== undefined;
  const settled = done || endedByFailure(failure);
  const connectionLost = failure?.connectionLost === true;
  const runGone = failure?.runGone === true;
  // Asked once the run has settled, where its downloads do not hold the record
  // yet: the console often writes the record just after it reports the result.
  // The one answer lists the record with the downloads or drives the record
  // panel, and decides whether the failure recoveries -- each of which DELETEs
  // the run's folder -- confirm before doing so.
  const recordOffer = useJobExchangeRecordOffer(
    jobId,
    settled && outputs?.record === undefined,
  );
  const shown = recordInDownloads(outputs, recordOffer);
  // Leaving a run the console no longer has discards nothing.
  const recordConfirm = runGone
    ? undefined
    : untakenRecordConfirm(recordOffer, done);
  const discardFolder = useDiscardFolder(jobId, settled);
  const reattach = runReattachView({
    reattached,
    reattaching,
    failed: failure !== undefined,
    hasOutputs: done,
  });
  return {
    parts: {
      heldRun: {
        reattaching,
        reattachedRun: reattach.reattachedRun,
        heading: reattachHeading(reattach),
        failed: (onStartOwn) =>
          failure !== undefined && (
            <ReattachedRunFailed
              failure={failure}
              onStartOwn={onStartOwn}
              startOwnHeldReason={startOwnHeldReason}
              recordConfirm={recordConfirm}
              folder={discardFolder}
            />
          ),
      },
      runNotice: (
        <ReattachNotice
          reattaching={reattaching}
          reattachedRun={reattach.reattachedRun}
          state={reattach.reattachState}
          finishingRecord={finishingRecord}
        />
      ),
      stoppedHeading: connectionLost ? CONNECTION_LOST_HEADING : undefined,
      recordConfirm,
      discardFolder,
      leaveConfirm: CONSOLE_LEAVE_CONFIRM,
      runFiles: (
        <>
          <RecordDownload offer={shown.panelOffer} heldBy="console" />
          {jobId !== undefined && (
            <>
              <ReceiptDownload jobId={jobId} settled={settled} />
              <DiagnosticLogPanel jobId={jobId} settled={settled} />
            </>
          )}
          {/* The hand-off is composed at job creation and served for the
              record's lifetime, so the panel stands from the moment the console
              holds the job: collapsed while the run is still in flight, expanded
              once the run completes. It drops on a failure, whose alert offers
              its own one way forward. */}
          {jobId !== undefined && failure === undefined && (
            <RecurringHandoff jobId={jobId} collapsible={!done} />
          )}
        </>
      ),
    },
    lostRunSteps: (
      <>
        {runGone && <GoneRunFiles folder={discardFolder} />}
        {(connectionLost || runGone) && <StartPageLink />}
      </>
    ),
    outputs: shown.outputs,
  };
}
