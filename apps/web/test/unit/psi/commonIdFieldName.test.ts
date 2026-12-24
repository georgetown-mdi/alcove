import { describe, expect, test } from "vitest";

import {
  buildAdvancedTerms,
  commonIdFields,
  inviterExchangeDataSpec,
} from "@psi/authoring/advancedInvite";
import {
  editorFromCsv,
  editorWithColumnType,
  editorWithCommonIdName,
  editorWithFieldRemoved,
  editorWithImportedTerms,
} from "@psi/inviterEditor";
import { reviewValidation, spineProblems } from "@psi/inviterModel";
import { linkageFieldLabel } from "@psi/authoring/linkageFieldLabel";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

function csvOf(columns: Array<string>): AcquiredCsv {
  return {
    fileName: "clients.csv",
    sizeBytes: 1024,
    rawRows: [Object.fromEntries(columns.map((column) => [column, "1"]))],
    columns,
    rowCount: 1,
  };
}

const csv = csvOf(["Medicaid ID", "first_name", "last_name", "dob", "extra"]);
const seeded = () => editorFromCsv("Dana", csv);

/** Terms with one key: a common ID of this name, read twice, and a last name. */
function termsOver(name: string): LinkageTerms {
  return {
    ...buildAdvancedTerms(seeded().draft),
    linkageFields: [
      { name: "last_name", type: "last_name" },
      { name, type: "common_id" },
    ],
    linkageKeys: [
      {
        name: "ID and last name",
        elements: [
          { field: name },
          { field: name, name: "start" },
          { field: "last_name" },
        ],
        swap: [name, "last_name"],
      },
    ],
  };
}

const imported = (name = "common_id") =>
  editorWithImportedTerms(seeded(), csv, termsOver(name));

/** The one common ID field's control. */
function control(editor: InviterEditor) {
  const [field, ...others] = commonIdFields(editor.draft);
  expect(others).toEqual([]);
  return field;
}

