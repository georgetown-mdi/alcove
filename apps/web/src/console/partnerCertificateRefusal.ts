import {
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  PINNED_PARTNER_CERTIFICATE_CHECK_FAILURE_STEPS,
} from "@alcove/exchange/signingChecks";

import {
  DISCARD_AND_OPEN_THE_CONFIGURATION,
  GO_BACK_TO_EDITING,
} from "./mountedConfiguration";
import {
  moveOutOfWorkingFolderStep,
  upperFirst,
} from "./consoleInvitationModel";

import type {
  DivergentPartnerCertificate,
  PartnerCertificateRefusalKind,
} from "@alcove/exchange/signingChecks";
import type {
  PartnerCertificateTrustEnding,
  PartnerCertificateTrustOutcome,
} from "@psi/jobClient/partnerCertificateTrustClient";
import type { ExchangeSeat } from "@exchange/exchangeRun";

/**
 * What the console says about each of the five refusals the terms-time
 * partner-certificate pin raises.
 *
 * The library's own messages state the cause and then a remedy in configuration
 * keys
 * -- replace `signing.partner_fingerprint`, set `signing.mode` -- which is the
 * command line's instruction and not one a console operator can take: the
 * console writes the configuration each run is driven by itself, and the
 * controls the operator does hold are the receipts card's own fields, a new
 * invitation, and, for a certificate other than the pin, the control that
 * trusts the presented fingerprint. Each message here states the same cause
 * in the console's words and names those instead.
 *
 * The refusal is identified from the whole literal the library raised, found in
 * the failure text the relay delivered. That text holds the refusal whole on
 * the path the seat reads -- the relayed cause chain, whose per-link budget is
 * wider than any of the five (docs/spec/SERVER_JOB_SUBPROCESS.md, the terminal error's
 * cause chain) -- and a refusal that arrives cut reaches the operator in the
 * library's own words, which name the cause correctly and a remedy they have to
 * translate.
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
 * states. The inviter's earlier pair stays in the working folder, where
 * `alcove invite` refuses to create one over it.
 */
export function consoleNewInvitationStep(seat: ExchangeSeat): string {
  return seat === "inviter"
    ? `start over, ${moveOutOfWorkingFolderStep()}, create a new ` +
        "invitation, and send it to your partner"
    : "ask your partner for a new invitation and choose Start over with a " +
        "fresh invitation";
}

/** The title over a run stopped because the partner presented a certificate
 * other than the pinned one. */
export const DIVERGENT_CERTIFICATE_TITLE =
  "Your partner presented a different signing certificate";

/** The label of the control that makes the presented fingerprint the pin. */
export const TRUST_PRESENTED_FINGERPRINT_LABEL = "Trust presented fingerprint";

const PRESENTED_FINGERPRINT_TRUSTED =
  "You trusted the presented fingerprint, and the alcove.yaml in your " +
  "working folder now pins it.";

/** How `seat`'s run screen takes the file as it is: the inviter's opens it
 * itself. */
const openTheFiles = (seat: ExchangeSeat): string =>
  seat === "inviter" ? GO_BACK_TO_EDITING : DISCARD_AND_OPEN_THE_CONFIGURATION;

/** What the console says once the working folder's `alcove.yaml` pins the
 * presented fingerprint. */
export const TRUSTED_PRESENTED_FINGERPRINT_STEP = `${PRESENTED_FINGERPRINT_TRUSTED} Choose Try again to run the exchange again.`;

/** What the console says on a run's own screen once it answered
 * `trusted-file-changed`: it retries a run of an invitation created or
 * accepted here only over the file as that run left it. */
export const trustedFileChangedStep = (seat: ExchangeSeat): string =>
  `${PRESENTED_FINGERPRINT_TRUSTED} That file changed since this run, so ` +
  `${openTheFiles(seat)}.`;

