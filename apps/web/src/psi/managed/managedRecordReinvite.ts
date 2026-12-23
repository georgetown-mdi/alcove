/**
 * The changes a fresh setup secret makes to a saved exchange record: this
 * party's re-invite, and a partner's fresh invitation taken in place.
 */

import { InternalConsistencyError } from "@alcove/errors/errors";
import { connectionFromLocator } from "@alcove/core/config/exchangeFile";

import {
  MANAGED_RUN_CHANNEL,
  MANAGED_SFTP_CHANNEL,
  NO_STANDING_CONDITION,
  managedSftpRunTarget,
  parseManagedExchangeRecord,
  runnableManagedExchange,
  runnableManagedExchangeOrRefuse,
  setOrDelete,
} from "./managedExchangeRecord";
import {
  pendingRelayRegistrationAfterRotation,
  rotationHistoryAfterRetiring,
  setPreviousSecret,
  setRotationHistory,
} from "./managedRecordRotation";
import { setPendingRelayRegistration } from "./managedRecordRelayRegistration";
import { signalingServerLocator } from "./managedRecordConnection";

import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type {
  ManagedExchangeRotation,
  RetiredSecret,
} from "./managedRecordRotation";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { WebRTCEndpoint } from "@alcove/core/config/invitation";
import type { WebRTCExchangeLocator } from "@alcove/core/config/exchangeFile";

/** A partner's fresh invitation taken in place: the
 * {@link ManagedExchangeRotation} fields plus what becomes of the partner
 * signing pin. */
export interface ManagedExchangeAcceptedReinviteRotation extends ManagedExchangeRotation {
  /** The inviter signing fingerprint the invitation states, to store as the
   * document's partner signing pin. */
  partnerSigningFingerprint?: string;
  /** The document's partner pin that the write replaces with
   * {@link partnerSigningFingerprint}, which it requires alongside. Absent, the write replaces no fingerprint. */
  replacesPartnerSigningFingerprint?: string;
  /** The invitation's webrtc endpoint, whose coordination server and relay
   * replace the connection's `server` and `invitationRelay` as an accept of
   * the invitation stores them: present on a webrtc exchange, absent on an
   * sftp one. */
  webrtcEndpoint?: WebRTCEndpoint;
}

/** A re-invite's rotation: the {@link ManagedExchangeRotation} fields plus, on
 * a webrtc exchange, the coordination server the re-invite's invitation names,
 * which replaces the stored document's webrtc `server` so the inviter's later
 * runs register where the partner's accept of that invitation dials. */
export interface ManagedExchangeReinviteRotation extends ManagedExchangeRotation {
  /** The host, port and path of the coordination server the invitation
   * names: present on a webrtc exchange, absent on an sftp one. */
  signalingServer?: Pick<WebRTCExchangeLocator, "host" | "port" | "path">;
}

/**
 * Apply a re-invite rotation to a record: advance the rotated secret, the
 * `expires` bound, and the rotation history and remove the rotation-in-flight
 * marker exactly as
 * {@link applyManagedExchangeRotation}, AND drop the previous secret, which a
 * fresh secret ends, and any `lastRun` bookkeeping. A
 * re-invite is the recovery for the failure `lastRun` recorded; leaving that
 * entry in place would re-derive the consumed failure at the next visit, and
 * once the import marker is cleared in the same rotation, a stale `auth`
 * failure would re-derive as the attack tier. Clearing it in the same
 * field-scoped write makes the post-re-invite record treated as holding no
 * failure to tier (see {@link ./managedFailureTiers.ts}). On a webrtc
 * exchange the document's `server` becomes the rotation's `signalingServer`,
 * the coordination server the re-invite named, holding only its host, port
 * and path as a fresh invitation's expanded locator does; an sftp exchange's
 * connection is kept as stored. The signing block, its partner pin included,
 * is kept: a run that meets another partner certificate stops, and only the
 * operator's trust of the presented fingerprint
 * ({@link applyManagedExchangeTrustedPartnerCertificate}) replaces the pin. The
 * rest of the document, the label, the schedule, and the handle remain
 * untouched; the input record is not mutated.
 *
 * @throws {Error} if the record's connection is neither webrtc nor sftp, or
 *   the rotation names a coordination server on sftp or none on webrtc.
 * @throws {ZodError} if the rotated record is invalid (a malformed secret or
 *   server).
 */
