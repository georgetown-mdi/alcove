/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { DISPLAY_TRUNCATION_MARKER } from "@alcove/untrusted-text/sanitizeForDisplay";

import { FirstRows } from "@components/FirstRows";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectStepAccessible } from "./stepChecks";

import type { CSVFirstRows } from "@alcove/csv/file";

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
});

const ROWS: CSVFirstRows = {
  columns: ["first_name", "dob"],
  rows: [
    ["Ann", "01/02/1990"],
    ["Bo", ""],
  ],
};

const control = () => page.getByRole("button", { name: "Show the first rows" });
const table = () => page.getByRole("table", { name: "First rows of the file" });

function render(
  readRows: () => Promise<CSVFirstRows>,
  file: object = ROWS,
  csvDelimiter?: string,
) {
  app.render(
    createElement(
      "main",
      undefined,
      createElement("h1", undefined, "Your file"),
      createElement(FirstRows, { file, csvDelimiter, readRows }),
    ),
  );
}

describe("Show the first rows", () => {
  test("is closed and has read nothing until it is opened", async () => {
    const readRows = vi.fn(() => Promise.resolve(ROWS));
    render(readRows);
    await expect.element(control()).toHaveAttribute("aria-expanded", "false");
    expect(readRows).not.toHaveBeenCalled();

    await control().click();
    await expect.element(control()).toHaveAttribute("aria-expanded", "true");
    await expect
      .element(table().getByRole("columnheader", { name: "first_name" }))
      .toBeInTheDocument();
    expect(
      table()
        .getByRole("row")
        .elements()
        .map((row) => Array.from(row.children, (cell) => cell.textContent)),
    ).toEqual([ROWS.columns, ...ROWS.rows]);

    await control().click();
    await expect.element(control()).toHaveAttribute("aria-expanded", "false");
    expect(app.container.textContent).not.toContain("01/02/1990");
  });

  test("shuts when another file or another delimiter takes its place", async () => {
    const readRows = () => Promise.resolve(ROWS);
    render(readRows);
    await control().click();
    await expect.element(table()).toBeInTheDocument();

    render(readRows, { ...ROWS });
    await expect.element(control()).toHaveAttribute("aria-expanded", "false");
    expect(app.container.textContent).not.toContain("Ann");

    await control().click();
    await expect.element(table()).toBeInTheDocument();
    render(readRows, ROWS, "\t");
    await expect.element(control()).toHaveAttribute("aria-expanded", "false");
    expect(app.container.textContent).not.toContain("Ann");
  });

  test("drops the rows of a file replaced while they were being read", async () => {
    let answer: (rows: CSVFirstRows) => void = () => {};
    render(() => new Promise((resolve) => (answer = resolve)));
    await control().click();
    await expect
      .element(page.getByText("Reading the first rows..."))
      .toBeInTheDocument();
    render(() => Promise.resolve(ROWS), { another: true });
    await expect.element(control()).toHaveAttribute("aria-expanded", "false");
    answer(ROWS);
    await flushPendingUpdates();
    await expect.element(control()).toHaveAttribute("aria-expanded", "false");
    expect(app.container.textContent).not.toContain("Ann");
  });

  test("shows headers and cells as escaped text, a long one shortened", async () => {
    render(() =>
      Promise.resolve({
        columns: ["na\u202eme"],
        rows: [["<img src=x>"], ["a\nb"], ["x".repeat(500)]],
      }),
    );
    await control().click();
    await expect.element(table()).toBeInTheDocument();
    const cells = Array.from(
      table().element().querySelectorAll("th, td"),
      (cell) => cell.textContent,
    );
    expect(cells.slice(0, 3)).toEqual([
      "na\\u202eme",
      "<img src=x>",
      "a\\x0ab",
    ]);
    expect(cells[3]).toBe("x".repeat(60) + DISPLAY_TRUNCATION_MARKER);
    expect(table().element().querySelector("img")).toBeNull();
  });

  test("a wide table scrolls inside itself and passes the page checks", async () => {
    const columns = Array.from({ length: 30 }, (_unused, i) => `column_${i}`);
    render(() =>
      Promise.resolve({ columns, rows: [columns.map(() => "a value")] }),
    );
    await control().click();
    await expect.element(table()).toBeInTheDocument();
    const scroller = page.getByRole("region", { name: "First rows" }).element();
    expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
    await expectStepAccessible(app.container);
  });

  test("says so when the file has no rows, and when they cannot be read", async () => {
    render(() => Promise.resolve({ columns: ["dob"], rows: [] }));
    await control().click();
    await expect
      .element(page.getByText("This file has no rows"))
      .toBeInTheDocument();

    render(() => Promise.reject(new Error("111223333")), { another: true });
    await expect.element(control()).toHaveAttribute("aria-expanded", "false");
    await control().click();
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("The first rows could not be read.");
    expect(app.container.textContent).not.toContain("111223333");
    await expectStepAccessible(app.container);
  });

  test("says a file with no columns is empty, with no table", async () => {
    render(() => Promise.resolve({ columns: [], rows: [] }), { empty: true });
    await control().click();
    await expect
      .element(page.getByText("This file is empty."))
      .toBeInTheDocument();
    expect(table().query()).toBeNull();
    expect(app.container.textContent).not.toContain("column headers");
    await expectStepAccessible(app.container);
  });
});
