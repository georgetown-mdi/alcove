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

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  buildExchangeRecord,
  serializeExchangeRecord,
  serializeVerificationKeys,
} from "@alcove/records/exchangeRecord";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { recordFileStamp } from "@alcove/records/recordFileStamp";

import {
  clearManagedExchanges,
  createManagedExchange,
  deleteManagedExchange,
  getManagedExchange,
  readRecordAndMarkBackedUp,
} from "@psi/managed/managedExchangeStore";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { VerifyReceiptScreen } from "@web/VerifyReceiptScreen";
import { appendDisclosureRecordToStore } from "@psi/disclosureAccountingStore";
import { browserScheduleTickSeams } from "@psi/managed/managedScheduleRuntime";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { exportManagedBackup } from "@psi/managed/managedExchangeExport";
import { readParkedResults } from "@psi/parkedResultsStore";
import { runResultsFileName } from "@psi/parkedResults";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";
import { tickManagedSchedules } from "@psi/managed/managedScheduleRunner";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { captureDownloads } from "./captureDownloads";
import { clickSettled } from "./collapsePanels";
import { expectConsole } from "./expectedConsole";

import type { BuiltExchangeRecord } from "@alcove/records/exchangeRecord";
import type { CapturedDownload } from "./captureDownloads";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// A scheduled run whose folder refuses all or some of its files, from the
// scheduler's tick through the store to the exchange's page, and its two record
// files from there to the Verify page. Only the exchange itself is stubbed: the run
// reports a record built over the data below and the results that go with it.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const INPUT_CSV = "pid,dose\nP0,10mg\nP1,20mg\n";
const RESULT_CSV = "pid,partner_row,clinic\nP0,1,south\nP1,0,north\n";

const stub = vi.hoisted(() => ({
  audit: undefined as BuiltExchangeRecord | undefined,
  resultsCsv: "",
  duringRun: undefined as (() => Promise<void>) | undefined,
}));

vi.mock("@psi/managed/managedRunDriver", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runManagedExchangeInBrowser: async (config: {
    urls: { create: (blob: Blob) => string };
    onDisclosureRecord?: (audit: BuiltExchangeRecord, filed: boolean) => void;
  }) => {
    if (stub.audit === undefined) throw new Error("no record was built");
    await stub.duringRun?.();
    config.onDisclosureRecord?.(stub.audit, true);
    return {
      exchange: {
        kind: "matched",
        resultsUrl: config.urls.create(
          new Blob([stub.resultsCsv], { type: "text/csv" }),
        ),
        matchedRecordCount: 2,
      },
      lastRun: { at: new Date().toISOString(), outcome: "succeeded" },
      lastRunSaved: true,
    };
  },
}));

const LABEL = "Riverbend quarterly";
const FOLDER_NAME = "kept-record-folder";

const LOCAL_TERMS: LinkageTerms = {
  version: "1.0.0",
  identity: "County Health Dept",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
  payload: { send: [{ name: "dose" }] },
};

function buildAudit(): Promise<BuiltExchangeRecord> {
  return buildExchangeRecord({
    localTerms: LOCAL_TERMS,
    partnerTerms: {
      ...LOCAL_TERMS,
      identity: "Riverbend Schools",
      payload: { send: [{ name: "clinic" }] },
    },
    contributedLinkageFields: ["ssn"],
    outcome: "completed",
    certificateMismatchObserved: false,
    recordsExposed: 2,
    localPayloadSent: { columns: ["dose"], rows: [["10mg"], ["20mg"]] },
    partnerPayloadReceived: {
      columns: ["clinic"],
      rows: [["north"], ["south"]],
    },
    associationTable: [
      [0, 1],
      [1, 0],
    ],
    createdAt: new Date().toISOString(),
  });
}

/** Has every folder report that it cannot be written to without asking, as a
 * grant the browser dropped between visits does. */
function refuseUnattendedWrites(): void {
  const prototype = FileSystemDirectoryHandle.prototype;
  const own = Object.getOwnPropertyDescriptor(prototype, "queryPermission");
  Object.defineProperty(prototype, "queryPermission", {
    configurable: true,
    value: ({ mode }: { mode: "read" | "readwrite" }) =>
      Promise.resolve(mode === "read" ? "granted" : "prompt"),
  });
  onTestFinished(() => {
    if (own === undefined) Reflect.deleteProperty(prototype, "queryPermission");
    else Object.defineProperty(prototype, "queryPermission", own);
  });
}

