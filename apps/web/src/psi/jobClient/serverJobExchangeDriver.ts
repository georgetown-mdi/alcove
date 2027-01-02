import {
  UNREADABLE_EVENT,
  isErrorEventPartnerCertificate,
  isEventType,
  isOlderVersionSide,
  isProgressPercent,
  ownProgressStep,
  termsSummaryFromUntrusted,
  unknownEventNotice,
} from "@alcove/cli-contract";
import {
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { HOST_KEY_FINGERPRINT_REGEX } from "@alcove/connection-settings/connection";
import { ProcessState } from "@alcove/psi/participant";
import { failureCauseFromUntrusted } from "@alcove/failure-causes/failureCause";
import { getLogger } from "@alcove/untrusted-text/logger";
import { isImplementedKexSuite } from "@alcove/session/kex";
import { joinErrorCauseChain } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { markStatesItsOwnNextStep } from "@alcove/errors/errors";
import { messageFromReceivedSpans } from "@alcove/untrusted-text/operatorSuppliedText";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";
import { recordFileStamp } from "@alcove/records/recordFileStamp";

import {
  MAX_CLI_MESSAGE_RESPONSE_BYTES,
  MAX_JOB_STATUS_RESPONSE_BYTES,
  MAX_SFTP_CONNECTION_RESPONSE_BYTES,
  isRecord,
  readBoundedJson,
  readJsonOrNull,
} from "@psi/jobClient/jobApiBody";
import {
  SFTP_SERVER_CHANGED_REFUSAL,
  isJobCreateRefusalReason,
  isZeroSetupSftpRefusalReason,
  refusedSftpServerOf,
} from "@alcove/console-job-api/jobCreateRefusal";
import {
  WARNING_FINISHED_MESSAGE_FIELD,
  isRelayedInformationSource,
} from "@alcove/console-job-api/relayedNoticeSources";
import {
  acceptanceChoicesRefusalOf,
  acceptanceRefusalOf,
  createdJobFilesKeptOf,
} from "@psi/jobClient/consoleInvitationClient";
import {
  runArtifactNames,
  stampOfResultPath,
} from "@alcove/console-job-api/runArtifactNames";
import { SWEEP_CONTROL_LABEL } from "@psi/runDiagnosticsModel";
import { WAITING_STAGE_ID } from "@psi/waitingStage";
import { WARNING_MESSAGE_SPANS_FIELD } from "@alcove/console-job-api/relayEvent";
import { jobCreateIntentSchema } from "@alcove/console-job-api/intentSchemas";
import { jobRecordDownloads } from "@psi/jobClient/jobExchangeRecord";
import { refusedColumnNames } from "@psi/columnNames";
import { whenDiagnostic } from "@utils/diagnostics";

import {
  ERROR_MESSAGE_CHAIN_FIELD,
  ERROR_NEXT_STEP_FIELD,
  ERROR_NEXT_STEP_SPANS_FIELD,
  ERROR_PROXY_STEPS_FIELD,
} from "@alcove/console-job-api/relayErrorChain";

import type {
  EntityClusterShape,
  EntityClusterSummary,
} from "@alcove/psi/entityClosure";
import type { ExchangeDriver, ExchangeDriverEvents } from "../exchangeDriver";
import type {
  ExchangeErrorCategory,
  StageDefinition,
} from "../exchangeLifecycle";
import type {
  JobAcceptanceIntent,
  JobCreateIntent,
  JobExchangeIntent,
  JobExchangeOptions,
  JobExchangeSide,
  JobSignalingServerEndpoint,
  JobZeroSetupIntent,
  JobZeroSetupLinkageStrategy,
} from "@alcove/console-job-api/intentSchemas";
import type {
  JobCreateRefusalReason,
  RefusedSftpServer,
} from "@alcove/console-job-api/jobCreateRefusal";
import type {
  Metadata,
  OwnColumnSelection,
} from "@alcove/linkage-terms/metadata";
import type {
  PayloadColumnsChange,
  TermsDelta,
} from "@alcove/exchange/linkageTermsNegotiation";
import type { DivergentPartnerCertificate } from "@alcove/exchange/signingChecks";
import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import type { OlderVersionSide } from "@alcove/errors/errors";
import type { ReceiptsIntentFields } from "../receiptsModel";
import type { RefusedColumnName } from "@psi/columnNames";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";
import type { RunConfiguration } from "@alcove/console-job-api/runConfiguration";
import type { RunDiagnosticsIntentFields } from "../runDiagnosticsModel";
import type { RunOutputs } from "@psi/runOutputs";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type { TermsSummaryOutput } from "@alcove/cli-contract";
import type { WorkingFolderExchangeFileName } from "@alcove/console-job-api/consoleInvitation";

const log = getLogger("serverJobExchangeDriver");

/** The channel a server job runs over, mirroring the {@link JobExchangeIntent}
 * discriminant so the driver stays transport-blind past intent construction.
 * The sftp variant has no connection field at all: the console runs the one
 * authored SFTP connection (`GET /api/jobs/sftp`), so every host, port, path,
 * and credential reference lives on the console, never in the browser. The
 * webrtc variant likewise dials the coordination server the console holds
 * (`GET /api/jobs/webrtc`), and names the one its invitation sends the
 * partner to, which the console refuses to run unless it is that server.
 * Its `allowedRelays` are the relays the run may use; absent, the run may use
 * every relay it lists. */
export type ServerJobExchangeTransport =
  | { channel: "filedrop" }
  | { channel: "sftp" }
  | {
      channel: "webrtc";
      signalingServer?: JobSignalingServerEndpoint;
      allowedRelays?: ReadonlyArray<string>;
    };

/** The channels a zero-setup run takes, which has no webrtc form. */
type ServerJobZeroSetupTransport = Exclude<
  ServerJobExchangeTransport,
  { channel: "webrtc" }
>;

/**
 * Where the console reads this party's input from. `inline` holds the CSV
 * content the browser has; the server writes it to the fixed workdir name.
 * `workFile` holds only a reference -- an opaque single-segment name -- to a
 * file in the operator-mounted work-input directory, so no content transits
 * the browser and the CLI reads the file in place. `intentFor` maps `inline`
 * to `inputCsv` and `workFile` to `inputFile` (exactly one is ever set). */
export type JobInputSource =
  { kind: "inline"; csv: string } | { kind: "workFile"; name: string };

/** The construction-time inputs a server-job driver needs: the browser
 * driver's config minus everything only a peer-to-peer run has (no `acquire`,
 * no PSI library, no `generateOutput`). These map onto the
 * {@link JobExchangeIntent} fields: `transport` picks the intent arm and the
 * driver stamps `eventStream: true` itself, so a caller supplies only the
 * exchange payload and the channel it rides. */
export interface ServerJobExchangeDriverConfig {
  transport: ServerJobExchangeTransport;
  /** Which side of the partnership this run is. Every caller states it. */
  side: JobExchangeSide;
  linkageTerms: LinkageTerms;
  /** The invitation's shared secret, which selects the pair its mint left in
   * the working folder. Absent exactly on a run of the configuration opened off
   * the mount ({@link mountedConfigurationOpened}), which uses the key file
   * beside that configuration on the server. */
  sharedSecret?: string;
  /** Where the console reads this party's input from: inline CSV content, or a
   * reference to a file in the operator-mounted work-input directory
   * ({@link JobInputSource}). Mapped to the intent's `inputCsv` / `inputFile` arm by
   * {@link intentFor}. */
  inputSource: JobInputSource;
  /** This party's authored column metadata (which columns are sent vs ignored,
   * their roles/types). Included in the intent so the console's CLI uses the
   * operator's edits instead of inferring metadata from the column names -- an
   * inferred column defaults to disclosed payload, so an omitted metadata would
   * silently disclose a column the operator marked ignored. Forwarded only when
   * present, mirroring how the browser path guards these. */
  metadata?: Metadata;
  /** This party's authored standardization pipeline, paired with {@link metadata}.
   * Forwarded only when present. */
  standardization?: Standardization;
  /** Which of this party's own input columns the console's composed config
   * writes into its result file beside the partner's values -- the local
   * `include_own_columns` key, decided at the mint. Local: it changes only the
   * file the console writes for this operator, and nothing about it reaches the
   * partner. Absent where the operator chose nothing, or the terms leave it
   * nothing to act on. */
  includeOwnColumns?: OwnColumnSelection;
  /** Whether the console's composed config ends this party's result file with
   * the `matched_on_key` column -- the local `include_matching_key` key,
   * decided at the mint like {@link includeOwnColumns}. Absent is off. */
  includeMatchingKey?: true;
  /** The columns of this party's input that may be blank in every row though
   * the keys match on them -- the local `allowed_blank_columns` key. Local:
   * nothing about it reaches the partner. Absent allows none. */
  allowedBlankColumns?: Array<string>;
  /** The field delimiter this party's own input is read by and its own result
   * file written with -- the library's local `csv_delimiter`. Local: the
   * partner reads their own file by their own choice, and nothing about this
   * one crosses. Absent composes no key, so the run reads and writes commas. */
  csvDelimiter?: string;
  options?: JobExchangeOptions;
  /** Whether this run's settings came from the configuration the operator
   * opened off the mount. Forwarded to the intent, where it has the run use the
   * configuration and the key file beside it as they stand. */
  mountedConfigurationOpened?: boolean;
  /** The operator's per-run diagnostic and recovery choices, forwarded to the
   * intent unchanged ({@link RunDiagnosticsIntentFields}). Absent for a run
   * that asked for neither. */
  runDiagnostics?: RunDiagnosticsIntentFields;
  /** The operator's receipt-signing and retention choices, forwarded to the
   * intent unchanged ({@link ReceiptsIntentFields}). Absent for an exchange
   * that signs no receipt and files no note. */
  receipts?: ReceiptsIntentFields;
  /** Invoked with the created job's id the moment `POST /api/jobs` resolves,
   * before the event stream opens. This is where the console's strand-recovery
   * record is written ({@link ../psi/consoleJobAttachment}): the job exists on
   * the console from this point, so persisting its id here lets a reload or a
   * hard tab close re-attach to the run. */
  onJobCreated?: (jobId: string) => void;
}

/**
 * The inputs of a console acceptance, which the console runs through
 * `alcove accept`: the reference of the invitation the console holds in
 * place of the terms and secret decoded from it, this party's label and
 * `deduplicate`,
 * and the run's own choices as {@link ServerJobExchangeDriverConfig} states
 * them. Mapped onto a {@link JobAcceptanceIntent} by
 * {@link acceptanceIntentFor}.
 */
export interface ServerJobAcceptanceDriverConfig extends Omit<
  ServerJobExchangeDriverConfig,
  | "transport"
  | "side"
  | "linkageTerms"
  | "sharedSecret"
  | "inputSource"
  | "mountedConfigurationOpened"
> {
  transport: ServerJobExchangeTransport;
  side: "acceptor";
  /** The reference of the invitation the console holds. */
  invitationReference: string;
  /** This party's name, `alcove accept --identity`; absent over a kept
   * `alcove.yaml`, whose own name the CLI uses. */
  identity?: string;
  deduplicate: boolean;
  /** The mounted input `alcove accept` reads. */
  inputSource: Extract<JobInputSource, { kind: "workFile" }>;
  /** Invoked once the create resolves where `alcove accept` took the
   * invitation into exchange files already in the working folder, with
   * their names. */
  onFilesKept?: (files: ReadonlyArray<WorkingFolderExchangeFileName>) => void;
}

/** The exchange-record pair's availability on the console, read off
 * `GET /api/jobs/:id`. Available only when the record and its verification keys
 * are both on disk and the record's `createdAt` parsed; the driver stamps the
 * download filenames from that `createdAt`. */
export type RecordAvailability =
  { available: false } | { available: true; createdAt: string };

/** The browser-side job-API surface a server-job driver reaches, injectable so
 * the fidelity tests feed a scripted event stream without a live server. The
 * defaults hit the real same-origin endpoints. */
export interface JobApiClient {
  /** `POST /api/jobs` with the intent body; resolves the created job's id,
   * with the exchange files an acceptance took the invitation into where they
   * were already in the working folder and the `alcove.yaml` the run uses, or
   * throws {@link JobApiRequestError} on a non-2xx, or a network error as-is.
   * Accepts either mode's intent -- an exchange intent from
   * {@link createServerJobExchangeDriver} or a zero-setup intent from
   * {@link createServerJobZeroSetupDriver} -- since the create route parses the
   * mode-discriminated union. */
  createJob: (
    intent: JobCreateIntent,
    signal: AbortSignal,
  ) => Promise<
    {
      id: string;
      filesKept: ReadonlyArray<WorkingFolderExchangeFileName>;
    } & RunConfiguration
  >;
  /** `GET /api/jobs/:id/events` as an async iterable of already-validated
   * {@link RelayEvent}s; the iterator completes when the server closes the
   * stream after the terminal event (or when `signal` aborts). A stream dropped
   * before its terminal is re-opened from the last id delivered, so the caller
   * sees one continuous run across a cut connection. */
  openEventStream: (
    jobId: string,
    signal: AbortSignal,
  ) => AsyncIterable<RelayEvent>;
  /** `POST /api/jobs/:id/cancel`. Rejects with a {@link JobApiRequestError}
   * when the console does not answer 2xx. A caller that does nothing about it
   * swallows it, since a cancel races a naturally-terminating job. */
  cancelJob: (jobId: string) => Promise<void>;
  /** `DELETE /api/jobs/:id`; the one operation that removes the workdir.
   * Rejects with a {@link JobApiRequestError} holding the status when the
   * console does not answer 2xx, so a caller can tell a folder already gone
   * (404) from one still there. A discard of a job the operator has
   * already left swallows that rejection, like {@link cancelJob}'s. */
  deleteJob: (jobId: string) => Promise<void>;
  /** `GET /api/jobs/:id`, resolving a {@link JobStatusProbe} the recovery probe
   * and the discard poll both read. See {@link JobStatusProbe} for how `gone`
   * is distinguished from `unreachable`. */
  fetchJobStatus: (
    jobId: string,
    signal: AbortSignal,
  ) => Promise<JobStatusProbe>;
  /** `GET /api/jobs/:id`, read once a terminal event has arrived for the
   * metadata that is not on the event stream. A graceful-degrade fetch: the
   * driver delivers the result without the record pair, and raises no teardown
   * notice, if this fails or aborts. */
  fetchFinalRunStatus: (
    jobId: string,
    signal: AbortSignal,
  ) => Promise<FinalRunStatus>;
}

/**
 * What the post-terminal read of `GET /api/jobs/:id` tells the driver: the
 * record pair's availability, whether the run reported protocol files its
 * transport close left behind, and whether the console has reconciled the
 * child's exit yet.
 *
 * `exitReconciled` is what makes the teardown report readable at all. The CLI
 * reports its outcome before it closes its transport, so the terminal event that
 * ends the event stream arrives while the child is still closing, and the report
 * of a close that overran its ceiling reaches the console minutes later
 * (`transportTeardownCeilingMs` in apps/cli/src/transportTeardown.ts). Until the
 * exit is reconciled -- `terminal` present in the status body -- a false
 * `transportTeardownOverran` says only that nothing has been reported yet.
 */
export interface FinalRunStatus {
  record: RecordAvailability;
  transportTeardownOverran: boolean;
  exitReconciled: boolean;
}

/** The exchange's live run status, read off `GET /api/jobs/:id`. `running` is a
 * live child; the other three are terminal outcomes (the status flips from
 * `running` once the child's terminal is reconciled). The recovery panel reads it
 * to head the surface and the discard poll reads it to wait out a graceful
 * cancel. */
export type JobRunStatus = "running" | "succeeded" | "failed" | "cancelled";

/** The status body a recovery probe or a discard poll needs off
 * `GET /api/jobs/:id`: the run status, and the `alcove.yaml` a run
 * used, which its events do not state. The endpoint returns more (terminal,
 * record availability), but re-attachment reconstructs the run from the event
 * stream, so the status view stays minimal. */
interface JobStatusView extends RunConfiguration {
  status: JobRunStatus;
}

/** The outcome of a `GET /api/jobs/:id` probe, distinguishing a CONFIRMED-gone
 * exchange from a transient failure so only the former drives a destructive
 * reclaim. `live` holds the run status from a 200; `gone` is a confirmed HTTP
 * 404 (deleted, or forgotten by a restart); `unreachable` is a network error or
 * any other non-2xx -- a transient blip the caller must not treat as removal. */
export type JobStatusProbe =
  | ({ kind: "live" } & JobStatusView)
  | { kind: "gone" }
  | { kind: "unreachable" };

/** A non-2xx response from the job API, holding the status so the driver can
 * pick the failure category (a 400 is a rejected/invalid intent -> `config`;
 * any other non-2xx is a transport/server fault -> `exchange`). A busy (409)
 * create includes {@link activeJobId}, the id of the exchange occupying the
 * console's single slot, parsed from the response body -- the browser
 * re-attaches to it rather than surfacing the "already running" alert (see
 * `console/reattachOnBusy`). Present only on a 409 whose body held one.
 * {@link JobApiRequestError.refusalReason} is the counterpart on a refused (400)
 * or failed (500) create: the fixed token naming a refusal about the console's
 * own mounts, which the intent this browser holds cannot explain. Present only
 * on a 400 or 500 whose body held one this bundle knows.
 * {@link JobApiRequestError.refusedSftpServer} is the server a
 * `sftp-server-changed` refusal names. */
export class JobApiRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly activeJobId?: string,
    readonly refusalReason?: JobCreateRefusalReason,
    readonly refusedSftpServer?: RefusedSftpServer,
  ) {
    super(message);
    this.name = "JobApiRequestError";
  }
}

