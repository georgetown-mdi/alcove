/**
 * The copy of the section where an acceptor-side exchange that runs over SFTP
 * takes its partner's fresh invitation ({@link ./PartnerReinvite.tsx}), which
 * the accept page's offer to take a webrtc invitation into a saved exchange
 * also states: what each outcome of the take states. No rendering and no I/O.
 */

import { turnUrlIsAllowed, webSocketRelayUrlIsAllowed } from "@alcove/core";

import {
  ManagedExchangeSecretChangedError,
  ManagedReinviteTermsChangedError,
  ManagedReinviteWithheldError,
} from "@psi/managed/managedExchangeStore";
import { BROWSER_SFTP_RETAINED_FILES_REFUSAL } from "@psi/acceptInvitation";
import { ManagedExchangeLockUnavailableError } from "@psi/managed/managedExchangeLock";
import { PARTNER_REINVITE_SECTION_TITLE } from "@psi/managed/managedFailureCopy";
import { dateTimeLabel } from "@psi/formatting";

import {
  STOP_RUN_AND_REPLACE_FINGERPRINT_LABEL,
  STOP_RUN_AND_TAKE_REINVITE_LABEL,
  STOP_RUN_AND_UPDATE_FINGERPRINT_LABEL,
} from "./managedRunHolder";

import type {
  PartnerPinOutcome,
  PartnerReinviteKeptSetting,
  PartnerReinviteNewExchangeReason,
  PartnerReinviteTakenSetting,
  PartnerSigningChange,
  PartnerSigningChangeToConfirm,
} from "@psi/managed/managedReinviteAccept";
import type { ManagedExchangeLockOptions } from "@psi/managed/managedExchangeLock";
import type { PartnerReinviteResult } from "@psi/managed/managedReinviteAcceptDriver";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/** The section's heading, which the acceptor's recovery copy names. */
export const PARTNER_REINVITE_TITLE = PARTNER_REINVITE_SECTION_TITLE;

/** What the section is for. */
export const PARTNER_REINVITE_TEXT =
  "When your partner re-invites you, paste their invitation here. If its " +
  "terms match this exchange's, this exchange takes its new secret. An " +
  "invitation with other terms is a new exchange.";

/** Why the section takes no invitation while a compromise response stands. */
export const PARTNER_REINVITE_COMPROMISE_REASON =
  "You answered that something does not add up, so this exchange takes no " +
  "fresh invitation from this channel. Reach your partner on a different " +
  "trusted channel first.";

/** The first sentence of an invitation that is a new exchange, by why. */
const NEW_EXCHANGE_SENTENCE: Readonly<
  Record<PartnerReinviteNewExchangeReason, string>
> = {
  channel: "This invitation does not run over SFTP, so it is a new exchange.",
  terms:
    "This invitation's terms differ from this exchange's, so it is a new " +
    "exchange.",
};

/** The steps after an invitation that is a new exchange. */
const NEW_EXCHANGE_STEPS =
  "Check with your partner that they sent it. To set it up, accept it as a " +
  "new exchange, and once you have saved that one, remove this one.";

/** What an invitation that is a new exchange states. */
export function partnerReinviteNewExchangeMessage(
  reason: PartnerReinviteNewExchangeReason,
): string {
  return `${NEW_EXCHANGE_SENTENCE[reason]} ${NEW_EXCHANGE_STEPS}`;
}

/** The title over an invitation naming another signing fingerprint for the
 * partner than the one this exchange holds. */
export const PARTNER_REINVITE_SIGNING_CHANGE_TITLE =
  "Your partner's signing fingerprint changed";

/** What such an invitation states before it is used: the change, and the
 * step before confirming it. */
export const PARTNER_REINVITE_SIGNING_CHANGE_TEXT =
  "This invitation names a different signing fingerprint for your partner " +
  "from the one this exchange has on file. Check with your partner that they " +
  "changed how they sign before you use it. Using it replaces the " +
  "fingerprint, and later runs accept only the new one.";

/** What such an invitation states where the exchange signs nothing, so using
 * it stores no pin and only updates the fingerprint kept to check the
 * partner's next invitation against. */
export const PARTNER_REINVITE_SIGNING_CHANGE_UNSIGNED_TEXT =
  "This invitation names a different signing fingerprint for your partner " +
  "from the one this exchange has on file. Check with your partner that they " +
  "changed how they sign before you use it. Signing is off for this " +
  "exchange, so using it only updates the fingerprint on file, which your " +
  "partner's next invitation is checked against.";

/** The confirmation text for a change whose take stores a pin or does not. */
export function partnerReinviteSigningChangeText(storesPin: boolean): string {
  return storesPin
    ? PARTNER_REINVITE_SIGNING_CHANGE_TEXT
    : PARTNER_REINVITE_SIGNING_CHANGE_UNSIGNED_TEXT;
}

