import { describe, expect, test } from "vitest";

import {
  MAX_NAME_LENGTH,
  safeParseLinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import {
  assertDisclosedNamesCarriable,
  assertPayloadSendDisclosed,
} from "@alcove/exchange/payloadExchange";
import { MAX_DECLARED_NAMES_SHOWN } from "@alcove/consent/declaredNameBound";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { runPipeline } from "@alcove/standardization/standardization";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  acceptorBlankColumnsVerdict,
  acceptorCleaningAttention,
  acceptorColumnsEditorState,
  acceptorDisclosedColumns,
  acceptorHasIdentifierConflict,
  acceptorInitialColumnsState,
  acceptorLaunchBlockedReason,
  acceptorLaunchPayload,
  acceptorMapperEntries,
  acceptorMetadataLabelingRows,
  acceptorOverlongDisclosedColumns,
  acceptorPartnerNote,
  acceptorPayloadDeclarationConflict,
  acceptorSanitizedNotice,
  acceptorUnsatisfiedFields,
  acceptorVerdict,
  acceptorWidenedMetadata,
  acceptorWideningOfferSentence,
  deadKeyNotice,
} from "@exchange/acceptorColumnsModel";

import {
  ACCEPTOR_SCREEN_INITIAL,
  acceptorScreenReducer,
} from "@exchange/acceptorScreenModel";

import { CSV_DELIMITER_SINGLE_COLUMN_REMEDY } from "@components/csvDelimiterChoice";

import {
  CONNECTION_TUNING_DEFAULT,
  connectionTuningProblems,
} from "@console/connectionTuningModel";
import {
  EXCHANGE_FILES_DEFAULT,
  exchangeFilesProblems,
} from "@exchange/exchangeFilesModel";

import {
  IDENTITY_MISSING_PROBLEM,
  RECEIPTS_DEFAULT,
  UNNAMED_PARTY_PROBLEM,
  receiptsWithResolvedIdentity,
  signingIdentityDivergence,
} from "@psi/receiptsModel";
import {
  MAKING_SIGNING_KEY,
  NO_SIGNING_IDENTITY_PROBLEM,
} from "@psi/browserSigning";
import { OFFLINE_EXCHANGE_REASON } from "@psi/offlineExchangeGate";
import { SWEEP_UNCONFIRMED_PROBLEM } from "@psi/runDiagnosticsModel";
import { dateInputFormatsForColumns } from "@psi/authoring/advancedInvite";
import { inviterCreateStatus } from "@psi/inviterModel";

import {
  DISCLOSURE_LABELS,
  disclosureOf,
  hasMultipleIdentifiers,
  setColumnDisclosure,
  setColumnType,
  setColumnTypeForMatching,
} from "@psi/metadataEditing";
import { cleaningSettingsOf } from "@psi/standardizationAuthoring";

import type {
  AcceptorScreenAction,
  AcceptorScreenState,
} from "@exchange/acceptorScreenModel";
import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { AcceptorColumnsState } from "@exchange/acceptorColumnsModel";
import type { CSVRow } from "@alcove/csv/file";
import type { CleaningSettings } from "@psi/standardizationAuthoring";
import type { DisclosureChoice } from "@psi/metadataEditing";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

// Two single-element keys, one per name field, so a CSV can satisfy both, one, or
// neither -- the three verdict outcomes. Adopted verbatim from the invitation; the
// acceptor cannot edit fields or keys.
const nameTerms: LinkageTerms = {
  version: "1.0.0",
  identity: "County Health Department",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [
    { name: "firstName", type: "first_name" },
    { name: "lastName", type: "last_name" },
  ],
  linkageKeys: [
    { name: "first", elements: [{ field: "firstName" }] },
    { name: "last", elements: [{ field: "lastName" }] },
  ],
};

// A single date-of-birth key whose adopted cleaning is self-defeating: the
// parse_date input format omits the year, so the pipeline drops every record no
// matter the data. The verdict grades this key dead.
const deadDobTerms: LinkageTerms = {
  version: "1.0.0",
  identity: "County Health Department",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "dob", type: "date_of_birth" }],
  linkageKeys: [
    {
      name: "d",
      elements: [
        {
          field: "dob",
          transform: [
            { function: "parse_date", params: { inputFormat: "MM/DD" } },
          ],
        },
      ],
    },
  ],
};

function rows(columns: Array<string>): Array<CSVRow> {
  return [Object.fromEntries(columns.map((c) => [c, "x"]))];
}

/** The seed metadata for `columns` with each of `sent` marked to send, since a
 * column that inference does not recognize is seeded as ignored. */
function seededWithSent(columns: Array<string>, sent: Array<string>): Metadata {
  return sent.reduce(
    (metadata, name) => setColumnDisclosure(metadata, name, "payload").metadata,
    acceptorInitialColumnsState(columns).metadata,
  );
}

/** The derived editor state (metadata + effective standardization) for a fresh
 * acquire of `columns`, plus any state overrides applied on top. */
function editorFor(
  columns: Array<string>,
  terms: LinkageTerms,
  overrides: Partial<AcceptorColumnsState> = {},
) {
  const state: AcceptorColumnsState = {
    ...acceptorInitialColumnsState(columns),
    ...overrides,
  };
  return {
    state,
    editorState: acceptorColumnsEditorState(state, terms, rows(columns)),
  };
}

/** How many agreed keys the current marks leave satisfiable, and how many
 * taking the notice's widening offer does, graded by the launch gate's own
 * derivation. */
function satisfiableKeysAroundOffer(
  columns: Array<string>,
  terms: LinkageTerms,
  state: AcceptorColumnsState,
): { before: number; after: number } {
  const count = (metadata: Metadata) =>
    acceptorVerdict(
      columns,
      terms,
      acceptorColumnsEditorState({ ...state, metadata }, terms, rows(columns)),
    ).satisfiableKeyCount;
  return {
    before: count(state.metadata),
    after: count(acceptorWidenedMetadata(terms, state.metadata)),
  };
}

/** The seed with its `identifier` column also roled `identifier`: inference
 * promotes one column, but an authored metadata block can declare two. */
function seedWithSecondIdentifier(
  columns: Array<string>,
  isPayload = true,
): Metadata {
  return acceptorInitialColumnsState(columns).metadata.map((column) =>
    column.name === "identifier"
      ? { ...column, role: "identifier", isPayload }
      : column,
  );
}

