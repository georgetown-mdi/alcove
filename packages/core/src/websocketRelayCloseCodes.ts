// The close codes the WebSocket relay sends (docs/spec/WEBSOCKET_RELAY.md,
// Close codes): one table the relay closes with and both clients and the relay
// check read, so a code the relay gains reaches each reader's typed branches.

/** The close codes the WebSocket relay sends, by name. */
export const WebSocketRelayCloseCode = Object.freeze({
  /** The partner closed normally. */
  normal: 1000,
  /** The relay is shutting down. */
  goingAway: 1001,
  /** A message in more than the relay's `RELAY_MAX_MESSAGE_FRAGMENTS`
   * fragments. */
  tooManyFragments: 1008,
  /** A message above the relay's `RELAY_MAX_MESSAGE_BYTES`. */
  messageTooBig: 1009,
  /**
   * The relay could not check the hello: its key table could not be read, the
   * key enrolled under the exchange id is not 64 lowercase hex characters, or
   * the check failed in some other way.
   */
  internalError: 1011,
  /** The partner's socket ended without a normal close. */
  partnerEnded: 4000,
  /** The first message was not a well-formed hello. */
  helloMalformed: 4001,
  /** A message the relay does not take at that point. */
  unexpectedMessage: 4002,
  /** No relay key is enrolled under the hello's exchange id. */
  notEnrolled: 4003,
  /** The proof does not verify under the exchange's relay key. */
  proofRefused: 4004,
  /**
   * The proof's expiry has passed, or is more than the relay's
   * `RELAY_PROOF_MAX_LIFETIME_SECONDS` plus `RELAY_PROOF_EXPIRY_SLACK_SECONDS`
   * past its clock; the reason is the relay's Unix second.
   */
  proofExpired: 4005,
  /** Another socket holds the role under the exchange's relay key. */
  roleTaken: 4006,
  /** No hello arrived within the relay's `RELAY_HELLO_TIMEOUT_MS`. */
  helloTimeout: 4007,
  /** The relay holds its `RELAY_MAX_PAIRINGS` pairings already. */
  relayFull: 4008,
  /** No message crossed the pairing within the relay's
   * `RELAY_IDLE_TIMEOUT_MS`, or its second party did not arrive within its
   * `RELAY_LONE_PAIRING_TIMEOUT_MS`. */
  idle: 4009,
  /** The messages this party sent and its partner has not read counted above
   * the relay's `RELAY_QUEUE_LIMIT_BYTES`. */
  queueLimit: 4010,
  /** The socket sent more than the relay's `RELAY_MAX_CONTROL_FRAMES` control
   * frames between two of its pings. */
  controlFrameLimit: 4011,
});

/** The name of a close code the WebSocket relay sends. */
export type WebSocketRelayCloseName = keyof typeof WebSocketRelayCloseCode;

const CLOSE_NAMES: ReadonlyMap<number, WebSocketRelayCloseName> = new Map(
  (Object.keys(WebSocketRelayCloseCode) as WebSocketRelayCloseName[]).map(
    (name) => [WebSocketRelayCloseCode[name], name],
  ),
);

/**
 * The name {@link WebSocketRelayCloseCode} holds `code` under, or undefined
 * for a code the relay does not send, as when the connection drops.
 */
export function webSocketRelayCloseName(
  code: number,
): WebSocketRelayCloseName | undefined {
  return CLOSE_NAMES.get(code);
}

/**
 * Whether a client that has not started dials again after each close the
 * relay sends: the partner may enroll the key later (notEnrolled), an earlier
 * socket of this side may still hold the role (roleTaken), the partner left
 * the pairing (normal, partnerEnded), or the pairing sat idle (idle).
 */
const REDIALS_ON: Readonly<Record<WebSocketRelayCloseName, boolean>> = {
  normal: true,
  goingAway: false,
  tooManyFragments: false,
  messageTooBig: false,
  internalError: false,
  partnerEnded: true,
  helloMalformed: false,
  unexpectedMessage: false,
  notEnrolled: true,
  proofRefused: false,
  proofExpired: false,
  roleTaken: true,
  helloTimeout: false,
  relayFull: false,
  idle: true,
  queueLimit: false,
  controlFrameLimit: false,
};

/**
 * Whether a close before the exchange begins is followed by a new socket. A
 * code the relay does not send is a dropped connection, and is.
 */
export function webSocketRelayRedialsOn(code: number): boolean {
  const name = webSocketRelayCloseName(code);
  return name === undefined || REDIALS_ON[name];
}
