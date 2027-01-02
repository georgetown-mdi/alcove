import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  ONE_FOLDER_AGAINST_TWO,
  PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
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
} from "@alcove/connection/partnerAbortFrame";
import {
  joinErrorCauseChain,
  redactAndSanitizeForDisplay,
  sanitizeErrorChainLinks,
  sanitizeErrorForDisplay,
  sanitizeErrorForDisplayWithStep,
  sanitizeSpansKeepingLineBreaks,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  partnerStoppedKeyExchange,
  unencryptedMessageRefused,
} from "@alcove/connection/keyExchangeAbort";
import {
  termsDifferenceRefusedBy,
  termsRefusalUnsentColumns,
} from "@alcove/exchange/protocolSetup";
import { PARTNER_REFUSED_EXIT_CODE } from "@alcove/cli-contract";
import { divergentPartnerCertificate } from "@alcove/exchange/signingChecks";
import { isPartnerProtocolRefusal } from "@alcove/connection/failureClass";
import { partnerDidNotAnswerAtRelay } from "@alcove/relay/relayFallback";

import {
  BrowserSftpFileHandlingMismatchError,
  SFTP_FILE_HANDLING_MISMATCH_TITLE,
} from "@psi/transport/browserSftpFileHandlingMismatch";
import {
  BrowserSftpFolderError,
  SFTP_FOLDER_UNUSABLE_TITLE,
} from "@psi/transport/browserSftpFolderError";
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
  GO_BACK_TO_EDITING,
  NEWER_KEY_FILE_REMEDY,
  NEWER_KEY_FILE_TITLE,
  OPEN_THE_CONFIGURATION_FROM_THE_START_PAGE,
  SFTP_SERVER_CHANGED_TITLE,
  USE_FILE_IDENTITY_LABEL,
  newInvitationFromConfigurationStep,
  sftpServerChangedMessage,
} from "@console/mountedConfiguration";
import {
  INVITATION_NOT_HELD_REMEDY,
  keptWorkingFolderFilesSteps,
  moveOutOfWorkingFolderStep,
} from "@console/consoleInvitationModel";
import {
  JobApiRequestError,
  JobIntentColumnNameError,
  RelayedSelfExplainingError,
  RelayedTerminalError,
  readWatchedRunError,
} from "@psi/jobClient/serverJobExchangeDriver";
import {
  SERVER_REFUSAL_TEXT,
  serverRefusalOf,
  serverRefusalRetriedNote,
} from "@psi/transport/serverRefusalRetry";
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
  TERMS_DIFFER,
  TERMS_DIFFER_PLAN,
  TERMS_DIFFER_STOPPED,
} from "@alcove/failure-causes/termsDifference";
import {
  blankColumnsSentence,
  blankColumnsStep,
  blankColumnsStoppedOver,
  blankColumnsTitle,
} from "@psi/blankColumns";
import {
  browserHostKeyMismatchMessage,
  isBrowserHostKeyMismatch,
} from "@psi/transport/browserSsh/browserHostKeyMismatch";
import {
  browserSftpSignInRecovery,
  browserSftpSignInRefusalIn,
} from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import { AcceptedSignalingServerUnsetError } from "@psi/jobClient/signalingServerClient";
import { CSV_DELIMITER_SINGLE_COLUMN_REMEDY } from "@components/csvDelimiterChoice";
import { InvitationExpiresBeforeSignInError } from "@exchange/hostedSftpRun";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { SPLIT_RENDEZVOUS_RETAIN_ALERT } from "@console/filedropRendezvousChoice";
import { consoleJobColumnRefusalAlert } from "@psi/columnNames";
import { consoleTermsDifferenceContent } from "@console/consoleTermsDifference";
import { failedWithDefaultRelayOff } from "@psi/transport/iceGathering";
import { hasRecoveryHint } from "@psi/authenticateExchange";
import { isolatedColumnName } from "@components/ColumnName";
import { quickExchangeSftpRefusalCopy } from "@console/quickExchangeSftpRefusal";
import { serverExcessErrorIn } from "@psi/transport/browserSsh/browserSshErrors";
import { sftpRelayFailureOf } from "@psi/transport/browserSsh/browserSftpRelayFailure";
import { unsentColumnsCopy } from "@exchange/unsentColumnsCopy";

import {
  COORDINATION_SERVER_CONNECTION_FAILED_TITLE,
  HOST_KEY_MISMATCH_TITLE,
  NO_DIRECT_CONNECTION_TITLE,
  PARTNER_CHANNEL_NOT_RELIABLE_TITLE,
  SFTP_SERVER_SENT_TOO_MUCH_TITLE,
  SFTP_SIGN_IN_REFUSED_TITLE,
  UNREAD_MESSAGES_OVER_LIMIT_TITLE,
  defaultRelayOffStep,
  noDirectConnectionStep,
  relayFailureTitle,
  sftpFailureTitle,
  webFailureMessage,
  webRemedyForCause,
} from "@exchange/webFailureRemedy";
import { CoordinationServerUnreachableError } from "@psi/transport/signalingAddress";

import { isConsoleBuild } from "@utils/clientConfig";

import {
  PartnerNoShowError,
  isPartnerNoShow,
} from "@psi/transport/waitForConnection";
import { PartnerSecretNotSavedError } from "@psi/partnerSecretNotSaved";
import { ProviderTurnMintError } from "@psi/transport/providerTurn";
import { tooLargeReadingOf } from "@psi/managed/managedRun";

