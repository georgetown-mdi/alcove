/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getLogger } from "@alcove/untrusted-text/logger";

import {
  DISCLOSURE_ACCOUNTING_VERSION,
  appendToStoredDisclosureAccounting,
} from "@psi/disclosureAccounting";
import {
  MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
  MANAGED_EXCHANGE_LOCAL_STORE_NAME,
  MANAGED_EXCHANGE_RESULTS_STORE_NAME,
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME,
  ManagedExchangeNotStoredError,
  clearManagedExchanges,
  createManagedExchange,
  createManagedExchangeFromBackup,
  deleteManagedExchange,
  openManagedExchangeDatabase,
  recordManagedExchangeLastRun,
} from "@psi/managed/managedExchangeStore";
import {
  appendDisclosureRecordToStore,
  readDisclosureAccounting,
} from "@psi/disclosureAccountingStore";
import {
  dropMayHaveSentRun,
  noteMayHaveSentRun,
  noteUnfiledDisclosureRun,
  readUnfiledDisclosures,
} from "@psi/unfiledDisclosureStore";
import {
  getManagedLocalState,
  markManagedExchangeImported,
  recordManagedExchangeTermsProposal,
} from "@psi/managed/managedLocalState";
import {
  parkRunResults,
  readParkedResults,
  recordParkedResultsRefusal,
  recordResultsTooLarge,
  recordResultsWrittenToFolder,
  recordRunFilesNotWritten,
  recordRunReceipt,
} from "@psi/parkedResultsStore";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { rememberManagedSftpCredential } from "@psi/managed/managedSftpCredential";
import { unfiledExchangeFlagged } from "@psi/unfiledDisclosureFlag";

import { disclosureRecord, readEntry } from "../utils/disclosureFixtures";

import type { ExchangeRecord } from "@alcove/records/exchangeRecord";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

/**
 * A run whose exchange is removed before it stores what it made, against
 * Chromium's own IndexedDB: nothing may be left under the removed exchange's
 * id, whichever of the two transactions the engine takes first, and the write
 * may not reject, since a caller would state that as a store that failed.
 */

const RUN_AT = new Date().toISOString();

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

function newExchange(): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "sftp",
        server: { host: "sftp.example.org", path: "/x", username: "riverbend" },
      },
      linkageTerms,
    }),
    sftpRelayUrl: "wss://relay.example.org/sftp",
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  };
}

const PER_EXCHANGE_STORES = [
  MANAGED_EXCHANGE_STORE_NAME,
  MANAGED_EXCHANGE_LOCAL_STORE_NAME,
  MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
  MANAGED_EXCHANGE_RESULTS_STORE_NAME,
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME,
];

/** Every key at rest in the stores an exchange has entries in, by store. */
async function keysAtRest(): Promise<Record<string, Array<IDBValidKey>>> {
  const db = await openManagedExchangeDatabase();
  try {
    const transaction = db.transaction(PER_EXCHANGE_STORES, "readonly");
    return Object.fromEntries(
      await Promise.all(
        PER_EXCHANGE_STORES.map(
          (name) =>
            new Promise<[string, Array<IDBValidKey>]>((resolve, reject) => {
              const request = transaction.objectStore(name).getAllKeys();
              request.onsuccess = () => resolve([name, request.result]);
              request.onerror = () => reject(request.error);
            }),
        ),
      ),
    );
  } finally {
    db.close();
  }
}

const NOTHING_AT_REST = Object.fromEntries(
  PER_EXCHANGE_STORES.map((name) => [name, []]),
);

let disclosed: ExchangeRecord;

