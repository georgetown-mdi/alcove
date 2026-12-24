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

import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedStandingCondition,
  ManagedStandingResponse,
} from "./managedExchangeRecord";

/** Apply a `lastRun` bookkeeping entry to a record, producing a validated new
 * record with only `lastRun` changed. The document and the secret remain
 * untouched. Separate from a rotation write so the run outcome is recorded
 * without re-touching the rotated secret. The input record is not mutated.
 *
 * Two write rules drop an entry rather than store it, both comparing parsed
 * instants rather than strings, since the schema admits ISO datetimes of
 * varying fractional precision whose lexicographic order diverges from
 * chronological.
 *
 * Monotonic on `at`: an entry older than the stored one leaves the record
 * unchanged. The run+rotate lock serializes the runs it binds, but a failing
 * run's bookkeeping tail ({@link ./managedRun.ts}) is stamped and written after
 * its lock has released, so an entry stamped behind the stored one could
 * otherwise land after -- and mask -- a newer outcome; this guard makes the
 * stale write a no-op instead.
 *
 * A standing condition the entry raises ({@link standingConditionFrom}) is
 * raised whether or not the entry itself lands: the two rules below choose which
 * of two runs' STAMPS the record keeps, while the condition is not one run's
 * stamp but evidence nobody has answered yet, so the run that met it raises it
 * even where a newer entry keeps the `lastRun` slot. A success after a
 * failed-save condition clears it the same way, whether or not its entry lands
 * ({@link withoutConditionAnsweredBySuccess}).
 *
 * A failure never overwrites a success stamped after its own run began:
 * `runStartedAtMs` is the instant the run producing `lastRun` began, and a
 * non-`"succeeded"` outcome is dropped when the stored entry is a
 * `"succeeded"` one stamped at or after it. The `at` comparison alone does not
 * cover this: a failing run's tail is stamped after its lock has released, so
 * another context can run a whole exchange under the lock and record its
 * success in between, leaving the failure as the newer stamp that would land
 * over it. A success is the unrecoverable entry -- nothing re-derives it once
 * overwritten, and a scheduled window that then folds to a miss counts one that
 * was met -- so a stamp sharing the run's start instant is kept too.
 *
 * Neither rule holds for a stored stamp later than `nowMs`, the writer's clock:
 * a stamp from the future (a clock since corrected, or an imported record)
 * would otherwise drop every outcome until wall time passed it. */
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
 * `recentRuns`, the oldest beyond {@link MAX_RECENT_RUNS} dropped. A record
 * without `recentRuns` starts the list from the `lastRun` it holds. An earlier entry the schema refuses is left out rather than failing
 * the write: `lastRun` is the bookkeeping, and the list only displays it. The
 * input record is not mutated. */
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
    recentRuns: [entry, ...earlier].slice(0, MAX_RECENT_RUNS),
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

/** The compromise response standing on a record, or `undefined` where the
 * operator has answered no gate. A response rides on the condition it answers,
 * so a record holding none holds no response either. */
export function standingCompromiseResponse(
  record: ManagedExchangeRecord,
): ManagedStandingResponse | undefined {
  return raisedStandingCondition(record)?.response;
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

/** Whether `condition`, an `auth` raise, replaces the `standing` condition
 * holding no response: a `partner-storage` one always, since the partner's
 * report is a claim that must not hide the confirmation this device's own
 * failed handshake calls for; a `storage` one where a run the record lists
 * succeeded after it and no later than the handshake, since that success put
 * both sides on one secret and the failed save no longer explains it. */
function authRaiseReplaces(
  record: ManagedExchangeRecord,
  standing: ManagedStandingCondition,
  condition: ManagedStandingCondition,
): boolean {
  if (condition.kind !== "auth" || standing.response !== undefined)
    return false;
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
 * save on either side (`"storage"` or `"partner-storage"`) holding no
 * compromise response, where no run the record lists after it holds a verdict
 * on the secret ({@link secretVerdictListedSince}), which first raise wins
 * kept off the record. An `"auth"` condition stays until the operator's act. */
export function standingConditionClearedBySuccess(
  record: ManagedExchangeRecord,
): boolean {
  const standing = raisedStandingCondition(record);
  return (
    (standing?.kind === "storage" || standing?.kind === "partner-storage") &&
    standing.response === undefined &&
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

/**
 * Apply the operator's compromise response -- "something does not add up" at a
 * failure gate -- to a record, producing a validated new record whose standing
 * condition holds it. The secret, the document, and the run bookkeeping remain
 * untouched, and the input record is not mutated.
 *
 * First answer stands: a record already holding one comes back unchanged, the
 * same object, so a second gate cannot restamp the instant of the first.
 *
 * The answer always has a carrier. Where no condition stands -- the raise write
 * the failure earned never landed -- this write raises one, of the `"auth"` kind
 * at the last run's instant (the failure being answered) or at `at` where the
 * record holds no run either. Without it the answer would have nowhere to live,
 * and the gate would be put again at the next visit.
 *
 * @throws {ZodError} if the stored record is invalid, or `at` is not an ISO 8601
 *   UTC instant.
 */
export function applyManagedExchangeCompromiseResponse(
  record: ManagedExchangeRecord,
  at: string,
): ManagedExchangeRecord {
  const standing = raisedStandingCondition(record);
  if (standing?.response !== undefined) return record;
  const carrier: ManagedStandingCondition = standing ?? {
    since: record.lastRun?.at ?? at,
    kind: "auth",
  };
  return parseManagedExchangeRecord({
    ...record,
    standingCondition: { ...carrier, response: { kind: "compromise", at } },
  });
}
