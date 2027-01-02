import { COUNT_ONLY_DECLARED_STRATEGY_STATEMENT } from "@alcove/consent/consentFacts";
import { runsSinglePassLink } from "@alcove/linkage-terms/linkageTermsPolicy";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

/**
 * The note shown when `single-pass` is selected (on the authoring side) or
 * included in an invitation (on the accepting consent prompt): single-pass is a
 * consented disclosure tradeoff, not a free speed-up. It discloses the sender's
 * full per-key value structure to the receiver -- the receiver observes matches
 * on less precise keys the cascade would have filtered out -- in exchange for a
 * round-trip count constant in the number of keys. The matched result is
 * identical either way. Shared by `invite` (selection time) and `accept`
 * (consent prompt) so the operator and the partner read the same framing, and
 * points at the operator-facing reference, not the internal design note.
 */
export function singlePassDisclosureNotice(): string {
  return (
    "Trying all keys at once means one of you sends the other everything it " +
    "prepared for every linkage key at once, so that party also sees matches " +
    "on the weaker keys, not only the strongest. Which of you sends is " +
    "decided when the exchange runs, so it may be you. The matched result is " +
    "the same either way; what differs is how much your partner can observe " +
    "while it runs - a consented disclosure tradeoff for a round-trip count " +
    "that stays constant as keys are added, not a free speed-up. See " +
    "https://github.com/georgetown-mdi/alcove/blob/main/docs/" +
    "EXCHANGE_REFERENCE.md (linkage_terms.linkage_strategy)."
  );
}

/**
 * The note a consent surface prints under the linkage strategy: the
 * single-pass disclosure note for a run that is single-pass in fact
 * (`runsSinglePassLink`), `COUNT_ONLY_DECLARED_STRATEGY_STATEMENT` for
 * count-only terms declaring single-pass, which run the cascade's rounds, and
 * none for cascade.
 */
export function linkageStrategyNote(
  terms: Pick<LinkageTerms, "algorithm" | "linkageStrategy">,
): string | undefined {
  if (runsSinglePassLink(terms)) return singlePassDisclosureNotice();
  return terms.linkageStrategy === "single-pass"
    ? COUNT_ONLY_DECLARED_STRATEGY_STATEMENT
    : undefined;
}
