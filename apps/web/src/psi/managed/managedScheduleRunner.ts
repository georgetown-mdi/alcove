/**
 * The unattended runner's tick: the pure decision half of running a managed
 * (recurring) exchange at its agreed window, with the clock, the store reads and
 * writes, the delay, and the run itself all injected. It is a HOST over the
 * existing run path, not a second one -- every attempt goes through the same
 * call site the attended surface calls, so the single-writer lock, the input
 * guard, the persist-before-success critical section, and the browser driver
 * are the ones already in place. What this module adds is three things: when a
 * window is due, how the window is occupied, and what the window's disposition
 * writes back.
 *
 * Normative rules (docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, "The schedule object"
 * and "Catch-up on wake"; docs/MANAGED_EXCHANGE.md, "Retry and repeated
 * misses"):
 *
 * - **Catch-up runs before any attempt**, on the ordinary wake and on the first
 *   wake after an import (a restored backup holds a stale `nextWindow`), and its
 *   bookkeeping is persisted before an attempt is made -- an interrupted
 *   attempt must not lose the misses the walk counted.
 * - **The schedule advance is this module's alone.** `nextWindow`,
 *   `consecutiveMisses`, and the window's `lastRun` move together through the
 *   store's one conditioned, atomic write; the attended path writes `lastRun`
 *   and never touches `schedule`.
 * - **Retry is at the next agreed window and nothing sooner.** A window is
 *   occupied by bounded re-attempts while it is open, and a window that closes
 *   with no completed handshake advances to the NEXT window -- never a backoff,
 *   never an off-schedule retry.
 * - **A missing input file does not end the window.** The runner looks for it
 *   until the window closes and makes the next attempt once it is in the
 *   folder.
 * - **An exchange with its schedule off starts nothing.** The schedule is read
 *   off the store before every attempt's connect, so turning it off mid-window
 *   ends the occupancy before the next attempt.
 *
 * Two properties of the loop are not visible from the criteria they serve
 * (docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, "Occupying a due window"):
 *
 * - The window's close is reached through each attempt's peer-WAIT budget,
 *   never through an abort: the abort probe the run path classifies on is the
 *   operator-cancel path ({@link ./managedRun.ts}, `rerunFailureLastRun`), so
 *   clamping the last attempt's wait to what is left of the window lets it end
 *   as the partner no-show it actually is, not a cancellation.
 * - Nothing is re-attempted once the data exchange began: the run's own phase
 *   boundary ({@link ./managedExchangeRun.ts}'s `onDataExchangeStart`) gates the
 *   retry rather than the failure's kind, since a re-attempt after payload flow
 *   could have started would disclose a second time.
 */

import {
  LinkageTermsUnsatisfiableError,
  changedHostKeyOf,
} from "@alcove/errors/errors";
import {
  classifyFailure,
  isTrustBoundaryFailure,
} from "@alcove/connection/failureClass";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import { PartnerSecretNotSavedError } from "../partnerSecretNotSaved";
import { ProviderTurnMintError } from "../transport/providerTurn";
import { blankColumnsStoppedOver } from "../blankColumns";
import { browserSftpSignInFailure } from "../transport/browserSsh/browserSftpSignInRefusal";
import { serverExcessErrorIn } from "../transport/browserSsh/browserSshErrors";

import {
  DEFAULT_PEER_WAIT_TIMEOUT_MS,
  isPartnerNoShow,
} from "../transport/waitForConnection";
import {
  ManagedExchangeHeldError,
  ManagedExchangeNotRunnableError,
} from "./managedExchangeRun";
import { ManagedInputError, isManagedInputMissing } from "./managedInputGuard";
import {
  NO_DEFAULT_RELAY_REFUSAL,
  NO_HELD_APP_UPDATE,
  parseStoredInstant,
} from "./managedExchangeRecord";
import {
  advanceManagedScheduleAfterWindow,
  catchUpManagedSchedule,
} from "./managedSchedule";
import {
  isPartnerChannelNotReliable,
  isSigningCertificateRefusal,
  rerunFailureLastRun,
} from "./managedRun";
import { ManagedExchangeExpiredError } from "./managedExpiry";
import { ManagedExchangeLockUnavailableError } from "./managedExchangeLock";
import { ManagedExchangeSecretChangedError } from "./managedExchangeStore";
import { ManagedRelayRegistrationError } from "./managedRelayRegistration";
import { ManagedRunStoppedError } from "./managedWindowRuns";
import { ManagedSignalingEndpointRefusedError } from "./managedRendezvous";
import { ManagedSigningIdentityMissingError } from "./managedSigningIdentity";
import { RotationPersistError } from "./managedRunRotate";
import { managedWindowReadiness } from "./managedWindowReadiness";
import { recentRunsOf } from "./managedRecordLastRun";

