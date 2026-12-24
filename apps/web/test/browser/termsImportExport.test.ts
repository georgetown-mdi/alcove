/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import {
  buildAdvancedTerms,
  seedAdvancedInvite,
} from "@psi/authoring/advancedInvite";
import {
  editorFromCsv,
  editorWithColumnDisclosure,
  editorWithColumnType,
  editorWithPastedConfiguration,
} from "@psi/inviterEditor";
import { exportLinkageTerms } from "@psi/linkageTermsIO";

import { TermsImportExport } from "@components/TermsImportExport";

import { createAppMount } from "./renderApp";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type { CleaningNotLoaded } from "@psi/authoring/advancedInvite";

const COLUMNS = ["ssn", "ssn4", "first_name", "last_name", "dob"];

const app = createAppMount();

function mountEditor(notLoaded: ReadonlyArray<CleaningNotLoaded> = []) {
  const { draft, seed } = seedAdvancedInvite("County Health Dept", COLUMNS);
  const currentTerms = buildAdvancedTerms(draft);
  app.render(
    createElement(TermsImportExport, {
      currentTerms,
      pasted: () => ({ editor: { seed, draft }, notLoaded }),
      onImport: () => {},
    }),
  );
  return currentTerms;
}

const pasteBox = () =>
  page.getByRole("textbox", {
    name: "Paste a JSON or YAML linkage-terms document to import",
  });
const importButton = () => page.getByRole("button", { name: "Import" });

afterEach(app.unmount);

describe("TermsImportExport", () => {
  test("editing the paste box after a failed import clears the rejection alert", async () => {
    mountEditor();
    await userEvent.fill(pasteBox(), "not json or yaml: [");
    await userEvent.click(importButton());
    await expect
      .element(page.getByText("Could not import these terms"))
      .toBeInTheDocument();

    await userEvent.type(pasteBox(), " ");
    await expect
      .element(page.getByText("Could not import these terms"))
      .not.toBeInTheDocument();
    expect(page.getByRole("status").element().textContent).toBe("");
  });

  test("a valid import after a failed one succeeds without the stale error lingering", async () => {
    const currentTerms = mountEditor();
    await userEvent.fill(pasteBox(), "not json or yaml: [");
    await userEvent.click(importButton());
    await expect
      .element(page.getByText("Could not import these terms"))
      .toBeInTheDocument();

    await userEvent.clear(pasteBox());
    await userEvent.fill(pasteBox(), exportLinkageTerms(currentTerms, "json"));
    await userEvent.click(importButton());
    await expect
      .element(
        page
          .getByText("Imported. Review the loaded terms before you continue.")
          .first(),
      )
      .toBeInTheDocument();
    expect(page.getByText("Could not import these terms").query()).toBeNull();
  });

  test("states why each field's cleaning did not load", async () => {
    const currentTerms = mountEditor([
      { output: "middle_name", input: "middle", reason: "no-field" },
      { output: "ssn", input: "SSN_RAW", reason: "no-column" },
      { output: "first_name", input: "first_name", reason: "not-matching" },
      {
        output: "last_name",
        input: "dob",
        reason: "other-type",
        fieldType: "last_name",
      },
      {
        output: "x4",
        input: "SSN_RAW",
        reason: "other-name",
        fieldType: "ssn4",
        builtType: "ssn",
      },
      {
        output: "ssn4",
        input: "SSN_RAW",
        reason: "other-name",
        fieldType: "ssn",
        builtType: "ssn4",
      },
    ]);
    await userEvent.fill(pasteBox(), exportLinkageTerms(currentTerms, "json"));
    await userEvent.click(importButton());
    await expect
      .element(
        page.getByText("Some cleaning steps were not loaded", { exact: true }),
      )
      .toBeInTheDocument();
    expect(page.getByRole("status").element().textContent).toBe(
      "Imported, but some cleaning steps were not loaded. " +
        "middle_name: these terms declare no field of that name. " +
        "ssn: your file has no column named SSN_RAW. " +
        "first_name: your column first_name is not used to match. Set it " +
        'to "Used to match - not sent" under Matching & sharing, then paste ' +
        "the configuration again. " +
        "last_name: your column dob is not a Last name column. Set its type " +
        "under Matching & sharing, then paste the configuration again. " +
        "x4: a Last 4 of Social Security number field taken from your " +
        "column SSN_RAW loads only under its standard name, ssn4. Rename " +
        "the field in the configuration, then paste the configuration " +
        "again. " +
        "ssn4: the name ssn4 cannot name a Social Security number field " +
        "taken from your column SSN_RAW, because it is the standard name " +
        "of a Last 4 of Social Security number field. Rename the field in " +
        "the configuration, then paste the configuration again. " +
        "Review the loaded terms before you continue.",
    );
  });
});

test("an import that leaves a Common ID without a column names it and where to choose", async () => {
  const currentTerms = mountEditor([
    { output: "member number", reason: "column-not-stated" },
  ]);
  await userEvent.fill(pasteBox(), exportLinkageTerms(currentTerms, "json"));
  await userEvent.click(importButton());
  await expect
    .element(page.getByText("A Common ID has no column yet", { exact: true }))
    .toBeInTheDocument();
  expect(page.getByRole("status").element().textContent).toBe(
    "Imported, but not every Common ID has a column. " +
      "member number: nothing says which of your columns holds this Common " +
      "ID. Choose its column under Cleaning. " +
      "Review the loaded terms before you continue.",
  );
});

