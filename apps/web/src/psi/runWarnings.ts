import {
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  describeUndeclaredColumns,
  sanitizeForDisplay,
} from "@alcove/core";

import type {
  Displayable,
  PartnerCertificateMove,
  PreparedExchange,
} from "@alcove/core";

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

/**
 * The run notice naming the input columns a run does not send because its
 * column settings do not declare them, or `undefined` when there are none.
 * Raised on a seat's run surface before the run connects; composed raw, since
 * the seat's `onWarning` sink escapes it ({@link appendSanitizedRunWarning}).
 */
export function undeclaredColumnsRunNotice(
  prepared: Pick<PreparedExchange, "undeclaredColumns">,
): string | undefined {
  return describeUndeclaredColumns(
    prepared.undeclaredColumns ?? [],
    'To send one, set it to "Sent to your partner" in the column settings.',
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
 * The run notice for a pin a verified succession moved, in a one-off run of
 * this app, which keeps no pin to move (docs/spec/SIGNED_RECEIPT.md, "Where
 * the moved pin cannot be recorded"): the run goes on with the new
 * certificate and the pin it was given is unchanged. Each fingerprint is a
 * digest this party derived or was given, so the text contains no
 * partner-authored text.
 */
export function partnerCertificateMovedRunNotice({
  predecessor,
  successor,
}: PartnerCertificateMove): string {
  return (
    `${PARTNER_CERTIFICATE_MOVED_LEAD} The pin is unchanged. ` +
    `Pinned fingerprint: ${predecessor}. New fingerprint: ${successor}. ` +
    PIN_BY_NEW_INVITATION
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
): string {
  return (
    `${PARTNER_CERTIFICATE_MOVED_LEAD} This exchange now pins the new ` +
    `fingerprint, ${successor}, and keeps the replaced one, ${predecessor}` +
    (dropped === undefined
      ? ". "
      : `, in place of ${dropped}, the replaced fingerprint it kept before. `) +
    "Every later run refuses a certificate that does not match the new " +
    "fingerprint. To verify a receipt signed before the change, give the " +
    "replaced fingerprint as your partner's fingerprint."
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
): string {
  return reason === "pinChanged"
    ? `${PARTNER_CERTIFICATE_MOVED_LEAD} The change was not saved, because ` +
        "this exchange's signing settings changed during the run and no " +
        "longer pin the certificate your partner moved from. Replaced " +
        `fingerprint: ${predecessor}. New fingerprint: ${successor}. Check ` +
        `that change first. If it was not deliberate, to pin the new ` +
        `fingerprint, ${NEW_INVITATION_STEP}`
    : `${PARTNER_CERTIFICATE_MOVED_LEAD} The change could not be saved, so ` +
        "this exchange's pin is unchanged. Pinned fingerprint: " +
        `${predecessor}. New fingerprint: ${successor}. ` +
        PIN_BY_NEW_INVITATION;
}
