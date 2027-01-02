import {
  CSV_DELIMITER_SINGLE_COLUMN_REMEDY,
  INITIAL_CSV_DELIMITER_CHOICE,
  resolveCsvDelimiter,
} from "@components/csvDelimiterChoice";
import {
  commonIdFields,
  seedAdvancedInvite,
} from "@psi/authoring/advancedInvite";
import {
  editorWithIdentity,
  sealEditor,
  unsealEditor,
} from "@psi/inviterEditor";
import {
  sanitizedColumnsAlert,
  unnameableColumnsAlert,
} from "@psi/columnNames";
import { COMMON_ID_NEEDS_KEY_MESSAGE } from "@psi/authoring/advancedInviteValidation";

import { EXCHANGE_FILES_DEFAULT } from "./exchangeFilesModel";
import { restorableSection } from "./stepRestore";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type { AdvancedInviteDraft } from "@psi/authoring/advancedInvite";
import type { AlertContent } from "@components/csvIntake";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { InviterRunBasis } from "@psi/invitation";

import type { AcceptKitExchange } from "./acceptKit";
import type { ExchangeFilesDraft } from "./exchangeFilesModel";
import type { HeldReason } from "@psi/heldReason";
import type { Section } from "./stepRestore";

/**
 * The create screen's state that both apps hold, and the transitions that move
 * it: the step the work column shows, the read file and the draft terms derived
 * from it, and the minted invitation and the accept kit fixed beside it. Each app
 * adds its own fields and actions (`webInviterScreenModel.ts`,
 * `consoleInviterScreenModel.ts`). No rendering and no I/O -- the parse, the
 * mint, the save, and the console fetches run in the screens and report their
 * outcomes here as actions -- so the consent-and-mint path is one value that
 * can be read and tested without a browser.
 *
 * Fields that must agree move in one action rather than as separate writes: a name
 * edit carries the draft's identity with it, a mint seals the terms beside the
 * invitation it minted, and a discarded read drops the file and the draft
 * together. No transition can leave the ledger describing a file, a
 * party, or an invitation the screen no longer holds.
 */

/** The three required steps the top bar walks, in the order it walks them. The
 * Customize tabs and the share and save surfaces are sections outside this spine. */
export type InviterSpineStep = "file" | "columns" | "review";

/** The spine order the top bar renders and the step-state derivation walks. */
export const INVITER_SPINE_ORDER: ReadonlyArray<InviterSpineStep> = [
  "file",
  "columns",
  "review",
];

/** Whether a section is one of the required spine steps, so the step it returns
 * to after a Customize tab is the step it came from. */
export function isInviterSpineStep(
  section: Section,
): section is InviterSpineStep {
  return (INVITER_SPINE_ORDER as ReadonlyArray<Section>).includes(section);
}

/** The alert beside the start, of a refused mint. `reopensConfiguration` where
 * opening the console's mounted configuration again is the way on, which its
 * alert then offers. */
export interface CreateAlert extends AlertContent {
  reopensConfiguration?: true;
}

/** Why the file chosen last was not taken: columns left without a name, a read
 * that failed, one the console's file list itself explains, or a separator that
 * was changed, or cannot be used, after the columns were read. */
export type FileUnread =
  | { kind: "unnamed"; emptyPositions: ReadonlyArray<number> }
  | { kind: "failed"; message: string }
  | { kind: "explained" }
  | { kind: "separator"; usable: boolean };

