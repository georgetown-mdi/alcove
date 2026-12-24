/**
 * The changes relay registration makes to a saved exchange record: the
 * registrar it registers at and the pending registration.
 */

import {
  parseManagedExchangeRecord,
  runnableManagedExchangeOrRefuse,
} from "./managedExchangeRecord";

import type {
  ManagedExchangeRecord,
  ManagedRelayRegistrationPendingReason,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type { RelayRegistrar } from "@alcove/connection-settings/connection";

/** A record's pending relay registration: the marker and its reason. */
export interface PendingRelayRegistration {
  since: string;
  reason?: ManagedRelayRegistrationPendingReason;
}

export function setPendingRelayRegistration(
  next: ManagedExchangeRecord,
  pending: PendingRelayRegistration | undefined,
): void {
  delete next.relayRegistrationPendingSince;
  delete next.relayRegistrationPendingReason;
  if (pending === undefined) return;
  next.relayRegistrationPendingSince = pending.since;
  if (pending.reason !== undefined)
    next.relayRegistrationPendingReason = pending.reason;
}

/**
 * Raised when an enrollment's confirmation is laid over a record whose secret
 * moved while the registrar was being asked: the key it confirmed is not the
 * one the record now holds, so nothing is stored.
 */
export class ManagedRelayRegistrarStaleError extends Error {
  constructor() {
    super(
      "the exchange ran while the relay registrar was being asked, so the key " +
        "it confirmed is no longer this exchange's; enroll it again",
    );
    this.name = "ManagedRelayRegistrarStaleError";
  }
}

/**
 * Set the relay registrar a record registers at, once the registrar has
 * confirmed it holds the relay key derived from `confirmedSecret`, and drop
 * any pending registration with it; or, with `registrar` undefined, stop
 * registering, dropping the pending registration too, since nothing would
 * retry it. The input record is not mutated.
 *
 * @throws {ManagedRelayRegistrarStaleError} if `confirmedSecret` is not the
 *   secret the record holds.
 * @throws {ZodError} if the result is not a valid record.
 */
export function applyManagedExchangeRelayRegistrar(
  record: RunnableManagedExchangeRecord,
  registrar: RelayRegistrar | undefined,
  confirmedSecret?: string,
): RunnableManagedExchangeRecord {
  const next: ManagedExchangeRecord = { ...record };
  setPendingRelayRegistration(next, undefined);
  if (registrar === undefined) delete next.relayRegistrar;
  else {
    if (confirmedSecret !== record.sharedSecret)
      throw new ManagedRelayRegistrarStaleError();
    next.relayRegistrar = registrar;
  }
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}

/**
 * Drop the pending relay key registration once the registrar confirmed it
 * holds the key derived from `confirmedSecret`. A record holding another
 * secret, or no pending registration, comes back unchanged, the same object.
 *
 * @throws {ZodError} if the result is not a valid record.
 */
export function applyManagedExchangeRelayRegistrationConfirmed(
  record: RunnableManagedExchangeRecord,
  confirmedSecret: string,
): RunnableManagedExchangeRecord {
  if (
    record.sharedSecret !== confirmedSecret ||
    record.relayRegistrationPendingSince === undefined
  )
    return record;
  const next: ManagedExchangeRecord = { ...record };
  setPendingRelayRegistration(next, undefined);
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}
