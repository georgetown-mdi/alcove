import { describe, expect, test, vi } from "vitest";

import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { AuthenticationError } from "@alcove/errors/errors";

import {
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
  parseManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import { runHistoryEntries } from "@recurring/managedDetailModel";
import { savedExchangeRow } from "@recurring/savedExchangesModel";

import {
  SFTP_RECORD_FIELDS,
  sftpSharedNameAtEntryError,
  sftpSharedNameError,
} from "../../utils/sftpNoShow";
import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type {
  ManagedExchangeFailureKind,
  ManagedExchangeLastRun,
} from "@psi/managed/managedExchangeRecord";

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../../utils/clientConfigMock")).clientConfigMock(
    importOriginal,
    { isConsoleBuild: () => false },
  ),
);

const NOW = Date.parse("2026-07-14T12:00:00.000Z");
const RUN_AT = Date.parse("2026-07-14T09:00:00.000Z");

const record = (fields?: Parameters<typeof managedRecordFixture>[0]) =>
  managedRecordFixture({ ...SFTP_RECORD_FIELDS, ...fields });

const stamped = (
  failureKind: ManagedExchangeFailureKind,
): ManagedExchangeLastRun => ({
  at: new Date(RUN_AT).toISOString(),
  outcome: "failed",
  failureKind,
});

function unconfirmedWrite(): Promise<unknown> {
  const cause = {
    kind: "message-write-unconfirmed",
    failure: "write-incomplete",
  } as const;
  return Promise.resolve(
    markFailureCause(new Error(failureCauseSentence(cause)), cause),
  );
}

const CASES = [
  ["shared-name", "while it waited", sftpSharedNameError],
  ["shared-name", "as it started", sftpSharedNameAtEntryError],
  ["message-write-unconfirmed", "", unconfirmedWrite],
] as const;

describe.each(CASES)(
  "a recurring run over SFTP that ended in %s %s",
  (kind, _when, fails) => {
    test("stamps its own kind, which a stored record reads back", async () => {
      const lastRun = rerunFailureLastRun(await fails(), RUN_AT, false, false);
      expect(lastRun).toEqual(stamped(kind));
      expect(lastRunSchema.safeParse(lastRun).success).toBe(true);
      const stored: unknown = JSON.parse(JSON.stringify(record({ lastRun })));
      expect(parseManagedExchangeRecord(stored).lastRun).toEqual(lastRun);
    });

    test("shows the same state live whether or not the record took its stamp", async () => {
      const error = await fails();
      const shown = (lastRun: ManagedExchangeLastRun | undefined) =>
        classifyManagedRunFailure(
          error,
          { atLaunch: record(), afterRun: record({ lastRun }) },
          undefined,
          NOW,
          false,
        );
      expect(shown(stamped(kind)).kind).toBe(kind);
      expect(shown(stamped("transport"))).toEqual(shown(stamped(kind)));
      expect(shown(undefined)).toEqual(shown(stamped(kind)));
    });
  },
);

const SHARED_NAME_MESSAGE =
  "The exchange folder holds a file with this side's name, so the run stopped " +
  "without meeting your partner. The likely cause is that both sides set the " +
  "same name: ask your partner to change peer_id in their alcove.yaml so the " +
  "two names differ, then run again.";

describe("the next visit to an exchange a scheduled run left in one of the kinds", () => {
  const visited = (
    lastRun: ManagedExchangeLastRun,
    fields = {},
    runInProgress = false,
  ) =>
    recordedRunFailure(
      record({ lastRun, ...fields }),
      undefined,
      NOW,
      runInProgress,
    );

  test("shows the live shared-name message, with the step for a leftover file under a condition", async () => {
    const live = classifyManagedRunFailure(
      await sftpSharedNameError(),
      { atLaunch: record(), afterRun: record() },
      undefined,
      NOW,
      false,
    );
    expect(live.message).toBe(SHARED_NAME_MESSAGE);
    expect(visited(stamped("shared-name"))).toEqual({
      kind: "shared-name",
      title: live.title,
      message:
        `${live.message} If instead the file is left over from an earlier run ` +
        "of this side, remove it after confirming no other session is using " +
        "this folder, then run again.",
      recovery: "none",
    });
  });

  test("shows the live state of an unconfirmed message write, with no retry", async () => {
    const live = classifyManagedRunFailure(
      await unconfirmedWrite(),
      { atLaunch: record(), afterRun: record() },
      undefined,
      NOW,
      true,
    );
    const later = visited(stamped("message-write-unconfirmed"));
    expect(later).toEqual(live);
    expect(later && managedRunRetryable(later)).toBe(false);
  });

  test("shows neither while a run is in progress", () => {
    expect(visited(stamped("shared-name"), {}, true)).toBeUndefined();
    expect(
      visited(stamped("message-write-unconfirmed"), {}, true),
    ).toBeUndefined();
  });

  test("shows neither once the secret expired, nor for a run that failed another way or succeeded", () => {
    const expires = "2026-07-14T10:00:00.000Z";
    expect(visited(stamped("shared-name"), { expires })).toBeUndefined();
    expect(
      visited(stamped("message-write-unconfirmed"), { expires }),
    ).toBeUndefined();
    expect(visited(stamped("transport"))).toBeUndefined();
    expect(
      visited({ at: new Date(RUN_AT).toISOString(), outcome: "succeeded" }),
    ).toBeUndefined();
  });
});

describe("the shared-name kind", () => {
  test("is not stamped once the data exchange began", async () => {
    const error = await sftpSharedNameError();
    expect(benignRerunOutcome(error, false)).toBe("shared-name");
    expect(benignRerunOutcome(error, true)).toBeUndefined();
    expect(rerunFailureLastRun(error, RUN_AT, false, true)?.failureKind).toBe(
      "transport",
    );
  });

  test("the list row and the history name it, and that nothing was disclosed", () => {
    const stored = record({ lastRun: stamped("shared-name") });
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped: the exchange folder holds a file with this side's name \(.*\); ask your partner to change peer_id in their alcove\.yaml$/,
    );
    const [entry] = runHistoryEntries(stored);
    expect(entry.failure).toBe(
      "the exchange folder holds a file with this side's name",
    );
    expect(entry.disclosure).toMatch(/^Nothing was disclosed/);
  });
});

describe("the message-write-unconfirmed kind", () => {
  test("is stamped after the data exchange began too, and never over a stopped run", async () => {
    const error = await unconfirmedWrite();
    expect(rerunFailureLastRun(error, RUN_AT, false, true)).toEqual(
      stamped("message-write-unconfirmed"),
    );
    expect(rerunFailureLastRun(error, RUN_AT, true, true)).toEqual(
      stamped("cancelled"),
    );
  });

  test("never replaces a failed-closed handshake's own kind", async () => {
    const error = new AuthenticationError("key confirmation mismatch", {
      cause: await unconfirmedWrite(),
    });
    expect(rerunFailureLastRun(error, RUN_AT, false, false)).toEqual(
      stamped("auth"),
    );
  });

  test("the list row and the history name it, and leave a send open", () => {
    const stored = record({ lastRun: stamped("message-write-unconfirmed") });
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped: a message may or may not have reached your partner \(.*\); clear the exchange folder on the server, then both start again$/,
    );
    const [entry] = runHistoryEntries(stored);
    expect(entry.failure).toBe(
      "a message may or may not have reached your partner",
    );
    expect(entry.disclosure).toMatch(/^The run did not complete\./);
  });
});