/** The two fingerprints of the change, each with its label, in the order
 * the confirmation lists them. */
export function partnerReinviteSigningChangeRows({
  held,
  stated,
}: PartnerSigningChange): ReadonlyArray<{ label: string; value: string }> {
  return [
    { label: "On file for your partner", value: held },
    { label: "In the invitation", value: stated },
  ];
}

/** What the page states, before the take, of an invitation that names no
 * signing fingerprint for a saved exchange holding a partner pin. */
export const PARTNER_REINVITE_KEEPS_PIN_NOTE =
  "This invitation does not name your partner's signing fingerprint. This " +
  "exchange keeps the one it has on file, so a run stops before any records " +
  "are sent if your partner signs with a different identity.";

/**
 * The note to show before taking an invitation that names `stated` as the
 * partner's signing fingerprint into a saved exchange that does or does not
 * hold a partner pin: {@link PARTNER_REINVITE_KEEPS_PIN_NOTE} where the
 * invitation names none and the exchange holds a pin, otherwise `undefined`.
 */
export function partnerReinviteKeepsPinNote(
  stated: string | undefined,
  holdsPartnerPin: boolean,
): string | undefined {
  return stated === undefined && holdsPartnerPin
    ? PARTNER_REINVITE_KEEPS_PIN_NOTE
    : undefined;
}

/** The control that confirms the change and uses the invitation. */
export const PARTNER_REINVITE_SIGNING_CHANGE_CONFIRM =
  "Replace the fingerprint and use this invitation";

/** The same control where the take stores no pin and only updates the
 * fingerprint on file. */
export const PARTNER_REINVITE_SIGNING_CHANGE_UNSIGNED_CONFIRM =
  "Update the fingerprint on file and use this invitation";

/** The confirm control for a change whose take stores a pin or does not. */
export function partnerReinviteSigningChangeConfirmLabel(
  storesPin: boolean,
): string {
  return storesPin
    ? PARTNER_REINVITE_SIGNING_CHANGE_CONFIRM
    : PARTNER_REINVITE_SIGNING_CHANGE_UNSIGNED_CONFIRM;
}

/** What a taken invitation adds about the partner signing pin, by what the
 * take did to it. */
const PARTNER_PIN_SENTENCE: Readonly<Record<PartnerPinOutcome, string>> = {
  replaced:
    " This exchange now accepts only your partner's new signing fingerprint.",
  kept:
    " The invitation names no signing fingerprint for your partner, so this " +
    "exchange keeps the one it has on file.",
  compared:
    " Signing is off for this exchange, so your partner's new signing " +
    "fingerprint is kept on file only to check their next invitation " +
    "against.",
};

/** The label of each setting the exchange keeps where the invitation names
 * another. */
const KEPT_SETTING_NOUN: Readonly<Record<PartnerReinviteKeptSetting, string>> =
  {
    server: "SFTP server",
    folder: "folder",
    relay: "SFTP relay",
  };

/** The label of each webrtc setting the exchange takes from the invitation
 * where it names another. */
const TAKEN_SETTING_NOUN: Readonly<
  Record<PartnerReinviteTakenSetting, string>
> = {
  server: "coordination server",
  relay: "relay",
};

/**
 * What a taken invitation states: the exchange took the new secret, by when
 * to run it, which is the stored record's `expires` after the take (the
 * earlier of the invitation's and the max-age bound), where the invitation
 * named SFTP settings other than this exchange's, that this exchange kept its
 * own, where it named another coordination server or relay, that this
 * exchange uses the invitation's, except a relay the exchange's allowed relays
 * leave out, which it says the runs skip, and what the take did to a partner
 * signing pin it held.
 */
export function partnerReinviteTakenMessage({
  record,
  keptSettings,
  takenSettings = [],
  partnerPin,
}: Pick<
  Extract<PartnerReinviteResult, { kind: "taken" }>,
  "record" | "keptSettings" | "partnerPin"
> &
  Partial<
    Pick<Extract<PartnerReinviteResult, { kind: "taken" }>, "takenSettings">
  >): string {
  const runBy =
    record.expires === undefined
      ? "Run it with your partner once by hand."
      : "Run it with your partner once by hand before " +
        `${dateTimeLabel(new Date(record.expires))}, when this exchange's ` +
        "new secret expires.";
  const nouns = keptSettings.map((setting) => KEPT_SETTING_NOUN[setting]);
  const listed =
    nouns.length < 3
      ? nouns.join(" and ")
      : `${nouns.slice(0, -1).join(", ")}, and ${nouns.at(-1) ?? ""}`;
  const kept =
    nouns.length === 0
      ? ""
      : ` The invitation names a different ${listed}; this exchange keeps its own.`;
  const relayLeftOut =
    takenSettings.includes("relay") && takenRelayLeftOut(record);
  const usedSettings = takenSettings.filter(
    (setting) => !(setting === "relay" && relayLeftOut),
  );
  const takenNouns = usedSettings.map((setting) => TAKEN_SETTING_NOUN[setting]);
  const taken =
    takenNouns.length === 0
      ? ""
      : ` The invitation names a different ${takenNouns.join(" and ")}; ` +
        `this exchange now uses ${takenNouns.length === 1 ? "it" : "them"}.`;
  const left = relayLeftOut ? TAKEN_RELAY_LEFT_OUT : "";
  const pin = partnerPin === undefined ? "" : PARTNER_PIN_SENTENCE[partnerPin];
  return `This exchange now uses the secret from your partner's invitation. ${runBy}${kept}${taken}${left}${pin}`;
}

