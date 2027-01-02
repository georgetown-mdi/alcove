import { isDeepStrictEqual } from "node:util";

import { describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  CONSOLE_INVITER_SCREEN_INITIAL,
  consoleInviterScreenReducer,
  consoleInviterScreenStart,
  openedTermsStanding,
} from "@console/consoleInviterScreenModel";
import {
  WEB_INVITER_SCREEN_INITIAL,
  webInviterScreenReducer,
} from "@web/webInviterScreenModel";
import {
  editorFromCsv,
  editorWithIdentity,
  editorWithIncludeOwnColumns,
  editorWithKeyEnabled,
  sealEditor,
} from "@psi/inviterEditor";
import { CONNECTION_TUNING_DEFAULT } from "@console/connectionTuningModel";
import { EMPTY_SAVE_FIELDS } from "@exchange/saveExchangeModel";
import { EXCHANGE_FILES_DEFAULT } from "@exchange/exchangeFilesModel";
import { RECEIPTS_DEFAULT } from "@psi/receiptsModel";

import type {
  ConsoleInviterScreenAction,
  ConsoleInviterScreenState,
} from "@console/consoleInviterScreenModel";
import type {
  FileUnread,
  InviterScreenState,
} from "@exchange/inviterScreenModel";
import type {
  WebInviterScreenAction,
  WebInviterScreenState,
} from "@web/webInviterScreenModel";
import type { AcceptKitExchange } from "@exchange/acceptKit";
import type { AcquiredCsv } from "@psi/inviterEditor";
import type { AlertContent } from "@components/csvIntake";
import type { GeneratedInvitation } from "@psi/invitation";
import type { MountedConfigurationAnswer } from "@psi/jobClient/mountedConfigClient";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";

// Each app's reducer adds its own part of an action to the shared one. Every
// transition here starts from a state whose fields are all set, and is compared
// whole, so a field an action leaves is held as firmly as one it moves.

const COLUMNS = ["client_id", "first_name", "last_name", "dob", "ssn4"];
const csvNamed = (fileName: string): AcquiredCsv => ({
  fileName,
  sizeBytes: 4096,
  rawRows: [Object.fromEntries(COLUMNS.map((column) => [column, "1"]))],
  columns: COLUMNS,
  rowCount: 1,
});
const profileOf = (csv: AcquiredCsv): ProfiledJobInput => ({
  name: csv.fileName,
  sizeBytes: csv.sizeBytes,
  modifiedAt: 1_700_000_000_000,
  rowCount: csv.rowCount,
  columns: csv.columns,
  sanitizedColumnPositions: [],
  columnSamples: new Map(),
  dateInputFormats: new Map(),
});

const HELD_CSV = csvNamed("clients.csv");
const NEXT_CSV = csvNamed("clients-july.csv");
const HELD_EDITOR = editorFromCsv("Dana Okafor", HELD_CSV);
const NEXT_EDITOR = editorWithIncludeOwnColumns(HELD_EDITOR, "all");

const HELD: AlertContent = { title: "Held", message: "Said before." };
const UNREAD: FileUnread = { kind: "failed", message: "It is empty." };
const REFUSED: FileUnread = { kind: "unnamed", emptyPositions: [3] };

const invitationNamed = (encoded: string): GeneratedInvitation => ({
  encoded,
  deepLink: `https://example.test/accept#${encoded}`,
  sharedSecret: "not-a-real-secret",
  expires: "2026-01-02T03:04:05.000Z",
  linkageTerms: getDefaultLinkageTerms("Dana Okafor"),
  rawRows: HELD_CSV.rawRows,
  columns: HELD_CSV.columns,
});
const HELD_INVITATION = invitationNamed("held-invitation-placeholder");
const NEXT_INVITATION = invitationNamed("next-invitation-placeholder");
const HELD_KIT: AcceptKitExchange = {
  endpoint: { channel: "filedrop", path: "held" },
  retainFiles: true,
  locklessRendezvous: false,
};
const NEXT_KIT: AcceptKitExchange = {
  ...HELD_KIT,
  endpoint: { channel: "filedrop", path: "next" },
};

