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
  PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import { RoundCapacityError, isSetTooLargeError } from "@alcove/errors/errors";
import {
  isPartnerStopAtMatchingStart,
  isShardStalled,
} from "@alcove/core/failureClass";
import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";
import { divergentPartnerCertificate } from "@alcove/core/exchange/signingChecks";
import { partnerCertificateCondition } from "@alcove/core/records/signingIdentity";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  CHANGE_SAVED_SERVER_REMEDY,
  DIVERGENT_PARTNER_CERTIFICATE_PROBLEM,
  DIVERGENT_PARTNER_CERTIFICATE_TITLE,
  IMPORTED_FAILURE_REMEDY,
  IMPORTED_FAILURE_TITLE,
  INPUT_FAILURE_TITLE,
  OWN_LEFTOVER_FILES_STEP,
  PARTIAL_ROTATION_FAILURE_TITLE,
  PARTNER_CERTIFICATE_CHECK_FAILURE,
  PARTNER_KEPT_SECRET_NEXT_RUN_REACHES,
  PARTNER_MAY_HAVE_SECRET_NEXT_RUN_MAY_REACH,
  PARTNER_PINNED_OTHER_FINGERPRINT_PROBLEM,
  PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY,
  PARTNER_PINNED_OTHER_FINGERPRINT_TITLE,
  PARTNER_PROTOCOL_REFUSAL_PROBLEM,
  PARTNER_PROTOCOL_REFUSAL_TITLE,
  PARTNER_REFUSED_CERTIFICATE_PROBLEM,
  PARTNER_REFUSED_CERTIFICATE_TITLE,
  PARTNER_REFUSED_SET_PROBLEM,
  PARTNER_REFUSED_SET_REMEDY,
  PARTNER_REFUSED_SET_TITLE,
  PARTNER_REFUSED_TERMS_REMEDY,
  PARTNER_SECRET_NOT_SAVED_PROBLEM,
  PARTNER_SECRET_NOT_SAVED_TITLE,
  PARTNER_SET_TOO_LARGE_PROBLEM,
  PARTNER_SET_TOO_LARGE_REMEDY,
  PARTNER_SET_TOO_LARGE_TITLE,
  PARTNER_STOPPED_RESPONDING_TITLE,
  PARTNER_STOPPED_SIGNING_PROBLEM,
  PARTNER_STOPPED_SIGNING_REMEDY,
  PARTNER_STOPPED_SIGNING_TITLE,
  PARTNER_STOP_AT_MATCHING_START_MESSAGE,
  PARTNER_STOP_AT_MATCHING_START_TITLE,
  RAN_ELSEWHERE_IMPORT_REMEDY,
  RECORDED_PARTNER_PROTOCOL_REFUSAL_REMEDY,
  RECORDED_SIGNING_IDENTITY_MISSING_TITLE,
  RECURRING_CERTIFICATE_REMEDY,
  REFUSED_PARTNER_CERTIFICATE_PROBLEM,
  REFUSED_PARTNER_CERTIFICATE_REMEDY,
  REFUSED_PARTNER_CERTIFICATE_TITLE,
  SHARD_STALLED_MESSAGE,
  SHARD_STALLED_TITLE,
  SHARED_NAME_TITLE,
  SIGNING_IDENTITY_MISSING_TITLE,
  SINGLE_COLUMN_DELIMITER_REMEDY,
  STORAGE_FAILURE_TITLE,
  TERMS_CHANGE_FAILURE_TITLE,
  TERMS_DIFFERENCE_PROBLEM,
  TERMS_DIFFERENCE_TITLE,
  TERMS_SHORTFALL_FAILURE_TITLE,
  TOO_LARGE_REMEDY,
  TOO_LARGE_SET_SOURCE,
  TRUSTED_PARTNER_CERTIFICATE_STEP,
  TRUST_PRESENTED_FINGERPRINT_STEP,
  TURN_PROVIDER_CREDENTIAL_FAILURE_TITLE,
  UNEXPLAINED_FAILURE_TITLE,
  earlierAttemptFileCopy,
  partnerFileTooOldCopy,
  partnerProtocolRefusalCopy,
  partnerProtocolRefusalMessage,
  partnerSecretNotSavedKeptRemedy,
  partnerStoppedRespondingCopy,
  recordedPartnerStoppedRespondingMessage,
  recordedSigningIdentityMissingMessage,
  reinviteIfRunsKeepFailing,
  replacedPartnerCertificateStep,
  sameNameStep,
  signingIdentityMissingMessage,
  tooLargeFailureTitle,
  tooLargeSetProblem,
} from "@psi/managed/managedFailureCopy";
import {
  ManagedExchangeExpiredError,
  ManagedExchangeNotRunnableError,
  ManagedInputError,
  ManagedRelayRegistrationError,
  RotationPersistError,
  benignRerunOutcome,
  tooLargeReadingOf,
} from "@psi/managed/managedRun";
import {
  deriveManagedFailureTier,
  importedSinceLastSuccess,
  partnerStorageReach,
  rotationInFlightUnansweredAtLaunch,
  storageReach,
} from "@psi/managed/managedFailureTiers";
import {
  partnerCertificateTrust,
  recordedPartnerCertificateTrust,
  replacedPartnerCertificateOn,
} from "@psi/managed/managedRecordPartnerCertificate";
import { ManagedSignalingEndpointRefusedError } from "@psi/managed/managedRendezvous";
import { ManagedSigningIdentityMissingError } from "@psi/managed/managedSigningIdentity";
import { ProviderTurnMintError } from "@psi/transport/providerTurn";
import { canReinviteFromRecord } from "@psi/managed/managedReinvite";
import { failedWithDefaultRelayOff } from "@psi/transport/iceGathering";
import { managedSigningFingerprint } from "@psi/managed/managedExchangeRecord";
import { meetingPointFromSecret } from "@psi/managed/managedMeetingPoint";

import {
  HandlePermissionError,
  MANAGED_INPUT_FILE_NAME,
  ManagedInputFileMissingError,
} from "@psi/managed/managedInputHandle";

import {
  PARTNER_CHANNEL_NOT_RELIABLE_TITLE,
  turnCredentialNotMintedTitle,
  turnKeyRefusedTitle,
  webFailureMessage,
} from "@exchange/webFailureRemedy";
import { dateTimeLabel } from "@psi/formatting";
import { matchingKeyTurnedOffNotice } from "@psi/matchingKeyModel";

import { COMMAND_LINE_EXPORT_HEADING } from "./managedCronExportModel";
import { PARTNER_REINVITE_TITLE } from "./partnerReinviteModel";

import type {
  ManagedExchangeRecord,
  TooLargeReading,
} from "@psi/managed/managedExchangeRecord";
import type { BenignRerunOutcome } from "@psi/managed/managedRun";
import type { DivergentPartnerCertificate } from "@alcove/core/exchange/signingChecks";
import type { FailureCauseOfKind } from "@alcove/failure-causes/failureCause";
import type { ManagedFailureTier } from "@psi/managed/managedFailureTiers";
import type { ManagedLocalState } from "@psi/managed/managedLocalState";
import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";

/** The recovery affordance a surface state offers: drives what the host renders
 * below the alert, and through {@link managedRunRetryable} whether the
 * saved-exchanges footer stands beside it. The state's copy is a sibling field
 * authored alongside it, not derived from it. It does not gate the run control,
 * which the surface enables from the input source and the device's connectivity
 * alone.
 *
 * - `"reinvite"` -- fast re-invite (a lapsed, desynced, restored, or
 *   persist-failed exchange, or a refused saved signaling address). The
 *   inviter side re-mints from the stored document; the acceptor side asks
 *   the partner to re-invite (the surface names which).
 * - `"retry"` -- retryable in place (fix the input, or retry a transport drop).
 * - `"wait"` -- not this run's to act on (a run in progress elsewhere).
 * - `"confirm"` -- the Tier-2 out-of-band confirmation and the two-outcome gate.
 * - `"restate"` -- what this exchange matches on must be decided again, or the
 *   input replaced: the file cannot supply every agreed linkage key, and the
 *   same file refuses identically every time. Not `"retry"`.
 * - `"split"` -- the input must be split into smaller exchanges: a set this
 *   exchange sends is over the most values the partner can receive, or the
 *   partner's set is larger than this browser can match, and the same files
 *   refuse identically every time. Not `"retry"`.
 * - `"ask-partner"` -- the cause is the partner's or is settled with them:
 *   their run refused to send its set and reported why, or refused this run
 *   over the signing certificate, or this party refused what their run sent,
 *   and it fails identically every time. Not `"retry"`.
 * - `"trust-certificate"` -- the partner presented a certificate other than
 *   the pin: the operator checks the presented fingerprint with them and
 *   trusts it ({@link ManagedRunFailure.partnerCertificate}), then runs again.
 *   Not `"retry"`.
 * - `"none"` -- nothing to recover (informational; e.g. a missed window). */
