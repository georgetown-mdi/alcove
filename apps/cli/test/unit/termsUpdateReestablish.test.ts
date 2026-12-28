// A terms update refused for an expired secret says to re-establish the
// partnership through `alcove accept`, which replaces the accepting side's key
// in place; neither store's step tells that side to delete its key first.

import { expect, test } from "vitest";

import type { KeyStore } from "../../src/keyStore";
import { readStoredPartnershipKey } from "../../src/termsUpdateFiles";
import { localTimeText } from "@alcove/failure-causes/localTime";

const EXPIRED = "2020-01-01T00:00:00.000Z";

function expiredStore(kind: "file" | "vault", location: string): KeyStore {
  return {
    kind,
    location,
    load: async () => ({
      sharedSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      expires: EXPIRED,
    }),
  } as unknown as KeyStore;
}

async function refusal(store: KeyStore): Promise<string> {
  try {
    await readStoredPartnershipKey(store);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("expected the expired secret to be refused");
}

test("a key file's expired secret names accept as the way the accepting side replaces it", async () => {
  const message = await refusal(expiredStore("file", "/k/.alcove.key"));
  expect(message).toContain(`expired ${localTimeText(EXPIRED)}`);
  expect(message).toContain(
    "Re-establish the partnership instead: one party removes its key file " +
      "and runs 'alcove invite', and the other runs 'alcove accept' with " +
      "the invitation, which replaces its key file in place.",
  );
  expect(message).not.toContain("on both sides");
});

test("a Vault secret's expired key is replaced by accept, with no delete", async () => {
  const message = await refusal(
    expiredStore("vault", "the Vault secret secret/alcove/b"),
  );
  expect(message).toContain(
    "Re-establish the partnership instead: run 'alcove accept INVITATION' " +
      "with a new invitation from your partner, which replaces the key in " +
      "the secret.",
  );
  expect(message).not.toMatch(/delete/i);
});