/** What a taken invitation states of a relay the exchange's allowed relays
 * leave out, which its runs skip. */
const TAKEN_RELAY_LEFT_OUT =
  " The invitation names a relay this exchange's allowed relays leave out, " +
  "so its runs do not use it until you add it to Allowed relays under Local " +
  "settings on the exchange's page.";

/** Whether the relay the take stored names urls, none of which the
 * exchange's allowed relays keep. */
function takenRelayLeftOut(record: RunnableManagedExchangeRecord): boolean {
  const { connection } = record.exchangeFile;
  if (connection.channel !== "webrtc") return false;
  const { invitationRelay, allowedRelays } = connection;
  if (invitationRelay === undefined || allowedRelays === undefined)
    return false;
  const turn = invitationRelay.turn ?? [];
  const websocket = invitationRelay.websocket;
  return (
    turn.length + (websocket === undefined ? 0 : 1) > 0 &&
    turn.every((url) => !turnUrlIsAllowed(url, allowedRelays)) &&
    (websocket === undefined ||
      !webSocketRelayUrlIsAllowed(websocket, allowedRelays))
  );
}

/** What an expired invitation states. */
export const PARTNER_REINVITE_EXPIRED =
  "This invitation has expired. Ask your partner to send a new one.";

/** What an invitation whose inviter keeps the exchange files states: the
 * accept page's own refusal of it. */
export const PARTNER_REINVITE_RETAINED_FILES =
  BROWSER_SFTP_RETAINED_FILES_REFUSAL;

/** What an invitation whose secret this exchange already uses states. */
export const PARTNER_REINVITE_IN_USE =
  "This exchange already uses the secret from this invitation, so nothing " +
  "changed.";

/** What an invitation whose secret this exchange already replaced states. */
export const PARTNER_REINVITE_USED_BEFORE =
  "This invitation was used here before, and its secret has since been " +
  "replaced, so nothing changed. Ask your partner to send a new one.";

/** What an invitation that could not be read states, before the decoder's
 * own description. */
export const PARTNER_REINVITE_UNREADABLE =
  "This is not an invitation this page can read. Copy the whole link or code " +
  "again, or ask your partner to send it again.";

/**
 * The paragraphs the alert for an unreadable invitation shows. A reader's
 * refusal states what happened and what to do, so it is shown alone; the
 * decoder's description follows the general instruction.
 */
export function partnerReinviteUnreadableParagraphs(
  notice: Extract<PartnerReinviteNotice, { kind: "unreadable" }>,
): Array<string> {
  return notice.readerRefusal
    ? [notice.detail]
    : [PARTNER_REINVITE_UNREADABLE, notice.detail];
}

/** What a take that failed for another reason states. */
export const PARTNER_REINVITE_FAILED = "Nothing changed here; try again.";

/** What a take that found the secret changed under it states. */
export const PARTNER_REINVITE_SECRET_CHANGED =
  "This exchange's shared secret changed while the invitation was being " +
  "taken, so nothing was saved. Try again.";

/** What a take that found the terms changed under it states. */
export const PARTNER_REINVITE_TERMS_CHANGED =
  "This exchange's terms changed while the invitation was being taken, so " +
  "nothing was saved. Use the invitation again to check it against the new " +
  "terms.";

/** What a take that threw `error` states. */
export function partnerReinviteFailedMessage(error: unknown): string {
  if (error instanceof ManagedReinviteWithheldError)
    return PARTNER_REINVITE_COMPROMISE_REASON;
  if (error instanceof ManagedExchangeSecretChangedError)
    return PARTNER_REINVITE_SECRET_CHANGED;
  if (error instanceof ManagedReinviteTermsChangedError)
    return PARTNER_REINVITE_TERMS_CHANGED;
  return PARTNER_REINVITE_FAILED;
}

/** An invitation naming another signing fingerprint, held for the take once
 * the operator confirms the change. */
