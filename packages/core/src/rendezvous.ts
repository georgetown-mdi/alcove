import {
  hkdfDerive,
  fromBase64Url,
  toHex,
} from "@alcove/crypto-primitives/crypto";
import { SHARED_SECRET_REGEX } from "@alcove/connection-settings/connection";
import { InternalConsistencyError } from "@alcove/errors/errors";
import { RENDEZVOUS_ROLES } from "@alcove/relay-protocol/rendezvousRoles";
import type { RendezvousRole } from "@alcove/relay-protocol/rendezvousRoles";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";

export { RENDEZVOUS_ROLES };
export type { RendezvousRole };

/**
 * The handshake role a rendezvous side takes: the acceptor dials and sends
 * first (initiator), the inviter listens (responder). Every party, CLI or
 * browser, resolves its role through this one rule; the conformance vectors
 * pin it (docs/spec/KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation).
 *
 * @throws {InternalConsistencyError} if `role` is not a known rendezvous role.
 */
export function handshakeRoleForRendezvousRole(
  role: RendezvousRole,
): HandshakeRole {
  if (role === "acceptor") return "initiator";
  if (role === "inviter") return "responder";
  throw new InternalConsistencyError(
    `handshakeRoleForRendezvousRole: unknown role ${JSON.stringify(role)}; ` +
      `expected one of ${RENDEZVOUS_ROLES.map((r) => JSON.stringify(r)).join(", ")}`,
  );
}

/** Derived peer id length in bytes before hex encoding: UUID-scale entropy. */
const PEER_ID_BYTES = 16;

/**
 * HKDF info prefix for the peer-id derivation, completed by the role. The whole
 * construction is a cross-implementation contract between the CLI and the web
 * app: change it in every implementation at once and bump the version
 * (docs/spec/KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation).
 */
const PEER_ID_INFO_PREFIX = "alcove-webrtc-peerid-v2:";

/**
 * Derive the PeerJS peer id for one rendezvous `role` from the invitation's
 * shared secret. The inviter listens on the `"inviter"` id; the acceptor dials
 * it and registers under the `"acceptor"` id. Lowercase hex because the PeerJS
 * client refuses some ids a base64url string can produce.
 *
 * @param sharedSecret  The invitation's base64url-encoded 32-byte shared secret,
 *                      matching {@link SHARED_SECRET_REGEX}.
 * @param role          The rendezvous role; one of {@link RENDEZVOUS_ROLES}.
 * @throws {Error} if `sharedSecret` is not a base64url-encoded 32-byte value, or
 *                 if `role` is not a known rendezvous role.
 */
export async function deriveRendezvousPeerId(
  sharedSecret: string,
  role: RendezvousRole,
): Promise<string> {
  if (!SHARED_SECRET_REGEX.test(sharedSecret)) {
    throw new InternalConsistencyError(
      "deriveRendezvousPeerId: sharedSecret must be a base64url-encoded " +
        "32-byte value matching SHARED_SECRET_REGEX",
    );
  }
  // For an untyped caller: an unknown role derives an id the peer never dials.
  if (!(RENDEZVOUS_ROLES as readonly string[]).includes(role)) {
    throw new InternalConsistencyError(
      `deriveRendezvousPeerId: unknown role ${JSON.stringify(role)}; ` +
        `expected one of ${RENDEZVOUS_ROLES.map((r) => JSON.stringify(r)).join(", ")}`,
    );
  }
  const ikm = fromBase64Url(sharedSecret);
  const bytes = await hkdfDerive(
    ikm,
    `${PEER_ID_INFO_PREFIX}${role}`,
    PEER_ID_BYTES,
  );
  return toHex(bytes);
}