export function applyManagedExchangeReinviteRotation(
  record: RunnableManagedExchangeRecord,
  rotation: ManagedExchangeReinviteRotation,
  retired: RetiredSecret,
): RunnableManagedExchangeRecord {
  const { connection } = record.exchangeFile;
  const { signalingServer } = rotation;
  let reinvitedConnection: ConnectionConfig;
  if (connection.channel === "webrtc" && signalingServer !== undefined)
    reinvitedConnection = {
      ...connection,
      server: signalingServerLocator(signalingServer),
    };
  else if (connection.channel === "sftp" && signalingServer === undefined)
    reinvitedConnection = connection;
  else
    throw new Error(
      "a re-invite names a coordination server on a webrtc exchange and none " +
        `on an sftp one; stored connection channel is ${connection.channel}`,
    );
  const next: ManagedExchangeRecord = {
    ...record,
    exchangeFile: { ...record.exchangeFile, connection: reinvitedConnection },
  };
  return withFreshSetupSecret(next, record, rotation, retired);
}

/**
 * Whether a document with `signing` stores a partner signing fingerprint an
 * accepted re-invite states as its pin: it signs in certificate mode, or
 * already holds a pin. Any other document signs nothing and stores none.
 */
export function storesPartnerPin(signing: ExchangeSpec["signing"]): boolean {
  return (
    signing !== undefined &&
    (signing.mode === "certificate" || signing.partnerFingerprint !== undefined)
  );
}

/**
 * Whether `record` can take a fresh invitation from its partner in place
 * ({@link applyManagedExchangeAcceptedReinvite}): an acceptor-side record
 * that runs here, over SFTP or webrtc. The inviter side re-invites instead.
 */
export function takesPartnerInvitationInPlace(
  record: ManagedExchangeRecord,
): record is RunnableManagedExchangeRecord {
  return (
    record.side === "acceptor" &&
    runnableManagedExchange(record) &&
    (managedSftpRunTarget(record) !== undefined ||
      record.exchangeFile.connection.channel === MANAGED_RUN_CHANNEL)
  );
}

/**
 * Whether `record` takes its partner's fresh invitation pasted on its page:
 * one that takes it in place ({@link takesPartnerInvitationInPlace}) and runs
 * over SFTP here. A webrtc one is offered the invitation when it is opened
 * on the accept page instead.
 */
export function takesPartnerReinvite(
  record: ManagedExchangeRecord,
): record is RunnableManagedExchangeRecord {
  return (
    takesPartnerInvitationInPlace(record) &&
    managedSftpRunTarget(record) !== undefined
  );
}

/**
 * How `record` takes its partner's fresh invitation: `"pasted"` on its own
 * page ({@link takesPartnerReinvite}), `"opened"` from the accept page where
 * the operator opens the invitation link, or `"none"` where it does not take
 * one in place.
 */
export type PartnerReinviteIntake = "pasted" | "opened" | "none";

/** {@link PartnerReinviteIntake} of `record`. */
export function partnerReinviteIntake(
  record: ManagedExchangeRecord,
): PartnerReinviteIntake {
  if (takesPartnerReinvite(record)) return "pasted";
  return takesPartnerInvitationInPlace(record) ? "opened" : "none";
}

/**
 * The connection `record` holds after taking an invitation with `endpoint`:
 * on webrtc, the connection with the endpoint's coordination server and
 * relay as {@link connectionFromLocator} expands them, and the rest kept; on
 * sftp, the connection as stored.
 *
 * @throws {Error} if `endpoint` is given on sftp or missing on webrtc.
 */
function connectionAfterTake(
  connection: ConnectionConfig,
  endpoint: WebRTCEndpoint | undefined,
): ConnectionConfig {
  if (connection.channel === MANAGED_SFTP_CHANNEL && endpoint === undefined)
    return connection;
  if (connection.channel !== MANAGED_RUN_CHANNEL || endpoint === undefined)
    throw new Error(
      "taking an invitation names its webrtc endpoint on a webrtc exchange " +
        `and none on an sftp one; stored connection channel is ${connection.channel}`,
    );
  const expanded = connectionFromLocator(endpoint);
  if (expanded.channel !== MANAGED_RUN_CHANNEL)
    throw new InternalConsistencyError(
      "a webrtc endpoint expanded to another channel",
    );
  const { invitationRelay: _replaced, ...rest } = connection;
  return {
    ...rest,
    server: expanded.server,
    ...(expanded.invitationRelay !== undefined
      ? { invitationRelay: expanded.invitationRelay }
      : {}),
  };
}

