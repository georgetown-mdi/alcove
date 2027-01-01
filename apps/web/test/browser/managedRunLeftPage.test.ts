/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, expect, inject, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { parkRunResults, readParkedResults } from "@psi/parkedResultsStore";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { resetAttendedRuns } from "@recurring/attendedRuns";

import { canReachServer } from "../utils/pspiFixtures.js";

import {
  MATCHING_INPUT_CSV,
  PARTNER_TERMS,
  createRecurringPartner,
} from "./recurringPartner";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectConsole } from "./expectedConsole";
import { storedText } from "./storedText";

import type * as ManagedRunDriver from "@psi/managed/managedRunDriver";
import type * as WorkingDirectory from "@psi/managed/managedWorkingDirectory";
import type { WebRTCEndpoint } from "@alcove/exchange-file/invitation";

/**
 * A run of a recurring exchange with a real partner, in real Chromium over the
 * standalone broker, whose page is left once the exchange is over: nothing of it
 * stops, no file is lost, and no row reaches browser storage
 * (docs/SECURITY_DESIGN.md, "Results of a scheduled run at rest").
 */

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

// Where a test leaves the page: as soon as the exchange with the partner is
// over, or while the results are being written. `refuse` has the folder take no
// results.
const points = vi.hoisted(() => ({
  exchangeEnded: undefined as (() => void) | undefined,
  writing: undefined as (() => void) | undefined,
  refuse: false,
}));

vi.mock("@psi/managed/managedRunDriver", async (importOriginal) => {
  const actual = await importOriginal<typeof ManagedRunDriver>();
  return {
    ...actual,
    runManagedExchangeInBrowser: (
      config: ManagedRunDriver.ManagedRunDriverConfig,
    ) =>
      actual.runManagedExchangeInBrowser({
        ...config,
        onExchangeEnded: () => {
          config.onExchangeEnded?.();
          points.exchangeEnded?.();
        },
      }),
  };
});

vi.mock("@psi/managed/managedWorkingDirectory", async (importOriginal) => {
  const actual = await importOriginal<typeof WorkingDirectory>();
  return {
    ...actual,
    writeRunResultsToWorkingFolder: async (
      ...args: Parameters<typeof actual.writeRunResultsToWorkingFolder>
    ) => {
      points.writing?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
      return points.refuse
        ? {
            kind: "write-failed",
            error: new Error("the folder refused the results"),
          }
        : actual.writeRunResultsToWorkingFolder(...args);
    },
  };
});

const brokerPort = inject("signalingBrokerPort") ?? 0;
const hostString = `http://127.0.0.1:${String(brokerPort)}`;
const endpoint: WebRTCEndpoint = {
  channel: "webrtc",
  host: "127.0.0.1",
  port: brokerPort,
  path: "/api/",
};

/** Values of the matched row, which only a results file may hold. */
const ROW_VALUES = ["LOVELACE", "536221234"];
const FOLDER_NAME = "left-page";

const app = createAppMount();
const partner = createRecurringPartner(endpoint);

beforeEach(async () => {
  await clearManagedExchanges();
  // A loopback host candidate connects the two parties; no STUN server is asked.
  const DirectConnection = window.RTCPeerConnection;
  vi.stubGlobal(
    "RTCPeerConnection",
    class extends DirectConnection {
      constructor(configuration?: RTCConfiguration) {
        super({ ...configuration, iceServers: [] });
      }
    },
  );
});

afterEach(async () => {
  points.exchangeEnded = undefined;
  points.writing = undefined;
  points.refuse = false;
  await flushPendingUpdates();
  app.unmount();
  resetAttendedRuns();
  partner.close();
  vi.unstubAllGlobals();
  await clearManagedExchanges();
  const root = await navigator.storage.getDirectory();
  await root
    .removeEntry(FOLDER_NAME, { recursive: true })
    .catch(() => undefined);
});

async function folderWithInput(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(FOLDER_NAME, { create: true });
  const file = await folder.getFileHandle(MANAGED_INPUT_FILE_NAME, {
    create: true,
  });
  const writable = await file.createWritable();
  await writable.write(MATCHING_INPUT_CSV);
  await writable.close();
  return folder;
}

/** Open a saved exchange's page, with the partner at its side of the run. */
async function openSavedExchange(
  folder: FileSystemDirectoryHandle | undefined,
): Promise<{ id: string; partnerAnswers: Promise<void> }> {
  const sharedSecret = generateSharedSecret();
  const { id } = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: endpoint,
      linkageTerms: PARTNER_TERMS,
      // So that the results file holds the row's own values.
      includeOwnColumns: "all",
    }),
    side: "acceptor",
    sharedSecret,
    ...(folder !== undefined && { workingDirectoryHandle: folder }),
  });
  app.render(createElement(ManagedRunSurface, { id }));
  return {
    id,
    partnerAnswers: partner.readThePayload(sharedSecret, "answers"),
  };
}

