import { BROWSER_SIGNING_OFF, browserSigner } from "@psi/browserSigning";
import {
  exchangeConnectionRead,
  withTurnProvider,
} from "@recurring/managedConnectionSettingsModel";
import { parseExchangeAllowedRelayLines } from "@psi/transport/relayRestriction";

import {
  ACCEPTOR_SCREEN_INITIAL,
  acceptorLaunched,
  acceptorScreenReducer,
} from "@exchange/acceptorScreenModel";
import { MANAGE_OFFER_IDLE } from "@exchange/manageOfferModel";
import { acceptorInitialColumnsState } from "@exchange/acceptorColumnsModel";

import type {
  AcceptorCommittedAllowedRelays,
  AcceptorLaunchAction,
  AcceptorLaunched,
  AcceptorScreenAction,
  AcceptorScreenState,
} from "@exchange/acceptorScreenModel";
import type {
  ConnectionSettingsText,
  ExchangeConnectionRead,
  TurnProviderText,
} from "@recurring/managedConnectionSettingsModel";
import type {
  ManageOfferAction,
  ManageOfferState,
} from "@exchange/manageOfferModel";
import type {
  OwnRelay,
  OwnRelayProvider,
} from "@psi/transport/ownRelaySetting";
import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { AcceptorAcquiredCsv } from "@exchange/acceptorColumnsModel";
import type { AlertContent } from "@components/csvIntake";
import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { SigningKeyHandle } from "@alcove/core/records/signingIdentity";

/** What the web app's launch adds: the Connection settings the review step
 * committed, which the run lists and the managed-exchange deposit records. */
export interface WebAcceptorLaunched extends AcceptorLaunched {
  ownRelay?: OwnRelay;
  defaultRelayOn: boolean;
  /** The signing identity a browser run signs its receipt with, as the
   * signed-receipt setting stood at launch; absent, it signs none. */
  signer?: SigningKeyHandle;
}

/** The relays the review step committed, with the Connection settings' own
 * relay, absent where they name none, and switch. */
interface WebAcceptorCommittedRelays extends AcceptorCommittedAllowedRelays {
  ownRelay?: OwnRelay;
  defaultRelayOn?: true;
}

/** The web app's accept screen: the state both apps hold and its own. */
export interface WebAcceptorScreenState extends AcceptorScreenState {
  /** The Connection settings on the review step of a browser WebRTC accept,
   * as typed. They have no server field: the invitation names the server. */
  acceptorConnection: ConnectionSettingsText;
  /** Whether the consent step offers the sample partner file: only for an
   * invitation this browser created from the sample data. */
  sampleOffered: boolean;
  /** The chosen file, held as an unparsed handle until "Accept and continue"
   * fires and passes the gate. */
  file: File | undefined;
  /** Whether the chosen file is the sample partner file. */
  chosenSample: boolean;
  /** Whether the rows the consent gate admitted (`acquired`) came from the
   * sample partner file. Cleared with them. */
  acceptedSample: boolean;
  /** The original file whose parse produced `acquired`, captured at the same commit
   * so the server-job path submits the exact bytes the browser path parsed (no
   * re-serialization of rawRows). Fixed alongside `acquired` and the committed name. */
  acceptedFile: File | undefined;
  /** Why the dropzone turned a file away. */
  rejectionMessage: string | undefined;
  /** Whether a parse is in flight. */
  parsing: boolean;
  /** Whether a browser run signs a receipt, and with which identity. */
  browserSigning: BrowserSigningChoice;
  /** The offer's progress and, for a failed deposit, what it was about when a
   * column name explains it. Held as one value so no reset can leave a refusal
   * standing over an idle offer. */
  manageOffer: ManageOfferState;
  /** Whether the launch's run is tried again with this site's relay server
   * turned on from its failure alert. Held beside `launched`, whose every other
   * choice the second try keeps. */
  relayTurnedOnForRetry: boolean;
  committedAllowedRelays: WebAcceptorCommittedRelays | undefined;
  launched: WebAcceptorLaunched | undefined;
}

/** Whether the launched exchange's run uses this site's relay server where the
 * build offers it switched off. */
export function launchedDefaultRelayOn(
  state: Pick<WebAcceptorScreenState, "relayTurnedOnForRetry">,
  launched: WebAcceptorLaunched,
): boolean {
  return launched.defaultRelayOn || state.relayTurnedOnForRetry;
}

