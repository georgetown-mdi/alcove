import { getFips } from "node:crypto";
import path from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";

import {
  authenticateConnection,
  deriveAbortToken,
  isExpired,
} from "@alcove/session/auth";
import { payloadReceiveFilledNotice } from "@alcove/linkage-terms/recurringTerms";
import { EncryptedMessageConnection } from "@alcove/session/encryptedMessageConnection";
import {
  InternalConsistencyError,
  OperatorConfigError,
  PeerAbortError,
  causeChainSome,
  ConnectionError,
  HostKeyRefusedError,
  isPeerWaitTimeout,
  statesItsOwnNextStep,
  ReceiptVerificationError,
} from "@alcove/errors/errors";
import { describeExchangeStages, runExchange } from "@alcove/exchange/exchange";
import {
  exchangeRecordFromFailure,
  exchangeRecordOwedButUnbuilt,
} from "@alcove/exchange/failureRecords";
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import {
  classifyFailure,
  firstLinkBehindTransportWraps,
  isPartnerNextSecretStoreFailure,
  isTrustBoundaryFailure,
} from "@alcove/connection/failureClass";
import { describeKexSuite, detectSupportedVersions } from "@alcove/session/kex";
import {
  partnerAbortedKeyExchange,
  partnerStoppedKeyExchange,
  unencryptedMessageRefused,
} from "@alcove/connection/keyExchangeAbort";
import { runsSinglePassLink } from "@alcove/linkage-terms/linkageTermsPolicy";
import type { TermsWording } from "@alcove/linkage-terms/termsDifferenceWords";
import {
  describeResolvedMatching,
  describeResolvedRunShape,
} from "@alcove/exchange/pairTableProjection";
import { sendLocalFaultAbort } from "@alcove/connection/partnerAbortFrame";
import {
  partnerStoppedAtTerms,
  releasableTermsRotation,
  breaksRoleTieOnIdentity,
} from "@alcove/exchange/protocolSetup";
import {
  SINGLE_PASS_END_MARKER,
  SINGLE_PASS_STAGE_IDS,
} from "@alcove/psi/singlePassLink";
import { redactAndDisplayPartyIdentity } from "@alcove/consent/partyIdentityDisplay";

import { signingKeyHandleFromIdentity } from "@alcove/signing/signingIdentity";
import {
  allowedRelaysLeaveOutInvitationRelay,
  runEnrollsAtInvitationRegistrar,
  selectRunRelay,
} from "@alcove/relay/relayCredential";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  messageOfError,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndRenderWarning,
  redactAndSanitizeForDisplay,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  sanitizeForDisplay,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import type { HandshakeSecretKind } from "@alcove/session/auth";
import type {
  Authentication,
  ConnectionConfig,
} from "@alcove/connection-settings/connection";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type {
  PayloadReceiveFillAnswer,
  PreparedExchange,
  ExchangeBootstrapResult,
  ExchangeStageDefinition,
} from "@alcove/exchange/exchange";
import type { PartnerCertificatePinRecorder } from "@alcove/exchange/signingChecks";
import type { ImplementedKexSuite } from "@alcove/session/kex";
import type {
  ReleasableTermsRotation,
  TermsChange,
} from "@alcove/exchange/protocolSetup";
import type {
  SigningIdentity,
  SigningKeyHandle,
} from "@alcove/signing/signingIdentity";
import type { RotationHistoryEntry } from "@alcove/session/rotationHistory";

import {
  AUTHENTICATION_FAILED_EXIT_CODE,
  INTERRUPTED_EXIT_CODE,
  TERMINATED_EXIT_CODE,
  type ErrorPhase,
} from "@alcove/cli-contract";
import { shownPath } from "@alcove/party-files/commandLine";
import {
  removeOpenTempFiles,
  writeFileOwnerOnly,
} from "@alcove/party-files/fileUtils";
import {
  errnoClause,
  isSystemCallError,
  namesOwnPath,
  withOwnPathMarked,
} from "@alcove/party-files/ownPathError";
import { resolvedPath } from "@alcove/party-files/realPath";
import { signingKeyArgument } from "@alcove/party-files/signingIdentityLocation";
import type { OwnSigningIdentityFiles } from "@alcove/party-files/signingIdentityLocation";

import { LocalFSClient } from "./connection/localFSClient";
import {
  bothSweptStep,
  configurationStepIncomplete,
  failureRemedy,
  FILE_HANDLING_OPTIONS,
  hostKeyRefusedWarning,
  isConfigAppearedLate,
  keyFileStateStep,
  keyFileStepBeforeNextRun,
  keyFileWriteFailure,
  markExchangeCompleted,
  markKeyFileSavedConfigNotWritten,
  markInactivityLimitRun,
  markPartnerMayHaveRestarted,
  markRemedyContext,
  markRemedyForRun,
  type KeptHostKeyPin,
  markSigningKey,
  metYoungestOfSeveralStep,
  missingReceiptWarning,
  remedyAboveSetupStep,
  type ArrivalWait,
  type InvitationWaitEnd,
  type OnlineSetupConfiguration,
  type OnlineSetupState,
  type RotationStanding,
  type RunRemedyContext,
} from "./failureRemedy";
import {
  markQuickExchangeDifference,
  markTermsRefusalRun,
  markUnsentColumnsAskedFor,
  type UnsentColumnsContext,
} from "./termsRefusalRemedy";
import { markTermsStanding } from "./termsStanding";
import { SSH2SFTPClientAdapter } from "./connection/ssh2SftpAdapter";
import { dialedBrokerAuthority } from "./connection/webrtc/brokerClient";
import { openWebRtcWithRelayFallback } from "./connection/webrtc/relayFallback";
import { webSocketRelayDialsFor } from "./connection/webrtc/websocketRelayDial";
import { FinalFrameUnconfirmedError } from "./connection/webrtc/webrtcMessageConnection";
import { payloadColumnsNotRecorded, persistPartnerFingerprint } from "./config";
import {
  enrollAtInvitationRelay,
  reportInvitationRelayEnrollment,
} from "./invitationRelayEnrollment";
import {
  describeExchangeOutcome,
  leftoverTempFileNotice,
  undeliveredResultNotice,
  zeroMatchWarning,
  type ResultDelivery,
  type UndeliveredResult,
} from "./exchangeOutcome";
import {
  rotationWriteContents,
  warnOfKeyFilesLeftReadable,
  type KeyFile,
} from "./keyFile";
import type { FolderSources } from "./connection/folderSources";
import type { KeyStore } from "./keyStore";
import {
  keyStoreFix,
  keyStoreWords,
  KeyStoreWriteConflictError,
  type KeyStoreKind,
} from "./keyStoreWords";
import { loadCliPsiBackend } from "./psiBackend";
import {
  createPsiProgressDisplay,
  terminalPsiStatusLine,
  type PsiProgressDisplay,
} from "./psiProgressDisplay";
import {
  inboundFrameMemoryCheck,
  joinedSetMemoryCheck,
  memoryWarning,
  partnerRoundShortfall,
  psiWorkerHeapNeedBytes,
  readMemory,
  sharedColumnsSize,
  singlePassOwnValuesShortfall,
  singlePassPartnerShortfall,
  unstatedShortfalls,
  type MemoryShortfall,
  type PsiBackend,
} from "./psiMemoryBudget";
import { ownInputShortfalls } from "./inputHeapCheck";
import {
  createPsiEngine,
  offerExitAtOnceWhilePsiWorkersStop,
  psiEngineRunsInWorker,
  stopPsiWorkersBeforeExit,
  type PsiWorkerExitWaitOptions,
} from "./psiWorkerHost";
import { writeExchangeRecord } from "./recordFile";
import { runArtifactFolder } from "./resultFile";
import {
  closeWithinCeiling,
  TEARDOWN_WAIT_NOTICE_DELAY_MS,
  teardownCeilingNotice,
  teardownWaitNotice,
  transportTeardownCeilingMs,
  type TeardownOutcome,
} from "./transportTeardown";
import {
  exchangeLogId,
  sendLog,
  waitForRecord,
  type SendLog,
} from "./unfinishedRun";
import {
  exitCodeForError,
  fixedNextStep,
  renderFailureForOperator,
  withCommandsToCopyBeneath,
  withExitCode,
} from "./util/exit";
import { settleWithinCeiling } from "./util/ceiling";
import { endProcess, noteSignalOwnsExit } from "./util/exitGate";
import { logToDisk, runBeforeEachLogLine } from "./util/logging";
import { logRuntimeEnv } from "./util/runtimeEnv";
import { putOffSecondSignal } from "./util/stdinStopRequest";
import {
  emitTo,
  openEventStream,
  reportPersistenceLoss,
  type EventStreamEmitter,
} from "./eventStream";

import {
  PARTNER_ML_DSA_87_NOT_CHECKED_WARNING,
  partnerCertificatePinnedNotice,
  foundColumnsWithNoMatchNotice,
  slowerMatchingNotice,
  TERMINATED_RECORD_UNBUILT_WARNING,
  UNNAMED_PARTNER_ACCOUNTING_NOTE,
} from "./run/notices";
import { writeExchangeOutputs, type ExchangeOutcome } from "./run/outputs";
import {
  emitRunMetrics,
  prepareTransport,
  type PreparedTransport,
} from "./run/prepare";

/**
 * CLI-layer extension of {@link Authentication} that co-locates the path where
 * the rotated shared secret is persisted after each successful key exchange.
 * Passed to {@link runProtocol} on its own `auth` parameter, separate from the
 * connection config (the shared secret is a channel-agnostic partner-trust
 * concern, not embedded in the connection).
 *
 * `sharedSecret` is narrowed from optional in {@link Authentication} to required
 * here: every authenticated exchange must supply a valid token before the
 * connection is opened.
 */
export interface AuthPersist extends Authentication {
  sharedSecret: string;
  /** Where the run reads and writes the rotated secret. */
  keyStore: KeyStore;
  /** Save the rotated secret with an exclusive create, refusing a key file
   * already in {@link keyStore}: the online `invite` and `accept` hold no
   * key file before the handshake, so one found there is not theirs. */
  saveKeyFileExclusively?: boolean;
  /** Present where the caller registers the rotated secret's relay key at a
   * relay registrar after the run, so the rotation write records that
   * registration as pending (`relayRegistrationPendingSince`) until the
   * registrar confirms it. Called with the rotated secret just before its
   * save, which can fail with the secret already stored. */
  onRotatedSecretStoring?: (rotatedSecret: string) => void;
  /** The caller wrote the key file just before the run, from an invitation,
   * so it cannot be an older copy than the partner's. */
  keyFileWrittenThisRun?: boolean;
  /** The key file's previous secret, which the handshake also offers. */
  previousSharedSecret?: string;
  /** The `expires` {@link previousSharedSecret} had as the current secret. */
  previousExpires?: string;
  /** The key file's rotation history, newest first. */
  rotationHistory?: ReadonlyArray<RotationHistoryEntry>;
  /** The key file's rotation-in-flight marker, as the run read it. */
  rotationInFlightSince?: string;
  /** The verifier of the invitation the key came from, which the rotation
   * write keeps. */
  invitationVerifier?: string;
}

/**
 * The signing inputs for the certificate-backed signed-receipt step, resolved by
 * the exchange command from the `signing` config block. Passed to
 * {@link runProtocol} on its own `signing` parameter; `null` (the default) skips
 * the signing step so the unsigned-record path is unaffected. The signing step
 * runs only on the authenticated path (the only one that holds a session key), so
 * a non-null value is meaningful only with a non-null `auth`.
 */
export interface SigningPersist {
  /** This party's long-lived signer: the certificate and the private key
   * imported from its signing identity file. */
  signer: SigningKeyHandle;
  /** The file {@link signer} was read from (`signing.identity_file`). */
  identityFilePath: string;
  /** The pinned partner certificate fingerprint (`signing.partner_fingerprint`);
   * absent means this run is a first authenticated contact, which adopts the
   * certificate the partner presents at the terms exchange and records its
   * fingerprint into {@link configPath}. */
  partnerFingerprint?: string;
  /** The configuration file this exchange was given, and the only file a
   * freshly adopted partner fingerprint is written into. */
  configPath: string;
}

/**
 * The {@link SigningPersist} of a run signing with `identity`, read from
 * `identityFilePath`. The partner's pin is a required member, `undefined`
 * where the run has none, so no caller leaves it out.
 */
export async function signingPersistFor(params: {
  identity: SigningIdentity;
  identityFilePath: string;
  partnerFingerprint: string | undefined;
  configPath: string;
}): Promise<SigningPersist> {
  const { identity, partnerFingerprint } = params;
  return {
    signer: await signingKeyHandleFromIdentity(identity),
    identityFilePath: params.identityFilePath,
    ...(partnerFingerprint !== undefined && { partnerFingerprint }),
    configPath: params.configPath,
  };
}

/**
 * The connection configs {@link runProtocol} can run. `Extract` names the
 * channels explicitly rather than aliasing {@link ConnectionConfig}, so a new
 * channel is rejected here until run/prepare.ts dispatches it (the allowlist
 * convention in CONTRIBUTING.md). Authentication is a separate `auth`
 * parameter, not part of this connection union.
 */
export type ProtocolConnectionConfig = Extract<
  ConnectionConfig,
  { channel: "sftp" | "filedrop" | "webrtc" }
>;

/**
 * CLI-only, non-persistable runtime wiring for one invocation: the file-sync
 * transport's entry-sweep controls (threaded straight to the
 * {@link FileSyncConnection} constructor), the machine-interface stream, and
 * the caller's pre-terminal hook. The sweep controls are not part of
 * {@link ProtocolConnectionConfig} / FileSyncOptions / the Zod config schema,
 * since anything there is persistable to alcove.yaml. The CLI command layer
 * resolves these from argv and passes them here, separate from config
 * construction (applyConnectionOverrides).
 */
export interface FileSyncRuntimeOptions {
  /** `--sweep-exchange-files`: clear protocol files at entry (see FILE_SYNC.md). */
  sweepExchangeFiles?: boolean;
  /** `--force-retain-sweep`: permit the sweep to wipe a retain-mode transcript. */
  forceRetainSweep?: boolean;
  /** A first accept: meet the youngest unanswered partner hello in a kept
   * folder whatever its age (docs/spec/FILE_SYNC_MODES.md, "A first accept"). */
  meetYoungestPartnerHello?: boolean;
  /** What named each shared folder of a `filedrop` run, for its folder
   * failures to state; a folder absent here is named by its path alone. */
  folderSources?: FolderSources;
  /** The caller printed the write-without-renaming notice before the run, so
   * only its event-stream warning is emitted here. */
  writeWithoutRenamingNoticeShown?: boolean;
  /** The run's `inactivity_timeout_ms` is the configuration's own, not
   * `--inactivity-timeout`'s, so a run it ends during matching can say to
   * remove the line. */
  inactivityTimeoutSetInConfiguration?: boolean;
  /** The options, each as `--name`, given in place of a setting of the run's
   * configuration, which a failure's next step names. */
  settingOptions?: ReadonlySet<string>;
  /**
   * `--event-stream`: emit the opt-in NDJSON machine-interface stream on fd 3
   * (see eventStream.ts and docs/spec/CLI_EVENTS.md). Unset (the default)
   * constructs no emitter, so the run is byte-identical to one without the
   * flag; `true` opens the stream here, before any exchange work, so the
   * fail-closed fd-3 preflight fires first. An already-open
   * {@link EventStreamEmitter} is a caller that opened the stream itself
   * (openEventStream ran its preflight), since it also reports its own
   * persistence losses on the one channel the terminal event travels on.
   */
  eventStream?: boolean | EventStreamEmitter;
  /**
   * The caller's own post-exchange persistence, run inside this frame once
   * the output stage has completed (result CSV and every audit artifact,
   * each loss already reported) and before the metrics and terminal events --
   * the placement lets it report what it loses on the same terminal event,
   * since the stream contract requires that event last
   * (docs/spec/CLI_EVENTS.md) and a supervisor keys off it.
   *
   * Invoked only on the fully-completed path: a failed exchange throws
   * before the output stage, and a signal-interrupted run returns without a
   * terminal event, so a hook that ran is proof the exchange succeeded and
   * must not be re-run. May be synchronous or async; it is awaited before
   * the terminal events are emitted.
   *
   * A failure from the hook is non-fatal, like {@link OnlineSetup.writeConfig}:
   * the exchange already completed and cannot be undone by
   * a local write, so it is logged at error level and reported as a
   * persistence loss on both machine channels rather than shown as a clean
   * success.
   *
   * The hook states what became of its own writes on
   * {@link OutputCompleteResult}. A hook that catches its own failure and
   * reports it returns `persisted: false`, which is the only way that loss
   * reaches what the run afterwards tells the operator about its files: a
   * caught failure throws nothing for this frame to see.
   */
  onOutputComplete?: (
    context: OutputCompleteContext,
  ) => OutputCompleteResult | Promise<OutputCompleteResult>;
  /**
   * The caller's post-exchange step that writes nothing to this party's disk
   * (the relay key registration), run after {@link onOutputComplete} on the
   * same fully-completed path and before the terminal events. It reports its
   * own failures; the frame never reports it as a local persistence loss, and
   * a run whose result failed leaves it to the caller. A run stopped by a
   * signal gives it what is left of the time its saves have. `givenUp` aborts
   * at the end of that time: the step then reports its loss and settles
   * without waiting on anything further, since the process ends one turn of
   * the event loop later.
   */
  onRemoteFollowUp?: (givenUp: AbortSignal) => void | Promise<void>;
  /**
   * Called once a run no signal cut short has delivered `result` and written
   * its other files, before the terminal events. What it does is no part of
   * the run's outcome: it must not throw, and reports its own failures.
   */
  onExchangeSucceeded?: (result: ResultDelivery) => void;
}

