import logLibrary from "loglevel";

import {
  DEFAULT_WEBRTC_PEER_TIMEOUT_MS,
  isTurnProviderEntry,
  turnUrlStunUrl,
} from "@alcove/connection-settings/connection";
import { PEERJS_SERIALIZATION } from "@alcove/webrtc/peerjsWire";
import {
  chainDetailCauses,
  ConnectionError,
  InternalConsistencyError,
  markStatesItsOwnNextStep,
  UsageError,
} from "@alcove/errors/errors";
import {
  failureCauseOf,
  failureCauseSentence,
  formatWaitDuration,
  markFailureCause,
  noDirectConnectionRelay,
} from "@alcove/failure-causes/failureCause";
import {
  mintRunRelayCredential,
  RELAY_CREDENTIAL_MAX_TTL_SECONDS,
  selectRunRelay,
} from "@alcove/relay/relayCredential";
import { deriveRendezvousPeerId } from "@alcove/webrtc/rendezvous";
import { signalingServerRefusal } from "@alcove/connection-settings/signalingServerAddress";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";

import { REPORT_LIBRARY_INCOMPATIBILITY } from "../libraryIncompatibility";
import {
  BROKER_MESSAGE,
  BROKER_OPEN_TIMEOUT_MS,
  BrokerIdTakenError,
  BrokerSocketDroppedError,
  BrokerUnreachableError,
  connectToBroker,
  signalingDefaultsApplied,
} from "./brokerClient";
import {
  describeSelectedCandidatePair,
  iceFailureDetails,
  readIceStats,
  relaysLeftOutDetails,
} from "./iceDiagnostics";
import {
  keyStoreWords,
  sentenceStart,
  type KeyStoreKind,
} from "../../keyStoreWords";

import type {
  BrokerClient,
  BrokerLocation,
  BrokerMessage,
} from "./brokerClient";
import type { SignalingCertificateProbe } from "./signalingTls";
import type { CheckWarning } from "@alcove/cli-contract";
import type { WebRTCConnectionConfig } from "@alcove/connection-settings/connection";
import type {
  FailureCause,
  NoDirectConnectionRelay,
} from "@alcove/failure-causes/failureCause";
import type {
  RelayCredential,
  RunRelayConnection,
  RunTurnServer,
} from "@alcove/relay/relayCredential";
import type { RendezvousRole } from "@alcove/relay-protocol/rendezvousRoles";
import type {
  DtlsVersion,
  RTCDataChannel,
  RTCIceCandidate,
  RTCIceServer,
  RTCPeerConnection,
} from "werift";

/**
 * Negotiation: a werift `RTCPeerConnection` brought to an open data channel
 * against a peer reached through the PeerJS broker.
 *
 * The two roles are asymmetric and fixed by what the web app already does, so a
 * CLI peer can meet a browser one. The ACCEPTOR dials: it creates the data
 * channel, offers, and offers again each time the broker reports the offer
 * expired undelivered, until it is answered. The INVITER listens: it waits for
 * an offer, answers it, and takes the channel the remote created.
 * Both derive the same pair of rendezvous ids from the shared secret
 * (`deriveRendezvousPeerId`), so neither has to be told the other's address.
 * Each waits for the other in bounded attempts, every one a fresh
 * registration under that id and a fresh peer connection.
 *
 * Two measured werift behaviours shape this module -- local candidates are
 * queued until this side's description is sent to the broker, and an
 * `iceServers` list holding a `stun` url replaces rather than extends werift's
 * built-in STUN default, while a list with no `stun` url, `turn` alone
 * included, still uses it, so a run lists a `stun` url derived from a UDP
 * `turn` url ({@link derivedStunUrls}) -- and one measured PeerJS behaviour: a second `OFFER` for a
 * connection id a browser peer holds replaces that connection. Each has its
 * assumptions and re-verification in docs/spec/WEBRTC_STACK.md. The broker's hold and expiry of frames for an
 * unregistered peer, which decides when the dialer offers again, is in
 * docs/spec/WEBRTC_TRANSPORT.md.
 */

const log = getLogger("webrtc");

/** Prefix PeerJS gives a DataConnection id, matched so a browser peer's logs read normally. */
const CONNECTION_ID_PREFIX = "dc_";

/**
 * Longest connectionId this side adopts from an offer. A real PeerJS
 * DataConnection id is a short `dc_<random>` string; this side echoes the
 * adopted id on every ANSWER and CANDIDATE it sends, so an over-long one from a
 * counterparty would push those outbound frames past the broker's inbound
 * `maxPayload` and get this side's socket closed -- a remote-triggered
 * rendezvous failure. An offered id that is not this short shape is not a PeerJS
 * peer's, so it is ignored and this side keeps the id it generated.
 */
export const MAX_CONNECTION_ID_LENGTH = 64;

/**
 * How many remote candidates are held while this side's description is not yet
 * applied. A candidate that arrives early is queued until the description can
 * apply it; a peer -- or a hostile broker registered under the derived id --
 * that never sends its OFFER/ANSWER could otherwise stream CANDIDATE frames for
 * the whole rendezvous budget and have every one retained, the one inbound
 * signaling path with no memory envelope. A real negotiation trickles at most a
 * few dozen candidates (one per interface, per address family, per configured
 * STUN/TURN), so this sits comfortably above any legitimate volume and bites
 * only a flood.
 */
export const MAX_PENDING_REMOTE_CANDIDATES = 128;

/**
 * How many remote candidates one attempt hands to the ICE agent, whether held
 * first or applied on arrival. Each applied candidate adds the pairs ICE checks
 * against every local candidate, so a peer -- or a hostile broker registered
 * under the derived id -- streaming CANDIDATE frames after its description
 * would otherwise grow that set for the whole attempt. The same ceiling as
 * {@link MAX_PENDING_REMOTE_CANDIDATES}; past it a candidate is dropped.
 */
export const MAX_APPLIED_REMOTE_CANDIDATES = 128;

/**
 * How long the acceptor waits after sending its offer for an answer or the
 * broker's `EXPIRE` before sending it again anyway. The vendored broker answers
 * a frame it holds for an absent peer with `EXPIRE` within about 6 s, and one
 * it will not hold at once, but reports nothing for a frame it has handed to
 * the peer's socket: an offer delivered to a partner whose socket then drops
 * before it answers is lost unreported. This is far enough past the hold that
 * the copy it replaces is no longer held.
 */
export const DEFAULT_UNREPORTED_OFFER_RESEND_MS = 30_000;

/**
 * The least time between two sends of the acceptor's offer on the broker's
 * `EXPIRE`. The vendored broker drops a held frame within about 6 s of queuing
 * it, so an offer sent this long after the last is never held beside it. An
 * `EXPIRE` inside the interval is not dropped: every one arriving there is
 * answered by a single send when the interval ends.
 */
export const MIN_OFFER_RESEND_INTERVAL_MS = 10_000;

/**
 * Total budget for the two parties to find each other. Human-timescale: one
 * operator's exchange may start well before the other's, and this is the same
 * ceiling the web app gives its own rendezvous wait.
 */
export const DEFAULT_RENDEZVOUS_TIMEOUT_MS = DEFAULT_WEBRTC_PEER_TIMEOUT_MS;

/**
 * How long one connection attempt waits for the partner before the wait tears
 * it down and starts a fresh one: a new broker registration, a new peer
 * connection and, when the run mints a relay credential, a new credential.
 * Well inside that credential's lifetime, and equal to the default rendezvous
 * budget, so a run left at the default makes one attempt. The measurement
 * behind it: docs/notes/cli-webrtc-attempt-cycle.md.
 */
export const WEBRTC_ATTEMPT_MS = 10 * 60 * 1000;

/**
 * How far past {@link WEBRTC_ATTEMPT_MS} the last attempt of a wait may run,
 * as a multiple of it, rather than leave the remainder to a short attempt of
 * its own.
 */
export const FINAL_ATTEMPT_STRETCH = 1.5;

/**
 * How long before an attempt ends, when another follows it, the acceptor
 * stops sending its offer. A browser inviter takes the first offer it is
 * handed, so an offer delivered in an attempt's last moments would be taken
 * and answered after this side had torn that connection down. This is above
 * the broker's 5 to 6 s hold of an offer for an absent partner plus the time
 * the partner takes to answer, so every offer a partner can take is answered
 * while the attempt is still up.
 */
const ATTEMPT_OFFER_QUIET_MS = 30_000;

/**
 * How long a registration answered `ID-TAKEN` is retried. The broker holds
 * the id of a socket that vanished without closing until its 90 s liveness
 * timeout passes, so one that follows a dropped network is refused for up to
 * that long; this is that timeout with margin. {@link ID_HELD_NOTICE} states
 * it.
 *
 * @internal
 */
export const ID_TAKEN_RETRY_WINDOW_MS = 120_000;

/** The first wait before a refused or failed registration is tried again; each later wait doubles, up to the maximum below. */
export const ID_TAKEN_RETRY_FIRST_DELAY_MS = 500;

/** The longest wait between two tries of a refused or failed registration. */
export const ID_TAKEN_RETRY_MAX_DELAY_MS = 10_000;

/** What a run says once, when its first registration is refused as `ID-TAKEN`. */
export const ID_HELD_NOTICE =
  "The coordination server still holds a connection for this side of the " +
  "exchange, probably from a run that was cut off. Trying again for up to 2 " +
  "minutes. If another run of this exchange is going, or your partner set " +
  "the same connection.role, stop this run and fix that first.";

/**
 * Ceiling on the data channel opening once both descriptions are exchanged.
 * Reaching it means the peer is present and negotiating but no candidate pair
 * ever worked -- a network path problem, not a peer that has not arrived -- so
 * it starts the next attempt, or on the wait's last attempt fails the wait. No
 * configuration setting reaches it: `webRtcDialFrom` never passes a
 * channel-open budget.
 */
export const DEFAULT_CHANNEL_OPEN_TIMEOUT_MS = 30_000;

/**
 * The STUN server a peer connection built with no `iceServers` list gathers
 * against. It is werift's own built-in, not an Alcove choice, so the value is
 * established by driving the library rather than by reading it: the integration
 * suite resolves this host to loopback and watches the real peer's STUN binding
 * request arrive on this port (`test/integration/webrtc/transport.test.ts`).
 *
 * An operator is told this endpoint before they hand a recurring exchange's
 * secret to a scheduler, so a stale copy of it is a false confidentiality
 * statement rather than a typo. Every copy outside this workspace -- the web
 * app's command-line export panel, which may not import across apps, and the
 * docs that state the default -- is held to this value by
 * `npm run check:stun-default-claims`.
 */
export const WERIFT_BUILT_IN_STUN_URI = "stun:stun.l.google.com:19302";

/**
 * The warning line for a run that uses the built-in default: its list holds no
 * `stun` url and no `turn` url a `stun` url is derived from
 * ({@link buildPeerConfiguration}).
 */
export const NO_STUN_URL_WARNING =
  `No stun server is set, so the built-in default (${WERIFT_BUILT_IN_STUN_URI}) ` +
  "learns this host's public address and that a session took place. Set " +
  "stun to use your own.";

/**
 * The built-in default's disclosure and the advice to set `stun`, as
 * {@link relaysLeftOutWarning} gives it.
 */
const BUILT_IN_STUN_DISCLOSURE =
  `With no \`stun\` url listed, the built-in default (${WERIFT_BUILT_IN_STUN_URI}) ` +
  "will be used to discover this host's public address. That address, and " +
  "the fact of a session, are disclosed to that server; no exchange content " +
  "is. Set `stun` on the connection to use your own server instead.";

/**
 * The warning line for a run whose every TURN url `allowed_relays` left out.
 * Where the list holds no `stun` url (`builtInStun`), werift uses its built-in
 * default, so the line gives that disclosure too, in place of
 * {@link NO_STUN_URL_WARNING}, since the operator did set `turn`. Composed
 * raw: the caller escapes it for display.
 */
export function relaysLeftOutWarning(
  leftOut: ReadonlyArray<string>,
  builtInStun = false,
): string {
  const warning =
    "connection.allowed_relays left out every TURN url this connection " +
    `lists (${redactPrivateKeyMaterial(leftOut.join(", "))}), so the run ` +
    "continues without a relay. Add the host of a relay to " +
    "connection.allowed_relays, or remove the setting.";
  return builtInStun ? `${warning} ${BUILT_IN_STUN_DISCLOSURE}` : warning;
}

/** The info line logged when the signaling socket is plaintext (see below). */
export const PLAINTEXT_SIGNALING_NOTICE =
  "this webrtc connection sets `secure: false`, so signaling runs over a " +
  "plain `ws:` socket: the rendezvous ids derived from the invitation " +
  "secret, both parties' session descriptions, and the candidate addresses " +
  "they gather all cross the network in the clear, disclosing each party's " +
  "network location to anything on the path and letting it disrupt the " +
  "rendezvous. Omit `secure` or set it to true to use TLS, which is " +
  "the default; leave it false only for a broker you reach without a " +
  "network in between, such as one on the same machine.";

