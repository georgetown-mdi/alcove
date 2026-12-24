import { describe, expect, test, vi } from "vitest";

import {
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  divergentPartnerCertificateMessage,
} from "@alcove/core/exchange/signingChecks";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON } from "@alcove/connection/partnerAbortFrame";
import { PeerAbortError } from "@alcove/errors/errors";
import { ReceiptVerificationError } from "@alcove/core/records/signedReceipt";

import {
  benignRerunOutcome,
  rerunFailureLastRun,
} from "@psi/managed/managedRun";
import {
  classifyManagedRunFailure,
  managedRunFailureFromRecord,
  managedRunReinvites,
  managedRunRetryable,
  recordedPartnerCertificateRefusal,
} from "@recurring/managedRunLaunchModel";
import {
  lastRunMayHaveSentPayload,
  runHistoryEntries,
} from "@recurring/managedDetailModel";
import {
  lastRunSchema,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import { ManagedSigningIdentityMissingError } from "@psi/managed/managedSigningIdentity";
import { applyManagedExchangeTrustedPartnerCertificate } from "@psi/managed/managedRecordPartnerCertificate";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { deriveManagedFailureTier } from "@psi/managed/managedFailureTiers";

import {
  SIGNING_IDENTITY_MISSING_LINE,
  savedExchangeRow,
} from "@recurring/savedExchangesModel";

import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type {
  DivergentPartnerCertificate,
  PartnerCertificateRefusalKind,
} from "@alcove/core/exchange/signingChecks";
import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";

const { DIVERGENCES } = vi.hoisted(() => ({
  DIVERGENCES: new WeakMap<object, DivergentPartnerCertificate>(),
}));

// Core attaches the two fingerprints to the error it raises; a test error
// takes them from this map instead.
vi.mock("@alcove/core/exchange/signingChecks", async (importOriginal) => {
  const core = await importOriginal<{
    divergentPartnerCertificate: (
      error: unknown,
    ) => DivergentPartnerCertificate | undefined;
  }>();
  return {
    ...core,
    divergentPartnerCertificate: (error: unknown) => {
      let link: unknown = error;
      while (link instanceof Error) {
        const held = DIVERGENCES.get(link);
        if (held !== undefined) return held;
        link = link.cause;
      }
      return core.divergentPartnerCertificate(error);
    },
  };
});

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
const PRESENTED = `${"Q".repeat(42)}A`;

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

/** A divergent refusal as core raises it, with both fingerprints. */
function divergentRefusal(presented = PRESENTED): Error {
  const divergence = { pinned: PARTNER, presented };
  const error = new ReceiptVerificationError(
    divergentPartnerCertificateMessage(divergence),
  );
  DIVERGENCES.set(error, divergence);
  return error;
}

const refused: ManagedExchangeLastRun = {
  at: new Date(RUN_AT).toISOString(),
  outcome: "failed",
  failureKind: "refused-partner-certificate",
};

const refusedDivergent: ManagedExchangeLastRun = {
  ...refused,
  partnerCertificate: { pinned: PARTNER, presented: PRESENTED },
};

const REFUSED_MESSAGE =
  "The run stopped because the signing certificate your partner presented " +
  "is damaged, for another name, or not the one this exchange holds for " +
  "them. It stopped before any linkage key or data was sent. Running it " +
  "again stops the same way. Ask your partner to check how they sign. If " +
  "they now sign with another identity, the next run that meets it shows " +
  "both fingerprints and offers to trust theirs.";

const DIVERGENT_MESSAGE =
  "The run stopped because your partner presented a signing certificate " +
  "other than the one this exchange holds for them. It stopped before any " +
  "linkage key or data was sent. Running it again stops the same way. " +
  "Before you change the fingerprint on file, ask your partner for their " +
  "fingerprint (the web app shows it under 'Signed receipt', and the " +
  "command line prints it with 'alcove identity fingerprint', or 'alcove " +
  "fingerprint' on Alcove 0.9.0-beta.1) and check it against the " +
  "presented one. If they changed signing identity and the " +
  "presented fingerprint is theirs, choose 'Trust the presented " +
  "fingerprint' on this exchange's page and run it again. If they did not " +
  "change it, ask them to sign with the identity whose fingerprint is on " +
  "file, then run this exchange again.";

const REPLACED_ON = "2026-06-30";

const REPLACED_MESSAGE =
  "The run stopped because your partner presented a signing certificate " +
  "other than the one this exchange holds for them. It stopped before any " +
  "linkage key or data was sent. Running it again stops the same way. The " +
  "presented fingerprint is your partner's replaced one, which this " +
  `exchange records as replaced on ${REPLACED_ON}. ` +
  "Ask them to sign with their current signing identity, whose fingerprint " +
  "is on file, then run this exchange again. The replaced identity's signatures " +
  "are only as " +
  "strong as P-256. If they tell you they went " +
  "back to the replaced identity on purpose, choose 'Trust the presented " +
  "fingerprint' on this exchange's page.";

/** {@link signingRecord} whose replaced fingerprint is `replaced`, as a
 * verified succession leaves it. */
function recordWithPredecessor(
  replaced: string,
  overrides: Partial<ManagedExchangeRecord> = {},
): ManagedExchangeRecord {
  return signingRecord({
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: managedRecordFixture().exchangeFile.linkageTerms,
      signing: {
        mode: "certificate",
        partnerFingerprint: PARTNER,
        partnerPredecessor: { fingerprint: replaced, replacedOn: REPLACED_ON },
      },
    }),
    ...overrides,
  });
}

