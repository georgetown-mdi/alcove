import { QueuedMessageConnection } from "@alcove/connection/messageConnection";
import { toHex } from "@alcove/crypto-primitives/crypto";
import {
  ConnectionError,
  asConnectionError,
  chainDetailCauses,
} from "@alcove/errors/errors";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { toStreamCount } from "@alcove/failure-causes/streamCount";
import {
  WebSocketRelayCloseCode,
  webSocketRelayCloseName,
  webSocketRelayRedialsOn,
} from "@alcove/relay-protocol/websocketRelayCloseCodes";
import {
  WEBSOCKET_RELAY_PROOF_MAX_TTL_SECONDS,
  buildWebSocketRelayProof,
} from "@alcove/relay-protocol/websocketRelayProof";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";
import {
  SEND_WINDOW_BYTES,
  SEND_WINDOW_LOW_BYTES,
  arrayBufferBytes,
  framedTransport,
  sendCutError,
} from "@alcove/webrtc/framedTransport";
import { packCloseSentinel } from "@alcove/webrtc/peerjsWire";

import { RELAY_REDIAL_INTERVAL_MS } from "./relayFallback.ts";

import type { MessageConnection } from "@alcove/connection/messageConnection";
import type {
  FailureCause,
  FailureCauseOfKind,
  RelaySource,
} from "@alcove/failure-causes/failureCause";
import type { RendezvousRole } from "@alcove/relay-protocol/rendezvousRoles";
import type { BoundedInboundFrames } from "@alcove/webrtc/webrtcInboundBounds";
import type { ParkedRelay } from "./relayFallback.ts";

/**
 * The client both applications meet a partner with at a WebSocket relay
 * (docs/spec/WEBSOCKET_RELAY.md, The client): one socket at a time, a hello
 * proving the exchange's relay key, a start held back until the run chooses
 * the relay, and then the WebRTC transport's framing as binary messages the
 * relay forwards unread. What differs between the applications by design is
 * a {@link WebSocketRelayApp}.
 */

/** What a relay socket is dialed with, resolved before anything is dialed. */
export interface WebSocketRelayDial {
  /** The relay's `wss://` address, its path included. */
  url: string;
  /** Which side's settings named the relay, which a failure's remedy follows;
   * unset for the web application's default relay, unless this side set it. */
  source?: RelaySource;
  /** The exchange id the relay key is enrolled under at the relay. */
  exchangeId: string;
  /** The exchange's relay key, as 64 lowercase hex characters. */
  relayKey: string;
  role: RendezvousRole;
  /**
   * This side's stored secrets show a run that stopped between the two saves
   * of a rotation: a previous secret is held, or a rotation-in-flight marker.
   * A relay refusing this side's proof may then hold the key of the secret
   * only one side saved.
   */
  afterCutRotation?: boolean;
}

/**
 * How a flushing close's wait for the partner's relayed close ended. Only
 * `peer-closed` is a delivery signal (docs/spec/WEBSOCKET_RELAY.md, Close).
 */
export type RelayCloseOutcome =
  "peer-closed" | "ceiling" | "peer-gone" | "run-aborted";

/** Why no socket can be opened to a relay's address. */
export type RelayAddressProblem =
  "not-a-url" | "not-wss" | "has-fragment" | "not-opened";

/** The waits and limits an application runs the client with. */
export interface WebSocketRelayLimits {
  /**
   * The wait for the relay to pair this side with its partner, counted from
   * the first dial across every socket after it.
   */
  pairingTimeoutMs: number;
  /** The wait for the partner's start once the relay has paired this side and
   * this side has sent its own. */
  startTimeoutMs: number;
  /** The parked-receive budget, and the setting an error names for it. */
  inactivityTimeoutMs: number;
  inactivityTimeoutSetting?: string;
  /** The whole of a clean close: the frames still being sent, then the wait
   * for the partner's relayed close. */
  closeFlushTimeoutMs: number;
  /** How often a send waiting on the window re-reads `bufferedAmount`, which a
   * WebSocket raises no event for. */
  sendWindowPollMs: number;
  /** The inbound queue's byte capacity, where not the connection's default. */
  queueByteCapacity?: number;
  /** The largest PSI set this side admits, where it states one. */
  psiSetElementCeiling?: number;
}

