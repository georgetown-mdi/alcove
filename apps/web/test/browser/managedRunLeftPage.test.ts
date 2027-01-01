/// <reference types="@vitest/browser-playwright/context" />

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  inject,
  test,
  vi,
} from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  DECLINE_TERMS_CHANGE_LABEL,
  TERMS_CHANGE_QUESTION_TITLE,
} from "@recurring/managedTermsChangeModel";
import {
  attendedRun,
  attendedRunsUnderWay,
  dropRunsOfRemovedExchange,
  heldRuns,
  resetAttendedRuns,
  stopAttendedRun,
} from "@recurring/attendedRuns";
import {
  clearManagedExchanges,
  createManagedExchange,
  deleteManagedExchange,
  getManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { parkRunResults, readParkedResults } from "@psi/parkedResultsStore";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { QuestionsOverPages } from "@components/QuestionsOverPages";
import { SavedExchanges } from "@recurring/SavedExchanges";
import { appShellUpdateHeldHere } from "@utils/appShellUpdateHold";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { managedWindowRunStage } from "@psi/managed/managedWindowRuns";

import { canReachServer } from "../utils/pspiFixtures.js";

import {
  MATCHING_INPUT_CSV,
  PARTNER_TERMS,
  createRecurringPartner,
} from "./recurringPartner";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectConsole } from "./expectedConsole";
import { storedText } from "./storedText";
import { untilAnswerable } from "./answerableQuestion";

import type * as AuthenticateExchange from "@psi/authenticateExchange";
import type * as ManagedRunDriver from "@psi/managed/managedRunDriver";
import type * as WorkingDirectory from "@psi/managed/managedWorkingDirectory";
import type { WebRTCEndpoint } from "@alcove/exchange-file/invitation";

/**
 * A run of a recurring exchange with a real partner, in real Chromium over the
 * standalone broker, whose page is left: nothing of it stops, at any point, no
 * file is lost, and no row reaches browser storage (docs/SECURITY_DESIGN.md,
 * "Results of a scheduled run at rest"). What does end a run is a stop, and the
 * removal of its exchange while it waits for the partner.
 */

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

// Where a test leaves the page: as the data exchange begins, as soon as the
// exchange with the partner is over, or while the results are being written.
// `refuse` has the folder take no results, and `sendingTermsRefusal` holds the
// run's refusal of its partner's terms until it resolves.
const points = vi.hoisted(() => ({
  exchanging: undefined as (() => void) | undefined,
  exchangeEnded: undefined as (() => void) | undefined,
  writing: undefined as (() => void) | undefined,
  sendingTermsRefusal: undefined as (() => Promise<void>) | undefined,
  refuse: false,
}));

vi.mock("@psi/authenticateExchange", async (importOriginal) => {
  const actual = await importOriginal<typeof AuthenticateExchange>();
  const { TERMS_CHANGE_NOT_ACCEPTED_REASON } =
    await import("@alcove/exchange/protocolSetup");
  return {
    ...actual,
    authenticateExchange: async (
      ...args: Parameters<typeof actual.authenticateExchange>
    ) => {
      const authenticated = await actual.authenticateExchange(...args);
      const { connection } = authenticated;
      const send = connection.send.bind(connection);
      connection.send = async (data) => {
        const { abortReasons } = data as { abortReasons?: Array<string> };
        if (abortReasons?.includes(TERMS_CHANGE_NOT_ACCEPTED_REASON))
          await points.sendingTermsRefusal?.();
        await send(data);
      };
      return authenticated;
    },
  };
});

