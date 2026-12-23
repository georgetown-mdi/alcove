import { describe, expect, test, vi } from "vitest";

import {
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  PINNED_PARTNER_CERTIFICATE_CHECK_FAILURE_STEPS,
  divergentPartnerCertificateMessage,
  replacedPartnerCertificateMessage,
} from "@alcove/core/exchange/signingChecks";
import { PARTNER_REFUSED_EXIT_CODE } from "@alcove/cli-contract";

import {
  DIVERGENT_CERTIFICATE_TITLE,
  TRUST_PRESENTED_FINGERPRINT_LABEL,
} from "@console/partnerCertificateRefusal";
import {
  failureFor,
  withPartnerCertificateAnswered,
  withPartnerCertificateTrusted,
} from "@exchange/useInviterExchange";
import { relayedTerminalErrorOf } from "@psi/jobClient/serverJobExchangeDriver";
import { validateAndSanitizeEvent } from "@jobs/cliDriver";

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (
    await import("../../../web/test/utils/clientConfigMock")
  ).consoleClientConfigMock(importOriginal),
);

// A console run whose CLI refused a partner certificate other than the pin:
// the terminal error event, through the relay, to the alert a seat shows.

const DIVERGENCE = {
  pinned: `${"A".repeat(42)}A`,
  presented: `${"B".repeat(42)}E`,
};

const CLI_MESSAGE = divergentPartnerCertificateMessage(DIVERGENCE);

function relayedDivergence(
  partnerCertificate: unknown,
  message: string = CLI_MESSAGE,
) {
  const event = validateAndSanitizeEvent({
    v: 1,
    type: "error",
    category: "security",
    message,
    recoveryHint: true,
    exitCode: PARTNER_REFUSED_EXIT_CODE,
    partnerCertificate,
  });
  if (event === null) throw new Error("the relay refused the event");
  return relayedTerminalErrorOf(event);
}

describe("a console run that refused a certificate other than the pin", () => {
  test.each(["inviter", "acceptor"] as const)(
    "the %s's alert states the condition and holds both fingerprints for the trust control",
    (seat) => {
      const failure = failureFor("security", relayedDivergence(DIVERGENCE), {
        seat,
      });
      expect(failure.title).toBe(DIVERGENT_CERTIFICATE_TITLE);
      expect(failure.message).toMatch(
        /^Your partner presented a signing certificate other than the one pinned/,
      );
      expect(failure.message).toContain(TRUST_PRESENTED_FINGERPRINT_LABEL);
      expect(failure.message).not.toMatch(/invitation|signing\.partner_/);
      expect(failure.partnerCertificate).toEqual(DIVERGENCE);
      expect(failure.partnerCertificateTrusted).toBeUndefined();
      expect(failure.retry).toBe("withheld");
    },
  );

  test.each(["inviter", "acceptor"] as const)(
    "the %s's alert for the certificate the partner replaced asks for the current identity, and keeps the trust control",
    (seat) => {
      const failure = failureFor(
        "security",
        relayedDivergence(
          DIVERGENCE,
          replacedPartnerCertificateMessage(DIVERGENCE, "2026-11-02"),
        ),
        { seat },
      );
      expect(failure.title).toBe(DIVERGENT_CERTIFICATE_TITLE);
      expect(failure.message).toMatch(
        /^Your partner presented the signing certificate they replaced/,
      );
      expect(failure.message).toContain(
        "Ask your partner to sign with their current signing identity",
      );
      expect(failure.message).toContain(TRUST_PRESENTED_FINGERPRINT_LABEL);
      expect(failure.message).not.toMatch(/invitation|signing\.partner_/);
      expect(failure.partnerCertificate).toEqual(DIVERGENCE);
      expect(failure.retry).toBe("withheld");
    },
  );

  test("trusting the presented fingerprint offers the retry", () => {
    const failure = failureFor("security", relayedDivergence(DIVERGENCE), {
      seat: "inviter",
    });
    expect(withPartnerCertificateTrusted(failure)).toMatchObject({
      partnerCertificate: DIVERGENCE,
      partnerCertificateTrusted: true,
      retry: "offered",
    });
  });

  test("finding another pin on file offers the retry against it, without claiming a trust", () => {
    const failure = failureFor("security", relayedDivergence(DIVERGENCE), {
      seat: "inviter",
    });
    const answered = withPartnerCertificateAnswered(failure, "pin-changed");
    expect(answered).toMatchObject({
      partnerCertificate: DIVERGENCE,
      partnerCertificatePinChanged: true,
      retry: "offered",
    });
    expect(answered?.partnerCertificateTrusted).toBeUndefined();
    expect(withPartnerCertificateAnswered(failure, "trusted")).toEqual(
      withPartnerCertificateTrusted(failure),
    );
  });

  test("a failure with no refused certificate is unchanged by an answer", () => {
    const failure = failureFor("security", relayedDivergence(undefined), {
      seat: "inviter",
    });
    expect(withPartnerCertificateTrusted(failure)).toBe(failure);
    expect(withPartnerCertificateTrusted(undefined)).toBeUndefined();
    expect(withPartnerCertificateAnswered(failure, "pin-changed")).toBe(
      failure,
    );
    expect(
      withPartnerCertificateAnswered(undefined, "pin-changed"),
    ).toBeUndefined();
  });

  test.each([
    ["states no fingerprints", undefined],
    ["states a malformed fingerprint", { ...DIVERGENCE, presented: "zz" }],
    ["states an extra key", { ...DIVERGENCE, extra: DIVERGENCE.pinned }],
  ])(
    "an event that %s shows the CLI's own message and offers no trust control",
    (_label, partnerCertificate) => {
      const failure = failureFor(
        "security",
        relayedDivergence(partnerCertificate),
        { seat: "inviter" },
      );
      expect(failure.partnerCertificate).toBeUndefined();
      expect(failure.title).toBe("The exchange stopped on a trust check");
      expect(failure.message).toContain(
        PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent,
      );
      expect(failure.message).toContain(DIVERGENCE.presented);
    },
  );
});

describe("a console run that refused a changed certificate failing a check", () => {
  // The CLI raises the check's own refusal, with no partnerCertificate on
  // the event, in place of the refusal that offers the trust control.
  test.each([
    ["unverified", /does not verify under its own key/],
    ["unauthorizedIdentity", /does not cover the name under which they agreed/],
  ] as const)(
    "a %s refusal names the check and offers no trust control",
    (kind, named) => {
      for (const seat of ["inviter", "acceptor"] as const) {
        const failure = failureFor(
          "security",
          relayedDivergence(
            undefined,
            `${PARTNER_CERTIFICATE_REFUSAL_MESSAGES[kind]} ${PINNED_PARTNER_CERTIFICATE_CHECK_FAILURE_STEPS[kind]}`,
          ),
          { seat },
        );
        expect(failure.title).toBe("The exchange stopped on a trust check");
        expect(failure.message).toMatch(named);
        expect(failure.message).not.toContain(
          TRUST_PRESENTED_FINGERPRINT_LABEL,
        );
        expect(failure.message).not.toMatch(
          /invitation|\bverified\b|signing\.partner_/,
        );
        expect(failure.message).toContain("The pin on file is unchanged.");
        expect(failure.message).toMatch(/run the exchange again\.$/);
        expect(failure.partnerCertificate).toBeUndefined();
        expect(withPartnerCertificateTrusted(failure)).toBe(failure);
      }
    },
  );
});
