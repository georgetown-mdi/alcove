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

/**
 * The run notice for a pin a verified succession moved, in a run of this app,
 * which records no moved pin (docs/spec/SIGNED_RECEIPT.md, "Where the moved
 * pin cannot be recorded"): the run goes on with the new certificate and the
 * pin it was given is unchanged. Each fingerprint is a digest this party
 * derived or was given, so the text contains no partner-authored text.
 */
export function partnerCertificateMovedRunNotice({
  predecessor,
  successor,
}: PartnerCertificateMove): string {
  return (
    "Your partner's signing certificate changed, and their pinned " +
    "certificate signed a statement naming the new one, so this run " +
    "continues with it. The pin is unchanged. " +
    `Pinned fingerprint: ${predecessor}. New fingerprint: ${successor}. ` +
    "To pin the new fingerprint, use a new invitation between you and your " +
    "partner, made by whichever of you makes them: it states the " +
    "fingerprint."
  );
}
