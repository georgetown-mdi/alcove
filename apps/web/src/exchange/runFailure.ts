import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/core/failureCause";
import {
  InternalConsistencyError,
  LinkageTermsUnsatisfiableError,
  PeerAbortError,
  RoundCapacityError,
  isSetTooLargeError,
} from "@alcove/errors/errors";
import {
  PSI_SET_REFUSED_ABORT_REASON,
  PSI_SET_TOO_LARGE_ABORT_REASON,
} from "@alcove/core/partnerAbortFrame";
import {
  joinErrorCauseChain,
  sanitizeErrorChainLinks,
  sanitizeKeepingLineBreaks,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { PARTNER_REFUSED_EXIT_CODE } from "@alcove/cli-contract";
import { divergentPartnerCertificate } from "@alcove/core/exchange/signingChecks";
import { isPartnerProtocolRefusal } from "@alcove/core/failureClass";
import { termsDifferenceRefusedBy } from "@alcove/core/protocolSetup";

import {
  ACCEPTOR_DEFAULT_RELAY_OFF_REMEDY,
  INVITER_DEFAULT_RELAY_OFF_REMEDY,
} from "@psi/transport/defaultRelaySwitch";
import {
  BrowserSftpFileHandlingMismatchError,
  SFTP_FILE_HANDLING_MISMATCH_TITLE,
} from "@psi/transport/browserSftpFileHandlingMismatch";
import {
  COORDINATION_SERVER_CHANGED_REFUSAL,
  INVITATION_NOT_HELD_REFUSAL,
  MOUNTED_KEY_FILE_ABSENT_REFUSAL,
  MOUNTED_KEY_FILE_INVALID_REFUSAL,
  MOUNTED_KEY_FILE_NEWER_REFUSAL,
  MOUNTED_SIGNING_IDENTITY_MISMATCH_REFUSAL,
  OPENED_CONFIGURATION_NOT_RUNNABLE_REFUSAL,
  RENDEZVOUS_RETAIN_REQUIRED_REFUSAL,
  SFTP_CREDENTIAL_CONSOLE_FILE_REFUSAL,
  SFTP_SERVER_CHANGED_REFUSAL,
  SFTP_URL_DIRECTORY_REFUSAL,
  SIGNING_IDENTITY_IN_RENDEZVOUS_REFUSAL,
  WORKING_FOLDER_CONFIGURATION_PRESENT_REFUSAL,
  WORKING_FOLDER_CONSOLE_EXCHANGE_REFUSAL,
  WORKING_FOLDER_INVITATION_ABSENT_REFUSAL,
  WORKING_FOLDER_UNWRITABLE_REFUSAL,
  isJobCreateRefusalReason,
} from "@alcove/console-job-api/jobCreateRefusal";
import {
  DIVERGENT_CERTIFICATE_TITLE,
  consolePartnerCertificateRefusal,
} from "@console/partnerCertificateRefusal";
import {
  JobApiRequestError,
  JobIntentColumnNameError,
  RelayedSelfExplainingError,
  RelayedTerminalError,
  intentFor,
} from "@psi/jobClient/serverJobExchangeDriver";
import {
  NEWER_KEY_FILE_REMEDY,
  NEWER_KEY_FILE_TITLE,
  SFTP_SERVER_CHANGED_TITLE,
  sftpServerChangedMessage,
} from "@console/mountedConfiguration";
import {
  SFTP_CREDENTIAL_CONSOLE_FILE_REMEDY,
  SFTP_CREDENTIAL_CONSOLE_FILE_TITLE,
} from "@console/sftpConnectionForm";
import {
  SHARED_FOLDER_SYNC_STEP,
  TEMPORARY_CONNECTION_PROBLEM,
  consoleFailureForCause,
  consoleSweptHandshakeTimeout,
} from "@console/consoleFailureCause";
import {
  keptWorkingFolderFilesSteps,
  moveOutOfWorkingFolderStep,
} from "@console/consoleInvitationModel";
import { AcceptedSignalingServerUnsetError } from "@psi/jobClient/signalingServerClient";
import { CSV_DELIMITER_SINGLE_COLUMN_REMEDY } from "@components/csvDelimiterChoice";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { SPLIT_RENDEZVOUS_RETAIN_ALERT } from "@console/filedropRendezvousChoice";
import { browserSftpSignInRecovery } from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import { consoleJobColumnRefusalAlert } from "@psi/columnNames";
import { failedWithDefaultRelayOff } from "@psi/transport/iceGathering";
import { hasRecoveryHint } from "@psi/authenticateExchange";
import { isBrowserHostKeyMismatch } from "@psi/transport/browserSsh/browserHostKeyMismatch";
import { quickExchangeSftpRefusalCopy } from "@console/quickExchangeSftpRefusal";

import {
  COORDINATION_SERVER_CONNECTION_FAILED_TITLE,
  PARTNER_CHANNEL_NOT_RELIABLE_TITLE,
  UNREAD_MESSAGES_OVER_LIMIT_TITLE,
  relayFailureTitle,
  sftpFailureTitle,
  webFailureMessage,
  webRemedyForCause,
} from "@exchange/webFailureRemedy";
import { CoordinationServerUnreachableError } from "@psi/transport/signalingAddress";
import { PartnerNoShowError } from "@psi/transport/waitForConnection";

import { isConsoleBuild } from "@utils/clientConfig";

import { PartnerSecretNotSavedError } from "@psi/partnerSecretNotSaved";
import { tooLargeReadingOf } from "@psi/managed/managedRun";

import {
  PARTNER_REFUSED_SET_PROBLEM,
  PARTNER_REFUSED_SET_REMEDY,
  PARTNER_REFUSED_SET_TITLE,
  PARTNER_SECRET_NOT_SAVED_PROBLEM,
  PARTNER_SECRET_NOT_SAVED_TITLE,
  PARTNER_SET_TOO_LARGE_PROBLEM,
  PARTNER_SET_TOO_LARGE_REMEDY,
  PARTNER_SET_TOO_LARGE_TITLE,
  TERMS_DIFFERENCE_PROBLEM,
  TERMS_DIFFERENCE_TITLE,
  partnerProtocolRefusalCopy,
  partnerProtocolRefusalMessage,
  partnerStopAtMatchingStartCopy,
  partnerStoppedRespondingCopy,
  shardStalledCopy,
  tooLargeFailureTitle,
  versionMismatchCopy,
} from "@psi/managed/managedFailureCopy";

import {
  ownCertificateRefusalCopy,
  partnerCertificateStopCopy,
} from "./partnerCertificateCopy";

import { timeOfDayLabel } from "./exchangeRun";

import type { DivergentPartnerCertificate } from "@alcove/core/exchange/signingChecks";

import type {
  JobInputSource,
  RelayedTermsChange,
  ServerJobExchangeDriverConfig,
  ServerJobExchangeTransport,
} from "@psi/jobClient/serverJobExchangeDriver";
import type { ExchangeErrorCategory } from "@psi/exchangeLifecycle";
import type { ExchangeSeat } from "./exchangeRun";

import type {
  ConsoleInvitationMintRequest,
  GeneratedInvitation,
} from "@psi/invitation";
import type {
  JobExchangeOptions,
  JobInvitationRequest,
} from "@alcove/console-job-api/intentSchemas";

import type {
  JobCreateRefusalReason,
  RefusedSftpServer,
} from "@alcove/console-job-api/jobCreateRefusal";
import type { LoadedEnforcementRecords } from "@console/loadedConfig";
import type { ReceiptsIntentFields } from "@psi/receiptsModel";
import type { RunDiagnosticsIntentFields } from "@psi/runDiagnosticsModel";
import type { Transport } from "@psi/transportChooser";

/** A failed run, ready to render: the lifecycle's category (which decides the
 * recovery the alert offers) and the operator-facing alert content, composed
 * here so the sanitize-at-the-display-boundary discipline stays beside the
 * error it applies to. */
export interface RunFailure {
  category: ExchangeErrorCategory;
  title: string;
  message: string;
  /** What the exchange itself reported, escaped for display and shown in a
   * labeled block of its own rather than inside {@link message}, which is this
   * application's own words. Set where the category's copy is fixed and the
   * report is the only account of the cause the operator gets
   * (docs/notes/reported-failure-cause.md); absent where there is nothing to
   * report, where this browser raised the failure itself and {@link message}
   * holds that account, and on the categories whose copy IS the report. */
  reportedCause?: string;
  /** The partner terms change a console run stopped on, shown beside the
   * alert's copy; absent on every other failure. */
  termsChange?: RelayedTermsChange;
  /** The pin and the presented fingerprint of a console run that refused a
   * partner certificate other than the pin, which the alert's trust control
   * is bound to; absent on every other failure. */
  partnerCertificate?: DivergentPartnerCertificate;
  /** Set once the console's working folder pins the presented fingerprint of
   * {@link partnerCertificate}, which offers the retry. */
  partnerCertificateTrusted?: true;
  /** Set once the console found a pin other than either fingerprint of
   * {@link partnerCertificate}, which offers the retry against that pin. */
  partnerCertificatePinChanged?: true;
  /** Set on a `config` failure that no change to this party's exchange
   * settings resolves: the partner's refusal, a set over a size ceiling, or
   * the coordination server's refusal of this browser's key. A
   * seat whose config recovery returns to its settings offers a fresh start
   * instead. */
  settingsCannotResolve?: true;
  /** Set on a `config` failure whose cause may be this party's settings or
   * the invitation itself, as for an acceptance `alcove accept` refused. The
   * acceptor's seat offers a fresh invitation beside its way back to the
   * columns. */
  invitationMayResolve?: true;
  /** Set when the partner never connected in the time this page waited. The
   * seat offers its retry as "Keep waiting", on the same invitation. */
  partnerNoShow?: true;
  /** Set when the coordination server the invitation's Connection settings
   * named did not answer the inviter's registration. The seat offers a fresh
   * invitation beside its retry. */
  coordinationServerUnreachable?: true;
  /** Set when the connection did not open with this site's relay server
   * off. The inviter's seat offers a fresh invitation beside its retry. */
  defaultRelayOff?: true;
  /** Set when the fix for a browser SFTP run's failure is in this party's
   * SFTP connection: a server key matching none of the exchange's pins, or, on
   * the acceptor's seat, a password missing or refused. Each seat offers one way back to where it is
   * set -- the inviter's Review & create, the acceptor's columns step -- and
   * no retry, fresh invitation, or start-over. */
  changeSftpConnection?: true;
  /** Set on the inviter's browser SFTP run when its password was missing or
   * refused. Beside its retry on the same invitation, the seat offers a way
   * back to the SFTP connection, where the username is set. */
  passwordRefused?: true;
  /** Set when the failure's own message states a step outside this
   * application, as for an SFTP server that takes no password or a
   * coordination server certificate this host does not trust. The seat offers
   * no action. */
  stepOutsideApp?: true;
  /** Set when a file with this side's name appeared while the partner never
   * arrived, so both sides likely set the same name. The seat offers its way
   * back to the settings, where that name is set, beside its retry. */
  sharedName?: true;
  /** Set on a refusal whose way on is opening alcove.yaml again, which the
   * inviter's seat offers in place of its retry and start-over. */
  reopensConfiguration?: true;
  /** Whether the alert offers "Try again" and the seat's retry runs
   * ({@link retryDispositionFor}). Every retry control reads this rather than
   * {@link category}. */
  retry: RetryDisposition;
}

/** Whether a failed run may be retried as it stands. */
export type RetryDisposition = "offered" | "withheld";

/**
 * Offered on the retryable `exchange` category only, and withheld there on an
 * internal fault (docs/spec/CLI_EVENTS.md, "The internal-fault code"), whether
 * the console relayed it or core raised it in this tab on the browser channel:
 * a fault in Alcove itself, which a retry re-runs the whole exchange to reach
 * again. Withheld too where the alert's own action or step replaces it
 * (`changeSftpConnection`, `stepOutsideApp`): running unchanged meets the
 * same refusal.
 */
function retryDispositionFor(
  content: Omit<RunFailure, "retry">,
  error: unknown,
): RetryDisposition {
  const internalFault =
    error instanceof InternalConsistencyError ||
    (error instanceof RelayedTerminalError && error.internalFault);
  const replacedByOwnStep =
    content.changeSftpConnection === true ||
    content.stepOutsideApp === true ||
    content.reopensConfiguration === true;
  return content.category === "exchange" && !internalFault && !replacedByOwnStep
    ? "offered"
    : "withheld";
}

/**
 * Escape a failure's text at this boundary rather than with
 * `sanitizeErrorForDisplay`'s per-value default. A {@link RelayedTerminalError}
 * alone holds a chain joined on the renderer's framing, its links escaped by
 * the relay or raw from a terminal the job manager synthesized, so it alone is
 * split on that framing, each link escaped once, and rejoined -- escaping
 * that chain as one value instead cuts it inside the first link or two
 * (docs/spec/CLI_EVENTS.md, "Sanitization"; docs/spec/DISPLAY_REDACTION.md,
 * "Message display budgets"). Every other failure is raw, thrown in
 * this browser, and goes straight through `sanitizeErrorForDisplay`, with the
 * web app's remedy for a catalog cause it holds (`webFailureMessage`). The
 * framing is the renderer's own newline, laid out as a line break by
 * `FailureMessage` in `./RunSurface`. A relayed failure's next step, where the
 * event held one apart from its report, follows on a line of its own.
 */
export function sanitizedFailureMessage(error: unknown): string {
  if (!(error instanceof RelayedTerminalError)) return webFailureMessage(error);
  const report = relayedReport(error);
  return error.nextStep === undefined
    ? report
    : `${report}\n${sanitizeKeepingLineBreaks(
        error.nextStep,
        COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
      )}`;
}

/**
 * A relayed failure's report without the CLI's next step where the event held
 * the step apart ({@link RelayedTerminalError.nextStep}), escaped link by link
 * as {@link sanitizedFailureMessage} escapes it.
 */
function relayedReport(error: RelayedTerminalError): string {
  return joinErrorCauseChain(sanitizeErrorChainLinks(error.message));
}

/**
 * The `reportedCause` field of a failure whose copy is this application's own,
 * as the fields to spread: `cause` where it holds an account of the failure,
 * and nothing at all where it does not -- a failure with nothing readable to
 * report gets no block, rather than an empty one under a label promising an
 * account. One helper so both categories that state their own copy in front of
 * the report decide the empty report the same way.
 */
function reportedCauseFields(cause: string): Pick<RunFailure, "reportedCause"> {
  return cause.trim() === "" ? {} : { reportedCause: cause };
}

const CAUSE_CHAIN_SEPARATOR = joinErrorCauseChain(["", ""]);

/**
 * What the CLI's report of a catalog cause adds to core's sentence and the
 * remedy the console shows beside it: the cause chain behind the sentence. The
 * relay holds the CLI's remedy line apart from the report
 * ({@link RelayedTerminalError.nextStep}), so the chain holds none of it. The
 * links are split off as the relay sent them, already escaped, and are not
 * escaped again; the return type of `diagnosedTerminal` in
 * apps/console/src/jobs/consoleRelayRewrite.ts, which bars a `cause` on the
 * one terminal that composes its links raw, is what keeps that input escaped.
 * Empty where the report holds no chain.
 */
function causeChainReport(error: RelayedTerminalError): string {
  const [, ...chain] = error.message.split(CAUSE_CHAIN_SEPARATOR);
  return joinErrorCauseChain(chain);
}

/** The failure for a quick exchange job create refused over the saved SFTP
 * connection. Classified `config`: a retry refuses identically until the
 * connection is edited, which start-over reaches through the server step. */
function quickExchangeSftpFailure(): JobCreateRefusalFailure {
  const copy = quickExchangeSftpRefusalCopy();
  return {
    category: "config",
    title: copy.title,
    message:
      `The console did not start this exchange. ${copy.problem} Start over, ` +
      `choose Edit connection on the server step, and ${copy.change}`,
  };
}

/** What a failure's copy reads beyond its category and error. Each field is
 * optional; `seat` defaults to the inviter, the flags to false. */
export interface FailureContext {
  /** Where the run's input came from. */
  inputSource?: JobInputSource;
  /** The channel the run used. */
  channel?: Transport;
  /** The seat whose alert this is, which decides the recovery it names. */
  seat?: ExchangeSeat;
  /** Whether the draft picked a signing identity location. */
  identityLocationPicked?: boolean;
  /** Whether this party's input read as a single column. */
  singleColumnInput?: boolean;
  /** Whether this side set a name for itself under the exchange-files card. */
  thisSideNamed?: boolean;
  /** Whether the run cleared leftover files at entry. */
  sweepExchangeFiles?: boolean;
  /** Whether the run kept its exchange files, which turns the sweep's
   * deletion off. */
  retainFiles?: boolean;
}

/** @internal */
export function failureFor(
  ...args: Parameters<typeof failureContentFor>
): RunFailure {
  const content = failureContentFor(...args);
  return {
    ...content,
    retry: retryDispositionFor(content, args[1]),
  };
}

/** `failure` once the console's working folder pins the presented fingerprint
 * of its {@link RunFailure.partnerCertificate}: the next run holds that pin,
 * so the retry is offered. Any other failure is returned as it is. */
export function withPartnerCertificateTrusted(
  failure: RunFailure | undefined,
): RunFailure | undefined {
  return failure?.partnerCertificate === undefined
    ? failure
    : { ...failure, partnerCertificateTrusted: true, retry: "offered" };
}

/** `failure` once the console found a pin other than either fingerprint of its
 * {@link RunFailure.partnerCertificate}: a run checks the partner against that
 * pin, so the retry is offered. Any other failure is returned as it is. */
export function withPartnerCertificatePinChanged(
  failure: RunFailure | undefined,
): RunFailure | undefined {
  return failure?.partnerCertificate === undefined
    ? failure
    : { ...failure, partnerCertificatePinChanged: true, retry: "offered" };
}

/** `failure` after the console answered a trust of its presented fingerprint
 * with `outcome`, one that offers the retry. */
export function withPartnerCertificateAnswered(
  failure: RunFailure | undefined,
  outcome: "trusted" | "pin-changed",
): RunFailure | undefined {
  return outcome === "trusted"
    ? withPartnerCertificateTrusted(failure)
    : withPartnerCertificatePinChanged(failure);
}

/** The alert a job create refused with `reason` shows: fixed copy the token
 * alone selects, as {@link failureFor} composes for that refusal. */
export function jobCreateRefusalFailure(
  reason: JobCreateRefusalReason,
  context: JobCreateRefusalContext,
): RunFailure {
  const content = JOB_CREATE_REFUSAL_FAILURES[reason](context);
  return { ...content, retry: retryDispositionFor(content, undefined) };
}

/**
 * The copy for a partner's abort in place of its set, by the fixed reason it
 * sent: classified `config`, since the partner's run refuses the same way
 * however many times this one runs. Any other reason keeps the generic copy.
 */
function partnerRefusalCopy(
  reason: string | undefined,
):
  | { title: string; problem: string; until: string; remedy: string }
  | undefined {
  if (reason === PSI_SET_TOO_LARGE_ABORT_REASON)
    return {
      title: PARTNER_SET_TOO_LARGE_TITLE,
      problem: PARTNER_SET_TOO_LARGE_PROBLEM,
      until: "your partner's input is smaller",
      remedy: PARTNER_SET_TOO_LARGE_REMEDY,
    };
  if (reason === PSI_SET_REFUSED_ABORT_REASON)
    return {
      title: PARTNER_REFUSED_SET_TITLE,
      problem: PARTNER_REFUSED_SET_PROBLEM,
      until: "your partner fixes the cause",
      remedy: PARTNER_REFUSED_SET_REMEDY,
    };
  return undefined;
}

/**
 * The next step for a refusal over a difference in the linkage terms, by
 * seat: the inviter sends a fresh invitation with the agreed terms, and the
 * acceptor asks for one. Each names the control its seat's alert offers.
 */
const TERMS_DIFFERENCE_REMEDY: Record<ExchangeSeat, string> = {
  inviter:
    "Agree on the terms with your partner, then choose Start over with a fresh " +
    "invitation and send your partner the new invitation.",
  acceptor:
    "Ask your partner for a new invitation with the terms you agree on, " +
    "then choose Start over with a fresh invitation to accept it.",
};

/**
 * The next step after a partner could not save the new secret, by seat: a
 * fresh invitation, sent by the inviter and asked for by the acceptor. Each
 * names the control its seat's alert offers.
 */
const PARTNER_SECRET_NOT_SAVED_REMEDY: Record<ExchangeSeat, string> = {
  inviter:
    "Choose Start over with a fresh invitation and send your partner the new " +
    "invitation.",
  acceptor:
    "Ask your partner for a new invitation, then choose Start over with a " +
    "fresh invitation to accept it.",
};

/**
 * The whole alert, by seat, after a partner could not save the new secret
 * where this side kept none, as a one-shot run does: both still hold the
 * invitation's secret. The inviter sends the new invitation, so the acceptor
 * asks for it.
 */
const PARTNER_SECRET_NOT_SAVED_UNCHANGED_MESSAGE: Record<ExchangeSeat, string> =
  {
    inviter:
      "Your partner could not save the new secret, so the exchange stopped. " +
      "Nothing changed on this side. " +
      PARTNER_SECRET_NOT_SAVED_REMEDY.inviter,
    acceptor:
      "Your partner could not save the new secret, so the exchange stopped. " +
      "Nothing changed on this side. " +
      PARTNER_SECRET_NOT_SAVED_REMEDY.acceptor,
  };

/** The alert content a refused job create shows: always `config` or the
 * retryable `exchange`. */
type JobCreateRefusalFailure = Omit<RunFailure, "retry" | "category"> & {
  category: "config" | "exchange";
};

/** What a refusal's copy reads beyond its token. */
export interface JobCreateRefusalContext {
  seat: ExchangeSeat;
  identityLocationPicked: boolean;
  /** The server a changed-server refusal names. */
  sftpServer?: RefusedSftpServer;
}

/** The docs/CONSOLE.md section on the signing identity's refusal. */
const SIGNING_IDENTITY_GUIDE_SECTION =
  "Signing a receipt, and noting where the result is filed";

/**
 * The alert for each token a refused job create names, keyed so a token with
 * no copy does not compile. Each is about console state the intent does not
 * state, so the copy, not the input file, names what to fix; a `config` entry
 * offers start-over, since a retry refuses identically until that is fixed.
 */
const JOB_CREATE_REFUSAL_FAILURES: Record<
  JobCreateRefusalReason,
  (context: JobCreateRefusalContext) => JobCreateRefusalFailure
> = {
  // A file sits at one of the two paths the console reads this party's
  // signing identity from -- the picked location and the default in the data
  // root a pick leaves behind -- in a folder the exchange shares with the
  // partner. The token names neither, and the client holds which layout the
  // draft is in, so the copy is chosen here: naming a location the operator
  // never picked calls their only signing key a leftover and offers an action
  // they cannot take. Both claim presence alone -- the console reads the path
  // and never the file.
  [SIGNING_IDENTITY_IN_RENDEZVOUS_REFUSAL]: ({ identityLocationPicked }) => ({
    category: "config",
    title: "This exchange shares your signing identity's folder",
    message: identityLocationPicked
      ? "The console did not start this exchange: a file at the location you " +
        "picked for your signing identity, or at its default path in your " +
        "working folder, is in a folder the exchange shares with your " +
        "partner, who could use a signing key there to sign receipts in your " +
        "name. Move the file out of every folder you share with a partner. " +
        "If you moved the one you picked, pick it again in its new place. " +
        "Then run the exchange again. A key that was in that folder may " +
        "already have been copied: the console guide says what to do, under " +
        `"${SIGNING_IDENTITY_GUIDE_SECTION}".`
      : "The console did not start this exchange: a file at your signing " +
        "identity's path is in a folder the exchange shares with your " +
        "partner, who could use a signing key there to sign receipts in your " +
        "name. Share a folder that does not hold that file, then run the " +
        "exchange again. The console guide shows how, under " +
        `"${SIGNING_IDENTITY_GUIDE_SECTION}".`,
  }),
  // A direct sftp run refused over a remote directory its sftp:// URL cannot
  // state.
  [SFTP_URL_DIRECTORY_REFUSAL]: () => quickExchangeSftpFailure(),
  // An sftp run refused because the saved connection's credential file is one
  // of the console's own.
  [SFTP_CREDENTIAL_CONSOLE_FILE_REFUSAL]: () => ({
    category: "config",
    title: SFTP_CREDENTIAL_CONSOLE_FILE_TITLE,
    message: `The console did not start this exchange. ${SFTP_CREDENTIAL_CONSOLE_FILE_REMEDY}`,
  }),
  // A shared-folder run on a console with separate inbound and outbound
  // folders that does not keep every file.
  [RENDEZVOUS_RETAIN_REQUIRED_REFUSAL]: () => ({
    category: "config",
    ...SPLIT_RENDEZVOUS_RETAIN_ALERT,
    message: `The console did not start this exchange. ${SPLIT_RENDEZVOUS_RETAIN_ALERT.message}`,
  }),
  // An inviter's run refused over exchange files in the working folder that
  // are not its invitation's mint; the folder is what has to change.
  [WORKING_FOLDER_CONFIGURATION_PRESENT_REFUSAL]: () =>
    workingFolderHoldsExchangeFailure(),
  [WORKING_FOLDER_CONSOLE_EXCHANGE_REFUSAL]: () =>
    workingFolderHoldsExchangeFailure(
      "They belong to another invitation this console created or accepted.",
    ),
  // A minted invitation whose alcove.yaml and .alcove.key the working folder
  // refused.
  // Nothing was written, so once the mount is fixed a retry of the same
  // invitation starts: the create's 500 keeps the retryable `exchange`
  // category.
  [WORKING_FOLDER_UNWRITABLE_REFUSAL]: () => ({
    category: "exchange",
    title: "The console could not write to your working folder",
    message:
      "The console could not write alcove.yaml and .alcove.key into the " +
      "working folder. Check that the folder is mounted writable, then try " +
      "again.",
  }),
  // A WebRTC run whose invitation names a coordination server or relay other
  // than the one the console holds: it was changed or cleared since the
  // invitation was created, or, for an accept, since the accept set it. The
  // inviter starts over at the review step, where the server is set; the
  // acceptor's retry sets it again.
  [COORDINATION_SERVER_CHANGED_REFUSAL]: ({ seat }) =>
    seat === "acceptor"
      ? {
          category: "exchange",
          title: "The coordination server changed",
          message:
            "The console did not start this exchange. Its coordination " +
            "server was changed in another tab while the exchange was " +
            "starting. Try again, and leave that setting alone until this " +
            "exchange finishes.",
        }
      : {
          category: "config",
          title: "The coordination server or relay changed",
          message:
            "The console did not start this exchange. The coordination " +
            "server or relay set on this console is not the one this " +
            "invitation names, so your partner could not connect to you. " +
            `Start over, ${moveOutOfWorkingFolderStep()}, check the ` +
            "coordination server and relay, then create a fresh invitation.",
        },
  // An acceptance of an invitation the console reviewed but no longer holds,
  // as after its exchange started or a restart: the start page reviews it
  // again.
  [INVITATION_NOT_HELD_REFUSAL]: () => ({
    category: "config",
    title: "The console no longer has this invitation",
    message:
      "The console did not start this exchange. It no longer has the " +
      "invitation you opened. It lets go of one when its exchange starts " +
      "or the console restarts. Go back to the start page and open the " +
      "invitation again.",
  }),
  // A minted invitation whose alcove.yaml and .alcove.key are both gone from
  // the working folder: the run writes neither, so a retry refuses
  // identically, and the folder is empty for a new invitation.
  [WORKING_FOLDER_INVITATION_ABSENT_REFUSAL]: () => ({
    category: "config",
    title: "This invitation's files are not in your working folder",
    message:
      "The console did not start this exchange. The alcove.yaml and " +
      ".alcove.key created with this invitation are no longer in your " +
      "working folder. Start over, create a fresh invitation, and send your " +
      "partner the new one.",
  }),
  // A WebRTC or SFTP run of the opened configuration whose file is no longer
  // one the console runs in place: the file has to be fixed and opened again.
  [OPENED_CONFIGURATION_NOT_RUNNABLE_REFUSAL]: () => ({
    category: "config",
    title: "The console did not run your alcove.yaml",
    message:
      "The alcove.yaml in your working folder is no longer one the console " +
      "can run in place: it is gone, cannot be read, or runs over another " +
      "channel. Start over: the console opens the configuration again and " +
      "shows what it holds.",
  }),
  // A run of an opened SFTP configuration whose file names another server than
  // the credential held for it: the credential was not used, and opening the
  // file again asks for the one the new server needs.
  [SFTP_SERVER_CHANGED_REFUSAL]: ({ sftpServer }) => ({
    category: "config",
    title: SFTP_SERVER_CHANGED_TITLE,
    message: sftpServerChangedMessage(sftpServer),
    reopensConfiguration: true,
  }),
  // A run of the opened configuration refused over the key file beside it:
  // the folder has to be fixed.
  [MOUNTED_KEY_FILE_ABSENT_REFUSAL]: () => ({
    category: "config",
    title: "Your working folder has no .alcove.key",
    message:
      "The console did not start this exchange. It continues the exchange " +
      "your alcove.yaml set up, under the .alcove.key beside it, and " +
      "there is none in your working folder. Put this exchange's " +
      ".alcove.key back beside alcove.yaml, then start the run again. If " +
      "you no longer have it, start again with alcove invite.",
  }),
  [MOUNTED_KEY_FILE_INVALID_REFUSAL]: () => ({
    category: "config",
    title: "The .alcove.key in your working folder cannot be read",
    message:
      "The console did not start this exchange. The .alcove.key beside " +
      "alcove.yaml in your working folder is not a key file Alcove can " +
      "read. Check that it is a regular file with read permission, holding " +
      "the key Alcove wrote for this exchange, then start the run again. " +
      "If you no longer have that key, start again with alcove invite.",
  }),
  [MOUNTED_KEY_FILE_NEWER_REFUSAL]: () => ({
    category: "config",
    title: NEWER_KEY_FILE_TITLE,
    message: NEWER_KEY_FILE_REMEDY,
  }),
  [MOUNTED_SIGNING_IDENTITY_MISMATCH_REFUSAL]: () => ({
    category: "config",
    title: "This configuration names its own signing identity",
    message:
      "The console did not start this exchange. Your alcove.yaml signs " +
      "with a signing identity file other than the one under Receipts and " +
      "record keeping, and the console signs only with its own identity. " +
      "If the file names one of this console's identity files, choose that " +
      "file under Where your signing identity is kept. Or turn the signed " +
      "receipt off to run this exchange unsigned, then start the run " +
      "again: the start saves that change to alcove.yaml. Or run the file " +
      "with Alcove on the command line, which signs with the identity it " +
      "names.",
  }),
};

/** The alert for an inviter's run refused over the files already in the
 * working folder, worded as a refused mint's
 * ({@link keptWorkingFolderFilesSteps}); `whose` says what they belong to,
 * where that is known. The refusal names neither file, so both are named. */
function workingFolderHoldsExchangeFailure(
  whose?: string,
): JobCreateRefusalFailure {
  return {
    category: "config",
    title: "Your working folder already has exchange files",
    message:
      "The console did not start this exchange. " +
      keptWorkingFolderFilesSteps(
        [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key],
        whose,
      ),
  };
}

/** A failure's alert before its retry is decided. */
type FailureContent = Omit<RunFailure, "retry">;

/** {@link FailureContext} with its defaults filled in. */
type ResolvedFailureContext = Pick<FailureContext, "inputSource" | "channel"> &
  Required<Omit<FailureContext, "inputSource" | "channel">>;

/** The alert of one family of failures, or undefined for a failure outside
 * it. */
type FailureFamily = (
  category: ExchangeErrorCategory,
  error: unknown,
  context: ResolvedFailureContext,
) => FailureContent | undefined;

/** A run the console's job API, or this browser composing its request, refused
 * before the run started. */
function consoleApiRefusalContent(
  category: ExchangeErrorCategory,
  error: unknown,
  {
    inputSource,
    channel,
    seat,
    identityLocationPicked,
  }: ResolvedFailureContext,
): FailureContent | undefined {
  // The console already holds an exchange (its single slot is occupied), so the
  // create was rejected 409 -- the driver categorizes it retryable `exchange`. The
  // copy is accurate about the one-slot model: the run is not lost, it is
  // elsewhere, and the ways back are its own page, the recovery panel's discard,
  // or a restart. Retry then succeeds once the slot is freed.
  if (error instanceof JobApiRequestError && error.status === 409) {
    return {
      category: "exchange",
      title: "This console is already running an exchange",
      message:
        "This console is already holding an exchange. Return to the page " +
        "where you started it, or discard it from the recovery panel; " +
        "restarting the console also clears it.",
    };
  }
  // The browser refused the intent before sending it, over a column name the
  // console cannot record. Named rather than reported as a file fault: the file
  // is fine and re-choosing it changes nothing, so the alert routes to the header
  // row instead, naming the recovery control this seat's own alert offers.
  if (error instanceof JobIntentColumnNameError)
    return {
      category: "config",
      ...consoleJobColumnRefusalAlert(error.columns, seat),
    };
  // The console refused the run before it started, naming why with a token.
  // Above the mounted-file branch, whose 400 copy is about the file rather
  // than the console state the token names.
  if (
    error instanceof JobApiRequestError &&
    isJobCreateRefusalReason(error.refusalReason)
  )
    return JOB_CREATE_REFUSAL_FAILURES[error.refusalReason]({
      seat,
      identityLocationPicked,
      ...(error.refusedSftpServer !== undefined
        ? { sftpServer: error.refusedSftpServer }
        : {}),
    });
  // A console WebRTC accept that did not set the console to the invitation's
  // coordination server. A refused address is refused again on a retry; a
  // setting changed meanwhile, or a console that did not answer, is not.
  if (error instanceof AcceptedSignalingServerUnsetError)
    return error.refused
      ? {
          category: "config",
          title: "This console cannot use the invitation's coordination server",
          message:
            "The console did not start this exchange: it cannot use the " +
            "coordination server this invitation names. Ask your partner for " +
            "an invitation through another coordination server.",
        }
      : {
          category: "exchange",
          title: "The coordination server could not be set",
          message:
            "The console did not start this exchange: its coordination " +
            "server setting changed, or the console did not answer, while " +
            "the exchange was starting. Try again.",
        };
  // A console job create rejected the mounted file: a 400 the driver categorizes
  // `config`. The file is the likely fault, so the alert names it -- except on
  // the sftp channel, where a vanished picked remote is equally likely, so that
  // copy names both causes. Each recovery names the control the seat's alert
  // offers: the inviter's start-over reaches the file picker; the acceptor's
  // only recovery returns to its columns step (whose Back link re-selects the
  // file). The sftp copy is the same for both seats, an SFTP acceptance
  // included.
  if (
    category === "config" &&
    inputSource?.kind === "workFile" &&
    error instanceof JobApiRequestError &&
    error.status === 400
  ) {
    const fileGone =
      "The console could not use this file. It may have been removed " +
      "since you selected it. ";
    return {
      category,
      title: "The console could not start this exchange",
      message:
        channel === "sftp"
          ? "The console could not use this file, or the selected SFTP " +
            "destination is no longer available. Start over and check the file " +
            "and destination."
          : seat === "acceptor"
            ? fileGone +
              "Go back to your columns, then choose a different file."
            : fileGone + "Start over and select it again.",
    };
  }
  return undefined;
}

/** A write of the results that failed after the linkage completed. */
function lostWriteContent(
  category: ExchangeErrorCategory,
  error: unknown,
): FailureContent | undefined {
  if (category !== "output") return undefined;
  // The exchange succeeded; only a local write failed, so this alert must not
  // invite a re-run of a privacy-sensitive exchange -- unlike the other
  // categories it offers no retry control, and says so explicitly. Those
  // sentences are this application's own, so only an account of a write this
  // browser did not make stands on the labelled block beside them
  // (docs/notes/reported-failure-cause.md). The class tells the two apart:
  // the job client alone builds a relayed terminal, rebuilding the chain the
  // console reported, while a failure of this browser's own results-file
  // build is this application's account of its own write and finishes the
  // sentence rather than standing under a label attributing it elsewhere.
  const doNotRepeat =
    "The linkage completed, so do not run this exchange again - a second " +
    "run would send your data for an exchange that already happened. On " +
    "this machine, a local write failed";
  // A rejection that is not an `Error` is shown here in the text it has,
  // where the retryable category below withholds it: this copy accounts for
  // nothing beyond a local write and the alert offers no retry, so the cause
  // is the whole of what the operator has to act on.
  const cause = sanitizedFailureMessage(error);
  const consoleReported = error instanceof RelayedTerminalError;
  return {
    category,
    title: "Results unavailable",
    message:
      consoleReported || cause.trim() === ""
        ? `${doNotRepeat}.`
        : `${doNotRepeat}: ${cause}`,
    ...(consoleReported ? reportedCauseFields(cause) : {}),
  };
}

/** A refusal by either party, raised in this browser, over the terms, the data,
 * or the protocol. */
function browserRunRefusalContent(
  _category: ExchangeErrorCategory,
  error: unknown,
  { seat, singleColumnInput }: ResolvedFailureContext,
): FailureContent | undefined {
  // A partner's set for a linkage key over this browser's ceiling, refused at
  // its first part. The message is fixed copy with counts. Classified
  // `config`: the same partner input refuses identically however many times it
  // runs.
  if (error instanceof RoundCapacityError)
    return {
      category: "config",
      title: PARTNER_SET_TOO_LARGE_TITLE,
      message: sanitizedFailureMessage(error),
      settingsCannotResolve: true,
    };
  // The partner could not save the new secret. Classified `config` with no
  // settings change to make, so the alert offers a fresh invitation. Where this
  // side kept the new secret the two now hold different ones; a one-shot run
  // keeps none, so nothing changed here.
  if (error instanceof PartnerSecretNotSavedError)
    return {
      category: "config",
      title: PARTNER_SECRET_NOT_SAVED_TITLE,
      message: error.keptNextSecret
        ? `The exchange stopped because ${PARTNER_SECRET_NOT_SAVED_PROBLEM}. ` +
          "Running it again on this invitation cannot reconnect you. " +
          PARTNER_SECRET_NOT_SAVED_REMEDY[seat]
        : PARTNER_SECRET_NOT_SAVED_UNCHANGED_MESSAGE[seat],
      settingsCannotResolve: true,
    };
  if (error instanceof PeerAbortError) {
    // Classified `config` with no settings change that answers it here: the
    // partner refuses the same certificate until this side starts over.
    const certificateStop = partnerCertificateStopCopy(
      error.partnerReason,
      seat,
    );
    if (certificateStop !== undefined)
      return {
        category: "config",
        ...certificateStop,
        settingsCannotResolve: true,
      };
    const refusal = partnerRefusalCopy(error.partnerReason);
    if (refusal !== undefined)
      return {
        category: "config",
        title: refusal.title,
        message:
          `The exchange stopped because ${refusal.problem}. Running it ` +
          `again stops the same way until ${refusal.until}. ${refusal.remedy}`,
        settingsCannotResolve: true,
      };
  }
  // A refusal over a difference in the linkage terms, raised in this browser:
  // what happened from this party's side, then its seat's next step, with the
  // differences themselves in the labelled block. Classified `config`: the same
  // terms refuse identically however many times it runs.
  const refusedBy = termsDifferenceRefusedBy(error);
  if (refusedBy !== undefined && !(error instanceof RelayedTerminalError))
    return {
      category: "config",
      title: TERMS_DIFFERENCE_TITLE,
      message: `${TERMS_DIFFERENCE_PROBLEM[refusedBy]} ${TERMS_DIFFERENCE_REMEDY[seat]}`,
      settingsCannotResolve: true,
      ...reportedCauseFields(sanitizedFailureMessage(error)),
    };
  // A partner whose run stopped as matching started, on an earlier build or
  // not: the copy states the whole refusal, so no block repeats it.
  const stopAtMatchingStart = partnerStopAtMatchingStartCopy(error);
  if (stopAtMatchingStart !== undefined)
    return {
      category: "config",
      ...stopAtMatchingStart,
      settingsCannotResolve: true,
    };
  // What was refused is shown in the labelled block; why no retry is offered:
  // PARTNER_PROTOCOL_REFUSAL_TITLE.
  if (isPartnerProtocolRefusal(error)) {
    const copy = partnerProtocolRefusalCopy(error);
    return {
      category: "config",
      title: copy.title,
      message: partnerProtocolRefusalMessage("The exchange", copy),
      settingsCannotResolve: true,
      ...reportedCauseFields(sanitizedFailureMessage(error)),
    };
  }
  // A set of this party's own over the most values the partner can receive, or
  // over the protocol's maximum, refused before it is sent; or a first-round
  // count that could not be taken. The message is core's sentence with counts
  // and this app's remedy, and for an uncounted refusal the cause's message,
  // which the display sanitizer bounds. Classified `config`: the same input
  // refuses identically however many times it runs.
  if (isSetTooLargeError(error))
    return {
      category: "config",
      title: tooLargeFailureTitle(tooLargeReadingOf(error)),
      message: webFailureMessage(error),
      settingsCannotResolve: true,
    };
  if (error instanceof LinkageTermsUnsatisfiableError) {
    // The pre-connection refusal for a file that cannot supply every linkage key
    // the agreed terms declare. Fixed and non-oracular: the refusal enumerates
    // only the agreed terms' own key and field names (partner-authored on every
    // accept path); the operator reads which keys are short off the per-key
    // verdict on the columns step, not from this alert. Classified `config`, so
    // the alert offers start-over rather than a retry -- the same file refuses
    // identically however many times it runs.
    //
    // A file whose whole header read as one column takes the delimiter remedy
    // too: that reading holds every field in one column, and its remedy is the
    // delimiter this party chose rather than the terms the rest of this copy
    // names.
    return {
      category: "config",
      title: "This file cannot supply the linkage keys you agreed to",
      message:
        "This exchange matches on every linkage key its terms declare, and " +
        "your file cannot supply them all, so it stopped before connecting " +
        "and nothing left this device. Start over with a file whose columns " +
        "cover the agreed keys, or settle new terms with your partner over " +
        "the keys both of your files can supply." +
        (singleColumnInput ? ` ${CSV_DELIMITER_SINGLE_COLUMN_REMEDY}` : ""),
    };
  }
  return undefined;
}

/** A console run's terminal failure that the relayed event states as data: a
 * terms change, a catalog cause, the older version, or the exit code. */
function relayedTerminalContent(
  category: ExchangeErrorCategory,
  error: unknown,
  {
    channel,
    seat,
    thisSideNamed,
    sweepExchangeFiles,
    retainFiles,
  }: ResolvedFailureContext,
): FailureContent | undefined {
  // A run the partner's changed linkage terms stopped before any key moved.
  // The console's own account (the relay replaced the CLI's, which names
  // container paths), with the change beside it. Classified `config` whatever
  // the event said: a retry meets the same terms and refuses the same way.
  if (error instanceof RelayedTerminalError && error.termsChange !== undefined)
    return {
      category: "config",
      title: "Your partner's linkage terms changed",
      message: sanitizedFailureMessage(error),
      termsChange: error.termsChange,
    };
  // A console run that failed on a cause core's catalog names: core's sentence
  // with the console's own remedy. The CLI's report is left out, since its
  // remedy names a command-line flag this operator does not set. The one
  // security cause is the coordination server's certificate, which says
  // nothing about the partner.
  const causeCopy =
    error instanceof RelayedTerminalError &&
    error.failureCause !== undefined &&
    (category === "exchange" ||
      category === "config" ||
      error.failureCause.kind === "coordination-certificate-unverified")
      ? consoleFailureForCause(error.failureCause, {
          thisSideNamed,
          deleteModeSweep: sweepExchangeFiles && !retainFiles,
          seat,
        })
      : undefined;
  if (
    causeCopy !== undefined &&
    error instanceof RelayedTerminalError &&
    error.failureCause !== undefined
  ) {
    const cause = error.failureCause;
    return {
      // The partner's run stopped, the partner refused this side's
      // certificate for presenting none, the shared secret is unusable, the
      // folder needs cleaning, the coordination server refused the key, or
      // the partner opened a channel that can lose messages: neither a retry
      // nor a settings change on this run gets past it. A partner holding
      // another fingerprint for this side trusts the presented one on their
      // side, then this run is retried.
      ...(cause.kind === "partner-stopped-at-matching" ||
      (cause.kind === "partner-refused-certificate" &&
        cause.certificate === "absent") ||
      cause.kind === "shared-secret-unusable" ||
      cause.kind === "message-write-unconfirmed" ||
      cause.kind === "coordination-key-refused" ||
      cause.kind === "partner-channel-not-reliable"
        ? { category: "config" as const, settingsCannotResolve: true as const }
        : cause.kind === "partner-refused-certificate"
          ? { category: "exchange" as const }
          : { category }),
      ...causeCopy,
      // A certificate the host does not trust is fixed outside the app, and a
      // fresh invitation names the same server.
      ...(cause.kind === "coordination-certificate-unverified" &&
      cause.check === "failed"
        ? { stepOutsideApp: true as const }
        : {}),
      ...((cause.kind === "partner-never-arrived" &&
        cause.sharedName === true) ||
      cause.kind === "shared-name-at-entry"
        ? { sharedName: true }
        : {}),
      // What only the CLI's report states: why the count failed, the
      // transport's own error, or the files the entry check found.
      ...((cause.kind === "set-over-limit" && cause.limit === "uncounted") ||
      cause.kind === "message-write-unconfirmed" ||
      cause.kind === "shared-name-at-entry"
        ? reportedCauseFields(causeChainReport(error))
        : {}),
    };
  }
  // The CLI's report is left out: its cause chain names the command-line flag
  // and the setting for the inactivity limit.
  const sweptHandshakeTimeout =
    error instanceof RelayedTerminalError && category === "exchange"
      ? consoleSweptHandshakeTimeout(error.failureCause, {
          channel,
          deleteModeSweep: sweepExchangeFiles && !retainFiles,
        })
      : undefined;
  if (sweptHandshakeTimeout !== undefined)
    return { category, ...sweptHandshakeTimeout };
  // A console run refused over a version mismatch, where the CLI states which
  // party runs the older version: the copy names that party and its update in
  // place of the partner refusal's below. The CLI's next step is left out,
  // since this copy states the step.
  if (
    error instanceof RelayedTerminalError &&
    error.olderVersion !== undefined
  ) {
    const copy = versionMismatchCopy(error.olderVersion);
    return {
      category: "config",
      title: copy.title,
      message: partnerProtocolRefusalMessage("The exchange", copy),
      settingsCannotResolve: true,
      ...reportedCauseFields(relayedReport(error)),
    };
  }
  // A console run the partner or the agreed terms refused (the CLI's exit 76):
  // the partner's refusal, which a retry and a change to this party's settings
  // both meet again, so it takes the config category and no retry. The CLI's
  // next step is left out: this copy states the step, and the CLI's names its
  // own commands.
  if (
    error instanceof RelayedTerminalError &&
    error.exitCode === PARTNER_REFUSED_EXIT_CODE &&
    category === "exchange"
  )
    return {
      category: "config",
      title: "Your partner refused this exchange",
      message:
        "Your partner, or the terms you both agreed on, stopped this exchange, " +
        "and running it again stops the same way. Contact your partner " +
        "before running it again.",
      settingsCannotResolve: true,
      ...reportedCauseFields(relayedReport(error)),
    };
  return undefined;
}

/** A browser SFTP run stopped at sign-in or over the partner's file handling. */
function browserSftpSignInContent(
  category: ExchangeErrorCategory,
  error: unknown,
  { seat }: ResolvedFailureContext,
): FailureContent | undefined {
  // The partner's hello states a file handling this browser does not run.
  // Try again runs once the partner changes it.
  if (error instanceof BrowserSftpFileHandlingMismatchError)
    return {
      category: "exchange",
      title: SFTP_FILE_HANDLING_MISMATCH_TITLE,
      message: webFailureMessage(error),
    };
  // A browser SFTP run stopped before signing in, by a refusal composed from
  // local values that states its own next step: shown as the alert's message,
  // with the one recovery that step allows. A declined first-use question is
  // asked again by a retry, so it takes the retryable category.
  const signInRecovery = browserSftpSignInRecovery(error);
  // The inviter's password is typed at the run, so a missing or refused one
  // is typed again in the alert and the run retried on the same invitation.
  if (signInRecovery === "change-connection" && seat === "inviter")
    return {
      category: "exchange",
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      message: sanitizedFailureMessage(error),
      passwordRefused: true,
    };
  // This browser signs in only with a password, so the inviter's way on is a
  // fresh invitation saved for the command-line tool.
  if (signInRecovery === "none" && seat === "inviter")
    return {
      category: "config",
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      message: SFTP_NO_PASSWORD_INVITER_MESSAGE,
    };
  if (signInRecovery !== undefined)
    return {
      category: signInRecovery === "retry" ? "exchange" : category,
      title:
        signInRecovery === "retry"
          ? SFTP_KEY_NOT_TRUSTED_TITLE
          : SFTP_SIGN_IN_REFUSED_TITLE,
      message: sanitizedFailureMessage(error),
      ...(signInRecovery === "change-connection" && {
        changeSftpConnection: true as const,
      }),
      ...(signInRecovery === "none" && { stepOutsideApp: true as const }),
    };
  return undefined;
}

/** Any other fault in this party's own configuration. */
function ownConfigurationContent(
  category: ExchangeErrorCategory,
  error: unknown,
): FailureContent | undefined {
  if (category !== "config") return undefined;
  // A prepare-time fault in the operator's OWN config, safe to show because
  // an OperatorConfigError's message names only local content (the
  // lifecycle scopes "config" to that type). Not a transport drop -- retrying
  // as-is fails identically -- so the alert offers start-over (back to
  // Review & create with every input intact, where the work column's
  // Problems block routes to the fix) rather than a retry.
  return {
    category,
    title: "Could not prepare the exchange",
    message: sanitizedFailureMessage(error),
  };
}

/** Every failure of the security category that no family above it states. */
function securityContent(
  category: ExchangeErrorCategory,
  error: unknown,
  { seat }: ResolvedFailureContext,
): FailureContent | undefined {
  if (category !== "security") return undefined;
  // A refusal the console relayed whose own message states the cause and the
  // next step (docs/spec/CLI_EVENTS.md, The self-explaining marker): a
  // partner certificate that does not match the pinned fingerprint is the
  // case this exists for, and the fixed copy below would report it as a
  // failed invitation check and send the operator to re-invite, which fixes
  // nothing. Checked before the invitation branch, whose title is wrong
  // here. Still the security category, so the alert offers no retry -- the
  // same partner certificate is refused however many times it runs.
  //
  // One of core's five terms-time pin refusals takes the console's own
  // remedy copy instead of the refusal's, whose next step is a
  // configuration-file edit ({@link consolePartnerCertificateRefusal}); every
  // other self-explaining refusal states a step that holds here and is shown
  // as it arrived.
  if (error instanceof RelayedSelfExplainingError) {
    const relayed = sanitizedFailureMessage(error);
    const divergence = error.partnerCertificate;
    const copy = consolePartnerCertificateRefusal(relayed, seat, divergence);
    if (copy !== undefined && divergence !== undefined)
      return {
        category,
        title: DIVERGENT_CERTIFICATE_TITLE,
        message: copy,
        partnerCertificate: divergence,
      };
    return {
      category,
      title: "The exchange stopped on a trust check",
      message: copy ?? relayed,
    };
  }
  // The same refusals raised in this browser take its own copy, which names
  // the signed-receipt card's controls.
  const ownCertificateRefusal =
    error instanceof RelayedTerminalError
      ? undefined
      : ownCertificateRefusalCopy(
          sanitizedFailureMessage(error),
          seat,
          divergentPartnerCertificate(error),
        );
  if (ownCertificateRefusal !== undefined)
    return {
      category,
      title: "The exchange stopped on a trust check",
      message: ownCertificateRefusal,
    };
  // A browser SFTP run's server key matched no pin: the invitation is
  // still good, and the refusal states the browser's own next step.
  if (isBrowserHostKeyMismatch(error))
    return {
      category,
      title: HOST_KEY_MISMATCH_TITLE,
      message: sanitizedFailureMessage(error),
      changeSftpConnection: true,
    };
  // A tagged credential/expiry error's message is composed only from local
  // values and holds its own recovery guidance (core's recovery-hint
  // contract, preserved across authenticateExchange's re-wrap), so it is
  // safe and more accurate to show than partner-blame copy: an expired
  // invitation is not a failed partner check. Still the security category,
  // so the alert offers only a fresh invitation -- correct for expiry too.
  if (hasRecoveryHint(error)) {
    return {
      category,
      title: "This invitation can no longer be used",
      message: sanitizedFailureMessage(error),
    };
  }
  // The authenticated key exchange failed closed: this connection could not
  // be confirmed as the invited partner. Not retryable -- a silent retry
  // would re-run into the same wrong secret, or into a peer that is
  // tampering -- so the copy forbids it and steers to a fresh invitation.
  // The underlying error is dev-gated to the console (below) and kept out
  // of the alert: the kex failure message is non-oracular by design.
  // A console inviter's earlier pair stays in the working folder, where
  // alcove invite refuses to create the next invitation over it.
  return {
    category,
    title: "Could not verify your partner",
    message:
      "The check that proves the other side holds this invitation's " +
      "secret did not pass. " +
      (isConsoleBuild() && seat === "inviter"
        ? `Do not retry; start over, ${moveOutOfWorkingFolderStep()}, ` +
          "and create a fresh invitation."
        : "Do not retry; start over with a fresh invitation."),
  };
}

/** A partner who never connected, or a connection that failed or stopped for a
 * cause this browser can name. */
function connectionContent(
  category: ExchangeErrorCategory,
  error: unknown,
  { seat }: ResolvedFailureContext,
): FailureContent | undefined {
  // The partner never arrived in the time this page waited: nothing connected,
  // so nothing was sent, and the same invitation can be waited on again. The
  // inviter's SFTP run states it as core's file-sync cause.
  const fileSyncNoShow =
    seat === "inviter" &&
    !(error instanceof RelayedTerminalError) &&
    failureCauseOf(error)?.kind === "partner-never-arrived";
  if (error instanceof PartnerNoShowError || fileSyncNoShow) {
    const until = timeOfDayLabel(
      (error instanceof PartnerNoShowError ? error.waitedUntil : undefined) ??
        new Date(),
    );
    return seat === "inviter"
      ? {
          category: "exchange",
          title: "Your partner did not connect",
          message:
            `Your partner did not connect by ${until}, so this page stopped ` +
            "waiting. None of your data was sent.",
          partnerNoShow: true,
        }
      : {
          category: "exchange",
          title: "Your partner's page did not answer",
          message:
            `Your partner's page did not answer by ${until}. It may have ` +
            "closed, or your partner may not have opened it yet. None of " +
            "your data was sent.",
          partnerNoShow: true,
        };
  }
  // The coordination server the invitation's Connection settings named did
  // not answer the inviter's registration: the setting, not a passing network
  // fault, is the likely cause, so the copy names the server and the field.
  if (error instanceof CoordinationServerUnreachableError)
    return {
      category: "exchange",
      title: "Your coordination server did not answer",
      message: coordinationServerUnreachableMessage(error.server),
      coordinationServerUnreachable: true,
    };
  // The partner sent nothing during matching for as long as the run waits.
  // Core's sentence states the wait, so no report block repeats it.
  const stoppedResponding = partnerStoppedRespondingCopy(error);
  if (stoppedResponding !== undefined)
    return { category, ...stoppedResponding };
  // The partner's messages arrived faster than this browser read them: core's
  // sentence and remedy in place of the connection copy below, with the retry,
  // which can succeed. Read off the cause, which a transport wrap keeps.
  const ownCause =
    error instanceof RelayedTerminalError ? undefined : failureCauseOf(error);
  if (ownCause?.kind === "unread-messages-over-limit")
    return {
      category,
      title: UNREAD_MESSAGES_OVER_LIMIT_TITLE,
      message: `${failureCauseSentence(ownCause)} ${UNREAD_MESSAGES_OVER_LIMIT_REMEDY}`,
    };
  // The channel the partner opened can lose or reorder messages, and this
  // browser refused it before any frame: no setting here changes what the
  // partner's software opens, so the `config` category withholds the retry.
  if (ownCause?.kind === "partner-channel-not-reliable")
    return {
      category: "config",
      settingsCannotResolve: true,
      title: PARTNER_CHANNEL_NOT_RELIABLE_TITLE,
      message: `${failureCauseSentence(ownCause)} ${PARTNER_CHANNEL_NOT_RELIABLE_REMEDY}`,
    };
  // This browser's connection to the coordination server failed: core's
  // sentence and remedy, which the connection copy below would leave to the
  // report.
  if (ownCause?.kind === "coordination-server-connection-failed")
    return {
      category,
      title: COORDINATION_SERVER_CONNECTION_FAILED_TITLE,
      message: `${failureCauseSentence(ownCause)} ${COORDINATION_SERVER_CONNECTION_FAILED_REMEDY}`,
    };
  // The coordination server refused this browser's key: the connection copy
  // below would call it a temporary problem, which a retry does not clear. The
  // `config` category withholds the retry, and each seat offers the fresh
  // invitation its copy names, where the Coordination server is changed.
  if (ownCause?.kind === "coordination-key-refused")
    return {
      category: "config",
      settingsCannotResolve: true,
      title: "The coordination server refused this connection",
      message: webFailureMessage(error),
    };
  // This browser's connection to a WebSocket relay failed or was refused, or
  // its SFTP connect timed out or the server could not create the lock file:
  // core's sentence and this app's remedy, as for the coordination server.
  const causeTitle =
    ownCause === undefined
      ? undefined
      : (relayFailureTitle(ownCause) ?? sftpFailureTitle(ownCause));
  if (ownCause !== undefined && causeTitle !== undefined)
    return {
      category,
      title: causeTitle,
      message: [failureCauseSentence(ownCause), webRemedyForCause(ownCause)]
        .filter((part) => part !== undefined)
        .join(" "),
    };
  // A PSI worker of a split operation reported no progress: a fault on this
  // device, which the connection copy below would misname.
  const stalled = shardStalledCopy(error);
  if (stalled !== undefined) return { category, ...stalled };
  // A failure whose own message states the cause and the next step -- relayed
  // with `recoveryHint` (docs/spec/CLI_EVENTS.md) or raised marked in this
  // browser, such as core's reply-cap fault: "report it; retrying will not
  // help". The transport copy below would contradict that step, so a sentence
  // pointing at the report replaces it. The report stays in the labeled block:
  // unlike the pin refusals above, its chain can hold a partner- or
  // server-chosen detail.
  if (hasRecoveryHint(error)) {
    const reported = sanitizedFailureMessage(error);
    return {
      category,
      title: "Exchange failed",
      message:
        reported.trim() === ""
          ? "The exchange stopped."
          : "The exchange stopped. Its report below states the cause and " +
            "what to do next.",
      ...reportedCauseFields(reported),
    };
  }
  return undefined;
}

/** The alert of a failure no family states. */
function unattributedFailureContent(
  category: ExchangeErrorCategory,
  error: unknown,
  { channel, seat }: ResolvedFailureContext,
): FailureContent {
  // Generic, retryable transport/exchange failure, a mid-run drop among them --
  // agreed payload columns may already have flowed to the authenticated partner,
  // so the copy must not claim the data stayed local. The error's own text can be
  // partner- or server-authored, which the display escape bounds but does not
  // attribute, so it goes to `reportedCause` for the alert's labeled block rather
  // than into this copy (docs/notes/reported-failure-cause.md).
  //
  // A filedrop run never opens a connection: its two halves rendezvous through a
  // synced shared folder, so a temporary-connection message misdirects. Its
  // copy names no cause, since a partner that never arrived is stated above
  // and anything else is the report's to state. Both messages are built from
  // operator-known facts alone and keep the retry affordance.
  return {
    category,
    title: "Exchange failed",
    message:
      channel === "filedrop"
        ? "The exchange through the shared folder stopped before it " +
          `finished. ${SHARED_FOLDER_SYNC_STEP}`
        : "The exchange could not be completed - usually " +
          `${TEMPORARY_CONNECTION_PROBLEM}.` +
          (failedWithDefaultRelayOff(error)
            ? ` ${seat === "acceptor" ? ACCEPTOR_DEFAULT_RELAY_OFF_REMEDY : INVITER_DEFAULT_RELAY_OFF_REMEDY}`
            : ""),
    ...(failedWithDefaultRelayOff(error) && { defaultRelayOff: true as const }),
    // A rejection that is not an `Error` has no chain to attribute, and its
    // `String()` form displays as `undefined` or `[object Object]` under a label
    // promising the exchange's own account of the failure. The fixed copy above
    // stands in its place.
    ...reportedCauseFields(
      error instanceof Error ? sanitizedFailureMessage(error) : "",
    ),
  };
}

/**
 * The families in the order they are tried: the first to return content states
 * the failure. The order decides the copy where two can state one failure, as
 * for a relayed terms change of the `config` category, which
 * {@link ownConfigurationContent} would state too.
 */
const FAILURE_FAMILIES: ReadonlyArray<FailureFamily> = [
  consoleApiRefusalContent,
  lostWriteContent,
  browserRunRefusalContent,
  relayedTerminalContent,
  browserSftpSignInContent,
  ownConfigurationContent,
  securityContent,
  connectionContent,
];

function failureContentFor(
  category: ExchangeErrorCategory,
  error: unknown,
  {
    inputSource,
    channel,
    seat = "inviter",
    identityLocationPicked = false,
    singleColumnInput = false,
    thisSideNamed = false,
    sweepExchangeFiles = false,
    retainFiles = false,
  }: FailureContext = {},
): FailureContent {
  const context: ResolvedFailureContext = {
    inputSource,
    channel,
    seat,
    identityLocationPicked,
    singleColumnInput,
    thisSideNamed,
    sweepExchangeFiles,
    retainFiles,
  };
  for (const familyContent of FAILURE_FAMILIES) {
    const content = familyContent(category, error, context);
    if (content !== undefined) return content;
  }
  return unattributedFailureContent(category, error, context);
}

/** The alert's title when the SFTP server's host key matched no pin. */
export const HOST_KEY_MISMATCH_TITLE = "The SFTP server's key does not match";

/** The alert's title when the operator's first-use answer gave no pin. */
export const SFTP_KEY_NOT_TRUSTED_TITLE =
  "The SFTP server's key was not trusted";

/** The alert's title when a browser SFTP run's password sign-in failed. */
export const SFTP_SIGN_IN_REFUSED_TITLE =
  "Could not sign in to the SFTP server";

/** The inviter's alert when the SFTP server takes no password. */
export const SFTP_NO_PASSWORD_INVITER_MESSAGE =
  "The SFTP server does not accept a password for this account, and this " +
  "browser signs in only with a password, so this invitation cannot run " +
  "here. Start over with a fresh invitation and choose Run it in my own " +
  "command-line tool instead: the exchange file you save comes with a new " +
  "invitation to send your partner.";

/**
 * What the run's alert says when the coordination server the invitation's
 * Connection settings named, `server`, did not answer: the server, then how
 * to retry or change it and start over.
 *
 * @internal exported for testing
 */
export function coordinationServerUnreachableMessage(server: string): string {
  return (
    `This page could not connect to ${sanitizeForDisplay(server)}, the ` +
    "coordination server this invitation names. Your partner cannot use " +
    "this invitation until that server answers. Ask whoever runs it to " +
    "check it, then choose Try again. Or choose Start over with a fresh " +
    "invitation, change the Coordination server under Connection settings, " +
    "and send your partner the new invitation."
  );
}

/**
 * The transport a console server-job run rides. No arm has a connection
 * field: the console holds the authored SFTP connection and coordination
 * server. The webrtc arm names the server and relay the invitation sends the
 * partner to, for the console to refuse the run unless they are the ones it
 * holds. An
 * endpoint the console cannot mint (no host or no path) throws. A run of the
 * opened configuration, `mountedConfigurationOpened`, dials the server its
 * file names, so its webrtc arm names none.
 */
export function inviterServerJobTransport(
  channel: Exclude<Transport, "browser">,
  minted: Pick<GeneratedInvitation, "connectionEndpoint">,
  mountedConfigurationOpened = false,
): ServerJobExchangeTransport {
  if (channel !== "webrtc" || mountedConfigurationOpened) return { channel };
  const endpoint = minted.connectionEndpoint;
  if (endpoint?.channel !== "webrtc") return { channel };
  if (endpoint.host === "" || endpoint.path === undefined)
    throw new Error(
      "The console minted a WebRTC invitation endpoint with no host or no " +
        `path (host "${endpoint.host}", path ${String(endpoint.path)}).`,
    );
  return {
    channel,
    signalingServer: {
      host: endpoint.host,
      ...(endpoint.port !== undefined ? { port: endpoint.port } : {}),
      path: endpoint.path,
      ...(endpoint.relay !== undefined ? { relay: endpoint.relay } : {}),
    },
  };
}

/** The run choices both seats' server-job configs forward to the intent, each
 * composing no key when absent. */
export interface ServerJobRunChoices {
  /** The field delimiter the operator chose at the file step, composed into the
   * config the console hands the CLI so the run reads the mounted file and writes
   * its result the way the console profiled it. Absent composes no key, which
   * reads and writes commas. */
  csvDelimiter?: string;
  /** The file-handling choices of the step before the run (the inviter's review
   * step, the acceptor's confirm-columns step), already resolved through the
   * retain-mode implication. Absent when the operator changed nothing, so the
   * composed config has no `options` block at all. */
  options?: JobExchangeOptions;
  /** The same step's per-run diagnostic and recovery choices, forwarded to the
   * intent unchanged. */
  runDiagnostics?: RunDiagnosticsIntentFields;
  /** The same step's receipt-signing and retention choices, forwarded to the
   * intent unchanged. */
  receipts?: ReceiptsIntentFields;
}

/**
 * Assemble the {@link ServerJobExchangeDriverConfig} for a console server-job
 * invite -- a file-drop, SFTP or WebRTC exchange the console runs on this
 * party's behalf. `transport` picks the intent arm; the SFTP arm has no connection
 * field because the console reads the operator-authored connection off
 * `GET /api/jobs/sftp`, so no host, credential, or fingerprint transits the
 * browser. Everything below the discriminant is channel-independent.
 * `linkageTerms` is the same value embedded in the minted token, reused
 * rather than re-derived, so the terms the partner adopts cannot diverge
 * from the terms this run executes on.
 *
 * This party's authored metadata and standardization ride along when the
 * mint resolved them, so the console's CLI honors the operator's data-prep
 * edits rather than inferring metadata from the CSV column names; an
 * unresolved field is forwarded as absent, matching how the browser path
 * guards these fields.
 *
 * `loadedEnforcementRecords` are the records a configuration opened from the
 * mount states and this console has no control for. An invitation authored here
 * states none of its own, so they ride to the intent as the file stated them
 * and the composed configuration states them back (docs/spec/EXCHANGE_FILE.md,
 * "The record that must survive").
 *
 * Pure and exported so the derivation is the tested boundary, pinned without
 * running the hook.
 *
 * @internal
 */
export function inviterServerJobConfig({
  minted,
  inputSource,
  transport,
  csvDelimiter,
  options,
  runDiagnostics,
  receipts,
  loadedEnforcementRecords,
  mountedConfigurationOpened,
}: {
  minted: Pick<
    GeneratedInvitation,
    | "linkageTerms"
    | "metadata"
    | "standardization"
    | "includeOwnColumns"
    | "includeMatchingKey"
  > &
    Partial<Pick<GeneratedInvitation, "sharedSecret">>;
  inputSource: JobInputSource;
  transport: ServerJobExchangeTransport;
  /** The enforcement records a loaded configuration stated, forwarded unchanged.
   * Absent for an exchange authored here, which states none. */
  loadedEnforcementRecords?: LoadedEnforcementRecords;
  /** Whether the operator opened the mounted configuration for this exchange,
   * forwarded unchanged. False for an exchange authored here, whose hand-off
   * then merges nothing from the mount. True sends no secret: the run uses
   * the key file beside the opened configuration. */
  mountedConfigurationOpened?: boolean;
} & ServerJobRunChoices): ServerJobExchangeDriverConfig {
  return {
    transport,
    side: "inviter",
    linkageTerms: minted.linkageTerms,
    ...(mountedConfigurationOpened === true || minted.sharedSecret === undefined
      ? {}
      : { sharedSecret: minted.sharedSecret }),
    inputSource,
    ...(minted.metadata !== undefined ? { metadata: minted.metadata } : {}),
    ...(minted.standardization !== undefined
      ? { standardization: minted.standardization }
      : {}),
    ...(minted.includeOwnColumns !== undefined
      ? { includeOwnColumns: minted.includeOwnColumns }
      : {}),
    ...(minted.includeMatchingKey !== undefined
      ? { includeMatchingKey: minted.includeMatchingKey }
      : {}),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    ...(options !== undefined ? { options } : {}),
    ...(runDiagnostics !== undefined ? { runDiagnostics } : {}),
    ...(receipts !== undefined ? { receipts } : {}),
    ...(mountedConfigurationOpened !== undefined
      ? { mountedConfigurationOpened }
      : {}),
    ...loadedEnforcementRecords,
  };
}

/**
 * The body of the console's `POST /api/jobs/invitation`: the settings the
 * run's intent states ({@link inviterServerJobConfig}), less any secret, and
 * the lifetime, so the `alcove.yaml` the console writes before `alcove invite`
 * mints over it is the one the run reads.
 *
 * @internal exported for testing
 */
export function consoleInvitationRequest({
  prepared,
  inputSource,
  transport,
  ...choices
}: {
  prepared: ConsoleInvitationMintRequest;
  inputSource: JobInputSource;
  /** The run's channel; a webrtc one names the server this page showed, for
   * the console to refuse the mint unless it is the one it holds. */
  transport: ServerJobExchangeTransport;
} & ServerJobRunChoices): JobInvitationRequest {
  if (inputSource.kind !== "workFile")
    throw new Error("a console invitation reads a mounted input file");
  const intent = intentFor(
    inviterServerJobConfig({
      minted: prepared,
      inputSource,
      transport,
      ...choices,
    }),
  );
  const {
    mode: _mode,
    sharedSecret: _sharedSecret,
    inputCsv: _inputCsv,
    expectedPartnerDeduplicate: _expectedPartnerDeduplicate,
    mountedConfigurationOpened: _mountedConfigurationOpened,
    ...settings
  } = intent;
  return {
    ...settings,
    side: "inviter",
    inputFile: { name: inputSource.name },
    lifetimeSeconds: prepared.lifetimeSeconds,
  };
}