const SHARED_HELD = {
  name: "Dana Okafor",
  section: "review",
  lastSpineStep: "review",
  acquired: HELD_CSV,
  editor: HELD_EDITOR,
  unread: UNREAD,
  sanitizedPositions: [1],
  announcement: "Said before.",
  problemsBeforeEdit: ["Listed before."],
  invitation: HELD_INVITATION,
  acceptKitExchange: HELD_KIT,
  minting: true,
  createAlert: HELD,
  expertMode: true,
  editorAnnouncement: "Said before.",
  exchangeFiles: { ...EXCHANGE_FILES_DEFAULT, peerId: "county" },
  delimiterChoice: { option: "|", other: "" },
} satisfies InviterScreenState;

/** Each field `held` leaves as the screen first has it, where a transition
 * that wrongly reset it would pass unseen. */
function fieldsNotSet<TState extends object>(held: TState, initial: TState) {
  return (Object.keys(held) as Array<keyof TState>).filter((field) =>
    isDeepStrictEqual(held[field], initial[field]),
  );
}

/** An SFTP `alcove.yaml` opened by the console. */
const answerWith = (tokenMaxAgeDays?: number) => ({
  type: "mounted-configuration-read" as const,
  answer: {
    kind: "opened",
    document: {
      channel: "sftp",
      server: { host: "sftp.example.org", username: "county" },
      linkageTerms: getDefaultLinkageTerms("County Health"),
      ...(tokenMaxAgeDays !== undefined ? { tokenMaxAgeDays } : {}),
    },
    carriedThrough: [],
    warnings: [],
  } satisfies MountedConfigurationAnswer as Extract<
    MountedConfigurationAnswer,
    { kind: "opened" }
  >,
});

