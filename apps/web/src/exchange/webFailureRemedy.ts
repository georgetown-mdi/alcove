// The hosted web app's remedy for each cause in the failure-cause catalog,
// for a failure this browser raised and shows with the catalog's sentence.
// Total over FailureCauseKind, so a cause the catalog adds fails to compile
// here until bound; `undefined` binds a kind whose failure this app states in
// copy of its own, or one its runs do not meet.

import {
  COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  MATCHES_OVER_LIMIT_REMEDY,
  PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  PARTNER_CONNECTION_CLOSED_REMEDY,
  PARTNER_FOLDERS_MAY_DIFFER,
  PARTNER_LEFT_BEFORE_START_REMEDY,
  PARTNER_STOPPED_AT_MATCHING_REMEDY,
  PARTNER_STOPPED_RESPONDING_REMEDY,
  SFTP_LOCK_FILE_NOT_CREATED_REMEDY,
  SFTP_SESSIONS_CUT_OFF_REMEDY,
  UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  failureCauseOf,
  relayConnectionFailedRemedy,
  relayProofExpiredRemedy,
  relayRegistrarUnreachableRemedy,
  setOverLimitRemedy,
  singlePassOverLimitRemedy,
  turnCredentialNotMintedRemedy,
} from "@alcove/failure-causes/failureCause";
import {
  sanitizeErrorForDisplay,
  sanitizeErrorForDisplayWithStep,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  DIRECT_CONNECTION_MAY_BE_BLOCKED,
  RELAY_FIXES,
  relayFix,
} from "@psi/transport/relayStep";
import {
  PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY,
  RECURRING_CERTIFICATE_REMEDY,
  SFTP_CONNECTIONS_REFUSED_WEB_REMEDY,
  managedRelayKeyNotRegisteredRemedy,
} from "@psi/managed/managedFailureCopy";
import {
  SET_RELAY_LABEL,
  WEBSOCKET_RELAY_URL_LABEL,
  WEBSOCKET_RELAY_URL_SETTING,
} from "@psi/transport/ownRelaySetting";
import { BROWSER_HOST_KEY_MISMATCH_GUIDANCE } from "@psi/transport/browserSsh/browserHostKeyMismatch";
import { DEFAULT_RELAY_SWITCH_LABEL } from "@psi/transport/defaultRelaySwitch";
import { FINAL_MESSAGE_UNCONFIRMED_WEB_REMEDY } from "@psi/runWarnings";
import { turnKeyFailureText } from "@psi/transport/providerTurn";
import { withServerKeyCauseOnce } from "@psi/transport/serverKeyReadFailure";

import { RETAIN_FILES_LABEL } from "./exchangeFilesModel";

import type {
  FailureCause,
  FailureCauseKind,
  FailureCauseOfKind,
} from "@alcove/failure-causes/failureCause";
import type { RelayFix } from "@psi/transport/relayStep";

import type { ExchangeSeat } from "./exchangeRun";

/** The title over a run whose partner's messages arrived faster than this
 * side read them; shared by the one-shot exchange and the console. */
export const UNREAD_MESSAGES_OVER_LIMIT_TITLE =
  "This device could not keep up with your partner";

export { NO_DIRECT_CONNECTION_TITLE } from "@psi/transport/relayStep";
export { PARTNER_CHANNEL_NOT_RELIABLE_TITLE } from "@psi/managed/managedFailureCopy";

/** The title over a run whose connection to the coordination server failed
 * or ended; shared by the one-shot exchange and the console. */
export const COORDINATION_SERVER_CONNECTION_FAILED_TITLE =
  "The connection to the coordination server failed";

/** The side of a one-shot exchange whose networks let no direct connection
 * open, which decides where its relay is turned on. A saved exchange's step is
 * `savedRelayStep` ({@link ../psi/transport/relayStep.ts}). */
export type NoDirectConnectionSeat = "inviter" | "acceptor";

/** The label of the acceptor's control that goes back to the review step,
 * where the Connection settings are. */
