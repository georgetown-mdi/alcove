import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import {
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
} from "@alcove/core/partnerAbortFrame";
import { PARTNER_CERTIFICATE_REFUSAL_MESSAGES } from "@alcove/core/exchange/signingChecks";
import { PeerAbortError } from "@alcove/errors/errors";
import { ReceiptVerificationError } from "@alcove/core/records/signedReceipt";

import { failureFor } from "@exchange/useInviterExchange";
import { ownCertificateRefusalCopy } from "@exchange/partnerCertificateCopy";

import type { PartnerCertificateRefusalKind } from "@alcove/core/exchange/signingChecks";

// What an exchange run in this browser says when a signing certificate stops
// it at the terms exchange: a partner's refusal of this side's certificate,
// by the fixed reason its abort states, and this browser's own refusal of the
// partner's.

const STOPS = [
  {
    reason: PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
    title: "Your partner signs receipts",
    inviter:
      "The exchange stopped because your partner signs receipts and this " +
      "exchange does not. To sign too, choose Start over with a fresh " +
      "invitation, turn on 'Sign a receipt' under 'Signed receipt', and send " +
      "your partner the new invitation. Or ask your partner to stop signing " +
      "receipts for this exchange, then choose Start over with a fresh " +
      "invitation and send your partner the new invitation.",
    acceptor:
      "The exchange stopped because your partner signs receipts and this " +
      "exchange does not. To sign too, ask your partner for a new " +
      "invitation, choose Start over with a fresh invitation, and turn on " +
      "'Sign a receipt' under 'Signed receipt' when you accept it. Or ask " +
      "your partner to stop signing receipts for this exchange, then ask " +
      "your partner for a new invitation and choose Start over with a fresh " +
      "invitation to accept it.",
  },
  {
    reason: PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
    title: "Your partner has a different fingerprint for you",
    inviter:
      "The exchange stopped because your partner expects a different signing " +
      "fingerprint for you. If this browser holds the identity they expect, " +
      "choose Start over with a fresh invitation, choose it under 'Sign as', " +
      "and send your partner the new invitation. If it does not, choose " +
      "Start over with a fresh invitation and send your partner the new " +
      "invitation, which states the fingerprint you sign with. Ask your " +
      "partner to check that fingerprint with you ('Copy fingerprint' under " +
      "'Signing identities' on the home page) before they accept it.",
    acceptor:
      "The exchange stopped because your partner has a different signing " +
      "fingerprint on file for you. If this browser holds the identity they " +
      "have on file, ask your partner for a new invitation, choose Start " +
      "over with a fresh invitation, and choose it under 'Sign as' when you " +
      "accept it. If it does not, ask your partner to check your fingerprint " +
      "with you ('Copy fingerprint' under 'Signing identities' on the home " +
      "page) and to trust it on their side, then ask your partner for a new " +
      "invitation and choose Start over with a fresh invitation to accept it.",
  },
];

describe("a partner's refusal of this side's certificate", () => {
  test.each(STOPS)(
    "$reason takes each seat's own copy and withholds the retry",
    ({ reason, title, inviter, acceptor }) => {
      for (const [seat, expected] of [
        ["inviter", inviter],
        ["acceptor", acceptor],
      ] as const) {
        const failure = failureFor(
          "exchange",
          new PeerAbortError(undefined, reason),
          { seat },
        );
        expect(failure.title).toBe(title);
        expect(failure.message).toBe(expected);
        expect(failure.category).toBe("config");
        expect(failure.retry).toBe("withheld");
        expect(failure.settingsCannotResolve).toBe(true);
        expect(failure.reportedCause).toBeUndefined();
      }
    },
  );

  test.each(STOPS)(
    "$reason claims nothing about what was sent, for either seat",
    ({ reason }) => {
      // The refused responder may already have sent its masked set when the
      // partner's abort arrives.
      for (const seat of ["inviter", "acceptor"] as const)
        expect(
          failureFor("exchange", new PeerAbortError(undefined, reason), {
            seat,
          }).message,
        ).not.toMatch(/sent none|before any|was sent/);
    },
  );
});

const INVITER_FRESH =
  "choose Start over with a fresh invitation and send your partner the new " +
  "invitation.";