/** The create screen's state that both apps hold. */
export interface InviterScreenState {
  /** The inviter's own party name, held as the draft's identity: typed on step
   * 1, or filled in there from an opened configuration while the field is
   * empty. */
  name: string;
  /** The section the work column renders. */
  section: Section;
  /** The spine step shown, or the one a Customize tab was opened from: the top
   * bar's current step, which the tab's link goes back to. */
  lastSpineStep: InviterSpineStep;
  /** The read file the terms derive from, and the file card's subject. */
  acquired: AcquiredCsv | undefined;
  /** The draft terms seeded from the file and edited by every step-2 and step-3
   * control; sealed once an invitation is minted from them. */
  editor: InviterEditor | undefined;
  /** Why the file chosen last was not taken; undefined while one is held and
   * before any is chosen. */
  unread: FileUnread | undefined;
  /** The 1-based columns whose names the last read changed, of a file held or
   * one not taken. */
  sanitizedPositions: ReadonlyArray<number>;
  /** What the last edit on the matching-and-sharing step changed besides the
   * choice itself, for that step's live region. */
  announcement: string;
  /** The messages of the problems listed when that edit was made, blank-column
   * ones left out, so the region can say which it raised. Undefined until an
   * edit is made on the step as it is shown, and after an edit that says
   * nothing of the list. */
  problemsBeforeEdit: ReadonlyArray<string> | undefined;
  /** The minted invitation the partner accepts, and the value the live run
   * dials on; for a console run of the opened configuration, the checked
   * settings it runs, with no invitation. */
  invitation: InviterRunBasis | undefined;
  /** The current invitation as the mint fixed it for the partner's accept kit: the
   * token's own locator and the run's retain-mode choice, so the sheet cannot
   * describe a regime the authoring controls moved to after the mint. Set only
   * where an invitation is minted for a partner who accepts from the command line
   * (a console sftp/filedrop run); undefined for a WebRTC exchange and for the
   * hosted build, whose CLI transports route to the save surface and mint nothing
   * here. */
  acceptKitExchange: AcceptKitExchange | undefined;
  /** Whether a mint is in flight. */
  minting: boolean;
  /** What a refused mint was about. */
  createAlert: CreateAlert | undefined;
  /** The keys tab's expert authoring switch. */
  expertMode: boolean;
  /** The console's live region for edits that report what they changed. */
  editorAnnouncement: string;
  /** The operator's file-handling choices for a console server-job run (retain mode
   * and the toggles that travel with it). Held here, beside the transport, because
   * the review step authors them and the run hook consumes them. */
  exchangeFiles: ExchangeFilesDraft;
  /** How this party's own file is read and its own result file written. Held
   * here rather than beside the file step's controls because a loaded
   * configuration states it: a read that the seal refuses must leave it where
   * the sealed terms had it, which only the guard this reducer applies can
   * decide. */
  delimiterChoice: CsvDelimiterChoice;
}

/** The screen before a visitor has done anything: step 1, no file, no draft, and
 * every per-run draft at its default. */
export const INVITER_SCREEN_INITIAL: InviterScreenState = {
  name: "",
  section: "file",
  lastSpineStep: "file",
  acquired: undefined,
  editor: undefined,
  unread: undefined,
  sanitizedPositions: [],
  announcement: "",
  problemsBeforeEdit: undefined,
  invitation: undefined,
  acceptKitExchange: undefined,
  minting: false,
  createAlert: undefined,
  expertMode: false,
  editorAnnouncement: "",
  exchangeFiles: EXCHANGE_FILES_DEFAULT,
  delimiterChoice: INITIAL_CSV_DELIMITER_CHOICE,
};

/** What moves the create screen in both apps. */
export type InviterScreenAction =
  /** The work column shows a section; a spine step also becomes the step a
   * Customize tab returns to, and a tab restored from the browser's history
   * brings its own in `openedFrom`. The browser's own history push is the
   * screen's. */
  | {
      type: "section-shown";
      section: Section;
      openedFrom?: InviterSpineStep;
    }
  /** The operator typed a party name, which is also the draft's identity: the two
   * move together so the ledger cannot name a party the terms do not declare. */
  | { type: "name-changed"; name: string }
  /** A read failed or was refused: the prior read goes with it, since the file
   * card, the recommended-terms callout, and the Continue gate all vouch for it. */
  | {
      type: "read-discarded";
      unread: FileUnread;
      sanitizedPositions?: ReadonlyArray<number>;
    }
  /** A step-3 or Customize edit that announces nothing of its own. */
  | { type: "editor-applied"; editor: InviterEditor }
  /** An edit that reports what it changed (a reset, an import, a reordering). */
  | { type: "editor-replaced"; editor: InviterEditor; announcement: string }
  /** A control announced something without changing the draft. */
  | { type: "editor-announced"; announcement: string }
  /** Step 2 changed the draft: `announcement` is the demotion a column's type
   * or disclosure forced, or the columns a matching method stopped sending
   * (`methodChangeNotice` in `@psi/inviterModel`); `editorAnnouncement` is what
   * the edit did to the key list (`columnEditKeysAnnouncement` in
   * `@psi/inviterEditor`); `problemsListed` becomes the state's
   * `problemsBeforeEdit`. */
  | {
      type: "column-edited";
      editor: InviterEditor;
      announcement: string;
      editorAnnouncement: string;
      problemsListed: ReadonlyArray<string> | undefined;
    }
  /** A transport was chosen. */
  | { type: "transport-chosen"; editor: InviterEditor }
  /** The mint began; the refusal a prior attempt left goes with it. */
  | { type: "mint-started" }
  /** An invitation was minted: the terms the mint BOUND TO seal beside it --
   * never whatever the draft moved to while the mint was in flight, which the
   * token does not declare -- and the accept kit holds what the mint fixed for a
   * partner accepting from the command line. */
  | {
      type: "invitation-minted";
      editor: InviterEditor;
      invitation: InviterRunBasis;
      acceptKitExchange?: AcceptKitExchange;
    }
  /** The mint was refused, and settled either way. */
  | { type: "mint-failed"; alert: CreateAlert }
  | { type: "mint-finished" }
  /** The operator left a finalized exchange for a fresh one: the seal lifts with
   * every input intact and the minted artifacts are discarded. */
  | { type: "started-over" }
  /** A per-run authoring draft was edited. */
  | { type: "exchange-files-chosen"; draft: ExchangeFilesDraft }
  /** The field delimiter this party's file is read by was chosen. The screen
   * re-reads the file by it; nothing else here depends on the read. */
  | { type: "delimiter-chosen"; choice: CsvDelimiterChoice }
  /** The keys tab's expert authoring switch moved. */
  | { type: "expert-mode-chosen"; expertMode: boolean };

