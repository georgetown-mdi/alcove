/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  KEPT_FILES_ABOVE_NOTE,
  PARKED_RESULTS_RETENTION_NOTE,
} from "@recurring/parkedResultsModel";
import { PARKED_RESULTS_VERSION, runResultsFileName } from "@psi/parkedResults";
import { beginAttendedRun, resetAttendedRuns } from "@recurring/attendedRuns";
import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  putManagedExchange,
  recordManagedExchangeLastRun,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { STANDING_CONDITION_CLEAR_LABEL } from "@recurring/managedStandingConditionModel";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { dateTimeLabel } from "@psi/formatting";
import { failedRun } from "@psi/managed/managedRunRotate";
import { readParkedResults } from "@psi/parkedResultsStore";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { captureDownloads } from "./captureDownloads";

import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { ParkedResultsRead } from "@psi/parkedResultsStore";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/** A stored record narrowed to the runnable shape these fixtures all have: every
 * record here is created with a shared secret, and the export, hand-off, and run
 * paths take the record type that holds one. */
async function createRunnableExchange(
  fields: Parameters<typeof createManagedExchange>[0],
): Promise<RunnableManagedExchangeRecord> {
  return runnableManagedExchangeOrRefuse(await createManagedExchange(fields));
}

// How the run surface drives the parked-results read it owns: what the section
// shows while a read is in flight, and that the retry offered where the store did
// not answer reaches the store again. The read's own classification
// is the store suite's; the store module is stubbed here because a read that
// hangs, and one that never reaches the store, are states real IndexedDB will
// not produce on demand.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// Only the read the surface drives is stubbed; the rest of the module stays real.
vi.mock("@psi/parkedResultsStore", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readParkedResults: vi.fn(),
}));

const reads = vi.mocked(readParkedResults);

const RUN_AT = "2026-03-01T09:00:00.000Z";

/** The label the parked results file names are built from. */
const RESULTS_LABEL = "Riverbend quarterly";

/** The bytes a parked run's results hold, asserted back out of the download. */
const RESULTS_CSV = "id,county\nA-19,Riverbend\n";

/** A promise the test settles itself, standing in for a read still in flight. */
function deferredRead(): {
  promise: Promise<ParkedResultsRead>;
  resolve: (read: ParkedResultsRead) => void;
} {
  let settle: ((read: ParkedResultsRead) => void) | undefined;
  const promise = new Promise<ParkedResultsRead>((resolveWith) => {
    settle = resolveWith;
  });
  if (settle === undefined)
    throw new Error("the promise executor did not run synchronously");
  return { promise, resolve: settle };
}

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

/** One run's results, waiting to be collected. */
function parked(): ParkedResultsRead {
  return {
    kind: "parked",
    results: {
      version: PARKED_RESULTS_VERSION,
      entries: [
        {
          kind: "results",
          runAt: RUN_AT,
          fileName: runResultsFileName(RESULTS_LABEL, RUN_AT),
          csv: new Blob([RESULTS_CSV], { type: "text/csv" }),
          matchedRecordCount: 1,
        },
      ],
    },
  };
}

const app = createAppMount();

beforeEach(async () => {
  reads.mockReset();
  // The standing answer behind each test's own queued ones, so a read the test
  // did not stage lands as a state rather than as an undefined the effect calls
  // `.then` on.
  reads.mockResolvedValue({ kind: "none" });
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
});

/**
 * A read that never reached the store leaves the operator with no way back to it
 * short of leaving the page, which for this surface means ending a run. The retry
 * reads again in place, and the section returns to its in-flight state so the
 * notice does not sit under a button that looks like it did nothing.
 */
