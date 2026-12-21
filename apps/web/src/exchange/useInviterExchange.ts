import { useEffect, useMemo, useRef, useState } from "react";

// @ts-ignore this is really there
import PSI from "@openmined/psi.js/psi_wasm_web";

import {
  BROWSER_PSI_SET_MAX_ELEMENTS,
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  InternalConsistencyError,
  LinkageTermsUnsatisfiableError,
  PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  PSI_SET_REFUSED_ABORT_REASON,
  PSI_SET_TOO_LARGE_ABORT_REASON,
  PeerAbortError,
  RoundCapacityError,
  UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  assertFirstRoundWithinSetMaximum,
  divergentPartnerCertificate,
  failureCauseOf,
  failureCauseSentence,
  getLogger,
  handshakeRoleForRendezvousRole,
  isPartnerProtocolRefusal,
  isSetTooLargeError,
  joinErrorCauseChain,
  loadPsiBackend,
  prepareForExchange,
  sanitizeErrorChainLinks,
  sanitizeForDisplay,
  sanitizeKeepingLineBreaks,
  termsDifferenceRefusedBy,
} from "@alcove/core";
import { PARTNER_REFUSED_EXIT_CODE } from "@alcove/cli-contract";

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
  MOUNTED_SIGNING_PATHS_UNCONVERTED_REFUSAL,
  OPENED_CONFIGURATION_CHANNEL_REFUSAL,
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
} from "@jobContract/jobCreateRefusal";
import {
  DIVERGENT_CERTIFICATE_TITLE,
  consolePartnerCertificateRefusal,
} from "@console/partnerCertificateRefusal";
import {
  JobApiRequestError,
  JobIntentColumnNameError,
  RelayedSelfExplainingError,
  RelayedTerminalError,
  createFetchJobApiClient,
  createServerJobExchangeDriver,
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
  discardServerJob,
  writeAttachment,
} from "@psi/jobClient/consoleJobAttachment";
import {
  keptWorkingFolderFilesSteps,
  moveOutOfWorkingFolderStep,
} from "@console/consoleInvitationModel";
import { AcceptedSignalingServerUnsetError } from "@psi/jobClient/signalingServerClient";
import { CSV_DELIMITER_SINGLE_COLUMN_REMEDY } from "@components/csvDelimiterChoice";
import { JOB_FILE_NAMES } from "@jobContract/intentSchemas";
import { RunRelayWatch } from "@psi/transport/runRelayWatch";
import { SPLIT_RENDEZVOUS_RETAIN_ALERT } from "@console/filedropRendezvousChoice";
import { browserSftpSignInRecovery } from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import { consoleJobColumnRefusalAlert } from "@psi/columnNames";
import { createBrowserExchangeDriver } from "@psi/exchangeDriver";
import { failedWithDefaultRelayOff } from "@psi/transport/iceGathering";
import { hasRecoveryHint } from "@psi/authenticateExchange";
import { inviterExchangeDataSpec } from "@psi/authoring/advancedInvite";
import { isBrowserHostKeyMismatch } from "@psi/transport/browserSsh/browserHostKeyMismatch";
import { listenAsInviter } from "@psi/transport/rendezvous";
import { openOneShotPeerConnection } from "@psi/exchangeLifecycle";
import { openRunConnectionWithRelayFallback } from "@psi/transport/relayFallback";
import { ownRelayRead } from "@psi/transport/ownRelaySetting";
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
import {
  CoordinationServerUnreachableError,
  settingServerNamedBy,
} from "@psi/transport/signalingAddress";
import {
  DEFAULT_PEER_WAIT_TIMEOUT_MS,
  PartnerNoShowError,
  waitForIncomingConnection,
} from "@psi/transport/waitForConnection";
import { relayPlanForRun, runRelayHosts } from "@psi/transport/runRelayPlan";

import { isConsoleBuild } from "@utils/clientConfig";
import { useRequestGeneration } from "@utils/requestGeneration";
import { whenDiagnostic } from "@utils/diagnostics";

import { undeclaredColumnsRunNotice } from "@psi/runWarnings";

import { buildRunOutputs, recordDownloadUrls } from "@psi/runOutputs";
import { PartnerSecretNotSavedError } from "@psi/partnerSecretNotSaved";
import { invitationUsable } from "@psi/formatting";
import { mintedInvitation } from "@psi/invitation";
import { selectExchangeDriver } from "@psi/exchangeDriverSelection";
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
import { buildRunEvents } from "./runEvents";
import { openHostedSftpRun } from "./hostedSftpRun";
import { useFailedRunRecord } from "./useFailedRunRecord";

