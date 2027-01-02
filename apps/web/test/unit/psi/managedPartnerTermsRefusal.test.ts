import { describe, expect, test } from "vitest";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { exchangeTerms } from "@alcove/exchange/protocolSetup";

import {
  TERMS_DIFFER,
  TERMS_DIFFER_PLAN,
  TERMS_DIFFER_STOPPED,
} from "@alcove/failure-causes/termsDifference";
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
  lastRunMayHaveSentPayload,
  runHistoryEntries,
} from "@recurring/managedDetailModel";
import {
  lastRunSchema,
  parseManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import { betweenVisitNotice } from "@psi/managed/betweenVisitNotice";
import { deriveManagedFailureTier } from "@psi/managed/managedFailureTiers";
import { failureFor } from "@exchange/runFailure";
import { savedExchangeRow } from "@recurring/savedExchangesModel";

import { managedRecordFixture as record } from "../../utils/managedRecordFixture";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedExchangeLastRun } from "@psi/managed/managedExchangeRecord";

// A managed exchange whose partner refused its linkage terms at the terms
// exchange: the run records a kind of its own, and the live launch, the next
// visit, the notification, the list row, and the run history state the terms
// refusal and its next step rather than a connection problem.

const NOW = Date.parse("2026-07-14T12:00:00.000Z");
const RUN_AT = "2026-07-14T09:00:00.000Z";

