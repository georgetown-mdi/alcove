import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import os from "node:os";
import path from "node:path";

import {
  INTERNAL_FAULT_EXIT_CODE,
  STOPPED_RUN_RECORD_LIMIT_MS,
  isErrorEventPartnerCertificate,
} from "@alcove/cli-contract";
import { configSettings } from "@alcove/party-files/configSettings";
import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { getLogger } from "@alcove/untrusted-text/logger";
import { isBareFolderName } from "@alcove/exchange-file/folderName";
import { normalizeCsvDelimiter } from "@alcove/csv/csvDelimiter";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sftpUrlDirectoryFault } from "@alcove/connection-settings/sftpUrl";
import { takeInjectedAuth } from "@alcove/party-files/configAsWritten";

import {
  CONFIGURATION_CHANGED_SAVE_REFUSAL,
  JOB_FILE_NAMES,
  isAcceptanceIntent,
  isJobChannel,
  runsInPlace,
} from "@alcove/console-job-api/intentSchemas";
import {
  runArtifactNames,
  stampOfResultPath,
} from "@alcove/console-job-api/runArtifactNames";
import { MAX_INVITATION_FILE_BYTES } from "@alcove/console-job-api/invitationFile";
import { ownRelayInvitationLocator } from "@alcove/console-job-api/signalingServer";

import {
  zeroSetupFiledropArgv,
  zeroSetupOptionsArgv,
  zeroSetupSftpArgv,
} from "./intentArgv";

import {
  ACCEPTANCE_REFUSED_MESSAGE,
  AcceptanceChoicesRefusedError,
  AcceptanceRefusedError,
  ConfigurationSaveBusyError,
  ConsoleShuttingDownError,
  ExchangeBusyError,
  INVITATION_REFUSED_MESSAGE,
  InvitationFilesLeftError,
  InvitationMintBusyError,
  InvitationNotHeldError,
  InvitationRefusedError,
  JobIntentUncomposableError,
  JobRendezvousRetainRequiredError,
  JobRendezvousUnavailableError,
  JobSftpCredentialConsoleOwnedError,
  KeptConfigurationRefusedError,
  MountedSigningIdentityMismatchError,
  OpenedConfigurationNotRunnableError,
  RelayCheckBusyError,
  SftpProbeBusyError,
  SftpUnavailableError,
  SignalingServerChangedError,
  SignalingServerUnavailableError,
  SigningFingerprintBusyError,
  TermsApplyBusyError,
  TermsUpdateBusyError,
  composedFromIntent,
} from "./jobErrors";
import {
  WorkingFolderFilesRefusedError,
  createWorkingFolderConfiguration,
  invitationIdOf,
  removeWorkingFolderExchangeFiles,
  workingFolderConfigurationText,
  workingFolderExchangeFileDigests,
  workingFolderExchangeFilePaths,
  workingFolderExchangeFilesLeft,
  workingFolderExchangeFilesMatch,
  workingFolderExchangeFilesPresent,
  workingFolderKeySecret,
  workingFolderRetainFiles,
  workingFolderServerCredentials,
  workingFolderSharedFolders,
} from "./workingFolderExchangeFiles";
import {
  acceptConnectionArgv,
  acceptanceEdit,
  acceptedConfigurationEdit,
  changedServerSettings,
  runAcceptChild,
} from "./acceptChild";
import {
  composeConfigDocument,
  composeSftpConfigDocument,
  composeWebrtcConfigDocument,
} from "./intentConfig";
import {
  diagnosedTerminal,
  internalFaultStopMessage,
  refusalCliMessage,
  relayedForConsole,
  statesWrittenTermsProposal,
} from "./consoleRelayRewrite";
import {
  invitationReviewAnswer,
  runInvitationReview,
} from "./invitationReview";
import { latestRunStampIn, runArtifactPaths } from "./runArtifacts";
import { runPastedTermsApply, runPastedTermsPreview } from "./pastedTermsApply";
import { AuthoredResources } from "./authoredResources";
import { HeldInvitations } from "./heldInvitations";
import { readJobFolderContents } from "./jobFolder";
import { readTermsUpdateFile } from "./termsUpdateFile";
import { readWorkingFolderFileChoice } from "./workingFolderFileChoice";
import { runInviteChild } from "./inviteChild";
import { runTermsUpdateChild } from "./termsUpdateChild";

import { JobInputNotFoundError, listedJobInputFilePath } from "./workInputs";
import {
  createOwnerOnlyFile,
  createWorkdir,
  generateJobId,
  jobFileExists,
  readRecordSummary,
  removeWorkdir,
  resolveWorkdir,
  resolveWorkdirFile,
  workdirArtifactPath,
  workdirDirectoryExists,
  writeJobFile,
} from "./workdir";
import {
  jobRendezvousLegs,
  rendezvousHoldsAnyDirectory,
  rendezvousStartupWarnings,
} from "./jobRendezvous";

import {
  ConfigurationLoadRefusedError,
  inPlaceSigningIdentityFile,
  mountedConfigurationAsWritten,
  mountedConfigurationDocument,
  mountedConfigurationUnchanged,
  mountedInPlaceConfiguration,
  openMountedConfiguration,
  runsInPlaceHere,
} from "./configLoad";
import {
  NamedSigningIdentityChangedError,
  consoleSigningIdentityPaths,
  defaultSigningIdentity,
  namesSigningIdentity,
  ownerOnlySigningFolder,
  presentSigningIdentities,
  readSigningKey,
  readSigningKeyAt,
  resolveSigningIdentityPath,
  runSigningFingerprint,
  signingIdentityDirectories,
  signingIdentityExists,
} from "./signingIdentity";
import { buildJobHandoff, withCredentialPlaceholders } from "./handoff";
import {
  buildSynthesizedWarningEvent,
  exitAfterCancel,
  resolveCliBinaryPath,
  spawnExchangeJob,
  spawnZeroSetupJob,
} from "./cliDriver";
import { changesAnything, editOwnSettings } from "./ownSettingsEdit";
import { openedServerEdit, savedSftpConnection } from "./openedSftpConnection";
import { relayCheckOffer, runRelayCheck } from "./relayCheck";
import { resolveVerifyFiles, runVerifyChild } from "./verifyChild";
import { runTermsProposalApply, termsProposalDigest } from "./termsProposal";
import { JobApiConfigError } from "./gate";
import { consoleOwnedCredentialField } from "./consoleOwnedFiles";
import { mountedRunKeyFilePath } from "./mountedKeyFile";
import { probeSftpHostKey } from "./sftpProbe";
import { recordedPartnerFingerprint } from "./partnerPinNotice";
import { runCheckChild } from "./checkChild";
import { startedByNativeLauncher } from "./jobEnv";

import type { CheckOutput, ConfigShowSetting } from "@alcove/cli-contract";
import type {
  CliDriverHandle,
  CliDriverHandlers,
  CliRunControls,
  CliRunDiagnostics,
  JobTerminalState,
} from "./cliDriver";
import type {
  JobAcceptanceIntent,
  JobConfigurationHandBack,
  JobConfigurationSettings,
  JobConfigurationSettingsSave,
  JobCreateIntent,
  JobExchangeIntent,
  JobInputFileReference,
  JobInvitationRequest,
  JobSharedFolders,
  JobSigningIdentityLocation,
  JobWebrtcExchangeIntent,
} from "@alcove/console-job-api/intentSchemas";
import type {
  JobOpenedRelayEdit,
  SignalingServerProjection,
} from "@alcove/console-job-api/signalingServer";

import type {
  InvitationReviewSource,
  JobHeldInvitationResponse,
} from "@alcove/console-job-api/invitationFile";
import type {
  JobTermsApplyRequest,
  TermsUpdateFileStatus,
  TermsUpdatePreview,
  TermsUpdateSource,
} from "@alcove/console-job-api/termsUpdate";
import type {
  OwnRelayEdit,
  OwnSettingsEdit,
  OwnSettingsEditResult,
} from "./ownSettingsEdit";
import type {
  PastedTermsApplyChildResult,
  PastedTermsPreviewChildResult,
} from "./pastedTermsApply";
import type {
  PresentSigningIdentity,
  SigningFingerprintResult,
  SigningKeyRead,
} from "./signingIdentity";
import type { InvitationReviewAnswer } from "./invitationReview";
import type { OpenedServerEdit } from "./openedSftpConnection";
import type { SavedSftpConnection } from "@alcove/console-job-api/disclosedConfiguration";
import type { TermsProposalApplyResult } from "./termsProposal";
import type { TermsUpdateChildResult } from "./termsUpdateChild";
import type { WorkingFolderFileStatus } from "@alcove/console-job-api/mountBrowsePurpose";

import type {
  CreatedJob,
  MintedConsoleInvitation,
  WorkingFolderExchangeFileName,
} from "@alcove/console-job-api/consoleInvitation";
import type {
  ExchangeFileDigests,
  ExchangeFilePaths,
} from "./workingFolderExchangeFiles";
import type {
  JobSftpServerEntry,
  SftpConnectionProjection,
} from "@alcove/console-job-api/sftpConnection";
import type {
  JobVerifyRequest,
  VerifyFileField,
} from "@alcove/console-job-api/verifyReceipt";
import type {
  LoadedConfigurationResponse,
  OpenedMountedConfiguration,
  RunSharedFolders,
} from "./configLoad";
import type {
  OpenedConfigurationRun,
  RunConfiguration,
} from "@alcove/console-job-api/runConfiguration";
import type { RelayCheckOffer, RelayCheckResult } from "./relayCheck";
import type { AcceptChildResult } from "./acceptChild";
import type { AcceptedConnection } from "./intentConfig";
import type { AuthoredSignalingServer } from "./signalingServer";
import type { CapturedChildStop } from "./capturedCliChild";
import type { ConfigAsWritten } from "@alcove/party-files/configAsWritten";
import type { CredentialFileField } from "@alcove/printed-run-commands/connectionPathFields";
import type { ExchangeRecordOutcome } from "@alcove/records/exchangeRecord";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { HeldInvitation } from "./heldInvitations";
import type { JobFolderView } from "@alcove/console-job-api/jobFolderContents";
import type { JobHandoff } from "@alcove/console-job-api/jobHandoff";
import type { JsonLineChildResult } from "./jsonLineChild";
import type { PartnerOriginText } from "@alcove/untrusted-text/partnerOriginText";
import type { RecordUnavailableReason } from "@alcove/console-job-api/recordUnavailableReason";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";
import type { RendezvousLeg } from "./jobRendezvous";
import type { RunArtifactPaths } from "./runArtifacts";
import type { SftpProbeResult } from "./sftpProbe";
import type { VerifyChildResult } from "./verifyChild";

/**
 * How a terms update of the opened configuration ended
 * ({@link JobManager.makeTermsUpdate}): the child's own result, or why
 * nothing ran -- `busy` while another request holds the working folder's
 * files, `exchange-running` while a run is starting or its child has not
 * exited, and `configuration-changed` where the file is not the one this
 * console opened.
 */
export type TermsUpdateMakeResult =
  | TermsUpdateChildResult
  | { kind: "busy" | "exchange-running" | "configuration-changed" };

/**
 * How applying a terms update a preview listed to the opened configuration
 * ended ({@link JobManager.applyTermsUpdate}): the apply child's own result;
 * the check just before it where that check did not list the changes, and
 * `preview-changed`, with the list it did, where it listed others than the
 * preview sent; or why nothing ran, as for {@link TermsUpdateMakeResult}.
 */
export type PastedTermsApplyResult =
  | PastedTermsApplyChildResult
  | Exclude<PastedTermsPreviewChildResult, { kind: "preview" }>
  | {
      kind: "preview-changed";
      preview: TermsUpdatePreview;
      previewDigest: string;
      stderrTail: PartnerOriginText | null;
      update: string;
    }
  | { kind: "busy" | "exchange-running" | "configuration-changed" };

/**
 * How previewing a terms update the operator pasted or chose against the
 * opened configuration ended ({@link JobManager.previewTermsUpdate}): the
 * child's own result, a listed preview with the text it checked, or why
 * nothing ran or its answer no longer holds, as for
 * {@link PastedTermsApplyResult}, and for a chosen file, where its name holds
 * none the console offers, one it may not read, or one longer than an update
 * can be
 * ({@link TermsUpdateFileStatus}).
 */
export type PastedTermsPreviewResult =
  | Exclude<PastedTermsPreviewChildResult, { kind: "preview" }>
  | (Extract<PastedTermsPreviewChildResult, { kind: "preview" }> & {
      update: string;
    })
  | {
      kind:
        | TermsUpdateFileStatus
        | "busy"
        | "exchange-running"
        | "configuration-changed";
    };

/** The message reaching the operator when a save finds an exchange in the
 * console's slot. */
export const EXCHANGE_RUNNING_SAVE_MESSAGE =
  "An exchange is running, so your changes were not saved to alcove.yaml. " +
  "Save again once it ends.";

/** The message reaching the operator when the file changed since it was
 * opened or last saved here, as a run that records a partner's fingerprint
 * changes it, or the console restarted since: the steps may no longer hold
 * what the file does. */
export const CONFIGURATION_CHANGED_SINCE_OPENED_MESSAGE =
  "The alcove.yaml in your working folder changed since you opened it, or " +
  'the console restarted, so your changes were not saved. Choose "Go back to ' +
  'editing" to read it again. Changes on the steps that are not saved are ' +
  "lost.";

/** The message reaching the operator when the partner's terms are being
 * applied to the file. */
export const CONFIGURATION_TERMS_APPLY_MESSAGE =
  "Your partner's linkage terms are being applied to the alcove.yaml in your " +
  "working folder, so your changes were not saved. When it finishes, open " +
  "alcove.yaml again and redo your changes.";

/** The message reaching the operator when an invitation is being created in
 * the working folder, which replaces the file. */
export const CONFIGURATION_INVITATION_MINT_MESSAGE =
  "An invitation is being created in your working folder, so your changes " +
  "were not saved. When it finishes, open alcove.yaml again and redo your " +
  "changes.";

/** The message reaching the operator when a terms update is being made from
 * the working folder's file, which may write it. */
export const CONFIGURATION_TERMS_UPDATE_MESSAGE =
  "A terms update is being made from alcove.yaml, so your changes were not " +
  "saved. Save again once it finishes.";

/** The message reaching the operator when a credential for a run is supplied
 * while a save of `alcove.yaml` runs. */
export const SUPPLIED_CREDENTIAL_DURING_SAVE_MESSAGE =
  "Your credential was not used, because the console was saving " +
  "alcove.yaml. Check the SFTP server shown here, then choose the " +
  "credential again.";

/** The message reaching the operator when a settings save is sent for an
 * opened configuration on another channel than sftp or filedrop. */
export const SETTINGS_SAVE_CHANNEL_MESSAGE =
  "The alcove.yaml in your working folder does not exchange over SFTP or a " +
  "shared folder, so these settings were not saved to it. Open alcove.yaml " +
  "again, then save.";

/** The message reaching the operator when a hand-back is sent for an opened
 * configuration on a channel the console runs as a job. */
export const HAND_BACK_CHANNEL_MESSAGE =
  "The alcove.yaml in your working folder does not exchange over WebRTC, so " +
  "your changes were not saved to it. Open alcove.yaml again, then save.";

/** The refusal of a change to the SFTP connection of a file that names none. */
const CONNECTION_SAVE_CHANNEL_MESSAGE =
  "The alcove.yaml in your working folder does not connect to an SFTP " +
  "server, so its connection was not changed. Open alcove.yaml again.";

/** What one save of the opened configuration writes, or why it refuses the
 * opened document. */
type OpenedConfigurationSave =
  | { kind: "edit"; edit: OwnSettingsEdit }
  | { kind: "refused"; message: string };

/**
 * The own settings a hand-back states otherwise than `document`, the opened
 * webrtc configuration, as a settings save sends them: a value to write, or
 * `null` to remove the file's. A setting the hand-back leaves out is the
 * file's default; `signing.mode` none leaves a file with no signing block
 * without one, and writes `mode: none` into a block it states, keeping its
 * identity file and partner pin.
 */
export function handBackSettings(
  handBack: JobConfigurationHandBack,
  document: ExchangeSpec,
): JobConfigurationSettings {
  const settings: JobConfigurationSettings = {};
  const csvDelimiter =
    handBack.csvDelimiter === undefined
      ? undefined
      : normalizeCsvDelimiter(handBack.csvDelimiter);
  if (csvDelimiter !== document.csvDelimiter)
    settings.csvDelimiter = handBack.csvDelimiter ?? null;
  if (
    (handBack.includeMatchingKey === true) !==
    (document.includeMatchingKey === true)
  )
    settings.includeMatchingKey = handBack.includeMatchingKey === true || null;
  if (
    !isDeepStrictEqual(
      handBack.allowedBlankColumns ?? [],
      document.allowedBlankColumns ?? [],
    )
  )
    settings.allowedBlankColumns = handBack.allowedBlankColumns ?? null;
  if (handBack.includeOwnColumns !== document.includeOwnColumns)
    settings.includeOwnColumns = handBack.includeOwnColumns ?? null;
  if (handBack.retentionDisposition !== document.retentionDisposition)
    settings.retentionDisposition = handBack.retentionDisposition ?? null;
  if (handBack.signing.mode !== (document.signing?.mode ?? "none"))
    settings.signingMode = handBack.signing.mode;
  return settings;
}

/** `relay`, its registrar cut to what it states otherwise than `document`,
 * the opened webrtc configuration: a part the file spells in another form that
 * loads alike is left as written. */
function handBackRelay(
  { relayRegistrar, ...others }: JobOpenedRelayEdit,
  { connection }: ExchangeSpec,
): OwnRelayEdit {
  if (relayRegistrar === undefined || relayRegistrar === null)
    return { ...others, relayRegistrar };
  const stated =
    connection.channel === "webrtc" ? connection.relayRegistrar : undefined;
  const { url, exchangeId } = relayRegistrar;
  return {
    ...others,
    relayRegistrar: {
      ...(url !== stated?.url ? { url } : {}),
      ...(exchangeId !== stated?.exchangeId ? { exchangeId } : {}),
    },
  };
}

/**
 * How a settings save of the opened configuration ended
 * ({@link JobManager.saveOpenedConfigurationSettings}):
 * - `saved`: the file was changed; `warnings` holds what the edit warns of,
 *   and `reopenRefusal`, where the console could not open what it wrote, the
 *   refusal's own words. `connection` is the SFTP connection the reopened
 *   file names, where the save changed it, and `reopened` the reopened file
 *   whole, as a `GET` states it, where the save changed a relay or a setting
 *   no card edits.
 * - `unchanged`: there was nothing to change, or the file already stated it.
 * - `busy`: another save is running.
 * - `refused`: the console refused before editing anything; `message` says
 *   why, and `reason` is set where opening the file again is the way on.
 * - `edit-refused`: the edit was refused, for `detail`, and wrote nothing.
 */
export type ConfigurationSettingsSaveResult =
  | {
      kind: "saved";
      warnings: Array<string>;
      reopenRefusal?: string;
      connection?: SavedSftpConnection;
      reopened?: LoadedConfigurationResponse;
    }
  | { kind: "unchanged" }
  | { kind: "busy" }
  | {
      kind: "refused";
      message: string;
      reason?: typeof CONFIGURATION_CHANGED_SAVE_REFUSAL;
    }
  | { kind: "edit-refused"; detail: string };

/** What a mint over a kept `alcove.yaml` needs to know of that file. */
interface KeptConfigurationFacts {
  channel: JobInvitationRequest["channel"];
  locklessRendezvous: boolean;
  /** Whether the file names a `key_store`, which holds the secret in place of
   * a key file. */
  namesKeyStore: boolean;
}

/** `error`, a failed mint's, as the one naming the exchange files left after
 * it. */
function withFilesLeft(
  error: unknown,
  filesLeft: ReadonlyArray<WorkingFolderExchangeFileName>,
): Error {
  return error instanceof InvitationRefusedError
    ? new InvitationRefusedError(error.cliMessage, filesLeft, error.filesKept)
    : new InvitationFilesLeftError(filesLeft, error);
}

/** `stop`, aborted by `requestSignal` as well where the request has one. */
function withRequestSignal(
  stop: CapturedChildStop,
  requestSignal: AbortSignal | undefined,
): CapturedChildStop {
  return requestSignal === undefined
    ? stop
    : {
        signal: AbortSignal.any([stop.signal, requestSignal]),
        sigkillGraceMs: stop.sigkillGraceMs,
      };
}

/** The event types whose new event replaces the buffered one. */
const LATEST_ONLY_EVENT_TYPES: ReadonlySet<RelayEvent["type"]> = new Set([
  "partnerProgress",
  "ownProgress",
]);

/**
 * A single buffered event with its monotonic id. The event list is retained
 * for the job's lifetime, bar superseded progress events
 * ({@link LATEST_ONLY_EVENT_TYPES}), so every SSE connect can replay from the
 * start (or from a Last-Event-ID offset). Ids rise but can skip the ones of
 * superseded progress events. `at` is when the console took the event in, as an
 * ISO-8601 instant, so a replay tells when each stage began and the run ended.
 */
export interface BufferedEvent {
  id: number;
  at: string;
  event: RelayEvent;
}

