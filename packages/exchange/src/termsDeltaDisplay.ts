/**
 * How a partner's differing linkage terms are shown: the command line's exchange
 * and the web app's console and recurring runs read the same sections, in the
 * same order and under the same labels, from one {@link TermsDelta}. A run holds
 * no record of the terms last agreed on, so no label says that a column is sent
 * now or no longer.
 */

import { termsDifferenceSentence } from "@alcove/linkage-terms/termsDifferenceWords";
import type {
  PayloadColumnsChange,
  TermsDelta,
} from "./linkageTermsNegotiation.ts";

/**
 * One part of how a partner's terms differ from this party's. `label` is
 * fixed text. `columns` are the partner's column names and `differences` the
 * diagnostics naming its values, a sentence each, as `delta` holds them: the
 * display sink escapes raw ones.
 */
export type TermsDeltaSection =
  | { kind: "columns"; label: string; columns: string[] }
  | { kind: "partnerDeduplicate"; label: string; value: string }
  | { kind: "otherTerms"; label: string; differences: string[] };

interface ColumnSectionLabel {
  field: keyof PayloadColumnsChange;
  label: string;
}

// Each direction's sections in display order, keyed by the
// PayloadColumnsChange field each shows; see that type for what each means.
const COLUMN_SECTIONS: {
  readonly received: ReadonlyArray<ColumnSectionLabel>;
  readonly sent: ReadonlyArray<ColumnSectionLabel>;
} = {
  received: [
    {
      field: "added",
      label: "columns your partner sends you that your terms do not list",
    },
    { field: "removed", label: "columns your partner does not send you" },
  ],
  sent: [
    {
      field: "removed",
      label:
        "columns your partner asks for that you do not send (your partner decides on these)",
    },
    {
      field: "added",
      label:
        "columns you send that your partner's terms do not list (your partner decides on these)",
    },
  ],
};

function columnSections(
  change: PayloadColumnsChange | undefined,
  shown: ReadonlyArray<ColumnSectionLabel>,
): TermsDeltaSection[] {
  if (change === undefined) return [];
  return shown
    .filter(({ field }) => change[field].length > 0)
    .map(({ field, label }) => ({
      kind: "columns",
      label,
      columns: change[field],
    }));
}

/**
 * The sections showing `delta`: the columns the partner sends, then the
 * columns this party sends, the partner's `deduplicate`, and each other term.
 * A part that does not differ has no section, save a `deduplicate` that is on
 * and that this party holds no value for.
 */
export function termsDeltaSections(delta: TermsDelta): TermsDeltaSection[] {
  const { received, sent } = COLUMN_SECTIONS;
  const sections = [
    ...columnSections(delta.received, received),
    ...columnSections(delta.sent, sent),
  ];
  if (delta.partnerDeduplicate !== undefined) {
    const { expected, presented } = delta.partnerDeduplicate;
    sections.push({
      kind: "partnerDeduplicate",
      label: "your partner's deduplicate",
      value: `${String(presented)} (you expect ${String(expected)})`,
    });
  }
  if (delta.partnerDeduplicateOn)
    sections.push({
      kind: "partnerDeduplicate",
      label: "your partner's duplicate matches",
      value: "several of your partner's records can match one of yours",
    });
  if (delta.otherTerms.length > 0)
    sections.push({
      kind: "otherTerms",
      label: "other terms that differ",
      differences: delta.otherTerms.map(termsDifferenceSentence),
    });
  return sections;
}