async function pressRun(): Promise<void> {
  const runButton = page.getByRole("button", { name: "Run exchange" });
  await expect.element(runButton).toBeEnabled();
  await runButton.click();
}

/** What the run's own bookkeeping says of it, once it has. */
async function expectSucceeded(id: string): Promise<void> {
  await expect
    .poll(async () => (await getManagedExchange(id))?.lastRun, {
      timeout: 20_000,
    })
    .toMatchObject({ outcome: "succeeded" });
}

/** What the results file in `folder` holds, empty until there is one. */
async function resultsIn(folder: FileSystemDirectoryHandle): Promise<string> {
  for await (const name of folder.keys())
    if (/^alcove-results-.*\.csv$/.test(name))
      return (await (await folder.getFileHandle(name)).getFile()).text();
  return "";
}

/** The files the exchange's page offers, by name, as their text. */
async function offeredAtNextVisit(id: string): Promise<Map<string, string>> {
  app.render(createElement(ManagedRunSurface, { id }));
  await expect
    .element(page.getByRole("heading", { name: "Files from your runs" }))
    .toBeInTheDocument();
  const offered = new Map<string, string>();
  for (const link of app.container.querySelectorAll<HTMLAnchorElement>(
    "a[download]",
  ))
    offered.set(link.download, await (await fetch(link.href)).text());
  return offered;
}

async function expectNoRowStored(): Promise<void> {
  const stored = await storedText();
  // The scan reads the stores the exchange itself is in.
  expect(stored).toContain("Riverbend quarterly");
  for (const value of ROW_VALUES) expect(stored).not.toContain(value);
}

test("the scan of browser storage finds a row a scheduled run keeps there", async () => {
  const { id } = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: endpoint,
      linkageTerms: PARTNER_TERMS,
    }),
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
  });
  await parkRunResults(id, {
    kind: "results",
    runAt: new Date().toISOString(),
    fileName: "alcove-results.csv",
    csv: new Blob([MATCHING_INPUT_CSV], { type: "text/csv" }),
  });

  const stored = await storedText();

  for (const value of ROW_VALUES) expect(stored).toContain(value);
});

test(
  "a page left as the exchange ends: the run finishes, and its files reach the folder",
  { timeout: 120_000 },
  async (ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    const folder = await folderWithInput();
    const left = new Promise<void>((resolve) => {
      points.exchangeEnded = () => {
        app.unmount();
        resolve();
      };
    });
    const { id, partnerAnswers } = await openSavedExchange(folder);

    await pressRun();
    await partnerAnswers;
    await left;
    await expectSucceeded(id);

    await expect.poll(() => resultsIn(folder)).toContain("LOVELACE");
    await flushPendingUpdates();
    expect(await readParkedResults(id)).toEqual({ kind: "none" });
    await expectNoRowStored();
  },
);

test(
  "a page left while the files are written: results the folder refused are offered at its next visit",
  { timeout: 120_000 },
  async (ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    expectConsole("error", "Error: the folder refused the results");
    points.refuse = true;
    const left = new Promise<void>((resolve) => {
      points.writing = () => {
        app.unmount();
        resolve();
      };
    });
    const { id, partnerAnswers } = await openSavedExchange(
      await folderWithInput(),
    );

    await pressRun();
    await partnerAnswers;
    await left;
    await expect
      .poll(() => readParkedResults(id))
      .toMatchObject({
        results: {
          entries: [{ kind: "files-not-downloaded", files: ["result"] }],
        },
      });
    await expectNoRowStored();

    const offered = await offeredAtNextVisit(id);
    expect(offered.size).toBe(1);
    expect([...offered.values()][0]).toContain("LOVELACE");
    await expectSucceeded(id);
    await expectNoRowStored();
  },
);

test(
  "a page left after the completion screen: every file is offered at its next visit",
  { timeout: 120_000 },
  async (ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    vi.stubGlobal("showDirectoryPicker", undefined);
    const { id, partnerAnswers } = await openSavedExchange(undefined);
    await expect
      .element(page.getByRole("heading", { name: "Choose your input file." }))
      .toBeInTheDocument();
    await userEvent.upload(
      page.elementLocator(
        document.querySelector('input[type="file"]') as HTMLElement,
      ),
      new File([MATCHING_INPUT_CSV], "input.csv", { type: "text/csv" }),
    );

    await pressRun();
    await partnerAnswers;
    await expect
      .element(page.getByRole("heading", { name: "Exchange complete" }), {
        timeout: 20_000,
      })
      .toBeInTheDocument();
    await expectNoRowStored();
    app.unmount();

    const offered = await offeredAtNextVisit(id);
    expect([...offered.keys()]).toEqual([
      expect.stringMatching(/^alcove-results-.*\.csv$/),
      expect.stringMatching(/^alcove-record-.*Z\.json$/),
      expect.stringMatching(/^alcove-record-.*\.keys\.json$/),
    ]);
    expect([...offered.values()][0]).toContain("LOVELACE");
    await expectNoRowStored();
  },
);