describe("acceptor columns editor state", () => {
  test("seeds metadata from the file's columns and starts with empty override layers", () => {
    const state = acceptorInitialColumnsState(["first_name", "last_name"]);
    expect(state.metadata.map((c) => c.name)).toEqual([
      "first_name",
      "last_name",
    ]);
    expect(state.inputOverrides.size).toBe(0);
    expect(state.stepOverrides.size).toBe(0);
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
    "an inferred %j column starts as the record identifier, not sent, and a second id column starts ignored",
    (name) => {
      // A record number gives way to the named id column after it.
      const recordNumber = ["case_number", "record_no", "RecordNo"].includes(
        name,
      );
      const { metadata } = acceptorInitialColumnsState([
        name,
        "first_name",
        "last_name",
        "household_id",
        "notes",
      ]);
      expect(
        metadata.map((column) => [column.name, disclosureOf(column)]),
      ).toEqual([
        [name, recordNumber ? "ignored" : "identifier"],
        ["first_name", "match"],
        ["last_name", "match"],
        ["household_id", recordNumber ? "identifier" : "ignored"],
        ["notes", "ignored"],
      ]);
      expect(acceptorDisclosedColumns(metadata)).toEqual([]);
    },
  );

  test("an HMIS PersonalID column starts as the identifier, not sent", () => {
    const { metadata } = acceptorInitialColumnsState([
      "PersonalID",
      "FirstName",
      "LastName",
      "DOB",
    ]);
    const personalId = metadata.find((column) => column.name === "PersonalID");
    if (personalId === undefined)
      throw new Error("the seed lists no PersonalID column");
    expect(personalId.type).toBe("identifier");
    expect(disclosureOf(personalId)).toBe("identifier");
    expect(acceptorDisclosedColumns(metadata)).toEqual([]);
  });

  test("the effective standardization has one transformation per satisfiable field", () => {
    const { editorState } = editorFor(["first_name", "last_name"], nameTerms);
    expect(editorState.standardization.map((t) => t.output).sort()).toEqual([
      "firstName",
      "lastName",
    ]);
  });

  test("an ssn4 field may be bound to an ssn column, the type it is derived from", () => {
    const ssn4Terms: LinkageTerms = {
      ...nameTerms,
      linkageFields: [{ name: "ssn4", type: "ssn4" }],
      linkageKeys: [{ name: "s4", elements: [{ field: "ssn4" }] }],
    };
    const metadata: Metadata = [
      { name: "primary", type: "ssn", role: "linkage", isPayload: false },
      { name: "secondary", type: "ssn", role: "linkage", isPayload: false },
      { name: "given", type: "first_name", role: "linkage", isPayload: false },
    ];
    const bound = (column: string) =>
      editorFor(["primary", "secondary", "given"], ssn4Terms, {
        metadata,
        inputOverrides: new Map([["ssn4", column]]),
      }).editorState.standardization.find((t) => t.output === "ssn4")?.input;
    expect(bound("secondary")).toBe("secondary");
    // A column of a type the field neither has nor derives from is stale.
    expect(bound("given")).toBe("primary");
  });

  describe("an ssn4 field rebound among the file's own columns", () => {
    const ssn4Terms: LinkageTerms = {
      ...nameTerms,
      linkageFields: [{ name: "ssn4", type: "ssn4" }],
      linkageKeys: [{ name: "s4", elements: [{ field: "ssn4" }] }],
    };
    const columns = ["last4", "full_ssn", "given"];
    const metadata: Metadata = [
      { name: "last4", type: "ssn4", role: "linkage", isPayload: false },
      { name: "full_ssn", type: "ssn", role: "linkage", isPayload: false },
      { name: "given", type: "first_name", role: "linkage", isPayload: false },
    ];
    const cleaned = (column: string, value: string) => {
      const transformation = editorFor(columns, ssn4Terms, {
        metadata,
        inputOverrides: new Map([["ssn4", column]]),
      }).editorState.standardization.find((t) => t.output === "ssn4");
      expect(transformation?.input).toBe(column);
      return runPipeline(value, transformation?.steps ?? []);
    };

    test("rebound to the ssn column, it drops a full number and keeps the last four of a masked one", () => {
      expect(cleaned("full_ssn", "123-45-6789")).toBeNull();
      expect(cleaned("full_ssn", "***-**-8924")).toBe("8924");
    });

    test("left on its own ssn4 column, it keeps the steps it was derived with", () => {
      expect(cleaned("last4", "8924")).toBe("8924");
      expect(
        editorFor(columns, ssn4Terms, { metadata }).editorState.standardization,
      ).toEqual(
        editorFor(columns, ssn4Terms, {
          metadata,
          inputOverrides: new Map([["ssn4", "last4"]]),
        }).editorState.standardization,
      );
    });
  });
});

describe("the acceptor's date-of-birth format follows the bound column", () => {
  test("a column retyped as the date of birth is parsed with its own format", () => {
    // The seed binds `dob` (US layout); the operator retypes `birth_date` (ISO
    // layout) as the date of birth and `dob` as other. The console derives the
    // cleaning from the profiled per-column formats with no rows, and must parse
    // `birth_date` as ISO, as the hosted path inferring from the rows does.
    const dobTerms: LinkageTerms = {
      ...nameTerms,
      linkageFields: [{ name: "date_of_birth", type: "date_of_birth" }],
      linkageKeys: [{ name: "d", elements: [{ field: "date_of_birth" }] }],
    };
    const columns = ["dob", "birth_date"];
    const csvRows: Array<CSVRow> = [
      { dob: "01/31/1990", birth_date: "1990-01-31" },
      { dob: "12/25/1985", birth_date: "1985-12-25" },
    ];
    const formats = dateInputFormatsForColumns(columns, csvRows);
    const seed = acceptorInitialColumnsState(columns);
    const retyped: AcceptorColumnsState = {
      ...seed,
      metadata: setColumnTypeForMatching(
        seed.metadata.map((column) =>
          column.name === "dob" ? { ...column, type: "other" } : column,
        ),
        "birth_date",
        "date_of_birth",
      ),
    };
    const fromProfile = acceptorColumnsEditorState(
      retyped,
      dobTerms,
      [],
      formats,
    );
    const [transform] = fromProfile.standardization;
    expect(transform.input).toBe("birth_date");
    expect(transform.steps).toContainEqual({
      function: "parse_date",
      params: { inputFormat: "YYYY-MM-DD", outputFormat: "YYYYMMDD" },
    });
    expect(fromProfile).toEqual(
      acceptorColumnsEditorState(retyped, dobTerms, csvRows),
    );
  });
});

describe("acceptor note for the partner", () => {
  test("a partial file lists keys by field type and names no column or key", () => {
    const columns = ["first_name", "notes"];
    const { editorState } = editorFor(columns, nameTerms);
    const note = acceptorPartnerNote(columns, nameTerms, editorState);
    expect(note).toContain(
      "My file can supply 1 of the 2 agreed linkage keys.",
    );
    expect(note).toContain("Keys my file can supply:\n- First name");
    expect(note).toContain("Keys my file cannot supply:\n- Last name");
    expect(note).toContain("Field types my file does not have: Last name.");
    for (const name of ["first_name", "notes", "firstName", "lastName"])
      expect(note).not.toContain(name);
    expect(note).not.toMatch(/\bfirst\b|\blast\b/);
  });

  test("a blocked file says no key can be supplied", () => {
    const { editorState } = editorFor(["notes"], nameTerms);
    const note = acceptorPartnerNote(["notes"], nameTerms, editorState);
    expect(note).toContain(
      "My file cannot supply any of the 2 agreed linkage keys.",
    );
    expect(note).not.toContain("Keys my file can supply:");
  });

  test("keys naming the same field types are listed once with a count", () => {
    const terms: LinkageTerms = {
      ...nameTerms,
      linkageKeys: [
        ...nameTerms.linkageKeys,
        { name: "last again", elements: [{ field: "lastName" }] },
      ],
    };
    const columns = ["first_name"];
    const { editorState } = editorFor(columns, terms);
    expect(acceptorPartnerNote(columns, terms, editorState)).toContain(
      "- Last name (2 keys)",
    );
  });

  test("a fully covered file has no note", () => {
    const columns = ["first_name", "last_name"];
    const { editorState } = editorFor(columns, nameTerms);
    expect(
      acceptorPartnerNote(columns, nameTerms, editorState),
    ).toBeUndefined();
  });
});

describe("acceptor verdict (re-shown, not re-derived)", () => {
  test("a file with no matching columns is blocked, and the announcement opens with the title shown", () => {
    const { editorState } = editorFor(["notes"], nameTerms);
    const verdict = acceptorVerdict(["notes"], nameTerms, editorState);
    expect(verdict.kind).toBe("blocked");
    expect(verdict.title).toBe("This file cannot match yet");
    expect(verdict.announcement).toBe(
      "This file cannot match yet. No agreed linkage key can be satisfied by your columns yet.",
    );
  });

  test("a partially-covered file shows N-of-M and is not fully satisfied", () => {
    const { editorState } = editorFor(["first_name", "notes"], nameTerms);
    const verdict = acceptorVerdict(
      ["first_name", "notes"],
      nameTerms,
      editorState,
    );
    expect(verdict.kind).toBe("partial");
    expect(verdict.title).toBe("1 of 2 keys can match");
    expect(verdict.announcement).toBe(
      "1 of 2 linkage keys can be satisfied by your columns.",
    );
    // The three display kinds show coverage; the launch decision is the
    // verdict's.
    expect(verdict.fullySatisfied).toBe(false);
  });

  test("a fully-covered file is all-clear", () => {
    const { editorState } = editorFor(["first_name", "last_name"], nameTerms);
    const verdict = acceptorVerdict(
      ["first_name", "last_name"],
      nameTerms,
      editorState,
    );
    expect(verdict.kind).toBe("allClear");
    expect(verdict.title).toBe("All 2 keys can match");
    expect(verdict.announcement).toBe(
      "All 2 linkage keys can be satisfied by your columns.",
    );
  });

  test("a blank column takes the place of an all-clear verdict, and of no other", () => {
    const blank = [{ name: "first_name", type: "first_name" as const }];
    const over = (columns: Array<string>) =>
      acceptorVerdict(
        columns,
        nameTerms,
        editorFor(columns, nameTerms).editorState,
      );
    const covered = over(["first_name", "last_name"]);
    expect(acceptorBlankColumnsVerdict(covered, [])).toBeUndefined();
    const stated = acceptorBlankColumnsVerdict(covered, blank);
    expect(stated?.title).toBe("A column used for matching is blank");
    expect(stated?.message).toContain("produces no first name in any row");
    expect(stated?.announcement).toBe(`Problem: ${stated?.message}`);
    expect(
      acceptorBlankColumnsVerdict(over(["first_name", "notes"]), blank),
    ).toBeUndefined();
  });

  test("a file that read as one column states the delimiter remedy", () => {
    // One column holding the whole header is what a file separated by something
    // other than the delimiter it was read by comes out as, and that delimiter is
    // a control on this screen -- unlike the adopted terms.
    const mashed = ["first_name\tlast_name"];
    const { editorState } = editorFor(mashed, nameTerms);
    const verdict = acceptorVerdict(mashed, nameTerms, editorState);
    expect(verdict.fullySatisfied).toBe(false);
    expect(verdict.delimiterRemedy).toBe(CSV_DELIMITER_SINGLE_COLUMN_REMEDY);
    // The tabs of its header are the characters taken out of that one name.
    for (const beside of [verdict, undefined])
      expect(acceptorSanitizedNotice([1], mashed, beside)).toBeUndefined();
  });

  test("the names the read changed are noticed beside any other verdict", () => {
    const columns = ["first_name", "last_name"];
    const { editorState } = editorFor(columns, nameTerms);
    const verdict = acceptorVerdict(columns, nameTerms, editorState);
    for (const beside of [verdict, undefined]) {
      expect(acceptorSanitizedNotice([2], columns, beside)?.message).toContain(
        "Column 2 in your CSV",
      );
      expect(acceptorSanitizedNotice([], columns, beside)).toBeUndefined();
    }
  });

  test("a shortfall over several columns states no delimiter remedy", () => {
    const columns = ["first_name", "notes"];
    const { editorState } = editorFor(columns, nameTerms);
    const verdict = acceptorVerdict(columns, nameTerms, editorState);
    expect(verdict.fullySatisfied).toBe(false);
    expect(verdict.delimiterRemedy).toBe("");
  });

  test("a self-defeating adopted rule shows all-clear on coverage yet is not satisfied", () => {
    const { editorState } = editorFor(["date_of_birth"], deadDobTerms);
    const verdict = acceptorVerdict(
      ["date_of_birth"],
      deadDobTerms,
      editorState,
    );
    // The columns are present, so the coverage reading passes and the dead rule is
    // reported separately as a count -- but the key can never match, so the run
    // decision does not follow the coverage reading.
    expect(verdict.kind).toBe("allClear");
    expect(verdict.deadKeyCount).toBe(1);
    expect(verdict.fullySatisfied).toBe(false);
  });
});

describe("acceptor quick-fix mapper", () => {
  test("appears only when a required field type is missing, one entry per unsatisfied type", () => {
    // Both name types missing -> two mapper entries.
    const blocked = editorFor(["alpha", "beta"], nameTerms);
    const types = acceptorUnsatisfiedFields(
      ["alpha", "beta"],
      nameTerms,
      blocked.editorState,
    );
    expect(types.map((t) => t.type).sort()).toEqual([
      "first_name",
      "last_name",
    ]);
    expect(types.map((t) => t.label).sort()).toEqual([
      "First name",
      "Last name",
    ]);
    expect(types.map((t) => t.description).sort()).toEqual([
      "No column is set to first name yet",
      "No column is set to last name yet",
    ]);
  });

  test("is empty once every required type is covered", () => {
    const { editorState } = editorFor(["first_name", "last_name"], nameTerms);
    expect(
      acceptorUnsatisfiedFields(
        ["first_name", "last_name"],
        nameTerms,
        editorState,
      ),
    ).toEqual([]);
  });

  test("a remap forces role linkage, so it flips the verdict -- a bare retype would not", () => {
    // Both columns infer to role: payload (unrecognized). setColumnTypeForMatching
    // must re-role the chosen column to linkage, not merely retype it.
    const columns = ["alpha", "beta"];
    const seed = acceptorInitialColumnsState(columns);
    // Sanity: a bare retype path is exactly what setColumnTypeForMatching guards
    // against; here we assert the matching helper produces a role: linkage column.
    const remapped = setColumnTypeForMatching(
      seed.metadata,
      "alpha",
      "first_name",
    );
    const alpha = remapped.find((c) => c.name === "alpha");
    expect(alpha?.role).toBe("linkage");
    expect(alpha?.type).toBe("first_name");

    // Driven through the model: after remapping alpha, first is satisfiable ->
    // partial; after remapping beta too, both -> all-clear.
    const afterAlpha = editorFor(columns, nameTerms, {
      metadata: remapped,
    });
    expect(
      acceptorVerdict(columns, nameTerms, afterAlpha.editorState).kind,
    ).toBe("partial");
    const bothRemapped = setColumnTypeForMatching(
      remapped,
      "beta",
      "last_name",
    );
    const afterBoth = editorFor(columns, nameTerms, {
      metadata: bothRemapped,
    });
    expect(
      acceptorVerdict(columns, nameTerms, afterBoth.editorState).kind,
    ).toBe("allClear");
  });
});

describe("a Common ID field in the partner's terms", () => {
  // The inviter named its field member_number; the acceptor's column is
  // program_id, which inference makes the record identifier.
  const commonIdTerms: LinkageTerms = {
    ...nameTerms,
    linkageFields: [
      { name: "lastName", type: "last_name" },
      { name: "member_number", type: "common_id" },
    ],
    linkageKeys: [
      {
        name: "id + last",
        elements: [{ field: "member_number" }, { field: "lastName" }],
      },
    ],
  };
  const columns = ["last_name", "program_id"];
  const fileRows: Array<CSVRow> = [
    { last_name: "Smith", program_id: "ab-12 34" },
  ];

  test("the mapper names the missing field until a column is bound to it", () => {
    const seed = acceptorInitialColumnsState(columns);
    const before = acceptorColumnsEditorState(seed, commonIdTerms, fileRows);
    expect(acceptorUnsatisfiedFields(columns, commonIdTerms, before)).toEqual([
      {
        type: "common_id",
        field: "member_number",
        label: 'Common ID "member_number"',
        description: "Choose the column in your file that holds this ID",
      },
    ]);
    expect(acceptorVerdict(columns, commonIdTerms, before).kind).toBe(
      "blocked",
    );
    const bound = acceptorColumnsEditorState(
      {
        ...seed,
        metadata: setColumnTypeForMatching(
          seed.metadata,
          "program_id",
          "common_id",
        ),
      },
      commonIdTerms,
      fileRows,
    );
    expect(acceptorVerdict(columns, commonIdTerms, bound).kind).toBe(
      "allClear",
    );
  });

  test("the bound column is cleaned as the inviter cleans the field", () => {
    const seed = acceptorInitialColumnsState(columns);
    const { standardization } = acceptorColumnsEditorState(
      {
        ...seed,
        metadata: setColumnTypeForMatching(
          seed.metadata,
          "program_id",
          "common_id",
        ),
      },
      deriveAcceptedLinkageTerms(commonIdTerms, "Acceptor"),
      fileRows,
    );
    const field = standardization.find((t) => t.output === "member_number");
    expect(field?.input).toBe("program_id");
    expect(runPipeline("ab-12 34", field?.steps ?? [])).toBe("AB1234");
  });
});

describe("several Common ID fields in the partner's terms", () => {
  const twoIdTerms: LinkageTerms = {
    ...nameTerms,
    linkageFields: [
      { name: "Medicaid number", type: "common_id" },
      { name: "case number", type: "common_id" },
    ],
    linkageKeys: [
      { name: "medicaid", elements: [{ field: "Medicaid number" }] },
      { name: "case", elements: [{ field: "case number" }] },
    ],
  };
  // The first two have the type by their names, the other by a choice.
  const columns = ["CIN", "Medicaid ID", "program_id"];
  const withIds = (ids: Array<string>, terms = twoIdTerms): LinkageTerms => ({
    ...terms,
    linkageFields: ids.map((name) => ({ name, type: "common_id" })),
    linkageKeys: ids.map((name) => ({ name, elements: [{ field: name }] })),
  });

  /** The state after choosing each field's column in the mapper. */
  function picked(
    picks: Array<[field: string, column: string]>,
    from = acceptorInitialColumnsState(columns),
  ): AcceptorColumnsState {
    const state = picks.reduce<AcceptorScreenState>(
      (before, [field, column]) =>
        acceptorScreenReducer(before, {
          type: "column-remapped",
          semanticType: "common_id",
          field,
          column,
        }),
      { ...ACCEPTOR_SCREEN_INITIAL, columnsState: from },
    );
    return state.columnsState!;
  }
  const editorOf = (state: AcceptorColumnsState, terms = twoIdTerms) =>
    acceptorColumnsEditorState(state, terms, rows(columns));
  const bindings = ({
    standardization,
  }: {
    standardization: Standardization;
  }) => standardization.map(({ output, input }) => [output, input]);
  const labels = (editor: ReturnType<typeof editorOf>, terms = twoIdTerms) =>
    acceptorUnsatisfiedFields(columns, terms, editor).map(({ label }) => label);

  test("no field takes a column until one is chosen, though the file has two of the type", () => {
    const editor = editorOf(picked([]));
    expect(bindings(editor)).toEqual([]);
    expect(labels(editor)).toEqual([
      'Common ID "Medicaid number"',
      'Common ID "case number"',
    ]);
    const verdict = acceptorVerdict(columns, twoIdTerms, editor);
    expect(verdict.kind).toBe("blocked");
    expect(
      acceptorLaunchBlockedReason(verdict, editor, twoIdTerms),
    ).toBeDefined();
  });

  test("each field reads the column chosen for it, whatever the file's order", () => {
    const first = editorOf(picked([["Medicaid number", "program_id"]]));
    expect(bindings(first)).toEqual([["Medicaid number", "program_id"]]);
    expect(labels(first)).toEqual(['Common ID "case number"']);

    const both = editorOf(
      picked([
        ["Medicaid number", "program_id"],
        ["case number", "CIN"],
      ]),
    );
    expect(bindings(both)).toEqual([
      ["Medicaid number", "program_id"],
      ["case number", "CIN"],
    ]);
    for (const { steps } of both.standardization)
      expect(runPipeline("ab-12 34", steps ?? [])).toBe("AB1234");
    expect(labels(both)).toEqual([]);
    expect(acceptorVerdict(columns, twoIdTerms, both).kind).toBe("allClear");
  });

  test("two fields read one column where the person chooses it for both", () => {
    const both = editorOf(
      picked([
        ["Medicaid number", "CIN"],
        ["case number", "CIN"],
      ]),
    );
    expect(bindings(both)).toEqual([
      ["Medicaid number", "CIN"],
      ["case number", "CIN"],
    ]);
  });

  test("one field is not given either of two columns of the type", () => {
    const terms = withIds(["Medicaid number"]);
    expect(labels(editorOf(picked([]), terms), terms)).toEqual([
      'Common ID "Medicaid number"',
    ]);
    expect(
      bindings(editorOf(picked([["Medicaid number", "Medicaid ID"]]), terms)),
    ).toEqual([["Medicaid number", "Medicaid ID"]]);
  });

  test("a choice does not come back after its column is retyped", () => {
    const invitation = {
      terms: { linkageTerms: twoIdTerms },
    } as AcceptableInvitation;
    const chosen = picked([["Medicaid number", "program_id"]]);
    const retyped = acceptorScreenReducer(
      {
        ...ACCEPTOR_SCREEN_INITIAL,
        decode: { status: "ready", invitation },
        columnsState: chosen,
      },
      {
        type: "metadata-changed",
        metadata: setColumnTypeForMatching(
          chosen.metadata,
          "program_id",
          "other",
        ),
      },
    ).columnsState;
    const editor = editorOf(picked([["case number", "program_id"]], retyped));

    expect(bindings(editor)).toEqual([["case number", "program_id"]]);
    expect(labels(editor)).toEqual(['Common ID "Medicaid number"']);
    expect(
      acceptorLaunchBlockedReason(
        acceptorVerdict(columns, twoIdTerms, editor),
        editor,
        twoIdTerms,
      ),
    ).toBeDefined();
  });

  test("a choice does not come back after its column is set to ignored", () => {
    const invitation = {
      terms: { linkageTerms: twoIdTerms },
    } as AcceptableInvitation;
    const chosen = picked([["Medicaid number", "program_id"]]);
    const ignored = acceptorScreenReducer(
      {
        ...ACCEPTOR_SCREEN_INITIAL,
        decode: { status: "ready", invitation },
        columnsState: chosen,
      },
      {
        type: "metadata-changed",
        metadata: setColumnDisclosure(chosen.metadata, "program_id", "ignored")
          .metadata,
      },
    ).columnsState;
    const editor = editorOf(picked([["case number", "program_id"]], ignored));

    expect(bindings(editor)).toEqual([["case number", "program_id"]]);
    expect(labels(editor)).toEqual(['Common ID "Medicaid number"']);
  });

  test("a column already sent stays sent once chosen", () => {
    const sent = setColumnDisclosure(
      acceptorInitialColumnsState(columns).metadata,
      "CIN",
      "match-sent",
    ).metadata;
    const { metadata } = picked([["case number", "CIN"]], {
      ...acceptorInitialColumnsState(columns),
      metadata: sent,
    });
    expect(acceptorDisclosedColumns(metadata)).toEqual(["CIN"]);
  });

  test("the partner's names are escaped in the mapper, and none closes its quotes", () => {
    const hostile = 'x", last name\u001b[2J\u202e';
    const terms = withIds([hostile, "case number"]);
    const [label] = labels(editorOf(picked([]), terms), terms);
    expect(label).toBe(
      `Common ID "${sanitizeForDisplay(hostile).replaceAll('"', '\\"')}"`,
    );
    expect(label).toMatch(/^[\x20-\x7e]*$/);
  });

  const entries = (state: AcceptorColumnsState, terms = twoIdTerms) =>
    acceptorMapperEntries(
      columns,
      terms,
      editorOf(state, terms),
      state.mapperPicks,
    ).map(({ field, column }) => [field, column]);
  const typeOf = (state: AcceptorColumnsState, column: string) =>
    state.metadata.find(({ name }) => name === column)?.type;

  test("a chosen field stays in the mapper, in the order of the terms", () => {
    const one = picked([["case number", "CIN"]]);
    expect(entries(one)).toEqual([
      ["Medicaid number", ""],
      ["case number", "CIN"],
    ]);
    expect(entries(picked([["Medicaid number", "program_id"]], one))).toEqual([
      ["Medicaid number", "program_id"],
      ["case number", "CIN"],
    ]);
  });

  test("a second choice for a field gives the first column back its marks", () => {
    const start = acceptorInitialColumnsState(columns);
    const again = picked([
      ["Medicaid number", "program_id"],
      ["Medicaid number", "CIN"],
    ]);
    expect(entries(again)).toEqual([
      ["Medicaid number", "CIN"],
      ["case number", ""],
    ]);
    const marksOf = (state: AcceptorColumnsState) =>
      state.metadata.find(({ name }) => name === "program_id");
    expect(marksOf(again)).toEqual(marksOf(start));
  });

  test("a column another field reads keeps its type when one field moves off it", () => {
    const moved = picked([
      ["Medicaid number", "program_id"],
      ["case number", "program_id"],
      ["Medicaid number", "CIN"],
    ]);
    expect(entries(moved)).toEqual([
      ["Medicaid number", "CIN"],
      ["case number", "program_id"],
    ]);
    expect(typeOf(moved, "program_id")).toBe("common_id");
    const both = picked([["case number", "Medicaid ID"]], moved);
    expect(typeOf(both, "program_id")).not.toBe("common_id");
  });

  describe("a choice changed after another control has changed the column", () => {
    const invitation = {
      terms: { linkageTerms: twoIdTerms },
    } as AcceptableInvitation;
    const after = (
      from: AcceptorColumnsState,
      ...actions: Array<AcceptorScreenAction>
    ) =>
      actions.reduce<AcceptorScreenState>(acceptorScreenReducer, {
        ...ACCEPTOR_SCREEN_INITIAL,
        decode: { status: "ready", invitation },
        columnsState: from,
      }).columnsState!;
    const pick = (field: string, column: string): AcceptorScreenAction => ({
      type: "column-remapped",
      semanticType: "common_id",
      field,
      column,
    });
    /** The grid's two menus for one column. */
    const used = (
      from: AcceptorColumnsState,
      column: string,
      choice: DisclosureChoice,
    ) =>
      after(from, {
        type: "metadata-changed",
        metadata: setColumnDisclosure(from.metadata, column, choice).metadata,
      });
    const typed = (
      from: AcceptorColumnsState,
      column: string,
      type: SemanticType,
    ) =>
      after(from, {
        type: "metadata-changed",
        metadata: setColumnType(from.metadata, column, type).metadata,
      });
    const marksOf = (state: AcceptorColumnsState, column: string) =>
      state.metadata.find(({ name }) => name === column);
    const start = acceptorInitialColumnsState(columns);
    const sentAtStart = used(start, "program_id", "payload");
    const chosen = after(sentAtStart, pick("Medicaid number", "program_id"));

    test("a sent column no one has changed since is sent again", () => {
      expect(acceptorDisclosedColumns(sentAtStart.metadata)).toEqual([
        "program_id",
      ]);
      expect(acceptorDisclosedColumns(chosen.metadata)).toEqual([]);
      const moved = after(chosen, pick("Medicaid number", "CIN"));
      expect(marksOf(moved, "program_id")).toEqual(
        marksOf(sentAtStart, "program_id"),
      );
    });

    test("a column set to ignored, and chosen again, is not sent again", () => {
      const moved = after(
        used(chosen, "program_id", "ignored"),
        pick("Medicaid number", "program_id"),
        pick("Medicaid number", "CIN"),
      );
      expect(acceptorDisclosedColumns(moved.metadata)).toEqual([]);
      expect(marksOf(moved, "program_id")?.role).toBe("ignored");
    });

    test("a column set sent and then not sent stays not sent", () => {
      const off = used(
        used(chosen, "program_id", "match-sent"),
        "program_id",
        "match",
      );
      expect(marksOf(off, "program_id")).toEqual(marksOf(chosen, "program_id"));
      const moved = after(off, pick("Medicaid number", "CIN"));
      expect(acceptorDisclosedColumns(moved.metadata)).toEqual([]);
    });

    test("a column set to match and send stays so", () => {
      const from = after(start, pick("Medicaid number", "program_id"));
      const moved = after(
        used(from, "program_id", "match-sent"),
        pick("Medicaid number", "CIN"),
      );
      expect(acceptorDisclosedColumns(moved.metadata)).toEqual(["program_id"]);
      expect(marksOf(moved, "program_id")).toMatchObject({
        type: "common_id",
        role: "linkage",
      });
    });

    test("a column given another type keeps it", () => {
      const moved = after(
        typed(chosen, "program_id", "last_name"),
        pick("Medicaid number", "CIN"),
      );
      expect(typeOf(moved, "program_id")).toBe("last_name");
    });

    test("a field bound to the column under Cleaning still reads it", () => {
      const moved = after(
        chosen,
        {
          type: "field-input-changed",
          output: "case number",
          column: "program_id",
        },
        pick("Medicaid number", "CIN"),
      );
      expect(bindings(editorOf(moved))).toEqual([
        ["Medicaid number", "CIN"],
        ["case number", "program_id"],
      ]);
      expect(acceptorDisclosedColumns(moved.metadata)).toEqual([]);
    });

    describe("a column that was the record identifier", () => {
      const identified = after(
        used(
          typed(start, "program_id", "identifier"),
          "program_id",
          "identifier-sent",
        ),
        pick("Medicaid number", "program_id"),
      );

      test("does not become a second one beside the one chosen since", () => {
        const replaced = typed(identified, "Medicaid ID", "identifier");
        expect(marksOf(replaced, "Medicaid ID")?.role).toBe("identifier");
        const moved = after(replaced, pick("Medicaid number", "CIN"));
        expect(hasMultipleIdentifiers(moved.metadata)).toBe(false);
        expect(marksOf(moved, "Medicaid ID")?.role).toBe("identifier");
        expect(marksOf(moved, "program_id")).toMatchObject({
          type: "identifier",
          role: "ignored",
          isPayload: false,
        });
      });

      test("is one again where the choice moves to the one chosen since", () => {
        const replaced = typed(identified, "Medicaid ID", "identifier");
        const moved = after(replaced, pick("Medicaid number", "Medicaid ID"));
        expect(hasMultipleIdentifiers(moved.metadata)).toBe(false);
        expect(marksOf(moved, "Medicaid ID")?.role).toBe("linkage");
        expect(marksOf(moved, "program_id")?.role).toBe("identifier");
      });
    });
  });

  describe("a chosen column another field takes, beside one of the type", () => {
    const file = ["CIN", "Medicaid ID", "colA"];
    const terms: LinkageTerms = {
      ...nameTerms,
      linkageFields: [
        { name: "Program ID", type: "common_id" },
        { name: "last_name", type: "last_name" },
      ],
      linkageKeys: [
        {
          name: "id + last",
          elements: [{ field: "Program ID" }, { field: "last_name" }],
        },
      ],
    };
    const conditionTerms: LinkageTerms = {
      ...terms,
      linkageKeys: [
        {
          name: "last, no id",
          elements: [{ field: "last_name" }],
          condition: { missingField: "Program ID" },
        },
      ],
    };
    const after = (
      actions: Array<AcceptorScreenAction>,
      linkageTerms = terms,
      from = acceptorInitialColumnsState(file),
    ) =>
      actions.reduce<AcceptorScreenState>(acceptorScreenReducer, {
        ...ACCEPTOR_SCREEN_INITIAL,
        decode: {
          status: "ready",
          invitation: { terms: { linkageTerms } } as AcceptableInvitation,
        },
        columnsState: from,
      }).columnsState!;
    const pickId = (column: string): AcceptorScreenAction => ({
      type: "column-remapped",
      semanticType: "common_id",
      field: "Program ID",
      column,
    });
    const pickLast = (column: string): AcceptorScreenAction => ({
      type: "column-remapped",
      semanticType: "last_name",
      column,
    });
    const retyped = (from: AcceptorColumnsState, linkageTerms = terms) =>
      after(
        [
          {
            type: "metadata-changed",
            metadata: setColumnType(from.metadata, "CIN", "last_name").metadata,
          },
        ],
        linkageTerms,
        from,
      );
    const shown = (state: AcceptorColumnsState, linkageTerms = terms) => {
      const editor = acceptorColumnsEditorState(
        state,
        linkageTerms,
        rows(file),
      );
      return {
        id: bindings(editor).find(([output]) => output === "Program ID")?.[1],
        mapper: acceptorMapperEntries(
          file,
          linkageTerms,
          editor,
          state.mapperPicks,
        ).find(({ field }) => field === "Program ID")?.column,
        held:
          acceptorLaunchBlockedReason(
            acceptorVerdict(file, linkageTerms, editor),
            editor,
            linkageTerms,
          ) !== undefined,
        note: acceptorPartnerNote(file, linkageTerms, editor),
      };
    };
    const missing = { id: undefined, mapper: "", held: true, note: undefined };
    const chosenAgain = {
      id: "Medicaid ID",
      mapper: "Medicaid ID",
      held: false,
      note: undefined,
    };

    test("the field is missing until it is chosen again, where the mapper took it", () => {
      const taken = after([pickId("CIN"), pickLast("colA"), pickLast("CIN")]);
      expect(shown(taken)).toEqual(missing);
      expect(shown(after([pickId("Medicaid ID")], terms, taken))).toEqual(
        chosenAgain,
      );
    });

    test("the same where the grid gives the column another type", () => {
      const taken = retyped(after([pickId("CIN")]));
      expect(shown(taken)).toEqual(missing);
      expect(shown(after([pickId("Medicaid ID")], terms, taken))).toEqual(
        chosenAgain,
      );
    });

    test("the same where only a key's condition reads the field", () => {
      const taken = retyped(
        after([pickId("CIN")], conditionTerms),
        conditionTerms,
      );
      expect(shown(taken, conditionTerms)).toEqual(missing);
    });

    test("a field never chosen for still takes the one column of its type", () => {
      expect(shown(retyped(after([])))).toEqual({
        ...chosenAgain,
        mapper: undefined,
      });
    });
  });

  test("a type's one entry is changed the same way, and a file that had it has none", () => {
    const own = ["fname", "surname", "alias"];
    const choose = (from: AcceptorColumnsState, column: string) =>
      acceptorScreenReducer(
        {
          ...ACCEPTOR_SCREEN_INITIAL,
          decode: {
            status: "ready",
            invitation: {
              terms: { linkageTerms: nameTerms },
            } as AcceptableInvitation,
          },
          columnsState: from,
        },
        { type: "column-remapped", semanticType: "last_name", column },
      ).columnsState;
    const shown = (state: AcceptorColumnsState) =>
      acceptorMapperEntries(
        own,
        nameTerms,
        acceptorColumnsEditorState(state, nameTerms, rows(own)),
        state.mapperPicks,
      )
        .filter(({ type }) => type === "last_name")
        .map(({ column }) => column);
    const start = {
      ...acceptorInitialColumnsState(own),
      metadata: own.map((name) => ({
        name,
        type: "other" as const,
        role: "ignored" as const,
        isPayload: false,
      })),
    };
    expect(shown(start)).toEqual([""]);
    const wrong = choose(start, "alias");
    expect(shown(wrong)).toEqual(["alias"]);
    const right = choose(wrong, "surname");
    expect(shown(right)).toEqual(["surname"]);
    expect(typeOf(right, "alias")).toBe("other");

    const supplied = {
      ...start,
      metadata: setColumnTypeForMatching(
        start.metadata,
        "surname",
        "last_name",
      ),
    };
    expect(shown(supplied)).toEqual([]);
  });

  test("a choice still to make is not reported to the partner as a missing field", () => {
    expect(
      acceptorPartnerNote(columns, twoIdTerms, editorOf(picked([]))),
    ).toBeUndefined();
    const withName: LinkageTerms = {
      ...twoIdTerms,
      linkageFields: [...twoIdTerms.linkageFields, nameTerms.linkageFields[1]],
      linkageKeys: [...twoIdTerms.linkageKeys, nameTerms.linkageKeys[1]],
    };
    const note = acceptorPartnerNote(
      columns,
      withName,
      editorOf(picked([]), withName),
    );
    expect(note).toContain("Field types my file does not have: Last name.");
  });
});

describe("acceptor launch gates", () => {
  // The gate IS the reason: `undefined` is the only enabled state, so a test that
  // pins the sentence pins the gate too, and a state that closes the gate without a
  // sentence -- the disabled button a screen-reader operator is told nothing about --
  // cannot be written.
  test("an unsatisfiable file disables launch (satisfiableKeyCount === 0) and says which columns to set", () => {
    const { editorState } = editorFor(["notes"], nameTerms);
    const verdict = acceptorVerdict(["notes"], nameTerms, editorState);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, nameTerms),
    ).toEqual({
      line: "Set your columns to the missing field types above before you can start.",
      kind: "waiting",
    });
  });

  test("a satisfiable file enables launch", () => {
    const { editorState } = editorFor(["first_name", "last_name"], nameTerms);
    const verdict = acceptorVerdict(
      ["first_name", "last_name"],
      nameTerms,
      editorState,
    );
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, nameTerms),
    ).toBeUndefined();
  });

  test("partial coverage disables launch and offers both remedies", () => {
    // An exchange runs every key both parties agreed on, so covering some of them
    // is refused at the run boundary -- and therefore here, where the operator can
    // still remap a column or go back to the partner.
    const { editorState } = editorFor(["first_name", "notes"], nameTerms);
    const verdict = acceptorVerdict(
      ["first_name", "notes"],
      nameTerms,
      editorState,
    );
    expect(verdict.kind).toBe("partial");
    expect(verdict.fullySatisfied).toBe(false);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, nameTerms),
    ).toEqual({
      line:
        "Cover the remaining agreed linkage keys above before you can start, " +
        "or agree on terms with your partner over the keys both files can supply.",
      kind: "waiting",
    });
  });

  test("a dead key disables launch and sends the operator to the partner", () => {
    // Every element field resolves, so coverage shows all-clear -- but the agreed
    // terms declare cleaning that drops every record, which no edit on this screen
    // clears. The sentence names the one remedy that exists.
    const columns = ["date_of_birth"];
    const { editorState } = editorFor(columns, deadDobTerms);
    const verdict = acceptorVerdict(columns, deadDobTerms, editorState);
    expect(verdict.kind).toBe("allClear");
    expect(verdict.deadKeyCount).toBe(1);
    expect(verdict.fullySatisfied).toBe(false);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, deadDobTerms),
    ).toEqual({
      line:
        "Ask your partner for a corrected invitation before you can start: " +
        "a linkage key's rule drops every record.",
      kind: "refused",
    });
  });

  test("several dead keys give their count beside the disabled launch", () => {
    const twoDeadKeys: LinkageTerms = {
      ...deadDobTerms,
      linkageKeys: [
        deadDobTerms.linkageKeys[0],
        { ...deadDobTerms.linkageKeys[0], name: "d2" },
      ],
    };
    const columns = ["date_of_birth"];
    const { editorState } = editorFor(columns, twoDeadKeys);
    const verdict = acceptorVerdict(columns, twoDeadKeys, editorState);
    expect(verdict.deadKeyCount).toBe(2);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, twoDeadKeys),
    ).toEqual({
      line:
        "Ask your partner for a corrected invitation before you can start: " +
        "2 linkage keys have a rule that drops every record.",
      kind: "refused",
    });
  });

  test("the dead-key notice says the exchange cannot start and names the partner's remedy", () => {
    expect(deadKeyNotice(1)).toEqual({
      title: "A linkage key's rule drops every record",
      message:
        "This key's cleaning rule drops every record, so the exchange cannot " +
        "start. Ask your partner for a corrected invitation.",
    });
    expect(deadKeyNotice(2)).toEqual({
      title: "2 linkage keys have a rule that drops every record",
      message:
        "These keys' cleaning rules drop every record, so the exchange cannot " +
        "start. Ask your partner for a corrected invitation.",
    });
  });

  test("two identifier columns disable launch even when the keys are satisfiable, naming the identifier rule", () => {
    const columns = ["id", "identifier", "first_name", "last_name"];
    const { editorState } = editorFor(columns, nameTerms, {
      metadata: seedWithSecondIdentifier(columns),
    });
    // The keys are covered, but the metadata has two identifiers.
    const verdict = acceptorVerdict(columns, nameTerms, editorState);
    expect(verdict.kind).toBe("allClear");
    expect(acceptorHasIdentifierConflict(editorState.metadata)).toBe(true);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, nameTerms),
    ).toEqual({
      line: "Choose a single record identifier column above before you can start.",
      kind: "refused",
    });
  });

  test("a mid-edit cleaning step disables launch (standardization invalid) and points at the steps", () => {
    // A date_of_birth field whose recommended parse_date step is cleared mid-edit:
    // the override layer has an invalid step, so the gate must close.
    const dobTerms: LinkageTerms = {
      ...nameTerms,
      linkageFields: [{ name: "dob", type: "date_of_birth" }],
      linkageKeys: [{ name: "d", elements: [{ field: "dob" }] }],
    };
    const columns = ["date_of_birth"];
    const seed = acceptorInitialColumnsState(columns);
    const base = acceptorColumnsEditorState(seed, dobTerms, rows(columns));
    const dobTransform = base.standardization[0];
    // Author an invalid parse_date (empty inputFormat) against the same input.
    const invalidSteps = [
      { function: "parse_date", params: { inputFormat: "" } },
    ];
    const withInvalid = editorFor(columns, dobTerms, {
      stepOverrides: new Map([
        [
          dobTransform.output,
          { input: dobTransform.input, steps: invalidSteps },
        ],
      ]),
    });
    const verdict = acceptorVerdict(columns, dobTerms, withInvalid.editorState);
    expect(
      acceptorLaunchBlockedReason(verdict, withInvalid.editorState, dobTerms),
    ).toEqual({
      line: "Finish, fix, or remove the highlighted cleaning steps above before you can start.",
      kind: "refused",
    });
  });

  // The step's own gates, which the model cannot derive: an SFTP accept with no
  // connection authored, a file-handling combination the library refuses, and a
  // connection-tuning value the run would refuse.
  const satisfiableColumns = ["first_name", "last_name"];
  const satisfiable = editorFor(satisfiableColumns, nameTerms);
  const satisfiableVerdict = acceptorVerdict(
    satisfiableColumns,
    nameTerms,
    satisfiable.editorState,
  );

  test("a device reporting offline disables launch and names the shared reason", () => {
    const blocks = {
      deduplicatePairRefused: false,
      deduplicateChangedAfterConsent: false,
      connectionBlocked: false,
      exchangeFilesProblems: [],
      connectionTuningProblems: [],
      runDiagnosticsProblems: [],
      receiptsProblems: [],
    };
    expect(
      acceptorLaunchBlockedReason(
        satisfiableVerdict,
        satisfiable.editorState,
        nameTerms,
        { ...blocks, offline: true },
      ),
    ).toEqual({ line: OFFLINE_EXCHANGE_REASON, kind: "waiting" });
    // Only the offline direction gates: a device reporting a connection is not
    // treated as a promise that the partner is reachable, so it blocks nothing.
    expect(
      acceptorLaunchBlockedReason(
        satisfiableVerdict,
        satisfiable.editorState,
        nameTerms,
        { ...blocks, offline: false },
      ),
    ).toBeUndefined();
  });

  test("a refused duplicate-matching pair disables launch from a later step", () => {
    // The review step disables its own Continue on the pair, but the browser can
    // restore a later step straight from history: a Forward past that button
    // would otherwise reach the launch with the refused value still set. The
    // remedy is back on the terms, so the sentence sends the operator there.
    const blocks = {
      offline: false,
      deduplicateChangedAfterConsent: false,
      connectionBlocked: false,
      exchangeFilesProblems: [],
      connectionTuningProblems: [],
      runDiagnosticsProblems: [],
      receiptsProblems: [],
    };
    expect(
      acceptorLaunchBlockedReason(
        satisfiableVerdict,
        satisfiable.editorState,
        nameTerms,
        { ...blocks, deduplicatePairRefused: true },
      ),
    ).toEqual({
      line:
        "Go back to the terms and resolve the duplicate-matching settings " +
        "before you can start.",
      kind: "refused",
    });
    expect(
      acceptorLaunchBlockedReason(
        satisfiableVerdict,
        satisfiable.editorState,
        nameTerms,
        { ...blocks, deduplicatePairRefused: false },
      ),
    ).toBeUndefined();
  });

  test("a duplicate-matching value moved since consent disables launch", () => {
    // The run presents the value the consent gate committed, so the two must
    // agree before it starts: launching would run a value the terms step no
    // longer shows, and the control alone changes nothing the operator
    // consented to.
    const blocks = {
      offline: false,
      deduplicatePairRefused: false,
      connectionBlocked: false,
      exchangeFilesProblems: [],
      connectionTuningProblems: [],
      runDiagnosticsProblems: [],
      receiptsProblems: [],
    };
    expect(
      acceptorLaunchBlockedReason(
        satisfiableVerdict,
        satisfiable.editorState,
        nameTerms,
        { ...blocks, deduplicateChangedAfterConsent: true },
      ),
    ).toEqual({
      line:
        "This exchange runs with the duplicate-matching setting you accepted, " +
        "which is not the one now on the terms step. Accept again to apply " +
        "the change, or set the control back.",
      kind: "waiting",
    });
    // The refused pair speaks first: its own control clears both.
    expect(
      acceptorLaunchBlockedReason(
        satisfiableVerdict,
        satisfiable.editorState,
        nameTerms,
        {
          ...blocks,
          deduplicatePairRefused: true,
          deduplicateChangedAfterConsent: true,
        },
      ),
    ).toEqual({
      line:
        "Go back to the terms and resolve the duplicate-matching settings " +
        "before you can start.",
      kind: "refused",
    });
  });

  test("offline speaks ahead of the screen's own problems, which no edit here can outrun", () => {
    // A file that can match nothing is a fix the operator makes on this screen;
    // no network is not, so it is the sentence they meet first rather than the
    // one waiting after every column is set.
    const columns = ["id", "identifier", "notes"];
    const { editorState } = editorFor(columns, nameTerms);
    const verdict = acceptorVerdict(columns, nameTerms, editorState);
    expect(verdict.satisfiableKeyCount).toBe(0);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, nameTerms, {
        offline: true,
        deduplicatePairRefused: false,
        deduplicateChangedAfterConsent: false,
        connectionBlocked: false,
        exchangeFilesProblems: [],
        connectionTuningProblems: [],
        runDiagnosticsProblems: [],
        receiptsProblems: [],
      }),
    ).toEqual({ line: OFFLINE_EXCHANGE_REASON, kind: "waiting" });
  });

  test("an unauthored transport connection disables launch and names the connection card", () => {
    expect(
      acceptorLaunchBlockedReason(
        satisfiableVerdict,
        satisfiable.editorState,
        nameTerms,
        {
          offline: false,
          deduplicatePairRefused: false,
          deduplicateChangedAfterConsent: false,
          connectionBlocked: true,
          exchangeFilesProblems: [],
          connectionTuningProblems: [],
          runDiagnosticsProblems: [],
          receiptsProblems: [],
        },
      ),
    ).toEqual({
      line: "Set up the SFTP connection above before you can start.",
      kind: "waiting",
    });
  });

  test("a held connection names the field its card still needs", () => {
    const held = {
      line: "Correct the server fingerprint above to start the exchange.",
      kind: "refused" as const,
    };
    expect(
      acceptorLaunchBlockedReason(
        satisfiableVerdict,
        satisfiable.editorState,
        nameTerms,
        {
          offline: false,
          deduplicatePairRefused: false,
          deduplicateChangedAfterConsent: false,
          connectionBlocked: true,
          connectionHeld: held,
          exchangeFilesProblems: [],
          connectionTuningProblems: [],
          runDiagnosticsProblems: [],
          receiptsProblems: [],
        },
      ),
    ).toEqual(held);
  });

  test("a refused file-handling combination disables launch and names those settings", () => {
    expect(
      acceptorLaunchBlockedReason(
        satisfiableVerdict,
        satisfiable.editorState,
        nameTerms,
        {
          offline: false,
          deduplicatePairRefused: false,
          deduplicateChangedAfterConsent: false,
          connectionBlocked: false,
          exchangeFilesProblems: ["Say why."],
          connectionTuningProblems: [],
          runDiagnosticsProblems: [],
          receiptsProblems: [],
        },
      ),
    ).toEqual({
      line: "Resolve the file-handling settings above before you can start. The problem: Say why.",
      kind: "refused",
    });
  });

  test("a refused connection-tuning value names that card rather than the file-handling one", () => {
    // Both cards sit in the one section below the columns, so a shared flag would
    // send the operator to the wrong one -- and each is a collapsed disclosure
    // whose own problem notice is invisible until it is opened. Driven through
    // both cards' models exactly as the screen drives them, rather than by setting
    // the flags by hand.
    const stepBlocks = {
      offline: false,
      deduplicatePairRefused: false,
      deduplicateChangedAfterConsent: false,
      connectionBlocked: false,
      exchangeFilesProblems: exchangeFilesProblems(EXCHANGE_FILES_DEFAULT),
      connectionTuningProblems: connectionTuningProblems({
        ...CONNECTION_TUNING_DEFAULT,
        peerTimeout: { magnitude: "soon", unit: "m" },
      }),
      runDiagnosticsProblems: [],
      receiptsProblems: [],
    };
    expect(stepBlocks.exchangeFilesProblems).toEqual([]);
    const [problem] = stepBlocks.connectionTuningProblems;
    expect(
      acceptorLaunchBlockedReason(
        satisfiableVerdict,
        satisfiable.editorState,
        nameTerms,
        stepBlocks,
      ),
    ).toEqual({
      line: `Resolve the connection-tuning settings above before you can start. The problem: ${problem}`,
      kind: "refused",
    });
  });

  test("a diverging signing identity holds the launch in its own words", () => {
    // The one gate whose sentence IS the statement rather than a pointer at a
    // control: both of its remedies are off this screen -- the name committed at
    // the consent gate, and a re-key at the command line -- so the blocked-launch
    // line is where the operator reads the whole thing. Composed by the receipts
    // model the card drives, not written by hand here.
    const statement = signingIdentityDivergence(
      receiptsWithResolvedIdentity(
        { ...RECEIPTS_DEFAULT, mode: "certificate" },
        "B".repeat(42) + "A",
        "County Registrar",
      ),
      "Agency A",
    );
    expect(statement).toBeDefined();
    expect(
      acceptorLaunchBlockedReason(
        satisfiableVerdict,
        satisfiable.editorState,
        nameTerms,
        {
          offline: false,
          deduplicatePairRefused: false,
          deduplicateChangedAfterConsent: false,
          connectionBlocked: false,
          exchangeFilesProblems: [],
          connectionTuningProblems: [],
          runDiagnosticsProblems: [],
          receiptsProblems: [],
          ...(statement !== undefined
            ? { signingIdentityDivergence: statement }
            : {}),
        },
      ),
    ).toEqual({ line: statement, kind: "refused" });
  });

  const noStepBlocks = {
    offline: false,
    deduplicatePairRefused: false,
    deduplicateChangedAfterConsent: false,
    connectionBlocked: false,
    exchangeFilesProblems: [],
    connectionTuningProblems: [],
    runDiagnosticsProblems: [],
    receiptsProblems: [],
  };
  const noInviterGates = {
    runWithheld: undefined,
    configurationBusy: undefined,
    transportUnavailable: undefined,
    offlineBlocked: false,
    connectionIncomplete: false,
    hostedSftpHeld: undefined,
    coordinationServerHeld: undefined,
    connectionSettingsBlocked: false,
    allowedRelaysBlocked: false,
    splitDirectoryProblem: undefined,
    exchangeFilesProblems: [],
    connectionTuningProblems: [],
    runDiagnosticsProblems: [],
    receiptsProblems: [],
    otherSettingsBlocked: false,
    openedRelayBlocked: false,
    signingIdentityDivergence: undefined,
    problemCount: 0,
  };
  const oneCard = (
    card:
      | "exchangeFilesProblems"
      | "connectionTuningProblems"
      | "runDiagnosticsProblems"
      | "receiptsProblems",
    ...problems: Array<string>
  ) => ({ step: { [card]: problems }, invite: { [card]: problems } });
  const signing = (problem: string) => ({
    step: { signingIdentityDivergence: problem },
    invite: { signingIdentityDivergence: problem },
  });

  test.each([
    [
      "no network",
      { step: { offline: true }, invite: { offlineBlocked: true } },
      "waiting",
    ],
    [
      "no connection",
      {
        step: { connectionBlocked: true },
        invite: { connectionIncomplete: true },
      },
      "waiting",
    ],
    [
      "a refused file-handling choice",
      oneCard("exchangeFilesProblems", "Say why."),
      "refused",
    ],
    [
      "a refused connection-tuning value",
      oneCard("connectionTuningProblems", "Say why."),
      "refused",
    ],
    [
      "an unconfirmed sweep",
      oneCard("runDiagnosticsProblems", SWEEP_UNCONFIRMED_PROBLEM),
      "waiting",
    ],
    [
      "no signing identity yet",
      oneCard("receiptsProblems", IDENTITY_MISSING_PROBLEM),
      "waiting",
    ],
    [
      "no name yet",
      oneCard("receiptsProblems", UNNAMED_PARTY_PROBLEM),
      "waiting",
    ],
    [
      "a step not taken beside a refused value",
      oneCard("receiptsProblems", IDENTITY_MISSING_PROBLEM, "Say why."),
      "refused",
    ],
    ["a signing key being made", signing(MAKING_SIGNING_KEY), "waiting"],
    [
      "signed receipts not set",
      signing(NO_SIGNING_IDENTITY_PROBLEM),
      "waiting",
    ],
    ["a diverging signing name", signing("Say why."), "refused"],
  ] as const)(
    "%s holds the launch in the kind the inviting party's create has",
    (_, { step, invite }, kind) => {
      expect(
        acceptorLaunchBlockedReason(
          satisfiableVerdict,
          satisfiable.editorState,
          nameTerms,
          { ...noStepBlocks, ...step },
        )?.kind,
      ).toBe(kind);
      expect(
        inviterCreateStatus({ ...noInviterGates, ...invite }),
      ).toMatchObject({ ready: false, kind });
    },
  );

  test("omitting the step's own gates is the same as none of them being set", () => {
    // The default the model tests read, stated once so it is a decision rather than
    // an accident of the signature.
    expect(
      acceptorLaunchBlockedReason(
        satisfiableVerdict,
        satisfiable.editorState,
        nameTerms,
      ),
    ).toEqual(
      acceptorLaunchBlockedReason(
        satisfiableVerdict,
        satisfiable.editorState,
        nameTerms,
        {
          offline: false,
          deduplicatePairRefused: false,
          deduplicateChangedAfterConsent: false,
          connectionBlocked: false,
          exchangeFilesProblems: [],
          connectionTuningProblems: [],
          runDiagnosticsProblems: [],
          receiptsProblems: [],
        },
      ),
    );
  });

  test("with several gates closed the sentence names the topmost surface on the screen", () => {
    // A file that can match nothing AND has two identifiers AND has no
    // connection authored: the operator is sent to the verdict at the top of the
    // step, not to a gate further down that a fix up there may clear anyway.
    const columns = ["id", "identifier", "notes"];
    const { editorState } = editorFor(columns, nameTerms, {
      metadata: seedWithSecondIdentifier(columns),
    });
    const verdict = acceptorVerdict(columns, nameTerms, editorState);
    expect(verdict.satisfiableKeyCount).toBe(0);
    expect(acceptorHasIdentifierConflict(editorState.metadata)).toBe(true);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, nameTerms, {
        offline: false,
        deduplicatePairRefused: false,
        deduplicateChangedAfterConsent: false,
        connectionBlocked: true,
        exchangeFilesProblems: ["Say why."],
        connectionTuningProblems: ["Say why."],
        runDiagnosticsProblems: [],
        receiptsProblems: [],
      }),
    ).toEqual({
      line: "Set your columns to the missing field types above before you can start.",
      kind: "waiting",
    });
  });
});

