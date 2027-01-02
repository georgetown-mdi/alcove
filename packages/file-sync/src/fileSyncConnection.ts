import { default as EventEmitter } from "eventemitter3";
import { v4 as uuidv4 } from "uuid";

import { getLoggerForVerbosity } from "@alcove/untrusted-text/logger";
import { pathsResolveToSameDir } from "@alcove/connection-settings/pathCompare";
import { unrefTimer } from "@alcove/connection-settings/promise";
import {
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  DEFAULT_SERVER_CONNECT_TIMEOUT_MS,
  DEFAULT_MAX_RECONNECT_ATTEMPTS,
} from "@alcove/connection-settings/connection";
import {
  DEFAULT_PEER_INACTIVITY_TIMEOUT_MS,
  DEFAULT_PEER_TIMEOUT_MS,
  DEFAULT_SFTP_POLLING_FREQUENCY_MS,
  defaultPollingFrequencyMs,
} from "@alcove/connection-settings/waitDefaults";
import type {
  SFTPConnectionConfig,
  FileDropConnectionConfig,
} from "@alcove/connection-settings/connection";
import {
  SYSTEM_PEER_ID_FIELD_SOURCE,
  expandPeerIdTemplate,
  ownPeerIdPredicate,
  parsePeerIdTemplate,
  type PeerIdFieldSource,
} from "@alcove/connection-settings/peerIdTemplate";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import {
  HostKeyRefusedError,
  InternalConsistencyError,
  UsageError,
  ConnectionClosedError,
  TransportOperationStalledError,
  errorMessage,
} from "@alcove/errors/errors";
import { cancellableDelay } from "./internal/fileSyncConstants.ts";
import { isRunEndFrame } from "@alcove/connection/runEndFrame";
import {
  ackMarkerName,
  isMacCompanionName,
  type AgreedHelloNames,
} from "./fileSyncNames.ts";
import {
  FileSyncMessageLoop,
  type InboundFrameMemoryCheck,
  type PartnerWait,
} from "./fileSyncMessageLoop.ts";
import { MAX_FRAME_SIZE_BYTES } from "@alcove/connection/frameSize";
import {
  clearInterruptedRun,
  isMessageOf,
  isRunFile,
  type InterruptedRun,
  type InterruptedRunOutcome,
} from "./internal/interruptedRun.ts";
import { joinFileSyncPath } from "./internal/fileSyncPath.ts";
import { renameOwnTemp } from "./internal/fileSyncWrite.ts";
import {
  failureCauseSentence,
  markFailureCause,
  type FailureCauseOfKind,
} from "@alcove/failure-causes/failureCause";
import type { PresentedHostKey } from "./sshHostKey.ts";
import { AbortMarkerSubsystem } from "./abortMarker.ts";
import { SftpSession } from "./internal/sftpSession.ts";
import { switchedPollIntervalMs } from "./sftpSessionPerPoll.ts";
import {
  composeDirsDisplay,
  FileSyncRendezvous,
  type RendezvousScope,
  type RendezvousSelectedVersions,
} from "./fileSyncRendezvous.ts";
import type { HelloVersions } from "./internal/controlEnvelope.ts";
import {
  OFFERED_ENVELOPE_VERSIONS,
  OFFERED_PROTOCOL_VERSIONS,
} from "@alcove/connection/versionHello";

/** The options of {@link FileSyncConnection.synchronize}. */
export interface SynchronizeOptions {
  /** Offer and select protocol and envelope versions at the rendezvous: set
   * by a run with no key exchange, and by no other. */
  selectVersions?: boolean;
  /** @internal */
  offeredVersions?: HelloVersions;
}

/**
 * Canonicalize a `filedrop` connection path to its on-disk form: backslashes
 * folded to forward slashes and trailing slashes stripped, keeping a root
 * ("/", "C:/") intact. Exported so the CLI's config reconcile compares two
 * paths exactly as {@link FileSyncConnection.open} does.
 */
export function normalizeFiledropPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/");
  const stripped = normalized.replace(/\/+$/, "");
  return /^[A-Za-z]:$/.test(stripped) ? stripped + "/" : stripped || "/";
}

type InactivityLimitFacts = Pick<
  FailureCauseOfKind<"inactivity-limit-reached">,
  "limit" | "replacesMatchingWait"
>;

// The terminal error for a transport await that outran the peer-inactivity
// budget: a UsageError, so the poll loop stops and the CLI exits 64. A path
// can be partner-chosen, so each gets its own cause link and cannot forge the
// label introducing another; values are redacted here and escaped where the
// message is shown. See
// docs/spec/TRANSPORT_LIVENESS.md#whole-exchange-budget.
const transportBudgetExceededError = (
  operation: string,
  budgetMs: number,
  targets: readonly string[] = [],
  limitFacts: InactivityLimitFacts = {},
): TransportOperationStalledError => {
  const cause: FailureCauseOfKind<"inactivity-limit-reached"> = {
    kind: "inactivity-limit-reached",
    wait: "file-operation",
    waitedMs: budgetMs,
    ...limitFacts,
  };
  return markFailureCause(
    new TransportOperationStalledError(failureCauseSentence(cause), {
      details: [
        `stalled operation: ${redactPrivateKeyMaterial(operation)}`,
        ...targets.map((target) => redactPrivateKeyMaterial(target)),
      ],
    }),
    cause,
  );
};

// Races `op` against `budgetMs`, rejecting with `makeError()` if the budget
// elapses first; the losing operation is abandoned, not cancelled. The timer is
// unref'd so it never holds the process open, and a late rejection from `op` is
// absorbed. See docs/spec/TRANSPORT_LIVENESS.md#whole-exchange-budget.
function withTransportBudget<T>(
  op: Promise<T>,
  budgetMs: number,
  makeError: () => TransportOperationStalledError,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(makeError()), budgetMs);
    unrefTimer(timer);
  });
  const settled = op.finally(() => clearTimeout(timer));
  void settled.catch(() => {});
  return Promise.race([settled, deadline]);
}

// withTransportBudget for safeDelete: resolves rather than rejects when the
// budget wins, keeping safeDelete's never-reject contract for callers in
// `catch` blocks.
function withTransportBudgetVoid(
  op: Promise<void>,
  budgetMs: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs);
    unrefTimer(timer);
  });
  const settled = op.finally(() => clearTimeout(timer));
  void settled.catch(() => {});
  return Promise.race([settled, deadline]);
}

// Teardown bound on close()'s delete-mode wait for the peer to consume the last
// sent frame, where the peer's stated poll interval needs no longer one
// (partnerReadWaitMs); when the wait ends cleanup() deletes the frame as a
// fallback. Not a config setting. See
// docs/spec/FILE_SYNC_RUN.md#phase-3----cleanup-and-close.
/** @internal */
export const TERMINAL_FRAME_DRAIN_TIMEOUT_MS = 1000 * 60;
// What that wait adds to the peer's stated poll interval: the time for the
// peer's look, its read and its delete to land.
/** @internal */
export const PARTNER_READ_ALLOWANCE_MS = 1000 * 30;
// How long before its limit that wait takes its last look, so a party whose own
// interval is longer than the wait still sees that the file was read. An
// arbitrary working value.
/** @internal */
export const LAST_LOOK_BEFORE_LIMIT_MS = 1000 * 5;
// Teardown bound on the wait for the transport's end(), applied as
// min(this, inactivityTimeoutMs). It abandons the wait only; a session-holding
// transport bounds its own close below this (FileTransportClient.end). Not a
// config setting. See docs/spec/FILE_SYNC_RUN.md#phase-3----cleanup-and-close.
/** @internal */
export const CONNECTION_CLOSE_TIMEOUT_MS = 1000 * 30;
// Teardown bound on close()'s wait for an in-flight synchronize() to settle,
// applied as min(this, inactivityTimeoutMs); a write landing after it is not
// swept. Not a config setting. See
// docs/spec/FILE_SYNC_RUN.md#phase-3----cleanup-and-close.
/** @internal */
export const RENDEZVOUS_SETTLE_TIMEOUT_MS = 1000 * 30;
const DEFAULT_VERBOSITY = 1;

// Wall-clock allowance for a peer's write-and-rename to land: how long the
// lock-path peer waits for a joiner whose `<id>-joining-<n>.json` sentinel is
// visible, and the floor under every poll-cycle rendezvous bound
// (rendezvousBoundMs), so lowering it can abort a live partner mid-round-trip.
// Capped at the remaining peerTimeoutMs; not a config setting. See
// docs/spec/FILE_SYNC_RUN.md#phase-1----entry-present-peer-hello.
const DEFAULT_JOINER_RECOVERY_MS = 1000 * 30;