/** The state a discarded read leaves: no file and no draft, so nothing
 * downstream vouches for a file that is gone. */
export const NO_FILE = {
  acquired: undefined,
  editor: undefined,
} as const;

/** The section a browser Back or Forward naming `requested` settles on, read
 * from the backing state `state` holds ({@link restorableSection}).
 * `isCliTransport` is the screen's effective transport, which it derives from
 * more than this state. */
export function sectionToRestore(
  state: InviterScreenState,
  requested: Section,
  isCliTransport: boolean,
): Section {
  return restorableSection(requested, {
    hasFile: state.acquired !== undefined && state.editor !== undefined,
    hasInvitation: state.invitation !== undefined,
    isCliTransport,
  });
}

/** Apply one action to the state both apps hold, leaving an app's own fields as
 * they are. */
export function inviterScreenReducer<TState extends InviterScreenState>(
  state: TState,
  action: InviterScreenAction,
): TState {
  switch (action.type) {
    case "section-shown":
      return {
        ...state,
        section: action.section,
        announcement: "",
        problemsBeforeEdit: undefined,
        ...(isInviterSpineStep(action.section)
          ? { lastSpineStep: action.section }
          : action.openedFrom !== undefined
            ? { lastSpineStep: action.openedFrom }
            : {}),
      };
    case "name-changed":
      return {
        ...state,
        name: action.name,
        editor:
          state.editor === undefined
            ? undefined
            : editorWithIdentity(state.editor, action.name),
      };
    case "read-discarded":
      return {
        ...state,
        ...NO_FILE,
        unread: action.unread,
        sanitizedPositions: action.sanitizedPositions ?? [],
      };
    case "editor-applied":
      // Non-announcing edits clear the live region, so a stale notice never
      // lingers and a repeated identical notice re-announces.
      return {
        ...state,
        editor: action.editor,
        editorAnnouncement: "",
      };
    case "editor-replaced":
      return {
        ...state,
        editor: action.editor,
        editorAnnouncement: action.announcement,
      };
    case "editor-announced":
      return { ...state, editorAnnouncement: action.announcement };
    case "column-edited":
      return {
        ...state,
        editor: action.editor,
        announcement: action.announcement,
        problemsBeforeEdit: action.problemsListed,
        editorAnnouncement: action.editorAnnouncement,
      };
    case "transport-chosen":
      return {
        ...state,
        editor: action.editor,
        editorAnnouncement: "",
      };
    case "mint-started":
      return {
        ...state,
        minting: true,
        createAlert: undefined,
      };
    case "invitation-minted":
      return {
        ...state,
        editor: sealEditor(action.editor),
        invitation: action.invitation,
        acceptKitExchange: action.acceptKitExchange,
      };
    case "mint-failed":
      return {
        ...state,
        createAlert: action.alert,
      };
    case "mint-finished":
      return { ...state, minting: false };
    case "started-over":
      return {
        ...state,
        editor:
          state.editor === undefined ? undefined : unsealEditor(state.editor),
        invitation: undefined,
        acceptKitExchange: undefined,
      };
    case "exchange-files-chosen":
      return { ...state, exchangeFiles: action.draft };
    case "delimiter-chosen":
      return { ...state, delimiterChoice: action.choice };
    case "expert-mode-chosen":
      return { ...state, expertMode: action.expertMode };
  }
}

/** Whether a read file can go past step 1: its columns build a matching key, or
 * hold a common ID, which only a key the inviter writes can use. */
export function draftCanBeMatched(draft: AdvancedInviteDraft): boolean {
  return draft.keys.length > 0 || commonIdFields(draft).length > 0;
}

/** What the live region says once a file is read into `draft`: `reseeded`, the
 * customizations the read reset, then that a Common ID needs a key, which the
 * Problems block above the heading shows without speaking. */
export function readFileAnnouncement(
  draft: AdvancedInviteDraft,
  reseeded?: string,
): string {
  const needsKey = draft.keys.length === 0 && draftCanBeMatched(draft);
  return [reseeded, needsKey ? COMMON_ID_NEEDS_KEY_MESSAGE : undefined]
    .filter((said) => said !== undefined)
    .join(" ");
}

