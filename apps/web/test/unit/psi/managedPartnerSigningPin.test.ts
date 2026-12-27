import { join, relative } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  createManagedExchange,
  getManagedExchange,
  persistManagedRunPartnerSigningPin,
  recordManagedExchangeLastRun,
  trustManagedExchangePartnerCertificate,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import { ManagedPartnerCertificateRefusalChangedError } from "@psi/managed/managedRecordPartnerCertificate";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";

import type { FakeIndexedDb } from "../../utils/fakeIndexedDb";

const OWN = `${"S".repeat(42)}A`;
const PARTNER = `${"P".repeat(42)}A`;

// The pin a signing exchange's first run adopts is stored with the exchange,
// so the next run reads it from the record and checks the partner against it.

describe("persistManagedRunPartnerSigningPin", () => {
  let fake: FakeIndexedDb;

  beforeEach(() => {
    fake = createFakeIndexedDb();
    vi.stubGlobal("indexedDB", fake.factory);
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

  describe("the operator's trust of a refused certificate", () => {
    const PRESENTED = `${"Q".repeat(42)}A`;
    const refusal = {
      at: "2026-01-06T14:30:00.000Z",
      outcome: "failed",
      failureKind: "refused-partner-certificate",
      partnerCertificate: { pinned: PARTNER, presented: PRESENTED },
    } as const;
    const SHOWN = refusal.partnerCertificate;

    async function pinnedExchange(): Promise<string> {
      const id = await unpinnedSigningExchange();
      await persistManagedRunPartnerSigningPin(id, PARTNER);
      return id;
    }

    async function storedPin(id: string): Promise<string | undefined> {
      return (await getManagedExchange(id))?.exchangeFile.signing
        ?.partnerFingerprint;
    }

    test("writes exactly the stored refusal's presented fingerprint, once", async () => {
      const id = await pinnedExchange();
      await recordManagedExchangeLastRun(id, refusal, 0);

      const trusted = await trustManagedExchangePartnerCertificate(id, SHOWN);
      expect(trusted.exchangeFile.signing?.partnerFingerprint).toBe(PRESENTED);
      expect(await storedPin(id)).toBe(PRESENTED);

      await expect(
        trustManagedExchangePartnerCertificate(id, SHOWN),
      ).rejects.toThrow(/no refused partner certificate/);
      expect(await storedPin(id)).toBe(PRESENTED);
    });

    test("writes nothing when a later run stored another refusal than the one shown", async () => {
      const id = await pinnedExchange();
      const replacedPresented = `${"R".repeat(42)}A`;
      await recordManagedExchangeLastRun(
        id,
        {
          ...refusal,
          partnerCertificate: {
            pinned: PARTNER,
            presented: replacedPresented,
          },
        },
        0,
      );
      const before = await getManagedExchange(id);

      await expect(
        trustManagedExchangePartnerCertificate(id, SHOWN),
      ).rejects.toThrow(ManagedPartnerCertificateRefusalChangedError);

      expect(await getManagedExchange(id)).toEqual(before);
      expect(await storedPin(id)).toBe(PARTNER);
    });

    test("writes the stored presented fingerprint when the shown refusal matches the stored one", async () => {
      const id = await pinnedExchange();
      await recordManagedExchangeLastRun(id, refusal, 0);

      await trustManagedExchangePartnerCertificate(id, {
        pinned: SHOWN.pinned,
        presented: SHOWN.presented,
      });

      expect(await storedPin(id)).toBe(PRESENTED);
    });

    test("refuses a record with no last run", async () => {
      const id = await pinnedExchange();
      await expect(
        trustManagedExchangePartnerCertificate(id, SHOWN),
      ).rejects.toThrow(/no refused partner certificate/);
      expect(await storedPin(id)).toBe(PARTNER);
    });

    test("refuses a last run of another failure kind", async () => {
      const id = await pinnedExchange();
      await recordManagedExchangeLastRun(
        id,
        { at: refusal.at, outcome: "failed", failureKind: "transport" },
        0,
      );
      await expect(
        trustManagedExchangePartnerCertificate(id, SHOWN),
      ).rejects.toThrow(/no refused partner certificate/);
      expect(await storedPin(id)).toBe(PARTNER);
    });

    test("refuses a refusal that stored no fingerprints", async () => {
      const id = await pinnedExchange();
      await recordManagedExchangeLastRun(
        id,
        {
          at: refusal.at,
          outcome: "failed",
          failureKind: "refused-partner-certificate",
        },
        0,
      );
      await expect(
        trustManagedExchangePartnerCertificate(id, SHOWN),
      ).rejects.toThrow(/no refused partner certificate/);
      expect(await storedPin(id)).toBe(PARTNER);
    });

    test("refuses once the pin has moved", async () => {
      const id = await pinnedExchange();
      await recordManagedExchangeLastRun(
        id,
        {
          ...refusal,
          partnerCertificate: {
            pinned: `${"R".repeat(42)}A`,
            presented: PRESENTED,
          },
        },
        0,
      );
      await expect(
        trustManagedExchangePartnerCertificate(id, {
          pinned: `${"R".repeat(42)}A`,
          presented: PRESENTED,
        }),
      ).rejects.toThrow(/no refused partner certificate/);
      expect(await storedPin(id)).toBe(PARTNER);
    });
  });

  test("turning signing off and on again keeps the pin", async () => {
    const id = await unpinnedSigningExchange();
    await persistManagedRunPartnerSigningPin(id, PARTNER);

    await updateManagedExchangeLocalFields(id, { signingIdentity: null });
    expect((await getManagedExchange(id))?.exchangeFile.signing).toEqual({
      mode: "none",
      partnerFingerprint: PARTNER,
    });

    await updateManagedExchangeLocalFields(id, { signingIdentity: OWN });
    expect((await getManagedExchange(id))?.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER,
    });
  });

  /** The source files under `apps/web/src` naming `call`, relative to it. */
  function callersOf(call: string): Array<string> {
    const src = fileURLToPath(new URL("../../../src", import.meta.url));
    const files = (dir: string): Array<string> =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? files(join(dir, entry.name))
          : /\.tsx?$/.test(entry.name)
            ? [join(dir, entry.name)]
            : [],
      );
    return files(src)
      .filter((file) => readFileSync(file, "utf8").includes(call))
      .map((file) => relative(src, file).replaceAll("\\", "/"))
      .sort();
  }

  test("only the exchange page trusts a refused certificate, so no scheduled run replaces a pin", () => {
    // A run stores a pin only where none is on file (the refusal above); the
    // one write that replaces a pin is the operator's trust, which only the
    // attended page's host command calls.
    expect(callersOf("trustManagedExchangePartnerCertificate(")).toEqual([
      "psi/managed/managedExchangeStore.ts",
      "recurring/useManagedRunSurface.ts",
    ]);
  });
});
