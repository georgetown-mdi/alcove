import { describe, expect, test } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import {
  COUNT_ONLY_DECLARED_STRATEGY_STATEMENT,
  COUNT_ONLY_DISCLOSURE_STATEMENT,
  missingFieldConditionStatement,
} from "@alcove/consent/consentFacts";
import {
  authoredLinkageFields,
  getDefaultLinkageTerms,
} from "@alcove/standardization/builtInLinkageTerms";
import {
  derivedFieldSteps,
  runPipeline,
} from "@alcove/standardization/standardization";
import { LEGAL_AGREEMENT_FIELD_NOT_STATED } from "@alcove/consent/invitationSummary";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { importLinkageTerms } from "@psi/linkageTermsIO";

import {
  MAKING_SIGNING_KEY,
  NO_SIGNING_IDENTITY_PROBLEM,
} from "@psi/browserSigning";
import {
  addElement,
  addKey,
  buildAdvancedTerms,
  importedConstraintDivergenceMessage,
  removeAllKeys,
  updateKeyAt,
  validateAdvancedInvite,
} from "@psi/authoring/advancedInvite";
import { SINGLE_PASS_TERMS_STATEMENT } from "@psi/linkageStrategyChoice";
import { withKeyCondition } from "@psi/authoring/keyCondition";

import {
  byteSizeLabel,
  fileCardMeta,
  invitationUsable,
  lifetimeLabel,
} from "@psi/formatting";
import {
  editorFromCsv,
  editorReprofiled,
  editorWithAlgorithm,
  editorWithAuthoredDraft,
  editorWithColumnDisclosure,
  editorWithColumnType,
  editorWithDeduplicate,
  editorWithFieldAdded,
  editorWithFieldInput,
  editorWithFieldSteps,
  editorWithIdentity,
  editorWithImportedTerms,
  editorWithKeyEnabled,
  editorWithKeyMoved,
  editorWithLegalAgreement,
  editorWithLifetime,
  editorWithLinkageStrategy,
  editorWithOutputDirection,
  editorWithPastedConfiguration,
  editorWithTransport,
  enabledKeys,
  identifierProblem,
  identifiersStoppedSending,
  keySatisfiabilityFor,
  resetToRecommended,
  sealEditor,
  stoppedSendingNotice,
  unsealEditor,
} from "@psi/inviterEditor";

import {
  NOTHING_SENT_BUT_MATCHING,
  inviterLedgerRows,
  ledgerOutcomeOf,
} from "@psi/ledger";
import {
  NO_LEGAL_AGREEMENT,
  answersRows,
  cleaningCoverageProblems,
  inviterCleaningAttention,
  inviterCreateStatus,
  inviterRailFacts,
  methodChangeNotice,
  openedTermsStated,
  problemsAboveAnnouncement,
  raisedProblemsAnnouncement,
  raisedProblemsPointer,
  reviewValidation,
  spineProblems,
} from "@psi/inviterModel";

import {
  availableTransports,
  isCliTransport,
  transportChooserCopy,
  transportOffered,
  transportRunMode,
} from "@psi/transportChooser";

import { CLOSE_CONFIGURATION_LABEL } from "@console/mountedConfiguration";
import { COORDINATION_SERVER_MISSING } from "@console/signalingServerModel";
import { OFFLINE_EXCHANGE_REASON } from "@psi/offlineExchangeGate";
import { SPLIT_RENDEZVOUS_RETAIN_REQUIREMENT } from "@console/filedropRendezvousChoice";
import { signingIdentityDivergence } from "@psi/receiptsModel";

// The send-row expectation derives its form from this function, so it pins that
// the row holds the same form the step's chips do, not what that form is; the
// literal FSI/PDI expectations live in
// apps/web/test/unit/components/columnNameDisplay.test.ts.
import { isolatedColumnName } from "@components/ColumnName";

import {
  REFERENCE_STANDARDIZATION_YAML,
  referenceConfigurationYaml,
  referenceCsv,
} from "../../utils/referenceFanOutConfiguration";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { Transport, TransportRunMode } from "@psi/transportChooser";
import type { FieldValueCoverage } from "@alcove/standardization/fieldCoverage";
import type { HeldReason } from "@psi/heldReason";
import type { InviterCreateGates } from "@psi/inviterModel";
import type { LedgerOutcome } from "@psi/ledger";
import type { Metadata } from "@alcove/linkage-terms/metadata";

// A right-to-left override, written as an escape so the source holds no raw
// control byte (which would reorder the line it sits on).
const RLO = "\u202e";

// Headers chosen from inferMetadata's exact-match alias table: four linkage
// types (enough to back several default keys), one _id-suffixed identifier,
// and one unrecognized column, which the seed lists as not sent.
const csv: AcquiredCsv = {
  fileName: "clients.csv",
  sizeBytes: Math.round(8.4 * 1024 ** 2),
  rawRows: [
    {
      client_id: "1",
      first_name: "Ann",
      last_name: "Lee",
      dob: "01/02/1990",
      ssn4: "1234",
      program_code: "A",
    },
  ],
  columns: [
    "client_id",
    "first_name",
    "last_name",
    "dob",
    "ssn4",
    "program_code",
  ],
  rowCount: 1,
};

function editorWithKeyed(
  editor: ReturnType<typeof editorFromCsv>,
  edit: (
    draft: ReturnType<typeof editorFromCsv>["draft"],
  ) => ReturnType<typeof editorFromCsv>["draft"],
): ReturnType<typeof editorFromCsv> {
  return editorWithAuthoredDraft(editor, edit(editor.draft));
}

/** Two keys over {@link csv}, the second matching only where a date of birth
 * is missing, under `algorithm`. */
function conditionKeysEditor(
  algorithm: "psi" | "psi-c",
): ReturnType<typeof editorFromCsv> {
  return editorWithKeyed(
    editorWithAlgorithm(editorFromCsv("Dana", csv), algorithm),
    (draft) => {
      let next = addKey(removeAllKeys(draft), "first_name");
      next = addElement(next, 0, "last_name");
      next = addElement(next, 0, "date_of_birth");
      next = addKey(next, "first_name");
      next = addElement(next, 1, "last_name");
      next = addElement(next, 1, "ssn4");
      return updateKeyAt(next, 1, (key) =>
        withKeyCondition(key, "date_of_birth"),
      );
    },
  );
}

function rowOf(
  rows: ReturnType<typeof answersRows>,
  label: string,
): ReturnType<typeof answersRows>[number] {
  const row = rows.find((entry) => entry.label === label);
  if (row === undefined) throw new Error(`no ${label} row`);
  return row;
}

function statements(
  row: ReturnType<typeof answersRows>[number],
): Array<string> {
  return (row.notes ?? []).map((note) => note.statement);
}

const twoIds: AcquiredCsv = {
  ...csv,
  columns: ["id", "identifier", "last_name", "dob"],
  rawRows: [{ id: "1", identifier: "2", last_name: "Lee", dob: "x" }],
};

/** An editor over {@link twoIds} opened on a configuration whose metadata
 * declares both `id` and `identifier` as identifiers: inference promotes only
 * one. */
function twoIdentifierEditor(): ReturnType<typeof editorFromCsv> {
  const seeded = editorFromCsv("Dana", twoIds);
  return editorWithImportedTerms(
    seeded,
    twoIds,
    seeded.seed.terms,
    seeded.seed.metadata.map((column) =>
      column.name === "identifier"
        ? { ...column, role: "identifier", isPayload: true }
        : column,
    ),
  );
}

function ledgerValue(editor: ReturnType<typeof editorFromCsv>, label: string) {
  const row = inviterLedgerRows(editor, "browser", "browser").find(
    (entry) => entry.label === label,
  );
  if (row === undefined) throw new Error(`no ledger row labeled ${label}`);
  return row;
}

/** The seed over `file` with `column` marked to send, through the columns
 * step's own disclosure edit. */
function seededSending(identity: string, file: AcquiredCsv, column: string) {
  return editorWithColumnDisclosure(
    editorFromCsv(identity, file),
    file,
    column,
    "payload",
  ).editor;
}

describe("spine derivation from the read file", () => {
  test("seeding derives default keys, and a marked column joins the send set", () => {
    // Both parties receive the results by default, so the partner's result
    // names this party's row numbers for matched records.
    const seeded = editorFromCsv("Dana Okafor", csv);
    expect(ledgerValue(seeded, "You will send").value).toBe(
      "Matched row numbers only",
    );

    const editor = seededSending("Dana Okafor", csv, "program_code");
    expect(enabledKeys(editor.draft).length).toBeGreaterThan(0);
    expect(editor.draft.identity).toBe("Dana Okafor");

    const send = ledgerValue(editor, "You will send");
    expect(send.value).toBe(
      `Matched row numbers + ${isolatedColumnName("program_code")}`,
    );

    const matchedOn = ledgerValue(editor, "Matched on");
    expect(Array.isArray(matchedOn.value)).toBe(true);
    expect((matchedOn.value as ReadonlyArray<string>)[0]).toMatch(/^1\. /);
    expect(matchedOn.count).toBe(
      `${enabledKeys(editor.draft).length} matching keys`,
    );

    expect(ledgerValue(editor, "Expires").value).toBe("1 hour after you share");
    expect(ledgerValue(editor, "Results go to").value).toBe(
      "You and your partner",
    );
    expect(ledgerValue(editor, "Agreement").muted).toBe("None");
    expect(ledgerValue(editor, "How it runs").value).toBe("Browser");
  });

  test("the send row isolates the operator's own headers", () => {
    // A header holding a right-to-left override, marked to send: the ledger
    // names it verbatim inside the isolate, which is how step 2's chips beside
    // this rail show the same set. Escaping it here would put one header two ways
    // on the one screen where the operator decides what leaves their machine.
    const bidiColumn = `notes${RLO}evil`;
    const bidiCsv: AcquiredCsv = {
      ...csv,
      columns: ["client_id", "first_name", "last_name", "dob", bidiColumn],
      rawRows: [
        {
          client_id: "1",
          first_name: "Ann",
          last_name: "Lee",
          dob: "01/02/1990",
          [bidiColumn]: "x",
        },
      ],
    };
    const editor = seededSending("Dana", bidiCsv, bidiColumn);
    const send = ledgerValue(editor, "You will send");
    expect(send.value).toBe(
      `Matched row numbers + ${isolatedColumnName(bidiColumn)}`,
    );
    expect(send.value).toContain(RLO);
  });

  test("an unmatchable file derives zero keys", () => {
    const unmatchable: AcquiredCsv = {
      ...csv,
      columns: ["program_code", "notes"],
      rawRows: [{ program_code: "A", notes: "x" }],
    };
    const editor = editorFromCsv("Dana", unmatchable);
    expect(enabledKeys(editor.draft)).toEqual([]);
    expect(ledgerValue(editor, "Matched on").muted).toBe("No keys");
  });

  test("editorReprofiled keeps the authored draft on a same-columns re-profile", () => {
    const authored = editorWithKeyEnabled(editorFromCsv("Dana", csv), 0, false);
    // A re-profile of the same file with unchanged columns: only the file facts
    // (size, rows) differ.
    const reprofiled = editorReprofiled(authored, {
      ...csv,
      sizeBytes: csv.sizeBytes + 4096,
      rowCount: 2,
    });
    expect(reprofiled.draft.keys).toEqual(authored.draft.keys);
    expect(reprofiled.draft.standardization).toEqual(
      authored.draft.standardization,
    );
    expect(reprofiled.draft.metadata).toEqual(authored.draft.metadata);
  });

  test("editorReprofiled leaves a sealed session untouched", () => {
    const sealed = sealEditor(editorFromCsv("Dana", csv));
    expect(editorReprofiled(sealed, { ...csv, sizeBytes: 1 })).toBe(sealed);
  });

  test("before a file is read, every ledger row is the placeholder", () => {
    for (const row of inviterLedgerRows(undefined, "browser", "browser")) {
      expect(row.value).toBeUndefined();
      expect(row.muted).toBeUndefined();
    }
    for (const fact of inviterRailFacts(undefined)) {
      expect(fact.fact).toBeUndefined();
    }
  });

  test("a run of an opened configuration, which sends no invitation, shows no expiry", () => {
    const labels = (
      editor: ReturnType<typeof editorFromCsv> | undefined,
      sendsInvitation?: boolean,
    ) =>
      inviterLedgerRows(
        editor,
        "webrtc",
        "server-job",
        undefined,
        undefined,
        undefined,
        sendsInvitation,
      ).map((row) => row.label);
    for (const editor of [undefined, editorFromCsv("Dana", csv)]) {
      expect(labels(editor)).toContain("Expires");
      expect(labels(editor, false)).toEqual(
        labels(editor).filter((label) => label !== "Expires"),
      );
    }
  });

  test("the narrow share bar's marked subset holds across every phase", () => {
    const marked = (rows: ReturnType<typeof inviterLedgerRows>) =>
      rows.filter((row) => row.shareBar === true).map((row) => row.label);
    const subset = ["You will send", "Matched on", "Expires"];
    expect(marked(inviterLedgerRows(undefined, "browser", "browser"))).toEqual(
      subset,
    );
    expect(
      marked(
        inviterLedgerRows(editorFromCsv("Dana", csv), "browser", "browser"),
      ),
    ).toEqual(subset);
    // Settled (outcome present): the invitation is used, so what arrived takes
    // the expiry's place.
    expect(
      marked(
        inviterLedgerRows(
          editorFromCsv("Dana", csv),
          "browser",
          "browser",
          "2026-07-08T19:32:00.000Z",
          { kind: "matched", matchedRecordCount: 3 },
        ),
      ),
    ).toEqual(["You sent", "You received", "Matched on"]);
  });

  test("the rows name the step that sets them until the terms are final", () => {
    const references = (editor: InviterEditor | undefined) =>
      inviterLedgerRows(editor, "browser", "browser").map(
        (row) => row.reference,
      );
    const editor = editorFromCsv("Dana", csv);
    const steps = [
      "Step 2",
      "Step 2",
      "Step 2",
      "Step 3",
      "Step 2",
      undefined,
      "Step 3",
    ];
    expect(references(undefined)).toEqual(steps);
    expect(references(editor)).toEqual(steps);
    expect(references(sealEditor(editor))).toEqual(steps.map(() => undefined));
  });

  test("rail facts count the derived cleaning and keys", () => {
    const editor = editorFromCsv("Dana", csv);
    const facts = inviterRailFacts(editor);
    expect(facts[0].label).toBe("Cleaning");
    expect(facts[0].fact).toMatch(/^\d+ fields?$/);
    expect(facts[1].label).toBe("Matching keys");
    expect(facts[1].fact).toBe(`${enabledKeys(editor.draft).length} keys`);
    expect(facts[2].fact).toBeUndefined();
  });
});

