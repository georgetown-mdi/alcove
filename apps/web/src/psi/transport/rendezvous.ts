import Peer from "peerjs";

import {
  ConnectionError,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  failureCauseOf,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { deriveRendezvousPeerId } from "@alcove/webrtc/rendezvous";
import { getLogger } from "@alcove/untrusted-text/logger";

import { isDiagnosticMode, whenDiagnostic } from "@utils/diagnostics";
import { peerjsDebugLevel } from "@utils/clientConfig";

import {
  DEFAULT_PEER_WAIT_TIMEOUT_MS,
  PartnerNoShowError,
  signalingSocketFailed,
} from "./waitForConnection";
import {
  OWN_SIGNALING_PATH,
  refusedSignalingEndpointField,
} from "./signalingAddress";
import {
  createRedactingLogFunction,
  redactErrorIds,
  resolvePeerDebugLevel,
} from "./peerLogging";
import {
  recordRelaysLeftOut,
  watchIceGathering,
  watchPartnerAnswer,
  withIceServerFailure,
  withPeerRelaysLeftOut,
} from "./iceGathering";
import { boundPeerSignaling } from "./signalingBounds";
import { guardInboundConnections } from "./inboundConnections";
import { mintedTurnIceServers } from "./providerTurn";
import { turnIceServer } from "./turnIceServer";

import type { DataConnection, PeerOptions } from "peerjs";
import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { MintedTurnServer } from "@alcove/relay/turnProvider";
import type { WebRTCEndpoint } from "@alcove/core/config/invitation";
import type { WebRtcPathFailure } from "./relayFallback";

const log = getLogger("rendezvous");

/** Constructs a PeerJS {@link Peer} on a chosen id; injectable so the
 * register/dial/destroy paths are unit-testable without a real broker. */
type PeerFactory = (id: string, options: PeerOptions) => Peer;

const defaultPeerFactory: PeerFactory = (id, options) => {
  const peer = new Peer(id, options);
  try {
    return boundPeerSignaling(peer);
  } catch (err) {
    peer.destroy();
    throw err;
  }
};

/**
 * The WebSocket heartbeat cadence the PeerJS client sends, pinned here rather
 * than left to the `peerjs` default: that default lives in a bundled,
 * unexported file, so a minor version bump could silently change it. The
 * signaling server's "unconfirmed" reap window (`unconfirmed_timeout` in the
 * vendored peerjs-server reaper) is a multiple of this cadence, enforced by
 * `test/unit/psi/signalingReaping.test.ts`.
 */
export const PEER_PING_INTERVAL_MS = 5_000;

/**
 * Per-attempt ceiling for a dialed data channel to finish opening, matching the
 * channel-open bound in `waitForOpen.ts`. Reaching it means the inviter's id IS
 * registered (otherwise the broker would have answered `peer-unavailable` in a
 * single round-trip, far sooner) but the channel will not open -- a broken
 * channel, so the dial fails rather than retrying into the same stall.
 */
const DEFAULT_DIAL_ATTEMPT_TIMEOUT_MS = 30_000;

/**
 * Ceiling on registering with the signaling server: opening its socket and
 * receiving `OPEN` (docs/spec/WEBRTC_TRANSPORT.md, "Budgets"). PeerJS sets no
 * bound of its own, and the rendezvous budget starts only once registered, so
 * without this a server that accepts the socket and never answers holds the
 * party until it is cancelled.
 */
export const BROKER_REGISTRATION_TIMEOUT_MS = 30_000;

/**
 * How long a registration refused because its id is taken is tried again. The
 * coordination server holds the id of a socket that vanished without closing
 * until its liveness timeout; this is that timeout with margin
 * (`test/unit/psi/signalingReaping.test.ts`).
 */
export const HELD_ID_RETRY_WINDOW_MS = 120_000;

/** The first wait before a refused registration is tried again; each later
 * wait doubles, up to {@link HELD_ID_RETRY_MAX_DELAY_MS}. */
const HELD_ID_RETRY_FIRST_DELAY_MS = 500;

const HELD_ID_RETRY_MAX_DELAY_MS = 10_000;

/** The failure of a registration that ran past a `timeoutMs` bound. */
function brokerRegistrationTimedOut(timeoutMs: number): ConnectionError {
  const cause: FailureCause = {
    kind: "coordination-server-connection-failed",
    failure: "no-confirmation",
    timedOutMs: timeoutMs,
  };
  return markFailureCause(
    new ConnectionError(failureCauseSentence(cause), "transport"),
    cause,
  );
}

/** The cause of a pre-open PeerJS error, keyed on its `type`; none for a type
 * whose message is PeerJS's own rather than the coordination server's. A
 * `server-error` whose text names an invalid key is the refused key, as the
 * command-line client reads it; the text is consulted, never shown. */
function registrationCauseOf(
  err: unknown,
): { cause: FailureCause; kind: "transport" | "usage" } | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const { type, message } = err as { type?: unknown; message?: unknown };
  switch (type) {
    case "server-error":
      if (
        typeof message === "string" &&
        message.toLowerCase().includes("invalid key")
      )
        return { cause: { kind: "coordination-key-refused" }, kind: "usage" };
      return {
        cause: {
          kind: "coordination-server-connection-failed",
          failure: "server-error",
        },
        kind: "transport",
      };
    case "invalid-key":
      return { cause: { kind: "coordination-key-refused" }, kind: "usage" };
    case "unavailable-id":
      return {
        cause: { kind: "role-taken", at: "coordination-server" },
        kind: "usage",
      };
    case "network":
    case "socket-error":
      return {
        cause: {
          kind: "coordination-server-connection-failed",
          failure: "no-connection",
        },
        kind: "transport",
      };
    case "socket-closed":
      return {
        cause: {
          kind: "coordination-server-connection-failed",
          failure: "closed",
        },
        kind: "transport",
      };
    default:
      return undefined;
  }
}

