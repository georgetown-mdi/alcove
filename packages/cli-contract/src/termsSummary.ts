// The sentences on a terms change that `alcove terms apply --dry-run` and an
// `error` event's `termsChange` carry. Their contract:
// docs/spec/CLI_STDOUT_LINES.md#the-summary-of-a-terms-change.

import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";

/** The parts of a {@link TermsSummaryOutput}, in the order shown. */
export const TERMS_SUMMARY_PARTS = [
  "added",
  "removed",
  "changed",
  "sent",
  "received",
  "results",
  "other",
] as const;

/**
 * What a partner's changed terms change, a sentence for each difference, as
 * the terminal shows them, a list of columns too long for the bound cut short:
 * what is added to, removed from and changed in what is matched on, what this
 * party sends and receives, who gets the results, and the other terms. A part
 * with no sentence stays the same. Every sentence is printable ASCII, already
 * escaped.
 */
export type TermsSummaryOutput = Record<
  (typeof TERMS_SUMMARY_PARTS)[number],
  Displayable[]
>;

/**
 * The most code units one part's sentences take as JSON. All seven parts at it
 * leave half of the 1 MiB a consumer may hold an event line to for the rest of
 * the event.
 */
export const TERMS_SUMMARY_PART_MAX_LENGTH = 65_536;

/** What `sentence` takes of {@link TERMS_SUMMARY_PART_MAX_LENGTH}: its JSON and
 * the comma after it. */
export function termsSummarySentenceLength(sentence: string): number {
  return JSON.stringify(sentence).length + 1;
}

const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;

/**
 * The {@link TermsSummaryOutput} `value` states, rebuilt from its known parts
 * only, or undefined where any part is not the shape and bound the CLI writes,
 * so a summary is never shown in part. The sentences are not escaped again:
 * that would double the backslashes of the CLI's own escapes.
 */
export function termsSummaryFromUntrusted(
  value: unknown,
): TermsSummaryOutput | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const parts: Array<[string, Displayable[]]> = [];
  for (const part of TERMS_SUMMARY_PARTS) {
    const sentences: unknown = (value as Record<string, unknown>)[part];
    if (!Array.isArray(sentences)) return undefined;
    let length = 0;
    for (const sentence of sentences as unknown[]) {
      if (typeof sentence !== "string" || !PRINTABLE_ASCII.test(sentence))
        return undefined;
      length += termsSummarySentenceLength(sentence);
      if (length > TERMS_SUMMARY_PART_MAX_LENGTH) return undefined;
    }
    parts.push([part, [...(sentences as Displayable[])]]);
  }
  return Object.fromEntries(parts) as TermsSummaryOutput;
}