/** What a {@link FileSyncRuntimeOptions.onOutputComplete} hook reports back. */
export interface OutputCompleteResult {
  /**
   * Whether everything this hook owed disk reached it. A hook with nothing to
   * write for this run returns true; one that caught a write failure and
   * reported it as a persistence loss returns false, so the run no longer
   * claims every file it writes is on disk (`teardownCeilingNotice`).
   */
  persisted: boolean;
}

/** What {@link FileSyncRuntimeOptions.onOutputComplete} is handed. */
export interface OutputCompleteContext {
  /**
   * The zero-setup `--save` bootstrap outcome, decided by the terms exchange
   * before this call, so the save itself runs inside this hook rather than
   * after {@link runProtocol} returns. Defined whenever a boolean
   * `saveIntent` was passed (including `false`, which holds the partner's
   * intent); `undefined` on every authenticated exchange, which runs no
   * bootstrap. Do not collapse a `false` saveIntent to `undefined` -- that
   * would silently suppress the no-save notices.
   *
   * The only route the bootstrap outcome takes out of {@link runProtocol} --
   * {@link RunProtocolResult} holds none of it -- so the established shared
   * secret reaches only the caller that provisions from it.
   */
  bootstrap?: ExchangeBootstrapResult;
  /** Where this party's result went, with the number of matches it knows of. */
  result: ResultDelivery;
}

/** The value {@link runProtocol} resolves with. */
export interface RunProtocolResult {
  /**
   * `interrupted` when a SIGINT or SIGTERM cut the run short: the signal
   * handler owns the exit and nothing past the point the signal arrived is
   * known to have happened, so a caller writes no summary of its own.
   * `completed` when the exchange ran through its output stage.
   */
  outcome: "completed" | "interrupted";
  /**
   * The error thrown or rejected by {@link OnlineSetup.writeConfig}, when the
   * configuration step failed but the run otherwise resolved. The step is
   * non-fatal, so its failure does not stop the exchange; this field reports
   * it so the online invite/accept callers avoid claiming the configuration
   * was saved. Already logged at error level by {@link runProtocol}.
   * `undefined` when no online setup was passed or its step succeeded. A
   * signal-interrupted run keeps whatever value was already recorded. When
   * the step failed and the exchange then also failed, `runProtocol` rejects
   * with the exchange error and this field is never observed.
   */
  configWriteError?: unknown;
}

/**
 * Per-stage wall-clock timing for the machine-interface stream. `open` marks the
 * START of a stage; a stage COMPLETES when the next one opens or when the
 * exchange finishes, at which point its duration is emitted as a stageEnd
 * event. Only completed stages are reported, so a stageEnd is always a whole
 * stage's time -- a run that aborts mid-stage emits none for the in-flight one.
 */
function createStageTimer(
  emit: (fn: (e: EventStreamEmitter) => void) => void,
): {
  open: (id: string) => void;
  close: () => void;
} {
  let current: { id: string; startedAt: number } | undefined;
  return {
    open: (id) => {
      current = { id, startedAt: Date.now() };
    },
    close: () => {
      if (current === undefined) return;
      const { id, startedAt } = current;
      // Clamp against a wall-clock adjustment so a duration is never negative.
      const durationMs = Math.max(0, Date.now() - startedAt);
      emit((e) => e.stageEnd(id, durationMs));
      current = undefined;
    },
  };
}

// The single-pass stages the library does not enumerate, since which of them a
// party passes through follows the role the handshake resolves. Listed in the
// order either role passes them, so the `stages` event names every id a `stage`
// event can hold.
const SINGLE_PASS_STAGE_DEFINITIONS: ExchangeStageDefinition[] = [
  {
    id: SINGLE_PASS_STAGE_IDS.encryptingOwnData,
    label: "Encrypting my data",
  },
  {
    id: SINGLE_PASS_STAGE_IDS.encryptingPartnerData,
    label: "Doubly-encrypting partner's data",
  },
  {
    id: SINGLE_PASS_STAGE_IDS.identifyingSharedValues,
    label: "Identifying shared elements",
  },
];

/**
 * The callback a signing run gives the library for a first-contact pin: record
 * it into `configPath` and state it, with the qualifier where the pinned
 * certificate's ML-DSA-87 self-signature was not checked, on stderr and on
 * the event stream. A failed write throws, which stops the run.
 * @internal exported for testing
 */
export function partnerCertificatePinHandler(
  configPath: string,
  log: Pick<ReturnType<typeof getLogger>, "info">,
  emit: (fn: (e: EventStreamEmitter) => void) => void,
): PartnerCertificatePinRecorder {
  return (fingerprint, selfSignature) => {
    persistPartnerFingerprint(configPath, fingerprint);
    const message = partnerCertificatePinnedNotice(
      fingerprint,
      configPath,
      selfSignature,
    );
    log.info(redactAndRenderWarning(message));
    emit((e) => e.partnerCertificatePinned(message, selfSignature));
  };
}

/**
 * The run's exchange stage: announce the PSI stages, then run the two-party
 * exchange over the negotiated transport, reporting each stage transition,
 * warning and confirmation as it arrives. Returns what the exchange produced,
 * which the output stage then writes.
 *
 * `onRunPhase` fires once the stage list is out and the exchange proper is
 * about to begin, so the caller can classify every failure from that point on
 * as a run fault rather than a preparation one.
 */
async function runExchangeStage(params: {
  build: PreparedTransport;
  run: RunLifecycle;
  mc: MessageConnection;
  role: HandshakeRole;
  channel: ProtocolConnectionConfig["channel"];
  prepared: PreparedExchange;
  psiLibrary: Awaited<ReturnType<typeof loadCliPsiBackend>>["library"];
  psiBackend: PsiBackend;
  verbosity: number;
  saveIntent: boolean | undefined;
  signing: SigningPersist | null;
  recordPayloadReceiveFill:
    ((columns: string[]) => void | Promise<void>) | undefined;
  payloadReceiveFillNotice: ((columns: string[]) => void) | undefined;
  onPayloadReceiveFill:
    ((columns: string[]) => Promise<PayloadReceiveFillAnswer>) | undefined;
  onTermsChange: ((change: TermsChange) => Promise<void>) | undefined;
  termsWording: TermsWording;
  onTermsExchanged: (() => Promise<void>) | undefined;
  sends: SendLog;
  writeRecord: boolean;
  stageTimer: { open: (id: string) => void; close: () => void };
  psiProgress: PsiProgressDisplay;
  onRunPhase: () => void;
  log: ReturnType<typeof getLogger>;
  emit: (fn: (e: EventStreamEmitter) => void) => void;
}): Promise<ExchangeOutcome> {
  const {
    build,
    run,
    mc,
    role,
    channel,
    prepared,
    psiLibrary,
    psiBackend,
    verbosity,
    saveIntent,
    signing,
    recordPayloadReceiveFill,
    payloadReceiveFillNotice,
    onPayloadReceiveFill,
    onTermsChange,
    termsWording,
    onTermsExchanged,
    sends,
    writeRecord,
    stageTimer,
    psiProgress,
    onRunPhase,
    log,
    emit,
  } = params;
  const stageDefinitions = [
    ...describeExchangeStages(prepared),
    ...(runsSinglePassLink(prepared.linkageTerms)
      ? SINGLE_PASS_STAGE_DEFINITIONS
      : []),
  ];
  const stageLabels = Object.fromEntries(
    stageDefinitions.map(({ id, label }) => [id, label]),
  );
  // Emit the full stage list once, before the first transition, mirroring the
  // web's onStages. The PSI exchange proper is about to begin, so any failure
  // from here on is a "run" fault (until output, marked below).
  emit((e) => e.stages(stageDefinitions));
  onRunPhase();
  const sharedColumns = sharedColumnsSize(prepared);
  // What the warning before contact stated, and each one since.
  const statedShortfalls = ownInputShortfalls(prepared.rowCount, {
    runsExchange: true,
    sharedColumns,
  });
  const warnMemoryShortfall = (
    shortfall: MemoryShortfall | undefined,
  ): void => {
    if (shortfall === undefined) return;
    const unstated = unstatedShortfalls([shortfall], statedShortfalls);
    if (unstated.length === 0) return;
    statedShortfalls.push(...unstated);
    const message = memoryWarning(unstated);
    log.warn(message);
    emit((e) => e.warning("memoryShortfall", message));
  };
  // Set at the terms exchange of a single-pass run, before the PSI worker
  // starts.
  let psiWorkerHeapBytes: number | undefined;
  const psiFrameMemoryCheck = inboundFrameMemoryCheck();
  return runExchange(
    // Every authenticated run reaches here with `secure`, the AEAD
    // decorator over mc, since authenticateRun refuses a handshake that
    // negotiated the wrap off; PSI frames are encrypted on the wire. Only
    // the no-auth zero-setup path (which runs the --save bootstrap) runs
    // over the bare mc, under transport security only.
    run.secure ?? mc,
    role,
    prepared,
    {
      psiLibrary,
      // Run the PSI masking in a worker thread so a long round keeps the
      // event-loop-owning thread responsive for the SFTP heartbeat and the
      // liveness timers. Falls back to in-process when
      // the bundled worker is absent (dev / tests); see createPsiEngine.
      psiEngineFactory: (role, id, mode) =>
        createPsiEngine(psiLibrary, psiBackend, role, id, mode, {
          heapBytes: psiWorkerHeapBytes,
          frameMemoryCheck: psiFrameMemoryCheck,
        }),
      verbosity,
      saveIntent,
      breakRoleTieOnIdentity: breaksRoleTieOnIdentity(channel),
      // Signed-receipt inputs, threaded only when a signing config was
      // passed (the exchange command resolves it from the `signing`
      // block). The step is gated inside runExchange on both the
      // identity and the session key being present; sessionKeyForReceipt
      // is set only on the authenticated path, and prepareTransport
      // rejects a signing config on the no-auth path, so these three
      // travel together. Signing null leaves all three undefined and the
      // step skipped.
      signer: signing?.signer,
      partnerFingerprint: signing?.partnerFingerprint,
      sessionKey: signing !== null ? run.sessionKeyForReceipt : undefined,
      // Set by authenticateRun on the authenticated path only.
      rotation: run.rotation,
      unkeyedProtocolVersion: build.fileSync?.selectedVersions?.protocol,
      // Record the adopted pin into the configuration this exchange was
      // given, at the moment of adoption and before anything is disclosed, so
      // a run that pins and then fails mid-round does not re-pin blind on the
      // next attempt; a throw here stops the run rather than leaving the
      // operator believing the pin was saved. The fingerprint is a digest
      // this party derived, and still takes the display escape every other
      // value on these sinks takes.
      onPartnerCertificatePinned:
        signing === null
          ? undefined
          : partnerCertificatePinHandler(signing.configPath, log, emit),
      onPartnerMlDsa87NotChecked: () => {
        log.warn(PARTNER_ML_DSA_87_NOT_CHECKED_WARNING);
        emit((e) =>
          e.warning(
            "partnerMlDsa87NotChecked",
            PARTNER_ML_DSA_87_NOT_CHECKED_WARNING,
          ),
        );
      },
      // Record the receive list this run fills from the partner's declared send
      // set, before any key or payload moves, and say which columns were taken:
      // an unattended run leaves the line in its log. A throw stops the run.
      onPayloadReceiveFilled:
        recordPayloadReceiveFill === undefined
          ? undefined
          : async (columns: string[]) => {
              await recordPayloadReceiveFill(columns);
              if (payloadReceiveFillNotice !== undefined) {
                payloadReceiveFillNotice(columns);
                return;
              }
              log.info(
                sanitizeForDisplay(payloadReceiveFilledNotice(columns), {
                  maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
                }),
              );
            },
      ...(onPayloadReceiveFill !== undefined ? { onPayloadReceiveFill } : {}),
      ...(onTermsChange !== undefined ? { onTermsChange } : {}),
      termsWording,
      ...(onTermsExchanged !== undefined ? { onTermsExchanged } : {}),
      beforePayloadSend: () => sends.aboutToSend(),
      // Advertise the observed SFTP host key for cross-party
      // reconciliation only when the exchange runs over the
      // authenticated, AEAD-wrapped channel (`secure` set): the value is
      // unforgeable only because it rides that channel, so advertising
      // it on the unencrypted no-auth path -- where an active MITM could
      // rewrite it to suppress the divergence -- would defeat the check.
      // observedHostKey is itself undefined for a file-drop or the
      // no-pin path, and there is no file-sync connection at all on
      // webrtc, so this is also a no-op there.
      observedHostKey:
        run.secure !== undefined ? build.fileSync?.observedHostKey : undefined,
      // Each crypto operation's element count and duration, rendered as the
      // phase's live progress. Counts and durations only -- no value from
      // either party's data reaches the display.
      onPsiProgress: (progress) => psiProgress.report(progress),
      // The partner's figure, an integer the library checked, on the live line
      // and fd 3 alike; a run without a terminal logs no line for it.
      onPartnerProgress: (percent) => {
        psiProgress.partnerProgress(percent);
        emit((e) => e.partnerProgress(percent));
      },
      onPartnerWait: (waiting) => psiProgress.partnerWait(waiting),
      onStage: (id: string) => {
        // Not a stage: skipping it runs the last stage's timing to the end of
        // the exchange and keeps an unlisted id off the event stream.
        if (id === SINGLE_PASS_END_MARKER) return;
        psiProgress.stage(id);
        const label = stageLabels[id] ?? id;
        // The label derives from linkage-key names the partner may have
        // authored, so it goes through the display-boundary escape before
        // reaching the terminal, like this file's other stderr sites. The
        // emitter applies the same escape before the pair reaches fd 3.
        log.info(
          redactAndSanitizeForDisplay(
            label.charAt(0).toLowerCase() + label.slice(1),
          ),
        );
        // Close the previous stage's timing before entering this one, then
        // start the clock for the new stage. The emitter sanitizes the id.
        stageTimer.close();
        stageTimer.open(id);
        emit((e) => e.stage(id, label));
      },
      onWarning: (msg: string) => {
        // Terms-exchange warnings can embed partner-authored column
        // names, so the text goes through the display-boundary escape
        // here and inside the emitter alike. Redaction leads the escape:
        // escaping first can truncate a whole key block into a dangling
        // marker at the display cap, which the prefixer's pass then
        // fails closed on for the rest of the argument. A warning is a
        // COMPOSITION, so the cap is the composed-warning budget the
        // fd-3 event applies rather than the per-value default: both
        // sinks show the same text, and stderr must not show less of it
        // than the machine channel relays.
        log.info(
          "terms exchange:",
          redactAndSanitizeForDisplay(msg, {
            maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
          }),
        );
        emit((e) => e.warning("termsExchange", msg));
      },
      // A host-key divergence is a security signal, not a terms warning,
      // so it gets its own un-prefixed warn line. The message is
      // complete and composed raw (reconcileHostKeyFingerprints redacts
      // and fits both parties' server-controlled values), so this line
      // and the emitter each escape it once. It also rides
      // the machine-interface warning event: a supervisor that discards
      // stderr on success (an unattended CLI run under cron, say) must
      // still see the one control that catches a one-sided SFTP
      // interception. Non-fatal: the exchange still completes and the
      // operator disambiguates a rekey from an interception out-of-band.
      onHostKeyDivergence: (msg: string) => {
        log.warn(
          redactAndSanitizeForDisplay(msg, {
            maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
          }),
        );
        emit((e) => e.warning("hostKeyDivergence", msg));
      },
      // A present-but-malformed partner host-key advertisement is
      // dropped by the fail-soft parse, so reconciliation is silently
      // skipped for it. Log that drop at debug -- low enough that a
      // benign version-skew does not warn on every exchange -- so an
      // operator can tell a non-conforming partner from one that simply
      // observed no host key (which logs nothing here). The dropped
      // value is not included: it is unusable and partner-controlled, so
      // echoing it into a log would be an injection risk.
      onPartnerHostKeyMalformed: () =>
        log.debug(
          "partner advertised a malformed SFTP host key in the terms " +
            "exchange; it was dropped per the fail-soft contract and " +
            "cross-party host-key reconciliation was skipped for it",
        ),
      // The partner's round, weighed against this process's memory once the
      // terms say how large it can be, beside this party's input, as the
      // pre-contact check weighs its own round.
      checkPartnerRoundCapacity: (partnerRoundValues) => {
        warnMemoryShortfall(
          partnerRoundShortfall({
            partnerRoundValues,
            inputRecords: prepared.rowCount,
            sharedColumns,
            readings: readMemory(psiEngineRunsInWorker()),
          }),
        );
      },
      checkSinglePassPartnerSize: (size) => {
        warnMemoryShortfall(
          singlePassPartnerShortfall({
            size,
            encrypted: run.secure !== undefined,
            envelopeVersion: run.secure?.envelopeVersion,
            psiBackend,
            availableBytes: process.availableMemory(),
            log,
          }),
        );
        psiWorkerHeapBytes = psiWorkerHeapNeedBytes(
          Math.max(size.localValueSlots, size.partnerValueSlots),
        );
      },
      checkSinglePassOwnValues: (distinctValues) =>
        warnMemoryShortfall(singlePassOwnValuesShortfall(distinctValues)),
      // Over file-sync the read gate weighs each part before it is read.
      ...(channel === "webrtc" && { checkJoinedSet: joinedSetMemoryCheck() }),
      onProtocolConfirmed: (partnerTerms, resolvedRole, runShape) => {
        run.termsAgreed = true;
        // identity is partner-controlled free text with no consistency
        // check (a mutually-distrusting party sets it), so escape it
        // before it reaches the operator's terminal/logs. A partner that
        // supplied none is reported as unnamed rather than as an empty
        // line.
        //
        // On a run that files a record, that absence has a consequence
        // the marker alone does not: the record this exchange writes
        // will hold no partnerIdentity, so an accounting of disclosures
        // that cites it has to take the recipient from the operator's
        // own notes. Warn rather than inform for that one case, and
        // state the consequence in the same line. It also rides the
        // machine-interface warning event, for the same
        // unattended-supervisor reason as SIGNING_WITHOUT_RECORD_WARNING.
        const line = [
          "terms agreed, partner identity:",
          redactAndDisplayPartyIdentity(partnerTerms.identity),
        ] as const;
        if (writeRecord && partnerTerms.identity === undefined) {
          log.warn(`${line.join(" ")}.`, UNNAMED_PARTNER_ACCOUNTING_NOTE);
          emit((e) =>
            e.warning("unnamedPartnerRecord", UNNAMED_PARTNER_ACCOUNTING_NOTE),
          );
        } else log.info(...line);
        log.debug("role:", resolvedRole);
        // Each party's deduplicate value comes from its own document, so the
        // pair -- and the cardinality it resolves to -- exists only now. Stated
        // on an info line rather than on the warning channel
        // below: it is what the run proceeds on, not an exception to it.
        const resolvedMatching = describeResolvedMatching(runShape);
        if (resolvedMatching !== undefined) log.info(resolvedMatching);

        // What the agreed terms actually resolved to, named here because
        // nothing earlier states it: the consent surfaces show each
        // party's DECLARED deduplicate, and the cardinality the pair
        // resolves to -- which decides whose duplicates match and how
        // many rows the result holds -- is decided only now. Both
        // notices also take the machine-interface warning event, the only
        // sink a supervisor that discards stderr (or a console watching
        // the run) reads at all. Composed by the library so the CLI and browser
        // cannot drift; both strings are first-party prose over integers
        // the library formats itself, so neither includes partner-authored
        // text.
        const { cardinalityNotice, pairTableAdvisory } =
          describeResolvedRunShape(runShape);
        for (const [source, notice] of [
          ["resolvedCardinality", cardinalityNotice],
          ["pairTableAdvisory", pairTableAdvisory],
        ] as const) {
          if (notice === undefined) continue;
          log.info(notice);
          emit((e) => e.warning(source, notice));
        }
      },
    },
    // A run that ended without its store drops the next secret's inputs here.
  ).finally(() => run.rotation?.release());
}

