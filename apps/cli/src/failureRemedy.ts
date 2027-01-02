// The CLI's remedy for each cause in the failure-cause catalog: the sentence
// stating what to do, naming only the flag that applies to this run. The
// catalog's sentence states what happened (failureCauseSentence); this map is
// total over FailureCauseKind, so a cause the catalog adds fails to compile
// here until bound. Also the steps for states only the CLI reaches: what a run
// left its key file holding when it failed or was interrupted
// (keyFileStateStep), the failure of a write to the key file
// (keyFileWriteFailure), and the lines the failure site logs beside a failure
// (bothSweptStep, missingReceiptWarning).

import path from "node:path";

import {
  IGNORE_FILES_OLDER_THAN_KEY,
  WRITE_WITHOUT_RENAMING_KEY,
} from "@alcove/connection-settings/connection";
import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";
import {
  markStatesItsOwnNextStep,
  statesItsOwnNextStep,
  UsageError,
} from "@alcove/errors/errors";
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import {
  grantAccessStep,
  mountFolderStep,
  UPDATE_ALCOVE_STEP,
} from "@alcove/failure-causes/checkProblem";
import {
  BOTH_FILES_LAST_FOUR_STEP,
  CLEAN_DIRECTORY_RESTART_REMEDY,
  CLEAR_LEFTOVER_FILES_STEP,
  COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  DELETE_LEFTOVER_FILES_STEP,
  failureCauseOf,
  failureCauseSentence,
  FINAL_MESSAGE_UNCONFIRMED_REMEDY,
  FOLDER_CHANGE_KEYS,
  KEPT_FILES_STEP,
  markFailureCause,
  MATCHES_OVER_LIMIT_REMEDY,
  metYoungestPartnerFileStep,
  OLDER_KEY_FILE_NO_SHOW_REMEDY,
  ONE_FOLDER_AGAINST_TWO,
  PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  PARTNER_CONNECTION_CLOSED_REMEDY,
  PARTNER_FOLDERS_MAY_DIFFER,
  PARTNER_LEFT_BEFORE_START_REMEDY,
  PARTNER_RELAY_SETTINGS,
  PARTNER_STOPPED_AT_MATCHING_REMEDY,
  PARTNER_STOPPED_RESPONDING_REMEDY,
  RELAY_GETS_ROUND_IT,
  relayConnectionFailedRemedy,
  relayProofExpiredRemedy,
  relayRegistrarUnreachableRemedy,
  setOverLimitRemedy,
  SFTP_CONNECTIONS_REFUSED_REMEDY,
  SFTP_HOST_KEY_NOT_TRUSTED_REMEDY,
  SFTP_LOCK_FILE_NOT_CREATED_REMEDY,
  SFTP_SESSIONS_CUT_OFF_REMEDY,
  singlePassOverLimitRemedy,
  sshKeyExchangePrimitiveNames,
  turnCredentialNotMintedRemedy,
  UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  type FailureCause,
  type FailureCauseKind,
  type FailureCauseOfKind,
  type InactivityWait,
  type NoDirectConnectionRelay,
} from "@alcove/failure-causes/failureCause";
import {
  keepOperatorSuppliedText,
  markOwnValues,
  messageWithOperatorText,
  operatorSuppliedText,
  operatorUsageError,
  type MessageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  shownCommandWord,
  shownOperatorText,
  shownPath,
  wholeCommandArgument,
} from "@alcove/party-files/commandLine";

import { FILE_URL_SOURCE, folderSourceOf } from "./connection/folderSources";
import { PEER_ANSWER_READ_MAX_BYTES } from "./connection/sftpPeerIdentification";
import {
  lengthenInactivityWait,
  raiseInactivityLimit,
  type InactivityLimitRun,
} from "./connection/timeoutGuidance";
import { OUT_OF_SYNC_TOKENS_DOC_URL, TURN_RELAY_DOC_URL } from "./docLinks";
import type { KeyStore } from "./keyStore";
import {
  expiredStoredSecretRemedy,
  keyFileLostStep,
  keyFileStep,
  keyStoreFailureOf,
  keyStoreFix,
  keyStoreWords,
  newInvitationRemedy,
  newSetupRemedy,
  REPAIR_KEY_FILE_STEP,
  sentenceStart,
  VAULT_SECRET_FOR_NEW_KEY,
  vaultSecretForNewKeyStep,
  type KeyStoreKind,
} from "./keyStoreWords";
import {
  missingDrive,
  networkPathExample,
  noDriveFact,
  noDriveStep,
} from "./missingDrive";
import { TRUST_THE_NETWORK_CA } from "./outboundAccess";
import { CONFIGURED_TERMS_PLAN } from "./termsRefusalRemedy";

/**
 * Which flag bounds this run's wait for the partner: `--accept-timeout` for an
 * online `alcove invite`, whose invitation ends with the run, `--peer-timeout`
 * for every other run.
 */
export type ArrivalWait = "exchange" | "online-invitation";

/**
 * What ends an online `alcove invite`'s wait for the partner: the option given,
 * the lifetime an invitation has by default, or the longest wait a timer holds.
 */
export type InvitationWaitEnd =
  "accept-timeout" | "expires-in" | "default-lifetime" | "longest-wait";

/**
 * Where the person who ran the command changes its SFTP settings: the
 * configuration file; the command line of a quick exchange or of an online
 * `alcove invite` or `alcove accept`; or the address and `--connect-timeout`
 * of `alcove doctor host-key`.
 */
export type SftpSettingsSource =
  "configuration" | "command-line" | "host-key-probe";

/**
 * Where an online `alcove accept` that keeps a configuration naming its server
 * took the pinned host key: from that configuration, or from
 * `--server-host-key-fingerprint` in place of a key the configuration pins.
 */
export type KeptHostKeyPin = "from-configuration" | "replaced-by-option";

/**
 * Where the person allows a column this run matches on to be blank: the
 * configuration file, or the command line of a run that takes no setting from
 * one, which is an `alcove invite` that writes the terms from its own file
 * (`command-line`), a quick exchange, or an `alcove accept`, whose terms are
 * the invitation's.
 */
export type BlankColumnsAllowedIn =
  | "configuration"
  | "command-line"
  | "quick-exchange-command-line"
  | "accept-command-line";

/** What a remedy needs to know about the run beyond the cause's own facts. */
export interface RemedyContext {
  readonly arrivalWait: ArrivalWait;
  /** What ended an online `alcove invite`'s wait. */
  readonly invitationWaitEnd?: InvitationWaitEnd;
  /** Whether that invitation had expired when the run failed. */
  readonly invitationExpired?: boolean;
  /** The run is an `alcove accept` that runs the exchange. */
  readonly acceptingInvitation?: boolean;
  /** The run keeps its exchange files (`retain_files`), so it cannot sweep. */
  readonly retainFiles?: boolean;
  /** Where the run took its SFTP settings from; the configuration where
   * absent. */
  readonly sftpSettings?: SftpSettingsSource;
  /** The options, each as `--name`, the run took a setting from in place of
   * its configuration; a step names these, and the configuration's key for
   * any other setting. */
  readonly settingOptions?: ReadonlySet<string>;
  /** See {@link KeptHostKeyPin}; absent where no kept configuration bears on
   * the pinned key. */
  readonly keptHostKeyPin?: KeptHostKeyPin;
  /** See {@link BlankColumnsAllowedIn}; the configuration where absent. */
  readonly blankColumnsAllowedIn?: BlankColumnsAllowedIn;
  /**
   * The run authenticated with a key file an earlier run or a provisioning
   * command wrote, which may be an older copy than the partner's.
   */
  readonly fromKeyFile?: boolean;
  /** The run is the accepting party's of a WebRTC exchange. */
  readonly accepting?: boolean;
  /** The store the run keeps its key in; the key file where absent. */
  readonly keyStoreKind?: KeyStoreKind;
  /**
   * The run is an online `alcove invite` or `alcove accept` that kept no
   * configuration, so a step cannot name `alcove exchange`.
   */
  readonly noConfiguration?: boolean;
  /** The run found the secret in its store already expired. */
  readonly expiredInStore?: boolean;
  /**
   * The run trusts an SFTP server's key for itself only, saving no
   * configuration to pin it in.
   */
  readonly hostKeyTrustForRunOnly?: boolean;
  /**
   * The `alcove terms apply` command line that applies the partner's terms
   * this run wrote beside its configuration, display-safe as given.
   */
  readonly termsApplyCommand?: string;
  /**
   * The columns this party's terms receive that the partner does not send on a
   * first run ({@link markColumnsNotSent}); absent where it sends them all or
   * the run is not the first.
   */
  readonly columnsNotSent?: ColumnsNotSent;
  /**
   * The flag that has `alcove signing fingerprint` print the fingerprint of
   * the key this run signs with, display-safe as given; absent where the
   * command needs none.
   */
  readonly ownKeyArgument?: string;
  /**
   * What named the shared folder the run could not use: a setting, a flag,
   * or the URL ({@link folderSourceOf}).
   */
  readonly folderSource?: string;
  /**
   * The run's channel and where its inactivity limit came from, which a step
   * for a wait that ran out depends on.
   */
  readonly inactivityRun?: InactivityLimitRun;
}

const DEFAULT_CONTEXT: RemedyContext = { arrivalWait: "exchange" };

const DIFFERENT_PEER_ID_STEP =
  "set a different peer_id on one side, changing its text rather than only " +
  "fields such as %Y or %K";

// The step for a file with this side's name that appeared during the wait for
// a partner that never arrived, so no earlier run left it. The wait was not
// the problem, so it names no timeout flag.
const SHARED_PEER_ID_REMEDY =
  "The likely cause is that both parties set the same peer_id: " +
  `${DIFFERENT_PEER_ID_STEP}, then run again.`;

const foundFilesStep = (
  { keptFiles }: { readonly keptFiles?: true },
  { retainFiles }: RemedyContext,
): string =>
  keptFiles === true
    ? KEPT_FILES_STEP
    : retainFiles === true
      ? DELETE_LEFTOVER_FILES_STEP
      : CLEAR_LEFTOVER_FILES_STEP;

// At entry the file is likelier this side's own leftover: two sides with one
// peer_id never complete a run, so theirs shows at the first one.
const sharedNameAtEntryRemedy = (
  cause: FailureCauseOfKind<"shared-name-at-entry">,
  context: RemedyContext,
): string =>
  `${foundFilesStep(cause, context)} ` +
  "If this happens again, both parties may have set the same peer_id: " +
  `${DIFFERENT_PEER_ID_STEP}.`;

const IGNORED_HELLO_REMEDY =
  "If the file this run ignored was your partner's current one, raise " +
  `${IGNORE_FILES_OLDER_THAN_KEY} (or --ignore-files-older-than), or give ` +
  "both sides the same peer_timeout_ms.";

const PARTNER_STOPS_SIGNING_STEP =
  "ask your partner to stop signing receipts for this exchange";

/**
 * The `absent` remedy on an online setup that kept no configuration, which
 * has no setting to change: the one step that leads to a run, above the setup
 * step ({@link keyFileSavedConfigNotWrittenRemedy}) that names the new
 * invitation.
 */
export const PARTNER_SIGNS_NO_CONFIGURATION_STEP = `To go on, ${PARTNER_STOPS_SIGNING_STEP}, then set up the exchange again.`;

const partnerPinnedAnotherKey = (keyArgument: string | undefined): string =>
  "If your partner pinned another of your signing keys, set " +
  "signing.identity_file to it and run again. If you changed signing " +
  "keys, their run stopped too and shows them your new fingerprint: " +
  "check it with them (" +
  (keyArgument === undefined
    ? "'alcove signing fingerprint' prints it"
    : "the command below prints it") +
  "), ask them to trust it on their side, then run again." +
  (keyArgument === undefined
    ? ""
    : `\n  alcove signing fingerprint${keyArgument}`);

const PARTNER_REFUSED_CERTIFICATE_REMEDIES = {
  absent: () =>
    "To sign too, turn signed receipts on with 'alcove config set " +
    "signing.mode=certificate', which makes your signing key if you have " +
    "none, then run again. Or " +
    `${PARTNER_STOPS_SIGNING_STEP}, then run again.`,
  divergent: partnerPinnedAnotherKey,
} as const;

