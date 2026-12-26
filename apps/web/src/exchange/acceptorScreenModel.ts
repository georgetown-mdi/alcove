import { fieldSourceColumnTypes } from "@alcove/standardization/standardization";

import { BROWSER_SIGNING_OFF, browserSigner } from "@psi/browserSigning";
import {
  RUN_DIAGNOSTICS_DEFAULT,
  runDiagnosticsAfterRetarget,
} from "@psi/runDiagnosticsModel";
import {
  exchangeConnectionRead,
  withTurnProvider,
} from "@recurring/managedConnectionSettingsModel";
import { RECEIPTS_DEFAULT } from "@psi/receiptsModel";
import { parseExchangeAllowedRelayLines } from "@psi/transport/relayRestriction";

import { CONNECTION_TUNING_DEFAULT } from "@console/connectionTuningModel";
import { EXCHANGE_FILES_DEFAULT } from "@console/exchangeFilesModel";

import {
  acceptorInitialColumnsState,
  withFieldBound,
  withMapperPick,
  withMarksEdited,
} from "./acceptorColumnsModel";
import { MANAGE_OFFER_IDLE } from "./manageOfferModel";

import type {
  AcceptableInvitation,
  AcceptorDataEdits,
} from "@psi/acceptInvitation";
import type {
  AcceptorAcquiredCsv,
  AcceptorColumnsState,
} from "./acceptorColumnsModel";
import type {
  ConnectionSettingsText,
  ExchangeConnectionRead,
  TurnProviderText,
} from "@recurring/managedConnectionSettingsModel";
import type { ManageOfferState, TurnTokenSave } from "./manageOfferModel";
import type {
  OwnRelay,
  OwnRelayProvider,
  RelayUrls,
} from "@psi/transport/ownRelaySetting";
import type { AcceptorStep } from "./acceptorModel";
import type { InvitationDecodeRefusal } from "./invitationDecodeRefusal";

import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { LinkageField } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { SigningKeyHandle } from "@alcove/core/records/signingIdentity";
import type { StandardizationStep } from "@alcove/linkage-terms/standardizationSchema";

import type {
  CleaningSettings,
  FieldStepOverride,
} from "@psi/standardizationAuthoring";
import type {
  JobRendezvousConfig,
  ProfiledJobInput,
} from "@psi/jobClient/workInputClient";
import type { ReceiptsDraft } from "@psi/receiptsModel";
import type { RunDiagnosticsDraft } from "@psi/runDiagnosticsModel";
import type { SftpConnectionInfo } from "@psi/jobClient/serverJobExchangeDriver";

import type { ConnectionTuningDraft } from "@console/connectionTuningModel";
import type { ExchangeFilesDraft } from "@console/exchangeFilesModel";

import type { AlertContent } from "@components/csvIntake";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";
import type { SignalingServerProjection } from "@alcove/console-job-api/signalingServer";

/**
 * The acceptor console's whole state and the transitions that move it: the decoded
 * invitation, the step the work column shows, the consent gate's inputs and the
 * values it committed, the acceptor's own file and the column edits over it, the
 * per-run authoring drafts, and the launch the run keys on. No rendering and no
 * I/O -- the decode, the parse, the launch, and the console fetches run in the
 * screen and report their outcomes here as actions -- so the consent-and-launch
 * path is one value that can be read and tested without a browser.
 *
 * Fields that must agree move in one action rather than as separate writes: the
 * rendezvous lands with the decoded invitation it decides runnability for, the
 * consent gate commits the name and this party's duplicate-matching value beside
 * the file it admitted, and a launch takes the committed value rather than
 * whatever the control stands at. No transition can leave the run presenting terms
 * the consent gate did not pass.
 */

/** The columns-step sub-section: the main confirm surface, or the Cleaning tab the
 * Customize menu navigates to (mirroring how InviterScreen mounts its CleaningTab).
 * Only meaningful while {@link AcceptorStep} is `columns`. */
