/// <reference types="@vitest/browser-playwright/context" />

import { afterAll, afterEach, describe, expect, test } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  editorFromCsv,
  editorWithColumnDisclosure,
  editorWithColumnType,
} from "@psi/inviterEditor";

import { MatchingSharingSection } from "@exchange/MatchingSharingSection";
import { MetadataGrid } from "@components/MetadataGrid";
import styles from "@styles/app.module.css";

import { createAppMount } from "./renderApp";
import { lostContent } from "./reflowChecks";

import type { AcquiredCsv } from "@psi/inviterEditor";
import type { ReactElement } from "react";

const csv: AcquiredCsv = {
  fileName: "clients.csv",
  sizeBytes: 1024,
  rawRows: [{ client_id: "1", last_name: "Lee", notes: "x", visits: "3" }],
  columns: ["client_id", "last_name", "notes", "visits"],
  rowCount: 1,
};

/** The file's columns with the longest choice of each menu made in one. */
const metadata = (() => {
  const seeded = editorFromCsv("Dana Okafor", csv);
  const sent = editorWithColumnDisclosure(
    seeded,
    csv,
    "client_id",
    "identifier-sent",
  ).editor;
  return editorWithColumnType(sent, csv, "notes", "ssn4").editor.draft.metadata;
})();

const noop = () => undefined;

const GRIDS: Array<[name: string, node: () => ReactElement]> = [
  [
    "the inviter's",
    () =>
      createElement(MatchingSharingSection, {
        algorithm: "psi",
        onAlgorithm: noop,
        direction: "both",
        onDirection: noop,
        metadata,
        onColumnType: noop,
        onColumnDisclosure: noop,
        commonIds: [],
        onCommonIdName: noop,
        ownColumns: "none",
        onOwnColumns: noop,
        matchingKey: { chosen: false, withheld: undefined },
        onMatchingKey: noop,
        announcement: "",
        onContinue: noop,
      }),
  ],
  [
    "the acceptor's",
    () =>
      createElement(MetadataGrid, {
        metadata,
        onChange: noop,
        caption: "Your columns",
      }),
  ],
];

const app = createAppMount();

afterEach(app.unmount);

afterAll(async () => {
  await page.viewport(1280, 800);
});

/** The choice `control` shows. */
function shownChoice(control: HTMLSelectElement | HTMLInputElement): string {
  return control instanceof HTMLSelectElement
    ? control.selectedOptions[0].text
    : control.value;
}

/** Each menu under the page too narrow for the choice it shows. */
function cutChoices(): Array<string> {
  const context = document.createElement("canvas").getContext("2d")!;
  const menus = app.container.querySelectorAll<
    HTMLSelectElement | HTMLInputElement
  >('table select, table input[role="combobox"], table input[aria-haspopup]');
  expect(menus).toHaveLength(2 * csv.columns.length);
  return [...menus].flatMap((menu) => {
    const style = getComputedStyle(menu);
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    // Not clientWidth, which leaves out a text input's padding.
    const room = [
      style.paddingLeft,
      style.paddingRight,
      style.borderLeftWidth,
      style.borderRightWidth,
    ].reduce(
      (left, edge) => left - parseFloat(edge),
      menu.getBoundingClientRect().width,
    );
    const choice = shownChoice(menu);
    const needed = context.measureText(choice).width;
    return needed > room
      ? [`${choice}: ${Math.ceil(needed)} px in ${Math.floor(room)}`]
      : [];
  });
}

describe.each(GRIDS)("%s column grid", (_name, node) => {
  test.each([375, 600, 601, 760, 793, 1081, 1117])(
    "shows each menu's whole choice at %i px",
    async (width) => {
      await page.viewport(width, 800);
      app.render(
        createElement(
          "div",
          { className: `${styles.grid} ${styles.gridLedger}` },
          createElement("div", { className: styles.work }, node()),
        ),
      );
      await expect.element(page.getByRole("table")).toBeInTheDocument();
      expect(cutChoices()).toEqual([]);
      expect(lostContent(app.container)).toEqual([]);
      for (const name of ["Column", "Type", "How it is used"])
        await expect
          .element(page.getByRole("columnheader", { name, exact: true }))
          .toBeInTheDocument();
      for (const header of app.container.querySelectorAll("tbody th"))
        expect(getComputedStyle(header).textTransform).toBe("none");
    },
  );

  async function renderAt(width: number): Promise<void> {
    await page.viewport(width, 800);
    app.render(
      createElement(
        "div",
        { className: `${styles.grid} ${styles.gridLedger}` },
        createElement("div", { className: styles.work }, node()),
      ),
    );
    await expect.element(page.getByRole("table")).toBeInTheDocument();
  }

  /** Whether the first row's two menus are on one line. */
  function sideBySide(): boolean {
    const [type, use] = [
      ...app.container.querySelectorAll("tbody tr:first-child td"),
    ].map((cell) => cell.getBoundingClientRect().top);
    return type === use;
  }

  test.each([320, 340, 360, 379, 893, 1217])(
    "stacks each row's menus with their whole choices at %i px",
    async (width) => {
      await renderAt(width);
      expect(sideBySide()).toBe(false);
      expect(cutChoices()).toEqual([]);
      expect(lostContent(app.container)).toEqual([]);
    },
  );

  test.each([894, 992, 1080, 1218, 1280, 1366, 1400])(
    "shows each menu's whole choice side by side at %i px",
    async (width) => {
      await renderAt(width);
      expect(sideBySide()).toBe(true);
      expect(cutChoices()).toEqual([]);
      expect(lostContent(app.container)).toEqual([]);
    },
  );

  test.each([320, 894, 1218])(
    "wraps a long column name, leaving the menus their room, at %i px",
    async (width) => {
      await renderAt(width);
      const table = app.container.querySelector("table")!;
      const before = table.getBoundingClientRect().width;
      app.container.querySelector("tbody th bdi")!.textContent =
        "mothers_maiden_name_as_recorded_at_intake";
      expect(table.getBoundingClientRect().width).toBe(before);
      expect(cutChoices()).toEqual([]);
      expect(lostContent(app.container)).toEqual([]);
    },
  );
});