/** The lifecycle status of a job. */
type JobStatus = "running" | "succeeded" | "failed" | "cancelled";

/**
 * The uniform view the status and download routes consume, built from the live
 * in-memory {@link JobRecord}. There is at most one exchange, held in memory only;
 * a restart forgets it, so there is no restored view.
 */
interface JobView {
  id: string;
  status: JobStatus;
  /** The reconciled terminal state, once the child has exited. */
  terminal: JobTerminalState | null;
  terminalEmitted: boolean;
  eventCount: number;
  resultAvailable: boolean;
  recordAvailable: boolean;
  recordCreatedAt?: string;
  /** What the available record says became of the run that wrote it, present
   * exactly when {@link recordAvailable} is true. A terminated run's record
   * attests the same disclosure a completed run's does but has no result file
   * behind its commitments. */
  recordOutcome?: ExchangeRecordOutcome;
  /** Whether the available record states that the certificate the partner
   * presented is not the pinned identity, present exactly when
   * {@link recordAvailable} is true. It states what the run observed about the
   * certificate, not why the run ended (docs/spec/EXCHANGE_RECORD.md, An observed
   * certificate mismatch is stated on its own). */
  recordCertificateMismatchObserved?: boolean;
  /** Why the pair is withheld, present exactly when {@link recordAvailable} is
   * false: distinguishes the console's definitive denial from a record on disk
   * this bundle cannot describe -- the same negative to a reader of the boolean
   * alone. */
  recordUnavailableReason?: RecordUnavailableReason;
  /** Whether this run's intent asked for a diagnostic log, whether or not the
   * CLI has opened the file yet. It is what separates a run that will never have
   * a log from one whose log has not appeared, so a client watching for the file
   * knows when to stop. */
  logRequested: boolean;
  /** Whether this run captured a diagnostic log and the file is on disk. */
  logAvailable: boolean;
  /** Whether this run's intent, or the opened or kept `alcove.yaml` it ran
   * over, asked for a signed receipt (`certificate` mode), whether or not the
   * CLI wrote one. It separates a run that will never have a receipt from one
   * whose receipt has not appeared, exactly as {@link logRequested} does for
   * the log. */
  receiptRequested: boolean;
  /** Whether this run wrote a signed receipt and the file is on disk. */
  receiptAvailable: boolean;
  /** Whether the run reported that its transport close left this party's
   * protocol files in the shared exchange directory. False until the child's
   * exit is reconciled, since the report comes after the run's own terminal
   * event ({@link JobRecord.transportTeardownOverran}). */
  transportTeardownOverran: boolean;
  /** The `alcove.yaml` the run used ({@link runConfigurationOf}). */
  configuration: RunConfiguration;
  /** The five servable file paths (result, record, keys, log, receipt) inside the
   * workdir. The four run artifacts are this run's stamped names
   * ({@link runArtifactsOf}), each null until the workdir holds an artifact of
   * this run; `logPath` is null for a run that captured no log, and
   * `receiptPath` for one that signed nothing. */
  outputPath: string | null;
  recordPath: string | null;
  keysPath: string | null;
  logPath: string | null;
  receiptPath: string | null;
  /** The result file's own name, `alcove-results-<time>.csv`, the name its
   * download is offered under; null with {@link outputPath}. */
  resultFileName: string | null;
}

/**
 * The working folder's `alcove.yaml` and `.alcove.key` a console invitation's
 * mint or an acceptance wrote, which every retry of that invitation
 * runs over.
 */
export interface WorkingFolderPair {
  /** Whether the pair is a console invitation's, which
   * {@link JobManager.mintInvitation} left, rather than the one an
   * acceptance wrote. */
  minted: boolean;
  /** The invitation the pair belongs to ({@link invitationIdOf}); undefined
   * for an acceptance's pair whose secret the CLI saved in the `key_store`
   * its kept `alcove.yaml` names, which the console does not read. */
  invitation: string | undefined;
  /** For an acceptance's pair, a digest of the invitation it was accepted
   * from ({@link HeldInvitation.invitationId}), which a retry, or a new review
   * of the same invitation in whatever text, states. */
  acceptedInvitation?: string;
  /** For an acceptance's pair, the reference its latest exchange named the
   * invitation by, which the console stopped holding once that started. */
  acceptedReference?: string;
  /** For an acceptance's pair, `alcove.yaml` as `alcove accept` wrote it,
   * which a choice a retry leaves unset goes back to. Absent over kept files,
   * where the console writes no choice. */
  accepted?: ExchangeSpec;
  /** For an sftp acceptance's pair, the connection its `alcove.yaml` was last
   * written with, by the accept or by a retry's edit. */
  acceptedServer?: JobSftpServerEntry;
  /** Whether `alcove invite` or `alcove accept` ran over an `alcove.yaml` or
   * `.alcove.key` already in the working folder, whose settings, not the
   * review's, the runs over the pair use. */
  overKeptFiles?: boolean;
  /** Whether the CLI saved the secret in the `key_store` a kept `alcove.yaml`
   * names, so the pair has no `.alcove.key`. */
  keyStored: boolean;
  /** The bytes when the pair was created, the console last edited its
   * `alcove.yaml`, or the latest run over it ended; undefined where either
   * file was gone then. */
  latest: ExchangeFileDigests | undefined;
}

/** A job record. Lives in server memory only; never persisted. */
export interface JobRecord {
  id: string;
  workdir: string;
  /**
   * The stamp this run's artifacts are found by ({@link runArtifactsOf}): the
   * one its `result` event named its result file with, or, for a run whose
   * event named none, the latest stamp in the workdir once the child has
   * exited. Null while neither is known, and after it for a run that left no
   * artifact.
   */
  runStamp: string | null;
  /** Whether {@link runStamp} is final, so the workdir is listed at most once
   * per run rather than on every status read. */
  runStampResolved: boolean;
  /**
   * The diagnostic log the CLI was pointed at with `--log-file`, or null when
   * this run was not a diagnostic one. Set at creation from the intent's
   * `diagnosticRun`, so a run that did not ask for a log has no log path to
   * serve at all rather than a path that happens to name no file.
   */
  logPath: string | null;
  /**
   * Whether this run signs receipts (`certificate` mode). Set at creation from
   * the intent's signing mode, or for a run of the opened `alcove.yaml` or over
   * kept files from that file's, so a run that asked for no receipt has no
   * receipt to serve at all rather than a stamped name that happens to name no
   * file.
   */
  receiptRequested: boolean;
  /**
   * Whether the opened or kept `alcove.yaml` the run started over named a
   * partner fingerprint. Such a run is no first contact, so the console's own
   * pin notice is not composed for it ({@link relayedForConsole}). False for
   * every other run: its file is not read for a pin.
   */
  partnerFingerprintPinnedAtCreation: boolean;
  /**
   * The configuration and key file the CLI was started with, or null for a
   * zero-setup run, which has neither: the working folder's `alcove.yaml`
   * and `.alcove.key`.
   */
  exchangeFiles: ExchangeFilePaths | null;
  /** For a run over the pair the console or its mint wrote, that pair; null
   * for every other run, a run of the opened configuration among them. */
  workingFolderPair: WorkingFolderPair | null;
  status: JobStatus;
  events: Array<BufferedEvent>;
  /** The id of the last event appended; ids never repeat or reuse a replaced
   * progress event's. */
  lastEventId: number;
  /** True once a terminal event has been buffered; the SSE stream closes after it. */
  terminalEmitted: boolean;
  /**
   * Whether the run reported protocol files its transport close left in the
   * shared exchange directory ({@link CliRunDiagnostics.transportTeardownOverran}).
   *
   * Set when the child's exit is reconciled, for every run: the report reaches
   * this console on the stderr tail, and a client learns it from the status
   * body. Where the run emitted its own terminal event, that event has closed
   * the event stream by the time the report exists.
   */
  transportTeardownOverran: boolean;
  /** The reconciled terminal state, once the child has exited. */
  terminal: JobTerminalState | null;
  handle: CliDriverHandle | null;
  /** Registered SSE listeners, notified as events are appended. */
  listeners: Set<(entry: BufferedEvent) => void>;
  /** Whether {@link JobManager.cancelJob} signaled the running child. */
  cancelRequested: boolean;
  /** Whether the child has been sent one signal, by {@link JobManager.cancelJob},
   * and the next can still be put off. */
  secondSignalCanWait: boolean;
  /** A cancellation escalation timer chain, cleared on exit. */
  cancelTimers: Array<NodeJS.Timeout>;
  /** The recurring-run hand-off (the portable, secret-free template plus its
   * metadata), composed at creation from this run's intent and resources. Served
   * verbatim by `GET /api/jobs/:jobId/handoff`. */
  handoff: JobHandoff;
  /** Null on every run but one of the opened configuration. */
  openedConfiguration: OpenedConfigurationRun | null;
  /**
   * For a run of the opened configuration, what applying the terms proposal
   * it may end on is checked against: the key file beside the configuration,
   * and the bytes the file held when the run started. Null on every other
   * run, which has no opened file to apply a proposal to.
   */
  termsProposalBasis: {
    keyPath: string;
    openedSource: string;
  } | null;
  /**
   * Where the run's terms proposal stands: `available` once its terminal
   * `error` event states it wrote one ({@link JobManager.applyTermsProposal}),
   * `applied` once the mounted configuration took it on, `none` otherwise.
   */
  termsProposal: "none" | "available" | "applied";
  /**
   * The SHA-256 of the run's proposal file as it was when that terminal event
   * arrived, the proposal whose change the event states and the console shows;
   * null before then, or where no readable proposal file was there.
   */
  termsProposalDigest: string | null;
  /**
   * The pin and the presented fingerprint the run's terminal `error` event
   * stated for a refusal of a partner certificate other than the pin, which
   * {@link JobManager.trustPresentedPartnerCertificate} writes from, with
   * `trusted` set once it has answered so, after which the refused pin on file
   * is one put back since; null for every other run.
   */
  partnerCertificateRefusal: {
    pinned: string;
    presented: string;
    trusted: boolean;
  } | null;
}

/**
 * How trusting the partner certificate a run refused ended
 * ({@link JobManager.trustPresentedPartnerCertificate}): `trusted` once the
 * working folder's `alcove.yaml` pins the presented fingerprint, or
 * `trusted-file-changed` where that file also changed since the run in a way
 * that refuses the run's retry; `refused`
 * where the edit of that file was refused, for `detail`; `failed` where the
 * console could not resolve the file; or why nothing was edited --
 * `unavailable`, `busy`, or `pin-changed`.
 */
export type PartnerCertificateTrustResult =
  | {
      kind:
        | "trusted"
        | "trusted-file-changed"
        | "failed"
        | "unavailable"
        | "busy"
        | "pin-changed";
    }
  | { kind: "refused"; detail: string };

/**
 * The single-exchange slot. `starting` is claimed synchronously at the top of
 * {@link JobManager.createJob} (before any await) so two concurrent POSTs cannot
 * both pass the null check; it becomes `active` once the record exists. The
 * `deleted` flag makes the surface 404 immediately on DELETE while the slot stays
 * occupied until the child's exit is observed (see {@link JobManager.maybeFreeSlot}).
 *
 * `channel` is the occupying run's transport, and `sharedFolders` the folders
 * a filedrop run syncs ({@link JobManager.syncedFolders}), held in both phases
 * because a filedrop run makes those folders an exchange's own working folders
 * for its duration, which bears on what else may be written there
 * ({@link JobManager.resolveSigningFingerprint}).
 */
type ExchangeSlot = {
  channel: JobCreateIntent["channel"];
  /** The shared folders a filedrop run syncs; empty on any other channel. */
  sharedFolders: ReadonlyArray<string>;
} & (
  | { phase: "starting"; id: string }
  | { phase: "active"; record: JobRecord; deleted: boolean }
);

/** Where a run takes its configuration from: the opened `alcove.yaml` it runs
 * in place, the console's pair it runs over, or neither, for a quick exchange
 * and an acceptance whose pair `alcove accept` has yet to write. An acceptance
 * over WebRTC also has the coordination server the console held at its
 * create. */
interface RunSource {
  inPlace?: NonNullable<ReturnType<typeof mountedInPlaceConfiguration>>;
  pairToRunOver?: WorkingFolderPair;
  signalingServer?: AuthoredSignalingServer;
}

/** The credentials a run signs in to its SFTP server with. */
interface RunCredential {
  /** The files of those pasted into the console. */
  pastedPaths: ReadonlyArray<string>;
  /** Of the authored connection's, each pasted file under its field
   * ({@link AuthoredResources.pastedCredentialFiles}), read while the console
   * holds the files, since a link to a deleted one cannot be followed. */
  authoredPastedFiles: Partial<Record<CredentialFileField, string>>;
  fields: Partial<Record<CredentialFileField, string>>;
  /** The `--server-*` tokens for supplied credentials
   * ({@link AuthoredResources.suppliedCredentialArgv}). */
  args: Array<string>;
}

/** What {@link JobManager.startJobInWorkdir} starts a run from. */
interface RunPlan {
  intent: JobCreateIntent;
  id: string;
  workdir: string;
  serverEntry: JobSftpServerEntry | undefined;
  credential: RunCredential;
  mountedInputPath: string | undefined;
  mountedKeyPath: string | undefined;
  inPlace: RunSource["inPlace"];
  workingFolderPair: WorkingFolderPair | undefined;
  sharedFolders: RunSharedFolders | undefined;
  /** What writing an acceptance's choices into its `alcove.yaml` warned of. */
  settingsWarnings: ReadonlyArray<string>;
}

/**
 * The hard cap on buffered events: a safety check well above the CLI stream's
 * normal dozens-of-lines volume. On overflow the job is failed rather than
 * dropping events silently, so a supervisor never observes a truncated
 * history.
 */
const EVENT_BUFFER_CAP = 10000;

const log = getLogger("job-api");

/** The grace before SIGINT escalates to SIGTERM during cancellation. */
const CANCEL_SIGTERM_GRACE_MS = 5000;
/** The grace before SIGTERM escalates to SIGKILL during cancellation. */
const CANCEL_SIGKILL_GRACE_MS = 5000;

/**
 * Options for {@link JobManager}, so tests can inject a stub binary path and
 * shortened timers without touching the environment.
 */
interface JobManagerOptions {
  dataRoot: string;
  binaryPath?: string;
  eventBufferCap?: number;
  cancelSigtermGraceMs?: number;
  cancelSigkillGraceMs?: number;
  stoppedRunRecordLimitMs?: number;
  /**
   * The resolved work-input directory (from {@link useJobInputDir}), which falls back
   * to the data root when `JOB_INPUT_DIR` is unset. Absent only when neither resolves;
   * an intent naming an `inputFile` then fails with {@link JobInputNotFoundError}.
   * Never derived from a request.
   */
  jobInputDir?: string;
  /**
   * The resolved shared folder (from {@link JobRendezvousProvisioning.dir})
   * a filedrop exchange reads and writes, which falls back to the data root when
   * `JOB_RENDEZVOUS_DIR` is unset. Absent only when neither resolves; a filedrop intent
   * then fails with {@link JobRendezvousUnavailableError}. On a split-provisioned
   * console it is the INBOUND (peer-written) leg. Never derived from a request.
   */
  jobRendezvousDir?: string;
  /**
   * The resolved outbound (self-written) rendezvous leg (from
   * {@link JobRendezvousProvisioning.outboundDir}), present only when
   * `JOB_RENDEZVOUS_OUTBOUND_DIR` names one. Its presence makes every filedrop
   * exchange this console runs a split one: the config an invitation starts
   * from has `inbound_path`/`outbound_path` instead of a single `path`, and the
   * zero-setup argv gains `--outbound-path`. Never derived from a request.
   */
  jobRendezvousOutboundDir?: string;
  /**
   * Why a filedrop exchange cannot run as this console is provisioned (from
   * {@link JobRendezvousProvisioning.problem}) -- an incoherent split pair.
   * Present only in that state; a filedrop intent then fails with
   * {@link JobRendezvousUnavailableError}.
   */
  jobRendezvousProblem?: string;
  /**
   * The names a filedrop invitation gives the shared folder and, on a split
   * console, the outbound one (from {@link JobRendezvousProvisioning.locator}
   * and `outboundLocator`), passed to `alcove invite` as `--folder-name` and
   * `--outbound-folder-name`. Never derived from a request.
   */
  jobRendezvousFolderNames?: {
    folderName?: string;
    outboundFolderName?: string;
  };
  /**
   * The resolved secrets mount (from {@link useJobSecretsDir}) the operator
   * browses for an authored connection's file-reference credential -- no
   * data-root fallback, so absent when `JOB_SECRETS_DIR` is unset. Used only
   * to resolve a `mountRef` credential locator to its `@path` during
   * {@link authorSftpServer}; an unset mount refuses that authoring.
   */
  jobSecretsDir?: string;
  /**
   * The container-internal scratch directory a PASTED credential is materialized
   * to (from {@link setupSftpCredentialScratchDir} at boot). Absent when the boot
   * setup did not run (a disabled API, or a test that authors only file-reference
   * credentials); a raw-paste authoring then fails rather than composing an
   * inline value. Never a request value or the data root.
   */
  credentialScratchDir?: string;
  /**
   * Extra environment variables merged into every spawned child. Empty in
   * production; the manager tests use it to configure the stub CLI. Set only by
   * the server-side constructor, never derived from a request.
   */
  childEnv?: NodeJS.ProcessEnv;
  /** The store reviewed invitations are held in; a new one by default. The
   * manager tests pass one holding their invitations. */
  heldInvitations?: HeldInvitations;
}

/** A captured CLI child that runs one at a time
 * ({@link JobManager.runSingleFlight}). */
type SingleFlightKind =
  | "hostKeyProbe"
  | "relayCheck"
  | "signingFingerprint"
  | "termsApply"
  | "invite"
  | "verifyReceipt"
  | "configSave"
  | "termsUpdate";

/** The single-flight children that read or write the working folder's
 * `alcove.yaml` or `.alcove.key`, which hold both files from their checks
 * until the child exits ({@link JobManager.workingFolderFilesHolder}). */
export type WorkingFolderSingleFlightKind = Extract<
  SingleFlightKind,
  "invite" | "termsApply" | "configSave" | "termsUpdate"
>;

/** How other requests are refused while one kind of child holds the working
 * folder's files. */
interface WorkingFolderFlightRefusals {
  /** What a create or a mint throws. */
  busyError: () => Error;
  /** What a save of the opened configuration answers. */
  saveRefusal: Extract<
    ConfigurationSettingsSaveResult,
    { kind: "busy" | "refused" }
  >;
}

/** @internal */
export const WORKING_FOLDER_FLIGHT_REFUSALS = {
  invite: {
    busyError: () => new InvitationMintBusyError(),
    saveRefusal: {
      kind: "refused",
      message: CONFIGURATION_INVITATION_MINT_MESSAGE,
    },
  },
  termsApply: {
    busyError: () => new TermsApplyBusyError(),
    saveRefusal: {
      kind: "refused",
      message: CONFIGURATION_TERMS_APPLY_MESSAGE,
    },
  },
  configSave: {
    busyError: () => new ConfigurationSaveBusyError(),
    saveRefusal: { kind: "busy" },
  },
  termsUpdate: {
    busyError: () => new TermsUpdateBusyError(),
    saveRefusal: {
      kind: "refused",
      message: CONFIGURATION_TERMS_UPDATE_MESSAGE,
    },
  },
} satisfies Record<WorkingFolderSingleFlightKind, WorkingFolderFlightRefusals>;

const WORKING_FOLDER_SINGLE_FLIGHTS = Object.keys(
  WORKING_FOLDER_FLIGHT_REFUSALS,
) as ReadonlyArray<WorkingFolderSingleFlightKind>;

/**
 * The single-exchange job manager and lifecycle. Owns the CLI driver, the event
 * buffer, cancellation escalation, and the shutdown hook that SIGTERMs the running
 * child so no orphaned CLI survives the server. At most one exchange occupies the
 * slot at a time; a second create is rejected until the current one is deleted.
 */