const terms: LinkageTerms = {
  version: "1.0.0",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

/** The responder refuses on the algorithm; the initiator's run is the one its
 * abort ends. */
async function bothRefusals(): Promise<{ refused: Error; partner: Error }> {
  const [initiatorConn, responderConn] = createMessagePipe();
  const [initiator, responder] = await Promise.allSettled([
    exchangeTerms(initiatorConn, "initiator", terms, 1),
    exchangeTerms(
      responderConn,
      "responder",
      { ...terms, algorithm: "psi-c" },
      1,
    ),
  ]);
  if (initiator.status !== "rejected" || responder.status !== "rejected")
    throw new Error("expected both parties to refuse");
  return {
    refused: responder.reason as Error,
    partner: initiator.reason as Error,
  };
}

/** The responder declines the initiator's changed legal agreement; the
 * initiator's run is the one its abort ends. */
async function changeNotAccepted(): Promise<Error> {
  const agreement = {
    reference: "DUA-1",
    purpose: "research",
    expirationDate: "2099-01-01",
  };
  const declined = new Error("declined");
  const [initiatorConn, responderConn] = createMessagePipe();
  const [initiator, responder] = await Promise.allSettled([
    exchangeTerms(
      initiatorConn,
      "initiator",
      { ...terms, legalAgreement: { ...agreement, reference: "DUA-2" } },
      1,
    ),
    exchangeTerms(
      responderConn,
      "responder",
      { ...terms, legalAgreement: agreement },
      1,
      undefined,
      undefined,
      undefined,
      undefined,
      { onTermsChange: () => Promise.reject(declined) },
    ),
  ]);
  if (
    initiator.status !== "rejected" ||
    responder.status !== "rejected" ||
    responder.reason !== declined
  )
    throw new Error("expected the responder to decline the change");
  return initiator.reason as Error;
}

const stamped: ManagedExchangeLastRun = {
  at: RUN_AT,
  outcome: "failed",
  failureKind: "partner-refused-terms",
};

const MESSAGE =
  "Your partner's linkage terms and yours differ, so your partner's run " +
  "stopped. No linkage key or payload was sent. Later runs stop the same way " +
  "until this is settled. One of you applies the other's terms, or you both " +
  "agree on new ones, then you both run the exchange again. To have your " +
  "partner apply yours, choose Make a terms update under Change terms on " +
  "this exchange's page and send it to them. To apply theirs, ask them for " +
  "one and apply it there.";

describe("a managed exchange whose partner refused its linkage terms", () => {
  test("records the partner's refusal as its own kind, whatever the phase", async () => {
    const { partner } = await bothRefusals();
    for (const dataExchangeStarted of [false, true]) {
      const lastRun = rerunFailureLastRun(
        partner,
        Date.parse(RUN_AT),
        false,
        dataExchangeStarted,
      );
      expect(lastRun).toEqual(stamped);
      expect(lastRunSchema.safeParse(lastRun).success).toBe(true);
      expect(benignRerunOutcome(partner, dataExchangeStarted)).toBe(
        "partner-refused-terms",
      );
    }
  });

  test("records a partner that did not accept this party's changed terms as the partner's refusal", async () => {
    const notAccepted = await changeNotAccepted();
    expect(
      rerunFailureLastRun(notAccepted, Date.parse(RUN_AT), false, false),
    ).toEqual(stamped);
    expect(benignRerunOutcome(notAccepted, false)).toBe(
      "partner-refused-terms",
    );
    expect(failureFor("exchange", notAccepted).title).toBe(TERMS_DIFFER);
  });

  test("this party's own refusal keeps the terms-change kind", async () => {
    const { refused } = await bothRefusals();
    expect(
      rerunFailureLastRun(refused, Date.parse(RUN_AT), false, true),
    ).toEqual({ at: RUN_AT, outcome: "failed", failureKind: "terms-change" });
    expect(benignRerunOutcome(refused, true)).toBeUndefined();
  });

  test("a live launch and the next visit state the refusal and its step, with no retry", async () => {
    const { partner } = await bothRefusals();
    const live = classifyManagedRunFailure(
      partner,
      { atLaunch: record(), afterRun: record() },
      undefined,
      NOW,
      true,
    );
    const recorded = managedRunFailureFromRecord(
      record({ lastRun: stamped }),
      undefined,
      NOW,
    );
    for (const failure of [live, recorded]) {
      if (failure === undefined)
        throw new Error("expected the partner-refused-terms alert");
      expect(failure.kind).toBe("partner-refused-terms");
      expect(failure.message).toBe(MESSAGE);
      expect(managedRunRetryable(failure)).toBe(false);
    }
    // The terms that differ, under the label, as the one-shot alert shows them.
    expect(live.reportedCause).toBe(
      "Your partner stopped the exchange because the linkage terms differ. " +
        "You chose to reveal the matched identifiers, and your partner chose " +
        "count only.",
    );
    expect(recorded !== undefined && recorded.reportedCause).toBeUndefined();
  });

  test("the one-shot alert states the same refusal in its own words", async () => {
    const { partner } = await bothRefusals();
    const oneShot = failureFor("exchange", partner);
    expect(oneShot.title).toBe(TERMS_DIFFER);
    expect(
      oneShot.message.startsWith(
        `${TERMS_DIFFER_STOPPED} ${TERMS_DIFFER_PLAN}`,
      ),
    ).toBe(true);
  });

  test("an unattended run's notification, list row, and history name the state", () => {
    const stored = record({ lastRun: stamped });
    expect(deriveManagedFailureTier(stored, undefined, NOW)).toBe(
      "partner-refused-terms",
    );
    const notice = betweenVisitNotice({
      record: stored,
      local: undefined,
      caughtUpMisses: 0,
      disposition: "failed",
      now: NOW,
    });
    expect(notice?.kind).toBe("partner-refused-terms");
    expect(notice?.body).toBe(
      `${stored.label}: Your partner's linkage terms and yours differ, so ` +
        "your partner's run stopped. Agree on the terms with your partner, then open " +
        "this app to send yours or apply theirs. Later runs stop the same way " +
        "until this is settled.",
    );
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped: your partner's terms and yours differ \(.*\); agree on the terms through a terms update$/,
    );
    const [entry] = runHistoryEntries({
      exchangeFile: stored.exchangeFile,
      lastRun: stamped,
    });
    expect(entry.failure).toBe("your partner's run refused your linkage terms");
    expect(entry.disclosure).toMatch(
      /^No linkage key or payload was sent\. Your partner may have your terms/,
    );
    expect(lastRunMayHaveSentPayload({ lastRun: stamped })).toBe(false);
  });

  test("a record an earlier build stamped for the same refusal still loads", () => {
    // The shape an earlier build wrote: the refusal recorded as a connection
    // failure, with no kind of its own. It reads unchanged and keeps the
    // connection state it showed before.
    const earlier = JSON.parse(
      JSON.stringify({
        ...record({
          lastRun: { at: RUN_AT, outcome: "failed", failureKind: "transport" },
        }),
        schemaVersion: "alcove-managed-exchange/v4",
      }),
    ) as unknown;
    const loaded = parseManagedExchangeRecord(earlier);
    expect(loaded.lastRun).toEqual({
      at: RUN_AT,
      outcome: "failed",
      failureKind: "transport",
    });
    expect(managedRunFailureFromRecord(loaded, undefined, NOW)?.kind).toBe(
      "transport",
    );
  });
});