/** A peer session: the open channel, and the teardown for everything under it. */
export interface WebRtcPeerSession {
  /** The open, reliable, ordered data channel. */
  channel: RTCDataChannel;
  /**
   * Whether the underlying peer connection is still up. Read by the clean
   * close's outbound drain, which exists to get a final frame to a LIVE peer:
   * once the peer has gone there is nothing left to drain to, and waiting on an
   * acknowledgement that will never come would turn a lost peer into a hang.
   */
  isConnected: () => boolean;
  /**
   * Whether the peer has ACKNOWLEDGED every byte handed to the channel. What a
   * clean close waits on before it tears anything down; see
   * {@link SctpDrainInternals} for why the channel's own `bufferedAmount` is not
   * that condition. `undefined` where that cannot be read, which ends a close's
   * wait and proves no delivery.
   */
  outboundAcknowledged: () => boolean | undefined;
  /**
   * Whether every byte handed to the channel has at least been TRANSMITTED,
   * acknowledged or not. The weaker condition, and the only one available for
   * the close sentinel itself: a peer closes on receiving it, so it stops
   * acknowledging at exactly that point and waiting for an acknowledgement of
   * the sentinel would always spend the whole close budget.
   */
  outboundTransmitted: () => boolean;
  /**
   * Install the handler called when the peer connection fails or closes, a
   * transient `disconnected` not counted. The only signal a party gets that
   * its partner has gone without saying so: a partner that crashes or drops
   * off the network sends nothing, so the data channel's own `close` never
   * comes and a consumer waiting on the channel alone would wait out its
   * inactivity budget instead. werift's consent-freshness check reaches
   * `failed` in about thirty seconds.
   */
  onDisconnected: (handler: () => void) => void;
  /** Tear down the channel, the peer connection and the broker socket. Idempotent. */
  close: () => Promise<void>;
}

/**
 * The two SCTP association queues that stand between a handed-off message and
 * the peer having it: `outboundQueue` holds chunks not yet transmitted, and
 * `sentQueue` holds chunks transmitted but not yet acknowledged. Both empty is
 * the only observable point at which tearing the connection down cannot lose
 * data; the channel's own `bufferedAmount` is not a refinement of that and
 * loses data if used instead. This reaches past werift's public API, so each
 * werift upgrade is re-verified against it -- the measurement behind it and
 * the checklist: docs/spec/WEBRTC_STACK.md.
 */
interface SctpDrainInternals {
  sctp: { sctp: { outboundQueue: SctpQueue; sentQueue: SctpQueue } };
}

/** A werift SCTP queue: an array before 0.26.0, a `FifoQueue` from it. */
interface SctpQueue {
  readonly length: number;
}

function isSctpQueue(queue: unknown): queue is SctpQueue {
  return (
    typeof queue === "object" &&
    queue !== null &&
    typeof (queue as { length?: unknown }).length === "number"
  );
}

/** Read the association's queues, or `undefined` if they are not as expected. */
function sctpQueues(
  peer: RTCPeerConnection,
): { outbound: number; sent: number } | undefined {
  const association = (peer as unknown as Partial<SctpDrainInternals>).sctp
    ?.sctp;
  if (association === undefined) return undefined;
  const { outboundQueue, sentQueue } = association;
  if (!isSctpQueue(outboundQueue) || !isSctpQueue(sentQueue)) return undefined;
  return { outbound: outboundQueue.length, sent: sentQueue.length };
}

/**
 * Assert the SCTP queues {@link sctpOutboundAcknowledged} reads are present.
 * Encodes the dependency assumption as a check rather than a comment: without
 * these the clean close has no acknowledgement to wait on, and a final frame is
 * lost silently. Called once the channel is open, where the association exists.
 *
 * @throws {ConnectionError} of kind `usage` if the internals are not as expected.
 */
export function assertSctpDrainSupported(peer: RTCPeerConnection): void {
  if (sctpQueues(peer) !== undefined) return;
  log.debug(
    "the installed werift does not expose sctp.sctp.outboundQueue / " +
      "sentQueue, which the flushing close waits on",
  );
  throw new ConnectionError(
    "the installed WebRTC library does not support the clean close this " +
      "exchange needs, so a final message could be lost when the connection " +
      "closes. This build of Alcove is not compatible with that library; " +
      `${REPORT_LIBRARY_INCOMPATIBILITY}.`,
    "usage",
  );
}

/**
 * Has the peer acknowledged everything handed to the channel? `undefined`
 * where the queues cannot be read.
 *
 * `assertSctpDrainSupported` guarantees the queues are readable at channel
 * open, not for the rest of the session, so `undefined` is reachable -- chiefly
 * once the association behind them has been torn down. A flushing close stops
 * waiting there, since no further acknowledgement can be read; a close that
 * found the connection ended does not take it as delivery.
 *
 * @internal exported for testing
 */
export function sctpOutboundAcknowledged(
  peer: RTCPeerConnection,
): boolean | undefined {
  const queues = sctpQueues(peer);
  if (queues === undefined) return undefined;
  return queues.outbound === 0 && queues.sent === 0;
}

/**
 * Has everything handed to the channel at least been put on the wire? `true`
 * where the queues cannot be read: only a close's wait reads this, and it has
 * nothing left to wait on there.
 *
 * @internal exported for testing
 */
export function sctpOutboundTransmitted(peer: RTCPeerConnection): boolean {
  const queues = sctpQueues(peer);
  if (queues === undefined) return true;
  return queues.outbound === 0;
}

export interface WebRtcPeerOptions {
  /** Where the signaling broker lives. */
  location: BrokerLocation;
  /** Which end of the rendezvous this party is. */
  role: RendezvousRole;
  /** The invitation's shared secret; both rendezvous ids derive from it. */
  sharedSecret: string;
  /**
   * The acceptor's previous shared secret, which an earlier run left in its
   * key file. While it is given, the acceptor also waits for its partner at
   * the pair of ids this secret derives, where a partner that did not save
   * the new secret waits (docs/spec/KEY_EXCHANGE.md, "WebRTC rendezvous
   * peer-id derivation"). The inviter ignores it.
   */
  previousSharedSecret?: string;
  /** The store holding {@link previousSharedSecret}; the key file when absent. */
  previousSecretKeptIn?: KeyStoreKind;
  /**
   * Whether the run's key store still holds what it did when the run loaded
   * {@link sharedSecret} and {@link previousSharedSecret}. Read in two cases,
   * in each of which another run may have replaced the secrets since this one
   * loaded them: once the coordination server has refused the run as
   * `ID-TAKEN`, since another run may have held the id; and once the partner
   * has not answered at a WebSocket relay, since the run then goes on waiting,
   * before each later relay dial and when a relay opens.
   */
  loadedSecretsStored?: () => Promise<boolean>;
  /** Called each time a registration is refused as `ID-TAKEN`. */
  onIdTaken?: () => void;
  /**
   * Called once, with {@link ID_HELD_NOTICE}, when a first registration is
   * refused as `ID-TAKEN` and is to be tried again.
   */
  onIdHeld?: (notice: string) => void;
  /** ICE servers, already resolved. Empty or absent selects werift's default. */
  iceServers?: Array<RTCIceServer>;
  /**
   * The TURN urls `allowed_relays` left out of this run, as the connection
   * names them; a failure with no channel names them and the remedy.
   */
  relaysLeftOut?: string[];
  /**
   * The WebSocket relay urls `allowed_relays` left out of this run, as the
   * connection or the invitation names them; a failure with no channel names
   * them after the TURN urls.
   */
  webSocketRelaysLeftOut?: string[];
  /** Whether the run lists a WebSocket relay beside this rendezvous; stated in
   * a failure to form a path. */
  webSocketRelayListed?: boolean;
  /**
   * Resolves the ICE servers each attempt after the first is built with. Absent,
   * every attempt is built from `iceServers`.
   */
  attemptIceServers?: AttemptIceServers;
  /** How long the whole wait for the partner may take. */
  rendezvousTimeoutMs?: number;
  /** See {@link WEBRTC_ATTEMPT_MS}. */
  attemptMs?: number;
  /** See {@link ATTEMPT_OFFER_QUIET_MS}. */
  attemptOfferQuietMs?: number;
  /** See {@link ID_TAKEN_RETRY_WINDOW_MS}. */
  idTakenRetryWindowMs?: number;
  channelOpenTimeoutMs?: number;
  /** See {@link DEFAULT_UNREPORTED_OFFER_RESEND_MS}. */
  unreportedOfferResendMs?: number;
  signal?: AbortSignal;
  /**
   * Constructs the peer connection; injected so a unit test can assert the
   * configuration it is handed without standing up ICE.
   */
  peerConnectionFactory?: (
    configuration: WeriftPeerConfiguration,
  ) => RTCPeerConnection;
  /**
   * Constructs the broker socket; forwarded to {@link connectToBroker} so a
   * unit test can drive the whole negotiation -- which frame goes out when --
   * against a scripted broker.
   */
  socketFactory?: (url: string) => WebSocket;
  /** Forwarded to {@link connectToBroker}, as `socketFactory` is. */
  certificateProbe?: SignalingCertificateProbe;
  /**
   * Called once, when the coordination server first accepts this party's
   * registration (its `OPEN`); a later attempt's registration does not call it.
   * A throw from it ends the run as an {@link InternalConsistencyError}, never
   * as a transport failure.
   */
  onRegistered?: () => void;
  /**
   * Called once, when the partner's session description first arrives on any
   * attempt: the partner is online, and no channel to it has opened yet.
   */
  onPartnerReached?: () => void;
  /**
   * Called each time the wait meets a failure of the path to the partner, on
   * any attempt: see {@link WebRtcPathFailure}. The wait itself goes on as it
   * would without the call, so a caller holding another path decides what
   * follows (docs/spec/WEBRTC_TRANSPORT.md, Falling back to the WebSocket
   * relay).
   */
  onPathFailed?: (failure: WebRtcPathFailure) => void;
}

/**
 * A failure of the path to the partner that a fallback starts on:
 * - `channel-not-opened`: the channel-open budget expired, whether or not
 *   another attempt follows;
 * - `connection-failed`: the peer connection reported `failed`, or its data
 *   channel closed before it opened;
 * - `signaling-unreachable`: a registration with the coordination server
 *   failed with no refusal from it, or its socket dropped and so failed the
 *   wait. A certificate that did not verify is not one.
 */
export type WebRtcPathFailure =
  "channel-not-opened" | "connection-failed" | "signaling-unreachable";

/**
 * Why a connection attempt after the first starts, recorded as the attempt
 * before it ended:
 * - `partner-not-connected`: that attempt reached its bound with no session
 *   description from the partner; `waitedMs` is the wait so far.
 * - `partner-reconnected`: the partner, having been answered, offered a new
 *   connection that this attempt meets.
 * - `signaling-dropped`: the coordination server connection closed or failed
 *   before the partner sent its session description.
 * - `channel-not-opened`: the partner sent its session description, but the
 *   data channel did not open within the channel-open budget.
 */
export type AttemptStartReason =
  | { kind: "partner-not-connected"; waitedMs: number }
  | { kind: "partner-reconnected" }
  | { kind: "signaling-dropped" }
  | { kind: "channel-not-opened" };

/**
 * Resolves the ICE server list a connection attempt after the first is built
 * with, and the line logged when it starts.
 */
export type AttemptIceServers = (
  reason: AttemptStartReason,
) => Promise<AttemptIceServerList>;

/** A fresh ICE server list, and the line logged when an attempt starts with it. */
export interface AttemptIceServerList {
  iceServers: Array<RTCIceServer>;
  notice: string;
}

/**
 * PeerJS API key the vendored broker (and the public PeerJS cloud) serves under,
 * used when the connection names none.
 */
const DEFAULT_BROKER_KEY = "peerjs";

/**
 * The refusal an invite gets for a `connection.server.host` that is not a
 * bare authority by @alcove/connection-settings's `isBareSignalingHost`, the rule every acceptor
 * applies, so no invitation goes out naming a host no acceptor dials. Value-free
 * for the reason @alcove/connection-settings's `WEBRTC_BROKER_HOST_REFUSED` states.
 */
export const WEBRTC_INVITATION_HOST_REFUSED =
  "this webrtc connection's server `host` is not a host name or IP address " +
  "alone (an IPv6 address goes in square brackets), so no acceptor could dial " +
  "an invitation naming it. Set `connection.server.host` to the host name or " +
  "bracketed address alone, with the port in `connection.server.port`.";

