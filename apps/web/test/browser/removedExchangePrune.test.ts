/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createElement } from "react";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  MANAGED_EXCHANGE_DB_NAME,
  MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
  MANAGED_EXCHANGE_LOCAL_STORE_NAME,
  MANAGED_EXCHANGE_RESULTS_STORE_NAME,
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME,
  SIGNING_IDENTITY_STORE_NAME,
  clearManagedExchanges,
  createManagedExchange,
  openManagedExchangeDatabase,
  pruneRemovedExchangeEntries,
} from "@psi/managed/managedExchangeStore";
import {
  flagUnfiledExchange,
  unfiledExchangeFlagged,
} from "@psi/unfiledDisclosureFlag";
import { RemovedExchangePrune } from "@components/RemovedExchangePrune";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { storableSftpCredential } from "@psi/managed/managedSftpCredential";
import { unfiledDisclosureKey } from "@psi/unfiledDisclosure";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

/**
 * The app-start removal of entries whose exchange is gone, against Chromium's
 * own IndexedDB. An entry is written here by hand: no run stores one for a
 * removed exchange (removedExchangeWrites.test.ts), but earlier builds' runs
 * did.
 */

const SIBLING_STORES = [
  MANAGED_EXCHANGE_LOCAL_STORE_NAME,
  MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
  MANAGED_EXCHANGE_RESULTS_STORE_NAME,
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME,
];
const ALL_STORES = [
  MANAGED_EXCHANGE_STORE_NAME,
  ...SIBLING_STORES,
  SIGNING_IDENTITY_STORE_NAME,
];

const GONE = "11111111-1111-4111-8111-111111111111";
const FINGERPRINT = "a-signing-identity-of-no-exchange";

const app = createAppMount();

const newExchange = (): NewManagedExchange => ({
  label: "Riverbend quarterly",
  exchangeFile: composeManagedExchangeFile({
    connection: {
      channel: "sftp",
      server: { host: "sftp.example.org", path: "/x", username: "riverbend" },
    },
    linkageTerms: getDefaultLinkageTerms("County Health Dept"),
  }),
  sftpRelayUrl: "wss://relay.example.org/sftp",
  side: "inviter",
  sharedSecret: generateSharedSecret(),
});

async function inStores<T>(
  mode: IDBTransactionMode,
  body: (transaction: IDBTransaction) => Array<IDBRequest<T>>,
): Promise<Array<T>> {
  const db = await openManagedExchangeDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(ALL_STORES, mode);
      const requests = body(transaction);
      transaction.oncomplete = () =>
        resolve(requests.map(({ result }) => result));
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/** Every key at rest in the database, by store. */
async function keysAtRest(): Promise<Record<string, Array<IDBValidKey>>> {
  const keys = await inStores("readonly", (transaction) =>
    ALL_STORES.map((name) => transaction.objectStore(name).getAllKeys()),
  );
  return Object.fromEntries(ALL_STORES.map((name, at) => [name, keys[at]]));
}

/** An entry in every store an exchange has entries in, under `id`. */
const storeEntriesOf = (id: string) =>
  inStores("readwrite", (transaction) => [
    ...SIBLING_STORES.map((name) =>
      transaction.objectStore(name).put({ any: "value" }, id),
    ),
    transaction
      .objectStore(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME)
      .put({ any: "value" }, unfiledDisclosureKey(id)),
  ]);

const deleteSigningIdentityEntry = () =>
  inStores("readwrite", (transaction) => [
    transaction.objectStore(SIGNING_IDENTITY_STORE_NAME).delete(FINGERPRINT),
  ]);

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
  await deleteSigningIdentityEntry();
});

