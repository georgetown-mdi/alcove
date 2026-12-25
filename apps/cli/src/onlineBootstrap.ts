import {
  OperatorConfigError,
  PeerAbortError,
  UsageError,
} from "@alcove/errors/errors";
import { firstLinkBehindTransportWraps } from "@alcove/core/failureClass";
import { deriveHistoryVerifier } from "@alcove/core/rotationHistory";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { ServerProvision } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { PreparedExchange } from "@alcove/core/exchange";
import {
  detectFileConflicts,
  FileExistsError,
} from "@alcove/party-files/fileUtils";

import {
  acceptedSigningBlock,
  applyConnectionOverrides,
  persistFilledPayloadReceive,
  saveConfig,
} from "./config";
import { outcomeLineWriter } from "./exchangeOutcome";
import {
  configAppearedLateStep,
  configAppearedLateStepShown,
  isConfigAppearedLate,
  markConfigAppearedLate,
} from "./failureRemedy";
import type { ResolvedDataSpec } from "./dataSpec";
import { fileKeyStore, type KeyStore } from "./keyStore";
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
  isNoHealSaveFailure,
  runProtocol,
  type AuthPersist,
  type ProtocolConnectionConfig,
  type RunProtocolResult,
  type SigningPersist,
} from "./protocol";
import { preflightRun } from "./run/prepare";
import type { EventStreamEmitter } from "./eventStream";
import { startModeProvisionAsRead, wakeServerThrough } from "./serverProvision";
import {
  payloadReceiveFillConfirmation,
  reportPayloadReceiveFill,
} from "./termsChange";

/**
 * Default time the inviter waits, from printing the invitation to receiving the
 * partner's acceptance, before giving up. 15 minutes, per docs/SECURITY_DESIGN.md.
 */
export const DEFAULT_ACCEPT_TIMEOUT_SECONDS = 15 * 60;

/** What {@link runOnlineBootstrap} resolves with. */
export interface OnlineBootstrapResult {
  /** The run's outcome, as {@link RunProtocolResult.outcome} states it. */
  outcome: RunProtocolResult["outcome"];
  /** The config write's failure, when the hook could not write it. */
  configWriteError?: unknown;
}

// The note for a run that wrote or kept its configuration and then read its
// partner's abort. A check that refuses on one side only (the acceptor's
// deduplicate check, the receiving side's payload-fill confirmation) leaves
// the partner a key file and no configuration to retry from; the partner's
// run states which step it needs.
function partnerEndedAfterConfigurationNote(params: {
  config: string;
  key: RotatedKeyWords;
  accepting: boolean;
}): string {
  const { config, key, accepting } = params;
  const startOver = accepting
    ? `run 'alcove accept' on the new invitation your partner sends, ` +
      `which replaces the key ${key.place} in place`
    : `delete ${key.location}, then run 'alcove invite' without a URL to ` +
      `make a new invitation from ${config}`;
  return (
    `Your partner ended the exchange after the terms were exchanged. The ` +
    `configuration at ${config} and the rotated key ${key.place} ${key.kept}. ` +
    `If your partner's run says to start again from a new invitation, ` +
    `${startOver}. Otherwise, retry with 'alcove exchange'.`
  );
}

/** How a message names where the run saved its rotated key. */
interface RotatedKeyWords {
  /** The store's location, rendered for display. */
  location: string;
  /** "at" or "in" the location. */
  place: string;
  /** What the configuration and the key are, together. */
  kept: string;
}

function rotatedKeyWords(keyStore: KeyStore): RotatedKeyWords {
  const location = redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(keyStore.location),
  );
  return keyStore.kind === "file"
    ? { location, place: `at ${location}`, kept: "are on disk" }
    : { location, place: `in ${location}`, kept: "are saved" };
}

