import { describe, expect, test } from "vitest";

import { TERMS_UPDATE_COPY_HINT } from "@recurring/managedTermsUpdateModel";

// Only a run that gets past the terms check replaces the secret an update is
// made under (docs/spec/SHARED_SECRET_ROTATION.md); a run the changed terms
// stop stores nothing (packages/core/test/termsRotation.test.ts). The hint
// beside a made update asks for a new one only after such a run.

describe("the hint beside a made terms update", () => {
  test("asks for a new update only after a run goes ahead", () => {
    expect(TERMS_UPDATE_COPY_HINT).toBe(
      "Send all of it to your partner, unchanged. If a run between you goes " +
        "ahead before they apply it, make a new one.",
    );
  });
});
