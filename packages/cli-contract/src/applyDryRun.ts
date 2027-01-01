// The line `alcove terms apply --dry-run` prints on stdout. Its contract, field
// by field: docs/spec/CLI_STDOUT_LINES.md#the-apply-dry-run-line.

import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";

import type { ErrorEventTermsChange } from "./events.ts";
import type { TermsSummaryOutput } from "./termsSummary.ts";

/** The `version` of the line `alcove terms apply --dry-run` prints. */
export const APPLY_DRY_RUN_OUTPUT_VERSION = 1;

/**
 * The object `alcove terms apply --dry-run` prints as one JSON line: what a
 * terms update would change in the configuration. `received`, `sent`,
 * `partnerDeduplicate` and `otherTerms` are an `error` event's
 * `termsChange` without `proposalWritten`; `stated` holds the lines for what
 * those parts do not show, the partner's `deduplicate` where the configuration
 * records none among them; `summary` says the whole change in sentences, as
 * `alcove terms apply` shows it; `fieldWarnings` holds the sentences it warns
 * in of fields the next run reads with no cleaning, and what to do, empty
 * where there is none and within the bound of one part of `summary`. Every
 * string is printable ASCII.
 */
export interface ApplyDryRunOutput extends Omit<
  ErrorEventTermsChange,
  "proposalWritten" | "partnerDeduplicateOn"
> {
  version: typeof APPLY_DRY_RUN_OUTPUT_VERSION;
  stated: string[];
  summary: TermsSummaryOutput;
  fieldWarnings: Displayable[];
}
