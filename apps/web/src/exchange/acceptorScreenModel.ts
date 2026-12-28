import { fieldSourceColumnTypes } from "@alcove/standardization/standardization";

import { withBlankColumnAllowed } from "@psi/blankColumns";

import {
  acceptorInitialColumnsState,
  withFieldBound,
  withMapperPick,
  withMarksEdited,
} from "./acceptorColumnsModel";

import type {
  AcceptableInvitation,
  AcceptorDataEdits,
} from "@psi/acceptInvitation";
import type {
  AcceptorAcquiredCsv,
  AcceptorColumnsState,
} from "./acceptorColumnsModel";
import type {
  CleaningSettings,
  FieldStepOverride,
} from "@psi/standardizationAuthoring";
import type { AcceptorStep } from "./acceptorModel";
import type { AlertContent } from "@components/csvIntake";
import type { InvitationDecodeRefusal } from "./invitationDecodeRefusal";
import type { LinkageField } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { RelayUrls } from "@psi/transport/ownRelaySetting";
import type { StandardizationStep } from "@alcove/linkage-terms/standardizationSchema";

/**
 * The accept screen's state that both apps hold, and the transitions that move
 * it: the decoded invitation, the step the work column shows, the consent gate's
 * inputs and the values it committed, the acceptor's own file and the column
 * edits over it, and the launch the run keys on. Each app adds its own fields
 * and actions (`webAcceptorScreenModel.ts`, `consoleAcceptorScreenModel.ts`). No
 * rendering and no I/O -- the decode, the parse, the launch, and the console
 * fetches run in the screens and report their outcomes here as actions -- so the
 * consent-and-launch path is one value that can be read and tested without a
 * browser.
 *
 * Fields that must agree move in one action rather than as separate writes: the
 * consent gate commits the name and this party's duplicate-matching value beside
 * the file it admitted, and a launch takes the committed value rather than
 * whatever the control stands at. No transition can leave the run presenting terms
 * the consent gate did not pass.
 */

/** The columns-step sub-section: the main confirm surface, or the Cleaning tab the
 * Customize menu navigates to (mirroring how InviterSteps mounts its CleaningTab).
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
 * it as the saved exchange's own. */
export interface AcceptorLaunched {
  edits: AcceptorDataEdits;
  deduplicate: boolean;
  allowedRelays: ReadonlyArray<string> | undefined;
}

/** The relays the review step committed: `allowedRelays` absent where its
 * field was empty, which restricts nothing. */
export interface AcceptorCommittedAllowedRelays {
  allowedRelays?: ReadonlyArray<string>;
}

/** The accept screen's state that both apps hold. */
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
  /** The relays the review step's Continue committed, and the only ones the
   * launch takes. Undefined until that Continue, and again after any edit to
   * what it committed, so a later step restored from
   * browser history settles back on the review step rather than launching
   * relays the fields no longer show. */
  committedAllowedRelays: AcceptorCommittedAllowedRelays | undefined;
  /** The field delimiter this party's file was read by when the same gate
   * passed, and the only one the run writes its result with: the consent step's
   * control stays editable after the file is accepted, and a later choice did
   * not read the rows the run holds. Undefined reads and writes commas. */
  committedCsvDelimiter: string | undefined;
  /** The acceptor's own CSV as the consent gate admitted it (not discarded), so the
   * columns step and its verdict derive from it. */
  acquired: AcceptorAcquiredCsv | undefined;
  /** The layered column-step editor state (metadata plus the override layers),
   * seeded from the acquired columns. */
  columnsState: AcceptorColumnsState | undefined;
  /** The columns of the acquired file the person allowed to be blank. Beside
   * {@link columnsState} rather than in it, since the cleaning and its sweep
   * do not depend on it; undefined for none. */
  allowedBlankColumns: Array<string> | undefined;
  /** The 1-based positions the read stripped control characters from, held
   * beside the acquired file so the confirm-columns step states what was removed
   * on the screen where the names are read and marked. */
  sanitizedColumnPositions: Array<number>;
  /** The consent step's inline field refusals. */
  fieldErrors: FieldErrors;
  /** What a refused read was about. */
  parseAlert: AlertContent | undefined;
  /** The launched exchange: the assembled edits and the committed cardinality. */
  launched: AcceptorLaunched | undefined;
}

