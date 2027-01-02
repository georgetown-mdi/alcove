import {
  AuthenticationError,
  ConnectionError,
  OtherRunFilesAtEntryError,
  PeerAbortError,
  ReceiptVerificationError,
} from "@alcove/errors/errors";
import { beforeEach, describe, expect, test } from "vitest";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { ManagedSftpSignInMissingError } from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import { NEXT_SECRET_STORE_FAILED_ABORT_REASON } from "@alcove/connection/partnerAbortFrame";
import { PARTNER_CERTIFICATE_REFUSAL_MESSAGES } from "@alcove/exchange/signingChecks";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  ATTEMPT_PEER_WAIT_MS,
  ATTEMPT_RATE_GAP_MS,
  MAX_WINDOW_ATTEMPTS,
  tickManagedSchedules,
} from "@psi/managed/managedScheduleRunner";
import {
  BrowserSshAuthenticationRefusedError,
  BrowserSshPasswordNotOfferedError,
  BrowserSshSignInKeyUnusableError,
  BrowserSshSignInUnfinishedError,
  BrowserSshUnreadLimitError,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  MANAGED_LOCAL_STATE_VERSION,
  partitionReadableManagedLocalState,
} from "@psi/managed/managedLocalStateShape";
import {
  ManagedExchangeHeldError,
  ManagedExchangeNotRunnableError,
} from "@psi/managed/managedExchangeRun";
import {
  ManagedInputError,
  ManagedInputFileMissingError,
  managedInputLastRun,
} from "@psi/managed/managedInputGuard";
import {
  NO_DEFAULT_RELAY_REFUSAL,
  NO_STANDING_CONDITION,
  parseManagedExchangeRecord,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  buildScheduleFromEntry,
  scheduleEntryFieldsFrom,
} from "@recurring/scheduleEntryModel";
import {
  encodeManagedExchangeArtifact,
  reconstructRecordFromArtifact,
} from "@psi/managed/managedExchangeArtifact";
import { APP_UPDATE_TAKEOVER_WAIT_MS } from "@psi/managed/managedAppUpdate";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";
import { ManagedExchangeExpiredError } from "@psi/managed/managedExpiry";
import { ManagedExchangeLockUnavailableError } from "@psi/managed/managedExchangeLock";
import { ManagedRunStoppedError } from "@psi/managed/managedWindowRuns";
import { ManagedSignalingEndpointRefusedError } from "@psi/managed/managedRendezvous";
import { ManagedSigningIdentityMissingError } from "@psi/managed/managedSigningIdentity";
import { PartnerNoShowError } from "@psi/transport/waitForConnection";
import { PartnerSecretNotSavedError } from "@psi/partnerSecretNotSaved";
import { RotationPersistError } from "@psi/managed/managedRunRotate";
import { applyManagedExchangeHostKeyPin } from "@psi/managed/managedRecordConnection";
import { applyManagedExchangeLastRun } from "@psi/managed/managedRecordLastRun";
import { applyManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import { applyManagedExchangeReinviteRotation } from "@psi/managed/managedRecordReinvite";
import { applyManagedExchangeRelayRegistrar } from "@psi/managed/managedRecordRelayRegistration";
import { applyManagedExchangeScheduleAdvance } from "@psi/managed/managedRecordSchedule";
import { betweenVisitNotice } from "@psi/managed/betweenVisitNotice";
import { dateTimeLabel } from "@psi/formatting";
import { managedFailureNotified } from "@psi/managed/managedFailureNotice";
import { managedScheduleWindow } from "@psi/managed/managedSchedule";
import { repeatedMissCoordination } from "@psi/managed/managedFailureCopy";
import { rerunFailureLastRun } from "@psi/managed/managedRun";

import { HELD_RECORD_CASES, heldRecordFields } from "../../utils/heldRecords";
import {
  SFTP_RECORD_FIELDS,
  sftpNoShowError,
  sftpSharedNameError,
} from "../../utils/sftpNoShow";
import { MANAGED_FAILURE_TIER_EVIDENCE } from "../../utils/managedFailureTierEvidence";
import { changedHostKeyError } from "../../utils/changedHostKey";
import { relayUnansweredError } from "../../utils/relayUnanswered";

import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type {
  ManagedScheduleAttempt,
  ManagedScheduleTickEntry,
  ManagedScheduleTickSeams,
  ManagedUnwrittenWindows,
} from "@psi/managed/managedScheduleRunner";
import type { DefaultRelayRefusal } from "@psi/transport/defaultRelayRefusal";
import type { ManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import type { ManagedExchangeScheduleAdvance } from "@psi/managed/managedRecordSchedule";
import type { ManagedFailedTier } from "@psi/managed/managedFailureNotice";
import type { ManagedInputLook } from "@psi/managed/managedInputHandle";
import type { ManagedLocalState } from "@psi/managed/managedLocalStateShape";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { WaitingAppUpdateOutcome } from "@psi/managed/managedAppUpdate";

const TEST_RETIRED = { verifier: "A".repeat(43), at: 0 };

/** A record built from `fields` and narrowed to the runnable shape: every fixture
 * here is built with a shared secret, and the export paths take the record type
 * that holds one. */
function runnableRecord(
  fields: NewManagedExchange,
): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(buildManagedExchangeRecord(fields));
}

// The unattended runner's tick in Node, with the clock, the store, the delay
// and the run all injected. The fake clock advances only where real time would
// -- inside an attempt's peer wait and inside the pacing delay -- so a
// window's occupancy is exact and the assertions can name the instant the
// last attempt ended. The store fake applies the REAL conditioned write
// (`applyManagedExchangeScheduleAdvance`), so a test is held to the store's own cadence-and-plan match.

/** Anchor 2026-01-06T14:00Z, weekly, a three-hour window: window n opens
 * `2026-01-06 + 7n` at 14:00Z and closes at 17:00Z. */
const weekly: ManagedExchangeSchedule = {
  anchor: "2026-01-06T14:00:00.000Z",
  intervalDays: 7,
  windowSeconds: 10_800,
  nextWindow: "2026-01-06T14:00:00.000Z",
  consecutiveMisses: 0,
};

function at(instant: string): number {
  return Date.parse(instant);
}

/** A stand-in for the persisted working folder: the record's schema validates
 * its presence, not its structure, and nothing under test reads from it. */
const workingDirectoryHandle = {} as FileSystemDirectoryHandle;

function recordWith(
  fields: Partial<ManagedExchangeRecord> & {
    schedule?: ManagedExchangeSchedule;
  } = {},
): RunnableManagedExchangeRecord {
  const base = runnableRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    workingDirectoryHandle,
    schedule: weekly,
  });
  return runnableManagedExchangeOrRefuse(
    parseManagedExchangeRecord({ ...base, ...fields }),
  );
}

/** One recorded attempt: what the tick handed the run seam. */
interface RecordedAttempt {
  id: string;
  record: ManagedScheduleAttempt["record"];
  source: ManagedScheduleAttempt["source"];
  peerWaitTimeoutMs: number;
  startedAtMs: number;
}

/** How one attempt behaves, in order; the last entry repeats for every further
 * attempt. A `"hang"` never settles until the harness releases it, which is how
 * a test holds one record inside its window while it drives another wake. */
type AttemptScript = Array<
  | { kind: "succeed"; spendsMs?: number; defaultRelay?: DefaultRelayOutcome }
  | { kind: "hang" }
  | {
      kind: "fail";
      error: unknown;
      spendsMs?: number;
      startsDataExchange?: true;
      defaultRelay?: DefaultRelayOutcome;
      /** The secret the run stores before it fails: the stored record takes it
       * and the attempt reports it, as the run's rotation write does. The run's
       * own bookkeeping stamp is never applied by this harness, which is the
       * store refusing it. */
      storesSecret?: string;
    }
>;

/** What a scripted attempt's enrollment at the default relay came to, reported
 * as the attempt starts; an attempt naming none does not reach it. */
type DefaultRelayOutcome = DefaultRelayRefusal | "enrolled";

interface Harness {
  seams: ManagedScheduleTickSeams;
  attempts: Array<RecordedAttempt>;
  advances: Array<{ id: string; advance: ManagedExchangeScheduleAdvance }>;
  /** Every store write and run in the order they happened, so a test can pin
   * that the catch-up write preceded the first attempt. */
  order: Array<"advance" | "attempt">;
  /** The record ids the window loop queued for the lock behind, after a
   * stopped attempt. */
  lockTurns: Array<string>;
  /** When each look for a missing input file was made. */
  looksAt: Array<number>;
  /** Each call that told of a missing input file. */
  inputMissing: Array<{ id: string; closesAtMs: number }>;
  stored: Map<string, ManagedExchangeRecord>;
  nowMs: () => number;
  /** Resolves once the first attempt has begun, so a second wake can be driven
   * at a moment the first is provably inside a window. */
  firstAttempt: Promise<void>;
  /** Settles every hanging attempt as a completed exchange. */
  releaseHangingAttempts: () => void;
  /** Moves the fake clock on between two wakes, as real time does while a
   * window is being occupied. */
  advanceClock: (ms: number) => void;
}

function harness(options: {
  records: Array<ManagedExchangeRecord>;
  startAt: string;
  script?: AttemptScript;
  /** Stored keys the per-entry read could not parse, as the store reports them
   * beside the records it could. */
  unreadableIds?: Array<string>;
  /** Record ids whose local sibling entry the per-entry read could not parse. */
  unreadableLocalStateIds?: Array<string>;
  stopAfterAttempts?: number;
  failAdvanceFor?: string;
  /** A write applied to the stored record immediately before the conditioned
   * advance lands, standing in for another tab's edit between this tick's
   * snapshot and its write. */
  concurrentEdit?: (record: ManagedExchangeRecord) => ManagedExchangeRecord;
  /** A write applied to the stored record as each attempt runs, standing in for
   * another tab's write landing while the window is being occupied. Returning
   * `undefined` removes the record instead, as the operator's delete does. */
  writeDuringAttempt?: (
    record: ManagedExchangeRecord,
  ) => ManagedExchangeRecord | undefined;
  /** A write applied to the stored record as each failing attempt ends, after
   * it has stored any secret, standing in for another tab's write landing
   * before the window's own write. */
  writeAfterFailedAttempt?: (
    record: ManagedExchangeRecord,
  ) => ManagedExchangeRecord;
  /** The apply of a waiting app update asked before a window's first attempt;
   * by default no update is waiting. */
  applyWaitingAppUpdate?: () => Promise<WaitingAppUpdateOutcome>;
  /** What the look of this index finds; by default the file is missing. */
  look?: (index: number) => ManagedInputLook;
}): Harness {
  const script = options.script ?? [];
  const stored = new Map(
    options.records.map((record) => [record.id, record] as const),
  );
  const attempts: Array<RecordedAttempt> = [];
  const advances: Array<{
    id: string;
    advance: ManagedExchangeScheduleAdvance;
  }> = [];
  const order: Array<"advance" | "attempt"> = [];
  const lockTurns: Array<string> = [];
  const looksAt: Array<number> = [];
  const inputMissing: Array<{ id: string; closesAtMs: number }> = [];
  const hangReleases: Array<() => void> = [];
  let clockMs = at(options.startAt);
  let noteFirstAttempt = (): void => undefined;
  const firstAttempt = new Promise<void>((resolve) => {
    noteFirstAttempt = () => {
      resolve();
    };
  });

  const succeeded = () => ({
    lastRun: {
      at: new Date(clockMs).toISOString(),
      outcome: "succeeded" as const,
    },
  });

  const seams: ManagedScheduleTickSeams = {
    now: () => clockMs,
    listRecords: () =>
      Promise.resolve({
        records: [...stored.values()],
        unreadableIds: options.unreadableIds ?? [],
      }),
    readRecord: (id) => Promise.resolve(stored.get(id)),
    awaitLockTurn: (id) => {
      lockTurns.push(id);
      return Promise.resolve();
    },
    listLocalState: () =>
      Promise.resolve({
        states: new Map<string, ManagedLocalState>(),
        unreadableIds: options.unreadableLocalStateIds ?? [],
      }),
    persistAdvance: (id, advance) => {
      order.push("advance");
      advances.push({ id, advance });
      if (id === options.failAdvanceFor)
        return Promise.reject(new Error("the store refused the write"));
      const existing = stored.get(id);
      if (existing === undefined)
        return Promise.reject(new Error(`no record ${id}`));
      const current = options.concurrentEdit?.(existing) ?? existing;
      const next = applyManagedExchangeScheduleAdvance(
        current,
        advance,
        clockMs,
      );
      stored.set(id, next);
      return Promise.resolve(next);
    },
    runAttempt: (attempt) => {
      order.push("attempt");
      attempts.push({
        id: attempt.record.id,
        record: attempt.record,
        source: attempt.source,
        peerWaitTimeoutMs: attempt.peerWaitTimeoutMs,
        startedAtMs: clockMs,
      });
      noteFirstAttempt();
      const duringAttempt = options.writeDuringAttempt;
      const held = stored.get(attempt.record.id);
      if (duringAttempt !== undefined && held !== undefined) {
        const written = duringAttempt(held);
        if (written === undefined) stored.delete(attempt.record.id);
        else stored.set(attempt.record.id, written);
      }
      // The last scripted step repeats; a tick that attempts anything with no
      // script at all is a test that meant to supply one.
      const step = script.at(Math.min(attempts.length - 1, script.length - 1));
      if (step === undefined)
        return Promise.reject(new Error("no attempt scripted"));
      if (step.kind === "hang")
        return new Promise((resolve) => {
          hangReleases.push(() => {
            resolve(succeeded());
          });
        });
      if (step.defaultRelay !== undefined)
        attempt.onDefaultRelayEnrollment(
          step.defaultRelay === "enrolled" ? undefined : step.defaultRelay,
        );
      clockMs += step.spendsMs ?? 0;
      if (step.kind === "succeed") return Promise.resolve(succeeded());
      if (step.startsDataExchange === true) attempt.onDataExchangeStart();
      const ending = stored.get(attempt.record.id);
      if (step.storesSecret !== undefined && ending !== undefined) {
        stored.set(
          attempt.record.id,
          parseManagedExchangeRecord({
            ...ending,
            sharedSecret: step.storesSecret,
          }),
        );
        attempt.onStoredSecret(step.storesSecret);
      }
      const afterwards = stored.get(attempt.record.id);
      if (options.writeAfterFailedAttempt !== undefined && afterwards)
        stored.set(
          attempt.record.id,
          options.writeAfterFailedAttempt(afterwards),
        );
      return Promise.reject(step.error);
    },
    lookForInput: () => {
      looksAt.push(clockMs);
      return Promise.resolve(
        options.look?.(looksAt.length - 1) ?? { kind: "missing" },
      );
    },
    onInputMissing: (id, closesAtMs) => {
      inputMissing.push({ id, closesAtMs });
    },
    delay: (ms) => {
      clockMs += ms;
      return Promise.resolve();
    },
    stopped: () =>
      options.stopAfterAttempts !== undefined &&
      attempts.length >= options.stopAfterAttempts,
    applyWaitingAppUpdate:
      options.applyWaitingAppUpdate ??
      (() => Promise.resolve({ kind: "none-waiting" as const })),
  };
  return {
    seams,
    attempts,
    advances,
    order,
    lockTurns,
    looksAt,
    inputMissing,
    stored,
    nowMs: () => clockMs,
    firstAttempt,
    releaseHangingAttempts: () => {
      for (const release of hangReleases) release();
    },
    advanceClock: (ms) => {
      clockMs += ms;
    },
  };
}

/** A no-show attempt spends its whole peer wait, exactly as the rendezvous
 * budget does before it raises. */