export type PendingSigningChange = PartnerSigningChangeToConfirm & {
  encoded: string;
};

/** What the last use of an invitation, other than a signing change awaiting
 * confirmation, came to. */
export type PartnerReinviteNotice =
  | Exclude<PartnerReinviteResult, { kind: "taken" | "signing-change" }>
  | { kind: "taken"; message: string }
  | { kind: "failed"; message: string };

/** What the section shows: the signing change awaiting confirmation, which
 * stays until it is taken, another invitation gives another result, the
 * operator cancels, or the invitation field is edited, and the notice of the
 * last take beside it. */
export interface PartnerReinviteView {
  pending: PendingSigningChange | undefined;
  notice: PartnerReinviteNotice | undefined;
}

export const NO_PARTNER_REINVITE_VIEW: PartnerReinviteView = {
  pending: undefined,
  notice: undefined,
};

/** The view once a take starts: the last notice goes, the pending signing
 * change stays. */
export function partnerReinviteViewAtTakeStart(
  view: PartnerReinviteView,
): PartnerReinviteView {
  return { pending: view.pending, notice: undefined };
}

/** The view once the invitation field is edited: a pending signing change
 * goes, so whatever is pasted next is taken on its own and never dropped
 * unread by a take of the earlier invitation. */
export function partnerReinviteViewAfterEdit(
  view: PartnerReinviteView,
): PartnerReinviteView {
  return view.pending === undefined ? view : { ...view, pending: undefined };
}

/** The label of the control that stops the waiting run and takes the
 * invitation, which names the replacement or update while a change is
 * pending. */
export function partnerReinviteStopLabel(view: PartnerReinviteView): string {
  if (view.pending === undefined) return STOP_RUN_AND_TAKE_REINVITE_LABEL;
  return view.pending.storesPin
    ? STOP_RUN_AND_REPLACE_FINGERPRINT_LABEL
    : STOP_RUN_AND_UPDATE_FINGERPRINT_LABEL;
}

/** The view once the operator cancels. */
export function partnerReinviteViewAfterCancel(): PartnerReinviteView {
  return NO_PARTNER_REINVITE_VIEW;
}

/** What one take came to, for the section to show and act on. */
export interface PartnerReinviteTakeEnd {
  view: PartnerReinviteView;
  /** The pasted text is spent: taken, a new exchange, or a signing change. */
  clearInput: boolean;
  /** The stored exchange changed. */
  changed: boolean;
  /** The run lock was refused, so the section's lock reading is stale. */
  lockRefused: boolean;
}

/**
 * Takes an invitation and states what became of the view. `confirmed` is the
 * pending signing change the operator confirms, whose invitation is taken in
 * place of `input`. A take that throws leaves a pending signing change in
 * place with the failure beside it, so the operator can confirm again; any
 * other take for another invitation replaces it.
 */
export async function takePartnerReinviteInView({
  take,
  view,
  input,
  afterStop,
  confirmed,
}: {
  take: (
    input: string,
    options: {
      lock: ManagedExchangeLockOptions;
      confirmedSigningChange?: PartnerSigningChange;
    },
  ) => Promise<PartnerReinviteResult>;
  view: PartnerReinviteView;
  input: string;
  /** The lock is requested queued, so a stopped run's next scheduled attempt,
   * which asks ifAvailable, cannot take it first. */
  afterStop: boolean;
  confirmed?: PendingSigningChange;
}): Promise<PartnerReinviteTakeEnd> {
  try {
    const result = await take(confirmed?.encoded ?? input, {
      lock: afterStop ? {} : { ifAvailable: true },
      ...(confirmed !== undefined && {
        confirmedSigningChange: {
          held: confirmed.held,
          stated: confirmed.stated,
        },
      }),
    });
    if (result.kind === "taken")
      return {
        view: {
          pending: undefined,
          notice: {
            kind: "taken",
            message: partnerReinviteTakenMessage(result),
          },
        },
        clearInput: true,
        changed: true,
        lockRefused: false,
      };
    if (result.kind === "signing-change")
      return {
        view: {
          pending: {
            encoded: result.encoded,
            held: result.held,
            stated: result.stated,
            storesPin: result.storesPin,
          },
          notice: undefined,
        },
        clearInput: true,
        changed: false,
        lockRefused: false,
      };
    return {
      view: { pending: undefined, notice: result },
      clearInput: result.kind === "new-exchange",
      changed: false,
      lockRefused: false,
    };
  } catch (error) {
    return {
      view: {
        pending: view.pending,
        notice: {
          kind: "failed",
          message: partnerReinviteFailedMessage(error),
        },
      },
      clearInput: false,
      changed: false,
      lockRefused: error instanceof ManagedExchangeLockUnavailableError,
    };
  }
}
