/**
 * The pure model behind the managed re-run's launch surface: classifies a launch
 * outcome into the state the surface shows -- title, message, and recovery
 * affordance. No React, no I/O.
 *
 * The benign states ({@link benignRerunOutcome}) read from the launch error
 * directly; the RECORDED tiers ({@link deriveManagedFailureTier}) derive from
 * the record's own bookkeeping. No tier's copy echoes a partner-influenced
 * value except the record's own local `expires`.
 */

import {
  ONE_FOLDER_AGAINST_TWO,
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import {
  OtherRunFilesAtEntryError,
  RoundCapacityError,
  UnfinishedHelloAtEntryError,
  causeChainSome,
  isSetTooLargeError,
} from "@alcove/errors/errors";
import {
  classifyFailure,
  isPartnerStopAtMatchingStart,
  isShardStalled,
  isTrustBoundaryFailure,
  olderVersionOf,
} from "@alcove/connection/failureClass";
import { TermsChangeRefusedError } from "@alcove/exchange/protocolSetup";
import { divergentPartnerCertificate } from "@alcove/exchange/signingChecks";
import { isSpreadsheetFileError } from "@alcove/csv/spreadsheetFile";
import { partnerCertificateCondition } from "@alcove/signing/signingIdentity";
import { partnerDidNotAnswerAtRelay } from "@alcove/relay/relayFallback";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  BrowserSshAuthenticationRefusedError,
  BrowserSshPasswordNotOfferedError,
  BrowserSshSignInFailedError,
  BrowserSshSignInUnfinishedError,
  RSA_SHA512_CHECK,
  serverExcessErrorIn,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  CHANGE_SAVED_SERVER_REMEDY,
  RAN_ELSEWHERE_IMPORT_REMEDY,
  TERMS_MAY_BE_DISCLOSED,
  earlierAttemptFileCopy,
  otherRunFilesCopy,
  partnerFileTooOldCopy,
  partnerProtocolRefusalCopy,
  partnerStoppedRespondingCopy,
} from "@psi/managed/managedFailureCopy";
import {
  ManagedExchangeExpiredError,
  ManagedInputError,
  ManagedPartnerDataUnusableError,
  ManagedRelayRegistrationError,
  RotationPersistError,
  benignRerunOutcome,
  changedServerKeyOf,
} from "@psi/managed/managedRun";
import {
  ManagedInputFileMissingError,
  ManagedInputFileTooLargeError,
} from "@psi/managed/managedInputGuard";
import {
  ManagedSftpAccountChangedError,
  browserSftpSignInFailure,
} from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import {
  ProviderTurnMintError,
  turnKeyFailureOf,
  turnKeyFailureText,
} from "@psi/transport/providerTurn";
import {
  changedServerKeyText,
  exchangeFoldersSentence,
  expiredText,
  fileHandlingMismatchText,
  managedFailureGroup,
  managedFailureNotice,
  managedFailureText,
  matchingColumnBlankText,
  noDirectConnectionText,
  noShowFromARun,
  oversizedInputText,
  partnerDataUnusableText,
  partnerRefusedCertificateText,
  recordedRelayStep,
  refusedPartnerCertificateText,
  sentence,
  sharedNameText,
  signingIdentityMissingText,
  spreadsheetInputText,
  statesNothingSent,
  storageText,
  termsShortfallText,
  transportText,
} from "@psi/managed/managedFailureNotice";
import {
  deriveManagedFailureTier,
  importedSinceLastSuccess,
  partnerStorageReach,
  rotationInFlightUnansweredAtLaunch,
  storageReach,
} from "@psi/managed/managedFailureTiers";
import { HandlePermissionError } from "@psi/managed/managedInputHandle";
import { ManagedSignalingEndpointRefusedError } from "@psi/managed/managedRendezvous";
import { ManagedSigningIdentityMissingError } from "@psi/managed/managedSigningIdentity";
import { blankColumnsStoppedOver } from "@psi/blankColumns";
import { canReinviteFromRecord } from "@psi/managed/managedReinvite";
import { dateTimeLabel } from "@psi/formatting";
import { failedWithDefaultRelayOff } from "@psi/transport/iceGathering";
import { meetingPointFromSecret } from "@psi/managed/managedMeetingPoint";
import { recordedPartnerCertificateTrust } from "@psi/managed/managedRecordPartnerCertificate";
import { serverRefusalRetriedNote } from "@psi/transport/serverRefusalRetry";
import { storedWorkingDirectoryUsable } from "@psi/managed/managedWorkingDirectory";
import { unusablePartnerDataRun } from "@psi/managed/managedRecordLastRun";

import {
  RELAY_KEY_NOT_REGISTERED_TITLE,
  SFTP_SIGN_IN_REFUSED_TITLE,
  webFailureMessage,
  webRemedyForCause,
} from "@exchange/webFailureRemedy";
import { matchingKeyTurnedOffNotice } from "@psi/matchingKeyModel";

import { PARTNER_REINVITE_TITLE } from "./partnerReinviteModel";

import type {
  ManagedExchangeRecord,
  ManagedExchangeSide,
} from "@psi/managed/managedExchangeRecord";
import type {
  ManagedFailedTier,
  ManagedFailureText,
  ManagedLiveFailureKind,
  ManagedRunRecovery,
} from "@psi/managed/managedFailureNotice";
import type { BenignRerunOutcome } from "@psi/managed/managedRun";
import type { DivergentPartnerCertificate } from "@alcove/exchange/signingChecks";
import type { ManagedFailureTier } from "@psi/managed/managedFailureTiers";
import type { ManagedLocalState } from "@psi/managed/managedLocalState";
import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";

/** The two readings of a record a live launch failure is classified against. They
 * differ because a failed run stamps its own `lastRun` before the host reloads, and
 * that stamp REPLACES the entry rather than merging into it: a no-show's stamp has
 * no `failureKind` at all, so a kind standing before the run is not in the
 * reloaded record to read. */
interface ManagedRunRecordReadings {
  /** The record as the STORE held it at the run's launch: the standing evidence
   * this run's own bookkeeping stamp cannot have erased. The no-show state is read
   * against it ({@link missedFailure}). */
  atLaunch: ManagedExchangeRecord;
  /** The record reloaded after the failure, holding whatever `lastRun` this run
   * just stamped -- the evidence every derived tier reads. The host falls back to
   * the at-launch record when the reload rejects, so the two can be the same
   * record. */
  afterRun: ManagedExchangeRecord;
}

/** A classified launch state the host renders as an alert: the state's kind (the
 * pre-connection benign states plus the derived tiers), its plain copy, and the
 * recovery affordance beneath it. */
