import {
  chainDetailCauses,
  ConnectionError,
  asConnectionError,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import { INACTIVITY_TIMEOUT_KEY } from "@alcove/connection-settings/connection";
import { WebSocketRelayClient } from "@alcove/relay/websocketRelayClient";
import { fittedCauseLink } from "@alcove/file-sync/transportOperationBounds";

import { INVITATION_RELAY_SETTING_REMEDY } from "../../failureRemedy";
import {
  DEFAULT_CLOSE_FLUSH_TIMEOUT_MS,
  DEFAULT_WEBRTC_INACTIVITY_TIMEOUT_MS,
  finalFrameUnconfirmed,
} from "./webrtcMessageConnection";
import {
  DEFAULT_CHANNEL_OPEN_TIMEOUT_MS,
  DEFAULT_RENDEZVOUS_TIMEOUT_MS,
} from "./weriftPeer";

import type {
  WebSocketRelayApp,
  WebSocketRelayClientOptions,
  WebSocketRelayDial as ClientDial,
} from "@alcove/relay/websocketRelayClient";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { ParkedRelay } from "@alcove/relay/relayFallback";
import type { RelaySource } from "@alcove/failure-causes/failureCause";

/**
 * The CLI's side of `@alcove/relay`'s WebSocket relay client
 * (docs/spec/WEBSOCKET_RELAY.md, The client), on Node's own WebSocket: each
 * failure names the relay's address on a cause link of its own, the waits are
 * the CLI's WebRTC transport's, and a clean close the partner did not confirm
 * rejects.
 */

/** What a relay socket is dialed with, resolved before anything is dialed. */
export interface WebSocketRelayDial extends ClientDial {
  /** Whether the connection's own `websocket_relay` or the invitation named it. */
  source: RelaySource;
}

/** Label the relay's address takes a cause link of its own under. */
const RELAY_ADDRESS_LINK_LABEL = "WebSocket relay address: ";

const relayAddressLink = ({ url }: Pick<ClientDial, "url">): string =>
  fittedCauseLink(RELAY_ADDRESS_LINK_LABEL, url);

/** @internal exported for testing */
export const CLI_WEBSOCKET_RELAY_APP: WebSocketRelayApp = {
  openSocket: (url) => new WebSocket(url),
  limits: {
    pairingTimeoutMs: DEFAULT_RENDEZVOUS_TIMEOUT_MS,
    startTimeoutMs: DEFAULT_CHANNEL_OPEN_TIMEOUT_MS,
    inactivityTimeoutMs: DEFAULT_WEBRTC_INACTIVITY_TIMEOUT_MS,
    inactivityTimeoutSetting: INACTIVITY_TIMEOUT_KEY,
    closeFlushTimeoutMs: DEFAULT_CLOSE_FLUSH_TIMEOUT_MS,
    sendWindowPollMs: 10,
  },
  causeLinks: (dial) => [relayAddressLink(dial)],
  // The CLI then states the cause's remedy beneath the failure in place of the
  // partner-refusal step.
  onProtocolFailure: markStatesItsOwnNextStep,
  addressRefused: (dial, _problem, cause) => {
    const step =
      dial.source === "own"
        ? "Check connection.websocket_relay, then run the exchange again."
        : INVITATION_RELAY_SETTING_REMEDY;
    return new ConnectionError(
      `The WebSocket relay's address cannot be used. ${step}`,
      "usage",
      { cause: chainDetailCauses([relayAddressLink(dial)], cause) },
    );
  },
  clockBefore1970: () =>
    new ConnectionError(
      "This device's clock reads a time before 1970. Set it to the correct " +
        "time, then run the exchange again.",
      "transport",
    ),
  proofNotMade: (cause) => asConnectionError(cause, "transport"),
  unconfirmedClose: (outcome) =>
    finalFrameUnconfirmed(outcome === "ceiling" ? "wait-expired" : "link-lost"),
  completesClose: true,
};

/**
 * Dial the relay and send the hello, holding this side's start until
 * {@link ParkedRelay.start}. It never throws: an address no socket can be
 * opened to is already the {@link ParkedRelay.failure} of what it returns.
 */
export function parkWebSocketRelay(
  dial: WebSocketRelayDial,
  options: WebSocketRelayClientOptions = {},
): ParkedRelay {
  return new WebSocketRelayClient(dial, CLI_WEBSOCKET_RELAY_APP, options);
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
  options: WebSocketRelayClientOptions = {},
): Promise<MessageConnection> {
  return parkWebSocketRelay(dial, options).start();
}
