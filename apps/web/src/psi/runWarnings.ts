import {
  FINAL_MESSAGE_UNCONFIRMED_REMEDY,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import {
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { describeUndeclaredColumns } from "@alcove/linkage-terms/metadata";

import { SENT_COLUMNS_LABEL } from "./termsUpdateLabels";
import { dateTimeLabel } from "./formatting";

import type {
  PartnerCertificateMove,
  PinnedCertificateSelfSignature,
} from "@alcove/core/exchange/signingChecks";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { FailureCauseOfKind } from "@alcove/failure-causes/failureCause";
import type { PreparedExchange } from "@alcove/core/exchange";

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
 * docs/spec/DISPLAY_ESCAPE.md, "Display sanitization escape format".
 */
export function appendSanitizedRunWarning<TWarning extends string>(
  current: ReadonlyArray<TWarning>,
  message: string,
): Array<TWarning | Displayable> {
  return [
    ...current,
    sanitizeForDisplay(message, {
      maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    }),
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

/** The notice a browser SFTP run raises as it starts to wait, where it ignored
 * a file of the partner's for its age. The end of that wait has copy of its
 * own (`partnerFileTooOldCopy`, ./managed/managedFailureCopy.ts). */
export const PARTNER_FILE_TOO_OLD_RUN_NOTICE =
  "A file from your partner is in the folder, but it is too old for this " +
  "run, so this run is waiting for a new one. Ask your partner to start their " +
  "run again.";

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
 * when there are none. Raised on a seat's run surface before the run connects;
 * composed raw, since the seat's `onWarning` sink escapes it
 * ({@link appendSanitizedRunWarning}).
 */
export function undeclaredColumnsRunNotice(
  prepared: Pick<PreparedExchange, "undeclaredColumns">,
  remedy: string = ONE_OFF_UNDECLARED_COLUMNS_REMEDY,
): string | undefined {
  return describeUndeclaredColumns(prepared.undeclaredColumns ?? [], remedy);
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

/** The first sentence of every notice of a pin a verified succession moved. */
const PARTNER_CERTIFICATE_MOVED_LEAD =
  "Your partner's signing certificate changed, and their pinned " +
  "certificate signed a statement naming the new one, so this run " +
  "continues with it.";

/** How an operator pins the new fingerprint where this app recorded no move. */
const NEW_INVITATION_STEP =
  "use a new invitation between you and your partner, made by whichever of " +
  "you makes them: it states the fingerprint.";

const PIN_BY_NEW_INVITATION = `To pin the new fingerprint, ${NEW_INVITATION_STEP}`;

/**
 * The sentences a pin or move notice appends where `certificate` had only its
 * ECDSA self-signature checked, and nothing otherwise
 * (docs/spec/SIGNED_RECEIPT.md, "Limits").
 */
function mlDsa87NotCheckedQualifier(
  certificate: string,
  selfSignature: PinnedCertificateSelfSignature,
): string {
  return selfSignature === "ml-dsa-87-not-checked"
    ? ` This run checked ${certificate}'s ECDSA signature only, since ` +
        "this browser cannot verify ML-DSA-87. To check its ML-DSA-87 " +
        "signature, open this run's receipt on the " +
        "Verify an exchange record page in Chromium, or run alcove receipt " +
        "verify on it from the standard Alcove image, not the -fips " +
        "one. If this run writes no receipt, check the first receipt from " +
        "this partner that way before you rely on them."
    : "";
}

/** {@link mlDsa87NotCheckedQualifier} for a move notice's new certificate. */
function successorMlDsa87NotCheckedQualifier(
  successorSelfSignature: PinnedCertificateSelfSignature,
): string {
  return mlDsa87NotCheckedQualifier(
    "the new certificate",
    successorSelfSignature,
  );
}

/**
 * The run notice for a first contact in a one-off run of this app, which
 * keeps no pin: the run took the certificate its partner presented, and an
 * exchange saved from it pins that fingerprint. The fingerprint is a digest
 * this party derived, so the text contains no partner-authored text.
 */
export function partnerCertificateFirstContactRunNotice(
  fingerprint: string,
  selfSignature: PinnedCertificateSelfSignature = "verified",
): string {
  return (
    "This run had no fingerprint for your partner, so it took the signing " +
    `certificate your partner presented: fingerprint ${fingerprint}. If you ` +
    "save this exchange to run again, it pins that fingerprint, and every " +
    "later run refuses a certificate that does not match it." +
    mlDsa87NotCheckedQualifier("that certificate", selfSignature)
  );
}

/**
 * The run notice for a first contact that a saved exchange's run recorded:
 * the fingerprint it pinned. Composed as
 * {@link partnerCertificateFirstContactRunNotice} is.
 */
export function partnerCertificatePinnedRunNotice(
  fingerprint: string,
  selfSignature: PinnedCertificateSelfSignature = "verified",
): string {
  return (
    "This exchange had no fingerprint on file for your partner, so it " +
    "pinned the signing certificate your partner presented: fingerprint " +
    `${fingerprint}. Every later run of this exchange refuses a certificate ` +
    "that does not match it." +
    mlDsa87NotCheckedQualifier("the pinned certificate", selfSignature)
  );
}

/**
 * The run notice for a pin a verified succession moved, in a one-off run of
 * this app, which keeps no pin to move (docs/spec/SIGNED_RECEIPT.md, "Where
 * the moved pin cannot be recorded"): the run goes on with the new
 * certificate and the pin it was given is unchanged. Each fingerprint is a
 * digest this party derived or was given, so the text contains no
 * partner-authored text.
 */
export function partnerCertificateMovedRunNotice(
  { predecessor, successor }: PartnerCertificateMove,
  successorSelfSignature: PinnedCertificateSelfSignature = "verified",
): string {
  return (
    `${PARTNER_CERTIFICATE_MOVED_LEAD} The pin is unchanged. ` +
    `Pinned fingerprint: ${predecessor}. New fingerprint: ${successor}. ` +
    PIN_BY_NEW_INVITATION +
    successorMlDsa87NotCheckedQualifier(successorSelfSignature)
  );
}

/**
 * The run notice for a pin a verified succession moved that a saved
 * exchange's run recorded: the new pin, and the replaced fingerprint kept
 * beside it, in place of `dropped` where the exchange kept another one.
 * Composed as {@link partnerCertificateMovedRunNotice} is.
 */
export function partnerCertificateMoveRecordedRunNotice(
  { predecessor, successor }: PartnerCertificateMove,
  dropped: string | undefined,
  successorSelfSignature: PinnedCertificateSelfSignature = "verified",
): string {
  return (
    `${PARTNER_CERTIFICATE_MOVED_LEAD} This exchange now pins the new ` +
    `fingerprint, ${successor}, and keeps the replaced one, ${predecessor}` +
    (dropped === undefined
      ? ". "
      : `, in place of ${dropped}, the replaced fingerprint it kept before. `) +
    "To verify a receipt signed before the change, choose this exchange " +
    "under Saved exchange on the Verify page." +
    (dropped === undefined
      ? ""
      : ` For an older receipt, enter ${dropped} as your partner's ` +
        "fingerprint there.") +
    " If your partner's old key was compromised, remove the replaced " +
    "fingerprint under Configuration on this exchange's page." +
    successorMlDsa87NotCheckedQualifier(successorSelfSignature)
  );
}

/**
 * The run notice for a pin a verified succession moved that a saved
 * exchange's run could not record: the stored signing settings no longer pin
 * the certificate the partner moved from (`pinChanged`), or the write failed.
 * The stored record is unchanged either way. Composed as
 * {@link partnerCertificateMovedRunNotice} is.
 */
export function partnerCertificateMoveUnrecordedRunNotice(
  { predecessor, successor }: PartnerCertificateMove,
  reason: "pinChanged" | "writeFailed",
  successorSelfSignature: PinnedCertificateSelfSignature = "verified",
): string {
  const notice =
    reason === "pinChanged"
      ? `${PARTNER_CERTIFICATE_MOVED_LEAD} The change was not saved, because ` +
        "this exchange's signing settings changed during the run and no " +
        "longer pin the certificate your partner moved from. Fingerprint " +
        `your partner moved from: ${predecessor}. New fingerprint: ` +
        `${successor}. Check the change to this exchange's signing settings ` +
        "first. If it was not deliberate, to pin the new " +
        `fingerprint, ${NEW_INVITATION_STEP}`
      : `${PARTNER_CERTIFICATE_MOVED_LEAD} The change could not be saved, so ` +
        "this exchange's pin is unchanged. Pinned fingerprint: " +
        `${predecessor}. New fingerprint: ${successor}. ` +
        PIN_BY_NEW_INVITATION;
  return notice + successorMlDsa87NotCheckedQualifier(successorSelfSignature);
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
  "is verified: in the web app in Chromium, or with alcove receipt verify " +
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
