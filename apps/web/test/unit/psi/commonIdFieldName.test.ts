import { describe, expect, test } from "vitest";

import {
  buildAdvancedInvite,
  buildAdvancedTerms,
  commonIdFields,
  commonIdNames,
  inviterExchangeDataSpec,
  removeElement,
} from "@psi/authoring/advancedInvite";
import {
  editorFromCsv,
  editorWithBuiltInKeys,
  editorWithColumnDisclosure,
  editorWithColumnType,
  editorWithCommonIdName,
  editorWithFieldInput,
  editorWithFieldRemoved,
  editorWithImportedTerms,
  editorWithKeyEnabled,
  editorWithRecommendedCleaning,
  metadataLabelingRows,
} from "@psi/inviterEditor";
import { reviewValidation, spineProblems } from "@psi/inviterModel";
import { configurationHandBack } from "@console/configurationHandBack";
import { exportLinkageTerms } from "@psi/linkageTermsIO";
import { isolatedColumnName } from "@components/ColumnName";
import { linkageFieldLabel } from "@psi/authoring/linkageFieldLabel";

import { RECEIPTS_DEFAULT } from "@psi/receiptsModel";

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

const two = csvOf(["Medicaid ID", "case", "last_name"]);

/** A session over two common IDs, each read by its own key. */
function twoCommonIds(): InviterEditor {
  const { editor } = editorWithColumnType(
    editorFromCsv("Dana", two),
    two,
    "case",
    "common_id",
  );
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
  return editorWithImportedTerms(editor, two, terms, editor.draft.metadata);
}

/** Each common ID field: its column, its control's text, whether refused. */
const named = ({ draft }: InviterEditor) =>
  commonIdFields(draft).map(({ column, typed, problem }) => [
    column,
    typed,
    problem !== undefined,
  ]);

