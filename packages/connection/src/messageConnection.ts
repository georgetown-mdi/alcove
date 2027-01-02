import type { Connection } from "./internal/transportConnection.ts";
import { ConnectionError, asConnectionError } from "@alcove/errors/errors";
import { MAX_WEBRTC_FRAME_BYTES } from "./binaryPackBounds.ts";
import { binaryByteLength } from "./binaryValue.ts";
import {
  failureCauseSentence,
  formatWaitDuration,
  markFailureCause,
  partnerStoppedRespondingError,
  unreadMessagesOverLimitError,
} from "@alcove/failure-causes/failureCause";
import { MAX_TIMER_MS } from "@alcove/connection-settings/promise";
import type {
  FailureCauseOfKind,
  InactivityLimit,
} from "@alcove/failure-causes/failureCause";

/**
 * Pull-based transport abstraction. A consumer drives the conversation by
 * awaiting messages in order rather than registering listeners, so there is no
 * window in which an arriving message or error can be dropped. Errors show up
 * as a rejection of the awaited {@link receive}/{@link send}, or - if the
 * failure lands between awaits - as a sticky terminal state observed by the
 * next call.
 */
export interface MessageConnection {
  /**
   * Sends one message. Rejects if the connection is already in a terminal
   * state, or if the underlying transport send fails (which also makes the
   * connection terminal).
   */
  send(data: unknown): Promise<void>;
  /**
   * Resolves with the next message in order. Resolves immediately if one has
   * already arrived; otherwise parks until the next arrival. Rejects if the
   * connection enters (or has entered) a terminal error state, or once a clean
   * close has drained all buffered messages.
   *
   * `timeoutMs` optionally bounds how long a parked receive waits for the next
   * message. The effective deadline is `min(connection-default inactivity,
   * timeoutMs)`: an override can only *shorten* the wait, never extend it past
   * the connection default (`undefined` on either side means "no bound from
   * that source"). On expiry the connection latches the same sticky terminal
   * `transport` {@link ConnectionError} the default inactivity deadline uses,
   * so every later call fails fast.
   */
  receive(timeoutMs?: number): Promise<unknown>;
  /**
   * Tears down the transport. Idempotent. Rejects only with a
   * {@link DeliveryUnconfirmedError}, once torn down, when a transport that
   * waits for the peer to confirm its last frames did not get that
   * confirmation, the connection having ended before this call included;
   * resolves otherwise, a failure of the teardown included.
   */
  close(): Promise<void>;
  /**
   * Optional: resolves once the connection reaches a terminal state, with the
   * error that ended it, and stays pending while it is open. A local
   * {@link close} resolves it with a `closed` error. Lets a caller stop local
   * work whose result can no longer be sent, such as a pass over a round's
   * records when the partner is lost.
   */
  terminated?(): Promise<ConnectionError>;
  /**
   * Optional: bound the inbound frames the underlying transport reads into
   * memory to `maxBytes`, replacing its static frame-size cap for subsequent
   * reads until cleared (`undefined` restores the default). Threaded straight
   * through any decorator to the transport read gate. A cap above the static
   * one applies only to the frame a parked {@link receive} waits on. Single-pass
   * sets it to the cap the exchanged counts derive for the frame it reads next
   * ({@link singlePassReplyByteCap}, {@link singlePassRequestByteCap}). Absent
   * on a transport that bounds its inbound path another way (the WebRTC data
   * channel, fixed at `MAX_WEBRTC_FRAME_BYTES`), where the call is a no-op.
   * See docs/spec/TRANSPORT_BOUNDS.md.
   */
  setInboundFrameCap?(maxBytes: number | undefined): void;
  /**
   * Optional: hold the inbound queue's byte bound to at least `minBytes` until
   * cleared (`undefined` restores the bound the queue was built with); it never
   * lowers the bound below that. Where the lowered bound would not have
   * admitted the frames already queued, the connection fails with the inbound
   * overflow a frame past the bound gets, drops those frames, and throws that
   * `ConnectionError`. On a connection that failed from that overflow, it
   * drops the queued frames and throws the overflow; on one that failed
   * otherwise, frames within the restored bound stay queued to be read before
   * the failure. Threaded through any decorator to the queue. The receiver of a
   * single-pass reply in parts sets it to the frames the reply cap takes
   * ({@link singlePassReplyQueueBytes}). See docs/spec/TRANSPORT_BOUNDS.md
   * ("WebRTC data-channel inbound bound").
   */
  holdInboundQueueBytes?(minBytes: number | undefined): void;
  /**
   * Optional: from this call on, refuse a JSON message whose UTF-8 text is
   * over `maxBytes` before parsing it, as a `protocol` failure that ends the
   * connection. Binary messages are not held to it. Only the encryption layer
   * implements it, so a run with no key exchange has no such limit. See
   * docs/spec/PARSED_INPUT_BOUNDS.md ("Per-message byte caps").
   */
  setInboundJsonMessageCap?(maxBytes: number): void;
  /**
   * Optional: the largest frame this connection can send or open whole, or
   * `undefined` where nothing below the runtime's own limits bounds it. The
   * encryption layer states the AEAD's limit.
   */
  frameCeilingBytes?(): number | undefined;
  /**
   * Optional: the interval at which the underlying transport polls for inbound
   * frames, or `undefined` for a transport that pushes them. A frame the peer
   * sends reaches {@link receive} up to one interval after it was written. The
   * key exchange waits on a polling transport to the connection's own
   * inactivity limit, since the partner's interval can be longer than this one.
   */
  inboundPollIntervalMs?(): number | undefined;
  /**
   * Optional: how long to give the partner to read a frame this party sent, on
   * a transport that polls, or `undefined` for one that pushes frames. It
   * follows the poll interval the partner stated, and is never over the
   * connection's inactivity limit.
   */
  partnerReadWaitMs?(): number | undefined;
  /**
   * Optional: the frame bound the partner's receive path applies, on a WebRTC
   * data channel, or `undefined` for a transport with no such bound. A round
   * sizes the parts of each PSI set it sends to it (`psiSetPartPayloadBytes`),
   * so no part is one the partner refuses on receipt. See
   * docs/spec/TRANSPORT_BOUNDS.md.
   */
  outboundWebRtcFrameBound?(): number | undefined;
  /**
   * Optional: the message-file bound the partner's file-sync read gate
   * applies, or `undefined` for a transport with no such bound. A round sizes
   * the parts of each PSI set it sends so each part's message file fits it
   * (`psiSetPartPayloadBytes`). See docs/spec/FILE_SYNC_MEMORY.md ("Round set size
   * limits").
   */
  outboundFileSyncFrameBound?(): number | undefined;
  /**
   * Optional: this party's receive ceiling, the most elements a PSI set the
   * partner sends on this connection may hold, where this party can match
   * fewer than the protocol admits (a browser tab), or `undefined` for a party
   * held to the protocol's maximum alone. An exchange states it to the partner
   * on the terms exchange, and a round holds the partner's setup or request
   * to it at the set's first part and at the element scan. See
   * docs/spec/LINKAGE_MEMORY.md ("The receive ceiling").
   */
  inboundPsiSetElementCeiling?(): number | undefined;
  /**
   * Optional: the bytes this connection adds around a binary frame of
   * `frameBytes` before the transport under it packs the frame (an encryption
   * envelope), or 0 when absent. The figure never falls as the frame grows, so
   * a sender sizing a frame to either bound above takes it at the bound and
   * subtracts it from the bound.
   */
  outboundFrameOverheadBytes?(frameBytes: number): number;
  /**
   * Optional: the envelope version the key exchange negotiated, which the
   * transport writes on each binary frame after this party's first and
   * requires on each partner frame after the partner's first, a JSON frame
   * being written and read at version 1. A transport whose frames
   * hold no envelope version (WebRTC) omits it. See docs/spec/FILE_SYNC.md
   * ("Message body format").
   */
  useEnvelopeVersion?(version: number): void;
  /**
   * Optional: from this call on, the transport refuses a partner frame that
   * is not binary before parsing it, as a `security` failure. The encryption
   * layer calls it on taking over the connection, since it refuses such a
   * frame itself. A transport that parses no frame before handing it up omits
   * it. See docs/spec/FILE_SYNC.md ("Message body format").
   */
  requireBinaryFrames?(): void;
  /**
   * Optional: marks the last frame sent as one the peer will not read, such
   * as a reply to a peer that stopped as it sent the frame replied to, so
   * {@link close} does not wait for the peer to consume it. A transport whose
   * close does not wait on the peer omits it.
   */
  markLastSentUnread?(): void;
  /**
   * Optional: states that the peer has read every message sent so far, which
   * its answer to the last one shows, until the next {@link send}. Where the
   * connection then ends before {@link close} is called, close does not report
   * the last message as unconfirmed.
   */
  markAllSentRead?(): void;
  /**
   * Optional: once a {@link send} has rejected, whether any of its message may
   * have been handed to the partner: a piece of it given to the channel, or its
   * file put under the name the partner reads. True where that cannot be told,
   * and false for a message that never reached the transport. Read off the
   * connection and not the rejection, since whatever ends the connection
   * rejects the send with its own error.
   */
  failedSendMayHaveArrived?(): boolean;
  /**
   * Optional: whether the two parties on this connection send each other
   * still-working frames through the PSI phase (the WebRTC data channel and
   * the WebSocket relay), or `false` where they do not (file-sync). See
   * docs/spec/WEBRTC_TRANSPORT.md ("The wait through a partner's PSI step").
   */
  exchangesStillWorkingFrames?(): boolean;
  /**
   * Optional: marks the partner as running PSI steps it sends no sign of, until
   * cleared (`undefined`). A parked {@link receive} and a send's hand-off wait
   * `waitMs` in place of the connection's own default inactivity budget where
   * that is shorter; a budget the operator set is used as given. A connection
   * whose operator can set no budget reports a wait that runs out as the
   * `partner-stopped-responding` cause. An exchange over file-sync sets it to
   * `partnerStepWaitMs`. See docs/spec/FILE_SYNC_RUN.md ("The wait through a
   * partner's PSI step").
   */
  setPartnerStepWait?(waitMs: number | undefined): void;
  /**
   * Optional: from this call on, a parked {@link receive} also fails when
   * `ms` pass with no inbound bytes, each part of a frame that arrives
   * restarting it; `undefined` clears it. The inactivity budget still bounds
   * each whole frame beside it. The PSI phase arms it on the partner's first
   * still-working frame.
   */
  armPartnerSilenceBound?(ms: number | undefined): void;
  /**
   * Optional: the byte length of the next queued inbound message as the
   * transport delivered it, or `undefined` while none is queued or the next
   * is not binary.
   */
  nextQueuedMessageBytes?(): number | undefined;
}