type ManagedRunRecovery =
  | "reinvite"
  | "retry"
  | "wait"
  | "confirm"
  | "restate"
  | "split"
  | "ask-partner"
  | "trust-certificate"
  | "none";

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
    | Exclude<ManagedFailureTier, "none">
    | BenignRerunOutcome
    | "saved-address-refused"
    | "partner-file-too-old"
    | "earlier-attempt-file"
    | "shared-name";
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
  /** The two fingerprints a `"trust-certificate"` recovery is bound to. */
  partnerCertificate?: DivergentPartnerCertificate;
}

/** The benign expiry state's copy: a lapsed stored secret, plain re-invite
 * framing (see docs/MANAGED_EXCHANGE.md, "Expiry is its own state"), naming the
 * lapsed instant the error has so the operator sees when the bound passed. */
function expiredFailure(expires: string): ManagedRunFailure {
  return {
    kind: "expired",
    title: "This exchange's shared secret has expired",
    message:
      `The shared secret expired ${dateTimeLabel(new Date(expires))}. ` +
      "Re-invite your partner to run this exchange again.",
    recovery: "reinvite",
  };
}

/** The unreadable-custody state as a live launch reads it off a
 * {@link ManagedExchangeNotRunnableError}: the stored record the run read
 * inside the lock was gone, invalid, or held a configuration only, so the run
 * refused before reading the input file and before connecting. Not the storage
 * state: nothing rotated here, so there is no desync to recover from. Recovery
 * is `"none"`, and it shows none of the launch error: the wrapped cause is a
 * record id or a schema issue list, internal names the operator cannot act on,
 * so the error stays with the developer console
 * ({@link classifyManagedRunFailure}). */
const NOT_RUNNABLE_FAILURE: ManagedRunFailure = {
  kind: "custody-unreadable",
  title: "This exchange's stored copy can no longer be run",
  message:
    "This exchange's stored copy was deleted, replaced, or holds only a " +
    "configuration, so the run stopped before reading your file and nothing " +
    "left this device. Reload the list and open it again.",
  recovery: "none",
};

/** The unreadable-custody state read back from a record's stamp at a later
 * visit: the last run could not use the stored copy it read. */
const RECORDED_CUSTODY_UNREADABLE_FAILURE: ManagedRunFailure = {
  kind: "custody-unreadable",
  title: "Part of this exchange's stored copy could not be read",
  message:
    "This browser could not read this exchange's stored copy, so the run " +
    "stopped before reading your file and nothing left this device. Reload " +
    "the list and open it again.",
  recovery: "none",
};

/** The benign "already running elsewhere" state: another tab or a scheduled run holds
 * the single-writer lock. Not a failure of this run. */
const ALREADY_RUNNING_FAILURE: ManagedRunFailure = {
  kind: "already-running",
  title: "This exchange is already running",
  message:
    "A run for this exchange is already in progress in another tab or a " +
    "scheduled run on this device. Wait for it to finish, then try again.",
  recovery: "wait",
};

/** The benign state of a run this window's re-invite or relay enrollment
 * stopped while it waited for its partner: before the rotation-in-flight
 * marker, so no key exchange ran and nothing of the run was recorded. */
const STOPPED_FAILURE: ManagedRunFailure = {
  kind: "stopped",
  title: "This run was stopped",
  message:
    "You stopped this run before anything was exchanged. Run it again when " +
    "you are ready.",
  recovery: "none",
};

/** What the no-show state says over either channel. */
const MISSED_MESSAGE =
  "Your partner did not connect, so nothing was exchanged and none of your " +
  "records left this device. Agree on a time with your partner and run it " +
  "again.";

/** The benign no-show state: the run spent its whole wait on the partner's runner
 * and never connected, so no handshake ran and none of this party's records
 * left this device; the wait itself reached the coordination server or the
 * SFTP server. Not the transport copy, which would send the operator to check
 * their own connection. Recovery is `"none"`: nothing here is decided again,
 * and the run control is not gated by a classified state, so the operator runs
 * it again once their partner is ready.
 *
 * This copy is a WebRTC run's; {@link SFTP_MISSED_FAILURE} is an SFTP run's.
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
  message:
    `${MISSED_MESSAGE} ${RAN_ELSEWHERE_IMPORT_REMEDY} ` +
    "If this keeps happening at agreed times, re-invite your partner.",
  recovery: "none",
};

/** {@link MISSED_FAILURE} for a run whose meeting point does not derive from
 * the secret ({@link meetingPointFromSecret}), so an import or a re-invite
 * would not bring the partner. */
const SFTP_MISSED_FAILURE: ManagedRunFailure = {
  ...MISSED_FAILURE,
  message: MISSED_MESSAGE,
};

/** The benign input state's copy. Fixed and non-oracular: an input rejection's
 * partner-influenced detail (the unsatisfied field names) is never echoed. */
const INPUT_FAILURE: ManagedRunFailure = {
  kind: "input",
  title: INPUT_FAILURE_TITLE,
  message:
    "The input file is missing, unreadable, or lacks the columns this " +
    `exchange needs. Check the file (${MANAGED_INPUT_FILE_NAME} in this ` +
    "exchange's folder, where it has one) and try again.",
  recovery: "retry",
};

/** The input state where an attended run was not allowed to edit the working
 * folder. Choosing the folder again comes first because a permission that
 * already reads as denied shows no prompt on a re-run. */
const INPUT_PERMISSION_FAILURE_READWRITE: ManagedRunFailure = {
  ...INPUT_FAILURE,
  message:
    "This site was not allowed to edit the folder, so your file was not read " +
    "and nothing left this device. Choose the folder again, or run again and " +
    "allow access.",
};

/** The input state where a scheduled run's standing permission to read the
 * working folder lapsed. A scheduled run only ever queries and never prompts,
 * so the remedy names no browser prompt: running the exchange attended, where
 * the browser may still offer one, or choosing the folder again. */
const INPUT_PERMISSION_FAILURE_READ: ManagedRunFailure = {
  ...INPUT_FAILURE,
  message:
    "This site's permission to read the folder lapsed, so your file was not " +
    "read and nothing left this device. Run it yourself, or choose the " +
    "folder again.",
};

/** Which input state a launch error lands on: the one naming the file the run
 * looked for and the folder it looked in, where the working folder held no file
 * under the conventioned name; the permission state -- by the failed access's
 * mode, since an attended edit request and a scheduled read query fail into
 * different remedies -- where the folder's permission was refused; and the
 * fixed input copy otherwise. Both names are the operator's own -- the one
 * fixed name and the folder they chose -- so naming them echoes nothing a
 * partner wrote. */
function inputFailure(error: unknown): ManagedRunFailure {
  if (
    !(error instanceof ManagedInputError) ||
    error.rejection.reason !== "acquire"
  )
    return INPUT_FAILURE;
  if (error.rejection.cause instanceof HandlePermissionError)
    return error.rejection.cause.mode === "readwrite"
      ? INPUT_PERMISSION_FAILURE_READWRITE
      : INPUT_PERMISSION_FAILURE_READ;
  if (!(error.rejection.cause instanceof ManagedInputFileMissingError))
    return INPUT_FAILURE;
  const { fileName, folderName } = error.rejection.cause;
  return {
    ...INPUT_FAILURE,
    message:
      `The folder "${folderName}" has no file named ${fileName}, so the run ` +
      `stopped before connecting and nothing left this device. Put your ` +
      `input there as ${fileName}, or choose another folder.`,
  };
}

