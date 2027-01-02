// The file-sync message loop (Phase 2), in two parts.
//
// First, pure classification helpers with no instance state and no I/O: the
// outgoing-message filename builder and the loop-file recognizer that judges
// whether a name found on disk belongs to the running exchange.
//
// Second, the FileSyncMessageLoop coordinator: the stateful poll/ack/seq loop.
// It owns the ten message-loop counters, mutated as plain field writes, and
// reads the connection's shared/root state through the MessageLoopDeps
// accessors. It holds no EventEmitter of its own; it emits only through
// deps.emit, the connection's overridden emit. The protocol is specified in
// docs/spec/FILE_SYNC.md, docs/spec/FILE_SYNC_RUN.md and
// docs/spec/CHANNEL_SECURITY.md; this module implements it.

import { v4 as uuidv4 } from "uuid";

import {
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";
import type { getLoggerForVerbosity } from "@alcove/untrusted-text/logger";
import {
  ConnectionError,
  InternalConsistencyError,
  UsageError,
  chainDetailCauses,
  FrameSizeExceededError,
  HostKeyRefusedError,
  PeerAbortError,
  PartnerProtocolRefusalError,
  ProtocolRefusalError,
  TransportWriteIndeterminateError,
  errorMessage,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  failureCauseOf,
  failureCauseSentence,
  formatWaitDuration,
  markFailureCause,
  partnerStoppedRespondingError,
} from "@alcove/failure-causes/failureCause";
import { inactivityLimitClause } from "@alcove/connection/messageConnection";
import type {
  FailureCauseOfKind,
  InactivityLimit,
} from "@alcove/failure-causes/failureCause";
import {
  MAX_DERIVED_FRAME_BYTES,
  MAX_FRAME_SIZE_BYTES,
} from "@alcove/connection/frameSize";
import { inboundFrameReadBytes } from "@alcove/connection/inboundFrameMemory";
import { markUnencryptedMessageRefused } from "@alcove/connection/keyExchangeAbort";
import { joinFileSyncPath } from "./internal/fileSyncPath.ts";
import { renameOwnTemp } from "./internal/fileSyncWrite.ts";
import {
  endsRunAtOnce,
  indeterminateWriteError,
  renameCutOffTwice,
} from "./sftpOperationRecovery.ts";
import {
  MESSAGE_TYPE_OBJECT,
  MESSAGE_TYPE_BINARY,
  MESSAGE_HEADER_BYTES,
  envelopeVersionForFrame,
  envelopeVersionToWrite,
  messageTypeLabel,
  serializeFileSyncMessageHeader,
  deserializeFileSyncMessage,
  IncompatibleEnvelopeVersionError,
} from "@alcove/connection/fileSyncFraming";
import { OFFERED_ENVELOPE_VERSIONS } from "@alcove/connection/versionHello";
import type { DeserializedMessage } from "@alcove/connection/fileSyncFraming";
import {
  LOCK_SUFFIX,
  isMessageName,
  joiningNameForHello,
  parseMessageByteCount,
  parseTimestampedMessageNNN,
  ackMarkerName,
  isProtocolTempName,
  type AgreedHelloNames,
} from "./fileSyncNames.ts";
import { isExpectedAbortName } from "./abortMarker.ts";
import type { FileInfo, FileTransportClient } from "./fileSyncConnection.ts";
import {
  getUpToNamedCount,
  largerThanNamedCountMessage,
} from "./internal/namedCountRead.ts";
import { INACTIVITY_TIMEOUT_KEY } from "@alcove/connection-settings/connection";

// A message write the transport could not settle, and the refusal of the next
// send() over the seq slot it spent: one `message-write-unconfirmed` cause,
// whose remedy each app states. Marked, which suppresses the CLI's generic
// post-handshake advisory; the transport's error is hung off `cause`.
const messageWriteUnconfirmedError = <E extends Error>(
  error: (message: string) => E,
  cause: FailureCauseOfKind<"message-write-unconfirmed">,
): E =>
  markStatesItsOwnNextStep(
    markFailureCause(error(failureCauseSentence(cause)), cause),
  );

const deleteNextStep = ({
  retainFilesByOption,
}: Pick<MessageLoopOptions, "retainFilesByOption">): string =>
  "In delete mode each message is deleted once read, so the account must be " +
  "allowed to delete files in the exchange directory. Grant that permission, " +
  "or have both parties " +
  (retainFilesByOption === true
    ? "run with --retain-files."
    : "set retain_files: true.");

const PARTNER_MESSAGE_DELETE_FAILED =
  "could not delete a partner message after reading it (two attempts). ";

const ACKNOWLEDGE_NEXT_STEP =
  "In retain mode each message read is acknowledged by writing a file, so " +
  "this party must be able to create files in the exchange directory.";

// A JSON message on a channel the encryption layer has taken over: a
// `security` failure, as the encryption layer reports any frame that is not
// binary, and terminal, since re-reading the file cannot change it.
class UnencryptedMessageRefusedError extends ConnectionError {
  constructor(message: string) {
    super(message, "security");
    this.name = "UnencryptedMessageRefusedError";
    markUnencryptedMessageRefused(this);
  }
}

// A peer message a poll's listing selected, with the byte count its name
// states.
interface SelectedMessage {
  file: FileInfo;
  declaredSize: number;
}

const messageFileLabel = (name: string, peerId: string, path: string) =>
  `message file ${redactPrivateKeyMaterial(name)} from ` +
  `${redactPrivateKeyMaterial(peerId)} in ${redactPrivateKeyMaterial(path)}`;

// A fully synced peer message whose size is not the byte count its name
// states. Terminal: re-reading cannot change a file already past its size gate.
const messageSizeMismatch = (
  name: string,
  peerId: string,
  path: string,
  sizes: { actual: number; declared: number },
): UsageError =>
  new UsageError(
    `${messageFileLabel(name, peerId, path)} is ${sizes.actual} byte(s), not ` +
      `the ${sizes.declared} its name states, so it is corrupt or does not ` +
      "belong to this exchange. Inspect the directory before retrying.",
  );

// A peer message whose name states 0 bytes. Every message has a header, so
// no write of the peer's produces it.
const zeroCountMessage = (
  name: string,
  peerId: string,
  path: string,
): UsageError =>
  new UsageError(
    `${messageFileLabel(name, peerId, path)} states 0 bytes in its name, ` +
      "and no message is empty, so it is corrupt or does not belong to this " +
      "exchange. Inspect the directory before retrying.",
  );

// The highest per-session send sequence number, so a timestamped message name
// holds at most a six-digit counter: send() refuses a message past it, and
// peerIdLengthRefusal sizes the longest name at it.
/** @internal */
export const MAX_MESSAGE_SEQ = 999_999;

// Builds an outgoing message filename. The byte count is always the final
// `-`-delimited segment before `.json` so the receiver can extract it with a
// right-anchored parse (see parseMessageByteCount). When timestampInFilename
// is set, a compact UTC timestamp and a zero-padded per-session counter are
// inserted so sync-mediated logging can recover write order even when the
// sync tool rewrites file mtimes.
/** @internal */
export function messageFilename({
  id,
  timestampInFilename,
  byteCount,
  seq,
  ts,
}: {
  id: string;
  timestampInFilename: boolean;
  byteCount: number;
  seq: number;
  ts: number;
}): string {
  if (!timestampInFilename) return `${id}-${byteCount}.json`;
  // YYYYMMDDTHHMMSS in UTC: no colons or hyphens, so it is Windows-safe,
  // lexicographically time-sortable, and occupies one hyphen-delimited
  // segment.
  const timestamp = new Date(ts)
    .toISOString()
    .replace(/[-:]/g, "")
    .slice(0, 15);
  // Zero-padded to three digits for the common case; widens past message 999
  // up to MAX_MESSAGE_SEQ's six digits, which keeps names unique (the byte
  // count is still the final segment) at the cost of strict three-digit width.
  const counter = String(seq).padStart(3, "0");
  return `${id}-${timestamp}-${counter}-${byteCount}.json`;
}

// True when `name` is a file legitimately present during the message loop
// (Phase 2), judged against the two known party ids and the filename grammar.
// Recognized: an in-flight `temp-<uuidv4()>.tmp` write; the two hellos
// rendezvous agreed on (`helloNames`; none before it commits) and the lock
// tiebreaker, matched by exact name (each has exactly one legal form); and,
// for the unbounded-name cases, anything matching the terminal grammar
// token -- a message byte count (own writes only; a peer message is taken by
// the scan above) or `ack` (either writer's rendezvous or message ack).
// Both parties' `<id>-joining-<n>.json` are recognized by exact name, the
// count of that party's agreed hello: a lock joiner writing without renaming
// deletes its sentinel only after its hello is written, so the peer's
// sentinel can still be listed once this party's loop has started, and this
// party's own outlives a delete that failed until cleanup() removes it.
//
// Anchored to the grammar discriminant, not a bare `<id>-*` glob, so a
// conflict copy or partial download (e.g.
// `<peerId>-100 (conflicted copy 2026-...).json`) is not recognized and falls
// to the unexpected-file warning.
//
// The single extensible baseline for site 3. Foreign files present at entry
// are snapshotted and tolerated here too (see the foreignFileSnapshot check),
// so the loop keeps one notion of "recognized"; the snapshot holds only
// grammar-failing names, since a matching `<peerId>-<digits>.json` is a
// protocol file, never snapshotted. A protocol-shaped file reaching the loop
// by another path (after entry, or surviving a sweep) escapes the
// unexpected-file warning either way and is not fixable by name: it is
// indistinguishable from a legitimately retained, already-consumed peer
// message.
/** @internal */
export function isRecognizedLoopFile(
  name: string,
  selfId: string,
  peerId: string,
  foreignFileSnapshot: ReadonlySet<string>,
  helloNames: AgreedHelloNames | undefined,
): boolean {
  // Foreign files snapshotted at synchronize() entry are tolerated for the
  // session: they predate the exchange and are not new noise. The
  // snapshot holds only grammar-FAILING names, so this never shadows the
  // message scan -- a <peerId>-<digits>.json matches the grammar, is never
  // snapshotted, and is selected then rejected by poll() rather than
  // recognized here.
  if (foreignFileSnapshot.has(name)) return true;
  // Only the protocol's own temp shape (temp-<uuidv4()>.tmp) is recognized; a
  // foreign temp-*.tmp with a non-UUID stem is not a loop file and draws
  // the unexpected-file warning, the same as any other foreign name.
  if (isProtocolTempName(name)) return true;
  // The two expected abort markers (this party's and the peer's) are
  // recognized by exact name, byte count included, unconditionally -- so a
  // not-yet-armed reader still recognizes an abort-named file (it does not
  // warn about one) even though it does not verify it. A
  // foreign `<other>-abort-<n>.json`, or either id's with another count, is
  // not exact-name and draws the warning.
  if (isExpectedAbortName(name, selfId, peerId)) return true;
  if (!name.endsWith(".json")) return false;
  const ownPrefixed = name.startsWith(`${selfId}-`);
  if (!ownPrefixed && !name.startsWith(`${peerId}-`)) return false;
  // Hellos, sentinels and the lock are matched by exact name, not terminal
  // token: one under either id with a byte count rendezvous did not agree, or
  // a stray `<id>-x-lock.json`, is not admitted. Both lock reconstructions
  // name the same file. Recognized in either rendezvous mode (the set is
  // mode-agnostic by spec), so a stray lock from cross-mode or legacy residue
  // draws no false warning.
  if (
    helloNames !== undefined &&
    (name === helloNames.self ||
      name === helloNames.peer ||
      name === joiningNameForHello(helloNames.self) ||
      name === joiningNameForHello(helloNames.peer))
  )
    return true;
  if (
    name === `${selfId}-${peerId}${LOCK_SUFFIX}` ||
    name === `${peerId}-${selfId}${LOCK_SUFFIX}`
  )
    return true;
  const stem = name.slice(0, -".json".length);
  const token = stem.slice(stem.lastIndexOf("-") + 1);
  // Our own messages are matched by the message grammar (isMessageName), which
  // a sized control name under our id fails. Own prefix only: a peer
  // numeric-terminal file is the message scan's job (poll() routes or rejects
  // it), so recognizing one here, e.g. `<peerId>-foo-5.json`, would be a false
  // "recognized" for a caller consulting this baseline directly.
  if (ownPrefixed && isMessageName(name)) return true;
  if (token !== "ack") return false;
  // An ack marker is `<writerId>-<originalName>-ack.json`. Recognized only
  // when `<originalName>` is itself a full, legal target for one of the two
  // ids -- the peer's or our own hello stem, or a message name -- rather than
  // any >=4-segment shape; this rejects `<id>-x-y-ack.json` and
  // `<id>-<peerId>-x-ack.json` alike. The only stray names that still pass are
  // acks of a correctly-shaped target that was never sent (e.g.
  // `<id>-<peerId>-999-ack.json`), which are inert: zero-length and matching
  // no expected-ack lookup. Prefix and terminal anchoring keeps this correct
  // even when a peer id itself contains a dash.
  const inner = stem.slice(0, -"-ack".length); // <writerId>-<originalName>
  for (const writer of [selfId, peerId]) {
    if (!inner.startsWith(`${writer}-`)) continue;
    const original = inner.slice(`${writer}-`.length);
    const isHello =
      helloNames !== undefined &&
      (`${original}.json` === helloNames.self ||
        `${original}.json` === helloNames.peer);
    const isMessage =
      (original.startsWith(`${selfId}-`) ||
        original.startsWith(`${peerId}-`)) &&
      isMessageName(`${original}.json`);
    if (isHello || isMessage) return true;
  }
  return false;
}

// Consecutive ENOENT from get() after list() reported the file indicates a
// filesystem state unlikely to self-resolve: emit an error rather than
// looping silently until the inactivity timeout fires.
//
// 3 is structural, not a tuning value, so it is not a config option: one
// ENOENT is the expected TOCTOU race between list() and get() when the
// peer's cleanup lands in between; two more in a row means the directory
// listing is not converging, which is pathological.
const MAX_CONSECUTIVE_ENOENT = 3;

// How long a send whose rename was refused looks for its temporary file. An
// arbitrary working value, far below the 60 s a transport gives a server that
// withholds an answer.
/** @internal */
export const RENAMED_FILE_LOOK_LIMIT_MS = 5_000;

// A delete of a file that is already gone, as each transport reports it: a
// local unlink's POSIX code "ENOENT", or ssh2-sftp-client's numeric
// SSH_FX_NO_SUCH_FILE status (2), which the SFTP adapter passes through as is.
function isDeleteTargetAbsentError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return code === "ENOENT" || code === 2;
}

