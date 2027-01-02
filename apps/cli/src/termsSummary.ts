/**
 * The summary of a partner's changed terms the command line prints, and
 * carries in its JSON: the shared sentences (`termsChangeSummary`) over this
 * party's configuration and the terms it is asked to write into it.
 */

import {
  TERMS_SUMMARY_PART_MAX_LENGTH,
  TERMS_SUMMARY_PARTS,
  termsSummarySentenceLength,
} from "@alcove/cli-contract";
import type { TermsSummaryOutput } from "@alcove/cli-contract";
import {
  columnSending,
  PART_NOT_SHOWN,
  termsChangeSummary,
  termsChangeSummaryWithin,
} from "@alcove/consent/termsChangeSummary";
import type {
  TermsChangeSummary,
  TermsToCompare,
  ToldDifferences,
} from "@alcove/consent/termsChangeSummary";
import { termsChangeRows } from "@alcove/consent/termsChangeRows";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import {
  disclosedColumnNames,
  payloadSendStatedFromMetadata,
} from "@alcove/linkage-terms/metadata";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";

import type { AcceptedInvitationTerms } from "./acceptedTermsRecords";
import {
  cleaningChangeSentences,
  configuredCleaningChange,
} from "./configuredCleaning";
import type { ConsentSurfaceSink } from "./invitationDisplay";

/** The parts of a configuration a terms change is compared with. */
export type ConfiguredTerms = Pick<
  ExchangeSpec,
  "linkageTerms" | "metadata" | "standardization" | "expectedPartnerDeduplicate"
>;

/** The columns a run under `terms` sends. A configuration with no `metadata`
 * sends none: what a run infers from the input file is matched on only. */
const sentUnder = (
  terms: LinkageTerms,
  { metadata }: ConfiguredTerms,
): string[] =>
  metadata !== undefined && payloadSendStatedFromMetadata(terms)
    ? disclosedColumnNames(metadata)
    : [];

/** What a terms change changes in a configuration. */
export interface ConfiguredTermsSummary {
  /** The sentences as the terminal shows them, no part held to the JSON's
   * bound: `told` in place of what taking the terms on would change, where it
   * was given. */
  shown: TermsChangeSummary;
  /** The sentences as the JSON holds them, each part within its bound. */
  output: TermsSummaryOutput;
}

const partLength = (sentences: ReadonlyArray<string>): number =>
  sentences.reduce((sum, one) => sum + termsSummarySentenceLength(one), 0);

const partFits = (sentences: ReadonlyArray<string>): boolean =>
  partLength(sentences) <= TERMS_SUMMARY_PART_MAX_LENGTH;

/** What writing `accepted`, the partner's terms, into `configured` changes, the
 * entries of its own cleaning first among what changes in what is matched on.
 * `told` is given where nothing is asked of the operator, and shortens what the
 * terminal shows alone: a front end asks over the JSON. */
export function configuredTermsSummary(
  configured: ConfiguredTerms,
  accepted: Pick<
    AcceptedInvitationTerms,
    "linkageTerms" | "expectedPartnerDeduplicate"
  >,
  told?: ToldDifferences,
): ConfiguredTermsSummary {
  const before = configured.linkageTerms;
  const after = accepted.linkageTerms;
  const terms: TermsToCompare = {
    before,
    after,
    partnerDeduplicate: {
      before: configured.expectedPartnerDeduplicate,
      after: accepted.expectedPartnerDeduplicate,
    },
    sending: columnSending(
      sentUnder(before, configured),
      sentUnder(after, configured),
    ),
    partnerChoice: "names-and-values",
  };
  const { whole, short } = termsChangeSummaryWithin(terms, partFits);
  const cleaning = cleaningChangeSentences(
    configuredCleaningChange(configured, before, after),
  );
  const withCleaning = (summary: TermsChangeSummary): TermsChangeSummary => ({
    ...summary,
    changed: [...cleaning, ...summary.changed],
  });
  return {
    shown: withCleaning(
      told === undefined ? whole : termsChangeSummary({ ...terms, told }),
    ),
    output: termsSummaryOutput(withCleaning(short)),
  };
}

/** Show `heading`, then `summary` in the rows every front end shows.
 * `onlyChanged` leaves out the parts that stay the same, where the operator is
 * asked nothing. */
export function displayTermsSummary(
  emit: ConsentSurfaceSink,
  heading: string,
  summary: TermsChangeSummary,
  onlyChanged = false,
): void {
  emit(heading);
  for (const { label, values, muted } of termsChangeRows(
    summary,
    onlyChanged ? "left-out" : "in-place",
  )) {
    if (values === undefined) {
      emit(`  ${label}: ${muted}`);
      continue;
    }
    emit(`  ${label}:`);
    for (const sentence of values) emit(`    ${sentence}`);
  }
}

/**
 * `sentences` and then `ending` within {@link TERMS_SUMMARY_PART_MAX_LENGTH}:
 * where they take more, the sentences that do not fit are left out and the
 * ones kept are followed by `notShown`, which says so.
 */
export function withinPartBound(
  sentences: ReadonlyArray<Displayable>,
  notShown: Displayable,
  ending: ReadonlyArray<Displayable> = [],
): Displayable[] {
  const all = [...sentences, ...ending];
  if (partFits(all)) return all;
  const last = [notShown, ...ending];
  let left = TERMS_SUMMARY_PART_MAX_LENGTH - partLength(last);
  const kept = sentences.filter((sentence) => {
    const length = termsSummarySentenceLength(sentence);
    if (length > left) return false;
    left -= length;
    return true;
  });
  return [...kept, ...last];
}

/** `summary` as the command line's JSON carries it, each part by
 * {@link withinPartBound}. */
export function termsSummaryOutput(
  summary: TermsChangeSummary,
): TermsSummaryOutput {
  return Object.fromEntries(
    TERMS_SUMMARY_PARTS.map((part) => [
      part,
      withinPartBound(summary[part], PART_NOT_SHOWN),
    ]),
  ) as TermsSummaryOutput;
}
