import { describe, expect, test } from "vitest";

import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  PINNED_PARTNER_CERTIFICATE_CHECK_FAILURE_STEPS,
  divergentPartnerCertificateMessage,
  replacedPartnerCertificateMessage,
} from "@alcove/core/exchange/signingChecks";

import {
  PARTNER_CERTIFICATE_TRUST_FAILURE,
  TRUST_PRESENTED_FINGERPRINT_LABEL,
  consolePartnerCertificateRefusal,
} from "@console/partnerCertificateRefusal";
import { RelayedSelfExplainingError } from "@psi/jobClient/serverJobExchangeDriver";
import { failureFor } from "@exchange/useInviterExchange";

// What the console tells an operator about each of core's five terms-time pin
// refusals. Core's own messages name configuration keys -- the command line's
// remedy, and not one a console operator can take, since the console writes the
// configuration each run is driven by itself -- so the seat that renders a
// relayed refusal shows console copy naming the receipts card's own controls
// instead.

const REFUSALS = Object.entries(PARTNER_CERTIFICATE_REFUSAL_MESSAGES);

/** The two fingerprints a divergent refusal's terminal event states. */
const DIVERGENCE = {
  pinned: `${"A".repeat(42)}A`,
  presented: `${"B".repeat(42)}E`,
};

const inviterCopy = (failureText: string) =>
  consolePartnerCertificateRefusal(failureText, "inviter", DIVERGENCE);

/** The configuration keys core's messages prescribe an edit of, none of which
 * names anything a console operator holds. */
const CONFIGURATION_KEYS = [
  "signing.partner_fingerprint",
  "signing.mode",
] as const;

describe("the register covers every refusal core raises", () => {
  test("all five have console copy", () => {
    expect(REFUSALS).toHaveLength(5);
    for (const [kind, message] of REFUSALS)
      expect(inviterCopy(message), `no console copy for ${kind}`).toBeDefined();
  });

  test("each refusal takes its own copy", () => {
    const copy = REFUSALS.map(([, message]) => inviterCopy(message));
    expect(new Set(copy).size).toBe(REFUSALS.length);
  });

  test("a failure that is none of them takes no copy", () => {
    expect(
      inviterCopy("the partner's signed receipt does not verify"),
    ).toBeUndefined();
  });
});

describe("the refusal is found in the text the relay delivers", () => {
  // The register matches the whole literal core raised against failure text
  // every boundary between here and core has escaped. Both halves of that hold
  // only while each message is printable ASCII (escaping it changes nothing)
  // and fits the budget a relayed cause link is escaped at, so both are checked
  // rather than assumed: a message that grew past either would leave the
  // operator reading a remedy in configuration keys.
  test("escaping a message leaves it unchanged", () => {
    for (const [kind, message] of REFUSALS)
      expect(
        sanitizeForDisplay(message, { maxLength: Infinity }),
        `${kind} does not survive the display escape`,
      ).toBe(message);
  });

  test("each message fits one relayed cause link", () => {
    for (const [kind, message] of REFUSALS)
      expect(message.length, `${kind} is too long for one link`).toBeLessThan(
        COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
      );
  });

  test("a refusal wrapped in a longer failure is still found", () => {
    // The relayed text is a whole rendered cause chain, so the refusal arrives
    // beside whatever wrapped it.
    const wrapped = `the exchange failed\ncaused by: ${PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent}`;
    expect(inviterCopy(wrapped)).toBe(
      inviterCopy(PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent),
    );
  });
});