// The message-loop-relevant subset of the connection's Options, read live
// through the deps `options` accessor. The connection's full Options is a
// superset, so `() => this.options` satisfies this; naming only what poll() and
// send() read keeps the boundary's dependency on the connection's config
// explicit and narrow.
/** @internal */
export interface MessageLoopOptions {
  retainFiles: boolean;
  timestampInFilename: boolean;
  pollingFrequency: number;
  inactivityTimeoutSettable?: boolean;
  retainFilesByOption?: boolean;
  writeWithoutRenaming?: boolean;
  maxJsonMessageBytes?: number;
  inboundFrameMemoryCheck?: InboundFrameMemoryCheck;
}

/**
 * Weighs, before a partner message file is read, the memory the read needs
 * (`needBytes`: the messages read and not yet received, and this file with its
 * decryption) against what the process has. A throw refuses the read and
 * stops the poller; a return lets the read go on.
 */
export type InboundFrameMemoryCheck = (
  frameBytes: number,
  needBytes: number,
) => void;

/** @internal */
export interface PartnerWait {
  readonly ms: number;
  readonly limit: InactivityLimit;
  /** Whether the limit is `setting` and the operator set none. */
  readonly atDefault: boolean;
  /** Whether the partner may be running a PSI step. */
  readonly throughStep: boolean;
}

function partnerWaitExpiredError(
  what: string,
  { ms, limit, atDefault, throughStep }: PartnerWait,
  settable: boolean,
): Error {
  if (!settable && throughStep) return partnerStoppedRespondingError(ms);
  const cause: FailureCauseOfKind<"inactivity-limit-reached"> = {
    kind: "inactivity-limit-reached",
    wait: "delivery",
    waitedMs: ms,
    ...(settable ? { limit } : {}),
    ...(settable && atDefault ? { replacesMatchingWait: true } : {}),
  };
  return markFailureCause(
    new UsageError(failureCauseSentence(cause), {
      cause: new Error(`timed out waiting for ${what}`),
    }),
    cause,
  );
}

/**
 * The end of a run whose server, once connected to, could not be reached again
 * for `failedForMs`; `limitClause` states the limit that ended the wait, where
 * one did. The cause is the dial failure the transport reports, so a failure
 * cause marked on it is still read off this error.
 */
export function serverLostError(
  failedForMs: number,
  dialFailure: unknown,
  limitClause = "",
): ConnectionError {
  return new ConnectionError(
    `The server could not be reached for ${formatWaitDuration(failedForMs)}` +
      limitClause +
      ": every attempt to reconnect in that time failed. Check that the " +
      "server is running and can be reached, and that the account can " +
      "still sign in.",
    "transport",
    dialFailure === undefined ? undefined : { cause: dialFailure },
  );
}

