/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getLogger } from "@alcove/untrusted-text/logger";
import { recordFileStamp } from "@alcove/records/recordFileStamp";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  PARKED_RESULTS_VERSION,
  runReceiptFileName,
  runResultsFileName,
} from "@psi/parkedResults";
import {
  clearManagedExchanges,
  createManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { RESULT_DOWNLOAD_NAME } from "@psi/exchangeLifecycle";
import { RUN_IN_FLIGHT_EXPORT_NOTE } from "@recurring/managedCronExportModel";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { noteUnfiledDisclosureRun } from "@psi/unfiledDisclosureStore";
import { readParkedResults } from "@psi/parkedResultsStore";
import { resetAttendedRuns } from "@recurring/attendedRuns";

import { builtDisclosure } from "../utils/disclosureFixtures";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { captureDownloads } from "./captureDownloads";
import { expectConsole } from "./expectedConsole";
import { holdRunLockElsewhere } from "./runLockReadings";

import type { BuiltExchangeRecord } from "@alcove/records/exchangeRecord";

import type * as RunOutputs from "@psi/runOutputs";
import type * as WorkingDirectory from "@psi/managed/managedWorkingDirectory";

import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { RunResultsFolderWrite } from "@psi/managed/managedWorkingDirectory";

// An attended run of a recurring exchange writes its results into the working
// folder the operator granted, under the name a scheduled run would use, and
// still offers the download, and writes its exchange record there with the
// record's keys, as a run that stopped after it sent does. A write that does
// not land is reported beside the download, which stays, or, where the page was
// left, on the exchange's page with the files themselves, until the window
// closes. An exchange holding no folder grant writes nothing. A signed receipt
// goes with the results.

const RESULTS_CSV = "id,county\nA-19,Riverbend\n";
const RUN_AT = "2026-03-01T14:00:00.000Z";
const LABEL = "Riverbend quarterly";
// The write's error where a folder already has the file's name.
const NAME_TAKEN =
  "TypeMismatchError: The path supplied exists, but was not an entry of requested type.";
const RECEIPT_JSON = '{"receipt":true}';

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const log = getLogger("attendedRunLauncher");

// What a test varies about the stubbed run and the folder write. `allocated`
// false builds the results URL outside the caller's allocation; a `hold` keeps
// the folder write from starting until the test releases it, and `written` is
// the write's own outcome once it has run. `refuseBytes` has the write's stream
// refuse the bytes after the results entry is created. `audit` is the record the
// run reports, and `fails` has it stop with that error afterwards. `holdRun`
// keeps a completed run from resolving until the test releases it. `signs` has
// a completed run build a signed receipt.
const stub = vi.hoisted(() => ({
  allocated: true,
  hold: undefined as Promise<void> | undefined,
  started: undefined as (() => void) | undefined,
  written: undefined as Promise<unknown> | undefined,
  refuseBytes: false,
  intersectionCount: undefined as number | undefined,
  audit: undefined as BuiltExchangeRecord | undefined,
  filed: true,
  fails: undefined as Error | undefined,
  holdRun: undefined as Promise<void> | undefined,
  signs: false,
}));

// The driver is stubbed to a completed run: its results file built through the
// caller's own URL allocation, as the real driver builds it, and a succeeded
// stamp at a fixed instant so the written name is known.
vi.mock("@psi/managed/managedRunDriver", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { failedRunRecordOffer } =
    await vi.importActual<typeof RunOutputs>("@psi/runOutputs");
  return {
    ...actual,
    runManagedExchangeInBrowser: (config: {
      urls: RunOutputs.ObjectUrls;
      onDisclosureRecord?: (audit: BuiltExchangeRecord, filed: boolean) => void;
      onWarning?: (message: string) => void;
    }) => {
      if (stub.audit !== undefined)
        config.onDisclosureRecord?.(stub.audit, stub.filed);
      const { fails } = stub;
      if (fails !== undefined) {
        if (!stub.filed)
          config.onWarning?.(
            actual.STOPPED_DISCLOSURE_NOT_FILED_WARNING as string,
          );
        stub.started?.();
        return (stub.hold ?? Promise.resolve()).then(() => {
          throw fails;
        });
      }
      const blob = new Blob([RESULTS_CSV], { type: "text/csv" });
      const { holdRun } = stub;
      if (holdRun !== undefined) stub.started?.();
      const record =
        stub.audit === undefined
          ? {}
          : { record: failedRunRecordOffer(stub.audit, config.urls).downloads };
      const receipt = stub.signs
        ? {
            receipt: {
              receiptUrl: config.urls.create(
                new Blob([RECEIPT_JSON], { type: "application/json" }),
              ),
              receiptFileName: "alcove-receipt-stub.json",
              ownFingerprint: "own",
              partnerFingerprint: "partner",
            },
          }
        : {};
      const result = {
        exchange:
          stub.intersectionCount !== undefined
            ? {
                ...record,
                ...receipt,
                kind: "counted",
                intersectionCount: stub.intersectionCount,
                countReportedByPartner: false,
              }
            : {
                ...record,
                ...receipt,
                kind: "matched",
                resultsUrl: stub.allocated
                  ? config.urls.create(blob)
                  : window.URL.createObjectURL(blob),
                matchedRecordCount: 1,
              },
        lastRun: { at: RUN_AT, outcome: "succeeded" },
        lastRunSaved: true,
      };
      return (holdRun ?? Promise.resolve()).then(() => result);
    },
  };
});