/** The web app's screen before the invitation has been read. */
export const WEB_ACCEPTOR_SCREEN_INITIAL: WebAcceptorScreenState = {
  ...ACCEPTOR_SCREEN_INITIAL,
  committedAllowedRelays: undefined,
  launched: undefined,
  acceptorConnection: {
    server: "",
    turn: "",
    stun: "",
    websocket: "",
    defaultRelayOn: false,
  },
  sampleOffered: false,
  file: undefined,
  chosenSample: false,
  acceptedSample: false,
  acceptedFile: undefined,
  rejectionMessage: undefined,
  parsing: false,
  browserSigning: BROWSER_SIGNING_OFF,
  manageOffer: MANAGE_OFFER_IDLE,
  relayTurnedOnForRetry: false,
};

/** Everything that moves the web app's accept screen. */
export type WebAcceptorScreenAction =
  | AcceptorScreenAction
  | AcceptorLaunchAction
  /** The invitation validated. */
  | {
      type: "invitation-decoded";
      invitation: AcceptableInvitation;
      sampleOffered?: boolean;
    }
  /** The operator continued from the review step: the Allowed relays field
   * and the Connection settings are committed where every value reads, and
   * nothing changes where one does not. `turnProvider` is the Cloudflare TURN
   * key the settings name, without its token, which stays out of this state. */
  | { type: "review-continued"; turnProvider?: OwnRelayProvider }
  /** A Connection settings field changed, which voids what the review step
   * committed, as an edit to Allowed relays does. */
  | {
      type: "connection-settings-changed";
      change: Partial<ConnectionSettingsText>;
    }
  /** A file was chosen from the dropzone, or the sample partner file was
   * (`sample`): the prior read's refusals and stripped positions go with it,
   * since both describe a file this one replaces. */
  | { type: "file-selected"; file: File; sample?: true }
  /** The sample notice's Clear: no file is chosen. */
  | { type: "sample-cleared" }
  /** The dropzone turned a file away over its size or type. */
  | { type: "file-rejected"; message: string }
  /** The consent gate passed; the browser parse began. */
  | { type: "parse-started" }
  /** The parse settled into a file the columns step can edit, committing the
   * gate-checked name and this party's duplicate-matching value beside it. */
  | {
      type: "file-accepted";
      name: string;
      deduplicate: boolean;
      csvDelimiter: string | undefined;
      positions: Array<number>;
      file: File;
      acquired: AcceptorAcquiredCsv;
    }
  /** The parse failed, and settled either way. A failure keeps every input: the
   * file handle, the name, and the consent all survive so the operator can retry
   * or swap files. */
  | { type: "parse-failed"; alert: AlertContent }
  | { type: "parse-finished" }
  /** The person turned this site's relay server on in the launched run's
   * failure alert, for its second try. The Connection settings take it too,
   * so a launch made after this one shows and uses the same choice. */
  | { type: "default-relay-turned-on-for-retry" }
  /** The browser run's signed-receipt setting changed; a chosen identity
   * sets the committed name to the one its certificate states. */
  | { type: "browser-signing-chosen"; choice: BrowserSigningChoice }
  /** The managed-exchange deposit began, landed, or failed. */
  | ManageOfferAction;

/** What the review step's Connection settings name. They have no server
 * field, so no server is read and the page's scheme does not matter. */
export function acceptorConnectionRead(
  text: ConnectionSettingsText,
  turnKey?: TurnProviderText,
  allowedRelays?: ReadonlyArray<string>,
): ExchangeConnectionRead {
  return exchangeConnectionRead(
    text,
    text.server.trim(),
    "https:",
    turnKey,
    allowedRelays,
  );
}

/**
 * Whether the acceptor is working on the sample partner file, which shows the
 * sample notice and disarms the unload prompts: the admitted rows decide once
 * the consent gate has admitted any, and the chosen file only before that.
 */
export function acceptorSampleInUse(
  state: Pick<
    WebAcceptorScreenState,
    "launched" | "acquired" | "chosenSample" | "acceptedSample"
  >,
): boolean {
  return state.launched !== undefined || state.acquired !== undefined
    ? state.acceptedSample
    : state.chosenSample;
}

function launchSigner(
  choice: BrowserSigningChoice,
): Pick<WebAcceptorLaunched, "signer"> {
  const signer = browserSigner(choice);
  return signer === undefined ? {} : { signer };
}

