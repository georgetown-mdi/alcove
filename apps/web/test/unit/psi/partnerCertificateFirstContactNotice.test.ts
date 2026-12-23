import { describe, expect, test } from "vitest";

import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import { WARNING_MESSAGE_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";
import { createMessagePipe } from "@alcove/core/connection/messageConnection";
import { resolvePartnerCertificateOrAbort } from "@alcove/core/exchange/signingChecks";

import {
  partnerCertificateFirstContactRunNotice,
  partnerCertificatePinnedRunNotice,
} from "@psi/runWarnings";

import type { MlDsa87Support } from "@alcove/core/records/mlDsa87";
import type { PinnedCertificateSelfSignature } from "@alcove/core/exchange/signingChecks";
import type { SigningCertificate } from "@alcove/core/records/signingIdentity";

// The notice a web run raises where its terms exchange adopts the partner's
// certificate at first contact, fed what core's resolution reports for a
// P-256-only and a dual certificate, on a browser that verifies ML-DSA-87 and
// on one that cannot (docs/spec/SIGNED_RECEIPT.md, "Limits").

const VERIFIES: MlDsa87Support = {
  verifies: () => Promise.resolve(true),
  signs: () => Promise.resolve(false),
};
const CANNOT_VERIFY: MlDsa87Support = {
  verifies: () => Promise.resolve(false),
  signs: () => Promise.resolve(false),
};

const PARTNER = "Partner Agency";
const p256Only = await generateSigningIdentity(PARTNER);
const dual = await generateSigningIdentity(PARTNER, { format: "v2" });

const QUALIFIER_TAIL =
  "'s ECDSA signature only, since this browser cannot verify ML-DSA-87. To " +
  "check its ML-DSA-87 signature, open this run's receipt on the Verify an " +
  "exchange record page in Chromium, or run alcove receipt verify on it " +
  "from the standard Alcove image, not the -fips one. If this run writes no " +
  "receipt, check the first receipt from this partner that way before you " +
  "rely on them.";

/** What the terms exchange hands the pin callback on a first contact. */
async function firstContact(
  identity: { certificate: SigningCertificate },
  mlDsa87: MlDsa87Support,
): Promise<[string, PinnedCertificateSelfSignature]> {
  const [conn] = createMessagePipe();
  const pinned: Array<[string, PinnedCertificateSelfSignature]> = [];
  await resolvePartnerCertificateOrAbort(conn, {
    partnerCertificate: identity.certificate,
    partnerCertificateMalformed: false,
    pinnedFingerprint: undefined,
    partnerAgreedIdentity: PARTNER,
    mlDsa87,
    onPartnerCertificatePinned: (fingerprint, selfSignature) => {
      pinned.push([fingerprint, selfSignature]);
    },
  });
  expect(pinned).toHaveLength(1);
  return pinned[0];
}

describe("the notice of a first-contact pin", () => {
  test.each([
    ["a P-256-only certificate", "verifies", p256Only, VERIFIES, false],
    [
      "a P-256-only certificate",
      "cannot verify",
      p256Only,
      CANNOT_VERIFY,
      false,
    ],
    ["a dual certificate", "verifies", dual, VERIFIES, false],
    ["a dual certificate", "cannot verify", dual, CANNOT_VERIFY, true],
  ] as const)(
    "%s on a browser that %s ML-DSA-87 states the fingerprint, with the not-checked qualifier only where it applies",
    async (_certificate, _browser, identity, mlDsa87, qualified) => {
      const [fingerprint, selfSignature] = await firstContact(
        identity,
        mlDsa87,
      );
      expect(fingerprint).toBe(
        await computeCertificateFingerprint(identity.certificate),
      );

      const saved = partnerCertificatePinnedRunNotice(
        fingerprint,
        selfSignature,
      );
      const oneOff = partnerCertificateFirstContactRunNotice(
        fingerprint,
        selfSignature,
      );
      expect(saved).toContain(
        "This exchange had no fingerprint on file for your partner, so it " +
          "pinned the signing certificate your partner presented: " +
          `fingerprint ${fingerprint}. Every later run of this exchange ` +
          "refuses a certificate that does not match it.",
      );
      expect(oneOff).toContain(
        "This run had no fingerprint for your partner, so it took the " +
          "signing certificate your partner presented: fingerprint " +
          `${fingerprint}. If you save this exchange to run again, it pins ` +
          "that fingerprint, and every later run refuses a certificate that " +
          "does not match it.",
      );
      expect(saved.endsWith(` the pinned certificate${QUALIFIER_TAIL}`)).toBe(
        qualified,
      );
      expect(oneOff.endsWith(` that certificate${QUALIFIER_TAIL}`)).toBe(
        qualified,
      );
      for (const notice of [saved, oneOff]) {
        expect(notice.includes("ML-DSA-87")).toBe(qualified);
        expect(notice.length).toBeLessThanOrEqual(
          WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
        );
      }
    },
  );
});