/** The benign linkage-shortfall state: the file was read and cannot supply
 * every linkage key the standing terms declare, so the run stopped before
 * connecting. Fixed and non-oracular like the input state's: the shortfall
 * names partner-authored keys and fields, and the copy states the condition
 * instead. Not the retry state -- the same file refuses identically, so the
 * only ways forward are a conforming file or terms agreed on with the partner.
 * The recorded tier reaches it too, so an unattended run's shortfall is
 * classified here rather than through the input state's re-pick. */
const TERMS_SHORTFALL_FAILURE: ManagedRunFailure = {
  kind: "terms-shortfall",
  title: TERMS_SHORTFALL_FAILURE_TITLE,
  message:
    "Your input file cannot supply every agreed linkage key, so the run " +
    "stopped and nothing left this device. Use a file that can, or set the " +
    "exchange up again.",
  recovery: "restate",
};

/** The benign terms-change state with a proposal stored for the exchange: the
 * partner's linkage terms changed, the run did not take them on, and the
 * change waits on this device for the operator's decision. Its copy claims
 * nothing about what this run sent: the terms exchange that meets the change
 * runs past the data-exchange boundary this model gates such claims on. Not
 * the retry state -- the same terms refuse identically -- and its way forward
 * is the run surface's own terms-change panel, so the alert offers no
 * recovery of its own. */
export const TERMS_CHANGE_FAILURE: ManagedRunFailure = {
  kind: "terms-change",
  title: TERMS_CHANGE_FAILURE_TITLE,
  message:
    "Your partner's linkage terms changed and this run did not take them on. " +
    "Runs stop until you apply the change or your partner returns to the " +
    "agreed terms.",
  recovery: "none",
};

/** The benign terms-change state with no proposal stored: the operator
 * declined the change, at the question or on the panel, or the proposal could
 * not be kept. No change waits to be applied, and the next run the operator
 * starts asks about the change again, so running again is the way forward. */
export const TERMS_CHANGE_DECLINED_FAILURE: ManagedRunFailure = {
  kind: "terms-change",
  title: TERMS_CHANGE_FAILURE_TITLE,
  message:
    "Your partner's linkage terms changed and the change was declined, so " +
    "this exchange is unchanged. Run it again to see the change and accept " +
    "or decline it.",
  recovery: "retry",
};

/** The state after the operator accepted the partner's changed terms that this
 * run could not continue under: the stored exchange holds them, and the next
 * run exchanges under them. Retryable in place: running again is the whole of
 * the way forward. */
export const TERMS_CHANGE_TAKEN_ON_FAILURE: ManagedRunFailure = {
  kind: "terms-change",
  title: "Run the exchange again",
  message:
    "Your partner's changed linkage terms were saved to this exchange, so " +
    "this run stopped before any linkage key or data moved. Run the exchange " +
    "again to use them.",
  recovery: "retry",
};

function termsChangeTakenOnKeyOffFailure(
  reason: MatchingKeyUnavailableReason,
): ManagedRunFailure {
  return {
    ...TERMS_CHANGE_TAKEN_ON_FAILURE,
    message:
      `${TERMS_CHANGE_TAKEN_ON_FAILURE.message} ` +
      matchingKeyTurnedOffNotice(reason, "did"),
  };
}

const TERMS_CHANGE_TAKEN_ON_KEY_OFF_FAILURES: Record<
  MatchingKeyUnavailableReason,
  ManagedRunFailure
> = {
  "count-only": termsChangeTakenOnKeyOffFailure("count-only"),
  "single-pass": termsChangeTakenOnKeyOffFailure("single-pass"),
  "no-output": termsChangeTakenOnKeyOffFailure("no-output"),
};

/**
 * {@link TERMS_CHANGE_TAKEN_ON_FAILURE}, naming the matched-key column the
 * saved terms turned off, if they did.
 */