/**
 * The granted folder with a stream that refuses the bytes, wrapping the REAL
 * directory: the entry `getFileHandle` creates, the abort, and the removal that
 * follows are Chromium's own, so what the folder is left holding is the
 * platform's answer.
 */
function refusingBytesFolder(
  real: FileSystemDirectoryHandle,
): FileSystemDirectoryHandle {
  return {
    name: real.name,
    getFileHandle: async (
      fileName: string,
      options?: FileSystemGetFileOptions,
    ) => {
      const file = await real.getFileHandle(fileName, options);
      return {
        createWritable: async () => {
          const writable = await file.createWritable();
          return {
            write: () =>
              Promise.reject(new Error("the folder refused the bytes")),
            close: () => writable.close(),
            abort: () => writable.abort(),
          };
        },
      };
    },
    removeEntry: (name: string, options?: FileSystemRemoveOptions) =>
      real.removeEntry(name, options),
  } as unknown as FileSystemDirectoryHandle;
}

vi.mock("@psi/managed/managedWorkingDirectory", async (importOriginal) => {
  const actual = await importOriginal<typeof WorkingDirectory>();
  return {
    ...actual,
    writeRunResultsToWorkingFolder: (
      ...args: Parameters<typeof actual.writeRunResultsToWorkingFolder>
    ): Promise<RunResultsFolderWrite> => {
      stub.started?.();
      const [record, ...rest] = args;
      const folder = record.workingDirectoryHandle;
      const writtenRecord =
        stub.refuseBytes && folder !== undefined
          ? { ...record, workingDirectoryHandle: refusingBytesFolder(folder) }
          : record;
      const written = (stub.hold ?? Promise.resolve()).then(() =>
        actual.writeRunResultsToWorkingFolder(writtenRecord, ...rest),
      );
      stub.written = written;
      return written;
    },
  };
});

