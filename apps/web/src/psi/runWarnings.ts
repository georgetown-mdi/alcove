import {
  FINAL_MESSAGE_UNCONFIRMED_REMEDY,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import {
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { describeUndeclaredColumns } from "@alcove/linkage-terms/metadata";
import { partnerColumnsNotice } from "@alcove/linkage-terms/partnerColumnsNotice";
import { redactAndRenderWarning } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { SENT_COLUMNS_LABEL } from "./termsUpdateLabels";
import { dateTimeLabel } from "./formatting";

import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { FailureCauseOfKind } from "@alcove/failure-causes/failureCause";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import type { PartnerColumnsOutcome } from "@alcove/linkage-terms/partnerColumnsNotice";
import type { PreparedExchange } from "@alcove/exchange/exchange";

/**
 * Fold one driver `onWarning` message into a seat's accumulated run warnings.
 *
 * The seat's display boundary: escapes `message` once via
 * {@link sanitizeForDisplay} before it reaches state or the shared renderer
 * ({@link RunWarningsAlert}), which adds no pass of its own -- a second pass
 * here or downstream would double every literal backslash. Every seat's
 * driver `onWarning` slot folds through this function; the seat warning-sink
 * lint rule (`apps/web/eslint.config.js`) holds that routing. `maxLength` is a
 * whole-message composition budget, not the per-value default -- see
 * docs/spec/DISPLAY_ESCAPE.md, "Display sanitization escape format". A message
 * that marks this party's own paths shows those as typed and escapes the rest.
 */
export function appendSanitizedRunWarning<TWarning extends string>(
  current: ReadonlyArray<TWarning>,
  message: string | MessageWithOperatorText,
): Array<TWarning | Displayable> {
  return [
    ...current,
    typeof message === "string"
      ? sanitizeForDisplay(message, {
          maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
        })
      : redactAndRenderWarning(message),
  ];
}

/** `current` without the notice `message`, which the run raised through
 * {@link appendSanitizedRunWarning} and which no longer describes it. */
export function withdrawRunWarning<TWarning extends string>(
  current: ReadonlyArray<TWarning>,
  message: string,
): Array<TWarning> {
  const [shown] = appendSanitizedRunWarning<string>([], message);
  return current.filter((warning) => warning !== shown);
}

/**
 * The `runExchange` slot for what the two parties' terms differ in without
 * stopping the run, their dates, forwarded to `onWarning`, the sink a driver's
 * run states information through. It stands where the seat warning-sink lint
 * rule (`apps/web/eslint.config.js`) would ask a driver for
 * {@link appendSanitizedRunWarning}, and the raw forward is safe there because
 * the seat behind the sink folds the line through that function, so an escape
 * in the driver would be a second one.
 */
export function termsDifferenceSlot(onWarning: (message: string) => void): {
  onWarning: (message: string) => void;
} {
  return { onWarning };
}

/** The notice a browser SFTP run raises as it starts to wait, where it ignored
 * a file of the partner's for its age. The end of that wait has copy of its
 * own (`partnerFileTooOldCopy`, ./managed/managedFailureCopy.ts). */
export const PARTNER_FILE_TOO_OLD_RUN_NOTICE =
  "A file from your partner is in the folder, but it is too old for this " +
  "run, so this run is waiting for a new one. Ask your partner to start their " +
  "run again.";

/** What a browser SFTP run states when it ended the partner's run: the partner
 * had met this side's last run in the folder, which ended without the partner
 * being told, and which can have been on an earlier invitation. */
export const PARTNER_RUN_ENDED_RUN_NOTICE =
  "Your partner had already started this exchange with your last run, which " +
  "has ended, so their run was ended too. Ask your partner to start their run " +
  "again with the invitation this page uses.";

/** {@link PARTNER_RUN_ENDED_RUN_NOTICE} on the accepting side, whose partner
 * may make a new invitation at each run, as an online `alcove invite` does. */
export const PARTNER_RUN_ENDED_ACCEPTING_RUN_NOTICE =
  "Your partner had already started this exchange with your last run, which " +
  "has ended, so their run was ended too. Ask your partner to start their run " +
  "again. If they send you a new invitation, start again with that one.";

/** What a WebRTC run states, once, when the coordination server first refuses
 * its registration because it still holds this side's id. The run withdraws it
 * ({@link withdrawRunWarning}) as soon as the server admits a registration it
 * had refused. */
export const HELD_ID_RUN_NOTICE =
  "Your last connection may not have cleared yet. Trying again for up to 2 " +
  "minutes. If this exchange is open in another window, close that window.";

/** The notices that say what a run is doing before it meets the partner. */
const NOTICES_OF_THE_WAIT: ReadonlyArray<string> = [
  PARTNER_FILE_TOO_OLD_RUN_NOTICE,
  PARTNER_RUN_ENDED_RUN_NOTICE,
  PARTNER_RUN_ENDED_ACCEPTING_RUN_NOTICE,
  HELD_ID_RUN_NOTICE,
];

/** The run warnings a page shows. The {@link NOTICES_OF_THE_WAIT} show no
 * longer than `waiting`: before the partner is met, on a run that has not
 * failed. */
export function runWarningsToShow(
  warnings: ReadonlyArray<string>,
  waiting: boolean,
): ReadonlyArray<string> {
  return waiting
    ? warnings
    : warnings.filter((warning) => !NOTICES_OF_THE_WAIT.includes(warning));
}

/** How to send an undeclared column of a one-off run. */
const ONE_OFF_UNDECLARED_COLUMNS_REMEDY =
  'To send one, set it to "Sent to your partner" in the column settings.';

/** How to send an undeclared column of a saved exchange whose page offers the
 * column choice (`managedSentColumnsEditable`). */
export const SAVED_UNDECLARED_COLUMNS_REMEDY = `To send one, tick it under "${SENT_COLUMNS_LABEL}" on this exchange's page.`;

/** {@link SAVED_UNDECLARED_COLUMNS_REMEDY} where the page offers no such
 * choice. */
export const SAVED_WITHOUT_COLUMN_CHOICE_REMEDY =
  "To send one, set up a new exchange.";

/**
 * The run notice naming the input columns a run does not send because its
 * column settings do not declare them, ending with `remedy`, or `undefined`
 * when there are none or the run only counts matches, which sends no column.
 * Raised on a seat's run surface before the run connects;
 * composed raw, since the seat's `onWarning` sink escapes it
 * ({@link appendSanitizedRunWarning}).
 */
export function undeclaredColumnsRunNotice(
  prepared: Pick<PreparedExchange, "undeclaredColumns" | "linkageTerms">,
  remedy: string = ONE_OFF_UNDECLARED_COLUMNS_REMEDY,
): string | undefined {
  if (prepared.linkageTerms.algorithm === "psi-c") return undefined;
  return describeUndeclaredColumns(prepared.undeclaredColumns ?? [], remedy);
}

/**
 * The notice of a saved exchange's run that filled its unset receive list with
 * `columns`, the ones the partner declares it sends, as the run stands at
 * `outcome`. Composed raw, since the seat's `onNotice` sink escapes it
 * ({@link appendSanitizedRunWarning}).
 */
export function payloadReceiveTakenRunNotice(
  columns: ReadonlyArray<string>,
  outcome: PartnerColumnsOutcome,
): string {
  const unsaid = "This exchange did not say which columns to receive, so ";
  if (columns.length === 0)
    return (
      (outcome === "finished"
        ? "Your partner sent no columns. "
        : "Your partner declares no columns for you to receive. ") +
      unsaid +
      "this run saved that there are none. Later runs refuse a partner that " +
      "sends any unless you accept the change."
    );
  const saved =
    outcome === "finished"
      ? "the run took what your partner sends and saved the names"
      : "this run saved these names";
  return partnerColumnsNotice(
    columns,
    outcome,
    `${unsaid}${saved}. Later runs refuse a partner that sends a different ` +
      "list unless you accept the change.",
  );
}

/**
 * This app's remedy for a last message the partner did not confirm, raised
 * only after a run that reported its result, so only the partner's copy is
 * in doubt.
 */
export const FINAL_MESSAGE_UNCONFIRMED_WEB_REMEDY = `Your own results are complete. ${FINAL_MESSAGE_UNCONFIRMED_REMEDY}`;

/**
 * The run notice for a clean close whose wait for the partner's confirmation
 * of the last message ended as `ending`: the catalog's sentence, then
 * {@link FINAL_MESSAGE_UNCONFIRMED_WEB_REMEDY}.
 */
export function finalMessageUnconfirmedRunNotice(
  ending: FailureCauseOfKind<"final-message-unconfirmed">["ending"],
): string {
  return (
    `${failureCauseSentence({ kind: "final-message-unconfirmed", ending })} ` +
    FINAL_MESSAGE_UNCONFIRMED_WEB_REMEDY
  );
}

/**
 * The warning beside a first contact's notice where only the ECDSA
 * self-signature of the certificate it took was checked
 * (docs/spec/SIGNED_RECEIPT.md, "Limits"). Fixed text.
 */
export const PARTNER_CERTIFICATE_ML_DSA_87_NOT_CHECKED_RUN_NOTICE =
  "This run checked only the ECDSA signature of your partner's signing " +
  "certificate, since this browser cannot verify ML-DSA-87. To check its " +
  "ML-DSA-87 signature, open this run's receipt on the Verify an exchange " +
  "record page in Chromium, or run alcove record verify on it from the " +
  "standard Alcove image, not the -fips one. If this run writes no receipt, " +
  "check the first receipt from this partner that way before you rely on them.";

/**
 * The run notice for a first contact in a one-off run of this app, which
 * keeps no pin: the run took the certificate its partner presented, and an
 * exchange saved from it pins that fingerprint. The fingerprint is a digest
 * this party derived, so the text contains no partner-authored text.
 */
export function partnerCertificateFirstContactRunNotice(
  fingerprint: string,
): string {
  return (
    "This run had no fingerprint for your partner, so it took the signing " +
    `certificate your partner presented: fingerprint ${fingerprint}. If you ` +
    "save this exchange to run again, it pins that fingerprint, and every " +
    "later run refuses a certificate that does not match it."
  );
}

/**
 * The run notice for a first contact that a saved exchange's run recorded:
 * the fingerprint it pinned. Composed as
 * {@link partnerCertificateFirstContactRunNotice} is.
 */
export function partnerCertificatePinnedRunNotice(fingerprint: string): string {
  return (
    "This exchange had no fingerprint on file for your partner, so it " +
    "pinned the signing certificate your partner presented: fingerprint " +
    `${fingerprint}. Every later run of this exchange refuses a certificate ` +
    "that does not match it."
  );
}

/**
 * The run notice for a signing run whose partner's certificate has an
 * ML-DSA-87 key this browser cannot verify, raised once after the signature
 * swap (docs/spec/SIGNED_RECEIPT.md, "The live step"). Fixed text.
 */
export const PARTNER_ML_DSA_87_NOT_CHECKED_RUN_NOTICE =
  "Your partner signs with ML-DSA-87 as well as ECDSA, and this browser " +
  "cannot verify ML-DSA-87 signatures, so only your partner's ECDSA " +
  "signatures were checked. The signed receipt was written as your partner " +
  "sent it. To check its ML-DSA-87 signatures, verify it where ML-DSA-87 " +
  "is verified: in the web app in Chromium, or with alcove record verify " +
  "from the standard Alcove image, not the -fips one.";

/**
 * The notice a saved exchange's run raises, before it contacts the partner, of
 * an earlier run whose note that it may have sent at `at`, an ISO 8601 instant,
 * still stands (docs/spec/EXCHANGE_RECORD.md, "A run that is killed").
 */
export function runMayHaveSentNotice(at: string): string {
  return (
    "An earlier run of this exchange may have sent your columns to your " +
    `partner at ${dateTimeLabel(new Date(at))}, and its record may not have ` +
    "been saved. If you keep an account of disclosures, check that it has " +
    "that run. This run goes on."
  );
}