/**
 * What a registration that failed with `err` throws: the catalog's sentence for
 * the cause of a PeerJS error from the coordination server, which holds none of
 * the server's text, else `err` itself.
 */
function registrationFailure(err: unknown): unknown {
  const found = registrationCauseOf(err);
  if (found === undefined) return err;
  return markFailureCause(
    new ConnectionError(failureCauseSentence(found.cause), found.kind),
    found.cause,
  );
}

/**
 * Backoff between dial attempts while the inviter has not yet registered its
 * derived id (`peer-unavailable`). Human-timescale polling: the inviter starts
 * listening when its operator begins the exchange, which may be after the
 * acceptor consents, so the acceptor re-dials at this cadence until the inviter
 * appears, bounded by {@link DEFAULT_PEER_WAIT_TIMEOUT_MS}.
 */
const DEFAULT_DIAL_RETRY_DELAY_MS = 1_000;

/** A reachable host/port/path the PeerJS client dials the signaling server
 * at. `secure` absent leaves PeerJS to take the scheme from the page. */
interface SignalingLocation {
  host: string;
  port: number;
  path: string;
  secure?: boolean;
}

/**
 * A relay a peer connection gathers candidates against: TURN and STUN urls
 * under the `connection.turn` / `connection.stun` grammar, and no
 * credential. The credential is minted per run from the exchange's shared
 * secret ({@link buildIceServers}).
 */
export interface RelayLocator {
  /** `turn:` / `turns:` urls, of one relay or several, every one keyed from
   * the exchange's relay key and so taking one credential. */
  turn: ReadonlyArray<string>;
  /** `stun:` / `stuns:` urls. */
  stun: ReadonlyArray<string>;
  /** TURN servers minted for this run from a relay provider's TURN key, each
   * with the credential the provider issued; absent where none was. */
  minted?: ReadonlyArray<MintedTurnServer>;
}

/** The STUN server a run lists where its relay names no STUN url. */
const DEFAULT_STUN_URLS = ["stun:stun.l.google.com:19302"];

/**
 * The ICE server list for one run: one STUN entry, and, when the relay names
 * TURN urls, one entry of them all holding a credential minted at `now` from
 * the relay key the exchange's shared secret derives. Every relay a browser
 * run lists, its own, the invitation's and the build's default, is keyed from
 * that relay key, so the one credential serves each. The STUN entry is the
 * relay's STUN urls, the exchange's own and the invitation's, each once, in
 * place of the default STUN server, as on the CLI; with none it is the
 * default alone. A party that cannot reach the STUN servers listed gathers
 * no server-reflexive candidate the default would have given. The servers a
 * relay provider minted for the run follow the STUN entry, with the
 * credential it issued. Nothing minted or derived outlives the returned list.
 *
 * @internal
 */
export async function buildIceServers(
  relay: RelayLocator | undefined,
  sharedSecret: string,
  now: Date,
): Promise<Array<RTCIceServer>> {
  const stun =
    relay !== undefined && relay.stun.length > 0
      ? [...new Set(relay.stun)]
      : DEFAULT_STUN_URLS;
  const iceServers: Array<RTCIceServer> = [
    { urls: [...stun] },
    ...mintedTurnIceServers(relay?.minted ?? []),
  ];
  if (relay !== undefined && relay.turn.length > 0)
    iceServers.push(await turnIceServer(relay.turn, sharedSecret, now));
  return iceServers;
}