function noShowScript(): AttemptScript {
  return [
    {
      kind: "fail",
      error: new PartnerNoShowError("timed out waiting for the other party"),
      spendsMs: ATTEMPT_PEER_WAIT_MS,
    },
  ];
}

describe("a due window in the open runtime", () => {
  test("fires one unattended attempt reading from the working folder and advances the plan", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [{ kind: "succeed" }],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({
      id: record.id,
      caughtUpMisses: 0,
      attempts: 1,
      disposition: "succeeded",
    });
    expect(runner.attempts[0].source).toEqual({
      kind: "folder",
      directory: workingDirectoryHandle,
      attendance: "unattended",
    });
    // Nothing elapsed, so the only write is the window's own disposition.
    expect(runner.advances).toHaveLength(1);
    expect(runner.advances[0].advance.schedule).toMatchObject({
      nextWindow: "2026-01-13T14:00:00.000Z",
      consecutiveMisses: 0,
    });
    // The run recorded its own `lastRun`; the advance holds none, so a window
    // produces one bookkeeping entry rather than two writers of it.
    expect(runner.advances[0].advance.lastRun).toBeUndefined();
  });

  test("bounds one attempt's wait by the peer budget, then by what is left of the window", async () => {
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: noShowScript(),
    });

    await tickManagedSchedules(runner.seams);

    const waits = runner.attempts.map((attempt) => attempt.peerWaitTimeoutMs);
    expect(Math.max(...waits)).toBe(ATTEMPT_PEER_WAIT_MS);
    for (const attempt of runner.attempts)
      expect(
        attempt.startedAtMs + attempt.peerWaitTimeoutMs,
      ).toBeLessThanOrEqual(at("2026-01-06T17:00:00.000Z"));
    // Occupancy runs the window out and stops exactly at its close: no attempt
    // starts after it, and the last one's wait ends on it rather than past it.
    expect(runner.nowMs()).toBe(at("2026-01-06T17:00:00.000Z"));
    expect(runner.attempts).toHaveLength(
      (3 * 60 * 60 * 1000) / ATTEMPT_PEER_WAIT_MS,
    );
  });

  test("re-attempts a transient failure inside the window rather than forfeiting it", async () => {
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        { kind: "fail", error: new Error("the channel dropped") },
        { kind: "succeed" },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(2);
    expect(entry.disposition).toBe("succeeded");
    // The retry is paced from the failed attempt's start, so a failure that
    // reproduces instantly cannot spin the window away.
    expect(
      runner.attempts[1].startedAtMs - runner.attempts[0].startedAtMs,
    ).toBe(ATTEMPT_RATE_GAP_MS);
  });

  test("paces no further than the window's close, which ends the occupancy anyway", async () => {
    const runner = harness({
      records: [recordWith()],
      // Half a rate gap before the close, so the full pacing delay would run
      // past it.
      startAt: "2026-01-06T16:59:30.000Z",
      script: [{ kind: "fail", error: new Error("the broker refused") }],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(1);
    expect(entry.disposition).toBe("failed");
    // The occupancy ends AT the close rather than waiting out a gap the window
    // has no room for, so the record is free again the moment its window is.
    expect(runner.nowMs()).toBe(at("2026-01-06T17:00:00.000Z"));
  });

  test("never re-attempts once the data exchange began", async () => {
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        {
          kind: "fail",
          error: new Error("the channel dropped mid-exchange"),
          startsDataExchange: true,
        },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(1);
    expect(entry.disposition).toBe("failed");
  });

  test("does not re-attempt a failure whose local cause the next attempt reproduces", async () => {
    for (const error of [
      new ManagedInputError({ reason: "acquire", cause: new Error("gone") }),
      new ManagedExchangeExpiredError("2026-01-05T00:00:00.000Z"),
      // A stored copy the run cannot use: a local storage problem the next
      // attempt meets unchanged, so the window ends here rather than spending its
      // whole attempt budget on it the way a transport fault would.
      new ManagedExchangeNotRunnableError(
        "record-under-test",
        new Error("the stored record did not validate"),
      ),
      new ManagedSignalingEndpointRefusedError(
        "Riverbend quarterly",
        "names a host that is not a host name or IP address alone (an IPv6 address in square brackets), so this app does not connect to it",
        "acceptor",
      ),
    ]) {
      const runner = harness({
        records: [recordWith()],
        startAt: "2026-01-06T14:00:00.000Z",
        script: [{ kind: "fail", error }],
      });

      const [entry] = await tickManagedSchedules(runner.seams);

      expect(entry.attempts).toBe(1);
      expect(entry.disposition).toBe("failed");
      // "failed" leaves the miss count alone: a local failure says nothing about
      // whether the two runners are still meeting.
      expect(runner.advances[0].advance.schedule.consecutiveMisses).toBe(0);
    }
  });

  test("a stored copy that stops being runnable mid-window ends the window where it lands", async () => {
    // The refusal reaches this occupancy as the run path's own on the second
    // attempt. A retryable failure would otherwise have spun this window to the
    // attempt cap; the refusal is what stops it there.
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        { kind: "fail", error: new Error("the broker refused") },
        {
          kind: "fail",
          error: new ManagedExchangeNotRunnableError(
            "record-under-test",
            new Error("the stored record did not validate"),
          ),
        },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(2);
    expect(entry.disposition).toBe("failed");
    // The window says nothing about the partner: no miss counted, and the
    // refusal's bookkeeping is the run's own, so the advance holds none.
    expect(runner.advances[0].advance.schedule.consecutiveMisses).toBe(0);
    expect(runner.advances[0].advance.lastRun).toBeUndefined();
  });

  test("bounds a window whose attempts fail immediately", async () => {
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [{ kind: "fail", error: new Error("the broker refused") }],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(MAX_WINDOW_ATTEMPTS);
    expect(entry.disposition).toBe("failed");
  });
});

describe("a due window with a waiting app update", () => {
  /** The apply's outcome: reloading onto the update, or not. */
  function applied(reloading: boolean): Promise<WaitingAppUpdateOutcome> {
    return Promise.resolve(
      reloading ? { kind: "applying" } : { kind: "none-waiting" },
    );
  }

  test("whose takeover wait runs out measures the attempt's remaining time and pacing from after the wait", async () => {
    const closesAtMs = at("2026-01-06T17:00:00.000Z");
    const startedAtMs = closesAtMs - ATTEMPT_PEER_WAIT_MS;
    let advanceClock = (_ms: number): void => undefined;
    const runner = harness({
      records: [recordWith()],
      startAt: new Date(startedAtMs).toISOString(),
      script: [{ kind: "fail", error: new Error("the channel dropped") }],
      applyWaitingAppUpdate: () => {
        advanceClock(APP_UPDATE_TAKEOVER_WAIT_MS);
        return Promise.resolve({ kind: "not-taken-over" });
      },
    });
    advanceClock = runner.advanceClock;

    await tickManagedSchedules(runner.seams);

    const [first, second] = runner.attempts;
    expect(first.startedAtMs).toBe(startedAtMs + APP_UPDATE_TAKEOVER_WAIT_MS);
    expect(first.peerWaitTimeoutMs).toBe(
      ATTEMPT_PEER_WAIT_MS - APP_UPDATE_TAKEOVER_WAIT_MS,
    );
    expect(first.startedAtMs + first.peerWaitTimeoutMs).toBe(closesAtMs);
    expect(second.startedAtMs - first.startedAtMs).toBe(ATTEMPT_RATE_GAP_MS);
  });

  test("asks to apply it before the attempt, and leaves the window open and unrecorded when the page reloads", async () => {
    let asked = 0;
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [{ kind: "succeed" }],
      applyWaitingAppUpdate: () => {
        asked += 1;
        return applied(true);
      },
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(asked).toBe(1);
    expect(runner.attempts).toEqual([]);
    expect(entry).toMatchObject({ attempts: 0, skipped: "app-update" });
    expect(entry.disposition).toBeUndefined();
    // No write: the reloaded page's first wake finds the window still due.
    expect(runner.advances).toEqual([]);
  });

  const record = recordWith();
  test.each<[string, AttemptScript]>([
    [
      "no-show waits and a transient failure",
      [
        ...noShowScript(),
        { kind: "fail", error: new Error("the channel dropped") },
        ...noShowScript(),
      ],
    ],
    [
      "lock refusals",
      [
        {
          kind: "fail",
          error: new ManagedExchangeLockUnavailableError(record.id),
          spendsMs: ATTEMPT_PEER_WAIT_MS,
        },
      ],
    ],
  ])(
    "ready after the first attempt of a window of %s, does not end it: its retries and disposition are those of a window with no update",
    async (_name, script) => {
      const options = {
        records: [record],
        startAt: "2026-01-06T14:00:00.000Z",
        script,
      };
      const withoutUpdate = harness(options);
      const [expected] = await tickManagedSchedules(withoutUpdate.seams);

      let asked = 0;
      const withUpdate = harness({
        ...options,
        applyWaitingAppUpdate: () => {
          asked += 1;
          return applied(asked > 1);
        },
      });
      const [entry] = await tickManagedSchedules(withUpdate.seams);

      expect(asked).toBe(1);
      expect(entry.skipped).toBeUndefined();
      expect(entry).toEqual(expected);
      expect(withUpdate.attempts.map((attempt) => attempt.startedAtMs)).toEqual(
        withoutUpdate.attempts.map((attempt) => attempt.startedAtMs),
      );
      expect(withUpdate.attempts.length).toBeGreaterThan(1);
      expect(withUpdate.advances).toEqual(withoutUpdate.advances);
      expect(withUpdate.advances).toHaveLength(1);
    },
  );

  test("ready after a window's attempts is applied before the first attempt of the next window", async () => {
    let ready = false;
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: noShowScript(),
      applyWaitingAppUpdate: () => {
        const answer = ready;
        ready = true;
        return applied(answer);
      },
    });

    const [first] = await tickManagedSchedules(runner.seams);
    expect(first.disposition).toBe("missed");
    const attemptsInFirstWindow = runner.attempts.length;

    runner.advanceClock(at("2026-01-13T14:00:00.000Z") - runner.nowMs());
    const [next] = await tickManagedSchedules(runner.seams);

    expect(next).toMatchObject({ attempts: 0, skipped: "app-update" });
    expect(runner.attempts).toHaveLength(attemptsInFirstWindow);
    expect(runner.advances).toHaveLength(1);
  });

  test("is not asked where no attempt would be made", async () => {
    let asked = 0;
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-07T14:00:00.000Z",
      applyWaitingAppUpdate: () => {
        asked += 1;
        return applied(true);
      },
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.skipped).toBe("not-due");
    expect(asked).toBe(0);
  });
});

describe("a window whose run could not enroll at the default relay", () => {
  const refusal: DefaultRelayRefusal = {
    cause: "address-cap",
    retryAfterSeconds: 1200,
  };

  test("records the refusal, the instant it came, and the wait", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [{ kind: "succeed", defaultRelay: refusal }],
    });

    await tickManagedSchedules(runner.seams);

    expect(
      runner.advances.map(({ advance }) => advance.defaultRelayRefusal),
    ).toEqual([
      { kind: "refused", at: "2026-01-06T14:30:00.000Z", ...refusal },
    ]);
    expect(runner.stored.get(record.id)?.defaultRelayRefusal).toEqual({
      kind: "refused",
      at: "2026-01-06T14:30:00.000Z",
      ...refusal,
    });
  });

  test("keeps the latest attempt's outcome where the next attempt does not reach the relay, and clears it where one enrolls", async () => {
    const transient = new Error("the channel dropped");
    const unreached = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [
        { kind: "fail", error: transient, defaultRelay: refusal },
        { kind: "succeed" },
      ],
    });
    await tickManagedSchedules(unreached.seams);
    expect(unreached.advances[0]?.advance.defaultRelayRefusal).toMatchObject({
      kind: "refused",
      at: "2026-01-06T14:30:00.000Z",
    });

    const enrolled = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [
        { kind: "fail", error: transient, defaultRelay: refusal },
        { kind: "succeed", defaultRelay: "enrolled" },
      ],
    });
    await tickManagedSchedules(enrolled.seams);
    expect(enrolled.advances[0]?.advance.defaultRelayRefusal).toEqual(
      NO_DEFAULT_RELAY_REFUSAL,
    );
  });

  test("records none for a window whose attempts never reached the relay", async () => {
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [{ kind: "succeed" }],
    });

    await tickManagedSchedules(runner.seams);

    expect(runner.advances[0]?.advance.defaultRelayRefusal).toEqual(
      NO_DEFAULT_RELAY_REFUSAL,
    );
  });

  test("leaves the stored refusal where the window made no attempt", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [
        {
          kind: "fail",
          error: new ManagedExchangeLockUnavailableError(record.id),
        },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(0);
    expect(runner.advances).toHaveLength(1);
    expect(runner.advances[0]?.advance).not.toHaveProperty(
      "defaultRelayRefusal",
    );
  });
});

describe("a window whose attempts do not agree", () => {
  /** A transient failure that runs the rest of the window out, so the occupancy
   * ends on THIS attempt and the window's disposition is decided with it as the
   * last verdict. */
  function transientThroughTheClose(afterMs: number): AttemptScript[number] {
    return {
      kind: "fail",
      error: new Error("the channel dropped"),
      spendsMs: 3 * 60 * 60 * 1000 - afterMs,
    };
  }

  test("counts the miss when a transient failure trails the no-show waits", async () => {
    // The defect this pins: taking the LAST attempt's verdict alone let one
    // dropped channel at the end of a window of no-show waits record "failed",
    // which leaves consecutiveMisses untouched -- so the window nobody arrived
    // in was never counted as a miss at all. Zero pacing after an attempt that
    // spent its whole peer wait is what makes that trailing attempt cheap to
    // reach.
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        ...noShowScript(),
        ...noShowScript(),
        transientThroughTheClose(2 * ATTEMPT_PEER_WAIT_MS),
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(3);
    expect(entry.disposition).toBe("missed");
    expect(runner.advances[0].advance.schedule.consecutiveMisses).toBe(1);
  });

  test("leaves a window whose failures are all local uncounted", async () => {
    // The same window minus the no-show waits, which is what keeps the fold
    // from becoming a blanket "any failure is a miss": nothing here waited on
    // an absent partner, so the window says nothing about whether the two
    // runners are still meeting.
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [transientThroughTheClose(0)],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(1);
    expect(entry.disposition).toBe("failed");
    expect(runner.advances[0].advance.schedule.consecutiveMisses).toBe(0);
  });

  test("leaves the window failed when a handshake that failed closed trails the no-show waits", async () => {
    // The partnership MET here: the authenticated key exchange runs only over a
    // channel already open to the partner, so promoting this window to "missed"
    // on the earlier waits would count a coordination miss against a window that
    // raises a desync question instead (docs/spec/MANAGED_EXCHANGE_SCHEDULE.md,
    // the `consecutiveMisses` row).
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        ...noShowScript(),
        {
          kind: "fail",
          error: new ConnectionError("key exchange failed", "security"),
        },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(2);
    expect(entry.disposition).toBe("failed");
    expect(runner.advances[0].advance.schedule.consecutiveMisses).toBe(0);
  });

  test("leaves the window failed when a rotation persist failure trails the no-show waits", async () => {
    // The partner arrived late in the window and the handshake completed -- the
    // persist failure is raised only after it yielded the rotated secret -- so
    // this window is the benign storage tier's, not the miss count's.
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        ...noShowScript(),
        {
          kind: "fail",
          error: new RotationPersistError(
            at("2026-01-06T14:20:00.000Z"),
            new Error("the store refused the write"),
          ),
        },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(2);
    expect(entry.disposition).toBe("failed");
    expect(runner.advances[0].advance.schedule.consecutiveMisses).toBe(0);
  });

  test("leaves the window failed when a drop past the data exchange trails the no-show waits", async () => {
    // Past that phase boundary the run had a partner to send payload to, which
    // decides the question the miss count asks whatever the earlier waits found.
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        ...noShowScript(),
        {
          kind: "fail",
          error: new Error("the channel dropped mid-exchange"),
          startsDataExchange: true,
        },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(2);
    expect(entry.disposition).toBe("failed");
    expect(runner.advances[0].advance.schedule.consecutiveMisses).toBe(0);
  });

  test("leaves the window failed when a refused partner data channel trails the no-show waits", async () => {
    // The partner's channel opened here, so promoting this window to "missed"
    // on the earlier waits would count a coordination miss against a partner
    // that was met.
    const cause = { kind: "partner-channel-not-reliable" } as const;
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        ...noShowScript(),
        {
          kind: "fail",
          error: markFailureCause(
            new ConnectionError(failureCauseSentence(cause), "protocol"),
            cause,
          ),
        },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(2);
    expect(entry.disposition).toBe("failed");
    expect(runner.advances[0].advance.schedule.consecutiveMisses).toBe(0);
  });

  test("takes the success when any attempt completed the exchange", async () => {
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [...noShowScript(), { kind: "succeed" }],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(2);
    expect(entry.disposition).toBe("succeeded");
    expect(runner.advances[0].advance.schedule.consecutiveMisses).toBe(0);
  });
});

