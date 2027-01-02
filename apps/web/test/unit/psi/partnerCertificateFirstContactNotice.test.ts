import { describe, expect, test } from "vitest";

import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/signing/signingIdentity";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { resolvePartnerCertificateOrAbort } from "@alcove/exchange/signingChecks";

import {
  partnerCertificateFirstContactRunNotice,
  partnerCertificatePinnedRunNotice,
} from "@psi/runWarnings";

import type { MlDsa87Support } from "@alcove/signing/mlDsa87";
import type { PinnedCertificateSelfSignature } from "@alcove/exchange/signingChecks";
import type { SigningCertificate } from "@alcove/signing/signingIdentity";

// The notice a web run raises where its terms exchange adopts the partner's
// certificate at first contact, and what the library's resolution reports
// beside it for a P-256-only and a dual certificate, on a browser that verifies
// ML-DSA-87 and on one that cannot: the last is what the drivers warn of
// (docs/spec/SIGNED_RECEIPT.md, "Limits").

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
    ["a P-256-only certificate", "verifies", p256Only, VERIFIES, "verified"],
    [
      "a P-256-only certificate",
      "cannot verify",
      p256Only,
      CANNOT_VERIFY,
      "verified",
    ],
    ["a dual certificate", "verifies", dual, VERIFIES, "verified"],
    [
      "a dual certificate",
      "cannot verify",
      dual,
      CANNOT_VERIFY,
      "ml-dsa-87-not-checked",
    ],
  ] as const)(
    "%s on a browser that %s ML-DSA-87 states the fingerprint, and the check is reported as made or not",
    async (_certificate, _browser, identity, mlDsa87, checked) => {
      const [fingerprint, selfSignature] = await firstContact(
        identity,
        mlDsa87,
      );
      expect(fingerprint).toBe(
        await computeCertificateFingerprint(identity.certificate),
      );
      expect(selfSignature).toBe(checked);

      expect(partnerCertificatePinnedRunNotice(fingerprint)).toBe(
        "This exchange had no fingerprint on file for your partner, so it " +
          "pinned the signing certificate your partner presented: " +
          `fingerprint ${fingerprint}. Every later run of this exchange ` +
          "refuses a certificate that does not match it.",
      );
      expect(partnerCertificateFirstContactRunNotice(fingerprint)).toBe(
        "This run had no fingerprint for your partner, so it took the " +
          "signing certificate your partner presented: fingerprint " +
          `${fingerprint}. If you save this exchange to run again, it pins ` +
          "that fingerprint, and every later run refuses a certificate that " +
          "does not match it.",
      );
    },
  );
});
