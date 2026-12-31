/**
 * The changes to a saved exchange record's schedule bookkeeping: the scheduled
 * runner's at the end of a window, and that of a write lifting what held the
 * runs.
 */

import {
  parseManagedExchangeRecord,
  parseStoredInstant,
} from "./managedExchangeRecord";
import {
  withRecordedRun,
  withRunStandingCondition,
} from "./managedRecordLastRun";
import { catchUpManagedSchedule } from "./managedSchedule";
import { managedScheduledRunHold } from "./managedRunHold";

import type {
  ManagedDefaultRelayRefusalField,
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  ManagedHeldAppUpdateField,
  ManagedStandingCondition,
} from "./managedExchangeRecord";

/** Whether two stored instants denote the same moment, compared as parsed
 * instants since the schema admits fractional seconds of any length.
 * A string {@link parseStoredInstant} cannot read parses to `NaN`, which never
 * equals itself, so it matches nothing -- holding a conditioned write off a plan
 * it cannot read. */
function sameStoredInstant(left: string, right: string): boolean {
  return parseStoredInstant(left) === parseStoredInstant(right);
}

/** The schedule bookkeeping one closed window produces, written as a unit: the
 * advanced schedule and, when the window earned one, the run entry that goes with
 * it. `nextWindow`, `consecutiveMisses`, and `lastRun` describe a single window's
 * disposition, so a reader must never see a count advanced past a window whose
 * planned attempt has not moved, or the reverse. */
export interface ManagedExchangeScheduleAdvance {
  /** The schedule with `nextWindow` and `consecutiveMisses` advanced. Its
   * `anchor`, `intervalDays`, and `windowSeconds` are the cadence the advance was
   * computed against, and are matched against the stored record rather than
   * written (see {@link applyManagedExchangeScheduleAdvance}). */
  schedule: ManagedExchangeSchedule;
  /** The `nextWindow` the advance was computed FROM, matched against the stored
   * one exactly as the cadence is: the advance is the successor of that one
   * plan, so it lands only while the record still holds it. */
  fromNextWindow: string;
  /** The `consecutiveMisses` the advance was computed FROM, matched the same
   * way: the count is the escalation's own input, and an operator may clear it
   * on the plan the wake is running, so an advance that counted from the old
   * value must not restore it. */
  fromConsecutiveMisses: number;
  /** The window's run bookkeeping. Omitted when the window produced none -- one
   * the single-writer lock was held through, or one a run already recorded its
   * own outcome for. */
  lastRun?: ManagedExchangeLastRun;
  /** The standing condition the window's run raised, carried here so a window
   * whose run could not write its own stamp still leaves the evidence behind
   * (see {@link ./managedScheduleRunner.ts}). Omitted when the window raised
   * none. */
  standingCondition?: ManagedStandingCondition;
  /** Whether the window's first attempt started on older code a hold kept in
   * place. Omitted when the window made no attempt, which leaves the stored
   * value as it is. Not held to {@link evidenceSharedSecret}: it is about this
   * page's code, not the secret. */
  heldAppUpdate?: ManagedHeldAppUpdateField;
  /** Why the window's latest attempt to enroll at the default relay failed,
   * or none. Omitted when the window made no attempt, as
   * {@link heldAppUpdate} is, and not held to {@link evidenceSharedSecret}:
   * it is about the relay, not the secret. */
  defaultRelayRefusal?: ManagedDefaultRelayRefusalField;
  /** The secret the record held when {@link lastRun} and
   * {@link standingCondition} were read: the one the window's last attempt
   * last stored, or the one the wake read where no attempt reported one. Both land only while the stored record
   * still holds it, so a re-invite landing during the window keeps what it
   * wrote and the advance moves the plan alone. */
  evidenceSharedSecret: string | undefined;
}

/** A validated copy of `record` with a scheduled window's bookkeeping applied,
 * unchanged where it stores another plan than `advance` starts from: the
 * conditions of docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, "Catch-up on wake", and
 * MANAGED_EXCHANGE_RUNS.md, "Recording a run outcome". */
export function applyManagedExchangeScheduleAdvance(
  record: ManagedExchangeRecord,
  advance: ManagedExchangeScheduleAdvance,
  nowMs: number = Date.now(),
): ManagedExchangeRecord {
  const stored = record.schedule;
  if (
    stored === undefined ||
    !sameStoredInstant(stored.anchor, advance.schedule.anchor) ||
    stored.intervalDays !== advance.schedule.intervalDays ||
    stored.windowSeconds !== advance.schedule.windowSeconds ||
    !sameStoredInstant(stored.nextWindow, advance.fromNextWindow) ||
    stored.consecutiveMisses !== advance.fromConsecutiveMisses
  )
    return parseManagedExchangeRecord(record);
  const evidenceStands = record.sharedSecret === advance.evidenceSharedSecret;
  const advanced: ManagedExchangeRecord = {
    ...(evidenceStands
      ? withRunStandingCondition(
          record,
          advance.standingCondition,
          advance.lastRun,
          nowMs,
        )
      : record),
    schedule: advance.schedule,
    ...(advance.heldAppUpdate !== undefined
      ? { heldAppUpdate: advance.heldAppUpdate }
      : {}),
    ...(advance.defaultRelayRefusal !== undefined
      ? { defaultRelayRefusal: advance.defaultRelayRefusal }
      : {}),
  };
  const storedAtMs =
    record.lastRun === undefined
      ? Number.NaN
      : parseStoredInstant(record.lastRun.at);
  if (
    evidenceStands &&
    advance.lastRun !== undefined &&
    !(
      storedAtMs > parseStoredInstant(advance.lastRun.at) && storedAtMs <= nowMs
    )
  )
    return parseManagedExchangeRecord(
      withRecordedRun(advanced, advance.lastRun),
    );
  return parseManagedExchangeRecord(advanced);
}

/**
 * `after`, the record a write is about to store over `before`, with every
 * window that closed by `nowMs` passed as `"unattempted"` where the write lifts
 * what held `before`'s scheduled runs ({@link managedScheduledRunHold}): no
 * miss, and no `lastRun`. A hold is read from the stored values and never
 * stored, so once it is gone a later look at the schedule could not tell these
 * windows from ones this app slept through
 * (docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, "Catch-up on wake").
 *
 * `after` is returned as it is where the write lifts no hold, or where the
 * schedule's instants admit no walk, which must not keep the correction from
 * being stored.
 */
export function withHeldWindowsPassed<TRecord extends ManagedExchangeRecord>(
  before: ManagedExchangeRecord,
  after: TRecord,
  nowMs: number = Date.now(),
): TRecord {
  const { schedule, lastRun } = after;
  if (
    schedule === undefined ||
    managedScheduledRunHold(before) === undefined ||
    managedScheduledRunHold(after) !== undefined
  )
    return after;
  try {
    const caughtUp = catchUpManagedSchedule(
      schedule,
      lastRun,
      nowMs,
      "unattempted",
    );
    return { ...after, schedule: caughtUp.schedule };
  } catch (error) {
    if (error instanceof RangeError) return after;
    throw error;
  }
}
