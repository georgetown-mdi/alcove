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
  getManagedExchange,
} from "@psi/managed/managedExchangeStore";
import {
  managedExchangeLockName,
  withManagedExchangeLock,
} from "@psi/managed/managedExchangeLock";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { SavedExchanges } from "@recurring/SavedExchanges";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { enterManagedWindowRun } from "@psi/managed/managedWindowRuns";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectNoAccessibilityViolations } from "./accessibilityRules";
import { listenForStatus } from "./spokenStatus";

import type { ManagedWindowRun } from "@psi/managed/managedWindowRuns";

/**
 * A saved exchange's page, and its removal, while a run the page did not start
 * goes on: a scheduled run of this window at each of its stages, and a run of
 * another window, on real Chromium Web Locks.
 */

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const WAITING =
  "A scheduled run of this exchange is waiting for your partner in this window.";
const EXCHANGING =
  "A scheduled run of this exchange has reached your partner and is going on " +
  "in this window. It cannot be stopped here.";
const ELSEWHERE =
  "This exchange is running in another window or tab of this app, or in the " +
  "installed app.";

const app = createAppMount();
let release: (() => void) | undefined;

beforeEach(clearManagedExchanges);

afterEach(async () => {
  release?.();
  release = undefined;
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
});

async function savedExchange(): Promise<string> {
  const root = await navigator.storage.getDirectory();
  const opensAt = new Date(Date.now() - 60_000).toISOString();
  const { id } = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    workingDirectoryHandle: await root.getDirectoryHandle("other-run", {
      create: true,
    }),
    schedule: {
      anchor: opensAt,
      intervalDays: 7,
      windowSeconds: 3600,
      nextWindow: opensAt,
      consecutiveMisses: 0,
    },
  });
  return id;
}

/** Hold the exchange as a scheduled run of this window does, until
 * `release`. */
async function startScheduledRun(
  id: string,
): Promise<{ listed: ManagedWindowRun; stop: AbortController }> {
  const stop = new AbortController();
  return await new Promise((started) => {
    void withManagedExchangeLock(id, () => {
      const listed = enterManagedWindowRun(id, stop);
      return new Promise<void>((resolve) => {
        release = () => {
          listed.release();
          resolve();
        };
        started({ listed, stop });
      });
    });
  });
}

const runButton = () => page.getByRole("button", { name: "Run exchange" });

describe("the page of an exchange while a run it did not start goes on", () => {
  test("says at its top where a scheduled run of this window stands, and holds Run exchange", async () => {
    const id = await savedExchange();
    const { listed } = await startScheduledRun(id);
    const status = listenForStatus();
    app.render(createElement(ManagedRunSurface, { id }));

    await expect.element(page.getByText(WAITING)).toBeInTheDocument();
    await expect.poll(() => status.heard().join("\n")).toContain(WAITING);
    await expect.element(runButton()).toBeDisabled();
    expect(
      page.getByRole("button", { name: "Stop this run" }).query(),
    ).toBeNull();
    const line = page.getByText(WAITING).element();
    const heading = page.getByRole("heading", { level: 2 }).first().element();
    expect(
      line.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expectNoAccessibilityViolations(app.container);

    listed.enterKeyExchange();
    await expect.element(page.getByText(EXCHANGING)).toBeInTheDocument();
    expect(app.container.textContent).not.toContain(WAITING);

    release?.();
    await expect.element(runButton()).toBeEnabled();
    expect(app.container.textContent).not.toContain("scheduled run of this");
    status.stop();
  });

  test("says of a run in another window only that it is running", async () => {
    const id = await savedExchange();
    // A lock this window's own module did not take stands for another window's.
    void navigator.locks.request(
      managedExchangeLockName(id),
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    app.render(createElement(ManagedRunSurface, { id }));

    await expect.element(page.getByText(ELSEWHERE)).toBeInTheDocument();
    await expect.element(runButton()).toBeDisabled();
  });

  test("says nothing of a run while this window holds the exchange for a change of its own", async () => {
    const id = await savedExchange();
    app.render(createElement(ManagedRunSurface, { id }));
    await expect.element(runButton()).toBeEnabled();
    void withManagedExchangeLock(
      id,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    // The card for the backup shows that the page has read the lock.
    await expect
      .element(page.getByText(/This exchange is running now/).first())
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(ELSEWHERE);
    await expect.element(runButton()).toBeEnabled();
  });
});

test("a removal that says it stops a scheduled run stops it where it met its partner since", async () => {
  const id = await savedExchange();
  const { listed, stop } = await startScheduledRun(id);
  app.render(createElement(SavedExchanges));
  await page
    .getByRole("button", { name: "Remove: Riverbend quarterly" })
    .click();
  await expect
    .element(
      page.getByText("Removing the exchange stops it.", { exact: false }),
    )
    .toBeInTheDocument();

  // The dialog's next reading of the run would say that it goes on.
  const remove = page
    .getByRole("button", { name: "Remove", exact: true })
    .element() as HTMLButtonElement;
  listed.enterKeyExchange();
  remove.click();

  await expect.poll(() => stop.signal.aborted).toBe(true);
  expect(await getManagedExchange(id)).toBeUndefined();
});

test("a removal pressed as it says it stops a scheduled run stops that run", async () => {
  const id = await savedExchange();
  const { listed, stop } = await startScheduledRun(id);
  app.render(createElement(SavedExchanges));
  const remove = page.getByRole("button", { name: "Remove", exact: true });

  // The observer is called between the commit that shows the sentence and any
  // work React leaves for a later task.
  let pressed = false;
  const observer = new MutationObserver(() => {
    const said = document.body.textContent.includes(
      "Removing the exchange stops it.",
    );
    if (pressed || !said) return;
    pressed = true;
    listed.enterKeyExchange();
    (remove.element() as HTMLButtonElement).click();
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  try {
    await page
      .getByRole("button", { name: "Remove: Riverbend quarterly" })
      .click();
    await expect.poll(() => pressed).toBe(true);
    await expect.poll(() => getManagedExchange(id)).toBeUndefined();
    await flushPendingUpdates();
    expect(stop.signal.aborted).toBe(true);
  } finally {
    observer.disconnect();
  }
});

test("a removal that says the run goes on leaves it", async () => {
  const id = await savedExchange();
  const { listed, stop } = await startScheduledRun(id);
  listed.enterKeyExchange();
  app.render(createElement(SavedExchanges));
  await page
    .getByRole("button", { name: "Remove: Riverbend quarterly" })
    .click();
  await expect
    .element(page.getByText(/run of this exchange/).first())
    .toBeInTheDocument();
  await page.getByRole("button", { name: "Remove", exact: true }).click();

  await expect.poll(() => getManagedExchange(id)).toBeUndefined();
  await flushPendingUpdates();
  expect(stop.signal.aborted).toBe(false);
});