/** The names a session's built terms and cleaning give each column's field. */
const builtNames = ({ draft }: InviterEditor) => {
  const { linkageTerms, standardization } = buildAdvancedInvite(draft);
  return linkageTerms.linkageFields.map(({ name }) => [
    standardization.find(({ output }) => output === name)?.input,
    name,
  ]);
};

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
      name: "common_id",
      typed: " Member number ",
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
      buildAdvancedInvite(after.draft),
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
    expect(control(after).typed).toBe("Member number");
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
      name: "common_id",
      typed: "last_name",
    });
  });

  test("a refused name blocks nothing while its field is gone", () => {
    const refused = editorWithCommonIdName(seeded(), "common_id", "");
    const { editor } = editorWithColumnType(
      refused,
      csv,
      "Medicaid ID",
      "other",
    );
    expect(commonIdFields(editor.draft)).toEqual([]);
    expect(reviewValidation(editor).errors.fieldName).toBeUndefined();
  });

  test("a column edit that brings the name in for another field is stated, and renaming leaves that field and its keys", () => {
    const { editor } = editorWithColumnType(
      editorWithCommonIdName(seeded(), "common_id", "ssn"),
      csv,
      "extra",
      "ssn",
    );
    expect(control(editor).problem).toBe(
      "Another field already has this Common ID name. Enter a different one.",
    );
    const { errors } = reviewValidation(editor);
    expect(Object.keys(errors)).toEqual(["fieldName"]);

    const renamed = editorWithCommonIdName(
      editor,
      "common_id",
      "Member number",
    );
    expect(control(renamed).typed).toBe("Member number");
    expect(renamed.draft.keys).toEqual(editor.draft.keys);
    expect(reviewValidation(renamed).canGenerate).toBe(true);
    expect(renamed.draft.standardization).toContainEqual(
      expect.objectContaining({ output: "ssn", input: "extra" }),
    );
  });

  test("two fields are named apart, and a name one gives up goes to the other", () => {
    const editor = twoCommonIds();
    expect(named(editor)).toEqual([
      ["Medicaid ID", "one", false],
      ["case", "two", false],
    ]);
    const refused = editorWithCommonIdName(editor, "two", "one");
    expect(named(refused)).toEqual([
      ["Medicaid ID", "one", true],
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

  test("a rename survives a change of the column's type, and of its use, and back", () => {
    const before = editorWithCommonIdName(
      imported(),
      "common_id",
      "Member number",
    );
    const { linkageTerms, standardization } = buildAdvancedInvite(before.draft);
    expect(linkageTerms.linkageKeys).toEqual(
      termsOver("Member number").linkageKeys,
    );
    const typed = (from: InviterEditor, type: "other" | "common_id") =>
      editorWithColumnType(from, csv, "Medicaid ID", type).editor;
    const used = (from: InviterEditor, choice: "ignored" | "match") =>
      editorWithColumnDisclosure(from, csv, "Medicaid ID", choice).editor;
    for (const after of [
      typed(typed(before, "other"), "common_id"),
      used(used(before, "ignored"), "match"),
    ]) {
      expect(control(after)).toEqual(control(before));
      const validation = reviewValidation(after);
      expect(validation.canGenerate).toBe(true);
      expect(validation.terms).toEqual(linkageTerms);
      const built = buildAdvancedInvite(after.draft);
      expect(built.standardization).toHaveLength(standardization.length);
      expect(built.standardization).toEqual(
        expect.arrayContaining(standardization),
      );
    }
  });

  const wide = csvOf(["Medicaid ID", "case", "first_name", "last_name", "dob"]);
  const withType = (
    from: InviterEditor,
    column: string,
    type: "other" | "common_id",
  ) => editorWithColumnType(from, wide, column, type).editor;

  /** A session with `case` typed as a second common ID column, over imported
   * terms whose keys read a common ID field of each of `names`. */
  function overTwoColumns(names: Array<string>): InviterEditor {
    const editor = withType(editorFromCsv("Dana", wide), "case", "common_id");
    return editorWithImportedTerms(
      editor,
      wide,
      {
        ...termsOver("one"),
        linkageFields: names.map((name) => ({ name, type: "common_id" })),
        linkageKeys: names.map((name) => ({
          name: `${name} key`,
          elements: [{ field: name }],
        })),
      },
      editor.draft.metadata,
    );
  }

  const rebound = editorWithFieldInput(
    editorWithCommonIdName(
      overTwoColumns(["common_id"]),
      "common_id",
      "Member number",
    ),
    "common_id",
    "case",
  );

  test.each([
    { edit: "a rebinding", column: "case", after: rebound },
    {
      edit: "a rebinding and back",
      column: "Medicaid ID",
      after: editorWithFieldInput(rebound, "common_id", "Medicaid ID"),
    },
    {
      // Turning the key off withdraws the cleaning, and the binding with it.
      edit: "a rebinding, then its key off and on",
      column: "Medicaid ID",
      after: editorWithKeyEnabled(
        editorWithKeyEnabled(rebound, 0, false),
        0,
        true,
      ),
    },
  ])("the name follows its field through $edit", ({ column, after }) => {
    expect(named(after)).toEqual([[column, "Member number", false]]);
    expect(builtNames(after)).toEqual([[column, "Member number"]]);
    const { terms, canGenerate } = reviewValidation(after);
    expect(canGenerate).toBe(true);
    if (terms === undefined) throw new Error("expected built terms");
    expect(terms.linkageKeys[0].elements).toEqual([{ field: "Member number" }]);
    const file = exportLinkageTerms(terms, "json");
    expect(file).toContain("Member number");
    expect(file).not.toMatch(/"(name|field)": *"common_id"/);
    // No entry is left behind for a column the field was bound to.
    expect(after.draft.commonIdNames).toEqual([
      { column, field: "common_id", typed: "Member number" },
    ]);
  });

  test("a removed field, and its name, do not return with its column", () => {
    const removed = editorWithFieldRemoved(
      editorWithCommonIdName(
        overTwoColumns(["one", "two"]),
        "two",
        "Case number",
      ),
      "two",
    );
    expect(removed.draft.commonIdNames).toEqual([]);
    expect(
      named(withType(withType(removed, "case", "other"), "case", "common_id")),
    ).toEqual([["Medicaid ID", "one", false]]);
  });

  test("the built-in rules clear every typed name, and no field returns", () => {
    const reset = editorWithBuiltInKeys(
      editorWithCommonIdName(
        editorWithCommonIdName(overTwoColumns(["one", "two"]), "one", "A"),
        "two",
        "B",
      ),
      wide,
    );
    expect(reset.draft.commonIdNames).toBeUndefined();
    expect(named(reset)).toEqual([["Medicaid ID", "common_id", false]]);
    const away = withType(reset, "Medicaid ID", "other");
    expect(named(withType(away, "Medicaid ID", "common_id"))).toEqual(
      named(reset),
    );
  });

  test("another column typed Common ID does not take a retyped one's name", () => {
    const away = withType(
      editorWithCommonIdName(
        editorFromCsv("Dana", wide),
        "common_id",
        "Member number",
      ),
      "Medicaid ID",
      "other",
    );
    const other = withType(away, "case", "common_id");
    expect(named(other)).toEqual([["case", "common_id", false]]);

    const both = editorWithCommonIdName(
      overTwoColumns(["common_id"]),
      "common_id",
      "Member number",
    );
    const left = withType(both, "Medicaid ID", "other");
    expect(named(left)).toEqual([["case", "common_id", false]]);
    expect(builtNames(left)).toEqual([["case", "common_id"]]);
  });

  test("the control stays under its column when another column's field has the same name", () => {
    const after = editorWithColumnType(
      editorWithCommonIdName(seeded(), "common_id", "ssn"),
      csv,
      "extra",
      "ssn",
    ).editor;
    expect(named(after)).toEqual([["Medicaid ID", "ssn", true]]);
  });

  test("a refused name stays as typed, and applies once a key edit frees it", () => {
    const refused = editorWithCommonIdName(imported(), "common_id", "start");
    expect(reviewValidation(refused).canGenerate).toBe(false);
    const freed: InviterEditor = {
      ...refused,
      draft: removeElement(refused.draft, 0, 1),
    };
    expect(control(freed)).toEqual({
      column: "Medicaid ID",
      name: "common_id",
      typed: "start",
    });
    expect(
      buildAdvancedTerms(freed.draft).linkageKeys[0].elements[0].field,
    ).toBe("start");
  });

  test("the name a key's missing-field condition reads is refused at the name", () => {
    // No date-of-birth column: only the built-in keys' condition names it.
    const editor = editorFromCsv(
      "Dana",
      csvOf(["Medicaid ID", "first_name", "last_name", "phone"]),
    );
    const { terms, errors } = reviewValidation(editor);
    expect(errors).toEqual({});
    expect(terms?.linkageKeys.map(({ condition }) => condition)).toContainEqual(
      { missingField: "date_of_birth" },
    );
    expect(
      reviewValidation(
        editorWithCommonIdName(editor, "common_id", "date_of_birth"),
      ).errors,
    ).toEqual({
      fieldName:
        "Another field already has this Common ID name. Enter a different one.",
    });
  });

  test("a condition reading a common ID states its built name", () => {
    const editor = twoCommonIds();
    const withCondition: InviterEditor = {
      ...editor,
      draft: {
        ...editor.draft,
        keys: [
          {
            enabled: true,
            key: {
              name: "two where no one",
              elements: [{ field: "two" }],
              condition: { missingField: "one" },
            },
          },
        ],
      },
    };
    const [key] = buildAdvancedTerms(
      editorWithCommonIdName(withCondition, "one", "Member number").draft,
    ).linkageKeys;
    expect(key.condition).toEqual({ missingField: "Member number" });
  });

  test("restoring the recommended cleaning keeps each field, its name and its column", () => {
    const before = editorWithCommonIdName(
      editorWithCommonIdName(twoCommonIds(), "one", "Member number"),
      "two",
      "Case number",
    );
    const after = editorWithRecommendedCleaning(before, two);
    expect(named(after)).toEqual(named(before));
    expect(builtNames(after)).toEqual([
      ["Medicaid ID", "Member number"],
      ["case", "Case number"],
    ]);
    expect(reviewValidation(after).canGenerate).toBe(true);
  });

  test("two fields swap names once both are typed", () => {
    const half = editorWithCommonIdName(twoCommonIds(), "one", "two");
    expect(reviewValidation(half).canGenerate).toBe(false);
    const swapped = editorWithCommonIdName(half, "two", "one");
    expect(named(swapped)).toEqual([
      ["Medicaid ID", "two", false],
      ["case", "one", false],
    ]);
    expect(builtNames(swapped)).toEqual([
      ["Medicaid ID", "two"],
      ["case", "one"],
    ]);
    expect(
      reviewValidation(swapped).terms?.linkageKeys.map(({ elements }) =>
        elements.map(({ field }) => field),
      ),
    ).toEqual([["two"], ["one"]]);
  });

  test("the terms, the cleaning, the exported file and the saved configuration agree on the name", () => {
    const { draft, ...session } = editorWithCommonIdName(
      imported("case number"),
      "case number",
      "Member number",
    );
    const { linkageTerms, standardization } = buildAdvancedInvite(draft);
    expect(reviewValidation({ ...session, draft }).terms).toEqual(linkageTerms);
    expect(standardization).toContainEqual(
      expect.objectContaining({
        output: "Member number",
        input: "Medicaid ID",
      }),
    );
    for (const format of ["json", "yaml"] as const) {
      const file = exportLinkageTerms(linkageTerms, format);
      expect(file).toContain("Member number");
      expect(file).not.toContain("case number");
    }
    expect(
      configurationHandBack({
        editor: { ...session, draft },
        csvDelimiter: undefined,
        receipts: RECEIPTS_DEFAULT,
      }),
    ).toMatchObject({ linkageTerms, standardization });
    // The key matches on the column, so it does not label the rows.
    expect(metadataLabelingRows(draft)).toEqual(draft.metadata);
  });

  test("an imported configuration builds back to the same file, its names untouched", () => {
    const lastName = buildAdvancedTerms(seeded().draft).linkageFields.filter(
      ({ type }) => type === "last_name",
    );
    // The untouched name is not normalized: the last one is decomposed.
    for (const name of ["common_id", "case number", " Ide\u0301e "]) {
      const document: LinkageTerms = {
        ...termsOver(name),
        linkageFields: [...lastName, { name, type: "common_id" }],
      };
      const { draft } = editorWithImportedTerms(seeded(), csv, document);
      for (const format of ["json", "yaml"] as const)
        expect(exportLinkageTerms(buildAdvancedTerms(draft), format)).toBe(
          exportLinkageTerms(document, format),
        );
      expect(commonIdNames(draft).size).toBe(0);
    }
  });

  const withMaiden = csvOf([
    "Medicaid ID",
    "first_name",
    "last_name",
    "dob",
    "maiden",
  ]);

  /** A file that names a second last-name field `common_id`, imported while no
   * column is typed as a common ID. The field reads the `maiden` column. */
  function lastNameFieldNamedCommonId(): InviterEditor {
    const { editor } = editorWithColumnType(
      editorWithColumnType(
        editorFromCsv("Dana", withMaiden),
        withMaiden,
        "maiden",
        "last_name",
      ).editor,
      withMaiden,
      "Medicaid ID",
      "other",
    );
    const terms = buildAdvancedTerms(editor.draft);
    return editorWithImportedTerms(
      editor,
      withMaiden,
      {
        ...terms,
        linkageFields: [
          ...terms.linkageFields,
          { name: "common_id", type: "last_name" },
        ],
        linkageKeys: [{ name: "maiden", elements: [{ field: "common_id" }] }],
      },
      editor.draft.metadata,
    );
  }

  test.each([
    {
      held: "a common ID named ssn, with a column then typed SSN",
      name: "ssn",
      other: "extra",
      blocked: () =>
        editorWithColumnType(imported("ssn"), csv, "extra", "ssn").editor,
      cleared: (editor: InviterEditor) =>
        editorWithColumnType(editor, csv, "extra", "other").editor,
    },
    {
      held: "a last-name field named common_id, with a column then typed Common ID",
      name: "common_id",
      other: "maiden",
      blocked: () =>
        editorWithColumnType(
          lastNameFieldNamedCommonId(),
          withMaiden,
          "Medicaid ID",
          "common_id",
        ).editor,
      cleared: (editor: InviterEditor) =>
        editorWithColumnType(editor, withMaiden, "maiden", "other").editor,
    },
  ])(
    "$held blocks creating under any name until that column's type changes",
    ({ name, other, blocked, cleared }) => {
      const problem =
        `The column "${isolatedColumnName(other)}" already has a field named ` +
        `"${name}", this Common ID's original name. Change that column's type.`;
      const before = blocked();
      for (const editor of [
        before,
        editorWithCommonIdName(before, name, "Member number"),
      ]) {
        expect(control(editor)).toMatchObject({
          column: "Medicaid ID",
          problem,
        });
        expect(reviewValidation(editor)).toMatchObject({
          canGenerate: false,
          errors: { fieldName: problem },
        });
      }

      const after = cleared(before);
      expect(control(after).problem).toBeUndefined();
      expect(reviewValidation(after).canGenerate).toBe(true);
      const { linkageTerms, standardization } = buildAdvancedInvite(
        after.draft,
      );
      expect(
        linkageTerms.linkageKeys.flatMap(({ elements }) =>
          elements.map(({ field }) => field),
        ),
      ).toContain(name);
      expect(linkageTerms.linkageFields).toContainEqual({
        name,
        type: "common_id",
      });
      expect(standardization).toContainEqual(
        expect.objectContaining({ output: name, input: "Medicaid ID" }),
      );
    },
  );

  test("the key editor's field choices show the name, once where it is the label", () => {
    const label = (name: string) =>
      linkageFieldLabel({ name, type: "common_id" });
    expect(label("Member number")).toBe("Common ID (Member number)");
    expect(label("common_id")).toBe("Common ID");
    expect(label("Common ID")).toBe("Common ID");
  });
});
