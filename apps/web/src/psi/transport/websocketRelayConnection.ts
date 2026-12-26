import {
  BROWSER_QUEUE_BYTE_CAPACITY,
  QueuedMessageConnection,
} from "@alcove/connection/messageConnection";
import {
  ConnectionError,
  asConnectionError,
  chainDetailCauses,
} from "@alcove/errors/errors";
import {
  INVITATION_RELAY_REMEDY,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import {
  PeerJsFrameEncoder,
  packCloseSentinel,
  toFrameBytes,
} from "@alcove/core/connection/peerjsWire";
import {
  WEBSOCKET_RELAY_PROOF_MAX_TTL_SECONDS,
  buildWebSocketRelayProof,
} from "@alcove/relay-protocol/websocketRelayProof";
import {
  WebSocketRelayCloseCode,
  webSocketRelayCloseName,
  webSocketRelayRedialsOn,
} from "@alcove/relay-protocol/websocketRelayCloseCodes";
import { BROWSER_PSI_SET_MAX_ELEMENTS } from "@alcove/connection/frameSize";
import { BoundedInboundFrames } from "@alcove/core/connection/webrtcInboundBounds";
import { DEFAULT_WEBRTC_PEER_TIMEOUT_MS } from "@alcove/connection-settings/connection";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";
import { toStreamCount } from "@alcove/cli-contract";

import { DEFAULT_PEER_CLOSE_TIMEOUT_MS } from "./waitForPeerClose";
import { WEBSOCKET_RELAY_URL_SETTING } from "./ownRelaySetting";

import type {
  FailureCause,
  FailureCauseOfKind,
  RelaySource,
} from "@alcove/failure-causes/failureCause";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { ParkedRelay } from "@alcove/core/connection/relayFallback";
import type { PeerCloseOutcome } from "./waitForPeerClose";
import type { RendezvousRole } from "@alcove/relay-protocol/rendezvousRoles";
import type { WebSocketRelayProof } from "@alcove/relay-protocol/websocketRelayProof";

/**
 * The wait for the partner's hello: the WebRTC rendezvous budget, since one
 * party may start well before the other (docs/spec/WEBRTC_TRANSPORT.md,
 * Budgets). It counts from the park, across every socket dialed after it.
 */
const DEFAULT_RELAY_PAIRING_TIMEOUT_MS = DEFAULT_WEBRTC_PEER_TIMEOUT_MS;

/**
 * The wait for the partner's start once the relay has paired the two
 * sockets and this side has sent its own: the WebRTC channel-open budget.
 */
const DEFAULT_RELAY_START_TIMEOUT_MS = 30 * 1000;

/**
 * How long after a close that calls for it the next socket is dialed, before
 * the exchange begins. An arbitrary working value.
 */
const RELAY_REDIAL_INTERVAL_MS = 5 * 1000;

/**
 * How long a socket may stay connecting before it is closed and dialed
 * again. An arbitrary working value, the length of the channel-open budget.
 */
const DEFAULT_RELAY_OPEN_TIMEOUT_MS = 30 * 1000;

/** The parked-receive budget, as on the WebRTC transport. */
const DEFAULT_RELAY_INACTIVITY_TIMEOUT_MS = 60 * 60 * 1000;

/** The send window's high and low marks, the CLI's WebRTC window
 * (docs/spec/WEBRTC_TRANSPORT.md, Outbound pacing). */
const SEND_WINDOW_BYTES = 1024 * 1024;
const SEND_WINDOW_LOW_BYTES = 256 * 1024;

/**
 * How often a send waiting on the window re-reads the socket's
 * `bufferedAmount`. A browser `WebSocket` raises no event as its buffer
 * drains, so the wait polls.
 */
const SEND_WINDOW_POLL_INTERVAL_MS = 50;

const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;

const CLOSE_NORMAL = WebSocketRelayCloseCode.normal;
/** The code this side closes with when it ends the socket without a clean
 * close; the relay passes any code but 1000 to the partner as 4000. */
const CLOSE_ABNORMAL = 4000;

/** Options for {@link parkWebSocketRelayConnection} and
 * {@link openWebSocketRelayConnection}. */
export interface WebSocketRelayConnectionOptions {
  /** The relay's `wss` url, its `/relay` path included. */
  url: string;
  /** Which side's settings named the relay, which a failure's remedy follows;
   * unset where the run uses the build's default relay, unless this side set
   * it. */
  relaySource?: RelaySource;
  /** The id the exchange's relay key is enrolled under at the relay. */
  exchangeId: string;
  /** This party's rendezvous role. */
  role: RendezvousRole;
  /** The exchange's relay key, 64 lowercase hex characters. */
  relayKey: string;
  /** The run's record shows a run that stopped between the two saves of a
   * rotation: it holds a previous secret the run offers, or a
   * rotation-in-flight marker. A relay refusing this side's proof may then
   * hold the key of the secret only one side saved. */
  afterCutRotation?: boolean;
  /** Ends the wait for the partner, closing the socket, and cuts the clean
   * close's wait short. */
  signal?: AbortSignal;
  /** Reports how a flushing close's wait for the partner's relayed close
   * ended, once; a non-flushing close reports nothing. */
  onCloseOutcome?: (outcome: PeerCloseOutcome) => void;
  /** Receives the code of each close of a socket before the exchange
   * begins on it, the close a socket dialed again follows included, and
   * 4000 for a pairing this side abandons because the partner did not answer.
   */
  onSetupClose?: (code: number) => void;
  /** Called each time a socket opens and sends its hello. */
  onHelloSent?: () => void;
  /** Builds the socket; tests only. */
  createSocket?: (url: string) => WebSocket;
  /** The clock the proof's expiry counts from; tests only. */
  now?: () => Date;
  /** Budgets; tests only. */
  pairingTimeoutMs?: number;
  startTimeoutMs?: number;
  openTimeoutMs?: number;
  redialIntervalMs?: number;
  inactivityTimeoutMs?: number;
  closeDrainTimeoutMs?: number;
  /** Send window bounds; tests only. */
  sendWindowBytes?: number;
  sendWindowLowBytes?: number;
  /** Builds the inbound reassembler; tests only, to lower its limits. */
  inboundFrames?: () => BoundedInboundFrames;
}

function hex(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += byte.toString(16).padStart(2, "0");
  return text;
}

/** The hello a party sends as its first message
 * (docs/spec/WEBSOCKET_RELAY.md, The hello). */
function helloFrame(exchangeId: string, proof: WebSocketRelayProof): string {
  return JSON.stringify({
    type: "hello",
    exchangeId,
    role: proof.role,
    proof: new TextDecoder().decode(proof.message),
    tag: hex(proof.tag),
  });
}

const START_FRAME = JSON.stringify({ type: "start" });

// The longest control frame the relay sends, `{"type":"paired"}`: a longer text
// frame is refused before it is parsed.
const MAX_RELAY_CONTROL_FRAME_LENGTH = JSON.stringify({
  type: "paired",
}).length;

/** `bytes` as a view `WebSocket.send` takes: itself when it is backed by an
 * `ArrayBuffer`, as core's encoder makes it, else a copy. */
function ownedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer
    ? (bytes as Uint8Array<ArrayBuffer>)
    : new Uint8Array(bytes);
}

