/**
 * The summary of a partner's changed terms the command line prints, and
 * carries in its JSON: the shared sentences (`termsChangeSummary`) over this
 * party's configuration and the terms `alcove terms apply` would write into it.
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
} from "@alcove/consent/termsChangeSummary";
import type { TermsChangeSummary } from "@alcove/consent/termsChangeSummary";
import { termsChangeRows } from "@alcove/consent/termsChangeRows";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import {
  disclosedColumnNames,
  payloadSendStatedFromMetadata,
} from "@alcove/linkage-terms/metadata";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import type { AcceptedInvitationTerms } from "./acceptedTermsRecords";
import type { ConsentSurfaceSink } from "./invitationDisplay";

/** The parts of a configuration a terms change is compared with. */
export type ConfiguredTerms = Pick<
  ExchangeSpec,
  "linkageTerms" | "metadata" | "expectedPartnerDeduplicate"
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

/** What writing `accepted` into `configured` changes. */
export function configuredTermsSummary(
  configured: ConfiguredTerms,
  accepted: Pick<
    AcceptedInvitationTerms,
    "linkageTerms" | "expectedPartnerDeduplicate"
  >,
): TermsChangeSummary {
  const before = configured.linkageTerms;
  const after = accepted.linkageTerms;
  return termsChangeSummary({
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
  });
}

/** Show `heading`, then `summary` in the rows every front end shows. */
export function displayTermsSummary(
  emit: ConsentSurfaceSink,
  heading: string,
  summary: TermsChangeSummary,
): void {
  emit(heading);
  for (const { label, values, muted } of termsChangeRows(summary)) {
    if (values === undefined) {
      emit(`  ${label}: ${muted}`);
      continue;
    }
    emit(`  ${label}:`);
    for (const sentence of values) emit(`    ${sentence}`);
  }
}

/**
 * `summary` as the command line's JSON carries it. Where a part's sentences
 * take more than {@link TERMS_SUMMARY_PART_MAX_LENGTH}, the ones that do not
 * fit are left out and the part ends by saying so.
 */
export function termsSummaryOutput(
  summary: TermsChangeSummary,
): TermsSummaryOutput {
  const fitted = (sentences: TermsSummaryOutput["added"]) => {
    const lengthOf = (kept: TermsSummaryOutput["added"]) =>
      kept.reduce((sum, one) => sum + termsSummarySentenceLength(one), 0);
    if (lengthOf(sentences) <= TERMS_SUMMARY_PART_MAX_LENGTH) return sentences;
    let left =
      TERMS_SUMMARY_PART_MAX_LENGTH -
      termsSummarySentenceLength(PART_NOT_SHOWN);
    const kept = sentences.filter((sentence) => {
      const length = termsSummarySentenceLength(sentence);
      if (length > left) return false;
      left -= length;
      return true;
    });
    return [...kept, PART_NOT_SHOWN];
  };
  return Object.fromEntries(
    TERMS_SUMMARY_PARTS.map((part) => [part, fitted(summary[part])]),
  ) as TermsSummaryOutput;
}
