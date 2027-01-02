/**
 * The changes a secret rotation makes to a saved exchange record: the rotation
 * write, the rotation history, the previous secret, and the rotation-in-flight
 * marker.
 */

import { InternalConsistencyError } from "@alcove/errors/errors";
import { offerablePrevious } from "@alcove/session/auth";
import { pruneRotationHistory } from "@alcove/session/rotationHistory";

import {
  parseManagedExchangeRecord,
  parseStoredInstant,
  runnableManagedExchangeOrRefuse,
  setOrDelete,
} from "./managedExchangeRecord";
import { setPendingRelayRegistration } from "./managedRecordRelayRegistration";

import type {
  ManagedExchangeRecord,
  ManagedRelayRegistrationPendingReason,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type { PendingRelayRegistration } from "./managedRecordRelayRegistration";
import type { RotationHistoryEntry } from "@alcove/session/rotationHistory";

/** The secret a rotation write retires: its history verifier, which the
 * caller derives before the write's transaction opens, and the instant the
 * history is pruned at. Its `expires` is the stored record's own. */
export interface RetiredSecret {
  /** {@link deriveHistoryVerifier} of the secret the write replaces. */
  verifier: string;
  /** The instant of the write, UTC milliseconds. */
  at: number;
}

/**
 * The rotation history after `record` retires its current secret: the
 * secret's entry, with its `expires`, at the head of the stored history, then
 * pruned by {@link pruneRotationHistory} at the write's instant
 * (docs/spec/MANAGED_EXCHANGE_RECORD.md, the `rotationHistory` row).
 *
 * With `retiresSharedSecret` false the write adds no entry and only prunes: a
 * key exchange completed under the previous secret, whose entry the run that
 * retired it added, and the partner saved the current secret it replaces only
 * where removing the previous one had failed.
 */
export function rotationHistoryAfterRetiring(
  record: RunnableManagedExchangeRecord,
  retired: RetiredSecret,
  retiresSharedSecret = true,
): Array<RotationHistoryEntry> {
  return pruneRotationHistory(
    [
      ...(retiresSharedSecret
        ? [
            {
              verifier: retired.verifier,
              ...(record.expires !== undefined
                ? { expires: record.expires }
                : {}),
            },
          ]
        : []),
      ...(record.rotationHistory ?? []),
    ],
    retired.at,
    parseStoredInstant,
  );
}

/** Set `next`'s rotation history, omitting an empty one. */
function setRotationHistory(
  next: ManagedExchangeRecord,
  history: ReadonlyArray<RotationHistoryEntry>,
): void {
  if (history.length === 0) delete next.rotationHistory;
  else next.rotationHistory = history;
}

/** Set `next`'s previous secret and its `expires`, removing both where
 * `previous` is absent. */
function setPreviousSecret(
  next: ManagedExchangeRecord,
  previous: ManagedExchangeRunRotation["previous"],
): void {
  delete next.previousSharedSecret;
  delete next.previousExpires;
  if (previous === undefined) return;
  next.previousSharedSecret = previous.sharedSecret;
  if (previous.expires !== undefined) next.previousExpires = previous.expires;
}

/**
 * Remove a record's previous secret, producing a validated new record, once
 * the partner's first frame after the terms exchange shows it saved the next
 * secret too. Only the previous secret and its `expires` change; the input
 * record is not mutated.
 *
 * @throws {ZodError} if the result is not a valid record.
 */
export function applyManagedExchangePreviousSecretDropped(
  record: RunnableManagedExchangeRecord,
): RunnableManagedExchangeRecord {
  if (record.previousSharedSecret === undefined) return record;
  const next: ManagedExchangeRecord = { ...record };
  setPreviousSecret(next, undefined);
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}

/** The rotation fields a successful run advances on the stored record: the
 * rotated secret always, the `expires` bound restamped from the max-age policy
 * (a string to set it, `null` to clear any standing bound), and the pending
 * relay registration. The only fields {@link applyManagedExchangeRotation}
 * touches, so a rotation write cannot hold a stale secret or a stale document
 * -- the persist-before-success write is structurally incapable of it (see
 * docs/spec/MANAGED_EXCHANGE_CUSTODY.md, "Persist-before-success ordering"). */
export interface ManagedExchangeRotation {
  /** The rotated shared secret (base64url) to persist as the current secret. */
  sharedSecret: string;
  /** The restamped bound to set, or `null` to clear any standing bound. */
  expires: string | null;
  /** The pending relay registration to store: the instant of the rotation,
   * on a record that names a relay registrar. Absent, the record keeps the
   * pending registration it held
   * ({@link pendingRelayRegistrationAfterRotation}). */
  relayRegistrationPendingSince?: string;
  /** Why the pending registration cannot be confirmed by a run, stored with
   * {@link relayRegistrationPendingSince}: a re-invite's. */
  relayRegistrationPendingReason?: ManagedRelayRegistrationPendingReason;
}

/** A run's rotation: the {@link ManagedExchangeRotation} fields plus what the
 * run's key exchange decides about the previous secret
 * ({@link runRotationPrevious}). */
export interface ManagedExchangeRunRotation extends ManagedExchangeRotation {
  /** The secret the key exchange used and its own `expires`, which the
   * initiator's store keeps as the previous secret. Absent, the write keeps
   * none: the responder's store. */
  previous?: { sharedSecret: string; expires?: string };
  /** The key exchange completed under the record's previous secret, so the
   * history gains no entry for the current secret the write replaces
   * ({@link rotationHistoryAfterRetiring}). */
  usedPrevious?: true;
}

/** A run's rotation, or what derives it from the record it is applied to: the
 * run's own, whose `expires` follows the age limit that record holds. */
export type ManagedExchangeRunRotationSource =
  | ManagedExchangeRunRotation
  | ((stored: RunnableManagedExchangeRecord) => ManagedExchangeRunRotation);

/**
 * What a run's rotation write stores about the previous secret, given the
 * record it is applied to and which of its secrets this side's key exchange
 * used: on the initiator, the secret used and its own `expires` as the previous
 * secret; on the responder, none (docs/spec/SHARED_SECRET_ROTATION.md,
 * "The previous secret").
 *
 * @throws {InternalConsistencyError} if the key exchange used a previous
 *   secret the record does not hold.
 */
export function runRotationPrevious(
  record: RunnableManagedExchangeRecord,
  role: "initiator" | "responder",
  localSecretUsed: "current" | "previous",
): Pick<ManagedExchangeRunRotation, "previous" | "usedPrevious"> {
  const usedPrevious = localSecretUsed === "previous";
  const previousSecret = record.previousSharedSecret;
  if (usedPrevious && previousSecret === undefined)
    throw new InternalConsistencyError(
      "the key exchange used a previous secret the record does not hold",
    );
  const used =
    usedPrevious && previousSecret !== undefined
      ? { secret: previousSecret, expires: record.previousExpires }
      : { secret: record.sharedSecret, expires: record.expires };
  return {
    ...(role === "initiator" && {
      previous: {
        sharedSecret: used.secret,
        ...(used.expires !== undefined ? { expires: used.expires } : {}),
      },
    }),
    ...(usedPrevious && { usedPrevious: true as const }),
  };
}

/**
 * The pending relay registration a rotation write leaves: the one the
 * rotation states, else the one the record held, since a rotation confirms
 * nothing -- on a record naming no registrar only an enrollment does. A
 * reason the record held is kept with the marker, since no rotation recovers
 * the key the registrar holds.
 */
function pendingRelayRegistrationAfterRotation(
  record: RunnableManagedExchangeRecord,
  rotation: ManagedExchangeRotation,
): PendingRelayRegistration | undefined {
  const since =
    rotation.relayRegistrationPendingSince ??
    record.relayRegistrationPendingSince;
  if (since === undefined) return undefined;
  const reason =
    rotation.relayRegistrationPendingReason ??
    record.relayRegistrationPendingReason;
  return reason === undefined ? { since } : { since, reason };
}

/**
 * A copy of `record` holding `rotation`'s secret and bound, with the retired
 * secret's history entry added where `retiresSharedSecret`
 * ({@link rotationHistoryAfterRetiring}), `previous` as the previous secret,
 * the pending relay registration the rotation leaves, and no
 * rotation-in-flight marker. The caller validates it.
 */
export function withRotatedSecret(
  record: RunnableManagedExchangeRecord,
  rotation: ManagedExchangeRotation,
  retired: RetiredSecret,
  retiresSharedSecret: boolean,
  previous: ManagedExchangeRunRotation["previous"],
): ManagedExchangeRecord {
  const next: ManagedExchangeRecord = {
    ...record,
    sharedSecret: rotation.sharedSecret,
  };
  setOrDelete(next, "expires", rotation.expires);
  setRotationHistory(
    next,
    rotationHistoryAfterRetiring(record, retired, retiresSharedSecret),
  );
  setPreviousSecret(next, previous);
  delete next.rotationInFlightSince;
  setPendingRelayRegistration(
    next,
    pendingRelayRegistrationAfterRotation(record, rotation),
  );
  return next;
}

/**
 * Apply a rotation to a record, producing a validated new record with only the
 * rotated secret, the `expires` bound, the rotation history, the previous
 * secret, and the pending relay registration changed and the
 * rotation-in-flight marker removed in the same write -- the document, the
 * label, the schedule, the handle, and the run bookkeeping remain untouched. A
 * string `expires` sets the bound; `null` clears it (a policy dropped between
 * runs must not leave a stale bound armed). The history takes the `retired`
 * secret's entry unless the key exchange used the previous secret
 * ({@link rotationHistoryAfterRetiring}). The previous secret becomes the one
 * the rotation states, and none where it states none. The result is
 * re-validated through the schema, so a malformed rotated secret is rejected
 * here. The input record is not mutated.
 *
 * @throws {ZodError} if the rotated record is invalid (a malformed secret).
 */
export function applyManagedExchangeRotation(
  record: RunnableManagedExchangeRecord,
  rotation: ManagedExchangeRunRotation,
  retired: RetiredSecret,
): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(
    parseManagedExchangeRecord(
      withRotatedSecret(
        record,
        rotation,
        retired,
        rotation.usedPrevious !== true,
        rotation.previous,
      ),
    ),
  );
}