/**
 * Resolve a webrtc connection's `server` block into the broker location the
 * signaling socket dials.
 *
 * Every default here is the one a PeerJS client applies to the same omission, so
 * a connection block authored against a PeerJS deployment's documentation
 * reaches the same socket from the CLI: the root path, the `peerjs` API key, and
 * the scheme's standard port. The exception is `secure`, which a browser client
 * infers from the page it was served over and the CLI cannot -- see
 * {@link WebRTCServer.secure} for why an omitted value is TLS.
 *
 * It is also where `host` and `path` are refused for shape, since both routes
 * here -- an operator's `alcove.yaml` and the invitation endpoint an offline
 * accept persists -- can hold a partner-supplied value. The rule is @alcove/connection-settings's
 * {@link signalingServerRefusal}, whose delimiters are the ones the browser
 * acceptor refuses. The rest of the bare-authority rule (no port
 * in the host) is @alcove/connection-settings's `bareSignalingAuthority`, which the dial applies
 * through `brokerAuthority` and the browser acceptor applies with the
 * delimiters. The refused characters and both routes are recorded in
 * docs/spec/WEBRTC_TRANSPORT.md.
 * `key` needs no equivalent refusal: it cannot appear on an invitation
 * endpoint and is encoded as a query parameter.
 *
 * A location that resolves to plaintext is logged at info rather than
 * refused, here because this is the one place the choice becomes a socket the
 * run will dial; what that discloses is recorded in docs/CLI.md.
 *
 * @throws {UsageError} if the configured port is not a dialable 1-65535 value,
 *   or if `host` or `path` has a shape that could move the authority.
 */
export function brokerLocationFromConnection(
  server: WebRTCConnectionConfig["server"],
  inform: (message: string) => void = (message) => log.info(message),
): BrokerLocation {
  const { secure, port, path } = signalingDefaultsApplied(server);
  const refusal = signalingServerRefusal(server);
  if (refusal !== undefined) throw new UsageError(refusal.message);
  // Past the refusals, so a connection that fails to resolve at all gets its
  // refusal alone rather than a line about a socket nothing will dial.
  if (!secure) inform(PLAINTEXT_SIGNALING_NOTICE);
  return {
    host: server.host,
    port,
    path,
    key: server.key ?? DEFAULT_BROKER_KEY,
    secure,
  };
}

/**
 * Resolve a webrtc connection's relay servers into the ICE server list the
 * peer connection is built with: the connection's own `stun`/`turn` entries
 * followed by the invitation's relay, per kind (`selectRunRelay`).
 *
 * @param runRelayCredential The credential minted for this run
 *   (`relayCredentialForRun`), presented to every TURN url the invitation's
 *   relay names and to every own `turn` entry that sets no username or
 *   credential. Required when the selection holds either.
 * @throws {Error} if a TURN url that takes the run's credential is selected
 *   and no credential was supplied, which is a fault in the caller.
 */
export function iceServersFromConnection(
  connection: Pick<
    WebRTCConnectionConfig,
    "stun" | "turn" | "invitationRelay" | "allowedRelays"
  >,
  runRelayCredential?: RelayCredential,
): Array<RTCIceServer> {
  const { stun, turn } = selectRunRelay(connection);
  const servers: Array<RTCIceServer> = [];
  if (stun !== undefined && stun.length > 0) {
    servers.push({ urls: stun });
  }
  for (const server of turn ?? [])
    servers.push(turnIceServer(server, runRelayCredential));
  return servers;
}

/**
 * The ICE server entry a run lists for one selected TURN url: the entry's own
 * static pair, or else the run's minted credential.
 *
 * @throws {Error} if the url takes the run's credential and none was
 *   supplied, which is a fault in the caller.
 */
export function turnIceServer(
  server: RunTurnServer,
  runRelayCredential: RelayCredential | undefined,
): RTCIceServer {
  if (server.credential !== undefined)
    return {
      urls: server.url,
      username: server.username,
      credential: server.credential,
    };
  if (runRelayCredential === undefined)
    throw new InternalConsistencyError(
      "turnIceServer: a TURN url that takes the run's credential " +
        "is selected but no relay credential was minted for this run",
    );
  // `credential_type: hmac-sha1` describes how a deployment MINTS a
  // time-limited credential, not how a client presents it: the minted value
  // is still sent as the password, so both types take the same shape here.
  return {
    urls: server.url,
    username: runRelayCredential.username,
    credential: runRelayCredential.credential,
  };
}

/**
 * The refusal a run gets when an own `turn` entry sets no username or
 * credential and the run holds no shared secret to mint one from.
 *
 * @internal exported for testing
 */
export function turnEntryNeedsSecretMessage(url: string): string {
  return (
    `the turn entry for ${url} sets no username or credential, so its ` +
    "credential is minted from the exchange's shared secret, and this run " +
    "holds none. Establish one with 'alcove invite' and 'alcove accept', " +
    "or set username and credential on the entry."
  );
}

/**
 * Mint this run's TURN credential, or return `undefined` when the run
 * presents none. A credential is minted when the run lists a TURN url the
 * invitation's relay names, or an own `turn` entry that sets no username or
 * credential: from the current shared secret, for
 * `RELAY_CREDENTIAL_MAX_TTL_SECONDS` (`mintRunRelayCredential`), and never
 * stored. Async, unlike the rest of the dial's resolution, because the key
 * derivation is.
 *
 * With no shared secret, an own entry needing a minted credential is refused
 * here by name, and the invitation's urls alone yield `undefined`, which the
 * dial itself refuses.
 *
 * @throws {UsageError} if an own `turn` entry needs a minted credential and
 *   `sharedSecret` is undefined.
 */
export async function relayCredentialForRun(
  connection: RunRelayConnection,
  sharedSecret: string | undefined,
  now: Date,
): Promise<RelayCredential | undefined> {
  const takesMinted = (selectRunRelay(connection).turn ?? []).filter(
    (server) => server.credential === undefined,
  );
  if (takesMinted.length === 0) return undefined;
  if (sharedSecret === undefined) {
    const ownUnset = takesMinted.find((server) => server.source === "own");
    if (ownUnset !== undefined)
      throw new UsageError(turnEntryNeedsSecretMessage(ownUnset.url));
    return undefined;
  }
  return mintRunRelayCredential(sharedSecret, now);
}

/**
 * The ICE servers each connection attempt after the first dials with, for a
 * run presenting a minted TURN credential: a credential minted from
 * `sharedSecret` at `now()` as the attempt starts, so every attempt reaches the
 * relay with one it accepts however long the wait.
 */
export function relayCredentialPerAttempt(
  connection: Pick<
    WebRTCConnectionConfig,
    "stun" | "turn" | "invitationRelay" | "allowedRelays"
  >,
  sharedSecret: string,
  now: () => Date = () => new Date(),
): AttemptIceServers {
  return async (reason) => {
    const credential = await mintRunRelayCredential(sharedSecret, now());
    return {
      iceServers: iceServersFromConnection(connection, credential),
      notice: relayCredentialAttemptNotice(credential, reason),
    };
  };
}

/**
 * The line a run prints when a connection attempt after the first starts with
 * a new credential: why it starts, and the credential's expiry.
 */
export function relayCredentialAttemptNotice(
  credential: RelayCredential,
  reason: AttemptStartReason,
): string {
  return (
    `${newAttemptClause(reason)} with a ` +
    `new relay credential that expires at ${credential.expiresAt.toISOString()}`
  );
}

/**
 * The opening of the line a run prints when a connection attempt after the
 * first starts: what ended the last one, and that a new one starts.
 */
export function newAttemptClause(reason: AttemptStartReason): string {
  return (
    `${attemptStartCause(reason)}, so a new connection attempt starts` +
    attemptPurposeSuffix(reason)
  );
}

function attemptPurposeSuffix(reason: AttemptStartReason): string {
  return reason.kind === "partner-reconnected" ? " to meet it" : "";
}

/** What ended the attempt before one that starts for `reason`, as a clause. */
function attemptStartCause(reason: AttemptStartReason): string {
  switch (reason.kind) {
    case "partner-not-connected":
      return (
        "the exchange partner has not connected within " +
        waitSoFar(reason.waitedMs)
      );
    case "partner-reconnected":
      return "the exchange partner started a new connection";
    case "signaling-dropped":
      return "the connection to the coordination server was lost";
    case "channel-not-opened":
      return "the connection to the exchange partner did not open";
  }
}

/**
 * A wait in whole minutes once it reaches one, else in whole seconds and at
 * least one, so a short wait is never stated as zero.
 */
function waitSoFar(ms: number): string {
  return formatWaitDuration(
    ms >= 60_000
      ? Math.floor(ms / 60_000) * 60_000
      : Math.max(1, Math.floor(ms / 1000)) * 1000,
  );
}

/**
 * The line a run prints when it holds a minted TURN credential: its lifetime
 * and expiry, the one TURN url the run contacts, the first listed, and whether
 * that url is presented the credential. An invitation's url is the partner's
 * text, so it is named escaped.
 */
export function relayCredentialNotice(
  connection: RunRelayConnection,
  credential: RelayCredential,
): string {
  const turn = selectRunRelay(connection).turn ?? [];
  return (
    "the run's relay credential is derived from the exchange's shared " +
    `secret, valid for ${RELAY_CREDENTIAL_MAX_TTL_SECONDS / 60} minutes, and ` +
    `expires at ${credential.expiresAt.toISOString()}. ` +
    allocationSentence(turn)
  );
}

/**
 * Which TURN url a run presents a credential to and allocates on, and the
 * other urls configured to take the minted credential that are not contacted.
 */
function allocationSentence(turn: RunTurnServer[]): string {
  const allocating = turn[0];
  if (allocating === undefined)
    throw new InternalConsistencyError(
      "relayCredentialNotice: a minted credential with no TURN url listed",
    );
  const named =
    allocating.source === "own"
      ? `your own TURN server at ${allocating.url}`
      : "the first TURN server your partner's invitation named, at " +
        redactAndSanitizeForDisplay(allocating.url);
  const staticCredential = allocating.credential !== undefined;
  const notContacted = turn
    .slice(1)
    .filter((server) => server.credential === undefined)
    .map((server) =>
      server.source === "own"
        ? server.url
        : redactAndSanitizeForDisplay(server.url),
    );
  const others =
    notContacted.length === 0
      ? ""
      : ` The other urls listed, ${notContacted.join(", ")}, are configured ` +
        `to take the ${staticCredential ? "minted " : ""}credential, and ` +
        "the run does not contact them.";
  return staticCredential
    ? "The minted credential reaches no relay in this run: the run " +
        `allocates its relay on ${named} and presents that entry's own ` +
        `credential instead.${others}`
    : `The run presents it to, and allocates its relay on, ${named}.${others}`;
}

/** The `RTCConfiguration` fields the peer connection is constructed with. */
export interface WeriftPeerConfiguration {
  iceServers?: Array<RTCIceServer>;
  /** Set by the relay check alone ({@link gatherRelayCandidate}). */
  iceTransportPolicy?: "relay";
  /**
   * Set to `false` by the relay check alone: its TURN-only list would
   * otherwise make werift add its built-in STUN host, whose name werift
   * resolves even under the relay policy.
   */
  iceUseDefaultStunServer?: false;
  /** See {@link incomingCheckVerification}. */
  sped: true;
  /** See {@link incomingCheckVerification}. */
  dtls: { protocolVersions: ReadonlyArray<DtlsVersion> };
}

/**
 * The options every peer connection the CLI builds is given so that its ICE
 * agent drops an incoming Binding request with no valid MESSAGE-INTEGRITY:
 * werift checks it only with `sped` on, which requires DTLS 1.3 among the
 * offered versions. DTLS 1.2 is offered beside it, since a peer on werift's
 * default options, a CLI on werift 0.28.0 among them, offers 1.2 alone
 * (docs/spec/WEBRTC_STACK.md).
 */
export function incomingCheckVerification(): Pick<
  WeriftPeerConfiguration,
  "sped" | "dtls"
> {
  return { sped: true, dtls: { protocolVersions: ["1.2", "1.3"] } };
}

/** Where {@link buildPeerConfiguration} logs its lines, at their levels. */
export interface PeerConfigurationNotices {
  /** A line that stays a warning. */
  warn(message: string): void;
  /** A line logged at info. */
  info(message: string): void;
}

const SILENT_PEER_CONFIGURATION_NOTICES: PeerConfigurationNotices = {
  warn: () => {},
  info: () => {},
};