/** Has every folder refuse to create the record's own file and take every other:
 * the keys, which are written before it, the results, and the backup. */
function refuseRecordFile(): void {
  const prototype = FileSystemDirectoryHandle.prototype;
  const original = Object.getOwnPropertyDescriptor(
    prototype,
    "getFileHandle",
  ) as PropertyDescriptor & {
    value: FileSystemDirectoryHandle["getFileHandle"];
  };
  Object.defineProperty(prototype, "getFileHandle", {
    ...original,
    value(
      this: FileSystemDirectoryHandle,
      name: string,
      options?: FileSystemGetFileOptions,
    ) {
      return options?.create === true &&
        name.startsWith("alcove-record-") &&
        !name.endsWith(".keys.json")
        ? Promise.reject(new DOMException("disk full", "QuotaExceededError"))
        : original.value.call(this, name, options);
    },
  });
  onTestFinished(() => {
    Object.defineProperty(prototype, "getFileHandle", original);
  });
}

/** Save an exchange whose scheduled window is open, over a folder that holds
 * its input. */
async function saveScheduledExchange() {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(FOLDER_NAME, { create: true });
  const input = await folder.getFileHandle(MANAGED_INPUT_FILE_NAME, {
    create: true,
  });
  const writable = await input.createWritable();
  await writable.write(INPUT_CSV);
  await writable.close();
  const openedAt = new Date().toISOString();
  const { id } = await createManagedExchange({
    label: LABEL,
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: LOCAL_TERMS,
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    workingDirectoryHandle: folder,
    schedule: {
      anchor: openedAt,
      intervalDays: 7,
      windowSeconds: 3600,
      nextWindow: openedAt,
      consecutiveMisses: 0,
    },
  });
  return { id, folder };
}

async function runSchedule(): Promise<void> {
  await tickManagedSchedules(
    browserScheduleTickSeams(new AbortController().signal),
  );
}

/** The text of every file `folder` holds, by name. */
async function filesIn(
  folder: FileSystemDirectoryHandle,
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for await (const [name, handle] of folder.entries())
    files.set(
      name,
      await (await (handle as FileSystemFileHandle).getFile()).text(),
    );
  return files;
}

/** Run a saved exchange once on its schedule with a folder that refuses, and
 * return its id. */
async function runScheduledWithFolderRefusing(): Promise<string> {
  const { id, folder } = await saveScheduledExchange();
  refuseUnattendedWrites();
  expectConsole(
    "warn",
    /exchange record and its keys were not both written/,
    /the working folder reports permission prompt/,
    /not backed up into its working folder/,
  );
  await runSchedule();
  expect([...(await filesIn(folder)).keys()]).toEqual([
    MANAGED_INPUT_FILE_NAME,
  ]);
  return id;
}

/** Run a saved exchange once on its schedule with a folder that takes the keys
 * and the results and refuses the record. */
async function runScheduledWithRecordRefused() {
  const saved = await saveScheduledExchange();
  refuseRecordFile();
  expectConsole("warn", /exchange record and its keys were not both written/);
  await runSchedule();
  return { id: saved.id, files: await filesIn(saved.folder) };
}

/** The one entry the exchange's run left. */
async function keptEntry(id: string) {
  const kept = await readParkedResults(id);
  if (kept.kind !== "parked") throw new Error("nothing was kept");
  expect(kept.results.entries).toHaveLength(1);
  return kept.results.entries[0];
}

/** Press each named download on the page and return what it handed over. */
async function takeDownloads(
  names: ReadonlyArray<string>,
): Promise<Array<CapturedDownload>> {
  const downloads = captureDownloads();
  try {
    for (const name of names)
      await page.getByRole("button", { name, exact: true }).click();
    await downloads.settled();
    return downloads.captured;
  } finally {
    downloads.restore();
  }
}

const RECORD_BUTTON = "Download record (holds both parties' full terms)";
const KEYS_BUTTON = "Download verification keys (keep private)";

/** Check `record` with its keys, the input and the results on the Verify page. */
async function verifyOnPage(files: {
  record: File;
  keys: File;
  results: File;
}): Promise<void> {
  app.render(createElement(VerifyReceiptScreen));
  await upload(inputAt(0), files.record);
  await upload(inputAt(1), files.keys);
  await clickSettled(
    page.getByRole("button", {
      name: "Re-supply your files to open the commitments",
    }),
  );
  await upload(
    inputAt(3),
    new File([INPUT_CSV], "input.csv", { type: "text/csv" }),
  );
  await upload(inputAt(4), files.results);
  await clickSettled(
    page.getByRole("button", { name: "Verify with these files" }),
  );
  await expect
    .element(page.getByText("Verified", { exact: true }))
    .toBeInTheDocument();
  await expect
    .element(page.getByText("Re-derives and matches"))
    .toBeInTheDocument();
}