/** The refusals of a certificate the partner presented; the refusal of none
 * at all is the partner that stopped signing, below. */
const PRESENTED_REFUSALS = Object.keys(
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
).filter((kind) => kind !== "absent");

describe("this browser's refusal of the partner's certificate on a recurring run", () => {
  test.each(PRESENTED_REFUSALS)(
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

  test("a divergent refusal records both fingerprints, read through a cause too", () => {
    const error = divergentRefusal();
    expect(rerunFailureLastRun(error, RUN_AT, false, false)).toEqual(
      refusedDivergent,
    );
    expect(
      rerunFailureLastRun(
        new Error("the run stopped", { cause: error }),
        RUN_AT,
        false,
        true,
      ),
    ).toEqual(refusedDivergent);
    expect(lastRunSchema.safeParse(refusedDivergent).success).toBe(true);
  });

  test("a receipt that did not verify is not this refusal", () => {
    const error = new ReceiptVerificationError("receipt signature invalid");
    expect(benignRerunOutcome(error, true)).toBeUndefined();
    expect(
      rerunFailureLastRun(error, RUN_AT, false, true)?.failureKind,
    ).not.toBe("refused-partner-certificate");
  });

  test.each(["inviter", "acceptor"] as const)(
    "the %s's live alert states the condition, then the trust step bound to the presented fingerprint, and never a re-invite",
    (side) => {
      const error = divergentRefusal();
      const atLaunch = signingRecord({ side });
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
      expect(failure.kind).toBe("refused-partner-certificate");
      expect(failure.title).toBe(
        "Your partner presented a different signing certificate",
      );
      expect(failure.message).toBe(DIVERGENT_MESSAGE);
      expect(failure.message).not.toMatch(/invit/);
      expect(failure.recovery).toBe("trust-certificate");
      expect(failure.partnerCertificate).toEqual({
        pinned: PARTNER,
        presented: PRESENTED,
      });
      expect(managedRunRetryable(failure)).toBe(false);
      expect(managedRunReinvites(failure)).toBe(false);
      expect(failure.reportedCause).toBeUndefined();
    },
  );

  test.each(["inviter", "acceptor"] as const)(
    "the %s's live alert for the certificate the partner replaced asks for the current identity first, and keeps the trust step",
    (side) => {
      const error = divergentRefusal();
      const atLaunch = recordWithPredecessor(PRESENTED, { side });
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
      expect(failure.kind).toBe("refused-partner-certificate");
      expect(failure.message).toBe(REPLACED_MESSAGE);
      expect(failure.message).not.toMatch(/invit/);
      expect(failure.recovery).toBe("trust-certificate");
      expect(failure.partnerCertificate).toEqual({
        pinned: PARTNER,
        presented: PRESENTED,
      });
    },
  );

  test("a replaced fingerprint other than the presented one leaves the plain trust step", () => {
    const stored = recordWithPredecessor(`${"R".repeat(42)}A`, {
      lastRun: refusedDivergent,
    });
    expect(recordedPartnerCertificateRefusal(stored)?.failure.message).toBe(
      DIVERGENT_MESSAGE,
    );
  });

  test("a scheduled run's refusal of the replaced certificate says so at the next visit and in the list, and trusting it is unchanged", () => {
    const stored = recordWithPredecessor(PRESENTED, {
      lastRun: refusedDivergent,
    });
    const recorded = recordedPartnerCertificateRefusal(stored);
    expect(recorded?.failure.message).toBe(REPLACED_MESSAGE);
    expect(recorded?.failure.recovery).toBe("trust-certificate");
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped \(.*\): your partner presented the signing certificate they replaced; ask them to sign with their current one$/,
    );
    const trusted = applyManagedExchangeTrustedPartnerCertificate(
      runnableManagedExchangeOrRefuse(stored),
      { pinned: PARTNER, presented: PRESENTED },
    );
    expect(trusted.exchangeFile.signing?.partnerFingerprint).toBe(PRESENTED);
    expect(recordedPartnerCertificateRefusal(trusted)?.failure.recovery).toBe(
      "retry",
    );
    expect(savedExchangeRow(trusted, undefined, NOW).status).toMatch(
      /you trusted its fingerprint, so run this exchange again$/,
    );
  });

  test("a refusal holding no fingerprints asks the partner and offers neither a trust nor a re-invite", () => {
    const error = ownRefusal("unverified");
    const atLaunch = signingRecord();
    const failure = classifyManagedRunFailure(
      error,
      { atLaunch, afterRun: { ...atLaunch, lastRun: refused } },
      undefined,
      NOW,
      false,
    );
    expect(failure.title).toBe(
      "Your partner's signing certificate was refused",
    );
    expect(failure.message).toBe(REFUSED_MESSAGE);
    expect(failure.recovery).toBe("ask-partner");
    expect(failure.partnerCertificate).toBeUndefined();
  });

  test("the next visit, the list row, and the history name the state, and no payload was sent", () => {
    const stored = signingRecord({ lastRun: refused });
    expect(deriveManagedFailureTier(stored, undefined, NOW)).toBe(
      "refused-partner-certificate",
    );
    const failure = managedRunFailureFromRecord(stored, undefined, NOW);
    expect(failure?.kind).toBe("refused-partner-certificate");
    expect(failure?.message).toBe(REFUSED_MESSAGE);
    expect(recordedPartnerCertificateRefusal(stored)).toBeUndefined();
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped: your partner's signing certificate was refused \(.*\); ask your partner to check how they sign$/,
    );
    const [entry] = runHistoryEntries({
      exchangeFile: stored.exchangeFile,
      lastRun: refused,
    });
    expect(entry.failure).toBe(
      "your partner's signing certificate was refused",
    );
    expect(lastRunMayHaveSentPayload({ lastRun: refused })).toBe(false);
  });

  test("the list row falls back to asking the partner once the pin is neither recorded fingerprint", () => {
    const other = `${"R".repeat(42)}A`;
    const stored = signingRecord({
      lastRun: refusedDivergent,
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms: managedRecordFixture().exchangeFile.linkageTerms,
        signing: { mode: "certificate", partnerFingerprint: other },
      }),
    });
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped: your partner's signing certificate was refused \(.*\); ask your partner to check how they sign$/,
    );
  });

  test("a scheduled run's refusal is offered for trust at the next visit, and once trusted the page says to run again", () => {
    const stored = signingRecord({ lastRun: refusedDivergent });
    const recorded = recordedPartnerCertificateRefusal(stored);
    expect(recorded?.refused).toEqual(refusedDivergent.partnerCertificate);
    expect(recorded?.failure.recovery).toBe("trust-certificate");
    expect(recorded?.failure.message).toBe(DIVERGENT_MESSAGE);
    expect(managedRunFailureFromRecord(stored, undefined, NOW)).toEqual(
      recorded?.failure,
    );
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped: your partner presented a different signing certificate \(.*\); check it with your partner, then trust it on the exchange's page or ask them to sign with the one on file$/,
    );

    const trusted = applyManagedExchangeTrustedPartnerCertificate(
      runnableManagedExchangeOrRefuse(stored),
      { pinned: PARTNER, presented: PRESENTED },
    );
    const after = recordedPartnerCertificateRefusal(trusted);
    expect(after?.failure.recovery).toBe("retry");
    expect(after?.failure.message).toBe(
      "The run stopped because your partner presented a signing certificate " +
        "other than the one this exchange holds for them. You trusted the " +
        "presented fingerprint, and this exchange now holds it for your " +
        "partner. Run this exchange again.",
    );
    expect(savedExchangeRow(trusted, undefined, NOW).status).toMatch(
      /^Last run stopped: your partner presented a different signing certificate \(.*\); you trusted its fingerprint, so run this exchange again$/,
    );
  });

  test("a refusal whose pin has changed since offers no trust", () => {
    const stored = signingRecord({
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms: managedRecordFixture().exchangeFile.linkageTerms,
        signing: {
          mode: "certificate",
          partnerFingerprint: `${"R".repeat(42)}A`,
        },
      }),
      lastRun: refusedDivergent,
    });
    expect(recordedPartnerCertificateRefusal(stored)).toBeUndefined();
    expect(managedRunFailureFromRecord(stored, undefined, NOW)?.message).toBe(
      REFUSED_MESSAGE,
    );
  });
});