/** The members of {@link MessageConnection} a connection may omit. */
export type OptionalConnectionMember = {
  [K in keyof MessageConnection]-?: object extends Pick<MessageConnection, K>
    ? K
    : never;
}[keyof MessageConnection];

/**
 * Every optional member of {@link MessageConnection}, marked by where a
 * {@link QueuedMessageConnection} takes it from: `"forward"` from the
 * transport's hook of the same name, which a transport with no use for it
 * omits, and `"override"` from the connection itself or a layer over it, with
 * no transport hook. A member added to the interface fails to compile here
 * until it is marked, and then at each site built over this table.
 */
export const OPTIONAL_CONNECTION_MEMBERS = {
  terminated: "override",
  setInboundFrameCap: "forward",
  holdInboundQueueBytes: "override",
  setInboundJsonMessageCap: "override",
  frameCeilingBytes: "override",
  inboundPollIntervalMs: "forward",
  partnerReadWaitMs: "forward",
  outboundWebRtcFrameBound: "forward",
  outboundFileSyncFrameBound: "forward",
  inboundPsiSetElementCeiling: "forward",
  outboundFrameOverheadBytes: "override",
  useEnvelopeVersion: "forward",
  requireBinaryFrames: "forward",
  markLastSentUnread: "forward",
  markAllSentRead: "override",
  failedSendMayHaveArrived: "forward",
  exchangesStillWorkingFrames: "forward",
  setPartnerStepWait: "forward",
  armPartnerSilenceBound: "override",
  nextQueuedMessageBytes: "override",
} as const satisfies Record<OptionalConnectionMember, "forward" | "override">;

/** The members {@link OPTIONAL_CONNECTION_MEMBERS} marks `"forward"`. */
export type ForwardedConnectionMember = {
  [
    K in OptionalConnectionMember
  ]: (typeof OPTIONAL_CONNECTION_MEMBERS)[K] extends "forward" ? K : never;
}[OptionalConnectionMember];

/**
 * The clause a timed-out wait of `ms` states its limit in, after the time
 * waited; empty for a limit no source is named for.
 */
export function inactivityLimitClause(
  limit: InactivityLimit | undefined,
  ms: number,
  setting: string,
): string {
  switch (limit) {
    case "setting":
    case "setting-under-record-counts":
      return ` (the limit ${setting} sets)`;
    case "record-counts":
      return (
        ` (${formatWaitDuration(ms)}, the wait set from the two parties' ` +
        "record counts)"
      );
    case undefined:
      return "";
  }
}

