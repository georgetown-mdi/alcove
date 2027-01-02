import { editorWithIdentity, sealEditor } from "@psi/inviterEditor";
import { BROWSER_SIGNING_OFF } from "@psi/browserSigning";

import {
  INVITER_SCREEN_INITIAL,
  NO_FILE,
  inviterScreenReducer,
} from "@exchange/inviterScreenModel";
import { EMPTY_SAVE_FIELDS } from "@exchange/saveExchangeModel";
import { MANAGE_OFFER_IDLE } from "@exchange/manageOfferModel";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type { AlertContent } from "@components/csvIntake";
import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { FileChoice } from "@components/FileDropzone";

import type {
  InviterScreenAction,
  InviterScreenState,
} from "@exchange/inviterScreenModel";
import type {
  ManageOfferAction,
  ManageOfferState,
} from "@exchange/manageOfferModel";
import type { SaveExchangeFields } from "@exchange/saveExchangeModel";
import type { SavedExchange } from "@exchange/SaveExchangeSection";
import type { SpineProblem } from "@psi/inviterModel";

/** The web app's create screen: the state both apps hold and its own. */
export interface WebInviterScreenState extends InviterScreenState {
  /** The retained browser File the mint re-parses at its fail-closed parse boundary. */
  sourceFile: File | undefined;
  /** Whether a parse is in flight. */
  reading: boolean;
  /** The choice the last read was begun by: undefined for the sample, and for
   * a file read again by another separator. */
  fileChoice: FileChoice | undefined;
  /** The save surface's authored rendezvous fields. */
  saveFields: SaveExchangeFields;
  /** The terms the save surface saves, as they stood when it was opened. They
   * are sealed while it is shown and open to edits on the other steps; the
   * first edit there drops them, with the file saved from them. */
  saveTerms: InviterEditor | undefined;
  /** The minted code and file name the save surface reports back. It never
   * outlives {@link saveTerms}. */
  savedExchange: SavedExchange | undefined;
  /** Whether an edit dropped a saved file, or a save under way ended after one,
   * until the terms are created again. */
  savedReplaced: boolean;
  /** Whether a save-and-mint is in flight. */
  saving: boolean;
  /** What a refused save was about. */
  saveAlert: AlertContent | undefined;
  /** The hosted operator's deliberate choice to run SFTP through their own
   * command-line tool (save-a-file) instead of in this tab. Reset on a new
   * file. */
  sftpSaveFilePreferred: boolean;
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
  /** Whether the live spine holds the synthetic sample rather than a real file. */
  demoActive: boolean;
  /** Whether the sample put the name there and it was not edited since, so that
   * it goes with the sample. */
  nameFromSample: boolean;
  /** The offer's progress and, for a failed deposit, what it was about when a
   * column name explains it. */
  manageOffer: ManageOfferState;
}

/** The web app's screen before a visitor has done anything. */
export const WEB_INVITER_SCREEN_INITIAL: WebInviterScreenState = {
  ...INVITER_SCREEN_INITIAL,
  sourceFile: undefined,
  reading: false,
  fileChoice: undefined,
  saveFields: EMPTY_SAVE_FIELDS,
  saveTerms: undefined,
  savedExchange: undefined,
  savedReplaced: false,
  saving: false,
  saveAlert: undefined,
  sftpSaveFilePreferred: false,
  browserSigning: BROWSER_SIGNING_OFF,
  inviterAllowedRelays: "",
  allowedRelaysEdited: false,
  demoActive: false,
  nameFromSample: false,
  manageOffer: MANAGE_OFFER_IDLE,
};