import {
  WAITING_STAGE_ID,
  initialRun,
  runWithFailure,
  stagesFor,
  timeOfDayLabel,
} from "./exchangeRun";

import type { DataConnection } from "peerjs";
import type { PSILibrary } from "@openmined/psi.js/implementation/psi.d.ts";
import type Peer from "peerjs";

import type {
  DivergentPartnerCertificate,
  SigningKeyHandle,
} from "@alcove/core";
import type { HostedSftpRun } from "./hostedSftpRun";

import type {
  Acquire,
  ExchangeErrorCategory,
  GenerateOutput,
} from "@psi/exchangeLifecycle";
import type { AvailableRecordOffer, RunOutputs } from "@psi/runOutputs";
import type { ExchangeRun, ExchangeSeat } from "./exchangeRun";
import type {
  JobInputSource,
  JobRunStatus,
  RelayedTermsChange,
  ServerJobExchangeDriverConfig,
  ServerJobExchangeTransport,
} from "@psi/jobClient/serverJobExchangeDriver";
import type { ExchangeDriver } from "@psi/exchangeDriver";

import type {
  ConsoleInvitationMintRequest,
  GeneratedInvitation,
  InviterRunBasis,
} from "@psi/invitation";
import type {
  JobCommandLineSftpServer,
  JobExchangeOptions,
  JobInvitationRequest,
} from "@jobContract/intentSchemas";

import type {
  JobCreateRefusalReason,
  RefusedSftpServer,
} from "@jobContract/jobCreateRefusal";
import type { LoadedEnforcementRecords } from "@console/loadedConfig";
import type { ReceiptsIntentFields } from "@psi/receiptsModel";
import type { RunDiagnosticsIntentFields } from "@psi/runDiagnosticsModel";
import type { Transport } from "@psi/transportChooser";

