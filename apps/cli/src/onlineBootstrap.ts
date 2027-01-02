import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import { getLogger } from "@alcove/untrusted-text/logger";
import type { ServerProvision } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import { shownPath } from "@alcove/party-files/commandLine";
import {
  detectFileConflicts,
  FileExistsError,
} from "@alcove/party-files/fileUtils";
import { ownSigningIdentityFiles } from "@alcove/party-files/signingIdentityLocation";

import {
  acceptedSigningBlock,
  applyConnectionOverrides,
  persistFilledPayloadReceive,
  saveConfig,
} from "./config";
import { outcomeLineWriter } from "./exchangeOutcome";
import {
  configAppearedLateAfterExchangeStep,
  configAppearedLateClauseShown,
  configAppearedLateRefusal,
  isConfigAppearedLate,
  markRemedyContext,
  recreateConfigurationClause,
  type InvitationWaitEnd,
  type KeptHostKeyPin,
} from "./failureRemedy";
import type { ResolvedDataSpec } from "./dataSpec";
import { folderSourcesFromUrl } from "./connection/folderSources";
import { fileKeyStore, type KeyStore } from "./keyStore";
import { keyStoreWords } from "./keyStoreWords";
import {
  acceptedPinNotice,
  writeAcceptanceRecordReportingLoss,
} from "./acceptedTermsRecords";
import {
  applyConnectionCredentials,
  readConnectionCredentials,
} from "./util/atSignRefs";
import type { ResolvedConnectionCredentials } from "./util/atSignRefs";
import {
  assertHostKeyTrustCanBeEstablished,
  establishHostKeyTrust,
  type HostKeyPersistence,
} from "./hostKeyTrust";
import {
  runProtocol,
  type AuthPersist,
  type ProtocolConnectionConfig,
  type RunProtocolResult,
  type SigningPersist,
} from "./protocol";
import { preflightRun } from "./run/prepare";
import type { EventStreamEmitter } from "./eventStream";
import { saveRunColumns } from "./runColumns";
import { startModeProvisionAsRead, wakeServerThrough } from "./serverProvision";
import {
  payloadReceiveFillConfirmation,
  reportPayloadReceiveFill,
} from "./termsChange";

/** The times of an invitation an online inviter has just issued. */
export interface IssuedInvitationTimes {
  expires: string;
  /**
   * How long the run waits for the partner from the moment the invitation is
   * issued, at most its lifetime. It bounds this run alone and is not written,
   * so the configuration the bootstrap saves has only the budget its
   * `connection` already holds -- the operator's own `--peer-timeout`, or
   * none, in which case a later recurring `alcove exchange` takes the
   * documented `peer_timeout_ms` default rather than a wait sized for one
   * interactive setup.
   */
  waitSeconds: number;
  /** What sets `waitSeconds`. */
  waitEnd: InvitationWaitEnd;
}

// Covers the time from printing an invitation to reading the folder.
const ISSUED_INVITATION_MAX_HELLO_AGE_SECONDS = 15 * 60;

/**
 * The `ignore_files_older_than_ms` of an online inviter's run, in seconds, or
 * `undefined` to leave the connection's own. No partner can have answered an
 * invitation before it was printed, so an older unanswered hello is not this
 * invitation's partner, however long the run waits.
 */
function issuedInvitationHelloAgeSeconds(
  connection: ProtocolConnectionConfig,
  issued: IssuedInvitationTimes | undefined,
): number | undefined {
  if (
    issued === undefined ||
    connection.channel === "webrtc" ||
    connection.options?.retainFiles !== true ||
    connection.options.ignoreFilesOlderThanMs !== undefined
  )
    return undefined;
  return Math.min(issued.waitSeconds, ISSUED_INVITATION_MAX_HELLO_AGE_SECONDS);
}

/** What {@link runOnlineBootstrap} resolves with. */
export interface OnlineBootstrapResult {
  /** The run's outcome, as {@link RunProtocolResult.outcome} states it. */
  outcome: RunProtocolResult["outcome"];
  /** The config write's failure, when the hook could not write it. */
  configWriteError?: unknown;
}

