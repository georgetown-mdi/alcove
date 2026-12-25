import fs from "node:fs";

import {
  CREDENTIAL_FILE_FIELDS,
  CREDENTIAL_FILE_FIELD_SPELLINGS,
} from "@alcove/printed-run-commands/connectionPathFields";
import { zeroSetupSftpCheck } from "@alcove/console-job-api/jobCreateRefusal";

import {
  HeldCredentialServerChangedError,
  SignalingServerAuthoringSupersededError,
} from "./jobErrors";
import {
  consoleSigningIdentityPaths,
  defaultSigningIdentity,
} from "./signingIdentity";
import { endNaming, recordNaming } from "./keptCredentials";
import { pastedCredentialPlace, sweepPastedCredentials } from "./sftpScratch";
import {
  validateAuthoredSftpServer,
  validateSuppliedCredential,
} from "./sftpServer";
import { JobApiConfigError } from "./gate";
import { credentialReferencePath } from "./consoleOwnedFiles";
import { isPathWithin } from "./pathContainment";
import { mountedInPlaceConfiguration } from "./configLoad";
import { referencedCredentialPaths } from "./referencedCredentialFiles";
import { resolveAuthoredSignalingServer } from "./signalingServer";
import { unreadableCredentialFields } from "./credentialReadability";

import type {
  JobSftpServerEntry,
  SftpConnectionProjection,
} from "@alcove/console-job-api/sftpConnection";
import type { AuthoredSignalingServer } from "./signalingServer";
import type { CredentialFileField } from "@alcove/printed-run-commands/connectionPathFields";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { HandoffKeptCredential } from "@alcove/console-job-api/jobHandoff";
import type { RefusedSftpServer } from "@alcove/console-job-api/jobCreateRefusal";
import type { RendezvousLeg } from "./jobRendezvous";
import type { SignalingServerProjection } from "@alcove/console-job-api/signalingServer";
import type { SuppliedServerCredential } from "./sftpServer";

/** The refusal of a supplied credential where the working folder holds no
 * sftp configuration the console runs in place. */
const SUPPLIED_CREDENTIAL_NOT_OPEN_MESSAGE =
  "Your working folder holds no SFTP alcove.yaml for this credential. Open " +
  "the configuration again.";

function isRegularFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** What {@link AuthoredResources} reads of the manager holding it, each as it
 * is when read. */
export interface AuthoredResourcesHost {
  /** The console's shared folders, each paired with the leg it is. */
  rendezvousLegs: () => Array<[string, RendezvousLeg]>;
  /** The configuration the operator last opened. */
  openedDocument: () => ExchangeSpec | undefined;
  /** Whether the manager's shutdown has completed. */
  shutdownCompleted: () => boolean;
}

/**
 * The SFTP connection, the coordination server, and the credentials for a run
 * in place that the operator gives the console, with the scratch files their
 * pasted credentials are written to.
 */
export class AuthoredResources {
  private readonly dataRoot: string;
  private readonly jobSecretsDir: string | undefined;
  private readonly credentialScratchDir: string | undefined;
  private readonly host: AuthoredResourcesHost;
  /**
   * The in-app authored SFTP connection, held in memory (never persisted; a
   * restart forgets it). Set by {@link authorSftpServer} and cleared by
   * {@link clearAuthoredSftpServer}; deleting an exchange keeps it, since a
   * retry deletes the failed exchange before creating the next.
   */
  authoredSftpServer: JobSftpServerEntry | undefined;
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
   * connection (clear, or a re-author that replaces it), unless an
   * `alcove.yaml` names it; absent when the authored credential is a file
   * reference the operator owns.
   */
  authoredMaterializedCredentialPath: string | undefined;
  /** The pasted credentials a write in progress names in `alcove.yaml`
   * ({@link holdWhileNamed}). */
  private readonly credentialsBeingNamed = new Set<string>();
  /**
   * The credentials the operator supplied for a run in place of an opened sftp
   * configuration, each in place of a credential field whose file the run
   * cannot read, with the server the file named when it was supplied. Held in
   * memory only and never written to `alcove.yaml`; set by
   * {@link supplyServerCredential} and dropped by
   * {@link clearSuppliedServerCredentials}, by opening a file naming another
   * server ({@link JobManager.openMountedConfiguration}), or by a save that
   * writes or removes its field ({@link dropReplacedServerCredentials}).
   */
  readonly suppliedServerCredentials = new Map<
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
  authoredSignalingServer: AuthoredSignalingServer | undefined;
  /** The advisories {@link authoredSignalingServer} was authored with. */
  private authoredSignalingWarnings: Array<string> = [];
  /** The ticket of the latest authoring or clearing request to arrive. */
  private signalingAuthoringLatestTicket = 0;
  /** The ticket of the latest request that changed the setting. A refused
   * `PUT` changes nothing, so it never makes an earlier `PUT` stale. */
  private signalingAuthoringCommittedTicket = 0;

