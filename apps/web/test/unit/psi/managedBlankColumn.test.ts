import { describe, expect, test } from "vitest";

import { MatchingColumnBlankError } from "@alcove/errors/errors";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { markFailureCause } from "@alcove/failure-causes/failureCause";

import {
  benignRerunOutcome,
  rerunFailureLastRun,
} from "@psi/managed/managedRun";
import {
  classifyManagedRunFailure,
  managedRunRetryable,
  recordedRunFailure,
} from "@recurring/managedRunLaunchModel";
import { applyManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import { betweenVisitNotice } from "@psi/managed/betweenVisitNotice";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { dateTimeLabel } from "@psi/formatting";
import { deriveManagedFailureTier } from "@psi/managed/managedFailureTiers";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";
import { runHistoryEntries } from "@recurring/managedDetailModel";
import { savedExchangeRow } from "@recurring/savedExchangesModel";

import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type { BlankMatchingColumn } from "@alcove/failure-causes/failureCause";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

// A saved exchange's run that stopped on a blank matching column, from the
// library's own refusal through the entry it records to every place that
// reports it.

const NOW = Date.parse("2026-07-14T12:00:00.000Z");
const RUN_AT = "2026-07-14T09:00:00.000Z";
const COLUMNS = ["ssn", "first_name", "last_name", "dob"];
const SSN = 'column "\u2068ssn\u2069" produces no Social Security number';
const DOB = 'column "\u2068dob\u2069" produces no date of birth';
const LATER = " Later runs stop the same way until this is fixed.";

const exchangeFile = composeManagedExchangeFile({
  connection: { channel: "webrtc", host: "signaling.example.org" },
  linkageTerms: getDefaultLinkageTerms(
    "County Health Dept",
    inferMetadata(COLUMNS, []),
  ),
});

/** The refusal a run over one row meets, with the columns named blank and the
 * cells given in place of the row's own. */
function refusalOver(
  ...changed: Array<string | Record<string, string>>
): unknown {
  const values: Record<string, string> = {
    ssn: "223456789",
    first_name: "Ada",
    last_name: "Lovelace",
    dob: "12/10/1985",
  };
  const row = Object.assign(
    values,
    ...changed.map((change) =>
      typeof change === "string" ? { [change]: "" } : change,
    ),
  ) as Record<string, string>;
  try {
    prepareManagedRerunExchange(exchangeFile, [row], COLUMNS);
  } catch (error) {
    return error;
  }
  throw new Error("the run was not refused");
}

function refusalNaming(columns: Array<BlankMatchingColumn>): unknown {
  return markFailureCause(new MatchingColumnBlankError("blank"), {
    kind: "matching-column-blank",
    columns,
  });
}

/** The record as a scheduled run that met `error` leaves it. */
function recordAfter(error: unknown): ManagedExchangeRecord {
  return managedRecordFixture({
    id: "riverbend",
    exchangeFile,
    lastRun: rerunFailureLastRun(error, Date.parse(RUN_AT), false, false),
    schedule: {
      anchor: "2026-07-01T09:00:00.000Z",
      intervalDays: 1,
      windowSeconds: 3600,
      nextWindow: "2026-07-15T09:00:00.000Z",
      consecutiveMisses: 0,
    },
  });
}

const allowing = (record: ManagedExchangeRecord, columns: Array<string>) =>
  applyManagedExchangeLocalEdits(record, { allowedBlankColumns: columns });

const noticeOf = (record: ManagedExchangeRecord) =>
  betweenVisitNotice({
    record,
    local: undefined,
    caughtUpMisses: 0,
    disposition: "failed",
    now: NOW,
  });

describe("what the run records", () => {
  test("the outcome and the columns, in a tier of its own", () => {
    const record = recordAfter(refusalOver("ssn", "dob"));
    expect(record.lastRun).toEqual({
      at: RUN_AT,
      outcome: "failed",
      failureKind: "matching-column-blank",
      blankColumns: [
        { name: "ssn", type: "ssn" },
        { name: "dob", type: "date_of_birth" },
      ],
    });
    expect(deriveManagedFailureTier(record, undefined, NOW)).toBe(
      "matching-column-blank",
    );
  });

  test("no name too long for the record, and no list where none is left", () => {
    const long = { name: "x".repeat(257), type: "ssn" as const };
    const kept = { name: "x".repeat(256), type: "ssn" as const };
    expect(
      recordAfter(refusalNaming([long, kept])).lastRun?.blankColumns,
    ).toEqual([kept]);
    const { lastRun } = recordAfter(refusalNaming([long]));
    expect(lastRun?.failureKind).toBe("matching-column-blank");
    expect(lastRun).not.toHaveProperty("blankColumns");
  });

  test("a connection failure where the data exchange had begun", () => {
    const refusal = refusalOver("ssn");
    expect(benignRerunOutcome(refusal, false)).toBe("matching-column-blank");
    expect(benignRerunOutcome(refusal, true)).toBeUndefined();
    expect(rerunFailureLastRun(refusal, NOW, false, true)?.failureKind).toBe(
      "transport",
    );
  });
});

describe("where the run is reported", () => {
  const stopped = recordAfter(refusalOver("ssn"));

  test("the page says it as the run stops and at a later visit", () => {
    const live = classifyManagedRunFailure(
      refusalOver("ssn"),
      { atLaunch: stopped, afterRun: stopped },
      undefined,
      NOW,
      false,
    );
    expect(live).toMatchObject({
      kind: "matching-column-blank",
      message: expect.stringContaining(
        `C${SSN.slice(1)} in any row. The run stopped before connecting, ` +
          `and nothing left this device.${LATER} Correct the input file, or ` +
          'tick "May be blank" for the column under Local settings on this ' +
          "page.",
      ),
    });
    expect(managedRunRetryable(live)).toBe(false);
    expect(recordedRunFailure(stopped, undefined, NOW, false)).toEqual(live);
    expect(recordedRunFailure(stopped, undefined, NOW, true)).toBeUndefined();
  });

  test("the list and the history name the column", () => {
    expect(savedExchangeRow(stopped, undefined, NOW).status).toBe(
      `Last run stopped before connecting: ${SSN} in any row ` +
        `(${dateTimeLabel(new Date(RUN_AT))}); correct the input file, or ` +
        'tick "May be blank" on the exchange\'s page',
    );
    const [entry] = runHistoryEntries(stopped);
    expect(entry.failure).toBe(`${SSN} in any row`);
    expect(entry.disclosure).toContain("Nothing was disclosed");
  });

  test("the notification says what stopped and what to do", () => {
    expect(noticeOf(stopped)?.body).toBe(
      `Riverbend quarterly: The run stopped before connecting: ${SSN} in ` +
        'any row. Correct the input file, or open this app and tick "May be ' +
        `blank" for the column on this exchange's page.${LATER}`,
    );
  });

  test("the notification names two columns, and counts names too long for it", () => {
    expect(noticeOf(recordAfter(refusalOver("ssn", "dob")))?.body).toContain(
      `${SSN} and ${DOB} in any row. Correct the input file, or ` +
        'open this app and tick "May be blank" for each column on this',
    );
    const long = (letter: string) => ({
      name: letter.repeat(100),
      type: "ssn" as const,
    });
    expect(
      noticeOf(recordAfter(refusalNaming([long("a"), long("b")])))?.body,
    ).toContain(
      "The run stopped before connecting: 2 columns used for matching have " +
        "no usable value in any row.",
    );
    expect(
      noticeOf(
        recordAfter(refusalNaming([{ ...long("a"), name: "a".repeat(200) }])),
      )?.body,
    ).toContain(
      "The run stopped before connecting: a column used for matching has no " +
        "usable value in any row.",
    );
  });

  test.each(["8924", "***-**-8924"])(
    "a column of %s is recorded and reported as holding the last four digits",
    (ssn) => {
      const record = recordAfter(refusalOver({ ssn }));
      expect(record.lastRun?.blankColumns).toEqual([
        { name: "ssn", type: "ssn", lastFourOnly: true },
      ]);
      const clause =
        'column "\u2068ssn\u2069" holds only the last four digits of a ' +
        "Social Security number, so the keys that need the full number would " +
        "find nothing";
      expect(recordedRunFailure(record, undefined, NOW, false)?.message).toBe(
        `C${clause.slice(1)}. The run stopped before connecting, and nothing ` +
          `left this device.${LATER} Correct the input file, or tick "May be ` +
          'blank" for the column under Local settings on this page.',
      );
      expect(savedExchangeRow(record, undefined, NOW).status).toContain(clause);
      expect(runHistoryEntries(record)[0].failure).toBe(clause);
      expect(noticeOf(record)?.body).toBe(
        `Riverbend quarterly: The run stopped before connecting: ${clause}. ` +
          'Correct the input file, or open this app and tick "May be blank" ' +
          `for the column on this exchange's page.${LATER}`,
      );
    },
  );

  test("a name too long for the notification still says last four digits", () => {
    const named = (letter: string) => ({
      name: letter.repeat(200),
      type: "ssn" as const,
      lastFourOnly: true as const,
    });
    expect(noticeOf(recordAfter(refusalNaming([named("a")])))?.body).toContain(
      "The run stopped before connecting: a column used for matching holds " +
        "only the last four digits of a Social Security number.",
    );
    expect(
      noticeOf(recordAfter(refusalNaming([named("a"), named("b")])))?.body,
    ).toContain("2 columns used for matching are missing values.");
  });

  test("another blank column notifies again, and the same one does not", () => {
    const tag = noticeOf(stopped)?.tag;
    expect(noticeOf(recordAfter(refusalOver("ssn")))?.tag).toBe(tag);
    expect(noticeOf(recordAfter(refusalOver("dob")))?.tag).not.toBe(tag);
  });
});

describe("once the column is allowed to be blank", () => {
  const both = recordAfter(refusalOver("ssn", "dob"));
  const titleOf = (record: ManagedExchangeRecord) =>
    recordedRunFailure(record, undefined, NOW, false)?.title;

  test("every place says to run the exchange again", () => {
    const allowed = allowing(both, ["ssn", "dob"]);
    expect(noticeOf(allowed)?.body).toContain(
      "You have since allowed them to be blank, so open this app and run " +
        "this exchange again.",
    );
    expect(savedExchangeRow(allowed, undefined, NOW).status).toContain(
      "you have since allowed this, so run this exchange again",
    );
    expect(
      recordedRunFailure(allowed, undefined, NOW, false)?.message,
    ).toContain(
      "You have since allowed them to be blank, so run this exchange again.",
    );
    expect(titleOf(allowed)).toBe("The run could not be completed");
  });

  test("one of two allowed still asks for the other", () => {
    const allowed = allowing(both, ["ssn"]);
    expect(titleOf(allowed)).toBe(titleOf(both));
    expect(noticeOf(allowed)?.body).toContain(
      'tick "May be blank" for the column on this',
    );
  });
});