/**
 * Apply the setup secret of a fresh invitation the partner sent to the
 * acceptor-side record it was checked against
 * (`readPartnerReinvite`, ./managedReinviteAccept.ts): the secret and its
 * `expires` change, and every field a re-invite rotation resets is reset as
 * {@link applyManagedExchangeReinviteRotation} resets it, in the one record
 * the write stores. On webrtc the connection also takes the invitation's
 * coordination server and relay ({@link connectionAfterTake}).
 *
 * The partner signing pin: a rotation that replaces nothing stores its
 * `partnerSigningFingerprint` where the document signs in certificate mode
 * and holds no pin, and a document that signs nothing stores none, as a saved
 * unsigned run does. A rotation naming `replacesPartnerSigningFingerprint`,
 * which must be the document's pin, stores its `partnerSigningFingerprint` in
 * the pin's place; naming it without a `partnerSigningFingerprint` is
 * refused, so no take removes a pin. The rest of the document, including an sftp
 * connection and its host-key pin, a webrtc connection's allowed relays and
 * the record's own relays, the SFTP relay, the label, the schedule and the
 * max-age policy are kept as stored; nothing else of the invitation reaches
 * the record. The input record is not mutated.
 *
 * @throws {Error} if the record does not take a partner's re-invite
 *   ({@link takesPartnerInvitationInPlace}), the rotation names a webrtc
 *   endpoint on sftp or none on webrtc, states a partner signing fingerprint
 *   other than the one the record holds without naming that one as replaced,
 *   names as replaced a fingerprint the record does not hold, or names one as
 *   replaced without stating a fingerprint to replace it.
 * @throws {ZodError} if the result is invalid (a malformed secret,
 *   fingerprint or endpoint).
 */
export function applyManagedExchangeAcceptedReinvite(
  record: RunnableManagedExchangeRecord,
  rotation: ManagedExchangeAcceptedReinviteRotation,
  retired: RetiredSecret,
): RunnableManagedExchangeRecord {
  if (!takesPartnerInvitationInPlace(record))
    throw new Error(
      "only an acceptor-side exchange that runs here takes its partner's " +
        "fresh invitation in place",
    );
  const connection = connectionAfterTake(
    record.exchangeFile.connection,
    rotation.webrtcEndpoint,
  );
  const { signing } = record.exchangeFile;
  const stated = rotation.partnerSigningFingerprint;
  const replaced = rotation.replacesPartnerSigningFingerprint;
  const held = signing?.partnerFingerprint;
  if (replaced !== undefined && replaced !== held)
    throw new Error(
      "this exchange no longer holds the partner signing fingerprint the " +
        "invitation was confirmed against",
    );
  if (replaced !== undefined && stated === undefined)
    throw new Error(
      "an invitation naming no partner signing fingerprint cannot replace " +
        "the one this exchange holds",
    );
  if (
    replaced === undefined &&
    stated !== undefined &&
    held !== undefined &&
    stated !== held
  )
    throw new Error(
      "this exchange holds another partner signing fingerprint, which " +
        "taking an invitation replaces only once the change is confirmed",
    );
  const next: ManagedExchangeRecord = {
    ...record,
    exchangeFile: { ...record.exchangeFile, connection },
  };
  if (
    stated !== undefined &&
    stated !== signing?.partnerFingerprint &&
    signing !== undefined &&
    storesPartnerPin(signing)
  )
    next.exchangeFile = {
      ...next.exchangeFile,
      signing: { ...signing, partnerFingerprint: stated },
    };
  return withFreshSetupSecret(next, record, rotation, retired);
}

/**
 * `next` holding `rotation`'s fresh setup secret and bound, with the fields
 * a fresh setup secret ends reset: the retired secret's history entry is
 * added, and the previous secret, `lastRun`, the rotation-in-flight marker
 * and the standing condition are dropped. `record` is the record as read.
 */
function withFreshSetupSecret(
  next: ManagedExchangeRecord,
  record: RunnableManagedExchangeRecord,
  rotation: ManagedExchangeRotation,
  retired: RetiredSecret,
): RunnableManagedExchangeRecord {
  next.sharedSecret = rotation.sharedSecret;
  setOrDelete(next, "expires", rotation.expires);
  setRotationHistory(next, rotationHistoryAfterRetiring(record, retired));
  setPreviousSecret(next, undefined);
  delete next.lastRun;
  delete next.rotationInFlightSince;
  setPendingRelayRegistration(
    next,
    pendingRelayRegistrationAfterRotation(record, rotation),
  );
  next.standingCondition = NO_STANDING_CONDITION;
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}