export interface ManagedRunFailure {
  /** The state's kind. The benign states read from the error, plus the recorded
   * tiers derived from the record's bookkeeping. */
  kind:
    | ManagedFailedTier
    | ManagedLiveFailureKind
    | BenignRerunOutcome
    | "saved-address-refused"
    | "stopped-while-exchanging";
  /** The surface title. */
  title: string;
  /** The operator-facing message. */
  message: string;
  /** What the exchange itself reported, escaped for display and shown in a
   * labelled block of its own rather than inside {@link message}, which is this
   * application's own words (docs/notes/reported-failure-cause.md). Set only on
   * the states {@link managedRunCausePlacement} places `"attributed"`, and never
   * on a state read back from a record, which holds no error to report. */
  reportedCause?: string;
  /** The recovery affordance the host renders. */
  recovery: ManagedRunRecovery;
  /** Set where the message names the next run as the step, so the re-invite
   * recovery is for runs that keep failing. */
  reinvite?: "if-runs-keep-failing";
  /** The two fingerprints the page's trust control is bound to, set where the
   * operator can trust the presented one. */
  partnerCertificate?: DivergentPartnerCertificate;
}

/** The surface state of `kind` in `text`, laid out by its group
 * ({@link managedFailureNotice}). */
function failureState(
  kind: ManagedFailedTier | ManagedLiveFailureKind,
  text: ManagedFailureText,
): ManagedRunFailure {
  const { title, message, recovery } = managedFailureNotice(kind, text);
  const { reinvite, partnerCertificate } = text;
  return {
    kind,
    title,
    message,
    recovery,
    ...(reinvite === undefined ? {} : { reinvite }),
    ...(partnerCertificate === undefined ? {} : { partnerCertificate }),
  };
}

/** The text of a live refusal whose own message states the cause and the
 * step. */
function wholeMessage(message: string): ManagedFailureText {
  return { cause: message, step: "", recurs: false };
}

const LOCKED_ACCOUNT_RISK = "Repeated failed sign-ins can lock the account.";

/** The step of this page, where a saved sign-in shows no field until Replace.
 * Where nothing shows that the server refused the sign-in, the key or password
 * may be right. */
function signInFailedStep(failed: BrowserSshSignInFailedError): string {
  if (failed instanceof BrowserSshPasswordNotOfferedError)
    return (
      "Before the next run, give a private key file under SFTP sign-in " +
      "(choose Replace if a password is saved). If you have none, ask the " +
      "server's administrator."
    );
  if (failed instanceof BrowserSshSignInUnfinishedError && !failed.serverEnded)
    return (
      "Run the exchange again. If this keeps happening, check the key or " +
      "password under SFTP sign-in (choose Replace if one is saved)."
    );
  return (
    "Before the next run, give the right key or password under SFTP " +
    "sign-in (choose Replace if one is saved), or ask the server's " +
    (failed instanceof BrowserSshAuthenticationRefusedError &&
    failed.signedRsaSha512
      ? `administrator to check that the account accepts it and ${RSA_SHA512_CHECK}.`
      : "administrator whether the account accepts it.")
  );
}

/** The text of a sign-in to the SFTP server that did not succeed. */
function signInFailedText(error: unknown): ManagedFailureText {
  let failed: BrowserSshSignInFailedError | undefined;
  causeChainSome(error, (link) => {
    if (!(link instanceof BrowserSshSignInFailedError)) return false;
    failed = link;
    return true;
  });
  if (failed === undefined) return wholeMessage(webFailureMessage(error));
  return wholeMessage(
    sanitizeErrorForDisplay(
      failed.withStep(`${signInFailedStep(failed)} ${LOCKED_ACCOUNT_RISK}`),
    ),
  );
}

/** The text of a run refused over another run's files, or `undefined` for any
 * other failure. Only this live error names the files: the record holds no
 * name. */
function otherRunFilesText(
  error: unknown,
  { schedule }: ManagedExchangeRecord,
): ManagedFailureText | undefined {
  const copy = otherRunFilesCopy(error);
  if (copy === undefined || !(error instanceof OtherRunFilesAtEntryError))
    return undefined;
  const files = error.fileNames.length === 1 ? "file is" : "files are";
  return {
    ...wholeMessage(copy.message),
    ...(schedule === undefined
      ? {}
      : {
          onPage:
            "The next scheduled run also tries again by itself" +
            (error.ignoredPastAgeMs === undefined
              ? `, and stops the same way if the ${files} still there.`
              : "."),
        }),
  };
}

/** The text of a run whose mint from its TURN key yielded no servers. */
function turnCredentialText(error: ProviderTurnMintError): ManagedFailureText {
  const keyFailure = turnKeyFailureOf(error);
  if (keyFailure !== undefined) return turnKeyFailureText(keyFailure, "live");
  const cause = failureCauseOf(error);
  return {
    cause: sanitizeErrorForDisplay(error),
    step: (cause && webRemedyForCause(cause)) ?? "",
    group: "run-again",
  };
}

/** The unreadable-custody state as a live launch reads it: the stored record
 * the run read inside the lock was gone, invalid, or held a configuration only.
 * It shows none of the launch error, whose cause is a record id or a schema
 * issue list. */
const NOT_RUNNABLE_TEXT: ManagedFailureText = {
  cause:
    "This exchange's stored copy was deleted, replaced, or holds only a " +
    "configuration.",
  step: "Reload the list and open it again.",
  recurs: false,
};

/** The benign "already running elsewhere" state: another tab or a scheduled run holds
 * the single-writer lock. Not a failure of this run. */
const ALREADY_RUNNING_FAILURE: ManagedRunFailure = {
  kind: "already-running",
  title: "This exchange is already running",
  message:
    "A run for this exchange is already in progress in another tab or a " +
    "scheduled run on this device. Wait for it to finish, then try again.",
  recovery: "none",
};

/** The benign state of a run stopped before its data exchange: while it waited
 * for its partner, with the stop control or for a re-invite, a relay
 * enrollment, or the suspected-compromise answer, when no key exchange ran and
 * nothing of the run was recorded, or with the stop control during the key
 * exchange. */
const STOPPED_FAILURE: ManagedRunFailure = {
  kind: "stopped",
  title: "This run was stopped",
  message:
    "You stopped this run before anything was exchanged. Run it again when " +
    "you are ready.",
  recovery: "none",
};

/** A run the operator stopped once it had begun to exchange data. Its kind is
 * its own, since a page that leaves a `"stopped"` run unsaid still says what
 * this one may have sent. */
const STOPPED_WHILE_EXCHANGING_FAILURE: ManagedRunFailure = {
  kind: "stopped-while-exchanging",
  title: "You stopped this run",
  message:
    "Your partner's run ends too. Some of your columns may have been sent. " +
    "Check the accounting of disclosures.",
  recovery: "none",
};

/** A run the operator stopped while it asked about the partner's changed terms:
 * the question comes before any linkage key or payload. */