describe("a marked column whose name is too long to include", () => {
  // The gap this closes: the marks name the acceptor's own header, which no
  // schema bounds, so an oversized name is markable
  // here and refused only by the partner's parse of the payload frame -- after the
  // frame is sent.
  const atCeiling = "a".repeat(MAX_NAME_LENGTH);
  const pastCeiling = atCeiling + "a";
  // One code POINT, two UTF-16 code units: MAX_NAME_LENGTH of them is under the
  // ceiling on the count ColumnName's display cut uses and over it on the count
  // every such bound uses.
  const astralPastCeiling = "\u{1D54F}".repeat(MAX_NAME_LENGTH);

  /** The columns step for a file covering both keys plus one column of the given
   * name, marked to send. */
  function stepFor(name: string) {
    const columns = ["first_name", "last_name", name];
    const { editorState } = editorFor(columns, nameTerms, {
      metadata: seededWithSent(columns, [name]),
    });
    return {
      editorState,
      verdict: acceptorVerdict(columns, nameTerms, editorState),
    };
  }

  test("a name at the ceiling is valid and does not block launch", () => {
    const { editorState, verdict } = stepFor(atCeiling);
    expect(acceptorDisclosedColumns(editorState.metadata)).toEqual([atCeiling]);
    expect(
      acceptorOverlongDisclosedColumns(nameTerms, editorState.metadata),
    ).toEqual([]);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, nameTerms),
    ).toBeUndefined();
  });

  test("one code unit past the ceiling blocks launch, naming the notice above", () => {
    const { editorState, verdict } = stepFor(pastCeiling);
    expect(
      acceptorOverlongDisclosedColumns(nameTerms, editorState.metadata),
    ).toEqual([3]);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, nameTerms),
    ).toEqual({
      line: "Resolve the column name that is too long to send above before you can start.",
      kind: "refused",
    });
  });

  test("the bound counts UTF-16 code units, not the code points the display cut counts", () => {
    expect([...astralPastCeiling].length).toBe(MAX_NAME_LENGTH);
    expect(astralPastCeiling.length).toBe(MAX_NAME_LENGTH * 2);
    const { editorState, verdict } = stepFor(astralPastCeiling);
    expect(
      acceptorOverlongDisclosedColumns(nameTerms, editorState.metadata),
    ).toEqual([3]);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, nameTerms),
    ).toBeDefined();
  });

  test("unmarking the column clears the block -- the file itself is not refused", () => {
    // An oversized name is fully usable for matching and ignoring: the bound is on
    // what is DISCLOSED, so it clears on this screen without another file.
    const { editorState, verdict } = stepFor(pastCeiling);
    const unmarked = {
      ...editorState,
      metadata: setColumnDisclosure(
        editorState.metadata,
        pastCeiling,
        "ignored",
      ).metadata,
    };
    expect(acceptorDisclosedColumns(unmarked.metadata)).toEqual([]);
    expect(
      acceptorOverlongDisclosedColumns(nameTerms, unmarked.metadata),
    ).toEqual([]);
    expect(
      acceptorLaunchBlockedReason(verdict, unmarked, nameTerms),
    ).toBeUndefined();
  });

  test("several offending columns pluralize the sentence", () => {
    const columns = ["first_name", "last_name", pastCeiling, pastCeiling + "b"];
    const { editorState } = editorFor(columns, nameTerms, {
      metadata: seededWithSent(columns, [pastCeiling, pastCeiling + "b"]),
    });
    const verdict = acceptorVerdict(columns, nameTerms, editorState);
    expect(
      acceptorOverlongDisclosedColumns(nameTerms, editorState.metadata),
    ).toEqual([3, 4]);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, nameTerms),
    ).toEqual({
      line: "Resolve the column names that are too long to send above before you can start.",
      kind: "refused",
    });
  });

  test("says nothing when the inviting party is entitled to no result", () => {
    // Nothing is transmitted to a party that receives no result, so no name is
    // disclosed and the run does not refuse this pair -- and the panel beside the
    // grid already states that no column leaves whatever these marks say.
    const noResultTerms: LinkageTerms = {
      ...nameTerms,
      output: { expectsOutput: false, shareWithPartner: true },
    };
    const columns = ["first_name", "last_name", pastCeiling];
    const { editorState } = editorFor(columns, noResultTerms, {
      metadata: seededWithSent(columns, [pastCeiling]),
    });
    const verdict = acceptorVerdict(columns, noResultTerms, editorState);
    expect(acceptorDisclosedColumns(editorState.metadata)).toEqual([
      pastCeiling,
    ]);
    expect(
      acceptorOverlongDisclosedColumns(noResultTerms, editorState.metadata),
    ).toEqual([]);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, noResultTerms),
    ).toBeUndefined();
  });

  test("the gate refuses exactly what the library's prepare-time refusal does", () => {
    // Driven through the library's own function rather than a second model of
    // it: the screen and the run must not disagree about which names are valid.
    // The acceptor's own output is the invitation's mirrored onto it, which is
    // what the derivation reads.
    const accepted = deriveAcceptedLinkageTerms(nameTerms, "Sam Alvarez");
    for (const name of [atCeiling, pastCeiling, astralPastCeiling]) {
      const { editorState } = stepFor(name);
      let libraryRefused = false;
      try {
        assertDisclosedNamesCarriable(editorState.metadata, accepted.output);
      } catch {
        libraryRefused = true;
      }
      expect(
        acceptorOverlongDisclosedColumns(nameTerms, editorState.metadata)
          .length > 0,
      ).toBe(libraryRefused);
    }
  });
});