/** The screen before the invitation has been read: the review step, no file, and
 * no consent. */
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
  committedAllowedRelays: undefined,
  committedCsvDelimiter: undefined,
  acquired: undefined,
  columnsState: undefined,
  allowedBlankColumns: undefined,
  sanitizedColumnPositions: [],
  fieldErrors: {},
  parseAlert: undefined,
  launched: undefined,
};

/** What moves the accept screen in both apps. */
export type AcceptorScreenAction =
  /** The fragment held no invitation, or the one it held was refused. */
  | { type: "decode-refused"; refusal: InvitationDecodeRefusal }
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
  /** Start met Allowed relays edited since the review step's Continue, so the
   * launch waits for that step to commit them again. */
  | { type: "start-held-for-allowed-relays" }
  /** A read left a column with no name at all: refused, and the positions it
   * stripped are recorded anyway -- the same read changed them, and a refused
   * file never reaches the columns step where the notice is otherwise shown. */
  | {
      type: "unnameable-columns-refused";
      positions: Array<number>;
      alert: AlertContent;
    }
  /** A submit slipped past the disabled consent gate and failed the handler
   * re-check. */
  | { type: "consent-refused"; errors: FieldErrors }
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
  | { type: "blank-column-allowed"; column: string; allowed: boolean }
  | { type: "columns-reset" }
  /** The config-failure recovery discarded the launch, which aborts the run via
   * the hook's effect cleanup. */
  | { type: "launch-discarded" };

/** The columns step launched the exchange, which each app takes beside what its
 * own run needs. The cardinality comes from what the consent gate committed,
 * never from the control the operator may have moved since. */
export interface AcceptorLaunchAction {
  type: "exchange-launched";
  edits: AcceptorDataEdits;
}

/** What a launch over `edits` takes from what the review step and the consent
 * gate committed. */
export function acceptorLaunched(
  state: Pick<
    AcceptorScreenState,
    "committedAllowedRelays" | "committedDeduplicate"
  >,
  edits: AcceptorDataEdits,
): AcceptorLaunched {
  return {
    edits,
    deduplicate: state.committedDeduplicate,
    allowedRelays: state.committedAllowedRelays?.allowedRelays,
  };
}

/**
 * Whether the review step offers the Allowed relays field on a WebRTC
 * accept: where `fieldKept`, the field holding a list or edited
 * (`allowedRelaysEdited`), which is never hidden, or where the app's run lists
 * a relay for the list to keep or leave out, which `runListsRelay` says of the
 * invitation's relay.
 */
export function acceptOffersAllowedRelays(
  endpoint: AcceptableInvitation["endpoint"],
  fieldKept: boolean,
  runListsRelay: (invitationRelay: RelayUrls | undefined) => boolean,
): boolean {
  if (endpoint.channel !== "webrtc") return false;
  return fieldKept || runListsRelay(endpoint.relay);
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

/** Apply one action to the state both apps hold, leaving an app's own fields as
 * they are. */
export function acceptorScreenReducer<TState extends AcceptorScreenState>(
  state: TState,
  action: AcceptorScreenAction,
): TState {
  switch (action.type) {
    case "decode-refused":
      return { ...state, decode: { status: "error", refusal: action.refusal } };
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
    case "start-held-for-allowed-relays":
      return { ...state, allowedRelaysChangedAtStart: true };
    case "unnameable-columns-refused":
      return {
        ...state,
        sanitizedColumnPositions: action.positions,
        parseAlert: action.alert,
      };
    case "consent-refused":
      return { ...state, fieldErrors: action.errors };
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
    case "blank-column-allowed":
      return {
        ...state,
        allowedBlankColumns: withBlankColumnAllowed(
          state.allowedBlankColumns,
          action.column,
          action.allowed,
        ),
      };
    case "columns-reset":
      return state.columnsState === undefined || state.acquired === undefined
        ? state
        : {
            ...state,
            columnsState: acceptorInitialColumnsState(state.acquired.columns),
            allowedBlankColumns: undefined,
          };
    case "launch-discarded":
      return {
        ...state,
        launched: undefined,
      };
  }
}