export const CHANGE_CONNECTION_SETTINGS_LABEL = "Change connection settings";

// The accepting side turns on a relay first: its invitation still works, so
// the inviting side only tries again. The inviting side's own relay takes a
// new invitation, so it is for a partner who cannot.
function inviterRelayStep(fix: RelayFix): string {
  const another = fix === "turn" || fix === "websocket" ? " too" : "";
  return (
    `Ask your partner to turn on a relay${another}, then choose Try again and ` +
    "keep this page open. If they cannot, choose Start over with a fresh " +
    `invitation, ${RELAY_FIXES[fix]}, and send the new invitation.`
  );
}

const ACCEPTOR_START_TOGETHER =
  "Ask your partner to start their side again when you start yours.";

const ACCEPTOR_RELAY_FIXES: Record<
  Exclude<RelayFix, "site-relay-off">,
  string
> = {
  none: `then "${SET_RELAY_LABEL}". ${ACCEPTOR_START_TOGETHER}`,
  turn:
    "then check your relay's address. If it is right, ask your partner to " +
    "use a relay too. Start again when they do.",
  websocket:
    `then check the ${WEBSOCKET_RELAY_URL_LABEL}. If it is right, add a TURN ` +
    "server or ask your partner to use a relay too. Start again when they do.",
  "left-out":
    "then add your relay's host to Allowed relays. " + ACCEPTOR_START_TOGETHER,
};

function acceptorRelayStep(fix: RelayFix): string {
  if (fix === "site-relay-off")
    return (
      `Turn on "${DEFAULT_RELAY_SWITCH_LABEL}" below, ask your partner to ` +
      "start their side again, then choose Try again. If they send a new " +
      "invitation, accept that one instead and turn the relay on there."
    );
  return (
    `Choose ${CHANGE_CONNECTION_SETTINGS_LABEL}, ${ACCEPTOR_RELAY_FIXES[fix]} ` +
    "If they send a new invitation, accept that one instead and set your " +
    "relay there."
  );
}

const RELAY_STEPS: Record<NoDirectConnectionSeat, (fix: RelayFix) => string> = {
  inviter: inviterRelayStep,
  acceptor: acceptorRelayStep,
};

/**
 * What the person at `seat` does to connect through a relay after a run whose
 * networks let no direct connection open. `switchedOff` says the build offers
 * its relay server and this run left it off.
 */
export function noDirectConnectionStep(
  cause: FailureCauseOfKind<"no-direct-connection">,
  seat: NoDirectConnectionSeat,
  switchedOff: boolean,
): string {
  return RELAY_STEPS[seat](relayFix(cause.relay, switchedOff));
}

/**
 * The same step for a run that did not connect for a cause this browser cannot
 * name, in a build that offers its relay server and with it left off.
 */
export function defaultRelayOffStep(seat: NoDirectConnectionSeat): string {
  return `${DIRECT_CONNECTION_MAY_BE_BLOCKED} ${RELAY_STEPS[seat]("site-relay-off")}`;
}

/** The title over a run whose TURN provider refused the key id or its API
 * token; shared by the web app's runs and the console. */
export function turnKeyRefusedTitle(
  provider: FailureCauseOfKind<"turn-key-refused">["provider"],
): string {
  return `${TURN_PROVIDER_NAMES[provider]} refused this exchange's TURN key`;
}

/** The title over a run whose TURN provider issued no credential for any
 * other reason; shared by the web app's runs and the console. */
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

const KEY_REFUSED_STEPS: Readonly<Record<ExchangeSeat, string>> = {
  inviter:
    "Change the Coordination server under Connection settings and send your " +
    "partner a new invitation.",
  acceptor:
    "Ask your partner for a new invitation that uses another coordination " +
    "server.",
};

/** The title over a run stopped before connecting because the relay registrar
 * did not confirm its relay key; shared by a saved exchange's run and the
 * console. */
