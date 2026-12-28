import { useCallback, useEffect, useRef, useState } from "react";

import { invitationUsable } from "@psi/formatting";
import { mintedInvitation } from "@psi/invitation";
import { recordDownloadUrls } from "@psi/runOutputs";

import { useRequestGeneration } from "@utils/requestGeneration";
import { whenDiagnostic } from "@utils/diagnostics";

import { failureFor, withPartnerCertificateAnswered } from "./runFailure";
import { initialRun, runWithFailure } from "./exchangeRun";

import type { ExchangeDriver, ExchangeDriverEvents } from "@psi/exchangeDriver";
import type { FailureContext, RunFailure } from "./runFailure";
import type { ExchangeErrorCategory } from "@psi/exchangeLifecycle";
import type { ExchangeRun } from "./exchangeRun";
import type { InviterRunBasis } from "@psi/invitation";
import type { JobExchangeOptions } from "@alcove/console-job-api/intentSchemas";
import type { PartnerCertificateTrustEnding } from "@psi/jobClient/partnerCertificateTrustClient";
import type { RunEventsConfig } from "./runEvents";
import type { RunOutputs } from "@psi/runOutputs";
import type { Transport } from "@psi/transportChooser";

/** One attempt's run state, which each app builds its run's events over. */
export interface InviterRunState extends Required<
  Pick<
    RunEventsConfig,
    | "signal"
    | "setFailure"
    | "setRun"
    | "setOutputs"
    | "setWarnings"
    | "setNotices"
  >
> {
  /** Show the failure and freeze the run. `known` is what the app adds to what
   * the failure's copy reads. */
  raiseFailure: (
    category: ExchangeErrorCategory,
    error: unknown,
    known: FailureContext,
  ) => void;
}

/** An invite run as both apps show it. */
export interface InviterExchange {
  run: ExchangeRun;
  outputs: RunOutputs | undefined;
  failure: RunFailure | undefined;
  warnings: ReadonlyArray<string>;
  /** The driver's `onNotice` lines, which ask nothing of the operator,
   * escaped as the warnings are. */
  notices: ReadonlyArray<string>;
  tryAgain: () => void;
  /** Record the console's answer to trusting the presented partner
   * certificate, which decides whether the retry is offered. */
  partnerCertificateAnswered: (outcome: PartnerCertificateTrustEnding) => void;
  abandonRun: () => void;
}

/**
 * What an invite run is in both apps, started the moment the invitation is
 * minted: its states, its retry, its abort, and what leaving it clears. Each
 * app conducts the run with a driver of its own and holds the state only its
 * runs have (`useWebInviterExchange`, `useConsoleInviterExchange`). This hook
 * owns the single AbortController per invitation.
 *
 * A regenerated invitation (a new object after start-over) restarts the whole
 * run: the effect keyed on `invitation` aborts the old lifecycle and starts a
 * fresh one.
 */
