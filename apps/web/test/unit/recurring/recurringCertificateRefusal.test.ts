import { describe, expect, test, vi } from "vitest";

import {
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
  PeerAbortError,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/core";

import { classifyManagedRunFailure } from "@recurring/managedRunLaunchModel";
import { failureFor } from "@exchange/useInviterExchange";
import { rerunFailureLastRun } from "@psi/managed/managedRun";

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

describe("a partner that stops a recurring run over this party's certificate", () => {
  test("a partner that signs gets core's sentence, then the way to sign or to keep the exchange", () => {
    const failure = recurringFailure(partnerCertificateStop("absent"));
    expect(failure.reportedCause).toBe(
      "Your partner stopped the exchange because they sign receipts and " +
        "this exchange does not. To sign too, set up a new exchange with " +
        "'Sign a receipt' turned on under 'Signed receipt': a recurring " +
        "exchange does not sign receipts yet. To keep running this one, ask " +
        "your partner to stop signing receipts for it.",
    );
  });

  test("a partner holding another fingerprint gets core's sentence, then where to copy this party's", () => {
    const failure = recurringFailure(partnerCertificateStop("divergent"));
    expect(failure.reportedCause).toContain(
      "they have a different signing fingerprint on file for you. Send your " +
        "partner the fingerprint of the identity you sign with ('Copy " +
        "fingerprint' under 'Signing identities' on the home page)",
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
