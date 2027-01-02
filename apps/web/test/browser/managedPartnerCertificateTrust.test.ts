/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { divergentPartnerCertificateMessage } from "@alcove/exchange/signingChecks";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  recordManagedExchangeLastRun,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { REFUSED_PARTNER_CERTIFICATE_CHANGED_TITLE } from "@psi/managed/managedFailureCopy";
import { SigningChangeAlert } from "@recurring/PartnerReinvite";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectConsole } from "./expectedConsole";

import type { ManagedExchangeLastRun } from "@psi/managed/managedExchangeRecord";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

// A saved exchange whose run refused a partner certificate other than the pin
// shows both fingerprints and one control bound to the presented one; using
// it replaces the pin, and the operator runs the exchange again. A scheduled
// run's refusal is read back from the record at the next visit.

const PINNED = `${"P".repeat(42)}A`;
const PRESENTED = `${"Q".repeat(42)}A`;
const OWN = `${"S".repeat(42)}A`;

const divergence = vi.hoisted(() => ({
  errors: new WeakSet<object>(),
  /** Whether the stubbed run stores its refusal, as the real run does after
   * its lock releases, before it rejects. */
  storesRefusal: true,
}));

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// The library attaches the two fingerprints to the refusal it raises at the
// terms exchange; the stubbed run's refusal is marked here instead.
vi.mock("@alcove/exchange/signingChecks", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    divergentPartnerCertificate: (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      divergence.errors.has(error)
        ? { pinned: `${"P".repeat(42)}A`, presented: `${"Q".repeat(42)}A` }
        : undefined,
  };
});

// The run is stubbed to the divergent refusal: nothing dials a partner.
vi.mock("@psi/managed/managedRunDriver", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { ReceiptVerificationError } = await import("@alcove/errors/errors");
  const {
    divergentPartnerCertificateMessage:
      libraryDivergentPartnerCertificateMessage,
  } = await import("@alcove/exchange/signingChecks");
  const store = await import("@psi/managed/managedExchangeStore");
  return {
    ...actual,
    runManagedExchangeInBrowser: async (config: { record: { id: string } }) => {
      if (divergence.storesRefusal)
        await store.recordManagedExchangeLastRun(
          config.record.id,
          {
            at: "2026-07-14T09:00:00.000Z",
            outcome: "failed",
            failureKind: "refused-partner-certificate",
            partnerCertificate: {
              pinned: `${"P".repeat(42)}A`,
              presented: `${"Q".repeat(42)}A`,
            },
          },
          0,
        );
      const error = new ReceiptVerificationError(
        libraryDivergentPartnerCertificateMessage({
          pinned: `${"P".repeat(42)}A`,
          presented: `${"Q".repeat(42)}A`,
        }),
      );
      divergence.errors.add(error);
      throw error;
    },
  };
});

function newExchange(
  overrides: Partial<NewManagedExchange> = {},
): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
      signing: { mode: "certificate", partnerFingerprint: PINNED },
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    signingIdentity: { kind: "browser", fingerprint: OWN },
    ...overrides,
  };
}

/** A folder the run surface accepts as this exchange's working folder, so the
 * run button is live without a picker gesture the runner cannot make. */
async function workingFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return await root.getDirectoryHandle("managed-folder", { create: true });
}

const app = createAppMount();

const trustButton = () =>
  page.getByRole("button", { name: "Trust presented fingerprint" });

async function storedPin(id: string): Promise<string | undefined> {
  return (await getManagedExchange(id))?.exchangeFile.signing
    ?.partnerFingerprint;
}

beforeEach(async () => {
  divergence.storesRefusal = true;
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
});

