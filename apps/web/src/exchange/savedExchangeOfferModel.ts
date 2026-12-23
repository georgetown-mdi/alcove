/**
 * The copy and state of the accept page's offer to take an opened webrtc or
 * sftp invitation into a saved exchange whose terms it matches
 * ({@link ./SavedExchangeOffer.tsx}): which exchange is chosen, what the
 * last take came to, and what each state states. The take itself is the
 * saved-exchange page's ({@link takePartnerReinviteInView}). No rendering
 * and no I/O.
 */

import {
  NO_PARTNER_REINVITE_VIEW,
  partnerReinviteKeepsPinNote,
  partnerReinviteViewAfterCancel,
  partnerReinviteViewAtTakeStart,
} from "@recurring/partnerReinviteModel";
import { dateTimeLabel } from "@psi/formatting";

import type {
  PartnerReinviteTakeEnd,
  PartnerReinviteView,
} from "@recurring/partnerReinviteModel";
import type { InvitationToken } from "@alcove/core/config/invitation";
import type { SavedExchangeForInvitation } from "@psi/managed/managedReinviteAcceptDriver";

/** The offer's heading. */
export const SAVED_EXCHANGE_OFFER_TITLE =
  "This invitation matches a saved exchange";

/** The channel of an invitation the offer is made for. */
export type SavedExchangeOfferChannel = "webrtc" | "sftp";

/** What the take does to the chosen exchange, as the offer states it, by
 * the invitation's channel. */
const TAKE_EFFECT: Readonly<Record<SavedExchangeOfferChannel, string>> = {
  webrtc:
    "the exchange takes the invitation's new secret, coordination server, " +
    "and relay, and keeps its label, schedule, and other settings. " +
    "Otherwise, accept it as a new exchange.",
  sftp:
    "the exchange takes the invitation's new secret, and keeps its SFTP " +
    "server, folder, relay, sign-in, schedule, and other settings. " +
    "Otherwise, accept it as a new exchange.",
};

/** What the line beside a saved exchange states where a compromise response
 * stands on it. */
export const SAVED_EXCHANGE_COMPROMISE_LABEL =
  "Takes no invitation while your answer that something does not add up stands";

/** Why the take is withheld while the chosen exchange holds a standing
 * compromise response, and what to do about it. */
export const SAVED_EXCHANGE_COMPROMISE_REASON =
  "You answered that something does not add up for this exchange, so it " +
  "takes no invitation. Reach your partner on a different trusted channel. " +
  "Once they confirm, clear that answer on the exchange's page and open " +
  "this invitation again.";

/** The name an exchange is listed by: its label, or a stand-in for none. */
export function savedExchangeName(match: SavedExchangeForInvitation): string {
  return match.label === "" ? "(unnamed exchange)" : match.label;
}

/** The line beside an exchange's name that tells two apart: its last run,
 * and, where a compromise response stands on it, that it takes nothing. */
export function savedExchangeDescription(
  match: SavedExchangeForInvitation,
): string {
  const lastRun =
    match.lastRunAt === undefined
      ? "Not run yet"
      : `Last run ${dateTimeLabel(new Date(match.lastRunAt))}`;
  return match.compromiseResponse
    ? `${lastRun}. ${SAVED_EXCHANGE_COMPROMISE_LABEL}.`
    : lastRun;
}

/** What the offer states for the exchanges an invitation on `channel`
 * matches. A single match that holds a compromise response is stated as
 * taking no invitation, in place of the take. */
export function savedExchangeOfferText(
  matches: ReadonlyArray<SavedExchangeForInvitation>,
  channel: SavedExchangeOfferChannel,
): string {
  const [only] = matches;
  if (matches.length === 1 && only.compromiseResponse)
    return (
      `Its terms match those of "${savedExchangeName(only)}", an exchange ` +
      "saved in this browser, which takes no invitation while your answer " +
      "that something does not add up stands."
    );
  if (matches.length === 1)
    return (
      `Its terms match those of "${savedExchangeName(only)}", an exchange ` +
      "saved in this browser. If your partner sent it to set that exchange " +
      `up again, use it for that exchange: ${TAKE_EFFECT[channel]}`
    );
  return (
    `Its terms match those of ${matches.length} exchanges saved in this ` +
    "browser. If your partner sent it to set one of them up again, choose " +
    `that one and use it for that exchange: ${TAKE_EFFECT[channel]}`
  );
}

/** The exchange chosen in `state`, or `undefined` where none is offered. */
function chosenMatch(
  state: SavedExchangeOfferState,
): SavedExchangeForInvitation | undefined {
  if (state.kind !== "offered") return undefined;
  return state.matches.find((match) => match.id === state.chosenId);
}