/**
 * The run's transport-open stage: dial the webrtc rendezvous, or open, sync and
 * start the file-sync connection, and report the handshake role the rendezvous
 * settled. Marks the lifecycle as it goes so the cleanup knows what to close.
 *
 * A signal arriving mid-open is checked for after every await: the handler's
 * cleanup found nothing to close at the time, so this closes what has since
 * opened and throws rather than exchanging over it.
 */
async function openRunTransport(params: {
  build: PreparedTransport;
  run: RunLifecycle;
  connection: ProtocolConnectionConfig;
  // A run with no key exchange selects its protocol and envelope versions
  // from the two file-sync rendezvous hellos.
  selectVersionsAtRendezvous: boolean;
  interrupted: AbortController;
  log: ReturnType<typeof getLogger>;
  emit: (fn: (e: EventStreamEmitter) => void) => void;
  onSignalingRegistered?: () => void;
  psiProgress: PsiProgressDisplay;
}): Promise<HandshakeRole> {
  const {
    build,
    run,
    connection,
    selectVersionsAtRendezvous,
    interrupted,
    log,
    emit,
    onSignalingRegistered,
    psiProgress,
  } = params;
  let role: HandshakeRole;
  if (connection.channel === "webrtc") {
    // Resolved by the prepare block for exactly this channel; the check is
    // what licenses treating the dial as present.
    if (build.webRtcDial === undefined)
      throw new InternalConsistencyError(
        "the webrtc rendezvous was not resolved",
      );
    // Once per run, before the first connection attempt: the attempts after
    // it reuse the key this enrolls, which only a rotation changes. werift
    // allocates on the first TURN url alone; the registrar is contacted when
    // that url is one the invitation names, or when the run dials the
    // invitation's WebSocket relay under the derived id.
    const invitationRegistrar = connection.invitationRelay?.registrar;
    const { relayConnection } = build.webRtcDial;
    const enrolls = runEnrollsAtInvitationRegistrar(relayConnection);
    const allocatingTurn = selectRunRelay(relayConnection).turn?.[0];
    if (
      invitationRegistrar !== undefined &&
      allowedRelaysLeaveOutInvitationRelay(relayConnection)
    )
      log.info(
        "the relay registrar that your partner's invitation names was not " +
          "contacted, because connection.allowed_relays leaves out the relay " +
          "it names",
      );
    else if (
      invitationRegistrar !== undefined &&
      !enrolls &&
      allocatingTurn !== undefined
    )
      log.info(
        "the relay registrar that your partner's invitation names was not " +
          "contacted, because " +
          ((connection.invitationRelay?.turn ?? []).includes(allocatingTurn.url)
            ? "this run presents your own turn entry's credential to the " +
              "relay it allocates on, at"
            : "this run allocates its relay on a relay the invitation did " +
              "not name, at"),
        redactAndSanitizeForDisplay(allocatingTurn.url),
      );
    else if (
      invitationRegistrar !== undefined &&
      !enrolls &&
      (selectRunRelay(relayConnection).websocket ?? []).some(
        (relay) =>
          relay.url === connection.invitationRelay?.websocket &&
          relay.exchangeId !== undefined,
      )
    )
      log.info(
        "the relay registrar that your partner's invitation names was not " +
          "contacted, because this run allocates on no TURN relay, and " +
          "proves to the invitation's WebSocket relay under the exchange id " +
          "your partner enrolled there",
      );
    if (invitationRegistrar !== undefined && enrolls) {
      // An acceptor holding a previous secret enrolls that secret's key and
      // derived id too, where a partner that did not save the new secret
      // allocates and dials.
      const { sharedSecret, previousSharedSecret } = build.webRtcDial.options;
      const secrets: Array<{ kind: HandshakeSecretKind; secret: string }> = [
        { kind: "current", secret: sharedSecret },
        ...(previousSharedSecret === undefined
          ? []
          : [{ kind: "previous" as const, secret: previousSharedSecret }]),
      ];
      const enrollments = await Promise.all(
        secrets.map(async ({ kind, secret }) => ({
          kind,
          enrollment: await enrollAtInvitationRelay(
            invitationRegistrar,
            secret,
            { signal: interrupted.signal },
            secrets
              .filter((other) => other.kind !== kind)
              .map((other) => other.secret),
          ),
        })),
      );
      for (const { kind, enrollment } of enrollments)
        reportInvitationRelayEnrollment(
          invitationRegistrar,
          enrollment,
          { log, emit },
          secrets.length > 1 ? kind : undefined,
        );
      if (run.signalReceived !== undefined)
        throw new Error(
          `interrupted by ${run.signalReceived} before the rendezvous`,
        );
    }
    log.info(
      "connecting through the coordination server at",
      // dialedBrokerAuthority (see its doc) is what the socket actually
      // dials, not the configured `host` text.
      //
      // The broker host is partner-controlled on an endpoint-seeded config, so
      // escape it before it reaches the operator's terminal, as the file-sync
      // locators below are. The rendezvous ids are NOT logged: they are derived
      // from the shared secret, and anything that reaches the terminal reaches
      // a --log-file too.
      redactAndSanitizeForDisplay(
        dialedBrokerAuthority(build.webRtcDial.options.location),
      ),
    );
    // The rendezvous is this channel's open: it registers with the broker,
    // negotiates, and resolves only once the data channel is up. Its own
    // budgets bound it (rendezvous, channel-open), so a partner that never
    // arrives fails here rather than hanging. The interrupt signal ends it
    // early: the transport fails the negotiation and tears down the broker
    // socket and peer connection on an abort, so Ctrl-C during a
    // rendezvous does not wait out that budget. The post-dial guard below
    // still stands, for the window between the dial settling and the
    // transport being assigned.
    const { afterCutRotation } = build.webRtcDial;
    const dialed = await openWebRtcWithRelayFallback(
      {
        ...build.webRtcDial.options,
        signal: interrupted.signal,
        onRegistered: () => {
          onSignalingRegistered?.();
          emit((e) => e.waitingForPartner());
        },
        onPartnerReached: () => {
          psiProgress.partnerReached();
          emit((e) => e.partnerReached());
        },
        onIdHeld: (notice) => {
          log.warn(notice);
          emit((e) => e.warning("coordinationIdHeld", notice));
        },
      },
      (
        await webSocketRelayDialsFor(
          connection,
          build.webRtcDial.options.sharedSecret,
          build.webRtcDial.options.role,
          build.webRtcDial.options.previousSharedSecret,
        )
      ).map((dial) =>
        afterCutRotation === true ? { ...dial, afterCutRotation } : dial,
      ),
    ).finally(() => psiProgress.connectionSettled());
    build.transport = dialed;
    run.opened = true;

    // A signal that arrived while the rendezvous was in flight already
    // ran doCleanup, which found no transport to close because there was
    // none yet. Close the one that has just opened and short-circuit, so
    // the channel and broker socket are not left standing -- the twin of
    // the post-open guard on the file-sync side.
    if (run.signalReceived !== undefined) {
      try {
        await dialed.close();
      } catch (err) {
        log.debug(
          "post-rendezvous signal close failed:",
          sanitizeErrorForDisplay(err),
        );
      }
      throw new Error(`interrupted by ${run.signalReceived} during rendezvous`);
    }
    // Fixed by the connection's role rather than negotiated at the transport:
    // the two parties already had to disagree about which end they are to find
    // each other at all, so the handshake inherits that instead of running a
    // second tiebreaker.
    role = build.webRtcDial.handshakeRole;
  } else {
    if (connection.channel === "filedrop") {
      log.info(
        "opening local path",
        // The filedrop path is partner-seeded on an offline-accept config (it
        // comes from the invitation's filedrop endpoint, charset-unconstrained),
        // so escape it before it reaches the operator's terminal -- the filedrop
        // twin of the SFTP host below. A split config has no single `path`; show
        // the inbound directory it reads the peer's files from instead.
        redactAndSanitizeForDisplay(
          connection.path ?? connection.inboundPath ?? "",
        ),
      );
    } else if (connection.channel === "sftp") {
      log.info(
        "opening connection to",
        // The SFTP host is partner-controlled on an offline-accept-seeded config
        // (it comes from the invitation endpoint, charset-unconstrained), so
        // escape it before it reaches the operator's terminal.
        redactAndSanitizeForDisplay(connection.server.host),
      );
      log.debug("connection options:", connection.options);
    }
    // The prepare block builds the connection and its bridge together on
    // every file-sync channel; the check is what licenses the rest of the
    // block treating them as present.
    if (build.fileSync === undefined || build.transport === undefined)
      throw new InternalConsistencyError(
        "the file-sync transport was not constructed",
      );
    const fileSyncConn = build.fileSync;
    await fileSyncConn.open(connection);
    run.opened = true;

    // If a signal fired while `conn.open()` was awaiting, the signal
    // handler already ran doCleanup, including a conn.close() that
    // no-op'd because `connected` was still false at that moment. Now
    // that open() has resolved, close the freshly-opened connection
    // explicitly and short-circuit so the catch's signalReceived branch
    // resolves runProtocol cleanly -- otherwise the connection stays open
    // until process termination, harmless in production but a state leak
    // in tests that mock process.exit.
    if (run.signalReceived !== undefined) {
      try {
        await fileSyncConn.close();
      } catch (err) {
        log.debug(
          "post-open signal close failed:",
          sanitizeErrorForDisplay(err),
        );
      }
      throw new Error(
        `interrupted by ${run.signalReceived} during connection open`,
      );
    }

    log.info("synchronizing");
    emit((e) => e.waitingForPartner());
    await fileSyncConn.synchronize({
      selectVersions: selectVersionsAtRendezvous,
    });

    // If a signal fired during the synchronize() round-trip, doCleanup
    // already ran (closing the connection and removing our hello/lock
    // files). Bail out before start() so the poller is not launched
    // against a closed transport -- otherwise conn.start() would
    // schedule polls that fail against the closed client, producing
    // spurious error logs while the signal handler is already exiting.
    // The corresponding check after open() handles the open/synchronize
    // window; this one handles synchronize/start.
    if (run.signalReceived !== undefined) {
      throw new Error(
        `interrupted by ${run.signalReceived} during synchronization`,
      );
    }

    const rendezvousRole = fileSyncConn.handshakeRole;
    // Invariant: synchronize() throws on all failure paths, so role is always
    // defined when synchronize() returns normally.
    if (rendezvousRole === undefined)
      throw new InternalConsistencyError(
        "connection did not establish a handshake role after synchronization",
      );
    role = rendezvousRole;

    log.info("starting polling");
    // conn.start() must precede authenticateConnection: the key exchange
    // awaits mc.receive(), which is fed by the bridge's data listener; that
    // listener only sees inbound frames once the polling loop is running.
    fileSyncConn.start();
    run.started = true;
  }

  // Report the negotiated handshake role by what this party does next, not
  // as "arrived first/second": under lockless rendezvous (retain mode,
  // and so a split inbound/outbound directory) the role is a
  // deterministic lexicographic tiebreaker on the two hello filenames,
  // not wall-clock arrival order -- the party whose peer id sorts lower is
  // always the responder regardless of who connected first. Describing
  // send/wait behavior is accurate under both rendezvous modes and is the
  // operationally useful fact (which side acts next).
  if (role === "responder") {
    log.info("waiting for your partner's first message");
  } else {
    log.info("sending your partner the first message");
  }
  return role;
}

/**
 * A failed write to the key store as a log line states it: the `store`, and
 * the `clause` saying why, which ends the line. A failed system call is stated
 * by its words and code, and any other failure in its own words. Where those
 * name the key file, as an access-list refusal does, `store` leaves out the
 * path.
 */
function keyStoreWriteFailure(
  keyStore: KeyStore,
  err: unknown,
): { store: string; clause: string } {
  const { lead, noun } = keyStoreWords(keyStore.kind);
  const namesKeyFile =
    keyStore.kind === "file" &&
    err instanceof Error &&
    namesOwnPath(messageOfError(err), resolvedPath(keyStore.location));
  return {
    store: namesKeyFile
      ? `the ${noun}`
      : `${lead}${shownPath(keyStore.location)}`,
    clause: isSystemCallError(err)
      ? errnoClause(err)
      : `: ${sanitizeErrorForDisplay(err)}`,
  };
}

/**
 * Remove the rotation-in-flight marker after a run whose recorded outcome
 * leaves nothing for the next run to report: a key exchange that failed
 * closed, whose failure is what the operator reads, or a responder's run that
 * ended at the terms exchange with neither side able to have stored the next
 * secret ({@link rotationStanding}). Every other run, a crash among them,
 * leaves the marker. A write failure is logged rather than
 * thrown, so it cannot replace the run's own failure.
 */
async function clearRotationInFlightMarker(
  keyStore: KeyStore,
  sharedSecret: string,
  log: ReturnType<typeof getLogger>,
): Promise<void> {
  try {
    await keyStore.clearRotationInFlight(sharedSecret);
  } catch (err) {
    const { store, clause } = keyStoreWriteFailure(keyStore, err);
    log.info(
      `${store} still records this key exchange as in flight, because ` +
        `removing that record failed${clause}`,
    );
  }
}

/**
 * The {@link RotationStanding} of `run`. The initiator stores first, so before
 * its own store the responder cannot have stored; one whose store failed sent
 * the abort that keeps the responder from storing. The responder stores only
 * on reading `proceed`, which shows the initiator stored.
 */
function rotationStanding(run: RunLifecycle): RotationStanding {
  if (run.handshakeRole === "responder") {
    if (run.tokenRotated) return "both-stored";
    return run.partnerMayHoldNextSecret || run.rotationStoreBegan
      ? "partner-may-lead"
      : "unchanged";
  }
  return run.tokenRotated ? "partner-may-lag" : "unchanged";
}

/**
 * What `run`, an online setup saving its rotated key in `keyStore`, has left on
 * disk so far, or `undefined` on any other run. `failure` is what ended the
 * run, absent while it goes on and on an interrupt.
 */
function onlineSetupState(
  run: RunLifecycle,
  keyStore: KeyStore | undefined,
  onlineSetup: OnlineSetup | undefined,
  failure?: unknown,
): OnlineSetupState | undefined {
  if (onlineSetup === undefined) return undefined;
  const { configPath, kept, accepting } = onlineSetup;
  if (keyStore === undefined || !run.tokenRotated)
    return { state: "key-not-saved", kept };
  const files = {
    configPath,
    keyPath: keyStore.location,
    keyStoreKind: keyStore.kind,
  };
  const writeFailed = run.configWriteError !== undefined;
  if (!run.configWriteStarted || writeFailed) {
    if (kept) return { ...files, state: "configuration-kept" };
    return isConfigAppearedLate(run.configWriteError)
      ? {
          ...files,
          state: "configuration-appeared-late",
          retryCannotReconnect: isNoHealSaveFailure(failure),
        }
      : { ...files, state: "configuration-not-written", writeFailed };
  }
  return firstLinkBehindTransportWraps(failure) instanceof PeerAbortError
    ? { ...files, state: "partner-ended", accepting }
    : { ...files, state: "configuration-in-place" };
}

const NO_HEAL_SAVE_FAILURE = annotationKey<true>("no-heal save failure");

/**
 * `failure`, marked as a rotated-secret save failure after which the two
 * sides hold different secrets and the remedy is a new invitation.
 */
export function markNoHealSaveFailure<E extends object>(failure: E): E {
  return annotate(failure, NO_HEAL_SAVE_FAILURE, true);
}

/**
 * Whether `err`, or any link in its `cause` chain, is a rotated-secret save
 * failure that {@link markNoHealSaveFailure} marked: a retry of the same
 * command cannot recover it.
 */
