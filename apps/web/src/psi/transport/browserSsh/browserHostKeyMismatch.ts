/**
 * The browser's recovery step for an SFTP server whose host key matches none
 * of the exchange's pins, kept apart from the run connection so a page can
 * name the refusal without loading the SSH client.
 */

import { AuthenticationError, causeChainSome } from "@alcove/core";

/**
 * The recovery step a browser party is given when the server's host key
 * matches none of the exchange's pins, in place of the command line's.
 */
export const BROWSER_HOST_KEY_MISMATCH_GUIDANCE =
  "If the server's administrator confirms the key was changed, enter the " +
  "new fingerprint in the exchange's connection settings, then run the " +
  "exchange again.";

/**
 * Whether `error` is core's host-key mismatch refusal stating
 * {@link BROWSER_HOST_KEY_MISMATCH_GUIDANCE} on its cause chain.
 */
export function isBrowserHostKeyMismatch(
  error: unknown,
): error is AuthenticationError {
  return (
    error instanceof AuthenticationError &&
    causeChainSome(
      error,
      (link) =>
        link instanceof Error &&
        link.message === BROWSER_HOST_KEY_MISMATCH_GUIDANCE,
    )
  );
}
