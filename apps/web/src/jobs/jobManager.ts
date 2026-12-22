import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import os from "node:os";
import path from "node:path";

import { ZodError } from "zod";

import {
  INTERNAL_FAULT_EXIT_CODE,
  WARNING_EVENT_ML_DSA_87_NOT_CHECKED,
  isErrorEventPartnerCertificate,
  isWarningEventPartnerCertificateMove,
} from "@alcove/cli-contract";
import {
  MAX_ERROR_CAUSE_DEPTH,
  NestingDepthExceededError,
  NodeCountExceededError,
  decodeInvitation,
  errorWithPartnerCauseLinks,
  getLogger,
  isBareFolderName,
  normalizeCsvDelimiter,
  parseExchangeSpec,
  parseSensitiveYaml,
  sanitizeErrorForDisplay,
  sanitizeForDisplay,
  serializeExchangeDocument,
  sftpUrlDirectoryFault,
} from "@alcove/core";

import {
  ERROR_MESSAGE_CHAIN_FIELD,
  ERROR_NEXT_STEP_FIELD,
} from "@psi/relayErrorChain";

import {
  CONFIGURATION_CHANGED_SAVE_REFUSAL,
  JOB_FILE_NAMES,
  isAcceptanceIntent,
  isJobChannel,
  runsInPlace,
  withOpenedPartnerPin,
} from "@jobContract/intentSchemas";
import {
  CREDENTIAL_FILE_FIELDS,
  CREDENTIAL_FILE_FIELD_SPELLINGS,
} from "@jobContract/connectionPathFields";
import {
  runArtifactNames,
  stampOfResultPath,
} from "@jobContract/runArtifactNames";
import { MAX_INVITATION_FILE_BYTES } from "@jobContract/invitationFile";
import { ownRelayInvitationLocator } from "@jobContract/signalingServer";
import { zeroSetupSftpCheck } from "@jobContract/jobCreateRefusal";

import {
  zeroSetupFiledropArgv,
  zeroSetupOptionsArgv,
  zeroSetupSftpArgv,
} from "./intentArgv";

import {
  PARTNER_CERTIFICATE_MOVED_SOURCE,
  PARTNER_CERTIFICATE_MOVE_UNRECORDED_SOURCE,
  PARTNER_CERTIFICATE_PINNED_SOURCE,
  PARTNER_PIN_UNRECORDABLE_FAILURE,
  partnerCertificateMoveNotice,
  partnerCertificatePinnedNotice,
  recordedPartnerFingerprint,
} from "./partnerPinNotice";
import {
  WorkingFolderFilesRefusedError,
  createWorkingFolderConfiguration,
  invitationIdOf,
  removeUnchangedWorkingFolderExchangeFiles,
  removeWorkingFolderExchangeFiles,
  workingFolderConfigurationText,
  workingFolderExchangeFileDigests,
  workingFolderExchangeFilePaths,
  workingFolderExchangeFilesLeft,
  workingFolderExchangeFilesMatch,
  workingFolderExchangeFilesPresent,
  workingFolderKeySecret,
  workingFolderLocklessRendezvous,
  workingFolderNamesKeyStore,
  workingFolderServerCredentials,
} from "./workingFolderExchangeFiles";
import {
  acceptConnectionArgv,
  acceptanceConfigSet,
  runAcceptChild,
} from "./acceptChild";
import {
  composeCommandLineSftpConfigSpec,
  composeConfigDocument,
  composeFiledropConfigSpec,
  composeKeyFileDocument,
  composeSftpConfigDocument,
  composeSftpConfigSpec,
  composeWebrtcConfigDocument,
} from "./intentConfig";
import {
  invitationReviewAnswer,
  runInvitationReview,
} from "./invitationReview";
import { latestRunStampIn, runArtifactPaths } from "./runArtifacts";
import { runPastedTermsApply, runPastedTermsPreview } from "./pastedTermsApply";
import { HeldInvitations } from "./heldInvitations";
import { readJobFolderContents } from "./jobFolder";
import { readTermsUpdateFile } from "./termsUpdateFile";
import { readWorkingFolderFileChoice } from "./workingFolderFileChoice";
import { resolveAuthoredSignalingServer } from "./signalingServer";
import { runInviteChild } from "./inviteChild";
import { runTermsUpdateChild } from "./termsUpdateChild";

import {
  JobInputNotFoundError,
  jobInputFilePath,
  listedJobInputFilePath,
} from "./workInputs";
import {
  createWorkdir,
  generateJobId,
  jobFileExists,
  readRecordSummary,
  removeWorkdir,
  resolveWorkdir,
  resolveWorkdirFile,
  workdirDirectoryExists,
  writeJobFile,
} from "./workdir";
import {
  jobRendezvousLegs,
  rendezvousHoldsDirectory,
  rendezvousStartupWarnings,
} from "./jobRendezvous";

import {
  ConfigurationLoadRefusedError,
  inPlaceSigningIdentityFile,
  mountedConfigurationDocument,
  mountedConfigurationUnchanged,
  mountedInPlaceConfiguration,
  openMountedConfiguration,
  runsInPlaceHere,
  signingPathSettings,
} from "./configLoad";
import {
  buildSynthesizedWarningEvent,
  resolveCliBinaryPath,
  spawnExchangeJob,
  spawnZeroSetupJob,
} from "./cliDriver";
import { changesAnySetting, runConfigSetChild } from "./settingsChild";
import {
  consoleOwnedCredentialField,
  credentialReferencePath,
} from "./consoleOwnedFiles";
import {
  namesSigningIdentity,
  resolveSigningIdentityPath,
  runSigningFingerprint,
  signingCertificatePath,
  signingIdentityDirectory,
  signingIdentityExists,
  signingIdentityPath,
  signingIdentityTargetExists,
} from "./signingIdentity";
import { relayCheckOffer, runRelayCheck } from "./relayCheck";
import { resolveVerifyFiles, runVerifyChild } from "./verifyChild";
import { runTermsProposalApply, termsProposalDigest } from "./termsProposal";
import {
  validateAuthoredSftpServer,
  validateSuppliedCredential,
} from "./sftpServer";
import { JobApiConfigError } from "./gate";
import { buildJobHandoff } from "./handoff";
import { formatFirstIssue } from "./schemaIssueMessage";
import { isPathWithin } from "./pathContainment";
import { mountedRunKeyFilePath } from "./mountedKeyFile";
import { probeSftpHostKey } from "./sftpProbe";
import { referencedCredentialPaths } from "./referencedCredentialFiles";
import { removeSftpCredentialFile } from "./sftpScratch";
import { runConfigShowChild } from "./configShowChild";
import { unreadableCredentialFields } from "./credentialReadability";
import { withConsolePayloadReceiveTakenNotice } from "./payloadReceiveTakenNotice";

import type {
  CliDriverHandle,
  CliDriverHandlers,
  CliRunControls,
  CliRunDiagnostics,
  JobTerminalState,
} from "./cliDriver";
import type {
  ComposedJobIntent,
  JobAcceptanceIntent,
  JobConfigurationHandBack,
  JobConfigurationSettings,
  JobConfigurationSettingsSave,
  JobCreateIntent,
  JobExchangeIntent,
  JobInputFileReference,
  JobInvitationRequest,
  JobSigningIdentityLocation,
  JobWebrtcExchangeIntent,
} from "@jobContract/intentSchemas";

import type {
  InvitationReviewSource,
  JobHeldInvitationLookupResponse,
} from "@jobContract/invitationFile";
import type {
  JobTermsApplyRequest,
  TermsUpdateFileStatus,
  TermsUpdatePreview,
  TermsUpdateSource,
} from "@jobContract/termsUpdate";
import type {
  PastedTermsApplyChildResult,
  PastedTermsPreviewChildResult,
} from "./pastedTermsApply";
import type { InvitationReviewAnswer } from "./invitationReview";
import type { TermsProposalApplyResult } from "./termsProposal";
import type { TermsUpdateChildResult } from "./termsUpdateChild";
import type { WorkingFolderFileStatus } from "@jobContract/mountBrowsePurpose";

import type { AcceptChildResult, AcceptanceConfigSet } from "./acceptChild";
import type {
  CreatedJob,
  MintedConsoleInvitation,
  WorkingFolderExchangeFileName,
} from "@jobContract/consoleInvitation";
import type {
  ExchangeFileDigests,
  ExchangeFilePaths,
} from "./workingFolderExchangeFiles";
import type {
  ExchangeRecordOutcome,
  ExchangeSpec,
  KeyStoreConfig,
  PartnerOriginText,
} from "@alcove/core";
import type {
  JobSftpServerEntry,
  SftpConnectionProjection,
} from "@jobContract/sftpConnection";
import type {
  JobVerifyRequest,
  VerifyFileField,
} from "@jobContract/verifyReceipt";
import type {
  LoadedConfigurationResponse,
  OpenedMountedConfiguration,
  RunSharedFolders,
} from "./configLoad";
import type { RelayCheckOffer, RelayCheckResult } from "./relayCheck";
import type { AcceptedConnection } from "./intentConfig";
import type { AuthoredSignalingServer } from "./signalingServer";
import type { CapturedChildStop } from "./capturedCliChild";
import type { ConfigSetTerms } from "./settingsChild";
import type { ConfigShowChildResult } from "./configShowChild";
import type { CredentialFileField } from "@jobContract/connectionPathFields";
import type { HeldInvitation } from "./heldInvitations";
import type { JobFolderView } from "@jobContract/jobFolderContents";
import type { JobHandoff } from "@jobContract/jobHandoff";
import type { RecordUnavailableReason } from "@jobContract/recordUnavailableReason";
import type { RefusedSftpServer } from "@jobContract/jobCreateRefusal";
import type { RelayEvent } from "@jobContract/relayEvent";
import type { RendezvousLeg } from "./jobRendezvous";
import type { RunArtifactPaths } from "./runArtifacts";
import type { SftpProbeResult } from "./sftpProbe";
import type { SignalingServerProjection } from "@jobContract/signalingServer";
import type { SigningFingerprintResult } from "./signingIdentity";
import type { SuppliedServerCredential } from "./sftpServer";
import type { VerifyChildResult } from "./verifyChild";

/**
 * Thrown by {@link JobManager.createJob} when an sftp intent arrives but no
 * SFTP connection is authored. The route maps it to a 400, mirroring
 * {@link JobRendezvousUnavailableError}.
 */