/** Whether the chosen exchange holds a standing compromise response, so the
 * offer withholds the take and says why. */
export function savedExchangeOfferWithheld(
  state: SavedExchangeOfferState,
): boolean {
  return chosenMatch(state)?.compromiseResponse === true;
}

/**
 * The note before the take of `token` into the chosen exchange: that the
 * exchange keeps its partner pin where the invitation names no signing
 * fingerprint and the exchange holds one, and nothing otherwise, nor where
 * the take is withheld.
 */
export function savedExchangeOfferKeepsPinNote(
  state: SavedExchangeOfferState,
  token: Pick<InvitationToken, "inviterSigningFingerprint">,
): string | undefined {
  const chosen = chosenMatch(state);
  return chosen === undefined || chosen.compromiseResponse
    ? undefined
    : partnerReinviteKeepsPinNote(
        token.inviterSigningFingerprint,
        chosen.holdsPartnerPin,
      );
}

/** The control that takes the invitation into the chosen exchange. */
export const USE_FOR_SAVED_EXCHANGE_LABEL = "Use it for this exchange";

/** The control that leaves the offer for the accept flow. */
export const ACCEPT_AS_NEW_EXCHANGE_LABEL = "Accept it as a new exchange";

/** The control that opens the exchange the invitation was taken into. */
export const OPEN_SAVED_EXCHANGE_LABEL = "Open the exchange";

/** The title over a taken invitation. */
export function savedExchangeTakenTitle(
  match: SavedExchangeForInvitation,
): string {
  return `Invitation used for "${savedExchangeName(match)}"`;
}

/** The offer's state: still reading the saved exchanges, none to offer
 * (no match, or the operator chose to accept a new exchange), offered with
 * the chosen exchange and the last take's view, or taken. */
export type SavedExchangeOfferState =
  | { kind: "reading" }
  | { kind: "none" }
  | {
      kind: "offered";
      matches: ReadonlyArray<SavedExchangeForInvitation>;
      chosenId: string;
      view: PartnerReinviteView;
      busy: boolean;
    }
  | { kind: "taken"; match: SavedExchangeForInvitation; message: string };

/** The state once the saved exchanges are read: offered, the first one
 * that can take the invitation chosen, or the first where none can, or
 * none. */
export function savedExchangeOfferRead(
  matches: ReadonlyArray<SavedExchangeForInvitation>,
): SavedExchangeOfferState {
  const [first] = matches;
  const chosen = matches.find((match) => !match.compromiseResponse) ?? first;
  return matches.length === 0
    ? { kind: "none" }
    : {
        kind: "offered",
        matches,
        chosenId: chosen.id,
        view: NO_PARTNER_REINVITE_VIEW,
        busy: false,
      };
}

/** The state once another exchange is chosen: a signing change awaiting
 * confirmation, and the last notice, were the other exchange's, so both go. */
export function savedExchangeOfferChosen(
  state: SavedExchangeOfferState,
  chosenId: string,
): SavedExchangeOfferState {
  if (state.kind !== "offered" || state.busy) return state;
  if (!state.matches.some((match) => match.id === chosenId)) return state;
  return { ...state, chosenId, view: NO_PARTNER_REINVITE_VIEW };
}

/** The state once the operator cancels a signing change awaiting
 * confirmation. */
export function savedExchangeOfferChangeCancelled(
  state: SavedExchangeOfferState,
): SavedExchangeOfferState {
  if (state.kind !== "offered" || state.busy) return state;
  return { ...state, view: partnerReinviteViewAfterCancel() };
}

/** The state once a take starts. */
export function savedExchangeOfferTakeStarted(
  state: SavedExchangeOfferState,
): SavedExchangeOfferState {
  if (state.kind !== "offered") return state;
  return {
    ...state,
    view: partnerReinviteViewAtTakeStart(state.view),
    busy: true,
  };
}

/**
 * The state once a take into the chosen exchange ended as `end`: taken, or
 * offered again with what the take came to.
 */
export function savedExchangeOfferTakeEnded(
  state: SavedExchangeOfferState,
  end: PartnerReinviteTakeEnd,
): SavedExchangeOfferState {
  if (state.kind !== "offered") return state;
  const match = state.matches.find((each) => each.id === state.chosenId);
  const notice = end.view.notice;
  if (end.changed && match !== undefined && notice?.kind === "taken")
    return { kind: "taken", match, message: notice.message };
  return { ...state, view: end.view, busy: false };
}