/** An acceptor's step after choosing another identity: the partner's
 * re-invite keeps their pin, so the step is their trust at the next run. */
const ACCEPTOR_ANOTHER_IDENTITY_STEP =
  "run this exchange with your partner. Their run stops and shows them the " +
  "fingerprint of the identity this exchange signs with now: ask them to " +
  "check it with you and trust it, then run the exchange again. Copy yours " +
  "with 'Copy fingerprint' under 'Signing identities' on the home page.";

const PINNED_OTHER_REMEDY =
  "Their run stopped too. Ask your partner to check with you that the " +
  "fingerprint this exchange signs with ('Copy fingerprint' under 'Signing " +
  "identities' on the home page) is yours and to trust it on their side, " +
  "then run this exchange again. If this browser still holds the identity " +
  "they have on file for you, choose it under 'Signed receipt' on this " +
  "exchange's page instead.";

describe("a partner holding another fingerprint for a signing exchange, live", () => {
  test("the alert states the condition first, then the partner's trust of this fingerprint, and never a re-invite", () => {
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
        PINNED_OTHER_REMEDY,
    );
    expect(failure.message).not.toMatch(/invit/);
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
        PINNED_OTHER_REMEDY,
    );
    expect(failure?.message).not.toContain("does not");
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped: your partner has a different fingerprint for you \(.*\); ask your partner to check your fingerprint with you and trust it$/,
    );
  });
});

