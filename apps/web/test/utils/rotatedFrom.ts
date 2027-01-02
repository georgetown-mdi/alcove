import { applyManagedExchangeRotation } from "@psi/managed/managedRecordRotation";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { ManagedExchangeRunRotationSource } from "@psi/managed/managedRecordRotation";

/** The record a rotation write over `stored` leaves, for a test that stubs the
 * store: a rotation given as a function reads `stored`, as the store's
 * transaction has it do. */
export function rotatedFrom(
  stored: ManagedExchangeRecord,
  rotation: ManagedExchangeRunRotationSource,
): RunnableManagedExchangeRecord {
  const existing = runnableManagedExchangeOrRefuse(stored);
  return applyManagedExchangeRotation(
    existing,
    typeof rotation === "function" ? rotation(existing) : rotation,
    { verifier: "A".repeat(43), at: 0 },
  );
}
