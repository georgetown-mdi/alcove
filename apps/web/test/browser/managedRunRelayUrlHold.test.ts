/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  clearManagedExchanges,
  createManagedExchange,
  putManagedExchange,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { RELAY_URL_HOLD_TITLE } from "@recurring/managedConnectionSettingsModel";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import { createAppMount, flushPendingUpdates } from "./renderApp";

// A saved exchange whose own relay holds a url that is not valid, as a build
// before the comma split could store, loads with its runs held: the run
// surface says which line of which field to correct, and offers no run and no
// backup until the corrected list is saved.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

/** A folder the run surface accepts as this exchange's working folder, so the
 * run button is live without a picker gesture the runner cannot make. */
async function workingFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return await root.getDirectoryHandle("managed-folder", { create: true });
}

const app = createAppMount();

async function heldExchange(): Promise<string> {
  const created = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    workingDirectoryHandle: await workingFolder(),
  });
  await putManagedExchange({
    ...created,
    ownRelay: { turn: ["turns:relay.example.org:443,"], stun: [] },
  });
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

describe("a saved exchange holding a relay url that is not valid", () => {
  test("shows why its runs are held and offers no run and no backup", async () => {
    const id = await heldExchange();
    app.render(createElement(ManagedRunSurface, { id }));

    await expect
      .element(page.getByText(RELAY_URL_HOLD_TITLE))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("Line 1 of TURN server urls under Connection settings", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Run exchange" }))
      .toBeDisabled();
    expect(app.container.textContent).toContain(
      "Backing it up and exporting it for the command line wait for the same fix.",
    );
    expect(
      page.getByRole("button", { name: "Download a backup" }).elements(),
    ).toHaveLength(0);
  });

  test("offers a run once the corrected list is saved", async () => {
    const id = await heldExchange();
    await updateManagedExchangeLocalFields(id, {
      ownRelay: { turn: ["turns:relay.example.org:443"], stun: [] },
    });
    app.render(createElement(ManagedRunSurface, { id }));

    await expect
      .element(page.getByRole("button", { name: "Run exchange" }))
      .toBeEnabled();
    await expect
      .element(page.getByRole("button", { name: "Download a backup" }))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(RELAY_URL_HOLD_TITLE);
  });
});
