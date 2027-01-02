import {
  markFailureCause,
  noDirectConnectionRelay,
} from "@alcove/failure-causes/failureCause";
import { ConnectionError } from "@alcove/errors/errors";

import { ALLOWED_RELAYS_REMEDY } from "./relayRestriction";

import type {
  BaseConnectionErrorType,
  DataConnection,
  PeerErrorType,
} from "peerjs";

/**
 * What the browser reported while gathering ICE candidates for a data
 * connection, so a channel that never opens can name the relay that failed.
 * The browser reports a failed ICE server once, as an `icecandidateerror`
 * event, so the watch must attach before gathering starts: in the tick PeerJS
 * hands the connection out, since it gathers only after an asynchronous offer
 * or answer. test/browser/iceServerFailure.test.ts fails if that stops holding.
 */

/** One `icecandidateerror` the browser raised. */
export interface IceServerError {
  /** The ICE server url as the browser names it. */
  url: string;
  /** The STUN error code, or 701 where the server could not be reached. */
  errorCode: number;
  /** The browser's own description of the error. */
  errorText: string;
}

/** The candidates and errors one peer connection has reported so far. */
export interface IceGatheringRecord {
  /** `turn:` / `turns:` urls the peer connection was configured with. */
  turnUrls: ReadonlyArray<string>;
  /** Whether any local relay candidate was gathered. */
  relayGathered: boolean;
  /** Whether gathering finished. */
  gatheringComplete: boolean;
  /** Distinct url and code errors against a configured relay url, at most {@link MAX_RECORDED_ICE_ERRORS}. */
  turnErrors: Array<IceServerError>;
  /** The TURN and WebSocket relay urls the allowed relays left out of the run. */
  relaysLeftOut: ReadonlyArray<string>;
  /** Whether the run left out the build's default relay because the
   * exchange has it switched off. */
  defaultRelayOff: boolean;
  /** Whether the run lists a WebSocket relay. */
  webSocketRelayListed: boolean;
  /** Whether the partner's session description arrived, which only a partner
   * who is online sends. */
  partnerDescribed: () => boolean;
}

/** What a run left out of the relays it lists, and whether it lists a
 * WebSocket relay, which its peer connection does not name. */
interface RunRelaysLeftOut {
  relaysLeftOut: ReadonlyArray<string>;
  defaultRelayOff: boolean;
  webSocketRelayListed: boolean;
}

/** How many relay errors one record keeps; a relay entry holds a few urls. */
export const MAX_RECORDED_ICE_ERRORS = 8;

/** How many relay servers one failure message names. */
const MAX_NAMED_SERVERS = 3;

/** Bound on the browser's error text as quoted in a failure message. */
const MAX_ERROR_TEXT_LENGTH = 200;

const records = new WeakMap<DataConnection, IceGatheringRecord>();

const relaysLeftOutByPeer = new WeakMap<object, RunRelaysLeftOut>();

const defaultRelayOffFailures = new WeakSet<Error>();

/**
 * The PeerJS types of a peer-level error that reports a peer connection
 * failing to open, where a relay may help. Every other type is a failure of
 * the coordination server, its socket or the network to it. Spelled as
 * literals: peerjs ships CommonJS, so Node's ESM loader cannot link a named
 * import of the enums during a server render.
 */
const PEER_CONNECTION_ERROR_TYPES: ReadonlySet<string> = new Set([
  "webrtc" satisfies `${PeerErrorType.WebRTC}`,
  "negotiation-failed" satisfies `${BaseConnectionErrorType.NegotiationFailed}`,
]);

/**
 * Record the relay urls the allowed relays left out of the run `peer` serves,
 * and whether it left out the default relay because it is switched off, so a
 * connection of it that does not open names the urls, and is
 * {@link failedWithDefaultRelayOff} where the default relay was left out.
 * `webSocketRelayListed` is stated in the cause of a failure to form a path.
 */
export function recordRelaysLeftOut(
  peer: object,
  relaysLeftOut: ReadonlyArray<string>,
  defaultRelayOff = false,
  webSocketRelayListed = false,
): void {
  relaysLeftOutByPeer.set(peer, {
    relaysLeftOut,
    defaultRelayOff,
    webSocketRelayListed,
  });
}

function isTurnUrl(url: string): boolean {
  return /^turns?:/i.test(url);
}

