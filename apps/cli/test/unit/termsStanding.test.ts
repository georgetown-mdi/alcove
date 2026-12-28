import { expect, test } from "vitest";

import { deriveHistoryVerifier } from "@alcove/core/rotationHistory";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { termsStandingOf } from "../../src/termsStanding";

test("a key still holding its invitation's secret is on its first run", async () => {
  const sharedSecret = generateSharedSecret();
  expect(
    await termsStandingOf({
      sharedSecret,
      invitationVerifier: await deriveHistoryVerifier(sharedSecret),
    }),
  ).toBe("first-run");
});

test("a rotated key, and one that does not say, are established", async () => {
  const sharedSecret = generateSharedSecret();
  expect(
    await termsStandingOf({
      sharedSecret,
      invitationVerifier: await deriveHistoryVerifier(generateSharedSecret()),
    }),
  ).toBe("established");
  expect(await termsStandingOf({ sharedSecret })).toBe("established");
});