/**
 * Build the PeerJS options for a signaling location and a run's ICE server
 * list ({@link buildIceServers}).
 *
 * `redactableIds` are the session's derived rendezvous ids; the installed
 * `logFunction` strips them from PeerJS output at every debug level, not
 * only when diagnosing -- PeerJS error logs can embed an id even at the
 * default errors-only level.
 */
function buildPeerOptions(
  loc: SignalingLocation,
  redactableIds: ReadonlyArray<string>,
  iceServers: Array<RTCIceServer>,
): PeerOptions {
  return {
    host: loc.host,
    path: loc.path,
    port: loc.port,
    ...(loc.secure !== undefined ? { secure: loc.secure } : {}),
    pingInterval: PEER_PING_INTERVAL_MS,
    debug: resolvePeerDebugLevel(peerjsDebugLevel(), isDiagnosticMode()),
    logFunction: createRedactingLogFunction(redactableIds),
    config: {
      iceServers,
      sdpSemantics: "unified-plan",
      iceTransportPolicy: "all",
    },
  };
}

/**
 * The inviter's signaling location, for listening on its derived id: the
 * server its invitation names. The scheme, and a missing
 * port and path, are resolved as {@link acceptorLocationFromEndpoint}
 * resolves them, so both parties reach the same address.
 *
 * @throws {Error} if `endpoint`'s host or path could move the address; the
 *                 endpoint is this app's own, so this is an internal fault.
 */
function inviterSignalingLocation(endpoint: WebRTCEndpoint): SignalingLocation {
  if (refusedSignalingEndpointField(endpoint) !== undefined)
    throw new Error(
      "the inviter's signaling endpoint names a host or path that could " +
        "move the connection to another server",
    );
  const secure = window.location.protocol === "https:";
  return {
    host: endpoint.host,
    port: endpoint.port ?? (secure ? 443 : 80),
    path: endpoint.path ?? OWN_SIGNALING_PATH,
    secure,
  };
}

/**
 * The refusal an invitation endpoint whose `host` could move the dialed address
 * gets. Names the class of character rather than echoing the value: the value
 * comes from the partner's invitation, so echoing it would put partner-chosen
 * bytes in front of the operator in place of the remedy.
 */
export const WEBRTC_ENDPOINT_HOST_REFUSED =
  "this invitation's endpoint names a host that is not a host name or IP " +
  "address alone (IPv6 in square brackets), so this app does not connect " +
  "to it: it must hold no port, space, control character or " +
  "@ / ? # \\. Ask your partner to send a new invitation.";

/**
 * The refusal an invitation endpoint whose `path` could move the dialed address
 * gets (see {@link WEBRTC_ENDPOINT_HOST_REFUSED}).
 */
export const WEBRTC_ENDPOINT_PATH_REFUSED =
  "this invitation's signaling endpoint names a path that could move the " +
  'connection to another server: the path must start with "/" and contain ' +
  "none of @ ? # \\ or whitespace. Ask your partner to send a new invitation " +
  "created from their own address.";

/**
 * An endpoint refusal in the shape the run's alert reads as an invitation
 * fault: a `security`-kind {@link ConnectionError} marked as stating its own
 * next step (`markStatesItsOwnNextStep`); the two together show the refusal's
 * own text and remedy with no retry control (`failureFor` in
 * `apps/web/src/exchange/runFailure.ts`). A plain `Error` takes the
 * generic retryable copy instead, and every retry refuses identically, since
 * the endpoint alone decides it. The mark's contract holds here: both refusals
 * are fixed sentences naming the operator's next step, composed from no
 * partner-authored value.
 */
function endpointRefusal(message: string): ConnectionError {
  return markStatesItsOwnNextStep(new ConnectionError(message, "security"));
}

/**
 * The inviter's signaling location, read off the invitation endpoint, for the
 * acceptor to dial. The host was already normalized when the invitation was
 * built (`webrtcEndpointFromAddress`). The endpoint omits the port only for a
 * default-port deployment, so when absent it is resolved by the acceptor's own
 * scheme (acceptor and inviter run the same app, typically the same origin).
 *
 * `host` and `path` are refused for shape here, before the location reaches a
 * Peer: the endpoint is content the remote partner wrote and the operator
 * cannot inspect, and the PeerJS client assembles its signaling address by
 * string concatenation, so a delimiter left in either field can put the
 * authority somewhere the endpoint does not name. The rule is
 * {@link refusedSignalingEndpointField}, core's rule the CLI applies to a
 * webrtc `server` block too; what each refused shape does to the assembled
 * address is measured against the real client in
 * test/browser/webrtcEndpointAuthority.test.ts and recorded in
 * docs/spec/WEBRTC_TRANSPORT.md.
 *
 * @throws {ConnectionError} if `host` or `path` has a shape that could move
 *                           the address ({@link endpointRefusal}).
 */
