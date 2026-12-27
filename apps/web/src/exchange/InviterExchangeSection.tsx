import { useEffect, useId, useState } from "react";

import { Alert, Button } from "@mantine/core";
import { IconAlertTriangle, IconInfoCircle } from "@tabler/icons-react";

import { describeResolvedMatching } from "@alcove/core/pairTableProjection";

import {
  OPENED_EXCHANGE_CONTINUES,
  REOPEN_CONFIGURATION_LABEL,
} from "@console/mountedConfiguration";
import { dateTimeLabel, invitationUsable } from "@psi/formatting";
import { ConfigurationSaveWarnings } from "@console/MountedConfigurationCard";
import { PartnerCertificateTrust } from "@console/PartnerCertificateTrust";
import { RelayCheckPanel } from "@console/RelayCheckPanel";
import { TermsChangeRecovery } from "@console/TermsChangeRecovery";
import { mintedInvitation } from "@psi/invitation";
import { moveOutOfWorkingFolderStep } from "@console/consoleInvitationModel";
import styles from "@styles/app.module.css";

import { isConsoleBuild } from "@utils/clientConfig";

import { awaitingPartner } from "./exchangeRun";
import { invitationMessage } from "./invitationMessage";
import { invitationReach } from "./invitationReach";
import { inviterRelayCheckShown } from "./inviterRelayCheckModel";

import {
  BROWSER_RUN_KEEP_OPEN_BODY,
  CHANGE_SFTP_CONNECTION_LABEL,
  CONNECTION_LOST_HEADING,
  CopyRow,
  FailureAlert,
  FailureRecoveryButton,
  GoneRunFiles,
  ReattachNotice,
  ReattachedRunFailed,
  SERVER_JOB_KEEP_OPEN_BODY,
  StartPageLink,
  browserListeningBody,
  leftBehindConfirm,
  untakenRecordConfirm,
  useDownloadsLeftBehind,
} from "./RunSurface";
import { RunSectionTail, useRunHeadingFocus } from "./RunSectionTail";
import { reattachHeading, runReattachView } from "./reattachedRunState";
import { CLOUDFLARE_RELAY_NOT_CHECKED } from "./exchangeRelayCheckModel";
import { InvitationFileDownload } from "./InvitationFileDownload";
import { InviterRelayCheck } from "./InviterRelayCheck";
import { endedByFailure } from "./runFailure";
import { useBeforeUnloadPrompt } from "./useUnloadGuard";
import { useDiscardFolder } from "./discardFolder";
import { useJobExchangeRecordOffer } from "./useJobExchangeRecordOffer";
import { useRunSecretRetry } from "./useRunSecretRetry";

import type { AvailableRecordOffer, RunOutputs } from "@psi/runOutputs";
import type { ConfigurationRewrites } from "@console/ConfigurationRewriteButton";
import type { ExchangeRun } from "./exchangeRun";
import type { InviterRunBasis } from "@psi/invitation";
import type { JobRunStatus } from "@psi/jobClient/serverJobExchangeDriver";
import type { PartnerCertificateTrustEnding } from "@psi/jobClient/partnerCertificateTrustClient";
import type { ReactNode } from "react";
import type { RunFailure } from "./runFailure";
import type { RunRelayWatch } from "@psi/transport/runRelayWatch";
import type { RunSecret } from "./useRunSecretRetry";

/** The share screen's control that discards a waiting invitation for a new
 * one. */
export const REPLACE_INVITATION_LABEL = "Replace this invitation";

/** What the share screen says beside the invitation link, for a partner whose
 * mail may rewrite it. */
export const LINK_REWRITING_MAIL_NOTE =
  "Some email programs rewrite links. If yours does, send the invitation " +
  "file instead.";

/** What the share screen says beside {@link REPLACE_INVITATION_LABEL}. */
export const REPLACE_INVITATION_BODY =
  "To change the terms or the relays, replace this invitation. Its link " +
  "stops working, and you go back to Review & create with your choices kept.";

