import { useEffect, useState } from "react";

import { Switch } from "@mantine/core";

import { describeResolvedMatching } from "@alcove/core/pairTableProjection";

import { DEFAULT_RELAY_SWITCH_LABEL } from "@psi/transport/defaultRelaySwitch";
import { PartnerCertificateTrust } from "@console/PartnerCertificateTrust";
import { moveOutOfWorkingFolderStep } from "@console/consoleInvitationModel";
import styles from "@styles/app.module.css";

import {
  BROWSER_RUN_KEEP_OPEN_BODY,
  CHANGE_SFTP_CONNECTION_LABEL,
  CONNECTION_LOST_HEADING,
  FailureAlert,
  FailureRecoveryButton,
  GoneRunFiles,
  ReattachNotice,
  ReattachedRunFailed,
  SERVER_JOB_KEEP_OPEN_BODY,
  StartPageLink,
  leftBehindConfirm,
  serverJobPeerWindowBody,
  untakenRecordConfirm,
  useDownloadsLeftBehind,
} from "./RunSurface";
import { RunSectionTail, useRunHeadingFocus } from "./RunSectionTail";
import { reattachHeading, runReattachView } from "./reattachedRunState";
import { endedByFailure } from "./runFailure";
import { useBeforeUnloadPrompt } from "./useUnloadGuard";
import { useDiscardFolder } from "./discardFolder";
import { useJobExchangeRecordOffer } from "./useJobExchangeRecordOffer";
import { useRunSecretRetry } from "./useRunSecretRetry";

import { CHANGE_CONNECTION_SETTINGS_LABEL } from "./webFailureRemedy";
import { DEFAULT_RELAY_SWITCH_HELP } from "./ExchangeConnectionSettings";

import { acceptorRetryAllowed } from "./useAcceptorExchange";

import type { AvailableRecordOffer, RunOutputs } from "@psi/runOutputs";
import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { ExchangeRun } from "./exchangeRun";
import type { JobRunStatus } from "@psi/jobClient/serverJobExchangeDriver";
import type { PartnerCertificateTrustEnding } from "@psi/jobClient/partnerCertificateTrustClient";
import type { ReactNode } from "react";
import type { RunFailure } from "./runFailure";
import type { RunSecret } from "./useRunSecretRetry";

/** What the alert says beside {@link CHANGE_SFTP_CONNECTION_LABEL}, which goes
 * back to the columns step, where the acceptor's SFTP connection is set. */
export const CHANGE_SFTP_CONNECTION_ACCEPTOR_BODY =
  "The invitation stays valid until it expires.";

/** What the alert says beside the fresh-invitation link on the console, where
 * the files the accepted invitation has in the working folder stay: `alcove
 * accept` takes the next invitation into them, and refuses one with another
 * channel or terms their runs would not take. */
export const CONSOLE_FRESH_INVITATION_BODY =
  "Any alcove.yaml and .alcove.key of this invitation stay in your working " +
  "folder. To set up a different exchange, " +
  `${moveOutOfWorkingFolderStep()} first.`;

/** The callout body while the console checks a WebRTC invitation against the
 * operator's file, before the run exists: leaving the page then loses it. */
export const CONSOLE_ACCEPT_CHECK_BODY =
  "The console is checking the invitation against your file.";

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
 * failure fixed in this party's SFTP connection returns to the confirm-columns
 * step too, where that connection is set, and offers no fresh invitation; a
 * refused TURN key returns to the review step; one whose step is outside this
 * app offers no action. A run that did not connect with this site's relay
 * server switched off shows that switch beside its retry, and turned on there
 * the same launch runs again with it. No failure clears any operator input but a secret typed
 * for the run ({@link RunSecret}), which the retry asks for again.
 */