interface Events {
  data: (data: unknown, receivedBytes?: number) => void;
  error: (err: unknown) => void;
}

interface Options {
  // When unset, open() derives it from peerTimeoutMs after connecting.
  timeToLive?: Date;
  pollingFrequency: number;
  verbose: number;
  timestampInFilename: boolean;
  locklessRendezvous: boolean;
  peerId?: string;
  retainFiles: boolean;
  // See FileSyncOptions.ignoreFilesOlderThanMs. Unset resolves to the arrival
  // budget at the use site.
  ignoreFilesOlderThanMs?: number | "infinite";
  // Meet the youngest unanswered partner hello in the folder at start-up
  // whatever its age, ignoring any others. Constructor-only: a first accept
  // sets it.
  meetYoungestPartnerHello?: boolean;
  // Called at start-up, before the wait, when the run ignores an unanswered
  // partner hello for its age and has no other to meet.
  onPartnerHelloTooOld?: () => void;
  // Called with the partner's id as the rendezvous commits it, which is before
  // a waiting party deletes the partner's hello.
  onPartnerMet?: (partnerId: string) => void;
  // Called by close() where it found nothing of this run's for a later run of
  // this party's to clear (clearInterruptedRun). Not called where it cannot
  // tell, as after a lost session.
  onNothingLeftToClear?: () => void;
  // CLI-only and never persisted (--sweep-exchange-files): absent from
  // FileSyncOptions and its schema, so it reaches here only through the
  // constructor. See
  // docs/spec/FILE_SYNC_MODES.md#bilateral-configuration-detect-and-fail.
  sweepExchangeFiles: boolean;
  // Lets the sweep clear a directory that shows a retain signal; the CLI
  // refuses it without sweepExchangeFiles.
  forceRetainSweep: boolean;
  // See DEFAULT_JOINER_RECOVERY_MS. Not in the public config; tests lower it to
  // reach the abort path without a real-time wait.
  joinerRecoveryMs: number;
  // Whether the operator can set the inactivity limit, so a timeout failure's
  // cause states where the limit came from. Off, a wait that runs out through
  // a partner's PSI step takes the `partner-stopped-responding` cause.
  inactivityTimeoutSettable?: boolean;
  // Whether the operator turns retain mode on with `--retain-files`, as on a
  // run with no configuration, so the next step after a failed delete names
  // that option in place of `retain_files`.
  retainFilesByOption?: boolean;
  // Write every exchange file straight to its final name, never through a
  // temp and a rename. See FileSyncOptions.writeWithoutRenaming.
  writeWithoutRenaming: boolean;
  // The most payload bytes a JSON message may hold; a larger one is refused
  // before it is parsed. A run with a key exchange sets KEX_MESSAGE_MAX_BYTES,
  // since its JSON messages are the key exchange's. Unset leaves the frame
  // bound alone.
  maxJsonMessageBytes?: number;
  // Weighs each partner message file's read against the memory the process
  // has, before the read (InboundFrameMemoryCheck). Unset reads every file
  // within the frame bound.
  inboundFrameMemoryCheck?: InboundFrameMemoryCheck;
  // The clock and random source open() fills a peer_id's fields from. Not in
  // the public config; tests pin it to name the files a run writes.
  peerIdFieldSource: PeerIdFieldSource;
}

const getDefaultOptions = (): Options => {
  return {
    pollingFrequency: DEFAULT_SFTP_POLLING_FREQUENCY_MS,
    verbose: DEFAULT_VERBOSITY,
    timestampInFilename: false,
    locklessRendezvous: false,
    retainFiles: false,
    sweepExchangeFiles: false,
    forceRetainSweep: false,
    joinerRecoveryMs: DEFAULT_JOINER_RECOVERY_MS,
    writeWithoutRenaming: false,
    peerIdFieldSource: SYSTEM_PEER_ID_FIELD_SOURCE,
  };
};

export interface FileInfo {
  name: string;
  // Not read by the rendezvous tiebreaker, which orders on UUID because sync
  // tools stamp transfer time rather than creation time.
  modifyTime: number;
  // poll() compares it against the byte count a message filename declares, so a
  // partially synced file is not read as a complete message.
  size: number;
}

export interface PutOptions {
  mode?: number | string;
  flags?: "w" | "a";
  encoding?: null | string;
}

/**
 * Body for {@link FileTransportClient.put}: one `Buffer`, or an ordered chunk
 * list written back-to-back without concatenating, so a binary frame takes ~1x
 * its size in memory. A chunk list, like a Buffer, can be re-read for a retry;
 * a stream gets one attempt and is not produced by this codebase.
 */
export type PutSource = Buffer | Uint8Array[] | NodeJS.ReadableStream;

export interface GetOptions {
  mode?: number | string;
  flags?: "r";
  encoding?: null | string;
  handle?: null | string;
  /**
   * Most bytes the read may pull into memory: a larger file is refused with a
   * {@link FrameSizeExceededError}, so allocation stays near `maxBytes` even
   * when a server under-reports the size in its listing. Required: no read is
   * uncapped. A capped read resolves to a raw Buffer; `encoding` is ignored.
   */
  maxBytes: number;
}

/**
 * The run's error for a connection on which the last host-key check refused the
 * server's key, with `failure` last in its cause chain, or undefined where that
 * check accepted it or none ran. The connection sets it on an SFTP dial's
 * options as `explainHostKeyRefusal`: a transport that re-dials with options it
 * kept rejects with this, so the run ends as a refused first connection does.
 */
export type ExplainHostKeyRefusal = (
  failure: unknown,
) => HostKeyRefusedError | undefined;

/**
 * Abstract file transport used by {@link FileSyncConnection}. Implemented by
 * {@link SSH2SFTPClientAdapter} for real SFTP servers and by `LocalFSClient`
 * for locally-mounted network folders.
 */
export interface FileTransportClient {
  /**
   * Options are defined by each transport. Whether a client may be dialed
   * again after {@link FileTransportClient.end} is per-transport:
   * `LocalFSClient.connect()` is a stateless access check, while
   * {@link SSH2SFTPClientAdapter} refuses a dial after `end()` and a repeat dial
   * over a live session (apps/cli/test/integration/sftpStackPremises.test.ts).
   * Build a new client to re-dial portably. See D10 in
   * docs/notes/sftp-adapter-state-machine.md.
   */
  connect: (options: Record<string, unknown>) => Promise<void>;
  /**
   * Ends the connection. Must return within seconds and may return without a
   * clean close: a session-holding transport bounds its own wait for the other
   * side and closes from its own. Best-effort: {@link FileSyncConnection.close}
   * logs a rejection at debug and proceeds. This side's own bound
   * ({@link CONNECTION_CLOSE_TIMEOUT_MS}) abandons the wait only.
   */
  end: () => Promise<void>;
  list: (path: string) => Promise<Array<FileInfo>>;
  get: (path: string, options: GetOptions) => Promise<Buffer<ArrayBufferLike>>;
  put: (src: PutSource, dest: string, options?: PutOptions) => Promise<unknown>;
  delete: (path: string) => Promise<void>;
  /**
   * Removes `path`, swallowing all errors (file-absent, permission, transport).
   * Implementations must never reject so callers may use this in `catch` blocks
   * to clean up without masking the original error.
   */
  safeDelete: (path: string) => Promise<void>;
  rename: (fromPath: string, toPath: string) => Promise<void>;
  /**
   * Creates an empty file at `path` atomically. Throws with
   * `code === "EEXIST"` (or an equivalent server error) if `path` already
   * exists, giving atomic "only one winner" semantics for the lock-file race.
   */
  createExclusive: (path: string) => Promise<void>;
  exists: (remotePath: string) => Promise<boolean>;
  /**
   * Called by the poll loop at the inter-poll reschedule so a session-holding
   * transport in connection-per-poll mode can release its session for the idle
   * gap. A connectionless transport omits it; with the mode off it is a no-op.
   * The release must not prevent the next cycle's reconnect. See
   * docs/spec/FILE_SYNC_RUN.md#session-lifetime-across-an-idle-boundary.
   */
  releaseForIdle?: () => Promise<void>;
  /**
   * Companion to {@link FileTransportClient.releaseForIdle}, called at the start
   * of a cycle and before close()'s drain. Resolves `true` where the cycle can
   * run: a session is live, or the cycle's first operation connects again after
   * a drop. Resolves `false` where no dial succeeded and a later one may (the
   * cycle is skipped); an unbroken run of `false` ends a waiting receive at the
   * inactivity budget. Rejects on a failure that ends the run: a refused host
   * key or credential, or a server that accepted the sign-in and then did not
   * start SFTP as it must.
   */
  ensureConnected?: () => Promise<boolean>;
  /**
   * The dial failure behind the current unbroken run of `false` from
   * {@link FileTransportClient.ensureConnected}, and the `cause` of the error
   * that ends it: the latest with a failure cause marked on it, or the latest
   * of all where none has one.
   */
  lastReconnectFailure?: () => unknown;
  /**
   * Called once at the top of {@link FileSyncConnection.close} so the re-dials
   * teardown still makes (the abort-marker write, the terminal-frame drain) are
   * exempt from the transport's reconnection cap. A connectionless transport
   * omits it.
   */
  beginTeardown?: () => void;
  /**
   * Whether this run began to let its session go between polls because the
   * server ended the last session it may lose. The connection then looks at the
   * folder less often. False where the configuration asked for that mode.
   */
  switchedToSessionPerPoll?: () => boolean;
  /**
   * Whether the session ended in a way no later operation can get past, so each
   * one rejects without reaching the server. {@link FileSyncConnection.close}
   * then stops waiting for the partner to read the last message. A fatal
   * protocol error is not such an end where a later operation signs in again.
   */
  endedForGood?: () => boolean;
}