export const RELAY_KEY_NOT_REGISTERED_TITLE =
  "The relay registrar did not confirm this exchange's relay key";

/** The title over a run whose WebSocket relay refused this exchange's key;
 * shared by the one-shot exchange and the console. */
export const RELAY_KEY_REFUSED_TITLE =
  "The WebSocket relay refused this exchange's key";

/** The title over a run whose WebSocket relay refused this side's proof as
 * expired; shared by the one-shot exchange and the console. */
export const RELAY_PROOF_EXPIRED_TITLE =
  "The WebSocket relay refused this side's proof";

/** The title over a run whose connection to a WebSocket relay failed or
 * ended; shared by the one-shot exchange and the console. */
export const RELAY_CONNECTION_FAILED_TITLE =
  "The connection to the WebSocket relay failed";

/** Whether `cause` is a relay set in this side's own settings that refused a
 * message or sent one out of turn, as an address naming another service does;
 * shared by this app's remedies and the console's. */
export function ownRelayTakesNoMessage(
  cause: FailureCauseOfKind<"relay-connection-failed">,
): boolean {
  return (
    cause.relaySource === "own" &&
    (cause.failure === "refused-message" ||
      cause.failure === "unexpected-message")
  );
}

// After a cut rotation the relay may hold the partner's key, so no step
// replaces it (docs/spec/WEBSOCKET_RELAY.md, "A one-sided allocation").
const WEB_RELAY_KEY_REFUSED_REMEDIES = {
  "not-enrolled":
    "Enroll the exchange at the relay's registrar, or ask whoever runs the " +
    "relay to, then run the exchange again.",
  "other-key":
    "Check that both of you use the current invitation, then run the " +
    "exchange again.",
  "other-key-after-rotation":
    "Leave the relay's key in place. If the next run does not reach your " +
    "partner, ask your partner for a new invitation.",
} as const;

// The registrar of a relay the partner's invitation named is not one this side
// can enroll at.
const INVITATION_RELAY_NOT_ENROLLED_REMEDY =
  "Ask your partner to enroll the exchange at the registrar of the relay " +
  "their invitation names, or to send a new invitation, then run the " +
  "exchange again.";

const SFTP_CONNECT_TIMED_OUT_REMEDIES = {
  handshake:
    "Check that the server and its SFTP relay are running, then run the " +
    "exchange again.",
  "sftp-start":
    "Check that the account may use SFTP on that server, then run the " +
    "exchange again.",
} as const;