describe("naming a common ID field", () => {
  test("each starts with the name the terms give it, on the column it reads", () => {
    expect(control(seeded())).toEqual({
      column: "Medicaid ID",
      name: "common_id",
      typed: "common_id",
    });
    expect(control(imported("case number")).name).toBe("case number");
    expect(
      commonIdFields(editorFromCsv("Dana", csvOf(["last_name"])).draft),
    ).toEqual([]);
  });

  test("the name reaches the field, every element reading it, the swap and the cleaning, and nothing else", () => {
    const before = imported();
    const after = editorWithCommonIdName(
      before,
      "common_id",
      " Member number ",
    );
    expect(control(after)).toEqual({
      column: "Medicaid ID",
      name: "Member number",
      typed: "Member number",
    });
    const { terms } = reviewValidation(before);
    expect(reviewValidation(after).terms).toEqual({
      ...terms,
      linkageFields: terms?.linkageFields.map((field) =>
        field.type === "common_id"
          ? { ...field, name: "Member number" }
          : field,
      ),
      linkageKeys: termsOver("Member number").linkageKeys,
    });
    const spec = inviterExchangeDataSpec(
      buildAdvancedTerms(after.draft),
      after.draft,
    );
    expect(spec.standardization).toContainEqual(
      expect.objectContaining({
        output: "Member number",
        input: "Medicaid ID",
      }),
    );
  });

  test("a name set before any key reads the field changes no terms", () => {
    const after = editorWithCommonIdName(
      seeded(),
      "common_id",
      "Member number",
    );
    expect(control(after).name).toBe("Member number");
    expect(buildAdvancedTerms(after.draft)).toEqual(
      buildAdvancedTerms(seeded().draft),
    );
    expect(reviewValidation(after).canGenerate).toBe(true);
  });

  test.each([
    ["", "Enter a Common ID name."],
    ["   ", "Enter a Common ID name."],
    [
      "last_name",
      "Another field already has this Common ID name. Enter a different one.",
    ],
    [
      "start",
      "Another part of a linkage key already has this Common ID name. Enter a different one.",
    ],
    [
      "a\tb",
      "A Common ID name cannot contain control or text-direction characters.",
    ],
    [
      "a\u202eb",
      "A Common ID name cannot contain control or text-direction characters.",
    ],
    ["\ud800", "This Common ID name cannot be used. Enter a different one."],
    [
      "m".repeat(257),
      "This Common ID name cannot be used. Enter a different one.",
    ],
  ])(
    "%j, which the schema refuses, is kept as typed and blocks creating",
    (typed, problem) => {
      const after = editorWithCommonIdName(imported(), "common_id", typed);
      expect(control(after)).toEqual({
        column: "Medicaid ID",
        name: "common_id",
        typed,
        problem,
      });
      expect(buildAdvancedTerms(after.draft)).toEqual(
        buildAdvancedTerms(imported().draft),
      );
      expect(reviewValidation(after)).toMatchObject({
        canGenerate: false,
        errors: { fieldName: problem },
      });
      expect(spineProblems(after)).toContainEqual({
        message: problem,
        target: "columns",
      });
      const fixed = editorWithCommonIdName(after, "common_id", "Member number");
      expect(control(fixed).problem).toBeUndefined();
      expect(reviewValidation(fixed).canGenerate).toBe(true);
    },
  );

  test("a refused name applies once a column edit frees it", () => {
    const refused = editorWithCommonIdName(seeded(), "common_id", "last_name");
    const { editor } = editorWithColumnType(refused, csv, "last_name", "other");
    expect(control(editor)).toEqual({
      column: "Medicaid ID",
      name: "last_name",
      typed: "last_name",
    });
  });

  test("a refused name is dropped with its field", () => {
    const refused = editorWithCommonIdName(seeded(), "common_id", "");
    const { editor } = editorWithColumnType(
      refused,
      csv,
      "Medicaid ID",
      "other",
    );
    expect(editor.draft.refusedFieldNames).toBeUndefined();
    expect(reviewValidation(editor).errors.fieldName).toBeUndefined();
  });

  test("a column edit that brings the name in for another field is stated, and renaming leaves that field and its keys", () => {
    const named = editorWithCommonIdName(seeded(), "common_id", "ssn");
    const { editor } = editorWithColumnType(named, csv, "extra", "ssn");
    expect(control(editor).problem).toBe(
      "Another field already has this Common ID name. Enter a different one.",
    );
    const { errors } = reviewValidation(editor);
    expect(Object.keys(errors)).toEqual(["fieldName"]);

    const renamed = editorWithCommonIdName(editor, "ssn", "Member number");
    expect(control(renamed).name).toBe("Member number");
    expect(renamed.draft.keys).toEqual(editor.draft.keys);
    expect(reviewValidation(renamed).canGenerate).toBe(true);
    expect(renamed.draft.standardization).toContainEqual(
      expect.objectContaining({ output: "ssn", input: "extra" }),
    );
  });

  test("two fields are named apart, and a name one gives up goes to the other", () => {
    const columns = ["Medicaid ID", "case", "last_name"];
    const two = csvOf(columns);
    const terms: LinkageTerms = {
      ...termsOver("one"),
      linkageFields: [
        { name: "one", type: "common_id" },
        { name: "two", type: "common_id" },
      ],
      linkageKeys: [
        { name: "one", elements: [{ field: "one" }] },
        { name: "two", elements: [{ field: "two" }] },
      ],
    };
    const { editor: typed } = editorWithColumnType(
      editorFromCsv("Dana", two),
      two,
      "case",
      "common_id",
    );
    const editor = editorWithImportedTerms(
      typed,
      two,
      terms,
      typed.draft.metadata,
    );
    const named = (from: InviterEditor) =>
      commonIdFields(from.draft).map(({ column, typed: text, problem }) => [
        column,
        text,
        problem !== undefined,
      ]);
    expect(named(editor)).toEqual([
      ["Medicaid ID", "one", false],
      ["case", "two", false],
    ]);
    const refused = editorWithCommonIdName(editor, "two", "one");
    expect(named(refused)).toEqual([
      ["Medicaid ID", "one", false],
      ["case", "one", true],
    ]);
    expect(named(editorWithCommonIdName(refused, "one", "three"))).toEqual([
      ["Medicaid ID", "three", false],
      ["case", "one", false],
    ]);
    // A key still reads the removed field's name, so it is not free.
    expect(named(editorWithFieldRemoved(refused, "one"))).toEqual([
      ["case", "one", true],
    ]);
  });

  test("the key editor's field choices show the name, once where it is the label", () => {
    const label = (name: string) =>
      linkageFieldLabel({ name, type: "common_id" });
    expect(label("Member number")).toBe("Common ID (Member number)");
    expect(label("common_id")).toBe("Common ID");
    expect(label("Common ID")).toBe("Common ID");
  });
});
