import { describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  CONSOLE_INVITER_SCREEN_INITIAL as INVITER_SCREEN_INITIAL,
  consoleInviterScreenReducer as inviterScreenReducer,
  openedTermsSaved,
  openedTermsStanding,
} from "@console/consoleInviterScreenModel";
import {
  applyOverUnsavedChangesHold,
  termsNotSavedLine,
} from "@console/mountedConfiguration";
import {
  editorFromCsv,
  editorWithAlgorithm,
  editorWithBlankColumnAllowed,
  editorWithColumnDisclosure,
  editorWithCommonIdName,
  editorWithDeduplicate,
  editorWithFieldSteps,
  editorWithIncludeMatchingKey,
  editorWithIncludeOwnColumns,
  editorWithKeyEnabled,
  editorWithLegalAgreement,
  editorWithLinkageStrategy,
  editorWithOutputDirection,
  sealEditor,
} from "@psi/inviterEditor";
import { openedStepsSettings, unsavedSteps } from "@console/unsavedSteps";
import { buildAdvancedInvite } from "@psi/authoring/advancedInvite";
import { editorWithLoadedTerms } from "@console/loadedConfig";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type { AdvancedInviteDraft } from "@psi/authoring/advancedInvite";
import type { ConnectionTuningDraft } from "@console/connectionTuningModel";
import type { DisclosedExchangeDocument } from "@alcove/console-job-api/disclosedConfiguration";
import type { ExchangeFilesDraft } from "@exchange/exchangeFilesModel";
import type { ConsoleInviterScreenState as InviterScreenState } from "@console/consoleInviterScreenModel";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";
import type { ReceiptsDraft } from "@psi/receiptsModel";
import type { UnsavedSteps } from "@console/unsavedSteps";

// Reading an opened alcove.yaml again drops what the steps hold and the file
// does not, so each field an operator edits is counted as unsaved. Every field
// of the state and its drafts is listed here, with an edit of it or why none
// counts, so a new one cannot be left out unseen. The other settings and the
// relays are held outside this state: consoleConfigurationLoad.test.ts.

