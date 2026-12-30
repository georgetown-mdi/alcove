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
import { managedSendingChange } from "@psi/managed/managedTermsDecision";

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

/** What is said once the file is read and the terms can be accepted. */
export const TERMS_INPUT_COVERS_TEXT =
  "This exchange can use your input file with the new terms.";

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
  return decision.missing.length + decision.missingSent.length > 0
    ? missingColumnsText(decision)
    : "A linkage key in the new terms has a rule that drops every record, " +
        "so a run under them cannot start. Nothing was changed. Ask your " +
        "partner for corrected terms.";
}

/** Names each field with no column, beside the column the exchange reads it
 * from where it names one, and each column it sends that the file lacks. Only
 * the file can supply a column the exchange names. */
function missingColumnsText({
  before,
  exchangeFile,
  missing,
  missingSent,
}: ManagedTermsDecision): string {
  const labels = fieldLabels(exchangeFile.linkageTerms.linkageFields);
  const named = missing.map(({ field, column }) => {
    const label = labels.get(field.name) ?? sanitizeForDisplay(field.name);
    return column === undefined
      ? label
      : `${label} (this exchange reads it from ${sanitizeForDisplay(column)})`;
  });
  named.push(
    ...missingSent.map(
      (column) =>
        `${sanitizeForDisplay(column)} (this exchange sends it to your partner)`,
    ),
  );
  const readsNamed =
    missingSent.length > 0 ||
    missing.some(({ column }) => column !== undefined);
  return [
    "Your input file has no column this exchange can use for: " +
      `${[...new Set(named)].join(", ")}. Nothing was changed.`,
    ...(readsNamed
      ? [
          "Add each column named here back to the file, or check that this " +
            "is the right file.",
        ]
      : []),
    ...(missing.some(({ column }) => column === undefined)
      ? [
          (before.metadata === undefined
            ? renameColumnText(readsNamed)
            : "To use these terms,") +
            " set up a new exchange with your partner, where you choose the " +
            "column for each. To keep this exchange, ask your partner for " +
            "terms without them.",
        ]
      : []),
  ].join(" ");
}

/** What helps first where the exchange takes its columns from the file by
 * their names, up to the new exchange that is left after it. */
function renameColumnText(readsNamed: boolean): string {
  return (
    (readsNamed
      ? "Rename the column for each of the others to a name Alcove recognizes."
      : "Check that this is the right file, or rename the column for each in " +
        "it to a name Alcove recognizes.") + " If that does not help,"
  );
}

/** What the review says where the terms start or stop sending the partner this
 * party's columns ({@link managedSendingChange}). */
export function termsSendingNotes(
  decision: ManagedTermsDecision,
): Array<string> {
  const { starts, stops } = managedSendingChange(decision);
  const names = (columns: Array<string>) =>
    columns.map((name) => sanitizeForDisplay(name)).join(", ");
  return [
    ...(starts.length > 0
      ? [
          "With these terms, your partner also receives these columns from " +
            `you: ${names(starts)}.`,
        ]
      : []),
    ...(stops.length > 0
      ? [
          "With these terms, your partner no longer receives these columns " +
            `from you: ${names(stops)}.`,
        ]
      : []),
  ];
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

/** What a run in progress says of a change it cannot take on: where the
 * partner's terms are, by whether they were `kept` for the page, and why. */
export function termsStopRunText(
  weighed: ManagedTermsWeighed,
  kept: boolean,
): string {
  const stops = kept
    ? "This run stops, and their terms wait on this page."
    : "This run stops. Their terms could not be kept for this page; your " +
      "next run shows them again.";
  const reason = termsNotAcceptableText(weighed);
  return reason === undefined ? stops : `${stops} ${reason}`;
}
