/**
 * Fast re-invite from a stored managed record: the recovery for a lapsed, desynced,
 * restored, or persist-failed exchange (see docs/MANAGED_EXCHANGE.md, "Recovery: fast
 * re-invite"). "Fast" means the record retains everything a re-invite needs that is
 * NOT the secret -- this party's exchange-file document, with its terms -- so a
 * re-invite reuses the standing definition and re-mints and re-exchanges the setup
 * secret, naming the coordination server {@link ReinviteLocation} gives, rather than
 * re-authoring the exchange. The operator re-authors nothing.
 *
 * Re-invite is an INVITER-role act. The invitation holds the linkage terms in the
 * inviter's own namespace, which the partner's accept mirrors into its perspective
 * (@alcove/standardization's `deriveAcceptedLinkageTerms`), its `payload.send` becoming the partner's
 * `payload.receive`. Only the
 * `side: "inviter"` party holds those terms verbatim; the acceptor's stored document
 * is its own MIRRORED perspective (identity replaced, payload mirrored) and cannot be
 * reversed to the original inviter terms, so the acceptor does not re-mint -- its
 * recovery is "your partner sends a fresh invitation; accept it here" (see
 * {@link canReinviteFromRecord}). This mirrors the CLI, where a re-invite is generated
 * from the existing configuration by the inviting party.
 *
 * What the freshly minted invitation must include so the partner's accept
 * records the same terms, sourced from the stored inviter document:
 *
 * - `linkageTerms` -- the document's terms (the inviter's own perspective), so the
 *   partner adopts the same set it did originally, with `payload.send` stated from
 *   the document's metadata where it holds one.
 * - `connectionEndpoint` -- on webrtc, the document's stored `server` locator,
 *   which the operator edits on the exchange's page, where this party's later
 *   runs register (see docs/spec/MANAGED_EXCHANGE_RECORD.md, "Role: a local
 *   `side` field"), so both runs reach the server the partner's accept saves.
 *   It names the exchange's own relay and the build's default relay where the
 *   exchange uses it, both passed in by the host, as a new invitation does.
 *   On sftp, the record's SFTP server, its directory or directory pair, and
 *   the SFTP relay its runs use, as a one-off SFTP invitation names them.
 * - `sharedSecret` -- a fresh setup secret, superseding the desynced one.
 * - `expires` -- a fresh bounded setup lifetime on the TOKEN. The RECORD's own
 *   `expires` is the earlier of that instant and the max-age stamp, so the fresh
 *   setup secret is refused past the invitation's expiry until the first
 *   successful run replaces it (see {@link buildReinviteRotation}).
 * - `inviterSigningFingerprint` -- the fingerprint of the identity the record
 *   signs with, where it signs, so the partner's accept pins the current one.
 *
 * The ongoing cost of this recovery, which the copy must not hide: every
 * re-invite puts a fresh live setup secret on the out-of-band channel, so the
 * invitation-confidentiality requirement is ongoing, not one-time (see
 * docs/MANAGED_EXCHANGE.md, "Recovery: fast re-invite").
 *
 * Pure and platform-free: this module composes the token and computes the record's
 * rotation write-back; the store write, the download, and the location live in
 * the host. Secret generation and token encoding are the library's, injected so
 * the composition stays testable without real crypto.
 */

import {
  INVITATION_LIFETIME_SECONDS,
  assertInvitationLifetimeSeconds,
  invitationExpires,
} from "@alcove/exchange-file/invitation";
import { everyRunRefusals } from "@alcove/exchange/linkageTermsNegotiation";
import { termsStatingDeclaredPayloadSend } from "@alcove/linkage-terms/metadata";

import {
  NoSignalingAddressError,
  deepLinkFor,
  invitationDeclaresRetainedFiles,
  webrtcEndpointWithRelay,
} from "../invitation";
import {
  defaultRelayOffered,
  invitationRelayWithDefault,
} from "../transport/defaultRelay";

import {
  managedAllowedRelays,
  managedSftpRunTarget,
  managedSigningFingerprint,
} from "./managedExchangeRecord";
import { managedSignalingEndpoint } from "./managedRendezvous";
import { rotationWriteBack } from "./managedRunRotate";

import type {
  InvitationToken,
  SFTPEndpoint,
  WebRTCEndpoint,
} from "@alcove/exchange-file/invitation";
import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type { DefaultRelaySetting } from "@utils/clientConfig";
import type { ManagedExchangeReinviteRotation } from "./managedRecordReinvite";
import type { ManagedExchangeRotation } from "./managedRecordRotation";
import type { RelayUrls } from "../transport/ownRelaySetting";

