/**
 * The words for the values of a setting of the terms, shared by the controls
 * that choose one, the reviews that state one, and the summary of changed terms
 * (termsChangeSummary.ts).
 */

import type { Algorithm } from "@alcove/linkage-terms/algorithm";
import type { LinkageStrategy } from "@alcove/linkage-terms/linkageTermsSchema";

/** Who receives the matched results, `inviter` being the party the words are
 * shown to. */
export const RESULTS_DIRECTION_LABELS: Record<
  "both" | "inviter" | "partner",
  string
> = {
  both: "You and your partner",
  inviter: "Only you",
  partner: "Only your partner",
};

/** Each matching method's option label, shared by the choice, the
 * check-your-answers row and the messages that name the choice. */
export const MATCHING_METHOD_LABELS: Record<Algorithm, string> = {
  psi: "Reveal the matched identifiers (standard)",
  "psi-c": "Count only",
};

/** What the choice of a linkage strategy is called. */
export const LINKAGE_STRATEGY_LABEL = "How keys are tried";

/** What each strategy is called and does, as the option's own copy. Keyed by the
 * schema enum so a strategy added to the library leaves this incomplete at the
 * type level. */
export const LINKAGE_STRATEGY_OPTION_COPY: Record<
  LinkageStrategy,
  { label: string; description: string }
> = {
  cascade: {
    label: "One key at a time",
    description:
      "Keys run in order; a record matched by an earlier key is settled and " +
      "never re-exposed to later, broader keys.",
  },
  "single-pass": {
    label: "All keys at once",
    description: "All keys run over all records at once.",
  },
};

/** The matching method as the command line states it: the value a
 * configuration file states, after the method's name for a count. */
export const MATCHING_METHOD_WITH_VALUE: Record<Algorithm, string> = {
  psi: "psi",
  "psi-c": `${MATCHING_METHOD_LABELS["psi-c"]} (psi-c)`,
};

/** A strategy as the command line states it: its name, then the value a
 * configuration file states. */
export function linkageStrategyWithValue(strategy: LinkageStrategy): string {
  return `${LINKAGE_STRATEGY_OPTION_COPY[strategy].label} (${strategy})`;
}

/** What each value of a legal agreement is called where a party enters, reviews
 * or checks it. */
export const LEGAL_AGREEMENT_LABELS = {
  reference: "Agreement reference",
  purpose: "Stated purpose",
  expirationDate: "Agreement valid through",
} as const;

/** A party's own side of the duplicate setting. */
export const OWN_DUPLICATE_MATCHES = {
  allowed: "Several of your records can match one partner record",
  notAllowed: "No more than one of your records matches one partner record",
} as const;