vi.mock("@psi/managed/managedRunDriver", async (importOriginal) => {
  const actual = await importOriginal<typeof ManagedRunDriver>();
  return {
    ...actual,
    runManagedExchangeInBrowser: (
      config: ManagedRunDriver.ManagedRunDriverConfig,
    ) =>
      actual.runManagedExchangeInBrowser({
        ...config,
        options: {
          ...config.options,
          onDataExchangeStart: () => {
            config.options?.onDataExchangeStart?.();
            points.exchanging?.();
          },
        },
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
  points.exchanging = undefined;
  points.exchangeEnded = undefined;
  points.writing = undefined;
  points.sendingTermsRefusal = undefined;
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

/** Save an exchange and open its page. */
async function openPage(
  folder: FileSystemDirectoryHandle | undefined,
  side: "inviter" | "acceptor" = "acceptor",
): Promise<{ id: string; sharedSecret: string }> {
  const sharedSecret = generateSharedSecret();
  const { id } = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: endpoint,
      linkageTerms: PARTNER_TERMS,
      // So that the results file holds the row's own values.
      includeOwnColumns: "all",
    }),
    side,
    sharedSecret,
    ...(folder !== undefined && { workingDirectoryHandle: folder }),
  });
  showPage(id);
  return { id, sharedSecret };
}

/** Open a saved exchange's page, with the partner at its side of the run. */
async function openSavedExchange(
  folder: FileSystemDirectoryHandle | undefined,
): Promise<{ id: string; partnerAnswers: Promise<void> }> {
  const { id, sharedSecret } = await openPage(folder);
  return {
    id,
    partnerAnswers: partner.readThePayload(sharedSecret, "answers"),
  };
}

/** Show the exchange's page, in place of the page shown before. */
function showPage(id: string): void {
  app.render(createElement(ManagedRunSurface, { id }));
}

/** Show the list of saved exchanges, in place of the page shown before. */
function showList(): void {
  app.render(createElement(SavedExchanges));
}

const stopButton = () => page.getByRole("button", { name: "Stop this run" });
const runningNow = () => page.getByText("Running now.", { exact: true });
const clearButton = () =>
  page.getByRole("button", { name: "Clear what is kept here" });
const completion = () =>
  page.getByRole("heading", { name: "Exchange complete" });

/** Choose the input file, on a browser that can grant no folder. */
async function chooseInput(): Promise<void> {
  await expect
    .element(page.getByRole("heading", { name: "Choose your input file." }))
    .toBeInTheDocument();
  await userEvent.upload(
    page.elementLocator(
      document.querySelector('input[type="file"]') as HTMLElement,
    ),
    new File([MATCHING_INPUT_CSV], "input.csv", { type: "text/csv" }),
  );
}

/** Press Run with no partner there yet, and wait until the run holds the
 * exchange and waits. */
async function runUntilItWaits(id: string): Promise<void> {
  await pressRun();
  await expect.poll(() => managedWindowRunStage(id)).toBe("waiting");
}

async function runOver(id: string): Promise<void> {
  await expect
    .poll(() => attendedRunsUnderWay().includes(id), { timeout: 20_000 })
    .toBe(false);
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

    showPage(id);
    await expect.element(completion()).toBeInTheDocument();
    app.unmount();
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
    await parkRunResults(id, {
      kind: "results",
      runAt: "2026-06-01T12:00:00.000Z",
      fileName: "alcove-results.csv",
      csv: new Blob(["earlier"], { type: "text/csv" }),
    });
    await chooseInput();

    await pressRun();
    await partnerAnswers;
    await expect
      .element(page.getByRole("heading", { name: "Exchange complete" }), {
        timeout: 20_000,
      })
      .toBeInTheDocument();
    await expectNoRowStored();
    // The completion screen has no control that would clear the files it offers.
    expect(clearButton().query()).toBeNull();
    app.unmount();

    const offered = await offeredAtNextVisit(id);
    await expect.element(clearButton()).toBeInTheDocument();
    expect(
      [...offered.keys()].filter((name) => name !== "alcove-results.csv"),
    ).toEqual([
      expect.stringMatching(/^alcove-results-.*\.csv$/),
      expect.stringMatching(/^alcove-record-.*Z\.json$/),
      expect.stringMatching(/^alcove-record-.*\.keys\.json$/),
    ]);
    expect([...offered.values()][0]).toContain("LOVELACE");
    await expectNoRowStored();
  },
);

const reachable = async (): Promise<boolean> => canReachServer(hostString);
const unreachable = `PeerJS coordination server at ${hostString} unreachable`;

test(
  "a page left while the run waits: the run meets the partner who comes later, and both complete",
  { timeout: 120_000 },
  async (ctx) => {
    if (!(await reachable())) return ctx.skip(unreachable);
    const { id, sharedSecret } = await openPage(await folderWithInput());
    await runUntilItWaits(id);

    showList();
    await expect.element(runningNow()).toBeInTheDocument();
    showPage(id);
    await expect.element(stopButton()).toBeInTheDocument();
    showList();
    await partner.run(sharedSecret);

    await expectSucceeded(id);
    await expect.element(runningNow()).not.toBeInTheDocument();
    showPage(id);
    await expect.element(completion()).toBeInTheDocument();
    await expectNoRowStored();
  },
);

test(
  "a page left while the run exchanges: both complete, and the return shows how it ended",
  { timeout: 120_000 },
  async (ctx) => {
    if (!(await reachable())) return ctx.skip(unreachable);
    points.exchanging = showList;
    const { id, sharedSecret } = await openPage(await folderWithInput());
    let atThePartner = "";
    const partnerRun = partner.run(sharedSecret, async () => {
      await expect.element(runningNow()).toBeInTheDocument();
      showPage(id);
      await expect.element(stopButton()).toBeInTheDocument();
      atThePartner = app.container.textContent;
      showList();
    });
    await pressRun();
    await partnerRun;

    expect(atThePartner).toContain("Keep this tab open");
    await expectSucceeded(id);
    showPage(id);
    await expect.element(completion()).toBeInTheDocument();
    await expectNoRowStored();
  },
);