/**
 * The configuration object the peer connection is constructed with, and the
 * point the built-in STUN warning is emitted from.
 *
 * An empty list is NOT passed through as an empty list: to werift an empty
 * `iceServers` and an absent one both mean "use the built-in default", so
 * omitting it keeps the two from looking different when they are not. Both arms
 * are driven in webrtcIceConfiguration.test.ts -- an empty list and no list each
 * yield no `iceServers` with the warning, and a non-empty list is passed on,
 * which is what makes it, and not the default, the list actually used. What werift falls
 * back to when it is given neither is measured by the integration suite.
 *
 * A non-empty list is cut to its first STUN url and its first TURN url
 * ({@link firstStunAndTurnUrl}): a run allocates on, presents a credential to,
 * and enrolls for that one TURN url alone. Where the cut list holds no STUN
 * url, the STUN url derived from that TURN url ({@link derivedStunUrls}) is
 * added, so the run's own relay answers the address lookup in place of the
 * built-in default. A run left on the default warns, in the `allowed_relays`
 * line where that setting emptied the TURN list.
 */
export function buildPeerConfiguration(
  iceServers: Array<RTCIceServer> | undefined,
  notices: PeerConfigurationNotices = log,
  relaysLeftOut: ReadonlyArray<string> = [],
): WeriftPeerConfiguration {
  const kept = firstStunAndTurnUrl(iceServers ?? []);
  const derived = kept.some(listsStunUrl) ? [] : derivedStunUrls(kept);
  const used = derived.length > 0 ? [...kept, { urls: derived }] : kept;
  const builtInStun = !used.some(listsStunUrl);
  const relaysEmptied =
    relaysLeftOut.length > 0 && !(iceServers ?? []).some(listsTurnUrl);
  if (relaysEmptied) {
    const line = redactAndSanitizeForDisplay(
      relaysLeftOutWarning(relaysLeftOut, builtInStun),
      { maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH },
    );
    // On the built-in default the line also gives its disclosure, which stays
    // at warn as NO_STUN_URL_WARNING does.
    if (builtInStun) notices.warn(line);
    else notices.info(line);
  } else if (builtInStun) notices.warn(NO_STUN_URL_WARNING);
  return used.length === 0
    ? incomingCheckVerification()
    : { iceServers: used, ...incomingCheckVerification() };
}

/**
 * The line {@link buildPeerConfiguration} warns with for a run of `connection`
 * whose `stun` list is written and empty, composed raw, with the setting it is
 * about: `connection.allowed_relays` where that left out every TURN url.
 * `undefined` where the run gives none, and where `turn` names a provider,
 * whose answer decides it.
 */
export function emptyStunListWarning(
  connection: Pick<
    WebRTCConnectionConfig,
    "stun" | "turn" | "invitationRelay" | "allowedRelays"
  >,
): CheckWarning | undefined {
  if (connection.stun?.length !== 0) return undefined;
  if (connection.turn?.some(isTurnProviderEntry)) return undefined;
  const { stun = [], turn = [], turnLeftOut = [] } = selectRunRelay(connection);
  const leftOut = turnLeftOut.map(({ url }) => url);
  let warning: string | undefined;
  buildPeerConfiguration(
    [...stun, ...turn.map(({ url }) => url)].map((urls) => ({ urls })),
    { warn: (message) => (warning = message), info: () => {} },
    leftOut,
  );
  if (warning === undefined) return undefined;
  return warning === NO_STUN_URL_WARNING
    ? { setting: "connection.stun", message: warning }
    : {
        setting: "connection.allowed_relays",
        message: relaysLeftOutWarning(leftOut, true),
      };
}

/**
 * The `stun:` url each `turn:` url of `iceServers` that runs over UDP names,
 * in list order and each once: a `turn:` url whose `transport` is unset or
 * `udp`, at its host and port, 3478 where it names none. A `turns:` url and a
 * `transport=tcp` one give none, since werift gathers a server-reflexive
 * address over UDP alone (docs/spec/WEBRTC_STACK.md). The entry's username and
 * credential are not carried: a STUN Binding request takes none.
 */
export function derivedStunUrls(
  iceServers: ReadonlyArray<RTCIceServer>,
): Array<string> {
  const derived: Array<string> = [];
  for (const server of iceServers) {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    for (const url of urls) {
      const stun = turnUrlStunUrl(url);
      if (stun !== undefined && !derived.includes(stun)) derived.push(stun);
    }
  }
  return derived;
}

/**
 * The first `stun:`/`stuns:` url and the first `turn:`/`turns:` url of
 * `iceServers`, each in an entry of its own that keeps its server's other
 * fields, in list order. werift gathers from every url it is given, and
 * the relay credential notice, the relay check and the registrar enrollment
 * each name the first TURN url as the one a run contacts.
 */
function firstStunAndTurnUrl(
  iceServers: ReadonlyArray<RTCIceServer>,
): Array<RTCIceServer> {
  const kept: Array<RTCIceServer> = [];
  let stunKept = false;
  let turnKept = false;
  for (const server of iceServers) {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    for (const url of urls) {
      const isStun = /^stuns?:/i.test(url);
      const isTurn = /^turns?:/i.test(url);
      if ((isStun && stunKept) || (isTurn && turnKept) || (!isStun && !isTurn))
        continue;
      if (isStun) stunKept = true;
      else turnKept = true;
      kept.push({ ...server, urls: Array.isArray(server.urls) ? [url] : url });
    }
  }
  return kept;
}

/** Whether a server entry lists a `turn:` or `turns:` url. */
function listsTurnUrl(server: RTCIceServer): boolean {
  const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
  return urls.some((url) => /^turns?:/i.test(url));
}

/** Whether a server entry lists a `stun:` or `stuns:` url. */
function listsStunUrl(server: RTCIceServer): boolean {
  const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
  return urls.some((url) => /^stuns?:/i.test(url));
}

/**
 * Construct werift's peer connection, loading the library at the point of use.
 *
 * The import is deferred rather than static because it is not free: werift and
 * its dependency tree cost the CLI bundle roughly 0.3 s to load, and the CLI
 * bundles to a single CommonJS file whose external `require`s all run at
 * startup -- so a static import here would put that cost on every invocation,
 * `alcove --version` included, for a channel most runs never open. The
 * measurement and its basis are recorded once, at the lint rule that holds
 * this deferral: the `no-restricted-syntax` entry banning a value import (or
 * re-export) of werift across `apps/cli/src` (eslint.config.mjs).
 */
async function defaultPeerConnection(
  configuration: WeriftPeerConfiguration,
): Promise<RTCPeerConnection> {
  const werift = await import("werift");
  return new werift.RTCPeerConnection(configuration);
}

/**
 * Whether a peer connection whose channel has opened is still up. werift can
 * open the channel while the state is still `connecting`, and reports a
 * partner silent for a few seconds as `disconnected`; only `failed`, about
 * thirty seconds into the silence, or `closed` ends the connection
 * (docs/spec/WEBRTC_STACK.md).
 */
function peerConnectionUp(peer: RTCPeerConnection): boolean {
  return peer.connectionState !== "failed" && peer.connectionState !== "closed";
}

async function closePeer(peer: RTCPeerConnection): Promise<void> {
  try {
    await peer.close();
  } catch {
    // A peer connection already closed by a failure path throws on a second
    // close, and the caller is tearing it down either way.
  }
}

/** What one TURN server answered the relay check's gathering. */
export interface RelayCandidateAnswer {
  /** Whether a relay candidate was among this side's when gathering ended. */
  gathered: boolean;
  /**
   * The distinct error codes of the peer connection's `icecandidateerror`
   * events, in arrival order.
   */
  errorCodes: ReadonlyArray<number>;
}

/**
 * Ask one TURN server for a relay address the way a run's ICE gathering does:
 * a peer connection with a run's options listing `server` alone, werift's
 * built-in STUN server left out, gathering relay candidates only
 * so that a host candidate cannot be read as an answer, for a local offer. Resolves whether a relay candidate is among
 * this side's once gathering completes or `signal` aborts, with the error
 * codes of the peer connection's `icecandidateerror` events until then, and
 * closes the peer connection either way, so an abort ends a gather still in
 * progress.
 *
 * Of each `icecandidateerror` it reads the numeric `errorCode` alone, never
 * the `errorText`: the relay writes that text, and werift's masking of the
 * TURN username and credential in it is not relied on
 * (docs/spec/WEBRTC_STACK.md).
 */
export async function gatherRelayCandidate(
  server: RTCIceServer,
  signal: AbortSignal,
): Promise<RelayCandidateAnswer> {
  const errorCodes: Array<number> = [];
  if (signal.aborted) return { gathered: false, errorCodes };
  const peer = await defaultPeerConnection({
    iceServers: [server],
    iceTransportPolicy: "relay",
    iceUseDefaultStunServer: false,
    ...incomingCheckVerification(),
  });
  peer.onicecandidateerror = ({ errorCode }) => {
    if (Number.isSafeInteger(errorCode) && !errorCodes.includes(errorCode))
      errorCodes.push(errorCode);
  };
  let onAbort: (() => void) | undefined;
  try {
    const aborted = new Promise<"aborted">((resolve) => {
      if (signal.aborted) {
        resolve("aborted");
        return;
      }
      onAbort = () => resolve("aborted");
      signal.addEventListener("abort", onAbort, { once: true });
    });
    const gatheringEnded = new Promise<"gathered">((resolve) => {
      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState === "complete") resolve("gathered");
      };
    });
    peer.createDataChannel("relay-check");
    // werift gathers inside setLocalDescription, so it is raced against the
    // abort; once the bound has cut it short, its settling is ignored.
    const described = peer
      .setLocalDescription(await peer.createOffer())
      .then(() => "described" as const);
    described.catch(() => undefined);
    if (
      (await Promise.race([described, aborted])) === "described" &&
      peer.iceGatheringState !== "complete"
    )
      await Promise.race([gatheringEnded, aborted]);
    const report = await readIceStats(peer);
    return {
      gathered: report?.localRelayGathered === true,
      errorCodes: [...errorCodes],
    };
  } finally {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
    await closePeer(peer);
  }
}

/** A fresh PeerJS-shaped DataConnection id. */
function newConnectionId(): string {
  return `${CONNECTION_ID_PREFIX}${Math.random().toString(36).slice(2)}`;
}

/**
 * The connectionId this side adopts from an offer, or `undefined` to keep its
 * own. A PeerJS id is a short run of URL-safe characters; anything longer than
 * {@link MAX_CONNECTION_ID_LENGTH} or outside that alphabet is not one, and is
 * refused rather than echoed back on every outbound frame.
 */
function adoptableConnectionId(offered: unknown): string | undefined {
  if (typeof offered !== "string") return undefined;
  if (offered.length === 0 || offered.length > MAX_CONNECTION_ID_LENGTH)
    return undefined;
  if (!/^[A-Za-z0-9_-]+$/.test(offered)) return undefined;
  return offered;
}

/** The `{type, sdp}` a broker payload holds, if it holds one. */
function sessionDescriptionFrom(
  payload: unknown,
): { type: "offer" | "answer"; sdp: string } | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const sdp = (payload as { sdp?: unknown }).sdp;
  if (typeof sdp !== "object" || sdp === null) return undefined;
  const { type, sdp: text } = sdp as { type?: unknown; sdp?: unknown };
  if ((type !== "offer" && type !== "answer") || typeof text !== "string")
    return undefined;
  return { type, sdp: text };
}

/**
 * The plain object form of a locally-gathered candidate, as a `CANDIDATE`
 * payload holds it. werift's `RTCIceCandidate` is a class instance whose
 * `toJSON` produces exactly the browser-shaped
 * `{candidate, sdpMid, sdpMLineIndex, usernameFragment}` a PeerJS peer expects,
 * so the conversion goes through it rather than reading the fields off the
 * instance -- one place for the wire shape, and it stays right if werift adds a
 * field.
 */
function candidateToPayload(
  candidate: RTCIceCandidate,
): Record<string, unknown> {
  return { ...candidate.toJSON() };
}

/** The candidate object a CANDIDATE payload holds, if it holds one. */
function candidateFrom(payload: unknown): Record<string, unknown> | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const candidate = (payload as { candidate?: unknown }).candidate;
  if (typeof candidate !== "object" || candidate === null) return undefined;
  return candidate as Record<string, unknown>;
}

const ID_STILL_HELD_NOTICE =
  "the coordination server still holds this party's peer id from an earlier " +
  "connection; registering again shortly";

/**
 * The `ID-TAKEN` refusal of a run whose key store holds other secrets than the
 * run loaded: another run of this side held the id, and rotated them.
 */
export class StoredSecretsReplacedError extends BrokerIdTakenError {}

/**
 * Check, in a run the coordination server refused as `ID-TAKEN`, that its key
 * store still holds the secrets it loaded.
 *
 * @throws {StoredSecretsReplacedError} when it does not.
 */
export async function assertLoadedSecretsStored(
  options: Pick<WebRtcPeerOptions, "loadedSecretsStored">,
): Promise<void> {
  if ((await options.loadedSecretsStored?.()) === false)
    throw new StoredSecretsReplacedError();
}

