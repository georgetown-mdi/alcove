import { describe, expect, test } from "vitest";
import { buildOutputTable } from "@alcove/core/payloadExchange";

import {
  ManagedPartnerDataUnusableError,
  benignRerunOutcome,
  rerunFailureLastRun,
} from "@psi/managed/managedRun";
import {
  classifyManagedRunFailure,
  managedRunRetryable,
  recordedRunFailure,
} from "@recurring/managedRunLaunchModel";
import {
  lastRunSchema,
  safeParseManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import { applyManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import { betweenVisitNotice } from "@psi/managed/betweenVisitNotice";
import { dateTimeLabel } from "@psi/formatting";
import { failureFor } from "@exchange/runFailure";
import { savedExchangeRow } from "@recurring/savedExchangesModel";

import { managedRecordFixture as record } from "../../utils/managedRecordFixture";

import type { ManagedExchangeLastRun } from "@psi/managed/managedExchangeRecord";

const NOW = Date.parse("2026-07-14T12:00:00.000Z");
const RUN_AT = "2026-07-14T09:00:00.000Z";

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

  test("the live alert and the next visit's both read as the one-off run's, with no retry", () => {
    const afterRun = record({ lastRun: stamped });
    const live = classifyManagedRunFailure(
      unusable,
      { atLaunch: record(), afterRun },
      undefined,
      NOW,
      true,
    );
    const nextVisit = recordedRunFailure(afterRun, undefined, NOW, false);
    if (nextVisit === undefined) throw new Error("expected the next visit's");
    for (const failure of [live, nextVisit]) {
      expect(failure).toMatchObject({
        kind: "partner-data-unusable",
        title: oneOff.title,
        message: oneOff.message,
      });
      expect(managedRunRetryable(failure)).toBe(false);
    }
    expect(oneOff.title).toBe("Your partner's data could not be used");
    expect(oneOff.reportedCause).toBe(refusal.message);
    expect(live.reportedCause).toBe(refusal.message);
    expect(nextVisit.reportedCause).toBeUndefined();
  });

  const ONE_OFF =
    "The exchange completed, but your partner's data could not be used, so " +
    "there is no result. Do not run this exchange again until you and your " +
    "partner have found the cause: a new run sends your records again.";
  const never = record({ lastRun: stamped });
  const on = record({
    lastRun: stamped,
    schedule: {
      anchor: "2026-01-06T14:00:00.000Z",
      intervalDays: 7,
      windowSeconds: 3600,
      nextWindow: "2026-07-21T14:00:00.000Z",
      consecutiveMisses: 0,
    },
  });
  const off = applyManagedExchangeLocalEdits(on, { schedule: null }, NOW);

  test.each([
    {
      schedule: "on",
      stored: on,
      alert: `${ONE_OFF} Scheduled runs still start, so turn the schedule off under Local settings and save.`,
      notification:
        "The exchange completed, but there is no result. Open this app, turn " +
        "the schedule off under Local settings on the exchange's page and " +
        "save. Do not run this exchange again until you and your partner " +
        "have found the cause: a new run sends your records again.",
      row:
        "turn its schedule off under Local settings on its page, and do not " +
        "run it again until you both find the cause",
    },
    ...[
      { schedule: "off", stored: off },
      { schedule: "absent", stored: never },
    ].map((held) => ({
      ...held,
      alert: ONE_OFF,
      notification: ONE_OFF,
      row: "do not run it again until you both find the cause",
    })),
  ])(
    "with the schedule $schedule, the alert, the notification and the list row state the step",
    ({ stored, alert, notification, row }) => {
      const live = classifyManagedRunFailure(
        unusable,
        { atLaunch: stored, afterRun: stored },
        undefined,
        NOW,
        true,
      );
      expect(live.message).toBe(alert);
      expect(recordedRunFailure(stored, undefined, NOW, false)?.message).toBe(
        alert,
      );
      const notice = betweenVisitNotice({
        record: stored,
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      });
      expect(notice?.title).toBe("Your partner's data could not be used");
      expect(notice?.body).toBe(`${stored.label}: ${notification}`);
      expect(savedExchangeRow(stored, undefined, NOW).status).toBe(
        "Last run completed, but your partner's data could not be used " +
          `(${dateTimeLabel(new Date(RUN_AT))}); ${row}`,
      );
    },
  );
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