/** What {@link runOnlineBootstrap} takes. */
interface OnlineBootstrapParams {
  connection: ProtocolConnectionConfig;
  dataSpec: ResolvedDataSpec;
  prepared: PreparedExchange;
  sharedSecret: string;
  /** When the invitation expires; an inviter with `issueInvitation` leaves it
   * unset. */
  expires: string | undefined;
  /**
   * The kept configuration's `authentication.token_max_age_days`, which stamps
   * the rotated secret's expiry as `alcove exchange` stamps it. Absent, the
   * rotated secret does not expire.
   */
  tokenMaxAgeDays?: number;
  keyPath: string;
  /**
   * The store the rotated secret is saved in, holding nothing before the run:
   * the Vault secret the `key_store` of the kept configuration, or of the one
   * `dataSpec` writes, names, opened. Absent, the key file at `keyPath`.
   */
  keyStore?: KeyStore;
  configPath: string;
  output: string | undefined;
  /**
   * The field delimiter this run's result CSV is written with -- the one its
   * input was read by. Omit it, or choose detection, to write commas. The
   * configuration this bootstrap saves records it through `dataSpec`, so a
   * later recurring `alcove exchange` reads and writes by the same delimiter
   * with no flag.
   */
  csvDelimiter?: string;
  verbosity: number;
  loggerName: string;
  /**
   * The `--log-file` path this command's diagnostics were redirected to, or
   * `undefined` when they go to stderr. Threaded to runProtocol, whose PSI
   * progress display draws its live line only on a terminal it shares with
   * them.
   */
  logFile?: string;
  writeRecord?: boolean;
  /** `--sweep-exchange-files` and `--force-retain-sweep`, as `alcove
   * exchange` takes them (see protocol.FileSyncRuntimeOptions). */
  sweepExchangeFiles?: boolean;
  forceRetainSweep?: boolean;
  /** See protocol.FileSyncRuntimeOptions. */
  meetYoungestPartnerHello?: boolean;
  /**
   * The `--outbound-path` the command was given, so a shared folder's failure
   * names the flag, and the `file://` URL for the folder the URL names.
   */
  outboundPathFlag?: string;
  /**
   * `--event-stream`: emit the opt-in NDJSON machine-interface stream on fd 3
   * for the online exchange (see protocol.FileSyncRuntimeOptions and
   * docs/spec/CLI_EVENTS.md): the emitter the command opened, or the flag,
   * which this bootstrap opens before its host-key step. Either way the
   * emitter is handed to runProtocol. Undefined/false on the offline
   * invite/accept paths, which never reach runProtocol.
   */
  eventStream?: boolean | EventStreamEmitter;
  /** Keep the config at `configPath`, which the caller has reconciled. */
  reuseExistingConfig?: boolean;
  /** Under `reuseExistingConfig`, the kept config's `signing.identity_file`,
   * as it writes it. */
  keptIdentityFile?: string;
  /** Under `reuseExistingConfig`, the kept config's `linkage_terms` as the
   * command read them. The run saves its columns only while the file states the
   * same linkage fields and keys. */
  keptTerms?: LinkageTerms;
  /**
   * Under `reuseExistingConfig`, whether `connection` names the kept config's
   * own SFTP server. Set, a host key confirmed on first use is pinned in that
   * config; absent or false, the key is trusted for this run only and the
   * config, which names another server, is unchanged.
   */
  namesKeptServer?: boolean;
  /** See protocol.OnlineSetup.keptHostKeyPin. */
  keptHostKeyPin?: KeptHostKeyPin;
  /** See protocol.FileSyncRuntimeOptions. */
  settingOptions?: ReadonlySet<string>;
  /** See protocol.FileSyncRuntimeOptions. */
  writeWithoutRenamingNoticeShown?: boolean;
  /**
   * The online ACCEPTOR's terms-side commitment for THIS acceptance: the
   * `deduplicate` the invitation declared for the INVITING party's own side
   * (`token.linkageTerms.deduplicate`), recorded as the config's
   * `expectedPartnerDeduplicate` so a later recurring `alcove exchange` refuses a
   * partner presenting any other value at the terms exchange
   * (assertPresentedDeduplicateMatchesInvitation) -- the online sibling of the
   * offline-accept persistence.
   *
   * `undefined` is a caller with no declaration to bind -- the online INVITER,
   * which accepted nothing -- and persists no field, leaving whatever the config
   * already has. The linkage-terms schema makes `deduplicate` mandatory, so an
   * acceptance always passes a boolean and never lands the config unbound.
   */
  expectedPartnerDeduplicate?: boolean;
  /**
   * The online ACCEPTOR's pin of the inviter's signing fingerprint, where the
   * invitation states one: written as `signing.partner_fingerprint` in the
   * acceptance hook's first write. Not written on the reuse path, whose caller
   * pins the kept config before the run starts. Absent, no pin is written.
   */
  inviterSigningFingerprint?: string;
  /**
   * The online ACCEPTOR's own signing identity: the run signs with
   * `persist`, and a fresh configuration is written signing with
   * `identityFile`, as given, or with no path where the identity is at the
   * default location. Absent, the run does not sign.
   */
  acceptorSigning?: { persist: SigningPersist; identityFile?: string };
  /**
   * The start-mode `server.provision` block `connection` states, with its auth
   * `@path` references already read: by the command's argument parsing
   * (`serverProvisionRead`), so an unreadable file ends the command before it
   * gives out an invitation, or from the kept configuration an acceptance runs
   * over. A block from the flag stays in `connection` with its references,
   * which the configuration saved below records.
   */
  provision?: ServerProvision;
  /**
   * The online inviter's: sets the invitation's expiry and, on a channel that
   * gives out the invitation before connecting, does so. Called once, when the
   * server is up and before the run's first connection to it, so neither the
   * lifetime nor the wait is spent on a server that is still starting. What it
   * resolves with replaces `expires` and bounds this run's wait. Absent on an
   * acceptance, whose wait is the one its connection states.
   */
  issueInvitation?: () => Promise<IssuedInvitationTimes>;
  /** Values behind `connection`'s `@path` references when the caller already read them; absent, read here. */
  credentials?: ResolvedConnectionCredentials;
  /**
   * Whether the operator is there to answer a question: set, a run that fills
   * `payload.receive` from the partner's declared send set, holding no list of
   * the columns it receives, first asks whether to take them
   * (`payloadReceiveFillConfirmation`). Absent or false, it takes them without
   * asking.
   */
  interactive?: boolean;
  /**
   * The command's unfiltered writer (`ConfiguredLogging.writePlainLine`),
   * which an unattended run's fill notice goes through so it reaches stderr
   * or the `--log-file` at every `--log-level`.
   */
  writePlainLine: (line: string) => void;
  /** See {@link RunProtocolOptions.onSignalingRegistered}. */
  onSignalingRegistered?: () => void;
}

