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
  markManagedBackupIfCurrent,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { appendDisclosureRecordToStore } from "@psi/disclosureAccountingStore";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import { disclosureRecord } from "../utils/disclosureFixtures";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { captureDownloads } from "./captureDownloads";
import { expectConsole } from "./expectedConsole";

import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

// The run surface over an exchange's working folder: a browser that can grant a
// folder asks for one where the exchange holds none, rather than offering a file
// chooser, and a folder holding no input file stops the run before it connects,
// naming the file it looked for and the folder it looked in.

const dialed = vi.hoisted(() => ({ count: 0 }));

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () => {
  const mock = (await import("./moduleMocks")).rendezvousMock();
  const counted = () => {
    dialed.count += 1;
    return Promise.reject(new Error("no partner in this test"));
  };
  return { ...mock, dialAsAcceptor: counted, listenAsInviter: counted };
});

function newExchange(
  overrides: Partial<NewManagedExchange> = {},
): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...overrides,
  };
}

const FOLDER_NAMES: Array<string> = [];

async function opfsFolder(name: string): Promise<FileSystemDirectoryHandle> {
  FOLDER_NAMES.push(name);
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(name, { create: true });
}

const app = createAppMount();

beforeEach(async () => {
  dialed.count = 0;
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
  await clearManagedExchanges();
  const root = await navigator.storage.getDirectory();
  for (const name of FOLDER_NAMES.splice(0))
    await root.removeEntry(name, { recursive: true }).catch(() => undefined);
});

describe("an exchange holding no working folder", () => {
  test("asks for the folder and offers no run until it is chosen", async () => {
    vi.stubGlobal("showDirectoryPicker", () => Promise.resolve(undefined));
    const created = await createManagedExchange(newExchange());
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(
        page.getByRole("heading", {
          level: 2,
          name: "Choose this exchange's folder.",
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page
          .getByText("saves a backup there with the shared secret", {
            exact: false,
          })
          .first(),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Run exchange" }))
      .toBeDisabled();
    expect(page.getByText("Choose your input file.").query()).toBeNull();
  });

  test("runs from the folder once it is chosen", async () => {
    const folder = await opfsFolder("run-surface-chosen");
    vi.stubGlobal("showDirectoryPicker", () => Promise.resolve(folder));
    const created = await createManagedExchange(newExchange());
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await page.getByRole("button", { name: "Choose folder" }).first().click();

    await expect
      .element(page.getByRole("button", { name: "Run exchange" }))
      .toBeEnabled();
    expect(page.getByText("Choose this exchange's folder.").query()).toBeNull();
    const stored = await getManagedExchange(created.id);
    expect(await stored?.workingDirectoryHandle?.isSameEntry(folder)).toBe(
      true,
    );
  });
});

describe("a backup a scheduled run wrote into the working folder", () => {
  test("the backed-up line names the folder and the file", async () => {
    const folder = await opfsFolder("run-surface-backed-up");
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    const fileName =
      "alcove-backup-Riverbend-quarterly-2026-07-14T120000Z.json";
    expect(
      await markManagedBackupIfCurrent(
        created.id,
        created.sharedSecret ?? "",
        "2026-07-14T12:00:00.000Z",
        { savedAs: { kind: "folder", folderName: folder.name, fileName } },
      ),
    ).toBe("marked");

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(
        page.getByText(
          `written to the folder run-surface-backed-up as ${fileName}`,
          { exact: false },
        ),
      )
      .toBeInTheDocument();
  });

  test("one its accounting was too large for says so at the next visit, beside the backup and the accounting", async () => {
    const folder = await opfsFolder("run-surface-left-out");
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    const savedAs = {
      kind: "folder",
      folderName: folder.name,
      fileName: "alcove-backup-Riverbend-quarterly-2026-07-14T120000Z.json",
    } as const;
    await appendDisclosureRecordToStore(created.id, await disclosureRecord());
    await markManagedBackupIfCurrent(
      created.id,
      created.sharedSecret ?? "",
      "2026-07-14T12:00:00.000Z",
      { savedAs, accountingLeftOut: true },
    );

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(
        page.getByText(
          "The latest backup does not contain the accounting of disclosures",
          { exact: true },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "The latest backup does not contain the accounting of disclosures: the accounting is too large for a backup file. To keep a copy, export it as CSV.",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    expect(page.getByText("contains a copy", { exact: false }).query()).toBe(
      null,
    );
  });

  test("a folder whose name was not stored is named as the folder", async () => {
    const folder = await opfsFolder("run-surface-unnamed");
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    const fileName =
      "alcove-backup-Riverbend-quarterly-2026-07-14T120000Z.json";
    expect(
      await markManagedBackupIfCurrent(
        created.id,
        created.sharedSecret ?? "",
        "2026-07-14T12:00:00.000Z",
        { savedAs: { kind: "folder", fileName } },
      ),
    ).toBe("marked");

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(
        page.getByText(`written to the folder as ${fileName}`, {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });
});

describe("a backup the operator downloads", () => {
  test("the backed-up line names the downloaded file", async () => {
    const folder = await opfsFolder("run-surface-downloaded");
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    const downloads = captureDownloads();
    try {
      app.render(createElement(ManagedRunSurface, { id: created.id }));
      await page.getByRole("button", { name: "Download a backup" }).click();

      await expect
        .element(page.getByText("downloaded as", { exact: false }))
        .toBeInTheDocument();
      await downloads.settled();
      expect(downloads.captured).toHaveLength(1);
      expect(downloads.captured[0].fileName).toMatch(
        /^alcove-backup-Riverbend-quarterly-\d{4}-\d{2}-\d{2}T\d{6}Z\.json$/,
      );
      await expect
        .element(
          page.getByText(`downloaded as ${downloads.captured[0].fileName}`, {
            exact: false,
          }),
        )
        .toBeInTheDocument();
    } finally {
      downloads.restore();
    }
  });
});

describe("a working folder holding no input file", () => {
  test("stops the run before connecting, naming the file and the folder", async () => {
    expectConsole(
      "error",
      "ManagedInputError: managed exchange input could not be read at run start",
    );
    const folder = await opfsFolder("run-surface-empty");
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    const runButton = page.getByRole("button", { name: "Run exchange" });
    await expect.element(runButton).toBeEnabled();
    await runButton.click();

    // The stop on screen, not the region that speaks it.
    const stop = page.getByLabelText(
      "You need to do something before the next run",
    );
    await expect
      .element(
        stop.getByText(
          'the folder "run-surface-empty" has no file named input.csv',
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(stop.getByText("nothing left this device", { exact: false }))
      .toBeInTheDocument();
    expect(dialed.count).toBe(0);
    const stored = await getManagedExchange(created.id);
    expect(stored?.lastRun?.failureKind).toBe("input");
    expect(stored?.sharedSecret).toBe(created.sharedSecret);
  });
});
