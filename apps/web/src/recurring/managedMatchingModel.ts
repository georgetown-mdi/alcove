/**
 * What the section that changes what a saved exchange matches on says: what a
 * change does on both sides, why it cannot be saved, and how a save ended.
 */

import { UsageError } from "@alcove/errors/errors";
import { canonicalString } from "@alcove/document-schema/canonical";
import { inDisplayQuotes } from "@alcove/consent/invitationSummary";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  ManagedExchangeSecretChangedError,
  ManagedExchangeTermsNotShownError,
} from "@psi/managed/managedExchangeStore";
import {
  managedKeysShown,
  managedTypesInPlay,
} from "@psi/managed/managedMatchingEdit";
import { MAKE_TERMS_UPDATE_LABEL } from "@psi/termsUpdateLabels";
import { ManagedTermsDecisionRefusedError } from "@psi/managed/managedTermsDecision";
import { SEMANTIC_TYPE_LABELS } from "@psi/metadataEditing";
import { directionForOutput } from "@psi/authoring/advancedInviteTypes";
import { matchingKeyTurnedOffBy } from "@psi/managed/managedRecordTerms";
import { matchingKeyTurnedOffNotice } from "@psi/matchingKeyModel";

import {
  TURN_OFF_KEYS,
  missingColumnsText,
  termsNoColumnNotes,
} from "./managedTermsReviewModel";

import type {
  ManagedTermsDecision,
  ManagedTermsWeighed,
} from "@psi/managed/managedTermsDecision";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { InviterEditor } from "@psi/inviterEditor";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedMatchingEdit } from "@psi/managed/managedMatchingEdit";

export const CHANGE_MATCHING_TITLE = "Change what you match on";

export const CHANGE_MATCHING_TEXT =
  "Change the columns and linkage keys this exchange matches on.";

/** The action that opens the section. */
export const CHANGE_MATCHING_LABEL = "Change columns and keys";

/** Why the input file is asked for. */
export const CHANGE_MATCHING_INPUT_TEXT =
  "Choose the input file you use for this exchange, so this page can check " +
  "your columns. It is read in your browser and not saved.";

/** The choice of a built-in thing not matched on yet, and the button that adds
 * the linkage keys using it. */
export const ADD_MATCH_LABEL = "Match on something else";
export const CHOOSE_MATCH_LABEL = "Choose what to add";
export const ADD_MATCH_ACTION_LABEL = "Add";

/** What the choice leaves out: `narrowed` where the built-in rule choice keeps
 * some of it back. */
export const addMatchText = (narrowed: boolean): string =>
  "Adds the built-in linkage keys that use it. For anything not listed, such " +
  "as a common ID, write a key with expert authoring under Matching keys." +
  (narrowed ? " Broader matching there lists more." : "");

/** What a screen reader hears once `type` was added with `count` keys. */
export const matchAddedAnnouncement = (
  type: keyof typeof SEMANTIC_TYPE_LABELS,
  count: number,
): string =>
  `Added ${SEMANTIC_TYPE_LABELS[type]}, with ${String(count)} linkage ` +
  `${count === 1 ? "key" : "keys"}. Check its column in the list above.`;

export const MATCHING_KEYS_LABEL = "Matching keys";

/** How many of the keys listed are on, beside the folded keys. */
export function keysOnText(edit: ManagedMatchingEdit): string {
  const shown = managedKeysShown(edit);
  const on = shown.filter(({ enabled }) => enabled).length;
  return `${String(on)} of ${String(shown.length)} on`;
}

/** What the confirm before the built-in keys replace the ones written states. */
export const USE_BUILT_IN_KEYS_STATEMENT =
  "Replace your keys with the built-in ones? Until you save, Discard changes " +
  "brings your keys back.";

export const WHAT_YOU_CHANGED_LABEL = "What you changed";

export const SAVE_MATCHING_LABEL = "Save changes";
export const DISCARD_MATCHING_LABEL = "Discard changes";
export const CLOSE_MATCHING_LABEL = "Close";

/** What a change is to: this party's reading of its own columns, its duplicate
 * matching, or other terms both parties hold. */
export type MatchingChange = "own-side" | "duplicates" | "terms";

export function matchingChange({
  before,
  exchangeFile,
}: Pick<ManagedTermsDecision, "before" | "exchangeFile">): MatchingChange {
  const { deduplicate } = before.linkageTerms;
  const same = (terms: LinkageTerms) =>
    canonicalString(terms) === canonicalString(before.linkageTerms);
  if (same(exchangeFile.linkageTerms)) return "own-side";
  return same({ ...exchangeFile.linkageTerms, deduplicate })
    ? "duplicates"
    : "terms";
}

/** What happens after a save, before the person makes one. */
export const MATCHING_NEXT_TEXT: Record<MatchingChange, string> = {
  "own-side":
    "This changes only how your own columns are read. Your partner has " +
    "nothing to accept.",
  duplicates:
    "After you save, make a terms update and send it to your partner. Until " +
    "they accept it, a run either goes ahead under your new setting or stops " +
    "before any linkage key or column is sent.",
  terms:
    "After you save, make a terms update and send it to your partner. Until " +
    "they accept it, a run between you stops before any linkage key or " +
    "column is sent.",
};

const SEND_UPDATE = `Saved. Choose "${MAKE_TERMS_UPDATE_LABEL}" below and send the update to your partner.`;

