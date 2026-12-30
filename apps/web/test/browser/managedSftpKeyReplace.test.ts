/// <reference types="@vitest/browser-playwright/context" />

import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  clearManagedExchanges,
  listManagedExchanges,
  openManagedExchangeDatabase,
} from "@psi/managed/managedExchangeStore";
import {
  createManagedSftpExchange,
  managedSftpAuthorizedKeysLine,
} from "@psi/managed/managedSftpClientKey";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { REPLACE_SFTP_SIGN_IN_KEY_STEP } from "@psi/managed/managedFailureCopy";
import { SavedExchanges } from "@recurring/SavedExchanges";

import { SFTP_RECORD_FIELDS } from "../utils/sftpNoShow";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { captureDownloads } from "./captureDownloads";

/** The step for a sign-in key this browser cannot use, followed on the pages
 * themselves under the real router and store: the run that meets the key, the
 * backup, the removal, the import, and the imported exchange's page. */

const LABEL = "Riverbend quarterly";
const UNUSABLE = "This browser could not sign with this exchange's";

/** The stop on screen, not the region that speaks it. */
function unusableShown() {
  return page
    .getByLabelText("You need to do something before the next run")
    .getByText(UNUSABLE);
}

const app = createAppMount();

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
});

/** A working folder holding an input file the exchange can run on. */
async function workingFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle("key-replace", { create: true });
  const file = await folder.getFileHandle("input.csv", { create: true });
  const writable = await file.createWritable();
  await writable.write(
    "ssn,ssn4,first_name,last_name,date_of_birth,phone,email,zip,state," +
      "county,street_number\n" +
      "234-56-7891,7891,Ada,Lovelace,12/10/1915,3125550142," +
      "ada@example.org,20001,DC,District of Columbia,1600\n",
  );
  await writable.close();
  return folder;
}

/** Put a value that is not a key pair in place of the key stored under `id`. */
async function spoilKey(id: string): Promise<void> {
  const db = await openManagedExchangeDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(
        MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
        "readwrite",
      );
      transaction
        .objectStore(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME)
        .put({ privateKey: "spoiled", publicKey: "spoiled" }, id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/** The list and an exchange's own page, opened at `path`. */
function renderAt(path: string): void {
  const root = createRootRoute();
  const exchange = createRoute({
    getParentRoute: () => root,
    path: "/saved/$id",
    component: () =>
      createElement(ManagedRunSurface, { id: exchange.useParams().id }),
  });
  const list = createRoute({
    getParentRoute: () => root,
    path: "/saved",
    component: SavedExchanges,
  });
  app.render(
    createElement(RouterProvider, {
      router: createRouter({
        routeTree: root.addChildren([exchange, list]),
        history: createMemoryHistory({ initialEntries: [path] }),
      }) as never,
    }),
  );
}

test("a backup, a removal and an import give the exchange a new key and clear the alert", async () => {
  const { record, authorizedKeysLine } = await createManagedSftpExchange({
    label: LABEL,
    ...SFTP_RECORD_FIELDS,
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    workingDirectoryHandle: await workingFolder(),
  });
  await spoilKey(record.id);
  renderAt(`/saved/${record.id}`);
  await userEvent.click(page.getByRole("button", { name: "Run exchange" }));
  await expect.element(unusableShown()).toBeInTheDocument();
  app.unmount();

  renderAt(`/saved/${record.id}`);
  await expect.element(unusableShown()).toBeInTheDocument();
  await expect
    .poll(
      () =>
        page
          .getByText(REPLACE_SFTP_SIGN_IN_KEY_STEP, { exact: false })
          .elements().length,
    )
    .toBeGreaterThanOrEqual(2);

  const downloads = captureDownloads();
  try {
    await userEvent.click(
      page.getByRole("button", { name: "Download a backup" }),
    );
    await expect.poll(() => downloads.captured.length).toBe(1);
    await downloads.settled();
  } finally {
    downloads.restore();
  }
  const [backup] = downloads.captured;

  await userEvent.click(page.getByRole("button", { name: /^Remove/ }));
  await userEvent.click(
    page.getByRole("dialog").getByRole("button", { name: "Remove" }),
  );
  await expect
    .element(page.getByRole("button", { name: "Import a file" }))
    .toBeInTheDocument();
  expect(await listManagedExchanges()).toHaveLength(0);

  await userEvent.upload(
    page.elementLocator(
      document.querySelector('input[type="file"][multiple]') as HTMLElement,
    ),
    new File([backup.text], backup.fileName),
  );
  await expect.poll(async () => (await listManagedExchanges()).length).toBe(1);
  const [imported] = await listManagedExchanges();
  expect(imported.id).not.toBe(record.id);
  expect(imported.workingDirectoryHandle).toBeUndefined();
  app.unmount();

  renderAt("/saved");
  await expect
    .element(page.getByText("No run since you imported it"))
    .toBeInTheDocument();
  app.unmount();

  renderAt(`/saved/${imported.id}`);
  await expect.element(page.getByText(/^ecdsa-sha2-nistp256 /)).toBeVisible();
  const line = await managedSftpAuthorizedKeysLine(imported.id);
  expect(line).not.toBe(authorizedKeysLine);
  await expect.element(page.getByText(line!)).toBeInTheDocument();
  expect(page.getByText(UNUSABLE).query()).toBeNull();
  expect(
    page.getByText(REPLACE_SFTP_SIGN_IN_KEY_STEP, { exact: false }).query(),
  ).toBeNull();
  await expect
    .element(page.getByRole("listitem").filter({ hasText: "make a new one" }))
    .toBeInTheDocument();
});