const ACCEPTOR_FRESH =
  "ask your partner for a new invitation and choose Start over with a fresh " +
  "invitation to accept it.";

const DIVERGENT_CAUSES =
  "Your partner may have changed signing identity, or someone other than " +
  "your partner may hold this invitation. Check with your partner whether " +
  "the presented fingerprint is theirs. Either way, ";

const OWN_REFUSALS: Array<{
  kind: PartnerCertificateRefusalKind;
  inviter: string;
  acceptor: string;
}> = (() => {
  const unreadable =
    "Your partner presented a signing certificate this version of Alcove " +
    "cannot read, so the exchange stopped before any of your data was sent. " +
    "Ask your partner to check that you both run the same version. If you " +
    "do, their signing identity is damaged: ask them to make a new one, then ";
  const absent =
    "Your partner is not signing receipts, so the exchange stopped before any " +
    "of your data was sent. Ask them to sign receipts, then ";
  const unverified =
    "Your partner's signing certificate does not verify under its own key, " +
    "so the exchange stopped before any of your data was sent. Their signing " +
    "identity is damaged: ask them to make a new one, then ";
  const unauthorizedIdentity =
    "Your partner's signing certificate is for a name other than the one in " +
    "their terms, so the exchange stopped before any of your data was sent. " +
    "Ask your partner to sign as the name in their terms, then ";
  const divergent =
    "The other party presented a signing certificate other than the one this " +
    "exchange expects, so the exchange stopped before any of your data was " +
    "sent. " +
    DIVERGENT_CAUSES;
  return [
    {
      kind: "unreadable",
      inviter:
        unreadable +
        INVITER_FRESH +
        " To exchange without a receipt instead, choose Start over with a " +
        "fresh invitation, turn off 'Sign a receipt' under 'Signed receipt', " +
        "and send your partner the new invitation.",
      acceptor:
        unreadable +
        ACCEPTOR_FRESH +
        " To exchange without a receipt instead, ask your partner for a new " +
        "invitation, choose Start over with a fresh invitation, and turn off " +
        "'Sign a receipt' under 'Signed receipt' when you accept it.",
    },
    {
      kind: "absent",
      inviter:
        absent +
        INVITER_FRESH +
        " To exchange without a receipt instead, choose Start over with a " +
        "fresh invitation, turn off 'Sign a receipt' under 'Signed receipt', " +
        "and send your partner the new invitation.",
      acceptor:
        absent +
        ACCEPTOR_FRESH +
        " To exchange without a receipt instead, ask your partner for a new " +
        "invitation, choose Start over with a fresh invitation, and turn off " +
        "'Sign a receipt' under 'Signed receipt' when you accept it.",
    },
    {
      kind: "unverified",
      inviter: unverified + INVITER_FRESH,
      acceptor: unverified + ACCEPTOR_FRESH,
    },
    {
      kind: "unauthorizedIdentity",
      inviter: unauthorizedIdentity + INVITER_FRESH,
      acceptor: unauthorizedIdentity + ACCEPTOR_FRESH,
    },
    {
      kind: "divergent",
      inviter: divergent + INVITER_FRESH,
      acceptor: divergent + ACCEPTOR_FRESH,
    },
  ];
})();