describe("a window nobody arrived in", () => {
  test("records one miss for the window and plans the next one, nothing sooner", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: noShowScript(),
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.disposition).toBe("missed");
    // One bookkeeping entry for the window, not one per attempt.
    expect(runner.advances).toHaveLength(1);
    expect(runner.advances[0].advance.schedule).toMatchObject({
      nextWindow: "2026-01-13T14:00:00.000Z",
      consecutiveMisses: 1,
    });
    expect(runner.stored.get(record.id)?.schedule).toMatchObject({
      nextWindow: "2026-01-13T14:00:00.000Z",
      consecutiveMisses: 1,
    });
  });

  test("counts and retries a window over SFTP as one over WebRTC", async () => {
    const windowOver = async (
      fields: Partial<ManagedExchangeRecord>,
      error: unknown,
    ) => {
      const runner = harness({
        records: [recordWith(fields)],
        startAt: "2026-01-06T14:00:00.000Z",
        script: [{ kind: "fail", error, spendsMs: ATTEMPT_PEER_WAIT_MS }],
      });
      const [entry] = await tickManagedSchedules(runner.seams);
      return {
        disposition: entry.disposition,
        attempts: entry.attempts,
        schedule: runner.advances[0].advance.schedule,
      };
    };

    const overSftp = await windowOver(
      SFTP_RECORD_FIELDS,
      await sftpNoShowError(),
    );

    expect(overSftp).toMatchObject({
      disposition: "missed",
      schedule: { consecutiveMisses: 1 },
    });
    expect(overSftp.attempts).toBeGreaterThan(1);
    expect(overSftp).toEqual(
      await windowOver({}, new PartnerNoShowError("nobody arrived")),
    );
    expect(overSftp).toEqual(await windowOver({}, relayUnansweredError()));
  });

  test("counts no miss over SFTP where the run ignored a file under its own name", async () => {
    const runner = harness({
      records: [recordWith(SFTP_RECORD_FIELDS)],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        {
          kind: "fail",
          error: await sftpSharedNameError(),
          spendsMs: ATTEMPT_PEER_WAIT_MS,
        },
      ],
    });
    const [entry] = await tickManagedSchedules(runner.seams);
    expect(entry.disposition).toBe("failed");
    expect(runner.advances[0].advance.schedule).toMatchObject({
      consecutiveMisses: 0,
    });
  });

  test("leaves the run's own no-show bookkeeping to the run", async () => {
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: noShowScript(),
    });

    await tickManagedSchedules(runner.seams);

    expect(runner.advances[0].advance.lastRun).toBeUndefined();
  });
});

describe("a window whose run raised a standing condition", () => {
  test("the window's own write records the persist failure the run could not save", async () => {
    // The window that counts no miss at all: a store failure spanning the
    // rotation write and the run's best-effort bookkeeping write, recovering in
    // time to answer this one, would otherwise advance the plan past a window
    // that neither ran nor recorded anything.
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        {
          kind: "fail",
          error: new RotationPersistError(
            at("2026-01-06T14:05:00.000Z"),
            new Error("the store refused the rotation"),
          ),
        },
      ],
    });

    await tickManagedSchedules(runner.seams);

    expect(runner.advances[0].advance.standingCondition).toEqual({
      since: "2026-01-06T14:00:00.000Z",
      kind: "storage",
    });
    expect(runner.stored.get(record.id)?.standingCondition).toEqual({
      since: "2026-01-06T14:00:00.000Z",
      kind: "storage",
    });
  });

  test("a partner that could not save the secret this side saved is recorded the same way, and ends the window", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        {
          kind: "fail",
          error: new PartnerSecretNotSavedError({
            cause: new PeerAbortError(
              undefined,
              NEXT_SECRET_STORE_FAILED_ABORT_REASON,
            ),
            keptNextSecret: true,
          }),
        },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(1);
    expect(entry.disposition).toBe("failed");
    expect(runner.stored.get(record.id)?.standingCondition).toEqual({
      since: "2026-01-06T14:00:00.000Z",
      kind: "partner-storage",
    });
  });

  test("a partner save failure after the run stored its own next secret is recorded against that secret", async () => {
    const record = recordWith();
    const nextSecret = generateSharedSecret();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        {
          kind: "fail",
          error: new PartnerSecretNotSavedError({
            cause: new PeerAbortError(
              undefined,
              NEXT_SECRET_STORE_FAILED_ABORT_REASON,
            ),
            keptNextSecret: true,
          }),
          storesSecret: nextSecret,
        },
      ],
    });

    await tickManagedSchedules(runner.seams);

    expect(runner.advances[0].advance.evidenceSharedSecret).toBe(nextSecret);
    expect(runner.stored.get(record.id)?.standingCondition).toEqual({
      since: "2026-01-06T14:00:00.000Z",
      kind: "partner-storage",
    });
    expect(runner.stored.get(record.id)?.schedule?.nextWindow).toBe(
      "2026-01-13T14:00:00.000Z",
    );
  });

  test("a partner save failure is not recorded over a re-invite that landed after the run stored its secret", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        {
          kind: "fail",
          error: new PartnerSecretNotSavedError({
            cause: new PeerAbortError(
              undefined,
              NEXT_SECRET_STORE_FAILED_ABORT_REASON,
            ),
            keptNextSecret: true,
          }),
          storesSecret: generateSharedSecret(),
        },
      ],
      writeAfterFailedAttempt: (held) =>
        applyManagedExchangeReinviteRotation(
          runnableManagedExchangeOrRefuse(held),
          {
            sharedSecret: generateSharedSecret(),
            expires: null,
            signalingServer: { host: "signaling.example.org" },
          },
          TEST_RETIRED,
        ),
    });

    await tickManagedSchedules(runner.seams);

    expect(runner.advances[0].advance.standingCondition).toEqual({
      since: "2026-01-06T14:00:00.000Z",
      kind: "partner-storage",
    });
    const after = runner.stored.get(record.id);
    expect(after?.standingCondition).toEqual(NO_STANDING_CONDITION);
    expect(after?.schedule?.nextWindow).toBe("2026-01-13T14:00:00.000Z");
  });

  test("a handshake that failed closed is recorded the same way", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        {
          kind: "fail",
          error: new ConnectionError(
            "could not verify the partner",
            "security",
          ),
        },
      ],
    });

    await tickManagedSchedules(runner.seams);

    expect(runner.stored.get(record.id)?.standingCondition).toMatchObject({
      kind: "auth",
    });
  });

  test("a handshake refusal behind a transport wrap is recorded the same way", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        {
          kind: "fail",
          error: new ConnectionError("the message send failed", "transport", {
            cause: new AuthenticationError("could not verify the partner"),
          }),
        },
      ],
    });

    await tickManagedSchedules(runner.seams);

    expect(runner.stored.get(record.id)?.standingCondition).toMatchObject({
      kind: "auth",
    });
  });

  test("a failure past the data-exchange boundary records none", async () => {
    // The same boundary the attempt's own stamp applies: past it the handshake
    // is not what failed.
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        {
          kind: "fail",
          error: new ConnectionError("the connection dropped", "security"),
          startsDataExchange: true,
        },
      ],
    });

    await tickManagedSchedules(runner.seams);

    expect(runner.advances[0].advance.standingCondition).toBeUndefined();
    expect(runner.stored.get(record.id)?.standingCondition).toEqual(
      NO_STANDING_CONDITION,
    );
  });

  test("a window nobody arrived in records none", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: noShowScript(),
    });

    await tickManagedSchedules(runner.seams);

    expect(runner.advances[0].advance.standingCondition).toBeUndefined();
  });
});

describe("a window of an exchange that signs, whose run could not sign or check the partner's signing", () => {
  // Each stops the same way on every attempt until the operator or the
  // partner changes how the exchange signs, so the window ends at the first
  // attempt; and none is a handshake that failed closed, so none raises the
  // standing condition that asks for a new invitation.
  test.each([
    [
      "this browser holds no identity under the exchange's fingerprint",
      new ManagedSigningIdentityMissingError(`${"S".repeat(42)}A`),
    ],
    [
      "the partner presented no certificate",
      new ReceiptVerificationError(PARTNER_CERTIFICATE_REFUSAL_MESSAGES.absent),
    ],
    [
      "the partner's certificate is not the one pinned",
      new ReceiptVerificationError(
        PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent,
      ),
    ],
  ])("%s: one attempt, and no standing condition", async (_name, error) => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [{ kind: "fail", error }],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(1);
    expect(entry.disposition).toBe("failed");
    expect(runner.advances[0].advance.standingCondition).toBeUndefined();
    expect(runner.stored.get(record.id)?.standingCondition).toEqual(
      NO_STANDING_CONDITION,
    );
  });
});

describe("a window whose run refused the data channel the partner opened", () => {
  // The partner's software opens its channel the same way at every window, so
  // the window ends at the first attempt and raises no standing condition.
  test("one attempt, and no standing condition", async () => {
    const record = recordWith();
    const cause = { kind: "partner-channel-not-reliable" } as const;
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        {
          kind: "fail",
          error: markFailureCause(
            new ConnectionError(failureCauseSentence(cause), "protocol"),
            cause,
          ),
        },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(1);
    expect(entry.disposition).toBe("failed");
    expect(runner.advances[0].advance.standingCondition).toBeUndefined();
    expect(runner.stored.get(record.id)?.standingCondition).toEqual(
      NO_STANDING_CONDITION,
    );
  });
});