/**
 * File-based rendezvous and message-passing connection. Implements the
 * `-hello-<n>.json`/`-lock.json` handshake (or the lockless ack-handshake barrier) and
 * `.json` polling protocol over any {@link FileTransportClient} -- an SFTP
 * server via {@link SSH2SFTPClientAdapter} or a locally-mounted folder via
 * `LocalFSClient`.
 */
export class FileSyncConnection extends EventEmitter<Events, never> {
  private client: FileTransportClient;
  id: string;
  // Matches every id this configuration writes on any run (any expansion of a
  // peer_id holding fields); unset for a peer_id with no '%', where `id` is
  // the only one.
  private ownIdFormat: ((id: string) => boolean) | undefined;
  role: string;
  options: Options;
  log: ReturnType<typeof getLoggerForVerbosity>;
  get seq(): number {
    return this.messageLoop.seq;
  }
  set seq(value: number) {
    this.messageLoop.seq = value;
  }
  connected = false;

  // The inbound directory, where this party reads the peer's files; undefined
  // outside an open session.
  path: string | undefined;
  // The separate outbound directory in split mode, which requires retain mode;
  // undefined in shared mode. See
  // docs/spec/FILE_SYNC_MODES.md#split-inboundoutbound-directories.
  outbound: string | undefined;
  private config: SFTPConnectionConfig | FileDropConnectionConfig | undefined;
  // Whether the constructor set pollingFrequency, which open() then keeps
  // over the channel's default when the config sets none.
  private readonly pollingFrequencyFromConstructor: boolean;
  // The partner-arrival budget open() derived timeToLive from; unset when the
  // constructor supplied timeToLive, whose budget is not known.
  private arrivalBudgetMs: number | undefined;

  peerId: string | undefined;
  // The two hello names rendezvous agreed on, committed with peerId: the poll
  // loop recognizes these and the files named after them by exact name.
  /** @internal */
  helloNames: AgreedHelloNames | undefined;
  handshakeRole: HandshakeRole | undefined;
  // The host key the SFTP server presented, or undefined where none was
  // observed (filedrop, a refused connection). Read after the handshake for
  // cross-party fingerprint reconciliation.
  get observedHostKey(): PresentedHostKey | undefined {
    return this.sftpSession.observedHostKey;
  }

  /** The refusal of the host key the SFTP server presented on a connection of
   * this run, whether or not an operation rejected with it; undefined while
   * every key was accepted. */
  get hostKeyRefusal(): HostKeyRefusedError | undefined {
    return this.sftpSession.hostKeyRefusal;
  }
  // Aborted by close() so an in-flight wait rejects. Re-armed per session in
  // synchronize(), not in resetSessionState(), so a recovery reset
  // mid-rendezvous cannot wipe a concurrent close()'s abort.
  private abortController = new AbortController();
  private responsibleFiles: Set<string>;
  // Counted for close(), which cannot tell what one of either may still leave.
  private sendsUnderWay = 0;
  private writesUnderWay = 0;
  // The rendezvous synchronize() started, which close() lets settle before
  // cleanup() so a write it has in flight lands tracked.
  private rendezvousInFlight: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private versionsSelected: RendezvousSelectedVersions | undefined;
  // A sent frame the peer will not read, which close() does not drain.
  private unreadSentFile: string | undefined;
  private wroteAbortFrame = false;
  private sendingAbortFrame: Promise<void> | undefined;
  private partnerStepWaitMs: number | undefined;
  // Grammar-failing names present at synchronize() entry, which the poll loop
  // tolerates; the new-foreign-file warning counts only later arrivals. Rebuilt
  // at each entry and not cleared by resetSessionState(). See
  // docs/spec/FILE_SYNC.md#file-taxonomy.
  private foreignFileSnapshot = new Set<string>();
  // Inbound protocol files an earlier exchange left, which a retain-mode run
  // ignored at synchronize() entry: every later listing skips them. Rebuilt at
  // each entry. See docs/spec/FILE_SYNC_MODES.md#reusing-a-retain-mode-directory.
  private startupIgnoredFiles = new Set<string>();
  private entryPeerHello: string | undefined;
  private youngestOfSeveral: { name: string; count: number } | undefined;
  // The partner clearInterruptedRun stopped in delete mode, whose messages the
  // rendezvous deletes until a hello or joining sentinel of that id appears.
  private stoppedPartnerId: string | undefined;
  // The most recent `error` emitted with no listener, held for the next
  // receive (see emit).
  private bufferedError: unknown;

  // The unwrapped transport, so the abort-marker write gets its own short
  // budget rather than the per-await one boundTransport applies. close()
  // awaits that write before end(), which is what keeps end() from cutting it
  // off.
  private rawClient: FileTransportClient;

  // See docs/spec/CHANNEL_SECURITY.md#authenticated-abort-marker.
  private readonly abortMarker: AbortMarkerSubsystem;

  // Connect options, the host-key verifier, and the host-key probe. See
  // docs/spec/SFTP_CONNECTION.md#sftp-host-key-verification.
  private readonly sftpSession: SftpSession;

  // The entry scan and sweep and both rendezvous paths. It sets this
  // connection's identity through setters and mutates responsibleFiles and
  // foreignFileSnapshot by reference. See
  // docs/spec/FILE_SYNC.md#the-five-enforcement-sites.
  private readonly rendezvous: FileSyncRendezvous;

  // The poll, ack and sequence loop behind send(), start() and stop(). See
  // docs/spec/FILE_SYNC.md#the-five-enforcement-sites.
  private readonly messageLoop: FileSyncMessageLoop;

  // True once armAbort() has run; only an armed connection writes or verifies
  // abort markers.
  get abortArmed(): boolean {
    return this.abortMarker.armed;
  }

  // Caps inbound frames at maxBytes until cleared with undefined. A cap above
  // MAX_FRAME_SIZE_BYTES applies only to the frame a parked receive waits on,
  // and a file over the read gate waits unread until then. See
  // docs/spec/TRANSPORT_BOUNDS.md#single-pass-per-exchange-cap.
  setInboundFrameCap(maxBytes: number | undefined): void {
    this.messageLoop.setInboundFrameCap(maxBytes);
  }

  /**
   * Implements `Connection.inboundPollIntervalMs`. Longer than the interval the
   * run was given once its transport signs in for each look.
   */
  inboundPollIntervalMs(): number {
    const configuredMs = this.options.pollingFrequency;
    if (this.client.switchedToSessionPerPoll?.() !== true) return configuredMs;
    return switchedPollIntervalMs({
      configuredMs,
      inactivityLimitMs: this.inactivityBudgetMs(),
      // A run with no key exchange selects its versions in the rendezvous.
      keyExchangeDone: this.abortArmed || this.versionsSelected !== undefined,
    });
  }

  /** Implements `Connection.outboundFileSyncFrameBound`. */
  outboundFileSyncFrameBound(): number {
    return MAX_FRAME_SIZE_BYTES;
  }