export function termsChangeTakenOnFailure(
  matchingKeyTurnedOff: MatchingKeyUnavailableReason | undefined,
): ManagedRunFailure {
  return matchingKeyTurnedOff === undefined
    ? TERMS_CHANGE_TAKEN_ON_FAILURE
    : TERMS_CHANGE_TAKEN_ON_KEY_OFF_FAILURES[matchingKeyTurnedOff];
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

/** The shortfall state for an input whose whole header read as ONE column: the
 * shape a file separated by something other than the delimiter this exchange
 * reads it by comes out as ({@link ../psi/managed/managedInputGuard.ts}). The
 * terms are not the operator's problem here, so the copy states the reading and
 * the remedy every managed surface states for it
 * ({@link SINGLE_COLUMN_DELIMITER_REMEDY}) rather than the agreed keys. A
 * record's delimiter is fixed for the partnership, so neither way out is a
 * retry, and the state keeps the shortfall tier's recovery.
 *
 * Reached from the live launch error, which holds the reading, and from a
 * record whose shortfall stamp holds it
 * ({@link ../psi/managed/managedExchangeRecord.ts}, `singleColumnInput`). */
const SINGLE_COLUMN_SHORTFALL_FAILURE: ManagedRunFailure = {
  kind: "terms-shortfall",
  title: TERMS_SHORTFALL_FAILURE_TITLE,
  message:
    "Your input file was read as a single column, so the run stopped before " +
    "connecting and nothing left this device. " +
    SINGLE_COLUMN_DELIMITER_REMEDY,
  recovery: "restate",
};

/** Which shortfall state a launch error lands on: the single-column reading where
 * the input guard's own rejection holds it, the fixed shortfall copy otherwise --
 * the run boundary's refusal reports no column count for this state to read. */
function shortfallFailure(error: unknown): ManagedRunFailure {
  return error instanceof ManagedInputError &&
    error.rejection.reason === "columns" &&
    error.rejection.singleColumn
    ? SINGLE_COLUMN_SHORTFALL_FAILURE
    : TERMS_SHORTFALL_FAILURE;
}

const TOO_LARGE_RETRY_NOTE =
  "Running it again with the same files stops the same way - this is not a " +
  "connection problem.";

/** The benign too-large state read back from a record. The record holds no
 * count, so this copy states no size; a live launch shows the refusal's own
 * message instead ({@link tooLargeFailure}). Not the retry state -- the same
 * files refuse identically. */
function recordedTooLargeFailure(reading: TooLargeReading): ManagedRunFailure {
  return {
    kind: "too-large",
    title: tooLargeFailureTitle(reading),
    message:
      `The last run stopped because ${TOO_LARGE_SET_SOURCE} ` +
      `${tooLargeSetProblem(reading)}, so it was not sent. ` +
      `${TOO_LARGE_RETRY_NOTE} ${TOO_LARGE_REMEDY}`,
    recovery: "split",
  };
}

/** The too-large state for THIS run's refusal: the refusal's message states the
 * set's size and the bound, or that the first-round count could not be taken
 * and why, and with this app's remedy it is the state's whole message. The titles are the
 * one-shot seats' own for the same refusal. */
function tooLargeFailure(error: unknown): ManagedRunFailure {
  if (!isSetTooLargeError(error)) return recordedTooLargeFailure({});
  return {
    ...recordedTooLargeFailure(tooLargeReadingOf(error)),
    message: webFailureMessage(error),
  };
}

/** The benign state of a run stopped because the partner's set for a linkage
 * key holds more values than this browser can match. The record holds no
 * count, so this copy states neither figure; a live launch this browser
 * refused shows the refusal's own message instead
 * ({@link partnerSetTooLargeFailure}). Not the retry state -- the same partner
 * input refuses identically. */
const RECORDED_PARTNER_SET_TOO_LARGE_FAILURE: ManagedRunFailure = {
  kind: "partner-set-too-large",
  title: PARTNER_SET_TOO_LARGE_TITLE,
  message:
    `The last run stopped because ${PARTNER_SET_TOO_LARGE_PROBLEM}. ` +
    "Running it again stops the same way until your partner's input is " +
    `smaller. ${PARTNER_SET_TOO_LARGE_REMEDY}`,
  recovery: "split",
};

/** The partner-set-too-large state for THIS run: where this browser refused,
 * the refusal's message states the partner's count, this browser's ceiling,
 * and the remedy, so it is the state's whole message; where the partner
 * stopped the run, its abort states no figure, so the recorded copy stands. */
function partnerSetTooLargeFailure(error: unknown): ManagedRunFailure {
  if (!(error instanceof RoundCapacityError))
    return RECORDED_PARTNER_SET_TOO_LARGE_FAILURE;
  return {
    ...RECORDED_PARTNER_SET_TOO_LARGE_FAILURE,
    message: sanitizeErrorForDisplay(error),
  };
}

/** The benign state of a run stopped because the partner's run refused to
 * send its set for a cause other than its size. The partner's abort states
 * only that it refused, so a live launch and the record read back show the
 * same copy. Not the retry state -- the partner's run refuses identically. */
const PARTNER_REFUSED_SET_FAILURE: ManagedRunFailure = {
  kind: "partner-refused-set",
  title: PARTNER_REFUSED_SET_TITLE,
  message:
    `The last run stopped because ${PARTNER_REFUSED_SET_PROBLEM}. ` +
    "Running it again stops the same way until your partner fixes the " +
    `cause. ${PARTNER_REFUSED_SET_REMEDY}`,
  recovery: "ask-partner",
};

/** The Tier-1 state of a run stopped because the partner could not save the
 * new secret this device had saved, so the two now hold different secrets. A
 * live launch and the record read back show the same copy. Where the record
 * holds a previous secret the next run would offer, that run meets the
 * partner under it, so the copy says so and offers the re-invite for the runs
 * that cannot; otherwise only a re-invite reconnects the two
 * ({@link partnerStorageReach}). The record's standing condition keeps this
 * state across the no-shows and failed handshakes of the runs after it, so
 * the copy names "a run" rather than the last one. */
function partnerStorageFailure(
  record: ManagedExchangeRecord,
  now: number,
): ManagedRunFailure {
  const stopped = `A run stopped because ${PARTNER_SECRET_NOT_SAVED_PROBLEM}.`;
  if (partnerStorageReach(record, now) === "kept")
    return {
      kind: "partner-storage",
      title: PARTNER_SECRET_NOT_SAVED_TITLE,
      message: `${stopped} ${partnerSecretNotSavedKeptRemedy(record.side)}`,
      recovery: "reinvite",
      reinvite: "if-runs-keep-failing",
    };
  return {
    kind: "partner-storage",
    title: PARTNER_SECRET_NOT_SAVED_TITLE,
    message:
      partnerStorageReach(record, now) === "not-kept-after-success"
        ? `${stopped} It needs a fresh invitation, which keeps your terms ` +
          "and gives the exchange a new secret."
        : `${stopped} No run can reach your partner until the exchange ` +
          "gets a fresh invitation, which keeps your terms and gives it a " +
          "new secret.",
    recovery: "reinvite",
  };
}

/** The benign state of a run stopped because the partner's run refused this
 * exchange's linkage terms as differing from its own, at the terms exchange
 * before any linkage key or data moved. The same copy as the one-shot
 * exchange's alert for the partner's side, with the step this exchange's page
 * offers. Not the retry state -- the same terms refuse identically -- and its
 * way forward is the page's Change terms section, so the alert offers no
 * recovery of its own. Its copy attests non-disclosure, so the recorded tier
 * is gated ({@link MANAGED_RUN_NON_DISCLOSURE_ATTESTATION}); the live reading
 * is not, since the error's mark is set only at the terms exchange. */
const PARTNER_REFUSED_TERMS_FAILURE: ManagedRunFailure = {
  kind: "partner-refused-terms",
  title: TERMS_DIFFERENCE_TITLE,
  message: `${TERMS_DIFFERENCE_PROBLEM.partner} ${PARTNER_REFUSED_TERMS_REMEDY}`,
  recovery: "none",
};

/** The benign state of a run stopped because this party refused what its
 * partner sent ({@link PARTNER_PROTOCOL_REFUSAL_TITLE}), in `copy`: a live
 * launch's read off its error ({@link partnerProtocolRefusalCopy}), or the
 * record's ({@link RECORDED_PARTNER_PROTOCOL_REFUSAL_FAILURE}). */
function partnerProtocolRefusalFailure(copy: {
  title: string;
  problem: string;
  remedy: string;
}): ManagedRunFailure {
  return {
    kind: "partner-protocol-refusal",
    title: copy.title,
    message: partnerProtocolRefusalMessage("The last run", copy),
    recovery: "ask-partner",
  };
}

/** The recorded state of a run whose partner sent nothing during matching for
 * as long as the run waits ({@link recordedPartnerStoppedRespondingMessage}),
 * retried in place. */
function recordedPartnerStoppedRespondingFailure(
  record: ManagedExchangeRecord,
): ManagedRunFailure {
  return {
    kind: "partner-stopped-responding",
    title: PARTNER_STOPPED_RESPONDING_TITLE,
    message: recordedPartnerStoppedRespondingMessage(
      record.exchangeFile.connection.channel,
    ),
    recovery: "retry",
  };
}

/** The state of a run whose split encryption stopped on a PSI worker that
 * reported no progress, live or recorded: retried in place. */
const SHARD_STALLED_FAILURE: ManagedRunFailure = {
  kind: "shard-stalled",
  title: SHARD_STALLED_TITLE,
  message: SHARD_STALLED_MESSAGE,
  recovery: "retry",
};

/** The state of a run refused because its partner's first message of matching
 * was its local-fault abort, live or recorded: settled with the partner, as
 * the protocol refusal it is raised as. */
const PARTNER_STOP_AT_MATCHING_START_FAILURE: ManagedRunFailure = {
  kind: "partner-stop-at-matching-start",
  title: PARTNER_STOP_AT_MATCHING_START_TITLE,
  message: PARTNER_STOP_AT_MATCHING_START_MESSAGE,
  recovery: "ask-partner",
};

/** The state of a live run the partner stopped over this party's signing
 * certificate: the catalog's sentence for the refusal, then this app's step,
 * which differs for an exchange that signs, whose certificate the partner
 * pinned another fingerprint for. Not the retry state: the same partner refuses
 * identically until one side changes how it signs. */
function partnerRefusedCertificateFailure(
  cause: FailureCauseOfKind<"partner-refused-certificate">,
): ManagedRunFailure {
  const divergent = cause.certificate === "divergent";
  return {
    kind: "partner-refused-certificate",
    title: divergent
      ? PARTNER_PINNED_OTHER_FINGERPRINT_TITLE
      : PARTNER_REFUSED_CERTIFICATE_TITLE,
    message:
      `${failureCauseSentence(cause)} Running it again stops the same way. ` +
      (divergent
        ? PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY
        : RECURRING_CERTIFICATE_REMEDY),
    recovery: "ask-partner",
  };
}

/** The state of a live run this browser ended because the data channel its
 * partner opened can lose or reorder a message: the catalog's sentence for the
 * refusal, then the step. Not the retry state: the partner's software opens
 * the channel the same way at every run. */
function partnerChannelNotReliableFailure(
  cause: FailureCauseOfKind<"partner-channel-not-reliable">,
): ManagedRunFailure {
  return {
    kind: "partner-channel-not-reliable",
    title: PARTNER_CHANNEL_NOT_RELIABLE_TITLE,
    message: `${failureCauseSentence(cause)} ${PARTNER_CHANNEL_NOT_RELIABLE_REMEDY}`,
    recovery: "ask-partner",
  };
}

/** {@link partnerChannelNotReliableFailure} read back from the record, which
 * holds the kind and no free text: the cause carries no parameter, so the
 * state is the one the live run shows. */
const RECORDED_PARTNER_CHANNEL_NOT_RELIABLE_FAILURE: ManagedRunFailure =
  partnerChannelNotReliableFailure({ kind: "partner-channel-not-reliable" });

/** {@link partnerRefusedCertificateFailure} read back from the record, which
 * does not hold which refusal it was: an exchange that signs presents a
 * certificate, so its partner refused another fingerprint, and one that signs
 * nothing was refused for signing nothing. */
function recordedPartnerRefusedCertificateFailure(
  record: ManagedExchangeRecord,
): ManagedRunFailure {
  const signs = managedSigningFingerprint(record) !== undefined;
  return {
    kind: "partner-refused-certificate",
    title: signs
      ? PARTNER_PINNED_OTHER_FINGERPRINT_TITLE
      : PARTNER_REFUSED_CERTIFICATE_TITLE,
    message:
      "The last run stopped because " +
      (signs
        ? PARTNER_PINNED_OTHER_FINGERPRINT_PROBLEM
        : PARTNER_REFUSED_CERTIFICATE_PROBLEM) +
      ". Running it again stops the same way. " +
      (signs
        ? PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY
        : RECURRING_CERTIFICATE_REMEDY),
    recovery: "ask-partner",
  };
}

/** The state of a run of an exchange that signs, stopped because this browser
 * refused the certificate the partner presented, live or recorded. Raised at
 * the terms exchange, before any linkage key or data moves, and not the retry
 * state: the same certificate refuses identically until the pin or the
 * partner's signing changes. Where the partner presented a certificate other
 * than the pin (`refused`) and `record` still pins `refused.pinned`, the
 * state names both fingerprints and the trust step bound to the presented
 * one, after the step back to the current identity where the presented one is
 * the record's replaced fingerprint; once `record` pins that one, it is the
 * retry state. A live refusal of a certificate failing a check every pinned
 * certificate has to pass names that check. No state here
 * names a new invitation, which leaves the pin as it is. */
function refusedPartnerCertificateFailure(
  record: ManagedExchangeRecord,
  refused: DivergentPartnerCertificate | undefined,
  condition?: ReturnType<typeof partnerCertificateCondition>,
): ManagedRunFailure {
  const stopped =
    "It stopped before any linkage key or data was sent. Running it again " +
    "stops the same way. ";
  const trust =
    refused === undefined
      ? undefined
      : partnerCertificateTrust(record, refused);
  if (refused !== undefined && trust === "trustable") {
    const replacedOn = replacedPartnerCertificateOn(record, refused);
    return {
      kind: "refused-partner-certificate",
      title: DIVERGENT_PARTNER_CERTIFICATE_TITLE,
      message:
        `The run stopped because ${DIVERGENT_PARTNER_CERTIFICATE_PROBLEM}. ` +
        stopped +
        (replacedOn === undefined
          ? TRUST_PRESENTED_FINGERPRINT_STEP
          : replacedPartnerCertificateStep(replacedOn)),
      recovery: "trust-certificate",
      partnerCertificate: refused,
    };
  }
  if (trust === "trusted")
    return {
      kind: "refused-partner-certificate",
      title: DIVERGENT_PARTNER_CERTIFICATE_TITLE,
      message:
        `The run stopped because ${DIVERGENT_PARTNER_CERTIFICATE_PROBLEM}. ` +
        TRUSTED_PARTNER_CERTIFICATE_STEP,
      recovery: "retry",
    };
  const failedCheck =
    condition === "unverified" || condition === "unauthorizedIdentity"
      ? PARTNER_CERTIFICATE_CHECK_FAILURE[condition]
      : undefined;
  return {
    kind: "refused-partner-certificate",
    title: REFUSED_PARTNER_CERTIFICATE_TITLE,
    message:
      "The run stopped because " +
      `${failedCheck?.problem ?? REFUSED_PARTNER_CERTIFICATE_PROBLEM}. ` +
      stopped +
      (failedCheck?.remedy ?? REFUSED_PARTNER_CERTIFICATE_REMEDY),
    recovery: "ask-partner",
  };
}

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
    failure: refusedPartnerCertificateFailure(record, refused),
    refused,
  };
}