const STOPPED_AT_TERMS_FAILURE: ManagedRunFailure = {
  ...STOPPED_WHILE_EXCHANGING_FAILURE,
  message: `Your partner's run ends too. ${TERMS_MAY_BE_DISCLOSED}`,
};

/** What a run its operator stopped once it had met the partner says, by whether
 * its data exchange had begun and what `error` shows it had reached. */
export function stoppedRunFailure(
  dataExchangeStarted: boolean,
  error: unknown,
): ManagedRunFailure {
  if (!dataExchangeStarted) return STOPPED_FAILURE;
  return error instanceof TermsChangeRefusedError
    ? STOPPED_AT_TERMS_FAILURE
    : STOPPED_WHILE_EXCHANGING_FAILURE;
}

const NOTHING_SENT_WHILE_WAITING =
  "so nothing was exchanged and none of your records left this device. Agree " +
  "on a time with your partner and run it again.";

/** What the no-show state says over either channel. */
const MISSED_MESSAGE = `Your partner did not connect, ${NOTHING_SENT_WHILE_WAITING}`;

const MISSED_AGAIN_REMEDY =
  `${RAN_ELSEWHERE_IMPORT_REMEDY} ` +
  "If this keeps happening at agreed times, re-invite your partner.";

/** The benign no-show state: the run spent its whole wait on the partner's runner
 * and never connected, so no handshake ran and none of this party's records
 * left this device; the wait itself reached the coordination server or the
 * SFTP server. Not the transport copy, which would send the operator to check
 * their own connection. Recovery is `"none"`: nothing here is decided again,
 * and the run control is not gated by a classified state, so the operator runs
 * it again once their partner is ready.
 *
 * This copy is a WebRTC run's; {@link sftpMissedFailure} is an SFTP run's.
 * It names re-invite for a partner who was at their machine at an agreed time
 * and still never arrived (see docs/MANAGED_EXCHANGE.md, "A missed window is
 * neither desync nor attack"), but stays out of the recovery affordance. It
 * also names the import a copy needs once a run elsewhere has rotated its
 * secret: the rendezvous derives from the secret, so that copy meets no one.
 *
 * Issued from THIS run's own no-show error ({@link classifyManagedRunFailure}),
 * never from a record's recorded outcome, which belongs to whichever run
 * stamped it. */
const MISSED_FAILURE: ManagedRunFailure = {
  kind: "missed",
  title: "Your partner did not arrive",
  message: `${MISSED_MESSAGE} ${MISSED_AGAIN_REMEDY}`,
  recovery: "none",
};

/** {@link MISSED_FAILURE} for a run a WebSocket relay paired with a partner
 * that did not answer. */
const RELAY_UNANSWERED_FAILURE: ManagedRunFailure = {
  ...MISSED_FAILURE,
  title: "Your partner did not answer",
  message:
    "Your partner did not answer at the WebSocket relay, " +
    `${NOTHING_SENT_WHILE_WAITING} ${MISSED_AGAIN_REMEDY}`,
};

/** {@link MISSED_FAILURE} for a run whose meeting point does not derive from
 * the secret ({@link meetingPointFromSecret}), so an import or a re-invite
 * would not bring the partner. It names the folders `record`'s run used. */
function sftpMissedFailure(record: ManagedExchangeRecord): ManagedRunFailure {
  const named = exchangeFoldersSentence(record);
  return {
    ...MISSED_FAILURE,
    message: [
      `${MISSED_MESSAGE} If your partner was running it too, ` +
        `${ONE_FOLDER_AGAINST_TWO}: check Connection settings on this page.`,
      ...(named === undefined ? [] : [named]),
    ].join(" "),
  };
}

/**
 * The input state's text for a launch error, `undefined` for one the tier's own
 * text covers. A refused permission is read by the failed access's mode: an
 * attended run asked to edit the folder, and choosing it again comes first
 * because a permission that already reads as denied shows no prompt; a
 * scheduled run only queries, so its step names no prompt. The file and folder
 * names are the operator's own.
 */
function liveInputText(
  error: unknown,
  inFolder: boolean,
): ManagedFailureText | undefined {
  if (
    !(error instanceof ManagedInputError) ||
    error.rejection.reason !== "acquire"
  )
    return undefined;
  const { cause } = error.rejection;
  if (cause instanceof HandlePermissionError)
    return cause.mode === "readwrite"
      ? {
          cause: "This site was not allowed to edit the folder.",
          step: "Choose the folder again, or run again and allow access.",
          sent: "nothing-left",
        }
      : {
          cause: "This site's permission to read the folder lapsed.",
          step: "Run it yourself, or choose the folder again.",
          sent: "nothing-left",
        };
  if (cause instanceof ManagedInputFileTooLargeError)
    return oversizedInputText();
  if (isSpreadsheetFileError(cause)) return spreadsheetInputText(inFolder);
  if (!(cause instanceof ManagedInputFileMissingError)) return undefined;
  const { fileName, folderName } = cause;
  return {
    cause: `The folder "${folderName}" has no file named ${fileName}.`,
    step: `Put your input there as ${fileName}, or choose another folder.`,
    sent: "nothing-left",
  };
}

/** The state after the operator accepted partner terms that this
 * run could not continue under, naming the matched-key column the saved terms
 * turned off, if they did. */
export function termsChangeTakenOnFailure(
  matchingKeyTurnedOff?: MatchingKeyUnavailableReason,
): ManagedRunFailure {
  return failureState("terms-change", {
    cause: "Your partner's linkage terms were saved to this exchange.",
    step: "Run the exchange again to use them.",
    group: "run-again",
    sent: "terms-may-be-sent",
    ...(matchingKeyTurnedOff === undefined
      ? {}
      : { onPage: matchingKeyTurnedOffNotice(matchingKeyTurnedOff, "did") }),
  });
}

/** The note a completed run shows when the store refused its success stamp:
 * the results stand, but the exchange's stored status still names the run
 * before this one. */
export const RUN_OUTCOME_UNSAVED_NOTE = {
  title: "This run's success was not saved",
  message:
    "Your results are below, but this exchange may still show its previous " +
    "run. Download them before you leave this page.",
} as const;

/**
 * The refusal of a partner certificate other than the pin that `record`'s
 * last run recorded, for a visit with no live failure to show it, since a
 * scheduled run's refusal is trusted here and never by the run: its state and
 * the two fingerprints. `undefined` for any other last run, or once the pin
 * is neither fingerprint.
 */
export function recordedPartnerCertificateRefusal(
  record: ManagedExchangeRecord,
):
  | { failure: ManagedRunFailure; refused: DivergentPartnerCertificate }
  | undefined {
  const refused = record.lastRun?.partnerCertificate;
  if (
    refused === undefined ||
    recordedPartnerCertificateTrust(record) === undefined
  )
    return undefined;
  return {
    failure: failureState(
      "refused-partner-certificate",
      refusedPartnerCertificateText(record, refused),
    ),
    refused,
  };
}

