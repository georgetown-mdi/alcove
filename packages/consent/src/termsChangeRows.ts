/**
 * The labelled rows every front end shows a summary of changed terms in
 * (`termsChangeSummary`): the web app, the command line, and the console from
 * the command line's JSON.
 */

import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { TermsChangeSummary } from "./termsChangeSummary.ts";

/** One labelled part of a change: its sentences, or that it stays the same. */
export type TermsChangeRow =
  | { label: string; values: ReadonlyArray<Displayable>; muted?: undefined }
  | { label: string; muted: string; values?: undefined };

/** The parts of a {@link TermsChangeSummary} that hold its sentences. */
type SummaryParts = {
  [
    Part in keyof Omit<TermsChangeSummary, "differs">
  ]: ReadonlyArray<Displayable>;
};

/** A {@link TermsChangeRow} that holds sentences. */
type FilledTermsChangeRow = TermsChangeRow & {
  values: ReadonlyArray<Displayable>;
};

/** What is matched on that a change adds, removes and changes, each where there
 * is one. */
export function matchingChangeRows({
  added,
  removed,
  changed,
}: Pick<
  SummaryParts,
  "added" | "removed" | "changed"
>): Array<FilledTermsChangeRow> {
  return [
    { label: "Added", values: added },
    { label: "Removed", values: removed },
    { label: "Changed", values: changed },
  ].filter(({ values }) => values.length > 0);
}

const NO_CHANGE = "No change";

/**
 * The rows showing `summary`. What is matched on, sent and received, and who
 * gets the results, each say so where they stay the same: `in-place`, or
 * `last`, after the rows that changed. `left-out` is only for a party that is
 * asked nothing: one asked to accept the terms is told what stays the same too.
 */
export function termsChangeRows(
  summary: SummaryParts,
  unchanged: "in-place" | "last" | "left-out" = "in-place",
): Array<TermsChangeRow> {
  const always = (
    label: string,
    values: ReadonlyArray<Displayable>,
  ): TermsChangeRow =>
    values.length > 0 ? { label, values } : { label, muted: NO_CHANGE };
  const matching = matchingChangeRows(summary);
  const rows: Array<TermsChangeRow> = [
    ...(matching.length > 0
      ? matching
      : [{ label: "What is matched on", muted: NO_CHANGE }]),
    always("What you send", summary.sent),
    always("What you receive", summary.received),
    always("Who gets the results", summary.results),
    ...(summary.other.length > 0
      ? [{ label: "Other terms", values: summary.other }]
      : []),
  ];
  if (unchanged === "in-place") return rows;
  const changed = rows.filter(({ values }) => values !== undefined);
  return unchanged === "left-out"
    ? changed
    : [...changed, ...rows.filter(({ values }) => values === undefined)];
}