/** The state of a run of an exchange that signs, stopped at the terms
 * exchange because the partner presented no signing certificate, live or
 * recorded. Not the retry state, and no re-invite: a new invitation meets the
 * same refusal until the partner signs or this exchange stops signing. */
function partnerStoppedSigningFailure(
  opening: "The run" | "The last run",
): ManagedRunFailure {
  return {
    kind: "partner-stopped-signing",
    title: PARTNER_STOPPED_SIGNING_TITLE,
    message:
      `${opening} stopped because ${PARTNER_STOPPED_SIGNING_PROBLEM}. It ` +
      "stopped before any linkage key or data was sent. Running it again " +
      `stops the same way. ${PARTNER_STOPPED_SIGNING_REMEDY}`,
    recovery: "ask-partner",
  };
}

/** The state of a run of an exchange that signs, stopped before connecting
 * because this browser holds no usable identity under the fingerprint the
 * exchange signs with, as a live launch reads it off its error. Not the retry
 * state: the run stops the same way until the identity is loaded here. */
function signingIdentityMissingFailure(
  fingerprint: string,
  record: ManagedExchangeRecord,
): ManagedRunFailure {
  return {
    kind: "signing-identity-missing",
    title: SIGNING_IDENTITY_MISSING_TITLE,
    message: signingIdentityMissingMessage(
      fingerprint,
      record.side ?? "inviter",
    ),
    recovery: "none",
  };
}

/** {@link signingIdentityMissingFailure} read back from the record, which
 * keeps no fingerprint from the run: the setting may have changed or the
 * identity been loaded since, so the copy is in the past tense. */
function recordedSigningIdentityMissingFailure(
  record: ManagedExchangeRecord,
): ManagedRunFailure {
  return {
    kind: "signing-identity-missing",
    title: RECORDED_SIGNING_IDENTITY_MISSING_TITLE,
    message: recordedSigningIdentityMissingMessage(
      managedSigningFingerprint(record) !== undefined,
      record.side ?? "inviter",
    ),
    recovery: "none",
  };
}

/** The state of a run that stopped before connecting because it could not
 * mint from its own relay's provider TURN key, as a live launch reads it off
 * the error: the catalog's sentence naming the provider and any HTTP status it
 * answered, with this app's remedy for its catalog cause, or the missing
 * token's own step. Retried in place only where running again can change the
 * outcome; a missing token or a refused token or key id fails the same way
 * until the setting changes. */
function turnProviderFailure(error: ProviderTurnMintError): ManagedRunFailure {
  const name = TURN_PROVIDER_NAMES[error.provider];
  const titles: Record<ProviderTurnMintError["failure"], string> = {
    "no-token": `No API token is saved for this exchange's ${name} TURN key`,
    "key-refused": turnKeyRefusedTitle(error.provider),
    "not-issued": turnCredentialNotMintedTitle(error.provider),
  };
  return {
    kind: "turn-provider-credential",
    title: titles[error.failure],
    message:
      "The run stopped before connecting to your partner. " +
      webFailureMessage(error),
    recovery: error.retryable ? "retry" : "none",
  };
}

/** {@link turnProviderFailure} read back from the record, which holds only
 * that the token was missing or refused: the copy names both, and the
 * provider where the exchange still names one. */
function recordedTurnProviderFailure(
  record: ManagedExchangeRecord,
): ManagedRunFailure {
  const provider = record.ownRelay?.provider?.provider;
  const key =
    provider === undefined
      ? "this exchange's relay provider TURN key"
      : `this exchange's ${TURN_PROVIDER_NAMES[provider]} TURN key`;
  return {
    kind: "turn-provider-credential",
    title: TURN_PROVIDER_CREDENTIAL_FAILURE_TITLE,
    message:
      "The last run stopped before connecting to your partner: this browser " +
      `had no API token saved for ${key}, or the provider refused its key ` +
      "id or API token. Running it again stops the same way. Check both " +
      "under Connection settings on this exchange's page, then run it again.",
    recovery: "none",
  };
}

/** {@link partnerProtocolRefusalFailure} read back from the record. */
const RECORDED_PARTNER_PROTOCOL_REFUSAL_FAILURE = partnerProtocolRefusalFailure(
  {
    title: PARTNER_PROTOCOL_REFUSAL_TITLE,
    problem: PARTNER_PROTOCOL_REFUSAL_PROBLEM,
    remedy: RECORDED_PARTNER_PROTOCOL_REFUSAL_REMEDY,
  },
);

/** The state of a run that stopped before connecting because its relay's
 * registrar did not confirm the registration the record held as pending. The
 * error's own message names the registrar, its answer, and the next step: a
 * retry where the registrar did not answer, owner-token re-enrollment where it
 * refused. */
