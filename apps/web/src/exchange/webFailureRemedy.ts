// The hosted web app's remedy for each cause in core's failure-cause catalog,
// for a failure this browser raised and shows with core's sentence. Total over
// FailureCauseKind, so a cause core adds fails to compile here until bound;
// `undefined` binds a kind whose failure this app states in copy of its own,
// or one its runs do not meet.

import {
  MATCHES_OVER_LIMIT_REMEDY,
  PARTNER_STOPPED_AT_MATCHING_REMEDY,
  PARTNER_STOPPED_RESPONDING_REMEDY,
  failureCauseOf,
  relayRegistrarUnreachableRemedy,
  sanitizeErrorForDisplay,
  sanitizeErrorForDisplayWithStep,
  sanitizeForDisplay,
  setOverLimitRemedy,
  singlePassOverLimitRemedy,
} from "@alcove/core";

import type {
  FailureCause,
  FailureCauseKind,
  FailureCauseOfKind,
} from "@alcove/core";

const NEW_INVITATION_STEP =
  "Ask your partner for a new invitation, or start over and create one for " +
  "your partner to accept.";

// A recurring exchange signs no receipt (docs/WEB_APP.md, Running it again),
// so either refusal takes the step for one that does not sign.
const RECURRING_CERTIFICATE_ABSENT_REMEDY =
  "To keep running this exchange, ask your partner to stop signing receipts " +
  "for it. Or, to sign receipts too, set up a new exchange with 'Sign a " +
  "receipt' turned on under 'Signed receipt': a recurring exchange does not " +
  "sign receipts yet.";

const RECURRING_CERTIFICATE_REMEDIES: Record<
  FailureCauseOfKind<"partner-refused-certificate">["certificate"],
  string
> = {
  absent: RECURRING_CERTIFICATE_ABSENT_REMEDY,
  divergent: RECURRING_CERTIFICATE_ABSENT_REMEDY,
};

/** A recurring run's remedy for a partner's refusal of its certificate. */
export function recurringCertificateRemedy({
  certificate,
}: FailureCauseOfKind<"partner-refused-certificate">): string {
  return RECURRING_CERTIFICATE_REMEDIES[certificate];
}

const WEB_FAILURE_REMEDIES: {
  readonly [K in FailureCauseKind]:
    ((cause: FailureCauseOfKind<K>) => string) | undefined;
} = {
  // A no-show is stated by this app's own copy, on a WebRTC run and on the
  // SFTP inviter's run alike (failureContentFor in useInviterExchange.ts).
  "partner-never-arrived": undefined,
  // Raised only by the command-line tool's local-filesystem client.
  "folder-missing": undefined,
  // The host is escaped: webFailureMessage adds the remedy after escaping.
  "relay-registrar-unreachable": (cause) =>
    relayRegistrarUnreachableRemedy({
      ...cause,
      host: sanitizeForDisplay(cause.host),
    }),
  "partner-stopped-responding": () => PARTNER_STOPPED_RESPONDING_REMEDY,
  "set-over-limit": setOverLimitRemedy,
  "single-pass-over-limit": singlePassOverLimitRemedy,
  "matches-over-limit": () => MATCHES_OVER_LIMIT_REMEDY,
  "shared-secret-unusable": () => NEW_INVITATION_STEP,
  "partner-stopped-at-matching": () => PARTNER_STOPPED_AT_MATCHING_REMEDY,
  // A one-off seat states this in its own copy first
  // (partnerCertificateStopCopy); this is a recurring run's.
  "partner-refused-certificate": recurringCertificateRemedy,
  // Not met by this app's SFTP run: it sets no side name and writes no message
  // without a rename (exchange.test.ts pins its options), and its transport
  // reports a cut-off rename as stalled (browserSftpTransport.test.ts).
  "message-write-unconfirmed": undefined,
  "shared-name-at-entry": undefined,
  // A handshake timeout is stated by this app's connection copy.
  "key-exchange-timed-out": undefined,
};

/** The web app's remedy for `cause`, else `undefined`. */
export function webRemedyForCause(cause: FailureCause): string | undefined {
  const remedy = Object.hasOwn(WEB_FAILURE_REMEDIES, cause.kind)
    ? (WEB_FAILURE_REMEDIES[cause.kind] as
        ((c: FailureCause) => string) | undefined)
    : undefined;
  return remedy?.(cause);
}

/**
 * `error` as the display sanitizer renders it, with the web app's remedy for
 * the catalog cause it holds after its own message and before its cause chain;
 * rendered alone where it holds none, or one this app binds no remedy for.
 */
export function webFailureMessage(error: unknown): string {
  const cause = failureCauseOf(error);
  const remedy = cause === undefined ? undefined : webRemedyForCause(cause);
  return remedy === undefined
    ? sanitizeErrorForDisplay(error)
    : sanitizeErrorForDisplayWithStep(error, remedy);
}