/** What {@link runOnlineBootstrap} takes. */
interface OnlineBootstrapParams {
  connection: ProtocolConnectionConfig;
  dataSpec: ResolvedDataSpec;
  prepared: PreparedExchange;
  sharedSecret: string;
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
  meetLonePartnerOfAnyAge?: boolean;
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
  /**
   * Under `reuseExistingConfig`, whether `connection` names the kept config's
   * own SFTP server. Set, a host key confirmed on first use is pinned in that
   * config; absent or false, the key is trusted for this run only and the
   * config, which names another server, is unchanged.
   */
  namesKeptServer?: boolean;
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
   * The arrival wait THIS run alone is bounded by, in seconds: the online
   * inviter's `--accept-timeout`, which bounds its wait for the partner at the
   * rendezvous. Applied to the live connection here and to nothing that is
   * written, so the configuration this bootstrap saves has only the budget its
   * `connection` already holds -- the operator's own `--peer-timeout`, or none,
   * in which case a later recurring `alcove exchange` takes the documented
   * `peer_timeout_ms` default rather than a wait sized for one interactive
   * setup. Absent for a caller whose run budget and persisted
   * budget are the same value (the online acceptor), which needs no override.
   */
  runOnlyPeerTimeoutSeconds?: number;
  /**
   * The start-mode `server.provision` block `connection` states, with its auth
   * `@path` references already read: by the command's argument parsing
   * (`serverProvisionRead`), so an unreadable file ends the command before it
   * prints an invitation, or from the kept configuration an acceptance runs
   * over. A block from the flag stays in `connection` with its references,
   * which the configuration saved below records.
   */
  provision?: ServerProvision;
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

/** What an online run has put on disk so far. */
interface OnlineSetupState {
  /** Set once {@link writeConfig} has written a fresh config. */
  configWritten: boolean;
  /**
   * Set when {@link writeConfig} is reached, which `runProtocol` calls only
   * after the terms exchange has saved the rotated key. A run keeping its
   * config never sets `configWritten`, so this is what tells one that saved
   * its key from one that ended earlier and cannot retry with it.
   */
  keyPersisted: boolean;
}

/**
 * Tell the operator how to go on from a run that stopped with both a config
 * and the rotated key on disk; log nothing for any other run.
 */
function logRecoveryNoteIfOnDisk(
  params: OnlineBootstrapParams,
  keyStore: KeyStore,
  state: OnlineSetupState,
  err?: unknown,
): void {
  if (!(
    state.configWritten ||
    (params.reuseExistingConfig && state.keyPersisted)
  ))
    return;
  const config = redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(params.configPath),
  );
  const key = rotatedKeyWords(keyStore);
  getLogger(params.loggerName).error(
    firstLinkBehindTransportWraps(err) instanceof PeerAbortError
      ? partnerEndedAfterConfigurationNote({
          config,
          key,
          accepting: params.expectedPartnerDeduplicate !== undefined,
        })
      : `the configuration at ${config} and the rotated key ${key.place} ` +
          `${key.kept}; retry with 'alcove exchange' to recover without ` +
          `re-inviting.`,
  );
}

/**
 * The `onlineSetup.writeConfig` step `runProtocol` calls; what it writes and
 * when is stated on {@link runOnlineBootstrap}.
 */
