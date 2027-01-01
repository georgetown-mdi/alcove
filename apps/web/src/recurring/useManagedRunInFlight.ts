import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import {
  managedExchangeLockHeldHere,
  managedExchangeRunLockHeld,
} from "@psi/managed/managedExchangeLock";
import { managedWindowRunStage } from "@psi/managed/managedWindowRuns";

import {
  MANAGED_RUN_LOCK_READING_INITIAL,
  managedRunLockReadingReducer,
  managedRunLockReadsHeld,
} from "./managedRunLockReading";
import { managedRunHolder, runNotStartedHere } from "./managedRunHolder";

import type { ManagedRunHolder } from "./managedRunHolder";
import type { ManagedWindowRunStage } from "@psi/managed/managedWindowRuns";

/** How often the mounted surface re-reads the record's run lock. Web Locks raises no
 * change event, so the only reading available is a poll; this is short enough that a
 * control the operator is looking at goes gray, and comes back, within a beat of the
 * run starting or ending. */
const RUN_LOCK_POLL_MS = 400;

/** What a surface gating on a run in flight gets: the current reading, the
 * immediate re-read a click takes before acting on it, and the report of an
 * operation the lock refused. */
interface ManagedRunInFlight {
  /** Whether a run of this record is in flight anywhere this browser profile can
   * see. */
  inFlight: boolean;
  /** Whether the record's run lock reads as held, whatever this surface's own run
   * state: false once a finished run here has released it. */
  lockHeld: boolean;
  /** Which run holds the exchange, as the last reading saw it
   * ({@link managedRunHolder}); `undefined` where none does. */
  holder: ManagedRunHolder | undefined;
  /** Which run this surface did not start is going
   * ({@link runNotStartedHere}). */
  otherRun: ManagedRunHolder | undefined;
  /** Where this window's run of the exchange stood at the last reading. */
  windowStage: ManagedWindowRunStage | undefined;
  /** Re-read the record's run lock right now, updating {@link inFlight} and resolving
   * what it read. A click handler takes this rather than trusting the poll, whose
   * last reading can be a beat old. */
  recheckLock: () => Promise<boolean>;
  /** Report that an operation taking the lock found it held. {@link inFlight}
   * reads true until the next poll reading begun after it. */
  lockRefused: () => void;
}

/** What a reading of the lock saw of this window. */
interface WindowReading {
  windowStage: ManagedWindowRunStage | undefined;
  heldHere: boolean;
  readDuringOwnRun: boolean;
}

const NOTHING_READ: WindowReading = {
  windowStage: undefined,
  heldHere: false,
  readDuringOwnRun: false,
};

/** Read the lock of `id` and this window's part in it. A query this browser will
 * not answer reads as free. */
async function readLock(
  id: string,
  runningHere: boolean,
): Promise<{ held: boolean; window: WindowReading }> {
  // The lock may be released between the query and its answer.
  const heldHereBefore = managedExchangeLockHeldHere(id);
  const held = await managedExchangeRunLockHeld(id).catch(() => false);
  return {
    held,
    window: {
      windowStage: managedWindowRunStage(id),
      heldHere: heldHereBefore || managedExchangeLockHeldHere(id),
      readDuringOwnRun: runningHere,
    },
  };
}

/**
 * Whether a run of managed exchange `id` is in flight, in ANY context this browser
 * profile can see: this surface's own run, a second tab's, or the scheduled runtime's.
 *
 * Two signals, because neither covers the other. The record's run+rotate lock
 * ({@link managedExchangeRunLockHeld}) is origin-wide, so it is what sees a run this
 * surface did not start -- but it is a poll rather than an event, and it is released
 * the moment that run ends. `runningHere` is this surface's own run state: instant,
 * and standing for the run's whole life including the tail past the lock's release.
 * Each reading also reads this window's runs ({@link managedWindowRunStage}), which
 * say whether the holder is a run of this window and whether it still waits for its
 * partner.
 *
 * What this gates is presentation. The lock can be taken or released between the poll
 * and the click that follows it, so a re-invite or an enrollment decides its own
 * precondition: it takes this same lock (`ifAvailable`), so a click that slips past
 * this reading is refused there rather than accepted, and reports the refusal through
 * {@link ManagedRunInFlight.lockRefused} so the reason shows in the same words.
 */
export function useManagedRunInFlight(
  id: string,
  runningHere: boolean,
): ManagedRunInFlight {
  const [reading, dispatchReading] = useReducer(
    managedRunLockReadingReducer,
    MANAGED_RUN_LOCK_READING_INITIAL,
  );
  const [windowReading, setWindowReading] = useState(NOTHING_READ);
  const refusals = useRef(0);

  const recheckLock = useCallback(async (): Promise<boolean> => {
    const refusalsBefore = refusals.current;
    // A query this browser will not answer leaves the gate open rather than shut:
    // the reading is advisory either way, since the operation behind the gate takes
    // the lock itself and refuses what this could not see.
    const { held, window: seen } = await readLock(id, runningHere);
    setWindowReading(seen);
    dispatchReading({ type: "read", held, refusalsBefore });
    return held;
  }, [id, runningHere]);

  const lockRefused = useCallback(() => {
    refusals.current += 1;
    dispatchReading({ type: "refused", refusal: refusals.current });
  }, []);

  useEffect(() => {
    let live = true;
    const read = () => {
      const refusalsBefore = refusals.current;
      void readLock(id, runningHere).then(({ held, window: seen }) => {
        if (!live) return;
        setWindowReading(seen);
        dispatchReading({ type: "read", held, refusalsBefore });
      });
    };
    read();
    const poll = window.setInterval(read, RUN_LOCK_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(poll);
    };
  }, [id, runningHere]);

  const lockHeld = managedRunLockReadsHeld(reading);
  const { windowStage } = windowReading;
  return {
    inFlight: runningHere || lockHeld,
    lockHeld,
    holder: managedRunHolder(lockHeld, windowStage, runningHere),
    otherRun: runNotStartedHere({ lockHeld, ...windowReading }, runningHere),
    windowStage,
    recheckLock,
    lockRefused,
  };
}
