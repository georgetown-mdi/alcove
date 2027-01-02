import fs from "node:fs";

import {
  assertSharedSecretReadyForHandshake,
  offerablePrevious,
} from "@alcove/session/auth";
import { INACTIVITY_TIMEOUT_KEY } from "@alcove/connection-settings/connection";
import { DEFAULT_PEER_INACTIVITY_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";
import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import { KEX_MESSAGE_MAX_BYTES } from "@alcove/connection/frameSize";
import { fromEventConnection } from "@alcove/connection/messageConnection";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import {
  WEBRTC_ROLE_MISSING,
  WEBRTC_ROLE_REMEDY,
} from "@alcove/failure-causes/checkProblem";
import { selectRunRelay } from "@alcove/relay/relayCredential";
import { handshakeRoleForRendezvousRole } from "@alcove/webrtc/rendezvous";
import { getLogger } from "@alcove/untrusted-text/logger";
import { markOwnValue } from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndRenderWarning,
  redactPrivateKeyMaterial,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { shownPath } from "@alcove/party-files/commandLine";
import { withOwnPathMarked } from "@alcove/party-files/ownPathError";
import type {
  FileDropConnectionConfig,
  SFTPConnectionConfig,
  WebRTCConnectionConfig,
} from "@alcove/connection-settings/connection";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { RelayCredential } from "@alcove/relay/relayCredential";
import type { OwnSigningIdentityFiles } from "@alcove/party-files/signingIdentityLocation";

import { allowedRelaysRunNotice } from "../allowedRelays";
import { LocalFSClient } from "../connection/localFSClient";
import { SSH2SFTPClientAdapter } from "../connection/ssh2SftpAdapter";
import {
  brokerLocationFromConnection,
  iceServersFromConnection,
  relayCredentialForRun,
  relayCredentialNotice,
  relayCredentialPerAttempt,
} from "../connection/webrtc/weriftPeer";
import {
  mintProviderTurn,
  providerTurnNotice,
  providerTurnPerAttempt,
} from "../connection/webrtc/providerTurn";
import type { ProviderTurnRun } from "../connection/webrtc/providerTurn";
import { assertFirstRoundFits } from "../firstRoundFits";
import { keyFilePathOf, type KeyStore } from "../keyStore";
import type {
  AuthPersist,
  FileSyncRuntimeOptions,
  OnlineSetup,
  ProtocolConnectionConfig,
  SigningPersist,
} from "../protocol";
import { withFirstRoundCountDisplay } from "../psiProgressDisplay";
import {
  assessPsiMemory,
  inboundFrameMemoryCheck,
  memoryWarning,
  psiMemoryStatement,
  readMemory,
  sharedColumnsSize,
  unstatedShortfalls,
} from "../psiMemoryBudget";
import { ownInputShortfalls } from "../inputHeapCheck";
import { psiEngineRunsInWorker } from "../psiWorkerHost";
import {
  preflightOutputFolder,
  runFilesInSharedFolderWarnings,
} from "../resultFile";
import {
  earlierVersionNotePath,
  exchangeLogId,
  readEarlierVersionNote,
  unfinishedRunInLog,
  unfinishedRunNotice,
} from "../unfinishedRun";
import { logToDisk, normalizeLogFilePath } from "../util/logging";
import {
  emitTo,
  openEventStream,
  reportLogFileLoss,
  type EventStreamEmitter,
} from "../eventStream";
import {
  payloadSendBeyondConfigurationNotice,
  WRITE_WITHOUT_RENAMING_NOTICE,
  SIGNING_WITHOUT_RECORD_WARNING,
  readAsTypedNotice,
  undeclaredColumnsNotice,
  unreadDatesNotices,
  type UndeclaredColumnsRun,
} from "./notices";

import type { WebRtcMessageConnectionOptions } from "../connection/webrtc/webrtcMessageConnection";
import type { WebRtcPeerOptions } from "../connection/webrtc/weriftPeer";
import type { ConfigurationFile } from "../unsentColumns";

/**
 * The refusal a webrtc exchange gets when the run holds no shared secret.
 *
 * Both parties derive the signaling id they register under, and the one they
 * dial, from the shared secret, so with none there is no address and the
 * broker has nothing to pair the two sockets by. This is why the zero-setup
 * bootstrap -- whose assumption is that the parties share nothing beforehand
 * -- cannot run over this channel; the refusal names that rather than
 * reporting the channel itself as unsupported.
 */
export const WEBRTC_RENDEZVOUS_SECRET_REQUIRED =
  "the webrtc channel needs a shared secret: both parties derive the " +
  "signaling ids they meet at from it, so without one there is no address to " +
  "dial. Establish one with 'alcove invite' and 'alcove accept', then run " +
  "'alcove exchange'.";

/**
 * The refusal a webrtc connection with no `role` gets.
 *
 * The two parties register with the coordination server under complementary
 * ids their roles derive, and each dials the other's, so each has to know which
 * end it is; a config missing the field is a misconfiguration that would
 * otherwise show up as a rendezvous that never completes. `alcove invite` and
 * `alcove accept` stamp it, so a config missing it was hand-authored.
 */
export const WEBRTC_ROLE_REQUIRED = `${WEBRTC_ROLE_MISSING} ${WEBRTC_ROLE_REMEDY}`;

/** The webrtc rendezvous inputs, resolved before anything is dialed. */
interface WebRtcDial {
  /** The key-exchange role this party takes once the channel is open. */
  handshakeRole: HandshakeRole;
  options: WebRtcPeerOptions & WebRtcMessageConnectionOptions;
  /** `WebSocketRelayDial.afterCutRotation` for each relay the run dials. */
  afterCutRotation?: boolean;
  /**
   * The connection the run's relays are selected from: the configured one,
   * or after a mint the one with the minted servers in each provider
   * entry's place ({@link webRtcDialWithProviderTurn}).
   */
  relayConnection: WebRTCConnectionConfig;
}

/**
 * Resolve a webrtc connection and this run's shared secret into the rendezvous
 * the transport is opened with. Every failure it can raise is locally knowable,
 * so it runs in {@link runProtocol}'s prepare block, before any socket is
 * opened.
 *
 * The rendezvous roles are asymmetric and so is the handshake: the acceptor
 * dials the data channel and sends the first key-exchange message, the inviter
 * listens and answers. A browser peer maps the two the same way
 * (`apps/web/src/psi/authenticateExchange.ts`), which is what lets a CLI peer
 * complete an exchange with one.
 *
 * @param runRelayCredential This run's minted TURN credential
 *   (`relayCredentialForRun`), for the TURN urls the connection's invitation
 *   relay names or its own `turn` entries that set no username or credential;
 *   unused when every selected TURN entry sets its own. When one is given,
 *   each connection attempt after the first mints its own
 *   (`relayCredentialPerAttempt`).
 * @param previousSharedSecret {@link rendezvousPreviousSecret} for the run.
 * @throws {UsageError} when the run holds no shared secret, when the connection
 *   names no role, or when the server block cannot be resolved to a broker.
 * @internal exported for testing
 */
export function webRtcDialFrom(
  connection: WebRTCConnectionConfig,
  sharedSecret: string | undefined,
  runRelayCredential?: RelayCredential,
  previousSharedSecret?: string,
): WebRtcDial {
  if (sharedSecret === undefined)
    throw new UsageError(WEBRTC_RENDEZVOUS_SECRET_REQUIRED);
  const { role } = connection;
  if (role === undefined) throw new UsageError(WEBRTC_ROLE_REQUIRED);
  const location = brokerLocationFromConnection(connection.server);
  const iceServers = iceServersFromConnection(connection, runRelayCredential);
  const { turnLeftOut, websocketLeftOut } = selectRunRelay(connection);
  // peer_timeout_ms bounds the partner's arrival (the rendezvous) and
  // inactivity_timeout_ms a present partner's silence on the open channel.
  // Neither reaches the channel open between them: once both descriptions are
  // exchanged the partner is present, and a channel that still does not open
  // is a network path failure, held to the transport's fixed ceiling.
  const peerTimeoutMs = connection.options?.peerTimeoutMs;
  const inactivityTimeoutMs = connection.options?.inactivityTimeoutMs;
  return {
    handshakeRole: handshakeRoleForRendezvousRole(role),
    relayConnection: connection,
    options: {
      location,
      role,
      sharedSecret,
      ...(previousSharedSecret !== undefined &&
        role === "acceptor" && { previousSharedSecret }),
      iceServers,
      ...(runRelayCredential !== undefined && {
        attemptIceServers: relayCredentialPerAttempt(connection, sharedSecret),
      }),
      ...(turnLeftOut !== undefined && {
        relaysLeftOut: turnLeftOut.map((server) => server.url),
      }),
      ...(websocketLeftOut !== undefined && {
        webSocketRelaysLeftOut: websocketLeftOut.map((relay) => relay.url),
      }),
      ...(peerTimeoutMs !== undefined && {
        rendezvousTimeoutMs: peerTimeoutMs,
      }),
      ...(inactivityTimeoutMs !== undefined && { inactivityTimeoutMs }),
    },
  };
}

/**
 * `dial` with its relays selected from the connection `run` minted: the ICE
 * servers, the urls `allowed_relays` left out, and each later attempt's
 * servers, minted again for an attempt that would outlast their credential
 * (`providerTurnPerAttempt`).
 *
 * @param runRelayCredential As for {@link webRtcDialFrom}: the run's derived
 *   credential, minted again as each later attempt starts when given.
 * @internal exported for testing
 */
export function webRtcDialWithProviderTurn(
  dial: WebRtcDial,
  run: ProviderTurnRun,
  runRelayCredential: RelayCredential | undefined,
): WebRtcDial {
  const { turnLeftOut } = selectRunRelay(run.connection);
  const { relaysLeftOut: _relaysLeftOut, ...options } = dial.options;
  return {
    ...dial,
    relayConnection: run.connection,
    options: {
      ...options,
      iceServers: iceServersFromConnection(run.connection, runRelayCredential),
      attemptIceServers: providerTurnPerAttempt(
        run,
        runRelayCredential === undefined
          ? undefined
          : dial.options.sharedSecret,
      ),
      ...(turnLeftOut !== undefined && {
        relaysLeftOut: turnLeftOut.map((server) => server.url),
      }),
    },
  };
}

/**
 * The previous secret a webrtc run also waits for its partner under: the key
 * file's, on the acceptor, the only side that can be ahead there, where the
 * handshake would offer it at `now` (@alcove/session's `offerablePrevious`). `undefined`
 * otherwise, so a run holding none, or holding one as the inviter, waits under
 * the current secret alone. The handshake decides again with its own clock, so
 * one that expires during the wait fails authentication there.
 */
function rendezvousPreviousSecret(
  role: WebRTCConnectionConfig["role"],
  auth: Pick<
    AuthPersist,
    "sharedSecret" | "previousSharedSecret" | "previousExpires"
  > | null,
  now: number,
): string | undefined {
  const previous = auth?.previousSharedSecret;
  if (role !== "acceptor" || auth === null || previous === undefined)
    return undefined;
  return offerablePrevious(
    {
      sharedSecret: previous,
      ...(auth.previousExpires !== undefined && {
        expires: auth.previousExpires,
      }),
    },
    auth.sharedSecret,
    now,
  )?.sharedSecret;
}

/**
 * Whether `keyStore` still holds the secrets the run loaded into `auth`, or
 * still holds none where the run's secret is an invitation's and its key is
 * first saved after the key exchange.
 */
async function holdsLoadedSecrets(
  keyStore: KeyStore,
  auth: Pick<
    AuthPersist,
    "sharedSecret" | "previousSharedSecret" | "saveKeyFileExclusively"
  >,
): Promise<boolean> {
  const stored = await keyStore.load({ warnOnPermissive: false });
  if (auth.saveKeyFileExclusively === true) return stored === undefined;
  return (
    stored?.sharedSecret === auth.sharedSecret &&
    stored.previousSharedSecret === auth.previousSharedSecret
  );
}

/**
 * The parked-receive deadline a file-sync run's message bridge applies: the
 * configured `inactivity_timeout_ms`, else the library's default.
 * `peer_timeout_ms` bounds the rendezvous in `FileSyncConnection.open()` and
 * never this.
 *
 * @internal exported for testing
 */
export function fileSyncInactivityTimeoutMs(
  connection: SFTPConnectionConfig | FileDropConnectionConfig,
): number {
  return (
    connection.options?.inactivityTimeoutMs ??
    DEFAULT_PEER_INACTIVITY_TIMEOUT_MS
  );
}

/** What {@link checkRunLocalInputs} resolves, for the transport to be built from. */
interface RunLocalInputs {
  keyStore?: KeyStore;
  webRtcDial?: WebRtcDial;
  runRelayCredential?: RelayCredential;
}

/**
 * Emit {@link SIGNING_WITHOUT_RECORD_WARNING} -- on both stderr and the
 * machine-interface stream -- when a signed run has no record output: a
 * receipt no verifier can ever pair to its run, and nothing after the
 * exchange can repair it. Raised before any credential, terms, or data are
 * sent, while both choices are still the operator's to change, and before
 * every other local check, so a run refused by one of them still shows the
 * warning ahead of its terminal error.
 *
 * `preflightRun` and `prepareTransport` each call this ahead of their own
 * {@link checkRunLocalInputs} pass. The caller threads its own return value
 * back in as `alreadyWarned` on the later call, so the same run emits it at
 * most once regardless of which of the two calls actually raises the
 * refusal.
 */
function warnSigningWithoutRecord(params: {
  signing: SigningPersist | null;
  writeRecord: boolean;
  alreadyWarned: boolean;
  log: ReturnType<typeof getLogger>;
  emit: (fn: (e: EventStreamEmitter) => void) => void;
}): boolean {
  const { signing, writeRecord, alreadyWarned, log, emit } = params;
  if (alreadyWarned || signing === null || writeRecord) return alreadyWarned;
  log.warn(SIGNING_WITHOUT_RECORD_WARNING);
  emit((e) =>
    e.warning("signingWithoutRecord", SIGNING_WITHOUT_RECORD_WARNING),
  );
  return true;
}

/**
 * Emit {@link undeclaredColumnsNotice} -- on both stderr and the
 * machine-interface stream -- when the input has columns metadata does not
 * declare, so the operator can add them or silence the notice before any
 * credential, terms, or data are sent. Composes the text through
 * `undeclaredColumnsNotice`, the one place the notice is worded.
 *
 * `preflightRun` and `prepareTransport` each call this ahead of their own
 * {@link checkRunLocalInputs} pass, the same shape as
 * {@link warnSigningWithoutRecord}: the caller threads its own return value
 * back in as `alreadyWarned` on the later call, so the same run emits it at
 * most once regardless of which of the two calls actually raises the
 * refusal. A command that opens its own stream and runs no `preflightRun`
 * calls this itself before its host-key step, then passes the result to
 * `runProtocol` as `undeclaredColumnsWarned`.
 */
export function warnUndeclaredColumns(params: {
  prepared: UndeclaredColumnsRun;
  alreadyWarned: boolean;
  log: ReturnType<typeof getLogger>;
  emit: (fn: (e: EventStreamEmitter) => void) => void;
  /** The configuration the run read. */
  configuration?: ConfigurationFile;
}): boolean {
  const { prepared, alreadyWarned, log, emit, configuration } = params;
  if (alreadyWarned) return alreadyWarned;
  const text = undeclaredColumnsNotice(prepared, configuration);
  if (text === undefined) return alreadyWarned;
  const notice =
    configuration === undefined
      ? text
      : markOwnValue(text, redactPrivateKeyMaterial(configuration.path));
  log.info(redactAndRenderWarning(notice));
  emit((e) => e.warning("undeclaredColumns", notice));
  return true;
}

/**
 * Report how this run reads its input where that can cost it matches: the
 * fields matched on with no cleaning ({@link readAsTypedNotice}), on the
 * machine-interface stream alone since the display before the run marks them,
 * and the dates it cannot read ({@link unreadDatesNotices}), on stderr too. A
 * caller that runs it passes `inputReadingReported` to `runProtocol` so a later
 * pass of the same run does not repeat it.
 */
function reportInputReading(params: {
  prepared: PreparedExchange;
  log: ReturnType<typeof getLogger>;
  emit: (fn: (e: EventStreamEmitter) => void) => void;
  /** The configuration the run read or writes. */
  configuration?: ConfigurationFile;
}): void {
  const { prepared, log, emit, configuration } = params;
  const asTyped = readAsTypedNotice(prepared);
  if (asTyped !== undefined)
    emit((e) => e.warning("fieldsReadAsTyped", asTyped));
  for (const notice of unreadDatesNotices(prepared, configuration)) {
    log.info(redactAndRenderWarning(notice));
    emit((e) => e.warning("datesNotRead", notice));
  }
}

/**
 * Log the memory that matching this party's input and holding it need against
 * what the process has, at info level where the run may need more. The
 * machine-interface stream then takes the warning. The input's read warned on
 * stderr of the records alone (`checkInputRecords`), so stderr takes it here
 * only where the columns the run shares make the need larger. Decided from
 * local inputs alone, so it runs before any network contact. A caller that runs
 * it passes `memoryBudgetReported` to `runProtocol` so a later pass of the same
 * run does not repeat it.
 */
export function reportRunMemory(params: {
  prepared: Pick<
    PreparedExchange,
    "rowCount" | "linkageTerms" | "metadata" | "rawRows"
  >;
  log: ReturnType<typeof getLogger>;
  emit: (fn: (e: EventStreamEmitter) => void) => void;
}): void {
  const { prepared, log, emit } = params;
  const records = prepared.rowCount;
  const readings = readMemory(psiEngineRunsInWorker());
  const sharedColumns = sharedColumnsSize(prepared);
  const statement = psiMemoryStatement(
    assessPsiMemory(
      { roundElements: records, inputRecords: records, sharedColumns },
      readings,
    ),
  );
  const shortfalls = ownInputShortfalls(records, {
    runsExchange: true,
    readings,
    sharedColumns,
  });
  if (shortfalls.length === 0) {
    log.debug(statement);
    return;
  }
  log.info(statement);
  const warning = memoryWarning(shortfalls);
  const shownByTheRead = ownInputShortfalls(records, {
    runsExchange: true,
    readings,
  });
  if (unstatedShortfalls(shortfalls, shownByTheRead).length > 0)
    log.warn(warning);
  emit((e) => e.warning("memoryShortfall", warning));
}

/**
 * The run's refusals decided from local inputs alone: the output folder
 * ({@link preflightOutputFolder}), the shared secret's readiness and its
 * key-file path, the first round's size against the protocol's per-set maximum,
 * and on webrtc the rendezvous resolution. None of them contacts the network, so
 * {@link preflightRun} runs them ahead of a command's own first network
 * contact as well.
 */
async function checkRunLocalInputs(params: {
  connection: ProtocolConnectionConfig;
  prepared: PreparedExchange;
  output: string | undefined;
  auth: AuthPersist | null;
  savesInvitedKey: boolean;
  verbosity: number;
  logFile: string | undefined;
  memoryBudgetReported: boolean;
  log: ReturnType<typeof getLogger>;
  emit: (fn: (e: EventStreamEmitter) => void) => void;
}): Promise<RunLocalInputs> {
  const {
    connection,
    prepared,
    output,
    auth,
    savesInvitedKey,
    verbosity,
    logFile,
    memoryBudgetReported,
    log,
    emit,
  } = params;
  if (output !== undefined) preflightOutputFolder(output, log);
  let keyStore: KeyStore | undefined;
  if (auth) {
    // Fail fast on the locally-knowable secret preconditions -- a malformed
    // or already-expired shared secret -- before any credential is
    // presented, rather than letting a dead credential drive the file-sync
    // rendezvous first, whose losing side would then get a misleading
    // "peer abandoned the handshake" hint for what is really an expired or
    // malformed secret. authenticateConnection still runs the same check
    // as the authoritative boundary for library consumers that bypass
    // runProtocol. The shared check's errors state their own next step, so
    // runProtocol's catch block suppresses its generic advisory.
    assertSharedSecretReadyForHandshake(auth);
    // Validate and trim the key-file path before any credential is
    // presented, so a misconfiguration fails here rather than at
    // saveKeyFile post-handshake, before the partner could be left holding
    // a rotated token this side cannot persist. The store it returns, on the
    // trimmed path, is the one the run writes through after the handshake.
    keyStore = auth.keyStore.preflight(log, {
      exclusive: savesInvitedKey || auth.saveKeyFileExclusively === true,
    });
  }
  if (!memoryBudgetReported) reportRunMemory({ prepared, log, emit });
  // A first round over the protocol's per-set maximum is refused before the
  // rendezvous is resolved, before the transport is built, and before anything
  // is sent.
  await withFirstRoundCountDisplay(
    {
      verbosity,
      logFile,
      log,
      onOwnProgress: (shown) => emit((e) => e.ownProgress(shown)),
    },
    (report) => assertFirstRoundFits(prepared, report),
  );
  if (connection.channel !== "webrtc") return { keyStore };
  // Resolve the rendezvous -- broker location, ICE servers, role, and the
  // secret both ids derive from -- here rather than at the dial, so a
  // misconfigured connection fails with no socket opened and no id
  // registered.
  const runRelayCredential = await relayCredentialForRun(
    connection,
    auth?.sharedSecret,
    new Date(),
  );
  const previousSharedSecret = rendezvousPreviousSecret(
    connection.role,
    auth,
    Date.now(),
  );
  const dialed = webRtcDialFrom(
    connection,
    auth?.sharedSecret,
    runRelayCredential,
    previousSharedSecret,
  );
  const webRtcDial =
    auth === null || keyStore === undefined
      ? dialed
      : {
          ...dialed,
          options: {
            ...dialed.options,
            previousSecretKeptIn: keyStore.kind,
            loadedSecretsStored: () => holdsLoadedSecrets(keyStore, auth),
          },
        };
  return {
    keyStore,
    runRelayCredential,
    webRtcDial:
      previousSharedSecret !== undefined ||
      auth?.rotationInFlightSince !== undefined
        ? { ...webRtcDial, afterCutRotation: true }
        : webRtcDial,
  };
}

/**
 * Emit the operational-counter summary, and report any `--log-file` lines
 * lost, ahead of a terminal event, so the terminal event stays last on the
 * stream. `client` is the file-sync transport client, when one was built.
 */
export function emitRunMetrics(
  eventStream: EventStreamEmitter | undefined,
  rowCount: number,
  client: LocalFSClient | SSH2SFTPClientAdapter | undefined,
): void {
  reportLogFileLoss(eventStream);
  eventStream?.metrics(
    rowCount,
    client?.transportRetryCount ?? 0,
    client?.reconnectCount ?? 0,
  );
}

/**
 * Report a refusal raised before the run's first network contact on the
 * machine-interface stream, as {@link preflightRun} does its own: the counter
 * summary, then the terminal `error` event in the "prepare" phase. For a
 * command that opens the stream itself and runs no `preflightRun`.
 */
export function emitPrepareRefusal(
  eventStream: EventStreamEmitter | undefined,
  rowCount: number,
  err: unknown,
): void {
  emitRunMetrics(eventStream, rowCount, undefined);
  eventStream?.error(err, "prepare");
}

/** What {@link preflightRun} resolves with. */
export interface PreflightRunResult {
  /** The opened machine-interface stream; `undefined` when not requested. */
  eventStream: EventStreamEmitter | undefined;
  /**
   * Whether this preflight already emitted
   * {@link SIGNING_WITHOUT_RECORD_WARNING}. The caller passes it back to
   * `runProtocol` (`signingWithoutRecordWarned`) so `prepareTransport`'s own
   * pass does not repeat it.
   */
  signingWithoutRecordWarned: boolean;
  /**
   * Whether this preflight already emitted {@link undeclaredColumnsNotice}.
   * The caller passes it back to `runProtocol`
   * (`undeclaredColumnsWarned`) so `prepareTransport`'s own pass does not
   * repeat it.
   */
  undeclaredColumnsWarned: boolean;
  /**
   * Whether this preflight already reported how the run reads its input
   * ({@link reportInputReading}). The caller passes it back to `runProtocol`
   * (`inputReadingReported`) so `prepareTransport`'s own pass does not repeat
   * it.
   */
  inputReadingReported: boolean;
  /**
   * Whether this preflight already logged the run's memory statement
   * ({@link reportRunMemory}). The caller passes it back to
   * `runProtocol` (`memoryBudgetReported`) so `prepareTransport`'s own pass
   * does not repeat it.
   */
  memoryBudgetReported: boolean;
}

/**
 * Open the run's machine-interface stream, unless the command passes the one
 * it opened, and run {@link runProtocol}'s refusals decided from local inputs,
 * for a command whose own first network contact comes before `runProtocol`. A
 * refusal emits the run's one terminal `error` event, in the "prepare" phase
 * `runProtocol` would have given it, and is rethrown. Resolves with the open
 * stream, which the caller passes to `runProtocol` as
 * `fileSyncRuntime.eventStream`; `runProtocol` runs the same checks again, and
 * a first round already counted is not counted twice.
 *
 * `signing` and `writeRecord` are the same run's signed-receipt inputs, so a
 * signed run this preflight refuses still shows
 * {@link SIGNING_WITHOUT_RECORD_WARNING} ahead of the terminal error, as a
 * run this preflight passes does ahead of `runProtocol`'s own pass. Omit both
 * on an unsigned run.
 *
 * `prepared` also carries this run's undeclared columns, if any, so a run
 * this preflight refuses still shows {@link undeclaredColumnsNotice} ahead of
 * the terminal error, in the same "emit once, at either call" shape.
 */
export async function preflightRun(options: {
  connection: ProtocolConnectionConfig;
  auth: AuthPersist | null;
  /** The command stores the key an invitation provides (the store's
   * `saveInvited`) once this passes. */
  savesInvitedKey?: boolean;
  prepared: PreparedExchange;
  /** The run's `OUTPUT` folder, as `runProtocol` is given it. */
  output: string | undefined;
  signing?: SigningPersist | null;
  writeRecord?: boolean;
  verbosity: number;
  loggerName: string;
  logFile?: string;
  /** The stream the command opened, or the `--event-stream` flag to open it. */
  eventStream: boolean | EventStreamEmitter | undefined;
  /** The configuration the run read or writes, which
   * {@link undeclaredColumnsNotice} and {@link unreadDatesNotices} name an
   * edit to. */
  configuration?: ConfigurationFile;
}): Promise<PreflightRunResult> {
  const {
    connection,
    auth,
    savesInvitedKey = false,
    prepared,
    output,
    signing = null,
    writeRecord = false,
    verbosity,
    loggerName,
    logFile,
    configuration,
  } = options;
  // A command opens its stream once, ahead of its configuration load, and
  // passes the emitter here: a second open would install a second writer whose
  // exit-boundary reporter replaces the first one's.
  const eventStream =
    typeof options.eventStream === "object"
      ? options.eventStream
      : openEventStream(options.eventStream);
  const emit = emitTo(eventStream);
  const log = getLogger(loggerName);
  const signingWithoutRecordWarned = warnSigningWithoutRecord({
    signing,
    writeRecord,
    alreadyWarned: false,
    log,
    emit,
  });
  const undeclaredColumnsWarned = warnUndeclaredColumns({
    prepared,
    alreadyWarned: false,
    log,
    emit,
    ...(configuration !== undefined && { configuration }),
  });
  reportInputReading({
    prepared,
    log,
    emit,
    ...(configuration !== undefined && { configuration }),
  });
  try {
    await checkRunLocalInputs({
      connection,
      prepared,
      output,
      auth,
      savesInvitedKey,
      verbosity,
      logFile,
      memoryBudgetReported: false,
      log,
      emit,
    });
  } catch (err) {
    emitPrepareRefusal(eventStream, prepared.rowCount, err);
    throw err;
  }
  return {
    eventStream,
    signingWithoutRecordWarned,
    undeclaredColumnsWarned,
    inputReadingReported: true,
    memoryBudgetReported: true,
  };
}

/**
 * Warn of an earlier run of this exchange that may have sent its payload with
 * no record saved, from this run's `--log-file` or from the note an earlier
 * version left. The warning is written at every `--log-level` but `silent`, and
 * the note is removed once it was written or sent to an event stream.
 */
function warnOfUnfinishedRun(params: {
  connection: ProtocolConnectionConfig;
  keyStore: KeyStore | undefined;
  output: string | undefined;
  identity: string | undefined;
  logFile: string | undefined;
  log: ReturnType<typeof getLogger>;
  loggerName: string;
  emit: (fn: (e: EventStreamEmitter) => void) => void;
  hasEventStream: boolean;
}): void {
  const { connection, keyStore, logFile, log, loggerName, emit } = params;
  // Returns whether the warning went anywhere.
  const warn = (startedAt: string | undefined): boolean => {
    const notice = unfinishedRunNotice(startedAt);
    const logged = logToDisk(log, loggerName, notice, "warn");
    emit((e) => e.warning("unfinishedRun", notice));
    return logged || params.hasEventStream;
  };
  const loggedAt =
    logFile === undefined
      ? undefined
      : unfinishedRunInLog(logFile, exchangeLogId(keyStore, connection));
  if (loggedAt !== undefined) warn(loggedAt);
  const notePath = earlierVersionNotePath(params);
  const note = readEarlierVersionNote(notePath);
  if (note === undefined || !warn(note.startedAt)) return;
  try {
    fs.rmSync(notePath, { force: true });
  } catch (err) {
    log.warn(
      `the note an earlier version of Alcove left at ${shownPath(notePath)} ` +
        `could not be removed (${sanitizeErrorForDisplay(withOwnPathMarked(err))}). ` +
        "Delete it, or the next run warns of the same earlier run again.",
    );
  }
}

/**
 * What the preparation stage builds: the transport pieces the run then opens
 * and exchanges over, plus the validated key store. Filled in place rather
 * than returned, so a throw partway through still leaves the caller holding
 * whatever was already constructed -- the terminal metrics event reads the
 * client's counters, which a failure after its construction must not lose.
 */
export interface PreparedTransport {
  /** Where the run keeps the rotated secret; set whenever the run authenticates. */
  keyStore?: KeyStore;
  webRtcDial?: WebRtcDial;
  client?: LocalFSClient | SSH2SFTPClientAdapter;
  fileSync?: FileSyncConnection;
  transport?: MessageConnection;
}

/**
 * The run's preparation stage: check the channel and the caller's contract,
 * confirm the shared secret and its key-file path, then construct the
 * transport for this channel. Everything here runs before the exchange's own
 * try block, so a throw is a "prepare"-phase fault and no connection has been
 * opened.
 */
export async function prepareTransport(
  build: PreparedTransport,
  params: {
    connection: ProtocolConnectionConfig;
    prepared: PreparedExchange;
    output: string | undefined;
    auth: AuthPersist | null;
    saveIntent: boolean | undefined;
    onlineSetup: OnlineSetup | undefined;
    signing: SigningPersist | null;
    ownSigningIdentityFiles: OwnSigningIdentityFiles | undefined;
    writeRecord: boolean;
    signingWithoutRecordWarned: boolean;
    undeclaredColumnsWarned: boolean;
    inputReadingReported: boolean;
    memoryBudgetReported: boolean;
    verbosity: number;
    logFile: string | undefined;
    fileSyncRuntime: FileSyncRuntimeOptions;
    settingOptions: ReadonlySet<string> | undefined;
    log: ReturnType<typeof getLogger>;
    loggerName: string;
    emit: (fn: (e: EventStreamEmitter) => void) => void;
    hasEventStream: boolean;
  },
): Promise<void> {
  const {
    connection,
    prepared,
    output,
    auth,
    saveIntent,
    onlineSetup,
    signing,
    ownSigningIdentityFiles,
    writeRecord,
    signingWithoutRecordWarned,
    undeclaredColumnsWarned,
    inputReadingReported,
    memoryBudgetReported,
    verbosity,
    logFile,
    fileSyncRuntime,
    settingOptions,
    log,
    loggerName,
    emit,
    hasEventStream,
  } = params;
  if (
    connection.channel !== "filedrop" &&
    connection.channel !== "sftp" &&
    connection.channel !== "webrtc"
  ) {
    // Only reachable via an unsafe cast past ProtocolConnectionConfig. The
    // `never` binding holds the other half at build time: it compiles only
    // while the dispatch below covers every channel the type admits.
    const unsupported: never = connection;
    throw new InternalConsistencyError(
      `unsupported channel: ` +
        (unsupported as unknown as { channel: string }).channel,
    );
  }

  // saveIntent drives the zero-setup `--save` bootstrap, which exists only
  // on the unauthenticated path: an authenticated exchange has a
  // persistent key already and no provisioning step to consume a bootstrap
  // result, so a stray saveIntent here would advertise a save field inside
  // the authenticated channel with nothing reading it back. Reject the
  // combination rather than leave the mistake open to a future caller.
  if (auth && saveIntent !== undefined)
    throw new InternalConsistencyError(
      "saveIntent is only valid on an unauthenticated (zero-setup) exchange; " +
        "an authenticated exchange must not pass it",
    );
  // The mirror constraint: the online setup's configuration step runs after
  // the terms exchange of an authenticated run -- runProtocol wires it only
  // when `auth` is set. Reject it with `auth: null` up front, so a future
  // caller wiring it to a zero-setup exchange gets a clear error instead of
  // a configuration step that never runs.
  if (!auth && onlineSetup !== undefined)
    throw new InternalConsistencyError(
      "onlineSetup is only valid on an authenticated exchange; an " +
        "unauthenticated (zero-setup) exchange writes no online configuration",
    );
  // The signed-receipt step binds the receipt to the session key, which
  // only the authenticated key exchange produces. Reject a signing config
  // on the unauthenticated (`auth: null`) path up front: there is no
  // session key to derive the replay binder from, so a caller that wired
  // it would get a receipt-less exchange with no signal why.
  if (!auth && signing !== null)
    throw new InternalConsistencyError(
      "a signing key is only valid on an authenticated exchange; an " +
        "unauthenticated (zero-setup) exchange has no session key to bind the " +
        "signed receipt to",
    );
  // A caller that ran preflightRun already raised
  // SIGNING_WITHOUT_RECORD_WARNING and passed that back as
  // signingWithoutRecordWarned; a caller that did not run preflightRun (or
  // whose preflight had no signing/writeRecord to check) has it raised here,
  // still ahead of every check below.
  warnSigningWithoutRecord({
    signing,
    writeRecord,
    alreadyWarned: signingWithoutRecordWarned,
    log,
    emit,
  });
  // A caller that already raised undeclaredColumnsNotice, from preflightRun
  // or its own warnUndeclaredColumns call, passed that back as
  // undeclaredColumnsWarned; any other run has it raised here, still ahead of
  // every check below.
  warnUndeclaredColumns({
    prepared,
    alreadyWarned: undeclaredColumnsWarned,
    log,
    emit,
  });
  if (!inputReadingReported) reportInputReading({ prepared, log, emit });
  const payloadSendNotice = payloadSendBeyondConfigurationNotice(prepared);
  if (payloadSendNotice !== undefined) {
    log.warn(redactAndRenderWarning(payloadSendNotice));
    emit((e) => e.warning("payloadSendBeyondConfiguration", payloadSendNotice));
  }
  const checked = await checkRunLocalInputs({
    connection,
    prepared,
    output,
    auth,
    savesInvitedKey: false,
    verbosity,
    logFile,
    memoryBudgetReported,
    log,
    emit,
  });
  build.keyStore = checked.keyStore;
  for (const warning of runFilesInSharedFolderWarnings({
    connection,
    output,
    writeRecord,
    keyFilePath: keyFilePathOf(checked.keyStore),
    signingIdentityFilePath: signing?.identityFilePath,
    ownSigningIdentityFiles,
    logFilePath:
      logFile === undefined ? undefined : normalizeLogFilePath(logFile),
  })) {
    log.warn(redactAndRenderWarning(warning));
    emit((e) => e.warning("runFilesInSharedFolder", warning));
  }
  if (writeRecord)
    warnOfUnfinishedRun({
      connection,
      keyStore: checked.keyStore,
      output,
      identity: prepared.linkageTerms.identity,
      logFile,
      log,
      loggerName,
      emit,
      hasEventStream,
    });
  if (connection.channel === "webrtc") {
    // The file-sync construction below has no webrtc counterpart: on this
    // channel there is no client to build.
    // The one network contact of this stage, after every local refusal: a
    // provider turn entry's servers are minted here, so the rendezvous and
    // the notices below select from the minted connection.
    const providerTurn = await mintProviderTurn(connection);
    if (providerTurn !== undefined && checked.webRtcDial !== undefined)
      build.webRtcDial = webRtcDialWithProviderTurn(
        checked.webRtcDial,
        providerTurn,
        checked.runRelayCredential,
      );
    else build.webRtcDial = checked.webRtcDial;
    const relayConnection = providerTurn?.connection ?? connection;
    if (connection.allowedRelays !== undefined)
      log.info(allowedRelaysRunNotice(selectRunRelay(relayConnection)));
    if (providerTurn !== undefined) log.info(providerTurnNotice(providerTurn));
    if (checked.runRelayCredential !== undefined)
      log.info(
        relayCredentialNotice(relayConnection, checked.runRelayCredential),
      );
  } else {
    const writeWithoutRenaming =
      connection.options?.writeWithoutRenaming === true;
    if (writeWithoutRenaming) {
      if (fileSyncRuntime.writeWithoutRenamingNoticeShown !== true)
        log.info(WRITE_WITHOUT_RENAMING_NOTICE);
      emit((e) =>
        e.warning("writeWithoutRenaming", WRITE_WITHOUT_RENAMING_NOTICE),
      );
    }
    const client =
      connection.channel === "filedrop"
        ? new LocalFSClient({ folderSources: fileSyncRuntime.folderSources })
        : new SSH2SFTPClientAdapter({
            verbosity,
            // connection_per_poll (SFTP-only) turns on the adapter's
            // ephemeral-session mode: a fresh session per poll cycle, released
            // before the idle gap. Resolved from the merged config; undefined
            // (unset) leaves the adapter's held-session default.
            ephemeralSessions: connection.options?.connectionPerPoll,
            onSessionPerPoll: (notice) =>
              emit((e) => e.warning("sessionPerPoll", notice)),
          });
    build.client = client;
    const inactivityAtDefault =
      connection.options?.inactivityTimeoutMs === undefined;
    // The invocation's own controls are passed straight to the constructor (the
    // verbose/joinerRecoveryMs precedent), never through config.options, so they
    // cannot be persisted to alcove.yaml. Spread conditionally so an unset value
    // does not clobber the constructor default.
    const fileSyncConn = new FileSyncConnection(client, {
      verbose: verbosity,
      ...(fileSyncRuntime.sweepExchangeFiles !== undefined && {
        sweepExchangeFiles: fileSyncRuntime.sweepExchangeFiles,
      }),
      ...(fileSyncRuntime.forceRetainSweep !== undefined && {
        forceRetainSweep: fileSyncRuntime.forceRetainSweep,
      }),
      ...(fileSyncRuntime.meetYoungestPartnerHello !== undefined && {
        meetYoungestPartnerHello: fileSyncRuntime.meetYoungestPartnerHello,
      }),
      inactivityTimeoutSettable: true,
      retainFilesByOption: settingOptions?.has("--retain-files") === true,
      ...(auth && { maxJsonMessageBytes: KEX_MESSAGE_MAX_BYTES }),
      inboundFrameMemoryCheck: inboundFrameMemoryCheck(),
    });
    build.fileSync = fileSyncConn;

    // The PSI protocol layer (authenticateConnection / runExchange)
    // consumes the pull-based MessageConnection interface. Bridge the
    // event-based FileSyncConnection through fromEventConnection so its
    // data/error events reach awaited receive() calls with no per-phase
    // listener gap. The bridge bounds a parked receive() by the
    // peer-inactivity budget, so a silent peer fails as a transport error
    // rather than hanging.
    build.transport = fromEventConnection(fileSyncConn, {
      inactivityTimeoutMs: fileSyncInactivityTimeoutMs(connection),
      inactivityTimeoutIsDefault: inactivityAtDefault,
      inactivityTimeoutSetting: INACTIVITY_TIMEOUT_KEY,
    });
  }
}