/**
 * A console acceptance's create refused because `alcove accept` exited
 * non-zero: `cliMessage` is its labelled stderr link, raw apart from control
 * characters, or null where it wrote nothing, and `filesKept` the exchange
 * files already in the working folder before it ran, which the console left as
 * they are.
 */
export class JobAcceptanceRefusedError extends JobApiRequestError {
  constructor(
    readonly cliMessage: string | null,
    readonly filesKept: ReadonlyArray<WorkingFolderExchangeFileName> = [],
  ) {
    super(400, "alcove accept refused the invitation");
    this.name = "JobAcceptanceRefusedError";
  }
}

/**
 * A console acceptance's create refused after the invitation was accepted and
 * its files written, because this party's choices could not be saved into the
 * `alcove.yaml` there: `detail` is why, raw. The files stay, and the same
 * create with other choices runs over them.
 */
export class JobAcceptanceChoicesRefusedError extends JobApiRequestError {
  constructor(readonly detail: string) {
    super(400, "the accepted exchange's choices were not saved");
    this.name = "JobAcceptanceChoicesRefusedError";
  }
}

/**
 * The pre-POST refusal for an intent the console's own schema would reject over a
 * column name: raised in the browser, which holds the intent it is about to send,
 * so the operator meets a diagnostic naming the column rather than the job API's
 * empty-bodied `400`. No route's answer changes, and nothing is sent.
 */
export class JobIntentColumnNameError extends Error {
  constructor(readonly columns: Array<RefusedColumnName>) {
    super("job intent refused over a column name");
    this.name = "JobIntentColumnNameError";
  }
}

/** The failure a relayed terminal `error` event raises. Its `message` is the
 * cause chain {@link errorMessageOf} rejoins on the renderer's framing from
 * the links {@link ERROR_MESSAGE_CHAIN_FIELD} holds, which leave out the CLI's
 * next step where {@link RelayedTerminalError.nextStep} holds it, or the flat
 * field: escaped
 * by the relay where the CLI emitted the terminal, raw where the job manager
 * synthesized it (`diagnosedTerminal` in apps/console/src/jobs/consoleRelayRewrite.ts).
 * The seat escapes it once, link by link (`sanitizedFailureMessage` in
 * `@exchange/runFailure`); rendering `error.message` directly shows a
 * synthesized terminal's stderr tail raw. {@link internalFault} is the event's
 * `internalFault` marker (docs/spec/CLI_EVENTS.md, "The internal-fault code"):
 * a fault in Alcove itself, which a retry reaches again. */
export class RelayedTerminalError extends Error {
  /** The partner terms change the run stopped on, where the event states one
   * ({@link relayedTermsChangeOf}). */
  termsChange: RelayedTermsChange | undefined = undefined;
  /** The cause from the failure-cause catalog the event states, where it
   * states one the catalog names (docs/spec/CLI_EVENTS.md, the `error`
   * event). A path in it is display-safe: the CLI escaped it and the relay
   * escaped it again. */
  failureCause: FailureCause | undefined = undefined;
  /** The code the CLI exits with, where the event states a whole number. */
  exitCode: number | undefined = undefined;
  /** The CLI's next step, apart from the report {@link message} then holds
   * ({@link ERROR_NEXT_STEP_FIELD}): escaped by the relay, and escaped again
   * where the seat shows it, save the parts the relay marked as this party's
   * own ({@link ERROR_NEXT_STEP_SPANS_FIELD}). */
  nextStep: string | MessageWithOperatorText | undefined = undefined;
  /** The CLI's steps about the network's proxy, which {@link nextStep} or
   * {@link message} ends with too ({@link ERROR_PROXY_STEPS_FIELD}): escaped
   * by the relay, and escaped again where the seat shows them. */
  proxySteps: ReadonlyArray<string> = [];
  /** On a refusal over a version mismatch, which party the CLI found runs the
   * older version, where the event states one of the values it emits. */
  olderVersion: OlderVersionSide | undefined = undefined;
  /** On a refusal of a partner certificate other than the pin, the pin and
   * the presented fingerprint, where the event states two canonical ones. */
  partnerCertificate: DivergentPartnerCertificate | undefined = undefined;
  /** Whether the CLI says that a message in the exchange folder ended the run,
   * as a partner that starts again can cause, so the same exchange can run
   * again. */
  partnerMayHaveRestarted = false;
  /** Whether the run ended because it was cancelled, which the console states
   * on the terminal event it makes for one. */
  cancelled = false;

