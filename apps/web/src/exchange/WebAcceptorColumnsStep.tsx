import { browserSigningProblem } from "@psi/browserSigning";

import { AcceptorColumnsStep } from "./AcceptorColumnsStep";
import { AcceptorHostedSftpCard } from "./AcceptorHostedSftpCard";
import { SignedReceiptCard } from "./SignedReceiptCard";

import type { AcceptorColumnsStepProps } from "./AcceptorColumnsStep";
import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { ComponentProps } from "react";

/**
 * The web app's columns step: {@link AcceptorColumnsStep} with the account on
 * the partner's SFTP server, where the run in this tab signs in to one, and the
 * signed-receipt card.
 */
export function WebAcceptorColumnsStep({
  hostedSftp,
  browserSigning,
  committedName,
  partnerSigns,
  keysNamedOnReview,
  makingSigningKey,
  onMakingSigningKey,
  onBrowserSigning,
  ...step
}: AcceptorColumnsStepProps & {
  /** An SFTP accept's connection card, and why Start waits for it; absent on
   * any other accept. */
  hostedSftp:
    | {
        card: ComponentProps<typeof AcceptorHostedSftpCard>;
        held: string | undefined;
      }
    | undefined;
  browserSigning: BrowserSigningChoice;
  /** The name the run states, which its receipt is signed under. */
  committedName: string;
  /** Whether the partner signs, so the review step offered signed receipts. */
  partnerSigns: boolean;
  /** Whether the review step named the signing keys in this browser. */
  keysNamedOnReview: boolean;
  makingSigningKey: boolean;
  onMakingSigningKey: (making: boolean) => void;
  onBrowserSigning: (choice: BrowserSigningChoice) => void;
}) {
  return (
    <AcceptorColumnsStep
      {...step}
      connectionSection={
        hostedSftp !== undefined ? (
          <AcceptorHostedSftpCard {...hostedSftp.card} />
        ) : undefined
      }
      connectionBlocked={hostedSftp?.held !== undefined}
      {...(hostedSftp?.held !== undefined
        ? { connectionHeld: hostedSftp.held }
        : {})}
      exchangeFilesSection={
        <SignedReceiptCard
          choice={browserSigning}
          partyName={committedName}
          chosenOnReview={partnerSigns}
          keysNamedOnReview={keysNamedOnReview}
          onMakingKey={onMakingSigningKey}
          onChoice={onBrowserSigning}
        />
      }
      signingIdentityDivergence={browserSigningProblem(
        browserSigning,
        committedName,
        makingSigningKey,
        partnerSigns,
      )}
    />
  );
}