export function isNoHealSaveFailure(err: unknown): boolean {
  return annotationOf(err, NO_HEAL_SAVE_FAILURE) === true;
}

/**
 * Whether the run started from an empty key store, as an online invite or
 * accept does. Such a run has no stored secret to mark as in flight, and the
 * next run cannot heal it where it is cut between the two stores, since its
 * responder keeps no key file after a failed save: it exits 77. Any other cut
 * run heals as far as its own store decides it: over SFTP and a shared folder
 * the two sides meet whatever secret each holds, and over WebRTC a CLI
 * acceptor, the only side that can be ahead there, also waits where its
 * previous secret meets the partner (`openWebRtcPeerSession`).
 */
function beganWithEmptyKeyStore(auth: AuthPersist | null): boolean {
  return auth?.saveKeyFileExclusively === true;
}

/**
 * Whether the initiator this responder ran with keeps the secret the run used
 * when it stores, so that a failed save on this side heals on the next run.
 * Over SFTP and a shared folder the two meet whatever secret each holds. Over
 * WebRTC the initiator is the acceptor, which keeps one unless it runs a
 * one-off browser exchange, which waits under one pair of ids. The handshake
 * looks the same from either, except that a partner completing under its
 * previous secret (`secretUsed.partner`) shows it keeps one.
 */
function initiatorKeepsSecretRunUsed(
  channel: ProtocolConnectionConfig["channel"],
  secretUsed: { partner: HandshakeSecretKind },
): boolean {
  if (channel === "sftp" || channel === "filedrop") return true;
  if (channel === "webrtc") return secretUsed.partner === "previous";
  return false;
}

/**
 * The failure an initiator reports in place of the partner's abort stating
 * that it could not save the next shared secret
 * ({@link isPartnerNextSecretStoreFailure}), where this side saved it: as the
 * responder's own failed save, exit 69 where the next run heals, since this
 * side kept the secret the run used, and exit 77 where it cannot. `undefined`
 * for every other failure, and where this side saved nothing, which report as
 * themselves.
 */
function partnerSaveFailure(
  err: unknown,
  run: RunLifecycle,
  keyStore: KeyStore | undefined,
  nextRunHeals: boolean,
): Error | undefined {
  if (
    run.handshakeRole !== "initiator" ||
    !run.tokenRotated ||
    keyStore === undefined ||
    !isPartnerNextSecretStoreFailure(err)
  )
    return undefined;
  const failure = keyFileWriteFailure(
    nextRunHeals ? "partner-store" : "partner-store-no-heal",
    keyStore,
  );
  return nextRunHeals
    ? failure
    : markNoHealSaveFailure(
        withExitCode(failure, AUTHENTICATION_FAILED_EXIT_CODE),
      );
}

/**
 * The warning both sides of a heal run state, so that it cannot hide a copy
 * of the exchange running elsewhere: the side that completed the handshake
 * under its previous secret was ahead, and the side whose partner did was
 * behind. `undefined` for a handshake both completed under the current secret.
 */
function rotationHealWarning(secretUsed: {
  local: HandshakeSecretKind;
  partner: HandshakeSecretKind;
}): string | undefined {
  if (secretUsed.local === "previous")
    return (
      "The last run stopped before your partner saved the new shared " +
      "secret, so this run uses the one before it, and both sides save a " +
      "new secret. If neither of you had a run stop partway, ask your " +
      "partner whether they ran this exchange from another copy."
    );
  if (secretUsed.partner === "previous")
    return (
      "Your partner still had the shared secret from before your last run " +
      "stopped, so this run uses it, and both sides save a new secret. If " +
      "no run of yours stopped partway, check whether this exchange also " +
      "runs from another copy."
    );
  return undefined;
}

/**
 * The warning a completed run states where `failure` stopped the previous
 * secret's removal from its key store. Both sides hold the next secret by
 * then, so the next run works as usual, and its save replaces the previous
 * one, unless another copy of the exchange changed the store or the key file
 * can no longer be read.
 */
export function previousSecretKeptWarning(
  kind: KeyStoreKind,
  failure: unknown,
): string {
  const kept =
    "This run finished, but could not remove the previous shared secret " +
    `from the ${keyStoreWords(kind).noun}`;
  if (failure instanceof KeyStoreWriteConflictError)
    return (
      `${kept}, which changed after this run read it, so another copy of ` +
      `this exchange may be running. ${keyStoreFix(kind, failure)}.`
    );
  const step = keyFileStepBeforeNextRun(failure);
  return step === undefined
    ? `${kept}. A later run replaces it.`
    : `${kept}, which it could not read. ${step}`;
}

/**
 * Run the online setup's configuration step once this side's terms exchange
 * and the checks after it have passed and its rotated key is saved, before any
 * linkage key or payload row moves. A failure is non-fatal, since the data
 * exchange must not be aborted by a failure to persist recoverable setup: it
 * is logged, reported as a persistence loss, and recorded on the run.
 */
async function runConfigWrite(params: {
  writeConfig: () => void | Promise<void>;
  run: RunLifecycle;
  log: ReturnType<typeof getLogger>;
  eventStream: EventStreamEmitter | undefined;
}): Promise<void> {
  const { writeConfig, run, log, eventStream } = params;
  // A signal that arrived while the terms exchange was finishing has already
  // stated the step for a run that wrote no configuration.
  if (run.signalReceived !== undefined) return;
  run.configWriteStarted = true;
  try {
    await writeConfig();
  } catch (writeErr) {
    // The caller distinguishes a failure from success by the presence of this
    // value, so a falsy throw (`undefined`, `null`, `0`, `""`, `false`, `NaN`)
    // is coerced to an Error: `undefined` is the success sentinel.
    run.configWriteError = writeErr
      ? writeErr
      : new Error(
          "writing the configuration threw a falsy value: " + String(writeErr),
        );
    log.error(
      "writing the configuration after the terms exchange failed; the " +
        "rotated key is saved and the exchange will continue: " +
        sanitizeErrorForDisplay(withOwnPathMarked(writeErr)),
    );
    // A supervisor that discards stderr on a run that completes would
    // otherwise have nothing to tell it the setup is half provisioned.
    // Reported on both machine channels at the loss itself.
    reportPersistenceLoss(
      "writing the configuration after the terms exchange did not " +
        "complete; the exchange continued and the rotated key is saved",
      eventStream,
    );
  }
}

/**
 * The run's authentication stage: run the key exchange, set the rotation the
 * terms exchange makes -- the rotated-token save -- wrap the transport in the
 * negotiated AEAD layer, and arm the cross-party abort marker. Runs only on
 * the authenticated path; the unauthenticated one has no acceptance step at
 * all.
 *
 * The rotated-token save and the flag recording it are one synchronous step, so
 * a signal handler reading the lifecycle sees both the pre-save state or both
 * the post-save state, never one of each.
 */
async function authenticateRun(params: {
  build: PreparedTransport;
  run: RunLifecycle;
  mc: MessageConnection;
  auth: AuthPersist;
  role: HandshakeRole;
  log: ReturnType<typeof getLogger>;
  eventStream: EventStreamEmitter | undefined;
  /** Whether the next run can heal this one ({@link beganWithEmptyKeyStore}). */
  nextRunHeals: boolean;
  channel: ProtocolConnectionConfig["channel"];
  /** The online invite or accept's configuration, for the steps it names. */
  onlineSetup: OnlineSetup | undefined;
}): Promise<void> {
  const {
    build,
    run,
    mc,
    auth,
    role,
    log,
    eventStream,
    nextRunHeals,
    channel,
    onlineSetup,
  } = params;
  log.info("authenticating");
  // Discard auth's key store, whose key file path may be whitespace-padded;
  // the writes below go through build.keyStore, the one pre-flight returned.
  const {
    keyStore: _store,
    keyFileWrittenThisRun: _written,
    saveKeyFileExclusively,
    onRotatedSecretStoring,
    previousSharedSecret,
    previousExpires,
    rotationHistory,
    rotationInFlightSince: _marked,
    invitationVerifier,
    ...authParams
  } = auth;
  if (build.keyStore === undefined)
    throw new InternalConsistencyError(
      "an authenticated run was prepared with no key store",
    );
  const keyStore: KeyStore = build.keyStore;
  // Before the key exchange can rotate anything, and only as the responder:
  // the initiator stores first, so only a responder can be left behind by a
  // run that stops partway. A marker an earlier run left stays until a
  // recorded outcome supersedes it. A failed write stops the run here, with
  // the secret unchanged.
  try {
    if (role === "responder" && !beganWithEmptyKeyStore(auth))
      await keyStore.markRotationInFlight(auth.sharedSecret, Date.now());
  } catch (err) {
    throw keyFileWriteFailure("rotation-mark", keyStore, err);
  }
  // Set synchronously before the await, so a signal arriving during the key
  // exchange reads this run's role in the store order.
  run.authStarted = true;
  run.handshakeRole = role;
  // sessionKey (32 bytes, both parties derive the same value) keys the
  // per-direction AEAD encryption set up below, so every PSI frame
  // after this point is opaque on the wire to a file-sync admin and to
  // the webrtc coordination server. nextSecretInputs is what the terms
  // exchange derives the next shared secret from, which it hands the save
  // below to persist to disk. requestEncryption is what this party asks
  // for; applyEncryption is the negotiated OR both parties agree on,
  // gating the EncryptedMessageConnection wrap below.
  //
  // Every channel asks for it. A file-sync admin can read every frame,
  // and the coordination server controls the webrtc signaling it relays,
  // so DTLS alone does not keep content from it; it cannot complete this
  // handshake. See docs/spec/CHANNEL_SECURITY.md.
  const requestEncryption = true;
  // The FIPS variant image's OpenSSL configuration sets fips=yes as the
  // default property, which getFips() reports (docs/notes/fips-provider-
  // surface.md); under it the hello offers approved key-exchange suites only.
  // A capability probe would not do: a FIPS provider build may still carry an
  // unapproved primitive. Elsewhere suite 4 is offered where this process's
  // crypto.subtle passes the ML-KEM-1024 detection.
  const authResult = await authenticateConnection(
    mc,
    authParams,
    role,
    requestEncryption,
    {
      ...(previousSharedSecret !== undefined && {
        previous: {
          sharedSecret: previousSharedSecret,
          ...(previousExpires !== undefined && { expires: previousExpires }),
        },
      }),
      history: rotationHistory ?? [],
      ...(invitationVerifier !== undefined && { invitationVerifier }),
    },
    await detectSupportedVersions({ approvedKexSuitesOnly: getFips() === 1 }),
  ).catch(async (err: unknown) => {
    // A refused host key says nothing about the secret, so a marker stays.
    if (
      isTrustBoundaryFailure(classifyFailure(err)) &&
      !(err instanceof HostKeyRefusedError) &&
      !beganWithEmptyKeyStore(auth)
    )
      await clearRotationInFlightMarker(keyStore, auth.sharedSecret, log);
    throw err;
  });
  const {
    nextSecretInputs,
    sessionKey,
    applyEncryption,
    secretUsed,
    kexSuite,
  } = authResult;
  run.keyExchangeSuite = kexSuite;
  log.info(describeKexSuite(kexSuite));
  const heal = rotationHealWarning(secretUsed);
  if (heal !== undefined) {
    log.warn(heal);
    eventStream?.warning("rotationHeal", heal);
  }
  // Capture the session key for the signed-receipt step (it derives the replay
  // binder from it); only the authenticated path reaches here, so the no-auth
  // path leaves it undefined and runExchange's signing step stays skipped.
  run.sessionKeyForReceipt = sessionKey;
  // The save runs inside the terms exchange at this side's point in the store
  // order: the initiator's before it sends `proceed`, the responder's on
  // reading it. The initiator's store keeps the secret its handshake used as
  // the previous secret, which it drops once the responder's first frame
  // after the terms exchange shows the responder stored too.
  let storedSecret: string | undefined;
  run.rotation = releasableTermsRotation({
    inputs: nextSecretInputs,
    store: (nextSecret) => saveNextSecret(nextSecret),
    partnerMayHoldNextSecret: (mayHold) => {
      run.partnerMayHoldNextSecret = mayHold;
    },
    ...(role === "initiator" && {
      partnerStored: async () => {
        if (storedSecret === undefined) return;
        try {
          await keyStore.dropPreviousSecret(storedSecret);
        } catch (failure) {
          run.previousSecretKept = previousSecretKeptWarning(
            keyStore.kind,
            failure,
          );
          const { store, clause } = keyStoreWriteFailure(keyStore, failure);
          log.warn(
            `could not remove the previous shared secret from ${store}${clause}`,
          );
        }
      },
    }),
  });
  async function saveNextSecret(rotatedSecret: string): Promise<void> {
    // rotationWriteContents stamps `expires` = now + tokenMaxAgeDays days
    // when the operator set a max-age policy, computed here at the
    // moment of rotation rather than at config-parse time. Built before
    // the try/catch below so its input-validation guard (a non-positive
    // or non-integer tokenMaxAgeDays, reachable only by a caller
    // bypassing the config schema) propagates as the UsageError it is
    // (exit 64) rather than being caught and re-wrapped as a
    // "could not be saved" failure.
    const rotatedAt = Date.now();
    const rotatedKeyFile: KeyFile = {
      ...(await rotationWriteContents({
        rotatedSecret,
        tokenMaxAgeDays: auth.tokenMaxAgeDays,
        now: rotatedAt,
        role,
        usedPrevious: secretUsed.local === "previous",
        atRunStart: {
          sharedSecret: auth.sharedSecret,
          expires: auth.expires,
          previousSharedSecret,
          previousExpires,
          rotationHistory,
          invitationVerifier,
        },
      })),
      ...(onRotatedSecretStoring !== undefined && {
        relayRegistrationPendingSince: new Date(rotatedAt).toISOString(),
      }),
    };
    try {
      // The key file's save is synchronous and its continuation a microtask,
      // so no signal can interleave between it and the assignment below: a
      // signal handler reads both pre-save state or both post-save state. Do
      // not insert another await between them. A secrets manager's save
      // awaits the network, so a signal can arrive between the two; the
      // standing it then reads leads to a retry, which the previous secret
      // the initiator keeps heals whether or not the write landed.
      run.rotationStoreBegan = true;
      onRotatedSecretStoring?.(rotatedSecret);
      await keyStore.save(rotatedKeyFile, {
        exclusive: saveKeyFileExclusively === true,
      });
      run.tokenRotated = true;
      storedSecret = rotatedSecret;
    } catch (err) {
      // Marked as stating its own next step, so runProtocol prints no rotation
      // line beneath it. An initiator's failed store aborts before the
      // responder's, so a retry recovers (exit 69). A responder stores after
      // its initiator: exit 69 where that initiator kept the secret this run
      // used and the next run heals, else 77, since a retry cannot reconnect
      // the two. An online invite or accept responder (saved exclusively) has
      // no key file after a failed save, and a re-run bootstrap healing from
      // none is unmeasured, so it takes the 77 path on every channel.
      const responderCannotHeal =
        role === "responder" &&
        !(nextRunHeals && initiatorKeepsSecretRunUsed(channel, secretUsed));
      const failure = keyFileWriteFailure(
        role === "initiator"
          ? "first-store"
          : responderCannotHeal
            ? "responder-store-no-heal"
            : "responder-store",
        keyStore,
        err,
        onlineSetup,
      );
      throw responderCannotHeal
        ? markNoHealSaveFailure(
            withExitCode(failure, AUTHENTICATION_FAILED_EXIT_CODE),
          )
        : failure;
    }
  }

  // Wrap mc in the AEAD decorator and run the PSI exchange through `secure`
  // so every frame is encrypted on the wire. applyEncryption is the
  // transcript-bound OR of both parties' requests and this party requests it
  // on every channel, so a handshake that completes without it is refused
  // rather than run bare.
  //
  // create() derives the two per-direction keys via HKDF and registers
  // no listeners on mc, so a signal arriving before it resolves needs
  // no listener juggling: doCleanup closes mc/conn directly, latches
  // cleaned, and leaves the decorator create() later assigns to
  // `secure` unclosed but harmless (mc is already closed, and the
  // decorator holds only CryptoKey objects). The signalReceived check
  // below mirrors the post-open and post-synchronize guards, bailing
  // before runExchange so the encrypted stream never starts against an
  // already-closed mc.
  if (!applyEncryption) {
    throw new ConnectionError(
      "the key exchange completed without the application-layer encryption " +
        "this side requested",
      "usage",
    );
  }
  run.secure = await EncryptedMessageConnection.create(mc, authResult, role);
  if (run.signalReceived !== undefined) {
    throw new Error(
      `interrupted by ${run.signalReceived} during channel encryption setup`,
    );
  }

  // Arm the authenticated cross-party abort marker now that the session
  // key is in hand (the only path that holds one): derive this party's
  // token -- written into <myId>-abort-<n>.json on a terminal organic fault
  // so a waiting peer fails fast instead of waiting out its full
  // inactivity timeout -- and the peer's, verified against an incoming
  // <peerId>-abort-<n>.json. Placed after the signal guard so an interrupt
  // during setup bails before arming.
  //
  // Armed unconditionally, including retain mode: the fast-fail
  // benefits a waiting peer either way, and the marker doubles as an
  // audit record. A retain-mode fault leaves the marker on disk (the
  // entry-time sweep is delete-mode only), but a retain fault already
  // leaves a non-clean directory, so this adds no incremental cleanup
  // burden.
  //
  // File-sync only, with no webrtc counterpart: the fast-fail it buys
  // is what a live channel already gives for free, since a dying party
  // drops the data channel and the peer learns of it from connection
  // state rather than an absence.
  if (build.fileSync !== undefined) {
    const peerRole = role === "initiator" ? "responder" : "initiator";
    const [selfAbortToken, peerAbortToken] = await Promise.all([
      deriveAbortToken(sessionKey, role),
      deriveAbortToken(sessionKey, peerRole),
    ]);
    build.fileSync.armAbort(selfAbortToken, peerAbortToken);
  }
}

