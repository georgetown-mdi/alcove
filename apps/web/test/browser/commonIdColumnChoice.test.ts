/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

import {
  editorFromCsv,
  editorWithFieldInput,
  editorWithImportedTerms,
} from "@psi/inviterEditor";
import { buildAdvancedTerms } from "@psi/authoring/advancedInvite";
import { columnSamplesFromRows } from "@psi/columnSamples";
import { isolatedColumnName } from "@components/ColumnName";

import { CleaningTab } from "@exchange/CleaningTab";

import { createAppMount } from "./renderApp";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";

const csv: AcquiredCsv = {
  fileName: "clients.csv",
  sizeBytes: 1024,
  rawRows: [{ CIN: "A1", "Medicaid ID": "B2", last_name: "Lee" }],
  columns: ["CIN", "Medicaid ID", "last_name"],
  rowCount: 1,
};

const app = createAppMount();

afterEach(app.unmount);

function loaded(): InviterEditor {
  const seeded = editorFromCsv("Dana Okafor", csv);
  return editorWithImportedTerms(seeded, csv, {
    ...buildAdvancedTerms(seeded.draft),
    linkageFields: [
      { name: "member number", type: "common_id" },
      { name: "case number", type: "common_id" },
    ],
    linkageKeys: [
      {
        name: "both",
        elements: [{ field: "member number" }, { field: "case number" }],
      },
    ],
  });
}

function Session({ onEditor }: { onEditor: (editor: InviterEditor) => void }) {
  const [editor, setEditor] = useState(loaded);
  return createElement(CleaningTab, {
    editor,
    columnSamples: columnSamplesFromRows(csv.rawRows, csv.columns),
    expertMode: false,
    rates: null,
    pending: false,
    coverageUnavailable: false,
    coverageRefusedColumns: [],
    onFieldSteps: () => undefined,
    onFieldCleaningSettings: () => undefined,
    onFieldInput: (output, input) => {
      const next = editorWithFieldInput(editor, output, input);
      setEditor(next);
      onEditor(next);
    },
    onFieldAdded: () => undefined,
    onFieldRemoved: () => undefined,
    onResetCleaning: () => undefined,
    cleaningError: undefined,
    backLabel: "Review & create",
    onBack: () => undefined,
  });
}

test("each Common ID with no column is asked for by name, and the last one is still asked for", async () => {
  const editors: Array<InviterEditor> = [];
  app.render(
    createElement(Session, { onEditor: (editor) => editors.push(editor) }),
  );

  await expect
    .element(page.getByText("Choose a column for each Common ID"))
    .toBeInTheDocument();
  const member = page.getByRole("combobox", { name: /member number/ });
  await expect.element(member).toHaveValue("");
  await expect
    .element(page.getByRole("combobox", { name: /case number/ }))
    .toHaveValue("");

  await userEvent.selectOptions(member, isolatedColumnName("Medicaid ID"));

  await expect.element(member).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("heading", { name: "Cleaning" }))
    .toHaveFocus();
  await userEvent.selectOptions(
    page.getByRole("combobox", { name: /case number/ }),
    isolatedColumnName("CIN"),
  );
  await expect
    .element(page.getByText("Choose a column for each Common ID"))
    .not.toBeInTheDocument();
  expect(
    editors
      .at(-1)
      ?.draft.standardization.map(({ output, input }) => [output, input]),
  ).toEqual([
    ["member number", "Medicaid ID"],
    ["case number", "CIN"],
  ]);
});