describe("the invitation's declared payload set against the marks", () => {
  // A file covering both keys plus one unrecognized column marked to send -- so
  // the file discloses exactly one column and every other gate is clear.
  // `record_id` infers to the identifier role (unsent, unmatched), so marking it
  // adds a disclosure without costing a key -- which lets an open launch be
  // pinned beside each conflict without the linkage clause firing.
  const columns = ["first_name", "last_name", "notes", "record_id"];

  /** Every invitation shape this describe drives, named once. The equivalence
   * test below reads this table rather than a copy of it, so a shape added here
   * is checked against the library's own enforcement without a second edit. */
  const shapes = {
    acceptsNothingAndTakesTheResult: { payload: { receive: [] } },
    acceptsNothingAndTakesNoResult: {
      output: { expectsOutput: false, shareWithPartner: true },
      payload: { receive: [] },
    },
    declaresNoPayloadAtAll: {},
    declaresOnlyWhatItSends: { payload: { send: [{ name: "risk_score" }] } },
    acceptsTheDisclosedColumn: { payload: { receive: [{ name: "notes" }] } },
    acceptsOnlyAColumnNotDisclosed: {
      payload: { receive: [{ name: "risk_score" }] },
    },
    acceptsTheDisclosedColumnAndOneTheFileLacks: {
      payload: { receive: [{ name: "notes" }, { name: "risk_score" }] },
    },
    acceptsTheDisclosedColumnAndOneMarkedForMatching: {
      payload: { receive: [{ name: "notes" }, { name: "first_name" }] },
    },
  } satisfies Record<string, Partial<LinkageTerms>>;

  /** The invitation's own perspective, which the columns step holds, with the
   * named shape's payload declaration and output entitlement. Taking a name rather
   * than a literal keeps {@link shapes} the only place a shape is written. */
  function invitation(shape: keyof typeof shapes): LinkageTerms {
    return { ...nameTerms, ...shapes[shape] };
  }

  const notesSent = seededWithSent(columns, ["notes"]);

  /** The mark states every shape is driven in. The base marks disclose one
   * column, so a declaration can only omit that one or name others; the second
   * state discloses two, which is what makes a NON-EMPTY declaration able to omit
   * one while naming another -- the under-declared direction the empty declaration
   * cannot produce on this file. */
  const markStates = {
    onlyNotesSent: notesSent,
    firstNameAlsoSent: setColumnDisclosure(notesSent, "first_name", "payload")
      .metadata,
    recordIdAlsoSent: setColumnDisclosure(notesSent, "record_id", "payload")
      .metadata,
  } satisfies Record<string, Metadata>;

  /** Whether the exchange's own comparison finds the marks differ from the declaration,
   * driven through the real functions rather than a second model of them: the
   * invitation mirrored onto this party by {@link deriveAcceptedLinkageTerms},
   * checked by {@link assertPayloadSendDisclosed}. */
  function libraryFindsDifference(
    terms: LinkageTerms,
    metadata: Metadata,
  ): boolean {
    const accepted = deriveAcceptedLinkageTerms(terms, "Sam Alvarez");
    try {
      assertPayloadSendDisclosed(accepted.payload, metadata, accepted.output);
      return false;
    } catch {
      return true;
    }
  }

  test("names the disclosed columns without holding the launch when the invitation accepts none and the inviting party receives the result", () => {
    // The library offers an empty declaration's difference as a terms change,
    // as it does any other, so the notice informs and the launch stays open.
    const terms = invitation("acceptsNothingAndTakesTheResult");
    const { editorState } = editorFor(columns, terms, { metadata: notesSent });
    expect(acceptorDisclosedColumns(editorState.metadata)).toEqual(["notes"]);
    const conflict = acceptorPayloadDeclarationConflict(
      terms,
      editorState.metadata,
    );
    expect(conflict?.sentButNotDeclared).toEqual(["notes"]);
    expect(conflict?.declaredButNotSent).toEqual([]);
    expect(conflict?.title).toBe(
      "Your partner's invitation lists no columns to receive",
    );
    const verdict = acceptorVerdict(columns, terms, editorState);
    expect(verdict.kind).toBe("allClear");
    expect(acceptorHasIdentifierConflict(editorState.metadata)).toBe(false);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, terms),
    ).toBeUndefined();
  });

  test("says nothing when the inviting party is entitled to no result", () => {
    // Nothing is transmitted to a party that receives no result, so there is no
    // difference to state -- and the panel beside the grid already states that no
    // column leaves whatever these marks say.
    const terms = invitation("acceptsNothingAndTakesNoResult");
    const { editorState } = editorFor(columns, terms, { metadata: notesSent });
    expect(acceptorDisclosedColumns(editorState.metadata)).toEqual(["notes"]);
    expect(
      acceptorPayloadDeclarationConflict(terms, editorState.metadata),
    ).toBeUndefined();
    const verdict = acceptorVerdict(columns, terms, editorState);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, terms),
    ).toBeUndefined();
  });

  test("says nothing when the invitation declares no payload set at all", () => {
    // The lazy direction: an absent declaration is reconciled against this party's
    // own disclosure when the exchange runs, not against a set it never named --
    // whether the invitation has no payload block, or one naming only what it
    // sends.
    for (const terms of [
      invitation("declaresNoPayloadAtAll"),
      invitation("declaresOnlyWhatItSends"),
    ]) {
      const { editorState } = editorFor(columns, terms, {
        metadata: notesSent,
      });
      expect(acceptorDisclosedColumns(editorState.metadata)).toEqual(["notes"]);
      expect(
        acceptorPayloadDeclarationConflict(terms, editorState.metadata),
      ).toBeUndefined();
      const verdict = acceptorVerdict(columns, terms, editorState);
      expect(
        acceptorLaunchBlockedReason(verdict, editorState, terms),
      ).toBeUndefined();
    }
  });

  test("says nothing when the declaration names exactly the columns the marks send", () => {
    const terms = invitation("acceptsTheDisclosedColumn");
    const { editorState } = editorFor(columns, terms, { metadata: notesSent });
    expect(
      acceptorPayloadDeclarationConflict(terms, editorState.metadata),
    ).toBeUndefined();
  });

  test("clears as the operator re-marks every disclosed column", () => {
    const terms = invitation("acceptsNothingAndTakesTheResult");
    // A matched column additionally marked sent, so the edit that clears the
    // conflict is exercised on both routes off that mark: back to matching for a
    // linkage column, and ignored for the unrecognized one, which cannot match.
    const sentTwice = markStates.firstNameAlsoSent;
    const seeded = editorFor(columns, terms, { metadata: sentTwice });
    expect(
      acceptorPayloadDeclarationConflict(terms, seeded.editorState.metadata)
        ?.sentButNotDeclared,
    ).toEqual(["first_name", "notes"]);

    // One of the two re-marked leaves the conflict standing on the other.
    const partly = setColumnDisclosure(sentTwice, "notes", "ignored").metadata;
    const halfCleared = editorFor(columns, terms, { metadata: partly });
    expect(
      acceptorPayloadDeclarationConflict(
        terms,
        halfCleared.editorState.metadata,
      )?.sentButNotDeclared,
    ).toEqual(["first_name"]);
    // Sending a matched column costs the key it matched on, so this state is short
    // of an agreed key as well as over-disclosing -- and the linkage clause is the
    // one the operator meets first, at the top of the screen. The remaining mark is
    // still named by the notice it points at.
    expect(
      acceptorLaunchBlockedReason(
        acceptorVerdict(columns, terms, halfCleared.editorState),
        halfCleared.editorState,
        terms,
      ),
    ).toEqual({
      line:
        "Cover the remaining agreed linkage keys above before you can start, " +
        "or agree on terms with your partner over the keys both files can supply.",
      kind: "waiting",
    });

    const cleared = setColumnDisclosure(partly, "first_name", "match").metadata;
    const edited = editorFor(columns, terms, { metadata: cleared });
    expect(acceptorDisclosedColumns(edited.editorState.metadata)).toEqual([]);
    expect(
      acceptorPayloadDeclarationConflict(terms, edited.editorState.metadata),
    ).toBeUndefined();
    const verdict = acceptorVerdict(columns, terms, edited.editorState);
    expect(verdict.kind).toBe("allClear");
    expect(
      acceptorLaunchBlockedReason(verdict, edited.editorState, terms),
    ).toBeUndefined();
  });

  test("a non-empty declaration that omits a marked column names it without holding the launch, and a re-mark here clears it", () => {
    // Under-declaration against a NON-EMPTY declaration: the declaration names one
    // of the two columns the marks send. The partner's run is offered the
    // difference before any data moves, so the notice informs and the launch
    // stays open.
    const terms = invitation("acceptsTheDisclosedColumn");
    const marked = editorFor(columns, terms, {
      metadata: markStates.recordIdAlsoSent,
    });
    const conflict = acceptorPayloadDeclarationConflict(
      terms,
      marked.editorState.metadata,
    );
    expect(conflict?.sentButNotDeclared).toEqual(["record_id"]);
    expect(conflict?.declaredButNotSent).toEqual([]);
    expect(conflict?.title).toBe(
      "Your partner's invitation does not list this column",
    );
    const verdict = acceptorVerdict(columns, terms, marked.editorState);
    expect(verdict.fullySatisfied).toBe(true);
    expect(
      acceptorLaunchBlockedReason(verdict, marked.editorState, terms),
    ).toBeUndefined();

    const reMarked = editorFor(columns, terms, {
      metadata: setColumnDisclosure(
        markStates.recordIdAlsoSent,
        "record_id",
        "identifier",
      ).metadata,
    });
    expect(
      acceptorPayloadDeclarationConflict(terms, reMarked.editorState.metadata),
    ).toBeUndefined();
    expect(
      acceptorLaunchBlockedReason(
        acceptorVerdict(columns, terms, reMarked.editorState),
        reMarked.editorState,
        terms,
      ),
    ).toBeUndefined();
  });

  test("a declared column the file does not have is named as absent, no local edit is offered, and the launch stays open", () => {
    // Over-declaration with no local remedy at all: the operator cannot mark a
    // column their file does not have, so the entry says so.
    const terms = invitation("acceptsTheDisclosedColumnAndOneTheFileLacks");
    const { editorState } = editorFor(columns, terms, { metadata: notesSent });
    const conflict = acceptorPayloadDeclarationConflict(
      terms,
      editorState.metadata,
    );
    expect(conflict?.sentButNotDeclared).toEqual([]);
    expect(conflict?.declaredButNotSent).toEqual([
      { displayName: "risk_score", inFile: false },
    ]);
    expect(conflict?.title).toBe(
      "Your partner's invitation lists a column you are not sending",
    );
    expect(acceptorWideningOfferSentence(terms, editorState.metadata)).toBe(
      undefined,
    );
    const verdict = acceptorVerdict(columns, terms, editorState);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, terms),
    ).toBeUndefined();
  });

  test("a declared column the file does have is flagged as one the operator could mark, and marking it clears the conflict", () => {
    // The secondary remedy, which exists only here: the column is in the file, so
    // marking it to send is available -- at the cost of disclosing more, which is
    // why it is never the notice's lead.
    const terms = invitation(
      "acceptsTheDisclosedColumnAndOneMarkedForMatching",
    );
    const { editorState } = editorFor(columns, terms, { metadata: notesSent });
    expect(
      acceptorPayloadDeclarationConflict(terms, editorState.metadata)
        ?.declaredButNotSent,
    ).toEqual([{ displayName: "first_name", inFile: true }]);

    const widened = editorFor(columns, terms, {
      metadata: markStates.firstNameAlsoSent,
    });
    expect(
      acceptorPayloadDeclarationConflict(terms, widened.editorState.metadata),
    ).toBeUndefined();
    // Widening clears the conflict but does not open the launch here: the column
    // the partner asked for is one this file matches on, so sending it costs the
    // key -- an exchange the run boundary refuses. The gate says so rather than
    // letting the operator launch into that refusal.
    expect(
      acceptorLaunchBlockedReason(
        acceptorVerdict(columns, terms, widened.editorState),
        widened.editorState,
        terms,
      ),
    ).toEqual({
      line:
        "Cover the remaining agreed linkage keys above before you can start, " +
        "or agree on terms with your partner over the keys both files can supply.",
      kind: "waiting",
    });
  });

  test("a declared column the file keeps as its record identifier is offered too, and stays the identifier", () => {
    // The same offer over a column that is neither matched on nor sent: `record_id`
    // infers to the identifier role, so `inFile` is read from the metadata whatever
    // use the column currently has, and the offer sends it as the identifier, so
    // the file's own result still begins with it.
    const identifierColumns = ["first_name", "last_name", "record_id"];
    const terms: LinkageTerms = {
      ...nameTerms,
      payload: { receive: [{ name: "record_id" }] },
    };
    const { state, editorState } = editorFor(identifierColumns, terms);
    expect(
      editorState.metadata.find((column) => column.name === "record_id")?.role,
    ).toBe("identifier");
    expect(acceptorDisclosedColumns(editorState.metadata)).toEqual([]);
    expect(
      acceptorPayloadDeclarationConflict(terms, editorState.metadata)
        ?.declaredButNotSent,
    ).toEqual([{ displayName: "record_id", inFile: true }]);

    const widened = acceptorWidenedMetadata(terms, editorState.metadata);
    expect(acceptorPayloadDeclarationConflict(terms, widened)).toBeUndefined();
    const recordId = widened.find((column) => column.name === "record_id")!;
    expect(disclosureOf(recordId)).toBe("identifier-sent");
    expect(acceptorDisclosedColumns(widened)).toEqual(["record_id"]);
    expect(acceptorWideningOfferSentence(terms, state.metadata)).toBe(
      ` To send it, set it to "${DISCLOSURE_LABELS["identifier-sent"]}" below.`,
    );
  });

  test("the offer names the choice it applies to each column it would set", () => {
    // The record identifier and a column used for nothing, offered together:
    // the identifier stays the identifier and is sent, the other column is sent.
    const terms: LinkageTerms = {
      ...nameTerms,
      payload: { receive: [{ name: "record_id" }, { name: "notes" }] },
    };
    const { state } = editorFor(columns, terms);
    const widened = acceptorWidenedMetadata(terms, state.metadata);
    expect(
      widened
        .filter((column) => ["record_id", "notes"].includes(column.name))
        .map((column) => [column.name, disclosureOf(column)]),
    ).toEqual([
      ["notes", "payload"],
      ["record_id", "identifier-sent"],
    ]);
    expect(acceptorWideningOfferSentence(terms, state.metadata)).toBe(
      ` To send them, set your record identifier to "${DISCLOSURE_LABELS["identifier-sent"]}" and the other column to "${DISCLOSURE_LABELS.payload}" below.`,
    );
  });

  test("the offer names the matched column's own choice beside the identifier's, and costs no key", () => {
    const terms: LinkageTerms = {
      ...nameTerms,
      payload: { receive: [{ name: "record_id" }, { name: "first_name" }] },
    };
    const { state } = editorFor(columns, terms);
    const keys = satisfiableKeysAroundOffer(columns, terms, state);
    expect(keys.before).toBeGreaterThan(0);
    expect(keys.after).toBe(keys.before);
    expect(acceptorWideningOfferSentence(terms, state.metadata)).toBe(
      ` To send them, set your record identifier to "${DISCLOSURE_LABELS["identifier-sent"]}" and the column used to match to "${DISCLOSURE_LABELS["match-sent"]}" below.`,
    );
  });

  test("the offer over all three uses names each one's choice", () => {
    const terms: LinkageTerms = {
      ...nameTerms,
      payload: {
        receive: [
          { name: "record_id" },
          { name: "first_name" },
          { name: "notes" },
        ],
      },
    };
    const { state } = editorFor(columns, terms);
    expect(acceptorWideningOfferSentence(terms, state.metadata)).toBe(
      ` To send them, set your record identifier to "${DISCLOSURE_LABELS["identifier-sent"]}", the column used to match to "${DISCLOSURE_LABELS["match-sent"]}", and the other column to "${DISCLOSURE_LABELS.payload}" below.`,
    );
  });

  test("the offer names a common ID that labels the rows in the grid's words, and changes its role in neither", () => {
    const commonIdColumns = ["first_name", "last_name", "Medicaid ID"];
    const terms: LinkageTerms = {
      ...nameTerms,
      payload: { receive: [{ name: "Medicaid ID" }] },
    };
    const { state, editorState } = editorFor(commonIdColumns, terms);
    const labeling = acceptorMetadataLabelingRows(
      commonIdColumns,
      terms,
      editorState,
    );
    expect(
      labeling.map((column) => [column.name, disclosureOf(column)]),
    ).toEqual([
      ["first_name", "match"],
      ["last_name", "match"],
      ["Medicaid ID", "identifier"],
    ]);
    expect(acceptorDisclosedColumns(labeling)).toEqual([]);
    expect(state.metadata.map((column) => column.role)).toEqual([
      "linkage",
      "linkage",
      "linkage",
    ]);
    expect(acceptorWideningOfferSentence(terms, labeling)).toBe(
      ` To send it, set it to "${DISCLOSURE_LABELS["identifier-sent"]}" below.`,
    );
  });

  test("a common ID the agreed keys match on is not taken as the row label", () => {
    const commonIdColumns = ["first_name", "last_name", "Medicaid ID"];
    const terms: LinkageTerms = {
      ...nameTerms,
      linkageFields: [
        ...nameTerms.linkageFields,
        { name: "member", type: "common_id" },
      ],
      linkageKeys: [
        ...nameTerms.linkageKeys,
        { name: "member", elements: [{ field: "member" }] },
      ],
    };
    const { editorState } = editorFor(commonIdColumns, terms);
    expect(
      acceptorMetadataLabelingRows(commonIdColumns, terms, editorState),
    ).toBe(editorState.metadata);
  });

  test("a declaration naming the same held-but-unsent column twice widens it once", () => {
    // A declaration may name one column twice; that is still one column to list,
    // one to mark, and one the widening offer marks.
    const identifierColumns = ["first_name", "last_name", "record_id"];
    const terms: LinkageTerms = {
      ...nameTerms,
      payload: { receive: [{ name: "record_id" }, { name: "record_id" }] },
    };
    const { state, editorState } = editorFor(identifierColumns, terms);
    expect(
      acceptorPayloadDeclarationConflict(terms, editorState.metadata)
        ?.declaredButNotSent,
    ).toEqual([{ displayName: "record_id", inFile: true }]);
    expect(acceptorWideningOfferSentence(terms, state.metadata)).toBe(
      ` To send it, set it to "${DISCLOSURE_LABELS["identifier-sent"]}" below.`,
    );
  });

  test.each([{ receive: ["identifier"] }, { receive: ["id", "identifier"] }])(
    "with two record identifiers, the offer sends the unsent one of $receive as payload and changes no other column",
    ({ receive }) => {
      // `id` set sent and a second identifier unsent, so the file has no one
      // record identifier. The offer marks no column identifier-and-sent,
      // demotes no identifier, and leaves the already-sent `id` as it is.
      const twoIdentifierColumns = [
        "id",
        "identifier",
        "first_name",
        "last_name",
      ];
      const terms: LinkageTerms = {
        ...nameTerms,
        payload: { receive: receive.map((name) => ({ name })) },
      };
      const { state } = editorFor(twoIdentifierColumns, terms, {
        metadata: seedWithSecondIdentifier(twoIdentifierColumns, false).map(
          (column) =>
            column.name === "id" ? { ...column, isPayload: true } : column,
        ),
      });
      expect(
        state.metadata
          .filter((column) => column.role === "identifier")
          .map((column) => [column.name, disclosureOf(column)]),
      ).toEqual([
        ["id", "identifier-sent"],
        ["identifier", "identifier"],
      ]);

      const widened = acceptorWidenedMetadata(terms, state.metadata);
      for (const column of widened) {
        const before = state.metadata.find((c) => c.name === column.name)!;
        if (column.name === "identifier")
          expect(disclosureOf(column), column.name).toBe("payload");
        else expect(column, column.name).toEqual(before);
      }
      expect(acceptorDisclosedColumns(widened)).toEqual(["id", "identifier"]);
      expect(
        acceptorPayloadDeclarationConflict(terms, widened)
          ?.declaredButNotSent ?? [],
      ).toEqual([]);
      expect(acceptorWideningOfferSentence(terms, state.metadata)).toBe(
        ` To send it, set it to "${DISCLOSURE_LABELS.payload}" below.`,
      );
    },
  );

  test("a widened column this file matches on keeps its role and is sent", () => {
    const terms = invitation(
      "acceptsTheDisclosedColumnAndOneMarkedForMatching",
    );
    const { state, editorState } = editorFor(columns, terms, {
      metadata: notesSent,
    });
    expect(
      acceptorPayloadDeclarationConflict(terms, editorState.metadata)
        ?.declaredButNotSent,
    ).toEqual([{ displayName: "first_name", inFile: true }]);

    const widenedMetadata = acceptorWidenedMetadata(terms, state.metadata);
    const firstName = widenedMetadata.find(
      (column) => column.name === "first_name",
    )!;
    expect(firstName.role).toBe("linkage");
    expect(firstName.isPayload).toBe(true);
    expect(disclosureOf(firstName)).toBe("match-sent");
    expect(acceptorDisclosedColumns(widenedMetadata)).toEqual([
      "first_name",
      "notes",
    ]);
    expect(libraryFindsDifference(terms, widenedMetadata)).toBe(false);

    const keys = satisfiableKeysAroundOffer(columns, terms, state);
    expect(keys.after).toBe(keys.before);
    const widened = editorFor(columns, terms, { metadata: widenedMetadata });
    expect(
      acceptorLaunchBlockedReason(
        acceptorVerdict(columns, terms, widened.editorState),
        widened.editorState,
        terms,
      ),
    ).toBeUndefined();
    expect(acceptorWideningOfferSentence(terms, state.metadata)).toBe(
      ` To send it, set it to "${DISCLOSURE_LABELS["match-sent"]}" below.`,
    );
  });

  test("the offer over several columns this file matches on names them together", () => {
    const terms: LinkageTerms = {
      ...nameTerms,
      payload: {
        receive: [
          { name: "notes" },
          { name: "first_name" },
          { name: "last_name" },
        ],
      },
    };
    const { state } = editorFor(columns, terms, { metadata: notesSent });
    expect(acceptorWideningOfferSentence(terms, state.metadata)).toBe(
      ` To send them, set them to "${DISCLOSURE_LABELS["match-sent"]}" below.`,
    );
  });

  test("the offer costs no key for a declared column that feeds none", () => {
    // The two uses a declared column can sit at without feeding a key: the record
    // identifier, and a column used for nothing. Sending either replaces that use
    // and leaves every agreed key where it was, so the offer stands as it was.
    for (const { use, declaredName, metadata } of [
      {
        use: "the record identifier",
        declaredName: "record_id",
        metadata: notesSent,
      },
      {
        use: "a column used for nothing",
        declaredName: "notes",
        metadata: setColumnDisclosure(notesSent, "notes", "ignored").metadata,
      },
    ]) {
      const terms: LinkageTerms = {
        ...nameTerms,
        payload: { receive: [{ name: declaredName }] },
      };
      const { state, editorState } = editorFor(columns, terms, { metadata });
      expect(
        acceptorPayloadDeclarationConflict(terms, editorState.metadata)
          ?.declaredButNotSent,
        use,
      ).toEqual([{ displayName: declaredName, inFile: true }]);
      const keys = satisfiableKeysAroundOffer(columns, terms, state);
      expect(keys.after, use).toBe(keys.before);
    }
  });

  test("the offer is read from the whole declaration, past the names a notice paints", () => {
    // A surface paints at most MAX_DECLARED_NAMES_SHOWN of these names, so an
    // offer read per painted name would go quiet exactly where the declaration is
    // long. The column it offers sits past that bound here.
    const absent = Array.from(
      { length: MAX_DECLARED_NAMES_SHOWN + 1 },
      (_, index) => `absent_${index}`,
    );
    const terms: LinkageTerms = {
      ...nameTerms,
      payload: {
        receive: [...absent, "first_name"].map((name) => ({ name })),
      },
    };
    expect(safeParseLinkageTerms(terms).success).toBe(true);
    const { state, editorState } = editorFor(columns, terms, {
      metadata: notesSent,
    });
    const gaps =
      acceptorPayloadDeclarationConflict(terms, editorState.metadata)
        ?.declaredButNotSent ?? [];
    expect(
      gaps.slice(0, MAX_DECLARED_NAMES_SHOWN).some((gap) => gap.inFile),
    ).toBe(false);
    expect(acceptorWideningOfferSentence(terms, state.metadata)).toBe(
      ` To send the one in your file, set it to "${DISCLOSURE_LABELS["match-sent"]}" below.`,
    );
  });

  test("taking the offer costs no agreed key and clears the screen", () => {
    // The offer names no cost, so taking it must leave every key it found
    // satisfiable. Checked against the state one edit away as the console derives
    // it: the operator's own re-mark over the file's real rows, a file whose rows
    // fix the date-of-birth format among them.
    const dobColumns = ["date_of_birth", "first_name", "notes"];
    const dobTerms: LinkageTerms = {
      ...nameTerms,
      linkageFields: [
        { name: "dob", type: "date_of_birth" },
        { name: "firstName", type: "first_name" },
      ],
      linkageKeys: [
        { name: "d", elements: [{ field: "dob" }] },
        { name: "f", elements: [{ field: "firstName" }] },
      ],
      payload: {
        receive: [{ name: "notes" }, { name: "date_of_birth" }],
      },
    };
    const offers: Array<{
      use: string;
      columns: Array<string>;
      terms: LinkageTerms;
      rows: Array<CSVRow>;
      sent: Array<string>;
      offered: Array<string>;
      choice: DisclosureChoice;
    }> = [
      {
        use: "a column the file matches on",
        columns,
        terms: invitation("acceptsTheDisclosedColumnAndOneMarkedForMatching"),
        rows: rows(columns),
        sent: ["notes"],
        offered: ["first_name"],
        choice: "match-sent",
      },
      {
        use: "the file's record identifier",
        columns: ["first_name", "last_name", "record_id"],
        terms: { ...nameTerms, payload: { receive: [{ name: "record_id" }] } },
        rows: rows(["first_name", "last_name", "record_id"]),
        sent: [],
        offered: ["record_id"],
        choice: "identifier-sent",
      },
      {
        use: "a date-of-birth column whose format the rows fix",
        columns: dobColumns,
        terms: dobTerms,
        rows: [{ date_of_birth: "1980-01-02", first_name: "Ann", notes: "x" }],
        sent: ["notes"],
        offered: ["date_of_birth"],
        choice: "match-sent",
      },
    ];
    for (const offer of offers) {
      expect(safeParseLinkageTerms(offer.terms).success, offer.use).toBe(true);
      const state: AcceptorColumnsState = {
        ...acceptorInitialColumnsState(offer.columns),
        metadata: seededWithSent(offer.columns, offer.sent),
      };
      const before = acceptorColumnsEditorState(state, offer.terms, offer.rows);
      // What taking the offer does, in full: the declared columns this file has are
      // exactly the ones re-marked below.
      expect(
        acceptorPayloadDeclarationConflict(offer.terms, before.metadata)
          ?.declaredButNotSent.filter((gap) => gap.inFile)
          .map((gap) => gap.displayName),
        offer.use,
      ).toEqual(offer.offered);
      const taken = offer.offered.reduce(
        (metadata, name) =>
          setColumnDisclosure(metadata, name, offer.choice).metadata,
        state.metadata,
      );
      expect(taken, offer.use).toEqual(
        acceptorWidenedMetadata(offer.terms, state.metadata),
      );
      const after = acceptorColumnsEditorState(
        { ...state, metadata: taken },
        offer.terms,
        offer.rows,
      );
      expect(
        acceptorVerdict(offer.columns, offer.terms, after).satisfiableKeyCount,
        offer.use,
      ).toBe(
        acceptorVerdict(offer.columns, offer.terms, before).satisfiableKeyCount,
      );
      expect(
        acceptorLaunchBlockedReason(
          acceptorVerdict(offer.columns, offer.terms, after),
          after,
          offer.terms,
        ),
        offer.use,
      ).toBeUndefined();
    }
  });

  test("both directions at once are stated together, and clearing one leaves the other named", () => {
    const terms = invitation("acceptsOnlyAColumnNotDisclosed");
    const { editorState } = editorFor(columns, terms, { metadata: notesSent });
    const conflict = acceptorPayloadDeclarationConflict(
      terms,
      editorState.metadata,
    );
    expect(conflict?.sentButNotDeclared).toEqual(["notes"]);
    expect(conflict?.declaredButNotSent).toEqual([
      { displayName: "risk_score", inFile: false },
    ]);
    expect(conflict?.title).toBe(
      "Your columns differ from your partner's invitation",
    );
    const verdict = acceptorVerdict(columns, terms, editorState);
    expect(
      acceptorLaunchBlockedReason(verdict, editorState, terms),
    ).toBeUndefined();

    const reMarked = editorFor(columns, terms, {
      metadata: setColumnDisclosure(notesSent, "notes", "ignored").metadata,
    });
    const remaining = acceptorPayloadDeclarationConflict(
      terms,
      reMarked.editorState.metadata,
    );
    expect(remaining?.sentButNotDeclared).toEqual([]);
    expect(remaining?.declaredButNotSent).toEqual([
      { displayName: "risk_score", inFile: false },
    ]);
    expect(remaining?.title).toBe(
      "Your partner's invitation lists a column you are not sending",
    );
  });

  test("a declared name is escaped and the operator's own header is not", () => {
    // The two halves of one statement have different provenance: the declaration
    // is the partner's text, which reaches the operator escaped at this sink; the
    // marked names are the operator's own CSV headers, which the step renders
    // through ColumnName's isolation and so must arrive here verbatim. Applying
    // either treatment to both is the failure this pins.
    // Written as an escape, never as a raw byte, so a test about an invisible
    // character is itself readable: U+202E RIGHT-TO-LEFT OVERRIDE, which reorders
    // the copy around it wherever it is rendered unescaped and uncontained.
    const partnerName = "risk\u202Escore";
    const ownHeader = "notes\u202Eevil";
    const ownColumns = ["first_name", "last_name", ownHeader];
    const terms: LinkageTerms = {
      ...nameTerms,
      payload: { receive: [{ name: partnerName }] },
    };
    const { editorState } = editorFor(ownColumns, terms, {
      metadata: seededWithSent(ownColumns, [ownHeader]),
    });
    const conflict = acceptorPayloadDeclarationConflict(
      terms,
      editorState.metadata,
    );
    expect(conflict?.declaredButNotSent).toEqual([
      { displayName: sanitizeForDisplay(partnerName), inFile: false },
    ]);
    expect(conflict?.declaredButNotSent[0].displayName).not.toBe(partnerName);
    expect(conflict?.sentButNotDeclared).toEqual([ownHeader]);
  });

  test("every shape this describe drives is an invitation the library would accept", () => {
    // The equivalence below is only worth what its shapes are: a shape the
    // library's own schema would refuse at decode can never reach this step, so
    // agreeing with the library on it would prove nothing.
    for (const shape of Object.keys(shapes) as Array<keyof typeof shapes>)
      expect(safeParseLinkageTerms(invitation(shape)).success, shape).toBe(
        true,
      );
  });

  test("a non-empty declaration cannot arrive alongside an inviting party entitled to no result", () => {
    // Why the non-empty comparison is not gated on the output direction without
    // contradicting the panel that says nothing is sent: the pair those two
    // statements would need is not a parseable invitation.
    expect(
      safeParseLinkageTerms({
        ...nameTerms,
        output: { expectsOutput: false, shareWithPartner: true },
        payload: { receive: [{ name: "risk_score" }] },
      }).success,
    ).toBe(false);
  });

  test("fires exactly when the library's comparison finds a difference, and never holds the launch", () => {
    // Every shape this describe drives, in every mark state, through the
    // library's real mirror and real comparison. The library offers every
    // difference, an empty declaration included, as a terms change, so the
    // launch gate reads the same with the declaration removed.
    for (const shape of Object.keys(shapes) as Array<keyof typeof shapes>)
      for (const marks of Object.keys(markStates) as Array<
        keyof typeof markStates
      >) {
        const terms = invitation(shape);
        const { editorState } = editorFor(columns, terms, {
          metadata: markStates[marks],
        });
        const conflict = acceptorPayloadDeclarationConflict(
          terms,
          editorState.metadata,
        );
        expect(conflict !== undefined, `${shape} / ${marks}`).toBe(
          libraryFindsDifference(terms, editorState.metadata),
        );
        const undeclared: LinkageTerms = { ...terms };
        delete undeclared.payload;
        const verdict = acceptorVerdict(columns, terms, editorState);
        expect(
          acceptorLaunchBlockedReason(verdict, editorState, terms),
          `${shape} / ${marks}`,
        ).toEqual(
          acceptorLaunchBlockedReason(verdict, editorState, undeclared),
        );
      }
  });
});