test(
  "a stop while the run waits ends it and records nothing",
  { timeout: 60_000 },
  async (ctx) => {
    if (!(await reachable())) return ctx.skip(unreachable);
    const { id } = await openPage(await folderWithInput());
    await runUntilItWaits(id);
    showList();
    showPage(id);

    await stopButton().click();

    await expect
      .element(page.getByText("This run was stopped"))
      .toBeInTheDocument();
    await expect.element(stopButton()).not.toBeInTheDocument();
    await runOver(id);
    expect(await getManagedExchange(id)).not.toHaveProperty("lastRun");
  },
);

test(
  "a stop while the run exchanges ends the partner's run too, and says what may have been sent",
  { timeout: 120_000 },
  async (ctx) => {
    if (!(await reachable())) return ctx.skip(unreachable);
    const { id, sharedSecret } = await openPage(await folderWithInput());
    const partnerRun = partner.run(sharedSecret, async () => {
      await stopButton().click();
      await runOver(id);
    });
    const ended = expect(partnerRun).rejects.toThrow();
    await pressRun();

    await ended;
    await expect
      .element(page.getByText("You stopped this run"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Some of your columns may have been sent."))
      .toBeInTheDocument();
    expect((await getManagedExchange(id))?.lastRun).toMatchObject({
      outcome: "failed",
      failureKind: "cancelled",
    });
  },
);

describe.each(["inviter", "acceptor"] as const)(
  "an exchange removed while its run waits, as the %s",
  (side) => {
    const partnerSide = side === "inviter" ? "acceptor" : "inviter";

    async function expectNothingLeft(id: string): Promise<void> {
      await runOver(id);
      await flushPendingUpdates();
      expect(attendedRun(id)).toBeUndefined();
      expect(heldRuns(id)).toEqual([]);
      expect(await getManagedExchange(id)).toBeUndefined();
      expect(await storedText()).not.toContain(id);
    }

    test(
      "sends the partner its key exchange where it is not removed",
      { timeout: 60_000 },
      async (ctx) => {
        if (!(await reachable())) return ctx.skip(unreachable);
        const { id, sharedSecret } = await openPage(
          await folderWithInput(),
          side,
        );
        await runUntilItWaits(id);
        const heard = partner.hearKeyExchange(sharedSecret, partnerSide);
        await heard.ended;
        expect(heard.messages.length).toBeGreaterThan(0);
        partner.close();
        await runOver(id);
      },
    );

    test(
      "on the list in this window, ends the run before the partner comes",
      { timeout: 60_000 },
      async (ctx) => {
        if (!(await reachable())) return ctx.skip(unreachable);
        const { id, sharedSecret } = await openPage(
          await folderWithInput(),
          side,
        );
        await runUntilItWaits(id);
        showList();
        await page
          .getByRole("button", { name: "Remove: Riverbend quarterly" })
          .click();
        await expect
          .element(
            page.getByText(
              "A run of this exchange is waiting for your partner. Removing the exchange stops it.",
            ),
          )
          .toBeInTheDocument();
        await page.getByRole("button", { name: "Remove", exact: true }).click();
        await expectNothingLeft(id);

        const heard = partner.hearKeyExchange(sharedSecret, partnerSide);
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        expect(heard.opened).toBe(false);
        expect(heard.messages).toEqual([]);
      },
    );

    test(
      "in another window, sends the partner nothing once it comes",
      { timeout: 60_000 },
      async (ctx) => {
        if (!(await reachable())) return ctx.skip(unreachable);
        const { id, sharedSecret } = await openPage(
          await folderWithInput(),
          side,
        );
        await runUntilItWaits(id);
        // All that reaches this window of a removal in another one.
        await deleteManagedExchange(id);
        const pageLeft = side === "inviter";
        if (pageLeft) app.unmount();
        expectConsole("error", /has no stored copy this device can run/);

        const heard = partner.hearKeyExchange(sharedSecret, partnerSide);
        await heard.ended;

        expect(heard.opened).toBe(true);
        expect(heard.messages).toEqual([]);
        await runOver(id);
        // No failure is kept that no page will show, which would hold an update
        // of the app back.
        expect(appShellUpdateHeldHere()).toBe(false);
        if (pageLeft) showPage(id);
        await expect
          .element(page.getByRole("heading", { name: "Exchange not found" }))
          .toBeInTheDocument();
        await expectNothingLeft(id);
      },
    );
  },
);

test(
  "an exchange removed while its run exchanges: the run goes on with the partner, and leaves nothing here",
  { timeout: 120_000 },
  async (ctx) => {
    if (!(await reachable())) return ctx.skip(unreachable);
    vi.stubGlobal("showDirectoryPicker", undefined);
    const { id, sharedSecret } = await openPage(undefined);
    await chooseInput();
    const partnerRun = partner.run(sharedSecret, async () => {
      await deleteManagedExchange(id);
      dropRunsOfRemovedExchange(id, false);
      app.unmount();
    });
    await pressRun();

    await partnerRun;
    await runOver(id);
    await flushPendingUpdates();
    expect(heldRuns(id)).toEqual([]);
    const stored = await storedText();
    expect(stored).not.toContain(id);
    for (const value of ROW_VALUES) expect(stored).not.toContain(value);
  },
);

test(
  "a removal that said it stops the run ends one that met its partner since",
  { timeout: 120_000 },
  async (ctx) => {
    if (!(await reachable())) return ctx.skip(unreachable);
    const { id, sharedSecret } = await openPage(await folderWithInput());
    let stageAsRemoved: string | undefined;
    points.exchanging = () => {
      stageAsRemoved = managedWindowRunStage(id);
      void deleteManagedExchange(id);
      dropRunsOfRemovedExchange(id, true);
    };
    const ended = expect(partner.run(sharedSecret)).rejects.toThrow();
    await pressRun();

    await ended;
    expect(stageAsRemoved).toBe("exchanging");
    await expect.poll(() => managedWindowRunStage(id)).toBeUndefined();
    await flushPendingUpdates();
    expect(heldRuns(id)).toEqual([]);
    expect(await storedText()).not.toContain(id);
  },
);

/** Run an exchange whose partner's terms differ, and return its id once the run
 * asks about them. */
async function runUntilItAsksAboutTerms(): Promise<string> {
  const sharedSecret = generateSharedSecret();
  const { id } = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: endpoint,
      linkageTerms: {
        ...PARTNER_TERMS,
        linkageKeys: PARTNER_TERMS.linkageKeys.slice(1),
      },
    }),
    side: "inviter",
    sharedSecret,
    workingDirectoryHandle: await folderWithInput(),
  });
  app.render([
    createElement(ManagedRunSurface, { id, key: "page" }),
    createElement(QuestionsOverPages, { key: "questions" }),
  ]);
  void partner.sendTermsFirst(sharedSecret).catch(() => undefined);
  await pressRun();
  await expect
    .element(page.getByRole("dialog", { name: TERMS_CHANGE_QUESTION_TITLE }), {
      timeout: 20_000,
    })
    .toBeInTheDocument();
  return id;
}

