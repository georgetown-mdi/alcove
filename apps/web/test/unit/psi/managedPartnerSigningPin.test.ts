import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { generateSharedSecret, getDefaultLinkageTerms } from "@alcove/core";

import {
  createManagedExchange,
  getManagedExchange,
  persistManagedRunPartnerSigningPin,
} from "@psi/managed/managedExchangeStore";
import { composeManagedExchangeFile } from "@psi/managed/managedExchangeRecord";

import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";

const OWN = `${"S".repeat(42)}A`;
const PARTNER = `${"P".repeat(42)}A`;

// The pin a signing exchange's first run adopts is stored with the exchange,
// so the next run reads it from the record and checks the partner against it.

describe("persistManagedRunPartnerSigningPin", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", createFakeIndexedDb().factory);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function unpinnedSigningExchange(): Promise<string> {
    const created = await createManagedExchange({
      label: "",
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms: getDefaultLinkageTerms("County Health Dept"),
        signing: { mode: "certificate" },
      }),
      side: "inviter",
      sharedSecret: generateSharedSecret(),
      signingIdentity: { kind: "browser", fingerprint: OWN },
    });
    return created.id;
  }

  test("stores the adopted pin, where the next run's read finds it", async () => {
    const id = await unpinnedSigningExchange();

    await persistManagedRunPartnerSigningPin(id, PARTNER);

    const stored = await getManagedExchange(id);
    expect(stored?.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER,
    });
    expect(stored?.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: OWN,
    });
  });

  test("refuses to replace a pin on file, leaving it as it was", async () => {
    const id = await unpinnedSigningExchange();
    await persistManagedRunPartnerSigningPin(id, PARTNER);

    await expect(
      persistManagedRunPartnerSigningPin(id, `${"Q".repeat(42)}A`),
    ).rejects.toThrow(/never replaces/);

    expect(
      (await getManagedExchange(id))?.exchangeFile.signing?.partnerFingerprint,
    ).toBe(PARTNER);
  });
});
