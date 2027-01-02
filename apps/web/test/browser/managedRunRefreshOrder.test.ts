/// <reference types="@vitest/browser-playwright/context" />
/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { announceScheduledRecordChange } from "@psi/managed/managedRecordChanges";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { openSections } from "./savedExchangeSections";

import type * as ManagedExchangeStore from "@psi/managed/managedExchangeStore";

// The exchange's page reads the store again at each announcement. Each read
// below has read the real store, and lands on the page only once released.

const held = vi.hoisted(() => ({
  holding: false,
  reads: [] as Array<() => void>,
}));

vi.mock("@psi/managed/managedExchangeStore", async () => {
  const actual = await vi.importActual<typeof ManagedExchangeStore>(
    "@psi/managed/managedExchangeStore",
  );
  return {
    ...actual,
    getManagedExchange: async (id: string) => {
      const read = await actual.getManagedExchange(id);
      if (held.holding)
        await new Promise<void>((resolve) => held.reads.push(resolve));
      return read;
    },
  };
});

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

const app = createAppMount();

beforeEach(async () => {
  held.holding = false;
  held.reads = [];
  await clearManagedExchanges();
});

afterEach(async () => {
  app.unmount();
  held.holding = false;
  await clearManagedExchanges();
});

/** The page of a saved exchange, with every further read of it held. */
async function openPage(): Promise<string> {
  const { id } = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  });
  app.render(createElement(ManagedRunSurface, { id }));
  await expect.element(heading("Riverbend quarterly")).toBeInTheDocument();
  held.holding = true;
  return id;
}

const heading = (name: string) => page.getByRole("heading", { name });

/** Announce a change, and wait until the page's read of it has read the store. */
async function startRead(): Promise<() => Promise<void>> {
  const index = held.reads.length;
  announceScheduledRecordChange();
  await vi.waitFor(() => expect(held.reads).toHaveLength(index + 1));
  return async () => {
    held.reads[index]();
    await flushPendingUpdates();
  };
}

describe("overlapping reads of the store on an open page", () => {
  test.each([
    ["the older lands first", [0, 1]],
    ["the newer lands first", [1, 0]],
  ])("leave the page on the newer one where %s", async (_order, landings) => {
    const id = await openPage();
    await updateManagedExchangeLocalFields(id, { label: "Older" });
    const older = await startRead();
    await updateManagedExchangeLocalFields(id, { label: "Newer" });
    const newer = await startRead();

    for (const index of landings) await [older, newer][index]();

    await expect.element(heading("Newer")).toBeInTheDocument();
  });

  test("do not undo an edit saved between a read's start and its landing", async () => {
    const id = await openPage();
    await openSections("Local settings");
    const landRead = await startRead();
    await page.getByRole("textbox", { name: "Label" }).fill("Saved here");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect.element(heading("Saved here")).toBeInTheDocument();

    await landRead();

    await expect.element(heading("Saved here")).toBeInTheDocument();
    held.holding = false;
    expect((await getManagedExchange(id))?.label).toBe("Saved here");
  });
});