function relayRegistrationFailure(error: unknown): ManagedRunFailure {
  return {
    kind: "relay-registration",
    title: "The relay registrar did not confirm this exchange's relay key",
    message: sanitizeErrorForDisplay(error),
    recovery:
      error instanceof ManagedRelayRegistrationError &&
      error.outcome.kind === "unavailable"
        ? "retry"
        : "none",
  };
}

/** The Tier-1 recorded persist-failure state: the last run rotated the secret but
 * could not save it, which can leave the two parties on different secrets. Plain,
 * specific copy naming re-invite -- the record's own bookkeeping explains the
 * failure. This is the one-sided persist alone: the other local-storage refusal a
 * run can meet rotates nothing and is treated as {@link NOT_RUNNABLE_FAILURE}. */
const STORAGE_FAILURE: ManagedRunFailure = {
  kind: "storage",
  title: STORAGE_FAILURE_TITLE,
  message:
    "The last run could not save its new secret on this device, so you and " +
    "your partner may now hold different secrets. Re-invite your partner.",
  recovery: "reinvite",
};

/** {@link STORAGE_FAILURE} for a run whose partner saved first and completed
 * the key exchange under its previous secret, which shows it keeps one, so
 * the next run can meet it under the secret this run used, as the command
 * line's responder decides: read off a live launch's
 * {@link RotationPersistError.nextRunHeals}, or off the record
 * ({@link storageReach}). Where the failed save shows nothing of what the
 * partner kept (`"next-run-may-heal"`), the next run may still reach it. */
function storageNextRunFailure(
  reach: "next-run-heals" | "next-run-may-heal",
  side: ManagedExchangeRecord["side"],
): ManagedRunFailure {
  const next =
    reach === "next-run-heals"
      ? PARTNER_KEPT_SECRET_NEXT_RUN_REACHES
      : PARTNER_MAY_HAVE_SECRET_NEXT_RUN_MAY_REACH;
  return {
    ...STORAGE_FAILURE,
    message:
      "The last run could not save its new secret on this device. " +
      `${next} ${reinviteIfRunsKeepFailing(side)}`,
    reinvite: "if-runs-keep-failing",
  };
}

/** The {@link STORAGE_FAILURE} variant `record` calls for. */
function recordedStorageFailure(
  record: ManagedExchangeRecord,
): ManagedRunFailure {
  const reach = storageReach(record);
  return reach === "next-run-heals" || reach === "next-run-may-heal"
    ? storageNextRunFailure(reach, record.side)
    : STORAGE_FAILURE;
}

/** The Tier-1 interrupted-rotation state: a key exchange began and did not save
 * its rotated secret on this device, and a run since then did not meet the
 * partner -- the pattern a secret the partner saved and this device did not
 * produces, since the rendezvous derives from the secret. Plain copy naming
 * re-invite, with no attack checklist: it is read only beside a no-show, never
 * beside a handshake that failed closed. */
const PARTIAL_ROTATION_FAILURE: ManagedRunFailure = {
  kind: "partial-rotation",
  title: PARTIAL_ROTATION_FAILURE_TITLE,
  message:
    "A run stopped before saving the new secret, and a later " +
    "run did not reach your partner, who probably has a secret this device " +
    "lacks. Re-invite your partner.",
  recovery: "reinvite",
};

/** The Tier-1 restore/import state: this exchange was restored from a backup or
 * key file and has not successfully run since, so it may be one the partnership
 * has already moved past. Read beside a failed-closed handshake and beside a
 * no-show after the import. Plain, specific copy naming the newest copy and
 * re-invite -- no attack checklist. */
const IMPORTED_FAILURE: ManagedRunFailure = {
  kind: "imported",
  title: IMPORTED_FAILURE_TITLE,
  message:
    "No run has succeeded since this exchange was restored, so it may be out " +
    `of date. ${IMPORTED_FAILURE_REMEDY} to reconnect.`,
  recovery: "reinvite",
};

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

/** The opening sentence of the transport and missed states. */
const RUN_NOT_COMPLETED =
  "This run could not be completed - usually a temporary connection problem " +
  "rather than an issue with your data.";

/** The recorded transport state: a connection or data-exchange drop, not a
 * failed-closed handshake. Fixed, friendly copy, which accounts for nothing
 * about why this run stopped; the error itself reaches the operator escaped, in
 * the labelled block beneath that copy ({@link MANAGED_RUN_CAUSE_PLACEMENT}).
 * A temporary connection problem, retried in place. */
const TRANSPORT_FAILURE: ManagedRunFailure = {
  kind: "transport",
  title: "The run could not be completed",
  message:
    `${RUN_NOT_COMPLETED} Try again; if it keeps failing, ` +
    "re-invite your partner.",
  recovery: "retry",
};

/** A recorded `"missed"` outcome read as a launch failure over WebRTC: the
 * transport copy, with the import a copy run elsewhere needs ahead of its
 * re-invite. */
const RECORDED_MISSED_FAILURE: ManagedRunFailure = {
  ...TRANSPORT_FAILURE,
  message:
    `${RUN_NOT_COMPLETED} ${RAN_ELSEWHERE_IMPORT_REMEDY} ` +
    "Otherwise try again; if it keeps failing, re-invite your partner.",
};

/** The step that gives this side another name. This app has no control for
 * `peer_id`, and an import of the files refuses while the exchange they came
 * from is still saved here. */
const CHANGE_NAME_ON_THIS_SIDE =
  "To change this side's name instead, download the two files under " +
  `"${COMMAND_LINE_EXPORT_HEADING}" on this exchange's page, change ` +
  "peer_id in the alcove.yaml, remove this exchange from this browser, and " +
  "import both files.";

/** The state of an SFTP run that found a file with this side's own name in
 * the exchange folder, as it started or while it waited, or `undefined` for
 * any other failure. Only a record whose imported alcove.yaml sets `peer_id`
 * reaches it. */
function sharedNameFailure(error: unknown): ManagedRunFailure | undefined {
  const cause = failureCauseOf(error);
  const atEntry = cause?.kind === "shared-name-at-entry";
  if (
    !atEntry &&
    !(cause?.kind === "partner-never-arrived" && cause.sharedName === true)
  )
    return undefined;
  const step = sameNameStep("peer_id in your partner's alcove.yaml");
  return {
    kind: "shared-name",
    title: SHARED_NAME_TITLE,
    message:
      "The exchange folder holds a file with this side's name, so the run " +
      `stopped without meeting your partner. ${step}, then run again. ` +
      CHANGE_NAME_ON_THIS_SIDE +
      (atEntry ? ` ${OWN_LEFTOVER_FILES_STEP}, then run again.` : ""),
    recovery: "retry",
  };
}

/** The Tier-2 unexplained state: a handshake failed closed with no recorded benign
 * cause. This is the one failure that needs the operator's out-of-band confirmation
 * work, so the copy directs to the confirmation flow -- it names no benign cause and
 * invents no new security guidance. The forwardable message and the two-outcome gate
 * are composed in {@link ../psi/managedFailureConfirmation.ts}; this copy is the lead
 * the surface shows above them. */
const UNEXPLAINED_FAILURE: ManagedRunFailure = {
  kind: "unexplained",
  title: UNEXPLAINED_FAILURE_TITLE,
  message:
    "This run could not verify your partner: an ordinary problem on their " +
    "side, or a sign someone is interfering. Confirm with your partner " +
    "before you re-invite.",
  recovery: "confirm",
};

/** The surface state for a derived failure tier. The expired tier reads
 * `record.expires` to name the lapsed instant; the shortfall tier reads the
 * stamp's own `singleColumnInput` to choose between the delimiter remedy and
 * the agreed-keys copy; the terms-change tier reads whether `local` holds a
 * terms proposal; the transport and none tiers map to the generic transport copy.
 *
 * The missed tier does not use the no-show copy: that copy attests nothing left
 * this device for THIS failure, while a recorded `"missed"` outcome belongs to
 * whichever run stamped it (the bookkeeping write is best-effort, see {@link
 * ../psi/managedRun.ts}). It takes the transport copy, over WebRTC with the
 * import remedy a copy run elsewhere needs ({@link RECORDED_MISSED_FAILURE}).
 * The list and history surfaces (`savedExchangesModel`, `managedDetailModel`)
 * phrase a next-visit read of that outcome informationally.
 *
 * `"none"` and `"missed"` are handled explicitly since {@link
 * classifyManagedRunFailure} can route either tier here; {@link
 * managedRunFailureFromRecord}, the tests' entry from a record to a state,
 * filters both.
 * `now` decides whether the partner-storage tier's next run can still reach
 * the partner.
 * @internal exported for the unit test. */
