/**
 * How a failed read of an SFTP server's key is shown. `@alcove/file-sync`'s
 * probe ends its message with its cause's, and both reach the display, so the
 * cause would show twice.
 */

import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

const SERVER_KEY_UNREAD = annotationKey<true>("server key unread");

/** Mark what the probe threw. It reads the key before this browser signs in,
 * so no text of the partner's run is in it. */
export function markServerKeyUnread(error: unknown): void {
  if (error instanceof Error) annotate(error, SERVER_KEY_UNREAD, true);
}

const ownMessageShown = (message: string): string =>
  sanitizeErrorForDisplay(new Error(message));

/**
 * `error` to hand the display sanitizer: where {@link markServerKeyUnread}
 * marked it and its message, as shown, ends with the whole of its cause's, a
 * copy without that cause, and `error` itself otherwise. The copy is for
 * display alone: a failure is classified on `error`, whose chain is whole.
 */
export function withServerKeyCauseOnce(error: unknown): unknown {
  if (
    !(error instanceof Error) ||
    annotationOf(error, SERVER_KEY_UNREAD, { ownOnly: true }) !== true ||
    !(error.cause instanceof Error) ||
    !ownMessageShown(error.message).endsWith(
      `: ${ownMessageShown(error.cause.message)}`,
    )
  )
    return error;
  return new Error(error.message, { cause: error.cause.cause });
}