const COLUMNS: Metadata = [
  {
    name: "client_id",
    type: "identifier",
    role: "identifier",
    isPayload: false,
  },
  { name: "first_name", type: "first_name", role: "linkage", isPayload: false },
  { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
  { name: "dob", type: "date_of_birth", role: "linkage", isPayload: false },
];

const CSV: AcquiredCsv = {
  fileName: "clients.csv",
  sizeBytes: 64,
  rawRows: [
    { client_id: "1", first_name: "Ann", last_name: "Lee", dob: "1990-01-02" },
  ],
  columns: COLUMNS.map(({ name }) => name),
  rowCount: 1,
};

const PROFILE: ProfiledJobInput = {
  name: CSV.fileName,
  sizeBytes: CSV.sizeBytes,
  modifiedAt: 1_700_000_000_000,
  rowCount: CSV.rowCount,
  columns: CSV.columns,
  sanitizedColumnPositions: [],
  columnSamples: new Map(),
  dateInputFormats: new Map(),
};

const DOCUMENT: DisclosedExchangeDocument = {
  channel: "sftp",
  server: { host: "sftp.partner.example", username: "county" },
  linkageTerms: getDefaultLinkageTerms("County Health", COLUMNS),
  metadata: COLUMNS,
};

function read(
  state: InviterScreenState,
  document: DisclosedExchangeDocument,
): InviterScreenState {
  return inviterScreenReducer(state, {
    type: "mounted-configuration-read",
    answer: { kind: "opened", document, carriedThrough: [], warnings: [] },
  });
}

/** The file's terms put on the steps, as the screen does after each read. */
function termsPlaced(
  state: InviterScreenState,
  csv: AcquiredCsv = CSV,
): InviterScreenState {
  const loaded = state.loadedConfiguration!;
  return inviterScreenReducer(state, {
    type: "loaded-terms-applied",
    file: csv,
    ...editorWithLoadedTerms(
      editorWithIncludeMatchingKey(
        editorWithIncludeOwnColumns(state.editor!, loaded.ownColumns),
        loaded.matchingKey,
      ),
      csv,
      loaded,
    ),
  });
}

function opened(
  document: DisclosedExchangeDocument = DOCUMENT,
  csv: AcquiredCsv = CSV,
): InviterScreenState {
  return termsPlaced(
    inviterScreenReducer(read(INVITER_SCREEN_INITIAL, document), {
      type: "console-file-seeded",
      source: PROFILE,
      delimiter: ",",
      acquired: csv,
      editor: editorFromCsv("County Health", csv),
      sanitizedPositions: [],
    }),
    csv,
  );
}

function unsavedIn(state: InviterScreenState): UnsavedSteps {
  const standing = openedTermsStanding(state);
  return unsavedSteps(state, standing, openedStepsSettings(state, standing));
}

const edited = (
  state: InviterScreenState,
  edit: (editor: InviterEditor) => InviterEditor,
): InviterScreenState =>
  inviterScreenReducer(state, {
    type: "editor-applied",
    editor: edit(state.editor!),
  });

const NONE: UnsavedSteps = { terms: false, settings: false };
const TERMS: UnsavedSteps = { terms: true, settings: false };
const SETTINGS: UnsavedSteps = { terms: false, settings: true };

test("steps as the file filled them hold nothing unsaved, on any channel", () => {
  expect(unsavedIn(opened())).toEqual(NONE);
  const { server: _server, ...shared } = DOCUMENT;
  expect(unsavedIn(opened({ ...shared, channel: "filedrop" }))).toEqual(NONE);
  expect(unsavedIn(opened({ ...shared, channel: "webrtc" }))).toEqual(NONE);
});

/** An edit of a field, or why the field counts for nothing. */
type Listed<TEdit> = TEdit | string;

const removeFirstStep = (editor: InviterEditor): InviterEditor => {
  const field = editor.draft.standardization.find(
    ({ steps }) => (steps?.length ?? 0) > 0,
  )!;
  return editorWithFieldSteps(editor, field.output, field.steps!.slice(1));
};

const DRAFT: Record<
  keyof AdvancedInviteDraft,
  Listed<{ edit: (editor: InviterEditor) => InviterEditor; is: UnsavedSteps }>
> = {
  outputDirection: {
    edit: (editor) => editorWithOutputDirection(editor, "inviter"),
    is: TERMS,
  },
  algorithm: {
    edit: (editor) => editorWithAlgorithm(editor, "psi-c"),
    is: TERMS,
  },
  deduplicate: {
    edit: (editor) => editorWithDeduplicate(editor, !editor.draft.deduplicate),
    is: TERMS,
  },
  linkageStrategy: {
    edit: (editor) =>
      editorWithLinkageStrategy(
        editor,
        editor.draft.linkageStrategy === "cascade" ? "single-pass" : "cascade",
      ),
    is: TERMS,
  },
  legalAgreement: {
    edit: (editor) =>
      editorWithLegalAgreement(editor, {
        reference: "MOU 4",
        purpose: "",
        expirationDate: "",
        expirationDateIncomplete: false,
      }),
    is: TERMS,
  },
  metadata: {
    edit: (editor) =>
      editorWithColumnDisclosure(editor, CSV, "client_id", "ignored").editor,
    is: TERMS,
  },
  standardization: { edit: removeFirstStep, is: TERMS },
  keys: {
    edit: (editor) => editorWithKeyEnabled(editor, 0, false),
    is: TERMS,
  },
  includeOwnColumns: {
    edit: (editor) => editorWithIncludeOwnColumns(editor, "all"),
    is: SETTINGS,
  },
  includeMatchingKey: {
    edit: (editor) => editorWithIncludeMatchingKey(editor, true),
    is: SETTINGS,
  },
  allowedBlankColumns: {
    edit: (editor) => editorWithBlankColumnAllowed(editor, "dob", true),
    is: SETTINGS,
  },
  commonIdNames: "names a common ID field, tested below",
  identity: "a read keeps the name typed, tested below",
  lifetimeSeconds: "the invitation's, and a run in place makes none",
  precisionFloorSelection: "chooses the keys, which are compared",
  importedLinkageFields: "set only by a load",
  unloadedCommonIds: "set only by a load",
  heldTermsSettings: "set only by a load",
};

const FILES: Record<
  keyof ExchangeFilesDraft,
  Listed<Partial<ExchangeFilesDraft>>
> = {
  retainFiles: { retainFiles: true },
  timestampInFilename: { timestampInFilename: "on" },
  locklessRendezvous: { locklessRendezvous: "on" },
  peerId: { peerId: "county" },
  writeWithoutRenaming: { writeWithoutRenaming: true },
  loadedPeerIdTemplate: "set only by a load",
};

const FIVE = { magnitude: "5", unit: "s" } as const;
const TUNING: Record<
  keyof ConnectionTuningDraft,
  Listed<Partial<ConnectionTuningDraft>>
> = {
  pollInterval: { pollInterval: FIVE },
  peerTimeout: { peerTimeout: FIVE },
  inactivityTimeout: { inactivityTimeout: FIVE },
  serverConnectTimeout: { serverConnectTimeout: FIVE },
  maxReconnectAttempts: { maxReconnectAttempts: "7" },
  connectionPerPoll: { connectionPerPoll: true },
  ignoreFilesOlderThan: { ignoreFilesOlderThan: FIVE },
  ignoreFilesOlderThanInfinite: { ignoreFilesOlderThanInfinite: true },
};

const RECEIPTS: Record<keyof ReceiptsDraft, Listed<Partial<ReceiptsDraft>>> = {
  mode: { mode: "certificate" },
  retentionDisposition: { retentionDisposition: "binder 4" },
  maxAgeEnabled: { maxAgeEnabled: true },
  maxAgeDays: { maxAgeEnabled: true, maxAgeDays: 45 },
  ownFingerprint: "the console's answer, not an input",
  boundIdentity: "the console's answer, not an input",
  identityLocation:
    "a read keeps it where the file names no signing key file, and a save " +
    "writes none over one the file names",
};

const STATE: Record<
  keyof InviterScreenState,
  Listed<(state: InviterScreenState) => InviterScreenState>
> = {
  openedSftpEdit: (state) =>
    inviterScreenReducer(state, {
      type: "opened-sftp-edited",
      edited: { ...state.loadedSftpForm!, host: "other.example.org" },
    }),
  delimiterChoice: (state) => ({
    ...state,
    delimiterChoice: { option: "other", other: "|" },
  }),
  editor: "its draft, field by field",
  exchangeFiles: "field by field",
  connectionTuning: "field by field",
  receipts: "field by field",
  name: "a read keeps the name typed, tested below",
  nameFromConfiguration: "set only by a load",
  mountedConfiguration: "the file as the console read it",
  loadedSftpForm: "set only by a load",
  loadedConfiguration: "set only by a load",
  loadedTermsFile: "set only by a load",
  loadedTermsBaseline: "set only by a load",
  loadedStepsText: "set only by a load",
  openedConfigurationKeys: "set only by a load",
  openedOwnSettings: "set only by a load",
  acquired: "the input file, which a read keeps",
  consoleSource: "the input file, which a read keeps",
  consoleSourceDelimiter: "the input file, which a read keeps",
  setAside: "the input file, which a read keeps",
  runDiagnostics: "for one run, which a read keeps",
  sftpInfo: "the console's connection for new invitations",
  rendezvous: "the console's report of its shared folder",
  invitation: "what a start gives",
  acceptKitExchange: "what a start gives",
  keptFilesNotice: "what a start gives",
  mintedOverKeptConfiguration: "what a start gives",
  minting: "what the page is doing",
  section: "what the page shows",
  lastSpineStep: "what the page shows",
  expertMode: "what the page shows",
  createAlert: "what the page shows",
  unread: "what the page shows",
  sanitizedPositions: "what the page shows",
  announcement: "what the page shows",
  problemsBeforeEdit: "what the page shows",
  editorAnnouncement: "what the page shows",
};

/** The fields of `listed` with an edit. */
function edits<TEdit>(
  listed: Record<string, Listed<TEdit>>,
): Array<[string, TEdit]> {
  return Object.entries(listed).filter(
    (entry): entry is [string, TEdit] => typeof entry[1] !== "string",
  );
}

describe("an edit of each field counts as not in the file", () => {
  test.each(edits(DRAFT))("the draft's %s", (_name, { edit, is }) => {
    expect(unsavedIn(edited(opened(), edit))).toEqual(is);
  });

  test.each(edits(FILES))("the file handling's %s", (_name, change) => {
    const state = opened();
    expect(
      unsavedIn({
        ...state,
        exchangeFiles: { ...state.exchangeFiles, ...change },
      }),
    ).toEqual(SETTINGS);
  });

  test.each(edits(TUNING))("the connection tuning's %s", (_name, change) => {
    const state = opened();
    expect(
      unsavedIn({
        ...state,
        connectionTuning: { ...state.connectionTuning, ...change },
      }),
    ).toEqual(SETTINGS);
  });

  test.each(edits(RECEIPTS))("the receipts' %s", (_name, change) => {
    const state = opened();
    expect(
      unsavedIn({ ...state, receipts: { ...state.receipts, ...change } }),
    ).toEqual(SETTINGS);
  });

  test.each(edits(STATE))("the state's %s", (_name, edit) => {
    expect(unsavedIn(edit(opened()))).toEqual(SETTINGS);
  });
});

test("a common ID's name counts", () => {
  const columns: Metadata = [
    ...COLUMNS,
    { name: "member", type: "common_id", role: "linkage", isPayload: false },
  ];
  const state = opened(
    {
      ...DOCUMENT,
      linkageTerms: {
        ...DOCUMENT.linkageTerms,
        linkageFields: [{ name: "member", type: "common_id" }],
        linkageKeys: [{ name: "Member", elements: [{ field: "member" }] }],
      },
      metadata: columns,
    },
    {
      ...CSV,
      columns: columns.map(({ name }) => name),
      rawRows: [{ ...CSV.rawRows[0], member: "7" }],
    },
  );
  expect(unsavedIn(state)).toEqual(NONE);
  const named = edited(state, (editor) =>
    editorWithCommonIdName(editor, "member", "case_number"),
  );
  expect(unsavedIn(named).terms).toBe(true);
});

test("a name typed is no unsaved change, since a read keeps it", () => {
  const named = inviterScreenReducer(opened(), {
    type: "name-changed",
    name: "Dana Okafor",
  });
  expect(openedTermsStanding(named)?.renamed).toBe(true);
  expect(unsavedIn(named)).toEqual(NONE);
  const again = termsPlaced(read(named, DOCUMENT));
  expect(again.name).toBe("Dana Okafor");
  expect(again.editor?.draft.identity).toBe("Dana Okafor");
});

test("a cleaning step put back as the file has it no longer counts", () => {
  const state = opened();
  const { output, steps } = state.editor!.draft.standardization.find(
    (field) => (field.steps?.length ?? 0) > 0,
  )!;
  const removed = edited(state, removeFirstStep);
  expect(unsavedIn(removed)).toEqual(TERMS);
  expect(
    unsavedIn(
      edited(removed, (editor) => editorWithFieldSteps(editor, output, steps)),
    ),
  ).toEqual(NONE);
});

test("a cleaning step a start saved no longer counts", () => {
  const removed = edited(opened(), removeFirstStep);
  const session = removed.editor!;
  expect(
    unsavedIn(
      inviterScreenReducer(
        removed,
        openedTermsSaved(session, buildAdvancedInvite(session.draft))!,
      ),
    ),
  ).toEqual(NONE);
});

test("a cleaning step counts together with an own setting", () => {
  const state = edited(opened(), removeFirstStep);
  expect(
    unsavedIn({
      ...state,
      receipts: { ...state.receipts, retentionDisposition: "binder 4" },
    }),
  ).toEqual({ terms: true, settings: true });
});

test("the file's blank column marks are held before an input file is chosen", () => {
  const document = { ...DOCUMENT, allowedBlankColumns: ["dob"] };
  expect(unsavedIn(read(INVITER_SCREEN_INITIAL, document))).toEqual(NONE);
});

test("a delimiter that does not resolve counts", () => {
  const state = opened();
  expect(
    unsavedIn({ ...state, delimiterChoice: { option: "other", other: "" } })
      .settings,
  ).toBe(true);
});

test("terms a run sealed are not unsaved, and a setting changed since is", () => {
  const state = edited(opened(), removeFirstStep);
  const sealed = { ...state, editor: sealEditor(state.editor!) };
  expect(unsavedIn(sealed)).toEqual(NONE);
  expect(
    unsavedIn({
      ...sealed,
      receipts: { ...sealed.receipts, retentionDisposition: "binder 4" },
    }),
  ).toEqual(SETTINGS);
});

test("the hold names what saves the change and what drops it", () => {
  expect(
    applyOverUnsavedChangesHold({ terms: false, placedInPart: true }),
  ).toBe(
    "Your changes are not in alcove.yaml yet, and applying this update would drop them. Choose Save changes to alcove.yaml first, or undo them.",
  );
  expect(
    applyOverUnsavedChangesHold({ terms: true, placedInPart: false }),
  ).toBe(
    "Your changes are not in alcove.yaml yet, and applying this update would drop them. Choose Start exchange, which saves them first, or undo them.",
  );
  expect(applyOverUnsavedChangesHold({ terms: true, placedInPart: true })).toBe(
    "Your changes are not in alcove.yaml yet, and applying this update would drop them. Choose Start exchange, which saves them first, or close the configuration and open it again without them.",
  );
});

test("a save names what it left out and what writes it", () => {
  const line = (
    runWithheld: boolean,
    termsEdited: boolean,
    placedInPart = false,
    reopenRefused = false,
  ) =>
    termsNotSavedLine({
      reopenRefused,
      runWithheld,
      termsEdited,
      placedInPart,
    });
  const leftOut =
    "Your changes to the terms, column roles or cleaning steps are not in alcove.yaml yet.";
  expect(line(false, false)).toBe(
    `${leftOut} Choose Start exchange, which saves them first, or undo them.`,
  );
  const update =
    "Choose Save and make a terms update, which saves them and makes the update your partner applies, or";
  expect(line(false, true)).toBe(`${leftOut} ${update} undo them.`);
  expect(line(false, true, true)).toBe(
    `${leftOut} ${update} close the configuration and open it again without them.`,
  );
  for (const runWithheld of [false, true])
    for (const termsEdited of [false, true])
      expect(line(runWithheld, termsEdited, true, true)).toBe(
        `${leftOut} Make them again after you choose "Go back to editing".`,
      );
  expect(line(false, false, true)).toBe(
    `${leftOut} Choose Start exchange, which saves them first, or close the configuration and open it again without them.`,
  );
  const fix =
    "Fix the .alcove.key problem shown on this step, open alcove.yaml again, make the changes again and choose";
  expect(line(true, true)).toBe(
    `${leftOut} ${fix} Save and make a terms update, or edit alcove.yaml.`,
  );
  expect(line(true, false)).toBe(
    `${leftOut} ${fix} Start exchange, or edit alcove.yaml.`,
  );
});