function acceptorLocationFromEndpoint(
  endpoint: WebRTCEndpoint,
): SignalingLocation {
  const moved = refusedSignalingEndpointField(endpoint);
  if (moved === "host") throw endpointRefusal(WEBRTC_ENDPOINT_HOST_REFUSED);
  if (moved === "path") throw endpointRefusal(WEBRTC_ENDPOINT_PATH_REFUSED);
  return {
    host: endpoint.host,
    port: endpoint.port ?? (window.location.protocol === "https:" ? 443 : 80),
    path: endpoint.path ?? OWN_SIGNALING_PATH,
  };
}

/**
 * Resolves once `peer` is registered with the broker (its `open` event), or
 * rejects on a pre-open `error`, an abort, or `timeoutMs` passing first -- the
 * last as a `transport`-kind {@link ConnectionError} from
 * {@link brokerRegistrationTimedOut} for that bound. A settle-once guard
 * detaches every listener and clears the timer exactly once. Does NOT destroy
 * the peer on failure -- the public caller owns that, so the destroy happens in
 * exactly one place.
 */
function waitForPeerOpen(
  peer: Peer,
  options: { signal?: AbortSignal; timeoutMs: number },
): Promise<void> {
  const signal = options.signal;
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const settle = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      peer.off("open", onOpen);
      peer.off("error", onError);
      signal?.removeEventListener("abort", onAbort);
      action();
    };
    const onOpen = () => settle(resolve);
    const onError = (err: Error) => settle(() => reject(err));
    const onAbort = () =>
      settle(() =>
        reject(new Error("connecting to the coordination server was aborted")),
      );
    const timer = setTimeout(() => {
      settle(() => reject(brokerRegistrationTimedOut(options.timeoutMs)));
    }, options.timeoutMs);
    peer.once("open", onOpen);
    peer.once("error", onError);
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort);
  });
}

/**
 * Whether a registration or a registered socket failed with no refusal from
 * the coordination server: its socket failed or closed
 * ({@link signalingSocketFailed}), or the registration bound passed
 * ({@link waitForPeerOpen}'s `transport` error). A browser does not say why a
 * WebSocket failed, so a certificate it refused is one of these.
 */
function signalingUnreachable(err: unknown): boolean {
  if (err instanceof ConnectionError) return err.kind === "transport";
  return signalingSocketFailed(err);
}

// Called after the (fast) async id derivation, so an abort during it is still
// caught: no peer is constructed and no derived id registered when the caller
// already aborted.
function throwIfAbortedBeforeBrokerContact(signal?: AbortSignal): void {
  if (signal?.aborted)
    throw new Error("connecting to the coordination server was aborted");
}

/** What both sides' registrations take beside the secret and the endpoint. */
interface RegistrationOptions {
  signal?: AbortSignal;
  relay?: RelayLocator;
  relaysLeftOut?: ReadonlyArray<string>;
  defaultRelayOff?: boolean;
  websocketRelays?: ReadonlyArray<unknown>;
  peerFactory?: PeerFactory;
  registrationTimeoutMs?: number;
  totalTimeoutMs?: number;
  onIdHeld?: () => void;
  onIdFreed?: () => void;
  onPathFailed?: (failure: WebRtcPathFailure) => void;
}

/**
 * Register a {@link Peer} under `ownId` at `loc`, trying an id the coordination
 * server still holds again ({@link registerPastHeldId}). Each try that fails
 * destroys its peer, and the failure is thrown as {@link registrationFailure}
 * states it; the caller redacts the ids. `takesConnectionsFrom` is the one
 * remote id the peer takes a connection from, none when undefined.
 */