/** Everything that moves the web app's create screen. */
export type WebInviterScreenAction =
  | InviterScreenAction
  /** A read began: of the sample, whose `seedName` fills an empty name so step 1
   * lands complete; of a file the person chose, which takes the sample's name
   * away; or of the same file by another separator, which has neither. */
  | { type: "read-started"; seedName?: string; fileChoice?: FileChoice }
  /** A read settled into a file and the draft terms seeded from it. */
  | {
      type: "file-acquired";
      acquired: AcquiredCsv;
      file: File;
      editor: InviterEditor;
      sanitizedPositions: ReadonlyArray<number>;
      /** What the live region says of the file; absent, it is cleared. */
      announcement?: string;
    }
  /** The parse settled (or was refused); the file step's spinner stops. */
  | { type: "read-finished" }
  /** The read under way was ended by a delimiter that cannot be used. The file
   * read before it, if any, is not the one chosen last, or was read by another
   * delimiter, so it goes. */
  | { type: "read-abandoned" }
  /** The sample was cleared back to a fresh exchange. */
  | { type: "sample-cleared" }
  /** The terms were sealed and routed to the save surface, which mints the code
   * and the config file together rather than minting here. Carries the editor
   * the seal bound to, the same way invitation-minted does, so this case never
   * has to read state.editor to know what it sealed. A file saved before goes. */
  | { type: "save-routed"; editor: InviterEditor }
  /** The save surface's rendezvous fields were edited. */
  | { type: "save-fields-changed"; fields: SaveExchangeFields }
  /** The save-and-mint began, landed with the code and file it wrote, was
   * refused, and settled either way. A save lands only while the terms it was
   * made from are still the ones being saved; after that the person has its file
   * all the same, as one that is replaced. */
  | { type: "save-started" }
  | {
      type: "exchange-file-saved";
      terms: InviterEditor | undefined;
      saved: SavedExchange;
    }
  | { type: "save-failed"; alert: AlertContent }
  | { type: "save-finished" }
  /** The operator chose between authoring a connection here and saving a file for
   * their own command-line tool. */
  | { type: "sftp-save-file-preferred"; preferred: boolean }
  /** The browser run's signed-receipt setting changed; a chosen identity
   * sets the party name to the one its certificate states. */
  | { type: "browser-signing-chosen"; choice: BrowserSigningChoice }
  /** The review step's Allowed relays field was typed in. */
  | { type: "allowed-relays-changed"; value: string }
  /** The managed-exchange deposit began, landed, or failed. */
  | ManageOfferAction;

/** The state a discarded or cleared read leaves the web app: no file, and no
 * sample marker. */
const NO_WEB_FILE = {
  ...NO_FILE,
  sourceFile: undefined,
  demoActive: false,
} as const;

/** What the review step says while it is open on terms whose exchange file was
 * saved, and once an edit dropped that file. */
export const SAVED_INVITATION_KEPT =
  "You saved an exchange file with these choices. Changing a choice or " +
  "creating again replaces its invitation. Do not use that invitation or " +
  "that file afterwards.";
/** What the review step says while an invitation created here can still be
 * accepted. */
export const LIVE_INVITATION_KEPT =
  "Your invitation is still open. Creating again replaces it, and a link you " +
  "already sent stops working.";
const SAVED_REPLACED =
  "You changed your choices, so the invitation you saved is replaced. Do not " +
  "use that invitation or its exchange file.";
export const SAVED_INVITATION_REPLACED = `${SAVED_REPLACED} Create again to save new ones for you and your partner.`;

/** The same on the save step, where terms were created again before the save of
 * the earlier ones ended. */
export const SAVED_LATE_REPLACED = `${SAVED_REPLACED} Save again to get new ones for you and your partner.`;

/** What holds Create, on any step past the first, while the separator chosen for
 * the file is one no file can be read by, such as an empty "Other". */
export const SEPARATOR_PROBLEM: SpineProblem = {
  message: "Set the character that separates the fields in your file",
  target: "file",
};

/** Drop the terms being saved, with the file saved from them. */
function withoutSave(state: WebInviterScreenState): WebInviterScreenState {
  return {
    ...state,
    saveTerms: undefined,
    savedExchange: undefined,
    saveAlert: undefined,
    savedReplaced: state.savedReplaced || state.savedExchange !== undefined,
  };
}

/** The party name without the one the sample put there. */
function withoutSampleName(
  state: WebInviterScreenState,
): Pick<WebInviterScreenState, "name" | "nameFromSample"> {
  return {
    name: state.nameFromSample ? "" : state.name,
    nameFromSample: false,
  };
}

/** The party name once a read begins. */
function nameForRead(
  state: WebInviterScreenState,
  {
    seedName,
    fileChoice,
  }: Extract<WebInviterScreenAction, { type: "read-started" }>,
): Pick<WebInviterScreenState, "name" | "nameFromSample"> {
  if (seedName !== undefined && state.name.trim() === "")
    return { name: seedName, nameFromSample: true };
  return fileChoice !== undefined ? withoutSampleName(state) : state;
}