describe("a window whose SFTP sign-in failed", () => {
  const OPENS_AT = "2026-01-06T14:00:00.000Z";
  const refused = () => new BrowserSshAuthenticationRefusedError("ana");
  const serverEnded = () =>
    new BrowserSshSignInUnfinishedError("ana", "key", { serverEnded: true });
  const ended = () => new BrowserSshSignInUnfinishedError("ana", "key");
  const timedOut = () =>
    new BrowserSshSignInUnfinishedError("ana", "key", { timedOutMs: 30_000 });
  const noPassword = () => new BrowserSshPasswordNotOfferedError("ana");
  const missing = () => new ManagedSftpSignInMissingError();
  const keyUnusable = () =>
    new BrowserSshSignInKeyUnusableError({ cause: new Error("cannot sign") });
  const fail = (error: Error): AttemptScript => [{ kind: "fail", error }];

  /** A runner over `record` whose every failed attempt stamps the record as
   * the run itself does. */
  function stampedRunner(
    record: ManagedExchangeRecord,
    script: AttemptScript,
    rest: Partial<Parameters<typeof harness>[0]> = {},
  ): Harness {
    let attemptsStamped = 0;
    const runner = harness({
      records: [record],
      startAt: OPENS_AT,
      script,
      writeAfterFailedAttempt: (held) => {
        const step = script[Math.min(attemptsStamped, script.length - 1)];
        attemptsStamped += 1;
        if (step.kind !== "fail") return held;
        const atMs = runner.nowMs();
        const lastRun = rerunFailureLastRun(step.error, atMs, false, false);
        return lastRun === undefined
          ? held
          : applyManagedExchangeLastRun(held, lastRun, atMs, atMs);
      },
      ...rest,
    });
    return runner;
  }

  /** The notice the window that `entry` ended earns. */
  const noticeOf = (
    runner: Harness,
    id: string,
    entry: ManagedScheduleTickEntry,
  ) =>
    betweenVisitNotice({
      record: runner.stored.get(id)!,
      local: undefined,
      caughtUpMisses: entry.caughtUpMisses,
      disposition: entry.disposition,
      now: runner.nowMs(),
    });

  test.each([
    ["the server refused", refused, "sftp-sign-in"],
    ["the server ended", serverEnded, "sftp-sign-in"],
    ["the server took no password for", noPassword, "sftp-sign-in"],
    ["this browser could not sign", keyUnusable, "sftp-sign-in-key-unusable"],
    ["had no key or password for", missing, "sftp-sign-in-missing"],
  ] as const)(
    "a sign-in %s gets one attempt",
    async (_, error, failureKind) => {
      const record = recordWith(SFTP_RECORD_FIELDS);
      const runner = stampedRunner(record, [
        ...fail(error()),
        ...noShowScript(),
      ]);

      const [entry] = await tickManagedSchedules(runner.seams);

      expect(entry.attempts).toBe(1);
      expect(entry.disposition).toBe("failed");
      expect(runner.stored.get(record.id)?.lastRun?.failureKind).toBe(
        failureKind,
      );
    },
  );

  test("a server that sent too much ends the window at one attempt", async () => {
    const record = recordWith(SFTP_RECORD_FIELDS);
    const runner = stampedRunner(record, [
      ...fail(new BrowserSshUnreadLimitError(1)),
      ...noShowScript(),
    ]);

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 1, disposition: "failed" });
    expect(runner.stored.get(record.id)?.lastRun?.failureKind).toBe(
      "sftp-server-sent-too-much",
    );
  });

  test.each([
    ["at the first attempt", [], false],
    ["after an attempt that found no partner", noShowScript(), false],
    ["at a reconnect once data was exchanged", [], true],
  ] as const)(
    "a changed server key %s ends the window, counts no miss, notifies, and leaves the schedule on",
    async (_, before, dataExchangeStarted) => {
      const record = recordWith({
        ...SFTP_RECORD_FIELDS,
        schedule: { ...weekly, consecutiveMisses: 1 },
      });
      const runner = stampedRunner(record, [
        ...before,
        {
          kind: "fail",
          error: changedHostKeyError(dataExchangeStarted),
          ...(dataExchangeStarted && { startsDataExchange: true as const }),
        },
        { kind: "succeed" },
      ]);

      const [entry] = await tickManagedSchedules(runner.seams);

      expect(entry.attempts).toBe(before.length + 1);
      expect(entry.disposition).toBe("failed");
      const stored = runner.stored.get(record.id);
      expect(stored?.lastRun?.failureKind).toBe("sftp-server-key-changed");
      expect(stored?.standingCondition).toEqual(NO_STANDING_CONDITION);
      expect(stored?.schedule).toMatchObject({
        consecutiveMisses: 1,
        nextWindow: "2026-01-13T14:00:00.000Z",
      });
      const notice = noticeOf(runner, record.id, entry);
      expect(notice?.kind).toBe("sftp-server-key-changed");
      expect(notice?.body).not.toMatch(/partner|re-invite/i);
    },
  );

  test.each([
    ["ended with the server not known to have ended it", ended],
    ["did not finish before the connect deadline", timedOut],
  ])(
    "a sign-in that %s gets one more attempt, paced, and no third",
    async (_, error) => {
      const record = recordWith(SFTP_RECORD_FIELDS);
      const runner = stampedRunner(record, fail(error()));

      const [entry] = await tickManagedSchedules(runner.seams);

      expect(entry.attempts).toBe(2);
      expect(entry.disposition).toBe("failed");
      expect(
        runner.attempts[1].startedAtMs - runner.attempts[0].startedAtMs,
      ).toBe(ATTEMPT_RATE_GAP_MS);
      expect(runner.stored.get(record.id)?.lastRun?.failureKind).toBe(
        "sftp-sign-in",
      );
    },
  );

  test("the second attempt can complete the window", async () => {
    const runner = stampedRunner(recordWith(SFTP_RECORD_FIELDS), [
      ...fail(ended()),
      { kind: "succeed" },
    ]);

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(2);
    expect(entry.disposition).toBe("succeeded");
  });

  test("a refusal at the second attempt ends the window", async () => {
    const runner = stampedRunner(recordWith(SFTP_RECORD_FIELDS), [
      ...fail(ended()),
      ...fail(refused()),
      ...noShowScript(),
    ]);

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(2);
  });

  test("a general connection failure in between does not start the count again", async () => {
    const runner = stampedRunner(recordWith(SFTP_RECORD_FIELDS), [
      ...fail(ended()),
      ...fail(new Error("the relay is down")),
      ...fail(ended()),
      { kind: "succeed" },
    ]);

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(3);
    expect(entry.disposition).toBe("failed");
  });

  test.each([
    ["with", stampedRunner],
    [
      "without",
      (record: ManagedExchangeRecord, script: AttemptScript) =>
        harness({ records: [record], startAt: OPENS_AT, script }),
    ],
  ])(
    "an attempt that waited for the partner starts the count again, %s the runs' entries stored",
    async (_, runnerOver) => {
      const runner = runnerOver(recordWith(SFTP_RECORD_FIELDS), [
        ...fail(ended()),
        ...noShowScript(),
        ...fail(ended()),
        ...fail(ended()),
        { kind: "succeed" },
      ]);

      const [entry] = await tickManagedSchedules(runner.seams);

      expect(entry.attempts).toBe(4);
      expect(entry.disposition).toBe("missed");
    },
  );

  /** An SFTP record whose runs inside the window, oldest first, were `runs`. */
  function recordAfter(
    ...runs: ReadonlyArray<Omit<ManagedExchangeLastRun, "at">>
  ): ManagedExchangeRecord {
    const recentRuns = runs
      .map((run, index) => ({
        at: `2026-01-06T14:0${index}:00.000Z`,
        ...run,
      }))
      .reverse();
    return recordWith({
      ...SFTP_RECORD_FIELDS,
      lastRun: recentRuns[0],
      recentRuns,
    });
  }
  const signInFailed = {
    outcome: "failed",
    failureKind: "sftp-sign-in",
  } as const;

  test.each([
    ["waited for the partner", { outcome: "missed" }, 2],
    ["completed", { outcome: "succeeded" }, 1],
    [
      "dropped its connection",
      { outcome: "failed", failureKind: "transport" },
      0,
    ],
    [
      "was a window this app was not running in",
      { outcome: "missed", appNotRunning: true },
      0,
    ],
  ] as const)(
    "after two failed sign-ins a person's run that %s leaves the window its attempts",
    async (_, later, attempts) => {
      const signedInSince = later.outcome === "succeeded" ? [signInFailed] : [];
      const runner = stampedRunner(
        recordAfter(signInFailed, signInFailed, later, ...signedInSince),
        fail(ended()),
        { startAt: "2026-01-06T14:05:00.000Z" },
      );

      const [entry] = await tickManagedSchedules(runner.seams);

      expect(entry.attempts).toBe(attempts);
    },
  );

  test("a sign-in entry stamped after the clock does not start the count again", async () => {
    const runner = stampedRunner(
      recordAfter(signInFailed, signInFailed, { outcome: "missed" }),
      fail(ended()),
      { startAt: "2026-01-06T14:01:30.000Z" },
    );

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(0);
  });

  test("the count holds where the store refused the runs' entries", async () => {
    const runner = harness({
      records: [recordWith(SFTP_RECORD_FIELDS)],
      startAt: OPENS_AT,
      script: fail(ended()),
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(2);
  });

  test("a page loaded again inside the window goes on with the count", async () => {
    const record = recordWith(SFTP_RECORD_FIELDS);
    const before = stampedRunner(record, fail(ended()), {
      stopAfterAttempts: 1,
    });
    const [stopped] = await tickManagedSchedules(before.seams);
    expect(stopped.skipped).toBe("stopped");

    const after = stampedRunner(before.stored.get(record.id)!, fail(ended()), {
      startAt: new Date(before.nowMs()).toISOString(),
    });
    const [entry] = await tickManagedSchedules(after.seams);

    expect(before.attempts.length + after.attempts.length).toBe(2);
    expect(entry.disposition).toBe("failed");
  });

  test("a page loaded again after the second failure makes no attempt and closes the window", async () => {
    const record = recordWith({
      ...SFTP_RECORD_FIELDS,
      lastRun: {
        at: "2026-01-06T14:02:00.000Z",
        outcome: "failed",
        failureKind: "sftp-sign-in",
      },
      recentRuns: ["14:02", "14:01"].map((time) => ({
        at: `2026-01-06T${time}:00.000Z`,
        outcome: "failed" as const,
        failureKind: "sftp-sign-in" as const,
      })),
    });
    const runner = stampedRunner(record, fail(ended()), {
      startAt: "2026-01-06T14:03:00.000Z",
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(0);
    expect(entry.disposition).toBe("failed");
    expect(runner.stored.get(record.id)?.schedule?.nextWindow).toBe(
      "2026-01-13T14:00:00.000Z",
    );
    expect(noticeOf(runner, record.id, entry)?.kind).toBe("sftp-sign-in");
  });

  /** `runner`'s ticks at `wakes` wakes a minute apart, over one memory of unwritten windows. */
  async function wakes(
    runner: Harness,
    count: number,
    unwritten: ManagedUnwrittenWindows,
  ): Promise<Array<ManagedScheduleTickEntry>> {
    const entries: Array<ManagedScheduleTickEntry> = [];
    for (let wake = 0; wake < count; wake += 1) {
      const [entry] = await tickManagedSchedules(
        runner.seams,
        new Set(),
        undefined,
        unwritten,
      );
      entries.push(entry);
      runner.advanceClock(60_000);
    }
    return entries;
  }

  test.each([
    ["the server refused", refused, 1],
    ["the server ended", serverEnded, 1],
    ["this browser could not sign", keyUnusable, 1],
    ["ended with the server not known to have ended it", ended, 2],
  ] as const)(
    "over a store that refuses writes, a sign-in %s keeps its bound for the window",
    async (_, error, attempts) => {
      const record = recordWith(SFTP_RECORD_FIELDS);
      const unwritten: ManagedUnwrittenWindows = new Map();
      const refusing = (held: ManagedExchangeRecord) =>
        harness({
          records: [held],
          startAt: OPENS_AT,
          script: fail(error()),
          failAdvanceFor: held.id,
        });
      const runner = refusing(record);

      const entries = await wakes(runner, 10, unwritten);

      expect(runner.attempts).toHaveLength(attempts);
      expect(entries.map(({ skipped }) => skipped)).toEqual(
        Array(10).fill("bookkeeping-failed"),
      );
      expect(entries.at(-1)).toMatchObject({
        attempts: 0,
        disposition: "failed",
      });

      const other = refusing(recordWith(SFTP_RECORD_FIELDS));
      await wakes(other, 10, unwritten);
      expect(other.attempts).toHaveLength(attempts);
    },
  );

  test("the window after one whose store refused writes starts at zero", async () => {
    const record = recordWith(SFTP_RECORD_FIELDS);
    const unwritten: ManagedUnwrittenWindows = new Map();
    const options: Parameters<typeof harness>[0] = {
      records: [record],
      startAt: OPENS_AT,
      script: fail(ended()),
      failAdvanceFor: record.id,
    };
    const runner = harness(options);
    await wakes(runner, 10, unwritten);
    expect(runner.attempts).toHaveLength(2);

    delete options.failAdvanceFor;
    runner.advanceClock(at("2026-01-13T14:00:00.000Z") - runner.nowMs());
    await wakes(runner, 10, unwritten);

    expect(runner.attempts).toHaveLength(4);

    expect(unwritten.size).toBe(0);
  });

  test("a store that takes writes again closes the window with the failure, once", async () => {
    const record = recordWith(SFTP_RECORD_FIELDS);
    const unwritten: ManagedUnwrittenWindows = new Map();
    const options: Parameters<typeof harness>[0] = {
      records: [record],
      startAt: OPENS_AT,
      script: fail(refused()),
      failAdvanceFor: record.id,
    };
    const runner = harness(options);
    await wakes(runner, 3, unwritten);
    expect(runner.stored.get(record.id)?.lastRun).toBeUndefined();

    delete options.failAdvanceFor;
    const [entry] = await wakes(runner, 1, unwritten);

    expect(runner.attempts).toHaveLength(1);
    const stored = runner.stored.get(record.id);
    expect(stored?.recentRuns).toEqual([{ at: OPENS_AT, ...signInFailed }]);
    expect(stored?.schedule?.nextWindow).toBe("2026-01-13T14:00:00.000Z");
    expect(noticeOf(runner, record.id, entry)?.kind).toBe("sftp-sign-in");
  });

  test("a window write refused after the run's entry landed does not list the run twice", async () => {
    const record = recordWith(SFTP_RECORD_FIELDS);
    const unwritten: ManagedUnwrittenWindows = new Map();
    const before = stampedRunner(record, fail(refused()), {
      failAdvanceFor: record.id,
    });
    await wakes(before, 1, unwritten);

    const after = stampedRunner(
      before.stored.get(record.id)!,
      fail(refused()),
      { startAt: new Date(before.nowMs()).toISOString() },
    );
    const [entry] = await wakes(after, 1, unwritten);

    expect(after.attempts).toHaveLength(0);
    expect(entry.disposition).toBe("failed");
    expect(after.stored.get(record.id)?.recentRuns).toHaveLength(1);
  });

  test("a record that cannot be read after a failed sign-in ends the window", async () => {
    const record = recordWith(SFTP_RECORD_FIELDS);
    const unwritten: ManagedUnwrittenWindows = new Map();
    const runner = harness({
      records: [record],
      startAt: OPENS_AT,
      script: fail(ended()),
    });
    const { readRecord } = runner.seams;
    runner.seams.readRecord = (id) =>
      runner.attempts.length === 1
        ? Promise.reject(new Error("the store refused the read"))
        : readRecord(id);

    const [unread, written] = await wakes(runner, 2, unwritten);

    expect(unread.skipped).toBe("bookkeeping-failed");
    expect(written).toMatchObject({ attempts: 0, disposition: "failed" });
    expect(runner.attempts).toHaveLength(1);
    expect(runner.stored.get(record.id)?.recentRuns).toEqual([
      { at: OPENS_AT, ...signInFailed },
    ]);
  });

  test("a success another run stored ends the wait for the refused write", async () => {
    const record = recordWith({
      ...SFTP_RECORD_FIELDS,
      schedule: { ...weekly, consecutiveMisses: 1 },
    });
    const unwritten: ManagedUnwrittenWindows = new Map();
    const options: Parameters<typeof harness>[0] = {
      records: [record],
      startAt: OPENS_AT,
      script: fail(refused()),
      failAdvanceFor: record.id,
    };
    const runner = harness(options);
    await wakes(runner, 1, unwritten);
    const atMs = runner.nowMs();
    runner.stored.set(
      record.id,
      applyManagedExchangeLastRun(
        runner.stored.get(record.id)!,
        { at: new Date(atMs).toISOString(), outcome: "succeeded" },
        atMs,
        atMs,
      ),
    );

    delete options.failAdvanceFor;
    const [entry] = await wakes(runner, 1, unwritten);

    expect(entry.attempts).toBe(0);
    expect(runner.attempts).toHaveLength(1);
    expect(runner.stored.get(record.id)).toMatchObject({
      lastRun: { outcome: "succeeded" },
      schedule: {
        nextWindow: "2026-01-13T14:00:00.000Z",
        consecutiveMisses: 0,
      },
    });
    expect(unwritten.size).toBe(0);
  });

  describe("a schedule a person changes inside the open window", () => {
    /** `record` with its schedule turned off and on again, or widened. */
    const changed = (
      record: ManagedExchangeRecord,
      change: "re-entered" | "widened",
      nowMs: number,
    ): ManagedExchangeRecord => {
      const schedule = record.schedule!;
      const fields = scheduleEntryFieldsFrom(schedule);
      return {
        ...record,
        schedule:
          change === "re-entered"
            ? buildScheduleFromEntry(fields, nowMs)
            : buildScheduleFromEntry(
                { ...fields, windowHours: 5 },
                nowMs,
                schedule,
              ),
      };
    };

    test.each(["re-entered", "widened"] as const)(
      "%s after a refusal, gets an attempt in it",
      async (change) => {
        const record = recordWith(SFTP_RECORD_FIELDS);
        const unwritten: ManagedUnwrittenWindows = new Map();
        const runner = stampedRunner(record, fail(refused()));
        await wakes(runner, 1, unwritten);
        runner.stored.set(
          record.id,
          changed(runner.stored.get(record.id)!, change, runner.nowMs()),
        );

        const [entry] = await wakes(runner, 1, unwritten);

        expect(entry.attempts).toBe(1);
        expect(runner.attempts).toHaveLength(2);
      },
    );

    test("widened while the refused write waits, gets an attempt in it", async () => {
      const record = recordWith(SFTP_RECORD_FIELDS);
      const unwritten: ManagedUnwrittenWindows = new Map();
      const options: Parameters<typeof harness>[0] = {
        records: [record],
        startAt: OPENS_AT,
        script: fail(refused()),
        failAdvanceFor: record.id,
      };
      const runner = harness(options);
      await wakes(runner, 1, unwritten);
      expect(unwritten.size).toBe(1);
      runner.stored.set(
        record.id,
        changed(runner.stored.get(record.id)!, "widened", runner.nowMs()),
      );

      delete options.failAdvanceFor;
      const [entry] = await wakes(runner, 1, unwritten);

      expect(entry.attempts).toBe(1);
      expect(unwritten.size).toBe(0);
    });

    test("after two failed sign-ins the record lists, gets none in it", async () => {
      const record = recordWith(SFTP_RECORD_FIELDS);
      const unwritten: ManagedUnwrittenWindows = new Map();
      const runner = stampedRunner(record, fail(ended()));
      await wakes(runner, 1, unwritten);
      runner.stored.set(
        record.id,
        changed(runner.stored.get(record.id)!, "re-entered", runner.nowMs()),
      );

      const [entry] = await wakes(runner, 1, unwritten);

      expect(entry).toMatchObject({ attempts: 0, disposition: "failed" });
      expect(runner.attempts).toHaveLength(2);
    });
  });

  test("an entry an edited backup stamped between two attempts does not start the count again", async () => {
    const record = recordWith({
      ...SFTP_RECORD_FIELDS,
      lastRun: { at: "2026-01-06T14:00:30.000Z", outcome: "missed" },
    });
    const runner = stampedRunner(record, fail(ended()), {
      startAt: "2026-01-06T14:00:10.000Z",
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(2);
  });

  test("the next window starts its own count, and its notice repeats the first one's tag", async () => {
    const record = recordWith(SFTP_RECORD_FIELDS);
    const runner = stampedRunner(record, fail(ended()));

    const [first] = await tickManagedSchedules(runner.seams);
    const told = noticeOf(runner, record.id, first);
    runner.advanceClock(at("2026-01-13T14:00:00.000Z") - runner.nowMs());
    const [second] = await tickManagedSchedules(runner.seams);

    expect(first.attempts).toBe(2);
    expect(second.attempts).toBe(2);
    expect(told?.title).toBe("Could not sign in to the SFTP server");
    expect(noticeOf(runner, record.id, second)?.tag).toBe(told?.tag);
  });
});

describe("a window whose run could not confirm a message write", () => {
  const cause = {
    kind: "message-write-unconfirmed",
    failure: "write-incomplete",
  } as const;
  const unconfirmed = () =>
    markFailureCause(new Error(failureCauseSentence(cause)), cause);

  /** A tick whose every attempt stamps the record as the run itself does. */
  async function tickStamped(script: AttemptScript) {
    const record = recordWith(SFTP_RECORD_FIELDS);
    let attemptsStamped = 0;
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script,
      writeAfterFailedAttempt: (held) => {
        const step = script[Math.min(attemptsStamped, script.length - 1)];
        attemptsStamped += 1;
        if (step.kind !== "fail") return held;
        const atMs = runner.nowMs();
        const lastRun = rerunFailureLastRun(step.error, atMs, false, false);
        if (lastRun === undefined) return held;
        return applyManagedExchangeLastRun(held, lastRun, atMs, atMs);
      },
    });
    const [entry] = await tickManagedSchedules(runner.seams);
    return { entry, runner, stored: runner.stored.get(record.id) };
  }

  test("one attempt, and the record still says so after the window", async () => {
    const { entry, runner, stored } = await tickStamped([
      { kind: "fail", error: unconfirmed() },
      ...noShowScript(),
    ]);

    expect(entry.attempts).toBe(1);
    expect(entry.disposition).toBe("failed");
    expect(runner.advances[0].advance.standingCondition).toBeUndefined();
    expect(stored?.lastRun?.failureKind).toBe("message-write-unconfirmed");
    expect(stored?.standingCondition).toEqual(NO_STANDING_CONDITION);
  });

  test("a failed authentication wrapping one raises the handshake's condition", async () => {
    const { entry, runner, stored } = await tickStamped([
      {
        kind: "fail",
        error: new AuthenticationError("key confirmation mismatch", {
          cause: unconfirmed(),
        }),
      },
    ]);

    expect(entry.attempts).toBe(1);
    expect(runner.advances[0].advance.standingCondition?.kind).toBe("auth");
    expect(stored?.lastRun?.failureKind).toBe("auth");
  });

  test("counts no miss after a no-show in the same window", async () => {
    const { entry, stored } = await tickStamped([
      ...noShowScript(),
      { kind: "fail", error: unconfirmed() },
    ]);

    expect(entry.attempts).toBe(2);
    expect(entry.disposition).toBe("failed");
    expect(stored?.schedule?.consecutiveMisses).toBe(0);
    expect(stored?.lastRun?.failureKind).toBe("message-write-unconfirmed");
  });

  test("a shared name is attempted again", async () => {
    const { entry } = await tickStamped([
      { kind: "fail", error: await sftpSharedNameError() },
    ]);

    expect(entry.attempts).toBeGreaterThan(1);
  });

  test("a folder holding another run's files is tried again a minute later", async () => {
    const { entry } = await tickStamped([
      {
        kind: "fail",
        error: new OtherRunFilesAtEntryError("the directory must be empty", {
          folders: ["/exchange"],
          fileNames: ["a-000001-9.json"],
          ignoredPastAgeMs: undefined,
        }),
      },
      { kind: "succeed" },
    ]);

    expect(entry.attempts).toBe(2);
    expect(entry.disposition).toBe("succeeded");
  });

  test("a window another run's files stopped throughout stores that kind, the age, and no name", async () => {
    const { entry, stored } = await tickStamped([
      {
        kind: "fail",
        error: new OtherRunFilesAtEntryError("the directory must be empty", {
          folders: ["/exchange"],
          fileNames: ["a-000001-9.json"],
          ignoredPastAgeMs: 3_600_000,
        }),
      },
    ]);

    expect(entry.disposition).toBe("failed");
    expect(stored?.schedule?.consecutiveMisses).toBe(0);
    expect(stored?.lastRun).toEqual({
      at: expect.any(String),
      outcome: "failed",
      failureKind: "other-run-files",
      filesIgnoredPastAgeMs: 3_600_000,
    });
    expect(JSON.stringify(stored?.recentRuns)).not.toContain("a-000001-9");
  });
});

describe("a window whose networks let no direct connection open", () => {
  const blocked = (): AttemptScript[number] => ({
    kind: "fail",
    error: markFailureCause(
      new ConnectionError("the connection did not open", "transport"),
      { kind: "no-direct-connection", relay: "none" },
    ),
  });
  const dropped = (): AttemptScript[number] => ({
    kind: "fail",
    error: new ConnectionError("the channel closed", "transport"),
  });

  /** `editAfter` holds the write another tab makes once the attempt of that
   * number has failed and its outcome is stamped. */
  async function tickStamped(
    script: AttemptScript,
    editAfter: Partial<
      Record<number, (record: ManagedExchangeRecord) => ManagedExchangeRecord>
    > = {},
    record = recordWith(),
  ) {
    let attemptsStamped = 0;
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script,
      writeAfterFailedAttempt: (held) => {
        const step = script[Math.min(attemptsStamped, script.length - 1)];
        attemptsStamped += 1;
        if (step.kind !== "fail") return held;
        const atMs = runner.nowMs();
        const lastRun = rerunFailureLastRun(step.error, atMs, false, false);
        const stamped =
          lastRun === undefined
            ? held
            : applyManagedExchangeLastRun(held, lastRun, atMs, atMs);
        return editAfter[attemptsStamped]?.(stamped) ?? stamped;
      },
    });
    const [entry] = await tickManagedSchedules(runner.seams);
    const stored = runner.stored.get(record.id);
    if (stored === undefined) throw new Error("expected the record");
    const notice = betweenVisitNotice({
      record: stored,
      local: undefined,
      caughtUpMisses: entry.caughtUpMisses,
      disposition: entry.disposition,
      now: runner.nowMs(),
    });
    return { entry, runner, stored, notice };
  }

  test("is tried again, and a later attempt can complete", async () => {
    const { entry } = await tickStamped([blocked(), { kind: "succeed" }]);
    expect(entry.attempts).toBe(2);
    expect(entry.disposition).toBe("succeeded");
  });

  test.each([
    ["to the close", [blocked()]],
    ["after a no-show", [...noShowScript(), blocked()]],
    ["then a no-show", [blocked(), ...noShowScript()]],
    ["then a dropped connection", [blocked(), dropped()]],
  ])(
    "%s counts no miss, keeps the cause and notifies",
    async (_name, script) => {
      const { entry, stored, notice } = await tickStamped(script);
      expect(entry.disposition).toBe("failed");
      expect(stored.schedule?.consecutiveMisses).toBe(0);
      expect(stored.lastRun).toEqual({
        at: expect.any(String),
        outcome: "failed",
        failureKind: "no-direct-connection",
        noDirectConnectionRelay: "none",
      });
      expect(notice?.kind).toBe("no-direct-connection");
    },
  );

  test("then a failure that ends the window leaves that failure's entry", async () => {
    const { entry, runner, stored } = await tickStamped([
      blocked(),
      { kind: "fail", error: new AuthenticationError("mismatch") },
    ]);
    expect(entry.attempts).toBe(2);
    expect(runner.advances[0].advance).not.toHaveProperty("lastRun");
    expect(stored.lastRun?.failureKind).toBe("auth");
  });

  const noShowToTheClose = (): AttemptScript[number] => ({
    kind: "fail",
    error: new PartnerNoShowError("timed out waiting for the other party"),
    spendsMs: 3 * 60 * 60 * 1000,
  });
  const settingsEdit =
    (edits: ManagedExchangeLocalEdits) => (held: ManagedExchangeRecord) =>
      applyManagedExchangeLocalEdits(held, edits);
  const changes: Array<
    [string, (record: ManagedExchangeRecord) => ManagedExchangeRecord]
  > = [
    ["this site's relay turned on", settingsEdit({ defaultRelayOn: true })],
    [
      "an own relay set",
      settingsEdit({
        ownRelay: { turn: ["turn:relay.example.org:3478"], stun: [] },
      }),
    ],
    [
      "the allowed relays changed",
      settingsEdit({ allowedRelays: ["relay.example.org"] }),
    ],
    [
      "a relay enrolled",
      (held) =>
        applyManagedExchangeRelayRegistrar(
          runnableManagedExchangeOrRefuse(held),
          { url: "https://relay.example.org", exchangeId: "riverbend" },
          held.sharedSecret,
        ),
    ],
    [
      "a re-invite",
      (held) =>
        parseManagedExchangeRecord({
          ...held,
          sharedSecret: generateSharedSecret(),
        }),
    ],
  ];

  test.each(
    changes.flatMap(([name, edit]) => [
      { name, edit, when: "between the attempts", after: 1 },
      { name, edit, when: "after the last attempt", after: 2 },
    ]),
  )("$name $when leaves the later entry", async ({ edit, after }) => {
    const { entry, runner, stored } = await tickStamped(
      [blocked(), noShowToTheClose()],
      { [after]: edit },
    );
    expect(entry.attempts).toBe(2);
    expect(runner.advances[0].advance).not.toHaveProperty("lastRun");
    expect(stored.lastRun?.outcome).toBe("missed");
  });

  test("an attempt stopped to enroll again at the stored registrar drops the entry", async () => {
    const enroll = (held: ManagedExchangeRecord) =>
      applyManagedExchangeRelayRegistrar(
        runnableManagedExchangeOrRefuse(held),
        { url: "https://relay.example.org", exchangeId: "riverbend" },
        held.sharedSecret,
      );
    const enrolled = enroll(recordWith());
    const { runner, stored } = await tickStamped(
      [
        blocked(),
        { kind: "fail", error: new ManagedRunStoppedError(enrolled.id) },
        ...noShowScript(),
      ],
      { 2: enroll },
      enrolled,
    );
    expect(stored.relayRegistrar).toEqual(enrolled.relayRegistrar);
    expect(stored.sharedSecret).toBe(enrolled.sharedSecret);
    expect(runner.advances[0].advance).not.toHaveProperty("lastRun");
    expect(stored.lastRun?.outcome).toBe("missed");
  });

  test("an edit that leaves the connection settings as they were keeps the cause", async () => {
    const { stored } = await tickStamped(
      [blocked(), ...noShowScript()],
      {
        1: settingsEdit({
          label: "Riverbend renamed",
          allowedRelays: ["relay.example.org"],
          defaultRelayOn: false,
        }),
      },
      recordWith(
        settingsEdit({ allowedRelays: ["relay.example.org"] })(recordWith()),
      ),
    );
    expect(stored.label).toBe("Riverbend renamed");
    expect(stored.lastRun?.failureKind).toBe("no-direct-connection");
  });

  test("a change before an attempt that fails the same way keeps that attempt's entry", async () => {
    const { stored } = await tickStamped(
      [blocked(), blocked(), ...noShowScript()],
      { 1: settingsEdit({ defaultRelayOn: true }) },
    );
    expect(stored.lastRun?.failureKind).toBe("no-direct-connection");
  });
});

