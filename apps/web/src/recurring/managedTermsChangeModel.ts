import { ManagedExchangeSecretChangedError } from "@psi/managed/managedExchangeStore";
import { ManagedTermsProposalNotStoredError } from "@psi/managed/managedTermsProposal";
import { matchingKeyTurnedOffNotice } from "@psi/matchingKeyModel";

import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";

/** The title over the question an attended run asks, and over the kept
 * proposal a scheduled run left. */
export const TERMS_CHANGE_QUESTION_TITLE =
  "Your partner's linkage terms changed";

/** The label of the control that takes the partner's changed terms on. */
export const ACCEPT_TERMS_CHANGE_LABEL = "Accept";

/** The label of the control that declines them. */
export const DECLINE_TERMS_CHANGE_LABEL = "Decline";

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
  "A scheduled run stopped because your partner's terms differ, as shown " +
  "below. Apply them and run again, or Decline; runs stop until your " +
  "partner returns to the agreed terms.";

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
 * complete: the change shown is not the stored one, a run or a fresh
 * invitation replaced the shared secret while it was applied, or the write
 * failed.
 */
export function termsProposalFailureText(error: unknown): string {
  if (error instanceof ManagedExchangeSecretChangedError)
    return (
      "This exchange ran, or a fresh invitation was made, while the change " +
      "was being applied, so the exchange was not changed. Reload the page " +
      "to see what is waiting."
    );
  if (error instanceof ManagedTermsProposalNotStoredError)
    return (
      "This change was already applied, declined, or replaced by a newer " +
      "one, and the exchange was not changed. Reload the page to see what " +
      "is waiting."
    );
  return (
    "The change could not be saved to this exchange, and the exchange was " +
    "not changed. Reload the page and try again, or re-invite your partner."
  );
}