function newExchange(
  overrides: Partial<NewManagedExchange> = {},
): NewManagedExchange {
  return {
    label: LABEL,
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

/** What a directory holds, by entry name. */
async function entryNames(
  directory: FileSystemDirectoryHandle,
): Promise<Array<string>> {
  const names: Array<string> = [];
  for await (const name of directory.keys()) names.push(name);
  return names.sort();
}

/** The field a browser that grants no folder takes the input file in. */
async function inputFileField(): Promise<HTMLElement> {
  await expect
    .element(
      page.getByRole("heading", { level: 2, name: "Choose your input file." }),
    )
    .toBeInTheDocument();
  return document.querySelector('input[type="file"]') as HTMLElement;
}

/** The not-written note beside the download, and the download itself. */
async function expectNotWrittenBesideDownload(): Promise<void> {
  await expect
    .element(page.getByText("Not written to your folder"))
    .toBeInTheDocument();
  await expect
    .element(
      page.getByText(
        "the write failed. Download what is missing on this page",
        { exact: false },
      ),
    )
    .toBeInTheDocument();
  await expect
    .element(page.getByRole("link", { name: /Download result/ }))
    .toBeInTheDocument();
}

/** Press Run on the mounted surface and wait for the completion screen. */
async function runToCompletion(): Promise<void> {
  const runButton = page.getByRole("button", { name: "Run exchange" });
  await expect.element(runButton).toBeEnabled();
  await runButton.click();
  await expect
    .element(page.getByRole("heading", { name: "Exchange complete" }))
    .toBeInTheDocument();
}

/** The section offering the files this window holds of earlier runs. */
const heldFiles = () =>
  page.getByRole("heading", { level: 2, name: "Files from your runs" });

/** Open the page of an exchange whose run ended while it was left: it shows how
 * the run ended. Then leave it, which the run's files outlive. */
async function seeCompletionAndLeave(id: string): Promise<void> {
  app.render(createElement(ManagedRunSurface, { id }));
  await expect
    .element(page.getByRole("heading", { name: "Exchange complete" }))
    .toBeInTheDocument();
  app.unmount();
}

/** The names of the files the page offers, in order. */
function offeredFiles(): Array<string> {
  return [
    ...app.container.querySelectorAll<HTMLAnchorElement>("a[download]"),
  ].map((link) => link.download);
}

/** Follow the page's link to `fileName`, without the browser's own download,
 * and return what the link holds. */
async function takeFile(fileName: string): Promise<string> {
  const link = app.container.querySelector<HTMLAnchorElement>(
    `a[download="${fileName}"]`,
  );
  if (link === null) throw new Error(`no link offers ${fileName}`);
  const content = await (await fetch(link.href)).text();
  link.addEventListener("click", (event) => event.preventDefault(), {
    once: true,
  });
  link.click();
  return content;
}

/** Whether the browser would ask before this window closes or reloads. */
function unloadWouldBeConfirmed(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  resetAttendedRuns();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  stub.allocated = true;
  stub.hold = undefined;
  stub.started = undefined;
  stub.written = undefined;
  stub.refuseBytes = false;
  stub.intersectionCount = undefined;
  stub.audit = undefined;
  stub.filed = true;
  stub.fails = undefined;
  stub.holdRun = undefined;
  stub.signs = false;
  await clearManagedExchanges();
  const root = await navigator.storage.getDirectory();
  for (const name of FOLDER_NAMES.splice(0))
    await root.removeEntry(name, { recursive: true }).catch(() => undefined);
});

describe("an attended run of an exchange holding a folder grant", () => {
  test("writes its results into the folder under the scheduled run's name, and still offers the download", async () => {
    const folder = await opfsFolder("attended-write");
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await runToCompletion();

    const fileName = runResultsFileName(LABEL, RUN_AT);
    await expect
      .element(page.getByText(`also written to ${fileName}`, { exact: false }))
      .toBeInTheDocument();
    const written = await (await folder.getFileHandle(fileName)).getFile();
    expect(await written.text()).toBe(RESULTS_CSV);
    await expect
      .element(page.getByRole("link", { name: /Download result/ }))
      .toBeInTheDocument();
  });

  test("keeps the download, reports a write that did not land beside it, and leaves a folder already under the results name", async () => {
    expectConsole("error", NAME_TAKEN);
    const folder = await opfsFolder("attended-write-fails");
    const fileName = runResultsFileName(LABEL, RUN_AT);
    // A folder already under the results name makes the file write refuse.
    await folder.getDirectoryHandle(fileName, { create: true });
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await runToCompletion();

    await expectNotWrittenBesideDownload();
    expect(await stub.written).toMatchObject({ kind: "write-failed" });
    await expect(folder.getDirectoryHandle(fileName)).resolves.toBeDefined();
  });

  test("removes the results entry a write created before its bytes were refused", async () => {
    expectConsole("error", "Error: the folder refused the bytes");
    stub.refuseBytes = true;
    const folder = await opfsFolder("attended-write-refuses-bytes");
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await runToCompletion();

    await expectNotWrittenBesideDownload();
    expect(await stub.written).toMatchObject({ kind: "write-failed" });
    expect(await entryNames(folder)).toEqual([]);
  });
});

describe("the signed receipt of an attended run holding a folder grant", () => {
  const receiptFile = runReceiptFileName(LABEL, RUN_AT);

  test("goes in the folder beside the results, under the scheduled run's name", async () => {
    stub.signs = true;
    const folder = await opfsFolder("attended-receipt");
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await runToCompletion();

    await expect
      .element(
        page.getByText("This run's other files were written to that folder.", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(receiptFile);
    expect(await entryNames(folder)).toEqual([
      receiptFile,
      runResultsFileName(LABEL, RUN_AT),
    ]);
    const written = await (await folder.getFileHandle(receiptFile)).getFile();
    expect(await written.text()).toBe(RECEIPT_JSON);
    await expect
      .element(page.getByRole("link", { name: /signed receipt/i }))
      .toBeInTheDocument();
  });

  test("is stated beside its download where the folder did not take it", async () => {
    expectConsole("error", NAME_TAKEN);
    stub.signs = true;
    const folder = await opfsFolder("attended-receipt-refused");
    await folder.getDirectoryHandle(receiptFile, { create: true });
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await runToCompletion();

    await expect
      .element(
        page.getByText(
          "The signed receipt was not written to that folder: the write failed.",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("link", { name: /signed receipt/i }))
      .toBeInTheDocument();
  });
});

describe("the exchange record of an attended run holding a folder grant", () => {
  const CREATED_AT = "2026-03-01T13:59:58.000Z";
  const STAMP = "2026-03-01T13-59-58-000Z";
  const RECORD_FILES = [
    `alcove-record-${STAMP}.json`,
    `alcove-record-${STAMP}.keys.json`,
  ];

  async function renderWith(
    folder: FileSystemDirectoryHandle | undefined,
  ): Promise<void> {
    const created = await createManagedExchange(
      newExchange(
        folder === undefined ? {} : { workingDirectoryHandle: folder },
      ),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));
  }

  async function runToFailure(): Promise<void> {
    const runButton = page.getByRole("button", { name: "Run exchange" });
    await expect.element(runButton).toBeEnabled();
    await runButton.click();
  }

  test("goes in the folder beside the results, on one stamp", async () => {
    stub.audit = await builtDisclosure({ createdAt: CREATED_AT });
    const folder = await opfsFolder("attended-record");
    await renderWith(folder);

    await runToCompletion();

    await expect
      .element(
        page.getByText("This run's other files were written to that folder.", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(await entryNames(folder)).toEqual([
      ...RECORD_FILES,
      runResultsFileName(LABEL, CREATED_AT),
    ]);
  });

  test("is stated for a count-only run, which has no results file", async () => {
    stub.audit = await builtDisclosure({ createdAt: CREATED_AT });
    stub.intersectionCount = 3;
    const folder = await opfsFolder("attended-record-count-only");
    await renderWith(folder);

    await runToCompletion();

    await expect
      .element(
        page.getByText(
          "This run's files were written to the folder you chose (attended-record-count-only)",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    expect(await entryNames(folder)).toEqual(RECORD_FILES);
  });

  test("goes in the folder for a run that stopped after it sent, beside its failure", async () => {
    expectConsole("error", "Error: the channel dropped");
    stub.audit = await builtDisclosure({
      createdAt: CREATED_AT,
      outcome: "receipt-swap-terminated",
    });
    stub.fails = new Error("the channel dropped");
    const folder = await opfsFolder("attended-record-stopped");
    await renderWith(folder);

    await runToFailure();

    await expect
      .element(
        page.getByText(
          "record and its keys were written to the folder you chose",
          {
            exact: false,
          },
        ),
      )
      .toBeInTheDocument();
    expect(await entryNames(folder)).toEqual(RECORD_FILES);
    const record = JSON.parse(
      await (
        await (await folder.getFileHandle(RECORD_FILES[0])).getFile()
      ).text(),
    ) as { outcome: string };
    expect(record.outcome).toBe("receipt-swap-terminated");
  });

  test("warns where a stopped run's record is already held under its name, and leaves that file", async () => {
    expectConsole(
      "error",
      `Error: the folder already holds ${RECORD_FILES[1]}`,
    );
    expectConsole("error", "Error: the channel dropped");
    stub.audit = await builtDisclosure({ createdAt: CREATED_AT });
    stub.fails = new Error("the channel dropped");
    const folder = await opfsFolder("attended-record-held");
    await folder.getFileHandle(RECORD_FILES[1], { create: true });
    await renderWith(folder);

    await runToFailure();

    await expect
      .element(
        page.getByText(
          "The accounting of disclosures shows what the run disclosed.",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    expect(await entryNames(folder)).toEqual([RECORD_FILES[1]]);
  });

  test("points no stopped run at an accounting that refused its record", async () => {
    expectConsole(
      "error",
      `Error: the folder already holds ${RECORD_FILES[1]}`,
    );
    expectConsole("error", "Error: the channel dropped");
    stub.audit = await builtDisclosure({ createdAt: CREATED_AT });
    stub.filed = false;
    stub.fails = new Error("the channel dropped");
    const folder = await opfsFolder("attended-record-unfiled");
    await folder.getFileHandle(RECORD_FILES[1], { create: true });
    await renderWith(folder);

    await runToFailure();

    await expect
      .element(page.getByText("were not both written to", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "saved to this exchange's accounting of disclosures. Download its " +
            'record files under "Files from your runs" on this page, and keep ' +
            "them if you keep an account of disclosures.",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { name: "Files from your runs" }))
      .toBeInTheDocument();
    for (const absent of [
      "The accounting of disclosures shows what the run disclosed.",
      "Note this run's time and partner",
    ])
      expect(app.container.textContent).not.toContain(absent);
  });

  test("says to note the run where its record was not built and no file is offered", async () => {
    expectConsole("error", "Error: the channel dropped");
    stub.filed = false;
    stub.fails = new Error("the channel dropped");
    await renderWith(await opfsFolder("attended-record-none"));

    await runToFailure();

    await expect
      .element(
        page.getByText("Note this run's time and partner", { exact: false }),
      )
      .toBeInTheDocument();
    expect(
      page.getByRole("heading", { name: "Files from your runs" }).query(),
    ).toBeNull();
  });

  test.each([
    { outcome: "completed" as const, state: {} },
    {
      outcome: "receipt-swap-terminated" as const,
      state: { stopped: true },
    },
  ])(
    "is offered at the exchange's page, and noted for a later visit, where the page was left and the folder refused it ($outcome)",
    async ({ outcome, state }) => {
      // Within the retention, which drops an older note at the read.
      const createdAt = new Date().toISOString();
      const keysFile = `alcove-record-${recordFileStamp(createdAt)}.keys.json`;
      expectConsole("error", `Error: the folder already holds ${keysFile}`);
      stub.audit = await builtDisclosure({ createdAt, outcome });
      stub.fails = new Error("the channel dropped");
      let release: () => void = () => undefined;
      stub.hold = new Promise((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        stub.started = resolve;
      });
      const folder = await opfsFolder(`attended-record-left-${outcome}`);
      await folder.getFileHandle(keysFile, { create: true });
      const { id } = await createManagedExchange(
        newExchange({ workingDirectoryHandle: folder }),
      );
      app.render(createElement(ManagedRunSurface, { id }));
      await runToFailure();
      await started;

      app.unmount();
      release();

      await expect
        .poll(() => readParkedResults(id))
        .toMatchObject({
          kind: "parked",
          results: {
            entries: [
              {
                kind: "files-not-downloaded",
                runAt: createdAt,
                files: ["record", "keys"],
                fallback: "write-failed",
                ...state,
              },
            ],
          },
        });

      app.render(createElement(ManagedRunSurface, { id }));
      await expect.element(heldFiles()).toBeInTheDocument();
      expect(offeredFiles()).toEqual([
        `alcove-record-${recordFileStamp(createdAt)}.json`,
        keysFile,
      ]);
      expect(app.container.textContent).toContain(
        "Not written to your folder. Check that the folder still exists",
      );
    },
  );

  test("is offered beside the failure where there was no folder for it", async () => {
    vi.stubGlobal("showDirectoryPicker", undefined);
    expectConsole("error", "Error: the channel dropped");
    stub.audit = await builtDisclosure({
      createdAt: CREATED_AT,
      outcome: "receipt-swap-terminated",
    });
    stub.fails = new Error("the channel dropped");
    await renderWith(undefined);
    await userEvent.upload(
      page.elementLocator(await inputFileField()),
      new File(["ssn\n"], "input.csv", { type: "text/csv" }),
    );

    await runToFailure();

    await expect.element(heldFiles()).toBeInTheDocument();
    expect(offeredFiles()).toEqual(RECORD_FILES);
    expect(JSON.parse(await takeFile(RECORD_FILES[0]))).toMatchObject({
      outcome: "receipt-swap-terminated",
    });
  });
});

describe("an attended run that completes after its page was left", () => {
  /** Leave the page while the run is under way, let the run complete, and
   * return the exchange's id once its results write has settled. */
  async function completeAfterLeaving(
    folder: FileSystemDirectoryHandle,
  ): Promise<string> {
    const id = await leaveThenComplete(folder);
    await expect.poll(() => stub.written).toBeDefined();
    await stub.written;
    return id;
  }

  /** Leave the page while the run is under way, then let the run complete. */
  async function leaveThenComplete(
    folder: FileSystemDirectoryHandle | undefined,
  ): Promise<string> {
    let release: () => void = () => undefined;
    stub.holdRun = new Promise((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      stub.started = resolve;
    });
    const { id } = await createManagedExchange(
      newExchange(
        folder === undefined ? {} : { workingDirectoryHandle: folder },
      ),
    );
    app.render(createElement(ManagedRunSurface, { id }));
    if (folder === undefined)
      await userEvent.upload(
        page.elementLocator(await inputFileField()),
        new File(["ssn\n"], "input.csv", { type: "text/csv" }),
      );
    const runButton = page.getByRole("button", { name: "Run exchange" });
    await expect.element(runButton).toBeEnabled();
    await runButton.click();
    await started;
    app.unmount();
    release();
    return id;
  }

  /** Open the exchange's page again and wait for the files it offers, once the
   * page has shown how the run ended. */
  async function offeredAtNextVisit(id: string): Promise<Array<string>> {
    app.render(createElement(ManagedRunSurface, { id }));
    await expect.element(heldFiles()).toBeInTheDocument();
    return offeredFiles();
  }

  /** The names of a run's record files, and then its keys. */
  function recordFileNames(createdAt: string): [string, string] {
    const stem = `alcove-record-${recordFileStamp(createdAt)}`;
    return [`${stem}.json`, `${stem}.keys.json`];
  }

  test("writes its results to the folder with its record", async () => {
    const createdAt = new Date().toISOString();
    const stem = `alcove-record-${recordFileStamp(createdAt)}`;
    stub.audit = await builtDisclosure({ createdAt });
    const folder = await opfsFolder("attended-completes-after-leaving");
    const error = vi.spyOn(log, "error");

    const id = await completeAfterLeaving(folder);

    expect(error).not.toHaveBeenCalled();
    const resultsFile = runResultsFileName(LABEL, createdAt);
    expect(await entryNames(folder)).toEqual([
      `${stem}.json`,
      `${stem}.keys.json`,
      resultsFile,
    ]);
    const written = await (await folder.getFileHandle(resultsFile)).getFile();
    expect(await written.text()).toBe(RESULTS_CSV);
    await flushPendingUpdates();
    expect(await readParkedResults(id)).toEqual({ kind: "none" });
    expect(unloadWouldBeConfirmed()).toBe(false);
  });

  test("offers results the folder did not take until the window closes, and asks before it does until they are downloaded", async () => {
    expectConsole("error", NAME_TAKEN);
    const createdAt = new Date().toISOString();
    stub.audit = await builtDisclosure({ createdAt });
    const folder = await opfsFolder("attended-results-refused-after-leaving");
    const resultsFile = runResultsFileName(LABEL, createdAt);
    await folder.getDirectoryHandle(resultsFile, { create: true });

    const id = await completeAfterLeaving(folder);

    await expect
      .poll(() => readParkedResults(id))
      .toEqual({
        kind: "parked",
        results: {
          version: PARKED_RESULTS_VERSION,
          entries: [
            {
              kind: "files-not-downloaded",
              runAt: createdAt,
              files: ["result"],
              fallback: "write-failed",
            },
          ],
        },
      });
    expect(unloadWouldBeConfirmed()).toBe(true);
    await seeCompletionAndLeave(id);
    expect(await offeredAtNextVisit(id)).toEqual([resultsFile]);
    await expect
      .element(page.getByRole("button", { name: "Run exchange" }))
      .toBeEnabled();
    // The note is for a visit that no longer has the files.
    expect(app.container.textContent).not.toContain("Not downloaded:");

    expect(await takeFile(resultsFile)).toBe(RESULTS_CSV);

    await expect
      .element(page.getByText("Downloaded", { exact: true }))
      .toBeInTheDocument();
    expect(unloadWouldBeConfirmed()).toBe(false);
    await expect.poll(() => readParkedResults(id)).toEqual({ kind: "none" });
    expect(offeredFiles()).toEqual([resultsFile]);
  });

  test("names every file the folder did not take in one note, and clears them with it", async () => {
    const createdAt = new Date().toISOString();
    const [recordFile, keysFile] = recordFileNames(createdAt);
    expectConsole("error", `Error: the folder already holds ${keysFile}`);
    expectConsole("error", NAME_TAKEN);
    expectConsole("error", NAME_TAKEN);
    stub.audit = await builtDisclosure({ createdAt });
    stub.signs = true;
    const folder = await opfsFolder("attended-all-refused-after-leaving");
    await folder.getFileHandle(keysFile, { create: true });
    for (const name of [
      runResultsFileName(LABEL, createdAt),
      runReceiptFileName(LABEL, createdAt),
    ])
      await folder.getDirectoryHandle(name, { create: true });

    const id = await completeAfterLeaving(folder);

    await expect
      .poll(() => readParkedResults(id))
      .toMatchObject({
        results: {
          entries: [
            {
              kind: "files-not-downloaded",
              runAt: createdAt,
              files: ["result", "record", "keys", "receipt"],
            },
          ],
        },
      });
    await seeCompletionAndLeave(id);
    expect(await offeredAtNextVisit(id)).toEqual([
      runResultsFileName(LABEL, createdAt),
      recordFile,
      keysFile,
      "alcove-receipt-stub.json",
    ]);
    const { href } =
      app.container.querySelector<HTMLAnchorElement>("a[download]") ??
      document.createElement("a");

    await page.getByRole("button", { name: "Clear what is kept here" }).click();
    await expect
      .element(page.getByText("Files not yet downloaded go too."))
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Clear these results" }).click();

    await expect.element(heldFiles()).not.toBeInTheDocument();
    expect(await readParkedResults(id)).toEqual({ kind: "none" });
    expect(unloadWouldBeConfirmed()).toBe(false);
    await expect(fetch(href)).rejects.toThrow();
  });

  test("offers every file of a run that had no folder", async () => {
    vi.stubGlobal("showDirectoryPicker", undefined);
    const createdAt = new Date().toISOString();
    stub.audit = await builtDisclosure({ createdAt });

    const id = await leaveThenComplete(undefined);

    await expect
      .poll(() => readParkedResults(id))
      .toMatchObject({ results: { entries: [{ runAt: createdAt }] } });
    await seeCompletionAndLeave(id);
    expect(await offeredAtNextVisit(id)).toEqual([
      runResultsFileName(LABEL, createdAt),
      ...recordFileNames(createdAt),
    ]);
  });

  test("writes its results where the folder refused its record, and offers the record", async () => {
    const createdAt = new Date().toISOString();
    const [recordFile, keysFile] = recordFileNames(createdAt);
    expectConsole("error", `Error: the folder already holds ${keysFile}`);
    stub.audit = await builtDisclosure({ createdAt });
    const folder = await opfsFolder("attended-refused-after-leaving");
    await folder.getFileHandle(keysFile, { create: true });

    const id = await completeAfterLeaving(folder);

    expect(await entryNames(folder)).toEqual([
      keysFile,
      runResultsFileName(LABEL, createdAt),
    ]);
    await seeCompletionAndLeave(id);
    expect(await offeredAtNextVisit(id)).toEqual([recordFile, keysFile]);
  });

  test("keeps a first run's files when the exchange is run again", async () => {
    vi.stubGlobal("showDirectoryPicker", undefined);
    const first = new Date(Date.now() - 1000).toISOString();
    const second = new Date().toISOString();
    stub.audit = await builtDisclosure({ createdAt: first });
    const id = await leaveThenComplete(undefined);
    await seeCompletionAndLeave(id);
    await offeredAtNextVisit(id);

    stub.holdRun = undefined;
    stub.audit = await builtDisclosure({ createdAt: second });
    await userEvent.upload(
      page.elementLocator(await inputFileField()),
      new File(["ssn\n"], "input.csv", { type: "text/csv" }),
    );
    await runToCompletion();

    // The completion screen offers the first run's files under its own.
    await expect.element(heldFiles()).toBeInTheDocument();
    expect(offeredFiles()).toEqual([
      RESULT_DOWNLOAD_NAME,
      ...recordFileNames(second),
      runResultsFileName(LABEL, first),
      ...recordFileNames(first),
    ]);

    app.unmount();
    expect(await offeredAtNextVisit(id)).toEqual([
      runResultsFileName(LABEL, first),
      ...recordFileNames(first),
      runResultsFileName(LABEL, second),
      ...recordFileNames(second),
    ]);
  });
});

describe("the heading of a finished run", () => {
  test("says the match count, once on the page, and takes the focus", async () => {
    const folder = await opfsFolder("attended-write-heading");
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await runToCompletion();

    const heading = page.getByRole("heading", { level: 1 });
    await expect
      .element(heading)
      .toHaveTextContent("Exchange complete - 1 matched record");
    await expect.element(heading).toHaveFocus();
    expect(app.container.textContent.split("Exchange complete")).toHaveLength(
      2,
    );
  });
});

describe("the heading of a finished count-only run", () => {
  test("names the count to a screen reader, and leaves showing it to the box below", async () => {
    stub.intersectionCount = 1847;
    const folder = await opfsFolder("attended-count-only-heading");
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await runToCompletion();

    const heading = page.getByRole("heading", { level: 1 });
    await expect
      .element(heading)
      .toHaveAccessibleName(/count only\s*\. 1,847 records in common\.$/);
    const shown = Array.from(heading.element().childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join("");
    expect(shown).toBe("Exchange complete - count only");
    const unseen = heading.element().querySelector("span");
    expect(unseen?.textContent).toBe(". 1,847 records in common.");
    expect(unseen?.getBoundingClientRect().width).toBeLessThanOrEqual(1);
  });
});

describe("an attended run whose surface is torn down during the folder write", () => {
  // A write already under way when the operator leaves still lands.
  async function tearDownDuringWrite(
    folder: FileSystemDirectoryHandle,
  ): Promise<string> {
    let release: () => void = () => undefined;
    stub.hold = new Promise((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      stub.started = resolve;
    });
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await runToCompletion();
    await started;
    await expect
      .element(page.getByText("Writing this run's files to", { exact: false }))
      .toBeInTheDocument();
    app.unmount();
    release();
    await stub.written;
    await flushPendingUpdates();
    return created.id;
  }

  test("completes the write", async () => {
    const folder = await opfsFolder("attended-write-torn-down");
    const error = vi.spyOn(log, "error");

    await tearDownDuringWrite(folder);

    expect(error).not.toHaveBeenCalled();
    const written = await (
      await folder.getFileHandle(runResultsFileName(LABEL, RUN_AT))
    ).getFile();
    expect(await written.text()).toBe(RESULTS_CSV);
  });

  test("offers results the folder did not take once the page is opened again", async () => {
    expectConsole("error", NAME_TAKEN);
    const folder = await opfsFolder("attended-write-torn-down-fails");
    const resultsFile = runResultsFileName(LABEL, RUN_AT);
    await folder.getDirectoryHandle(resultsFile, { create: true });

    const id = await tearDownDuringWrite(folder);

    expect(await stub.written).toMatchObject({ kind: "write-failed" });
    await seeCompletionAndLeave(id);
    app.render(createElement(ManagedRunSurface, { id }));
    await expect.element(heldFiles()).toBeInTheDocument();
    expect(offeredFiles()).toEqual([resultsFile]);
    expect(await takeFile(resultsFile)).toBe(RESULTS_CSV);
  });
});

describe("the files of a run on its completion screen", () => {
  test("have the browser ask before the window closes until each is downloaded or in the folder", async () => {
    vi.stubGlobal("showDirectoryPicker", undefined);
    const { id } = await createManagedExchange(newExchange());
    app.render(createElement(ManagedRunSurface, { id }));
    await userEvent.upload(
      page.elementLocator(await inputFileField()),
      new File(["ssn\n"], "input.csv", { type: "text/csv" }),
    );
    expect(unloadWouldBeConfirmed()).toBe(false);

    await runToCompletion();

    expect(unloadWouldBeConfirmed()).toBe(true);
    expect(await takeFile(RESULT_DOWNLOAD_NAME)).toBe(RESULTS_CSV);
    expect(unloadWouldBeConfirmed()).toBe(false);

    // A downloaded file is still offered after the screen is left.
    app.unmount();
    app.render(createElement(ManagedRunSurface, { id }));
    await expect.element(heldFiles()).toBeInTheDocument();
    expect(offeredFiles()).toEqual([runResultsFileName(LABEL, RUN_AT)]);
  });
});

describe("the completion screen while the folder write is under way", () => {
  // The run released its lock before its outputs reached the screen (the
  // stubbed driver here takes none), so the run-in-progress note beside the
  // updated backup reads the lock alone, and a lock held then is another run's.
  const updatedBackup = () =>
    page.getByRole("button", { name: "Download updated backup" });

  async function holdFolderWrite(): Promise<{
    id: string;
    releaseWrite: () => void;
  }> {
    let release: () => void = () => undefined;
    stub.hold = new Promise((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      stub.started = resolve;
    });
    const folder = await opfsFolder("attended-write-held");
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));
    await runToCompletion();
    await started;
    await expect
      .element(page.getByText("Writing this run's files to", { exact: false }))
      .toBeInTheDocument();
    return { id: created.id, releaseWrite: release };
  }

  test("with the lock free, offers the updated backup and downloads it", async () => {
    const { releaseWrite } = await holdFolderWrite();
    const downloads = captureDownloads();
    try {
      await expect.element(updatedBackup()).toBeEnabled();
      expect(page.getByText(RUN_IN_FLIGHT_EXPORT_NOTE).query()).toBe(null);
      await updatedBackup().click();
      await expect.poll(() => downloads.captured.length).toBe(1);
      await downloads.settled();
    } finally {
      downloads.restore();
      releaseWrite();
      await stub.written;
    }
  });

  test("with the lock held elsewhere, offers it beside the run-in-progress note, which goes once the lock is free", async () => {
    const { id, releaseWrite } = await holdFolderWrite();
    const releaseLock = await holdRunLockElsewhere(id);
    const downloads = captureDownloads();
    try {
      await expect
        .element(page.getByText(RUN_IN_FLIGHT_EXPORT_NOTE))
        .toBeInTheDocument();
      await expect.element(updatedBackup()).toBeEnabled();
      await updatedBackup().click();
      await expect.poll(() => downloads.captured.length).toBe(1);
      await downloads.settled();
    } finally {
      downloads.restore();
      releaseLock();
    }
    try {
      await expect
        .element(page.getByText(RUN_IN_FLIGHT_EXPORT_NOTE))
        .not.toBeInTheDocument();
    } finally {
      releaseWrite();
      await stub.written;
    }
  });
});

describe("a backup offered while a run's disclosure is not in the accounting", () => {
  const NOTICE = "The backup does not contain every disclosure";

  async function savedExchange(): Promise<string> {
    const folder = await opfsFolder("attended-backup-unfiled");
    const { id } = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    return id;
  }

  test("is stated on the page and on a finished run's screen", async () => {
    const id = await savedExchange();
    const { record } = await builtDisclosure({ createdAt: RUN_AT });
    await noteUnfiledDisclosureRun(id, record, RUN_AT);
    app.render(createElement(ManagedRunSurface, { id }));

    await expect
      .element(page.getByRole("button", { name: "Download a backup" }))
      .toBeInTheDocument();
    await expect.element(page.getByText(NOTICE)).toBeInTheDocument();

    await runToCompletion();

    await expect
      .element(page.getByRole("button", { name: "Download updated backup" }))
      .toBeInTheDocument();
    await expect.element(page.getByText(NOTICE)).toBeInTheDocument();
  });

  test("goes once the record is filed", async () => {
    const id = await savedExchange();
    const { record } = await builtDisclosure({ createdAt: RUN_AT });
    await noteUnfiledDisclosureRun(id, record, RUN_AT);
    app.render(createElement(ManagedRunSurface, { id }));
    await expect.element(page.getByText(NOTICE)).toBeInTheDocument();

    await page
      .getByRole("button", { name: /Add .* to the accounting/ })
      .click();

    await expect.element(page.getByText(NOTICE)).not.toBeInTheDocument();
  });

  test("is stated after a run that sent, stopped and could not file its record", async () => {
    expectConsole("error", "Error: the channel dropped");
    const id = await savedExchange();
    const disclosure = await builtDisclosure({ createdAt: RUN_AT });
    stub.audit = disclosure;
    stub.filed = false;
    stub.fails = new Error("the channel dropped");
    let release: () => void = () => undefined;
    stub.hold = new Promise((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      stub.started = resolve;
    });
    app.render(createElement(ManagedRunSurface, { id }));
    const backup = page.getByRole("button", { name: "Download a backup" });
    await expect.element(backup).toBeInTheDocument();
    await flushPendingUpdates();
    expect(app.container.textContent).not.toContain("every disclosure");

    await page.getByRole("button", { name: "Run exchange" }).click();
    await started;
    // The driver notes the run before it rejects.
    await noteUnfiledDisclosureRun(id, disclosure.record, RUN_AT);
    release();

    await expect
      .element(
        page.getByText(
          "Keep its record files, which are in the folder you chose",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("Note this run's time");
    await expect.element(backup).toBeInTheDocument();
    await expect.element(page.getByText(NOTICE)).toBeInTheDocument();
  });

  test("is not stated where every disclosure is filed", async () => {
    const id = await savedExchange();
    app.render(createElement(ManagedRunSurface, { id }));

    await expect
      .element(
        page.getByText("It also contains the accounting", { exact: false }),
      )
      .toBeInTheDocument();
    await flushPendingUpdates();
    expect(app.container.textContent).not.toContain("every disclosure");
  });
});

describe("an attended run whose results file the surface did not allocate", () => {
  test("logs that nothing was written to the folder, and writes nothing", async () => {
    stub.allocated = false;
    const error = vi.spyOn(log, "error").mockImplementation(() => undefined);
    const folder = await opfsFolder("attended-write-unallocated");
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: folder }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await runToCompletion();
    await flushPendingUpdates();

    expect(error).toHaveBeenCalledWith(
      `managed exchange ${created.id}: the run's results file was not built ` +
        `through this runtime's own allocation, so no results were written ` +
        `to the working folder`,
    );
    expect(stub.written).toBeUndefined();
    expect(app.container.textContent).not.toContain("folder you chose");
  });
});

describe("an attended run of an exchange holding no folder grant", () => {
  test("offers the download and says nothing of a folder", async () => {
    vi.stubGlobal("showDirectoryPicker", undefined);
    const created = await createManagedExchange(newExchange());
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await userEvent.upload(
      page.elementLocator(await inputFileField()),
      new File(["ssn\n"], "input.csv", { type: "text/csv" }),
    );

    await runToCompletion();

    await expect
      .element(page.getByRole("link", { name: /Download result/ }))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("folder you chose");
    expect(app.container.textContent).not.toContain("Not written");
  });
});
