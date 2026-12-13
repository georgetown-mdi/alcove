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
  partnerReinviteIntake,
} from "@psi/managed/managedExchangeRecord";
import {
  lastRunMayHaveSentPayload,
  runHistoryEntries,
} from "@recurring/managedDetailModel";
import { ManagedSigningIdentityMissingError } from "@psi/managed/managedSigningIdentity";
import { deriveManagedFailureTier } from "@psi/managed/managedFailureTiers";
import { refusedPartnerCertificateRemedy } from "@psi/managed/managedFailureCopy";

import {
  SIGNING_IDENTITY_MISSING_LINE,
  savedExchangeRow,
} from "@recurring/savedExchangesModel";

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

/** The step an acceptor over webrtc is told, after the shared opening. */
const WEBRTC_ACCEPTOR_REMEDY =
  "ask your partner to re-invite you and open their invitation link in " +
  "this browser, which offers to take it into this exchange. Where it names " +
  "their new signing fingerprint, confirm the change there. Where it names " +
  "none, this exchange keeps the fingerprint on file and the next run stops " +
  "again: ask your partner to invite you from an exchange that signs, or " +
  "accept their invitation as a new exchange.";

const refused: ManagedExchangeLastRun = {
  at: new Date(RUN_AT).toISOString(),
  outcome: "failed",
  failureKind: "refused-partner-certificate",
};

const REFUSED_MESSAGE =
  "The run stopped because the signing certificate your partner presented " +
  "is damaged, for another name, or not the one this exchange holds for " +
  "them. It stopped before any linkage key or data was sent. Running it " +
  "again stops the same way. Ask your partner whether they changed how they " +
  "sign. If they now sign with another identity, ";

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
    [
      "inviter",
      "re-invite your partner: the first run on the new invitation takes " +
        "the certificate they present then.",
    ],
    ["acceptor", WEBRTC_ACCEPTOR_REMEDY],
  ] as const)(
    "the live alert names the refusal for the %s, offers a re-invite and no retry",
    (side, remedy) => {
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
      expect(failure.message).toBe(`${REFUSED_MESSAGE}${remedy}`);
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
    const [entry] = runHistoryEntries({
      exchangeFile: stored.exchangeFile,
      lastRun: refused,
    });
    expect(entry.failure).toBe(
      "your partner's signing certificate was refused",
    );
    expect(lastRunMayHaveSentPayload({ lastRun: refused })).toBe(false);
  });

  test("an acceptor over SFTP is told to take the invitation on this page and confirm a new fingerprint there", () => {
    const sftpAcceptor = signingRecord({
      side: "acceptor",
      exchangeFile: composeManagedExchangeFile({
        connection: {
          channel: "sftp",
          server: {
            host: "sftp.example.org",
            port: 22,
            path: "/exchange",
            username: "riverbend",
          },
        },
        linkageTerms: managedRecordFixture().exchangeFile.linkageTerms,
        signing: { mode: "certificate", partnerFingerprint: PARTNER },
      }),
      sftpRelayUrl: "wss://relay.example.org/sftp",
      lastRun: refused,
    });
    const remedy =
      "ask your partner to re-invite you and paste their invitation under " +
      "'Fresh invitation from your partner' on this exchange's page. Where " +
      "it names their new signing fingerprint, confirm the change there. " +
      "Where it names none, this exchange keeps the fingerprint on file and " +
      "the next run stops again: ask your partner to invite you from an " +
      "exchange that signs, or accept their invitation as a new exchange.";

    expect(
      managedRunFailureFromRecord(sftpAcceptor, undefined, NOW)?.message,
    ).toBe(`${REFUSED_MESSAGE}${remedy}`);
    expect(
      managedRunFailureFromRecord(
        signingRecord({
          side: "acceptor",
          sharedSecret: undefined,
          lastRun: refused,
        }),
        undefined,
        NOW,
      )?.message,
    ).toBe(
      `${REFUSED_MESSAGE}ask your partner to re-invite you: the first run ` +
        "on the new invitation takes the certificate they present then.",
    );
  });

  test("an acceptor over webrtc is told to open the invitation link in this browser, which offers to take it into the exchange", () => {
    const webrtcAcceptor = signingRecord({
      side: "acceptor",
      lastRun: refused,
    });
    expect(partnerReinviteIntake(webrtcAcceptor)).toBe("opened");
    expect(
      managedRunFailureFromRecord(webrtcAcceptor, undefined, NOW)?.message,
    ).toBe(`${REFUSED_MESSAGE}${WEBRTC_ACCEPTOR_REMEDY}`);
  });

  test("the remedy is the paste, open or generic one by how the exchange takes an invitation, and the inviter's is the same for all", () => {
    expect(refusedPartnerCertificateRemedy("acceptor", "opened")).toBe(
      "Ask your partner whether they changed how they sign. If they now sign " +
        "with another identity, " +
        WEBRTC_ACCEPTOR_REMEDY,
    );
    expect(refusedPartnerCertificateRemedy("acceptor", "pasted")).toContain(
      "paste their invitation under 'Fresh invitation from your partner'",
    );
    expect(refusedPartnerCertificateRemedy("acceptor", "none")).toContain(
      "ask your partner to re-invite you: the first run on the new invitation",
    );
    for (const intake of ["pasted", "opened", "none"] as const)
      expect(refusedPartnerCertificateRemedy("inviter", intake)).toBe(
        refusedPartnerCertificateRemedy("inviter"),
      );
  });
});

const PINNED_OTHER_REMEDY =
  "A new invitation replaces the fingerprint your partner holds for you: " +
  "re-invite your partner, or, if they invited you, ask them to re-invite " +
  "you. A partner who invited you from the command line instead sets " +
  "signing.partner_fingerprint to the fingerprint of the identity this " +
  "exchange signs with ('Copy fingerprint' under 'Signing identities' on " +
  "the home page).";

describe("a partner holding another fingerprint for a signing exchange, live", () => {
  test("the alert states the re-invite that replaces the fingerprint the partner holds", () => {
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
      /^Last run stopped: your partner has a different fingerprint for you \(.*\); re-invite your partner, or ask them to re-invite you, or, if they invited you from the command line, to set signing\.partner_fingerprint in their alcove\.yaml to your fingerprint$/,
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
    [
      "acceptor",
      "ask your partner to re-invite you, or, if they invited you from the " +
        "command line, to set signing.partner_fingerprint in their " +
        "alcove.yaml to the fingerprint of the identity this exchange " +
        "signs with ('Copy fingerprint' under 'Signing identities' on the " +
        "home page).",
    ],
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
      expect(failure?.message).toMatch(
        /ask your partner to re-invite you, or, if they invited you from the command line, to set signing\.partner_fingerprint in their alcove\.yaml to the fingerprint of the identity this exchange signs with \('Copy fingerprint' under 'Signing identities' on the home page\)\.$/,
      );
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