/** Apply one action to the web app's accept screen. */
export function webAcceptorScreenReducer(
  state: WebAcceptorScreenState,
  action: WebAcceptorScreenAction,
): WebAcceptorScreenState {
  switch (action.type) {
    case "invitation-decoded":
      return {
        ...state,
        sampleOffered: action.sampleOffered === true,
        decode: { status: "ready", invitation: action.invitation },
      };
    case "connection-settings-changed":
      return {
        ...state,
        acceptorConnection: { ...state.acceptorConnection, ...action.change },
        committedAllowedRelays: undefined,
      };
    case "review-continued": {
      const lines = parseExchangeAllowedRelayLines(state.acceptorAllowedRelays);
      const connection = acceptorConnectionRead(state.acceptorConnection);
      if (!lines.ok || !connection.ok) return state;
      const { ownRelay } = withTurnProvider(
        { ownRelay: connection.ownRelay },
        action.turnProvider,
      );
      return {
        ...state,
        committedAllowedRelays: {
          ...(lines.entries !== undefined && { allowedRelays: lines.entries }),
          ...(ownRelay && { ownRelay }),
          ...(connection.defaultRelayOn && { defaultRelayOn: true as const }),
        },
        allowedRelaysChangedAtStart: false,
      };
    }
    case "file-selected":
      return {
        ...state,
        rejectionMessage: undefined,
        parseAlert: undefined,
        sanitizedColumnPositions: [],
        fieldErrors: { ...state.fieldErrors, file: false },
        file: action.file,
        chosenSample: action.sample === true,
        // Rows admitted from an earlier file go, so Accept and continue must
        // pass again before any rows are used. A launched run keeps the rows
        // it holds.
        ...(state.acquired !== undefined && state.launched === undefined
          ? {
              acquired: undefined,
              columnsState: undefined,
              acceptedFile: undefined,
              acceptedSample: false,
            }
          : {}),
      };
    case "sample-cleared":
      return {
        ...state,
        rejectionMessage: undefined,
        parseAlert: undefined,
        sanitizedColumnPositions: [],
        file: undefined,
        chosenSample: false,
      };
    case "file-rejected":
      return { ...state, rejectionMessage: action.message };
    case "parse-started":
      return {
        ...state,
        fieldErrors: {},
        parsing: true,
        parseAlert: undefined,
      };
    case "file-accepted":
      return {
        ...state,
        sanitizedColumnPositions: action.positions,
        committedName: action.name,
        committedDeduplicate: action.deduplicate,
        committedCsvDelimiter: action.csvDelimiter,
        acceptedFile: action.file,
        acceptedSample: state.chosenSample && state.file === action.file,
        acquired: action.acquired,
        columnsState: acceptorInitialColumnsState(action.acquired.columns),
        allowedBlankColumns: undefined,
      };
    case "parse-failed":
      return { ...state, parseAlert: action.alert };
    case "parse-finished":
      return { ...state, parsing: false };
    case "exchange-launched":
      return {
        ...state,
        // A re-launch reached by browser Back must not open under a refusal
        // the person has already acted on.
        manageOffer: MANAGE_OFFER_IDLE,
        relayTurnedOnForRetry: false,
        launched: {
          ...acceptorLaunched(state, action.edits),
          ...(state.committedAllowedRelays?.ownRelay !== undefined && {
            ownRelay: state.committedAllowedRelays.ownRelay,
          }),
          defaultRelayOn: state.committedAllowedRelays?.defaultRelayOn === true,
          ...launchSigner(state.browserSigning),
        },
      };
    case "default-relay-turned-on-for-retry":
      return state.launched === undefined
        ? state
        : {
            ...state,
            relayTurnedOnForRetry: true,
            acceptorConnection: {
              ...state.acceptorConnection,
              defaultRelayOn: true,
            },
            ...(state.committedAllowedRelays !== undefined && {
              committedAllowedRelays: {
                ...state.committedAllowedRelays,
                defaultRelayOn: true as const,
              },
            }),
          };
    case "launch-discarded":
      return {
        ...acceptorScreenReducer(state, action),
        relayTurnedOnForRetry: false,
        manageOffer: MANAGE_OFFER_IDLE,
      };
    case "browser-signing-chosen":
      return action.choice.kind === "on" && action.choice.identity !== undefined
        ? {
            ...state,
            browserSigning: action.choice,
            acceptorName: action.choice.identity.name,
            committedName: action.choice.identity.name,
          }
        : { ...state, browserSigning: action.choice };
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
      return acceptorScreenReducer(state, action);
  }
}