// What to do about a relay address no socket can be opened to: `ownStep`
// where this side set it, and otherwise a step for who did.
function relayAddressStep(
  relaySource: RelaySource | undefined,
  ownStep = `Check ${WEBSOCKET_RELAY_URL_SETTING}`,
): string {
  switch (relaySource) {
    case "own":
      return `${ownStep}, then start the exchange again.`;
    case "invitation":
      return INVITATION_RELAY_REMEDY;
    case undefined:
      return "Ask whoever runs this site to check its relay url.";
  }
}

function relaySocketUrl(
  url: string,
  relaySource: RelaySource | undefined,
): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ConnectionError(
      `The WebSocket relay url is not valid. ${relayAddressStep(relaySource)}`,
      "usage",
    );
  }
  if (parsed.protocol !== "wss:")
    throw new ConnectionError(
      `The WebSocket relay url does not start with wss://. ${relayAddressStep(relaySource)}`,
      "usage",
    );
  // `hash` is empty for a bare trailing `#`, which the WebSocket constructor
  // also refuses; `href` keeps it, and the first `#` in `href` starts the
  // fragment. The message names the origin alone: the address can come from
  // the partner's invitation, and its path, query and fragment are free text.
  if (parsed.href.includes("#"))
    throw new ConnectionError(
      `The WebSocket relay url for ${parsed.origin} has a part starting with #. ${relayAddressStep(relaySource, `Remove it from ${WEBSOCKET_RELAY_URL_SETTING}`)}`,
      "usage",
    );
  return parsed.href;
}