export type AcceptorColumnsSection = "columns" | "cleaning";

/**
 * The async decode's outcome: pending while it runs, the refusal of a bad or
 * expired invitation, or the validated invitation ready to review.
 *
 * The refusal's message and detail are rendered straight into React text
 * nodes, which neutralize HTML markup but not terminal-control, bidi-override
 * or zero-width bytes, so that render is their display sink and both are
 * `Displayable`.
 */
export type DecodeState =
  | { status: "pending" }
  | { status: "error"; refusal: InvitationDecodeRefusal }
  | { status: "ready"; invitation: AcceptableInvitation };

/** A titled inline error rendered beside a consent-step field when a submit slips
 * past the disabled gate and fails the handler re-check. */
export interface FieldErrors {
  name?: string;
  file?: boolean;
}

/** The exchange the acceptor launched: the assembled per-party edits and this
 * party's own side of the matching cardinality. Drives the acceptor's run
 * surface (`AcceptorExchangeSection`); the run hook keys on the derived launch
 * object, so a fresh launch restarts the run.
 *
 * `deduplicate` is the value the consent gate committed, carried here for the
 * same reason the committed name is: the run presents the terms it holds, and
 * the managed-exchange deposit records them, so neither may drift with a later
 * edit to the control.
 *
 * `allowedRelays` is the list the review step committed, unset where its field
 * was empty: the run lists only the relays it keeps, and the deposit records
 * it as the saved exchange's own. `ownRelay` and `defaultRelayOn` are the
 * Connection settings the same step committed, which the run lists and the
 * deposit records likewise. */
export interface AcceptorLaunched {
  edits: AcceptorDataEdits;
  deduplicate: boolean;
  allowedRelays: ReadonlyArray<string> | undefined;
  ownRelay?: OwnRelay;
  defaultRelayOn: boolean;
  /** The signing identity a browser run signs its receipt with, as the
   * signed-receipt setting stood at launch; absent, it signs none. */
  signer?: SigningKeyHandle;
}

/** The relays the review step committed: `allowedRelays` absent where its
 * field was empty, which restricts nothing, and the Connection settings'
 * own relay, absent where they name none, and switch. */
export interface AcceptorCommittedAllowedRelays {
  allowedRelays?: ReadonlyArray<string>;
  ownRelay?: OwnRelay;
  defaultRelayOn?: true;
}

