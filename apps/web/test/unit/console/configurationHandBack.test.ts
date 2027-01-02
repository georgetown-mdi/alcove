import { describe, expect, test } from "vitest";

import {
  configurationHandBack,
  handBackWithoutTerms,
  ownChoiceFields,
} from "@console/configurationHandBack";
import {
  editorFromCsv,
  editorWithAlgorithm,
  editorWithAllowedBlankColumns,
  editorWithIncludeMatchingKey,
  editorWithIncludeOwnColumns,
  editorWithLinkageStrategy,
} from "@psi/inviterEditor";
import { jobConfigurationHandBackSchema } from "@alcove/console-job-api/intentSchemas";
import { reviewValidation } from "@psi/inviterModel";

import { RECEIPTS_DEFAULT } from "@psi/receiptsModel";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";

// What the review step sends when it saves an opened configuration back: the
// settings the steps hold, as a mint would compose them, in a body the route's
// own schema admits.

const columns = ["client_id", "first_name", "last_name", "dob", "program_code"];

function acquired(): AcquiredCsv {
  return {
    fileName: "clients.csv",
    sizeBytes: 4096,
    rawRows: [
      {
        client_id: "17",
        first_name: "Alice",
        last_name: "Smith",
        dob: "1990-01-02",
        program_code: "A7",
      },
    ],
    columns,
    rowCount: 1,
  };
}

function reviewed(editor: InviterEditor) {
  const terms = reviewValidation(editor).terms;
  if (terms === undefined)
    throw new Error("the fixture's terms did not validate");
  return terms;
}

