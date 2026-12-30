import { useCallback, useEffect } from "react";

import {
  clearUnfiledExchangeFlag,
  unfiledExchangeFlagged,
} from "@psi/unfiledDisclosureFlag";
import { readDisclosureAccounting } from "@psi/disclosureAccountingStore";
import { readParkedResults } from "@psi/parkedResultsStore";
import { readUnfiledDisclosures } from "@psi/unfiledDisclosureStore";

import type {
  ManagedStoreReadAction,
  ManagedStoreReads,
} from "./managedSurfaceReadsModel";

/**
 * Read the stores beside the managed record for exchange `id` and report each
 * read through `dispatch`: again each time a read count in `reads` moves, and the
 * accounting and its shortfall again when a run finishes (`finishedAt`) or fails
 * (`failedRun`, the failed run's number), so the entry that run filed, or
 * failed to file, shows without a reload. Every read is made again each time
 * `refreshes` moves, with what is shown left in place until it answers. Each
 * read classifies its own failures, so what lands is a state to render rather
 * than an error to interpret; a read that rejects anyway lands as unavailable,
 * which claims nothing about what is stored, where a rejection would leave its
 * section on a spinner.
 *
 * Returns the call that drops the store's unrecorded-run flag, made by the alert
 * that shows it once it has rendered: the surface shows nothing for a missing,
 * or unloadable exchange, and dropping the flag on the visit instead would
 * destroy the only trace of that run unseen.
 */
export function useManagedSurfaceReads(
  id: string,
  reads: ManagedStoreReads,
  finishedAt: Date | undefined,
  failedRun: number | undefined,
  refreshes: number,
  dispatch: (action: ManagedStoreReadAction) => void,
): { dropUnrecordedRunFlag: () => void } {
  const accountingReads = reads.accounting.reads;
  const parkedResultsReads = reads.parkedResults.reads;

  useEffect(() => {
    let live = true;
    void readDisclosureAccounting(id)
      .then((read) => {
        if (live) dispatch({ type: "accounting-read", read });
      })
      .catch(() => {
        if (live)
          dispatch({ type: "accounting-read", read: { kind: "unavailable" } });
      });
    return () => {
      live = false;
    };
  }, [id, finishedAt, failedRun, accountingReads, refreshes, dispatch]);

  useEffect(() => {
    let live = true;
    if (unfiledExchangeFlagged(id))
      dispatch({ type: "unrecorded-run-flagged", id });
    void readUnfiledDisclosures(id)
      .then((read) => {
        if (live) dispatch({ type: "unfiled-disclosures-read", read });
      })
      .catch(() => {
        if (live)
          dispatch({
            type: "unfiled-disclosures-read",
            read: { kind: "unavailable" },
          });
      });
    return () => {
      live = false;
    };
  }, [id, finishedAt, failedRun, accountingReads, refreshes, dispatch]);

  // The read applies the stated retention, so no released entry lands.
  useEffect(() => {
    let live = true;
    void readParkedResults(id)
      .then((read) => {
        if (live) dispatch({ type: "parked-results-read", read });
      })
      .catch(() => {
        if (live)
          dispatch({
            type: "parked-results-read",
            read: { kind: "unavailable" },
          });
      });
    return () => {
      live = false;
    };
  }, [id, parkedResultsReads, refreshes, dispatch]);

  const dropUnrecordedRunFlag = useCallback(() => {
    void clearUnfiledExchangeFlag(id);
  }, [id]);

  return { dropUnrecordedRunFlag };
}
