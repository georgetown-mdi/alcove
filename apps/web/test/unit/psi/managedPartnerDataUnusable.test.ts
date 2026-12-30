import { describe, expect, test } from "vitest";
import { buildOutputTable } from "@alcove/exchange/payloadExchange";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  MAX_RECENT_RUNS,
  lastRunSchema,
  runnableManagedExchangeOrRefuse,
  safeParseManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import {
  ManagedPartnerDataUnusableError,
  benignRerunOutcome,
  rerunFailureLastRun,
} from "@psi/managed/managedRun";
import {
  classifyManagedRunFailure,
  managedRunRetryable,
  unusablePartnerDataWarning,
} from "@recurring/managedRunLaunchModel";
import { applyManagedExchangeImportReplace } from "@psi/managed/managedRecordImport";
import { applyManagedExchangeLastRun } from "@psi/managed/managedRecordLastRun";
import { applyManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import { applyManagedExchangeReinviteRotation } from "@psi/managed/managedRecordReinvite";
import { applyManagedExchangeScheduleAdvance } from "@psi/managed/managedRecordSchedule";
import { betweenVisitNotice } from "@psi/managed/betweenVisitNotice";
import { dateTimeLabel } from "@psi/formatting";
import { failureFor } from "@exchange/runFailure";
import { savedExchangeRow } from "@recurring/savedExchangesModel";

import { managedRecordFixture as record } from "../../utils/managedRecordFixture";

import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";

const NOW = Date.parse("2026-07-14T12:00:00.000Z");
const RUN_AT = "2026-07-14T09:00:00.000Z";
const WEEKLY = {
  anchor: "2026-01-06T14:00:00.000Z",
  intervalDays: 7,
  windowSeconds: 3600,
  nextWindow: "2026-07-21T14:00:00.000Z",
  consecutiveMisses: 0,
};

const SCHEDULED = {
  schedule: WEEKLY,
  workingDirectoryHandle: {} as FileSystemDirectoryHandle,
};

const label = (instant: string) => dateTimeLabel(new Date(instant));

/** The result build's refusal of a payload with no row for a matched record. */
function unusablePayloadRefusal(): Error {
  try {
    buildOutputTable([[0], [4]], [{ id: "1" }], [], {
      columns: ["note"],
      rowIndices: [],
      rows: [],
    });
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a refusal of the partner payload, got a table");
}

const stamped: ManagedExchangeLastRun = {
  at: RUN_AT,
  outcome: "failed",
  failureKind: "partner-data-unusable",
};

describe("a saved exchange that completed with unusable partner data", () => {
  const refusal = unusablePayloadRefusal();
  const unusable = new ManagedPartnerDataUnusableError({ cause: refusal });
  const oneOff = failureFor("output", refusal, { channel: "browser" });

  test.each([false, true])(
    "records its own kind where the run was stopped since: %s",
    (aborted) => {
      const lastRun = rerunFailureLastRun(
        unusable,
        Date.parse(RUN_AT),
        aborted,
        true,
      );
      expect(lastRun).toEqual(stamped);
      expect(lastRunSchema.safeParse(lastRun).success).toBe(true);
      expect(benignRerunOutcome(unusable, true)).toBe("partner-data-unusable");
    },
  );

  test("the same refusal before completion keeps the protocol kind", () => {
    expect(
      rerunFailureLastRun(refusal, Date.parse(RUN_AT), false, true)
        ?.failureKind,
    ).toBe("partner-protocol-refusal");
  });

  test("the live alert and the next visit's both offer no retry", () => {
    const afterRun = record({ lastRun: stamped });
    const live = classifyManagedRunFailure(
      unusable,
      { atLaunch: record(), afterRun },
      undefined,
      NOW,
      true,
    );
    const nextVisit = unusablePartnerDataWarning(afterRun, NOW);
    if (nextVisit === undefined) throw new Error("expected the next visit's");
    for (const failure of [live, nextVisit]) {
      expect(failure).toMatchObject({
        kind: "partner-data-unusable",
        title: oneOff.title,
      });
      expect(managedRunRetryable(failure)).toBe(false);
    }
    expect(oneOff.title).toBe("Your partner's data could not be used");
    expect(oneOff.reportedCause).toBe(refusal.message);
    expect(live.reportedCause).toBe(refusal.message);
    expect(nextVisit.reportedCause).toBeUndefined();
  });

  const never = record({ lastRun: stamped });
  const on = record({ lastRun: stamped, ...SCHEDULED });
  const off = applyManagedExchangeLocalEdits(on, { schedule: null }, NOW);
  const CONTACT =
    "Contact your partner: the usual cause is their software or settings.";

  test.each([
    {
      schedule: "on",
      stored: on,
      next: `The next scheduled run, on ${label(WEEKLY.nextWindow)}, sends your records again.`,
      onPage:
        " The schedule stays on unless you turn it off under Local settings.",
      row: "the next scheduled run",
    },
    {
      schedule: "off",
      stored: off,
      next: "The next run sends your records again.",
      onPage: "",
      row: "the next run",
    },
    {
      schedule: "absent",
      stored: never,
      next: "The next run sends your records again.",
      onPage: "",
      row: "the next run",
    },
  ])(
    "with the schedule $schedule, the alert, the notification and the list row state the step",
    ({ stored, next, onPage, row }) => {
      const live = classifyManagedRunFailure(
        unusable,
        { atLaunch: stored, afterRun: stored },
        undefined,
        NOW,
        true,
      );
      const alert =
        `Your records were sent on ${label(RUN_AT)}, but your partner's data ` +
        `could not be used, so there is no result. ${CONTACT} ${next}${onPage}`;
      expect(live.message).toBe(alert);
      expect(unusablePartnerDataWarning(stored, NOW)?.message).toBe(alert);
      const notice = betweenVisitNotice({
        record: stored,
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      });
      expect(notice?.title).toBe("Your partner's data could not be used");
      expect(notice?.body).toBe(
        `${stored.label}: Your records were sent on ${label(RUN_AT)}, but ` +
          `there is no result. ${CONTACT} ${next}`,
      );
      const shown = savedExchangeRow(stored, undefined, NOW);
      expect(shown.status).toBe(
        "Last run sent your records, but your partner's data could not be " +
          `used (${label(RUN_AT)}); contact your partner, since ${row} sends ` +
          "your records again",
      );
      expect(shown.partnerDataLine).toBeUndefined();
    },
  );

  test("names no date for a next window that has opened", () => {
    const opened = record({
      ...on,
      schedule: { ...WEEKLY, nextWindow: RUN_AT },
    });
    expect(unusablePartnerDataWarning(opened, NOW)?.message).toContain(
      `${CONTACT} The next scheduled run sends your records again.`,
    );
  });

  test.each([
    ["opens after the secret expires", { expires: "2026-07-20T00:00:00.000Z" }],
    [
      "opens while a setting holds the runs",
      { ownRelay: { turn: ["turns:relay.example.org:99999"], stun: [] } },
    ],
    [
      "opens with no working folder to read the input from",
      { workingDirectoryHandle: undefined },
    ],
  ])("names no scheduled run where the next window %s", (_when, fields) => {
    const stored = record({ ...on, ...fields });
    const ending = `${CONTACT} The next run sends your records again.`;
    expect(unusablePartnerDataWarning(stored, NOW)?.message).toMatch(
      new RegExp(`${ending}$`),
    );
    expect(
      betweenVisitNotice({
        record: stored,
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      })?.body,
    ).toContain(ending);
    const missedSince = {
      ...stored,
      lastRun: { at: "2026-07-14T10:00:00.000Z", outcome: "missed" as const },
      recentRuns: [stamped],
    };
    const row = "contact your partner, since the next run sends your records";
    expect(savedExchangeRow(stored, undefined, NOW).status).toContain(row);
    expect(
      savedExchangeRow(missedSince, undefined, NOW).partnerDataLine,
    ).toContain(row);
  });
});

describe("the warning that partner data could not be used, after later runs", () => {
  const LATER = "2026-07-21T15:00:00.000Z";
  const later = Date.parse(LATER) + 60_000;
  const scheduled = record({
    lastRun: stamped,
    recentRuns: [stamped],
    ...SCHEDULED,
  });
  const afterRun = (
    lastRun: ManagedExchangeLastRun,
    from: ManagedExchangeRecord = scheduled,
  ) => {
    const at = Date.parse(lastRun.at);
    return applyManagedExchangeLastRun(from, lastRun, at - 1000, at);
  };
  const reinvite = (from: ManagedExchangeRecord) =>
    applyManagedExchangeReinviteRotation(
      runnableManagedExchangeOrRefuse(from),
      {
        sharedSecret: generateSharedSecret(),
        expires: "2027-01-01T00:00:00.000Z",
        signalingServer: { host: "signaling.example.org" },
      },
      { verifier: "A".repeat(43), at: 0 },
    );
  const missed: ManagedExchangeLastRun = { at: LATER, outcome: "missed" };
  const CONTACT_ROW =
    `A run sent your records, but your partner's data could not be used ` +
    `(${label(RUN_AT)}); contact your partner, since the next scheduled run ` +
    "sends your records again";

  test.each([
    ["a missed window", missed, "Your partner did not arrive", ""],
    [
      "a run that failed before any data moved",
      { at: LATER, outcome: "failed", failureKind: "input" } as const,
      "Last run could not use your input file",
      "; check that it is a CSV file and, if this exchange has a folder, that this app can open it",
    ],
    [
      "a dropped connection",
      { at: LATER, outcome: "failed", failureKind: "transport" } as const,
      "Last run did not complete",
      "",
    ],
  ])(
    "stays over %s, whose own line is shown too",
    (_event, entry, status, step) => {
      const stored = afterRun(entry);
      expect(stored.lastRun).toEqual(entry);
      expect(unusablePartnerDataWarning(stored, later)?.message).toContain(
        `Your records were sent on ${label(RUN_AT)}`,
      );
      const row = savedExchangeRow(stored, undefined, later);
      expect(row.status).toBe(`${status} (${label(LATER)})${step}`);
      expect(row.partnerDataLine).toBe(CONTACT_ROW);
    },
  );

  test("stays over a window the schedule's own write counts as missed", () => {
    const stored = applyManagedExchangeScheduleAdvance(
      scheduled,
      {
        schedule: {
          ...WEEKLY,
          nextWindow: "2026-07-28T14:00:00.000Z",
          consecutiveMisses: 1,
        },
        fromNextWindow: WEEKLY.nextWindow,
        fromConsecutiveMisses: 0,
        lastRun: missed,
        evidenceSharedSecret: scheduled.sharedSecret,
      },
      later,
    );
    expect(stored.lastRun).toEqual(missed);
    expect(unusablePartnerDataWarning(stored, later)?.message).toContain(
      `The next scheduled run, on ${label("2026-07-28T14:00:00.000Z")},`,
    );
    expect(
      betweenVisitNotice({
        record: stored,
        local: undefined,
        caughtUpMisses: 1,
        now: later,
      })?.body,
    ).toContain("Open this app to see what this exchange needs.");
  });

  test("takes the date of a later run that ends the same way", () => {
    const again = afterRun({ ...stamped, at: LATER });
    expect(unusablePartnerDataWarning(again, later)?.message).toContain(
      `Your records were sent on ${label(LATER)}`,
    );
  });

  test("is cleared by a run that succeeds, and not brought back by a later miss", () => {
    const succeeded = afterRun({ at: LATER, outcome: "succeeded" });
    const missedSince = afterRun(
      { at: "2026-07-28T15:00:00.000Z", outcome: "missed" },
      succeeded,
    );
    for (const stored of [succeeded, missedSince]) {
      expect(unusablePartnerDataWarning(stored, later)).toBeUndefined();
      expect(
        savedExchangeRow(stored, undefined, later).partnerDataLine,
      ).toBeUndefined();
    }
  });

  test("outlasts more missed windows than the run list keeps, until a success", () => {
    const windowAt = (index: number) =>
      new Date(Date.parse(LATER) + index * 7 * 86_400_000).toISOString();
    let stored = scheduled;
    for (let index = 0; index < MAX_RECENT_RUNS + 5; index += 1)
      stored = afterRun({ at: windowAt(index), outcome: "missed" }, stored);
    expect(stored.recentRuns).toHaveLength(MAX_RECENT_RUNS);
    expect(stored.recentRuns?.at(-1)).toEqual(stamped);
    expect(unusablePartnerDataWarning(stored, later)).toBeDefined();
    const replaced = applyManagedExchangeImportReplace(
      stored,
      runnableManagedExchangeOrRefuse(
        record({ lastRun: { at: windowAt(100), outcome: "missed" } }),
      ),
      "backup",
    );
    expect(replaced.recentRuns).toHaveLength(MAX_RECENT_RUNS);
    expect(replaced.recentRuns?.at(-1)).toEqual(stamped);
    const succeeded = afterRun(
      { at: windowAt(MAX_RECENT_RUNS + 5), outcome: "succeeded" },
      stored,
    );
    expect(succeeded.recentRuns).not.toContainEqual(stamped);
    expect(unusablePartnerDataWarning(succeeded, later)).toBeUndefined();
  });

  test("stays across a re-invite of a record that holds no run list", () => {
    const imported = record({ lastRun: stamped });
    expect(imported.recentRuns).toBeUndefined();
    const reinvited = reinvite(imported);
    expect(reinvited.lastRun).toBeUndefined();
    expect(reinvited.recentRuns).toEqual([stamped]);
    expect(unusablePartnerDataWarning(reinvited, later)).toBeDefined();
  });

  test("stays once the schedule is turned off, and across a re-invite", () => {
    const missedSince = afterRun(missed);
    const off = applyManagedExchangeLocalEdits(
      missedSince,
      { schedule: null },
      later,
    );
    expect(unusablePartnerDataWarning(off, later)?.message).toContain(
      "The next run sends your records again.",
    );
    const reinvited = reinvite(missedSince);
    expect(reinvited.lastRun).toBeUndefined();
    expect(unusablePartnerDataWarning(reinvited, later)).toBeDefined();
  });
});

describe("the recorded failure kinds", () => {
  const read = (lastRun: Record<string, unknown>) =>
    safeParseManagedExchangeRecord({
      ...record(),
      lastRun: { at: RUN_AT, outcome: "failed", ...lastRun },
    }).success;

  test("read back, and a kind this build does not know refuses the record", () => {
    expect(read({ failureKind: "partner-data-unusable" })).toBe(true);
    expect(read({ failureKind: "other-run-files" })).toBe(true);
    expect(
      read({
        failureKind: "other-run-files",
        filesIgnoredPastAgeMs: 3_600_000,
      }),
    ).toBe(true);
    expect(read({ failureKind: "a-later-kind" })).toBe(false);
  });

  test.each([0, -1, 1.5, "1 hour"])("an age of %s is refused", (age) => {
    expect(
      read({ failureKind: "other-run-files", filesIgnoredPastAgeMs: age }),
    ).toBe(false);
  });
});