export function useInviterExchange({
  invitation,
  channel,
  options,
  driverFor,
  eventsFor,
  resetAppState,
  dropRunSecrets,
  discardRun,
}: {
  invitation: InviterRunBasis | undefined;
  channel: Transport;
  /** The review step's file-handling choices, which a failure's copy reads. */
  options?: JobExchangeOptions;
  /** Build the driver of one attempt. A throw is shown as the run's failure. */
  driverFor: (basis: InviterRunBasis) => ExchangeDriver<RunOutputs>;
  /** Build one attempt's events over its run state. */
  eventsFor: (state: InviterRunState) => ExchangeDriverEvents<RunOutputs>;
  /** Return the state the app holds to what it is before a run. The first
   * render's function serves every later one, so it may only set state. */
  resetAppState: () => void;
  /** Drop the secrets typed for the run, beside the update that records its
   * failure. */
  dropRunSecrets?: () => void;
  /** Discard what the last attempt left behind, before a retry and on leaving;
   * undefined where it left nothing, and a retry then starts at once. */
  discardRun?: () => Promise<void> | undefined;
}): InviterExchange {
  const [run, setRun] = useState<ExchangeRun>(initialRun);
  const [outputs, setOutputs] = useState<RunOutputs>();
  const [failure, setFailure] = useState<RunFailure>();
  const [warnings, setWarnings] = useState<Array<string>>([]);
  const [notices, setNotices] = useState<Array<string>>([]);

  // Back to the state before a run. Stable, since the start effect depends on
  // it: a new one each render would abort and restart the run.
  const resetRun = useCallback(() => {
    setRun(initialRun());
    setOutputs(undefined);
    setFailure(undefined);
    setWarnings([]);
    setNotices([]);
    resetAppState();
  }, []);

  // Drives the lifecycle's AbortSignal; the effect cleanup below aborts it so
  // an unmount (or a superseded invitation) tears down any in-flight wait or
  // exchange and every owner-driven callback stops firing. The cleanup also
  // clears the ref: under React StrictMode's mount/unmount/mount the start
  // effect re-runs, and a stale aborted controller left in the ref would trip
  // the re-entry guard and the real run would never start.
  const abortRef = useRef<AbortController | undefined>(undefined);

  // Which retry is the live one: a retry starts its run only once the discard of
  // the failed attempt settles, and a superseded invitation, a leave, or a
  // newer retry in that window means that run is no longer wanted.
  const retryGeneration = useRequestGeneration();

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

  function start(minted: InviterRunBasis) {
    // Guard against re-entry: once a run is in flight its AbortController is
    // stored here, and starting a second would orphan the first's signal and
    // race two lifecycles on shared state. A deliberate restart (try again,
    // a new invitation) clears the ref first.
    if (abortRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;

    resetRun();

    // Whether this party's own file read as a single column, which chooses a
    // failure's copy, is taken from the columns the mint bound.
    const raiseFailure = (
      category: ExchangeErrorCategory,
      error: unknown,
      known: FailureContext,
    ) => {
      setFailure(
        failureFor(category, error, {
          channel,
          seat: "inviter",
          singleColumnInput: minted.columns.length === 1,
          thisSideNamed: options?.peerId !== undefined,
          retainFiles: options?.retainFiles === true,
          ...known,
        }),
      );
      setRun((current) => runWithFailure(current));
      dropRunSecrets?.();
    };

    const runEvents = eventsFor({
      signal: controller.signal,
      raiseFailure,
      setFailure,
      setRun,
      setOutputs,
      setWarnings,
      setNotices,
    });

    void (async () => {
      let driver: ExchangeDriver<RunOutputs>;
      try {
        driver = driverFor(minted);
      } catch (error) {
        if (controller.signal.aborted) return;
        whenDiagnostic(() => console.error(error));
        setFailure(failureFor("exchange", error));
        setRun((current) => runWithFailure(current));
        dropRunSecrets?.();
        return;
      }
      await driver.run(runEvents);
    })();
  }

  // Start the run the moment an invitation exists -- the console's partner may
  // open the link right away, so the inviter listens without a Start press.
  // Keyed on the invitation: a superseded or discarded invitation aborts its
  // run, and a fresh mint after start-over begins a fresh one.
  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    if (invitation === undefined) {
      // Start-over discarded the invitation: drop the finished run's state so
      // the output URLs are revoked now (the revocation effect's cleanup)
      // rather than lingering until the console unmounts.
      resetRun();
      return;
    }
    startRef.current(invitation);
    return () => {
      retryGeneration.invalidate();
      abortRef.current?.abort();
      abortRef.current = undefined;
    };
  }, [invitation, retryGeneration, resetRun]);

  // Offered by the retryable-failure alert alone: the run is over (the
  // lifecycle tore down), so a fresh listen on the same invitation cannot race
  // it, and the same secret stays valid for the partner's original link --
  // the security category instead forces a fresh invitation, and an output
  // failure must not re-run an exchange that already succeeded. Gated on the
  // invitation's expiry as well: re-listening on a lapsed credential cannot
  // succeed (no peer can pass it) and would keep the dead link advertised.
  // A run of the opened configuration has no invitation to lapse.
  function tryAgain() {
    const minted = mintedInvitation(invitation);
    if (
      invitation === undefined ||
      failure?.retry !== "offered" ||
      (minted !== undefined && !invitationUsable(minted.expires, new Date()))
    )
      return;
    const retryInvitation = invitation;
    abortRef.current?.abort();
    abortRef.current = undefined;
    const discarded = discardRun?.();
    if (discarded !== undefined) {
      const retry = retryGeneration.next();
      void discarded.then(() => {
        if (retryGeneration.isCurrent(retry)) start(retryInvitation);
      });
      return;
    }
    start(retryInvitation);
  }

  // Leave the run (start over, run another). Fire-and-forget: the caller
  // navigates away.
  function abandonRun() {
    retryGeneration.invalidate();
    void discardRun?.();
  }

  return {
    run,
    outputs,
    failure,
    warnings,
    notices,
    tryAgain,
    partnerCertificateAnswered: (outcome) =>
      setFailure((current) => withPartnerCertificateAnswered(current, outcome)),
    abandonRun,
  };
}
