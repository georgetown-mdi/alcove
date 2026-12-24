import {
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
} from "@alcove/connection/partnerAbortFrame";
import { PARTNER_CERTIFICATE_REFUSAL_MESSAGES } from "@alcove/core/exchange/signingChecks";

import type {
  DivergentPartnerCertificate,
  PartnerCertificateRefusalKind,
} from "@alcove/core/exchange/signingChecks";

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

/** The next step of a seat whose exchange needs a fresh invitation. The
 * acceptor's start-over control opens the home page, which also offers to
 * create an invitation, so its step says the new invitation is the partner's
 * to accept. */
const FRESH_INVITATION_STEP: Record<ExchangeSeat, string> = {
  inviter:
    "choose Start over with a fresh invitation and send your partner the " +
    "new invitation",
  acceptor:
    "ask your partner for a new invitation and choose Start over with a " +
    "fresh invitation to accept it",
};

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
 * The divergent stop's message, by seat. The inviter cannot tell whether the
 * partner's pin came from the invitation (a one-off acceptor, with no trust
 * control) or from an earlier exchange, so its copy sends a fresh invitation,
 * which states the fingerprint it signs with, and asks for no trust step.
 */
const DIVERGENT_STOP_MESSAGE: Record<ExchangeSeat, string> = {
  inviter:
    "The exchange stopped because your partner expects a different signing " +
    "fingerprint for you. If this browser holds the identity they expect, " +
    `${startOverStep("inviter", "choose it under 'Sign as'")}. If it does ` +
    "not, choose Start over with a fresh invitation and send your partner " +
    "the new invitation, which states the fingerprint you sign with. Ask " +
    "your partner to check that fingerprint with you ('Copy fingerprint' " +
    "under 'Signing identities' on the home page) before they accept it.",
  acceptor:
    "The exchange stopped because your partner has a different signing " +
    "fingerprint on file for you. If this browser holds the identity " +
    "they have on file, " +
    `${startOverStep("acceptor", "choose it under 'Sign as'")}. If it does ` +
    "not, ask your partner to check your fingerprint with you ('Copy " +
    "fingerprint' under 'Signing identities' on the home page) and to " +
    `trust it on their side, then ${FRESH_INVITATION_STEP.acceptor}.`,
};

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
        `exchange does not. To sign too, ${startOverSigningStep(seat, "on")}. ` +
        "Or ask your partner to stop signing receipts for this exchange, " +
        `then ${FRESH_INVITATION_STEP[seat]}.`,
    };
  if (reason === PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON)
    return {
      title: "Your partner has a different fingerprint for you",
      message: DIVERGENT_STOP_MESSAGE[seat],
    };
  return undefined;
}

/** This browser's own copy for each refusal of the partner's certificate a
 * run here raises, by seat, and for `divergent`, by the two fingerprints the
 * refusal met where the error has them. */
const OWN_REFUSAL_COPY: Record<
  PartnerCertificateRefusalKind,
  (seat: ExchangeSeat, divergence?: DivergentPartnerCertificate) => string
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
  divergent: oneOffDivergentRefusalCopy,
};

/**
 * The one-off exchange's own refusal of a partner certificate other than the
 * one it expects: the condition, both fingerprints where the error has them,
 * the two likely causes, then the fresh invitation, which is the one-off
 * exchange's only source of the fingerprint it expects.
 */
function oneOffDivergentRefusalCopy(
  seat: ExchangeSeat,
  divergence?: DivergentPartnerCertificate,
): string {
  return (
    "The other party presented a signing certificate other than the one " +
    "this exchange expects, so the exchange stopped before any of your data " +
    "was sent. " +
    (divergence === undefined
      ? ""
      : `Expected fingerprint: ${divergence.pinned}. Presented ` +
        `fingerprint: ${divergence.presented}. `) +
    "Your partner may have changed signing identity, or someone other than " +
    "your partner may hold this invitation. Check with your partner whether " +
    "the presented fingerprint is theirs. Either way, " +
    `${FRESH_INVITATION_STEP[seat]}.`
  );
}

/**
 * This browser's copy for its own terms-time refusal of the partner's
 * certificate, identified by the literal core raised, or `undefined` for any
 * other failure. `divergence` is the divergent refusal's two fingerprints
 * (core's `divergentPartnerCertificate` of the error).
 */
export function ownCertificateRefusalCopy(
  failureText: string,
  seat: ExchangeSeat,
  divergence?: DivergentPartnerCertificate,
): string | undefined {
  for (const kind of Object.keys(
    OWN_REFUSAL_COPY,
  ) as Array<PartnerCertificateRefusalKind>)
    if (failureText.includes(PARTNER_CERTIFICATE_REFUSAL_MESSAGES[kind]))
      return OWN_REFUSAL_COPY[kind](seat, divergence);
  return undefined;
}
