import { describe, expect, test, vi } from "vitest";

import {
  LinkageTermsUnsatisfiableError,
  MatchingColumnBlankError,
} from "@alcove/errors/errors";
import {
  failureCauseOf,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { computeFieldCoverage } from "@alcove/standardization/fieldCoverage";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { prepareForExchange } from "@alcove/exchange/exchange";

import {
  acceptorCleaningAttention,
  acceptorColumnsEditorState,
  acceptorInitialColumnsState,
  acceptorLaunchBlockedReason,
  acceptorVerdict,
} from "@exchange/acceptorColumnsModel";
import {
  blankColumnProblems,
  cleaningCoverageProblems,
  draftBlankColumns,
  draftBlankFieldStates,
  inviterCleaningAttention,
  problemsWithoutBlankColumns,
  raisedProblemsAnnouncement,
  spineProblems,
} from "@psi/inviterModel";
import {
  blankColumnsProblem,
  blankColumnsTitle,
  blankFieldStates,
  notAllowedBlank,
  sweptBlankColumns,
  unstoppedBlankColumnNote,
  withBlankColumnAllowed,
} from "@psi/blankColumns";
import {
  buildAdvancedInvite,
  buildAdvancedTerms,
} from "@psi/authoring/advancedInvite";
import {
  editorFromCsv,
  editorWithBlankColumnAllowed,
  editorWithColumnType,
  editorWithCommonIdName,
  editorWithFieldInput,
  editorWithImportedTerms,
  editorWithKeyEnabled,
} from "@psi/inviterEditor";
import { failureFor } from "@exchange/runFailure";
import { runExchangeLifecycle } from "@psi/exchangeLifecycle";
import { silentEmptyAnnouncement } from "@components/FieldCoverage";
import { stepsSettings } from "@exchange/createFromSteps";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type { CSVRow } from "@alcove/csv/file";
import type { FieldValueCoverage } from "@alcove/standardization/fieldCoverage";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

// A column the keys match on that is blank in every row, as the setup screens
// list it from their own sweep of the file and as a run's stop is worded.

const columns = ["first_name", "last_name", "dob", "ssn"];
const SSN = { name: "ssn", type: "ssn" as const };
const LAST_FOUR = { ...SSN, lastFourOnly: true as const };
const LAST_FOUR_REASON =
  'Column "\u2068ssn\u2069" holds only the last four digits of a Social ' +
  "Security number, so the keys that need the full number would find nothing.";
const SSN_PROBLEM =
  'Column "\u2068ssn\u2069" produces no Social Security number in any row, ' +
  'so it cannot be used for matching. Choose a corrected file, or tick "May ' +
  'be blank" beside the column.';

function fileWith(...ssns: Array<string>): AcquiredCsv {
  const names = ["Ann", "Bo", "Cy"];
  const rawRows: Array<CSVRow> = ssns.map((ssn, index) => ({
    first_name: names[index],
    last_name: "Lee",
    dob: "12/10/1985",
    ssn,
  }));
  return {
    fileName: "clients.csv",
    sizeBytes: 100,
    rawRows,
    columns,
    rowCount: rawRows.length,
  };
}

const sweep = (standardization: Standardization, rows: Array<CSVRow>) =>
  new Map<string, FieldValueCoverage>(
    computeFieldCoverage(rows, standardization).map((rate) => [
      rate.output,
      rate,
    ]),
  );

/** The invite screen's editor over `file` and its sweep of it. */
function invited(file: AcquiredCsv) {
  const editor = editorFromCsv("Dana", file);
  return { editor, rates: sweep(editor.draft.standardization, file.rawRows) };
}

/** The columns a run on the editor's terms stops over. */
function stoppedOver(editor: InviterEditor, file: AcquiredCsv) {
  try {
    prepareForExchange(
      buildAdvancedInvite(editor.draft),
      "Dana",
      file.rawRows,
      columns,
    );
  } catch (error) {
    const cause = failureCauseOf(error);
    if (cause?.kind === "matching-column-blank") return cause.columns;
    throw error;
  }
  return [];
}

describe("the invite screen", () => {
  test.each([
    ["empty", ["", ""], true],
    ["only spaces", [" ", "  "], true],
    ["values the cleaning drops", ["N/A", "000000000"], true],
    ["one value among blanks", ["", "223456789", ""], false],
  ])(
    "finds a column of %s blank exactly where the run stops",
    (_, ssns, blank) => {
      const file = fileWith(...ssns);
      const { editor, rates } = invited(file);
      expect(draftBlankColumns(editor, rates)).toEqual(blank ? [SSN] : []);
      expect(stoppedOver(editor, file)).toEqual(blank ? [SSN] : []);
    },
  );

  test("holds the create until the column is allowed to be blank", () => {
    const { editor, rates } = invited(fileWith("", ""));
    expect(blankColumnProblems(editor, rates)).toEqual([
      { key: "ssn", message: SSN_PROBLEM, target: "columns" },
    ]);
    expect(inviterCleaningAttention(editor, rates, false)).toMatchObject({
      needsAttention: true,
    });

    const allowed = editorWithBlankColumnAllowed(editor, "ssn", true);
    expect(blankColumnProblems(allowed, rates)).toEqual([]);
    expect(inviterCleaningAttention(allowed, rates, false)).toMatchObject({
      needsAttention: false,
      failingFieldCount: 0,
    });
    // The column stays listed, so its checkbox can be cleared again.
    expect(draftBlankColumns(allowed, rates)).toEqual([SSN]);
    expect(editorWithBlankColumnAllowed(allowed, "ssn", false).draft).toEqual(
      editor.draft,
    );
  });

  test.each([
    ["8924", ["8924", ""]],
    ["***-**-8924", ["", "***-**-8924"]],
  ])("a column of %s says so, with the three ways on", (_, ssns) => {
    const file = fileWith(...ssns);
    const { editor, rates } = invited(file);
    expect(draftBlankColumns(editor, rates)).toEqual([LAST_FOUR]);
    expect(stoppedOver(editor, file)).toEqual([LAST_FOUR]);
    expect(
      blankColumnProblems(editor, rates, true).map(({ message }) => message),
    ).toEqual([
      `${LAST_FOUR_REASON} Choose a corrected file, set the column's type to ` +
        '"Last 4 of Social Security number", or tick "May be blank" beside ' +
        "the column.",
    ]);
    expect(
      blankColumnProblems(editor, rates).map(({ message }) => message),
    ).toEqual([
      `${LAST_FOUR_REASON} Choose a corrected file, or tick "May be blank" ` +
        "beside the column.",
    ]);
    expect(
      blankColumnProblems(
        editorWithBlankColumnAllowed(editor, "ssn", true),
        rates,
      ),
    ).toEqual([]);

    const { editor: typed } = editorWithColumnType(editor, file, "ssn", "ssn4");
    expect(
      draftBlankColumns(
        typed,
        sweep(typed.draft.standardization, file.rawRows),
      ),
    ).toEqual([]);
    expect(stoppedOver(typed, file)).toEqual([]);
  });

  test("one full number among last fours holds nothing", () => {
    const file = fileWith("8924", "", "223456789");
    const { editor, rates } = invited(file);
    expect(draftBlankColumns(editor, rates)).toEqual([]);
    expect(stoppedOver(editor, file)).toEqual([]);
  });

  test("a blank column the sweep lists after an edit is not said to be raised by it", () => {
    const { editor, rates } = invited(fileWith("", ""));
    const spoken = (swept: typeof rates | null) => {
      const blank = blankColumnProblems(editor, swept);
      const listed = [...spineProblems(editor), ...blank];
      return { listed, spoken: problemsWithoutBlankColumns(listed, blank) };
    };
    const beforeEdit = spoken(null).spoken.map(({ message }) => message);
    const settled = spoken(rates);
    expect(settled.listed.map(({ message }) => message)).toContain(SSN_PROBLEM);
    expect(raisedProblemsAnnouncement(beforeEdit, settled.spoken)).toBe("");
  });

  /** `editor` with every key that reads the ssn column turned on or off. */
  function withSsnKeys(editor: InviterEditor, enabled: boolean) {
    return editor.draft.keys.reduce(
      (next, { key }, index) =>
        key.elements.some(({ field }) => field.startsWith("ssn"))
          ? editorWithKeyEnabled(next, index, enabled)
          : next,
      editor,
    );
  }

  const marks = (editor: InviterEditor, file: AcquiredCsv) =>
    stepsSettings(editor, { file: new File([], file.fileName) }, undefined)
      .allowedBlankColumns;

  test("holds nothing over a column that only turned-off keys read", () => {
    const file = fileWith("", "");
    const { editor, rates } = invited(file);

    const off = withSsnKeys(editor, false);
    expect(blankColumnProblems(off, rates)).toEqual([]);
    expect(draftBlankColumns(off, rates)).toEqual([]);
    expect(stoppedOver(off, file)).toEqual([]);

    expect(blankColumnProblems(withSsnKeys(off, true), rates)).toEqual([
      { key: "ssn", message: SSN_PROBLEM, target: "columns" },
    ]);
  });

  test.each([
    ["on and unmarked", true, false, "stops", 2],
    ["on and marked", true, true, "marked", 0],
    ["off and unmarked", false, false, "unused", 0],
    ["off and marked", false, true, "unused", 0],
  ] as const)(
    "counts a blank field on the Cleaning tab with its keys %s",
    (_, enabled, mark, state, count) => {
      const { editor, rates } = invited(fileWith("", ""));
      const marked = mark
        ? editorWithBlankColumnAllowed(editor, "ssn", true)
        : editor;
      const next = withSsnKeys(marked, enabled);
      expect(draftBlankFieldStates(next.draft, rates).get("ssn")).toBe(state);
      expect(
        inviterCleaningAttention(next, rates, false).failingFieldCount,
      ).toBe(count);
      expect(cleaningCoverageProblems(next, rates)).toHaveLength(count);
    },
  );

  test("an invitation takes no mark for a column no key turned on reads", () => {
    const file = fileWith("", "");
    const allowed = editorWithBlankColumnAllowed(
      invited(file).editor,
      "ssn",
      true,
    );
    expect(marks(allowed, file)).toEqual(["ssn"]);
    expect(marks(withSsnKeys(allowed, false), file)).toBeUndefined();
    expect(marks(withSsnKeys(withSsnKeys(allowed, false), true), file)).toEqual(
      ["ssn"],
    );
  });

  test("finds a blank common ID column under the name typed for its field", () => {
    const rawRows = [{ "Medicaid ID": "", last_name: "Lee" }];
    const file = {
      fileName: "clients.csv",
      sizeBytes: 100,
      rawRows,
      columns: ["Medicaid ID", "last_name"],
      rowCount: rawRows.length,
    };
    const seeded = editorFromCsv("Dana", file);
    const imported = editorWithImportedTerms(seeded, file, {
      ...buildAdvancedTerms(seeded.draft),
      linkageFields: [{ name: "common_id", type: "common_id" }],
      linkageKeys: [{ name: "ID", elements: [{ field: "common_id" }] }],
    });
    const bound = editorWithFieldInput(imported, "common_id", "Medicaid ID");
    const renamed = editorWithCommonIdName(bound, "common_id", "county_case");

    expect(
      buildAdvancedTerms(renamed.draft).linkageFields.map(({ name }) => name),
    ).toEqual(["county_case"]);
    const rates = sweep(renamed.draft.standardization, rawRows);
    expect(draftBlankColumns(renamed, rates)).toEqual([
      { name: "Medicaid ID", type: "common_id" },
    ]);
    expect(draftBlankFieldStates(renamed.draft, rates).get("common_id")).toBe(
      "stops",
    );
  });

  test.each([
    ["empty", ["", ""]],
    ["cleaned to empty text", ["--", "--"]],
  ])(
    "warns on the Cleaning tab of a %s column not allowed to be blank",
    (_, ssns) => {
      const file = fileWith(...ssns);
      const editor = editorFromCsv("Dana", file);
      const standardization = editor.draft.standardization.map(
        (transformation) =>
          transformation.input === "ssn"
            ? {
                ...transformation,
                steps: [
                  {
                    function: "replace_regex",
                    params: { pattern: "-", replacement: "" },
                  },
                ],
              }
            : transformation,
      );
      const cleaned = {
        ...editor,
        draft: { ...editor.draft, standardization },
      };
      const rates = sweep(standardization, file.rawRows);
      const terms = buildAdvancedTerms(cleaned.draft);
      const states = (allowedBlankColumns?: Array<string>) =>
        blankFieldStates({
          terms,
          standardization,
          metadata: cleaned.draft.metadata,
          allowedBlankColumns,
          rates,
        });
      const announced = (allowedBlankColumns?: Array<string>) =>
        silentEmptyAnnouncement({
          blankStates: states(allowedBlankColumns),
          standardization,
          declaredFields: terms.linkageFields,
          rates,
        });

      expect(inviterCleaningAttention(cleaned, rates, false)).toMatchObject({
        needsAttention: true,
        failingFieldCount: 2,
      });
      expect(
        acceptorCleaningAttention(standardization, states(), false),
      ).toMatchObject({ needsAttention: true, failingFieldCount: 2 });
      expect(
        cleaningCoverageProblems(cleaned, rates).map(({ key }) => key),
      ).toEqual(["ssn", "ssn4"]);
      expect(announced()).toContain("Coverage warning: Social Security number");

      expect(announced(["ssn"])).toBe("");
      expect(
        inviterCleaningAttention(
          editorWithBlankColumnAllowed(cleaned, "ssn", true),
          rates,
          false,
        ).needsAttention,
      ).toBe(false);
    },
  );

  test("holds nothing before the sweep of the file ends", () => {
    const { editor } = invited(fileWith("", ""));
    expect(blankColumnProblems(editor, null)).toEqual([]);
    expect(blankColumnProblems(undefined, new Map())).toEqual([]);
  });
});

describe("the accept screen", () => {
  const terms = getDefaultLinkageTerms(
    "County Health Dept",
    editorFromCsv("Dana", fileWith("")).draft.metadata,
  );

  function accepted(file: AcquiredCsv) {
    const editorState = acceptorColumnsEditorState(
      acceptorInitialColumnsState(columns),
      terms,
      file.rawRows,
    );
    const { metadata, standardization } = editorState;
    const rates = sweep(standardization, file.rawRows);
    return {
      editorState,
      rates,
      blank: sweptBlankColumns({ terms, metadata, standardization, rates }),
      blockedOver: (blankColumns: Array<typeof SSN>) =>
        acceptorLaunchBlockedReason(
          acceptorVerdict(columns, terms, editorState),
          editorState,
          terms,
          {
            offline: false,
            deduplicatePairRefused: false,
            deduplicateChangedAfterConsent: false,
            connectionBlocked: false,
            exchangeFilesProblems: [],
            connectionTuningProblems: [],
            runDiagnosticsProblems: [],
            receiptsProblems: [],
            blankColumns,
          },
        ),
    };
  }

  test("holds the start over a blank column, and not over a filled one", () => {
    const { blank, blockedOver } = accepted(fileWith("", ""));
    expect(blank).toEqual([SSN]);
    expect(blockedOver([SSN])).toEqual({ line: SSN_PROBLEM, kind: "refused" });
    expect(blockedOver([])).toBeUndefined();
    expect(accepted(fileWith("223456789")).blank).toEqual([]);
  });

  test.each(["8924", "***-**-8924"])(
    "holds the start over a column of %s, and offers no other type",
    (value) => {
      const { blank, blockedOver } = accepted(fileWith(value, ""));
      expect(blank).toEqual([LAST_FOUR]);
      expect(blockedOver([LAST_FOUR])).toEqual({
        line:
          `${LAST_FOUR_REASON} Choose a corrected file, or tick "May be blank" ` +
          "beside the column.",
        kind: "refused",
      });
    },
  );

  test("raises no cleaning attention over a column allowed to be blank", () => {
    const { editorState, rates } = accepted(fileWith("", ""));
    const { metadata, standardization } = editorState;
    const attention = (allowedBlankColumns?: Array<string>) =>
      acceptorCleaningAttention(
        standardization,
        blankFieldStates({
          terms,
          standardization,
          metadata,
          allowedBlankColumns,
          rates,
        }),
        false,
      ).needsAttention;
    expect(attention()).toBe(true);
    expect(attention(["ssn"])).toBe(false);
  });

  /** The states of the ssn fields where `linkageKeys` are the terms' keys. */
  function ssnStates(
    linkageKeys: LinkageTerms["linkageKeys"],
    allowedBlankColumns?: Array<string>,
  ) {
    const { editorState, rates } = accepted(fileWith("", ""));
    const { metadata, standardization } = editorState;
    return blankFieldStates({
      terms: { ...terms, linkageKeys },
      standardization,
      metadata,
      allowedBlankColumns,
      rates,
    });
  }

  const ssnKey = { name: "SSN", elements: [{ field: "ssn" }] };
  const nameKey = { name: "Name", elements: [{ field: "last_name" }] };
  // Only the states are read here: the terms' schema admits a condition on
  // a date of birth alone.
  const conditionKey = { ...nameKey, condition: { missingField: "ssn" } };

  test.each([
    ["a key matches on it", [ssnKey], undefined, "stops"],
    ["a key matches on it and it is marked", [ssnKey], ["ssn"], "marked"],
    ["no key reads it", [nameKey], undefined, "unused"],
    ["no key reads it and it is marked", [nameKey], ["ssn"], "unused"],
    ["only a condition reads it", [conditionKey], undefined, "condition-only"],
    [
      "only a condition reads it and it is marked",
      [conditionKey],
      ["ssn"],
      "condition-only",
    ],
    ["a key matches on it too", [conditionKey, ssnKey], undefined, "stops"],
  ] as const)("says of a blank field, where %s", (_, keys, marked, state) => {
    expect(ssnStates([...keys], marked && [...marked]).get("ssn")).toBe(state);
  });
});

test("a column is added and taken out once, and no list is left empty", () => {
  expect(withBlankColumnAllowed(undefined, "ssn", true)).toEqual(["ssn"]);
  expect(withBlankColumnAllowed(["ssn"], "ssn", true)).toEqual(["ssn"]);
  expect(withBlankColumnAllowed(["ssn", "dob"], "ssn", false)).toEqual(["dob"]);
  expect(withBlankColumnAllowed(["ssn"], "ssn", false)).toBeUndefined();
  expect(notAllowedBlank([SSN], ["SSN"])).toEqual([SSN]);
});

describe("a run stopped over a blank column", () => {
  const refusal = (...names: Array<string>) =>
    markFailureCause(new MatchingColumnBlankError("blank"), {
      kind: "matching-column-blank",
      columns: names.map((name) => ({ name, type: "ssn" })),
    });

  test("is a `config` failure, which offers no retry", async () => {
    const onError = vi.fn();
    const error = refusal("ssn");
    await runExchangeLifecycle({
      acquire: () => Promise.reject(error),
      exchangeRole: "responder",
      signal: new AbortController().signal,
      sharedSecret: generateSharedSecret(),
      expires: new Date(Date.now() + 3_600_000).toISOString(),
      generateOutput: vi.fn(),
      onStages: vi.fn(),
      onStage: vi.fn(),
      onResult: vi.fn(),
      onError,
    });
    expect(onError).toHaveBeenCalledWith({ category: "config", error });
  });

  test("names each column and where its checkbox is, at either seat", () => {
    const two = refusal("ssn", "ssn 2");
    expect(
      failureFor("config", two, { channel: "browser", seat: "acceptor" }),
    ).toMatchObject({
      title: "Columns used for matching are blank",
      message:
        'Column "\u2068ssn\u2069" produces no Social Security number and ' +
        'column "\u2068ssn 2\u2069" produces no Social Security number in ' +
        "any row, so they cannot be used for matching. Nothing was sent to " +
        'your partner. Choose a corrected file, or tick "May be blank" ' +
        "beside each column.",
    });
    expect(
      failureFor("config", two, { channel: "browser", seat: "inviter" })
        .message,
    ).toContain("Start over, then choose a corrected file, or tick");
  });

  test("offers the last-four type to the inviter alone, who sets the terms", () => {
    const error = markFailureCause(new MatchingColumnBlankError("blank"), {
      kind: "matching-column-blank",
      columns: [LAST_FOUR],
    });
    const shownTo = (seat: "inviter" | "acceptor") =>
      failureFor("config", error, { channel: "browser", seat });
    expect(shownTo("inviter")).toMatchObject({
      title: "A column used for matching holds only the last four digits",
      message:
        `${LAST_FOUR_REASON} Nothing was sent to your partner. Start over, ` +
        "then choose a corrected file, set the column's type to \"Last 4 of " +
        'Social Security number", or tick "May be blank" beside the column.',
    });
    expect(shownTo("acceptor").message).toBe(
      `${LAST_FOUR_REASON} Nothing was sent to your partner. Choose a ` +
        'corrected file, or tick "May be blank" beside the column.',
    );
  });

  test("words a column of last fours beside an empty one", () => {
    const both = [LAST_FOUR, { name: "dob", type: "date_of_birth" as const }];
    expect(blankColumnsTitle(both)).toBe(
      "Columns used for matching are missing values",
    );
    expect(blankColumnsProblem(both, true)).toBe(
      'Column "\u2068dob\u2069" produces no date of birth in any row, so it ' +
        `cannot be used for matching, and c${LAST_FOUR_REASON.slice(1)} ` +
        "Choose a corrected file, set the type of a column that holds only " +
        'the last four digits to "Last 4 of Social Security number", or tick ' +
        '"May be blank" beside each column.',
    );
  });

  test("a note over a column no key uses names no key that would", () => {
    expect(unstoppedBlankColumnNote(LAST_FOUR, "unused")).toBe(
      'Column "\u2068ssn\u2069" holds only the last four digits of a Social ' +
        "Security number. No matching key that is turned on uses it.",
    );
    expect(unstoppedBlankColumnNote(LAST_FOUR, "marked")).toBe(
      `${LAST_FOUR_REASON} It is marked "May be blank".`,
    );
  });

  test("a file short of a column keeps its own alert", () => {
    const failure = failureFor(
      "config",
      new LinkageTermsUnsatisfiableError("short"),
      { channel: "browser" },
    );
    expect(failure.blankColumns).toBeUndefined();
    expect(failure.title).toBe(
      "This file cannot supply the linkage keys you agreed to",
    );
  });
});