/**
 * The `onlineSetup.writeConfig` step `runProtocol` calls; what it writes and
 * when is stated on {@link runOnlineBootstrap}.
 */
function writeConfig(
  params: OnlineBootstrapParams,
  eventStream: EventStreamEmitter | undefined,
): void {
  if (params.reuseExistingConfig) {
    // A prior acceptance's value left here would falsely abort the next
    // recurring exchange.
    if (params.expectedPartnerDeduplicate !== undefined)
      writeAcceptanceRecordReportingLoss(
        params.configPath,
        params.expectedPartnerDeduplicate,
        {
          log: {
            warn: (message: string) =>
              getLogger(params.loggerName).warn(message),
          },
          eventStream,
        },
      );
    // The config is not checked again here: one deleted during the handshake
    // cannot be prevented once the rotated key is saved. That window is
    // immaterial with a single user on the machine.
    return;
  }
  if (detectFileConflicts([params.configPath]).length > 0)
    throw configAppearedLateRefusal(params.configPath);
  const firstConfig: ExchangeSpec = {
    connection: params.connection,
    ...params.dataSpec,
    ...(params.expectedPartnerDeduplicate !== undefined
      ? {
          expectedPartnerDeduplicate: params.expectedPartnerDeduplicate,
        }
      : {}),
    ...(params.inviterSigningFingerprint !== undefined
      ? {
          signing: acceptedSigningBlock(
            params.inviterSigningFingerprint,
            params.acceptorSigning,
          ),
        }
      : {}),
  };
  try {
    // Synchronous, so the notice below follows the write.
    saveConfig(params.configPath, firstConfig, {
      exclusive: true,
      log: getLogger(params.loggerName),
    }) satisfies void;
  } catch (err) {
    if (err instanceof FileExistsError)
      throw configAppearedLateRefusal(params.configPath);
    throw err;
  }
  if (params.inviterSigningFingerprint !== undefined) {
    const notice = acceptedPinNotice(
      "set",
      params.inviterSigningFingerprint,
      params.configPath,
    );
    if (notice !== undefined) getLogger(params.loggerName).info(notice);
  }
}

