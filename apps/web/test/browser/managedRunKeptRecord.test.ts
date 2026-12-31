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
  serializeVerificationKeys,
} from "@alcove/records/exchangeRecord";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { recordFileStamp } from "@alcove/records/recordFileStamp";

import {
  clearManagedExchanges,
  createManagedExchange,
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
import { tickManagedSchedules } from "@psi/managed/managedScheduleRunner";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { captureDownloads } from "./captureDownloads";
import { clickSettled } from "./collapsePanels";
import { expectConsole } from "./expectedConsole";

import type { BuiltExchangeRecord } from "@alcove/records/exchangeRecord";
import type { CapturedDownload } from "./captureDownloads";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// A scheduled run whose folder refuses its files, from the scheduler's tick
// through the store to the exchange's page, and its three record files from
// there to the Verify page. Only the exchange itself is stubbed: the run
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
}));

vi.mock("@psi/managed/managedRunDriver", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runManagedExchangeInBrowser: (config: {
    urls: { create: (blob: Blob) => string };
    onDisclosureRecord?: (audit: BuiltExchangeRecord, filed: boolean) => void;
  }) => {
    if (stub.audit === undefined) throw new Error("no record was built");
    config.onDisclosureRecord?.(stub.audit, true);
    return Promise.resolve({
      exchange: {
        kind: "matched",
        resultsUrl: config.urls.create(
          new Blob([stub.resultsCsv], { type: "text/csv" }),
        ),
        matchedRecordCount: 2,
      },
      lastRun: { at: new Date().toISOString(), outcome: "succeeded" },
      lastRunSaved: true,
    });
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

/** Run a saved exchange once on its schedule with a folder that refuses, and
 * return its id. */
async function runScheduledWithFolderRefusing(): Promise<string> {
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
  refuseUnattendedWrites();
  expectConsole(
    "warn",
    /exchange record, its keys and its agreed terms were not all written/,
    /the working folder reports permission prompt/,
    /not backed up into its working folder/,
  );
  await tickManagedSchedules(
    browserScheduleTickSeams(new AbortController().signal),
  );
  const names: Array<string> = [];
  for await (const name of folder.keys()) names.push(name);
  expect(names).toEqual([MANAGED_INPUT_FILE_NAME]);
  return id;
}

/** How many times the page says where the record is checked. */
const recordNotes = () =>
  page.getByText("Check the record on the", { exact: false }).elements().length;

async function upload(input: () => Element | null, file: File): Promise<void> {
  await expect.poll(input).not.toBeNull();
  await userEvent.upload(page.elementLocator(input() as Element), file);
  await expect
    .element(page.getByText(file.name, { exact: true }).first())
    .toBeInTheDocument();
}

const inputAt = (index: number) => () =>
  document.querySelectorAll('input[type="file"]').item(index);

const app = createAppMount();

beforeEach(async () => {
  await clearManagedExchanges();
  stub.audit = await buildAudit();
  stub.resultsCsv = RESULT_CSV;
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
      const downloads = captureDownloads();
      let taken: Array<CapturedDownload>;
      try {
        for (const name of [
          "Download result",
          "Download record (safe to share)",
          "Download verification keys (keep private)",
          "Download agreed terms (holds your partner's linkage terms)",
        ])
          await page.getByRole("button", { name, exact: true }).click();
        await downloads.settled();
        taken = downloads.captured;
      } finally {
        downloads.restore();
      }
      expect(taken.map((file) => file.fileName)).toEqual([
        runResultsFileName(LABEL, audit.record.createdAt),
        `${stem}.json`,
        `${stem}.keys.json`,
        `${stem}.terms.json`,
      ]);
      const [results, record, keys, terms] = taken.map(
        ({ fileName, text }) => new File([text], fileName),
      );
      await flushPendingUpdates();
      app.unmount();

      app.render(createElement(VerifyReceiptScreen));
      await upload(inputAt(0), record);
      await upload(inputAt(1), keys);
      await upload(
        () =>
          document.querySelector(
            'input[type="file"][aria-label^="Agreed terms"]',
          ),
        terms,
      );
      await clickSettled(
        page.getByRole("button", {
          name: "Re-supply your files to open the commitments",
        }),
      );
      await upload(
        inputAt(3),
        new File([INPUT_CSV], "input.csv", { type: "text/csv" }),
      );
      await upload(inputAt(4), results);
      await clickSettled(
        page.getByRole("button", { name: "Verify with these files" }),
      );
      await expect
        .element(page.getByText("Verified", { exact: true }))
        .toBeInTheDocument();
      await expect
        .element(page.getByText("Re-derives and matches"))
        .toBeInTheDocument();
    });

    test("is in no backup, and goes when the kept results are cleared", async () => {
      const id = await runScheduledWithFolderRefusing();
      const { keys, record } = stub.audit as BuiltExchangeRecord;
      const kept = await readParkedResults(id);
      const entry =
        kept.kind === "parked" ? kept.results.entries[0] : undefined;
      if (entry?.kind !== "results") throw new Error("no results were kept");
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
      await page
        .getByRole("button", { name: "Clear what is kept here" })
        .click();
      await page.getByRole("button", { name: "Clear these results" }).click();
      await expect
        .element(
          page.getByRole("button", {
            name: "Download verification keys (keep private)",
          }),
        )
        .not.toBeInTheDocument();
      expect(recordNotes()).toBe(0);
      expect(await readParkedResults(id)).toEqual({ kind: "none" });
    });
  },
);