// The connection-owned state the coordinator reads across the boundary.
// Three kinds:
//   - SHARED SET REFERENCES (never copies): responsibleFiles and
//     foreignFileSnapshot are the same Set instances poll()/send()/cleanup()/
//     close() hold, so every add/delete/has/forEach here is observed there.
//   - LIVE ACCESSORS (read fresh per call, never hoisted): client/id/role/log/
//     options/path/outbound/peerId/helloNames/connected/abortArmed/signal,
//     reflecting the current values (open() rebinds the logger, the role commits
//     at rendezvous, and synchronize() replaces the signal).
//   - DELEGATES: wait forwards to the connection's cancellable wait; emit is
//     the synchronous pass-through to the connection's overridden emit (the
//     loop holds no emitter of its own); writeAck and verifyPeerAbortMarker
//     forward to the connection and its abort-marker subsystem.
// No setters: the loop owns its counters and mutates them in place.
/** @internal */
export interface MessageLoopDeps {
  responsibleFiles: Set<string>;
  foreignFileSnapshot: Set<string>;
  // Inbound names a retain-mode entry scan ignored as an earlier exchange's;
  // every listing here drops them before any check reads it.
  startupIgnoredFiles: ReadonlySet<string>;
  client: () => FileTransportClient;
  id: () => string;
  role: () => string;
  log: () => ReturnType<typeof getLoggerForVerbosity>;
  options: () => MessageLoopOptions;
  // Until the next look at the folder (Connection.inboundPollIntervalMs).
  pollIntervalMs: () => number;
  partnerWait: () => PartnerWait;
  // The inactivity budget, which a partner's PSI step does not lengthen.
  inactivityBudgetMs: () => number;
  path: () => string | undefined;
  outbound: () => string | undefined;
  peerId: () => string | undefined;
  helloNames: () => AgreedHelloNames | undefined;
  connected: () => boolean;
  abortArmed: () => boolean;
  // Aborted by close(), with the error an aborted wait rejects with.
  signal: () => AbortSignal;
  wait: (ms: number) => Promise<void>;
  // `receivedBytes`, on `data`: the bytes of the message file read.
  emit: (
    event: "data" | "error",
    arg: unknown,
    receivedBytes?: number,
  ) => boolean;
  writeAck: (dir: string, originalName: string) => Promise<string>;
  verifyPeerAbortMarker: (
    files: Array<FileInfo>,
    path: string,
    peerId: string,
  ) => Promise<boolean>;
}

/**
 * The stateful file-sync message loop (poll/ack/seq) as a self-contained
 * subsystem {@link FileSyncConnection} composes. It owns the ten message-loop
 * counters, mutated as plain field writes in poll()/send(), and reads the
 * connection's shared/root state through {@link MessageLoopDeps} accessors,
 * sharing the responsibleFiles/foreignFileSnapshot Sets by reference. It holds
 * no EventEmitter; it emits through deps.emit, the connection's overridden
 * emit. The protocol is specified in docs/spec/FILE_SYNC.md,
 * docs/spec/FILE_SYNC_RUN.md and docs/spec/CHANNEL_SECURITY.md. `seq` and
 * `lastSentFile` are public because the connection reads or delegates to them;
 * the remaining counters are internal to the loop.
 *
 * @internal
 */
export class FileSyncMessageLoop {
  private readonly deps: MessageLoopDeps;

  // Per-session send-sequence counter. Public because FileSyncConnection exposes
  // it through a delegating seq getter/setter that tests read and write; every
  // other counter is reached only through this class. Advanced (in send()) only
  // after the durable rename.
  seq = 0;
  private recvSeq = 0;
  // Highest message NNN whose ack marker has already been written. The ack name
  // is a pure function of the consumed message's fixed name, so a reprocess
  // re-derives the identical name and cannot create a duplicate file; this guard
  // only saves the redundant put+rename of an already-named marker (see poll()).
  // -1 means none yet; the first message is NNN 0.
  private lastAckedNNN = -1;

  // Per-exchange inbound frame cap, replacing MAX_FRAME_SIZE_BYTES at the poll
  // loop's read gate for the reads it spans (see setInboundFrameCap and
  // readGateBytes). undefined restores the static cap. Cleared at session reset
  // so a stale cap from a prior exchange cannot apply to a later one.
  private inboundFrameCap: number | undefined;

  // The envelope version the key exchange negotiated, and whether the
  // partner's first message has been delivered; see envelopeVersionForFrame
  // and envelopeVersionToWrite.
  private negotiatedEnvelopeVersion: number | undefined;
  private partnerFirstFrameDelivered = false;

  // Set once the encryption layer takes over (requireBinaryFrames): a JSON
  // message is then refused before its payload is parsed.
  private binaryFramesRequired = false;

  // The consumer's count of delivered messages it has not received
  // (setInboundQueueReader), and the file size of each message delivered,
  // oldest first: the queue holds the newest that many, since a receive
  // takes a delivery directly only while the queue is empty.
  private queuedMessages: (() => number) | undefined;
  private receiveWaitingSinceMs: (() => number | undefined) | undefined;
  private deliveredFileBytes: number[] = [];

  private poller: NodeJS.Timeout | undefined;
  private pollerActive = false;

  // The name of the last message this party sent. Read by two consumers: the
  // delete-mode drain in close() (waits for the peer to consume this exact file
  // before sweeping), and the retain-mode send gate (constructs the peer's
  // expected ack marker name from this stem and waits for it to exist). Assigned
  // on every successful send regardless of mode; only the reader differs. Public
  // because close() reads it through the connection's delegating getter.
  lastSentFile: string | undefined;
  private consecutiveEnoentCount = 0;
  // The Date.now() of the first failure in an unbroken run of failed
  // cycle-start reconnections; undefined while the last one succeeded.
  private reconnectFailingSinceMs: number | undefined;
  // The message write whose outcome is not known, if one has happened this
  // session: the seq it spent, and an error over the transport's own, which
  // the refusal holds as its `cause` so the destination and status that error
  // names stay reachable without spending the refusal's display budget. Set from
  // send()'s rename, read by the next send(), which refuses rather than write a
  // second message under a seq the peer may already have consumed one under.
  private indeterminateWrite:
    { seq: number; error: TransportWriteIndeterminateError } | undefined;
  // Whether the message of the last send() may be under its final name: set
  // before the request that puts it there, and cleared only where the rename was
  // refused and the file is then seen under its temporary name.
  private lastSendMayHaveArrived = false;
  // Unexpected names already warned about. Reset per session
  // (resetSessionState) so a name reused across exchanges on the same instance
  // can warn again.
  private warnedUnexpectedFiles = new Set<string>();

  constructor(deps: MessageLoopDeps) {
    this.deps = deps;
  }

  // A failure to consume a refused message's file is only warned of, so the
  // run still ends with the refusal: it neither replaces the refusal nor, in
  // retain mode, sends the poller back to retry the ack. A refused host key
  // does replace it.
  private async consumeRefusedFile(
    consume: () => Promise<void>,
    failedAction: "delete" | "acknowledge",
  ): Promise<void> {
    try {
      await consume();
    } catch (err: unknown) {
      if (!this.pollerActive || err instanceof HostKeyRefusedError) throw err;
      const lead =
        `[${this.deps.role()}] could not ${failedAction} the refused ` +
        "message file";
      if (
        err instanceof UsageError &&
        err.message.startsWith(PARTNER_MESSAGE_DELETE_FAILED)
      ) {
        this.deps
          .log()
          .warn(
            `${lead} (two attempts). ${deleteNextStep(this.deps.options())}`,
          );
        return;
      }
      const detail = redactAndSanitizeForDisplay(errorMessage(err));
      const nextStep =
        failedAction === "acknowledge"
          ? `${detail.endsWith(".") ? "" : "."} ${ACKNOWLEDGE_NEXT_STEP}`
          : "";
      this.deps.log().warn(`${lead}: ${detail}${nextStep}`);
    }
  }

  // The inbound listing without the files the entry scan ignored, so no check
  // here can read an earlier exchange's message, ack or abort marker.
  private async listInbound(path: string): Promise<FileInfo[]> {
    const files = await this.deps.client().list(path);
    const ignored = this.deps.startupIgnoredFiles;
    return ignored.size === 0
      ? files
      : files.filter((file) => !ignored.has(file.name));
  }

  /** Implements `Connection.failedSendMayHaveArrived`. */
  failedSendMayHaveArrived(): boolean {
    return this.lastSendMayHaveArrived;
  }