describe("the console's copy states the cause and a step the operator holds", () => {
  test("it names no configuration key", () => {
    for (const [kind, message] of REFUSALS) {
      const copy = inviterCopy(message)!;
      for (const key of CONFIGURATION_KEYS)
        expect(copy, `${kind} names ${key}`).not.toContain(key);
    }
  });

  test("it states that none of the operator's data was sent", () => {
    // Every one of the five fires at the terms exchange, before a linkage key
    // or a payload row moves (packages/core/src/exchange/signingChecks.ts, the
    // terms-time pin resolution).
    for (const [kind, message] of REFUSALS)
      expect(
        inviterCopy(message),
        `${kind} does not say the data stayed here`,
      ).toMatch(/sent none of your data/);
  });

  test("each copy names the control or the request that answers it", () => {
    // The remedies a console operator holds: the receipts card's own
    // controls, a new invitation, and the control that trusts the presented
    // fingerprint.
    const byKind = Object.fromEntries(
      REFUSALS.map(([kind, message]) => [kind, inviterCopy(message)!]),
    );
    const runUnsigned =
      "'No receipt - the ordinary unsigned record only' under 'What this " +
      "exchange produces'";
    const newInvitation =
      "start over, move alcove.yaml and .alcove.key out of your working folder, create a new invitation, and send it to your partner";
    expect(byKind.unreadable).toContain(runUnsigned);
    expect(byKind.unreadable).toContain(newInvitation);
    expect(byKind.absent).toContain(runUnsigned);
    expect(byKind.absent).toContain("'Sign a receipt' under 'Signed receipt'");
    expect(byKind.unverified).toContain(newInvitation);
    expect(byKind.unauthorizedIdentity).toMatch(/agree on terms under/);
    expect(byKind.divergent).toBe(
      "Your partner presented a signing certificate other than the one " +
        "pinned for this exchange, so the exchange stopped and sent none of " +
        "your data. The pin on file is unchanged. Before you change it, ask your " +
        "partner for their fingerprint and check it against the presented one. If " +
        "they changed signing identity and the presented fingerprint is theirs, " +
        "choose " +
        `'${TRUST_PRESENTED_FINGERPRINT_LABEL}' and run the exchange again. ` +
        "If they did not change it, keep the pin and ask them to sign with " +
        "the identity whose fingerprint is pinned, then run the exchange again.",
    );
  });

  test.each(REFUSALS.filter(([kind]) => kind !== "divergent"))(
    "the %s copy asks no one for a fingerprint and names no field to type one in",
    (_kind, message) => {
      for (const seat of ["inviter", "acceptor"] as const) {
        const copy = consolePartnerCertificateRefusal(message, seat)!;
        expect(copy).not.toMatch(/fingerprint/i);
        expect(copy).not.toContain("Your partner's fingerprint");
        // The invitation channel is trusted, so the copy sends the operator
        // to no other channel to confirm a value.
        expect(copy).not.toMatch(/channel you trust|phone call/);
      }
    },
  );

  test("the divergent copy names the trust control on both seats, and no new invitation", () => {
    const divergent = PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent;
    const acceptor = consolePartnerCertificateRefusal(
      divergent,
      "acceptor",
      DIVERGENCE,
    );
    expect(acceptor).toBe(inviterCopy(divergent));
    expect(acceptor).toContain(TRUST_PRESENTED_FINGERPRINT_LABEL);
    expect(acceptor).not.toMatch(/invitation|re-invite/i);
  });

  test("the divergent copy asks for the check before the trust control", () => {
    const copy = inviterCopy(PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent)!;
    const check = copy.indexOf(
      "Before you change it, ask your partner for their fingerprint",
    );
    expect(check).toBeGreaterThan(0);
    expect(copy.indexOf(TRUST_PRESENTED_FINGERPRINT_LABEL)).toBeGreaterThan(
      check,
    );
  });

  test("a divergent refusal stating no fingerprints takes no console copy", () => {
    // The seat then shows the CLI's own message, which states both
    // fingerprints and its own trust step.
    for (const seat of ["inviter", "acceptor"] as const)
      expect(
        consolePartnerCertificateRefusal(
          PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent,
          seat,
        ),
      ).toBeUndefined();
  });

  test("the unreadable copy asks for a version check before a new identity", () => {
    // Two builds that differ can each make a certificate the other cannot
    // read, and a new identity from the same build does not change that.
    const copy = inviterCopy(PARTNER_CERTIFICATE_REFUSAL_MESSAGES.unreadable)!;
    const versionCheck = copy.indexOf(
      "Ask your partner to check that you both run the same Alcove version",
    );
    expect(versionCheck).toBeGreaterThan(-1);
    expect(versionCheck).toBeLessThan(copy.indexOf("make a new one"));
  });
});