/** The transport's interface to push inbound events into the queue. */
export interface TransportControls {
  /**
   * Enqueue one inbound message (or hand it to a parked
   * {@link MessageConnection.receive}). `receivedBytes` is the length the
   * transport read the message from -- the frame's wire bytes, or the message
   * file's -- which the queue charges against its byte capacity whatever the
   * message decoded to. A value that is not a non-negative integer fails the
   * connection.
   */
  deliver: (message: unknown, receivedBytes: number) => void;
  /**
   * Latch an abnormal terminal error and tear the transport down; idempotent
   * after the first call (a later {@link fail}/{@link finish} no-ops). A frame
   * already buffered when this fires is still drained by
   * {@link MessageConnection.receive} before the error is reported (the
   * abnormal-tail rule); only frames that arrive after the latch are dropped.
   */
  fail: (error: ConnectionError) => void;
  /**
   * Half-close: latch a terminal error to report once any buffered messages
   * have been drained by {@link MessageConnection.receive}, and tear the
   * transport down now so an abandoned half-close cannot leak it. If the queue
   * is already empty it behaves exactly like {@link fail}. Idempotent once any
   * terminal state is reached.
   *
   * Kept distinct from {@link fail} as a named transition - a clean remote
   * close versus an abnormal drop - so a future close-capable transport can map
   * its clean-close signal here. Behaviorally the two converge: a buffered
   * frame is drained ahead of either terminal error, so a clean close arriving
   * with the peer's final frame still queued returns that frame first either
   * way.
   */
  finish: (error: ConnectionError) => void;
  /**
   * A part of a message arrived and was kept toward the whole: restarts the
   * partner-silence bound ({@link MessageConnection.armPartnerSilenceBound})
   * of a parked {@link MessageConnection.receive}, and nothing else.
   */
  inboundProgress: () => void;
  /**
   * How many delivered messages wait in the queue for a
   * {@link MessageConnection.receive}. A transport that reads inbound frames
   * on its own schedule holds off reading while they hold too much.
   */
  queuedMessages: () => number;
  /**
   * When the {@link MessageConnection.receive} waiting for the next message
   * began to wait, by `Date.now()`; undefined while none waits. A transport
   * reading on its own schedule tells the frame the consumer waits on from one
   * it reads ahead by it, and times a lost server against it.
   */
  receiveWaitingSinceMs: () => number | undefined;
  /**
   * Whether a message was sent that the peer is not known to have read
   * ({@link MessageConnection.markAllSentRead}).
   */
  sentMayBeUnread: () => boolean;
}

/**
 * The transport-specific operations the queue drives, and a hook for each
 * member {@link OPTIONAL_CONNECTION_MEMBERS} marks `"forward"`, as
 * {@link MessageConnection} states it. A transport with no use for a member
 * omits its hook, and the connection's member then reports nothing or does
 * nothing.
 */
interface TransportHooks extends Pick<
  MessageConnection,
  ForwardedConnectionMember
> {
  /**
   * Hands a message to the transport. Resolution means the message has been
   * accepted locally for delivery (buffered, or durably written), NOT that the
   * peer has received it - there is no acknowledgement at this layer. Code must
   * not infer peer receipt from this resolving; final-frame delivery is
   * guaranteed by the {@link TransportHooks.close} contract below - a durable
   * `send` or a flushing clean close, depending on the transport. See
   * docs/spec/WEBRTC_TRANSPORT.md ("Message delivery and teardown").
   */
  send: (data: unknown) => void | Promise<void>;
  /**
   * Tears down the transport. `options.flush` is set on an explicit clean
   * close ({@link MessageConnection.close}) and unset on error teardown (via
   * {@link TransportControls.fail}). A transport that buffers outbound writes
   * should drain them before closing when `flush` is set, so a final frame
   * still in flight is not lost, and close immediately otherwise; a transport
   * without an outbound buffer may ignore it.
   *
   * For a buffering transport this `flush` is the delivery contract's
   * critical half: because {@link TransportHooks.send} resolves on local
   * hand-off, not on peer delivery, such a transport's final frame is
   * guaranteed only by the flush on a clean close. A transport whose `send` is
   * durable (its write outlives the connection) has nothing in flight and may
   * ignore `flush`. Every transport must satisfy one of these two; see
   * docs/spec/WEBRTC_TRANSPORT.md ("Message delivery and teardown").
   */
  close: (options?: { flush?: boolean }) => void | Promise<void>;
  /**
   * Runs on the first {@link MessageConnection.close} of a connection that had
   * already ended, its teardown run without a flush. A transport whose flushing
   * close waits for the peer's confirmation reports here, as that close does, a
   * message that {@link TransportControls.sentMayBeUnread} and that neither the
   * peer's clean close nor an acknowledgement confirmed. A transport with a
   * durable `send` omits it.
   */
  closeAfterEnd?: () => void;
  /**
   * Run once after wiring is complete; safe to call {@link TransportControls}
   * here.
   */
  start?: () => void;
  /** {@link Connection.unconfirmedEntryPeerHello}, read when a wait runs out. */
  unconfirmedEntryPeerHello?: () => string | undefined;
}

type TransportConnect = (controls: TransportControls) => TransportHooks;

interface Waiter {
  resolve: (message: unknown) => void;
  reject: (error: ConnectionError) => void;
  // Per-receive deadline override (see MessageConnection.receive). Combined
  // with the connection default via min() when arming the idle timer.
  timeoutMs?: number;
  sinceMs: number;
}

// One in-flight send()'s liveness guard: the ref'd timer bounding its transport
// hand-off and the rejecter that settles its awaited promise. A terminal
// transition rejects every guard (see failSends), so a hand-off that orphans
// exactly as the connection goes terminal cannot leave the awaited send()
// hanging with the timer swept but the promise unsettled.
interface SendGuard {
  timer: ReturnType<typeof setTimeout>;
  reject: (error: ConnectionError) => void;
}

// Generous upper bound on unconsumed inbound messages, to bound memory, not a
// tuning setting. A partner's still-working frames, one per 30 s, queue behind
// a data frame this side has not read, so a reader that falls hours behind a
// partner following the protocol meets it as well as a partner flooding it.
const DEFAULT_CAPACITY = 1024;

/**
 * The frames the largest PSI set any receiver admits takes on a WebRTC
 * connection: `psiSetByteBound` at `MAX_PSI_DECODE_ELEMENTS`, sent in parts
 * sized to {@link MAX_WEBRTC_FRAME_BYTES} under the encryption envelope.
 * packages/psi/test/messageConnection.test.ts holds it to the part count
 * `psiSetParts` sends.
 * @internal
 */
export const MAX_PSI_SET_WEBRTC_FRAMES = 4;

/**
 * The frames the largest PSI set a browser party admits takes on a WebRTC
 * connection: `psiSetByteBound` at `BROWSER_PSI_SET_MAX_ELEMENTS`, the receive
 * ceiling it states. The same test holds it as it holds
 * {@link MAX_PSI_SET_WEBRTC_FRAMES}.
 */
export const BROWSER_PSI_SET_WEBRTC_FRAMES = 2;

/**
 * The most a partner sends with no receive between: under count-only, round
 * r's response (its parts, at most this party's own request's) then round
 * r+1's setup in parts and its index table, one frame, each frame at most
 * `frameBytes`. `setupFrames` is the parts of the largest setup this party
 * admits.
 * @internal
 */
export function countOnlyRunAheadBytes(
  setupFrames: number,
  frameBytes: number = MAX_WEBRTC_FRAME_BYTES,
): number {
  return (MAX_PSI_SET_WEBRTC_FRAMES + setupFrames + 1) * frameBytes;
}

/**
 * The most bytes of frames the inbound queue holds unconsumed, each charged
 * the length it was received at: the longest run of frames a partner sends
 * without waiting for a reply that the protocol's set maximum bounds, the
 * count-only crossing (round r's response, then round r+1's setup and index
 * table), each frame at most {@link MAX_WEBRTC_FRAME_BYTES}. The single-pass
 * reply in parts, its setup, response and tail back to back, is bounded by
 * the agreed counts instead, so its receiver raises the bound to the reply
 * cap's frames while it reads the reply
 * ({@link MessageConnection.holdInboundQueueBytes}). A frame arriving at an
 * empty queue or at a waiting receive is admitted whatever its size. See
 * docs/spec/TRANSPORT_BOUNDS.md ("WebRTC data-channel inbound bound").
 */