export function managedRunTierFailure(
  tier: ManagedFailureTier,
  record: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number = Date.now(),
): ManagedRunFailure {
  switch (tier) {
    case "expired":
      // The expired tier only derives from a defined `expires` (the lapse check
      // requires it); an absent value here is a derivation bug, so this falls
      // back to the generic tier rather than fabricate an instant for the date
      // formatter.
      return record.expires !== undefined
        ? expiredFailure(record.expires)
        : TRANSPORT_FAILURE;
    case "input":
      return INPUT_FAILURE;
    case "terms-shortfall":
      return record.lastRun?.singleColumnInput === true
        ? SINGLE_COLUMN_SHORTFALL_FAILURE
        : TERMS_SHORTFALL_FAILURE;
    case "terms-change":
      return local?.termsProposal !== undefined
        ? TERMS_CHANGE_FAILURE
        : TERMS_CHANGE_DECLINED_FAILURE;
    case "partner-set-too-large":
      return RECORDED_PARTNER_SET_TOO_LARGE_FAILURE;
    case "partner-refused-set":
      return PARTNER_REFUSED_SET_FAILURE;
    case "partner-storage":
      return partnerStorageFailure(record, now);
    case "partner-refused-terms":
      return PARTNER_REFUSED_TERMS_FAILURE;
    case "partner-refused-certificate":
      return recordedPartnerRefusedCertificateFailure(record);
    case "partner-channel-not-reliable":
      return RECORDED_PARTNER_CHANNEL_NOT_RELIABLE_FAILURE;
    case "refused-partner-certificate":
      return refusedPartnerCertificateFailure(
        record,
        record.lastRun?.partnerCertificate,
      );
    case "partner-stopped-signing":
      return partnerStoppedSigningFailure("The last run");
    case "signing-identity-missing":
      return recordedSigningIdentityMissingFailure(record);
    case "turn-provider-credential":
      return recordedTurnProviderFailure(record);
    case "partner-protocol-refusal":
      return RECORDED_PARTNER_PROTOCOL_REFUSAL_FAILURE;
    case "partner-stop-at-matching-start":
      return PARTNER_STOP_AT_MATCHING_START_FAILURE;
    case "partner-stopped-responding":
      return recordedPartnerStoppedRespondingFailure(record);
    case "shard-stalled":
      return SHARD_STALLED_FAILURE;
    case "too-large":
      return recordedTooLargeFailure(record.lastRun ?? {});
    case "custody-unreadable":
      return RECORDED_CUSTODY_UNREADABLE_FAILURE;
    case "storage":
      return recordedStorageFailure(record);
    case "partial-rotation":
      return PARTIAL_ROTATION_FAILURE;
    case "imported":
      return IMPORTED_FAILURE;
    case "unexplained":
      return UNEXPLAINED_FAILURE;
    case "missed":
      return meetingPointFromSecret(record)
        ? RECORDED_MISSED_FAILURE
        : TRANSPORT_FAILURE;
    case "transport":
    case "none":
      return TRANSPORT_FAILURE;
  }
}

/** The tiers whose framing outranks the benign no-show reading: Tier-1 desync
 * signals the record already holds as the run launches, each recovered by
 * re-invite (see docs/MANAGED_EXCHANGE.md, "A missed window is neither desync
 * nor attack"). The Tier-2 unexplained framing is not here: no handshake ran,
 * so nothing failed closed.
 *
 * Hand-maintained, and unlike {@link MANAGED_RUN_NON_DISCLOSURE_ATTESTATION} not
 * bound to any tier's copy: this list rests on a ranking claim about which
 * framing outranks the no-show reading, and no tier's copy states that claim, so
 * there is no phrase for a check to hold it to. */
const MISSED_OUTRANKED_BY: ReadonlyArray<ManagedFailureTier> = [
  "expired",
  "storage",
  "partner-storage",
  "partial-rotation",
  "imported",
];

/** The no-show state, read against the desync evidence the record holds
 * ({@link MISSED_OUTRANKED_BY}) as of the launch
 * ({@link ManagedRunRecordReadings.atLaunch}) -- the reading this run's own
 * `"missed"` stamp cannot have erased, since that stamp replaces `lastRun` and
 * has no `failureKind`.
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
 * A storage condition a run has succeeded since ({@link storageReach}) does
 * not outrank the no-show: the success shows the two sides on one secret, so
 * the standing condition's own view states that beside a plain no-show. */
function missedFailure(
  atLaunch: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number,
): ManagedRunFailure {
  const tier = deriveManagedFailureTier(atLaunch, local, now);
  if (
    MISSED_OUTRANKED_BY.includes(tier) &&
    !(tier === "storage" && storageReach(atLaunch) === "succeeded-since")
  )
    return managedRunTierFailure(tier, atLaunch, local, now);
  if (!meetingPointFromSecret(atLaunch)) return SFTP_MISSED_FAILURE;
  if (importedSinceLastSuccess(local)) return IMPORTED_FAILURE;
  if (rotationInFlightUnansweredAtLaunch(atLaunch))
    return PARTIAL_ROTATION_FAILURE;
  return MISSED_FAILURE;
}

/** Where a tier's non-disclosure attestation -- the claim that THIS run stopped
 * before reading the input file and before connecting, so nothing left this
 * device -- is written for the operator to read.
 *
 * - `"alert-copy"` -- in the tier's own {@link ManagedRunFailure} title and
 *   message.
 * - `"none"` -- the tier states nothing about what this run disclosed. */
type NonDisclosureAttestationSite = "alert-copy" | "none";

/** Where each record-derived tier attests THIS run's non-disclosure, and so which
 * tiers give way to the generic tier once this run's data exchange has started
 * ({@link classifyManagedRunFailure}'s `dataExchangeStarted` boundary): a tier
 * attesting anywhere is gated, a `"none"` tier keeps its reading.
 *
 * Exhaustive over {@link ManagedFailureTier} rather than a list of the gated
 * tiers alone: a tier added to the union does not typecheck until it is
 * classified here, so copy attesting non-disclosure cannot arrive ungated. The
 * unit test holds every entry to the tier's rendered copy.
 *
 * `"missed"` is `"none"` because the recorded tier renders the generic transport
 * copy; the no-show copy that does attest is issued from the live error instead
 * ({@link missedFailure}). The re-invite, input, and unexplained tiers state
 * nothing about this run's disclosure.
 * @internal exported for the unit test. */
export const MANAGED_RUN_NON_DISCLOSURE_ATTESTATION: Readonly<
  Record<ManagedFailureTier, NonDisclosureAttestationSite>
> = {
  "custody-unreadable": "alert-copy",
  "terms-shortfall": "alert-copy",
  "too-large": "none",
  "terms-change": "none",
  "partner-set-too-large": "none",
  "partner-refused-set": "none",
  "partner-storage": "none",
  "partner-refused-terms": "alert-copy",
  "partner-refused-certificate": "none",
  "partner-channel-not-reliable": "alert-copy",
  "refused-partner-certificate": "alert-copy",
  "partner-stopped-signing": "alert-copy",
  "signing-identity-missing": "alert-copy",
  "turn-provider-credential": "alert-copy",
  "partner-protocol-refusal": "none",
  "partner-stop-at-matching-start": "none",
  "partner-stopped-responding": "none",
  "shard-stalled": "none",
  expired: "none",
  input: "none",
  missed: "none",
  storage: "none",
  "partial-rotation": "none",
  imported: "none",
  transport: "none",
  unexplained: "none",
  none: "none",
};

/** Whether a derived tier attests THIS run's non-disclosure, and so gives way to
 * the generic tier past the data-exchange boundary. */