  constructor(
    options: {
      dataRoot: string;
      jobSecretsDir: string | undefined;
      credentialScratchDir: string | undefined;
    },
    host: AuthoredResourcesHost,
  ) {
    this.dataRoot = options.dataRoot;
    this.jobSecretsDir = options.jobSecretsDir;
    this.credentialScratchDir = options.credentialScratchDir;
    this.host = host;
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
      this.host.rendezvousLegs().map(([dir]) => dir),
      this.jobSecretsDir,
      this.credentialScratchDir,
    );
    this.authoredSftpServer = result.entry;
    this.authoredCredentialWarnings = result.credentialWarnings;
    this.authoredMaterializedCredentialPath = result.materializedCredentialPath;
    this.releasePastedCredentials();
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
   * materialized pasted credential no `alcove.yaml` names. Idempotent. */
  clearAuthoredSftpServer(): void {
    this.authoredSftpServer = undefined;
    this.authoredCredentialWarnings = [];
    this.authoredMaterializedCredentialPath = undefined;
    this.releasePastedCredentials();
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
    const supplied = validateSuppliedCredential(
      field,
      body.credential,
      this.credentialPlaces(),
    );
    this.suppliedServerCredentials.set(field, {
      ...supplied,
      serverIdentity: mounted.serverIdentity,
    });
    this.releasePastedCredentials();
    return {
      supplied: this.suppliedCredentialSettings(),
      warnings: supplied.warnings,
    };
  }

  /** Where {@link validateSuppliedCredential} looks for a credential, and
   * keeps a pasted one. */
  credentialPlaces(): Parameters<typeof validateSuppliedCredential>[2] {
    return {
      dataRoot: this.dataRoot,
      rendezvousDirs: this.host.rendezvousLegs().map(([dir]) => dir),
      ...(this.jobSecretsDir !== undefined
        ? { secretsDir: this.jobSecretsDir }
        : {}),
      ...(this.credentialScratchDir !== undefined
        ? { scratchDir: this.credentialScratchDir }
        : {}),
      identityPaths: consoleSigningIdentityPaths(this.dataRoot),
    };
  }

  /** Drop every credential held for a run in place, deleting each one a
   * paste was written to. Idempotent. */
  clearSuppliedServerCredentials(): void {
    for (const field of CREDENTIAL_FILE_FIELDS)
      this.dropSuppliedServerCredential(field);
  }

  /** Drop the credential held for each field a save of the configuration wrote
   * or removed (`saved`): the line it stood in for is gone. */
  dropReplacedServerCredentials(
    saved: Partial<Record<CredentialFileField, string | null>>,
  ): void {
    for (const field of CREDENTIAL_FILE_FIELDS)
      if (saved[field] !== undefined) this.dropSuppliedServerCredential(field);
  }

  /** Drop the credential held for `field`, deleting the file a paste was
   * written to. */
  private dropSuppliedServerCredential(field: CredentialFileField): void {
    if (this.suppliedServerCredentials.delete(field))
      this.releasePastedCredentials();
  }

