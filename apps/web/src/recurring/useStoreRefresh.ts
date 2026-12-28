import { useEffect } from "react";

import { onScheduledRecordChange } from "@psi/managed/managedRecordChanges";

/**
 * Call `refresh` each time the saved exchanges may have changed under a page
 * left open: when this window's scheduled runner writes to the store, and when
 * the window regains focus, which covers a run made in another window. `refresh`
 * must keep its identity between renders.
 */
export function useStoreRefresh(refresh: () => void): void {
  useEffect(() => {
    const stopListening = onScheduledRecordChange(refresh);
    window.addEventListener("focus", refresh);
    return () => {
      stopListening();
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);
}