/**
 * The failure `record`'s last run left for this visit to answer, shown where no
 * live failure is: a refused partner certificate ({@link
 * recordedPartnerCertificateRefusal}), networks that let no direct connection
 * open, a connection that did not open with this build's relay left off, or an
 * SFTP run's shared name, unconfirmed message write, refused connection,
 * failed sign-in, unusable sign-in key, lack of anything to sign in with,
 * changed server key, folder holding another run's files, or partner that
 * handles the files differently, its no-show where {@link noShowFromARun},
 * which one folder against two can look like, or a blank matching column.
 * Unusable partner data has a warning of its own ({@link
 * unusablePartnerDataWarning}). `undefined` for any other last run, and for all
 * but the refusal once the secret expired, which has a state of its own.
 *
 * All but the refusal are also `undefined` while `runInProgress`; the refusal
 * stays, with its trust control.
 */
export function recordedRunFailure(
  record: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number,
  runInProgress: boolean,
): ManagedRunFailure | undefined {
  const refusal = recordedPartnerCertificateRefusal(record);
  if (refusal !== undefined) return refusal.failure;
  if (runInProgress) return undefined;
  const tier = deriveManagedFailureTier(record, local, now);
  return tier === "matching-column-blank" ||
    tier === "other-run-files" ||
    tier === "shared-name" ||
    tier === "message-write-unconfirmed" ||
    tier === "sftp-connections-refused" ||
    tier === "sftp-sessions-cut-off" ||
    tier === "sftp-server-sent-too-much" ||
    tier === "sftp-sign-in" ||
    tier === "sftp-sign-in-key-unusable" ||
    tier === "sftp-sign-in-missing" ||
    tier === "sftp-server-key-changed" ||
    tier === "file-handling-mismatch" ||
    (tier === "missed" &&
      !meetingPointFromSecret(record) &&
      noShowFromARun(record)) ||
    tier === "no-direct-connection" ||
    (tier === "transport" && recordedRelayStep(record.lastRun) !== undefined)
    ? managedRunTierFailure(tier, record, local, now)
    : undefined;
}

/** The warning that a run sent this party's records and could not use the
 * partner's data, until a run succeeds: a later miss or failure, a run in
 * progress, or an expired secret does not take it down. `undefined` where
 * `record` lists no such run. */
export function unusablePartnerDataWarning(
  record: ManagedExchangeRecord,
  now: number,
): ManagedRunFailure | undefined {
  const run = unusablePartnerDataRun(record);
  return run === undefined
    ? undefined
    : failureState(
        "partner-data-unusable",
        partnerDataUnusableText(record, run.at, now),
      );
}

/** The state of a run that stopped before connecting because its relay's
 * registrar did not confirm the registration the record held as pending. The
 * error's own message names the registrar and its answer, and the remedy for
 * its cause the next step: a retry where the registrar did not answer,
 * owner-token re-enrollment where it refused. */
function relayRegistrationFailure(error: unknown): ManagedRunFailure {
  return {
    kind: "relay-registration",
    title: RELAY_KEY_NOT_REGISTERED_TITLE,
    message: webFailureMessage(error),
    recovery:
      error instanceof ManagedRelayRegistrationError &&
      error.outcome.kind === "unavailable"
        ? "retry"
        : "none",
  };
}

/** The state of a run refused because the signaling server address its record
 * saved fails the validation a fresh invitation's address gets
 * ({@link ManagedSignalingEndpointRefusedError}). Read off the error class with
 * no stored kind of its own, since a new stored kind would change the saved
 * record's schema: the record stamps it as a transport failure, so a later
 * visit reads the generic transport state. The same record refuses identically
 * every time, so it is not the retry state. A fresh invitation from the
 * partner saves a new address on the acceptor's side, and the inviter changes
 * the address on the exchange's page, which a re-invite also names. */
function savedAddressRefusedFailure(
  error: ManagedSignalingEndpointRefusedError,
): ManagedRunFailure {
  return {
    kind: "saved-address-refused",
    title: "The saved coordination server address cannot be used",
    message:
      `${error.refusal} The run stopped before connecting, so your partner ` +
      "was not contacted and nothing left this device. Running it again " +
      "stops the same way" +
      (error.side === "acceptor"
        ? "; this exchange needs a fresh invitation."
        : `. ${CHANGE_SAVED_SERVER_REMEDY}`),
    recovery: error.side === "acceptor" ? "reinvite" : "none",
  };
}

/**
 * The surface state for a derived failure tier. `"missed"` is a transport state
 * with the tier's own copy, and not {@link MISSED_FAILURE}, which says nothing
 * left this device for THIS failure, while a recorded no-show belongs to
 * whichever run stamped it. `"none"`, a failure whose record took no stamp,
 * reads as the transport state.
 * `now` decides whether the partner-storage tier's next run can still reach
 * the partner.
 * @internal exported for the unit test.
 */
export function managedRunTierFailure(
  tier: ManagedFailureTier,
  record: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number = Date.now(),
): ManagedRunFailure {
  const kind = tier === "none" ? "transport" : tier;
  const failure = failureState(
    kind,
    managedFailureText(kind, record, local, now),
  );
  return tier === "missed" ? { ...failure, kind: "transport" } : failure;
}

/** The no-show state, read against the desync evidence the record holds as of
 * the launch ({@link ManagedRunRecordReadings.atLaunch}): a tier a fresh
 * invitation recovers outranks it (docs/MANAGED_EXCHANGE.md, "A missed window
 * is neither desync nor attack"). This run's own `"missed"` stamp cannot have
 * erased that reading, since the stamp replaces `lastRun` and has no
 * `failureKind`.
 *
 * The import marker is read directly as well as through the derived tier,
 * because the derivation reads it beside a `"missed"` outcome only where that
 * no-show came after the import: a record whose last run is a no-show the
 * imported file brought in tiers as `"missed"` while still holding a standing
 * restore, and this run's no-show is after the import. The tier is checked first since it
 * also includes the lapse check and the recorded persist failure, which the
 * marker alone does not.
 *
 * A rotation-in-flight marker on the launch record is read the same way: this
 * run found a key exchange that never saved its rotation, and met no partner.
 * It is read only while no standing condition is raised and no outcome since
 * supersedes it ({@link rotationInFlightUnansweredAtLaunch}), so a failed-closed
 * handshake keeps its confirm-first reading.
 *
 * Neither marker is read on its own where the meeting point does not derive
 * from the secret ({@link meetingPointFromSecret}). An import beside a
 * handshake that failed closed still outranks the no-show there, through the
 * tier.
 *
 * A failed save on either side that a run has succeeded since
 * ({@link storageReach}, {@link partnerStorageReach}) does not outrank the
 * no-show: the success shows the two sides on one secret, so the standing
 * condition's own view states that beside a plain no-show. */