export class JobManager {
  private slot: ExchangeSlot | null = null;
  private readonly dataRoot: string;
  private readonly binaryPath: string;
  private readonly eventBufferCap: number;
  private readonly cancelSigtermGraceMs: number;
  private readonly cancelSigkillGraceMs: number;
  private readonly stoppedRunRecordLimitMs: number;
  private readonly childEnv: NodeJS.ProcessEnv | undefined;
  private readonly jobInputDir: string | undefined;
  private readonly jobRendezvousDir: string | undefined;
  private readonly jobRendezvousOutboundDir: string | undefined;
  private readonly jobRendezvousProblem: string | undefined;
  private readonly jobRendezvousFolderNames: {
    folderName?: string;
    outboundFolderName?: string;
  };
  private readonly jobSecretsDir: string | undefined;
  private readonly authoredResources: AuthoredResources;
  /**
   * The working folder's pair the latest webrtc run wrote, kept after its
   * job is deleted so a retry of the same invitation runs over it. Held in
   * memory only: after a restart no pair in the folder is this console's.
   */
  private workingFolderPair: WorkingFolderPair | undefined;
  /**
   * The single-flight captured children running ({@link runSingleFlight}).
   * A concurrent request of a running kind is refused by its entry point. The
   * kinds holding the working folder's files exclude each other and every
   * other writer of those files ({@link workingFolderFilesHolder}); the rest
   * are independent of the exchange slot and of each other.
   */
  private readonly singleFlightsRunning = new Set<SingleFlightKind>();
  /** The invitations the review routes held for an acceptance to take. */
  private readonly heldInvitations: HeldInvitations;
  /**
   * The captured CLI children running ({@link runStoppableChild}).
   * {@link shutdown} aborts each one's `stop` and waits on its `settled`, which
   * resolves once the driver has observed the child's exit.
   */
  private readonly capturedChildren = new Set<{
    stop: AbortController;
    settled: Promise<void>;
  }>();
  private shuttingDown = false;
  private shutdownCompleted = false;
  /**
   * The configuration the operator last opened off the mount, as that open
   * read it: what a save of the opened configuration starts from, rather than
   * a read of the mount at save time. Replaced by each open,
   * cleared by an open that finds no file or refuses one, and held in memory
   * only, so a restart forgets it.
   */
  private openedConfiguration: OpenedMountedConfiguration | undefined;
  /**
   * The shutdown in progress for each record whose child {@link shutdown}
   * signalled: the promise every shutdown call returns, settled from
   * {@link reconcileTerminal} once the child's exit is observed.
   */
  private readonly shutdownWaits = new WeakMap<
    JobRecord,
    { exited: Promise<void>; resolveExited: () => void }
  >();

  constructor(options: JobManagerOptions) {
    this.dataRoot = options.dataRoot;
    this.binaryPath = options.binaryPath ?? resolveCliBinaryPath();
    this.eventBufferCap = options.eventBufferCap ?? EVENT_BUFFER_CAP;
    this.cancelSigtermGraceMs =
      options.cancelSigtermGraceMs ?? CANCEL_SIGTERM_GRACE_MS;
    this.cancelSigkillGraceMs =
      options.cancelSigkillGraceMs ?? CANCEL_SIGKILL_GRACE_MS;
    this.stoppedRunRecordLimitMs =
      options.stoppedRunRecordLimitMs ?? STOPPED_RUN_RECORD_LIMIT_MS;
    this.jobInputDir = options.jobInputDir;
    this.jobRendezvousDir = options.jobRendezvousDir;
    this.jobRendezvousOutboundDir = options.jobRendezvousOutboundDir;
    this.jobRendezvousProblem = options.jobRendezvousProblem;
    this.jobRendezvousFolderNames = options.jobRendezvousFolderNames ?? {};
    this.jobSecretsDir = options.jobSecretsDir;
    this.authoredResources = new AuthoredResources(
      {
        dataRoot: options.dataRoot,
        jobSecretsDir: options.jobSecretsDir,
        credentialScratchDir: options.credentialScratchDir,
      },
      {
        rendezvousLegs: () => this.rendezvousLegs(),
        openedDocument: () => this.openedConfiguration?.document,
        shutdownCompleted: () => this.shutdownCompleted,
      },
    );
    this.childEnv = options.childEnv;
    this.heldInvitations = options.heldInvitations ?? new HeldInvitations();
  }

  /**
   * Create and start a job from a validated intent: generates the id, builds
   * the workdir, writes an inline input CSV into it, and spawns the CLI, an
   * exchange's over the working folder's `alcove.yaml` and `.alcove.key`. The
   * connection resource is resolved before the slot is claimed
   * (so an unconfigured target is rejected with nothing on disk), and the
   * slot itself is claimed with no await between the null check and the
   * assignment, so two concurrent POSTs cannot both pass. An `inputFile`
   * intent resolves its mounted path inside the try; the CLI reads it in
   * place, so nothing is copied into the workdir.
   */
  async createJob(intent: JobCreateIntent): Promise<string> {
    return (await this.createJobWithFilesKept(intent)).id;
  }

  /** Where a create's run takes its configuration from, or the refusal of
   * one with none to run. Synchronous, for the slot claim of
   * {@link createJobWithFilesKept}. */
  private runSource(intent: JobCreateIntent): RunSource {
    // A run of an opened configuration runs the working folder's own files in
    // place, over the server or shared folders the file names, so it reads
    // neither the console's server, connection or shared folders nor a pair
    // of the console's: it is refused unless that file is still one it runs.
    if (
      intent.mode !== "zeroSetup" &&
      runsInPlace(intent.channel) &&
      intent.mountedConfigurationOpened === true
    ) {
      const inPlace = mountedInPlaceConfiguration(
        this.dataRoot,
        intent.channel,
      );
      if (inPlace === undefined)
        throw new OpenedConfigurationNotRunnableError();
      return { inPlace };
    } else if (isAcceptanceIntent(intent)) {
      // `alcove accept` writes the acceptance's pair, or takes the invitation
      // into the files already in the working folder; a retry, or an
      // acceptance of a new review of the same invitation, runs over the pair
      // its first create wrote.
      const signalingServer =
        intent.channel === "webrtc"
          ? this.authoredResources.authoredSignalingServer
          : undefined;
      if (intent.channel === "webrtc" && signalingServer === undefined)
        throw new SignalingServerUnavailableError();
      const accepted = this.acceptedInvitation(intent.invitationReference);
      if (accepted === undefined) throw new InvitationNotHeldError();
      const pairToRunOver = this.heldPairToRunOver(
        (pair) => pair.acceptedInvitation === accepted,
      );
      if (
        pairToRunOver === undefined &&
        this.heldInvitations.get(intent.invitationReference) === undefined
      )
        // The invitation was taken into the pair, whose files changed or went.
        throw workingFolderExchangeFilesPresent(this.dataRoot)
          ? new WorkingFolderFilesRefusedError("present")
          : new InvitationNotHeldError();
      return { signalingServer, pairToRunOver };
    } else if (intent.mode !== "zeroSetup") {
      // The minted pair's alcove.yaml names the connection the invitation
      // sends the partner to, which the run uses whatever the console holds
      // now.
      return { pairToRunOver: this.mintedPairToRunOver(intent) };
    }
    return {};
  }

  /** The authored connection of a create's sftp run that has no
   * `alcove.yaml` yet, and the credentials it signs in with; any other channel
   * has neither. Synchronous, as {@link runSource} is. */
  private runCredential(
    intent: JobCreateIntent,
    { inPlace, pairToRunOver }: RunSource,
  ): {
    serverEntry: JobSftpServerEntry | undefined;
    credential: RunCredential;
  } {
    // A relative credential reference is judged from the folder holding the
    // configuration the run reads: a run in place or over a pair reads the
    // working folder's alcove.yaml.
    const referenceBase = this.dataRoot;
    // A run over a minted pair or of the opened configuration runs the
    // connection its alcove.yaml names, whatever the console holds now, except
    // that a retry of an acceptance first writes a changed one there
    // (changedAcceptanceServer); a quick exchange and an acceptance's first
    // create use the authored one.
    let serverEntry: JobSftpServerEntry | undefined;
    const credential: RunCredential = {
      pastedPaths: [],
      authoredPastedFiles: {},
      fields: {},
      args: [],
    };
    if (
      intent.channel === "sftp" &&
      (pairToRunOver !== undefined || inPlace !== undefined)
    ) {
      // A run in place checks the credentials of the bytes it was admitted
      // on, read through a link as the CLI child reads them; a minted pair's
      // are read without one, as its match was.
      credential.fields =
        inPlace !== undefined
          ? inPlace.serverCredentials
          : workingFolderServerCredentials(this.dataRoot);
      credential.pastedPaths = this.authoredResources.namedPastedCredentials(
        credential.fields,
        referenceBase,
      );
      if (inPlace !== undefined)
        credential.args = this.authoredResources.suppliedCredentialArgv(
          credential.fields,
          inPlace.serverIdentity,
          inPlace.server,
        );
    } else if (intent.channel === "sftp") {
      if (this.authoredResources.authoredSftpServer === undefined)
        throw new SftpUnavailableError();
      serverEntry = this.authoredResources.authoredSftpServer;
      credential.fields = serverEntry;
      credential.pastedPaths =
        this.authoredResources.authoredMaterializedCredentialPaths;
      credential.authoredPastedFiles =
        this.authoredResources.pastedCredentialFiles(
          serverEntry,
          referenceBase,
        );
    }
    return { serverEntry, credential };
  }

  /** The authored connection a retry over an acceptance's pair writes into its
   * `alcove.yaml`: undefined where none is authored, or where it is the one
   * the file was written with. */
  private changedAcceptanceServer(
    intent: JobCreateIntent,
    pair: WorkingFolderPair | undefined,
  ): JobSftpServerEntry | undefined {
    const held = this.authoredResources.authoredSftpServer;
    return isAcceptanceIntent(intent) &&
      intent.channel === "sftp" &&
      pair?.acceptedServer !== undefined &&
      !isDeepStrictEqual(pair.acceptedServer, held)
      ? held
      : undefined;
  }

  /**
   * {@link createJob}, answering the created job's id with the exchange files
   * `alcove accept` took the invitation into where they were already in the
   * working folder, which the console left as they are; empty for every
   * other create, a retry over such files among them.
   */
  async createJobWithFilesKept(intent: JobCreateIntent): Promise<CreatedJob> {
    const id = generateJobId();

    this.refuseAfterShutdown();
    // Claim the slot with no await between the null check and the assignment --
    // every check in between is synchronous -- so two concurrent POSTs cannot
    // both observe a free slot. Only the shutdown refusal comes before the busy
    // check, so a console that is not stopping answers an occupied slot with the
    // occupying exchange's id, which the caller re-attaches to, whatever else
    // this create would be refused for.
    if (this.slot !== null) throw new ExchangeBusyError(this.slotId()!);
    this.refuseWhileWorkingFolderFilesHeld();

    const source = this.runSource(intent);
    const { inPlace, pairToRunOver } = source;
    const runWorkdir = resolveWorkdir(this.dataRoot, id);
    if (runWorkdir === null)
      throw new Error("job id did not resolve to a path under the data root");
    const { serverEntry, credential } = this.runCredential(intent, source);
    const changedServer = this.changedAcceptanceServer(intent, pairToRunOver);
    // A filedrop run in place uses the folders its file names, as written,
    // whatever this console mounted; the CLI refuses a folder it cannot use.
    // Refused here, before the slot is claimed, so the operator meets a 400
    // the console can explain rather than a failed run. A run over a kept alcove.yaml takes retain mode from that
    // file, as alcove exchange does.
    const overKeptFiles = pairToRunOver?.overKeptFiles === true;
    if (intent.channel === "filedrop" && inPlace === undefined) {
      if (overKeptFiles) this.sharedFolderMounted();
      else this.sharedFolderForRun(intent.options?.retainFiles === true);
    }

    // A run of the opened configuration continues the exchange under the key
    // file beside it, or the key_store it names. Checked after the busy check,
    // so a create posted to recover a lost attachment meets the rejection that
    // re-attaches it, and before the slot is claimed, so a refusal leaves the
    // console free.
    const mountedKeyPath =
      inPlace !== undefined
        ? mountedRunKeyFilePath(this.dataRoot, inPlace.namesKeyStore)
        : undefined;
    // Resolved after the busy check for the same reason, and before the slot
    // is claimed, so a location naming no path in its folder leaves the
    // console free rather than mid-create.
    const identityPath = this.identityPathFor(intent);
    // A run in place signs with the identity its file names, which no
    // conversion replaces, so a run of a file signing with another identity is
    // refused whatever the intent says, unless that is the identity the console
    // shows.
    if (
      intent.mode !== "zeroSetup" &&
      inPlace?.certificateIdentityFile !== undefined &&
      !namesSigningIdentity(
        inPlace.certificateIdentityFile,
        identityPath,
        this.dataRoot,
      )
    )
      throw new MountedSigningIdentityMismatchError();
    // The folders this run syncs: a file run in place names its own.
    const sharedFolders: RunSharedFolders | undefined =
      intent.channel !== "filedrop"
        ? undefined
        : inPlace !== undefined
          ? inPlace.sharedFolders
          : {
              legs: this.rendezvousLegs(),
              retainFiles: overKeptFiles
                ? workingFolderRetainFiles(this.dataRoot)
                : intent.options?.retainFiles === true,
              ...(intent.options?.peerId !== undefined
                ? { peerId: intent.options.peerId }
                : {}),
            };
    // A run over the console's pair is checked only where it writes another
    // connection there: the mint or the accept checked the credential already
    // in that alcove.yaml. A run in place is not checked: its credential line
    // is the operator's, which the load warns about.
    const writtenServer = serverEntry ?? changedServer;
    if (writtenServer !== undefined)
      this.refuseConsoleOwnedCredential(
        writtenServer,
        runWorkdir,
        identityPath,
      );
    this.slot = {
      phase: "starting",
      id,
      channel: intent.channel,
      // An acceptance with no pair yet runs over an alcove.yaml already in the
      // working folder, where there is one.
      sharedFolders: this.syncedFolders(
        sharedFolders,
        overKeptFiles ||
          (isAcceptanceIntent(intent) && pairToRunOver === undefined),
      ),
    };

    let workdir: string | null = null;
    let filesKept: ReadonlyArray<WorkingFolderExchangeFileName> = [];
    let settingsWarnings: ReadonlyArray<string> = [];
    const acceptanceCredentialPaths =
      isAcceptanceIntent(intent) && writtenServer !== undefined
        ? this.authoredResources.authoredMaterializedCredentialPaths
        : [];
    let endHold = this.authoredResources.holdWhileNamed([]);
    try {
      endHold = this.authoredResources.holdWhileNamed(
        acceptanceCredentialPaths,
      );
      // Resolve the mounted input before creating the workdir, inside the try so a
      // rejection frees the slot and leaves nothing on disk.
      const mountedInputPath =
        intent.inputFile !== undefined
          ? this.resolveWorkInputPath(intent.inputFile)
          : undefined;
      let workingFolderPair = pairToRunOver;
      if (isAcceptanceIntent(intent)) {
        const { signalingServer } = source;
        const choices = composedFromIntent(() =>
          acceptanceEdit(
            intent,
            signalingServer !== undefined
              ? { channel: "webrtc", signalingServer }
              : undefined,
            identityPath,
          ),
        );
        if (workingFolderPair === undefined) {
          if (mountedInputPath === undefined)
            throw new Error("an acceptance reached its files without an input");
          const accepted = await this.acceptIntoWorkingFolder(
            intent,
            this.acceptedConnection(intent, signalingServer, serverEntry),
            mountedInputPath,
          );
          workingFolderPair = accepted.pair;
          filesKept = accepted.filesKept;
          // A kept alcove.yaml keeps its own connection, so the run signs in
          // with the credential it names, as a retry over the pair does.
          if (
            workingFolderPair.overKeptFiles === true &&
            intent.channel === "sftp"
          ) {
            credential.fields = workingFolderServerCredentials(this.dataRoot);
            credential.pastedPaths =
              this.authoredResources.namedPastedCredentials(
                credential.fields,
                this.dataRoot,
              );
          }
        }
        if (workingFolderPair.accepted !== undefined)
          settingsWarnings = await this.saveAcceptanceChoices(
            workingFolderPair,
            workingFolderPair.accepted,
            intent,
            choices,
            signalingServer,
            changedServer,
          );
        if (changedServer !== undefined) {
          credential.fields = workingFolderServerCredentials(this.dataRoot);
          credential.pastedPaths = acceptanceCredentialPaths;
        }
      } else if (
        pairToRunOver !== undefined &&
        pairToRunOver.overKeptFiles !== true &&
        intent.channel === "webrtc"
      )
        await this.setPairAllowedRelays(pairToRunOver, intent.allowedRelays);
      const created = await createWorkdir(this.dataRoot, id);
      workdir = created.workdir;
      const record = this.startJobInWorkdir({
        intent,
        id,
        workdir: created.workdir,
        serverEntry,
        credential,
        mountedInputPath,
        mountedKeyPath,
        inPlace,
        workingFolderPair,
        sharedFolders,
        settingsWarnings,
      });
      if (workingFolderPair !== undefined && isAcceptanceIntent(intent))
        this.takeHeldInvitation(workingFolderPair, intent.invitationReference);
      return {
        id: record.id,
        filesKept: [...filesKept],
        ...runConfigurationOf(record),
      };
    } catch (error) {
      // spawnExchangeJob is the final fallible step of startJobInWorkdir, so
      // this catch is reachable only before any child was spawned. A slot
      // record whose handle is already set would mean a live child; freeing
      // the slot here would strand it, so that state is asserted unreachable.
      const active = this.activeSlotRecord();
      if (active !== null && active.handle !== null)
        throw new Error(
          "createJob cleanup reached with a spawned child; refusing to free the slot",
        );
      this.slot = null;
      if (workdir !== null)
        await removeWorkdir(workdir).catch((cleanupError: unknown) => {
          log.warn(
            "Could not remove the folder of an exchange that failed to start:",
            sanitizeErrorForDisplay(cleanupError),
          );
        });
      throw error;
    } finally {
      endHold();
    }
  }

  /**
   * The rendezvous mounts a filedrop job preflights and a credential `@path`
   * is excluded from, each paired with the leg it is. Routed through the
   * shared enumeration so the manager and the boot-time containment surfaces
   * cannot state different rules about which mounts this console has.
   */
  private rendezvousLegs(): Array<[string, RendezvousLeg]> {
    return jobRendezvousLegs(
      this.jobRendezvousDir,
      this.jobRendezvousOutboundDir,
    );
  }

  /**
   * The folders a run syncs: those of `sharedFolders`, and, for a filedrop run
   * over an `alcove.yaml` kept in the working folder (`overKeptFile`), the ones
   * that file names, which the console's mounts need not be. Empty for a run
   * with no `sharedFolders`, on any other channel.
   */
  private syncedFolders(
    sharedFolders: RunSharedFolders | undefined,
    overKeptFile: boolean,
  ): Array<string> {
    if (sharedFolders === undefined) return [];
    const dirs = sharedFolders.legs.map(([dir]) => dir);
    return overKeptFile
      ? [...dirs, ...workingFolderSharedFolders(this.dataRoot)]
      : dirs;
  }

  /**
   * The absolute path of the signing identity an intent names: its location, or
   * the console's default when it names none.
   *
   * @throws {MountedSigningIdentityMismatchError} when the location is the file
   *   the page read out of `alcove.yaml` and that file names another one now.
   * @throws {SigningIdentityLocationError} when the location does not resolve in
   *   the secrets mount; the routes map it to a 400 naming the field.
   */
  private identityPathFor(intent: JobCreateIntent): string {
    try {
      return resolveSigningIdentityPath({
        dataRoot: this.dataRoot,
        secretsDir: this.jobSecretsDir,
        location:
          intent.mode !== "zeroSetup"
            ? intent.signing?.identityLocation
            : undefined,
      });
    } catch (error) {
      if (error instanceof NamedSigningIdentityChangedError)
        throw new MountedSigningIdentityMismatchError();
      throw error;
    }
  }

  /** The folders a shared-folder exchange over `sharedFolders` shares with the
   * partner. Read per request, since the working folder's file can change and
   * the mounts can be re-pointed under a running console. */
  private exchangeSharedFolders(
    sharedFolders: JobSharedFolders,
  ): ReadonlyArray<string> {
    return [
      ...(sharedFolders === "configuration"
        ? []
        : this.rendezvousLegs().map(([dir]) => dir)),
      ...(sharedFolders === "console"
        ? []
        : workingFolderSharedFolders(this.dataRoot)),
    ];
  }

  /**
   * Why no key is written at `identityPath`, the console's default, or
   * undefined where one may be: it would land in a folder shared by the
   * exchange this request is for (`sharedFolders`, absent for one over SFTP or
   * WebRTC), or by the filedrop run in the slot. The first is answered where
   * both hold, since closing the open exchange would not change it.
   *
   * Asked of the default alone: a location is read and never created
   * ({@link resolveSigningFingerprint}).
   */
  private sharedFolderRefusal(
    identityPath: string,
    sharedFolders: JobSharedFolders | undefined,
  ): "sharedFolder" | "openExchange" | undefined {
    const holdsKey = (folders: ReadonlyArray<string>): boolean =>
      sharedFoldersHoldIdentityDirectory(folders, identityPath);
    if (
      sharedFolders !== undefined &&
      holdsKey(this.exchangeSharedFolders(sharedFolders))
    )
      return "sharedFolder";
    return holdsKey(this.slot?.sharedFolders ?? [])
      ? "openExchange"
      : undefined;
  }

  /**
   * The signing keys of this party that a shared-folder exchange over
   * `sharedFolders` shares with the partner, for the warning before it starts:
   * each known key that is there ({@link presentSigningIdentities}) in a folder
   * one of the exchange's folders is or holds
   * ({@link sharedFoldersHoldIdentityDirectory}). Which of them the run
   * signs with is not told: the partner reads the file either way.
   *
   * @throws {SigningIdentityLocationError} when `identityLocation` is a pick
   *   that does not resolve in the secrets mount.
   */
  signingKeysInSharedFolders(args: {
    sharedFolders: JobSharedFolders;
    identityLocation?: JobSigningIdentityLocation;
  }): Array<PresentSigningIdentity> {
    const folders = this.exchangeSharedFolders(args.sharedFolders);
    return presentSigningIdentities({
      dataRoot: this.dataRoot,
      secretsDir: this.jobSecretsDir,
      location: args.identityLocation,
      isListed: (identityPath) =>
        sharedFoldersHoldIdentityDirectory(folders, identityPath),
    });
  }