describe("at app start", () => {
  test("every entry of an exchange no longer stored is removed, and nothing else", async () => {
    const kept = await createManagedExchange(newExchange());
    // A stored record no build can read is still an exchange this browser holds.
    const unreadable = "22222222-2222-4222-8222-222222222222";
    await inStores("readwrite", (transaction) => [
      transaction
        .objectStore(MANAGED_EXCHANGE_STORE_NAME)
        .put({ id: unreadable, damaged: true }),
      transaction
        .objectStore(SIGNING_IDENTITY_STORE_NAME)
        .put({ any: "value" }, FINGERPRINT),
    ]);
    await storeEntriesOf(kept.id);
    await storeEntriesOf(unreadable);
    await flagUnfiledExchange(kept.id);
    const before = await keysAtRest();
    await storeEntriesOf(GONE);
    await flagUnfiledExchange(GONE);

    app.render(createElement(RemovedExchangePrune));

    await vi.waitFor(async () => {
      expect(await keysAtRest()).toEqual(before);
      expect(unfiledExchangeFlagged(GONE)).toBe(false);
    });
    expect(unfiledExchangeFlagged(kept.id)).toBe(true);
  });

  test("an entry under a key that names no exchange stays", async () => {
    const others: Array<IDBValidKey> = [
      7,
      [7, "unfiled"],
      [GONE],
      [GONE, "other"],
    ];
    await inStores("readwrite", (transaction) =>
      others.map((key) =>
        transaction
          .objectStore(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME)
          .put({ any: "value" }, key),
      ),
    );
    await storeEntriesOf(GONE);

    await pruneRemovedExchangeEntries();

    expect(
      (await keysAtRest())[MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME],
    ).toEqual(others);
  });

  test("a browser that has stored no exchange gets no database for it", async () => {
    vi.spyOn(indexedDB, "databases").mockResolvedValue([]);
    const open = vi.spyOn(indexedDB, "open");
    app.render(createElement(RemovedExchangePrune));
    await vi.waitFor(() => expect(indexedDB.databases).toHaveBeenCalled());
    await flushPendingUpdates();
    expect(open).not.toHaveBeenCalledWith(
      MANAGED_EXCHANGE_DB_NAME,
      expect.anything(),
    );
  });
});

describe("where the exchanges cannot be read", () => {
  test.each([
    {
      failure: "the read fails",
      fail: (
        store: IDBObjectStore,
        read: () => IDBRequest<Array<IDBValidKey>>,
      ) => {
        const request = read();
        store.transaction.abort();
        return request;
      },
    },
    {
      failure: "the read cannot be made",
      fail: () => {
        throw new DOMException("the store is damaged", "UnknownError");
      },
    },
  ])("nothing is removed where $failure", async ({ fail }) => {
    await storeEntriesOf(GONE);
    await flagUnfiledExchange(GONE);
    const before = await keysAtRest();
    const actual = IDBObjectStore.prototype.getAllKeys;
    const spy = vi
      .spyOn(IDBObjectStore.prototype, "getAllKeys")
      .mockImplementation(function (this: IDBObjectStore) {
        const read = () => actual.call(this);
        return this.name === MANAGED_EXCHANGE_STORE_NAME
          ? fail(this, read)
          : read();
      });

    await expect(pruneRemovedExchangeEntries()).rejects.toThrow();

    spy.mockRestore();
    expect(await keysAtRest()).toEqual(before);
    expect(unfiledExchangeFlagged(GONE)).toBe(true);
  });
});

test("an exchange another tab saves at that moment keeps what was saved with it", async () => {
  for (let round = 0; round < 12; round += 1) {
    const save = () =>
      createManagedExchange(
        newExchange(),
        undefined,
        storableSftpCredential({ password: "not-a-password" }),
      );
    const acts = [save, pruneRemovedExchangeEntries];
    if (round % 2 === 1) acts.reverse();
    await Promise.all(acts.map((act) => act()));
  }
  const atRest = await keysAtRest();
  expect(atRest[MANAGED_EXCHANGE_STORE_NAME]).toHaveLength(12);
  expect(atRest[MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME]).toEqual(
    atRest[MANAGED_EXCHANGE_STORE_NAME],
  );
});