/** How many times the page says where the record is checked. */
const recordNotes = () =>
  page.getByText("Check it on the", { exact: false }).elements().length;

async function upload(input: () => Element | null, file: File): Promise<void> {
  await expect.poll(input).not.toBeNull();
  await userEvent.upload(page.elementLocator(input() as Element), file);
  await expect
    .element(page.getByText(file.name, { exact: true }).first())
    .toBeInTheDocument();
}

/** Clear what the exchange's page keeps, and see the record's files go. */
async function clearWhatIsKept(): Promise<void> {
  await page.getByRole("button", { name: "Clear what is kept here" }).click();
  await page.getByRole("button", { name: "Clear these results" }).click();
  await expect
    .element(page.getByRole("button", { name: KEYS_BUTTON }))
    .not.toBeInTheDocument();
  expect(recordNotes()).toBe(0);
}

const inputAt = (index: number) => () =>
  document.querySelectorAll('input[type="file"]').item(index);

const app = createAppMount();

beforeEach(async () => {
  await clearManagedExchanges();
  stub.audit = await buildAudit();
  stub.resultsCsv = RESULT_CSV;
  stub.duringRun = undefined;
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
  const root = await navigator.storage.getDirectory();
  await root
    .removeEntry(FOLDER_NAME, { recursive: true })
    .catch(() => undefined);
});

describe(
  "the record of a scheduled run whose folder refused it",
  { timeout: 40_000 },
  () => {
    test("is offered beside the results, and checks against the data", async () => {
      const id = await runScheduledWithFolderRefusing();
      const audit = stub.audit as BuiltExchangeRecord;
      const stem = `alcove-record-${recordFileStamp(audit.record.createdAt)}`;

      app.render(createElement(ManagedRunSurface, { id }));
      await expect
        .element(
          page.getByText("so they were kept here too.", { exact: false }),
        )
        .toBeInTheDocument();
      expect(recordNotes()).toBe(1);
      const taken = await takeDownloads([
        "Download result",
        RECORD_BUTTON,
        KEYS_BUTTON,
      ]);
      expect(taken.map((file) => file.fileName)).toEqual([
        runResultsFileName(LABEL, audit.record.createdAt),
        `${stem}.json`,
        `${stem}.keys.json`,
      ]);
      const [results, record, keys] = taken.map(
        ({ fileName, text }) => new File([text], fileName),
      );
      await flushPendingUpdates();
      app.unmount();

      await verifyOnPage({ record, keys, results });
    });

    test("is in no backup, and goes when the kept results are cleared", async () => {
      const id = await runScheduledWithFolderRefusing();
      const { keys, record } = stub.audit as BuiltExchangeRecord;
      const entry = await keptEntry(id);
      if (entry.kind !== "results") throw new Error("no results were kept");
      expect(entry.recordFiles?.keys.content).toBe(
        serializeVerificationKeys(keys),
      );

      // The backup holds the run's record, through the accounting, and no key.
      await appendDisclosureRecordToStore(id, record);
      const saved: Array<string> = [];
      await exportManagedBackup(id, {
        download: (_fileName, content) => {
          saved.push(content);
        },
        readAndMark: readRecordAndMarkBackedUp,
        now: () => new Date(),
      });
      expect(saved).toHaveLength(1);
      expect(saved[0]).toContain(record.termsHash);
      for (const salt of Object.values(keys.salts))
        expect(saved[0]).not.toContain(salt);

      app.render(createElement(ManagedRunSurface, { id }));
      await clearWhatIsKept();
      expect(await readParkedResults(id)).toEqual({ kind: "none" });
    });

    test("is offered with the results of a run that had no folder", async () => {
      // The scheduler starts no run without a folder, so this starts one where
      // the scheduler would.
      const { id } = await saveScheduledExchange();
      const { workingDirectoryHandle, ...record } =
        runnableManagedExchangeOrRefuse(await getManagedExchange(id));
      if (workingDirectoryHandle === undefined) throw new Error("no folder");
      await browserScheduleTickSeams(new AbortController().signal).runAttempt({
        record,
        source: {
          kind: "folder",
          directory: workingDirectoryHandle,
          attendance: "unattended",
        },
        peerWaitTimeoutMs: 1_000,
        onDataExchangeStart: () => undefined,
        onStoredSecret: () => undefined,
        onDefaultRelayEnrollment: () => undefined,
      });

      app.render(createElement(ManagedRunSurface, { id }));
      await expect
        .element(
          page.getByText(
            "2 matched records, ready to download. Its record and the " +
              "record's keys are ready to download too.",
          ),
        )
        .toBeInTheDocument();
      const { record: kept, keys } = stub.audit as BuiltExchangeRecord;
      expect(
        (await takeDownloads([RECORD_BUTTON, KEYS_BUTTON])).map(
          (file) => file.text,
        ),
      ).toEqual([
        serializeExchangeRecord(kept),
        serializeVerificationKeys(keys),
      ]);
    });
  },
);

