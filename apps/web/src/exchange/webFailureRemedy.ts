// The hosted web app's remedy for each cause in core's failure-cause catalog,
// for a failure this browser raised and shows with core's sentence. Total over
// FailureCauseKind, so a cause core adds fails to compile here until bound;
// `undefined` binds a kind whose failure this app states in copy of its own,
// or one its runs do not meet.

import {
  COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  MATCHES_OVER_LIMIT_REMEDY,
  PARTNER_LEFT_BEFORE_START_REMEDY,
  PARTNER_STOPPED_AT_MATCHING_REMEDY,
  PARTNER_STOPPED_RESPONDING_REMEDY,
  TURN_PROVIDER_NAMES,
  UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  failureCauseOf,
  relayRegistrarUnreachableRemedy,
  sanitizeErrorForDisplay,
  sanitizeErrorForDisplayWithStep,
  sanitizeForDisplay,
  setOverLimitRemedy,
  singlePassOverLimitRemedy,
  turnCredentialNotMintedRemedy,
} from "@alcove/core";

import {
  PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY,
  RECURRING_CERTIFICATE_REMEDY,
} from "@psi/managed/managedFailureCopy";
import {
  PROVIDER_SETTING,
  TURN_PROVIDER_KEY_ID_LABEL,
  TURN_PROVIDER_TOKEN_LABEL,
} from "@psi/transport/providerTurn";

import type {
  FailureCause,
  FailureCauseKind,
  FailureCauseOfKind,
} from "@alcove/core";

/** The title over a run whose partner's messages arrived faster than this
 * computer read them; shared by the one-shot exchange and the console. */
export const UNREAD_MESSAGES_OVER_LIMIT_TITLE =
  "This computer could not keep up with your partner";

/** The title over a run whose connection to the coordination server failed
 * or ended; shared by the one-shot exchange and the console. */
export const COORDINATION_SERVER_CONNECTION_FAILED_TITLE =
  "The connection to the coordination server failed";

/** The title over a run whose TURN provider refused the key id or its API
 * token; shared by a saved exchange's run and the console. */
export function turnKeyRefusedTitle(
  provider: FailureCauseOfKind<"turn-key-refused">["provider"],
): string {
  return `${TURN_PROVIDER_NAMES[provider]} refused this exchange's TURN key`;
}

/** The title over a run whose TURN provider issued no credential for any
 * other reason; shared by a saved exchange's run and the console. */
export function turnCredentialNotMintedTitle(
  provider: FailureCauseOfKind<"turn-credential-not-minted">["provider"],
): string {
  return `${TURN_PROVIDER_NAMES[provider]} did not issue a TURN credential for this run`;
}

const NEW_INVITATION_STEP =
  "Ask your partner for a new invitation, or start over and create one for " +
  "your partner to accept.";

// A browser party's role follows the invitation, which one party creates and
// the other accepts, so its operator sets no role to change.
const SAME_ROLE_STEP =
  "Close any other window running this exchange, and check with your " +
  "partner that one of you created the invitation and the other accepted " +
  "it, then run the exchange again.";

const KEY_REFUSED_STEP =
  "Whoever creates the invitation can change the Coordination server under " +
  "Connection settings and send a new invitation.";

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
  // (partnerCertificateStopCopy); this is a recurring run's. A partner holds
  // another fingerprint only for a run that presented one, which signs.
  "partner-refused-certificate": ({ certificate }) =>
    certificate === "divergent"
      ? PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY
      : RECURRING_CERTIFICATE_REMEDY,
  // Not met by this app's SFTP run: it sets no side name and writes no message
  // without a rename (exchange.test.ts pins its options), and its transport
  // reports a cut-off rename as stalled (browserSftpTransport.test.ts).
  "message-write-unconfirmed": undefined,
  "shared-name-at-entry": undefined,
  // A handshake timeout is stated by this app's connection copy.
  "key-exchange-timed-out": undefined,
  "unread-messages-over-limit": () => UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  "coordination-server-connection-failed": () =>
    COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  "role-taken": () => SAME_ROLE_STEP,
  // Connection settings hold the coordination server's address and no API
  // key, and only the party creating the invitation sets that address.
  "coordination-key-refused": () => KEY_REFUSED_STEP,
  // Not raised in a browser: it does not say why a WebSocket failed, so it
  // cannot tell a certificate that did not verify from any other failure.
  "coordination-certificate-unverified": undefined,
  "partner-left-before-start": () => PARTNER_LEFT_BEFORE_START_REMEDY,
  // Raised by a saved exchange's run, whose key is set on its own page.
  "turn-key-refused": ({ status }) =>
    status === 404
      ? `Check the "${TURN_PROVIDER_KEY_ID_LABEL}" ${PROVIDER_SETTING}.`
      : `Check the "${TURN_PROVIDER_KEY_ID_LABEL}" and the ` +
        `"${TURN_PROVIDER_TOKEN_LABEL}" ${PROVIDER_SETTING}.`,
  "turn-credential-not-minted": turnCredentialNotMintedRemedy,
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
