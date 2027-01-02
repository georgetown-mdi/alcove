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

import {
  acceptorColumnsEditorState,
  acceptorInitialColumnsState,
  acceptorVerdict,
} from "@exchange/acceptorColumnsModel";
import { AcceptorColumnsStep } from "@exchange/AcceptorColumnsStep";
import { MatchingSharingSection } from "@exchange/MatchingSharingSection";
import styles from "@styles/app.module.css";

import { acceptorTerms } from "./acceptFixtures";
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

const columnsState = {
  ...acceptorInitialColumnsState(csv.columns),
  metadata,
};
const editorState = acceptorColumnsEditorState(
  columnsState,
  acceptorTerms,
  csv.rawRows,
);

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
      createElement(AcceptorColumnsStep, {
        linkageTerms: acceptorTerms,
        columns: csv.columns,
        sanitizedColumnPositions: [],
        columnsState,
        editorState,
        verdict: acceptorVerdict(csv.columns, acceptorTerms, editorState),
        onMetadataChange: noop,
        onRemap: noop,
        onReset: noop,
        onLaunch: noop,
        onBack: noop,
      }),
  ],
];

const app = createAppMount();

afterEach(app.unmount);

afterAll(async () => {
  await page.viewport(1280, 800);
});

/** Each menu under the page too narrow for the choice it shows. */
function cutChoices(): Array<string> {
  const context = document.createElement("canvas").getContext("2d")!;
  const menus = app.container.querySelectorAll("table select");
  expect(menus).toHaveLength(2 * csv.columns.length);
  return [...menus].flatMap((menu) => {
    const style = getComputedStyle(menu);
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const room = [
      style.paddingLeft,
      style.paddingRight,
      style.borderLeftWidth,
      style.borderRightWidth,
    ].reduce(
      (left, edge) => left - parseFloat(edge),
      menu.getBoundingClientRect().width,
    );
    const choice = (menu as HTMLSelectElement).selectedOptions[0].text;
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

  /** Render the grid in a `width` px window, `scrollbar` px of it taken by a
   * scrollbar, which the media ranges count in the window's width. */
  async function renderAt(width: number, scrollbar = 0): Promise<void> {
    await page.viewport(width, 800);
    app.render(
      createElement(
        "div",
        {
          className: `${styles.grid} ${styles.gridLedger}`,
          style: { marginInlineEnd: scrollbar },
        },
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

  /** The words shown over each menu, by the menu's name. */
  function menuLabels(): Array<[name: string, shown: string]> {
    return [...app.container.querySelectorAll("table select")].map((menu) => {
      const label = menu.closest("td")?.querySelector("[aria-hidden]");
      const above =
        label instanceof HTMLElement &&
        label.checkVisibility() &&
        label.getBoundingClientRect().bottom <=
          menu.getBoundingClientRect().top;
      return [
        menu.getAttribute("aria-label") ?? "",
        above ? label.textContent : "",
      ];
    });
  }

  test("labels each menu with its header word where the header row is out of sight", async () => {
    await renderAt(390);
    const labels = menuLabels();
    expect(labels.map(([, shown]) => shown)).toEqual(
      csv.columns.flatMap(() => ["Type", "How it is used"]),
    );
    for (const [name, shown] of labels) expect(name).toContain(shown);

    await renderAt(1280);
    expect(menuLabels().map(([, shown]) => shown)).toEqual(
      csv.columns.flatMap(() => ["", ""]),
    );
  });

  test("has no side borders where its menus are stacked", async () => {
    await renderAt(390);
    for (const element of app.container.querySelectorAll(
      "table, tbody th, tbody td",
    )) {
      const { borderLeftWidth, borderRightWidth } = getComputedStyle(element);
      expect([borderLeftWidth, borderRightWidth]).toEqual(["0px", "0px"]);
    }
  });

  describe.each([0, 15])("with a %i px scrollbar", (scrollbar) => {
    test.each([320, 349, 350, 375, 793, 1081, 1117])(
      "stacks each row's menus with their whole choices at %i px",
      async (width) => {
        await renderAt(width, scrollbar);
        expect(sideBySide()).toBe(false);
        expect(cutChoices()).toEqual([]);
        expect(lostContent(app.container)).toEqual([]);
      },
    );

    test.each([794, 900, 992, 1080, 1118, 1200, 1280, 1366, 1400])(
      "shows each menu's whole choice side by side at %i px",
      async (width) => {
        await renderAt(width, scrollbar);
        expect(sideBySide()).toBe(true);
        expect(cutChoices()).toEqual([]);
        expect(lostContent(app.container)).toEqual([]);
      },
    );
  });

  test.each([320, 794, 1118])(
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
