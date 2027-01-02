/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  clearManagedExchanges,
  createManagedExchange,
  putManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { MANAGED_SCHEDULE_SECTION_ID } from "@recurring/managedSectionIds";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { SIDE_LABELS } from "@recurring/managedDetailModel";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { failedRun } from "@psi/managed/managedRunRotate";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectConsole } from "./expectedConsole";
import { listenForStatus } from "./spokenStatus";
import { openSections } from "./savedExchangeSections";

import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

// What a screen reader is given on a saved exchange's page: where the focus is
// after each action, what is announced, and which parts the page is read in.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const liveRun = await vi.hoisted(async () =>
  (await import("./liveRunSignal")).createLiveRunSignal(),
);
const runs = vi.hoisted(() => ({
  started: 0,
  signal: undefined as AbortSignal | undefined,
}));
vi.mock("@psi/managed/managedRunDriver", () => ({
  runManagedExchangeInBrowser: (config: { signal: AbortSignal }) => {
    runs.started += 1;
    runs.signal = config.signal;
    return new Promise((_resolve, reject) => {
      liveRun.announceStart(() => reject(new Error("the test ended the run")));
    });
  },
}));

async function folder(name: string): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return await root.getDirectoryHandle(name, { create: true });
}

/** Store an exchange, with `held` as what its runs and settings left on the
 * record, and open its page. */
async function openSaved(
  overrides: Partial<NewManagedExchange> = {},
  held: Partial<ManagedExchangeRecord> = {},
): Promise<void> {
  const stored = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...overrides,
  });
  await putManagedExchange({ ...stored, ...held });
  app.render(createElement(ManagedRunSurface, { id: stored.id }));
  await expect
    .element(page.getByRole("heading", { level: 1, name: "Riverbend" }))
    .toBeInTheDocument();
}

const app = createAppMount();
let status: ReturnType<typeof listenForStatus>;

beforeEach(async () => {
  liveRun.reset();
  runs.started = 0;
  runs.signal = undefined;
  status = listenForStatus();
  await clearManagedExchanges();
});

afterEach(async () => {
  status.stop();
  app.unmount();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", window.location.pathname);
  await clearManagedExchanges();
});