const WEB_FAILURE_REMEDIES: {
  readonly [K in FailureCauseKind]:
    ((cause: FailureCauseOfKind<K>, seat?: ExchangeSeat) => string) | undefined;
} = {
  // A no-show is stated by this app's own copy, on a WebRTC run and on an
  // SFTP run alike (failureContentFor in runFailure.ts), one that found the
  // partner's file too old by partnerFileTooOldCopy, and one that found a
  // file with this side's name by sharedNameText.
  "partner-never-arrived": undefined,
  // A browser opens no local folder.
  "folder-missing": undefined,
  // The host is escaped: webFailureMessage adds the remedy after escaping.
  "relay-registrar-unreachable": (cause) =>
    relayRegistrarUnreachableRemedy({
      ...cause,
      host: sanitizeForDisplay(cause.host),
    }),
  // Raised by a saved exchange's run alone.
  "relay-key-not-registered": managedRelayKeyNotRegisteredRemedy,
  "partner-stopped-responding": () => PARTNER_STOPPED_RESPONDING_REMEDY,
  "set-over-limit": setOverLimitRemedy,
  "single-pass-over-limit": (cause) => singlePassOverLimitRemedy(cause),
  "matches-over-limit": () => MATCHES_OVER_LIMIT_REMEDY,
  "shared-secret-unusable": () => NEW_INVITATION_STEP,
  // Raised only by the command-line tool: no browser run reads a key file.
  "key-file-unusable": undefined,
  // A failed partner check is stated by this app's own copy.
  "partner-not-verified": undefined,
  "partner-stopped-at-matching": () => PARTNER_STOPPED_AT_MATCHING_REMEDY,
  // A one-off seat states this in its own copy first
  // (partnerCertificateStopCopy); this is a recurring run's. A partner holds
  // another fingerprint only for a run that presented one, which signs.
  "partner-refused-certificate": ({ certificate }) =>
    certificate === "divergent"
      ? PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY
      : RECURRING_CERTIFICATE_REMEDY,
  // No web run reaches it here: a saved exchange's own notice states the step
  // (managedFailureNotice.ts).
  "message-write-unconfirmed": undefined,
  // Met only by a saved exchange whose imported alcove.yaml sets peer_id,
  // which states it in its own copy (sharedNameText in
  // managedFailureNotice.ts).
  "shared-name-at-entry": undefined,
  // Stated by this app's own copy, which names the files (otherRunFilesCopy).
  "other-run-files-at-entry": undefined,
  // A handshake timeout is stated by this app's connection copy.
  "key-exchange-timed-out": undefined,
  // So is a wait on the partner or the server that ran out: this app offers no
  // setting for its length.
  "inactivity-limit-reached": undefined,
  // A browser run always renames, so the remedy is the server's.
  "rename-refused": () =>
    "If the server does not allow renames, ask its administrator to let this " +
    "account rename files in the exchange directory, then try again.",
  "unread-messages-over-limit": () => UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  "coordination-server-connection-failed": () =>
    COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  "role-taken": () => SAME_ROLE_STEP,
  // Connection settings hold the coordination server's address and no API
  // key, and only the party creating the invitation sets that address.
  "coordination-key-refused": (_cause, seat) =>
    seat === undefined ? KEY_REFUSED_STEP : KEY_REFUSED_STEPS[seat],
  // Not raised in a browser: it does not say why a WebSocket failed, so it
  // cannot tell a certificate that did not verify from any other failure.
  "coordination-certificate-unverified": undefined,
  "partner-left-before-start": () => PARTNER_LEFT_BEFORE_START_REMEDY,
  // A saved exchange's. A one-off run states each side's own way back in
  // (CONNECTION_CLOSED_STEPS in runFailure.ts).
  "partner-connection-closed": () => PARTNER_CONNECTION_CLOSED_REMEDY,
  // A one-shot exchange states this in noDirectConnectionStep and a saved one
  // in savedRelayStep, each naming where that run's relay is turned on.
  "no-direct-connection": undefined,
  // A saved exchange's, whose key is set on its own page. A one-off run states
  // this in its own copy (oneOffTurnKeyFailure).
  "turn-key-refused": ({ provider, status }) =>
    turnKeyFailureText({ provider, reason: status }, "live").step,
  "turn-credential-not-minted": turnCredentialNotMintedRemedy,
  "relay-key-refused": ({ state, relaySource }) =>
    relaySource === "invitation" && state === "not-enrolled"
      ? INVITATION_RELAY_NOT_ENROLLED_REMEDY
      : WEB_RELAY_KEY_REFUSED_REMEDIES[state],
  "relay-proof-expired": relayProofExpiredRemedy,
  "relay-connection-failed": (cause) => {
    if (ownRelayTakesNoMessage(cause))
      return (
        `Ask whoever runs the relay if ${WEBSOCKET_RELAY_URL_SETTING} is ` +
        "right, then run the exchange again."
      );
    // With no source the relay is the site's default.
    return relayConnectionFailedRemedy(
      cause,
      cause.relaySource === undefined
        ? "whoever runs this site to check its relay."
        : undefined,
    );
  },
  "partner-channel-not-reliable": () => PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  // A scheduled run is held before it raises this (managedScheduledRunHold).
  "sftp-host-key-not-pinned": () =>
    "Open the exchange, run it once, and trust the server's fingerprint when asked.",
  "sftp-host-key-not-trusted": () =>
    "Ask the server's administrator for its fingerprint, then run again, " +
    "and trust the one shown only if it is the same.",
  // The browser states the probe's own failure.
  "sftp-host-key-not-read": undefined,
  "sftp-host-key-changed": () => BROWSER_HOST_KEY_MISMATCH_GUIDANCE,
  // Raised only by the command-line tool, which reads the first bytes of a
  // server that sends no identification and checks its own key-exchange
  // primitives.
  "sftp-server-not-ssh": undefined,
  "sftp-connections-refused": () => SFTP_CONNECTIONS_REFUSED_WEB_REMEDY,
  "sftp-sessions-cut-off": () => SFTP_SESSIONS_CUT_OFF_REMEDY,
  // Raised only by the command-line tool: this browser reaches the server
  // through a relay, whose own failures it states.
  "sftp-server-unreachable": undefined,
  // The browser's errors for these state the step themselves
  // (BrowserSshAuthenticationRefusedError, BrowserSshPasswordRefusedError,
  // BrowserSshSignInUnfinishedError, BrowserSftpFolderError).
  "sftp-sign-in-refused": undefined,
  "sftp-sign-in-unfinished": undefined,
  "sftp-folder-missing": undefined,
  "sftp-key-exchange-unsupported": undefined,
  "sftp-connect-timed-out": ({ phase }) =>
    SFTP_CONNECT_TIMED_OUT_REMEDIES[phase],
  "sftp-lock-file-not-created": () => SFTP_LOCK_FILE_NOT_CREATED_REMEDY,
  // Raised only by the command-line tool's local-filesystem client.
  "exchange-file-not-regular": undefined,
  // This browser takes its file handling from the invitation or the imported
  // configuration. An invitation made here sets its folders and whether files
  // are kept. A saved exchange changes its folders on its page, in text of its
  // own (managedFailureNotice.ts).
  "file-handling-mismatch": ({ setting, thisSideOn, separateFolders }) => {
    if (setting !== "retain-files")
      return thisSideOn
        ? "Ask your partner to run the exchange with the same file handling " +
            "as this side, then try again."
        : "Ask your partner to run the exchange with Alcove's default file " +
            "handling, then try again, or run it with the Alcove " +
            "command-line tool instead.";
    if (thisSideOn)
      return separateFolders === true
        ? `${PARTNER_FOLDERS_MAY_DIFFER["this-side-two"]} Ask them to use the ` +
            "two folders the invitation names and keep the files, then try " +
            "again."
        : "Ask your partner to keep the exchange files too, then try again. " +
            "If you made the invitation, you can instead make a new one with " +
            `"${RETAIN_FILES_LABEL}" off.`;
    return (
      `${PARTNER_FOLDERS_MAY_DIFFER["this-side-one"]} Ask them to use the ` +
      "one folder the invitation names and not keep the files, then try " +
      "again. If you made the invitation, you can instead make a new one " +
      `with Use separate folders, or with "${RETAIN_FILES_LABEL}" on.`
    );
  },
  // Raised only by the command-line tool, writing its result to stdout.
  "result-not-delivered": undefined,
  // Raised only by the command-line tool, writing its results file.
  "result-file-not-written": undefined,
  // Raised only by the command-line tool, at the terms exchange.
  "terms-change-not-taken": undefined,
  "payload-columns-declined": undefined,
  "payload-columns-not-recorded": undefined,
  // Raised only by the command-line tool's memory checks: this browser
  // checks no memory a run needs.
  "memory-shortfall": undefined,
  // Raised as a run is prepared, whose alerts state it in words of their own
  // (runFailure.ts, managedFailureNotice.ts).
  "matching-column-blank": undefined,
  // Stated after a run that reported its result, which only the partner's
  // copy is in doubt over.
  "final-message-unconfirmed": () => FINAL_MESSAGE_UNCONFIRMED_WEB_REMEDY,
};

