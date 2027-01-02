import { useEffect, useState } from "react";

import {
  InviterExchangeSection,
  REPLACE_INVITATION_BODY,
} from "@exchange/InviterExchangeSection";
import { ServerJobKeepOpen } from "@exchange/RunSurface";
import { SharedFolderPartnerNote } from "@exchange/SharedFolderPartnerNote";
import { awaitingPartner } from "@exchange/exchangeRun";
import { invitationUsable } from "@psi/formatting";
import { mintedInvitation } from "@psi/invitation";
import styles from "@styles/app.module.css";

import { BackToEditingButton } from "./ReopenConfigurationButton";
import { ConfigurationSaveWarnings } from "./MountedConfigurationCard";
import { OPENED_EXCHANGE_CONTINUES } from "./mountedConfiguration";
import { PartnerCertificateTrust } from "./PartnerCertificateTrust";
import { RelayCheckPanel } from "./RelayCheckPanel";
import { TermsChangeRecovery } from "./TermsChangeRecovery";
import { moveOutOfWorkingFolderStep } from "./consoleInvitationModel";
import { useConsoleRunParts } from "./useConsoleRunParts";

import type { BackToEditing } from "./useOpenedConfiguration";
import type { ConfigurationRewrites } from "./ConfigurationRewriteButton";
import type { ConsoleRunStanding } from "./useConsoleRunParts";
import type { InviterExchangeSectionProps } from "@exchange/InviterExchangeSection";
import type { PartnerCertificateTrustEnding } from "@psi/jobClient/partnerCertificateTrustClient";

const MOVE_FILES_FIRST = `Before you create the new one, ${moveOutOfWorkingFolderStep()}.`;

/** {@link REPLACE_INVITATION_BODY} on the console, whose invitation's files
 * stay in the working folder, where `alcove invite` refuses to create the
 * next invitation over them. */
export const CONSOLE_REPLACE_INVITATION_BODY = `${REPLACE_INVITATION_BODY} ${MOVE_FILES_FIRST}`;

/**
 * The inviter's run section on the console: {@link InviterExchangeSection} with
 * the run the console conducts, what the opened configuration adds to the share
 * screen, and the steps a stopped run offers on that configuration.
 */
