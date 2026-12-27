import { whenDiagnostic } from "@utils/diagnostics";

import {
  appendSanitizedRunWarning,
  withdrawRunWarning,
} from "@psi/runWarnings";
import { readWatchedRunError } from "@psi/jobClient/serverJobExchangeDriver";

import {
  goneRunFailure,
  lostRunFailure,
  reattachedRunFailure,
} from "./runFailure";
import { isExchangeBusyError, reattachOnBusy } from "./reattachOnBusy";
import {
  runWithCompletion,
  runWithFailure,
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
import type { BuiltExchangeRecord } from "@alcove/core/records/exchangeRecord";
import type { ConsoleJobSeat } from "@psi/jobClient/consoleJobAttachment";
import type { ExchangeDriverEvents } from "@psi/exchangeDriver";
import type { ExchangeRun } from "./exchangeRun";
import type { RunConfiguration } from "@alcove/console-job-api/runConfiguration";
import type { RunFailure } from "./runFailure";
import type { RunOutputs } from "@psi/runOutputs";

/** What one console run's callbacks are built over: the run state each hook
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
function runStateEvents(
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
    onStage: (stageId) =>
      setRun((current) => runWithStage(current, stageId, new Date())),
    onResult: (generated, completion) => {
      setOutputs(generated);
      setRotatedSecret?.(completion?.rotatedSecret);
      setRun((current) => runWithCompletion(current, new Date()));
    },
    onWarning: (message) =>
      setWarnings((current) => appendSanitizedRunWarning(current, message)),
    onWarningWithdrawn: (message) =>
      setWarnings((current) => withdrawRunWarning(current, message)),
    ...(setNotices !== undefined && {
      onNotice: (message: string) =>
        setNotices((current) => appendSanitizedRunWarning(current, message)),
    }),
    onResolvedMatching: (matching) =>
      setRun((current) => runWithMatching(current, matching)),
    onPsiProgress: (progress) =>
      setRun((current) => runWithPsiProgress(current, progress, new Date())),
    onOwnProgress: (shown) =>
      setRun((current) => runWithOwnProgress(current, shown)),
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

/**
 * Build one run's lifecycle callbacks over a console seat's run state, shared by
 * the inviter, acceptor, and direct hooks.
 *
 * The callbacks are built once and referenced from inside their own `onError`,
 * so a busy (409) create folds the already-running exchange's stream onto the
 * SAME surface: it re-attaches to the exchange holding the console's single slot
 * under recovery-style copy (`reattached`) rather than dead-ending on the
 * "already running" alert. A later failure of that run takes
 * {@link reattachedRunFailure}, a console run started here whose events this
 * page lost {@link lostRunFailure}, and one the console no longer has
 * {@link goneRunFailure}; every other failure goes to
 * {@link RunEventsConfig.raiseFailure}, the terminal path.
 */
export function buildRunEvents(
  config: RunEventsConfig,
): ExchangeDriverEvents<RunOutputs> {
  const { seat, channel, client, raiseFailure, setFailure, setRun } = config;
  const { setReattached, setReattaching, setJobId, releaseJob } = config;
  let configuration: RunConfiguration = {};
  let jobCreated = false;
  let reattachedRun = false;
  const events: ExchangeDriverEvents<RunOutputs> = {
    ...runStateEvents(config, ({ category, error }) => {
      if (isExchangeBusyError(error)) {
        // Enter the reconnecting interim the instant the 409 is known, before
        // the liveness probe round trip -- this suppresses the fresh-run framing
        // (which would otherwise flash) and announces the reconnect.
        setReattaching(true);
        void reattachOnBusy({
          error,
          client,
          seat,
          channel,
          events,
          onReattaching: (id, status) => {
            reattachedRun = true;
            setJobId(id);
            setReattaching(false);
            setReattached(status);
          },
        }).then((didReattach) => {
          if (!didReattach) {
            setReattaching(false);
            raiseFailure(category, error, configuration);
          }
        });
        return;
      }
      const reading = readWatchedRunError(error);
      if (reading === "gone" && (reattachedRun || jobCreated)) releaseJob();
      if (reattachedRun) {
        setFailure(reattachedRunFailure(category, error));
        setRun(runWithFailure);
        return;
      }
      if (jobCreated && reading !== "stopped") {
        setFailure(reading === "gone" ? goneRunFailure() : lostRunFailure());
        setRun(runWithFailure);
        return;
      }
      raiseFailure(category, error, configuration);
    }),
    onRunConfiguration: (stated) => {
      configuration = stated;
      jobCreated = true;
    },
  };
  return events;
}