  /**
   * The active record the slot holds (in either deleted state), else null. Read
   * through a method so the create-failure catch sees the record even where
   * control-flow narrowing would otherwise hide the slot's `active` phase.
   */
  private activeSlotRecord(): JobRecord | null {
    return this.slot !== null && this.slot.phase === "active"
      ? this.slot.record
      : null;
  }

  /**
   * The working folder's pair a retry runs over: the one the console holds,
   * where it is the pair of the invitation `belongs` tells and its content is
   * what this console recorded: the configuration's bytes as the latest run
   * over it left them, and a key file with either those bytes or the
   * invitation's original secret. Undefined otherwise.
   */
  private heldPairToRunOver(
    belongs: (pair: WorkingFolderPair) => boolean,
  ): WorkingFolderPair | undefined {
    const pair = this.workingFolderPair;
    return pair !== undefined && belongs(pair) && this.heldPairMatches(pair)
      ? pair
      : undefined;
  }

  /** Whether the working folder's files are `pair` as this console last
   * recorded it ({@link heldPairToRunOver}). */
  private heldPairMatches(pair: WorkingFolderPair | undefined): boolean {
    return (
      pair?.latest !== undefined &&
      workingFolderExchangeFilesMatch(
        this.dataRoot,
        pair.latest,
        pair.invitation,
      )
    );
  }

  /** The digest of the invitation an acceptance's `invitationReference` names
   * ({@link HeldInvitation.invitationId}): the one the console holds under it,
   * else the one the held pair's latest exchange was started from under it,
   * which that start stopped holding. */
  private acceptedInvitation(invitationReference: string): string | undefined {
    const held = this.heldInvitations.get(invitationReference);
    if (held !== undefined) return held.invitationId;
    const pair = this.workingFolderPair;
    return pair?.acceptedReference === invitationReference
      ? pair.acceptedInvitation
      : undefined;
  }

  /** Stop holding the invitation under `invitationReference`, which an
   * exchange over `pair` has started from, and which `pair` then answers
   * for. */
  private takeHeldInvitation(
    pair: WorkingFolderPair,
    invitationReference: string,
  ): void {
    pair.acceptedReference = invitationReference;
    this.heldInvitations.drop(invitationReference);
  }

  /**
   * The pair a console invitation's mint left, which an inviter's run
   * and each retry run over ({@link heldPairToRunOver}). The run writes no
   * pair of its own: on the console only `alcove invite` writes an inviter's
   * `.alcove.key`.
   *
   * @throws {WorkingFolderFilesRefusedError} `absent` when neither file is
   *   there, and `present` when either is there and is not that pair.
   */
  private mintedPairToRunOver(intent: JobExchangeIntent): WorkingFolderPair {
    const { sharedSecret } = intent;
    const pair = this.heldPairToRunOver(
      (held) =>
        sharedSecret !== undefined &&
        invitationIdOf(sharedSecret) === held.invitation,
    );
    if (pair !== undefined) return pair;
    if (!workingFolderExchangeFilesPresent(this.dataRoot))
      throw new WorkingFolderFilesRefusedError("absent");
    throw new WorkingFolderFilesRefusedError(
      "present",
      this.heldPairMatches(this.workingFolderPair),
    );
  }

  /**
   * Write the allowed relays a run over the console's pair commits into the
   * pair's `alcove.yaml` ({@link editOwnSettings}), removing the list where
   * the intent states none, so the run uses the list its review showed, and
   * record the bytes the file then holds as the pair's latest. A file already
   * stating that list is left as it is.
   *
   * @throws {WorkingFolderFilesRefusedError} `present` where the file is not
   *   the bytes the pair's latest run left.
   * @throws {JobIntentUncomposableError} stating why the edit was refused.
   */
  private async setPairAllowedRelays(
    pair: WorkingFolderPair,
    allowedRelays: ReadonlyArray<string> | undefined,
  ): Promise<void> {
    const result = await this.editPair(pair, () => ({
      settings: { allowedRelays: allowedRelays ?? null },
    }));
    if (result.kind === "refused")
      throw new JobIntentUncomposableError(result.reason);
  }

  /**
   * Write this request's choices into the `alcove.yaml` an acceptance wrote
   * ({@link acceptedConfigurationEdit}), with the `changed` sftp connection of
   * a retry where there is one, so its run, a first one or a retry, uses what
   * the operator's screens show. On webrtc the
   * coordination server that file names is first held against
   * `signalingServer`. The files stay whatever fails here, for the next create
   * to run over.
   *
   * @returns what the edit warns of.
   * @throws {SignalingServerChangedError} when the file names another server
   *   or relay than the console holds.
   * @throws {WorkingFolderFilesRefusedError} `present` where the file is not
   *   the bytes the pair's latest run left.
   * @throws {AcceptanceChoicesRefusedError} stating why the edit was refused.
   */
  private async saveAcceptanceChoices(
    pair: WorkingFolderPair,
    accepted: ExchangeSpec,
    intent: JobAcceptanceIntent,
    choices: OwnSettingsEdit,
    signalingServer: AuthoredSignalingServer | undefined,
    changedServer: JobSftpServerEntry | undefined,
  ): Promise<ReadonlyArray<string>> {
    const { connection } = accepted;
    if (
      signalingServer !== undefined &&
      (connection.channel !== "webrtc" ||
        !namesSignalingServer(
          {
            host: connection.server.host,
            ...(connection.server.port !== undefined
              ? { port: connection.server.port }
              : {}),
            path: connection.server.path ?? "/",
            ...(connection.invitationRelay !== undefined
              ? { relay: connection.invitationRelay }
              : {}),
          },
          signalingServer,
          "acceptor",
        ))
    )
      throw new SignalingServerChangedError();
    const before = pair.latest?.config;
    const result = await this.editPair(pair, () => ({
      ...acceptedConfigurationEdit(
        intent,
        choices,
        accepted,
        this.workingFolderConfiguration(),
      ),
      ...(changedServer !== undefined && pair.acceptedServer !== undefined
        ? { server: changedServerSettings(pair.acceptedServer, changedServer) }
        : {}),
    }));
    // A refused edit whose folder could not be flushed has written the file.
    if (
      changedServer !== undefined &&
      (result.kind === "set" || pair.latest?.config !== before)
    )
      pair.acceptedServer = changedServer;
    if (result.kind === "refused")
      throw new AcceptanceChoicesRefusedError(result.reason);
    return result.warnings;
  }

  /**
   * Edit the `alcove.yaml` of the console's pair, and record the bytes it then
   * holds as the pair's latest, after a refusal too: an edit whose folder
   * could not be flushed is refused with the new file in place.
   *
   * @throws {WorkingFolderFilesRefusedError} `present` where the file is not
   *   the bytes the pair's latest run left.
   */
  private async editPair(
    pair: WorkingFolderPair,
    compose: () => OwnSettingsEdit,
  ): Promise<OwnSettingsEditResult> {
    const { latest, keyStored } = pair;
    if (latest === undefined)
      throw new Error("a run reached the console's pair with no content held");
    if (
      workingFolderExchangeFileDigests(this.dataRoot, keyStored)?.config !==
      latest.config
    )
      throw new WorkingFolderFilesRefusedError("present");
    const edit = compose();
    if (!changesAnything(edit)) return { kind: "set", warnings: [] };
    const result = await editOwnSettings(
      workingFolderExchangeFilePaths(this.dataRoot).configPath,
      edit,
    );
    const edited = workingFolderExchangeFileDigests(this.dataRoot, keyStored);
    if (edited === undefined)
      throw new Error("an edit of alcove.yaml left no exchange files");
    pair.latest = { ...latest, config: edited.config };
    return result;
  }

  /** The working folder's `alcove.yaml`, loaded. */
  private workingFolderConfiguration(): ExchangeSpec {
    return composedFromIntent(() =>
      workingFolderExchangeSpec(
        this.dataRoot,
        "the accepted exchange configuration",
      ),
    );
  }

  /** The connection the console holds for an acceptance on `intent`'s
   * channel, which {@link createJob} resolved before claiming the slot. */
  private acceptedConnection(
    intent: JobAcceptanceIntent,
    signalingServer: AuthoredSignalingServer | undefined,
    serverEntry: JobSftpServerEntry | undefined,
  ): AcceptedConnection {
    if (intent.channel === "webrtc" && signalingServer !== undefined)
      return { channel: "webrtc", signalingServer };
    if (intent.channel === "sftp" && serverEntry !== undefined)
      return { channel: "sftp", serverEntry };
    if (intent.channel === "filedrop" && this.jobRendezvousDir !== undefined)
      return {
        channel: "filedrop",
        rendezvousPath: this.jobRendezvousDir,
        ...(this.jobRendezvousOutboundDir !== undefined
          ? { outboundRendezvousPath: this.jobRendezvousOutboundDir }
          : {}),
      };
    throw new Error("an acceptance reached its files without its connection");
  }

