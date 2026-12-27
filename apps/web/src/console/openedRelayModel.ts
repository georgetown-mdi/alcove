/**
 * The relays an opened webrtc configuration names of its own, as the review
 * step shows and edits them. No React.
 */

import {
  normalizeAllowedRelay,
  turnUrlIsAllowed,
  webSocketRelayUrlIsAllowed,
} from "@alcove/connection-settings/connection";

import {
  ownRelayDraft,
  ownRelayFromDraft,
  relayProblemsOf,
} from "./signalingServerModel";

import type {
  DisclosedOwnRelay,
  DisclosedTurnEntry,
} from "@alcove/console-job-api/disclosedConfiguration";
import type {
  JobOpenedRelayEdit,
  JobOwnRelay,
} from "@alcove/console-job-api/signalingServer";
import type { OwnRelayDraft, OwnRelayProblems } from "./signalingServerModel";
import type { OtherSettingValue } from "@alcove/console-job-api/otherSettings";

/** The relay line where the file names no relay of this party's own. */
export const OPENED_NO_OWN_RELAY =
  "Your own relay: none. If a network blocks a direct connection, the " +
  "exchange can connect only through a relay your partner's computer uses " +
  "or their invitation named.";

/** The relay line where the file's only relays of this party's own have an
 * account. */
export const OPENED_NO_RELAY_WITHOUT_ACCOUNT =
  "No other relay of your own is set.";

/** What the review step says of a relay the file holds an account for. */
export const RELAY_ACCOUNT_KEPT =
  "alcove.yaml holds an account for it. To change the account, edit " +
  "connection.turn in alcove.yaml, then open the configuration again.";

/** What it says of one the operator removed, before the save. */
export const RELAY_ACCOUNT_REMOVED =
  "It is removed, with its account, when your changes are saved.";

/** What the review step says beside the relay check while a relay change is
 * not in the file the check reads. */
export const RELAY_CHECK_READS_SAVED_FILE =
  "The relay check reads alcove.yaml as last saved, without your relay " +
  "changes above.";

/** The operator's edit of the relays: the fields as typed, and the entries
 * with an account to remove, by their place among those. */
export interface OpenedRelayEdit {
  draft: OwnRelayDraft;
  removedAccounts: ReadonlyArray<number>;
}

/** What an edit comes to: the change a save writes, or each field's
 * problems. */
export type OpenedRelayChange =
  | { ok: true; change: JobOpenedRelayEdit }
  | { ok: false; problems: OwnRelayProblems };

function urlOnly(file: DisclosedOwnRelay | undefined): Array<string> {
  return (file?.turn ?? []).flatMap((entry) =>
    "url" in entry && entry.account !== true ? [entry.url] : [],
  );
}

/** The entries of `file` with an account, in its order. */
export function relayAccounts(
  file: DisclosedOwnRelay | undefined,
): Array<DisclosedTurnEntry> {
  return (file?.turn ?? []).filter((entry) => entry.account === true);
}

/** The relay fields as `file` fills them in. */
export function openedRelayDraft(
  file: DisclosedOwnRelay | undefined,
): OwnRelayDraft {
  return ownRelayDraft({ ...file, turn: urlOnly(file) });
}

/** Whether `edit` leaves the fields and the accounts as `file` has them. */
export function isUneditedRelay(
  file: DisclosedOwnRelay | undefined,
  { draft, removedAccounts }: OpenedRelayEdit,
): boolean {
  const filled = openedRelayDraft(file);
  return (
    removedAccounts.length === 0 &&
    draft.turn === filled.turn &&
    draft.websocket === filled.websocket &&
    draft.registrarUrl === filled.registrarUrl &&
    draft.exchangeId === filled.exchangeId
  );
}

/** What `edit` changes of `file`, each part left out where it is as the file
 * has it. */
export function openedRelayChange(
  file: DisclosedOwnRelay | undefined,
  edit: OpenedRelayEdit,
): OpenedRelayChange {
  const read = ownRelayFromDraft(edit.draft);
  if (!read.ok) return { ok: false, problems: relayProblemsOf(read) };
  const {
    turn = [],
    websocket,
    relayRegistrar,
  }: JobOwnRelay = read.ownRelay ?? {};
  const stated = urlOnly(file);
  const turnChanged =
    edit.removedAccounts.length > 0 ||
    turn.length !== stated.length ||
    turn.some((url, index) => url !== stated[index]);
  const registrar = file?.relayRegistrar;
  return {
    ok: true,
    change: {
      ...(turnChanged
        ? { turn: { urls: turn, removedAccounts: [...edit.removedAccounts] } }
        : {}),
      ...(websocket !== file?.websocket
        ? { websocket: websocket ?? null }
        : {}),
      ...(relayRegistrar?.url !== registrar?.url ||
      relayRegistrar?.exchangeId !== registrar?.exchangeId
        ? { relayRegistrar: relayRegistrar ?? null }
        : {}),
    },
  };
}

/** `held`, an edit changed while the save of `sent` ran, over the file that
 * save wrote. */
export function relayEditAfterSave(
  held: OpenedRelayEdit,
  sent: OpenedRelayEdit,
): OpenedRelayEdit {
  return {
    draft: held.draft,
    removedAccounts: held.removedAccounts
      .filter((place) => !sent.removedAccounts.includes(place))
      .map(
        (place) =>
          place - sent.removedAccounts.filter((gone) => gone < place).length,
      ),
  };
}

/** The allowed relays the file has once an unsaved `edited` value is written,
 * where there is one; undefined where it then states none. */
export function allowedRelaysToBe(
  file: ReadonlyArray<string> | undefined,
  edited: OtherSettingValue | undefined,
): ReadonlyArray<string> | undefined {
  if (edited === undefined) return file;
  return Array.isArray(edited)
    ? edited.map((entry) => normalizeAllowedRelay(entry) ?? entry)
    : undefined;
}

/** The urls of `relay` and `accounts` that `allowedRelays` leaves out. */
export function relaysLeftOut(
  relay: JobOwnRelay | undefined,
  accounts: ReadonlyArray<DisclosedTurnEntry>,
  allowedRelays: ReadonlyArray<string> | undefined,
): Array<string> {
  const turn = [
    ...accounts.flatMap((entry) => ("url" in entry ? [entry.url] : [])),
    ...(relay?.turn ?? []),
  ].filter((url) => !turnUrlIsAllowed(url, allowedRelays));
  return relay?.websocket !== undefined &&
    !webSocketRelayUrlIsAllowed(relay.websocket, allowedRelays)
    ? [...turn, relay.websocket]
    : turn;
}
