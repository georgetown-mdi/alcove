/// <reference types="@vitest/browser-playwright/context" />

import { afterAll, afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { ConsoleInviterScreen } from "@console/ConsoleInviterScreen";
import { TopBar } from "@exchange/TopBar";
import styles from "@styles/app.module.css";

import { CLIENTS_FILE, stubConsoleJobApi } from "./consoleStates";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { lostContent } from "./reflowChecks";
import { reachReviewCreate } from "./acceptFixtures";

// What was cut at the width of a phone, held there and at the 320 pixels
// WCAG 1.4.10 names.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await page.viewport(1280, 800);
});

/** How far `table` goes past the box it scrolls in. */
function pastItsBox(table: Element): number {
  const box = table.parentElement!;
  expect(getComputedStyle(box).overflowX).toBe("auto");
  return box.scrollWidth - box.clientWidth;
}

/** The lines the text of `element` takes. */
function lineCount(element: Element): number {
  const range = document.createRange();
  range.selectNodeContents(element);
  return new Set([...range.getClientRects()].map(({ top }) => top)).size;
}

/** Holds the file list to its box, and `button` inside it. */
function expectInTheBox(table: Element, button: Element): void {
  expect(pastItsBox(table)).toBe(0);
  expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(
    table.parentElement!.getBoundingClientRect().right,
  );
}

describe.each([
  { width: 390, step: "Confirm your columns, one by one" },
  { width: 320, step: "Confirm your columns" },
])("at $width px", ({ width, step }) => {
  test("the console's review table shows every column whole, the values the widest", async () => {
    await page.viewport(width, 800);
    stubConsoleJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate({ console: true });
    const table = page.getByRole("table", { name: /^Check your answers/ });
    await expect.element(table).toBeVisible();
    await expect
      .element(table.getByText("Set above on this step").first())
      .toBeVisible();
    expect(pastItsBox(table.element())).toBe(0);
    const [, value, change] = [
      ...table.element().querySelectorAll("tr:first-child > *"),
    ].map((cell) => cell.getBoundingClientRect().width);
    expect(value).toBeGreaterThan(change);
    expect(lostContent(app.container)).toEqual([]);
  });

  test("the console's file list shows the chosen file's badge and button whole", async () => {
    await page.viewport(width, 800);
    stubConsoleJobApi({
      inputs: {
        configured: true,
        files: [CLIENTS_FILE, { ...CLIENTS_FILE, name: "party-a.csv" }],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await page.getByRole("button", { name: "Use this file" }).click();
    const table = page.getByRole("table", { name: "Files in your folder" });
    const badge = table.getByText("Selected", { exact: true });
    await expect.element(badge).toBeVisible();
    expect(badge.element().scrollWidth).toBeLessThanOrEqual(
      badge.element().clientWidth,
    );
    expect(pastItsBox(table.element())).toBe(0);
  });

  test("the console's file list breaks a long file name, so its button stays in the box", async () => {
    await page.viewport(width, 800);
    const long = "hospital_admissions_2026.csv";
    stubConsoleJobApi({
      inputs: {
        configured: true,
        files: [CLIENTS_FILE, { ...CLIENTS_FILE, name: long }],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    const select = page.getByRole("button", { name: `Select ${long}` });
    await expect.element(select).toBeVisible();
    const table = page.getByRole("table", { name: "Files in your folder" });
    expectInTheBox(table.element(), select.element());
    if (width === 390)
      expect(
        lineCount(
          table.getByText(CLIENTS_FILE.name, { exact: true }).element(),
        ),
      ).toBe(1);
  });

  test("the step box stands clear of the top bar's edges with a label of two lines", async () => {
    await page.viewport(width, 800);
    app.render(
      createElement(
        "div",
        { className: styles.page },
        createElement(TopBar, {
          navLabel: "Exchange setup",
          steps: [
            { label: "Review the terms", state: "done" },
            { label: "Consent & your file", state: "done" },
            { label: step, state: "current" },
          ],
        }),
      ),
    );
    const steps = page.getByRole("navigation", { name: "Exchange setup" });
    await expect.element(steps).toBeVisible();
    const box = steps.element().querySelector("p")!;
    const label = box.querySelector("span")!;
    expect(lineCount(label)).toBe(2);
    const bar = steps.element().parentElement!.getBoundingClientRect();
    const { top, bottom } = box.getBoundingClientRect();
    expect(top).toBeGreaterThan(bar.top);
    expect(bottom).toBeLessThan(bar.bottom - 1);
    expect(label.getBoundingClientRect().bottom).toBeLessThan(bottom);
    expect(lostContent(app.container)).toEqual([]);
  });
});

// A list with no long name in it, which would otherwise widen the column.
test.each([390, 480])(
  "at %i px the console's file list keeps each short name on one line",
  async (width) => {
    await page.viewport(width, 800);
    const names = ["clients.csv", "admissions.csv", "clients_2026.csv"];
    stubConsoleJobApi({
      inputs: {
        configured: true,
        files: names.map((name) => ({ ...CLIENTS_FILE, name })),
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    const table = page.getByRole("table", { name: "Files in your folder" });
    await expect.element(table).toBeVisible();
    for (const name of names) {
      expect(
        lineCount(table.getByText(name, { exact: true }).element()),
        name,
      ).toBe(1);
      expectInTheBox(
        table.element(),
        page.getByRole("button", { name: `Select ${name}` }).element(),
      );
    }
  },
);