/** What a run's `ID-TAKEN` refusals lead to, shared by its rendezvous where it
 * waits under two secrets. */
interface HeldIdRefusals {
  /** Record the refusal of a first registration, or of a later one. */
  refused(registration: "first" | "later"): void;
  /** {@link assertLoadedSecretsStored} once any was refused, else nothing. */
  assertSecretsStored(): Promise<void>;
}

function heldIdRefusals(
  options: Pick<
    WebRtcPeerOptions,
    "loadedSecretsStored" | "onIdTaken" | "onIdHeld"
  >,
): HeldIdRefusals {
  let idTaken = false;
  let noticeGiven = false;
  return {
    refused: (registration) => {
      idTaken = true;
      options.onIdTaken?.();
      if (registration === "later" || noticeGiven) return;
      noticeGiven = true;
      options.onIdHeld?.(ID_HELD_NOTICE);
    },
    assertSecretsStored: async () => {
      if (idTaken) await assertLoadedSecretsStored(options);
    },
  };
}

/** What a rendezvous whose signal aborted rejects with, at every phase. */
function rendezvousCancelledError(): ConnectionError {
  return new ConnectionError("the WebRTC rendezvous was cancelled", "closed");
}

/** Resolve after `ms`, or reject with `cancelled()` as soon as `signal` aborts. */
function waitUnlessCancelled(
  ms: number,
  signal: AbortSignal | undefined,
  cancelled: () => ConnectionError,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelled());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(cancelled());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * The refusal a wait gets when a re-registration is still answered `ID-TAKEN`
 * once {@link ID_TAKEN_RETRY_WINDOW_MS} has passed: longer than the broker
 * holds the id of a socket that vanished, so something else holds it.
 */
function idTakenAfterRetryError(windowMs: number): ConnectionError {
  const cause: FailureCause = {
    kind: "role-taken",
    at: "coordination-server",
    heldMs: windowMs,
  };
  return markFailureCause(
    new ConnectionError(failureCauseSentence(cause), "usage"),
    cause,
  );
}

/**
 * Whether a channel the partner opened delivers every message, in order: it is
 * ordered and limits neither retransmissions nor packet lifetime. The framing
 * and the protocol above it assume both, so any other channel is refused.
 */
function deliversEveryMessageInOrder(
  channel: Pick<
    RTCDataChannel,
    "ordered" | "maxRetransmits" | "maxPacketLifeTime"
  >,
): boolean {
  return (
    channel.ordered === true &&
    (channel.maxRetransmits === null || channel.maxRetransmits === undefined) &&
    (channel.maxPacketLifeTime === null ||
      channel.maxPacketLifeTime === undefined)
  );
}

/** The refusal of a partner's channel that can lose or reorder messages. */
function partnerChannelNotReliableError(): ConnectionError {
  const cause: FailureCause = { kind: "partner-channel-not-reliable" };
  return markStatesItsOwnNextStep(
    markFailureCause(
      new ConnectionError(failureCauseSentence(cause), "protocol"),
      cause,
    ),
  );
}

/**
 * Bring up a data channel to the rendezvous peer, resolving once it is open.
 *
 * The wait for the partner is a series of connection attempts, each a fresh
 * broker registration and peer connection bounded by `attemptMs`, until the
 * partner arrives or `rendezvousTimeoutMs` passes. Every attempt that ends,
 * and every failure path, tears down what it built -- the channel, the peer
 * connection and the broker socket -- so a failed rendezvous leaves no
 * registered id and no half-open connection behind.
 *
 * A first registration answered `ID-TAKEN` is tried again for
 * {@link ID_TAKEN_RETRY_WINDOW_MS}: the broker may still hold the id of a run
 * that was cut. Another run of this side is refused the same way, and may
 * rotate the secret, so once a registration is refused the run offers to or
 * answers a partner, and takes its channel, only while the key store holds the
 * secrets the run loaded.
 *
 * An acceptor given a previous secret ({@link WebRtcPeerOptions.previousSharedSecret})
 * waits under both secrets at once ({@link openUnderBothSecrets}).
 */
export async function openWebRtcPeerSession(
  callerOptions: WebRtcPeerOptions,
): Promise<WebRtcPeerSession> {
  let partnerReached = false;
  const options: WebRtcPeerOptions = {
    ...callerOptions,
    onPartnerReached: () => {
      if (partnerReached) return;
      partnerReached = true;
      callerOptions.onPartnerReached?.();
    },
  };
  const { role, sharedSecret, previousSharedSecret } = options;
  if (
    role !== "acceptor" ||
    previousSharedSecret === undefined ||
    previousSharedSecret === sharedSecret
  )
    return openRendezvous(options, { heldId: heldIdRefusals(options) });
  return openUnderBothSecrets(options, previousSharedSecret);
}

/**
 * The acceptor's wait while its key file holds a previous secret: one
 * rendezvous under each secret, each registering under the acceptor id its
 * secret derives and offering to the inviter id beside it, since an inviter
 * checks that an offer comes from the acceptor id of the secret it holds. The
 * first to open is the session and ends the other. A rendezvous whose wait ran
 * out leaves the outcome to the other, which ends at the same deadline unless
 * a partner it met keeps it going, and of two waits that ran out the one that
 * reached the partner is the failure; any other failure ends both, as it would
 * end a single rendezvous. A refusal of either as `ID-TAKEN` is the
 * run's, so each then checks the key store. Both build from one configured list, so the first logs the lines
 * {@link buildPeerConfiguration} gives for it, once for the run, and the second
 * logs none.
 */
async function openUnderBothSecrets(
  options: WebRtcPeerOptions,
  previousSharedSecret: string,
): Promise<WebRtcPeerSession> {
  const { noun } = keyStoreWords(options.previousSecretKeptIn ?? "file");
  log.info(
    `the ${noun} holds the shared secret from before an earlier run, so ` +
      "this run also looks for your partner under that secret",
  );
  let registered = false;
  const onRegistered = (): void => {
    if (registered) return;
    registered = true;
    options.onRegistered?.();
  };
  const heldId = heldIdRefusals(options);
  const legs = [options.sharedSecret, previousSharedSecret].map(
    (secret, index) => {
      const ended = new AbortController();
      const opened = openRendezvous(
        {
          ...options,
          sharedSecret: secret,
          signal:
            options.signal === undefined
              ? ended.signal
              : AbortSignal.any([options.signal, ended.signal]),
          onRegistered,
        },
        {
          notices: index === 0 ? log : SILENT_PEER_CONFIGURATION_NOTICES,
          heldId,
        },
      ).then(
        (session) => ({ session }),
        (error: unknown) => ({ error }),
      );
      return { ended, opened };
    },
  );
  const first = await Promise.race(
    legs.map((leg, index) =>
      leg.opened.then((outcome) => ({ index, outcome })),
    ),
  );
  const other = legs[1 - first.index]!;
  const outcome = first.outcome;
  if ("error" in outcome && waitRanOut(outcome.error)) {
    const last = await other.opened;
    if ("error" in last)
      throw failureCauseOf(last.error)?.kind === "partner-never-arrived"
        ? outcome.error
        : last.error;
    return last.session;
  }
  other.ended.abort();
  const late = await other.opened;
  if ("session" in late) await late.session.close();
  if ("error" in outcome) throw outcome.error;
  return outcome.session;
}

/**
 * {@link openWebRtcPeerSession} under the one secret `options` names. The
 * first attempt logs its configuration's lines to `notices`; later attempts
 * log none. A first registration answered `ID-TAKEN` to the end of its retry
 * fails with that first refusal.
 */