describe("a window the single-writer lock was held through", () => {
  function refusal(record: ManagedExchangeRecord): AttemptScript[number] {
    return {
      kind: "fail",
      error: new ManagedExchangeLockUnavailableError(record.id),
    };
  }

  test("records neither an attempt nor a miss when every attempt to the close was refused", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [refusal(record)],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.disposition).toBe("unattempted");
    expect(entry.attempts).toBe(0);
    // Paced across the whole window rather than ending at the first refusal.
    expect(runner.attempts).toHaveLength(
      (3 * 60 * 60 * 1000) / ATTEMPT_RATE_GAP_MS,
    );
    expect(runner.nowMs()).toBe(at("2026-01-06T17:00:00.000Z"));
    expect(runner.advances).toHaveLength(1);
    expect(runner.advances[0].advance).toMatchObject({
      fromConsecutiveMisses: 0,
      schedule: {
        nextWindow: "2026-01-13T14:00:00.000Z",
        consecutiveMisses: 0,
      },
    });
    expect(runner.advances[0].advance.lastRun).toBeUndefined();
  });

  test("attempts again inside the same window after a refusal", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [refusal(record), { kind: "succeed" }],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 1, disposition: "succeeded" });
    expect(
      runner.attempts[1].startedAtMs - runner.attempts[0].startedAtMs,
    ).toBe(ATTEMPT_RATE_GAP_MS);
    expect(runner.advances).toHaveLength(1);
    expect(runner.advances[0].advance.schedule.consecutiveMisses).toBe(0);
  });

  test("does not spend the attempt cap on refusals", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        ...Array.from({ length: MAX_WINDOW_ATTEMPTS + 1 }, () =>
          refusal(record),
        ),
        { kind: "succeed" },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 1, disposition: "succeeded" });
    expect(runner.attempts).toHaveLength(MAX_WINDOW_ATTEMPTS + 2);
  });

  test("leaves the no-show waits around a refusal to count the window as missed", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [...noShowScript(), refusal(record), ...noShowScript()],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.disposition).toBe("missed");
    expect(entry.attempts).toBe(runner.attempts.length - 1);
    expect(runner.advances[0].advance.schedule).toMatchObject({
      nextWindow: "2026-01-13T14:00:00.000Z",
      consecutiveMisses: 1,
    });
    expect(runner.advances[0].advance.lastRun).toBeUndefined();
  });

  test("ends succeeded once the run that held the lock records its success inside the window", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [refusal(record)],
      // The other context's run completes while this attempt is refused.
      writeDuringAttempt: (held) =>
        applyManagedExchangeLastRun(
          held,
          { at: "2026-01-06T14:00:00.000Z", outcome: "succeeded" },
          at("2026-01-06T14:00:00.000Z"),
        ),
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 0, disposition: "succeeded" });
    expect(runner.attempts).toHaveLength(1);
    expect(runner.advances[0].advance.schedule).toMatchObject({
      nextWindow: "2026-01-13T14:00:00.000Z",
      consecutiveMisses: 0,
    });
  });

  /** A record already one miss into the count, refused the lock at its window,
   * driven to the wake after the refusal advanced past that window. */
  async function refusedThenWokenAgain(): Promise<{
    record: ManagedExchangeRecord;
    runner: Harness;
    wake: (concurrent?: ManagedExchangeRecord["lastRun"]) => Promise<void>;
  }> {
    const record = recordWith({
      schedule: { ...weekly, consecutiveMisses: 1 },
    });
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        {
          kind: "fail",
          error: new ManagedExchangeLockUnavailableError(record.id),
        },
      ],
    });
    await tickManagedSchedules(runner.seams);
    return {
      record,
      runner,
      wake: async (concurrent) => {
        const held = runner.stored.get(record.id);
        if (held === undefined) throw new Error("the record went missing");
        // The other context's run settles inside the window, AFTER the refusal
        // advanced past it -- the ordering the defect lives in.
        if (concurrent !== undefined)
          runner.stored.set(
            record.id,
            applyManagedExchangeLastRun(
              held,
              concurrent,
              Date.parse(concurrent.at),
            ),
          );
        runner.advanceClock(60 * 60 * 1000);
        await tickManagedSchedules(runner.seams);
      },
    };
  }

  test("credits the concurrent run that succeeded inside it", async () => {
    // The refusal advances the plan past a window whose run is still in flight,
    // so that run's bookkeeping is recorded in a window the walk no longer visits.
    // Uncredited, a success could not reset the count, and the two-miss
    // escalation would fire a window early.
    const { record, runner, wake } = await refusedThenWokenAgain();

    await wake({ at: "2026-01-06T14:40:00.000Z", outcome: "succeeded" });

    expect(runner.advances[1].advance).toMatchObject({
      fromNextWindow: "2026-01-13T14:00:00.000Z",
      fromConsecutiveMisses: 1,
      schedule: {
        nextWindow: "2026-01-13T14:00:00.000Z",
        consecutiveMisses: 0,
      },
    });
    expect(runner.stored.get(record.id)?.schedule?.consecutiveMisses).toBe(0);
  });

  test("stays exactly unattempted when no concurrent run recorded anything", async () => {
    const { record, runner, wake } = await refusedThenWokenAgain();

    await wake();

    // Neither an attempt nor a miss: the window is the other context's to
    // account for, and it accounted for nothing.
    expect(runner.advances).toHaveLength(1);
    expect(runner.stored.get(record.id)?.schedule).toMatchObject({
      nextWindow: "2026-01-13T14:00:00.000Z",
      consecutiveMisses: 1,
    });
  });
});

