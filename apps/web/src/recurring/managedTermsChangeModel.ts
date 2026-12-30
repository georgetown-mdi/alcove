import {
  ManagedExchangeSecretChangedError,
  ManagedExchangeTermsNotShownError,
} from "@psi/managed/managedExchangeStore";
import { ManagedTermsDecisionRefusedError } from "@psi/managed/managedTermsDecision";
import { ManagedTermsProposalNotStoredError } from "@psi/managed/managedLocalStateShape";
import { TERMS_DIFFER } from "@alcove/failure-causes/termsDifference";
import { matchingKeyTurnedOffNotice } from "@psi/matchingKeyModel";

import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";

/** The title over the question an attended run asks, and over the kept
 * proposal a scheduled run left. */
export const TERMS_CHANGE_QUESTION_TITLE = TERMS_DIFFER;

/** The label of the control that takes the partner's terms on. */
export const ACCEPT_TERMS_CHANGE_LABEL = "Accept";

/** The label of the control that declines them. */
export const DECLINE_TERMS_CHANGE_LABEL = "Decline";

/** The label of the control that ends a run which cannot take the partner's
 * terms on. */
export const STOP_RUN_LABEL = "Stop this run";

/** The label of the control that applies a kept proposal. */
export const APPLY_TERMS_PROPOSAL_LABEL = "Apply to this exchange";

function withMatchingKeyTurnedOff(
  text: string,
  matchingKeyTurnedOff: MatchingKeyUnavailableReason | undefined,
): string {
  return matchingKeyTurnedOff === undefined
    ? text
    : `${text} ${matchingKeyTurnedOffNotice(matchingKeyTurnedOff, "will")}`;
}

/**
 * What the question an attended run asks says above the change: what
 * accepting does, which depends on whether this run can continue under the
 * new terms, and the matched-key column accepting turns off, if it does.
 */
export function termsChangeQuestionText(
  continuable: boolean,
  matchingKeyTurnedOff?: MatchingKeyUnavailableReason,
): string {
  return withMatchingKeyTurnedOff(
    continuable
      ? "Your partner's terms differ, as shown below. Accept to save them " +
          "and continue this run, or Decline to stop it and keep the " +
          "exchange as it is."
      : "Your partner's terms differ, as shown below. This run stops either " +
          "way: Accept to save them for the next run, or Decline to keep " +
          "the exchange as it is.",
    matchingKeyTurnedOff,
  );
}

const TERMS_PROPOSAL_TEXT =
  "A run stopped because your partner's terms differ, as shown " +
  "below. Apply them and run again, or Decline and send your partner a terms " +
  "update with yours. Runs stop until one of you applies the other's.";

/**
 * What the kept proposal's panel says above the change, naming the
 * matched-key column applying it turns off, if it does.
 */
export function termsProposalText(
  matchingKeyTurnedOff?: MatchingKeyUnavailableReason,
): string {
  return withMatchingKeyTurnedOff(TERMS_PROPOSAL_TEXT, matchingKeyTurnedOff);
}

/**
 * What the panel says when applying or declining a kept proposal did not
 * complete: the input file or the exchange changed since the change was shown,
 * the change shown is not the stored one, a run or a fresh invitation replaced
 * the shared secret while it was applied, or the write failed.
 */
export function termsProposalFailureText(error: unknown): string {
  if (error instanceof ManagedTermsDecisionRefusedError)
    return error.refusal === "input-changed"
      ? "Your input file could not be read again, or its columns or date " +
          "format changed while you reviewed these terms, so the exchange " +
          "was not changed. Check the terms and your columns, then apply " +
          "them again."
      : "Your input file does not cover these terms, so the exchange was " +
          "not changed. Choose a column for each field above, then apply " +
          "them again.";
  if (error instanceof ManagedExchangeTermsNotShownError)
    return (
      "This exchange changed after these terms were shown, so nothing was " +
      "saved. Reload the page to see the change as it now stands."
    );
  if (error instanceof ManagedExchangeSecretChangedError)
    return (
      "This exchange ran, or a fresh invitation was made, while their terms " +
      "were being applied, so the exchange was not changed. Reload the page " +
      "to see what is waiting."
    );
  if (error instanceof ManagedTermsProposalNotStoredError)
    return (
      "These terms were already applied, declined, or replaced by newer " +
      "ones, and the exchange was not changed. Reload the page to see what " +
      "is waiting."
    );
  return (
    "Their terms could not be saved to this exchange, and the exchange was " +
    "not changed. Reload the page and try again, or re-invite your partner."
  );
}
