import { describe, expect, test, vi } from "vitest";

import {
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  PeerAbortError,
  ReceiptVerificationError,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/core";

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
  composeManagedExchangeFile,
  lastRunSchema,
} from "@psi/managed/managedExchangeRecord";
import {
  lastRunMayHaveSentPayload,
  runHistoryEntries,
} from "@recurring/managedDetailModel";
import { ManagedSigningIdentityMissingError } from "@psi/managed/managedSigningIdentity";
import { deriveManagedFailureTier } from "@psi/managed/managedFailureTiers";
import { savedExchangeRow } from "@recurring/savedExchangesModel";

import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { PartnerCertificateRefusalKind } from "@alcove/core";

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../../utils/clientConfigMock")).clientConfigMock(
    importOriginal,
    { isConsoleBuild: () => false },
  ),
);

const NOW = Date.parse("2026-07-14T12:00:00.000Z");
const RUN_AT = Date.parse("2026-07-14T09:00:00.000Z");
const OWN = `${"S".repeat(42)}A`;
const PARTNER = `${"P".repeat(42)}A`;

/** A stored exchange that signs with this browser's identity and pins its
 * partner, on `side`. */
function signingRecord(
  overrides: Partial<ManagedExchangeRecord> = {},
): ManagedExchangeRecord {
  return managedRecordFixture({
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: managedRecordFixture().exchangeFile.linkageTerms,
      signing: { mode: "certificate", partnerFingerprint: PARTNER },
    }),
    signingIdentity: { kind: "browser", fingerprint: OWN },
    ...overrides,
  });
}

/** This browser's terms-time refusal of the partner's certificate, as core
 * raises it. */
function ownRefusal(kind: PartnerCertificateRefusalKind): Error {
  return new ReceiptVerificationError(
    PARTNER_CERTIFICATE_REFUSAL_MESSAGES[kind],
  );
}

const refused: ManagedExchangeLastRun = {
  at: new Date(RUN_AT).toISOString(),
  outcome: "failed",
  failureKind: "refused-partner-certificate",
};

const REFUSED_MESSAGE =
  "The run stopped because the signing certificate your partner presented " +
  "is missing, damaged, for another name, or not the one this exchange " +
  "holds for them. It stopped before any linkage key or data was sent. " +
  "Running it again stops the same way. Ask your partner whether they " +
  "changed how they sign. If they now sign with another identity, ";

describe("this browser's refusal of the partner's certificate on a recurring run", () => {
  test.each(Object.keys(PARTNER_CERTIFICATE_REFUSAL_MESSAGES))(
    "a %s refusal stamps its own kind, whatever the phase",
    (kind) => {
      const error = ownRefusal(kind as PartnerCertificateRefusalKind);
      for (const dataExchangeStarted of [false, true]) {
        const lastRun = rerunFailureLastRun(
          error,
          RUN_AT,
          false,
          dataExchangeStarted,
        );
        expect(lastRun).toEqual(refused);
        expect(lastRunSchema.safeParse(lastRun).success).toBe(true);
        expect(benignRerunOutcome(error, dataExchangeStarted)).toBe(
          "refused-partner-certificate",
        );
      }
    },
  );

  test("a refusal kept as the cause of another error is read through it", () => {
    const error = new Error("the run stopped", {
      cause: ownRefusal("divergent"),
    });
    expect(rerunFailureLastRun(error, RUN_AT, false, true)).toEqual(refused);
  });

  test("a receipt that did not verify is not this refusal", () => {
    const error = new ReceiptVerificationError("receipt signature invalid");
    expect(benignRerunOutcome(error, true)).toBeUndefined();
    expect(
      rerunFailureLastRun(error, RUN_AT, false, true)?.failureKind,
    ).not.toBe("refused-partner-certificate");
  });

  test.each([
    ["inviter", "re-invite your partner"],
    ["acceptor", "ask your partner to re-invite you"],
  ] as const)(
    "the live alert names the refusal for the %s, offers a re-invite and no retry",
    (side, step) => {
      const error = ownRefusal("divergent");
      const atLaunch = signingRecord({ side });
      const failure = classifyManagedRunFailure(
        error,
        {
          atLaunch,
          afterRun: {
            ...atLaunch,
            lastRun: rerunFailureLastRun(error, RUN_AT, false, true),
          },
        },
        undefined,
        NOW,
        true,
      );
      expect(failure.kind).toBe("refused-partner-certificate");
      expect(failure.title).toBe(
        "Your partner's signing certificate was refused",
      );
      expect(failure.message).toBe(
        `${REFUSED_MESSAGE}${step}: the first run on the new invitation ` +
          "takes the certificate they present then.",
      );
      expect(failure.recovery).toBe("reinvite");
      expect(managedRunRetryable(failure)).toBe(false);
      expect(failure.reportedCause).toBeUndefined();
    },
  );

  test("the next visit, the list row, and the history name the state, and no payload was sent", () => {
    const stored = signingRecord({ lastRun: refused });
    expect(deriveManagedFailureTier(stored, undefined, NOW)).toBe(
      "refused-partner-certificate",
    );
    const failure = managedRunFailureFromRecord(stored, undefined, NOW);
    expect(failure?.kind).toBe("refused-partner-certificate");
    expect(failure?.message.startsWith(REFUSED_MESSAGE)).toBe(true);
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped: your partner's signing certificate was refused \(.*\); ask your partner whether they changed how they sign$/,
    );
    const [entry] = runHistoryEntries({ lastRun: refused });
    expect(entry.failure).toBe(
      "your partner's signing certificate was refused",
    );
    expect(lastRunMayHaveSentPayload({ lastRun: refused })).toBe(false);
  });
});