/** What differs between the applications by design. */
export interface WebSocketRelayApp {
  openSocket: (url: string) => WebSocket;
  limits: WebSocketRelayLimits;
  /** The cause links of a failure at the relay: `relayDid` finishes the
   * sentence "The WebSocket relay ...", where the relay sent a message this
   * side does not take. */
  causeLinks: (dial: WebSocketRelayDial, relayDid?: string) => Array<string>;
  /** Called with each failure at the relay of kind `protocol`. */
  onProtocolFailure?: (error: ConnectionError) => void;
  /** No socket can be opened to the relay's address. */
  addressRefused: (
    dial: WebSocketRelayDial,
    problem: RelayAddressProblem,
    cause?: unknown,
  ) => ConnectionError;
  /** This device's clock reads a time before 1970. */
  clockBefore1970: () => ConnectionError;
  /** No proof could be made from the relay key. */
  proofNotMade: (cause: unknown) => ConnectionError;
  /** What a clean close rejects with where the partner's close did not
   * confirm delivery, a connection that ended before the close included;
   * without it the close resolves whatever the outcome. */
  unconfirmedClose?: (
    outcome: Exclude<RelayCloseOutcome, "peer-closed">,
  ) => ConnectionError;
  /**
   * Whether a clean close waits for the socket's own close to complete, so the
   * close frame that confirms delivery leaves a host whose process then exits.
   */
  completesClose: boolean;
}

/** What a caller can vary about one relay connection. */
export interface WebSocketRelayClientOptions {
  /** In place of the {@link WebSocketRelayLimits} of the same names. */
  pairingTimeoutMs?: number;
  startTimeoutMs?: number;
  inactivityTimeoutMs?: number;
  closeFlushTimeoutMs?: number;
  /** Ends the wait for the partner, closing the socket, and cuts a clean
   * close's wait short. */
  signal?: AbortSignal;
  /**
   * Called before each dial after the first. An error it resolves with fails
   * the relay, and nothing more is dialed. A rejection, a check that could not
   * be made, is followed by another call {@link RELAY_REDIAL_INTERVAL_MS} later
   * in place of the dial, and is the relay's failure where the pairing wait
   * ends first.
   */
  beforeRedial?: () => Promise<ConnectionError | undefined>;
  /** Called each time a socket opens and sends its hello. */
  onHelloSent?: () => void;
  /** Receives the code of each close of a socket before the exchange begins on
   * it, and 4000 for a pairing this side abandons because the partner did not
   * answer. */
  onSetupClose?: (code: number) => void;
  /** Reports how a flushing close ended, once, and `peer-gone` on the close of
   * a connection that ended before it with the last message unconfirmed; any
   * other close reports nothing. */
  onCloseOutcome?: (outcome: RelayCloseOutcome) => void;
  /** Builds the socket in place of {@link WebSocketRelayApp.openSocket}: tests,
   * and the command line's relay check, which watches each socket through it. */
  createSocket?: (url: string) => WebSocket;
  /** Tests only, from here down. */
  now?: () => Date;
  openTimeoutMs?: number;
  redialIntervalMs?: number;
  sendWindowBytes?: number;
  sendWindowLowBytes?: number;
  sendWindowPollMs?: number;
  /** Builds the inbound reassembler, to lower its limits. */
  inboundFrames?: () => BoundedInboundFrames;
}

/**
 * How long a socket may stay connecting before it is closed and dialed again.
 * An arbitrary working value, the length of the start wait.
 */
const RELAY_OPEN_TIMEOUT_MS = 30_000;

/** Longest an answering close waits for the relay to complete it, where
 * {@link WebSocketRelayApp.completesClose}. */
const CLOSE_ANSWER_TIMEOUT_MS = 10_000;

/**
 * The close code this side ends a socket with on anything but a clean close.
 * The relay closes the partner with 4000 on any code but 1000, so a partner
 * never reads a failure as delivery.
 */
const RELAY_ABANDON_CLOSE_CODE = 4000;

const SOCKET_OPEN = 1;
const SOCKET_CLOSING = 2;
const SOCKET_CLOSED = 3;

