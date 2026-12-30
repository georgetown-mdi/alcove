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
 * proposal a run left. */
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

const PARTNER_TERMS_DIFFER_TEXT =
  "Your partner's terms differ, as shown below.";

/** What each review of a partner's terms says above the change: `said` in every
 * state, and `answer` only beside the control it names. */
const TERMS_LEADS = {
  run: {
    said: PARTNER_TERMS_DIFFER_TEXT,
    answer:
      "Accept to save them and continue this run, or Decline to stop it and " +
      "keep the exchange as it is.",
  },
  "run-stops": {
    said: PARTNER_TERMS_DIFFER_TEXT,
    answer:
      "This run stops either way: Accept to save them for the next run, or " +
      "Decline to keep the exchange as it is.",
  },
  kept: {
    said: "A run stopped because your partner's terms differ, as shown below.",
    answer:
      "Apply them and run again, or Decline and send your partner a terms " +
      "update with yours. Runs stop until one of you applies the other's.",
  },
  update: {
    said: PARTNER_TERMS_DIFFER_TEXT,
    answer:
      "Accept to use them from your next run, or Decline to keep the " +
      "exchange as it is.",
  },
  "update-unchanged": {
    said:
      "Your partner's terms in this update match the ones this exchange " +
      "holds.",
    answer:
      "Accept to save them to this exchange anyway, or Decline to leave it " +
      "as it is.",
  },
} as const;

/**
 * What a review says above the change. `offered` is the value that decides
 * whether the control taking the terms on is shown: without it the lead only
 * says what the partner did. With it, the lead also says what each answer does
 * and names the matched-key column taking the terms on turns off, if it does.
 */
export function termsLead(
  route: keyof typeof TERMS_LEADS,
  offered: boolean,
  matchingKeyTurnedOff?: MatchingKeyUnavailableReason,
): string {
  const { said, answer } = TERMS_LEADS[route];
  if (!offered) return said;
  return matchingKeyTurnedOff === undefined
    ? `${said} ${answer}`
    : `${said} ${answer} ${matchingKeyTurnedOffNotice(matchingKeyTurnedOff, "will")}`;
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
          "was not changed. Check the file. This page says above whether " +
          "your columns cover the new terms."
      : "Your input file does not cover these terms, so the exchange was " +
          "not changed. Reload the page to see which column is missing.";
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