export function ConsoleInviterExchangeSection({
  jobId,
  reattached,
  reattaching,
  webAppPartner = false,
  sharedFolderPartner = false,
  keptFilesNotice,
  startSaveWarnings = [],
  continuesOpenedExchange = false,
  relayCheckOffered = false,
  peerWindowBody,
  backToEditing,
  rewrites,
  onTermsApplied,
  onTermsApplyUnconfirmed,
  onPartnerCertificateAnswered,
  onPartnerCertificateUnconfirmed,
  ...section
}: InviterExchangeSectionProps &
  ConsoleRunStanding & {
    /** Whether the partner of a code-carrying invitation may also accept in the
     * Alcove web app (a console WebRTC exchange), which the screen then says. */
    webAppPartner?: boolean;
    /** Whether the invitation is to a shared-folder exchange, which the
     * partner cannot accept in the web app. */
    sharedFolderPartner?: boolean;
    /** The line saying the console created the invitation from an
     * `alcove.yaml` already in its working folder, shown with the invitation;
     * omitted for every other invitation. */
    keptFilesNotice?: string;
    /** What saving the opened configuration before this run warned of. */
    startSaveWarnings?: ReadonlyArray<string>;
    /** Whether the run continues the exchange the opened configuration set up,
     * under the key file beside it. The screen then holds no invitation: the
     * share block gives way to a line saying so. */
    continuesOpenedExchange?: boolean;
    /** Whether a failed attempt offers the console's relay check beside the
     * retry: a console WebRTC run, whose files stay in the working folder. */
    relayCheckOffered?: boolean;
    /** The peer-window callout shown while the run waits for the partner
     * (`serverJobPeerWindowBody` for the run's channel and peer timeout). */
    peerWindowBody?: string;
    /** The way from a stopped run to Review & create with alcove.yaml opened
     * again, for a run whose way on is a change in that file. */
    backToEditing: BackToEditing;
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
  }) {
  const {
    run,
    outputs,
    failure,
    shareLink = true,
    reopenHeldReason,
    tryAgainHeldReason,
  } = section;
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
    startOwnHeldReason: tryAgainHeldReason,
    finishingRecord: run.finishingRecord,
  });
  const waiting = outputs === undefined && awaitingPartner(run);

  // Once the partner's changed terms are applied to the mounted configuration,
  // the terms-change recovery's own control is the way forward: starting over
  // without reopening the file would run the terms it no longer holds.
  const [termsApplied, setTermsApplied] = useState(false);
  useEffect(() => {
    setTermsApplied(false);
  }, [failure]);

  const opensFiles =
    failure?.reopensConfiguration === true || failure?.opensFilesAgain === true;
  const minted = mintedInvitation(section.invitation);
  const expired =
    minted !== undefined && !invitationUsable(minted.expires, new Date());

  return (
    <InviterExchangeSection
      {...section}
      {...parts}
      outputs={shownOutputs}
      resumed={continuesOpenedExchange}
      runOutlivesPage
      keepOpen={[
        <ServerJobKeepOpen finishingRecord={run.finishingRecord} />,
        ...(waiting && peerWindowBody !== undefined ? [peerWindowBody] : []),
      ]}
      failureLead={
        failure !== undefined && (
          <>
            {lostRunSteps}
            {failure.termsChange !== undefined && (
              <TermsChangeRecovery
                termsChange={failure.termsChange}
                jobId={jobId}
                canApply={continuesOpenedExchange}
                rewrites={rewrites}
                onApplied={() => {
                  setTermsApplied(true);
                  onTermsApplied?.();
                }}
                onUnconfirmed={onTermsApplyUnconfirmed}
                reviewApplied={backToEditing}
                reviewHeldReason={reopenHeldReason}
              />
            )}
            {jobId !== undefined &&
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
            {opensFiles && (
              <BackToEditingButton
                back={backToEditing}
                heldReason={reopenHeldReason}
                recordConfirm={parts.recordConfirm}
                folder={parts.discardFolder}
              />
            )}
            {opensFiles && expired && failure.runGone !== true && (
              <p>
                Your invitation has expired. If your partner has not joined this
                exchange yet, choose Start over with a fresh invitation and send
                your partner the new invitation. {MOVE_FILES_FIRST}
              </p>
            )}
          </>
        )
      }
      afterRetry={relayCheckOffered && <RelayCheckPanel />}
      startOverLabel={continuesOpenedExchange ? "Start over" : undefined}
      startOverWithheld={termsApplied || (opensFiles && !expired)}
      beforeInvitation={
        <>
          {waiting &&
            continuesOpenedExchange &&
            failure === undefined &&
            !reattaching &&
            reattached === undefined && <p>{OPENED_EXCHANGE_CONTINUES}</p>}
          <ConfigurationSaveWarnings warnings={startSaveWarnings} />
        </>
      }
      invitationNotice={
        keptFilesNotice !== undefined && <p>{keptFilesNotice}</p>
      }
      partnerNote={
        sharedFolderPartner ? (
          <SharedFolderPartnerNote />
        ) : webAppPartner ? (
          <p className={styles.small}>
            {shareLink
              ? "Your partner opens the link in the Alcove web app, or "
              : 'Your partner pastes the invitation under "Have an invitation?" on the Alcove web app\'s start page, or '}
            accepts with <span className={styles.mono}>alcove accept</span> on
            the command line, while this exchange is still waiting.
          </p>
        ) : undefined
      }
      replaceInvitationBody={CONSOLE_REPLACE_INVITATION_BODY}
    />
  );
}