/** The `turn:` / `turns:` urls a peer connection's configuration names. */
function configuredTurnUrls(pc: RTCPeerConnection): Array<string> {
  if (typeof pc.getConfiguration !== "function") return [];
  const servers = pc.getConfiguration().iceServers ?? [];
  return servers
    .flatMap((server) =>
      typeof server.urls === "string" ? [server.urls] : server.urls,
    )
    .filter(isTurnUrl);
}

/**
 * Whether `url` names one of `turnUrls`: as configured, or with the
 * `?transport=` suffix Chromium appends when it reports an error. Anything
 * else is not recorded, so a failure message names only configured relays.
 */
function isConfiguredTurnUrl(
  url: string,
  turnUrls: ReadonlyArray<string>,
): boolean {
  return turnUrls.some(
    (turnUrl) =>
      url === turnUrl ||
      url === `${turnUrl}?transport=udp` ||
      url === `${turnUrl}?transport=tcp`,
  );
}

/** Whether the partner's session description was applied to `pc`. A test
 * double may lack the property. */
function hasRemoteDescription(pc: RTCPeerConnection): boolean {
  const description = pc.remoteDescription as
    RTCSessionDescription | null | undefined;
  return description !== null && description !== undefined;
}

/**
 * Call `onDescribed` once, when the partner's answer to the offer `conn`
 * dialed with arrives: the partner is online, and the channel has not opened
 * yet. Returns the function that stops the watch. Does nothing for a
 * connection with no peer connection.
 */
export function watchPartnerAnswer(
  conn: DataConnection,
  onDescribed: () => void,
): () => void {
  const pc = conn.peerConnection as RTCPeerConnection | null | undefined;
  if (pc === null || pc === undefined) return () => undefined;
  const onSignalingState = () => {
    if (!hasRemoteDescription(pc)) return;
    stop();
    onDescribed();
  };
  const stop = () =>
    pc.removeEventListener("signalingstatechange", onSignalingState);
  pc.addEventListener("signalingstatechange", onSignalingState);
  return stop;
}

/**
 * Start recording what `conn`'s peer connection gathers. Idempotent, and a
 * no-op for a connection with no peer connection.
 */
export function watchIceGathering(conn: DataConnection): void {
  if (records.has(conn)) return;
  // PeerJS types the field as always present, but its cleanup nulls it.
  const pc = conn.peerConnection as RTCPeerConnection | null | undefined;
  if (pc === null || pc === undefined) return;
  const record: IceGatheringRecord = {
    turnUrls: configuredTurnUrls(pc),
    relayGathered: false,
    gatheringComplete: pc.iceGatheringState === "complete",
    turnErrors: [],
    // Read off the peer connection held here, since PeerJS drops its own
    // before a failed open is reported.
    partnerDescribed: () => hasRemoteDescription(pc),
    ...relaysLeftOutOf(conn),
  };
  records.set(conn, record);
  pc.addEventListener("icecandidate", (event) => {
    const { candidate } = event;
    if (candidate === null) record.gatheringComplete = true;
    else if (candidate.type === "relay") record.relayGathered = true;
  });
  pc.addEventListener("icegatheringstatechange", () => {
    if (pc.iceGatheringState === "complete") record.gatheringComplete = true;
  });
  pc.addEventListener("icecandidateerror", (event) => {
    const { url, errorCode, errorText } = event;
    if (typeof url !== "string" || !isConfiguredTurnUrl(url, record.turnUrls))
      return;
    const code = typeof errorCode === "number" ? errorCode : 0;
    if (
      record.turnErrors.some(
        (error) => error.url === url && error.errorCode === code,
      )
    )
      return;
    if (record.turnErrors.length >= MAX_RECORDED_ICE_ERRORS) return;
    record.turnErrors.push({
      url,
      errorCode: code,
      errorText: typeof errorText === "string" ? errorText : "",
    });
  });
}

/** @internal */
export function iceGatheringRecordFor(
  conn: DataConnection,
): IceGatheringRecord | undefined {
  return records.get(conn);
}

function describeCode(error: IceServerError): string {
  const text = error.errorText.trim().slice(0, MAX_ERROR_TEXT_LENGTH);
  return text === ""
    ? `error ${error.errorCode}`
    : `error ${error.errorCode}: ${text}`;
}