async function openRendezvous(
  options: WebRtcPeerOptions,
  {
    notices = log,
    heldId,
  }: { notices?: PeerConfigurationNotices; heldId: HeldIdRefusals },
): Promise<WebRtcPeerSession> {
  const {
    location,
    role,
    sharedSecret,
    iceServers,
    relaysLeftOut,
    webSocketRelaysLeftOut,
    webSocketRelayListed = false,
    attemptIceServers,
    rendezvousTimeoutMs = DEFAULT_RENDEZVOUS_TIMEOUT_MS,
    attemptMs = WEBRTC_ATTEMPT_MS,
    attemptOfferQuietMs = ATTEMPT_OFFER_QUIET_MS,
    idTakenRetryWindowMs = ID_TAKEN_RETRY_WINDOW_MS,
    channelOpenTimeoutMs = DEFAULT_CHANNEL_OPEN_TIMEOUT_MS,
    unreportedOfferResendMs = DEFAULT_UNREPORTED_OFFER_RESEND_MS,
    signal,
    peerConnectionFactory,
    socketFactory,
    certificateProbe,
    onRegistered,
    onPartnerReached,
    onPathFailed,
  } = options;

  const [inviterId, acceptorId] = await Promise.all([
    deriveRendezvousPeerId(sharedSecret, "inviter"),
    deriveRendezvousPeerId(sharedSecret, "acceptor"),
  ]);
  const localId = role === "inviter" ? inviterId : acceptorId;
  const remoteId = role === "inviter" ? acceptorId : inviterId;
  const startedAt = Date.now();
  const deadline = startedAt + rendezvousTimeoutMs;

  // The last attempt that reached the partner, for a wait that then runs out.
  let reached:
    { relay: NoDirectConnectionRelay; path?: UnformedPath } | undefined;

  const arrivalTimeout = (): ConnectionError => {
    if (reached !== undefined) {
      const waited = formatWaitDuration(rendezvousTimeoutMs);
      const { summary, details } = reached.path ?? {
        summary:
          "the exchange partner's session description arrived, but no data " +
          "channel opened",
        details: [],
      };
      const error = noDirectConnectionError(reached.relay, {
        summary: `${summary}; this run's wait of ${waited} then ended with no connection`,
        details,
      });
      waitsRanOut.add(error);
      return error;
    }
    const cause = {
      kind: "partner-never-arrived",
      channel: "webrtc",
      waitedMs: rendezvousTimeoutMs,
    } as const;
    log.debug(
      `the exchange partner did not ` +
        `${role === "acceptor" ? "answer" : "offer"} within ` +
        formatWaitDuration(rendezvousTimeoutMs),
    );
    return markFailureCause(
      new ConnectionError(failureCauseSentence(cause), "transport"),
      cause,
    );
  };
  const buildPeer = async (
    servers: Array<RTCIceServer> | undefined,
    notices?: PeerConfigurationNotices,
  ): Promise<RTCPeerConnection> => {
    const configuration = buildPeerConfiguration(
      servers,
      notices,
      relaysLeftOut,
    );
    return peerConnectionFactory === undefined
      ? await defaultPeerConnection(configuration)
      : peerConnectionFactory(configuration);
  };

  const serversForAttempt = async (
    attempt: number,
    reason: AttemptStartReason | undefined,
  ): Promise<Array<RTCIceServer> | undefined> => {
    if (reason === undefined) return iceServers;
    if (attemptIceServers === undefined) {
      log.debug(
        `${attemptStartCause(reason)}; starting connection attempt ` +
          `${attempt + 1}${attemptPurposeSuffix(reason)}`,
      );
      return iceServers;
    }
    let next: AttemptIceServerList;
    try {
      next = await attemptIceServers(reason);
    } catch (err) {
      throw err instanceof ConnectionError || failureCauseOf(err) !== undefined
        ? err
        : new ConnectionError(
            "a new WebRTC connection attempt could not be started with a " +
              "fresh relay credential",
            "transport",
            { cause: err },
          );
    }
    log.info(next.notice);
    return next.iceServers;
  };

  const register = async (
    negotiation: Negotiation,
    reregistration: boolean,
  ): Promise<BrokerClient> => {
    const connect = (openTimeoutMs?: number): Promise<BrokerClient> =>
      connectToBroker({
        location,
        id: localId,
        handlers: {
          onMessage: (message) => negotiation.onBrokerMessage(message),
          onClose: (error) => negotiation.brokerEnded(error),
        },
        openTimeoutMs,
        signal,
        socketFactory,
        certificateProbe,
      });
    let firstRefusal: BrokerIdTakenError | undefined;
    if (!reregistration) {
      try {
        return await connect();
      } catch (err) {
        if (
          err instanceof BrokerUnreachableError ||
          err instanceof BrokerSocketDroppedError
        )
          onPathFailed?.("signaling-unreachable");
        if (!(err instanceof BrokerIdTakenError)) throw err;
        heldId.refused("first");
        firstRefusal = err;
      }
    }
    // The signaling server has answered this run once already, so a refusal
    // or an unreachable server is waited out within the rendezvous deadline
    // rather than failing at once, as an unreachable server does on a first
    // registration. The broker holds the id of a socket that vanished without
    // closing until its liveness timeout, so `ID-TAKEN` gets its own window.
    let refusedSince: number | undefined;
    let unreachableReported = false;
    let delayMs = ID_TAKEN_RETRY_FIRST_DELAY_MS;
    if (firstRefusal !== undefined) {
      refusedSince = Date.now();
      log.debug(ID_STILL_HELD_NOTICE);
      await waitUnlessCancelled(
        Math.min(delayMs, Math.max(0, deadline - refusedSince)),
        signal,
        rendezvousCancelledError,
      );
      if (Date.now() >= deadline) throw firstRefusal;
      delayMs *= 2;
    }
    for (;;) {
      // A retry's open wait ends with the rendezvous deadline, not past it.
      const openTimeoutMs = Math.min(
        BROKER_OPEN_TIMEOUT_MS,
        Math.max(1, deadline - Date.now()),
      );
      try {
        return await connect(openTimeoutMs);
      } catch (err) {
        const idTaken = err instanceof BrokerIdTakenError;
        const unreachable =
          err instanceof BrokerUnreachableError ||
          err instanceof BrokerSocketDroppedError;
        if (!idTaken && !unreachable) throw err;
        if (idTaken) heldId.refused("later");
        if (unreachable) onPathFailed?.("signaling-unreachable");
        // The deadline cut this open short, so the wait for the partner ran
        // out, not the open's own bound the clipped number would report.
        const cause = failureCauseOf(err);
        if (
          openTimeoutMs < BROKER_OPEN_TIMEOUT_MS &&
          cause?.kind === "coordination-server-connection-failed" &&
          cause.failure === "no-confirmation"
        )
          throw arrivalTimeout();
        const now = Date.now();
        if (now >= deadline)
          throw idTaken ? (firstRefusal ?? arrivalTimeout()) : err;
        let waitMs = Math.min(delayMs, deadline - now);
        if (idTaken) {
          refusedSince ??= now;
          const windowLeftMs = refusedSince + idTakenRetryWindowMs - now;
          if (windowLeftMs <= 0)
            throw firstRefusal ?? idTakenAfterRetryError(idTakenRetryWindowMs);
          waitMs = Math.min(waitMs, windowLeftMs);
          log.debug(ID_STILL_HELD_NOTICE);
        } else if (!unreachableReported) {
          unreachableReported = true;
          log.info(
            retryNotice(
              err,
              "trying again until the wait for the partner ends",
            ),
          );
        } else {
          log.debug(retryNotice(err, "registering again shortly"));
        }
        await waitUnlessCancelled(waitMs, signal, rendezvousCancelledError);
        if (Date.now() >= deadline)
          throw idTaken ? (firstRefusal ?? arrivalTimeout()) : err;
        delayMs = Math.min(2 * delayMs, ID_TAKEN_RETRY_MAX_DELAY_MS);
      }
    }
  };

  const reportRegistered = (): void => {
    try {
      onRegistered?.();
    } catch (err) {
      throw new InternalConsistencyError(
        "the action run after the coordination server accepted this " +
          "party's registration failed",
        { cause: err },
      );
    }
  };

  const runAttempt = async (
    attempt: number,
    previous: NextAttempt | undefined,
  ): Promise<AttemptOutcome> => {
    const servers = await serversForAttempt(attempt, previous?.reason);
    // The first build already logged the same configured list.
    const peer = await buildPeer(
      servers,
      attempt === 0 ? notices : SILENT_PEER_CONFIGURATION_NOTICES,
    );
    const relay = noDirectConnectionRelay({
      turn: servers?.some(listsTurnUrl) === true,
      websocket: webSocketRelayListed,
      leftOut:
        (relaysLeftOut?.length ?? 0) + (webSocketRelaysLeftOut?.length ?? 0) >
        0,
    });
    const negotiation = new Negotiation({
      peer,
      role,
      remoteId,
      channelOpenTimeoutMs,
      unreportedOfferResendMs,
      relaysLeftOut,
      webSocketRelaysLeftOut,
      arrivalTimeout,
      partnerRestart: previous?.partnerRestart,
      signal,
      relay,
      onPartnerReached: () => {
        reached = { ...reached, relay };
        onPartnerReached?.();
      },
      onPathUnformed: (path) => {
        reached = { relay, path };
      },
      onPathFailed,
    });
    let broker: BrokerClient | undefined;
    let torn = false;
    const teardown = async (): Promise<void> => {
      if (torn) return;
      torn = true;
      broker?.close();
      await closePeer(peer);
    };
    try {
      broker = await register(negotiation, attempt > 0);
      await heldId.assertSecretsStored();
      if (signal?.aborted) throw rendezvousCancelledError();
      if (attempt === 0) reportRegistered();
      const remainingMs = deadline - Date.now();
      const finalAttempt = remainingMs <= attemptMs * FINAL_ATTEMPT_STRETCH;
      const result = await negotiation.run(broker, {
        boundMs: finalAttempt ? Math.max(remainingMs, 0) : attemptMs,
        finalAttempt,
        offerQuietMs: attemptOfferQuietMs,
      });
      if ("ended" in result) {
        await teardown();
        return { next: nextAttemptAfter(result.ended, Date.now() - startedAt) };
      }
      const channel = result.opened;
      assertSctpDrainSupported(peer);
      await logSelectedCandidatePair(peer, signal);
      await heldId.assertSecretsStored();
      // Take the state hook back off the negotiation, whose interest in it
      // ended when the channel opened.
      // Reaching `failed` or `closed` is the partner lost: docs/spec/WEBRTC_TRANSPORT.md#the-clean-close.
      let onLost: (() => void) | undefined;
      peer.onconnectionstatechange = () => {
        log.debug("the peer connection is now", peer.connectionState);
        if (peerConnectionUp(peer)) return;
        onLost?.();
      };
      return {
        session: {
          channel,
          isConnected: () => peerConnectionUp(peer),
          outboundAcknowledged: () => sctpOutboundAcknowledged(peer),
          outboundTransmitted: () => sctpOutboundTransmitted(peer),
          onDisconnected: (handler) => {
            onLost = handler;
          },
          close: teardown,
        },
      };
    } catch (err) {
      await teardown();
      throw err;
    }
  };

  let next: NextAttempt | undefined;
  for (let attempt = 0; ; attempt += 1) {
    if (attempt > 0) {
      if (signal?.aborted) throw rendezvousCancelledError();
      if (Date.now() >= deadline) throw arrivalTimeout();
    }
    const outcome = await runAttempt(attempt, next);
    if ("session" in outcome) return outcome.session;
    next = outcome.next;
  }
}

/** The attempt that follows one that ended unmet `waitedMs` into the wait. */
function nextAttemptAfter(end: AttemptEnd, waitedMs: number): NextAttempt {
  switch (end.cause) {
    case "partner-not-connected":
      return { reason: { kind: end.cause, waitedMs } };
    case "partner-reconnected":
      return { reason: { kind: end.cause }, partnerRestart: end.restart };
    case "signaling-dropped":
    case "channel-not-opened":
      return { reason: { kind: end.cause } };
  }
}

/**
 * Report which candidate pair the open channel runs over.
 *
 * The remote candidate type is the partner's own token, so it is escaped here,
 * at the log sink, rather than composed raw (CONTRIBUTING.md, Operator-facing
 * escaping). A report that names no pair says so: an operator comparing two
 * runs learns as much from the absence as from a type.
 *
 * Everything below is one debug line, and collecting the statistics is bounded
 * rather than instant, so a level that prints nothing skips the collection: a
 * peer whose `getStats` stalls must not cost the open channel that ceiling for
 * a line no one reads.
 */
async function logSelectedCandidatePair(
  peer: RTCPeerConnection,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (log.getLevel() > logLibrary.levels.DEBUG) return;
  const report = await readIceStats(peer, signal);
  if (report === undefined) {
    log.debug("the data channel opened; no ICE statistics were available");
    return;
  }
  const pair = describeSelectedCandidatePair(report);
  if (pair === undefined) {
    log.debug(
      "the data channel opened; ICE reported no selected candidate pair",
    );
    return;
  }
  log.debug(
    `the data channel opened over candidate pair ${redactAndSanitizeForDisplay(pair)}`,
  );
}

/**
 * A budget as the operator reads and sets it: `--peer-timeout` takes a
 * `<int><unit>` duration, so an expiry quoting milliseconds names a number the
 * flag does not accept and a supervisor cannot act on.
 */
function budgetSeconds(ms: number): string {
  return `${ms / 1000}s`;
}

/**
 * A notice that a wait goes on past `error`: a catalog sentence is a whole
 * sentence, so `next` follows it as one; other error text is a clause.
 */
function retryNotice(error: unknown, next: string): string {
  const text = sanitizeErrorForDisplay(error);
  return text.endsWith(".")
    ? `${text} ${sentenceStart(next)}.`
    : `${text}; ${next}`;
}

/** How an attempt that reached the partner failed to form a path: what this
 * side saw end, and what ICE gathered, received and tried. */
interface UnformedPath {
  summary: string;
  details: ReadonlyArray<string>;
}

/** The catalog's `no-direct-connection` failure, with `path` as its cause
 * chain, one link each. */
function noDirectConnectionError(
  relay: NoDirectConnectionRelay,
  { summary, details }: UnformedPath,
): ConnectionError {
  const cause: FailureCause = { kind: "no-direct-connection", relay };
  return markFailureCause(
    new ConnectionError(failureCauseSentence(cause), "transport", {
      cause: chainDetailCauses([summary, ...details]),
    }),
    cause,
  );
}

/** The failures of a wait that ran out after reaching the partner, which are
 * of the same kind as one attempt's. */
const waitsRanOut = new WeakSet<Error>();

/** Whether `error` is a wait for the partner that ran out. */
function waitRanOut(error: unknown): boolean {
  return (
    failureCauseOf(error)?.kind === "partner-never-arrived" ||
    (error instanceof Error && waitsRanOut.has(error))
  );
}

interface NegotiationOptions {
  peer: RTCPeerConnection;
  role: RendezvousRole;
  remoteId: string;
  channelOpenTimeoutMs: number;
  unreportedOfferResendMs: number;
  /** See {@link WebRtcPeerOptions.relaysLeftOut}; named in a failure. */
  relaysLeftOut?: string[];
  /** See {@link WebRtcPeerOptions.webSocketRelaysLeftOut}; named in a failure. */
  webSocketRelaysLeftOut?: string[];
  /** The failure the wait's last attempt ends with when the partner sent it no description. */
  arrivalTimeout: () => ConnectionError;
  /** The partner's new connection the attempt before this one ended on, which this one answers. */
  partnerRestart?: PartnerRestart;
  signal?: AbortSignal;
  /** What the run had of a relay; stated in a failure. */
  relay: NoDirectConnectionRelay;
  /** Called when this attempt takes the partner's session description. */
  onPartnerReached: () => void;
  /** Called when this attempt reached the partner and ends with no path to it,
   * and another attempt follows. */
  onPathUnformed: (path: UnformedPath) => void;
  /** See {@link WebRtcPeerOptions.onPathFailed}. */
  onPathFailed?: (failure: WebRtcPathFailure) => void;
}

/** How long one attempt runs, and whether another follows it. */
interface AttemptPlan {
  boundMs: number;
  /** No attempt follows, so reaching the bound unmet fails the wait. */
  finalAttempt: boolean;
  /** See {@link ATTEMPT_OFFER_QUIET_MS}; applies only when another attempt follows. */
  offerQuietMs: number;
}

/**
 * The offer of a new connection a partner made to an inviter that had
 * answered its last one. The broker delivered it, so it sends no `EXPIRE` and
 * holds nothing for the next registration: the next attempt answers it.
 */
interface PartnerRestart {
  offer: BrokerMessage;
}

/**
 * Why an attempt ended with no partner met, latched as it ends; see
 * {@link AttemptStartReason} for each cause.
 */
type AttemptEnd =
  | { cause: "partner-not-connected" }
  | { cause: "partner-reconnected"; restart: PartnerRestart }
  | { cause: "signaling-dropped" }
  | { cause: "channel-not-opened" };

/** What {@link Negotiation.run} resolves with: the open channel, or why the attempt ended. */
type NegotiationResult = { opened: RTCDataChannel } | { ended: AttemptEnd };

/** Why the next attempt starts, and the partner's offer it answers, if any. */
interface NextAttempt {
  reason: AttemptStartReason;
  partnerRestart?: PartnerRestart;
}

/** How one connection attempt ended: the partner met, or the next attempt to start. */
type AttemptOutcome = { session: WebRtcPeerSession } | { next: NextAttempt };

/**
 * Hold a remote candidate until a remote description can apply it. Bounded,
 * and past the cap the surplus is dropped rather than failing the rendezvous:
 * a legitimate late description still applies the ones held, and a peer that
 * only floods candidates cannot grow this without bound. Dropping is silent --
 * logging per candidate would itself be a log-flood vector, the same reason
 * BoundedInboundFrames evicts silently.
 */
