import { whenDiagnostic } from "@utils/diagnostics";

import {
  appendSanitizedRunWarning,
  withdrawRunWarning,
} from "@psi/runWarnings";

import {
  runWithCompletion,
  runWithFinishingRecord,
  runWithMatching,
  runWithOwnProgress,
  runWithPartnerProgress,
  runWithPartnerReached,
  runWithPartnerWait,
  runWithPsiProgress,
  runWithStage,
  runWithStages,
} from "./exchangeRun";

import type { Dispatch, SetStateAction } from "react";
import type {
  ExchangeErrorCategory,
  ExchangeFailure,
} from "@psi/exchangeLifecycle";
import type {
  JobApiClient,
  JobRunStatus,
} from "@psi/jobClient/serverJobExchangeDriver";
import type { BuiltExchangeRecord } from "@alcove/records/exchangeRecord";
import type { ConsoleJobSeat } from "@psi/jobClient/consoleJobAttachment";
import type { ExchangeDriverEvents } from "@psi/exchangeDriver";
import type { ExchangeRun } from "./exchangeRun";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import type { RunConfiguration } from "@alcove/console-job-api/runConfiguration";
import type { RunFailure } from "./runFailure";
import type { RunOutputs } from "@psi/runOutputs";

/** What one run's callbacks are built over: the run state each hook
 * holds as `useState` setters, plus the few values that differ between the
 * seats. */
export interface RunEventsConfig {
  /** The run's cancellation signal, owned by the calling hook. */
  signal: AbortSignal;
  /** The seat this console holds, recorded in the persisted attachment a
   * re-attach writes. */
  seat: ConsoleJobSeat;
  /** The agreed transport, threaded to that same attachment. */
  channel: string;
  /** The console job API a busy (409) re-attach probes and streams through. */
  client: JobApiClient;
  /** Show this seat's alert for a failed run and freeze the run. The failure is
   * composed at the seat, which alone knows the input source its copy names and
   * the recovery it offers, and handed straight to that seat's own `setFailure`
   * -- the pass-through `scripts/run-failure-passthrough.test.mjs` reads.
   * `configuration` is what the console stated of the run that failed; empty
   * for a run in this browser and one refused before its job existed. A run a
   * busy create re-attached to takes {@link reattachedRunFailure} instead, a
   * console run whose events this page lost {@link lostRunFailure}, and one the
   * console no longer has {@link goneRunFailure}. */
  raiseFailure: (
    category: ExchangeErrorCategory,
    error: unknown,
    configuration: RunConfiguration,
  ) => void;
  setFailure: Dispatch<SetStateAction<RunFailure | undefined>>;
  setRun: Dispatch<SetStateAction<ExchangeRun>>;
  setOutputs: Dispatch<SetStateAction<RunOutputs | undefined>>;
  /** Hold the secret a completed in-browser run rotated to, for the seat's
   * hand-off to a managed exchange; a console-conducted completion clears it.
   * A seat that offers no hand-off omits it. */
  setRotatedSecret?: Dispatch<SetStateAction<string | undefined>>;
  setWarnings: Dispatch<SetStateAction<Array<string>>>;
  /** Hold the driver's `onNotice` lines, which ask nothing of the operator. A
   * seat that shows none omits it, and those lines then arrive as warnings. */
  setNotices?: Dispatch<SetStateAction<Array<string>>>;
  setReattached: Dispatch<SetStateAction<JobRunStatus | undefined>>;
  setReattaching: Dispatch<SetStateAction<boolean>>;
  /** Record the job id a re-attach resolved, in both the state the surface
   * renders from and the ref the deliberate-leave paths discard through. */
  setJobId: (jobId: string) => void;
  /** Drop the job id from the ref the discard paths read, once the console no
   * longer has the run: its folder may still be there, and no way on from the
   * failure may delete it. The state the surface renders from keeps the id. */
  releaseJob: () => void;
  /** Offer the exchange record a failed in-browser run holds, so the seat can
   * download it beside the failure. A seat that conducts no in-browser run
   * omits it. */
  offerRunRecord?: (record: BuiltExchangeRecord) => void;
}

/** The part of a run's callbacks built over the run state alone. */
type RunStateConfig = Pick<
  RunEventsConfig,
  | "signal"
  | "setRun"
  | "setOutputs"
  | "setRotatedSecret"
  | "setWarnings"
  | "setNotices"
  | "offerRunRecord"
>;

/** The callbacks every run shares, ending a failed one through `endRun`. */
export function runStateEvents(
  {
    signal,
    setRun,
    setOutputs,
    setRotatedSecret,
    setWarnings,
    setNotices,
    offerRunRecord,
  }: RunStateConfig,
  endRun: (failure: ExchangeFailure) => void,
): ExchangeDriverEvents<RunOutputs> {
  return {
    signal,
    onStages: (stages) => setRun((current) => runWithStages(current, stages)),
    onStage: (stageId, at = new Date()) =>
      setRun((current) => runWithStage(current, stageId, at)),
    onResult: (generated, completion) => {
      setOutputs(generated);
      setRotatedSecret?.(completion?.rotatedSecret);
      setRun((current) =>
        runWithCompletion(current, completion?.finishedAt ?? new Date()),
      );
    },
    onWarning: (message) =>
      setWarnings((current) => appendSanitizedRunWarning(current, message)),
    onWarningWithdrawn: (message) => {
      setWarnings((current) => withdrawRunWarning(current, message));
      setNotices?.((current) => withdrawRunWarning(current, message));
    },
    ...(setNotices !== undefined && {
      onNotice: (message: string | MessageWithOperatorText) =>
        setNotices((current) => appendSanitizedRunWarning(current, message)),
    }),
    onResolvedMatching: (matching) =>
      setRun((current) => runWithMatching(current, matching)),
    onPsiProgress: (progress) =>
      setRun((current) => runWithPsiProgress(current, progress, new Date())),
    onOwnProgress: (shown) =>
      setRun((current) => runWithOwnProgress(current, shown)),
    onFinishingRecord: () => setRun(runWithFinishingRecord),
    onPartnerReached: () => setRun(runWithPartnerReached),
    onPartnerProgress: (percent) =>
      setRun((current) => runWithPartnerProgress(current, percent)),
    onPartnerWait: (waiting) =>
      setRun((current) => runWithPartnerWait(current, waiting)),
    onError: (failure) => {
      // Dev-gated: the raw Error object's message/cause can embed partner-/
      // server-controlled bytes, so a production console holds none of it,
      // while a developer (or a deployed client with the diagnostics toggle
      // on) keeps the full object. The user-facing alert is separately
      // sanitized where the seat composes it.
      whenDiagnostic(() => console.error(failure.error));
      if (failure.record !== undefined) offerRunRecord?.(failure.record);
      endRun(failure);
    },
  };
}

/**
 * Build the lifecycle callbacks of a run in this browser, which has no console
 * job to re-attach to or to lose: every failure goes to
 * {@link RunEventsConfig.raiseFailure}.
 */
export function buildBrowserRunEvents(
  config: RunStateConfig & Pick<RunEventsConfig, "raiseFailure">,
): ExchangeDriverEvents<RunOutputs> {
  return runStateEvents(config, ({ category, error }) =>
    config.raiseFailure(category, error, {}),
  );
}