/**
 * The deep-link origin and the coordination server a re-invite names, passed in
 * so {@link composeManagedReinvite} reads no `window` (`reinviteLocation` in
 * `../invitationLocation.ts`).
 */
export interface ReinviteLocation {
  /** Deep-link origin, e.g. `https://example.org:3000` (no trailing slash). */
  origin: string;
  /** The server the re-invite names: `"saved"`, the server the record holds,
   * or undefined on a build with no browser signaling (the console). */
  signaling: "saved" | undefined;
}

/**
 * Whether a record can re-invite from its own stored document. Only the inviter side
 * can: it holds the linkage terms in the inviter's namespace verbatim. The acceptor's
 * stored terms are its mirrored perspective and cannot be reversed to the original
 * inviter terms, so its recovery is to accept a fresh invitation from the partner, not
 * to re-mint one. A webrtc record re-invites; an sftp record does where it runs here,
 * holding the SFTP relay the invitation names.
 */
export function canReinviteFromRecord(record: ManagedExchangeRecord): boolean {
  if (record.side !== "inviter") return false;
  const { channel } = record.exchangeFile.connection;
  return (
    channel === "webrtc" ||
    (channel === "sftp" && managedSftpRunTarget(record) !== undefined)
  );
}

/** The refusal of a re-invite whose stored terms every exchange refuses, with
 * the library's `reasons` ({@link everyRunRefusals}). */
export class ManagedReinviteTermsRefusedError extends Error {
  readonly reasons: ReadonlyArray<string>;
  constructor(reasons: ReadonlyArray<string>) {
    super(
      "every exchange under this exchange's terms would be refused: " +
        `${reasons.join("; ")}.`,
    );
    this.name = "ManagedReinviteTermsRefusedError";
    this.reasons = reasons;
  }
}

/** The freshly minted re-invite artifacts plus the record write the recovery
 * persists. The operator forwards {@link encoded}/{@link deepLink} out-of-band; the
 * host writes {@link rotation} to the record so this party's own re-run listens on the
 * rendezvous the fresh secret derives, at the coordination server the invitation
 * names, superseding the desynced secret. */
export interface ManagedReinvite {
  /** The encoded invitation string -- the bare-string copy artifact. */
  encoded: string;
  /** The deep-link URL holding the token in its fragment -- the URL copy artifact. */
  deepLink: string;
  /** The fresh setup secret the token holds and the record adopts. */
  sharedSecret: string;
  /** The token's bounded setup expiry, ISO 8601. */
  tokenExpires: string;
  /** The record rotation to persist: the fresh secret, the record's own `expires`
   * (the earlier of {@link tokenExpires} and the max-age stamp), and the
   * coordination server the invitation names. */
  rotation: ManagedExchangeReinviteRotation;
}

/**
 * The `expires` a fresh setup secret takes on a record: the earlier of
 * `tokenExpires` and the max-age stamp a rotation would write
 * ({@link rotationWriteBack}, whose date math and guards are reused), so a
 * record with no policy takes `tokenExpires`, and with neither none is set.
 * The first successful run's rotation write-back replaces it, as for any
 * other bound.
 *
 * @throws {RangeError} (from {@link rotationWriteBack}) if the policy is not a
 *   positive integer or stamps an expiry outside the representable range.
 */
export function freshSetupSecretRotation(
  freshSecret: string,
  tokenExpires: string | undefined,
  tokenMaxAgeDays: number | undefined,
  now: number,
): ManagedExchangeRotation {
  const writeBack = rotationWriteBack(freshSecret, tokenMaxAgeDays, now);
  const policyExpires = writeBack.expires;
  return {
    sharedSecret: writeBack.sharedSecret,
    expires:
      tokenExpires === undefined ||
      (policyExpires !== null &&
        Date.parse(policyExpires) < Date.parse(tokenExpires))
        ? policyExpires
        : tokenExpires,
  };
}

/**
 * Compute the record write a re-invite persists: the fresh setup secret, the
 * record's `expires` ({@link freshSetupSecretRotation}), and, on webrtc,
 * `signalingEndpoint`, the server the invitation names.
 *
 * @throws {RangeError} as {@link freshSetupSecretRotation} throws.
 */