describe("opening a saved exchange", () => {
  test("puts the focus on its heading", async () => {
    await openSaved();
    await expect.element(page.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  test("puts the focus on the heading that says it was not found", async () => {
    app.render(createElement(ManagedRunSurface, { id: "no-such-exchange" }));
    await expect
      .element(page.getByRole("heading", { name: "Exchange not found" }))
      .toHaveFocus();
  });

  test("leaves the focus on the section its address names", async () => {
    window.history.replaceState(null, "", "#backup");
    await openSaved();
    await expect.poll(() => document.activeElement?.id).toBe("backup");
  });
});

describe("the actions of a saved exchange's page", () => {
  test("starting a run is announced, and its button, which then stops the run, keeps the focus", async () => {
    expectConsole("error", "Error: the test ended the run");
    await openSaved({ workingDirectoryHandle: await folder("spoken-run") });
    const run = page.getByRole("button", { name: "Run exchange" });
    await expect.element(run).toBeEnabled();
    await userEvent.click(run);
    const endRun = await liveRun.started;

    await expect
      .poll(status.heard)
      .toContain("Waiting for your partner. Keep this tab open.");
    const stop = page.getByRole("button", { name: "Stop this run" });
    await expect.element(stop).toHaveFocus();
    expect(run.query()).toBeNull();

    endRun();
    await expect.element(run).toHaveFocus();
    expect(stop.query()).toBeNull();
    expect(runs.started).toBe(1);
  });

  test("a double click starts a run and does not stop it", async () => {
    expectConsole("error", "Error: the test ended the run");
    await openSaved({ workingDirectoryHandle: await folder("double-click") });
    const run = page.getByRole("button", { name: "Run exchange" });
    await expect.element(run).toBeEnabled();
    const button = run.element() as HTMLButtonElement;
    await userEvent.click(run);
    const endRun = await liveRun.started;
    const stop = page.getByRole("button", { name: "Stop this run" });
    await expect.element(stop).toBeInTheDocument();
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    await flushPendingUpdates();
    await expect.element(stop).toBeInTheDocument();
    expect(page.getByText("This run was stopped").query()).toBeNull();
    endRun();
    await expect.element(run).toBeInTheDocument();
  });

  test("the second click of a double click on Stop this run starts no run", async () => {
    await openSaved({ workingDirectoryHandle: await folder("double-stop") });
    const run = page.getByRole("button", { name: "Run exchange" });
    await expect.element(run).toBeEnabled();
    const button = run.element() as HTMLButtonElement;
    await userEvent.click(run);
    const endRun = await liveRun.started;
    await userEvent.click(page.getByRole("button", { name: "Stop this run" }));
    endRun();
    await expect.element(run).toBeEnabled();

    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    await flushPendingUpdates();

    expect(button.textContent).toBe("Run exchange");
    expect(runs.started).toBe(1);
  });

  test("a held Enter presses the button once, and one Enter press presses it again", async () => {
    await openSaved({ workingDirectoryHandle: await folder("held-enter") });
    const run = page.getByRole("button", { name: "Run exchange" });
    await expect.element(run).toBeEnabled();
    const button = run.element() as HTMLButtonElement;
    const repeats: Array<boolean> = [];
    let presses = 0;
    button.addEventListener("keydown", (event) => repeats.push(event.repeat));
    button.addEventListener("click", () => (presses += 1));
    button.focus();

    await userEvent.keyboard("{Enter>3}");

    const endRun = await liveRun.started;
    expect(repeats).toEqual([false, true, true]);
    expect(presses).toBe(1);
    const stop = page.getByRole("button", { name: "Stop this run" });
    await expect.element(stop).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => runs.signal?.aborted).toBe(true);
    expect(presses).toBe(2);
    endRun();
  });

  test("saving the settings is announced each time, and its button keeps the focus", async () => {
    await openSaved();
    await openSections("Local settings");
    const label = page.getByRole("textbox", { name: "Label" });
    const save = page.getByRole("button", { name: "Save settings" });
    for (const name of ["Riverbend monthly", "Riverbend weekly"]) {
      const before = status.heard().length;
      await label.fill(name);
      await userEvent.click(save);
      await expect
        .poll(() => status.heard().slice(before))
        .toContain("Settings saved.");
      await expect.element(save).toHaveFocus();
    }
  });

  test("saving the connection settings is announced each time, and its button keeps the focus", async () => {
    await openSaved();
    await openSections("Connection settings");
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    const server = page.getByRole("textbox", { name: "Coordination server" });
    const save = page.getByRole("button", { name: "Save connection settings" });
    for (const host of ["a.example.org", "b.example.org"]) {
      const before = status.heard().length;
      await server.fill(`${scheme}://${host}/`);
      await userEvent.click(save);
      await expect
        .poll(() => status.heard().slice(before))
        .toContain("Connection settings saved.");
      await expect.element(save).toHaveFocus();
    }
  });

  test("a folder chosen for the exchange is announced", async () => {
    const chosen = await folder("spoken-folder");
    vi.stubGlobal("showDirectoryPicker", () => Promise.resolve(chosen));
    await openSaved();
    await userEvent.click(
      page.getByRole("button", { name: "Choose folder" }).first(),
    );
    await expect
      .poll(() => status.heard().join("\n"))
      .toContain("from spoken-folder and write results there");
    expect(document.activeElement).not.toBe(document.body);
  });

  test("a fresh invitation takes the focus from the button that made it", async () => {
    await openSaved();
    await openSections("Configuration");
    await userEvent.click(
      page.getByRole("button", { name: "Re-invite with the same terms" }),
    );
    await expect
      .element(page.getByText("Send this fresh invitation."))
      .toHaveFocus();
  });
});

describe("the parts a saved exchange's page is read in", () => {
  test("the configuration is a list of names and values", async () => {
    await openSaved();
    await openSections("Configuration");
    const configuration = page
      .getByRole("term")
      .filter({ hasText: "Your side" });
    await expect.element(configuration).toBeInTheDocument();
    const row = configuration.element().parentElement;
    expect(row?.parentElement?.tagName).toBe("DL");
    expect(
      [...(row?.children ?? [])].map((part) => [
        part.tagName,
        part.textContent,
      ]),
    ).toEqual([
      ["DT", "Your side"],
      ["DD", SIDE_LABELS.inviter],
    ]);
    for (const part of document.querySelectorAll("main dt, main dd"))
      expect(part.closest("dl")).not.toBeNull();
  });

  test("a run in the history is one list item with a paragraph for each part", async () => {
    await openSaved(
      {},
      { lastRun: failedRun(Date.now() - 60_000, "failed", "transport") },
    );
    const item = page.getByRole("listitem").filter({ hasText: "Failed" });
    await expect.element(item).toBeInTheDocument();
    const parts = [...item.element().querySelectorAll("p")];
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((part) => part.textContent).join("")).toBe(
      item.element().textContent,
    );
  });

  test("the schedule to copy for the partner scrolls in its box, from the keyboard too", async () => {
    await page.viewport(320, 700);
    try {
      const opensAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      await openSaved(
        {},
        {
          schedule: {
            anchor: opensAt,
            intervalDays: 7,
            windowSeconds: 10_800,
            nextWindow: opensAt,
            consecutiveMisses: 0,
          },
        },
      );
      const section = document.getElementById(MANAGED_SCHEDULE_SECTION_ID);
      const box = section?.querySelector("pre");
      if (box == null) throw new Error("the schedule has no copy box");
      expect(box.scrollWidth).toBeGreaterThan(box.clientWidth);
      box.focus();
      expect(document.activeElement).toBe(box);
      await userEvent.keyboard("{ArrowRight}");
      await expect.poll(() => box.scrollLeft).toBeGreaterThan(0);
    } finally {
      await page.viewport(1280, 720);
    }
  });
});
