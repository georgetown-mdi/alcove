/**
 * The run outcomes and the standing condition of a saved exchange record: the
 * writes that record and clear them, and what they say about the secret.
 */

import {
  MANAGED_STANDING_CONDITION_KINDS,
  MAX_RECENT_RUNS,
  NO_STANDING_CONDITION,
  lastRunSchema,
  parseManagedExchangeRecord,
  parseStoredInstant,
} from "./managedExchangeRecord";
import { managedScheduleWindowIndexesAt } from "./managedSchedule";

import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  ManagedStandingCondition,
} from "./managedExchangeRecord";

/** A validated copy of `record` with `lastRun`, the entry of a run that began
 * at `runStartedAtMs`, applied by the rules of
 * docs/spec/MANAGED_EXCHANGE_RUNS.md, "Recording a run outcome". */
export function applyManagedExchangeLastRun(
  record: ManagedExchangeRecord,
  lastRun: ManagedExchangeLastRun,
  runStartedAtMs: number,
  nowMs: number = Date.now(),
): ManagedExchangeRecord {
  const raised = withoutAnsweredRotationInFlight(
    withRunStandingCondition(
      record,
      standingConditionFrom(lastRun),
      lastRun,
      nowMs,
    ),
    lastRun,
  );
  const stored = lastRunNotAfter(record.lastRun, nowMs);
  if (
    stored !== undefined &&
    parseStoredInstant(stored.at) > parseStoredInstant(lastRun.at)
  )
    return parseManagedExchangeRecord(raised);
  if (
    lastRun.outcome !== "succeeded" &&
    stored?.outcome === "succeeded" &&
    parseStoredInstant(stored.at) >= runStartedAtMs
  )
    return parseManagedExchangeRecord(raised);
  return parseManagedExchangeRecord(withRecordedRun(raised, lastRun));
}

/** `record` with `lastRun` set to `entry` and `entry` put at the head of
 * `recentRuns`, cut to the bound by {@link boundedRecentRuns}. A record
 * without `recentRuns` starts the list from the `lastRun` it holds. An earlier
 * entry the schema refuses is left out rather than failing the write:
 * `lastRun` is the bookkeeping. The input record is not mutated. */
export function withRecordedRun(
  record: ManagedExchangeRecord,
  entry: ManagedExchangeLastRun,
): ManagedExchangeRecord {
  const earlier = recentRunsOf(record).filter(
    (run) => lastRunSchema.safeParse(run).success,
  );
  return {
    ...record,
    lastRun: entry,
    recentRuns: boundedRecentRuns([entry, ...earlier], record.schedule),
  };
}

/** The run outcomes the exchange's page lists, newest first: the record's
 * `recentRuns`, or where that field is absent, the one `lastRun` it holds. */
export function recentRunsOf(
  record: Pick<ManagedExchangeRecord, "lastRun" | "recentRuns">,
): ReadonlyArray<ManagedExchangeLastRun> {
  if (record.recentRuns !== undefined) return record.recentRuns;
  return record.lastRun !== undefined ? [record.lastRun] : [];
}

/** The newest of `runs`, newest first, that sent this party's records and got
 * partner data it could not use, or `undefined` where a run listed after it
 * succeeded. Read in list order rather than by stamp, so a stamp from a clock
 * since corrected cannot outlast the success that answers it. */
function unusablePartnerDataRunIn(
  runs: ReadonlyArray<ManagedExchangeLastRun>,
): ManagedExchangeLastRun | undefined {
  const latest = runs.find(
    (run) =>
      run.outcome === "succeeded" ||
      run.failureKind === "partner-data-unusable",
  );
  return latest?.outcome === "succeeded" ? undefined : latest;
}

/** The run behind the warning that the partner's data could not be used, which
 * stays until a run succeeds (docs/spec/MANAGED_EXCHANGE_RUNS.md, "More on
 * single kinds"), or `undefined` where there is none. */
export function unusablePartnerDataRun(
  record: Pick<ManagedExchangeRecord, "lastRun" | "recentRuns">,
): ManagedExchangeLastRun | undefined {
  return unusablePartnerDataRunIn(recentRunsOf(record));
}

/** The window of `schedule`, by index, in which `run` waited and no partner
 * arrived, or `undefined` for any other run. The entry a catch-up writes for a
 * window it found elapsed is stamped at that window's close, which is outside
 * it. */