describe("an attempt this window's re-invite stopped", () => {
  test("ends that attempt, not the window, and the next attempt runs on the re-invite's secret", async () => {
    const record = recordWith();
    const reinvited = generateSharedSecret();
    let writes = 0;
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        { kind: "fail", error: new ManagedRunStoppedError(record.id) },
        { kind: "succeed" },
      ],
      // The re-invite lands while the stopped attempt unwinds.
      writeDuringAttempt: (held) => {
        writes += 1;
        if (writes > 1) return held;
        return parseManagedExchangeRecord({
          ...held,
          sharedSecret: reinvited,
        });
      },
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 2, disposition: "succeeded" });
    expect(runner.lockTurns).toEqual([record.id]);
    expect(runner.attempts[0].record.sharedSecret).toBe(record.sharedSecret);
    expect(runner.attempts[1].record.sharedSecret).toBe(reinvited);
  });

  test("ends the attempt alone where the page changed the SFTP username as it started", async () => {
    const record = recordWith(SFTP_RECORD_FIELDS);
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        { kind: "fail", error: new ManagedRunStoppedError(record.id) },
        { kind: "succeed" },
      ],
      writeDuringAttempt: (held) =>
        applyManagedExchangeLocalEdits(held, {
          sftpSettings: { username: "lakeside" },
        }),
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 2, disposition: "succeeded" });
    expect(
      runner.attempts.map(({ record: { exchangeFile } }) =>
        exchangeFile.connection.channel === "sftp"
          ? exchangeFile.connection.server.username
          : undefined,
      ),
    ).toEqual(["riverbend", "lakeside"]);
  });

  test("counts no miss for a window whose every attempt was stopped", async () => {
    const record = recordWith({
      schedule: { ...weekly, consecutiveMisses: 1 },
    });
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        {
          kind: "fail",
          error: new ManagedRunStoppedError(record.id),
          spendsMs: ATTEMPT_PEER_WAIT_MS,
        },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.disposition).toBe("unattempted");
    expect(runner.lockTurns).toHaveLength(entry.attempts);
    expect(runner.advances[0].advance.schedule).toMatchObject({
      nextWindow: "2026-01-13T14:00:00.000Z",
      consecutiveMisses: 1,
    });
    expect(runner.advances[0].advance.lastRun).toBeUndefined();
  });

  test("leaves a later no-show to count the window as missed", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        { kind: "fail", error: new ManagedRunStoppedError(record.id) },
        ...noShowScript(),
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.disposition).toBe("missed");
    expect(runner.advances[0].advance.schedule).toMatchObject({
      consecutiveMisses: 1,
    });
  });

  test("is followed by another where the schedule is still on, as after an answer whose write failed", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        { kind: "fail", error: new ManagedRunStoppedError(record.id) },
        { kind: "succeed" },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 2, disposition: "succeeded" });
    expect(runner.attempts[1].record.schedule).toEqual(record.schedule);
  });
});

describe("a wake while an earlier one is still occupying a window", () => {
  /** A second exchange whose window opens two hours after the first one's, so
   * one wake finds it not due and a later wake finds it open. */
  const laterWindow: ManagedExchangeSchedule = {
    anchor: "2026-01-06T16:00:00.000Z",
    intervalDays: 7,
    windowSeconds: 10_800,
    nextWindow: "2026-01-06T16:00:00.000Z",
    consecutiveMisses: 0,
  };

  test("runs the exchange whose window just opened, and does not re-enter the occupied one", async () => {
    const occupying = recordWith();
    const opening = recordWith({ schedule: laterWindow });
    const runner = harness({
      records: [occupying, opening],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [{ kind: "hang" }, { kind: "succeed" }],
    });
    // The registry the runtime passes across its wakes; the guard is what it
    // holds, not the wake.
    const inFlight = new Set<string>();

    const firstWake = tickManagedSchedules(runner.seams, inFlight);
    await runner.firstAttempt;
    runner.advanceClock(100 * 60 * 1000);
    const secondWake = await tickManagedSchedules(runner.seams, inFlight);

    const stillOccupying = secondWake.find(
      (entry) => entry.id === occupying.id,
    );
    const justOpened = secondWake.find((entry) => entry.id === opening.id);
    expect(stillOccupying).toMatchObject({ attempts: 0, skipped: "in-flight" });
    // The whole point: the second exchange's window is not lost to the first
    // one's occupancy, which can legitimately last the width of a window.
    expect(justOpened).toMatchObject({ attempts: 1, disposition: "succeeded" });
    expect(
      runner.attempts.filter((attempt) => attempt.id === occupying.id),
    ).toHaveLength(1);

    runner.releaseHangingAttempts();
    const firstEntries = await firstWake;
    expect(firstEntries[0]).toMatchObject({
      id: occupying.id,
      attempts: 1,
      disposition: "succeeded",
    });
    // The record leaves the registry when its tick settles, so the next wake
    // finds it available again.
    expect([...inFlight]).toEqual([]);
  });
});

describe("a window whose folder holds no input file", () => {
  const OPENS = at("2026-01-06T14:00:00.000Z");
  const CLOSES = at("2026-01-06T17:00:00.000Z");
  const MINUTE = 60_000;
  const NO_FILE: ManagedInputError["rejection"] = {
    reason: "acquire",
    cause: new ManagedInputFileMissingError(
      MANAGED_INPUT_FILE_NAME,
      "Riverbend",
    ),
  };
  const missingFile = () => new ManagedInputError(NO_FILE);
  const missing: ManagedInputLook = { kind: "missing" };
  const present = (size: number, lastModified = 1): ManagedInputLook => ({
    kind: "present",
    size,
    lastModified,
  });
  /** A runner whose first attempt finds no file and stamps that, as the run
   * does, and whose later attempts follow `then`. */
  function searching(
    options: {
      look?: (index: number) => ManagedInputLook;
      then?: AttemptScript;
      startAt?: string;
    } = {},
  ) {
    const record = recordWith();
    let ended = 0;
    const runner = harness({
      records: [record],
      startAt: options.startAt ?? "2026-01-06T14:00:00.000Z",
      script: [
        { kind: "fail", error: missingFile() },
        ...(options.then ?? [{ kind: "succeed" as const }]),
      ],
      look: options.look,
      writeAfterFailedAttempt: (held) => {
        ended += 1;
        return ended === 1
          ? applyManagedExchangeLastRun(
              held,
              managedInputLastRun(NO_FILE, runner.nowMs()),
              runner.nowMs(),
            )
          : held;
      },
    });
    return { record, runner };
  }

  test("goes on looking a minute at a time and runs once the file is there and unchanged", async () => {
    const { record, runner } = searching({
      look: (index) => (index < 3 ? missing : present(100)),
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({
      attempts: 2,
      disposition: "succeeded",
      runAt: new Date(OPENS + 5 * MINUTE).toISOString(),
    });
    expect(entry.metByAnotherRun).toBeUndefined();
    expect(runner.looksAt).toEqual(
      [1, 2, 3, 4, 5].map((minutes) => OPENS + minutes * MINUTE),
    );
    expect(runner.attempts[1]).toMatchObject({
      startedAtMs: OPENS + 5 * MINUTE,
      source: { kind: "folder", attendance: "unattended" },
    });
    expect(runner.inputMissing).toEqual([
      { id: record.id, closesAtMs: CLOSES },
    ]);
  });

  test("does not run a file that is still growing or being written", async () => {
    const looks = [
      present(100),
      present(200),
      present(200, 2),
      missing,
      present(300, 3),
      present(300, 3),
    ];
    const { runner } = searching({ look: (index) => looks[index] });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.disposition).toBe("succeeded");
    expect(runner.looksAt).toHaveLength(looks.length);
    expect(runner.attempts).toHaveLength(2);
  });

  test("records the missing file, and no miss, where the window closes without it", async () => {
    const { record, runner } = searching();

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 1, disposition: "failed" });
    expect(runner.nowMs()).toBe(CLOSES);
    expect(runner.inputMissing).toHaveLength(1);
    expect(runner.advances).toHaveLength(1);
    expect(runner.advances[0].advance.schedule).toMatchObject({
      nextWindow: "2026-01-13T14:00:00.000Z",
      consecutiveMisses: 0,
    });
    expect(runner.advances[0].advance.lastRun).toBeUndefined();
    expect(runner.stored.get(record.id)?.lastRun).toEqual({
      at: "2026-01-06T14:00:00.000Z",
      outcome: "failed",
      failureKind: "input",
      missingInput: true,
    });
  });

  test("tells of it once where the file is there for one attempt and gone at the next", async () => {
    const { runner } = searching({
      look: (index) => (index < 2 ? present(100) : missing),
      then: [{ kind: "fail", error: missingFile() }],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 2, disposition: "failed" });
    expect(runner.inputMissing).toHaveLength(1);
  });

  test.each([
    ["lacks the agreed columns", present(100)],
    ["cannot be read", { kind: "unreadable" } as const],
  ])("ends at the attempt where the file that arrives %s", async (_, look) => {
    const { runner } = searching({
      look: () => look,
      then: [
        {
          kind: "fail",
          error: new ManagedInputError({
            reason: "acquire",
            cause: new Error("unusable"),
          }),
        },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 2, disposition: "failed" });
    expect(runner.nowMs()).toBe(OPENS + 2 * MINUTE);
  });

  test("a runtime started again inside the window goes on looking and tells of nothing twice", async () => {
    const lastRun = managedInputLastRun(NO_FILE, OPENS);
    const runner = harness({
      records: [recordWith({ lastRun })],
      startAt: "2026-01-06T15:00:00.000Z",
      script: [{ kind: "succeed" }],
      look: () => present(100),
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 1, disposition: "succeeded" });
    expect(runner.looksAt).toHaveLength(2);
    expect(runner.inputMissing).toEqual([]);
  });

  test("an earlier window's missing file does not keep this one from its first attempt", async () => {
    const runner = harness({
      records: [
        recordWith({
          lastRun: managedInputLastRun(NO_FILE, at("2025-12-30T14:00:00.000Z")),
        }),
      ],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [{ kind: "succeed" }],
    });

    await tickManagedSchedules(runner.seams);

    expect(runner.looksAt).toEqual([]);
    expect(runner.attempts[0].startedAtMs).toBe(OPENS);
  });

  test("is no miss where it closes without the file after an attempt that found no partner", async () => {
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [...noShowScript(), { kind: "fail", error: missingFile() }],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 2, disposition: "failed" });
    expect(runner.nowMs()).toBe(CLOSES);
    expect(runner.advances[0].advance.schedule.consecutiveMisses).toBe(0);
  });

  describe("and a run by hand is recorded meanwhile", () => {
    async function withRunByHand(
      byHand: (atMs: number) => ManagedExchangeLastRun | undefined,
      arrives = false,
    ) {
      const { record, runner } = searching({
        look: (index) => {
          const held = runner.stored.get(record.id);
          const lastRun = byHand(runner.nowMs());
          if (index === 1 && held !== undefined && lastRun !== undefined)
            runner.stored.set(
              record.id,
              applyManagedExchangeLastRun(held, lastRun, runner.nowMs()),
            );
          return arrives && index > 3 ? present(100) : missing;
        },
      });
      const [entry] = await tickManagedSchedules(runner.seams);
      return { entry, runner };
    }

    test("one that succeeded meets the window", async () => {
      const { entry, runner } = await withRunByHand((atMs) => ({
        at: new Date(atMs).toISOString(),
        outcome: "succeeded",
      }));

      expect(entry).toMatchObject({
        attempts: 1,
        disposition: "succeeded",
        runAt: runner.stored.get(entry.id)?.lastRun?.at,
        metByAnotherRun: true,
      });
      expect(runner.looksAt).toHaveLength(2);
    });

    describe.each<[string, (atMs: number) => ManagedExchangeLastRun]>([
      [
        "failed",
        (atMs) => ({
          at: new Date(atMs).toISOString(),
          outcome: "failed",
          failureKind: "auth",
        }),
      ],
      [
        "found no partner",
        (atMs) => ({ at: new Date(atMs).toISOString(), outcome: "missed" }),
      ],
      ["found no file either", (atMs) => managedInputLastRun(NO_FILE, atMs)],
    ])("one that %s leaves the search going", (_what, byHand) => {
      test("to run once the file arrives", async () => {
        const { entry, runner } = await withRunByHand(byHand, true);

        expect(entry).toMatchObject({ attempts: 2, disposition: "succeeded" });
        expect(entry.metByAnotherRun).toBeUndefined();
        expect(runner.looksAt).toHaveLength(6);
      });

      test("to fail for the missing file at the close", async () => {
        const { entry, runner } = await withRunByHand(byHand);

        expect(entry).toMatchObject({ attempts: 1, disposition: "failed" });
        expect(runner.nowMs()).toBe(CLOSES);
        expect(runner.inputMissing).toHaveLength(1);
        expect(runner.advances[0].advance.schedule.consecutiveMisses).toBe(0);
        expect(runner.stored.get(entry.id)?.lastRun).toEqual(
          byHand(OPENS + 2 * MINUTE),
        );
      });
    });

    test("one that succeeded after the last look meets the window", async () => {
      const { record, runner } = searching();
      const endedAt = new Date(CLOSES - 1).toISOString();
      const delay = runner.seams.delay;
      runner.seams.delay = async (ms) => {
        const held = runner.stored.get(record.id);
        if (runner.nowMs() + ms >= CLOSES && held !== undefined)
          runner.stored.set(
            record.id,
            applyManagedExchangeLastRun(
              held,
              { at: endedAt, outcome: "succeeded" },
              CLOSES - 1,
            ),
          );
        await delay(ms);
      };

      const [entry] = await tickManagedSchedules(runner.seams);

      expect(entry).toMatchObject({
        disposition: "succeeded",
        runAt: endedAt,
        metByAnotherRun: true,
      });
    });
  });
});