describe(
  "the record of a scheduled run whose folder took the results and the keys alone",
  { timeout: 40_000 },
  () => {
    test("is offered with its keys, and checks against the results in the folder", async () => {
      const { id, files } = await runScheduledWithRecordRefused();
      const audit = stub.audit as BuiltExchangeRecord;
      const stem = `alcove-record-${recordFileStamp(audit.record.createdAt)}`;
      const resultsName = runResultsFileName(LABEL, audit.record.createdAt);
      const backupName = [...files.keys()].find((name) =>
        name.startsWith("alcove-backup-"),
      );
      expect([...files.keys()].sort()).toEqual(
        [
          MANAGED_INPUT_FILE_NAME,
          resultsName,
          `${stem}.keys.json`,
          backupName,
        ].sort(),
      );
      expect(files.get(resultsName)).toBe(RESULT_CSV);
      for (const salt of Object.values(audit.keys.salts))
        expect(files.get(backupName as string)).not.toContain(salt);

      // The rows stay out of the browser.
      const entry = await keptEntry(id);
      expect(entry.kind).toBe("written");
      expect(entry).not.toHaveProperty("csv");

      app.render(createElement(ManagedRunSurface, { id }));
      await expect
        .element(
          page.getByText(
            "so both were kept in this browser, ready to download. The " +
              "folder may hold a copy of the keys.",
            { exact: false },
          ),
        )
        .toBeInTheDocument();
      expect(recordNotes()).toBe(1);
      expect(
        page.getByRole("button", { name: "Download result" }).query(),
      ).toBeNull();
      const taken = await takeDownloads([RECORD_BUTTON, KEYS_BUTTON]);
      expect(taken.map((file) => file.fileName)).toEqual([
        `${stem}.json`,
        `${stem}.keys.json`,
      ]);
      const [record, keys] = taken.map(
        ({ fileName, text }) => new File([text], fileName),
      );
      await flushPendingUpdates();
      app.unmount();

      await verifyOnPage({
        record,
        keys,
        results: new File([files.get(resultsName) as string], resultsName),
      });
    });

    test("goes when what is kept is cleared", async () => {
      const { id } = await runScheduledWithRecordRefused();
      expect(await keptEntry(id)).toHaveProperty("recordFiles");

      app.render(createElement(ManagedRunSurface, { id }));
      await clearWhatIsKept();
      expect(await readParkedResults(id)).toEqual({ kind: "none" });
    });

    test("goes at the end of the 30 days", async () => {
      const { id } = await runScheduledWithRecordRefused();
      const entry = await keptEntry(id);
      expect(entry).toHaveProperty("recordFiles");
      const ends = Date.parse(entry.runAt) + 30 * 24 * 60 * 60 * 1000;

      expect((await readParkedResults(id, ends - 1)).kind).toBe("parked");
      expect(await readParkedResults(id, ends)).toEqual({ kind: "none" });
      // Removed from the store, not only withheld.
      expect(await readParkedResults(id)).toEqual({ kind: "none" });
    });

    test("is not kept for an exchange removed during the run", async () => {
      const { id, folder } = await saveScheduledExchange();
      refuseRecordFile();
      stub.duringRun = () => deleteManagedExchange(id);
      expectConsole(
        "warn",
        /exchange record and its keys were not both written/,
      );
      await runSchedule();

      expect((await filesIn(folder)).size).toBeGreaterThan(1);
      expect(await readParkedResults(id)).toEqual({ kind: "none" });
    });
  },
);