describe("this browser's own refusal of the partner's certificate", () => {
  test.each(OWN_REFUSALS)(
    "the $kind refusal states each seat's own way to a fresh invitation, and offers no retry",
    ({ kind, inviter, acceptor }) => {
      for (const [seat, expected] of [
        ["inviter", inviter],
        ["acceptor", acceptor],
      ] as const) {
        const failure = failureFor(
          "security",
          new ReceiptVerificationError(
            PARTNER_CERTIFICATE_REFUSAL_MESSAGES[kind],
          ),
          { seat },
        );
        expect(failure.title).toBe("The exchange stopped on a trust check");
        expect(failure.message).toBe(expected);
        expect(failure.retry).toBe("withheld");
      }
    },
  );

  test("every refusal a run in this browser can raise has its own copy", () => {
    expect(OWN_REFUSALS.map(({ kind }) => kind).sort()).toEqual(
      Object.keys(PARTNER_CERTIFICATE_REFUSAL_MESSAGES).sort(),
    );
  });

  test("an acceptor whose inviter signs with another identity than its invitation states is sent to a new invitation", () => {
    // The acceptor pins the fingerprint the invitation states, and no screen
    // holds a pin to edit, so a new invitation is the only fix.
    const { message } = failureFor(
      "security",
      new ReceiptVerificationError(
        PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent,
      ),
      { seat: "acceptor" },
    );
    expect(message).toContain("ask your partner for a new invitation");
  });

  test("the divergent refusal states the condition first, then both fingerprints, then the fresh invitation", () => {
    const pinned = `${"P".repeat(42)}A`;
    const presented = `${"Q".repeat(42)}A`;
    expect(
      ownCertificateRefusalCopy(
        PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent,
        "inviter",
        { pinned, presented },
      ),
    ).toBe(
      "The other party presented a signing certificate other than the one " +
        "this exchange expects, so the exchange stopped before any of your " +
        `data was sent. Expected fingerprint: ${pinned}. Presented ` +
        `fingerprint: ${presented}. ` +
        DIVERGENT_CAUSES +
        INVITER_FRESH,
    );
  });

  test("a one-off acceptor refused a changed certificate is told someone else may hold the invitation and to ask the partner for a new one", () => {
    // A one-off acceptor's pin comes from the invitation alone, so the fresh
    // invitation from the partner is its route; the home page the start-over
    // control opens also offers to create one, which is not this seat's step.
    const message = ownCertificateRefusalCopy(
      PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent,
      "acceptor",
    );
    expect(message).toContain(
      "someone other than your partner may hold this invitation",
    );
    expect(message).toMatch(
      /Either way, ask your partner for a new invitation and choose Start over with a fresh invitation to accept it\.$/,
    );
    expect(message).not.toMatch(/create|make an invitation|trust/i);
  });

  test("the inviter stopped by a partner holding another fingerprint is sent to a fresh invitation, with no trust step asked of the partner", () => {
    // The inviter cannot tell a one-off acceptor, which has no trust control,
    // from a partner with an earlier exchange's pin, so the copy holds for both.
    const { message } = failureFor(
      "exchange",
      new PeerAbortError(undefined, PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON),
      { seat: "inviter" },
    );
    expect(message).toContain(
      "send your partner the new invitation, which states the fingerprint " +
        "you sign with",
    );
    expect(message).not.toMatch(/trust/i);
  });

  test("every control the certificate copy names is labelled so in its source", () => {
    // The copy in core, the console and this browser quotes these labels, so a
    // renamed control fails here rather than leaving copy naming nothing.
    const source = (relative: string) =>
      readFileSync(new URL(relative, import.meta.url), "utf8");
    const card = source("../../../src/exchange/SignedReceiptCard.tsx");
    expect(card).toContain('label="Signed receipt"');
    expect(card).toContain('label="Sign a receipt"');
    expect(card).toContain('label="Sign as"');
    const identities = source("../../../src/components/SigningIdentities.tsx");
    expect(identities).toMatch(/>\s*Signing identities\s*</);
    expect(identities).toContain('"Copy fingerprint"');
    expect(source("../../../src/recurring/SavedExchanges.tsx")).toContain(
      "<SigningIdentities onChanged={refresh} />",
    );
    const receipts = source("../../../src/console/ReceiptsCard.tsx");
    // The pin is shown and never entered: no screen holds a field for it.
    expect(receipts).not.toContain(`label="Your partner's fingerprint"`);
    expect(receipts).not.toContain("TextInput");
    expect(receipts).toContain('label="What this exchange produces"');
    expect(receipts).toContain(
      'label: "No receipt - the ordinary unsigned record only"',
    );
    expect(receipts).toContain(
      'label: "Signed receipt both parties and an auditor can check"',
    );
    expect(receipts).toContain("Your fingerprint");
    expect(source("../../../src/exchange/YourFileSection.tsx")).toContain(
      'label="Your name or agency"',
    );
  });

  test("an unsigned partner's refusal names the control that turns signing off", () => {
    expect(
      failureFor(
        "security",
        new ReceiptVerificationError(
          PARTNER_CERTIFICATE_REFUSAL_MESSAGES.absent,
        ),
      ).message,
    ).toContain("turn off 'Sign a receipt' under 'Signed receipt'");
  });
});