  constructor(
    message: string,
    readonly internalFault = false,
  ) {
    super(message);
    this.name = "RelayedTerminalError";
  }
}

/**
 * The difference in the parties' terms a relayed `error` event states
 * (docs/spec/CLI_EVENTS.md, "A partner terms change the run did not take
 * on"): whether the run wrote the partner's terms as a proposal, and how they
 * differ. Every string in `delta` is display-safe: the CLI escaped it and the
 * relay escaped it again.
 */
export interface RelayedTermsChange {
  proposalWritten: boolean;
  /** Whether the parties had yet to complete a run together; absent where the
   * run did not know. */
  firstRun?: boolean;
  delta: TermsDelta;
  /** The change in the CLI's own sentences, where it showed it in them. */
  summary?: TermsSummaryOutput;
}

function stringList(value: unknown): Array<string> | undefined {
  return Array.isArray(value) &&
    value.every((entry) => typeof entry === "string")
    ? value
    : undefined;
}

function columnsChangeOf(value: unknown): PayloadColumnsChange | undefined {
  if (!isRecord(value)) return undefined;
  const { added, removed } = value;
  const addedNames = stringList(added);
  const removedNames = stringList(removed);
  return addedNames !== undefined && removedNames !== undefined
    ? { added: addedNames, removed: removedNames }
    : undefined;
}

/** Read the `termsChange` off a relayed `error` event, or undefined where it
 * has none or any part of it is not the shape the relay passes on. */
export function relayedTermsChangeOf(
  event: RelayEvent,
): RelayedTermsChange | undefined {
  const source = event.termsChange;
  if (!isRecord(source)) return undefined;
  const {
    proposalWritten,
    firstRun,
    received,
    sent,
    partnerDeduplicate,
    partnerDeduplicateOn,
    otherTerms,
    summary: statedSummary,
  } = source;
  const otherTermsList = stringList(otherTerms);
  if (typeof proposalWritten !== "boolean" || otherTermsList === undefined)
    return undefined;
  const receivedChange =
    received === undefined ? undefined : columnsChangeOf(received);
  const sentChange = sent === undefined ? undefined : columnsChangeOf(sent);
  const summary = termsSummaryFromUntrusted(statedSummary);
  if (
    (firstRun !== undefined && typeof firstRun !== "boolean") ||
    (partnerDeduplicateOn !== undefined && partnerDeduplicateOn !== true) ||
    (received !== undefined && receivedChange === undefined) ||
    (sent !== undefined && sentChange === undefined) ||
    (statedSummary !== undefined && summary === undefined)
  )
    return undefined;
  let deduplicate: TermsDelta["partnerDeduplicate"];
  if (partnerDeduplicate !== undefined) {
    const { expected, presented } = (partnerDeduplicate ?? {}) as Record<
      string,
      unknown
    >;
    if (typeof expected !== "boolean" || typeof presented !== "boolean")
      return undefined;
    deduplicate = { expected, presented };
  }
  return {
    proposalWritten,
    ...(firstRun === undefined ? {} : { firstRun }),
    delta: {
      received: receivedChange,
      sent: sentChange,
      partnerDeduplicate: deduplicate,
      ...(partnerDeduplicateOn === true ? { partnerDeduplicateOn } : {}),
      otherTerms: otherTermsList,
    },
    ...(summary === undefined ? {} : { summary }),
  };
}

/**
 * The relayed terminal failure whose own message states the next step, built
 * for an `error` event carrying `recoveryHint` (docs/spec/CLI_EVENTS.md). It
 * is marked by `markStatesItsOwnNextStep`, so {@link hasRecoveryHint}
 * answers for a relayed failure exactly as it does for one this browser raised,
 * and the seat shows the message rather than fixed copy that would contradict
 * it.
 *
 * Its message is the CLI's tagged one, composed from local values and escaped
 * by the relay, or raw from a terminal the job manager synthesized; the seat
 * escapes either once, by link.
 */
export class RelayedSelfExplainingError extends RelayedTerminalError {
  constructor(message: string, internalFault = false) {
    super(message, internalFault);
    this.name = "RelayedSelfExplainingError";
    markStatesItsOwnNextStep(this);
  }
}

/** The result CSV of a server-driven job lives on the console, retrievable
 * through this endpoint rather than as a browser object URL. */
function jobResultUrl(jobId: string): string {
  return `/api/jobs/${jobId}/result`;
}

/** The default {@link JobApiClient}, hitting the real same-origin job endpoints
 * with a streaming `fetch` (not `EventSource`, which is harder to drive from a
 * unit test). Every connect replays the job's full event history and the
 * server closes the stream after the terminal event, so one request spans a
 * whole run's lifecycle. */
export function createFetchJobApiClient(
  fetchImpl: typeof fetch = fetch,
): JobApiClient {
  return {
    createJob: async (intent, signal) => {
      const response = await fetchImpl("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(intent),
        signal,
      });
      if (response.status === 400 || response.status === 500) {
        // A refused (400) or failed (500) body may hold `{ reason }`; an
        // empty body reads as no reason. The token selects fixed console
        // copy; nothing else from the body is displayed, bar a refused
        // acceptance's CLI message and the reason its choices were not saved,
        // each of which its one sink escapes.
        const body = await readJsonOrNull(
          response,
          MAX_CLI_MESSAGE_RESPONSE_BYTES,
        );
        const acceptance =
          response.status === 400 ? acceptanceRefusalOf(body) : undefined;
        if (acceptance !== undefined)
          throw new JobAcceptanceRefusedError(
            acceptance.cliMessage,
            acceptance.filesKept,
          );
        const choicesRefused =
          response.status === 400
            ? acceptanceChoicesRefusalOf(body)
            : undefined;
        if (choicesRefused !== undefined)
          throw new JobAcceptanceChoicesRefusedError(choicesRefused);
        throw new JobApiRequestError(
          response.status,
          `POST /api/jobs failed with status ${response.status}`,
          undefined,
          isRecord(body) && isJobCreateRefusalReason(body.reason)
            ? body.reason
            : undefined,
          isRecord(body) && body.reason === SFTP_SERVER_CHANGED_REFUSAL
            ? refusedSftpServerOf(body.server)
            : undefined,
        );
      }
      if (!response.ok)
        throw new JobApiRequestError(
          response.status,
          `POST /api/jobs failed with status ${response.status}`,
          // A busy (409) body holds `{ id }` -- the exchange occupying the
          // single slot -- so the caller can re-attach to it. Absent on every
          // other status (an empty-bodied 413 is treated as no id). A body
          // without one (an older server, or an empty 409) leaves the caller
          // on its persisted id.
          response.status === 409
            ? await readBodyField(response, "id", isJobId)
            : undefined,
        );
      const body: unknown = await readBoundedJson(
        response,
        MAX_JOB_STATUS_RESPONSE_BYTES,
      );
      const id = (body as { id?: unknown }).id;
      if (typeof id !== "string" || id.length === 0)
        throw new JobApiRequestError(
          response.status,
          "POST /api/jobs returned no job id",
        );
      return {
        id,
        filesKept: createdJobFilesKeptOf(body),
        ...runConfigurationOf(body),
      };
    },
    openEventStream: (jobId, signal) =>
      streamJobEvents(fetchImpl, jobId, signal),
    cancelJob: async (jobId) => {
      const response = await fetchImpl(`/api/jobs/${jobId}/cancel`, {
        method: "POST",
      });
      if (!response.ok)
        throw new JobApiRequestError(
          response.status,
          `POST /api/jobs/${jobId}/cancel failed with status ${response.status}`,
        );
    },
    deleteJob: async (jobId) => {
      const response = await fetchImpl(`/api/jobs/${jobId}`, {
        method: "DELETE",
      });
      if (!response.ok)
        throw new JobApiRequestError(
          response.status,
          `DELETE /api/jobs/${jobId} failed with status ${response.status}`,
        );
    },
    fetchJobStatus: async (jobId, signal) => {
      let response: Response;
      try {
        response = await fetchImpl(`/api/jobs/${jobId}`, {
          method: "GET",
          signal,
        });
      } catch {
        // A network error / unreachable server is transient, not a confirmed
        // removal: report it so the caller leaves the record intact.
        return { kind: "unreachable" };
      }
      // A confirmed 404 is the only "gone": the exchange is not on the console
      // (deleted, or a restart forgot it). Any other non-2xx is a transient fault.
      if (response.status === 404) return { kind: "gone" };
      if (!response.ok) return { kind: "unreachable" };
      try {
        return {
          kind: "live",
          ...jobStatusViewOf(
            await readBoundedJson(response, MAX_JOB_STATUS_RESPONSE_BYTES),
          ),
        };
      } catch {
        // A 200 proves the exchange is present; an unparseable body is
        // treated as running, never gone.
        return { kind: "live", status: "running" };
      }
    },
    fetchFinalRunStatus: async (jobId, signal) => {
      const response = await fetchImpl(`/api/jobs/${jobId}`, {
        method: "GET",
        signal,
      });
      if (!response.ok) return NOTHING_MORE_TO_READ;
      const body: unknown = await readBoundedJson(
        response,
        MAX_JOB_STATUS_RESPONSE_BYTES,
      );
      return finalRunStatusOf(body);
    },
  };
}

/** Read the `field` of a failed create's JSON object body where `accept`
 * takes it, or undefined when the body is absent, unparseable, not an object,
 * or holds no such value. */
async function readBodyField<TValue>(
  response: Response,
  field: string,
  accept: (value: unknown) => value is TValue,
): Promise<TValue | undefined> {
  const body = await readJsonOrNull(response, MAX_JOB_STATUS_RESPONSE_BYTES);
  if (!isRecord(body)) return undefined;
  const value = body[field];
  return accept(value) ? value : undefined;
}

/** Whether `value` is a non-empty string id. */
function isJobId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * What a read that answered nothing resolves to: no record pair, no teardown
 * report, and the exit treated as reconciled so a watch for that report stops.
 * A body this client cannot read is not a run it can keep asking about.
 */
const NOTHING_MORE_TO_READ: FinalRunStatus = {
  record: { available: false },
  transportTeardownOverran: false,
  exitReconciled: true,
};