/** The file may hold another pin, one that cannot be read, or none, and a run
 * with none pins whatever certificate the partner presents, so the operator
 * checks the setting before running again. */
const PIN_ON_FILE_CHANGED =
  "The pin on file in your working folder changed since this run, so the " +
  "fingerprint was not written. Check that signing.partner_fingerprint in " +
  "the alcove.yaml there is the fingerprint your partner gives you, then";

/** What the start page says once the trust step has its answer, for a stopped
 * run it found again, which it discards rather than retries. An invitation
 * created or accepted here runs again as the opened file: the page holds
 * nothing to start it from. */
export const foundRunTrustAnsweredStep = (
  answer: PartnerCertificateTrustEnding,
  openedRun: boolean,
): string => {
  if (answer !== "pin-changed")
    return `${PRESENTED_FINGERPRINT_TRUSTED} ${openedRun ? "Discard this run, then run the exchange again" : upperFirst(DISCARD_AND_OPEN_THE_CONFIGURATION)}.`;
  return `${PIN_ON_FILE_CHANGED} ${openedRun ? "discard this run and run the exchange again" : DISCARD_AND_OPEN_THE_CONFIGURATION}.`;
};

/** What the console says on a run's own screen once it answered
 * `pin-changed`. Only a run of the `alcove.yaml` the operator opened is
 * retried over a file that changed since. */
export const pinChangedStep = (
  openedRun: boolean,
  seat: ExchangeSeat,
): string =>
  `${PIN_ON_FILE_CHANGED} ${openedRun ? "choose Try again" : openTheFiles(seat)}.`;

/** What a run's own screen says once the trust step has its answer. */
export const trustAnsweredStep = (
  answer: PartnerCertificateTrustEnding,
  openedRun: boolean,
  seat: ExchangeSeat,
): string => {
  switch (answer) {
    case "trusted":
      return TRUSTED_PRESENTED_FINGERPRINT_STEP;
    case "trusted-file-changed":
      return trustedFileChangedStep(seat);
    case "pin-changed":
      return pinChangedStep(openedRun, seat);
  }
};

/** All the page says of a trust not confirmed where it holds the control. */
export const TRUST_NOT_CONFIRMED =
  "The console could not confirm whether the fingerprint was saved.";

const TRUST_NOT_CONFIRMED_RETRY = `${TRUST_NOT_CONFIRMED} Choose '${TRUST_PRESENTED_FINGERPRINT_LABEL}' again.`;

/** Why a trust of the presented fingerprint changed nothing, by the console's
 * answer, where the control stays. */
export const PARTNER_CERTIFICATE_TRUST_FAILURE: Record<
  Exclude<PartnerCertificateTrustOutcome, PartnerCertificateTrustEnding>,
  string
> = {
  refused:
    "Alcove could not write the fingerprint, so the alcove.yaml in your " +
    "working folder was not changed. To trust it, set " +
    "signing.partner_fingerprint in that file to the presented fingerprint " +
    `shown above. Then choose '${TRUST_PRESENTED_FINGERPRINT_LABEL}' again.`,
  busy:
    "The console is changing the files in your working folder. Choose " +
    `'${TRUST_PRESENTED_FINGERPRINT_LABEL}' again in a moment.`,
  unavailable:
    "The console no longer holds this run's refusal, so nothing was " +
    "changed. Choose Start over to run the exchange again.",
  failed: TRUST_NOT_CONFIRMED_RETRY,
  error: TRUST_NOT_CONFIRMED_RETRY,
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
    "The pin on file is unchanged. Before you change it, ask your partner " +
    "for their fingerprint and check it against the presented one. If they " +
    "changed signing keys and the presented fingerprint is " +
    `theirs, choose '${TRUST_PRESENTED_FINGERPRINT_LABEL}' and run the ` +
    "exchange again. If they did not change it, keep the pin and ask them to " +
    "sign with the key whose fingerprint is pinned, then run the " +
    "exchange again."
  );
}