  /**
   * Accept an invitation as an operator does on the command line: run
   * `alcove accept --consent-to-terms --no-run` over it, which decodes and
   * checks the invitation and writes the working folder's `alcove.yaml` and
   * `.alcove.key`: on sftp and filedrop with the connection the console holds
   * as the URL and flags of the online form, whatever the invitation names,
   * and on webrtc from the invitation's endpoint. The files it wrote stay
   * whatever happens next, as they do on the command line, and the console
   * holds them as its pair, which a retry runs over
   * ({@link saveAcceptanceChoices}).
   *
   * Where either file is already in the working folder, the command runs
   * over the folder as it is, as it does on the command line: it takes the
   * invitation into a kept `alcove.yaml`, which keeps its connection and
   * settings, so the console edits nothing there and no server is compared,
   * or refuses. `filesKept` names the files that were there.
   *
   * @throws {AcceptanceRefusedError} when `alcove accept` exited non-zero.
   * @throws {JobIntentUncomposableError} when the library refuses the
   * configuration
   *   written, or the authored SFTP server has no `sftp://` URL form, which is
   *   checked before `alcove accept` runs.
   */
  private async acceptIntoWorkingFolder(
    intent: JobAcceptanceIntent,
    connection: AcceptedConnection,
    inputPath: string,
  ): Promise<{
    pair: WorkingFolderPair;
    filesKept: ReadonlyArray<WorkingFolderExchangeFileName>;
  }> {
    const connectionArgv = acceptedConnectionArgv(connection);
    const held = this.heldInvitations.get(intent.invitationReference);
    if (held === undefined) throw new InvitationNotHeldError();
    return this.runStoppableChild(async (stop) => {
      const invitationDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "alcove-accept-"),
      );
      try {
        const invitationPath = path.join(invitationDir, "invitation");
        createOwnerOnlyFile(invitationPath, held.invitationText);
        const paths = workingFolderExchangeFilePaths(this.dataRoot);
        const kept = workingFolderExchangeFilesLeft(this.dataRoot);
        const result = await runAcceptChild({
          ...this.workingFolderChild(stop),
          configPath: paths.configPath,
          keyPath: paths.keyPath,
          invitationPath,
          inputPath,
          ...(intent.identity !== undefined
            ? { identity: intent.identity }
            : {}),
          ...(intent.csvDelimiter !== undefined
            ? { csvDelimiter: intent.csvDelimiter }
            : {}),
          ...(intent.deduplicate !== undefined
            ? { deduplicate: intent.deduplicate }
            : {}),
          connectionArgv,
        });
        const pair = this.acceptedPair(
          result,
          held.invitationId,
          kept,
          connection,
        );
        this.workingFolderPair = pair;
        return { pair, filesKept: kept };
      } finally {
        fs.rmSync(invitationDir, { recursive: true, force: true });
      }
    });
  }

  /** The pair an accept child that exited 0 left, as the CLI wrote it, `kept`
   * naming the files that were in the working folder before it ran. Where a
   * kept `alcove.yaml` names a `key_store`, the CLI saved the secret there and
   * wrote no key file, and its exit alone says the take succeeded. */
  private acceptedPair(
    result: AcceptChildResult,
    invitationId: string,
    kept: ReadonlyArray<WorkingFolderExchangeFileName>,
    connection: AcceptedConnection,
  ): WorkingFolderPair {
    if (result.kind === "refused")
      throw new AcceptanceRefusedError(
        refusalCliMessage(ACCEPTANCE_REFUSED_MESSAGE, result.stderrTail),
        kept,
      );
    if (result.kind === "failed")
      throw new Error("alcove accept did not complete");
    const overKeptFiles = kept.length > 0;
    const keyStored =
      overKeptFiles &&
      mountedConfigurationAsWritten(this.dataRoot)?.spec.keyStore !== undefined;
    const secret = keyStored
      ? undefined
      : workingFolderKeySecret(this.dataRoot);
    const latest = workingFolderExchangeFileDigests(this.dataRoot, keyStored);
    if ((!keyStored && secret === undefined) || latest === undefined)
      throw new Error("alcove accept left no key file");
    return {
      minted: false,
      invitation: secret === undefined ? undefined : invitationIdOf(secret),
      acceptedInvitation: invitationId,
      ...(overKeptFiles
        ? { overKeptFiles }
        : {
            accepted: this.workingFolderConfiguration(),
            ...(connection.channel === "sftp"
              ? { acceptedServer: connection.serverEntry }
              : {}),
          }),
      keyStored,
      latest,
    };
  }

  /** `error`, a failed mint's, once the files it wrote are removed, or naming
   * those the removal left. A file `kept` names was there before the child ran
   * and is never removed. */
  private withWrittenFilesRemoved(
    error: unknown,
    kept: ReadonlyArray<WorkingFolderExchangeFileName>,
  ): unknown {
    try {
      removeWorkingFolderExchangeFiles(
        this.dataRoot,
        [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key].filter(
          (name) => !kept.includes(name),
        ),
      );
      return error;
    } catch (cleanupError) {
      log.warn(
        "Could not remove alcove.yaml and .alcove.key from the working folder after alcove invite created no invitation:",
        sanitizeErrorForDisplay(cleanupError),
      );
      return withFilesLeft(
        error,
        workingFolderExchangeFilesLeft(this.dataRoot).filter(
          (name) => !kept.includes(name),
        ),
      );
    }
  }

  /**
   * Mint an invitation as an operator does on the command line: compose the
   * run's `alcove.yaml` into the working folder, then run an offline `alcove
   * invite` over it, which generates the secret, writes `.alcove.key` beside
   * it, and prints the token. The console builds neither the token nor the
   * key. The pair is then held by its secret's digest, which a run stating
   * the token's secret, and each retry, runs over.
   *
   * Refused while an exchange holds the slot or another request holds the
   * working folder's files ({@link workingFolderFilesHolder}). Where either
   * file is already there, the mint runs over the folder as it is, as on the
   * command line: an `alcove.yaml` there is not written over, so
   * `alcove invite` takes its terms from it, and a `.alcove.key` there makes
   * it refuse. A child that exits non-zero, or whose token and key disagree,
   * leaves the working folder as it was, unless the removal of what the mint
   * wrote fails, which the error thrown names. The minted invitation names
   * the files that were already there, `filesKept`, and over a kept
   * `alcove.yaml` whether that file turns the lockless rendezvous on, which
   * the partner's accept kit states and the token does not.
   *
   * @throws {InvitationRefusedError} when `alcove invite` exited non-zero.
   * @throws {KeptConfigurationRefusedError} when a kept `alcove.yaml` could not
   *   be read.
   * @throws {InvitationFilesLeftError} when any other failure left files the
   *   console could not remove.
   */
  async mintInvitation(
    request: JobInvitationRequest,
  ): Promise<MintedConsoleInvitation> {
    this.refuseAfterShutdown();
    if (this.slot !== null) throw new ExchangeBusyError(this.slotId()!);
    this.refuseWhileWorkingFolderFilesHeld();
    const identityPath = resolveSigningIdentityPath({
      dataRoot: this.dataRoot,
      secretsDir: this.jobSecretsDir,
      location: request.signing?.identityLocation,
    });
    const pastedCredentialPaths =
      request.channel === "sftp"
        ? this.authoredResources.authoredMaterializedCredentialPaths
        : [];
    const inputPath = this.resolveWorkInputPath(request.inputFile);
    const { lifetimeSeconds } = request;
    const endHold = this.authoredResources.holdWhileNamed(
      pastedCredentialPaths,
    );
    try {
      return await this.mintOverConfiguration(
        () => this.mintedConfiguration(request, identityPath),
        request.channel,
        inputPath,
        lifetimeSeconds,
      );
    } finally {
      endHold();
    }
  }

  /** Write the `alcove.yaml` `compose` gives where none is there and run
   * `alcove invite` over the working folder's, removing what the mint wrote
   * where no invitation results. `composedChannel` is the channel `compose`
   * writes. Over a kept `alcove.yaml` nothing is composed, so the request's
   * channel, connection and settings are not checked: the channel is the
   * file's ({@link keptConfigurationFacts}), and a kept shared-folder file is
   * refused where no shared folder is mounted. A file already there is never
   * removed. */
  private mintOverConfiguration(
    compose: () => string,
    composedChannel: JobInvitationRequest["channel"],
    inputPath: string,
    lifetimeSeconds: number,
  ): Promise<MintedConsoleInvitation> {
    return this.runSingleFlight("invite", async (stop) => {
      const kept = workingFolderExchangeFilesLeft(this.dataRoot);
      const configWritten =
        !kept.includes(JOB_FILE_NAMES.config) &&
        createWorkingFolderConfiguration(this.dataRoot, compose());
      if (!configWritten && !kept.includes(JOB_FILE_NAMES.config))
        kept.push(JOB_FILE_NAMES.config);
      const facts = configWritten ? undefined : this.keptConfigurationFacts();
      // createJob refuses a kept shared-folder file's run where this console
      // has no usable shared folder, so its invitation is refused too.
      if (facts?.channel === "filedrop") this.sharedFolderMounted();
      const folderNames =
        (facts?.channel ?? composedChannel) === "filedrop"
          ? this.invitationFolderNames()
          : undefined;
      try {
        const { token } = await this.runInviteOverConfiguration(
          inputPath,
          lifetimeSeconds,
          stop,
          folderNames,
          facts,
        );
        return {
          token,
          filesKept: [...kept],
          ...(facts !== undefined
            ? { locklessRendezvous: facts.locklessRendezvous }
            : {}),
        };
      } catch (error) {
        const keptError =
          error instanceof InvitationRefusedError
            ? new InvitationRefusedError(error.cliMessage, [], kept)
            : error;
        throw this.withWrittenFilesRemoved(keptError, kept);
      }
    });
  }

  /**
   * What the `alcove.yaml` a mint runs over says of that mint.
   *
   * @throws {KeptConfigurationRefusedError} when it cannot be read.
   */
  private keptConfigurationFacts(): KeptConfigurationFacts {
    let kept: ConfigAsWritten | null;
    try {
      kept = mountedConfigurationAsWritten(this.dataRoot);
    } catch (error) {
      if (error instanceof ConfigurationLoadRefusedError)
        throw new KeptConfigurationRefusedError(error.message);
      throw error;
    }
    if (kept === null) throw new Error("the kept alcove.yaml is gone");
    const { connection, keyStore } = kept.spec;
    return {
      channel: connection.channel,
      locklessRendezvous:
        connection.channel !== "webrtc" &&
        connection.options?.locklessRendezvous === true,
      namesKeyStore: keyStore !== undefined,
    };
  }

  /**
   * The `alcove.yaml` a mint writes, composed from the request: a webrtc one
   * dials the coordination server the
   * console holds and the page showed; an sftp one names the connection the
   * console holds; a filedrop one names the console's mounted shared folder.
   */
  private mintedConfiguration(
    request: JobInvitationRequest,
    identityPath: string,
  ): string {
    const { linkageTerms } = request;
    if (linkageTerms === undefined)
      throw new OpenedConfigurationNotRunnableError();
    if (request.channel === "webrtc") {
      const authored = this.authoredResources.authoredSignalingServer;
      if (authored === undefined) throw new SignalingServerUnavailableError();
      if (
        request.signalingServer === undefined ||
        !namesSignalingServer(request.signalingServer, authored, "inviter")
      )
        throw new SignalingServerChangedError();
      const intent: JobWebrtcExchangeIntent & { side: "inviter" } = {
        mode: "exchange",
        ...request,
        linkageTerms,
      };
      return composedFromIntent(() =>
        composeWebrtcConfigDocument(intent, authored, identityPath),
      );
    }
    if (request.channel === "sftp") {
      const intent = { mode: "exchange" as const, ...request, linkageTerms };
      const serverEntry = this.authoredResources.authoredSftpServer;
      if (serverEntry === undefined) throw new SftpUnavailableError();
      // Every run of the invitation uses the credential this alcove.yaml
      // names, whatever connection the console holds by then.
      this.refuseConsoleOwnedCredential(
        serverEntry,
        this.dataRoot,
        identityPath,
      );
      return composedFromIntent(() =>
        composeSftpConfigDocument(intent, serverEntry, identityPath),
      );
    }
    const rendezvousDir = this.sharedFolderForRun(
      request.options?.retainFiles === true,
    );
    const intent = { mode: "exchange" as const, ...request, linkageTerms };
    return composedFromIntent(() =>
      composeConfigDocument(
        intent,
        rendezvousDir,
        this.jobRendezvousOutboundDir,
        identityPath,
      ),
    );
  }

  /**
   * Refuse a create or a mint whose connection names one of the console's own
   * files as a credential, each reference judged from `referenceBase`.
   *
   * @throws {JobSftpCredentialConsoleOwnedError} where one is.
   */
  private refuseConsoleOwnedCredential(
    credentials: Partial<Record<CredentialFileField, string>>,
    referenceBase: string,
    identityPath: string,
  ): void {
    if (
      consoleOwnedCredentialField(
        credentials,
        referenceBase,
        { folder: this.dataRoot, secrets: this.jobSecretsDir },
        [identityPath, ...consoleSigningIdentityPaths(this.dataRoot)],
      ) !== undefined
    )
      throw new JobSftpCredentialConsoleOwnedError();
  }

  /**
   * The shared folder a filedrop run over the console's mount reads and
   * writes, the inbound one on a split-provisioned console.
   *
   * @throws {JobRendezvousUnavailableError} where none is mounted or the
   *   mounts are unusable.
   * @throws {JobRendezvousRetainRequiredError} on a split-provisioned console
   *   for a run without retain mode, which the schema refuses.
   */
  private sharedFolderForRun(retainFiles: boolean): string {
    const dir = this.sharedFolderMounted();
    if (this.jobRendezvousOutboundDir !== undefined && !retainFiles)
      throw new JobRendezvousRetainRequiredError();
    return dir;
  }

  /**
   * The console's mounted shared folder, the inbound one on a
   * split-provisioned console.
   *
   * @throws {JobRendezvousUnavailableError} where none is mounted or the
   *   mounts are unusable.
   */
  private sharedFolderMounted(): string {
    const dir = this.jobRendezvousDir;
    if (dir === undefined || this.jobRendezvousProblem !== undefined)
      throw new JobRendezvousUnavailableError();
    return dir;
  }

  /** The console's names for its shared folders that are single folder
   * names, for `alcove invite` to give them in the invitation; a mount with
   * none is named by the CLI's own rule. */
  private invitationFolderNames(): {
    folderName?: string;
    outboundFolderName?: string;
  } {
    const { folderName, outboundFolderName } = this.jobRendezvousFolderNames;
    return {
      ...(folderName !== undefined && isBareFolderName(folderName)
        ? { folderName }
        : {}),
      ...(outboundFolderName !== undefined &&
      this.jobRendezvousOutboundDir !== undefined &&
      isBareFolderName(outboundFolderName)
        ? { outboundFolderName }
        : {}),
    };
  }

  /** Run `alcove invite` over the working folder's `alcove.yaml`, check the
   * token it printed against the key it wrote, and hold the pair. `keptFacts`
   * is given where that file was kept rather than written by this mint. */
  private async runInviteOverConfiguration(
    inputPath: string,
    lifetimeSeconds: number,
    stop: CapturedChildStop,
    folderNames:
      { folderName?: string; outboundFolderName?: string } | undefined,
    keptFacts: KeptConfigurationFacts | undefined,
  ): Promise<{ token: string }> {
    const paths = workingFolderExchangeFilePaths(this.dataRoot);
    const result = await runInviteChild({
      ...this.workingFolderChild(stop),
      configPath: paths.configPath,
      keyPath: paths.keyPath,
      lifetimeSeconds,
      inputPath,
      ...(folderNames !== undefined ? { folderNames } : {}),
    });
    if (result.kind === "refused")
      throw new InvitationRefusedError(
        refusalCliMessage(INVITATION_REFUSED_MESSAGE, result.stderrTail),
      );
    if (result.kind === "failed")
      throw new Error("alcove invite did not complete");
    // Over a kept alcove.yaml naming a key_store the CLI saved the secret
    // there and wrote no key file, so only its token states the secret.
    const keyStored = keptFacts?.namesKeyStore === true;
    const decoded = await decodeInvitation(result.token);
    const secret = keyStored
      ? decoded.sharedSecret
      : workingFolderKeySecret(this.dataRoot);
    const written = workingFolderExchangeFileDigests(this.dataRoot, keyStored);
    if (
      secret === undefined ||
      decoded.sharedSecret !== secret ||
      written === undefined
    )
      throw new Error("alcove invite's token and key file disagree");
    this.workingFolderPair = {
      minted: true,
      invitation: invitationIdOf(secret),
      ...(keptFacts !== undefined ? { overKeptFiles: true } : {}),
      keyStored,
      latest: written,
    };
    return { token: result.token };
  }

  /**
   * The single-flight child holding the working folder's `alcove.yaml` and
   * `.alcove.key`, if one runs. While one does, every other request that
   * would read or write either file is refused before it touches them: a
   * child reads the file before it writes it, so a write landing between
   * the two is replaced, or replaces the child's. A run holds them through
   * the exchange slot, which each request checks on its own terms.
   */
  private workingFolderFilesHolder():
    WorkingFolderSingleFlightKind | undefined {
    return WORKING_FOLDER_SINGLE_FLIGHTS.find((kind) =>
      this.singleFlightsRunning.has(kind),
    );
  }

  /** Refuse a create or a mint while a child holds the working folder's
   * files ({@link workingFolderFilesHolder}), each with its busy error. */
  private refuseWhileWorkingFolderFilesHeld(): void {
    const holder = this.workingFolderFilesHolder();
    if (holder !== undefined)
      throw WORKING_FOLDER_FLIGHT_REFUSALS[holder].busyError();
  }

  /**
   * Resolve an `inputFile` reference to the mounted path the CLI reads in place,
   * before any filesystem work. An unset directory, or a name the input listing
   * does not offer ({@link listedJobInputFilePath}) -- a console- or
   * exchange-written file, a referenced credential, or no regular file -- is
   * {@link JobInputNotFoundError}, mapped by the route to a 400.
   */
  private resolveWorkInputPath(inputFile: JobInputFileReference): string {
    if (this.jobInputDir === undefined) throw new JobInputNotFoundError();
    return listedJobInputFilePath(
      this.jobInputDir,
      inputFile.name,
      this.authoredResources.referencedCredentialPaths(),
      this.dataRoot,
    );
  }

  /** The path of the input folder's file `name` when the input listing
   * offers it ({@link listedJobInputFilePath}), else undefined. */
  private resolveListedInputPath(name: string): string | undefined {
    try {
      return this.resolveWorkInputPath({ name });
    } catch (error) {
      if (error instanceof JobInputNotFoundError) return undefined;
      throw error;
    }
  }

  /**
   * {@link AuthoredResources.authorSftpServer}
   *
   * @throws {ConsoleShuttingDownError} after {@link shutdown}.
   */
  authorSftpServer(rawBody: unknown): SftpConnectionProjection {
    this.refuseAfterShutdown();
    return this.authoredResources.authorSftpServer(rawBody);
  }

  /**
   * {@link AuthoredResources.authorSignalingServer}
   *
   * @throws {ConsoleShuttingDownError} after {@link shutdown}, one begun while
   *   the address was being read included.
   */
  async authorSignalingServer(
    rawBody: unknown,
  ): Promise<SignalingServerProjection> {
    this.refuseAfterShutdown();
    const projection = await this.authoredResources
      .authorSignalingServer(rawBody)
      .catch((error: unknown) => {
        this.refuseAfterShutdown();
        throw error;
      });
    this.refuseAfterShutdown();
    return projection;
  }

  /** {@link AuthoredResources.clearAuthoredSignalingServer} */
  clearAuthoredSignalingServer(): void {
    this.refuseAfterShutdown();
    this.authoredResources.clearAuthoredSignalingServer();
  }

  /** {@link AuthoredResources.signalingServerProjection} */
  signalingServerProjection(): SignalingServerProjection | null {
    this.refuseAfterShutdown();
    return this.authoredResources.signalingServerProjection();
  }

  /** {@link AuthoredResources.clearAuthoredSftpServer} */
  clearAuthoredSftpServer(): void {
    this.refuseAfterShutdown();
    this.authoredResources.clearAuthoredSftpServer();
  }

  /**
   * {@link AuthoredResources.supplyServerCredential}. Refused while a save of
   * `alcove.yaml` runs: the credential was chosen for the server the page
   * showed, and the save may write another.
   *
   * @throws {ConsoleShuttingDownError} after {@link shutdown}.
   * @throws {JobApiConfigError} during a save, and for a refused credential.
   */
  supplyServerCredential(rawBody: unknown): {
    supplied: Array<string>;
    warnings: Array<string>;
  } {
    this.refuseAfterShutdown();
    if (this.workingFolderFilesHolder() === "configSave")
      throw new JobApiConfigError(SUPPLIED_CREDENTIAL_DURING_SAVE_MESSAGE);
    return this.authoredResources.supplyServerCredential(rawBody);
  }

  /** {@link AuthoredResources.clearSuppliedServerCredentials} */
  clearSuppliedServerCredentials(): void {
    this.refuseAfterShutdown();
    this.authoredResources.clearSuppliedServerCredentials();
  }

  /** {@link AuthoredResources.pastedCredentialPlace} */
  pastedCredentialPlace(): ReturnType<
    AuthoredResources["pastedCredentialPlace"]
  > {
    return this.authoredResources.pastedCredentialPlace();
  }

  /** {@link AuthoredResources.referencedCredentialPaths} */
  referencedCredentialPaths(): Set<string> {
    this.refuseAfterShutdown();
    return this.authoredResources.referencedCredentialPaths();
  }

  /** {@link AuthoredResources.sftpProjection} */
  sftpProjection(): SftpConnectionProjection | null {
    this.refuseAfterShutdown();
    return this.authoredResources.sftpProjection();
  }

  /**
   * Read the host-key fingerprint an SFTP server at `host[:port]` presents,
   * by spawning the CLI's `doctor host-key` subcommand. Stateless: touches no
   * authored connection and records nothing -- the console offers the
   * observation beside the paste field for comparison, never trusting it.
   * Single-flight ({@link runSingleFlight}): a concurrent probe is
   * {@link SftpProbeBusyError} (a 409).
   */
  async probeSftpHostKey(args: {
    host: string;
    port?: number;
  }): Promise<SftpProbeResult> {
    this.refuseAfterShutdown();
    if (this.singleFlightsRunning.has("hostKeyProbe"))
      throw new SftpProbeBusyError();
    return this.runSingleFlight("hostKeyProbe", (stop) =>
      probeSftpHostKey({
        host: args.host,
        ...(args.port !== undefined ? { port: args.port } : {}),
        binaryPath: this.binaryPath,
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop,
      }),
    );
  }

  /**
   * Claim `kind`, run its child through {@link runStoppableChild}, and release
   * the claim once the child settles. The claim is taken before this method's
   * first await, so a caller whose last pre-check is followed by this call
   * with no await between cannot let a second request of the same kind pass.
   */
  private async runSingleFlight<TResult>(
    kind: SingleFlightKind,
    start: (stop: CapturedChildStop) => Promise<TResult>,
  ): Promise<TResult> {
    if (this.singleFlightsRunning.has(kind))
      throw new Error(`a ${kind} child is already running`);
    this.singleFlightsRunning.add(kind);
    try {
      return await this.runStoppableChild(start);
    } finally {
      this.singleFlightsRunning.delete(kind);
    }
  }

  /**
   * Run one captured CLI child's driver, handing it the stop {@link shutdown}
   * aborts, and hold it in {@link capturedChildren} until the driver settles,
   * so shutdown waits on the child's exit. A driver that returns without
   * spawning settles at once and does not delay shutdown.
   */
  private async runStoppableChild<TResult>(
    start: (stop: CapturedChildStop) => Promise<TResult>,
  ): Promise<TResult> {
    const stop = new AbortController();
    const run = start({
      signal: stop.signal,
      sigkillGraceMs: this.cancelSigkillGraceMs,
    });
    const child = {
      stop,
      settled: run.then(
        () => undefined,
        () => undefined,
      ),
    };
    this.capturedChildren.add(child);
    try {
      return await run;
    } finally {
      this.capturedChildren.delete(child);
    }
  }

  /** What a stoppable CLI child run in the working folder is launched with. */
  private workingFolderChild(stop: CapturedChildStop): {
    binaryPath: string;
    cwd: string;
    childEnv?: NodeJS.ProcessEnv;
    stop: CapturedChildStop;
  } {
    return {
      binaryPath: this.binaryPath,
      cwd: this.dataRoot,
      ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
      stop,
    };
  }

  /**
   * What a relay check of the working folder's `alcove.yaml` and `.alcove.key`
   * would contact, or why there is nothing to check ({@link relayCheckOffer}).
   * Reads the folder and contacts nothing.
   */
  relayCheckOffer(): RelayCheckOffer {
    this.refuseAfterShutdown();
    return relayCheckOffer(this.dataRoot);
  }

  /**
   * Run the CLI's `relay check` over the working folder's pair, when the
   * `alcove.yaml` there is the one `configurationDigest` names
   * ({@link relayCheckOffer}). `exchange-running` while the slot holds an
   * exchange whose child has not exited, so the check never reads a pair a
   * run is rotating. One check at a time ({@link runSingleFlight}): a
   * concurrent check is {@link RelayCheckBusyError} (a 409).
   */
  async checkRelay(args: {
    configurationDigest: string;
  }): Promise<
    | RelayCheckResult
    | { kind: "exchange-running" }
    | { kind: "configuration-changed" }
    | Extract<RelayCheckOffer, { kind: "unavailable" }>
  > {
    this.refuseAfterShutdown();
    if (this.singleFlightsRunning.has("relayCheck"))
      throw new RelayCheckBusyError();
    if (this.exchangeRunning()) return { kind: "exchange-running" };
    const offer = relayCheckOffer(this.dataRoot);
    if (offer.kind === "unavailable") return offer;
    if (offer.configurationDigest !== args.configurationDigest)
      return { kind: "configuration-changed" };
    return this.runSingleFlight("relayCheck", (stop) =>
      runRelayCheck({
        dataRoot: this.dataRoot,
        binaryPath: this.binaryPath,
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop,
      }),
    );
  }

  /**
   * Run `alcove record verify` over the files `request` names in the working
   * folder, and its `inputFile` in the input folder ({@link runVerifyChild}).
   * `file-not-in-folder`, with the field holding it, when a path names no
   * regular file there or the input listing does not offer the `inputFile`
   * ({@link listedJobInputFilePath}), and `folder-unreadable` when the
   * working folder does not resolve; no child runs for either. `busy` while
   * another verify child
   * runs ({@link runSingleFlight}). It reads only, so it runs beside an
   * exchange. Aborting `requestSignal` stops the child as a shutdown does,
   * so a closed tab releases the claim.
   */
  async verifyReceipt(
    request: JobVerifyRequest,
    requestSignal?: AbortSignal,
  ): Promise<
    | VerifyChildResult
    | { kind: "file-not-in-folder"; field: VerifyFileField }
    | { kind: "folder-unreadable" }
    | { kind: "busy" }
  > {
    this.refuseAfterShutdown();
    if (this.singleFlightsRunning.has("verifyReceipt")) return { kind: "busy" };
    const resolved = resolveVerifyFiles(this.dataRoot, request.files);
    if (resolved.kind !== "resolved") return resolved;
    const { files } = resolved;
    if (request.inputFile !== undefined) {
      const inputPath = this.resolveListedInputPath(request.inputFile.name);
      if (inputPath === undefined)
        return { kind: "file-not-in-folder", field: "input" };
      files.input = inputPath;
    }
    return this.runSingleFlight("verifyReceipt", (shutdownStop) => {
      const stop = withRequestSignal(shutdownStop, requestSignal);
      return runVerifyChild({
        ...this.workingFolderChild(stop),
        files,
        partnerFingerprints: request.partnerFingerprints ?? [],
        ...(request.csvDelimiter !== undefined
          ? { csvDelimiter: request.csvDelimiter }
          : {}),
      });
    });
  }

  /**
   * The public facts of the signing key at the console's default location
   * ({@link defaultSigningIdentity}), for `GET /api/jobs/signing/fingerprint`,
   * read with `alcove signing fingerprint` ({@link readSigningKey}). It makes
   * no key and changes no file, so it runs beside an exchange and any other
   * child.
   *
   * @throws {ConsoleShuttingDownError} after {@link shutdown}, one that
   *   stopped the child included.
   */
  async readDefaultSigningKey(): Promise<SigningKeyRead> {
    this.refuseAfterShutdown();
    const { path: identityPath } = defaultSigningIdentity(this.dataRoot);
    const read = await this.runStoppableChild((stop) =>
      readSigningKey({
        binaryPath: this.binaryPath,
        identityPath,
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop,
      }),
    );
    this.refuseAfterShutdown();
    return read;
  }

  /**
   * Create-or-reuse this party's signing identity and return its
   * fingerprint, by spawning the CLI's `signing fingerprint` subcommand
   * against the identity file.
   *
   * `identityLabel` is the operator's `linkage_terms.identity`, bound into a
   * new identity and ignored (with the CLI's own warning) when one already
   * exists. The manager owns the path, so no request value is ever a path.
   *
   * Single-flight ({@link runSingleFlight}): a concurrent request is
   * {@link SigningFingerprintBusyError} (a 409) rather than a second child
   * racing the same file.
   *
   * Creating the identity is answered `sharedFolder` or
   * `openExchange` -- no child runs -- where the key would be written into a
   * folder shared with a partner ({@link sharedFolderRefusal}).
   * `sharedFolders` states that the request is for a shared-folder exchange,
   * and whose folders it uses.
   *
   * `identityLocation` is a file the operator picked or `alcove.yaml` names, or
   * absent for the console's default. Creation happens at the DEFAULT only: any
   * other is read, with no name to bind a new key to
   * ({@link readSigningKeyAt}), so nothing there is answered `absent` rather
   * than minted.
   *
   * @throws {SigningIdentityLocationError} when `identityLocation` does not
   *   resolve ({@link resolveSigningIdentityPath}).
   */
  async resolveSigningFingerprint(args: {
    identityLabel: string;
    identityLocation?: JobSigningIdentityLocation;
    sharedFolders?: JobSharedFolders;
  }): Promise<SigningFingerprintResult> {
    this.refuseAfterShutdown();
    if (this.singleFlightsRunning.has("signingFingerprint"))
      throw new SigningFingerprintBusyError();
    const { identityLocation } = args;
    const identityPath = resolveSigningIdentityPath({
      dataRoot: this.dataRoot,
      secretsDir: this.jobSecretsDir,
      location: identityLocation,
    });
    const child = {
      binaryPath: this.binaryPath,
      identityPath,
      ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
    };
    if (identityLocation !== undefined)
      return this.runSingleFlight("signingFingerprint", (stop) =>
        readSigningKeyAt({ ...child, stop }),
      );
    if (!signingIdentityExists(identityPath)) {
      const refusal = this.sharedFolderRefusal(
        identityPath,
        args.sharedFolders,
      );
      if (refusal !== undefined) return { kind: refusal };
    }
    const ownerOnlyFolder = ownerOnlySigningFolder(this.dataRoot);
    return this.runSingleFlight("signingFingerprint", (stop) =>
      runSigningFingerprint({
        ...child,
        dataRoot: this.dataRoot,
        identityLabel: args.identityLabel,
        ...(ownerOnlyFolder !== undefined ? { ownerOnlyFolder } : {}),
        stop,
      }),
    );
  }

  private startJobInWorkdir({
    intent,
    id,
    workdir,
    serverEntry,
    credential,
    mountedInputPath,
    mountedKeyPath,
    inPlace,
    workingFolderPair,
    sharedFolders,
    settingsWarnings,
  }: RunPlan): JobRecord {
    // An exchange runs over the working folder's files; a zero-setup run has
    // neither. The workdir holds the input (when inline) and the run's own
    // artifacts.
    const exchangeFiles =
      intent.mode !== "zeroSetup"
        ? workingFolderExchangeFilePaths(this.dataRoot)
        : null;
    if (
      exchangeFiles !== null &&
      inPlace === undefined &&
      workingFolderPair === undefined
    )
      throw new Error("an exchange reached its run with no alcove.yaml to run");

    const inputPath = this.writeJobInput(intent, workdir, mountedInputPath);
    const logPath =
      intent.diagnosticRun === true
        ? workdirArtifactPath(workdir, JOB_FILE_NAMES.log)
        : null;
    // A run of the opened file, or over a pair the CLI took into kept files,
    // runs that file's settings, which the intent's need not match.
    const fileDocument =
      workingFolderPair?.overKeptFiles === true
        ? workingFolderExchangeSpec(
            this.dataRoot,
            "the working folder's exchange configuration",
          )
        : inPlace?.document;
    // Only a certificate-mode exchange writes one. A zero-setup run has no
    // configuration, so no signing block, and never signs.
    const receiptRequested =
      fileDocument !== undefined
        ? fileDocument.signing?.mode === "certificate"
        : intent.mode !== "zeroSetup" && intent.signing?.mode === "certificate";
    const partnerFingerprintPinnedAtCreation =
      fileDocument?.signing?.partnerFingerprint !== undefined;
    const handoff = buildJobHandoff(intent, serverEntry, {
      credentialPasted: credential.pastedPaths.length > 0,
      credentialKept: this.authoredResources.keptPastedCredentials(
        credential.pastedPaths,
      ),
      filedropSplit: this.jobRendezvousOutboundDir !== undefined,
      credentials: credential.fields,
      ...(fileDocument !== undefined ? { document: fileDocument } : {}),
      ...(intent.mode === "zeroSetup" && startedByNativeLauncher()
        ? {
            localConnectionArgs: this.zeroSetupConnectionArgs(
              intent,
              serverEntry &&
                withCredentialPlaceholders(
                  serverEntry,
                  credential.authoredPastedFiles,
                  this.authoredResources.unkeptPastedCredentials(
                    credential.pastedPaths,
                  ),
                ),
            ),
          }
        : {}),
    });

    const record: JobRecord = {
      id,
      workdir,
      runStamp: null,
      runStampResolved: false,
      logPath,
      receiptRequested,
      partnerFingerprintPinnedAtCreation,
      exchangeFiles,
      workingFolderPair: workingFolderPair ?? null,
      status: "running",
      events: [],
      lastEventId: 0,
      terminalEmitted: false,
      transportTeardownOverran: false,
      terminal: null,
      handle: null,
      listeners: new Set(),
      cancelRequested: false,
      secondSignalCanWait: false,
      cancelTimers: [],
      handoff,
      openedConfiguration:
        inPlace !== undefined ? { keyStoreNamed: inPlace.namesKeyStore } : null,
      termsProposalBasis:
        mountedKeyPath !== undefined && inPlace !== undefined
          ? { keyPath: mountedKeyPath, openedSource: inPlace.source }
          : null,
      termsProposal: "none",
      termsProposalDigest: null,
      partnerCertificateRefusal: null,
    };
    this.slot = {
      phase: "active",
      record,
      deleted: false,
      channel: intent.channel,
      sharedFolders: this.syncedFolders(
        sharedFolders,
        workingFolderPair?.overKeptFiles === true,
      ),
    };

    // One value for the preflight's recovery copy and for what the child is told
    // to do, so the notice cannot send the operator to a control this very launch
    // already has.
    const sweepExchangeFiles = intent.sweepExchangeFiles === true;

    // Each leg preflights independently and names itself, so a split pair's
    // two folders raise their own notices rather than one set the operator
    // cannot attribute to a folder. A file run in place is checked over the
    // folders and options it names.
    if (sharedFolders !== undefined)
      for (const [dir, leg] of sharedFolders.legs)
        for (const message of rendezvousStartupWarnings(
          dir,
          leg,
          this.jobInputDir,
          this.dataRoot,
          workdir,
          sweepExchangeFiles,
          sharedFolders.retainFiles,
          sharedFolders.peerId,
        ))
          this.appendEvent(
            record,
            buildSynthesizedWarningEvent("relayRendezvousPreflight", message),
          );
    for (const message of settingsWarnings)
      this.appendEvent(
        record,
        buildSynthesizedWarningEvent("relaySettingsEdit", message),
      );

    const handlers: CliDriverHandlers = {
      onEvent: (event) => this.appendEvent(record, event),
      onDegraded: (source, message) =>
        this.appendEvent(
          record,
          buildSynthesizedWarningEvent(source, message, { degraded: true }),
        ),
      onTerminal: (state, diagnostics) =>
        this.reconcileTerminal(record, state, diagnostics),
    };

    this.refuseAfterShutdown();
    record.handle = this.spawnForMode(intent, {
      exchangeFiles,
      serverEntry,
      inputPath,
      workdir,
      // The operator's own file runs from the working folder, as `alcove
      // exchange` run there does, so a relative path it names resolves there;
      // the run's files still go to the job's folder, its output folder.
      ...(inPlace !== undefined ? { cwd: this.dataRoot } : {}),
      credentialArgs: credential.args,
      eventStream: intent.eventStream ?? true,
      runControls: {
        sweepExchangeFiles,
        logFilePath: logPath ?? undefined,
      },
      handlers,
    });

    return record;
  }

  /**
   * Spawn the CLI for the intent's mode: an exchange run driven by the
   * working folder's config and key files, or a zero-setup run driven by the
   * literal positional `$0` form (URL plus, for sftp, `--server-*` flags), with
   * no `--config-file`, no `--key-file`, and never `--save`. The zero-setup
   * connection argv is built here from the server-side resources, so a missing
   * one is a caller bug reported as a hard error, not a silent fallback.
   */
  private spawnForMode(
    intent: JobCreateIntent,
    args: {
      exchangeFiles: ExchangeFilePaths | null;
      serverEntry: JobSftpServerEntry | undefined;
      inputPath: string;
      workdir: string;
      cwd?: string;
      credentialArgs: Array<string>;
      eventStream: boolean;
      runControls: CliRunControls;
      handlers: CliDriverHandlers;
    },
  ): CliDriverHandle {
    const extraEnv = this.childEnv;
    if (intent.mode === "zeroSetup")
      return spawnZeroSetupJob({
        binaryPath: this.binaryPath,
        connectionArgs: this.zeroSetupConnectionArgs(intent, args.serverEntry),
        optionArgs: zeroSetupOptionsArgv(intent.options),
        inputPath: args.inputPath,
        workdir: args.workdir,
        eventStream: args.eventStream,
        runControls: args.runControls,
        ...(intent.identity !== undefined ? { identity: intent.identity } : {}),
        ...(intent.linkageStrategy !== undefined
          ? { linkageStrategy: intent.linkageStrategy }
          : {}),
        ...(intent.deduplicate !== undefined
          ? { deduplicate: intent.deduplicate }
          : {}),
        ...(intent.csvDelimiter !== undefined
          ? { csvDelimiter: intent.csvDelimiter }
          : {}),
        ...(intent.allowedBlankColumns !== undefined
          ? { allowedBlankColumns: intent.allowedBlankColumns }
          : {}),
        ...(extraEnv !== undefined ? { extraEnv } : {}),
        handlers: args.handlers,
      });

    if (args.exchangeFiles === null)
      throw new Error("exchange job reached spawn with no exchange files");
    return spawnExchangeJob({
      binaryPath: this.binaryPath,
      configPath: args.exchangeFiles.configPath,
      keyPath: args.exchangeFiles.keyPath,
      inputPath: args.inputPath,
      workdir: args.workdir,
      ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
      credentialArgs: args.credentialArgs,
      eventStream: args.eventStream,
      runControls: args.runControls,
      ...(extraEnv !== undefined ? { extraEnv } : {}),
      handlers: args.handlers,
    });
  }

  /**
   * The connection portion of a zero-setup CLI argv for the intent's channel: the
   * `sftp://` URL and `--server-*` flags from the authored connection, or the
   * `file://` rendezvous locator. Each arm requires the resource `createJob`
   * already resolved, so a missing one is a caller bug reported as a hard error.
   */
  private zeroSetupConnectionArgs(
    intent: JobCreateIntent,
    serverEntry: JobSftpServerEntry | undefined,
  ): Array<string> {
    if (intent.channel === "sftp") {
      if (serverEntry === undefined)
        throw new Error("sftp zero-setup job reached spawn without a server");
      return zeroSetupSftpArgv(serverEntry);
    }
    if (this.jobRendezvousDir === undefined)
      throw new Error(
        "filedrop zero-setup job reached spawn without a shared folder",
      );
    return zeroSetupFiledropArgv(
      this.jobRendezvousDir,
      this.jobRendezvousOutboundDir,
    );
  }

  /**
   * Resolve the path the CLI reads its input from. A `mountedInputPath` points the
   * CLI at the operator-mounted file in place (nothing is copied into the workdir);
   * otherwise the inline `inputCsv` content is written to the fixed workdir name.
   */
  private writeJobInput(
    intent: JobCreateIntent,
    workdir: string,
    mountedInputPath: string | undefined,
  ): string {
    if (mountedInputPath !== undefined) return mountedInputPath;
    if (intent.inputCsv !== undefined)
      return writeJobFile(workdir, JOB_FILE_NAMES.input, intent.inputCsv);
    // The exactly-one-of intent schema guarantees one input source; refuse a
    // caller that bypassed it rather than spawning the CLI on an empty input.
    throw new Error("job intent has neither inputCsv nor inputFile");
  }

  /** Which of the two exchange files are in the working folder, for `GET
   * /api/jobs/config/values`. */
  workingFolderFilesKept(): Array<WorkingFolderExchangeFileName> {
    this.refuseAfterShutdown();
    return workingFolderExchangeFilesLeft(this.dataRoot);
  }

  /**
   * Every setting of the `alcove.yaml` in the working folder, for `GET
   * /api/jobs/config/values`, as `alcove config show` lists them, or undefined
   * where the name holds nothing. A credential's value is never in it.
   *
   * @throws {ConfigurationLoadRefusedError} when the file cannot be read.
   */
  workingFolderSettings(): Array<ConfigShowSetting> | undefined {
    this.refuseAfterShutdown();
    const configuration = mountedConfigurationAsWritten(this.dataRoot);
    return configuration === null ? undefined : configSettings(configuration);
  }

  /**
   * What `alcove check --json` finds in the working folder's `alcove.yaml`,
   * for `GET /api/jobs/config/check` ({@link runCheckChild}), or `absent`
   * where the name holds nothing. It reads only, so it runs beside an
   * exchange and any other child. `requestSignal` stops it too, with the
   * request nobody waits for.
   *
   * @throws {ConsoleShuttingDownError} after {@link shutdown}, one that
   *   stopped the child included.
   */
  async checkWorkingFolderConfiguration(
    requestSignal?: AbortSignal,
  ): Promise<{ kind: "absent" } | JsonLineChildResult<CheckOutput>> {
    this.refuseAfterShutdown();
    if (
      !workingFolderExchangeFilesLeft(this.dataRoot).includes(
        JOB_FILE_NAMES.config,
      )
    )
      return { kind: "absent" };
    const { configPath, keyPath } = workingFolderExchangeFilePaths(
      this.dataRoot,
    );
    const result = await this.runStoppableChild((stop) =>
      runCheckChild({
        ...this.workingFolderChild(withRequestSignal(stop, requestSignal)),
        configPath,
        keyPath,
      }),
    );
    this.refuseAfterShutdown();
    return result;
  }

  /**
   * Open the configuration mounted in the working folder for `GET
   * /api/jobs/config`, keeping it as opened for the run that follows. The
   * answer names the credentials held for its unreadable fields
   * ({@link supplyServerCredential}).
   *
   * @throws {ConfigurationLoadRefusedError} when the file is not a
   *   configuration the console can open; nothing is then kept as opened.
   * @throws {ConsoleShuttingDownError} after {@link shutdown}.
   */
  openMountedConfiguration(): LoadedConfigurationResponse {
    this.refuseAfterShutdown();
    return this.openAndKeepConfiguration();
  }

  /** {@link openMountedConfiguration}, for the reopen after a write that a
   * shutdown begun during it waits for. */
  private openAndKeepConfiguration(): LoadedConfigurationResponse {
    this.openedConfiguration = undefined;
    const { response, opened } = openMountedConfiguration(
      this.dataRoot,
      this.jobSecretsDir,
    );
    this.openedConfiguration = opened;
    // The file may have been edited outside the console since the last open.
    this.authoredResources.dropCredentialsForAnotherServer(
      mountedInPlaceConfiguration(this.dataRoot, "sftp")?.serverIdentity,
    );
    const supplied = this.authoredResources
      .suppliedCredentialSettings()
      .filter((setting) => response.unreadableCredentials?.includes(setting));
    return supplied.length > 0
      ? { ...response, suppliedCredentials: supplied }
      : response;
  }

  /**
   * Write the steps' edits into an opened webrtc configuration's file by
   * editing it as {@link saveOpenedConfigurationSettings} does for sftp and
   * filedrop, with its refusals: the terms, metadata, and cleaning where the
   * hand-back states terms, and each own setting the hand-back states
   * otherwise than the file ({@link handBackSettings}). A signed save of a
   * file that names no identity file, or the hand-off's placeholder, also
   * writes the path `signing.identityLocation` resolves to, which is refused
   * over the placeholder where no identity loads from it. The partner's pin
   * is written only where `otherSettings` names `signing.partner_fingerprint`.
   *
   * @throws {ConsoleShuttingDownError} after {@link shutdown}.
   * @throws {SigningIdentityLocationError} when that location does not resolve
   *   in the secrets mount.
   */
  async handBackOpenedConfiguration(
    handBack: JobConfigurationHandBack,
  ): Promise<ConfigurationSettingsSaveResult> {
    return this.saveOpenedConfiguration((document) => {
      if (isJobChannel(document.connection.channel))
        return { kind: "refused", message: HAND_BACK_CHANNEL_MESSAGE };
      const { linkageTerms, metadata, standardization } = handBack;
      return {
        kind: "edit",
        edit: {
          settings: handBackSettings(handBack, document),
          ...(linkageTerms !== undefined
            ? {
                terms: {
                  linkageTerms,
                  metadata: metadata ?? null,
                  standardization: standardization ?? null,
                },
              }
            : {}),
          ...(handBack.signing.mode === "certificate" &&
          inPlaceSigningIdentityFile(document) === undefined
            ? {
                identityFile: resolveSigningIdentityPath({
                  dataRoot: this.dataRoot,
                  secretsDir: this.jobSecretsDir,
                  location: handBack.signing.identityLocation,
                }),
              }
            : {}),
          ...(handBack.otherSettings !== undefined
            ? { otherSettings: handBack.otherSettings }
            : {}),
          ...(handBack.relay !== undefined
            ? { relay: handBackRelay(handBack.relay, document) }
            : {}),
        },
      };
    });
  }

  /**
   * Write the own-side settings the steps changed into the opened
   * configuration's file ({@link editOwnSettings}), one save at a time, with
   * the terms, metadata, and cleaning where `save` states the terms, as
   * {@link handBackOpenedConfiguration} writes them. Refused, with nothing
   * written, while an exchange occupies the slot or a terms apply, a mint or a
   * terms update runs, where the file is not the bytes this console opened
   * or last saved, and where it is not an sftp or filedrop configuration.
   * After a write, the configuration is opened again from the new bytes, so a
   * later run composes from what the file now states; an open that refuses
   * them still answers `saved`, with the refusal. A save leaving an sftp file
   * signing in `certificate` mode with no identity file, which a run in place
   * signs with, also writes the path `identityLocation` resolves to, as
   * {@link handBackOpenedConfiguration} does. A change to an sftp file's
   * connection is part of the same edit ({@link openedServerEdit}); a pasted
   * credential's file is deleted once `alcove.yaml` does not name it
   * ({@link AuthoredResources.releasePastedCredentials}).
   *
   * @throws {ConsoleShuttingDownError} after {@link shutdown}.
   * @throws {SigningIdentityLocationError} when that location does not resolve
   *   in the secrets mount.
   * @throws {JobApiConfigError} for a credential that cannot be used.
   */
  async saveOpenedConfigurationSettings(
    save: JobConfigurationSettingsSave,
  ): Promise<ConfigurationSettingsSaveResult> {
    const {
      linkageTerms,
      metadata,
      standardization,
      identityLocation,
      server,
      otherSettings,
      ...settings
    } = save;
    const terms =
      linkageTerms === undefined
        ? undefined
        : {
            linkageTerms,
            metadata: metadata ?? null,
            standardization: standardization ?? null,
          };
    let serverEdit: OpenedServerEdit | undefined;
    let endHold = this.authoredResources.holdWhileNamed([]);
    const compose = (document: ExchangeSpec): OpenedConfigurationSave => {
      const { connection } = document;
      if (!isJobChannel(connection.channel))
        return { kind: "refused", message: SETTINGS_SAVE_CHANNEL_MESSAGE };
      if (server !== undefined) {
        if (connection.channel !== "sftp")
          return { kind: "refused", message: CONNECTION_SAVE_CHANNEL_MESSAGE };
        serverEdit = openedServerEdit(
          connection.server,
          server,
          this.authoredResources.credentialPlaces(),
        );
        endHold = this.authoredResources.holdWhileNamed(
          serverEdit.materializedPaths,
        );
      }
      const signingMode =
        settings.signingMode === undefined
          ? document.signing?.mode
          : settings.signingMode;
      return {
        kind: "edit",
        edit: {
          settings,
          ...(serverEdit !== undefined ? { server: serverEdit.server } : {}),
          ...(terms !== undefined ? { terms } : {}),
          ...(otherSettings !== undefined ? { otherSettings } : {}),
          ...(runsInPlaceHere(document) &&
          signingMode === "certificate" &&
          inPlaceSigningIdentityFile(document) === undefined
            ? {
                identityFile: resolveSigningIdentityPath({
                  dataRoot: this.dataRoot,
                  secretsDir: this.jobSecretsDir,
                  location: identityLocation,
                }),
              }
            : {}),
        },
      };
    };
    try {
      const result = await this.saveOpenedConfiguration(compose);
      return result.kind === "saved" && serverEdit !== undefined
        ? {
            ...result,
            warnings: [...serverEdit.warnings, ...result.warnings],
          }
        : result;
    } finally {
      endHold();
    }
  }

  /**
   * One save of the opened configuration ({@link editOwnSettings}), with what
   * `compose` asks of the opened document, once nothing else holds the file
   * and the file is still the bytes this console opened or last saved, checked
   * again as the edit reads it.
   */
  private async saveOpenedConfiguration(
    compose: (document: ExchangeSpec) => OpenedConfigurationSave,
  ): Promise<ConfigurationSettingsSaveResult> {
    this.refuseAfterShutdown();
    const holder = this.workingFolderFilesHolder();
    if (holder === "configSave")
      return WORKING_FOLDER_FLIGHT_REFUSALS.configSave.saveRefusal;
    // A run in the slot may read the file, so none may see it change
    // mid-run.
    if (this.exchangeRunning())
      return { kind: "refused", message: EXCHANGE_RUNNING_SAVE_MESSAGE };
    if (holder !== undefined)
      return WORKING_FOLDER_FLIGHT_REFUSALS[holder].saveRefusal;
    const opened = this.openedConfiguration;
    const changedSinceOpened: ConfigurationSettingsSaveResult = {
      kind: "refused",
      message: CONFIGURATION_CHANGED_SINCE_OPENED_MESSAGE,
      reason: CONFIGURATION_CHANGED_SAVE_REFUSAL,
    };
    if (
      opened === undefined ||
      !mountedConfigurationUnchanged(this.dataRoot, opened.source)
    )
      return changedSinceOpened;
    const save = compose(
      opened.document ?? mountedConfigurationDocument(opened.source),
    );
    if (save.kind === "refused") return save;
    if (!changesAnything(save.edit)) return { kind: "unchanged" };
    const configPath = resolveWorkdirFile(this.dataRoot, JOB_FILE_NAMES.config);
    if (configPath === null) return changedSinceOpened;
    return this.runSingleFlight("configSave", async () => {
      const openedFile = { changedDuringEdit: false };
      const result = await editOwnSettings(configPath, save.edit, () => {
        if (mountedConfigurationUnchanged(this.dataRoot, opened.source)) return;
        openedFile.changedDuringEdit = true;
        throw new Error("alcove.yaml changed since it was opened");
      });
      if (openedFile.changedDuringEdit) return changedSinceOpened;
      if (result.kind === "refused")
        return { kind: "edit-refused", detail: result.reason };
      if (mountedConfigurationUnchanged(this.dataRoot, opened.source))
        return { kind: "unchanged" };
      const { warnings } = result;
      // Before the reopen, whose answer lists the credentials still held, and
      // which may refuse the file.
      this.authoredResources.dropReplacedServerCredentials(
        save.edit.server ?? {},
      );
      this.authoredResources.dropCredentialsForAnotherServer(
        result.serverIdentity,
      );
      let connection: SavedSftpConnection | undefined;
      let reopened: LoadedConfigurationResponse;
      try {
        reopened = this.openAndKeepConfiguration();
        if (save.edit.server !== undefined)
          connection = savedSftpConnection(reopened);
      } catch (error) {
        if (error instanceof ConfigurationLoadRefusedError)
          return { kind: "saved", warnings, reopenRefusal: error.message };
        throw error;
      }
      return {
        kind: "saved",
        warnings,
        ...(connection !== undefined ? { connection } : {}),
        ...(save.edit.otherSettings !== undefined ||
        save.edit.relay !== undefined
          ? { reopened }
          : {}),
      };
    });
  }

  /**
   * The opened configuration and the working folder's file paths a terms
   * update is made, applied, or previewed with, or why none may run: a child
   * holds the files, a run is starting or its child has not exited, the file
   * is not the bytes this console opened or last saved, or a path does not
   * resolve.
   *
   * @throws {ConsoleShuttingDownError} after {@link shutdown}.
   */
  private openedPairForTermsUpdate():
    | {
        kind: "opened";
        opened: OpenedMountedConfiguration;
        configPath: string;
        keyPath: string;
      }
    | {
        kind: "busy" | "exchange-running" | "configuration-changed" | "failed";
      } {
    this.refuseAfterShutdown();
    if (this.workingFolderFilesHolder() !== undefined) return { kind: "busy" };
    if (this.exchangeRunning()) return { kind: "exchange-running" };
    const opened = this.openedConfiguration;
    if (
      opened === undefined ||
      !mountedConfigurationUnchanged(this.dataRoot, opened.source)
    )
      return { kind: "configuration-changed" };
    const configPath = resolveWorkdirFile(this.dataRoot, JOB_FILE_NAMES.config);
    const keyPath = resolveWorkdirFile(this.dataRoot, JOB_FILE_NAMES.key);
    if (configPath === null || keyPath === null) return { kind: "failed" };
    return { kind: "opened", opened, configPath, keyPath };
  }

  /**
   * Make a terms update from the opened configuration by running
   * `alcove terms update` on the working folder's `alcove.yaml` and
   * `.alcove.key` ({@link runTermsUpdateChild}), one request at a time. Nothing
   * runs while another request holds those files, while a run is starting or
   * its child has not exited, which may rotate the secret the update is made
   * under, or where the file is not the bytes this console opened or last
   * saved. Where a made update wrote the file (it fills or replaces
   * `linkage_terms.payload.send`), the configuration is opened again from
   * the new bytes, so a later save, apply or run is not refused as changed;
   * an open that refuses them leaves nothing opened, and the next of those
   * asks for the file to be opened again. The command saves a made update to
   * a new file in the working folder, which the answer names as the command
   * reported it; the console writes no file of its own.
   *
   * @throws {ConsoleShuttingDownError} after {@link shutdown}.
   */
  async makeTermsUpdate(): Promise<TermsUpdateMakeResult> {
    const gate = this.openedPairForTermsUpdate();
    if (gate.kind !== "opened") return gate;
    const { opened, configPath, keyPath } = gate;
    return this.runSingleFlight("termsUpdate", async (stop) => {
      const result = await runTermsUpdateChild({
        ...this.workingFolderChild(stop),
        configPath,
        keyPath,
      });
      if (result.kind === "made") this.reopenWhereWritten(opened.source);
      return result;
    });
  }

  /**
   * Apply the text of a terms update a preview listed, pasted or read from
   * a chosen file, to the opened configuration by running `alcove terms apply`
   * on the working folder's `alcove.yaml` and `.alcove.key`
   * ({@link runPastedTermsApply}), which reads, checks and applies it; the
   * console passes the text on unread. It runs as the run's proposal apply
   * does, under the same claim on those files ({@link applyTermsProposal}),
   * and nothing runs under the conditions {@link makeTermsUpdate} refuses.
   * Under that claim, the update is first checked again as
   * {@link previewTermsUpdate} checks it, and applied only where that check
   * prints the line whose digest the request sent: a file changed since the
   * preview answers `preview-changed` with the new list. An applied update
   * is opened again from the written file, as a made update is.
   *
   * @throws {ConsoleShuttingDownError} after {@link shutdown}.
   */
  async applyTermsUpdate({
    update,
    previewDigest,
  }: JobTermsApplyRequest): Promise<PastedTermsApplyResult> {
    const gate = this.openedPairForTermsUpdate();
    if (gate.kind !== "opened") return gate;
    const { opened, configPath, keyPath } = gate;
    return this.runSingleFlight("termsApply", async (stop) => {
      const childArgs = {
        ...this.workingFolderChild(stop),
        configPath,
        keyPath,
        update,
      };
      const checked = await runPastedTermsPreview(childArgs);
      this.refuseAfterShutdown();
      if (!mountedConfigurationUnchanged(this.dataRoot, opened.source))
        return { kind: "configuration-changed" };
      if (checked.kind !== "preview") return checked;
      if (checked.previewDigest !== previewDigest)
        return { ...checked, kind: "preview-changed", update };
      const result = await runPastedTermsApply(childArgs);
      if (result.kind === "applied") this.reopenWhereWritten(opened.source);
      return result;
    });
  }

  /**
   * What a terms update the operator pasted or chose would change in the
   * opened configuration, from `alcove terms apply --dry-run` on the working
   * folder's `alcove.yaml` and `.alcove.key` ({@link runPastedTermsPreview}),
   * which checks it as {@link applyTermsUpdate}'s child does and writes
   * nothing. A chosen file is read once ({@link readTermsUpdateFile}) and its
   * text checked as a paste is; a listed preview states the text it checked,
   * which an apply of it sends. It takes no claim on those files, so previews
   * run beside each other, but it is refused under the conditions that apply
   * is, a write to the files included, and a file changed while it ran makes
   * its answer `configuration-changed`. Aborting `requestSignal` stops the
   * child as a shutdown does.
   *
   * @throws {ConsoleShuttingDownError} after {@link shutdown}.
   */
  async previewTermsUpdate(
    source: TermsUpdateSource,
    requestSignal?: AbortSignal,
  ): Promise<PastedTermsPreviewResult> {
    const gate = this.openedPairForTermsUpdate();
    if (gate.kind !== "opened") return gate;
    const { opened, configPath, keyPath } = gate;
    const text =
      source.kind === "pasted"
        ? { kind: "text" as const, update: source.update }
        : readTermsUpdateFile(this.dataRoot, source.name);
    if (text.kind !== "text") return text;
    const { update } = text;
    const result = await this.runStoppableChild((shutdownStop) =>
      runPastedTermsPreview({
        ...this.workingFolderChild(
          withRequestSignal(shutdownStop, requestSignal),
        ),
        configPath,
        keyPath,
        update,
      }),
    );
    if (
      this.openedConfiguration !== opened ||
      !mountedConfigurationUnchanged(this.dataRoot, opened.source)
    )
      return { kind: "configuration-changed" };
    return result.kind === "preview" ? { ...result, update } : result;
  }

  /**
   * What `alcove accept --review-only` finds in an invitation the operator
   * pasted or chose at the top of the working folder
   * ({@link runInvitationReview}, {@link invitationReviewAnswer}). A chosen
   * file is read once, under {@link MAX_INVITATION_FILE_BYTES}, and its text
   * reviewed as a paste is. Where an `alcove.yaml` is in the working folder,
   * the CLI is given the folder's two exchange file paths and also states what
   * accepting would change in them. It takes no claim on the working folder's
   * files and writes none, so it runs beside a run or any other request. Aborting
   * `requestSignal` stops the child as a shutdown does.
   *
   * @throws {ConsoleShuttingDownError} after {@link shutdown}.
   */
  async reviewInvitation(
    source: InvitationReviewSource,
    requestSignal?: AbortSignal,
  ): Promise<InvitationReviewAnswer | { kind: WorkingFolderFileStatus }> {
    this.refuseAfterShutdown();
    const read =
      source.kind === "pasted"
        ? { kind: "text" as const, contents: source.invitation }
        : readWorkingFolderFileChoice(
            this.dataRoot,
            source.name,
            MAX_INVITATION_FILE_BYTES,
          );
    if (read.kind !== "text") return read;
    const text = read.contents;
    return this.reviewInvitationText(
      text,
      (reviewed) =>
        this.heldInvitations.hold({ invitationText: text, ...reviewed }),
      requestSignal,
    );
  }

  /** Review `text` over the working folder as it is, answering the reference
   * `hold` gives a reviewed text. */
  private async reviewInvitationText(
    text: string,
    hold: Parameters<typeof invitationReviewAnswer>[1],
    requestSignal: AbortSignal | undefined,
  ): Promise<InvitationReviewAnswer> {
    this.refuseAfterShutdown();
    const keptFiles = workingFolderExchangeFilesLeft(this.dataRoot).includes(
      JOB_FILE_NAMES.config,
    )
      ? workingFolderExchangeFilePaths(this.dataRoot)
      : undefined;
    const result = await this.runStoppableChild((shutdownStop) =>
      runInvitationReview({
        binaryPath: this.binaryPath,
        invitationText: text,
        ...(keptFiles !== undefined ? { keptFiles } : {}),
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop: withRequestSignal(shutdownStop, requestSignal),
      }),
    );
    // A reference held from here on would be one no later request can take.
    this.refuseAfterShutdown();
    return invitationReviewAnswer(result, hold);
  }

  /**
   * The invitation a review held under `invitationReference`, or `not-held`
   * where the console holds none under it. One reviewed over an `alcove.yaml`
   * kept in the working folder is reviewed again as {@link reviewInvitation}
   * does, so the answer states the folder as it is, and stays held under the
   * same reference whatever that review finds. Any other is answered as its
   * review was.
   *
   * @throws {ConsoleShuttingDownError} after {@link shutdown}.
   */
  async heldInvitation(
    invitationReference: string,
    requestSignal?: AbortSignal,
  ): Promise<InvitationReviewAnswer | { kind: "not-held" }> {
    this.refuseAfterShutdown();
    const held = this.heldInvitations.get(invitationReference);
    if (held === undefined) return { kind: "not-held" };
    if (held.keptConfiguration !== undefined) {
      const reviewed = await this.reviewInvitationText(
        held.invitationText,
        () => invitationReference,
        requestSignal,
      );
      // An exchange may have started from it while the review ran.
      return this.heldInvitations.get(invitationReference) === undefined
        ? { kind: "not-held" }
        : reviewed;
    }
    return {
      kind: "answer",
      answer: {
        status: "read",
        invitationReference,
        demoSiteLink: held.demoSiteLink,
        review: held.review,
        ...(held.refusedRuns !== undefined
          ? { refusedRuns: held.refusedRuns }
          : {}),
      } satisfies JobHeldInvitationResponse,
    };
  }

  /** Whether a run is starting, or the slot's run has a child that has not
   * exited: either may rotate the secret in the working folder's key file. */
  private exchangeRunning(): boolean {
    const running = this.activeSlotRecord();
    return (
      this.slot?.phase === "starting" ||
      (running !== null && running.terminal === null)
    );
  }

  /**
   * Open the configuration again where a child wrote it since `openedSource`
   * was read, so a later save, apply or run is not refused as changed. An
   * open that refuses the written file leaves nothing opened, and the next of
   * those asks for the file to be opened again.
   */
  private reopenWhereWritten(openedSource: string): void {
    if (mountedConfigurationUnchanged(this.dataRoot, openedSource)) return;
    try {
      this.openAndKeepConfiguration();
    } catch (error) {
      if (!(error instanceof ConfigurationLoadRefusedError)) throw error;
    }
  }

  /**
   * The active record when the slot holds one matching this id and it has not
   * been deleted, else undefined. A deleted (but not-yet-freed) slot shows
   * 404 here.
   */
  getJob(id: string): JobRecord | undefined {
    this.refuseAfterShutdown();
    const slot = this.slot;
    if (
      slot !== null &&
      slot.phase === "active" &&
      slot.record.id === id &&
      !slot.deleted
    )
      return slot.record;
    return undefined;
  }

  /** The uniform view for a job, or null when no live record matches the id. */
  getJobView(id: string): JobView | null {
    const record = this.getJob(id);
    return record !== undefined ? liveJobView(record) : null;
  }

  /**
   * What a job's folder holds, for the exchange the console holds or for a
   * folder a restart left behind under a valid id, or null when there is no such
   * folder. The slot's own id while it is starting or deleted is null too: its
   * folder belongs to a child that is not done with it. The leftover arm applies
   * the same containment and real-directory guards the disk-only DELETE does.
   */
  async describeJobFolder(id: string): Promise<JobFolderView | null> {
    const live = this.getJob(id) !== undefined;
    if (!live && this.slotId() === id) return null;
    const workdir = resolveWorkdir(this.dataRoot, id);
    if (workdir === null) return null;
    const exists = await workdirDirectoryExists(workdir);
    this.refuseAfterShutdown();
    if (!exists) return null;
    return { live, contents: readJobFolderContents(workdir) };
  }

  /**
   * The id of the exchange occupying the single slot, or null when free.
   * Occupied is exactly the states {@link ExchangeBusyError} refuses on -- a
   * starting or active exchange, including one deleted whose child is still
   * dying -- so `GET /api/jobs/slot` and the busy create disclose the same
   * occupant. Delegates to {@link slotId}, the same value `createJob` puts in
   * the busy error.
   */
  occupiedSlotId(): string | null {
    this.refuseAfterShutdown();
    return this.slotId();
  }

  /**
   * The recurring-run hand-off for a job, or null when no live record matches the
   * id (an unknown, deleted, or restart-forgotten job). Held on the record from
   * creation, so it is available across the run's whole lifetime -- the panel reads
   * it at completion, but the endpoint's 404 discipline keys on job existence, not
   * status.
   */
  getJobHandoff(id: string): JobHandoff | null {
    const record = this.getJob(id);
    return record !== undefined ? record.handoff : null;
  }

  /**
   * Append an event to a job's buffer with the next monotonic id, notify SSE
   * listeners, and enforce the cap. On overflow the job is failed with a
   * synthesized error terminal so a supervisor always sees a terminal event.
   * A {@link LATEST_ONLY_EVENT_TYPES} event first removes the buffered one of
   * its type, then appends under a new id: a reader past the old id still
   * receives the new one.
   */
  private appendEvent(record: JobRecord, event: RelayEvent): void {
    if (record.terminalEmitted) return;
    if (LATEST_ONLY_EVENT_TYPES.has(event.type))
      record.events = record.events.filter(
        (entry) => entry.event.type !== event.type,
      );
    if (record.events.length >= this.eventBufferCap) {
      this.failOnOverflow(record);
      return;
    }
    const entry: BufferedEvent = {
      id: ++record.lastEventId,
      at: new Date().toISOString(),
      event: relayedForConsole(record, event),
    };
    record.events.push(entry);
    this.notifyListeners(record, entry);
    if (
      event.type === "error" &&
      record.termsProposalBasis !== null &&
      statesWrittenTermsProposal(event)
    ) {
      record.termsProposal = "available";
      record.termsProposalDigest = termsProposalDigest(this.dataRoot);
    }
    if (
      event.type === "error" &&
      isErrorEventPartnerCertificate(event.partnerCertificate)
    )
      record.partnerCertificateRefusal = {
        pinned: event.partnerCertificate.pinned,
        presented: event.partnerCertificate.presented,
        trusted: false,
      };
    if (event.type === "result") {
      const stamp = stampOfResultPath(event.resultPath);
      if (stamp !== null) {
        record.runStamp = stamp;
        record.runStampResolved = true;
      }
    }
    if (event.type === "finishingRecord") this.putOffSecondSignal(record);
    if (event.type === "result" || event.type === "error")
      this.markTerminalEmitted(record, event.type);
  }

  /**
   * Apply the terms proposal a run of the opened configuration ended on to the
   * mounted configuration, by running the CLI's `alcove terms apply`
   * ({@link runTermsProposalApply}); the console writes nothing itself.
   *
   * `unavailable` where no live job has the id or its run wrote no proposal
   * this console can apply, or one was already applied; `busy` while a child
   * holds the working folder's files ({@link workingFolderFilesHolder}) or
   * the run's child has not exited; `configuration-changed`
   * where the mounted `alcove.yaml` is no longer the one the run was opened
   * from, so the change the operator was shown is not the one the file would
   * take on; `proposal-changed` where the proposal file is no longer the
   * bytes it held when the run's terminal event stated the change, or cannot
   * be read.
   */
  async applyTermsProposal(id: string): Promise<
    | TermsProposalApplyResult
    | {
        kind:
          "unavailable" | "busy" | "configuration-changed" | "proposal-changed";
      }
  > {
    this.refuseAfterShutdown();
    const record = this.getJob(id);
    const basis = record?.termsProposalBasis ?? null;
    if (
      record === undefined ||
      basis === null ||
      record.termsProposal !== "available"
    )
      return { kind: "unavailable" };
    if (
      this.workingFolderFilesHolder() !== undefined ||
      record.terminal === null
    )
      return { kind: "busy" };
    if (!mountedConfigurationUnchanged(this.dataRoot, basis.openedSource))
      return { kind: "configuration-changed" };
    if (
      record.termsProposalDigest === null ||
      termsProposalDigest(this.dataRoot) !== record.termsProposalDigest
    )
      return { kind: "proposal-changed" };
    // Marked applied inside the claim, so a request arriving after the release
    // finds the proposal already taken.
    return this.runSingleFlight("termsApply", async (stop) => {
      const result = await runTermsProposalApply({
        binaryPath: this.binaryPath,
        dataRoot: this.dataRoot,
        keyPath: basis.keyPath,
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop,
      });
      if (result.kind === "applied") record.termsProposal = "applied";
      return result;
    });
  }

  /**
   * Trust the partner certificate a run refused as other than the pin: write
   * the presented fingerprint as `signing.partner_fingerprint` in the working
   * folder's `alcove.yaml` ({@link editOwnSettings}). It is the one the run's
   * terminal event stated ({@link JobRecord.partnerCertificateRefusal}); a
   * request carries none.
   *
   * `unavailable` where no live job has the id or its run ended on no such
   * refusal; `busy` while a child holds the working folder's files or the
   * run's child has not exited; `pin-changed` where that `alcove.yaml` pins
   * neither the fingerprint the run was refused against nor the presented
   * one, or pins the refused one again after a trust, so a pin set since is
   * never replaced. Where it already pins the presented fingerprint, nothing
   * runs and the answer is that of a write. Every request reads the file. Once
   * trusted, the configuration is opened again where it was the opened one,
   * and a held pair takes the new bytes as its latest, so the next run of
   * either holds the presented fingerprint. A held pair whose file changed
   * since its run keeps its earlier latest, which refuses a retry over it: the
   * answer to its own run is then `trusted-file-changed`.
   */
  async trustPresentedPartnerCertificate(
    id: string,
  ): Promise<PartnerCertificateTrustResult> {
    this.refuseAfterShutdown();
    const record = this.getJob(id);
    const refusal = record?.partnerCertificateRefusal ?? null;
    if (record === undefined || refusal === null)
      return { kind: "unavailable" };
    if (
      this.workingFolderFilesHolder() !== undefined ||
      record.terminal === null
    )
      return { kind: "busy" };
    const configPath = resolveWorkdirFile(this.dataRoot, JOB_FILE_NAMES.config);
    if (configPath === null) return { kind: "failed" };
    const recorded = recordedPartnerFingerprint(configPath);
    const alreadyPinsPresented = recorded === refusal.presented;
    const pinnedAsRefused = recorded === refusal.pinned && !refusal.trusted;
    if (!pinnedAsRefused && !alreadyPinsPresented)
      return { kind: "pin-changed" };
    const opened = this.openedConfiguration;
    const openedCurrent =
      opened !== undefined &&
      mountedConfigurationUnchanged(this.dataRoot, opened.source);
    const pair = this.workingFolderPair;
    const keyStored = pair?.keyStored === true;
    const pairCurrent =
      pair?.latest !== undefined &&
      workingFolderExchangeFileDigests(this.dataRoot, keyStored)?.config ===
        pair.latest.config;
    const recordTrusted = (): PartnerCertificateTrustResult => {
      refusal.trusted = true;
      const written = workingFolderExchangeFileDigests(
        this.dataRoot,
        keyStored,
      );
      if (pairCurrent && pair.latest !== undefined && written !== undefined)
        pair.latest = { ...pair.latest, config: written.config };
      if (openedCurrent) this.reopenWhereWritten(opened.source);
      const ranOver = record.workingFolderPair;
      const retryRefused =
        ranOver !== null &&
        this.heldPairToRunOver((held) => held === ranOver) === undefined;
      return { kind: retryRefused ? "trusted-file-changed" : "trusted" };
    };
    if (alreadyPinsPresented) return recordTrusted();
    return this.runSingleFlight("configSave", async () => {
      const result = await editOwnSettings(configPath, {
        settings: { partnerFingerprint: refusal.presented },
      });
      return result.kind === "set"
        ? recordTrusted()
        : { kind: "refused", detail: result.reason };
    });
  }

  /**
   * Notify every SSE listener of one buffered entry, isolating each: a listener
   * whose enqueue throws (a controller in an unexpected state) is dropped rather
   * than allowed to propagate out of the fd-3 relay and break every other
   * subscriber's stream.
   */
  private notifyListeners(record: JobRecord, entry: BufferedEvent): void {
    for (const listener of record.listeners) {
      try {
        listener(entry);
      } catch {
        record.listeners.delete(listener);
      }
    }
  }

  /** Fail a job whose event buffer overflowed, appending a synthesized error. */
  private failOnOverflow(record: JobRecord): void {
    const entry: BufferedEvent = {
      id: ++record.lastEventId,
      at: new Date().toISOString(),
      event: {
        v: 1,
        type: "error",
        category: "exchange",
        message:
          "event stream exceeded the buffer cap; failing the job to avoid " +
          "dropping events",
      },
    };
    record.events.push(entry);
    this.notifyListeners(record, entry);
    this.markTerminalEmitted(record, "error");
    record.status = "failed";
    record.handle?.signal("SIGKILL");
  }

  /** Record that a terminal event has been buffered and close SSE streams. */
  private markTerminalEmitted(
    record: JobRecord,
    terminalType: "result" | "error",
  ): void {
    record.terminalEmitted = true;
    if (record.status === "running")
      record.status = terminalType === "result" ? "succeeded" : "failed";
  }

  /**
   * Reconcile the child's exit into the job's terminal state. An
   * already-emitted CLI terminal event stands; otherwise one is synthesized
   * to match the exit: cancelled -> a `cancelled`-flavored error, succeeded
   * -> a `result`, persistence loss -> a non-retryable `output`-category
   * error, an internal fault -> an `exchange`-category error marked
   * `internalFault`, which withholds its retry, anything else -> a stream-broke
   * `exchange`-category error.
   *
   * The exit decides the outcome, read as a cancelled run's where the operator
   * cancelled a run that had emitted no terminal event
   * ({@link exitAfterCancel}); the terminal event's type decides the
   * status the result route gates on. A persistence loss with the CLI's own
   * `result` terminal is therefore `succeeded` and serves its result, with
   * the loss named on `terminal.outcome`; with no terminal event at all the
   * status is `failed` and nothing is offered.
   *
   * A synthesized failure names what the CLI printed on stderr
   * ({@link diagnosedTerminal}): that terminal stands in for the diagnosis the
   * run never emitted, and the tail is the only account of it the console
   * holds. An interrupt takes none -- the operator asked for the exit -- and a
   * run that emitted its own terminal event is synthesized nothing at all, so
   * no diagnosis reaches the operator twice.
   *
   * Every run's report of protocol files left by an unfinished transport close
   * goes on {@link JobRecord.transportTeardownOverran}, for the status body to
   * hand a client: a run's own terminal has closed the event stream before the
   * report exists, and a synthesized terminal's cause link holds the run's own
   * error rather than the report where the run logged both.
   *
   * The only slot-release point besides the pre-spawn create failure: fires
   * on the child's `close`, so a killed child is confirmed dead before
   * {@link maybeFreeSlot} frees the slot for a successor.
   */
  private reconcileTerminal(
    record: JobRecord,
    exit: JobTerminalState,
    diagnostics: CliRunDiagnostics,
  ): void {
    const state =
      record.cancelRequested && !record.terminalEmitted
        ? exitAfterCancel(exit)
        : exit;
    record.terminal = state;
    if (record.workingFolderPair !== null) {
      record.workingFolderPair.latest = workingFolderExchangeFileDigests(
        this.dataRoot,
        record.workingFolderPair.keyStored,
      );
    }
    if (!record.runStampResolved) {
      record.runStamp = latestRunStampIn(record.workdir);
      record.runStampResolved = true;
    }
    this.clearCancelTimers(record);
    record.transportTeardownOverran = diagnostics.transportTeardownOverran;

    // An already-emitted terminal is authoritative: a job failed on buffer
    // overflow signals SIGKILL, and if the child's own clean exit is observed
    // before that kill lands, this exit outcome must not overwrite the failed
    // status the overflow already committed.
    if (!record.terminalEmitted) {
      if (state.outcome === "succeeded") record.status = "succeeded";
      else if (state.outcome === "cancelled") record.status = "cancelled";
      else record.status = "failed";

      if (state.outcome === "cancelled")
        this.synthesizeTerminal(record, {
          v: 1,
          type: "error",
          category: "exchange",
          message: `run cancelled (${cancelledExitLabel(state)})`,
          cancelled: true,
        });
      else if (state.outcome === "succeeded")
        this.synthesizeTerminal(record, {
          v: 1,
          type: "result",
          resultWritten: true,
        });
      else if (state.outcome === "completedWithPersistenceLoss")
        this.synthesizeTerminal(
          record,
          diagnosedTerminal(
            "output",
            "the run reported a lost local write and its event stream broke " +
              "before naming which one, so this console cannot confirm which " +
              "files reached disk; look in the folder it writes its exchange " +
              "files to",
            diagnostics.stderrTail,
          ),
        );
      else if (state.exitCode === INTERNAL_FAULT_EXIT_CODE)
        this.synthesizeTerminal(record, {
          ...diagnosedTerminal(
            "exchange",
            internalFaultStopMessage(
              record.logPath !== null && jobFileExists(record.logPath),
              diagnostics.stderrTail !== null,
            ),
            diagnostics.stderrTail,
          ),
          internalFault: true,
          recoveryHint: true,
        });
      else
        this.synthesizeTerminal(
          record,
          diagnosedTerminal(
            "exchange",
            "CLI exited without a terminal event; the event stream broke" +
              (state.exitCode !== null ? ` (exit ${state.exitCode})` : ""),
            diagnostics.stderrTail,
          ),
        );
    }

    this.maybeFreeSlot(record);
    this.shutdownWaits.get(record)?.resolveExited();
  }

  /**
   * Free the slot exactly when it is active for this record, the exchange
   * was deleted, and the child's exit has been observed
   * (`record.terminal !== null`, set only in {@link reconcileTerminal}).
   * Keyed on `terminal` rather than `terminalEmitted` (which the overflow
   * path sets while a SIGKILLed child may still be running): no path frees
   * the slot while a killed child might still touch the shared rendezvous or
   * remote directory.
   */
  private maybeFreeSlot(record: JobRecord): void {
    const slot = this.slot;
    if (
      slot !== null &&
      slot.phase === "active" &&
      slot.record === record &&
      slot.deleted &&
      record.terminal !== null
    )
      this.slot = null;
  }

  /** Append a synthesized terminal event and close the streams. */
  private synthesizeTerminal(record: JobRecord, event: RelayEvent): void {
    const entry: BufferedEvent = {
      id: ++record.lastEventId,
      at: new Date().toISOString(),
      event,
    };
    record.events.push(entry);
    this.notifyListeners(record, entry);
    this.markTerminalEmitted(
      record,
      event.type === "result" ? "result" : "error",
    );
  }

  /**
   * Register an SSE listener that receives every event with an id strictly
   * greater than `afterId` (the Last-Event-ID offset; 0 replays from the start).
   * Returns the buffered replay and an unsubscribe. When the job has already
   * emitted its terminal event, no live listener is registered -- the replay is
   * the complete history.
   */
  subscribe(
    record: JobRecord,
    afterId: number,
    onEntry: (entry: BufferedEvent) => void,
  ): { replay: Array<BufferedEvent>; unsubscribe: () => void } {
    const replay = record.events.filter((entry) => entry.id > afterId);
    if (record.terminalEmitted) return { replay, unsubscribe: () => undefined };
    record.listeners.add(onEntry);
    return {
      replay,
      unsubscribe: () => {
        record.listeners.delete(onEntry);
      },
    };
  }

  /**
   * Cancel a running job: SIGINT first, escalate to SIGTERM after a grace, then
   * SIGKILL as a last resort. The escalation timers are cleared when the child
   * exits, so a child that stops on SIGINT is never over-signaled. A child that
   * says it goes on to write its record is given longer
   * ({@link putOffSecondSignal}), unless it is cancelled again. A job already
   * terminal is a no-op.
   */
  cancelJob(record: JobRecord): void {
    this.refuseAfterShutdown();
    if (record.terminal !== null || record.handle === null) return;
    if (!record.handle.isRunning()) return;
    record.secondSignalCanWait = !record.cancelRequested;
    record.cancelRequested = true;
    record.handle.signal("SIGINT");
    this.escalateAfter(record, this.cancelSigtermGraceMs);
  }

  /**
   * Put off the signals that follow a cancel's SIGINT, for a child that said on
   * its event stream that it goes on to close its connection and write its
   * exchange record. Once for each run, and not where a further signal was sent.
   */
  private putOffSecondSignal(record: JobRecord): void {
    if (!record.secondSignalCanWait) return;
    record.secondSignalCanWait = false;
    this.clearCancelTimers(record);
    this.escalateAfter(record, this.stoppedRunRecordLimitMs);
  }

  /** Send the child SIGTERM after `sigtermGraceMs`, then SIGKILL after the
   * grace for that, while it is still running. */
  private escalateAfter(record: JobRecord, sigtermGraceMs: number): void {
    const toSigterm = setTimeout(() => {
      record.secondSignalCanWait = false;
      if (record.handle?.isRunning()) record.handle.signal("SIGTERM");
      const toSigkill = setTimeout(() => {
        if (record.handle?.isRunning()) record.handle.signal("SIGKILL");
      }, this.cancelSigkillGraceMs);
      record.cancelTimers.push(toSigkill);
      toSigkill.unref();
    }, sigtermGraceMs);
    record.cancelTimers.push(toSigterm);
    toSigterm.unref();
  }

  private clearCancelTimers(record: JobRecord): void {
    for (const timer of record.cancelTimers) clearTimeout(timer);
    record.cancelTimers = [];
  }

  /**
   * Delete a job: mark the slot deleted and remove the workdir on disk,
   * signaling a still-running child SIGKILL first. The slot is not freed
   * here when the child was still running -- a SIGKILL is asynchronous, so
   * the child may still be touching the rendezvous after this returns;
   * {@link reconcileTerminal} frees the slot on the child's `close`.
   *
   * When no live record matches the id, the disk-only arm removes a
   * restart-orphaned workdir named by a valid id, refusing the slot's own id
   * (a starting or already-deleted id whose directory a live or dying child
   * owns).
   */
  async deleteJob(id: string): Promise<boolean> {
    this.refuseAfterShutdown();
    const slot = this.slot;
    if (
      slot !== null &&
      slot.phase === "active" &&
      slot.record.id === id &&
      !slot.deleted
    ) {
      const record = slot.record;
      this.clearCancelTimers(record);
      if (record.handle?.isRunning()) record.handle.signal("SIGKILL");
      slot.deleted = true;
      const workdir = resolveWorkdir(this.dataRoot, id);
      if (workdir !== null) await removeWorkdir(workdir);
      this.maybeFreeSlot(record);
      return true;
    }
    return this.deleteOrphanWorkdir(id);
  }

  /**
   * Remove a restart-orphaned workdir named by a valid id: a disk-only
   * removal touching no in-memory state. Refuses the slot's own id (owned by
   * a live or still-dying child), then applies the containment check
   * ({@link resolveWorkdir}) and the real-directory guard
   * ({@link workdirDirectoryExists}, which lstats so a symlinked leaf is
   * refused rather than followed).
   */
  private async deleteOrphanWorkdir(id: string): Promise<boolean> {
    if (this.slotId() === id) return false;
    const workdir = resolveWorkdir(this.dataRoot, id);
    if (workdir === null) return false;
    if (!(await workdirDirectoryExists(workdir))) return false;
    await removeWorkdir(workdir);
    return true;
  }

  /** The id the slot currently holds, in either phase, or null when free. */
  private slotId(): string | null {
    if (this.slot === null) return null;
    return this.slot.phase === "starting" ? this.slot.id : this.slot.record.id;
  }

  /**
   * Shutdown hook: SIGTERM the running exchange child and every running
   * captured child, SIGKILL each still running after the SIGKILL grace, and
   * resolve once their exits have been observed, so the server exits only
   * after the CLI's own cleanup and no orphaned CLI outlives it. Resolves at
   * once when none is running. A repeated call while a child is stopping
   * signals nothing further. From the first call on, every spawn is refused
   * with {@link ConsoleShuttingDownError}, as is every method that answers from
   * or changes what the manager holds; an event stream already subscribed
   * still receives the stopped exchange's last event. Once the returned
   * promise resolves, the manager deletes no pasted credential.
   */
  shutdown(): Promise<void> {
    this.shuttingDown = true;
    const stopped = this.stopChildren();
    void stopped.then(() => {
      this.shutdownCompleted = true;
    });
    return stopped;
  }

  /** @throws {ConsoleShuttingDownError} after {@link shutdown}. */
  private refuseAfterShutdown(): void {
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
  }

  /** Signal every running child, and resolve once their exits are observed. */
  private stopChildren(): Promise<void> {
    const exchangeStopped = this.stopExchangeChild();
    if (this.capturedChildren.size === 0) return exchangeStopped;
    const settled = [...this.capturedChildren].map((child) => {
      child.stop.abort();
      return child.settled;
    });
    return Promise.all([exchangeStopped, ...settled]).then(() => undefined);
  }

  /**
   * The exchange half of {@link shutdown}: signal the slot's running child
   * and return the promise of its exit, the same promise on a repeated call.
   */
  private stopExchangeChild(): Promise<void> {
    const slot = this.slot;
    if (slot === null || slot.phase !== "active") return Promise.resolve();
    const record = slot.record;
    if (record.terminal !== null || record.handle === null)
      return Promise.resolve();
    const inProgress = this.shutdownWaits.get(record);
    if (inProgress !== undefined) return inProgress.exited;

    let resolveExited = (): void => undefined;
    const exited = new Promise<void>((resolve) => {
      resolveExited = resolve;
    });
    this.shutdownWaits.set(record, { exited, resolveExited });
    this.clearCancelTimers(record);
    record.secondSignalCanWait = false;
    record.handle.signal("SIGTERM");
    const toSigkill = setTimeout(() => {
      if (record.handle?.isRunning()) record.handle.signal("SIGKILL");
    }, this.cancelSigkillGraceMs);
    record.cancelTimers.push(toSigkill);
    toSigkill.unref();
    return exited;
  }
}