import type {
  ManagedDefaultRelayRefusalField,
  ManagedExchangeLastRun,
  ManagedExchangeReadableRecords,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  ManagedHeldAppUpdateField,
  ManagedStandingCondition,
  ManagedStandingConditionKind,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type {
  ManagedInputLook,
  ManagedInputSource,
} from "./managedInputHandle";
import type {
  ManagedScheduleWindow,
  ManagedScheduleWindowDisposition,
} from "./managedSchedule";
import type { DefaultRelayRefusal } from "../transport/defaultRelayRefusal";
import type { ManagedExchangeRunResult } from "./managedExchangeRun";
import type { ManagedExchangeScheduleAdvance } from "./managedRecordSchedule";
import type { ManagedReadableLocalState } from "./managedLocalStateShape";
import type { WaitingAppUpdateOutcome } from "./managedAppUpdate";

/**
 * The wait one attempt gives the partner's runner to arrive, before the attempt
 * ends as a no-show and the next one starts. It is the same human-timescale
 * budget both one-shot roles wait on, by design: a window-long single wait
 * would put the whole window on one broker registration surviving that long
 * (docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, "Occupying a due window").
 */
export const ATTEMPT_PEER_WAIT_MS = DEFAULT_PEER_WAIT_TIMEOUT_MS;

/**
 * The minimum spacing between two attempts at the same window, measured from
 * one attempt's start to the next. An attempt that spends its whole peer wait
 * has already outlasted this and the next one starts immediately; an attempt
 * that fails at once waits out the remainder, so a failure that reproduces
 * instantly cannot spin the window away.
 */
export const ATTEMPT_RATE_GAP_MS = 60_000;

/**
 * The most attempts one window takes. The window's own close is what ends an
 * ordinary occupancy -- at the peer wait above, a window would have to stay open
 * for the better part of a day to reach this -- so the cap does not cut a
 * realistic window short. It bounds the other case: an attempt failing
 * immediately, paced by {@link ATTEMPT_RATE_GAP_MS}, would otherwise keep the
 * runner in a wide window for its whole width.
 */
export const MAX_WINDOW_ATTEMPTS = 64;

/**
 * The most failed SFTP sign-ins one window makes in a row: a server counts each
 * toward locking the account, so a sign-in the server is not known to have
 * ended is tried once more and no further until one works
 * (docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, "A sign-in that failed").
 */
export const MAX_WINDOW_FAILED_SIGN_INS = 2;

/** One attempt at a due window, as the runner hands it to the injected
 * runAttempt call. The wiring adds what the browser owns (the abort signal,
 * the object-URL boundary) and calls the same driver the attended surface
 * calls. */
export interface ManagedScheduleAttempt {
  /** The record as the store held it just before this attempt. The run path
   * reads it again inside the run+rotate lock and runs that copy. */
  record: RunnableManagedExchangeRecord;
  /** This run's input, always the working folder read UNATTENDED: a scheduled
   * run has no operator to answer a permission prompt, so a non-granted
   * permission must fail benignly rather than block on one (see
   * {@link ./managedInputHandle.ts}, `ensureHandlePermission`). */
  source: ManagedInputSource;
  /** How long this attempt waits for the partner's runner, clamped to what is
   * left of the window so the last attempt ends AT the close rather than past
   * it -- as a no-show, which is what a window nobody arrived in is. */
  peerWaitTimeoutMs: number;
  /** Called at the run's own data-exchange phase boundary. The runner reads it
   * to refuse a re-attempt once payload flow could have started. */
  onDataExchangeStart: () => void;
  /** Called with the secret the run last stored: the one it ran under, then the
   * one its rotation stored. The window's write is conditioned on the last. */
  onStoredSecret: (secret: string) => void;
  /** Called once the run's enrollment at the default relay ends, with the
   * refusal where it failed and `undefined` where it confirmed. The window's
   * write records the latest call's. */
  onDefaultRelayEnrollment: (refusal: DefaultRelayRefusal | undefined) => void;
}

/** The platform boundaries the tick runs on: the clock, the two store reads, the
 * conditioned schedule write, the run, the pacing delay, and the runtime's own
 * stop. Every one is injected, so the tick's decisions are testable without a
 * database, a broker, or a real clock. */
export interface ManagedScheduleTickSeams {
  /** The wake instant, UTC milliseconds. */
  now: () => number;
  /** Every stored managed exchange this build can read, and the stored keys of
   * the entries it cannot. Read per entry rather than strictly, so one entry a
   * schema bound or an app upgrade invalidated costs its own exchange's
   * scheduled runs instead of every exchange's (see
   * {@link ManagedExchangeReadableRecords}). */
  listRecords: () => Promise<ManagedExchangeReadableRecords>;
  /** Read one stored record afresh. Every attempt in a window runs the record
   * this returns, and reads the plan through it before it connects, so a write
   * landing while the window is being
   * occupied is met by the attempt after it rather than only by the next
   * window (see {@link occupyWindow}). A window that would write an earlier
   * attempt's entry again, or that ends still searching for its input file,
   * reads it once more as it ends. A read returning
   * nothing is the record deleted, which ends the occupancy the same way. A read
   * that rejects ends the
   * tick's bookkeeping, leaving the window unaccounted: an attempt whose answer
   * cannot be read does not connect. */
  readRecord: (id: string) => Promise<ManagedExchangeRecord | undefined>;
  /** Each record's local sibling state, read once per tick and per entry for
   * the reason {@link listRecords} is: a record whose sibling entry does not
   * parse is skipped as `"unreadable"`, and no other. */
  listLocalState: () => Promise<ManagedReadableLocalState>;
  /** The store's one conditioned, atomic schedule write. */
  persistAdvance: (
    id: string,
    advance: ManagedExchangeScheduleAdvance,
  ) => Promise<ManagedExchangeRecord>;
  /** Run one attempt to completion, resolving on a completed exchange with the
   * outcome that run stamped, saved or not, and rejecting with the run path's
   * own error otherwise. */
  runAttempt: (
    attempt: ManagedScheduleAttempt,
  ) => Promise<Pick<ManagedExchangeRunResult<unknown>, "lastRun">>;
  /** Look for the input file in the working folder without reading it, while
   * a window waits for a missing one. Never rejects. */
  lookForInput: (
    directory: FileSystemDirectoryHandle,
  ) => Promise<ManagedInputLook>;
  /** Called once in a window, when an attempt finds no input file and the
   * runner starts to look for it until `closesAtMs`. */
  onInputMissing: (id: string, closesAtMs: number) => void;
  /** Pace the next attempt. */
  delay: (ms: number) => Promise<void>;
  /** Wait until the record's run+rotate lock is free of every request queued
   * for it now. Awaited after an attempt a stop ended, so the operation that
   * stopped it, queued for the lock, lands before the next attempt reads the
   * record (see {@link occupyWindow}). */
  awaitLockTurn: (id: string) => Promise<void>;
  /** Whether the runtime hosting this tick is going away. */
  stopped: () => boolean;
  /** Called before a window's first attempt: apply a waiting app update when
   * nothing would be lost. Where the page is reloading onto it, the attempt is
   * not made and the window is left for the reloaded page; where a hold kept
   * it back, the window's write records what held it. */
  applyWaitingAppUpdate: () => Promise<WaitingAppUpdateOutcome>;
}

/** Why a record's tick attempted nothing. */
type ManagedScheduleSkipReason =
  | "unreadable"
  | "no-schedule"
  | "configuration-only"
  | "in-flight"
  | "not-due"
  | "no-working-folder"
  | "setting-held"
  | "plan-moved"
  | "window-closed"
  | "deleted"
  | "stopped"
  | "app-update"
  | "bookkeeping-failed";

/** What one record's tick did, for the runtime's diagnostic line and for the
 * checks. A tick reports rather than throws: one record's unusable schedule or
 * failed store write must not stop the records beside it. */
export interface ManagedScheduleTickEntry {
  /** The record this entry reports on: its `id`, or -- for an entry that did not
   * parse -- the key the store holds it under, the record's own `id` being
   * untrusted once the parse failed. */
  id: string;
  /** Fully-elapsed windows the catch-up walk counted as missed before any
   * attempt. */
  caughtUpMisses: number;
  /** Fully-elapsed windows the catch-up walk passed uncounted because a
   * setting holds the runs, absent where it passed none. */
  heldWindows?: number;
  /** Attempts made inside the due window. */
  attempts: number;
  /** The window's disposition, absent where the wake neither occupied nor
   * skipped a window. It stands alongside a `"bookkeeping-failed"` skip: the
   * window's disposition was determined, and the write that would have recorded
   * it is what failed. */
  disposition?: ManagedScheduleWindowDisposition;
  /** When the run that met the window ended, set where the disposition is
   * `"succeeded"`: that run's own stamp, which the store may not hold. */
  runAt?: string;
  /** Set where the window's success is a run this tick did not make: one by
   * hand, or another app window's. */
  metByAnotherRun?: true;
  /** Why nothing was attempted, absent when a window was occupied and its
   * bookkeeping landed. */
  skipped?: ManagedScheduleSkipReason;
  /** The failure that stopped this record's bookkeeping, when one did. */
  error?: unknown;
}

/**
 * Run one tick over every stored managed exchange: apply catch-up, then occupy
 * the window it lands on if that window is open now.
 *
 * A stored entry the read could not parse is reported as its own `"unreadable"`
 * skip and passed over; every other record still runs
 * (docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, "Catch-up on wake").
 *
 * Records are ticked concurrently. A record whose previous tick is still
 * running is passed over rather than started a second time, since occupying a
 * window can take the width of that window and each record holds its own
 * single-writer lock and rendezvous.
 *
 * `inFlight` is the registry of records a tick is still running for, owned by
 * the CALLER so the guard spans wakes; a call that omits it guards only within
 * itself. The membership read and the entry into it happen in one synchronous
 * step, so two overlapping wakes cannot both dispatch the same record.
 *
 * `unwritten` holds each window a failed SFTP sign-in ended whose write the
 * store did not take, owned by the caller in the same way ({@link
 * writeUnwrittenWindow}).
 *
 * `onSettled` is called with each ticked record's entry as that record's tick
 * ends, where the returned entries wait for the last one. It must not throw.
 */
export async function tickManagedSchedules(
  seams: ManagedScheduleTickSeams,
  inFlight: Set<string> = new Set(),
  onSettled: (entry: ManagedScheduleTickEntry) => void = () => undefined,
  unwritten: ManagedUnwrittenWindows = new Map(),
): Promise<Array<ManagedScheduleTickEntry>> {
  const [{ records, unreadableIds }, localState] = await Promise.all([
    seams.listRecords(),
    seams.listLocalState(),
  ]);
  const unreadable: Array<ManagedScheduleTickEntry> = unreadableIds.map(
    (id) => ({
      id,
      caughtUpMisses: 0,
      attempts: 0,
      skipped: "unreadable" as const,
    }),
  );
  const unreadableLocalState = new Set(localState.unreadableIds);
  const ticked = await Promise.all(
    records.map((record) => {
      // A sibling entry this build cannot parse is one it cannot read the
      // record's local state from, so the record is passed over.
      if (unreadableLocalState.has(record.id))
        return {
          id: record.id,
          caughtUpMisses: 0,
          attempts: 0,
          skipped: "unreadable" as const,
        };
      if (inFlight.has(record.id))
        return {
          id: record.id,
          caughtUpMisses: 0,
          attempts: 0,
          skipped: "in-flight" as const,
        };
      inFlight.add(record.id);
      return tickManagedScheduleRecord(record, seams, unwritten)
        .finally(() => inFlight.delete(record.id))
        .then((entry) => {
          onSettled(entry);
          return entry;
        });
    }),
  );
  return [...unreadable, ...ticked];
}

/** Run one record's tick, reporting rather than throwing (see
 * {@link ManagedScheduleTickEntry}). */
async function tickManagedScheduleRecord(
  record: ManagedExchangeRecord,
  seams: ManagedScheduleTickSeams,
  unwritten: ManagedUnwrittenWindows,
): Promise<ManagedScheduleTickEntry> {
  // Filled in as the tick learns each field rather than rebuilt at every return,
  // so the catch below reports the attempts and disposition that actually
  // happened beside the failed write instead of the zeroes this started as.
  const entry: ManagedScheduleTickEntry = {
    id: record.id,
    caughtUpMisses: 0,
    attempts: 0,
  };
  const schedule = record.schedule;
  const owed = unwritten.get(record.id);
  if (owed !== undefined && !stillOwed(owed, record, seams.now()))
    unwritten.delete(record.id);
  if (schedule === undefined) return { ...entry, skipped: "no-schedule" };
  if (seams.stopped()) return { ...entry, skipped: "stopped" };
  try {
    if (unwritten.has(record.id))
      return await writeUnwrittenWindow(record, entry, seams, unwritten);
    return await occupyDueWindow(record, schedule, entry, seams, unwritten);
  } catch (error) {
    // An unusable stored schedule (the arithmetic's RangeError) and a failed
    // store write land here alike: neither is this window's outcome to record,
    // and a later wake recomputes both from the stored plan.
    return { ...entry, skipped: "bookkeeping-failed", error };
  }
}

/** Apply catch-up, then occupy the window it lands on when that window is open
 * now. */
async function occupyDueWindow(
  record: ManagedExchangeRecord,
  stored: ManagedExchangeSchedule,
  entry: ManagedScheduleTickEntry,
  seams: ManagedScheduleTickSeams,
  unwritten: ManagedUnwrittenWindows,
): Promise<ManagedScheduleTickEntry> {
  const { blocker } = managedWindowReadiness(record);
  const held = blocker === "setting-held";
  // With no folder to read from, this app may have been running and passed the
  // window over, so the miss does not say that it was not.
  const missed = blocker === "no-working-folder" ? "missed" : "not-running";
  const catchUp = catchUpManagedSchedule(
    stored,
    record.lastRun,
    seams.now(),
    held ? "unattempted" : missed,
  );
  entry.caughtUpMisses = catchUp.missedWindows;

  // The catch-up bookkeeping is written BEFORE anything is attempted, so an
  // attempt that never finishes still leaves the elapsed windows counted.
  let planned = catchUp.schedule;
  let claimed = record;
  if (scheduleMoved(stored, catchUp.schedule)) {
    claimed = await seams.persistAdvance(record.id, {
      schedule: catchUp.schedule,
      fromNextWindow: catchUp.fromNextWindow,
      fromConsecutiveMisses: catchUp.fromConsecutiveMisses,
      ...(catchUp.caughtUpLastRun !== undefined
        ? { lastRun: catchUp.caughtUpLastRun }
        : {}),
      evidenceSharedSecret: record.sharedSecret,
    });
    // The write is conditioned on the plan it was computed from: a record some
    // other wake or an operator edit moved first comes back unchanged. An edit
    // in another tab that DROPPED the schedule between this tick's snapshot and
    // this write is the shape that arrives here with no schedule at all.
    if (claimed.schedule === undefined)
      return { ...entry, skipped: "plan-moved" };
    if (held)
      return {
        ...entry,
        skipped: "setting-held",
        ...(catchUp.unattemptedWindows > 0 && {
          heldWindows: catchUp.unattemptedWindows,
        }),
      };
    planned = claimed.schedule;
  }

  const due = catchUp.dueWindow;
  if (due === undefined) return { ...entry, skipped: "not-due" };
  if (parseStoredInstant(planned.nextWindow) !== due.opensAtMs)
    return { ...entry, skipped: "plan-moved" };

  // A blocker leaves the window unaccounted, for the wake that finds it
  // elapsed: a miss, unless a setting holds the runs at that wake.
  const readiness = managedWindowReadiness(claimed);
  if (readiness.blocker !== undefined)
    return { ...entry, skipped: readiness.blocker };

  // Asked before the occupancy, whose first read of the clock and the record
  // then follows a takeover wait rather than preceding it.
  const update = seams.stopped()
    ? undefined
    : await seams.applyWaitingAppUpdate();
  if (update?.kind === "applying") return { ...entry, skipped: "app-update" };
  const heldAppUpdate = heldAppUpdateOf(update, seams.now());
  let defaultRelayRefusal: ManagedDefaultRelayRefusalField =
    NO_DEFAULT_RELAY_REFUSAL;
  const advanceOf = (
    occupancy: WindowOccupancy,
    disposition: ManagedScheduleWindowDisposition,
  ): ManagedExchangeScheduleAdvance => ({
    schedule: advanceManagedScheduleAfterWindow(planned, due, disposition),
    fromNextWindow: planned.nextWindow,
    fromConsecutiveMisses: planned.consecutiveMisses,
    ...(occupancy.standingCondition !== undefined
      ? { standingCondition: occupancy.standingCondition }
      : {}),
    ...(occupancy.lastRun !== undefined ? { lastRun: occupancy.lastRun } : {}),
    ...(occupancy.attempts > 0 ? { heldAppUpdate, defaultRelayRefusal } : {}),
    evidenceSharedSecret: occupancy.evidenceSharedSecret,
  });
  let signInFailure: FailedSignInOccupancy | undefined;
  try {
    const occupancy = await occupyWindow(claimed.id, planned, due, seams, {
      onDefaultRelayEnrollment: (refusal) => {
        defaultRelayRefusal =
          refusal === undefined
            ? NO_DEFAULT_RELAY_REFUSAL
            : {
                kind: "refused",
                at: new Date(seams.now()).toISOString(),
                ...refusal,
              };
      },
      onSignInFailure: (failure) => {
        signInFailure = failure;
      },
    });
    entry.attempts = occupancy.attempts;
    if (occupancy.ended !== undefined)
      return { ...entry, skipped: occupancy.ended };
    if (occupancy.disposition === undefined)
      return {
        ...entry,
        skipped: seams.stopped() ? "stopped" : "window-closed",
      };
    entry.disposition = occupancy.disposition;
    if (occupancy.runAt !== undefined) entry.runAt = occupancy.runAt;
    if (occupancy.metByAnotherRun === true) entry.metByAnotherRun = true;
    if (occupancy.disposition === "succeeded") signInFailure = undefined;

    await seams.persistAdvance(
      record.id,
      advanceOf(occupancy, occupancy.disposition),
    );
  } catch (error) {
    // The occupancy's count of failed sign-ins ends here, so the window does.
    if (signInFailure !== undefined)
      unwritten.set(record.id, {
        planned,
        window: due,
        disposition: signInFailure.disposition,
        advance: advanceOf(signInFailure, signInFailure.disposition),
        runStartedAtMs: signInFailure.runStartedAtMs,
      });
    throw error;
  }
  return { ...entry };
}

/** A window that is over after a failed SFTP sign-in, whose write the store has
 * not taken. */
interface UnwrittenWindow {
  planned: ManagedExchangeSchedule;
  window: ManagedScheduleWindow;
  disposition: ManagedScheduleWindowDisposition;
  /** The window's write, with the last run's entry. */
  advance: ManagedExchangeScheduleAdvance;
  /** When the run behind that entry started. */
  runStartedAtMs: number;
}

/** The {@link UnwrittenWindow} of each record that has one, by record id. */
export type ManagedUnwrittenWindows = Map<string, UnwrittenWindow>;

/** Whether `record` still waits for the write of `owed`: it holds the schedule
 * the window was planned on, and no other run met the window. */
function stillOwed(
  { planned, window }: UnwrittenWindow,
  record: ManagedExchangeRecord,
  nowMs: number,
): boolean {
  return (
    planHoldsWindow(record.schedule, planned, window) &&
    recordedSuccessInWindow(record, window, nowMs) === undefined
  );
}

/** Try the write `unwritten` holds for `record` again, with no attempt, and
 * forget it once it lands. The run's entry goes with it only where the record
 * does not list it, since the run stamps its own. */
async function writeUnwrittenWindow(
  record: ManagedExchangeRecord,
  entry: ManagedScheduleTickEntry,
  seams: ManagedScheduleTickSeams,
  unwritten: ManagedUnwrittenWindows,
): Promise<ManagedScheduleTickEntry> {
  const { disposition, advance, runStartedAtMs } = unwritten.get(record.id)!;
  entry.disposition = disposition;
  const { lastRun, ...withoutRun } = advance;
  const listed = recentRunsOf(record).some(
    ({ failureKind, at }) =>
      failureKind === lastRun?.failureKind &&
      parseStoredInstant(at) >= runStartedAtMs,
  );
  await seams.persistAdvance(record.id, listed ? withoutRun : advance);
  unwritten.delete(record.id);
  return { ...entry };
}

/** What a window that made an attempt records about the app update before
 * it: the holders where one held a waiting update back, else none. A
 * takeover that did not land in time records none, since nothing held it. */
function heldAppUpdateOf(
  update: WaitingAppUpdateOutcome | undefined,
  atMs: number,
): ManagedHeldAppUpdateField {
  if (update?.kind !== "held" || update.holders.length === 0)
    return NO_HELD_APP_UPDATE;
  return {
    kind: "held",
    at: new Date(atMs).toISOString(),
    holders: update.holders,
  };
}

/** What occupying one window produced: how many attempts it took, the window's
 * disposition (absent when the window ended before anything decided it), and the
 * standing condition its attempts raised. */
interface WindowOccupancy {
  attempts: number;
  disposition?: ManagedScheduleWindowDisposition;
  /** When the run that met the window ended, set with `"succeeded"`. */
  runAt?: string;
  /** Set where the window's success is a run this occupancy did not make. */
  metByAnotherRun?: true;
  /** The first standing condition an attempt raised, carried into the window's
   * own write; absent when none did. */
  standingCondition?: ManagedStandingCondition;
  /** The entry of an attempt that ended with no direct connection, where a later
   * attempt's stamp replaced it, stamped as that later attempt ended. */
  lastRun?: ManagedExchangeLastRun;
  /** The secret the last attempt reported it last stored, else the one of the
   * record read before that attempt: the secret the window's `lastRun` and
   * standing condition are about. */
  evidenceSharedSecret?: string;
  /** Set where the per-attempt read ended the occupancy with nothing to record:
   * the record is gone, its plan no longer holds this window, or it can no
   * longer run unattended. The caller writes no bookkeeping for the window: a
   * deleted record has nothing to write onto, and a moved plan would drop the
   * conditioned write anyway. */
  ended?:
    | "deleted"
    | "plan-moved"
    | "configuration-only"
    | "no-working-folder"
    | "setting-held";
}

/** An occupancy as it stands after a failed SFTP sign-in, with the entry of its
 * latest run. */
interface FailedSignInOccupancy extends WindowOccupancy {
  disposition: ManagedScheduleWindowDisposition;
  runStartedAtMs: number;
}

/** A window's wait for its missing input file. */
interface InputSearch {
  /** What the last look found, absent before the first. */
  last?: ManagedInputLook;
}

/**
 * Occupy one open window with bounded re-attempts.
 *
 * Each attempt re-reads the stored record before it connects and runs THAT
 * record -- its secret, working folder, document, and max-age policy -- so an
 * edit or an attended rotation landing mid-window reaches the attempts after
 * it. The same read ends the occupancy:
 *
 * - as `"succeeded"` where another context recorded a success inside this
 *   window, which is how catch-up reads the same record;
 * - with no disposition where the record is gone, its plan no longer holds
 *   this window, or it has lost its secret or its working folder.
 *
 * The caller applies a waiting app update before the occupancy starts ({@link
 * ManagedScheduleTickSeams.applyWaitingAppUpdate}), and a page reloading onto
 * it occupies nothing: the reloaded page's first wake occupies the still-open
 * window on the new code. Once an attempt has started, the window runs to its
 * normal end, since a reload would drop the evidence and pacing its attempts
 * have built up.
 *
 * Each attempt waits for the partner up to {@link ATTEMPT_PEER_WAIT_MS},
 * clamped to what is left of the window; a retryable failure starts another
 * attempt no sooner than {@link ATTEMPT_RATE_GAP_MS} after the last one began,
 * and no later than the window's close, which ends the occupancy anyway.
 * The window's disposition otherwise folds every attempt rather than reading
 * the last one (see {@link foldWindowDisposition}).
 *
 * An attempt a stop ended ({@link ManagedRunStoppedError}) is no verdict on the
 * window: it counts no miss, leaves an otherwise empty window `"unattempted"`,
 * and the next attempt starts once the operation that stopped it has taken
 * and released the lock ({@link ManagedScheduleTickSeams.awaitLockTurn}), so
 * it reads the record that operation wrote, a re-invite's fresh secret
 * included. An attempt refused the lock ({@link
 * ManagedExchangeLockUnavailableError}) is no verdict either: it is paced like
 * any attempt, does not count toward {@link MAX_WINDOW_ATTEMPTS}, and leaves an
 * otherwise empty window `"unattempted"`.
 *
 * An attempt that finds no input file turns the occupancy into a search: the
 * folder is looked in at the attempts' own pace, with no lock taken, no attempt
 * counted, and nothing written, until the file is there and two looks in a row
 * find it unchanged ({@link inputSettled}), which starts an attempt. A runtime
 * started again inside the window goes on with the search the record shows. An
 * occupancy that ends still searching reads the record once more for a success
 * another context recorded, and is `"failed"` without one, whatever the
 * attempts before the search found.
 *
 * A failed SFTP sign-in is tried once more at most ({@link
 * MAX_WINDOW_FAILED_SIGN_INS}), counted from the record's runs in this window
 * as well as from this occupancy, so a runtime started again inside the window
 * goes on with the count. A run known to have signed in starts it again; the
 * occupancy's own only where the occupancy made that run. `onSignInFailure` is
 * told what the window's write would hold after each attempt that leaves the
 * count above zero, and `undefined` once it is back at zero.
 *
 * The first standing condition an attempt raises is carried out with the
 * disposition, for the window's own write to persist. Each attempt's run already
 * stamps it best-effort, so this is a second chance rather than the only one:
 * the case it covers is a store that refused the run's stamp -- the rotation
 * write and the bookkeeping write alike -- and then answered the window's write,
 * which would otherwise advance the plan past a window whose failure left no
 * evidence at all.
 *
 * An attempt that ended with no direct connection leaves its entry to the
 * window where a later attempt of the window ended otherwise and could be
 * retried: the two sides' last attempts rarely end together, so one side often
 * ends on a no-show, whose stamp would hide that a relay is needed. The entry
 * is left out where a later attempt was stopped, or where the record no longer
 * holds the secret and the connection settings that attempt ran with
 * ({@link sameConnectionSetup}).
 */
async function occupyWindow(
  id: string,
  planned: ManagedExchangeSchedule,
  window: ManagedScheduleWindow,
  seams: ManagedScheduleTickSeams,
  {
    onSignInFailure,
    ...attemptSinks
  }: Pick<ManagedScheduleAttempt, "onDefaultRelayEnrollment"> & {
    onSignInFailure: (failure: FailedSignInOccupancy | undefined) => void;
  },
): Promise<WindowOccupancy> {
  let attempts = 0;
  let signInFailed = false;
  let failedSignIns = 0;
  let signedInAtMs = Number.NEGATIVE_INFINITY;
  let partnerWasAbsent = false;
  let contactWasProven = false;
  let disposition: ManagedScheduleWindowDisposition | undefined;
  let standingCondition: ManagedStandingCondition | undefined;
  let evidenceSharedSecret: string | undefined;
  let noDirectConnection:
    | { record: ManagedExchangeRecord; lastRun: ManagedExchangeLastRun }
    | undefined;
  let replacedAtMs: number | undefined;
  let search: InputSearch | undefined;
  let inputMissingTold = false;
  const ended = (decided: ManagedScheduleWindowDisposition) => ({
    attempts,
    disposition: decided,
    ...(standingCondition !== undefined ? { standingCondition } : {}),
    ...(evidenceSharedSecret !== undefined ? { evidenceSharedSecret } : {}),
  });
  const folded = (last: ManagedScheduleWindowDisposition) =>
    ended(foldWindowDisposition(last, partnerWasAbsent, contactWasProven));
  for (;;) {
    // A runtime going away mid-window leaves the window UNRESOLVED: it is still
    // open, and recording a miss for one this runner simply stopped occupying
    // would count a miss the partner may yet have been met in. A later wake
    // decides it from the stored plan.
    if (seams.stopped()) return { attempts };
    const startedAtMs = seams.now();
    const remainingMs = window.closesAtMs - startedAtMs;
    if (remainingMs <= 0 || attempts >= MAX_WINDOW_ATTEMPTS) break;
    // Read off the store before every connect: a schedule turned off while this
    // window is being occupied must stop the attempt after it, not just the
    // next window.
    const stored = await seams.readRecord(id);
    if (stored === undefined) return { attempts, ended: "deleted" };
    if (!planHoldsWindow(stored.schedule, planned, window))
      return { attempts, ended: "plan-moved" };
    const recorded = recordedSuccessInWindow(stored, window, startedAtMs);
    if (recorded !== undefined)
      return {
        attempts,
        disposition: "succeeded",
        runAt: recorded.at,
        metByAnotherRun: true,
      };
    evidenceSharedSecret = stored.sharedSecret;
    const readiness = managedWindowReadiness(stored);
    if (readiness.blocker !== undefined)
      return { attempts, ended: readiness.blocker };
    failedSignIns = Math.max(
      failedSignIns,
      recordedFailedSignIns(stored, window, startedAtMs, signedInAtMs),
    );
    if (failedSignIns >= MAX_WINDOW_FAILED_SIGN_INS) return folded("failed");
    // No disposition yet is this occupancy's first read of the record.
    if (disposition === undefined) {
      if (searchUnderWay(stored, window, startedAtMs)) {
        search = {};
        disposition = "failed";
        inputMissingTold = true;
      }
    }
    if (search !== undefined) {
      const look = await seams.lookForInput(readiness.directory);
      const settled = inputSettled(search.last, look);
      search.last = look;
      if (!settled) {
        await paceFrom(startedAtMs, window, seams);
        continue;
      }
    }
    attempts += 1;
    let dataExchangeStarted = false;
    try {
      const { lastRun } = await seams.runAttempt({
        record: readiness.record,
        source: {
          kind: "folder",
          directory: readiness.directory,
          attendance: "unattended",
        },
        peerWaitTimeoutMs: Math.min(ATTEMPT_PEER_WAIT_MS, remainingMs),
        onDataExchangeStart: () => {
          dataExchangeStarted = true;
        },
        onStoredSecret: (secret) => {
          evidenceSharedSecret = secret;
        },
        ...attemptSinks,
      });
      return { attempts, disposition: "succeeded", runAt: lastRun.at };
    } catch (error) {
      if (error instanceof ManagedRunStoppedError) {
        // A re-invite or relay enrollment that stopped the attempt before it
        // met the partner queued for the lock: the next attempt runs once that
        // lands, over the record it leaves. The suspected-compromise answer, a
        // removal and an edit of the SFTP settings queue nothing; the loop
        // head's read finds the schedule off, the record gone or the edit.
        disposition ??= "unattempted";
        search = undefined;
        // Enrolling again at the stored registrar replaces the relay's key and
        // leaves every setting equal, which sameConnectionSetup cannot see.
        noDirectConnection = undefined;
        replacedAtMs = undefined;
        await seams.awaitLockTurn(id);
        continue;
      }
      // A setting no run can use was stored between this attempt's read and its
      // lock: the occupancy ends as the loop head's read of it ends one.
      if (error instanceof ManagedExchangeHeldError)
        return { attempts: attempts - 1, ended: "setting-held" };
      if (error instanceof ManagedExchangeLockUnavailableError) {
        // Another context's run holds the record, which is not this runner's
        // attempt at the window.
        attempts -= 1;
        disposition ??= "unattempted";
      } else {
        const verdict = managedScheduleWindowVerdict(
          error,
          dataExchangeStarted,
        );
        if (verdict.disposition === "missed") partnerWasAbsent = true;
        if (verdict.provesContact) contactWasProven = true;
        if (verdict.standing !== undefined && standingCondition === undefined)
          standingCondition = {
            since: new Date(seams.now()).toISOString(),
            kind: verdict.standing,
          };
        const endedAtMs = seams.now();
        const stamped = rerunFailureLastRun(
          error,
          endedAtMs,
          false,
          dataExchangeStarted,
        );
        if (verdict.disposition === "missed") {
          signedInAtMs = endedAtMs;
          failedSignIns = 0;
          signInFailed = false;
        } else if (verdict.signIn !== undefined) {
          signInFailed = true;
          if (verdict.signIn === "failed") failedSignIns += 1;
        }
        const settled = verdict.countsNoMiss
          ? ended(verdict.disposition)
          : folded(verdict.disposition);
        onSignInFailure(
          signInFailed
            ? {
                ...settled,
                ...(stamped !== undefined ? { lastRun: stamped } : {}),
                runStartedAtMs: startedAtMs,
              }
            : undefined,
        );
        if (!verdict.retryable || failedSignIns >= MAX_WINDOW_FAILED_SIGN_INS)
          return settled;
        disposition = verdict.disposition;
        search = isManagedInputMissing(error) ? {} : undefined;
        if (search !== undefined && !inputMissingTold) {
          inputMissingTold = true;
          seams.onInputMissing(id, window.closesAtMs);
        }
        if (stamped?.failureKind === "no-direct-connection") {
          noDirectConnection = { record: stored, lastRun: stamped };
          replacedAtMs = undefined;
        } else if (search !== undefined) {
          // The missing file is what a window that closes without it records.
          noDirectConnection = undefined;
          replacedAtMs = undefined;
        } else if (noDirectConnection !== undefined) replacedAtMs = endedAtMs;
      }
    }
    await paceFrom(startedAtMs, window, seams);
  }
  if (search !== undefined) {
    const atClose = await seams.readRecord(id);
    const recorded =
      atClose && recordedSuccessInWindow(atClose, window, seams.now());
    if (recorded !== undefined)
      return {
        attempts,
        disposition: "succeeded",
        runAt: recorded.at,
        metByAnotherRun: true,
      };
    return ended("failed");
  }
  let lastRun: ManagedExchangeLastRun | undefined;
  if (noDirectConnection !== undefined && replacedAtMs !== undefined) {
    const atClose = await seams.readRecord(id);
    if (
      atClose !== undefined &&
      sameConnectionSetup(atClose, noDirectConnection.record)
    )
      lastRun = {
        ...noDirectConnection.lastRun,
        at: new Date(replacedAtMs).toISOString(),
      };
  }
  if (disposition === undefined) return { attempts };
  return {
    ...folded(disposition),
    ...(lastRun !== undefined ? { lastRun } : {}),
  };
}

/**
 * Wait out the pacing gap after what began at `startedAtMs`, clamped to the
 * window's own close: the loop head is what ends an occupancy, so a delay
 * outlasting the window would hold this record's tick open past the close for
 * nothing -- and past the moment the next wake could have found the record
 * free.
 */
async function paceFrom(
  startedAtMs: number,
  window: ManagedScheduleWindow,
  seams: ManagedScheduleTickSeams,
): Promise<void> {
  const pacedFromMs = seams.now();
  await seams.delay(
    Math.max(
      0,
      Math.min(
        ATTEMPT_RATE_GAP_MS - (pacedFromMs - startedAtMs),
        window.closesAtMs - pacedFromMs,
      ),
    ),
  );
}

/** Whether `run`'s entry proves that the run signed in: it waited for the
 * partner, or completed. No other failure counts as proof. */
function provesSignIn(run: ManagedExchangeLastRun): boolean {
  return (
    run.outcome === "succeeded" ||
    (run.outcome === "missed" && run.appNotRunning !== true)
  );
}

/** How many of the runs `record` lists, by a person or a schedule, inside
 * `window` and not after `nowMs`, failed at the sign-in since `workedAtMs` and
 * since the latest of them known to have signed in. */
function recordedFailedSignIns(
  record: ManagedExchangeRecord,
  window: ManagedScheduleWindow,
  nowMs: number,
  workedAtMs: number,
): number {
  const endedAtMs = (counts: (run: ManagedExchangeLastRun) => boolean) =>
    recentRunsOf(record)
      .filter(counts)
      .map(({ at }) => parseStoredInstant(at))
      .filter(
        (atMs) =>
          atMs >= window.opensAtMs && atMs < window.closesAtMs && atMs <= nowMs,
      );
  const sinceMs = Math.max(workedAtMs, ...endedAtMs(provesSignIn));
  return endedAtMs(({ failureKind }) => failureKind === "sftp-sign-in").filter(
    (atMs) => atMs >= sinceMs,
  ).length;
}

/** Whether `record`'s latest run left a search for a missing input file open:
 * it found none, inside `window` and not after `nowMs`. */
function searchUnderWay(
  record: ManagedExchangeRecord,
  window: ManagedScheduleWindow,
  nowMs: number,
): boolean {
  const { lastRun } = record;
  if (lastRun?.missingInput !== true) return false;
  const atMs = parseStoredInstant(lastRun.at);
  return atMs >= window.opensAtMs && atMs < window.closesAtMs && atMs <= nowMs;
}

/**
 * Whether a look for a missing input file starts an attempt: the file is
 * there, and the look before found it with the same size and last-modified
 * instant, so a file still being copied is left to finish. A folder or file
 * that two looks in a row could not read starts one too, which then ends the
 * window with that cause.
 */
function inputSettled(
  before: ManagedInputLook | undefined,
  look: ManagedInputLook,
): boolean {
  if (look.kind === "missing" || before?.kind !== look.kind) return false;
  return (
    look.kind === "unreadable" ||
    (before.kind === "present" &&
      before.size === look.size &&
      before.lastModified === look.lastModified)
  );
}

/** Whether two readings of one record hold the same secret, connection, and
 * relays: what a run that let no direct connection open ran with. */
function sameConnectionSetup(
  left: ManagedExchangeRecord,
  right: ManagedExchangeRecord,
): boolean {
  // Every stored record is the schema's own output, which fixes the key order.
  const setup = (record: ManagedExchangeRecord): string =>
    JSON.stringify([
      record.sharedSecret,
      record.exchangeFile.connection,
      record.ownRelay,
      record.defaultRelayOn,
      record.relayRegistrar,
    ]);
  return setup(left) === setup(right);
}

/**
 * Fold one window's attempts into its disposition: `"missed"` only when at
 * least one attempt found the partner absent and none proves the partner was
 * met (docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, "Occupying a due window", the
 * disposition table).
 *
 * The fold reads every attempt rather than the last, since one trailing
 * transient failure would otherwise relabel a window of no-show waits
 * `"failed"` and lose the miss, and one trailing no-show would count a miss for
 * a partner an earlier attempt met. `contactWasProven` is an accumulator across
 * the caller's attempts ({@link attemptProvesContact}).
 *
 * A window whose failures are all local keeps `"failed"`, and one of lock
 * refusals and stopped attempts alone keeps `"unattempted"` -- neither is a
 * claim about the partner. `"succeeded"` never reaches here: a completed exchange
 * returns from the loop. Nor does a window that ends searching for its input
 * file, which is `"failed"` for the missing file.
 */
function foldWindowDisposition(
  last: ManagedScheduleWindowDisposition,
  partnerWasAbsent: boolean,
  contactWasProven: boolean,
): ManagedScheduleWindowDisposition {
  if (last !== "failed" && last !== "missed") return last;
  return partnerWasAbsent && !contactWasProven ? "missed" : "failed";
}

/** What one failed attempt says about its window: the disposition it would leave
 * behind, and whether the window is worth another attempt. */
interface ManagedScheduleWindowVerdict {
  /** The window's disposition if this is the last attempt. */
  disposition: ManagedScheduleWindowDisposition;
  /** Whether another attempt inside this window can do better. */
  retryable: boolean;
  /** Whether this failure establishes that the partner WAS met in this window,
   * which is what keeps an earlier attempt's absence from folding the window to
   * `"missed"` (see {@link attemptProvesContact}). */
  provesContact: boolean;
  /** Set where the window counts no miss whatever its earlier attempts
   * found. */
  countsNoMiss?: true;
  /** Set where the attempt ended at its SFTP sign-in: `"failed"` where the
   * credential may have been offered, which counts toward {@link
   * MAX_WINDOW_FAILED_SIGN_INS}. */
  signIn?: "failed" | "not-tried";
  /** The standing condition this failure raises, absent for a failure that
   * raises none. The attempt's own run stamps it too, best-effort; the window
   * carries it so a store that refused that stamp and then recovered still
   * leaves the evidence behind (see {@link occupyWindow}). */
  standing?: ManagedStandingConditionKind;
}

/**
 * Whether a failed attempt establishes that the two runners met in this window
 * (docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, "Occupying a due window").
 *
 * A trust-boundary failure ({@link isTrustBoundaryFailure} of
 * {@link classifyFailure}) comes from the authenticated key exchange,
 * reachable only once the rendezvous has resolved
 * ({@link ./managedRunDriver.ts}); a partner who never arrives ends the
 * attempt before it ({@link isPartnerNoShow}). A
 * {@link RotationPersistError} is raised only after that handshake succeeded
 * and the terms exchange derived the next secret
 * ({@link ./managedRunRotate.ts}, `storeRotatedSecret`), and so is a
 * {@link ManagedExchangeSecretChangedError}, the rotation write's safety
 * check, and a {@link PartnerSecretNotSavedError}, the partner's abort read
 * after this side stored that rotation. A refused partner data channel ({@link
 * isPartnerChannelNotReliable}) is read only once the partner's channel opened.
 * The catalog's `no-direct-connection` cause is given only where the partner's
 * session description arrived. An SFTP message write that was not confirmed
 * (`message-write-unconfirmed`) comes from a send, which needs the partner id
 * the rendezvous read. Any failure past the data-exchange phase boundary
 * postdates the handshake.
 *
 * Every other failure the mapper classifies -- a lapsed bound, a stored copy
 * the run cannot use, an unusable input, a terms
 * shortfall, a refused disclosure, or a cause the mapper cannot determine -- is
 * local, pre-connection, or names no phase, so it says nothing about whether
 * the partner was there.
 */
function attemptProvesContact(
  error: unknown,
  dataExchangeStarted: boolean,
): boolean {
  return (
    dataExchangeStarted ||
    error instanceof RotationPersistError ||
    error instanceof ManagedExchangeSecretChangedError ||
    error instanceof PartnerSecretNotSavedError ||
    isPartnerChannelNotReliable(error) ||
    failureCauseOf(error)?.kind === "message-write-unconfirmed" ||
    failureCauseOf(error)?.kind === "no-direct-connection" ||
    isTrustBoundaryFailure(classifyFailure(error))
  );
}

/**
 * Read a failed attempt as a window verdict
 * (docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, "Occupying a due window").
 *
 * The single-writer lock being held elsewhere never reaches here: it is no
 * attempt at the window, and {@link occupyWindow} paces the next one.
 *
 * A partner who never arrived is the benign no-show, and the only failure that
 * counts a coordination miss. Everything else is `"failed"`, leaving
 * `consecutiveMisses` unchanged.
 *
 * Only the no-show, a failure with no determinate local cause (a dropped
 * connection, a broker fault), a missing input file and networks that let no
 * direct connection open are retried inside the window. A missing file is
 * retried once it is in the folder ({@link occupyWindow}). The last is retried
 * because a partner whose app reloaded as the connection opened fails the same
 * way, and a side that stopped would leave its partner's later attempts to end
 * as no-shows. An SFTP sign-in that ended with the server not known to have
 * ended it is retried once ({@link MAX_WINDOW_FAILED_SIGN_INS}). Every other
 * failure -- a lapsed bound, a stored copy the run
 * cannot use, a refused saved signaling address, a provider TURN key with no
 * token saved or whose token or id the provider refused, a signing identity
 * this browser does not hold, a signing certificate either party refused, a
 * data channel the partner opened that can lose or reorder a message, a sign-in
 * the SFTP server refused or closed the connection during, which repeats can
 * turn into a locked account, a sign-in key this browser cannot sign with, no
 * remembered key or password to sign in with, an input file that is there and cannot be used, a terms shortfall, a refused
 * disclosure, a relay key registration the registrar refused, a failed rotation
 * persist, a rotation the safety check refused over a replaced secret, a
 * partner that could not save the secret this side saved, or a handshake that
 * failed closed -- reproduces identically on the next attempt, so it ends the
 * window's occupancy where it happened. Such a refusal counts no partner miss
 * on its own, but a window that already found the partner absent still folds to
 * `"missed"` (see {@link foldWindowDisposition}).
 *
 * A changed SFTP server key ends it too, and as `"failed"` even after an
 * attempt that found the partner absent: the window did not run to its end
 * for a cause that is not the partner's.
 *
 * An SFTP message write that was not confirmed ends the occupancy too: the
 * operator has to clear the exchange folder, and a later attempt's stamp would
 * replace the one that says so.
 *
 * `dataExchangeStarted` overrides all of it: past that boundary a re-attempt
 * would disclose a second time.
 *
 * The verdict also states whether the failure proves the partner was met, for
 * the window's fold to read (see {@link attemptProvesContact}), and the standing
 * condition it raises, for the window's bookkeeping to carry.
 */
function managedScheduleWindowVerdict(
  error: unknown,
  dataExchangeStarted: boolean,
): ManagedScheduleWindowVerdict {
  const retryable = !dataExchangeStarted;
  const provesContact = attemptProvesContact(error, dataExchangeStarted);
  // Read before the trust boundary, which this refusal is too: the server's
  // key says nothing of the partner.
  if (changedHostKeyOf(error) !== undefined)
    return {
      disposition: "failed",
      retryable: false,
      provesContact: dataExchangeStarted,
      countsNoMiss: true,
    };
  if (isPartnerNoShow(error))
    return { disposition: "missed", retryable, provesContact };
  if (error instanceof RotationPersistError)
    return {
      disposition: "failed",
      retryable: false,
      provesContact,
      standing: "storage",
    };
  if (error instanceof PartnerSecretNotSavedError)
    return {
      disposition: "failed",
      retryable: false,
      provesContact,
      standing: "partner-storage",
    };
  // Read before the trust boundary, which the refusal of a partner's
  // certificate also meets: the run records it as its own benign kind, so the
  // window raises no condition over it.
  if (isSigningCertificateRefusal(error))
    return { disposition: "failed", retryable: false, provesContact };
  if (isPartnerChannelNotReliable(error))
    return { disposition: "failed", retryable: false, provesContact };
  if (isTrustBoundaryFailure(classifyFailure(error)))
    return {
      disposition: "failed",
      retryable: false,
      provesContact,
      // Gated on the phase boundary exactly as the attempt's own stamp is
      // ({@link ./managedRun.ts}, `rerunFailureLastRun`), so the window and the
      // run cannot disagree about whether the handshake is what failed.
      ...(dataExchangeStarted ? {} : { standing: "auth" as const }),
    };
  if (
    error instanceof ManagedExchangeExpiredError ||
    error instanceof ManagedExchangeNotRunnableError ||
    error instanceof ManagedSignalingEndpointRefusedError ||
    (error instanceof ProviderTurnMintError && !error.retryable) ||
    error instanceof ManagedSigningIdentityMissingError ||
    (error instanceof ManagedInputError && !isManagedInputMissing(error)) ||
    error instanceof LinkageTermsUnsatisfiableError ||
    error instanceof ManagedExchangeSecretChangedError ||
    (error instanceof ManagedRelayRegistrationError &&
      error.outcome.kind !== "unavailable") ||
    blankColumnsStoppedOver(error) !== undefined ||
    failureCauseOf(error)?.kind === "message-write-unconfirmed" ||
    serverExcessErrorIn(error) !== undefined
  )
    return { disposition: "failed", retryable: false, provesContact };
  const signInFailure = browserSftpSignInFailure(error);
  if (signInFailure !== undefined)
    return {
      disposition: "failed",
      retryable: retryable && signInFailure === "ended",
      provesContact,
      signIn:
        signInFailure === "key-unusable" || signInFailure === "missing"
          ? "not-tried"
          : "failed",
    };
  return { disposition: "failed", retryable, provesContact };
}

/** Whether the stored schedule still plans `window` on the cadence and miss
 * count the occupancy was claimed on: the fields the window's own conditioned
 * write is held to, so an occupancy that went on past a change here would end
 * in a write the store drops. */
function planHoldsWindow(
  stored: ManagedExchangeSchedule | undefined,
  planned: ManagedExchangeSchedule,
  window: ManagedScheduleWindow,
): boolean {
  return (
    stored !== undefined &&
    parseStoredInstant(stored.anchor) === parseStoredInstant(planned.anchor) &&
    stored.intervalDays === planned.intervalDays &&
    stored.windowSeconds === planned.windowSeconds &&
    parseStoredInstant(stored.nextWindow) === window.opensAtMs &&
    stored.consecutiveMisses === planned.consecutiveMisses
  );
}

/** The stored `lastRun` where it is a success stamped inside `window` and not
 * after `nowMs`: a run another context completed in a free interval of this
 * occupancy. Later attempts would find the partner gone and stamp a miss over
 * it. */
function recordedSuccessInWindow(
  record: ManagedExchangeRecord,
  window: ManagedScheduleWindow,
  nowMs: number,
): ManagedExchangeLastRun | undefined {
  const lastRun = record.lastRun;
  if (lastRun?.outcome !== "succeeded") return undefined;
  const atMs = parseStoredInstant(lastRun.at);
  return atMs >= window.opensAtMs && atMs < window.closesAtMs && atMs <= nowMs
    ? lastRun
    : undefined;
}

/** Whether a catch-up walk moved the stored plan at all. The planned instant is
 * compared as a parsed moment rather than a string, since the schema admits
 * fractional seconds of any length. */
function scheduleMoved(
  stored: ManagedExchangeSchedule,
  walked: ManagedExchangeSchedule,
): boolean {
  return (
    parseStoredInstant(stored.nextWindow) !==
      parseStoredInstant(walked.nextWindow) ||
    stored.consecutiveMisses !== walked.consecutiveMisses
  );
}