describe("each seat's copy names that seat's way back", () => {
  // A refusal offers no retry: the inviter starts over, with a new invitation
  // where the partner's certificate cannot be checked, and the acceptor's
  // failure drops the invitation, so it needs a new one from its partner. A
  // certificate other than the pin is trusted and run again instead.
  test.each(REFUSALS.filter(([kind]) => kind !== "divergent"))(
    "the %s copy",
    (kind, message) => {
      const inviter = consolePartnerCertificateRefusal(message, "inviter")!;
      const acceptor = consolePartnerCertificateRefusal(message, "acceptor")!;
      expect(inviter).toMatch(/start over\b/);
      if (kind === "absent" || kind === "unauthorizedIdentity") {
        expect(inviter).toMatch(/run the exchange again\.$/);
        expect(inviter).not.toContain("new invitation");
      } else
        expect(inviter).toContain(
          "start over, move alcove.yaml and .alcove.key out of your working folder, create a new invitation, and send it to your partner",
        );
      expect(acceptor).toMatch(
        /ask your partner for a new invitation(,| and) choose Start over with a fresh invitation/,
      );
      expect(acceptor).not.toContain("run the exchange again");
    },
  );

  test("the acceptor seat shows its own copy for a relayed refusal", () => {
    const failure = failureFor(
      "security",
      new RelayedSelfExplainingError(
        PARTNER_CERTIFICATE_REFUSAL_MESSAGES.unverified,
      ),
      { seat: "acceptor" },
    );
    expect(failure.message).toBe(
      consolePartnerCertificateRefusal(
        PARTNER_CERTIFICATE_REFUSAL_MESSAGES.unverified,
        "acceptor",
      ),
    );
    expect(failure.retry).toBe("withheld");
  });
});

describe("a check failure where a pin is on file", () => {
  // The pin is unchanged and the partner fixes its own identity, so neither
  // seat is sent to a new invitation, asked to move files out of the working
  // folder, or offered a certificate to trust.
  const PINNED_COPY = {
    unverified:
      "Your partner's signing certificate does not verify under its own key, " +
      "so the exchange stopped and sent none of your data. The pin on file " +
      "is unchanged. Their signing identity is damaged: ask your partner to " +
      "make a new signing identity, then run the exchange again.",
    unauthorizedIdentity:
      "Your partner's signing certificate does not cover the name under " +
      "which they agreed on the terms, so the exchange stopped and sent none " +
      "of your data. The pin on file is unchanged. Ask your partner to sign " +
      "with the identity bound to the name in their terms, then run the " +
      "exchange again.",
  } as const;

  test.each(["unverified", "unauthorizedIdentity"] as const)(
    "the %s copy keeps the pin and asks the partner to fix its identity, in both seats",
    (kind) => {
      const failureText = `${PARTNER_CERTIFICATE_REFUSAL_MESSAGES[kind]} ${PINNED_PARTNER_CERTIFICATE_CHECK_FAILURE_STEPS[kind]}`;
      for (const seat of ["inviter", "acceptor"] as const) {
        const copy = consolePartnerCertificateRefusal(failureText, seat);
        expect(copy).toBe(PINNED_COPY[kind]);
        expect(copy).not.toMatch(
          /invitation|re-invite|move |alcove\.key|Start over|signing\.partner_/i,
        );
        expect(copy).not.toContain(TRUST_PRESENTED_FINGERPRINT_LABEL);
      }
    },
  );

  test.each(["unverified", "unauthorizedIdentity"] as const)(
    "the %s copy for a first contact is not the pinned copy",
    (kind) => {
      for (const seat of ["inviter", "acceptor"] as const)
        expect(
          consolePartnerCertificateRefusal(
            PARTNER_CERTIFICATE_REFUSAL_MESSAGES[kind],
            seat,
          ),
        ).not.toBe(PINNED_COPY[kind]);
    },
  );
});