export const DEFAULT_QUEUE_BYTE_CAPACITY = countOnlyRunAheadBytes(
  MAX_PSI_SET_WEBRTC_FRAMES,
);

/**
 * {@link DEFAULT_QUEUE_BYTE_CAPACITY} for a browser party, whose receive
 * ceiling holds a partner's setup to {@link BROWSER_PSI_SET_WEBRTC_FRAMES}.
 */
export const BROWSER_QUEUE_BYTE_CAPACITY = countOnlyRunAheadBytes(
  BROWSER_PSI_SET_WEBRTC_FRAMES,
);

function inboundByteBoundOverflow(byteCapacity: number): ConnectionError {
  return unreadMessagesOverLimitError({
    limit: "bytes",
    limitBytes: byteCapacity,
  });
}

// What an in-memory pipe charges a message, which this process sent itself:
// a binary message's length, and nothing for any other.
function inMemoryMessageBytes(message: unknown): number {
  return binaryByteLength(message) ?? 0;
}

// Maximum time a parked receive() will wait for the next inbound message
// before the connection is failed as a silent-peer transport drop.
// fromEventConnection arms it for a caller that names no timeout, so every
// transport built through that bridge is bounded (pinned in
// messageConnection.test.ts); the lower-level QueuedMessageConnection leaves it
// unset (no deadline) unless a caller opts in.
export const DEFAULT_INACTIVITY_TIMEOUT_MS = 120_000;

// The failures a parked receive's own deadline raised: the peer-silence case,
// told apart from every other `transport`-kind failure by identity rather than
// by message text.
const receiveDeadlineFailures = new WeakSet<ConnectionError>();

/**
 * Whether `error` is the failure a parked {@link MessageConnection.receive}'s
 * deadline raised -- the connection's inactivity bound or the caller's
 * `timeoutMs` override firing with no message -- rather than any other
 * `transport`-kind failure, such as a transport refusal or a dropped link.
 */
export function isReceiveDeadlineFailure(error: unknown): boolean {
  return error instanceof ConnectionError && receiveDeadlineFailures.has(error);
}

/**
 * The terminal lifecycle of a {@link QueuedMessageConnection} as a single
 * source of truth: `undefined` is the only non-terminal (open) state, and every
 * transition into one of these terminal states runs transport teardown
 * ({@link TransportHooks.close}) exactly once. Each method derives its terminal
 * behavior from this one field rather than from independently-maintained flags,
 * so a new terminal condition cannot leave a stale per-method guard behind.
 *
 * - `draining`: a half-close ({@link TransportControls.finish}) latched a
 *   deferred error while frames were still buffered; teardown has already run.
 *   {@link QueuedMessageConnection.receive} keeps draining the queue and the
 *   final drain promotes this to `failed`.
 * - `failed`: an abnormal terminal error ({@link TransportControls.fail}, a
 *   promoted `draining` error, or a failed send); `error` is reported by
 *   `receive`/`send` once the queue is drained.
 * - `closed`: a local {@link MessageConnection.close}.
 */
type TerminalState =
  | { readonly kind: "draining"; readonly error: ConnectionError }
  | { readonly kind: "failed"; readonly error: ConnectionError }
  | { readonly kind: "closed" };

/**
 * The shared {@link MessageConnection} implementation: a bounded inbound FIFO
 * plus a single sticky {@link TerminalState}. A transport supplies its
 * `send`/`close` (and an optional `start`) via the `connect` callback, and
 * pushes inbound events through the {@link TransportControls} it receives. Used
 * by both {@link fromEventConnection} and {@link createMessagePipe}.
 */
