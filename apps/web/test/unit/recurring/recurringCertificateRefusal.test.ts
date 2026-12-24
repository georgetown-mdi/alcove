import { describe, expect, test, vi } from "vitest";

import {
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
  PSI_SET_REFUSED_ABORT_REASON,
} from "@alcove/connection/partnerAbortFrame";
import {
  assertPartnerCertificateTrusted,
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { PeerAbortError } from "@alcove/errors/errors";
import { ReceiptVerificationError } from "@alcove/core/records/signedReceipt";

import {
  PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY,
  PARTNER_REFUSED_CERTIFICATE_TITLE,
  RECURRING_CERTIFICATE_REMEDY,
} from "@psi/managed/managedFailureCopy";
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
import { webRemedyForCause } from "@exchange/webFailureRemedy";

import { managedRecordFixture as record } from "../../utils/managedRecordFixture";

import type { ManagedExchangeLastRun } from "@psi/managed/managedExchangeRecord";

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../../utils/clientConfigMock")).clientConfigMock(
    importOriginal,
    { isConsoleBuild: () => false },
  ),
);

const NOW = Date.parse("2026-07-14T12:00:00.000Z");
const RUN_AT = Date.parse("2026-07-14T09:00:00.000Z");

const stamped: ManagedExchangeLastRun = {
  at: new Date(RUN_AT).toISOString(),
  outcome: "failed",
  failureKind: "partner-refused-certificate",
};

/** The error a run raises where the partner stopped it over this party's
 * certificate, as core raises it from the partner's abort. */
function partnerCertificateStop(
  certificate: "absent" | "divergent",
): PeerAbortError {
  const cause = { kind: "partner-refused-certificate", certificate } as const;
  return markFailureCause(
    new PeerAbortError(
      undefined,
      certificate === "absent"
        ? PARTNER_CERTIFICATE_ABSENT_ABORT_REASON
        : PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
      failureCauseSentence(cause),
    ),
    cause,
  );
}

/** What a recurring run's live alert shows for `error`, raised at the terms
 * exchange. */
function recurringFailure(
  error: Error,
): ReturnType<typeof classifyManagedRunFailure> {
  const lastRun = rerunFailureLastRun(error, RUN_AT, false, false);
  return classifyManagedRunFailure(
    error,
    { atLaunch: record(), afterRun: { ...record(), lastRun } },
    undefined,
    NOW,
    false,
  );
}

const REMEDY =
  "To keep running this exchange, ask your partner to stop signing receipts " +
  "for it. Or, to sign receipts too, turn on 'Sign a receipt' under " +
  "'Signed receipt' on this exchange's page.";

const DIVERGENT_REMEDY =
  "Their run stopped too. Ask your partner to check with you that the " +
  "fingerprint this exchange signs with ('Copy fingerprint' under 'Signing " +
  "identities' on the home page) is yours and to trust it on their side, " +
  "then run this exchange again. If this browser still holds the identity " +
  "they have on file for you, choose it under 'Signed receipt' on this " +
  "exchange's page instead.";

describe("a partner that stops a recurring run over this party's certificate", () => {
  test.each(["absent", "divergent"] as const)(
    "a %s refusal stamps its own kind, whatever the phase or a stop",
    (certificate) => {
      const error = partnerCertificateStop(certificate);
      for (const dataExchangeStarted of [false, true])
        for (const aborted of [false, true]) {
          const lastRun = rerunFailureLastRun(
            error,
            RUN_AT,
            aborted,
            dataExchangeStarted,
          );
          expect(lastRun).toEqual(stamped);
          expect(lastRunSchema.safeParse(lastRun).success).toBe(true);
          expect(benignRerunOutcome(error, dataExchangeStarted)).toBe(
            "partner-refused-certificate",
          );
        }
    },
  );

  test.each(["absent", "divergent"] as const)(
    "a %s refusal names the certificate and offers no retry",
    (certificate) => {
      const failure = recurringFailure(partnerCertificateStop(certificate));
      expect(failure.kind).toBe("partner-refused-certificate");
      expect(failure.title).toBe(
        certificate === "absent"
          ? "Your partner signs receipts"
          : "Your partner has a different fingerprint for you",
      );
      expect(failure.message).not.toMatch(/temporary connection problem/);
      expect(failure.recovery).toBe("ask-partner");
      expect(managedRunRetryable(failure)).toBe(false);
      expect(failure.reportedCause).toBeUndefined();
    },
  );

  test("a partner that signs gets the catalog's sentence, then the way to keep the exchange before the way to sign", () => {
    const failure = recurringFailure(partnerCertificateStop("absent"));
    expect(failure.message).toBe(
      "Your partner stopped the exchange because they sign receipts and " +
        "this exchange does not. Running it again stops the same way. " +
        REMEDY,
    );
  });

  test("a partner holding another fingerprint is answered with their trust of this one, never a re-invite", () => {
    expect(DIVERGENT_REMEDY).not.toMatch(/invit/);
    expect(RECURRING_CERTIFICATE_REMEDY).toBe(REMEDY);
    expect(PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY).toBe(DIVERGENT_REMEDY);
    expect(
      webRemedyForCause({
        kind: "partner-refused-certificate",
        certificate: "absent",
      }),
    ).toBe(REMEDY);
    expect(
      webRemedyForCause({
        kind: "partner-refused-certificate",
        certificate: "divergent",
      }),
    ).toBe(DIVERGENT_REMEDY);
    expect(recurringFailure(partnerCertificateStop("divergent")).message).toBe(
      "Your partner stopped the exchange because they have a different " +
        "signing fingerprint on file for you. Running it again stops the " +
        `same way. ${DIVERGENT_REMEDY}`,
    );
  });

  test("a one-off seat keeps its own copy, with no recurring step", () => {
    for (const certificate of ["absent", "divergent"] as const) {
      const failure = failureFor(
        "exchange",
        partnerCertificateStop(certificate),
        { seat: "inviter" },
      );
      expect(failure.message).toContain("Start over with a fresh invitation");
      expect(failure.message).not.toContain("recurring");
      expect(failure.reportedCause).toBeUndefined();
    }
  });
});