/** What holds a step whose file is not one it can use. */
export const UNUSABLE_FILE_HELD: HeldReason = {
  line: "Choose a file that can be used to proceed.",
  kind: "refused",
};

/** What holds a step while the separator chosen for the file is one no file can
 * be read by: waiting while none is typed. */
export function separatorHeld(
  choice: CsvDelimiterChoice,
): HeldReason | undefined {
  return resolveCsvDelimiter(choice).ok
    ? undefined
    : {
        line: "Enter a field separator your file uses to proceed.",
        kind: choice.other === "" ? "waiting" : "refused",
      };
}

/** The box about a file that was not taken; undefined where the console's file
 * list explains it. */
function unreadAlert(
  unread: FileUnread,
  sanitizedPositions: ReadonlyArray<number>,
): AlertContent | undefined {
  switch (unread.kind) {
    case "unnamed":
      return unnameableColumnsAlert(unread.emptyPositions, sanitizedPositions);
    case "failed":
      return { title: "The file could not be read", message: unread.message };
    case "explained":
      return undefined;
    case "separator":
      return unread.usable
        ? {
            title: "Choose your file again",
            message:
              "The field delimiter changed after your file's columns were read, so those columns no longer apply. Choose the file again to read it by the new delimiter.",
          }
        : {
            title: "Set a valid field delimiter",
            message:
              "The field delimiter setting is not valid, so your file's columns cannot be read by it. Fix the delimiter, then choose the file again.",
          };
  }
}

/** What the file step says of the file and the draft as they are. */
export interface FileStepView {
  /** Why the file cannot be used. */
  alert: AlertContent | undefined;
  /** The names the read changed. */
  notice: AlertContent | undefined;
  /** What {@link alert} is about, a new value for each read. */
  subject: object | undefined;
  /** Whether the list of problems shows: not where {@link alert} says all that
   * an empty key list would. */
  listsProblems: boolean;
  /** Why Continue is held; undefined where nothing holds it. */
  held: HeldReason | undefined;
}

/**
 * Work out what the file step shows. `reading` is whether a file is being read,
 * while which nothing is said of the one before it. `keysFromFile` is whether a
 * kept or opened alcove.yaml states the keys: the CLI then decides whether the
 * file can be matched.
 *
 * A file read as one column that cannot be matched is not told of its changed
 * name: the characters taken out of it are often the separators of a file read
 * by another one.
 */
export function fileStepView(
  {
    acquired,
    delimiterChoice,
    editor,
    name,
    sanitizedPositions,
    unread,
  }: InviterScreenState,
  { reading, keysFromFile }: { reading: boolean; keysFromFile: boolean },
): FileStepView {
  const columns = acquired?.columns ?? [];
  const noKey = editor !== undefined && !draftCanBeMatched(editor.draft);
  const keyHolds = noKey && !keysFromFile;
  const unmatchable =
    keyHolds && !draftCanBeMatched(seedAdvancedInvite("", columns).draft);
  const oneColumn = columns.length === 1;

  function heldBy(): HeldReason | undefined {
    const separator = separatorHeld(delimiterChoice);
    if (separator !== undefined) return separator;
    if (reading)
      return { line: "Wait until the file has been read.", kind: "waiting" };
    if (unread !== undefined) return UNUSABLE_FILE_HELD;
    if (keyHolds)
      return {
        line: !unmatchable
          ? "Resolve the problem at the top of this page to proceed."
          : oneColumn
            ? "Set how your file separates fields to proceed."
            : "Choose a file that can be matched to proceed.",
        kind: "refused",
      };
    const missing = [
      ...(name.trim() === "" ? ["name"] : []),
      ...(acquired === undefined ? ["file"] : []),
    ];
    if (missing.length === 0) return undefined;
    return {
      line: `A ${missing.join(" and a ")} ${missing.length > 1 ? "are" : "is"} needed to proceed.`,
      kind: "waiting",
    };
  }

  return {
    alert: reading
      ? undefined
      : unread !== undefined
        ? unreadAlert(unread, sanitizedPositions)
        : unmatchable
          ? {
              title: "This file cannot be matched",
              message: oneColumn
                ? CSV_DELIMITER_SINGLE_COLUMN_REMEDY
                : "None of the matching keys can be built from this file's columns. Matching needs columns like name, date of birth, Social Security number, ZIP code, phone, or email.",
            }
          : undefined,
    notice:
      reading || sanitizedPositions.length === 0 || (noKey && oneColumn)
        ? undefined
        : sanitizedColumnsAlert(sanitizedPositions, columns),
    subject: unread ?? acquired,
    listsProblems: !unmatchable,
    held: heldBy(),
  };
}