describe("the acceptor's shared-value limit and last-name rule", () => {
  const columns = ["first_name", "last_name", "email"];
  const emailTerms: LinkageTerms = {
    ...nameTerms,
    linkageFields: [
      ...nameTerms.linkageFields,
      { name: "email", type: "email_address" },
    ],
    linkageKeys: [
      ...nameTerms.linkageKeys,
      { name: "mail", elements: [{ field: "email" }] },
    ],
  };
  const settingsOf = (
    standardization: Standardization,
    output: string,
  ): CleaningSettings => {
    const transformation = standardization.find((t) => t.output === output);
    if (transformation === undefined) throw new Error(`no ${output} cleaning`);
    return cleaningSettingsOf(transformation);
  };

  test("the tab starts from the default cleaning's settings", () => {
    const { standardization } = editorFor(columns, emailTerms).editorState;
    expect(settingsOf(standardization, "firstName")).toEqual({
      nullIfLastName: { values: ["JOHN", "JANE"], lastNames: ["DOE"] },
    });
    expect(settingsOf(standardization, "lastName")).toEqual({});
    expect(settingsOf(standardization, "email")).toEqual({
      maxPeoplePerValue: 5,
    });
  });

  test("an edit states the field's settings whole and reaches the launch", () => {
    const edited: CleaningSettings = {
      maxPeoplePerValue: 2,
      nullIfLastName: { values: ["MARY"], lastNames: ["ROE"] },
    };
    const { editorState } = editorFor(columns, emailTerms, {
      settingsOverrides: new Map([
        ["firstName", edited],
        ["email", {}],
      ]),
    });
    const launched = acceptorLaunchPayload(editorState).edits.standardization;
    expect(settingsOf(launched, "firstName")).toEqual(edited);
    expect(settingsOf(launched, "email")).toEqual({});
    expect(
      launched.find((t) => t.output === "email")?.steps?.length,
    ).toBeGreaterThan(0);
  });

  test("the settings stay when the field reads another column", () => {
    const twoNames = ["first_name", "nickname", "last_name"];
    const seed = acceptorInitialColumnsState(twoNames);
    const { editorState } = editorFor(twoNames, nameTerms, {
      metadata: setColumnTypeForMatching(
        seed.metadata,
        "nickname",
        "first_name",
      ),
      inputOverrides: new Map([["firstName", "nickname"]]),
      settingsOverrides: new Map([["firstName", { maxPeoplePerValue: 4 }]]),
    });
    const firstName = editorState.standardization.find(
      (t) => t.output === "firstName",
    );
    expect(firstName?.input).toBe("nickname");
    expect(settingsOf(editorState.standardization, "firstName")).toEqual({
      maxPeoplePerValue: 4,
    });
  });

  test("a limit the configuration schema refuses blocks the start, naming its card", () => {
    const withLimit = (maxPeoplePerValue: number) => {
      const { editorState } = editorFor(columns, emailTerms, {
        settingsOverrides: new Map([["email", { maxPeoplePerValue }]]),
      });
      return acceptorLaunchBlockedReason(
        acceptorVerdict(columns, emailTerms, editorState),
        editorState,
        emailTerms,
      );
    };
    expect(withLimit(0)).toEqual({
      line:
        "Fix or clear the highlighted limit on people sharing one value in " +
        "the Email address cleaning above before you can start.",
      kind: "refused",
    });
    expect(withLimit(2.5)).toEqual(withLimit(0));
    expect(withLimit(1)).toBeUndefined();
  });

  test("a limit on a cleaning whose output names no linkage field reads as a field", () => {
    const { editorState } = editorFor(columns, emailTerms, {
      settingsOverrides: new Map([["email", { maxPeoplePerValue: 0 }]]),
    });
    const strayOutput = {
      ...editorState,
      standardization: editorState.standardization.map((transformation) =>
        transformation.output === "email"
          ? { ...transformation, output: "noSuchField" }
          : transformation,
      ),
    };
    expect(
      acceptorLaunchBlockedReason(
        acceptorVerdict(columns, emailTerms, strayOutput),
        strayOutput,
        emailTerms,
      ),
    ).toEqual({
      line:
        "Fix or clear the highlighted limit on people sharing one value in " +
        "a field's cleaning above before you can start.",
      kind: "refused",
    });
  });
});