describe("a partner that presented no certificate to an exchange that signs", () => {
  const error = ownRefusal("absent");
  const stopped: ManagedExchangeLastRun = {
    at: new Date(RUN_AT).toISOString(),
    outcome: "failed",
    failureKind: "partner-stopped-signing",
  };
  const MESSAGE =
    "stopped because your partner's run did not sign, and this exchange " +
    "signs receipts. It stopped before any linkage key or data was sent. " +
    "Running it again stops the same way. Ask your partner to sign receipts " +
    "for this exchange again. Or, to run it without a receipt, turn off " +
    "'Sign a receipt' under 'Signed receipt' on this exchange's page.";

  test("stamps its own kind, whatever the phase", () => {
    for (const dataExchangeStarted of [false, true]) {
      const lastRun = rerunFailureLastRun(
        error,
        RUN_AT,
        false,
        dataExchangeStarted,
      );
      expect(lastRun).toEqual(stopped);
      expect(lastRunSchema.safeParse(lastRun).success).toBe(true);
      expect(benignRerunOutcome(error, dataExchangeStarted)).toBe(
        "partner-stopped-signing",
      );
    }
  });

  test("the live alert names the partner's side and the receipt setting, with no retry or re-invite", () => {
    const atLaunch = signingRecord();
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
    expect(failure.kind).toBe("partner-stopped-signing");
    expect(failure.title).toBe("Your partner did not sign");
    expect(failure.message).toBe(`The run ${MESSAGE}`);
    expect(failure.recovery).toBe("ask-partner");
    expect(managedRunRetryable(failure)).toBe(false);
    expect(failure.reportedCause).toBeUndefined();
  });

  test("the next visit, the list row, and the history name the state, and no payload was sent", () => {
    const stored = signingRecord({ lastRun: stopped });
    expect(deriveManagedFailureTier(stored, undefined, NOW)).toBe(
      "partner-stopped-signing",
    );
    expect(managedRunFailureFromRecord(stored, undefined, NOW)?.message).toBe(
      `The last run ${MESSAGE}`,
    );
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped: your partner's run did not sign \(.*\); ask your partner to sign again, or turn off this exchange's receipt$/,
    );
    const [entry] = runHistoryEntries({
      exchangeFile: stored.exchangeFile,
      lastRun: stopped,
    });
    expect(entry.failure).toBe(
      "your partner's run did not sign, and this exchange signs receipts",
    );
    expect(lastRunMayHaveSentPayload({ lastRun: stopped })).toBe(false);
  });
});

