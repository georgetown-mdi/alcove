import {
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
} from "@alcove/core";

import type { PartnerCertificateRefusalKind } from "@alcove/core";

import type { ExchangeSeat } from "./exchangeRun";

/**
 * What an exchange run in this browser says when a signing certificate stops
 * it at the terms exchange: the partner's refusal of this party's
 * certificate, by the fixed abort reason it sent, and this browser's own
 * refusal of the partner's. Each names the controls of the signed-receipt
 * card (`SignedReceiptCard`) by their labels. Every one fires before any of
 * this party's data is sent.
 */

const SIGNED_RECEIPT_CARD = "'Signed receipt'";

const TURN_SIGNING_ON = `turn on 'Sign a receipt' under ${SIGNED_RECEIPT_CARD}`;

/** The next step of a seat whose exchange needs a fresh invitation. */
const FRESH_INVITATION_STEP: Record<ExchangeSeat, string> = {
  inviter:
    "choose Start over with a fresh invitation and send your partner the " +
    "new invitation",
  acceptor:
    "ask your partner for a new invitation and choose Start over with a " +
    "fresh invitation",
};

/** How a seat starts a signed exchange after its partner refused an unsigned
 * one. */
const SIGN_TOO_STEP: Record<ExchangeSeat, string> = {
  inviter:
    `choose Start over with a fresh invitation, ${TURN_SIGNING_ON}, and ` +
    "send your partner the new invitation",
  acceptor:
    "ask your partner for a new invitation, choose Start over with a fresh " +
    `invitation, and ${TURN_SIGNING_ON} when you accept it`,
};

/** A partner's refusal of this party's certificate, ready for the alert. */
export interface PartnerCertificateStop {
  title: string;
  message: string;
}

/**
 * The copy for a partner that stopped the exchange over this party's
 * certificate: absent where this party does not sign and the partner does,
 * divergent where the partner holds another fingerprint for it. `undefined`
 * for any other reason.
 */
export function partnerCertificateStopCopy(
  reason: string | undefined,
  seat: ExchangeSeat,
): PartnerCertificateStop | undefined {
  if (reason === PARTNER_CERTIFICATE_ABSENT_ABORT_REASON)
    return {
      title: "Your partner signs receipts",
      message:
        "The exchange stopped before any of your data was sent because your " +
        "partner signs receipts and this exchange does not. To sign too, " +
        `${SIGN_TOO_STEP[seat]}.`,
    };
  if (reason === PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON)
    return {
      title: "Your partner has a different fingerprint for you",
      message:
        "The exchange stopped before any of your data was sent because your " +
        "partner has a different signing fingerprint on file for you. Copy " +
        `your fingerprint under ${SIGNED_RECEIPT_CARD} and send it to your ` +
        "partner to replace the old one, or, if you have the identity file " +
        "they pinned, use 'Load an identity from a file' there instead. " +
        `Then ${FRESH_INVITATION_STEP[seat]}.`,
    };
  return undefined;
}

/**
 * This browser's own copy for each terms-time refusal of the partner's
 * certificate. A run in this browser pins no fingerprint ahead of time, so a
 * partner's new identity is taken at the next first contact and nothing is
 * entered here.
 */
const OWN_REFUSAL_COPY: Record<PartnerCertificateRefusalKind, string> = {
  unreadable:
    "Your partner presented a signing certificate this version of Alcove " +
    "cannot read, so the exchange stopped before any of your data was sent. " +
    "Ask your partner to check that you both run the same version. If you " +
    "do, their signing identity is damaged: ask them to make a new one, then " +
    "start over with a fresh invitation.",
  absent:
    "Your partner is not signing receipts, so the exchange stopped before any " +
    "of your data was sent. Ask them to sign receipts and start over with a " +
    "fresh invitation, or start over and turn off 'Sign a receipt' under " +
    `${SIGNED_RECEIPT_CARD}.`,
  unverified:
    "Your partner's signing certificate does not verify under its own key, " +
    "so the exchange stopped before any of your data was sent. Their signing " +
    "identity is damaged: ask them to make a new one, then start over with a " +
    "fresh invitation.",
  unauthorizedIdentity:
    "Your partner's signing certificate is for a name other than the one in " +
    "their terms, so the exchange stopped before any of your data was sent. " +
    "Ask your partner to sign as the name in their terms, then start over " +
    "with a fresh invitation.",
  divergent:
    "Your partner's signing certificate is not the one this exchange " +
    "expected, so it stopped before any of your data was sent. Ask your " +
    "partner for their current fingerprint, then start over with a fresh " +
    "invitation.",
};

/**
 * This browser's copy for its own terms-time refusal of the partner's
 * certificate, identified by the literal core raised, or `undefined` for any
 * other failure.
 */
export function ownCertificateRefusalCopy(
  failureText: string,
): string | undefined {
  for (const [kind, message] of Object.entries(
    PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  ))
    if (failureText.includes(message))
      return OWN_REFUSAL_COPY[kind as PartnerCertificateRefusalKind];
  return undefined;
}