function attestsNonDisclosure(tier: ManagedFailureTier): boolean {
  return MANAGED_RUN_NON_DISCLOSURE_ATTESTATION[tier] !== "none";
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
 * about why the run stopped: it states a connection problem and no more
 * ({@link TRANSPORT_FAILURE}), and its error is the partner- or network-written
 * text the label exists to attribute. Every other state's copy states the cause
 * itself, fixed and non-oracular by the decision each constant above records,
 * and the unexplained state withholds for the reason the seats withhold a
 * failed-closed handshake's message (docs/notes/reported-failure-cause.md). The
 * unreadable-custody state's error is a record id or a schema issue list,
 * internal names the operator cannot act on. The too-large state's live copy is
 * the refusal's own message ({@link tooLargeFailure}), so a second block would
 * repeat it, and so is the relay-registration state's
 * ({@link relayRegistrationFailure}), and the partner-set-too-large state's
 * ({@link partnerSetTooLargeFailure}). The partner-refused-terms state shows
 * the error as the one-shot exchange's terms alert does: the copy states the
 * refusal, and the error states the terms that differ or the reason the partner
 * gave, which no copy names. The shared-name state shows it for the files it
 * names. The partner-protocol-refusal state shows it as the
 * one-shot exchange's alert does too: the error names what in the partner's
 * data was refused, for the partner to act on.
 */
const MANAGED_RUN_CAUSE_PLACEMENT: Record<
  ManagedRunFailure["kind"],
  ManagedRunCausePlacement
> = {
  transport: "attributed",
  "partner-stopped-responding": "withheld",
  "partner-stop-at-matching-start": "withheld",
  "shard-stalled": "withheld",
  "partner-refused-terms": "attributed",
  "partner-protocol-refusal": "attributed",
  "custody-unreadable": "withheld",
  expired: "withheld",
  input: "withheld",
  "terms-shortfall": "withheld",
  "too-large": "withheld",
  "relay-registration": "withheld",
  "saved-address-refused": "withheld",
  "partner-file-too-old": "withheld",
  "earlier-attempt-file": "withheld",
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

/**
 * A classified state with `error` shown where `placement` puts it. The decision
 * is passed in rather than read here so it stays at the single site above and
 * this stays the mechanism: the escape at the display boundary, with the web
 * app's remedy for a catalog cause the error holds, and the empty
 * cause that gets no block promising an account the state has none of. A
 * rejection that is not an `Error` has no chain to show.
 *
 * @internal exported for the unit test.
 */
export function withShownCause(
  failure: ManagedRunFailure,
  error: unknown,
  placement: ManagedRunCausePlacement,
): ManagedRunFailure {
  const cause: string =
    placement === "attributed" && error instanceof Error
      ? webFailureMessage(error)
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
 * stalled split whose record did not take its stamp takes its own
 * ({@link SHARD_STALLED_FAILURE}). A partner who did not arrive, beside a file
 * of theirs too old for the run, takes {@link partnerFileTooOldCopy} where the
 * plain no-show copy would show, a run refused over its own earlier file
 * {@link earlierAttemptFileCopy}, and one that found a file with this side's
 * name {@link sharedNameFailure}.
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
 * it too ({@link MANAGED_RUN_NON_DISCLOSURE_ATTESTATION}).
 *
 * Whatever state it lands on, the launch error reaches the operator only
 * through {@link managedRunCausePlacement}. The transport state of a connection
 * that did not open with this site's relay switched off
 * (`failedWithDefaultRelayOff`) adds {@link MANAGED_DEFAULT_RELAY_OFF_REMEDY}
 * to its own copy.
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
  const shown = withShownCause(
    state,
    error,
    managedRunCausePlacement(state.kind),
  );
  return state.kind === "transport" && failedWithDefaultRelayOff(error)
    ? {
        ...shown,
        message: `${shown.message} ${MANAGED_DEFAULT_RELAY_OFF_REMEDY}`,
      }
    : shown;
}

/** What the transport state of a run that did not connect adds where the
 * exchange leaves this site's relay server off and could use it. */
export const MANAGED_DEFAULT_RELAY_OFF_REMEDY =
  "This exchange does not use this site's relay server. If a network " +
  "blocks direct connections, turn it on under Connection settings on this " +
  "exchange's page, then try again.";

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
  const benign = benignRerunOutcome(error, dataExchangeStarted);
  switch (benign) {
    case "expired":
      if (error instanceof ManagedExchangeExpiredError)
        return expiredFailure(error.expires);
      break;
    case "already-running":
      return ALREADY_RUNNING_FAILURE;
    case "stopped":
      return STOPPED_FAILURE;
    case "custody-unreadable":
      return NOT_RUNNABLE_FAILURE;
    case "input":
      return inputFailure(error);
    case "terms-shortfall":
      return shortfallFailure(error);
    case "missed": {
      const missed = missedFailure(records.atLaunch, local, now);
      const fileTooOld =
        missed.kind === "missed" ? partnerFileTooOldCopy(error) : undefined;
      return fileTooOld === undefined
        ? missed
        : { kind: "partner-file-too-old", ...fileTooOld, recovery: "retry" };
    }
    case "too-large":
      return tooLargeFailure(error);
    case "partner-set-too-large":
      return partnerSetTooLargeFailure(error);
    case "partner-refused-set":
      return PARTNER_REFUSED_SET_FAILURE;
    case "partner-storage":
      return partnerStorageFailure(records.afterRun, now);
    case "partner-refused-terms":
      return PARTNER_REFUSED_TERMS_FAILURE;
    case "partner-refused-certificate": {
      const cause = failureCauseOf(error);
      if (cause?.kind === "partner-refused-certificate")
        return partnerRefusedCertificateFailure(cause);
      break;
    }
    case "partner-channel-not-reliable": {
      const cause = failureCauseOf(error);
      if (cause?.kind === "partner-channel-not-reliable")
        return partnerChannelNotReliableFailure(cause);
      break;
    }
    case "partner-stopped-signing":
      return partnerStoppedSigningFailure("The run");
    case "refused-partner-certificate":
      return refusedPartnerCertificateFailure(
        records.afterRun,
        divergentPartnerCertificate(error),
        partnerCertificateCondition(error),
      );
    case "signing-identity-missing":
      if (error instanceof ManagedSigningIdentityMissingError)
        return signingIdentityMissingFailure(
          error.fingerprint,
          records.afterRun,
        );
      break;
    case "partner-protocol-refusal":
      if (isPartnerStopAtMatchingStart(error))
        return PARTNER_STOP_AT_MATCHING_START_FAILURE;
      return partnerProtocolRefusalFailure(partnerProtocolRefusalCopy(error));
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
    return turnProviderFailure(error);
  const { afterRun } = records;
  const tier = deriveManagedFailureTier(afterRun, local, now);
  if (
    tier === "storage" &&
    error instanceof RotationPersistError &&
    error.nextRunHeals
  )
    return storageNextRunFailure("next-run-heals", afterRun.side);
  const shownTier =
    dataExchangeStarted && attestsNonDisclosure(tier) ? "transport" : tier;
  const liveTransport =
    shownTier === "transport" || shownTier === "partner-stopped-responding";
  const stoppedResponding = liveTransport
    ? partnerStoppedRespondingCopy(error)
    : undefined;
  if (stoppedResponding !== undefined)
    return {
      kind: "partner-stopped-responding",
      ...stoppedResponding,
      recovery: "retry",
    };
  const earlierAttemptFile = liveTransport
    ? earlierAttemptFileCopy(error)
    : undefined;
  if (earlierAttemptFile !== undefined)
    return {
      kind: "earlier-attempt-file",
      ...earlierAttemptFile,
      recovery: "retry",
    };
  const sharedName = liveTransport ? sharedNameFailure(error) : undefined;
  if (sharedName !== undefined) return sharedName;
  if (shownTier === "transport" && isShardStalled(error))
    return SHARD_STALLED_FAILURE;
  return managedRunTierFailure(shownTier, afterRun, local, now);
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

/** Whether a classified failure is retryable in place: the input and transport
 * states put the file back or retry the connection; every other state's own
 * recovery is documented on its constant above. */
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
      "invitation names this exchange's coordination server.",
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
      "invitation names this exchange's SFTP server and relay.",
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