/**
 * Run the connect -> key exchange -> exchange path shared by online invite
 * and online accept. `runProtocol` opens the connection, completes the
 * handshake with `sharedSecret`/`expires`, saves the rotated token, which
 * expires only under `tokenMaxAgeDays`, in the key store inside the terms
 * exchange, then calls {@link writeConfig}, and finally runs the exchange.
 *
 * What the run persists:
 *
 * - A new config is created once, after this side's terms exchange and the
 *   checks after it have passed and before any linkage key or payload row
 *   moves. A data exchange that fails later leaves both the rotated key and
 *   the config, recoverable without re-inviting; a run that ends earlier -- a
 *   failed handshake, or terms either party refused -- leaves no config.
 * - It holds `connection` as given: an `@path` credential reference, never
 *   the secret it names, and no `authentication`, which `saveConfig` strips
 *   regardless.
 * - A failed config write does not by itself stop the exchange and is
 *   returned as `configWriteError`. A file that appeared at `configPath` since
 *   the command's own conflict check is such a failure, and is not overwritten.
 * - With `reuseExistingConfig`, the config is kept as the accept path
 *   reconciled it with the invitation and the URL, and is not rewritten whole.
 *   The acceptance's record of the partner's declared deduplicate is edited
 *   into it, and a lost write of that record also leaves the exchange running.
 *   A run that succeeds adds the columns and cleaning it used where the config
 *   states none ({@link saveRunColumns}).
 * - Each of those two losses reports through {@link reportPersistenceLoss}:
 *   the human log states the cause, the machine-interface stream sends a
 *   `warning`, and the process exits `PERSISTENCE_LOSS_EXIT_CODE` rather than
 *   a clean 0 an unattended supervisor would take for a complete setup.
 * - Other in-place edits stop the run when they fail: a first-use host-key pin
 *   in a kept config that names the run's server, and, in a kept or new one,
 *   a filled `linkage_terms.payload.receive` list and a signing run's
 *   first-contact partner certificate pin. The `payload.receive` fill also
 *   stops the run where the config write failed.
 *
 * A run that fails rejects with the exchange error, which the handler reports.
 * One a signal cut short resolves with `outcome: "interrupted"`; the caller
 * writes no completion summary for it. How to go on from the key and the
 * config either left is stated by `runProtocol`, which takes this run's
 * configuration as `onlineSetup`.
 */
