import { WARNING_MESSAGE_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { termsDeltaSections } from "@alcove/exchange/termsDeltaDisplay";

import type { TermsDelta } from "@alcove/exchange/linkageTermsNegotiation";

/** One labelled part of a difference in the terms, ready to render. */
export interface TermsChangeViewSection {
  /** Fixed text, sentence-cased. */
  label: string;
  /** The entries under the label, each display-safe; a single line where the
   * part is one value. */
  entries: Array<string>;
}

function sentenceCased(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * How the web app shows how a partner's terms differ from this party's: the
 * library's sections (`termsDeltaSections`), in the command line's order and
 * under its labels. `delta` holds partner-chosen names and diagnostics;
 * `escaped` says whether they arrived already escaped -- a console run's, which
 * the CLI and the relay escaped -- or raw from this browser's own run, which
 * are redacted and escaped here as the command line does.
 */
export function termsChangeView(
  delta: TermsDelta,
  escaped: boolean,
): Array<TermsChangeViewSection> {
  const shown = (text: string, maxLength?: number): string =>
    escaped
      ? text
      : redactAndSanitizeForDisplay(
          text,
          maxLength !== undefined ? { maxLength } : {},
        );
  return termsDeltaSections(delta).map((section) => {
    switch (section.kind) {
      case "columns":
        return {
          label: sentenceCased(section.label),
          entries: section.columns.map((column) => shown(column)),
        };
      case "partnerDeduplicate":
        return {
          label: sentenceCased(section.label),
          entries: [section.value],
        };
      case "otherTerms":
        return {
          label: sentenceCased(section.label),
          entries: section.differences.map((difference) =>
            shown(difference, WARNING_MESSAGE_MAX_DISPLAY_LENGTH),
          ),
        };
    }
  });
}