/** The title over a run whose SFTP server's host key matched no pin. */
export const HOST_KEY_MISMATCH_TITLE =
  "The SFTP server's fingerprint does not match";

export { SFTP_SIGN_IN_REFUSED_TITLE } from "@psi/managed/managedFailureCopy";

/** The title over a run whose SFTP connect ran out of time. */
const SFTP_CONNECT_TIMED_OUT_TITLE = "The SFTP server did not answer in time";

/** The title over a run whose SFTP server refused the connection for a time;
 * shared by the one-shot exchange and the console. */
export const SFTP_CONNECTIONS_REFUSED_TITLE =
  "The SFTP server is refusing connections";

/** The title over a run whose SFTP server ended the connection twice at one
 * step; shared by the one-shot exchange and the console. */
export const SFTP_SESSIONS_CUT_OFF_TITLE =
  "The SFTP server keeps ending the connection";

/** The title over a run whose SFTP server had the browser hold more than it
 * takes (`BrowserSshServerExcessError`). */
export const SFTP_SERVER_SENT_TOO_MUCH_TITLE =
  "The SFTP server made this browser hold too much data";

/** The title over a run whose SFTP server could not create the lock file;
 * shared by the one-shot exchange and the console. */
export const SFTP_LOCK_FILE_NOT_CREATED_TITLE =
  "The SFTP server could not create the lock file";