  /**
   * Writes one message to the shared directory for the peer to consume. The
   * connection's public send() delegates here.
   */
  async send(data: unknown) {
    const { deps } = this;
    this.lastSendMayHaveArrived = false;
    if (!deps.connected() || deps.path() === undefined)
      throw new InternalConsistencyError("not connected");

    // peerId is committed by synchronize() in all rendezvous paths; guard here
    // (before mode-specific branches) so both retain and non-retain modes
    // require synchronize() to have completed first.
    if (!deps.peerId()) throw new InternalConsistencyError("not synchronized");

    // A write whose outcome the transport could not settle spends its seq
    // slot without advancing the counter (see the rename in the try below):
    // the peer may already hold a message under that name, and the receive
    // path has no check that would reject a second message under the same
    // seq -- in delete mode it emits it as the next message. Which of the two
    // happened is not knowable from here, so the session cannot continue.
    //
    if (this.indeterminateWrite !== undefined) {
      const { seq, error } = this.indeterminateWrite;
      throw messageWriteUnconfirmedError(
        (message) => new UsageError(message, { cause: error }),
        { kind: "message-write-unconfirmed", failure: "sequence-spent", seq },
      );
    }

    if (this.seq > MAX_MESSAGE_SEQ)
      throw new UsageError(
        `cannot send: this session has already sent ${MAX_MESSAGE_SEQ + 1} ` +
          `messages, the most one file-sync session allows`,
      );

    // `path` is the inbound directory: where the peer's ack of our message (and,
    // in delete mode, the consume-delete of our own last message) is observed.
    // `outboundPath` is where this party WRITES its message; the two coincide in
    // shared mode. The temp write and its atomic rename both occur within
    // outbound, so no rename crosses the two directories.
    const path = deps.path()!;
    const outboundPath = deps.outbound() ?? path;
    // A `.tmp` extension (not `.json`) keeps this in-flight write from matching
    // a `*.json` sync-tool watch before the rename to the final name lands.
    const tempFile = `temp-${uuidv4()}.tmp`;
    const tempPath = joinFileSyncPath(outboundPath, tempFile);

    // Waits for the EXACT message we last sent (this.lastSentFile) to be
    // consumed (deleted) by the peer, not for any <id>-<digits>.json. Under
    // delete mode's one-outstanding-per-direction rule (I9) lastSentFile is
    // the only legitimate unconsumed own-message, undefined before the first
    // send. Exact-name matching mirrors the close() drain, which also waits
    // on lastSentFile by exact name.
    //
    // The list() result also prunes responsibleFiles: an entry no longer on
    // the server was consumed by the peer and need not be swept at close.
    const hasOutstandingMessage = async () => {
      const currentFiles = await this.listInbound(path);
      const fileNames = currentFiles.map((f) => f.name);
      deps.responsibleFiles.forEach((fileName) => {
        if (!fileNames.includes(fileName))
          deps.responsibleFiles.delete(fileName);
      });
      return (
        this.lastSentFile !== undefined && fileNames.includes(this.lastSentFile)
      );
    };

    // In retain mode, the peer never deletes our message. Instead it writes a
    // zero-length ack marker named after the message, and we gate the next send
    // on that marker's existence. The expected name is constructed from the stem
    // we wrote (held in lastSentFile) and the peer id -- never parsed from a
    // marker on disk.
    const ackForLastSentPresent = async (expectedAck: string) =>
      (await this.listInbound(path)).some((file) => file.name === expectedAck);

    // The budget for THIS send's wait on the peer, armed here and spent only
    // by this step. It is the peer-INACTIVITY budget, re-armed per send
    // rather than measured against one absolute deadline set at open() (an
    // absolute deadline would let ordinary exchange progress expire it before
    // an honest peer ever gets to reply). Matches the receive side, where
    // every transport await races a fresh budget (see boundTransport). An
    // unresponsive peer is still bounded: this wait ends within one budget.
    const partnerWait = deps.partnerWait();
    const waitDeadlineMs = Date.now() + partnerWait.ms;

    try {
      if (deps.options().retainFiles) {
        // First send (seq === 0) proceeds immediately; subsequent sends wait for
        // the receiver's ack of the previously-sent message. seq advances only
        // after a durable rename, which also sets lastSentFile, so when seq > 0
        // lastSentFile is the just-sent message's name.
        if (this.seq > 0) {
          const expectedAck = ackMarkerName(
            deps.peerId()!,
            this.lastSentFile!.slice(0, -".json".length),
          );
          deps
            .log()
            .debug(
              `[${deps.role()}] waiting for ack ${redactAndSanitizeForDisplay(expectedAck)} ` +
                `from ${redactAndSanitizeForDisplay(deps.peerId()!)}`,
            );
          // Check for the ack before the deadline, so an ack already on disk is
          // honored even if the budget elapsed in the same instant. This is the
          // do-while rationale readControlFileWithGate uses: re-listing for a
          // present ack costs one list(), whereas discarding it would fail a
          // live exchange with a spurious timeout.
          while (true) {
            if (await ackForLastSentPresent(expectedAck)) break;
            if (Date.now() > waitDeadlineMs) {
              throw partnerWaitExpiredError(
                `ack ${expectedAck} from ${deps.peerId()!}`,
                partnerWait,
                deps.options().inactivityTimeoutSettable === true,
              );
            }
            await deps.wait(deps.pollIntervalMs());
          }
        }
      } else {
        if (await hasOutstandingMessage()) {
          deps
            .log()
            .debug(
              `[${deps.role()}] waiting for previous message to be consumed`,
            );
          while (await hasOutstandingMessage()) {
            if (Date.now() > waitDeadlineMs) {
              throw partnerWaitExpiredError(
                `message from ${deps.id()} to be consumed`,
                partnerWait,
                deps.options().inactivityTimeoutSettable === true,
              );
            }
            await deps.wait(deps.pollIntervalMs());
          }
        }
      }

      // The outer, cleartext type discriminator: a raw Uint8Array (an encrypted
      // PSI frame, or a raw binary frame on the unencrypted path) travels as its
      // own bytes; anything else is JSON-encoded. No base64: a Uint8Array is
      // held verbatim, not expanded into a base64url string.
      let type: number;
      let payloadBytes: Uint8Array;
      if (data instanceof Uint8Array) {
        type = MESSAGE_TYPE_BINARY;
        payloadBytes = data;
      } else {
        type = MESSAGE_TYPE_OBJECT;
        payloadBytes = Buffer.from(JSON.stringify(data));
      }

      const ts = Date.now();
      const seq = this.seq;
      // Build only the 10-byte header and derive the on-disk byte count from it
      // plus the payload length, so the encoded count is the exact on-disk size;
      // the peer waits until the synced file reaches that many bytes before
      // reading it, so a partial sync delivery is never read as a complete
      // message.
      const header = serializeFileSyncMessageHeader(
        type,
        seq,
        envelopeVersionToWrite(type, seq === 0, this.negotiatedEnvelopeVersion),
      );
      const byteLength = MESSAGE_HEADER_BYTES + payloadBytes.length;
      const outName = messageFilename({
        id: deps.id(),
        timestampInFilename: deps.options().timestampInFilename,
        byteCount: byteLength,
        seq,
        ts,
      });
      const outPath = joinFileSyncPath(outboundPath, outName);

      deps
        .log()
        .trace(
          `[${deps.role()}] message seq=${seq}, type=${type}, ` +
            `${byteLength} bytes`,
        );
      // A close() cuts only the poll delay above, so it can land while the
      // listing that ends the wait is in flight.
      deps.signal().throwIfAborted();
      if (deps.options().writeWithoutRenaming) {
        await this.writeDirect(header, payloadBytes, outPath, outName, seq);
        return;
      }

      deps.log().debug(`[${deps.role()}] writing message ${tempFile}`);
      // Hand put() the header and payload as a two-chunk list rather than a
      // single concatenated buffer: prepending the header no longer copies the
      // whole payload, so a binary frame holds ~1x its size live rather than ~2x.
      // The transport writes the chunks back-to-back, producing the identical
      // on-disk bytes (header || payload). The header is passed first so byte 0
      // is the version marker the receiver's deserializeFileSyncMessage keys on.
      await deps.client().put([header, payloadBytes], tempPath, {
        flags: "w",
        encoding: null,
      });

      deps.signal().throwIfAborted();
      deps.log().debug(`[${deps.role()}] renaming ${tempFile} to ${outName}`);
      this.lastSendMayHaveArrived = true;
      try {
        await renameOwnTemp(deps.client(), tempPath, outPath, outName);
      } catch (err: unknown) {
        // Only an answer leaves this seq free. After any other failure the
        // counter does not advance, but the seq is spent all the same -- see
        // the refusal at send() entry for what that costs. An answer does not
        // say where the file is: a rename can take effect and report an error.
        if (failureCauseOf(err)?.kind === "rename-refused") {
          this.lastSendMayHaveArrived = !(await this.seenAt(tempPath));
          throw err;
        }
        const undetermined = err instanceof TransportWriteIndeterminateError;
        const renameErr = undetermined
          ? err
          : indeterminateWriteError(err, outPath);
        this.indeterminateWrite = { seq, error: renameErr };
        if (!undetermined && !renameCutOffTwice(err)) throw err;
        // The transport's own rejection is caller-neutral (it names a write
        // and prescribes nothing, since the several writes reaching it
        // share no remedy). This one is a catalog cause; the transport's
        // error stays as the `cause`, rendered on its own line.
        throw messageWriteUnconfirmedError(
          (message) =>
            new TransportWriteIndeterminateError(message, { cause: renameErr }),
          { kind: "message-write-unconfirmed", failure: "rename-unconfirmed" },
        );
      }
      if (!deps.options().retainFiles) deps.responsibleFiles.add(outName);
      this.lastSentFile = outName;
      this.seq = seq + 1;
    } catch (err: unknown) {
      // tempPath may never have been written: both pre-write gate loops above
      // (the retain ack-wait and the delete-mode consume-wait) can throw
      // before the put -- a UsageError on timeout -- and so can a close(), with
      // a ConnectionClosedError. safeDelete is idempotent over an absent
      // file, so the sweep needs no record of whether the put ran. A direct
      // write names no temp at all.
      if (!deps.options().writeWithoutRenaming)
        await deps.client().safeDelete(tempPath);
      throw err instanceof Error ? err : new Error(errorMessage(err));
    }
  }