export class QueuedMessageConnection
  implements
    MessageConnection,
    Required<Pick<MessageConnection, ForwardedConnectionMember>>
{
  private readonly queue: Array<unknown> = [];
  private readonly queueBytes: Array<number> = [];
  private queuedBytes = 0;
  private readonly waiters: Array<Waiter> = [];
  private readonly capacity: number;
  private readonly builtByteCapacity: number;
  private byteCapacity: number;
  private readonly inactivityTimeoutMs: number | undefined;
  private readonly inactivityTimeoutIsDefault: boolean;
  private partnerStepWaitMs: number | undefined;
  private partnerSilenceBoundMs: number | undefined;
  private partnerSilenceTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly inactivityTimeoutSetting: string | undefined;
  private readonly hooks: TransportHooks;
  // Single source of truth for the terminal lifecycle; undefined means open.
  // Every transition into a terminal state runs transport teardown exactly
  // once (see {@link TerminalState}).
  private state: TerminalState | undefined;
  private sentUnread = false;
  private failedSendReachedTransport = false;
  private closedAfterEnd = false;
  // The error a frame past the byte bound failed the connection with, compared
  // by identity against the latched one.
  private byteOverflow: ConnectionError | undefined;
  // Armed while a receive() is parked with an empty queue; fires a terminal
  // transport failure if the peer stays silent past inactivityTimeoutMs.
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  // In-flight send()s, each with the ref'd timer bounding its transport hand-off
  // and the rejecter that settles its awaited promise. The idle timer above
  // covers only a parked receive(); this covers the sender's encrypt-then-send
  // window, where no receive() is parked, so a mid-exchange drop in that window
  // cannot drain the event loop with the send unsettled. See sendWithLiveness. A
  // set (not a single handle) so a terminal path settles every in-flight send,
  // even though lockstep parks at most one at a time.
  private readonly pendingSends = new Set<SendGuard>();
  private readonly terminal: Promise<ConnectionError>;
  private settleTerminal!: (error: ConnectionError) => void;

  constructor(
    connect: TransportConnect,
    options?: {
      capacity?: number;
      byteCapacity?: number;
      inactivityTimeoutMs?: number;
      inactivityTimeoutIsDefault?: boolean;
      inactivityTimeoutSetting?: string;
    },
  ) {
    this.capacity = options?.capacity ?? DEFAULT_CAPACITY;
    this.builtByteCapacity =
      options?.byteCapacity ?? DEFAULT_QUEUE_BYTE_CAPACITY;
    this.byteCapacity = this.builtByteCapacity;
    this.inactivityTimeoutMs = options?.inactivityTimeoutMs;
    this.inactivityTimeoutIsDefault =
      options?.inactivityTimeoutIsDefault ?? false;
    this.inactivityTimeoutSetting = options?.inactivityTimeoutSetting;
    this.terminal = new Promise((resolve) => {
      this.settleTerminal = resolve;
    });
    this.hooks = connect({
      deliver: (message, receivedBytes) => this.deliver(message, receivedBytes),
      fail: (error) => this.fail(error),
      finish: (error) => this.finish(error),
      inboundProgress: () => {
        if (this.partnerSilenceTimer === undefined) return;
        this.disarmPartnerSilence();
        this.armPartnerSilence();
      },
      queuedMessages: () => this.queue.length,
      receiveWaitingSinceMs: () => this.waiters[0]?.sinceMs,
      sentMayBeUnread: () => this.sentUnread,
    });
    this.hooks.start?.();
  }

  private armIdle(): void {
    this.armPartnerSilence();
    if (this.idleTimer !== undefined || this.waiters.length === 0) return;
    // Effective deadline = min(connection default, head waiter's override).
    // undefined on either side means "no bound from that source"; if both are
    // undefined there is no deadline to arm. Reading the head waiter (rather
    // than a single stored value) keeps this correct if more than one receive
    // is ever parked at once; lockstep callers only ever park one.
    const connectionMs = this.inactivityBudgetMs();
    const overrideMs = this.waiters[0].timeoutMs;
    const ms =
      connectionMs === undefined
        ? overrideMs
        : overrideMs === undefined
          ? connectionMs
          : Math.min(connectionMs, overrideMs);
    if (ms === undefined) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      const stopped = this.partnerStoppedInStep(ms);
      if (stopped !== undefined) {
        receiveDeadlineFailures.add(stopped);
        this.fail(stopped);
        return;
      }
      const deadline = this.noMessageArrived(ms);
      receiveDeadlineFailures.add(deadline);
      this.fail(deadline);
    }, ms);
  }

  private inactivityBudgetMs(): number | undefined {
    const own = this.inactivityTimeoutMs;
    return own === undefined ||
      this.partnerStepWaitMs === undefined ||
      !this.inactivityTimeoutIsDefault
      ? own
      : Math.max(own, this.partnerStepWaitMs);
  }

  // The failure of a parked receive that ran out after `ms`. The transport is
  // asked for an unconfirmed hello here rather than at construction, since only
  // the rendezvous settles it.
  private noMessageArrived(ms: number): ConnectionError {
    const limit = this.inactivityLimit(ms);
    const hello = this.hooks.unconfirmedEntryPeerHello?.();
    const cause: FailureCauseOfKind<"inactivity-limit-reached"> = {
      kind: "inactivity-limit-reached",
      wait: "message",
      waitedMs: ms,
      ...(limit !== undefined ? { limit } : {}),
      ...(limit === "setting" && this.inactivityTimeoutIsDefault
        ? { replacesMatchingWait: true }
        : {}),
      ...(hello !== undefined ? { unconfirmedHello: true } : {}),
    };
    return markFailureCause(
      new ConnectionError(
        failureCauseSentence(cause),
        "transport",
        hello === undefined
          ? undefined
          : { cause: new Error(`hello file found at start: ${hello}`) },
      ),
      cause,
    );
  }

  // The failure of a wait that ran the connection's whole budget while the
  // partner may be in a PSI step. A connection whose operator can set that
  // budget states the limit reached instead, which its remedy changes.
  private partnerStoppedInStep(ms: number): ConnectionError | undefined {
    return this.partnerStepWaitMs === undefined ||
      this.inactivityTimeoutSetting !== undefined ||
      ms !== this.inactivityBudgetMs()
      ? undefined
      : partnerStoppedRespondingError(ms);
  }

  // Names a limit only for a wait the connection's own limit set, not a
  // shorter per-call override, and only where the operator can set that limit.
  private inactivityLimit(ms: number): InactivityLimit | undefined {
    if (
      this.inactivityTimeoutSetting === undefined ||
      ms !== this.inactivityBudgetMs()
    )
      return undefined;
    if (ms !== this.inactivityTimeoutMs) return "record-counts";
    return this.partnerStepWaitMs !== undefined && this.partnerStepWaitMs > ms
      ? "setting-under-record-counts"
      : "setting";
  }

  private inactivityLimitClause(ms: number): string {
    return this.inactivityTimeoutSetting === undefined
      ? ""
      : inactivityLimitClause(
          this.inactivityLimit(ms),
          ms,
          this.inactivityTimeoutSetting,
        );
  }

  private armPartnerSilence(): void {
    const ms = this.partnerSilenceBoundMs;
    if (
      ms === undefined ||
      this.partnerSilenceTimer !== undefined ||
      this.waiters.length === 0
    )
      return;
    this.partnerSilenceTimer = setTimeout(() => {
      this.partnerSilenceTimer = undefined;
      const silence = partnerStoppedRespondingError(ms);
      receiveDeadlineFailures.add(silence);
      this.fail(silence);
    }, ms);
  }

  private disarmPartnerSilence(): void {
    clearTimeout(this.partnerSilenceTimer);
    this.partnerSilenceTimer = undefined;
  }

  private disarmIdle(): void {
    this.disarmPartnerSilence();
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  // Races the transport hand-off against the same inactivity budget that bounds
  // a parked receive(), so a mid-exchange drop during send is a terminal
  // transport error, not a process that ends first. Nothing else holds the event loop
  // open during a send: `armIdle` early-returns while no receive() is parked,
  // and every per-operation transport deadline that would otherwise reject an
  // orphaned write (the CLI SFTP adapter's 60 s upload window, file-sync's
  // whole-exchange budget) is `.unref()`'d by design, so without this timer the
  // loop would drain and the process would end before any of them could fire
  // (see docs/spec/TRANSPORT_LIVENESS.md, "Whole-exchange budget").
  //
  // One ref'd timer, held only while the hand-off is outstanding, keeps the
  // loop open long enough for a faster `.unref()`'d per-operation deadline to
  // fire first with its own transport-specific cause; absent such a deadline it
  // rejects the send itself on expiry so the awaited call returns instead of
  // orphaning. It settles the instant the hand-off settles, and every terminal
  // path (fail/finish/close, via failSends) also rejects any still-outstanding
  // send -- not merely clears its timer -- so an orphaned hand-off cannot leave
  // the awaited send() hanging and no timer survives to keep a healthy process
  // alive at teardown.
  private sendWithLiveness(data: unknown): Promise<void> {
    const handoff = Promise.resolve(this.hooks.send(data));
    const ms = this.inactivityBudgetMs();
    // No configured budget (the low-level QueuedMessageConnection used without a
    // deadline, e.g. createMessagePipe): no liveness bound, exactly as a parked
    // receive() gets none there.
    if (ms === undefined) return handoff;
    return new Promise<void>((resolve, reject) => {
      const guard: SendGuard = {
        timer: setTimeout(() => {
          this.pendingSends.delete(guard);
          reject(
            this.partnerStoppedInStep(ms) ??
              new ConnectionError(
                `an outgoing message was not accepted for sending within ` +
                  `${ms} ms${this.inactivityLimitClause(ms)}; the ` +
                  "connection to the partner appears to have been lost",
                "transport",
              ),
          );
        }, ms),
        reject,
      };
      this.pendingSends.add(guard);
      handoff.then(
        (value) => {
          this.settleSend(guard);
          resolve(value);
        },
        (err: unknown) => {
          this.settleSend(guard);
          reject(err);
        },
      );
    });
  }

  // Clear one send's guard when its own hand-off settles (resolved, or rejected
  // by the transport). delete() returning false means the guard timer already
  // fired, or a terminal path already swept it, so there is nothing to clear.
  private settleSend(guard: SendGuard): void {
    if (this.pendingSends.delete(guard)) clearTimeout(guard.timer);
  }

  // Reject every in-flight send with the terminal error and clear its guard.
  // Called by every terminal transition (fail/finish/close) so a hand-off still
  // outstanding when the connection goes terminal -- orphaned, with nothing left
  // to settle its own then() -- has its awaited send() rejected here rather than
  // left hanging with the ref'd guard swept but the promise unsettled (driven in
  // messageConnection.test.ts). The send-side twin of rejectWaiters.
  private failSends(error: ConnectionError): void {
    const guards = this.pendingSends;
    if (guards.size === 0) return;
    for (const guard of [...guards]) {
      guards.delete(guard);
      clearTimeout(guard.timer);
      guard.reject(error);
    }
  }

  private rejectWaiters(error: ConnectionError): void {
    const pending = this.waiters.splice(0, this.waiters.length);
    for (const waiter of pending) waiter.reject(error);
  }

  // deliver() is the consumer of FileSyncConnection's "data" event in
  // production (bridged via fromEventConnection's onData closure). It MUST NOT
  // throw synchronously on any failure mode it handles, including the inbound
  // overflow below, which latches a non-throwing fail() rather than throwing.
  // FileSyncConnection's retain-mode poll() advances recvSeq only after
  // emit("data", ...) returns, so a synchronous throw here would re-poll the
  // same never-deleted message until inactivity_timeout_ms (docs/spec/FILE_SYNC.md I8).
  // messageConnection.test.ts pins this non-throwing contract.
  private deliver(message: unknown, receivedBytes: number): void {
    // Ignore inbound once any terminal state is reached: a `draining` half-close
    // drains exactly what was buffered at close time and accepts nothing new,
    // while `failed`/`closed` accept nothing. PeerJS can still emit after a
    // close, but the `data` listener is already removed by then, so for that
    // transport this is defense in depth.
    if (this.state !== undefined) return;
    // A transport that hands over a message without the length it read the
    // message from would leave the message uncharged.
    if (!Number.isSafeInteger(receivedBytes) || receivedBytes < 0) {
      this.fail(
        new ConnectionError(
          "the transport delivered a message without the length it was " +
            "received at",
          "usage",
        ),
      );
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      // A message just arrived: the peer is alive, so reset the idle clock,
      // re-arming only if another receive is still parked behind this one.
      this.disarmIdle();
      waiter.resolve(message);
      this.armIdle();
      return;
    }
    if (this.queue.length >= this.capacity) {
      this.fail(
        unreadMessagesOverLimitError({
          limit: "messages",
          limitMessages: this.capacity,
        }),
      );
      return;
    }
    if (
      this.queue.length > 0 &&
      this.queuedBytes + receivedBytes > this.byteCapacity
    ) {
      this.byteOverflow = inboundByteBoundOverflow(this.byteCapacity);
      this.fail(this.byteOverflow);
      return;
    }
    this.queue.push(message);
    this.queueBytes.push(receivedBytes);
    this.queuedBytes += receivedBytes;
  }

  private fail(error: ConnectionError): void {
    if (this.state !== undefined) return;
    this.state = { kind: "failed", error };
    this.settleTerminal(error);
    this.disarmIdle();
    this.failSends(error);
    this.rejectWaiters(error);
    // Best-effort teardown; we are already failing, so swallow its outcome. No
    // flush: an error means the link is already unusable.
    void Promise.resolve(this.hooks.close()).catch(() => {});
  }

  // Half-close: latch a terminal error to be reported only after the queue
  // drains, so a clean remote close that may have left the peer's final frame
  // queued returns that frame before failing. fail() is the abnormal
  // counterpart; both tear the transport down at call time.
  private finish(error: ConnectionError): void {
    // Idempotent once any terminal state is reached: a second finish() (a
    // duplicate transport close, or a transport that finishes on both a close
    // and a timeout), or a fail()/close() that already ran, must not overwrite
    // the first transition.
    if (this.state !== undefined) return;
    if (this.queue.length === 0) {
      // Nothing buffered to drain (a parked waiter implies an empty queue), so
      // there is nothing to wait for: fail now, exactly like fail().
      this.fail(error);
      return;
    }
    // Frames remain buffered: hold them and the deferred error in `draining` for
    // receive() to drain, but tear the transport down now (F2). Eager teardown
    // means an abandoned half-close - never drained, never closed - cannot leak
    // the transport's listeners/channel. The deferred error is promoted to
    // `failed` by receive() once the queue empties; teardown does not run again.
    this.state = { kind: "draining", error };
    this.settleTerminal(error);
    // A defensive no-op here (a non-empty queue implies no parked waiter, so the
    // idle timer cannot be armed), kept so every terminal transition uniformly
    // disarms idle and a future reachable-with-timer path stays correct.
    // Rejecting the in-flight sends is not defensive: a peer half-close can land
    // while this side still has a send in flight, and that send must reject (as
    // the deferred error) rather than hang -- the peer has gone, so it can never
    // complete.
    this.disarmIdle();
    this.failSends(error);
    // No flush: a half-close means the peer has gone, so there is nothing to
    // drain outbound to.
    void Promise.resolve(this.hooks.close()).catch(() => {});
  }

  receive(timeoutMs?: number): Promise<unknown> {
    // Drain already-arrived frames before exposing any terminal state: a frame
    // that reached the queue before the connection went terminal is returned
    // ahead of the terminal error or close, uniformly across transports and
    // orderings (a clean half-close, an abnormal drop, or a capacity overflow).
    // Safe because deliver() only ever enqueues complete, parsed frames, and a
    // security/replay check runs at the protocol layer on this output, never as
    // a transport control latched behind a queued frame.
    if (this.queue.length > 0) {
      const message = this.queue.shift();
      this.queuedBytes -= this.queueBytes.shift() ?? 0;
      // The just-drained frame was the last one a half-close was waiting on:
      // promote the deferred error to `failed`. Teardown already ran at finish()
      // time, so this is a pure state transition.
      if (this.state?.kind === "draining" && this.queue.length === 0) {
        this.state = { kind: "failed", error: this.state.error };
      }
      return Promise.resolve(message);
    }
    // Queue empty: report the terminal state, if any. An explicit close is a
    // usage error; `failed`/`draining` report the latched/deferred error.
    if (this.state !== undefined) {
      return this.state.kind === "closed"
        ? Promise.reject(new ConnectionError("connection closed", "usage"))
        : Promise.reject(this.state.error);
    }
    return new Promise<unknown>((resolve, reject) => {
      this.waiters.push({
        resolve,
        reject,
        timeoutMs,
        sinceMs: Date.now(),
      });
      this.armIdle();
    });
  }

  async send(data: unknown): Promise<void> {
    this.failedSendReachedTransport = false;
    // Reject on any terminal state. An explicit close is local misuse;
    // `failed`/`draining` report the terminal error - the peer is gone (a
    // half-close has latched an error behind still-buffered inbound frames), so
    // reject rather than write into the void.
    if (this.state !== undefined) {
      if (this.state.kind === "closed")
        throw new ConnectionError(
          "cannot send on a closed connection",
          "usage",
        );
      throw this.state.error;
    }
    this.sentUnread = true;
    try {
      await this.sendWithLiveness(data);
    } catch (err) {
      this.failedSendReachedTransport = true;
      const error = asConnectionError(err, "transport");
      this.fail(error);
      throw error;
    }
  }

  async close(): Promise<void> {
    // Idempotent, and a no-op once any terminal state is reached: fail() and
    // finish() each already ran teardown, so re-running it - or overwriting
    // their error with a generic close - would be wrong. A close() during a
    // pending drain simply returns, leaving `draining` to promote its deferred
    // error on the final receive(). What is left is the report of a last
    // message nobody confirmed, which that teardown had no caller to give to.
    if (this.state !== undefined) {
      if (this.state.kind === "closed" || this.closedAfterEnd) return;
      this.closedAfterEnd = true;
      this.hooks.closeAfterEnd?.();
      return;
    }
    this.state = { kind: "closed" };
    this.disarmIdle();
    // A send or receive in flight when this explicit close lands did nothing
    // wrong, so reject each as "closed" (a cancelled operation), not "usage"
    // (caller misuse). Rejecting the in-flight send -- rather than only clearing
    // its guard -- is what stops a cancelled exchange (e.g. a signal-driven close
    // arriving mid-send) from leaving an awaited send() hanging when its hand-off
    // orphans; it also releases the ref'd guard, so no timer holds the loop open
    // at teardown.
    const cancelled = new ConnectionError("connection closed", "closed");
    this.settleTerminal(cancelled);
    this.failSends(cancelled);
    this.rejectWaiters(cancelled);
    // Explicit close: ask the transport to drain buffered outbound writes
    // before tearing down. fail() closes without flush, since an error means
    // the link is already unusable.
    await this.hooks.close({ flush: true });
  }

  terminated(): Promise<ConnectionError> {
    return this.terminal;
  }

  // Forward a per-exchange inbound frame cap to the transport, when it supports
  // one. A transport that bounds its inbound path another way (the WebRTC data
  // channel) supplies no hook, so this is a no-op there -- the caller's
  // `setInboundFrameCap?.()` is optional precisely so it can degrade silently.
  setInboundFrameCap(maxBytes: number | undefined): void {
    this.hooks.setInboundFrameCap?.(maxBytes);
  }

  // Frames queued under a raised bound that the lowered one would not have
  // admitted are refused here, as deliver() refuses a frame past the bound,
  // and dropped, so they are not held through the work that follows. On a
  // connection that failed from that overflow, the queued frames are dropped
  // and the overflow is raised, so a frame read later cannot report another
  // cause. On one that failed otherwise, frames within the lowered bound stay
  // for receive(), which reads the frames the partner sent before the failure;
  // when the queued frames exceed it, all of them are dropped and the
  // connection's own failure is raised, not a fresh overflow.
  holdInboundQueueBytes(minBytes: number | undefined): void {
    this.byteCapacity = Math.max(this.builtByteCapacity, minBytes ?? 0);
    const failure =
      this.state?.kind === "failed" || this.state?.kind === "draining"
        ? this.state.error
        : undefined;
    const overflowed = failure !== undefined && failure === this.byteOverflow;
    if (
      !overflowed &&
      (this.queue.length <= 1 || this.queuedBytes <= this.byteCapacity)
    )
      return;
    const error = failure ?? inboundByteBoundOverflow(this.byteCapacity);
    this.queue.splice(0);
    this.queueBytes.splice(0);
    this.queuedBytes = 0;
    this.fail(error);
    throw error;
  }

  inboundPollIntervalMs(): number | undefined {
    return this.hooks.inboundPollIntervalMs?.();
  }

  partnerReadWaitMs(): number | undefined {
    return this.hooks.partnerReadWaitMs?.();
  }

  outboundWebRtcFrameBound(): number | undefined {
    return this.hooks.outboundWebRtcFrameBound?.();
  }

  outboundFileSyncFrameBound(): number | undefined {
    return this.hooks.outboundFileSyncFrameBound?.();
  }

  inboundPsiSetElementCeiling(): number | undefined {
    return this.hooks.inboundPsiSetElementCeiling?.();
  }

  useEnvelopeVersion(version: number): void {
    this.hooks.useEnvelopeVersion?.(version);
  }

  requireBinaryFrames(): void {
    this.hooks.requireBinaryFrames?.();
  }

  markLastSentUnread(): void {
    this.hooks.markLastSentUnread?.();
  }

  markAllSentRead(): void {
    this.sentUnread = false;
  }

  failedSendMayHaveArrived(): boolean {
    return (
      this.failedSendReachedTransport &&
      (this.hooks.failedSendMayHaveArrived?.() ?? true)
    );
  }

  exchangesStillWorkingFrames(): boolean {
    return this.hooks.exchangesStillWorkingFrames?.() ?? false;
  }

  setPartnerStepWait(waitMs: number | undefined): void {
    this.partnerStepWaitMs =
      waitMs === undefined ? undefined : Math.min(waitMs, MAX_TIMER_MS);
    this.hooks.setPartnerStepWait?.(this.partnerStepWaitMs);
    if (this.waiters.length === 0) return;
    this.disarmIdle();
    this.armIdle();
  }

  armPartnerSilenceBound(ms: number | undefined): void {
    this.partnerSilenceBoundMs =
      ms === undefined ? undefined : Math.min(Math.max(1, ms), MAX_TIMER_MS);
    this.disarmPartnerSilence();
    this.armPartnerSilence();
  }

  nextQueuedMessageBytes(): number | undefined {
    return this.queue.length === 0
      ? undefined
      : binaryByteLength(this.queue[0]);
  }
}