  /** Implements `Connection.useEnvelopeVersion`. */
  useEnvelopeVersion(version: number): void {
    this.messageLoop.useEnvelopeVersion(version);
  }

  /** Implements `Connection.requireBinaryFrames`. */
  requireBinaryFrames(): void {
    this.messageLoop.requireBinaryFrames();
  }

  /** Implements `Connection.setInboundQueueReader`. */
  setInboundQueueReader(
    queuedMessages: () => number,
    receiveWaitingSinceMs?: () => number | undefined,
  ): void {
    this.messageLoop.setInboundQueueReader(
      queuedMessages,
      receiveWaitingSinceMs,
    );
  }

  /** Implements `Connection.markLastSentUnread`. */
  markLastSentUnread(): void {
    this.unreadSentFile = this.lastSentFile;
  }

  /** Implements `Connection.failedSendMayHaveArrived`. */
  failedSendMayHaveArrived(): boolean {
    return this.messageLoop.failedSendMayHaveArrived();
  }

  /** Implements `Connection.setPartnerStepWait`. */
  setPartnerStepWait(waitMs: number | undefined): void {
    this.partnerStepWaitMs = waitMs;
  }

  private get lastSentFile(): string | undefined {
    return this.messageLoop.lastSentFile;
  }

  /**
   * The peer hello found in the inbound directory at `synchronize()` entry,
   * until a live peer is confirmed (its ack of this party's hello, or a
   * delivered peer message); `undefined` when none predated the run. Such a
   * hello cannot be told apart from one an interrupted run left behind, so while
   * this is set a later silence is more likely that leftover than a partner-side
   * fault. See docs/spec/FILE_SYNC_RUN.md#phase-1----entry-present-peer-hello.
   */
  get unconfirmedEntryPeerHello(): string | undefined {
    return this.entryPeerHello;
  }

  /**
   * The peer hello this run picked at `synchronize()` entry as the youngest of
   * `count` nobody had answered; `undefined` where it picked none, or completed
   * the rendezvous with another.
   */
  get metYoungestOfSeveral(): { name: string; count: number } | undefined {
    return this.helloNames === undefined ||
      this.helloNames.peer === this.youngestOfSeveral?.name
      ? this.youngestOfSeveral
      : undefined;
  }

  // Where every self-write goes: the outbound directory in split mode, else
  // `path`. Peer-file reads stay on `path`.
  private get outboundPath(): string | undefined {
    return this.outbound ?? this.path;
  }

  constructor(client: FileTransportClient, options?: Partial<Options>) {
    super();
    // The wrap reads the budget per call, so installing it before open() sets
    // the config is safe.
    this.rawClient = client;
    this.client = this.boundTransport(client);
    // No peerId validation here: a caller passing one must validate it through
    // FileSyncOptionsSchema first.
    this.id = options?.peerId ?? uuidv4();
    this.role = "unknown role";
    this.responsibleFiles = new Set();

    this.options = { ...getDefaultOptions(), ...options } as Options;
    this.pollingFrequencyFromConstructor =
      options?.pollingFrequency !== undefined;
    this.log = getLoggerForVerbosity(
      `filesync-${this.id.substring(0, 8)}`,
      this.options.verbose,
    );
    // The subsystems read through accessors whatever open() or the rendezvous
    // reassigns after this point (id, log, role, path, options, the abort
    // signal), and share responsibleFiles and foreignFileSnapshot by reference.
    this.abortMarker = new AbortMarkerSubsystem({
      log: () => this.log,
      role: () => this.role,
      runBudgeted: withTransportBudget,
      stalledError: transportBudgetExceededError,
    });
    this.sftpSession = new SftpSession({
      log: () => this.log,
      role: () => this.role,
      rawClient: this.rawClient,
    });
    this.rendezvous = new FileSyncRendezvous({
      responsibleFiles: this.responsibleFiles,
      foreignFileSnapshot: this.foreignFileSnapshot,
      startupIgnoredFiles: this.startupIgnoredFiles,
      client: () => this.client,
      id: () => this.id,
      isOwnId: (id) => id === this.id || (this.ownIdFormat?.(id) ?? false),
      role: () => this.role,
      outbound: () => this.outbound,
      log: () => this.log,
      options: () => this.options,
      pollIntervalMs: () => this.inboundPollIntervalMs(),
      channel: () => this.config?.channel,
      arrivalBudgetMs: () => this.arrivalBudgetMs,
      signal: () => this.abortController.signal,
      wait: (ms) => this.wait(ms),
      peerId: () => this.peerId,
      handshakeRole: () => this.handshakeRole,
      setRole: (role) => {
        this.role = role;
      },
      setPeerId: (peerId, helloNames) => {
        this.peerId = peerId;
        this.helloNames = helloNames;
        if (peerId !== undefined) this.options.onPartnerMet?.(peerId);
      },
      setHandshakeRole: (role) => {
        this.handshakeRole = role;
      },
      setEntryPeerHello: (name) => {
        this.entryPeerHello = name;
      },
      setYoungestOfSeveral: (picked) => {
        this.youngestOfSeveral = picked;
      },
      youngestOfSeveral: () => this.youngestOfSeveral,
      stoppedPartnerId: () => this.stoppedPartnerId,
      forgetStoppedPartner: () => {
        this.stoppedPartnerId = undefined;
      },
      resetSessionState: () => this.resetSessionState(),
      clearAbortMarker: () => this.abortMarker.clear(),
      writeAck: (dir, originalName) => this.writeAck(dir, originalName),
    });
    // emit() passes through synchronously to this connection's emit, so a
    // poll-loop error with no listener is still buffered.
    this.messageLoop = new FileSyncMessageLoop({
      responsibleFiles: this.responsibleFiles,
      foreignFileSnapshot: this.foreignFileSnapshot,
      startupIgnoredFiles: this.startupIgnoredFiles,
      client: () => this.client,
      id: () => this.id,
      role: () => this.role,
      log: () => this.log,
      options: () => this.options,
      pollIntervalMs: () => this.inboundPollIntervalMs(),
      partnerWait: () => this.partnerWait(),
      inactivityBudgetMs: () => this.inactivityBudgetMs(),
      path: () => this.path,
      outbound: () => this.outbound,
      peerId: () => this.peerId,
      helloNames: () => this.helloNames,
      connected: () => this.connected,
      abortArmed: () => this.abortArmed,
      signal: () => this.abortController.signal,
      wait: (ms) => this.wait(ms),
      emit: (event, arg, receivedBytes) =>
        event === "data"
          ? this.emit(event, arg, receivedBytes)
          : this.emit(event, arg),
      writeAck: (dir, originalName) => this.writeAck(dir, originalName),
      verifyPeerAbortMarker: (files, path, peerId) =>
        this.abortMarker.verifyPeerMarker(this.client, files, path, peerId),
    });
  }

  // EventEmitter3 drops an `error` with no listener (Node's throws), so the
  // most recent one is held for the next receive (takeBufferedError).
  emit<E extends keyof Events>(
    event: E,
    ...args: EventEmitter.EventArgs<Events, E>
  ): boolean {
    // A delivered peer message confirms a live peer; cleared here, the one
    // funnel every delivery passes through.
    if (event === "data") this.entryPeerHello = undefined;
    const hadListeners = super.emit(event, ...args);
    if (event === "error" && !hadListeners) {
      // A superseded error is logged and chained as the new error's cause,
      // unless the new one already has a cause or is the same object, which
      // would make the chain loop.
      const incoming = args[0];
      if (this.bufferedError !== undefined) {
        this.log.debug(
          `[${this.role}] superseding earlier buffered error: ` +
            // A transport error's message can embed a partner-controlled path.
            redactAndSanitizeForDisplay(errorMessage(this.bufferedError)),
        );
        if (
          incoming instanceof Error &&
          incoming.cause === undefined &&
          incoming !== this.bufferedError
        ) {
          try {
            incoming.cause = this.bufferedError;
          } catch {
            /* error object is frozen; chain is best-effort. */
          }
        }
      }
      this.bufferedError = incoming;
    }
    return hadListeners;
  }

  takeBufferedError(): unknown {
    const e = this.bufferedError;
    this.bufferedError = undefined;
    return e;
  }

  // A sleep close() can cancel. Reads the signal per call: the controller is
  // swapped per session, so a hoisted signal would go stale.
  private wait(ms: number): Promise<void> {
    return cancellableDelay(ms, this.abortController.signal);
  }