function describeFailures(
  errors: ReadonlyArray<IceServerError>,
): Array<string> {
  const byUrl = new Map<string, Map<number, string>>();
  for (const error of errors) {
    let codes = byUrl.get(error.url);
    if (codes === undefined) {
      codes = new Map();
      byUrl.set(error.url, codes);
    }
    if (!codes.has(error.errorCode))
      codes.set(error.errorCode, describeCode(error));
  }
  return [...byUrl].map(
    ([url, codes]) => `${url} (${[...codes.values()].join("; ")})`,
  );
}

function listNamed(items: ReadonlyArray<string>): string {
  const named = items.slice(0, MAX_NAMED_SERVERS).join("; ");
  const rest = items.length - MAX_NAMED_SERVERS;
  return rest > 0 ? `${named}; and ${rest} more` : named;
}

const RELAY_REMEDY =
  "Check that the relay address is correct and that this network allows " +
  "connections to it, then try again.";

/**
 * The message for a channel that did not open because no configured relay
 * gave a relay candidate, or `undefined` where the record does not show that:
 * no relay is configured, or a relay candidate was gathered.
 *
 * A relay the browser reported no error for is named only when `timedOut`, or
 * when gathering finished: an open that failed early for another reason can
 * end before a working relay has answered. Chromium was measured taking about
 * 40 seconds to report an unanswered UDP relay, past the open timeout.
 *
 * Where the allowed relays left relay urls out of the run, the message names
 * them and {@link ALLOWED_RELAYS_REMEDY} after the relay failure.
 *
 * The url and error text are raw here and escaped where the failure is shown.
 *
 * @internal
 */
export function relayFailureMessage(
  record: IceGatheringRecord,
  timedOut: boolean,
): string | undefined {
  const relayFailure = gatheringFailureMessage(record, timedOut);
  const leftOut = relaysLeftOutNote(record);
  return relayFailure === undefined || leftOut === undefined
    ? relayFailure
    : `${relayFailure} ${leftOut}`;
}

function relaysLeftOutNote({
  relaysLeftOut,
}: RunRelaysLeftOut): string | undefined {
  return relaysLeftOut.length === 0
    ? undefined
    : `Your allowed relays left out ${listNamed([...new Set(relaysLeftOut)])}. ` +
        ALLOWED_RELAYS_REMEDY;
}

/**
 * Whether `error` is a failure to open a peer connection in a run that left
 * out the build's default relay because the exchange has it switched off, so
 * that turning it on may let the exchange connect. Its text does not say so:
 * the failure's alert states the step.
 */
export function failedWithDefaultRelayOff(error: unknown): boolean {
  return error instanceof Error && defaultRelayOffFailures.has(error);
}

function markedIfDefaultRelayOff(
  failure: Error,
  { defaultRelayOff }: RunRelaysLeftOut,
): Error {
  if (defaultRelayOff) defaultRelayOffFailures.add(failure);
  return failure;
}

const NOTHING_LEFT_OUT: RunRelaysLeftOut = {
  relaysLeftOut: [],
  defaultRelayOff: false,
  webSocketRelayListed: false,
};

/** What the run `conn` belongs to left out of its relays. */
function relaysLeftOutOf(conn: DataConnection): RunRelaysLeftOut {
  // PeerJS types the provider as always present; a test double may lack it.
  const provider = conn.provider as object | undefined;
  return provider === undefined
    ? NOTHING_LEFT_OUT
    : (relaysLeftOutByPeer.get(provider) ?? NOTHING_LEFT_OUT);
}

// The note is added to `failure` itself, so it keeps its class and kind and
// the caller redacts its message as it would have.
function withNoteAdded(failure: Error, note: string): Error {
  const separator = /[.!?]$/.test(failure.message) ? " " : ". ";
  const message = `${failure.message}${separator}${note}`;
  try {
    failure.message = message;
    return failure;
  } catch {
    // A read-only `message`: a copy of the same kind, without the cause.
    if (failure instanceof ConnectionError)
      return new ConnectionError(message, failure.kind);
    const copy = new Error(message);
    copy.name = failure.name;
    return copy;
  }
}

