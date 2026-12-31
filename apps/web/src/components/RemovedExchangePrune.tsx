import { useEffect } from "react";

import { getLogger } from "@alcove/untrusted-text/logger";

import { whenDiagnostic } from "@utils/diagnostics";

const log = getLogger("RemovedExchangePrune");

/**
 * Removes, at app start and on every route, what the browser still stores for
 * recurring exchanges that have been removed (`pruneRemovedExchangeEntries`).
 * The store is imported and opened only where its database exists, so a page
 * load in a browser that saved no exchange fetches nothing more and creates no
 * database. A failure removes nothing and the next app start tries again.
 * Renders nothing.
 */
export function RemovedExchangePrune(): null {
  useEffect(() => {
    pruneWhereStored().catch((error: unknown) => {
      whenDiagnostic(() => log.warn("removed exchange prune failed:", error));
    });
  }, []);
  return null;
}

/** The store's `MANAGED_EXCHANGE_DB_NAME`, stated here since importing it would
 * load the store; removedExchangePrune.test.ts removes nothing where the two
 * differ. */
const RECURRING_EXCHANGES_DB_NAME = "alcove-managed-exchanges";

async function pruneWhereStored(): Promise<void> {
  const databases = await globalThis.indexedDB.databases();
  if (!databases.some(({ name }) => name === RECURRING_EXCHANGES_DB_NAME))
    return;
  const { pruneRemovedExchangeEntries } =
    await import("@psi/managed/managedExchangeStore");
  await pruneRemovedExchangeEntries();
}
