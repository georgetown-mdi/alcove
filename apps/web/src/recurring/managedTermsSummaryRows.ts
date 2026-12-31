/**
 * What the page of a saved exchange shows of changed terms: the shared summary
 * of a partner's ({@link termsChangeSummary}) in rows, and what this party's
 * own change adds to it.
 */

import {
  quoted,
  sameOrder,
  shown,
  shownSentence,
  termsChangeSummary,
  withoutAskingPartner,
} from "@alcove/consent/termsChangeSummary";
import { displayText } from "@alcove/untrusted-text/sanitizeForDisplay";

import { SEMANTIC_TYPE_LABELS } from "@psi/metadataEditing";
import { managedFieldLines } from "@psi/managed/managedTermsFieldChoices";
import { managedSendingChange } from "@psi/managed/managedTermsDecision";

import { fieldLineLabels } from "./managedTermsFieldListModel";

import type {
  KeyOrderText,
  Shown,
  TermsChangeSummary,
} from "@alcove/consent/termsChangeSummary";
import type { ConfigRow } from "./managedDetailModel";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { ManagedTermsDecision } from "@psi/managed/managedTermsDecision";

type DecidedTerms = Pick<
  ManagedTermsDecision,
  "before" | "exchangeFile" | "write"
>;

/** What accepting the terms `decision` is for changes. */
export function managedTermsChangeSummary(
  decision: DecidedTerms,
  orderText?: KeyOrderText,
): TermsChangeSummary {
  const { before, exchangeFile } = decision;
  return termsChangeSummary(
    {
      before: before.linkageTerms,
      after: exchangeFile.linkageTerms,
      partnerDeduplicate: {
        before: before.expectedPartnerDeduplicate,
        after: exchangeFile.expectedPartnerDeduplicate,
      },
      sending: managedSendingChange(decision),
    },
    orderText,
  );
}

/** Said of one's own change of the order, on the page that lists the keys in
 * their new one. */
export const OWN_KEY_ORDER_CHANGE = displayText`The linkage keys run in a new order, listed under Matching keys.`;
export const OWN_KEYS_PUT_BETWEEN = displayText`Some new linkage keys run before ones you already had. Matching keys lists the order.`;

/** What this party's own change to what is matched on adds, removes and
 * changes. */
export type OwnChangeSummary = Pick<
  TermsChangeSummary,
  "added" | "removed" | "changed"
>;

/** The page lists the keys in their new order, so neither order is said here. */
const ownKeyOrderText: KeyOrderText = (before, after) =>
  sameOrder(
    before,
    after.filter((name) => before.includes(name)),
  )
    ? OWN_KEYS_PUT_BETWEEN
    : OWN_KEY_ORDER_CHANGE;

/** What this party's own change `decision` does: to the terms, and to the
 * columns its fields are read from ({@link ownColumnChanges}). */
export function ownChangeSummary(decision: DecidedTerms): OwnChangeSummary {
  const { added, removed, changed, other } = managedTermsChangeSummary(
    decision,
    ownKeyOrderText,
  );
  return {
    added: added.map(withoutAskingPartner),
    removed: removed.map(withoutAskingPartner),
    changed: [...ownColumnChanges(decision), ...changed, ...other].map(
      withoutAskingPartner,
    ),
  };
}

/** The fields read from another column, or whose dates are read in another
 * format, than before. */
function ownColumnChanges({
  before,
  exchangeFile,
  write,
}: DecidedTerms): Array<Displayable> {
  const { header } = write;
  if (header === undefined) return [];
  const linesBefore = managedFieldLines(before, before.linkageTerms, header);
  const lines = managedFieldLines(
    before,
    exchangeFile.linkageTerms,
    header,
    write.choices,
  );
  const labels = fieldLineLabels(lines.map(({ field }) => field));
  return lines.flatMap(({ field, column, dates }, index) => {
    const was = linesBefore.find(
      (line) =>
        line.field.name === field.name && line.field.type === field.type,
    );
    if (was === undefined) return [];
    // A label longer than its type's plain words holds the field's name.
    const label: Shown = {
      words: labels[index],
      cut:
        labels[index] !== SEMANTIC_TYPE_LABELS[field.type] &&
        quoted(field.name).cut,
    };
    const words =
      column !== was.column
        ? column === undefined
          ? shown`No column is in use for ${label}.`
          : was.column === undefined
            ? shown`${label} is read from ${quoted(column)}.`
            : shown`${label} is read from ${quoted(column)} instead of ${quoted(was.column)}.`
        : dates !== undefined &&
            was.dates !== undefined &&
            dates.format !== was.dates.format
          ? shown`The dates for ${label} are read as ${quoted(dates.format)} instead of ${quoted(was.dates.format)}.`
          : undefined;
    return words === undefined ? [] : [shownSentence(words)];
  });
}

/** The rows showing this party's own change: what it adds, removes and changes,
 * each where there is one. */
export const ownChangeRows = (summary: OwnChangeSummary): Array<ConfigRow> =>
  matchingRows(summary);

function matchingRows({ added, removed, changed }: OwnChangeSummary): Array<{
  label: string;
  values: ReadonlyArray<Displayable>;
}> {
  return [
    { label: "Added", values: added },
    { label: "Removed", values: removed },
    { label: "Changed", values: changed },
  ].filter(({ values }) => values.length > 0);
}

const NO_CHANGE = "No change";

/** The rows showing `summary`. What is matched on, sent and received, and who
 * gets the results, each say so where they stay the same. */
export function termsChangeRows(summary: TermsChangeSummary): Array<ConfigRow> {
  const always = (
    label: string,
    values: ReadonlyArray<Displayable>,
  ): ConfigRow =>
    values.length > 0 ? { label, values } : { label, muted: NO_CHANGE };
  const matching = matchingRows(summary);
  return [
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
}