function gatheringFailureMessage(
  record: IceGatheringRecord,
  timedOut: boolean,
): string | undefined {
  if (record.turnUrls.length === 0 || record.relayGathered) return undefined;
  const lead = "The connection did not open: no relay candidate was gathered.";
  if (record.turnErrors.length > 0) {
    const failures = describeFailures(record.turnErrors);
    const subject =
      record.turnErrors.length === 1
        ? `The browser reported an error for relay server ${failures[0]}.`
        : failures.length === 1
          ? `The browser reported errors for relay server ${failures[0]}.`
          : `The browser reported errors for relay servers ${listNamed(failures)}.`;
    return `${lead} ${subject} ${RELAY_REMEDY}`;
  }
  if (!timedOut && !record.gatheringComplete) return undefined;
  const servers = [...new Set(record.turnUrls)];
  const subject =
    servers.length === 1
      ? `Relay server ${servers[0]} did not give a relay address.`
      : `Relay servers ${listNamed(servers)} did not give a relay address.`;
  return `${lead} ${subject} ${RELAY_REMEDY}`;
}

/** Whether `failure` is PeerJS's report that ICE gave up on a connection,
 * which it emits before it closes the connection, open or not. */
export function isNegotiationFailure(failure: unknown): boolean {
  return (
    failure instanceof Error &&
    (failure as { type?: unknown }).type ===
      ("negotiation-failed" satisfies `${BaseConnectionErrorType.NegotiationFailed}`)
  );
}

/**
 * `failure` as the error an unopened `conn` rejects with
 * ({@link unopenedFailure}), marked with the catalog's `no-direct-connection`
 * cause where the partner's session description arrived and the open then ran
 * out its time or ICE gave up: both parties were online and no path opened.
 */
export function withIceServerFailure(
  conn: DataConnection,
  failure: Error,
  timedOut: boolean,
): Error {
  const shown = unopenedFailure(conn, failure, timedOut);
  const record = records.get(conn);
  return record !== undefined &&
    record.partnerDescribed() &&
    (timedOut || isNegotiationFailure(failure))
    ? markFailureCause(shown, {
        kind: "no-direct-connection",
        relay: noDirectConnectionRelay({
          turn: record.turnUrls.length > 0,
          websocket: record.webSocketRelayListed,
          leftOut: record.relaysLeftOut.length > 0,
        }),
      })
    : shown;
}

/**
 * `failure` with what the run's relays add to it: a `transport`
 * {@link ConnectionError} naming the failed relay where
 * {@link relayFailureMessage} finds one; else `failure` with the relays the
 * allowed relays left out and {@link ALLOWED_RELAYS_REMEDY} added to its
 * message where the run left any out, whether or not `conn` was watched; else
 * `failure` unchanged. Either is {@link failedWithDefaultRelayOff} where the
 * run left out the default relay switched off.
 * `timedOut` says the open ran out its time rather than failing early.
 * `failure` is not kept as a cause: a PeerJS negotiation error names the
 * remote rendezvous id, and the callers redact only the error they throw.
 */
function unopenedFailure(
  conn: DataConnection,
  failure: Error,
  timedOut: boolean,
): Error {
  const record = records.get(conn);
  const leftOut = record ?? relaysLeftOutOf(conn);
  if (record !== undefined) {
    const message = relayFailureMessage(record, timedOut);
    if (message !== undefined)
      return markedIfDefaultRelayOff(
        new ConnectionError(message, "transport"),
        leftOut,
      );
  }
  return withRelaysLeftOut(leftOut, failure);
}

/**
 * `failure`, a PeerJS peer-level error from the run `peer` serves while no
 * connection of it is open, treated as {@link withIceServerFailure} treats a
 * connection's failure where its type reports a peer connection failing to
 * open; else, a failure of the coordination server, unchanged. Its class and
 * kind are kept.
 */
export function withPeerRelaysLeftOut(peer: object, failure: Error): Error {
  const { type } = failure as { type?: unknown };
  if (typeof type !== "string" || !PEER_CONNECTION_ERROR_TYPES.has(type))
    return failure;
  return withRelaysLeftOut(
    relaysLeftOutByPeer.get(peer) ?? NOTHING_LEFT_OUT,
    failure,
  );
}

function withRelaysLeftOut(leftOut: RunRelaysLeftOut, failure: Error): Error {
  const note = relaysLeftOutNote(leftOut);
  return markedIfDefaultRelayOff(
    note === undefined ? failure : withNoteAdded(failure, note),
    leftOut,
  );
}