/** The acceptor console's whole state. */
export interface AcceptorScreenState {
  /** The invitation read out of the URL fragment, and the only gate onto every
   * later step: nothing past the spinner renders until it settles. */
  decode: DecodeState;
  /** The step the work column renders. */
  step: AcceptorStep;
  /** The columns step's sub-section. */
  columnsSection: AcceptorColumnsSection;
  /** The consent attestation, one of the gate's two inputs. */
  consented: boolean;
  /** The name typed at the consent step, the gate's other input. */
  acceptorName: string;
  /** This party's own side of the matching cardinality, authored on the terms
   * review step beside what the invitation declares for the inviting party's. It
   * starts closed -- the value an acceptance derives with no control at all. */
  acceptorDeduplicate: boolean;
  /** The name recorded in the exchange record, committed through the consent gate
   * at "Accept and continue" and fixed thereafter -- the run adopts the terms
   * under this identity, so it must not drift with a later edit to the input. */
  committedName: string;
  /** This party's own deduplicate value as the same gate committed it, and the
   * only one the run presents: the consent surface states what the pair
   * discloses, so a value the operator sets after passing that gate reaches the
   * run only by passing it again (the columns step holds the launch while the
   * two disagree). */
  committedDeduplicate: boolean;
  /** The Allowed relays field on the terms review step of a WebRTC accept,
   * as typed, one entry per line. It starts empty for every invitation:
   * nothing pre-fills it. */
  acceptorAllowedRelays: string;
  /** Whether the Allowed relays field was edited, Remove included, which
   * keeps it offered (`acceptOffersAllowedRelays`) so its line's action can
   * take focus after Remove empties it. */
  allowedRelaysEdited: boolean;
  /** Whether Start met Allowed relays edited since the review step's Continue
   * and returned to that step, which then says to continue again. Cleared by
   * the Continue that commits the field. */
  allowedRelaysChangedAtStart: boolean;
  /** The Connection settings on the review step of a browser WebRTC accept,
   * as typed. They have no server field: the invitation names the server. */
  acceptorConnection: ConnectionSettingsText;
  /** The relays the review step's Continue committed, and the only ones the
   * launch takes. Undefined until that Continue, and again after any edit to
   * Allowed relays or the Connection settings, so a later step restored from
   * browser history settles back on the review step rather than launching
   * relays the fields no longer show. */
  committedAllowedRelays: AcceptorCommittedAllowedRelays | undefined;
  /** The field delimiter this party's file was read by when the same gate
   * passed, and the only one the run writes its result with: the consent step's
   * control stays editable after the file is accepted, and a later choice did
   * not read the rows the run holds. Undefined reads and writes commas. */
  committedCsvDelimiter: string | undefined;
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
  /** The console profile behind the acquired shape: the console reads the file, so
   * the browser holds only the profile (name, size, mtime, columns, samples, date
   * format), committed via the picker's "Use this file" before consent. It backs the
   * columns seed, the run's mounted-file reference, the coverage sweep, and the preview
   * samples. Undefined on the hosted build, which reads the file in the browser behind
   * the consent gate instead. */
  consoleSource: ProfiledJobInput | undefined;
  /** The acceptor's own CSV as the consent gate admitted it (not discarded), so the
   * columns step and its verdict derive from it. */
  acquired: AcceptorAcquiredCsv | undefined;
  /** The layered column-step editor state (metadata plus the override layers),
   * seeded from the acquired columns. */
  columnsState: AcceptorColumnsState | undefined;
  /** The 1-based positions the read stripped control characters from, held
   * beside the acquired file so the confirm-columns step states what was removed
   * on the screen where the names are read and marked. */
  sanitizedColumnPositions: Array<number>;
  /** The consent step's inline field refusals. */
  fieldErrors: FieldErrors;
  /** Why the dropzone turned a file away. */
  rejectionMessage: string | undefined;
  /** What a refused read was about. */
  parseAlert: AlertContent | undefined;
  /** Whether a parse is in flight. */
  parsing: boolean;
  /** The operator's file-handling choices for an accept the console conducts.
   * Authored on the confirm-columns step, beside the connection, and consumed by
   * the launch. */
  exchangeFiles: ExchangeFilesDraft;
  /** The operator's connection-tuning choices for the same accept, authored and
   * consumed alongside the file-handling draft. */
  connectionTuning: ConnectionTuningDraft;
  /** The operator's per-run diagnostic and recovery choices for the same run, held
   * beside the two drafts above for the same reasons. */
  runDiagnostics: RunDiagnosticsDraft;
  /** The operator's receipt-signing and retention choices for the same run, held
   * beside the three drafts above for the same reasons. */
  receipts: ReceiptsDraft;
  /** Whether a browser run signs a receipt, and with which identity. */
  browserSigning: BrowserSigningChoice;
  /** The console's own rendezvous mount, read before the terms are revealed.
   * Undefined off the console; a console filedrop accept is runnable only when
   * `configured` is true (the exchange runs against the mounted directory), and
   * `folderName` is this console's own name for that directory -- present only
   * where the console can name it, and the only value this seat may show as the
   * shared folder's name. */
  rendezvous: JobRendezvousConfig | undefined;
  /** The coordination server the console held when a WebRTC invitation was
   * read, null when none: what decides the scheme the accept dials. */
  heldSignalingServer: SignalingServerProjection | null;
  /** The console's effective SFTP connection for an accepted SFTP endpoint.
   * Undefined before the accept SFTP endpoint is known; `connection` is null when
   * none is authored, else the credential-free locator. An accepted SFTP exchange
   * is blocked from launch until this holds a connection. */
  sftpInfo: SftpConnectionInfo | undefined;
  /** The offer's progress and, for a failed deposit, what it was about when a
   * column name explains it. Held as one value so no reset can leave a refusal
   * standing over an idle offer. */
  manageOffer: ManageOfferState;
  /** The launched exchange: the assembled edits and the committed cardinality. */
  launched: AcceptorLaunched | undefined;
  /** Whether the launch's run is tried again with this site's relay server
   * turned on from its failure alert. Held beside `launched`, whose every other
   * choice the second try keeps. */
  relayTurnedOnForRetry: boolean;
}