/** {@link REPLACE_INVITATION_BODY} on the console, whose invitation's files
 * stay in the working folder, where `alcove invite` refuses to create the
 * next invitation over them. */
export const CONSOLE_REPLACE_INVITATION_BODY =
  `${REPLACE_INVITATION_BODY} Before you create the new one, ` +
  `${moveOutOfWorkingFolderStep()}.`;

/** What the alert says beside {@link CHANGE_SFTP_CONNECTION_LABEL}, which goes
 * back to Review & create, where the inviter's SFTP connection is set. */
export const CHANGE_SFTP_CONNECTION_INVITER_BODY =
  "Changing the SFTP connection replaces this invitation: its link " +
  "stops working, and you go back to Review & create with your choices " +
  "kept. Send your partner the new invitation.";

/**
 * The inviter's post-create work column, through the run's three phases: the
 * share screen (copy artifacts, one-time-secret guidance, expiry) while the
 * browser listens for the partner, the running screen once a protocol stage
 * begins, and the completion panel with the downloads and their caveats. The
 * status panel spans all three from one stable mount so its live region
 * persists. A failed run renders the failure vocabulary's alert for its
 * category, each with its one concrete way forward; no failure clears what
 * the operator authored.
 */
export function InviterExchangeSection({
  invitation,
  inviterName,
  run,
  outputs,
  failure,
  runRecord,
  warnings,
  notices = [],
  partnerAcceptsByCli,
  shareLink = true,
  webAppPartner = false,
  onDownloadAcceptKit,
  keptFilesNotice,
  startSaveWarnings = [],
  serverJob,
  continuesOpenedExchange = false,
  relayCheckOffered = false,
  jobId,
  reattached,
  reattaching,
  peerWindowBody,
  listeningUntil,
  relayWatch,
  resumableAfterReload = false,
  resumed = false,
  runSecret,
  onTryAgain,
  tryAgainHeldReason,
  onStartOver,
  onReplaceInvitation,
  onReopenConfiguration,
  reopenHeldReason,
  rewrites,
  onTermsApplied,
  onTermsApplyUnconfirmed,
  onPartnerCertificateAnswered,
  onPartnerCertificateUnconfirmed,
  onAbandon,
  serverRefusalNotice,
}: {
  invitation: InviterRunBasis;
  /** The name the inviter gave, which signs the message offered for a
   * browser partner. */
  inviterName: string;
  run: ExchangeRun;
  outputs: RunOutputs | undefined;
  failure: RunFailure | undefined;
  /** The exchange record a failed in-browser run holds (`useFailedRunRecord`),
   * offered in the record panel a console run's record takes; undefined on
   * every other run. */
  runRecord: AvailableRecordOffer | undefined;
  /** The run's accumulated non-fatal warnings (the driver's `onWarning` slot),
   * rendered beside the status panel through every phase. */
  warnings: ReadonlyArray<string>;
  /** The run's information lines, shown beside the warnings. */
  notices?: ReadonlyArray<string>;
  /** Whether the partner accepts through the command-line tool (the CLI
   * transports' server-job runs), whose accept takes the bare code -- the
   * share screen then offers the code beside the link. A browser partner
   * needs only the link: the accept form swallows a pasted deep link whole
   * (readInvitationText), so the bare code adds nothing but a second secret to
   * leave on screen. */
  partnerAcceptsByCli: boolean;
  /** Whether the invitation's link is one to share. False for a console
   * WebRTC exchange set up with a coordination server's own address, which
   * names no web app for the link to open in, so the code alone is offered. */
  shareLink?: boolean;
  /** Whether the partner of a code-carrying invitation may also accept in the
   * Alcove web app (a console WebRTC exchange), which the screen then says. */
  webAppPartner?: boolean;
  /** Write the partner's accept kit -- the printable instruction sheet sent
   * alongside the invitation -- to the operator's disk. Omitted wherever no kit
   * applies: a WebRTC partner accepts in their browser and needs none, and the
   * hosted build's CLI transports mint on the save surface rather than here. */
  onDownloadAcceptKit?: () => void;
  /** The line saying the console created the invitation from an
   * `alcove.yaml` already in its working folder, shown with the invitation;
   * omitted for every other invitation. */
  keptFilesNotice?: string;
  /** What saving the opened configuration before this run warned of. */
  startSaveWarnings?: ReadonlyArray<string>;
  /** Whether this run executes on the console (a server-job run) rather
   * than in this browser. On the console the CLI child conducts the exchange
   * while the tab stays open, so the keep-open callout names the running exchange
   * the tab is holding rather than a browser listener. */
  serverJob: boolean;
  /** Whether the run continues the exchange the opened configuration set up,
   * under the key file beside it. The screen then holds no invitation: the
   * share block gives way to a line saying so. */
  continuesOpenedExchange?: boolean;
  /** Whether a failed attempt offers the console's relay check beside the
   * retry: a console WebRTC run, whose files stay in the working folder. */
  relayCheckOffered?: boolean;
  /** The console job id of a server-job run, once created. Threads the run's job
   * to the recurring hand-off panel; undefined on a browser run. */
  jobId: string | undefined;
  /** The live status of the exchange this run re-attached to on a busy (409)
   * create, or undefined on a fresh run. When set, the surface heads with
   * recovery-style copy (it is watching an exchange the console already held,
   * not a fresh one) and drops the fresh-run share / keep-open framing, while
   * keeping the completion affordances -- the results summary and the recurring
   * hand-off -- so the operator still sees their run's outcome and graduation. */
  reattached: JobRunStatus | undefined;
  /** True during the brief interim between a busy (409) create being detected and
   * the liveness probe settling: the surface suppresses the fresh-run share block
   * and shows a reconnecting notice, before it resolves to the recovery view or
   * the run's alert. */
  reattaching: boolean;
  /** The peer-window callout a server-job run shows while it waits for the
   * partner (`serverJobPeerWindowBody` for the run's channel and peer timeout);
   * undefined on a browser run, which has no such callout. */
  peerWindowBody?: string;
  /** When this browser stops waiting for the partner, once it is listening;
   * undefined before then and on a server-job run. */
  listeningUntil?: Date;
  /** The browser run's own relay connections, which the relay check reads;
   * undefined before the run reaches them and on a server-job run. */
  relayWatch?: RunRelayWatch;
  /** Whether a reload offers this invitation back to wait on again. */
  resumableAfterReload?: boolean;
  /** Whether this run waits again on an invitation created before a reload,
   * which heads the share screen as a wait rather than a fresh invitation. */
  resumed?: boolean;
  /** The secret typed for this run in this browser, an SFTP password or a TURN
   * key's API token; omitted where the run takes none. */
  runSecret?: RunSecret;
  onTryAgain: () => void;
  /** Why the run cannot be tried again yet: a start is under way, or the
   * console is still changing the opened configuration, or did not confirm a
   * change to it. */
  tryAgainHeldReason?: string | undefined;
  onStartOver: () => void;
  /** Discard the invitation while it waits for the partner, so its link no
   * longer connects, and return to Review & create with the settings kept.
   * Omitted where the page no longer holds those settings; the share screen
   * then offers no replace control. */
  onReplaceInvitation?: () => void;
  /** Leave a run whose partner's changed terms were applied to the mounted
   * configuration, or which was refused over a file naming another SFTP
   * server, for Review & create, with that configuration opened again so the
   * next run is composed from what it now holds. */
  onReopenConfiguration: () => void;
  /** Why this run or its invitation cannot yet be left for Review & create,
   * with the configuration opened again or not: a start is under way. */
  reopenHeldReason?: string | undefined;
  /** How the page makes the writes to the opened configuration that a
   * stopped run's step offers. */
  rewrites?: ConfigurationRewrites;
  /** Told that the console applied the partner's changed terms to the file,
   * also once this section is left. */
  onTermsApplied?: () => void;
  /** Hold the opened configuration's steps: the console did not confirm
   * whether it applied the partner's changed terms to the file. */
  onTermsApplyUnconfirmed?: () => void;
  /** Record the console's answer to trusting the presented partner certificate
   * of a refused run, which decides whether the retry is offered. */
  onPartnerCertificateAnswered: (
    outcome: PartnerCertificateTrustEnding,
  ) => void;
  /** Hold the opened configuration's steps: the console did not confirm
   * whether it pinned the presented fingerprint in the file. */
  onPartnerCertificateUnconfirmed?: () => void;
  /** Discard the current server-job exchange (cancel-if-running + DELETE), fired
   * as the operator leaves for a fresh exchange from the completion workfoot, so
   * the console's single slot frees for the next one. A no-op on a browser run
   * (no console job). */
  onAbandon: () => void;
  /** The wait of an SFTP run in this browser whose server refused the relay's
   * connection (`useServerRefusalNotice`), rendered through every phase. */
  serverRefusalNotice?: ReactNode;
}) {
  const phase =
    outputs !== undefined ? "done" : awaitingPartner(run) ? "share" : "running";
  const connectionLost = failure?.connectionLost === true;
  const runGone = failure?.runGone === true;
  const settled = phase === "done" || endedByFailure(failure);

  // Where this run's exchange record stands on the console. Asked only once the
  // run has settled and only where the completion downloads are not already
  // holding the pair, so the ordinary successful run makes no second request. The
  // one answer drives both the record panel and whether the failure recoveries --
  // each of which DELETEs the run's folder -- confirm before doing so.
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

  // A retry is genuine only while the invitation can still be accepted:
  // re-listening on a lapsed credential cannot succeed, so an expired
  // exchange failure routes to start-over and stops advertising the link. A
  // run of the opened configuration has no invitation to lapse.
  const minted = mintedInvitation(invitation);
  const retryable =
    failure?.retry === "offered" &&
    (minted === undefined || invitationUsable(minted.expires, new Date()));

  // Every non-retryable failure except output (whose exchange already succeeded, so
  // nothing here may invite a re-run) and one whose step is outside this app offers
  // exactly one recovery back to Review & create with every input intact: a fresh
  // invitation via start-over, or, where the fix is in the SFTP connection, that
  // connection set there.
  //
  // Once the partner's changed terms are applied to the mounted configuration,
  // the terms-change recovery's own control is the way forward: starting over
  // without reopening the file would run the terms it no longer holds.
  const [termsApplied, setTermsApplied] = useState(false);

  useEffect(() => {
    setTermsApplied(false);
  }, [failure]);
  const { leftBehind, onDownload } = useDownloadsLeftBehind(outputs);
  useBeforeUnloadPrompt(
    !serverJob && phase === "done" && leftBehind.length > 0,
  );

  // An unanswered coordination server also offers a fresh invitation beside
  // the retry: changing it and starting over names a server that answers,
  // where waiting on the same one may never. So do a shared name and this
  // site's relay server left off, both set on Review & create. A fix in the
  // SFTP connection takes its own way back there instead: a fresh invitation
  // alone pins the same key and signs in the same way. A refused password is
  // typed again beside the retry, and a wrong username is changed there too.
  const connectionCanResolve =
    failure?.changeSftpConnection === true || failure?.passwordRefused === true;
  const secretRetry = useRunSecretRetry(runSecret, onTryAgain);
  const replaceHeldReasonId = useId();
  const offersStartOver =
    failure !== undefined &&
    !connectionLost &&
    !connectionCanResolve &&
    failure.stepOutsideApp !== true &&
    (!retryable ||
      failure.freshInvitationBesideRetry === true ||
      failure.sharedName === true) &&
    !termsApplied &&
    failure.reopensConfiguration !== true &&
    failure.category !== "output";

  // The console host moves focus to the h1 when the section mounts. Focus
  // moves again when the partner connects (the share block, which may hold
  // focus on a copy button, unmounts) and at completion.
  const headingRef = useRunHeadingFocus({
    phase,
    failure,
    reattaching,
    reattachedRun,
  });

  const invitationShown =
    phase === "share" &&
    minted !== undefined &&
    (failure === undefined || retryable || connectionLost) &&
    !recovering;
  const title =
    reattachHeading(reattach) ??
    (phase === "done"
      ? "Exchange complete"
      : failure !== undefined && !invitationShown
        ? connectionLost
          ? CONNECTION_LOST_HEADING
          : "Exchange stopped"
        : phase === "running"
          ? "Exchange in progress"
          : continuesOpenedExchange || resumed
            ? "Waiting for your partner"
            : "Your invitation is ready");

  if (reattachedRun && failure !== undefined)
    return (
      <ReattachedRunFailed
        failure={failure}
        onStartOwn={retryable ? onTryAgain : undefined}
        startOwnHeldReason={tryAgainHeldReason}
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
          {failure.termsChange !== undefined && (
            <TermsChangeRecovery
              termsChange={failure.termsChange}
              jobId={jobId}
              canApply={serverJob && continuesOpenedExchange}
              rewrites={rewrites}
              onApplied={() => {
                setTermsApplied(true);
                onTermsApplied?.();
              }}
              onUnconfirmed={onTermsApplyUnconfirmed}
              onReviewApplied={onReopenConfiguration}
              reviewHeldReason={reopenHeldReason}
            />
          )}
          {serverJob &&
            jobId !== undefined &&
            failure.partnerCertificate !== undefined && (
              <PartnerCertificateTrust
                jobId={jobId}
                refused={failure.partnerCertificate}
                answer={failure.partnerCertificateAnswer}
                openedRun={failure.openedConfigurationRun === true}
                rewrites={rewrites}
                onAnswered={onPartnerCertificateAnswered}
                onUnconfirmed={onPartnerCertificateUnconfirmed}
              />
            )}
          {failure.partnerNoShow === true && (
            <p>
              {retryable
                ? (minted === undefined
                    ? ""
                    : "Your invitation can still be accepted until " +
                      dateTimeLabel(new Date(minted.expires)) +
                      ". ") +
                  "Agree on a time with your partner, then choose Keep waiting."
                : "Your invitation has expired. Start over with a fresh " +
                  "invitation and send it to your partner."}
            </p>
          )}
          {retryable && failure.retryStep !== undefined && (
            <p>{failure.retryStep}</p>
          )}
          {retryable && secretRetry.field}
          {retryable && (
            <FailureRecoveryButton
              label={
                failure.partnerNoShow === true ? "Keep waiting" : "Try again"
              }
              onAct={secretRetry.retry}
              heldReason={tryAgainHeldReason}
              recordConfirm={recordConfirm}
              folder={discardFolder}
            />
          )}
          {retryable && relayCheckOffered && <RelayCheckPanel />}
          {failure.reopensConfiguration === true && (
            <FailureRecoveryButton
              label={REOPEN_CONFIGURATION_LABEL}
              onAct={onReopenConfiguration}
              heldReason={reopenHeldReason}
              recordConfirm={recordConfirm}
              folder={discardFolder}
            />
          )}
          {offersStartOver && (
            <FailureRecoveryButton
              label={
                continuesOpenedExchange
                  ? "Start over"
                  : "Start over with a fresh invitation"
              }
              onAct={onStartOver}
              heldReason={reopenHeldReason}
              recordConfirm={recordConfirm}
              folder={discardFolder}
            />
          )}
          {connectionCanResolve && (
            <>
              <p>{CHANGE_SFTP_CONNECTION_INVITER_BODY}</p>
              <FailureRecoveryButton
                label={CHANGE_SFTP_CONNECTION_LABEL}
                onAct={onStartOver}
                heldReason={reopenHeldReason}
                recordConfirm={recordConfirm}
                folder={discardFolder}
              />
            </>
          )}
        </FailureAlert>
      )}
      {/* The copy artifacts drop out once the partner connects (nothing left
          to share) and on any failure except a retryable one -- a dead
          invitation (failed authentication, terminal config fault, lapsed
          expiry) must not keep being advertised for copying, while a
          retryable failure's link stays valid for another attempt, and a
          run this page lost may still be waiting on it. */}
      {phase === "share" &&
        continuesOpenedExchange &&
        failure === undefined &&
        !recovering && <p>{OPENED_EXCHANGE_CONTINUES}</p>}
      <ConfigurationSaveWarnings warnings={startSaveWarnings} />
      {invitationShown && (
        <>
          <h2>Share this invitation</h2>
          {keptFilesNotice !== undefined && <p>{keptFilesNotice}</p>}
          {shareLink && (
            <LimitedReachAlert
              link={minted.deepLink}
              partnerAcceptsByCli={partnerAcceptsByCli}
            />
          )}
          {partnerAcceptsByCli ? (
            <p>
              {shareLink
                ? "Send one of these to your partner over a trusted channel (for example, secure email)."
                : "Send this invitation to your partner over a trusted channel (for example, secure email)."}{" "}
              It contains a one-time secret, so treat it as confidential. Keep
              this tab open while your partner accepts.
            </p>
          ) : (
            <p>
              Send this link to your partner over a trusted channel (for
              example, secure email). It contains a one-time secret, so treat it
              as confidential. If the link arrives broken, your partner can
              paste the whole link into the accept form. Keep this tab open
              while your partner accepts.
            </p>
          )}
          {shareLink && (
            <CopyRow label="Invitation as a link" value={minted.deepLink} />
          )}
          {!partnerAcceptsByCli && (
            <CopyRow
              label="A message to send"
              hint="The link with a note on what it is and when it expires"
              value={invitationMessage({
                inviterName,
                deepLink: minted.deepLink,
                expires: minted.expires,
                practiceOrigin: practiceOriginFor(minted.deepLink),
              })}
              previewOf={minted.deepLink}
              noun="message"
            />
          )}
          {partnerAcceptsByCli && (
            <CopyRow
              label="Invitation as text"
              noun="invitation"
              hint="Your partner accepts with this same text, whichever transport they run"
              value={minted.encoded}
            />
          )}
          <InvitationFileDownload
            invitation={
              shareLink && !isConsoleBuild() ? minted.deepLink : minted.encoded
            }
          />
          {shareLink && (
            <p className={styles.small}>{LINK_REWRITING_MAIL_NOTE}</p>
          )}
          {webAppPartner && (
            <p className={styles.small}>
              {shareLink
                ? "Your partner opens the link in the Alcove web app, or "
                : 'Your partner pastes the invitation under "Have an invitation? Paste it here" on the Alcove web app\'s start page, or '}
              accepts with <span className={styles.mono}>alcove accept</span> on
              the command line, while this exchange is still waiting.
            </p>
          )}
          {onDownloadAcceptKit !== undefined && (
            <>
              <p className={styles.small}>
                Your partner accepts from the command line. Send them the
                invitation as text, with these instructions alongside it. The
                sheet takes them from nothing to accepting and contains no
                secret, so you can send it any way that suits them.
              </p>
              <Button
                variant="default"
                className={styles.wrapLabel}
                onClick={onDownloadAcceptKit}
              >
                Download instructions for your partner
              </Button>
            </>
          )}
          <p className={styles.small}>
            <strong>
              This invitation expires{" "}
              <span className={styles.mono}>
                {dateTimeLabel(new Date(minted.expires))}
              </span>
              .
            </strong>
          </p>
          {relayWatch !== undefined &&
            inviterRelayCheckShown({
              phase,
              failed: failure !== undefined,
              hosts: relayWatch.hosts,
            }) && (
              <InviterRelayCheck
                watch={relayWatch}
                {...(minted.ownRelay?.provider !== undefined && {
                  scope: CLOUDFLARE_RELAY_NOT_CHECKED,
                })}
              />
            )}
          {onReplaceInvitation !== undefined && failure === undefined && (
            <>
              <p className={styles.small}>
                {isConsoleBuild()
                  ? CONSOLE_REPLACE_INVITATION_BODY
                  : REPLACE_INVITATION_BODY}
              </p>
              <Button
                variant="default"
                className={styles.wrapLabel}
                disabled={reopenHeldReason !== undefined}
                aria-describedby={
                  reopenHeldReason !== undefined
                    ? replaceHeldReasonId
                    : undefined
                }
                onClick={onReplaceInvitation}
              >
                {REPLACE_INVITATION_LABEL}
              </Button>
              {reopenHeldReason !== undefined && (
                <p id={replaceHeldReasonId}>{reopenHeldReason}</p>
              )}
            </>
          )}
        </>
      )}
      {/* The keep-open callout drops the moment any failure lands: the run it
          describes has torn down, so it outlives no failure, not even a retryable
          one. On a server-job run the console conducts the exchange and this tab
          only watches it -- leaving does not stop the run, and the recovery panel
          is the way back. A browser run states its listening deadline while it
          waits, and that leaving ends the run for both parties once the partner
          connects. */}
      {phase !== "done" && failure === undefined && !recovering && (
        <div className={styles.callout}>
          <p className={styles.calloutLead}>Keep this tab open.</p>
          <p className={styles.small}>
            {serverJob
              ? SERVER_JOB_KEEP_OPEN_BODY
              : phase === "share"
                ? browserListeningBody(listeningUntil, resumableAfterReload)
                : BROWSER_RUN_KEEP_OPEN_BODY}
          </p>
          {serverJob && phase === "share" && peerWindowBody !== undefined && (
            <p className={styles.small}>{peerWindowBody}</p>
          )}
        </div>
      )}
      <RunSectionTail
        run={run}
        outputs={outputs}
        failure={failure}
        warnings={warnings}
        notices={notices}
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

