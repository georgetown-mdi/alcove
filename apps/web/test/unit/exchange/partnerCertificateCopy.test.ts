import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import {
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  PeerAbortError,
  ReceiptVerificationError,
} from "@alcove/core";

import { failureFor } from "@exchange/useInviterExchange";

import type { PartnerCertificateRefusalKind } from "@alcove/core";

// What an exchange run in this browser says when a signing certificate stops
// it at the terms exchange: a partner's refusal of this side's certificate,
// by the fixed reason its abort states, and this browser's own refusal of the
// partner's.

const STOPS = [
  {
    reason: PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
    title: "Your partner signs receipts",
    inviter:
      "The exchange stopped before any of your data was sent because your " +
      "partner signs receipts and this exchange does not. To sign too, choose " +
      "Start over with a fresh invitation, turn on 'Sign a receipt' under " +
      "'Signed receipt', and send your partner the new invitation.",
  },
  {
    reason: PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
    title: "Your partner has a different fingerprint for you",
    inviter:
      "The exchange stopped before any of your data was sent because your " +
      "partner has a different signing fingerprint on file for you. Copy your " +
      "fingerprint under 'Signed receipt' and send it to your partner to " +
      "replace the old one, or, if you have the identity file they pinned, " +
      "use 'Load an identity from a file' there instead. Then choose Start " +
      "over with a fresh invitation and send your partner the new invitation.",
  },
];

describe("a partner's refusal of this side's certificate", () => {
  test.each(STOPS)(
    "$reason takes its own copy and withholds the retry",
    ({ reason, title, inviter }) => {
      const failure = failureFor(
        "exchange",
        new PeerAbortError(undefined, reason),
      );
      expect(failure.title).toBe(title);
      expect(failure.message).toBe(inviter);
      expect(failure.category).toBe("config");
      expect(failure.retry).toBe("withheld");
      expect(failure.settingsCannotResolve).toBe(true);
      expect(failure.reportedCause).toBeUndefined();
    },
  );

  test.each(STOPS)(
    "$reason names the acceptor's own way to a fresh invitation",
    ({ reason }) => {
      const failure = failureFor(
        "exchange",
        new PeerAbortError(undefined, reason),
        { seat: "acceptor" },
      );
      expect(failure.message).toMatch(
        /ask your partner for a new invitation(,| and) choose Start over with a fresh invitation/,
      );
      expect(failure.retry).toBe("withheld");
    },
  );
});

describe("this browser's own refusal of the partner's certificate", () => {
  const kinds = Object.keys(
    PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  ) as Array<PartnerCertificateRefusalKind>;

  test.each(kinds)(
    "the %s refusal names no configuration key and offers no retry",
    (kind) => {
      const failure = failureFor(
        "security",
        new ReceiptVerificationError(
          PARTNER_CERTIFICATE_REFUSAL_MESSAGES[kind],
        ),
      );
      expect(failure.title).toBe("The exchange stopped on a trust check");
      expect(failure.message).toMatch(
        /stopped before any of your data was sent/,
      );
      expect(failure.message).not.toMatch(/signing\.|alcove fingerprint/);
      expect(failure.retry).toBe("withheld");
    },
  );

  test("each refusal takes its own copy", () => {
    const messages = kinds.map(
      (kind) =>
        failureFor(
          "security",
          new ReceiptVerificationError(
            PARTNER_CERTIFICATE_REFUSAL_MESSAGES[kind],
          ),
        ).message,
    );
    expect(new Set(messages).size).toBe(kinds.length);
  });

  test("every control the certificate copy names is labelled so in its source", () => {
    // The copy in core, the console and this browser quotes these labels, so a
    // renamed control fails here rather than leaving copy naming nothing.
    const source = (relative: string) =>
      readFileSync(new URL(relative, import.meta.url), "utf8");
    const card = source("../../../src/exchange/SignedReceiptCard.tsx");
    expect(card).toContain('label="Signed receipt"');
    expect(card).toContain('label="Sign a receipt"');
    expect(card).toContain("Load an identity from a file");
    const receipts = source("../../../src/console/ReceiptsCard.tsx");
    expect(receipts).toContain(`label="Your partner's fingerprint"`);
    expect(receipts).toContain('label="What this exchange produces"');
    expect(receipts).toContain(
      'label: "No receipt - the ordinary unsigned record only"',
    );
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