function holdRemoteCandidate(
  queue: Array<Record<string, unknown>>,
  candidate: Record<string, unknown>,
): void {
  if (queue.length < MAX_PENDING_REMOTE_CANDIDATES) queue.push(candidate);
}

/** The connection id a broker payload names, if it names one. */
function namedConnectionId(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const named = (payload as { connectionId?: unknown }).connectionId;
  return typeof named === "string" ? named : undefined;
}

/**
 * One connection attempt's state machine, kept as a class because the broker
 * hands messages in at any point and both roles have to survive a frame
 * arriving before the step that consumes it.
 */
class Negotiation {
  private readonly options: NegotiationOptions;
  readonly peer: RTCPeerConnection;
  private broker: BrokerClient | undefined;
  /**
   * The one connection every inbound message is interpreted against: this
   * side's own until the inviter adopts the id of the offer it answers.
   */
  private connectionId = newConnectionId();
  /** Local candidates gathered before this side's description reached the broker. */
  private readonly pendingLocalCandidates: Array<Record<string, unknown>> = [];
  /** Every local candidate sent so far, re-sent with each re-sent offer. */
  private readonly sentLocalCandidates: Array<Record<string, unknown>> = [];
  /** Remote candidates that arrived before a remote description could apply them. */
  private readonly pendingRemoteCandidates: Array<Record<string, unknown>> = [];
  /** Remote candidates handed to the ICE agent; see {@link MAX_APPLIED_REMOTE_CANDIDATES}. */
  private appliedRemoteCandidates = 0;
  /** Remote candidates being handed to the ICE agent, counted against the cap. */
  private inFlightRemoteCandidates = 0;
  private localDescriptionSent = false;
  private remoteDescriptionSet = false;
  private answered = false;
  private answerAccepted = false;
  /** Set once the attempt's quiet period begins; see {@link ATTEMPT_OFFER_QUIET_MS}. */
  private offersClosed = false;
  private channel: RTCDataChannel | undefined;
  private channelOpenTimer: ReturnType<typeof setTimeout> | undefined;
  /** Running once the attempt's bound passed with the partner engaged. */
  private engagedGraceTimer: ReturnType<typeof setTimeout> | undefined;
  /** Set by {@link run}; absent before it, when no timer can have fired. */
  private plan: AttemptPlan | undefined;
  /** Set once the run has settled, after which nothing is left to time out. */
  private finished = false;
  /**
   * Set while the diagnosis of an unmet path is read, so a channel closing
   * during the read does not latch its own failure ahead of the diagnosis.
   */
  private diagnosingUnmet = false;
  /** Set once the attempt ended unmet, which may precede {@link run}. */
  private ended: AttemptEnd | undefined;
  private settle:
    | {
        resolve: (outcome: NegotiationResult) => void;
        reject: (err: unknown) => void;
      }
    | undefined;
  private failure: ConnectionError | undefined;

  constructor(options: NegotiationOptions) {
    this.options = options;
    this.peer = options.peer;
  }

  /** Whether the partner has sent the description this side must answer or apply. */
  private partnerEngaged(): boolean {
    return this.options.role === "inviter"
      ? this.answered
      : this.answerAccepted;
  }