describe("the seat shows the console's copy", () => {
  test("a relayed pin refusal displaces core's configuration-key remedy", () => {
    const failure = failureFor(
      "security",
      new RelayedSelfExplainingError(
        PARTNER_CERTIFICATE_REFUSAL_MESSAGES.unverified,
      ),
    );
    expect(failure.title).toBe("The exchange stopped on a trust check");
    expect(failure.message).toBe(
      inviterCopy(PARTNER_CERTIFICATE_REFUSAL_MESSAGES.unverified),
    );
    expect(failure.message).not.toContain("signing.partner_fingerprint");
  });

  test("another self-explaining refusal keeps its own next step", () => {
    // The register answers for the five refusals whose remedy is an edit of a
    // file the console owns. Every other tagged failure states a step that
    // holds wherever it is read, so it is shown as it arrived.
    const message =
      "this invitation expired, so ask your partner for a new one";
    expect(
      failureFor("security", new RelayedSelfExplainingError(message)).message,
    ).toBe(message);
  });
});

describe("the certificate the partner replaced", () => {
  // The CLI's message names the case in a fixed sentence the console matches,
  // and the copy sends the partner back to its current identity before it
  // names the trust control.
  const message = replacedPartnerCertificateMessage(DIVERGENCE, "2026-11-02");

  test("the message survives the display escape and fits one relayed cause link", () => {
    expect(sanitizeForDisplay(message, { maxLength: Infinity })).toBe(message);
    expect(message.length).toBeLessThan(COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH);
  });

  test.each(["inviter", "acceptor"] as const)(
    "the %s copy asks for the current identity first, then names the trust control",
    (seat) => {
      const copy = consolePartnerCertificateRefusal(message, seat, DIVERGENCE)!;
      expect(copy).toBe(
        "Your partner presented the signing certificate they replaced, not " +
          "the one pinned for this exchange, so the exchange stopped and sent " +
          "none of your data. The pin on file is unchanged. Ask your partner " +
          "to sign with their current signing identity, whose fingerprint is " +
          "pinned, then run the exchange again. The replaced identity's signatures " +
          "are only as " +
          "strong as P-256. If they tell you they went back to the replaced " +
          "identity on purpose, choose " +
          `'${TRUST_PRESENTED_FINGERPRINT_LABEL}'.`,
      );
      for (const key of [...CONFIGURATION_KEYS, "signing.partner_predecessor"])
        expect(copy).not.toContain(key);
      expect(copy).not.toMatch(/invitation/i);
    },
  );

  test("the plain divergent message does not take the replaced copy", () => {
    expect(
      inviterCopy(divergentPartnerCertificateMessage(DIVERGENCE)),
    ).not.toContain("they replaced");
    expect(inviterCopy(`caused by: ${message}`)).toBe(inviterCopy(message));
  });

  test("a replaced refusal stating no fingerprints takes no console copy", () => {
    expect(
      consolePartnerCertificateRefusal(message, "acceptor"),
    ).toBeUndefined();
  });
});

describe("why a trust of the presented fingerprint changed nothing", () => {
  test("a refused write names the command that prints why, with the fingerprint shown on screen", () => {
    expect(PARTNER_CERTIFICATE_TRUST_FAILURE.refused).toBe(
      "Alcove refused to write the fingerprint, so the alcove.yaml in your " +
        "working folder was not changed. To see why, run 'alcove config set " +
        "--partner-fingerprint' in the working folder with the presented " +
        "fingerprint shown above.",
    );
  });

  test("a pin that changed since the run points at the retry, which a run then offers", () => {
    expect(PARTNER_CERTIFICATE_TRUST_FAILURE["pin-changed"]).toBe(
      "The pin on file in your working folder changed since this run, so the " +
        "fingerprint was not written. Choose Try again to check your partner " +
        "against the pin on file.",
    );
  });

  test("a refusal the console no longer holds names the control that is shown", () => {
    expect(PARTNER_CERTIFICATE_TRUST_FAILURE.unavailable).toBe(
      "The console no longer holds this run's refusal, so nothing was " +
        "changed. Choose Start over to run the exchange again.",
    );
  });

  test("an unconfirmed request does not claim the pin is unchanged, and names the control that stays", () => {
    const copy = PARTNER_CERTIFICATE_TRUST_FAILURE.error;
    expect(copy).toBe(
      "The console could not confirm whether the fingerprint was saved. " +
        `Choose '${TRUST_PRESENTED_FINGERPRINT_LABEL}' again.`,
    );
    expect(copy).not.toMatch(/unchanged|Try again/);
  });
});