function noShowWindow(
  schedule: ManagedExchangeSchedule,
  run: ManagedExchangeLastRun,
): number | undefined {
  return run.outcome === "missed"
    ? managedScheduleWindowIndexesAt(schedule, run.at).containing
    : undefined;
}

/** What the run history shows of a record's consecutive misses. */
export interface ConsecutiveMissEvidence {
  /** The windows among them in which an attempt found no partner. */
  partnerAbsent: number;
  /** The latest of them in a row that passed while this app was not running. */
  latestNotRunning: number;
  /** Whether this app was not running for any of them. */
  anyNotRunning: boolean;
}

/** Read {@link ConsecutiveMissEvidence} from the runs `record` lists. The
 * windows looked at are the last `consecutiveMisses` before the planned one.
 * Where a window that was not a miss passed among them, or an attempt is no
 * longer listed, `partnerAbsent` is too low, never too high. */
export function consecutiveMissEvidence(
  schedule: ManagedExchangeSchedule,
  record: Pick<ManagedExchangeRecord, "lastRun" | "recentRuns">,
): ConsecutiveMissEvidence {
  const misses = schedule.consecutiveMisses;
  const planned =
    managedScheduleWindowIndexesAt(schedule, schedule.nextWindow).openedBy ?? 0;
  const first = planned - misses;
  const absent = new Set<number>();
  let anyNotRunning = false;
  let latestOther = first - 1;
  for (const run of recentRunsOf(record)) {
    const index = managedScheduleWindowIndexesAt(schedule, run.at).openedBy;
    if (index === undefined || index < first || index >= planned) continue;
    if (run.appNotRunning === true) {
      anyNotRunning = true;
      continue;
    }
    latestOther = Math.max(latestOther, index);
    const noShow = noShowWindow(schedule, run);
    if (noShow !== undefined) absent.add(noShow);
  }
  return {
    partnerAbsent: absent.size,
    latestNotRunning: anyNotRunning
      ? Math.min(planned - 1 - latestOther, misses - absent.size)
      : 0,
    anyNotRunning,
  };
}

/** `runs`, newest first, less as many as it is over {@link MAX_RECENT_RUNS} of
 * the attempts that found no partner in a window a newer such attempt is listed
 * for, oldest first. A window is attempted every few minutes, so one window's
 * attempts alone could otherwise fill the list. */
function withoutRepeatedNoShows(
  runs: ReadonlyArray<ManagedExchangeLastRun>,
  schedule: ManagedExchangeSchedule | undefined,
): ReadonlyArray<ManagedExchangeLastRun> {
  const surplus = runs.length - MAX_RECENT_RUNS;
  if (schedule === undefined || surplus <= 0) return runs;
  const listed = new Set<number>();
  const repeated = runs.filter((run) => {
    const index = noShowWindow(schedule, run);
    if (index === undefined) return false;
    if (listed.has(index)) return true;
    listed.add(index);
    return false;
  });
  const dropped = new Set(repeated.slice(-surplus));
  return runs.filter((run) => !dropped.has(run));
}

/** `runs`, newest first, cut to {@link MAX_RECENT_RUNS}: repeated no-shows of
 * one window of `schedule` go first ({@link withoutRepeatedNoShows}), then the
 * oldest, except that the run a standing warning is read from
 * ({@link unusablePartnerDataRun}) keeps the last place. */
export function boundedRecentRuns(
  runs: ReadonlyArray<ManagedExchangeLastRun>,
  schedule: ManagedExchangeSchedule | undefined,
): Array<ManagedExchangeLastRun> {
  const kept = withoutRepeatedNoShows(runs, schedule).slice(0, MAX_RECENT_RUNS);
  const warned = unusablePartnerDataRunIn(runs);
  return warned === undefined || kept.includes(warned)
    ? kept
    : [...kept.slice(0, -1), warned];
}

/** Whether a run entry holds a verdict on the secret: a failed save on this
 * device or a failed-closed handshake. */
export function runHoldsSecretVerdict(run: ManagedExchangeLastRun): boolean {
  return run.failureKind === "storage" || run.failureKind === "auth";
}

/** Whether a run the record lists ({@link recentRunsOf}) after `since` holds
 * a verdict on the secret ({@link runHoldsSecretVerdict}). */