/**
 * Bridges an existing event-based {@link Connection} into a pull-based
 * {@link MessageConnection}. The `data`/`error` listeners are attached for the
 * connection's whole lifetime, so - unlike per-phase listener registration -
 * there is no gap in which a message or error can be dropped. A pre-attach
 * buffered error (the gap `takeBufferedError` exists to cover) is drained once
 * on start.
 *
 * A parked {@link MessageConnection.receive} is bounded by an inactivity
 * deadline (default {@link DEFAULT_INACTIVITY_TIMEOUT_MS}, overridable via
 * `inactivityTimeoutMs`): if the peer sends nothing within the window the
 * connection fails as a `transport` error, tagged with the
 * `inactivity-limit-reached` cause, rather than hanging the exchange.
 *
 * `inactivityTimeoutIsDefault` states that `inactivityTimeoutMs` is a default
 * and not the operator's, which lets the exchange wait longer through a
 * partner's PSI step ({@link MessageConnection.setPartnerStepWait}).
 *
 * `inactivityTimeoutSetting` is the name the operator sets the inactivity
 * deadline by (a config key), quoted in the send timeout message when the
 * connection's own limit set the wait. The receive timeout's cause states that
 * limit only where this is given.
 *
 * `inboundPsiSetElementCeiling` is the most values this party accepts in one
 * PSI set ({@link MessageConnection.inboundPsiSetElementCeiling}), which a
 * browser party gives.
 */
