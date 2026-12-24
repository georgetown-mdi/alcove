import { describe, expect, test } from "vitest";

import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import {
  buildAdvancedTerms,
  importedConstraintDivergenceMessage,
} from "@psi/authoring/advancedInvite";
import {
  editorFromCsv,
  editorWithPastedConfiguration,
} from "@psi/inviterEditor";
import { importLinkageTerms } from "@psi/linkageTermsIO";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

const withSsn: AcquiredCsv = {
  fileName: "clients.csv",
  sizeBytes: 100,
  rawRows: [
    {
      first_name: "Ann",
      last_name: "Lee",
      dob: "01/02/1990",
      ssn: "078-05-1120",
    },
  ],
  columns: ["first_name", "last_name", "dob", "ssn"],
  rowCount: 1,
};

const withoutSsn: AcquiredCsv = {
  ...withSsn,
  rawRows: [{ first_name: "Ann", last_name: "Lee", dob: "01/02/1990" }],
  columns: ["first_name", "last_name", "dob"],
};

/** The editor a paste of `document` loads over `editor`, with the terms it
 * parsed to. */
function paste(
  editor: InviterEditor,
  csv: AcquiredCsv,
  document: object,
): {
  loaded: ReturnType<typeof editorWithPastedConfiguration>;
  terms: LinkageTerms;
} {
  const result = importLinkageTerms(JSON.stringify(document));
  if (!result.success) throw new Error(result.error);
  return {
    loaded: editorWithPastedConfiguration(
      editor,
      csv,
      result.terms,
      result.standardization,
    ),
    terms: result.terms,
  };
}

describe("what a pasted configuration loads where the inviter's columns cannot supply it", () => {
  test("a key over a field the columns cannot supply loads disabled, and its field's custom constraint is neither checked nor built", () => {
    const minted = buildAdvancedTerms(editorFromCsv("A", withSsn).draft);
    const { loaded, terms } = paste(
      editorFromCsv("A", withoutSsn),
      withoutSsn,
      {
        linkage_terms: snakeizeKeys({
          ...minted,
          linkageFields: minted.linkageFields.map((field) =>
            field.type === "ssn"
              ? { ...field, constraints: { exclude: ["999999999"] } }
              : field,
          ),
        }),
      },
    );
    const overSsn = loaded.editor.draft.keys.filter((entry) =>
      entry.key.elements.some((element) => element.field === "ssn"),
    );
    expect(overSsn.length).toBeGreaterThan(0);
    expect(overSsn.every((entry) => !entry.enabled)).toBe(true);
    expect(
      buildAdvancedTerms(loaded.editor.draft).linkageFields.map(
        (field) => field.name,
      ),
    ).not.toContain("ssn");
    expect(
      importedConstraintDivergenceMessage(terms, loaded.editor.draft),
    ).toBeUndefined();
  });

  test("a cleaning binding that does not load leaves the field on its own binding, with its keys enabled", () => {
    const editor = editorFromCsv("A", withSsn);
    const { loaded } = paste(editor, withSsn, {
      linkage_terms: snakeizeKeys(buildAdvancedTerms(editor.draft)),
      standardization: [
        {
          output: "last_name",
          input: "dob",
          steps: [{ function: "trim_whitespace" }],
        },
      ],
    });
    expect(loaded.notLoaded).toEqual([
      {
        output: "last_name",
        input: "dob",
        reason: "other-type",
        fieldType: "last_name",
      },
    ]);
    expect(
      loaded.editor.draft.standardization.find(
        (transformation) => transformation.output === "last_name",
      )?.input,
    ).toBe("last_name");
    const overLastName = loaded.editor.draft.keys.filter((entry) =>
      entry.key.elements.some((element) => element.field === "last_name"),
    );
    expect(overLastName.length).toBeGreaterThan(0);
    expect(overLastName.every((entry) => entry.enabled)).toBe(true);
  });
});