function buildReinviteRotation(
  freshSecret: string,
  tokenExpires: string,
  tokenMaxAgeDays: number | undefined,
  now: number,
  signalingEndpoint: WebRTCEndpoint | undefined,
): ManagedExchangeReinviteRotation {
  const rotation = freshSetupSecretRotation(
    freshSecret,
    tokenExpires,
    tokenMaxAgeDays,
    now,
  );
  if (signalingEndpoint === undefined) return rotation;
  const { host, port, path } = signalingEndpoint;
  return {
    ...rotation,
    signalingServer: {
      host,
      ...(port !== undefined ? { port } : {}),
      ...(path !== undefined ? { path } : {}),
    },
  };
}

/**
 * Build the fresh invitation token a re-invite mints from the stored inviter
 * document: the document's linkage terms, `connectionEndpoint`, the fresh
 * setup secret, the bounded setup expiry, `inviterRetainsFiles` where the
 * endpoint or the record's own options keep the exchange files, and the
 * fingerprint of the identity the record signs with.
 * Where the document holds metadata, `payload.send` is stated from it, as a
 * first mint states it; without metadata the terms
 * are sent as stored. The token holds no credential -- the endpoint is
 * credential-free by construction and `encodeInvitation` re-validates it
 * through the strict endpoint schema (see `@alcove/exchange-file/invitation`).
 */
function buildReinviteToken(
  record: RunnableManagedExchangeRecord,
  connectionEndpoint: WebRTCEndpoint | SFTPEndpoint,
  freshSecret: string,
  tokenExpires: string,
): InvitationToken {
  const { linkageTerms, metadata, connection } = record.exchangeFile;
  const inviterSigningFingerprint = managedSigningFingerprint(record);
  const declaresRetainedFiles = invitationDeclaresRetainedFiles({
    connectionEndpoint,
    retainsFiles:
      connection.channel === "sftp" && connection.options?.retainFiles === true,
  });
  return {
    version: "1",
    linkageTerms:
      metadata === undefined
        ? linkageTerms
        : termsStatingDeclaredPayloadSend(linkageTerms, metadata),
    sharedSecret: freshSecret,
    expires: tokenExpires,
    connectionEndpoint,
    ...(declaresRetainedFiles ? { inviterRetainsFiles: true } : {}),
    ...(inviterSigningFingerprint !== undefined
      ? { inviterSigningFingerprint }
      : {}),
  };
}

/**
 * The endpoint a re-invite of an sftp record names: the record's server,
 * port, and directory or directory pair, and the SFTP relay its runs use.
 * The credential, the host-key pin and the server options are this party's
 * own and are not named.
 *
 * @throws {Error} if the record does not run over SFTP here.
 */
function reinviteSftpEndpoint(
  record: RunnableManagedExchangeRecord,
): SFTPEndpoint {
  const target = managedSftpRunTarget(record);
  if (target === undefined)
    throw new Error(
      "a re-invite of an exchange that runs over SFTP names its SFTP relay, " +
        "and this exchange holds none",
    );
  const { host, port, path, inboundPath, outboundPath } =
    target.connection.server;
  return {
    channel: "sftp",
    host,
    ...(port !== undefined ? { port } : {}),
    ...(path !== undefined ? { path } : {}),
    ...(inboundPath !== undefined && outboundPath !== undefined
      ? { inboundPath, outboundPath }
      : {}),
    relayUrl: target.relayUrl,
  };
}

// `ownRelay` naming, beside its WebSocket relay url, the exchange id a run of
// the record proves to that relay under: the record's registrar's, where it
// names one.
function withOwnWebSocketExchangeId(
  ownRelay: RelayUrls | undefined,
  record: ManagedExchangeRecord,
): RelayUrls | undefined {
  const websocketExchangeId = record.relayRegistrar?.exchangeId;
  if (ownRelay?.websocket === undefined || websocketExchangeId === undefined)
    return ownRelay;
  return { ...ownRelay, websocketExchangeId };
}

/**
 * The coordination server a re-invite of `record` names: the one the record
 * holds, put through the validation its runs apply
 * ({@link managedSignalingEndpoint}).
 *
 * @throws {NoSignalingAddressError} if `location` names no coordination server.
 * @throws {ManagedSignalingEndpointRefusedError} if the saved server fails
 *   that validation.
 */
function reinviteSignalingEndpoint(
  record: RunnableManagedExchangeRecord,
  location: ReinviteLocation,
): WebRTCEndpoint {
  if (location.signaling === undefined) throw new NoSignalingAddressError();
  return managedSignalingEndpoint(record);
}

/** What a re-invite injects: fresh-secret generation and token encoding are
 * the library's, and the setup lifetime is bounded here exactly as {@link
 * generateInvitation} bounds it, so none of these can mint an unbounded or
 * effectively-permanent token. */