/** How a cancelled run's process ended, as its terminal event names it. */
function cancelledExitLabel(state: JobTerminalState): string {
  if (state.exitCode === 130) return "SIGINT";
  if (state.exitCode === 143) return "SIGTERM";
  return state.signal ?? `exit ${state.exitCode}`;
}

/**
 * The record pair's availability for a live record, offered all-or-nothing:
 * the run has settled, both the record and keys files exist, and the record
 * parses into a `createdAt`, an `outcome`, and the certificate-mismatch marker.
 *
 * Gated on the record's own existence rather than the run having succeeded:
 * a record is owed from the moment this party's payload crosses
 * (docs/spec/EXCHANGE_RECORD.md, When a record is owed), so a run that
 * disclosed and then terminated writes one too. Settling is read separately
 * because the CLI writes the pair near the end of a run, so a mid-run ask
 * could read a half-written state. Settled is the child's exit, not its
 * terminal event: a failing run reports its error before it exits.
 *
 * `recordOutcome` travels with the availability so a client can tell a
 * terminated record (no result file behind it) from a completed one, and
 * `recordCertificateMismatchObserved` beside it so a client can tell a run that
 * found the partner's certificate was not the pinned identity from one that
 * found no such thing. `RecordUnavailableReason` separates the console's definitive denial
 * from a record on disk this bundle cannot describe.
 */