describe("a re-read of the parked results", () => {
  test("reaches the store again and replaces the transient notice while it runs", async () => {
    const created = await createRunnableExchange(newExchange());
    const afterRetry = deferredRead();
    reads.mockResolvedValue({ kind: "unavailable" });

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(page.getByRole("button", { name: "Try reading them again" }))
      .toBeInTheDocument();
    // The click can also bring the window into focus, which reads the store of
    // its own accord, so every read from here has the one answer.
    reads.mockReset().mockReturnValue(afterRetry.promise);
    await page.getByRole("button", { name: "Try reading them again" }).click();

    await expect
      .element(
        page.getByText("Reading what this browser kept for you", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Try reading them again" }).query(),
    ).toBeNull();

    afterRetry.resolve(parked());

    // The second read's own answer, so the retry read the store rather than
    // re-rendering the first read's verdict.
    await expect
      .element(page.getByText("1 matched record", { exact: false }))
      .toBeInTheDocument();
    expect(reads).toHaveBeenCalled();
  });
});

describe("what needs action, at the top of the page", () => {
  const DAY_MS = 86_400_000;
  const EXPIRED_TITLE = "This exchange needs a fresh invitation";
  const files = () => page.getByRole("heading", { name: FILES_HEADING });
  const FILES_HEADING = "Files from your runs";
  const runButton = () => page.getByRole("button", { name: "Run exchange" });
  const mint = () =>
    page.getByRole("button", { name: "Create a fresh invitation" });
  const expiry = (fromNow: number) =>
    new Date(Date.now() + fromNow).toISOString();

  /** Assert that each of `parts` stands on the page before the next. */
  function expectInOrder(...parts: ReadonlyArray<Element>): void {
    parts.slice(1).forEach((part, index) => {
      expect(
        parts[index].compareDocumentPosition(part) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });
  }

  function holdFiles(id: string): void {
    const run = beginAttendedRun(id);
    run.hold({
      runAt: expiry(-DAY_MS),
      stopped: false,
      toFolder: [],
      onScreen: false,
      files: [
        {
          kind: "result",
          fileName: "held.csv",
          url: URL.createObjectURL(new Blob(["x"])),
        },
      ],
    });
    run.end();
  }

  afterEach(resetAttendedRuns);

  test("offers the files a run left here above the run control, and leaves the rest below", async () => {
    const read = parked();
    if (read.kind !== "parked") throw new Error("nothing parked");
    reads.mockResolvedValue({
      kind: "parked",
      results: {
        ...read.results,
        entries: [
          { kind: "storage-refused", runAt: "2026-02-22T09:00:00.000Z" },
          ...read.results.entries,
        ],
      },
    });
    const { id } = await createRunnableExchange(newExchange());
    app.render(createElement(ManagedRunSurface, { id }));

    await expect.element(files()).toBeInTheDocument();
    const earlier = page
      .getByRole("heading", { name: "Results from earlier runs" })
      .element();
    const download = page.getByRole("button", {
      name: `Download result: ${runResultsFileName(RESULTS_LABEL, RUN_AT)}`,
    });
    const refused = page.getByText("would not store", { exact: false });
    expectInOrder(
      files().element(),
      download.element(),
      page.getByText(/^Kept until /).element(),
      runButton().element(),
      earlier,
      page.getByText(PARKED_RESULTS_RETENTION_NOTE).element(),
      page.getByText(KEPT_FILES_ABOVE_NOTE).element(),
      refused.element(),
      page.getByRole("button", { name: "Clear what is kept here" }).element(),
    );

    const downloads = captureDownloads();
    try {
      await download.click();
      await downloads.settled();
      expect(downloads.captured).toEqual([
        {
          fileName: runResultsFileName(RESULTS_LABEL, RUN_AT),
          text: RESULTS_CSV,
        },
      ]);
    } finally {
      downloads.restore();
    }
  });

  test.each([
    ["inviter", "Re-invite your partner.", 1],
    ["acceptor", "Ask your partner to re-invite.", 0],
  ] as const)(
    "tells the %s that the secret expired in place of the run control",
    async (side, lead, mints) => {
      const expires = expiry(-DAY_MS);
      const { id } = await createRunnableExchange(
        newExchange({ side, expires }),
      );
      app.render(createElement(ManagedRunSurface, { id }));

      const notice = page.getByLabelText(EXPIRED_TITLE);
      await expect
        .element(notice)
        .toMatchTextContent(
          `The shared secret expired ${dateTimeLabel(new Date(expires))}.`,
        );
      await expect.element(notice).toHaveAttribute("role", "status");
      await expect.element(page.getByText(lead)).toBeInTheDocument();
      expect(mint().elements()).toHaveLength(mints);
      expect(runButton().query()).toBeNull();
      expect(
        page.getByText("Choose this exchange's folder.").query(),
      ).toBeNull();
      expect(
        page.getByText("without a new invitation", { exact: false }).query(),
      ).toBeNull();
    },
  );

  test("brings the run control back once a fresh invitation is made", async () => {
    const { id } = await createRunnableExchange(
      newExchange({ expires: expiry(-DAY_MS), tokenMaxAgeDays: 30 }),
    );
    app.render(createElement(ManagedRunSurface, { id }));
    await mint().click();
    await expect
      .element(page.getByText("Send this fresh invitation."))
      .toHaveFocus();
    await expect.element(runButton()).toBeInTheDocument();
    expect(page.getByLabelText(EXPIRED_TITLE).query()).toBeNull();
  });

  /** An exchange whose secret expired after a run failed as `kind`. */
  async function expiredAfterFailure(
    kind: "auth" | "storage",
    side: NewManagedExchange["side"] = "inviter",
  ): Promise<string> {
    const { id } = await createRunnableExchange(
      newExchange({ side, expires: expiry(DAY_MS) }),
    );
    const at = Date.now() - 60_000;
    await recordManagedExchangeLastRun(id, failedRun(at, "failed", kind), at);
    const stored = await getManagedExchange(id);
    if (stored === undefined) throw new Error("the exchange is not stored");
    await putManagedExchange({ ...stored, expires: expiry(-DAY_MS) });
    return id;
  }

  test.each([
    ["inviter", "Yes, they confirmed it", "Re-invite your partner.", 1],
    ["inviter", "No, or I'm not sure", "Re-invite your partner.", 1],
    ["acceptor", "Yes, they confirmed it", "Ask your partner to re-invite.", 0],
    ["acceptor", "No, or I'm not sure", "Ask your partner to re-invite.", 0],
  ] as const)(
    "holds the %s's step for a fresh invitation until the question of a failed run is answered: %s",
    async (side, answer, lead, mints) => {
      const id = await expiredAfterFailure("auth", side);
      app.render(createElement(ManagedRunSurface, { id }));
      const steps = page.getByText(lead, { exact: true });
      const reply = page.getByRole("button", { name: answer });
      await expect.element(reply).toBeInTheDocument();
      await expect
        .element(page.getByLabelText(EXPIRED_TITLE))
        .toMatchTextContent("The shared secret expired");
      expect(mint().elements()).toHaveLength(0);
      expect(steps.elements()).toHaveLength(0);

      await reply.click();
      await expect.element(steps).toBeInTheDocument();
      await flushPendingUpdates();
      expect(steps.elements()).toHaveLength(1);
      expect(mint().elements()).toHaveLength(mints);
      await expect
        .element(page.getByLabelText(EXPIRED_TITLE))
        .toBeInTheDocument();
    },
  );

  test("offers one re-invite beside a standing condition that has its own", async () => {
    const id = await expiredAfterFailure("storage");
    app.render(createElement(ManagedRunSurface, { id }));
    await expect
      .element(page.getByLabelText(EXPIRED_TITLE))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", { name: STANDING_CONDITION_CLEAR_LABEL }),
      )
      .toBeInTheDocument();
    expect(mint().elements()).toHaveLength(1);
  });

  test("leaves the page as it is when the secret expires while it is open", async () => {
    const expires = expiry(1_500);
    const { id } = await createRunnableExchange(newExchange({ expires }));
    app.render(createElement(ManagedRunSurface, { id }));
    await expect.element(runButton()).toBeInTheDocument();
    // The schedule section reads the clock at each render, so its past tense
    // shows that the page was rendered again after the secret expired.
    await expect
      .poll(
        () => {
          window.dispatchEvent(new Event("focus"));
          return app.container.textContent;
        },
        { timeout: 10_000 },
      )
      .toContain("The shared secret expired ");
    expect(page.getByLabelText(EXPIRED_TITLE).query()).toBeNull();
    await expect.element(runButton()).toBeInTheDocument();
  });

  test("puts the expired secret, the kept results and the held files in that order under one heading", async () => {
    reads.mockResolvedValue(parked());
    const { id } = await createRunnableExchange(
      newExchange({ expires: expiry(-DAY_MS) }),
    );
    holdFiles(id);
    app.render(createElement(ManagedRunSurface, { id }));
    await expect
      .element(page.getByLabelText(EXPIRED_TITLE))
      .toBeInTheDocument();
    await expect.element(page.getByText(/^Kept until /)).toBeInTheDocument();
    expectInOrder(
      page.getByRole("heading", { level: 1 }).element(),
      page.getByLabelText(EXPIRED_TITLE).element(),
      mint().first().element(),
      files().element(),
      page.getByText(/^Kept until /).element(),
      page
        .getByText(
          "The files below are only in this window. Download them before you " +
            "close or reload it.",
        )
        .element(),
      page.getByRole("link", { name: "Download result: held.csv" }).element(),
      page.getByText("Back up this exchange.").element(),
    );
    expect(files().elements()).toHaveLength(1);
    expect(app.container.querySelector("h2")).toBe(files().element());
  });

  test("draws nothing with none of them", async () => {
    const { id } = await createRunnableExchange(
      newExchange({ expires: expiry(DAY_MS) }),
    );
    app.render(createElement(ManagedRunSurface, { id }));
    await expect.element(runButton()).toBeInTheDocument();
    expect(files().query()).toBeNull();
    expect(page.getByLabelText(EXPIRED_TITLE).query()).toBeNull();
  });
});
