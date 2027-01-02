import { useId } from "react";

import { Alert, Button, VisuallyHidden } from "@mantine/core";
import { IconAlertTriangle, IconInfoCircle } from "@tabler/icons-react";

import { describeResolvedMatching } from "@alcove/exchange/pairTableProjection";

import { dateTimeLabel, invitationUsable } from "@psi/formatting";
import { mintedInvitation } from "@psi/invitation";
import styles from "@styles/app.module.css";
import { useDeferredAnnouncement } from "@components/useDeferredAnnouncement";

import {
  CopyRow,
  FailureAlert,
  FailureRecoveryButton,
  START_PAGE_LABEL,
} from "./RunSurface";
import {
  InvitationFileDownload,
  InvitationLinkAndFile,
} from "./InvitationFileDownload";
import {
  RunHeading,
  RunSectionTail,
  useRunHeadingFocus,
} from "./RunSectionTail";
import { awaitingPartner } from "./exchangeRun";
import { invitationReach } from "./invitationReach";

import type { ExchangeRun } from "./exchangeRun";
import type { InviterRunBasis } from "@psi/invitation";
import type { ReactNode } from "react";
import type { RunFailure } from "./runFailure";
import type { RunOutputs } from "@psi/runOutputs";
import type { RunSectionParts } from "./RunSectionTail";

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

/** What each app's inviter section takes from its screen and passes on. */
export interface InviterExchangeSectionProps {
  invitation: InviterRunBasis;
  run: ExchangeRun;
  outputs: RunOutputs | undefined;
  failure: RunFailure | undefined;
  /** The run's accumulated non-fatal warnings (the driver's `onWarning` slot),
   * rendered beside the status panel through every phase. */
  warnings: ReadonlyArray<string>;
  /** The run's information lines, shown beside the warnings. */
  notices?: ReadonlyArray<string>;
  /** Whether the partner accepts through the command-line tool (the CLI
   * transports' server-job runs), whose accept takes the bare code -- the
   * share screen then offers the code beside the link. A browser partner
   * needs only the link: the start page takes a pasted deep link whole
   * (readInvitationText), so the bare code adds nothing but a second secret to
   * leave on screen. */
  partnerAcceptsByCli: boolean;
  /** Whether the invitation's link is one to share. False for a console
   * WebRTC exchange set up with a coordination server's own address, which
   * names no web app for the link to open in, so the code alone is offered. */
  shareLink?: boolean;
  /** Write the partner's accept kit -- the printable instruction sheet sent
   * alongside the invitation -- to the operator's disk. Omitted wherever no kit
   * applies: a WebRTC partner accepts in their browser and needs none, and the
   * hosted build's CLI transports mint on the save surface rather than here. */
  onDownloadAcceptKit?: () => void;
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
  /** Why this run or its invitation cannot yet be left for Review & create,
   * with the configuration opened again or not: a start is under way. */
  reopenHeldReason?: string | undefined;
  /** Leave for a fresh exchange from the completion workfoot, discarding a
   * console run so its single slot frees for the next one. A no-op on a browser
   * run. */
  onAbandon: () => void;
}

/** Whether a failed run of `invitation` can be tried again. A retry is genuine
 * only while the invitation can still be accepted: re-listening on a lapsed
 * credential cannot succeed, so an expired exchange failure routes to
 * start-over and stops advertising the link. A run of the opened configuration
 * has no invitation to lapse. */
export function inviterRetryOffered(
  invitation: InviterRunBasis,
  failure: RunFailure | undefined,
): boolean {
  const minted = mintedInvitation(invitation);
  return (
    failure?.retry === "offered" &&
    (minted === undefined || invitationUsable(minted.expires, new Date()))
  );
}

/**
 * The inviter's post-create work column, through the run's three phases: the
 * share screen (copy artifacts, one-time-secret guidance, expiry) while the
 * browser listens for the partner, the running screen once a protocol stage
 * begins, and the completion panel with the downloads and their caveats. The
 * status panel spans all three from one stable mount so its live region
 * persists. A failed run renders the failure vocabulary's alert for its
 * category, each with its one concrete way forward; no failure clears what
 * the operator authored. Each app passes in what only it shows.
 */
