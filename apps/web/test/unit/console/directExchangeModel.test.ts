import { describe, expect, test } from "vitest";

import {
  DEFAULT_PRECISION_FLOOR_SELECTION,
  getDefaultLinkageTerms,
  precisionFloorSelectionStatement,
} from "@alcove/standardization/builtInLinkageTerms";
import {
  inferMetadata,
  inferredRecordIdentifierStatement,
} from "@alcove/linkage-terms/metadata";
import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { decideLinkageTermsVerdict } from "@alcove/standardization/linkageSatisfiability";
import { isAdmissiblePeerId } from "@alcove/console-job-api/intentSchemas";
import { safeParseFileSyncOptions } from "@alcove/connection-settings/connection";

import { disclosedColumnNames } from "@psi/metadataEditing";
import { sanitizedColumnsAlert } from "@psi/columnNames";

import { CSV_DELIMITER_SINGLE_COLUMN_REMEDY } from "@components/csvDelimiterChoice";
import { unlinkableFileAlert } from "@components/UnlinkableFileAlert";

import {
  CONNECTION_TUNING_DEFAULT,
  connectionTuningProblems,
} from "@console/connectionTuningModel";
import {
  DEFAULT_PREVIEW_IDENTITY,
  DIRECT_DEDUPLICATE_DEFAULT,
  DIRECT_LINKAGE_STRATEGY_DEFAULT,
  DIRECT_NO_FILE,
  DIRECT_RECOGNIZED_COLUMNS_NOTICE,
  DIRECT_RULE_SELECTION_NOTICE,
  DIRECT_STEP_ORDER,
  directBothSidedDeduplicateNotice,
  directDeduplicateIntentFields,
  directFileCommit,
  directFileRefusal,
  directFileSanitizedNotice,
  directHeldBackColumns,
  directLinkageStrategyIntentFields,
  directRecordIdentifierNotice,
  directServerBlockedReason,
  previewInferredTerms,
} from "@console/directExchangeModel";
import {
  EXCHANGE_FILES_DEFAULT,
  exchangeFilesFieldProblems,
  exchangeFilesOptions,
  exchangeFilesProblems,
} from "@exchange/exchangeFilesModel";

import { CONTROLS_ONLY_HEADER_PROFILE } from "../../utils/unnamedColumnProfiles";