  // Whether a file is seen at `path`: false where it is absent, and where the
  // look fails, is not answered within its limit, or is cut off by close().
  private async seenAt(path: string): Promise<boolean> {
    const { deps } = this;
    try {
      return await Promise.race([
        deps.client().exists(path, { reconnect: false }),
        deps.wait(RENAMED_FILE_LOOK_LIMIT_MS).then(() => false),
      ]);
    } catch {
      return false;
    }
  }

  // send()'s write under writeWithoutRenaming: the message is written
  // straight to its final name, tracked first in delete mode (I4a) because a
  // put that throws can leave that name on disk. A throwing put is an
  // unsettled write, as an undetermined rename is: the file may be on disk
  // in full and already read, so the seq is spent and the rejection is a
  // TransportWriteIndeterminateError.
  private async writeDirect(
    header: Uint8Array,
    payloadBytes: Uint8Array,
    outPath: string,
    outName: string,
    seq: number,
  ): Promise<void> {
    const { deps } = this;
    if (!deps.options().retainFiles) deps.responsibleFiles.add(outName);
    deps.log().debug(`[${deps.role()}] writing message ${outName}`);
    this.lastSendMayHaveArrived = true;
    try {
      await deps.client().put([header, payloadBytes], outPath, {
        flags: "w",
        encoding: null,
      });
    } catch (putErr: unknown) {
      this.indeterminateWrite = {
        seq,
        error: new TransportWriteIndeterminateError(
          `the write of ${outName} did not complete`,
          { cause: putErr },
        ),
      };
      if (putErr instanceof HostKeyRefusedError) throw putErr;
      throw messageWriteUnconfirmedError(
        (message) =>
          new TransportWriteIndeterminateError(message, { cause: putErr }),
        { kind: "message-write-unconfirmed", failure: "write-incomplete" },
      );
    }
    this.lastSentFile = outName;
    this.seq = seq + 1;
  }

  // Once per name: poll() re-lists every cycle, and an unrecognized file stays
  // where it is.
  private warnUnexpectedFiles(names: string[], path: string): void {
    const { deps } = this;
    for (const name of names) {
      if (this.warnedUnexpectedFiles.has(name)) continue;
      this.warnedUnexpectedFiles.add(name);
      deps
        .log()
        .warn(
          `[${deps.role()}] ${redactAndSanitizeForDisplay(name)} appeared in ` +
            `${redactAndSanitizeForDisplay(path)} during the exchange and is ` +
            "not part of it. The exchange continues. Check what else uses this folder.",
        );
    }
  }

  // Sorts one listing into the peer messages the scan selects and the names
  // neither a peer message nor recognized for the loop (docs/spec/FILE_SYNC.md,
  // The five enforcement sites, site 3).
  private classifyListing(
    allFiles: FileInfo[],
    peerId: string,
    path: string,
  ): { messages: SelectedMessage[]; unexpected: string[] } {
    const { deps } = this;
    const messages: SelectedMessage[] = [];
    const unexpected: string[] = [];
    for (const file of allFiles) {
      const name = file.name;

      // Peer message scan. A peer-prefixed message name (the grammar
      // discriminant, isMessageName) is a message. Ack markers (terminal
      // `ack`) and the sized control files share the prefix but are control
      // files, so they are excluded here and fall through to the
      // recognized-for-the-loop check.
      if (
        name.startsWith(`${peerId}-`) &&
        name.endsWith(".json") &&
        !name.endsWith("-ack.json")
      ) {
        const declaredSize = isMessageName(name)
          ? parseMessageByteCount(name)
          : undefined;
        if (declaredSize !== undefined) {
          if (deps.options().retainFiles) {
            const nnn = parseTimestampedMessageNNN(name);
            if (nnn === undefined) {
              // Terminal, unlike an unexpected file, and ahead of the
              // recvSeq selection (docs/spec/FILE_SYNC.md, The five
              // enforcement sites, site 3). Names only this file: the throw
              // fires mid-scan, so any other unexpected files this cycle
              // holds are reported by a clean re-run instead.
              throw new UsageError(
                `message file ${redactPrivateKeyMaterial(name)} from ` +
                  `${redactPrivateKeyMaterial(peerId)} in ` +
                  `${redactPrivateKeyMaterial(path)} has a ` +
                  "byte-count terminal segment but no parseable NNN segment; " +
                  "a correctly configured retain-mode peer cannot produce " +
                  "this name, so the file is corrupt or does not belong to " +
                  "this exchange. The directory may contain further " +
                  "unexpected files this error does not enumerate; inspect it " +
                  "before retrying",
              );
            }
            // NNN < recvSeq is an already-consumed retained message; higher
            // is not yet current. Either way, skip it. A foreign
            // message-shaped file with a non-matching NNN is skipped here
            // too and escapes the unexpected-file warning: it is
            // indistinguishable by name from a retained message, and the
            // snapshot does not cover it (a matching name is a protocol
            // file, never snapshotted).
            if (nnn !== this.recvSeq) continue;
          }
          messages.push({ file, declaredSize });
          continue;
        }
        // Peer-prefixed `.json`, non-ack, not a message (e.g. the peer
        // hello, or a stray `<peerId>-backup.json`): fall through to the
        // recognized/unexpected classification below.
      }

      // Foreign-file detection: a file neither recognized for the loop nor an
      // in-flight temp write is unexpected and warned about.
      if (
        !isRecognizedLoopFile(
          name,
          deps.id(),
          peerId,
          deps.foreignFileSnapshot,
          deps.helloNames(),
        )
      )
        unexpected.push(name);
    }
    return { messages, unexpected };
  }

