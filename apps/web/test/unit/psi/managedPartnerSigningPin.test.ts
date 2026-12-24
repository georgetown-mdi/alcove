import { join, relative } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  ManagedPartnerCertificateRefusalChangedError,
  ManagedReplacedFingerprintChangedError,
} from "@psi/managed/managedRecordPartnerCertificate";
import {
  createManagedExchange,
  getManagedExchange,
  persistManagedRunPartnerCertificateMove,
  persistManagedRunPartnerSigningPin,
  recordManagedExchangeLastRun,
  removeManagedExchangeReplacedFingerprint,
  trustManagedExchangePartnerCertificate,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import { composeManagedCronExportConfig } from "@psi/managed/managedCronExport";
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

  describe("the operator's removal of the replaced fingerprint", () => {
    const SUCCESSOR = `${"N".repeat(42)}A`;
    const REPLACED = { fingerprint: PARTNER, replacedOn: "2026-12-15" };

    async function movedExchange(): Promise<string> {
      const id = await unpinnedSigningExchange();
      await persistManagedRunPartnerSigningPin(id, PARTNER);
      await persistManagedRunPartnerCertificateMove(
        id,
        { predecessor: PARTNER, successor: SUCCESSOR },
        REPLACED.replacedOn,
      );
      return id;
    }

    test("removes it in one write, keeping the pin, the mode, and the signing identity", async () => {
      const id = await movedExchange();
      const writesBefore = fake.transactions.filter(
        ({ mode }) => mode === "readwrite",
      ).length;

      const removed = await removeManagedExchangeReplacedFingerprint(
        id,
        REPLACED,
      );

      expect(
        fake.transactions.filter(({ mode }) => mode === "readwrite").length,
      ).toBe(writesBefore + 1);
      const stored = await getManagedExchange(id);
      expect(stored).toEqual(removed);
      expect(stored?.exchangeFile.signing).toEqual({
        mode: "certificate",
        partnerFingerprint: SUCCESSOR,
      });
      expect(stored?.signingIdentity).toEqual({
        kind: "browser",
        fingerprint: OWN,
      });
    });

    test("the command-line export writes no replaced fingerprint after it", async () => {
      const id = await movedExchange();
      const exported = async (): Promise<string> => {
        const stored = await getManagedExchange(id);
        if (stored === undefined) throw new Error("the exchange is gone");
        return composeManagedCronExportConfig(stored).config.text;
      };
      expect(await exported()).toContain("partner_predecessor:");

      await removeManagedExchangeReplacedFingerprint(id, REPLACED);

      const text = await exported();
      expect(text).not.toContain("partner_predecessor");
      expect(text).not.toContain(PARTNER);
      expect(text).toContain(`partner_fingerprint: ${SUCCESSOR}`);
    });

    test("writes nothing where a run recorded a newer move after the page read it", async () => {
      const id = await movedExchange();
      const third = `${"T".repeat(42)}A`;
      await persistManagedRunPartnerCertificateMove(
        id,
        { predecessor: SUCCESSOR, successor: third },
        "2027-01-04",
      );
      const before = await getManagedExchange(id);

      const error = await removeManagedExchangeReplacedFingerprint(
        id,
        REPLACED,
      ).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ManagedReplacedFingerprintChangedError);
      expect((error as ManagedReplacedFingerprintChangedError).found).toEqual({
        fingerprint: SUCCESSOR,
        replacedOn: "2027-01-04",
      });
      expect(await getManagedExchange(id)).toEqual(before);
      expect(
        (await getManagedExchange(id))?.exchangeFile.signing
          ?.partnerPredecessor,
      ).toEqual({ fingerprint: SUCCESSOR, replacedOn: "2027-01-04" });
    });

    test("writes nothing where the same fingerprint was recorded on another date", async () => {
      const id = await movedExchange();
      const before = await getManagedExchange(id);

      const error = await removeManagedExchangeReplacedFingerprint(id, {
        fingerprint: PARTNER,
        replacedOn: "2026-12-14",
      }).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ManagedReplacedFingerprintChangedError);
      expect((error as ManagedReplacedFingerprintChangedError).found).toEqual({
        fingerprint: PARTNER,
        replacedOn: "2026-12-15",
      });
      expect(await getManagedExchange(id)).toEqual(before);
    });

    test("a second removal finds nothing to remove and writes nothing", async () => {
      const id = await movedExchange();
      await removeManagedExchangeReplacedFingerprint(id, REPLACED);
      const before = await getManagedExchange(id);

      const error = await removeManagedExchangeReplacedFingerprint(
        id,
        REPLACED,
      ).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ManagedReplacedFingerprintChangedError);
      expect(
        (error as ManagedReplacedFingerprintChangedError).found,
      ).toBeUndefined();
      expect(await getManagedExchange(id)).toEqual(before);
    });

    test("removes it where signing is off, keeping the pin in the mode-none block", async () => {
      const id = await movedExchange();
      await updateManagedExchangeLocalFields(id, { signingIdentity: null });

      await removeManagedExchangeReplacedFingerprint(id, REPLACED);

      expect((await getManagedExchange(id))?.exchangeFile.signing).toEqual({
        mode: "none",
        partnerFingerprint: SUCCESSOR,
      });
    });
  });

  /** How often `call` occurs in the file at `path` under `apps/web/src`. */
  function occurrencesIn(path: string, call: string): number {
    const src = fileURLToPath(new URL("../../../src", import.meta.url));
    return readFileSync(join(src, path), "utf8").split(call).length - 1;
  }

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
    // A run stores a pin only where none is on file (the refusal above), or
    // moves it by a verified succession; the one write that replaces a pin
    // with an unvouched certificate is the operator's trust, which only the
    // attended page's host command calls.
    expect(callersOf("trustManagedExchangePartnerCertificate(")).toEqual([
      "psi/managed/managedExchangeStore.ts",
      "recurring/useManagedRunSurface.ts",
    ]);
  });

  test("only the exchange page removes a replaced fingerprint, so no run does", () => {
    expect(callersOf("removeManagedExchangeReplacedFingerprint(")).toEqual([
      "psi/managed/managedExchangeStore.ts",
      "recurring/ManagedReplacedFingerprintRemoval.tsx",
    ]);
    // The store module also holds the run's persisters, so it may name the
    // removal only where it defines it.
    expect(
      occurrencesIn(
        "psi/managed/managedExchangeStore.ts",
        "removeManagedExchangeReplacedFingerprint(",
      ),
    ).toBe(1);
    expect(
      callersOf("applyManagedExchangeReplacedFingerprintRemoval("),
    ).toEqual([
      "psi/managed/managedExchangeStore.ts",
      "psi/managed/managedRecordPartnerCertificate.ts",
    ]);
    expect(
      occurrencesIn(
        "psi/managed/managedExchangeStore.ts",
        "applyManagedExchangeReplacedFingerprintRemoval(",
      ),
    ).toBe(1);
  });
});