/**
 * An error of `kind` stating the catalog's sentence for `cause`, tagged with
 * it. No relay address goes in it: the address can come from the partner's
 * invitation.
 */
function relayFailure(
  cause: FailureCause,
  kind: "transport" | "protocol" = "transport",
  options?: ErrorOptions,
): ConnectionError {
  return markFailureCause(
    new ConnectionError(failureCauseSentence(cause), kind, options),
    cause,
  );
}

function relaySourceFact(
  relaySource: RelaySource | undefined,
): Pick<FailureCauseOfKind<"relay-connection-failed">, "relaySource"> {
  return relaySource === undefined ? {} : { relaySource };
}

function relayConnectionFailed(
  relaySource: RelaySource | undefined,
  failure: Exclude<
    FailureCauseOfKind<"relay-connection-failed">["failure"],
    "lost"
  >,
): ConnectionError {
  return relayFailure(
    {
      kind: "relay-connection-failed",
      ...relaySourceFact(relaySource),
      failure,
    },
    failure === "refused-message" ? "protocol" : "transport",
  );
}

function relayConnectionLost(
  relaySource: RelaySource | undefined,
  closeCode: number,
): ConnectionError {
  return relayFailure({
    kind: "relay-connection-failed",
    ...relaySourceFact(relaySource),
    failure: "lost",
    closeCode: toStreamCount(closeCode),
  });
}

/**
 * The proof for `proofTime`, on the relay's clock where `onRelayClock`. A
 * time no proof can be made at is the relay's to answer for only on its
 * clock.
 */
async function buildRelayProof(
  options: WebSocketRelayConnectionOptions,
  proofTime: Date,
  onRelayClock: boolean,
): Promise<WebSocketRelayProof> {
  const unusableRelayClock = (): ConnectionError =>
    relayFailure({ kind: "relay-proof-expired", relayClock: "unusable" });
  if (!(proofTime.getTime() >= 0)) {
    if (onRelayClock) throw unusableRelayClock();
    throw new ConnectionError(
      "Could not build this side's proof for the WebSocket relay: this device's clock reads a time before 1970. Set this device's clock to the correct time, then start the exchange again.",
      "transport",
    );
  }
  try {
    return await buildWebSocketRelayProof({
      relayKey: options.relayKey,
      role: options.role,
      ttlSeconds: WEBSOCKET_RELAY_PROOF_MAX_TTL_SECONDS,
      now: proofTime,
    });
  } catch (err) {
    if (onRelayClock) throw unusableRelayClock();
    throw new ConnectionError(
      "Could not build this side's proof for the WebSocket relay from the exchange's relay key. Check that both parties use the current invitation, then start the exchange again.",
      "usage",
      { cause: err },
    );
  }
}

function openRelaySocket(
  url: string,
  options: WebSocketRelayConnectionOptions,
): WebSocket {
  try {
    return (options.createSocket ?? ((at) => new WebSocket(at)))(url);
  } catch (err) {
    throw new ConnectionError(
      `The browser refused to open a connection to the WebSocket relay at ${new URL(url).origin}. ${relayAddressStep(options.relaySource)}`,
      "usage",
      { cause: err },
    );
  }
}

/** A text frame the relay sends before forwarding starts. */
type RelayControlFrame = "paired" | "start";

/** A message from the relay this side does not take at that point, with what
 * the relay did as its cause link. */
function relayProtocolError(
  relaySource: RelaySource | undefined,
  detail: string,
): ConnectionError {
  return relayFailure(
    {
      kind: "relay-connection-failed",
      ...relaySourceFact(relaySource),
      failure: "unexpected-message",
    },
    "protocol",
    { cause: chainDetailCauses([`The WebSocket relay ${detail}.`]) },
  );
}