  /** The fields a credential is held for, as the file spells them. */
  suppliedCredentialSettings(): Array<string> {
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
   * configuration again, which drops it ({@link JobManager.openMountedConfiguration}).
   *
   * @throws {HeldCredentialServerChangedError} as above.
   */
  suppliedCredentialArgv(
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

  /** Delete every pasted credential that no `alcove.yaml` names and that
   * neither the authored connection, a run of the opened configuration, nor a
   * write in progress holds. A new one is held before this runs. Nothing is
   * deleted once the manager's shutdown has completed: the folder may then
   * hold the credentials of the manager started after it. */
  releasePastedCredentials(): void {
    if (this.credentialScratchDir === undefined) return;
    if (this.host.shutdownCompleted()) return;
    sweepPastedCredentials(
      this.credentialScratchDir,
      this.dataRoot,
      [
        this.authoredMaterializedCredentialPath,
        ...this.credentialsBeingNamed,
        ...[...this.suppliedServerCredentials.values()].map(
          ({ materializedPath }) => materializedPath,
        ),
      ].filter((filePath) => filePath !== undefined),
    );
  }

  /**
   * Record that the working folder's `alcove.yaml` names the pasted
   * credential at `filePath`, before the write that makes it so, and hold the
   * file until the function returned is called once that write has ended. That
   * call drops the record where the file does not name it, and releases what
   * nothing holds ({@link releasePastedCredentials}).
   */
  holdWhileNamed(filePath: string | undefined): () => void {
    if (filePath === undefined) return () => this.releasePastedCredentials();
    const recordedHere = recordNaming(filePath, this.dataRoot);
    this.credentialsBeingNamed.add(filePath);
    return () => {
      this.credentialsBeingNamed.delete(filePath);
      endNaming(filePath, this.dataRoot, recordedHere);
      this.releasePastedCredentials();
    };
  }

  /** {@link pastedCredentialPlace}, or undefined where a paste is refused. */
  pastedCredentialPlace():
    ReturnType<typeof pastedCredentialPlace> | undefined {
    return this.credentialScratchDir === undefined
      ? undefined
      : pastedCredentialPlace(this.credentialScratchDir);
  }

  /** The first credential `@path` among `credentials`, opened from
   * `referenceBase` ({@link credentialReferencePath}), that is in the
   * pasted-credential scratch directory, else undefined. */
  namedPastedCredential(
    credentials: Partial<Record<CredentialFileField, string>>,
    referenceBase: string,
  ): string | undefined {
    const scratchDir = this.credentialScratchDir;
    if (scratchDir === undefined) return undefined;
    for (const field of CREDENTIAL_FILE_FIELDS) {
      const filePath = credentialReferencePath(
        credentials[field],
        referenceBase,
      );
      if (
        filePath !== undefined &&
        isPathWithin(scratchDir, filePath, "strictly-under")
      )
        return filePath;
    }
    return undefined;
  }

  /** Where the pasted credential at `filePath` is kept, undefined where no
   * regular file is there or it goes with the container. */
  keptPastedCredential(
    filePath: string | undefined,
  ): HandoffKeptCredential | undefined {
    if (filePath === undefined || !isRegularFile(filePath)) return undefined;
    const place = this.pastedCredentialPlace();
    return place === "container" ? undefined : place;
  }

  /** The credential and signing-identity files the authored connection and
   * the opened configuration reference, and the account's signing identity
   * where that is the default, which the input listing leaves out
   * ({@link referencedCredentialPaths}). */
  referencedCredentialPaths(): Set<string> {
    const identity = defaultSigningIdentity(this.dataRoot);
    return referencedCredentialPaths(
      this.dataRoot,
      this.authoredSftpServer,
      this.host.openedDocument(),
      identity.inAccountFolder ? identity.path : undefined,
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
}
