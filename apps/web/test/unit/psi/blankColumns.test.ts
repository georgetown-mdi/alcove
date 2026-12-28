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
import { prepareForExchange } from "@alcove/core/exchange";

import {
  acceptorCleaningAttention,
  acceptorColumnsEditorState,
  acceptorInitialColumnsState,
  acceptorLaunchBlockedReason,
  acceptorVerdict,
} from "@exchange/acceptorColumnsModel";
import {
  blankColumnProblems,
  draftBlankColumns,
  inviterCleaningAttention,
} from "@psi/inviterModel";
import {
  editorFromCsv,
  editorWithBlankColumnAllowed,
} from "@psi/inviterEditor";
import {
  notAllowedBlank,
  sweptBlankColumns,
  withBlankColumnAllowed,
} from "@psi/blankColumns";
import { buildAdvancedTerms } from "@psi/authoring/advancedInvite";
import { failureFor } from "@exchange/runFailure";
import { runExchangeLifecycle } from "@psi/exchangeLifecycle";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type { CSVRow } from "@alcove/csv/file";
import type { FieldValueCoverage } from "@alcove/standardization/fieldCoverage";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

// A column the keys match on that is blank in every row, as the setup screens
// list it from their own sweep of the file and as a run's stop is worded.

const columns = ["first_name", "last_name", "dob", "ssn"];
const SSN = { name: "ssn", type: "ssn" as const };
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
      {
        linkageTerms: buildAdvancedTerms(editor.draft),
        metadata: editor.draft.metadata,
        standardization: editor.draft.standardization,
      },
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
            exchangeFilesBlocked: false,
            connectionTuningBlocked: false,
            runDiagnosticsBlocked: false,
            receiptsBlocked: false,
            blankColumns,
          },
        ),
    };
  }

  test("holds the start over a blank column, and not over a filled one", () => {
    const { blank, blockedOver } = accepted(fileWith("", ""));
    expect(blank).toEqual([SSN]);
    expect(blockedOver([SSN])).toBe(SSN_PROBLEM);
    expect(blockedOver([])).toBeUndefined();
    expect(accepted(fileWith("223456789")).blank).toEqual([]);
  });

  test("raises no cleaning attention over a column allowed to be blank", () => {
    const { editorState, rates } = accepted(fileWith("", ""));
    const attention = (allowed?: Array<string>) =>
      acceptorCleaningAttention(
        editorState.standardization,
        rates,
        false,
        allowed,
      ).needsAttention;
    expect(attention()).toBe(true);
    expect(attention(["ssn"])).toBe(false);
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