function readRelayControlFrame(
  text: string,
  relaySource: RelaySource | undefined,
): RelayControlFrame {
  if (text.length > MAX_RELAY_CONTROL_FRAME_LENGTH)
    throw relayProtocolError(
      relaySource,
      `sent a control message longer than the ${MAX_RELAY_CONTROL_FRAME_LENGTH} characters a control message may be`,
    );
  let value: unknown;
  try {
    value = parseBoundedJson(text);
  } catch {
    throw relayProtocolError(
      relaySource,
      "sent a control message that is not JSON",
    );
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
  throw relayProtocolError(
    relaySource,
    "sent a control message this side does not know",
  );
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

/** The relay's 4005 refusal, with the relay's clock when its reason states a
 * usable time. */
class ProofExpiredRefusal extends ConnectionError {
  constructor(readonly relayClock: Date | undefined) {
    const cause: FailureCause = { kind: "relay-proof-expired" };
    super(failureCauseSentence(cause), "transport");
    markFailureCause(this, cause);
  }
}

function couldNotConnectError(
  relaySource: RelaySource | undefined,
): ConnectionError {
  return relayConnectionFailed(relaySource, "no-connection");
}

/**
 * The failure for a close the relay sent before forwarding started, on a
 * socket that had `opened` or not: the catalog's sentence for the cause the
 * code states. The close reason is read only as a 4005's time, never shown.
 * After a cut rotation a refused proof is the state
 * docs/spec/WEBSOCKET_RELAY.md, "A one-sided allocation", describes, whose
 * remedy names no step that replaces or removes the relay's key.
 */
function setupCloseError(
  event: CloseEvent,
  opened: boolean,
  { afterCutRotation, relaySource }: WebSocketRelayConnectionOptions,
): ConnectionError {
  const name = webSocketRelayCloseName(event.code);
  switch (name) {
    case "notEnrolled":
      return relayFailure({
        kind: "relay-key-refused",
        state: "not-enrolled",
        ...relaySourceFact(relaySource),
      });
    case "proofRefused":
      return relayFailure({
        kind: "relay-key-refused",
        state: afterCutRotation ? "other-key-after-rotation" : "other-key",
        ...relaySourceFact(relaySource),
      });
    case "proofExpired":
      return new ProofExpiredRefusal(relayClockOf(event.reason));
    case "roleTaken":
      return relayFailure({ kind: "role-taken", at: "relay" });
    case "relayFull":
      return relayConnectionFailed(relaySource, "full");
    case "internalError":
      return relayConnectionFailed(relaySource, "proof-not-checked");
    case "helloTimeout":
      return relayConnectionFailed(relaySource, "hello-timed-out");
    case "tooManyFragments":
    case "messageTooBig":
    case "helloMalformed":
    case "unexpectedMessage":
    case "controlFrameLimit":
      return relayConnectionFailed(relaySource, "refused-message");
    case "goingAway":
      return relayConnectionFailed(relaySource, "shut-down");
    case "idle":
      return relayConnectionFailed(relaySource, "idle");
    case "queueLimit":
      return relayConnectionFailed(relaySource, "partner-stopped-receiving");
    case "normal":
    case "partnerEnded":
      return relayFailure({ kind: "partner-left-before-start", at: "relay" });
    case undefined:
      return opened
        ? relayConnectionLost(relaySource, event.code)
        : couldNotConnectError(relaySource);
    default: {
      const unhandled: never = name;
      return unhandled;
    }
  }
}

/** The failure for a close the relay sent once forwarding had started, other
 * than the partner's clean close. */
function forwardingCloseError(
  event: CloseEvent,
  relaySource: RelaySource | undefined,
): ConnectionError {
  switch (event.code) {
    case WebSocketRelayCloseCode.partnerEnded:
      return relayConnectionFailed(relaySource, "partner-dropped");
    case WebSocketRelayCloseCode.idle:
      return relayConnectionFailed(relaySource, "idle");
    case WebSocketRelayCloseCode.goingAway:
      return relayConnectionFailed(relaySource, "shut-down");
    case WebSocketRelayCloseCode.queueLimit:
      return relayConnectionFailed(relaySource, "partner-stopped-receiving");
    default:
      return relayConnectionLost(relaySource, event.code);
  }
}

/** What {@link parkWebSocketRelayConnection} returns: core's parked relay. */
export type ParkedWebSocketRelayConnection = ParkedRelay;

/**
 * Dial the WebSocket relay at `options.url` and send the hello with a proof
 * under the exchange's relay key, holding this side's start until
 * {@link ParkedRelay.start} (docs/spec/WEBSOCKET_RELAY.md,
 * The web application's client).
 *
 * Until the exchange begins, a close the spec lists, or a partner that does
 * not answer this side's start within its wait, is followed by a new socket
 * {@link RELAY_REDIAL_INTERVAL_MS} later, while the pairing wait lasts. A proof
 * the relay refuses as expired is signed again once, on the second the refusal
 * states as the relay's clock, and so is every later proof. It never throws: an
 * address or relay key it refuses is its {@link ParkedRelay.failure}, of kind
 * `usage`.
 */
export function parkWebSocketRelayConnection(
  options: WebSocketRelayConnectionOptions,
): ParkedWebSocketRelayConnection {
  return new RelayParking(options);
}

/**
 * Open a {@link MessageConnection} to the exchange partner through the
 * WebSocket relay at `options.url` (docs/spec/WEBSOCKET_RELAY.md):
 * {@link parkWebSocketRelayConnection} with the start sent at once.
 *
 * It resolves once the relay has paired the partner and passed on the
 * partner's start. Frames are encoded and reassembled as on the WebRTC data
 * channel (core's `PeerJsFrameEncoder` and `BoundedInboundFrames`), and a
 * send hands its datagrams over a window at a time against the socket's
 * `bufferedAmount`. The caller wraps the connection in the key exchange and
 * its AEAD envelope, as on WebRTC.
 *
 * A flushing close sends the close sentinel and waits for the partner's
 * close to come back through the relay, the one delivery signal on this path;
 * how the wait ended goes to `onCloseOutcome`. The partner reading this
 * side's sentinel closes its socket, and this side does the same on reading
 * the partner's. A browser `WebSocket` cannot send a ping, so a parked
 * receive is kept alive by the relay's own pings, which the browser answers.
 *
 * @throws {ConnectionError} of kind `usage` for an address that is not a
 *         `wss` URL or has a fragment, a relay key no proof can be built
 *         from, or an address the browser refuses to open a socket to; of
 *         kind `transport` or `protocol` when the relay refuses
 *         the hello, the partner does not arrive within the budgets, or the
 *         relay sends something out of order.
 */
export function openWebSocketRelayConnection(
  options: WebSocketRelayConnectionOptions,
): Promise<MessageConnection> {
  return parkWebSocketRelayConnection(options).start();
}

function proofExpiredTwiceError(): ConnectionError {
  return relayFailure({ kind: "relay-proof-expired", relayClock: "used" });
}

/** One socket of a {@link RelayParking}, from its dial until it closes or the
 * exchange begins on it. */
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

class RelayParking implements ParkedRelay {
  readonly url: string;
  paired = false;
  partnerStarted = false;
  unanswered = false;
  failure: ConnectionError | undefined;

  private state: "dialing" | "open" | "failed" | "closed" = "dialing";
  private readonly socketUrl: string;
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
  private pairingWaitEnded = false;
  /** The relay's clock less this device's, once a 4005 has stated it. */
  private relayClockOffsetMs: number | undefined;
  private pairingTimer: ReturnType<typeof setTimeout> | undefined;
  private redialTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly onAbort = (): void => this.fail(setupCancelled());

  constructor(private readonly options: WebSocketRelayConnectionOptions) {
    this.url = options.url;
    let socketUrl = "";
    try {
      socketUrl = relaySocketUrl(options.url, options.relaySource);
    } catch (err) {
      this.fail(asConnectionError(err, "usage"));
    }
    this.socketUrl = socketUrl;
    if (this.state !== "dialing") return;
    if (options.signal?.aborted) {
      this.fail(setupCancelled());
      return;
    }
    options.signal?.addEventListener("abort", this.onAbort, { once: true });
    this.pairingTimer = setTimeout(
      () => this.onPairingWaitEnd(),
      this.pairingTimeoutMs(),
    );
    void this.dialSocket();
  }

  readonly onChange = (listener: () => void): (() => void) => {
    if (this.state === "closed") return () => {};
    const call = (): void => listener();
    this.listeners.add(call);
    return () => this.listeners.delete(call);
  };

  readonly start = (): Promise<MessageConnection> => {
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
  };

  readonly close = (): void => {
    if (this.state !== "dialing") return;
    this.state = "closed";
    this.listeners.clear();
    this.teardown(
      this.current?.startSent === true ? CLOSE_ABNORMAL : CLOSE_NORMAL,
    );
    this.paired = false;
    this.partnerStarted = false;
    this.starting?.reject(setupCancelled());
  };

  private pairingTimeoutMs(): number {
    return this.options.pairingTimeoutMs ?? DEFAULT_RELAY_PAIRING_TIMEOUT_MS;
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private async dialSocket(): Promise<void> {
    const now = (this.options.now ?? (() => new Date()))();
    let proof: WebSocketRelayProof;
    try {
      proof = await buildRelayProof(
        this.options,
        new Date(now.getTime() + (this.relayClockOffsetMs ?? 0)),
        this.relayClockOffsetMs !== undefined,
      );
    } catch (err) {
      this.fail(asConnectionError(err, "usage"));
      return;
    }
    if (this.state !== "dialing") return;
    const hello = helloFrame(this.options.exchangeId, proof);
    let socket: WebSocket;
    try {
      socket = openRelaySocket(this.socketUrl, this.options);
    } catch (err) {
      this.fail(asConnectionError(err, "usage"));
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
        () => this.onOpenExpired(current),
        this.options.openTimeoutMs ?? DEFAULT_RELAY_OPEN_TIMEOUT_MS,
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

  private onOpenExpired(current: RelaySocket): void {
    this.abandonSocket(current, couldNotConnectError(this.options.relaySource));
  }

  private abandonSocket(current: RelaySocket, reason: ConnectionError): void {
    current.detach();
    this.current = undefined;
    current.socket.close(CLOSE_ABNORMAL);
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
      this.options.startTimeoutMs ?? DEFAULT_RELAY_START_TIMEOUT_MS,
    );
  }

  /** Only the hello and the start have been sent on this pairing, so another
   * may take its place (docs/spec/WEBSOCKET_RELAY.md, A partner that does not
   * answer). */
  private onStartUnanswered(current: RelaySocket): void {
    this.unanswered = true;
    this.paired = false;
    this.options.onSetupClose?.(CLOSE_ABNORMAL);
    this.abandonSocket(current, this.partnerNotStarted());
    if (this.state === "dialing") this.notify();
  }

  private partnerNotStarted(): ConnectionError {
    return relayConnectionFailed(
      this.options.relaySource,
      "partner-not-started",
    );
  }

  private onSetupMessage(current: RelaySocket, event: MessageEvent): void {
    if (typeof event.data !== "string") {
      this.fail(
        relayProtocolError(
          this.options.relaySource,
          "passed on exchange data before both parties had started",
        ),
      );
      return;
    }
    let frame: RelayControlFrame;
    try {
      frame = readRelayControlFrame(event.data, this.options.relaySource);
    } catch (err) {
      this.fail(asConnectionError(err, "protocol"));
      return;
    }
    if (frame === "paired") {
      if (current.phase === "paired") {
        this.fail(
          relayProtocolError(
            this.options.relaySource,
            "paired this side twice",
          ),
        );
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
      this.fail(
        relayProtocolError(
          this.options.relaySource,
          "passed on the partner's start before pairing",
        ),
      );
      return;
    }
    if (this.partnerStarted) {
      this.fail(
        relayProtocolError(
          this.options.relaySource,
          "passed on the partner's start twice",
        ),
      );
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
    const error = setupCloseError(
      event,
      current.phase !== "connecting",
      this.options,
    );
    if (error instanceof ProofExpiredRefusal) {
      if (this.relayClockOffsetMs !== undefined)
        this.fail(proofExpiredTwiceError());
      else if (error.relayClock === undefined) this.fail(error);
      else {
        const now = (this.options.now ?? (() => new Date()))();
        this.relayClockOffsetMs = error.relayClock.getTime() - now.getTime();
        if (this.pairingWaitEnded) this.fail(error);
        else void this.dialSocket();
      }
      return;
    }
    if (!webSocketRelayRedialsOn(event.code)) {
      this.fail(error);
      return;
    }
    this.redial(error);
    if (wasPaired && this.state === "dialing") this.notify();
  }

  private redial(error: ConnectionError): void {
    this.lastSetupError = error;
    if (this.pairingWaitEnded) {
      this.fail(error);
      return;
    }
    this.redialTimer = setTimeout(() => {
      this.redialTimer = undefined;
      void this.dialSocket();
    }, this.options.redialIntervalMs ?? RELAY_REDIAL_INTERVAL_MS);
  }

  /** A pairing already formed outlives the wait; anything short of one ends
   * on the partner not arriving or not answering, or on the last close dialed
   * again on. */
  private onPairingWaitEnd(): void {
    this.pairingWaitEnded = true;
    if (this.state !== "dialing" || this.paired) return;
    if (this.current?.phase !== "awaiting-pair") {
      this.fail(
        this.lastSetupError ?? couldNotConnectError(this.options.relaySource),
      );
      return;
    }
    this.fail(
      this.unanswered
        ? this.partnerNotStarted()
        : relayFailure({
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
    const forwarding = forwardingConnection(current.socket, this.options);
    current.onMessage = forwarding.onMessage;
    current.onClose = forwarding.onClose;
    this.starting?.resolve(forwarding.connection);
  }

  private fail(error: ConnectionError): void {
    if (this.state !== "dialing") return;
    this.state = "failed";
    this.failure = error;
    this.teardown(CLOSE_ABNORMAL);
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
    if (
      current.socket.readyState === SOCKET_OPEN ||
      current.socket.readyState === SOCKET_CONNECTING
    )
      current.socket.close(code);
  }
}

function setupCancelled(): ConnectionError {
  return new ConnectionError(
    "the connection to the WebSocket relay was cancelled",
    "closed",
  );
}

/**
 * The connection over a socket whose pairing has started: the send window,
 * the bounded inbound path, and the close.
 */
function forwardingConnection(
  socket: WebSocket,
  options: WebSocketRelayConnectionOptions,
): {
  connection: MessageConnection;
  onMessage: (event: MessageEvent) => void;
  onClose: (event: CloseEvent) => void;
} {
  const sendWindowBytes = options.sendWindowBytes ?? SEND_WINDOW_BYTES;
  const sendWindowLowBytes =
    options.sendWindowLowBytes ?? SEND_WINDOW_LOW_BYTES;
  const closeDrainTimeoutMs =
    options.closeDrainTimeoutMs ?? DEFAULT_PEER_CLOSE_TIMEOUT_MS;
  let onMessage: (event: MessageEvent) => void = () => {};
  let onClose: (event: CloseEvent) => void = () => {};

  const connection = new QueuedMessageConnection(
    (controls) => {
      const encoder = new PeerJsFrameEncoder();
      const bounds = options.inboundFrames?.() ?? new BoundedInboundFrames();
      let peerCloseRead = false;
      let sendStopped = false;
      let sendQueue: Promise<void> = Promise.resolve();
      let wakeSend: (() => void) | undefined;
      // Set while a flushing close waits for the partner's relayed close.
      let settleCloseWait: ((outcome: PeerCloseOutcome) => void) | undefined;

      const socketOpen = () => socket.readyState === SOCKET_OPEN;
      const sendable = () => !sendStopped && socketOpen();
      const sendCut = () =>
        new ConnectionError(
          "the connection to the exchange partner closed before a message could be sent",
          "transport",
        );
      const waitForWindow = () =>
        new Promise<void>((resolve) => {
          const poll = setTimeout(done, SEND_WINDOW_POLL_INTERVAL_MS);
          wakeSend = done;
          function done(): void {
            clearTimeout(poll);
            wakeSend = undefined;
            resolve();
          }
        });

      const sendFrame = async (data: unknown): Promise<void> => {
        for (const datagram of encoder.encode(data)) {
          if (socket.bufferedAmount >= sendWindowBytes) {
            while (socket.bufferedAmount > sendWindowLowBytes) {
              if (!sendable()) throw sendCut();
              await waitForWindow();
            }
          }
          if (!sendable()) throw sendCut();
          socket.send(ownedBytes(datagram));
        }
      };

      onMessage = (event) => {
        if (typeof event.data === "string") {
          settleCloseWait?.("peer-gone");
          controls.fail(
            relayProtocolError(
              options.relaySource,
              "sent a control message after the exchange started",
            ),
          );
          return;
        }
        let outcome;
        try {
          outcome = bounds.accept(toFrameBytes(event.data));
        } catch (err) {
          settleCloseWait?.("peer-gone");
          controls.fail(asConnectionError(err, "protocol"));
          return;
        }
        if (outcome.kind === "pending") {
          controls.inboundProgress();
          return;
        }
        if (outcome.kind === "close") {
          peerCloseRead = true;
          settleCloseWait?.("peer-closed");
          // `finish`: the sentinel follows every frame the partner sent, so a
          // final frame may still be queued and is drained first.
          controls.finish(
            new ConnectionError("peer connection closed", "transport"),
          );
          return;
        }
        controls.deliver(outcome.value, outcome.receivedBytes);
      };
      onClose = (event) => {
        settleCloseWait?.(
          event.code === CLOSE_NORMAL ? "peer-closed" : "peer-gone",
        );
        if (event.code === CLOSE_NORMAL)
          controls.finish(
            new ConnectionError("peer connection closed", "transport"),
          );
        else controls.fail(forwardingCloseError(event, options.relaySource));
      };

      const waitForRelayedClose = () =>
        new Promise<PeerCloseOutcome>((resolve) => {
          const signal = options.signal;
          if (signal?.aborted) {
            resolve("run-aborted");
            return;
          }
          const settle = (outcome: PeerCloseOutcome) => {
            if (settleCloseWait !== settle) return;
            settleCloseWait = undefined;
            clearTimeout(ceiling);
            signal?.removeEventListener("abort", onAbort);
            resolve(outcome);
          };
          const onAbort = () => settle("run-aborted");
          const ceiling = setTimeout(
            () => settle("ceiling"),
            closeDrainTimeoutMs,
          );
          settleCloseWait = settle;
          signal?.addEventListener("abort", onAbort);
          try {
            socket.send(ownedBytes(packCloseSentinel()));
          } catch {
            settle("peer-gone");
          }
        });

      return {
        outboundWebRtcFrameBound: () => bounds.limits.maxFrameBytes,
        inboundPsiSetElementCeiling: () => BROWSER_PSI_SET_MAX_ELEMENTS,
        requireBinaryFrames: () => bounds.requireBinaryFrames(),
        send: (data) => {
          const frame = sendQueue.then(() => sendFrame(data));
          sendQueue = frame.catch(() => {});
          return frame;
        },
        close: async (closeOptions) => {
          sendStopped = true;
          wakeSend?.();
          if (closeOptions?.flush && socketOpen()) {
            await sendQueue;
            const outcome = socketOpen()
              ? await waitForRelayedClose()
              : "peer-gone";
            options.onCloseOutcome?.(outcome);
            socket.close(
              outcome === "peer-closed" ? CLOSE_NORMAL : CLOSE_ABNORMAL,
            );
            return;
          }
          // Having read the partner's sentinel, the clean close is what the
          // partner's own close waits for.
          socket.close(peerCloseRead ? CLOSE_NORMAL : CLOSE_ABNORMAL);
        },
        exchangesStillWorkingFrames: () => true,
      };
    },
    {
      byteCapacity: BROWSER_QUEUE_BYTE_CAPACITY,
      inactivityTimeoutMs:
        options.inactivityTimeoutMs ?? DEFAULT_RELAY_INACTIVITY_TIMEOUT_MS,
    },
  );
  return {
    connection,
    onMessage: (event) => onMessage(event),
    onClose: (event) => onClose(event),
  };
}