import {
  PARTNER_CONNECTION_CLOSED_TITLE,
  PARTNER_DATA_UNUSABLE_PROBLEM,
  PARTNER_DATA_UNUSABLE_REMEDY,
  PARTNER_DATA_UNUSABLE_TITLE,
  PARTNER_REFUSED_SET_PROBLEM,
  PARTNER_REFUSED_SET_REMEDY,
  PARTNER_REFUSED_SET_TITLE,
  PARTNER_SECRET_NOT_SAVED_PROBLEM,
  PARTNER_SECRET_NOT_SAVED_TITLE,
  PARTNER_SET_TOO_LARGE_PROBLEM,
  PARTNER_SET_TOO_LARGE_REMEDY,
  PARTNER_SET_TOO_LARGE_TITLE,
  earlierAttemptFileCopy,
  otherRunFilesCopy,
  partnerFileTooOldCopy,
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

import {
  sftpFolderMessage,
  sftpRelayNotUsableCopy,
} from "./sftpConnectionFailureCopy";

import { oneOffTurnKeyFailure } from "./oneOffTurnKey";
import { timeOfDayLabel } from "./exchangeRun";

import type {
  BlankMatchingColumn,
  FailureCause,
} from "@alcove/failure-causes/failureCause";
import type { DivergentPartnerCertificate } from "@alcove/exchange/signingChecks";

import type {
  JobInputSource,
  RelayedTermsChange,
} from "@psi/jobClient/serverJobExchangeDriver";
import type { ExchangeErrorCategory } from "@psi/exchangeLifecycle";
import type { ExchangeSeat } from "./exchangeRun";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import type { PartnerCertificateTrustEnding } from "@psi/jobClient/partnerCertificateTrustClient";

import type {
  JobCreateRefusalReason,
  RefusedSftpServer,
} from "@alcove/console-job-api/jobCreateRefusal";
import type { RunConfiguration } from "@alcove/console-job-api/runConfiguration";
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
  /** The columns of this party's file the run stopped on because they are
   * blank ({@link useRunBlankColumns}). */
  blankColumns?: ReadonlyArray<BlankMatchingColumn>;
  /** How the parties' terms differ where that stopped a console run, shown
   * beside the alert's copy; absent on every other failure. */
  termsChange?: RelayedTermsChange;
  /** The pin and the presented fingerprint of a console run that refused a
   * partner certificate other than the pin, which the alert's trust control
   * is bound to; absent on every other failure. */
  partnerCertificate?: DivergentPartnerCertificate;
  /** The console's answer to a trust of {@link partnerCertificate}, once it
   * ended the trust step ({@link withPartnerCertificateAnswered}). */
  partnerCertificateAnswer?: PartnerCertificateTrustEnding;
  /** Set beside {@link partnerCertificate} on a run of the `alcove.yaml` the
   * operator opened, the one kind of run retried over a changed file. */
  openedConfigurationRun?: true;
  /** Set on a `config` failure that no change to this party's exchange
   * settings resolves: the partner's refusal, a set over a size ceiling, or
   * the coordination server's refusal of this browser's key. A
   * seat whose config recovery returns to its settings offers a fresh start
   * instead. */
  settingsCannotResolve?: true;
  /** Set where the console no longer holds the accepted invitation, whose next
   * step is on the start page. */
  invitationNotHeld?: true;
  /** Set on a `config` failure whose cause may be this party's settings or
   * the invitation itself, as for an acceptance `alcove accept` refused. The
   * acceptor's seat offers a fresh invitation beside its way back to the
   * columns. */
  invitationMayResolve?: true;
  /** Set when the partner never connected in the time this page waited. The
   * seat offers its retry as "Keep waiting", on the same invitation. */
  partnerNoShow?: true;
  /** Set when a setting a fresh invitation changes may be the cause: the
   * coordination server the invitation names did not answer, or the connection
   * did not open with this site's relay server off. The inviter's seat offers
   * the fresh invitation beside its retry. For a run of an opened
   * configuration, which has no invitation, set where the remedy is on the
   * review step Start over returns to. */
  freshInvitationBesideRetry?: true;
  /** Set when this party's SFTP connection, set on the screen the run started
   * from, may be the cause of a failure a retry can also get past. Each seat
   * offers its way back to it beside the retry. */
  connectionMayResolve?: true;
  /** Set when the fix for a browser SFTP run's failure is in this party's SFTP
   * connection: a server key matching none of the exchange's pins. Each seat
   * offers one way back to where it is set -- the inviter's Review & create,
   * the acceptor's columns step -- and no retry, fresh invitation, or
   * start-over. */
  changeSftpConnection?: true;
  /** Set on a browser SFTP run whose password or private key file was missing
   * or refused. Each seat takes the username and either of them again beside
   * its retry on the same invitation, and offers a way back to the SFTP
   * connection, where the relay is set. */
  signInRefused?: true;
  /** What the acceptor's seat states beside its way back to the Connection
   * settings, where the TURN key is changed or removed, set when the run's
   * TURN provider issued no credential for that key. The seat shows both only
   * while the invitation can still run. */
  changeTurnKeyStep?: string;
  /** Set on the acceptor's run in this browser that did not connect with this
   * site's relay server switched off: the seat shows the switch beside its
   * retry. */
  offersDefaultRelay?: true;
  /** Set on the acceptor's run in this browser that found no direct
   * connection, where the site offers no relay to switch on: the seat offers
   * its way back to the Connection settings beside its retry. */
  offersConnectionSettings?: true;
  /** What to do before the retry. Each seat states it beside the retry alone,
   * so an alert whose invitation has expired does not. */
  retryStep?: string;
  /** Set when the failure's own message states a step outside this application,
   * as for a coordination server certificate this host does not trust, or
   * leaves the step to the report beneath it. The seat offers no action, save
   * the start page where {@link offersStartPage} is set. */
  stepOutsideApp?: true;
  /** Set beside {@link stepOutsideApp} where the report may state no step: the
   * inviter's and the acceptor's seat then offer the start page, the only way
   * out of the run on a narrow screen. */
  offersStartPage?: true;
  /** Set when a file with this side's name appeared while the partner never
   * arrived, so both sides likely set the same name. The seat offers its way
   * back to the settings, where that name is set, beside its retry. */
  sharedName?: true;
  /** Set on a refusal whose way on is opening alcove.yaml again, which the
   * inviter's seat offers in place of its retry and start-over. */
  reopensConfiguration?: true;
  /** Set on a console run of an invitation created or accepted here whose way
   * on is to open its files again: the files refuse the new invitation the
   * inviter's start-over leads to, and the console runs a changed file only
   * once it is opened. Each seat opens them itself: the inviter's in place of
   * its start-over, and the acceptor's in place of its columns step and of its
   * fresh-invitation link, which it still shows once an offered retry has
   * expired. An offered retry stays beside it. */
  opensFilesAgain?: true;
  /** Set where the console no longer has the run, one started here
   * ({@link goneRunFailure}) or one a busy create re-attached to
   * ({@link reattachedRunFailure}). No way on from it discards anything: a
   * restart may have left the run's folder, which is the operator's to keep. */
  runGone?: true;
  /** Set where this page lost the events of the console run it started, which
   * may still be going ({@link lostRunFailure}). The seat offers the start
   * page alone: its other ways on each discard the run. */
  connectionLost?: true;
  /** Whether the alert offers "Try again" and the seat's retry runs
   * ({@link retryDispositionFor}). Every retry control reads this rather than
   * {@link category}. */
  retry: RetryDisposition;
}

/** Whether a failed run may be retried as it stands. */
type RetryDisposition = "offered" | "withheld";

/**
 * Offered on the retryable `exchange` category only, and withheld there on an
 * internal fault (docs/spec/CLI_EVENTS.md, "The internal-fault code"), whether
 * the console relayed it or the library raised it in this tab on the browser
 * channel: a fault in Alcove itself, which a retry re-runs the whole exchange
 * to reach again. Withheld too where the alert's own action or step replaces it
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
    : `${report}\n${shownNextStep(error.nextStep)}`;
}

/** A relayed failure's next step, escaped save the parts marked as this party's
 * own, which show as typed. */