/**
 * The remedy for a WebSocket relay address the partner's invitation set,
 * naming where this side's configuration keeps it.
 */
export const INVITATION_RELAY_SETTING_REMEDY =
  "The relay came from your partner's invitation " +
  "(connection.invitation_relay). Ask them to check it or to send a new " +
  "invitation.";

/** The step that registers this exchange's current relay key whatever key the
 * registrar holds. */
export const RELAY_REENROLLMENT_STEP =
  "enroll the exchange again with the relay-owner token: run " +
  "'alcove relay enroll --replace-relay-key' with the configuration and key " +
  "file this run used, and enter the token when asked";

function relayKeyNotRegisteredRemedy(
  cause: FailureCauseOfKind<"relay-key-not-registered">,
): string {
  switch (cause.failure) {
    case "other-key":
    case "key-not-kept":
      return (
        "Until the registrar holds this exchange's current key, the relay " +
        `refuses this party's runs; ${RELAY_REENROLLMENT_STEP}.`
      );
    case "request-refused":
      return (
        "Check connection.relay_registrar in the configuration; once it is " +
        `corrected, ${RELAY_REENROLLMENT_STEP}.`
      );
    case "not-confirmed":
      return cause.nextRunRetries === true
        ? "The next run retries the registration before it dials; if the " +
            `registrar then refuses it, ${RELAY_REENROLLMENT_STEP}.`
        : "Run the exchange again once the registrar answers.";
  }
}

// After a cut rotation the relay may hold the partner's key, which replacing
// it would refuse (docs/spec/WEBSOCKET_RELAY.md, "A one-sided allocation").
const RELAY_KEY_REFUSED_REMEDIES = {
  "not-enrolled":
    "Enroll the exchange at the relay's registrar with 'alcove relay " +
    "enroll', then run the exchange again.",
  "other-key":
    "Register the current key with 'alcove relay enroll " +
    "--replace-relay-key', then run the exchange again.",
  "other-key-after-rotation":
    "Leave the relay's key in place. If no run meets your partner, ask your " +
    "partner for a new invitation.",
} as const;

// For a relay the partner's invitation named, where this side holds no
// relay-owner token to enroll with.
const INVITATION_RELAY_KEY_REFUSED_REMEDIES = {
  "not-enrolled":
    "The relay came from your partner's invitation " +
    "(connection.invitation_relay). Ask your partner to enroll the exchange " +
    "at its registrar, or to send a new invitation, then run the exchange " +
    "again.",
  "other-key":
    "The relay came from your partner's invitation " +
    "(connection.invitation_relay). Ask your partner to have the key it " +
    "holds for this exchange replaced with the current one, or to send a new " +
    "invitation, then run the exchange again.",
} as const;

/**
 * States that a host-key probe makes a single connection attempt; shared by
 * the `doctor host-key` help and the first-use trust remedy so both say the
 * same thing.
 */
export const HOST_KEY_PROBE_DIALS_ONCE =
  "the probe dials once and is not re-dialed";

const ADDRESS_GIVEN = "in the server address you gave";

const readHostKeyStep = (host: string): string =>
  "Read the server's key with 'alcove doctor host-key sftp://HOST[:PORT]', " +
  `HOST being ${host} (with docker, give 'doctor host-key ...' ` +
  "as the image's command), confirm it with the server's administrator, " +
  "then pass it as --server-host-key-fingerprint SHA256:...";

const hostKeyNotPinned = (
  _cause: FailureCauseOfKind<"sftp-host-key-not-pinned">,
  { hostKeyTrustForRunOnly, sftpSettings }: RemedyContext,
): string => {
  const onCommandLine = sftpSettings === "command-line";
  const read = readHostKeyStep(
    onCommandLine ? `the host ${ADDRESS_GIVEN}` : "the configured host",
  );
  if (hostKeyTrustForRunOnly === true)
    return (
      `${read}, or run from an interactive terminal (with docker, add -it) ` +
      "to review and accept the presented key for this run only."
    );
  return (
    (onCommandLine
      ? `${read}. `
      : `${read}, or set connection.server.host_key_fingerprint in the ` +
        "configuration. ") +
    "Or run once from an interactive terminal (with docker, add -it) to " +
    "review and pin the presented key."
  );
};

const PASS_NEW_FINGERPRINT =
  "pass the new fingerprint as --server-host-key-fingerprint (beside or in " +
  "place of the old one)";

const hostKeyChangedStep = (
  _cause: FailureCauseOfKind<"sftp-host-key-changed">,
  { sftpSettings, keptHostKeyPin, settingOptions }: RemedyContext,
): string => {
  const confirm =
    "Confirm the new fingerprint with whoever runs the server before you " +
    "accept it. If they changed the key, ";
  // The option replaces the configuration's pin, so editing that changes nothing.
  if (
    sftpSettings !== "command-line" &&
    settingOptions?.has("--server-host-key-fingerprint") === true
  )
    return `${confirm}${PASS_NEW_FINGERPRINT}, then run again.`;
  if (
    sftpSettings !== "command-line" ||
    keptHostKeyPin === "from-configuration"
  )
    return (
      `${confirm}add the new fingerprint to ` +
      "connection.server.host_key_fingerprint (beside or in place of the old " +
      "one), or remove that field and run again from an interactive terminal " +
      "to review and pin the presented key."
    );
  // Leaving the option out would use the configuration's pin, not ask.
  return keptHostKeyPin === "replaced-by-option"
    ? `${confirm}${PASS_NEW_FINGERPRINT}, then run again.`
    : `${confirm}${PASS_NEW_FINGERPRINT}, or leave that option out and run ` +
        "again from an interactive terminal to review the presented key.";
};

const CREDENTIAL_OPTIONS = {
  password: "--server-username, --server-password or the server address",
  key: "--server-username or the server address, and --server-private-key",
  "password-and-key":
    "--server-username, --server-password or the server address, and " +
    "--server-private-key",
} as const;

/** Where a run that has a configuration took the username and `credential` it
 * signed in with: each option of `settingOptions`, and the configuration for
 * the rest. */
const configuredCredentialSource = (
  credential: keyof typeof CREDENTIAL_OPTIONS,
  settingOptions: ReadonlySet<string> = new Set(),
): string => {
  const settings = [
    ["--server-username", "username"],
    ...(credential === "key" ? [] : [["--server-password", "password"]]),
    ...(credential === "password"
      ? []
      : [["--server-private-key", "private_key"]]),
  ];
  if (!settings.some(([option]) => settingOptions.has(option)))
    return "under connection.server";
  const sources = settings.map(([option, key]) =>
    settingOptions.has(option) ? option : `connection.server.${key}`,
  );
  return `${sources.slice(0, -1).join(", ")} and ${sources.at(-1)}`;
};

/** A retry with the same credential is refused the same way, so each step
 * changes something first. A sign-in the server did not finish may have been
 * refused or not, so its step says to check first. */
const signInStep = (
  cause: FailureCauseOfKind<"sftp-sign-in-refused" | "sftp-sign-in-unfinished">,
  { sftpSettings, settingOptions }: RemedyContext,
): string => {
  const { credential } = cause;
  const onCommandLine = sftpSettings === "command-line";
  if (credential === undefined)
    return onCommandLine
      ? "Give the password or private key this server takes for that user " +
          "with --server-password or --server-private-key, then run again."
      : "Set the password or private key this server takes for that user " +
          "under connection.server, then run again.";
  const setWhere = onCommandLine
    ? CREDENTIAL_OPTIONS[credential]
    : configuredCredentialSource(credential, settingOptions);
  if (cause.kind === "sftp-sign-in-unfinished")
    return (
      `Check the username and ${
        credential === "password"
          ? "password"
          : credential === "key"
            ? "private key"
            : "the credentials"
      } this run signs in with (${setWhere}) before you run again: a server ` +
      "can refuse a wrong one this way, and repeats can lock the account. If " +
      "they are correct, run again" +
      (cause.timedOutMs === undefined
        ? ", and if it stops here again, "
        : " with a longer --connection-timeout, and if it stops here again, ") +
      "ask the server's administrator why."
    );
  return (
    `Correct the username or ${
      credential === "password"
        ? "password"
        : credential === "key"
          ? "private key"
          : "the credentials"
    } this run signs in with (${setWhere}), or ask the ` +
    "server's administrator to admit them, then run again. Running again " +
    "unchanged is refused the same way."
  );
};

const serverUnreachableStep = (
  { failure }: FailureCauseOfKind<"sftp-server-unreachable">,
  { sftpSettings = "configuration", settingOptions }: RemedyContext,
): string => {
  const configured = sftpSettings === "configuration";
  if (failure === "name-not-resolved")
    return `Check the spelling of ${
      configured
        ? "the server's host name (connection.server.host)"
        : `the host name ${ADDRESS_GIVEN}`
    }, and that this computer can look it up, then run again.`;
  const hostAndPort = configured
    ? settingOptions?.has("--server-port") === true
      ? "the server's host (connection.server.host) and port (--server-port)"
      : "the server's host and port (connection.server)"
    : `the host and port ${ADDRESS_GIVEN}` +
      (sftpSettings === "command-line" ? " (or in --server-port)" : "");
  return failure === "no-connection"
    ? `Check ${hostAndPort}, and that this computer's network lets it ` +
        "connect there, then run again."
    : `Check ${hostAndPort}, and that no firewall stops this computer ` +
        "connecting there. If the server is only slow, raise " +
        `${
          sftpSettings === "host-key-probe"
            ? "--connect-timeout"
            : "--connection-timeout"
        }. Then run again.`;
};

const sftpFolderMissingStep = (
  _cause: FailureCauseOfKind<"sftp-folder-missing">,
  { sftpSettings, settingOptions }: RemedyContext,
): string =>
  "Ask your partner or the server's administrator which folder to use, " +
  `correct its path ${
    sftpSettings === "command-line"
      ? `${ADDRESS_GIVEN} (or in --outbound-path)`
      : "under connection.server" +
        (settingOptions?.has("--outbound-path") === true
          ? " (or in --outbound-path)"
          : "")
  } or have it created, then run again.`;

const SFTP_SERVER_NOT_SSH_REMEDIES = {
  "closed-unanswered":
    "The usual cause is a firewall or gateway enforcing a source-IP " +
    "allowlist this computer is not on, though a connection throttle looks " +
    "the same: ask whoever administers the server whether this computer's " +
    "address may reach the SFTP port, then run again.",
  "non-ssh":
    "Check that the host and port name the SFTP service, and " +
    "that no proxy or middlebox stands in front of them, then run again. An " +
    "SSH server whose banner approaches the " +
    `${PEER_ANSWER_READ_MAX_BYTES}-byte read bound, or that identifies ` +
    "itself late, looks this way too.",
} as const;

const RECEIVING_COMMAND_FIXES = {
  stalled: "keep reading",
  "write-failed": "read the result to its end",
} as const;

const ASKED_AGAIN_STEP = "Run the exchange again to be asked again, or ask";

// Undefined where the general step is the only one: another term differs, and
// this run could not go on whether or not the partner sends the columns.
const columnsNotSentRemedy = (
  reason: FailureCauseOfKind<"terms-change-not-taken">["reason"],
  { count, onlyDifference }: ColumnsNotSent,
  termsApplyCommand: string | undefined,
): string | undefined => {
  if (
    !onlyDifference &&
    (reason === "not-continuable" || reason === "would-not-load")
  )
    return undefined;
  const [columns, pronoun] =
    count === 1 ? ["a column", "it"] : [`${count} columns`, "them"];
  const ask =
    `Your partner does not send ${columns} your terms ask for` +
    (onlyDifference ? "" : ", and other terms differ too") +
    `. To receive ${pronoun}, ask your partner to send ${pronoun}, then both ` +
    `run the exchange again${onlyDifference ? "" : " to review what still differs"}.`;
  const goOn = onlyDifference
    ? `To go on without ${pronoun}, `
    : `To take on your partner's terms without ${pronoun}, `;
  switch (reason) {
    case "unattended":
    case "not-continuable":
      return (
        `${ask} ${goOn}review and apply ` +
        (onlyDifference ? "your partner's terms" : "them") +
        (termsApplyCommand === undefined
          ? " with alcove terms apply, then run the exchange again."
          : `, then run the exchange again:\n  ${termsApplyCommand}`)
      );
    case "would-not-load":
      return ask;
    case "declined":
      return `${ask} ${goOn}run the exchange again and answer yes.`;
  }
};

