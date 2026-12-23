/**
 * The partner terms change a run ended on without taking it on, recorded on
 * the error it ended with so the event stream can state it
 * (`buildErrorEvent`, `./eventStream`).
 */

import { causeChainSome } from "@alcove/errors/errors";
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import { TermsChangeRefusedError } from "@alcove/core/protocolSetup";
import type { TermsDelta } from "@alcove/core/linkageTermsNegotiation";

/**
 * How the partner's terms differ, and whether the run wrote them beside the
 * configuration as a proposal `alcove terms apply` reads.
 */
export interface TermsChangeNotTaken {
  delta: TermsDelta;
  proposalWritten: boolean;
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
 * The terms change `error` ended its run on, read off the first link of its
 * cause chain that states one: a refusal {@link recordTermsChangeNotTaken}
 * marked, or core's `TermsChangeRefusedError`, which wrote no proposal.
 * Undefined for any other failure.
 */
export function termsChangeNotTakenOf(
  error: unknown,
): TermsChangeNotTaken | undefined {
  let found: TermsChangeNotTaken | undefined;
  causeChainSome(error, (link) => {
    found =
      annotationOf(link, TERMS_CHANGE_NOT_TAKEN, { ownOnly: true }) ??
      (link instanceof TermsChangeRefusedError
        ? { delta: link.delta, proposalWritten: false }
        : undefined);
    return found !== undefined;
  });
  return found;
}