describe("TermsImportExport checks the draft a paste produces", () => {
  const clients: AcquiredCsv = {
    fileName: "clients.csv",
    sizeBytes: 1024,
    rawRows: [
      {
        first_name: "Ann",
        last_name: "Lee",
        dob: "01/02/1990",
        program_code: "A",
      },
    ],
    columns: ["first_name", "last_name", "dob", "program_code"],
    rowCount: 1,
  };

  /** Mount the import box over `editor`, loading a paste as the inviter
   * screen does. Returns the editors an import loaded. */
  function mountPasteOver(editor: InviterEditor): Array<InviterEditor> {
    const imported: Array<InviterEditor> = [];
    app.render(
      createElement(TermsImportExport, {
        currentTerms: buildAdvancedTerms(editor.draft),
        pasted: (terms, standardization) =>
          editorWithPastedConfiguration(
            editor,
            clients,
            terms,
            standardization,
          ),
        onImport: (loaded) => imported.push(loaded),
      }),
    );
    return imported;
  }

  async function pasteAndImport(document: object) {
    await userEvent.fill(pasteBox(), JSON.stringify(document));
    await userEvent.click(importButton());
    await expect
      .element(page.getByText("Could not import these terms"))
      .toBeInTheDocument();
    expect(page.getByRole("status").element().textContent).toMatch(
      /^These terms set custom constraints on one or more linkage fields/,
    );
  }

  test("refuses a pasted cleaning that declares a field with custom constraints", async () => {
    const editor = editorFromCsv("County Health Dept", clients);
    const imported = mountPasteOver(editor);
    const terms = buildAdvancedTerms(editor.draft);
    await pasteAndImport({
      linkage_terms: snakeizeKeys({
        ...terms,
        linkageFields: [
          ...terms.linkageFields,
          {
            name: "first_name_2",
            type: "first_name",
            constraints: { affixesAllowed: true, allowedCharacters: "A-Z" },
          },
        ],
        linkageKeys: [
          ...terms.linkageKeys,
          {
            name: "first_name_2 + DOB",
            elements: [{ field: "first_name_2" }, { field: "date_of_birth" }],
          },
        ],
      }),
      standardization: [
        { output: "first_name", input: "first_name", steps: [] },
        { output: "first_name_2", input: "first_name", steps: [] },
      ],
    });
    expect(imported).toEqual([]);
  });

  test("refuses a pasted last-four field typed as a Social Security number in the words for its type", async () => {
    const withSsn: AcquiredCsv = {
      ...clients,
      rawRows: [{ ...clients.rawRows[0], ssn: "078-05-1120" }],
      columns: [...clients.columns, "ssn"],
    };
    const editor = editorFromCsv("County Health Dept", withSsn);
    const imported: Array<InviterEditor> = [];
    app.render(
      createElement(TermsImportExport, {
        currentTerms: buildAdvancedTerms(editor.draft),
        pasted: (terms, standardization) =>
          editorWithPastedConfiguration(
            editor,
            withSsn,
            terms,
            standardization,
          ),
        onImport: (loaded) => imported.push(loaded),
      }),
    );
    const terms = buildAdvancedTerms(editor.draft);
    await userEvent.fill(
      pasteBox(),
      JSON.stringify({
        linkage_terms: snakeizeKeys({
          ...terms,
          linkageFields: terms.linkageFields.map((field) =>
            field.name === "ssn4" ? { name: "ssn4", type: "ssn" } : field,
          ),
        }),
        standardization: [{ output: "ssn4", input: "ssn", steps: [] }],
      }),
    );
    await userEvent.click(importButton());
    await expect
      .element(page.getByText("Could not import these terms"))
      .toBeInTheDocument();
    expect(page.getByRole("status").element().textContent).toBe(
      "ssn4: these terms declare it as a Social Security number field, but " +
        "your columns build a field of that name as a Last 4 of Social " +
        "Security number field, so the terms are refused. The name ssn4 " +
        "cannot name a Social Security number field, because it is the " +
        "standard name of a Last 4 of Social Security number field. Rename " +
        "the field in the configuration, then paste the configuration again.",
    );
    expect(imported).toEqual([]);
  });

  test("refuses custom constraints on a field a column retyped before the paste supplies", async () => {
    let editor = editorFromCsv("County Health Dept", clients);
    editor = editorWithColumnType(
      editor,
      clients,
      "program_code",
      "ssn",
    ).editor;
    editor = editorWithColumnDisclosure(
      editor,
      clients,
      "program_code",
      "match",
    ).editor;
    const imported = mountPasteOver(editor);
    const terms = buildAdvancedTerms(editor.draft);
    await pasteAndImport({
      linkage_terms: snakeizeKeys({
        ...terms,
        linkageFields: terms.linkageFields.map((field) =>
          field.type === "ssn"
            ? { ...field, constraints: { exclude: ["999999999"] } }
            : field,
        ),
      }),
    });
    expect(imported).toEqual([]);
  });
});