  /**
   * The peer-inactivity budget for one await, read live because open() sets
   * the config after the constructor installs the transport wrap.
   */
  private inactivityBudgetMs(): number {
    return (
      this.config?.options?.inactivityTimeoutMs ??
      DEFAULT_PEER_INACTIVITY_TIMEOUT_MS
    );
  }

  /**
   * Implements `Connection.partnerReadWaitMs`, and bounds {@link close}'s wait
   * in delete mode for the partner to read the last file: the partner's stated
   * interval, which nothing authenticates, lengthens it and never past this
   * run's inactivity limit. An interval over that limit is taken as not stated.
   */
  partnerReadWaitMs(): number {
    const limitMs = this.inactivityBudgetMs();
    const statedMs = this.rendezvous.partnerPollIntervalMs;
    const neededMs =
      statedMs === undefined || statedMs > limitMs
        ? 0
        : statedMs + PARTNER_READ_ALLOWANCE_MS;
    return Math.min(
      Math.max(TERMINAL_FRAME_DRAIN_TIMEOUT_MS, neededMs),
      limitMs,
    );
  }

  /**
   * How much longer than its usual limit {@link close} can wait for the partner
   * to read this run's last file, because the partner said that it looks at the
   * folder less often; 0 where it waits no longer.
   */
  lastFileWaitExtensionMs(): number {
    return this.options.retainFiles
      ? 0
      : Math.max(0, this.partnerReadWaitMs() - TERMINAL_FRAME_DRAIN_TIMEOUT_MS);
  }

  // The budget for a send's wait on the partner, which a PSI step of the
  // partner's lengthens; a file operation keeps inactivityBudgetMs().
  private partnerWait(): PartnerWait {
    const budgetMs = this.inactivityBudgetMs();
    const stepMs = this.partnerStepWaitMs;
    const throughStep = stepMs !== undefined;
    const unset = this.config?.options?.inactivityTimeoutMs === undefined;
    if (!throughStep || stepMs <= budgetMs)
      return { ms: budgetMs, limit: "setting", atDefault: unset, throughStep };
    return {
      ...(unset
        ? { ms: stepMs, limit: "record-counts" }
        : { ms: budgetMs, limit: "setting-under-record-counts" }),
      atDefault: false,
      throughStep,
    };
  }

  // What a file operation's timeout states of the limit that ended it.
  private inactivityLimitFacts(): InactivityLimitFacts {
    if (this.options.inactivityTimeoutSettable !== true) return {};
    return {
      limit: "setting",
      ...(this.config?.options?.inactivityTimeoutMs === undefined
        ? { replacesMatchingWait: true }
        : {}),
    };
  }

  // Races every data-plane await against a fresh peer-inactivity budget: the
  // safety check beneath the SFTP adapter's per-operation bounds, and the only
  // bound on LocalFSClient's operations. Fresh per await rather than one
  // absolute deadline, so it bounds a silent peer or server without capping a
  // long healthy exchange. See
  // docs/spec/TRANSPORT_LIVENESS.md#whole-exchange-budget.
  private boundTransport(raw: FileTransportClient): FileTransportClient {
    const budgetMs = (): number => this.inactivityBudgetMs();
    // Until the operation settles, which can be after its budget gave it up.
    const writing = <T>(op: Promise<T>): Promise<T> => {
      this.writesUnderWay++;
      const settled = () => void this.writesUnderWay--;
      op.then(settled, settled);
      return op;
    };
    const bound = <T>(
      op: Promise<T>,
      operation: string,
      targets?: readonly string[],
    ): Promise<T> => {
      const ms = budgetMs();
      return withTransportBudget(op, ms, () =>
        transportBudgetExceededError(
          operation,
          ms,
          targets,
          this.inactivityLimitFacts(),
        ),
      );
    };
    return {
      // Each adapter bounds its own connect. See
      // docs/spec/TRANSPORT_LIVENESS.md#connect-probe-bound.
      connect: (options) => raw.connect(options),
      end: () => {
        const ms = Math.min(CONNECTION_CLOSE_TIMEOUT_MS, budgetMs());
        return withTransportBudget(
          raw.end(),
          ms,
          () =>
            new TransportOperationStalledError(
              `closing the connection did not finish within ${ms} ms, so ` +
                `shutdown went ahead without waiting for it`,
            ),
        );
      },
      // Filtered here, ahead of every reader, so none takes a macOS companion
      // file for the protocol file it is named after, or warns about it.
      list: async (path) => {
        const files = await bound(
          raw.list(path),
          `directory listing of ${path}`,
        );
        return files.filter((file) => !isMacCompanionName(file.name));
      },
      get: (path, options) =>
        bound(raw.get(path, options), `file read of ${path}`),
      put: (src, dest, options) =>
        bound(writing(raw.put(src, dest, options)), `file write to ${dest}`),
      delete: (path) => bound(raw.delete(path), `delete of ${path}`),
      // Each path gets its own cause link, so one cannot forge the label that
      // introduces the other.
      rename: (fromPath, toPath) =>
        bound(writing(raw.rename(fromPath, toPath)), "rename", [
          `rename source: ${fromPath}`,
          `rename destination: ${toPath}`,
        ]),
      createExclusive: (path) =>
        bound(
          writing(raw.createExclusive(path)),
          `exclusive create of ${path}`,
        ),
      exists: (path) => bound(raw.exists(path), `existence check of ${path}`),
      safeDelete: (path) =>
        withTransportBudgetVoid(raw.safeDelete(path), budgetMs()),
      // Unwrapped, and only when implemented: none is a peer round trip, and
      // ensureConnected's re-dial has its own connect bounds.
      releaseForIdle: raw.releaseForIdle?.bind(raw),
      ensureConnected: raw.ensureConnected?.bind(raw),
      lastReconnectFailure: raw.lastReconnectFailure?.bind(raw),
      beginTeardown: raw.beginTeardown?.bind(raw),
      switchedToSessionPerPoll: raw.switchedToSessionPerPoll?.bind(raw),
      endedForGood: raw.endedForGood?.bind(raw),
    };
  }

