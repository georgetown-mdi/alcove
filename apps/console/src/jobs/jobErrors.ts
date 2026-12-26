import { ZodError } from "zod";

import {
  NestingDepthExceededError,
  NodeCountExceededError,
} from "@alcove/document-schema/camelizeKeys";

import { formatFirstIssue } from "./schemaIssueMessage";

import type { RefusedSftpServer } from "@alcove/console-job-api/jobCreateRefusal";
import type { WorkingFolderExchangeFileName } from "@alcove/console-job-api/consoleInvitation";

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
 * place: gone, one the console cannot open, or another channel; and by
 * {@link JobManager.mintInvitation} when the page left the terms to an
 * `alcove.yaml` that is gone. The route maps it to a 400 naming the refusal.
 */
export class OpenedConfigurationNotRunnableError extends Error {
  constructor() {
    super("the working folder's alcove.yaml is not the opened one to run");
    this.name = "OpenedConfigurationNotRunnableError";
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
 * Thrown by {@link JobManager.mintInvitation} when `alcove invite`, or the
 * `alcove config show` run over a kept `alcove.yaml` before it, exited
 * non-zero. `cliMessage` is the cause link naming what the CLI wrote on
 * stderr, labelled, redacted and control-replaced with its line breaks kept,
 * and raw otherwise: the one sink showing it escapes it. Null where it wrote
 * nothing.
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

/** The message of {@link InvitationRefusedError}. */
export const INVITATION_REFUSED_MESSAGE = "alcove invite created no invitation";

/**
 * Thrown by {@link JobManager.createJob} and {@link JobManager.mintInvitation}
 * while a save of the opened configuration runs: the run would read the
 * configuration the save is changing, and a mint would replace the file.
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
 * Thrown by {@link JobManager.createJob} when an acceptance's `alcove accept`
 * exited non-zero, carrying the CLI's message and the files already in the
 * working folder before it ran.
 */
export class AcceptanceRefusedError extends Error {
  constructor(
    readonly cliMessage: string | null,
    readonly filesKept: ReadonlyArray<WorkingFolderExchangeFileName> = [],
  ) {
    super(ACCEPTANCE_REFUSED_MESSAGE);
    this.name = "AcceptanceRefusedError";
  }
}

/** The message of {@link AcceptanceRefusedError}. */
export const ACCEPTANCE_REFUSED_MESSAGE =
  "alcove accept wrote no configuration";

/**
 * Thrown by {@link JobManager.createJob} when the invitation is accepted, its
 * files are in the working folder, and the edit writing this party's choices
 * into the `alcove.yaml` there was refused, which `detail` says why, raw. The
 * same request with other choices runs over those files.
 */
export class AcceptanceChoicesRefusedError extends Error {
  constructor(readonly detail: string) {
    super("the acceptance's choices were not written");
    this.name = "AcceptanceChoicesRefusedError";
  }
}

/**
 * Thrown when a spawn is requested, an SFTP connection authored or a credential
 * supplied after {@link JobManager.shutdown}; a 503.
 */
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
 * directory requires `retain_files` -- the connection schema and the CLI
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
 * mode), or a composed document past core's size bounds; or when the edit
 * writing a run's allowed relays into the working folder's `alcove.yaml` was
 * refused. The route maps it to a 400 whose body is
 * {@link JobIntentUncomposableError.detail}.
 */
export class JobIntentUncomposableError extends Error {
  /** The refusal as `<field>: <reason>`, `<field>` naming a field of the
   * composed configuration, core's fixed message when it names none, or why
   * the edit was refused. */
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
export function composedFromIntent<TComposed>(
  compose: () => TComposed,
): TComposed {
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