describe("catch-up on wake", () => {
  test("counts every elapsed window and persists that before any attempt", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-27T14:30:00.000Z",
      script: [{ kind: "succeed" }],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    // Windows 0, 1 and 2 elapsed unattempted; window 3 (27 January) is open.
    expect(entry.caughtUpMisses).toBe(3);
    expect(runner.order).toEqual(["advance", "attempt", "advance"]);
    expect(runner.advances[0].advance).toMatchObject({
      fromNextWindow: "2026-01-06T14:00:00.000Z",
      fromConsecutiveMisses: 0,
      schedule: {
        nextWindow: "2026-01-27T14:00:00.000Z",
        consecutiveMisses: 3,
      },
      lastRun: {
        at: "2026-01-20T17:00:00.000Z",
        outcome: "missed",
        appNotRunning: true,
      },
    });
    // The run then resets the count the elapsed windows built.
    expect(runner.advances[1].advance.schedule).toMatchObject({
      nextWindow: "2026-02-03T14:00:00.000Z",
      consecutiveMisses: 0,
    });
  });

  test("a window passed with no folder chosen is not recorded as one this app was not running in", async () => {
    const runner = harness({
      records: [recordWith({ workingDirectoryHandle: undefined })],
      startAt: "2026-01-08T14:30:00.000Z",
    });

    await tickManagedSchedules(runner.seams);

    expect(runner.advances[0].advance.schedule.consecutiveMisses).toBe(1);
    expect(runner.advances[0].advance.lastRun).toEqual({
      at: "2026-01-06T17:00:00.000Z",
      outcome: "missed",
    });
  });

  describe("a window missed before an attended run that failed", () => {
    const wake = async (
      record: ManagedExchangeRecord,
      startAt: string,
    ): Promise<{
      stored: ManagedExchangeRecord;
      kind?: string;
      title?: string;
      body?: string;
    }> => {
      const runner = harness({ records: [record], startAt });
      const [entry] = await tickManagedSchedules(runner.seams);
      expect(entry).toMatchObject({ caughtUpMisses: 1, attempts: 0 });
      const stored = runner.stored.get(record.id);
      if (stored === undefined) throw new Error("expected the record");
      const notice = betweenVisitNotice({
        record: stored,
        local: undefined,
        caughtUpMisses: entry.caughtUpMisses,
        now: runner.nowMs(),
      });
      return {
        stored,
        kind: notice?.kind,
        title: notice?.title,
        body: notice?.body,
      };
    };
    const missedThenFailed = (
      failureKind: "partner-data-unusable" | "other-run-files",
    ): ManagedExchangeRecord =>
      recordWith({
        ...SFTP_RECORD_FIELDS,
        schedule: { ...weekly, nextWindow: "2026-07-21T14:00:00.000Z" },
        lastRun: {
          at: "2026-07-22T10:00:00.000Z",
          outcome: "failed",
          failureKind,
        },
      });

    test.each([
      [
        "partner-data-unusable",
        `Your records were sent on ${dateTimeLabel(new Date("2026-07-22T10:00:00.000Z"))}, ` +
          "but there is no result. Contact your partner: the usual cause is " +
          "their software or settings. The next scheduled run, on " +
          `${dateTimeLabel(new Date("2026-07-28T14:00:00.000Z"))}, sends ` +
          "your records again.",
      ],
      [
        "other-run-files",
        "Files from another run were in the exchange folder on the server, " +
          "so this run stopped. Open this app and run the exchange from its " +
          "page: if the files are still there, the run stops again, names " +
          "them, and says what to do.",
      ],
    ] as const)("notifies of the %s run", async (failureKind, text) => {
      const { body } = await wake(
        missedThenFailed(failureKind),
        "2026-07-22T12:00:00.000Z",
      );
      expect(body).toBe(`Riverbend quarterly: ${text}`);
    });

    test.each(
      Object.entries(MANAGED_FAILURE_TIER_EVIDENCE).flatMap(
        ([tier, [{ lastRun }]]) =>
          tier !== "none" &&
          managedFailureNotified(tier as ManagedFailedTier, "failure") &&
          lastRun !== undefined
            ? [{ tier, lastRun }]
            : [],
      ),
    )(
      "a $tier run is notified as after its own window, not as a plain miss",
      async ({ tier, lastRun }) => {
        const { stored, kind, body } = await wake(
          recordWith({
            schedule: { ...weekly, nextWindow: "2026-07-21T14:00:00.000Z" },
            lastRun: { ...lastRun, at: "2026-07-22T10:00:00.000Z" },
          }),
          "2026-07-22T12:00:00.000Z",
        );
        expect(kind).toBe(tier);
        expect(body).not.toMatch(/no action is needed/i);
        expect(body).toBe(
          betweenVisitNotice({
            record: stored,
            local: undefined,
            caughtUpMisses: 0,
            disposition: "failed",
            now: at("2026-07-22T12:00:00.000Z"),
          })?.body,
        );
      },
    );

    test("a failed run at the miss threshold is notified first, and the next miss gives the coordination prompt", async () => {
      const first = await wake(
        recordWith({
          schedule: {
            ...weekly,
            nextWindow: "2026-07-21T14:00:00.000Z",
            consecutiveMisses: 1,
          },
          lastRun: {
            at: "2026-07-22T10:00:00.000Z",
            outcome: "failed",
            failureKind: "input",
          },
        }),
        "2026-07-22T12:00:00.000Z",
      );
      expect(first.stored.schedule?.consecutiveMisses).toBe(2);
      expect(first.kind).toBe("input");
      const next = await wake(first.stored, "2026-07-29T12:00:00.000Z");
      expect(next.kind).toBe("repeated-misses");
    });

    test("a window missed over an unexplained failure still standing is the plain miss, then the coordination prompt", async () => {
      const first = await wake(
        recordWith({
          schedule: { ...weekly, nextWindow: "2026-07-28T14:00:00.000Z" },
          lastRun: {
            at: "2026-07-22T10:00:00.000Z",
            outcome: "failed",
            failureKind: "auth",
          },
          standingCondition: {
            since: "2026-07-22T10:00:00.000Z",
            kind: "auth",
          },
        }),
        "2026-07-29T12:00:00.000Z",
      );
      expect(first.stored.lastRun?.outcome).toBe("missed");
      expect(first.kind).toBe("missed");
      expect(first.title).toBe("A scheduled run did not happen");
      expect(first.body).toBe(
        "Riverbend quarterly: this app was not running during the window " +
          `that closed ${dateTimeLabel(new Date("2026-07-28T17:00:00.000Z"))}. ` +
          "The next window opens " +
          `${dateTimeLabel(new Date("2026-08-04T14:00:00.000Z"))}. Open this ` +
          "app to see what this exchange needs. If you ran this exchange " +
          "elsewhere, import it again here to make it runnable.",
      );
      const next = await wake(first.stored, "2026-08-05T12:00:00.000Z");
      expect(next.stored.schedule?.consecutiveMisses).toBe(2);
      expect(next.stored.standingCondition.kind).toBe("auth");
      expect(next.kind).toBe("repeated-misses");
    });

    test("a window missed after unusable partner data is notified as missed, not as another such run", async () => {
      const first = await wake(
        missedThenFailed("partner-data-unusable"),
        "2026-07-22T12:00:00.000Z",
      );
      const { stored, body } = await wake(
        first.stored,
        "2026-07-29T12:00:00.000Z",
      );
      expect(stored.lastRun?.outcome).toBe("missed");
      expect(stored.recentRuns?.map((run) => run.failureKind)).toEqual([
        undefined,
        "partner-data-unusable",
      ]);
      expect(stored.schedule).toBeDefined();
      expect(body).toContain(
        "2 scheduled runs were missed. This app was not running for any of them.",
      );
      expect(body).not.toContain("Your records were sent");
    });
  });

  describe("what repeated misses say of their causes", () => {
    /** The record as a wake at `startAt` leaves it, no partner arriving in a
     * window it finds open. */
    async function afterWake(
      record: ManagedExchangeRecord,
      startAt: string,
    ): Promise<ManagedExchangeRecord> {
      const runner = harness({
        records: [record],
        startAt,
        script: noShowScript(),
        writeAfterFailedAttempt: (stored) =>
          afterNoShow(stored, runner.nowMs() - 1),
      });
      await tickManagedSchedules(runner.seams);
      return runner.stored.get(record.id)!;
    }
    const afterNoShow = (record: ManagedExchangeRecord, atMs: number) =>
      applyManagedExchangeLastRun(
        record,
        { at: new Date(atMs).toISOString(), outcome: "missed" },
        atMs,
        atMs,
      );
    const said = ({ schedule, ...record }: ManagedExchangeRecord) =>
      schedule && repeatedMissCoordination(schedule, record)?.line;

    const IN_WINDOW_0 = "2026-01-06T14:00:00.000Z";
    const AFTER_WINDOW_1 = "2026-01-14T12:00:00.000Z";
    const AFTER_WINDOW_2 = "2026-01-21T12:00:00.000Z";
    const SOME_NOT_RUNNING =
      /^2 scheduled runs were missed\. This app was not running for 1 of them\./;
    const BOTH_NOT_RUNNING =
      /^2 scheduled runs were missed\. This app was not running for any of them\./;

    test("a restored copy blames this app only for the window it slept through", async () => {
      const record = await afterWake(
        await afterWake(recordWith(), IN_WINDOW_0),
        AFTER_WINDOW_1,
      );
      expect(said(record)).toMatch(SOME_NOT_RUNNING);
      const restored = reconstructRecordFromArtifact(
        encodeManagedExchangeArtifact(runnableManagedExchangeOrRefuse(record)),
      );
      expect(restored.recentRuns).toBeUndefined();
      expect(said(restored)).toMatch(SOME_NOT_RUNNING);
    });

    test("a window a setting held changes no cause", async () => {
      const missed = await afterWake(
        await afterWake(recordWith(), IN_WINDOW_0),
        AFTER_WINDOW_1,
      );
      const held = await afterWake(
        { ...missed, ...heldRecordFields("a url in its own relay") },
        AFTER_WINDOW_2,
      );
      expect(held.schedule?.nextWindow).toBe("2026-01-27T14:00:00.000Z");
      expect(said(held)).toMatch(SOME_NOT_RUNNING);
    });

    test("a run by hand after the wake changes no cause", async () => {
      const record = await afterWake(recordWith(), AFTER_WINDOW_1);
      expect(said(record)).toMatch(BOTH_NOT_RUNNING);
      expect(said(afterNoShow(record, at("2026-01-14T13:00:00.000Z")))).toMatch(
        BOTH_NOT_RUNNING,
      );
    });

    test("windows passed with no folder to read from name no cause", async () => {
      const record = await afterWake(
        recordWith({ workingDirectoryHandle: undefined }),
        AFTER_WINDOW_1,
      );
      expect(said(record)).toMatch(
        /^2 scheduled runs were missed\. Check the steps/,
      );
    });
  });

  test("applies to a restored backup's stale plan on its first wake", async () => {
    const source = recordWith({
      schedule: {
        ...weekly,
        nextWindow: "2026-01-06T14:00:00.000Z",
        consecutiveMisses: 1,
      },
    });
    // An artifact holds no folder handle (it is a device-local platform
    // object), so the restored record is given one: what is under test is that
    // the stale plan catches up before the attempt, not the re-selection path.
    const restored = parseManagedExchangeRecord({
      ...reconstructRecordFromArtifact(encodeManagedExchangeArtifact(source)),
      workingDirectoryHandle,
    });
    const runner = harness({
      records: [restored],
      startAt: "2026-01-20T14:30:00.000Z",
      script: [{ kind: "succeed" }],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.caughtUpMisses).toBe(2);
    expect(runner.order).toEqual(["advance", "attempt", "advance"]);
    expect(runner.advances[0].advance.schedule).toMatchObject({
      nextWindow: "2026-01-20T14:00:00.000Z",
      consecutiveMisses: 3,
    });
  });

  test("treats a run that completed inside the open window as satisfying it", async () => {
    const record = recordWith({
      lastRun: { at: "2026-01-06T14:10:00.000Z", outcome: "succeeded" },
    });
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:30:00.000Z",
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(0);
    expect(entry.skipped).toBe("not-due");
    expect(runner.advances[0].advance.schedule).toMatchObject({
      nextWindow: "2026-01-13T14:00:00.000Z",
      consecutiveMisses: 0,
    });
  });

  test("writes nothing when the stored plan is already the open window", async () => {
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [{ kind: "succeed" }],
    });

    await tickManagedSchedules(runner.seams);

    expect(runner.order).toEqual(["attempt", "advance"]);
  });
});

describe("records the tick leaves alone", () => {
  let attempted: number;

  beforeEach(() => {
    attempted = 0;
  });

  async function tickOne(record: ManagedExchangeRecord) {
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [{ kind: "succeed" }],
    });
    const [entry] = await tickManagedSchedules(runner.seams);
    attempted = runner.attempts.length;
    return { entry, runner };
  }

  test("an exchange with no schedule", async () => {
    const { entry } = await tickOne(recordWith({ schedule: undefined }));
    expect(entry.skipped).toBe("no-schedule");
    expect(attempted).toBe(0);
  });

  test("a record with no working folder", async () => {
    const { entry, runner } = await tickOne(
      parseManagedExchangeRecord({
        ...recordWith(),
        workingDirectoryHandle: undefined,
      }),
    );
    expect(entry.skipped).toBe("no-working-folder");
    expect(attempted).toBe(0);
    // The window is left unaccounted, so the wake that finds it elapsed counts
    // it exactly as a window this runtime slept through.
    expect(runner.advances).toHaveLength(0);
  });

  test.each(HELD_RECORD_CASES)(
    "a record whose runs are held over $kind",
    async ({ fields }) => {
      const { entry, runner } = await tickOne(recordWith(fields));
      expect(entry.skipped).toBe("setting-held");
      expect(entry.disposition).toBeUndefined();
      expect(entry.heldWindows).toBeUndefined();
      expect(attempted).toBe(0);
      expect(runner.advances).toHaveLength(0);
    },
  );

  test("a held record, until its setting is corrected", async () => {
    const held = recordWith(
      heldRecordFields("the coordination server of the inviting party"),
    );
    expect((await tickOne(held)).entry.skipped).toBe("setting-held");

    const { entry } = await tickOne(
      applyManagedExchangeLocalEdits(held, {
        signalingServer: { host: "signaling.example.org", path: "/api/" },
      }),
    );

    expect(entry.disposition).toBe("succeeded");
    expect(attempted).toBe(1);
  });

  test.each([
    { passed: 1, wakeAt: "2026-01-07T09:00:00.000Z", week: 13 },
    { passed: 3, wakeAt: "2026-01-21T09:00:00.000Z", week: 27 },
  ])(
    "a held record, over $passed elapsed windows, counting none as missed",
    async ({ passed, wakeAt, week }) => {
      const nextWindow = `2026-01-${week}T14:00:00.000Z`;
      const held = recordWith({
        ...heldRecordFields("a url in its own relay"),
        schedule: { ...weekly, consecutiveMisses: 1 },
        lastRun: { at: "2025-12-30T17:00:00.000Z", outcome: "missed" },
        recentRuns: [{ at: "2025-12-23T14:10:00.000Z", outcome: "succeeded" }],
      });
      const waiting = harness({ records: [held], startAt: wakeAt });

      const [passedOver] = await tickManagedSchedules(waiting.seams);

      expect(passedOver).toEqual({
        id: held.id,
        caughtUpMisses: 0,
        attempts: 0,
        skipped: "setting-held",
        heldWindows: passed,
      });
      const [between] = await tickManagedSchedules(waiting.seams);
      expect(between.skipped).toBe("not-due");
      expect(between.heldWindows).toBeUndefined();
      const stored = waiting.stored.get(held.id);
      if (stored === undefined) throw new Error("the record is stored");
      expect(stored).toEqual({
        ...held,
        schedule: { ...weekly, consecutiveMisses: 1, nextWindow },
      });

      const corrected = applyManagedExchangeLocalEdits(stored, {
        ownRelay: { turn: ["turns:relay.example.org:443"], stun: [] },
      });
      const running = harness({
        records: [corrected],
        startAt: `2026-01-${week}T14:30:00.000Z`,
        script: [{ kind: "succeed" }],
      });
      const [ran] = await tickManagedSchedules(running.seams);

      expect(ran).toMatchObject({ caughtUpMisses: 0, attempts: 1 });
      expect(ran.disposition).toBe("succeeded");
    },
  );

  test("a record whose changed SFTP server has no confirmed key, counting no miss, until the key is confirmed", async () => {
    const changed = applyManagedExchangeLocalEdits(
      recordWith({
        ...SFTP_RECORD_FIELDS,
        schedule: { ...weekly, consecutiveMisses: 1 },
      }),
      { sftpSettings: { host: "sftp.example.net" } },
    );
    const waiting = harness({
      records: [changed],
      startAt: "2026-01-07T09:00:00.000Z",
    });

    const [passedOver] = await tickManagedSchedules(waiting.seams);

    expect(passedOver).toEqual({
      id: changed.id,
      caughtUpMisses: 0,
      attempts: 0,
      skipped: "setting-held",
      heldWindows: 1,
    });
    const stored = waiting.stored.get(changed.id);
    expect(stored).toEqual({
      ...changed,
      schedule: {
        ...weekly,
        consecutiveMisses: 1,
        nextWindow: "2026-01-13T14:00:00.000Z",
      },
    });
    const notice = betweenVisitNotice({
      record: changed,
      local: undefined,
      caughtUpMisses: 0,
      heldWindows: 1,
      now: Date.parse("2026-01-07T09:00:00.000Z"),
    });
    expect(notice).toMatchObject({
      kind: "setting-held",
      title:
        "Scheduled runs are held until you trust the SFTP server's fingerprint",
      tag: `${changed.id}|setting-held:sftp-server-key`,
    });

    const confirmed = applyManagedExchangeHostKeyPin(
      changed,
      `SHA256:${"C".repeat(42)}A`,
      { host: "sftp.example.net" },
    );
    if (confirmed === undefined) throw new Error("the key was not pinned");
    const { entry } = await tickOne(confirmed);
    expect(entry.disposition).toBe("succeeded");
  });

  test("a held record, over a window a recorded run already met", async () => {
    const held = recordWith({
      ...heldRecordFields("the coordination server of the inviting party"),
      schedule: { ...weekly, consecutiveMisses: 1 },
      lastRun: { at: "2026-01-06T14:30:00.000Z", outcome: "succeeded" },
    });
    const runner = harness({
      records: [held],
      startAt: "2026-01-14T09:00:00.000Z",
    });

    await tickManagedSchedules(runner.seams);

    expect(runner.stored.get(held.id)).toMatchObject({
      schedule: {
        nextWindow: "2026-01-20T14:00:00.000Z",
        consecutiveMisses: 0,
      },
      lastRun: held.lastRun,
    });
  });

  test("a record holding no shared secret", async () => {
    // The schema refuses this shape, so it stands for a hand-edited store.
    const { sharedSecret: _dropped, ...rest } = recordWith();
    const { entry, runner } = await tickOne(rest);
    expect(entry.skipped).toBe("configuration-only");
    expect(entry.disposition).toBeUndefined();
    expect(attempted).toBe(0);
    expect(runner.advances).toHaveLength(0);
  });

  test("a record an earlier build put on hold", async () => {
    const { entry, runner } = await tickOne(
      parseManagedExchangeRecord({
        ...recordWith(),
        standingCondition: {
          since: "2026-01-05T10:00:00.000Z",
          kind: "auth",
          response: { kind: "compromise", at: "2026-01-05T11:00:00.000Z" },
        },
      }),
    );
    expect(entry).toMatchObject({ attempts: 0, skipped: "no-schedule" });
    expect(attempted).toBe(0);
    expect(runner.advances).toHaveLength(0);
  });
});