/** What the page says once a change is saved. */
export const MATCHING_SAVED_TEXT: Record<MatchingChange, string> = {
  "own-side": "Saved. Your next run reads your columns this way.",
  duplicates: SEND_UPDATE,
  terms:
    `${SEND_UPDATE} Until they accept it, a run may ask you to accept their ` +
    "terms. Those are the old ones, so decline them.",
};

/** What is said where the stored exchange changed while the section was open,
 * by whether the person changed anything in it. */
export const matchingNewerText = (edited: boolean): string =>
  "This exchange changed after you opened this section. " +
  (edited
    ? "Your changes are made to it as it is now."
    : "It is shown as it is now.");

/** What precedes the parts of the newer change a save would undo. */
export const MATCHING_UNDOES_LABEL = "Saving would undo or replace this part:";

const NOTHING_SAVED = "Nothing was saved, and your changes are still here.";

/** Why a save was refused or failed, and what to do. */
export function matchingNotSavedText(error: unknown): string {
  if (error instanceof ManagedTermsDecisionRefusedError)
    return (
      "Your input file could not be read again, or its columns or date " +
      `format changed. ${NOTHING_SAVED} Check your columns, then save again.`
    );
  if (
    error instanceof ManagedExchangeTermsNotShownError ||
    error instanceof ManagedExchangeSecretChangedError
  )
    return (
      `This exchange changed while you were editing. ${NOTHING_SAVED} Check ` +
      `"${WHAT_YOU_CHANGED_LABEL}", then save again.`
    );
  return `The save failed. ${NOTHING_SAVED} Try again.`;
}

/** Whether several of this party's records may match one partner record: it
 * receives matched results. */
export const severalCanMatchOne = ({
  algorithm,
  output,
}: Pick<LinkageTerms, "algorithm" | "output">): boolean =>
  algorithm !== "psi-c" && output.expectsOutput;

const UNDO_CHANGES = `Undo your last change, or choose "${DISCARD_MATCHING_LABEL}".`;

/** Why a change cannot be saved, and what to do, or `undefined` where it can or
 * the input file is not read yet. */
export function matchingNotAcceptableText(
  { decision, error }: ManagedTermsWeighed,
  edit: ManagedMatchingEdit,
): string | undefined {
  const shown = managedKeysShown(edit);
  if (!shown.some(({ enabled }) => enabled))
    return `Turn on at least one linkage key under ${MATCHING_KEYS_LABEL}.`;
  const names = shown
    .filter(({ enabled }) => enabled)
    .map(({ key }) => key.name);
  const repeated = names.find((name, at) => names.indexOf(name) !== at);
  if (repeated !== undefined && repeated !== "")
    return (
      `Two linkage keys are called ` +
      `${inDisplayQuotes(sanitizeForDisplay(repeated))}. Turn on expert ` +
      "authoring and give each its own name, or turn one off."
    );
  if (decision === undefined)
    return error instanceof UsageError
      ? "A run under these terms would stop before it sent anything. The " +
          `rule they break: ${sanitizeErrorForDisplay(error)} ${UNDO_CHANGES}`
      : "A linkage key is not complete. Turn on expert authoring and check " +
          "each key's name, fields, and steps, or turn that key off.";
  if (decision.acceptable || decision.inputNeeded || decision.datesUnread)
    return undefined;
  return decision.missing.length > 0 || decision.missingSent.length > 0
    ? missingColumnsText(decision, TURN_OFF_KEYS)
    : "A linkage key has a rule that drops every record, so a run cannot " +
        "start. Turn that key off, or change it in expert authoring.";
}

/** What saving `decision` does beside the change itself, and then what
 * happens. */
export function matchingNotes(
  decision: ManagedTermsDecision,
  choosable: boolean,
): Array<string> {
  const turnedOff = matchingKeyTurnedOffBy(
    decision.before,
    decision.exchangeFile,
  );
  return [
    ...termsNoColumnNotes(decision, choosable),
    ...(turnedOff === undefined
      ? []
      : [matchingKeyTurnedOffNotice(turnedOff, "will")]),
    MATCHING_NEXT_TEXT[matchingChange(decision)],
  ];
}

/**
 * The keys of `edit` as the invitation's keys editor takes a session: over one
 * column for each type matched on, which decides the built-in rules it offers.
 * Only keys, strategy and duplicate matching are read back from it.
 */
export function matchingKeysSession(
  edit: ManagedMatchingEdit,
  { linkageTerms }: Pick<ExchangeSpec, "linkageTerms">,
): InviterEditor {
  const metadata = [...managedTypesInPlay(edit, linkageTerms)].map((type) => ({
    name: type,
    type,
    role: "linkage" as const,
    isPayload: false,
  }));
  return {
    draft: {
      identity: linkageTerms.identity ?? "",
      lifetimeSeconds: 0,
      outputDirection: directionForOutput(linkageTerms.output),
      algorithm: linkageTerms.algorithm,
      deduplicate: edit.deduplicate,
      linkageStrategy: edit.linkageStrategy,
      metadata,
      standardization: [],
      keys: managedKeysShown(edit),
      ...(edit.floor !== undefined && {
        precisionFloorSelection: { floor: edit.floor },
      }),
    },
    seed: {
      terms: linkageTerms,
      metadata,
      columns: metadata.map(({ name }) => name),
    },
    ...(edit.floor === undefined && { keysAuthored: true }),
  };
}
