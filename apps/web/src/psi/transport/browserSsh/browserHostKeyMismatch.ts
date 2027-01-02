/**
 * The browser's recovery step for an SFTP server whose host key matches none
 * of the exchange's pins, kept apart from the run connection so a page can
 * name the refusal without loading the SSH client.
 */

import { AuthenticationError, changedHostKeyOf } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

/**
 * The recovery step a browser party is given when the server's host key
 * matches none of the exchange's pins.
 */
export const BROWSER_HOST_KEY_MISMATCH_GUIDANCE =
  "Confirm the new fingerprint with whoever runs the server before you " +
  "accept it. If the server's administrator confirms the change, enter the " +
  "new fingerprint in the SFTP connection, then run the exchange again.";

/** What a person who entered the relay for this exchange is told beside a
 * server's fingerprint: the relay may lead to a server other than `host`. */
export function enteredRelayCheck(host: string): string {
  return (
    "You entered your own SFTP relay. Check that it leads to " +
    `${sanitizeForDisplay(host)}.`
  );
}

/** The most fingerprints a failure names; a connection can hold more. */
const MAX_NAMED_FINGERPRINTS = 3;

/** `fingerprints` as a sentence lists them. */
export function namedFingerprints(fingerprints: ReadonlyArray<string>): string {
  const named = fingerprints
    .slice(0, MAX_NAMED_FINGERPRINTS)
    .map((fingerprint) => sanitizeForDisplay(fingerprint));
  const left = fingerprints.length - named.length;
  return new Intl.ListFormat("en").format(
    left === 0 ? named : [...named, `${left} more`],
  );
}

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

/** What a one-off run's alert says of `error`, a host-key mismatch refusal:
 * both sides of the comparison, the relay to check where the person entered one
 * to reach `enteredRelayHost`, then the recovery step. */
export function browserHostKeyMismatchMessage(
  error: unknown,
  enteredRelayHost?: string,
): string {
  const cause = failureCauseOf(error);
  const expected = changedHostKeyOf(error)?.pinned ?? [];
  const presented =
    cause?.kind === "sftp-host-key-changed"
      ? `the fingerprint ${sanitizeForDisplay(cause.presented)}`
      : "another fingerprint";
  const comparison =
    expected.length === 0
      ? "which is not the one this exchange expects"
      : `and this exchange expects ${namedFingerprints(expected)}`;
  return (
    `The SFTP server presented ${presented}, ${comparison}. This run stopped ` +
    "without accepting it. The change may be a planned one or an attack, and " +
    "only the server's administrator can say which. " +
    (enteredRelayHost === undefined
      ? ""
      : `${enteredRelayCheck(enteredRelayHost)} `) +
    BROWSER_HOST_KEY_MISMATCH_GUIDANCE
  );
}