interface ManagedReinviteSeams {
  /** Mint a fresh setup secret (@alcove/connection-settings's `generateSharedSecret`). */
  generateSecret: () => string;
  /** Encode the token to the shareable string (@alcove/exchange-file's `encodeInvitation`). */
  encode: (token: InvitationToken) => Promise<string>;
  /** The instant the setup lifetime and the record's max-age stamp count from. */
  now: () => number;
  /** The setup lifetime in seconds; defaults to the one-hour
   * {@link INVITATION_LIFETIME_SECONDS} and is bounded by
   * {@link assertInvitationLifetimeSeconds}. */
  lifetimeSeconds?: number;
  /** The exchange's own relay, less the TURN urls the record's allowed relays
   * leave out, which the invitation names; `undefined` names none. */
  ownRelay: RelayUrls | undefined;
  /** The build's default relay, whose TURN url the invitation names after the
   * own relay, with its registrar; `undefined` names none. */
  defaultRelay: DefaultRelaySetting | undefined;
}

/**
 * Compose a fast re-invite from a stored inviter record: mint a fresh setup secret,
 * build and encode the invitation token from the record's own document, and compute
 * the record rotation the host persists. The operator re-authors nothing -- the terms,
 * the committed send set, and the record's `id`/handle are all retained. The
 * invitation names no TURN url the record's allowed relays leave out
 * (`turnUrlIsAllowed` in @alcove/connection-settings), and names the record's registrar's exchange id
 * beside the exchange's own WebSocket relay url. `location` gives the deep
 * link's origin; on webrtc the invitation names the record's coordination
 * server ({@link reinviteSignalingEndpoint}), and on sftp the record's SFTP
 * server and relay ({@link reinviteSftpEndpoint}).
 *
 * @throws {Error} if the record is not the inviter side (only the inviter re-mints; an
 *   acceptor's recovery is to accept the partner's fresh invitation), or if the setup
 *   lifetime is not a finite positive number of seconds within the one-year ceiling.
 * @throws {ManagedReinviteTermsRefusedError} if every exchange under the stored
 *   terms would be refused, before a secret is minted.
 * @throws {NoSignalingAddressError} on webrtc, if `location` names no
 *   coordination server.
 * @throws {ManagedSignalingEndpointRefusedError} if the record's saved server
 *   fails the validation its runs apply.
 * @throws {RangeError} if the max-age policy stamps an expiry outside the range.
 * @throws {ZodError} if the assembled token fails the strict endpoint/schema
 *   validation at encode.
 */
export async function composeManagedReinvite(
  record: RunnableManagedExchangeRecord,
  location: ReinviteLocation,
  seams: ManagedReinviteSeams,
): Promise<ManagedReinvite> {
  if (!canReinviteFromRecord(record))
    throw new Error(
      "only the inviter side can re-invite from its stored document; the acceptor " +
        "accepts a fresh invitation from the partner",
    );
  const refusals = everyRunRefusals(record.exchangeFile.linkageTerms);
  if (refusals.length > 0)
    throw new ManagedReinviteTermsRefusedError(
      refusals.map(({ message }) => message),
    );
  const signalingEndpoint =
    record.exchangeFile.connection.channel === "webrtc"
      ? reinviteSignalingEndpoint(record, location)
      : undefined;
  const lifetimeSeconds = seams.lifetimeSeconds ?? INVITATION_LIFETIME_SECONDS;
  try {
    assertInvitationLifetimeSeconds(lifetimeSeconds);
  } catch (err: unknown) {
    if (err instanceof RangeError)
      throw new RangeError(`re-invite: ${err.message}`, { cause: err });
    throw err;
  }

  const now = seams.now();
  const freshSecret = seams.generateSecret();
  const tokenExpires = invitationExpires(lifetimeSeconds, now);
  const token = buildReinviteToken(
    record,
    signalingEndpoint === undefined
      ? reinviteSftpEndpoint(record)
      : webrtcEndpointWithRelay(
          signalingEndpoint,
          invitationRelayWithDefault(
            withOwnWebSocketExchangeId(seams.ownRelay, record),
            seams.defaultRelay,
            managedAllowedRelays(record.exchangeFile),
            seams.defaultRelay ?? defaultRelayOffered(),
          ),
        ),
    freshSecret,
    tokenExpires,
  );
  const encoded = await seams.encode(token);
  return {
    encoded,
    deepLink: deepLinkFor(location.origin, encoded),
    sharedSecret: freshSecret,
    tokenExpires,
    rotation: buildReinviteRotation(
      freshSecret,
      tokenExpires,
      record.tokenMaxAgeDays,
      now,
      signalingEndpoint,
    ),
  };
}