describe("a recurring run's certificate refusal read back from the record", () => {
  test("a stored record holding the kind parses", () => {
    const stored = JSON.parse(
      JSON.stringify(record({ lastRun: stamped })),
    ) as unknown;
    expect(parseManagedExchangeRecord(stored).lastRun).toEqual(stamped);
  });

  test("the next visit names the refusal and its remedy, with no retry", () => {
    const failure = managedRunFailureFromRecord(
      record({ lastRun: stamped }),
      undefined,
      NOW,
    );
    if (failure === undefined)
      throw new Error("expected the certificate refusal alert");
    expect(failure.kind).toBe("partner-refused-certificate");
    expect(failure.title).toBe("Your partner signs receipts");
    expect(failure.message).toBe(
      "The last run stopped because your partner signs receipts and this " +
        `exchange does not. Running it again stops the same way. ${REMEDY}`,
    );
    expect(failure.recovery).toBe("ask-partner");
    expect(managedRunRetryable(failure)).toBe(false);
    expect(failure.reportedCause).toBeUndefined();
  });

  test("an unattended run's notification, list row, and history name the state", () => {
    const stored = record({ lastRun: stamped });
    expect(deriveManagedFailureTier(stored, undefined, NOW)).toBe(
      "partner-refused-certificate",
    );
    const notice = betweenVisitNotice({
      record: stored,
      local: undefined,
      caughtUpMisses: 0,
      disposition: "failed",
      now: NOW,
    });
    expect(notice?.kind).toBe("partner-refused-certificate");
    expect(notice?.title).toBe(PARTNER_REFUSED_CERTIFICATE_TITLE);
    expect(notice?.title).toBe("Your partner signs receipts");
    expect(notice?.body).toContain("every later window stops the same way");
    expect(notice?.body.endsWith(REMEDY)).toBe(true);
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped: your partner signs receipts and this exchange does not \(.*\); ask your partner to stop signing receipts for it$/,
    );
    const [entry] = runHistoryEntries({
      exchangeFile: stored.exchangeFile,
      lastRun: stamped,
    });
    expect(entry.failure).toBe(
      "your partner's run refused how this exchange signs receipts",
    );
    expect(entry.disclosure).toMatch(/^The run did not complete/);
    expect(lastRunMayHaveSentPayload({ lastRun: stamped })).toBe(true);
  });
});

describe("the stamps of the failures beside the certificate refusal", () => {
  const at = new Date(RUN_AT).toISOString();
  const cases: ReadonlyArray<{
    name: string;
    error: unknown;
    aborted: boolean;
    failureKind: ManagedExchangeLastRun["failureKind"];
    refusedInRound?: true;
  }> = [
    {
      name: "a partner's abort with no kept reason",
      error: new PeerAbortError(),
      aborted: false,
      failureKind: "transport",
    },
    {
      name: "a partner's refusal to send its set",
      error: new PeerAbortError(undefined, PSI_SET_REFUSED_ABORT_REASON),
      aborted: false,
      failureKind: "partner-refused-set",
      refusedInRound: true,
    },
    {
      name: "a dropped connection",
      error: new Error("connection closed"),
      aborted: false,
      failureKind: "transport",
    },
    {
      name: "a stopped run",
      error: new PeerAbortError(),
      aborted: true,
      failureKind: "cancelled",
    },
  ];

  test.each(cases)(
    "$name keeps its stamp",
    ({ error, aborted, failureKind, refusedInRound }) => {
      expect(rerunFailureLastRun(error, RUN_AT, aborted, true)).toEqual({
        at,
        outcome: "failed",
        failureKind,
        ...(refusedInRound === undefined ? {} : { refusedInRound }),
      });
    },
  );
});

// Core's receipt-time pin check runs in this browser too, and a recurring run
// shows its text as the reported cause, so the hand edit it names must read
// as the command-line route.
describe("a recurring run whose receipt swap refuses the partner's certificate", () => {
  test.each([
    ["unpinned", "or, on the command line, set signing.partner_fingerprint"],
    ["divergent", "on the command line, set signing.partner_fingerprint"],
  ] as const)(
    "the %s refusal is shown with the hand edit as the command-line route",
    async (condition, commandLineRoute) => {
      const partner = await generateSigningIdentity("Partner Agency");
      const other = await generateSigningIdentity("Partner Agency");
      const pin =
        condition === "unpinned"
          ? undefined
          : await computeCertificateFingerprint(other.certificate);
      const refusal: unknown = await assertPartnerCertificateTrusted(
        partner.certificate,
        pin,
      ).then(
        () => undefined,
        (err: unknown) => err,
      );
      if (!(refusal instanceof Error))
        throw new Error("expected the pin check to refuse");
      expect(refusal.message).toContain(commandLineRoute);
      const error = new ReceiptVerificationError(
        `partner certificate is not trusted: ${refusal.message}`,
        { cause: refusal },
      );
      const lastRun = rerunFailureLastRun(error, RUN_AT, false, true);
      const failure = classifyManagedRunFailure(
        error,
        { atLaunch: record(), afterRun: { ...record(), lastRun } },
        undefined,
        NOW,
        true,
      );
      expect(failure.reportedCause).toContain(refusal.message);
    },
  );
});