describe("the web app's screen after one action", () => {
  const FILE = new File(["client_id\n1\n"], "clients.csv");
  const NEXT_FILE = new File(["client_id\n1\n"], "clients-july.csv");
  const NEXT_CHOICE = { name: NEXT_FILE.name, chosenAt: 3400, dropped: true };
  const SAVED = {
    invitation: HELD_INVITATION,
    fileName: "alcove.yaml",
    fields: EMPTY_SAVE_FIELDS,
  };
  const held: WebInviterScreenState = {
    ...WEB_INVITER_SCREEN_INITIAL,
    ...SHARED_HELD,
    sourceFile: FILE,
    reading: true,
    fileChoice: { name: "clients.csv", chosenAt: 1200, dropped: false },
    saveFields: { ...EMPTY_SAVE_FIELDS, host: "sftp.example.org" },
    saveTerms: HELD_EDITOR,
    savedExchange: SAVED,
    savedReplaced: true,
    saving: true,
    saveAlert: HELD,
    sftpSaveFilePreferred: true,
    browserSigning: { kind: "on", identity: undefined },
    inviterAllowedRelays: "relay.example.org",
    allowedRelaysEdited: true,
    demoActive: true,
    nameFromSample: true,
    manageOffer: { status: "deposited", turnToken: "stored" },
  };
  const IDLE = { manageOffer: { status: "idle" } } as const;
  /** What goes with the terms being saved, once an edit drops them. */
  const DROPPED = {
    saveTerms: undefined,
    savedExchange: undefined,
    saveAlert: undefined,
  } as const;

  const moves: Array<
    [string, WebInviterScreenAction, Partial<WebInviterScreenState>]
  > = [
    [
      "a read begun",
      { type: "read-started" },
      {
        fileChoice: undefined,
        demoActive: false,
        unread: undefined,
        editorAnnouncement: "",
      },
    ],
    [
      "a read begun of a file chosen with the drop zone",
      { type: "read-started", fileChoice: NEXT_CHOICE },
      {
        fileChoice: NEXT_CHOICE,
        name: "",
        nameFromSample: false,
        demoActive: false,
        unread: undefined,
        editorAnnouncement: "",
      },
    ],
    [
      "a file read",
      {
        type: "file-acquired",
        acquired: NEXT_CSV,
        file: NEXT_FILE,
        editor: NEXT_EDITOR,
        sanitizedPositions: [2],
        announcement: "Needs a key.",
      },
      {
        acquired: NEXT_CSV,
        sourceFile: NEXT_FILE,
        editor: NEXT_EDITOR,
        sanitizedPositions: [2],
        ...DROPPED,
        unread: undefined,
        editorAnnouncement: "Needs a key.",
      },
    ],
    [
      "a read refused",
      {
        type: "read-discarded",
        unread: REFUSED,
        sanitizedPositions: [2],
      },
      {
        ...DROPPED,
        acquired: undefined,
        editor: undefined,
        sourceFile: undefined,
        demoActive: false,
        unread: REFUSED,
        sanitizedPositions: [2],
      },
    ],
    [
      "the sample cleared",
      { type: "sample-cleared" },
      {
        ...IDLE,
        ...DROPPED,
        name: "",
        nameFromSample: false,
        acquired: undefined,
        editor: undefined,
        sourceFile: undefined,
        demoActive: false,
        unread: undefined,
        sanitizedPositions: [],
        reading: false,
        invitation: undefined,
        acceptKitExchange: undefined,
      },
    ],
    [
      "an edit",
      { type: "editor-applied", editor: NEXT_EDITOR },
      { ...DROPPED, editor: NEXT_EDITOR, editorAnnouncement: "" },
    ],
    [
      "a transport chosen",
      { type: "transport-chosen", editor: NEXT_EDITOR },
      { ...DROPPED, editor: NEXT_EDITOR, editorAnnouncement: "" },
    ],
    [
      "SFTP moved to this browser",
      { type: "sftp-save-file-preferred", preferred: false },
      { ...DROPPED, sftpSaveFilePreferred: false },
    ],
    [
      "the terms sealed for a saved file",
      { type: "save-routed", editor: NEXT_EDITOR },
      {
        ...DROPPED,
        editor: sealEditor(NEXT_EDITOR),
        saveTerms: NEXT_EDITOR,
        savedReplaced: false,
      },
    ],
    [
      "a mint",
      {
        type: "invitation-minted",
        editor: NEXT_EDITOR,
        invitation: NEXT_INVITATION,
        acceptKitExchange: NEXT_KIT,
      },
      {
        ...IDLE,
        editor: sealEditor(NEXT_EDITOR),
        savedReplaced: false,
        invitation: NEXT_INVITATION,
        acceptKitExchange: NEXT_KIT,
      },
    ],
    [
      "a start over",
      { type: "started-over" },
      {
        ...IDLE,
        invitation: undefined,
        acceptKitExchange: undefined,
        saveTerms: undefined,
        savedExchange: undefined,
        savedReplaced: false,
      },
    ],
    [
      "a deposit begun",
      { type: "manage-offer-started", turnToken: "not-held" },
      { manageOffer: { status: "depositing", turnToken: "not-held" } },
    ],
    [
      "a deposit made",
      {
        type: "manage-offer-deposited",
        turnToken: "not-held",
      },
      {
        manageOffer: {
          status: "deposited",
          turnToken: "not-held",
        },
      },
    ],
  ];

  test("a read ended before it landed leaves no file, the earlier one included", () => {
    const abandoned = webInviterScreenReducer(
      webInviterScreenReducer(held, { type: "read-started" }),
      { type: "read-abandoned" },
    );
    expect(abandoned.reading).toBe(false);
    expect(abandoned.acquired).toBeUndefined();
    expect(abandoned.sourceFile).toBeUndefined();
    expect(abandoned.sanitizedPositions).toEqual([]);
    expect(abandoned.name).toBe(held.name);
  });

  test("starts from a state whose fields are all set", () => {
    expect(fieldsNotSet(held, WEB_INVITER_SCREEN_INITIAL)).toEqual([]);
  });

  test.each(moves)("%s", (_name, action, change) => {
    expect(webInviterScreenReducer(held, action)).toEqual({
      ...held,
      ...change,
    });
  });

  const reduce = (
    ...actions: Array<WebInviterScreenAction>
  ): WebInviterScreenState =>
    actions.reduce(webInviterScreenReducer, {
      ...held,
      savedReplaced: false,
    });
  const LEFT_SAVE: Array<WebInviterScreenAction> = [
    { type: "save-routed", editor: HELD_EDITOR },
    { type: "exchange-file-saved", terms: HELD_EDITOR, saved: SAVED },
    { type: "section-shown", section: "review" },
  ];

  test("the steps take edits again after the save surface, and the saved file stays until one is made", () => {
    const back = reduce(...LEFT_SAVE);
    expect(back.editor).toEqual(HELD_EDITOR);
    expect(back.savedExchange).toBe(SAVED);

    const again = webInviterScreenReducer(back, {
      type: "section-shown",
      section: "save",
    });
    expect(again.editor).toEqual(sealEditor(HELD_EDITOR));
    expect(again.savedExchange).toBe(SAVED);
  });

  test("an edit after the save surface drops the saved file and says so", () => {
    const edited = reduce(...LEFT_SAVE, {
      type: "editor-applied",
      editor: NEXT_EDITOR,
    });
    expect(edited.editor).toBe(NEXT_EDITOR);
    expect(edited.savedExchange).toBeUndefined();
    expect(edited.savedReplaced).toBe(true);
  });

  test("a save that lands after an edit is not taken for the edited terms", () => {
    const late = reduce(
      { type: "save-routed", editor: HELD_EDITOR },
      { type: "section-shown", section: "review" },
      { type: "editor-applied", editor: NEXT_EDITOR },
      { type: "exchange-file-saved", terms: HELD_EDITOR, saved: SAVED },
    );
    expect(late.savedExchange).toBeUndefined();
    expect(late.savedReplaced).toBe(true);
  });
});

