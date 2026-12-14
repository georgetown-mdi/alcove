import { join, relative } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { generateSharedSecret, getDefaultLinkageTerms } from "@alcove/core";

import {
  createManagedExchange,
  getManagedExchange,
  persistManagedRunPartnerSigningPin,
  trustManagedExchangePartnerCertificate,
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

  test("the operator's trust of a refused certificate replaces the pin, once, and only while it is the refused one", async () => {
    const id = await unpinnedSigningExchange();
    await persistManagedRunPartnerSigningPin(id, PARTNER);
    const refused = { pinned: PARTNER, presented: `${"Q".repeat(42)}A` };

    const trusted = await trustManagedExchangePartnerCertificate(id, refused);
    expect(trusted.exchangeFile.signing?.partnerFingerprint).toBe(
      refused.presented,
    );
    expect(
      (await getManagedExchange(id))?.exchangeFile.signing?.partnerFingerprint,
    ).toBe(refused.presented);

    await expect(
      trustManagedExchangePartnerCertificate(id, {
        pinned: PARTNER,
        presented: `${"R".repeat(42)}A`,
      }),
    ).rejects.toThrow(/no longer pins/);
    expect(
      (await getManagedExchange(id))?.exchangeFile.signing?.partnerFingerprint,
    ).toBe(refused.presented);
  });

  test("only the exchange page trusts a refused certificate, so no scheduled run replaces a pin", () => {
    // A run stores a pin only where none is on file (the refusal above); the
    // one write that replaces a pin is the operator's trust, which only the
    // attended page's host command calls.
    const src = fileURLToPath(new URL("../../../src", import.meta.url));
    const files = (dir: string): Array<string> =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? files(join(dir, entry.name))
          : /\.tsx?$/.test(entry.name)
            ? [join(dir, entry.name)]
            : [],
      );
    const callers = files(src)
      .filter((file) =>
        readFileSync(file, "utf8").includes(
          "trustManagedExchangePartnerCertificate(",
        ),
      )
      .map((file) => relative(src, file).replaceAll("\\", "/"))
      .sort();
    expect(callers).toEqual([
      "psi/managed/managedExchangeStore.ts",
      "recurring/useManagedRunSurface.ts",
    ]);
  });
});
