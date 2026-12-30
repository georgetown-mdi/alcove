/**
 * The browser's recovery step for an SFTP server whose host key matches none
 * of the exchange's pins, kept apart from the run connection so a page can
 * name the refusal without loading the SSH client.
 */

import { AuthenticationError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

/**
 * The recovery step a browser party is given when the server's host key
 * matches none of the exchange's pins.
 */
export const BROWSER_HOST_KEY_MISMATCH_GUIDANCE =
  "Confirm the new fingerprint with whoever runs the server before you " +
  "accept it. If the server's administrator confirms the key was changed, enter the " +
  "new fingerprint in the SFTP connection, then run the exchange again.";

/**
 * Whether `error` is `@alcove/file-sync`'s host-key mismatch refusal, by its
 * cause.
 */
export function isBrowserHostKeyMismatch(
  error: unknown,
): error is AuthenticationError {
  return (
    error instanceof AuthenticationError &&
    failureCauseOf(error)?.kind === "sftp-host-key-changed"
  );
}