/** Read the post-terminal fields off a `GET /api/jobs/:id` body. The record pair
 * is offered only with the `createdAt` the download filenames are stamped from,
 * and `terminal` -- null until the child exits -- is what says whether the
 * teardown report has had its chance to arrive. A body holding no `terminal` at
 * all answers nothing about the exit, and is not one to keep asking. */
function finalRunStatusOf(body: unknown): FinalRunStatus {
  if (!isRecord(body)) return NOTHING_MORE_TO_READ;
  const read = body as {
    recordAvailable?: unknown;
    recordCreatedAt?: unknown;
    transportTeardownOverran?: unknown;
    terminal?: unknown;
  };
  const createdAt = read.recordCreatedAt;
  return {
    record:
      read.recordAvailable === true && typeof createdAt === "string"
        ? { available: true, createdAt }
        : { available: false },
    transportTeardownOverran: read.transportTeardownOverran === true,
    exitReconciled: read.terminal !== null,
  };
}

/** Read the run status off a `GET /api/jobs/:id` body, defaulting a missing or
 * unrecognized value to `running`. Called only for a 200, which proves the
 * exchange is present; erring toward `running` keeps the discard poll waiting for
 * a graceful cancel rather than deleting under a live child. */
function jobStatusViewOf(body: unknown): JobStatusView {
  const status = isRecord(body) ? body.status : undefined;
  return {
    status:
      status === "succeeded" || status === "failed" || status === "cancelled"
        ? status
        : "running",
    ...runConfigurationOf(body),
  };
}

/** Read the `alcove.yaml` a run used off a create's or a status's body,
 * leaving out a field whose value it cannot read. */
function runConfigurationOf(body: unknown): RunConfiguration {
  const {
    openedConfiguration,
    keptConfiguration,
    acceptedInvitation,
    quickExchange,
  } = isRecord(body) ? body : {};
  return {
    ...(isRecord(openedConfiguration) &&
    typeof openedConfiguration.keyStoreNamed === "boolean"
      ? {
          openedConfiguration: {
            keyStoreNamed: openedConfiguration.keyStoreNamed,
          },
        }
      : {}),
    ...(keptConfiguration === true ? { keptConfiguration: true as const } : {}),
    ...(acceptedInvitation === true
      ? { acceptedInvitation: true as const }
      : {}),
    ...(quickExchange === true ? { quickExchange: true as const } : {}),
  };
}

/**
 * The console's single-slot occupancy as the browser reads it off
 * `GET /api/jobs/slot`: free, or occupied by a named job. The lobby's recovery
 * panel adopts `id` when it holds no stored attachment, so a browser that never
 * started the exchange still finds it.
 */
type SlotOccupancy = { occupied: false } | { occupied: true; id: string };

/**
 * Probe the console's single exchange slot (`GET /api/jobs/slot`). Fail-safe
 * toward "not occupied": a non-2xx (a disabled API's 404 among them), a
 * network error, an aborted request, a `{ occupied: false }` body, or a
 * malformed `{ occupied: true }` body missing a usable id all resolve to
 * unoccupied, so the recovery panel renders nothing rather than adopting an
 * id it cannot re-attach to.
 */