const START_FRAME = JSON.stringify({ type: "start" });

// The longest control frame the relay sends, `{"type":"paired"}`: a longer text
// frame is refused before it is parsed.
const MAX_RELAY_CONTROL_FRAME_LENGTH = JSON.stringify({
  type: "paired",
}).length;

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
    role: proof.role,
    proof: new TextDecoder().decode(proof.message),
    tag: toHex(proof.tag),
  });
}

/** The address a socket is opened to, or why none can be. */
function relaySocketAddress(
  url: string,
): { href: string } | { problem: RelayAddressProblem } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { problem: "not-a-url" };
  }
  if (parsed.protocol !== "wss:") return { problem: "not-wss" };
  // `hash` is empty for a bare trailing `#`, which the WebSocket constructor
  // also refuses; `href` keeps it.
  if (parsed.href.includes("#")) return { problem: "has-fragment" };
  return { href: parsed.href };
}

type RelayConnectionFailureName = Exclude<
  FailureCauseOfKind<"relay-connection-failed">["failure"],
  "lost"
>;

function sourceFact(source: RelaySource | undefined): {
  relaySource?: RelaySource;
} {
  return source === undefined ? {} : { relaySource: source };
}

function connectionFailed(
  source: RelaySource | undefined,
  failure: RelayConnectionFailureName,
): FailureCause {
  return { kind: "relay-connection-failed", ...sourceFact(source), failure };
}

function connectionLost(
  source: RelaySource | undefined,
  code: number,
): FailureCause {
  return {
    kind: "relay-connection-failed",
    ...sourceFact(source),
    failure: "lost",
    closeCode: toStreamCount(code),
  };
}

/**
 * The cause a relay close before the exchange starts states, on a socket that
 * had `opened` or not. After a cut rotation a refused proof is the state
 * docs/spec/WEBSOCKET_RELAY.md, "A one-sided allocation", describes, where
 * replacing the relay key would refuse the partner instead.
 */
function relaySetupCloseCause(
  {
    source,
    afterCutRotation,
  }: Pick<WebSocketRelayDial, "source" | "afterCutRotation">,
  code: number,
  opened: boolean,
): FailureCause {
  const name = webSocketRelayCloseName(code);
  switch (name) {
    case "notEnrolled":
      return {
        kind: "relay-key-refused",
        state: "not-enrolled",
        ...sourceFact(source),
      };
    case "proofRefused":
      return {
        kind: "relay-key-refused",
        state:
          afterCutRotation === true ? "other-key-after-rotation" : "other-key",
        ...sourceFact(source),
      };
    case "proofExpired":
      return { kind: "relay-proof-expired" };
    case "roleTaken":
      return { kind: "role-taken", at: "relay" };
    case "relayFull":
      return connectionFailed(source, "full");
    case "internalError":
      return connectionFailed(source, "proof-not-checked");
    case "helloTimeout":
      return connectionFailed(source, "hello-timed-out");
    case "tooManyFragments":
    case "messageTooBig":
    case "helloMalformed":
    case "unexpectedMessage":
    case "controlFrameLimit":
      return connectionFailed(source, "refused-message");
    case "goingAway":
      return connectionFailed(source, "shut-down");
    case "idle":
      return connectionFailed(source, "idle");
    case "queueLimit":
      return connectionFailed(source, "partner-stopped-receiving");
    case "normal":
    case "partnerEnded":
      return { kind: "partner-left-before-start", at: "relay" };
    case undefined:
      return opened
        ? connectionLost(source, code)
        : connectionFailed(source, "no-connection");
    default: {
      const unhandled: never = name;
      return unhandled;
    }
  }
}

/** The cause a relay close other than 1000 states once the exchange has
 * started. */
function relayForwardingCloseCause(
  source: RelaySource | undefined,
  code: number,
): FailureCause {
  switch (code) {
    case WebSocketRelayCloseCode.partnerEnded:
      return connectionFailed(source, "partner-dropped");
    case WebSocketRelayCloseCode.idle:
      return connectionFailed(source, "idle");
    case WebSocketRelayCloseCode.goingAway:
      return connectionFailed(source, "shut-down");
    case WebSocketRelayCloseCode.queueLimit:
      return connectionFailed(source, "partner-stopped-receiving");
    default:
      return connectionLost(source, code);
  }
}

