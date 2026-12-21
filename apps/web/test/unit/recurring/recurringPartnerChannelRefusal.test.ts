import { describe, expect, test, vi } from "vitest";

import {
  PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  failureCauseSentence,
} from "@alcove/core";

import {
  benignRerunOutcome,
  rerunFailureLastRun,
} from "@psi/managed/managedRun";
import {
  classifyManagedRunFailure,
  managedRunRetryable,
} from "@recurring/managedRunLaunchModel";
import { PARTNER_CHANNEL_NOT_RELIABLE_TITLE } from "@exchange/webFailureRemedy";
import { failureFor } from "@exchange/useInviterExchange";
import { partnerChannelRefusal } from "@psi/transport/partnerChannel";

import { managedRecordFixture as record } from "../../utils/managedRecordFixture";

import type { DataConnection } from "peerjs";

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

  test("shows core's sentence and the remedy under its title, and offers no retry", () => {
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