/** Whether the launched exchange's run uses this site's relay server where the
 * build offers it switched off. */
export function launchedDefaultRelayOn(
  state: Pick<AcceptorScreenState, "relayTurnedOnForRetry">,
  launched: AcceptorLaunched,
): boolean {
  return launched.defaultRelayOn || state.relayTurnedOnForRetry;
}

/** The console before the invitation has been read: the review step, no file, no
 * consent, and every per-run draft at its default. */
export const ACCEPTOR_SCREEN_INITIAL: AcceptorScreenState = {
  decode: { status: "pending" },
  step: "review",
  columnsSection: "columns",
  consented: false,
  acceptorName: "",
  acceptorDeduplicate: false,
  committedName: "",
  committedDeduplicate: false,
  acceptorAllowedRelays: "",
  allowedRelaysEdited: false,
  allowedRelaysChangedAtStart: false,
  acceptorConnection: {
    server: "",
    turn: "",
    stun: "",
    websocket: "",
    defaultRelayOn: false,
  },
  committedAllowedRelays: undefined,
  committedCsvDelimiter: undefined,
  sampleOffered: false,
  file: undefined,
  chosenSample: false,
  acceptedSample: false,
  acceptedFile: undefined,
  consoleSource: undefined,
  acquired: undefined,
  columnsState: undefined,
  sanitizedColumnPositions: [],
  fieldErrors: {},
  rejectionMessage: undefined,
  parseAlert: undefined,
  parsing: false,
  exchangeFiles: EXCHANGE_FILES_DEFAULT,
  connectionTuning: CONNECTION_TUNING_DEFAULT,
  runDiagnostics: RUN_DIAGNOSTICS_DEFAULT,
  receipts: RECEIPTS_DEFAULT,
  browserSigning: BROWSER_SIGNING_OFF,
  rendezvous: undefined,
  heldSignalingServer: null,
  sftpInfo: undefined,
  manageOffer: MANAGE_OFFER_IDLE,
  launched: undefined,
  relayTurnedOnForRetry: false,
};