/**
 * The time a 4005 close's reason states, the relay's Unix second, or
 * `undefined` when the reason is not a plain decimal second a `Date` can hold.
 */
function relayClockOf(reason: string): Date | undefined {
  if (!/^(0|[1-9][0-9]{0,15})$/.test(reason)) return undefined;
  const time = new Date(Number(reason) * 1000);
  return Number.isFinite(time.getTime()) ? time : undefined;
}

/** What the relay sent, where it is not a control frame the client knows. */
interface UnknownControlFrame {
  relayDid: string;
}

function readRelayControlFrame(
  text: string,
): "paired" | "start" | UnknownControlFrame {
  if (text.length > MAX_RELAY_CONTROL_FRAME_LENGTH)
    return {
      relayDid: `sent a control message longer than the ${MAX_RELAY_CONTROL_FRAME_LENGTH} characters a control message may be`,
    };
  let value: unknown;
  try {
    value = parseBoundedJson(text);
  } catch {
    return { relayDid: "sent a control message that is not JSON" };
  }
  if (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1
  ) {
    const type = (value as Record<string, unknown>).type;
    if (type === "paired" || type === "start") return type;
  }
  return { relayDid: "sent a control message this side does not know" };
}

/**
 * An error stating the catalog's sentence for `cause`, tagged with it, with
 * the application's cause links. It is of kind `protocol` where one side
 * refused a message of the other's, and `transport` otherwise.
 */
function relayFailure(
  app: WebSocketRelayApp,
  dial: WebSocketRelayDial,
  cause: FailureCause,
  relayDid?: string,
): ConnectionError {
  const protocol =
    cause.kind === "relay-connection-failed" &&
    (cause.failure === "refused-message" ||
      cause.failure === "unexpected-message");
  const links = app.causeLinks(dial, relayDid);
  const error = markFailureCause(
    new ConnectionError(
      failureCauseSentence(cause),
      protocol ? "protocol" : "transport",
      links.length === 0
        ? undefined
        : { cause: chainDetailCauses(links, undefined) },
    ),
    cause,
  );
  if (protocol) app.onProtocolFailure?.(error);
  return error;
}

function setupCancelled(): ConnectionError {
  return new ConnectionError(
    "the connection to the WebSocket relay was cancelled",
    "closed",
  );
}

/** One socket of a {@link WebSocketRelayClient}, from its dial until it closes
 * or the exchange begins on it. */
interface RelaySocket {
  readonly socket: WebSocket;
  /** `connecting` until it opens and sends its hello. */
  phase: "connecting" | "awaiting-pair" | "paired";
  startSent: boolean;
  /** The wait for the socket to open, then for the partner's start. */
  timer: ReturnType<typeof setTimeout> | undefined;
  // Replaced once forwarding starts, inside the handler that begins the
  // exchange, so no message falls between the two.
  onMessage: (event: MessageEvent) => void;
  onClose: (event: CloseEvent) => void;
  /** Clears the timer and removes every listener on the socket. */
  detach: () => void;
}

/**
 * Dials the relay and sends the hello, holding this side's start until
 * {@link start}. Until the exchange begins, a close the spec lists
 * (docs/spec/WEBSOCKET_RELAY.md, Dialing again), or a partner that does not
 * answer this side's start within its wait, is followed by a new socket
 * {@link RELAY_REDIAL_INTERVAL_MS} later, while the pairing wait lasts. A proof
 * the relay refuses as expired is made again once on the relay's clock, which
 * its refusal states, and every later proof is made on that clock too.
 *
 * The constructor never throws: an address it refuses is its {@link failure},
 * of kind `usage`, set as it returns and before any listener is told.
 *
 * Once started, frames are encoded and reassembled as on the WebRTC data
 * channel (docs/spec/WEBRTC_TRANSPORT.md, Framing), each datagram behind the
 * send window. A clean close sends the frames still queued and the close
 * sentinel, then waits for the partner's close to come back through the relay:
 * TCP acknowledges a message to the relay, not to the partner, so that close
 * is the one delivery signal.
 */
