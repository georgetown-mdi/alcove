/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  clearManagedExchanges,
  createManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { PARTNER_FILE_TOO_OLD_RUN_NOTICE } from "@psi/runWarnings";
import { STOPPED_DISCLOSURE_NOT_FILED_WARNING } from "@psi/managed/managedRunDriver";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectConsole } from "./expectedConsole";

import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

// A run's notices show from the moment they are raised: during the wait for the
// partner, and then once on the state the run lands in. A run that stopped after
// sending raises one when its disclosure could not be filed, so a failed run
// that dropped it would leave the accounting's own promise unkept.

const raised = vi.hoisted(() => ({
  notice: "",
  /** Holds the run unsettled until the test ends it, where one is set. */
  hold: undefined as Promise<"complete" | "fail"> | undefined,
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
    runManagedExchangeInBrowser: async (config: {
      options?: { onDataExchangeStart?: () => void };
      onWarning?: (message: string) => void;
      urls: { create: (blob: Blob) => string };
    }) => {
      config.options?.onDataExchangeStart?.();
      if (raised.notice !== "") config.onWarning?.(raised.notice);
      if ((await raised.hold) === "complete")
        return {
          exchange: {
            kind: "matched",
            resultsUrl: config.urls.create(new Blob(["id\n"])),
            matchedRecordCount: 1,
          },
          lastRun: { at: "2026-03-01T14:00:00.000Z", outcome: "succeeded" },
          lastRunSaved: true,
        };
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
async function startRun(): Promise<void> {
  const created = await createManagedExchange(
    newExchange({ workingDirectoryHandle: await workingFolder() }),
  );
  app.render(createElement(ManagedRunSurface, { id: created.id }));
  const runButton = page.getByRole("button", { name: "Run exchange" });
  await expect.element(runButton).toBeEnabled();
  await runButton.click();
}

/** Press Run and return once the stubbed run has failed into the surface's
 * classification. */
async function runUntilItFails(): Promise<void> {
  await startRun();
  await expect
    .element(page.getByText("The run could not be completed"))
    .toBeInTheDocument();
}

/** How many copies of `notice` the page shows. */
function copiesOf(notice: string): number {
  return app.container.textContent.split(notice).length - 1;
}

/** Hold the next run unsettled, returning the call that ends it. */
function holdRun(): (end: "complete" | "fail") => void {
  let release!: (end: "complete" | "fail") => void;
  raised.hold = new Promise((resolve) => {
    release = resolve;
  });
  return release;
}

beforeEach(async () => {
  raised.notice = "";
  raised.hold = undefined;
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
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
    expect(app.container.textContent).not.toContain("Run complete");
  });

  test("leaves the failure alone on a run that raised none", async () => {
    expectConsole("error", "Error: the data channel closed");
    await runUntilItFails();

    expect(app.container.textContent).not.toContain(
      "could not be saved to this exchange's accounting of disclosures",
    );
  });
});

describe("a notice raised while a run waits for the partner", () => {
  test("shows during the wait, and goes when the run fails", async () => {
    expectConsole("error", "Error: the data channel closed");
    raised.notice = PARTNER_FILE_TOO_OLD_RUN_NOTICE;
    const end = holdRun();

    await startRun();

    await expect
      .element(page.getByText(PARTNER_FILE_TOO_OLD_RUN_NOTICE))
      .toBeVisible();
    await expect
      .element(page.getByTestId("run-warnings-announcement"))
      .toHaveTextContent("The exchange reported a warning");
    expect(app.container.textContent).toContain("Connecting to your partner");
    expect(app.container.textContent).not.toContain("The run could not be");

    end("fail");
    await expect
      .element(page.getByText("The run could not be completed"))
      .toBeInTheDocument();
    expect(copiesOf(PARTNER_FILE_TOO_OLD_RUN_NOTICE)).toBe(0);
  });

  test("shows during the wait, and goes when the run completes", async () => {
    raised.notice = PARTNER_FILE_TOO_OLD_RUN_NOTICE;
    const end = holdRun();

    await startRun();
    await expect
      .element(page.getByText(PARTNER_FILE_TOO_OLD_RUN_NOTICE))
      .toBeVisible();

    end("complete");
    await expect
      .element(page.getByRole("heading", { name: "Run complete" }))
      .toBeInTheDocument();
    expect(copiesOf(PARTNER_FILE_TOO_OLD_RUN_NOTICE)).toBe(0);
  });
});
