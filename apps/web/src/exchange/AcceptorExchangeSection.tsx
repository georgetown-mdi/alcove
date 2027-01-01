import { describeResolvedMatching } from "@alcove/exchange/pairTableProjection";

import styles from "@styles/app.module.css";

import {
  FailureAlert,
  FailureRecoveryButton,
  START_PAGE_LABEL,
} from "./RunSurface";
import {
  RunHeading,
  RunSectionTail,
  useRunHeadingFocus,
} from "./RunSectionTail";
import { acceptorRetryAllowed } from "./useAcceptorExchange";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { ExchangeRun } from "./exchangeRun";
import type { ReactNode } from "react";
import type { RunFailure } from "./runFailure";
import type { RunOutputs } from "@psi/runOutputs";
import type { RunSectionParts } from "./RunSectionTail";

/** What each app's acceptor section takes from the accept screen and passes
 * on. */
export interface AcceptorExchangeSectionProps {
  invitation: AcceptableInvitation;
  run: ExchangeRun;
  outputs: RunOutputs | undefined;
  failure: RunFailure | undefined;
  /** The run's accumulated non-fatal warnings (the driver's `onWarning` slot),
   * rendered through the shared alert as the inviter seat renders them. These
   * survive a failure: a preflight warning the failure may have followed from must
   * not vanish with the run. */
  runWarnings: ReadonlyArray<string>;
  /** The run's relayed information lines, shown beside the warnings. */
  runNotices?: ReadonlyArray<string>;
  onTryAgain: () => void;
  /** Return to the confirm-columns step with every setting intact -- the
   * recovery of a prepare-time config failure and of one fixed in the SFTP
   * connection, since the acceptor sets its own settings and its SFTP
   * connection there. */
  onFixColumns: () => void;
  /** Leave for a fresh invitation (the start-over link) or a new exchange (the
   * completion workfoot), discarding a console run so its single slot frees. A
   * no-op on a browser run. */
  onAbandon: () => void;
}

/**
 * The acceptor's run/completion work column, re-using the shared run furniture
 * ({@link RunSurface}) with the acceptor's own vocabulary. Unlike the
 * inviter, the acceptor has no share phase: it dials on arrival, so the column
 * opens at the running screen and ends at the completion panel. The status
 * panel spans both from one stable mount so its live region persists.
 *
 * The run's own non-fatal warnings -- the console's rendezvous preflight among
 * them -- show through the shared {@link RunWarningsAlert}, which a failure
 * does not clear.
 *
 * A failed run renders the failure vocabulary's alert for its category, each
 * with its one concrete way forward -- an acceptor seat cannot mint, so every
 * non-retryable recovery is a link to the quick path to paste a fresh
 * invitation, and a config fault returns to the confirm-columns step. A fault
 * no settings change resolves takes the fresh-invitation link instead, named
 * for the start page where the console no longer holds the invitation. A
 * failure fixed in this party's SFTP connection or TURN key offers no fresh
 * invitation, one fixed by opening the run's files offers one only where the
 * invitation expired before a retry, and one whose step is outside this app
 * offers no action, or the start page alone. Each app passes in what only it
 * shows.
 */
