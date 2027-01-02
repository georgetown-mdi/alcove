import { describe, expect, test } from "vitest";

import { disclosedColumnNames } from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  CSV_DELIMITER_OTHER,
  CSV_DELIMITER_SINGLE_COLUMN_REMEDY,
} from "@components/csvDelimiterChoice";
import {
  editorFromCsv,
  editorWithColumnDisclosure,
  editorWithIncludeOwnColumns,
  editorWithTransport,
  sealEditor,
} from "@psi/inviterEditor";
import { COMMON_ID_NEEDS_KEY_MESSAGE } from "@psi/authoring/advancedInviteValidation";
import { reviewValidation } from "@psi/inviterModel";

import {
  UNCONFIRMED_WRITE_ALERTS,
  configurationNotReopenedReason,
  mountedConfigurationNotices,
  openedSftpServer,
  openedUnreadableCredentials,
  unsuppliedCredentialWithheldReason,
} from "@console/mountedConfiguration";
import { RUN_DIAGNOSTICS_DEFAULT } from "@psi/runDiagnosticsModel";

import {
  CONSOLE_INVITER_SCREEN_INITIAL,
  consoleFileHeld,
  consoleFileReread,
  consoleFileSeeded,
  consoleInviterScreenReducer,
  consoleTermsEdited,
  unconfirmedWriteAlert,
} from "@console/consoleInviterScreenModel";
import {
  WEB_INVITER_SCREEN_INITIAL,
  webInviterScreenReducer,
} from "@web/webInviterScreenModel";
import {
  draftCanBeMatched,
  fileStepView,
  readFileAnnouncement,
} from "@exchange/inviterScreenModel";
import { inviterServerJobConfig } from "@console/inviterServerJob";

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
import type { AcquiredCsv } from "@psi/inviterEditor";
import type { AlertContent } from "@components/csvIntake";
import type { GeneratedInvitation } from "@psi/invitation";
import type { MountedConfigurationAnswer } from "@psi/jobClient/mountedConfigClient";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";
import type { SftpConnectionFormValues } from "@console/sftpConnectionForm";
import type { SigningKeyHandle } from "@alcove/signing/signingIdentity";

