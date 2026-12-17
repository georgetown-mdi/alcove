import {
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  UNCONFIRMED_PIN_DIVERGENCE_REASON,
} from "@alcove/core";

import type {
  DivergentPartnerCertificate,
  PartnerCertificateRefusalKind,
} from "@alcove/core";

import type { ExchangeSeat } from "@exchange/exchangeRun";
import type { PartnerCertificateTrustOutcome } from "@psi/jobClient/partnerCertificateTrustClient";

/**
 * What the console says about each of the five refusals the terms-time
 * partner-certificate pin raises.
 *
 * Core's own messages state the cause and then a remedy in configuration keys
 * -- replace `signing.partner_fingerprint`, set `signing.mode` -- which is the
 * command line's instruction and not one a console operator can take: the
 * console writes the configuration each run is driven by itself, and the
 * controls the operator does hold are the receipts card's own fields, a new
 * invitation, and, for a certificate other than the pin, the control that
 * trusts the presented fingerprint. Each message here states the same cause
 * in the console's words and names those instead.
 *
 * The refusal is identified from the whole literal core raised, found in the
 * failure text the relay delivered. That text holds the refusal whole on the
 * path the seat reads -- the relayed cause chain, whose per-link budget is
 * wider than any of the five (docs/spec/SERVER_JOB_SUBPROCESS.md, the terminal error's
 * cause chain) -- and a refusal that arrives cut reaches the operator in core's
 * own words, which name the cause correctly and a remedy they have to translate.
 */

/** The receipts card's option that runs an exchange unsigned, as labelled. */
const RUN_UNSIGNED =
  "choose 'No receipt - the ordinary unsigned record only' under 'What this " +
  "exchange produces'";

/** The receipts card's option that signs a receipt, as labelled. */
export const RUN_SIGNED =
  "choose 'Signed receipt both parties and an auditor can check' under " +
  "'What this exchange produces'";

/**
 * How a console seat runs the exchange again after a refusal, doing `action`
 * on the receipts card first where one is given: the acceptor's failure drops
 * the invitation, so it needs a new one from its partner.
 */
export function consoleStartOverStep(
  seat: ExchangeSeat,
  action?: string,
): string {
  if (seat === "inviter")
    return action === undefined
      ? "start over and run the exchange again"
      : `start over, ${action}, and run the exchange again`;
  return action === undefined
    ? "ask your partner for a new invitation and choose Start over with a " +
        "fresh invitation"
    : "ask your partner for a new invitation, choose Start over with a fresh " +
        `invitation, and ${action} when you accept it`;
}

/**
 * How a console seat gets a new invitation for a new exchange: the inviter's
 * is composed with no pin, so its first exchange pins the certificate the
 * partner presents, and the acceptor's acceptance pins the fingerprint it
 * states.
 */
export function consoleNewInvitationStep(seat: ExchangeSeat): string {
  return seat === "inviter"
    ? "start over, create a new invitation, and send it to your partner"
    : "ask your partner for a new invitation and choose Start over with a " +
        "fresh invitation";
}

/** The title over a run stopped because the partner presented a certificate
 * other than the pinned one. */
export const DIVERGENT_CERTIFICATE_TITLE =
  "Your partner presented a different signing certificate";

/** The label of the control that makes the presented fingerprint the pin. */
export const TRUST_PRESENTED_FINGERPRINT_LABEL =
  "Trust the presented fingerprint";

/** What the console says once the working folder's `alcove.yaml` pins the
 * presented fingerprint. */
export const TRUSTED_PRESENTED_FINGERPRINT_STEP =
  "You trusted the presented fingerprint, and the alcove.yaml in your " +
  "working folder now pins it. Choose Try again to run the exchange again.";

/** Why a trust of the presented fingerprint changed nothing, by the console's
 * answer. */
export const PARTNER_CERTIFICATE_TRUST_FAILURE: Record<
  Exclude<PartnerCertificateTrustOutcome, "trusted">,
  string
> = {
  refused:
    "Alcove refused to write the fingerprint, so the alcove.yaml in your " +
    "working folder was not changed. To see why, run 'alcove config set " +
    "--partner-fingerprint' in the working folder with the presented " +
    "fingerprint shown above.",
  "pin-changed":
    "The pin on file in your working folder changed since this run, so the " +
    "fingerprint was not written. Choose Try again to check your partner " +
    "against the pin on file.",
  busy:
    "The console is changing the files in your working folder. Try again " +
    "in a moment.",
  unavailable:
    "The console no longer holds this run's refusal, so nothing was " +
    "changed. Choose Start over to run the exchange again.",
  error:
    "The console could not confirm whether the fingerprint was saved. " +
    `Choose '${TRUST_PRESENTED_FINGERPRINT_LABEL}' again.`,
};