export function fromEventConnection(
  conn: Connection,
  options?: {
    capacity?: number;
    byteCapacity?: number;
    inactivityTimeoutMs?: number;
    inactivityTimeoutIsDefault?: boolean;
    inactivityTimeoutSetting?: string;
    inboundPsiSetElementCeiling?: number;
  },
): MessageConnection {
  return new QueuedMessageConnection(
    (controls) => {
      const onData = (data: unknown, receivedBytes?: number) =>
        controls.deliver(data, receivedBytes ?? Number.NaN);
      const onError = (err: unknown) =>
        controls.fail(asConnectionError(err, "transport"));
      conn.on("data", onData);
      conn.on("error", onError);
      conn.setInboundQueueReader?.(
        controls.queuedMessages,
        controls.receiveWaitingSinceMs,
      );
      // Each forwarded member the transport may implement, bound to `conn` so
      // it keeps its receiver through the hook; one the transport lacks leaves
      // its hook undefined.
      const forwarded = {
        setInboundFrameCap: conn.setInboundFrameCap?.bind(conn),
        inboundPollIntervalMs: conn.inboundPollIntervalMs?.bind(conn),
        partnerReadWaitMs: conn.partnerReadWaitMs?.bind(conn),
        outboundFileSyncFrameBound: conn.outboundFileSyncFrameBound?.bind(conn),
        useEnvelopeVersion: conn.useEnvelopeVersion?.bind(conn),
        requireBinaryFrames: conn.requireBinaryFrames?.bind(conn),
        markLastSentUnread: conn.markLastSentUnread?.bind(conn),
        failedSendMayHaveArrived: conn.failedSendMayHaveArrived?.bind(conn),
        setPartnerStepWait: conn.setPartnerStepWait?.bind(conn),
      } satisfies Record<
        Extract<ForwardedConnectionMember, keyof Connection>,
        unknown
      >;
      return {
        ...forwarded,
        unconfirmedEntryPeerHello: () => conn.unconfirmedEntryPeerHello,
        inboundPsiSetElementCeiling: () => options?.inboundPsiSetElementCeiling,
        send: (data) => conn.send(data),
        close: () => {
          conn.removeListener("data", onData);
          conn.removeListener("error", onError);
          return conn.close();
        },
        start: () => {
          const buffered = conn.takeBufferedError();
          if (buffered !== undefined)
            controls.fail(asConnectionError(buffered, "transport"));
        },
      };
    },
    {
      capacity: options?.capacity,
      byteCapacity: options?.byteCapacity,
      inactivityTimeoutMs:
        options?.inactivityTimeoutMs ?? DEFAULT_INACTIVITY_TIMEOUT_MS,
      inactivityTimeoutIsDefault: options?.inactivityTimeoutIsDefault,
      inactivityTimeoutSetting: options?.inactivityTimeoutSetting,
    },
  );
}