const log = getLogger("useInviterExchange");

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
 * escaped again; the return type of `diagnosedTerminal` in `@jobs/jobManager`,
 * which bars a `cause` on the one terminal that composes its links raw, is
 * what keeps that input escaped. Empty where the report holds no chain.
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
  // and never the file. The layout is what has to change.
  [SIGNING_IDENTITY_IN_RENDEZVOUS_REFUSAL]: ({ identityLocationPicked }) => ({
    category: "config",
    title: "This exchange shares your signing identity's folder",
    message: identityLocationPicked
      ? "The console did not start it. A file sits at a path this console " +
        "reads your signing identity from, in a folder this exchange shares " +
        "with your partner: either the location you picked, or the " +
        "console's default in your working folder, which picking " +
        "a location leaves behind. Whoever reads a signing key there can " +
        "sign receipts in your name - for every exchange, with every " +
        "partner. Move the file at the location you picked out of every " +
        "folder you share with a partner, and move the file left at the " +
        "console's default path to the location you picked - or remove it, " +
        "if that key is not one you use, knowing that a replacement has a " +
        "new fingerprint, and every partner who pinned the old one refuses " +
        "it until they trust the new one on their side, from their refusal " +
        "of it. You can also give the " +
        "shared folder a mount of its own (JOB_RENDEZVOUS_DIR), separate " +
        "from the folder holding your key, input, and results, then run the " +
        "exchange again."
      : "The console did not start it. A file sits at your signing " +
        "identity's path, in a folder this exchange shares with your " +
        "partner. Whoever reads a signing key there can sign receipts in " +
        "your name - for every exchange, with every partner. Move that " +
        "file out of every folder you share with a partner, or give the " +
        "shared folder a mount of its own (JOB_RENDEZVOUS_DIR), separate " +
        "from the folder holding your key, input, and results, then run the " +
        "exchange again.",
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
  // A run of the opened configuration over another channel than the file's:
  // the channel chosen on the review step is what has to change.
  [OPENED_CONFIGURATION_CHANNEL_REFUSAL]: () => ({
    category: "config",
    title: "This run uses another channel than your alcove.yaml",
    message:
      "The console did not start this exchange. Your alcove.yaml connects " +
      "over another channel than this run. Choose Start over, then under " +
      "How will this exchange run, choose the channel your alcove.yaml names " +
      "and start again. If this console cannot run that channel, choose " +
      "Close this configuration to set up a new exchange.",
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
      "you no longer have it, start over, open the configuration again, and " +
      "choose Create an invitation from these settings.",
  }),
  [MOUNTED_KEY_FILE_INVALID_REFUSAL]: () => ({
    category: "config",
    title: "The .alcove.key in your working folder cannot be read",
    message:
      "The console did not start this exchange. The .alcove.key beside " +
      "alcove.yaml in your working folder is not a key file Alcove can " +
      "read. Check that it is a regular file with read permission, holding " +
      "the key Alcove wrote for this exchange, then start the run again. " +
      "If you no longer have that key, start over, " +
      `${moveOutOfWorkingFolderStep([JOB_FILE_NAMES.key])}, open the ` +
      "configuration again, and choose Create an invitation from these " +
      "settings.",
  }),
  [MOUNTED_KEY_FILE_NEWER_REFUSAL]: () => ({
    category: "config",
    title: NEWER_KEY_FILE_TITLE,
    message: NEWER_KEY_FILE_REMEDY,
  }),
  [MOUNTED_SIGNING_PATHS_UNCONVERTED_REFUSAL]: () => ({
    category: "config",
    title: "This configuration names its own signing paths",
    message:
      "The console did not start this exchange. Your alcove.yaml names " +
      "its own signing identity, and the console signs only with its own. " +
      "Convert the configuration on the first step to sign " +
      "with the console's identity, or turn the signed receipt off to run " +
      "this exchange unsigned, then start the run again. With the signed " +
      "receipt off, the configuration the console gives you to run on a " +
      "schedule keeps your file's signing settings as they are.",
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
): Omit<RunFailure, "retry"> {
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
  if (category === "output") {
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
  if (category === "config") {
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
  if (category === "security") {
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
  // The partner sent nothing for the partner-silence bound during matching.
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

/** The invitation a browser run listens on. A run of the opened
 * configuration has none, and only the console runs it. */
function browserRunInvitation(basis: InviterRunBasis): GeneratedInvitation {
  const minted = mintedInvitation(basis);
  if (minted === undefined)
    throw new Error("a run of the opened configuration reached the browser");
  return minted;
}

/**
 * Register the inviter at the coordination server `minted` names. A
 * registration that server did not answer, where it is the one the
 * invitation's Connection settings named rather than the deployment's own
 * ({@link settingServerNamedBy}), fails with
 * {@link CoordinationServerUnreachableError}, naming it.
 *
 * @internal exported for testing
 */
export async function listenAtInvitationServer(
  minted: Pick<GeneratedInvitation, "sharedSecret" | "connectionEndpoint">,
  options: NonNullable<Parameters<typeof listenAsInviter>[2]>,
): Promise<Peer> {
  const endpoint = minted.connectionEndpoint;
  if (endpoint?.channel !== "webrtc")
    throw new Error("a browser exchange's invitation names no webrtc endpoint");
  const registration = { unanswered: false };
  try {
    return await listenAsInviter(minted.sharedSecret, endpoint, {
      ...options,
      onPathFailed: (failure) => {
        if (failure === "signaling-unreachable") registration.unanswered = true;
        options.onPathFailed?.(failure);
      },
    });
  } catch (error) {
    const server = registration.unanswered
      ? settingServerNamedBy(endpoint)
      : undefined;
    if (server === undefined) throw error;
    throw new CoordinationServerUnreachableError(server, { cause: error });
  }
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
   * step, the acceptor's confirm-columns step), already resolved through core's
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
  mountedConfigurationConverted,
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
  /** Whether the operator converted the opened configuration to the console's
   * own folders and signing identity, forwarded unchanged. */
  mountedConfigurationConverted?: boolean;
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
    ...(mountedConfigurationConverted !== undefined
      ? { mountedConfigurationConverted }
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
  commandLineServer,
  ...choices
}: {
  prepared: ConsoleInvitationMintRequest;
  inputSource: JobInputSource;
  /** The run's channel; a webrtc one names the server this page showed, for
   * the console to refuse the mint unless it is the one it holds. */
  transport: ServerJobExchangeTransport;
  /** For an sftp invitation the operator runs from the command line, the
   * server it names. */
  commandLineServer?: JobCommandLineSftpServer;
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
    mountedConfigurationConverted: _mountedConfigurationConverted,
    ...settings
  } = intent;
  const minted = {
    side: "inviter" as const,
    inputFile: { name: inputSource.name },
    lifetimeSeconds: prepared.lifetimeSeconds,
  };
  if (settings.channel === "sftp")
    return {
      ...settings,
      ...minted,
      ...(commandLineServer !== undefined ? { commandLineServer } : {}),
    };
  if (commandLineServer !== undefined)
    throw new Error("a command-line run's server is an sftp one");
  return { ...settings, ...minted };
}

/**
 * The run half of the inviter console, started the moment the invitation is
 * minted: listen on the invitation's derived id, run the exchange when the
 * partner connects, and show the downloads. The connection lifecycle
 * (acquire/open/run/teardown, abort in any phase) is {@link runExchangeLifecycle},
 * exactly as the current exchange screen drives it; this hook owns the single
 * AbortController per invitation and folds the lifecycle's events into the
 * console's pure {@link ExchangeRun} model for the timeline and status panel.
 *
 * A regenerated invitation (a new object after start-over) restarts the whole
 * run: the effect keyed on `invitation` aborts the old lifecycle and starts a
 * fresh one, the console-side equivalent of the current app keying its
 * exchange subtree by the shared secret.
 */
export function useInviterExchange({
  invitation,
  inviterName,
  channel,
  csvDelimiter,
  inputSource,
  sftpConfigured,
  options,
  runDiagnostics,
  receipts,
  signer,
  loadedEnforcementRecords,
  mountedConfigurationOpened,
  mountedConfigurationConverted,
  hostedSftp,
}: {
  invitation: InviterRunBasis | undefined;
  inviterName: string;
  /** The transport chosen at Review & create, driving which {@link ExchangeDriver}
   * this run builds. A live run only ever starts for a channel the selector maps
   * to a live kind; the owner withholds the invitation for a save-file channel. */
  channel: Transport;
  /** The field delimiter this party chose for its own file: read by it on the
   * browser path and written into its own result file so that file reads back the
   * way its input did, and composed into the config a server-job run hands the
   * CLI. Undefined reads and writes commas, core's default for a party that named
   * none. */
  csvDelimiter?: string;
  /** Where the console reads this party's input from on a server-job run
   * ({@link JobInputSource}): the console picker's mounted-file reference. Undefined
   * on the browser path, which re-parses the retained rows off the minted invitation
   * and never reads this. */
  inputSource: JobInputSource | undefined;
  /** Whether the console has an authored SFTP connection -- the selector's third
   * input, threaded from the owner's fetch so this hook and the owner route
   * identically. */
  sftpConfigured: boolean;
  /** The review step's file-handling choices for a server-job run. Undefined when
   * the operator changed nothing; unused on the browser path, which conducts the
   * exchange over WebRTC and has no shared directory to tune. */
  options?: JobExchangeOptions;
  /** The review step's per-run diagnostic and recovery choices, forwarded to the
   * intent unchanged; unused on the browser path for the same reason. */
  runDiagnostics?: RunDiagnosticsIntentFields;
  /** The review step's receipt-signing and retention choices, forwarded to the
   * intent unchanged; unused on the browser path, which produces no CLI config
   * and signs through `signer`. */
  receipts?: ReceiptsIntentFields;
  /** The signing identity a browser run signs its receipt with; absent, it
   * signs none. Unused on a server-job run. */
  signer?: SigningKeyHandle;
  /** The enforcement records a configuration opened from the mount stated,
   * forwarded to the intent unchanged; unused on the browser path, which
   * composes no configuration. */
  loadedEnforcementRecords?: LoadedEnforcementRecords;
  /** Whether the operator opened the mounted configuration for this exchange,
   * forwarded to the intent so the run's hand-off merges that document rather
   * than whatever sits in the mount; unused on the browser path, which has no
   * mount and composes no configuration. */
  mountedConfigurationOpened?: boolean;
  /** Whether the operator converted the opened configuration to the console's
   * own folders and signing identity, forwarded to the intent; unused on the
   * browser path for the same reason. */
  mountedConfigurationConverted?: boolean;
  /** A hosted SFTP run's connection; unused on every other run. */
  hostedSftp?: HostedSftpRun;
}): {
  run: ExchangeRun;
  outputs: RunOutputs | undefined;
  /** The next shared secret the completed in-browser run's terms exchange
   * derived, the one a hand-off to a managed exchange deposits; undefined before the run
   * completes and on a console-conducted run. */
  rotatedSecret: string | undefined;
  failure: RunFailure | undefined;
  /** The exchange record a failed in-browser run holds, offered for download
   * beside the failure; undefined on every other run. */
  runRecord: AvailableRecordOffer | undefined;
  warnings: ReadonlyArray<string>;
  /** The relayed CLI lines it logs at information level, escaped as the
   * warnings are. */
  notices: ReadonlyArray<string>;
  /** The console job id of the current server-job run, once created; undefined
   * on a browser run and before the job exists. Drives the completed-run recurring
   * hand-off panel. */
  jobId: string | undefined;
  /** The live status of the exchange this run re-attached to on a busy (409)
   * create, or undefined on a fresh run. Set when a start-time 409 re-attaches to
   * the exchange holding the console's single slot -- the run surface then heads
   * with recovery-style copy rather than fresh-success copy. */
  reattached: JobRunStatus | undefined;
  /** True from the moment a busy (409) create is detected until the liveness probe
   * settles: the interim during which the run surface suppresses the fresh-run
   * share block and shows a brief reconnecting notice, before it either resolves
   * to the recovery view (`reattached`) or falls back to the run's alert. */
  reattaching: boolean;
  /** When this browser stops waiting for the partner, once it is listening;
   * undefined before then and on a server-job run. */
  listeningUntil: Date | undefined;
  /** The browser run's own relay connections, once it reaches them;
   * undefined before then and on a server-job run. */
  relayWatch: RunRelayWatch | undefined;
  tryAgain: () => void;
  /** Record the console's answer to trusting the presented partner
   * certificate, which offers the retry. */
  partnerCertificateAnswered: (outcome: "trusted" | "pin-changed") => void;
  abandonRun: () => void;
} {
  const [run, setRun] = useState<ExchangeRun>(initialRun);
  const [outputs, setOutputs] = useState<RunOutputs>();
  const [rotatedSecret, setRotatedSecret] = useState<string>();
  const [failure, setFailure] = useState<RunFailure>();
  const { runRecord, offerRunRecord, clearRunRecord } = useFailedRunRecord();
  const [warnings, setWarnings] = useState<Array<string>>([]);
  const [notices, setNotices] = useState<Array<string>>([]);
  const [listeningUntil, setListeningUntil] = useState<Date>();
  const [relayWatch, setRelayWatch] = useState<RunRelayWatch>();
  // The status of an exchange this run re-attached to on a busy (409) create,
  // else undefined. Drives the run surface's recovery-style copy; reset when a run
  // restarts or the invitation is discarded.
  const [reattached, setReattached] = useState<JobRunStatus>();
  // True while a detected busy (409) create is being resolved to a re-attachment,
  // before the liveness probe settles. Drives the interim reconnecting notice and
  // the fresh-run share-block suppression; reset when a run restarts or the
  // invitation is discarded.
  const [reattaching, setReattaching] = useState(false);
  // The current run's console job id as reactive state (the ref below drives the
  // synchronous discard paths). Set on create, cleared when a run restarts or the
  // invitation is discarded, so the recurring hand-off panel reads only the live run.
  const [currentJobId, setCurrentJobId] = useState<string>();

  // The job API client used by the deliberate-discard paths (try again, start
  // over, run another): one instance per hook so the strand-recovery DELETEs use
  // the same fetch client the driver does. The server-job driver keeps its own
  // default client; this hook only needs one for `discardServerJob`.
  const jobApiClient = useMemo(() => createFetchJobApiClient(), []);

  // The console job id of the current run, stamped by the driver's `onJobCreated`
  // once `POST /api/jobs` resolves. Read by `tryAgain` (to DELETE the failed job
  // before recreating, which reject-until-DELETE would otherwise 409) and by
  // `abandonRun` (to discard the current job when the operator leaves).
  // Undefined on a browser run, and until the first job is created.
  const currentJobIdRef = useRef<string | undefined>(undefined);

  // Drives the lifecycle's AbortSignal; the effect cleanup below aborts it so
  // an unmount (or a superseded invitation) tears down any in-flight wait or
  // exchange and every owner-driven callback stops firing. The cleanup also
  // clears the ref: under React StrictMode's mount/unmount/mount the start
  // effect re-runs, and a stale aborted controller left in the ref would trip
  // the re-entry guard and the real run would never start.
  const abortRef = useRef<AbortController | undefined>(undefined);

  // Which retry is the live one: a server-job retry starts its run only once the
  // failed job's discard settles, and a superseded invitation, a leave, or a
  // newer retry in that window means that run is no longer wanted.
  const retryGeneration = useRequestGeneration();

  // Revoke this run's object URLs when they are replaced or the owner
  // unmounts: createObjectURL keeps each Blob alive until revoked, and the
  // verification-keys blob is private material, so it should not outlive the
  // run that backs it.
  useEffect(() => {
    if (outputs === undefined) return;
    return () => {
      if (outputs.kind === "matched")
        window.URL.revokeObjectURL(outputs.resultsUrl);
      if (outputs.record !== undefined)
        for (const url of recordDownloadUrls(outputs.record))
          window.URL.revokeObjectURL(url);
      if (outputs.receipt !== undefined)
        window.URL.revokeObjectURL(outputs.receipt.receiptUrl);
    };
  }, [outputs]);

  function start(minted: InviterRunBasis) {
    // Guard against re-entry: once a run is in flight its AbortController is
    // stored here, and starting a second would orphan the first's signal and
    // race two lifecycles on shared state. A deliberate restart (try again,
    // a new invitation) clears the ref first.
    if (abortRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;

    setRun(initialRun());
    setOutputs(undefined);
    setRotatedSecret(undefined);
    setFailure(undefined);
    clearRunRecord();
    setWarnings([]);
    setNotices([]);
    setCurrentJobId(undefined);
    setReattached(undefined);
    setReattaching(false);
    setListeningUntil(undefined);
    setRelayWatch(undefined);

    // Output-generation half. The URLs the build creates are revoked when the
    // outputs are replaced or the console unmounts (effect above); a throw
    // mid-build revokes its own partial URLs (see buildRunOutputs).
    const generateOutput: GenerateOutput<RunOutputs> = (
      result,
      prepared,
      receipt,
    ) => {
      log.info("linkage complete, generating results and record files");
      return buildRunOutputs(
        result,
        prepared,
        {
          create: (blob) => window.URL.createObjectURL(blob),
          revoke: (url) => window.URL.revokeObjectURL(url),
        },
        csvDelimiter,
        receipt,
      );
    };

    // The inviter is the PSI responder: it must attach its inbound listener
    // before the WASM library resolves, so `psi` stays a pending promise here
    // and the lifecycle awaits it late (after the message connection opens).
    const prepareRun = async ({
      signal,
      onStages,
      onPsiProgress,
      onRunNotice,
    }: Parameters<Acquire>[0]) => {
      const psi = loadPsiBackend(
        { loadWasm: () => PSI() as Promise<PSILibrary> },
        { isNode: false },
      ).then((selection) => selection.library);
      // The owner awaits `psi` late; if connection setup fails or the signal
      // aborts first, that await is never reached. A fire-and-forget handler
      // keeps a rejecting PSI() on a torn-down exchange from becoming an
      // unhandled rejection -- the real `await psi` still throws.
      void psi.catch(() => undefined);

      // The exchange runs on the very terms embedded in the token (the
      // acceptor adopts them from the invitation), with this party's authored
      // metadata and standardization threaded in locally -- the same spec
      // assembly the current exchange screen performs, through the same
      // builder that reconciles authored standardization to the terms.
      const prepared = prepareForExchange(
        inviterExchangeDataSpec(minted.linkageTerms, {
          metadata: minted.metadata,
          standardization: minted.standardization,
          includeOwnColumns: minted.includeOwnColumns,
          includeMatchingKey: minted.includeMatchingKey,
        }),
        inviterName,
        minted.rawRows,
        minted.columns,
        undefined,
        undefined,
        BROWSER_PSI_SET_MAX_ELEMENTS,
      );
      await assertFirstRoundWithinSetMaximum(prepared, {
        onProgress: onPsiProgress,
        signal,
      });
      onStages(stagesFor(prepared));
      const undeclaredNotice = undeclaredColumnsRunNotice(prepared);
      if (undeclaredNotice !== undefined) onRunNotice(undeclaredNotice);
      return { psi, prepared };
    };

    const acquire: Acquire = async (context) => {
      const { signal, onCloseOutcome, onStage, onRunNotice } = context;
      const token = browserRunInvitation(minted);
      const { psi, prepared } = await prepareRun(context);

      onStage(WAITING_STAGE_ID);
      const relaySources = {
        readOwn: () => ownRelayRead(minted.ownRelay),
        switchedOn: () => minted.defaultRelayOn === true,
      };
      const watch = new RunRelayWatch(
        runRelayHosts(undefined, minted.allowedRelays, relaySources),
      );
      if (!signal.aborted) setRelayWatch(watch);
      // Listen on the derived inviter id, then await the acceptor's inbound
      // connection. Destroy the peer on a wait failure so acquisition stays
      // atomic (the lifecycle's teardown only ever covers a returned
      // connection); the open below tears down its own failure.
      const relayPlan = await relayPlanForRun(
        token.sharedSecret,
        undefined,
        minted.allowedRelays,
        {
          signal,
          onRunNotice,
          onDefaultRelayEnrollment: watch.onDefaultRelayEnrollment,
          ...relaySources,
        },
      );
      const connection = await openRunConnectionWithRelayFallback({
        role: "inviter",
        sharedSecret: token.sharedSecret,
        relays: relayPlan.websocketRelays,
        relayWatch: watch,
        signal,
        onCloseOutcome,
        onRunNotice,
        openWebRtc: async ({ signal: webRtcSignal, onPathFailed }) => {
          const peer = await listenAtInvitationServer(token, {
            signal: webRtcSignal,
            ...relayPlan,
            ...(onPathFailed !== undefined ? { onPathFailed } : {}),
          });
          // The wait ends at the partner-wait ceiling, or sooner where the
          // invitation expires first, and the share screen states that
          // deadline.
          const waitUntil = new Date(
            Math.min(
              Date.now() + DEFAULT_PEER_WAIT_TIMEOUT_MS,
              Date.parse(token.expires),
            ),
          );
          if (!signal.aborted) setListeningUntil(waitUntil);
          let conn: DataConnection;
          try {
            conn = await waitForIncomingConnection(peer, {
              signal: webRtcSignal,
              until: waitUntil,
              onPathFailed,
            });
          } catch (error) {
            peer.destroy();
            throw error;
          }
          return openOneShotPeerConnection(peer, conn, {
            signal: webRtcSignal,
            onCloseOutcome,
            onPathFailed,
            partnerOpenedChannel: true,
          });
        },
      });
      return { ...connection, psi, prepared };
    };

    // A hosted SFTP run meets the partner in the shared directory, which
    // assigns the handshake role.
    const sftpAcquire: Acquire = async (context) => {
      const { signal, onStage } = context;
      if (hostedSftp === undefined)
        throw new InternalConsistencyError(
          "an SFTP run reached the browser with no connection",
        );
      const token = browserRunInvitation(minted);
      const { psi, prepared } = await prepareRun(context);
      onStage(WAITING_STAGE_ID);
      const opened = await openHostedSftpRun(
        hostedSftp,
        { basis: minted, expires: token.expires },
        signal,
        (until) => {
          if (!signal.aborted) setListeningUntil(until);
        },
      );
      return { ...opened, psi, prepared };
    };

    const browserDriver = (): ExchangeDriver<RunOutputs> => {
      const token = browserRunInvitation(minted);
      if (channel === "sftp")
        return createBrowserExchangeDriver<RunOutputs>({
          acquire: sftpAcquire,
          sharedSecret: token.sharedSecret,
          expires: token.expires,
          ...(signer !== undefined && { signer }),
          generateOutput,
        });
      return createBrowserExchangeDriver<RunOutputs>({
        acquire,
        exchangeRole: handshakeRoleForRendezvousRole("inviter"),
        sharedSecret: token.sharedSecret,
        expires: token.expires,
        ...(signer !== undefined && { signer }),
        generateOutput,
      });
    };

    // Reached only for a server-job selection, which the selector never
    // produces for `browser`.
    const serverJobTransport = (): ServerJobExchangeTransport => {
      if (channel === "browser")
        throw new Error("a browser exchange reached the server-job driver");
      return inviterServerJobTransport(
        channel,
        mintedInvitation(minted) ?? {},
        mountedConfigurationOpened === true,
      );
    };

    // The console conducts the exchange: the driver POSTs the sealed
    // terms, this party's authored metadata/standardization (when
    // present, so the CLI honors the operator's data-prep edits rather than
    // inferring), the shared secret, and the input source to the job API, then
    // maps the server's event stream onto the same lifecycle events. The input
    // source is a REFERENCE to the operator-mounted file, so no content
    // transits the browser. It owns no peer connection or PSI library, so
    // `acquire`/`generateOutput` go unused on this path.
    const serverJobDriver = (): ExchangeDriver<RunOutputs> => {
      if (inputSource === undefined)
        throw new Error("no input source for the server-job exchange");
      const transport = serverJobTransport();
      return createServerJobExchangeDriver({
        ...inviterServerJobConfig({
          minted,
          inputSource,
          transport,
          csvDelimiter,
          options,
          runDiagnostics,
          receipts,
          loadedEnforcementRecords,
          mountedConfigurationOpened,
          mountedConfigurationConverted,
        }),
        // Persist the created job's id so a reload or hard tab close can re-attach
        // to the console's run, and track it for the deliberate-discard paths.
        onJobCreated: (jobId) => {
          currentJobIdRef.current = jobId;
          setCurrentJobId(jobId);
          writeAttachment({
            jobId,
            seat: "inviter",
            channel: transport.channel,
          });
        },
      });
    };

    const runMode = selectExchangeDriver(
      channel,
      isConsoleBuild() ? "console" : "hosted",
      sftpConfigured,
    ).kind;

    // Raise a failure's alert and freeze the run: the terminal path for every
    // error except a busy (409) create, which re-attaches instead. Whether a
    // location was picked is the draft's own field, never anything the refusal
    // reports, and it chooses that refusal's copy. So does whether this party's
    // own file read as a single column, taken from the columns the mint bound.
    const raiseFailure = (category: ExchangeErrorCategory, error: unknown) => {
      setFailure(
        failureFor(category, error, {
          inputSource,
          channel,
          seat: "inviter",
          identityLocationPicked:
            receipts?.signing?.identityLocation !== undefined,
          singleColumnInput: minted.columns.length === 1,
          thisSideNamed: options?.peerId !== undefined,
          sweepExchangeFiles: runDiagnostics?.sweepExchangeFiles === true,
          retainFiles: options?.retainFiles === true,
        }),
      );
      setRun((current) => runWithFailure(current));
      hostedSftp?.dropPassword();
    };

    const runEvents = buildRunEvents({
      signal: controller.signal,
      seat: "inviter",
      channel,
      client: jobApiClient,
      raiseFailure,
      setRun,
      setOutputs: (next) => {
        setOutputs(next);
        hostedSftp?.dropPassword();
      },
      setRotatedSecret,
      setWarnings,
      setNotices,
      setReattached,
      setReattaching,
      offerRunRecord,
      setJobId: (id) => {
        currentJobIdRef.current = id;
        setCurrentJobId(id);
      },
    });

    void (async () => {
      let driver: ExchangeDriver<RunOutputs>;
      try {
        driver = runMode === "server-job" ? serverJobDriver() : browserDriver();
      } catch (error) {
        if (controller.signal.aborted) return;
        whenDiagnostic(() => console.error(error));
        setFailure(failureFor("exchange", error));
        setRun((current) => runWithFailure(current));
        hostedSftp?.dropPassword();
        return;
      }
      await driver.run(runEvents);
    })();
  }

  // Start the run the moment an invitation exists -- the console's partner may
  // open the link right away, so the inviter listens without a Start press,
  // exactly as the current app's post-generate screen does. Keyed on the
  // invitation: a superseded or discarded invitation aborts its run, and a
  // fresh mint after start-over begins a fresh one.
  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    if (invitation === undefined) {
      // Start-over discarded the invitation: drop the finished run's state so
      // the output URLs are revoked now (the revocation effect's cleanup)
      // rather than lingering until the console unmounts.
      setRun(initialRun());
      setOutputs(undefined);
      setRotatedSecret(undefined);
      setFailure(undefined);
      clearRunRecord();
      setWarnings([]);
      setNotices([]);
      setCurrentJobId(undefined);
      setReattached(undefined);
      setReattaching(false);
      setListeningUntil(undefined);
      setRelayWatch(undefined);
      return;
    }
    startRef.current(invitation);
    return () => {
      retryGeneration.invalidate();
      abortRef.current?.abort();
      abortRef.current = undefined;
    };
  }, [invitation, retryGeneration]);

  // Offered by the retryable-failure alert alone: the run is over (the
  // lifecycle tore down), so a fresh listen on the same invitation cannot race
  // it, and the same secret stays valid for the partner's original link --
  // the security category instead forces a fresh invitation, and an output
  // failure must not re-run an exchange that already succeeded. Gated on the
  // invitation's expiry as well: re-listening on a lapsed credential cannot
  // succeed (no peer can pass it) and would keep the dead link advertised.
  // A run of the opened configuration has no invitation to lapse.
  function tryAgain() {
    const minted = mintedInvitation(invitation);
    if (
      invitation === undefined ||
      failure?.retry !== "offered" ||
      (minted !== undefined && !invitationUsable(minted.expires, new Date()))
    )
      return;
    const retryInvitation = invitation;
    abortRef.current?.abort();
    abortRef.current = undefined;
    const runMode = selectExchangeDriver(
      channel,
      isConsoleBuild() ? "console" : "hosted",
      sftpConfigured,
    ).kind;
    const failedJobId = currentJobIdRef.current;
    // A server-job retry must DELETE the failed (already-terminal) job before
    // recreating: reject-until-DELETE 409s the create while the prior exchange
    // still occupies the console's single slot. A browser retry re-listens with
    // no server job to discard.
    if (runMode === "server-job" && failedJobId !== undefined) {
      currentJobIdRef.current = undefined;
      const retry = retryGeneration.next();
      void discardServerJob(jobApiClient, failedJobId).then(() => {
        if (retryGeneration.isCurrent(retry)) start(retryInvitation);
      });
      return;
    }
    start(retryInvitation);
  }

  // Discard the current server-job exchange when the operator leaves (start
  // over, run another): cancel-if-running, DELETE, clear the recovery record.
  // Fire-and-forget -- the caller navigates away -- and a no-op on a browser
  // run or before any job exists. This is what frees the console's single
  // slot for the next exchange.
  function abandonRun() {
    retryGeneration.invalidate();
    const jobId = currentJobIdRef.current;
    if (jobId === undefined) return;
    currentJobIdRef.current = undefined;
    void discardServerJob(jobApiClient, jobId);
  }

  return {
    run,
    outputs,
    rotatedSecret,
    failure,
    runRecord,
    warnings,
    notices,
    jobId: currentJobId,
    reattached,
    reattaching,
    listeningUntil,
    relayWatch,
    tryAgain,
    partnerCertificateAnswered: (outcome) =>
      setFailure((current) => withPartnerCertificateAnswered(current, outcome)),
    abandonRun,
  };
}
