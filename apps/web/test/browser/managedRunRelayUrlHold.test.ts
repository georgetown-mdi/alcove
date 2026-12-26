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
import { SavedExchanges } from "@recurring/SavedExchanges";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import { HELD_RECORD_CASES } from "../utils/heldRecords";
import { managedRecordFixture } from "../utils/managedRecordFixture";

import { createAppMount, flushPendingUpdates } from "./renderApp";

// A saved exchange whose own relay holds a url that is not valid, as a build
// before the comma split could store, loads with its runs held: the run
// surface says which line of which field to correct, and offers no run until the
// corrected list is saved.

const HOLD_TITLE = "Runs are held until a relay url is fixed";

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
  test("shows why its runs are held and offers a backup but no run", async () => {
    const id = await heldExchange();
    app.render(createElement(ManagedRunSurface, { id }));

    await expect.element(page.getByText(HOLD_TITLE)).toBeInTheDocument();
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
      "Exporting it for the command line waits for the same fix.",
    );
    await expect
      .element(page.getByRole("button", { name: "Download a backup" }))
      .toBeInTheDocument();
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
    expect(app.container.textContent).not.toContain(HOLD_TITLE);
  });
});

describe("a saved exchange holding any setting no run can use", () => {
  test.each(HELD_RECORD_CASES)(
    "names it and its fix, and offers no run: $kind",
    async ({ fields, names, remedy }) => {
      const stored = {
        ...managedRecordFixture(fields),
        workingDirectoryHandle: await workingFolder(),
      };
      await putManagedExchange(stored);
      app.render(createElement(ManagedRunSurface, { id: stored.id }));

      await expect
        .element(page.getByText("Runs are held until", { exact: false }))
        .toBeInTheDocument();
      expect(app.container.textContent).toContain(names.page);
      expect(app.container.textContent).toContain(remedy);
      await expect
        .element(page.getByRole("button", { name: "Run exchange" }))
        .toBeDisabled();

      await flushPendingUpdates();
      app.unmount();
      app.render(createElement(SavedExchanges));
      await expect
        .element(
          page.getByText(`${names.row} cannot be used.`, { exact: false }),
        )
        .toBeInTheDocument();
    },
  );
});

describe("a saved exchange no backup can be made of", () => {
  test("says why in place of the download", async () => {
    const stored = managedRecordFixture();
    const { connection } = stored.exchangeFile;
    if (connection.channel !== "webrtc")
      throw new Error("the fixture is webrtc");
    const refused = {
      ...stored,
      exchangeFile: {
        ...stored.exchangeFile,
        connection: {
          ...connection,
          turn: [
            {
              url: "turn:relay.example.org:3478",
              username: "operator",
              credential: "not-shown",
            },
          ],
        },
      },
    };
    await putManagedExchange(refused);
    app.render(createElement(ManagedRunSurface, { id: refused.id }));

    await expect
      .element(page.getByText("No backup can be made"))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(
      "its settings hold what this app does not keep (connection.turn)",
    );
    expect(app.container.textContent).not.toContain("not-shown");
    expect(
      page.getByRole("button", { name: "Download a backup" }).elements(),
    ).toHaveLength(0);
  });
});
