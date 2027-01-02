/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { prepareForExchange } from "@alcove/exchange/exchange";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  DISCLOSURE_NOT_FILED_WARNING,
  STOPPED_DISCLOSURE_NOT_FILED_WARNING,
} from "@psi/managed/managedRunDriver";
import {
  HELD_ID_RUN_NOTICE,
  PARTNER_FILE_TOO_OLD_RUN_NOTICE,
} from "@psi/runWarnings";
import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { CHANGE_MATCHING_LABEL } from "@psi/termsUpdateLabels";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { saveManagedRunColumns } from "@psi/managed/managedRunColumns";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectConsole } from "./expectedConsole";
import { expectNoAxeViolations } from "./axeScan";

import type { PreparedExchange } from "@alcove/exchange/exchange";

import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

// A run's notices show from the moment they are raised: during the wait for the
// partner, and then once on the state the run lands in. A run that stopped after
// sending raises one when its disclosure could not be filed, so a failed run
// that dropped it would leave the accounting's own promise unkept.

interface RunCallbacks {
  onWarning?: (message: string) => void;
  onNotice?: (message: string) => void;
  onWarningWithdrawn?: (message: string) => void;
}

const raised = vi.hoisted(() => ({
  notice: "",
  information: "",
  /** What the completed run used of the columns, where one is set: the real
   * code saves it in the exchange and composes what the page says of it. */
  columns: undefined as PreparedExchange | undefined,
  /** Withdraws the notice once it resolves, where one is set. */
  withdraw: undefined as Promise<void> | undefined,
  /** Holds the run before it meets the partner, where one is set. */
  meet: undefined as Promise<"meet" | "fail"> | undefined,
  /** Holds the run unsettled until the test ends it, where one is set. */
  hold: undefined as Promise<"complete" | "fail"> | undefined,
  /** The callbacks of each run started, in order. */
  runs: [] as Array<RunCallbacks>,
}));

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// The driver is stubbed to the notice through the caller's own slot, then the
// failure of a run cut past its payload send, or the end the test holds it for.
// Nothing dials a partner, and each notice is the app's real constant.
vi.mock("@psi/managed/managedRunDriver", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    runManagedExchangeInBrowser: async (
      config: RunCallbacks & {
        record: RunnableManagedExchangeRecord;
        options?: { onDataExchangeStart?: () => void };
        urls: { create: (blob: Blob) => string };
      },
    ) => {
      raised.runs.push(config);
      if (raised.notice !== "") config.onWarning?.(raised.notice);
      if (raised.information !== "") config.onNotice?.(raised.information);
      void raised.withdraw?.then(() =>
        config.onWarningWithdrawn?.(raised.notice),
      );
      if ((await raised.meet) === "fail")
        throw new Error("the data channel closed");
      config.options?.onDataExchangeStart?.();
      if ((await raised.hold) === "complete") {
        if (raised.columns !== undefined) {
          const { information } = await saveManagedRunColumns({
            id: config.record.id,
            read: config.record.exchangeFile,
            prepared: raised.columns,
            matchedRecords: 1,
          });
          for (const line of information) config.onNotice?.(line);
        }
        return {
          exchange: {
            kind: "matched",
            resultsUrl: config.urls.create(new Blob(["id\n"])),
            matchedRecordCount: 1,
          },
          lastRun: { at: "2026-03-01T14:00:00.000Z", outcome: "succeeded" },
          lastRunSaved: true,
        };
      }
      throw new Error("the data channel closed");
    },
  };
});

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

/** A folder the run surface accepts as this exchange's working folder, so the
 * run button is live without a picker gesture the runner cannot make. */
async function workingFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return await root.getDirectoryHandle("managed-folder", { create: true });
}

const app = createAppMount();

/** Mount a saved exchange's run surface and press Run. */
async function startRun(): Promise<{ id: string }> {
  const created = await createManagedExchange(
    newExchange({ workingDirectoryHandle: await workingFolder() }),
  );
  app.render(createElement(ManagedRunSurface, { id: created.id }));
  const runButton = page.getByRole("button", { name: "Run exchange" });
  await expect.element(runButton).toBeEnabled();
  await runButton.click();
  return created;
}

/** Press Run and return once the stubbed run has failed into the surface's
 * classification. */
async function runUntilItFails(): Promise<void> {
  await startRun();
  await expect
    .element(page.getByText("The run could not be completed", { exact: true }))
    .toBeInTheDocument();
}