  /** Opens a connection from a typed config. Dispatches on `config.channel`. */
  async open(
    config: SFTPConnectionConfig | FileDropConnectionConfig,
  ): Promise<void> {
    if (config.options?.pollIntervalMs !== undefined)
      this.options.pollingFrequency = config.options.pollIntervalMs;
    else if (!this.pollingFrequencyFromConstructor)
      this.options.pollingFrequency = defaultPollingFrequencyMs(config.channel);
    if (config.options?.timestampInFilename !== undefined)
      this.options.timestampInFilename = config.options.timestampInFilename;
    if (config.options?.locklessRendezvous !== undefined)
      this.options.locklessRendezvous = config.options.locklessRendezvous;
    if (config.options?.retainFiles !== undefined)
      this.options.retainFiles = config.options.retainFiles;
    if (config.options?.ignoreFilesOlderThanMs !== undefined)
      this.options.ignoreFilesOlderThanMs =
        config.options.ignoreFilesOlderThanMs;
    if (config.options?.writeWithoutRenaming !== undefined)
      this.options.writeWithoutRenaming = config.options.writeWithoutRenaming;
    if (config.options?.peerId !== undefined) {
      this.options.peerId = config.options.peerId;
      this.id = config.options.peerId;
      this.ownIdFormat = undefined;
      if (config.options.peerId.includes("%")) {
        const parsed = parsePeerIdTemplate(config.options.peerId);
        if (!parsed.ok) throw new UsageError(parsed.problem);
        this.id = expandPeerIdTemplate(
          parsed.parts,
          this.options.peerIdFieldSource,
        );
        this.ownIdFormat = ownPeerIdPredicate(parsed.parts);
      }
      this.log = getLoggerForVerbosity(
        `filesync-${this.id.substring(0, 8)}`,
        this.options.verbose,
      );
    }
    this.config = config;

    if (config.channel === "filedrop") {
      // The config schema guarantees either `path` or the full
      // inbound/outbound pair.
      const split =
        config.inboundPath !== undefined && config.outboundPath !== undefined;
      const inboundDir = normalizeFiledropPath(
        split ? config.inboundPath! : config.path!,
      );
      const outboundDir = split
        ? normalizeFiledropPath(config.outboundPath!)
        : inboundDir;
      // The schema's distinctness rule, re-checked for a caller that builds a
      // connection directly; pathsResolveToSameDir states what it cannot catch.
      if (split && pathsResolveToSameDir(inboundDir, outboundDir))
        throw new UsageError(
          "filedrop inbound and outbound directories resolve to the same " +
            "directory after normalization; they must be distinct",
        );
      this.log.debug(
        `[${this.role}] opening local path ${redactAndSanitizeForDisplay(inboundDir)}` +
          (split
            ? ` (inbound) and ${redactAndSanitizeForDisplay(outboundDir)} (outbound)`
            : ""),
      );
      const connectTimeoutMs =
        config.options?.serverConnectTimeoutMs ??
        DEFAULT_SERVER_CONNECT_TIMEOUT_MS;
      const maxReconnectAttempts =
        config.options?.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS;
      await this.client.connect({
        path: inboundDir,
        connectTimeoutMs,
        maxReconnectAttempts,
      });
      // Probe the outbound directory too, so an inaccessible write target fails
      // at connect. A second connect() is safe: filedrop runs on LocalFSClient,
      // whose connect() is a stateless access check.
      if (split)
        await this.client.connect({
          path: outboundDir,
          connectTimeoutMs,
          maxReconnectAttempts,
        });
      this.path = inboundDir;
      this.outbound = split ? outboundDir : undefined;
    } else {
      // The schema guarantees either `server.path` (unset for the login home)
      // or the full pair. One SSH session serves both directories.
      const split =
        config.server.inboundPath !== undefined &&
        config.server.outboundPath !== undefined;
      const stripTrailingSlash = (p: string): string =>
        p.endsWith("/") && p !== "/" ? p.slice(0, -1) : p;
      const inboundDir = stripTrailingSlash(
        split ? config.server.inboundPath! : (config.server.path ?? ""),
      );
      const outboundDir = split
        ? stripTrailingSlash(config.server.outboundPath!)
        : inboundDir;
      // The schema's rule on the same raw inputs, re-checked for a direct
      // caller before any dial. It cannot see server-side equivalence (a
      // relative path under the login home, ".." across a symlink); that stays
      // the operator's (see
      // docs/EXCHANGE_REFERENCE.md#connectioninbound_path--connectionoutbound_path).
      if (
        split &&
        pathsResolveToSameDir(
          config.server.inboundPath!,
          config.server.outboundPath!,
        )
      )
        throw new UsageError(
          "sftp inbound and outbound directories resolve to the same " +
            "directory; they must be distinct",
        );

      const connectOptions = this.sftpSession.buildConnectOptions(config, {
        includeCredentials: true,
      });
      // Installed after buildConnectOptions applies providerOptions, so no
      // providerOptions entry can replace it.
      const explainHostKeyRefusal = this.sftpSession.installEnforcingVerifier(
        connectOptions,
        config,
      );

      const portString =
        config.server.port !== undefined ? `:${config.server.port}` : "";
      // The username is a credential component: log only that one is set.
      const usernameString =
        config.server.username !== undefined ? " as a configured user" : "";
      // Host and path can come from the partner's invitation and hold control
      // bytes; a log call site escapes what it shows. The port is a validated
      // integer.
      this.log.debug(
        `[${this.role}] connecting to ` +
          `${redactAndSanitizeForDisplay(config.server.host)}${portString}` +
          `${usernameString}, path: ${redactAndSanitizeForDisplay(inboundDir)}` +
          (split
            ? ` (inbound), outbound: ${redactAndSanitizeForDisplay(outboundDir)}`
            : ""),
      );
      try {
        await this.client.connect(connectOptions);
      } catch (err) {
        throw explainHostKeyRefusal(err) ?? err;
      }
      // Set only once the server accepted the session: close() keys its
      // teardown I/O on `path`.
      this.path = inboundDir;
      this.outbound = split ? outboundDir : undefined;
    }

    this.connected = true;
    // After connect(), so connection retries do not spend the arrival budget;
    // a constructor-supplied timeToLive wins.
    if (this.options.timeToLive === undefined) {
      const ttlMs = config.options?.peerTimeoutMs ?? DEFAULT_PEER_TIMEOUT_MS;
      this.options.timeToLive = new Date(Date.now() + ttlMs);
      this.arrivalBudgetMs = ttlMs;
    }
    this.log.debug(`[${this.role}] connected`);
  }

  /**
   * Connects only far enough to observe the server's host key, then refuses
   * the connection without authenticating: the ssh-keyscan analogue for a
   * first-use pin. See {@link SftpSession.probeHostKeyFingerprint}.
   */
  async probeHostKeyFingerprint(
    config: SFTPConnectionConfig,
  ): Promise<PresentedHostKey> {
    return this.sftpSession.probeHostKeyFingerprint(config);
  }

  async cleanup() {
    // Retain mode removes nothing: the directory is the durable transcript, and
    // temp writes are cleaned up inline where they fail.
    if (this.options.retainFiles) {
      this.log.debug(
        `[${this.role}] retain mode: directory is transcript, skipping cleanup`,
      );
      return;
    }
    const responsibleFilesString =
      this.responsibleFiles.size > 0
        ? `: ${[...this.responsibleFiles]
            .map((name) => redactAndSanitizeForDisplay(name))
            .join(", ")}`
        : "";
    this.log.debug(
      `[${this.role}] cleaning up ${this.responsibleFiles.size} file(s)` +
        `${responsibleFilesString}`,
    );
    // responsibleFiles are self-writes, so they live in the outbound directory.
    return Promise.all(
      Array.from(this.responsibleFiles).map((filename) =>
        this.client.safeDelete(
          joinFileSyncPath(this.outboundPath ?? "", filename),
        ),
      ),
    );
  }

  // Whether close() knows that no later run has anything of this one's to
  // clear: a file of this run's, or a partner it met that nobody told. Retain
  // mode keeps the files of a run that met its partner, and no later run minds
  // them. Elsewhere a listing decides, since safeDelete reports nothing, and a
  // write still under way could follow that. A partner nobody told shows there
  // by a message this run did not read, which the next would be refused over.
  private async nothingLeftToClear(): Promise<boolean> {
    if (this.options.onNothingLeftToClear === undefined) return false;
    const { peerId } = this;
    const partnerKnows =
      this.wroteAbortFrame ||
      this.abortMarker.written ||
      this.abortMarker.peerMarkerVerified;
    if (this.options.retainFiles && peerId !== undefined) return partnerKnows;
    if (this.sendsUnderWay > 0 || this.writesUnderWay > 0) return false;
    const path = this.outboundPath!;
    const ms = Math.min(CONNECTION_CLOSE_TIMEOUT_MS, this.inactivityBudgetMs());
    try {
      const files = await withTransportBudget(
        this.client.list(path),
        ms,
        () =>
          new TransportOperationStalledError("the listing at close stalled"),
      );
      return !files.some(
        ({ name }) =>
          isRunFile(name, this.id) ||
          (peerId !== undefined && !partnerKnows && isMessageOf(name, peerId)),
      );
    } catch {
      return false;
    }
  }

  /**
   * Arms the abort marker once after the handshake, with the token this party
   * writes into `<myId>-abort-<n>.json` and the token a `<peerId>-abort-<n>.json` must
   * verify against. Call after open(); without a path the write is a no-op.
   * See docs/spec/CHANNEL_SECURITY.md#authenticated-abort-marker.
   */
  armAbort(
    selfToken: Uint8Array<ArrayBuffer>,
    peerToken: Uint8Array<ArrayBuffer>,
  ): void {
    this.abortMarker.arm(
      selfToken,
      peerToken,
      this.id,
      this.outboundPath,
      this.rawClient,
      this.options.writeWithoutRenaming,
    );
  }

  /**
   * Writes this party's abort marker on a terminal fault or a stop,
   * pre-empting a later sealAbort(). Idempotent: every caller gets the same
   * promise, and absorbs its rejection. Best-effort: a failed write leaves no
   * marker, and the peer falls back to its silence timeout. `totalBudgetMs`
   * bounds the whole write, which close() waits for. Writes nothing once the
   * partner's own marker was read.
   */
  writeAbortMarker(totalBudgetMs?: number): Promise<void> {
    return this.abortMarker.writeMarker(totalBudgetMs);
  }

  /**
   * Declares that no marker is coming, freeing a close() parked on that
   * decision. Called on every terminal path; a no-op after writeAbortMarker()
   * and safe on an unarmed connection.
   */
  sealAbort(): void {
    this.abortMarker.seal();
  }

