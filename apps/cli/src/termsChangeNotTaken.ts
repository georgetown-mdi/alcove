/**
 * The difference in linkage terms a run ended on, recorded on the error it
 * ended with so the event stream can state it (`buildErrorEvent`,
 * `./eventStream`).
 */

import { causeChainSome } from "@alcove/errors/errors";
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import {
  partnerRefusedTermsDelta,
  TermsChangeRefusedError,
} from "@alcove/exchange/protocolSetup";
import type { TermsChangeSummary } from "@alcove/consent/termsChangeSummary";
import type { TermsDelta } from "@alcove/exchange/linkageTermsNegotiation";

/**
 * How the partner's terms differ, and whether the run wrote them beside the
 * configuration as a proposal `alcove terms apply` reads.
 */
export interface TermsChangeNotTaken {
  delta: TermsDelta;
  proposalWritten: boolean;
  /** The change in sentences, where the run showed it in them. */
  summary?: TermsChangeSummary;
}

const TERMS_CHANGE_NOT_TAKEN = annotationKey<TermsChangeNotTaken>(
  "terms change not taken",
);

/** Record on `error` the terms change its run ended on without taking it on. */
export function recordTermsChangeNotTaken(
  error: object,
  notTaken: TermsChangeNotTaken,
): void {
  annotate(error, TERMS_CHANGE_NOT_TAKEN, notTaken);
}

/**
 * The terms difference `error` ended its run on, read off the first link of its
 * cause chain that states one: a refusal {@link recordTermsChangeNotTaken}
 * marked, @alcove/exchange's `TermsChangeRefusedError`, or the partner's refusal of this
 * party's terms (@alcove/exchange's `partnerRefusedTermsDelta`); neither of the last two
 * wrote a proposal. Undefined for any other failure.
 */
export function termsChangeNotTakenOf(
  error: unknown,
): TermsChangeNotTaken | undefined {
  let found: TermsChangeNotTaken | undefined;
  causeChainSome(error, (link) => {
    found = annotationOf(link, TERMS_CHANGE_NOT_TAKEN, { ownOnly: true });
    if (found === undefined) {
      const delta =
        link instanceof TermsChangeRefusedError
          ? link.delta
          : partnerRefusedTermsDelta(link);
      if (delta !== undefined) found = { delta, proposalWritten: false };
    }
    return found !== undefined;
  });
  return found;
}