  // Reads, checks and consumes the one peer message a cycle selected, or
  // leaves it for a later cycle. `cycle.reachedGet` is set across the get()
  // alone, for poll()'s list-then-get race classification.
  private async consumeMessage(
    selected: SelectedMessage,
    peerId: string,
    path: string,
    outboundPath: string,
    cycle: { reachedGet: boolean },
  ): Promise<void> {
    const { deps } = this;
    const { file: messageFile, declaredSize } = selected;

    if (declaredSize === 0)
      throw zeroCountMessage(messageFile.name, peerId, path);

    // Frame-size bound (the primary enforcement point; see
    // docs/spec/TRANSPORT_BOUNDS.md). Refused before the sync-gate and
    // before get() loads the body into memory, so a hostile server admin
    // cannot exhaust memory with an arbitrarily large file. Checked
    // against both the filename-declared count and the listed on-disk
    // size; the maxBytes cap passed to get() is the safety check for a
    // server that under-reports the size here. Terminal: a
    // FrameSizeExceededError is a UsageError, so poll()'s catch stops the
    // poller rather than re-reading the file.
    //
    // The cap is readGateBytes(): the per-exchange inboundFrameCap when
    // one is set (single-pass sets the cap its counts derive), else the
    // static MAX_FRAME_SIZE_BYTES. Over it, a file no parked receive
    // waits on is left unread: the consumer may yet set the cap for it,
    // which is the frame it reads next.
    const frameCap = this.readGateBytes();
    const overReadGate = declaredSize > frameCap || messageFile.size > frameCap;
    if (overReadGate && !this.consumerWaitsForFrame()) {
      deps
        .log()
        .trace(
          `[${deps.role()}] ${redactAndSanitizeForDisplay(messageFile.name)} ` +
            `is over the ${frameCap}-byte read gate; waiting until it is ` +
            "the message asked for",
        );
    } else if (overReadGate) {
      // The name and the peer id are the writing peer's bytes (neither
      // bounded here; the id is adopted from a `<peerId>-hello-<n>.json`
      // name), and the path is the configured rendezvous directory's: so
      // every chooser takes a labelled link of its own, one value per
      // link, rather than sharing one where the first value could spend
      // the whole budget and forge the text that would have introduced
      // the next. Each fragment is redacted where it is interpolated
      // (see redactPrivateKeyMaterial).
      throw new FrameSizeExceededError(
        `an inbound message file declares ${declaredSize} byte(s) ` +
          `(on disk: ${messageFile.size}), exceeding the maximum inbound ` +
          `frame size of ${frameCap} bytes; refusing to read it into memory`,
        {
          details: [
            `message file: ${redactPrivateKeyMaterial(messageFile.name)}`,
            `writing party: ${redactPrivateKeyMaterial(peerId)}`,
            `shared folder: ${redactPrivateKeyMaterial(path)}`,
          ],
        },
      );
    } else if (messageFile.size < declaredSize) {
      // The file has appeared but the sync tool has not finished
      // transferring it. Leave it untouched and re-check next cycle rather
      // than reading a truncated message. For a direct transport (SFTP),
      // the atomic rename means the size already matches on the first poll.
      deps
        .log()
        .trace(
          `[${deps.role()}] ${redactAndSanitizeForDisplay(messageFile.name)} is ` +
            `${messageFile.size}/` +
            `${declaredSize} bytes; waiting for full sync`,
        );
    } else if (messageFile.size > declaredSize) {
      // Larger than its name states: no write of the peer's produces
      // this, and waiting cannot shrink it.
      throw messageSizeMismatch(messageFile.name, peerId, path, {
        actual: messageFile.size,
        declared: declaredSize,
      });
    } else if (this.readAheadFull(declaredSize, frameCap)) {
      // Left unread, so unconsumed and unacked: the partner's next send
      // waits on it until the consumer receives what is queued.
      deps
        .log()
        .trace(
          `[${deps.role()}] ${redactAndSanitizeForDisplay(messageFile.name)} ` +
            "waits until the messages already read are received",
        );
    } else {
      deps
        .options()
        .inboundFrameMemoryCheck?.(
          declaredSize,
          this.queuedFileBytes() +
            inboundFrameReadBytes(
              declaredSize,
              this.binaryFramesRequired,
              this.negotiatedEnvelopeVersion,
            ),
        );
      const inPath = joinFileSyncPath(path, messageFile.name);
      deps
        .log()
        .debug(
          `[${deps.role()}] getting message ` +
            `${redactAndSanitizeForDisplay(messageFile.name)}`,
        );

      cycle.reachedGet = true;
      // Capped at the count the name states, already refused above when
      // over frameCap: the safety check behind the pre-get size check,
      // for a file that grew after listing or a server that under-reports
      // its size. Raw bytes: a binary frame is delivered verbatim and a
      // JSON control payload is bounded-parsed from its bytes.
      const message = await getUpToNamedCount(
        deps.client(),
        inPath,
        declaredSize,
        null,
        () =>
          new UsageError(
            largerThanNamedCountMessage(
              messageFileLabel(messageFile.name, peerId, path),
              declaredSize,
            ),
          ),
      );
      cycle.reachedGet = false;
      if (message.length !== declaredSize)
        throw messageSizeMismatch(messageFile.name, peerId, path, {
          actual: message.length,
          declared: declaredSize,
        });

      // Past the byte-count gate, a parse failure is terminal in both modes
      // (docs/spec/FILE_SYNC.md, Invariants, I5b).
      //
      // The returned `data` is ready for emit: the parsed object for a
      // JSON control message, or the raw frame bytes for a binary frame.
      // Only the JSON path decodes to a string, through the bounded
      // chokepoint; the binary frame is never stringified, so a frame
      // larger than Node's maximum string length is read intact.
      const parseMessage = (): {
        seq: number;
        type: number;
        data: unknown;
        refusal?: UnencryptedMessageRefusedError;
      } => {
        let envelope: DeserializedMessage;
        try {
          envelope = deserializeFileSyncMessage(
            message,
            envelopeVersionForFrame(
              !this.partnerFirstFrameDelivered,
              this.negotiatedEnvelopeVersion,
            ),
          );
        } catch (parseErr: unknown) {
          // An unrecognized envelope version byte is the file-sync
          // signature of a version-mismatched partner (a JSON-text
          // message from a pre-envelope peer leads with '{', and a future
          // envelope bump raises the byte), so name that real cause
          // instead of the raw "malformed envelope" text.
          if (parseErr instanceof IncompatibleEnvelopeVersionError)
            throw new PartnerProtocolRefusalError(
              `message file ${redactPrivateKeyMaterial(messageFile.name)} ` +
                `from ${redactPrivateKeyMaterial(peerId)} has an ` +
                `unrecognized wire ` +
                `format (envelope version byte ${parseErr.foundVersion}, ` +
                `not the expected ${parseErr.expectedVersion}); the partner ` +
                `is likely running an incompatible Alcove version, and ` +
                `both parties must run the same version`,
              // A pre-envelope peer's leading '{' reads as a higher byte.
              { olderVersion: "unknown" },
            );
          // Any other envelope failure (truncation, unknown type, out-of-
          // range seq) is genuine corruption from a same-version peer.
          throw new UsageError(
            `message file ${redactPrivateKeyMaterial(messageFile.name)} ` +
              `from ${redactPrivateKeyMaterial(peerId)} is fully ` +
              `synced but has a malformed envelope: ` +
              `${errorMessage(parseErr)}`,
          );
        }
        if (envelope.type === MESSAGE_TYPE_BINARY)
          return {
            seq: envelope.seq,
            type: envelope.type,
            data: envelope.payload,
          };
        // Returned rather than thrown: the file is consumed as any
        // received message is, so a partner waiting for it to be read
        // (the cleartext key-exchange abort) does not wait out its drain.
        if (this.binaryFramesRequired)
          return {
            seq: envelope.seq,
            type: envelope.type,
            data: undefined,
            refusal: new UnencryptedMessageRefusedError(
              `message file ${redactPrivateKeyMaterial(messageFile.name)} ` +
                `from ${redactPrivateKeyMaterial(peerId)} is an ` +
                `unencrypted message on an encrypted channel, so it was ` +
                `refused without being parsed`,
            ),
          };
        const jsonCap = deps.options().maxJsonMessageBytes;
        if (jsonCap !== undefined && envelope.payload.length > jsonCap)
          throw new UsageError(
            `message file ${redactPrivateKeyMaterial(messageFile.name)} ` +
              `from ${redactPrivateKeyMaterial(peerId)} holds a JSON ` +
              `message of ${envelope.payload.length} bytes, over the ` +
              `${jsonCap}-byte limit for a key-exchange message, so it ` +
              `was refused without being parsed`,
          );
        let value: unknown;
        try {
          // parseBoundedJson takes the raw payload bytes and structurally
          // bounds them before JSON.parse. V8's JSON.parse error quotes a
          // span of the offending input (`Unexpected token 'x', "...." is
          // not valid JSON`), so the whole error string can hold the peer's
          // raw bytes -- the same control/ANSI/Unicode injection vector as
          // the filename, and neutralized at the same display boundary.
          value = parseBoundedJson(envelope.payload);
        } catch (parseErr: unknown) {
          throw new UsageError(
            `message file ${redactPrivateKeyMaterial(messageFile.name)} ` +
              `from ${redactPrivateKeyMaterial(peerId)} is fully ` +
              `synced but is not valid JSON: ${errorMessage(parseErr)}`,
          );
        }
        return { seq: envelope.seq, type: envelope.type, data: value };
      };

      if (deps.options().retainFiles) {
        // Retain mode never deletes the message file: the directory is
        // the durable transcript, and the ack marker (written here after
        // validation and before emit) is the consumption signal the
        // sender waits for in place of the file disappearing. The
        // directory accumulates one message and one ack per exchanged
        // message; poll() re-lists and reclassifies it each cycle, so
        // per-poll cost scales with transcript length.
        // Rotation/retention is an out-of-band operator responsibility.
        const msgNNN = this.recvSeq;

        const validatedMessage = parseMessage();

        // Both the sender and receiver derive NNN from the same per-session
        // counter, so a body seq that does not match the filename NNN
        // indicates file corruption or a protocol bug. Surface it
        // immediately rather than silently acking or delivering a
        // mismatched message.
        if (validatedMessage.seq !== msgNNN)
          throw (
            validatedMessage.refusal ??
            new UsageError(
              `message body seq=${validatedMessage.seq} does not match ` +
                `filename NNN=${msgNNN}: possible corruption or protocol bug`,
            )
          );

        deps
          .log()
          .trace(
            `[${deps.role()}] received message seq=${validatedMessage.seq}, ` +
              `type=${messageTypeLabel(validatedMessage.type)}`,
          );

        // The ack ("durably received") is written before emit, never after:
        // an ack-write failure after a successful emit would re-deliver an
        // already-consumed message. The per-NNN guard only skips a re-write
        // of the same name (docs/spec/FILE_SYNC.md, Invariants, I8).
        const acknowledge = async (): Promise<void> => {
          if (this.lastAckedNNN === msgNNN) return;
          // The ack is a self-write -> outbound (the peer reads it from its
          // inbound, which is this outbound). In shared mode this is `path`.
          const ackName = await deps.writeAck(
            outboundPath,
            messageFile.name.slice(0, -".json".length),
          );
          this.lastAckedNNN = msgNNN;
          deps
            .log()
            .debug(
              `[${deps.role()}] wrote ack ${redactAndSanitizeForDisplay(ackName)} for ` +
                `seq=${validatedMessage.seq}`,
            );
        };

        if (validatedMessage.refusal) {
          await this.consumeRefusedFile(acknowledge, "acknowledge");
          throw validatedMessage.refusal;
        }
        await acknowledge();
        // `data` is already the value to deliver: the parsed object for a
        // JSON control message, or the raw frame bytes for a binary frame.
        this.deliver(validatedMessage.data, declaredSize);
        this.partnerFirstFrameDelivered = true;
        // Advance only after the application has seen the payload: if emit
        // throws, recvSeq stays at msgNNN so the (never-deleted) message file
        // is reprocessed on the next poll rather than permanently lost.
        this.recvSeq++;
      } else {
        // Parse before deleting. A corrupt fully-synced message is terminal
        // (I5b), so parsing first leaves the offending file on disk for
        // inspection instead of destroying it; a valid message, or a type 0
        // message refused once encryption has taken over, is then
        // consumed by deleting it (the delete-mode go-ahead signal to the
        // sender) before emit, the same ordering relative to emit as before.
        const validatedMessage = parseMessage();
        deps
          .log()
          .trace(
            `[${deps.role()}] received message seq=${validatedMessage.seq}, ` +
              `type=${messageTypeLabel(validatedMessage.type)}`,
          );

        deps
          .log()
          .debug(
            `[${deps.role()}] deleting message ` +
              `${redactAndSanitizeForDisplay(messageFile.name)}`,
          );
        const deleteMessage = async (): Promise<void> => {
          try {
            await deps.client().delete(inPath);
          } catch (err: unknown) {
            // A terminal UsageError -- e.g. the stall deadline a withheld
            // delete callback trips -- is not a transient delete failure
            // and must not be swallowed: re-deleting would re-hit the same
            // stall, and emit("data") below would deliver a message whose
            // consume-delete never landed, so the next poll re-emits a
            // duplicate. Rethrown to poll()'s outer catch, as is a failure
            // that ends the run at once. Any other failure gets one retry
            // below.
            if (err instanceof UsageError || endsRunAtOnce(err)) throw err;
            // First delete failed (transiently); retry once after a
            // backoff. On abort (close() mid-poll) this.wait rejects here,
            // unwinding into poll()'s catch, where the !pollerActive guard
            // swallows it. The second delete and the emit are both
            // skipped, so the message is left undelivered for this session
            // but still on disk, so a fresh connection re-reads it.
            await deps.wait(deps.options().pollingFrequency);
            try {
              await deps.client().delete(inPath);
            } catch (deleteErr: unknown) {
              if (deleteErr instanceof UsageError || endsRunAtOnce(deleteErr))
                throw deleteErr;
              // The first attempt can take effect with its reply lost, so
              // an absent file on the retry means the message is consumed.
              if (!isDeleteTargetAbsentError(deleteErr)) {
                // Terminal: the delete is the sender's go-ahead, and a
                // message left on disk is re-read by the next poll, so
                // emitting it here would deliver it again on every cycle.
                throw new UsageError(
                  PARTNER_MESSAGE_DELETE_FAILED +
                    deleteNextStep(deps.options()),
                  {
                    cause: chainDetailCauses(
                      [
                        `message file: ${redactPrivateKeyMaterial(messageFile.name)}`,
                      ],
                      deleteErr,
                    ),
                  },
                );
              }
            }
          }
        };

        if (validatedMessage.refusal) {
          await this.consumeRefusedFile(deleteMessage, "delete");
          throw validatedMessage.refusal;
        }
        await deleteMessage();
        // `data` is already the value to deliver: the parsed object for a
        // JSON control message, or the raw frame bytes for a binary frame.
        this.deliver(validatedMessage.data, declaredSize);
        this.partnerFirstFrameDelivered = true;
      }
    }
  }