/** Everything that moves the acceptor console. */
export type AcceptorScreenAction =
  /** The fragment held no invitation, or the one it held was refused. */
  | { type: "decode-refused"; refusal: InvitationDecodeRefusal }
  /** The invitation validated, with the rendezvous mount read beside it: the
   * review step decides a console filedrop accept's runnability from the mount,
   * so the two land together rather than flashing "unavailable" while a fetch
   * settles. */
  | {
      type: "invitation-decoded";
      invitation: AcceptableInvitation;
      rendezvous: JobRendezvousConfig;
      heldSignalingServer?: SignalingServerProjection | null;
      sampleOffered?: boolean;
    }
  /** The console's CLI reviewed the invitation on the page again. */
  | { type: "invitation-reviewed-again"; invitation: AcceptableInvitation }
  /** The work column shows a step and, on the columns step, its sub-section. The
   * browser's own history push is the screen's. */
  | {
      type: "step-shown";
      step: AcceptorStep;
      columnsSection: AcceptorColumnsSection;
    }
  /** The consent attestation moved. */
  | { type: "consent-chosen"; consented: boolean }
  /** The name was typed, which also clears the refusal the last submit left on
   * that field: the two move together so the field cannot show a stale refusal
   * of a name the operator has already replaced. */
  | { type: "name-changed"; name: string }
  /** This party's duplicate-matching control moved. */
  | { type: "deduplicate-chosen"; deduplicate: boolean }
  /** The Allowed relays field was typed in, which voids what the review step
   * committed until the operator continues from it again. */
  | { type: "allowed-relays-changed"; value: string }
  /** A Connection settings field changed, which voids what the review step
   * committed in the same way. */
  | {
      type: "connection-settings-changed";
      change: Partial<ConnectionSettingsText>;
    }
  /** The operator continued from the review step: the Allowed relays field
   * and the Connection settings are committed where every value reads, and
   * nothing changes where one does not. `turnProvider` is the Cloudflare TURN
   * key the settings name, without its token, which stays out of this state. */
  | { type: "review-continued"; turnProvider?: OwnRelayProvider }
  /** Start met Allowed relays edited since the review step's Continue, so the
   * launch waits for that step to commit them again. */
  | { type: "start-held-for-allowed-relays" }
  /** A file was chosen from the dropzone, or the sample partner file was
   * (`sample`): the prior read's refusals and stripped positions go with it,
   * since both describe a file this one replaces. */
  | { type: "file-selected"; file: File; sample?: true }
  /** The sample notice's Clear: no file is chosen. */
  | { type: "sample-cleared" }
  /** The dropzone turned a file away over its size or type. */
  | { type: "file-rejected"; message: string }
  /** A read left a column with no name at all: refused, and the positions it
   * stripped are recorded anyway -- the same read changed them, and a refused
   * file never reaches the columns step where the notice is otherwise shown. */
  | {
      type: "unnameable-columns-refused";
      positions: Array<number>;
      alert: AlertContent;
    }
  /** The console committed a mounted file (the picker's "Use this file"). The
   * columns reseed unless this is a re-profile of the same file with the same
   * columns, which keeps the operator's remaps and cleaning edits. */
  | { type: "console-file-committed"; source: ProfiledJobInput }
  /** The delimiter moved under the file the console holds: the commit, the
   * columns seeded from it, and an acquired shape built from it all go, since
   * those columns were read by the previous choice. */
  | { type: "console-file-voided" }
  /** A submit slipped past the disabled consent gate and failed the handler
   * re-check. */
  | { type: "consent-refused"; errors: FieldErrors }
  /** The consent gate passed on the console, whose file is already profiled: the
   * acquired shape is built from that profile (no rows, no parse), and the name
   * and this party's duplicate-matching value are committed beside it. */
  | {
      type: "console-accept-committed";
      name: string;
      csvDelimiter: string | undefined;
      acquired: AcceptorAcquiredCsv;
    }
  /** The consent gate passed on the hosted build; the browser parse began. */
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
  /** A columns-step edit over the layered state: a metadata edit replaces the
   * metadata layer, a remap re-roles the chosen column for matching (forcing role
   * linkage, not a bare retype), a cleaning edit sets an override layer, and a
   * reset returns to the seed. */
  | { type: "metadata-changed"; metadata: Metadata }
  | {
      type: "column-remapped";
      semanticType: LinkageField["type"];
      /** The one field the column is chosen for, where the type does not say:
       * a common ID. */
      field?: string;
      column: string;
    }
  | {
      type: "field-steps-changed";
      output: string;
      input: string;
      steps: Array<StandardizationStep>;
    }
  | { type: "field-input-changed"; output: string; column: string }
  | {
      type: "field-cleaning-settings-changed";
      output: string;
      settings: CleaningSettings;
    }
  | { type: "columns-reset" }
  /** The columns step launched the exchange. The cardinality comes from what the
   * consent gate committed, never from the control the operator may have moved
   * since. A re-launch reached by browser Back resets the offer rather than
   * opening under a refusal the operator has already acted on. */
  | { type: "exchange-launched"; edits: AcceptorDataEdits }
  /** The person turned this site's relay server on in the launched run's
   * failure alert, for its second try. The Connection settings take it too,
   * so a launch made after this one shows and uses the same choice. */
  | { type: "default-relay-turned-on-for-retry" }
  /** The config-failure recovery discarded the launch, which aborts the run via
   * the hook's effect cleanup. */
  | { type: "launch-discarded" }
  /** The accepted SFTP endpoint became known, or the operator cleared the
   * connection they had authored: either way the card stands unauthored and
   * launch blocks. A prior in-app connection is NOT assumed valid for this
   * partner -- the operator authors fresh, pre-filled from this invitation's
   * locator. */
  | { type: "accept-sftp-endpoint-resolved" }
  | { type: "sftp-connection-cleared" }
  /** The operator authored an in-console connection to the partner's server: a
   * freshly authored server is a different shared folder, so any sweep
   * confirmation is re-asked. */
  | { type: "sftp-connection-authored"; connection: SftpConnectionProjection }
  /** A per-run authoring draft was edited. */
  | { type: "exchange-files-chosen"; draft: ExchangeFilesDraft }
  | { type: "connection-tuning-chosen"; draft: ConnectionTuningDraft }
  | { type: "run-diagnostics-chosen"; draft: RunDiagnosticsDraft }
  | { type: "receipts-chosen"; draft: ReceiptsDraft }
  /** The browser run's signed-receipt setting changed; a chosen identity
   * sets the committed name to the one its certificate states. */
  | { type: "browser-signing-chosen"; choice: BrowserSigningChoice }
  /** The managed-exchange deposit began, landed, or failed. */
  | { type: "manage-offer-started"; turnToken?: TurnTokenSave }
  | {
      type: "manage-offer-deposited";
      turnToken?: TurnTokenSave;
      authorizedKeysLine?: string;
    }
  | { type: "manage-offer-failed"; refusal?: AlertContent };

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

