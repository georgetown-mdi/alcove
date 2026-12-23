import { describe, expect, test, vi } from "vitest";

import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import { createMessagePipe } from "@alcove/core/connection/messageConnection";
import { resolvePartnerCertificateOrAbort } from "@alcove/core/exchange/signingChecks";

import { classifyManagedRunFailure } from "@recurring/managedRunLaunchModel";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { rerunFailureLastRun } from "@psi/managed/managedRun";

import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type { SigningCertificate } from "@alcove/core/records/signingIdentity";

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../../utils/clientConfigMock")).clientConfigMock(
    importOriginal,
    { isConsoleBuild: () => false },
  ),
);

// A saved exchange's live run whose partner presented a certificate other than
// the pin: core holds it to the checks a first contact applies before raising
// the refusal that offers the trust step, and the alert follows what it raised.

const NOW = Date.parse("2026-07-14T12:00:00.000Z");
const RUN_AT = Date.parse("2026-07-14T09:00:00.000Z");

const pinnedPartner = await generateSigningIdentity("Responder Co");
const changedPartner = await generateSigningIdentity("Responder Co");
const otherName = await generateSigningIdentity("Elsewhere Co");
const unrelated = await generateSigningIdentity("Unrelated Co");
const pinned = await computeCertificateFingerprint(pinnedPartner.certificate);
const presented = await computeCertificateFingerprint(
  changedPartner.certificate,
);

const record = managedRecordFixture({
  exchangeFile: composeManagedExchangeFile({
    connection: { channel: "webrtc", host: "signaling.example.org" },
    linkageTerms: managedRecordFixture().exchangeFile.linkageTerms,
    signing: { mode: "certificate", partnerFingerprint: pinned },
  }),
  signingIdentity: { kind: "browser", fingerprint: `${"S".repeat(42)}A` },
});

const TRUST_LABEL = "Trust the presented fingerprint";

/** The alert a live run shows for core's refusal of `certificate` presented
 * against the record's pin. */
async function liveFailure(certificate: SigningCertificate) {
  const [conn] = createMessagePipe();
  const error = await resolvePartnerCertificateOrAbort(conn, {
    partnerCertificate: certificate,
    partnerCertificateMalformed: false,
    pinnedFingerprint: pinned,
    partnerAgreedIdentity: "Responder Co",
  }).then(
    () => {
      throw new Error("expected the resolution to refuse");
    },
    (reason: unknown) => reason as Error,
  );
  const lastRun = rerunFailureLastRun(error, RUN_AT, false, false);
  return classifyManagedRunFailure(
    error,
    { atLaunch: record, afterRun: { ...record, lastRun } },
    undefined,
    NOW,
    false,
  );
}

describe("a saved exchange's live run meeting a changed partner certificate", () => {
  test("one passing both checks offers the trust step for its fingerprint", async () => {
    const failure = await liveFailure(changedPartner.certificate);
    expect(failure.recovery).toBe("trust-certificate");
    expect(failure.partnerCertificate).toEqual({ pinned, presented });
    expect(failure.message).toContain(TRUST_LABEL);
  });

  test.each([
    {
      check: "self-signature",
      certificate: {
        ...changedPartner.certificate,
        signature: unrelated.certificate.signature,
      },
      message:
        "The run stopped because the signing certificate your partner " +
        "presented does not verify under its own key. It stopped before any " +
        "linkage key or data was sent. Running it again stops the same way. " +
        "Their signing identity is damaged. Ask them to make a new one, then " +
        "run this exchange again.",
    },
    {
      check: "terms-identity",
      certificate: otherName.certificate,
      message:
        "The run stopped because the signing certificate your partner " +
        "presented is for a name other than the one in their terms. It " +
        "stopped before any linkage key or data was sent. Running it again " +
        "stops the same way. Ask your partner to sign as the name in their " +
        "terms, then run this exchange again.",
    },
  ])(
    "one failing the $check check names it and withholds the trust step",
    async ({ certificate, message }) => {
      const failure = await liveFailure(certificate);
      expect(failure.title).toBe(
        "Your partner's signing certificate was refused",
      );
      expect(failure.message).toBe(message);
      expect(failure.recovery).toBe("ask-partner");
      expect(failure.partnerCertificate).toBeUndefined();
      expect(failure.message).not.toContain(TRUST_LABEL);
      expect(failure.message).not.toMatch(/\bverified\b/);
    },
  );
});
