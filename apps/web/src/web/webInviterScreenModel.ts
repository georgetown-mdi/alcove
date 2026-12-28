import { BROWSER_SIGNING_OFF } from "@psi/browserSigning";
import { sealEditor } from "@psi/inviterEditor";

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

/** The web app's create screen: the state both apps hold and its own. */
export interface WebInviterScreenState extends InviterScreenState {
  /** The retained browser File the mint re-parses at its fail-closed parse boundary. */
  sourceFile: File | undefined;
  /** Whether a parse is in flight. */
  reading: boolean;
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
  /** The offer's progress and, for a failed deposit, what it was about when a
   * column name explains it. */
  manageOffer: ManageOfferState;
}

/** The web app's screen before a visitor has done anything. */
export const WEB_INVITER_SCREEN_INITIAL: WebInviterScreenState = {
  ...INVITER_SCREEN_INITIAL,
  sourceFile: undefined,
  reading: false,
  saveFields: EMPTY_SAVE_FIELDS,
  savedExchange: undefined,
  saving: false,
  saveAlert: undefined,
  sftpSaveFilePreferred: false,
  browserSigning: BROWSER_SIGNING_OFF,
  inviterAllowedRelays: "",
  allowedRelaysEdited: false,
  demoActive: false,
  manageOffer: MANAGE_OFFER_IDLE,
};

/** Everything that moves the web app's create screen. */
export type WebInviterScreenAction =
  | InviterScreenAction
  /** A read began, over a dropped file or the sample seed (which names the party
   * it seeds, so step 1 lands complete). */
  | { type: "read-started"; seedName?: string }
  /** A read settled into a file and the draft terms seeded from it. */
  | {
      type: "file-acquired";
      acquired: AcquiredCsv;
      file: File;
      editor: InviterEditor;
      notice?: AlertContent;
      alert?: AlertContent;
      /** What the live region says of the file; absent, it is cleared. */
      announcement?: string;
    }
  /** The parse settled (or was refused); the file step's spinner stops. */
  | { type: "read-finished" }
  /** The sample was cleared back to a fresh exchange. */
  | { type: "sample-cleared" }
  /** The terms were sealed and routed to the save surface, which mints the code
   * and the config file together rather than minting here. Carries the editor
   * the seal bound to, the same way invitation-minted does, so this case never
   * has to read state.editor to know what it sealed. */
  | { type: "save-routed"; editor: InviterEditor }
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

/** Apply one action to the web app's create screen. */
export function webInviterScreenReducer(
  state: WebInviterScreenState,
  action: WebInviterScreenAction,
): WebInviterScreenState {
  switch (action.type) {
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
      return { ...inviterScreenReducer(state, action), ...NO_WEB_FILE };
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
        ...NO_WEB_FILE,
        name: "",
        intakeAlert: undefined,
        sanitizedNotice: undefined,
        reading: false,
        savedExchange: undefined,
        invitation: undefined,
        acceptKitExchange: undefined,
        manageOffer: MANAGE_OFFER_IDLE,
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
        ...inviterScreenReducer(state, action),
        manageOffer: MANAGE_OFFER_IDLE,
      };
    case "started-over":
      return {
        ...inviterScreenReducer(state, action),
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
    default:
      return inviterScreenReducer(state, action);
  }
}
