import { useState } from "react";

import {
  BROWSER_SIGNING_OFF,
  browserSigningFingerprint,
  browserSigningProblem,
} from "@psi/browserSigning";
import { partnerSignsWhereYouDoNot } from "@alcove/core/consent/partnerSigns";

import { PartnerSignsOffer } from "./PartnerSignsOffer";
import { SAVED_EXCHANGE_OFFER_LINES } from "./partnerSignsOfferModel";
import { SignedReceiptCard } from "./SignedReceiptCard";

import type { ReactNode } from "react";

/**
 * The offer of signed receipts for an invitation a saved exchange is about to
 * take, where its partner signs and the exchange does not: the signing key
 * chosen in it, which the take turns signing on with in its one write.
 */
export function useSavedExchangeSigning({
  exchangeId,
  partyName,
  signs,
  partnerFingerprint,
}: {
  exchangeId: string;
  /** The name the exchange's terms give this party. */
  partyName: string;
  /** The exchange signs its receipts already. */
  signs: boolean;
  /** The signing fingerprint the invitation states for its inviter. */
  partnerFingerprint: string | undefined;
}): {
  /** The offer, or null where there is none to make. */
  offer: ReactNode;
  /** The offer waits for a signing key, and the take with it. */
  held: boolean;
  /** What the take adds to the options of `takePartnerReinvite`. */
  takeOptions: { signingIdentity?: string };
  /** Forget the choice, for another exchange. */
  reset: () => void;
} {
  const [choice, setChoice] = useState(BROWSER_SIGNING_OFF);
  const [makingKey, setMakingKey] = useState(false);
  const reset = () => setChoice(BROWSER_SIGNING_OFF);
  if (
    !partnerSignsWhereYouDoNot(
      partnerFingerprint,
      signs ? "certificate" : undefined,
    )
  )
    return { offer: null, held: false, takeOptions: {}, reset };
  const signingIdentity = browserSigningFingerprint(choice);
  return {
    offer: (
      <PartnerSignsOffer lines={SAVED_EXCHANGE_OFFER_LINES}>
        <SignedReceiptCard
          key={exchangeId}
          choice={choice}
          partyName={partyName}
          partyNameFixed
          startsOpen
          onMakingKey={setMakingKey}
          onChoice={setChoice}
        />
      </PartnerSignsOffer>
    ),
    held:
      browserSigningProblem(choice, partyName, makingKey, true) !== undefined,
    takeOptions: signingIdentity !== undefined ? { signingIdentity } : {},
    reset,
  };
}
