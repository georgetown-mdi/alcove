import {
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
} from "@alcove/core";

import type { PartnerCertificateRefusalKind } from "@alcove/core";

import type { ExchangeSeat } from "./exchangeRun";

/**
 * What an exchange run in this browser says when a signing certificate stops
 * it: the partner's refusal of this party's certificate, by the fixed abort
 * reason it sent, and this browser's own refusal of the partner's at the
 * terms exchange, before any of this party's data is sent. Each names the
 * controls of the signed-receipt card (`SignedReceiptCard`) and the home
 * page's signing identities (`SigningIdentities`) by their labels. The
 * partner's refusal can reach a responder that has already sent its masked
 * set, so its copy claims nothing about what was sent.
 */

const SIGNED_RECEIPT_CARD = "'Signed receipt'";

/** The next step of a seat whose exchange needs a fresh invitation. */
const FRESH_INVITATION_STEP: Record<ExchangeSeat, string> = {
  inviter:
    "choose Start over with a fresh invitation and send your partner the " +
    "new invitation",
  acceptor:
    "ask your partner for a new invitation and choose Start over with a " +
    "fresh invitation",
};

/** An acceptor's route where its partner invited from the command line,
 * whose new invitation leaves its own pin in place. */
const COMMAND_LINE_INVITER_SETS_PIN =
  " A partner who invited you from the command line instead sets " +
  "signing.partner_fingerprint to your fingerprint ('Copy fingerprint' " +
  "under 'Signing identities' on the home page).";

/** How a seat starts over, doing `action` on the setup screens first. */
function startOverStep(seat: ExchangeSeat, action: string): string {
  return seat === "inviter"
    ? `choose Start over with a fresh invitation, ${action}, and send your ` +
        "partner the new invitation"
    : "ask your partner for a new invitation, choose Start over with a fresh " +
        `invitation, and ${action} when you accept it`;
}

/** How a seat starts over with 'Sign a receipt' turned on or off. */
function startOverSigningStep(seat: ExchangeSeat, turn: "on" | "off"): string {
  return startOverStep(
    seat,
    `turn ${turn} 'Sign a receipt' under ${SIGNED_RECEIPT_CARD}`,
  );
}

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
        "The exchange stopped because your partner signs receipts and this " +
        `exchange does not. To sign too, ${startOverSigningStep(seat, "on")}.`,
    };
  if (reason === PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON)
    return {
      title: "Your partner has a different fingerprint for you",
      message:
        "The exchange stopped because your partner has a different signing " +
        "fingerprint on file for you. If this browser holds the identity " +
        `they pinned, ${startOverStep(seat, "choose it under 'Sign as'")}. ` +
        `If it does not, ${FRESH_INVITATION_STEP[seat]}: a new invitation ` +
        "replaces the fingerprint your partner holds for you." +
        (seat === "acceptor" ? COMMAND_LINE_INVITER_SETS_PIN : ""),
    };
  return undefined;
}

/** This browser's own copy for each refusal of the partner's certificate a
 * run here raises, by seat. */
const OWN_REFUSAL_COPY: Record<
  PartnerCertificateRefusalKind,
  (seat: ExchangeSeat) => string
> = {
  unreadable: (seat) =>
    "Your partner presented a signing certificate this version of Alcove " +
    "cannot read, so the exchange stopped before any of your data was " +
    "sent. Ask your partner to check that you both run the same version. " +
    "If you do, their signing identity is damaged: ask them to make a new " +
    `one, then ${FRESH_INVITATION_STEP[seat]}. To exchange without a ` +
    `receipt instead, ${startOverSigningStep(seat, "off")}.`,
  absent: (seat) =>
    "Your partner is not signing receipts, so the exchange stopped before " +
    "any of your data was sent. Ask them to sign receipts, then " +
    `${FRESH_INVITATION_STEP[seat]}. To exchange without a receipt ` +
    `instead, ${startOverSigningStep(seat, "off")}.`,
  unverified: (seat) =>
    "Your partner's signing certificate does not verify under its own key, " +
    "so the exchange stopped before any of your data was sent. Their " +
    "signing identity is damaged: ask them to make a new one, then " +
    `${FRESH_INVITATION_STEP[seat]}.`,
  unauthorizedIdentity: (seat) =>
    "Your partner's signing certificate is for a name other than the one in " +
    "their terms, so the exchange stopped before any of your data was " +
    "sent. Ask your partner to sign as the name in their terms, then " +
    `${FRESH_INVITATION_STEP[seat]}.`,
  divergent: (seat) =>
    "Your partner signs with a different identity from the one this " +
    "exchange expects, so the exchange stopped before any of your data " +
    `was sent. If they changed signing identity, ${FRESH_INVITATION_STEP[seat]}.`,
};

/**
 * This browser's copy for its own terms-time refusal of the partner's
 * certificate, identified by the literal core raised, or `undefined` for any
 * other failure.
 */
export function ownCertificateRefusalCopy(
  failureText: string,
  seat: ExchangeSeat,
): string | undefined {
  for (const kind of Object.keys(
    OWN_REFUSAL_COPY,
  ) as Array<PartnerCertificateRefusalKind>)
    if (failureText.includes(PARTNER_CERTIFICATE_REFUSAL_MESSAGES[kind]))
      return OWN_REFUSAL_COPY[kind](seat);
  return undefined;
}