function missedFailure(
  error: unknown,
  atLaunch: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number,
): ManagedRunFailure {
  const tier = deriveManagedFailureTier(atLaunch, local, now);
  if (
    tier !== "none" &&
    managedFailureGroup(tier) === "new-invitation" &&
    !(tier === "storage" && storageReach(atLaunch) === "succeeded-since") &&
    !(
      tier === "partner-storage" &&
      partnerStorageReach(atLaunch, now) === "succeeded-since"
    )
  )
    return managedRunTierFailure(tier, atLaunch, local, now);
  if (!meetingPointFromSecret(atLaunch)) return sftpMissedFailure(atLaunch);
  if (importedSinceLastSuccess(local))
    return managedRunTierFailure("imported", atLaunch, local, now);
  if (rotationInFlightUnansweredAtLaunch(atLaunch))
    return managedRunTierFailure("partial-rotation", atLaunch, local, now);
  return partnerDidNotAnswerAtRelay(error)
    ? RELAY_UNANSWERED_FAILURE
    : MISSED_FAILURE;
}

/**
 * Where a classified state's launch error reaches the operator.
 *
 * - `"attributed"` -- in the labelled block the seats render it through
 *   (`FailureBody` in `../exchange/RunSurface.tsx`), which stands it UNDER the
 *   label naming the exchange as its source. Where words a partner or a network
 *   stack wrote belong, so they cannot read as this application's own account
 *   of the failure.
 * - `"withheld"` -- nowhere.
 */
export type ManagedRunCausePlacement = "attributed" | "withheld";

/**
 * Where each classified state's launch error reaches the operator. Exhaustive
 * by the kind union, so a state added to the model does not typecheck until its
 * placement is decided here.
 *
 * The transport state shows the error because its copy accounts for nothing
 * about why the run stopped: it states a connection problem and no more, and
 * its error is the partner- or network-written text the label exists to
 * attribute. The no-direct-connection state shows it for the relay detail the
 * browser reported. Every other state's copy states the cause itself, fixed and
 * non-oracular, and the unexplained state withholds for the reason the seats
 * withhold a failed-closed handshake's message
 * (docs/notes/reported-failure-cause.md). The unreadable-custody state's error
 * is a record id or a schema issue list, internal names the operator cannot act
 * on. The live copy of the too-large, partner-set-too-large and
 * relay-registration states is the refusal's own message, so a second block
 * would repeat it. The partner-refused-terms state shows
 * the error as the one-shot exchange's terms alert does: the copy states the
 * refusal, and the error states the terms that differ or the reason the partner
 * gave, which no copy names. The shared-name state shows it for the files it
 * names. The unconfirmed-write state shows the server's own error beneath the
 * catalog's sentence ({@link withShownCause}), which no copy names. The
 * partner-protocol-refusal state shows it as the one-shot exchange's alert does
 * too: the error names what in the partner's data was refused, for the partner
 * to act on. The partner-data-unusable state shows that same refusal, beneath
 * the link that says the exchange completed ({@link withShownCause}).
 */
const MANAGED_RUN_CAUSE_PLACEMENT: Record<
  ManagedRunFailure["kind"],
  ManagedRunCausePlacement
> = {
  transport: "attributed",
  "no-direct-connection": "attributed",
  "partner-stopped-responding": "withheld",
  "partner-stop-at-matching-start": "withheld",
  "shard-stalled": "withheld",
  "partner-refused-terms": "attributed",
  "partner-protocol-refusal": "attributed",
  "partner-data-unusable": "attributed",
  "custody-unreadable": "withheld",
  expired: "withheld",
  input: "withheld",
  "terms-shortfall": "withheld",
  "matching-column-blank": "withheld",
  "too-large": "withheld",
  "relay-registration": "withheld",
  "saved-address-refused": "withheld",
  "partner-file-too-old": "withheld",
  "earlier-attempt-file": "withheld",
  "file-handling-mismatch": "withheld",
  "other-run-files": "withheld",
  "sftp-connections-refused": "withheld",
  "sftp-sessions-cut-off": "withheld",
  "sftp-server-sent-too-much": "withheld",
  "sftp-sign-in": "withheld",
  "sftp-sign-in-key-unusable": "withheld",
  "sftp-sign-in-missing": "withheld",
  "sftp-server-key-changed": "withheld",
  "role-taken": "withheld",
  "partner-connection-closed": "withheld",
  "message-write-unconfirmed": "attributed",
  "shared-name": "attributed",
  "partner-set-too-large": "withheld",
  "partner-refused-set": "withheld",
  "partner-refused-certificate": "withheld",
  "partner-channel-not-reliable": "withheld",
  "refused-partner-certificate": "withheld",
  "partner-stopped-signing": "withheld",
  "signing-identity-missing": "withheld",
  "turn-provider-credential": "withheld",
  "partner-storage": "withheld",
  "terms-change": "withheld",
  "already-running": "withheld",
  stopped: "withheld",
  "stopped-while-exchanging": "withheld",
  missed: "withheld",
  storage: "withheld",
  "partial-rotation": "withheld",
  imported: "withheld",
  unexplained: "withheld",
};

/**
 * Where a classified state of this kind shows the launch error, if it shows
 * it at all: a lookup in {@link MANAGED_RUN_CAUSE_PLACEMENT}.
 *
 * @internal exported for the unit test.
 */
export function managedRunCausePlacement(
  kind: ManagedRunFailure["kind"],
): ManagedRunCausePlacement {
  return MANAGED_RUN_CAUSE_PLACEMENT[kind];
}

/** What `error`'s chain holds as the cause of the link whose message is the
 * sentence of its unconfirmed-write cause, or `undefined`, as for an error of
 * any other cause. */
function errorBehindCatalogSentence(error: unknown): unknown {
  const cause = failureCauseOf(error);
  if (cause?.kind !== "message-write-unconfirmed") return undefined;
  const catalogSentence = failureCauseSentence(cause);
  let behind: unknown;
  causeChainSome(error, (link) => {
    if (!(link instanceof Error) || link.message !== catalogSentence)
      return false;
    behind = link.cause;
    return true;
  });
  return behind;
}

/**
 * A classified state with `error` shown where `placement` puts it. The decision
 * is passed in rather than read here so it stays at the single site above and
 * this stays the mechanism: the escape at the display boundary, with the web
 * app's remedy for a catalog cause the error holds, and the empty
 * cause that gets no block promising an account the state has none of. A
 * rejection that is not an `Error` has no chain to show. For an unconfirmed
 * message write the chain shown starts beneath the link that states the
 * catalog's sentence, as the console's does, and for partner data that could
 * not be used it is the refusal's.
 *
 * @internal exported for the unit test.
 */