describe("acceptor launch payload", () => {
  test("has the same metadata and standardization the verdict consumed", () => {
    const { editorState } = editorFor(["first_name", "last_name"], nameTerms);
    const payload = acceptorLaunchPayload(editorState);
    // The gate and the run cannot disagree: identical object references.
    expect(payload.edits.metadata).toBe(editorState.metadata);
    expect(payload.edits.standardization).toBe(editorState.standardization);
  });
});

describe("acceptor cleaning attention", () => {
  const satisfiable = editorFor(["first_name", "last_name"], nameTerms);

  test("no reason to review -> no attention, an em-dash rail value", () => {
    const attention = acceptorCleaningAttention(
      satisfiable.editorState.standardization,
      new Map(),
      false,
    );
    expect(attention.needsAttention).toBe(false);
    expect(attention.railValue).toBeUndefined();
  });

  test("a silent-empty field raises attention with the failing-field count", () => {
    const { output } = satisfiable.editorState.standardization[0];
    const attention = acceptorCleaningAttention(
      satisfiable.editorState.standardization,
      new Map([[output, "stops"]]),
      false,
    );
    expect(attention.needsAttention).toBe(true);
    expect(attention.failingFieldCount).toBe(1);
    expect(attention.railValue).toBe("1 field failing");
  });

  test("an unavailable coverage sweep raises attention with a distinct rail value", () => {
    const attention = acceptorCleaningAttention(
      satisfiable.editorState.standardization,
      new Map(),
      true,
    );
    expect(attention.needsAttention).toBe(true);
    expect(attention.failingFieldCount).toBe(0);
    expect(attention.railValue).toBe("Coverage unavailable");
  });
});