import type {
  LinkageStrategy,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";

import type {
  DirectFileState,
  DirectServerGates,
} from "@console/directExchangeModel";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";

const LINKABLE_COLUMNS = [
  "ssn",
  "first_name",
  "last_name",
  "date_of_birth",
  "program_code",
];

/** A tab-separated header read by a delimiter that is not its own: the whole row
 * comes back as one column. */
const ONE_COLUMN_HEADER = ["first_name\tlast_name\tdate_of_birth"];

/** Every strategy an operator can select on the confirm step. */
const LINKAGE_STRATEGIES: ReadonlyArray<LinkageStrategy> = [
  "cascade",
  "single-pass",
];

/** The column names a preview's terms state this party sends. */
function sentColumns(preview: { linkageTerms: LinkageTerms }): Array<string> {
  return preview.linkageTerms.payload?.send?.map((entry) => entry.name) ?? [];
}

describe("previewInferredTerms", () => {
  test("linkage keys and fields match library inference for the same columns", () => {
    // The preview must be exactly what the CLI infers from the same columns
    // (prepareForExchange with no spec, in the direct inference mode:
    // inferMetadata then getDefaultLinkageTerms), or the operator would confirm
    // terms the run does not honor.
    const preview = previewInferredTerms(
      LINKABLE_COLUMNS,
      "County Health",
      DIRECT_LINKAGE_STRATEGY_DEFAULT,
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    const expected = getDefaultLinkageTerms(
      "County Health",
      inferMetadata(LINKABLE_COLUMNS, [], { mode: "direct" }),
    );

    expect(preview.linkageTerms.linkageKeys).toEqual(expected.linkageKeys);
    expect(preview.linkageTerms.linkageFields).toEqual(expected.linkageFields);
    expect(preview.linkageTerms.identity).toBe("County Health");
    expect(preview.refusal).toBeUndefined();
  });

  test("a file with ZIP, state and county columns previews the geography rules", () => {
    // The same keys and fields the CLI's quick exchange runs for this
    // header (apps/cli/test/unit/commands/zeroSetup.test.ts), so the two
    // parties of a CLI-to-browser quick exchange present equal terms.
    const preview = previewInferredTerms(
      ["first_name", "last_name", "date_of_birth", "zip", "state", "county"],
      DEFAULT_PREVIEW_IDENTITY,
      DIRECT_LINKAGE_STRATEGY_DEFAULT,
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    const terms = preview.linkageTerms;
    expect(terms.linkageKeys.map((key) => key.name)).toStrictEqual([
      "LN + FN + DOB + ZIP5",
      "LN + FN + DOB + ZIP3",
      "ZIP5 + soundex(LN) + FN + DOB",
      "ZIP5 + LN + FN + DOB +/-1 year",
      "LN + FN + DOB + STATE",
      "LN + FN + DOB + COUNTY",
      "LN + FN + DOB",
      "swap(LN, FN) + DOB",
      "split(LN) + FN + DOB",
      "LN + FN + YOB + MOB + ZIP5",
    ]);
    expect(terms.linkageFields).toStrictEqual([
      {
        name: "first_name",
        type: "first_name",
        constraints: { affixesAllowed: false, allowedCharacters: "A-Z " },
      },
      {
        name: "last_name",
        type: "last_name",
        constraints: { affixesAllowed: false, allowedCharacters: "A-Z " },
      },
      { name: "date_of_birth", type: "date_of_birth" },
      { name: "zip_code", type: "zip_code" },
      { name: "state", type: "state" },
      { name: "county", type: "county" },
    ]);
    expect(terms).not.toHaveProperty("linkageRuleSet");
    expect(preview.refusal).toBeUndefined();
  });

  test("a file with house number and ZIP columns previews the street number rule", () => {
    // The same keys and fields the CLI's quick exchange runs for this
    // header (apps/cli/test/unit/commands/zeroSetup.test.ts), so the two
    // parties of a CLI-to-browser quick exchange present equal terms.
    const preview = previewInferredTerms(
      ["first_name", "last_name", "date_of_birth", "house_number", "zip"],
      DEFAULT_PREVIEW_IDENTITY,
      DIRECT_LINKAGE_STRATEGY_DEFAULT,
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    const terms = preview.linkageTerms;
    expect(terms.linkageKeys.map((key) => key.name)).toStrictEqual([
      "LN + FN + DOB + street number + ZIP5",
      "LN + FN + DOB + ZIP5",
      "LN + FN + DOB + ZIP3",
      "ZIP5 + soundex(LN) + FN + DOB",
      "ZIP5 + LN + FN + DOB +/-1 year",
      "LN + FN + DOB",
      "swap(LN, FN) + DOB",
      "split(LN) + FN + DOB",
      "LN + FN + YOB + MOB + ZIP5",
    ]);
    expect(terms.linkageFields).toStrictEqual([
      {
        name: "first_name",
        type: "first_name",
        constraints: { affixesAllowed: false, allowedCharacters: "A-Z " },
      },
      {
        name: "last_name",
        type: "last_name",
        constraints: { affixesAllowed: false, allowedCharacters: "A-Z " },
      },
      { name: "date_of_birth", type: "date_of_birth" },
      { name: "zip_code", type: "zip_code" },
      { name: "street_number", type: "street_number" },
    ]);
    expect(terms).not.toHaveProperty("linkageRuleSet");
    expect(preview.refusal).toBeUndefined();
  });

  test("disclosed columns match the library's disclosure predicate and back the display send", () => {
    // Every column that is neither a linkage key nor an identifier column is
    // sent; no linkage-key or identifier column is.
    const columns = [...LINKABLE_COLUMNS, "id", "case_id"];
    const preview = previewInferredTerms(
      columns,
      DEFAULT_PREVIEW_IDENTITY,
      DIRECT_LINKAGE_STRATEGY_DEFAULT,
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    const disclosed = disclosedColumnNames(
      inferMetadata(columns, [], { mode: "direct" }),
    );

    // payload.send is authored from the disclosed set so the terms panel's "columns
    // sent" display is accurate rather than empty (the default terms hold no payload).
    expect(sentColumns(preview)).toEqual(disclosed);
    expect(sentColumns(preview)).toEqual(["program_code"]);
    expect(
      preview.metadata.filter((column) => column.type === "identifier"),
    ).toEqual([
      { name: "id", type: "identifier", role: "identifier", isPayload: false },
      {
        name: "case_id",
        type: "identifier",
        role: "ignored",
        isPayload: false,
      },
    ]);
  });

  test.each([
    "id",
    "identifier",
    "case_id",
    "Client ID",
    "ClientID",
    "PersonID",
    "PersonalID",
    "MRN",
    "PatientID",
    "RecordID",
    "MemberID",
    "case_number",
    "record_no",
    "RecordNo",
  ])(
    "the preview declares an id column %j and a second id column, sending neither",
    (name) => {
      // A record number gives way to the named id column after it.
      const recordNumber = ["case_number", "record_no", "RecordNo"].includes(
        name,
      );
      const preview = previewInferredTerms(
        [...LINKABLE_COLUMNS, name, "household_id"],
        DEFAULT_PREVIEW_IDENTITY,
        DIRECT_LINKAGE_STRATEGY_DEFAULT,
        DIRECT_DEDUPLICATE_DEFAULT,
      );
      expect(sentColumns(preview)).toEqual(["program_code"]);
      expect(
        preview.metadata
          .filter((column) => column.type === "identifier")
          .map(({ name: column, role }) => [column, role]),
      ).toEqual([
        [name, recordNumber ? "ignored" : "identifier"],
        ["household_id", recordNumber ? "identifier" : "ignored"],
      ]);
    },
  );

  test("a linkage key under a folded header is kept back, and an unlisted name is sent", () => {
    const preview = previewInferredTerms(
      ["First Name", "Last Name", "Date of Birth", " ssn", "Given", "id"],
      DEFAULT_PREVIEW_IDENTITY,
      DIRECT_LINKAGE_STRATEGY_DEFAULT,
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    expect(sentColumns(preview)).toEqual(["Given"]);
    expect(preview.refusal).toBeUndefined();
  });

  test("the confirm notice names examples that are never sent, and states no rule", () => {
    expect(DIRECT_RECOGNIZED_COLUMNS_NOTICE).toBe(
      "This run never sends a column whose name Alcove recognizes, " +
        "such as client_name, home_address, ssn, id, or " +
        "case_number. Every other column is sent for each matched record.",
    );
    const metadata = inferMetadata(
      [
        "client_name",
        "home_address",
        "ssn",
        "id",
        "case_number",
        "guardian_phone",
        "caseworker_name",
        "school_address",
        "provider_phone",
      ],
      [],
      { mode: "direct" },
    );
    expect(disclosedColumnNames(metadata)).toEqual([
      "guardian_phone",
      "caseworker_name",
      "school_address",
      "provider_phone",
    ]);
  });

  test("lists the columns held back, escaped, and what renaming the row label does", () => {
    const heldBackOf = (columns: Array<string>) =>
      directHeldBackColumns(
        previewInferredTerms(
          columns,
          DEFAULT_PREVIEW_IDENTITY,
          DIRECT_LINKAGE_STRATEGY_DEFAULT,
          DIRECT_DEDUPLICATE_DEFAULT,
        ),
      );
    expect(heldBackOf(LINKABLE_COLUMNS)).toEqual({
      names: [],
      labelWarning: undefined,
    });
    expect(
      heldBackOf([...LINKABLE_COLUMNS, "Home Address", "Full\nName"]),
    ).toEqual({
      names: ["Home Address", "Full\\x0aName"],
      labelWarning: undefined,
    });
    expect(
      heldBackOf([
        ...LINKABLE_COLUMNS,
        "Mother's Maiden Name",
        "guardian_phone_number",
        "SSID",
        "provider_name",
        "case_num",
      ]),
    ).toEqual({
      names: ["Mother's Maiden Name", "SSID", "case_num"],
      labelWarning: undefined,
    });
    expect(heldBackOf([...LINKABLE_COLUMNS, "client_id"])).toEqual({
      names: ["client_id"],
      labelWarning:
        "Renaming client_id also changes the column that identifies your " +
        "rows in the result.",
    });
  });

  test("names the rule selection in the library's words, as the CLI display does", () => {
    expect(DIRECT_RULE_SELECTION_NOTICE).toBe(
      `Rules selected: ${precisionFloorSelectionStatement(
        DEFAULT_PRECISION_FLOOR_SELECTION,
      )}.`,
    );
    expect(DIRECT_RULE_SELECTION_NOTICE).toBe(
      "Rules selected: broader matching.",
    );
  });

  test("names the preview's first id column as the record identifier, in the CLI display's words", () => {
    const { metadata } = previewInferredTerms(
      [...LINKABLE_COLUMNS, "case_id", "id"],
      "x",
      DIRECT_LINKAGE_STRATEGY_DEFAULT,
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    expect(inferredRecordIdentifierStatement(metadata)).toBe(
      "case_id, the first id column in your file",
    );
    expect(directRecordIdentifierNotice(metadata)).toBe(
      `Record identifier: ${inferredRecordIdentifierStatement(metadata)}.`,
    );
  });

  test("names a common ID that is the file's only id, and does not state it as sent", () => {
    const preview = previewInferredTerms(
      ["Medicaid ID", ...LINKABLE_COLUMNS],
      "x",
      DIRECT_LINKAGE_STRATEGY_DEFAULT,
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    expect(directRecordIdentifierNotice(preview.metadata)).toBe(
      "Record identifier: Medicaid ID, the first id column in your file.",
    );
    expect(sentColumns(preview)).toEqual(["program_code"]);
  });

  test("with no id column, says the result numbers rows by position", () => {
    const { metadata } = previewInferredTerms(
      LINKABLE_COLUMNS,
      "x",
      DIRECT_LINKAGE_STRATEGY_DEFAULT,
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    expect(directRecordIdentifierNotice(metadata)).toBe(
      "Record identifier: none found; the result's your_row column identifies " +
        "your rows by their position in the file, counting from 0.",
    );
  });

  test("an unrecognized header past the ceiling is sent, so it closes the run gate", () => {
    // This spine has no disclosure control, so inference alone decides what is
    // sent, and it sends every column that is neither a linkage key nor an id
    // column.
    const past = "a".repeat(MAX_NAME_LENGTH + 1);
    const preview = previewInferredTerms(
      [...LINKABLE_COLUMNS, past],
      "x",
      DIRECT_LINKAGE_STRATEGY_DEFAULT,
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    expect(preview.overlongDisclosedColumns).toEqual([
      LINKABLE_COLUMNS.length + 1,
    ]);
    expect(sentColumns(preview)).toContain(past);
  });

  test("an unrecognized header at the ceiling is sent and leaves the run gate open", () => {
    const atCeiling = "a".repeat(MAX_NAME_LENGTH);
    const preview = previewInferredTerms(
      [...LINKABLE_COLUMNS, atCeiling],
      "x",
      DIRECT_LINKAGE_STRATEGY_DEFAULT,
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    expect(sentColumns(preview)).toContain(atCeiling);
    expect(preview.overlongDisclosedColumns).toEqual([]);
  });

  test("an unrecognized header past the ceiling in UTF-16 code units closes the run gate too", () => {
    // MAX_NAME_LENGTH astral characters: under the ceiling on a code-point count,
    // over it on the count every such bound uses.
    const astral = "\u{1D54F}".repeat(MAX_NAME_LENGTH);
    expect([...astral].length).toBe(MAX_NAME_LENGTH);
    const preview = previewInferredTerms(
      [...LINKABLE_COLUMNS, astral],
      "x",
      DIRECT_LINKAGE_STRATEGY_DEFAULT,
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    expect(preview.overlongDisclosedColumns).toEqual([
      LINKABLE_COLUMNS.length + 1,
    ]);
  });

  test("a file with no matchable columns is unlinkable and names the missing fields", () => {
    // The inference narrows the built-in key set to the keys these columns
    // support, which is none -- so the terms the run would be held to declare no
    // key at all, and the missing field types come from the unnarrowed set.
    const preview = previewInferredTerms(
      ["notes", "comment"],
      "x",
      DIRECT_LINKAGE_STRATEGY_DEFAULT,
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    expect(preview.linkageTerms.linkageKeys).toEqual([]);
    expect(preview.refusal?.kind).toBe("no-linkable-key");
    if (preview.refusal?.kind !== "no-linkable-key")
      throw new Error("expected a no-linkable-key refusal");
    expect(preview.refusal.missingFields.length).toBeGreaterThan(0);
  });

  test("a file that read as one column is sent to this step's own control", () => {
    // This spine's file step offers the delimiter control beside the picker, so
    // the remedy it states for a one-column read is that control -- the same
    // sentence the invitation steps state, with nothing of the command line in
    // it.
    const preview = previewInferredTerms(
      ONE_COLUMN_HEADER,
      "x",
      DIRECT_LINKAGE_STRATEGY_DEFAULT,
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    if (preview.refusal === undefined)
      throw new Error("expected a refusal over a one-column read");
    const message = unlinkableFileAlert(preview.refusal).message;
    expect(message).toContain(CSV_DELIMITER_SINGLE_COLUMN_REMEDY);
    expect(message).not.toContain("csv_delimiter");
  });

  test("the refusal grades the previewed terms, not the unnarrowed default set", () => {
    // A file holding only some of the built-in set's field types satisfies the
    // NARROWED terms it would actually run under, so it is not refused -- grading
    // the full set instead would refuse nearly every real file.
    const preview = previewInferredTerms(
      ["first_name", "last_name", "date_of_birth"],
      "x",
      DIRECT_LINKAGE_STRATEGY_DEFAULT,
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    expect(preview.refusal).toBeUndefined();
    expect(
      decideLinkageTermsVerdict(
        ["first_name", "last_name", "date_of_birth"],
        preview.linkageTerms,
        undefined,
        preview.metadata,
      ).fullySatisfied,
    ).toBe(true);
    // The unnarrowed set declares fields this file cannot produce, so a seat
    // grading it would have blocked.
    expect(
      decideLinkageTermsVerdict(
        ["first_name", "last_name", "date_of_birth"],
        getDefaultLinkageTerms("x"),
      ).fullySatisfied,
    ).toBe(false);
  });

  test("the spine walks file -> server -> confirm -> run", () => {
    expect(DIRECT_STEP_ORDER).toEqual(["file", "server", "confirm", "run"]);
  });
});

describe("the direct-exchange linkage strategy", () => {
  test("the preview has the selected strategy, not the inferred default", () => {
    // The CLI's zero-setup command applies --linkage-strategy over the terms it
    // inferred, so a preview left on the default would show terms the run does
    // not use -- and would withhold the single-pass disclosure the terms panel
    // raises off this very field.
    expect(
      previewInferredTerms(
        LINKABLE_COLUMNS,
        "x",
        "single-pass",
        DIRECT_DEDUPLICATE_DEFAULT,
      ).linkageTerms.linkageStrategy,
    ).toBe("single-pass");
    expect(
      previewInferredTerms(
        LINKABLE_COLUMNS,
        "x",
        "cascade",
        DIRECT_DEDUPLICATE_DEFAULT,
      ).linkageTerms.linkageStrategy,
    ).toBe("cascade");
  });

  test("the strategy does not disturb the inferred keys, fields, or disclosed set", () => {
    const cascade = previewInferredTerms(
      LINKABLE_COLUMNS,
      "x",
      "cascade",
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    const singlePass = previewInferredTerms(
      LINKABLE_COLUMNS,
      "x",
      "single-pass",
      DIRECT_DEDUPLICATE_DEFAULT,
    );
    expect(singlePass.linkageTerms.linkageKeys).toEqual(
      cascade.linkageTerms.linkageKeys,
    );
    expect(singlePass.linkageTerms.linkageFields).toEqual(
      cascade.linkageTerms.linkageFields,
    );
    expect(sentColumns(singlePass)).toEqual(sentColumns(cascade));
  });

  test("only a non-default choice reaches the intent", () => {
    // A zero-setup run loads no configuration for a flag to override, so
    // --linkage-strategy=cascade and no flag select the same strategy; emitting
    // it would lengthen the graduated command line without changing the run.
    expect(
      directLinkageStrategyIntentFields(DIRECT_LINKAGE_STRATEGY_DEFAULT),
    ).toEqual({});
    expect(directLinkageStrategyIntentFields("single-pass")).toEqual({
      linkageStrategy: "single-pass",
    });
  });
});

describe("the direct-exchange deduplicate control", () => {
  test("the preview has this party's selection, not the inferred default", () => {
    // The CLI's zero-setup command applies --deduplicate over the terms it
    // inferred, so a preview left on the default would show the operator a
    // cardinality the run does not use.
    expect(
      previewInferredTerms(LINKABLE_COLUMNS, "x", "cascade", true).linkageTerms
        .deduplicate,
    ).toBe(true);
    expect(
      previewInferredTerms(LINKABLE_COLUMNS, "x", "cascade", false).linkageTerms
        .deduplicate,
    ).toBe(false);
  });

  test("the selection does not disturb the inferred keys, fields, or disclosed set", () => {
    const plain = previewInferredTerms(LINKABLE_COLUMNS, "x", "cascade", false);
    const grouped = previewInferredTerms(
      LINKABLE_COLUMNS,
      "x",
      "cascade",
      true,
    );
    expect(grouped.linkageTerms.linkageKeys).toEqual(
      plain.linkageTerms.linkageKeys,
    );
    expect(grouped.linkageTerms.linkageFields).toEqual(
      plain.linkageTerms.linkageFields,
    );
    expect(sentColumns(grouped)).toEqual(sentColumns(plain));
    expect(grouped.refusal).toBeUndefined();
  });

  test("only a non-default choice reaches the intent", () => {
    // The CLI flag is off by default and a zero-setup run loads no configuration
    // for it to override, so emitting it for the default would lengthen the
    // graduated command line without changing the run.
    expect(directDeduplicateIntentFields(DIRECT_DEDUPLICATE_DEFAULT)).toEqual(
      {},
    );
    expect(directDeduplicateIntentFields(true)).toEqual({ deduplicate: true });
  });

  test("nothing is named for a pair the run matches", () => {
    // Every strategy this build ships pairs every cardinality a `deduplicate`
    // pair resolves to, so no combination the screen can author earns the
    // notice -- with this party's own side set or cleared. The notice stays as
    // the seat's reading of the run's own boundary, whose refusal wording is
    // driven where that boundary lives (packages/exchange).
    const named = (strategy: LinkageStrategy, deduplicate: boolean) =>
      directBothSidedDeduplicateNotice(
        previewInferredTerms(LINKABLE_COLUMNS, "x", strategy, deduplicate)
          .linkageTerms,
      );
    for (const strategy of ["cascade", "single-pass"] as const)
      for (const deduplicate of [false, true])
        expect(named(strategy, deduplicate)).toBeUndefined();
  });
});

describe("the agreed-server step's continue gate", () => {
  const gates = (
    overrides: Partial<DirectServerGates> = {},
  ): DirectServerGates => ({
    transport: "sftp",
    transportReady: true,
    exchangeFilesProblems: [],
    connectionTuningProblems: [],
    runDiagnosticsProblems: [],
    splitDirectoryBlocked: false,
    ...overrides,
  });

  test("a step with nothing outstanding names nothing, which is what enables Continue", () => {
    expect(directServerBlockedReason(gates())).toBeUndefined();
  });

  test("an unauthored transport is named first, ahead of the cards below it", () => {
    expect(
      directServerBlockedReason(
        gates({ transportReady: false, exchangeFilesProblems: ["Say why."] }),
      ),
    ).toBe("Set up the SFTP connection above to continue.");
    expect(
      directServerBlockedReason(
        gates({ transport: "filedrop", transportReady: false }),
      ),
    ).toBe(
      "Mount a shared folder on this console, or choose SFTP, to continue.",
    );
    expect(
      directServerBlockedReason(
        gates({
          transport: "filedrop",
          transportReady: false,
          sharedFolderProblem: "Set both shared folders.",
        }),
      ),
    ).toBe("Set both shared folders.");
  });

  test("a refused connection-tuning value names that card rather than the file-handling one", () => {
    // Both cards are collapsed disclosures on this step, so the sentence beside
    // the button is the only cue naming the one to open. Driven through both
    // cards' models as the step drives them, rather than by setting the flags.
    const step = gates({
      exchangeFilesProblems: exchangeFilesProblems(EXCHANGE_FILES_DEFAULT),
      connectionTuningProblems: connectionTuningProblems({
        ...CONNECTION_TUNING_DEFAULT,
        peerTimeout: { magnitude: "soon", unit: "m" },
      }),
    });
    expect(step.exchangeFilesProblems).toEqual([]);
    const [problem] = step.connectionTuningProblems;
    expect(directServerBlockedReason(step)).toBe(
      `Resolve the connection-tuning settings above to continue. The problem: ${problem}`,
    );
  });

  test("a refused file-handling combination names its own card and the first problem", () => {
    expect(
      directServerBlockedReason(
        gates({ exchangeFilesProblems: ["Say why.", "Say more."] }),
      ),
    ).toBe(
      "Resolve the file-handling settings above to continue. The first: Say why.",
    );
  });

  test("the split-directory precondition is named last, where its own alert stands", () => {
    // The remedy in full is in that alert; the sentence beside the button points
    // at it rather than restating a paragraph the operator is already looking at.
    expect(
      directServerBlockedReason(gates({ splitDirectoryBlocked: true })),
    ).toBe('Turn on "Keep every exchange file" above to continue.');
  });
});

describe("the file-handling problems on their controls", () => {
  const toggles = ["auto", "on", "off"] as const;
  const drafts = [true, false].flatMap((retainFiles) =>
    toggles.flatMap((timestampInFilename) =>
      toggles.flatMap((locklessRendezvous) =>
        ["", "clinic-a", "not a name/"].map((peerId) => ({
          ...EXCHANGE_FILES_DEFAULT,
          retainFiles,
          timestampInFilename,
          locklessRendezvous,
          peerId,
        })),
      ),
    ),
  );

  test("every combination that is refused says so on a control, and no other does", () => {
    for (const draft of drafts) {
      const problems = exchangeFilesProblems(draft);
      const refused =
        !isAdmissiblePeerId(draft.peerId || "clinic-a") ||
        !safeParseFileSyncOptions(exchangeFilesOptions(draft) ?? {}).success;
      expect(problems.length > 0, JSON.stringify(draft)).toBe(refused);
      expect(Object.values(exchangeFilesFieldProblems(draft))).toEqual(
        problems,
      );
      for (const problem of problems)
        expect(problem).not.toMatch(/[a-z]_[a-z]/);
    }
  });

  test("a kept file's requirement is stated at the control that is off", () => {
    expect(
      Object.keys(
        exchangeFilesFieldProblems({
          ...EXCHANGE_FILES_DEFAULT,
          retainFiles: true,
          timestampInFilename: "off",
          locklessRendezvous: "off",
        }),
      ),
    ).toEqual(["timestampInFilename", "locklessRendezvous"]);
  });
});

describe("the file step's state", () => {
  /** A profiled mounted file as the console's own parse reports it. */
  function profileOf(
    columns: Array<string>,
    sanitizedColumnPositions: Array<number> = [],
  ): ProfiledJobInput {
    return {
      name: "clients.csv",
      sizeBytes: 4096,
      modifiedAt: 1_700_000_000_000,
      rowCount: 2,
      columns,
      sanitizedColumnPositions,
      columnSamples: new Map(columns.map((column) => [column, ["1", "2"]])),
      dateInputFormats: new Map(),
    };
  }

  /** The unnameable-header file, whose strip is what emptied a column name. */
  function controlsOnlyProfile(): ProfiledJobInput {
    return profileOf(
      CONTROLS_ONLY_HEADER_PROFILE.columns,
      CONTROLS_ONLY_HEADER_PROFILE.sanitizedColumnPositions,
    );
  }

  test("a commit holds the read and nothing drawn from it", () => {
    // Everything the step states about the file is read back from the file, so
    // a commit stores one thing and a void clears one thing -- a refusal cannot
    // be left behind by the read it describes.
    const profile = profileOf(LINKABLE_COLUMNS);
    expect(directFileCommit(profile)).toEqual({ source: profile });
    expect(directFileRefusal(profile)).toBeUndefined();
    expect(directFileSanitizedNotice(profile)).toBeUndefined();
  });

  test("a header the strip emptied is refused, the removal stated beside it", () => {
    // @alcove/linkage-terms's inferMetadata throws on a blank column name, so the step refuses
    // the file here rather than at the confirm step's preview, and the removal
    // that emptied the name is stated beside that refusal.
    const profile = controlsOnlyProfile();
    expect(directFileRefusal(profile)?.title).toBeDefined();
    expect(directFileSanitizedNotice(profile)?.title).toBeDefined();
  });

  test("the removal notice names no declared column", () => {
    // The quick exchange infers its terms from the header, so it has no name
    // declared in linkage terms or a metadata block for the notice to be about.
    const profile = controlsOnlyProfile();
    expect(directFileSanitizedNotice(profile)).toEqual(
      sanitizedColumnsAlert(profile.sanitizedColumnPositions, {
        declaredNames: false,
      }),
    );
    expect(directFileSanitizedNotice(profile)?.message).not.toContain(
      "metadata block",
    );
  });

  test("a header that read as one column is refused beside the control", () => {
    // A file separated by something other than the delimiter it was read by
    // comes back this way, and the control that reads it is on this step -- so
    // the step refuses it here, where the remedy the alert names is on screen,
    // rather than at the confirm preview two steps on.
    expect(directFileRefusal(profileOf(ONE_COLUMN_HEADER))?.message).toContain(
      CSV_DELIMITER_SINGLE_COLUMN_REMEDY,
    );
  });

  test("the confirm step's own choices do not move this grading", () => {
    // The step grades before the operator reaches the strategy and side
    // controls, so it grades at the spine's defaults. Neither choice reaches the
    // keys the columns are graded against: a file this step takes is not one the
    // confirm step refuses over the same columns, and one it refuses would be
    // refused there under every choice.
    for (const columns of [ONE_COLUMN_HEADER, LINKABLE_COLUMNS])
      for (const linkageStrategy of LINKAGE_STRATEGIES)
        for (const deduplicate of [false, true]) {
          const state = { columns, linkageStrategy, deduplicate };
          const refusedAtConfirm =
            previewInferredTerms(
              columns,
              DEFAULT_PREVIEW_IDENTITY,
              linkageStrategy,
              deduplicate,
            ).refusal !== undefined;
          expect({ ...state, refused: refusedAtConfirm }).toEqual({
            ...state,
            refused: directFileRefusal(profileOf(columns)) !== undefined,
          });
        }
  });

  test("the state a delimiter change voids to holds nothing a commit set", () => {
    // The committed columns were read by the delimiter in effect when the file
    // was opened, and the run reads the file by the new one, so what that
    // reading put in the step goes. Enumerated from a taken commit and a refused
    // one together, so a field added to the step has to be cleared here too.
    const set = new Set(
      [
        directFileCommit(profileOf(LINKABLE_COLUMNS, [2])),
        directFileCommit(controlsOnlyProfile()),
      ].flatMap((commit) => Object.keys(commit)),
    ) as Set<keyof DirectFileState>;
    expect(set).toEqual(new Set(["source"]));
    for (const field of set)
      expect({ field, held: DIRECT_NO_FILE[field] }).toEqual({
        field,
        held: undefined,
      });
  });
});