export function InviterExchangeSection({
  invitation,
  run,
  outputs,
  failure,
  warnings,
  notices = [],
  partnerAcceptsByCli,
  shareLink = true,
  onDownloadAcceptKit,
  onTryAgain,
  tryAgainHeldReason,
  onStartOver,
  onReplaceInvitation,
  reopenHeldReason,
  onAbandon,
  resumed = false,
  beforeInvitation,
  invitationNotice,
  messageToSend,
  invitationFileHoldsLink = false,
  partnerNote,
  relayCheck,
  replaceInvitationBody = REPLACE_INVITATION_BODY,
  startOverLabel = "Start over with a fresh invitation",
  startOverWithheld = false,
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
}: InviterExchangeSectionProps &
  RunSectionParts & {
    /** Whether this run waits again on an exchange set up before, which heads
     * the share screen as a wait rather than a fresh invitation. */
    resumed?: boolean;
    /** Shown above the invitation, whether or not it is shown. */
    beforeInvitation?: ReactNode;
    /** Shown first under the invitation's own heading. */
    invitationNotice?: ReactNode;
    /** The message holding the link, offered first to a browser partner. */
    messageToSend?: ReactNode;
    /** Whether the invitation file holds the link where one is shared, rather
     * than the text. A file beside {@link messageToSend} always holds it. */
    invitationFileHoldsLink?: boolean;
    /** How the partner accepts, under the ways to send the invitation. */
    partnerNote?: ReactNode;
    /** The check of the relays the waiting run uses. */
    relayCheck?: ReactNode;
    /** What replacing the invitation does and asks for. */
    replaceInvitationBody?: string;
    startOverLabel?: string;
    /** Whether the app's own steps in the failure alert take the place of
     * starting over. */
    startOverWithheld?: boolean;
  }) {
  const phase =
    outputs !== undefined ? "done" : awaitingPartner(run) ? "share" : "running";
  const connectionLost = failure?.connectionLost === true;
  const recovering =
    heldRun !== undefined && (heldRun.reattaching || heldRun.reattachedRun);
  const minted = mintedInvitation(invitation);
  const retryable = inviterRetryOffered(invitation, failure);

  // Every non-retryable failure except output (whose exchange already succeeded, so
  // nothing here may invite a re-run) and one whose step is outside this app offers
  // exactly one recovery back to Review & create with every input intact: a fresh
  // invitation via start-over, unless the app's own steps take its place.
  //
  // An unanswered coordination server also offers a fresh invitation beside
  // the retry: changing it and starting over names a server that answers,
  // where waiting on the same one may never. So do a shared name and this
  // site's relay server left off, both set on Review & create.
  const replaceHeldReasonId = useId();
  const offersStartOver =
    failure !== undefined &&
    !connectionLost &&
    !startOverWithheld &&
    failure.stepOutsideApp !== true &&
    (!retryable ||
      failure.freshInvitationBesideRetry === true ||
      failure.connectionMayResolve === true ||
      failure.sharedName === true) &&
    failure.category !== "output";
  const recovery = { recordConfirm, folder: discardFolder };

  // The console host moves focus to the h1 when the section mounts. Focus
  // moves again when the partner connects (the share block, which may hold
  // focus on a copy button, unmounts) and at completion.
  const headingRef = useRunHeadingFocus({
    phase,
    failure,
    heldRun,
  });

  const invitationShown =
    phase === "share" &&
    minted !== undefined &&
    (failure === undefined || retryable || connectionLost) &&
    !recovering;
  // A link the partner may not be able to open comes after what they can use.
  const linkRow = shareLink && minted !== undefined && (
    <CopyRow label="Invitation as a link" value={minted.deepLink} />
  );
  const linkLast =
    partnerAcceptsByCli &&
    minted !== undefined &&
    invitationReach(minted.deepLink) !== "anywhere";

  // Dropped the moment any failure lands: the run it describes has torn down,
  // so it outlives no failure, not even a retryable one.
  const keepOpenBox = phase !== "done" &&
    failure === undefined &&
    !recovering && (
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
    );

  const title =
    failure !== undefined
      ? stoppedHeading
      : phase === "running"
        ? "Exchange in progress"
        : resumed
          ? "Waiting for your partner"
          : "Your invitation is ready";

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
        warnings={warnings}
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
                heldReason={tryAgainHeldReason}
                {...recovery}
              />
              {afterRetry}
            </>
          )}
          {offersStartOver && (
            <FailureRecoveryButton
              label={startOverLabel}
              onAct={onStartOver}
              heldReason={reopenHeldReason}
              {...recovery}
            />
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
      {beforeInvitation}
      {/* The copy artifacts drop out once the partner connects (nothing left
          to share) and on any failure except a retryable one -- a dead
          invitation (failed authentication, terminal config fault, lapsed
          expiry) must not keep being advertised for copying, while a
          retryable failure's link stays valid for another attempt, and a
          run this page lost may still be waiting on it. */}
      {invitationShown && (
        <>
          <h2>Share this invitation</h2>
          {invitationNotice}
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
              It contains a one-time secret, so treat it as confidential.
            </p>
          ) : (
            <p>
              Send this message to your partner over a trusted channel (for
              example, secure email). It contains a one-time secret, so treat it
              as confidential. If the link in it arrives broken, your partner
              can paste the whole link on Alcove&apos;s start page.
            </p>
          )}
          <div className={styles.shareInvitation}>
            <div>
              {shareLink && messageToSend ? (
                <>
                  {messageToSend}
                  <InvitationLinkAndFile link={minted.deepLink} />
                </>
              ) : (
                <>
                  {!linkLast && linkRow}
                  {partnerAcceptsByCli && (
                    <CopyRow
                      label="Invitation as text"
                      noun="invitation"
                      hint="Your partner accepts with this text"
                      value={minted.encoded}
                    />
                  )}
                  <InvitationFileDownload
                    invitation={
                      shareLink && invitationFileHoldsLink
                        ? minted.deepLink
                        : minted.encoded
                    }
                  />
                  {linkLast && linkRow}
                </>
              )}
            </div>
            {keepOpenBox}
          </div>
          {shareLink && (
            <p className={styles.small}>{LINK_REWRITING_MAIL_NOTE}</p>
          )}
          {partnerNote}
          {onDownloadAcceptKit !== undefined && (
            <>
              <p className={styles.small}>
                If your partner accepts on the command line, send them the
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
          {relayCheck}
          {onReplaceInvitation !== undefined && failure === undefined && (
            <>
              <p className={styles.small}>{replaceInvitationBody}</p>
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
      {!invitationShown && keepOpenBox}
      <RunSectionTail
        run={run}
        outputs={outputs}
        failure={failure}
        warnings={warnings}
        notices={notices}
        heldRun={heldRun}
        discardFolder={discardFolder}
        onAbandon={onAbandon}
        {...tail}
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
  const where = reach === "thisComputer" ? "this device" : "your local network";
  const title =
    reach === "anywhere"
      ? ""
      : partnerAcceptsByCli
        ? "Send your partner the invitation as text"
        : `This invitation only works on ${where}`;
  const announcement = useDeferredAnnouncement(title);
  if (reach === "anywhere") return null;
  return (
    <>
      <VisuallyHidden role="status" data-testid="limited-reach-announcement">
        {announcement}
      </VisuallyHidden>
      {partnerAcceptsByCli ? (
        <Alert
          color="info"
          icon={<IconInfoCircle aria-hidden />}
          title={title}
          role="presentation"
          mb="md"
        >
          {`The link opens only on ${where}.`}
        </Alert>
      ) : (
        <Alert
          color="warn"
          icon={<IconAlertTriangle aria-hidden />}
          title={title}
          role="presentation"
          mb="md"
        >
          {reach === "thisComputer"
            ? "This page runs on your own device, so a partner on another device cannot accept. To exchange with them, create the invitation on an Alcove site both of you can reach."
            : "This page runs on an address only your network reaches, so a partner outside it cannot accept. To exchange with them, create the invitation on an Alcove site both of you can reach."}
        </Alert>
      )}
    </>
  );
}
