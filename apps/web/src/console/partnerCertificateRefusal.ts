import { PARTNER_CERTIFICATE_REFUSAL_MESSAGES } from "@alcove/core";

import type { PartnerCertificateRefusalKind } from "@alcove/core";

/**
 * What the console says about each of the five refusals the terms-time
 * partner-certificate pin raises.
 *
 * Core's own messages state the cause and then a remedy in configuration keys
 * -- replace `signing.partner_fingerprint`, set `signing.mode` -- which is the
 * command line's instruction and not one a console operator can take: the
 * console writes the configuration each run is driven by itself, and the
 * controls the operator does hold are the receipts card's own fields. Each
 * message here states the same cause in the console's words and names those
 * controls instead.
 *
 * The refusal is identified from the whole literal core raised, found in the
 * failure text the relay delivered. That text holds the refusal whole on the
 * path the seat reads -- the relayed cause chain, whose per-link budget is
 * wider than any of the five (docs/spec/SERVER_JOB_API.md, the terminal error's
 * cause chain) -- and a refusal that arrives cut reaches the operator in core's
 * own words, which name the cause correctly and a remedy they have to translate.
 */

/** The receipts card's option that runs an exchange unsigned, as labelled. */
const RUN_UNSIGNED =
  "choose 'No receipt - the ordinary unsigned record only' under 'What this " +
  "exchange produces'";

/** Where the operator enters a partner's new fingerprint, as labelled. */
const ENTER_NEW_FINGERPRINT =
  "enter it in 'Your partner's fingerprint', and run the exchange again";

/**
 * The console's remedy copy, one per refusal. Declared over core's union, so a
 * refusal added there is a compile error here rather than a case that reaches
 * the operator naming a configuration key.
 */
const CONSOLE_REFUSAL_COPY: Record<PartnerCertificateRefusalKind, string> = {
  unreadable:
    "Your partner presented a signing certificate Alcove cannot read, so the " +
    "exchange stopped and sent none of your data. Ask your partner to check " +
    "that you both run the same Alcove version. If the versions match, their " +
    "signing identity is damaged: ask them to make a new one and send you " +
    `only its fingerprint, then ${ENTER_NEW_FINGERPRINT}. To exchange ` +
    `without a receipt instead, ${RUN_UNSIGNED}.`,
  absent:
    "Your partner is not signing receipts, so the exchange stopped and sent " +
    "none of your data. Ask them to sign receipts (in the web app, 'Sign a " +
    "receipt' under 'Signed receipt') and run the exchange again, or " +
    `${RUN_UNSIGNED} to run it unsigned.`,
  unverified:
    "Your partner's signing certificate does not verify under its own key, so " +
    "nothing was pinned, and the exchange stopped and sent none of your data. " +
    "Their signing identity is damaged. Ask your partner to make a new one " +
    `and send you only its fingerprint, then ${ENTER_NEW_FINGERPRINT}.`,
  unauthorizedIdentity:
    "Your partner's signing certificate does not cover the name under which " +
    "they agreed on the terms, so nothing was pinned, and the exchange stopped " +
    "and sent none of your data: a certificate bound to another party could " +
    "never sign a receipt this exchange would accept. Ask your partner to " +
    "present the certificate bound to the name under which they agree on the " +
    "terms, or to agree on terms under the name their certificate holds, then " +
    "run the exchange again.",
  divergent:
    "Your partner presented a signing certificate that is not the one you " +
    "pinned, so the exchange stopped and sent none of your data, and the " +
    "fingerprint you entered is unchanged. If your partner changed signing " +
    "identity, ask them for its fingerprint (the command line prints it with " +
    "'alcove fingerprint', and the web app shows it under 'Signed receipt'), " +
    "then replace the value in 'Your partner's fingerprint' with it and run " +
    "the exchange again.",
};

/**
 * The console's copy for whichever terms-time pin refusal the relayed failure
 * text holds, or `undefined` for a failure that is none of them -- which the
 * seat then shows as it arrived.
 */
export function consolePartnerCertificateRefusal(
  failureText: string,
): string | undefined {
  for (const [kind, message] of Object.entries(
    PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  ))
    if (failureText.includes(message))
      return CONSOLE_REFUSAL_COPY[kind as PartnerCertificateRefusalKind];
  return undefined;
}