/** Each write a run makes under its exchange's id that creates the entry. */
const RUN_WRITES: ReadonlyArray<{
  name: string;
  write: (record: ManagedExchangeRecord) => Promise<unknown>;
}> = [
  {
    name: "the accounting entry",
    write: ({ id }) => appendDisclosureRecordToStore(id, disclosed),
  },
  {
    name: "the kept results",
    write: ({ id }) =>
      parkRunResults(id, {
        kind: "results",
        runAt: RUN_AT,
        fileName: "alcove-results.csv",
        csv: new Blob(["id\nA-19\n"], { type: "text/csv" }),
      }),
  },
  {
    name: "the note of results in the folder",
    write: ({ id }) =>
      recordResultsWrittenToFolder(id, {
        kind: "written",
        runAt: RUN_AT,
        fileName: "alcove-results.csv",
        directoryName: "Riverbend results",
        recordNotWritten: "write-failed",
        recordFiles: {
          record: { fileName: "alcove-record.json", content: "{}" },
          keys: { fileName: "alcove-record.keys.json", content: "{}" },
        },
      }),
  },
  {
    name: "the note of results the browser would not store",
    write: ({ id }) =>
      recordParkedResultsRefusal(id, {
        kind: "storage-refused",
        runAt: RUN_AT,
      }),
  },
  {
    name: "the note of results too large to keep",
    write: ({ id }) =>
      recordResultsTooLarge(id, {
        kind: "too-large",
        runAt: RUN_AT,
        resultBytes: 1,
      }),
  },
  {
    name: "the signed receipt",
    write: ({ id }) =>
      recordRunReceipt(id, {
        kind: "receipt",
        runAt: RUN_AT,
        receipt: {
          kind: "kept",
          fileName: "alcove-receipt.json",
          receipt: new Blob(["{}"], { type: "application/json" }),
        },
      }),
  },
  {
    name: "the note of files not written",
    write: ({ id }) =>
      recordRunFilesNotWritten(id, {
        kind: "record-not-written",
        runAt: RUN_AT,
        recordNotWritten: "write-failed",
      }),
  },
  {
    name: "the note of files not downloaded",
    write: ({ id }) =>
      recordRunFilesNotWritten(id, {
        kind: "files-not-downloaded",
        runAt: RUN_AT,
        files: ["result"],
      }),
  },
  {
    name: "the note of a disclosure not filed",
    write: ({ id }) => noteUnfiledDisclosureRun(id, disclosed, RUN_AT),
  },
  {
    name: "the note made before the run sends",
    write: ({ id }) => noteMayHaveSentRun(id, RUN_AT),
  },
  {
    name: "the kept terms proposal",
    write: ({ id }) =>
      recordManagedExchangeTermsProposal(id, {
        proposedAt: RUN_AT,
        partnerTerms: linkageTerms,
        delta: { otherTerms: [] },
      }),
  },
  {
    name: "the remembered SFTP sign-in",
    write: (record) =>
      rememberManagedSftpCredential(record, { password: "not-a-password" }),
  },
];

beforeEach(async () => {
  disclosed = await disclosureRecord();
  await clearManagedExchanges();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await clearManagedExchanges();
});

describe.each(RUN_WRITES)("$name", ({ write }) => {
  test("is stored for an exchange that exists", async () => {
    const record = await createManagedExchange(newExchange());
    const before = Object.values(await keysAtRest()).flat().length;

    await write(record);

    expect(Object.values(await keysAtRest()).flat()).toHaveLength(before + 1);
  });

  test("leaves nothing once the exchange is removed, and does not fail", async () => {
    const record = await createManagedExchange(newExchange());
    await deleteManagedExchange(record.id);

    await write(record);

    expect(await keysAtRest()).toEqual(NOTHING_AT_REST);
    expect(unfiledExchangeFlagged(record.id)).toBe(false);
  });

  test("leaves nothing where the removal is made beside it, in either order", async () => {
    for (const removalFirst of [true, false]) {
      const record = await createManagedExchange(newExchange());
      const acts = [
        () => deleteManagedExchange(record.id),
        () => write(record),
      ];
      if (!removalFirst) acts.reverse();

      await Promise.all(acts.map((act) => act()));

      expect(await keysAtRest()).toEqual(NOTHING_AT_REST);
      expect(unfiledExchangeFlagged(record.id)).toBe(false);
    }
  });
});