describe("ledger tracks step-2 edits", () => {
  test("undisclosing the sent column leaves only the matched row numbers", () => {
    const seeded = seededSending("Dana", csv, "program_code");
    const { editor } = editorWithColumnDisclosure(
      seeded,
      csv,
      "program_code",
      "ignored",
    );
    const send = ledgerValue(editor, "You will send");
    expect(send.value).toBe("Matched row numbers only");
    expect(send.muted).toBeUndefined();
  });

  test("the send row names no row numbers where the partner gets no matched results", () => {
    const seeded = editorFromCsv("Dana", csv);
    for (const editor of [
      editorWithOutputDirection(seeded, "inviter"),
      editorWithAlgorithm(seeded, "psi-c"),
    ]) {
      const send = ledgerValue(editor, "You will send");
      expect(send.value).toBeUndefined();
      expect(send.muted).toBe("Nothing - matching only");
    }
    expect(
      ledgerValue(editorWithOutputDirection(seeded, "partner"), "You will send")
        .value,
    ).toBe("Matched row numbers only");
  });

  test("the send row lists no marked column where the partner gets no matched results", () => {
    const marked = seededSending("Dana", csv, "program_code");
    const send = ledgerValue(
      editorWithOutputDirection(marked, "inviter"),
      "You will send",
    );
    expect(send.value).toBeUndefined();
    expect(send.muted).toBe("Nothing - matching only");
  });

  test("retyping a matched column reconciles the key set", () => {
    const seeded = editorFromCsv("Dana", csv);
    const before = enabledKeys(seeded.draft).length;
    const { editor } = editorWithColumnType(seeded, csv, "ssn4", "other");
    const after = enabledKeys(editor.draft).length;
    expect(after).toBeGreaterThan(0);
    expect(after).toBeLessThan(before);
    expect(ledgerValue(editor, "Matched on").value).toHaveLength(after);
    expect(inviterRailFacts(editor)[1].fact).toBe(`${after} keys`);
  });

  test("choosing an identifier demotes the previous one and reports it", () => {
    const seeded = twoIdentifierEditor();
    expect(identifierProblem(seeded.draft)).toBe(true);

    const { editor, demotedIdentifiers } = editorWithColumnDisclosure(
      seeded,
      twoIds,
      "id",
      "identifier",
    );
    expect(demotedIdentifiers).toEqual(["identifier"]);
    expect(identifierProblem(editor.draft)).toBe(false);
  });

  test("a count-only draft's receive row promises no matched rows", () => {
    // A psi-c run produces the overlap size and no result table for anyone, so
    // the row the inviter reads before minting cannot promise matched rows and
    // the partner's shared columns.
    const countOnly = editorWithAlgorithm(editorFromCsv("Dana", csv), "psi-c");
    expect(ledgerValue(countOnly, "You will receive").value).toBe(
      "How many records you have in common - no matched rows and no shared " +
        "columns",
    );
    // The identifier-revealing draft keeps the promise it can keep.
    expect(
      ledgerValue(editorFromCsv("Dana", csv), "You will receive").value,
    ).toBe("Matched rows + any columns your partner sends");
  });

  test("the receive row follows the result direction", () => {
    const seeded = editorFromCsv("Dana", csv);
    const partnerOnly = editorWithOutputDirection(seeded, "partner");
    const matched = ledgerValue(partnerOnly, "You will receive");
    expect(matched.value).toBeUndefined();
    expect(matched.muted).toBe(
      "Nothing - only your partner receives the matched results",
    );
    const counted = ledgerValue(
      editorWithAlgorithm(partnerOnly, "psi-c"),
      "You will receive",
    );
    expect(counted.value).toBeUndefined();
    expect(counted.muted).toBe(
      "Nothing - only your partner receives the count",
    );
    expect(
      ledgerValue(
        editorWithOutputDirection(seeded, "inviter"),
        "You will receive",
      ).value,
    ).toBe("Matched rows + any columns your partner sends");
    for (const label of ["You will receive", "Results go to"])
      expect(ledgerValue(partnerOnly, label).reference).toBe("Step 2");
  });

  test("a name edit relabels the identity without touching the keys", () => {
    const seeded = editorFromCsv("Dana", csv);
    const renamed = editorWithIdentity(seeded, "Riverbend County");
    expect(renamed.draft.identity).toBe("Riverbend County");
    expect(enabledKeys(renamed.draft)).toEqual(enabledKeys(seeded.draft));
  });
});

describe("display helpers", () => {
  test("lifetimeLabel phrases whole units", () => {
    expect(lifetimeLabel(3600)).toBe("1 hour after you share");
    expect(lifetimeLabel(7200)).toBe("2 hours after you share");
    expect(lifetimeLabel(86400)).toBe("1 day after you share");
    expect(lifetimeLabel(900)).toBe("15 minutes after you share");
  });

  test("fileCardMeta formats rows and size", () => {
    expect(fileCardMeta(12408, Math.round(8.4 * 1024 ** 2))).toBe(
      "12,408 rows - 8.4 MB",
    );
    expect(fileCardMeta(3, 2048)).toBe("3 rows - 2 KB");
    expect(fileCardMeta(1, 2048)).toBe("1 row - 2 KB");
  });

  test("byteSizeLabel runs to a GB rung at gigabyte scale", () => {
    expect(byteSizeLabel(2 * 1024 ** 3)).toBe("2.0 GB");
    expect(byteSizeLabel(Math.round(8.4 * 1024 ** 2))).toBe("8.4 MB");
    expect(byteSizeLabel(2048)).toBe("2 KB");
  });

  test("invitationUsable is true only before the expiry moment", () => {
    const now = new Date("2026-07-08T19:00:00.000Z");
    expect(invitationUsable("2026-07-08T19:32:00.000Z", now)).toBe(true);
    expect(invitationUsable("2026-07-08T18:32:00.000Z", now)).toBe(false);
    expect(invitationUsable(now.toISOString(), now)).toBe(false);
  });

  test("invitationUsable fails closed on an unreadable expiry moment", () => {
    const now = new Date("2026-07-08T19:00:00.000Z");
    expect(invitationUsable("not-a-date", now)).toBe(false);
  });

  test("invitationUsable refuses an absent expiry moment: a type error for a typed caller, false for an untyped one", () => {
    const now = new Date("2026-07-08T19:00:00.000Z");
    expect(
      // @ts-expect-error -- exercising the runtime guard for an untyped caller
      invitationUsable(undefined, now),
    ).toBe(false);
  });

  test("invitationUsable fails closed on an unreadable clock", () => {
    expect(
      invitationUsable("2026-07-08T19:32:00.000Z", new Date("not-a-date")),
    ).toBe(false);
  });
});

describe("review and create", () => {
  test("a fresh seed has no problems and can mint", () => {
    const editor = editorFromCsv("Dana", csv);
    expect(spineProblems(editor)).toEqual([]);
    const validation = reviewValidation(editor);
    expect(validation.canGenerate).toBe(true);
    expect(validation.terms).toBeDefined();
  });

  test("an invalid term raises a problem that targets its source", () => {
    const seeded = seededSending("Dana", csv, "program_code");
    // Sending a column to a partner that receives no results is the
    // incoherent pair validateAdvancedInvite refuses; the column table owns
    // the disclosed set, so the problem points at step 2.
    const editor = editorWithOutputDirection(seeded, "inviter");
    const problems = spineProblems(editor);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems[0].target).toBe("columns");
    expect(reviewValidation(editor).canGenerate).toBe(false);

    const resolved = editorWithOutputDirection(editor, "both");
    expect(spineProblems(resolved)).toEqual([]);
  });

  test("a key list emptied in Expert authoring asks for a key", () => {
    const seeded = editorFromCsv("Dana", csv);
    const emptied = editorWithAuthoredDraft(
      seeded,
      removeAllKeys(seeded.draft),
    );
    expect(emptied.keysAuthored).toBe(true);
    const message = "There are no linkage keys. Add a key in expert authoring.";
    const validation = reviewValidation(emptied);
    expect(validation.canGenerate).toBe(false);
    expect(validation.errors.keys).toBe(message);
    expect(spineProblems(emptied)).toContainEqual({ message, target: "keys" });
  });

  test("an agreement whose reference is blank is listed as not filled in yet", () => {
    const agreement = (reference: string, expirationDate: string) =>
      spineProblems(
        editorWithLegalAgreement(editorFromCsv("Dana", csv), {
          reference,
          purpose: "",
          expirationDate,
          expirationDateIncomplete: false,
        }),
      );
    expect(agreement(" ", "")).toMatchObject([
      { target: "agreement", notFilledIn: true },
    ]);
    const expired = agreement("MOU-2025-0042", "2000-01-01");
    expect(expired).toHaveLength(1);
    expect(expired[0].notFilledIn).toBeUndefined();
  });

  test("authored keys all turned off still ask for one turned on", () => {
    const seeded = editorFromCsv("Dana", csv);
    const allOff = editorWithAuthoredDraft(seeded, {
      ...seeded.draft,
      keys: seeded.draft.keys.map((entry) => ({ ...entry, enabled: false })),
    });
    expect(reviewValidation(allOff).errors.keys).toBe(
      "Enable at least one linkage key.",
    );
  });

  test("an empty guided key list keeps the message it had", () => {
    const unmatchable: AcquiredCsv = {
      ...csv,
      columns: ["client_id", "program_code"],
      rawRows: [{ client_id: "1", program_code: "A" }],
    };
    const guided = editorFromCsv("Dana", unmatchable);
    expect(guided.keysAuthored).toBeUndefined();
    expect(guided.draft.keys).toHaveLength(0);
    expect(reviewValidation(guided).errors.keys).toMatch(
      /^A linkage key needs a field your columns cannot supply\./,
    );
  });

  test("the two-identifier conflict is a problem targeting step 2", () => {
    const problems = spineProblems(twoIdentifierEditor());
    expect(
      problems.some(
        (problem) =>
          problem.message === "Choose a single record identifier" &&
          problem.target === "columns",
      ),
    ).toBe(true);
  });

  test("terms are immutable after create seals the session", () => {
    const sealedEditor = sealEditor(editorFromCsv("Dana", csv));
    expect(
      editorWithColumnDisclosure(sealedEditor, csv, "program_code", "ignored")
        .editor,
    ).toBe(sealedEditor);
    expect(editorWithColumnType(sealedEditor, csv, "dob", "other").editor).toBe(
      sealedEditor,
    );
    expect(editorWithIdentity(sealedEditor, "Other")).toBe(sealedEditor);
    expect(editorWithLifetime(sealedEditor, 86400)).toBe(sealedEditor);
    expect(editorWithOutputDirection(sealedEditor, "inviter")).toBe(
      sealedEditor,
    );
    expect(resetToRecommended(sealedEditor, csv)).toBe(sealedEditor);
  });

  test("check-your-answers restates the proposal with change targets", () => {
    const editor = editorWithLifetime(
      seededSending("Dana Okafor", csv, "program_code"),
      86400,
    );
    const rows = answersRows(editor, csv);
    const byLabel = new Map(rows.map((row) => [row.label, row]));
    expect(byLabel.get("Your name or agency")?.value).toBe("Dana Okafor");
    expect(byLabel.get("Your name or agency")?.changeTarget).toBe("file");
    expect(byLabel.get("Your file")?.value).toBe("clients.csv - 1 row");
    expect(byLabel.get("Columns shared")?.value).toBe(
      isolatedColumnName("program_code"),
    );
    expect(byLabel.get("Columns shared")?.changeTarget).toBe("columns");
    expect(byLabel.get("Cleaning")?.value).toMatch(
      /^\d+ fields?, filled in from your file$/,
    );
    expect(byLabel.get("Duplicate matches")?.value).toBe(
      "No more than one of your records matches one partner record",
    );
    expect(byLabel.get("Duplicate matches")?.changeTarget).toBe("keys");
    expect(byLabel.get("Matching keys")?.value).toMatch(
      /^\d+ keys?, tried in order$/,
    );
    expect(byLabel.get("Matching keys")?.changeTarget).toBe("keys");
    expect(byLabel.get("Matching method")?.value).toBe(
      "Reveal the matched identifiers (standard)",
    );
    expect(byLabel.get("Matching method")?.changeTarget).toBe("columns");
    expect(byLabel.get("Results go to")?.value).toBe("You and your partner");
    expect(byLabel.get("Results go to")?.changeTarget).toBe("columns");
  });

  test("check-your-answers restates no setting of its own step but a signed receipt", () => {
    const editor = editorFromCsv("Dana Okafor", csv);
    const unsigned = answersRows(editor, csv).map((row) => row.label);
    expect(unsigned).not.toContain("Invitation duration");
    expect(unsigned).not.toContain("How it runs");
    expect(unsigned).not.toContain("Signed receipt");

    const signed = answersRows(editor, csv, { signsReceipt: true });
    expect(signed.map((row) => row.label)).toEqual([
      ...unsigned,
      "Signed receipt",
    ]);
    const row = rowOf(signed, "Signed receipt");
    expect(row.value).toBe("On");
    expect(row.changeTarget).toBeUndefined();
    expect(statements(row)).toEqual([
      "You and your partner both sign it. The exchange stops if your partner does not sign.",
    ]);
  });

  test("check-your-answers says when several records can match and when the cleaning was edited", () => {
    const editor = editorFromCsv("Dana", csv);
    const [first, ...others] = editor.draft.standardization;
    const edited = {
      ...editor,
      draft: {
        ...editor.draft,
        deduplicate: true,
        standardization: [{ ...first, steps: [] }, ...others],
      },
    };
    const rows = answersRows(edited, csv);
    expect(rowOf(rows, "Duplicate matches").value).toBe(
      "Several of your records can match one partner record",
    );
    expect(rowOf(rows, "Cleaning").value).toMatch(/^\d+ fields?, set by you$/);
  });

  test("leaving a column out, or sending it, does not read as cleaning of one's own", () => {
    const cleaningOf = (editor: InviterEditor) =>
      rowOf(answersRows(editor, csv), "Cleaning").value;
    const seeded = editorFromCsv("Dana", csv);
    const fields = seeded.draft.standardization.length;
    expect(cleaningOf(seeded)).toBe(
      `${fields} fields, filled in from your file`,
    );
    for (const use of ["ignored", "payload"] as const)
      expect(
        cleaningOf(editorWithColumnDisclosure(seeded, csv, "dob", use).editor),
      ).toBe(`${fields - 1} fields, filled in from your file`);
    for (const change of [{ maxPeoplePerValue: 40 }, { steps: [] }])
      expect(
        cleaningOf({
          ...seeded,
          draft: {
            ...seeded.draft,
            standardization: seeded.draft.standardization.map((entry) =>
              entry.output === "first_name" ? { ...entry, ...change } : entry,
            ),
          },
        }),
      ).toBe(`${fields} fields, set by you`);
  });

  test("the answers and the summary name no sent column where only the inviter receives results", () => {
    const editor = editorWithOutputDirection(
      seededSending("Dana Okafor", csv, "program_code"),
      "inviter",
    );
    expect(rowOf(answersRows(editor, csv), "Columns shared")).toMatchObject({
      value: "None",
      mono: false,
    });
    expect(
      inviterLedgerRows(editor, "browser", "browser").find(
        ({ label }) => label === "You will send",
      )?.muted,
    ).toBe(NOTHING_SENT_BUT_MATCHING);
  });

  test("check-your-answers states no legal agreement as optional, and the three values of an attached one", () => {
    const editor = editorFromCsv("Dana", csv);
    const none = rowOf(answersRows(editor, csv), "Legal agreement");
    expect(none.value).toBe(NO_LEGAL_AGREEMENT);
    expect(none.mono).toBeFalsy();
    expect(none.changeTarget).toBe("agreement");

    const attached = editorWithLegalAgreement(editor, {
      reference: "MOU-2025-0042",
      purpose: "Program evaluation",
      expirationDate: "2027-01-01",
      expirationDateIncomplete: false,
    });
    const agreementRows = (edited: typeof editor) =>
      answersRows(edited, csv)
        .filter(({ changeTarget }) => changeTarget === "agreement")
        .map(({ label, value }) => [label, value]);
    expect(agreementRows(attached)).toEqual([
      ["Agreement reference", "MOU-2025-0042"],
      ["Stated purpose", "Program evaluation"],
      ["Agreement valid through", "2027-01-01"],
    ]);

    const referenceAlone = editorWithLegalAgreement(editor, {
      reference: "MOU-2025-0042",
      purpose: "",
      expirationDate: "",
      expirationDateIncomplete: false,
    });
    expect(agreementRows(referenceAlone)).toEqual([
      ["Agreement reference", "MOU-2025-0042"],
      ["Stated purpose", LEGAL_AGREEMENT_FIELD_NOT_STATED],
      ["Agreement valid through", LEGAL_AGREEMENT_FIELD_NOT_STATED],
    ]);
  });

  test("check-your-answers restates a count-only method", () => {
    const editor = editorWithAlgorithm(editorFromCsv("Dana", csv), "psi-c");
    const row = answersRows(editor, csv).find(
      (entry) => entry.label === "Matching method",
    );
    expect(row?.value).toBe("Count only");
  });

  test("check-your-answers states no count-only sentence, strategy note or condition for one psi key", () => {
    const editor = editorWithKeyed(editorFromCsv("Dana", csv), (draft) =>
      addElement(addKey(removeAllKeys(draft), "first_name"), 0, "last_name"),
    );
    const rows = answersRows(editor, csv);
    expect(rows.flatMap((row) => row.notes ?? [])).toEqual([]);
    expect(rowOf(rows, "How keys are tried").value).toBe("One key at a time");
    expect(rowOf(rows, "Matching keys").value).toBe("1 key, tried in order");
  });

  test.each(["psi", "psi-c"] as const)(
    "check-your-answers states the %s missing-field condition under the keys",
    (algorithm) => {
      const editor = conditionKeysEditor(algorithm);
      const notes = rowOf(answersRows(editor, csv), "Matching keys").notes;
      const keyName = buildAdvancedTerms(editor.draft).linkageKeys[1].name;
      expect(notes).toEqual([
        {
          statement: missingFieldConditionStatement("date of birth", algorithm),
          keyNames: [keyName],
        },
      ]);
    },
  );

  test.each(["both", "inviter"] as const)(
    "check-your-answers states one count-only sentence for several psi-c keys (%s)",
    (direction) => {
      const editor = editorWithOutputDirection(
        conditionKeysEditor("psi-c"),
        direction,
      );
      expect(validateAdvancedInvite(editor.draft, editor.seed).errors).toEqual(
        {},
      );
      const rows = answersRows(editor, csv);
      expect(statements(rowOf(rows, "Matching method"))).toEqual([
        COUNT_ONLY_DISCLOSURE_STATEMENT,
      ]);
      expect(statements(rowOf(rows, "Results go to"))).toEqual([]);
      expect(rowOf(rows, "Columns shared").value).toBe("None");
      expect(statements(rowOf(rows, "How keys are tried"))).toEqual([]);
    },
  );

  test("check-your-answers states the single-pass note the partner reads", () => {
    const editor = editorWithLinkageStrategy(
      conditionKeysEditor("psi"),
      "single-pass",
    );
    const rows = answersRows(editor, csv);
    expect(rowOf(rows, "How keys are tried").value).toBe("All keys at once");
    expect(statements(rowOf(rows, "How keys are tried"))).toEqual([
      SINGLE_PASS_TERMS_STATEMENT,
    ]);
    expect(rowOf(rows, "Matching keys").value).toBe("2 keys");
    expect(statements(rowOf(rows, "Matching method"))).toEqual([]);
  });

  test("check-your-answers states that single-pass changes nothing on psi-c terms", () => {
    const editor = editorWithLinkageStrategy(
      conditionKeysEditor("psi-c"),
      "single-pass",
    );
    const rows = answersRows(editor, csv);
    expect(rowOf(rows, "How keys are tried").value).toBe("All keys at once");
    expect(statements(rowOf(rows, "How keys are tried"))).toEqual([
      COUNT_ONLY_DECLARED_STRATEGY_STATEMENT,
    ]);
    expect(rowOf(rows, "Matching keys").value).toBe("2 keys, tried in order");
  });

  test("check-your-answers states no strategy note for psi-c terms naming cascade", () => {
    const rows = answersRows(conditionKeysEditor("psi-c"), csv);
    expect(rowOf(rows, "How keys are tried").value).toBe("One key at a time");
    expect(statements(rowOf(rows, "How keys are tried"))).toEqual([]);
  });

  test("a result-direction problem points at Matching & sharing", () => {
    const editor = editorWithOutputDirection(
      editorWithDeduplicate(editorFromCsv("Dana", csv), true),
      "partner",
    );
    const problem = spineProblems(editor).find((entry) =>
      entry.message.includes("Who receives the matched results"),
    );
    expect(problem?.target).toBe("columns");
  });

  test("a minted expiry replaces the relative lifetime in the ledger", () => {
    const editor = editorFromCsv("Dana", csv);
    const rows = inviterLedgerRows(
      editor,
      "browser",
      "browser",
      "2026-07-08T19:32:00.000Z",
    );
    const expires = rows.find((row) => row.label === "Expires");
    expect(expires?.value).toContain("July 8, 2026");
  });
});