describe("the hand-back the review step sends", () => {
  test("holds the reviewed terms and the draft's column settings", () => {
    const editor = editorFromCsv("County Health", acquired());
    const terms = reviewed(editor);
    const handBack = configurationHandBack({
      editor,
      csvDelimiter: "|",
      receipts: RECEIPTS_DEFAULT,
    });
    expect(handBack.linkageTerms).toEqual(terms);
    expect(handBack.metadata).toBe(editor.draft.metadata);
    expect(handBack.csvDelimiter).toBe("|");
    expect(handBack.signing).toEqual({ mode: "none" });
    expect(handBack.retentionDisposition).toBeUndefined();
    expect(jobConfigurationHandBackSchema.safeParse(handBack).success).toBe(
      true,
    );
  });

  test("a plain Save sends no terms, metadata or cleaning, and keeps every own setting", () => {
    const editor = editorWithIncludeOwnColumns(
      editorFromCsv("County Health", acquired()),
      "all",
    );
    const full = configurationHandBack({
      editor,
      csvDelimiter: "|",
      receipts: { ...RECEIPTS_DEFAULT, retentionDisposition: "Keep a year" },
    });
    expect(full.linkageTerms).toBeDefined();
    const plain = handBackWithoutTerms(full);
    expect(plain).not.toHaveProperty("linkageTerms");
    expect(plain).not.toHaveProperty("metadata");
    expect(plain).not.toHaveProperty("standardization");
    expect(plain.includeOwnColumns).toBe(full.includeOwnColumns);
    expect(plain.csvDelimiter).toBe("|");
    expect(plain.retentionDisposition).toBe("Keep a year");
    expect(plain.signing).toEqual({ mode: "none" });
    expect(jobConfigurationHandBackSchema.safeParse(plain).success).toBe(true);
  });

  test("a signed file's plain Save, which its start sends too, states no name and is admitted", () => {
    const editor = editorFromCsv("County Health", acquired());
    const fileTerms = reviewed(editor);
    const full = configurationHandBack({
      editor,
      csvDelimiter: undefined,
      receipts: { ...RECEIPTS_DEFAULT, mode: "certificate" },
    });
    const plain = handBackWithoutTerms(
      full,
      ownChoiceFields({
        draft: editor.draft,
        sendsTerms: false,
        stepsTerms: full.linkageTerms,
        fileTerms,
      }),
    );
    expect(plain).not.toHaveProperty("linkageTerms");
    expect(plain.signing).toEqual({ mode: "certificate" });
    expect(jobConfigurationHandBackSchema.safeParse(plain).success).toBe(true);

    const { identity: _identity, ...unnamed } = full.linkageTerms;
    expect(
      jobConfigurationHandBackSchema.safeParse({
        ...full,
        linkageTerms: unnamed,
      }).success,
    ).toBe(false);
  });

  test("states every column marked as one that may be blank, one no key matches on included", () => {
    const editor = editorWithAllowedBlankColumns(
      editorFromCsv("County Health", acquired()),
      ["dob", "program_code", "gone"],
    );
    const full = configurationHandBack({
      editor,
      csvDelimiter: undefined,
      receipts: RECEIPTS_DEFAULT,
    });
    expect(full.allowedBlankColumns).toEqual(["dob", "program_code", "gone"]);
    expect(handBackWithoutTerms(full).allowedBlankColumns).toEqual(
      full.allowedBlankColumns,
    );
    expect(jobConfigurationHandBackSchema.safeParse(full).success).toBe(true);
  });

  describe("own choices narrowed to the terms the file holds after the save", () => {
    const base = editorFromCsv("County Health", acquired());
    const fileTerms = reviewed(base);
    const countOnly = { ...fileTerms, algorithm: "psi-c" as const };
    const chosen = editorWithIncludeMatchingKey(
      editorWithIncludeOwnColumns(base, "all"),
      true,
    );

    function plainSave(stepsTerms: typeof fileTerms, held: typeof fileTerms) {
      const full = configurationHandBack({
        editor: editorWithAlgorithm(chosen, stepsTerms.algorithm),
        csvDelimiter: undefined,
        receipts: RECEIPTS_DEFAULT,
      });
      return handBackWithoutTerms(
        full,
        ownChoiceFields({
          draft: chosen.draft,
          sendsTerms: false,
          stepsTerms,
          fileTerms: held,
        }),
      );
    }

    test("a plain Save after the steps remove what the file's terms hold keeps both choices", () => {
      const plain = plainSave(countOnly, fileTerms);
      expect(plain.includeOwnColumns).toBe("all");
      expect(plain.includeMatchingKey).toBe(true);
      expect(jobConfigurationHandBackSchema.safeParse(plain).success).toBe(
        true,
      );
    });

    test("a plain Save after the steps add what the file's terms do not hold sends no choice", () => {
      const plain = plainSave(fileTerms, countOnly);
      expect(plain).not.toHaveProperty("includeOwnColumns");
      expect(plain).not.toHaveProperty("includeMatchingKey");
    });

    test("a save that sends the terms narrows against the steps' terms", () => {
      expect(
        ownChoiceFields({
          draft: chosen.draft,
          sendsTerms: true,
          stepsTerms: countOnly,
          fileTerms,
        }),
      ).toEqual({});
      expect(
        ownChoiceFields({
          draft: chosen.draft,
          sendsTerms: true,
          stepsTerms: fileTerms,
          fileTerms: countOnly,
        }),
      ).toEqual({ includeOwnColumns: "all", includeMatchingKey: true });
    });

    test("states no choices where the terms to narrow against are unknown", () => {
      expect(
        ownChoiceFields({
          draft: chosen.draft,
          sendsTerms: false,
          stepsTerms: fileTerms,
          fileTerms: undefined,
        }),
      ).toBeUndefined();
    });
  });

  test("the body admits metadata or cleaning only beside terms", () => {
    const editor = editorFromCsv("County Health", acquired());
    const full = configurationHandBack({
      editor,
      csvDelimiter: undefined,
      receipts: RECEIPTS_DEFAULT,
    });
    expect(
      jobConfigurationHandBackSchema.safeParse({
        ...handBackWithoutTerms(full),
        metadata: [],
      }).success,
    ).toBe(false);
    expect(
      jobConfigurationHandBackSchema.safeParse({
        ...handBackWithoutTerms(full),
        standardization: [],
      }).success,
    ).toBe(false);
  });

  test("narrows the own-column choice to the terms, as a mint does", () => {
    const editor = editorWithIncludeOwnColumns(
      editorFromCsv("County Health", acquired()),
      "all",
    );
    expect(
      configurationHandBack({
        editor,
        csvDelimiter: undefined,
        receipts: RECEIPTS_DEFAULT,
      }).includeOwnColumns,
    ).toBe("all");
    expect(
      configurationHandBack({
        editor: editorWithAlgorithm(editor, "psi-c"),
        csvDelimiter: undefined,
        receipts: RECEIPTS_DEFAULT,
      }).includeOwnColumns,
    ).toBeUndefined();
  });

  test("narrows the matched-key choice to the terms, as a mint does", () => {
    const editor = editorWithIncludeMatchingKey(
      editorFromCsv("County Health", acquired()),
      true,
    );
    const handBack = configurationHandBack({
      editor,
      csvDelimiter: undefined,
      receipts: RECEIPTS_DEFAULT,
    });
    expect(handBack.includeMatchingKey).toBe(true);
    expect(jobConfigurationHandBackSchema.safeParse(handBack).success).toBe(
      true,
    );
    expect(
      configurationHandBack({
        editor: editorWithLinkageStrategy(editor, "single-pass"),
        csvDelimiter: undefined,
        receipts: RECEIPTS_DEFAULT,
      }),
    ).not.toHaveProperty("includeMatchingKey");
  });

  test("states the receipt card's mode, a disabled one included, and its note, and no partner pin", () => {
    const editor = editorFromCsv("County Health", acquired());
    const signed = configurationHandBack({
      editor,
      csvDelimiter: undefined,
      receipts: {
        ...RECEIPTS_DEFAULT,
        mode: "certificate",
        retentionDisposition: " Filed. ",
      },
    });
    expect(signed).toMatchObject({ retentionDisposition: "Filed." });
    expect(signed.signing).toEqual({ mode: "certificate" });
    expect(jobConfigurationHandBackSchema.safeParse(signed).success).toBe(true);
    expect(
      configurationHandBack({
        editor,
        csvDelimiter: undefined,
        receipts: { ...RECEIPTS_DEFAULT, mode: "none" },
      }).signing,
    ).toEqual({ mode: "none" });
  });

  test("the hand-back schema refuses a partner pin under any mode", () => {
    const editor = editorFromCsv("County Health", acquired());
    const handBack = configurationHandBack({
      editor,
      csvDelimiter: undefined,
      receipts: { ...RECEIPTS_DEFAULT, mode: "certificate" },
    });
    for (const mode of ["certificate", "none"] as const)
      expect(
        jobConfigurationHandBackSchema.safeParse({
          ...handBack,
          signing: {
            mode,
            partnerFingerprint: "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA",
          },
        }).success,
      ).toBe(false);
  });

  test("states the card's identity location for a signed save, and the schema admits it only then", () => {
    const editor = editorFromCsv("County Health", acquired());
    const identityLocation = {
      mount: "secrets" as const,
      subPath: ["keys", "id.json"],
    };
    const signed = configurationHandBack({
      editor,
      csvDelimiter: undefined,
      receipts: { ...RECEIPTS_DEFAULT, mode: "certificate", identityLocation },
    });
    expect(signed.signing).toEqual({ mode: "certificate", identityLocation });
    expect(jobConfigurationHandBackSchema.safeParse(signed).success).toBe(true);
    expect(
      configurationHandBack({
        editor,
        csvDelimiter: undefined,
        receipts: { ...RECEIPTS_DEFAULT, mode: "none", identityLocation },
      }).signing,
    ).toEqual({ mode: "none" });
    expect(
      jobConfigurationHandBackSchema.safeParse({
        ...signed,
        signing: { mode: "none", identityLocation },
      }).success,
    ).toBe(false);
  });
});