describe("the console's screen after one action", () => {
  const read = consoleInviterScreenReducer(
    CONSOLE_INVITER_SCREEN_INITIAL,
    answerWith(),
  );
  const held: ConsoleInviterScreenState = {
    ...CONSOLE_INVITER_SCREEN_INITIAL,
    ...SHARED_HELD,
    nameFromConfiguration: "County Health",
    mountedConfiguration: read.mountedConfiguration,
    loadedConfiguration: read.loadedConfiguration,
    loadedSftpForm: read.loadedSftpForm,
    openedSftpEdit: { ...read.loadedSftpForm!, host: "typed.example.org" },
    openedOwnSettings: read.openedOwnSettings,
    loadedTermsFile: HELD_CSV,
    loadedTermsBaseline: "the terms the file states",
    loadedStepsText: "the terms the steps built",
    openedConfigurationKeys: "the keys the file states",
    connectionTuning: {
      ...CONNECTION_TUNING_DEFAULT,
      maxReconnectAttempts: "7",
    },
    consoleSource: profileOf(HELD_CSV),
    consoleSourceDelimiter: "|",
    setAside: {
      source: profileOf(NEXT_CSV),
      acquired: NEXT_CSV,
      editor: NEXT_EDITOR,
    },
    keptFilesNotice: "Created over the alcove.yaml in your folder.",
    mintedOverKeptConfiguration: true,
    sftpInfo: { connection: { host: "sftp.example.org", path: "/exchange" } },
    rendezvous: { configured: true },
    runDiagnostics: {
      diagnosticRun: true,
      sweepExchangeFiles: true,
      sweepConfirmed: true,
    },
    receipts: { ...RECEIPTS_DEFAULT, retentionDisposition: "Binder 4" },
  };
  const UNCONFIRMED = {
    diagnosticRun: true,
    sweepExchangeFiles: true,
    sweepConfirmed: false,
  };
  const NO_FILE = {
    acquired: undefined,
    editor: undefined,
    consoleSource: undefined,
    consoleSourceDelimiter: undefined,
    setAside: {
      source: profileOf(HELD_CSV),
      acquired: HELD_CSV,
      editor: HELD_EDITOR,
    },
  };
  /** What a file taken leaves of the one before it. */
  const TAKEN = { unread: undefined, setAside: undefined };

  const moves: Array<
    [string, ConsoleInviterScreenAction, Partial<ConsoleInviterScreenState>]
  > = [
    [
      "a file committed",
      {
        type: "console-file-seeded",
        source: profileOf(NEXT_CSV),
        delimiter: "|",
        acquired: NEXT_CSV,
        editor: NEXT_EDITOR,
        sanitizedPositions: [2],
        announcement: "Needs a key.",
      },
      {
        consoleSource: profileOf(NEXT_CSV),
        acquired: NEXT_CSV,
        editor: NEXT_EDITOR,
        sanitizedPositions: [2],
        ...TAKEN,
        editorAnnouncement: "Needs a key.",
      },
    ],
    [
      "a file committed with nothing to say of it",
      {
        type: "console-file-seeded",
        source: profileOf(NEXT_CSV),
        delimiter: "|",
        acquired: NEXT_CSV,
        editor: NEXT_EDITOR,
        sanitizedPositions: [],
      },
      {
        consoleSource: profileOf(NEXT_CSV),
        acquired: NEXT_CSV,
        editor: NEXT_EDITOR,
        sanitizedPositions: [],
        ...TAKEN,
        editorAnnouncement: "",
      },
    ],
    [
      "the same file profiled again",
      {
        type: "console-file-reprofiled",
        source: profileOf(NEXT_CSV),
        delimiter: "|",
        acquired: NEXT_CSV,
        editor: NEXT_EDITOR,
        sanitizedPositions: [2],
        announcement: "Re-profiled.",
      },
      {
        consoleSource: profileOf(NEXT_CSV),
        acquired: NEXT_CSV,
        editor: NEXT_EDITOR,
        loadedTermsFile: NEXT_CSV,
        sanitizedPositions: [2],
        ...TAKEN,
        editorAnnouncement: "Re-profiled.",
      },
    ],
    [
      "a commit voided by a separator change",
      { type: "console-file-voided", failed: false },
      { ...NO_FILE, unread: undefined, sanitizedPositions: [] },
    ],
    [
      "a commit voided by a file that could not be read",
      { type: "console-file-voided", failed: true },
      { ...NO_FILE, unread: { kind: "explained" }, sanitizedPositions: [] },
    ],
    [
      "a read refused",
      {
        type: "read-discarded",
        unread: REFUSED,
        sanitizedPositions: [2],
      },
      { ...NO_FILE, unread: REFUSED, sanitizedPositions: [2] },
    ],
    [
      "a delimiter the file was not read by",
      { type: "delimiter-chosen", choice: { option: ",", other: "" } },
      {
        ...NO_FILE,
        delimiterChoice: { option: ",", other: "" },
        section: "file",
        lastSpineStep: "file",
        sanitizedPositions: [],
        unread: { kind: "separator", usable: true },
      },
    ],
    [
      "a transport chosen",
      { type: "transport-chosen", editor: NEXT_EDITOR },
      {
        editor: NEXT_EDITOR,
        editorAnnouncement: "",
        runDiagnostics: UNCONFIRMED,
      },
    ],
    [
      "an SFTP connection authored",
      {
        type: "sftp-connection-authored",
        connection: { host: "new.example.org", path: "/exchange" },
      },
      {
        sftpInfo: {
          connection: { host: "new.example.org", path: "/exchange" },
        },
        runDiagnostics: UNCONFIRMED,
      },
    ],
    ["a mint finished", { type: "mint-finished" }, { minting: false }],
    [
      "a mint over no kept alcove.yaml",
      {
        type: "invitation-minted",
        editor: NEXT_EDITOR,
        invitation: NEXT_INVITATION,
        acceptKitExchange: NEXT_KIT,
      },
      {
        editor: sealEditor(NEXT_EDITOR),
        invitation: NEXT_INVITATION,
        acceptKitExchange: NEXT_KIT,
        keptFilesNotice: undefined,
        mintedOverKeptConfiguration: false,
      },
    ],
    [
      "a start over",
      { type: "started-over" },
      {
        invitation: undefined,
        acceptKitExchange: undefined,
        keptFilesNotice: undefined,
        mintedOverKeptConfiguration: false,
      },
    ],
  ];

  test("starts from a state whose fields are all set", () => {
    expect(fieldsNotSet(held, CONSOLE_INVITER_SCREEN_INITIAL)).toEqual([]);
  });

  test.each(moves)("%s", (_name, action, change) => {
    expect(consoleInviterScreenReducer(held, action)).toEqual({
      ...held,
      ...change,
    });
  });

  test("a mint begun", () => {
    expect(
      consoleInviterScreenReducer(
        { ...held, minting: false },
        { type: "mint-started" },
      ),
    ).toEqual({ ...held, minting: true, createAlert: undefined });
  });

  test("the same file profiled by another delimiter is held as read by it", () => {
    const state = consoleInviterScreenReducer(
      { ...held, section: "file", delimiterChoice: { option: ",", other: "" } },
      {
        type: "console-file-reprofiled",
        source: profileOf(NEXT_CSV),
        delimiter: ",",
        acquired: NEXT_CSV,
        editor: NEXT_EDITOR,
        sanitizedPositions: [],
        announcement: "",
      },
    );
    expect(state.consoleSourceDelimiter).toBe(",");
    const onward = consoleInviterScreenReducer(state, {
      type: "section-shown",
      section: "columns",
    });
    expect(onward.section).toBe("columns");
    expect(onward.acquired).toBe(NEXT_CSV);
  });
});

