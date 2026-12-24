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

import type { ManagedExchangeFailureKind } from "@psi/managed/managedExchangeRecord";

// A scheduled run's failure is read back from the stored record at the next
// visit, where no live error is left to say what the operator has to do.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const app = createAppMount();

async function visitAfter(
  failureKind: ManagedExchangeFailureKind,
): Promise<void> {
  const created = await createManagedExchange({
    label: "Riverbend quarterly",
    ...SFTP_RECORD_FIELDS,
    side: "inviter",
    sharedSecret: generateSharedSecret(),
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
      "Re-run the exchange in a clean folder",
    ],
  ] as const)("shows the %s step", async (failureKind, title, step) => {
    await visitAfter(failureKind);
    await expect.element(page.getByText(title)).toBeInTheDocument();
    await expect.element(page.getByText(step)).toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      "temporary connection problem",
    );
  });

  test("shows no alert for a failed connection", async () => {
    await visitAfter("transport");
    expect(app.container.textContent).not.toContain("You need to");
  });
});