export class SftpUnavailableError extends Error {
  constructor() {
    super("an sftp intent arrived but no connection is authored");
    this.name = "SftpUnavailableError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} when a webrtc intent arrives but no
 * coordination server is authored. The route maps it to a 400.
 */
export class SignalingServerUnavailableError extends Error {
  constructor() {
    super("a webrtc intent arrived but no coordination server is authored");
    this.name = "SignalingServerUnavailableError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} when an acceptance names a reference
 * the console holds no invitation under and no pair its earlier create wrote
 * is there to run over, as after a restart. The route maps it to a 400
 * naming the refusal.
 */
export class InvitationNotHeldError extends Error {
  constructor() {
    super("the acceptance names no invitation the console holds");
    this.name = "InvitationNotHeldError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} when a webrtc intent names a
 * coordination server other than the one the console holds, or names none
 * while the console holds one: the invitation would send the partner to a
 * server this run does not dial. The route maps it to a 400 naming the
 * refusal.
 */
export class SignalingServerChangedError extends Error {
  constructor() {
    super("the webrtc intent names another coordination server");
    this.name = "SignalingServerChangedError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} when a webrtc or sftp run of the opened
 * configuration finds the working folder's `alcove.yaml` is not one it runs in
 * place: gone, one the console cannot open, or another channel. The route
 * maps it to a 400 naming the refusal.
 */
export class OpenedConfigurationNotRunnableError extends Error {
  constructor() {
    super("the working folder's alcove.yaml is not the opened one to run");
    this.name = "OpenedConfigurationNotRunnableError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} when a run of the opened
 * configuration, composed into the job's own folder, names another channel
 * than the opened file: the run would use the key file of the exchange that
 * file set up over its own channel. The route maps it to a 400 naming the
 * refusal.
 */
export class OpenedConfigurationChannelError extends Error {
  constructor() {
    super("the run names another channel than the opened configuration");
    this.name = "OpenedConfigurationChannelError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} for a run in place of an opened sftp
 * configuration whose file names another server than the one a held
 * credential was supplied for. `server` is the server the file names now. The
 * credential stays held until the configuration is opened again, so each run
 * of the file is refused while it names that server. The route maps it to a
 * 400 naming the refusal and the server.
 */
export class HeldCredentialServerChangedError extends Error {
  constructor(readonly server: RefusedSftpServer | undefined) {
    super("the file names another SFTP server than the held credential's");
    this.name = "HeldCredentialServerChangedError";
  }
}

/**
 * Thrown by {@link JobManager.authorSignalingServer} when a later `PUT` or a
 * `DELETE` of the coordination server took effect while this one read the
 * web app's published file: the later request decides the setting. The route
 * maps it to a 409.
 */
export class SignalingServerAuthoringSupersededError extends Error {
  constructor() {
    super("a later request replaced or cleared the coordination server");
    this.name = "SignalingServerAuthoringSupersededError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} when an exchange already occupies
 * the single slot: a second create of either channel is refused with a 409
 * until the running exchange is deleted and its child's exit is observed.
 *
 * Holds {@link activeJobId}, the occupying exchange's id (not a secret; access
 * rides the loopback-only origin), so the route can emit it in the 409 body
 * and the browser can re-attach to the running exchange.
 */
export class ExchangeBusyError extends Error {
  constructor(readonly activeJobId: string) {
    super("an exchange is already active");
    this.name = "ExchangeBusyError";
  }
}

/**
 * Thrown by {@link JobManager.mintInvitation} while another mint runs,
 * and by {@link JobManager.createJob} while one does: both write the working
 * folder's exchange files. The routes map it to a 409.
 */
export class InvitationMintBusyError extends Error {
  constructor() {
    super("an invitation is being created");
    this.name = "InvitationMintBusyError";
  }
}

/**
 * Thrown by {@link JobManager.mintInvitation} when `alcove invite`
 * exited non-zero. `cliMessage` is the cause link naming what the CLI last
 * wrote on stderr, labelled, redacted, control-replaced and fitted, and raw
 * otherwise: the one sink showing it escapes it. Null where it wrote nothing.
 * `filesLeft` names the exchange files the console could not remove after it,
 * and `filesKept` those already in the working folder before it ran, which
 * the console left as they are.
 */
export class InvitationRefusedError extends Error {
  constructor(
    readonly cliMessage: string | null,
    readonly filesLeft: ReadonlyArray<WorkingFolderExchangeFileName> = [],
    readonly filesKept: ReadonlyArray<WorkingFolderExchangeFileName> = [],
  ) {
    super(INVITATION_REFUSED_MESSAGE);
    this.name = "InvitationRefusedError";
  }
}

const INVITATION_REFUSED_MESSAGE = "alcove invite created no invitation";

/**
 * Thrown by {@link JobManager.createJob} and {@link JobManager.mintInvitation}
 * while a save of the opened configuration runs: the run would compose from
 * the configuration the save is changing, and a mint would replace the file.
 * The routes map it to a 409.
 */
export class ConfigurationSaveBusyError extends Error {
  constructor() {
    super("settings are being saved to the configuration");
    this.name = "ConfigurationSaveBusyError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} and {@link JobManager.mintInvitation}
 * while a terms apply runs: `alcove terms apply` reads the working folder's
 * `alcove.yaml` and writes it back, which a run or a mint would read or
 * replace in between. The routes map it to a 409.
 */
export class TermsApplyBusyError extends Error {
  constructor() {
    super("a terms change is being applied to the configuration");
    this.name = "TermsApplyBusyError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} and {@link JobManager.mintInvitation}
 * while a terms update is being made: `alcove terms update` reads the working
 * folder's `alcove.yaml` and may write it back, which a run or a mint would
 * read or replace in between. The routes map it to a 409.
 */
export class TermsUpdateBusyError extends Error {
  constructor() {
    super("a terms update is being made from the configuration");
    this.name = "TermsUpdateBusyError";
  }
}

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
  "the console restarted, so your changes were not saved. Open alcove.yaml " +
  "again: that replaces the settings on these steps with what the file " +
  "holds.";

/** The message reaching the operator when a partner's terms change is being
 * applied to the file. */
export const CONFIGURATION_TERMS_APPLY_MESSAGE =
  "A partner's terms change is being applied to the alcove.yaml in your " +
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

/** What one save of the opened configuration runs `alcove config set` with,
 * or why it refuses the opened document. */
type OpenedConfigurationSave =
  | {
      kind: "run";
      settings: JobConfigurationSettings;
      terms?: ConfigSetTerms;
      identityFile?: string;
    }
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
  if (handBack.includeOwnColumns !== document.includeOwnColumns)
    settings.includeOwnColumns = handBack.includeOwnColumns ?? null;
  if (handBack.retentionDisposition !== document.retentionDisposition)
    settings.retentionDisposition = handBack.retentionDisposition ?? null;
  if (handBack.signing.mode !== (document.signing?.mode ?? "none"))
    settings.signingMode = handBack.signing.mode;
  return settings;
}

/**
 * How a settings save of the opened configuration ended
 * ({@link JobManager.saveOpenedConfigurationSettings}):
 * - `saved`: `alcove config set` changed the file; `reopenRefusal` where the
 *   console could not open what it wrote, in the refusal's own words.
 * - `unchanged`: there was nothing to change, or the file already stated it.
 * - `busy`: another save is running.
 * - `refused`: the console refused before running anything; `message` says
 *   why, and `reason` is set where opening the file again is the way on.
 * - `cli-refused`: the command exited non-zero, with its stderr tail.
 * - `failed`: the command could not be run, or ran past its budget.
 */
export type ConfigurationSettingsSaveResult =
  | { kind: "saved"; reopenRefusal?: string }
  | { kind: "unchanged" }
  | { kind: "busy" }
  | {
      kind: "refused";
      message: string;
      reason?: typeof CONFIGURATION_CHANGED_SAVE_REFUSAL;
    }
  | { kind: "cli-refused"; stderrTail: PartnerOriginText | null }
  | { kind: "failed" };

/**
 * Thrown by {@link JobManager.mintInvitation} when a mint failed past
 * the CLI's own refusals and the console could not remove the exchange files
 * it left, which `filesLeft` names; the failure itself is the cause.
 */
export class InvitationFilesLeftError extends Error {
  constructor(
    readonly filesLeft: ReadonlyArray<WorkingFolderExchangeFileName>,
    cause: unknown,
  ) {
    super("the failed invitation's files could not be removed", { cause });
    this.name = "InvitationFilesLeftError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} when an acceptance's
 * `alcove accept` exited non-zero, carrying the CLI's message and the files
 * left and kept as {@link InvitationRefusedError} does.
 */
export class AcceptanceRefusedError extends Error {
  constructor(
    readonly cliMessage: string | null,
    readonly filesLeft: ReadonlyArray<WorkingFolderExchangeFileName> = [],
    readonly filesKept: ReadonlyArray<WorkingFolderExchangeFileName> = [],
  ) {
    super(ACCEPTANCE_REFUSED_MESSAGE);
    this.name = "AcceptanceRefusedError";
  }
}

const ACCEPTANCE_REFUSED_MESSAGE = "alcove accept wrote no configuration";

const ACCEPTANCE_SETTINGS_REFUSED_MESSAGE =
  "alcove config set did not write this party's choices";

const ALLOWED_RELAYS_REFUSED_MESSAGE =
  "alcove config set did not write the allowed relays";

/** The refusal of a supplied credential where the working folder holds no
 * sftp configuration the console runs in place. */
const SUPPLIED_CREDENTIAL_NOT_OPEN_MESSAGE =
  "Your working folder holds no SFTP alcove.yaml for this credential. Open " +
  "the configuration again.";

/**
 * Thrown by {@link JobManager.createJob} when an acceptance failed past
 * `alcove accept`'s own refusals and the console could not remove the
 * exchange files it left, which `filesLeft` names; the failure itself is the
 * cause.
 */
export class AcceptanceFilesLeftError extends Error {
  constructor(
    readonly filesLeft: ReadonlyArray<WorkingFolderExchangeFileName>,
    cause: unknown,
  ) {
    super("the failed acceptance's files could not be removed", { cause });
    this.name = "AcceptanceFilesLeftError";
  }
}

/** What a refused child last wrote on stderr, as the cause link
 * {@link InvitationRefusedError.cliMessage} describes, or null where it wrote
 * nothing. */
export function refusalCliMessage(
  message: string,
  stderrTail: PartnerOriginText | null,
): string | null {
  return stderrTail === null
    ? null
    : (rawChainLinks(
        errorWithPartnerCauseLinks(message, STDERR_CAUSE_LABEL, stderrTail, {
          keep: "end",
        }),
      )[1] ?? null);
}

/** `error`, a failed mint's, naming the exchange files left after it. */
function withFilesLeft(
  error: unknown,
  filesLeft: ReadonlyArray<WorkingFolderExchangeFileName>,
): Error {
  return error instanceof InvitationRefusedError
    ? new InvitationRefusedError(error.cliMessage, filesLeft, error.filesKept)
    : new InvitationFilesLeftError(filesLeft, error);
}

/** `error`, a failed acceptance's, naming the exchange files left after it. */
function withAcceptanceFilesLeft(
  error: unknown,
  filesLeft: ReadonlyArray<WorkingFolderExchangeFileName>,
): Error {
  return error instanceof AcceptanceRefusedError
    ? new AcceptanceRefusedError(error.cliMessage, filesLeft, error.filesKept)
    : new AcceptanceFilesLeftError(filesLeft, error);
}

/** Thrown when a spawn is requested after {@link JobManager.shutdown}; a 503. */
export class ConsoleShuttingDownError extends Error {
  constructor() {
    super("the console is shutting down");
    this.name = "ConsoleShuttingDownError";
  }
}

/**
 * Thrown by {@link JobManager.probeSftpHostKey} when a probe child is already
 * running: the probe is single-flight, so a concurrent request is refused
 * with a 409. Independent of the exchange slot -- a probe authors nothing.
 */
export class SftpProbeBusyError extends Error {
  constructor() {
    super("a host-key probe is already running");
    this.name = "SftpProbeBusyError";
  }
}

/**
 * Thrown by {@link JobManager.checkRelay} when a relay check child is already
 * running: one check runs at a time, so a concurrent request is refused with
 * a 409.
 */
export class RelayCheckBusyError extends Error {
  constructor() {
    super("a relay check is already running");
    this.name = "RelayCheckBusyError";
  }
}

/**
 * Thrown by {@link JobManager.resolveSigningFingerprint} when a fingerprint
 * child is already running. Single-flight because two concurrent runs would
 * both create-or-load the same identity file, and the CLI's first-time create
 * is exclusive. Independent of the exchange slot: this authors an identity,
 * not a run.
 */
export class SigningFingerprintBusyError extends Error {
  constructor() {
    super("a signing fingerprint request is already running");
    this.name = "SigningFingerprintBusyError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} when a filedrop intent arrives but
 * this console cannot rendezvous one: no shared folder is resolved
 * (neither `JOB_RENDEZVOUS_DIR` nor its `JOB_DATA_ROOT` fallback is set), or
 * the split pair a second mount provisions is incoherent (see
 * `rendezvousSplitFaults`). The route maps it to a 400.
 */
export class JobRendezvousUnavailableError extends Error {
  constructor() {
    super("no shared folder is configured for a shared-folder exchange");
    this.name = "JobRendezvousUnavailableError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} when a filedrop intent reaches a
 * split-provisioned console without retain mode. A separate outbound
 * directory requires `retain_files` -- core's connection schema and the CLI
 * both refuse the pair without it, and on a split console every filedrop
 * exchange has the pair. Mapped by the route to a 400 rather than reaching
 * core's compose as a 500.
 */
export class JobRendezvousRetainRequiredError extends Error {
  constructor() {
    super("separate inbound and outbound shared folders require retain mode");
    this.name = "JobRendezvousRetainRequiredError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} when a filedrop intent would sync the
 * folder this party's signing identity sits in: the run publishes everything in
 * the shared folder to the partner, and a long-lived private key there
 * lets whoever reads it sign receipts in this party's name with every partner.
 *
 * Raised only where a rendezvous leg IS or HOLDS the identity's directory,
 * positively established (see {@link rendezvousHoldsDirectory}), and an identity
 * file is there. The route maps it to a 400 naming the refusal, which is the one
 * create rejection whose body says which it is.
 */
export class JobSigningIdentityExposedError extends Error {
  constructor() {
    super(
      "a shared folder holds this party's signing identity, so the run would publish the private key",
    );
    this.name = "JobSigningIdentityExposedError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} when a credential file of the saved
 * SFTP connection is one of the console's own files
 * ({@link consoleOwnedCredentialField}). None of them is ever a credential,
 * so the run is refused rather than sending the file's contents to the server.
 * The route maps it to a 400 naming the refusal.
 */
export class JobSftpCredentialConsoleOwnedError extends Error {
  constructor() {
    super(
      "a credential file of the saved SFTP connection is one of the console's own files",
    );
    this.name = "JobSftpCredentialConsoleOwnedError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} for a signed run of the opened
 * configuration the operator did not convert, where that configuration states
 * a signing path of its own. The console signs only with its own identity and
 * writes the receipt only where it serves it, so running would replace the
 * operator's paths without their say. The browser withholds this run and
 * offers the conversion; this is the server's own check on it. The route maps
 * it to a 400 naming the refusal.
 */
export class MountedSigningPathsUnconvertedError extends Error {
  constructor() {
    super(
      "the opened configuration states signing paths of its own and was not converted to the console's",
    );
    this.name = "MountedSigningPathsUnconvertedError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} for a signed run in place whose file
 * signs with an identity file other than the one the intent's identity
 * location resolves to: that run signs as its file states, and the console
 * signs only with its own identity. The browser withholds this run; this is
 * the server's own check on it. The route maps it to a 400 naming the
 * refusal.
 */
export class MountedSigningIdentityMismatchError extends Error {
  constructor() {
    super(
      "the configuration run in place signs with an identity file other than the console's",
    );
    this.name = "MountedSigningIdentityMismatchError";
  }
}

/**
 * Thrown by {@link JobManager.createJob} when core refuses the configuration or
 * the hand-off composed from a schema-valid intent: a cross-field rule the
 * intent schema does not restate (a split sftp connection run without retain
 * mode), or a composed document past core's size bounds; or when the CLI
 * refused to write a run's allowed relays into the working folder's
 * `alcove.yaml`. The route maps it to a 400 whose body is
 * {@link JobIntentUncomposableError.detail}.
 */
export class JobIntentUncomposableError extends Error {
  /** The refusal as `<field>: <reason>`, `<field>` naming a field of the
   * composed configuration, core's fixed message when it names none, or the
   * CLI's own message. */
  readonly detail: string;

  constructor(detail: string, options?: ErrorOptions) {
    super(
      `the intent could not be composed into a configuration: ${detail}`,
      options,
    );
    this.detail = detail;
    this.name = "JobIntentUncomposableError";
  }
}

/**
 * Run one composition step, turning core's refusal of what it composed into a
 * {@link JobIntentUncomposableError}: a schema issue described through the
 * shared formatter, or one of the key-rewrite size bounds. Any other throw
 * propagates unchanged.
 */
function composedFromIntent<TComposed>(compose: () => TComposed): TComposed {
  try {
    return compose();
  } catch (error) {
    if (error instanceof ZodError)
      throw new JobIntentUncomposableError(formatFirstIssue(error.issues), {
        cause: error,
      });
    if (
      error instanceof NodeCountExceededError ||
      error instanceof NestingDepthExceededError
    )
      throw new JobIntentUncomposableError(error.message, { cause: error });
    throw error;
  }
}

/**
 * A single buffered event with its monotonic id. The event list is retained
 * for the job's lifetime, bar superseded `partnerProgress` events, so every
 * SSE connect can replay from the start (or from a Last-Event-ID offset). Ids
 * rise but can skip the ones of superseded progress events.
 */
export interface BufferedEvent {
  id: number;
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
  /** Whether this run's intent, or the kept `alcove.yaml` it ran over, asked
   * for a signed receipt (`certificate` mode), whether or not the CLI wrote
   * one. It separates a run that will never have a
   * receipt from one whose receipt has not appeared, exactly as
   * {@link logRequested} does for the log. */
  receiptRequested: boolean;
  /** Whether this run wrote a signed receipt and the file is on disk. */
  receiptAvailable: boolean;
  /** Whether the run reported that its transport close left this party's
   * protocol files in the shared exchange directory. False until the child's
   * exit is reconciled, since the report comes after the run's own terminal
   * event ({@link JobRecord.transportTeardownOverran}). */
  transportTeardownOverran: boolean;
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
  /** For an acceptance's pair, the held invitation the latest exchange over
   * it was started from, which the console holds again where the pair is
   * removed unchanged, so a retry accepts it again. */
  acceptedFrom?: { invitationReference: string; invitation: HeldInvitation };
  /** Whether `alcove invite` or `alcove accept` ran over an `alcove.yaml` or
   * `.alcove.key` already in the working folder, which the console never
   * removes, and whose settings, not the review's, the runs over the pair
   * use. */
  overKeptFiles?: boolean;
  /** For an acceptance's pair over kept files, which of `alcove.yaml` and
   * `.alcove.key` were in the working folder before the request, so a request
   * that fails to start removes only the files its own accept wrote. */
  keptFiles?: ReadonlyArray<WorkingFolderExchangeFileName>;
  /** The bytes written when the pair was created. */
  written: ExchangeFileDigests;
  /** The bytes when the pair was created, a retry set its allowed relays, or
   * the latest run over it ended; undefined where either file was gone then. */
  latest: ExchangeFileDigests | undefined;
  /** The scratch file of the pasted credential the minted `alcove.yaml`
   * names, which is kept while the pair is held
   * ({@link JobManager.releasePastedCredential}). */
  pastedCredentialPath?: string;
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
   * the intent's signing mode, or for a run over kept files from that
   * `alcove.yaml`'s, so a run that asked for no receipt has no receipt to
   * serve at all rather than a stamped name that happens to name no file.
   */
  receiptRequested: boolean;
  /**
   * Whether the configuration the run started with held a pin: the intent
   * named a partner fingerprint, or for a run over kept files that
   * `alcove.yaml` named one at run start. A first contact is a run that held
   * none, which is what the console's own pin notice states
   * ({@link rewrittenPartnerPinNotice}).
   */
  partnerFingerprintPinnedAtCreation: boolean;
  /**
   * The configuration and key file the CLI was started with, or null for a
   * zero-setup run, which has neither. A webrtc run's, and an inviter's run
   * over its minted pair, are the working folder's.
   */
  exchangeFiles: ExchangeFilePaths | null;
  /** For a run over the pair the console or its mint wrote, that pair; null
   * for every other run, a run of the opened configuration among them, whose
   * files the console never removes. */
  workingFolderPair: WorkingFolderPair | null;
  /** Whether the run's configuration is the working folder's `alcove.yaml`,
   * as every webrtc run's and every minted inviter's is, so what the CLI
   * records in it stays there. */
  runsInWorkingFolder: boolean;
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
   * Set when the child's exit is reconciled and only for a run that emitted its
   * own terminal event: the report reaches this console on the stderr tail after
   * that event, which for a synthesized terminal already rides its cause link.
   * A client learns it from the status body, since the run's own terminal has
   * closed the event stream by the time the report exists.
   */
  transportTeardownOverran: boolean;
  /** The reconciled terminal state, once the child has exited. */
  terminal: JobTerminalState | null;
  handle: CliDriverHandle | null;
  /** Registered SSE listeners, notified as events are appended. */
  listeners: Set<(entry: BufferedEvent) => void>;
  /** A cancellation escalation timer chain, cleared on exit. */
  cancelTimers: Array<NodeJS.Timeout>;
  /** The recurring-run hand-off (the portable, secret-free template plus its
   * metadata), composed at creation from this run's intent and resources. Served
   * verbatim by `GET /api/jobs/:jobId/handoff`. */
  handoff: JobHandoff;
  /**
   * For a run of the opened configuration, what applying the terms proposal
   * it may end on is checked against: the key file beside the configuration,
   * and the bytes the open read, undefined where the console held no open --
   * or, for a run in place, the bytes the file held when the run started.
   * Null on every other run, whose configuration is composed per run and so
   * has nothing on the mount to apply a proposal to.
   */
  termsProposalBasis: {
    keyPath: string;
    openedSource: string | undefined;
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
   * `trusted` set once it has; null for every other run.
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
 * working folder's `alcove.yaml` pins the presented fingerprint; `refused`
 * where `alcove config set` exited non-zero; `failed` where it could not be
 * run; or why nothing ran -- `unavailable`, `busy`, or `pin-changed`.
 */
export type PartnerCertificateTrustResult = {
  kind:
    "trusted" | "refused" | "failed" | "unavailable" | "busy" | "pin-changed";
};

/**
 * The single-exchange slot. `starting` is claimed synchronously at the top of
 * {@link JobManager.createJob} (before any await) so two concurrent POSTs cannot
 * both pass the null check; it becomes `active` once the record exists. The
 * `deleted` flag makes the surface 404 immediately on DELETE while the slot stays
 * occupied until the child's exit is observed (see {@link JobManager.maybeFreeSlot}).
 *
 * `channel` is the occupying run's transport, and `sharedFolders` the folders
 * a filedrop run syncs, held in both phases because a filedrop run makes those
 * folders an exchange's own working folders for its duration, which bears on
 * what else may be written there ({@link JobManager.resolveSigningFingerprint}).
 */
type ExchangeSlot = {
  channel: JobCreateIntent["channel"];
  /** Whether the run's configuration is the working folder's `alcove.yaml`
   * ({@link JobRecord.runsInWorkingFolder}). */
  runsInWorkingFolder: boolean;
  /** The shared folders a filedrop run reads and writes ({@link RunSharedFolders});
   * empty on any other channel. */
  sharedFolders: ReadonlyArray<string>;
} & (
  | { phase: "starting"; id: string }
  | { phase: "active"; record: JobRecord; deleted: boolean }
);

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
   * exchange this console runs a split one: the composed config has
   * `inbound_path`/`outbound_path` instead of a single `path`, and the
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

/** A captured CLI child that runs one at a time: the host-key probe, the relay
 * check, the signing fingerprint, the terms apply, the invitation mint, the
 * verification, the settings save, and the terms update. */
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
type WorkingFolderSingleFlightKind = Extract<
  SingleFlightKind,
  "invite" | "termsApply" | "configSave" | "termsUpdate"
>;

const WORKING_FOLDER_SINGLE_FLIGHTS: ReadonlyArray<WorkingFolderSingleFlightKind> =
  ["invite", "termsApply", "configSave", "termsUpdate"];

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
  private readonly credentialScratchDir: string | undefined;
  /**
   * The in-app authored SFTP connection, held in memory (never persisted; a
   * restart forgets it). Set by {@link authorSftpServer} and cleared by
   * {@link clearAuthoredSftpServer}; deleting an exchange keeps it, since a
   * retry deletes the failed exchange before creating the next.
   */
  private authoredSftpServer: JobSftpServerEntry | undefined;
  /**
   * The non-blocking credential warnings for the authored connection (each
   * naming a field and a directory only), held alongside it and exposed in
   * the projection so both the PUT response and a later GET (console reload)
   * include them. Empty when no connection is authored or every credential
   * resolves safely.
   */
  private authoredCredentialWarnings: Array<string> = [];
  /**
   * The server-owned scratch file the authored connection's PASTED credential was
   * materialized to, when it arrived that way. Tracked so it is deleted with the
   * connection (clear, or a re-author that replaces it), unless a held minted
   * pair's `alcove.yaml` names it; absent when the authored credential is a
   * file reference the operator owns. A pasted secret must not outlive both the
   * connection and the invitations it belongs to.
   */
  private authoredMaterializedCredentialPath: string | undefined;
  /** The pasted credential the `alcove.yaml` of a mint or an acceptance in
   * progress names. */
  private pendingPairCredentialPath: string | undefined;
  /**
   * The credentials the operator supplied for a run in place of an opened sftp
   * configuration, each in place of a credential field whose file the run
   * cannot read, with the server the file named when it was supplied. Held in
   * memory only and never written to `alcove.yaml`; set by
   * {@link supplyServerCredential} and dropped by
   * {@link clearSuppliedServerCredentials}, or by opening a file naming
   * another server ({@link openMountedConfiguration}).
   */
  private readonly suppliedServerCredentials = new Map<
    CredentialFileField,
    SuppliedServerCredential & { serverIdentity: string | undefined }
  >();
  /**
   * The coordination server a webrtc job dials, held in memory. Set by
   * {@link authorSignalingServer} and cleared by
   * {@link clearAuthoredSignalingServer}; deleting an exchange keeps it, since
   * it holds no credential and a retry deletes the failed exchange before
   * creating the next.
   */
  private authoredSignalingServer: AuthoredSignalingServer | undefined;
  /**
   * The working folder's pair the latest webrtc run wrote, kept after its
   * job is deleted so a retry of the same invitation runs over it. Held in
   * memory only: after a restart no pair in the folder is this console's.
   */
  private workingFolderPair: WorkingFolderPair | undefined;
  /** The advisories {@link authoredSignalingServer} was authored with. */
  private authoredSignalingWarnings: Array<string> = [];
  /** The ticket of the latest authoring or clearing request to arrive. */
  private signalingAuthoringLatestTicket = 0;
  /** The ticket of the latest request that changed the setting. A refused
   * `PUT` changes nothing, so it never makes an earlier `PUT` stale. */
  private signalingAuthoringCommittedTicket = 0;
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
   * The captured CLI children running ({@link runStoppableChild}): the host-key
   * probe, the signing fingerprint, the terms apply, the relay check, and the
   * invitation mint.
   * {@link shutdown} aborts each one's `stop` and waits on its `settled`, which
   * resolves once the driver has observed the child's exit.
   */
  private readonly capturedChildren = new Set<{
    stop: AbortController;
    settled: Promise<void>;
  }>();
  private shuttingDown = false;
  /**
   * The configuration the operator last opened off the mount, as that open
   * read it: what a run of the opened configuration composes its hand-off
   * from, rather than a read of the mount at run start. Replaced by each open,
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
    this.jobInputDir = options.jobInputDir;
    this.jobRendezvousDir = options.jobRendezvousDir;
    this.jobRendezvousOutboundDir = options.jobRendezvousOutboundDir;
    this.jobRendezvousProblem = options.jobRendezvousProblem;
    this.jobRendezvousFolderNames = options.jobRendezvousFolderNames ?? {};
    this.jobSecretsDir = options.jobSecretsDir;
    this.credentialScratchDir = options.credentialScratchDir;
    this.childEnv = options.childEnv;
    this.heldInvitations = options.heldInvitations ?? new HeldInvitations();
  }

  /**
   * Create and start a job from a validated intent: generates the id, builds
   * the workdir, writes the composed config, key, and input CSV, and spawns
   * the CLI. The connection resource is resolved before the slot is claimed
   * (so an unconfigured target is rejected with nothing on disk), and the
   * slot itself is claimed with no await between the null check and the
   * assignment, so two concurrent POSTs cannot both pass. An `inputFile`
   * intent resolves its mounted path inside the try; the CLI reads it in
   * place, so nothing is copied into the workdir.
   */
  async createJob(intent: JobCreateIntent): Promise<string> {
    return (await this.createJobWithFilesKept(intent)).id;
  }

  /**
   * {@link createJob}, answering the created job's id with the exchange files
   * `alcove accept` took the invitation into where they were already in the
   * working folder, which the console left as they are; empty for every
   * other create, a retry over such files among them.
   */
  async createJobWithFilesKept(intent: JobCreateIntent): Promise<CreatedJob> {
    const id = generateJobId();

    // Claim the slot with no await between the null check and the assignment --
    // every check in between is synchronous -- so two concurrent POSTs cannot
    // both observe a free slot. The busy check runs first, so an occupied
    // console answers with the occupying exchange's id, which the caller
    // re-attaches to, whatever else this create would be refused for.
    if (this.slot !== null) throw new ExchangeBusyError(this.slotId()!);
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
    this.refuseWhileWorkingFolderFilesHeld();

    let signalingServer: AuthoredSignalingServer | undefined;
    let pairToRunOver: WorkingFolderPair | undefined;
    let inPlace: OpenedMountedConfiguration | undefined;
    let inPlaceIdentityFile: string | undefined;
    let inPlaceNamesKeyStore = false;
    let inPlaceServerCredentials: Partial<Record<CredentialFileField, string>> =
      {};
    let inPlaceServerIdentity: string | undefined;
    let inPlaceServer: RefusedSftpServer | undefined;
    let inPlaceSharedFolders: RunSharedFolders | undefined;
    // A run of an opened configuration runs the working folder's own files in
    // place, over the server or shared folders the file names, so it reads
    // neither the console's server, connection or shared folders nor a pair
    // of the console's: it is refused unless that file is still one it runs.
    if (
      intent.mode !== "zeroSetup" &&
      runsInPlace(intent.channel) &&
      intent.mountedConfigurationOpened === true
    ) {
      const mounted = mountedInPlaceConfiguration(
        this.dataRoot,
        intent.channel,
      );
      if (mounted === undefined)
        throw new OpenedConfigurationNotRunnableError();
      inPlace = { source: mounted.source, document: undefined };
      inPlaceIdentityFile = mounted.certificateIdentityFile;
      inPlaceNamesKeyStore = mounted.namesKeyStore;
      inPlaceServerCredentials = mounted.serverCredentials;
      inPlaceServerIdentity = mounted.serverIdentity;
      inPlaceServer = mounted.server;
      inPlaceSharedFolders = mounted.sharedFolders;
    } else if (isAcceptanceIntent(intent)) {
      // `alcove accept` writes the acceptance's pair, or takes the invitation
      // into the files already in the working folder; a retry, or an
      // acceptance of a new review of the same invitation, runs over the pair
      // its first create wrote.
      if (intent.channel === "webrtc") {
        signalingServer = this.authoredSignalingServer;
        if (signalingServer === undefined)
          throw new SignalingServerUnavailableError();
      }
      const accepted = this.acceptedInvitation(intent.invitationReference);
      if (accepted === undefined) throw new InvitationNotHeldError();
      pairToRunOver = this.heldPairToRunOver(
        (pair) => pair.acceptedInvitation === accepted.invitationId,
      );
      if (
        pairToRunOver === undefined &&
        this.heldInvitations.get(intent.invitationReference) === undefined
      )
        throw new InvitationNotHeldError();
    } else if (intent.channel === "webrtc") {
      // The minted pair's alcove.yaml names the coordination server the
      // invitation sends the partner to, which the run dials whatever the
      // console holds now.
      pairToRunOver = this.mintedPairToRunOver(intent);
    } else if (
      intent.mode !== "zeroSetup" &&
      intent.side === "inviter" &&
      intent.mountedConfigurationOpened !== true
    ) {
      pairToRunOver = this.mintedPairToRunOver(intent);
    }
    const runWorkdir = resolveWorkdir(this.dataRoot, id);
    if (runWorkdir === null)
      throw new Error("job id did not resolve to a path under the data root");
    // A relative credential reference is judged from the folder holding the
    // configuration the run reads: a run in place or over a pair reads the
    // working folder's alcove.yaml.
    const referenceBase = this.dataRoot;
    // A run over a minted pair or of the opened configuration runs the
    // connection its alcove.yaml names, whatever the console holds now; every
    // other sftp run composes the authored one.
    let serverEntry: JobSftpServerEntry | undefined;
    let runCredentials: Partial<Record<CredentialFileField, string>> = {};
    let credentialPasted = false;
    let credentialArgs: Array<string> = [];
    if (
      intent.channel === "sftp" &&
      (pairToRunOver !== undefined || inPlace !== undefined)
    ) {
      // A run in place checks the credentials of the bytes it was admitted
      // on, read through a link as the CLI child reads them; a minted pair's
      // are read without one, as its match was.
      runCredentials =
        inPlace !== undefined
          ? inPlaceServerCredentials
          : workingFolderServerCredentials(this.dataRoot);
      credentialPasted = this.namesPastedCredential(
        runCredentials,
        referenceBase,
      );
      if (inPlace !== undefined)
        credentialArgs = this.suppliedCredentialArgv(
          runCredentials,
          inPlaceServerIdentity,
          inPlaceServer,
        );
    } else if (intent.channel === "sftp") {
      if (this.authoredSftpServer === undefined)
        throw new SftpUnavailableError();
      serverEntry = this.authoredSftpServer;
      runCredentials = serverEntry;
      credentialPasted = this.authoredMaterializedCredentialPath !== undefined;
    }
    // A filedrop run in place uses the folders its file names, as written,
    // whatever this console mounted; the CLI refuses a folder it cannot use.
    if (intent.channel === "filedrop" && inPlace === undefined) {
      if (
        this.jobRendezvousDir === undefined ||
        this.jobRendezvousProblem !== undefined
      )
        throw new JobRendezvousUnavailableError();
      // Every filedrop exchange on a split-provisioned console has the
      // inbound/outbound pair, which core refuses without retain mode. Refused
      // here, before the slot is claimed, so the operator meets a 400 the console
      // can explain rather than a compose failure after a workdir exists.
      if (
        this.jobRendezvousOutboundDir !== undefined &&
        intent.options?.retainFiles !== true
      )
        throw new JobRendezvousRetainRequiredError();
    }

    // Captured before any await, so an open landing while the run writes its
    // documents affects only a later run. A run in place is of the file as
    // it stands, which its terms proposal is applied to.
    const runsOpenedConfiguration =
      intent.mode !== "zeroSetup" && intent.mountedConfigurationOpened === true;
    const opened = runsOpenedConfiguration
      ? (inPlace ?? this.openedConfiguration)
      : undefined;
    const openedKeyStore = opened?.document?.keyStore;
    // A run of the opened configuration continues the exchange under the key
    // file beside it, or the key_store it names. Checked after the busy check,
    // so a create posted to recover a lost attachment meets the rejection that
    // re-attaches it, and before the slot is claimed, so a refusal leaves the
    // console free.
    const namesKeyStore =
      inPlace !== undefined
        ? inPlaceNamesKeyStore
        : openedKeyStore !== undefined;
    const mountedKeyPath = runsOpenedConfiguration
      ? mountedRunKeyFilePath(this.dataRoot, namesKeyStore)
      : undefined;
    // The open keeps no document of a file the console runs in place, so an
    // opened webrtc file is refused here as another channel too.
    if (
      inPlace === undefined &&
      opened !== undefined &&
      opened.document?.connection.channel !== intent.channel
    )
      throw new OpenedConfigurationChannelError();
    if (
      intent.mode !== "zeroSetup" &&
      intent.mountedConfigurationConverted !== true &&
      intent.signing?.mode === "certificate" &&
      opened?.document !== undefined &&
      signingPathSettings(opened.document).length > 0
    )
      throw new MountedSigningPathsUnconvertedError();
    // Resolved after the busy check for the reason the refusal below states,
    // and before the slot is claimed, so a location naming no path in the
    // secrets mount leaves the console free rather than mid-create.
    const identityPath = this.identityPathFor(intent);
    // A run in place signs with the identity its file names, which no
    // conversion replaces, so a run of a file signing with another identity is
    // refused whatever the intent says, unless that is the identity the console
    // shows.
    if (
      intent.mode !== "zeroSetup" &&
      inPlaceIdentityFile !== undefined &&
      !namesSigningIdentity(inPlaceIdentityFile, identityPath, this.dataRoot)
    )
      throw new MountedSigningIdentityMismatchError();
    // The folders this run syncs: a file run in place names its own.
    const sharedFolders: RunSharedFolders | undefined =
      intent.channel !== "filedrop"
        ? undefined
        : inPlace !== undefined
          ? inPlaceSharedFolders
          : {
              legs: this.rendezvousLegs(),
              retainFiles: intent.options?.retainFiles === true,
              ...(intent.options?.peerId !== undefined
                ? { peerId: intent.options.peerId }
                : {}),
            };
    const sharedFolderPaths = (sharedFolders?.legs ?? []).map(([dir]) => dir);
    // Refused rather than warned: the run would copy this party's long-lived
    // private key to the partner, and no wording recovers a disclosed key.
    // After the busy check, so a create posted to recover a lost attachment on
    // an occupied console meets the rejection that re-attaches it.
    if (
      intent.channel === "filedrop" &&
      this.runWouldPublishSigningIdentity(identityPath, sharedFolderPaths)
    )
      throw new JobSigningIdentityExposedError();
    // A run over a minted pair is not checked: the mint checked the credential
    // it wrote into that pair's alcove.yaml. A run in place is not checked:
    // its credential line is the operator's, which the load warns about.
    if (
      serverEntry !== undefined &&
      consoleOwnedCredentialField(
        runCredentials,
        runWorkdir,
        { folder: this.dataRoot, secrets: this.jobSecretsDir },
        [identityPath, signingIdentityPath(this.dataRoot)],
      ) !== undefined
    )
      throw new JobSftpCredentialConsoleOwnedError();
    this.slot = {
      phase: "starting",
      id,
      channel: intent.channel,
      runsInWorkingFolder:
        intent.channel === "webrtc" ||
        inPlace !== undefined ||
        pairToRunOver !== undefined ||
        isAcceptanceIntent(intent),
      sharedFolders: sharedFolderPaths,
    };

    let workdir: string | null = null;
    let pairCreated: WorkingFolderPair | undefined;
    let filesKept: ReadonlyArray<WorkingFolderExchangeFileName> = [];
    // Held from the accept until the run holds its pair, so clearing the
    // connection meanwhile leaves the credential that pair's file names.
    const acceptanceCredentialPath =
      isAcceptanceIntent(intent) &&
      intent.channel === "sftp" &&
      pairToRunOver === undefined
        ? this.authoredMaterializedCredentialPath
        : undefined;
    this.pendingPairCredentialPath = acceptanceCredentialPath;
    try {
      // Resolve the mounted input before creating the workdir, inside the try so a
      // rejection frees the slot and leaves nothing on disk.
      const mountedInputPath =
        intent.inputFile !== undefined
          ? this.resolveWorkInputPath(intent.inputFile)
          : undefined;
      let workingFolderPair = pairToRunOver;
      if (
        pairToRunOver !== undefined &&
        pairToRunOver.overKeptFiles !== true &&
        intent.channel === "webrtc"
      )
        await this.setPairAllowedRelays(pairToRunOver, intent.allowedRelays);
      if (isAcceptanceIntent(intent) && workingFolderPair === undefined) {
        if (mountedInputPath === undefined)
          throw new Error("an acceptance reached its files without an input");
        const accepted = await this.acceptIntoWorkingFolder(
          intent,
          this.acceptedConnection(intent, signalingServer, serverEntry),
          identityPath,
          mountedInputPath,
          acceptanceCredentialPath,
        );
        pairCreated = accepted.pair;
        filesKept = accepted.filesKept;
        workingFolderPair = pairCreated;
        // A kept alcove.yaml keeps its own connection, so the run signs in
        // with the credential it names, as a retry over the pair does.
        if (pairCreated.overKeptFiles === true && intent.channel === "sftp") {
          runCredentials = workingFolderServerCredentials(this.dataRoot);
          credentialPasted = this.namesPastedCredential(
            runCredentials,
            referenceBase,
          );
        }
      }
      const created = await createWorkdir(this.dataRoot, id);
      workdir = created.workdir;
      const started = await this.startJobInWorkdir(
        withOpenedPartnerPin(intent, opened?.document?.signing),
        id,
        created.workdir,
        serverEntry,
        {
          pasted: credentialPasted,
          fields: runCredentials,
          args: credentialArgs,
        },
        mountedInputPath,
        identityPath,
        mountedKeyPath,
        namesKeyStore,
        opened,
        workingFolderPair,
        sharedFolders,
      );
      if (workingFolderPair !== undefined) {
        this.holdPair(workingFolderPair);
        if (isAcceptanceIntent(intent))
          this.takeHeldInvitation(
            workingFolderPair,
            intent.invitationReference,
          );
      }
      return { id: started, filesKept: [...filesKept] };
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
      const reported =
        pairCreated !== undefined
          ? this.withCreatedPairRemoved(error, pairCreated)
          : error;
      if (workdir !== null)
        await removeWorkdir(workdir).catch((cleanupError: unknown) => {
          log.warn(
            "Could not remove the folder of an exchange that failed to start:",
            sanitizeErrorForDisplay(cleanupError),
          );
        });
      throw reported;
    } finally {
      this.pendingPairCredentialPath = undefined;
      this.releasePastedCredential(acceptanceCredentialPath);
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
   * The absolute path of the signing identity a request or an intent names: the
   * operator's configured location, or the console's default in the mounted data
   * root when it names none.
   *
   * A configured location resolves through its links
   * ({@link resolveSigningIdentityPath}), so the directory
   * {@link runWouldPublishSigningIdentity} compares is the one the key sits in
   * rather than the one a link to it sits in.
   *
   * @throws {SigningIdentityLocationError} when the location does not resolve in
   *   the secrets mount; the routes map it to a 400 naming the field.
   */
  private identityPathFor(intent: JobCreateIntent): string {
    return resolveSigningIdentityPath({
      dataRoot: this.dataRoot,
      secretsDir: this.jobSecretsDir,
      location:
        intent.mode !== "zeroSetup"
          ? intent.signing?.identityLocation
          : undefined,
    });
  }

  /**
   * Whether a filedrop run would publish this party's signing identity: an
   * identity file is at one of the paths below, and one of the run's shared
   * folders (`sharedFolders`: the console's mounts, or the folders a file run
   * in place names) IS or HOLDS the directory it sits in
   * ({@link signingIdentityDirectory}) -- the layout in which a key there is a
   * key the partner reads. A folder INSIDE that directory and a folder beside
   * it both hold nothing of it.
   *
   * Two paths are read, not one: the identity this run loads (`identityPath`),
   * and the console's default in the data root, which a run that configured a
   * location of its own leaves behind rather than moves. A key at either is a
   * key the sync copies, and the file is what the partner reads whether or not
   * this run is the one that loads it.
   *
   * A `certificate` run with no identity file publishes none either: the CLI
   * loads this party's identity from the path the console names and refuses the
   * run when nothing is there (`resolveSigningPersist` in `apps/cli`), so no run
   * creates the key it would go on to sync.
   *
   * Both halves are read per request rather than at boot: the mounts can be
   * re-pointed under a running console, and the identity is created between one
   * run and the next.
   *
   * A hold the comparison could not establish -- an unreadable path component,
   * or one host directory bound in at two container paths outside the ancestor
   * chain -- counts as no hold: a refusal is owed a positive finding, and the
   * console says what it cannot see beside the signing control instead.
   */
  private runWouldPublishSigningIdentity(
    identityPath: string,
    sharedFolders: ReadonlyArray<string>,
  ): boolean {
    return [identityPath, signingIdentityPath(this.dataRoot)].some(
      (candidate) =>
        signingIdentityExists(candidate) &&
        sharedFoldersHoldIdentityDirectory(sharedFolders, candidate),
    );
  }

  /**
   * Whether creating the identity now would write the private key into a folder
   * a live filedrop exchange is syncing to the partner: the slot holds a filedrop
   * run, no identity file is there yet, and one of that run's shared folders
   * holds the directory one would be created in.
   *
   * Asked of the path the create would land at, which is the console's default
   * in the data root: a configured location is read and never created
   * ({@link resolveSigningFingerprint}, apart from the file-removed exception
   * it documents), so no other path is ever written.
   *
   * Reading an identity already there is not this case -- the key is on disk
   * whatever this request does -- so only the create is refused, and only while
   * that run occupies the slot. With no run in the slot, or an sftp run in it,
   * the create proceeds: the console's default is that the key is created on
   * demand in the mounted working directory, and the create-time refusal is what
   * stops the run that would publish it.
   */
  private mintWouldLandInSyncedFolder(identityPath: string): boolean {
    return (
      this.slot?.channel === "filedrop" &&
      !signingIdentityExists(identityPath) &&
      sharedFoldersHoldIdentityDirectory(this.slot.sharedFolders, identityPath)
    );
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

  /** The invitation an acceptance's `invitationReference` names: the one the
   * console holds under it, else the one the held pair's latest exchange was
   * started from under it, which that start stopped holding. */
  private acceptedInvitation(
    invitationReference: string,
  ): HeldInvitation | undefined {
    const held = this.heldInvitations.get(invitationReference);
    if (held !== undefined) return held;
    const from = this.workingFolderPair?.acceptedFrom;
    return from?.invitationReference === invitationReference
      ? from.invitation
      : undefined;
  }

  /** Stop holding the invitation under `invitationReference`, which an
   * exchange over `pair` has started from, keeping it on `pair` for the
   * console to hold again where the pair is removed unchanged. */
  private takeHeldInvitation(
    pair: WorkingFolderPair,
    invitationReference: string,
  ): void {
    const held = this.heldInvitations.get(invitationReference);
    if (held === undefined) return;
    pair.acceptedFrom = { invitationReference, invitation: held };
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
   * pair's `alcove.yaml` by running `alcove config set` on it
   * ({@link runConfigSetChild}), removing the list where the intent states
   * none, so the run uses the list its review showed, and record the bytes
   * the file then holds as the pair's latest. The CLI leaves a file already
   * stating that list as it is.
   *
   * @throws {WorkingFolderFilesRefusedError} `present` where the file is not
   *   the bytes the pair's latest run left.
   * @throws {JobIntentUncomposableError} carrying the CLI's message when it
   *   refused the list.
   */
  private async setPairAllowedRelays(
    pair: WorkingFolderPair,
    allowedRelays: ReadonlyArray<string> | undefined,
  ): Promise<void> {
    const { latest } = pair;
    if (latest === undefined)
      throw new Error("a run reached the console's pair with no content held");
    const keyStored = latest.key === null;
    if (
      workingFolderExchangeFileDigests(this.dataRoot, keyStored)?.config !==
      latest.config
    )
      throw new WorkingFolderFilesRefusedError("present");
    const result = await this.runStoppableChild((stop) =>
      runConfigSetChild({
        binaryPath: this.binaryPath,
        configPath: workingFolderExchangeFilePaths(this.dataRoot).configPath,
        settings: { allowedRelays: allowedRelays ?? null },
        cwd: this.dataRoot,
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop,
      }),
    );
    if (result.kind === "refused")
      throw new JobIntentUncomposableError(
        refusalCliMessage(ALLOWED_RELAYS_REFUSED_MESSAGE, result.stderrTail) ??
          ALLOWED_RELAYS_REFUSED_MESSAGE,
      );
    if (result.kind === "failed")
      throw new Error("alcove config set did not complete");
    const written = workingFolderExchangeFileDigests(this.dataRoot, keyStored);
    if (written === undefined)
      throw new Error("alcove config set left no exchange files");
    pair.latest = { ...latest, config: written.config };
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
   * and on webrtc from the invitation's endpoint. It then runs
   * `alcove config set` on that `alcove.yaml` with this party's other choices
   * ({@link acceptanceConfigSet}). The console composes and edits neither
   * file. Where no pair results, nothing is left in the working folder,
   * unless the removal fails, which the error thrown names.
   *
   * Where either file is already in the working folder, the command runs
   * over the folder as it is, as it does on the command line: it takes the
   * invitation into a kept `alcove.yaml`, which keeps its connection and
   * settings, so no `alcove config set` runs and no server is compared, or
   * refuses. The console removes none of those files then, and `filesKept`
   * names them.
   *
   * @throws {AcceptanceRefusedError} when `alcove accept` or
   *   `alcove config set` exited non-zero.
   * @throws {AcceptanceFilesLeftError} when any other failure left files the
   *   console could not remove.
   * @throws {SignalingServerChangedError} when a webrtc invitation names
   *   another server or relay than the console holds.
   * @throws {JobIntentUncomposableError} when core refuses the configuration
   *   with this party's choices set in it, or the authored SFTP server has no
   *   `sftp://` URL form, which is checked before `alcove accept` runs.
   */
  private async acceptIntoWorkingFolder(
    intent: JobAcceptanceIntent,
    connection: AcceptedConnection,
    identityPath: string,
    inputPath: string,
    pastedCredentialPath: string | undefined,
  ): Promise<{
    pair: WorkingFolderPair;
    filesKept: ReadonlyArray<WorkingFolderExchangeFileName>;
  }> {
    const configSet = composedFromIntent(() =>
      acceptanceConfigSet(intent, connection, identityPath),
    );
    const connectionArgv = acceptedConnectionArgv(connection);
    const held = this.heldInvitations.get(intent.invitationReference);
    if (held === undefined) throw new InvitationNotHeldError();
    return this.runStoppableChild(async (stop) => {
      const invitationDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "alcove-accept-"),
      );
      try {
        const invitationPath = path.join(invitationDir, "invitation");
        fs.writeFileSync(invitationPath, held.invitationText, {
          flag: "wx",
          mode: 0o600,
        });
        const paths = workingFolderExchangeFilePaths(this.dataRoot);
        const kept = workingFolderExchangeFilesLeft(this.dataRoot);
        const result = await runAcceptChild({
          binaryPath: this.binaryPath,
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
          cwd: this.dataRoot,
          ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
          stop,
        });
        if (kept.length > 0) {
          try {
            return {
              pair: this.acceptedOverKeptFiles(result, kept, held.invitationId),
              filesKept: kept,
            };
          } catch (error) {
            throw this.withAcceptedFilesRemoved(error, kept);
          }
        }
        try {
          return {
            pair: await this.acceptedPair(
              result,
              held.invitationId,
              connection,
              configSet,
              pastedCredentialPath,
              stop,
            ),
            filesKept: [],
          };
        } catch (error) {
          throw this.withAcceptedFilesRemoved(error);
        }
      } finally {
        fs.rmSync(invitationDir, { recursive: true, force: true });
      }
    });
  }

  /** The pair an accept child took the invitation `invitationId` identifies
   * into, over the files `kept` names, which were in the working folder
   * before it ran: recorded as the CLI left them, and never removed. Where
   * the kept `alcove.yaml` names a `key_store`, the CLI saved the secret
   * there and wrote no key file, and its exit alone says the take
   * succeeded. */
  private acceptedOverKeptFiles(
    result: AcceptChildResult,
    kept: ReadonlyArray<WorkingFolderExchangeFileName>,
    invitationId: string,
  ): WorkingFolderPair {
    if (result.kind === "refused")
      throw new AcceptanceRefusedError(
        refusalCliMessage(ACCEPTANCE_REFUSED_MESSAGE, result.stderrTail),
        [],
        kept,
      );
    if (result.kind === "failed")
      throw new Error("alcove accept did not complete");
    const keyStored = workingFolderNamesKeyStore(this.dataRoot);
    const secret = keyStored
      ? undefined
      : workingFolderKeySecret(this.dataRoot);
    const written = workingFolderExchangeFileDigests(this.dataRoot, keyStored);
    if ((!keyStored && secret === undefined) || written === undefined)
      throw new Error("alcove accept left no key file");
    const pastedCredentialPath = this.keptPastedCredentialPath();
    return {
      minted: false,
      invitation: secret === undefined ? undefined : invitationIdOf(secret),
      acceptedInvitation: invitationId,
      overKeptFiles: true,
      keptFiles: [...kept],
      written,
      latest: written,
      ...(pastedCredentialPath !== undefined ? { pastedCredentialPath } : {}),
    };
  }

  /** The pair an accept child that exited 0 wrote, once `configSet` is
   * written into its `alcove.yaml` and, on webrtc, its server is held
   * against `held`. */
  private async acceptedPair(
    result: AcceptChildResult,
    invitationId: string,
    held: AcceptedConnection,
    configSet: AcceptanceConfigSet,
    pastedCredentialPath: string | undefined,
    stop: CapturedChildStop,
  ): Promise<WorkingFolderPair> {
    if (result.kind === "refused")
      throw new AcceptanceRefusedError(
        refusalCliMessage(ACCEPTANCE_REFUSED_MESSAGE, result.stderrTail),
      );
    if (result.kind === "failed")
      throw new Error("alcove accept did not complete");
    if (
      configSet.terms !== undefined ||
      configSet.identityFile !== undefined ||
      changesAnySetting(configSet.settings)
    ) {
      const set = await runConfigSetChild({
        binaryPath: this.binaryPath,
        configPath: workingFolderExchangeFilePaths(this.dataRoot).configPath,
        ...configSet,
        cwd: this.dataRoot,
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop,
      });
      if (set.kind === "refused")
        throw new AcceptanceRefusedError(
          refusalCliMessage(
            ACCEPTANCE_SETTINGS_REFUSED_MESSAGE,
            set.stderrTail,
          ),
        );
      if (set.kind === "failed")
        throw new Error("alcove config set did not complete");
    }
    const config = workingFolderConfigurationText(this.dataRoot);
    const { connection } = composedFromIntent(() =>
      parseExchangeSpec(
        parseSensitiveYaml(config, "the accepted exchange configuration"),
      ),
    );
    if (
      held.channel === "webrtc" &&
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
          held.signalingServer,
          "acceptor",
        ))
    )
      throw new SignalingServerChangedError();
    const secret = workingFolderKeySecret(this.dataRoot);
    const written = workingFolderExchangeFileDigests(this.dataRoot);
    if (secret === undefined || written === undefined)
      throw new Error("alcove accept wrote no key file");
    return {
      minted: false,
      invitation: invitationIdOf(secret),
      acceptedInvitation: invitationId,
      written,
      latest: written,
      ...(pastedCredentialPath !== undefined ? { pastedCredentialPath } : {}),
    };
  }

  /** `error`, an acceptance's that left no pair, once the files its child
   * wrote are removed, or naming those the removal left. A file `kept` names
   * was there before the child ran and is never removed. */
  private withAcceptedFilesRemoved(
    error: unknown,
    kept: ReadonlyArray<WorkingFolderExchangeFileName> = [],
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
        "Could not remove alcove.yaml and .alcove.key from the working folder after an acceptance:",
        sanitizeErrorForDisplay(cleanupError),
      );
      return withAcceptanceFilesLeft(
        error,
        workingFolderExchangeFilesLeft(this.dataRoot).filter(
          (name) => !kept.includes(name),
        ),
      );
    }
  }

  /** `error`, a create's that failed to start after its acceptance wrote
   * `pair`, once that pair is removed where unchanged, or, where the accept
   * ran over kept files, the files it wrote are removed and the kept ones
   * stay; or naming the files the removal left. */
  private withCreatedPairRemoved(
    error: unknown,
    pair: WorkingFolderPair,
  ): unknown {
    if (pair.overKeptFiles === true)
      return pair.keptFiles === undefined
        ? error
        : this.withAcceptedFilesRemoved(error, pair.keptFiles);
    try {
      if (
        !removeUnchangedWorkingFolderExchangeFiles(
          this.dataRoot,
          pair.written,
        ) &&
        workingFolderExchangeFilesPresent(this.dataRoot)
      )
        log.info(
          "Left alcove.yaml and .alcove.key in the working folder after an exchange failed to start: they changed since the acceptance wrote them.",
        );
      return error;
    } catch (cleanupError) {
      log.warn(
        "Could not remove alcove.yaml and .alcove.key from the working folder after an exchange failed to start:",
        sanitizeErrorForDisplay(cleanupError),
      );
      return withAcceptanceFilesLeft(
        error,
        workingFolderExchangeFilesLeft(this.dataRoot),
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
   * @throws {InvitationFilesLeftError} when any other failure left files the
   *   console could not remove.
   */
  async mintInvitation(
    request: JobInvitationRequest,
  ): Promise<MintedConsoleInvitation> {
    if (this.slot !== null) throw new ExchangeBusyError(this.slotId()!);
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
    this.refuseWhileWorkingFolderFilesHeld();
    const identityPath = resolveSigningIdentityPath({
      dataRoot: this.dataRoot,
      secretsDir: this.jobSecretsDir,
      location: request.signing?.identityLocation,
    });
    const pastedCredentialPath =
      request.channel === "sftp" && request.commandLineServer === undefined
        ? this.authoredMaterializedCredentialPath
        : undefined;
    const inputPath = this.resolveWorkInputPath(request.inputFile);
    const folderNames =
      request.channel === "filedrop" ? this.invitationFolderNames() : undefined;
    const { lifetimeSeconds } = request;
    this.pendingPairCredentialPath = pastedCredentialPath;
    try {
      return await this.mintOverConfiguration(
        () => this.mintedConfiguration(request, identityPath),
        inputPath,
        lifetimeSeconds,
        folderNames,
        pastedCredentialPath,
      );
    } finally {
      this.pendingPairCredentialPath = undefined;
      this.releasePastedCredential(pastedCredentialPath);
    }
  }

  /** Write the `alcove.yaml` `compose` gives where none is there and run
   * `alcove invite` over the working folder's, removing what the mint wrote
   * where no invitation results. Over a kept `alcove.yaml` nothing is
   * composed, so the request's connection and settings are not checked. A
   * file already there is never removed. */
  private mintOverConfiguration(
    compose: () => string,
    inputPath: string,
    lifetimeSeconds: number,
    folderNames:
      { folderName?: string; outboundFolderName?: string } | undefined,
    pastedCredentialPath: string | undefined,
  ): Promise<MintedConsoleInvitation> {
    return this.runSingleFlight("invite", async (stop) => {
      const kept = workingFolderExchangeFilesLeft(this.dataRoot);
      const configWritten =
        !kept.includes(JOB_FILE_NAMES.config) &&
        createWorkingFolderConfiguration(this.dataRoot, compose());
      if (!configWritten && !kept.includes(JOB_FILE_NAMES.config))
        kept.push(JOB_FILE_NAMES.config);
      try {
        const { token } = await this.runInviteOverConfiguration(
          inputPath,
          lifetimeSeconds,
          stop,
          folderNames,
          configWritten
            ? { pastedCredentialPath, overKeptFiles: false }
            : {
                pastedCredentialPath: this.keptPastedCredentialPath(),
                overKeptFiles: true,
              },
        );
        if (configWritten) return { token, filesKept: [...kept] };
        const locklessRendezvous = workingFolderLocklessRendezvous(
          this.dataRoot,
        );
        return {
          token,
          filesKept: [...kept],
          ...(locklessRendezvous !== undefined ? { locklessRendezvous } : {}),
        };
      } catch (error) {
        const keptError =
          error instanceof InvitationRefusedError
            ? new InvitationRefusedError(error.cliMessage, [], kept)
            : error;
        const written = [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key].filter(
          (name) => !kept.includes(name),
        );
        try {
          removeWorkingFolderExchangeFiles(this.dataRoot, written);
        } catch (cleanupError) {
          log.warn(
            "Could not remove alcove.yaml and .alcove.key from the working folder after alcove invite created no invitation:",
            sanitizeErrorForDisplay(cleanupError),
          );
          throw withFilesLeft(
            keptError,
            workingFolderExchangeFilesLeft(this.dataRoot).filter(
              (name) => !kept.includes(name),
            ),
          );
        }
        throw keptError;
      }
    });
  }

  /**
   * The `alcove.yaml` a mint writes, composed from the request as the run's
   * own configuration is: a webrtc one dials the coordination server the
   * console holds and the page showed; an sftp one names the connection the
   * console holds, or the command-line run's server; a filedrop one names
   * the console's mounted shared folder.
   */
  private mintedConfiguration(
    request: JobInvitationRequest,
    identityPath: string,
  ): string {
    if (request.channel === "webrtc") {
      const authored = this.authoredSignalingServer;
      if (authored === undefined) throw new SignalingServerUnavailableError();
      if (
        request.signalingServer === undefined ||
        !namesSignalingServer(request.signalingServer, authored, "inviter")
      )
        throw new SignalingServerChangedError();
      const intent: JobWebrtcExchangeIntent & { side: "inviter" } = {
        mode: "exchange",
        ...request,
      };
      return composedFromIntent(() =>
        composeWebrtcConfigDocument(intent, authored, identityPath),
      );
    }
    if (request.channel === "sftp") {
      const { commandLineServer, ...settings } = request;
      const intent = { mode: "exchange" as const, ...settings };
      if (commandLineServer !== undefined)
        return composedFromIntent(() =>
          serializeExchangeDocument(
            composeCommandLineSftpConfigSpec(
              intent,
              commandLineServer,
              identityPath,
            ),
          ),
        );
      const serverEntry = this.authoredSftpServer;
      if (serverEntry === undefined) throw new SftpUnavailableError();
      // Every run of the invitation uses the credential this alcove.yaml
      // names, whatever connection the console holds by then.
      if (
        consoleOwnedCredentialField(
          serverEntry,
          this.dataRoot,
          { folder: this.dataRoot, secrets: this.jobSecretsDir },
          [identityPath, signingIdentityPath(this.dataRoot)],
        ) !== undefined
      )
        throw new JobSftpCredentialConsoleOwnedError();
      return composedFromIntent(() =>
        serializeExchangeDocument(
          composeSftpConfigSpec(intent, serverEntry, identityPath),
        ),
      );
    }
    const rendezvousDir = this.jobRendezvousDir;
    if (rendezvousDir === undefined || this.jobRendezvousProblem !== undefined)
      throw new JobRendezvousUnavailableError();
    if (
      this.jobRendezvousOutboundDir !== undefined &&
      request.options?.retainFiles !== true
    )
      throw new JobRendezvousRetainRequiredError();
    const intent = { mode: "exchange" as const, ...request };
    return composedFromIntent(() =>
      serializeExchangeDocument(
        composeFiledropConfigSpec(
          intent,
          rendezvousDir,
          this.jobRendezvousOutboundDir,
          identityPath,
        ),
      ),
    );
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
   * token it printed against the key it wrote, and hold the pair. */
  private async runInviteOverConfiguration(
    inputPath: string,
    lifetimeSeconds: number,
    stop: CapturedChildStop,
    folderNames:
      { folderName?: string; outboundFolderName?: string } | undefined,
    {
      pastedCredentialPath,
      overKeptFiles,
    }: { pastedCredentialPath: string | undefined; overKeptFiles: boolean },
  ): Promise<{ token: string }> {
    const paths = workingFolderExchangeFilePaths(this.dataRoot);
    const result = await runInviteChild({
      binaryPath: this.binaryPath,
      configPath: paths.configPath,
      keyPath: paths.keyPath,
      lifetimeSeconds,
      inputPath,
      ...(folderNames !== undefined ? { folderNames } : {}),
      cwd: this.dataRoot,
      ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
      stop,
    });
    if (result.kind === "refused")
      throw new InvitationRefusedError(
        refusalCliMessage(INVITATION_REFUSED_MESSAGE, result.stderrTail),
      );
    if (result.kind === "failed")
      throw new Error("alcove invite did not complete");
    // Over a kept alcove.yaml naming a key_store the CLI saved the secret
    // there and wrote no key file, so only its token states the secret.
    const keyStored =
      overKeptFiles && workingFolderNamesKeyStore(this.dataRoot);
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
    this.holdPair({
      minted: true,
      invitation: invitationIdOf(secret),
      ...(overKeptFiles ? { overKeptFiles } : {}),
      written,
      latest: written,
      ...(pastedCredentialPath !== undefined ? { pastedCredentialPath } : {}),
    });
    return { token: result.token };
  }

  /** The pasted credential of the pair held now, which a kept `alcove.yaml`
   * that pair's create wrote may still name, so a pair taken over it keeps
   * that file. */
  private keptPastedCredentialPath(): string | undefined {
    return this.workingFolderPair?.pastedCredentialPath;
  }

  /**
   * Remove the working folder's pair `pair` describes where both files still
   * have the bytes written when it was created, which a run that never
   * reached its partner leaves. Anything else is left in place, and the log
   * says so.
   */
  private removeUnchangedPair(pair: WorkingFolderPair, outcome: string): void {
    let removed: boolean;
    try {
      removed = removeUnchangedWorkingFolderExchangeFiles(
        this.dataRoot,
        pair.written,
      );
    } catch (error) {
      log.warn(
        `Could not remove alcove.yaml and .alcove.key from the working folder after an exchange ${outcome}:`,
        sanitizeErrorForDisplay(error),
      );
      return;
    }
    if (removed) {
      if (this.workingFolderPair === pair) this.holdPair(undefined);
      if (pair.acceptedFrom !== undefined)
        this.heldInvitations.restore(
          pair.acceptedFrom.invitationReference,
          pair.acceptedFrom.invitation,
        );
    } else if (workingFolderExchangeFilesPresent(this.dataRoot))
      log.info(
        `Left alcove.yaml and .alcove.key in the working folder after an exchange ${outcome}: they changed since the exchange started.`,
      );
  }

  /**
   * Handle the pair of a discarded run: an acceptor's is removed where
   * unchanged ({@link removeUnchangedPair}), unless a child holds the files
   * ({@link workingFolderFilesHolder}) or `alcove accept` took it into kept
   * files; a minted invitation's stays, as `alcove invite`'s files do, for a
   * retry to run over.
   */
  private discardPair(pair: WorkingFolderPair): void {
    if (pair.minted) return;
    if (pair.overKeptFiles === true) {
      log.info(
        "Left alcove.yaml and .alcove.key in the working folder after an exchange was discarded: the acceptance ran over files already there.",
      );
      return;
    }
    if (this.workingFolderFilesHolder() !== undefined) {
      log.info(
        "Left alcove.yaml and .alcove.key in the working folder after an exchange was discarded: the console was changing them.",
      );
      return;
    }
    this.removeUnchangedPair(pair, "was discarded");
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
    switch (this.workingFolderFilesHolder()) {
      case "invite":
        throw new InvitationMintBusyError();
      case "configSave":
        throw new ConfigurationSaveBusyError();
      case "termsApply":
        throw new TermsApplyBusyError();
      case "termsUpdate":
        throw new TermsUpdateBusyError();
      case undefined:
        return;
    }
  }

  /**
   * Resolve an `inputFile` reference to the mounted path the CLI reads in place,
   * before any filesystem work: an unset directory, or a name that resolves to no
   * regular file, is {@link JobInputNotFoundError} -- mapped by the route to a 400.
   * The mounted directory is the operator's own read-only data.
   */
  private resolveWorkInputPath(inputFile: JobInputFileReference): string {
    if (this.jobInputDir === undefined) throw new JobInputNotFoundError();
    return jobInputFilePath(this.jobInputDir, inputFile.name);
  }

  /** The path of the input folder's file `name` when the input listing
   * offers it ({@link listedJobInputFilePath}), else undefined. */
  private resolveListedInputPath(name: string): string | undefined {
    if (this.jobInputDir === undefined) return undefined;
    try {
      return listedJobInputFilePath(
        this.jobInputDir,
        name,
        this.referencedCredentialPaths(),
      );
    } catch (error) {
      if (error instanceof JobInputNotFoundError) return undefined;
      throw error;
    }
  }

  /**
   * Validate and hold an in-app authored SFTP connection in console
   * memory until it is cleared, replaced, an SFTP invitation is opened, or the
   * console restarts, via {@link validateAuthoredSftpServer}. A validation failure
   * throws before the slot is touched, so a rejected body never replaces a
   * previously authored connection. A `mountRef` credential locator is
   * resolved against the secrets mount here, and a `raw` (pasted) credential
   * is materialized to the server-owned scratch file. Returns the
   * credential-free projection of the now-effective connection.
   */
  authorSftpServer(rawBody: unknown): SftpConnectionProjection {
    const result = validateAuthoredSftpServer(
      rawBody,
      this.dataRoot,
      this.rendezvousLegs().map(([dir]) => dir),
      this.jobSecretsDir,
      this.credentialScratchDir,
    );
    // Adopt only after validation succeeds: drop the prior connection's
    // materialized secret (if any) so a re-author never orphans a scratch file.
    this.discardMaterializedCredential();
    this.authoredSftpServer = result.entry;
    this.authoredCredentialWarnings = result.credentialWarnings;
    this.authoredMaterializedCredentialPath = result.materializedCredentialPath;
    return this.sftpProjection()!;
  }

  /**
   * Validate and hold the coordination server a webrtc job dials, resolving
   * a web app's address through the server it publishes
   * ({@link resolveAuthoredSignalingServer}). A refused body leaves the
   * setting as it was, as does a body whose read a later request overtook.
   * Returns the now-effective projection.
   *
   * @throws {SignalingServerAuthoringSupersededError} when a later `PUT` or
   *   `DELETE` took effect during the read.
   */
  async authorSignalingServer(
    rawBody: unknown,
  ): Promise<SignalingServerProjection> {
    const ticket = ++this.signalingAuthoringLatestTicket;
    const { server, warnings } = await resolveAuthoredSignalingServer(rawBody);
    if (this.signalingAuthoringCommittedTicket > ticket)
      throw new SignalingServerAuthoringSupersededError();
    this.signalingAuthoringCommittedTicket = ticket;
    this.authoredSignalingServer = server;
    this.authoredSignalingWarnings = warnings;
    return this.signalingServerProjection()!;
  }

  /** Forget the authored coordination server. Idempotent. */
  clearAuthoredSignalingServer(): void {
    this.signalingAuthoringLatestTicket++;
    this.signalingAuthoringCommittedTicket =
      this.signalingAuthoringLatestTicket;
    this.authoredSignalingServer = undefined;
    this.authoredSignalingWarnings = [];
  }

  /** The projection of the authored coordination server for `GET
   * /api/jobs/webrtc`, or null when none is authored. */
  signalingServerProjection(): SignalingServerProjection | null {
    const server = this.authoredSignalingServer;
    if (server === undefined) return null;
    return {
      host: server.host,
      ...(server.port !== undefined ? { port: server.port } : {}),
      path: server.path,
      secure: server.secure,
      ...(server.webAppOrigin !== undefined
        ? { webAppOrigin: server.webAppOrigin }
        : {}),
      ...(server.invitationRelay !== undefined
        ? { invitationRelay: server.invitationRelay }
        : {}),
      ...(server.ownRelay !== undefined ? { ownRelay: server.ownRelay } : {}),
      warnings: this.authoredSignalingWarnings,
    };
  }

  /** Forget the in-app authored SFTP connection and its warnings, deleting any
   * materialized pasted credential no held pair names. Idempotent. */
  clearAuthoredSftpServer(): void {
    this.discardMaterializedCredential();
    this.authoredSftpServer = undefined;
    this.authoredCredentialWarnings = [];
  }

  /**
   * Hold a credential for the next run in place of the opened sftp
   * configuration, for the credential field `setting` names as the file
   * spells it, replacing any held for it. Refused unless `alcove.yaml` runs
   * in place over sftp and names that field with a file the run cannot read.
   * Returns the fields held, as the file spells them, and the new
   * credential's containment warnings; never a path or a value.
   *
   * @throws {JobApiConfigError} naming the setting, never a value or a path.
   */
  supplyServerCredential(rawBody: unknown): {
    supplied: Array<string>;
    warnings: Array<string>;
  } {
    const body =
      rawBody !== null && typeof rawBody === "object" && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>)
        : {};
    const field = CREDENTIAL_FILE_FIELDS.find(
      (candidate) =>
        CREDENTIAL_FILE_FIELD_SPELLINGS[candidate].yamlPath === body.setting,
    );
    if (field === undefined)
      throw new JobApiConfigError(
        "setting must name a credential field of connection.server",
      );
    const setting = CREDENTIAL_FILE_FIELD_SPELLINGS[field].yamlPath;
    const mounted = mountedInPlaceConfiguration(this.dataRoot, "sftp");
    if (mounted === undefined)
      throw new JobApiConfigError(SUPPLIED_CREDENTIAL_NOT_OPEN_MESSAGE);
    if (mounted.serverCredentials[field] === undefined)
      throw new JobApiConfigError(
        `alcove.yaml does not set ${setting}, so the run does not use it.`,
      );
    if (
      !unreadableCredentialFields(
        mounted.serverCredentials,
        this.dataRoot,
      ).includes(field)
    )
      throw new JobApiConfigError(
        `The run can read the file ${setting} names, so the console does ` +
          "not ask for it. Open the configuration again.",
      );
    const supplied = validateSuppliedCredential(field, body.credential, {
      dataRoot: this.dataRoot,
      rendezvousDirs: this.rendezvousLegs().map(([dir]) => dir),
      ...(this.jobSecretsDir !== undefined
        ? { secretsDir: this.jobSecretsDir }
        : {}),
      ...(this.credentialScratchDir !== undefined
        ? { scratchDir: this.credentialScratchDir }
        : {}),
      identityPaths: [signingIdentityPath(this.dataRoot)],
    });
    this.dropSuppliedServerCredential(field);
    this.suppliedServerCredentials.set(field, {
      ...supplied,
      serverIdentity: mounted.serverIdentity,
    });
    return {
      supplied: this.suppliedCredentialSettings(),
      warnings: supplied.warnings,
    };
  }

  /** Drop every credential held for a run in place, deleting each one a
   * paste was written to. Idempotent. */
  clearSuppliedServerCredentials(): void {
    for (const field of CREDENTIAL_FILE_FIELDS)
      this.dropSuppliedServerCredential(field);
  }

  /** Drop the credential held for `field`, deleting the file a paste was
   * written to. */
  private dropSuppliedServerCredential(field: CredentialFileField): void {
    const held = this.suppliedServerCredentials.get(field);
    this.suppliedServerCredentials.delete(field);
    if (held?.materializedPath !== undefined)
      removeSftpCredentialFile(held.materializedPath);
  }

  /** The fields a credential is held for, as the file spells them. */
  private suppliedCredentialSettings(): Array<string> {
    return CREDENTIAL_FILE_FIELDS.filter((field) =>
      this.suppliedServerCredentials.has(field),
    ).map((field) => CREDENTIAL_FILE_FIELD_SPELLINGS[field].yamlPath);
  }

  /**
   * The `--server-*=@<path>` tokens a run in place of a file stating
   * `credentials` passes: one for each field whose file the run cannot read
   * now and for which a credential is held. A field the run can read, or one
   * the file does not set, takes none, so the run's sign-in method is always
   * the file's. A credential belongs to the server the file named when it was
   * supplied: where the file names another now, the run is refused and the
   * credential stays held, so the refusal holds until the operator opens the
   * configuration again, which drops it ({@link openMountedConfiguration}).
   *
   * @throws {HeldCredentialServerChangedError} as above.
   */
  private suppliedCredentialArgv(
    credentials: Partial<Record<CredentialFileField, string>>,
    serverIdentity: string | undefined,
    server: RefusedSftpServer | undefined,
  ): Array<string> {
    const suppliedForAnotherServer = [
      ...this.suppliedServerCredentials.values(),
    ].some((held) => held.serverIdentity !== serverIdentity);
    if (suppliedForAnotherServer)
      throw new HeldCredentialServerChangedError(server);
    return unreadableCredentialFields(credentials, this.dataRoot).flatMap(
      (field) => {
        const held = this.suppliedServerCredentials.get(field);
        return held === undefined
          ? []
          : [
              `${CREDENTIAL_FILE_FIELD_SPELLINGS[field].flag}=${held.reference}`,
            ];
      },
    );
  }

  /** Drop the authored connection's materialized pasted credential, if it holds
   * one, deleting it unless a held pair or a mint or an acceptance in progress
   * names it ({@link releasePastedCredential}). A no-op for a file-reference
   * credential (the operator's own file is never touched). */
  private discardMaterializedCredential(): void {
    const released = this.authoredMaterializedCredentialPath;
    this.authoredMaterializedCredentialPath = undefined;
    this.releasePastedCredential(released);
  }

  /** Delete the pasted credential at `filePath` unless the authored
   * connection, the held pair, or a mint or an acceptance in progress still
   * names it. */
  private releasePastedCredential(filePath: string | undefined): void {
    if (
      filePath === undefined ||
      filePath === this.authoredMaterializedCredentialPath ||
      filePath === this.workingFolderPair?.pastedCredentialPath ||
      filePath === this.pendingPairCredentialPath
    )
      return;
    removeSftpCredentialFile(filePath);
  }

  /** Hold `pair` as the working folder's, or none, deleting the pasted
   * credential of the pair it replaces where nothing else names it. */
  private holdPair(pair: WorkingFolderPair | undefined): void {
    const previous = this.workingFolderPair;
    this.workingFolderPair = pair;
    if (previous !== pair)
      this.releasePastedCredential(previous?.pastedCredentialPath);
  }

  /** Whether any credential `@path` among `credentials`, opened from
   * `referenceBase` ({@link credentialReferencePath}), is a file in the
   * pasted-credential scratch directory. */
  private namesPastedCredential(
    credentials: Partial<Record<CredentialFileField, string>>,
    referenceBase: string,
  ): boolean {
    const scratchDir = this.credentialScratchDir;
    if (scratchDir === undefined) return false;
    return CREDENTIAL_FILE_FIELDS.some((field) => {
      const filePath = credentialReferencePath(
        credentials[field],
        referenceBase,
      );
      return (
        filePath !== undefined &&
        isPathWithin(scratchDir, filePath, "strictly-under")
      );
    });
  }

  /** The credential and signing-identity files the authored connection and
   * the opened configuration reference, which the input listing leaves out
   * ({@link referencedCredentialPaths}). */
  referencedCredentialPaths(): Set<string> {
    return referencedCredentialPaths(
      this.dataRoot,
      this.authoredSftpServer,
      this.openedConfiguration?.document,
    );
  }

  /**
   * The credential-free projection of the authored SFTP connection for
   * `GET /api/jobs/sftp`, or null when none is authored. Explicitly mapped
   * field-by-field (never a spread) so only the locator fields {host, port, and
   * whichever remote-directory form the entry holds}, the warnings, and the
   * direct-run refusal token can ever cross the response boundary.
   */
  sftpProjection(): SftpConnectionProjection | null {
    const entry = this.authoredSftpServer;
    if (entry === undefined) return null;
    const projection: SftpConnectionProjection = { host: entry.host };
    if (entry.port !== undefined) projection.port = entry.port;
    if (entry.path !== undefined) projection.path = entry.path;
    if (entry.inboundPath !== undefined)
      projection.inboundPath = entry.inboundPath;
    if (entry.outboundPath !== undefined)
      projection.outboundPath = entry.outboundPath;
    projection.credentialWarnings = this.authoredCredentialWarnings;
    const { refusal } = zeroSetupSftpCheck(entry);
    if (refusal !== undefined) projection.zeroSetupRefusal = refusal;
    return projection;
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
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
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

  /**
   * What a relay check of the working folder's `alcove.yaml` and `.alcove.key`
   * would contact, or why there is nothing to check ({@link relayCheckOffer}).
   * Reads the folder and contacts nothing.
   */
  relayCheckOffer(): RelayCheckOffer {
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
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
    if (this.singleFlightsRunning.has("relayCheck"))
      throw new RelayCheckBusyError();
    const running = this.activeSlotRecord();
    if (
      this.slot?.phase === "starting" ||
      (running !== null && running.terminal === null)
    )
      return { kind: "exchange-running" };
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
   * Run `alcove receipt verify` over the files `request` names in the working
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
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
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
      const stop =
        requestSignal === undefined
          ? shutdownStop
          : {
              signal: AbortSignal.any([shutdownStop.signal, requestSignal]),
              sigkillGraceMs: shutdownStop.sigkillGraceMs,
            };
      return runVerifyChild({
        binaryPath: this.binaryPath,
        files,
        partnerFingerprints: request.partnerFingerprints ?? [],
        ...(request.csvDelimiter !== undefined
          ? { csvDelimiter: request.csvDelimiter }
          : {}),
        cwd: this.dataRoot,
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop,
      });
    });
  }

  /**
   * Create-or-reuse this party's signing identity and return its
   * fingerprint, by spawning the CLI's `identity fingerprint` subcommand
   * against the mounted identity file.
   *
   * `identityLabel` is the operator's `linkage_terms.identity`, bound into a
   * new identity and ignored (with the CLI's own warning) when one already
   * exists; `exportCertificate` additionally writes the public certificate to
   * a second fixed name in the same mount. The manager owns both paths, so no
   * request value is ever a path.
   *
   * Single-flight ({@link runSingleFlight}): a concurrent request is
   * {@link SigningFingerprintBusyError} (a 409) rather than a second child
   * racing the same file.
   *
   * Creating the identity is answered `syncing` -- no child runs -- while a
   * filedrop exchange occupies the exchange slot and its rendezvous holds the
   * directory the key would be written into
   * ({@link mintWouldLandInSyncedFolder}); the run's own create-time refusal
   * cannot see a key that did not exist when it started.
   *
   * `identityLocation` is the operator's own location, or absent for the
   * console's default. Creation happens at the DEFAULT only: a location the
   * operator picked is one the console reads, so nothing there is answered
   * `absent` rather than minted. The console writes nowhere but the data root
   * except through the window below, and the operator's own mount is where they
   * keep a key they minted themselves, read-only if they chose.
   *
   * Whether anything is there is asked of what the picked path names at its END
   * ({@link signingIdentityTargetExists}): a link with nothing at its end is a
   * name the child would create THROUGH, so it is answered `absent` and no child
   * runs. That check and the child's load are two steps, so a file removed
   * between them is created by the child at the picked path -- the one write
   * into the operator's own mount, closed by mounting it read-only.
   *
   * With `upgrade` the child runs `alcove identity fingerprint --upgrade`
   * instead, at the default location only: a picked location is one the console
   * reads, so its upgrade is the operator's command-line action.
   *
   * @throws {SigningIdentityLocationError} when `identityLocation` does not
   *   resolve in the secrets mount.
   */
  async resolveSigningFingerprint(
    args: { exportCertificate: boolean } & (
      | {
          identityLabel: string;
          upgrade?: false;
          identityLocation?: JobSigningIdentityLocation;
        }
      | { upgrade: true }
    ),
  ): Promise<SigningFingerprintResult> {
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
    if (this.singleFlightsRunning.has("signingFingerprint"))
      throw new SigningFingerprintBusyError();
    const identityLocation =
      args.upgrade === true ? undefined : args.identityLocation;
    const identityPath = resolveSigningIdentityPath({
      dataRoot: this.dataRoot,
      secretsDir: this.jobSecretsDir,
      location: identityLocation,
    });
    if (identityLocation !== undefined) {
      if (!signingIdentityTargetExists(identityPath)) return { kind: "absent" };
    } else if (this.mintWouldLandInSyncedFolder(identityPath))
      return { kind: "syncing" };
    return this.runSingleFlight("signingFingerprint", (stop) =>
      runSigningFingerprint({
        binaryPath: this.binaryPath,
        dataRoot: this.dataRoot,
        identityPath,
        ...(args.upgrade === true
          ? { upgrade: true as const }
          : { identityLabel: args.identityLabel }),
        ...(args.exportCertificate
          ? { exportPath: signingCertificatePath(this.dataRoot) }
          : {}),
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop,
      }),
    );
  }

  private async startJobInWorkdir(
    intent: ComposedJobIntent,
    id: string,
    workdir: string,
    serverEntry: JobSftpServerEntry | undefined,
    credential: {
      pasted: boolean;
      fields: Partial<Record<CredentialFileField, string>>;
      /** The `--server-*` tokens carrying supplied credentials
       * ({@link suppliedCredentialArgv}). */
      args: Array<string>;
    },
    mountedInputPath: string | undefined,
    identityPath: string,
    mountedKeyPath: string | undefined,
    namesKeyStore: boolean,
    opened: OpenedMountedConfiguration | undefined,
    workingFolderPair: WorkingFolderPair | undefined,
    sharedFolders: RunSharedFolders | undefined,
  ): Promise<string> {
    // Exchange composes a config document into the workdir, and a key file
    // beside it unless the run uses the one beside the opened configuration;
    // zero-setup writes NEITHER -- its connection rides argv and it has no
    // shared secret, so the workdir holds only input (when inline) and the run's
    // own artifacts. A webrtc run, a run of an opened file, an acceptance,
    // and an inviter's run over its minted pair write neither there: each
    // runs on the working folder's pair, the console's or the one the
    // operator opened.
    const runsFileInPlace =
      intent.mode !== "zeroSetup" &&
      intent.mountedConfigurationOpened === true &&
      runsInPlace(intent.channel);
    const runsInWorkingFolder =
      intent.channel === "webrtc" ||
      workingFolderPair !== undefined ||
      runsFileInPlace;
    let exchangeDocuments: ExchangeFilePaths | undefined;
    if (runsInWorkingFolder)
      exchangeDocuments = workingFolderExchangeFilePaths(this.dataRoot);
    else if (isAcceptanceIntent(intent))
      throw new Error("an acceptance reached its run without its pair");
    else if (intent.mode !== "zeroSetup")
      exchangeDocuments = await this.writeExchangeDocuments(
        intent,
        workdir,
        serverEntry,
        identityPath,
        mountedKeyPath,
        opened?.document?.keyStore,
      );

    const inputPath = await this.writeJobInput(
      intent,
      workdir,
      mountedInputPath,
    );
    const logPath =
      intent.diagnosticRun === true
        ? workdirArtifactPath(workdir, JOB_FILE_NAMES.log)
        : null;
    // The hand-off's merge base is the document the operator opened, as the
    // open read it, so a run authored here from scratch takes no held setting
    // from a configuration sitting in the mount that nobody read, and a file
    // changed since the open is reported rather than exported.
    const runsOpenedConfiguration =
      intent.mode !== "zeroSetup" && intent.mountedConfigurationOpened === true;
    const mountedDocument = opened?.document;
    const openedConfigurationNotice =
      runsOpenedConfiguration && !runsInWorkingFolder
        ? openedConfigurationWarning(this.dataRoot, opened)
        : undefined;
    // A pair the CLI took into kept files runs that file's settings, which
    // the review's need not match, so its hand-off is built from the file.
    const keptDocument =
      workingFolderPair?.overKeptFiles === true
        ? parseExchangeSpec(
            parseSensitiveYaml(
              workingFolderConfigurationText(this.dataRoot),
              "the working folder's exchange configuration",
            ),
          )
        : undefined;
    // Only a certificate-mode exchange writes one. A zero-setup run composes no
    // config at all, so it has no signing block and never signs. A run over
    // kept files signs, and holds a pin, as that file says at run start.
    const receiptRequested =
      keptDocument !== undefined
        ? keptDocument.signing?.mode === "certificate"
        : intent.mode !== "zeroSetup" && intent.signing?.mode === "certificate";
    const partnerFingerprintPinnedAtCreation =
      keptDocument !== undefined
        ? keptDocument.signing?.partnerFingerprint !== undefined
        : intent.mode !== "zeroSetup" &&
          intent.signing?.partnerFingerprint !== undefined;
    const handoff = composedFromIntent(() =>
      buildJobHandoff(intent, serverEntry, {
        credentialPasted: credential.pasted,
        filedropSplit:
          runsFileInPlace && sharedFolders !== undefined
            ? sharedFolders.legs.some(([, leg]) => leg === "inbound")
            : this.jobRendezvousOutboundDir !== undefined,
        ...(runsInWorkingFolder
          ? {
              workingFolder: {
                credentials: credential.fields,
                ...(keptDocument !== undefined
                  ? { document: keptDocument }
                  : {}),
              },
            }
          : {}),
        keyFileBesideConfiguration:
          mountedKeyPath !== undefined || workingFolderPair !== undefined,
        keyStoreNamed: namesKeyStore,
        ...(mountedDocument !== undefined
          ? {
              mountedDocument,
              mountedDocumentConverted:
                intent.mode !== "zeroSetup" &&
                intent.mountedConfigurationConverted === true,
            }
          : {}),
      }),
    );

    const record: JobRecord = {
      id,
      workdir,
      runStamp: null,
      runStampResolved: false,
      logPath,
      receiptRequested,
      partnerFingerprintPinnedAtCreation,
      exchangeFiles: exchangeDocuments ?? null,
      workingFolderPair: workingFolderPair ?? null,
      runsInWorkingFolder,
      status: "running",
      events: [],
      lastEventId: 0,
      terminalEmitted: false,
      transportTeardownOverran: false,
      terminal: null,
      handle: null,
      listeners: new Set(),
      cancelTimers: [],
      handoff,
      termsProposalBasis:
        mountedKeyPath !== undefined
          ? { keyPath: mountedKeyPath, openedSource: opened?.source }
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
      runsInWorkingFolder,
      sharedFolders: (sharedFolders?.legs ?? []).map(([dir]) => dir),
    };

    // One value for the preflight's recovery copy and for what the child is told
    // to do, so the notice cannot send the operator to a control this very launch
    // already has.
    const sweepExchangeFiles = intent.sweepExchangeFiles === true;

    if (openedConfigurationNotice !== undefined)
      this.appendEvent(
        record,
        buildSynthesizedWarningEvent(
          "relayOpenedConfigurationChanged",
          openedConfigurationNotice,
        ),
      );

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

    if (this.shuttingDown) throw new ConsoleShuttingDownError();
    record.handle = this.spawnForMode(intent, {
      exchangeDocuments,
      serverEntry,
      inputPath,
      workdir,
      // The operator's own file runs from the working folder, as `alcove
      // exchange` run there does, so a relative path it names resolves there;
      // the run's files still go to the job's folder, its output folder.
      ...(runsFileInPlace ? { cwd: this.dataRoot } : {}),
      credentialArgs: credential.args,
      eventStream: intent.eventStream ?? true,
      runControls: {
        sweepExchangeFiles,
        logFilePath: logPath ?? undefined,
      },
      handlers,
    });

    return id;
  }

  /**
   * Compose and write the exchange mode's config and key files into the workdir,
   * returning their paths. The connection block is drawn only from the server-side
   * resources ({@link composeDocumentByChannel}); the key file holds the shared
   * secret. Given `mountedKeyPath`, no key file is written: the run reads the one
   * beside the opened configuration, and the CLI writes its rotated secret back
   * there. Given the opened configuration's `keyStore`, the composed document
   * names it too, and the CLI reads and writes the key there instead. Not
   * reached on the zero-setup path, which writes neither.
   */
  private async writeExchangeDocuments(
    intent: WorkdirComposedExchangeIntent,
    workdir: string,
    serverEntry: JobSftpServerEntry | undefined,
    identityPath: string,
    mountedKeyPath: string | undefined,
    keyStore: KeyStoreConfig | undefined,
  ): Promise<ExchangeFilePaths> {
    const configDocument = composedFromIntent(() =>
      composeDocumentByChannel(
        intent,
        this.jobRendezvousDir,
        this.jobRendezvousOutboundDir,
        serverEntry,
        identityPath,
        keyStore,
      ),
    );
    const configPath = await writeJobFile(
      workdir,
      JOB_FILE_NAMES.config,
      configDocument,
    );
    const keyPath =
      mountedKeyPath ??
      (await writeJobFile(
        workdir,
        JOB_FILE_NAMES.key,
        composeKeyFileDocument(intent),
      ));
    return { configPath, keyPath };
  }

  /**
   * Spawn the CLI for the intent's mode: an exchange run driven by the
   * composed config and key files, or a zero-setup run driven by the literal
   * positional `$0` form (URL plus, for sftp, `--server-*` flags), with no
   * `--config-file`, no `--key-file`, and never `--save`. The zero-setup
   * connection argv is built here from the same server-side resources the
   * exchange config draws on, so a missing one is a caller bug reported as a
   * hard error, not a silent fallback.
   */
  private spawnForMode(
    intent: JobCreateIntent,
    args: {
      exchangeDocuments: { configPath: string; keyPath: string } | undefined;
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
        ...(extraEnv !== undefined ? { extraEnv } : {}),
        handlers: args.handlers,
      });

    if (args.exchangeDocuments === undefined)
      throw new Error("exchange job reached spawn with no composed documents");
    return spawnExchangeJob({
      binaryPath: this.binaryPath,
      configPath: args.exchangeDocuments.configPath,
      keyPath: args.exchangeDocuments.keyPath,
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
  private async writeJobInput(
    intent: JobCreateIntent,
    workdir: string,
    mountedInputPath: string | undefined,
  ): Promise<string> {
    if (mountedInputPath !== undefined) return mountedInputPath;
    if (intent.inputCsv !== undefined)
      return writeJobFile(workdir, JOB_FILE_NAMES.input, intent.inputCsv);
    // The exactly-one-of intent schema guarantees one input source; refuse a
    // caller that bypassed it rather than spawning the CLI on an empty input.
    throw new Error("job intent has neither inputCsv nor inputFile");
  }

  /**
   * The settings of the `alcove.yaml` in the working folder, for `GET
   * /api/jobs/config/show`, as `alcove config show --json` run there prints
   * them ({@link runConfigShowChild}), or `absent` where the name holds
   * nothing. It reads only, so it runs beside an exchange and any other
   * child.
   */
  async showWorkingFolderConfiguration(): Promise<
    { kind: "absent" } | ConfigShowChildResult
  > {
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
    if (
      !workingFolderExchangeFilesLeft(this.dataRoot).includes(
        JOB_FILE_NAMES.config,
      )
    )
      return { kind: "absent" };
    return runConfigShowChild({
      binaryPath: this.binaryPath,
      configPath: workingFolderExchangeFilePaths(this.dataRoot).configPath,
      cwd: this.dataRoot,
      ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
    });
  }

  /**
   * Open the configuration mounted in the working folder for `GET
   * /api/jobs/config`, keeping it as opened for the run that follows. The
   * answer names the credentials held for its unreadable fields
   * ({@link supplyServerCredential}).
   *
   * @throws {ConfigurationLoadRefusedError} when the file is not a
   *   configuration the console can open; nothing is then kept as opened.
   */
  openMountedConfiguration(): LoadedConfigurationResponse {
    this.openedConfiguration = undefined;
    const { response, opened } = openMountedConfiguration(
      this.dataRoot,
      this.jobSecretsDir,
    );
    this.openedConfiguration = opened;
    const serverIdentity = mountedInPlaceConfiguration(
      this.dataRoot,
      "sftp",
    )?.serverIdentity;
    if (
      [...this.suppliedServerCredentials.values()].some(
        (held) => held.serverIdentity !== serverIdentity,
      )
    )
      this.clearSuppliedServerCredentials();
    const supplied = this.suppliedCredentialSettings().filter((setting) =>
      response.unreadableCredentials?.includes(setting),
    );
    return supplied.length > 0
      ? { ...response, suppliedCredentials: supplied }
      : response;
  }

  /**
   * Write the steps' edits into an opened webrtc configuration's file by
   * running `alcove config set` on it, as
   * {@link saveOpenedConfigurationSettings} does for sftp and filedrop, with
   * its refusals: the terms, metadata, and cleaning through `--terms-file`
   * where the hand-back states terms, and each own setting the hand-back
   * states otherwise than the file ({@link handBackSettings}). A signed save of a file that names no
   * identity file, or the hand-off's placeholder, also writes the path
   * `signing.identityLocation` resolves to, which the command refuses over
   * the placeholder. The partner's pin is never written.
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
        kind: "run",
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
      };
    });
  }

  /**
   * Write the own-side settings the steps changed into the opened
   * configuration's file by running `alcove config set` on it
   * ({@link runConfigSetChild}), one save at a time, with the terms, metadata,
   * and cleaning through `--terms-file` where `save` states the terms, as
   * {@link handBackOpenedConfiguration} writes them. Refused, with nothing
   * run, while an exchange occupies the slot or a terms apply, a mint or a
   * terms update runs, where the file is not the bytes this console opened
   * or last saved, and where it is not an sftp or filedrop configuration.
   * After a write, the configuration is opened again from the new bytes, so a
   * later run composes from what the file now states; an open that refuses
   * them still answers `saved`, with the refusal. A save leaving an sftp file
   * signing in `certificate` mode with no identity file, which a run in place
   * signs with, also writes the path `identityLocation` resolves to, as
   * {@link handBackOpenedConfiguration} does.
   *
   * @throws {ConsoleShuttingDownError} after {@link shutdown}.
   * @throws {SigningIdentityLocationError} when that location does not resolve
   *   in the secrets mount.
   */
  async saveOpenedConfigurationSettings(
    save: JobConfigurationSettingsSave,
  ): Promise<ConfigurationSettingsSaveResult> {
    const {
      linkageTerms,
      metadata,
      standardization,
      identityLocation,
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
    return this.saveOpenedConfiguration((document) => {
      if (!isJobChannel(document.connection.channel))
        return { kind: "refused", message: SETTINGS_SAVE_CHANNEL_MESSAGE };
      const signingMode =
        settings.signingMode === undefined
          ? document.signing?.mode
          : settings.signingMode;
      return {
        kind: "run",
        settings,
        ...(terms !== undefined ? { terms } : {}),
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
      };
    });
  }

  /**
   * One save of the opened configuration through `alcove config set`, with
   * what `compose` asks of the opened document, once nothing else holds the
   * file and the file is still the bytes this console opened or last saved.
   */
  private async saveOpenedConfiguration(
    compose: (document: ExchangeSpec) => OpenedConfigurationSave,
  ): Promise<ConfigurationSettingsSaveResult> {
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
    const holder = this.workingFolderFilesHolder();
    if (holder === "configSave") return { kind: "busy" };
    // A run in the slot composes from the opened configuration, and one run
    // in place reads the file itself, so neither may see it change mid-run.
    const running = this.activeSlotRecord();
    if (
      this.slot?.phase === "starting" ||
      (running !== null && running.terminal === null)
    )
      return { kind: "refused", message: EXCHANGE_RUNNING_SAVE_MESSAGE };
    if (holder === "termsApply")
      return { kind: "refused", message: CONFIGURATION_TERMS_APPLY_MESSAGE };
    if (holder === "invite")
      return {
        kind: "refused",
        message: CONFIGURATION_INVITATION_MINT_MESSAGE,
      };
    if (holder === "termsUpdate")
      return { kind: "refused", message: CONFIGURATION_TERMS_UPDATE_MESSAGE };
    const opened = this.openedConfiguration;
    if (
      opened === undefined ||
      !mountedConfigurationUnchanged(this.dataRoot, opened.source)
    )
      return {
        kind: "refused",
        message: CONFIGURATION_CHANGED_SINCE_OPENED_MESSAGE,
        reason: CONFIGURATION_CHANGED_SAVE_REFUSAL,
      };
    const save = compose(
      opened.document ?? mountedConfigurationDocument(opened.source),
    );
    if (save.kind === "refused") return save;
    const { kind: _run, ...request } = save;
    if (
      request.terms === undefined &&
      request.identityFile === undefined &&
      !changesAnySetting(request.settings)
    )
      return { kind: "unchanged" };
    const configPath = resolveWorkdirFile(this.dataRoot, JOB_FILE_NAMES.config);
    if (configPath === null) return { kind: "failed" };
    return this.runSingleFlight("configSave", async (stop) => {
      const result = await runConfigSetChild({
        binaryPath: this.binaryPath,
        configPath,
        ...request,
        cwd: this.dataRoot,
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop,
      });
      if (result.kind === "failed") return { kind: "failed" };
      if (result.kind === "refused")
        return { kind: "cli-refused", stderrTail: result.stderrTail };
      if (mountedConfigurationUnchanged(this.dataRoot, opened.source))
        return { kind: "unchanged" };
      try {
        this.openMountedConfiguration();
      } catch (error) {
        if (error instanceof ConfigurationLoadRefusedError)
          return { kind: "saved", reopenRefusal: error.message };
        throw error;
      }
      return { kind: "saved" };
    });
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
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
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
    return this.runSingleFlight("termsUpdate", async (stop) => {
      const result = await runTermsUpdateChild({
        binaryPath: this.binaryPath,
        configPath,
        keyPath,
        cwd: this.dataRoot,
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop,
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
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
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
    return this.runSingleFlight("termsApply", async (stop) => {
      const childArgs = {
        binaryPath: this.binaryPath,
        configPath,
        keyPath,
        update,
        cwd: this.dataRoot,
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop,
      };
      const checked = await runPastedTermsPreview(childArgs);
      if (!mountedConfigurationUnchanged(this.dataRoot, opened.source))
        return { kind: "configuration-changed" };
      if (checked.kind !== "preview") return checked;
      if (stop.signal.aborted) return { kind: "failed" };
      if (checked.previewDigest !== previewDigest)
        return {
          kind: "preview-changed",
          preview: checked.preview,
          previewDigest: checked.previewDigest,
          update,
        };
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
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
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
    const text =
      source.kind === "pasted"
        ? { kind: "text" as const, update: source.update }
        : readTermsUpdateFile(this.dataRoot, source.name);
    if (text.kind !== "text") return text;
    const { update } = text;
    const result = await this.runStoppableChild((shutdownStop) =>
      runPastedTermsPreview({
        binaryPath: this.binaryPath,
        configPath,
        keyPath,
        update,
        cwd: this.dataRoot,
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop:
          requestSignal === undefined
            ? shutdownStop
            : {
                signal: AbortSignal.any([shutdownStop.signal, requestSignal]),
                sigkillGraceMs: shutdownStop.sigkillGraceMs,
              },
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
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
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
        stop:
          requestSignal === undefined
            ? shutdownStop
            : {
                signal: AbortSignal.any([shutdownStop.signal, requestSignal]),
                sigkillGraceMs: shutdownStop.sigkillGraceMs,
              },
      }),
    );
    return invitationReviewAnswer(result, (reviewed) =>
      this.heldInvitations.hold({ invitationText: text, ...reviewed }),
    );
  }

  /** The invitation a review held under `invitationReference`, as the review
   * answered it, or `not-held` where the console holds none under it. */
  heldInvitation(invitationReference: string): JobHeldInvitationLookupResponse {
    const held = this.heldInvitations.get(invitationReference);
    return held === undefined
      ? { status: "not-held" }
      : {
          status: "read",
          invitationReference,
          demoSiteLink: held.demoSiteLink,
          review: held.review,
          ...(held.keptConfiguration !== undefined
            ? { keptConfiguration: held.keptConfiguration }
            : {}),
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
      this.openMountedConfiguration();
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
    if (!(await workdirDirectoryExists(workdir))) return null;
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
   * A `partnerProgress` event first removes the buffered one, then appends
   * under a new id: a reader past the old id still receives the new figure.
   */
  private appendEvent(record: JobRecord, event: RelayEvent): void {
    if (record.terminalEmitted) return;
    if (event.type === "partnerProgress")
      record.events = record.events.filter(
        (entry) => entry.event.type !== "partnerProgress",
      );
    if (record.events.length >= this.eventBufferCap) {
      this.failOnOverflow(record);
      return;
    }
    const entry: BufferedEvent = {
      id: ++record.lastEventId,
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
      record.termsProposalDigest = termsProposalDigest(
        this.termsProposalWorkdir(record),
      );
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
   * be read; `run-terms-differ` where the run's own configuration states
   * other linkage terms than that file, for the same reason.
   */
  async applyTermsProposal(id: string): Promise<
    | TermsProposalApplyResult
    | {
        kind:
          "unavailable" | "busy" | "configuration-changed" | "proposal-changed";
      }
  > {
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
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
    if (
      basis.openedSource === undefined ||
      !mountedConfigurationUnchanged(this.dataRoot, basis.openedSource)
    )
      return { kind: "configuration-changed" };
    const workdir = this.termsProposalWorkdir(record);
    if (
      record.termsProposalDigest === null ||
      termsProposalDigest(workdir) !== record.termsProposalDigest
    )
      return { kind: "proposal-changed" };
    // Marked applied inside the claim, so a request arriving after the release
    // finds the proposal already taken.
    return this.runSingleFlight("termsApply", async (stop) => {
      const result = await runTermsProposalApply({
        binaryPath: this.binaryPath,
        dataRoot: this.dataRoot,
        workdir,
        keyPath: basis.keyPath,
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop,
      });
      if (result.kind === "applied") record.termsProposal = "applied";
      return result;
    });
  }

  /**
   * Trust the partner certificate a run refused as other than the pin, as an
   * operator does on the command line: run `alcove config set
   * --partner-fingerprint=<presented>` on the working folder's `alcove.yaml`
   * ({@link runConfigSetChild}). The fingerprint is the one the run's
   * terminal event stated ({@link JobRecord.partnerCertificateRefusal}); a
   * request carries none.
   *
   * `unavailable` where no live job has the id or its run ended on no such
   * refusal; `busy` while a child holds the working folder's files or the
   * run's child has not exited; `pin-changed` where that `alcove.yaml` pins
   * neither the fingerprint the run was refused against nor the presented
   * one, so a pin set since is never replaced. Where it already pins the
   * presented fingerprint, nothing runs and the answer is `trusted`. Once
   * trusted, the configuration is opened again where it was the opened one,
   * and a held pair takes the new bytes as its latest, so the next run of
   * either holds the presented fingerprint.
   */
  async trustPresentedPartnerCertificate(
    id: string,
  ): Promise<PartnerCertificateTrustResult> {
    if (this.shuttingDown) throw new ConsoleShuttingDownError();
    const record = this.getJob(id);
    const refusal = record?.partnerCertificateRefusal ?? null;
    if (record === undefined || refusal === null)
      return { kind: "unavailable" };
    if (refusal.trusted) return { kind: "trusted" };
    if (
      this.workingFolderFilesHolder() !== undefined ||
      record.terminal === null
    )
      return { kind: "busy" };
    const configPath = resolveWorkdirFile(this.dataRoot, JOB_FILE_NAMES.config);
    if (configPath === null) return { kind: "failed" };
    const recorded = recordedPartnerFingerprint(configPath);
    const alreadyPinsPresented = recorded === refusal.presented;
    if (recorded !== refusal.pinned && !alreadyPinsPresented)
      return { kind: "pin-changed" };
    const opened = this.openedConfiguration;
    const openedCurrent =
      opened !== undefined &&
      mountedConfigurationUnchanged(this.dataRoot, opened.source);
    const pair = this.workingFolderPair;
    const keyStored = pair?.written.key === null;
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
      return { kind: "trusted" };
    };
    if (alreadyPinsPresented) return recordTrusted();
    return this.runSingleFlight("configSave", async (stop) => {
      const result = await runConfigSetChild({
        binaryPath: this.binaryPath,
        configPath,
        settings: { partnerFingerprint: refusal.presented },
        cwd: this.dataRoot,
        ...(this.childEnv !== undefined ? { childEnv: this.childEnv } : {}),
        stop,
      });
      return result.kind === "set" ? recordTrusted() : { kind: result.kind };
    });
  }

  /** The directory the run's configuration and proposal file are in: the data
   * root for a run in place, the job's workdir otherwise. */
  private termsProposalWorkdir(record: JobRecord): string {
    return record.runsInWorkingFolder ? this.dataRoot : record.workdir;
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
   * The exit decides the outcome; the terminal event's type decides the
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
   * A run that terminated itself and then reported protocol files left by an
   * unfinished transport close puts that report on
   * {@link JobRecord.transportTeardownOverran}, for the status body to hand a
   * client: the report is on the tail this run's own terminal left unread, and
   * that terminal has closed the event stream. A run whose terminal was
   * synthesized states nothing there -- that terminal's cause link already holds
   * the end of the tail, the report among it.
   *
   * The only slot-release point besides the pre-spawn create failure: fires
   * on the child's `close`, so a killed child is confirmed dead before
   * {@link maybeFreeSlot} frees the slot for a successor.
   */
  private reconcileTerminal(
    record: JobRecord,
    state: JobTerminalState,
    diagnostics: CliRunDiagnostics,
  ): void {
    record.terminal = state;
    if (record.workingFolderPair !== null) {
      record.workingFolderPair.latest = workingFolderExchangeFileDigests(
        this.dataRoot,
        record.workingFolderPair.written.key === null,
      );
      if (this.slotDeleted(record)) this.discardPair(record.workingFolderPair);
    }
    if (!record.runStampResolved) {
      record.runStamp = latestRunStampIn(record.workdir);
      record.runStampResolved = true;
    }
    this.clearCancelTimers(record);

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
          message:
            state.exitCode === 130 || state.signal === "SIGINT"
              ? "run cancelled (SIGINT)"
              : "run cancelled (SIGTERM)",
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
    } else
      record.transportTeardownOverran = diagnostics.transportTeardownOverran;

    this.maybeFreeSlot(record);
    this.shutdownWaits.get(record)?.resolveExited();
  }

  /** Whether the slot holds this record, deleted. */
  private slotDeleted(record: JobRecord): boolean {
    const slot = this.slot;
    return (
      slot !== null &&
      slot.phase === "active" &&
      slot.record === record &&
      slot.deleted
    );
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
   * exits, so a child that stops on SIGINT is never over-signaled. A job already
   * terminal is a no-op.
   */
  cancelJob(record: JobRecord): void {
    if (record.terminal !== null || record.handle === null) return;
    if (!record.handle.isRunning()) return;
    record.handle.signal("SIGINT");
    const toSigterm = setTimeout(() => {
      if (record.handle?.isRunning()) record.handle.signal("SIGTERM");
      const toSigkill = setTimeout(() => {
        if (record.handle?.isRunning()) record.handle.signal("SIGKILL");
      }, this.cancelSigkillGraceMs);
      record.cancelTimers.push(toSigkill);
      toSigkill.unref();
    }, this.cancelSigtermGraceMs);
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
      // A child still running is gone only once reconcileTerminal sees it
      // exit, which removes the pair then.
      if (record.workingFolderPair !== null && record.terminal !== null)
        this.discardPair(record.workingFolderPair);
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
   * captured child -- the host-key probe, the signing fingerprint, the terms
   * apply, and the relay check -- SIGKILL each still running after the
   * SIGKILL grace, and resolve once their exits have been observed, so the
   * server exits only after the CLI's own cleanup and no orphaned CLI
   * outlives it. Resolves at once when none is running. A repeated call while
   * a child is stopping signals nothing further. From the first call on,
   * every spawn is refused with {@link ConsoleShuttingDownError}.
   */
  shutdown(): Promise<void> {
    this.shuttingDown = true;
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
    record.handle.signal("SIGTERM");
    const toSigkill = setTimeout(() => {
      if (record.handle?.isRunning()) record.handle.signal("SIGKILL");
    }, this.cancelSigkillGraceMs);
    record.cancelTimers.push(toSigkill);
    toSigkill.unref();
    return exited;
  }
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

/** How the cause link naming the child's stderr introduces it. */
const STDERR_CAUSE_LABEL = "the CLI last wrote on stderr: ";

/**
 * A synthesized terminal naming what the CLI printed on stderr, so an operator
 * whose run emitted no terminal event reads the cause rather than only that the
 * stream broke.
 *
 * The tail rides a LABELLED CAUSE LINK of its own rather than being
 * interpolated into the first-party message, and it is the branded type that
 * holds that apart rather than this site's own care: the tail arrives as a
 * {@link PartnerOriginText}, which no `+`, template or `join` accepts, so
 * `errorWithPartnerCauseLinks` is the only way to put it in front of an
 * operator and the labelling, redacting, control-replacing and fitting are its
 * obligation. What that buys the reader of this console: a chooser's bytes
 * composed into the first-party sentence could spell whatever delimiter closed
 * them and read on as console copy, which on the persistence-loss terminal is a
 * do-not-repeat instruction the operator must not misread.
 *
 * The flat `message` field stays this console's own text at every width of
 * tail, and a run whose child wrote nothing carries no chain at all, which the
 * seat reads as the flat field.
 *
 * `keep: "end"` is what the tail needs of the fit: a run writes its diagnosis
 * last, so a cut taken from the front deletes exactly the line the link exists
 * to carry.
 *
 * The return type bars a `cause`: these links are composed raw, and a terminal
 * carrying a cause would reach the seat as a failure cause whose report text
 * is read as already escaped.
 */
function diagnosedTerminal(
  category: "output" | "exchange",
  message: string,
  stderrTail: PartnerOriginText | null,
): RelayEvent & { cause?: never } {
  const chain =
    stderrTail === null
      ? null
      : rawChainLinks(
          errorWithPartnerCauseLinks(message, STDERR_CAUSE_LABEL, stderrTail, {
            keep: "end",
          }),
        );
  return {
    v: 1,
    type: "error",
    category,
    message,
    ...(chain === null ? {} : { [ERROR_MESSAGE_CHAIN_FIELD]: chain }),
  };
}

/**
 * The message of the terminal synthesized for a run that exited
 * {@link INTERNAL_FAULT_EXIT_CODE} with no terminal event: what stopped it, and
 * what to report it with -- the run log where this run captured one, else the
 * stderr link beside the message, else the message itself.
 */
function internalFaultStopMessage(
  logCaptured: boolean,
  stderrLinked: boolean,
): string {
  const reportWith = logCaptured
    ? "the run log this page offers to download"
    : stderrLinked
      ? "what the CLI last wrote on stderr, below"
      : "this message";
  return (
    "the exchange process stopped on a fault in Alcove itself before " +
    `reporting it (exit ${INTERNAL_FAULT_EXIT_CODE}); report the fault with ` +
    reportWith
  );
}

/**
 * An error's own message and each of its causes' messages, in order, as the
 * relay's chain field holds them -- RAW, since the seat rendering the chain
 * escapes each link once ({@link CliRunDiagnostics}).
 *
 * It reads a plain `Error`, so it is no second way out of the branded type: the
 * links it returns are whatever built the error, and for a synthesized terminal
 * that is the one elimination, which has already labelled, redacted,
 * control-replaced and fitted every partner byte on them.
 *
 * Walked to `MAX_ERROR_CAUSE_DEPTH`, the depth the relay's own derivation of
 * this field stops at (`sanitizeErrorChainLinks` in {@link CliRunDiagnostics}'s
 * module), so the field holds the same shape whichever route filled it and no
 * chain can walk without end.
 */
function rawChainLinks(error: Error): Array<string> {
  const links: Array<string> = [];
  let link: unknown = error;
  while (link instanceof Error && links.length < MAX_ERROR_CAUSE_DEPTH) {
    links.push(link.message);
    link = (link as { cause?: unknown }).cause;
  }
  return links;
}

/**
 * Whether one of `sharedFolders` IS or HOLDS the directory the given signing
 * identity sits in, positively established. An unestablished hold is false: a
 * refusal is owed a positive finding.
 */
function sharedFoldersHoldIdentityDirectory(
  sharedFolders: ReadonlyArray<string>,
  identityPath: string,
): boolean {
  const verdict = rendezvousHoldsDirectory(
    sharedFolders,
    signingIdentityDirectory(identityPath),
  );
  return verdict.holds && !verdict.uncertain;
}

/**
 * The warning a run of the opened configuration raises when what it composes
 * from is not what the working folder holds now, or undefined when the two
 * agree. The run and its hand-off state the configuration as it was opened;
 * the notice names the file and says how to run what it holds instead.
 */
function openedConfigurationWarning(
  dataRoot: string,
  opened: OpenedMountedConfiguration | undefined,
): string | undefined {
  if (opened === undefined)
    return (
      "The console has no record of the alcove.yaml you opened, so the " +
      "recurring-run configuration for this run holds only the settings " +
      "shown on these pages. To include the file's other settings, open the " +
      "configuration again and start a new run."
    );
  if (mountedConfigurationUnchanged(dataRoot, opened.source)) return undefined;
  return (
    "The alcove.yaml in your working folder changed after you opened it. " +
    "This run and its recurring-run configuration use the settings as you " +
    "opened them, not the changed file. To use the changed file, open the " +
    "configuration again and start a new run."
  );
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
 * A fixed-name artifact's path inside a job workdir, resolved through the
 * containment check {@link resolveWorkdirFile} rather than joined directly.
 * Every name is a server constant, so a null resolution is a caller bug --
 * reported as a hard error rather than a path outside the workdir the
 * artifact's endpoint would then serve.
 */
function workdirArtifactPath(workdir: string, name: string): string {
  const artifactPath = resolveWorkdirFile(workdir, name);
  if (artifactPath === null)
    throw new Error(`the job ${name} did not resolve inside the workdir`);
  return artifactPath;
}

/**
 * The event the browser is served in place of the one the child emitted: the
 * first-contact pin messages and the notice of payload columns taken without
 * asking, whose CLI wording names the configuration file written, a path
 * inside this container. Every other event passes through untouched.
 */
function relayedForConsole(record: JobRecord, event: RelayEvent): RelayEvent {
  if (event.type === "warning")
    return withConsolePayloadReceiveTakenNotice(
      rewrittenPartnerCertificateMoveNotice(
        record,
        rewrittenPartnerPinNotice(record, event),
      ),
      record.handoff.mode,
    );
  if (event.type === "error")
    return rewrittenTermsProposalRefusal(
      record,
      rewrittenPartnerPinFailure(record, event),
    );
  return event;
}

/**
 * Whether a relayed `error` event states that its run wrote the partner's
 * changed terms beside its configuration (`termsChange` in
 * docs/spec/CLI_EVENTS.md).
 */
function statesWrittenTermsProposal(event: RelayEvent): boolean {
  const termsChange = event.termsChange;
  return (
    event.category === "config" &&
    termsChange !== null &&
    typeof termsChange === "object" &&
    (termsChange as { proposalWritten?: unknown }).proposalWritten === true
  );
}

/** The console's account of a run of the opened configuration that stopped on
 * a partner terms change and wrote it as a proposal. */
export const TERMS_PROPOSAL_REFUSAL =
  "Your partner's linkage terms changed since your last exchange, so this " +
  "run stopped before any linkage key or data moved and your configuration " +
  "was not changed. Review the change below. Apply it to the alcove.yaml in " +
  "your working folder and run the exchange again, or start over to leave " +
  "the configuration as it is.";

/** The console's account of any other run that stopped on a partner terms
 * change and wrote it as a proposal: its configuration is composed per run,
 * so there is nothing on the mount to apply the change to. */
export const TERMS_CHANGE_REFUSAL =
  "Your partner's linkage terms differ from the terms this run was given, " +
  "so it stopped before any linkage key or data moved. Review the change " +
  "below, agree on the terms with your partner, and start over.";

/**
 * Replace the CLI's refusal of a partner terms change it wrote as a proposal,
 * whose wording names the container paths of the job's composed configuration
 * and an `alcove terms apply` command for them, with the console's own account.
 * Every other event passes through untouched.
 */
function rewrittenTermsProposalRefusal(
  record: JobRecord,
  event: RelayEvent,
): RelayEvent {
  if (!statesWrittenTermsProposal(event)) return event;
  const message =
    record.termsProposalBasis !== null
      ? TERMS_PROPOSAL_REFUSAL
      : TERMS_CHANGE_REFUSAL;
  return withConsoleErrorMessage(event, message);
}

/**
 * `event` with `message` as the console's own account in place of the CLI's:
 * the flat field and the chain both, and no CLI next step beneath it.
 */
function withConsoleErrorMessage(
  event: RelayEvent,
  message: string,
): RelayEvent {
  const { [ERROR_NEXT_STEP_FIELD]: _nextStep, ...rest } = event;
  return { ...rest, message, [ERROR_MESSAGE_CHAIN_FIELD]: [message] };
}

/**
 * Replace the CLI's first-contact pin notice with the console's own, which
 * states the recorded fingerprint and names no file.
 *
 * The CLI's wording names the configuration file it wrote the pin into, a path
 * inside this container: every other console surface holds paths back, and a
 * relayed warning is no exception. The value is read out of the configuration
 * the CLI was started with rather than out of the sentence
 * ({@link recordedPartnerFingerprint}); for a webrtc run that is the working
 * folder's `alcove.yaml`, where the pin stays for the next exchange.
 *
 * A run whose composed configuration already named a partner fingerprint had no
 * first contact to report, so its warning relays in the CLI's own words rather
 * than taking console copy stating a pin was adopted
 * ({@link JobRecord.partnerFingerprintPinnedAtCreation}).
 *
 * Gated on the run signing receipts as well, the gate the failure rebuild below
 * holds: only a signing run pins anything, so console copy about a pin this run
 * adopted is composed only where this server launched a run that could adopt one
 * ({@link JobRecord.receiptRequested}).
 */
function rewrittenPartnerPinNotice(
  record: JobRecord,
  event: RelayEvent,
): RelayEvent {
  if (
    event.source !== PARTNER_CERTIFICATE_PINNED_SOURCE ||
    !record.receiptRequested ||
    record.partnerFingerprintPinnedAtCreation
  )
    return event;
  return {
    ...event,
    message: partnerCertificatePinnedNotice(
      recordedPartnerFingerprint(runConfigurationPath(record)),
      record.runsInWorkingFolder,
      statesMlDsa87NotChecked(event),
    ),
  };
}

/** Whether a relayed pin or move warning states that the certificate the run
 * now trusts had its ML-DSA-87 self-signature unchecked. */
function statesMlDsa87NotChecked(event: RelayEvent): boolean {
  return event.mlDsa87SelfSignature === WARNING_EVENT_ML_DSA_87_NOT_CHECKED;
}

/**
 * Replace the CLI's notice of a moved pin, which names a path inside this
 * container, with the console's own ({@link partnerCertificateMoveNotice}).
 * The move is saved only where the CLI recorded it in the working folder's
 * `alcove.yaml`; a run composed into its own folder recorded it in a file no
 * later run reads. Gated on the run signing receipts, as the first-contact
 * rebuild is.
 */
function rewrittenPartnerCertificateMoveNotice(
  record: JobRecord,
  event: RelayEvent,
): RelayEvent {
  if (
    (event.source !== PARTNER_CERTIFICATE_MOVED_SOURCE &&
      event.source !== PARTNER_CERTIFICATE_MOVE_UNRECORDED_SOURCE) ||
    !record.receiptRequested
  )
    return event;
  const move = event.partnerCertificateMove;
  return {
    ...event,
    message: partnerCertificateMoveNotice(
      isWarningEventPartnerCertificateMove(move) ? move : undefined,
      !record.runsInWorkingFolder
        ? "composed"
        : event.source === PARTNER_CERTIFICATE_MOVED_SOURCE
          ? "saved"
          : "unsaved",
      new Date().toISOString().slice(0, 10),
      statesMlDsa87NotChecked(event),
    ),
  };
}

/** The configuration the CLI was started with: the working folder's for a
 * webrtc run, the one composed into the workdir for any other exchange. */
function runConfigurationPath(record: JobRecord): string {
  return (
    record.exchangeFiles?.configPath ??
    workdirArtifactPath(record.workdir, JOB_FILE_NAMES.config)
  );
}

/**
 * Replace the terminal failure of a first contact whose pin could not be
 * recorded with the console's own, which names no file and asks the partner for
 * the value -- the CLI's remedies are an edit of that file and a writable
 * mount of it, neither of which a console operator can act on.
 *
 * The failure is identified from what this server knows rather than from the
 * child's wording: the run signs receipts, its composed configuration holds no
 * pin, so no first contact has been recorded, and the message states the path
 * of that configuration, which is the whole of what must not cross. Both the
 * flat field and the derived chain are read, since the path may sit in either,
 * and both are replaced together so the seat shows the console's sentence
 * whichever it reads ({@link ERROR_MESSAGE_CHAIN_FIELD}).
 *
 * Both sides of that search are display text: a data root holding a backslash or
 * any character outside printable ASCII reaches the event as its escape, and a
 * raw spelling would not be found there -- leaving the path to cross. The path
 * is escaped to the same form rather than the event's text unescaped, since the
 * escaped text is what would reach the operator
 * ({@link configPathAsRelayed}). Matching one spelling of one path is a stopgap:
 * the general close is a partner-origin type that makes a path-bearing message
 * unrenderable at this boundary rather than searched for here.
 */
function rewrittenPartnerPinFailure(
  record: JobRecord,
  event: RelayEvent,
): RelayEvent {
  if (event.category !== "config" || !record.receiptRequested) return event;
  const configPath = runConfigurationPath(record);
  const searchedPath = configPathAsRelayed(configPath);
  if (
    !errorDisplayStrings(event).some((text) => text.includes(searchedPath)) ||
    recordedPartnerFingerprint(configPath) !== undefined
  )
    return event;
  return withConsoleErrorMessage(event, PARTNER_PIN_UNRECORDABLE_FAILURE);
}

/**
 * A container path as it reads on a relayed `error` event, which is the form
 * {@link rewrittenPartnerPinFailure} has to search for.
 *
 * TWO display escapes stand between the path and that search, not one. The CLI
 * escapes its whole terminal message where it builds the event (`buildErrorEvent`
 * in `apps/cli/src/eventStream.ts`), and the relay escapes every string field it
 * validates again at the trust boundary (`validateAndSanitizeEvent` in
 * `./cliDriver.ts`, whose derivation of the chain field escapes per link). The
 * second pass doubles the first pass's backslashes, so a data root spelled
 * `root-\xfc` after the CLI's escape reads `root-\\xfc` on the event and a
 * once-escaped needle does not occur in it. A path of printable ASCII with no
 * backslash is unchanged by either pass, so this is the one spelling that
 * matches whatever the path holds.
 *
 * `Infinity` on both passes: what is wanted here is the escape and not the cap,
 * whose truncation is the callers' own and would cut the needle short.
 */
function configPathAsRelayed(configPath: string): string {
  return sanitizeForDisplay(
    sanitizeForDisplay(configPath, { maxLength: Infinity }),
    { maxLength: Infinity },
  );
}

/** Every string a relayed `error` event puts in front of the operator: the flat
 * message field, the links of the chain the relay derived from it, which is
 * what the seat renders when it holds any text, and the next step. */
function errorDisplayStrings(event: RelayEvent): Array<string> {
  const chain = event[ERROR_MESSAGE_CHAIN_FIELD];
  return [
    event.message,
    ...(Array.isArray(chain) ? chain : []),
    event[ERROR_NEXT_STEP_FIELD],
  ].filter((text): text is string => typeof text === "string");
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
    outputPath: artifacts?.result ?? null,
    recordPath: artifacts?.record ?? null,
    keysPath: artifacts?.keys ?? null,
    logPath: record.logPath,
    receiptPath,
    resultFileName:
      artifacts !== null ? runArtifactNames(artifacts.stamp).result : null,
  };
}

/** An exchange whose configuration is composed into its workdir. A webrtc
 * exchange and an acceptance run on the working folder's files instead. */
type WorkdirComposedExchangeIntent = Exclude<
  JobExchangeIntent,
  JobWebrtcExchangeIntent | JobAcceptanceIntent
>;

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
 * {@link ACCEPT_SFTP_DIRECTORY_REFUSAL}, and core's refusal of the host or
 * port as the {@link JobIntentUncomposableError} naming that block.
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

/**
 * Compose the CLI config document for the intent's channel: filedrop
 * rendezvous in the operator-configured rendezvous mount; sftp rendezvous at
 * the operator-authored connection. Each arm requires the resource `createJob`
 * already resolved, so a missing one here is a caller bug reported as a hard
 * error, not a silent fallback. A `keyStore` the opened configuration names
 * is written as it was read.
 */
function composeDocumentByChannel(
  intent: WorkdirComposedExchangeIntent,
  rendezvousDir: string | undefined,
  outboundRendezvousDir: string | undefined,
  serverEntry: JobSftpServerEntry | undefined,
  identityFile: string,
  keyStore: KeyStoreConfig | undefined,
): string {
  if (intent.channel === "sftp") {
    if (serverEntry === undefined)
      throw new Error("sftp job reached compose without a resolved server");
    return composeSftpConfigDocument(
      intent,
      serverEntry,
      identityFile,
      keyStore,
    );
  }
  if (rendezvousDir === undefined)
    throw new Error("filedrop job reached compose without a shared folder");
  return composeConfigDocument(
    intent,
    rendezvousDir,
    outboundRendezvousDir,
    identityFile,
    keyStore,
  );
}