const termsChangeNotTaken = (
  { reason }: FailureCauseOfKind<"terms-change-not-taken">,
  { termsApplyCommand, columnsNotSent }: RemedyContext,
): string => {
  const columnsStep =
    columnsNotSent &&
    columnsNotSentRemedy(reason, columnsNotSent, termsApplyCommand);
  if (columnsStep !== undefined) return columnsStep;
  switch (reason) {
    case "unattended":
    case "not-continuable":
      return (
        `${CONFIGURED_TERMS_PLAN} To apply theirs, review and apply them` +
        (termsApplyCommand === undefined
          ? " with alcove terms apply."
          : `:\n  ${termsApplyCommand}`)
      );
    case "would-not-load":
      return CONFIGURED_TERMS_PLAN;
    case "declined":
      return (
        `${CONFIGURED_TERMS_PLAN} To apply theirs, run the exchange again ` +
        "and answer yes."
      );
  }
};

const memoryShortfall = (
  cause: FailureCauseOfKind<"memory-shortfall">,
): string => {
  switch (cause.check) {
    case "own-input":
      return (
        "Set NODE_OPTIONS=--max-old-space-size=" +
        `${cause.suggestedHeapMiB} in the environment and run the command ` +
        "again."
      );
    case "partner-message":
      return "Run the exchange on a host with more memory.";
  }
};

// Hedged, since this side cannot know why its partner went silent:
// docs/spec/FILE_SYNC_RUN.md#sender-side-peer-silence-attribution.
const PEER_SILENCE_STEP =
  "The peer completed the rendezvous but has sent nothing since. The likely " +
  "cause is on the peer's side: its process may have exited, or its exchange " +
  "directory may have become unwritable (for example a read-only or full " +
  "filesystem, or revoked permissions). A peer that cannot write its " +
  "next message also cannot record why, so this side cannot name the cause. " +
  "Check the peer's own logs for the underlying error";

// A wait no setting bounds, with no `limit`, is not lengthened by one, so its
// step names none. The step for an unconfirmed hello runs again before it
// removes the file: the partner may only have been slow.
const inactivityLimitReached = (
  {
    wait,
    limit,
    unconfirmedHello,
  }: Pick<
    FailureCauseOfKind<"inactivity-limit-reached">,
    "limit" | "unconfirmedHello"
  > & { readonly wait: InactivityWait | "key-exchange" },
  {
    inactivityRun = {
      fileSync: false,
      atDefault: false,
      setInConfiguration: false,
    },
  }: RemedyContext,
): string => {
  if (unconfirmedHello === true)
    return (
      "Run again, and remove the hello file found at start only if this " +
      "happens again."
    );
  const lengthen =
    limit === undefined
      ? undefined
      : lengthenInactivityWait(limit, inactivityRun);
  if (
    (wait === "message" || wait === "key-exchange") &&
    inactivityRun.fileSync
  ) {
    if (lengthen === undefined) return `${PEER_SILENCE_STEP}, then run again.`;
    // No matching has begun by the key exchange, so no dataset slows it.
    const slowCase =
      wait === "message"
        ? "If the peer is instead still working on a large dataset"
        : "If the partner or server is only slow";
    return `${PEER_SILENCE_STEP}. ${slowCase}, ${lengthen}.`;
  }
  return lengthen === undefined
    ? "Ask your partner whether their run stopped, then run again."
    : `If the partner or server is only slow, ${lengthen}.`;
};

const FILE_HANDLING_SETTING_KEYS = {
  "retain-files": "retain_files",
  "lockless-rendezvous": "lockless_rendezvous",
} as const;

/** The `settingOptions` of a run with no configuration, which has only these
 * options to change how it handles files. */
export const FILE_HANDLING_OPTIONS: ReadonlySet<string> = new Set(
  Object.keys(FILE_HANDLING_SETTING_KEYS).map((setting) => `--${setting}`),
);

// Two folders need retain_files, so only a mismatch over that setting can be
// one folder against two, and a step that changes the setting changes the
// folders with it.
const fileHandlingMismatchStep = (
  {
    setting,
    thisSideOn,
    separateFolders,
  }: FailureCauseOfKind<"file-handling-mismatch">,
  { settingOptions }: RemedyContext,
): string => {
  const byOption = settingOptions?.has(`--${setting}`) === true;
  if (setting === "retain-files" && !thisSideOn)
    return (
      `${PARTNER_FOLDERS_MAY_DIFFER["this-side-one"]} ` +
      (byOption
        ? "Ask them to change back to one and not keep the files, or run " +
          "again with --retain-files and, if they use two, --outbound-path " +
          "naming the folder you write to."
        : "Ask them to change back to one and not keep the files, or change " +
          `alcove.yaml: ${FOLDER_CHANGE_KEYS["to-two"]}. Then run again.`)
    );
  if (setting === "retain-files" && separateFolders === true)
    return (
      `${PARTNER_FOLDERS_MAY_DIFFER["this-side-two"]} ` +
      (byOption
        ? "Ask them to use two as well, or run again with one folder and " +
          "--no-retain-files."
        : settingOptions?.has("--outbound-path") === true
          ? "Ask them to use two as well, or leave out --outbound-path and " +
            "change alcove.yaml: remove retain_files and " +
            "lockless_rendezvous, and if it names inbound_path and " +
            "outbound_path, set path in their place. Then run again."
          : "Ask them to use two as well, or change alcove.yaml: " +
            `${FOLDER_CHANGE_KEYS["to-one"]}. Then run again.`)
    );
  if (byOption)
    return (
      `Run again with --${setting} or --no-${setting}, whichever matches ` +
      "your partner's setting."
    );
  // A configuration that states retain_files states lockless_rendezvous too.
  return setting === "retain-files"
    ? "Ask your partner to keep the exchange files too, or remove " +
        "retain_files from alcove.yaml, and lockless_rendezvous with it unless " +
        "your partner sets that. Then run again."
    : `Set ${FILE_HANDLING_SETTING_KEYS[setting]} to the same value as your ` +
        "partner's, then run again.";
};

const interceptedTlsStep = (interceptor: string): string =>
  `If ${interceptor} intercepts TLS, ${TRUST_THE_NETWORK_CA}`;

// An accepting run cannot tell whether its partner waits at a command line or
// in a browser, nor whether that wait has ended.
const partnerNeverArrived = (
  cause: FailureCauseOfKind<"partner-never-arrived">,
  context: RemedyContext,
): string => {
  const remedy = noShowRemedy(cause, context);
  if (context.acceptingInvitation !== true) return remedy;
  // No browser exchanges through a shared folder.
  const page =
    cause.channel === "filedrop"
      ? ""
      : ", or they no longer have their invitation page";
  return (
    `${remedy} If their 'alcove invite' was waiting for you and has ` +
    `stopped${page}, ask them for a new invitation.`
  );
};

const noShowRemedy = (
  {
    channel,
    sharedName,
    ignoredHello,
  }: FailureCauseOfKind<"partner-never-arrived">,
  {
    arrivalWait,
    invitationWaitEnd,
    invitationExpired,
    fromKeyFile,
  }: RemedyContext,
): string => {
  // No partner answered an online invitation before it was printed, so a file
  // too old for this run was not its partner's.
  const ignoredPartner =
    ignoredHello !== undefined && arrivalWait !== "online-invitation";
  if (sharedName === true)
    return ignoredPartner
      ? `${SHARED_PEER_ID_REMEDY} ${IGNORED_HELLO_REMEDY}`
      : SHARED_PEER_ID_REMEDY;
  if (arrivalWait === "online-invitation")
    return (
      (invitationExpired === undefined
        ? ""
        : invitationExpired
          ? "The invitation has expired. "
          : "This command stopped waiting before the invitation expires, so " +
            "your partner can no longer accept it. ") +
      "Run alcove invite again and have your partner accept the new " +
      "invitation while it waits" +
      (invitationWaitEnd === "longest-wait"
        ? "."
        : invitationWaitEnd === "expires-in"
          ? "; --expires-in sets how long to wait."
          : "; --accept-timeout sets how long to wait.")
    );
  const check =
    channel === "filedrop"
      ? "Check that you and your partner use the same folder and that it is " +
        `syncing: ${ONE_FOLDER_AGAINST_TWO}. Then run again`
      : channel === "sftp"
        ? "Check that you and your partner use the same server and folder: " +
          `${ONE_FOLDER_AGAINST_TWO}. Then run again`
        : "Check that your partner has started their side, then run again";
  if (ignoredPartner) return `${check}. ${IGNORED_HELLO_REMEDY}`;
  const remedy = `${check}; --peer-timeout sets how long to wait.`;
  return channel === "webrtc" && fromKeyFile === true
    ? `${remedy} ${OLDER_KEY_FILE_NO_SHOW_REMEDY}`
    : remedy;
};

// The accepting side turns on a relay first, since its invitation still works
// then; the inviting side's own is for a partner who cannot. An accepting run
// cannot tell whether its partner's invitation outlasted the run: an online
// one does not, its secret being only in memory, and nor does a web page's
// whose relays changed.
const OWN_RELAY_CHECKS = {
  turn: "correct connection.turn if it fails",
  websocket:
    "correct connection.websocket_relay if it fails, or add a TURN relay as " +
    "connection.turn",
} as const;

const NEW_INVITATION_IN_SAME_FOLDER =
  "If they send a new invitation, accept it in the same folder instead: your " +
  "configuration keeps its relay.";

const onlineInvitationNoDirectConnection = (
  relay: NoDirectConnectionRelay,
): string =>
  relay === "turn"
    ? "This invitation ended with this run. Check the address of the relay " +
      "--turn names, then run 'alcove invite' again, send your partner the " +
      "new invitation, and ask them to use a relay too when they accept it: " +
      `${PARTNER_RELAY_SETTINGS}.`
    : `${RELAY_GETS_ROUND_IT} This invitation ended with this run: run ` +
      "'alcove invite' again, send your partner the new invitation, and ask " +
      `them to turn on a relay when they accept it: ${PARTNER_RELAY_SETTINGS}. ` +
      "If they cannot, name a relay of your own with --turn, as " +
      `${TURN_RELAY_DOC_URL} shows.`;

const noDirectConnection = (
  { relay }: FailureCauseOfKind<"no-direct-connection">,
  { arrivalWait, accepting }: RemedyContext,
): string => {
  if (arrivalWait === "online-invitation")
    return onlineInvitationNoDirectConnection(relay);
  if (relay === "turn" || relay === "websocket")
    return (
      "Run 'alcove relay check' to test this side's relay, and " +
      `${OWN_RELAY_CHECKS[relay]}. If it passes, ask your partner to use a ` +
      `relay too: ${PARTNER_RELAY_SETTINGS}. Then run 'alcove exchange' when ` +
      "they start again" +
      (accepting === true
        ? `. ${NEW_INVITATION_IN_SAME_FOLDER}`
        : "; they need no new invitation.")
    );
  const ownRelay =
    relay === "left-out"
      ? "add your relay's host to connection.allowed_relays, or remove that " +
        "setting"
      : `set connection.turn in your configuration, as ${TURN_RELAY_DOC_URL} ` +
        "shows";
  return accepting === true
    ? `${RELAY_GETS_ROUND_IT} ${sentenceStart(ownRelay)}, then run 'alcove ` +
        "exchange' when your partner starts again. " +
        `${NEW_INVITATION_IN_SAME_FOLDER} If you cannot use a relay, ask ` +
        `your partner to turn one on: ${PARTNER_RELAY_SETTINGS}.`
    : `${RELAY_GETS_ROUND_IT} Ask your partner to turn one on: ` +
        `${PARTNER_RELAY_SETTINGS}. Then run 'alcove exchange' again when ` +
        `they try again. If they cannot, ${ownRelay}, then both of you run ` +
        "the exchange again. They need no new invitation.";
};

