import { displayText } from "@alcove/untrusted-text/sanitizeForDisplay";

import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { ExchangeRecord } from "./exchangeRecord.ts";

// What an exchange record states of the run that wrote it, for every place that
// shows a record. Neither fact is an input to a verdict
// (docs/spec/EXCHANGE_RECORD.md, "When a record is owed").

/** The facts of its run a reader of a record has to be told. */
export interface RecordedRunFacts {
  /** The run ended before it finished, during or after sending its party's
   * data, so it wrote no result file. */
  endedEarly?: true;
  /** The run found that the partner's certificate was not the pinned one. */
  partnerCertificateNotPinned?: true;
}

/** The {@link RecordedRunFacts} `record` states, each left out where it does
 * not hold. */
export function recordedRunFacts(
  record: Pick<ExchangeRecord, "outcome" | "certificateMismatchObserved">,
): RecordedRunFacts {
  return {
    ...(record.outcome === "receipt-swap-terminated"
      ? { endedEarly: true }
      : {}),
    ...(record.certificateMismatchObserved
      ? { partnerCertificateNotPinned: true }
      : {}),
  };
}

/** What a mismatched certificate means, to follow "Your partner" or "The
 * partner". */
export const CERTIFICATE_NOT_PINNED_CLAUSE = displayText`presented a certificate other than the one pinned for them, so this run did not confirm who they are`;

const ENDED_EARLY_SENTENCE = displayText`The run ended before it finished, during or after sending the data of the party that wrote this record, so it has no result file.`;

const CERTIFICATE_NOT_PINNED_SENTENCE = displayText`The partner ${CERTIFICATE_NOT_PINNED_CLAUSE}, or who received the data.`;

/** One sentence per fact, for a verifier's report. They name no party as the
 * reader's, since the record can be either party's. */
export function recordedRunSentences(
  facts: RecordedRunFacts,
): ReadonlyArray<Displayable> {
  return [
    ...(facts.endedEarly === true ? [ENDED_EARLY_SENTENCE] : []),
    ...(facts.partnerCertificateNotPinned === true
      ? [CERTIFICATE_NOT_PINNED_SENTENCE]
      : []),
  ];
}