// The create gate is stated twice on the step -- the line under the button and
// the live-region sentence beside it -- so each case below reads both. A gate
// named in one place and silent in the other is the failure this covers: it
// leaves a disabled button under a line that says the step is ready.
describe("the create gate and the two sentences that state it", () => {
  // The divergence gate's own sentence, taken from the model that composes it
  // rather than written twice: the step shows it verbatim, so what matters here
  // is that both surfaces speak it and no shorter line replaces it.
  const DIVERGENCE_STATEMENT = signingIdentityDivergence(
    {
      mode: "certificate",
      retentionDisposition: "",
      maxAgeEnabled: false,
      maxAgeDays: 90,
      ownFingerprint: `${"B".repeat(42)}A`,
      boundIdentity: "County Registrar",
    },
    "Agency A",
  );
  if (DIVERGENCE_STATEMENT === undefined)
    throw new Error("the diverging draft above states no divergence");
  const RUN_WITHHELD =
    "The console cannot run a webrtc configuration opened from your " +
    "folder.";
  const TRANSPORT_UNAVAILABLE = transportChooserCopy(
    true,
    true,
    true,
    false,
    {},
    "sftp",
  ).filedropDescription;
  const HOSTED_SFTP_HELD: HeldReason = {
    line: "Set the SFTP relay above to create the invitation.",
    kind: "waiting",
  };
  const CONFIGURATION_BUSY = "Wait until the console is done.";
  const clearGates: InviterCreateGates = {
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

  /** One gate raised on its own, with the sentence each surface then shows.
   * `gate` names the field it raises, so the coverage test below can hold the
   * cases to the interface. */
  const cases: ReadonlyArray<{
    gate: keyof InviterCreateGates;
    gates: InviterCreateGates;
    statusLine: string;
    announcement: string;
  }> = [
    {
      gate: "runWithheld",
      gates: { ...clearGates, runWithheld: RUN_WITHHELD },
      statusLine: RUN_WITHHELD,
      announcement: RUN_WITHHELD,
    },
    {
      gate: "configurationBusy",
      gates: { ...clearGates, configurationBusy: CONFIGURATION_BUSY },
      statusLine: CONFIGURATION_BUSY,
      announcement: CONFIGURATION_BUSY,
    },
    {
      gate: "transportUnavailable",
      gates: { ...clearGates, transportUnavailable: TRANSPORT_UNAVAILABLE },
      statusLine: TRANSPORT_UNAVAILABLE,
      announcement: TRANSPORT_UNAVAILABLE,
    },
    {
      gate: "offlineBlocked",
      gates: { ...clearGates, offlineBlocked: true },
      statusLine: OFFLINE_EXCHANGE_REASON,
      announcement: OFFLINE_EXCHANGE_REASON,
    },
    {
      gate: "connectionIncomplete",
      gates: { ...clearGates, connectionIncomplete: true },
      statusLine: "Set up the SFTP connection above to continue.",
      announcement: "Set up the SFTP connection above before you can create.",
    },
    {
      gate: "hostedSftpHeld",
      gates: { ...clearGates, hostedSftpHeld: HOSTED_SFTP_HELD },
      statusLine: HOSTED_SFTP_HELD.line,
      announcement: HOSTED_SFTP_HELD.line,
    },
    {
      gate: "coordinationServerHeld",
      gates: {
        ...clearGates,
        coordinationServerHeld: COORDINATION_SERVER_MISSING,
      },
      statusLine: COORDINATION_SERVER_MISSING,
      announcement: COORDINATION_SERVER_MISSING,
    },
    {
      gate: "connectionSettingsBlocked",
      gates: { ...clearGates, connectionSettingsBlocked: true },
      statusLine: "Resolve the connection settings above to continue.",
      announcement:
        "Resolve the connection settings above before you can create.",
    },
    {
      gate: "allowedRelaysBlocked",
      gates: { ...clearGates, allowedRelaysBlocked: true },
      statusLine: "Resolve the allowed relays above to continue.",
      announcement: "Resolve the allowed relays above before you can create.",
    },
    {
      gate: "splitDirectoryProblem",
      gates: {
        ...clearGates,
        splitDirectoryProblem: SPLIT_RENDEZVOUS_RETAIN_REQUIREMENT,
      },
      statusLine: SPLIT_RENDEZVOUS_RETAIN_REQUIREMENT,
      announcement: SPLIT_RENDEZVOUS_RETAIN_REQUIREMENT,
    },
    {
      gate: "exchangeFilesProblems",
      gates: { ...clearGates, exchangeFilesProblems: ["Say why."] },
      statusLine:
        "Resolve the file-handling settings above to continue. The problem: Say why.",
      announcement:
        "Resolve the file-handling settings above before you can create. The problem: Say why.",
    },
    {
      gate: "connectionTuningProblems",
      gates: { ...clearGates, connectionTuningProblems: ["Say why."] },
      statusLine:
        "Resolve the connection-tuning settings above to continue. The problem: Say why.",
      announcement:
        "Resolve the connection-tuning settings above before you can create. The problem: Say why.",
    },
    {
      gate: "runDiagnosticsProblems",
      gates: { ...clearGates, runDiagnosticsProblems: ["Say why."] },
      statusLine:
        "Resolve the diagnostics-and-recovery settings above to continue. The problem: Say why.",
      announcement:
        "Resolve the diagnostics-and-recovery settings above before you can create. The problem: Say why.",
    },
    {
      gate: "receiptsProblems",
      gates: { ...clearGates, receiptsProblems: ["Say why."] },
      statusLine:
        "Resolve the receipts-and-record-keeping settings above to continue. The problem: Say why.",
      announcement:
        "Resolve the receipts-and-record-keeping settings above before you can create. The problem: Say why.",
    },
    {
      gate: "openedRelayBlocked",
      gates: { ...clearGates, openedRelayBlocked: true },
      statusLine: "Correct the relay settings above to continue.",
      announcement: "Correct the relay settings above before you can create.",
    },
    {
      gate: "otherSettingsBlocked",
      gates: { ...clearGates, otherSettingsBlocked: true },
      statusLine:
        "Correct the other settings in alcove.yaml above to continue.",
      announcement:
        "Correct the other settings in alcove.yaml above before you can create.",
    },
    {
      gate: "signingIdentityDivergence",
      gates: {
        ...clearGates,
        signingIdentityDivergence: DIVERGENCE_STATEMENT,
      },
      statusLine: DIVERGENCE_STATEMENT,
      announcement: DIVERGENCE_STATEMENT,
    },
    {
      gate: "problemCount",
      gates: { ...clearGates, problemCount: 1 },
      statusLine: "Resolve the problem above to continue.",
      announcement: "A problem above must be resolved before you can create.",
    },
  ];

  test.each(cases)(
    "$gate names itself under the button and in the announcement",
    ({ gates, statusLine, announcement }) => {
      const status = inviterCreateStatus(gates);
      expect(status.ready).toBe(false);
      expect(status.statusLine).toBe(statusLine);
      expect(status.announcement).toBe(announcement);
    },
  );

  const heldKind = (gates: Partial<InviterCreateGates>) => {
    const status = inviterCreateStatus({ ...clearGates, ...gates });
    return status.ready ? undefined : status.kind;
  };

  test.each<[string, Partial<InviterCreateGates>]>([
    ["the SFTP relay or a field", { hostedSftpHeld: HOSTED_SFTP_HELD }],
    ["the SFTP connection", { connectionIncomplete: true }],
    [
      "the coordination server",
      { coordinationServerHeld: COORDINATION_SERVER_MISSING },
    ],
    ["the internet", { offlineBlocked: true }],
    ["the configuration file", { configurationBusy: CONFIGURATION_BUSY }],
    ["the signing key", { receiptsProblems: [NO_SIGNING_IDENTITY_PROBLEM] }],
    [
      "the signing key being made",
      { signingIdentityDivergence: MAKING_SIGNING_KEY },
    ],
    ["a value not filled in", { problemCount: 1, problemsNotFilledIn: true }],
  ])("waits for %s", (_, gates) => {
    expect(heldKind(gates)).toBe("waiting");
  });

  test.each<[string, Partial<InviterCreateGates>]>([
    [
      "a connection value",
      { hostedSftpHeld: { ...HOSTED_SFTP_HELD, kind: "refused" } },
    ],
    ["a problem", { problemCount: 1 }],
    [
      "one refused card beside one not filled in",
      { receiptsProblems: [NO_SIGNING_IDENTITY_PROBLEM, "Say why."] },
    ],
    ["the signing key", { signingIdentityDivergence: DIVERGENCE_STATEMENT }],
    ["the relay settings", { openedRelayBlocked: true }],
  ])("says %s was refused", (_, gates) => {
    expect(heldKind(gates)).toBe("refused");
  });

  test("every gate the step holds is covered above", () => {
    expect(new Set(cases.map((one) => one.gate))).toEqual(
      new Set(Object.keys(clearGates)),
    );
  });

  test("clear gates report ready in both places, and enable the create", () => {
    const status = inviterCreateStatus(clearGates);
    expect(status.ready).toBe(true);
    expect(status.statusLine).toBe("Ready to create.");
    expect(status.announcement).toBe("Ready to create the invitation.");
  });

  test("the console's Run speaks of running, in both places", () => {
    const ready = inviterCreateStatus(clearGates, "start");
    expect(ready.statusLine).toBe("Ready to start.");
    expect(ready.announcement).toBe("Ready to start the exchange.");
    expect(
      inviterCreateStatus(
        { ...clearGates, receiptsProblems: ["Say why."] },
        "start",
      ).announcement,
    ).toBe(
      "Resolve the receipts-and-record-keeping settings above before you can start the exchange. The problem: Say why.",
    );
    expect(
      inviterCreateStatus({ ...clearGates, problemCount: 2 }, "start")
        .announcement,
    ).toBe(
      "2 problems above must be resolved before you can start the exchange.",
    );
    for (const { gates, announcement } of cases)
      if (announcement.includes(" before you can create."))
        expect(inviterCreateStatus(gates, "start").announcement).toBe(
          announcement.replace("create.", "start the exchange."),
        );
  });

  test("several outstanding problems are counted, one is not", () => {
    const many = inviterCreateStatus({ ...clearGates, problemCount: 3 });
    expect(many.statusLine).toBe("Resolve the 3 problems above to continue.");
    expect(many.announcement).toBe(
      "3 problems above must be resolved before you can create.",
    );
  });

  test("both sentences give the first problem in the words it is listed in", () => {
    const firstProblem = "Choose at least one matching key.";
    const one = inviterCreateStatus({
      ...clearGates,
      problemCount: 1,
      firstProblem,
    });
    expect(one.statusLine).toBe(
      `Resolve the problem above to continue. The problem: ${firstProblem}`,
    );
    expect(one.announcement).toBe(
      `A problem above must be resolved before you can create. The problem: ${firstProblem}`,
    );
    const two = inviterCreateStatus({
      ...clearGates,
      problemCount: 2,
      firstProblem,
    });
    expect(two.statusLine).toBe(
      `Resolve the 2 problems above to continue. The first: ${firstProblem}`,
    );
    expect(two.announcement).toBe(
      `2 problems above must be resolved before you can create. The first: ${firstProblem}`,
    );
  });

  test("a withheld run speaks ahead of every other gate", () => {
    const status = inviterCreateStatus({
      ...clearGates,
      runWithheld: RUN_WITHHELD,
      offlineBlocked: true,
      problemCount: 2,
    });
    expect(status.ready).toBe(false);
    expect(status.statusLine).toBe(RUN_WITHHELD);
    expect(status.announcement).toBe(RUN_WITHHELD);
  });

  test("offline speaks ahead of the settings no edit here can outrun", () => {
    const status = inviterCreateStatus({
      ...clearGates,
      offlineBlocked: true,
      runDiagnosticsProblems: ["Say why."],
      problemCount: 2,
    });
    expect(status.statusLine).toBe(OFFLINE_EXCHANGE_REASON);
    expect(status.announcement).toBe(OFFLINE_EXCHANGE_REASON);
  });

  test("a blocked card speaks ahead of the spine problems listed elsewhere", () => {
    const status = inviterCreateStatus({
      ...clearGates,
      runDiagnosticsProblems: ["Say why."],
      problemCount: 2,
    });
    expect(status.statusLine).toBe(
      "Resolve the diagnostics-and-recovery settings above to continue. The problem: Say why.",
    );
  });
});

describe("inviter cleaning attention", () => {
  // A silent-empty rate: the field's transform produced a key for zero rows over
  // a non-empty file (produced 0, total > 0, computable) -- the collapse the
  // full-CSV sweep exists to catch.
  function collapsed(output: string, input: string): FieldValueCoverage {
    return {
      output,
      input,
      total: 10,
      produced: 0,
      rate: 0,
      unavailable: false,
    };
  }
  // A field that produces a value for every row -- no collapse.
  function covered(output: string, input: string): FieldValueCoverage {
    return {
      output,
      input,
      total: 10,
      produced: 10,
      rate: 1,
      unavailable: false,
    };
  }

  test("no file raises no attention and no coverage problems", () => {
    const attention = inviterCleaningAttention(undefined, new Map(), false);
    expect(attention.needsAttention).toBe(false);
    expect(attention.railValue).toBeUndefined();
    expect(cleaningCoverageProblems(undefined, new Map())).toEqual([]);
  });

  test("a null (pending) rate map raises nothing", () => {
    const editor = editorFromCsv("Dana", csv);
    const attention = inviterCleaningAttention(editor, null, false);
    expect(attention.needsAttention).toBe(false);
    expect(attention.failingFieldCount).toBe(0);
    expect(attention.railValue).toBeUndefined();
    expect(cleaningCoverageProblems(editor, null)).toEqual([]);
  });

  test("fully-covered rates raise nothing", () => {
    const editor = editorFromCsv("Dana", csv);
    const rates = new Map(
      editor.draft.standardization.map((t) => [
        t.output,
        covered(t.output, t.input),
      ]),
    );
    const attention = inviterCleaningAttention(editor, rates, false);
    expect(attention.needsAttention).toBe(false);
    expect(attention.railValue).toBeUndefined();
    expect(cleaningCoverageProblems(editor, rates)).toEqual([]);
  });

  test("a silent-empty field raises attention with the failing-field count", () => {
    const editor = editorFromCsv("Dana", csv);
    const rates = new Map<string, FieldValueCoverage>([
      ["date_of_birth", collapsed("date_of_birth", "dob")],
    ]);
    const attention = inviterCleaningAttention(editor, rates, false);
    expect(attention.needsAttention).toBe(true);
    expect(attention.failingFieldCount).toBe(1);
    expect(attention.railValue).toBe("1 field failing");
  });

  test("the coverage problem names the field's safe label and links to cleaning", () => {
    const editor = editorFromCsv("Dana", csv);
    const rates = new Map<string, FieldValueCoverage>([
      ["date_of_birth", collapsed("date_of_birth", "dob")],
    ]);
    const problems = cleaningCoverageProblems(editor, rates);
    expect(problems).toEqual([
      {
        key: "date_of_birth",
        message: 'Cleaning: "Date of birth" produces no value in any row',
        target: "cleaning",
      },
    ]);
  });

  test("every failing field gets its own problem entry", () => {
    const editor = editorFromCsv("Dana", csv);
    const rates = new Map<string, FieldValueCoverage>([
      ["first_name", collapsed("first_name", "first_name")],
      ["last_name", collapsed("last_name", "last_name")],
    ]);
    const attention = inviterCleaningAttention(editor, rates, false);
    expect(attention.failingFieldCount).toBe(2);
    expect(attention.railValue).toBe("2 fields failing");
    const problems = cleaningCoverageProblems(editor, rates);
    expect(problems.map((problem) => problem.message)).toEqual([
      'Cleaning: "First name" produces no value in any row',
      'Cleaning: "Last name" produces no value in any row',
    ]);
  });

  test("same-typed failing fields each get an entry, told apart by column", () => {
    // Two first_name-typed fields: retype a spare column into matching, then
    // the expert add-field affordance binds the second field to it.
    const nicknamed: AcquiredCsv = {
      ...csv,
      rawRows: [{ ...csv.rawRows[0], nickname: "Annie" }],
      columns: [...csv.columns, "nickname"],
    };
    const retyped = editorWithColumnType(
      editorFromCsv("Dana", nicknamed),
      nicknamed,
      "nickname",
      "first_name",
    ).editor;
    const matched = editorWithColumnDisclosure(
      retyped,
      nicknamed,
      "nickname",
      "match",
    ).editor;
    const added = editorWithFieldAdded(matched, "first_name");
    expect(
      added.draft.standardization.some(
        (transformation) => transformation.input === "nickname",
      ),
    ).toBe(true);
    // A run stops over the added field only where a key reads it.
    const editor = {
      ...added,
      draft: {
        ...added.draft,
        keys: [
          ...added.draft.keys,
          {
            enabled: true,
            key: {
              name: "Nickname",
              elements: [{ field: "first_name_2" }],
            },
          },
        ],
      },
    };

    const bothFailing = new Map<string, FieldValueCoverage>([
      ["first_name", collapsed("first_name", "first_name")],
      ["first_name_2", collapsed("first_name_2", "nickname")],
    ]);
    expect(
      inviterCleaningAttention(editor, bothFailing, false).failingFieldCount,
    ).toBe(2);
    const problems = cleaningCoverageProblems(editor, bothFailing);
    expect(problems.map((problem) => problem.message)).toEqual([
      'Cleaning: "First name" (from first_name) produces no value in any row',
      'Cleaning: "First name" (from nickname) produces no value in any row',
    ]);
    // The render keys stay distinct even if the messages ever collide (two
    // same-typed fields rebound to one column).
    expect(new Set(problems.map((problem) => problem.key)).size).toBe(2);

    // One failing field of a duplicated type still names its column: the
    // ambiguity is about what was authored, not about what failed.
    const oneFailing = new Map<string, FieldValueCoverage>([
      ["first_name_2", collapsed("first_name_2", "nickname")],
    ]);
    expect(
      cleaningCoverageProblems(editor, oneFailing).map(
        (problem) => problem.message,
      ),
    ).toEqual([
      'Cleaning: "First name" (from nickname) produces no value in any row',
    ]);
  });

  test("attention clears when the pipeline recovers", () => {
    const editor = editorFromCsv("Dana", csv);
    const failing = new Map<string, FieldValueCoverage>([
      ["date_of_birth", collapsed("date_of_birth", "dob")],
    ]);
    expect(
      inviterCleaningAttention(editor, failing, false).needsAttention,
    ).toBe(true);
    const recovered = new Map<string, FieldValueCoverage>([
      ["date_of_birth", covered("date_of_birth", "dob")],
    ]);
    const attention = inviterCleaningAttention(editor, recovered, false);
    expect(attention.needsAttention).toBe(false);
    expect(attention.railValue).toBeUndefined();
    expect(cleaningCoverageProblems(editor, recovered)).toEqual([]);
  });

  test("the Cleaning rail fact turns amber only while a field is failing", () => {
    const editor = editorFromCsv("Dana", csv);
    const plain = inviterRailFacts(editor)[0];
    expect(plain.label).toBe("Cleaning");
    expect(plain.tone).toBeUndefined();
    expect(plain.fact).toMatch(/^\d+ fields?$/);

    const rates = new Map<string, FieldValueCoverage>([
      ["date_of_birth", collapsed("date_of_birth", "dob")],
    ]);
    const attention = inviterCleaningAttention(editor, rates, false);
    const amber = inviterRailFacts(editor, attention)[0];
    expect(amber.tone).toBe("attention");
    expect(amber.fact).toBe("1 field failing");
  });

  test("an unavailable sweep shows a distinct rail fact, not the plain count", () => {
    const editor = editorFromCsv("Dana", csv);
    const attention = inviterCleaningAttention(editor, null, true);
    expect(attention.needsAttention).toBe(true);
    expect(attention.failingFieldCount).toBe(0);
    expect(attention.railValue).toBe("Coverage unavailable");
    const fact = inviterRailFacts(editor, attention)[0];
    expect(fact.tone).toBe("attention");
    expect(fact.fact).toBe("Coverage unavailable");
  });

  test("an unavailable sweep with no file raises no attention", () => {
    const attention = inviterCleaningAttention(undefined, null, true);
    expect(attention.needsAttention).toBe(false);
    expect(attention.railValue).toBeUndefined();
  });
});

describe("transport choice", () => {
  function transportRow<T extends { label: string }>(
    rows: ReadonlyArray<T>,
  ): T {
    const row = rows.find((entry) => entry.label === "How it runs");
    if (row === undefined) throw new Error("no How it runs row");
    return row;
  }

  test("an unpicked transport leaves the editor unset", () => {
    expect(editorFromCsv("Dana", csv).transport).toBeUndefined();
  });

  test.each([
    {
      transport: "browser",
      runMode: "browser",
      ledger: "Browser",
      cli: false,
    },
    {
      transport: "sftp",
      runMode: "browser",
      ledger: "SFTP, in this browser",
      cli: true,
    },
    {
      transport: "sftp",
      runMode: "save-file",
      ledger: "SFTP (command-line tool)",
      cli: true,
    },
    {
      transport: "sftp",
      runMode: "server-job",
      ledger: "SFTP",
      cli: true,
    },
    {
      transport: "filedrop",
      runMode: "save-file",
      ledger: "Shared folder (command-line tool)",
      cli: true,
    },
    {
      transport: "webrtc",
      runMode: "server-job",
      ledger: "WebRTC",
      cli: false,
    },
    {
      transport: "filedrop",
      runMode: "server-job",
      ledger: "Shared folder",
      cli: true,
    },
  ] satisfies Array<{
    transport: Transport;
    runMode: TransportRunMode;
    ledger: string;
    cli: boolean;
  }>)(
    "choosing $transport run as $runMode names it in the ledger",
    ({ transport, runMode, ledger, cli }) => {
      const editor = editorWithTransport(editorFromCsv("Dana", csv), transport);
      expect(editor.transport).toBe(transport);
      expect(isCliTransport(transport)).toBe(cli);
      expect(
        transportRow(inviterLedgerRows(editor, transport, runMode)).value,
      ).toBe(ledger);
    },
  );

  test("the row names the transport it is given over an unset editor", () => {
    const editor = editorFromCsv("Dana", csv);
    expect(
      transportRow(inviterLedgerRows(editor, "filedrop", "save-file")).value,
    ).toBe("Shared folder (command-line tool)");
  });

  test("a sealed session refuses the transport mutator", () => {
    const sealed = sealEditor(editorFromCsv("Dana", csv));
    expect(editorWithTransport(sealed, "sftp")).toBe(sealed);
  });
});

describe("availableTransports matrix", () => {
  function optionByTransport(
    consoleBuild: boolean,
    remotes: boolean,
    rendezvous: boolean,
  ) {
    return new Map(
      availableTransports(consoleBuild, remotes, rendezvous).options.map(
        (option) => [option.transport, option],
      ),
    );
  }

  test("hosted offers all three, none disabled, SFTP in the tab, defaulting to browser", () => {
    for (const remotes of [false, true]) {
      const available = availableTransports(false, remotes, false);
      expect(available.defaultTransport).toBe("browser");
      const byTransport = optionByTransport(false, remotes, false);
      expect(byTransport.get("browser")).toMatchObject({
        disabled: false,
        runMode: "browser",
      });
      expect(byTransport.get("sftp")).toMatchObject({
        disabled: false,
        runMode: "browser",
      });
      expect(byTransport.get("filedrop")).toMatchObject({
        disabled: false,
        runMode: "save-file",
      });
    }
  });

  test("console disables Browser, runs SFTP and filedrop here, defaults to SFTP", () => {
    const available = availableTransports(true, true, true);
    expect(available.defaultTransport).toBe("sftp");
    const byTransport = optionByTransport(true, true, true);
    // Browser is offered (never removed) but disabled: its in-tab exchange is out
    // of scope on the console.
    expect(byTransport.get("browser")).toBeDefined();
    expect(byTransport.get("browser")).toMatchObject({
      disabled: true,
    });
    // A configured connection runs here with no authoring pending.
    expect(byTransport.get("sftp")).toMatchObject({
      disabled: false,
      runMode: "server-job",
      authoringRequired: false,
    });
    // With a rendezvous mount the console filedrop card runs here as a server job.
    expect(byTransport.get("filedrop")).toMatchObject({
      disabled: false,
      runMode: "server-job",
    });
  });

  test("console without a rendezvous mount disables the filedrop card", () => {
    const byTransport = optionByTransport(true, true, false);
    expect(byTransport.get("filedrop")).toMatchObject({ disabled: true });
  });

  test("console with an unconfigured sftp offers authoring, still runs here", () => {
    // The silent save-a-file degrade is gone: the card is offered to run here with
    // authoringRequired set, not disabled and not routed to save-a-file.
    const byTransport = optionByTransport(true, false, false);
    expect(byTransport.get("sftp")).toMatchObject({
      disabled: false,
      runMode: "server-job",
      authoringRequired: true,
    });
  });

  test("an opened sftp configuration runs here with no connection authored", () => {
    const byTransport = new Map(
      availableTransports(true, false, false, false, "sftp").options.map(
        (option) => [option.transport, option],
      ),
    );
    expect(byTransport.get("sftp")).toMatchObject({
      disabled: false,
      runMode: "server-job",
      authoringRequired: false,
    });
  });

  test("an opened sftp configuration runs here whatever the save-a-file preference holds", () => {
    const sftp = availableTransports(
      true,
      false,
      false,
      true,
      "sftp",
    ).options.find((option) => option.transport === "sftp");
    expect(sftp).toMatchObject({
      runMode: "server-job",
      authoringRequired: false,
    });
    expect(
      transportChooserCopy(true, false, false, true, {}, "sftp")
        .sftpDescription,
    ).toContain("Runs the alcove.yaml you opened here");
  });

  test("no fork control on the console profile: no card saves a file for the command-line tool, whatever the save-a-file preference holds", () => {
    for (const sftpConfigured of [false, true])
      for (const rendezvous of [false, true]) {
        const available = availableTransports(
          true,
          sftpConfigured,
          rendezvous,
          true,
        );
        for (const option of available.options)
          expect(option.runMode).not.toBe("save-file");
        expect(
          available.options.find((option) => option.transport === "sftp"),
        ).toMatchObject({
          runMode: "server-job",
          authoringRequired: !sftpConfigured,
        });
      }
    expect(
      availableTransports(false, false, false, true).options.find(
        (option) => option.transport === "sftp",
      )?.runMode,
    ).toBe("save-file");
  });

  test("models every transport its build offers, so no reader falls back", () => {
    // transportRunMode answers `browser` for a transport the matrix does not
    // model. Whether that answer can ever be given is this matrix's property, so
    // it is checked here rather than assumed at the reader: a build that stopped
    // offering a card would otherwise report it as a live browser exchange.
    const offeredByBuild: Record<
      "hosted" | "console",
      Record<Transport, boolean>
    > = {
      hosted: { browser: true, sftp: true, filedrop: true, webrtc: false },
      console: { browser: true, sftp: true, filedrop: true, webrtc: true },
    };
    for (const consoleBuild of [false, true]) {
      const offered = offeredByBuild[consoleBuild ? "console" : "hosted"];
      const transports = (Object.keys(offered) as Array<Transport>).filter(
        (transport) => offered[transport],
      );
      for (const sftpConfigured of [false, true])
        for (const rendezvous of [false, true])
          for (const saveFilePreferred of [false, true])
            for (const opened of [
              undefined,
              "sftp",
              "filedrop",
              "webrtc",
            ] as const) {
              const available = availableTransports(
                consoleBuild,
                sftpConfigured,
                rendezvous,
                saveFilePreferred,
                opened,
              );
              expect(
                available.options.map((option) => option.transport).sort(),
              ).toEqual([...transports].sort());
              for (const transport of transports) {
                const option = available.options.find(
                  (entry) => entry.transport === transport,
                );
                expect(transportRunMode(available, transport)).toBe(
                  option?.runMode,
                );
              }
            }
    }
  });

  test("the console runs WebRTC here, withheld while another configuration is open", () => {
    const open = new Map(
      availableTransports(true, false, false, false).options.map((option) => [
        option.transport,
        option,
      ]),
    );
    expect(open.get("webrtc")).toMatchObject({
      disabled: false,
      runMode: "server-job",
      authoringRequired: false,
    });
    const opened = availableTransports(true, true, false, false, "sftp");
    expect(transportOffered(opened, "webrtc")).toBe(false);
    expect(opened.defaultTransport).toBe("sftp");
    expect(
      transportOffered(availableTransports(false, false, false), "webrtc"),
    ).toBe(false);
  });

  // The cards offered while a configuration is open, by its channel, against
  // a console with an SFTP connection and a shared folder: job create refuses
  // a run of it over any other channel.
  test.each([
    {
      opened: undefined,
      offered: ["sftp", "filedrop", "webrtc"],
      defaultTransport: "sftp",
    },
    { opened: "sftp", offered: ["sftp"], defaultTransport: "sftp" },
    { opened: "filedrop", offered: ["filedrop"], defaultTransport: "filedrop" },
    { opened: "webrtc", offered: ["webrtc"], defaultTransport: "webrtc" },
  ] as const)(
    "an open $opened configuration offers only its own channel",
    ({ opened, offered, defaultTransport }) => {
      const available = availableTransports(true, true, true, false, opened);
      const enabled = available.options
        .filter((option) => !option.disabled)
        .map((option) => option.transport);
      expect(enabled).toEqual(offered);
      expect(available.defaultTransport).toBe(defaultTransport);
      expect(transportOffered(available, available.defaultTransport)).toBe(
        true,
      );
    },
  );

  test("the default is an enabled card wherever any card is enabled", () => {
    for (const sftpConfigured of [false, true])
      for (const rendezvous of [false, true])
        for (const saveFilePreferred of [false, true])
          for (const opened of [
            undefined,
            "sftp",
            "filedrop",
            "webrtc",
          ] as const) {
            const available = availableTransports(
              true,
              sftpConfigured,
              rendezvous,
              saveFilePreferred,
              opened,
            );
            if (available.options.some((option) => !option.disabled))
              expect(
                transportOffered(available, available.defaultTransport),
              ).toBe(true);
          }
  });

  test("an open shared-folder configuration with no folder mounted offers its own card, run over the folders it names", () => {
    const available = availableTransports(true, true, false, false, "filedrop");
    expect(
      available.options
        .filter((option) => !option.disabled)
        .map((option) => option.transport),
    ).toEqual(["filedrop"]);
    expect(available.defaultTransport).toBe("filedrop");
  });

  test("a hosted build ignores an open configuration", () => {
    expect(
      availableTransports(false, false, false, false, "sftp").options.map(
        (option) => option.disabled,
      ),
    ).toEqual([false, false, false]);
  });

  test("a working folder standing in for a shared folder is offered and is not the default", () => {
    const available = availableTransports(
      true,
      false,
      true,
      false,
      undefined,
      false,
    );
    expect(available.defaultTransport).toBe("sftp");
    expect(transportOffered(available, "filedrop")).toBe(true);
  });

  test("console with a rendezvous mount and no sftp server defaults to filedrop", () => {
    const available = availableTransports(true, false, true);
    expect(available.defaultTransport).toBe("filedrop");
    const byTransport = optionByTransport(true, false, true);
    expect(byTransport.get("browser")).toMatchObject({ disabled: true });
    // With no connection yet, SFTP offers authoring (runs here once set up).
    expect(byTransport.get("sftp")).toMatchObject({
      runMode: "server-job",
      authoringRequired: true,
    });
    expect(byTransport.get("filedrop")).toMatchObject({
      disabled: false,
      runMode: "server-job",
    });
  });
});

describe("transport chooser copy by deployment", () => {
  test("a hosted build offers to save the shared-directory exchange", () => {
    const copy = transportChooserCopy(false, false, false);
    expect(copy.filedropLabel).toBe(
      "Over a shared folder, run by the command-line tool",
    );
    expect(copy.filedropDescription).toContain("Saves an exchange file");
    expect(copy.browserDescription).toContain("Your browsers connect directly");
    expect(copy.capabilityNote).toBeUndefined();
  });

  test("a console build with a rendezvous mount runs the shared-directory exchange here", () => {
    const copy = transportChooserCopy(true, false, true);
    expect(copy.filedropLabel).toBe("Over a shared folder");
    expect(copy.filedropDescription).toContain("Runs the exchange here");
    // The Browser option states the console runs no exchange in the browser.
    expect(copy.browserDescription).toContain("rather than in this browser");
    expect(copy.capabilityNote).toContain(
      "shared-folder, and WebRTC exchanges here",
    );
    expect(copy.capabilityNote).toContain(
      "no exchange runs in this browser tab",
    );
  });

  test("a console build offers WebRTC through a coordination server and a relay", () => {
    const copy = transportChooserCopy(true, false, true);
    expect(copy.webrtcLabel).toBe("Over WebRTC");
    expect(copy.webrtcDescription).toContain("coordination server");
    expect(copy.webrtcDescription).toContain("Alcove web app");
    expect(copy.webrtcDescription).toContain("through the relay you set there");
    expect(copy.webrtcDescription).not.toContain("Direct connections only");
    expect(copy.capabilityNote).toContain("WebRTC exchanges here");
    const opened = transportChooserCopy(true, false, true, false, {}, "sftp");
    expect(opened.webrtcDescription).toContain(
      "Unavailable while a configuration from your folder is open",
    );
  });

  test("an open configuration's channel keeps its copy, and every other card says how to change channel", () => {
    const sftp = transportChooserCopy(true, true, true, false, {}, "sftp");
    expect(sftp.sftpDescription).toContain(
      "connecting to the SFTP server it names",
    );
    for (const description of [
      sftp.filedropDescription,
      sftp.webrtcDescription,
    ]) {
      expect(description).toContain("your alcove.yaml runs over SFTP");
      expect(description).toContain(CLOSE_CONFIGURATION_LABEL);
    }
    expect(sftp.capabilityNote).toBe(
      "This console runs SFTP exchanges here; no exchange runs in this browser tab.",
    );

    const filedrop = transportChooserCopy(
      true,
      true,
      true,
      false,
      {},
      "filedrop",
    );
    expect(filedrop.filedropDescription).toBe(
      "The exchange uses the shared folders named in the alcove.yaml you opened, as written. Your input file is read on this console, not uploaded from your browser.",
    );
    expect(filedrop.sftpDescription).toContain(
      "your alcove.yaml runs over a shared folder",
    );

    const webrtc = transportChooserCopy(true, true, true, false, {}, "webrtc");
    expect(webrtc.webrtcDescription).toContain(
      "Runs the alcove.yaml you opened",
    );
    expect(webrtc.sftpDescription).toContain(
      "your alcove.yaml runs over WebRTC",
    );
    expect(webrtc.filedropDescription).toContain(
      "your alcove.yaml runs over WebRTC",
    );

    expect(
      transportChooserCopy(true, true, false, false, {}, "filedrop")
        .capabilityNote,
    ).toBe(
      "This console runs shared-folder exchanges here; no exchange runs in this browser tab.",
    );
  });

  test("a console build without a rendezvous mount names the shared folder's mount point", () => {
    const copy = transportChooserCopy(true, false, false);
    expect(copy.filedropLabel).toContain("command-line tool");
    expect(copy.filedropDescription).toContain(
      "mount a shared folder at /rendezvous and start the console again to run",
    );
  });

  test("a split-provisioned console names both folders and the retain requirement", () => {
    const copy = transportChooserCopy(true, false, true, false, {
      split: true,
    });
    // The card still runs here; what changes is what it SAYS, since a split pair
    // meets the partner in two folders and cannot run without retain mode.
    expect(copy.filedropLabel).toBe("Over a shared folder");
    expect(copy.filedropDescription).toContain("two shared folders");
    expect(copy.filedropDescription).toContain("Keep every exchange file");
    // The single-folder sentence would tell an operator with two mounts to meet
    // their partner in a folder neither side has.
    expect(copy.filedropDescription).not.toContain("the same synced folder");
  });

  test.each([
    [
      "one shared folder",
      { onWindows: true },
      "Runs the exchange here against this console's shared folder. Your",
    ],
    [
      "separate folders",
      { onWindows: true, split: true },
      "Runs the exchange here against this console's two shared folders: it",
    ],
    [
      "one shared folder in a container",
      {},
      "Runs the exchange here against the shared folder mounted on this " +
        "console. Your",
    ],
    [
      "separate folders in a container",
      { split: true },
      "Runs the exchange here against the two shared folders mounted on this " +
        "console: it",
    ],
  ])("the shared-folder card's description with %s", (_case, shape, start) => {
    const { filedropDescription } = transportChooserCopy(
      true,
      false,
      true,
      false,
      shape,
    );
    expect(filedropDescription.slice(0, start.length)).toBe(start);
    if ("onWindows" in shape)
      expect(filedropDescription).not.toMatch(
        /\/rendezvous|\/input|mount|docker/i,
      );
  });

  test("an unavailable console relays its own reason over the generic one", () => {
    const problem =
      "JOB_RENDEZVOUS_OUTBOUND_DIR resolves inside the rendezvous directory";
    const copy = transportChooserCopy(true, false, false, false, { problem });
    expect(copy.filedropDescription).toBe(problem);
    // The generic remedy would send an operator who already mounted two folders
    // to add a third.
    expect(copy.filedropDescription).not.toContain("mount a shared folder");
  });

  test("a hosted build runs SFTP in this tab through the party's relay", () => {
    const copy = transportChooserCopy(false, false, false);
    expect(copy.sftpLabel).toBe("Over SFTP, in this browser");
    expect(copy.sftpDescription).toContain("Runs the exchange in this tab");
    expect(copy.sftpDescription).toContain("SFTP relay");
    expect(copy.sftpDescription).toContain(
      "signing in with your account's password or your private key file",
    );
    expect(copy.sftpDescription).toContain(
      "Your partner accepts in the Alcove web app, in the console, or on the command line.",
    );
  });

  test("a hosted save-a-file choice returns SFTP to the command-line copy", () => {
    const copy = transportChooserCopy(false, false, false, true);
    expect(copy.sftpLabel).toBe(
      "Over SFTP, run by the Alcove command-line tool",
    );
    expect(copy.sftpDescription).toContain("Saves an exchange file");
    expect(copy.capabilityNote).toBeUndefined();
  });

  test("an unconfigured console SFTP invites authoring, run here", () => {
    const copy = transportChooserCopy(true, false, false);
    expect(copy.sftpLabel).toBe("Over SFTP");
    expect(copy.sftpDescription).toContain("set up below");
    expect(copy.sftpDescription).toContain("read on this console");
  });

  test("a save-a-file choice leaves the console's SFTP card run here", () => {
    const copy = transportChooserCopy(true, false, false, true);
    expect(copy.sftpLabel).toBe("Over SFTP");
    expect(copy.sftpDescription).not.toContain("Saves an exchange file");
    expect(copy.capabilityNote).not.toContain("command-line tool");
  });

  test("the hosted save-a-file choice returns SFTP to the CLI copy", () => {
    const copy = transportChooserCopy(false, false, false, true);
    expect(copy.sftpLabel).toBe(
      "Over SFTP, run by the Alcove command-line tool",
    );
    expect(copy.sftpDescription).toContain("Saves an exchange file");
  });

  test("a console build with a configured connection runs SFTP here", () => {
    const copy = transportChooserCopy(true, true, true);
    expect(copy.sftpLabel).toBe("Over SFTP");
    expect(copy.sftpDescription).toContain(
      "SFTP connection set up on this machine",
    );
    // The console SFTP card states the file is read on this console.
    expect(copy.sftpDescription).toContain("read on this console");
    expect(copy.capabilityNote).toContain(
      "no exchange runs in this browser tab",
    );
  });
});

describe("after the exchange completes", () => {
  function finishedRows(outcome: LedgerOutcome, editor?: InviterEditor) {
    return inviterLedgerRows(
      sealEditor(editor ?? editorFromCsv("Dana", csv)),
      "browser",
      "browser",
      "2026-07-08T19:32:00.000Z",
      outcome,
    );
  }

  function outcomeRow(outcome: LedgerOutcome, label: string) {
    return finishedRows(outcome).find((row) => row.label === label);
  }

  const MATCHED_NO_COLUMNS: LedgerOutcome = {
    kind: "matched",
    matchedRecordCount: 1847,
    partnerSentColumns: false,
  };

  test("the ledger says what happened, in the accepting party's rows", () => {
    const sent = seededSending("Dana", csv, "program_code");
    const rows = finishedRows(MATCHED_NO_COLUMNS, sent);
    expect(rows.map((row) => [row.label, row.value ?? row.muted])).toEqual([
      [
        "You sent",
        `Matched row numbers + ${isolatedColumnName("program_code")}`,
      ],
      ["You received", "1,847 matched rows"],
      [
        "Matched on",
        enabledKeys(sent.draft).map(
          (key, index) => `${index + 1}. ${key.name}`,
        ),
      ],
      ["Results went to", "You and your partner"],
      ["How it runs", "Browser"],
    ]);
    expect(rows.some((row) => row.reference !== undefined)).toBe(false);
    expect(
      finishedRows(
        MATCHED_NO_COLUMNS,
        editorWithLegalAgreement(sent, {
          reference: "MOU-1",
          purpose: "",
          expirationDate: "",
          expirationDateIncomplete: false,
        }),
      ).find((row) => row.label === "Agreement")?.value,
    ).toBe("MOU-1");
  });

  test("the receive row names shared columns only where the partner sent some", () => {
    const received = (
      matchedRecordCount: number,
      partnerSentColumns: boolean,
    ) =>
      outcomeRow(
        { kind: "matched", matchedRecordCount, partnerSentColumns },
        "You received",
      )?.value;
    expect(received(1847, true)).toBe("1,847 matched rows + shared columns");
    expect(received(1, true)).toBe("1 matched row + shared columns");
    expect(received(1847, false)).toBe("1,847 matched rows");
    expect(received(0, true)).toBe("0 matched rows");
    expect(received(0, false)).toBe("0 matched rows");
  });

  test("a run that did not say whether the partner sent columns claims neither", () => {
    expect(
      outcomeRow({ kind: "matched", matchedRecordCount: 12 }, "You received")
        ?.value,
    ).toBe("12 matched rows + any columns your partner sent");
  });

  test("the outcome fold keeps whether the partner sent columns", () => {
    for (const partnerSentColumns of [true, false])
      expect(
        ledgerOutcomeOf({
          kind: "matched",
          resultsUrl: "blob:results",
          matchedRecordCount: 3,
          partnerSentColumns,
        }),
      ).toEqual({ kind: "matched", matchedRecordCount: 3, partnerSentColumns });
  });

  test("a run that gave the results to one party says which", () => {
    const only = (direction: "inviter" | "partner", outcome: LedgerOutcome) => {
      const rows = finishedRows(
        outcome,
        editorWithOutputDirection(editorFromCsv("Dana", csv), direction),
      );
      return ["You sent", "You received", "Results went to"].map((label) => {
        const row = rows.find((entry) => entry.label === label);
        return row?.value ?? row?.muted;
      });
    };
    expect(only("inviter", MATCHED_NO_COLUMNS)).toEqual([
      NOTHING_SENT_BUT_MATCHING,
      "1,847 matched rows",
      "Only you",
    ]);
    expect(only("partner", { kind: "withheld" })).toEqual([
      "Matched row numbers only",
      "No result table - withheld by the agreed terms",
      "Only your partner",
    ]);
  });

  test("a run that failed keeps the rows of its terms, with no step named", () => {
    const rows = inviterLedgerRows(
      sealEditor(editorFromCsv("Dana", csv)),
      "browser",
      "browser",
      "2026-07-08T19:32:00.000Z",
    );
    expect(rows.map((row) => row.label)).toEqual([
      "You will send",
      "You will receive",
      "Matched on",
      "Expires",
      "Results go to",
      "Agreement",
      "How it runs",
    ]);
    expect(rows.some((row) => row.reference !== undefined)).toBe(false);
  });

  test("a matched result with no count says so rather than displaying as zero", () => {
    // The console holds a server job's result and counts none of its rows, which
    // is why the completion headline names no figure there. The row states the
    // count is missing and where to get it; a zero would report an empty match
    // the run never reported.
    const value = outcomeRow({ kind: "matched" }, "You received")?.value;
    expect(value).toBe(
      "Matched rows + any columns your partner sent - row count not available; " +
        "download the result to count them",
    );
    expect(value).not.toContain("0 matched rows");
  });

  test("a withheld result states the caveat rather than a count", () => {
    expect(outcomeRow({ kind: "withheld" }, "You received")?.value).toBe(
      "No result table - withheld by the agreed terms",
    );
  });

  test("a count-only result states the overlap size and denies the table", () => {
    // The third outcome, distinct from both of the others: this party received
    // exactly what its terms promised, and no matched rows or shared columns
    // reached anyone -- so the row claims neither.
    const value = outcomeRow(
      {
        kind: "counted",
        intersectionCount: 1847,
        countReportedByPartner: false,
      },
      "You received",
    )?.value;
    expect(value).toBe(
      "1,847 records in common - the size of the overlap only, no matched " +
        "rows and no shared columns",
    );
    // Neither of the other two rows: it does not claim matched rows arrived, and
    // it does not claim the terms withheld anything.
    expect(value).not.toContain("matched rows + ");
    expect(value).not.toContain("withheld");
    // The seat that computed its own count claims no partner for it: this row is
    // the whole statement of where the number came from, and a provenance clause
    // here would be false.
    expect(value).not.toContain("partner");
  });

  test("a partner-reported count names its provenance in the row", () => {
    // The ledger is the condensed summary an operator skims, so the sender seat's
    // number cannot read there exactly as a number this party computed does --
    // the same asymmetry the result inset's caveat states at full length.
    expect(
      outcomeRow(
        {
          kind: "counted",
          intersectionCount: 1847,
          countReportedByPartner: true,
        },
        "You received",
      )?.value,
    ).toBe(
      "1,847 records in common - the size of the overlap only, no matched " +
        "rows and no shared columns; reported by your partner",
    );
  });

  test("the outcome fold holds the count's provenance out of the run outputs", () => {
    // Both seats' ledgers read the outcome through this fold, so a row that names
    // the provenance is only as good as what survives here.
    for (const countReportedByPartner of [true, false]) {
      expect(
        ledgerOutcomeOf({
          kind: "counted",
          intersectionCount: 1847,
          countReportedByPartner,
        }),
      ).toEqual({
        kind: "counted",
        intersectionCount: 1847,
        countReportedByPartner,
      });
    }
  });

  test("a zero-count count-only result is still the counted row", () => {
    // The count rides its own field, so an empty intersection reports as a count
    // of zero rather than falling back to either of the other two rows.
    expect(
      outcomeRow(
        {
          kind: "counted",
          intersectionCount: 0,
          countReportedByPartner: false,
        },
        "You received",
      )?.value,
    ).toBe(
      "0 records in common - the size of the overlap only, no matched rows " +
        "and no shared columns",
    );
  });

  test("unsealing reopens the session with every input intact", () => {
    const authored = editorWithLegalAgreement(editorFromCsv("Dana", csv), {
      reference: "MOU-1",
      purpose: "Eval",
      expirationDate: "2099-12-31",
      expirationDateIncomplete: false,
    });
    const sealed = sealEditor(authored);
    expect(editorWithLifetime(sealed, 86400)).toBe(sealed);

    const reopened = unsealEditor(sealed);
    expect(reopened.sealed).toBeUndefined();
    expect(reopened.draft).toBe(authored.draft);
    expect(editorWithLifetime(reopened, 86400).draft.lifetimeSeconds).toBe(
      86400,
    );

    expect(unsealEditor(authored)).toBe(authored);
  });
});

function mintedTerms(editor: ReturnType<typeof editorFromCsv>) {
  const validation = reviewValidation(editor);
  if (validation.terms === undefined)
    throw new Error("draft unexpectedly cannot mint");
  return validation.terms;
}

describe("customize tabs", () => {
  test("reordering keys changes key order in minted terms", () => {
    const editor = editorFromCsv("Dana", csv);
    const before = mintedTerms(editor).linkageKeys.map((key) => key.name);
    expect(before.length).toBeGreaterThan(1);

    const moved = editorWithKeyMoved(editor, 0, 1);
    const after = mintedTerms(moved).linkageKeys.map((key) => key.name);
    expect(after[0]).toBe(before[1]);
    expect(after[1]).toBe(before[0]);
    expect(after.slice(2)).toEqual(before.slice(2));
  });

  test("the deduplicate control reaches the built terms and the minted invitation", () => {
    // The exchange applies the setting, so the build does not clamp it away
    // between the draft and the document, and nothing downstream holds it back:
    // the accepting party's own side is derived as false at accept, so what this
    // mints is the one-sided pair the cascade runs.
    const seeded = editorFromCsv("Dana", csv);
    const chosen = editorWithDeduplicate(seeded, true);
    expect(chosen.draft.deduplicate).toBe(true);
    expect(buildAdvancedTerms(chosen.draft).deduplicate).toBe(true);

    const validation = reviewValidation(chosen);
    expect(validation.canGenerate).toBe(true);
    expect(validation.terms?.deduplicate).toBe(true);
  });

  test("a count-only draft over the seeded multi-key spine generates", () => {
    // A count-only run counts over every agreed key, candidate sets included,
    // so the seeded spine generates under psi-c as it stands.
    const seeded = editorFromCsv("Dana", csv);
    const countOnly = editorWithAlgorithm(seeded, "psi-c");
    expect(countOnly.draft.algorithm).toBe("psi-c");
    expect(
      countOnly.draft.keys.filter((k) => k.enabled).length,
    ).toBeGreaterThan(1);
    const validation = reviewValidation(countOnly);
    expect(validation.canGenerate).toBe(true);
    expect(validation.terms?.algorithm).toBe("psi-c");
  });

  test("choosing count-only stops sending an id column the operator set sent", () => {
    const withId: AcquiredCsv = {
      ...csv,
      columns: ["id", "first_name", "last_name", "dob"],
      rawRows: [{ id: "1", first_name: "Ann", last_name: "Lee", dob: "x" }],
    };
    const seeded = editorFromCsv("Dana", withId);
    const idColumn = (editor: typeof seeded) =>
      editor.draft.metadata.find((column) => column.name === "id");
    expect(idColumn(seeded)).toMatchObject({
      role: "identifier",
      isPayload: false,
    });
    const sent = editorWithColumnDisclosure(
      seeded,
      withId,
      "id",
      "identifier-sent",
    ).editor;
    expect(idColumn(sent)).toMatchObject({
      role: "identifier",
      isPayload: true,
    });

    const countOnly = editorWithAlgorithm(sent, "psi-c");
    expect(idColumn(countOnly)).toMatchObject({
      role: "identifier",
      isPayload: false,
    });
    expect(reviewValidation(countOnly).errors.payload).toBeUndefined();
    // Leaving count-only sends nothing the operator did not choose again.
    expect(idColumn(editorWithAlgorithm(countOnly, "psi"))).toMatchObject({
      isPayload: false,
    });

    // A column the operator marks under count-only still blocks generation.
    const remarked = editorWithColumnDisclosure(
      countOnly,
      withId,
      "id",
      "identifier-sent",
    ).editor;
    expect(reviewValidation(remarked).errors.payload).toMatch(
      /^Some columns are set to be sent to your partner, but a count-only exchange sends none\./,
    );
  });

  describe("a sent common ID that is the file's only ID", () => {
    const NAME = "Medicaid ID";
    const withCommonId: AcquiredCsv = {
      ...csv,
      columns: [NAME, "first_name", "last_name", "dob"],
      rawRows: [{ [NAME]: "1", first_name: "Ann", last_name: "Lee", dob: "x" }],
    };
    const commonId = (editor: InviterEditor) =>
      editor.draft.metadata.find((column) => column.name === NAME);
    const sent = () =>
      editorWithColumnDisclosure(
        editorFromCsv("Dana", withCommonId),
        withCommonId,
        NAME,
        "match-sent",
      ).editor;

    /** Terms whose only key reads `field`, one of two common ID fields. */
    function termsMatchingOn(
      field: "member_number" | "case_number",
      algorithm: "psi" | "psi-c",
    ): LinkageTerms {
      return {
        ...buildAdvancedTerms(editorFromCsv("Dana", withCommonId).draft),
        algorithm,
        linkageFields: [
          { name: "member_number", type: "common_id" },
          { name: "case_number", type: "common_id" },
        ],
        linkageKeys: [{ name: "common ID", elements: [{ field }] }],
      };
    }

    test("choosing count-only stops sending it where no key matches on it, and says so", () => {
      const before = sent();
      expect(commonId(before)).toMatchObject({
        role: "linkage",
        isPayload: true,
      });

      const countOnly = editorWithAlgorithm(before, "psi-c");
      expect(commonId(countOnly)).toEqual({
        ...commonId(before),
        isPayload: false,
      });
      const validation = reviewValidation(countOnly);
      expect(validation.errors.payload).toBeUndefined();
      expect(validation.canGenerate).toBe(true);
      expect(methodChangeNotice(before, countOnly)).toBe(
        `${isolatedColumnName(NAME)} is no longer sent to your partner.`,
      );
    });

    test("choosing count-only leaves it sent where a key matches on it", () => {
      const { editor: before } = editorWithPastedConfiguration(
        sent(),
        withCommonId,
        termsMatchingOn("member_number", "psi"),
        [{ output: "member_number", input: NAME }],
      );
      expect(before.draft.keys.map((key) => key.enabled)).toEqual([true]);

      const countOnly = editorWithAlgorithm(before, "psi-c");
      expect(commonId(countOnly)).toEqual(commonId(sent()));
      expect(reviewValidation(countOnly).errors.payload).toMatch(
        /^Some columns are set to be sent to your partner, but a count-only exchange sends none\./,
      );
    });

    test("loading count-only terms stops sending it where no key matches on it", () => {
      const countOnlyTerms = buildAdvancedTerms(
        editorWithAlgorithm(editorFromCsv("Dana", withCommonId), "psi-c").draft,
      );
      const { editor: loaded } = editorWithPastedConfiguration(
        sent(),
        withCommonId,
        countOnlyTerms,
        undefined,
      );
      expect(commonId(loaded)).toMatchObject({
        role: "linkage",
        isPayload: false,
      });
      expect(reviewValidation(loaded).canGenerate).toBe(true);
    });

    test("loading count-only terms leaves it sent where a key matches on it through the loaded cleaning", () => {
      const terms = termsMatchingOn("case_number", "psi-c");
      const withoutCleaning = editorWithImportedTerms(
        sent(),
        withCommonId,
        terms,
      );
      expect(withoutCleaning.draft.keys.map((key) => key.enabled)).toEqual([
        true,
      ]);

      const { editor: loaded, notLoaded } = editorWithPastedConfiguration(
        sent(),
        withCommonId,
        terms,
        [{ output: "case_number", input: NAME, steps: [] }],
      );
      expect(notLoaded).toEqual([]);
      expect(loaded.draft.keys.map((key) => key.enabled)).toEqual([true]);
      expect(commonId(loaded)).toEqual(commonId(sent()));
    });
  });

  const messagesOf = (problems: ReturnType<typeof spineProblems>) =>
    problems.map(({ message }) => message);

  test("a method change announces the identifier it stopped sending and the problems it raised", () => {
    const withId: AcquiredCsv = {
      ...csv,
      columns: ["id", "first_name", "last_name", "dob"],
      rawRows: [{ id: "1", first_name: "Ann", last_name: "Lee", dob: "x" }],
    };
    // A duplicate-matching choice is the problem the change raises: count-only
    // refuses it.
    const seeded = editorWithDeduplicate(
      editorWithColumnDisclosure(
        editorFromCsv("Dana", withId),
        withId,
        "id",
        "identifier-sent",
      ).editor,
      true,
    );
    const countOnly = editorWithAlgorithm(seeded, "psi-c");
    expect(spineProblems(seeded)).toHaveLength(0);
    expect(spineProblems(countOnly)).toHaveLength(1);

    expect(methodChangeNotice(seeded, countOnly)).toBe(
      `${isolatedColumnName("id")} is no longer sent to your partner.`,
    );
    const listed = spineProblems(countOnly);
    expect(raisedProblemsAnnouncement([], listed)).toBe(
      `A problem above must be resolved before you can create. The problem: ${listed[0].message}`,
    );
    expect(raisedProblemsPointer([], listed)).toBe(
      "Your last change caused a problem. See Problems at the top of this page.",
    );
    // Over the seed, which sends no column, the change stops sending nothing.
    const fresh = editorWithDeduplicate(editorFromCsv("Dana", withId), true);
    const freshCountOnly = editorWithAlgorithm(fresh, "psi-c");
    expect(methodChangeNotice(fresh, freshCountOnly)).toBe("");
    expect(spineProblems(freshCountOnly)).toHaveLength(1);
    // Problems the draft does not produce are counted in the total.
    expect(
      raisedProblemsAnnouncement(
        [],
        [...listed, { message: "Cleaning", target: "cleaning" }],
      ),
    ).toBe(
      `2 problems above must be resolved before you can create. The first: ${listed[0].message}`,
    );
    // Switching back stops sending nothing and raises nothing, so the region
    // clears.
    const back = editorWithAlgorithm(countOnly, "psi");
    expect(methodChangeNotice(countOnly, back)).toBe("");
    expect(
      raisedProblemsAnnouncement(messagesOf(listed), spineProblems(back)),
    ).toBe("");
  });

  test("problems are announced only where an edit raised one, in the words of the review step's action", () => {
    const draft = editorWithAlgorithm(
      editorWithDeduplicate(editorFromCsv("Dana", csv), true),
      "psi-c",
    );
    const listed = spineProblems(editorWithLifetime(draft, 86400));
    expect(listed).toHaveLength(1);
    const [{ message }] = listed;

    expect(raisedProblemsAnnouncement([message], listed)).toBe("");
    expect(raisedProblemsPointer([message], listed)).toBe("");
    expect(raisedProblemsPointer(undefined, listed)).toBe("");
    expect(raisedProblemsAnnouncement(["Cleared.", message], listed)).toBe("");
    expect(raisedProblemsAnnouncement([message], [])).toBe("");
    // No edit was made since the step was shown.
    expect(raisedProblemsAnnouncement(undefined, listed)).toBe("");
    expect(raisedProblemsAnnouncement([], listed)).toBe(
      `A problem above must be resolved before you can create. The problem: ${message}`,
    );
    expect(raisedProblemsAnnouncement([], listed, "start")).toBe(
      `A problem above must be resolved before you can start the exchange. The problem: ${message}`,
    );
  });

  test("an edit that swaps one problem for another names the new one", () => {
    const countOnly = editorWithOutputDirection(
      editorWithAlgorithm(
        editorWithColumnDisclosure(
          editorFromCsv("Dana", csv),
          csv,
          "program_code",
          "payload",
        ).editor,
        "psi-c",
      ),
      "inviter",
    );
    const before = spineProblems(countOnly);
    const after = spineProblems(editorWithAlgorithm(countOnly, "psi"));
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(1);
    expect(before[0].message).toContain("a count-only exchange sends none");
    expect(after[0].message).toContain("you chose that only you receive");
    expect(raisedProblemsAnnouncement(messagesOf(before), after)).toBe(
      `A problem above must be resolved before you can create. The problem: ${after[0].message}`,
    );
  });

  test("a problem raised beside one already listed is the only one counted and named", () => {
    const listed = ["Listed before.", "Raised.", "Raised too."].map(
      (message) => ({ message, target: "columns" as const }),
    );
    expect(
      raisedProblemsAnnouncement(["Listed before."], listed.slice(0, 2)),
    ).toBe(
      "A problem above must be resolved before you can create. The problem: Raised.",
    );
    expect(raisedProblemsAnnouncement(["Listed before."], listed)).toBe(
      "2 problems above must be resolved before you can create. The first: Raised.",
    );
    expect(raisedProblemsPointer(["Listed before."], listed)).toBe(
      "Your last change caused 2 problems. See Problems at the top of this page.",
    );
  });

  test("the method-change notices name several columns and problems", () => {
    expect(problemsAboveAnnouncement(3)).toBe(
      "3 problems above must be resolved before you can create.",
    );
    expect(identifiersStoppedSending([], [])).toEqual([]);
    expect(stoppedSendingNotice(["a", "b"])).toBe(
      `${isolatedColumnName("a")}, ${isolatedColumnName("b")} are no longer sent to your partner.`,
    );
  });

  describe("loading terms over a file with an id column", () => {
    const withId: AcquiredCsv = {
      ...csv,
      columns: ["id", "first_name", "last_name", "dob"],
      rawRows: [{ id: "1", first_name: "Ann", last_name: "Lee", dob: "x" }],
    };
    const idColumn = (editor: ReturnType<typeof editorFromCsv>) =>
      editor.draft.metadata.find((column) => column.name === "id");

    /** The terms of a one-key draft that matches on the named algorithm. */
    function donorTerms(algorithm: "psi" | "psi-c") {
      let donor = editorWithAlgorithm(editorFromCsv("Dana", withId), algorithm);
      const enabled = donor.draft.keys.flatMap((key, index) =>
        key.enabled ? [index] : [],
      );
      for (const index of enabled.slice(1))
        donor = editorWithKeyEnabled(donor, index, false);
      return buildAdvancedTerms(donor.draft);
    }

    test("psi-c terms leave the record identifier not sent", () => {
      const terms = donorTerms("psi-c");
      expect(terms.algorithm).toBe("psi-c");
      const fresh = editorFromCsv("Dana", withId);
      expect(idColumn(fresh)).toMatchObject({ isPayload: false });

      const loaded = editorWithImportedTerms(fresh, withId, terms);
      expect(idColumn(loaded)).toMatchObject({
        role: "identifier",
        isPayload: false,
      });
      const validation = reviewValidation(loaded);
      expect(validation.canGenerate).toBe(true);
      expect(validation.terms?.payload).toBeUndefined();
    });

    test("pasting psi-c terms leaves the record identifier not sent", () => {
      const fresh = editorFromCsv("Dana", withId);
      const { editor: loaded } = editorWithPastedConfiguration(
        fresh,
        withId,
        donorTerms("psi-c"),
        undefined,
      );
      expect(idColumn(loaded)).toMatchObject({
        role: "identifier",
        isPayload: false,
      });
      const validation = reviewValidation(loaded);
      expect(validation.canGenerate).toBe(true);
      expect(validation.terms?.payload).toBeUndefined();
    });

    test("pasting psi terms leaves the record identifier as the seed has it, not sent", () => {
      const fresh = editorFromCsv("Dana", withId);
      const { editor: loaded } = editorWithPastedConfiguration(
        fresh,
        withId,
        donorTerms("psi"),
        undefined,
      );
      expect(loaded.draft.algorithm).toBe("psi");
      expect(idColumn(loaded)).toMatchObject({
        role: "identifier",
        isPayload: false,
      });
    });

    test("importing psi-c terms with a configuration that sends the record identifier sets it not sent", () => {
      const fresh = editorFromCsv("Dana", withId);
      const declared = fresh.seed.metadata.map((column) =>
        column.name === "id" ? { ...column, isPayload: true } : column,
      );
      const loaded = editorWithImportedTerms(
        fresh,
        withId,
        donorTerms("psi-c"),
        declared,
      );
      expect(idColumn(loaded)).toMatchObject({
        role: "identifier",
        isPayload: false,
      });
    });
  });

  test("adding a same-typed field binds the free column uniquely", () => {
    const seeded = editorFromCsv("Dana", csv);
    // Retype the payload column to a second first_name, then bind it: the new
    // field takes the type's recommended pipeline under a unique name.
    const { editor: retypedOnly } = editorWithColumnType(
      seeded,
      csv,
      "program_code",
      "first_name",
    );
    // A retype preserves the sent disclosure, so the column must also be set
    // to match before it is a bindable linkage column.
    const { editor: retyped } = editorWithColumnDisclosure(
      retypedOnly,
      csv,
      "program_code",
      "match",
    );
    const added = editorWithFieldAdded(retyped, "first_name");
    const grown = added.draft.standardization.length;
    expect(grown).toBe(retyped.draft.standardization.length + 1);
    const appended = added.draft.standardization[grown - 1];
    expect(appended.input).toBe("program_code");
    expect(appended.output).toMatch(/_2$/);

    // No free column of the type: the draft is untouched.
    const noop = editorWithFieldAdded(seeded, "zip_code");
    expect(noop.draft).toBe(seeded.draft);
  });

  test("an ssn4 field rebound to an ssn column takes the default ssn4 steps", () => {
    const ssnCsv: AcquiredCsv = {
      ...csv,
      rawRows: [{ ...csv.rawRows[0], ssn: "287-65-4321" }],
      columns: [...csv.columns, "ssn"],
    };
    const seeded = editorFromCsv("Dana", ssnCsv);
    const ssnColumn = seeded.draft.metadata.find((c) => c.name === "ssn");
    expect(ssnColumn?.type).toBe("ssn");
    expect(ssnColumn?.role).toBe("linkage");
    const cleared = editorWithFieldSteps(seeded, "ssn4", []);

    const rebound = editorWithFieldInput(cleared, "ssn4", "ssn");
    const ssn4 = rebound.draft.standardization.find((t) => t.output === "ssn4");
    expect(ssn4?.input).toBe("ssn");
    expect(ssn4?.steps).toEqual(derivedFieldSteps("ssn4", "ssn"));
    expect(runPipeline("287-65-4321", ssn4?.steps ?? [])).toBe("4321");

    // Back on its own type, the field keeps the steps it has.
    const restored = editorWithFieldInput(
      editorWithFieldSteps(rebound, "ssn4", []),
      "ssn4",
      "ssn4",
    );
    expect(
      restored.draft.standardization.find((t) => t.output === "ssn4")?.steps,
    ).toEqual([]);
  });

  test("importing terms with an unsupplyable field degrades gracefully", () => {
    const donor = editorFromCsv("Dana", {
      ...csv,
      columns: ["ssn", "first_name", "last_name", "dob"],
      rawRows: [
        {
          ssn: "123456789",
          first_name: "Ann",
          last_name: "Lee",
          dob: "01/02/1990",
        },
      ],
    });
    const donorTerms = mintedTerms(donor);

    // The receiving file has ssn4, not ssn: every donor key referencing the
    // full-ssn field arrives disabled with its unsatisfiable badge, and the
    // satisfiable subset still mints.
    const editor = editorFromCsv("Dana", csv);
    const imported = editorWithImportedTerms(editor, csv, donorTerms);
    expect(imported.keysAuthored).toBe(true);
    const disabled = imported.draft.keys.filter((entry) => !entry.enabled);
    expect(disabled.length).toBeGreaterThan(0);
    const verdict = keySatisfiabilityFor(imported);
    expect(
      imported.draft.keys.some(
        (_entry, index) => verdict(index)?.fitness === "unsatisfiable",
      ),
    ).toBe(true);
    expect(reviewValidation(imported).canGenerate).toBe(true);
  });

  test("terms export/import round-trips the minted terms", () => {
    const editor = editorWithLegalAgreement(
      editorWithKeyMoved(editorFromCsv("Dana", csv), 0, 1),
      {
        reference: "MOU-1",
        purpose: "Eval",
        expirationDate: "2099-12-31",
        expirationDateIncomplete: false,
      },
    );
    const exported = mintedTerms(editor);
    const reimported = editorWithImportedTerms(editor, csv, exported);
    expect(mintedTerms(reimported)).toEqual(exported);
  });

  test("a pasted configuration's cleaning split loads with its terms", () => {
    // A CLI alcove.yaml pasted into the import box: its last_name cleaning
    // splits on a hyphen and lands on the draft, while a step for a column this
    // file does not have is named rather than dropped.
    const editor = editorFromCsv("Dana", csv);
    const pasted = stringifyYaml({
      linkage_terms: snakeizeKeys(mintedTerms(editor)),
      standardization: [
        {
          output: "last_name",
          input: "last_name",
          steps: [
            { function: "to_upper_case" },
            { function: "split_on", params: { delimiter: "-" } },
          ],
        },
        { output: "first_name", input: "given_name", steps: [] },
      ],
    });
    const result = importLinkageTerms(pasted);
    if (!result.success) throw new Error(result.error);
    const loaded = editorWithPastedConfiguration(
      editor,
      csv,
      result.terms,
      result.standardization,
    );
    expect(loaded.notLoaded).toEqual([
      { output: "first_name", input: "given_name", reason: "no-column" },
    ]);
    expect(
      loaded.editor.draft.standardization.find(
        (transformation) => transformation.output === "last_name",
      )?.steps,
    ).toEqual([
      { function: "to_upper_case" },
      { function: "split_on", params: { delimiter: "-" } },
    ]);
    expect(spineProblems(loaded.editor)).toEqual([]);
    expect(reviewValidation(loaded.editor).canGenerate).toBe(true);
  });

  test("the reference's fan-out configuration loads whole by paste", () => {
    // docs/EXCHANGE_REFERENCE.md's example cleans last_name and its split
    // variant from the one LAST_NAME column. SSN_RAW is set to a matched SSN
    // column before the paste, and the paste keeps that setting.
    const reference = referenceCsv();
    let editor = editorFromCsv("County Health", reference);
    editor = editorWithColumnType(editor, reference, "SSN_RAW", "ssn").editor;
    editor = editorWithColumnDisclosure(
      editor,
      reference,
      "SSN_RAW",
      "match",
    ).editor;
    const result = importLinkageTerms(referenceConfigurationYaml());
    if (!result.success) throw new Error(result.error);
    const pasted = parseYaml(REFERENCE_STANDARDIZATION_YAML) as {
      standardization: unknown;
    };
    expect(snakeizeKeys(result.standardization)).toEqual(
      pasted.standardization,
    );
    const loaded = editorWithPastedConfiguration(
      editor,
      reference,
      result.terms,
      result.standardization,
    );
    expect(
      importedConstraintDivergenceMessage(result.terms, loaded.editor.draft),
    ).toBeUndefined();
    expect(loaded.notLoaded).toEqual([]);
    expect(
      [...loaded.editor.draft.standardization].sort((a, b) =>
        a.output.localeCompare(b.output),
      ),
    ).toEqual(
      [...(result.standardization ?? [])].sort((a, b) =>
        a.output.localeCompare(b.output),
      ),
    );
    expect(loaded.editor.draft.keys.every((entry) => entry.enabled)).toBe(true);
    expect(spineProblems(loaded.editor)).toEqual([]);
    const terms = mintedTerms(loaded.editor);
    expect(terms.linkageFields.map((field) => field.name)).toContain(
      "last_name_variants",
    );
    expect(terms.linkageKeys.map((key) => key.name)).toContain(
      "LN variants + DOB",
    );
  });

  test("fields a pasted configuration leaves out are cleaned with no steps", () => {
    // As the CLI cleans them: a configuration that authors a standardization
    // gives every field it does not name the identity transformation.
    const editor = editorFromCsv("Dana", csv);
    const pasted = stringifyYaml({
      linkage_terms: snakeizeKeys(mintedTerms(editor)),
      standardization: [
        {
          output: "last_name",
          input: "last_name",
          steps: [{ function: "to_upper_case" }],
        },
      ],
    });
    const result = importLinkageTerms(pasted);
    if (!result.success) throw new Error(result.error);
    const loaded = editorWithPastedConfiguration(
      editor,
      csv,
      result.terms,
      result.standardization,
    );
    expect(loaded.notLoaded).toEqual([]);
    const stepsByField = new Map(
      loaded.editor.draft.standardization.map((transformation) => [
        transformation.output,
        transformation.steps,
      ]),
    );
    expect(stepsByField.get("last_name")).toEqual([
      { function: "to_upper_case" },
    ]);
    const others = [...stepsByField].filter(([field]) => field !== "last_name");
    expect(others.length).toBeGreaterThan(0);
    for (const [, steps] of others) expect(steps).toEqual([]);
  });

  test("a pasted terms document with no cleaning keeps the recommended cleaning", () => {
    const editor = editorFromCsv("Dana", csv);
    const loaded = editorWithPastedConfiguration(
      editor,
      csv,
      mintedTerms(editor),
      undefined,
    );
    expect(loaded.notLoaded).toEqual([]);
    expect(loaded.editor.draft.standardization).toEqual(
      editor.draft.standardization,
    );
  });

  test("a pasted configuration names why each field's cleaning did not load", () => {
    let editor = editorFromCsv("Dana", csv);
    editor = editorWithColumnDisclosure(
      editor,
      csv,
      "first_name",
      "ignored",
    ).editor;
    const result = importLinkageTerms(
      stringifyYaml({
        linkage_terms: snakeizeKeys(mintedTerms(editorFromCsv("Dana", csv))),
        standardization: [
          { output: "middle_name", input: "last_name", steps: [] },
          { output: "first_name", input: "first_name", steps: [] },
          { output: "last_name", input: "dob", steps: [] },
        ],
      }),
    );
    if (!result.success) throw new Error(result.error);
    expect(
      editorWithPastedConfiguration(
        editor,
        csv,
        result.terms,
        result.standardization,
      ).notLoaded,
    ).toEqual([
      { output: "middle_name", input: "last_name", reason: "no-field" },
      { output: "first_name", input: "first_name", reason: "not-matching" },
      {
        output: "last_name",
        input: "dob",
        reason: "other-type",
        fieldType: "last_name",
      },
    ]);
  });

  // The CLI cleans an ssn4 field from an ssn column with the configuration's
  // own steps, so a pasted configuration doing so loads them as written.
  const ssnOnlyCsv: AcquiredCsv = {
    ...csv,
    rawRows: [
      {
        client_id: "1",
        first_name: "Ann",
        last_name: "Lee",
        dob: "01/02/1990",
        ssn: "078-05-1120",
        program_code: "A",
      },
    ],
    columns: csv.columns.map((column) => (column === "ssn4" ? "ssn" : column)),
  };

  test("a pasted configuration cleaning ssn4 from an ssn column loads its own steps", () => {
    const editor = editorFromCsv("Dana", ssnOnlyCsv);
    const steps = [{ function: "trim_whitespace" }];
    const result = importLinkageTerms(
      stringifyYaml({
        linkage_terms: snakeizeKeys(mintedTerms(editorFromCsv("Dana", csv))),
        standardization: [{ output: "ssn4", input: "ssn", steps }],
      }),
    );
    if (!result.success) throw new Error(result.error);
    const loaded = editorWithPastedConfiguration(
      editor,
      ssnOnlyCsv,
      result.terms,
      result.standardization,
    );
    expect(loaded.notLoaded).toEqual([]);
    expect(
      loaded.editor.draft.standardization.find(
        (transformation) => transformation.output === "ssn4",
      ),
    ).toEqual({ output: "ssn4", input: "ssn", steps });
  });

  test("a pasted configuration cleaning ssn from an ssn4 column is refused", () => {
    const editor = editorFromCsv("Dana", csv);
    const result = importLinkageTerms(
      stringifyYaml({
        linkage_terms: snakeizeKeys(
          mintedTerms(editorFromCsv("Dana", ssnOnlyCsv)),
        ),
        standardization: [{ output: "ssn", input: "ssn4", steps: [] }],
      }),
    );
    if (!result.success) throw new Error(result.error);
    expect(
      editorWithPastedConfiguration(
        editor,
        csv,
        result.terms,
        result.standardization,
      ).notLoaded,
    ).toEqual([
      { output: "ssn", input: "ssn4", reason: "other-type", fieldType: "ssn" },
    ]);
  });

  /** `terms` with one more field and a key matching on it with the date of
   * birth. */
  function termsWithKeyedField(
    terms: LinkageTerms,
    field: LinkageField,
  ): LinkageTerms {
    return {
      ...terms,
      linkageFields: [...terms.linkageFields, field],
      linkageKeys: [
        ...terms.linkageKeys,
        {
          name: `${field.name} + DOB`,
          elements: [{ field: field.name }, { field: "date_of_birth" }],
        },
      ],
    };
  }

  test("a pasted cleaning that declares a field with custom constraints is refused", () => {
    const editor = editorFromCsv("Dana", csv);
    const result = importLinkageTerms(
      stringifyYaml({
        linkage_terms: snakeizeKeys(
          termsWithKeyedField(mintedTerms(editor), {
            name: "first_name_2",
            type: "first_name",
            constraints: { affixesAllowed: true, allowedCharacters: "A-Z" },
          }),
        ),
        standardization: [
          { output: "first_name", input: "first_name", steps: [] },
          { output: "first_name_2", input: "first_name", steps: [] },
        ],
      }),
    );
    if (!result.success) throw new Error(result.error);
    const loaded = editorWithPastedConfiguration(
      editor,
      csv,
      result.terms,
      result.standardization,
    );
    expect(loaded.notLoaded).toEqual([]);
    expect(
      importedConstraintDivergenceMessage(result.terms, loaded.editor.draft),
    ).toBeDefined();
  });

  test("a pasted document is checked against a column retyped before the paste", () => {
    let editor = editorFromCsv("Dana", csv);
    editor = editorWithColumnType(editor, csv, "program_code", "ssn").editor;
    editor = editorWithColumnDisclosure(
      editor,
      csv,
      "program_code",
      "match",
    ).editor;
    const minted = mintedTerms(editor);
    const terms: LinkageTerms = {
      ...minted,
      linkageFields: minted.linkageFields.map((field) =>
        field.type === "ssn"
          ? { ...field, constraints: { exclude: ["999999999"] } }
          : field,
      ),
    };
    const loaded = editorWithPastedConfiguration(editor, csv, terms, undefined);
    expect(
      importedConstraintDivergenceMessage(terms, loaded.editor.draft),
    ).toBeDefined();
  });

  test("a pasted last-four-SSN field of another name does not load from an ssn column", () => {
    const editor = editorFromCsv("Dana", ssnOnlyCsv);
    const result = importLinkageTerms(
      stringifyYaml({
        linkage_terms: snakeizeKeys(
          termsWithKeyedField(mintedTerms(editorFromCsv("Dana", csv)), {
            name: "x4",
            type: "ssn4",
            constraints: { validOnly: true },
          }),
        ),
        standardization: [
          {
            output: "x4",
            input: "ssn",
            steps: [{ function: "trim_whitespace" }],
          },
        ],
      }),
    );
    if (!result.success) throw new Error(result.error);
    const loaded = editorWithPastedConfiguration(
      editor,
      ssnOnlyCsv,
      result.terms,
      result.standardization,
    );
    expect(loaded.notLoaded).toEqual([
      {
        output: "x4",
        input: "ssn",
        reason: "other-name",
        fieldType: "ssn4",
        builtType: "ssn",
      },
    ]);
    expect(
      loaded.editor.draft.keys.find((entry) => entry.key.name === "x4 + DOB")
        ?.enabled,
    ).toBe(false);
    expect(
      buildAdvancedTerms(loaded.editor.draft).linkageFields.map(
        (field) => field.name,
      ),
    ).not.toContain("x4");
  });

  /** `terms` with the field `name` declared as a Social Security number. */
  function retypedField(terms: LinkageTerms, name: string): LinkageTerms {
    return {
      ...terms,
      linkageFields: terms.linkageFields.map((field) =>
        field.name === name ? { name, type: "ssn" } : field,
      ),
    };
  }

  test("a pasted Social Security number field named for the last four does not load from an ssn column", () => {
    const editor = editorFromCsv("Dana", ssnOnlyCsv);
    const result = importLinkageTerms(
      stringifyYaml({
        linkage_terms: snakeizeKeys(
          retypedField(mintedTerms(editorFromCsv("Dana", ssnOnlyCsv)), "ssn4"),
        ),
        standardization: [{ output: "ssn4", input: "ssn", steps: [] }],
      }),
    );
    if (!result.success) throw new Error(result.error);
    expect(
      editorWithPastedConfiguration(
        editor,
        ssnOnlyCsv,
        result.terms,
        result.standardization,
      ).notLoaded,
    ).toEqual([
      {
        output: "ssn4",
        input: "ssn",
        reason: "other-name",
        fieldType: "ssn",
        builtType: "ssn4",
      },
    ]);
  });

  test("the import guard refuses a changed field type in its own words, with the rename remedy where the name is the cause", () => {
    const editor = editorFromCsv("Dana", ssnOnlyCsv);
    const result = importLinkageTerms(
      stringifyYaml({
        linkage_terms: snakeizeKeys(
          retypedField(mintedTerms(editorFromCsv("Dana", ssnOnlyCsv)), "ssn4"),
        ),
        standardization: [{ output: "ssn4", input: "ssn", steps: [] }],
      }),
    );
    if (!result.success) throw new Error(result.error);
    const loaded = editorWithPastedConfiguration(
      editor,
      ssnOnlyCsv,
      result.terms,
      result.standardization,
    );
    expect(
      importedConstraintDivergenceMessage(result.terms, loaded.editor.draft),
    ).toBe(
      "ssn4: these terms declare it as a Social Security number field, but " +
        "your columns build a field of that name as a Last 4 of Social " +
        "Security number field, so the terms are refused. The name ssn4 " +
        "cannot name a Social Security number field, because it is the " +
        "standard name of a Last 4 of Social Security number field. Rename " +
        "the field in the configuration, then paste the configuration again.",
    );
  });

  test("column edits preserve authored keys", () => {
    const seeded = editorFromCsv("Dana", csv);
    const keyNames = (candidate: typeof seeded) =>
      candidate.draft.keys.map((entry) => entry.key.name);

    const { editor: reconciled } = editorWithColumnType(
      seeded,
      csv,
      "ssn4",
      "other",
    );
    expect(keyNames(reconciled).length).toBeLessThan(keyNames(seeded).length);

    const authored = editorWithAuthoredDraft(seeded, seeded.draft);
    const { editor: preserved } = editorWithColumnType(
      authored,
      csv,
      "ssn4",
      "other",
    );
    expect(keyNames(preserved)).toEqual(keyNames(seeded));
  });

  test("agreement fields flow into the minted terms and the ledger", () => {
    const editor = editorWithLegalAgreement(editorFromCsv("Dana", csv), {
      reference: "MOU-2025-0042",
      purpose: "Program evaluation",
      expirationDate: "2099-12-31",
      expirationDateIncomplete: false,
    });
    const terms = mintedTerms(editor);
    expect(terms.legalAgreement?.reference).toBe("MOU-2025-0042");
    expect(inviterRailFacts(editor)[2].fact).toBe("MOU-2025-0042");
    expect(ledgerValue(editor, "Agreement").value).toBe("MOU-2025-0042");
  });

  test("sealed sessions refuse the tab mutators", () => {
    const donorTerms = mintedTerms(editorFromCsv("Dana", csv));
    const sealed = sealEditor(editorFromCsv("Dana", csv));
    expect(editorWithKeyMoved(sealed, 0, 1)).toBe(sealed);
    expect(editorWithKeyEnabled(sealed, 0, false)).toBe(sealed);
    expect(editorWithLinkageStrategy(sealed, "single-pass")).toBe(sealed);
    expect(
      editorWithLegalAgreement(sealed, {
        reference: "x",
        purpose: "y",
        expirationDate: "2099-01-01",
        expirationDateIncomplete: false,
      }),
    ).toBe(sealed);
    expect(editorWithFieldSteps(sealed, "name", [])).toBe(sealed);
    expect(editorWithAuthoredDraft(sealed, sealed.draft)).toBe(sealed);
    expect(editorWithImportedTerms(sealed, csv, donorTerms)).toBe(sealed);
  });
});

describe("a column retype reconciles standardization even with authored keys", () => {
  // The reviewer's exact repro seed: retyping first_name -> last_name once expert
  // mode or an import has marked the key set author-controlled must still drop the
  // stale first_name cleaning, so no first_name-named field typed last_name reaches
  // the committed terms. Both name types share the name pipeline, so a step
  // comparison would miss the change -- reconcileStandardization judges the column
  // by its type across the edit.
  const retypeCsv: AcquiredCsv = {
    fileName: "seed.csv",
    sizeBytes: 1024,
    rawRows: [
      {
        first_name: "Ann",
        last_name: "Lee",
        dob: "01/02/1990",
        extra: "x",
      },
    ],
    columns: ["first_name", "last_name", "dob", "extra"],
    rowCount: 1,
  };

  function retypeFirstNameToLastName(editor: ReturnType<typeof editorFromCsv>) {
    return editorWithColumnType(editor, retypeCsv, "first_name", "last_name")
      .editor;
  }

  test("expert mode (editorWithAuthoredDraft) mints no mismatched field", () => {
    const seeded = editorFromCsv("Org", retypeCsv);
    // Enter expert mode: the current draft becomes author-controlled, so the
    // template key reconciliation stops running -- but the standardization must
    // still reconcile on a retype.
    const authored = editorWithAuthoredDraft(seeded, seeded.draft);
    const retyped = retypeFirstNameToLastName(authored);

    // The stale first_name-named transformation on the retyped column is gone.
    expect(
      retyped.draft.standardization.some(
        (t) => t.output === "first_name" && t.input === "first_name",
      ),
    ).toBe(false);

    // No name/type-mismatched field reaches buildAdvancedTerms, and no
    // first_name-named field survives at all (last_name is already covered).
    const terms = buildAdvancedTerms(retyped.draft);
    expect(
      terms.linkageFields.some(
        (f) => f.name === "first_name" && f.type === "last_name",
      ),
    ).toBe(false);
    expect(terms.linkageFields.some((f) => f.name === "first_name")).toBe(
      false,
    );

    // The re-derived last_name cleaning is present and the retyped column no longer
    // holds a stale first_name binding: every remaining transformation resolves to
    // a field typed to match its column.
    const fields = authoredLinkageFields(
      retyped.draft.metadata,
      retyped.draft.standardization,
    );
    expect(fields.some((f) => f.type === "last_name")).toBe(true);
    expect(fields.some((f) => f.type === "first_name")).toBe(false);
  });

  test("imported-draft path (editorWithImportedTerms) mints no mismatched field", () => {
    // Import a valid terms document so keysAuthored is set via the import path,
    // then retype through editorWithColumnType.
    const donor = editorFromCsv("Org", retypeCsv);
    const donorTerms = buildAdvancedTerms(donor.draft);
    const imported = editorWithImportedTerms(donor, retypeCsv, donorTerms);
    expect(imported.keysAuthored).toBe(true);

    const retyped = retypeFirstNameToLastName(imported);

    expect(
      retyped.draft.standardization.some(
        (t) => t.output === "first_name" && t.input === "first_name",
      ),
    ).toBe(false);
    const terms = buildAdvancedTerms(retyped.draft);
    expect(
      terms.linkageFields.some(
        (f) => f.name === "first_name" && f.type === "last_name",
      ),
    ).toBe(false);
  });

  test("authored keys survive the retype untouched", () => {
    // The keysAuthored protection is not weakened: reconciling the standardization
    // must not touch the author-controlled key set. The seeded keys hold a
    // first_name element; author them, retype, and confirm the key NAMES and order
    // are byte-identical (reconcileKeys, which would drop the now-unofferable
    // first_name key, must stay off the authored set).
    const seeded = editorFromCsv("Org", retypeCsv);
    const keyNames = (candidate: ReturnType<typeof editorFromCsv>) =>
      candidate.draft.keys.map((entry) => entry.key.name);
    const authored = editorWithAuthoredDraft(seeded, seeded.draft);

    const retyped = retypeFirstNameToLastName(authored);
    expect(keyNames(retyped)).toEqual(keyNames(seeded));
    expect(retyped.keysAuthored).toBe(true);

    // The guided path, by contrast, DOES reconcile the keys away, so the two paths
    // are demonstrably distinct.
    const guided = retypeFirstNameToLastName(seeded);
    expect(keyNames(guided)).not.toEqual(keyNames(seeded));
  });
});

describe("per-key dead-key verdict on the authoring surface", () => {
  // Author a self-defeating parse_date on a key element: input_format "MM/DD"
  // has no year, so parseDate drops every record for that element and the whole
  // key runs to a silent empty result. The columns still produce the field
  // (shape passes), so the shape check alone would pass it -- the dead check is
  // what catches it. The transform is authored onto the key ELEMENT (what the
  // expert editor edits), not the field standardization.
  function withDeadDobKey(
    editor: ReturnType<typeof editorFromCsv>,
    keyIndex: number,
  ): ReturnType<typeof editorFromCsv> {
    const keys = editor.draft.keys.map((entry, at) => {
      if (at !== keyIndex) return entry;
      const elements = entry.key.elements.map((element) =>
        element.field === "date_of_birth"
          ? {
              ...element,
              transform: [
                { function: "parse_date", params: { inputFormat: "MM/DD" } },
              ],
            }
          : element,
      );
      return { ...entry, key: { ...entry.key, elements } };
    });
    return editorWithAuthoredDraft(editor, { ...editor.draft, keys });
  }

  test("a value-killing parse_date flags the key dead, not unsatisfiable", () => {
    const editor = editorFromCsv("Dana", csv);
    // Key 0 (SSN4 + LN + DOB) holds a date_of_birth element the columns supply.
    const dead = withDeadDobKey(editor, 0);
    const verdict = keySatisfiabilityFor(dead);
    expect(verdict(0)?.fitness).toBe("dead");
  });

  test("a routine key is satisfiable, never flagged dead", () => {
    const editor = editorFromCsv("Dana", csv);
    const verdict = keySatisfiabilityFor(editor);
    // Every recommended key passes cleanly on the default setup: no new warning.
    for (const [index] of editor.draft.keys.entries())
      expect(verdict(index)?.fitness).toBe("satisfiable");
  });

  test("the dead verdict is scoped to the self-defeating key alone", () => {
    const editor = editorFromCsv("Dana", csv);
    const dead = withDeadDobKey(editor, 0);
    const verdict = keySatisfiabilityFor(dead);
    // Only the authored key is dead; its siblings keep their satisfiable badge.
    for (const [index] of dead.draft.keys.entries())
      expect(verdict(index)?.fitness).toBe(
        index === 0 ? "dead" : "satisfiable",
      );
  });

  test("a dead key blocks the mint gate, in the library's own words", () => {
    const editor = editorFromCsv("Dana", csv);
    const dead = withDeadDobKey(editor, 0);
    // An exchange runs every key its terms declare, so a key that can never match
    // is refused at the run boundary -- and therefore at the mint, before a partner
    // has accepted an invitation the inviter's own run would then refuse.
    const validation = reviewValidation(dead);
    expect(validation.canGenerate).toBe(false);
    expect(validation.errors.keys).toContain(
      "These terms cannot be run against your file",
    );
    // The shortfall fragment is the library's, so the editor and the refusal
    // that follows cannot describe one fault in two ways. Counts only, no key
    // names.
    expect(validation.errors.keys).toContain("drops every record");
  });
});

describe("the terms an opened configuration states in place of the draft's", () => {
  const uncovered = {
    fileName: "clients.csv",
    sizeBytes: 4096,
    rawRows: [],
    columns: ["member_code", "enrollment_ref"],
    rowCount: 1,
  };
  const editor = editorFromCsv("County Health", uncovered);
  const linkageTerms = getDefaultLinkageTerms("County Health");
  const metadata: Metadata = [
    {
      name: "first_name",
      type: "first_name",
      role: "linkage",
      isPayload: false,
    },
    { name: "program_code", type: "other", role: "payload", isPayload: true },
  ];
  const keyCount = `${linkageTerms.linkageKeys.length} keys`;

  test("the facts, the answers and the summary read the file's keys and columns", () => {
    const stated = openedTermsStated({ linkageTerms, metadata }, editor);
    const facts = inviterRailFacts(editor, undefined, stated);
    expect(facts.map(({ fact }) => fact)).toContain(keyCount);

    const rows = answersRows(editor, uncovered, {
      stated,
    });
    expect(
      rows.find(({ label }) => label === "Matching keys")?.value,
    ).toContain(keyCount);

    const ledger = inviterLedgerRows(
      editor,
      "sftp",
      "server-job",
      undefined,
      undefined,
      stated.linkageTerms,
    );
    const value = (label: string) =>
      ledger.find((row) => row.label === label)?.value;
    expect(value("Matched on")).toHaveLength(linkageTerms.linkageKeys.length);
    expect(JSON.stringify(value("You will send"))).toContain("program_code");
  });

  test("a file sharing no results is shown to send no column", () => {
    const stated = openedTermsStated(
      {
        linkageTerms: {
          ...linkageTerms,
          output: { expectsOutput: true, shareWithPartner: false },
        },
        metadata,
      },
      editor,
    );
    expect(
      rowOf(answersRows(editor, uncovered, { stated }), "Columns shared").value,
    ).toBe("None");
    expect(
      inviterLedgerRows(
        editor,
        "sftp",
        "server-job",
        undefined,
        undefined,
        stated.linkageTerms,
      ).find(({ label }) => label === "You will send")?.muted,
    ).toBe(NOTHING_SENT_BUT_MATCHING);
  });

  test("a block the file leaves out is the draft's", () => {
    const stated = openedTermsStated({ linkageTerms }, editor);
    expect(stated.metadata).toBe(editor.draft.metadata);
    expect(stated.standardization).toBe(editor.draft.standardization);
  });
});