export class WebSocketRelayClient implements ParkedRelay {
  readonly url: string;
  paired = false;
  partnerStarted = false;
  unanswered = false;
  failure: ConnectionError | undefined;

  private readonly dial: WebSocketRelayDial;
  private readonly app: WebSocketRelayApp;
  private readonly options: WebSocketRelayClientOptions;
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
  private lastSetupError: ConnectionError | undefined;
  /** Why the last `beforeRedial` rejected, until one resolves. */
  private redialCheckFailure: ConnectionError | undefined;
  private pairingWaitEnded = false;
  /** The relay's clock less this device's, once a 4005 has stated it. */
  private relayClockOffsetMs: number | undefined;
  private pairingTimer: ReturnType<typeof setTimeout> | undefined;
  private redialTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly onAbort = (): void => this.fail(setupCancelled());

  constructor(
    dial: WebSocketRelayDial,
    app: WebSocketRelayApp,
    options: WebSocketRelayClientOptions = {},
  ) {
    this.url = dial.url;
    this.dial = dial;
    this.app = app;
    this.options = options;
    const address = relaySocketAddress(dial.url);
    if ("problem" in address) {
      this.fail(app.addressRefused(dial, address.problem));
      return;
    }
    const { signal } = options;
    if (signal?.aborted) {
      this.fail(setupCancelled());
      return;
    }
    signal?.addEventListener("abort", this.onAbort, { once: true });
    this.pairingTimer = setTimeout(
      () => this.onPairingWaitEnd(),
      this.pairingTimeoutMs(),
    );
    void this.dialSocket(address.href);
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
    else if (this.state === "closed") reject(setupCancelled());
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
    this.starting?.reject(setupCancelled());
  }