export async function runOnlineBootstrap(
  params: OnlineBootstrapParams,
): Promise<OnlineBootstrapResult> {
  // `connection` is already narrowed to the channels runProtocol supports
  // (ProtocolConnectionConfig); authentication is passed to runProtocol on its
  // own parameter rather than embedded in the connection config.
  const keyStore = params.keyStore ?? fileKeyStore(params.keyPath);
  const auth: AuthPersist = {
    sharedSecret: params.sharedSecret,
    expires: params.expires,
    ...(params.tokenMaxAgeDays !== undefined && {
      tokenMaxAgeDays: params.tokenMaxAgeDays,
    }),
    keyStore,
    saveKeyFileExclusively: true,
    invitationVerifier: await deriveHistoryVerifier(params.sharedSecret),
  };

  // Read ahead of the host-key step, whose first-use probe opens a real
  // transport: a missing, unreadable, or empty `@path` file is a UsageError
  // (exit 64) decided from this party's own filesystem. The values are held
  // aside, not applied to params.connection, which is what is persisted.
  const credentials =
    params.credentials ?? readConnectionCredentials(params.connection);
  const provision = startModeProvisionAsRead(
    params.connection,
    params.provision,
  );
  const hostKeyPersistence: HostKeyPersistence =
    params.reuseExistingConfig !== true
      ? { mode: "save-with-config", configPath: params.configPath }
      : params.namesKeptServer === true
        ? { mode: "write-now", configPath: params.configPath }
        : { mode: "ephemeral", keptConfigPath: params.configPath };
  const signing = params.acceptorSigning?.persist ?? null;
  // preflightRun opens the event stream where the command has not, so this
  // bootstrap's own persistence losses go out on the stream that takes the
  // run's terminal event. It also makes runProtocol's own local checks, so
  // each, like the non-interactive host-key refusal after it, comes before the
  // wake call and the host-key probe, as in `alcove exchange`.
  const {
    eventStream,
    signingWithoutRecordWarned,
    undeclaredColumnsWarned,
    inputReadingReported,
    memoryBudgetReported,
  } = await preflightRun({
    connection: params.connection,
    auth,
    prepared: params.prepared,
    output: params.output,
    signing,
    writeRecord: params.writeRecord,
    verbosity: params.verbosity,
    loggerName: params.loggerName,
    logFile: params.logFile,
    eventStream: params.eventStream,
    configuration: {
      path: params.configPath,
      csvDelimiter: params.csvDelimiter,
    },
  });
  // The address and credentials of an online setup come from its command line.
  const sftpSources = {
    sftpSettings: "command-line",
    keptHostKeyPin: params.keptHostKeyPin,
  } as const;
  try {
    assertHostKeyTrustCanBeEstablished(params.connection, hostKeyPersistence);
  } catch (err) {
    throw markRemedyContext(err, sftpSources);
  }

  await wakeServerThrough(
    provision,
    params.connection,
    getLogger(params.loggerName),
  );
  const issued = await params.issueInvitation?.();
  const waitEndsAt =
    issued === undefined ? undefined : Date.now() + issued.waitSeconds * 1000;

  // On the original params.connection, before the clone below, so the pin
  // reaches both the live connect and the persisted config. A kept config is
  // not rewritten, so a pin for its own server is written now; a fresh one
  // takes it from writeConfig, so a failure before that leaves no pin and the
  // next attempt asks again (still failing closed, never silently downgraded).
  try {
    await establishHostKeyTrust(params.connection, {
      verbosity: params.verbosity,
      loggerName: params.loggerName,
      persistence: hostKeyPersistence,
    });
  } catch (err) {
    throw markRemedyContext(err, sftpSources);
  }

  // Cloned after the host-key step, so the live connect has its pin.
  // applyConnectionOverrides does the cloning: the credential application
  // returns a non-sftp connection as-is, and mutating that would persist this
  // run's own peer budget. The cast restores the ProtocolConnectionConfig
  // narrowing that both widen; neither changes the channel.
  const liveConnection = applyConnectionOverrides(
    applyConnectionCredentials(params.connection, credentials),
    {
      options: {
        peerTimeout:
          waitEndsAt === undefined
            ? undefined
            : Math.max(1, Math.ceil((waitEndsAt - Date.now()) / 1000)),
        ignoreFilesOlderThan: issuedInvitationHelloAgeSeconds(
          params.connection,
          issued,
        ),
      },
    },
  ) as ProtocolConnectionConfig;

  const writeOutcomeLine = outcomeLineWriter(
    getLogger(params.loggerName),
    params.writePlainLine,
  );
  const runResult = await runProtocol({
    connection: liveConnection,
    auth: issued === undefined ? auth : { ...auth, expires: issued.expires },
    prepared: params.prepared,
    output: params.output,
    csvDelimiter: params.csvDelimiter,
    verbosity: params.verbosity,
    loggerName: params.loggerName,
    logFile: params.logFile,
    writeRecord: params.writeRecord,
    signing,
    ...(params.reuseExistingConfig === true && {
      ownSigningIdentityFiles: ownSigningIdentityFiles({
        configured: params.keptIdentityFile,
        configFile: params.configPath,
      }),
    }),
    signingWithoutRecordWarned,
    undeclaredColumnsWarned,
    inputReadingReported,
    memoryBudgetReported,
    arrivalWait: issued === undefined ? "exchange" : "online-invitation",
    invitationWaitEnd: issued?.waitEnd,
    onSignalingRegistered: params.onSignalingRegistered,
    writeOutcomeLine,
    onlineSetup: {
      keptHostKeyPin: params.keptHostKeyPin,
      configPath: params.configPath,
      kept: params.reuseExistingConfig === true,
      accepting: params.expectedPartnerDeduplicate !== undefined,
      writeConfig: () => writeConfig(params, eventStream),
    },
    // The machine stream opened above is undefined when the flag is off,
    // which is runProtocol's own "no stream" state.
    fileSyncRuntime: {
      sweepExchangeFiles: params.sweepExchangeFiles,
      forceRetainSweep: params.forceRetainSweep,
      meetYoungestPartnerHello: params.meetYoungestPartnerHello,
      settingOptions: params.settingOptions,
      writeWithoutRenamingNoticeShown: params.writeWithoutRenamingNoticeShown,
      // A split pair without the flag is the invitation's, which has no source.
      ...(params.connection.channel === "filedrop" &&
        (params.connection.path !== undefined ||
          params.outboundPathFlag !== undefined) && {
          folderSources: folderSourcesFromUrl(
            params.connection,
            params.outboundPathFlag,
          ),
        }),
      eventStream,
      ...(params.reuseExistingConfig === true && {
        onExchangeSucceeded: (result) =>
          saveRunColumns({
            configPath: params.configPath,
            statedTerms: params.keptTerms,
            prepared: params.prepared,
            result,
            writeLine: writeOutcomeLine,
            eventStream,
            log: getLogger(params.loggerName),
          }),
      }),
    },
    recordPayloadReceiveFill: (columns) =>
      persistFilledPayloadReceive(params.configPath, columns),
    payloadReceiveFillNotice: (columns) =>
      reportPayloadReceiveFill({
        columns,
        recordedIn: params.configPath,
        unattendedWriter:
          params.interactive === true ? undefined : params.writePlainLine,
        eventStream,
        log: getLogger(params.loggerName),
      }),
    onPayloadReceiveFill: payloadReceiveFillConfirmation({
      configPath: params.configPath,
      configWrittenAfterChecks: params.reuseExistingConfig !== true,
      interactive: params.interactive === true,
      log: getLogger(params.loggerName),
    }),
  });

  return runResult.outcome === "interrupted"
    ? { outcome: "interrupted" }
    : { outcome: "completed", configWriteError: runResult.configWriteError };
}

