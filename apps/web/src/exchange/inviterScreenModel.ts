import {
  editorWithIdentity,
  sealEditor,
  unsealEditor,
} from "@psi/inviterEditor";
import { BROWSER_SIGNING_OFF } from "@psi/browserSigning";
import { COMMON_ID_NEEDS_KEY_MESSAGE } from "@psi/authoring/advancedInviteValidation";
import { INITIAL_CSV_DELIMITER_CHOICE } from "@components/csvDelimiterChoice";
import { commonIdFields } from "@psi/authoring/advancedInvite";

import { EMPTY_SAVE_FIELDS } from "./saveExchangeModel";
import { EXCHANGE_FILES_DEFAULT } from "./exchangeFilesModel";
import { MANAGE_OFFER_IDLE } from "./manageOfferModel";
import { restorableSection } from "./stepRestore";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type { AdvancedInviteDraft } from "@psi/authoring/advancedInvite";
import type { AlertContent } from "@components/csvIntake";
import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { InviterRunBasis } from "@psi/invitation";

import type { ManageOfferAction, ManageOfferState } from "./manageOfferModel";
import type { AcceptKitExchange } from "./acceptKit";
import type { ExchangeFilesDraft } from "./exchangeFilesModel";
import type { SaveExchangeFields } from "./saveExchangeModel";
import type { SavedExchange } from "./SaveExchangeSection";
import type { Section } from "./stepRestore";

/**
 * The create screen's state that both apps hold, and the transitions that move
 * it: the step the work column shows, the read file and the draft terms derived
 * from it, and the minted invitation and the accept kit fixed beside it. The
 * console adds its own fields and actions (`consoleInviterScreenModel.ts`). No
 * rendering and no I/O -- the parse, the mint, the save, and the console fetches
 * run in the screens and report their outcomes here as actions -- so the
 * consent-and-mint path is one value that can be read and tested without a
 * browser.
 *
 * Fields that must agree move in one action rather than as separate writes: a name
 * edit carries the draft's identity with it, a mint seals the terms beside the
 * invitation it minted, and a discarded read drops the file, the draft, and the
 * sample marker together. No transition can leave the ledger describing a file, a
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

/** The create screen's state that both apps hold. */
export interface InviterScreenState {
  /** The inviter's own party name, held as the draft's identity: typed on step
   * 1, or filled in there from an opened configuration while the field is
   * empty. */
  name: string;
  /** The section the work column renders. */
  section: Section;
  /** The spine step a Customize tab was opened from, which stays navigable while
   * no spine step is current. */
  lastSpineStep: InviterSpineStep;
  /** The read file the terms derive from, and the file card's subject. */
  acquired: AcquiredCsv | undefined;
  /** The retained browser File the mint re-parses at its fail-closed parse boundary. */
  sourceFile: File | undefined;
  /** The draft terms seeded from the file and edited by every step-2 and step-3
   * control; sealed once an invitation is minted from them. */
  editor: InviterEditor | undefined;
  /** The file step's refusal. */
  intakeAlert: AlertContent | undefined;
  /** The boundary's column-name sanitation, held apart from intakeAlert: it is an
   * advisory about the file just read, not a refusal, and both can apply at once. */
  sanitizedNotice: AlertContent | undefined;
  /** Whether a parse is in flight. */
  reading: boolean;
  /** The matching-and-sharing step's live region. */
  announcement: string;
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
  /** The save surface's authored rendezvous fields. */
  saveFields: SaveExchangeFields;
  /** The minted code and file name the save surface reports back, dropped
   * whenever the file or its profile changes: an exchange file saved for the
   * prior read no longer describes the terms. */
  savedExchange: SavedExchange | undefined;
  /** Whether a save-and-mint is in flight. */
  saving: boolean;
  /** What a refused save was about. */
  saveAlert: AlertContent | undefined;
  /** The hosted operator's deliberate choice to run SFTP through their own
   * command-line tool (save-a-file) instead of in this tab. Reset on a new
   * file. */
  sftpSaveFilePreferred: boolean;
  /** The operator's file-handling choices for a console server-job run (retain mode
   * and the toggles that travel with it). Held here, beside the transport, because
   * the review step authors them and the run hook consumes them. */
  exchangeFiles: ExchangeFilesDraft;
  /** Whether a browser run signs a receipt, and with which identity. */
  browserSigning: BrowserSigningChoice;
  /** The Allowed relays field in the review step's browser transport card, as
   * typed, one entry per line. It starts empty: nothing pre-fills it. Creating
   * the invitation commits its parse, which the minted invitation holds as
   * `allowedRelays` for the run and a save as a recurring exchange. */
  inviterAllowedRelays: string;
  /** Whether the Allowed relays field was edited, Remove included, which
   * keeps it offered so its line's action can take focus after Remove empties
   * it. */
  allowedRelaysEdited: boolean;
  /** How this party's own file is read and its own result file written. Held
   * here rather than beside the file step's controls because a loaded
   * configuration states it: a read that the seal refuses must leave it where
   * the sealed terms had it, which only the guard this reducer applies can
   * decide. */
  delimiterChoice: CsvDelimiterChoice;
  /** Whether the live spine holds the synthetic sample rather than a real file. */
  demoActive: boolean;
  /** The offer's progress and, for a failed deposit, what it was about when a
   * column name explains it. */
  manageOffer: ManageOfferState;
}