  private pairingTimeoutMs(): number {
    return this.options.pairingTimeoutMs ?? this.app.limits.pairingTimeoutMs;
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private relayFailure(cause: FailureCause, relayDid?: string) {
    return relayFailure(this.app, this.dial, cause, relayDid);
  }

  private connectionFailed(failure: RelayConnectionFailureName) {
    return this.relayFailure(connectionFailed(this.dial.source, failure));
  }

  private failOnUnexpectedMessage(relayDid: string): void {
    this.fail(
      this.relayFailure(
        connectionFailed(this.dial.source, "unexpected-message"),
        relayDid,
      ),
    );
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  /** The hello, or undefined once this side has failed on making it. */
  private async makeHello(): Promise<string | undefined> {
    const onRelayClock = this.relayClockOffsetMs !== undefined;
    const proofTime = new Date(
      this.now().getTime() + (this.relayClockOffsetMs ?? 0),
    );
    if (!onRelayClock && !(proofTime.getTime() >= 0)) {
      this.fail(this.app.clockBefore1970());
      return undefined;
    }
    try {
      return await webSocketRelayHello(this.dial, proofTime);
    } catch (err) {
      this.fail(
        onRelayClock
          ? this.relayFailure({
              kind: "relay-proof-expired",
              relayClock: "unusable",
            })
          : this.app.proofNotMade(err),
      );
      return undefined;
    }
  }

  /** {@link dialSocket}, once `beforeRedial` allows it. */
  private async dialAgain(): Promise<void> {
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
    if (refusal === undefined) await this.dialSocket();
    else this.fail(refusal);
  }

  private async dialSocket(href = new URL(this.url).href): Promise<void> {
    const hello = await this.makeHello();
    if (hello === undefined || this.state !== "dialing") return;
    let socket: WebSocket;
    try {
      socket = (this.options.createSocket ?? this.app.openSocket)(href);
    } catch (err) {
      this.fail(this.app.addressRefused(this.dial, "not-opened", err));
      return;
    }
    socket.binaryType = "arraybuffer";
    const onOpen = (): void => this.onOpen(current, hello);
    // Error events carry nothing a close event does not; the close that
    // follows each one decides.
    const dispatchMessage = (event: MessageEvent): void =>
      current.onMessage(event);
    const dispatchClose = (event: CloseEvent): void => current.onClose(event);
    const current: RelaySocket = {
      socket,
      phase: "connecting",
      startSent: false,
      timer: setTimeout(
        () =>
          this.abandonSocket(current, this.connectionFailed("no-connection")),
        this.options.openTimeoutMs ?? RELAY_OPEN_TIMEOUT_MS,
      ),
      onMessage: (event) => this.onSetupMessage(current, event),
      onClose: (event) => this.onSetupClose(current, event),
      detach: () => {
        clearTimeout(current.timer);
        socket.removeEventListener("open", onOpen);
        socket.removeEventListener("message", dispatchMessage);
        socket.removeEventListener("close", dispatchClose);
      },
    };
    this.current = current;
    socket.addEventListener("open", onOpen);
    socket.addEventListener("message", dispatchMessage);
    socket.addEventListener("close", dispatchClose);
  }

  private onOpen(current: RelaySocket, hello: string): void {
    clearTimeout(current.timer);
    current.timer = undefined;
    current.phase = "awaiting-pair";
    current.socket.send(hello);
    this.options.onHelloSent?.();
    if (this.startRequested) this.sendStart(current);
  }

  private abandonSocket(current: RelaySocket, reason: ConnectionError): void {
    current.detach();
    this.current = undefined;
    current.socket.close(RELAY_ABANDON_CLOSE_CODE);
    this.redial(reason);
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
      this.options.startTimeoutMs ?? this.app.limits.startTimeoutMs,
    );
  }

  /** Only the hello and the start have been sent on this pairing, so another
   * may take its place (docs/spec/WEBSOCKET_RELAY.md, A partner that does not
   * answer). */
  private onStartUnanswered(current: RelaySocket): void {
    this.unanswered = true;
    this.paired = false;
    this.options.onSetupClose?.(RELAY_ABANDON_CLOSE_CODE);
    this.abandonSocket(current, this.connectionFailed("partner-not-started"));
    if (this.state === "dialing") this.notify();
  }

  private onSetupMessage(current: RelaySocket, event: MessageEvent): void {
    if (typeof event.data !== "string") {
      this.failOnUnexpectedMessage(
        "passed on exchange data before both parties had started",
      );
      return;
    }
    const frame = readRelayControlFrame(event.data);
    if (typeof frame === "object") {
      this.failOnUnexpectedMessage(frame.relayDid);
      return;
    }
    if (frame === "paired") {
      if (current.phase === "paired") {
        this.failOnUnexpectedMessage("paired this side twice");
        return;
      }
      current.phase = "paired";
      this.paired = true;
      this.lastSetupError = undefined;
      if (current.startSent) this.armStartWait(current);
      this.notify();
      return;
    }
    if (current.phase !== "paired") {
      this.failOnUnexpectedMessage(
        "passed on the partner's start before pairing",
      );
      return;
    }
    if (this.partnerStarted) {
      this.failOnUnexpectedMessage("passed on the partner's start twice");
      return;
    }
    this.partnerStarted = true;
    if (current.startSent) this.open(current);
    this.notify();
  }

  private onSetupClose(current: RelaySocket, event: CloseEvent): void {
    this.options.onSetupClose?.(event.code);
    current.detach();
    this.current = undefined;
    const wasPaired = this.paired;
    this.paired = false;
    this.partnerStarted = false;
    if (event.code === WebSocketRelayCloseCode.proofExpired) {
      this.onProofExpired(relayClockOf(event.reason));
      return;
    }
    const error = this.relayFailure(
      relaySetupCloseCause(
        this.dial,
        event.code,
        current.phase !== "connecting",
      ),
    );
    if (!webSocketRelayRedialsOn(event.code)) {
      this.fail(error);
      return;
    }
    this.redial(error);
    if (wasPaired && this.state === "dialing") this.notify();
  }

  /** The proof is made again on the clock the refusal states, once. */
  private onProofExpired(relayClock: Date | undefined): void {
    if (this.relayClockOffsetMs !== undefined) {
      this.fail(
        this.relayFailure({ kind: "relay-proof-expired", relayClock: "used" }),
      );
      return;
    }
    if (relayClock === undefined || this.pairingWaitEnded) {
      this.fail(this.relayFailure({ kind: "relay-proof-expired" }));
      return;
    }
    this.relayClockOffsetMs = relayClock.getTime() - this.now().getTime();
    void this.dialAgain();
  }

  private redial(error: ConnectionError): void {
    this.lastSetupError = error;
    if (this.pairingWaitEnded) this.fail(error);
    else this.scheduleDial();
  }

  private scheduleDial(): void {
    this.redialTimer = setTimeout(() => {
      this.redialTimer = undefined;
      void this.dialAgain();
    }, this.options.redialIntervalMs ?? RELAY_REDIAL_INTERVAL_MS);
  }

  /** A pairing already formed outlives the wait; anything short of one ends
   * on the check before a dial, on the partner not arriving or not answering,
   * or on the last close dialed again on. */
  private onPairingWaitEnd(): void {
    this.pairingWaitEnded = true;
    if (this.state !== "dialing" || this.paired) return;
    if (this.redialCheckFailure !== undefined)
      this.fail(this.redialCheckFailure);
    else if (this.current?.phase !== "awaiting-pair")
      this.fail(this.lastSetupError ?? this.connectionFailed("no-connection"));
    else if (this.unanswered)
      this.fail(this.connectionFailed("partner-not-started"));
    else
      this.fail(
        this.relayFailure({
          kind: "partner-never-arrived",
          channel: "webrtc",
          waitedMs: this.pairingTimeoutMs(),
        }),
      );
  }

  private open(current: RelaySocket): void {
    this.state = "open";
    this.clearTimers();
    clearTimeout(current.timer);
    this.current = undefined;
    const forwarding = forwardingConnection(
      this.dial,
      this.app,
      current.socket,
      this.options,
    );
    current.onMessage = forwarding.onMessage;
    current.onClose = forwarding.onClose;
    this.starting?.resolve(forwarding.connection);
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

  private clearTimers(): void {
    clearTimeout(this.pairingTimer);
    clearTimeout(this.redialTimer);
    this.options.signal?.removeEventListener("abort", this.onAbort);
  }

  private teardown(code: number): void {
    this.clearTimers();
    const current = this.current;
    this.current = undefined;
    if (current === undefined) return;
    current.detach();
    if (current.socket.readyState < SOCKET_CLOSING) current.socket.close(code);
  }
}

/**
 * The connection over a socket whose exchange has started: the send window,
 * the bounded inbound path, and the close.
 */
function forwardingConnection(
  dial: WebSocketRelayDial,
  app: WebSocketRelayApp,
  socket: WebSocket,
  options: WebSocketRelayClientOptions,
): {
  connection: MessageConnection;
  onMessage: (event: MessageEvent) => void;
  onClose: (event: CloseEvent) => void;
} {
  const { limits } = app;
  const sendWindowBytes = options.sendWindowBytes ?? SEND_WINDOW_BYTES;
  const sendWindowLowBytes =
    options.sendWindowLowBytes ?? SEND_WINDOW_LOW_BYTES;
  const sendWindowPollMs = options.sendWindowPollMs ?? limits.sendWindowPollMs;
  let onMessage: (event: MessageEvent) => void = () => {};
  let onClose: (event: CloseEvent) => void = () => {};

  const connection = new QueuedMessageConnection(
    (controls) => {
      let peerCloseRead = false;
      let sentinelSent = false;
      let sendStopped = false;
      // Set while a flushing close waits for the partner's relayed close.
      let settleClose: ((outcome: RelayCloseOutcome) => void) | undefined;

      const socketOpen = (): boolean => socket.readyState === SOCKET_OPEN;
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
          // close, so this side closes on reading the sentinel.
          if (!sentinelSent) return;
          if (!app.completesClose) settleClose?.("peer-closed");
          else if (socketOpen()) socket.close(WebSocketRelayCloseCode.normal);
        },
        onInboundRefused: () => settleClose?.("peer-gone"),
      });

      onMessage = (event) => {
        if (typeof event.data !== "string") {
          framed.accept(event.data);
          return;
        }
        settleClose?.("peer-gone");
        controls.fail(
          relayFailure(
            app,
            dial,
            connectionFailed(dial.source, "unexpected-message"),
            "sent a control message after the exchange started",
          ),
        );
      };
      onClose = ({ code }) => {
        const normal = code === WebSocketRelayCloseCode.normal;
        // A close ahead of this side's sentinel cannot be the partner's answer
        // to it.
        settleClose?.(normal && sentinelSent ? "peer-closed" : "peer-gone");
        if (normal)
          controls.finish(
            new ConnectionError("peer connection closed", "transport"),
          );
        else
          controls.fail(
            relayFailure(
              app,
              dial,
              relayForwardingCloseCause(dial.source, code),
            ),
          );
      };

      const flushingClose = async (): Promise<RelayCloseOutcome> => {
        const { signal } = options;
        const outcome = new Promise<RelayCloseOutcome>((resolve) => {
          const onAbort = (): void => settle("run-aborted");
          const ceiling = setTimeout(
            () => settle("ceiling"),
            options.closeFlushTimeoutMs ?? limits.closeFlushTimeoutMs,
          );
          const settle = (ended: RelayCloseOutcome): void => {
            sendStopped = true;
            settleClose = undefined;
            clearTimeout(ceiling);
            signal?.removeEventListener("abort", onAbort);
            resolve(ended);
          };
          settleClose = settle;
          signal?.addEventListener("abort", onAbort, { once: true });
          if (signal?.aborted) settle("run-aborted");
        });
        await Promise.race([framed.queued(), outcome]);
        sendStopped = true;
        if (settleClose === undefined) return outcome;
        sentinelSent = true;
        try {
          if (socketOpen()) socket.send(arrayBufferBytes(packCloseSentinel()));
          else settleClose("peer-gone");
        } catch {
          settleClose?.("peer-gone");
        }
        return outcome;
      };

      /** The report of a close that found the connection ended. The partner's
       * sentinel confirms delivery there; a relay close with 1000 does not. */
      const reportEndedUnconfirmed = (): void => {
        if (peerCloseRead || !controls.sentMayBeUnread()) return;
        options.onCloseOutcome?.("peer-gone");
        if (app.unconfirmedClose !== undefined)
          throw app.unconfirmedClose("peer-gone");
      };

      /** Resolves once the socket has closed, or the wait for it runs out. */
      const socketClosed = (): Promise<void> =>
        new Promise((resolve) => {
          const done = (): void => {
            clearTimeout(timer);
            socket.removeEventListener("close", done);
            resolve();
          };
          const timer = setTimeout(done, CLOSE_ANSWER_TIMEOUT_MS);
          socket.addEventListener("close", done);
        });

      return {
        ...framed.hooks,
        ...(limits.psiSetElementCeiling !== undefined && {
          inboundPsiSetElementCeiling: () => limits.psiSetElementCeiling,
        }),
        close: async (closeOptions) => {
          const flush = closeOptions?.flush === true;
          if (flush && socketOpen()) {
            const outcome = await flushingClose();
            options.onCloseOutcome?.(outcome);
            if (socket.readyState !== SOCKET_CLOSED)
              socket.close(
                outcome === "peer-closed"
                  ? WebSocketRelayCloseCode.normal
                  : RELAY_ABANDON_CLOSE_CODE,
              );
            if (outcome !== "peer-closed" && app.unconfirmedClose !== undefined)
              throw app.unconfirmedClose(outcome);
            return;
          }
          sendStopped = true;
          if (socket.readyState !== SOCKET_CLOSED) {
            const answering = peerCloseRead || flush;
            socket.close(
              answering
                ? WebSocketRelayCloseCode.normal
                : RELAY_ABANDON_CLOSE_CODE,
            );
            if (answering && app.completesClose) await socketClosed();
          }
          if (flush) reportEndedUnconfirmed();
        },
        closeAfterEnd: reportEndedUnconfirmed,
        exchangesStillWorkingFrames: () => true,
      };
    },
    {
      byteCapacity: limits.queueByteCapacity,
      inactivityTimeoutMs:
        options.inactivityTimeoutMs ?? limits.inactivityTimeoutMs,
      inactivityTimeoutSetting: limits.inactivityTimeoutSetting,
    },
  );
  return {
    connection,
    onMessage: (event) => onMessage(event),
    onClose: (event) => onClose(event),
  };
}
