import { describe, expect, test } from "vitest";

import {
  addKey,
  buildAdvancedInvite,
  buildAdvancedTerms,
  commonIdFields,
  commonIdNames,
  commonIdsToBind,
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
  editorWithPastedConfiguration,
  editorWithRecommendedCleaning,
  keySatisfiabilityFor,
  metadataLabelingRows,
  unusedCommonIds,
} from "@psi/inviterEditor";
import {
  inviterCleaningAttention,
  reviewValidation,
  spineProblems,
} from "@psi/inviterModel";
import { COMMON_ID_NEEDS_KEY_MESSAGE } from "@psi/authoring/advancedInviteValidation";
import { configurationHandBack } from "@console/configurationHandBack";
import { defaultStepsForType } from "@alcove/standardization/builtInStandardization";
import { exportLinkageTerms } from "@psi/linkageTermsIO";
import { isolatedColumnName } from "@components/ColumnName";
import { linkageFieldLabel } from "@psi/authoring/linkageFieldLabel";

import { RECEIPTS_DEFAULT } from "@psi/receiptsModel";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type { AdvancedInviteDraft } from "@psi/authoring/advancedInvite";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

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
  return editorWithFieldInput(
    editorWithFieldInput(
      editorWithImportedTerms(editor, two, terms, editor.draft.metadata),
      "one",
      "Medicaid ID",
    ),
    "two",
    "case",
  );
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

  describe("columns typed Common ID in the grid", () => {
    const three = csvOf(["Medicaid ID", "case", "plan", "last_name"]);

    /** A session over a file one of whose columns is a common ID by its name,
     * and two are typed as one. */
    const typedInGrid = () =>
      ["case", "plan"].reduce(
        (from, column) =>
          editorWithColumnType(from, three, column, "common_id").editor,
        editorFromCsv("Dana", three),
      );

    /** Each field in a key of its own. */
    const eachInAKey = (editor: InviterEditor): InviterEditor => ({
      ...editor,
      draft: commonIdFields(editor.draft).reduce<AdvancedInviteDraft>(
        (draft, { name }) => addKey(draft, name),
        { ...editor.draft, keys: [] },
      ),
    });

    test("each has a field to name at once, and no key reads one", () => {
      const editor = typedInGrid();
      expect(named(editor)).toEqual([
        ["Medicaid ID", "common_id", false],
        ["case", "common_id_2", false],
        ["plan", "common_id_3", false],
      ]);
      expect(editor.draft.keys).toEqual(
        editorFromCsv("Dana", three).draft.keys,
      );
      expect(
        buildAdvancedTerms(editor.draft).linkageFields.map(({ type }) => type),
      ).not.toContain("common_id");
    });

    test("each reaches the terms as its own field, under the name typed for it", () => {
      const names = ["Medicaid number", "Case number", "Plan code"];
      const editor = eachInAKey(
        ["common_id", "common_id_2", "common_id_3"].reduce(
          (from, name, at) => editorWithCommonIdName(from, name, names[at]),
          typedInGrid(),
        ),
      );
      expect(builtNames(editor)).toEqual([
        ["Medicaid ID", "Medicaid number"],
        ["case", "Case number"],
        ["plan", "Plan code"],
      ]);
      const { terms, canGenerate } = reviewValidation(editor);
      expect(canGenerate).toBe(true);
      expect(terms?.linkageFields).toEqual(
        names.map((name) => ({ name, type: "common_id" })),
      );
      expect(terms?.linkageKeys.map(({ elements }) => elements)).toEqual(
        names.map((field) => [expect.objectContaining({ field })]),
      );
    });

    test("two swap names once both are typed", () => {
      const half = editorWithCommonIdName(
        eachInAKey(typedInGrid()),
        "common_id",
        "common_id_2",
      );
      expect(reviewValidation(half).canGenerate).toBe(false);
      const swapped = editorWithCommonIdName(half, "common_id_2", "common_id");
      expect(reviewValidation(swapped).canGenerate).toBe(true);
      expect(builtNames(swapped)).toEqual([
        ["Medicaid ID", "common_id_2"],
        ["case", "common_id"],
        ["plan", "common_id_3"],
      ]);
    });

    test("one set not to match gives up its field, and the others keep theirs", () => {
      const { editor } = editorWithColumnDisclosure(
        typedInGrid(),
        three,
        "case",
        "ignored",
      );
      expect(named(editor)).toEqual([
        ["Medicaid ID", "common_id", false],
        ["plan", "common_id_3", false],
      ]);
    });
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
   * terms whose keys read a common ID field of each of `names`, the first of
   * them read from `Medicaid ID`. */
  function overTwoColumns(names: Array<string>): InviterEditor {
    const editor = withType(editorFromCsv("Dana", wide), "case", "common_id");
    return editorWithFieldInput(
      editorWithImportedTerms(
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
      ),
      names[0],
      "Medicaid ID",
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
      edit: "a rebinding, then its key off and on",
      column: "case",
      after: editorWithKeyEnabled(
        editorWithKeyEnabled(rebound, 0, false),
        0,
        true,
      ),
    },
  ])("the name follows its field through $edit", ({ column, after }) => {
    expect(named(after)).toContainEqual([column, "Member number", false]);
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

  test("the built-in rules clear every typed name, and none returns", () => {
    const reset = editorWithBuiltInKeys(
      editorWithCommonIdName(
        editorWithCommonIdName(overTwoColumns(["one", "two"]), "one", "A"),
        "two",
        "B",
      ),
      wide,
    );
    expect(reset.draft.commonIdNames).toBeUndefined();
    expect(named(reset)).toEqual([
      ["Medicaid ID", "common_id", false],
      ["case", "common_id_2", false],
    ]);
    const away = withType(reset, "Medicaid ID", "other");
    expect(new Set(named(withType(away, "Medicaid ID", "common_id")))).toEqual(
      new Set(named(reset)),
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

  test("a common ID named ssn, with a column then typed SSN, blocks creating under any name until that column's type changes", () => {
    const name = "ssn";
    const problem =
      `The column "${isolatedColumnName("extra")}" already has a field named ` +
      `"${name}", this Common ID's original name. Change that column's type.`;
    const before = editorWithColumnType(
      imported(name),
      csv,
      "extra",
      "ssn",
    ).editor;
    for (const editor of [
      before,
      editorWithCommonIdName(before, name, "Member number"),
    ]) {
      expect(control(editor)).toMatchObject({ column: "Medicaid ID", problem });
      expect(reviewValidation(editor)).toMatchObject({
        canGenerate: false,
        errors: { fieldName: problem },
      });
    }

    const after = editorWithColumnType(before, csv, "extra", "other").editor;
    expect(control(after).problem).toBeUndefined();
    expect(reviewValidation(after).canGenerate).toBe(true);
    const { linkageTerms, standardization } = buildAdvancedInvite(after.draft);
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
  });

  test("a column typed Common ID beside another field named common_id takes the next name", () => {
    const { editor } = editorWithColumnType(
      lastNameFieldNamedCommonId(),
      withMaiden,
      "Medicaid ID",
      "common_id",
    );
    expect(named(editor)).toEqual([["Medicaid ID", "common_id_2", false]]);
    expect(reviewValidation(editor).canGenerate).toBe(true);
    expect(buildAdvancedTerms(editor.draft).linkageKeys).toEqual([
      { name: "maiden", elements: [{ field: "common_id" }] },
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

describe("a common ID no key uses", () => {
  test("is listed until a key reads its column", () => {
    expect(unusedCommonIds(seeded().draft)).toEqual(["Medicaid ID"]);
    expect(unusedCommonIds(imported().draft)).toEqual([]);
  });

  test("is listed again once its one key is off", () => {
    const off = editorWithKeyEnabled(imported(), 0, false);
    expect(unusedCommonIds(off.draft)).toEqual(["Medicaid ID"]);
  });

  test("beside too little for a built-in key, blocks creating until a key is added", () => {
    const file = csvOf(["Medicaid ID", "last_name", "dob"]);
    const alone = editorFromCsv("Dana", file);
    expect(alone.draft.keys).toEqual([]);
    expect(unusedCommonIds(alone.draft)).toEqual([]);
    const { canGenerate, errors } = reviewValidation(alone);
    expect(canGenerate).toBe(false);
    expect(errors.keys).toBe(COMMON_ID_NEEDS_KEY_MESSAGE);
    const loaded = editorWithImportedTerms(alone, file, termsOver("common_id"));
    expect(reviewValidation(loaded).errors.keys).toBeUndefined();
  });

  test("a file with neither is told its columns supply no key", () => {
    const neither = editorFromCsv("Dana", csvOf(["last_name", "notes"]));
    const { keys } = reviewValidation(neither).errors;
    expect(keys).toBeDefined();
    expect(keys).not.toBe(COMMON_ID_NEEDS_KEY_MESSAGE);
  });
});

describe("loading terms over several common ID fields or columns", () => {
  /** What pasting terms with a key over each of `keyed`, and `block`, loads
   * onto a file whose `columns` are all common IDs. */
  function pasted(
    columns: Array<string>,
    declared: Array<string>,
    block?: Standardization,
    keyed: Array<string> = declared,
    lastNameKey = false,
  ) {
    const file = csvOf([...columns, "last_name"]);
    const editor = columns.reduce(
      (from, column) =>
        editorWithColumnType(from, file, column, "common_id").editor,
      editorFromCsv("Dana", file),
    );
    return editorWithPastedConfiguration(
      editor,
      file,
      {
        ...termsOver("one"),
        linkageFields: [
          ...declared.map((name) => ({ name, type: "common_id" as const })),
          ...(lastNameKey
            ? [{ name: "last_name", type: "last_name" as const }]
            : []),
        ],
        linkageKeys: [
          ...keyed.map((name) => ({
            name: `${name} key`,
            elements: [{ field: name }],
          })),
          ...(lastNameKey
            ? [{ name: "last", elements: [{ field: "last_name" }] }]
            : []),
        ],
      },
      block,
    );
  }

  /** The column each common ID field reads, the generated ones included. */
  const bound = ({ draft }: InviterEditor) =>
    Object.fromEntries(
      draft.standardization.map(({ output, input }) => [output, input]),
    );
  const open = ({ draft }: InviterEditor) =>
    commonIdsToBind(draft).fields.map(({ name }) => name);
  const keysOn = ({ draft }: InviterEditor) =>
    draft.keys.map(({ enabled }) => enabled);

  const CHOOSE_COLUMN =
    "A linkage key needs a Common ID, and nothing says which of your columns " +
    "holds it. Choose its column under Cleaning.";

  test("two open fields over two columns stay unbound until each is chosen", () => {
    const { editor } = pasted(["A", "B"], ["one", "two"]);
    expect(bound(editor)).toEqual({ common_id: "A", common_id_2: "B" });
    expect(open(editor)).toEqual(["one", "two"]);
    expect(keysOn(editor)).toEqual([true, true]);
    expect(reviewValidation(editor)).toMatchObject({
      canGenerate: false,
      errors: { keys: CHOOSE_COLUMN },
    });
    expect(spineProblems(editor)).toEqual([
      { message: CHOOSE_COLUMN, target: "cleaning" },
    ]);
    expect(inviterCleaningAttention(editor, null, false)).toEqual({
      needsAttention: true,
      failingFieldCount: 0,
      railValue: "2 fields need a column",
    });

    // One field and one column are left, and the column is still asked for.
    const half = editorWithFieldInput(editor, "one", "B");
    expect(bound(half)).toEqual({ one: "B", common_id: "A" });
    expect(commonIdsToBind(half.draft)).toEqual({
      fields: [{ name: "two", type: "common_id" }],
      columns: ["A"],
    });
    expect(keysOn(half)).toEqual([true, true]);

    const chosen = editorWithFieldInput(half, "two", "A");
    expect(bound(chosen)).toEqual({ one: "B", two: "A" });
    expect(open(chosen)).toEqual([]);
    expect(chosen.draft.standardization.map(({ steps }) => steps)).toEqual([
      defaultStepsForType("common_id"),
      defaultStepsForType("common_id"),
    ]);
    expect(keysOn(chosen)).toEqual([true, true]);
    expect(reviewValidation(chosen).canGenerate).toBe(true);
    expect(inviterCleaningAttention(chosen, null, false).needsAttention).toBe(
      false,
    );
  });

  test("a block naming one of two fields leaves the other to choose", () => {
    const { editor } = pasted(
      ["A", "B"],
      ["one", "two"],
      [{ output: "two", input: "A", steps: [] }],
    );
    expect(bound(editor)).toEqual({ two: "A", common_id_2: "B" });
    expect(keysOn(editor)).toEqual([true, true]);

    const chosen = editorWithFieldInput(editor, "one", "B");
    expect(keysOn(chosen)).toEqual([true, true]);
    expect(chosen.draft.standardization).toEqual([
      { output: "two", input: "A", steps: [] },
      { output: "one", input: "B", steps: defaultStepsForType("common_id") },
    ]);
  });

  test("retyping one of two columns leaves two fields to choose, and binds a lone one by type", () => {
    const file = csvOf(["A", "B", "last_name"]);
    const retyped = (declared: Array<string>) =>
      editorWithColumnType(
        pasted(["A", "B"], declared).editor,
        file,
        "B",
        "other",
      ).editor;
    const lone = retyped(["one"]);
    expect(bound(lone)).toEqual({ one: "A" });
    expect(open(lone)).toEqual([]);
    expect(keysOn(lone)).toEqual([true]);
    expect(reviewValidation(lone).canGenerate).toBe(true);

    const several = retyped(["one", "two"]);
    expect(bound(several)).toEqual({ common_id: "A" });
    expect(open(several)).toEqual(["one", "two"]);
  });

  test.each(["not in the file", "last_name"])(
    "a block reading the one field from a column that does not load (%s) leaves it to choose",
    (column) => {
      const { editor, notLoaded } = pasted(
        ["A"],
        ["one"],
        [{ output: "one", input: column, steps: [] }],
      );
      expect(notLoaded).toHaveLength(1);
      expect(bound(editor)).toEqual({ common_id: "A" });
      expect(open(editor)).toEqual(["one"]);
      expect(reviewValidation(editor).canGenerate).toBe(false);

      const edited = editorWithColumnType(
        editor,
        csvOf(["A", "last_name"]),
        "last_name",
        "other",
      ).editor;
      expect(open(edited)).toEqual(["one"]);

      const chosen = editorWithFieldInput(edited, "one", "A");
      expect(bound(chosen)).toEqual({ one: "A" });
      expect(reviewValidation(chosen).canGenerate).toBe(true);
    },
  );

  test("a block naming the two columns in the other order is kept as stated", () => {
    const block: Standardization = [
      { output: "one", input: "B", steps: [{ function: "trim_whitespace" }] },
      { output: "two", input: "A", steps: [] },
    ];
    const { editor, notLoaded } = pasted(["A", "B"], ["one", "two"], block);
    expect(editor.draft.standardization).toEqual(block);
    expect(notLoaded).toEqual([]);
    expect(keysOn(editor)).toEqual([true, true]);
  });

  test("a block leaves a generated common ID field its default steps", () => {
    const { editor } = pasted(
      ["A", "B"],
      ["two"],
      [{ output: "two", input: "A", steps: [] }],
    );
    expect(editor.draft.standardization).toContainEqual({
      output: "common_id_2",
      input: "B",
      steps: defaultStepsForType("common_id"),
    });
  });

  test("a block naming one of three fields leaves the other two to choose", () => {
    const { editor } = pasted(
      ["A", "B", "C"],
      ["one", "two", "three"],
      [{ output: "two", input: "A", steps: [] }],
    );
    expect(bound(editor)).toEqual({
      two: "A",
      common_id_2: "B",
      common_id_3: "C",
    });
    expect(keysOn(editor)).toEqual([true, true, true]);
    expect(reviewValidation(editor)).toMatchObject({
      canGenerate: false,
      errors: { keys: CHOOSE_COLUMN },
    });
    expect(inviterCleaningAttention(editor, null, false).railValue).toBe(
      "2 fields need a column",
    );
  });

  test.each([
    { columns: ["A", "B"], declared: ["one"], keyed: ["one"] },
    { columns: ["A"], declared: ["one", "two"], keyed: ["one"] },
  ])(
    "$declared.length field(s) over $columns.length column(s) leave the one a key reads to choose",
    ({ columns, declared, keyed }) => {
      const { editor } = pasted(columns, declared, undefined, keyed);
      expect(open(editor)).toEqual(["one"]);
      expect(inviterCleaningAttention(editor, null, false).railValue).toBe(
        "1 field needs a column",
      );
      const chosen = editorWithFieldInput(editor, "one", "A");
      expect(bound(chosen).one).toBe("A");
      expect(open(chosen)).toEqual([]);
      expect(keysOn(chosen)).toEqual([true]);
    },
  );

  test("a key also lacking a field no column supplies is badged with that field", () => {
    const file = csvOf(["A", "B", "last_name"]);
    const typed = ["A", "B"].reduce(
      (from, column) =>
        editorWithColumnType(from, file, column, "common_id").editor,
      editorFromCsv("Dana", file),
    );
    const { editor } = editorWithPastedConfiguration(
      typed,
      file,
      {
        ...termsOver("one"),
        linkageFields: [
          { name: "one", type: "common_id" },
          { name: "ssn", type: "ssn" },
        ],
        linkageKeys: [
          {
            name: "ID and SSN",
            elements: [{ field: "one" }, { field: "ssn" }],
          },
        ],
      },
      undefined,
    );
    expect(keySatisfiabilityFor(editor)(0)).toEqual({
      fitness: "unsatisfiable",
      missingField: "ssn",
    });
  });

  test("a loaded key is on, and blocks creating until its column is chosen", () => {
    const { editor } = pasted(["A", "B"], ["one"]);
    expect(keysOn(editor)).toEqual([true]);
    expect(reviewValidation(editor)).toMatchObject({
      canGenerate: false,
      errors: { keys: CHOOSE_COLUMN },
    });
    // The request stands alone: the key has no "no column for" badge.
    expect(keySatisfiabilityFor(editor)(0)).toBeUndefined();

    const chosen = editorWithFieldInput(editor, "one", "A");
    expect(keysOn(chosen)).toEqual([true]);
    expect(keySatisfiabilityFor(chosen)(0)).toEqual({ fitness: "satisfiable" });
    expect(reviewValidation(chosen).canGenerate).toBe(true);
    expect(builtNames(chosen)).toContainEqual(["A", "one"]);
  });

  const file = csvOf(["A", "B", "last_name"]);
  const away = [
    {
      edit: "retyping a column",
      there: (from: InviterEditor) =>
        editorWithColumnType(from, file, "A", "other").editor,
      back: (from: InviterEditor) =>
        editorWithColumnType(from, file, "A", "common_id").editor,
    },
    {
      edit: "changing a column's use",
      there: (from: InviterEditor) =>
        editorWithColumnDisclosure(from, file, "A", "ignored").editor,
      back: (from: InviterEditor) =>
        editorWithColumnDisclosure(from, file, "A", "match").editor,
    },
  ];

  test.each(away)(
    "a key the operator turned off stays off after $edit away and back",
    ({ there, back }) => {
      const loaded = pasted(["A", "B"], ["one"], undefined, ["one"], true);
      const off = editorWithKeyEnabled(loaded.editor, 0, false);
      for (const editor of [off, there(off), back(there(off))]) {
        expect(keysOn(editor)).toEqual([false, true]);
        expect(commonIdsToBind(editor.draft).fields).toEqual([]);
        expect(reviewValidation(editor).canGenerate).toBe(true);
      }
    },
  );

  test("a field named last_name blocks creating until its column is chosen", () => {
    const { editor } = pasted(["A", "B"], ["last_name"]);
    expect(reviewValidation(editor)).toMatchObject({
      canGenerate: false,
      errors: { keys: CHOOSE_COLUMN },
    });

    const chosen = editorWithFieldInput(editor, "last_name", "A");
    expect(reviewValidation(chosen).errors.keys).toBeUndefined();
    // The last name column still has a field of that name, refused at the name.
    const freed = editorWithColumnType(
      chosen,
      file,
      "last_name",
      "other",
    ).editor;
    expect(reviewValidation(freed).canGenerate).toBe(true);
    expect(builtNames(freed)).toContainEqual(["A", "last_name"]);
  });

  test.each([{ columns: ["A"] }, { columns: ["A", "B"] }])(
    "a field named last_name beside the default last name cleaning can take one of $columns",
    ({ columns }) => {
      const file = csvOf([...columns, "first_name", "last_name", "dob"]);
      const typed = columns.reduce(
        (from, column) =>
          editorWithColumnType(from, file, column, "common_id").editor,
        editorFromCsv("Dana", file),
      );
      const { editor } = editorWithPastedConfiguration(
        typed,
        file,
        {
          ...termsOver("one"),
          linkageFields: [{ name: "last_name", type: "common_id" }],
          linkageKeys: [{ name: "ID", elements: [{ field: "last_name" }] }],
        },
        undefined,
      );
      expect(keysOn(editor)).toEqual([true]);
      expect(open(editor)).toEqual(columns.length === 1 ? [] : ["last_name"]);
    },
  );

  test("one field over one column takes it", () => {
    const { editor, notLoaded } = pasted(["A"], ["one"]);
    expect(bound(editor)).toEqual({ one: "A" });
    expect(notLoaded).toEqual([]);
  });

  test("a field whose stated column the file lacks is left to choose, though one column is left", () => {
    const { editor } = pasted(
      ["A", "B"],
      ["one", "two"],
      [
        { output: "one", input: "Z" },
        { output: "two", input: "A" },
      ],
    );
    expect(bound(editor)).toEqual({ two: "A", common_id_2: "B" });
    expect(open(editor)).toEqual(["one"]);
  });
});