  private attachPeer(): void {
    const { peer } = this;
    peer.onicecandidate = ({ candidate }) => {
      // An end-of-candidates event has no candidate and needs no frame: the
      // remote learns gathering is done from the description it already has.
      if (!candidate) return;
      this.emitLocalCandidate(candidateToPayload(candidate));
    };
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === "failed") {
        this.pathFailed("connection-failed");
        void this.pathNotFormed(
          "the peer connection failed before the data channel opened; no " +
            "network path between the two parties could be established",
        );
      }
    };
    if (this.options.role === "inviter")
      peer.ondatachannel = ({ channel }) => this.takePartnerChannel(channel);
  }

  /** Watch the channel the partner opened, or refuse it if it can lose or reorder a frame. */
  private takePartnerChannel(channel: RTCDataChannel): void {
    if (this.channel !== undefined) return;
    if (deliversEveryMessageInOrder(channel)) {
      this.watchChannel(channel);
      return;
    }
    this.fail(partnerChannelNotReliableError());
  }

  /** Open this side's data channel and offer it; the acceptor's opening move. */
  private async openAndOffer(): Promise<void> {
    const channel = this.peer.createDataChannel(this.connectionId, {
      ordered: true,
    });
    this.watchChannel(channel);
    await this.offer();
  }

  /** Report a failure of the path to the partner, while the attempt is unsettled. */
  private pathFailed(failure: WebRtcPathFailure): void {
    if (this.settled) return;
    this.options.onPathFailed?.(failure);
  }

  /** Latch a terminal failure; the run rejects with the first one latched. */
  fail(error: ConnectionError): void {
    if (this.failure !== undefined) return;
    this.failure = error;
    this.settle?.reject(error);
  }

  /**
   * End this attempt with no partner met, so the wait starts the next one for
   * the cause latched first. A no-op once the attempt has settled either way.
   */
  private get settled(): boolean {
    return (
      this.finished || this.failure !== undefined || this.ended !== undefined
    );
  }

  private endUnmet(end: AttemptEnd): void {
    if (this.settled) return;
    this.ended = end;
    this.settle?.resolve({ ended: end });
  }

  /**
   * The broker socket ended. A drop before the partner has sent its
   * description ends only this attempt, and the next registers again; a
   * refusal, a bound breach, or a drop once the partner is engaged fails the
   * wait.
   */
  brokerEnded(error: ConnectionError): void {
    if (
      !(error instanceof BrokerSocketDroppedError) ||
      this.partnerEngaged() ||
      this.finished ||
      this.failure !== undefined
    ) {
      if (error instanceof BrokerSocketDroppedError)
        this.pathFailed("signaling-unreachable");
      this.fail(error);
      return;
    }
    log.info(retryNotice(error, "starting a new connection attempt"));
    this.endUnmet({ cause: "signaling-dropped" });
  }

  /**
   * Latch a failure of the network path as the catalog's
   * `no-direct-connection`, with `summary`, what this side saw end, as the
   * first link of its cause chain, then what ICE gathered, received and tried
   * as labelled links, and the TURN urls `allowed_relays` left out with the
   * remedy whether or not the stats could be read.
   *
   * The failures that reach here -- the peer connection reporting `failed`,
   * and the channel-open deadline -- are all "both parties are present and no
   * path formed", the case an operator can act on only once they know whether a
   * relay candidate was even gathered. The stats are collected BEFORE the
   * failure is latched, since latching it tears the peer connection down, and
   * are bounded so a diagnostic cannot hold a bounded failure open.
   */
  private async failWithIceDiagnosis(summary: string): Promise<void> {
    if (this.failure !== undefined) return;
    this.fail(
      noDirectConnectionError(
        this.options.relay,
        await this.unformedPath(summary),
      ),
    );
  }

  private async unformedPath(summary: string): Promise<UnformedPath> {
    const report = await readIceStats(this.peer, this.options.signal);
    const relaysLeftOut = this.options.relaysLeftOut ?? [];
    const webSocketRelaysLeftOut = this.options.webSocketRelaysLeftOut ?? [];
    const details =
      report === undefined
        ? relaysLeftOutDetails(relaysLeftOut, webSocketRelaysLeftOut)
        : iceFailureDetails(report, relaysLeftOut, webSocketRelaysLeftOut);
    return { summary, details };
  }

  /**
   * The channel has not opened within the channel-open budget of the
   * partner's description.
   */
  private async channelOpenBudgetSpent(): Promise<void> {
    this.pathFailed("channel-not-opened");
    await this.pathNotFormed(
      `the data channel did not open within ` +
        `${budgetSeconds(this.options.channelOpenTimeoutMs)} after the ` +
        "exchange partner's session description arrived",
    );
  }

  /**
   * Both parties are present and no path formed, whether the channel-open
   * budget ran out or the peer connection reported `failed`. On the wait's
   * last attempt that fails the wait; on any other the diagnosis is logged and
   * the next attempt starts, so a long wait does not end on one negotiation
   * that found no path.
   */
  private async pathNotFormed(summary: string): Promise<void> {
    this.diagnosingUnmet = true;
    if (this.plan?.finalAttempt !== false) {
      await this.failWithIceDiagnosis(summary);
      return;
    }
    const path = await this.unformedPath(summary);
    if (this.settled) return;
    if (this.partnerEngaged()) this.options.onPathUnformed(path);
    log.info(
      retryNotice(
        noDirectConnectionError(this.options.relay, path),
        "starting a new connection attempt",
      ),
    );
    this.endUnmet({ cause: "channel-not-opened" });
  }

  /**
   * Run the attempt until the channel opens, resolving with it, or until the
   * attempt ends unmet, resolving with why it ended.
   */
  async run(
    broker: BrokerClient,
    plan: AttemptPlan,
  ): Promise<NegotiationResult> {
    this.broker = broker;
    this.plan = plan;
    const { role, signal, partnerRestart } = this.options;
    this.attachPeer();

    const opened = new Promise<NegotiationResult>((resolve, reject) => {
      this.settle = { resolve, reject };
      if (this.failure !== undefined) reject(this.failure);
      else if (this.ended !== undefined) resolve({ ended: this.ended });
    });
    // Keep the rejection handled from the instant the promise exists, before
    // the acceptor's `await this.offer()` below yields the turn: a failure
    // latched through fail() in that window rejects `opened` while nothing is
    // awaiting it yet, which would otherwise be an unhandled rejection that
    // terminates the process. `await opened` below still exposes the latched
    // failure -- this handler only keeps the interim rejection from going
    // unhandled.
    opened.catch(() => {});

    // The bound runs from the registration, so an acceptor's gathering before
    // its first offer is spent inside it.
    const attemptTimer = setTimeout(
      () => this.attemptBoundReached(plan.finalAttempt),
      plan.boundMs,
    );
    const quietAt = plan.boundMs - plan.offerQuietMs;
    const offerQuietTimer =
      !plan.finalAttempt && quietAt > 0
        ? setTimeout(() => {
            this.offersClosed = true;
            this.stopOfferResends();
          }, quietAt)
        : undefined;
    const abort = (): void => this.fail(rendezvousCancelledError());

    try {
      if (partnerRestart !== undefined)
        this.onBrokerMessage(partnerRestart.offer);
      if (role === "acceptor") await this.openAndOffer();
      // The rendezvous owns the signal from here: the broker client releases
      // its own abort listener the moment the registration is confirmed, so
      // this is the only thing watching it and this is the phase an abort is
      // now reported as. The re-check runs first because the acceptor's offer
      // above yields the turn -- werift gathers as it describes -- and an abort
      // landing in that window reaches no listener at all.
      if (signal?.aborted) abort();
      signal?.addEventListener("abort", abort, { once: true });
      return await opened;
    } finally {
      this.finished = true;
      clearTimeout(attemptTimer);
      clearTimeout(offerQuietTimer);
      clearTimeout(this.engagedGraceTimer);
      this.stopChannelOpenDeadline();
      this.stopOfferResends();
      signal?.removeEventListener("abort", abort);
    }
  }

  /**
   * The attempt's bound has passed. A partner that has not sent its
   * description ends the attempt, or on the last one the wait. One that has is
   * negotiating, so it is not cut off: it gets the channel-open budget from
   * here, after which the attempt ends the same way.
   */
  private attemptBoundReached(finalAttempt: boolean): void {
    if (!this.partnerEngaged()) {
      if (finalAttempt) this.fail(this.options.arrivalTimeout());
      else this.endUnmet({ cause: "partner-not-connected" });
      return;
    }
    this.engagedGraceTimer = setTimeout(() => {
      this.pathFailed("channel-not-opened");
      if (!finalAttempt) {
        this.endUnmet({ cause: "channel-not-opened" });
        return;
      }
      void this.failWithIceDiagnosis(
        "the exchange partner sent its session description, but the data " +
          "channel had not opened when the wait for the partner ended",
      );
    }, this.options.channelOpenTimeoutMs);
  }

  onBrokerMessage(message: BrokerMessage): void {
    // Once the run has settled -- the channel opened, or a terminal failure was
    // latched -- the negotiation has no further use for broker traffic. Dropping
    // it here stops a post-open OFFER from reflecting a fresh full-SDP ANSWER
    // back through the broker, and a post-open CANDIDATE from being fed to the
    // peer, for the remaining lifetime of the session.
    if (this.finished || this.failure !== undefined) return;
    // Only the derived peer id is a legitimate source, and the honest broker
    // always stamps `src` on a relayed frame, so a frame holding none is not
    // peer traffic and is dropped. A third party would have to know an id
    // derived from the invitation secret to reach here at all, so this is depth
    // rather than the primary control -- but it means a stray, planted, or
    // src-less frame cannot perturb a live negotiation.
    if (message.src !== this.options.remoteId) return;
    void this.handle(message).catch((err: unknown) =>
      this.fail(
        err instanceof ConnectionError
          ? err
          : new ConnectionError(
              "the WebRTC negotiation failed while applying a signaling frame",
              "transport",
              { cause: err },
            ),
      ),
    );
  }

  private async handle(message: BrokerMessage): Promise<void> {
    switch (message.type) {
      case BROKER_MESSAGE.offer:
        await this.onOffer(message);
        return;
      case BROKER_MESSAGE.answer:
        await this.onAnswer(message);
        return;
      case BROKER_MESSAGE.candidate:
        await this.onCandidate(message);
        return;
      case BROKER_MESSAGE.expire:
        this.resendOfferOnExpire();
        return;
      case BROKER_MESSAGE.leave: {
        const cause: FailureCause = {
          kind: "partner-left-before-start",
          at: "coordination-server",
        };
        this.fail(
          markFailureCause(
            new ConnectionError(failureCauseSentence(cause), "transport"),
            cause,
          ),
        );
        return;
      }
      default:
        return;
    }
  }

  private async onOffer(message: BrokerMessage): Promise<void> {
    if (this.options.role !== "inviter") return;
    const description = sessionDescriptionFrom(message.payload);
    if (description === undefined || description.type !== "offer") return;
    const offeredId = adoptableConnectionId(
      (message.payload as { connectionId?: unknown }).connectionId,
    );
    if (!this.answered) {
      this.answered = true;
      this.options.onPartnerReached();
      if (offeredId !== undefined) this.connectionId = offeredId;
    } else if (offeredId === undefined || offeredId === this.connectionId) {
      // A repeat means the dialer has not seen this answer yet; re-send rather
      // than rebuild, which would discard the connection already forming.
      if (this.localDescriptionSent) this.resendAnswer();
      return;
    } else {
      // A new id means the dialer abandoned the connection this side
      // answered and started another. This attempt ends and the next one
      // answers this offer: a browser dialer never sends it again.
      this.endUnmet({
        cause: "partner-reconnected",
        restart: { offer: message },
      });
      return;
    }
    const { peer } = this;
    await peer.setRemoteDescription({ type: "offer", sdp: description.sdp });
    this.markRemoteDescriptionSet();
    this.applyPendingRemoteCandidates();
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    if (this.finished) return;
    this.sendAnswer();
  }

  /**
   * Whether a payload names a connection other than the current one. A payload
   * naming none is taken as current, and so is any before the inviter has
   * answered, when it holds no partner connection yet.
   */
  private namesOtherConnection(payload: unknown): boolean {
    if (this.options.role === "inviter" && !this.answered) return false;
    const named = namedConnectionId(payload);
    return named !== undefined && named !== this.connectionId;
  }

  private async onAnswer(message: BrokerMessage): Promise<void> {
    if (
      this.options.role !== "acceptor" ||
      this.answerAccepted ||
      this.remoteDescriptionSet
    )
      return;
    const description = sessionDescriptionFrom(message.payload);
    if (description === undefined || description.type !== "answer") return;
    // An answer naming another id answers an offer this attempt never made.
    if (this.namesOtherConnection(message.payload)) return;
    // Latch synchronously before the first await, mirroring onOffer's
    // `answered`. `remoteDescriptionSet` is only set after setRemoteDescription
    // resolves, so without this latch two ANSWERs delivered in one tick both
    // pass the guard and both call setRemoteDescription; werift's throw on the
    // second is caught as a terminal failure, letting a counterparty fail the
    // acceptor's rendezvous by answering twice.
    this.answerAccepted = true;
    this.options.onPartnerReached();
    this.stopOfferResends();
    await this.peer.setRemoteDescription({
      type: "answer",
      sdp: description.sdp,
    });
    this.markRemoteDescriptionSet();
    this.applyPendingRemoteCandidates();
  }

  /**
   * Record that the peer's description is applied. Routed through one method so
   * the flag cannot be set without arming what waits on it once this side's
   * own description is sent.
   */
  private markRemoteDescriptionSet(): void {
    this.remoteDescriptionSet = true;
    this.armChannelOpenDeadline();
  }

  private async onCandidate(message: BrokerMessage): Promise<void> {
    const candidate = candidateFrom(message.payload);
    if (candidate === undefined) return;
    if (this.namesOtherConnection(message.payload)) return;
    if (!this.remoteDescriptionSet) {
      holdRemoteCandidate(this.pendingRemoteCandidates, candidate);
      return;
    }
    await this.addRemoteCandidate(candidate);
  }

  /**
   * Hand every held candidate to the ICE agent without waiting on any of
   * them. werift resolves a `.local` host candidate, which a browser sends by
   * default, by an mDNS query that takes 10 s to fail, so awaiting each would
   * hold the candidates behind it, and an inviter's answer, that long.
   */
  private applyPendingRemoteCandidates(): void {
    for (const candidate of this.pendingRemoteCandidates.splice(0)) {
      void this.addRemoteCandidate(candidate);
    }
  }

  /**
   * Apply one remote candidate, absorbing a parse failure. werift throws a
   * `DOMException` on a candidate string it cannot parse; one unusable
   * candidate out of a set is not a reason to fail a rendezvous the remaining
   * candidates may still complete, and a peer that sends only bad ones fails on
   * the connection-state or rendezvous deadline instead. Past
   * {@link MAX_APPLIED_REMOTE_CANDIDATES} a candidate is dropped, silently for
   * the same reason a parse failure is. A candidate counts toward the cap
   * while its application is pending and is uncounted once the ICE agent
   * rejects it.
   */
  private async addRemoteCandidate(
    candidate: Record<string, unknown>,
  ): Promise<void> {
    if (
      this.appliedRemoteCandidates + this.inFlightRemoteCandidates >=
      MAX_APPLIED_REMOTE_CANDIDATES
    )
      return;
    this.inFlightRemoteCandidates++;
    try {
      await this.peer.addIceCandidate(candidate);
      this.appliedRemoteCandidates++;
    } catch {
      // Silent by design: logging per candidate would let a peer that sprays
      // malformed candidates drive the operator's console.
    } finally {
      this.inFlightRemoteCandidates--;
    }
  }

  private async offer(): Promise<void> {
    const { peer } = this;
    const description = await peer.createOffer();
    await peer.setLocalDescription(description);
    const local = peer.localDescription;
    if (local === undefined || local === null) {
      throw new ConnectionError(
        "the local session description was not available after it was set",
        "transport",
      );
    }
    this.sendOffer(local);
  }

  private sendOffer(local: { type: string; sdp: string }): void {
    this.broker?.send({
      type: BROKER_MESSAGE.offer,
      dst: this.options.remoteId,
      payload: {
        sdp: { type: local.type, sdp: local.sdp },
        type: "data",
        connectionId: this.connectionId,
        metadata: null,
        label: this.connectionId,
        reliable: true,
        serialization: PEERJS_SERIALIZATION,
      },
    });
    this.flushLocalCandidates();
    this.stopOfferResends();
    if (this.finished || this.offersClosed) return;
    this.unreportedOfferResendTimer = setTimeout(
      () => this.resendOffer(),
      this.options.unreportedOfferResendMs,
    );
    this.offerResendIntervalTimer = setTimeout(() => {
      this.offerResendIntervalTimer = undefined;
      if (!this.offerResendOnExpireDue) return;
      this.offerResendOnExpireDue = false;
      this.resendOffer();
    }, MIN_OFFER_RESEND_INTERVAL_MS);
  }

  private sendAnswer(): void {
    const local = this.peer.localDescription;
    if (local === undefined || local === null) return;
    this.broker?.send({
      type: BROKER_MESSAGE.answer,
      dst: this.options.remoteId,
      payload: {
        sdp: { type: local.type, sdp: local.sdp },
        type: "data",
        connectionId: this.connectionId,
      },
    });
    this.flushLocalCandidates();
  }

  private resendAnswer(): void {
    this.sendAnswer();
    for (const candidate of this.sentLocalCandidates) {
      this.sendCandidate(candidate);
    }
  }

  private unreportedOfferResendTimer: ReturnType<typeof setTimeout> | undefined;
  /** Running for {@link MIN_OFFER_RESEND_INTERVAL_MS} after each offer send. */
  private offerResendIntervalTimer: ReturnType<typeof setTimeout> | undefined;
  private offerResendOnExpireDue = false;

  private resendOfferOnExpire(): void {
    if (this.offerResendIntervalTimer !== undefined) {
      this.offerResendOnExpireDue = true;
      return;
    }
    this.resendOffer();
  }

  /**
   * Send the offer and its candidates again, on the broker's `EXPIRE` (no
   * sooner than {@link MIN_OFFER_RESEND_INTERVAL_MS} after the last send) or
   * once {@link DEFAULT_UNREPORTED_OFFER_RESEND_MS} passes with neither it nor
   * an answer. Never while the broker may still hold the last copy: a browser
   * PeerJS peer handed two copies of one connection id closes the connection
   * its app already took and builds another. Never in the attempt's quiet
   * period either ({@link ATTEMPT_OFFER_QUIET_MS}). An inviter's `EXPIRE`
   * means the acceptor it answered has left, and it waits for that partner's
   * next offer.
   */
  private resendOffer(): void {
    if (
      this.options.role !== "acceptor" ||
      this.answerAccepted ||
      this.finished ||
      this.offersClosed ||
      !this.localDescriptionSent
    )
      return;
    const local = this.peer.localDescription;
    if (local === undefined || local === null) return;
    this.sendOffer(local);
    for (const candidate of this.sentLocalCandidates) {
      this.sendCandidate(candidate);
    }
  }

  private stopOfferResends(): void {
    clearTimeout(this.unreportedOfferResendTimer);
    this.unreportedOfferResendTimer = undefined;
    clearTimeout(this.offerResendIntervalTimer);
    this.offerResendIntervalTimer = undefined;
    this.offerResendOnExpireDue = false;
  }

  /**
   * Hold a locally-gathered candidate until this side's description is on the
   * broker. A candidate that arrives at a browser PeerJS peer before the
   * description it belongs to is handed straight to `addIceCandidate` and lost,
   * with no signal back -- and werift's SDP-inlined candidates would hide the
   * loss until the inlined set was not enough.
   */
  private emitLocalCandidate(candidate: Record<string, unknown>): void {
    if (!this.localDescriptionSent) {
      this.pendingLocalCandidates.push(candidate);
      return;
    }
    this.sendCandidate(candidate);
    this.sentLocalCandidates.push(candidate);
  }

  private flushLocalCandidates(): void {
    this.localDescriptionSent = true;
    for (const candidate of this.pendingLocalCandidates.splice(0)) {
      this.sendCandidate(candidate);
      this.sentLocalCandidates.push(candidate);
    }
    this.armChannelOpenDeadline();
  }

  private sendCandidate(candidate: Record<string, unknown>): void {
    this.broker?.send({
      type: BROKER_MESSAGE.candidate,
      dst: this.options.remoteId,
      payload: {
        candidate,
        type: "data",
        connectionId: this.connectionId,
      },
    });
  }

  /** Resolve the run once `channel` opens, bounded by the open deadline. */
  private watchChannel(channel: RTCDataChannel): void {
    if (this.channel !== undefined) return;
    this.channel = channel;
    const settleOpen = (): void => {
      this.stopChannelOpenDeadline();
      this.settle?.resolve({ opened: channel });
    };
    if (channel.readyState === "open") {
      settleOpen();
      return;
    }
    channel.onopen = settleOpen;
    channel.onclose = () => {
      if (this.diagnosingUnmet) return;
      this.stopChannelOpenDeadline();
      this.pathFailed("connection-failed");
      this.fail(
        new ConnectionError(
          "the data channel closed before it opened",
          "transport",
        ),
      );
    };
  }

  /**
   * Start the ceiling on the channel opening once both descriptions are
   * exchanged -- the partner's applied and this side's sent -- the point at
   * which the partner is known to be present and negotiating: the acceptor's
   * applied answer, the inviter's sent answer. The inviter's channel is not
   * waited for, since werift reports it only as it opens.
   */
  private armChannelOpenDeadline(): void {
    if (this.finished || this.channelOpenTimer !== undefined) return;
    if (!this.remoteDescriptionSet || !this.localDescriptionSent) return;
    this.channelOpenTimer = setTimeout(
      () => void this.channelOpenBudgetSpent(),
      this.options.channelOpenTimeoutMs,
    );
  }

  private stopChannelOpenDeadline(): void {
    if (this.channelOpenTimer === undefined) return;
    clearTimeout(this.channelOpenTimer);
    this.channelOpenTimer = undefined;
  }
}
