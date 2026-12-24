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
import { detectFileConflicts, FileExistsError } from "./fileUtils";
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

// --- connection -> endpoint (producer) --------------------------------------

/**
 * The credential-free connection-endpoint producer lives in @alcove/core, next
 * to the endpoint schemas; re-exported here so the CLI's invitation call sites
 * keep importing it from this module. Its EndpointSourceConnectionConfig
 * parameter is structurally the CLI's ProtocolConnectionConfig less filedrop,
 * whose invitation names its folders (filedropInvitationEndpoint in
 * commands/invite.ts), so the invite-side callers pass an sftp or webrtc
 * connection unchanged.
 */
export { endpointFromConnection } from "@alcove/core/config/endpointProducer";

// --- shared secret --------------------------------------------------------------

/**
 * Secret generation lives in @alcove/core (one definition shared with the web
 * inviter, per the CONTRIBUTING rule against re-implementing crypto helpers);
 * re-exported here so the CLI's invitation call sites keep importing it from this
 * module.
 */
export { generateSharedSecret } from "@alcove/connection-settings/connection";

// --- Online exchange ---------------------------------------------------------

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

/** How the recovery notes name where the run saved its rotated key. */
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

/**
 * Run the connect -> key exchange -> exchange path shared by online invite
 * and online accept, persisting the config once the terms exchange and the
 * checks after it have passed. `runProtocol` opens the connection, completes
 * the handshake with `sharedSecret`/`expires`, writes the rotated token, which
 * expires only under `tokenMaxAgeDays`, to `keyPath` inside the terms exchange,
 * then -- via the `onlineSetup.writeConfig` step passed below -- writes the
 * config, and finally runs the exchange.
 *
 * Persisting from that step (not after `runProtocol` returns) means a run whose
 * data exchange fails after it still leaves both the rotated key and the
 * config on disk, recoverable without re-inviting; a run that ends before it
 * -- a failed handshake, or terms either party refused at the terms exchange
 * or a check after it -- never reaches it, so it leaves no config.
 * A config-write failure is non-fatal -- the exchange still runs -- and is
 * returned as `configWriteError` rather than claiming the config was saved.
 *
 * Every persistence this path can lose without losing the exchange -- that
 * config write and the reuse path's consent-record refreshes -- reports through
 * {@link reportPersistenceLoss}: the human log states the cause, the
 * machine-interface stream sends a `warning`, and the process exits
 * `PERSISTENCE_LOSS_EXIT_CODE` rather than a clean 0 an unattended
 * supervisor would read as a fully provisioned setup.
 *
 * When the exchange itself fails after the config was already written, this
 * function logs that the config and key are on disk -- so the user retries with
 * `alcove exchange` rather than re-inviting -- and then rejects with the
 * exchange error (the handler's error path reports the error itself). A run
 * the partner's abort ended gets a note naming both steps, starting over and
 * retrying, since the partner may hold no configuration. The note is logged
 * only when the config write actually succeeded, so a write failure followed
 * by an exchange failure never claims a config that is not there.
 * A run that saved the rotated key and stopped before the configuration step
 * gets the step for what it left from `runProtocol`, which takes this run's
 * configuration as `onlineSetup`. A run a signal cut short resolves with
 * `outcome: "interrupted"` after the same note, and the caller writes no
 * completion summary for it.
 *
 * The persisted config holds the plain `connection` (no `authentication`);
 * `saveConfig` strips any shared-secret material regardless. A budget that
 * bounds this run alone (`runOnlyPeerTimeoutSeconds`) is applied to the live
 * connection below and to nothing else, so it reaches neither write.
 *
 * With `reuseExistingConfig`, the config write is skipped: the accept path has
 * already reconciled a pre-existing config against the invitation and the URL,
 * so its connection, linkage, and operator content stand (the rotated key is
 * still saved by `runProtocol`). The acceptance's own machine-managed consent
 * record -- the partner's declared deduplicate -- is the exception, refreshed
 * surgically in place. Otherwise
 * the hook re-gates the config path immediately before writing, matching the
 * offline path's `provisionConfigAndKey` re-gate, and reports a conflict as a
 * non-fatal `configWriteError` rather than aborting the already-completed
 * exchange.
 */