// The steps `alcove check` states for the same problems.
const keyFileUnusable = (
  cause: FailureCauseOfKind<"key-file-unusable">,
): string => {
  switch (cause.problem) {
    case "missing": {
      const drive = missingDrive(cause.path);
      return drive === undefined
        ? sentenceStart(keyFileStep(cause.problem))
        : `${sentenceStart(noDriveFact(drive))} ${sentenceStart(noDriveStep("file"))}`;
    }
    case "not-a-file":
    case "malformed":
      return sentenceStart(keyFileStep(cause.problem));
    case "newer":
      return sentenceStart(UPDATE_ALCOVE_STEP);
    case "unreadable":
      return sentenceStart(
        cause.accessRefused === true
          ? grantAccessStep("fileUnreadable", shownPath(cause.path))
          : mountFolderStep(
              "fileUnreadable",
              shownPath(path.dirname(cause.path)),
              true,
            ),
      );
  }
};

/**
 * The clause, with no closing period, that makes the key file `err` could not
 * be loaded from usable again with the key it holds, for a caller whose
 * message states a step of its own after it; `undefined` where `err` is no
 * key file's load failure. It never says to remove the file or to use an
 * older copy: such a caller runs where the partner may already hold the secret
 * the file keeps, and refuses the one before it.
 */
export function keyFileRepairClause(err: unknown): string | undefined {
  const cause = failureCauseOf(err);
  return cause?.kind === "key-file-unusable"
    ? keyFileRepairStep(cause)
    : undefined;
}

/** {@link keyFileRepairClause} for the cause itself. */
export function keyFileRepairStep(
  cause: FailureCauseOfKind<"key-file-unusable">,
): string {
  switch (cause.problem) {
    case "newer":
      return "run the newer version of Alcove that wrote the key file";
    case "unreadable":
      return cause.accessRefused === true
        ? "give the user this process runs as permission to read the key file"
        : "make the folder holding the key file reachable again";
    case "missing":
    case "not-a-file":
      return "put this exchange's key file back in its place (not an older copy)";
    case "malformed":
      return REPAIR_KEY_FILE_STEP;
  }
}

/**
 * The step before the next run of a completed one that could not read its key
 * file again, as sentences; `undefined` where `err` is no key file's load
 * failure.
 */
export function keyFileStepBeforeNextRun(err: unknown): string | undefined {
  const cause = failureCauseOf(err);
  if (cause?.kind !== "key-file-unusable") return undefined;
  const { problem } = cause;
  const step = `Before the next run, ${keyFileRepairStep(cause)}.`;
  return problem === "newer" || problem === "unreadable"
    ? step
    : `${step} ${keyFileLostStep(problem)}`;
}