/** How many copies of `notice` the page shows. */
function copiesOf(notice: string): number {
  return app.container.textContent.split(notice).length - 1;
}

/** A promise and the call that resolves it. */
function gate<TEnd>(): { held: Promise<TEnd>; release: (end: TEnd) => void } {
  let release!: (end: TEnd) => void;
  const held = new Promise<TEnd>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

/** Hold the next run before it meets the partner, returning the call that
 * moves it on. */
function holdBeforeMeeting(): (end: "meet" | "fail") => void {
  const { held, release } = gate<"meet" | "fail">();
  raised.meet = held;
  return release;
}

/** Hold the next run unsettled once it has met the partner, returning the call
 * that ends it. */
function holdRun(): (end: "complete" | "fail") => void {
  const { held, release } = gate<"complete" | "fail">();
  raised.hold = held;
  return release;
}

beforeEach(async () => {
  raised.notice = "";
  raised.information = "";
  raised.columns = undefined;
  raised.withdraw = undefined;
  raised.meet = undefined;
  raised.hold = undefined;
  raised.runs = [];
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
});

describe("a line that asks nothing of the operator", () => {
  test("shows on the completed run as information, with no warning", async () => {
    raised.information = "This exchange runs over the WebRTC connection.";
    const end = holdRun();

    await startRun();
    end("complete");

    await expect
      .element(page.getByRole("heading", { name: "Exchange complete" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByTestId("run-notices"))
      .toHaveTextContent(raised.information);
    expect(copiesOf(raised.information)).toBe(1);
    expect(app.container.textContent).not.toContain("reported a warning");
  });

  test("says which columns the run saved in an exchange that had none, and where to change them", async () => {
    const columns = ["first_name", "last_name", "dob", "ssn"];
    raised.columns = prepareForExchange(
      {
        linkageTerms: getDefaultLinkageTerms(
          "County Health Dept",
          inferMetadata(columns, []),
        ),
      },
      undefined,
      [
        {
          first_name: "Ada",
          last_name: "Lovelace",
          dob: "12/25/1965",
          ssn: "531-24-7869",
        },
      ],
      columns,
    );
    const end = holdRun();

    const { id } = await startRun();
    end("complete");

    await expect
      .element(page.getByTestId("run-notices"))
      .toHaveTextContent(
        "This run saved the columns it used and how it cleaned them: " +
          'Social Security number from "ssn", ' +
          'Last 4 of Social Security number from "ssn", ' +
          'First name from "first_name", Last name from "last_name", ' +
          'Date of birth from "dob". Later runs use the same ones. ' +
          `If a column is wrong, choose "${CHANGE_MATCHING_LABEL}" on this exchange's page.`,
      );
    expect(app.container.textContent).not.toContain("reported a warning");
    await expectNoAxeViolations(app.container);
    const { exchangeFile } = (await getManagedExchange(id))!;
    expect(exchangeFile.metadata?.map(({ name }) => name)).toEqual(columns);
    expect(exchangeFile.standardization).toBeDefined();
  });
});

describe("a warning a completed run reported", () => {
  test("is in the heading that takes the focus, and not spoken a second time", async () => {
    raised.notice = DISCLOSURE_NOT_FILED_WARNING;
    const end = holdRun();

    await startRun();
    end("complete");

    const heading = page.getByRole("heading", { level: 1 });
    await expect
      .element(heading)
      .toMatchTextContent(
        /^Exchange complete.*The exchange reported a warning\.$/,
      );
    await expect.element(heading).toHaveFocus();
    expect(copiesOf(DISCLOSURE_NOT_FILED_WARNING)).toBe(1);
    expect(
      page.getByTestId("run-warnings-announcement").element().textContent,
    ).toBe("");
  });
});

describe("a notice raised by a run that then failed", () => {
  test("shows beside the failure, so a disclosure that could not be filed is not lost with the run", async () => {
    expectConsole("error", "Error: the data channel closed");
    raised.notice = STOPPED_DISCLOSURE_NOT_FILED_WARNING;

    await runUntilItFails();

    await expect
      .element(
        page.getByText(
          "could not be saved to this exchange's accounting of disclosures",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    // Beside the failure, not instead of it: the run still reports what went
    // wrong with the run itself.
    expect(app.container.textContent).toContain("The run could not be");
    expect(app.container.textContent).not.toContain("Exchange complete");
  });

  test("leaves the failure alone on a run that raised none", async () => {
    expectConsole("error", "Error: the data channel closed");
    await runUntilItFails();

    expect(app.container.textContent).not.toContain(
      "could not be saved to this exchange's accounting of disclosures",
    );
  });
});

describe("a warning raised once its run has failed", () => {
  test("shows beside the failure, and does not reach the next run", async () => {
    expectConsole("error", "Error: the data channel closed");
    await runUntilItFails();
    const [earlier] = raised.runs;
    earlier.onWarning?.("Raised as the first run closed.");
    await expect
      .element(page.getByText("Raised as the first run closed."))
      .toBeVisible();

    raised.notice = HELD_ID_RUN_NOTICE;
    const moveOn = holdBeforeMeeting();
    await page.getByRole("button", { name: "Run exchange" }).click();
    await expect.element(page.getByText(HELD_ID_RUN_NOTICE)).toBeVisible();
    earlier.onWarning?.("A late warning.");
    earlier.onNotice?.("A late notice.");
    earlier.onWarningWithdrawn?.(HELD_ID_RUN_NOTICE);
    raised.runs[1].onWarning?.(PARTNER_FILE_TOO_OLD_RUN_NOTICE);
    await expect
      .element(page.getByText(PARTNER_FILE_TOO_OLD_RUN_NOTICE))
      .toBeVisible();
    expect(copiesOf("A late warning.")).toBe(0);
    expect(copiesOf("A late notice.")).toBe(0);
    expect(copiesOf(HELD_ID_RUN_NOTICE)).toBe(1);

    moveOn("fail");
    await expect
      .element(
        page.getByText("The run could not be completed", { exact: true }),
      )
      .toBeInTheDocument();
  });
});

describe("a notice raised while a run waits for the partner", () => {
  test("shows during the wait, and goes when the run fails", async () => {
    expectConsole("error", "Error: the data channel closed");
    raised.notice = PARTNER_FILE_TOO_OLD_RUN_NOTICE;
    const moveOn = holdBeforeMeeting();

    await startRun();

    await expect
      .element(page.getByText(PARTNER_FILE_TOO_OLD_RUN_NOTICE))
      .toBeVisible();
    await expect
      .element(page.getByTestId("run-warnings-announcement"))
      .toHaveTextContent("The exchange reported a warning");
    expect(app.container.textContent).toContain("Waiting for your partner.");
    expect(app.container.textContent).not.toContain("The run could not be");

    moveOn("fail");
    await expect
      .element(
        page.getByText("The run could not be completed", { exact: true }),
      )
      .toBeInTheDocument();
    expect(copiesOf(PARTNER_FILE_TOO_OLD_RUN_NOTICE)).toBe(0);
  });

  test("goes when the run withdraws it, with the partner still awaited", async () => {
    expectConsole("error", "Error: the data channel closed");
    raised.notice = HELD_ID_RUN_NOTICE;
    const withdrawal = gate<void>();
    raised.withdraw = withdrawal.held;
    const moveOn = holdBeforeMeeting();

    await startRun();
    await expect.element(page.getByText(HELD_ID_RUN_NOTICE)).toBeVisible();

    withdrawal.release();
    await expect
      .element(page.getByText(HELD_ID_RUN_NOTICE))
      .not.toBeInTheDocument();
    expect(app.container.textContent).toContain("Waiting for your partner.");

    moveOn("fail");
    await expect
      .element(
        page.getByText("The run could not be completed", { exact: true }),
      )
      .toBeInTheDocument();
  });

  test("goes when the data exchange starts, and stays gone once the run completes", async () => {
    raised.notice = PARTNER_FILE_TOO_OLD_RUN_NOTICE;
    const moveOn = holdBeforeMeeting();
    const end = holdRun();

    await startRun();
    await expect
      .element(page.getByText(PARTNER_FILE_TOO_OLD_RUN_NOTICE))
      .toBeVisible();

    moveOn("meet");
    await expect
      .element(page.getByText(PARTNER_FILE_TOO_OLD_RUN_NOTICE))
      .not.toBeInTheDocument();
    expect(app.container.textContent).toContain("Connecting to your partner");

    end("complete");
    await expect
      .element(page.getByRole("heading", { name: "Exchange complete" }))
      .toBeInTheDocument();
    expect(copiesOf(PARTNER_FILE_TOO_OLD_RUN_NOTICE)).toBe(0);
  });
});