/** The kinds of relay a relay locator names that the Allowed relays list
 * can leave out, in the order the accept notice names them. */
export function allowedRelaysCoveredKinds(
  relay: { turn?: ReadonlyArray<string>; websocket?: string } | undefined,
): ReadonlyArray<"turn" | "websocket"> {
  return [
    ...((relay?.turn?.length ?? 0) > 0 ? (["turn"] as const) : []),
    ...(relay?.websocket !== undefined ? (["websocket"] as const) : []),
  ];
}

/**
 * Whether the review step offers the Allowed relays field on a WebRTC
 * accept: where `fieldKept`, the field holding a list or edited
 * (`allowedRelaysEdited`), which is never hidden, or where the run lists a
 * relay for the list to keep or leave out. On the
 * console that is a TURN server or WebSocket relay the invitation names,
 * since the console's run has no other relay; in the browser it is
 * `browserRunListsRelay` of the invitation's relay, which reads the
 * exchange's own relay and the site's beside it (`runListsRelay`).
 */
export function acceptOffersAllowedRelays(
  endpoint: AcceptableInvitation["endpoint"],
  consoleBuild: boolean,
  fieldKept: boolean,
  browserRunListsRelay: (invitationRelay: RelayUrls | undefined) => boolean,
): boolean {
  if (endpoint.channel !== "webrtc") return false;
  if (fieldKept) return true;
  return consoleBuild
    ? allowedRelaysCoveredKinds(endpoint.relay).length > 0
    : browserRunListsRelay(endpoint.relay);
}

/**
 * Whether the acceptor is working on the sample partner file, which shows the
 * sample notice and disarms the unload prompts: the admitted rows decide once
 * the consent gate has admitted any, and the chosen file only before that.
 */
export function acceptorSampleInUse(
  state: Pick<
    AcceptorScreenState,
    "launched" | "acquired" | "chosenSample" | "acceptedSample"
  >,
): boolean {
  return state.launched !== undefined || state.acquired !== undefined
    ? state.acceptedSample
    : state.chosenSample;
}

