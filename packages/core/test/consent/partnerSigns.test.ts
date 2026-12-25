import { expect, test } from "vitest";

import {
  PARTNER_SIGNS,
  existingSigningKeyAdvice,
  partnerSignsWhereYouDoNot,
} from "../../src/consent/partnerSigns.ts";

const FINGERPRINT = `${"P".repeat(42)}A`;

test.each([
  [FINGERPRINT, undefined, true],
  [FINGERPRINT, "none", true],
  [FINGERPRINT, "certificate", false],
  [undefined, undefined, false],
  [undefined, "none", false],
  [undefined, "certificate", false],
] as const)(
  "inviter fingerprint %s over signing mode %s",
  (fingerprint, mode, expected) => {
    expect(partnerSignsWhereYouDoNot(fingerprint, mode)).toBe(expected);
  },
);

test("the offer says why to sign, and to use an earlier key", () => {
  expect(PARTNER_SIGNS).toBe(
    "Your partner signs receipts, so the exchange is refused unless you " +
      "sign them too.",
  );
  expect(existingSigningKeyAdvice("load it here")).toBe(
    "If you have one anywhere else, load it here: a partner who trusts your " +
      "first key refuses a second.",
  );
});