/**
 * What a share screen shows when its invitation link was created on an
 * address a partner elsewhere cannot open. A partner accepting from the command
 * line reads the code, which names no address of this page, so only the link
 * is limited for them, and the notice is information; a browser partner cannot
 * accept at all, so theirs stays a warning.
 */
function LimitedReachAlert({
  link,
  partnerAcceptsByCli,
}: {
  link: string;
  partnerAcceptsByCli: boolean;
}) {
  const reach = invitationReach(link);
  if (reach === "anywhere") return null;
  const where = reach === "thisComputer" ? "this device" : "your local network";
  if (partnerAcceptsByCli)
    return (
      <Alert
        color="info"
        icon={<IconInfoCircle aria-hidden />}
        title="Send your partner the invitation as text"
        role="status"
        mb="md"
      >
        {`The link opens only on ${where}.`}
      </Alert>
    );
  return (
    <Alert
      color="warn"
      icon={<IconAlertTriangle aria-hidden />}
      title={`This invitation only works on ${where}`}
      role="status"
      mb="md"
    >
      {reach === "thisComputer"
        ? "This page runs on your own device, so a partner on another device cannot accept. To exchange with them, create the invitation on an Alcove site both of you can reach."
        : "This page runs on an address only your network reaches, so a partner outside it cannot accept. To exchange with them, create the invitation on an Alcove site both of you can reach."}
    </Alert>
  );
}

/**
 * The site a browser partner can practice on before accepting: this one, when
 * it is the hosted web app and reachable from beyond this network. A console's
 * sample data writes into the operator's own folder, so it is never offered.
 */
function practiceOriginFor(link: string): string | undefined {
  if (isConsoleBuild() || invitationReach(link) !== "anywhere")
    return undefined;
  return new URL(link).origin;
}
