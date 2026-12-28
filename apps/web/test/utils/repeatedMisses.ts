import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
} from "@psi/managed/managedExchangeRecord";

/** How a window came to be missed: an attempt in it found no partner, or this
 * app was not running. */
export type MissCause = "no-partner" | "not-running";

/** The record fields that consecutive misses leave, one window for each of
 * `causes`, oldest first and ending at the window before `schedule` plans. */
export function repeatedMisses(
  schedule: ManagedExchangeSchedule,
  causes: ReadonlyArray<MissCause>,
): Required<
  Pick<ManagedExchangeRecord, "schedule" | "lastRun" | "recentRuns">
> {
  const plannedMs = Date.parse(schedule.nextWindow);
  const periodMs = schedule.intervalDays * 24 * 60 * 60 * 1000;
  const recentRuns = causes
    .map((cause, index): ManagedExchangeLastRun => {
      const opensAtMs = plannedMs - (causes.length - index) * periodMs;
      return cause === "no-partner"
        ? {
            at: new Date(opensAtMs + 10 * 60 * 1000).toISOString(),
            outcome: "missed",
          }
        : {
            at: new Date(
              opensAtMs + schedule.windowSeconds * 1000,
            ).toISOString(),
            outcome: "missed",
            appNotRunning: true,
          };
    })
    .reverse();
  return {
    schedule: {
      ...schedule,
      anchor: new Date(plannedMs - causes.length * periodMs).toISOString(),
      consecutiveMisses: causes.length,
    },
    lastRun: recentRuns[0],
    recentRuns,
  };
}