export async function runOnlineBootstrap(params: {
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
  /**
   * `--event-stream`: emit the opt-in NDJSON machine-interface stream on fd 3
   * for the online exchange (see protocol.FileSyncRuntimeOptions and
   * docs/spec/CLI_EVENTS.md): the emitter the command opened, or the flag,
   * which this bootstrap opens before its host-key step. Either way the
   * emitter is handed to runProtocol. Undefined/false on the offline
   * invite/accept paths, which never reach runProtocol.
   */
  eventStream?: boolean | EventStreamEmitter;
  /**
   * Keep a pre-existing, already-reconciled config: skip the config write, and
   * refresh only the acceptance's machine-managed consent records in place.
   */
  reuseExistingConfig?: boolean;
  /**
   * The online ACCEPTOR's terms-side commitment for THIS acceptance: the
   * `deduplicate` the invitation declared for the INVITING party's own side
   * (`token.linkageTerms.deduplicate`), recorded as the config's
   * `expectedPartnerDeduplicate` so a later recurring `alcove exchange` refuses a
   * partner presenting any other value at the terms exchange
   * (assertPresentedDeduplicateMatchesInvitation) -- the online sibling of the
   * offline-accept persistence. Known before the exchange, so it rides the
   * acceptance hook's first write on a fresh config and a surgical in-place
   * refresh of the kept config on the reuse path.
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
   * `@path` references already read by the command's argument parsing
   * (`serverProvisionRead`), so an unreadable file ends the command before it
   * prints an invitation. `connection` keeps the references, which the
   * configuration saved below records.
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
}): Promise<OnlineBootstrapResult> {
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

  // Read the files any `@path` credential ref names, holding the values aside
  // rather than applying them: params.connection must keep the reference so the
  // saveConfig in the hook below persists it and not the secret. A missing,
  // unreadable, or empty referenced file is a UsageError (exit 64) decided from
  // this party's own filesystem, so it is checked here rather than after the
  // host-key step below, whose first-use probe opens a real transport to the
  // server.
  const credentials =
    params.credentials ?? readConnectionCredentials(params.connection);
  const provision = startModeProvisionAsRead(
    params.connection,
    params.provision,
  );
  // Hold the machine-interface stream here rather than leaving it to
  // runProtocol: this bootstrap's own persistence losses (both hooks below)
  // must ride the same fd-3 channel as the run's terminal result event, and
  // runProtocol drives the emitter but does not hand it to a hook. preflightRun
  // opens it where the command has not, and makes runProtocol's own local
  // checks -- the shared secret and its key-file path, the memory the round
  // needs, the first round's size, and the webrtc rendezvous -- so each, like
  // the non-interactive host-key refusal after it, comes before the wake call
  // and the host-key probe, as in `alcove exchange`.
  const hostKeyPersistence: HostKeyPersistence = params.reuseExistingConfig
    ? { mode: "write-now", configPath: params.configPath }
    : { mode: "save-with-config", configPath: params.configPath };
  const signing = params.acceptorSigning?.persist ?? null;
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

  // Establish first-use SSH host-key trust before connecting, on the ORIGINAL
  // params.connection so the pin reaches both the live connect (via the clone
  // below) and the persisted config. A pinned connection is a no-op; an unpinned
  // one prompts on a TTY (online invite/accept are interactive) and fails closed
  // otherwise. When reusing a pre-existing config the configuration step does
  // not re-write it, so the pin is written in place now (write-now); a fresh
  // config instead defers the mutation to its saveConfig (save-with-config), so a
  // failure before that step runs leaves the pin unwritten and the next attempt
  // re-prompts (still failing closed, never silently downgraded).
  await establishHostKeyTrust(params.connection, {
    verbosity: params.verbosity,
    loggerName: params.loggerName,
    persistence: hostKeyPersistence,
  });

  // The connection this run dials: params.connection with the credential values
  // read above applied and this run's own peer budget on top; params.connection
  // itself keeps neither, so the saveConfig in the step below persists the
  // `@path` reference (not the secret) and no run-only wait. Cloned HERE rather
  // than at the read, so the host-key step's just-written pin rides into the
  // live connect. The budget goes through applyConnectionOverrides for its
  // cloning: required because the credential application returns a non-sftp
  // connection as-is, and mutating that would put the run-only budget straight
  // into what is persisted. The cast is safe: it only restores the
  // ProtocolConnectionConfig narrowing that both widen to ConnectionConfig, and
  // neither changes the channel.
  const liveConnection = applyConnectionOverrides(
    applyConnectionCredentials(params.connection, credentials),
    { options: { peerTimeout: params.runOnlyPeerTimeoutSeconds } },
  ) as ProtocolConnectionConfig;

  // Set inside the configuration step once saveConfig returns, so the catch
  // below can tell a "config is on disk, retry without re-inviting" recovery
  // from a run where the config write never succeeded (the step threw, or the
  // run never reached it).
  let configWritten = false;
  // Set at the very top of the configuration step, before the reuse
  // early-return. runProtocol invokes it only once this side's terms exchange
  // has completed, which saves the rotated key, so reaching it is proof the
  // key is on disk. The reuse branch keeps a pre-existing config and writes no
  // fresh one (configWritten stays false), so without this flag the catch
  // below could not tell a reuse run that reached the step (key saved) from
  // one that ended earlier -- and would falsely promise `alcove exchange`
  // recovery in the latter.
  let keyPersisted = false;
  const logRecoveryNoteIfOnDisk = (err?: unknown): void => {
    if (!(configWritten || (params.reuseExistingConfig && keyPersisted)))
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
  };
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
        // Persist the configuration once the terms are agreed on: runProtocol
        // invokes this once, after this side's terms exchange and the checks
        // after it have passed, and before any linkage key or payload row
        // moves. Writing here (rather than after runProtocol returns) means a
        // data-exchange failure after that leaves both the rotated key and the
        // config on disk -- no re-invite needed to recover.
        //
        // saveConfig is synchronous, so `configWritten` is set only after the
        // write has completed, and a failed write throws before it -- what
        // runProtocol's configWriteError and the catch below depend on. If
        // saveConfig is ever made async, this step must become `async` and
        // `await` the call: an unawaited async saveConfig would set
        // `configWritten` before the write settles, so a rejected write would
        // resolve cleanly and masquerade as a success.
        writeConfig: () => {
          // Reaching this step means runProtocol already saved the rotated key
          // (the terms exchange did so before this call). Record that before
          // the reuse early-return so the recovery message below is gated on
          // the key actually being on disk.
          keyPersisted = true;
          if (params.reuseExistingConfig) {
            // The reconcile check already confirmed the pre-existing config
            // agrees with the invitation and URL; its connection and linkage
            // blocks are kept untouched. The rotated key is saved by
            // runProtocol above; no fresh config is written here, so
            // `configWritten` stays false.
            //
            // The machine-managed consent record is the exception, refreshed
            // surgically in place: leaving a prior acceptance's value stale
            // would false-abort the next recurring exchange against an honest
            // partner. A lost write is not fatal -- the kept config retains
            // its prior state. Its presence marks an acceptance, whose
            // declaration the operator has just consented to; the inviter
            // never reaches it.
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
            // Unlike the offline path and the non-reuse branch below, there is
            // no config re-gate here: runProtocol already rotated and saved the
            // key before invoking this step, so a config deleted during the
            // handshake window is unpreventable. That window is the documented
            // immaterial single-user TOCTOU (see assertNoProvisionConflicts).
            return;
          }
          // Re-gate immediately before writing: a config that appeared
          // between the pre-network conflict check and now must not be
          // silently overwritten, consistent with the offline path's
          // provisionConfigAndKey re-gate. The terms exchange has already
          // completed and the rotated key is saved, so this throw becomes a
          // non-fatal configWriteError (caught by runProtocol's step
          // handling) rather than aborting the exchange.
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
            // The acceptance's terms-side commitment, known before the
            // exchange: the invitation declared the inviter's cardinality side
            // and the consent surface stated it, so a later recurring run
            // refuses a partner presenting anything else. Absent for the
            // inviter, which accepted no declaration.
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
            saveConfig(params.configPath, firstConfig, {
              exclusive: true,
              log: getLogger(params.loggerName),
            });
          } catch (err) {
            if (err instanceof FileExistsError) throw configAppearedLate();
            throw err;
          }
          configWritten = true;
          if (params.inviterSigningFingerprint !== undefined) {
            const notice = acceptedPinNotice(
              "set",
              params.inviterSigningFingerprint,
              params.configPath,
            );
            if (notice !== undefined) getLogger(params.loggerName).info(notice);
          }
        },
      },
      // The machine stream opened above is undefined when the flag is off,
      // which is runProtocol's own "no stream" state.
      fileSyncRuntime: {
        sweepExchangeFiles: params.sweepExchangeFiles,
        forceRetainSweep: params.forceRetainSweep,
        eventStream,
      },
      // Record a receive list the run fills into the configuration the step
      // above wrote or kept. A run whose configuration write failed has none
      // to record into, so it stops before any data moves, as a failed record
      // does.
      recordPayloadReceiveFill: (columns) => {
        if (configWritten || params.reuseExistingConfig === true) {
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
      logRecoveryNoteIfOnDisk();
      return { outcome: "interrupted" };
    }
    return {
      outcome: "completed",
      configWriteError: runResult.configWriteError,
    };
  } catch (err) {
    // When the configuration step ran and BOTH the config and the rotated key
    // are on disk, tell the user to retry with `alcove exchange` rather than
    // re-invite, at error level beside the error the handler reports. A run
    // that ended before that step gets its next step from runProtocol. A
    // rotated secret one side could not save leaves the two on different
    // secrets, and the error states the new invitation instead.
    if (!isNoHealSaveFailure(err)) logRecoveryNoteIfOnDisk(err);
    throw err;
  }
}

/**
 * Log the post-exchange outcome of an online invite/accept run. On a clean run
 * both files were written. When a pre-existing config was reused
 * (`reuseExistingConfig`), the message reflects that: the rotated key was saved
 * and the config was kept, refreshed only in its machine-managed consent
 * records. When the config write failed at acceptance (`configWriteError` set),
 * the rotated key was still saved but the config was not; the underlying error
 * was already logged at error level by `runProtocol`, so this only corrects the
 * summary and points back to it. The failure summary is logged at `error`, not
 * `warn`, so it stays visible alongside the error it references.
 *
 * An interrupted run gets no summary: the signal handler reports it, and
 * nothing here may say a file was saved that the run did not write.
 *
 * This is the human summary only: it moves no process state. The exit code a
 * wrapper gates on to catch a half-provisioned setup (a rotated key with no
 * configuration) is `PERSISTENCE_LOSS_EXIT_CODE`, set by `runProtocol` at the
 * failure itself, not by this function.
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
  const inStore =
    params.keyStore !== undefined && params.keyStore.kind !== "file";
  // " to PATH" or " in LOCATION", after "saved".
  const keyPlace = `${inStore ? " in" : " to"} ${redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(
      inStore && params.keyStore !== undefined
        ? params.keyStore.location
        : params.keyFile,
    ),
  )}`;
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
