/// <reference types="@vitest/browser-playwright/context" />

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { EXCHANGE_RECORD_VERSION } from "@alcove/records/exchangeRecord";
import { FormatMigrationError } from "@alcove/document-schema/formatMigration";
import { ZodError } from "zod";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getLogger } from "@alcove/untrusted-text/logger";

import {
  LATER_VERSION_RECORDS_CAUSE,
  UNREADABLE_RECORDS_CAUSE,
  recoveryRows,
  savedExchangesFailedCauses,
} from "@recurring/savedExchangesRecovery";
import {
  MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  listManagedExchanges,
  listManagedExchangesDiagnostic,
  openManagedExchangeDatabase,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import {
  MANAGED_EXCHANGE_MIGRATIONS,
  MANAGED_EXCHANGE_SCHEMA_VERSION,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import {
  UNFILED_DISCLOSURE_VERSION,
  unfiledDisclosureKey,
} from "@psi/unfiledDisclosure";
import {
  UNRECOGNIZED_IMPORT_REASON,
  importFailureReason,
} from "@recurring/managedImportFailure";
import {
  appendDisclosureRecordToStore,
  readDisclosureAccounting,
} from "@psi/disclosureAccountingStore";
import {
  encodeManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import {
  fileUnfiledDisclosures,
  noteUnfiledDisclosureRun,
  readUnfiledDisclosures,
} from "@psi/unfiledDisclosureStore";
import { DISCLOSURE_ACCOUNTING_VERSION } from "@psi/disclosureAccounting";
import { clearUnfiledExchangeFlag } from "@psi/unfiledDisclosureFlag";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { importManagedExchange } from "@psi/managed/managedExchangeImport";

import {
  UNMOVABLE_CAUSE,
  UNMOVABLE_FIELD,
  atPreviousVersion,
  nextVersionOf,
} from "../utils/storedFormatMigrations";
import { disclosureRecord, storedEntry } from "../utils/disclosureFixtures";

import type * as DisclosureAccountingModule from "@psi/disclosureAccounting";
import type * as ExchangeRecordModule from "@alcove/records/exchangeRecord";
import type * as ManagedExchangeRecordModule from "@psi/managed/managedExchangeRecord";
import type * as UnfiledDisclosureModule from "@psi/unfiledDisclosure";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

/**
 * Migration on read through the browser stores, against real IndexedDB: a
 * value an earlier version stored is read at the current version with the
 * stored bytes unchanged, is written at the current version by the store's
 * next write, and a failed migration refuses naming its cause with the stored
 * value unchanged.
 *
 * The record, the accounting envelope and the note have no step yet, and the
 * exchange record's own step refuses nothing these tests store, so each parser
 * the stores import is bound here to a one-step table of the test's own
 * (../utils/storedFormatMigrations.ts). The backup's table is its real one.
 */

vi.mock("@alcove/records/exchangeRecord", async (importOriginal) => {
  const actual = await importOriginal<typeof ExchangeRecordModule>();
  const { previousVersionMigrations } =
    await import("../utils/storedFormatMigrations");
  const table = previousVersionMigrations(
    "The exchange record",
    "version",
    actual.EXCHANGE_RECORD_VERSION,
  );
  return {
    ...actual,
    parseExchangeRecord: (raw: unknown) =>
      actual.parseExchangeRecord(raw, table),
  };
});

vi.mock("@psi/managed/managedExchangeRecord", async (importOriginal) => {
  const actual = await importOriginal<typeof ManagedExchangeRecordModule>();
  const { previousVersionMigrations } =
    await import("../utils/storedFormatMigrations");
  const table = previousVersionMigrations(
    "A saved exchange",
    "schemaVersion",
    actual.MANAGED_EXCHANGE_SCHEMA_VERSION,
    { field: "label", storedName: "name" },
  );
  return {
    ...actual,
    parseManagedExchangeRecord: (raw: unknown) =>
      actual.parseManagedExchangeRecord(raw, table),
  };
});

vi.mock("@psi/disclosureAccounting", async (importOriginal) => {
  const actual = await importOriginal<typeof DisclosureAccountingModule>();
  const { previousVersionMigrations } =
    await import("../utils/storedFormatMigrations");
  const table = previousVersionMigrations(
    "The accounting of disclosures",
    "version",
    actual.DISCLOSURE_ACCOUNTING_VERSION,
    { field: "entries", storedName: "records" },
  );
  return {
    ...actual,
    parseDisclosureAccounting: (raw: unknown) =>
      actual.parseDisclosureAccounting(raw, table),
    parseStoredDisclosureAccounting: (raw: unknown) =>
      actual.parseStoredDisclosureAccounting(raw, table),
    appendToStoredDisclosureAccounting: (current: unknown, record: unknown) =>
      actual.appendToStoredDisclosureAccounting(current, record, table),
    classifyRefusedDisclosureAccounting: (raw: unknown, refusal: unknown) =>
      actual.classifyRefusedDisclosureAccounting(raw, refusal, table),
  };
});

vi.mock("@psi/unfiledDisclosure", async (importOriginal) => {
  const actual = await importOriginal<typeof UnfiledDisclosureModule>();
  const { previousVersionMigrations } =
    await import("../utils/storedFormatMigrations");
  const table = previousVersionMigrations(
    "The note",
    "version",
    actual.UNFILED_DISCLOSURE_VERSION,
    { field: "entries", storedName: "runs" },
  );
  return {
    ...actual,
    parseStoredUnfiledDisclosures: (raw: unknown) =>
      actual.parseStoredUnfiledDisclosures(raw, table),
  };
});

const RECORD_RENAME = { field: "label", storedName: "name" };
const ACCOUNTING_RENAME = { field: "entries", storedName: "records" };
const NOTE_RENAME = { field: "entries", storedName: "runs" };
const NOTED_AT = "2026-07-01T09:00:01.000Z";

function newExchange(): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  };
}

/** The value at rest under `key` of `storeName`, past every validating read. */
async function rawStored(
  storeName: string,
  key: IDBValidKey,
): Promise<unknown> {
  const db = await openManagedExchangeDatabase();
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const request = db
        .transaction(storeName, "readonly")
        .objectStore(storeName)
        .get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

/** Put `value` into `storeName` past every write path, as an earlier build
 * left it. `key` is omitted for the record store, which keys on `id`. */
async function putRawStored(
  storeName: string,
  value: unknown,
  key?: IDBValidKey,
): Promise<void> {
  const db = await openManagedExchangeDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(storeName, "readwrite");
      const store = transaction.objectStore(storeName);
      if (key === undefined) store.put(value);
      else store.put(value, key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/** An exchange record as the record version before this build's stored it. */
async function earlierRecord(): Promise<Record<string, unknown>> {
  return { ...storedEntry(await disclosureRecord()) };
}

beforeEach(clearManagedExchanges);
afterEach(clearManagedExchanges);

describe("a managed record an earlier version stored", () => {
  test("is read at the current version, the stored value unchanged", async () => {
    const created = await createManagedExchange(newExchange());
    const earlier = atPreviousVersion(
      { ...created },
      "schemaVersion",
      RECORD_RENAME,
    );
    await putRawStored(MANAGED_EXCHANGE_STORE_NAME, earlier);

    expect(await getManagedExchange(created.id)).toEqual(created);
    expect(await listManagedExchanges()).toEqual([created]);
    expect(await rawStored(MANAGED_EXCHANGE_STORE_NAME, created.id)).toEqual(
      earlier,
    );
  });

  test("is written at the current version by the next store write", async () => {
    const created = await createManagedExchange(newExchange());
    await putRawStored(
      MANAGED_EXCHANGE_STORE_NAME,
      atPreviousVersion({ ...created }, "schemaVersion", RECORD_RENAME),
    );

    await updateManagedExchangeLocalFields(created.id, {
      label: "Riverbend 2027",
    });

    expect(await rawStored(MANAGED_EXCHANGE_STORE_NAME, created.id)).toEqual({
      ...created,
      schemaVersion: MANAGED_EXCHANGE_SCHEMA_VERSION,
      label: "Riverbend 2027",
    });
  });

  test("whose migration fails is refused naming the cause, the stored value unchanged", async () => {
    const created = await createManagedExchange(newExchange());
    const earlier = {
      ...atPreviousVersion({ ...created }, "schemaVersion", RECORD_RENAME),
      [UNMOVABLE_FIELD]: true,
    };
    await putRawStored(MANAGED_EXCHANGE_STORE_NAME, earlier);

    const read = getManagedExchange(created.id);
    await expect(read).rejects.toBeInstanceOf(FormatMigrationError);
    await expect(read).rejects.toThrow(UNMOVABLE_CAUSE);
    await expect(
      updateManagedExchangeLocalFields(created.id, { label: "Riverbend" }),
    ).rejects.toThrow(UNMOVABLE_CAUSE);
    expect(await rawStored(MANAGED_EXCHANGE_STORE_NAME, created.id)).toEqual(
      earlier,
    );
  });
});

describe("an accounting an earlier version stored", () => {
  test("is read at the current version, the stored value unchanged", async () => {
    const created = await createManagedExchange(newExchange());
    const entries = [await earlierRecord(), await disclosureRecord()];
    const earlier = atPreviousVersion(
      { version: DISCLOSURE_ACCOUNTING_VERSION, entries },
      "version",
      ACCOUNTING_RENAME,
    );
    await putRawStored(
      MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
      earlier,
      created.id,
    );

    const read = await readDisclosureAccounting(created.id);

    expect(read.kind).toBe("accounting");
    if (read.kind !== "accounting") return;
    expect(read.accounting.version).toBe(DISCLOSURE_ACCOUNTING_VERSION);
    expect(read.accounting.entries.map((entry) => entry.version)).toEqual([
      EXCHANGE_RECORD_VERSION,
      EXCHANGE_RECORD_VERSION,
    ]);
    expect(
      await rawStored(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME, created.id),
    ).toEqual(earlier);
  });

  test("is written at the current version by the next append, its entries as stored", async () => {
    const created = await createManagedExchange(newExchange());
    const entries = [await earlierRecord(), await disclosureRecord()];
    await putRawStored(
      MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
      atPreviousVersion(
        { version: DISCLOSURE_ACCOUNTING_VERSION, entries },
        "version",
        ACCOUNTING_RENAME,
      ),
      created.id,
    );
    const next = await disclosureRecord();

    await appendDisclosureRecordToStore(created.id, next);

    expect(
      await rawStored(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME, created.id),
    ).toEqual({
      version: DISCLOSURE_ACCOUNTING_VERSION,
      entries: [...entries, storedEntry(next)],
    });
  });

  test("whose migration fails is refused naming the cause, the stored value unchanged", async () => {
    const created = await createManagedExchange(newExchange());
    const entry = await disclosureRecord();
    const earlier = {
      ...atPreviousVersion(
        { version: DISCLOSURE_ACCOUNTING_VERSION, entries: [entry] },
        "version",
        ACCOUNTING_RENAME,
      ),
      [UNMOVABLE_FIELD]: true,
    };
    await putRawStored(
      MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
      earlier,
      created.id,
    );

    const read = await readDisclosureAccounting(created.id);

    expect(read).toEqual({
      kind: "unreadable",
      stored: undefined,
      migrationFailure: expect.any(FormatMigrationError),
    });
    const message =
      read.kind === "unreadable" ? (read.migrationFailure?.message ?? "") : "";
    expect(message).toContain("The accounting of disclosures is format");
    expect(message).toContain(UNMOVABLE_CAUSE);
    for (const value of [created.id, entry.bindingNonce, entry.createdAt])
      expect(message).not.toContain(value);
    await expect(
      appendDisclosureRecordToStore(created.id, await disclosureRecord()),
    ).rejects.toThrow(UNMOVABLE_CAUSE);
    expect(
      await rawStored(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME, created.id),
    ).toEqual(earlier);
  });

  test("holding an entry whose migration fails offers its entries for export", async () => {
    const created = await createManagedExchange(newExchange());
    const earlier = await earlierRecord();
    const unmovable = { ...earlier, [UNMOVABLE_FIELD]: true };
    const stored = {
      version: DISCLOSURE_ACCOUNTING_VERSION,
      entries: [unmovable],
    };
    await putRawStored(
      MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
      stored,
      created.id,
    );

    const read = await readDisclosureAccounting(created.id);

    expect(read).toEqual({
      kind: "unreadable",
      stored,
      migrationFailure: expect.any(FormatMigrationError),
    });
    const message =
      read.kind === "unreadable" ? (read.migrationFailure?.message ?? "") : "";
    expect(message).toContain("The exchange record is format");
    expect(message).toContain(UNMOVABLE_CAUSE);
    expect(message).not.toContain(String(earlier["bindingNonce"]));
    await expect(
      appendDisclosureRecordToStore(created.id, await disclosureRecord()),
    ).rejects.toThrow(UNMOVABLE_CAUSE);
    expect(
      await rawStored(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME, created.id),
    ).toEqual(stored);
  });
});

describe("a note of unfiled runs an earlier version stored", () => {
  test("is read at the current version, the stored value unchanged", async () => {
    const created = await createManagedExchange(newExchange());
    const retained = await earlierRecord();
    const earlier = atPreviousVersion(
      {
        version: UNFILED_DISCLOSURE_VERSION,
        entries: [{ at: NOTED_AT, record: retained }],
      },
      "version",
      NOTE_RENAME,
    );
    const key = unfiledDisclosureKey(created.id);
    await putRawStored(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME, earlier, key);

    const read = await readUnfiledDisclosures(created.id);

    expect(read.kind).toBe("unfiled");
    if (read.kind !== "unfiled") return;
    expect(read.disclosures.map((run) => run.record?.version)).toEqual([
      EXCHANGE_RECORD_VERSION,
    ]);
    expect(
      await rawStored(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME, key),
    ).toEqual(earlier);
  });

  test("is written at the current version by the next note, its runs as stored", async () => {
    const created = await createManagedExchange(newExchange());
    const noted = { at: NOTED_AT, record: await earlierRecord() };
    const key = unfiledDisclosureKey(created.id);
    await putRawStored(
      MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
      atPreviousVersion(
        { version: UNFILED_DISCLOSURE_VERSION, entries: [noted] },
        "version",
        NOTE_RENAME,
      ),
      key,
    );
    const next = await disclosureRecord();

    expect(await noteUnfiledDisclosureRun(created.id, next, NOTED_AT)).toBe(
      "noted",
    );

    expect(
      await rawStored(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME, key),
    ).toEqual({
      version: UNFILED_DISCLOSURE_VERSION,
      entries: [noted, { at: NOTED_AT, record: storedEntry(next) }],
    });
  });

  test("files its retained record into the accounting as stored", async () => {
    const created = await createManagedExchange(newExchange());
    const retained = await earlierRecord();
    const key = unfiledDisclosureKey(created.id);
    await putRawStored(
      MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
      atPreviousVersion(
        {
          version: UNFILED_DISCLOSURE_VERSION,
          entries: [{ at: NOTED_AT, record: retained }],
        },
        "version",
        NOTE_RENAME,
      ),
      key,
    );

    await fileUnfiledDisclosures(created.id);

    expect(
      await rawStored(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME, created.id),
    ).toEqual({ version: DISCLOSURE_ACCOUNTING_VERSION, entries: [retained] });
    expect(
      await rawStored(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME, key),
    ).toBeUndefined();
  });

  test("whose migration fails is refused naming the cause, the stored value unchanged", async () => {
    const created = await createManagedExchange(newExchange());
    const key = unfiledDisclosureKey(created.id);
    const earlier = {
      ...atPreviousVersion(
        {
          version: UNFILED_DISCLOSURE_VERSION,
          entries: [{ at: NOTED_AT }],
        },
        "version",
        NOTE_RENAME,
      ),
      [UNMOVABLE_FIELD]: true,
    };
    await putRawStored(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME, earlier, key);
    const report = vi
      .spyOn(getLogger("unfiledDisclosureStore"), "error")
      .mockImplementation(() => {});
    onTestFinished(async () => {
      report.mockRestore();
      await clearUnfiledExchangeFlag(created.id);
    });

    const read = await readUnfiledDisclosures(created.id);
    expect(read).toEqual({
      kind: "unreadable",
      migrationFailure: expect.any(FormatMigrationError),
    });
    const message =
      read.kind === "unreadable" ? (read.migrationFailure?.message ?? "") : "";
    expect(message).toContain("The note is format");
    expect(message).toContain(UNMOVABLE_CAUSE);
    for (const value of [created.id, NOTED_AT])
      expect(message).not.toContain(value);
    expect(
      await noteUnfiledDisclosureRun(
        created.id,
        await disclosureRecord(),
        NOTED_AT,
      ),
    ).toBe("flagged");
    const cause = (report.mock.calls[0]?.[1] as Error | undefined)?.cause;
    expect(cause).toBeInstanceOf(FormatMigrationError);
    expect((cause as Error).message).toContain(UNMOVABLE_CAUSE);
    expect(
      await rawStored(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME, key),
    ).toEqual(earlier);
  });
});

describe("a backup file tagged with a development artifact version", () => {
  test("is refused naming the cause, and installs nothing", async () => {
    const source = runnableManagedExchangeOrRefuse(
      await createManagedExchange(newExchange()),
    );
    const document = JSON.parse(
      serializeManagedExchangeArtifact(encodeManagedExchangeArtifact(source)),
    );
    document.artifactVersion = "alcove-managed-exchange-backup/v2";
    await clearManagedExchanges();

    const imported = importManagedExchange(JSON.stringify(document));

    await expect(imported).rejects.toBeInstanceOf(FormatMigrationError);
    await expect(imported).rejects.toThrow(
      "it has no migration from version alcove-managed-exchange-backup/v2.",
    );
    expect(await listManagedExchanges()).toEqual([]);
  });
});

/** The record literal one ordinal past every version its real table reads: a
 * literal a step leads from can sit above the current one. */
function recordVersionPastEveryRead(): string {
  const ordinal = (version: string) => Number(/\/v(\d+)$/u.exec(version)?.[1]);
  const read = [
    MANAGED_EXCHANGE_MIGRATIONS.current,
    ...MANAGED_EXCHANGE_MIGRATIONS.steps.map(({ from }) => from),
  ];
  return nextVersionOf(
    read.reduce((highest, version) =>
      ordinal(version) > ordinal(highest) ? version : highest,
    ),
  );
}

describe("a value a newer version stored", () => {
  test("a managed record is listed as a newer version's, with no remove, the stored value unchanged", async () => {
    const created = await createManagedExchange(newExchange());
    const later = {
      ...created,
      schemaVersion: recordVersionPastEveryRead(),
    };
    await putRawStored(MANAGED_EXCHANGE_STORE_NAME, later);

    const read = getManagedExchange(created.id);
    await expect(read).rejects.toThrow();
    await expect(read).rejects.not.toBeInstanceOf(FormatMigrationError);
    await expect(
      updateManagedExchangeLocalFields(created.id, { label: "Riverbend" }),
    ).rejects.toThrow();
    const entries = await listManagedExchangesDiagnostic();
    expect(entries).toEqual([
      { kind: "later-version", id: created.id, backedUp: false },
    ]);
    const [row] = recoveryRows(entries);
    expect(row.laterVersion).toBe(true);
    expect(savedExchangesFailedCauses([row])).toEqual([
      LATER_VERSION_RECORDS_CAUSE,
    ]);
    expect(await rawStored(MANAGED_EXCHANGE_STORE_NAME, created.id)).toEqual(
      later,
    );
  });

  test("a damaged managed record still reaches the remove", async () => {
    const created = await createManagedExchange(newExchange());
    await putRawStored(MANAGED_EXCHANGE_STORE_NAME, {
      ...created,
      label: 7,
    });

    const entries = await listManagedExchangesDiagnostic();
    expect(entries).toEqual([
      { kind: "unreadable", id: created.id, backedUp: false },
    ]);
    expect(savedExchangesFailedCauses(recoveryRows(entries))).toEqual([
      UNREADABLE_RECORDS_CAUSE,
    ]);
  });

  test("an accounting envelope is a stale page, never the reset, the stored value unchanged", async () => {
    const created = await createManagedExchange(newExchange());
    const later = {
      version: nextVersionOf(DISCLOSURE_ACCOUNTING_VERSION),
      entries: [await disclosureRecord()],
    };
    await putRawStored(
      MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
      later,
      created.id,
    );

    expect(await readDisclosureAccounting(created.id)).toEqual({
      kind: "stale-page",
      stored: undefined,
    });
    await expect(
      appendDisclosureRecordToStore(created.id, await disclosureRecord()),
    ).rejects.toThrow();
    expect(
      await rawStored(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME, created.id),
    ).toEqual(later);
  });

  test("a damaged accounting envelope still reaches the reset", async () => {
    const created = await createManagedExchange(newExchange());
    await putRawStored(
      MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
      { version: DISCLOSURE_ACCOUNTING_VERSION, entries: "damaged" },
      created.id,
    );

    expect(await readDisclosureAccounting(created.id)).toEqual({
      kind: "unreadable",
      stored: undefined,
    });
  });

  test("a note is a stale page, the stored value unchanged", async () => {
    const created = await createManagedExchange(newExchange());
    const key = unfiledDisclosureKey(created.id);
    const later = {
      version: nextVersionOf(UNFILED_DISCLOSURE_VERSION),
      entries: [{ at: NOTED_AT }],
    };
    await putRawStored(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME, later, key);

    expect(await readUnfiledDisclosures(created.id)).toEqual({
      kind: "stale-page",
    });
    expect(
      await rawStored(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME, key),
    ).toEqual(later);
  });

  test("a damaged note is still unreadable", async () => {
    const created = await createManagedExchange(newExchange());
    await putRawStored(
      MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
      { version: UNFILED_DISCLOSURE_VERSION, entries: [{}] },
      unfiledDisclosureKey(created.id),
    );

    expect(await readUnfiledDisclosures(created.id)).toEqual({
      kind: "unreadable",
    });
  });

  test("a backup file is refused as a newer version's export, and installs nothing", async () => {
    const source = runnableManagedExchangeOrRefuse(
      await createManagedExchange(newExchange()),
    );
    const document = JSON.parse(
      serializeManagedExchangeArtifact(encodeManagedExchangeArtifact(source)),
    );
    document.artifactVersion = nextVersionOf(document.artifactVersion);
    await clearManagedExchanges();

    const error = await importManagedExchange(JSON.stringify(document)).then(
      () => undefined,
      (refusal: unknown) => refusal,
    );

    expect(error).toBeInstanceOf(ZodError);
    expect(importFailureReason(error)).toBe(UNRECOGNIZED_IMPORT_REASON);
    expect(await listManagedExchanges()).toEqual([]);
  });
});
