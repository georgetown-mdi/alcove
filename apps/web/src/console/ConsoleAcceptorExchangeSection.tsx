import {
  ServerJobKeepOpen,
  serverJobPeerWindowBody,
} from "@exchange/RunSurface";
import { AcceptorExchangeSection } from "@exchange/AcceptorExchangeSection";
import { TermsChangeDelta } from "@components/TermsChangeDelta";
import { awaitingPartner } from "@exchange/exchangeRun";

import { BackToEditingButton } from "./ReopenConfigurationButton";
import { PartnerCertificateTrust } from "./PartnerCertificateTrust";
import { moveOutOfWorkingFolderStep } from "./consoleInvitationModel";
import { useConsoleRunParts } from "./useConsoleRunParts";

import type { AcceptorExchangeSectionProps } from "@exchange/AcceptorExchangeSection";
import type { BackToEditing } from "./useOpenedConfiguration";
import type { ConsoleRunStanding } from "./useConsoleRunParts";
import type { PartnerCertificateTrustEnding } from "@psi/jobClient/partnerCertificateTrustClient";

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
 * The acceptor's run section on the console: {@link AcceptorExchangeSection}
 * with the run the console conducts and the partner certificate a refused run
 * can trust.
 */
export function ConsoleAcceptorExchangeSection({
  jobId,
  reattached,
  reattaching,
  peerTimeoutMs,
  backToEditing,
  readHeldReason,
  onPartnerCertificateAnswered,
  ...section
}: AcceptorExchangeSectionProps &
  ConsoleRunStanding & {
    /** The peer timeout the operator set for this run, or undefined for the
     * channel's default; the peer-window callout states it. */
    peerTimeoutMs: number | undefined;
    /** The way from a stopped run to Review & create with alcove.yaml opened,
     * for a run whose way on is a change in that file. */
    backToEditing: BackToEditing;
    /** Why this section's other controls are held while the file is read for
     * {@link backToEditing}. */
    readHeldReason: string | undefined;
    /** Record the console's answer to trusting the presented partner certificate
     * of a refused run, which decides whether the retry is offered. */
    onPartnerCertificateAnswered: (
      outcome: PartnerCertificateTrustEnding,
    ) => void;
  }) {
  const { invitation, run, outputs, failure } = section;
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
  return (
    <AcceptorExchangeSection
      {...section}
      {...parts}
      outputs={shownOutputs}
      // A console accept runs `alcove accept` inside the create, and the job has
      // no record to recover until that create returns its id.
      runOutlivesPage={jobId !== undefined}
      keepOpen={
        jobId === undefined
          ? [CONSOLE_ACCEPT_CHECK_BODY]
          : [
              <ServerJobKeepOpen finishingRecord={run.finishingRecord} />,
              ...(awaitingPartner(run)
                ? [
                    serverJobPeerWindowBody(
                      invitation.endpoint.channel,
                      peerTimeoutMs,
                    ),
                  ]
                : []),
            ]
      }
      failureLead={
        <>
          {lostRunSteps}
          {failure?.termsChange !== undefined && (
            <TermsChangeDelta delta={failure.termsChange.delta} escaped />
          )}
          {jobId !== undefined && failure?.partnerCertificate !== undefined && (
            <PartnerCertificateTrust
              jobId={jobId}
              refused={failure.partnerCertificate}
              answer={failure.partnerCertificateAnswer}
              openedRun={failure.openedConfigurationRun === true}
              onAnswered={onPartnerCertificateAnswered}
            />
          )}
          {failure?.opensFilesAgain === true && (
            <BackToEditingButton
              back={backToEditing}
              recordConfirm={parts.recordConfirm}
              folder={parts.discardFolder}
            />
          )}
        </>
      }
      recoveryHeldReason={readHeldReason}
      freshInvitationNote={
        jobId !== undefined && <p>{CONSOLE_FRESH_INVITATION_BODY}</p>
      }
    />
  );
}