export function withShownCause(
  failure: ManagedRunFailure,
  error: unknown,
  placement: ManagedRunCausePlacement,
  side?: ManagedExchangeSide,
): ManagedRunFailure {
  const reported =
    failure.kind === "message-write-unconfirmed"
      ? errorBehindCatalogSentence(error)
      : error instanceof ManagedPartnerDataUnusableError
        ? error.cause
        : error;
  const cause: string =
    placement === "attributed" && reported instanceof Error
      ? webFailureMessage(reported, side)
      : "";
  if (cause.trim() === "") return failure;
  return { ...failure, reportedCause: cause };
}

/**
 * Classify a launch failure into the surface's {@link ManagedRunFailure}. The
 * benign states are read through {@link benignRerunOutcome}, each with its own
 * plain copy -- the expiry state names the lapsed instant the error has, the
 * one non-fixed value, and it is the record's own local `expires`, never
 * partner-influenced. Any other failure is tiered from the record's own
 * bookkeeping: {@link deriveManagedFailureTier} reads the tier and {@link
 * managedRunTierFailure} maps it to copy. `now` and `local` feed that
 * derivation (expiry and the import marker). An error holding the
 * catalog's `partner-stopped-responding` cause takes that cause's copy
 * ({@link partnerStoppedRespondingCopy}), with the wait it reached, and a
 * stalled split whose record did not take its stamp takes that tier's. An
 * unconfirmed message write on an unexpired record takes its own tier's
 * whatever the record tiers as, unless this run's handshake failed closed. A
 * partner who did not arrive, beside a file of theirs too old for the run,
 * takes {@link partnerFileTooOldCopy} where the plain no-show copy would show,
 * and a run refused over its own earlier file {@link earlierAttemptFileCopy}.
 * On an unexpired record, a run refused over another run's files takes
 * {@link otherRunFilesCopy} whatever the record tiers as.
 *
 * A derived tier reads the record reloaded after the run (`records.afterRun`),
 * since it rests on what THIS run stamped. The no-show rests on what stood
 * BEFORE it -- a no-show's `"missed"` stamp replaces `lastRun` and has no
 * `failureKind` -- so it reads `records.atLaunch` instead ({@link
 * missedFailure}).
 *
 * `dataExchangeStarted` is THIS run's phase boundary (the run's own
 * `onDataExchangeStart` option, passed to {@link benignRerunOutcome}): a benign
 * state whose copy claims nothing left this device is read off the error only
 * from before it, except the partner's terms refusal, whose error is marked
 * only at the terms exchange; a derived tier making the same claim is gated by
 * it too ({@link statesNothingSent}).
 *
 * Whatever state it lands on, the launch error reaches the operator only
 * through {@link managedRunCausePlacement}. Where the record tiers as nothing
 * more than a failed connection, a connection that did not open though both
 * sides were online takes {@link noDirectConnectionText}, and any other that did
 * not open with this site's relay switched off (`failedWithDefaultRelayOff`)
 * takes {@link transportText} with the relay step, each read off this run's
 * error.
 */
export function classifyManagedRunFailure(
  error: unknown,
  records: ManagedRunRecordReadings,
  local: ManagedLocalState | undefined,
  now: number,
  dataExchangeStarted: boolean,
): ManagedRunFailure {
  const state = classifyLaunchState(
    error,
    records,
    local,
    now,
    dataExchangeStarted,
  );
  // Any other kind is not about the refusal that ended the retries.
  const retriedNote =
    state.kind === "sftp-connections-refused" || state.kind === "transport"
      ? serverRefusalRetriedNote(error)
      : undefined;
  return withShownCause(
    retriedNote === undefined
      ? state
      : { ...state, message: `${state.message} ${retriedNote}` },
    error,
    managedRunCausePlacement(state.kind),
    records.afterRun.side,
  );
}

/** What a run met, for the failures whose step follows the settings saved
 * since: blank matching columns, or a changed SFTP server key. */
export type ManagedRunSettingsStop =
  | {
      kind: "matching-column-blank";
      columns: ReturnType<typeof blankColumnsStoppedOver>;
    }
  | {
      kind: "sftp-server-key-changed";
      changed: ReturnType<typeof changedServerKeyOf>;
    };

function settingsStop(
  kind: ManagedRunSettingsStop["kind"],
  error: unknown,
  dataExchangeStarted: boolean,
): ManagedRunSettingsStop {
  return kind === "matching-column-blank"
    ? { kind, columns: blankColumnsStoppedOver(error) }
    : { kind, changed: changedServerKeyOf(error, dataExchangeStarted) };
}

/** What `error` stopped its run over, or `undefined` where the settings saved
 * since do not change what its failure says. */
export function managedRunSettingsStop(
  error: unknown,
  dataExchangeStarted: boolean,
): ManagedRunSettingsStop | undefined {
  const kind = benignRerunOutcome(error, dataExchangeStarted);
  return kind === "matching-column-blank" || kind === "sftp-server-key-changed"
    ? settingsStop(kind, error, dataExchangeStarted)
    : undefined;
}

/** The failure of the run that met `stop`, with the step by the settings
 * `record` holds. It reads none of the record's runs, so a later run's entry
 * does not change what it says of its own. */
export function settingsStopFailure(
  stop: ManagedRunSettingsStop,
  record: ManagedExchangeRecord,
): ManagedRunFailure {
  return failureState(
    stop.kind,
    stop.kind === "matching-column-blank"
      ? matchingColumnBlankText(stop.columns, record.exchangeFile)
      : changedServerKeyText(record, stop.changed),
  );
}

/** The state a launch failure lands on, before the launch error is offered to
 * it ({@link classifyManagedRunFailure}, which is the whole of this function's
 * reach). */