const OWN_FINGERPRINT_SENTENCE = `This exchange signs with the signing identity whose fingerprint is ${OWN}.`;

const PINNED_OTHER_REMEDY =
  "Send your partner the fingerprint of the identity this exchange signs " +
  "with ('Copy fingerprint' under 'Signing identities' on the home page), " +
  "for them to replace the one they hold, then run this exchange again.";

describe("a partner holding another fingerprint for a signing exchange, live", () => {
  test("the alert states this exchange's own fingerprint beside the step that asks for it", () => {
    const cause = {
      kind: "partner-refused-certificate",
      certificate: "divergent",
    } as const;
    const error = markFailureCause(
      new PeerAbortError(
        undefined,
        PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
        failureCauseSentence(cause),
      ),
      cause,
    );
    const atLaunch = signingRecord();
    const failure = classifyManagedRunFailure(
      error,
      {
        atLaunch,
        afterRun: {
          ...atLaunch,
          lastRun: rerunFailureLastRun(error, RUN_AT, false, false),
        },
      },
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("partner-refused-certificate");
    expect(failure.message).toBe(
      `${failureCauseSentence(cause)} Running it again stops the same way. ` +
        `${OWN_FINGERPRINT_SENTENCE} ${PINNED_OTHER_REMEDY}`,
    );
  });
});

describe("a partner refusing a signing exchange's certificate, read back from the record", () => {
  const stamped: ManagedExchangeLastRun = {
    at: new Date(RUN_AT).toISOString(),
    outcome: "failed",
    failureKind: "partner-refused-certificate",
  };

  test("names the fingerprint the partner holds rather than the exchange signing nothing", () => {
    const stored = signingRecord({ lastRun: stamped });
    const failure = managedRunFailureFromRecord(stored, undefined, NOW);
    expect(failure?.title).toBe(
      "Your partner has a different fingerprint for you",
    );
    expect(failure?.message).toBe(
      "The last run stopped because your partner has a different signing " +
        "fingerprint on file for you. Running it again stops the same way. " +
        `${OWN_FINGERPRINT_SENTENCE} ${PINNED_OTHER_REMEDY}`,
    );
    expect(failure?.message).not.toContain("does not");
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped: your partner has a different fingerprint for you \(.*\); send your partner your fingerprint$/,
    );
  });
});

describe("a signing identity this browser does not hold", () => {
  const error = new ManagedSigningIdentityMissingError(OWN);

  test("is named before the run, records nothing, and is not retried", () => {
    expect(rerunFailureLastRun(error, RUN_AT, false, false)).toBeUndefined();
    expect(benignRerunOutcome(error, false)).toBe("signing-identity-missing");
    const record = signingRecord();
    const failure = classifyManagedRunFailure(
      error,
      { atLaunch: record, afterRun: record },
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("signing-identity-missing");
    expect(failure.title).toBe(
      "This browser does not hold this exchange's signing identity",
    );
    expect(failure.message).toContain(`fingerprint is ${OWN}`);
    expect(failure.message).toContain(
      "the run stopped before connecting and nothing left this device",
    );
    expect(failure.message).toContain(
      "'Load an identity from a file' under 'Signing identities'",
    );
    expect(failure.recovery).toBe("none");
    expect(managedRunRetryable(failure)).toBe(false);
    expect(failure.reportedCause).toBeUndefined();
  });
});