async function registerPeer(
  loc: SignalingLocation,
  ids: {
    ownId: string;
    partnerId: string;
    takesConnectionsFrom: string | undefined;
  },
  iceServers: Array<RTCIceServer>,
  options: RegistrationOptions | undefined,
): Promise<{ peer: Peer; deadline: number | undefined }> {
  const makePeer = options?.peerFactory ?? defaultPeerFactory;
  const signal = options?.signal;
  const register = async (timeoutMs: number): Promise<Peer> => {
    const peer = makePeer(
      ids.ownId,
      buildPeerOptions(loc, [ids.ownId, ids.partnerId], iceServers),
    );
    guardInboundConnections(peer, ids.takesConnectionsFrom);
    recordRelaysLeftOut(
      peer,
      options?.relaysLeftOut ?? [],
      options?.defaultRelayOff === true,
      (options?.websocketRelays?.length ?? 0) > 0,
    );
    try {
      await waitForPeerOpen(peer, { signal, timeoutMs });
    } catch (err) {
      peer.destroy();
      throw err;
    }
    return peer;
  };
  try {
    return await registerPastHeldId(register, {
      registrationTimeoutMs:
        options?.registrationTimeoutMs ?? BROKER_REGISTRATION_TIMEOUT_MS,
      totalTimeoutMs: options?.totalTimeoutMs ?? DEFAULT_PEER_WAIT_TIMEOUT_MS,
      signal,
      onIdHeld: options?.onIdHeld,
      onIdFreed: options?.onIdFreed,
    });
  } catch (err) {
    if (signalingUnreachable(err))
      options?.onPathFailed?.("signaling-unreachable");
    throw registrationFailure(err);
  }
}

/**
 * Connect to the signaling server and listen on the inviter's derived id,
 * resolving the registered {@link Peer}. The caller then awaits the inbound
 * connection (see {@link waitForIncomingConnection}). The Peer is returned
 * only on success: a pre-open failure destroys it (freeing the broker id)
 * before rejecting, rather than leaking a registered peer the caller never
 * receives. A registration refused because the id is taken is tried again for
 * {@link HELD_ID_RETRY_WINDOW_MS}, and one still refused then fails.
 *
 * @param sharedSecret  The invitation's shared secret; the inviter id is derived
 *                      from it.
 * @param endpoint      The signaling endpoint the invitation names, or a saved
 *                      exchange's record saved; the inviter registers there.
 * @param options       `signal` cancels the listen before or during broker
 *                      registration; `relay` is the relay this run gathers
 *                      against, none when absent; `relaysLeftOut` are the relay
 *                      urls the allowed relays left out, named by a failed
 *                      open, which is `failedWithDefaultRelayOff` where
 *                      `defaultRelayOff`; `peerFactory` injects the
 *                      {@link Peer} constructor for testing;
 *                      `registrationTimeoutMs` overrides
 *                      {@link BROKER_REGISTRATION_TIMEOUT_MS};
 *                      `totalTimeoutMs` ends the retry of a taken id sooner,
 *                      counted from the first refusal; `onIdHeld` is called
 *                      once, at that refusal, and `onIdFreed` once a
 *                      registration so refused is admitted; `onPathFailed`
 *                      takes a registration the coordination server did not
 *                      answer as a path failure.
 */
export async function listenAsInviter(
  sharedSecret: string,
  endpoint: WebRTCEndpoint,
  options?: RegistrationOptions,
): Promise<Peer> {
  // Derive both ids: the inviter listens on its own, but the acceptor's id is
  // the remote id PeerJS interpolates into its warnings, so the redacting log
  // function must know it too (see buildPeerOptions).
  const [inviterId, acceptorId, iceServers] = await Promise.all([
    deriveRendezvousPeerId(sharedSecret, "inviter"),
    deriveRendezvousPeerId(sharedSecret, "acceptor"),
    buildIceServers(options?.relay, sharedSecret, new Date()),
  ]);
  const loc = inviterSignalingLocation(endpoint);
  throwIfAbortedBeforeBrokerContact(options?.signal);
  // The derived id is a rendezvous address that correlates exchanges, so keep it
  // out of default (info) logs; show it only at debug for connection triage.
  log.info(`listening as inviter at ${loc.host}:${loc.port}`);
  log.debug(`derived inviter peer id ${inviterId}`);
  try {
    // The acceptor of the secret this peer listens under is the one remote id
    // a run takes a connection from.
    const { peer } = await registerPeer(
      loc,
      {
        ownId: inviterId,
        partnerId: acceptorId,
        takesConnectionsFrom: acceptorId,
      },
      iceServers,
      options,
    );
    return peer;
  } catch (err) {
    // PeerJS embeds a derived id in some emitted errors (e.g. `ID "<id>" is
    // taken`); strip the ids before the error escapes to the app's error sinks.
    throw redactErrorIds(err, [inviterId, acceptorId]);
  }
}

/** The result of one dial attempt: an opened channel, or a recoverable
 * "the inviter is not registered yet" that the caller backs off and re-dials. */
type DialAttempt =
  { outcome: "open"; conn: DataConnection } | { outcome: "unavailable" };

/** Is `err` PeerJS's non-fatal `peer-unavailable`? The dialed id is not
 * registered yet, but the dialing peer survives, so the caller may re-dial. */
function isPeerUnavailable(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { type?: unknown }).type === "peer-unavailable"
  );
}