/**
 * The console's copy for a certificate other than the pin, where the run
 * states both fingerprints, which the trust control beside it shows. Where it
 * states none, the CLI's own message, which holds both, is shown instead.
 */
function divergentRefusalCopy(
  divergence: DivergentPartnerCertificate | undefined,
): string | undefined {
  if (divergence === undefined) return undefined;
  return (
    "Your partner presented a signing certificate other than the one pinned " +
    "for this exchange, so the exchange stopped and sent none of your data. " +
    "The pin on file is unchanged. If your partner changed signing " +
    "identity, check with them that the presented fingerprint is theirs, " +
    `then choose '${TRUST_PRESENTED_FINGERPRINT_LABEL}' and run the exchange ` +
    "again. If they did not, keep the pin on file and ask them to sign with " +
    "the identity whose fingerprint is pinned."
  );
}

/**
 * The console's copy for a certificate other than a pin no run has
 * confirmed, which the CLI refuses with no trust step
 * ({@link UNCONFIRMED_PIN_DIVERGENCE_REASON}): a new invitation is the step.
 * It states the mark the working folder's `alcove.yaml` holds, not that no
 * run confirmed the pin: a run of an opened shared-folder file confirms it in
 * the run's own copy, and the opened file keeps the mark.
 */
function unconfirmedPinRefusalCopy(seat: ExchangeSeat): string {
  return (
    "Your partner presented a signing certificate other than the one pinned " +
    "for this exchange, so the exchange stopped and sent none of your data. " +
    "The alcove.yaml in your working folder marks the pin as not yet " +
    "confirmed by a run, so it cannot be replaced by trusting the presented " +
    "fingerprint. Whether or not your partner changed signing " +
    `identity, ${consoleNewInvitationStep(seat)}.`
  );
}

/**
 * The console's remedy copy, one per refusal and seat. Declared over core's
 * union, so a refusal added there is a compile error here rather than a case
 * that reaches the operator naming a configuration key.
 */
const CONSOLE_REFUSAL_COPY: Record<
  PartnerCertificateRefusalKind,
  (
    seat: ExchangeSeat,
    divergence: DivergentPartnerCertificate | undefined,
  ) => string | undefined
> = {
  unreadable: (seat) =>
    "Your partner presented a signing certificate Alcove cannot read, so the " +
    "exchange stopped and sent none of your data. Ask your partner to check " +
    "that you both run the same Alcove version. If the versions match, their " +
    "signing identity is damaged: ask them to make a new one, then " +
    `${consoleNewInvitationStep(seat)}. To exchange without a receipt ` +
    `instead, ${consoleStartOverStep(seat, RUN_UNSIGNED)}.`,
  absent: (seat) =>
    "Your partner is not signing receipts, so the exchange stopped and sent " +
    "none of your data. Ask them to sign receipts (in the web app, 'Sign a " +
    `receipt' under 'Signed receipt'), then ${consoleStartOverStep(seat)}. ` +
    `To run it unsigned instead, ${consoleStartOverStep(seat, RUN_UNSIGNED)}.`,
  unverified: (seat) =>
    "Your partner's signing certificate does not verify under its own key, so " +
    "the exchange stopped and sent none of your data. " +
    "Their signing identity is damaged. Ask your partner to make a new one, " +
    `then ${consoleNewInvitationStep(seat)}.`,
  unauthorizedIdentity: (seat) =>
    "Your partner's signing certificate does not cover the name under which " +
    "they agreed on the terms, so the exchange stopped and sent none of your " +
    "data: a certificate bound to another party could " +
    "never sign a receipt this exchange would accept. Ask your partner to " +
    "present the certificate bound to the name under which they agree on the " +
    "terms, or to agree on terms under the name their certificate holds, then " +
    `${consoleStartOverStep(seat)}.`,
  divergent: (_seat, divergence) => divergentRefusalCopy(divergence),
};

/**
 * The console's copy for whichever terms-time pin refusal the relayed failure
 * text holds, for the seat that ran it, or `undefined` for a failure that is
 * none of them, or a divergent one stating no fingerprints -- which the seat
 * then shows as it arrived. `divergence` is the two fingerprints the run's
 * terminal event stated. The CLI decides whether a divergent refusal offers
 * the trust step; one that does not states
 * {@link UNCONFIRMED_PIN_DIVERGENCE_REASON} and no fingerprints on the event.
 */
export function consolePartnerCertificateRefusal(
  failureText: string,
  seat: ExchangeSeat,
  divergence?: DivergentPartnerCertificate,
): string | undefined {
  if (failureText.includes(UNCONFIRMED_PIN_DIVERGENCE_REASON))
    return unconfirmedPinRefusalCopy(seat);
  for (const [kind, message] of Object.entries(
    PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  ))
    if (failureText.includes(message))
      return CONSOLE_REFUSAL_COPY[kind as PartnerCertificateRefusalKind](
        seat,
        divergence,
      );
  return undefined;
}
