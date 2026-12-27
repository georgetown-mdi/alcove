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
import { failureFor } from "@exchange/runFailure";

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