  // Called at each failed cycle-start reconnection. Checked only there, so one
  // failure never ends the run, however long the poll interval is. With no
  // receive waiting it only records when the failures began: the server may be
  // back before this party next needs it, and a send's own listing rejects with
  // the dial error.
  private endReceiveIfServerStaysUnreachable(): void {
    if (!this.pollerActive) return;
    const { deps } = this;
    const nowMs = Date.now();
    this.reconnectFailingSinceMs ??= nowMs;
    const waitingSinceMs = this.receiveWaitingSinceMs?.();
    if (waitingSinceMs === undefined) return;
    const budgetMs = deps.inactivityBudgetMs();
    if (
      nowMs - Math.max(this.reconnectFailingSinceMs, waitingSinceMs) <
      budgetMs
    )
      return;
    this.pollerActive = false;
    deps.emit(
      "error",
      serverLostError(
        budgetMs,
        deps.client().lastReconnectFailure?.(),
        inactivityLimitClause("setting", budgetMs, INACTIVITY_TIMEOUT_KEY),
      ),
    );
  }

  private async poll() {
    const { deps } = this;
    if (!this.pollerActive) return;

    if (!deps.connected() || deps.path() === undefined)
      throw new InternalConsistencyError("not connected");

    // Rejects an empty peerId too ("" is falsy): the peer message scan below
    // keys on `${peerId}-`, so a committed peerId="" would match every
    // "-"-prefixed file. synchronize()'s scans never commit an empty id, so
    // this is a safety check against the scan running wild on one.
    if (!deps.peerId()) throw new InternalConsistencyError("not synchronized");

    // `path` is the inbound directory: every peer-file read here (the listing,
    // the message get, the peer abort-marker read) is from inbound.
    // `outboundPath` is where this party writes its retain-mode ack of a
    // consumed peer message; the two coincide in shared mode.
    const path = deps.path()!;
    const outboundPath = deps.outbound() ?? path;
    const peerId = deps.peerId()!;

    const cycle = { reachedGet: false };
    try {
      // Cycle-boundary reconnect for a transport in connection-per-poll mode:
      // the previous cycle released its session at the idle boundary (the
      // finally below), so re-establish one before this cycle's ops run. A
      // no-op for the default whole-exchange session and for a connectionless
      // transport (the method is absent). A transient re-dial failure returns
      // false, skipping this cycle for a retry on the next tick, until a run
      // of them ends a waiting receive; a re-dial that REJECTS is terminal.
      // Which failures reject is the transport adapter's own classification.
      let sessionReady: boolean | undefined;
      try {
        sessionReady = await deps.client().ensureConnected?.();
      } catch (dialErr: unknown) {
        // Stop the poller before emitting so the finally does not reschedule into
        // the same rejection, then raise it as the terminal error it is.
        this.pollerActive = false;
        deps.emit(
          "error",
          dialErr instanceof Error ? dialErr : new Error(errorMessage(dialErr)),
        );
        return;
      }
      if (sessionReady === false) {
        this.endReceiveIfServerStaysUnreachable();
        return;
      }
      this.reconnectFailingSinceMs = undefined;
      deps
        .log()
        .trace(
          `[${deps.role()}] polling for message from ` +
            `${redactAndSanitizeForDisplay(peerId)}`,
        );
      // A pattern scan, not an exact-name exists(): a message name states its
      // byte count, so the receiver cannot predict it (docs/spec/FILE_SYNC.md,
      // The five enforcement sites, site 3, and Invariants, I8 for why recvSeq
      // is the next retained NNN).
      const allFiles = await this.listInbound(path);

      const { messages, unexpected } = this.classifyListing(
        allFiles,
        peerId,
        path,
      );

      this.warnUnexpectedFiles(unexpected, path);

      // Authenticated cross-party abort detection, after the scan. A present-and-verified <peerId>-abort-<n>.json
      // is a definitive peer-abort signal, so fast-fail with a
      // PeerAbortError rather than riding to the peer-silence timeout.
      // Clearing pollerActive and returning before any further emit keeps
      // PeerAbortError the top-level error the orchestrator's catch sees. An
      // absent or unverified marker falls through and keeps polling.
      //
      // A single fully synced peer message is read first and the marker is
      // left for the next cycle: a partner that fails after sending an abort
      // frame writes its marker too, and the frame states the cause the
      // marker does not.
      //
      // Re-read every cycle; a first-cycle non-match is not cached. A
      // present-but-unverified marker is either a torn/delayed atomic write
      // (which a later cycle reads complete) or a planted forgery (which the
      // peer's genuine marker may later overwrite); caching the non-match
      // would blind the loop to both. The redundant read is bounded to
      // ABORT_MARKER_MAX_BYTES (1 KiB), so the repeat I/O is negligible.
      // A file over the read gate that no parked receive waits on is left for
      // a later cycle, as an incomplete one is, so it does not hold the
      // marker back.
      const peerMessageReady =
        messages.length === 1 &&
        messages[0].file.size >= messages[0].declaredSize &&
        (this.consumerWaitsForFrame() ||
          Math.max(messages[0].declaredSize, messages[0].file.size) <=
            this.readGateBytes());
      if (
        !peerMessageReady &&
        deps.abortArmed() &&
        (await deps.verifyPeerAbortMarker(allFiles, path, peerId))
      ) {
        this.pollerActive = false;
        deps.emit("error", new PeerAbortError());
        return;
      }

      if (messages.length > 1) {
        // Two messages selected at once is a terminal protocol violation in
        // either mode -- re-reading cannot reconcile it -- so it is a UsageError
        // that stops the poller (I5b/I6), not a retryable transport failure.
        if (deps.options().retainFiles) {
          // In retain mode the scan is filtered to a single NNN (recvSeq), so
          // two matches mean two files share one NNN -- a protocol violation or
          // directory reuse, not necessarily a separate session.
          throw new UsageError(
            `more than one message file with NNN=${this.recvSeq} from ` +
              `${redactPrivateKeyMaterial(peerId)} in ` +
              `${redactPrivateKeyMaterial(path)} - possible duplicate-NNN or ` +
              `directory reuse`,
          );
        }
        // Delete mode keeps at most one outstanding message per direction (I9),
        // so two peer messages means a concurrent session or a protocol bug.
        throw new UsageError(
          `more than one message file from ${redactPrivateKeyMaterial(peerId)} ` +
            `in ${redactPrivateKeyMaterial(path)} - are there ` +
            "other sessions using this path?",
        );
      }

      if (messages.length === 1)
        await this.consumeMessage(
          messages[0],
          peerId,
          path,
          outboundPath,
          cycle,
        );
      this.consecutiveEnoentCount = 0;
    } catch (err: unknown) {
      // Shutdown guard, by state rather than error type: close() clears
      // pollerActive synchronously before a wait parked in the delete-retry
      // backoff rejects with a ConnectionClosedError, so that rejection lands
      // here and is swallowed. A genuine error during active polling still
      // has pollerActive true (the assignments below run later), so this
      // cannot suppress a real failure, and is robust to a transport client
      // that wraps/rethrows the rejection. Limitation: stop() also clears
      // pollerActive, and today only close() calls stop(); a future caller
      // invoking stop() independently mid-poll would have a concurrent real
      // error swallowed here too.
      if (!this.pollerActive) return;
      if (
        (err as NodeJS.ErrnoException).code === "ENOENT" &&
        cycle.reachedGet
      ) {
        // TOCTOU race: list() reported the file but get() found it gone,
        // meaning the peer cleaned up between the two calls. See
        // MAX_CONSECUTIVE_ENOENT for when this stops being treated as one.
        if (++this.consecutiveEnoentCount >= MAX_CONSECUTIVE_ENOENT) {
          // Stop the poller synchronously before emitting so that the
          // finally block does not reschedule another poll. The external
          // error handler (doCleanup -> conn.stop()) is still called and
          // is safe when pollerActive is already false.
          this.pollerActive = false;
          deps.emit(
            "error",
            err instanceof Error ? err : new Error(errorMessage(err)),
          );
        } else {
          deps
            .log()
            .info(
              `[${deps.role()}] message from ${redactAndSanitizeForDisplay(peerId)} ` +
                "disappeared between list and get; " +
                (deps.options().retainFiles
                  ? "unexpected in retain mode (files are never deleted) - " +
                    "possible external interference; retrying"
                  : "assuming peer cleaned up"),
            );
        }
      } else {
        // Non-TOCTOU failure: a non-ENOENT error, or any error where
        // reachedGet is false (e.g., exists() or message parsing). A
        // delete() failure reaches here only as a terminal error; its
        // own try/catch retries a first failure once, and an
        // abort (ConnectionClosedError) is caught by the !pollerActive guard
        // above instead.
        this.consecutiveEnoentCount = 0;
        // A UsageError or ProtocolRefusalError reaching this catch is
        // terminal -- re-reading the same bytes cannot help (a fully-synced
        // message that fails to parse or validate, a partner on another wire
        // format, a body-seq/filename-NNN mismatch, or a duplicate NNN) -- so
        // the poller stops before emitting rather than reschedule and re-read
        // the same file. A failure that no later poll can get past
        // (endsRunAtOnce) stops it too. Any other error -- a transport
        // hiccup -- reschedules instead, so the never-deleted retain message
        // is reprocessed (I8).
        if (
          err instanceof UsageError ||
          err instanceof ProtocolRefusalError ||
          err instanceof UnencryptedMessageRefusedError ||
          endsRunAtOnce(err)
        )
          this.pollerActive = false;
        deps.emit(
          "error",
          err instanceof Error ? err : new Error(errorMessage(err)),
        );
      }
    } finally {
      if (this.pollerActive) {
        // Idle boundary: release the session for the inter-poll gap before
        // scheduling the next cycle, so a transport in connection-per-poll
        // mode does not hold one across an idle gap a server's
        // max-session/idle cap would drop. A no-op for the default
        // whole-exchange session and for a connectionless transport (the
        // method is absent). Runs only while the poller is still active, so
        // the last cycle before teardown does not release out from under
        // close(), which owns final session teardown. A release failure
        // must never break the loop: this reschedule runs in a bare
        // setTimeout, so swallow the failure and reschedule regardless.
        try {
          await deps.client().releaseForIdle?.();
        } catch (releaseErr: unknown) {
          deps
            .log()
            .debug(
              `[${deps.role()}] idle-boundary session release failed: ` +
                redactAndSanitizeForDisplay(errorMessage(releaseErr)),
            );
        }
        // stop() may have run during the release await above.
        if (this.pollerActive) {
          this.poller = setTimeout(() => this.poll(), deps.pollIntervalMs());
        }
      }
    }
  }

