/**
 * What the review of a partner's changed terms says, for a terms update, for
 * terms kept from a run and for a run in progress alike: the input file they
 * are checked against, and why they cannot be accepted.
 */

import {
  MISSING_FIELD_CONDITION_TYPE_WORDS,
  admitsMissingFieldConditionType,
} from "@alcove/linkage-terms/linkageKeyCondition";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { fieldLabels } from "@psi/authoring/linkageFieldLabel";

import type {
  ManagedTermsDecision,
  ManagedTermsWeighed,
} from "@psi/managed/managedTermsDecision";

/** Why the input file is asked for. */
export const TERMS_INPUT_FILE_TEXT =
  "Choose the input file you use for this exchange, so this page can check " +
  "that your columns cover the new terms. It is read in your browser and not " +
  "saved.";

/** The action that reads it. */
export const CHOOSE_TERMS_INPUT_FILE_LABEL = "Choose your input file";

/** What is said while the folder's file is read. */
export const READING_TERMS_INPUT_TEXT = "Reading your input file.";

/** What a run says before why it cannot take a change on. */
const RUN_TERMS_DIFFER_TEXT =
  "Your partner's terms differ, as shown below. This run stops, and their " +
  "terms wait on this page.";

/**
 * Why the terms `weighed` is for cannot be accepted, and what to do, or
 * `undefined` where they can or the input file is not read yet.
 */
export function termsNotAcceptableText({
  decision,
  error,
}: ManagedTermsWeighed): string | undefined {
  if (decision === undefined)
    return (
      "A run under your partner's terms would stop before it sent anything. " +
      "Nothing was changed. Ask your partner about the change. The rule the " +
      `terms break: ${sanitizeErrorForDisplay(error)}`
    );
  if (decision.acceptable || decision.inputNeeded) return undefined;
  return decision.missing.length > 0
    ? missingColumnsText(decision)
    : "The new terms hold a linkage key whose own rule drops every record, " +
        "so a run under them cannot start. Nothing was changed. Ask your " +
        "partner for corrected terms.";
}

/** Names each field with no column, beside the column the exchange reads it
 * from where it names one, which only the file can supply. */
function missingColumnsText({
  exchangeFile,
  missing,
}: ManagedTermsDecision): string {
  const labels = fieldLabels(exchangeFile.linkageTerms.linkageFields);
  const named = missing.map(({ field, column }) => {
    const label = labels.get(field.name) ?? sanitizeForDisplay(field.name);
    return column === undefined
      ? label
      : `${label} (this exchange reads it from ${sanitizeForDisplay(column)})`;
  });
  return [
    "Your input file has no column this exchange can use for: " +
      `${[...new Set(named)].join(", ")}. Nothing was changed.`,
    ...(missing.some(({ column }) => column !== undefined)
      ? [
          "Add each column named here back to the file, or check that this " +
            "is the right file.",
        ]
      : []),
    ...(missing.some(({ column }) => column === undefined)
      ? [
          "To use these terms, set up a new exchange with your partner, " +
            "where you choose the column for each. To keep this exchange, " +
            "ask your partner for terms without them.",
        ]
      : []),
  ].join(" ");
}

/** What follows where the input file has no column for a field that only a
 * key's condition reads: every record then meets the condition. */
export function termsNoColumnNotes({
  withoutColumn,
}: ManagedTermsDecision): Array<string> {
  const words = withoutColumn.flatMap(({ type }) =>
    admitsMissingFieldConditionType(type)
      ? [MISSING_FIELD_CONDITION_TYPE_WORDS[type]]
      : [],
  );
  return [...new Set(words)].map(
    (word) =>
      `Your input file has no column for ${word}, so every record of yours ` +
      "counts as having none, and a linkage key only for records without one " +
      "can match any of them.",
  );
}

/** What a run in progress says of a change it cannot take on, or `undefined`
 * where it can. */
export function termsStopRunText(
  weighed: ManagedTermsWeighed,
): string | undefined {
  const reason = termsNotAcceptableText(weighed);
  return reason === undefined
    ? undefined
    : `${RUN_TERMS_DIFFER_TEXT} ${reason}`;
}