describe("a signing identity this browser does not hold", () => {
  const error = new ManagedSigningIdentityMissingError(OWN);
  const missing: ManagedExchangeLastRun = {
    at: new Date(RUN_AT).toISOString(),
    outcome: "failed",
    failureKind: "signing-identity-missing",
  };

  test.each([
    ["inviter", "re-invite your partner."],
    ["acceptor", ACCEPTOR_ANOTHER_IDENTITY_STEP],
  ] as const)(
    "is named before the run for the %s, records why, and is not retried",
    (side, step) => {
      expect(rerunFailureLastRun(error, RUN_AT, false, false)).toEqual(missing);
      expect(benignRerunOutcome(error, false)).toBe("signing-identity-missing");
      const record = signingRecord({ side });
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
      expect(failure.message).toBe(
        "The run stopped before connecting, and nothing left this device: " +
          "this exchange signs its receipts with the signing identity whose " +
          `fingerprint is ${OWN}, and this browser cannot sign with it. Load ` +
          "the identity from its file with 'Load an identity from a file' " +
          "under 'Signing identities' on the home page, then run this " +
          "exchange again. Without the file, choose another identity under " +
          `'Signed receipt' on this exchange's page, then ${step}`,
      );
      expect(failure.recovery).toBe("none");
      expect(managedRunRetryable(failure)).toBe(false);
      expect(failure.reportedCause).toBeUndefined();
    },
  );

  test("the next visit, the list row, and the history name the state, and no payload was sent", () => {
    const stored = signingRecord({ lastRun: missing });
    expect(deriveManagedFailureTier(stored, undefined, NOW)).toBe(
      "signing-identity-missing",
    );
    const failure = managedRunFailureFromRecord(stored, undefined, NOW);
    expect(failure?.title).toBe(
      "This browser did not hold the signing identity",
    );
    expect(failure?.message).toBe(
      "The last run stopped before connecting, and nothing left this " +
        "device: this browser did not hold the signing identity this " +
        "exchange signed with then. If this browser holds the identity this " +
        "exchange signs with now, run it again. Otherwise, load that " +
        "identity from its file with 'Load an identity from a file' under " +
        "'Signing identities' on the home page, or choose another identity " +
        "under 'Signed receipt' on this exchange's page, then re-invite " +
        "your partner.",
    );
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped: this browser could not sign with the exchange's signing identity \(.*\); load its file under Signing identities$/,
    );
    expect(lastRunMayHaveSentPayload({ lastRun: missing })).toBe(false);
  });

  test.each([
    ["the identity is loaded", OWN],
    ["the setting switches to another identity", `${"T".repeat(42)}A`],
  ])(
    "read back after %s, it names no fingerprint and claims nothing of the present",
    (_, fingerprint) => {
      const stored = signingRecord({
        lastRun: missing,
        signingIdentity: { kind: "browser", fingerprint },
        side: "acceptor",
      });
      const failure = managedRunFailureFromRecord(stored, undefined, NOW);
      const copy = `${failure?.title} ${failure?.message}`;
      expect(copy).not.toContain(OWN);
      expect(copy).not.toContain(fingerprint);
      expect(copy).not.toMatch(/does not hold|cannot sign|signs its receipts/);
      expect(failure?.message).toContain(
        "this browser did not hold the signing identity this exchange " +
          "signed with then.",
      );
      expect(
        failure?.message.endsWith(` then ${ACCEPTOR_ANOTHER_IDENTITY_STEP}`),
      ).toBe(true);
      expect(failure?.message).not.toMatch(/invit/);
    },
  );

  test("read back once the exchange signs nothing, it says the next run does not stop this way", () => {
    const stored = managedRecordFixture({ lastRun: missing });
    expect(
      managedRunFailureFromRecord(stored, undefined, NOW)?.message,
    ).toContain("It signs nothing now, so run it again.");
  });

  test("the list row names an identity this browser does not hold, and only that", () => {
    const stored = signingRecord();
    expect(
      savedExchangeRow(stored, undefined, NOW, new Set()).signingIdentityLine,
    ).toBe(SIGNING_IDENTITY_MISSING_LINE);
    expect(
      savedExchangeRow(stored, undefined, NOW, new Set([OWN]))
        .signingIdentityLine,
    ).toBeUndefined();
    expect(
      savedExchangeRow(stored, undefined, NOW).signingIdentityLine,
    ).toBeUndefined();
    expect(
      savedExchangeRow(managedRecordFixture(), undefined, NOW, new Set())
        .signingIdentityLine,
    ).toBeUndefined();
  });
});