describe("the console's screen over an opened configuration", () => {
  const reduce = (
    state: ConsoleInviterScreenState,
    ...actions: Array<ConsoleInviterScreenAction>
  ) => actions.reduce(consoleInviterScreenReducer, state);

  /** The file's terms on the steps, with a setting they could not hold where
   * `notApplied` names one, and the connection edited. */
  function opened(...notApplied: Array<string>): ConsoleInviterScreenState {
    const read = reduce(
      CONSOLE_INVITER_SCREEN_INITIAL,
      {
        type: "console-file-seeded",
        source: profileOf(HELD_CSV),
        delimiter: ",",
        acquired: HELD_CSV,
        editor: HELD_EDITOR,
        sanitizedPositions: [],
      },
      answerWith(45),
      {
        type: "loaded-terms-applied",
        file: HELD_CSV,
        editor: HELD_EDITOR,
        notApplied,
      },
    );
    return reduce(read, {
      type: "opened-sftp-edited",
      edited: { ...read.loadedSftpForm!, host: "typed.example.org" },
    });
  }
  const NOTHING_PLACED = {
    openedSftpEdit: undefined,
    loadedTermsFile: undefined,
    loadedTermsBaseline: undefined,
    loadedStepsText: undefined,
  };

  test("the file's maximum age is taken with it", () => {
    expect(opened().receipts).toMatchObject({
      maxAgeEnabled: true,
      maxAgeDays: 45,
    });
  });

  test("opening it again keeps nothing of the steps or the connection typed", () => {
    const again = reduce(opened(), answerWith());
    expect(again).toMatchObject(NOTHING_PLACED);
    expect(again.receipts.maxAgeEnabled).toBe(false);
  });

  test("a stopped accept's file starts the screen as reading it here does", () => {
    const delimiter = { option: "|", other: "" } as const;
    const { answer } = answerWith(45);
    const file = profileOf(HELD_CSV);
    const start = consoleInviterScreenStart({ answer, file, delimiter });
    expect(start).toEqual(
      reduce(
        CONSOLE_INVITER_SCREEN_INITIAL,
        { type: "delimiter-chosen", choice: delimiter },
        {
          type: "console-file-seeded",
          source: file,
          delimiter: "|",
          acquired: start.acquired!,
          editor: editorFromCsv("", start.acquired!),
          sanitizedPositions: [],
        },
        answerWith(45),
      ),
    );
    expect(start.acquired?.columns).toEqual(HELD_CSV.columns);
    expect(start.mountedConfiguration.status).toBe("opened");
  });

  test("a stopped accept's file holds only the credentials the console says it does", () => {
    const { answer } = answerWith();
    const file = profileOf(HELD_CSV);
    const delimiter = CONSOLE_INVITER_SCREEN_INITIAL.delimiterChoice;
    const start = (suppliedCredentials?: Array<string>) =>
      consoleInviterScreenStart({
        answer: { ...answer, suppliedCredentials },
        file,
        delimiter,
      }).mountedConfiguration;
    expect(start(["password"])).toMatchObject({
      suppliedCredentials: ["password"],
    });
    expect(start()).not.toHaveProperty("suppliedCredentials");
  });

  test("closing it keeps nothing of it", () => {
    const before = opened();
    const closed = reduce(before, {
      type: "loaded-configuration-discarded",
      editor: HELD_EDITOR,
    });
    expect(closed).toMatchObject({
      ...NOTHING_PLACED,
      loadedConfiguration: undefined,
      openedConfigurationKeys: undefined,
      openedOwnSettings: undefined,
      loadedSftpForm: undefined,
    });
    expect(closed.receipts).toEqual(RECEIPTS_DEFAULT);
    expect(closed.acquired).toBe(HELD_CSV);
  });

  const edits: Array<
    [
      string,
      (editor: InviterScreenState["editor"]) => ConsoleInviterScreenAction,
    ]
  > = [
    [
      "editor-applied",
      (editor) => ({ type: "editor-applied", editor: editor! }),
    ],
    [
      "editor-replaced",
      (editor) => ({
        type: "editor-replaced",
        editor: editor!,
        announcement: "Reset.",
      }),
    ],
    [
      "column-edited",
      (editor) => ({
        type: "column-edited",
        editor: editor!,
        announcement: "",
        editorAnnouncement: "",
        problemsListed: [],
      }),
    ],
  ];

  test.each(edits)(
    "an edit put back (%s) leaves the file's terms standing only where the steps held them all",
    (_type, edit) => {
      for (const { state, stands } of [
        { state: opened(), stands: true },
        { state: opened("linkage_terms.linkage_keys"), stands: false },
      ]) {
        const placed = state.editor!;
        expect(openedTermsStanding(state)).toBeDefined();
        const removed = editorWithKeyEnabled(placed, 0, false);
        const edited = reduce(state, edit(removed));
        expect(edited.editor).toBe(removed);
        expect(openedTermsStanding(edited)).toBeUndefined();
        expect(
          openedTermsStanding(reduce(edited, edit(placed))) !== undefined,
        ).toBe(stands);
      }
    },
  );

  test("an edit that changes no term leaves them standing, held whole or not", () => {
    const state = opened("linkage_terms.linkage_keys");
    expect(
      openedTermsStanding(
        reduce(state, {
          type: "editor-applied",
          editor: editorWithIdentity(state.editor!, "County Health"),
        }),
      ),
    ).toBeDefined();
  });
});