/**
 * How long a run ending on a fault waits to write the abort frame. Closing then
 * waits further, in delete mode, up to the terminal-frame drain timeout for the
 * partner to read the frame, and deletes it after: a partner whose synced
 * folder does not deliver it in that time never sees it unless the run keeps
 * its files (`--retain-files`).
 */
const LOCAL_FAULT_ABORT_WAIT_MS = 10_000;

/**
 * How long the whole abort-marker write may take where a signal starts it; one a
 * fault had already started keeps its own bounds. An arbitrary working value,
 * below the 5 s after which the console sends its second signal to a run that
 * had not begun to send. That signal ends the process at once
 * (docs/spec/SERVER_JOB_SUBPROCESS.md#cancellation-escalation).
 */
const STOPPED_RUN_MARKER_BUDGET_MS = 3_000;

/**
 * How long a run stopped by a signal gives what it still has to save once its
 * exchange completed: the result, what the caller saves after it, then the
 * caller's remote step. Counted from the signal, or from the exchange
 * completing where that came later. Below the console's second signal, as
 * {@link STOPPED_RUN_MARKER_BUDGET_MS} is.
 */
const STOPPED_RUN_SAVE_LIMIT_MS = 3_000;

/** What a stopped or failed run warns of where its partner's run was not
 * told. */
const PARTNER_NOT_TOLD =
  "your partner's run may not know that this run stopped, and can go on " +
  "waiting. Tell your partner to stop that run before either of you runs " +
  "the exchange again.";

/**
 * Tell a waiting partner that this run has ended, unless the exchange completed
 * or this run ended on the partner's abort: the abort marker once the key
 * exchange armed it, else, on a fault, the abort frame once the terms exchange
 * agreed. A signal sends no frame: that is a message of the connection, and
 * waiting for it would hold the run open
 * (docs/spec/CHANNEL_SECURITY.md#authenticated-abort-marker).
 * Best-effort, and it never rejects. A WebRTC run sends nothing: its close tells
 * the partner.
 */
async function tellPartnerRunEnded(params: {
  build: PreparedTransport;
  run: RunLifecycle;
  log: ReturnType<typeof getLogger>;
}): Promise<void> {
  const { build, run, log } = params;
  if (
    build.fileSync === undefined ||
    run.exchangeComplete ||
    run.partnerEndedRun
  )
    return;
  const stopped = run.signalReceived !== undefined;
  if (build.fileSync.abortArmed)
    await build.fileSync
      .writeAbortMarker(stopped ? STOPPED_RUN_MARKER_BUDGET_MS : undefined)
      .catch((err: unknown) =>
        log.debug(
          "could not tell the partner that this run ended:",
          sanitizeErrorForDisplay(err),
        ),
      );
  else if (!stopped && build.transport !== undefined && run.termsAgreed)
    await sendLocalFaultAbort(build.transport, LOCAL_FAULT_ABORT_WAIT_MS);
}

/**
 * Warn the operator of a stopped or failed run that met its partner's run where
 * nothing tells the partner of the end: at once where no abort marker or abort
 * frame is written or being written, else once every such write has failed.
 * Starts the marker write where the run is armed and none was started. The
 * returned call gives a warning still waiting on a write, for a run about to
 * end. The warning is logged once at most.
 */
function tellPartnerOrWarn(params: {
  build: PreparedTransport;
  run: RunLifecycle;
  log: ReturnType<typeof getLogger>;
}): () => void {
  const { build, run, log } = params;
  const { fileSync } = build;
  if (
    fileSync?.peerId === undefined ||
    run.exchangeComplete ||
    run.partnerEndedRun ||
    run.partnerAborted ||
    fileSync.abortFrameWritten
  )
    return () => {};
  let owed = true;
  const warn = (): void => {
    if (owed) log.warn(PARTNER_NOT_TOLD);
    owed = false;
  };
  const writes: Promise<void>[] = [];
  if (fileSync.abortArmed)
    writes.push(fileSync.writeAbortMarker(STOPPED_RUN_MARKER_BUDGET_MS));
  if (fileSync.abortFrameSending !== undefined)
    writes.push(fileSync.abortFrameSending);
  if (writes.length === 0) warn();
  else
    void Promise.any(writes).then(() => {
      owed = false;
    }, warn);
  return warn;
}

/**
 * How far one run got: the flags its stages set as they advance, which the
 * cleanup and the error path both read to decide what to close, what to warn
 * about, and how to classify a failure. Held in one object so a stage that
 * sets a flag and the teardown that reads it are looking at the same value.
 */
interface RunLifecycle {
  /** The transport is open, so cleanup has a connection to close. */
  opened: boolean;
  /** The file-sync poller is running, so cleanup has polling to stop. */
  started: boolean;
  /**
   * The AEAD decorator over the transport, present only when the handshake
   * negotiated encryption. Its close() delegates to the transport's.
   */
  secure: EncryptedMessageConnection | undefined;
  /**
   * The session key from the authenticated key exchange, which the
   * signed-receipt step derives its replay binder from.
   */
  sessionKeyForReceipt: Uint8Array<ArrayBuffer> | undefined;
  /**
   * The suite the key exchange completed on, for the terminal `result` event.
   * Undefined on the unauthenticated path.
   */
  keyExchangeSuite: ImplementedKexSuite | undefined;
  /** Set immediately before the key exchange is awaited. */
  authStarted: boolean;
  /** This side's role in the key exchange, set with {@link authStarted}. */
  handshakeRole: HandshakeRole | undefined;
  /**
   * Set as a responder sends its value at the terms exchange, after which the
   * initiator may store the next secret, and cleared where the initiator's
   * abort shows it stored nothing (`TermsRotation.partnerMayHoldNextSecret`).
   */
  partnerMayHoldNextSecret: boolean;
  /** Set immediately before this side's rotated-token save begins. */
  rotationStoreBegan: boolean;
  /** Set only after this side's own rotated-token save succeeded. */
  tokenRotated: boolean;
  /** The {@link previousSecretKeptWarning} to state once the run completes. */
  previousSecretKept: string | undefined;
  /**
   * The rotation the terms exchange makes, set once the key exchange
   * completes: its inputs and the key-file save it awaits at this side's point
   * in the store order. Undefined on the unauthenticated path. Its inputs are
   * released once the save has run or the exchange has ended without it.
   */
  rotation: ReleasableTermsRotation | undefined;
  /**
   * Set once the terms exchange agreed, so a partner is parked on a frame that
   * an abort frame can stand in for.
   */
  termsAgreed: boolean;
  /**
   * Set once the two-party exchange returned, so a failure in the local
   * output stage that follows writes no cross-party abort marker.
   */
  exchangeComplete: boolean;
  /** Set as the run's failure is found to be the partner's own abort. */
  partnerEndedRun: boolean;
  /** Set as the run's failure is found to be the partner's abort of the key
   * exchange or the terms exchange, so the partner's run is not waiting. */
  partnerAborted: boolean;
  /** Set as the run states what to do about a refused SFTP host key, or ends
   * on a failure that does, so it is stated once. */
  hostKeyStepStated: boolean;
  /**
   * Set once the output stage returned with every local artifact a run owes --
   * the result file, the exchange record, the receipt, and whatever the
   * caller's own post-exchange step writes -- on disk. A run that entered the
   * stage and failed inside it, and one that lost an artifact non-fatally,
   * each wrote some or none of them, so nothing told to the operator about
   * what is on disk keys on the stage being reached.
   */
  outputsWritten: boolean;
  /**
   * Set synchronously at the top of a signal handler, before any await, so an
   * in-flight failure caused by signal-driven cleanup is told apart from an
   * organic one and the exit code is left to the handler.
   */
  signalReceived: NodeJS.Signals | undefined;
  /**
   * A failure from the online setup's configuration step. Non-fatal, so it
   * does not stop the exchange; it is reported on the resolved result instead.
   */
  configWriteError: unknown;
  /**
   * Set as the online setup's configuration step starts. A rotated run that
   * ended before the terms exchange and the checks after it passed never
   * starts it.
   */
  configWriteStarted: boolean;
  /** The completed exchange's result, until all of it is where it goes. */
  undeliveredResult: UndeliveredResult | undefined;
  /** When the exchange completed, on the `performance.now()` clock. */
  completedAt: number | undefined;
}

/**
 * The run's cleanup stage: seal the abort decision, then close every transport
 * layer this run opened, innermost first. Each close is idempotent and its
 * failure is caught, so cleanup runs to completion whether the exchange
 * finished, failed, or was interrupted mid-open.
 *
 * Reads the {@link RunLifecycle} itself rather than a copy of its flags, so an
 * open that completes while an earlier layer's close is still being awaited
 * counts as opened for the layers below it.
 *
 * The three layer closes share one ceiling, `ceilingMs`: they are one
 * obligation, the transport's, and this is the channel-independent point at
 * which a finished run stops waiting on it (see
 * {@link transportTeardownCeilingMs}). Nothing local is inside it -- the
 * result, the record and the receipt are already on disk by the time cleanup
 * runs -- so reaching the ceiling costs the close, never an artifact.
 */
async function closeRunLayers(params: {
  build: PreparedTransport;
  run: RunLifecycle;
  log: ReturnType<typeof getLogger>;
  ceilingMs: number;
}): Promise<TeardownOutcome> {
  const { build, run, log, ceilingMs } = params;
  // Seal the abort decision before the first layer-close drives the real
  // conn.close() cascade (secure.close() -> mc.close() -> conn.close()):
  // on the clean-completion and echo paths no writeAbortMarker()
  // ran, so without this seal conn.close() would wait out its fallback
  // grace and block teardown for the full window. A writeAbortMarker()
  // from tellPartnerRunEnded already pre-empted this. Synchronous
  // and side-effect free, so hoisting it here is safe, and a no-op on the
  // unauthenticated path and on webrtc, neither of which has a marker.
  build.fileSync?.sealAbort();
  if (run.started) log.info("stopping polling");
  if (run.opened) log.info("closing connection");
  // A finished exchange whose last message the partner never confirmed is
  // the one close failure the operator acts on: the partner's run may have
  // ended without it. Any other close failure stays a debug line. The
  // encrypted layer passes the transport's rejection on, so the transport's
  // own close can report the same delivery a second time.
  let unconfirmedReported = false;
  const reportCloseFailure = (label: string, err: unknown): void => {
    if (
      err instanceof FinalFrameUnconfirmedError &&
      run.exchangeComplete &&
      !unconfirmedReported
    ) {
      unconfirmedReported = true;
      const shown = sanitizeErrorForDisplay(err);
      const remedy = failureRemedy(err);
      log.warn(remedy === undefined ? shown : `${shown}\n${remedy}`);
    } else log.debug(label, sanitizeErrorForDisplay(err));
  };
  return closeWithinCeiling(ceilingMs, async () => {
    // When the AEAD decorator was built (encryption negotiated), close it:
    // its close() delegates to mc.close(), detaching the bridge's
    // data/error listeners and closing the underlying FileSyncConnection.
    // `secure` is undefined on the no-auth path, when applyEncryption was
    // negotiated false, and in the window where a signal arrived between
    // authenticateConnection returning and create resolving -- in each case
    // mc.close() below closes the transport directly. All idempotent.
    if (run.secure !== undefined) {
      await run.secure.close().catch((err: unknown) => {
        reportCloseFailure("secure.close() during cleanup:", err);
      });
    }
    // Closing the transport detaches the file-sync bridge's data/error
    // listeners and closes the underlying FileSyncConnection -- stopping
    // the poller, sweeping the responsible files, and ending the client --
    // or, on webrtc, flushes the outbound queue and tears the data channel,
    // peer connection and broker socket down. All idempotent, so this is
    // safe even when open() never ran. Undefined only when the webrtc
    // rendezvous never produced a connection.
    await build.transport?.close().catch((err: unknown) => {
      reportCloseFailure("transport close during cleanup:", err);
    });
    // If an earlier transport failure already terminated the bridge, its
    // close() returns immediately without re-closing fileSync (that earlier
    // close was fire-and-forget, hence unawaited). Close fileSync directly
    // to guarantee the poller is stopped, the responsible files are swept,
    // and the client is ended before doCleanup returns. Idempotent, so in
    // the normal path this is a near no-op after the bridge already closed
    // it.
    await build.fileSync?.close().catch((err: unknown) => {
      log.debug(
        "failed to close connection during cleanup:",
        sanitizeErrorForDisplay(err),
      );
    });
  });
}

/**
 * The end-of-run transport counters, one line each and only when non-zero: the
 * sessions lost and re-established mid-exchange, the dialing retries, and the
 * connection-per-poll boundaries where the session was released, forced closed,
 * held, or skipped. All are this party's own integers, never partner-controlled.
 */
function logTransportCounters(
  client: LocalFSClient | SSH2SFTPClientAdapter | undefined,
  log: ReturnType<typeof getLogger>,
): void {
  // The end-of-run summary at normal verbosity: --event-stream reports the
  // two counts only as one machine metric, and the SFTP adapter's per-drop
  // WARN flags each recovery burst, not the run. Two lines rather than one
  // total because a dial retried until it gave up never connected, and
  // reporting it as a re-establishment would read as a flaky link where the
  // server or directory was never reachable. Both are zero on a clean run.
  const midExchangeLosses = client?.midExchangeReconnectCount ?? 0;
  const connectRetries = client?.connectRetryCount ?? 0;
  if (midExchangeLosses > 0)
    log.info(
      `the connection was lost and re-established ${midExchangeLosses} ` +
        `time${midExchangeLosses === 1 ? "" : "s"} during this exchange`,
    );
  if (connectRetries > 0)
    log.info(
      `connecting was retried ${connectRetries} ` +
        `time${connectRetries === 1 ? "" : "s"} during this exchange ` +
        `(not a lost connection)`,
    );
  // Connection-per-poll's per-cycle outcomes, each its own line on its own
  // count: their inline WARNs are paced or absent, so this is the only
  // place the true totals are stated for an unattended run. Not folded
  // into the reconnect line above: that line counts SESSIONS LOST, these
  // count BOUNDARIES, and the two overlap without either containing the
  // other, so folding any of them in would double-count. See
  // docs/notes/connection-per-poll-sftp.md for the full boundary model.
  // All are 0 outside connection-per-poll, so the guards stay quiet.
  const heldBoundaries = client?.heldBoundaryCount ?? 0;
  const heldStretches = client?.heldBoundaryStretchCount ?? 0;
  const perCycleOutcomes: {
    count: number;
    line: (count: number) => string;
  }[] = [
    {
      count: client?.releasedBoundaryCount ?? 0,
      line: (count) =>
        `the connection-per-poll release closed the SFTP session at ` +
        `${count} idle ${count === 1 ? "boundary" : "boundaries"} during ` +
        `this exchange, each re-dialed at the start of the next poll cycle`,
    },
    {
      count: client?.forcedReleaseCount ?? 0,
      line: (count) =>
        `the connection did not close when released at ${count} idle ` +
        `${count === 1 ? "boundary" : "boundaries"} during this exchange, ` +
        `so it was closed from this side`,
    },
    {
      count: client?.declinedReleaseCount ?? 0,
      line: (count) =>
        `the connection-per-poll release did not close the session at ` +
        `${count} idle ${count === 1 ? "boundary" : "boundaries"} during ` +
        `this exchange (not a dropped session): another step on this ` +
        `connection did not finish in the time the release waits, so ` +
        `the session stayed live across ` +
        `${count === 1 ? "that idle gap" : "those idle gaps"}`,
    },
    {
      count: client?.declinedCycleRedialCount ?? 0,
      line: (count) =>
        `the connection-per-poll re-dial skipped ${count} poll ` +
        `${count === 1 ? "cycle" : "cycles"} during this exchange (not a ` +
        `dropped session): another step on this connection did not finish ` +
        `in the time the re-dial waits, so ` +
        `${count === 1 ? "that cycle" : "those cycles"} had no session`,
    },
    {
      // The stretch sub-count tells one operation holding twenty
      // boundaries apart from twenty operations each holding one -- a mode
      // that has stopped delivering per-cycle sessions vs. one that is
      // working -- so it is stated only when it says something the
      // boundary count does not.
      count: heldBoundaries,
      line: (count) => {
        const summary =
          `the connection-per-poll release held the SFTP session at ` +
          `${count} idle ${count === 1 ? "boundary" : "boundaries"} during ` +
          `this exchange (not a dropped session): an operation this side ` +
          `had issued was still unsettled, so the session stayed live ` +
          `across ${count === 1 ? "that idle gap" : "those idle gaps"}`;
        return heldStretches < count
          ? `${summary}, in ${heldStretches} unbroken ` +
              `${heldStretches === 1 ? "stretch" : "stretches"}`
          : summary;
      },
    },
  ];
  for (const { count, line } of perCycleOutcomes)
    if (count > 0) log.info(line(count));
}

/**
 * What an online `alcove invite` or `alcove accept` passes {@link runProtocol}:
 * the configuration it writes or keeps, and the step that writes it.
 */
export interface OnlineSetup extends OnlineSetupConfiguration {
  /**
   * Writes the configuration, or refreshes the one kept. Called at most once,
   * after the terms exchange and the checks after it have passed, so after the
   * rotated key is saved, and before any linkage key or payload row moves: an
   * exchange that fails later still leaves both on disk. A run that ends before
   * then, or that a signal reached first, never calls it (protocol.test.ts,
   * "the configuration step runs after the terms exchange, not at the key-file
   * save"). A returned promise settles before the exchange continues.
   *
   * A failure does not stop the exchange: it is logged at error level, reported
   * as a persistence loss (`warning` event and `PERSISTENCE_LOSS_EXIT_CODE`),
   * and returned on {@link RunProtocolResult.configWriteError}.
   */
  readonly writeConfig: () => void | Promise<void>;
  /** Where an acceptance keeping a configuration took the pinned host key, for
   * the step a changed key gets. */
  readonly keptHostKeyPin?: KeptHostKeyPin;
}