/** The screen before a visitor has done anything: step 1, no file, no draft, and
 * every per-run draft at its default. */
export const INVITER_SCREEN_INITIAL: InviterScreenState = {
  name: "",
  section: "file",
  lastSpineStep: "file",
  acquired: undefined,
  sourceFile: undefined,
  editor: undefined,
  intakeAlert: undefined,
  sanitizedNotice: undefined,
  reading: false,
  announcement: "",
  invitation: undefined,
  acceptKitExchange: undefined,
  minting: false,
  createAlert: undefined,
  expertMode: false,
  editorAnnouncement: "",
  saveFields: EMPTY_SAVE_FIELDS,
  savedExchange: undefined,
  saving: false,
  saveAlert: undefined,
  sftpSaveFilePreferred: false,
  exchangeFiles: EXCHANGE_FILES_DEFAULT,
  browserSigning: BROWSER_SIGNING_OFF,
  inviterAllowedRelays: "",
  allowedRelaysEdited: false,
  delimiterChoice: INITIAL_CSV_DELIMITER_CHOICE,
  demoActive: false,
  manageOffer: MANAGE_OFFER_IDLE,
};

/** What moves the create screen in both apps. */
export type InviterScreenAction =
  /** The work column shows a section; a spine step also becomes the step a
   * Customize tab returns to. The browser's own history push is the screen's. */
  | { type: "section-shown"; section: Section }
  /** The operator typed a party name, which is also the draft's identity: the two
   * move together so the ledger cannot name a party the terms do not declare. */
  | { type: "name-changed"; name: string }
  /** A read began, over a dropped file or the sample seed (which names the party
   * it seeds, so step 1 lands complete). */
  | { type: "read-started"; seedName?: string }
  /** A read failed or was refused: the prior read goes with it, since the file
   * card, the recommended-terms callout, and the Continue gate all vouch for it. */
  | { type: "read-discarded"; alert: AlertContent; notice?: AlertContent }
  /** A read settled into a file and the draft terms seeded from it. */
  | {
      type: "file-acquired";
      acquired: AcquiredCsv;
      file: File;
      editor: InviterEditor;
      notice?: AlertContent;
      alert?: AlertContent;
      /** What the live region says of the file ({@link readFileAnnouncement});
       * absent, it is cleared. */
      announcement?: string;
    }
  /** The parse settled (or was refused); the file step's spinner stops. */
  | { type: "read-finished" }
  /** The sample was cleared back to a fresh exchange. */
  | { type: "sample-cleared" }
  /** A step-2 or step-3 edit that announces nothing of its own. */
  | { type: "editor-applied"; editor: InviterEditor }
  /** An edit that reports what it changed (a reset, an import, a reordering). */
  | { type: "editor-replaced"; editor: InviterEditor; announcement: string }
  /** A control announced something without changing the draft. */
  | { type: "editor-announced"; announcement: string }
  /** A column's type or disclosure changed, with the demotion it forced and
   * what it did to the key list (`columnEditKeysAnnouncement` in
   * `@psi/inviterEditor`); or the matching method changed, with the columns
   * it stopped sending and the problems it raised
   * (`methodChangeAnnouncement` in `@psi/inviterModel`). */
  | {
      type: "column-edited";
      editor: InviterEditor;
      announcement: string;
      editorAnnouncement: string;
    }
  /** A transport was chosen: a different transport is a different shared
   * folder, so any sweep confirmation is re-asked. */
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
  /** The terms were sealed and routed to the save surface, which mints the code
   * and the config file together rather than minting here. Carries the editor
   * the seal bound to, the same way invitation-minted does, so this case never
   * has to read state.editor to know what it sealed. */
  | { type: "save-routed"; editor: InviterEditor }
  /** The operator left a finalized exchange for a fresh one: the seal lifts with
   * every input intact and the minted artifacts are discarded. */
  | { type: "started-over" }
  /** The save surface's rendezvous fields were edited. */
  | { type: "save-fields-changed"; fields: SaveExchangeFields }
  /** The save-and-mint began, landed with the code and file it wrote, was
   * refused, and settled either way. */
  | { type: "save-started" }
  | { type: "exchange-file-saved"; saved: SavedExchange }
  | { type: "save-failed"; alert: AlertContent }
  | { type: "save-finished" }
  /** The operator chose between authoring a connection here and saving a file for
   * their own command-line tool. */
  | { type: "sftp-save-file-preferred"; preferred: boolean }
  /** A per-run authoring draft was edited. */
  | { type: "exchange-files-chosen"; draft: ExchangeFilesDraft }
  /** The browser run's signed-receipt setting changed; a chosen identity
   * sets the party name to the one its certificate states. */
  | { type: "browser-signing-chosen"; choice: BrowserSigningChoice }
  /** The review step's Allowed relays field was typed in. */
  | { type: "allowed-relays-changed"; value: string }
  /** The field delimiter this party's file is read by was chosen. The screen
   * re-reads the file by it; nothing else here depends on the read. */
  | { type: "delimiter-chosen"; choice: CsvDelimiterChoice }
  /** The keys tab's expert authoring switch moved. */
  | { type: "expert-mode-chosen"; expertMode: boolean }
  /** The managed-exchange deposit began, landed, or failed. */
  | ManageOfferAction;

