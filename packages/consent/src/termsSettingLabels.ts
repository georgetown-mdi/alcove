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
  "psi-c": "Reveal only the count (psi-c)",
};

/** What each strategy does, as the option's own description. Keyed by the schema
 * enum so a strategy added to the library leaves this incomplete at the type
 * level. */
export const LINKAGE_STRATEGY_OPTION_COPY: Record<
  LinkageStrategy,
  { label: string; description: string }
> = {
  cascade: {
    label: "Cascade",
    description:
      "Keys run in order; a record matched by an earlier key is settled and " +
      "never re-exposed to later, broader keys.",
  },
  "single-pass": {
    label: "Single-pass",
    description: "All keys run over all records at once.",
  },
};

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