function classifyLaunchState(
  error: unknown,
  records: ManagedRunRecordReadings,
  local: ManagedLocalState | undefined,
  now: number,
  dataExchangeStarted: boolean,
): ManagedRunFailure {
  const { afterRun } = records;
  const recorded = (tier: ManagedFailureTier) =>
    managedRunTierFailure(tier, afterRun, local, now);
  const benign = benignRerunOutcome(error, dataExchangeStarted);
  switch (benign) {
    case "expired":
      if (error instanceof ManagedExchangeExpiredError)
        return failureState("expired", expiredText(error.expires));
      break;
    case "already-running":
      return ALREADY_RUNNING_FAILURE;
    case "stopped":
      return STOPPED_FAILURE;
    case "custody-unreadable":
      return failureState(benign, NOT_RUNNABLE_TEXT);
    case "input": {
      const text = liveInputText(
        error,
        storedWorkingDirectoryUsable(records.atLaunch.workingDirectoryHandle),
      );
      return text === undefined ? recorded(benign) : failureState(benign, text);
    }
    case "terms-shortfall":
      return failureState(
        benign,
        termsShortfallText(
          error instanceof ManagedInputError &&
            error.rejection.reason === "columns" &&
            error.rejection.singleColumn,
        ),
      );
    case "matching-column-blank":
    case "sftp-server-key-changed":
      return settingsStopFailure(
        settingsStop(benign, error, dataExchangeStarted),
        afterRun,
      );
    case "missed": {
      const missed = missedFailure(error, records.atLaunch, local, now);
      const fileTooOld =
        missed.kind === "missed" ? partnerFileTooOldCopy(error) : undefined;
      return fileTooOld === undefined
        ? missed
        : failureState(
            "partner-file-too-old",
            wholeMessage(fileTooOld.message),
          );
    }
    case "shared-name": {
      const cause = failureCauseOf(error);
      return failureState(
        benign,
        cause?.kind === "shared-name-at-entry"
          ? sharedNameText("at-entry", cause.keptFiles)
          : sharedNameText("waiting"),
      );
    }
    case "too-large":
      return isSetTooLargeError(error)
        ? failureState(benign, wholeMessage(webFailureMessage(error)))
        : recorded(benign);
    // The partner's abort states no figure, where this browser's own refusal
    // states the count, the ceiling and the remedy.
    case "partner-set-too-large":
      return error instanceof RoundCapacityError
        ? failureState(benign, wholeMessage(sanitizeErrorForDisplay(error)))
        : recorded(benign);
    case "partner-refused-set":
    case "partner-storage":
    case "partner-refused-terms":
    case "partner-channel-not-reliable":
    case "partner-stopped-signing":
    case "partner-data-unusable":
      return recorded(benign);
    case "partner-refused-certificate": {
      const cause = failureCauseOf(error);
      if (cause?.kind === "partner-refused-certificate")
        return failureState(
          benign,
          partnerRefusedCertificateText(cause.certificate === "divergent"),
        );
      break;
    }
    case "refused-partner-certificate": {
      const condition = partnerCertificateCondition(error);
      return failureState(
        benign,
        refusedPartnerCertificateText(
          afterRun,
          divergentPartnerCertificate(error),
          condition === "unverified" || condition === "unauthorizedIdentity"
            ? condition
            : undefined,
        ),
      );
    }
    case "signing-identity-missing":
      if (error instanceof ManagedSigningIdentityMissingError)
        return failureState(
          benign,
          signingIdentityMissingText(afterRun, error.fingerprint),
        );
      break;
    case "partner-protocol-refusal": {
      if (isPartnerStopAtMatchingStart(error))
        return recorded("partner-stop-at-matching-start");
      const { problem, remedy } = partnerProtocolRefusalCopy(error);
      return failureState(benign, {
        cause: sentence(problem),
        step: remedy,
        ...(olderVersionOf(error) === "this-party"
          ? { group: "fix-here" }
          : {}),
      });
    }
    case "relay-registration":
      return relayRegistrationFailure(error);
    case undefined:
      break;
    default: {
      const unreachable: never = benign;
      return unreachable;
    }
  }
  if (
    error instanceof ManagedSignalingEndpointRefusedError &&
    !dataExchangeStarted
  )
    return savedAddressRefusedFailure(error);
  if (error instanceof ProviderTurnMintError && !dataExchangeStarted)
    return failureState("turn-provider-credential", turnCredentialText(error));
  const tier = deriveManagedFailureTier(afterRun, local, now);
  // Where this run's stamp was not taken, the tier is an earlier run's.
  if (
    !(isTrustBoundaryFailure(classifyFailure(error)) && !dataExchangeStarted) &&
    failureCauseOf(error)?.kind === "message-write-unconfirmed" &&
    tier !== "expired"
  )
    return recorded("message-write-unconfirmed");
  const otherRunFiles =
    tier === "expired" ? undefined : otherRunFilesText(error, afterRun);
  if (otherRunFiles !== undefined)
    return failureState("other-run-files", otherRunFiles);
  if (
    tier === "storage" &&
    error instanceof RotationPersistError &&
    error.nextRunHeals
  )
    return failureState(tier, storageText("next-run-heals", afterRun.side));
  // Whether the networks let no direct connection open is read off the error
  // below, since the tier may be an earlier run's.
  const shownTier =
    tier === "no-direct-connection" ||
    (dataExchangeStarted && tier !== "none" && statesNothingSent(tier))
      ? "transport"
      : tier;
  const liveTransport =
    shownTier === "transport" || shownTier === "partner-stopped-responding";
  const cause = failureCauseOf(error);
  if (
    liveTransport &&
    (cause?.kind === "sftp-connections-refused" ||
      cause?.kind === "sftp-sessions-cut-off")
  )
    return recorded(cause.kind);
  if (liveTransport && serverExcessErrorIn(error) !== undefined)
    return recorded("sftp-server-sent-too-much");
  // The live error says which way the sign-in ended, which no record holds.
  const signInFailure =
    liveTransport ||
    shownTier === "sftp-sign-in" ||
    shownTier === "sftp-sign-in-key-unusable" ||
    shownTier === "sftp-sign-in-missing"
      ? browserSftpSignInFailure(error)
      : undefined;
  if (signInFailure === "key-unusable")
    return recorded("sftp-sign-in-key-unusable");
  if (error instanceof ManagedSftpAccountChangedError)
    return failureState("sftp-sign-in-missing", {
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      ...wholeMessage(webFailureMessage(error)),
    });
  if (signInFailure === "missing") return recorded("sftp-sign-in-missing");
  if (signInFailure !== undefined)
    return failureState("sftp-sign-in", {
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      ...signInFailedText(error),
    });
  if (
    liveTransport &&
    (cause?.kind === "role-taken" ||
      cause?.kind === "partner-connection-closed")
  )
    return failureState(cause.kind, {
      cause: failureCauseSentence(cause),
      step: webRemedyForCause(cause) ?? "",
    });
  if (
    (liveTransport || shownTier === "file-handling-mismatch") &&
    cause?.kind === "file-handling-mismatch"
  )
    return failureState(cause.kind, fileHandlingMismatchText(cause, afterRun));
  const stoppedResponding = liveTransport
    ? partnerStoppedRespondingCopy(error)
    : undefined;
  if (stoppedResponding !== undefined)
    return failureState(
      "partner-stopped-responding",
      wholeMessage(stoppedResponding.message),
    );
  const earlierAttemptFile = liveTransport
    ? earlierAttemptFileCopy(error)
    : undefined;
  if (earlierAttemptFile !== undefined)
    return failureState("earlier-attempt-file", {
      ...wholeMessage(earlierAttemptFile.message),
      ...(error instanceof UnfinishedHelloAtEntryError &&
      error.ignoredPastAgeMs !== undefined
        ? { group: "run-again" }
        : {}),
    });
  if (shownTier === "transport" && isShardStalled(error))
    return recorded("shard-stalled");
  if (
    shownTier !== "transport" &&
    shownTier !== "missed" &&
    shownTier !== "none"
  )
    return recorded(shownTier);
  const switchedOff = failedWithDefaultRelayOff(error);
  if (cause?.kind === "no-direct-connection")
    return failureState(
      cause.kind,
      noDirectConnectionText(cause.relay, switchedOff),
    );
  // Over SFTP the recorded no-show's text is the no-show's own, and this
  // failure was not one.
  return shownTier === "missed" &&
    !switchedOff &&
    meetingPointFromSecret(afterRun)
    ? recorded(shownTier)
    : failureState("transport", transportText(afterRun, switchedOff));
}

