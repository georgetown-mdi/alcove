import { useEffect, useRef, useState } from "react";

import { recordDownloadUrls } from "@psi/runOutputs";

import { useRequestGeneration } from "@utils/requestGeneration";
import { whenDiagnostic } from "@utils/diagnostics";

import { failureFor, withPartnerCertificateAnswered } from "./runFailure";
import { runWithFailure } from "./exchangeRun";

import type { ExchangeDriver, ExchangeDriverEvents } from "@psi/exchangeDriver";
import type { FailureContext, RunFailure } from "./runFailure";
import type { ExchangeErrorCategory } from "@psi/exchangeLifecycle";
import type { ExchangeRun } from "./exchangeRun";
import type { PartnerCertificateTrustEnding } from "@psi/jobClient/partnerCertificateTrustClient";
import type { RunEventsConfig } from "./runEvents";
import type { RunOutputs } from "@psi/runOutputs";

/** The setters of what a run shows. */
export type ExchangeRunSetters = Required<
  Pick<
    RunEventsConfig,
    "setFailure" | "setRun" | "setOutputs" | "setWarnings" | "setNotices"
  >
>;

/** One attempt's run state, which each app builds its run's events over. */
export interface ExchangeRunState extends ExchangeRunSetters {
  /** The attempt's cancellation signal. */
  signal: AbortSignal;
  /** Show the failure and freeze the run. `known` is what the app adds to what
   * the failure's copy reads. */
  raiseFailure: (
    category: ExchangeErrorCategory,
    error: unknown,
    known: FailureContext,
  ) => void;
}

/** A run as both apps show it, on either side of the exchange. */
export interface ShownExchangeRun {
  run: ExchangeRun;
  outputs: RunOutputs | undefined;
  failure: RunFailure | undefined;
  /** The run's non-fatal warnings in arrival order, each already escaped. They
   * survive a failure, which one of them may explain. */
  warnings: ReadonlyArray<string>;
  /** The driver's `onNotice` lines, which ask nothing of the operator,
   * escaped as the warnings are. */
  notices: ReadonlyArray<string>;
  /** Record the console's answer to trusting the presented partner
   * certificate, which decides whether the retry is offered. */
  partnerCertificateAnswered: (outcome: PartnerCertificateTrustEnding) => void;
  /** Leave the run, discarding what it left behind. */
  abandonRun: () => void;
}

/** How an app conducts a run on `TBasis`, the invitation or launch it is
 * started from, and the state only its runs have. */
export interface AppExchangeRun<TBasis> {
  /** Build the driver of one attempt. A throw or a rejection is shown as the
   * run's failure. */
  driverFor: (
    basis: TBasis,
  ) => ExchangeDriver<RunOutputs> | Promise<ExchangeDriver<RunOutputs>>;
  /** Build one attempt's events over its run state. */
  eventsFor: (
    state: ExchangeRunState,
    basis: TBasis,
  ) => ExchangeDriverEvents<RunOutputs>;
  /** Return the state the app holds to what it is before a run. */
  resetAppState: () => void;
  /** Drop the secrets typed for the run, beside the update that records its
   * failure. */
  dropRunSecrets?: () => void;
  /** Discard what the last attempt left behind, before a retry and on leaving;
   * undefined where it left nothing, and a retry then starts at once. */
  discardRun?: () => Promise<void> | undefined;
}

/**
 * What a run is in both apps and on both sides, started the moment its `basis`
 * exists: its states, its retry, its abort, and what leaving it clears. This
 * hook owns the single AbortController per basis. A new basis object restarts
 * the whole run: the effect keyed on it aborts the old attempt and starts a
 * fresh one.
 *
 * `retry` runs the same basis again, once what the failed run left is
 * discarded; until then a further `retry` does nothing. Its caller offers it only
 * once the run has failed and the invitation is still usable.
 */
