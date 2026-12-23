/**
 * The changes the scheduled runner makes to a saved exchange record at the end
 * of a window.
 */

import {
  parseManagedExchangeRecord,
  parseStoredInstant,
} from "./managedExchangeRecord";
import {
  withRecordedRun,
  withRunStandingCondition,
} from "./managedRecordLastRun";

import type {
  ManagedDefaultRelayRefusalField,
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  ManagedHeldAppUpdateField,
  ManagedStandingCondition,
} from "./managedExchangeRecord";

/** Whether two stored instants denote the same moment, compared as parsed
 * instants for the precision reason {@link applyManagedExchangeLastRun} gives.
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

/** Apply a scheduled window's bookkeeping to a record, producing a validated new
 * record with `schedule` and `lastRun` advanced together and everything else --
 * the document, the secret, the handle -- stays untouched. The input
 * record is not mutated. This is the runner's write; the attended run path
 * records `lastRun` alone and never touches `schedule`.
 *
 * Conditioned on the whole stored plan, which the operator may edit and another
 * wake may advance at any time: the write lands only while the record still
 * holds the cadence the advance was computed against (`anchor`, `intervalDays`,
 * `windowSeconds`) AND still plans the `nextWindow` and holds the
 * `consecutiveMisses` it was computed from. Any other stored schedule leaves the
 * record entirely unchanged; a wake against the stored plan recomputes both.
 *
 * The stored instants are compared as parsed moments rather than strings, for
 * the varying-ISO-precision reason {@link applyManagedExchangeLastRun} states.
 *
 * `lastRun` alone stays monotonic on `at`, the first of the rules
 * {@link applyManagedExchangeLastRun} holds: the schedule advance still applies
 * -- the window did close, whatever landed afterwards -- while a bookkeeping
 * entry staler than the stored one is dropped rather than masking a newer
 * outcome. The entry an advance carries is the catch-up walk's, stamped at an
 * already-closed window, or a skipped window's own, rather than a run in
 * flight, so the monotonic rule is what holds a newer success off it and there
 * is no run start to state.
 * Both stamps are read through {@link parseStoredInstant} rather than
 * `Date.parse`, so a stamp having no UTC designator compares as no run at all,
 * letting the window's own bookkeeping land over it. A stored stamp later than
 * `nowMs` holds nothing off, for the reason {@link applyManagedExchangeLastRun}
 * gives.
 *
 * A standing condition the advance carries is raised under the same plan
 * condition as the rest -- it is this write's second chance at evidence the
 * window's own run may not have persisted, not a guarantee.
 *
 * The `lastRun` and standing condition are also held to
 * `evidenceSharedSecret`: on a record holding another secret, a re-invite's,
 * the schedule advances, since the window was used, and nothing else is
 * written. */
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