// Headers chosen from inferMetadata's exact-match alias table, as the inviter
// model's own fixture is: four linkage types, one identifier, and one
// unrecognized column, which the seed lists as not sent.
const csv: AcquiredCsv = {
  fileName: "clients.csv",
  sizeBytes: 4096,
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

const PROFILE: ProfiledJobInput = {
  name: csv.fileName,
  sizeBytes: csv.sizeBytes,
  modifiedAt: 1_700_000_000_000,
  rowCount: csv.rowCount,
  columns: csv.columns,
  sanitizedColumnPositions: [],
  columnSamples: new Map(),
  dateInputFormats: new Map(),
};

const ALERT: AlertContent = { title: "Refused", message: "Pick another file." };
const UNNAMED: FileUnread = { kind: "unnamed", emptyPositions: [3] };

/** The state a file read has settled into: the file, its draft terms, and the
 * step a visitor continues from -- the state every mint transition starts on. */
function withFile(
  name = "Dana Okafor",
  ...actions: Array<WebInviterScreenAction>
): WebInviterScreenState {
  const named = { ...WEB_INVITER_SCREEN_INITIAL, name };
  const start = webInviterScreenReducer(named, {
    type: "file-acquired",
    acquired: csv,
    file: new File(["client_id\n1\n"], csv.fileName, { type: "text/csv" }),
    editor: editorFromCsv(name, csv),
    sanitizedPositions: [],
  });
  return actions.reduce(webInviterScreenReducer, start);
}

/** The same for the console, whose file is one of the working folder's. */
function withConsoleFile(
  name = "Dana Okafor",
  ...actions: Array<ConsoleInviterScreenAction>
): ConsoleInviterScreenState {
  const start = consoleInviterScreenReducer(CONSOLE_INVITER_SCREEN_INITIAL, {
    type: "console-file-seeded",
    source: PROFILE,
    delimiter: ",",
    acquired: csv,
    editor: editorFromCsv(name, csv),
    sanitizedPositions: [],
  });
  return actions.reduce(consoleInviterScreenReducer, start);
}

/** A minted invitation, composed from the draft's own validated terms so the
 * fixture declares what the file supports. No secret-shaped value: the reducer
 * holds the mint's result without reading into it. */
function mintedFrom(state: InviterScreenState): GeneratedInvitation {
  if (state.editor === undefined) throw new Error("the fixture read no file");
  const terms = reviewValidation(state.editor).terms;
  if (terms === undefined) throw new Error("the fixture draft has no terms");
  return {
    encoded: "encoded-invitation-placeholder",
    deepLink: "https://example.test/accept#encoded-invitation-placeholder",
    sharedSecret: "not-a-real-secret",
    expires: "2026-01-02T03:04:05.000Z",
    linkageTerms: terms,
    rawRows: csv.rawRows,
    columns: csv.columns,
  };
}

describe("the step the work column shows", () => {
  test("a spine step becomes the step a Customize tab returns to", () => {
    const state = webInviterScreenReducer(WEB_INVITER_SCREEN_INITIAL, {
      type: "section-shown",
      section: "review",
    });
    expect(state.section).toBe("review");
    expect(state.lastSpineStep).toBe("review");
  });

  test("a Customize tab leaves the spine step it was opened from", () => {
    const state = withFile(
      "Dana Okafor",
      { type: "section-shown", section: "columns" },
      {
        type: "section-shown",
        section: "cleaning",
      },
    );
    expect(state.section).toBe("cleaning");
    expect(state.lastSpineStep).toBe("columns");
  });

  test("a Customize tab restored from history brings the step it was opened from", () => {
    const state = withFile(
      "Dana Okafor",
      { type: "section-shown", section: "review" },
      { type: "section-shown", section: "keys", openedFrom: "file" },
    );
    expect(state.section).toBe("keys");
    expect(state.lastSpineStep).toBe("file");
  });
});

describe("the name the sample puts in the field", () => {
  const SAMPLE_NAME = "Sample County Health Dept";
  const SAMPLE_READ: WebInviterScreenAction = {
    type: "read-started",
    seedName: SAMPLE_NAME,
  };
  const OWN_FILE_READ: WebInviterScreenAction = {
    type: "read-started",
    fileChoice: { name: "clients.csv", chosenAt: 1200, dropped: false },
  };
  const ACQUIRED: WebInviterScreenAction = {
    type: "file-acquired",
    acquired: csv,
    file: new File(["client_id\n1\n"], csv.fileName, { type: "text/csv" }),
    editor: editorFromCsv("as the read began", csv),
    sanitizedPositions: [],
  };
  const after = (...actions: Array<WebInviterScreenAction>) =>
    actions.reduce(webInviterScreenReducer, WEB_INVITER_SCREEN_INITIAL);
  const typed = (name: string): WebInviterScreenAction => ({
    type: "name-changed",
    name,
  });

  test.each<[string, Array<WebInviterScreenAction>, string]>([
    ["fills an empty field", [SAMPLE_READ], SAMPLE_NAME],
    ["fills a field of spaces", [typed("  "), SAMPLE_READ], SAMPLE_NAME],
    [
      "leaves a name already typed",
      [typed("Dana Okafor"), SAMPLE_READ],
      "Dana Okafor",
    ],
    [
      "goes when the sample is cleared",
      [SAMPLE_READ, { type: "sample-cleared" }],
      "",
    ],
    ["goes when a real file is chosen", [SAMPLE_READ, OWN_FILE_READ], ""],
    [
      "stays while the sample is read again by another separator",
      [SAMPLE_READ, { type: "read-started" }],
      SAMPLE_NAME,
    ],
    [
      "goes with a real file chosen after such a read",
      [SAMPLE_READ, { type: "read-started" }, OWN_FILE_READ],
      "",
    ],
    [
      "stays once edited, when the sample is cleared",
      [SAMPLE_READ, typed("Dana Okafor"), { type: "sample-cleared" }],
      "Dana Okafor",
    ],
    [
      "stays once edited, when a real file is chosen",
      [SAMPLE_READ, typed(SAMPLE_NAME), OWN_FILE_READ],
      SAMPLE_NAME,
    ],
    [
      "leaves a typed name when the sample is cleared",
      [typed("Dana Okafor"), SAMPLE_READ, { type: "sample-cleared" }],
      "Dana Okafor",
    ],
    [
      "leaves a typed name when a real file is chosen",
      [typed("Dana Okafor"), SAMPLE_READ, OWN_FILE_READ],
      "Dana Okafor",
    ],
    [
      "leaves the name of a signing identity chosen after it",
      [
        SAMPLE_READ,
        {
          type: "browser-signing-chosen",
          choice: {
            kind: "on",
            identity: {
              fingerprint: "f".repeat(43),
              name: "Certificate Agency",
              handle: {} as SigningKeyHandle,
            },
          },
        },
        OWN_FILE_READ,
      ],
      "Certificate Agency",
    ],
  ])("%s", (_name, actions, expected) => {
    const state = after(...actions, ACQUIRED);
    expect(state.name).toBe(expected);
    // The terms name the same party as the field.
    expect(state.editor?.draft.identity).toBe(expected);
  });

  test("a name typed while a file is read is the one its terms declare", () => {
    const state = after(OWN_FILE_READ, typed("Dana Okafor"), ACQUIRED);
    expect(state.editor?.draft.identity).toBe("Dana Okafor");
  });
});

describe("what the terms declare", () => {
  test("a name edit keeps the draft's identity", () => {
    const state = withFile("Dana Okafor", {
      type: "name-changed",
      name: "Sam Rivera",
    });
    expect(state.name).toBe("Sam Rivera");
    expect(state.editor?.draft.identity).toBe("Sam Rivera");
  });

  test("a name edit before any file moves the field alone", () => {
    const state = webInviterScreenReducer(WEB_INVITER_SCREEN_INITIAL, {
      type: "name-changed",
      name: "Sam Rivera",
    });
    expect(state.name).toBe("Sam Rivera");
    expect(state.editor).toBeUndefined();
  });

  test("choosing a signing identity sets the party name to the one it signs as", () => {
    const identity = {
      fingerprint: "f".repeat(43),
      name: "County Health Dept",
      handle: {} as SigningKeyHandle,
    };
    const state = withFile("Dana Okafor", {
      type: "browser-signing-chosen",
      choice: { kind: "on", identity },
    });
    expect(state.browserSigning).toEqual({ kind: "on", identity });
    expect(state.name).toBe("County Health Dept");
    expect(state.editor?.draft.identity).toBe("County Health Dept");
  });

  test("turning the signed receipt on or off with no identity leaves the name", () => {
    const on = withFile("Dana Okafor", {
      type: "browser-signing-chosen",
      choice: { kind: "on", identity: undefined },
    });
    expect(on.editor?.draft.identity).toBe("Dana Okafor");
    const off = webInviterScreenReducer(on, {
      type: "browser-signing-chosen",
      choice: { kind: "off" },
    });
    expect(off.browserSigning).toEqual({ kind: "off" });
    expect(off.editor?.draft.identity).toBe("Dana Okafor");
  });

  test("a column's disclosure choice is written to the draft and announces", () => {
    const seeded = withFile();
    if (seeded.editor === undefined || seeded.acquired === undefined)
      throw new Error("the fixture read no file");
    expect(disclosedColumnNames(seeded.editor.draft.metadata)).not.toContain(
      "program_code",
    );
    const edited = editorWithColumnDisclosure(
      seeded.editor,
      seeded.acquired,
      "program_code",
      "payload",
    );
    const state = webInviterScreenReducer(seeded, {
      type: "column-edited",
      editor: edited.editor,
      announcement: "Demoted client_id.",
      editorAnnouncement: "The key list shows no built-in rules.",
      problemsListed: ["Choose a column."],
    });
    expect(state.editor).toBe(edited.editor);
    expect(disclosedColumnNames(state.editor?.draft.metadata ?? [])).toContain(
      "program_code",
    );
    expect(state.announcement).toBe("Demoted client_id.");
    expect(state.problemsBeforeEdit).toEqual(["Choose a column."]);
    expect(state.editorAnnouncement).toBe(
      "The key list shows no built-in rules.",
    );
    // Nothing of the edit is left to say once another step is shown.
    expect(
      webInviterScreenReducer(state, {
        type: "section-shown",
        section: "review",
      }),
    ).toMatchObject({ announcement: "", problemsBeforeEdit: undefined });
  });

  test("a column edit that announces nothing about the keys clears the keys announcement", () => {
    const announced = withFile("Dana Okafor", {
      type: "editor-announced",
      announcement: "The key list shows no built-in rules.",
    });
    if (announced.editor === undefined)
      throw new Error("the fixture read no file");
    const state = webInviterScreenReducer(announced, {
      type: "column-edited",
      editor: announced.editor,
      announcement: "",
      editorAnnouncement: "",
      problemsListed: [],
    });
    expect(state.editorAnnouncement).toBe("");
  });

  test("an own-columns choice arrives through the plain editor edit", () => {
    const seeded = withFile();
    if (seeded.editor === undefined)
      throw new Error("the fixture read no file");
    const state = webInviterScreenReducer(seeded, {
      type: "editor-applied",
      editor: editorWithIncludeOwnColumns(seeded.editor, "all"),
    });
    expect(state.editor?.draft.includeOwnColumns).toBe("all");
    expect(state.editorAnnouncement).toBe("");
  });

  test("an announcing edit states what it changed", () => {
    const seeded = withFile();
    if (seeded.editor === undefined)
      throw new Error("the fixture read no file");
    const state = webInviterScreenReducer(seeded, {
      type: "editor-replaced",
      editor: seeded.editor,
      announcement: "Reset to the default settings.",
    });
    expect(state.editorAnnouncement).toBe("Reset to the default settings.");
  });

  test("a transport choice re-asks the sweep confirmation", () => {
    const confirmed = withConsoleFile("Dana Okafor", {
      type: "run-diagnostics-chosen",
      draft: { ...RUN_DIAGNOSTICS_DEFAULT, sweepConfirmed: true },
    });
    if (confirmed.editor === undefined)
      throw new Error("the fixture read no file");
    const state = consoleInviterScreenReducer(confirmed, {
      type: "transport-chosen",
      editor: editorWithTransport(confirmed.editor, "filedrop"),
    });
    expect(state.editor?.transport).toBe("filedrop");
    expect(state.runDiagnostics.sweepConfirmed).toBe(false);
  });
});

describe("whether the mint may proceed", () => {
  test("a settled read holds the file the mint binds to", () => {
    const state = withFile();
    expect(state.acquired).toBe(csv);
    expect(state.sourceFile?.name).toBe(csv.fileName);
    expect(state.editor?.draft.keys.length).toBeGreaterThan(0);
    expect(state.savedExchange).toBeUndefined();
  });

  test("a refused read drops the file, the draft, and the sample marker", () => {
    const state = withFile("Dana Okafor", {
      type: "read-discarded",
      unread: UNNAMED,
      sanitizedPositions: [2],
    });
    expect(state.acquired).toBeUndefined();
    expect(state.sourceFile).toBeUndefined();
    expect(state.editor).toBeUndefined();
    expect(state.demoActive).toBe(false);
    expect(state.unread).toBe(UNNAMED);
    expect(state.sanitizedPositions).toEqual([2]);
  });

  test("a sample seed names the party and marks the sample", () => {
    const state = webInviterScreenReducer(WEB_INVITER_SCREEN_INITIAL, {
      type: "read-started",
      seedName: "Sample County Health Dept",
    });
    expect(state.name).toBe("Sample County Health Dept");
    expect(state.demoActive).toBe(true);
    expect(state.reading).toBe(true);
  });

  test("a real read clears the sample marker and the last refusal", () => {
    const seeded = withFile(
      "Sample County Health Dept",
      { type: "read-started", seedName: "Sample County Health Dept" },
      { type: "read-discarded", unread: UNNAMED },
    );
    const state = webInviterScreenReducer(seeded, { type: "read-started" });
    expect(state.demoActive).toBe(false);
    expect(state.name).toBe("Sample County Health Dept");
    expect(state.unread).toBeUndefined();
  });

  test("clearing the sample leaves nothing of the exchange behind", () => {
    const minted = withFile();
    if (minted.editor === undefined)
      throw new Error("the fixture read no file");
    const shared = webInviterScreenReducer(minted, {
      type: "invitation-minted",
      editor: minted.editor,
      invitation: mintedFrom(minted),
    });
    const state = webInviterScreenReducer(shared, { type: "sample-cleared" });
    expect(state.acquired).toBeUndefined();
    expect(state.editor).toBeUndefined();
    expect(state.invitation).toBeUndefined();
    expect(state.acceptKitExchange).toBeUndefined();
    expect(state.manageOffer.status).toBe("idle");
    expect(state.reading).toBe(false);
  });

  test("a mint seals the terms beside the invitation it minted", () => {
    const seeded = withFile();
    if (seeded.editor === undefined)
      throw new Error("the fixture read no file");
    const invitation = mintedFrom(seeded);
    const state = webInviterScreenReducer(seeded, {
      type: "invitation-minted",
      editor: seeded.editor,
      invitation,
      acceptKitExchange: {
        endpoint: { channel: "filedrop", path: "alcove" },
        retainFiles: false,
        locklessRendezvous: false,
      },
    });
    expect(state.invitation).toBe(invitation);
    expect(state.editor?.sealed).toBe(true);
    expect(state.acceptKitExchange?.retainFiles).toBe(false);
    expect(state.manageOffer.status).toBe("idle");
  });

  test("a mint over a kept alcove.yaml holds its line beside the invitation until it is started over, and a mint over none holds no line", () => {
    const seeded = withConsoleFile();
    if (seeded.editor === undefined)
      throw new Error("the fixture read no file");
    const notice = "This invitation was created from the alcove.yaml.";
    const kept = consoleInviterScreenReducer(seeded, {
      type: "invitation-minted",
      editor: seeded.editor,
      invitation: mintedFrom(seeded),
      keptFilesNotice: notice,
    });
    expect(kept.keptFilesNotice).toBe(notice);
    expect(
      consoleInviterScreenReducer(kept, { type: "started-over" })
        .keptFilesNotice,
    ).toBeUndefined();
    expect(
      consoleInviterScreenReducer(seeded, {
        type: "invitation-minted",
        editor: seeded.editor,
        invitation: mintedFrom(seeded),
      }).keptFilesNotice,
    ).toBeUndefined();
  });

  test("an edit during the mint does not reach the sealed terms", () => {
    const seeded = withFile();
    if (seeded.editor === undefined)
      throw new Error("the fixture read no file");
    const bound = seeded.editor;
    const edited = webInviterScreenReducer(seeded, {
      type: "editor-applied",
      editor: editorWithIncludeOwnColumns(bound, "all"),
    });
    const state = webInviterScreenReducer(edited, {
      type: "invitation-minted",
      editor: bound,
      invitation: mintedFrom(seeded),
    });
    expect(state.editor?.sealed).toBe(true);
    expect(state.editor?.draft.includeOwnColumns).toBe(
      bound.draft.includeOwnColumns,
    );
  });

  test("a save-file route seals the terms and mints nothing", () => {
    const seeded = withFile("Dana Okafor", {
      type: "save-failed",
      alert: ALERT,
    });
    if (seeded.editor === undefined)
      throw new Error("the fixture read no file");
    const state = webInviterScreenReducer(seeded, {
      type: "save-routed",
      editor: seeded.editor,
    });
    expect(state.editor?.sealed).toBe(true);
    expect(state.invitation).toBeUndefined();
    expect(state.savedExchange).toBeUndefined();
    expect(state.saveAlert).toBeUndefined();
  });

  test("the review's Allowed relays start empty and hold the text typed, through a mint and a start-over", () => {
    expect(WEB_INVITER_SCREEN_INITIAL.inviterAllowedRelays).toBe("");
    const seeded = withFile("Dana Okafor", {
      type: "allowed-relays-changed",
      value: "Relay.Example.org\nbackup.example.org:443",
    });
    if (seeded.editor === undefined)
      throw new Error("the fixture read no file");
    expect(seeded.inviterAllowedRelays).toBe(
      "Relay.Example.org\nbackup.example.org:443",
    );
    const minted = webInviterScreenReducer(seeded, {
      type: "invitation-minted",
      editor: seeded.editor,
      invitation: {
        ...mintedFrom(seeded),
        allowedRelays: ["relay.example.org", "backup.example.org:443"],
      },
    });
    expect(minted.invitation?.allowedRelays).toEqual([
      "relay.example.org",
      "backup.example.org:443",
    ]);
    const restarted = webInviterScreenReducer(minted, { type: "started-over" });
    expect(restarted.invitation).toBeUndefined();
    expect(restarted.inviterAllowedRelays).toBe(
      "Relay.Example.org\nbackup.example.org:443",
    );
  });

  test("the review's Allowed relays count as edited from the first change, an emptying one included, so the field stays offered", () => {
    expect(WEB_INVITER_SCREEN_INITIAL.allowedRelaysEdited).toBe(false);
    const typed = webInviterScreenReducer(WEB_INVITER_SCREEN_INITIAL, {
      type: "allowed-relays-changed",
      value: "relay.example.org",
    });
    expect(typed.allowedRelaysEdited).toBe(true);
    const emptied = webInviterScreenReducer(typed, {
      type: "allowed-relays-changed",
      value: "",
    });
    expect(emptied.inviterAllowedRelays).toBe("");
    expect(emptied.allowedRelaysEdited).toBe(true);
  });

  test("starting over reopens the terms and discards what was minted", () => {
    const seeded = withFile();
    if (seeded.editor === undefined)
      throw new Error("the fixture read no file");
    const shared = webInviterScreenReducer(seeded, {
      type: "invitation-minted",
      editor: seeded.editor,
      invitation: mintedFrom(seeded),
      acceptKitExchange: {
        endpoint: { channel: "filedrop", path: "alcove" },
        retainFiles: true,
        locklessRendezvous: false,
      },
    });
    const state = webInviterScreenReducer(shared, { type: "started-over" });
    expect(state.editor?.sealed).toBeUndefined();
    expect(state.invitation).toBeUndefined();
    expect(state.acceptKitExchange).toBeUndefined();
    expect(state.savedExchange).toBeUndefined();
    expect(state.manageOffer.status).toBe("idle");
  });

  test("a mint in flight clears the refusal the last one left", () => {
    const refused = withFile("Dana Okafor", {
      type: "mint-failed",
      alert: ALERT,
    });
    expect(refused.createAlert).toBe(ALERT);
    const minting = webInviterScreenReducer(refused, { type: "mint-started" });
    expect(minting.minting).toBe(true);
    expect(minting.createAlert).toBeUndefined();
    expect(
      webInviterScreenReducer(minting, { type: "mint-finished" }).minting,
    ).toBe(false);
  });

  test("a check of the terms for a save alone clears it too, and is no mint", () => {
    const refused = withConsoleFile("Dana Okafor", {
      type: "mint-failed",
      alert: ALERT,
    });
    const checking = consoleInviterScreenReducer(refused, {
      type: "terms-check-started",
    });
    expect(checking.createAlert).toBeUndefined();
    expect(checking.minting).toBe(false);
  });
});

describe("the console's mounted-file commit", () => {
  test("a delimiter change voids the commit and the draft it seeded", () => {
    const named = consoleInviterScreenReducer(CONSOLE_INVITER_SCREEN_INITIAL, {
      type: "name-changed",
      name: "Dana Okafor",
    });
    const committed = consoleInviterScreenReducer(named, {
      type: "console-file-seeded",
      source: PROFILE,
      delimiter: ",",
      acquired: csv,
      editor: editorFromCsv("Dana Okafor", csv),
      sanitizedPositions: [],
    });
    const voided = consoleInviterScreenReducer(committed, {
      type: "console-file-voided",
      failed: false,
    });
    expect(voided.consoleSource).toBeUndefined();
    // Step 1's Continue reads `acquired` and the invitation's terms come out of
    // the editor, so both go with the columns the previous delimiter read.
    expect(voided.acquired).toBeUndefined();
    expect(voided.editor).toBeUndefined();
    // The name is the operator's own, not read from the file: it stands.
    expect(voided.name).toBe("Dana Okafor");
  });

  test("a refused read drops the file, its profile, and the delimiter it was read by", () => {
    const state = withConsoleFile("Dana Okafor", {
      type: "read-discarded",
      unread: UNNAMED,
      sanitizedPositions: [2],
    });
    expect(state.acquired).toBeUndefined();
    expect(state.editor).toBeUndefined();
    expect(state.consoleSource).toBeUndefined();
    expect(state.consoleSourceDelimiter).toBeUndefined();
    expect(state.unread).toBe(UNNAMED);
    expect(state.sanitizedPositions).toEqual([2]);
  });

  /** A file read by commas, with another set of columns. */
  const fileNamed = (name: string, columns: Array<string>) => {
    const profile = { ...PROFILE, name, columns };
    return consoleFileSeeded({
      name: "Dana Okafor",
      profile,
      delimiter: ",",
    });
  };
  const edited = (): ConsoleInviterScreenState => {
    const state = withConsoleFile();
    return consoleInviterScreenReducer(state, {
      type: "editor-applied",
      editor: editorWithIncludeOwnColumns(state.editor!, "all"),
    });
  };

  test.each([
    [
      "a file that could not be read",
      { type: "console-file-voided", failed: true },
    ],
    ["a separator change", { type: "console-file-voided", failed: false }],
    [
      "a file refused for its names",
      { type: "read-discarded", unread: UNNAMED },
    ],
  ] as Array<[string, ConsoleInviterScreenAction]>)(
    "%s sets the file and its edited draft aside",
    (_, action) => {
      const state = edited();
      const after = consoleInviterScreenReducer(state, action);
      expect(after.editor).toBeUndefined();
      expect(consoleFileHeld(after)).toEqual({
        source: PROFILE,
        acquired: csv,
        editor: state.editor,
      });
      // A second failure in a row keeps the same draft.
      expect(
        consoleFileHeld(consoleInviterScreenReducer(after, action))?.editor,
      ).toBe(state.editor);
    },
  );

  test("another file read leaves nothing of the one set aside", () => {
    const voided = consoleInviterScreenReducer(edited(), {
      type: "console-file-voided",
      failed: true,
    });
    const other = fileNamed("roster.csv", ["ssn", "first_name", "last_name"]);
    const state = consoleInviterScreenReducer(voided, other);
    expect(state.setAside).toBeUndefined();
    expect(state.editor).toBe(other.editor);
    expect(consoleFileHeld(state)?.source.name).toBe("roster.csv");
    // Nor does a later failure bring the first one back.
    const again = consoleInviterScreenReducer(state, {
      type: "console-file-voided",
      failed: true,
    });
    expect(consoleFileHeld(again)?.source.name).toBe("roster.csv");
  });

  test("closing the opened configuration drops a draft set aside", () => {
    const voided = consoleInviterScreenReducer(edited(), {
      type: "console-file-voided",
      failed: true,
    });
    const closed = consoleInviterScreenReducer(voided, {
      type: "loaded-configuration-discarded",
    });
    expect(consoleFileHeld(closed)).toBeUndefined();
  });

  test("a sealed draft is not gone on from", () => {
    const state = edited();
    const sealed = { ...state, editor: sealEditor(state.editor!) };
    expect(consoleFileHeld(sealed)).toBeUndefined();
  });

  describe("the same file read again with another date layout", () => {
    const withDates = (format: string): ProfiledJobInput => ({
      ...PROFILE,
      dateInputFormats: new Map([["dob", format]]),
    });
    const first = consoleInviterScreenReducer(
      CONSOLE_INVITER_SCREEN_INITIAL,
      consoleFileSeeded({
        name: "Dana Okafor",
        profile: withDates("MM/DD/YYYY"),
        delimiter: ",",
      }),
    );
    const chosen = consoleInviterScreenReducer(first, {
      type: "transport-chosen",
      editor: editorWithTransport(first.editor!, "sftp"),
    });
    const reread = (state: ConsoleInviterScreenState, termsStated = false) =>
      consoleFileReread({
        held: consoleFileHeld(state)!,
        termsStated,
        name: "Dana Okafor",
        profile: withDates("YYYY-MM-DD"),
        delimiter: ",",
      });

    test("derives terms nobody edited again, and keeps the connection", () => {
      const { editor, announcement } = reread(chosen);
      expect(JSON.stringify(editor.draft)).toContain("YYYY-MM-DD");
      expect(JSON.stringify(editor.draft)).not.toContain("MM/DD/YYYY");
      expect(editor.transport).toBe("sftp");
      expect(announcement).toBe("The file was read again.");
    });

    test.each([
      [
        "edited terms",
        consoleInviterScreenReducer(first, {
          type: "editor-applied",
          editor: editorWithIncludeOwnColumns(first.editor!, "all"),
        }),
        false,
      ],
      ["the terms of an opened configuration", first, true],
    ])("keeps %s", (_, state, termsStated) => {
      const { editor, announcement } = reread(state, termsStated);
      expect(editor.draft).toEqual(state.editor!.draft);
      expect(announcement).toContain("Your changes to the terms are kept.");
    });
  });

  test("only a draft other than the one the columns give counts as edited", () => {
    expect(consoleTermsEdited(consoleFileHeld(withConsoleFile())!)).toBe(false);
    expect(
      consoleTermsEdited(
        consoleFileHeld(
          withConsoleFile("Dana Okafor", { type: "name-changed", name: "Bo" }),
        )!,
      ),
    ).toBe(false);
    expect(consoleTermsEdited(consoleFileHeld(edited())!)).toBe(true);
  });
});

describe("whether a read file can go past step 1", () => {
  const seededFrom = (columns: Array<string>) =>
    editorFromCsv("Dana Okafor", {
      ...csv,
      rawRows: [Object.fromEntries(columns.map((column) => [column, "1"]))],
      columns,
    }).draft;

  test("a Common ID beside too little for a built-in key goes on", () => {
    const draft = seededFrom(["Medicaid ID", "last_name", "dob"]);
    expect(draft.keys).toEqual([]);
    expect(draftCanBeMatched(draft)).toBe(true);
  });

  test("a file with a built-in key goes on, with a Common ID or not", () => {
    const names = ["first_name", "last_name", "dob"];
    expect(draftCanBeMatched(seededFrom(names))).toBe(true);
    expect(draftCanBeMatched(seededFrom(["CIN", ...names]))).toBe(true);
  });

  test("a file with neither is stopped", () => {
    const draft = seededFrom(["last_name", "notes"]);
    expect(draft.keys).toEqual([]);
    expect(draftCanBeMatched(draft)).toBe(false);
  });

  /** The step with a file of `columns` read, and `change` over it. */
  function viewOf(
    columns: Array<string> | undefined,
    change: Partial<InviterScreenState> = {},
    { reading = false, keysFromFile = false } = {},
  ) {
    return fileStepView(
      {
        ...WEB_INVITER_SCREEN_INITIAL,
        name: "Dana Okafor",
        ...(columns !== undefined && {
          acquired: { ...csv, columns },
          editor: {
            ...editorFromCsv("Dana Okafor", csv),
            draft: seededFrom(columns),
          },
        }),
        ...change,
      },
      { reading, keysFromFile },
    );
  }
  const GOOD = ["first_name", "last_name", "dob"];
  const NO_KEY = ["last_name", "notes"];
  /** A tab-separated file read by commas: its tabs are the characters the
   * notice would say were taken out of a name. */
  const ONE_COLUMN = ["first_namelast_namedob"];
  const keyless = (columns: Array<string>) => {
    const editor = editorFromCsv("Dana Okafor", csv);
    return {
      editor: { ...editor, draft: { ...seededFrom(columns), keys: [] } },
    };
  };
  const separator = (other: string) => ({
    delimiterChoice: { option: CSV_DELIMITER_OTHER, other },
  });

  test("a file with neither names the columns matching needs", () => {
    const view = viewOf(NO_KEY, { sanitizedPositions: [2] });
    expect(view.alert?.title).toBe("This file cannot be matched");
    expect(view.alert?.message).toContain("Matching needs columns like name");
    expect(view.notice?.message).toContain("Column 2 in your CSV");
    expect(view.listsProblems).toBe(false);
  });

  test("a file read as one column names the separator and nothing else", () => {
    expect(viewOf(ONE_COLUMN, { sanitizedPositions: [1] })).toMatchObject({
      alert: {
        title: "This file cannot be matched",
        message: CSV_DELIMITER_SINGLE_COLUMN_REMEDY,
      },
      notice: undefined,
      listsProblems: false,
    });
  });

  test("a file that can be matched gives only the notice of its names", () => {
    expect(viewOf(GOOD)).toMatchObject({
      alert: undefined,
      notice: undefined,
      listsProblems: true,
      held: undefined,
    });
    const changed = viewOf(GOOD, { sanitizedPositions: [1] });
    expect(changed.alert).toBeUndefined();
    expect(changed.notice?.message).toContain("Column 1 in your CSV");
    // One column can be enough, and its changed name is then worth saying.
    const commonId = viewOf(["Medicaid ID"], { sanitizedPositions: [1] });
    expect(commonId.alert).toBeUndefined();
    expect(commonId.notice).toBeDefined();
  });

  test("over an opened configuration the list says that no key is left", () => {
    // The file builds no key itself; the operator removed the ones opened.
    const view = viewOf(NO_KEY, keyless(NO_KEY), { keysFromFile: true });
    expect(view.alert).toBeUndefined();
    expect(view.listsProblems).toBe(true);
    expect(view.held).toBeUndefined();
  });

  test("keys written for a file that builds none take the box away", () => {
    const { keys } = seededFrom(GOOD);
    const written = editorFromCsv("Dana Okafor", csv);
    const view = viewOf(NO_KEY, {
      editor: { ...written, draft: { ...seededFrom(NO_KEY), keys } },
    });
    expect(view.alert).toBeUndefined();
    expect(view.held).toBeUndefined();
  });

  test("nothing is said of the file held while another is read", () => {
    const view = viewOf(
      ONE_COLUMN,
      { sanitizedPositions: [1] },
      { reading: true },
    );
    expect(view.alert).toBeUndefined();
    expect(view.notice).toBeUndefined();
    expect(view.listsProblems).toBe(false);
  });

  test.each([
    [UNNAMED, "This file has an unnamed column", "Column 3 in your CSV"],
    [
      { kind: "failed", message: "It is empty." },
      "The file could not be read",
      "It is empty.",
    ],
    [
      { kind: "separator", usable: true },
      "Choose your file again",
      "The field delimiter changed",
    ],
    [
      { kind: "separator", usable: false },
      "Set a valid field delimiter",
      "is not valid",
    ],
  ] as Array<[FileUnread, string, string]>)(
    "a file not taken, %o, has its own box",
    (unread, title, message) => {
      const view = viewOf(undefined, { unread });
      expect(view.alert?.title).toBe(title);
      expect(view.alert?.message).toContain(message);
      expect(view.subject).toBe(unread);
    },
  );

  test("a file the console's list explains has no second box", () => {
    expect(viewOf(undefined, { unread: { kind: "explained" } })).toMatchObject({
      alert: undefined,
      notice: undefined,
    });
  });

  type Step = Parameters<typeof viewOf>;
  test.each([
    [
      "a blank separator",
      [GOOD, separator("")],
      "Enter a field separator your file uses to proceed.",
      "waiting",
    ],
    [
      "a separator it cannot take",
      [undefined, { ...separator("ab"), name: "" }],
      "Enter a field separator your file uses to proceed.",
      "refused",
    ],
    [
      "a file being read over the one held",
      [NO_KEY, {}, { reading: true }],
      "Wait until the file has been read.",
      "waiting",
    ],
    [
      "a file that cannot be matched, named or not",
      [NO_KEY, { name: "" }],
      "Choose a file that can be matched to proceed.",
      "refused",
    ],
    [
      "a file read as one column",
      [ONE_COLUMN],
      "Set how your file separates fields to proceed.",
      "refused",
    ],
    [
      "every matching key removed",
      [GOOD, keyless(GOOD)],
      "Resolve the problem at the top of this page to proceed.",
      "refused",
    ],
    [
      "a file not taken, named or not",
      [undefined, { name: "", unread: { kind: "explained" } }],
      "Choose a file that can be used to proceed.",
      "refused",
    ],
    [
      "neither a name nor a file",
      [undefined, { name: " " }],
      "A name and a file are needed to proceed.",
      "waiting",
    ],
    ["no file", [undefined], "A file is needed to proceed.", "waiting"],
    [
      "no name",
      [GOOD, { name: "" }],
      "A name is needed to proceed.",
      "waiting",
    ],
  ] as Array<[string, Step, string, string]>)(
    "the step names %s",
    (_, step, line, kind) => {
      expect(viewOf(...step).held).toEqual({ line, kind });
    },
  );

  test("only a file that needs a key for its Common ID is announced as one", () => {
    const needsKey = seededFrom(["Medicaid ID", "last_name", "dob"]);
    expect(readFileAnnouncement(needsKey)).toBe(COMMON_ID_NEEDS_KEY_MESSAGE);
    expect(readFileAnnouncement(needsKey, "The columns changed.")).toBe(
      `The columns changed. ${COMMON_ID_NEEDS_KEY_MESSAGE}`,
    );
    const keyed = seededFrom(["CIN", "first_name", "last_name", "dob"]);
    expect(readFileAnnouncement(keyed)).toBe("");
    expect(readFileAnnouncement(keyed, "The columns changed.")).toBe(
      "The columns changed.",
    );
    expect(readFileAnnouncement(seededFrom(["last_name", "notes"]))).toBe("");
  });

  test("a file's announcement is cleared as the next one is read", () => {
    const announced = webInviterScreenReducer(WEB_INVITER_SCREEN_INITIAL, {
      type: "file-acquired",
      acquired: csv,
      file: new File(["client_id\n1\n"], csv.fileName, { type: "text/csv" }),
      editor: editorFromCsv("Dana Okafor", csv),
      sanitizedPositions: [],
      announcement: COMMON_ID_NEEDS_KEY_MESSAGE,
    });
    expect(announced.editorAnnouncement).toBe(COMMON_ID_NEEDS_KEY_MESSAGE);
    expect(
      webInviterScreenReducer(announced, { type: "read-started" })
        .editorAnnouncement,
    ).toBe("");
  });
});

describe("the console's own rendezvous", () => {
  test("an authored connection is held, and asks the sweep to be confirmed again", () => {
    const state = consoleInviterScreenReducer(CONSOLE_INVITER_SCREEN_INITIAL, {
      type: "sftp-connection-authored",
      connection: { host: "sftp.example.test", path: "/exchange" },
    });
    expect(state.sftpInfo?.connection).toEqual({
      host: "sftp.example.test",
      path: "/exchange",
    });
    expect(state.runDiagnostics.sweepConfirmed).toBe(false);
  });

  test("clearing the connection reports none rather than an unresolved fetch", () => {
    const state = consoleInviterScreenReducer(CONSOLE_INVITER_SCREEN_INITIAL, {
      type: "sftp-connection-cleared",
    });
    expect(state.sftpInfo).toEqual({ connection: null });
  });
});

describe("the managed-exchange offer", () => {
  test("a deposit says from its start to its end what it saves, and a failed one no longer", () => {
    const saves = { turnToken: "stored", signInSaved: true } as const;
    const depositing = webInviterScreenReducer(WEB_INVITER_SCREEN_INITIAL, {
      type: "manage-offer-started",
      ...saves,
    });
    expect(depositing.manageOffer).toEqual({ status: "depositing", ...saves });
    const deposited = webInviterScreenReducer(depositing, {
      type: "manage-offer-deposited",
      ...saves,
    });
    expect(deposited.manageOffer).toEqual({ status: "deposited", ...saves });
    const failed = webInviterScreenReducer(depositing, {
      type: "manage-offer-failed",
    });
    expect(failed.manageOffer).toEqual({ status: "error" });
  });

  test("a failed deposit holds the refusal beside the error", () => {
    const depositing = webInviterScreenReducer(WEB_INVITER_SCREEN_INITIAL, {
      type: "manage-offer-started",
    });
    expect(depositing.manageOffer.status).toBe("depositing");
    const state = webInviterScreenReducer(depositing, {
      type: "manage-offer-failed",
      refusal: ALERT,
    });
    expect(state.manageOffer).toEqual({ status: "error", refusal: ALERT });
  });

  test("a failure no column explains leaves the generic copy standing", () => {
    const state = webInviterScreenReducer(WEB_INVITER_SCREEN_INITIAL, {
      type: "manage-offer-failed",
    });
    expect(state.manageOffer).toEqual({ status: "error" });
  });
});

describe("what a voided commit can still compose", () => {
  function seeded(state: ConsoleInviterScreenState): ConsoleInviterScreenState {
    return consoleInviterScreenReducer(state, {
      type: "console-file-seeded",
      source: PROFILE,
      delimiter: ",",
      acquired: csv,
      editor: editorFromCsv("Dana Okafor", csv),
      sanitizedPositions: [],
    });
  }

  /** The server-job config the console composes from this state and the operator's
   * current delimiter: the mounted-file reference ConsoleInviterScreen derives from
   * `consoleSource`, over the terms the draft validates to. Undefined where the
   * screen derives no source and has no draft to mint from. */
  function serverJobConfigFor(
    state: ConsoleInviterScreenState,
    csvDelimiter: string,
  ) {
    if (state.consoleSource === undefined || state.editor === undefined)
      return undefined;
    return inviterServerJobConfig({
      minted: mintedFrom(state),
      inputSource: { kind: "workFile", name: state.consoleSource.name },
      transport: { channel: "filedrop" },
      csvDelimiter,
    });
  }

  test("nothing until a fresh commit, and then the delimiter it was read by", () => {
    const named = consoleInviterScreenReducer(CONSOLE_INVITER_SCREEN_INITIAL, {
      type: "name-changed",
      name: "Dana Okafor",
    });
    const committed = seeded(named);
    expect(serverJobConfigFor(committed, ",")?.csvDelimiter).toBe(",");

    const voided = consoleInviterScreenReducer(committed, {
      type: "console-file-voided",
      failed: false,
    });
    // Cancelling the read the delimiter change started leaves the void
    // standing, so the commit the previous delimiter read reaches no config.
    expect(serverJobConfigFor(voided, "\t")).toBeUndefined();

    const config = serverJobConfigFor(seeded(voided), "\t");
    expect(config?.csvDelimiter).toBe("\t");
    expect(config?.inputSource).toEqual({
      kind: "workFile",
      name: csv.fileName,
    });
  });
});

describe("a save of the opened configuration's SFTP connection", () => {
  const SETTING = "connection.server.password";
  const KEY = "connection.server.private_key";
  const PASSPHRASE = "connection.server.private_key_passphrase";
  const SERVER = {
    host: "old.example.org",
    username: "alcove",
    path: "/drop",
    credentialMethod: "password" as const,
  };
  function saved(
    edit: Partial<SftpConnectionFormValues>,
    credentials: Pick<
      Extract<MountedConfigurationAnswer, { kind: "opened" }>,
      | "warnings"
      | "inlineCredentials"
      | "consoleOwnedCredentials"
      | "unreadableCredentials"
      | "suppliedCredentials"
    > = { warnings: [], unreadableCredentials: [SETTING] },
  ): ConsoleInviterScreenState {
    const opened = withConsoleFile("Dana Okafor", {
      type: "mounted-configuration-read",
      answer: {
        kind: "opened",
        document: {
          channel: "sftp",
          linkageTerms: getDefaultLinkageTerms("County Health"),
          server: SERVER,
        },
        carriedThrough: [],
        ...credentials,
      },
    });
    const { loadedSftpForm, openedOwnSettings } = opened;
    if (loadedSftpForm === undefined || openedOwnSettings === undefined)
      throw new Error("the fixture opens an SFTP configuration");
    const sftpEdit = { ...loadedSftpForm, ...edit };
    return [
      { type: "opened-sftp-edited", edited: sftpEdit } as const,
      {
        type: "opened-settings-saved",
        settings: openedOwnSettings,
        sftpEdit,
      } as const,
    ].reduce(consoleInviterScreenReducer, opened);
  }

  test("shows the saved server as the file's where the console could not open the file again", () => {
    const state = saved({ host: "new.example.org" });
    expect(state.openedSftpEdit).toBeUndefined();
    expect(openedSftpServer(state.mountedConfiguration)).toMatchObject({
      ...SERVER,
      host: "new.example.org",
    });
    expect(state.loadedSftpForm?.host).toBe("new.example.org");
    expect(state.mountedConfiguration).toMatchObject({
      unreadableCredentials: [SETTING],
    });
  });

  test("asks no more for a credential the save replaced", () => {
    const state = saved({
      source: { kind: "path", ref: "@/secrets/password.txt" },
    });
    expect(state.mountedConfiguration).not.toHaveProperty(
      "unreadableCredentials",
    );
  });

  test.each([
    { changed: "host", edit: { host: "new.example.org" }, held: [] },
    { changed: "port", edit: { port: "2222" }, held: [] },
    { changed: "username", edit: { username: "county" }, held: [] },
    {
      changed: "directory alone",
      edit: { remoteDirectory: "/other" },
      held: [SETTING],
    },
  ])(
    "a save that changed the $changed keeps a credential held for the run only for the same server",
    ({ edit, held }) => {
      const { mountedConfiguration } = saved(edit, {
        warnings: [],
        unreadableCredentials: [SETTING],
        suppliedCredentials: [SETTING],
      });
      expect(openedUnreadableCredentials(mountedConfiguration)).toEqual({
        settings: [SETTING],
        supplied: held,
      });
      expect(
        unsuppliedCredentialWithheldReason(mountedConfiguration) === undefined,
      ).toBe(held.length > 0);
    },
  );

  const chosen = { kind: "path", ref: "@/secrets/chosen.txt" } as const;
  test.each([
    { chose: "a credential", edit: { source: chosen }, left: [] },
    {
      chose: "a key passphrase alone",
      edit: { passphrase: chosen },
      left: [KEY],
    },
    {
      chose: "another host alone",
      edit: { host: "new.example.org" },
      left: [KEY, PASSPHRASE],
    },
  ])(
    "a save that chose $chose leaves the notices of the other credentials",
    ({ edit, left }) => {
      for (const list of [
        "warnings",
        "inlineCredentials",
        "consoleOwnedCredentials",
      ] as const) {
        const noticesOf = (named: Array<string>) =>
          mountedConfigurationNotices(
            saved({}, { warnings: [], [list]: named }).mountedConfiguration,
          ).warnings;
        const state = saved(edit, {
          warnings: [],
          [list]: [KEY, PASSPHRASE],
        });
        expect(
          mountedConfigurationNotices(state.mountedConfiguration).warnings,
        ).toEqual(noticesOf(left));
        expect(noticesOf([KEY])).toHaveLength(1);
      }
    },
  );

  test("a save that chose a key passphrase alone keeps only the key held for the run", () => {
    const { mountedConfiguration } = saved(
      { passphrase: chosen },
      {
        warnings: [],
        unreadableCredentials: [KEY, PASSPHRASE],
        suppliedCredentials: [KEY, PASSPHRASE],
      },
    );
    expect(openedUnreadableCredentials(mountedConfiguration)).toEqual({
      settings: [KEY],
      supplied: [KEY],
    });
  });
});

describe("a write of the opened configuration whose answer is lost", () => {
  function openedAs(name: string): MountedConfigurationAnswer {
    return {
      kind: "opened",
      document: {
        channel: "webrtc",
        signalingServer: "wss://signal.example.org/api/",
        linkageTerms: getDefaultLinkageTerms(name),
      },
      carriedThrough: [],
      warnings: [],
    };
  }
  const READING = { type: "mounted-configuration-reading" } as const;
  const OPENED = {
    type: "mounted-configuration-read",
    answer: openedAs("County Health"),
  } as const;
  const REOPENED = {
    type: "mounted-configuration-read",
    answer: openedAs("State Health"),
  } as const;
  const LOST = {
    type: "configuration-write-unconfirmed",
    write: "terms-apply",
  } as const;
  const opened = () => withConsoleFile("Dana Okafor", READING, OPENED);
  const heldName = (state: ConsoleInviterScreenState) =>
    state.loadedConfiguration?.linkageTerms.identity;
  const reduce = (
    state: ConsoleInviterScreenState,
    ...actions: Array<ConsoleInviterScreenAction>
  ) => actions.reduce(consoleInviterScreenReducer, state);

  test.each([
    "save",
    "terms-update",
    "terms-apply",
    "terms-proposal",
    "partner-certificate",
  ] as const)(
    "a lost %s holds the steps, a read that fails keeps the hold, and one that opens the file ends it",
    (write) => {
      const before = opened();
      const held = reduce(before, {
        type: "configuration-write-unconfirmed",
        write,
      });
      expect(held.createAlert).toMatchObject({
        ...UNCONFIRMED_WRITE_ALERTS[write],
        reopensConfiguration: true,
      });
      expect(held.editor).toBe(before.editor);

      const failed = reduce(held, READING, {
        type: "mounted-configuration-read",
        answer: { kind: "refused", error: "Not an Alcove file." },
      });
      expect(failed.mountedConfiguration.status).toBe("opened");
      expect(failed.editor).toBe(before.editor);
      expect(failed.createAlert).toMatchObject(UNCONFIRMED_WRITE_ALERTS[write]);
      expect(unconfirmedWriteAlert(failed)?.unconfirmedWrite.read).toEqual({
        status: "refused",
        error: "Not an Alcove file.",
      });

      const reopened = reduce(failed, READING, REOPENED);
      expect(reopened.createAlert).toBeUndefined();
      expect(heldName(reopened)).toBe("State Health");
    },
  );

  test.each([
    {
      answer: { kind: "refused", error: "Not an\u202e Alcove file." },
      reason: "Not an\\u202e Alcove file.",
    },
    {
      answer: { kind: "absent" },
      reason:
        "There is no alcove.yaml in your working folder. Put it back, then " +
        'choose "Go back to editing" again.',
    },
    {
      answer: { kind: "unavailable" },
      reason:
        'The console could not read your working folder. Choose "Go back ' +
        'to editing" to try again.',
    },
  ] satisfies Array<{ answer: MountedConfigurationAnswer; reason: string }>)(
    "with no answer lost, a reopening that opens no file ($answer.kind) says why, and one that opens it ends that",
    ({ answer, reason }) => {
      const read = { type: "mounted-configuration-read", answer } as const;
      const failed = reduce(opened(), READING, read);
      expect(failed.createAlert).toEqual({
        title: "The console could not open alcove.yaml again",
        message: reason,
        reopensConfiguration: true,
      });
      expect(reduce(failed, READING, REOPENED).createAlert).toBeUndefined();
      expect(
        reduce(withConsoleFile("Dana Okafor"), READING, read).createAlert,
      ).toBeUndefined();
    },
  );

  test.each([
    { kind: "refused", error: "Not an Alcove file." },
    { kind: "absent" },
  ] satisfies Array<MountedConfigurationAnswer>)(
    "a read that opens no file ($kind) drops the signing key the file named, and keeps one picked",
    (answer) => {
      const named = openedAs("County Health");
      if (named.kind !== "opened") throw new Error("the fixture opens a file");
      const consoleLocation = {
        mount: "configuration" as const,
        identityFile: "keys/id.json",
      };
      const before = withConsoleFile("Dana Okafor", READING, {
        type: "mounted-configuration-read",
        answer: {
          ...named,
          inPlaceSigningIdentity: {
            identityFile: consoleLocation.identityFile,
            consoleLocation,
          },
        },
      });
      expect(before.receipts.identityLocation).toEqual(consoleLocation);
      const read = { type: "mounted-configuration-read", answer } as const;

      expect(
        reduce(before, READING, read).receipts.identityLocation,
      ).toBeUndefined();
      const held = reduce(before, LOST, READING, read);
      expect(held.mountedConfiguration.status).toBe("opened");
      expect(held.receipts.identityLocation).toBeUndefined();

      const picked = { mount: "secrets" as const, subPath: ["id.json"] };
      expect(
        reduce(
          {
            ...before,
            receipts: { ...before.receipts, identityLocation: picked },
          },
          READING,
          read,
        ).receipts.identityLocation,
      ).toEqual(picked);
    },
  );

  test("no other alert replaces it, and neither a mint nor a check of the terms clears it", () => {
    const state = reduce(
      opened(),
      LOST,
      { type: "terms-check-started" },
      { type: "mint-started" },
      { type: "mint-failed", alert: ALERT },
      { type: "mint-finished" },
    );
    expect(state.createAlert).toMatchObject(
      UNCONFIRMED_WRITE_ALERTS["terms-apply"],
    );
  });

  test("closing the configuration ends it, and starting over does not", () => {
    expect(
      reduce(opened(), LOST, { type: "loaded-configuration-discarded" })
        .createAlert,
    ).toBeUndefined();
    expect(
      unconfirmedWriteAlert(reduce(opened(), LOST, { type: "started-over" }))
        ?.unconfirmedWrite,
    ).toEqual({ read: { status: "unread" } });
  });

  test("an answer lost once the configuration was closed holds nothing", () => {
    const closed = reduce(opened(), { type: "loaded-configuration-discarded" });
    expect(reduce(closed, LOST)).toBe(closed);
  });

  test.each([
    { kind: "refused", error: "Not an Alcove file." },
    { kind: "absent" },
    { kind: "unavailable" },
  ] satisfies Array<MountedConfigurationAnswer>)(
    "an answer lost after a read that opened no file ($kind) holds the steps until one does, or the operator closes",
    (answer) => {
      const read = { type: "mounted-configuration-read", answer } as const;
      const held = reduce(opened(), READING, read, LOST);
      expect(held.mountedConfiguration.status).toBe(answer.kind);
      expect(held.createAlert).toMatchObject({
        ...UNCONFIRMED_WRITE_ALERTS["terms-apply"],
        reopensConfiguration: true,
      });
      const again = reduce(held, READING, read);
      expect(again.mountedConfiguration.status).toBe(answer.kind);
      expect(unconfirmedWriteAlert(again)?.unconfirmedWrite.read.status).toBe(
        answer.kind,
      );
      expect(reduce(again, READING, REOPENED).createAlert).toBeUndefined();
      expect(
        reduce(again, { type: "loaded-configuration-discarded" }).createAlert,
      ).toBeUndefined();
    },
  );

  test.each([
    { kind: "refused", error: "Not an Alcove file." },
    { kind: "absent" },
    { kind: "unavailable" },
  ] satisfies Array<MountedConfigurationAnswer>)(
    "an answer lost on a page whose only read opened no file ($kind) holds nothing, before the first open and after a close",
    (answer) => {
      const read = { type: "mounted-configuration-read", answer } as const;
      const closed = reduce(opened(), {
        type: "loaded-configuration-discarded",
      });
      for (const before of [withConsoleFile("Dana Okafor"), closed]) {
        const failed = reduce(before, READING, read);
        expect(reduce(failed, LOST)).toBe(failed);

        const lostWhileReading = reduce(before, READING, LOST);
        expect(unconfirmedWriteAlert(lostWhileReading)).toBeDefined();
        const ended = reduce(lostWhileReading, read);
        expect(ended.createAlert).toBeUndefined();
        expect(ended.mountedConfiguration.status).toBe(answer.kind);
      }
    },
  );

  test("a read begun before the answer was lost does not end it", () => {
    const held = reduce(opened(), READING, LOST);
    expect(held.mountedConfiguration.status).toBe("opened");
    const landed = reduce(held, REOPENED);
    expect(heldName(landed)).toBe("State Health");
    expect(unconfirmedWriteAlert(landed)?.unconfirmedWrite).toEqual({
      read: { status: "unread" },
    });
    expect(reduce(landed, READING, REOPENED).createAlert).toBeUndefined();
  });

  test("the reason a file did not open is shown escaped, and none for a read that has not failed", () => {
    expect(
      configurationNotReopenedReason({ status: "refused", error: "a\u202eb" }),
    ).toBe("a\\u202eb");
    for (const status of ["absent", "unavailable"] as const)
      expect(configurationNotReopenedReason({ status })).toMatch(
        /choose "Go back to editing" (?:again|to try again)/i,
      );
    for (const status of ["unread", "reading"] as const)
      expect(configurationNotReopenedReason({ status })).toBeUndefined();
  });
});