describe("a stored entry the read could not parse", () => {
  test("is skipped and named, while every other due record still runs", async () => {
    const healthy = recordWith();
    const runner = harness({
      records: [healthy],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [{ kind: "succeed" }],
      // An out-of-bounds or app-upgrade-invalidated entry: unparseable until an
      // operator discards it, so failing the wake on it would stop every
      // scheduled exchange in the store, standing, at every wake.
      unreadableIds: ["legacy-out-of-bounds"],
    });

    const entries = await tickManagedSchedules(runner.seams);

    expect(entries).toContainEqual({
      id: "legacy-out-of-bounds",
      caughtUpMisses: 0,
      attempts: 0,
      skipped: "unreadable",
    });
    const ran = entries.find((entry) => entry.id === healthy.id);
    expect(ran?.disposition).toBe("succeeded");
    expect(runner.attempts.map((attempt) => attempt.id)).toEqual([healthy.id]);
  });

  test("has nothing attempted or written for it", async () => {
    const runner = harness({
      records: [],
      startAt: "2026-01-06T14:30:00.000Z",
      unreadableIds: ["first-bad", "second-bad"],
    });

    const entries = await tickManagedSchedules(runner.seams);

    expect(entries.map((entry) => entry.skipped)).toEqual([
      "unreadable",
      "unreadable",
    ]);
    expect(runner.attempts).toHaveLength(0);
    expect(runner.advances).toHaveLength(0);
  });

  test("does not enter the in-flight registry it would never leave", async () => {
    const runner = harness({
      records: [],
      startAt: "2026-01-06T14:30:00.000Z",
      unreadableIds: ["legacy-out-of-bounds"],
    });
    const inFlight = new Set<string>();

    await tickManagedSchedules(runner.seams, inFlight);

    // Nothing runs for it, so nothing settles to clear it: an entry left in the
    // registry would report as `"in-flight"` at every later wake instead of as
    // the unreadable entry it is.
    expect([...inFlight]).toEqual([]);
    const second = await tickManagedSchedules(runner.seams, inFlight);
    expect(second[0].skipped).toBe("unreadable");
  });
});

describe("a local sibling entry the read could not parse", () => {
  test("skips its own record while every other due record still runs", async () => {
    const stranded = recordWith();
    const healthy = recordWith();
    const runner = harness({
      records: [stranded, healthy],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [{ kind: "succeed" }],
      unreadableLocalStateIds: [stranded.id],
    });

    const entries = await tickManagedSchedules(runner.seams);

    expect(entries.find((entry) => entry.id === stranded.id)).toMatchObject({
      attempts: 0,
      skipped: "unreadable",
    });
    expect(entries.find((entry) => entry.id === healthy.id)?.disposition).toBe(
      "succeeded",
    );
    expect(runner.attempts.map((attempt) => attempt.id)).toEqual([healthy.id]);
  });

  test("is read per entry, so one this build cannot parse costs only its own", () => {
    // An unknown member at this build's version is refused by its strict schema.
    const read = partitionReadableManagedLocalState(
      ["unknown-member", "current"],
      [
        {
          version: MANAGED_LOCAL_STATE_VERSION,
          imported: { importedAt: "2026-01-01T00:00:00.000Z" },
          retake: {},
        },
        {
          version: MANAGED_LOCAL_STATE_VERSION,
          backup: { backedUpAt: "2026-01-01T00:00:00.000Z" },
        },
      ],
    );

    expect(read.unreadableIds).toEqual(["unknown-member"]);
    expect([...read.states.keys()]).toEqual(["current"]);
  });

  test("skips the record whose stored value is undefined", async () => {
    const stranded = recordWith();
    const healthy = recordWith();
    const read = partitionReadableManagedLocalState(
      [stranded.id, healthy.id],
      [
        undefined,
        {
          version: MANAGED_LOCAL_STATE_VERSION,
          backup: { backedUpAt: "2026-01-01T00:00:00.000Z" },
        },
      ],
    );
    const runner = harness({
      records: [stranded, healthy],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [{ kind: "succeed" }],
      unreadableLocalStateIds: read.unreadableIds,
    });

    const entries = await tickManagedSchedules(runner.seams);

    expect(entries.find((entry) => entry.id === stranded.id)).toMatchObject({
      attempts: 0,
      skipped: "unreadable",
    });
    expect(runner.attempts.map((attempt) => attempt.id)).toEqual([healthy.id]);
  });

  test("reads one a newer build wrote as absent, so its record is not skipped", () => {
    const read = partitionReadableManagedLocalState(
      ["newer-build"],
      [
        {
          version: MANAGED_LOCAL_STATE_VERSION + 1,
          imported: { importedAt: "2026-01-01T00:00:00.000Z" },
          retake: {},
        },
      ],
    );

    expect(read.unreadableIds).toEqual([]);
    expect(read.states.size).toBe(0);
  });
});

describe("the runtime going away mid-window", () => {
  test("leaves the window unresolved rather than recording a disposition", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: noShowScript(),
      stopAfterAttempts: 2,
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.attempts).toBe(2);
    expect(entry.disposition).toBeUndefined();
    expect(entry.skipped).toBe("stopped");
    expect(runner.advances).toHaveLength(0);
    expect(runner.stored.get(record.id)?.schedule).toEqual(weekly);
  });
});

describe("a record deleted mid-window", () => {
  test("stops the window's remaining attempts, reporting no failed write", async () => {
    // The delete lands while the first attempt runs. The window is three hours
    // wide and the failure retryable, so a record left standing would be
    // attempted again inside it.
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [{ kind: "fail", error: new Error("the channel dropped") }],
      writeDuringAttempt: () => undefined,
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 1, skipped: "deleted" });
    expect(runner.attempts).toHaveLength(1);
    // The window is recorded nowhere: there is no record to advance, so no write
    // is attempted and none fails.
    expect(entry.disposition).toBeUndefined();
    expect(entry.error).toBeUndefined();
    expect(runner.advances).toHaveLength(0);
    expect(runner.stored.has(record.id)).toBe(false);
  });
});

describe("a record written mid-window", () => {
  test("runs each later attempt against the record the store holds", async () => {
    // An attended Run rotates the secret and the operator re-points the folder
    // and shortens the max-age policy while the first attempt waits.
    const record = recordWith();
    const rotatedSecret = generateSharedSecret();
    const repointed = {} as FileSystemDirectoryHandle;
    let writes = 0;
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        { kind: "fail", error: new Error("the channel dropped") },
        { kind: "succeed" },
      ],
      writeDuringAttempt: (held) => {
        writes += 1;
        if (writes > 1) return held;
        return parseManagedExchangeRecord({
          ...held,
          sharedSecret: rotatedSecret,
          workingDirectoryHandle: repointed,
          tokenMaxAgeDays: 30,
        });
      },
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 2, disposition: "succeeded" });
    expect(runner.attempts[0].record.sharedSecret).toBe(record.sharedSecret);
    expect(runner.attempts[1].record.sharedSecret).toBe(rotatedSecret);
    expect(runner.attempts[1].record.tokenMaxAgeDays).toBe(30);
    const source = runner.attempts[1].source;
    expect(source.kind === "folder" ? source.directory : undefined).toBe(
      repointed,
    );
  });

  test("stops once the operator drops the schedule", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: noShowScript(),
      writeDuringAttempt: (held) =>
        applyManagedExchangeLocalEdits(held, { schedule: null }),
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 1, skipped: "plan-moved" });
    expect(entry.disposition).toBeUndefined();
    expect(runner.advances).toHaveLength(0);
  });

  test("stops once the operator re-plans the cadence", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: noShowScript(),
      writeDuringAttempt: (held) =>
        applyManagedExchangeLocalEdits(held, {
          schedule: {
            ...weekly,
            intervalDays: 14,
            nextWindow: "2026-01-20T14:00:00.000Z",
          },
        }),
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 1, skipped: "plan-moved" });
    expect(runner.advances).toHaveLength(0);
  });

  test("stops once the working folder is dropped", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: noShowScript(),
      writeDuringAttempt: (held) => {
        const { workingDirectoryHandle: _dropped, ...rest } = held;
        return parseManagedExchangeRecord(rest);
      },
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 1, skipped: "no-working-folder" });
    expect(runner.advances).toHaveLength(0);
  });

  test("stops once the shared secret is gone", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: noShowScript(),
      writeDuringAttempt: (held) => {
        const { sharedSecret: _dropped, ...rest } = held;
        return rest;
      },
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 1, skipped: "configuration-only" });
    expect(runner.advances).toHaveLength(0);
  });

  test("stops once a relay url that is not valid is stored", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: noShowScript(),
      writeDuringAttempt: (held) =>
        parseManagedExchangeRecord({
          ...held,
          ownRelay: { turn: [], stun: ["stun:a.org,"] },
        }),
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 1, skipped: "setting-held" });
    expect(runner.advances).toHaveLength(0);
  });

  test("ends the window as held where the attempt itself finds the hold", async () => {
    const runner = harness({
      records: [recordWith()],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [
        {
          kind: "fail",
          error: new ManagedExchangeHeldError(
            "record-under-test",
            "coordination-server",
          ),
        },
      ],
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({ attempts: 0, skipped: "setting-held" });
    expect(entry.disposition).toBeUndefined();
    expect(runner.advances).toHaveLength(0);
  });

  test("takes an attended Run's success inside the window as the window's", async () => {
    // The Run completes in the pacing gap after a fast failure. Attempting
    // again would find the partner gone and stamp a miss over its success.
    const record = recordWith();
    let succeededAt: string | undefined;
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:00:00.000Z",
      script: [{ kind: "fail", error: new Error("the channel dropped") }],
      writeDuringAttempt: (held) => {
        succeededAt = new Date(runner.nowMs() + 1000).toISOString();
        return applyManagedExchangeLastRun(
          held,
          { at: succeededAt, outcome: "succeeded" },
          runner.nowMs(),
        );
      },
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry).toMatchObject({
      attempts: 1,
      disposition: "succeeded",
      runAt: succeededAt,
      metByAnotherRun: true,
    });
    expect(runner.advances[0].advance).toMatchObject({
      schedule: {
        nextWindow: "2026-01-13T14:00:00.000Z",
        consecutiveMisses: 0,
      },
    });
    expect(runner.advances[0].advance.lastRun).toBeUndefined();
    expect(runner.stored.get(record.id)?.lastRun).toEqual({
      at: succeededAt,
      outcome: "succeeded",
    });
  });
});

describe("one record's trouble", () => {
  test("is reported rather than thrown, and does not stop the record beside it", async () => {
    const refusing = recordWith();
    const healthy = recordWith();
    const runner = harness({
      records: [refusing, healthy],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [{ kind: "succeed" }],
      failAdvanceFor: refusing.id,
    });

    const entries = await tickManagedSchedules(runner.seams);

    expect(entries[0]).toMatchObject({
      id: refusing.id,
      skipped: "bookkeeping-failed",
    });
    expect(entries[1].disposition).toBe("succeeded");
  });

  test("reports the attempts and disposition the failed write was for, not zeroes", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      startAt: "2026-01-06T14:30:00.000Z",
      script: [
        {
          kind: "fail",
          error: new ManagedInputError({
            reason: "acquire",
            cause: new Error("gone"),
          }),
        },
      ],
      failAdvanceFor: record.id,
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    // The window WAS occupied and did settle; what failed is the write that
    // would have recorded it, and the diagnostic entry says so rather than
    // reporting an untouched window.
    expect(entry).toMatchObject({
      attempts: 1,
      disposition: "failed",
      skipped: "bookkeeping-failed",
    });
    expect(runner.attempts).toHaveLength(1);
  });
});

describe("a schedule an edit in another tab dropped mid-tick", () => {
  test("is left alone rather than run against the plan the store no longer holds", async () => {
    const record = recordWith();
    const runner = harness({
      records: [record],
      // Three windows elapsed, so the catch-up walk writes before any attempt --
      // and that write is where the concurrent edit is seen.
      startAt: "2026-01-27T14:30:00.000Z",
      script: [{ kind: "succeed" }],
      concurrentEdit: (stored) =>
        applyManagedExchangeLocalEdits(stored, { schedule: null }),
    });

    const [entry] = await tickManagedSchedules(runner.seams);

    expect(entry.skipped).toBe("plan-moved");
    expect(runner.attempts).toHaveLength(0);
    expect(runner.stored.get(record.id)?.schedule).toBeUndefined();
  });
});

describe("the window's own geometry", () => {
  test("is the schedule's, read from the record rather than measured off a clock", () => {
    expect(managedScheduleWindow(weekly, 0)).toEqual({
      index: 0,
      opensAtMs: at("2026-01-06T14:00:00.000Z"),
      closesAtMs: at("2026-01-06T17:00:00.000Z"),
    });
  });
});