function secretVerdictListedSince(
  record: Pick<ManagedExchangeRecord, "lastRun" | "recentRuns">,
  since: string,
): boolean {
  const sinceMs = parseStoredInstant(since);
  return recentRunsOf(record).some(
    (run) => runHoldsSecretVerdict(run) && parseStoredInstant(run.at) > sinceMs,
  );
}

/** Whether a run the record lists ({@link recentRunsOf}) succeeded after
 * `since`, and where `notAfterMs` is given, no later than it. */
export function runSucceededSince(
  record: Pick<ManagedExchangeRecord, "lastRun" | "recentRuns">,
  since: string,
  notAfterMs: number = Number.POSITIVE_INFINITY,
): boolean {
  const sinceMs = parseStoredInstant(since);
  return recentRunsOf(record).some((run) => {
    const atMs = parseStoredInstant(run.at);
    return run.outcome === "succeeded" && atMs > sinceMs && atMs <= notAfterMs;
  });
}

/** Whether the runs the record lists settle a failed save at `since`: one
 * succeeded after it and none after it holds a verdict on the secret
 * ({@link secretVerdictListedSince}), whichever of the two came first. */
export function runSucceededWithNoVerdictSince(
  record: Pick<ManagedExchangeRecord, "lastRun" | "recentRuns">,
  since: string,
): boolean {
  return (
    runSucceededSince(record, since) && !secretVerdictListedSince(record, since)
  );
}

/** The stored entry the `lastRun` write rules compare against: `undefined`
 * where it is stamped later than `nowMs`, so the incoming entry replaces it. */
function lastRunNotAfter(
  stored: ManagedExchangeLastRun | undefined,
  nowMs: number,
): ManagedExchangeLastRun | undefined {
  return stored !== undefined && parseStoredInstant(stored.at) > nowMs
    ? undefined
    : stored;
}

/** Whether `lastRun` records an outcome that supersedes a rotation-in-flight
 * marker set at `since`: a key exchange that reached a verdict at or after the
 * marker -- it succeeded, failed closed, or could not save its rotation -- or
 * a `"terms-change"` refusal, which comes before either side stores and so
 * rotated nothing. A no-show, a dropped connection, or a refusal before
 * connecting says nothing about the secret the partner holds, and leaves the
 * marker standing. */
export function answersRotationInFlight(
  lastRun: ManagedExchangeLastRun,
  since: string,
): boolean {
  if (parseStoredInstant(lastRun.at) < parseStoredInstant(since)) return false;
  return (
    lastRun.outcome === "succeeded" ||
    lastRun.failureKind === "terms-change" ||
    standingConditionFrom(lastRun) !== undefined
  );
}

/** `record` with its rotation-in-flight marker removed where `lastRun`
 * supersedes it ({@link answersRotationInFlight}), removed whether or not the
 * entry itself lands, as the condition it raises is. A marker set after the
 * entry's stamp belongs to a later run and stays. */
function withoutAnsweredRotationInFlight(
  record: ManagedExchangeRecord,
  lastRun: ManagedExchangeLastRun,
): ManagedExchangeRecord {
  const since = record.rotationInFlightSince;
  if (since === undefined || !answersRotationInFlight(lastRun, since))
    return record;
  const next: ManagedExchangeRecord = { ...record };
  delete next.rotationInFlightSince;
  return next;
}

/** The standing condition a `lastRun` entry raises, or `undefined` for an entry
 * that raises none. Read off the entry's own `failureKind`, so the stamp a run
 * writes and the condition it raises cannot disagree about what failed. */
export function standingConditionFrom(
  lastRun: ManagedExchangeLastRun,
): ManagedStandingCondition | undefined {
  const kind = MANAGED_STANDING_CONDITION_KINDS.find(
    (raising) => raising === lastRun.failureKind,
  );
  return kind === undefined ? undefined : { since: lastRun.at, kind };
}

/** The raised condition a record holds, or `undefined` where its
 * `standingCondition` records that none stands. The one place the none form is
 * read, so every surface asks the field the same question. */
export function raisedStandingCondition(
  record: ManagedExchangeRecord,
): ManagedStandingCondition | undefined {
  const condition = record.standingCondition;
  return condition.kind === "none" ? undefined : condition;
}

/** Raise a standing condition on a record, unless one already stands or there is
 * none to raise. First raise wins: the standing condition is the one the operator
 * has yet to answer, and answering it is a single act over everything that stood
 * before it, except where an `auth` raise replaces a failed save's condition
 * ({@link authRaiseReplaces}). The input record is not mutated. */