/** Is `err` PeerJS's error for an id the coordination server already holds? */
function isIdTaken(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { type?: unknown }).type === "unavailable-id"
  );
}

/** Normalize a PeerJS error (often a bare `{ type }` object, not an Error). */
function asError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

/** Resolve after `ms`, or reject promptly with `abortMessage` if `signal`
 * aborts first. */
function delay(
  ms: number,
  abortMessage: string,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error(abortMessage));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error(abortMessage));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Dial `inviterId`, retrying on `peer-unavailable` until the channel opens
 * or the total budget -- {@link DEFAULT_PEER_WAIT_TIMEOUT_MS}, matching the
 * inviter's own inbound-wait ceiling -- is spent; each attempt is bounded by
 * {@link DEFAULT_DIAL_ATTEMPT_TIMEOUT_MS}.
 *
 * One peer-level `error` listener spans the whole loop, including backoff
 * delays, so a fatal broker error between attempts is never dropped;
 * `peer-unavailable` retries, anything else is fatal.
 *
 * A spent budget throws {@link PartnerNoShowError} where every attempt was
 * `peer-unavailable`: the inviter never registered. So does a budget that ends
 * inside an attempt after such an answer, unless the inviter answered that
 * attempt: the budget cut it short before the server's answer could come. The
 * open timeout reached in full is a plain error instead, since the id IS
 * registered but the channel will not open. `onPathFailed` takes that
 * timeout, a channel error, and a lost coordination server as path failures.
 * `onPartnerReached` is called once the inviter answers an attempt, before its
 * channel opens.
 */
async function dialInviterWithRetry(
  peer: Peer,
  inviterId: string,
  options: {
    retryDelayMs: number;
    openTimeoutMs: number;
    totalTimeoutMs: number;
    signal?: AbortSignal;
    onPathFailed?: (failure: WebRtcPathFailure) => void;
    onPartnerReached?: () => void;
  },
): Promise<DataConnection> {
  const { retryDelayMs, openTimeoutMs, totalTimeoutMs, signal, onPathFailed } =
    options;
  const deadline = Date.now() + totalTimeoutMs;

  // Routing hooks the in-flight attempt installs so the shared error listener
  // can hand a peer error to it; both are cleared between attempts. A peer error
  // arriving during a backoff (no attempt in flight) is instead recorded in
  // `fatalError` and thrown at the next loop top -- so it can never fire into the
  // void -- unless it is `peer-unavailable`, which is meaningless between dials.
  let onUnavailable: (() => void) | undefined;
  let onFatal: ((err: unknown) => void) | undefined;
  let fatalError: unknown;
  let inviterWasUnavailable = false;
  const noShow = () =>
    new PartnerNoShowError(
      "timed out waiting for the inviter to come online",
      new Date(deadline),
    );
  const onPeerError = (err: unknown) => {
    if (isPeerUnavailable(err)) {
      onUnavailable?.();
      return;
    }
    if (signalingUnreachable(err)) onPathFailed?.("signaling-unreachable");
    if (onFatal) onFatal(err);
    else fatalError ??= err;
  };
  peer.on("error", onPeerError);

  // One dial attempt: open a reliable channel to `inviterId`. Resolves `"open"`
  // with the channel, `"unavailable"` when the shared listener reports
  // `peer-unavailable` (the peer survives, so the caller re-dials), or rejects on
  // a fatal peer error, an abort, or the per-attempt open timeout. A settle-once
  // guard detaches the channel listener and clears the routing hooks exactly once.
  const runAttempt = (attemptTimeoutMs: number): Promise<DialAttempt> =>
    new Promise<DialAttempt>((resolve, reject) => {
      const conn = peer.connect(inviterId, { reliable: true });
      watchIceGathering(conn);
      let answered = false;
      const stopAnswerWatch = watchPartnerAnswer(conn, () => {
        answered = true;
        options.onPartnerReached?.();
      });
      let settled = false;
      const settle = (action: () => void) => {
        if (settled) return;
        settled = true;
        stopAnswerWatch();
        conn.off("open", onOpen);
        conn.off("error", onConnError);
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        onUnavailable = undefined;
        onFatal = undefined;
        action();
      };
      const onOpen = () => settle(() => resolve({ outcome: "open", conn }));
      // A channel-level error is fatal to this attempt -- the same disposition as
      // any non-`peer-unavailable` error. PeerJS usually re-emits channel errors
      // on the parent peer (where `onPeerError` catches them), but a conn-only
      // error would otherwise hang the attempt until the open timeout.
      const onConnError = (err: unknown) =>
        settle(() => {
          onPathFailed?.("connection-failed");
          const failure = withIceServerFailure(conn, asError(err), false);
          conn.close();
          reject(failure);
        });
      const onAbort = () =>
        settle(() => {
          conn.close();
          reject(new Error("dialing the inviter was aborted"));
        });
      const timer = setTimeout(
        () =>
          settle(() => {
            const budgetSpent = attemptTimeoutMs >= openTimeoutMs;
            if (!budgetSpent && inviterWasUnavailable && !answered) {
              conn.close();
              reject(noShow());
              return;
            }
            if (budgetSpent) onPathFailed?.("channel-not-opened");
            const failure = withIceServerFailure(
              conn,
              new Error("timed out opening a connection to the inviter"),
              budgetSpent,
            );
            conn.close();
            reject(failure);
          }),
        attemptTimeoutMs,
      );
      onUnavailable = () =>
        settle(() => {
          conn.close();
          resolve({ outcome: "unavailable" });
        });
      onFatal = (err) =>
        settle(() => {
          const failure = withPeerRelaysLeftOut(peer, asError(err));
          conn.close();
          reject(failure);
        });
      conn.once("open", onOpen);
      conn.once("error", onConnError);
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort);
    });

  try {
    for (;;) {
      if (signal?.aborted) throw new Error("dialing the inviter was aborted");
      if (fatalError !== undefined)
        throw withPeerRelaysLeftOut(peer, asError(fatalError));
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw noShow();
      // Clamp the per-attempt open timeout to the remaining budget so an attempt
      // started near the deadline cannot run up to openTimeoutMs past it: the
      // total budget is the hard ceiling, shared with the inviter's inbound wait.
      const attempt = await runAttempt(Math.min(openTimeoutMs, remaining));
      if (attempt.outcome === "open") return attempt.conn;
      inviterWasUnavailable = true;
      if (Date.now() + retryDelayMs >= deadline) throw noShow();
      log.info("inviter not yet listening; retrying");
      await delay(retryDelayMs, "dialing the inviter was aborted", signal);
    }
  } finally {
    peer.off("error", onPeerError);
  }
}

