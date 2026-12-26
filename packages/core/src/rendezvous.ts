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

/**
 * The URL delimiters, whitespace and control characters refused anywhere in a
 * signaling `host`; none appears in a hostname or an IP literal. The URL parser
 * drops a control character that ends `wss://<host>`, and refuses the same one
 * in the address PeerJS builds, where `:<port>` follows it.
 */
const HOST_AUTHORITY_DELIMITERS = /[@/?#\\\u0000-\u001f\u007f]|\s/;

/**
 * URL delimiters and whitespace refused anywhere in a signaling `path`. A
 * leading `/` is required separately.
 */
const PATH_AUTHORITY_DELIMITERS = /[@?#\\]|\s/;

/**
 * The `wss:` URL, or `ws:` where `secure` is false, that a signaling `host`
 * parses to with no port set, or `undefined` when `host` is not a bare
 * authority: it holds a {@link HOST_AUTHORITY_DELIMITERS} character, fails the
 * URL parser's host parse, or contributes userinfo, a port or a path of its
 * own. A bracketed IPv6 literal is a bare authority. The verdict is the same
 * for either scheme. This is the one host rule every app's accept applies
 * (docs/spec/WEBRTC_TRANSPORT.md#broker-socket).
 */
export function bareSignalingAuthority(
  host: string,
  secure: boolean,
): URL | undefined {
  if (HOST_AUTHORITY_DELIMITERS.test(host)) return undefined;
  let authority: URL;
  try {
    authority = new URL(`${secure ? "wss" : "ws"}://${host}`);
  } catch {
    return undefined;
  }
  if (
    authority.username !== "" ||
    authority.password !== "" ||
    authority.port !== "" ||
    authority.pathname !== "/" ||
    authority.search !== "" ||
    authority.hash !== ""
  )
    return undefined;
  // The parser drops an empty port and one equal to the scheme's default, so
  // a `:` outside an IPv6 literal's brackets is refused on the text.
  const pastLiteral = host.startsWith("[")
    ? host.slice(host.indexOf("]") + 1)
    : host;
  if (pastLiteral.includes(":")) return undefined;
  return authority;
}

/**
 * Whether a signaling `host` is a bare authority by
 * {@link bareSignalingAuthority}, for a caller that dials nothing itself.
 */
export function isBareSignalingHost(host: string): boolean {
  return bareSignalingAuthority(host, true) !== undefined;
}

/** The half of a signaling location a refusal names. */
export type SignalingLocationField = "host" | "path";

/**
 * Which field of a partner-supplied signaling location could move the address
 * a rendezvous dials, or `undefined` when neither does; `host` is reported
 * first. The rule is the union of what moves the CLI's URL-API assembly and the
 * browser's string concatenation (docs/spec/WEBRTC_TRANSPORT.md#broker-socket).
 */
export function authorityMovingSignalingField(location: {
  host: string;
  path: string;
}): SignalingLocationField | undefined {
  if (HOST_AUTHORITY_DELIMITERS.test(location.host)) return "host";
  if (
    !location.path.startsWith("/") ||
    PATH_AUTHORITY_DELIMITERS.test(location.path)
  )
    return "path";
  return undefined;
}

/**
 * The refusal a `server.host` whose shape could move the signaling socket gets.
 * Names the field and the class of character rather than echoing the value: the
 * value is partner-supplied on an invitation-seeded connection and bounded only
 * by length, so echoing it would spend the display boundary's per-link budget
 * the remedy needs.
 */
export const WEBRTC_BROKER_HOST_REFUSED =
  "this webrtc connection's server `host` could move the signaling socket to " +
  "another server or make an address the browser cannot dial: it must include " +
  "none of @ / ? # \\, whitespace or a control character. Set `host` to the " +
  "hostname alone, with the port in `port` and the mount point in `path`.";

/** The refusal a `server.path` whose shape could move the signaling socket gets. */
export const WEBRTC_BROKER_PATH_REFUSED =
  "this webrtc connection's server `path` could move the signaling socket to " +
  'another server: it must start with "/" and include none of @ ? # \\ or ' +
  "whitespace. Set `path` to the broker's mount point, such as `/` or `/psi`.";

/** Why a webrtc `server` block names no address a run dials: the field at fault
 * and the refusal, which holds no text of the host or the path. */
export interface SignalingServerRefusal {
  field: SignalingLocationField | "port";
  message: string;
}

/**
 * The refusal of a webrtc `server` block whose `port` is not 1-65535, or whose
 * `host` or `path` could move the dialed address
 * ({@link authorityMovingSignalingField}), or `undefined`. The schema takes
 * port 0, which nothing listens on.
 */
export function signalingServerRefusal(server: {
  host: string;
  port?: number;
  path?: string;
  secure?: boolean;
}): SignalingServerRefusal | undefined {
  const { host, port, path = "/", secure = true } = server;
  if (port !== undefined && (port < 1 || port > 65535))
    return {
      field: "port",
      message:
        `this webrtc connection's server port (${port}) is not a ` +
        "dialable port; set `port` to a value between 1 and 65535, or omit it " +
        `to use the default (${secure ? 443 : 80})`,
    };
  const moved = authorityMovingSignalingField({ host, path });
  if (moved === undefined) return undefined;
  return {
    field: moved,
    message:
      moved === "host"
        ? WEBRTC_BROKER_HOST_REFUSED
        : WEBRTC_BROKER_PATH_REFUSED,
  };
}
