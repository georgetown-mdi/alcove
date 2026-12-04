import { describe, expect, test, vi } from "vitest";

import {
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
  PeerAbortError,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/core";

import {
  classifyManagedRunFailure,
  managedRunRetryable,
} from "@recurring/managedRunLaunchModel";
import { failureFor } from "@exchange/useInviterExchange";
import { rerunFailureLastRun } from "@psi/managed/managedRun";
import { webRemedyForCause } from "@exchange/webFailureRemedy";

import { managedRecordFixture as record } from "../../utils/managedRecordFixture";

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../../utils/clientConfigMock")).clientConfigMock(
    importOriginal,
    { isConsoleBuild: () => false },
  ),
);

const NOW = Date.parse("2026-07-14T12:00:00.000Z");
const RUN_AT = Date.parse("2026-07-14T09:00:00.000Z");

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

const ABSENT_REMEDY =
  "To keep running this exchange, ask your partner to stop signing receipts " +
  "for it. Or, to sign receipts too, set up a new exchange with 'Sign a " +
  "receipt' turned on under 'Signed receipt': a recurring exchange does not " +
  "sign receipts yet.";

describe("a partner that stops a recurring run over this party's certificate", () => {
  test.each(["absent", "divergent"] as const)(
    "a %s refusal names the certificate and offers no retry",
    (certificate) => {
      const failure = recurringFailure(partnerCertificateStop(certificate));
      expect(failure.kind).toBe("partner-refused-set");
      expect(failure.title).toBe(
        "Your partner refused this run over the signing certificate",
      );
      expect(failure.message).not.toMatch(/temporary connection problem/);
      expect(failure.recovery).toBe("ask-partner");
      expect(managedRunRetryable(failure)).toBe(false);
      expect(failure.reportedCause).toBeUndefined();
    },
  );

  test("a partner that signs gets core's sentence, then the way to keep the exchange before the way to sign", () => {
    const failure = recurringFailure(partnerCertificateStop("absent"));
    expect(failure.message).toBe(
      "Your partner stopped the exchange because they sign receipts and " +
        "this exchange does not. Running it again stops the same way. " +
        ABSENT_REMEDY,
    );
  });

  test("the divergent remedy is the absent one, since a recurring run signs nothing", () => {
    expect(
      webRemedyForCause({
        kind: "partner-refused-certificate",
        certificate: "divergent",
      }),
    ).toBe(ABSENT_REMEDY);
    expect(
      webRemedyForCause({
        kind: "partner-refused-certificate",
        certificate: "absent",
      }),
    ).toBe(ABSENT_REMEDY);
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