/**
 * Mark a record's rotation as in flight at `since`, producing a validated new
 * record: the key exchange is about to start and may rotate the secret before
 * this device saves the result. A marker already present is kept with its
 * first instant, since the rotation it records has not completed since. Only
 * the marker changes; the input record is not mutated.
 *
 * @throws {ZodError} if the result is not a valid record.
 */
export function applyManagedExchangeRotationInFlight(
  record: RunnableManagedExchangeRecord,
  since: string,
): RunnableManagedExchangeRecord {
  if (record.rotationInFlightSince !== undefined) return record;
  return runnableManagedExchangeOrRefuse(
    parseManagedExchangeRecord({ ...record, rotationInFlightSince: since }),
  );
}

/**
 * Remove a record's rotation-in-flight marker, producing a validated new
 * record, for a responder run whose key exchange completed and which ended
 * at the terms exchange with neither side able to have stored the next
 * secret. Only the marker changes; the input record is not mutated.
 *
 * @throws {ZodError} if the result is not a valid record.
 */
export function applyManagedExchangeRotationInFlightCleared(
  record: RunnableManagedExchangeRecord,
): RunnableManagedExchangeRecord {
  if (record.rotationInFlightSince === undefined) return record;
  const next: ManagedExchangeRecord = { ...record };
  delete next.rotationInFlightSince;
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}

/**
 * The previous secret a run of `record` would offer at `now`: the record's,
 * where @alcove/session's `offerablePrevious` offers it. Over WebRTC only the acceptor
 * can be ahead, so an inviter's record offers none; over SFTP the shared
 * directory assigns the roles, so either side's does. `undefined` on a record
 * holding none or no current secret, and once it has expired.
 */
export function offeredManagedPreviousSecret(
  record: Pick<
    ManagedExchangeRecord,
    | "side"
    | "sharedSecret"
    | "previousSharedSecret"
    | "previousExpires"
    | "exchangeFile"
  >,
  now: number,
): string | undefined {
  const previous = record.previousSharedSecret;
  if (previous === undefined || record.sharedSecret === undefined)
    return undefined;
  const { channel } = record.exchangeFile.connection;
  if (
    channel !== "sftp" &&
    !(channel === "webrtc" && record.side === "acceptor")
  )
    return undefined;
  return offerablePrevious(
    {
      sharedSecret: previous,
      ...(record.previousExpires !== undefined && {
        expires: record.previousExpires,
      }),
    },
    record.sharedSecret,
    now,
  )?.sharedSecret;
}
