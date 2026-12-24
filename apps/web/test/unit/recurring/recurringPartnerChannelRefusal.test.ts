import { describe, expect, test, vi } from "vitest";

import {
  PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";

import {
  benignRerunOutcome,
  rerunFailureLastRun,
} from "@psi/managed/managedRun";
import {
  classifyManagedRunFailure,
  managedRunFailureFromRecord,
  managedRunRetryable,
} from "@recurring/managedRunLaunchModel";
import {
  lastRunSchema,
  parseManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import { PARTNER_CHANNEL_NOT_RELIABLE_TITLE } from "@exchange/webFailureRemedy";
import { deriveManagedFailureTier } from "@psi/managed/managedFailureTiers";
import { failureFor } from "@exchange/runFailure";
import { partnerChannelRefusal } from "@psi/transport/partnerChannel";
import { runHistoryEntries } from "@recurring/managedDetailModel";
import { savedExchangeRow } from "@recurring/savedExchangesModel";

import { managedRecordFixture as record } from "../../utils/managedRecordFixture";

import type { DataConnection } from "peerjs";
import type { ManagedExchangeLastRun } from "@psi/managed/managedExchangeRecord";

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../../utils/clientConfigMock")).clientConfigMock(
    importOriginal,
    { isConsoleBuild: () => false },
  ),
);

const NOW = Date.parse("2026-07-14T12:00:00.000Z");
const RUN_AT = Date.parse("2026-07-14T09:00:00.000Z");

const SENTENCE = failureCauseSentence({ kind: "partner-channel-not-reliable" });

/** The refusal an inviter's run raises when the channel its partner opened is
 * unordered, as the transport raises it. */
function refusal(): Error {
  const error = partnerChannelRefusal({
    dataChannel: { ordered: false, maxRetransmits: null },
  } as unknown as DataConnection);
  if (error === undefined) throw new Error("the channel was not refused");
  return error;
}

function recurringFailure(
  error: Error,
  dataExchangeStarted: boolean,
): ReturnType<typeof classifyManagedRunFailure> {
  const lastRun = rerunFailureLastRun(
    error,
    RUN_AT,
    false,
    dataExchangeStarted,
  );
  return classifyManagedRunFailure(
    error,
    { atLaunch: record(), afterRun: { ...record(), lastRun } },
    undefined,
    NOW,
    dataExchangeStarted,
  );
}

describe("a recurring run that refuses the channel its partner opened", () => {
  test.each([false, true])(
    "reads as its own benign outcome (data exchange started: %s)",
    (dataExchangeStarted) => {
      expect(benignRerunOutcome(refusal(), dataExchangeStarted)).toBe(
        "partner-channel-not-reliable",
      );
    },
  );

  test("shows the catalog's sentence and the remedy under its title, and offers no retry", () => {
    const failure = recurringFailure(refusal(), false);
    expect(failure.kind).toBe("partner-channel-not-reliable");
    expect(failure.title).toBe(PARTNER_CHANNEL_NOT_RELIABLE_TITLE);
    expect(failure.message).toBe(
      `${SENTENCE} ${PARTNER_CHANNEL_NOT_RELIABLE_REMEDY}`,
    );
    expect(failure.message).not.toMatch(/temporary connection problem/);
    expect(failure.recovery).toBe("ask-partner");
    expect(managedRunRetryable(failure)).toBe(false);
    expect(failure.reportedCause).toBeUndefined();
  });

  test("reads the same as the one-shot exchange's failure", () => {
    const failure = recurringFailure(refusal(), false);
    const oneShot = failureFor("exchange", refusal(), { seat: "inviter" });
    expect(oneShot.title).toBe(failure.title);
    expect(oneShot.message).toBe(failure.message);
  });
});

const stamped: ManagedExchangeLastRun = {
  at: new Date(RUN_AT).toISOString(),
  outcome: "failed",
  failureKind: "partner-channel-not-reliable",
};

describe("a recurring run's record of the channel refusal", () => {
  test.each([false, true])(
    "stamps its own kind, not transport (data exchange started: %s)",
    (dataExchangeStarted) => {
      const lastRun = rerunFailureLastRun(
        refusal(),
        RUN_AT,
        false,
        dataExchangeStarted,
      );
      expect(lastRun).toEqual(stamped);
      expect(lastRunSchema.safeParse(lastRun).success).toBe(true);
    },
  );

  test("a stored record holding the kind parses", () => {
    const stored = JSON.parse(
      JSON.stringify(record({ lastRun: stamped })),
    ) as unknown;
    expect(parseManagedExchangeRecord(stored).lastRun).toEqual(stamped);
  });

  test("the next visit shows the state the live run showed, with no retry", () => {
    const stored = record({ lastRun: stamped });
    expect(deriveManagedFailureTier(stored, undefined, NOW)).toBe(
      "partner-channel-not-reliable",
    );
    const live = recurringFailure(refusal(), false);
    const later = managedRunFailureFromRecord(stored, undefined, NOW);
    expect(later).toEqual(live);
    expect(later?.title).toBe(PARTNER_CHANNEL_NOT_RELIABLE_TITLE);
    expect(later?.message).toBe(
      `${SENTENCE} ${PARTNER_CHANNEL_NOT_RELIABLE_REMEDY}`,
    );
    expect(later?.recovery).toBe("ask-partner");
    expect(later !== undefined && managedRunRetryable(later)).toBe(false);
  });

  test("the list row and the history name the state and leave the disclosure open", () => {
    const stored = record({ lastRun: stamped });
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped: your partner's data channel was refused \(.*\); ask your partner to connect with the Alcove web app or command-line application$/,
    );
    const [entry] = runHistoryEntries({
      exchangeFile: stored.exchangeFile,
      lastRun: stamped,
    });
    expect(entry.failure).toBe(
      "your partner opened a data channel that can lose or reorder messages",
    );
    expect(entry.disclosure).toMatch(/^The run did not complete/);
  });
});
