import {
  ConnectionError,
  HostKeyRefusedError,
  causeChainSome,
  errorMessage,
  markStatesItsOwnNextStep,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import { EncryptedMessageConnection } from "@alcove/session/encryptedMessageConnection";
import { authenticateConnection } from "@alcove/session/auth";
import { detectSupportedVersions } from "@alcove/session/kex";
import { isPartnerProtocolRefusal } from "@alcove/connection/failureClass";

import type { AuthResult, RotationState } from "@alcove/session/auth";
import type { ConnectionErrorKind } from "@alcove/errors/errors";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { RotationHistoryEntry } from "@alcove/session/rotationHistory";

// ConnectionError kinds that are not a peer-trust problem and pass through
// unchanged; every other handshake failure is re-tagged `security`.
const NON_TRUST_KINDS: ReadonlySet<ConnectionErrorKind> = new Set([
  "transport",
  "closed",
  "usage",
]);

/** What {@link authenticateExchange} hands its caller: the handshake's result
 * and the connection the exchange runs on. */
export interface AuthenticatedExchange extends AuthResult {
  /** The message connection wrapped in @alcove/session's
   * {@link EncryptedMessageConnection}, so every frame after the key exchange
   * crosses as an AEAD envelope. The caller runs the exchange on it and closes
   * it, never the bare connection beneath it. */
  connection: MessageConnection;
}

/**
 * Run @alcove/session's P-256 (NNpsk0) authenticated key exchange
 * ({@link authenticateConnection}, shared with the CLI) over the data channel
 * before any PSI frame, offering suite 4 where this page's Web Crypto has
 * ML-KEM-1024, requesting application-layer encryption, and wrap the
 * connection in @alcove/session's {@link EncryptedMessageConnection} keyed from the
 * session key (docs/spec/CHANNEL_SECURITY.md, "Which channels request it"). It
 * neither derives nor stores the next secret: the library's terms exchange does
 * both, from the returned `nextSecretInputs`.
 *
 * A trust failure -- a wrong secret, a malformed or expired credential, or a
 * `protocol` error from the peer -- is re-tagged as a `security`
 * {@link ConnectionError}, so the caller shows the authentication-failure
 * alert; a {@link NON_TRUST_KINDS} failure, the refusal when the two hellos
 * share no version, and an SFTP server's changed host key, met on a reconnect,
 * are re-thrown unchanged. A failure
 * of the wrap itself during the exchange -- a bad tag, a replay, a gap, a
 * malformed envelope -- is a `security` ConnectionError from the returned
 * connection.
 *
 * @param mc            The open message connection.
 * @param exchangeRole  This party's role, the same one passed to `runExchange`.
 * @param sharedSecret  The invitation's base64url shared secret.
 * @param expires       The invitation's `expires` (ISO 8601); it is checked
 *                      before the handshake and again at the terms
 *                      exchange, before each store. Omit when unbounded.
 * @param rotationHistory The verifiers of the secrets this side retired,
 *                      newest first: a managed record's history, empty for a
 *                      one-shot exchange.
 * @param previous      The previous secret a managed record holds after a run
 *                      cut between the two saves of a rotation, and its own
 *                      `expires`; `@alcove/session` offers it only while it has
 *                      not expired. Omitted for a one-shot exchange.
 * @returns The {@link AuthenticatedExchange}; both peers derive the same
 *          `sessionKey`.
 * @throws {ConnectionError} of kind `"security"` on a trust failure; of kind
 *         `"usage"` if the handshake returns without the encryption this side
 *         requested; otherwise the original non-trust connection failure,
 *         `PartnerProtocolRefusalError` or `HostKeyRefusedError`, unchanged.
 */
export async function authenticateExchange(
  mc: MessageConnection,
  exchangeRole: HandshakeRole,
  sharedSecret: string,
  expires?: string,
  rotationHistory: ReadonlyArray<RotationHistoryEntry> = [],
  previous?: RotationState["previous"],
): Promise<AuthenticatedExchange> {
  let result: AuthResult;
  try {
    result = await authenticateConnection(
      mc,
      { sharedSecret, expires },
      exchangeRole,
      true,
      {
        history: rotationHistory,
        ...(previous !== undefined && { previous }),
      },
      await detectSupportedVersions(),
    );
  } catch (error) {
    // An unrecognized failure is treated as a trust failure: fail closed.
    // The hellos sharing no version is not one: it names the side to update.
    if (
      hasNonTrustConnectionError(error) ||
      isPartnerProtocolRefusal(error) ||
      error instanceof HostKeyRefusedError
    )
      throw error;
    const wrapped = new ConnectionError(errorMessage(error), "security", {
      cause: error,
    });
    // Keep a credential error's own recovery guidance, so no handler adds a
    // second, generic advisory.
    if (hasRecoveryHint(error)) markStatesItsOwnNextStep(wrapped);
    throw wrapped;
  }

  // The decision is the OR of both requests and this side requested, so it is
  // true on every completed handshake; refuse to run the exchange bare if it
  // is not.
  if (!result.applyEncryption)
    throw new ConnectionError(
      "the key exchange completed without the application-layer encryption " +
        "this side requested",
      "usage",
    );
  const connection = await EncryptedMessageConnection.create(
    mc,
    result,
    exchangeRole,
  );
  return { ...result, connection };
}

/**
 * Whether a {@link NON_TRUST_KINDS} {@link ConnectionError} is anywhere in the
 * `cause` chain; the kex timeout wraps a `transport` error as its cause.
 */
function hasNonTrustConnectionError(error: unknown): boolean {
  return causeChainSome(
    error,
    (link) => link instanceof ConnectionError && NON_TRUST_KINDS.has(link.kind),
  );
}

/** Whether `error` itself states its own next step (the library's
 * `statesItsOwnNextStep`), as the credential and expiry errors do: a display
 * layer may show it (sanitized) in place of fixed copy, with no second
 * advisory. */
export function hasRecoveryHint(error: unknown): boolean {
  return statesItsOwnNextStep(error, { ownOnly: true });
}