function liveRecordAvailability(record: JobRecord):
  | { recordAvailable: false; recordUnavailableReason: RecordUnavailableReason }
  | {
      recordAvailable: true;
      recordCreatedAt: string;
      recordOutcome: ExchangeRecordOutcome;
      recordCertificateMismatchObserved: boolean;
    } {
  const withheld = (recordUnavailableReason: RecordUnavailableReason) => ({
    recordAvailable: false as const,
    recordUnavailableReason,
  });
  if (record.terminal === null) return withheld("not-settled");
  const artifacts = runArtifactsOf(record);
  if (artifacts === null || !jobFileExists(artifacts.record))
    return withheld("no-record");
  const summary = readRecordSummary(artifacts.record);
  if (summary === null || !jobFileExists(artifacts.keys))
    return withheld("undescribable-record");
  return {
    recordAvailable: true,
    recordCreatedAt: summary.createdAt,
    recordOutcome: summary.outcome,
    recordCertificateMismatchObserved: summary.certificateMismatchObserved,
  };
}

/**
 * Whether one of `sharedFolders` IS or HOLDS a directory the given signing
 * identity sits in ({@link signingIdentityDirectories}), positively
 * established. A folder INSIDE that directory and a folder beside it both hold
 * nothing of it. An unestablished hold -- an unreadable path component, or one
 * host directory bound in at two container paths outside the ancestor chain --
 * is false: a refusal, and a warning that a key may be with the partner, are
 * owed a positive finding.
 */