describe("acceptor columns editor state: input-override layer", () => {
  // A single firstName field with two candidate columns of that same type, so the
  // default binding (the FIRST column of the type -- resolveFieldColumns) and an
  // explicit input override (the SECOND column) are observably different. Only
  // given_name starts role: linkage; nickname is remapped to it in the tests below
  // via setColumnTypeForMatching, exactly as the columns-step quick-fix mapper does.
  const oneFieldTerms: LinkageTerms = {
    version: "1.0.0",
    identity: "County Health Department",
    date: "2026-01-01",
    algorithm: "psi",
    linkageStrategy: "cascade",
    output: { expectsOutput: true, shareWithPartner: true },
    deduplicate: false,
    linkageFields: [{ name: "firstName", type: "first_name" }],
    linkageKeys: [{ name: "first", elements: [{ field: "firstName" }] }],
  };
  const columns = ["given_name", "nickname"];

  test("a live input override rebinds the field to the target column", () => {
    const seed = acceptorInitialColumnsState(columns);
    const bothLinkage = setColumnTypeForMatching(
      setColumnTypeForMatching(seed.metadata, "given_name", "first_name"),
      "nickname",
      "first_name",
    );
    const withoutOverride = editorFor(columns, oneFieldTerms, {
      metadata: bothLinkage,
    });
    // With no override, the default binding is the first role: linkage column of
    // the type.
    expect(withoutOverride.editorState.standardization[0].input).toBe(
      "given_name",
    );

    const withOverride = editorFor(columns, oneFieldTerms, {
      metadata: bothLinkage,
      inputOverrides: new Map([["firstName", "nickname"]]),
    });
    expect(withOverride.editorState.standardization[0].input).toBe("nickname");
  });

  test("a stale input override (target no longer role: linkage of that type) is dropped", () => {
    const seed = acceptorInitialColumnsState(columns);
    // Only given_name is role: linkage; nickname is left at its inferred role
    // (payload, an unrecognized header), so an override pointing at it is stale.
    const onlyGivenNameLinkage = setColumnTypeForMatching(
      seed.metadata,
      "given_name",
      "first_name",
    );
    const { editorState } = editorFor(columns, oneFieldTerms, {
      metadata: onlyGivenNameLinkage,
      inputOverrides: new Map([["firstName", "nickname"]]),
    });
    // The stale override is dropped; the derived default (given_name) returns
    // rather than binding a column the pipeline would refuse.
    expect(editorState.standardization[0].input).toBe("given_name");
  });

  test("layering order: an input rebind stales a step override authored against the old input", () => {
    const seed = acceptorInitialColumnsState(columns);
    const bothLinkage = setColumnTypeForMatching(
      setColumnTypeForMatching(seed.metadata, "given_name", "first_name"),
      "nickname",
      "first_name",
    );
    // Author a step override against the ORIGINAL input (given_name).
    const stepOverrides = new Map([
      [
        "firstName",
        { input: "given_name", steps: [{ function: "to_upper_case" }] },
      ],
    ]);
    const beforeRebind = editorFor(columns, oneFieldTerms, {
      metadata: bothLinkage,
      stepOverrides,
    });
    // The step override applies while the field is still bound to given_name.
    expect(beforeRebind.editorState.standardization[0].input).toBe(
      "given_name",
    );
    expect(beforeRebind.editorState.standardization[0].steps).toEqual([
      { function: "to_upper_case" },
    ]);

    // Now rebind the input to nickname AND keep the same (now-stale) step
    // override. applyInputOverrides runs before applyStepOverrides, so the step
    // override's `input: "given_name"` no longer matches the rebound
    // transformation's input and is dropped, rather than silently cleaning the
    // new column with steps authored for the old one.
    const afterRebind = editorFor(columns, oneFieldTerms, {
      metadata: bothLinkage,
      inputOverrides: new Map([["firstName", "nickname"]]),
      stepOverrides,
    });
    expect(afterRebind.editorState.standardization[0].input).toBe("nickname");
    expect(afterRebind.editorState.standardization[0].steps).not.toEqual([
      { function: "to_upper_case" },
    ]);
  });
});