/** The title over a run whose file could not be renamed into place; shared by
 * the one-shot exchange and the console. */
export const RENAME_REFUSED_TITLE = "An exchange file could not be renamed";

/** The title over a run this browser's SFTP connect stopped, for a `cause` of
 * a kind the one-shot exchange titles on its own, else `undefined`. */
export function sftpFailureTitle(cause: FailureCause): string | undefined {
  switch (cause.kind) {
    case "sftp-connect-timed-out":
      return SFTP_CONNECT_TIMED_OUT_TITLE;
    case "sftp-connections-refused":
      return SFTP_CONNECTIONS_REFUSED_TITLE;
    case "sftp-sessions-cut-off":
      return SFTP_SESSIONS_CUT_OFF_TITLE;
    case "sftp-lock-file-not-created":
      return SFTP_LOCK_FILE_NOT_CREATED_TITLE;
    case "rename-refused":
      return RENAME_REFUSED_TITLE;
    default:
      return undefined;
  }
}

/** The title over a run a WebSocket relay refused or whose connection to one
 * failed, for a `cause` of a relay kind, else `undefined`. */
export function relayFailureTitle(cause: FailureCause): string | undefined {
  switch (cause.kind) {
    case "relay-key-refused":
      return RELAY_KEY_REFUSED_TITLE;
    case "relay-proof-expired":
      return RELAY_PROOF_EXPIRED_TITLE;
    case "relay-connection-failed":
      return RELAY_CONNECTION_FAILED_TITLE;
    default:
      return undefined;
  }
}

/** The web app's remedy for `cause`, else `undefined`. `seat` is this party's
 * side, where the run knows it. */
export function webRemedyForCause(
  cause: FailureCause,
  seat?: ExchangeSeat,
): string | undefined {
  const remedy = Object.hasOwn(WEB_FAILURE_REMEDIES, cause.kind)
    ? (WEB_FAILURE_REMEDIES[cause.kind] as
        ((c: FailureCause, s?: ExchangeSeat) => string) | undefined)
    : undefined;
  return remedy?.(cause, seat);
}

/**
 * `error` as the display sanitizer renders it, with the web app's remedy for
 * the catalog cause it holds after its own message and before its cause chain;
 * rendered alone where it holds none, or one this app binds no remedy for. A
 * server key that could not be read states its cause once.
 */
export function webFailureMessage(error: unknown, seat?: ExchangeSeat): string {
  const cause = failureCauseOf(error);
  const remedy =
    cause === undefined ? undefined : webRemedyForCause(cause, seat);
  const shown = withServerKeyCauseOnce(error);
  return remedy === undefined
    ? sanitizeErrorForDisplay(shown)
    : sanitizeErrorForDisplayWithStep(shown, remedy);
}