export async function fetchSlotOccupancy(
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<SlotOccupancy> {
  try {
    const response = await fetchImpl("/api/jobs/slot", {
      method: "GET",
      signal,
    });
    if (!response.ok) return { occupied: false };
    return slotOccupancyOf(
      await readBoundedJson(response, MAX_JOB_STATUS_RESPONSE_BYTES),
    );
  } catch {
    return { occupied: false };
  }
}

/** Validate the slot response body into a {@link SlotOccupancy}, failing safe to
 * unoccupied for anything but an `{ occupied: true }` body holding a non-empty
 * string id. */
function slotOccupancyOf(body: unknown): SlotOccupancy {
  if (!isRecord(body)) return { occupied: false };
  const { occupied, id } = body;
  if (occupied !== true || typeof id !== "string" || id.length === 0)
    return { occupied: false };
  return { occupied: true, id };
}

/**
 * The effective SFTP connection as the browser reads it off `GET /api/jobs/sftp`:
 * the credential-free locator (or null when none is authored).
 */
export interface SftpConnectionInfo {
  connection: SftpConnectionProjection | null;
}

/**
 * Fetch the console's authored SFTP connection (`GET /api/jobs/sftp`) as the
 * validated locator. Fail-safe toward "none configured": a non-2xx, a network
 * error, a `{ configured: false }` body, or a malformed `{ configured: true, ... }`
 * body all resolve to a null connection, so the console offers in-app
 * authoring (or the save-a-file alternative) rather than arming a
 * server-job run it has no connection for.
 */
export async function fetchSftpConnection(
  fetchImpl: typeof fetch = fetch,
): Promise<SftpConnectionInfo> {
  try {
    const response = await fetchImpl("/api/jobs/sftp", { method: "GET" });
    if (!response.ok) return { connection: null };
    const body: unknown = await readBoundedJson(
      response,
      MAX_SFTP_CONNECTION_RESPONSE_BYTES,
    );
    return { connection: sftpConnectionProjectionOf(body) };
  } catch {
    return { connection: null };
  }
}

/** Whether `value` is one server fingerprint, or a list of at least one. */
function isHostKeyFingerprints(
  value: unknown,
): value is string | Array<string> {
  const entries: Array<unknown> = Array.isArray(value) ? value : [value];
  return (
    entries.length > 0 &&
    entries.every(
      (entry) =>
        typeof entry === "string" && HOST_KEY_FINGERPRINT_REGEX.test(entry),
    )
  );
}

/**
 * Validate the sftp response body into the credential-free projection, or
 * null when it reports `configured: false` or is malformed -- a partial or
 * ill-formed body fails closed rather than arming a run against a connection
 * the operator did not provision. The non-blocking `credentialWarnings`
 * default to an empty array: a missing or malformed field is treated as "no
 * warnings" rather than dropping the connection (a warning is advisory, not
 * critical). An unknown `zeroSetupRefusal` token is dropped the same way: job
 * create still refuses the run it names. So is a malformed `username` or
 * `hostKeyFingerprint`, which only fill in the edit form.
 *
 * The remote directory is admitted in exactly one of its two forms: the
 * single shared `path`, or a COMPLETE `inboundPath`/`outboundPath` pair. A
 * half pair, or a pair alongside `path`, is a shape the console cannot have
 * authored, so it drops the connection rather than arming a run against a
 * directory layout the browser would then misreport in the invitation it
 * mints.
 *
 * @internal exported for the authoring client, which parses the same projection
 * off a `PUT /api/jobs/sftp` success body.
 */
export function sftpConnectionProjectionOf(
  body: unknown,
): SftpConnectionProjection | null {
  if (!isRecord(body)) return null;
  const {
    configured,
    host,
    port,
    username,
    hostKeyFingerprint,
    path,
    inboundPath,
    outboundPath,
    credentialWarnings,
    zeroSetupRefusal,
  } = body;
  if (configured !== true) return null;
  if (typeof host !== "string" || host.length === 0) return null;
  if (
    port !== undefined &&
    (typeof port !== "number" ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535)
  )
    return null;
  if (path !== undefined && (typeof path !== "string" || path.length === 0))
    return null;
  if (
    inboundPath !== undefined &&
    (typeof inboundPath !== "string" || inboundPath.length === 0)
  )
    return null;
  if (
    outboundPath !== undefined &&
    (typeof outboundPath !== "string" || outboundPath.length === 0)
  )
    return null;
  if ((inboundPath === undefined) !== (outboundPath === undefined)) return null;
  if (path !== undefined && inboundPath !== undefined) return null;
  const connection: SftpConnectionProjection = { host };
  if (port !== undefined) connection.port = port;
  if (typeof username === "string" && username.length > 0)
    connection.username = username;
  if (isHostKeyFingerprints(hostKeyFingerprint))
    connection.hostKeyFingerprint = hostKeyFingerprint;
  if (path !== undefined) connection.path = path;
  if (inboundPath !== undefined && outboundPath !== undefined) {
    connection.inboundPath = inboundPath;
    connection.outboundPath = outboundPath;
  }
  connection.credentialWarnings = Array.isArray(credentialWarnings)
    ? credentialWarnings.filter(
        (entry): entry is string => typeof entry === "string",
      )
    : [];
  if (isZeroSetupSftpRefusalReason(zeroSetupRefusal))
    connection.zeroSetupRefusal = zeroSetupRefusal;
  return connection;
}

/**
 * The waits before each successive reconnect attempt, and by its length the
 * attempt budget. The budget resets whenever a connection advances the
 * stream (a frame with an id past the last one delivered), so a long run
 * survives repeated drops while a server that answers but never progresses is
 * still bounded.
 */
const EVENT_STREAM_RECONNECT_DELAYS_MS = [250, 500, 1000, 2000, 4000];

/** What the operator is told when the reconnects are exhausted: the console's
 * run is not known to have failed, only unobservable from here. */
const EVENT_STREAM_LOST_MESSAGE =
  "the connection to the exchange event stream was lost; the run may still be in progress on the console - reload to re-attach";

/**
 * The longest event-stream frame this page reads, in UTF-16 code units, and so
 * the most of an unterminated frame it buffers. A longer frame is skipped with a
 * warning. Four times the console's cap on one CLI event line (`FD3_LINE_CAP`,
 * apps/console/src/jobs/cliDriver.ts), the line each event it relays is read
 * from; serverJobExchangeDriver.test.ts holds the two together.
 *
 * @internal exported for testing
 */
export const MAX_EVENT_STREAM_FRAME_CHARS = 4 * 1024 * 1024;

/** The warning yielded in place of a frame over
 * {@link MAX_EVENT_STREAM_FRAME_CHARS}. */
const OVERSIZED_FRAME_NOTICE =
  `An event from the console was longer than the ${MAX_EVENT_STREAM_FRAME_CHARS} ` +
  "characters this page reads, so it was skipped. The exchange's log file on " +
  "disk still holds it. If this repeats, reload the page so it runs the " +
  "console's current version.";

/** One connection's frames: the SSE id attached to each (null for a keepalive
 * or any frame without an `id:` line) alongside the parsed event (null for a
 * frame with no `data:` line). */
interface SseFrame {
  id: number | null;
  event: RelayEvent | null;
}

/** Open the SSE event stream and yield each parsed frame as a {@link RelayEvent}.
 * A frame whose data is not a relay event is yielded as a `warning` stating
 * what arrived ({@link unknownFrameNotice}), so the operator sees it skipped.
 *
 * A stream that ends before its terminal event is a drop, not a completion:
 * the connection re-opens from the last id delivered so the run continues
 * where it left off, and the resume loses nothing but superseded
 * `partnerProgress` and `ownProgress` events, since the server drops those. A
 * failure on the first connect is not retried (nothing exists yet to resume),
 * and a confirmed 404 (the job is gone from the console) stops retries
 * immediately. */
async function* streamJobEvents(
  fetchImpl: typeof fetch,
  jobId: string,
  signal: AbortSignal,
): AsyncIterable<RelayEvent> {
  let lastEventId = 0;
  let attempt = 0;
  let established = false;

  for (;;) {
    let response: Response;
    try {
      response = await requestEventStream(
        fetchImpl,
        jobId,
        signal,
        lastEventId,
      );
    } catch (error) {
      if (signal.aborted) return;
      const fatal =
        !established ||
        (error instanceof JobApiRequestError && error.status === 404);
      if (fatal) throw error;
      if (!(await waitBeforeReconnect(attempt++, signal)))
        throw new Error(EVENT_STREAM_LOST_MESSAGE);
      continue;
    }
    established = true;

    const idBefore = lastEventId;
    try {
      for await (const frame of readEventStreamFrames(response)) {
        if (frame.id !== null) lastEventId = frame.id;
        if (frame.event === null) continue;
        yield frame.event;
        // The server closes the stream once the terminal event is delivered, so
        // this close is the run ending rather than a drop to reconnect from.
        if (frame.event.type === "result" || frame.event.type === "error")
          return;
      }
    } catch {
      // A fault mid-body is a drop like a premature end: fall through and
      // reconnect from the last id delivered.
    }

    if (signal.aborted) return;
    if (lastEventId > idBefore) attempt = 0;
    if (!(await waitBeforeReconnect(attempt++, signal)))
      throw new Error(EVENT_STREAM_LOST_MESSAGE);
  }
}

/** Request the job's event stream, resuming from `lastEventId` when the client
 * has already been delivered events. `Last-Event-ID` is the SSE-native resume
 * header the route reads; it is omitted on a first connect, whose offset is 0
 * (replay from the start) either way. */
async function requestEventStream(
  fetchImpl: typeof fetch,
  jobId: string,
  signal: AbortSignal,
  lastEventId: number,
): Promise<Response> {
  const headers: Record<string, string> = { Accept: "text/event-stream" };
  if (lastEventId > 0) headers["Last-Event-ID"] = String(lastEventId);
  const response = await fetchImpl(`/api/jobs/${jobId}/events`, {
    method: "GET",
    headers,
    signal,
  });
  if (!response.ok)
    throw new JobApiRequestError(
      response.status,
      `GET /api/jobs/${jobId}/events failed with status ${response.status}`,
    );
  return response;
}

/** The frame yielded in place of one over {@link MAX_EVENT_STREAM_FRAME_CHARS}:
 * its id, read off its leading `id:` line so a reconnect resumes past it rather
 * than replaying it, and the oversized-frame warning. */
function oversizedFrame(frameStart: string): SseFrame {
  const head = frameStart.slice(0, 64);
  const headEnd = head.indexOf("\n");
  return {
    id: headEnd === -1 ? null : sseFrameId(head.slice(0, headEnd)),
    event: { v: 1, type: "warning", message: OVERSIZED_FRAME_NOTICE },
  };
}

/** Split one response body into SSE frames, yielding each frame's id and parsed
 * event. Returns when the body ends -- whether that is the server closing after
 * the terminal event or the connection being cut. A frame over
 * {@link MAX_EVENT_STREAM_FRAME_CHARS} is skipped as it arrives, yielding
 * {@link oversizedFrame} in its place. */
async function* readEventStreamFrames(
  response: Response,
): AsyncGenerator<SseFrame> {
  const body = response.body;
  if (body === null) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  // Set once an oversized frame has been reported while still unterminated, so
  // the rest of it is dropped up to its blank line rather than read as a frame.
  let discardingOversizedFrame = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (discardingOversizedFrame) discardingOversizedFrame = false;
        else if (frame.length > MAX_EVENT_STREAM_FRAME_CHARS)
          yield oversizedFrame(frame);
        else yield { id: sseFrameId(frame), event: parseSseFrame(frame) };
        boundary = buffer.indexOf("\n\n");
      }
      if (buffer.length > MAX_EVENT_STREAM_FRAME_CHARS) {
        if (!discardingOversizedFrame) yield oversizedFrame(buffer);
        discardingOversizedFrame = true;
        // The last character may be the first half of the frame's blank line.
        buffer = buffer.slice(-1);
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/** Wait out this attempt's backoff, resolving true when another reconnect is
 * left in the budget and false when it is spent. The wait ends early on abort so
 * an unmounting consumer is not held for the remaining delay. */
function waitBeforeReconnect(
  attempt: number,
  signal: AbortSignal,
): Promise<boolean> {
  if (attempt >= EVENT_STREAM_RECONNECT_DELAYS_MS.length)
    return Promise.resolve(false);
  const delay = EVENT_STREAM_RECONNECT_DELAYS_MS[attempt];
  // An already-aborted signal fires no abort listener, so return straight to the
  // caller's own abort check rather than arming a wait nothing would end.
  if (signal.aborted) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, delay);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Read the monotonic event id off an SSE frame's `id:` line, or null when the
 * frame has none (a keepalive comment) or has an unparseable one. */
function sseFrameId(frame: string): number | null {
  for (const line of frame.split("\n")) {
    if (!line.startsWith("id:")) continue;
    const parsed = Number.parseInt(line.slice(3).trim(), 10);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

/**
 * The operator's notice for an event-stream frame whose data is not an event
 * of the fd-3 schema. The console relays only events it validated, so such a
 * frame means this page and the console disagree on the schema -- most likely
 * a page loaded before the console was upgraded.
 *
 * @internal exported for testing
 */
export function unknownFrameNotice(value: unknown): string {
  return unknownEventNotice(value, {
    sender: "The console",
    reader: "this page",
    remedy: "Reload the page to load the console's current version.",
  });
}

/** Extract the JSON event from one SSE frame's `data:` line and confirm it has
 * the relay-event shape (`v === 1`, a `type` of the fd-3 schema). Returns null
 * for a comment or a keep-alive, and a `warning` holding
 * {@link unknownFrameNotice} for data that is not such an event. */
function parseSseFrame(frame: string): RelayEvent | null {
  const dataLines: Array<string> = [];
  for (const line of frame.split("\n")) {
    if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
  }
  if (dataLines.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = parseBoundedJson(dataLines.join("\n"));
  } catch {
    parsed = UNREADABLE_EVENT;
  }
  if (isRecord(parsed) && parsed.v === 1 && isEventType(parsed.type))
    return parsed as RelayEvent;
  return { v: 1, type: "warning", message: unknownFrameNotice(parsed) };
}

/** Read a stage tree off a `stages` relay event, defaulting to an empty tree so
 * a malformed frame cannot crash the run. The relay event has only `id` and
 * `label` (the CLI's stage vocabulary); each stage opens in
 * {@link ProcessState.BeforeStart}, and a later `stage` event activates it, so
 * the tree lands in the progress UI exactly as the browser lifecycle's does. */
function stagesOf(event: RelayEvent): Array<StageDefinition> {
  const stages = event.stages;
  if (!Array.isArray(stages)) return [];
  return stages.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const { id, label } = entry;
    return typeof id === "string" && typeof label === "string"
      ? [{ id, label, state: ProcessState.BeforeStart }]
      : [];
  });
}

/** The intersection size a count-only (`psi-c`) `result` event reports, or
 * undefined when the run reported none. The field's PRESENCE is the discriminant
 * the CLI's contract defines (docs/spec/CLI_EVENTS.md, `result`), so a zero count
 * is a count and a missing one is not; a value outside the non-negative safe
 * integers is treated as absent, keeping a malformed frame off the counted shape
 * rather than rendering a nonsense figure. */
function countOnlyResultCount(event: RelayEvent): number | undefined {
  return relayCount(event.intersectionCount);
}

/** One count read off a relay frame, or undefined for anything outside the
 * non-negative safe integers. Every figure of a cluster summary is one of the
 * running party's own counts, so a value outside that range is a malformed
 * frame rather than a figure to render. */
function relayCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

/** One entry of a cluster summary's shape distribution, or undefined when any
 * of its four figures is missing or out of range. */
function entityClusterShapeOf(value: unknown): EntityClusterShape | undefined {
  if (!isRecord(value)) return undefined;
  const localRows = relayCount(value.localRows);
  const partnerRows = relayCount(value.partnerRows);
  const distinctValues = relayCount(value.distinctValues);
  const clusters = relayCount(value.clusters);
  return localRows !== undefined &&
    partnerRows !== undefined &&
    distinctValues !== undefined &&
    clusters !== undefined
    ? { localRows, partnerRows, distinctValues, clusters }
    : undefined;
}

/** Whether a shape distribution accounts for exactly the summary's own totals:
 * the clusters of every shape sum to the cluster count, and the records each
 * shape holds, once per cluster of that shape, sum to each party's total. The
 * library composes the two halves from one pass over the same clusters
 * (docs/spec/DEDUPLICATING_MATCHES.md, Choosing linkage keys under closure), so a frame
 * whose halves disagree is malformed rather than a distribution to render. Each
 * running total is compared as it grows, keeping it inside the safe integers
 * the totals themselves are held to. */
function clusterFiguresAgree(
  clusterCount: number,
  localRows: number,
  partnerRows: number,
  shapes: ReadonlyArray<EntityClusterShape>,
): boolean {
  let clusters = 0;
  let local = 0;
  let partner = 0;
  for (const shape of shapes) {
    clusters += shape.clusters;
    local += shape.localRows * shape.clusters;
    partner += shape.partnerRows * shape.clusters;
    if (clusters > clusterCount || local > localRows || partner > partnerRows)
      return false;
  }
  return (
    clusters === clusterCount && local === localRows && partner === partnerRows
  );
}

/** How the entity closure grouped this party's result, read off a `result` relay
 * event: undefined off every cardinality but `many-to-many`, off that cardinality's
 * `single-pass` SENDER (which holds neither the rounds nor the blocks a cluster's
 * value count is read from), and off a frame whose shape this build cannot read. The
 * relay forwards the CLI's own fields verbatim (docs/spec/CLI_EVENTS.md, `result`),
 * so each figure is checked here rather than assumed, and one bad entry leaves
 * the panel stating no grouping rather than a distribution missing part of itself. */
function entityClusterSummaryOf(
  event: RelayEvent,
): EntityClusterSummary | undefined {
  const summary = event.entityClusters;
  if (!isRecord(summary)) return undefined;
  const { clusterCount, localRows, partnerRows, shapes } = summary;
  if (!Array.isArray(shapes)) return undefined;
  const read = shapes.map(entityClusterShapeOf);
  const counts = [clusterCount, localRows, partnerRows].map(relayCount);
  return counts.every((count) => count !== undefined) &&
    read.every((shape) => shape !== undefined) &&
    clusterFiguresAgree(counts[0], counts[1], counts[2], read)
    ? {
        clusterCount: counts[0],
        localRows: counts[1],
        partnerRows: counts[2],
        shapes: read,
      }
    : undefined;
}

/** The base console {@link RunOutputs} for a `result` relay event, before the
 * record pair is attached. A server job writes its result on the console, so
 * `resultsUrl` points at the job's console result endpoint rather than a
 * browser object URL; a withheld result is the withheld variant exactly as
 * the browser driver produces it.
 *
 * `resultWritten` is checked before the count (docs/spec/CLI_EVENTS.md,
 * `result`): a written result always wins, and only its `false` arm has an
 * intersection count. A present count means a count-only outcome (no result
 * file for either party); its absence means withheld. The written arm's row
 * count is `matchedRows`, left unset when that is not a non-negative integer
 * so the headline states completion alone. The cluster summary rides the
 * written arm alone: it is a reading of the table this party holds, and the
 * other two arms hold none. `countReportedByPartner` caveats
 * the count only on a literal `true`; anything else -- omitted, or a
 * non-boolean -- is treated as this party's own count, per the contract. The
 * result's save name is the file name the event's `resultPath` ends on, where
 * it ends on a result name. The key-exchange suite is the CLI's own, kept on
 * every arm where it names one this build implements. */
function baseResultOutputs(event: RelayEvent, jobId: string): RunOutputs {
  const resultStamp = stampOfResultPath(event.resultPath);
  const keyExchange = isImplementedKexSuite(event.keyExchangeSuite)
    ? { keyExchangeSuite: event.keyExchangeSuite }
    : {};
  if (event.resultWritten !== false) {
    const matchedRecordCount = relayCount(event.matchedRows);
    return {
      kind: "matched",
      resultsUrl: jobResultUrl(jobId),
      ...(resultStamp !== null
        ? { resultFileName: runArtifactNames(resultStamp).result }
        : {}),
      ...(matchedRecordCount !== undefined ? { matchedRecordCount } : {}),
      entityClusters: entityClusterSummaryOf(event),
      ...keyExchange,
    };
  }
  const intersectionCount = countOnlyResultCount(event);
  return intersectionCount !== undefined
    ? {
        kind: "counted",
        intersectionCount,
        countReportedByPartner: event.countReportedByPartner === true,
        ...keyExchange,
      }
    : { kind: "withheld", ...keyExchange };
}

/** Attach the record-pair downloads to the base outputs, pointed at the
 * console's record/keys endpoints with filenames byte-identical to the
 * in-browser path's (the record's own `createdAt`, made filesystem-safe). The
 * record is written even for a withheld result, so it attaches in either
 * branch. A result whose event named no file takes the record's stamp, which
 * is the one the CLI names the result with. */
function withRecordDownloads(
  outputs: RunOutputs,
  jobId: string,
  createdAt: string,
): RunOutputs {
  outputs.record = jobRecordDownloads(jobId, createdAt);
  if (outputs.kind === "matched" && outputs.resultFileName === undefined)
    outputs.resultFileName = runArtifactNames(
      recordFileStamp(createdAt),
    ).result;
  return outputs;
}

/** Read the category off an `error` relay event, preserving it verbatim -- a
 * CLI-classified `security` terminal must reach the consumer as `security`,
 * never be downgraded to the retryable `exchange`. An event whose category is
 * not one of the four known values falls back to `exchange`. */
function errorCategoryOf(event: RelayEvent): ExchangeErrorCategory {
  const category = event.category;
  return category === "exchange" ||
    category === "output" ||
    category === "security" ||
    category === "config"
    ? category
    : "exchange";
}

/** Stands in for a relayed link holding no text of its own. The renderer frames
 * such a link like any other -- a cause thrown as an empty string is one, and
 * reaches the relay from a real failure -- so the rebuild below shows the
 * stand-in rather than closing the gap: a chain rendered one link shorter than
 * the one the CLI composed displays as a different failure, with its links
 * naming the wrong causes for each other. */
export const EMPTY_CHAIN_LINK = "[no message]";

/** Read the display-safe message off an `error` relay event, rebuilding the
 * cause chain from the links the relay held apart
 * ({@link ERROR_MESSAGE_CHAIN_FIELD}) so a terminal error arrives whole
 * rather than cut at the flat `message` field's per-value cap. A link with
 * no text renders as {@link EMPTY_CHAIN_LINK}, keeping the rebuilt chain the
 * length the relay sent. The flat field is the fallback, used when the relay
 * derived no chain at all. */
function errorMessageOf(event: RelayEvent): {
  message: string;
  fromChain: boolean;
} {
  const chain = event[ERROR_MESSAGE_CHAIN_FIELD];
  if (
    Array.isArray(chain) &&
    chain.some((link) => typeof link === "string" && link.length > 0)
  )
    return {
      message: joinErrorCauseChain(
        chain.map((link) =>
          typeof link === "string" && link.length > 0 ? link : EMPTY_CHAIN_LINK,
        ),
      ),
      fromChain: true,
    };
  const message = event.message;
  return {
    message:
      typeof message === "string" && message.length > 0
        ? message
        : "the exchange failed",
    fromChain: false,
  };
}

/** The relayed event's next step ({@link ERROR_NEXT_STEP_FIELD}), where it is
 * text and the message came from the chain: the flat field already ends with
 * the step. It is marked where the event's parts of it are well-formed and join
 * back to it. */
function errorNextStepOf(
  event: RelayEvent,
  fromChain: boolean,
): string | MessageWithOperatorText | undefined {
  const nextStep = event[ERROR_NEXT_STEP_FIELD];
  if (!fromChain || typeof nextStep !== "string" || nextStep.length === 0)
    return undefined;
  return (
    messageFromReceivedSpans(nextStep, event[ERROR_NEXT_STEP_SPANS_FIELD]) ??
    nextStep
  );
}

/**
 * Build the failure a relayed terminal `error` event raises, reading the
 * event's `recoveryHint` to decide which of the two classes it is, and its
 * `internalFault` for the flag both hold. Each field is read strictly -- only
 * the literal `true` the CLI emits counts -- so anything else takes the class
 * that shows fixed copy, and a failure that keeps its retry. Its `cause` and
 * `exitCode` are read as strictly: a cause the catalog names, a whole number.
 *
 * @internal exported for testing
 */
export function relayedTerminalErrorOf(
  event: RelayEvent,
): RelayedTerminalError {
  const { message, fromChain } = errorMessageOf(event);
  const internalFault = event.internalFault === true;
  const error =
    event.recoveryHint === true
      ? new RelayedSelfExplainingError(message, internalFault)
      : new RelayedTerminalError(message, internalFault);
  error.nextStep = errorNextStepOf(event, fromChain);
  error.proxySteps = stringList(event[ERROR_PROXY_STEPS_FIELD]) ?? [];
  error.termsChange = relayedTermsChangeOf(event);
  error.failureCause = failureCauseFromUntrusted(event.cause);
  if (isOlderVersionSide(event.olderVersion))
    error.olderVersion = event.olderVersion;
  if (isErrorEventPartnerCertificate(event.partnerCertificate))
    error.partnerCertificate = {
      pinned: event.partnerCertificate.pinned,
      presented: event.partnerCertificate.presented,
    };
  if (Number.isSafeInteger(event.exitCode))
    error.exitCode = event.exitCode as number;
  error.partnerMayHaveRestarted = event.partnerMayHaveRestarted === true;
  error.cancelled = event.cancelled === true;
  return error;
}

/** Build the {@link JobExchangeIntent} a run POSTs from the driver config: the
 * `transport` picks the arm (none adds a connection field -- the sftp arm
 * has no `remote`, and the webrtc arm names its server only for the console to
 * check against the one it runs -- the console runs what the operator authored
 * there; the webrtc arm adds only the relays the run may use), and everything
 * after the discriminant is channel-independent.
 *
 * @internal
 */
export function intentFor(
  config: ServerJobExchangeDriverConfig,
): Exclude<JobExchangeIntent, JobAcceptanceIntent> {
  const {
    transport,
    side,
    linkageTerms,
    sharedSecret,
    inputSource,
    metadata,
    standardization,
    includeOwnColumns,
    includeMatchingKey,
    allowedBlankColumns,
    csvDelimiter,
    options,
    mountedConfigurationOpened,
    runDiagnostics,
    receipts,
  } = config;
  const shared = {
    side,
    linkageTerms,
    ...(sharedSecret !== undefined ? { sharedSecret } : {}),
    ...(inputSource.kind === "inline"
      ? { inputCsv: inputSource.csv }
      : { inputFile: { name: inputSource.name } }),
    ...(metadata !== undefined ? { metadata } : {}),
    ...(standardization !== undefined ? { standardization } : {}),
    ...(includeOwnColumns !== undefined ? { includeOwnColumns } : {}),
    ...(includeMatchingKey !== undefined ? { includeMatchingKey } : {}),
    ...(allowedBlankColumns !== undefined ? { allowedBlankColumns } : {}),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    ...(options !== undefined ? { options } : {}),
    ...(mountedConfigurationOpened !== undefined
      ? { mountedConfigurationOpened }
      : {}),
    ...runDiagnostics,
    ...receipts,
    eventStream: true,
  };
  switch (transport.channel) {
    case "sftp":
      return { channel: "sftp", ...shared };
    case "filedrop":
      return { channel: "filedrop", ...shared };
    case "webrtc":
      return {
        channel: "webrtc",
        ...shared,
        ...(transport.signalingServer !== undefined
          ? { signalingServer: transport.signalingServer }
          : {}),
        ...(transport.allowedRelays !== undefined
          ? { allowedRelays: [...transport.allowedRelays] }
          : {}),
      };
  }
}

/**
 * Build the {@link JobAcceptanceIntent} a console acceptance POSTs: the
 * invitation's reference, this party's label and choices, and, on webrtc, the
 * relays the run may use.
 *
 * @internal
 */
export function acceptanceIntentFor(
  config: ServerJobAcceptanceDriverConfig,
): JobAcceptanceIntent {
  const {
    transport,
    invitationReference,
    identity,
    deduplicate,
    inputSource,
    metadata,
    standardization,
    includeOwnColumns,
    includeMatchingKey,
    allowedBlankColumns,
    csvDelimiter,
    options,
    runDiagnostics,
    receipts,
  } = config;
  const shared = {
    side: "acceptor" as const,
    invitationReference,
    ...(identity !== undefined ? { identity } : {}),
    deduplicate,
    inputFile: { name: inputSource.name },
    ...(metadata !== undefined ? { metadata } : {}),
    ...(standardization !== undefined ? { standardization } : {}),
    ...(includeOwnColumns !== undefined ? { includeOwnColumns } : {}),
    ...(includeMatchingKey !== undefined ? { includeMatchingKey } : {}),
    ...(allowedBlankColumns !== undefined ? { allowedBlankColumns } : {}),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    ...(options !== undefined ? { options } : {}),
    ...runDiagnostics,
    ...receipts,
    eventStream: true,
  };
  switch (transport.channel) {
    case "sftp":
      return { channel: "sftp", ...shared };
    case "filedrop":
      return { channel: "filedrop", ...shared };
    case "webrtc":
      return {
        channel: "webrtc",
        ...shared,
        ...(transport.allowedRelays !== undefined
          ? { allowedRelays: [...transport.allowedRelays] }
          : {}),
      };
  }
}

/** The construction-time inputs a zero-setup server-job driver needs. The
 * analog of {@link ServerJobExchangeDriverConfig} for the CLI's positional
 * `$0`/zero-setup command: it has none of the exchange mode's credential or
 * terms material (no `sharedSecret`, `linkageTerms`, `metadata` or
 * `standardization`), because both parties infer terms from their
 * own files and there is no application-layer encryption to key. It supplies
 * only the channel, input source, tuning subset, and the zero-setup intent's
 * optional bounded selectors. */
export interface ServerJobZeroSetupDriverConfig {
  transport: ServerJobZeroSetupTransport;
  /** Where the console reads this party's input from ({@link JobInputSource}):
   * inline CSV content, or a reference to a file in the operator-mounted
   * work-input directory. Mapped to the intent's `inputCsv` / `inputFile` arm. */
  inputSource: JobInputSource;
  options?: JobExchangeOptions;
  /** The operator's per-run diagnostic and recovery choices, exactly as the
   * exchange mode's ({@link RunDiagnosticsIntentFields}). */
  runDiagnostics?: RunDiagnosticsIntentFields;
  /** The optional operator label forwarded to the CLI's `--identity`: what the
   * partner sees as this party's name, and what attributes the disclosure record.
   * Omitted when blank -- the run then names no party, which every surface shows
   * as an absence rather than filling in. */
  identity?: string;
  /** The optional linkage strategy forwarded to the CLI's `--linkage-strategy`
   * (a closed enum); omitted for the cascade default. */
  linkageStrategy?: JobZeroSetupLinkageStrategy;
  /** This party's own side of the matching cardinality, forwarded to the CLI's
   * `--deduplicate`; omitted for the closed default. */
  deduplicate?: boolean;
  /** The field delimiter this party's own input is read by and its own result
   * written with, forwarded to the CLI's `--csv-delimiter`; omitted for the
   * comma a run with no flag reads. */
  csvDelimiter?: string;
  /** The columns that may be blank in every row, forwarded to the CLI's
   * `--allow-blank-column`; omitted where there is none. */
  allowedBlankColumns?: Array<string>;
  /** Invoked with the created job's id the moment `POST /api/jobs` resolves,
   * before the event stream opens -- the same strand-recovery call site the
   * exchange driver exposes. */
  onJobCreated?: (jobId: string) => void;
}

/** Build the {@link JobZeroSetupIntent} a zero-setup run POSTs from the driver
 * config: the `transport` picks the arm (neither adds a connection field -- the
 * sftp arm has none, the console composes the connection from its own
 * effective server; the filedrop arm from the rendezvous mount), and everything
 * after the discriminant is channel-independent. Mirrors {@link intentFor} but
 * has no shared secret or linkage terms -- the zero-setup mode's whole
 * point. */
function zeroSetupIntentFor(
  config: ServerJobZeroSetupDriverConfig,
): JobZeroSetupIntent {
  const { transport, inputSource, options, identity } = config;
  const { linkageStrategy, deduplicate, csvDelimiter } = config;
  const { allowedBlankColumns } = config;
  const shared = {
    mode: "zeroSetup" as const,
    ...(inputSource.kind === "inline"
      ? { inputCsv: inputSource.csv }
      : { inputFile: { name: inputSource.name } }),
    ...(options !== undefined ? { options } : {}),
    ...config.runDiagnostics,
    ...(identity !== undefined ? { identity } : {}),
    ...(linkageStrategy !== undefined ? { linkageStrategy } : {}),
    ...(deduplicate !== undefined ? { deduplicate } : {}),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    ...(allowedBlankColumns !== undefined ? { allowedBlankColumns } : {}),
    eventStream: true,
  };
  return transport.channel === "sftp"
    ? { channel: "sftp", ...shared }
    : { channel: "filedrop", ...shared };
}

/** The columns the console's create schema refuses this intent over, empty when
 * the intent's column names are all admissible (and for a zero-setup intent,
 * which declares no metadata). The schema is still what decides whether the
 * intent goes, so the browser cannot refuse what the route would accept; the
 * scan only names the column behind a refusal the schema already made. */
function refusedIntentColumns(
  intent: JobCreateIntent,
): Array<RefusedColumnName> {
  if (jobCreateIntentSchema.safeParse(intent).success) return [];
  return refusedColumnNames("metadata" in intent ? intent.metadata : undefined);
}

/**
 * Create the job, fire `onJobCreated`, `onFilesKept` where the create names
 * files it kept, and the lifecycle's `onRunConfiguration`, then fold its SSE
 * event stream onto the lifecycle events -- the run body shared by both server-job drivers, differing
 * only in the {@link JobCreateIntent} the caller composed.
 *
 * Cancellation stays on the run's signal: an already-aborted signal starts
 * nothing, and an abort mid-run stops consuming the stream silently. The
 * driver sends no cancel intent -- an unmount, reload, or tab close leaves
 * the console's exchange running; only an explicit discard (start over, try
 * again, run another, or the recovery panel's Stop/Discard) cancels or
 * deletes it.
 */
async function runCreatedJob(
  intent: JobCreateIntent,
  onJobCreated: ((jobId: string) => void) | undefined,
  client: JobApiClient,
  events: ExchangeDriverEvents<RunOutputs>,
  onFilesKept?: (files: ReadonlyArray<WorkingFolderExchangeFileName>) => void,
): Promise<void> {
  const { signal } = events;
  // Read the live abort state through a call so the re-check after the await
  // is not narrowed to a constant by the first guard.
  const aborted = () => signal.aborted;
  if (aborted()) return;

  // The console's own create schema, run here over the intent this browser holds.
  // The route answers a schema refusal with an empty body by design, so a metadata
  // column name it cannot record would otherwise reach the operator as a bare
  // "could not use this file"; this names the column before anything is sent.
  const refusedColumns = refusedIntentColumns(intent);
  if (refusedColumns.length > 0) {
    events.onError({
      category: "config",
      error: new JobIntentColumnNameError(refusedColumns),
    });
    return;
  }

  let jobId: string;
  let filesKept: ReadonlyArray<WorkingFolderExchangeFileName>;
  let configuration: RunConfiguration;
  try {
    ({
      id: jobId,
      filesKept,
      ...configuration
    } = await client.createJob(intent, signal));
  } catch (error) {
    if (aborted()) return;
    events.onError({ category: createJobFailureCategory(error), error });
    return;
  }

  // The job now exists on the console; persist its id here (the
  // strand-recovery call site) before opening the stream, so a hard tab
  // close between here and the terminal can still re-attach.
  onJobCreated?.(jobId);
  if (filesKept.length > 0) onFilesKept?.(filesKept);
  events.onRunConfiguration?.(configuration);

  await consumeJobStream(client, jobId, events);
}

/**
 * Build a server-job {@link ExchangeDriver}: `run` POSTs a
 * {@link JobExchangeIntent} for the config's transport (filedrop, or sftp
 * over the operator-authored connection) to the job API and maps the
 * server's SSE event stream onto the typed lifecycle events -- a drop-in for
 * the in-browser WebRTC driver behind the same contract. It owns no peer
 * connection, PSI library, or exchange result: the result is written on the
 * console, not downloaded in the browser.
 *
 * Faithful mapping: `stages`/`stage` forward in order; `result` fires
 * `onResult` once; `error` fires `onError` once with the CLI-classified
 * category preserved verbatim (`security` stays `security`). Exactly one
 * terminal fires per run. A `warning` event's message forwards to the optional
 * `onWarning`, or to `onNotice` where the CLI logs that source at information
 * level (and keeps its dev-gated log either way); with no `onWarning`
 * it is logged and dropped.
 */
export function createServerJobExchangeDriver(
  config: ServerJobExchangeDriverConfig | ServerJobAcceptanceDriverConfig,
  client: JobApiClient = createFetchJobApiClient(),
): ExchangeDriver<RunOutputs> {
  return {
    run: (events: ExchangeDriverEvents<RunOutputs>) =>
      runCreatedJob(
        "invitationReference" in config
          ? acceptanceIntentFor(config)
          : intentFor(config),
        config.onJobCreated,
        client,
        events,
        "onFilesKept" in config ? config.onFilesKept : undefined,
      ),
  };
}

/**
 * Build a zero-setup server-job {@link ExchangeDriver}: `run` POSTs a
 * {@link JobZeroSetupIntent} (the console "Direct exchange" flow) to the job
 * API and folds its event stream onto the same lifecycle events the exchange
 * driver does. It has no shared secret and no linkage terms -- both parties
 * run the CLI's positional `$0` form against the same server, terms inferred
 * from each file -- only the input source, tuning subset, and optional
 * identity / linkage-strategy selectors. The event mapping and cancellation
 * posture are exactly the exchange driver's, since both share
 * {@link runCreatedJob}.
 */
export function createServerJobZeroSetupDriver(
  config: ServerJobZeroSetupDriverConfig,
  client: JobApiClient = createFetchJobApiClient(),
): ExchangeDriver<RunOutputs> {
  return {
    run: (events: ExchangeDriverEvents<RunOutputs>) =>
      runCreatedJob(
        zeroSetupIntentFor(config),
        config.onJobCreated,
        client,
        events,
      ),
  };
}

/** What an error on a watched run's event stream says of the run: `stopped`,
 * its own terminal, relayed; `gone`, the console no longer has it, restarted
 * or asked to delete it; `lost`, this page no longer hears from it, and it may
 * still be going. */
export type WatchedRunReading = "stopped" | "gone" | "lost";

/** Read an error a run raised once its job existed. */
export function readWatchedRunError(error: unknown): WatchedRunReading {
  if (error instanceof RelayedTerminalError) return "stopped";
  return error instanceof JobApiRequestError && error.status === 404
    ? "gone"
    : "lost";
}

/**
 * Re-attach to an already-created job by id: `run` skips creation and
 * consumes `GET /api/jobs/:id/events` from offset 0. The SSE full-history
 * replay reconstructs the whole lifecycle -- stages, warnings, and the
 * terminal -- for a finished run in one request, and continues live for a
 * running one, so the same event fold the hooks use drives the recovery
 * surface unchanged. A 404 from the events route (the job was deleted, or a
 * restart forgot it) is raised as a terminal error, which
 * {@link readWatchedRunError} reads as `gone`. Sends no intent and no cancel:
 * it only reads the stream.
 */
export function createServerJobReattachDriver(
  jobId: string,
  client: JobApiClient = createFetchJobApiClient(),
): ExchangeDriver<RunOutputs> {
  return {
    run: async (events: ExchangeDriverEvents<RunOutputs>) => {
      if (events.signal.aborted) return;
      await consumeJobStream(client, jobId, events);
    },
  };
}

/** When the console took `event` in, or undefined where it states no time this
 * can read, as a console at another version may not. */
function relayedAtOf(event: Record<string, unknown>): Date | undefined {
  if (typeof event.relayedAt !== "string") return undefined;
  const at = new Date(event.relayedAt);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

/**
 * Consume a job's SSE event stream and fold each frame onto the typed lifecycle
 * events, shared by the create-then-run and the re-attach drivers. An aborted
 * signal stops consumption silently (no terminal, no cancel), matching the
 * browser lifecycle's treatment of a caller-initiated abort.
 */
async function consumeJobStream(
  client: JobApiClient,
  jobId: string,
  {
    signal,
    onStages,
    onStage,
    onResult,
    onError,
    onWarning,
    onNotice,
    onHeldNotice,
    onPartnerReached,
    onPartnerProgress,
    onOwnProgress,
    onFinishingRecord,
  }: ExchangeDriverEvents<RunOutputs>,
): Promise<void> {
  // Read the live abort state through a call so the re-checks across each
  // `await` below are not narrowed to a constant by the first guard.
  const aborted = () => signal.aborted;
  // The warnings whose words depend on how the run ends, shown once it has.
  const heldToTheEnd: Array<Record<string, unknown>> = [];
  // Set by the wait for the partner and by any stage; a later
  // `waitingForPartner` is then ignored.
  let pastStart = false;
  const withOwnTextMarked = (event: Record<string, unknown>, message: string) =>
    messageFromReceivedSpans(message, event[WARNING_MESSAGE_SPANS_FIELD]) ??
    message;
  const showWarning = (event: Record<string, unknown>, message: string) => {
    const show =
      isRelayedInformationSource(event.source) && onNotice !== undefined
        ? onNotice
        : onWarning;
    show?.(withOwnTextMarked(event, message));
  };
  const showHeld = (
    words: "message" | typeof WARNING_FINISHED_MESSAGE_FIELD,
  ) => {
    for (const held of heldToTheEnd.splice(0)) {
      const message = held[words];
      if (typeof message === "string" && message.length > 0)
        showWarning(held, message);
    }
  };
  try {
    for await (const event of client.openEventStream(jobId, signal)) {
      if (aborted()) return;
      switch (event.type) {
        case "stages":
          onStages(stagesOf(event));
          break;
        case "stage": {
          const id = event.id;
          if (typeof id === "string") {
            pastStart = true;
            onStage(id, relayedAtOf(event));
          }
          break;
        }
        case "warning": {
          // Dev-gated like onError. The relayed message is unescaped text a
          // partner value can reach, so this log escapes it once; the
          // consumer's optional onWarning is the operator-facing slot and
          // escapes it at its own display sink.
          const message = event.message;
          whenDiagnostic(() =>
            log.warn(
              "server job warning:",
              typeof message === "string"
                ? sanitizeForDisplay(message, {
                    maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
                  })
                : message,
            ),
          );
          if (typeof event[WARNING_FINISHED_MESSAGE_FIELD] === "string") {
            heldToTheEnd.push(event);
            if (typeof message === "string" && message.length > 0)
              onHeldNotice?.(withOwnTextMarked(event, message));
          } else if (typeof message === "string" && message.length > 0)
            showWarning(event, message);
          break;
        }
        case "waitingForPartner":
          if (pastStart) break;
          pastStart = true;
          onStage(WAITING_STAGE_ID, relayedAtOf(event));
          break;
        case "partnerReached":
          onPartnerReached?.();
          break;
        case "partnerProgress": {
          // The partner's figure, checked again here: anything but an integer
          // from 0 to 100 clears the figure rather than reaching the screen.
          const percent = event.percent;
          onPartnerProgress?.(isProgressPercent(percent) ? percent : undefined);
          break;
        }
        case "ownProgress":
          onOwnProgress?.(ownProgressStep(event));
          break;
        case "finishingRecord":
          onFinishingRecord?.();
          break;
        case "result": {
          const outputs = baseResultOutputs(event, jobId);
          const final = await queryFinalRunStatus(client, jobId, signal);
          // Re-check after the await: a caller-initiated abort mid-query
          // stays silent, matching the browser lifecycle.
          if (aborted()) return;
          if (final.record.available)
            withRecordDownloads(outputs, jobId, final.record.createdAt);
          showHeld(WARNING_FINISHED_MESSAGE_FIELD);
          onResult(outputs, { finishedAt: relayedAtOf(event) });
          await raiseTeardownLeftoverFilesNotice(
            client,
            jobId,
            final,
            signal,
            onWarning,
          );
          return;
        }
        case "error": {
          showHeld("message");
          onError({
            category: errorCategoryOf(event),
            error: relayedTerminalErrorOf(event),
          });
          // A failed run's abandoned close leaves the same files behind, and
          // its report arrives on the same delay, so the notice follows the
          // failure alert as it follows a result.
          await raiseTeardownLeftoverFilesNotice(
            client,
            jobId,
            undefined,
            signal,
            onWarning,
          );
          return;
        }
        default:
          // `stageEnd` and `metrics` are recognized progress/summary events
          // (in the contract's EVENT_TYPES, so neither side degrades them) that the
          // console does not yet expose; they have no lifecycle mapping, so
          // consume and ignore them rather than treating them as an error.
          break;
      }
    }
    // The job API reconciles a terminal event for every job before it closes
    // the stream, so a terminal-less close is a truncated stream rather than
    // a completed run. Report it so the contract's exactly-one-terminal
    // guarantee holds at the driver boundary instead of leaving the run hung.
    if (!aborted()) {
      showHeld("message");
      onError({
        category: "exchange",
        error: new Error("the exchange event stream ended without a result"),
      });
    }
  } catch (error) {
    if (aborted()) return;
    showHeld("message");
    onError({ category: "exchange", error });
  }
}

/** Read the job's post-terminal status as a graceful-degrade step: any failure
 * or abort resolves to nothing more to read, so the run still delivers its
 * primary artifact (the result CSV) rather than failing on a metadata fetch. The
 * diagnostic is dev-gated like the driver's other server-influenced logs. */
async function queryFinalRunStatus(
  client: JobApiClient,
  jobId: string,
  signal: AbortSignal,
): Promise<FinalRunStatus> {
  try {
    return await client.fetchFinalRunStatus(jobId, signal);
  } catch (error) {
    whenDiagnostic(() =>
      log.warn("server job final status query failed:", error),
    );
    return NOTHING_MORE_TO_READ;
  }
}

/**
 * What the operator is told about a transport close that did not finish: the
 * protocol files it may have left in the shared exchange directory, the refusal
 * they would otherwise meet as the next run's, and the console's own sweep
 * control that clears them.
 *
 * The control is quoted from the label the run form renders
 * ({@link SWEEP_CONTROL_LABEL}) rather than from the CLI flag behind it, which a
 * console operator has no way to pass. It states no directory: the CLI holds the
 * protocol-file grammar and this browser does not know which of a split
 * rendezvous's legs, or which remote directory, the close was working on.
 */
const TEARDOWN_LEFTOVER_FILES_NOTICE =
  "this run may have left its own protocol files in the shared exchange " +
  "directory: closing the transport did not finish. The next run refuses to " +
  `start on them, so turn on "${SWEEP_CONTROL_LABEL}" for it; your own ` +
  "input and results are not what it sweeps.";

/** The gap between asks while the console has not reconciled the child's exit,
 * matching the log watch's cadence on the same endpoint (`jobDiagnosticLog`). */
const TEARDOWN_REPORT_ASK_INTERVAL_MS = 2_000;

/**
 * How long the driver keeps asking for a run's teardown report before giving up.
 *
 * The report lands when the close reaches its ceiling -- three minutes on the
 * file channels (`TRANSPORT_TEARDOWN_CEILING_MS` in
 * apps/cli/src/transportTeardown.ts) -- so this sits above that with room for
 * the exit that follows it. That ceiling is higher where the partner looks at
 * the folder minutes apart, and the notice of such a close can then come too
 * late for this (docs/spec/SERVER_JOB_SUBPROCESS.md). A WebRTC run's ceiling is
 * longer and such a run has no protocol files to leave, so giving up first
 * costs that run no notice.
 */
const TEARDOWN_REPORT_WAIT_BUDGET_MS = 4 * 60_000;

/** Resolve after `ms`; the default wait between asks. */
function realDelay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Tell the operator about protocol files the run's transport close may have
 * left, waiting for the console to reconcile the child's exit when the read it
 * is told from landed ahead of it.
 *
 * It runs after the run's own terminal delivery -- `onResult` or `onError` --
 * which is where a notice raised during teardown belongs (the in-browser
 * lifecycle raises its own close notice there too, see `runExchangeLifecycle`):
 * the CLI reports its outcome before it closes the transport, so the report
 * this reads does not exist when the terminal arrives. A run with no warning
 * sink asks nothing at all, and an abort -- the operator leaving the surface --
 * stops the asks silently.
 *
 * `final` is the post-terminal read the caller has already made; a caller with
 * none -- the failure path, which reads the status body for nothing else --
 * passes undefined and the first read happens here.
 *
 * @internal exported for the unit test, which drives the wait with its own delay.
 */
export async function raiseTeardownLeftoverFilesNotice(
  client: JobApiClient,
  jobId: string,
  final: FinalRunStatus | undefined,
  signal: AbortSignal,
  onWarning: ((message: string) => void) | undefined,
  delay: (ms: number) => Promise<void> = realDelay,
): Promise<void> {
  if (onWarning === undefined) return;
  // Read the live abort state through a call so the re-checks across each await
  // are not narrowed to a constant by the first guard (the drivers' idiom).
  const aborted = () => signal.aborted;
  let status = final ?? (await queryFinalRunStatus(client, jobId, signal));
  if (aborted()) return;
  const deadline = Date.now() + TEARDOWN_REPORT_WAIT_BUDGET_MS;
  while (!status.transportTeardownOverran && !status.exitReconciled) {
    if (Date.now() >= deadline) return;
    await delay(TEARDOWN_REPORT_ASK_INTERVAL_MS);
    if (aborted()) return;
    status = await queryFinalRunStatus(client, jobId, signal);
    if (aborted()) return;
  }
  if (status.transportTeardownOverran)
    onWarning(TEARDOWN_LEFTOVER_FILES_NOTICE);
}

/** Categorize a `createJob` failure: a 400 is a rejected/invalid intent, which
 * is a local-configuration fault (`config`); every other non-2xx and every
 * network error is a transport/server fault (`exchange`). */
function createJobFailureCategory(error: unknown): ExchangeErrorCategory {
  return error instanceof JobApiRequestError && error.status === 400
    ? "config"
    : "exchange";
}
