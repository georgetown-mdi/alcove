import { useEffect, useState } from "react";

import {
  FailureRecoveryButton,
  SERVER_JOB_KEEP_OPEN_BODY,
  StartPageLink,
} from "@exchange/RunSurface";
import {
  InviterExchangeSection,
  REPLACE_INVITATION_BODY,
} from "@exchange/InviterExchangeSection";
import { SharedFolderPartnerNote } from "@exchange/SharedFolderPartnerNote";
import { awaitingPartner } from "@exchange/exchangeRun";
import styles from "@styles/app.module.css";

import {
  OPENED_EXCHANGE_CONTINUES,
  REOPEN_CONFIGURATION_LABEL,
} from "./mountedConfiguration";
import { ConfigurationSaveWarnings } from "./MountedConfigurationCard";
import { PartnerCertificateTrust } from "./PartnerCertificateTrust";
import { RelayCheckPanel } from "./RelayCheckPanel";
import { TermsChangeRecovery } from "./TermsChangeRecovery";
import { moveOutOfWorkingFolderStep } from "./consoleInvitationModel";
import { useConsoleRunParts } from "./useConsoleRunParts";

import type { ConfigurationRewrites } from "./ConfigurationRewriteButton";
import type { ConsoleRunStanding } from "./useConsoleRunParts";
import type { InviterExchangeSectionProps } from "@exchange/InviterExchangeSection";
import type { PartnerCertificateTrustEnding } from "@psi/jobClient/partnerCertificateTrustClient";

/** {@link REPLACE_INVITATION_BODY} on the console, whose invitation's files
 * stay in the working folder, where `alcove invite` refuses to create the
 * next invitation over them. */
export const CONSOLE_REPLACE_INVITATION_BODY =
  `${REPLACE_INVITATION_BODY} Before you create the new one, ` +
  `${moveOutOfWorkingFolderStep()}.`;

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
  onReopenConfiguration,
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
    /** Leave a run whose partner's changed terms were applied to the mounted
     * configuration, or which was refused over a file naming another SFTP
     * server, for Review & create, with that configuration opened again so the
     * next run is composed from what it now holds. */
    onReopenConfiguration: () => void;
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
  const { parts, lostRunSteps } = useConsoleRunParts({
    jobId,
    reattached,
    reattaching,
    outputs,
    failure,
    startOwnHeldReason: tryAgainHeldReason,
  });
  const waiting = outputs === undefined && awaitingPartner(run);

  // Once the partner's changed terms are applied to the mounted configuration,
  // the terms-change recovery's own control is the way forward: starting over
  // without reopening the file would run the terms it no longer holds.
  const [termsApplied, setTermsApplied] = useState(false);
  useEffect(() => {
    setTermsApplied(false);
  }, [failure]);

  return (
    <InviterExchangeSection
      {...section}
      {...parts}
      resumed={continuesOpenedExchange}
      runOutlivesPage
      keepOpen={[
        SERVER_JOB_KEEP_OPEN_BODY,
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
                onReviewApplied={onReopenConfiguration}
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
            {failure.reopensConfiguration === true && (
              <FailureRecoveryButton
                label={REOPEN_CONFIGURATION_LABEL}
                onAct={onReopenConfiguration}
                heldReason={reopenHeldReason}
                recordConfirm={parts.recordConfirm}
                folder={parts.discardFolder}
              />
            )}
            {failure.opensFilesFromStartPage === true && <StartPageLink />}
          </>
        )
      }
      afterRetry={relayCheckOffered && <RelayCheckPanel />}
      startOverLabel={continuesOpenedExchange ? "Start over" : undefined}
      startOverWithheld={
        termsApplied ||
        failure?.reopensConfiguration === true ||
        failure?.opensFilesFromStartPage === true
      }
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
              : 'Your partner pastes the invitation under "Have an invitation? Paste it here" on the Alcove web app\'s start page, or '}
            accepts with <span className={styles.mono}>alcove accept</span> on
            the command line, while this exchange is still waiting.
          </p>
        ) : undefined
      }
      replaceInvitationBody={CONSOLE_REPLACE_INVITATION_BODY}
    />
  );
}