/** Is `err` a registration the coordination server did not confirm within its
 * bound ({@link brokerRegistrationTimedOut})? */
function isUnconfirmedRegistration(err: unknown): boolean {
  const cause = failureCauseOf(err);
  return (
    cause?.kind === "coordination-server-connection-failed" &&
    cause.failure === "no-confirmation"
  );
}

/**
 * Register through `register`, trying a registration refused because the id is
 * taken again for {@link HELD_ID_RETRY_WINDOW_MS}, or for `totalTimeoutMs`
 * where that is shorter. A refusal at the end of that time is thrown as it
 * came, and so is the last refusal where the total budget ends between tries,
 * or cuts a try short that the server then never confirms. Any other failure
 * is thrown as it came. The first refusal calls `onIdHeld` and starts the total
 * budget, whose end is returned as `deadline`, unset where the first try
 * registered. A registration admitted after a refusal calls `onIdFreed`.
 */
async function registerPastHeldId(
  register: (timeoutMs: number) => Promise<Peer>,
  options: {
    registrationTimeoutMs: number;
    totalTimeoutMs: number;
    signal?: AbortSignal;
    onIdHeld?: () => void;
    onIdFreed?: () => void;
  },
): Promise<{ peer: Peer; deadline: number | undefined }> {
  const { registrationTimeoutMs, totalTimeoutMs, signal, onIdHeld, onIdFreed } =
    options;
  let refusedAt: number | undefined;
  let deadline: number | undefined;
  let lastRefusal: unknown;
  let delayMs = HELD_ID_RETRY_FIRST_DELAY_MS;
  for (;;) {
    const remainingMs =
      deadline === undefined ? Infinity : deadline - Date.now();
    const cutShort = remainingMs < registrationTimeoutMs;
    try {
      const timeoutMs = cutShort
        ? Math.max(1, remainingMs)
        : registrationTimeoutMs;
      const peer = await register(timeoutMs);
      if (refusedAt !== undefined) onIdFreed?.();
      return { peer, deadline };
    } catch (err) {
      if (cutShort && isUnconfirmedRegistration(err)) throw lastRefusal;
      if (!isIdTaken(err)) throw err;
      lastRefusal = err;
      if (refusedAt === undefined) onIdHeld?.();
      const now = Date.now();
      refusedAt ??= now;
      deadline ??= now + totalTimeoutMs;
      const retryUntil = Math.min(
        refusedAt + HELD_ID_RETRY_WINDOW_MS,
        deadline,
      );
      if (now >= retryUntil) throw err;
      log.debug("this side's peer id is still held; registering again shortly");
      await delay(
        Math.min(delayMs, retryUntil - now),
        "connecting to the coordination server was aborted",
        signal,
      );
      if (Date.now() >= deadline) throw err;
      delayMs = Math.min(2 * delayMs, HELD_ID_RETRY_MAX_DELAY_MS);
    }
  }
}

