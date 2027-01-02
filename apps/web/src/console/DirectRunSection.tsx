import { useState } from "react";

import { Stack } from "@mantine/core";

import styles from "@styles/app.module.css";

import {
  FailureAlert,
  FailureRecoveryButton,
  ServerJobKeepOpen,
} from "@exchange/RunSurface";
import {
  RunHeading,
  RunSectionTail,
  useRunHeadingFocus,
} from "@exchange/RunSectionTail";
import { BlankColumnCheckbox } from "@components/BlankColumnRow";
import { TermsChangeDelta } from "@components/TermsChangeDelta";
import { awaitingPartner } from "@exchange/exchangeRun";

import { useConsoleRunParts } from "./useConsoleRunParts";

import type { ConsoleRunStanding } from "./useConsoleRunParts";
import type { ExchangeRun } from "@exchange/exchangeRun";
import type { RunFailure } from "@exchange/runFailure";
import type { RunOutputs } from "@psi/runOutputs";

/**
 * The direct-exchange run column: the running screen (status panel plus the
 * keep-open callout while the console conducts the exchange) then the completion
 * panel with downloads -- the result, and the self-attested disclosure record and
 * its verification keys. Unlike the inviter's run column there is no share phase:
 * a direct exchange mints no invitation, so both parties run their halves against
 * the agreed server at once.
 *
 * Leaving the page does not stop the run (the strand-recovery panel is the way
 * back); the keep-open callout says so, and the peer-window callout adds that
 * the partner must run at the same time while still awaiting them. A failed run shows the failure alert for its category: Try again
 * where the failure offers a retry, Start over for a terms mismatch or any
 * other non-retryable, non-output failure, and the start page alone for a run
 * this page lost. Above Try again stands the "May be blank" checkbox of each
 * blank column the run stopped on and of each column already marked, since the
 * steps before the run list no columns.
 */
export function DirectRunSection({
  run,
  outputs,
  failure,
  warnings,
  notices = [],
  peerWindowBody,
  jobId,
  reattached,
  reattaching,
  allowedBlankColumns = [],
  onBlankColumnAllowed,
  onTryAgain,
  onStartOver,
  onAbandon,
}: ConsoleRunStanding & {
  run: ExchangeRun;
  outputs: RunOutputs | undefined;
  failure: RunFailure | undefined;
  warnings: ReadonlyArray<string>;
  notices?: ReadonlyArray<string>;
  /** The callout shown while the run still waits for the partner
   * (`serverJobPeerWindowBody` for the run's channel and peer timeout). */
  peerWindowBody: string;
  /** The columns marked "May be blank" for the next run. */
  allowedBlankColumns?: ReadonlyArray<string>;
  onBlankColumnAllowed: (column: string, allowed: boolean) => void;
  onTryAgain: () => void;
  onStartOver: () => void;
  /** Discard the current server-job exchange (cancel-if-running + DELETE), fired as
   * the operator leaves for a fresh exchange from the completion workfoot, so the
   * console's single slot frees for the next one. */
  onAbandon: () => void;
}) {
  const done = outputs !== undefined;
  const connectionLost = failure?.connectionLost === true;
  const {
    parts,
    lostRunSteps,
    outputs: shownOutputs,
  } = useConsoleRunParts({
    jobId,
    reattached,
    reattaching,
    outputs,
    failure,
    finishingRecord: run.finishingRecord,
  });
  const { heldRun, recordConfirm, discardFolder } = parts;
  const awaiting = awaitingPartner(run);
  // A retryable failure is a transport/exchange fault other than an internal
  // fault; the terms mismatch is a config failure, which -- like a security
  // failure -- is not retried as-is but sends the operator back to start over.
  // A shared name, or a connection that may be wrong, also offers start-over
  // beside the retry: it keeps every input, and both are changed on the server
  // step.
  const retryable = failure?.retry === "offered";
  const stoppedOver = (failure?.blankColumns ?? []).map(({ name }) => name);
  // A box unticked here stays while the alert does, so focus is not lost.
  const [listed, setListed] = useState<{
    failure: RunFailure | undefined;
    columns: ReadonlyArray<string>;
  }>();
  const blankColumnChoices = [
    ...new Set([
      ...stoppedOver,
      ...allowedBlankColumns,
      ...(listed?.failure === failure ? (listed?.columns ?? []) : []),
    ]),
  ];
  const offersStartOver =
    failure !== undefined &&
    !connectionLost &&
    (!retryable ||
      failure.sharedName === true ||
      failure.connectionMayResolve === true) &&
    failure.category !== "output";

  // The console host sends focus to the incoming section's heading on mount.
  const headingRef = useRunHeadingFocus({
    phase: done ? "done" : "running",
    failure,
    heldRun,
  });

  const title =
    failure !== undefined
      ? (parts.stoppedHeading ?? "Exchange stopped")
      : "Exchange in progress";

  if (heldRun?.reattachedRun === true && failure !== undefined)
    return heldRun.failed(retryable ? onTryAgain : undefined);

  return (
    <>
      <RunHeading
        ref={headingRef}
        title={title}
        heldRun={heldRun}
        outputs={outputs}
        warnings={warnings}
      />
      {parts.runNotice}
      {failure !== undefined && (
        <FailureAlert failure={failure} underStoppedHeading>
          {lostRunSteps}
          {failure.termsChange !== undefined && (
            <TermsChangeDelta delta={failure.termsChange.delta} escaped />
          )}
          {retryable && blankColumnChoices.length > 0 && (
            <Stack gap="xs" mt="sm" mb="xs">
              {blankColumnChoices.map((column) => (
                <BlankColumnCheckbox
                  key={column}
                  column={column}
                  named
                  allowed={allowedBlankColumns.includes(column)}
                  lastFourOnly={failure.blankColumns?.some(
                    ({ name, lastFourOnly }) =>
                      name === column && lastFourOnly === true,
                  )}
                  onAllowed={(allowed) => {
                    setListed({ failure, columns: blankColumnChoices });
                    onBlankColumnAllowed(column, allowed);
                  }}
                />
              ))}
            </Stack>
          )}
          {retryable && (
            <FailureRecoveryButton
              label="Try again"
              onAct={onTryAgain}
              recordConfirm={recordConfirm}
              folder={discardFolder}
            />
          )}
          {offersStartOver && (
            <FailureRecoveryButton
              label="Start over"
              onAct={onStartOver}
              recordConfirm={recordConfirm}
              folder={discardFolder}
            />
          )}
        </FailureAlert>
      )}
      {/* The callout stands through the whole running run: the console conducts
          the exchange, so leaving does not stop it (the recovery panel is the way
          back). The peer-window line adds, only while the run still waits for the
          partner, that the partner must run at the same time. Both drop the
          moment the run finishes or fails. */}
      {!done &&
        failure === undefined &&
        !reattaching &&
        reattached === undefined && (
          <div className={styles.callout}>
            <p className={styles.small}>
              <ServerJobKeepOpen finishingRecord={run.finishingRecord} />
            </p>
            {awaiting && <p className={styles.small}>{peerWindowBody}</p>}
          </div>
        )}
      <RunSectionTail
        run={run}
        outputs={shownOutputs}
        failure={failure}
        warnings={warnings}
        notices={notices}
        heldRun={heldRun}
        runFiles={parts.runFiles}
        leaveConfirm={parts.leaveConfirm}
        discardFolder={discardFolder}
        onAbandon={onAbandon}
      />
    </>
  );
}
