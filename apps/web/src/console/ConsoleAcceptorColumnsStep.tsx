import {
  SPLIT_PAIR_RETAIN_LOCKED_REASON,
  exchangeFilesProblems,
  withRequiredRetain,
} from "@exchange/exchangeFilesModel";
import {
  acceptorOfferedControls,
  keptConfigurationOf,
} from "@exchange/keptConfigurationReviewModel";
import {
  invitationPartnerFingerprint,
  signingKeyInUse,
} from "@psi/receiptsModel";
import { AcceptorColumnsStep } from "@exchange/AcceptorColumnsStep";
import { ExchangeFilesCard } from "@exchange/ExchangeFilesCard";
import { runDiagnosticsProblems } from "@psi/runDiagnosticsModel";

import { AcceptorSftpConnectionCard } from "./AcceptorSftpConnectionCard";
import { ConnectionTuningCard } from "./ConnectionTuningCard";
import { ReceiptsCard } from "./ReceiptsCard";
import { RunDiagnosticsCard } from "./RunDiagnosticsCard";
import { SharedSigningKeyWarning } from "./SharedSigningKeyWarning";
import { connectionTuningProblems } from "./connectionTuningModel";

import type {
  ConnectionTuningCapabilities,
  ConnectionTuningDraft,
} from "./connectionTuningModel";
import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { AcceptorColumnsStepProps } from "@exchange/AcceptorColumnsStep";
import type { ExchangeFilesDraft } from "@exchange/exchangeFilesModel";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { ReceiptsDraft } from "@psi/receiptsModel";
import type { RunDiagnosticsDraft } from "@psi/runDiagnosticsModel";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";
import type { SftpEndpointLocator } from "./sftpConnectionForm";

/**
 * The console's columns step: {@link AcceptorColumnsStep} with the SFTP
 * connection its server runs over, the run's settings cards, and the warning of
 * a signing key in a shared folder.
 */
export function ConsoleAcceptorColumnsStep({
  invitation,
  committedName,
  partnerSigns,
  rendezvous,
  sftpLocator,
  sftpConnection,
  sftpConnectionMissing,
  onAuthorConnection,
  onClearConnection,
  splitPair,
  exchangeFiles,
  onExchangeFiles,
  tuningCapabilities,
  connectionTuning,
  onConnectionTuning,
  runDiagnostics,
  onRunDiagnostics,
  receipts,
  onReceipts,
  keptFileKey,
  receiptsBlocked,
  signingProblem,
  onMakingSigningKey,
  ...step
}: AcceptorColumnsStepProps & {
  invitation: AcceptableInvitation;
  /** The name the run states, which its receipt is signed under. */
  committedName: string;
  /** Whether the partner signs, so the review step offered signed receipts. */
  partnerSigns: boolean;
  rendezvous: JobRendezvousConfig | undefined;
  /** The SFTP server an accepted invitation names; undefined on any other
   * accept. */
  sftpLocator: SftpEndpointLocator | undefined;
  sftpConnection: SftpConnectionProjection | null | undefined;
  /** Whether an SFTP accept has no connection set up, which holds Start. */
  sftpConnectionMissing: boolean;
  onAuthorConnection: (connection: SftpConnectionProjection) => void;
  onClearConnection: () => void;
  /** Whether the run is over two folders, which turns keeping every exchange
   * file on and fixes that control, `exchangeFiles` keeping the operator's own
   * choice. */
  splitPair: boolean;
  exchangeFiles: ExchangeFilesDraft;
  onExchangeFiles: (draft: ExchangeFilesDraft) => void;
  tuningCapabilities: ConnectionTuningCapabilities;
  connectionTuning: ConnectionTuningDraft;
  onConnectionTuning: (draft: ConnectionTuningDraft) => void;
  runDiagnostics: RunDiagnosticsDraft;
  onRunDiagnostics: (draft: RunDiagnosticsDraft) => void;
  receipts: ReceiptsDraft;
  onReceipts: (draft: ReceiptsDraft) => void;
  /** The fingerprint of the signing key the review step made for a kept
   * `alcove.yaml`. */
  keptFileKey: string | undefined;
  /** Whether the receipts card's settings hold Start. */
  receiptsBlocked: boolean;
  /** Why Start waits for the signing key or for signed receipts; absent where
   * it does not. */
  signingProblem: string | undefined;
  onMakingSigningKey: (making: boolean) => void;
}) {
  const { channel } = invitation.endpoint;
  const keptConfiguration = keptConfigurationOf(invitation);
  const offered = acceptorOfferedControls(invitation);
  // A WebRTC accept checks no folder and handles no exchange files.
  const fileHandlingOffered = channel !== "webrtc" && offered.fileHandling;
  return (
    <AcceptorColumnsStep
      {...step}
      {...(keptConfiguration !== undefined ? { keptConfiguration } : {})}
      connectionSection={
        sftpLocator !== undefined ? (
          <AcceptorSftpConnectionCard
            locator={sftpLocator}
            invitationKeepsFiles={invitation.terms.inviterRetainsFiles === true}
            connection={sftpConnection ?? null}
            onWindows={rendezvous?.onWindows === true}
            onAuthored={onAuthorConnection}
            onCleared={onClearConnection}
          />
        ) : undefined
      }
      connectionBlocked={sftpConnectionMissing}
      startWarning={
        channel === "filedrop" ? (
          <SharedSigningKeyWarning
            sharedFolders={
              keptConfiguration === undefined ? "console" : "keptConfiguration"
            }
            signingKey={signingKeyInUse(receipts, rendezvous)}
            fingerprint={receipts.ownFingerprint ?? keptFileKey}
          />
        ) : undefined
      }
      exchangeFilesSection={
        <>
          {fileHandlingOffered && (
            <ExchangeFilesCard
              draft={exchangeFiles}
              {...(splitPair
                ? { retainRequiredReason: SPLIT_PAIR_RETAIN_LOCKED_REASON }
                : {})}
              onChange={onExchangeFiles}
            />
          )}
          <ConnectionTuningCard
            draft={connectionTuning}
            capabilities={tuningCapabilities}
            onChange={onConnectionTuning}
          />
          <RunDiagnosticsCard
            draft={runDiagnostics}
            sweepOffered={channel !== "webrtc"}
            onChange={onRunDiagnostics}
          />
          {offered.receipts && (
            <ReceiptsCard
              draft={receipts}
              identity={committedName}
              runSyncsSharedFolder={channel === "filedrop"}
              rendezvous={rendezvous}
              partnerFingerprint={invitationPartnerFingerprint(
                invitation.terms.inviterSigningFingerprint,
              )}
              chosenOnReview={partnerSigns}
              onMakingKey={onMakingSigningKey}
              onChange={onReceipts}
            />
          )}
        </>
      }
      exchangeFilesBlocked={
        fileHandlingOffered &&
        exchangeFilesProblems(withRequiredRetain(exchangeFiles, splitPair))
          .length > 0
      }
      connectionTuningBlocked={
        connectionTuningProblems(connectionTuning, tuningCapabilities).length >
        0
      }
      runDiagnosticsBlocked={runDiagnosticsProblems(runDiagnostics).length > 0}
      receiptsBlocked={receiptsBlocked}
      signingIdentityDivergence={signingProblem}
    />
  );
}