export function AcceptorExchangeSection({
  invitation,
  run,
  outputs,
  failure,
  runRecord,
  runWarnings,
  runNotices = [],
  serverJob,
  peerTimeoutMs,
  jobId,
  reattached,
  reattaching,
  runSecret,
  onTryAgain,
  onTryAgainWithDefaultRelay,
  onFixColumns,
  onChangeConnectionSettings,
  onPartnerCertificateAnswered,
  onAbandon,
  serverRefusalNotice,
}: {
  invitation: AcceptableInvitation;
  run: ExchangeRun;
  outputs: RunOutputs | undefined;
  failure: RunFailure | undefined;
  /** The exchange record a failed in-browser run holds (`useFailedRunRecord`),
   * offered in the record panel a console run's record takes; undefined on
   * every other run. */
  runRecord: AvailableRecordOffer | undefined;
  /** The run's accumulated non-fatal warnings (the driver's `onWarning` slot),
   * rendered through the shared alert as the inviter seat renders them. These
   * survive a failure: a preflight warning the failure may have followed from must
   * not vanish with the run. */
  runWarnings: ReadonlyArray<string>;
  /** The run's relayed information lines, shown beside the warnings. */
  runNotices?: ReadonlyArray<string>;
  /** Whether this accept executes on the console (a server-job run)
   * rather than in this browser. On the console the CLI child conducts the
   * exchange while the tab stays open, so the keep-open callout names the running
   * exchange the tab is holding. */
  serverJob: boolean;
  /** The peer timeout the operator set for this run, or undefined for the
   * channel's default; the peer-window callout states it. */
  peerTimeoutMs: number | undefined;
  /** The console job id of a server-job accept, once created. Threads the run's
   * job to the recurring hand-off panel; undefined on a browser accept. */
  jobId: string | undefined;
  /** The live status of the exchange this accept re-attached to on a busy (409)
   * create, or undefined on a fresh run. When set, the surface heads with
   * recovery-style copy (it is watching an exchange the console already held,
   * not a fresh one) and drops the fresh-run keep-open framing, while keeping the
   * completion affordances -- the results summary and the recurring hand-off -- so
   * the operator still sees their run's outcome and graduation. */
  reattached: JobRunStatus | undefined;
  /** True during the brief interim between a busy (409) create being detected and
   * the liveness probe settling: the surface suppresses the fresh-run framing and
   * shows a reconnecting notice, before it resolves to the recovery view or the
   * run's alert. */
  reattaching: boolean;
  /** The secret typed for this run in this browser, an SFTP password or a TURN
   * key's API token; omitted where the run takes none. */
  runSecret?: RunSecret;
  onTryAgain: () => void;
  /** Run the same launch again with this site's relay server on. */
  onTryAgainWithDefaultRelay: () => void;
  /** Return to the confirm-columns step with every setting intact -- the
   * recovery of a prepare-time config failure and of one fixed in the SFTP
   * connection, since the acceptor sets its own settings and its SFTP
   * connection there. */
  onFixColumns: () => void;
  /** Return to the review step with every setting intact, where a refused TURN
   * key's id is changed. */
  onChangeConnectionSettings: () => void;
  /** Record the console's answer to trusting the presented partner certificate
   * of a refused run, which decides whether the retry is offered. */
  onPartnerCertificateAnswered: (
    outcome: PartnerCertificateTrustEnding,
  ) => void;
  /** Discard the current server-job exchange (cancel-if-running + DELETE), fired as
   * the operator leaves for a fresh invitation (the start-over link) or a new
   * exchange (the completion workfoot), so the console's single slot frees. A
   * no-op on a browser run. */
  onAbandon: () => void;
  /** The wait of an SFTP run in this browser whose server refused the relay's
   * connection (`useServerRefusalNotice`), rendered through every phase. */
  serverRefusalNotice?: ReactNode;
}) {
  const phase = outputs !== undefined ? "done" : "running";
  const connectionLost = failure?.connectionLost === true;
  const runGone = failure?.runGone === true;
  const settled = phase === "done" || endedByFailure(failure);

  // Where this run's exchange record stands on the console -- the one ask that
  // both offers the record and decides whether the failure recoveries, each of
  // which DELETEs the run's folder, confirm before doing so.
  const jobRecordOffer = useJobExchangeRecordOffer(
    serverJob ? jobId : undefined,
    settled && outputs?.record === undefined,
  );
  // Leaving a run the console no longer has discards nothing.
  const recordConfirm = runGone
    ? undefined
    : untakenRecordConfirm(jobRecordOffer);
  const discardFolder = useDiscardFolder(
    serverJob ? jobId : undefined,
    settled,
  );
  // A failed browser run's record confirms nothing on recovery: the confirm
  // speaks of the console's folder, and the panel itself states what discards
  // this page's copy.
  const recordOffer = runRecord ?? jobRecordOffer;

  const reattach = runReattachView({
    reattached,
    reattaching,
    failed: failure !== undefined,
    hasOutputs: outputs !== undefined,
  });
  const { reattachedRun, reattachState, recovering } = reattach;

  const { leftBehind, onDownload } = useDownloadsLeftBehind(outputs);
  useBeforeUnloadPrompt(
    !serverJob && phase === "done" && leftBehind.length > 0,
  );

  // A failure the hook will not retry routes to the fresh-invitation link.
  const invitationRuns = acceptorRetryAllowed(
    invitation.terms.expires,
    new Date(),
  );
  const retryable = failure?.retry === "offered" && invitationRuns;
  // A shared name is changed on the columns step too, so it returns there
  // beside the retry while the invitation can still run.
  const columnsCanResolve =
    (failure?.category === "config" &&
      failure.settingsCannotResolve !== true &&
      failure.changeTurnKeyStep === undefined) ||
    (failure?.sharedName === true && retryable);
  // A failure fixed in this party's SFTP connection is fixed on the columns
  // step; a fresh invitation names the same server.
  const connectionCanResolve = failure?.changeSftpConnection === true;
  const [relayTurnedOn, setRelayTurnedOn] = useState(false);
  useEffect(() => {
    setRelayTurnedOn(false);
  }, [failure]);
  const offersDefaultRelay = failure?.offersDefaultRelay === true && retryable;
  const secretRetry = useRunSecretRetry(
    runSecret,
    offersDefaultRelay && relayTurnedOn
      ? onTryAgainWithDefaultRelay
      : onTryAgain,
  );
  const changeTurnKeyStep = invitationRuns
    ? failure?.changeTurnKeyStep
    : undefined;
  const offersFreshInvitation =
    failure !== undefined &&
    !retryable &&
    !connectionLost &&
    !connectionCanResolve &&
    changeTurnKeyStep === undefined &&
    failure.stepOutsideApp !== true &&
    (failure.category === "security" ||
      failure.category === "exchange" ||
      (failure.category === "config" &&
        (!columnsCanResolve || failure.invitationMayResolve === true)));

  // A console accept runs `alcove accept` inside the create, and the job has
  // no record to recover until that create returns its id.
  const checkingInvitation = serverJob && jobId === undefined;

  // The h1 takes focus on mount: the acceptor pressed "Start exchange",
  // whose button unmounts, and the console host does not drive focus for this
  // step, so a keyboard or screen-reader user lands on the run screen.
  const headingRef = useRunHeadingFocus({
    phase,
    failure,
    reattaching,
    reattachedRun,
    focusOnMount: true,
  });

  const title =
    reattachHeading(reattach) ??
    (phase === "done"
      ? "Exchange complete"
      : connectionLost
        ? CONNECTION_LOST_HEADING
        : failure !== undefined
          ? "Exchange stopped"
          : "Exchange in progress");

  if (reattachedRun && failure !== undefined)
    return (
      <ReattachedRunFailed
        failure={failure}
        onStartOwn={retryable ? onTryAgain : undefined}
        recordConfirm={recordConfirm}
        folder={discardFolder}
      />
    );

  return (
    <>
      <h1 tabIndex={-1} ref={headingRef}>
        {title}
      </h1>
      {/* Run status rather than a notice: the pair the terms exchange fixed
          is shown beneath the heading from the moment it is known until the
          run completes. */}
      {phase !== "done" && run.matching !== undefined && (
        <p className={styles.sub}>{describeResolvedMatching(run.matching)}</p>
      )}
      <ReattachNotice
        reattaching={reattaching}
        reattachedRun={reattachedRun}
        state={reattachState}
      />
      {serverRefusalNotice}
      {failure !== undefined && (
        <FailureAlert failure={failure}>
          {runGone && <GoneRunFiles folder={discardFolder} />}
          {(connectionLost || runGone) && <StartPageLink />}
          {serverJob &&
            jobId !== undefined &&
            failure.partnerCertificate !== undefined && (
              <PartnerCertificateTrust
                jobId={jobId}
                refused={failure.partnerCertificate}
                answer={failure.partnerCertificateAnswer}
                openedRun={failure.openedConfigurationRun === true}
                onAnswered={onPartnerCertificateAnswered}
              />
            )}
          {failure.partnerNoShow === true && retryable && (
            <p>
              {invitation.endpoint.channel === "sftp"
                ? "Agree on a time with your partner, then choose Keep " +
                  "waiting. If they can no longer run this exchange, ask " +
                  "them for a new invitation."
                : "Ask your partner to open their invitation page again, " +
                  "then choose Keep waiting. If they no longer have it, ask " +
                  "them for a new invitation."}
            </p>
          )}
          {retryable && failure.retryStep !== undefined && (
            <p>{failure.retryStep}</p>
          )}
          {offersDefaultRelay && (
            <Switch
              label={DEFAULT_RELAY_SWITCH_LABEL}
              description={DEFAULT_RELAY_SWITCH_HELP}
              checked={relayTurnedOn}
              mb="sm"
              onChange={(event) =>
                setRelayTurnedOn(event.currentTarget.checked)
              }
            />
          )}
          {retryable && secretRetry.field}
          {retryable && (
            <FailureRecoveryButton
              label={
                failure.partnerNoShow === true ? "Keep waiting" : "Try again"
              }
              onAct={secretRetry.retry}
              recordConfirm={recordConfirm}
              folder={discardFolder}
            />
          )}
          {retryable && failure.offersConnectionSettings === true && (
            <FailureRecoveryButton
              label={CHANGE_CONNECTION_SETTINGS_LABEL}
              onAct={onChangeConnectionSettings}
              recordConfirm={recordConfirm}
              folder={discardFolder}
            />
          )}
          {/* A prepare-time fault in this party's own settings, or a name it
              likely shares with its partner: the acceptor changes it on the
              confirm-columns step with every input intact. */}
          {columnsCanResolve && (
            <FailureRecoveryButton
              label="Back to your columns"
              onAct={onFixColumns}
              recordConfirm={recordConfirm}
              folder={discardFolder}
            />
          )}
          {changeTurnKeyStep !== undefined && (
            <>
              <p>{changeTurnKeyStep}</p>
              <FailureRecoveryButton
                label={CHANGE_CONNECTION_SETTINGS_LABEL}
                onAct={onChangeConnectionSettings}
                recordConfirm={recordConfirm}
                folder={discardFolder}
              />
            </>
          )}
          {offersFreshInvitation && (
            <>
              {serverJob && jobId !== undefined && (
                <p>{CONSOLE_FRESH_INVITATION_BODY}</p>
              )}
              <FailureRecoveryButton
                label={
                  failure.invitationNotHeld === true
                    ? "Go to start page"
                    : "Start over with a fresh invitation"
                }
                onAct={onAbandon}
                to="/quick"
                recordConfirm={recordConfirm}
                folder={discardFolder}
              />
            </>
          )}
          {connectionCanResolve && (
            <>
              <p>{CHANGE_SFTP_CONNECTION_ACCEPTOR_BODY}</p>
              <FailureRecoveryButton
                label={CHANGE_SFTP_CONNECTION_LABEL}
                onAct={onFixColumns}
                recordConfirm={recordConfirm}
                folder={discardFolder}
              />
            </>
          )}
        </FailureAlert>
      )}
      {/* The callout drops the moment a failure lands (the run it describes has
          torn down), so it outlives no failure. On a server-job accept the
          console conducts the run and the tab only watches it: leaving does not
          stop it, and the recovery panel is the way back. An in-browser accept
          ends for both parties if this tab closes. */}
      {phase === "running" && failure === undefined && !recovering && (
        <div className={styles.callout}>
          <p className={styles.calloutLead}>Keep this tab open.</p>
          {checkingInvitation ? (
            <p className={styles.small}>{CONSOLE_ACCEPT_CHECK_BODY}</p>
          ) : serverJob ? (
            <>
              <p className={styles.small}>{SERVER_JOB_KEEP_OPEN_BODY}</p>
              <p className={styles.small}>
                {serverJobPeerWindowBody(
                  invitation.endpoint.channel,
                  peerTimeoutMs,
                )}
              </p>
            </>
          ) : (
            <p className={styles.small}>{BROWSER_RUN_KEEP_OPEN_BODY}</p>
          )}
        </div>
      )}
      <RunSectionTail
        run={run}
        outputs={outputs}
        failure={failure}
        warnings={runWarnings}
        notices={runNotices}
        done={phase === "done"}
        serverJob={serverJob}
        jobId={jobId}
        recordOffer={recordOffer}
        discardFolder={discardFolder}
        onDownload={onDownload}
        leaveConfirm={leftBehindConfirm(leftBehind)}
        onAbandon={onAbandon}
      />
    </>
  );
}
