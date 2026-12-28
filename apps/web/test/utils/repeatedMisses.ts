import {
  advanceManagedScheduleAfterWindow,
  catchUpManagedSchedule,
  managedScheduleWindow,
} from "@psi/managed/managedSchedule";

import type { ManagedExchangeSchedule } from "@psi/managed/managedExchangeRecord";

/** How a window came to be missed: an attempt in it found no partner, or this
 * app was not running. */
export type MissCause = "no-partner" | "not-running";

/** `schedule` as consecutive misses leave it, one window for each of `causes`,
 * oldest first and ending at the window before the one it plans. */
export function repeatedMisses(
  schedule: ManagedExchangeSchedule,
  causes: ReadonlyArray<MissCause>,
): { schedule: ManagedExchangeSchedule } {
  const periodMs = schedule.intervalDays * 24 * 60 * 60 * 1000;
  const first = new Date(
    Date.parse(schedule.nextWindow) - causes.length * periodMs,
  ).toISOString();
  return {
    schedule: causes.reduce<ManagedExchangeSchedule>(
      (counted, cause, index) => {
        const window = managedScheduleWindow(counted, index);
        return cause === "no-partner"
          ? advanceManagedScheduleAfterWindow(counted, window, "missed")
          : catchUpManagedSchedule(
              counted,
              undefined,
              window.closesAtMs,
              "not-running",
            ).schedule;
      },
      { ...schedule, anchor: first, nextWindow: first },
    ),
  };
}