/**
 * Log the post-exchange outcome of an online invite/accept run: what was
 * saved, and whether the config was kept or could not be written. A failed
 * config write is summarized at `error`, not `warn`, so it stays visible
 * alongside the cause `runProtocol` already logged, which it points back to.
 *
 * An interrupted run gets no summary: the signal handler reports it, and
 * nothing here may say a file was saved that the run did not write.
 *
 * This is the human summary only: it moves no process state. The exit code a
 * wrapper gates on is set by `runProtocol` at the failure itself, not by this
 * function.
 */
export function logOnlineBootstrapOutcome(
  log: ReturnType<typeof getLogger>,
  params: {
    outcome: OnlineBootstrapResult["outcome"];
    configFile: string;
    keyFile: string;
    /** The store the run saved its key in, where it is not the key file. */
    keyStore?: KeyStore;
    configWriteError?: unknown;
    reuseExistingConfig?: boolean;
  },
): void {
  if (params.outcome === "interrupted") return;
  const keyStore = params.keyStore ?? fileKeyStore(params.keyFile);
  const { savedPlace, keepPrivate } = keyStoreWords(keyStore.kind);
  // " to PATH" or " in LOCATION", after "saved".
  const keyPlace = ` ${savedPlace} ${shownPath(keyStore.location)}`;
  if (params.reuseExistingConfig && params.configWriteError === undefined) {
    // Reuse skips the config write, so there is normally no configWriteError; the
    // existing config stands and only the rotated key was saved. The
    // `configWriteError === undefined` guard makes that invariant explicit: a
    // contradictory error here is not swallowed as success but falls through to
    // the error branch below.
    log.info(
      `exchange complete; reused the existing configuration at ${shownPath(params.configFile)} and saved the rotated key${keyPlace}.${keepPrivate}`,
    );
    return;
  }
  if (params.configWriteError === undefined) {
    log.info(
      `exchange complete; saved config to ${shownPath(params.configFile)} and the rotated key${keyPlace}.${keepPrivate}`,
    );
    return;
  }
  // Both sentences below name the same path, and it is the operator's own, so
  // it renders once as they typed it rather than escaped per mention.
  const configFileDisplay = shownPath(params.configFile);
  const files = {
    configPath: params.configFile,
    keyPath: keyStore.location,
    keyStoreKind: keyStore.kind,
  };
  if (isConfigAppearedLate(params.configWriteError)) {
    log.error(
      `the rotated key was saved${keyPlace}, but ` +
        `${configAppearedLateClauseShown(params.configFile)}. ` +
        `${configAppearedLateAfterExchangeStep(files)}${keepPrivate}`,
    );
    return;
  }
  log.error(
    `exchange complete and the rotated key was saved${keyPlace}, ` +
      `but the configuration could not be written to ${configFileDisplay} ` +
      `(its cause was logged when the write failed), so ` +
      recreateConfigurationClause(files) +
      keepPrivate,
  );
}
