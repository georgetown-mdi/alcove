import { INACTIVITY_TIMEOUT_KEY } from "@alcove/connection-settings/connection";
import { QueuedMessageConnection } from "@alcove/connection/messageConnection";
import { RELAY_REDIAL_INTERVAL_MS } from "@alcove/core/connection/relayFallback";
import { packCloseSentinel } from "@alcove/core/connection/peerjsWire";
import { fittedCauseLink } from "@alcove/core/connection/transportOperationBounds";
import {
  ConnectionError,
  asConnectionError,
  chainDetailCauses,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";
import { toStreamCount } from "@alcove/cli-contract";
import {
  WEBSOCKET_RELAY_PROOF_MAX_TTL_SECONDS,
  buildWebSocketRelayProof,
} from "@alcove/relay-protocol/websocketRelayProof";
import {
  WebSocketRelayCloseCode,
  webSocketRelayCloseName,
  webSocketRelayRedialsOn,
} from "@alcove/relay-protocol/websocketRelayCloseCodes";

import { INVITATION_RELAY_SETTING_REMEDY } from "../../failureRemedy";
import { framedTransport, sendCutError } from "./framedTransport";
import {
  DEFAULT_CLOSE_FLUSH_TIMEOUT_MS,
  DEFAULT_WEBRTC_INACTIVITY_TIMEOUT_MS,
  finalFrameUnconfirmed,
  SEND_WINDOW_BYTES,
  SEND_WINDOW_LOW_BYTES,
} from "./webrtcMessageConnection";
import {
  DEFAULT_CHANNEL_OPEN_TIMEOUT_MS,
  DEFAULT_RENDEZVOUS_TIMEOUT_MS,
} from "./weriftPeer";

import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { ParkedRelay } from "@alcove/core/connection/relayFallback";
import type { BoundedInboundFrames } from "@alcove/core/connection/webrtcInboundBounds";
import type {
  FailureCause,
  FailureCauseOfKind,
  RelaySource,
} from "@alcove/failure-causes/failureCause";
import type { RendezvousRole } from "@alcove/relay-protocol/rendezvousRoles";

/**
 * The CLI's transport over the WebSocket relay (docs/spec/WEBSOCKET_RELAY.md,
 * The command-line client) as a {@link MessageConnection}: one socket to the
 * relay at a time, a hello proving the exchange's relay key, a start the caller
 * may hold back until the run chooses the relay, and then the WebRTC
 * transport's framing as binary messages the relay forwards unread -- the same
 * chunk envelopes, the same bounded reassembler, the same send window, and the
 * same close sentinel (docs/spec/WEBRTC_TRANSPORT.md, Framing). It runs on
 * Node's own WebSocket client, which answers the relay's pings and sends none
 * of its own.
 *
 * A clean close sends the sentinel and waits for the partner's close to reach
 * this socket through the relay: TCP acknowledges a message to the relay, not
 * to the partner, so that close is the one delivery signal there is (the
 * limit when both close at once: the spec's Delivery bullet). The relay forwards a party's close code 1000 as 1000, so this
 * side closes with 1000 only on a clean close and with
 * {@link RELAY_ABANDON_CLOSE_CODE} on any other end, and a partner never
 * reads a failure as delivery.
 */

/** What a relay socket is dialed with, resolved before anything is dialed. */
export interface WebSocketRelayDial {
  /** The relay's `wss://` address. */
  url: string;
  /** Whether the connection's own `websocket_relay` or the invitation named it. */
  source: RelaySource;
  /** The exchange id the relay key is enrolled under. */
  exchangeId: string;
  /** The exchange's relay key, as 64 lowercase hex characters. */
  relayKey: string;
  role: RendezvousRole;
  /**
   * The run's key file shows a run that stopped between the two saves of a
   * rotation: it holds a previous secret, or a rotation-in-flight marker. A
   * relay refusing this side's proof may then hold the key of the secret only
   * the partner saved, or only this side did.
   */
  afterCutRotation?: boolean;
}

/** What a caller can vary about a relay connection. */
export interface WebSocketRelayConnectionOptions {
  /**
   * How long the relay may take to pair this side with its partner, counted
   * from the first dial across every socket after it; the rendezvous budget.
   */
  rendezvousTimeoutMs?: number;
  /** Ends the rendezvous budget no later than this. */
  arrivalDeadline?: Date;
  /**
   * The wait for the partner's start once the relay has paired this side and
   * this side has sent its own; the channel-open budget.
   */
  channelOpenTimeoutMs?: number;
  inactivityTimeoutMs?: number;
  closeFlushTimeoutMs?: number;
  /** Ends the dial early, closing the socket. */
  signal?: AbortSignal;
  /**
   * Called before each dial after the first. An error it resolves with fails
   * the relay, and nothing more is dialed. A rejection, a check that could not
   * be made, is followed by another call {@link RELAY_REDIAL_INTERVAL_MS} later
   * in place of the dial, and is the relay's failure where the rendezvous
   * budget ends first.
   */
  beforeRedial?: () => Promise<ConnectionError | undefined>;
  /** Tests, and the relay check, which watches each socket's close through it. */
  socketFactory?: (url: string) => WebSocket;
  /** Tests only. */
  now?: () => Date;
  /** Tests only. */
  openTimeoutMs?: number;
  /** Tests only. */
  redialIntervalMs?: number;
  /** Tests only. */
  sendWindowBytes?: number;
  /** Tests only. */
  sendWindowLowBytes?: number;
  /** Tests only. */
  sendWindowPollMs?: number;
  /** Tests only, to lower the reassembler's limits. */
  inboundFrames?: () => BoundedInboundFrames;
}

/** Longest the socket's TCP, TLS and WebSocket handshakes may take. */
const RELAY_OPEN_TIMEOUT_MS = 30_000;

/**
 * Longest an answering close waits for the relay to complete it, so the close
 * frame that confirms delivery to the partner leaves this host.
 */
const CLOSE_ANSWER_TIMEOUT_MS = 10_000;

/**
 * How often a send waiting on the window re-reads `bufferedAmount`, which a
 * WebSocket raises no event for.
 */
const SEND_WINDOW_POLL_MS = 10;

/**
 * The close code this side ends a pairing with on anything but a clean close.
 * The relay closes the partner with 4000 on any code but 1000.
 */
export const RELAY_ABANDON_CLOSE_CODE = 4000;

const WEBSOCKET_OPEN = 1;
const WEBSOCKET_CLOSING = 2;
const WEBSOCKET_CLOSED = 3;

/**
 * The hello frame a party sends first: its role, the exchange id its relay key
 * is enrolled under, and a proof of that key made at `now`
 * (docs/spec/WEBSOCKET_RELAY.md, The hello).
 *
 * @internal exported for testing
 */
export async function webSocketRelayHello(
  dial: WebSocketRelayDial,
  now: Date,
): Promise<string> {
  const proof = await buildWebSocketRelayProof({
    relayKey: dial.relayKey,
    role: dial.role,
    ttlSeconds: WEBSOCKET_RELAY_PROOF_MAX_TTL_SECONDS,
    now,
  });
  return JSON.stringify({
    type: "hello",
    exchangeId: dial.exchangeId,
    role: dial.role,
    proof: new TextDecoder().decode(proof.message),
    tag: Buffer.from(proof.tag).toString("hex"),
  });
}

const START_FRAME = JSON.stringify({ type: "start" });

// The longest control frame the relay sends, `{"type":"paired"}`: a longer text
// frame is refused before it is parsed.
const MAX_RELAY_CONTROL_FRAME_LENGTH = JSON.stringify({
  type: "paired",
}).length;

/** Label the relay's address takes a cause link of its own under. */
const RELAY_ADDRESS_LINK_LABEL = "WebSocket relay address: ";

/**
 * An error of `ErrorClass` stating the catalog's sentence for `cause`, tagged
 * with it, with the address of the relay at `url` as its cause link. A
 * `protocol` one is marked as stating its own next step, so the CLI states the
 * cause's remedy beneath it in place of the partner-refusal step.
 */
function relayFailure<E extends ConnectionError>(
  ErrorClass: new (
    message: string,
    kind: "transport" | "protocol",
    options: ErrorOptions,
  ) => E,
  cause: FailureCause,
  url: string,
  kind: "transport" | "protocol" = "transport",
): E {
  const error = markFailureCause(
    new ErrorClass(failureCauseSentence(cause), kind, {
      cause: chainDetailCauses([
        fittedCauseLink(RELAY_ADDRESS_LINK_LABEL, url),
      ]),
    }),
    cause,
  );
  return kind === "protocol" ? markStatesItsOwnNextStep(error) : error;
}

/** A refusal of an expired proof, holding the relay's clock. */
class ProofExpiredRefusal extends ConnectionError {
  relayNowSeconds: number | undefined;
}

/**
 * The failure a message the relay sends before the exchange starts becomes,
 * where this side does not take that message at that point.
 */
export class UnexpectedRelayMessageError extends ConnectionError {}

/** The relay a failure is about: its address, and which side set it. */
type RelayAddress = Pick<WebSocketRelayDial, "url" | "source">;

function relayKeyRefused(
  { url, source }: RelayAddress,
  state: FailureCauseOfKind<"relay-key-refused">["state"],
): ConnectionError {
  return relayFailure(
    ConnectionError,
    { kind: "relay-key-refused", state, relaySource: source },
    url,
  );
}

function relayConnectionFailed(
  { url, source }: RelayAddress,
  failure: Exclude<
    FailureCauseOfKind<"relay-connection-failed">["failure"],
    "lost"
  >,
): ConnectionError {
  return relayFailure(
    ConnectionError,
    { kind: "relay-connection-failed", relaySource: source, failure },
    url,
    failure === "refused-message" ? "protocol" : "transport",
  );
}

function relayConnectionLost(
  { url, source }: RelayAddress,
  code: number,
): ConnectionError {
  return relayFailure(
    ConnectionError,
    {
      kind: "relay-connection-failed",
      relaySource: source,
      failure: "lost",
      closeCode: toStreamCount(code),
    },
    url,
  );
}

/**
 * The failure a relay close before the exchange starts becomes, on a socket
 * that had `opened` or not: the catalog's sentence for the cause the code
 * states. After a cut rotation ({@link WebSocketRelayDial.afterCutRotation}) a
 * refused proof is the state docs/spec/WEBSOCKET_RELAY.md, "A one-sided
 * allocation", describes, where replacing the relay key would refuse the
 * partner instead. The close reason is read only as a 4005's time, never shown.
 *
 * @internal exported for testing
 */
export function relayRefusalError(
  relay: RelayAddress,
  code: number,
  reason: string,
  { afterCutRotation = false, opened = true } = {},
): ConnectionError {
  const { url } = relay;
  const name = webSocketRelayCloseName(code);
  switch (name) {
    case "notEnrolled":
      return relayKeyRefused(relay, "not-enrolled");
    case "proofRefused":
      return relayKeyRefused(
        relay,
        afterCutRotation ? "other-key-after-rotation" : "other-key",
      );
    case "proofExpired": {
      const refusal = relayFailure(
        ProofExpiredRefusal,
        { kind: "relay-proof-expired" },
        url,
      );
      refusal.relayNowSeconds = /^(0|[1-9][0-9]{0,15})$/.test(reason)
        ? Number(reason)
        : undefined;
      return refusal;
    }
    case "roleTaken":
      return relayFailure(
        ConnectionError,
        { kind: "role-taken", at: "relay" },
        url,
      );
    case "relayFull":
      return relayConnectionFailed(relay, "full");
    case "internalError":
      return relayConnectionFailed(relay, "proof-not-checked");
    case "goingAway":
      return relayConnectionFailed(relay, "shut-down");
    case "normal":
    case "partnerEnded":
      return relayFailure(
        ConnectionError,
        { kind: "partner-left-before-start", at: "relay" },
        url,
      );
    case "idle":
      return relayConnectionFailed(relay, "idle");
    case "queueLimit":
      return relayConnectionFailed(relay, "partner-stopped-receiving");
    case "helloTimeout":
      return relayConnectionFailed(relay, "hello-timed-out");
    case "tooManyFragments":
    case "messageTooBig":
    case "helloMalformed":
    case "unexpectedMessage":
    case "controlFrameLimit":
      return relayConnectionFailed(relay, "refused-message");
    case undefined:
      return opened
        ? relayConnectionLost(relay, code)
        : relayConnectionFailed(relay, "no-connection");
    default: {
      const unhandled: never = name;
      return unhandled;
    }
  }
}

/** The failure a relay close after the exchange has started becomes. */
function relayDropError(relay: RelayAddress, code: number): ConnectionError {
  switch (code) {
    case WebSocketRelayCloseCode.partnerEnded:
      return relayConnectionFailed(relay, "partner-dropped");
    case WebSocketRelayCloseCode.idle:
      return relayConnectionFailed(relay, "idle");
    case WebSocketRelayCloseCode.queueLimit:
      return relayConnectionFailed(relay, "partner-stopped-receiving");
    case WebSocketRelayCloseCode.goingAway:
      return relayConnectionFailed(relay, "shut-down");
    default:
      return relayConnectionLost(relay, code);
  }
}

/** The relay control frame a text message holds, or undefined for any other. */
function controlFrameType(text: string): "paired" | "start" | undefined {
  if (text.length > MAX_RELAY_CONTROL_FRAME_LENGTH) return undefined;
  let value: unknown;
  try {
    value = parseBoundedJson(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== "type") return undefined;
  const { type } = value as { type: unknown };
  return type === "paired" || type === "start" ? type : undefined;
}

/** What {@link parkWebSocketRelay} returns: core's parked relay. */
export type ParkedWebSocketRelay = ParkedRelay;

/**
 * Dial the relay and send the hello, holding this side's start until
 * {@link ParkedRelay.start}. Until the exchange begins, a close the spec lists
 * (docs/spec/WEBSOCKET_RELAY.md, The command-line client), or a partner that
 * does not answer this side's start within the channel-open budget, is
 * followed by a new socket {@link RELAY_REDIAL_INTERVAL_MS} later, while the
 * rendezvous budget lasts. A proof the relay refuses as expired is made again
 * once on the relay's clock, which its refusal states, and every later proof
 * on that clock too.
 */
export function parkWebSocketRelay(
  dial: WebSocketRelayDial,
  options: WebSocketRelayConnectionOptions = {},
): ParkedWebSocketRelay {
  return new RelayParking(dial, options);
}

/**
 * Dial the relay, send the hello and the start, and resolve with the
 * {@link MessageConnection} once the relay has paired this side with its
 * partner and passed on the partner's start: {@link parkWebSocketRelay} with
 * the start sent at once.
 *
 * @throws {ConnectionError} if the relay cannot be reached, refuses the hello,
 *   or the partner does not arrive or start within its budget.
 */
export function openWebSocketRelayMessageConnection(
  dial: WebSocketRelayDial,
  options: WebSocketRelayConnectionOptions = {},
): Promise<MessageConnection> {
  return parkWebSocketRelay(dial, options).start();
}

/**
 * The failure an expired refusal becomes after the first, which stated the
 * relay's clock: a proof made on that clock refused too (`used`), so this
 * computer's clock is not the cause, or no proof could be made at it
 * (`unusable`), as when a proof time falls past the last date a JavaScript
 * `Date` can hold.
 */
function proofExpiredOnRelayClockError(
  url: string,
  relayClock: "used" | "unusable",
): ConnectionError {
  return relayFailure(
    ConnectionError,
    { kind: "relay-proof-expired", relayClock },
    url,
  );
}

/** This side's proof could not be made on this computer's own clock. */
function clockBefore1970Error(): ConnectionError {
  return new ConnectionError(
    "This device's clock reads a time before 1970. Set it to the correct " +
      "time, then run the exchange again.",
    "transport",
  );
}

/** The relay's address is one no socket can be opened to. */
function relayAddressRefusedError(
  { url, source }: RelayAddress,
  cause: unknown,
): ConnectionError {
  const step =
    source === "own"
      ? "Check connection.websocket_relay, then run the exchange again."
      : INVITATION_RELAY_SETTING_REMEDY;
  return new ConnectionError(
    `The WebSocket relay's address cannot be used. ${step}`,
    "usage",
    {
      cause: chainDetailCauses(
        [fittedCauseLink(RELAY_ADDRESS_LINK_LABEL, url)],
        cause,
      ),
    },
  );
}

/** One socket of a {@link RelayParking}, from its dial until it closes or starts. */
interface RelaySocket {
  socket: WebSocket;
  /** `connecting` until it opens and sends its hello. */
  phase: "connecting" | "awaiting-pair" | "paired";
  startSent: boolean;
  /** The wait for the socket to open, then for the partner's start. */
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Set once the exchange has started, to take every later message. */
  forwarding: RelayForwarding | undefined;
  /** Clears the timer and removes the open and close listeners. */
  detachSetup: () => void;
  /** {@link detachSetup}, and removes the message listener too. */
  detach: () => void;
}

const cancelledError = (): ConnectionError =>
  new ConnectionError(
    "the connection to the WebSocket relay was stopped",
    "closed",
  );

class RelayParking implements ParkedRelay {
  readonly url: string;
  paired = false;
  partnerStarted = false;
  unanswered = false;
  failure: ConnectionError | undefined;

  private state: "dialing" | "open" | "failed" | "closed" = "dialing";
  private startRequested = false;
  private starting:
    | {
        promise: Promise<MessageConnection>;
        resolve: (connection: MessageConnection) => void;
        reject: (error: ConnectionError) => void;
      }
    | undefined;
  private current: RelaySocket | undefined;
  private lastRefusal: ConnectionError | undefined;
  /** Why the last `beforeRedial` rejected, until one resolves. */
  private redialCheckFailure: ConnectionError | undefined;
  private firstDial = true;
  private rendezvousEnded = false;
  private clockCorrected = false;
  private clockOffsetMs = 0;
  private readonly rendezvousTimer: ReturnType<typeof setTimeout>;
  private redialTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly onAbort = (): void => this.fail(cancelledError());

  constructor(
    private readonly dial: WebSocketRelayDial,
    private readonly options: WebSocketRelayConnectionOptions,
  ) {
    this.url = dial.url;
    this.rendezvousTimer = setTimeout(
      () => this.onRendezvousEnd(),
      Math.min(
        options.rendezvousTimeoutMs ?? DEFAULT_RENDEZVOUS_TIMEOUT_MS,
        Math.max(
          0,
          (options.arrivalDeadline?.getTime() ?? Infinity) - Date.now(),
        ),
      ),
    );
    const { signal } = options;
    if (signal?.aborted) {
      this.fail(cancelledError());
      return;
    }
    signal?.addEventListener("abort", this.onAbort, { once: true });
    void this.dialSocket();
  }

  onChange(listener: () => void): () => void {
    if (this.state === "closed") return () => {};
    const call = (): void => listener();
    this.listeners.add(call);
    return () => this.listeners.delete(call);
  }

  start(): Promise<MessageConnection> {
    if (this.starting !== undefined) return this.starting.promise;
    let resolve!: (connection: MessageConnection) => void;
    let reject!: (error: ConnectionError) => void;
    const promise = new Promise<MessageConnection>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    this.starting = { promise, resolve, reject };
    if (this.state === "failed" && this.failure !== undefined)
      reject(this.failure);
    else if (this.state === "closed") reject(cancelledError());
    else {
      this.startRequested = true;
      const current = this.current;
      if (current !== undefined && current.phase !== "connecting")
        this.sendStart(current);
    }
    return promise;
  }

  close(): void {
    if (this.state !== "dialing") return;
    this.state = "closed";
    this.listeners.clear();
    this.teardown(
      this.current?.startSent === true
        ? RELAY_ABANDON_CLOSE_CODE
        : WebSocketRelayCloseCode.normal,
    );
    this.paired = false;
    this.partnerStarted = false;
    this.starting?.reject(cancelledError());
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private async dialSocket(): Promise<void> {
    if (this.firstDial) this.firstDial = false;
    else {
      let refusal: ConnectionError | undefined;
      try {
        refusal = await this.options.beforeRedial?.();
      } catch (err) {
        if (this.state !== "dialing") return;
        this.redialCheckFailure = asConnectionError(err, "transport");
        this.scheduleDial();
        return;
      }
      if (this.state !== "dialing") return;
      this.redialCheckFailure = undefined;
      if (refusal !== undefined) {
        this.fail(refusal);
        return;
      }
    }
    const now = (this.options.now ?? (() => new Date()))();
    const proofTime = new Date(now.getTime() + this.clockOffsetMs);
    if (!this.clockCorrected && !(proofTime.getTime() >= 0)) {
      this.fail(clockBefore1970Error());
      return;
    }
    let hello: string;
    try {
      hello = await webSocketRelayHello(this.dial, proofTime);
    } catch (err) {
      this.fail(
        this.clockCorrected
          ? proofExpiredOnRelayClockError(this.url, "unusable")
          : asConnectionError(err, "transport"),
      );
      return;
    }
    if (this.state !== "dialing") return;
    let socket: WebSocket;
    try {
      socket = (this.options.socketFactory ?? ((url) => new WebSocket(url)))(
        this.url,
      );
    } catch (err) {
      this.fail(relayAddressRefusedError(this.dial, err));
      return;
    }
    socket.binaryType = "arraybuffer";
    const onOpen = (): void => this.onOpen(current, hello);
    const onMessage = (event: MessageEvent): void => {
      if (current.forwarding !== undefined)
        current.forwarding.onMessage(event.data);
      else this.onMessage(current, event);
    };
    const onClose = (event: CloseEvent): void => this.onClose(current, event);
    const current: RelaySocket = {
      socket,
      phase: "connecting",
      startSent: false,
      timer: setTimeout(
        () => this.onOpenExpired(current),
        this.options.openTimeoutMs ?? RELAY_OPEN_TIMEOUT_MS,
      ),
      forwarding: undefined,
      detachSetup: () => {
        clearTimeout(current.timer);
        socket.removeEventListener("open", onOpen);
        socket.removeEventListener("close", onClose);
      },
      detach: () => {
        current.detachSetup();
        socket.removeEventListener("message", onMessage);
      },
    };
    this.current = current;
    socket.addEventListener("open", onOpen);
    socket.addEventListener("message", onMessage);
    socket.addEventListener("close", onClose);
  }

  private onOpen(current: RelaySocket, hello: string): void {
    clearTimeout(current.timer);
    current.phase = "awaiting-pair";
    current.socket.send(hello);
    if (this.startRequested) this.sendStart(current);
  }

  private sendStart(current: RelaySocket): void {
    if (current.startSent) return;
    current.startSent = true;
    current.socket.send(START_FRAME);
    if (current.phase !== "paired") return;
    if (this.partnerStarted) this.open(current);
    else this.armStartWait(current);
  }

  private armStartWait(current: RelaySocket): void {
    clearTimeout(current.timer);
    current.timer = setTimeout(
      () => this.onStartUnanswered(current),
      this.options.channelOpenTimeoutMs ?? DEFAULT_CHANNEL_OPEN_TIMEOUT_MS,
    );
  }

  /** Only the hello and the start have been sent on this pairing, so another
   * may take its place (docs/spec/WEBSOCKET_RELAY.md, A partner that does not
   * answer). */
  private onStartUnanswered(current: RelaySocket): void {
    this.unanswered = true;
    this.paired = false;
    this.abandonSocket(current, this.partnerNotStarted());
    if (this.state === "dialing") this.notify();
  }

  private partnerNotStarted(): ConnectionError {
    return relayConnectionFailed(this.dial, "partner-not-started");
  }

  private onMessage(current: RelaySocket, event: MessageEvent): void {
    const type =
      typeof event.data === "string" ? controlFrameType(event.data) : undefined;
    if (current.phase === "awaiting-pair" && type === "paired") {
      current.phase = "paired";
      this.paired = true;
      this.lastRefusal = undefined;
      if (current.startSent) this.armStartWait(current);
      this.notify();
      return;
    }
    if (
      current.phase === "paired" &&
      type === "start" &&
      !this.partnerStarted
    ) {
      this.partnerStarted = true;
      if (current.startSent) this.open(current);
      this.notify();
      return;
    }
    this.fail(
      relayFailure(
        UnexpectedRelayMessageError,
        {
          kind: "relay-connection-failed",
          relaySource: this.dial.source,
          failure: "unexpected-message",
        },
        this.url,
        "protocol",
      ),
    );
  }

  private onClose(current: RelaySocket, event: CloseEvent): void {
    current.detach();
    this.current = undefined;
    const wasPaired = this.paired;
    this.paired = false;
    this.partnerStarted = false;
    const refusal = relayRefusalError(this.dial, event.code, event.reason, {
      afterCutRotation: this.dial.afterCutRotation === true,
      opened: current.phase !== "connecting",
    });
    if (refusal instanceof ProofExpiredRefusal) {
      const relayNowMs =
        refusal.relayNowSeconds === undefined
          ? Number.NaN
          : new Date(refusal.relayNowSeconds * 1000).getTime();
      if (this.clockCorrected) {
        this.fail(proofExpiredOnRelayClockError(this.url, "used"));
      } else if (Number.isNaN(relayNowMs) || this.rendezvousEnded) {
        this.fail(refusal);
      } else {
        this.clockCorrected = true;
        const now = (this.options.now ?? (() => new Date()))();
        this.clockOffsetMs = relayNowMs - now.getTime();
        void this.dialSocket();
      }
      return;
    }
    if (!webSocketRelayRedialsOn(event.code)) {
      this.fail(refusal);
      return;
    }
    this.redial(refusal);
    if (wasPaired && this.state === "dialing") this.notify();
  }

  private onOpenExpired(current: RelaySocket): void {
    this.abandonSocket(current, relayNotAnsweredError(this.dial));
  }

  private abandonSocket(current: RelaySocket, reason: ConnectionError): void {
    current.detach();
    this.current = undefined;
    current.socket.close(RELAY_ABANDON_CLOSE_CODE);
    this.redial(reason);
  }

  private redial(refusal: ConnectionError): void {
    this.lastRefusal = refusal;
    if (this.rendezvousEnded) {
      this.fail(refusal);
      return;
    }
    this.scheduleDial();
  }

  private scheduleDial(): void {
    this.redialTimer = setTimeout(() => {
      this.redialTimer = undefined;
      void this.dialSocket();
    }, this.options.redialIntervalMs ?? RELAY_REDIAL_INTERVAL_MS);
  }

  private onRendezvousEnd(): void {
    this.rendezvousEnded = true;
    if (this.state !== "dialing" || this.paired) return;
    if (this.redialCheckFailure !== undefined)
      this.fail(this.redialCheckFailure);
    else if (this.current?.phase !== "awaiting-pair")
      this.fail(this.lastRefusal ?? relayNotAnsweredError(this.dial));
    else if (this.unanswered) this.fail(this.partnerNotStarted());
    else
      this.fail(
        relayFailure(
          ConnectionError,
          {
            kind: "partner-never-arrived",
            channel: "webrtc",
            waitedMs:
              this.options.rendezvousTimeoutMs ?? DEFAULT_RENDEZVOUS_TIMEOUT_MS,
          },
          this.url,
        ),
      );
  }

  private open(current: RelaySocket): void {
    this.state = "open";
    this.teardownTimers();
    current.detachSetup();
    this.current = undefined;
    const connection = relayMessageConnection(
      this.dial,
      current.socket,
      this.options,
      (forwarding) => {
        current.forwarding = forwarding;
      },
    );
    this.starting?.resolve(connection);
  }

  private fail(error: ConnectionError): void {
    if (this.state !== "dialing") return;
    this.state = "failed";
    this.failure = error;
    this.teardown(RELAY_ABANDON_CLOSE_CODE);
    this.paired = false;
    this.partnerStarted = false;
    this.starting?.reject(error);
    this.notify();
  }

  private teardownTimers(): void {
    clearTimeout(this.rendezvousTimer);
    clearTimeout(this.redialTimer);
    this.options.signal?.removeEventListener("abort", this.onAbort);
  }

  private teardown(code: number): void {
    this.teardownTimers();
    const current = this.current;
    this.current = undefined;
    if (current === undefined) return;
    current.detach();
    if (current.socket.readyState < WEBSOCKET_CLOSING)
      current.socket.close(code);
  }
}

/** The failure a relay socket that does not open in time becomes. */
function relayNotAnsweredError(relay: RelayAddress): ConnectionError {
  return relayConnectionFailed(relay, "no-connection");
}

/** The forwarding phase's handler for the socket's inbound messages. */
interface RelayForwarding {
  onMessage: (data: unknown) => void;
}

/**
 * Wrap a socket the relay has started as a {@link MessageConnection}. The
 * inbound handler is installed before this returns, so a message the relay
 * forwards directly behind the partner's start is queued rather than lost.
 */
function relayMessageConnection(
  relay: RelayAddress,
  socket: WebSocket,
  options: WebSocketRelayConnectionOptions,
  install: (forwarding: RelayForwarding) => void,
): MessageConnection {
  const closeFlushTimeoutMs =
    options.closeFlushTimeoutMs ?? DEFAULT_CLOSE_FLUSH_TIMEOUT_MS;
  const sendWindowBytes = options.sendWindowBytes ?? SEND_WINDOW_BYTES;
  const sendWindowLowBytes =
    options.sendWindowLowBytes ?? SEND_WINDOW_LOW_BYTES;
  const sendWindowPollMs = options.sendWindowPollMs ?? SEND_WINDOW_POLL_MS;

  return new QueuedMessageConnection(
    (controls) => {
      let peerCloseRead = false;
      let sentinelSent = false;
      let sendStopped = false;
      let tearingDown = false;
      let closeCode: number | undefined;
      const closeWaiters: Array<(code: number) => void> = [];

      const socketOpen = (): boolean => socket.readyState === WEBSOCKET_OPEN;
      const sendable = (): boolean => !sendStopped && socketOpen();

      const drainToLowMark = async (): Promise<void> => {
        while (socket.bufferedAmount > sendWindowLowBytes) {
          if (!sendable()) throw sendCutError();
          await new Promise((wake) => setTimeout(wake, sendWindowPollMs));
        }
      };

      const framed = framedTransport(controls, {
        inboundFrames: options.inboundFrames,
        send: (datagram) => socket.send(datagram),
        sendable,
        waitForWindow: () =>
          socket.bufferedAmount >= sendWindowBytes
            ? drainToLowMark()
            : undefined,
        onInboundClose: () => {
          peerCloseRead = true;
          // Both sides are in a clean close, each waiting on the other's
          // close, so this side closes now; the wait in `close` then ends
          // on the relay's answer.
          if (sentinelSent && socketOpen())
            socket.close(WebSocketRelayCloseCode.normal);
        },
      });

      const closed = (ms: number): Promise<number | undefined> => {
        if (closeCode !== undefined) return Promise.resolve(closeCode);
        return new Promise((resolve) => {
          const timer = setTimeout(() => resolve(undefined), ms);
          closeWaiters.push((code) => {
            clearTimeout(timer);
            resolve(code);
          });
        });
      };

      socket.addEventListener("close", (event: CloseEvent) => {
        closeCode = event.code;
        for (const wake of closeWaiters.splice(0)) wake(event.code);
        if (tearingDown) return;
        if (event.code === WebSocketRelayCloseCode.normal)
          controls.finish(
            new ConnectionError("peer connection closed", "transport"),
          );
        else controls.fail(relayDropError(relay, event.code));
      });

      install({ onMessage: framed.accept });

      return {
        ...framed.hooks,
        close: async (closeOptions) => {
          tearingDown = true;
          if (closeOptions?.flush && socketOpen()) {
            const deadline = Date.now() + closeFlushTimeoutMs;
            await Promise.race([
              framed.queued(),
              closed(Math.max(0, deadline - Date.now())),
            ]);
            sendStopped = true;
            if (socketOpen()) {
              socket.send(Buffer.from(packCloseSentinel()));
              sentinelSent = true;
            }
            const code = socketOpen()
              ? await closed(Math.max(0, deadline - Date.now()))
              : closeCode;
            if (code === WebSocketRelayCloseCode.normal) return;
            if (socket.readyState !== WEBSOCKET_CLOSED)
              socket.close(RELAY_ABANDON_CLOSE_CODE);
            throw finalFrameUnconfirmed(
              code === undefined ? "wait-expired" : "link-lost",
            );
          }
          sendStopped = true;
          if (socket.readyState === WEBSOCKET_CLOSED) return;
          if (peerCloseRead || closeOptions?.flush) {
            socket.close(WebSocketRelayCloseCode.normal);
            await closed(CLOSE_ANSWER_TIMEOUT_MS);
            return;
          }
          socket.close(RELAY_ABANDON_CLOSE_CODE);
        },
        exchangesStillWorkingFrames: () => true,
      };
    },
    {
      inactivityTimeoutMs:
        options.inactivityTimeoutMs ?? DEFAULT_WEBRTC_INACTIVITY_TIMEOUT_MS,
      inactivityTimeoutSetting: INACTIVITY_TIMEOUT_KEY,
    },
  );
}