/**
 * Connect to the inviter's signaling server (read off the invitation
 * `endpoint`), register under the acceptor's derived id, and dial the inviter's
 * derived id, resolving `[peer, conn]` once the channel is open. If the inviter
 * is not listening yet the dial retries (see {@link dialInviterWithRetry}); any
 * pre-resolve failure destroys the peer (freeing the broker id) before rejecting,
 * rather than leaking a registered peer the caller never receives. A taken id is
 * tried again as {@link listenAsInviter} tries it, and the dial's total budget
 * then runs from the first refusal.
 *
 * @param sharedSecret  The invitation's shared secret; both derived ids come
 *                      from it.
 * @param endpoint      The invitation's WebRTC signaling endpoint.
 * @param options       `signal` cancels the dial (and its retry loop) on unmount;
 *                      `relay`, `relaysLeftOut` and `defaultRelayOff` are as
 *                      {@link listenAsInviter} takes them; `peerFactory`
 *                      injects the {@link Peer} constructor for testing; the
 *                      `*Ms` overrides tune the registration bound and the
 *                      retry timing; `onIdHeld` and `onIdFreed` are as
 *                      {@link listenAsInviter} takes them; `onPathFailed` takes
 *                      an unanswered
 *                      registration, a lost coordination server, a channel
 *                      error and a spent channel-open bound as path failures;
 *                      `onPartnerReached` is called once the inviter
 *                      answers, before the channel opens;
 *                      `relaySecret` is the secret the relay credential is
 *                      minted from where it is not `sharedSecret`: a managed
 *                      run's current secret, while it also dials under its
 *                      previous one.
 */
export async function dialAsAcceptor(
  sharedSecret: string,
  endpoint: WebRTCEndpoint,
  options?: RegistrationOptions & {
    relaySecret?: string;
    retryDelayMs?: number;
    openTimeoutMs?: number;
    onPartnerReached?: () => void;
  },
): Promise<[Peer, DataConnection]> {
  const signal = options?.signal;
  const [inviterId, acceptorId, iceServers] = await Promise.all([
    deriveRendezvousPeerId(sharedSecret, "inviter"),
    deriveRendezvousPeerId(sharedSecret, "acceptor"),
    buildIceServers(
      options?.relay,
      options?.relaySecret ?? sharedSecret,
      new Date(),
    ),
  ]);
  const loc = acceptorLocationFromEndpoint(endpoint);
  throwIfAbortedBeforeBrokerContact(signal);
  // Derived ids are rendezvous addresses that correlate exchanges; keep them
  // out of default (info) logs and show them only at debug for connection
  // triage. The host/port come from the partner's invitation endpoint
  // (`acceptorLocationFromEndpoint`), so dev-gate this line: a production
  // console contains no partner-influenced bytes, while a developer or a
  // diagnosing tester still gets the dial target.
  whenDiagnostic(() =>
    log.info(`dialing the inviter at ${loc.host}:${loc.port}`),
  );
  log.debug(`derived peer ids: inviter ${inviterId}, acceptor ${acceptorId}`);
  const totalTimeoutMs =
    options?.totalTimeoutMs ?? DEFAULT_PEER_WAIT_TIMEOUT_MS;
  let peer: Peer | undefined;
  try {
    // The acceptor dials, so it takes no inbound connection at all.
    const registered = await registerPeer(
      loc,
      {
        ownId: acceptorId,
        partnerId: inviterId,
        takesConnectionsFrom: undefined,
      },
      iceServers,
      options,
    );
    peer = registered.peer;
    const { deadline } = registered;
    const conn = await dialInviterWithRetry(peer, inviterId, {
      retryDelayMs: options?.retryDelayMs ?? DEFAULT_DIAL_RETRY_DELAY_MS,
      openTimeoutMs: options?.openTimeoutMs ?? DEFAULT_DIAL_ATTEMPT_TIMEOUT_MS,
      totalTimeoutMs:
        deadline === undefined ? totalTimeoutMs : deadline - Date.now(),
      signal,
      onPathFailed: options?.onPathFailed,
      onPartnerReached: options?.onPartnerReached,
    });
    return [peer, conn];
  } catch (err) {
    peer?.destroy();
    // PeerJS embeds a derived id in some emitted errors (e.g. a failed
    // negotiation to the dialed id); strip the ids before the error escapes to
    // the app's error sinks.
    throw redactErrorIds(err, [inviterId, acceptorId]);
  }
}
