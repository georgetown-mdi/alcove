import { PARTNER_CERTIFICATE_REFUSAL_MESSAGES } from "@alcove/core";

import type { PartnerCertificateRefusalKind } from "@alcove/core";

import type { ExchangeSeat } from "@exchange/exchangeRun";

/**
 * What the console says about each of the five refusals the terms-time
 * partner-certificate pin raises.
 *
 * Core's own messages state the cause and then a remedy in configuration keys
 * -- replace `signing.partner_fingerprint`, set `signing.mode` -- which is the
 * command line's instruction and not one a console operator can take: the
 * console writes the configuration each run is driven by itself, and the
 * controls the operator does hold are the receipts card's own fields and a new
 * invitation, which replaces the partner pin. Each message here states the
 * same cause in the console's words and names those instead.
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
 * How a console seat gets a new invitation, which replaces the seat's own
 * partner pin: the inviter's is composed with no pin, so its first exchange
 * pins the certificate the partner presents, and the acceptor's acceptance
 * pins the fingerprint it states. It replaces the partner's pin the same two
 * ways, a re-invite from the command line included: `alcove invite` from an
 * existing configuration clears the pin it holds.
 */
export function consoleNewInvitationStep(seat: ExchangeSeat): string {
  return seat === "inviter"
    ? "start over, create a new invitation, and send it to your partner"
    : "ask your partner for a new invitation and choose Start over with a " +
        "fresh invitation";
}

/**
 * The console's remedy copy, one per refusal and seat. Declared over core's
 * union, so a refusal added there is a compile error here rather than a case
 * that reaches the operator naming a configuration key.
 */
const CONSOLE_REFUSAL_COPY: Record<
  PartnerCertificateRefusalKind,
  (seat: ExchangeSeat) => string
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
  divergent: (seat) =>
    "Your partner signs with a different identity from the one pinned for " +
    "this exchange, so the exchange stopped and sent none of your data. If " +
    `they changed signing identity, ${consoleNewInvitationStep(seat)}. The ` +
    "new invitation replaces the pin.",
};

/**
 * The console's copy for whichever terms-time pin refusal the relayed failure
 * text holds, for the seat that ran it, or `undefined` for a failure that is
 * none of them -- which the seat then shows as it arrived.
 */
export function consolePartnerCertificateRefusal(
  failureText: string,
  seat: ExchangeSeat,
): string | undefined {
  for (const [kind, message] of Object.entries(
    PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  ))
    if (failureText.includes(message))
      return CONSOLE_REFUSAL_COPY[kind as PartnerCertificateRefusalKind](seat);
  return undefined;
}