function launchSigner(
  choice: BrowserSigningChoice,
): Pick<AcceptorLaunched, "signer"> {
  const signer = browserSigner(choice);
  return signer === undefined ? {} : { signer };
}

/** The fields the invitation's terms declare; none before it is decoded. */
function invitedLinkageFields(
  decode: DecodeState,
): ReadonlyArray<LinkageField> {
  return decode.status === "ready"
    ? decode.invitation.terms.linkageTerms.linkageFields
    : [];
}

/** `overrides` restricted to the chosen columns that are used to match and whose
 * type their field can read. A dropped choice stays absent when its column is
 * picked for another field, and a common ID field's is marked to be made again
 * ({@link AcceptorColumnsState.inputOverrides}). */
function overridesStillFitting(
  overrides: AcceptorColumnsState["inputOverrides"],
  metadata: Metadata,
  decode: DecodeState,
): AcceptorColumnsState["inputOverrides"] {
  const fields = invitedLinkageFields(decode);
  return new Map(
    [...overrides].flatMap(([output, column]) => {
      const field = fields.find(({ name }) => name === output);
      const chosen = metadata.find(({ name }) => name === column);
      if (
        field === undefined ||
        chosen === undefined ||
        (chosen.role === "linkage" &&
          fieldSourceColumnTypes(field.type).includes(chosen.type))
      )
        return [[output, column] as const];
      return field.type === "common_id" ? [[output, undefined] as const] : [];
    }),
  );
}