// The option parser strips the quotes from a `--flag=value` word whose value
// begins and ends with one, so such a name is passed as a word of its own.
const allowBlankColumnWords = (name: string): string =>
  /^["']/.test(name) && name.endsWith(name.charAt(0))
    ? `--allow-blank-column ${wholeCommandArgument(name)}`
    : shownCommandWord(`--allow-blank-column=${name}`);

function matchingColumnBlank(
  { columns }: FailureCauseOfKind<"matching-column-blank">,
  { blankColumnsAllowedIn }: RemedyContext,
): string {
  const [these, them, options, blankOnes] =
    columns.length === 1
      ? ["this column", "it", "this option", "a column that may be blank"]
      : ["these columns", "them", "these options", "columns that may be blank"];
  const lastFour = columns.filter(({ lastFourOnly }) => lastFourOnly === true);
  const typeStep =
    lastFour.length === 0
      ? ""
      : blankColumnsAllowedIn === "command-line"
        ? "To match on the last four digits alone, name the column ssn4 in " +
          "the file. "
        : blankColumnsAllowedIn === "quick-exchange-command-line"
          ? `${BOTH_FILES_LAST_FOUR_STEP} `
          : "";
  const inConfiguration =
    blankColumnsAllowedIn === undefined ||
    blankColumnsAllowedIn === "configuration";
  const allowed = inConfiguration
    ? `add ${them} to allowed_blank_columns in alcove.yaml.`
    : `run again with ${options}:\n  ` +
      columns.map(({ name }) => allowBlankColumnWords(name)).join(" ");
  return (
    `Correct the input file. ${typeStep}` +
    (lastFour.length === columns.length
      ? `To match without the full number, mark ${these} as ${blankOnes}: `
      : `If ${these} may be blank, `) +
    allowed
  );
}

/**
 * The remedy sentence for each cause kind, given the cause and the run;
 * `undefined` binds a kind whose cause chain already ends in its step.
 *
 * @internal exported for testing
 */
export const CLI_FAILURE_REMEDIES: {
  readonly [K in FailureCauseKind]:
    | ((
        cause: FailureCauseOfKind<K>,
        context: RemedyContext,
      ) => string | undefined)
    | undefined;
} = {
  "partner-never-arrived": partnerNeverArrived,
  "folder-missing": ({ path: folder, code }, { folderSource }) => {
    if (code !== "ENOENT")
      return `Correct ${folderSource ?? "the path"} so it names a folder, then run again.`;
    const drive = missingDrive(folder);
    if (drive === undefined)
      return `Create or mount the folder, or correct ${folderSource ?? "its path"}, then run again.`;
    const step = noDriveStep(
      folderSource === FILE_URL_SOURCE ? "url" : "folder",
      folderSource ?? "the folder's path",
    );
    return `${sentenceStart(noDriveFact(drive))} ${sentenceStart(step)} Then run again.`;
  },
  "relay-registrar-unreachable": (cause) => {
    switch (cause.failure) {
      case "no-connection":
      case "no-answer":
        return relayRegistrarUnreachableRemedy(cause);
      case "name-not-resolved":
        return (
          "Check the registrar address in connection.relay_registrar.url and " +
          `that this device's DNS resolves ${cause.host}, then run again.`
        );
    }
  },
  "relay-key-not-registered": relayKeyNotRegisteredRemedy,
  "partner-stopped-responding": () => PARTNER_STOPPED_RESPONDING_REMEDY,
  "set-over-limit": setOverLimitRemedy,
  "single-pass-over-limit": (cause) =>
    singlePassOverLimitRemedy(cause, {
      cascadeSetting: "linkage_strategy: cascade",
    }),
  "matches-over-limit": () => MATCHES_OVER_LIMIT_REMEDY,
  "shared-secret-unusable": (
    _cause,
    { keyStoreKind, noConfiguration, expiredInStore },
  ) =>
    expiredInStore === true
      ? expiredStoredSecretRemedy(keyStoreKind)
      : noConfiguration === true
        ? newSetupRemedy(keyStoreKind)
        : newInvitationRemedy(keyStoreKind),
  "key-file-unusable": keyFileUnusable,
  // The key-file state line states the step (authenticationFailedStep).
  "partner-not-verified": undefined,
  "partner-stopped-at-matching": () => PARTNER_STOPPED_AT_MATCHING_REMEDY,
  "partner-refused-certificate": ({ certificate }, { ownKeyArgument }) =>
    PARTNER_REFUSED_CERTIFICATE_REMEDIES[certificate](ownKeyArgument),
  "message-write-unconfirmed": () => CLEAN_DIRECTORY_RESTART_REMEDY,
  "shared-name-at-entry": sharedNameAtEntryRemedy,
  // In retain mode the refusal over several hellos states its own step.
  "other-run-files-at-entry": (cause, context) =>
    cause.severalPartnerHellos === true && context.retainFiles === true
      ? undefined
      : foundFilesStep(cause, context),
  "key-exchange-timed-out": (
    { atInactivityLimit, unconfirmedHello },
    context,
  ) =>
    inactivityLimitReached(
      {
        wait: "key-exchange",
        ...(atInactivityLimit === true ? { limit: "setting" } : {}),
        ...(unconfirmedHello === true ? { unconfirmedHello } : {}),
      },
      context,
    ),
  "inactivity-limit-reached": inactivityLimitReached,
  "rename-refused": () =>
    "If the server does not allow renames, run again with " +
    `--write-without-renaming (or set ${WRITE_WITHOUT_RENAMING_KEY}: true in ` +
    "the connection options).",
  "unread-messages-over-limit": () => UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  "coordination-server-connection-failed": () =>
    COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  "role-taken": () =>
    "Stop any other run of this exchange on this side, and check that your " +
    "connection.role differs from your partner's, one inviter and one " +
    "acceptor, then run again.",
  "coordination-key-refused": () =>
    "Check that connection.server.key is the API key this coordination " +
    "server takes, then run again.",
  "coordination-certificate-unverified": ({ check }) =>
    check === "failed"
      ? `${interceptedTlsStep("this network")}; otherwise ask whoever runs ` +
        "the coordination server to check that its certificate is current " +
        "and issued for connection.server.host, then run again."
      : `${interceptedTlsStep("the proxy")}; otherwise check that this ` +
        "computer can reach connection.server.host on " +
        "connection.server.port. To check whether the certificate is the " +
        "cause, run with NODE_USE_ENV_PROXY=0, which connects without the " +
        "proxy.",
  "partner-left-before-start": () => PARTNER_LEFT_BEFORE_START_REMEDY,
  "partner-connection-closed": () => PARTNER_CONNECTION_CLOSED_REMEDY,
  "no-direct-connection": noDirectConnection,
  "turn-key-refused": ({ provider, status }) =>
    status === 404
      ? "Check that the turn entry's key_id names a TURN key in your " +
        `${TURN_PROVIDER_NAMES[provider]} account, then run the exchange again.`
      : "Check that the turn entry's api_token, or the file it names, holds " +
        "the API token of the TURN key its key_id names, then run the " +
        "exchange again.",
  "turn-credential-not-minted": turnCredentialNotMintedRemedy,
  "relay-key-refused": ({ state, relaySource }) =>
    relaySource === "invitation" && state !== "other-key-after-rotation"
      ? INVITATION_RELAY_KEY_REFUSED_REMEDIES[state]
      : RELAY_KEY_REFUSED_REMEDIES[state],
  "relay-proof-expired": relayProofExpiredRemedy,
  "relay-connection-failed": (cause) => {
    const relayTakesNoMessage =
      cause.failure === "refused-message" ||
      cause.failure === "unexpected-message";
    if (relayTakesNoMessage && cause.relaySource === "invitation")
      return INVITATION_RELAY_SETTING_REMEDY;
    if (relayTakesNoMessage && cause.relaySource === "own")
      return (
        "Check that connection.websocket_relay names an Alcove WebSocket " +
        "relay, then run the exchange again."
      );
    if (cause.failure === "no-connection" && cause.relaySource === "own")
      return (
        "Check that this device can reach the relay and that " +
        "connection.websocket_relay names its address and path, then run " +
        "the exchange again."
      );
    return relayConnectionFailedRemedy(cause);
  },
  "partner-channel-not-reliable": () => PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  "sftp-host-key-not-pinned": hostKeyNotPinned,
  "sftp-host-key-not-trusted": () => SFTP_HOST_KEY_NOT_TRUSTED_REMEDY,
  "sftp-host-key-not-read": (_cause, { sftpSettings }) =>
    `Run the command again (${HOST_KEY_PROBE_DIALS_ONCE}), and if the ` +
    "server is slow to answer, raise the connect timeout with " +
    "--connection-timeout" +
    (sftpSettings === "command-line"
      ? "."
      : " or connection.options.server_connect_timeout_ms."),
  "sftp-host-key-changed": hostKeyChangedStep,
  "sftp-server-not-ssh": ({ answer }) => SFTP_SERVER_NOT_SSH_REMEDIES[answer],
  "sftp-connections-refused": () => SFTP_CONNECTIONS_REFUSED_REMEDY,
  "sftp-sessions-cut-off": () => SFTP_SESSIONS_CUT_OFF_REMEDY,
  "sftp-server-unreachable": serverUnreachableStep,
  "sftp-sign-in-refused": signInStep,
  "sftp-sign-in-unfinished": signInStep,
  "sftp-folder-missing": sftpFolderMissingStep,
  "sftp-key-exchange-unsupported": ({ missing }) =>
    "Ask the server's administrator to enable an ECDH or Diffie-Hellman " +
    "group exchange, or run Alcove on a computer that provides " +
    `${sshKeyExchangePrimitiveNames(missing)}.`,
  // Raised only by the browser's SFTP transport: this CLI's connect timeout
  // is `sftp-server-unreachable`.
  "sftp-connect-timed-out": undefined,
  "sftp-lock-file-not-created": () => SFTP_LOCK_FILE_NOT_CREATED_REMEDY,
  "exchange-file-not-regular": () =>
    "Remove it from the exchange folder, then run again.",
  "file-handling-mismatch": fileHandlingMismatchStep,
  "result-not-delivered": ({ failure }) =>
    "The exchange itself completed, so re-running conducts a second one: " +
    `fix the receiving command to ${RECEIVING_COMMAND_FIXES[failure]}, and ` +
    "write the result to a path instead of a pipe if it cannot.",
  "result-file-not-written": ({ path: folder }) =>
    "The linkage completed and your partner has their part, so do not run " +
    "this exchange again: a second run would send your data for an exchange " +
    "that already happened. " +
    `Make ${shownPath(folder)} a folder this run's account can write to, with ` +
    "free disk space, before your next exchange. This run's results were not " +
    "kept. If you need them, agree on a new exchange with your partner, which " +
    "sends your data again.",
  "terms-change-not-taken": termsChangeNotTaken,
  "payload-columns-declined": ({ configuration }) =>
    configuration === "not-written"
      ? "Ask your partner about the columns."
      : `${ASKED_AGAIN_STEP} your partner about the columns.`,
  "payload-columns-not-recorded": () =>
    "Make the configuration file writable and run again, or list the " +
    "columns you expect under linkage_terms.payload.receive yourself.",
  "memory-shortfall": memoryShortfall,
  "matching-column-blank": matchingColumnBlank,
  "final-message-unconfirmed": () => FINAL_MESSAGE_UNCONFIRMED_REMEDY,
};

/**
 * The CLI's remedy sentence for `cause` on a run described by `context`, or
 * `undefined` for a kind {@link CLI_FAILURE_REMEDIES} binds to none.
 */
export function remedyForCause(
  cause: FailureCause,
  context: RemedyContext = DEFAULT_CONTEXT,
): string | undefined {
  const remedy = CLI_FAILURE_REMEDIES[cause.kind] as
    ((c: FailureCause, ctx: RemedyContext) => string | undefined) | undefined;
  return remedy?.(cause, context);
}

/**
 * The part of {@link RemedyContext} {@link markRemedyContext} records; each
 * other field has a mark of its own.
 */
export type RunRemedyContext = Partial<
  Pick<
    RemedyContext,
    | "arrivalWait"
    | "invitationWaitEnd"
    | "invitationExpired"
    | "acceptingInvitation"
    | "retainFiles"
    | "sftpSettings"
    | "settingOptions"
    | "keptHostKeyPin"
    | "blankColumnsAllowedIn"
    | "fromKeyFile"
    | "accepting"
    | "keyStoreKind"
    | "noConfiguration"
    | "expiredInStore"
  >
>;

const REMEDY_CONTEXT = annotationKey<RunRemedyContext>("run's remedy context");

// The kinds whose remedy reads a field of RunRemedyContext.
const KINDS_READING_RUN_CONTEXT: ReadonlySet<FailureCauseKind> = new Set([
  "partner-never-arrived",
  "no-direct-connection",
  "shared-secret-unusable",
  "sftp-server-unreachable",
  "sftp-sign-in-refused",
  "sftp-sign-in-unfinished",
  "sftp-host-key-not-pinned",
  "sftp-host-key-not-read",
  "sftp-host-key-changed",
  "sftp-folder-missing",
  "file-handling-mismatch",
  "matching-column-blank",
  "shared-name-at-entry",
  "other-run-files-at-entry",
]);

/**
 * Record on `err` what its remedy needs to know of the run, so the command
 * boundary that renders it names the step for that run. The context replaces
 * any recorded before. An error whose remedy reads none of it, and one that is
 * not an object, is returned unchanged.
 */
export function markRemedyContext<E>(err: E, context: RunRemedyContext): E {
  if (typeof err !== "object" || err === null) return err;
  const kind = failureCauseOf(err)?.kind;
  if (kind !== undefined && KINDS_READING_RUN_CONTEXT.has(kind))
    annotate(err, REMEDY_CONTEXT, context);
  return err;
}

const SIGNING_KEY_ARGUMENT = annotationKey<string>(
  "flag selecting the run's signing key",
);

/**
 * Record on `err` the flag `keyArgument` that selects the key the run signs
 * with, empty where the command needs none, so the remedy for a partner that
 * pinned another of this party's keys prints this one's fingerprint
 * ({@link RemedyContext.ownKeyArgument}). An error that is not an object is
 * returned unchanged.
 */
export function markSigningKey<E>(err: E, keyArgument: string): E {
  if (keyArgument !== "" && typeof err === "object" && err !== null)
    annotate(err, SIGNING_KEY_ARGUMENT, keyArgument);
  return err;
}

const INACTIVITY_LIMIT_RUN = annotationKey<InactivityLimitRun>(
  "where the run's inactivity limit came from",
);

/**
 * Record on `err` the run's channel and where its inactivity limit came from
 * ({@link RemedyContext.inactivityRun}). An error that is not an object is
 * returned unchanged.
 */
export function markInactivityLimitRun<E>(err: E, run: InactivityLimitRun): E {
  if (typeof err === "object" && err !== null)
    annotate(err, INACTIVITY_LIMIT_RUN, run);
  return err;
}

/**
 * This party's own paths, and the commands that name one, as the remedy for
 * `cause` shows them, and the example path a missing drive's step ends with.
 * Only for a remedy of fixed text and such values: one that also names a
 * column, a host or a proxy, which a partner or a server can have chosen, has
 * none.
 */
function ownPathsInRemedy(
  cause: FailureCause,
  { termsApplyCommand, ownKeyArgument }: RemedyContext,
): string[] {
  switch (cause.kind) {
    case "key-file-unusable":
      return cause.problem === "unreadable"
        ? [
            shownPath(
              cause.accessRefused === true
                ? cause.path
                : path.dirname(cause.path),
            ),
          ]
        : [networkPathExample("file")];
    case "folder-missing":
      return [networkPathExample("folder")];
    case "result-file-not-written":
      return [shownPath(cause.path)];
    case "terms-change-not-taken":
      return termsApplyCommand === undefined ? [] : [termsApplyCommand];
    case "partner-refused-certificate":
      return ownKeyArgument === undefined ? [] : [ownKeyArgument];
    default:
      return [];
  }
}

/** {@link markedFailureRemedy} as plain text. */
export function failureRemedy(err: unknown): string | undefined {
  return markedFailureRemedy(err)?.text;
}

/**
 * The CLI's remedy for the catalog cause `err` holds anywhere in its cause
 * chain, with this party's own paths marked, else `undefined`: also for a
 * tagged kind with no row here, since a cause read off an error's tag is typed
 * rather than checked, and for a key file refused by a command whose message
 * states its own step for it. A remedy {@link markRemedyForRun} recorded takes
 * its place, unmarked: it can name a file another party chose.
 */
export function markedFailureRemedy(
  err: unknown,
): MessageWithOperatorText | undefined {
  const forRun = annotationOf(err, REMEDY_FOR_RUN);
  if (forRun !== undefined) return messageWithOperatorText`${forRun}`;
  const cause = failureCauseOf(err);
  if (cause?.kind === "key-file-unusable" && statesItsOwnNextStep(err))
    return undefined;
  if (cause === undefined || !Object.hasOwn(CLI_FAILURE_REMEDIES, cause.kind))
    return undefined;
  const context: RemedyContext = {
    ...DEFAULT_CONTEXT,
    ...annotationOf(err, REMEDY_CONTEXT),
    hostKeyTrustForRunOnly:
      annotationOf(err, HOST_KEY_TRUST_FOR_RUN_ONLY) === true,
    termsApplyCommand: annotationOf(err, TERMS_APPLY_COMMAND),
    columnsNotSent: annotationOf(err, COLUMNS_NOT_SENT),
    ownKeyArgument: annotationOf(err, SIGNING_KEY_ARGUMENT),
    folderSource: folderSourceOf(err),
    inactivityRun: annotationOf(err, INACTIVITY_LIMIT_RUN),
  };
  const remedy = remedyForCause(cause, context);
  return remedy === undefined
    ? undefined
    : markOwnValues(remedy, ownPathsInRemedy(cause, context));
}

// Kinds whose remedy answers terms this run did not take, the memory it
// lacked, a wait or rename a setting changes, the folder the results file
// could not be written in, or a host key to confirm before another run, which
// an online setup's step for what it saved does not address, so that step
// follows the remedy rather than taking its place.
const KINDS_REMEDIED_ABOVE_SETUP_STEP: ReadonlySet<FailureCauseKind> = new Set([
  "terms-change-not-taken",
  "payload-columns-declined",
  "memory-shortfall",
  "inactivity-limit-reached",
  "rename-refused",
  "result-file-not-written",
  "sftp-host-key-changed",
]);

/**
 * The catalog remedy shown above an online setup's step for what it saved
 * ({@link keyFileSavedConfigNotWrittenRemedy}) for the cause `err` holds,
 * else `undefined`.
 */
export function remedyAboveSetupStep(
  err: unknown,
): MessageWithOperatorText | undefined {
  const cause = failureCauseOf(err);
  return cause !== undefined && KINDS_REMEDIED_ABOVE_SETUP_STEP.has(cause.kind)
    ? markedFailureRemedy(err)
    : undefined;
}

/** The partner file a run met as the youngest of several. */
export interface YoungestPartnerFile {
  readonly name: string;
  readonly count: number;
}

// The causes that end a run before it verified its partner.
const KINDS_BEFORE_VERIFIED: ReadonlySet<FailureCauseKind> = new Set([
  "partner-never-arrived",
  "key-exchange-timed-out",
  "partner-not-verified",
]);

/**
 * The step for a run that met `met` and ended on `err` before it verified its
 * partner, in place of every other step for that failure; `undefined` for any
 * other ending, and for a peer timeout that reports a shared name, whose step
 * stays. The bounded window's refusal and the refusal of the met file's id
 * state the same step in their own messages.
 */
export function metYoungestOfSeveralStep(
  met: YoungestPartnerFile | undefined,
  err: unknown,
): string | undefined {
  const cause = failureCauseOf(err);
  if (cause?.kind === "partner-never-arrived" && cause.sharedName === true)
    return undefined;
  return met === undefined ||
    cause === undefined ||
    !KINDS_BEFORE_VERIFIED.has(cause.kind)
    ? undefined
    : metYoungestPartnerFileStep({
        shownName: redactAndSanitizeForDisplay(met.name),
        count: met.count,
      });
}

const REMEDY_FOR_RUN = annotationKey<string>("remedy for this run alone");

/**
 * Record on `err` the display-safe `remedy` {@link failureRemedy} states for it
 * in place of its cause's. An error that is not an object is returned
 * unchanged.
 */
export function markRemedyForRun<E>(err: E, remedy: string): E {
  if (typeof err === "object" && err !== null)
    annotate(err, REMEDY_FOR_RUN, remedy);
  return err;
}

const TERMS_APPLY_COMMAND = annotationKey<string>(
  "terms apply command for the proposal",
);

/**
 * Record on `err` the display-safe `alcove terms apply` command line that
 * applies the partner's terms the run wrote beside its configuration
 * ({@link RemedyContext.termsApplyCommand}).
 */
export function markTermsApplyCommand<E extends object>(
  err: E,
  command: string,
): E {
  return annotate(err, TERMS_APPLY_COMMAND, command);
}

/**
 * How many columns this party asked for the partner does not send, and whether
 * that is all this party's run refuses the partner's terms over.
 */
export interface ColumnsNotSent {
  count: number;
  onlyDifference: boolean;
}

const COLUMNS_NOT_SENT = annotationKey<ColumnsNotSent>(
  "columns the partner does not send on a first run",
);

/**
 * Record on `err`, a first run's refusal of the partner's terms, the columns
 * this party asked for that the partner does not send
 * ({@link RemedyContext.columnsNotSent}). Only the count is kept: the names are
 * the partner's to show in the terms display, not in the remedy.
 */
export function markColumnsNotSent<E extends object>(
  err: E,
  columns: ColumnsNotSent,
): E {
  return annotate(err, COLUMNS_NOT_SENT, columns);
}

const HOST_KEY_TRUST_FOR_RUN_ONLY = annotationKey<true>(
  "host key trusted for this run only",
);

/**
 * Record on `err` that the run would trust an SFTP server's key for itself
 * only ({@link RemedyContext.hostKeyTrustForRunOnly}), so the remedy for a
 * key no one could confirm names no configuration to pin it in.
 */
export function markHostKeyTrustForRunOnly<E extends object>(err: E): E {
  return annotate(err, HOST_KEY_TRUST_FOR_RUN_ONLY, true);
}

/**
 * The configuration an online `alcove invite` or `alcove accept` sets up: its
 * path, whether the run keeps one already there (an accept that reconciled
 * it) rather than writing its own, and whether the run accepts an invitation
 * rather than making one.
 */
export interface OnlineSetupConfiguration {
  readonly configPath: string;
  readonly kept: boolean;
  readonly accepting: boolean;
}

/** `message` as a log line shows it. */
function shownText(message: MessageWithOperatorText): string {
  return message.spans
    .map((span) =>
      span.operatorSupplied ? shownOperatorText(span.text) : span.text,
    )
    .join("");
}

/**
 * What happened where a file appeared at the configuration path after the
 * conflict check.
 */
function configAppearedLateClause(configPath: string): MessageWithOperatorText {
  return messageWithOperatorText`a file appeared at ${operatorSuppliedText(configPath)} after the initial conflict check, so the configuration was not written`;
}

/** {@link configAppearedLateClause} as a log line shows it. */
export function configAppearedLateClauseShown(configPath: string): string {
  return shownText(configAppearedLateClause(configPath));
}

/**
 * The step for an online setup whose configuration step found a file at its
 * configuration path that appeared after the conflict check, on a run that
 * stopped before its exchange completed and can be retried
 * ({@link keyFileSavedConfigNotWrittenRemedy}); after completion,
 * {@link configAppearedLateAfterExchangeStep} takes its place.
 */
export function configAppearedLateStep(configPath: string): string {
  const config = shownPath(configPath);
  return (
    `Move the file at ${config} elsewhere, then recreate ${config} to match ` +
    "your connection and linkage settings and run 'alcove exchange'."
  );
}

const CONFIG_APPEARED_LATE = annotationKey<true>(
  "a file appeared at the configuration path",
);

/**
 * The configuration step's refusal of a file that appeared at `configPath`
 * after the conflict check. It states no step, since the run goes on: the step
 * depends on how the run ends.
 */
export function configAppearedLateRefusal(configPath: string): UsageError {
  const message = messageWithOperatorText`${configAppearedLateClause(
    configPath,
  )}. The rotated key was saved.`;
  return annotate(operatorUsageError(message), CONFIG_APPEARED_LATE, true);
}

/** Whether `err` is a {@link configAppearedLateRefusal}. */
export function isConfigAppearedLate(err: unknown): boolean {
  return annotationOf(err, CONFIG_APPEARED_LATE) === true;
}

const CONFIG_LEFT_WITHOUT_KEY = annotationKey<string>(
  "configuration left without its key",
);

/**
 * Mark `err`, the failed key write after a new configuration at `configPath`,
 * as having left that configuration on disk because removing it failed too.
 */
export function markConfigLeftWithoutKey<E extends object>(
  err: E,
  configPath: string,
): E {
  return annotate(err, CONFIG_LEFT_WITHOUT_KEY, configPath);
}

/**
 * The configuration path {@link markConfigLeftWithoutKey} recorded on `err` or
 * a link of its cause chain, else `undefined`.
 */
export function configLeftWithoutKeyOf(err: unknown): string | undefined {
  return annotationOf(err, CONFIG_LEFT_WITHOUT_KEY);
}

/** The step for a configuration a failed key write left on disk. */
export function configLeftWithoutKeyStep(configPath: string): string {
  const config = shownPath(configPath);
  return (
    `The configuration ${config} was left on disk with no key, because ` +
    "removing it failed. Remove it before you run this command again."
  );
}

/** Where an online setup that saved its rotated key has its two files. */
interface OnlineSetupFiles {
  readonly configPath: string;
  /** The key file's path, or the location of a store of another kind. */
  readonly keyPath: string;
  /** The store the key was saved in; the key file when absent. */
  readonly keyStoreKind?: KeyStoreKind;
}

/**
 * An online invite or accept that saved its rotated key and ended with its
 * configuration step not completed:
 * - `configuration-not-written`: it has no configuration, because the step
 *   failed (`writeFailed`) or the run ended before it.
 * - `configuration-appeared-late`: the step refused a file that appeared at
 *   the configuration path ({@link isConfigAppearedLate}).
 *   `retryCannotReconnect` marks a run that failed with the two sides holding
 *   different secrets.
 * - `configuration-kept`: it has the configuration that was there before it,
 *   which the step did not refresh.
 */
export type KeyFileSavedConfigNotWritten = OnlineSetupFiles &
  (
    | {
        readonly state: "configuration-not-written";
        readonly writeFailed: boolean;
      }
    | {
        readonly state: "configuration-appeared-late";
        readonly retryCannotReconnect: boolean;
      }
    | { readonly state: "configuration-kept" }
  );

/**
 * What an online invite or accept left when it ended:
 * - `key-not-saved`: no rotated key; `kept` is whether a configuration was
 *   there before it.
 * - one of {@link KeyFileSavedConfigNotWritten}.
 * - `configuration-in-place`: the rotated key and a configuration, written or
 *   kept.
 * - `partner-ended`: the same, on a run the partner's abort ended; `accepting`
 *   is {@link OnlineSetupConfiguration.accepting}.
 */
export type OnlineSetupState =
  | { readonly state: "key-not-saved"; readonly kept: boolean }
  | KeyFileSavedConfigNotWritten
  | (OnlineSetupFiles &
      (
        | { readonly state: "configuration-in-place" }
        | { readonly state: "partner-ended"; readonly accepting: boolean }
      ));

/** Whether `setup` saved its key and did not complete its configuration step. */
export function configurationStepIncomplete(
  setup: OnlineSetupState,
): setup is KeyFileSavedConfigNotWritten {
  return (
    setup.state === "configuration-not-written" ||
    setup.state === "configuration-appeared-late" ||
    setup.state === "configuration-kept"
  );
}

/**
 * The warning for a host key the SFTP server presented and this side refused,
 * on a run that ends on something else: a completed exchange, a signal, or a
 * failure reported before the refusal.
 */
export function hostKeyRefusedWarning(refusal: unknown): string {
  const cause = failureCauseOf(refusal);
  const happened =
    cause === undefined
      ? "The SFTP server presented a host key this run could not check, so " +
        "it ended without connecting to that server again."
      : failureCauseSentence(cause);
  return (
    `${happened} Confirm that key with the server's administrator before the ` +
    "next run."
  );
}

/**
 * How a run ended: on a failure, whose message or fixed next step states a step
 * of its own or not, or on a signal. `authenticationFailed` marks a failure
 * that began the key exchange and failed to authenticate (exit 77), and never a
 * refused host key, which exits 77 too.
 * `exchangeComplete` marks a run whose exchange had completed, which no step
 * tells the person to retry or start over.
 */
export type RunEnding = (
  | {
      readonly kind: "failed";
      readonly errorStatesItsStep: boolean;
      readonly authenticationFailed?: boolean;
      /** The partner check is what failed, not another security check. */
      readonly partnerNotVerified?: boolean;
      /** An abort that states nothing ended the key exchange over SFTP, on any
       * run but an online invite: a partner that starts again sends one
       * (`partnerStoppedKeyExchange`). */
      readonly partnerStoppedKeyExchange?: boolean;
      /** The run refused an unencrypted message after its key exchange over
       * SFTP, as a partner that starts again leaves one, and what it holds can
       * run again (`unencryptedMessageRefused`). */
      readonly unencryptedMessageRefused?: boolean;
      /** The SFTP server presented a host key this side refused. The failure's
       * own step says what to do about the server. */
      readonly hostKeyRefused?: boolean;
    }
  | { readonly kind: "interrupted" }
) & { readonly exchangeComplete?: boolean };

/** That the saved key stays in use, as a clause the caller leads into. */
function keepKeyClause(
  state: Pick<OnlineSetupFiles, "keyPath" | "keyStoreKind">,
): string {
  const key = shownPath(state.keyPath);
  return `${keyStoreWords(state.keyStoreKind).kept(key)} and do not re-invite`;
}

/** Recreating the configuration ahead of the next run. */
function recreateBeforeNextRunClause(configPath: string): string {
  const config = shownPath(configPath);
  return (
    `recreate ${config} to match your connection and linkage settings ` +
    "before you run 'alcove exchange' again."
  );
}

/**
 * What to do about the configuration a completed exchange did not write, as a
 * clause the caller leads into.
 */
export function recreateConfigurationClause(
  state: Pick<OnlineSetupFiles, "configPath" | "keyPath" | "keyStoreKind">,
): string {
  return `${keepKeyClause(state)}; ${recreateBeforeNextRunClause(state.configPath)}`;
}

/**
 * {@link configAppearedLateStep} once the exchange has completed: the key is
 * kept, and the configuration is recreated ahead of a further run.
 */
export function configAppearedLateAfterExchangeStep(
  state: Pick<OnlineSetupFiles, "configPath" | "keyPath" | "keyStoreKind">,
): string {
  const config = shownPath(state.configPath);
  return (
    `The exchange completed, so ${keepKeyClause(state)}. Move the file at ` +
    `${config} elsewhere, then ${recreateBeforeNextRunClause(state.configPath)}`
  );
}

/** What a later run uses where the key and a configuration are both saved. */
function laterRunLine(
  state: Pick<OnlineSetupFiles, "configPath" | "keyPath" | "keyStoreKind">,
): string {
  return `the ${filesInPlace(state)}, so a later run of this exchange uses 'alcove exchange'.`;
}

/** The sentence part saying where a setup's configuration and key are. */
function filesInPlace(
  state: Pick<OnlineSetupFiles, "configPath" | "keyPath" | "keyStoreKind">,
): string {
  const location = shownPath(state.keyPath);
  const config = shownPath(state.configPath);
  const { place, savedWithConfiguration } = keyStoreWords(state.keyStoreKind);
  return `configuration at ${config} and the rotated key ${place} ${location} ${savedWithConfiguration}`;
}

/**
 * What a setup whose Vault secret holds a key needs before it starts again with
 * no configuration: the Vault flags refuse such a secret, and the run's own
 * Vault policy may allow neither a delete nor another secret.
 */
const VAULT_SECRET_WITH_NO_KEY_CLAUSE =
  `change --vault-path to ${VAULT_SECRET_FOR_NEW_KEY}, or have this ` +
  "secret's current version deleted in Vault";

/**
 * The step for `state` on a run that ended as `ending`. With no configuration
 * on disk, the online commands refuse the key left behind, so a key file is
 * deleted, and a Vault secret replaced or its version deleted
 * ({@link VAULT_SECRET_WITH_NO_KEY_CLAUSE}), before a new invitation; with a
 * kept one, `alcove exchange` runs from both files, and stops at the terms on a
 * partner whose deduplicate differs from the acceptance record this run did not
 * refresh, printing the `alcove terms apply` command that takes the new value
 * on. A failure that states its own step keeps it, and gets only the key file's
 * part. Where a file appeared at the configuration path, the step is
 * {@link configAppearedLateStep}, or, where a retry cannot reconnect the two
 * sides, to delete the key and move that file before starting again.
 *
 * Where the exchange had completed, a setup with no configuration says to keep
 * the key and recreate it ({@link recreateConfigurationClause}, or {@link
 * configAppearedLateAfterExchangeStep} with a file at its path), and one with a
 * kept configuration says what a later run uses.
 *
 * `partnerUnsigned` marks an acceptance stopped because the partner does not
 * sign: the kept branch then says only to have the partner sign or set
 * signing.mode to "none", run `alcove exchange` again, and accept a new
 * invitation if the partner starts over.
 */
export function keyFileSavedConfigNotWrittenRemedy(
  state: KeyFileSavedConfigNotWritten,
  ending: RunEnding,
  options: { readonly partnerUnsigned?: boolean } = {},
): string {
  const key = shownPath(state.keyPath);
  const config = shownPath(state.configPath);
  const stopped = ending.kind === "interrupted" ? "was interrupted" : "stopped";
  const errorStep = ending.kind === "failed" && ending.errorStatesItsStep;
  const kind = state.keyStoreKind ?? "file";
  const saved = keyStoreWords(kind).saved(key);
  if (state.state === "configuration-appeared-late") {
    const happened = `${saved}, but ${configAppearedLateClauseShown(state.configPath)}, and then the run ${stopped}.`;
    if (ending.exchangeComplete === true)
      return `${happened} ${configAppearedLateAfterExchangeStep(state)}`;
    if (!state.retryCannotReconnect)
      return `${happened} ${configAppearedLateStep(state.configPath)}`;
    return kind === "file"
      ? `${happened} Before you start again, delete ${key} and move the file at ${config} elsewhere.`
      : `${happened} Before you start again, move the file at ${config} elsewhere, and ${VAULT_SECRET_WITH_NO_KEY_CLAUSE}.`;
  }
  if (state.state === "configuration-not-written") {
    const happened = state.writeFailed
      ? `${saved}, but writing the configuration ${config} failed (logged above), and then the run ${stopped}.`
      : `${saved}, but the run ${stopped} before it wrote the configuration ${config}.`;
    if (ending.exchangeComplete === true)
      return `${happened} The exchange completed, so ${recreateConfigurationClause(state)}`;
    const deleteKey =
      kind === "file"
        ? `Delete ${key} before you start again.`
        : `Before you start again, ${VAULT_SECRET_WITH_NO_KEY_CLAUSE}.`;
    return errorStep
      ? `${happened} ${deleteKey}`
      : `${happened} ${deleteKey} ${newSetupRemedy(kind)}${
          kind === "file"
            ? ""
            : " If you change --vault-path, give the new one there too."
        }`;
  }
  if (ending.exchangeComplete === true) return laterRunLine(state);
  const happened = `${saved} and the configuration ${config} kept before the run ${stopped}.`;
  if (errorStep)
    return `${happened} If you accept a new invitation, 'alcove accept' replaces ${key} in place.`;
  if (options.partnerUnsigned === true)
    return (
      `${happened} Ask your partner to sign receipts, or set ` +
      `signing.mode to "none" in ${config}. Then run 'alcove exchange' ` +
      "again. If your partner starts over, accept their new invitation " +
      "with 'alcove accept'."
    );
  return (
    `${happened} Run 'alcove exchange' again. If it stops because your ` +
    `partner's deduplicate differs from the one ${config} records, run ` +
    "the 'alcove terms apply' command it prints, then 'alcove exchange' again. " +
    "If it fails to authenticate or never meets your partner, ask your " +
    "partner for a new invitation and accept it with 'alcove accept', " +
    `which replaces ${key} in place.`
  );
}

/**
 * The line for an online setup that ended with its configuration and rotated
 * key both in place. A completed exchange, and a failure that states its own
 * step or that a retry cannot cure, get no retry, only what a later run uses.
 *
 * Where the partner's abort ended the run, the line states both ways on. A
 * check that refuses on one side only (the acceptor's deduplicate check, the
 * receiving side's payload-fill confirmation) leaves the partner a key file
 * and no configuration to retry from, and the partner's run states which step
 * it needs.
 */
function configurationInPlaceStep(
  state: Exclude<
    OnlineSetupState,
    { state: "key-not-saved" } | KeyFileSavedConfigNotWritten
  >,
  ending: RunEnding,
): string {
  if (ending.exchangeComplete === true) return laterRunLine(state);
  const location = shownPath(state.keyPath);
  const config = shownPath(state.configPath);
  const place = `${keyStoreWords(state.keyStoreKind).place} ${location}`;
  const both = filesInPlace(state);
  if (state.state === "partner-ended") {
    const startOver = state.accepting
      ? `run 'alcove accept' on the new invitation your partner sends, ` +
        `which replaces the key ${place} in place`
      : `${
          (state.keyStoreKind ?? "file") === "file"
            ? `delete ${location}`
            : shownText(vaultSecretForNewKeyStep(state.configPath))
        }, then run 'alcove invite' without a URL to make a new invitation ` +
        `from ${config}`;
    return (
      `Your partner ended the exchange after the terms were exchanged. The ` +
      `${both}. If your partner's run says to start again from a new ` +
      `invitation, ${startOver}. Otherwise, retry with 'alcove exchange'.`
    );
  }
  if (ending.kind === "failed" && ending.unencryptedMessageRefused === true)
    return (
      `${UNENCRYPTED_MESSAGE_SEEN} The ${both}. Run 'alcove exchange'. If ` +
      "that run fails too, start again from a new invitation."
    );
  return ending.kind === "failed" && ending.errorStatesItsStep
    ? laterRunLine(state)
    : `the ${both}; retry with 'alcove exchange' to recover without re-inviting.`;
}

/**
 * The step to start again on an online setup whose store holds no key:
 * `alcove exchange --invitation` from a configuration it kept, else the setup
 * command again.
 */
const onlineSetupRemedy = (
  kind: KeyStoreKind,
  configurationKept: boolean,
): string =>
  configurationKept ? newInvitationRemedy(kind, "empty") : newSetupRemedy(kind);

/**
 * The step for an online invite or accept that ended before this side saved
 * its key file, where its partner may have saved the next secret. Both online
 * commands refuse a key file already there, a setup keeping its configuration
 * included, so the run left none to retry with. A Vault run that kept no
 * configuration names {@link newSetupRemedy}.
 */
export function keyFileNotSavedRemedy(
  ending: RunEnding,
  kind: KeyStoreKind = "file",
  configurationKept = true,
): string {
  const stopped = ending.kind === "interrupted" ? "was interrupted" : "stopped";
  const { savedOwnKey } = keyStoreWords(kind);
  const happened = `The run ${stopped} before this side ${savedOwnKey}, and your partner may already have saved the next shared secret.`;
  return ending.kind === "failed" && ending.errorStatesItsStep
    ? `${happened} The next run needs a new invitation.`
    : `${happened} ${onlineSetupRemedy(kind, configurationKept)}`;
}

/**
 * Where a run's rotation left the two parties, read from how far it got in the
 * store order (docs/spec/SHARED_SECRET_ROTATION.md,
 * "The rotation at the terms exchange"):
 * - `unchanged`: neither side can have stored the next secret.
 * - `partner-may-lead`: this side, the responder, holds the secret the run
 *   authenticated with, and the initiator may hold the next one.
 * - `partner-may-lag`: this side, the initiator, stored the next secret, and
 *   the responder may not have.
 * - `both-stored`: both sides hold the next secret.
 */
export type RotationStanding =
  "unchanged" | "partner-may-lead" | "partner-may-lag" | "both-stored";

/** What a run left its key file holding when it ended. */
export interface RunKeyFileState {
  readonly standing: RotationStanding;
  /**
   * What an online `alcove invite` or `alcove accept` left; absent on any
   * other run. Once its key is saved, the step for it replaces every other.
   */
  readonly onlineSetup?: OnlineSetupState;
  /** The store the run keeps its key in, which the line names. */
  readonly keyStoreKind: KeyStoreKind;
}

type AuthenticatingSetup = Pick<OnlineSetupConfiguration, "kept">;

const newSecretStep = (
  kind: KeyStoreKind,
  onlineSetup: AuthenticatingSetup | undefined,
): string =>
  onlineSetup === undefined
    ? newInvitationRemedy(kind, "holds-key")
    : onlineSetupRemedy(kind, onlineSetup.kept);

/** The cause first where the catalog names it, then the step. */
const authenticationFailedStep = (
  kind: KeyStoreKind,
  onlineSetup: AuthenticatingSetup | undefined,
  ending: Extract<RunEnding, { kind: "failed" }>,
): string =>
  ending.partnerStoppedKeyExchange === true
    ? runAgainAfterMessageStep(STOPPED_KEY_EXCHANGE_SEEN, kind, onlineSetup)
    : (ending.partnerNotVerified === true
        ? `${failureCauseSentence({ kind: "partner-not-verified" })} A retry `
        : "Authentication failed, and a retry ") +
      `with this ${keyStoreWords(kind).noun} fails the same way. ` +
      newSecretStep(kind, onlineSetup);

/** What this side saw of an abort that ended its key exchange. */
const STOPPED_KEY_EXCHANGE_SEEN =
  "A message in the exchange folder ended this run before the two sides " +
  "had verified each other, as can happen when your partner starts their " +
  "run again.";

/** What this side saw of an unencrypted message after its key exchange. */
const UNENCRYPTED_MESSAGE_SEEN =
  "This run read a message in the exchange folder that it could not accept, " +
  "as can happen when your partner starts their run again.";

const PARTNER_MAY_HAVE_RESTARTED = annotationKey<true>(
  "partner may have restarted",
);

/** Record on `err` that a message in the exchange folder ended the run, for
 * which the run's own line says to run again. */
export function markPartnerMayHaveRestarted<E extends object>(err: E): E {
  return annotate(err, PARTNER_MAY_HAVE_RESTARTED, true);
}

/** Whether {@link markPartnerMayHaveRestarted} marked `err` or a link of its
 * cause chain. */
export function partnerMayHaveRestarted(err: unknown): boolean {
  return annotationOf(err, PARTNER_MAY_HAVE_RESTARTED) === true;
}

/** What this side saw of a message nothing authenticates, then the step. */
function runAgainAfterMessageStep(
  happened: string,
  kind: KeyStoreKind,
  onlineSetup: AuthenticatingSetup | undefined,
): string {
  const same =
    onlineSetup === undefined
      ? `with the same ${keyStoreWords(kind).noun}`
      : "with the same invitation";
  return (
    `${happened} Run the same command again, ${same}. If that run ends the ` +
    `same way, start over. ${newSecretStep(kind, onlineSetup)}`
  );
}

/**
 * The line stating what `state` leaves the two parties holding on a run that
 * ended as `ending`, or `undefined` where there is nothing to state: a run that
 * rotated nobody leaves the existing secret valid on both sides. The failure
 * site and the signal handler both state it through here. Where the failure
 * states its own step, the line states the secret's state without prescribing
 * one. A completed exchange has a line only for what an online setup saved.
 */
export function keyFileStateStep(
  state: RunKeyFileState,
  ending: RunEnding,
): string | undefined {
  const setup = state.onlineSetup;
  if (setup !== undefined && setup.state !== "key-not-saved")
    return configurationStepIncomplete(setup)
      ? keyFileSavedConfigNotWrittenRemedy(setup, ending)
      : configurationInPlaceStep(setup, ending);
  if (ending.exchangeComplete === true) return undefined;
  const interrupted = ending.kind === "interrupted";
  const retryRuledOut = ending.kind === "failed" && ending.errorStatesItsStep;
  const { noun } = keyStoreWords(state.keyStoreKind);
  const saved =
    "The shared secret was already rotated and saved before " +
    `${interrupted ? "the exchange was interrupted" : "this error"}.`;
  const behind =
    "This side had not saved the next shared secret when " +
    `${interrupted ? "the exchange was interrupted" : "this error occurred"}, ` +
    "and your partner may already have saved it";
  const messageRefused =
    ending.kind === "failed" && ending.unencryptedMessageRefused === true;
  // A partner running again on an invitation holds the secret this run began
  // with, which a run that saved the next one may no longer be able to use.
  if (messageRefused && setup === undefined && state.standing !== "unchanged")
    return (
      `${UNENCRYPTED_MESSAGE_SEEN} ` +
      `${state.standing === "partner-may-lead" ? `${behind}.` : saved} ` +
      `Retry the exchange with the same ${noun}; if authentication fails on ` +
      "retry, ask your partner for a new invitation."
    );
  switch (state.standing) {
    case "unchanged":
      if (messageRefused)
        return runAgainAfterMessageStep(
          UNENCRYPTED_MESSAGE_SEEN,
          state.keyStoreKind,
          setup,
        );
      return ending.kind === "failed" && ending.authenticationFailed === true
        ? authenticationFailedStep(state.keyStoreKind, setup, ending)
        : undefined;
    case "partner-may-lead":
      if (setup !== undefined)
        return keyFileNotSavedRemedy(ending, state.keyStoreKind, setup.kept);
      if (ending.kind === "failed" && ending.hostKeyRefused === true)
        return (
          `${behind}. Once the server's administrator has confirmed its host ` +
          `key, run the exchange again with the existing ${noun}.`
        );
      return retryRuledOut
        ? `${behind}, so the next run may need a new invitation from your ` +
            "partner."
        : `${behind}. Retry the exchange with the existing ${noun}; if ` +
            "authentication fails on retry, ask your partner for a new " +
            "invitation.";
    case "partner-may-lag":
    case "both-stored":
      // No line beneath a step that rules out a retry: a responder's partner
      // stored too, and an initiator does not track the responder's first
      // frame after `proceed`, which shows the responder stored, so a line
      // would name a new invitation a retry may not need.
      if (retryRuledOut) return undefined;
      return state.standing === "partner-may-lag"
        ? `${saved} Retry the exchange with the same ${noun}; if ` +
            "authentication fails on retry, ask your partner for a new " +
            "invitation."
        : `${saved} Your partner saved it too, so retry the exchange with ` +
            `the same ${noun}.`;
  }
}

/**
 * Which write to the key file failed during a run, and so what its failure
 * states:
 * - `rotation-mark`: recording the key exchange as in flight, before it began.
 * - `first-store`: the initiator's save of the next secret, which comes first.
 *   A directory flush that fails after the rename leaves the next secret in
 *   this side's key file beside the secret the run used, which the next run
 *   heals where it can (`beganWithEmptyKeyStore`); the authentication-failure
 *   fallback, and over WebRTC the next run's no-show remedy, cover a state it
 *   cannot.
 * - `responder-store`: the responder's save, where its initiator kept the
 *   secret this run used, so the next run heals.
 * - `responder-store-no-heal`: the responder's save, where it cannot heal.
 * - `partner-store`: the partner's save, which failed after this side saved,
 *   where this side kept the secret this run used.
 * - `partner-store-no-heal`: the same, where the next run cannot heal.
 */
export type KeyFileWriteFailureKind =
  | "rotation-mark"
  | "first-store"
  | "responder-store"
  | "responder-store-no-heal"
  | "partner-store"
  | "partner-store-no-heal";

const PARTNER_STORE_PREAMBLE =
  "Your partner could not save the new shared secret, so the exchange " +
  "stopped. This side had already saved it to ";

const RESPONDER_STORE_PREAMBLE =
  "authentication succeeded and the shared token was rotated, but the " +
  "updated token could not be saved to ";

/** What a write failure's text names the store with. */
interface WriteFailureWords {
  /** The store's noun and the text ahead of its location (keyStoreWords). */
  readonly noun: string;
  readonly lead: string;
  /** The step for the write's cause, starting a sentence. */
  readonly fix: string;
  /**
   * The step to start again with a new invitation ({@link newInvitationRemedy})
   * where the write failed on a store this run may not have written a key to.
   */
  readonly newInvitation: string;
  /** The same step where this side had already saved a key to the store. */
  readonly newInvitationAfterSave: string;
}

// The text ahead of the store's location, and the text after it and after
// the write's own failure where there is one.
const KEY_FILE_WRITE_FAILURES: {
  readonly [K in KeyFileWriteFailureKind]: (words: WriteFailureWords) => {
    readonly preamble: string;
    readonly step: string;
  };
} = {
  "rotation-mark": ({ noun, lead, fix }) => ({
    preamble:
      "the key exchange did not start because it could not be recorded in " +
      lead,
    step:
      ` The shared secret is unchanged, though the ${noun} may still ` +
      `record this attempt; ${fix.charAt(0).toLowerCase()}${fix.slice(1)} ` +
      "and run the exchange again.",
  }),
  "first-store": ({ fix }) => ({
    preamble:
      "authentication succeeded, but the next shared secret could not be " +
      "saved to ",
    step:
      ` Your partner did not save it. ${fix}, then run the same command ` +
      "again; if authentication fails on that run, ask your partner for a " +
      "new invitation.",
  }),
  "responder-store": ({ fix }) => ({
    preamble: RESPONDER_STORE_PREAMBLE,
    step:
      " Your partner saved the new token and kept the one this run used, so " +
      `the next run can use that one. ${fix}, then run the same command ` +
      "again; if authentication fails on that run or it never meets your " +
      "partner, ask your partner for a new invitation.",
  }),
  "responder-store-no-heal": ({ newInvitation }) => ({
    preamble: RESPONDER_STORE_PREAMBLE,
    step: ` Your partner may already hold the rotated token. ${newInvitation}`,
  }),
  "partner-store": ({ newInvitationAfterSave }) => ({
    preamble: PARTNER_STORE_PREAMBLE,
    step:
      ", and kept the secret this run used, so the next run can use that " +
      "one. Run the exchange again once your partner has fixed what stopped " +
      "their save. If authentication then fails, or the run never meets " +
      "your partner, you and your partner hold different secrets. " +
      `${newInvitationAfterSave} See ${OUT_OF_SYNC_TOKENS_DOC_URL} for how.`,
  }),
  "partner-store-no-heal": ({ newInvitationAfterSave }) => ({
    preamble: PARTNER_STORE_PREAMBLE,
    step:
      ", so you and your partner now hold different secrets, and running " +
      `the exchange again cannot reconnect you. ${newInvitationAfterSave} ` +
      `See ${OUT_OF_SYNC_TOKENS_DOC_URL} for how.`,
  }),
};

/**
 * The failure of the `kind` write to `store`: what happened, its location
 * marked as operator-supplied text, the write's own `failure` where there is
 * one, and the step for that failure's cause, marked as stating its own next
 * step so no rotation line prints beneath it.
 */
export function keyFileWriteFailure(
  kind: KeyFileWriteFailureKind,
  store: KeyStore,
  failure?: unknown,
  onlineSetup?: Pick<OnlineSetupConfiguration, "kept">,
): Error {
  const { noun, lead } = keyStoreWords(store.kind);
  const repair = keyFileRepairClause(failure);
  const fix =
    repair === undefined
      ? keyStoreFix(store.kind, failure)
      : sentenceStart(repair);
  const { preamble, step } = KEY_FILE_WRITE_FAILURES[kind]({
    noun,
    lead,
    fix,
    newInvitation:
      onlineSetup !== undefined && !onlineSetup.kept
        ? newSetupRemedy(store.kind)
        : newInvitationRemedy(store.kind),
    newInvitationAfterSave: newInvitationRemedy(store.kind, "holds-key"),
  });
  const reason =
    failure === undefined
      ? undefined
      : (keyStoreFailureOf(failure)?.happened ??
        (failure instanceof Error ? failure.message : String(failure)));
  const after = reason === undefined ? step : `: ${reason}${step}`;
  const message = messageWithOperatorText`${preamble}${operatorSuppliedText(
    store.location,
  )}${after}`;
  const err = markStatesItsOwnNextStep(
    keepOperatorSuppliedText(new Error(message.text), message),
  );
  const cause = failureCauseOf(failure);
  return cause?.kind === "key-file-unusable"
    ? markFailureCause(err, cause)
    : err;
}

/**
 * Guidance for a run that swept the shared folder at entry and then timed out
 * waiting for the partner, the result of both sides sweeping at once. Both
 * sides get the same text and action, so recovery needs no contact. Only a
 * clean delete-mode sweep reaches it, since it says the folder is empty:
 * docs/EXCHANGE_REFERENCE.md#directory-exclusivity.
 */
export const BOTH_SWEPT_GUIDANCE =
  "Both sides appear to have cleared the folder at the same time, removing " +
  "each other's files. The folder should be empty now. Run the exchange " +
  "again on both sides, without --sweep-exchange-files.";

/** What the failure site knows of a failed run for {@link bothSweptStep}. */
export interface SweptRunFacts {
  /** The file-sync run swept the shared folder at entry in delete mode. */
  readonly deleteModeSweep: boolean;
  /**
   * The run then timed out waiting for the partner, at the rendezvous or the
   * key exchange. A sweep that failed part-way raises its own error instead.
   */
  readonly peerWaitTimedOut: boolean;
}

/**
 * The line the failure site logs beside a peer-wait timeout on a run that
 * swept the folder first ({@link BOTH_SWEPT_GUIDANCE}), else `undefined`.
 */
export function bothSweptStep(run: SweptRunFacts): string | undefined {
  return run.deleteModeSweep && run.peerWaitTimedOut
    ? BOTH_SWEPT_GUIDANCE
    : undefined;
}

/** What the failure site knows of a failed run for {@link missingReceiptWarning}. */
export interface SignedRunFacts {
  /** This side configured a signed receipt for the exchange. */
  readonly receiptConfigured: boolean;
  /** The exchange itself completed, so the failure came after it. */
  readonly exchangeComplete: boolean;
  /**
   * The failure is a receipt verification refusal, a security failure its own
   * message reports.
   */
  readonly receiptRefused: boolean;
  /** The failure is this party's own local configuration refusal. */
  readonly localConfigRefused: boolean;
  /** The run is over sftp or filedrop and sets no inactivity timeout. */
  readonly fileSyncAtDefault: boolean;
}

/**
 * The warning the failure site logs for a run that configured a signed receipt
 * and failed before the receipt swap completed with no complaint of its own
 * about the receipt, else `undefined`. A partner presenting no signing
 * certificate is refused at the terms exchange as a receipt verification
 * failure, so what is left is a drop during the swap.
 */
export function missingReceiptWarning(run: SignedRunFacts): string | undefined {
  if (
    !run.receiptConfigured ||
    run.exchangeComplete ||
    run.receiptRefused ||
    run.localConfigRefused
  )
    return undefined;
  return (
    "A signed receipt was configured for this exchange, but no receipt " +
    "reached this side before the exchange ended and the receipt swap " +
    "did not complete. A partner that presents no signing certificate " +
    "is refused earlier, at the authenticated setup step, so check the " +
    "transport and the peer's own logs rather than the partner's " +
    "signing configuration. If the peer was still working when the " +
    `exchange ended, ${raiseInactivityLimit(run.fileSyncAtDefault)}.`
  );
}

const KEY_FILE_SAVED_CONFIG_NOT_WRITTEN =
  annotationKey<KeyFileSavedConfigNotWritten>(
    "key file saved, configuration not written",
  );

const EXCHANGE_COMPLETED = annotationKey<true>("exchange completed");

/**
 * Mark `err` as ending a run whose exchange had completed. An error that is not
 * an object is returned unchanged.
 */
export function markExchangeCompleted<E>(err: E): E {
  if (typeof err === "object" && err !== null)
    annotate(err, EXCHANGE_COMPLETED, true);
  return err;
}

/** Whether {@link markExchangeCompleted} marked `err` or a link of its chain. */
export function isExchangeCompleted(err: unknown): boolean {
  return annotationOf(err, EXCHANGE_COMPLETED) === true;
}

/**
 * Record `state` on `err`, so the command boundary that renders it states
 * {@link keyFileSavedConfigNotWrittenRemedy}. An error that is not an object is
 * returned unchanged.
 */
export function markKeyFileSavedConfigNotWritten<E>(
  err: E,
  state: KeyFileSavedConfigNotWritten,
): E {
  if (typeof err === "object" && err !== null)
    annotate(err, KEY_FILE_SAVED_CONFIG_NOT_WRITTEN, state);
  return err;
}

/**
 * What {@link markKeyFileSavedConfigNotWritten} recorded on `err` or the nearest
 * link of its cause chain, else `undefined`.
 */
export function keyFileSavedConfigNotWrittenOf(
  err: unknown,
): KeyFileSavedConfigNotWritten | undefined {
  return annotationOf(err, KEY_FILE_SAVED_CONFIG_NOT_WRITTEN);
}