describe("a write that finds the exchange removed", () => {
  test("is told apart by the callers that state what was stored", async () => {
    const { id } = await createManagedExchange(newExchange());
    expect(await appendDisclosureRecordToStore(id, disclosed)).toBe("written");
    await deleteManagedExchange(id);

    expect(await appendDisclosureRecordToStore(id, disclosed)).toBe("removed");
    expect(await noteUnfiledDisclosureRun(id, disclosed, RUN_AT)).toBe(
      "removed",
    );
    await expect(
      recordManagedExchangeLastRun(
        id,
        { at: RUN_AT, outcome: "succeeded" },
        Date.parse(RUN_AT),
      ),
    ).rejects.toBeInstanceOf(ManagedExchangeNotStoredError);
    await dropMayHaveSentRun(id, RUN_AT);
    expect(await keysAtRest()).toEqual(NOTHING_AT_REST);
  });

  test("leaves another exchange's entries as they were", async () => {
    const removed = await createManagedExchange(newExchange());
    const kept = await createManagedExchange(newExchange());
    await appendDisclosureRecordToStore(kept.id, disclosed);
    await deleteManagedExchange(removed.id);

    await appendDisclosureRecordToStore(removed.id, disclosed);

    expect(await readDisclosureAccounting(kept.id)).toEqual({
      kind: "accounting",
      accounting: {
        version: DISCLOSURE_ACCOUNTING_VERSION,
        entries: [readEntry(disclosed)],
      },
    });
  });

  test("a stored record no build can read still counts as an exchange", async () => {
    const { id } = await createManagedExchange(newExchange());
    const db = await openManagedExchangeDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(
        MANAGED_EXCHANGE_STORE_NAME,
        "readwrite",
      );
      transaction
        .objectStore(MANAGED_EXCHANGE_STORE_NAME)
        .put({ id, damaged: true });
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
    db.close();

    await appendDisclosureRecordToStore(id, disclosed);
    await noteMayHaveSentRun(id, RUN_AT);
    await recordParkedResultsRefusal(id, {
      kind: "storage-refused",
      runAt: RUN_AT,
    });

    expect((await readDisclosureAccounting(id)).kind).toBe("accounting");
    expect((await readUnfiledDisclosures(id)).kind).toBe("unfiled");
    expect((await readParkedResults(id)).kind).toBe("parked");
  });
});

describe("a note the store refuses for an exchange removed meanwhile", () => {
  test("leaves no flag naming it", async () => {
    vi.spyOn(getLogger("unfiledDisclosureStore"), "error").mockImplementation(
      () => {},
    );
    const { id } = await createManagedExchange(newExchange());
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementationOnce(() => {
        throw new DOMException("the disk is full", "QuotaExceededError");
      });
    // The removal is made while the note's fallback is being written.
    let removal: Promise<void> | undefined;
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(function (this: Storage, key, value) {
        removal = deleteManagedExchange(id);
        setItem.mockRestore();
        this.setItem(key, value);
      });

    await noteUnfiledDisclosureRun(id, undefined, RUN_AT);
    await removal;

    expect(put).toHaveBeenCalled();
    expect(removal).toBeDefined();
    expect(unfiledExchangeFlagged(id)).toBe(false);
  });
});

describe("what a person imports", () => {
  test("a backup's accounting and import markers are stored with the exchange", async () => {
    const accounting = appendToStoredDisclosureAccounting(undefined, disclosed);

    const { id } = await createManagedExchangeFromBackup(
      newExchange(),
      accounting,
    );
    await markManagedExchangeImported(id, RUN_AT);

    expect(await readDisclosureAccounting(id)).toMatchObject({
      kind: "accounting",
      accounting: { entries: [readEntry(disclosed)] },
    });
    expect(await getManagedLocalState(id)).toMatchObject({
      backup: { backedUpAt: RUN_AT },
      imported: { importedAt: RUN_AT },
    });
  });
});