/**
 * The surface state for the failure a stored record holds, `undefined` where
 * its tier is `"none"` or `"missed"`: the tests' entry from a record to a
 * state, not a next-visit path.
 * @internal exported for the unit and browser tests.
 */
export function managedRunFailureFromRecord(
  record: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number,
): ManagedRunFailure | undefined {
  const tier = deriveManagedFailureTier(record, local, now);
  if (tier === "none" || tier === "missed") return undefined;
  return managedRunTierFailure(tier, record, local, now);
}

/** Whether running again is a classified failure's whole step. */
export function managedRunRetryable(failure: ManagedRunFailure): boolean {
  return failure.recovery === "retry";
}

/** Whether a classified failure's recovery is fast re-invite directly, so the surface
 * offers the re-invite affordance. The unexplained state reaches re-invite only through
 * the confirmation gate (`recovery === "confirm"`), so it is NOT a direct re-invite
 * state here. */
export function managedRunReinvites(failure: ManagedRunFailure): boolean {
  return failure.recovery === "reinvite";
}

/** What a re-invite does to the exchange's runs, beside the control that makes
 * one. */
export const REINVITE_STOPS_RUNS_TEXT =
  "Runs with your partner stop until they accept the new invitation.";

/** The re-invite recovery callout's copy: a lead line and the paragraphs below it,
 * in order. */
interface ManagedReinviteRecoveryCopy {
  /** The callout's lead line. */
  lead: string;
  /** The paragraphs below the lead, in order. */
  body: Array<string>;
}

/** The inviter's recovery: it re-mints from its own stored document, so the copy is
 * about the fresh invitation it is about to send. Re-minting rotates the record in
 * place, leaving one record for the partnership, so there is no cleanup step. */
const INVITER_REINVITE_RECOVERY: ManagedReinviteRecoveryCopy = {
  lead: "Re-invite your partner.",
  body: [
    "This keeps your agreed terms and replaces the secret. The fresh " +
      "invitation names this exchange's coordination server. " +
      REINVITE_STOPS_RUNS_TEXT,
  ],
};

/** The acceptor's recovery: it cannot mint an inviter-namespace invitation from its
 * mirrored document, so it asks the partner for a fresh one, which the accept page
 * offers to take into this exchange in place where its terms match. */
const ACCEPTOR_REINVITE_RECOVERY: ManagedReinviteRecoveryCopy = {
  lead: "Ask your partner to re-invite.",
  body: [
    "Ask your partner for a fresh invitation over your usual trusted " +
      "channel, then open its link in this browser. Where its terms match " +
      "this exchange's, the page offers to use it for this exchange, which " +
      "takes its new secret and the coordination server it names.",
  ],
};

/** The inviter's recovery on an exchange that runs over SFTP: as on webrtc,
 * with the invitation naming the exchange's SFTP server and relay. */
const SFTP_INVITER_REINVITE_RECOVERY: ManagedReinviteRecoveryCopy = {
  lead: INVITER_REINVITE_RECOVERY.lead,
  body: [
    "This keeps your agreed terms and replaces the secret. The fresh " +
      "invitation names this exchange's SFTP server and relay. " +
      REINVITE_STOPS_RUNS_TEXT,
  ],
};

/** The acceptor's recovery on an exchange that runs over SFTP: this
 * exchange's page takes the partner's fresh invitation in place, so there is
 * no second exchange to remove. */
const SFTP_ACCEPTOR_REINVITE_RECOVERY: ManagedReinviteRecoveryCopy = {
  lead: ACCEPTOR_REINVITE_RECOVERY.lead,
  body: [
    "Ask your partner for a fresh invitation over your usual trusted " +
      "channel, then paste it, or open the file they sent, under " +
      `${PARTNER_REINVITE_TITLE} on this page.`,
  ],
};

/** What the page says of `record`'s expired secret without naming a step. While
 * the two-outcome question has no answer (`gateUnanswered`), the title names no
 * fresh invitation either. */
export function expiredSecretNotice(
  record: ManagedExchangeRecord,
  gateUnanswered: boolean,
): Pick<ManagedRunFailure, "title" | "message"> {
  const text = expiredText(record.expires);
  if (!gateUnanswered)
    return {
      title: failureState("expired", text).title,
      message: text.cause,
    };
  return {
    title: "The shared secret has expired",
    message:
      record.expires === undefined
        ? "Its expiry date is not on file."
        : `It expired ${dateTimeLabel(new Date(record.expires))}.`,
  };
}

/** `failure` as the page shows it while the two-outcome question has no answer:
 * an expired secret's text names no re-invite until then. */
export function failureBeforeAnswer(
  failure: ManagedRunFailure,
  record: ManagedExchangeRecord,
): ManagedRunFailure {
  return failure.kind === "expired"
    ? { ...failure, ...expiredSecretNotice(record, true) }
    : failure;
}

/**
 * The re-invite recovery copy for a record, chosen from the record's OWN `side`
 * through {@link canReinviteFromRecord} -- never an ambient flag, so a surface
 * holding a record cannot show the other side's recovery.
 *
 * A webrtc acceptor opens the fresh invitation, and the accept page offers to
 * take it into this exchange; an sftp acceptor's page also takes it pasted
 * or from a file (see
 * docs/MANAGED_EXCHANGE.md, "Recovery: fast re-invite").
 *
 * With `"if-runs-keep-failing"`, the lead names the re-invite for runs that
 * keep failing, for an alert that names the next run as the step.
 */
export function managedReinviteRecoveryCopy(
  record: ManagedExchangeRecord,
  when: "now" | "if-runs-keep-failing" = "now",
): ManagedReinviteRecoveryCopy {
  const inviter = canReinviteFromRecord(record);
  const sftp = record.exchangeFile.connection.channel === "sftp";
  const copy = inviter
    ? sftp
      ? SFTP_INVITER_REINVITE_RECOVERY
      : INVITER_REINVITE_RECOVERY
    : sftp
      ? SFTP_ACCEPTOR_REINVITE_RECOVERY
      : ACCEPTOR_REINVITE_RECOVERY;
  if (when === "now") return copy;
  return {
    ...copy,
    lead: inviter
      ? "If runs keep failing, re-invite your partner."
      : "If runs keep failing, ask your partner to re-invite you.",
  };
}