  // Resets all per-session counters and tracking to their initial state.
  // Called at the rendezvous outer catch (to allow retry on the same instance),
  // at the joiner prefix-at-dash error path, and at close() (so a closed
  // instance does not hold stale counters into a hypothetical re-open).
  resetSessionState() {
    this.seq = 0;
    this.recvSeq = 0;
    this.lastAckedNNN = -1;
    this.lastSentFile = undefined;
    this.indeterminateWrite = undefined;
    this.reconnectFailingSinceMs = undefined;
    this.warnedUnexpectedFiles.clear();
    // Clear any per-exchange inbound cap so a stale tight cap from a prior
    // exchange on a reused connection cannot reject a later one. The protocol
    // layer clears it explicitly after each single-pass reply too; this is a
    // redundant reset on a fresh session.
    this.inboundFrameCap = undefined;
    this.negotiatedEnvelopeVersion = undefined;
    this.partnerFirstFrameDelivered = false;
    this.binaryFramesRequired = false;
    this.deliveredFileBytes = [];
  }

  // Hands the consumer a message read from a file of `fileBytes` bytes.
  private deliver(data: unknown, fileBytes: number): void {
    this.deps.emit("data", data, fileBytes);
    if (this.queuedMessages !== undefined)
      this.deliveredFileBytes.push(fileBytes);
  }

  // Whether reading a message file of `fileBytes` bytes now would hold more
  // than `boundBytes` in messages the consumer has not received: the files
  // already read and queued, together with this one, may not exceed it. With
  // none queued the file is read, so no file within the bound waits for good.
  private readAheadFull(fileBytes: number, boundBytes: number): boolean {
    const queuedBytes = this.queuedFileBytes();
    if (this.deliveredFileBytes.length === 0) return false;
    return fileBytes + queuedBytes > boundBytes;
  }

  // The file bytes of the messages read and delivered that the consumer has
  // not received.
  private queuedFileBytes(): number {
    if (this.queuedMessages === undefined) return 0;
    const queued = this.queuedMessages();
    this.deliveredFileBytes.splice(
      0,
      Math.max(0, this.deliveredFileBytes.length - queued),
    );
    let heldBytes = 0;
    for (const bytes of this.deliveredFileBytes) heldBytes += bytes;
    return heldBytes;
  }

  // The consumer's count of messages it has not yet received, which bounds
  // what poll() reads ahead of it (readAheadFull), and when the receive parked
  // on the next one began to wait, undefined while none is
  // (consumerWaitsForFrame, endReceiveIfServerStaysUnreachable).
  setInboundQueueReader(
    queuedMessages: () => number,
    receiveWaitingSinceMs?: () => number | undefined,
  ): void {
    this.queuedMessages = queuedMessages;
    this.receiveWaitingSinceMs = receiveWaitingSinceMs;
  }

  // Whether the next message read is the one a parked receive waits on: no
  // message is queued ahead of it and a receive is parked. With no reader set,
  // every message read is taken as asked for.
  private consumerWaitsForFrame(): boolean {
    if (this.queuedMessages === undefined) return true;
    if (this.queuedMessages() !== 0) return false;
    return (
      this.receiveWaitingSinceMs === undefined ||
      this.receiveWaitingSinceMs() !== undefined
    );
  }

  // The most bytes the next message file may hold. A cap above the static one
  // applies only to the message a parked receive waits on, the frame the
  // consumer set it for; a message read ahead is held to the static cap.
  private readGateBytes(): number {
    const cap = this.inboundFrameCap;
    if (cap === undefined) return MAX_FRAME_SIZE_BYTES;
    return cap <= MAX_FRAME_SIZE_BYTES || this.consumerWaitsForFrame()
      ? cap
      : MAX_FRAME_SIZE_BYTES;
  }

  // The negotiated envelope version for binary frames after each party's
  // first. Only a version this build implements is accepted.
  useEnvelopeVersion(version: number): void {
    if (!OFFERED_ENVELOPE_VERSIONS.includes(version))
      throw new InternalConsistencyError(
        `FileSyncMessageLoop: envelope version ${version} is not one this ` +
          "build writes",
      );
    this.negotiatedEnvelopeVersion = version;
  }

  // From this call on, a partner JSON message is refused before its payload is
  // parsed; see MessageConnection.requireBinaryFrames.
  requireBinaryFrames(): void {
    this.binaryFramesRequired = true;
  }

  // Owns the per-exchange inbound frame cap and its clamp; the connection's
  // public setInboundFrameCap delegates here. Clamped to
  // MAX_DERIVED_FRAME_BYTES, past which a size is not an exact integer.
  setInboundFrameCap(maxBytes: number | undefined): void {
    this.inboundFrameCap =
      maxBytes === undefined
        ? undefined
        : Math.min(maxBytes, MAX_DERIVED_FRAME_BYTES);
  }

  start() {
    this.deps.log().debug(`[${this.deps.role()}] starting poller`);
    this.pollerActive = true;
    this.consecutiveEnoentCount = 0;
    this.poll();
  }

  stop() {
    this.deps.log().debug(`[${this.deps.role()}] stopping poller`);
    this.pollerActive = false;
    if (this.poller) clearTimeout(this.poller);
  }
}