/** Apply one action to the web app's create screen. */
export function webInviterScreenReducer(
  state: WebInviterScreenState,
  action: WebInviterScreenAction,
): WebInviterScreenState {
  const next = applyAction(state, action);
  const termsChanged =
    next.saveTerms !== undefined &&
    next.editor?.sealed !== true &&
    next.editor !== next.saveTerms;
  return termsChanged ? withoutSave(next) : next;
}

function applyAction(
  state: WebInviterScreenState,
  action: WebInviterScreenAction,
): WebInviterScreenState {
  switch (action.type) {
    case "section-shown": {
      const shown = inviterScreenReducer(state, action);
      if (state.saveTerms === undefined) return shown;
      return {
        ...shown,
        editor:
          action.section === "save"
            ? sealEditor(state.saveTerms)
            : state.saveTerms,
      };
    }
    case "name-changed":
      return {
        ...inviterScreenReducer(state, action),
        nameFromSample: false,
      };
    case "read-started": {
      const { name, nameFromSample } = nameForRead(state, action);
      return {
        ...state,
        name,
        nameFromSample,
        // A real drop clears the sample marker; the sample seed sets it. Editing
        // the sample's terms never re-reads, so the marker survives edits.
        demoActive: action.seedName !== undefined,
        reading: true,
        fileChoice: action.fileChoice,
        unread: undefined,
        // So the next file's announcement is spoken where it is the same.
        editorAnnouncement: "",
      };
    }
    case "read-discarded":
      return { ...inviterScreenReducer(state, action), ...NO_WEB_FILE };
    case "file-acquired":
      return {
        ...state,
        unread: undefined,
        sanitizedPositions: action.sanitizedPositions,
        acquired: action.acquired,
        sourceFile: action.file,
        // The name may have been filled, emptied or typed since the read began.
        editor: editorWithIdentity(action.editor, state.name),
        editorAnnouncement: action.announcement ?? "",
      };
    case "read-finished":
      return { ...state, reading: false };
    case "read-abandoned":
      return {
        ...state,
        ...NO_WEB_FILE,
        sanitizedPositions: [],
        reading: false,
      };
    case "sample-cleared":
      return {
        ...state,
        ...NO_WEB_FILE,
        ...withoutSampleName(state),
        unread: undefined,
        sanitizedPositions: [],
        reading: false,
        invitation: undefined,
        acceptKitExchange: undefined,
        manageOffer: MANAGE_OFFER_IDLE,
      };
    case "save-routed":
      return {
        ...withoutSave(state),
        editor: sealEditor(action.editor),
        saveTerms: action.editor,
        savedReplaced: false,
      };
    case "invitation-minted":
      return {
        ...inviterScreenReducer(state, action),
        savedReplaced: false,
        manageOffer: MANAGE_OFFER_IDLE,
      };
    case "started-over":
      return {
        ...inviterScreenReducer(state, action),
        saveTerms: undefined,
        savedExchange: undefined,
        savedReplaced: false,
        manageOffer: MANAGE_OFFER_IDLE,
      };
    case "save-fields-changed":
      return { ...state, saveFields: action.fields };
    case "save-started":
      return { ...state, saving: true, saveAlert: undefined };
    case "exchange-file-saved":
      return action.terms !== undefined && action.terms === state.saveTerms
        ? { ...state, savedExchange: action.saved, savedReplaced: false }
        : { ...state, savedReplaced: true };
    case "save-failed":
      return { ...state, saveAlert: action.alert };
    case "save-finished":
      return { ...state, saving: false };
    case "sftp-save-file-preferred":
      return {
        ...withoutSave(state),
        sftpSaveFilePreferred: action.preferred,
      };
    case "delimiter-chosen":
      return withoutSave(inviterScreenReducer(state, action));
    case "browser-signing-chosen": {
      const signs = { ...state, browserSigning: action.choice };
      return action.choice.kind === "on" && action.choice.identity !== undefined
        ? applyAction(signs, {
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
    case "manage-offer-started":
    case "manage-offer-deposited":
      return {
        ...state,
        manageOffer: {
          status:
            action.type === "manage-offer-started" ? "depositing" : "deposited",
          ...(action.turnToken !== undefined && {
            turnToken: action.turnToken,
          }),
          ...(action.signInSaved !== undefined && {
            signInSaved: action.signInSaved,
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
    default:
      return inviterScreenReducer(state, action);
  }
}