function withStandingCondition(
  record: ManagedExchangeRecord,
  condition: ManagedStandingCondition | undefined,
): ManagedExchangeRecord {
  if (condition === undefined) return record;
  const standing = raisedStandingCondition(record);
  if (standing !== undefined && !authRaiseReplaces(record, standing, condition))
    return record;
  return { ...record, standingCondition: condition };
}

/** Whether `condition`, an `auth` raise, replaces the `standing` condition: a
 * `partner-storage` one always, since the partner's
 * report is a claim that must not hide the confirmation this device's own
 * failed handshake calls for; a `storage` one where a run the record lists
 * succeeded after it and no later than the handshake, since that success put
 * both sides on one secret and the failed save no longer explains it. */
function authRaiseReplaces(
  record: ManagedExchangeRecord,
  standing: ManagedStandingCondition,
  condition: ManagedStandingCondition,
): boolean {
  if (condition.kind !== "auth") return false;
  if (standing.kind === "partner-storage") return true;
  return (
    standing.kind === "storage" &&
    runSucceededSince(
      record,
      standing.since,
      parseStoredInstant(condition.since),
    )
  );
}

/** Whether a successful run clears the record's standing condition: a failed
 * save on either side (`"storage"` or `"partner-storage"`), where no run the
 * record lists after it holds a verdict on the secret
 * ({@link secretVerdictListedSince}), which first raise wins kept off the
 * record. An `"auth"` condition stays until the operator's act. */
export function standingConditionClearedBySuccess(
  record: ManagedExchangeRecord,
): boolean {
  const standing = raisedStandingCondition(record);
  return (
    (standing?.kind === "storage" || standing?.kind === "partner-storage") &&
    !secretVerdictListedSince(record, standing.since)
  );
}

/** `record` with a standing failed-save condition cleared where a run
 * succeeded after it and the condition is one a success clears
 * ({@link standingConditionClearedBySuccess}): `lastRun` when it is that
 * success, or a success the record already lists, which covers the failed
 * save's entry that arrives after a later success. A listed success stamped
 * later than `nowMs`, the writer's clock, does not count, so a stamp from the
 * future cannot hold off every new report. Both sides saved the next secret
 * in such a run, which answers the failed save. The input record is not
 * mutated. */
function withoutConditionAnsweredBySuccess(
  record: ManagedExchangeRecord,
  lastRun: ManagedExchangeLastRun | undefined,
  nowMs: number,
): ManagedExchangeRecord {
  const standing = raisedStandingCondition(record);
  if (standing === undefined || !standingConditionClearedBySuccess(record))
    return record;
  const succeededSince =
    (lastRun?.outcome === "succeeded" &&
      parseStoredInstant(lastRun.at) > parseStoredInstant(standing.since)) ||
    runSucceededSince(record, standing.since, nowMs);
  return succeededSince
    ? { ...record, standingCondition: NO_STANDING_CONDITION }
    : record;
}

/** `record` after a run's write: `condition` raised
 * ({@link withStandingCondition}), with a failed-save condition a success
 * answers cleared both before and after the raise
 * ({@link withoutConditionAnsweredBySuccess}). The clear before keeps a
 * condition a success already answered from blocking the raise and then
 * being cleared with the raise lost; the clear after removes a raised one a
 * listed success answers, as for an entry arriving after that success. */
export function withRunStandingCondition(
  record: ManagedExchangeRecord,
  condition: ManagedStandingCondition | undefined,
  lastRun: ManagedExchangeLastRun | undefined,
  nowMs: number,
): ManagedExchangeRecord {
  return withoutConditionAnsweredBySuccess(
    withStandingCondition(
      withoutConditionAnsweredBySuccess(record, lastRun, nowMs),
      condition,
    ),
    lastRun,
    nowMs,
  );
}

/** Apply the operator's clear-and-acknowledge to a record, producing a validated
 * new record whose `standingCondition` is back to {@link NO_STANDING_CONDITION}
 * -- the run bookkeeping, the secret, and the document remain untouched. A record
 * holding none is returned unchanged. The input record is not mutated.
 *
 * @throws {ZodError} if the stored record is invalid. */
export function applyManagedExchangeStandingConditionCleared(
  record: ManagedExchangeRecord,
): ManagedExchangeRecord {
  return parseManagedExchangeRecord({
    ...record,
    standingCondition: NO_STANDING_CONDITION,
  });
}
