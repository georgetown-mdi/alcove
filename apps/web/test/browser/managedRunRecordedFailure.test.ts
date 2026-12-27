/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  clearManagedExchanges,
  createManagedExchange,
  recordManagedExchangeLastRun,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";

import { SFTP_RECORD_FIELDS } from "../utils/sftpNoShow";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { holdRunLockElsewhere } from "./runLockReadings";

import type { ManagedExchangeFailureKind } from "@psi/managed/managedExchangeRecord";

// A scheduled run's failure is read back from the stored record at the next
// visit, where no live error is left to say what the operator has to do.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// A run started on the page stays in progress for the rest of its test.
vi.mock("@psi/managed/managedRunDriver", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runManagedExchangeInBrowser: () => new Promise(() => {}),
}));

const app = createAppMount();

/** A folder the page accepts as the working folder, so Run exchange is live
 * without a picker gesture. */
async function workingFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return await root.getDirectoryHandle("managed-folder", { create: true });
}

async function visitAfter(
  failureKind: ManagedExchangeFailureKind,
): Promise<string> {
  const created = await createManagedExchange({
    label: "Riverbend quarterly",
    ...SFTP_RECORD_FIELDS,
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    workingDirectoryHandle: await workingFolder(),
  });
  await recordManagedExchangeLastRun(
    created.id,
    { at: "2026-07-14T09:00:00.000Z", outcome: "failed", failureKind },
    0,
  );
  app.render(createElement(ManagedRunSurface, { id: created.id }));
  await expect
    .element(page.getByRole("button", { name: "Run exchange" }))
    .toBeInTheDocument();
  return created.id;
}

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
});

describe("the page of an exchange whose scheduled run failed over its SFTP folder", () => {
  test.each([
    [
      "shared-name",
      "You need to settle something with your partner",
      "ask your partner to change peer_id in their alcove.yaml",
    ],
    [
      "message-write-unconfirmed",
      "You need to do something before the next run",
      "Remove this exchange's files from the exchange folder on the server",
    ],
    [
      "sftp-connections-refused",
      "The run could not be completed",
      "Wait a few minutes, then try again.",
    ],
    [
      "other-run-files",
      "The run could not be completed",
      "Files from another run were in the exchange folder on the server",
    ],
    [
      "partner-data-unusable",
      "Your partner's data could not be used",
      "Do not run this exchange again until you and your partner have found the cause",
    ],
  ] as const)("shows the %s step", async (failureKind, title, step) => {
    await visitAfter(failureKind);
    await expect
      .element(page.getByText(title, { exact: true }))
      .toBeInTheDocument();
    await expect.element(page.getByText(step)).toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      "temporary connection problem",
    );
  });

  test.each(["shared-name", "message-write-unconfirmed"] as const)(
    "takes the %s alert down while a run is in progress",
    async (failureKind) => {
      await visitAfter(failureKind);
      await expect.element(page.getByText(/^You need to/)).toBeInTheDocument();
      const runButton = page.getByRole("button", { name: "Run exchange" });
      await expect.element(runButton).toBeEnabled();
      await runButton.click();
      await expect
        .element(page.getByText(/^Connecting to your partner/))
        .toBeInTheDocument();
      expect(app.container.textContent).not.toContain("You need to");
    },
  );

  test("takes the alert down while a run elsewhere holds the exchange", async () => {
    const id = await visitAfter("message-write-unconfirmed");
    const alert = page.getByText(/^You need to/);
    await expect.element(alert).toBeInTheDocument();
    const release = await holdRunLockElsewhere(id);
    try {
      await expect.element(alert).not.toBeInTheDocument();
    } finally {
      release();
    }
    await expect.element(alert).toBeInTheDocument();
  });

  test("shows no alert for a failed connection", async () => {
    await visitAfter("transport");
    expect(app.container.textContent).not.toContain("You need to");
  });
});
