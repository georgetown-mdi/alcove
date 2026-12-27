import {
  KEPT_FILE_ASKING_TEXT,
  KEPT_FILE_UNANSWERED_TEXT,
  OFFER_NOT_TAKEN_TEXT,
  consoleHeldKeyNotice,
  consoleOfferLines,
  consolePickedKeyNotice,
  keptConfigurationOffer,
} from "@exchange/partnerSignsOfferModel";
import {
  PartnerSignsOffer,
  SigningKeysHeld,
  TurnOnSignedReceipts,
} from "@exchange/PartnerSignsOffer";
import {
  keptConfigurationOf,
  keptTermsLines,
} from "@exchange/keptConfigurationReviewModel";
import { AcceptorReviewStep } from "@exchange/AcceptorReviewStep";
import { CONSOLE_ALLOWED_RELAYS_GUIDE_URL } from "@exchange/userGuide";
import { KeptConfigurationReview } from "@exchange/KeptConfigurationReview";
import { RefusedRunsWarning } from "@exchange/RefusedRunsWarning";
import { refusedRunsOf } from "@exchange/refusedRunsModel";

import { AcceptorSignalingServerNotice } from "./AcceptorSignalingServerNotice";
import { KeptConfigurationSigning } from "./KeptConfigurationSigning";

import type { AcceptedSignalingServer } from "./signalingServerModel";
import type { AcceptorReviewStepProps } from "@exchange/AcceptorReviewStep";
import type { HeldSigningKeys } from "@exchange/heldSigningKeys";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { KeptFileReviewState } from "@exchange/keptConfigurationReviewModel";
import type { ReceiptsDraft } from "@psi/receiptsModel";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

/**
 * The console's review step: {@link AcceptorReviewStep} with what its CLI said
 * of an `alcove.yaml` kept in the working folder, the coordination server a
 * WebRTC run connects through, and the console's signing key.
 */
export function ConsoleAcceptorReviewStep({
  keptFileReview,
  keptFileSettings,
  keptFileKey,
  onKeptFileKey,
  onReviewAgain,
  signalingServer,
  rendezvous,
  partnerSigns,
  signedReceiptsOn,
  heldKeys,
  receipts,
  keyFilePicked,
  signingFixed,
  onSignedReceipts,
  ...step
}: AcceptorReviewStepProps & {
  /** Whether the CLI's review on the page is of the kept file as it is. */
  keptFileReview: KeptFileReviewState;
  /** The kept file's settings, as `alcove config show` lists them. */
  keptFileSettings: WorkingFolderSettingsAnswer | undefined;
  /** The fingerprint of the signing key this step made for the kept file. */
  keptFileKey: string | undefined;
  onKeptFileKey: (fingerprint: string) => void;
  onReviewAgain: () => void;
  /** The coordination server a WebRTC accept dials. */
  signalingServer: AcceptedSignalingServer | undefined;
  rendezvous: JobRendezvousConfig | undefined;
  /** Whether this step offers signed receipts, since the partner signs them. */
  partnerSigns: boolean;
  signedReceiptsOn: boolean;
  /** The signing key the step names in place of that offer. */
  heldKeys: HeldSigningKeys;
  receipts: ReceiptsDraft;
  /** Whether a key file was picked in the receipts settings, which signs
   * whether or not a key is at the default place. */
  keyFilePicked: boolean;
  /** Whether a launch took the signing choice, which then no longer changes. */
  signingFixed: boolean;
  onSignedReceipts: (on: boolean) => void;
}) {
  const { invitation, block } = step;
  const keptConfiguration = keptConfigurationOf(invitation);
  const refusedRuns = refusedRunsOf(invitation);
  const runSyncsSharedFolder = invitation.endpoint.channel === "filedrop";
  // Whether accepting turns signing on in the kept alcove.yaml with a key the
  // CLI found, which the page then says beside its fingerprint.
  const keptSigningTurnsOn =
    keptConfiguration?.setsCertificateSigning !== undefined;
  const keptOffer =
    keptConfiguration === undefined
      ? undefined
      : keptConfigurationOffer(
          keptConfiguration,
          keptFileSettings,
          rendezvous,
          runSyncsSharedFolder,
          keptFileKey !== undefined,
        );
  const heldKeyNotice = keyFilePicked
    ? consolePickedKeyNotice(receipts.ownFingerprint, receipts.boundIdentity)
    : heldKeys.kind === "console"
      ? consoleHeldKeyNotice(
          {
            name: heldKeys.key.boundIdentity,
            fingerprint: heldKeys.key.fingerprint,
          },
          rendezvous,
          runSyncsSharedFolder,
        )
      : undefined;
  const heldText =
    keptFileReview === "asking"
      ? KEPT_FILE_ASKING_TEXT
      : keptFileReview === "unanswered"
        ? KEPT_FILE_UNANSWERED_TEXT
        : partnerSigns &&
            !signedReceiptsOn &&
            heldKeys.kind === "none" &&
            !keyFilePicked
          ? OFFER_NOT_TAKEN_TEXT
          : undefined;
  return (
    <AcceptorReviewStep
      {...step}
      allowedRelaysGuideUrl={CONSOLE_ALLOWED_RELAYS_GUIDE_URL}
      heldText={heldText}
      settings={
        <>
          {keptConfiguration !== undefined && (
            <KeptConfigurationReview
              kept={keptConfiguration}
              state={keptFileReview}
              terms={keptTermsLines(keptFileSettings)}
            />
          )}
          {refusedRuns !== undefined && (
            <RefusedRunsWarning refused={refusedRuns} />
          )}
          {signalingServer !== undefined && (
            <AcceptorSignalingServerNotice
              accepted={signalingServer}
              keptConfiguration={keptConfiguration}
            />
          )}
        </>
      }
      signingOffer={
        (partnerSigns || keptSigningTurnsOn) &&
        block === undefined &&
        (heldKeyNotice !== undefined ? (
          <SigningKeysHeld notice={heldKeyNotice} />
        ) : (
          <PartnerSignsOffer
            lines={
              keptOffer !== undefined
                ? keptOffer.lines
                : consoleOfferLines(rendezvous, runSyncsSharedFolder)
            }
          >
            {keptOffer !== undefined ? (
              keptFileSettings !== undefined && (
                <KeptConfigurationSigning
                  makesKeyFor={keptOffer.makesKeyFor}
                  fingerprint={
                    keptConfiguration?.setsCertificateSigning?.fingerprint ??
                    keptFileKey
                  }
                  review={keptFileReview}
                  turnsOn={keptSigningTurnsOn}
                  onWindows={rendezvous?.onWindows === true}
                  sharesFolders={runSyncsSharedFolder}
                  onKey={onKeptFileKey}
                  onReviewAgain={onReviewAgain}
                />
              )
            ) : (
              <TurnOnSignedReceipts
                on={signedReceiptsOn}
                fixed={signingFixed}
                onChange={onSignedReceipts}
              />
            )}
          </PartnerSignsOffer>
        ))
      }
    />
  );
}