export function AcceptorExchangeSection({
  invitation,
  run,
  outputs,
  failure,
  runWarnings,
  runNotices = [],
  onTryAgain,
  onFixColumns,
  onAbandon,
  freshInvitationNote,
  recoveryHeldReason,
  heldRun,
  runNotice,
  stoppedHeading = "Exchange stopped",
  keepOpen,
  runOutlivesPage = false,
  failureLead,
  beforeRetry,
  afterRetry,
  retryLabel = "Try again",
  failureEnd,
  recordConfirm,
  discardFolder,
  ...tail
}: AcceptorExchangeSectionProps &
  RunSectionParts & {
    /** Shown above the link to a fresh invitation. */
    freshInvitationNote?: ReactNode;
    /** Why no way on from a failure can be chosen yet. */
    recoveryHeldReason?: string | undefined;
  }) {
  const phase = outputs !== undefined ? "done" : "running";
  const recovering =
    heldRun !== undefined && (heldRun.reattaching || heldRun.reattachedRun);
  const recovery = {
    heldReason: recoveryHeldReason,
    recordConfirm,
    folder: discardFolder,
  };

  // A failure the hook will not retry routes to the fresh-invitation link.
  const invitationRuns = acceptorRetryAllowed(
    invitation.terms.expires,
    new Date(),
  );
  const retryable = failure?.retry === "offered" && invitationRuns;
  // A shared name and the SFTP connection are changed on the columns step too,
  // so each returns there beside the retry while the invitation can still run.
  const columnsCanResolve =
    (failure?.category === "config" &&
      failure.opensFilesAgain !== true &&
      failure.settingsCannotResolve !== true &&
      failure.changeTurnKeyStep === undefined) ||
    ((failure?.sharedName === true || failure?.connectionMayResolve === true) &&
      retryable);
  const offersFreshInvitation =
    failure !== undefined &&
    !retryable &&
    failure.connectionLost !== true &&
    failure.changeSftpConnection !== true &&
    (failure.opensFilesAgain !== true || failure.retry === "offered") &&
    (failure.changeTurnKeyStep === undefined || !invitationRuns) &&
    failure.stepOutsideApp !== true &&
    (failure.category === "security" ||
      failure.category === "exchange" ||
      (failure.category === "config" &&
        (!columnsCanResolve || failure.invitationMayResolve === true)));

  // The h1 takes focus on mount: the acceptor pressed "Start exchange",
  // whose button unmounts, and the console host does not drive focus for this
  // step, so a keyboard or screen-reader user lands on the run screen.
  const headingRef = useRunHeadingFocus({
    phase,
    failure,
    heldRun,
    focusOnMount: true,
  });

  const title = failure !== undefined ? stoppedHeading : "Exchange in progress";

  if (heldRun?.reattachedRun === true && failure !== undefined)
    return heldRun.failed(retryable ? onTryAgain : undefined);

  const matchingLine = run.matching && describeResolvedMatching(run.matching);

  return (
    <>
      <RunHeading
        ref={headingRef}
        title={title}
        heldRun={heldRun}
        outputs={outputs}
        warnings={runWarnings}
      />
      {/* Run status rather than a notice: the pair the terms exchange fixed
          is shown beneath the heading from the moment it is known until the
          run completes, where a party turned deduplication on. */}
      {phase !== "done" && matchingLine !== undefined && (
        <p className={styles.sub}>{matchingLine}</p>
      )}
      {runNotice}
      {failure !== undefined && (
        <FailureAlert failure={failure} underStoppedHeading>
          {failureLead}
          {retryable && (
            <>
              {beforeRetry}
              <FailureRecoveryButton
                label={retryLabel}
                onAct={onTryAgain}
                {...recovery}
              />
              {afterRetry}
            </>
          )}
          {/* A prepare-time fault in this party's own settings, a name it
              likely shares with its partner, or an SFTP connection that may
              be wrong: the acceptor changes it on the
              confirm-columns step with every input intact. */}
          {columnsCanResolve && (
            <FailureRecoveryButton
              label="Back to your columns"
              onAct={onFixColumns}
              {...recovery}
            />
          )}
          {offersFreshInvitation && (
            <>
              {freshInvitationNote}
              <FailureRecoveryButton
                label={
                  failure.invitationNotHeld === true
                    ? START_PAGE_LABEL
                    : "Start over with a fresh invitation"
                }
                onAct={onAbandon}
                to="/quick"
                {...recovery}
              />
            </>
          )}
          {failure.offersStartPage === true && (
            <FailureRecoveryButton
              label={START_PAGE_LABEL}
              onAct={onAbandon}
              to="/quick"
              {...recovery}
            />
          )}
          {failureEnd}
        </FailureAlert>
      )}
      {/* The callout drops the moment a failure lands (the run it describes has
          torn down), so it outlives no failure. */}
      {phase === "running" && failure === undefined && !recovering && (
        <div className={styles.callout}>
          {!runOutlivesPage && (
            <p className={styles.calloutLead}>Keep this tab open.</p>
          )}
          {keepOpen.map((paragraph, index) => (
            <p key={index} className={styles.small}>
              {paragraph}
            </p>
          ))}
        </div>
      )}
      <RunSectionTail
        run={run}
        outputs={outputs}
        failure={failure}
        warnings={runWarnings}
        notices={runNotices}
        heldRun={heldRun}
        discardFolder={discardFolder}
        onAbandon={onAbandon}
        {...tail}
      />
    </>
  );
}