  /**
   * Tears the connection down: stops the poll loop and any send() before its
   * next write, lets an in-flight rendezvous settle, drains the last sent
   * frame, sweeps this side's files, then ends the client. The poller stops
   * first so no cycle runs against a dead client, and cleanup deletes through
   * the client so it runs before end(). The settle, drain and end() waits use
   * the short teardown bounds. Idempotent, and safe on a connection never
   * opened. A call during another returns that one's promise: a second
   * teardown would look at the folder over the client the first ends, and wait
   * out the drain on it. See
   * docs/spec/FILE_SYNC_RUN.md#phase-3----cleanup-and-close.
   */
  close(): Promise<void> {
    return (this.closing ??= this.tearDown().finally(() => {
      this.closing = undefined;
    }));
  }

  private async tearDown(): Promise<void> {
    // Before the marker gate, so the drain's and the marker write's re-dials
    // are exempt from the transport's reconnection cap. The marker write
    // signals this too, since it can precede close().
    this.client.beginTeardown?.();
    // Stop polling before the gate can wait: a poll during the wait would
    // consume a peer message nothing will receive.
    this.stop();
    // Cancel any in-flight wait; stop() already cleared the poller, so poll()'s
    // catch swallows the rejection. Every abort() here passes a
    // ConnectionClosedError: cancellableDelay rejects with signal.reason, and
    // the exit-69 classification depends on it. Before the marker gate, whose
    // two waits do not use this signal: a send() still waiting on the partner
    // would otherwise write its message while the marker is written.
    this.abortController.abort(
      new ConnectionClosedError("connection closed during wait"),
    );
    // Before the drain and end(), which would kill a marker write on the same
    // transport. An undecided close() waits for the decision or the fallback
    // grace, then awaits any write in flight.
    if (this.abortArmed && !this.abortMarker.decisionResolved)
      await this.abortMarker.awaitDecisionOrGrace();
    await this.abortMarker.pendingWrite?.catch(() => {});

    // After the abort, which stops the rendezvous at its next step, and before
    // cleanup(), so a write that lands now is tracked and swept.
    let rendezvousSettled = true;
    if (this.rendezvousInFlight !== undefined) {
      rendezvousSettled = false;
      await withTransportBudgetVoid(
        this.rendezvousInFlight
          .catch(() => {})
          .then(() => {
            rendezvousSettled = true;
          }),
        Math.min(RENDEZVOUS_SETTLE_TIMEOUT_MS, this.inactivityBudgetMs()),
      );
    }

    if (this.path !== undefined) {
      // Re-establish a session released for the idle gap before the drain clock
      // starts, so a re-dial cannot time the drain out. The marker write above
      // does not get this call: it re-dials through the transport's own
      // recovery, which a second re-dial would race. See
      // docs/spec/FILE_SYNC_RUN.md#session-lifetime-across-an-idle-boundary.
      try {
        await this.client.ensureConnected?.();
      } catch {
        /* best-effort; teardown proceeds against whatever session state results */
      }
      // Delete mode only: wait for the peer to consume the terminal frame so
      // cleanup() does not delete it unread. Retain mode never deletes a
      // message, so the frame stays on disk for the peer. A peer whose marker
      // verified has ended its run and reads no more.
      if (
        this.lastSentFile !== undefined &&
        this.lastSentFile !== this.unreadSentFile &&
        !this.abortMarker.peerMarkerVerified &&
        !this.options.retainFiles
      ) {
        const path = this.path;
        const lastSentFile = this.lastSentFile;
        const drainTimeoutMs = this.partnerReadWaitMs();
        const deadline = Date.now() + drainTimeoutMs;
        const lastLookAt =
          deadline - Math.min(LAST_LOOK_BEFORE_LIMIT_MS, drainTimeoutMs / 2);
        // Each list() races the wait's own limit, not a fresh inactivity budget,
        // so a late list cannot hold teardown past it. One timer, set before any
        // look: timers of one delay fire in the order set, so it fires ahead of
        // a look's own limit of the same length, and `limitCame` is whether a
        // failed look was still unanswered at the limit.
        let limitCame = false;
        let limitTimer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<never>((_, reject) => {
          limitTimer = setTimeout(() => {
            limitCame = true;
            reject(
              new TransportOperationStalledError(
                `drain of ${lastSentFile} did not complete within the ` +
                  `${drainTimeoutMs} ms teardown window`,
              ),
            );
          }, drainTimeoutMs);
          unrefTimer(limitTimer);
        });
        void limit.catch(() => {});
        // A failed look leaves the message's state unknown, which does not end
        // the wait: cleanup() would delete a message the peer has not read. A
        // look the limit cuts off says nothing, so the last answer stands.
        let lastSeen = "unknown" as "present" | "gone" | "unknown";
        const look = async (): Promise<void> => {
          try {
            const files = await Promise.race([this.client.list(path), limit]);
            lastSeen = files.some((f) => f.name === lastSentFile)
              ? "present"
              : "gone";
          } catch (err: unknown) {
            this.log.debug(
              `[${this.role}] close: a look for ${lastSentFile} failed: ` +
                `${redactAndSanitizeForDisplay(errorMessage(err))}`,
            );
            if (!limitCame) lastSeen = "unknown";
          }
        };
        // A client that ended for good can neither look again nor delete.
        const waitIsOver = (): boolean =>
          lastSeen === "gone" || this.client.endedForGood?.() === true;
        await look();
        if (!waitIsOver()) {
          const drainSeconds = Math.ceil(drainTimeoutMs / 1000);
          const drainTime = `${drainSeconds} second${drainSeconds === 1 ? "" : "s"}`;
          this.log.info(
            `waiting up to ${drainTime} for your partner to pick up this ` +
              "run's last file",
          );
          // Not escaped: this party's own message name, built from this.id (a
          // local UUID or the operator's peer_id), which no partner input sets.
          this.log.debug(
            `[${this.role}] close: waiting up to ${drainTimeoutMs} ms for ` +
              `peer to consume ${lastSentFile} before cleanup`,
          );
          while (!limitCame && Date.now() < deadline) {
            await look();
            if (waitIsOver()) break;
            const now = Date.now();
            const nextEnd = now < lastLookAt ? lastLookAt : deadline;
            // Not this.wait(): the session signal is already aborted, so it
            // would reject at once.
            await new Promise((resolve) =>
              setTimeout(
                resolve,
                Math.min(
                  this.options.pollingFrequency,
                  Math.max(0, nextEnd - now),
                ),
              ),
            );
          }
          // By the last answer, not the clock: the peer can have consumed the
          // file, or the look have failed, as the deadline passed.
          if (!waitIsOver()) {
            this.log.info(
              lastSeen === "present"
                ? "your partner did not pick up this run's last file within " +
                    `${drainTime}, so this run deletes it; ask your partner ` +
                    "whether their run finished"
                : "this run could not check whether your partner picked up " +
                    `its last file within ${drainTime}, so it stops ` +
                    "waiting; ask your partner whether their run finished",
            );
            this.log.debug(
              `[${this.role}] close: drain deadline reached after ` +
                `${drainTimeoutMs} ms with ${lastSentFile} ${lastSeen}; ` +
                "deleting it as fallback",
            );
          }
        }
        clearTimeout(limitTimer);
      }

      // Best-effort: a delete failure must not stop the client from ending.
      try {
        await this.cleanup();
      } catch (err: unknown) {
        this.log.debug(
          // Lock and ack names embed the partner's peerId.
          `[${this.role}] cleanup during close: ` +
            `${redactAndSanitizeForDisplay(errorMessage(err))}`,
        );
      }
      if (rendezvousSettled && (await this.nothingLeftToClear()))
        this.options.onNothingLeftToClear?.();
    }

    if (this.connected) {
      this.log.debug(`[${this.role}] closing connection`);
      // Cleared before end(), which can reject at its bound, so `connected` does
      // not stay true and a second close() does not call end() again.
      this.connected = false;
      try {
        await this.client.end();
      } catch (err: unknown) {
        this.log.debug(
          `[${this.role}] end() during close: ${redactAndSanitizeForDisplay(errorMessage(err))}`,
        );
      }
    }
    this.path = undefined;
    this.outbound = undefined;
    this.config = undefined;
    this.versionsSelected = undefined;
    this.partnerStepWaitMs = undefined;
    this.stoppedPartnerId = undefined;
    // Here, not in resetSessionState(), which resets only per-session send
    // state.
    this.abortMarker.clear();
    this.resetSessionState();
  }