function sharedFoldersHoldIdentityDirectory(
  sharedFolders: ReadonlyArray<string>,
  identityPath: string,
): boolean {
  const verdict = rendezvousHoldsAnyDirectory(
    sharedFolders,
    signingIdentityDirectories(identityPath),
  );
  return verdict.holds && !verdict.uncertain;
}

/**
 * Whether `named` is the authored server: the same host, the same port once
 * an omitted one is read as the authored scheme's default, and the same path
 * once it ends in `/`, as the authored one does. A run also names the relay
 * it uses, or none where none is authored: an acceptor's the accepted
 * invitation's, and an inviter's the locator an invitation names for the
 * console's own ({@link ownRelayInvitationLocator}).
 */
function namesSignalingServer(
  named: NonNullable<JobWebrtcExchangeIntent["signalingServer"]>,
  authored: AuthoredSignalingServer,
  side: JobWebrtcExchangeIntent["side"],
): boolean {
  const defaultPort = authored.secure ? 443 : 80;
  const namedPath = named.path.endsWith("/") ? named.path : `${named.path}/`;
  return (
    named.host === authored.host &&
    (named.port ?? defaultPort) === (authored.port ?? defaultPort) &&
    namedPath === authored.path &&
    isDeepStrictEqual(
      named.relay,
      side === "acceptor"
        ? authored.invitationRelay
        : ownRelayInvitationLocator(authored.ownRelay),
    )
  );
}

/**
 * This run's artifact paths inside its workdir, or null while its stamp is not
 * known. The run is the one its `result` event named; a run whose event named
 * no result file is the latest whose artifacts the workdir holds once the child
 * has exited, read once in the exit handler and kept. Every path is
 * under that one stamp, so a workdir holding several runs' artifacts never
 * serves one run's result beside another's record.
 */
function runArtifactsOf(record: JobRecord): RunArtifactPaths | null {
  return record.runStamp === null
    ? null
    : runArtifactPaths(record.workdir, record.runStamp);
}

/**
 * The working folder's `alcove.yaml`, loaded as a run loads it: without the
 * shared secret or expiry it may state, which a run ignores. A refusal names
 * the file as `label`.
 */
function workingFolderExchangeSpec(
  dataRoot: string,
  label: string,
): ExchangeSpec {
  const document = parseSensitiveYaml(
    workingFolderConfigurationText(dataRoot),
    label,
  );
  takeInjectedAuth(document);
  return parseExchangeSpec(document);
}

/** Which `alcove.yaml` a run used. */
function runConfigurationOf(record: JobRecord): RunConfiguration {
  return {
    ...(record.openedConfiguration !== null
      ? { openedConfiguration: record.openedConfiguration }
      : {}),
    ...(record.workingFolderPair?.overKeptFiles === true
      ? { keptConfiguration: true as const }
      : {}),
    ...(record.workingFolderPair?.minted === false
      ? { acceptedInvitation: true as const }
      : {}),
    ...(record.exchangeFiles === null ? { quickExchange: true as const } : {}),
  };
}

/** The live view of an in-memory record, mirroring what the routes report. */
function liveJobView(record: JobRecord): JobView {
  const artifacts = runArtifactsOf(record);
  const receiptPath =
    record.receiptRequested && artifacts !== null ? artifacts.receipt : null;
  return {
    id: record.id,
    status: record.status,
    terminal: record.terminal,
    terminalEmitted: record.terminalEmitted,
    eventCount: record.events.length,
    resultAvailable: record.status === "succeeded",
    ...liveRecordAvailability(record),
    // Both answer from the log path set at creation from the intent, so what a
    // client is told about this run's log comes from what the console
    // launched rather than from anything the reading request holds.
    logRequested: record.logPath !== null,
    // Not gated on the run having finished: a diagnostic log's whole point is a
    // run that misbehaved, including one still stalled, so it is offered as soon
    // as the CLI has opened the file.
    logAvailable: record.logPath !== null && jobFileExists(record.logPath),
    // Answered from the receipt path set at creation from the intent, exactly as
    // the log pair above is: what a client is told about this run's receipt comes
    // from what the console launched.
    receiptRequested: record.receiptRequested,
    receiptAvailable: receiptPath !== null && jobFileExists(receiptPath),
    transportTeardownOverran: record.transportTeardownOverran,
    configuration: runConfigurationOf(record),
    outputPath: artifacts?.result ?? null,
    recordPath: artifacts?.record ?? null,
    keysPath: artifacts?.keys ?? null,
    logPath: record.logPath,
    receiptPath,
    resultFileName:
      artifacts !== null ? runArtifactNames(artifacts.stamp).result : null,
  };
}

/** The refusal of an acceptance in an SFTP directory with no `sftp://` URL
 * form. The inviter uses that directory, so another one would not meet. */
const ACCEPT_SFTP_DIRECTORY_REFUSAL =
  "connection.server: the console cannot accept an exchange in an SFTP " +
  "directory of / or one with a . or .. segment, which has no sftp:// URL " +
  "form. Ask your partner for an invitation that names another directory, " +
  "or accept this one with the command line's offline form, alcove accept " +
  "without a URL.";

/**
 * The connection's argv for `alcove accept` ({@link acceptConnectionArgv}).
 * An authored SFTP directory with no `sftp://` URL form is refused as
 * {@link ACCEPT_SFTP_DIRECTORY_REFUSAL}, and the library's refusal of the host
 * or port as the {@link JobIntentUncomposableError} naming that block.
 */
function acceptedConnectionArgv(connection: AcceptedConnection): Array<string> {
  if (connection.channel === "sftp") {
    const entry = connection.serverEntry;
    const urlPath = entry.inboundPath ?? entry.path;
    if (urlPath !== undefined && sftpUrlDirectoryFault(urlPath) !== undefined)
      throw new JobIntentUncomposableError(ACCEPT_SFTP_DIRECTORY_REFUSAL);
  }
  try {
    return acceptConnectionArgv(connection);
  } catch (error) {
    if (connection.channel === "sftp" && error instanceof Error)
      throw new JobIntentUncomposableError(
        `connection.server: ${error.message}`,
        { cause: error },
      );
    throw error;
  }
}