describe("a run that asks about its partner's terms", () => {
  test("is recorded as cancelled where it is stopped as it asks", async () => {
    const id = await runUntilItAsksAboutTerms();
    await expect
      .element(page.getByRole("dialog").getByText("Added", { exact: true }))
      .toBeInTheDocument();

    // The dialog covers the page's own stop control.
    stopAttendedRun(id);

    await runOver(id);
    await expect
      .element(page.getByText("You stopped this run", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(
        page
          .getByText(
            "No linkage key or payload was sent. Your partner may have your terms and record count.",
          )
          .first(),
      )
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("may have been sent");
    expect(page.getByRole("dialog").query()).toBeNull();
    const stored = await getManagedExchange(id);
    expect(stored?.lastRun).toMatchObject({
      outcome: "failed",
      failureKind: "cancelled",
      stoppedAtTerms: true,
    });
    expect(stored?.rotationInFlightSince).toBeUndefined();
  });

  test("is recorded as a terms change where the person declines them", async () => {
    const id = await runUntilItAsksAboutTerms();
    await untilAnswerable();

    await page
      .getByRole("button", { name: DECLINE_TERMS_CHANGE_LABEL })
      .click();

    await runOver(id);
    await expect
      .poll(async () => (await getManagedExchange(id))?.lastRun)
      .toMatchObject({ outcome: "failed", failureKind: "terms-change" });
  });

  test("is recorded as a terms change where it is stopped after the person declines them", async () => {
    let release: (() => void) | undefined;
    points.sendingTermsRefusal = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const id = await runUntilItAsksAboutTerms();
    await untilAnswerable();
    await page
      .getByRole("button", { name: DECLINE_TERMS_CHANGE_LABEL })
      .click();
    await expect.poll(() => release).toBeDefined();

    await stopButton().click();
    release?.();

    await runOver(id);
    await expect
      .poll(async () => (await getManagedExchange(id))?.lastRun)
      .toMatchObject({ outcome: "failed", failureKind: "terms-change" });
    await expect
      .element(
        page.getByText("and this run did not take theirs on", { exact: false }),
      )
      .toBeInTheDocument();
    expect(
      page.getByText("You stopped this run", { exact: true }).query(),
    ).toBeNull();
  });
});