describe("a run that refused a partner certificate other than the pin", () => {
  test("shows both fingerprints and a trust control, which replaces the pin and says to run again", async () => {
    expectConsole(
      "error",
      `ReceiptVerificationError: ${divergentPartnerCertificateMessage({
        pinned: PINNED,
        presented: PRESENTED,
      })}`,
    );
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));
    const runButton = page.getByRole("button", { name: "Run exchange" });
    await expect.element(runButton).toBeEnabled();
    await runButton.click();

    await expect
      .element(
        page
          .getByLabelText("You need to settle something with your partner")
          .getByText(
            "Your partner presented a signing certificate other than the one",
          ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page
          .getByRole("definition")
          .getByRole("code")
          .filter({ hasText: PINNED }),
      )
      .toBeInTheDocument();
    await expect.element(page.getByText(PRESENTED)).toBeInTheDocument();
    // The closed settings hold one, which has no role while they are closed.
    expect(
      page.getByRole("button", { name: "Create a fresh invitation" }).query(),
    ).toBeNull();

    await trustButton().click();

    await expect
      .element(
        page.getByText(
          "You trusted the presented fingerprint, and this exchange now " +
            "holds it for your partner. Run this exchange again.",
        ),
      )
      .toBeInTheDocument();
    await expect.element(trustButton()).not.toBeInTheDocument();
    expect(await storedPin(created.id)).toBe(PRESENTED);
  });

  test("offers no trust control while the refusal is not stored, and changes no pin", async () => {
    divergence.storesRefusal = false;
    expectConsole(
      "error",
      `ReceiptVerificationError: ${divergentPartnerCertificateMessage({
        pinned: PINNED,
        presented: PRESENTED,
      })}`,
    );
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));
    const runButton = page.getByRole("button", { name: "Run exchange" });
    await expect.element(runButton).toBeEnabled();
    await runButton.click();

    await expect
      .element(
        page
          .getByLabelText("You need to settle something with your partner")
          .getByText(
            "Your partner presented a signing certificate other than the one",
          ),
      )
      .toBeInTheDocument();
    await flushPendingUpdates();
    await expect.element(trustButton()).not.toBeInTheDocument();
    expect(await storedPin(created.id)).toBe(PINNED);
  });

  test("a scheduled run's refusal is shown at the next visit with its trust control", async () => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-14T09:00:00.000Z",
      outcome: "failed",
      failureKind: "refused-partner-certificate",
      partnerCertificate: { pinned: PINNED, presented: PRESENTED },
    };
    const created = await createManagedExchange(newExchange());
    await recordManagedExchangeLastRun(created.id, lastRun, Date.now());
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect.element(trustButton()).toBeInTheDocument();
    await expect.element(page.getByText(PRESENTED)).toBeInTheDocument();
    expect(await storedPin(created.id)).toBe(PINNED);

    await trustButton().click();

    await expect.element(trustButton()).not.toBeInTheDocument();
    expect(await storedPin(created.id)).toBe(PRESENTED);
  });

  test("a refusal replaced in the store after render writes no pin and shows the refusal now on file", async () => {
    const replaced = `${"T".repeat(42)}A`;
    const created = await createManagedExchange(newExchange());
    await recordManagedExchangeLastRun(
      created.id,
      {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind: "refused-partner-certificate",
        partnerCertificate: { pinned: PINNED, presented: PRESENTED },
      },
      Date.now(),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));
    await expect.element(page.getByText(PRESENTED)).toBeInTheDocument();

    await recordManagedExchangeLastRun(
      created.id,
      {
        at: "2026-07-14T10:00:00.000Z",
        outcome: "failed",
        failureKind: "refused-partner-certificate",
        partnerCertificate: { pinned: PINNED, presented: replaced },
      },
      Date.now(),
    );
    await trustButton().click();

    await expect
      .element(
        page.getByText(REFUSED_PARTNER_CERTIFICATE_CHANGED_TITLE).first(),
      )
      .toBeInTheDocument();
    await expect.element(page.getByText(replaced)).toBeInTheDocument();
    expect(app.container.textContent).not.toContain(PRESENTED);
    expect(await storedPin(created.id)).toBe(PINNED);
    await expect.element(trustButton()).toBeInTheDocument();
  });
});

describe("the confirmation of a signing change an invitation names", () => {
  test("shows both fingerprints and the replacement control", async () => {
    const onConfirm = vi.fn();
    app.render(
      createElement(SigningChangeAlert, {
        pending: { held: PINNED, stated: PRESENTED, encoded: "invitation" },
        busy: false,
        confirmBlocked: false,
        onConfirm,
        onCancel: () => undefined,
      }),
    );

    await expect.element(page.getByText(PINNED)).toBeInTheDocument();
    await expect.element(page.getByText(PRESENTED)).toBeInTheDocument();
    await page
      .getByRole("button", {
        name: "Replace fingerprint and use this invitation",
      })
      .click();
    expect(onConfirm).toHaveBeenCalledWith({
      held: PINNED,
      stated: PRESENTED,
      encoded: "invitation",
    });
  });
});
