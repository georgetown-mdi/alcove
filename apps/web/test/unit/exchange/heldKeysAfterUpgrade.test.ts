import { expect, test } from "vitest";

import { heldKeysAfterUpgrade } from "@exchange/heldSigningKeys";

import type { HeldSigningKeys } from "@exchange/heldSigningKeys";

const HELD: HeldSigningKeys = {
  kind: "console",
  key: { fingerprint: "A".repeat(43), boundIdentity: "Agency A" },
};

test.each(["refused", "sharedFolder", "openExchange"] as const)(
  "an upgrade answered %s leaves the key held before it",
  (kind) => {
    expect(heldKeysAfterUpgrade(HELD, { kind })).toBe(HELD);
  },
);

test.each(["error", "timeout"] as const)(
  "an upgrade answered %s leaves no key known",
  (kind) => {
    expect(heldKeysAfterUpgrade(HELD, { kind })).toEqual({ kind: "none" });
  },
);
