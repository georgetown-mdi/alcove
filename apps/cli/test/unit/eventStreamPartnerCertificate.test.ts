import { expect, test } from "vitest";

import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import { createMessagePipe } from "@alcove/core/connection/messageConnection";
import { resolvePartnerCertificateOrAbort } from "@alcove/core/exchange/signingChecks";

import { isErrorEventPartnerCertificate } from "@alcove/cli-contract";

import { buildErrorEvent } from "../../src/eventStream";

const pinnedIdentity = await generateSigningIdentity("Responder Co");
const presentedIdentity = await generateSigningIdentity("Responder Co");
const otherNameIdentity = await generateSigningIdentity("Elsewhere Co");
const pinned = await computeCertificateFingerprint(pinnedIdentity.certificate);
const presented = await computeCertificateFingerprint(
  presentedIdentity.certificate,
);

/** What the terms-time pin resolution raises for `pinnedFingerprint` against
 * the presented certificate, or for no certificate at all. */
async function refusal(
  pinnedFingerprint: string,
  certificate = presentedIdentity.certificate,
  absent = false,
): Promise<unknown> {
  const [conn] = createMessagePipe();
  return resolvePartnerCertificateOrAbort(conn, {
    partnerCertificate: absent ? undefined : certificate,
    partnerCertificateMalformed: false,
    pinnedFingerprint,
    partnerAgreedIdentity: "Responder Co",
  }).then(
    () => {
      throw new Error("expected the resolution to refuse");
    },
    (reason: unknown) => reason,
  );
}

test("a divergent refusal's error event states the pin and the presented fingerprint", async () => {
  const event = buildErrorEvent(await refusal(pinned), "run");
  expect(event.partnerCertificate).toEqual({ pinned, presented });
  expect(isErrorEventPartnerCertificate(event.partnerCertificate)).toBe(true);
});

test("the field survives a wrap of the refusal", async () => {
  const wrapped = new Error("the exchange failed", {
    cause: await refusal(pinned),
  });
  expect(buildErrorEvent(wrapped, "run").partnerCertificate).toEqual({
    pinned,
    presented,
  });
});

test("every other failure's error event has no partnerCertificate", async () => {
  const absent = await refusal(pinned, undefined, true);
  expect("partnerCertificate" in buildErrorEvent(absent, "run")).toBe(false);
  expect(
    "partnerCertificate" in buildErrorEvent(new Error("other"), "run"),
  ).toBe(false);
});

test.each([
  ["self-signature", "does not verify under its own key"],
  [
    "terms-identity",
    "is bound to a name other than the identity in their agreed",
  ],
] as const)(
  "a changed certificate failing the %s check names the check and offers no trust step",
  async (check, named) => {
    const certificate =
      check === "self-signature"
        ? {
            ...presentedIdentity.certificate,
            signature: pinnedIdentity.certificate.signature,
          }
        : otherNameIdentity.certificate;
    const event = buildErrorEvent(await refusal(pinned, certificate), "run");
    expect(event.message).toContain(named);
    expect(event.message).not.toContain("--partner-fingerprint=");
    expect("partnerCertificate" in event).toBe(false);
    expect(event.exitCode).toBe(76);
  },
);
