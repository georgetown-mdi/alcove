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
  getManagedExchange,
  putManagedExchange,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import { ManagedExchangeHeldError } from "@psi/managed/managedExchangeRun";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { SavedExchanges } from "@recurring/SavedExchanges";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { managedExchangeLockName } from "@psi/managed/managedExchangeLock";
import { runManagedExchangeInBrowser } from "@psi/managed/managedRunDriver";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { HELD_RECORD_CASES, heldRecordFields } from "../utils/heldRecords";
import { SFTP_RECORD_FIELDS } from "../utils/sftpNoShow";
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
        page
          .getByLabelText(HOLD_TITLE)
          .getByText("Line 1 of TURN server urls under Connection settings", {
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

describe("a page open while the saved exchange becomes held", () => {
  test.each(HELD_RECORD_CASES)(
    "Run shows the hold and starts nothing: $kind",
    async ({ fields, names }) => {
      const folder = await workingFolder();
      const opened = {
        ...managedRecordFixture(),
        workingDirectoryHandle: folder,
      };
      await putManagedExchange(opened);
      app.render(createElement(ManagedRunSurface, { id: opened.id }));
      const button = page.getByRole("button", { name: "Run exchange" });
      await expect.element(button).toBeEnabled();

      const held = {
        ...managedRecordFixture(fields),
        id: opened.id,
        workingDirectoryHandle: folder,
      };
      await putManagedExchange(held);
      const locks = vi.spyOn(navigator.locks, "request");
      try {
        // Pressed with no change of focus, which would show the hold first.
        (button.element() as HTMLButtonElement).click();
        await expect
          .element(page.getByText("Runs are held until", { exact: false }))
          .toBeInTheDocument();
        expect(app.container.textContent).toContain(names.page);
        await expect.element(button).toBeDisabled();
        await flushPendingUpdates();
        expect(locks.mock.calls.map(([name]) => name)).not.toContain(
          managedExchangeLockName(opened.id),
        );
      } finally {
        locks.mockRestore();
      }
      const stored = await getManagedExchange(opened.id);
      expect(stored?.lastRun).toBeUndefined();
      expect(stored?.standingCondition).toEqual({ kind: "none" });
      expect(stored?.sharedSecret).toBe(held.sharedSecret);
    },
  );
});

describe("a run that finds the hold once it has the lock", () => {
  test("from the page, shows the hold and no failure", async () => {
    const folder = await workingFolder();
    const opened = {
      ...managedRecordFixture(),
      workingDirectoryHandle: folder,
    };
    await putManagedExchange(opened);
    app.render(createElement(ManagedRunSurface, { id: opened.id }));
    const button = page.getByRole("button", { name: "Run exchange" });
    await expect.element(button).toBeEnabled();

    const request = navigator.locks.request.bind(navigator.locks) as (
      ...args: Array<unknown>
    ) => Promise<unknown>;
    const locks = vi.spyOn(navigator.locks, "request");
    locks.mockImplementation(async (...args: Array<unknown>) => {
      await putManagedExchange({
        ...opened,
        ...heldRecordFields("a url in its own relay"),
      });
      return await request(...args);
    });
    try {
      await button.click();
      await expect.element(page.getByText(HOLD_TITLE)).toBeInTheDocument();
      await expect.element(button).toBeDisabled();
      await flushPendingUpdates();
      expect(locks).toHaveBeenCalled();
    } finally {
      locks.mockRestore();
    }
    expect(app.container.textContent).not.toContain("stored copy");
    expect((await getManagedExchange(opened.id))?.lastRun).toBeUndefined();
  });

  test.each(HELD_RECORD_CASES)(
    "called directly, records no outcome: $kind",
    async ({ fields }) => {
      const folder = await workingFolder();
      const held = {
        ...managedRecordFixture(fields),
        workingDirectoryHandle: folder,
      };
      await putManagedExchange(held);

      await expect(
        runManagedExchangeInBrowser({
          record: runnableManagedExchangeOrRefuse(held),
          source: { kind: "folder", directory: folder, attendance: "attended" },
          signal: new AbortController().signal,
          urls: { create: () => "blob:unused", revoke: () => undefined },
        }),
      ).rejects.toBeInstanceOf(ManagedExchangeHeldError);

      const stored = await getManagedExchange(held.id);
      expect(stored?.lastRun).toBeUndefined();
      expect(stored?.recentRuns).toBeUndefined();
      expect(stored?.standingCondition).toEqual({ kind: "none" });
    },
  );
});

describe("a saved exchange no backup can be made of", () => {
  test("shows no private key a setting's name holds", async () => {
    const keyBlock =
      "-----BEGIN PRIVATE KEY-----\nnot-shown\n-----END PRIVATE KEY-----";
    const { exchangeFile, sftpRelayUrl } = SFTP_RECORD_FIELDS;
    const { connection } = exchangeFile;
    if (connection.channel !== "sftp") throw new Error("the fixture is sftp");
    const refused = managedRecordFixture({
      sftpRelayUrl,
      exchangeFile: {
        ...exchangeFile,
        connection: {
          ...connection,
          providerOptions: { [keyBlock]: { "password:x": null } },
        },
      },
    });
    await putManagedExchange(refused);
    app.render(createElement(ManagedRunSurface, { id: refused.id }));

    await expect
      .element(page.getByText("No backup can be made"))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("not-shown");
    expect(app.container.textContent).toContain(
      "Set up this exchange again with your partner",
    );
  });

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