export function useExchangeRun<TBasis>({
  basis,
  freshRun,
  raiseFailure,
  driverFor,
  eventsFor,
  resetAppState,
  dropRunSecrets,
  discardRun,
}: AppExchangeRun<TBasis> & {
  basis: TBasis | undefined;
  /** The run before its first stage, as this side's timeline shows it. */
  freshRun: () => ExchangeRun;
  /** Show this side's failure, freeze the run, and drop its secrets. */
  raiseFailure: (
    setters: ExchangeRunSetters,
    basis: TBasis,
    ...failure: Parameters<ExchangeRunState["raiseFailure"]>
  ) => void;
}): { exchange: ShownExchangeRun; retry: () => void } {
  const [run, setRun] = useState<ExchangeRun>(freshRun);
  const [outputs, setOutputs] = useState<RunOutputs>();
  const [failure, setFailure] = useState<RunFailure>();
  const [warnings, setWarnings] = useState<Array<string>>([]);
  const [notices, setNotices] = useState<Array<string>>([]);

  function resetRun() {
    setRun(freshRun());
    setOutputs(undefined);
    setFailure(undefined);
    setWarnings([]);
    setNotices([]);
    resetAppState();
  }

  // Drives the lifecycle's AbortSignal; the effect cleanup below aborts it so
  // an unmount (or a superseded basis) tears down any in-flight wait or
  // exchange and every owner-driven callback stops firing. The cleanup also
  // clears the ref: under React StrictMode's mount/unmount/mount the start
  // effect re-runs, and a stale aborted controller left in the ref would trip
  // the re-entry guard and the real run would never start.
  const abortRef = useRef<AbortController | undefined>(undefined);

  // Which retry is the live one: a retry starts its run only once the discard of
  // the failed attempt settles, and a superseded basis or a leave in that window
  // means that run is no longer wanted.
  const retryGeneration = useRequestGeneration();

  // The retry whose discard has yet to settle. The failure and its button stay
  // shown until then, and a second press would find nothing left to discard and
  // start its run beside the job still being deleted.
  const pendingRetry = useRef<number | undefined>(undefined);

  // Revoke this run's object URLs when they are replaced or the owner
  // unmounts: createObjectURL keeps each Blob alive until revoked, and the
  // verification-keys blob is private material, so it should not outlive the
  // run that backs it.
  useEffect(() => {
    if (outputs === undefined) return;
    return () => {
      if (outputs.kind === "matched")
        window.URL.revokeObjectURL(outputs.resultsUrl);
      if (outputs.record !== undefined)
        for (const url of recordDownloadUrls(outputs.record))
          window.URL.revokeObjectURL(url);
      if (outputs.receipt !== undefined)
        window.URL.revokeObjectURL(outputs.receipt.receiptUrl);
    };
  }, [outputs]);

  function start(current: TBasis) {
    // Guard against re-entry: once a run is in flight its AbortController is
    // stored here, and starting a second would orphan the first's signal and
    // race two lifecycles on shared state. A deliberate restart (try again,
    // a new basis) clears the ref first.
    if (abortRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;

    resetRun();

    const setters: ExchangeRunSetters = {
      setFailure,
      setRun,
      setOutputs,
      setWarnings,
      setNotices,
    };
    const runEvents = eventsFor(
      {
        ...setters,
        signal: controller.signal,
        raiseFailure: (...raised) => raiseFailure(setters, current, ...raised),
      },
      current,
    );

    void (async () => {
      let driver: ExchangeDriver<RunOutputs>;
      try {
        const built = driverFor(current);
        // A driver built at once runs at once, with no wait between.
        driver = built instanceof Promise ? await built : built;
      } catch (error) {
        if (controller.signal.aborted) return;
        whenDiagnostic(() => console.error(error));
        setFailure(failureFor("exchange", error));
        setRun((shown) => runWithFailure(shown));
        dropRunSecrets?.();
        return;
      }
      await driver.run(runEvents);
    })();
  }

  // Start the run the moment its basis exists, without a Start press: the
  // inviter's partner may open the link right away, and the acceptor's
  // "Start exchange" is the start. A discarded basis drops the finished run's
  // state, so the output URLs are revoked now (the revocation effect's
  // cleanup) rather than lingering until the screen unmounts.
  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    if (basis === undefined) {
      resetRun();
      return;
    }
    startRef.current(basis);
    return () => {
      retryGeneration.invalidate();
      abortRef.current?.abort();
      abortRef.current = undefined;
    };
  }, [basis, retryGeneration]);

  function retry() {
    if (basis === undefined) return;
    if (
      pendingRetry.current !== undefined &&
      retryGeneration.isCurrent(pendingRetry.current)
    )
      return;
    abortRef.current?.abort();
    abortRef.current = undefined;
    const discarded = discardRun?.();
    if (discarded === undefined) {
      start(basis);
      return;
    }
    const wanted = retryGeneration.next();
    pendingRetry.current = wanted;
    void discarded.then(() => {
      if (!retryGeneration.isCurrent(wanted)) return;
      pendingRetry.current = undefined;
      start(basis);
    });
  }

  // Fire-and-forget: the caller navigates away.
  function abandonRun() {
    retryGeneration.invalidate();
    void discardRun?.();
  }

  return {
    exchange: {
      run,
      outputs,
      failure,
      warnings,
      notices,
      partnerCertificateAnswered: (outcome) =>
        setFailure((shown) => withPartnerCertificateAnswered(shown, outcome)),
      abandonRun,
    },
    retry,
  };
}