function writeConfig(
  params: OnlineBootstrapParams,
  eventStream: EventStreamEmitter | undefined,
  state: OnlineSetupState,
): void {
  state.keyPersisted = true;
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
  const configAppearedLate = (): UsageError => {
    const message = messageWithOperatorText`refusing to overwrite ${operatorSuppliedText(
      params.configPath,
    )}: a file appeared there after the initial conflict check. The rotated key was saved. ${configAppearedLateStep(
      params.configPath,
    )}`;
    return markConfigAppearedLate(
      keepOperatorSuppliedText(new UsageError(message.text), message),
    );
  };
  if (detectFileConflicts([params.configPath]).length > 0)
    throw configAppearedLate();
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
    // Synchronous, so `configWritten` below is set only after the write.
    saveConfig(params.configPath, firstConfig, {
      exclusive: true,
      log: getLogger(params.loggerName),
    }) satisfies void;
  } catch (err) {
    if (err instanceof FileExistsError) throw configAppearedLate();
    throw err;
  }
  state.configWritten = true;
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
 * A run that fails with both a config, written or kept, and the rotated key on
 * disk logs how to go on: retry with `alcove exchange`, or, where the
 * partner's abort ended it, retry or start over, since the partner may hold no
 * configuration. It then rejects with the exchange error, which the handler
 * reports. A run a signal cut short logs the same note and resolves with
 * `outcome: "interrupted"`; the caller writes no completion summary for it. A
 * run that stopped between saving the key and the config step gets its next
 * step from `runProtocol`, which takes this run's configuration as
 * `onlineSetup`.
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
  });
  assertHostKeyTrustCanBeEstablished(params.connection, hostKeyPersistence);

  await wakeServerThrough(provision, getLogger(params.loggerName));

  // On the original params.connection, before the clone below, so the pin
  // reaches both the live connect and the persisted config. A kept config is
  // not rewritten, so a pin for its own server is written now; a fresh one
  // takes it from writeConfig, so a failure before that leaves no pin and the
  // next attempt asks again (still failing closed, never silently downgraded).
  await establishHostKeyTrust(params.connection, {
    verbosity: params.verbosity,
    loggerName: params.loggerName,
    persistence: hostKeyPersistence,
  });

  // Cloned after the host-key step, so the live connect has its pin.
  // applyConnectionOverrides does the cloning: the credential application
  // returns a non-sftp connection as-is, and mutating that would persist this
  // run's own peer budget. The cast restores the ProtocolConnectionConfig
  // narrowing that both widen; neither changes the channel.
  const liveConnection = applyConnectionOverrides(
    applyConnectionCredentials(params.connection, credentials),
    { options: { peerTimeout: params.runOnlyPeerTimeoutSeconds } },
  ) as ProtocolConnectionConfig;

  const state: OnlineSetupState = { configWritten: false, keyPersisted: false };
  try {
    const runResult = await runProtocol({
      connection: liveConnection,
      auth,
      prepared: params.prepared,
      output: params.output,
      csvDelimiter: params.csvDelimiter,
      verbosity: params.verbosity,
      loggerName: params.loggerName,
      logFile: params.logFile,
      writeRecord: params.writeRecord,
      signing,
      signingWithoutRecordWarned,
      undeclaredColumnsWarned,
      memoryBudgetReported,
      arrivalWait:
        params.runOnlyPeerTimeoutSeconds === undefined
          ? "exchange"
          : "online-invitation",
      onSignalingRegistered: params.onSignalingRegistered,
      writeOutcomeLine: outcomeLineWriter(
        getLogger(params.loggerName),
        params.writePlainLine,
      ),
      onlineSetup: {
        configPath: params.configPath,
        kept: params.reuseExistingConfig === true,
        writeConfig: () => writeConfig(params, eventStream, state),
      },
      // The machine stream opened above is undefined when the flag is off,
      // which is runProtocol's own "no stream" state.
      fileSyncRuntime: {
        sweepExchangeFiles: params.sweepExchangeFiles,
        forceRetainSweep: params.forceRetainSweep,
        meetLonePartnerOfAnyAge: params.meetLonePartnerOfAnyAge,
        writeWithoutRenamingNoticeShown: params.writeWithoutRenamingNoticeShown,
        eventStream,
      },
      // Record a receive list the run fills into the configuration the step
      // above wrote or kept. A run whose configuration write failed has none
      // to record into, so it stops before any data moves, as a failed record
      // does.
      recordPayloadReceiveFill: (columns) => {
        if (state.configWritten || params.reuseExistingConfig === true) {
          persistFilledPayloadReceive(params.configPath, columns);
          return;
        }
        const message = messageWithOperatorText`the payload columns your partner declares it sends could not be recorded as linkage_terms.payload.receive, because ${operatorSuppliedText(
          params.configPath,
        )} was not written, so the run stopped before any data moved. Resolve the configuration write error reported above and run again.`;
        throw keepOperatorSuppliedText(
          new OperatorConfigError(message.text),
          message,
        );
      },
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

    if (runResult.outcome === "interrupted") {
      logRecoveryNoteIfOnDisk(params, keyStore, state);
      return { outcome: "interrupted" };
    }
    return {
      outcome: "completed",
      configWriteError: runResult.configWriteError,
    };
  } catch (err) {
    // A rotated secret one side could not save leaves the two on different
    // secrets, and the error states the new invitation instead.
    if (!isNoHealSaveFailure(err))
      logRecoveryNoteIfOnDisk(params, keyStore, state, err);
    throw err;
  }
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
  const inStore = keyStore.kind !== "file";
  // " to PATH" or " in LOCATION", after "saved".
  const keyPlace = `${inStore ? " in" : " to"} ${rotatedKeyWords(keyStore).location}`;
  const keepPrivate = inStore ? "" : " Keep the key file private.";
  if (params.reuseExistingConfig && params.configWriteError === undefined) {
    // Reuse skips the config write, so there is normally no configWriteError; the
    // existing config stands and only the rotated key was saved. The
    // `configWriteError === undefined` guard makes that invariant explicit: a
    // contradictory error here is not swallowed as success but falls through to
    // the error branch below.
    log.info(
      `exchange complete; reused the existing configuration at ${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(params.configFile),
      )} and saved the rotated key${keyPlace}.${keepPrivate}`,
    );
    return;
  }
  if (params.configWriteError === undefined) {
    log.info(
      `exchange complete; saved config to ${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(params.configFile),
      )} and the rotated key${keyPlace}.${keepPrivate}`,
    );
    return;
  }
  // Both sentences below name the same path, and it is the operator's own, so
  // it renders once as they typed it rather than escaped per mention.
  const configFileDisplay = redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(params.configFile),
  );
  if (isConfigAppearedLate(params.configWriteError)) {
    log.error(
      `exchange complete and the rotated key was saved${keyPlace}, but a ` +
        `file appeared at ${configFileDisplay} after the initial ` +
        `conflict check, so the configuration was not written. ` +
        `${configAppearedLateStepShown(params.configFile)}${keepPrivate}`,
    );
    return;
  }
  log.error(
    `exchange complete and the rotated key was saved${keyPlace}, ` +
      `but the configuration could not be written to ${configFileDisplay} ` +
      `(its cause was logged when the write failed). The rotated key is saved, ` +
      `so you do not need to re-invite: recreate ${configFileDisplay} to ` +
      `match your connection and linkage settings before running a recurring ` +
      `'alcove exchange'.${keepPrivate}`,
  );
}