/** Apply one action to the acceptor console's state. */
export function acceptorScreenReducer(
  state: AcceptorScreenState,
  action: AcceptorScreenAction,
): AcceptorScreenState {
  switch (action.type) {
    case "decode-refused":
      return { ...state, decode: { status: "error", refusal: action.refusal } };
    case "invitation-decoded":
      return {
        ...state,
        rendezvous: action.rendezvous,
        heldSignalingServer: action.heldSignalingServer ?? null,
        sampleOffered: action.sampleOffered === true,
        decode: { status: "ready", invitation: action.invitation },
      };
    case "invitation-reviewed-again":
      return {
        ...state,
        decode: { status: "ready", invitation: action.invitation },
      };
    case "step-shown":
      return {
        ...state,
        step: action.step,
        columnsSection: action.columnsSection,
      };
    case "consent-chosen":
      return { ...state, consented: action.consented };
    case "name-changed":
      return {
        ...state,
        acceptorName: action.name,
        ...(state.fieldErrors.name !== undefined
          ? { fieldErrors: { ...state.fieldErrors, name: undefined } }
          : {}),
      };
    case "deduplicate-chosen":
      return { ...state, acceptorDeduplicate: action.deduplicate };
    case "allowed-relays-changed":
      return {
        ...state,
        acceptorAllowedRelays: action.value,
        allowedRelaysEdited: true,
        committedAllowedRelays: undefined,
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
    case "start-held-for-allowed-relays":
      return { ...state, allowedRelaysChangedAtStart: true };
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
    case "unnameable-columns-refused":
      return {
        ...state,
        sanitizedColumnPositions: action.positions,
        parseAlert: action.alert,
      };
    case "console-file-committed": {
      const columnsUnchanged =
        state.consoleSource !== undefined &&
        state.consoleSource.name === action.source.name &&
        state.columnsState !== undefined &&
        state.consoleSource.columns.length === action.source.columns.length &&
        state.consoleSource.columns.every(
          (column, index) => column === action.source.columns[index],
        );
      return {
        ...state,
        sanitizedColumnPositions: action.source.sanitizedColumnPositions,
        parseAlert: undefined,
        fieldErrors: { ...state.fieldErrors, file: false },
        consoleSource: action.source,
        ...(columnsUnchanged
          ? {}
          : {
              columnsState: acceptorInitialColumnsState(action.source.columns),
            }),
      };
    }
    case "console-file-voided":
      return {
        ...state,
        consoleSource: undefined,
        acquired: undefined,
        acceptedSample: false,
        columnsState: undefined,
        sanitizedColumnPositions: [],
        parseAlert: undefined,
      };
    case "consent-refused":
      return { ...state, fieldErrors: action.errors };
    case "console-accept-committed":
      return {
        ...state,
        fieldErrors: {},
        committedName: action.name,
        committedDeduplicate: state.acceptorDeduplicate,
        committedCsvDelimiter: action.csvDelimiter,
        acquired: action.acquired,
      };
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
      };
    case "parse-failed":
      return { ...state, parseAlert: action.alert };
    case "parse-finished":
      return { ...state, parsing: false };
    case "metadata-changed":
      return state.columnsState === undefined
        ? state
        : {
            ...state,
            columnsState: {
              ...withMarksEdited(state.columnsState, action.metadata),
              inputOverrides: overridesStillFitting(
                state.columnsState.inputOverrides,
                action.metadata,
                state.decode,
              ),
            },
          };
    case "column-remapped": {
      if (state.columnsState === undefined) return state;
      const picked = withMapperPick(
        state.columnsState,
        invitedLinkageFields(state.decode),
        {
          type: action.semanticType,
          ...(action.field !== undefined ? { field: action.field } : {}),
          column: action.column,
        },
      );
      return {
        ...state,
        columnsState: {
          ...picked,
          inputOverrides: overridesStillFitting(
            picked.inputOverrides,
            picked.metadata,
            state.decode,
          ),
        },
      };
    }
    case "field-steps-changed":
      return state.columnsState === undefined
        ? state
        : {
            ...state,
            columnsState: {
              ...state.columnsState,
              stepOverrides: new Map<string, FieldStepOverride>(
                state.columnsState.stepOverrides,
              ).set(action.output, {
                input: action.input,
                steps: action.steps,
              }),
            },
          };
    case "field-input-changed":
      return state.columnsState === undefined
        ? state
        : {
            ...state,
            columnsState: withFieldBound(
              state.columnsState,
              action.output,
              action.column,
            ),
          };
    case "field-cleaning-settings-changed":
      return state.columnsState === undefined
        ? state
        : {
            ...state,
            columnsState: {
              ...state.columnsState,
              settingsOverrides: new Map<string, CleaningSettings>(
                state.columnsState.settingsOverrides,
              ).set(action.output, action.settings),
            },
          };
    case "columns-reset":
      return state.columnsState === undefined || state.acquired === undefined
        ? state
        : {
            ...state,
            columnsState: acceptorInitialColumnsState(state.acquired.columns),
          };
    case "exchange-launched":
      return {
        ...state,
        manageOffer: MANAGE_OFFER_IDLE,
        relayTurnedOnForRetry: false,
        launched: {
          edits: action.edits,
          deduplicate: state.committedDeduplicate,
          allowedRelays: state.committedAllowedRelays?.allowedRelays,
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
        ...state,
        launched: undefined,
        relayTurnedOnForRetry: false,
        manageOffer: MANAGE_OFFER_IDLE,
      };
    case "accept-sftp-endpoint-resolved":
    case "sftp-connection-cleared":
      return { ...state, sftpInfo: { connection: null } };
    case "sftp-connection-authored":
      return {
        ...state,
        sftpInfo: { connection: action.connection },
        runDiagnostics: runDiagnosticsAfterRetarget(state.runDiagnostics),
      };
    case "exchange-files-chosen":
      return { ...state, exchangeFiles: action.draft };
    case "connection-tuning-chosen":
      return { ...state, connectionTuning: action.draft };
    case "run-diagnostics-chosen":
      return { ...state, runDiagnostics: action.draft };
    case "receipts-chosen":
      return { ...state, receipts: action.draft };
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
  }
}
