/**
 * How a partner's differing linkage terms are shown: the command line's exchange
 * and the web app's console and recurring runs read the same sections, in the
 * same order, from one {@link TermsDelta}. The labels match except on a first
 * run, which only the command line words as one ({@link TermsStanding}).
 */

import type {
  PayloadColumnsChange,
  TermsDelta,
} from "./linkageTermsNegotiation.ts";

/**
 * One part of how a partner's terms differ from this party's. `label` is
 * fixed text. `columns` and `differences` are the partner's column names and
 * the diagnostics naming its values, raw: the display sink escapes them.
 */
export type TermsDeltaSection =
  | { kind: "columns"; label: string; columns: string[] }
  | {
      kind: "partnerDeduplicate";
      label: string;
      expected: boolean;
      presented: boolean;
    }
  | { kind: "otherTerms"; label: string; differences: string[] };

/**
 * Whether the two parties have completed an exchange under this party's terms.
 * On a `first-run` nothing was sent before, so no label says that a column is
 * sent now or no longer.
 */
export type TermsStanding = "established" | "first-run";

interface ColumnSectionLabel {
  field: keyof PayloadColumnsChange;
  label: string;
}

// Each direction's sections in display order, keyed by the
// PayloadColumnsChange field each shows; see that type for what each means.
const COLUMN_SECTIONS: Readonly<
  Record<
    TermsStanding,
    {
      received: ReadonlyArray<ColumnSectionLabel>;
      sent: ReadonlyArray<ColumnSectionLabel>;
    }
  >
> = {
  established: {
    received: [
      { field: "added", label: "columns your partner now sends you" },
      { field: "removed", label: "columns your partner no longer sends you" },
    ],
    sent: [
      {
        field: "removed",
        label:
          "columns you now send your partner (your partner decides on these)",
      },
      {
        field: "added",
        label:
          "columns you no longer send your partner (your partner decides on these)",
      },
    ],
  },
  "first-run": {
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
  },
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
 * A part that does not differ has no section. `standing` words the columns.
 */
export function termsDeltaSections(
  delta: TermsDelta,
  standing: TermsStanding = "established",
): TermsDeltaSection[] {
  const { received, sent } = COLUMN_SECTIONS[standing];
  const sections = [
    ...columnSections(delta.received, received),
    ...columnSections(delta.sent, sent),
  ];
  if (delta.partnerDeduplicate !== undefined)
    sections.push({
      kind: "partnerDeduplicate",
      label: "your partner's deduplicate",
      expected: delta.partnerDeduplicate.expected,
      presented: delta.partnerDeduplicate.presented,
    });
  if (delta.otherTerms.length > 0)
    sections.push({
      kind: "otherTerms",
      label: "other terms that differ",
      differences: delta.otherTerms,
    });
  return sections;
}