/**
 * Reads the error that ended `conn`, or undefined while it is open or where it
 * reports no terminal state ({@link MessageConnection.terminated}). The reading
 * changes only between turns of the event loop.
 */
export function connectionEndReader(
  conn: MessageConnection,
): () => ConnectionError | undefined {
  let ended: ConnectionError | undefined;
  void conn.terminated?.().then((error) => {
    ended = error;
  });
  return () => ended;
}

/**
 * Minimal structural schema type accepted by {@link receiveParsed}: anything
 * with a `parse` method that returns the validated value or throws. Both Zod
 * schemas and hand-written validators satisfy it, so this helper does not pin a
 * specific Zod version.
 */
interface ParseSchema<T> {
  parse(value: unknown): T;
}

/**
 * Validates an already-received value with `schema.parse`, throwing a
 * {@link ConnectionError} of kind `"protocol"` (the peer sent a frame that
 * violates the message contract) on failure, preserving the validator's error
 * as the `cause`.
 *
 * This is the parse half of {@link receiveParsed}, factored out for the
 * send-before-parse sites that must receive a frame, send an acknowledgement,
 * then parse -- and so cannot fold the receive and the parse into one call.
 * Routing those sites through it means a malformed final frame gets the same
 * clean `"protocol"` error there as everywhere else, instead of the validator's
 * raw throw escaping bare -- including the call-stack-overflow half of a Zod
 * `RangeError` built over a pathological-count payload, which this wrap
 * catches directly. The "Invalid string length" half is not thrown here at
 * all: the `ZodError` message builds lazily, so it fires only where the
 * cause's message is later read.
 */
export function parseOrProtocolError<T>(
  schema: ParseSchema<T>,
  raw: unknown,
): T {
  try {
    return schema.parse(raw);
  } catch (e) {
    throw new ConnectionError(
      "received a message that failed schema validation",
      "protocol",
      { cause: e },
    );
  }
}

/**
 * Awaits the next message on `conn` and validates it with `schema.parse`. On a
 * parse failure this always throws a {@link ConnectionError} of kind
 * `"protocol"` (the peer sent a frame that violates the message contract),
 * preserving the validator's error as the `cause`.
 *
 * No timeout argument: the connection's own inactivity deadline applies. This
 * is the shared receive-and-validate path for every consumer whose only
 * parse-failure response is "fail as a protocol violation". Sites that must run
 * a custom abort, or send an outbound frame before parsing, call
 * {@link MessageConnection.receive} and parse inline (via
 * {@link parseOrProtocolError}) instead.
 */
export async function receiveParsed<T>(
  conn: MessageConnection,
  schema: ParseSchema<T>,
): Promise<T> {
  return parseOrProtocolError(schema, await conn.receive());
}

/**
 * Creates a connected in-memory pair of {@link MessageConnection}s. Messages
 * sent on one side are delivered asynchronously to the other; closing one side
 * causes a `transport` {@link ConnectionError} on the other. Intended for
 * tests and local protocol exercises. No inactivity budget applies unless
 * `inactivityTimeoutMs` is given, and the two ends exchange still-working
 * frames only where `stillWorkingFrames` is set.
 * @internal
 */
export function createMessagePipe(options?: {
  capacity?: number;
  byteCapacity?: number;
  inactivityTimeoutMs?: number;
  inactivityTimeoutIsDefault?: boolean;
  stillWorkingFrames?: boolean;
}): [MessageConnection, MessageConnection] {
  const link: { a?: TransportControls; b?: TransportControls } = {};
  const peerClosed = () =>
    new ConnectionError("peer closed the connection", "transport");
  const stillWorking =
    options?.stillWorkingFrames === true
      ? { exchangesStillWorkingFrames: () => true }
      : {};

  const a = new QueuedMessageConnection((controls) => {
    link.a = controls;
    return {
      ...stillWorking,
      send: (data) => {
        queueMicrotask(() => link.b?.deliver(data, inMemoryMessageBytes(data)));
      },
      close: () => link.b?.fail(peerClosed()),
    };
  }, options);

  const b = new QueuedMessageConnection((controls) => {
    link.b = controls;
    return {
      ...stillWorking,
      send: (data) => {
        queueMicrotask(() => link.a?.deliver(data, inMemoryMessageBytes(data)));
      },
      close: () => link.a?.fail(peerClosed()),
    };
  }, options);

  return [a, b];
}