/**
 * The console's remedy copy, one per refusal and seat. Declared over the
 * library's union, so a refusal added there is a compile error here rather than
 * a case that reaches the operator naming a configuration key. The two check
 * failures take their pinned-path copy where the library's message holds the
 * step it adds there: the pin is unchanged, and no step re-invites or trusts.
 */
const CONSOLE_REFUSAL_COPY: Record<
  PartnerCertificateRefusalKind,
  (
    seat: ExchangeSeat,
    divergence: DivergentPartnerCertificate | undefined,
    failureText: string,
  ) => string | undefined
> = {
  unreadable: (seat) =>
    "Your partner presented a signing certificate Alcove cannot read, so the " +
    "exchange stopped and sent none of your data. Ask your partner to check " +
    "that you both run the same Alcove version. If the versions match, their " +
    "signing key is damaged: ask them to make a new one, then " +
    `${consoleNewInvitationStep(seat)}. To exchange without a receipt ` +
    `instead, ${consoleStartOverStep(seat, RUN_UNSIGNED)}.`,
  absent: (seat) =>
    "Your partner is not signing receipts, so the exchange stopped and sent " +
    "none of your data. Ask them to sign receipts (in the web app, 'Sign a " +
    `receipt' under 'Signed receipt'), then ${consoleStartOverStep(seat)}. ` +
    `To run it unsigned instead, ${consoleStartOverStep(seat, RUN_UNSIGNED)}.`,
  unverified: (seat, _divergence, failureText) =>
    failureText.includes(
      PINNED_PARTNER_CERTIFICATE_CHECK_FAILURE_STEPS.unverified,
    )
      ? "Your partner's signing certificate does not verify under its own " +
        "key, so the exchange stopped and sent none of your data. The pin on " +
        "file is unchanged. Their signing key is damaged: ask your " +
        "partner to make a new signing key, then run the exchange again."
      : "Your partner's signing certificate does not verify under its own " +
        "key, so the exchange stopped and sent none of your data. " +
        "Their signing key is damaged. Ask your partner to make a new " +
        `one, then ${consoleNewInvitationStep(seat)}.`,
  unauthorizedIdentity: (seat, _divergence, failureText) =>
    failureText.includes(
      PINNED_PARTNER_CERTIFICATE_CHECK_FAILURE_STEPS.unauthorizedIdentity,
    )
      ? "Your partner's signing certificate does not cover the name under " +
        "which they agreed on the terms, so the exchange stopped and sent " +
        "none of your data. The pin on file is unchanged. Ask your partner " +
        "to sign with the key bound to the name in their terms, then " +
        "run the exchange again."
      : "Your partner's signing certificate does not cover the name under " +
        "which they agreed on the terms, so the exchange stopped and sent " +
        "none of your data: a certificate bound to another name could " +
        "never sign a receipt this exchange would accept. Ask your partner " +
        "to present the certificate bound to the name under which they " +
        "agree on the terms, or to agree on terms under the name their " +
        `certificate holds, then ${consoleStartOverStep(seat)}.`,
  divergent: (_seat, divergence) => divergentRefusalCopy(divergence),
};

/**
 * The console's copy for whichever terms-time pin refusal the relayed failure
 * text holds, for the seat that ran it, or `undefined` for a failure that is
 * none of them, or a divergent one stating no fingerprints -- which the seat
 * then shows as it arrived. `divergence` is the two fingerprints the run's
 * terminal event stated.
 */
export function consolePartnerCertificateRefusal(
  failureText: string,
  seat: ExchangeSeat,
  divergence?: DivergentPartnerCertificate,
): string | undefined {
  for (const [kind, message] of Object.entries(
    PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  ))
    if (failureText.includes(message))
      return CONSOLE_REFUSAL_COPY[kind as PartnerCertificateRefusalKind](
        seat,
        divergence,
        failureText,
      );
  return undefined;
}
