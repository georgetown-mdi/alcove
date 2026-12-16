import { join, relative } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { generateSharedSecret, getDefaultLinkageTerms } from "@alcove/core";

import {
  ManagedPartnerCertificateRefusalChangedError,
  composeManagedExchangeFile,
} from "@psi/managed/managedExchangeRecord";
import {
  createManagedExchange,
  getManagedExchange,
  persistManagedRunPartnerCertificateMove,
  persistManagedRunPartnerSigningPin,
  recordManagedExchangeLastRun,
  trustManagedExchangePartnerCertificate,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";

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

  describe("a pin a verified succession moved", () => {
    const SUCCESSOR = `${"N".repeat(42)}A`;
    const MOVE = { predecessor: PARTNER, successor: SUCCESSOR };

    async function pinnedExchange(): Promise<string> {
      const id = await unpinnedSigningExchange();
      await persistManagedRunPartnerSigningPin(id, PARTNER);
      return id;
    }

    test("stores the new pin and the replaced fingerprint with its date in one write", async () => {
      const id = await pinnedExchange();
      const writesBefore = fake.transactions.filter(
        ({ mode }) => mode === "readwrite",
      ).length;

      const write = await persistManagedRunPartnerCertificateMove(
        id,
        MOVE,
        "2026-12-15",
      );

      expect(write).toEqual({ recorded: true });
      expect(
        fake.transactions.filter(({ mode }) => mode === "readwrite").length,
      ).toBe(writesBefore + 1);
      const stored = await getManagedExchange(id);
      expect(stored?.exchangeFile.signing).toEqual({
        mode: "certificate",
        partnerFingerprint: SUCCESSOR,
        partnerPredecessor: { fingerprint: PARTNER, replacedOn: "2026-12-15" },
      });
      expect(stored?.signingIdentity).toEqual({
        kind: "browser",
        fingerprint: OWN,
      });
    });

    test("a later move replaces the replaced fingerprint kept, and names the one it drops", async () => {
      const id = await pinnedExchange();
      await persistManagedRunPartnerCertificateMove(id, MOVE, "2026-12-15");
      const third = `${"T".repeat(42)}A`;

      const write = await persistManagedRunPartnerCertificateMove(
        id,
        { predecessor: SUCCESSOR, successor: third },
        "2027-01-04",
      );

      expect(write).toEqual({ recorded: true, dropped: PARTNER });
      expect((await getManagedExchange(id))?.exchangeFile.signing).toEqual({
        mode: "certificate",
        partnerFingerprint: third,
        partnerPredecessor: {
          fingerprint: SUCCESSOR,
          replacedOn: "2027-01-04",
        },
      });
    });

    test("writes nothing where another tab's trust changed the pin during the run", async () => {
      const id = await pinnedExchange();
      const presented = `${"Q".repeat(42)}A`;
      await recordManagedExchangeLastRun(
        id,
        {
          at: "2026-01-06T14:30:00.000Z",
          outcome: "failed",
          failureKind: "refused-partner-certificate",
          partnerCertificate: { pinned: PARTNER, presented },
        },
        0,
      );
      await trustManagedExchangePartnerCertificate(id, {
        pinned: PARTNER,
        presented,
      });
      const before = await getManagedExchange(id);

      const write = await persistManagedRunPartnerCertificateMove(
        id,
        MOVE,
        "2026-12-15",
      );

      expect(write).toEqual({ recorded: false, reason: "pinChanged" });
      expect(await getManagedExchange(id)).toEqual(before);
    });

    test("writes nothing where another tab turned signing off during the run", async () => {
      const id = await pinnedExchange();
      await updateManagedExchangeLocalFields(id, { signingIdentity: null });
      const before = await getManagedExchange(id);

      const write = await persistManagedRunPartnerCertificateMove(
        id,
        MOVE,
        "2026-12-15",
      );

      expect(write).toEqual({ recorded: false, reason: "pinChanged" });
      expect(await getManagedExchange(id)).toEqual(before);
    });

    test("a second run racing with the same move keeps the first one's write", async () => {
      // A scheduled run and an attended one in another tab, each having read
      // the predecessor as the pin: the second write finds the pin moved.
      const id = await pinnedExchange();
      await persistManagedRunPartnerCertificateMove(id, MOVE, "2026-12-15");
      const before = await getManagedExchange(id);

      const write = await persistManagedRunPartnerCertificateMove(
        id,
        MOVE,
        "2026-12-16",
      );

      expect(write).toEqual({ recorded: false, reason: "pinChanged" });
      expect(await getManagedExchange(id)).toEqual(before);
    });

    test("a write that fails leaves the stored record unchanged and is answered, not thrown", async () => {
      const id = await pinnedExchange();
      const before = await getManagedExchange(id);
      fake.failRequests(
        ({ operation }) => operation === "put",
        new DOMException("quota exceeded", "QuotaExceededError"),
      );

      const write = await persistManagedRunPartnerCertificateMove(
        id,
        MOVE,
        "2026-12-15",
      );

      fake.failRequests(() => false, new DOMException("unused"));
      expect(write).toEqual({ recorded: false, reason: "writeFailed" });
      expect(await getManagedExchange(id)).toEqual(before);
    });

    test("turning signing off and on again keeps the replaced fingerprint", async () => {
      const id = await pinnedExchange();
      await persistManagedRunPartnerCertificateMove(id, MOVE, "2026-12-15");
      const kept = {
        partnerFingerprint: SUCCESSOR,
        partnerPredecessor: { fingerprint: PARTNER, replacedOn: "2026-12-15" },
      };

      await updateManagedExchangeLocalFields(id, { signingIdentity: null });
      expect((await getManagedExchange(id))?.exchangeFile.signing).toEqual({
        mode: "none",
        ...kept,
      });

      await updateManagedExchangeLocalFields(id, { signingIdentity: OWN });
      expect((await getManagedExchange(id))?.exchangeFile.signing).toEqual({
        mode: "certificate",
        ...kept,
      });
    });
  });

  test("only the exchange page trusts a refused certificate, so no scheduled run replaces a pin", () => {
    // A run stores a pin only where none is on file (the refusal above), or
    // moves it by a verified succession; the one write that replaces a pin
    // with an unvouched certificate is the operator's trust, which only the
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
