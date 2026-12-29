import { BROWSER_PSI_SET_MAX_ELEMENTS } from "@alcove/connection/frameSize";
import { BROWSER_QUEUE_BYTE_CAPACITY } from "@alcove/connection/messageConnection";
import { ConnectionError } from "@alcove/errors/errors";
import { DEFAULT_WEBRTC_PEER_TIMEOUT_MS } from "@alcove/connection-settings/connection";
import { INVITATION_RELAY_REMEDY } from "@alcove/failure-causes/failureCause";
import { WebSocketRelayClient } from "@alcove/relay/websocketRelayClient";

import { DEFAULT_PEER_CLOSE_TIMEOUT_MS } from "./waitForPeerClose";
import { WEBSOCKET_RELAY_URL_SETTING } from "./ownRelaySetting";

import type {
  RelayAddressProblem,
  WebSocketRelayApp,
  WebSocketRelayClientOptions,
  WebSocketRelayDial,
} from "@alcove/relay/websocketRelayClient";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { ParkedRelay } from "@alcove/relay/relayFallback";
import type { RelaySource } from "@alcove/failure-causes/failureCause";

/**
 * The web application's side of `@alcove/relay`'s WebSocket relay client
 * (docs/spec/WEBSOCKET_RELAY.md, The client), on the browser's own WebSocket.
 * No failure of the relay's holds its address, which can come from the
 * partner's invitation, and a clean close reports how it ended through
 * `onCloseOutcome` and always resolves.
 */

/** Options for {@link parkWebSocketRelayConnection} and
 * {@link openWebSocketRelayConnection}. */
export interface WebSocketRelayConnectionOptions
  extends Omit<WebSocketRelayDial, "source">, WebSocketRelayClientOptions {
  /** Which side's settings named the relay, which a failure's remedy follows;
   * unset where the run uses the build's default relay, unless this side set
   * it. */
  relaySource?: RelaySource;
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

// A message names the address's origin at most: its path, query and fragment
// can come from the partner's invitation, and are free text.
function relayAddressRefusal(
  { url, source }: WebSocketRelayDial,
  problem: RelayAddressProblem,
): string {
  switch (problem) {
    case "not-a-url":
      return `The WebSocket relay url is not valid. ${relayAddressStep(source)}`;
    case "not-wss":
      return `The WebSocket relay url does not start with wss://. ${relayAddressStep(source)}`;
    case "has-fragment":
      return `The WebSocket relay url for ${new URL(url).origin} has a part starting with #. ${relayAddressStep(source, `Remove it from ${WEBSOCKET_RELAY_URL_SETTING}`)}`;
    case "not-opened":
      return `The browser refused to open a connection to the WebSocket relay at ${new URL(url).origin}. ${relayAddressStep(source)}`;
  }
}

/** @internal exported for testing */
export const WEB_WEBSOCKET_RELAY_APP: WebSocketRelayApp = {
  openSocket: (url) => new WebSocket(url),
  limits: {
    pairingTimeoutMs: DEFAULT_WEBRTC_PEER_TIMEOUT_MS,
    // The WebRTC channel-open budget (docs/spec/WEBRTC_TRANSPORT.md, Budgets).
    startTimeoutMs: 30 * 1000,
    // The parked-receive budget of the WebRTC transport.
    inactivityTimeoutMs: 60 * 60 * 1000,
    closeFlushTimeoutMs: DEFAULT_PEER_CLOSE_TIMEOUT_MS,
    sendWindowPollMs: 50,
    queueByteCapacity: BROWSER_QUEUE_BYTE_CAPACITY,
    psiSetElementCeiling: BROWSER_PSI_SET_MAX_ELEMENTS,
  },
  causeLinks: (_dial, relayDid) =>
    relayDid === undefined ? [] : [`The WebSocket relay ${relayDid}.`],
  addressRefused: (dial, problem, cause) =>
    new ConnectionError(
      relayAddressRefusal(dial, problem),
      "usage",
      cause === undefined ? undefined : { cause },
    ),
  clockBefore1970: () =>
    new ConnectionError(
      "Could not build this side's proof for the WebSocket relay: this device's clock reads a time before 1970. Set this device's clock to the correct time, then start the exchange again.",
      "transport",
    ),
  proofNotMade: (cause) =>
    new ConnectionError(
      "Could not build this side's proof for the WebSocket relay from the exchange's relay key. Check that both parties use the current invitation, then start the exchange again.",
      "usage",
      { cause },
    ),
  completesClose: false,
};

/** What {@link parkWebSocketRelayConnection} returns. */
export type ParkedWebSocketRelayConnection = ParkedRelay;

/**
 * Dial the WebSocket relay at `options.url` and send the hello, holding this
 * side's start until {@link ParkedRelay.start}. It never throws: an address or
 * relay key it refuses is its {@link ParkedRelay.failure}, of kind `usage`.
 */
export function parkWebSocketRelayConnection({
  url,
  relaySource,
  exchangeId,
  relayKey,
  role,
  afterCutRotation,
  ...options
}: WebSocketRelayConnectionOptions): ParkedWebSocketRelayConnection {
  return new WebSocketRelayClient(
    {
      url,
      source: relaySource,
      exchangeId,
      relayKey,
      role,
      afterCutRotation,
    },
    WEB_WEBSOCKET_RELAY_APP,
    options,
  );
}

/**
 * Open a {@link MessageConnection} to the exchange partner through the
 * WebSocket relay at `options.url`: {@link parkWebSocketRelayConnection} with
 * the start sent at once. The caller wraps the connection in the key exchange
 * and its AEAD envelope, as on WebRTC.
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