/** The state a discarded or cleared read leaves: no file, no draft, and no
 * sample marker, so nothing downstream vouches for a file that is gone. */
export const NO_FILE = {
  acquired: undefined,
  sourceFile: undefined,
  editor: undefined,
  demoActive: false,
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
        ...(isInviterSpineStep(action.section)
          ? { lastSpineStep: action.section }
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
    case "read-started":
      return {
        ...state,
        // A real drop clears the sample marker; the sample seed sets it. Editing
        // the sample's terms never re-reads, so the marker survives edits.
        demoActive: action.seedName !== undefined,
        ...(action.seedName !== undefined ? { name: action.seedName } : {}),
        reading: true,
        intakeAlert: undefined,
        sanitizedNotice: undefined,
        // So the next file's announcement is spoken where it is the same.
        editorAnnouncement: "",
      };
    case "read-discarded":
      return {
        ...state,
        ...NO_FILE,
        sanitizedNotice: action.notice,
        intakeAlert: action.alert,
      };
    case "file-acquired":
      return {
        ...state,
        sanitizedNotice: action.notice,
        acquired: action.acquired,
        sourceFile: action.file,
        editor: action.editor,
        savedExchange: undefined,
        intakeAlert: action.alert,
        editorAnnouncement: action.announcement ?? "",
      };
    case "read-finished":
      return { ...state, reading: false };
    case "sample-cleared":
      return {
        ...state,
        ...NO_FILE,
        name: "",
        intakeAlert: undefined,
        sanitizedNotice: undefined,
        reading: false,
        savedExchange: undefined,
        invitation: undefined,
        acceptKitExchange: undefined,
        manageOffer: MANAGE_OFFER_IDLE,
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
    case "save-routed":
      return {
        ...state,
        editor: sealEditor(action.editor),
        savedExchange: undefined,
        saveAlert: undefined,
      };
    case "invitation-minted":
      return {
        ...state,
        editor: sealEditor(action.editor),
        invitation: action.invitation,
        acceptKitExchange: action.acceptKitExchange,
        manageOffer: MANAGE_OFFER_IDLE,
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
        savedExchange: undefined,
        manageOffer: MANAGE_OFFER_IDLE,
      };
    case "save-fields-changed":
      return { ...state, saveFields: action.fields };
    case "save-started":
      return { ...state, saving: true, saveAlert: undefined };
    case "exchange-file-saved":
      return { ...state, savedExchange: action.saved };
    case "save-failed":
      return { ...state, saveAlert: action.alert };
    case "save-finished":
      return { ...state, saving: false };
    case "sftp-save-file-preferred":
      return { ...state, sftpSaveFilePreferred: action.preferred };
    case "exchange-files-chosen":
      return { ...state, exchangeFiles: action.draft };
    case "browser-signing-chosen": {
      const signs = { ...state, browserSigning: action.choice };
      return action.choice.kind === "on" && action.choice.identity !== undefined
        ? inviterScreenReducer(signs, {
            type: "name-changed",
            name: action.choice.identity.name,
          })
        : signs;
    }
    case "allowed-relays-changed":
      return {
        ...state,
        inviterAllowedRelays: action.value,
        allowedRelaysEdited: true,
      };
    case "delimiter-chosen":
      return { ...state, delimiterChoice: action.choice };
    case "expert-mode-chosen":
      return { ...state, expertMode: action.expertMode };
    case "manage-offer-started":
      return {
        ...state,
        manageOffer: {
          status: "depositing",
          ...(action.turnToken !== undefined && {
            turnToken: action.turnToken,
          }),
        },
      };
    case "manage-offer-deposited":
      return {
        ...state,
        manageOffer: {
          status: "deposited",
          ...(action.turnToken !== undefined && {
            turnToken: action.turnToken,
          }),
          ...(action.authorizedKeysLine !== undefined && {
            authorizedKeysLine: action.authorizedKeysLine,
          }),
        },
      };
    case "manage-offer-failed":
      return {
        ...state,
        manageOffer: {
          status: "error",
          ...(action.refusal !== undefined ? { refusal: action.refusal } : {}),
        },
      };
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

/** A function, not a constant, because the focus effect that shows a refusal
 * keys on the alert's identity. */
export function unmatchableFileAlert(): AlertContent {
  return {
    title: "This file cannot be matched",
    message:
      "None of the matching keys can be built from this file's columns. Matching needs columns like name, date of birth, Social Security number, ZIP code, phone, or email.",
  };
}