/**
 * The one argument {@link runProtocol} takes. Every field it needs is named
 * here rather than passed by position, so a caller supplying only some of the
 * optional inputs states which ones it means.
 */
export interface RunProtocolOptions {
  /** The transport this exchange runs over. */
  connection: ProtocolConnectionConfig;
  /**
   * The shared secret and its key store, or `null` to run unauthenticated, for
   * a caller such as zero-setup that accepts transport-layer security only.
   * There is no `undefined` state: every caller states which it means. A key
   * file's path is checked before any credential is presented
   * (`preflightKeyFilePath`), and `sharedSecret` by
   * {@link authenticateConnection} once the connection is open.
   */
  auth: AuthPersist | null;
  /** This party's standardized dataset and the terms it was prepared under. */
  prepared: PreparedExchange;
  /**
   * Where to write the result CSV; `undefined` writes it to stdout. There is
   * no omitted state: every caller states which it means.
   */
  output: string | undefined;
  /**
   * The field delimiter this party's result CSV is written with -- the one its
   * input was read by. Omit it to write commas.
   */
  csvDelimiter?: string;
  /** The `-v` count, forwarded to the transport's own diagnostics. */
  verbosity: number;
  /** The name of the logger this run's diagnostics are written through. */
  loggerName: string;
  /**
   * The `--log-file` path this run's diagnostics were redirected to (the value
   * the caller handed `configureLogging`), or `undefined` when they go to
   * stderr. The PSI progress display draws its live line only where it is
   * unset, and the run looks in it for an earlier run that did not finish.
   */
  logFile?: string;
  /**
   * Whether to write the self-attested exchange record and its private
   * verification keys in the run's folder, before the results
   * ({@link writeExchangeRecord}); omit to skip recording. A record that could
   * not be produced never fails the exchange: it is reported as a `warning`
   * event and `PERSISTENCE_LOSS_EXIT_CODE`, so an unattended run is neither
   * treated as a clean success nor retried as a transport failure. A run
   * logs that it is about to send its payload, and with a record to write
   * answers that line once the record is written or nothing was sent
   * (unfinishedRun.ts).
   */
  writeRecord?: boolean;
  /**
   * This party's zero-setup `--save` intent, for the exchange's in-band
   * bootstrap ({@link runExchange}). Meaningful only with `auth: null`: the
   * zero-setup command passes a boolean, and its
   * {@link FileSyncRuntimeOptions.onOutputComplete} hook reads
   * {@link OutputCompleteContext.bootstrap} to save the configuration and key.
   * Omit it on every authenticated path.
   */
  saveIntent?: boolean;
  /**
   * The online invite or accept's configuration and the step that writes it
   * ({@link OnlineSetup.writeConfig}). Omit it from every other caller; with
   * `auth: null` it is refused up front, since an unauthenticated exchange has
   * no acceptance step. How the run ends decides the step it states for what
   * the setup saved ({@link keyFileStateStep}). A run whose configuration was
   * not written stops where it would record a `payload.receive` fill, before
   * any data moves.
   */
  onlineSetup?: OnlineSetup;
  /**
   * The file-sync entry-sweep controls, which no configuration can hold, the
   * machine-interface stream, and the caller's hooks. Omit it for no sweep;
   * the sweep controls do nothing over WebRTC.
   */
  fileSyncRuntime?: FileSyncRuntimeOptions;
  /**
   * The signed-receipt inputs: this party's signer and the file it was read
   * from, the partner's pinned fingerprint where there is one, and the
   * configuration a first contact's pin is written into. Omit or pass `null`
   * to skip signing. Refused up front with `auth: null`, since only the
   * authenticated path has the session key the receipt binder needs. Without
   * `writeRecord` it is permitted and warned about
   * ({@link SIGNING_WITHOUT_RECORD_WARNING}).
   */
  signing?: SigningPersist | null;
  /**
   * The signing identity files this party has, whether or not this run signs,
   * for the warning about one in a shared folder. Omit it on a run with no
   * configuration.
   */
  ownSigningIdentityFiles?: OwnSigningIdentityFiles;
  /**
   * Records the `payload.receive` a run fills from the partner's declared
   * send set, where the terms leave it unset (`onPayloadReceiveFilled` in
   * `@alcove/exchange`): the caller writes it into the configuration the run
   * governs. Called at the terms exchange, before any key or payload moves; a
   * throw stops the run. Omit it on a run with no configuration to record
   * into, which then accepts whatever the partner sends.
   */
  recordPayloadReceiveFill?: (columns: string[]) => void | Promise<void>;
  /**
   * Reports the fill once `recordPayloadReceiveFill` has recorded it, in
   * place of the info-level {@link payloadReceiveFilledNotice} logged when
   * this is omitted.
   */
  payloadReceiveFillNotice?: (columns: string[]) => void;
  /**
   * Asks whether to take the payload columns the partner's terms declare it
   * sends, on a run holding no list of the columns it receives
   * (`onPayloadReceiveFill` in `@alcove/exchange`): accepting takes them, and
   * `recordPayloadReceiveFill` then records them; a decline ends the run on
   * its refusal. Called before any key or payload moves. Omit it on an
   * unattended run, which takes them without asking.
   */
  onPayloadReceiveFill?: (
    columns: string[],
  ) => Promise<PayloadReceiveFillAnswer>;
  /**
   * Settles partner terms that differ from this party's at the terms
   * exchange (`onTermsChange` in `@alcove/exchange`): resolving takes them on and
   * continues the run, a throw refuses. Called before any key or payload
   * moves. Omit it on a run with no configuration to record into, which then
   * refuses every difference.
   */
  onTermsChange?: (change: TermsChange) => Promise<void>;
  /** What words the step after a partner's refusal over columns this run does
   * not send. Omit it on a run that read no configuration. */
  unsentColumnsContext?: UnsentColumnsContext;
  /**
   * Whether a caller's own {@link preflightRun} call already emitted
   * {@link SIGNING_WITHOUT_RECORD_WARNING} for this run
   * ({@link PreflightRunResult.signingWithoutRecordWarned}), so
   * `runProtocol`'s own pass does not repeat it. Omit when the caller did not
   * run `preflightRun`.
   */
  signingWithoutRecordWarned?: boolean;
  /**
   * Whether the caller already emitted {@link undeclaredColumnsNotice} for
   * this run, through {@link preflightRun}
   * ({@link PreflightRunResult.undeclaredColumnsWarned}) or its own
   * {@link warnUndeclaredColumns} call, so `runProtocol`'s own pass does not
   * repeat it. Omit when the caller did neither.
   */
  undeclaredColumnsWarned?: boolean;
  /**
   * Whether a caller's own {@link preflightRun} call already reported how this
   * run reads its input ({@link PreflightRunResult.inputReadingReported}), so
   * `runProtocol`'s own pass does not repeat it. Omit when the caller did not
   * run `preflightRun`.
   */
  inputReadingReported?: boolean;
  /**
   * Whether the caller already ran {@link reportRunMemory} for this run,
   * through {@link preflightRun}
   * ({@link PreflightRunResult.memoryBudgetReported}) or its own call, so
   * `runProtocol`'s own pass does not repeat it. Omit when the caller did
   * neither.
   */
  memoryBudgetReported?: boolean;
  /**
   * Writes the line a completed run ends with ({@link describeExchangeOutcome}):
   * a command passes its unfiltered writer so the line reaches the operator at
   * every `--log-level` but `silent`. Omit it to log the line at info level.
   */
  writeOutcomeLine?: (line: string) => void;
  /**
   * Which flag bounds this run's wait for the partner, named in the remedy a
   * no-show failure is shown with ({@link markRemedyContext}). Omit it for a run
   * bounded by `--peer-timeout`.
   */
  arrivalWait?: ArrivalWait;
  /** What ends an `online-invitation` wait, named in the same remedy. */
  invitationWaitEnd?: InvitationWaitEnd;
  /**
   * Called once, on a webrtc connection, when the coordination server first
   * accepts this party's registration; never on the file-sync channels. An
   * online invite prints its invitation here.
   */
  onSignalingRegistered?: () => void;
}

/**
 * Runs the PSI protocol over an SFTP, file-drop, or WebRTC connection and
 * writes the results. What each input does is on its
 * {@link RunProtocolOptions} field. Resolves once the output stage has run, or
 * as `interrupted` where a signal stopped the run
 * ({@link RunProtocolResult.outcome}), and rejects with the run's failure.
 */