function shownNextStep(nextStep: string | MessageWithOperatorText): string {
  const { text } = sanitizeSpansKeepingLineBreaks(
    nextStep,
    WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  );
  return text;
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
 * What the CLI's report of a catalog cause adds to the catalog's sentence and
 * the remedy the console shows beside it: the cause chain behind the sentence.
 * The relay holds the CLI's remedy line apart from the report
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

/**
 * `message`, the console's own copy in place of the CLI's next step, with the
 * CLI's steps about the network's proxy
 * ({@link RelayedTerminalError.proxySteps}) beneath it, each escaped on a line
 * of its own.
 */
function withProxyStepsBeneath(
  message: string,
  error: RelayedTerminalError,
): string {
  return [
    message,
    ...error.proxySteps.map((step) =>
      sanitizeForDisplay(step, {
        maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
      }),
    ),
  ].join("\n");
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
export interface FailureContext extends RunConfiguration {
  /** Where the run's input came from. */
  inputSource?: JobInputSource;
  /** The channel the run used. */
  channel?: Transport;
  /** The SFTP server a browser run was to reach, where the person entered the
   * relay it dialed for this exchange. */
  enteredRelayHost?: string;
  /** The seat whose alert this is, which decides the recovery it names. */
  seat?: ExchangeSeat;
  /** The columns of the run's input, on a page that shows them. */
  inputColumns?: ReadonlyArray<string>;
  /** Whether this party's input read as a single column. */
  singleColumnInput?: boolean;
  /** Whether this side set a name for itself under the exchange-files card. */
  thisSideNamed?: boolean;
  /** Whether the run cleared leftover files at entry. */
  sweepExchangeFiles?: boolean;
  /** Whether the run kept its exchange files, which turns the sweep's
   * deletion off. */
  retainFiles?: boolean;
  /** Whether this is the start page's account of a run it found, whose way on
   * is Discard rather than its screen's own controls. */
  onStartPage?: boolean;
}

/** @internal */
export function failureFor(
  ...args: Parameters<typeof failureContentFor>
): RunFailure {
  const content = failureContentFor(...args);
  const retriedNote = serverRefusalRetriedNote(args[1]);
  return {
    ...content,
    ...(retriedNote !== undefined && {
      message: `${content.message} ${retriedNote}`,
    }),
    retry: retryDispositionFor(content, args[1]),
  };
}

/** What is said of a run the console no longer has: why, and, since nothing says
 * how far the run came, that its data may have been sent. */
const RUN_GONE_MESSAGE =
  "It was discarded, or the console restarted. It may have sent your data " +
  "to your partner, so check with them before you run it again.";

/**
 * The failure of a run a busy create re-attached a setup screen to. The start
 * page words it from the job's own facts, so this states none beyond how
 * {@link readWatchedRunError} reads the error. The retry starts the exchange
 * set up on the screen, and is withheld where its discard could stop a run
 * still going, or delete a completed run's results.
 */
export function reattachedRunFailure(
  category: ExchangeErrorCategory,
  error: unknown,
): RunFailure {
  switch (readWatchedRunError(error)) {
    case "lost":
      return {
        category: "exchange",
        title: "This page lost its connection to that exchange",
        message:
          "It may still be running. The start page shows where it stands.",
        retry: "withheld",
      };
    case "gone":
      return {
        category: "exchange",
        title: "The console no longer has that exchange",
        message: RUN_GONE_MESSAGE,
        runGone: true,
        retry: "offered",
      };
    case "stopped": {
      const completed = category === "output";
      return {
        category: completed ? "output" : "exchange",
        title: "That exchange has stopped",
        message: "The start page shows why, and what to do next.",
        retry: completed ? "withheld" : "offered",
      };
    }
  }
}

/**
 * The failure of a console run started on a setup screen whose events this
 * page lost ({@link readWatchedRunError} reads `lost`): the run may still be
 * going, so nothing here says that it stopped.
 */
export function lostRunFailure(): RunFailure {
  return {
    category: "exchange",
    title: "This page lost its connection to this exchange",
    message: "It may still be running. The start page shows where it stands.",
    connectionLost: true,
    retry: "withheld",
  };
}

/**
 * The failure of a console run started on a setup screen that the console no
 * longer has ({@link readWatchedRunError} reads `gone`).
 */
export function goneRunFailure(): RunFailure {
  return {
    category: "exchange",
    title: "The console no longer has this exchange",
    message: RUN_GONE_MESSAGE,
    runGone: true,
    retry: "offered",
  };
}

/** Whether `failure` ended its run, as any failure does but the loss of a run's
 * events ({@link RunFailure.connectionLost}). */
export function endedByFailure(failure: RunFailure | undefined): boolean {
  return failure !== undefined && failure.connectionLost !== true;
}

/** `failure` after the console answered a trust of the presented fingerprint
 * of its {@link RunFailure.partnerCertificate}: the working folder pins it
 * (`trusted`), it pins it but refuses the run's retry over a file changed since
 * (`trusted-file-changed`), or its pin changed since the run (`pin-changed`). The
 * first offers the retry, and the second does not. A changed pin offers it to a
 * run of the opened file alone: the console retries the pair of an invitation it
 * created or accepted only over the file as that run left it. An answer that
 * does not offer it opens the run's files again, as the answer's own step says.
 * Any other failure is returned as it is. */
export function withPartnerCertificateAnswered(
  failure: RunFailure | undefined,
  outcome: PartnerCertificateTrustEnding,
): RunFailure | undefined {
  if (failure?.partnerCertificate === undefined) return failure;
  const retried =
    outcome === "trusted" ||
    (outcome === "pin-changed" && failure.openedConfigurationRun === true);
  return {
    ...failure,
    partnerCertificateAnswer: outcome,
    ...(retried
      ? { retry: "offered" as const }
      : { opensFilesAgain: true as const }),
  };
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
 * How each seat does its part of the plan for terms that differ
 * (`TERMS_DIFFER_PLAN`): the inviter sends a fresh invitation with the agreed
 * terms, and the acceptor asks for one. Each names the control its seat's
 * alert offers.
 */
const TERMS_DIFFERENCE_STEP: Record<ExchangeSeat, string> = {
  inviter:
    "Choose Start over with a fresh invitation, and send your partner an " +
    "invitation with the terms you agree on.",
  acceptor:
    "Ask your partner for a new invitation with the terms you agree on, " +
    "then choose Start over with a fresh invitation to accept it.",
};

/**
 * The next step where only a fresh invitation can run, by seat: sent by the
 * inviter and asked for by the acceptor. Each names the control its seat's
 * alert offers.
 */
const FRESH_INVITATION_REMEDY: Record<ExchangeSeat, string> = {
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
      FRESH_INVITATION_REMEDY.inviter,
    acceptor:
      "Your partner could not save the new secret, so the exchange stopped. " +
      "Nothing changed on this side. " +
      FRESH_INVITATION_REMEDY.acceptor,
  };

/** How each seat's alert names the invitation. */
const INVITATION_NAME: Record<ExchangeSeat, string> = {
  inviter: "Your invitation",
  acceptor: "This invitation",
};

/** The alert content a refused job create shows: always `config` or the
 * retryable `exchange`. */
type JobCreateRefusalFailure = Omit<RunFailure, "retry" | "category"> & {
  category: "config" | "exchange";
};

/** What a refusal's copy reads beyond its token. */
interface JobCreateRefusalContext {
  seat: ExchangeSeat;
  /** The server a changed-server refusal names. */
  sftpServer?: RefusedSftpServer;
}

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
  // A run refused over exchange files in the working folder that are not as
  // its invitation, or its last run, left them.
  [WORKING_FOLDER_CONFIGURATION_PRESENT_REFUSAL]: ({ seat }) => ({
    category: "config",
    title: "The files in your working folder may have changed",
    message:
      `The console did not start this exchange. The ${JOB_FILE_NAMES.config} ` +
      `or ${JOB_FILE_NAMES.key} in your working folder is not as this ` +
      "exchange left it" +
      // A restart forgets an acceptance's reference, so its retry is refused
      // as an invitation not held.
      (seat === "acceptor" ? "" : ", or the console restarted") +
      `. To run what is there now, ${GO_BACK_TO_EDITING}.`,
    opensFilesAgain: true,
  }),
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
      "working folder. Check that the folder is there and that the console " +
      "has permission to write to it, then try again.",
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
  // as after its exchange started or a restart.
  [INVITATION_NOT_HELD_REFUSAL]: () => ({
    category: "config",
    title: "The console no longer has this invitation",
    message:
      "The console did not start this exchange. It no longer has the " +
      "invitation you opened. It lets go of one when its exchange starts " +
      `or the console restarts. ${INVITATION_NOT_HELD_REMEDY}`,
    settingsCannotResolve: true,
    invitationNotHeld: true,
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
      ".alcove.key, not an older copy, back beside alcove.yaml, then start " +
      "the run again. If you no longer have it, " +
      newInvitationFromConfigurationStep(true),
  }),
  [MOUNTED_KEY_FILE_INVALID_REFUSAL]: () => ({
    category: "config",
    title: "The .alcove.key in your working folder cannot be read",
    message:
      "The console did not start this exchange. The .alcove.key beside " +
      "alcove.yaml in your working folder is not a key file Alcove can " +
      "read. Check that it is a regular file with read permission, and " +
      "repair it if its contents are damaged. Do not put an older copy in " +
      "its place. Then start the run again. If you cannot repair it, move " +
      ".alcove.key out of your working folder and " +
      newInvitationFromConfigurationStep(true),
  }),
  [MOUNTED_KEY_FILE_NEWER_REFUSAL]: () => ({
    category: "config",
    title: NEWER_KEY_FILE_TITLE,
    message: NEWER_KEY_FILE_REMEDY,
  }),
  [MOUNTED_SIGNING_IDENTITY_MISMATCH_REFUSAL]: () => ({
    category: "config",
    title: "This configuration names its own signing key",
    message:
      "The console did not start this exchange. Your alcove.yaml signs " +
      "with a signing key file other than the one in use under Receipts and " +
      `record keeping. Open the file again, and choose ${USE_FILE_IDENTITY_LABEL} ` +
      "there if it is offered. Or turn the signed " +
      "receipt off to run this exchange unsigned, then start the run " +
      "again: the start saves that change to alcove.yaml. Or run the file " +
      "with Alcove on the command line, which signs with the key it " +
      "names.",
  }),
};

/** The alert for an inviter's run refused over the files already in the
 * working folder, worded as a refused mint's
 * ({@link keptWorkingFolderFilesSteps}); `whose` says what they belong to.
 * The refusal names neither file, so both are named. */
function workingFolderHoldsExchangeFailure(
  whose: string,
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
type ResolvedFailureContext = Pick<FailureContext, OptionalFailureContext> &
  Required<Omit<FailureContext, OptionalFailureContext>>;

type OptionalFailureContext =
  | "inputSource"
  | "inputColumns"
  | "channel"
  | "enteredRelayHost"
  | keyof RunConfiguration;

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
  { inputSource, channel, seat }: ResolvedFailureContext,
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

/** A run that completed and has no result, since the partner's data could not
 * be used. A console run (the CLI's exit 76) has the CLI's own next step, or
 * its whole report where the event holds no step apart from it. */
function unusablePartnerDataContent(
  category: ExchangeErrorCategory,
  error: unknown,
): FailureContent | undefined {
  if (category !== "output") return undefined;
  const title = PARTNER_DATA_UNUSABLE_TITLE;
  if (isPartnerProtocolRefusal(error))
    return {
      category,
      title,
      message: `${PARTNER_DATA_UNUSABLE_PROBLEM} ${PARTNER_DATA_UNUSABLE_REMEDY}`,
      ...reportedCauseFields(sanitizedFailureMessage(error)),
    };
  if (
    !(error instanceof RelayedTerminalError) ||
    error.exitCode !== PARTNER_REFUSED_EXIT_CODE
  )
    return undefined;
  return error.nextStep === undefined
    ? { category, title, message: sanitizedFailureMessage(error) }
    : {
        category,
        title,
        message: shownNextStep(error.nextStep),
        ...reportedCauseFields(relayedReport(error)),
      };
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
  const consoleReported = error instanceof RelayedTerminalError;
  // The CLI's next step for a results file it could not write repeats
  // `doNotRepeat`. The sentence is composed here from the cause, whose folder
  // crosses as typed, where this page would escape the report's copy of it.
  const cause =
    consoleReported && error.failureCause?.kind === "result-file-not-written"
      ? [failureCauseSentence(error.failureCause), causeChainReport(error)]
          .filter((part) => part !== "")
          .join(CAUSE_CHAIN_SEPARATOR)
      : sanitizedFailureMessage(error);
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
          FRESH_INVITATION_REMEDY[seat]
        : PARTNER_SECRET_NOT_SAVED_UNCHANGED_MESSAGE[seat],
      settingsCannotResolve: true,
    };
  // No dial starts once the invitation has expired, and a refusal whose next
  // try would come too late is not waited out. Classified `config`: the
  // invitation cannot run again.
  if (error instanceof InvitationExpiresBeforeSignInError) {
    const refusal = serverRefusalOf(error);
    return {
      category: "config",
      title:
        refusal === undefined
          ? "The invitation has expired"
          : "The invitation expires before another try",
      message:
        (refusal === undefined
          ? `${INVITATION_NAME[seat]} expired before this page signed in to ` +
            "the SFTP server. "
          : `${SERVER_REFUSAL_TEXT[refusal]} ${INVITATION_NAME[seat]} expires ` +
            "before this page can try again. ") + FRESH_INVITATION_REMEDY[seat],
      settingsCannotResolve: true,
    };
  }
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
  // terms refuse identically however many times it runs. Where the difference
  // is only columns this party does not send, the acceptor changes that on the
  // columns step.
  const unsent = termsRefusalUnsentColumns(error);
  if (seat === "acceptor" && unsent?.onlyDifference === true)
    return {
      category: "config",
      ...unsentColumnsCopy({
        columns: unsent.columns,
        sendsUnaskedColumns: unsent.sendsUnaskedColumns,
        reachColumns: "choose Back to your columns",
        invitationMayBeSpent: true,
        escape: (name) => sanitizeForDisplay(name),
      }),
      invitationMayResolve: true,
    };
  if (
    termsDifferenceRefusedBy(error) !== undefined &&
    !(error instanceof RelayedTerminalError)
  )
    return {
      category: "config",
      title: TERMS_DIFFER,
      message: `${TERMS_DIFFER_STOPPED} ${TERMS_DIFFER_PLAN} ${TERMS_DIFFERENCE_STEP[seat]}`,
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
  // count that could not be taken. The message is the catalog's sentence with
  // counts and this app's remedy, and for an uncounted refusal the cause's
  // message, which the display sanitizer bounds. Classified `config`: the same
  // input refuses identically however many times it runs.
  if (isSetTooLargeError(error))
    return {
      category: "config",
      title: tooLargeFailureTitle(tooLargeReadingOf(error)),
      message: webFailureMessage(error),
      settingsCannotResolve: true,
    };
  // A column of this party's own file the keys match on, blank in every row.
  // Classified `config`: the same file stops the same way until it is
  // corrected or the column is allowed to be blank on the columns step.
  const blankColumns = blankColumnsStoppedOver(error);
  if (blankColumns !== undefined && !(error instanceof RelayedTerminalError))
    return {
      category: "config",
      blankColumns,
      title: blankColumnsTitle(blankColumns),
      message:
        `${blankColumnsSentence(blankColumns)} Nothing was sent to your ` +
        `partner. ${
          seat === "inviter"
            ? blankColumnsStep(blankColumns, {
                first: "Start over, then ",
                offersLastFourType: true,
              })
            : blankColumnsStep(blankColumns)
        }`,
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

/** A run in this browser whose TURN key yielded no servers, before it
 * connected. */
function turnKeyContent(
  _category: ExchangeErrorCategory,
  error: unknown,
  { seat }: ResolvedFailureContext,
): FailureContent | undefined {
  return error instanceof ProviderTurnMintError
    ? oneOffTurnKeyFailure(error, seat)
    : undefined;
}

/** The blank columns a console run stopped on, by their names in
 * `inputColumns`; undefined for another cause, or where one is not found
 * there. The CLI and the console's server each escape a name they relay, so it
 * arrives escaped twice. */
function relayedBlankColumns(
  cause: FailureCause | undefined,
  inputColumns: ReadonlyArray<string> | undefined,
): Array<BlankMatchingColumn> | undefined {
  if (cause?.kind !== "matching-column-blank" || inputColumns === undefined)
    return undefined;
  const found = cause.columns.map(({ name, ...facts }) =>
    inputColumns
      .filter(
        (column) =>
          redactAndSanitizeForDisplay(redactAndSanitizeForDisplay(column)) ===
          name,
      )
      .map((column) => ({ ...facts, name: column })),
  );
  return found.every((columns) => columns.length > 0)
    ? found.flat()
    : undefined;
}

/** A console run's terminal failure that the relayed event states as data: a
 * cancel, a terms change, a catalog cause, the older version, or the exit
 * code. */
function relayedTerminalContent(
  category: ExchangeErrorCategory,
  error: unknown,
  {
    channel,
    seat,
    thisSideNamed,
    sweepExchangeFiles,
    retainFiles,
    inputColumns,
    openedConfiguration,
    keptConfiguration,
    quickExchange,
    onStartPage,
  }: ResolvedFailureContext,
): FailureContent | undefined {
  if (error instanceof RelayedTerminalError && error.cancelled)
    return {
      category,
      title: "Exchange cancelled",
      message:
        "This exchange was cancelled before it finished. Run it again when " +
        "you are ready." +
        // An opened configuration's retry reads the folder's files again, and
        // a quick exchange leaves none.
        (openedConfiguration !== undefined || quickExchange === true
          ? ""
          : " If the console has restarted since, " +
            `${OPEN_THE_CONFIGURATION_FROM_THE_START_PAGE}, to run the same ` +
            "exchange." +
            (seat === "acceptor"
              ? ""
              : " An invitation your partner has not used yet still works " +
                "until it expires.")),
    };
  // A run the parties' terms stopped before any key moved, whichever party
  // refused: the console's own account, with the differences beside it, in
  // place of the CLI's, which names its own commands. Classified `config`
  // whatever the event said: a retry meets the same terms and stops the same
  // way.
  if (error instanceof RelayedTerminalError && error.termsChange !== undefined)
    return {
      category: "config",
      ...consoleTermsDifferenceContent(error.termsChange, error.failureCause, {
        seat,
        opened: openedConfiguration !== undefined,
        quickExchange: quickExchange === true,
        onStartPage,
        nextStep:
          error.nextStep === undefined
            ? undefined
            : shownNextStep(error.nextStep),
      }),
      termsChange: error.termsChange,
    };
  // A swept run's handshake timeout has a likelier reason than the wait, which
  // the cause's own copy below does not state.
  const sweptHandshakeTimeout =
    error instanceof RelayedTerminalError && category === "exchange"
      ? consoleSweptHandshakeTimeout(error.failureCause, {
          channel,
          deleteModeSweep: sweepExchangeFiles && !retainFiles,
        })
      : undefined;
  if (
    sweptHandshakeTimeout !== undefined &&
    error instanceof RelayedTerminalError
  )
    return {
      category,
      ...sweptHandshakeTimeout,
      message: withProxyStepsBeneath(sweptHandshakeTimeout.message, error),
    };
  // A console run that failed on a cause the failure-cause catalog names: the
  // catalog's sentence with the console's own remedy, and the CLI's steps about
  // the proxy beneath it. The rest of the CLI's report is left out, since its
  // remedy names a command-line flag this operator does not set.
  const relayedCause =
    error instanceof RelayedTerminalError ? error.failureCause : undefined;
  const blankColumns = relayedBlankColumns(relayedCause, inputColumns);
  const causeCopy =
    relayedCause !== undefined
      ? consoleFailureForCause(
          blankColumns === undefined
            ? relayedCause
            : {
                kind: "matching-column-blank",
                columns: blankColumns.map((column) => ({
                  ...column,
                  name: isolatedColumnName(column.name),
                })),
              },
          {
            thisSideNamed,
            deleteModeSweep: sweepExchangeFiles && !retainFiles,
            retainFiles,
            seat,
            columnsShown: blankColumns !== undefined,
            openedConfiguration,
            keptConfiguration,
            quickExchange,
            onStartPage,
          },
        )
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
          : // The pin, the sign-in and the folder are this party's own
            // settings, so each seat offers its way back to them and keeps
            // the exchange.
            cause.kind === "sftp-host-key-changed" ||
              cause.kind === "sftp-sign-in-refused" ||
              cause.kind === "sftp-sign-in-unfinished" ||
              cause.kind === "sftp-folder-missing" ||
              // Another try of a run set up here refuses the edited file.
              (cause.kind === "sftp-host-key-not-pinned" &&
                causeCopy.opensFilesAgain === true &&
                openedConfiguration === undefined) ||
              // The columns are on the acceptor's columns step.
              (blankColumns !== undefined &&
                seat === "acceptor" &&
                keptConfiguration !== true)
            ? { category: "config" as const }
            : { category }),
      ...(blankColumns !== undefined ? { blankColumns } : {}),
      ...causeCopy,
      message: withProxyStepsBeneath(causeCopy.message, error),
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
      // What only the CLI's report states: which candidates ICE tried, why
      // the count failed, the
      // transport's own error, the registrar's own answer, the files the
      // entry check found, why the configuration could not be written, what a
      // rename met, which fingerprints were pinned, or what a wait was for or
      // found.
      ...((cause.kind === "set-over-limit" && cause.limit === "uncounted") ||
      cause.kind === "message-write-unconfirmed" ||
      cause.kind === "no-direct-connection" ||
      cause.kind === "relay-key-not-registered" ||
      cause.kind === "shared-name-at-entry" ||
      cause.kind === "other-run-files-at-entry" ||
      cause.kind === "payload-columns-not-recorded" ||
      cause.kind === "rename-refused" ||
      cause.kind === "sftp-host-key-changed" ||
      (cause.kind === "inactivity-limit-reached" && cause.wait !== "message") ||
      ((cause.kind === "inactivity-limit-reached" ||
        cause.kind === "key-exchange-timed-out") &&
        cause.unconfirmedHello === true)
        ? reportedCauseFields(causeChainReport(error))
        : {}),
    };
  }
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
  // may both meet again, so it takes the config category and no retry. The CLI's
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
        "and running it again may stop the same way. Contact your partner " +
        "before running it again.",
      settingsCannotResolve: true,
      ...reportedCauseFields(relayedReport(error)),
    };
  return undefined;
}

/** A browser SFTP run stopped at sign-in, at an exchange folder, at the SFTP
 * relay, over the partner's file handling, or over what the server sent. */
function browserSftpSignInContent(
  _category: ExchangeErrorCategory,
  error: unknown,
  { seat, enteredRelayHost }: ResolvedFailureContext,
): FailureContent | undefined {
  // The partner's hello states a file handling other than this run's. Try
  // again runs once the partner changes it, and the inviter can change the
  // folders its invitation names.
  if (error instanceof BrowserSftpFileHandlingMismatchError) {
    const cause = failureCauseOf(error);
    return {
      category: "exchange",
      title: SFTP_FILE_HANDLING_MISMATCH_TITLE,
      message: webFailureMessage(error),
      ...(seat === "inviter" &&
        cause?.kind === "file-handling-mismatch" &&
        cause.setting === "retain-files" && {
          connectionMayResolve: true as const,
        }),
    };
  }
  // The acceptor's folder is the invitation's, which nothing here changes.
  if (error instanceof BrowserSftpFolderError)
    return {
      category: "exchange",
      title: SFTP_FOLDER_UNUSABLE_TITLE,
      message: sftpFolderMessage(error, seat),
      ...(seat === "inviter" && { connectionMayResolve: true as const }),
    };
  const relayFailure = sftpRelayFailureOf(error);
  if (relayFailure !== undefined && relayFailure.kind !== "relay-ended")
    return {
      category: "exchange",
      ...sftpRelayNotUsableCopy(
        relayFailure.kind,
        relayFailure.relayUrl,
        seat === "inviter"
          ? "own"
          : enteredRelayHost === undefined
            ? "invitation"
            : "entered",
      ),
      connectionMayResolve: true,
      ...reportedCauseFields(
        sanitizeErrorForDisplay(new Error(relayFailure.report)),
      ),
    };
  const serverExcess = serverExcessErrorIn(error);
  if (serverExcess !== undefined)
    return {
      category: "exchange",
      title: SFTP_SERVER_SENT_TOO_MUCH_TITLE,
      message: sanitizedFailureMessage(serverExcess),
    };
  // A browser SFTP run stopped before signing in, by a refusal composed from
  // local values that states its own next step: shown as the alert's message,
  // with the one recovery that step allows. A declined first-use question is
  // asked again by a retry, so it takes the retryable category.
  const signInRefusal = browserSftpSignInRefusalIn(error);
  const signInRecovery = browserSftpSignInRecovery(signInRefusal);
  // Each side signs in with what is given at the run, and no invitation holds
  // it, so a missing or refused password or key file is given again under the
  // alert and the run retried on the same invitation.
  if (signInRecovery === "change-connection")
    return {
      category: "exchange",
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      message: sanitizedFailureMessage(signInRefusal),
      signInRefused: true,
    };
  if (signInRecovery === "retry")
    return {
      category: "exchange",
      title: SFTP_KEY_NOT_TRUSTED_TITLE,
      message: sanitizedFailureMessage(signInRefusal),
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
  {
    channel,
    seat,
    openedConfiguration,
    enteredRelayHost,
  }: ResolvedFailureContext,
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
  // One of the library's five terms-time pin refusals takes the console's own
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
        ...(openedConfiguration !== undefined && {
          openedConfigurationRun: true,
        }),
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
      message: browserHostKeyMismatchMessage(error, enteredRelayHost),
      changeSftpConnection: true,
    };
  // A tagged credential/expiry error's message is composed only from local
  // values and holds its own recovery guidance (the library's recovery-hint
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
  // What a partner that starts again leaves this run
  // (docs/spec/FILE_SYNC_RUN.md, What the stopped partner reports). Nothing
  // authenticates the message, so the copy states only that it ended the run.
  // The exchange category offers the retry and keeps the invitation.
  if (error instanceof RelayedTerminalError && error.partnerMayHaveRestarted)
    return {
      category: "exchange",
      title: MESSAGE_ENDED_RUN_TITLE,
      message: `${
        error.failureCause?.kind === "partner-not-verified"
          ? MESSAGE_ENDED_KEY_EXCHANGE
          : MESSAGE_NOT_ACCEPTED
      } ${consoleRunAgainStep(seat, openedConfiguration)}`,
      ...((seat === "inviter" || openedConfiguration !== undefined) && {
        freshInvitationBesideRetry: true as const,
      }),
    };
  // A security failure the command line reported that is not the partner
  // check: it may say nothing about the partner, so the report states it, and
  // no action here is known to be the step it needs.
  if (
    error instanceof RelayedTerminalError &&
    error.failureCause?.kind !== "partner-not-verified"
  )
    return {
      category,
      title: "The exchange stopped on a security check",
      message:
        "The run stopped on a security check. The report below says which " +
        "one. If there is something for you to do, the report says that too.",
      stepOutsideApp: true,
      offersStartPage: true,
      ...reportedCauseFields(sanitizedFailureMessage(error)),
    };
  // The same in this browser.
  const beforeVerified = partnerStoppedKeyExchange(error);
  if (
    channel === "sftp" &&
    (beforeVerified || unencryptedMessageRefused(error))
  )
    return {
      category: "exchange",
      title: MESSAGE_ENDED_RUN_TITLE,
      message: beforeVerified
        ? MESSAGE_ENDED_KEY_EXCHANGE
        : MESSAGE_NOT_ACCEPTED,
      retryStep:
        "Choose Try again to run with the same invitation. If that run ends " +
        (seat === "inviter"
          ? "the same way, choose Start over with a fresh invitation."
          : "the same way, ask your partner for a new invitation."),
      ...(seat === "inviter" && { freshInvitationBesideRetry: true as const }),
    };
  // The authenticated key exchange failed closed: this connection could not
  // be confirmed as the invited partner. Not retryable -- a silent retry
  // would re-run into the same wrong secret, or into a peer that is
  // tampering -- so the copy forbids it and steers to a fresh invitation.
  // The underlying error is dev-gated to the console (runEvents.ts) and kept
  // out of the alert: the kex failure message is non-oracular by design.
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

/** The title where a message a partner that starts again can leave ended an
 * SFTP run, in its key exchange or after it. */
export const MESSAGE_ENDED_RUN_TITLE = "A message in the folder ended this run";

const MESSAGE_ENDED_KEY_EXCHANGE =
  "The run ended before the two sides had verified each other. This can " +
  "happen when your partner starts their run again. None of your data was sent.";

const MESSAGE_NOT_ACCEPTED =
  "The run read a message in the folder that it could not accept. This can " +
  "happen when your partner starts their run again.";

/** The step of a console run a message in the folder ended. */
function consoleRunAgainStep(
  seat: ExchangeSeat,
  openedConfiguration: RunConfiguration["openedConfiguration"],
): string {
  const after =
    openedConfiguration !== undefined
      ? newInvitationFromConfigurationStep(true)
      : seat === "inviter"
        ? `start over, ${moveOutOfWorkingFolderStep()}, and create a fresh ` +
          "invitation."
        : "ask your partner for a new invitation.";
  return `Try again. If that run ends the same way, ${after}`;
}

/** The step each seat's alert states beside its retry where the run did not
 * connect and a relay may help, and what the alert offers with it: the
 * inviter's own relay takes a fresh invitation, and the acceptor's is the
 * site's switch where the run left it off, else its Connection settings. */
function relayRetry(
  retryStep: string,
  seat: "inviter" | "acceptor",
  switchedOff: boolean,
): Pick<
  FailureContent,
  | "retryStep"
  | "freshInvitationBesideRetry"
  | "offersDefaultRelay"
  | "offersConnectionSettings"
> {
  if (seat === "inviter")
    return { retryStep, freshInvitationBesideRetry: true };
  return {
    retryStep,
    ...(switchedOff
      ? { offersDefaultRelay: true as const }
      : { offersConnectionSettings: true as const }),
  };
}

/** A one-off run's settings are behind its button, unlike a saved exchange's,
 * whose step is `webRemedyForCause`'s. */
const KEY_REFUSED_INVITER_STEP =
  "Choose Start over with a fresh invitation, change the Coordination server " +
  "under Connection settings, and send your partner the new invitation.";

/** What a partner who did run over SFTP may have set otherwise. This page's
 * folders are the invitation's. */
const CHECK_INVITATION_FOLDERS =
  `If your partner was running it too, ${ONE_FOLDER_AGAINST_TWO}: ask them ` +
  "to use the folders the invitation names.";

/** How each side of a one-off exchange gets both parties connected again after
 * the connection closed: the inviter's invitation can be opened again, and the
 * acceptor's partner can also send a new one. */
const CONNECTION_CLOSED_STEPS: Readonly<Record<ExchangeSeat, string>> = {
  inviter:
    "Ask them to choose Try again on their page, or to open your invitation " +
    "again, then choose Try again here.",
  acceptor:
    "Ask them to choose Try again on their page or to send you a new " +
    "invitation, then choose Try again here.",
};

/** A partner who never connected, or a connection that failed or stopped for a
 * cause this browser can name. */
function connectionContent(
  category: ExchangeErrorCategory,
  error: unknown,
  { seat }: ResolvedFailureContext,
): FailureContent | undefined {
  // Read before the no-show below: the partner did write a file, so waiting
  // longer on the same one does not meet them.
  const fileTooOld = partnerFileTooOldCopy(error);
  if (fileTooOld !== undefined) return { category, ...fileTooOld };
  const earlierAttemptFile = earlierAttemptFileCopy(error);
  if (earlierAttemptFile !== undefined)
    return { category, ...earlierAttemptFile };
  const otherRunFiles = otherRunFilesCopy(error);
  if (otherRunFiles !== undefined) return { category, ...otherRunFiles };
  // The partner never arrived in the time this page waited: nothing connected,
  // so nothing was sent, and the same invitation can be waited on again.
  if (!(error instanceof RelayedTerminalError) && isPartnerNoShow(error)) {
    if (partnerDidNotAnswerAtRelay(error))
      return {
        category: "exchange",
        title: "Your partner did not answer",
        message:
          "Your partner did not answer at the WebSocket relay by " +
          `${timeOfDayLabel(new Date())}, so this page stopped waiting. None ` +
          "of your data was sent. Ask your partner to open their page or " +
          "start their run, then keep waiting.",
        partnerNoShow: true,
      };
    const cause = failureCauseOf(error);
    const overSftp =
      cause?.kind === "partner-never-arrived" && cause.channel === "sftp";
    const until = timeOfDayLabel(
      (error instanceof PartnerNoShowError ? error.waitedUntil : undefined) ??
        new Date(),
    );
    return {
      category: "exchange",
      title: "Your partner did not connect",
      message:
        `Your partner did not connect by ${until}, so this page stopped ` +
        "waiting. None of your data was sent." +
        (overSftp ? ` ${CHECK_INVITATION_FOLDERS}` : ""),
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
      freshInvitationBesideRetry: true,
    };
  // The partner sent nothing during matching for as long as the run waits.
  // The catalog's sentence states the wait, so no report block repeats it.
  const stoppedResponding = partnerStoppedRespondingCopy(error);
  if (stoppedResponding !== undefined)
    return { category, ...stoppedResponding };
  // The partner's messages arrived faster than this browser read them: the
  // catalog's sentence and remedy in place of the connection copy below, with
  // the retry, which can succeed. Read off the cause, which a transport wrap
  // keeps.
  const ownCause =
    error instanceof RelayedTerminalError ? undefined : failureCauseOf(error);
  if (ownCause?.kind === "unread-messages-over-limit")
    return {
      category,
      title: UNREAD_MESSAGES_OVER_LIMIT_TITLE,
      message: `${failureCauseSentence(ownCause)} ${UNREAD_MESSAGES_OVER_LIMIT_REMEDY}`,
    };
  // The connection closed mid-run. The close does not say who ended it or what
  // had been sent, so neither does the copy, and there is no report to show.
  if (ownCause?.kind === "partner-connection-closed")
    return {
      category,
      title: PARTNER_CONNECTION_CLOSED_TITLE,
      message: `${failureCauseSentence(ownCause)} ${CONNECTION_CLOSED_STEPS[seat]}`,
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
  // This browser's connection to the coordination server failed: the
  // catalog's sentence and remedy, which the connection copy below would leave
  // to the report.
  if (ownCause?.kind === "coordination-server-connection-failed")
    return {
      category,
      title: COORDINATION_SERVER_CONNECTION_FAILED_TITLE,
      message: `${failureCauseSentence(ownCause)} ${COORDINATION_SERVER_CONNECTION_FAILED_REMEDY}`,
    };
  // Both sides were online and no path between them opened: the catalog's
  // sentence and each side's way to a relay, with what the attempt itself
  // reported in the report.
  if (ownCause?.kind === "no-direct-connection") {
    const switchedOff = failedWithDefaultRelayOff(error);
    return {
      category,
      title: NO_DIRECT_CONNECTION_TITLE,
      message: failureCauseSentence(ownCause),
      ...relayRetry(
        noDirectConnectionStep(ownCause, seat, switchedOff),
        seat,
        switchedOff,
      ),
      ...reportedCauseFields(sanitizedFailureMessage(error)),
    };
  }
  // The coordination server refused this browser's key: the connection copy
  // below would call it a temporary problem, which a retry does not clear. The
  // `config` category withholds the retry, and each seat offers the fresh
  // invitation its copy names, where the Coordination server is changed.
  if (ownCause?.kind === "coordination-key-refused")
    return {
      category: "config",
      settingsCannotResolve: true,
      title: "The coordination server refused this connection",
      message:
        seat === "inviter"
          ? sanitizeErrorForDisplayWithStep(error, KEY_REFUSED_INVITER_STEP)
          : webFailureMessage(error, seat),
    };
  // This browser's connection to a WebSocket relay failed or was refused, or
  // its SFTP connect timed out or the server could not create the lock file or
  // rename one: the catalog's sentence and this app's remedy, as for the
  // coordination server, and for a rename the file and the server's answer.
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
      // The remedy names the SFTP relay, which each side can change.
      ...((ownCause.kind === "sftp-connections-refused" ||
        (ownCause.kind === "sftp-connect-timed-out" &&
          ownCause.phase === "handshake")) && {
        connectionMayResolve: true as const,
      }),
      ...(ownCause.kind === "rename-refused" &&
      error instanceof Error &&
      error.cause !== undefined
        ? reportedCauseFields(sanitizeErrorForDisplay(error.cause))
        : {}),
    };
  // A PSI worker reported no progress: a fault on this device, which the
  // connection copy below would misname.
  const stalled = shardStalledCopy(error);
  if (stalled !== undefined) return { category, ...stalled };
  // A failure whose own message states the cause and the next step -- relayed
  // with `recoveryHint` (docs/spec/CLI_EVENTS.md) or raised marked in this
  // browser, such as `@alcove/psi`'s reply-cap fault: "report it; retrying will
  // not help". The transport copy below would contradict that step, so a
  // sentence pointing at the report replaces it. The report stays in the
  // labeled block: unlike the pin refusals above, its chain can hold a partner-
  // or server-chosen detail.
  if (hasRecoveryHint(error)) {
    const reported = sanitizedFailureMessage(error);
    return {
      category,
      title: GENERIC_FAILURE_TITLE,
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

/** The title of a failure nothing more specific is known of. */
export const GENERIC_FAILURE_TITLE = "Exchange failed";

/** The alert of a failure no family states. */
function unattributedFailureContent(
  category: ExchangeErrorCategory,
  error: unknown,
  { channel, seat }: ResolvedFailureContext,
): FailureContent {
  // A rejection that is not an `Error` has no chain to attribute, and its
  // `String()` form displays as `undefined` or `[object Object]` under a label
  // promising the exchange's own account of the failure.
  const reported = error instanceof Error ? sanitizedFailureMessage(error) : "";
  // Generic, retryable transport/exchange failure, a mid-run drop among them --
  // agreed payload columns may already have flowed to the authenticated partner,
  // so the copy must not claim the data stayed local. The error's own text can be
  // partner- or server-authored, which the display escape bounds but does not
  // attribute, so it goes to `reportedCause` for the alert's labeled block rather
  // than into this copy (docs/notes/reported-failure-cause.md).
  //
  // Where there is a report, the copy points at it and guesses no cause: a
  // missing column would otherwise read as a connection problem. Without one,
  // it states the usual cause for the channel; a filedrop run opens no
  // connection, so its copy names the shared folder. Every message is built
  // from operator-known facts alone and keeps the retry affordance.
  return {
    category,
    title: GENERIC_FAILURE_TITLE,
    message:
      reported.trim() !== ""
        ? "The exchange stopped before it finished. The reason is below."
        : channel === "filedrop"
          ? "The exchange through the shared folder stopped before it " +
            `finished. ${SHARED_FOLDER_SYNC_STEP}`
          : "The exchange could not be completed - usually " +
            `${TEMPORARY_CONNECTION_PROBLEM}.`,
    ...(failedWithDefaultRelayOff(error) &&
      relayRetry(defaultRelayOffStep(seat), seat, true)),
    // The report names the SFTP relay, which each side can change. One lost
    // later in a run had worked.
    ...(sftpRelayFailureOf(error) !== undefined && {
      connectionMayResolve: true as const,
    }),
    ...reportedCauseFields(reported),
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
  unusablePartnerDataContent,
  lostWriteContent,
  browserRunRefusalContent,
  turnKeyContent,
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
    inputColumns,
    channel,
    enteredRelayHost,
    seat = "inviter",
    singleColumnInput = false,
    thisSideNamed = false,
    sweepExchangeFiles = false,
    retainFiles = false,
    openedConfiguration,
    keptConfiguration,
    quickExchange,
    onStartPage = false,
  }: FailureContext = {},
): FailureContent {
  const context: ResolvedFailureContext = {
    inputSource,
    inputColumns,
    channel,
    enteredRelayHost,
    seat,
    singleColumnInput,
    thisSideNamed,
    sweepExchangeFiles,
    retainFiles,
    openedConfiguration,
    keptConfiguration,
    quickExchange,
    onStartPage,
  };
  for (const familyContent of FAILURE_FAMILIES) {
    const content = familyContent(category, error, context);
    if (content !== undefined) return content;
  }
  return unattributedFailureContent(category, error, context);
}

export {
  HOST_KEY_MISMATCH_TITLE,
  SFTP_SIGN_IN_REFUSED_TITLE,
} from "@exchange/webFailureRemedy";

/** The alert's title when the operator's first-use answer gave no pin. */
export const SFTP_KEY_NOT_TRUSTED_TITLE =
  "The SFTP server's fingerprint was not trusted";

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
