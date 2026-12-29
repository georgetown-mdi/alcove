import { raceWebRtcAgainstRelays } from "@alcove/core/connection/relayFallback";
import {
  AuthenticationError,
  ConnectionError,
  errorMessage,
} from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  redactAndSanitizeForDisplay,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { failureRemedy } from "../../failureRemedy";

import { openWebRtcMessageConnection } from "./webrtcMessageConnection";
import { parkWebSocketRelay } from "./websocketRelayConnection";
import {
  assertLoadedSecretsStored,
  StoredSecretsReplacedError,
} from "./weriftPeer";

import type { WebRtcMessageConnectionOptions } from "./webrtcMessageConnection";
import type {
  WebSocketRelayConnectionOptions,
  WebSocketRelayDial,
} from "./websocketRelayConnection";
import type { WebRtcPeerOptions } from "./weriftPeer";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type {
  ParkedRelay,
  RelayFallbackAdapter,
} from "@alcove/core/connection/relayFallback";

/**
 * The fallback from WebRTC to the WebSocket relay
 * (docs/spec/WEBRTC_TRANSPORT.md, Falling back to the WebSocket relay), run by
 * core's {@link raceWebRtcAgainstRelays} over this application's transports.
 */

/**
 * The key store held other secrets than the run loaded when the run was about
 * to dial a WebSocket relay again, or when that relay opened.
 *
 * @internal exported for testing
 */
export class SecretsReplacedWhileWaitingError extends ConnectionError {
  constructor() {
    super(
      "Another run of this exchange replaced its shared secret while this run " +
        "waited for your partner at the WebSocket relay, so this run stopped " +
        "and sent none of your data. If the other run did not complete the " +
        "exchange, run it again.",
      "usage",
    );
  }
}

/** The key store could not be read before a dial, with that failure as its
 * cause. */
class KeyStoreUnreadError extends ConnectionError {
  constructor(readonly readFailure: unknown) {
    super(errorMessage(readFailure), "transport", { cause: readFailure });
  }
}

/**
 * The command-line application's side of the race: a certificate that did not
 * verify, a partner's channel refused as unreliable, and a key store holding
 * other secrets than the run loaded stay fatal while the other path could
 * still open, and a relay's address and every failure are logged redacted and
 * escaped.
 *
 * @internal
 */
export const CLI_RELAY_FALLBACK: RelayFallbackAdapter<MessageConnection> = {
  log: getLogger("webrtc"),
  fromRelay: (connection) => connection,
  closeUnused: (connection) => {
    void connection.close().catch(() => {});
  },
  isFatal: (error) =>
    error instanceof AuthenticationError ||
    error instanceof StoredSecretsReplacedError ||
    error instanceof SecretsReplacedWhileWaitingError ||
    failureCauseOf(error)?.kind === "partner-channel-not-reliable",
  isRunFailure: (relayFailure) => relayFailure instanceof KeyStoreUnreadError,
  displayUrl: (url) => redactAndSanitizeForDisplay(url),
  describeWebRtcFailure: (error) => sanitizeErrorForDisplay(error),
  displayRefusal: (refusal) => {
    const shown = sanitizeErrorForDisplay(refusal);
    const remedy = failureRemedy(refusal);
    return remedy === undefined ? shown : `${shown} ${remedy}`;
  },
};

/**
 * Open the run's connection to its partner: over WebRTC alone when the run
 * lists no WebSocket relay, which dials nothing else, and otherwise raced
 * against those relays by {@link raceWebRtcAgainstRelays}. A run the
 * coordination server refused as `ID-TAKEN` takes a partner on a relay only
 * while its key store holds the secrets it loaded, as over WebRTC; so does a
 * run whose partner did not answer at one of its relays, which also dials any
 * of them again only while it does. A store that cannot be read before such a
 * dial is read again in place of the dial, and its failure is the run's where
 * the wait on the relay ends first.
 *
 * @param relayOptions Tests only.
 */
export async function openWebRtcWithRelayFallback(
  options: WebRtcPeerOptions & WebRtcMessageConnectionOptions,
  relays: ReadonlyArray<WebSocketRelayDial>,
  relayOptions: WebSocketRelayConnectionOptions = {},
): Promise<MessageConnection> {
  if (relays.length === 0) return openWebRtcMessageConnection(options);
  const secretsReplaced = async (): Promise<ConnectionError | undefined> =>
    (await options.loadedSecretsStored?.()) === false
      ? new SecretsReplacedWhileWaitingError()
      : undefined;
  const partnerUnanswered = (): boolean =>
    parked.some((relay) => relay.unanswered);
  const parked: Array<ParkedRelay> = relays.map((dial) =>
    parkWebSocketRelay(dial, {
      rendezvousTimeoutMs: options.rendezvousTimeoutMs,
      arrivalDeadline: options.arrivalDeadline,
      channelOpenTimeoutMs: options.channelOpenTimeoutMs,
      inactivityTimeoutMs: options.inactivityTimeoutMs,
      closeFlushTimeoutMs: options.closeFlushTimeoutMs,
      beforeRedial: () =>
        partnerUnanswered()
          ? secretsReplaced().catch((err: unknown) => {
              throw new KeyStoreUnreadError(err);
            })
          : Promise.resolve(undefined),
      ...relayOptions,
    }),
  );
  let idTaken = false;
  const { connection, path } = await raceWebRtcAgainstRelays(
    {
      role: options.role,
      relays: parked,
      signal: options.signal,
      startMoveAfterMs: relayOptions.redialIntervalMs,
      openWebRtc: ({ signal, onPathFailed }) =>
        openWebRtcMessageConnection({
          ...options,
          webSocketRelayListed: true,
          signal,
          onPathFailed,
          onIdTaken: () => {
            idTaken = true;
          },
        }),
    },
    CLI_RELAY_FALLBACK,
  ).catch((err: unknown) => {
    throw err instanceof KeyStoreUnreadError ? err.readFailure : err;
  });
  if (path.kind === "websocket-relay")
    try {
      if (idTaken) await assertLoadedSecretsStored(options);
      else if (partnerUnanswered()) {
        const replaced = await secretsReplaced();
        if (replaced !== undefined) throw replaced;
      }
    } catch (err) {
      CLI_RELAY_FALLBACK.closeUnused(connection);
      throw err;
    }
  return connection;
}