export async function runProtocol(
  options: RunProtocolOptions,
): Promise<RunProtocolResult> {
  const {
    connection,
    auth,
    prepared,
    output,
    csvDelimiter,
    verbosity,
    loggerName,
    logFile,
    writeRecord = false,
    saveIntent,
    onlineSetup,
    fileSyncRuntime = {},
    signing = null,
    ownSigningIdentityFiles,
    recordPayloadReceiveFill,
    payloadReceiveFillNotice,
    onPayloadReceiveFill,
    onTermsChange,
    unsentColumnsContext,
    signingWithoutRecordWarned = false,
    undeclaredColumnsWarned = false,
    inputReadingReported = false,
    memoryBudgetReported = false,
    arrivalWait = "exchange",
    invitationWaitEnd,
    onSignalingRegistered,
  } = options;
  const log = getLogger(loggerName);
  const writeOutcomeLine =
    options.writeOutcomeLine ?? ((line: string) => log.info(line));

  // The opt-in machine-interface emitter (fd-3 NDJSON), constructed only under
  // --event-stream; undefined otherwise, so no line is ever written to fd 3
  // and `emit` below is a no-op. Fails closed and loud FIRST, before any
  // other exchange work: if the flag was given but fd 3 is not wired, this
  // throws a UsageError (exit 64) here rather than dropping events or
  // crashing on the first write. A caller that opened the stream itself
  // passes the emitter instead, having taken the same preflight at its own
  // construction (openEventStream).
  const eventStream =
    typeof fileSyncRuntime.eventStream === "object"
      ? fileSyncRuntime.eventStream
      : openEventStream(fileSyncRuntime.eventStream);

  // Best-effort: a failure to probe the runtime warns and is swallowed, never
  // aborting the exchange.
  logRuntimeEnv(log);
  const emit = emitTo(eventStream);
  // The lifecycle phase a terminal event is classified against, advancing with
  // the run: everything through the handshake is "prepare", the PSI exchange
  // is "run", and local result/record generation after is "output". One
  // terminal event fires per run, from exactly one of the two catch
  // boundaries below.
  let terminalPhase: ErrorPhase = "prepare";

  // What the preparation stage builds, held in one object rather than five
  // hoisted bindings so that stage can fill it in place: a throw partway
  // through still leaves the terminal metrics event the client's counters, and
  // the cleanup below closes whatever was constructed. Each field stays
  // undefined until its stage assigns it, and the webrtc channel has no client
  // or file-sync connection to assign at all.
  const build: PreparedTransport = {};
  const settingOptions =
    auth === null || onlineSetup?.kept === false
      ? FILE_HANDLING_OPTIONS
      : fileSyncRuntime.settingOptions;

  const stageTimer = createStageTimer(emit);

  // The PSI phase's progress display: a live line on the terminal while one
  // crypto operation runs, and one logged line per operation that completes.
  // The same live line states, before that phase, that the partner is online.
  // Closed by doCleanup -- an interrupt included -- so no half-drawn line is
  // left on the terminal the run's last message goes to.
  const psiProgress = createPsiProgressDisplay({
    statusLine: terminalPsiStatusLine({ verbosity, logFile }),
    clearBeforeLogLine: runBeforeEachLogLine,
    milestone: (line) => log.info(line),
    onOwnProgress: (shown) => emit((e) => e.ownProgress(shown)),
  });

  // The one operational-counter summary, emitted immediately before each
  // terminal event so the terminal event stays last on the stream. recordsProcessed
  // is this party's own input row count; the retry/reconnect counts are read from
  // the transport client's existing loops -- all this party's own integers, never
  // partner-controlled. A `--log-file` that lost lines is reported beside it,
  // for the same reason: the terminal event must stay last.
  const emitMetrics = (): void =>
    emitRunMetrics(eventStream, prepared.rowCount, build.client);
  // The prepare block. Its throw sites -- channel/caller-contract guards, the
  // shared-secret readiness check, the key-file-path preflight, and
  // client/connection/bridge construction -- all run before the main try
  // below; this catch and the main try's catch are the two disjoint
  // terminal-error-emission sites (phase "prepare" here), so exactly one
  // terminal event fires per run. A run preflightRun refuses emits from there
  // and never reaches this function.
  try {
    await prepareTransport(build, {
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
      hasEventStream: eventStream !== undefined,
    });
  } catch (err) {
    emitMetrics();
    emit((e) => e.error(err, "prepare"));
    throw err;
  }

  // SIGINT/SIGTERM handlers and the finally block share this closure so that
  // stop/cleanup/close run at most once, guarded by `cleaned`. Signal
  // handlers deregister only after cleanup completes, so a signal arriving
  // mid-cleanup still hits a handler (which returns via the guard and calls
  // process.exit) rather than Node's default immediate termination. All
  // three are function declarations so they can reference each other freely.
  //
  // No conn.on("error", ...) listener is installed at this layer: synchronous
  // transport failures (open/synchronize) throw directly, and asynchronous
  // poll() errors are observed by the permanent data/error listeners the
  // fromEventConnection bridge attaches for the connection's whole lifetime,
  // appearing at the protocol layer's awaited receive() calls.
  let cleaned = false;
  const run: RunLifecycle = {
    opened: false,
    started: false,
    secure: undefined,
    sessionKeyForReceipt: undefined,
    keyExchangeSuite: undefined,
    authStarted: false,
    termsAgreed: false,
    handshakeRole: undefined,
    partnerMayHoldNextSecret: false,
    rotationStoreBegan: false,
    tokenRotated: false,
    previousSecretKept: undefined,
    rotation: undefined,
    exchangeComplete: false,
    partnerEndedRun: false,
    partnerAborted: false,
    hostKeyStepStated: false,
    outputsWritten: false,
    signalReceived: undefined,
    configWriteError: undefined,
    configWriteStarted: false,
    undeliveredResult: undefined,
    completedAt: undefined,
  };
  // Resolved once the run has emitted its result event, or has failed.
  let outcomeSettled: () => void = () => {};
  const outcomeStated = new Promise<void>((resolve) => {
    outcomeSettled = resolve;
  });
  // Aborted where a stopped run reaches its limit before the remote step ends.
  const followUpGivenUp = new AbortController();
  let followUpUnfinished = false;
  // Cancels work still in flight when a signal arrives, which doCleanup
  // cannot reach: it closes what the run already holds, and a webrtc
  // rendezvous holds its broker socket and half-negotiated peer connection
  // inside the dial until that dial settles. Without this, an interrupt
  // would leave both standing for the rest of the rendezvous budget.
  // Aborted only from a signal handler; ordinary teardown is doCleanup's own
  // closes.
  const interrupted = new AbortController();
  async function doCleanup() {
    if (cleaned) return;
    cleaned = true;
    psiProgress.close();
    // The handlers come off in the finally: the guard above makes cleanup
    // single-entry, so a close that throws past its own per-layer catch would
    // otherwise leave a finished run's SIGINT and SIGTERM handlers installed
    // with nothing left to remove them, and they accumulate where a caller
    // drives runProtocol in-process.
    try {
      // Started and not awaited: the close first ends the run's waits, so no
      // further message starts, and then waits for the marker write itself.
      if (run.signalReceived !== undefined)
        void tellPartnerRunEnded({ build, run, log });
      const teardown = await closeRunLayers({
        build,
        run,
        log,
        ceilingMs: transportTeardownCeilingMs(
          connection.channel,
          build.fileSync?.lastFileWaitExtensionMs(),
        ),
      });
      // The one bounded obligation reached its bound. Cleanup runs after the
      // terminal event, so this goes to the operator log alone -- at error
      // level, the one level an unattended run is certain to keep -- and never
      // to the machine-interface stream, which a consumer may stop reading at
      // the terminal event. It changes no exit code: the teardown is
      // housekeeping, and a supervisor that saw the status move would retry a
      // run that already disclosed.
      if (!teardown.finished)
        log.error(
          teardownCeilingNotice(teardown, {
            channel: connection.channel,
            retainFiles:
              connection.channel !== "webrtc" &&
              connection.options?.retainFiles === true,
            outputsWritten: run.outputsWritten,
          }),
        );
      // Read once every layer is closed, so a refusal at any moment of the run
      // is stated, and once.
      const refusedHostKey = build.fileSync?.hostKeyRefusal;
      if (refusedHostKey !== undefined && !run.hostKeyStepStated) {
        run.hostKeyStepStated = true;
        log.warn(hostKeyRefusedWarning(refusedHostKey));
      }
      logTransportCounters(build.client, log);
    } finally {
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
      // Undo our own contribution to the max-listeners threshold rather than
      // decrementing from whatever it is now: if another module (or a
      // parallel runProtocol) mutated the threshold in between, decrementing
      // from the current value would walk the baseline off by +/-2 each
      // cleanup cycle. Restoring the captured value verbatim leaves any
      // external adjustment intact and undoes only our own +2.
      if (maxListenersIncremented) process.setMaxListeners(prevMaxListeners);
    }
  }
  // SIGINT and SIGTERM share one helper, stating the key-file state through
  // the builder the catch block's failure path uses.
  function logKeyFileStateOnInterrupt(): void {
    const step = keyFileStateStep(
      {
        standing: rotationStanding(run),
        onlineSetup: onlineSetupState(run, build.keyStore, onlineSetup),
        keyStoreKind: auth?.keyStore.kind ?? "file",
      },
      { kind: "interrupted", exchangeComplete: run.exchangeComplete },
    );
    if (step !== undefined) log.warn(step);
    warnOfKeyFilesLeftReadable();
  }
  // Set by the first signal, or as the run fails: the warning that the partner
  // may not know that this run ended, which may still wait on a write when the
  // run ends.
  let warnOfUntoldPartner: (() => void) | undefined;
  // Every way a signal ends the process. All of it is synchronous, so no write
  // this run has open can place its file between the message and the exit. The
  // message comes first: the result's folder may not respond.
  function endStoppedProcess(exitCode: number): void {
    if (run.undeliveredResult !== undefined)
      log.error(undeliveredResultNotice(run.undeliveredResult));
    warnOfUntoldPartner?.();
    const tempFiles = removeOpenTempFiles();
    for (const { path: tempFile, outcome } of tempFiles)
      if (outcome !== "removed")
        log.error(leftoverTempFileNotice(path.resolve(tempFile)));
    // The remote step can be inside a name lookup the system does not answer.
    // On Windows the exit waits for it, since ending at once loses exitCode.
    const lookupOpen = followUpUnfinished && process.platform !== "win32";
    endProcess(exitCode, tempFiles.length > 0 || lookupOpen);
  }
  const sends = sendLog(
    writeRecord ? exchangeLogId(build.keyStore, connection) : undefined,
    (line) => logToDisk(log, loggerName, line),
  );
  const endOnSecondSigint = () => endStoppedProcess(INTERRUPTED_EXIT_CODE);
  const endOnSecondSigterm = () => endStoppedProcess(TERMINATED_EXIT_CODE);
  const psiWorkerExitWait: PsiWorkerExitWaitOptions = {
    announce: (line) => log.info(line),
    exitAtOnce: (signal) =>
      signal === "SIGINT" ? endOnSecondSigint() : endOnSecondSigterm(),
  };
  // The interrupted run's own cleanup, announced only when it is slow: a
  // file-channel close removes this run's files from the exchange folder, and
  // a hung mount or server can hold it to the teardown ceiling.
  async function cleanUpAfterInterrupt(): Promise<void> {
    if (connection.channel === "webrtc") return doCleanup();
    const notice = teardownWaitNotice(
      transportTeardownCeilingMs(
        connection.channel,
        build.fileSync?.lastFileWaitExtensionMs(),
      ),
      connection.options?.retainFiles === true,
    );
    const timer = setTimeout(
      () => log.info(notice),
      TEARDOWN_WAIT_NOTICE_DELAY_MS,
    );
    try {
      await doCleanup();
    } finally {
      clearTimeout(timer);
    }
  }
  // The try/catch/finally ensures process.exit always runs, and that a
  // rejection from the cleanup never appears as an unhandled promise
  // rejection, which process.on("SIGINT") would otherwise silently discard.
  async function onSignal(
    signal: "SIGINT" | "SIGTERM",
    exitCode: number,
    cleanup: () => Promise<void>,
  ): Promise<void> {
    if (run.signalReceived !== undefined) {
      // endOnSecondSigint or endOnSecondSigterm, called after this, exits.
      psiProgress.close();
      log.info(`caught ${signal}, stopping`);
      return;
    }
    // Must be set synchronously, before the first await, so the runProtocol
    // catch block sees it as soon as the cleanup-induced failure propagates.
    run.signalReceived = signal;
    const signalledAt = performance.now();
    // This handler ends the process, at exitCode below. The catch returns
    // normally on a signal, so the command promise settles while the teardown
    // here is still running, and nothing else may exit on that settlement.
    noteSignalOwnsExit();
    // From here to the exit, past the cleanup that removes the handlers this
    // runs in: a signal with no handler would end the process by itself, with
    // a result file still open.
    process.on("SIGINT", endOnSecondSigint);
    process.on("SIGTERM", endOnSecondSigterm);
    // Synchronous too, and before the cleanup it cannot substitute for: an
    // in-flight rendezvous tears itself down on this rather than on doCleanup.
    interrupted.abort();
    // Before the first line of the interrupt: the live progress line holds the
    // cursor mid-row, so dropping it here is what puts the lines below on rows
    // of their own. doCleanup closes it again, idempotently.
    psiProgress.close();
    // Ahead of the wait on the close, which a stalled connection can hold for
    // minutes. The console waits longer only on this event, so a run with no
    // event stream does not put off its second signal.
    if (sends.recordPending() !== undefined)
      emit((e) => {
        e.finishingRecord();
        putOffSecondSignal();
      });
    try {
      log.info(`caught ${signal}, stopping`);
      offerExitAtOnceWhilePsiWorkersStop(psiWorkerExitWait);
      logKeyFileStateOnInterrupt();
      // Before the cleanup, whose close can wait on the partner long enough for
      // a second signal to end the process.
      warnOfUntoldPartner ??= tellPartnerOrWarn({ build, run, log });
      await cleanup();
    } catch (cleanupErr: unknown) {
      log.debug(
        `${signal === "SIGINT" ? "onSigint" : "onSigterm"} cleanup threw:`,
        sanitizeErrorForDisplay(cleanupErr),
      );
    } finally {
      // Exiting while the PSI worker is inside a native call waits for the call
      // to return. This stops the worker first: at its next chunk on the native
      // addon, at once on WebAssembly.
      await stopPsiWorkersBeforeExit(psiWorkerExitWait);
      // The cleanup ended the run's sends and its waits on the partner, so a
      // run that began to send is now building its record or writing it.
      const record = sends.recordPending();
      if (record !== undefined)
        await waitForRecord(record, {
          announce: psiWorkerExitWait.announce,
          noticeDelayMs: TEARDOWN_WAIT_NOTICE_DELAY_MS,
        });
      if (run.completedAt !== undefined) {
        const endsAt =
          Math.max(signalledAt, run.completedAt) + STOPPED_RUN_SAVE_LIMIT_MS;
        await settleWithinCeiling(
          Math.max(0, endsAt - performance.now()),
          () => outcomeStated,
        );
        followUpGivenUp.abort();
        // One turn, in which the run reports a remote step given up and states
        // its outcome.
        await nextTurn();
      }
      try {
        endStoppedProcess(exitCode);
      } finally {
        // Reached only where a test stands in for the exit.
        process.off("SIGINT", endOnSecondSigint);
        process.off("SIGTERM", endOnSecondSigterm);
      }
    }
  }
  // 128 + the signal number (130, 143): the conventional exit codes for a
  // process ended by that signal, distinct from a clean exit (0) or an error.
  function onSigint(): Promise<void> {
    return onSignal("SIGINT", INTERRUPTED_EXIT_CODE, cleanUpAfterInterrupt);
  }
  function onSigterm(): Promise<void> {
    return onSignal("SIGTERM", TERMINATED_EXIT_CODE, doCleanup);
  }

  // Each runProtocol call adds two process-level listeners (SIGINT +
  // SIGTERM). Increment the max-listener threshold for this call's
  // duration so concurrent invocations (e.g. two-party integration tests)
  // do not trigger MaxListenersExceededWarning; doCleanup restores the
  // captured baseline so a concurrent module adjusting the threshold
  // separately is not disturbed. 0 means "unlimited"; left unchanged then.
  const prevMaxListeners = process.getMaxListeners();
  const maxListenersIncremented = prevMaxListeners !== 0;
  if (maxListenersIncremented) process.setMaxListeners(prevMaxListeners + 2);
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);

  const nextRunHeals = !beganWithEmptyKeyStore(auth);
  try {
    const role = await openRunTransport({
      build,
      run,
      connection,
      selectVersionsAtRendezvous: auth === null,
      interrupted,
      log,
      emit,
      onSignalingRegistered,
      psiProgress,
    });

    // Set by the prepare block on the file-sync channels and by the rendezvous
    // above on webrtc; either way the exchange has a transport to run over.
    if (build.transport === undefined)
      throw new InternalConsistencyError(
        "no transport was established for this exchange",
      );
    const mc = build.transport;

    if (auth) {
      await authenticateRun({
        build,
        run,
        mc,
        auth,
        role,
        log,
        eventStream,
        nextRunHeals,
        channel: connection.channel,
        onlineSetup,
      });
    }

    // Select the PSI crypto backend: the CLI runs under Node, so it prefers the
    // native addon and falls back to WASM when no prebuild ships for this
    // platform.
    const { library: psiLibrary, backend: psiBackend } =
      await loadCliPsiBackend({
        onNativeUnavailable: ({ error }) => {
          if (error) {
            // A prebuild for this platform is there and did not load: a missing
            // library, a policy that blocks it, or a libc older than it needs.
            // The ordinary "no prebuild ships for this platform" case stays at
            // debug, since nothing is broken there.
            const notice = slowerMatchingNotice(error);
            log.info(
              redactAndSanitizeForDisplay(notice, {
                maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
              }),
            );
            emit((e) => e.warning("slowerMatching", notice));
          } else {
            log.debug(
              "native PSI addon unavailable (no prebuild for this platform), using WASM",
            );
          }
        },
      });
    log.debug(`PSI crypto backend: ${psiBackend}`);

    const outcome = await runExchangeStage({
      build,
      run,
      mc,
      role,
      channel: connection.channel,
      prepared,
      psiLibrary,
      psiBackend,
      verbosity,
      saveIntent,
      signing,
      recordPayloadReceiveFill:
        recordPayloadReceiveFill === undefined
          ? undefined
          : (columns) => {
              const setup = onlineSetupState(run, build.keyStore, onlineSetup);
              if (
                setup?.state === "configuration-not-written" ||
                setup?.state === "configuration-appeared-late"
              )
                throw payloadColumnsNotRecorded(
                  messageWithOperatorText`${operatorSuppliedText(setup.configPath)} was not written`,
                );
              return recordPayloadReceiveFill(columns);
            },
      payloadReceiveFillNotice,
      onPayloadReceiveFill,
      onTermsChange,
      termsWording: auth === null ? "quick-exchange" : "names-and-values",
      onTermsExchanged:
        auth && onlineSetup !== undefined
          ? () =>
              runConfigWrite({
                writeConfig: onlineSetup.writeConfig,
                run,
                log,
                eventStream,
              })
          : undefined,
      sends,
      writeRecord,
      stageTimer,
      psiProgress,
      onRunPhase: () => {
        terminalPhase = "run";
      },
      log,
      emit,
    });

    // The two-party exchange is complete: runExchange has returned, so this
    // side has received everything and already sent the peer its terminal
    // payload (durable before runExchange resolved). Mark it so the
    // gate in tellPartnerRunEnded excludes a failure in the purely-local
    // output stage below: a fault there must not write a cross-party
    // abort marker telling a peer whose exchange succeeded to fail fast --
    // at worst an exit-76 PeerAbortError while its results sit readable on
    // disk. (sealAbort does not help here: it resolves the decision for
    // close(), but writeAbortMarker writes regardless, and the gate keys
    // on abortArmed, still true.)
    run.exchangeComplete = true;
    run.completedAt = performance.now();
    // The last PSI stage completed when runExchange returned; emit its duration
    // before the terminal event. The output stage below is local I/O, not a named
    // protocol stage, so it is not timed here.
    stageTimer.close();
    // From here on any failure is a purely-local "output"-stage fault (result CSV
    // or audit record), never a run fault: the exchange already succeeded and the
    // operator must not re-run it, so the catch classifies it as "output".
    terminalPhase = "output";

    const { bootstrap, entityClusters, matching } = outcome;
    if (outcome.associationTable !== undefined)
      run.undeliveredResult = {
        destination: output === undefined ? "stdout" : "folder",
        unsavedSetup:
          saveIntent !== true
            ? undefined
            : bootstrap?.sharedSecret === undefined
              ? "configuration"
              : "configuration-and-key",
      };
    const delivered = await writeExchangeOutputs({
      outcome,
      prepared,
      output,
      csvDelimiter,
      writeRecord,
      signing,
      loggerName,
      log,
      eventStream,
      onRecordSettled: (written) =>
        written ? sends.recordWritten() : sends.recordSettled(),
      onResultDelivered: () => {
        run.undeliveredResult = undefined;
      },
      onOutputComplete: fileSyncRuntime.onOutputComplete,
      onRemoteFollowUp: async () => {
        followUpUnfinished = fileSyncRuntime.onRemoteFollowUp !== undefined;
        await fileSyncRuntime.onRemoteFollowUp?.(followUpGivenUp.signal);
        followUpUnfinished = followUpGivenUp.signal.aborted;
      },
    });
    run.outputsWritten = delivered.everyArtifactOnDisk;
    if (run.signalReceived === undefined)
      fileSyncRuntime.onExchangeSucceeded?.(delivered.result);
    const kept = run.previousSecretKept;
    if (kept !== undefined) {
      log.warn(kept);
      emit((e) => e.warning("previousSecretKept", kept));
    }
    const foundColumns = foundColumnsWithNoMatchNotice(
      prepared,
      delivered.result,
    );
    if (foundColumns !== undefined)
      emit((e) => e.warning("foundColumnsWithNoMatch", foundColumns));

    // configWriteError is set only when the configuration step failed but
    // the exchange above still succeeded (a step failure followed by an
    // exchange failure rethrows from the catch below instead).
    //
    // The single success terminal event: the exchange completed and the
    // local output stage finished, so exactly one terminal event has now
    // fired. resultWritten is false for a helper whose agreed terms give
    // it no output table and for a count-only exchange, true when a
    // result CSV was produced. The count rides the same event so the two
    // resultWritten:false outcomes stay distinguishable to a supervisor
    // reading only fd 3, and it states the same trust posture (partner-
    // vs. self-reported) the human line does. What the agreed deduplicate
    // pair resolved to rides it for the same reason: the line stating it
    // is an info line, unread on fd 3 alone or at a quieter log level. The
    // entity-cluster summary the output stage logged above, and the key-exchange
    // suite the authentication stage logged, are on it on that same footing.
    // The metrics summary precedes it so the terminal event stays last.
    //
    // Both are emitted before cleanup: every local artifact the run owes was
    // written above, or its loss reported there, so the outcome is decided,
    // and a consumer of this stream learns it without waiting on a close that
    // may run to its ceiling. The transport is torn down after, and what that
    // costs goes to the operator log alone.
    emitMetrics();
    const { result } = delivered;
    emit((e) =>
      e.result(
        matching,
        result.kind === "count"
          ? {
              intersectionCount: result.intersectionCount,
              reportedByPartner: result.reportedByPartner,
            }
          : undefined,
        entityClusters,
        result.kind === "file" || result.kind === "stdout"
          ? {
              matchedRows: result.matchedRows,
              ...(result.kind === "file" && { resultPath: result.path }),
            }
          : undefined,
        run.keyExchangeSuite,
      ),
    );
    outcomeSettled();
    // A close that throws past its own per-layer catch is logged at debug, as
    // the failure path below does with it: the run's result, record and
    // receipt are on disk and its outcome is already on the stream, so a
    // teardown fault must not become the run's own. The finally below
    // re-enters doCleanup and returns at its guard.
    try {
      await doCleanup();
    } catch (cleanupErr: unknown) {
      log.debug(
        "cleanup threw after the run completed:",
        sanitizeErrorForDisplay(cleanupErr),
      );
    }
    const noMatch = zeroMatchWarning(delivered.result);
    if (noMatch !== undefined) log.info(noMatch);
    if (foundColumns !== undefined)
      log.info(redactAndRenderWarning(foundColumns));
    writeOutcomeLine(
      describeExchangeOutcome({
        result: delivered.result,
        record: delivered.record,
        rotatedKeyFilePath:
          !run.tokenRotated || build.keyStore === undefined
            ? undefined
            : keyStoreWords(build.keyStore.kind).fullLocation(
                build.keyStore.location,
              ),
      }),
    );
    return {
      outcome: "completed",
      configWriteError: run.configWriteError,
    };
  } catch (err) {
    // What the run reports and exits on. The partner's abort stays `err` for
    // what reads the abort itself: the echo gate and the disclosed record.
    const reported =
      partnerSaveFailure(err, run, build.keyStore, nextRunHeals) ?? err;
    const remedyContext: RunRemedyContext = {
      arrivalWait,
      invitationWaitEnd,
      invitationExpired:
        arrivalWait === "online-invitation" && auth?.expires !== undefined
          ? isExpired(auth.expires, Date.now())
          : undefined,
      acceptingInvitation: onlineSetup?.accepting === true,
      retainFiles:
        connection.channel !== "webrtc" &&
        connection.options?.retainFiles === true,
      // A quick exchange, which runs without authentication, and an online
      // setup take the address and credentials from the command line.
      sftpSettings:
        auth === null || onlineSetup !== undefined
          ? "command-line"
          : "configuration",
      settingOptions,
      keptHostKeyPin: onlineSetup?.keptHostKeyPin,
      // A run whose key file was there before it started may hold an older copy.
      fromKeyFile:
        auth !== null &&
        auth.keyStore.kind === "file" &&
        !beganWithEmptyKeyStore(auth) &&
        auth.keyFileWrittenThisRun !== true,
      accepting:
        connection.channel === "webrtc" && connection.role === "acceptor",
      keyStoreKind: auth?.keyStore.kind,
      noConfiguration: onlineSetup !== undefined && !onlineSetup.kept,
    };
    markRemedyContext(err, remedyContext);
    if (signing !== null)
      markSigningKey(err, signingKeyArgument(signing.identityFilePath));
    markInactivityLimitRun(err, {
      fileSync: connection.channel !== "webrtc",
      atDefault: connection.options?.inactivityTimeoutMs === undefined,
      setInConfiguration:
        fileSyncRuntime.inactivityTimeoutSetInConfiguration === true,
    });
    // Only the online invite and accept pass an online setup.
    markTermsRefusalRun(
      err,
      auth === null
        ? "quick-exchange"
        : onlineSetup === undefined
          ? "configured"
          : "online-invitation",
    );
    // Every mark on `err` is made here, ahead of the terminal event, which
    // states the same step as stderr.
    if (auth === null)
      markQuickExchangeDifference(
        err,
        prepared.metadata,
        prepared.linkageTerms,
      );
    if (unsentColumnsContext !== undefined)
      markUnsentColumnsAskedFor(
        err,
        unsentColumnsContext,
        prepared,
        writeFileOwnerOnly,
      );
    // A quick exchange keeps no partnership, and an online setup is the first
    // use of its invitation's secret.
    const termsStanding =
      auth === null || onlineSetup !== undefined
        ? "first-run"
        : unsentColumnsContext?.standing;
    if (termsStanding !== undefined && typeof err === "object" && err !== null)
      markTermsStanding(err, termsStanding);
    // An unverified partner's step is logged below in place of the key-file
    // state line, which the terminal event leaves out too.
    const youngestMet = build.fileSync?.metYoungestOfSeveral;
    const metYoungestStep = metYoungestOfSeveralStep(youngestMet, err);
    const partnerNotVerified =
      failureCauseOf(reported)?.kind === "partner-not-verified";
    if (metYoungestStep !== undefined && !partnerNotVerified)
      markRemedyForRun(err, metYoungestStep);

    // Walks the `cause` chain for a PeerAbortError, so tellPartnerRunEnded
    // still recognizes one even behind a future wrap. That a later
    // admin-induced error cannot supersede the PeerAbortError that reaches
    // here is the sticky first-error latch's, in the bridge and AEAD layers.
    run.partnerEndedRun = causeChainSome(
      err,
      (link) => link instanceof PeerAbortError,
    );
    run.partnerAborted =
      partnerAbortedKeyExchange(err) || partnerStoppedAtTerms(err);

    // The swap is the last step of runExchange, and this side parks on that
    // receive until the peer timeout, so a drop there is otherwise
    // indistinguishable from generic peer-silence (missingReceiptWarning).
    // Walks the `cause` chain for a ReceiptVerificationError, so a future wrap
    // of the security failure cannot downgrade it to this softer warn. The
    // partner's refusal of this party's certificate states its own cause.
    const isReceiptVerificationFailure = (e: unknown): boolean =>
      causeChainSome(e, (link) => link instanceof ReceiptVerificationError) ||
      failureCauseOf(e)?.kind === "partner-refused-certificate";
    // Class-exact, not the UsageError superclass OperatorConfigError itself
    // extends: a different usage fault mid-exchange still warrants the
    // advisory, so only this exact class is excluded. Walks the `cause` chain
    // for the same forward-compatibility reason as
    // isReceiptVerificationFailure above.
    const isLocalConfigRefusal = (e: unknown): boolean =>
      causeChainSome(e, (link) => link.constructor === OperatorConfigError);
    const receiptWarning = missingReceiptWarning({
      receiptConfigured: signing !== null,
      exchangeComplete: run.exchangeComplete,
      receiptRefused: isReceiptVerificationFailure(err),
      localConfigRefused: isLocalConfigRefusal(err),
      fileSyncAtDefault:
        connection.channel !== "webrtc" &&
        connection.options?.inactivityTimeoutMs === undefined,
    });
    // Its step is for a partner this run verified, which one that picked a
    // partner file may not have met.
    const pickUnverified =
      youngestMet !== undefined && run.keyExchangeSuite === undefined;
    if (receiptWarning !== undefined && !pickUnverified)
      log.info(receiptWarning);

    // The disclosure a terminated run already made outlives the failure that
    // stopped it: a run past its own payload send has handed this party's payload
    // to the transport, so the library hands the self-attested record of that
    // disclosure back on the error rather than discarding it
    // (docs/spec/PROTOCOL.md, Self-attested record). It is written here on the
    // same terms a completed run's is -- same destination, same owner-only pair
    // -- because it is the same kind of artifact; what marks it as a terminated
    // run's is the record's own outcome field, which travels with the file
    // wherever it is copied.
    // Skipped under --no-record, like every other record write.
    const disclosedRecord = exchangeRecordFromFailure(err);
    if (writeRecord) {
      // Reported on the stream but NOT as a persistence loss: that class is
      // a completed run's lost local write, and its exit code exists to
      // tell a supervisor not to re-run. This run failed and keeps its own
      // exit code, which a persistence-loss stamp would overwrite with the
      // opposite advice. Both losses take that same disposition: a record
      // that could not be written, and one the library could not build for a
      // disclosure it made -- which the library warns about on the operator
      // log, a channel an unattended run discards, so the stream states it too.
      // The completed path reports the same pair through
      // writeExchangeOutputs's missingArtifacts.
      if (disclosedRecord !== undefined) {
        const written = writeExchangeRecord(
          runArtifactFolder(output),
          disclosedRecord.record,
          disclosedRecord.keys,
          loggerName,
        );
        if (written.kind === "failed")
          emit((e) => e.warning("terminatedRunRecord", written.message));
        else sends.recordWritten();
      } else if (exchangeRecordOwedButUnbuilt(err)) {
        emit((e) =>
          e.warning("terminatedRunRecord", TERMINATED_RECORD_UNBUILT_WARNING),
        );
      } else if (!run.exchangeComplete) sends.notSent();
    }
    sends.recordSettled();

    run.rotation?.release();
    // Tell a waiting partner at once, so it does not wait out its full
    // inactivity timeout. On a signal, doCleanup makes this call, so it fires
    // here only on an organic fault. The await resolves the connection's abort
    // decision to "write", which a teardown close() parked on that decision
    // then awaits, so the marker lands before the shared transport is ended.
    //
    // Fires for every terminal post-arm fault, a post-arm UsageError (an
    // over-cap inbound frame, a hostile directory, a stalled server, a
    // duplicate/malformed message) included. Those UsageErrors are peer- or
    // environment-induced; the config-shaped ones (token expiry, bilateral
    // mode mismatch, not-clean directory) are all detected pre-arm and never
    // reach here armed.
    //
    // The marker holds no cause, so signalling on a UsageError discloses
    // nothing the peer's own view of the teardown would not: the local
    // party sees its specific error and exits 64, while the peer sees the
    // cause-free "peer aborted" and exits 76.
    if (run.signalReceived === undefined) {
      await tellPartnerRunEnded({ build, run, log });
      // A signal that arrived in that wait has set it.
      warnOfUntoldPartner ??= tellPartnerOrWarn({ build, run, log });
    }

    const standing = rotationStanding(run);
    // A responder that wrote its marker and then reached the terms exchange,
    // where the run ended with neither side able to have stored, has nothing
    // for the next run to report.
    if (
      standing === "unchanged" &&
      run.handshakeRole === "responder" &&
      run.rotation !== undefined &&
      auth !== null &&
      !beganWithEmptyKeyStore(auth) &&
      build.keyStore !== undefined
    )
      await clearRotationInFlightMarker(build.keyStore, auth.sharedSecret, log);
    // The run ends on a refused host key even where the refusal came after the
    // failure, on the connection the abort marker needed, or was absorbed on
    // the way here: a scheduler that reads 69 would connect to that server
    // again. A completed exchange keeps its own outcome. Read once, with no
    // await from here to the terminal event, so every line below agrees with
    // how the run ends, and doCleanup states a later refusal.
    const refusedHostKey = run.exchangeComplete
      ? undefined
      : build.fileSync?.hostKeyRefusal;
    const hostKeyRefused = refusedHostKey !== undefined;
    // A failure the refused host key displaces keeps the steps it would have
    // with no refusal, logged after the confirmation rather than on their own.
    const firstFailureDisplaced =
      refusedHostKey !== undefined &&
      run.signalReceived === undefined &&
      !causeChainSome(reported, (link) => link === refusedHostKey);
    const stepsSeeRefusal = hostKeyRefused && !firstFailureDisplaced;

    // The file-sync and session packages tag the rendezvous peer-wait and
    // key-exchange handshake timeouts (see markPeerWaitTimeout), so every fact
    // this inference rests on is local to the run in hand. The tag is also what
    // excludes the sweep's own "may be partially swept" failure: that error is
    // raised from inside the same synchronize() call, so "failed during
    // synchronization" does not distinguish the two, but it is not a peer-wait
    // timeout and is never tagged.
    //
    // Stated ahead of the rotation line below rather than instead of it. A
    // peer-wait or key-exchange timeout comes before either side can store,
    // so no rotation line follows it today; the order puts the specific
    // likely cause first if one does. It says to run again, so a run ending
    // on the refused host key alone drops it.
    const bothSwept = bothSweptStep({
      deleteModeSweep:
        connection.channel !== "webrtc" &&
        fileSyncRuntime.sweepExchangeFiles === true &&
        connection.options?.retainFiles !== true,
      peerWaitTimedOut: isPeerWaitTimeout(err),
    });
    const firstFailureSteps: string[] = [];
    if (bothSwept !== undefined && !stepsSeeRefusal)
      firstFailureSteps.push(bothSwept);
    if (metYoungestStep !== undefined && partnerNotVerified)
      firstFailureSteps.push(metYoungestStep);

    // The rotation line below states what the store order leaves the two
    // parties holding (rotationStanding), at error level because the
    // exchange is failing. A new invitation is named only where the two may
    // now hold different secrets; a run that rotated nobody states nothing.
    // An error marked as stating its own next step (statesItsOwnNextStep)
    // already states the step for its fault, so the line is skipped rather
    // than printed beneath a step it contradicts. Marked wherever that
    // holds: the saveKeyFile-failure path, authenticateConnection's own
    // validation errors and the terms exchange's expiry refusal (see
    // auth.ts and protocolSetup.ts), and the terminal transport
    // refusals. For an unmarked internal fault or partner refusal the
    // command boundary shows its fixed step (fixedNextStep), which rules
    // out a retry, so the line states the token state without prescribing
    // one. An authentication failure (exit 77) rules out a retry too, but no
    // fixed step prints beneath it, so its line states the step. A failure's
    // own step does not say that the partner may hold the next secret, so that
    // line prints beneath it too, except where this side's own save failed,
    // whose message does.
    const hintAlreadyEmitted = statesItsOwnNextStep(reported);
    const authenticationFailed =
      exitCodeForError(reported) === AUTHENTICATION_FAILED_EXIT_CODE;
    const retryRuledOut =
      hintAlreadyEmitted ||
      authenticationFailed ||
      stepsSeeRefusal ||
      fixedNextStep(reported) !== undefined;
    const partnerLeadUnstated =
      standing === "partner-may-lead" &&
      !run.rotationStoreBegan &&
      run.signalReceived === undefined;
    const setup = onlineSetupState(run, build.keyStore, onlineSetup, reported);
    // The command boundary renders the step for an incomplete configuration
    // step beneath this error. With both files in place the line is logged
    // here even beneath an error that states its own step, since it names the
    // command a later run uses, except where the signal handler stated it or
    // the two sides hold different secrets.
    if (run.exchangeComplete) markExchangeCompleted(reported);
    if (setup !== undefined && configurationStepIncomplete(setup))
      markKeyFileSavedConfigNotWritten(reported, setup);
    else if (
      setup === undefined || setup.state === "key-not-saved"
        ? !hintAlreadyEmitted || partnerLeadUnstated
        : run.signalReceived === undefined && !isNoHealSaveFailure(reported)
    ) {
      const overSftp = connection.channel === "sftp" && !stepsSeeRefusal;
      // An online invite makes a new invitation each time it runs, so it is
      // not told to run again with the same one.
      const stoppedKeyExchange =
        overSftp &&
        onlineSetup?.accepting !== false &&
        partnerStoppedKeyExchange(reported);
      const messageRefused =
        overSftp &&
        (setup?.state !== "key-not-saved" ||
          (onlineSetup?.accepting === true && standing === "unchanged")) &&
        unencryptedMessageRefused(reported);
      const rotationLine = keyFileStateStep(
        {
          standing,
          onlineSetup: setup,
          keyStoreKind: auth?.keyStore.kind ?? "file",
        },
        {
          kind: "failed",
          errorStatesItsStep: retryRuledOut,
          authenticationFailed:
            run.authStarted && authenticationFailed && !stepsSeeRefusal,
          partnerNotVerified,
          partnerStoppedKeyExchange: stoppedKeyExchange,
          unencryptedMessageRefused: messageRefused,
          hostKeyRefused: stepsSeeRefusal,
          exchangeComplete: run.exchangeComplete,
        },
      );
      if (rotationLine !== undefined && metYoungestStep === undefined) {
        firstFailureSteps.push(rotationLine);
        if (
          (stoppedKeyExchange || messageRefused) &&
          !run.exchangeComplete &&
          reported instanceof Error
        )
          markPartnerMayHaveRestarted(reported);
      }
    }
    if (!firstFailureDisplaced)
      for (const step of firstFailureSteps) log.error(step);

    // If a signal handler is mid-cleanup, it owns the exit code (130/143).
    // Swallowing the error here resolves runProtocol normally so the CLI
    // handler does not race with its own process.exit(69). The signal
    // handler is still running asynchronously and will call process.exit
    // once its cleanup completes; the event loop stays alive until then
    // because the handler's awaited doCleanup is a pending Promise.
    //
    // The in-flight error may be caused by the signal-driven cleanup
    // itself (e.g. a poller rejecting because the connection was closed)
    // or it may be an unrelated protocol error that happened to coincide
    // with the signal. The two are not distinguishable here, so the error
    // is logged at error level rather than discarded silently: if it
    // holds diagnostic information about a real failure, the user sees
    // it even at a strict `--log-level=error` setting; if it is merely
    // cleanup noise, the surrounding "caught SIG..." context makes clear
    // the process is exiting on the signal regardless.
    if (run.signalReceived !== undefined) {
      const inFlight = withCommandsToCopyBeneath(
        sanitizeErrorForDisplay(reported),
        reported,
      );
      const statesHostKeyStep =
        failureCauseOf(reported)?.kind === "sftp-host-key-changed";
      // The cleanup can have warned of the refused key before this line.
      const remedy =
        statesHostKeyStep && run.hostKeyStepStated
          ? undefined
          : remedyAboveSetupStep(reported)?.text;
      if (statesHostKeyStep) run.hostKeyStepStated = true;
      log.error(
        `error in flight when ${run.signalReceived} arrived: ` +
          (remedy === undefined ? inFlight : `${inFlight}\n${remedy}`),
      );
      // The run was cut short by a signal and the process is exiting.
      // Preserve configWriteError so a configuration-step failure recorded
      // before the signal is not silently dropped -- otherwise the caller
      // would treat the run as a clean config write.
      //
      // No terminal event is emitted here: a signal exits via the signal
      // handler's process.exit(130/143), which bypasses this catch, so a
      // supervisor reads "no terminal event plus exit 130/143" as the
      // interrupt (docs/spec/CLI_EVENTS.md). Both interrupt paths emit
      // nothing, so this in-flight-error subpath does not give an
      // inconsistent signal against the far more common clean interrupt.
      // test/unit/protocolInterruptEvents.test.ts drives a real interrupt
      // against a live fd-3 capture, holding that as a check rather than
      // prose.
      return {
        outcome: "interrupted",
        configWriteError: run.configWriteError,
      };
    }
    run.hostKeyStepStated = hostKeyRefused;
    const terminal =
      refusedHostKey === undefined
        ? reported
        : markRemedyContext(refusedHostKey, remedyContext);
    // A displaced failure states the setup step in its own line, in the
    // wording that fits it.
    if (
      !firstFailureDisplaced &&
      setup !== undefined &&
      configurationStepIncomplete(setup)
    )
      markKeyFileSavedConfigNotWritten(terminal, setup);
    if (firstFailureDisplaced)
      log.error(
        "this run failed before the SFTP server's host key was refused. " +
          "Confirm that key with the server's administrator before you act " +
          "on this first failure: " +
          [renderFailureForOperator(reported), ...firstFailureSteps].join("\n"),
      );
    // The single failure terminal event for an organic (non-signal) fault,
    // classified against the phase the run reached: "output" once the exchange
    // completed, otherwise "run" or "prepare". Exactly one terminal event fires
    // per run, so this is the only error emission and it precedes the rethrow.
    // The metrics summary (with whatever counts the run accrued before the fault)
    // precedes it so the terminal event stays last on the stream.
    //
    // Both are emitted before cleanup, as on the success path above and after
    // the abort marker this catch may have written, so the fault reaches a
    // consumer without waiting on a close that may run to its ceiling. A
    // connection that has already failed, such as one the partner aborted, may
    // have begun to close earlier. A close that throws past its own per-layer
    // catch is logged at debug, as the interrupt paths do, rather than
    // propagating: it must not displace the original fault.
    emitMetrics();
    emit((e) => e.error(terminal, terminalPhase));
    try {
      await doCleanup();
    } catch (cleanupErr: unknown) {
      log.debug(
        "cleanup threw during failure:",
        sanitizeErrorForDisplay(cleanupErr),
      );
    }
    // The close has settled a frame that was still being sent. A signal's
    // handler gives the warning itself, as it ends the process.
    if (run.signalReceived === undefined) warnOfUntoldPartner?.();
    // The error is rethrown holding whatever exit code its own thrower
    // gave it, and nothing is stamped here: only writeExchangeOutputs's
    // result-file write is the local write loss 73 names, while the rest of the
    // output stage -- the library's refusal of a partner payload that does not
    // fit the association table -- is not. Those keep no code, and the
    // boundaries map their class to 76. The `output` category on the
    // terminal event stays the finer-grained discriminator for a
    // supervisor that reads fd 3, covering the whole stage either way.
    throw terminal;
  } finally {
    sends.recordSettled();
    outcomeSettled();
    await doCleanup();
  }
}