  /**
   * Negotiates rendezvous with the peer: `-hello-<n>.json` and
   * `<peer1>-<peer2>-lock.json` files (lock mode) or hellos and zero-length
   * `-ack.json` markers (lockless mode), assigning `peerId` and `handshakeRole`.
   * A failure rejects this call and is not emitted on `error`, which is
   * reserved for the poll loop (see {@link start}).
   *
   * A run with no key exchange passes `selectVersions`: the hellos then offer
   * this build's protocol and envelope versions, the two parties select from
   * them ({@link selectedVersions}), and every binary message frame after
   * this party's first uses the selected envelope version.
   */
  async synchronize(options: SynchronizeOptions = {}) {
    const scope = this.validateSynchronizeEntry();
    this.versionsSelected = undefined;
    const offered = options.selectVersions
      ? (options.offeredVersions ?? {
          protocol: OFFERED_PROTOCOL_VERSIONS,
          envelope: OFFERED_ENVELOPE_VERSIONS,
        })
      : undefined;
    this.rendezvousInFlight = this.rendezvous.run(scope, offered).then(() => {
      if (offered === undefined) return;
      const selected = this.rendezvous.selectedVersions;
      if (selected === undefined)
        throw new InternalConsistencyError(
          "the rendezvous completed without selecting versions",
        );
      this.messageLoop.useEnvelopeVersion(selected.envelope);
      this.versionsSelected = selected;
    });
    return this.rendezvousInFlight;
  }

  /**
   * The protocol and envelope versions the rendezvous selected, on a
   * connection synchronized with `selectVersions`; otherwise `undefined`.
   */
  get selectedVersions(): RendezvousSelectedVersions | undefined {
    return this.versionsSelected;
  }

  /**
   * Clears from the folder what a run of this party's left when it ended
   * without {@link close}, and ends the run of a partner bound to it. Called
   * between {@link open} and {@link synchronize}. It waits up to
   * {@link TERMINAL_FRAME_DRAIN_TIMEOUT_MS} for such a partner to read the stop
   * message, and in delete mode as long again for its files to go. See
   * docs/spec/FILE_SYNC_RUN.md#clearing-an-interrupted-run.
   */
  async clearInterruptedRun(
    run: InterruptedRun,
  ): Promise<InterruptedRunOutcome> {
    if (!this.connected || this.path === undefined)
      throw new InternalConsistencyError("not connected");
    if (this.peerId) throw new InternalConsistencyError("already synchronized");
    if (this.options.locklessRendezvous && !this.options.retainFiles)
      throw new InternalConsistencyError(
        "an interrupted run is cleared in lock rendezvous or retain mode only",
      );
    const clearing = clearInterruptedRun(
      {
        client: this.client,
        inboundPath: this.path,
        outboundPath: this.outbound ?? this.path,
        options: this.options,
        partnerReadMs: Math.min(
          TERMINAL_FRAME_DRAIN_TIMEOUT_MS,
          this.inactivityBudgetMs(),
        ),
        log: this.log,
        signal: this.abortController.signal,
        wait: (ms) => this.wait(ms),
      },
      run,
    ).then(({ outcome, stoppedPartnerId }) => {
      this.stoppedPartnerId = stoppedPartnerId;
      return outcome;
    });
    // close() waits for this as it does for a rendezvous in flight.
    this.rendezvousInFlight = clearing.then(
      () => {},
      () => {},
    );
    return clearing;
  }

  // The entry guards for synchronize(); returns the directory scope the
  // rendezvous runs in.
  private validateSynchronizeEntry(): RendezvousScope {
    if (!this.connected || this.path === undefined)
      throw new InternalConsistencyError("not connected");

    const inboundPath = this.path;
    const outboundPath = this.outbound ?? this.path;
    const split = this.outbound !== undefined;
    // Both directories in split mode, so entry-time logs and errors name both.
    const dirsDisplay = composeDirsDisplay(
      inboundPath,
      split ? outboundPath : undefined,
    );

    if (this.peerId) throw new InternalConsistencyError("already synchronized");

    // Re-armed after the re-entry guard and not in resetSessionState(), which
    // runs inside a live synchronize() and would wipe a concurrent close()'s
    // abort. A second synchronize() before the first settles is unsupported:
    // it would re-arm the controller under the first.
    this.abortController = new AbortController();

    // The three mode guards below repeat the config schema's rules for a
    // caller that builds a connection directly. See
    // docs/spec/FILE_SYNC_MODES.md#two-orthogonal-mode-axes.
    if (this.outbound !== undefined && !this.options.retainFiles)
      throw new UsageError(
        "a separate outbound directory requires retain mode: without it the " +
          "rendezvous can take a lock/delete path that renames across the two " +
          "directories, which is not atomic",
      );

    if (this.options.retainFiles && !this.options.locklessRendezvous)
      throw new UsageError(
        "retain mode requires lockless rendezvous: lock rendezvous is " +
          "delete-based and cannot produce the whole-directory no-delete " +
          "transcript required by retain mode",
      );

    if (this.options.retainFiles && !this.options.timestampInFilename)
      throw new UsageError(
        "retain mode requires timestamp_in_filename: without it message " +
          "filenames have no NNN segment and the receiver cannot sequence " +
          "them (every message would be silently skipped)",
      );

    this.log.debug(
      `[${this.role}] synchronizing at path ${redactAndSanitizeForDisplay(dirsDisplay)}`,
    );

    return { inboundPath, outboundPath, split, dirsDisplay };
  }

  /**
   * Writes one message for the peer to consume. A failure rejects this call
   * and is not emitted on `error` (see {@link synchronize}).
   */
  async send(data: unknown): Promise<void> {
    this.sendsUnderWay++;
    try {
      await this.sendOne(data);
    } finally {
      this.sendsUnderWay--;
    }
  }

  private async sendOne(data: unknown): Promise<void> {
    if (!isRunEndFrame(data)) return this.messageLoop.send(data);
    const sending = this.messageLoop.send(data).then(() => {
      this.wroteAbortFrame = true;
    });
    this.sendingAbortFrame = sending;
    try {
      await sending;
    } finally {
      if (this.sendingAbortFrame === sending)
        this.sendingAbortFrame = undefined;
    }
  }

  /**
   * Whether a send of an abort ({@link isRunEndFrame}) finished. A layer over
   * this connection can reject that send at its close while this one goes on to
   * write it.
   */
  get abortFrameWritten(): boolean {
    return this.wroteAbortFrame;
  }

  /**
   * The send of an abort ({@link isRunEndFrame}) under way, which rejects where
   * the frame was not written. Undefined where none is under way.
   */
  get abortFrameSending(): Promise<void> | undefined {
    return this.sendingAbortFrame;
  }

  // Writes the zero-length marker `<myId>-<originalName>-ack.json`
  // (ackMarkerName) temp-then-rename, for the lockless rendezvous ack and the
  // retain-mode message ack; `originalName` omits `.json`. The name depends only
  // on this party's id and `originalName`, so a re-write after a reprocess
  // cannot duplicate it. Returns the marker's file name.
  //
  // With writeWithoutRenaming on, the marker is written to its final name,
  // tracked first in delete mode so a put that throws after creating it
  // still leaves it to cleanup() (I4a).
  private async writeAck(dir: string, originalName: string): Promise<string> {
    const name = ackMarkerName(this.id, originalName);
    const finalPath = joinFileSyncPath(dir, name);
    if (this.options.writeWithoutRenaming) {
      if (!this.options.retainFiles) this.responsibleFiles.add(name);
      await this.client.put(Buffer.alloc(0), finalPath, {
        flags: "w",
        encoding: null,
      });
      return name;
    }
    const tempFile = `temp-${uuidv4()}.tmp`;
    const tempPath = joinFileSyncPath(dir, tempFile);
    try {
      await this.client.put(Buffer.alloc(0), tempPath, {
        flags: "w",
        encoding: null,
      });
      await renameOwnTemp(this.client, tempPath, finalPath, name);
    } catch (err) {
      await this.client.safeDelete(tempPath);
      throw err instanceof Error ? err : new Error(errorMessage(err));
    }
    return name;
  }

  // Resets the message loop's per-session counters and the unread mark, for a
  // rendezvous retry and on close().
  private resetSessionState() {
    this.messageLoop.resetSessionState();
    this.unreadSentFile = undefined;
  }

  start() {
    this.messageLoop.start();
  }

  stop() {
    this.messageLoop.stop();
  }
}
